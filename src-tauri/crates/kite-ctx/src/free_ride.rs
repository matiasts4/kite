//! Closed-loop TTL-clock Free-Ride Cold-Boundary Compaction controller (`comp_repay == 0`).
//!
//! - `Hot`: cache is alive; never mutate the historical prefix (`comp_repay == 0`).
//! - `ColdBoundary`: TTL expired; apply reversible compaction (closed-round reasoning drop,
//!   CCR-backed observation masking with anchors, and ViewLatch reset) at `comp_repay == 0`.
//! - `EmergencyWindowGuard`: context hit the hard window ratio; apply bounded emergency fold.

use std::collections::{BTreeSet, HashMap};
use std::sync::OnceLock;

use parking_lot::Mutex;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::ccr_store::CcrStore;
use crate::fold_engine::{FoldContentType, FoldMessage, FoldRole};
use crate::kv_aligner::CacheEconomics;
use crate::reasoning_drop::{
    plan_closed_round_reasoning_drops, ReasoningDropConfig, ReasoningMessageView,
};
use crate::tokens::estimate_tokens;
use crate::view_latch::{reset_view_latches, ViewLatchState};

const MAX_ANCHOR_FRAGMENTS: usize = 2;
const MAX_ANCHOR_TOTAL_CHARS: usize = 160;
const MAX_SINGLE_ANCHOR_CHARS: usize = 96;

/// Temperature classification of a session's provider KV prefix cache.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum PrefixTemperature {
    Hot,
    ColdBoundary,
    EmergencyWindowGuard,
}

/// Configuration for the closed-loop Free-Ride Cold-Boundary Compaction controller.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FreeRideConfig {
    pub provider: String,
    pub ttl_secs_override: Option<u64>,
    pub window_tokens: usize,
    pub emergency_ratio: f64,
    pub min_tokens_to_compact: usize,
    pub preserve_recent_messages: usize,
    pub reasoning_drop_threshold_chars: usize,
    pub min_tool_result_chars_to_mask: usize,
}

impl Default for FreeRideConfig {
    fn default() -> Self {
        Self {
            provider: "anthropic".to_string(),
            ttl_secs_override: None,
            window_tokens: 200_000,
            emergency_ratio: 0.90,
            min_tokens_to_compact: 16_000,
            preserve_recent_messages: 6,
            reasoning_drop_threshold_chars: 2048,
            min_tool_result_chars_to_mask: 400,
        }
    }
}

impl FreeRideConfig {
    /// Returns the effective cache TTL in seconds for `provider`.
    pub fn effective_ttl_secs(&self, provider: &str) -> u64 {
        self.ttl_secs_override.unwrap_or_else(|| {
            let p = if provider.trim().is_empty() { &self.provider } else { provider };
            CacheEconomics::for_provider(p).ttl_secs.max(0.0) as u64
        })
    }
}

/// Per-session TTL clock tracking state.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionTtlState {
    pub session_id: String,
    pub provider: String,
    pub last_request_epoch_ms: i64,
    pub ttl_secs: u64,
    pub turn_count: u64,
    pub compactions_applied: u64,
    pub total_tokens_saved: u64,
    pub last_compaction_turn: u64,
}

/// Aggregate telemetry for [`SessionTtlClock`].
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct FreeRideStats {
    pub sessions_tracked: usize,
    pub hot_turns_preserved: u64,
    pub cold_boundary_compactions: u64,
    pub emergency_compactions: u64,
    pub total_tokens_saved: u64,
    pub total_comp_repay_tokens: u64,
}

#[derive(Default)]
struct ClockInner {
    sessions: HashMap<String, SessionTtlState>,
    hot_turns_preserved: u64,
    cold_boundary_compactions: u64,
    emergency_compactions: u64,
    total_tokens_saved: u64,
    total_comp_repay_tokens: u64,
}

/// Thread-safe closed-loop TTL clock governing Free-Ride cold-boundary compaction.
#[derive(Default)]
pub struct SessionTtlClock {
    inner: Mutex<ClockInner>,
}

impl SessionTtlClock {
    pub fn new() -> Self {
        Self::default()
    }

    /// Evaluates cache temperature and idle seconds; unknown sessions are always `Hot`.
    pub fn evaluate_temperature(
        &self,
        session_id: &str,
        provider: &str,
        now_epoch_ms: i64,
        context_tokens: usize,
        cfg: &FreeRideConfig,
    ) -> (PrefixTemperature, u64) {
        let inner = self.inner.lock();
        let Some(state) = inner.sessions.get(session_id) else {
            return (PrefixTemperature::Hot, 0);
        };
        let eff_provider = if provider.trim().is_empty() { &state.provider } else { provider };
        let ttl_secs = cfg.effective_ttl_secs(eff_provider);
        let idle_secs = now_epoch_ms.saturating_sub(state.last_request_epoch_ms).max(0) as u64 / 1000;
        if idle_secs >= ttl_secs && context_tokens >= cfg.min_tokens_to_compact {
            return (PrefixTemperature::ColdBoundary, idle_secs);
        }
        let emergency_threshold = (cfg.window_tokens as f64 * cfg.emergency_ratio) as usize;
        if context_tokens >= emergency_threshold {
            return (PrefixTemperature::EmergencyWindowGuard, idle_secs);
        }
        (PrefixTemperature::Hot, idle_secs)
    }

    /// Records a completed turn for `session_id` and updates aggregate savings counters.
    pub fn record_turn(
        &self,
        session_id: &str,
        provider: &str,
        now_epoch_ms: i64,
        ttl_secs: u64,
        compacted_tokens_saved: u64,
    ) {
        let temp = if compacted_tokens_saved > 0 {
            PrefixTemperature::ColdBoundary
        } else {
            PrefixTemperature::Hot
        };
        self.record_turn_internal(
            session_id, provider, now_epoch_ms, ttl_secs, compacted_tokens_saved,
            temp, compacted_tokens_saved > 0, 0,
        );
    }

    #[allow(clippy::too_many_arguments)]
    fn record_turn_internal(
        &self,
        session_id: &str,
        provider: &str,
        now_epoch_ms: i64,
        ttl_secs: u64,
        compacted_tokens_saved: u64,
        temperature: PrefixTemperature,
        compacted: bool,
        comp_repay_tokens: u64,
    ) {
        let mut inner = self.inner.lock();
        let entry = inner.sessions.entry(session_id.to_string()).or_insert_with(|| SessionTtlState {
            session_id: session_id.to_string(),
            provider: provider.to_string(),
            last_request_epoch_ms: now_epoch_ms,
            ttl_secs,
            turn_count: 0,
            compactions_applied: 0,
            total_tokens_saved: 0,
            last_compaction_turn: 0,
        });
        entry.provider = provider.to_string();
        entry.last_request_epoch_ms = now_epoch_ms;
        entry.ttl_secs = ttl_secs;
        entry.turn_count = entry.turn_count.saturating_add(1);
        if compacted {
            entry.compactions_applied = entry.compactions_applied.saturating_add(1);
            entry.total_tokens_saved = entry.total_tokens_saved.saturating_add(compacted_tokens_saved);
            entry.last_compaction_turn = entry.turn_count;
            match temperature {
                PrefixTemperature::ColdBoundary => inner.cold_boundary_compactions += 1,
                PrefixTemperature::EmergencyWindowGuard => inner.emergency_compactions += 1,
                PrefixTemperature::Hot => {}
            }
            inner.total_tokens_saved = inner.total_tokens_saved.saturating_add(compacted_tokens_saved);
            inner.total_comp_repay_tokens = inner.total_comp_repay_tokens.saturating_add(comp_repay_tokens);
        } else {
            inner.hot_turns_preserved = inner.hot_turns_preserved.saturating_add(1);
        }
    }

    pub fn get_session(&self, session_id: &str) -> Option<SessionTtlState> {
        self.inner.lock().sessions.get(session_id).cloned()
    }

    pub fn stats(&self) -> FreeRideStats {
        let inner = self.inner.lock();
        FreeRideStats {
            sessions_tracked: inner.sessions.len(),
            hot_turns_preserved: inner.hot_turns_preserved,
            cold_boundary_compactions: inner.cold_boundary_compactions,
            emergency_compactions: inner.emergency_compactions,
            total_tokens_saved: inner.total_tokens_saved,
            total_comp_repay_tokens: inner.total_comp_repay_tokens,
        }
    }
}

/// Process-wide singleton TTL clock shared across in-process callers and the wire proxy.
pub fn global_ttl_clock() -> &'static SessionTtlClock {
    static CLOCK: OnceLock<SessionTtlClock> = OnceLock::new();
    CLOCK.get_or_init(SessionTtlClock::new)
}

/// Full result returned by [`evaluate_and_apply_free_ride`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FreeRideOutcome {
    pub temperature: PrefixTemperature,
    pub idle_secs: u64,
    pub compacted: bool,
    pub messages: Vec<FoldMessage>,
    pub tokens_before: usize,
    pub tokens_after: usize,
    pub tokens_saved: usize,
    pub reduction_pct: f64,
    pub reasoning_dropped: usize,
    pub tool_results_masked: usize,
    pub ccr_handles: Vec<String>,
    pub comp_repay_tokens: u64,
}

/// Compact summary returned by [`compact_json_messages_if_cold`] for wire-proxy telemetry.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct FreeRideJsonSummary {
    pub temperature: PrefixTemperature,
    pub idle_secs: u64,
    pub tokens_before: usize,
    pub tokens_after: usize,
    pub tokens_saved: usize,
    pub reduction_pct: f64,
    pub reasoning_dropped: usize,
    pub tool_results_masked: usize,
    pub ccr_handles: Vec<String>,
    pub comp_repay_tokens: u64,
}

/// Evaluates cache temperature and applies reversible Free-Ride compaction strictly at a
/// `ColdBoundary` (or `EmergencyWindowGuard`). Hot prefixes are returned byte-identical.
pub fn evaluate_and_apply_free_ride(
    clock: &SessionTtlClock,
    session_id: &str,
    messages: &[FoldMessage],
    view_latch: &mut ViewLatchState,
    ccr: Option<&CcrStore>,
    now_epoch_ms: i64,
    cfg: &FreeRideConfig,
) -> FreeRideOutcome {
    let tokens_before: usize = messages.iter().map(|m| estimate_tokens(&m.text)).sum();
    let ttl_secs = cfg.effective_ttl_secs(&cfg.provider);
    let (temperature, idle_secs) =
        clock.evaluate_temperature(session_id, &cfg.provider, now_epoch_ms, tokens_before, cfg);

    if temperature == PrefixTemperature::Hot {
        clock.record_turn_internal(
            session_id, &cfg.provider, now_epoch_ms, ttl_secs, 0, PrefixTemperature::Hot, false, 0,
        );
        return FreeRideOutcome {
            temperature,
            idle_secs,
            compacted: false,
            messages: messages.to_vec(),
            tokens_before,
            tokens_after: tokens_before,
            tokens_saved: 0,
            reduction_pct: 0.0,
            reasoning_dropped: 0,
            tool_results_masked: 0,
            ccr_handles: Vec::new(),
            comp_repay_tokens: 0,
        };
    }

    let views: Vec<ReasoningMessageView> = messages
        .iter()
        .map(|m| ReasoningMessageView {
            id: m.id.clone(),
            role: role_to_str(m.role).to_string(),
            is_reasoning: m.content_type == FoldContentType::Reasoning,
            is_tool_call: m.content_type == FoldContentType::ToolCall,
            is_tool_result: m.content_type == FoldContentType::ToolResult,
            tool_call_id: m.tool_call_id.clone(),
            text_len: m.text.len(),
        })
        .collect();
    let drop_cfg = ReasoningDropConfig {
        enabled: true,
        threshold_chars: cfg.reasoning_drop_threshold_chars,
        tail: false,
        strict_echo: false,
    };
    let drop_ids: BTreeSet<String> = plan_closed_round_reasoning_drops(&views, &drop_cfg);

    let tail_start = messages.len().saturating_sub(cfg.preserve_recent_messages);
    let mut out_messages = Vec::with_capacity(messages.len());
    let mut reasoning_dropped = 0usize;
    let mut tool_results_masked = 0usize;
    let mut ccr_handles = Vec::new();

    for (idx, msg) in messages.iter().enumerate() {
        if drop_ids.contains(&msg.id) {
            reasoning_dropped += 1;
            continue;
        }
        if idx < tail_start
            && msg.content_type == FoldContentType::ToolResult
            && msg.text.len() >= cfg.min_tool_result_chars_to_mask
        {
            let tool_name = msg.tool_name.as_deref().unwrap_or("tool");
            let (stub, handle) = mask_tool_text(&msg.text, tool_name, ccr);
            if let Some(h) = handle { ccr_handles.push(h); }
            let mut masked = msg.clone();
            masked.text = stub;
            out_messages.push(masked);
            tool_results_masked += 1;
        } else {
            out_messages.push(msg.clone());
        }
    }

    let compacted = reasoning_dropped > 0 || tool_results_masked > 0;
    if compacted {
        reset_view_latches(view_latch);
    }
    let tokens_after: usize = out_messages.iter().map(|m| estimate_tokens(&m.text)).sum();
    let tokens_saved = tokens_before.saturating_sub(tokens_after);
    let reduction_pct = if tokens_before == 0 { 0.0 } else { (tokens_saved as f64 / tokens_before as f64) * 100.0 };
    let comp_repay_tokens = match temperature {
        PrefixTemperature::Hot | PrefixTemperature::ColdBoundary => 0,
        PrefixTemperature::EmergencyWindowGuard => tokens_after as u64,
    };

    clock.record_turn_internal(
        session_id, &cfg.provider, now_epoch_ms, ttl_secs,
        tokens_saved as u64, temperature, compacted, comp_repay_tokens,
    );

    FreeRideOutcome {
        temperature, idle_secs, compacted, messages: out_messages, tokens_before, tokens_after,
        tokens_saved, reduction_pct, reasoning_dropped, tool_results_masked, ccr_handles,
        comp_repay_tokens,
    }
}

/// Applies the same Free-Ride controller directly to Anthropic/OpenAI JSON message arrays
/// for the local HTTP wire proxy. Returns `None` while the prefix is `Hot`.
pub fn compact_json_messages_if_cold(
    clock: &SessionTtlClock,
    session_id: &str,
    provider: &str,
    messages_json: &mut Vec<Value>,
    ccr: Option<&CcrStore>,
    now_epoch_ms: i64,
    cfg: &FreeRideConfig,
) -> Option<FreeRideJsonSummary> {
    let tokens_before = estimate_json_messages_tokens(messages_json);
    let ttl_secs = cfg.effective_ttl_secs(provider);
    let (temperature, idle_secs) =
        clock.evaluate_temperature(session_id, provider, now_epoch_ms, tokens_before, cfg);

    if temperature == PrefixTemperature::Hot {
        clock.record_turn_internal(
            session_id, provider, now_epoch_ms, ttl_secs, 0, PrefixTemperature::Hot, false, 0,
        );
        return None;
    }

    let tail_start = messages_json.len().saturating_sub(cfg.preserve_recent_messages);
    let closed_assistant_flags: Vec<bool> = (0..messages_json.len())
        .map(|i| {
            i + 1 < messages_json.len()
                && messages_json[i + 1]
                    .get("role")
                    .and_then(Value::as_str)
                    .is_some_and(|r| !r.eq_ignore_ascii_case("assistant"))
        })
        .collect();
    let mut reasoning_dropped = 0usize;
    let mut tool_results_masked = 0usize;
    let mut ccr_handles = Vec::new();

    for (idx, msg) in messages_json.iter_mut().enumerate() {
        if idx >= tail_start { continue; }
        let role = msg.get("role").and_then(Value::as_str).unwrap_or_default().to_ascii_lowercase();

        if role == "tool" {
            let tool_name = msg.get("name").and_then(Value::as_str).unwrap_or("tool").to_string();
            if let Some(content) = msg.get("content").and_then(Value::as_str) {
                if content.len() >= cfg.min_tool_result_chars_to_mask {
                    let (stub, handle) = mask_tool_text(content, &tool_name, ccr);
                    if let Some(h) = handle { ccr_handles.push(h); }
                    msg["content"] = Value::String(stub);
                    tool_results_masked += 1;
                }
            }
            continue;
        }

        if let Some(blocks) = msg.get_mut("content").and_then(Value::as_array_mut) {
            let mut kept_blocks = Vec::with_capacity(blocks.len());
            for mut block in blocks.drain(..) {
                let btype = block.get("type").and_then(Value::as_str).unwrap_or_default();
                if role == "assistant"
                    && closed_assistant_flags[idx]
                    && (btype == "thinking" || btype == "redacted_thinking")
                {
                    let len = block.get("thinking").and_then(Value::as_str).map_or(0, str::len);
                    if len > cfg.reasoning_drop_threshold_chars {
                        reasoning_dropped += 1;
                        continue;
                    }
                } else if btype == "tool_result" {
                    let tool_name = block.get("tool_use_id").and_then(Value::as_str).unwrap_or("tool_result").to_string();
                    let raw = block.get("content").and_then(Value::as_str).map(str::to_string).or_else(|| {
                        block.get("content").and_then(Value::as_array).map(|arr| {
                            arr.iter().filter_map(|p| p.get("text").and_then(Value::as_str)).collect::<Vec<_>>().join("\n")
                        })
                    });
                    if let Some(text) = raw.filter(|t| t.len() >= cfg.min_tool_result_chars_to_mask) {
                        let (stub, handle) = mask_tool_text(&text, &tool_name, ccr);
                        if let Some(h) = handle { ccr_handles.push(h); }
                        block["content"] = Value::String(stub);
                        tool_results_masked += 1;
                    }
                }
                kept_blocks.push(block);
            }
            *blocks = kept_blocks;
        }
    }

    let tokens_after = estimate_json_messages_tokens(messages_json);
    let tokens_saved = tokens_before.saturating_sub(tokens_after);
    let reduction_pct = if tokens_before == 0 { 0.0 } else { (tokens_saved as f64 / tokens_before as f64) * 100.0 };
    let comp_repay_tokens = match temperature {
        PrefixTemperature::Hot | PrefixTemperature::ColdBoundary => 0,
        PrefixTemperature::EmergencyWindowGuard => tokens_after as u64,
    };
    let compacted = reasoning_dropped > 0 || tool_results_masked > 0;
    clock.record_turn_internal(
        session_id, provider, now_epoch_ms, ttl_secs,
        tokens_saved as u64, temperature, compacted, comp_repay_tokens,
    );

    Some(FreeRideJsonSummary {
        temperature, idle_secs, tokens_before, tokens_after, tokens_saved,
        reduction_pct, reasoning_dropped, tool_results_masked, ccr_handles, comp_repay_tokens,
    })
}

fn role_to_str(role: FoldRole) -> &'static str {
    match role {
        FoldRole::System => "system",
        FoldRole::User => "user",
        FoldRole::Assistant => "assistant",
        FoldRole::Tool => "tool",
    }
}

fn estimate_json_messages_tokens(messages: &[Value]) -> usize {
    messages.iter().map(|m| estimate_tokens(&m.to_string())).sum()
}

fn file_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\b[A-Za-z0-9_./\\-]+\.(?:rs|ts|tsx|js|jsx|py|go|md|toml|json|sql|yaml|yml):\d+(?::\d+)?\b").unwrap()
    })
}

fn truncate_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max_chars { return trimmed.to_string(); }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(3)).collect();
    out.push_str("...");
    out
}

fn extract_anchors(text: &str) -> String {
    const MARKERS: &[&str] = &["CONSTRAINT:", "DECISION:", "ERROR:", "ANCHOR:", "Open objectives:", "CCR_HANDLE:"];
    let mut fragments: Vec<String> = Vec::new();
    let mut error_fallback: Option<String> = None;
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() { continue; }
        if MARKERS.iter().any(|m| line.contains(m)) || file_line_re().is_match(line) {
            let candidate = truncate_chars(line, MAX_SINGLE_ANCHOR_CHARS);
            if !fragments.contains(&candidate) { fragments.push(candidate); }
            if fragments.len() >= MAX_ANCHOR_FRAGMENTS { break; }
        } else if error_fallback.is_none() {
            let lower = line.to_ascii_lowercase();
            if lower.contains("error[") || lower.contains("failed") || lower.contains("panic") || lower.starts_with("error") {
                error_fallback = Some(truncate_chars(line, MAX_SINGLE_ANCHOR_CHARS));
            }
        }
    }
    if fragments.is_empty() {
        if let Some(err) = error_fallback { fragments.push(err); }
    }
    truncate_chars(&fragments.join("; "), MAX_ANCHOR_TOTAL_CHARS)
}

fn mask_tool_text(raw_text: &str, tool_name: &str, ccr: Option<&CcrStore>) -> (String, Option<String>) {
    let raw_tokens = estimate_tokens(raw_text);
    let anchors = extract_anchors(raw_text);
    let preview = if anchors.is_empty() {
        format!("[Masked {tool_name} ({raw_tokens} tok)]")
    } else {
        format!("[Masked {tool_name} ({raw_tokens} tok) | {anchors}]")
    };
    let ccr_hash = ccr.and_then(|store| {
        if CcrStore::is_bare_marker(raw_text) { return None; }
        store.put(raw_text, &preview, "free_ride_mask", tool_name).ok()
    });
    let mut parts = vec![format!("{tool_name} ({raw_tokens} tok)")];
    if !anchors.is_empty() { parts.push(anchors); }
    if let Some(ref hash) = ccr_hash { parts.push(format!("<<ccr:{hash}>>")); }
    (format!("[Masked {}]", parts.join(" | ")), ccr_hash)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache_ledger::{decompose_sample, CacheSample};
    use crate::store::ContextStore;
    use serde_json::json;

    fn mk(id: &str, role: FoldRole, ct: FoldContentType, text: String, tn: Option<&str>, cid: Option<&str>) -> FoldMessage {
        FoldMessage {
            id: id.to_string(), role, content_type: ct, text,
            tool_name: tn.map(str::to_string), tool_call_id: cid.map(str::to_string),
        }
    }

    #[test]
    fn hot_prefix_never_mutates_and_keeps_zero_comp_repay() {
        let clock = SessionTtlClock::new();
        let cfg = FreeRideConfig::default();
        let mut latch = ViewLatchState::default();
        let mut messages = vec![mk("sys", FoldRole::System, FoldContentType::Text, "You are Kite.".into(), None, None)];
        let mut now_ms = 1_000_000i64;
        for turn in 0..10 {
            messages.push(mk(&format!("u{turn}"), FoldRole::User, FoldContentType::Text, format!("Turn {turn}"), None, None));
            messages.push(mk(&format!("tr{turn}"), FoldRole::Tool, FoldContentType::ToolResult, "x".repeat(9000), Some("read_file"), Some(&format!("c{turn}"))));
            let out = evaluate_and_apply_free_ride(&clock, "s-hot", &messages, &mut latch, None, now_ms, &cfg);
            assert_eq!(out.temperature, PrefixTemperature::Hot);
            assert!(!out.compacted);
            assert_eq!(out.comp_repay_tokens, 0);
            assert_eq!(out.messages, messages);
            now_ms += 15_000;
        }
        let stats = clock.stats();
        assert_eq!(stats.hot_turns_preserved, 10);
        assert_eq!(stats.cold_boundary_compactions, 0);
        assert_eq!(stats.total_comp_repay_tokens, 0);
    }

    #[test]
    fn cold_boundary_compacts_60_to_70_pct_with_zero_comp_repay_and_zero_ledger_residual() {
        let ccr = CcrStore::new(ContextStore::open_in_memory().unwrap());
        let clock = SessionTtlClock::new();
        let cfg = FreeRideConfig::default();
        let mut latch = ViewLatchState::default();
        latch.entries.insert("m00001".into(), crate::view_latch::ViewLatchEntry { text: Some("latched".into()), hidden: false });
        let mut messages = vec![mk("sys", FoldRole::System, FoldContentType::Text, "System prompt.".into(), None, None)];
        let mut expected_anchors = Vec::new();
        for i in 0..30 {
            let cid = format!("c{i}");
            let anchor = format!("ANCHOR: src/mod_{i}.rs:{} keep invariant_{i}", i + 10);
            if i < 28 { expected_anchors.push(anchor.clone()); }
            messages.push(mk(&format!("r{i}"), FoldRole::Assistant, FoldContentType::Reasoning, format!("think {i}: {}", "z".repeat(2600)), None, None));
            messages.push(mk(&format!("tc{i}"), FoldRole::Assistant, FoldContentType::ToolCall, format!("read src/mod_{i}.rs"), Some("read_file"), Some(&cid)));
            messages.push(mk(&format!("tr{i}"), FoldRole::Tool, FoldContentType::ToolResult, format!("{anchor}\n{}", "source payload line\n".repeat(180)), Some("read_file"), Some(&cid)));
        }
        messages.push(mk("tail_u", FoldRole::User, FoldContentType::Text, "Continue.".into(), None, None));
        let t0 = 10_000_000i64;
        assert!(!evaluate_and_apply_free_ride(&clock, "s-cold", &messages, &mut latch, Some(&ccr), t0, &cfg).compacted);
        let cold = evaluate_and_apply_free_ride(&clock, "s-cold", &messages, &mut latch, Some(&ccr), t0 + 360_000, &cfg);
        assert_eq!(cold.temperature, PrefixTemperature::ColdBoundary);
        assert!(cold.compacted);
        assert_eq!(cold.idle_secs, 360);
        assert_eq!(cold.comp_repay_tokens, 0);
        assert!(cold.reduction_pct >= 60.0, "got {:.2}%", cold.reduction_pct);
        assert!(cold.reasoning_dropped >= 28 && cold.tool_results_masked >= 28);
        assert!(latch.entries.is_empty());
        let joined: String = cold.messages.iter().map(|m| m.text.as_str()).collect::<Vec<_>>().join("\n");
        for a in &expected_anchors { assert!(joined.contains(a), "missing {a}"); }
        assert!(ccr.retrieve(&cold.ccr_handles[0]).unwrap().original_text.contains("source payload line"));
        let prev = CacheSample { at_ms: t0, input_tokens: cold.tokens_before as u64, cached_tokens: cold.tokens_before as u64, output_tokens: 200 };
        let cur = CacheSample { at_ms: t0 + 360_000, input_tokens: cold.tokens_after as u64, cached_tokens: 0, output_tokens: 200 };
        let decomp = decompose_sample(Some(&prev), &cur, &[]);
        assert_eq!(decomp.comp_repay, 0);
        assert_eq!(cur.cached_tokens + decomp.new_content + decomp.comp_repay + decomp.ttl_repay, cur.input_tokens);
    }

    #[test]
    fn emergency_window_guard_triggers_at_90_pct_even_when_hot() {
        let clock = SessionTtlClock::new();
        let cfg = FreeRideConfig {
            window_tokens: 1_000, emergency_ratio: 0.90, min_tokens_to_compact: 100,
            preserve_recent_messages: 1, min_tool_result_chars_to_mask: 200, ..Default::default()
        };
        let mut latch = ViewLatchState::default();
        let messages = vec![
            mk("tr1", FoldRole::Tool, FoldContentType::ToolResult, format!("ERROR: src/lib.rs:42 boom\n{}", "a".repeat(3800)), Some("bash"), Some("c1")),
            mk("u1", FoldRole::User, FoldContentType::Text, "Fix it".into(), None, None),
        ];
        let t0 = 5_000_000i64;
        let _ = evaluate_and_apply_free_ride(&clock, "s-em", &messages, &mut latch, None, t0, &cfg);
        let res = evaluate_and_apply_free_ride(&clock, "s-em", &messages, &mut latch, None, t0 + 5_000, &cfg);
        assert_eq!(res.temperature, PrefixTemperature::EmergencyWindowGuard);
        assert!(res.compacted && res.tool_results_masked == 1);
        assert_eq!(clock.stats().emergency_compactions, 1);
    }

    #[test]
    fn json_wire_helper_masks_aged_tool_results_on_cold_boundary_only() {
        let ccr = CcrStore::new(ContextStore::open_in_memory().unwrap());
        let clock = SessionTtlClock::new();
        let cfg = FreeRideConfig {
            min_tokens_to_compact: 500, preserve_recent_messages: 1,
            min_tool_result_chars_to_mask: 200, reasoning_drop_threshold_chars: 100, ..Default::default()
        };
        let mut msgs = vec![
            json!({ "role": "assistant", "content": [{ "type": "thinking", "thinking": "t".repeat(400) }, { "type": "text", "text": "Checking." }] }),
            json!({ "role": "user", "content": [{ "type": "tool_result", "tool_use_id": "tu_1", "content": format!("DECISION: src/main.rs:99 keep\n{}", "data ".repeat(500)) }] }),
            json!({ "role": "tool", "name": "grep", "content": format!("ERROR: src/foo.rs:12 missing\n{}", "match ".repeat(200)) }),
            json!({ "role": "user", "content": "What next?" }),
        ];
        let t0 = 1_000_000i64;
        assert!(compact_json_messages_if_cold(&clock, "s-wire", "anthropic", &mut msgs, Some(&ccr), t0, &cfg).is_none());
        assert!(compact_json_messages_if_cold(&clock, "s-wire", "anthropic", &mut msgs, Some(&ccr), t0 + 20_000, &cfg).is_none());
        let summary = compact_json_messages_if_cold(&clock, "s-wire", "anthropic", &mut msgs, Some(&ccr), t0 + 350_000, &cfg).expect("cold should compact");
        assert_eq!(summary.temperature, PrefixTemperature::ColdBoundary);
        assert_eq!(summary.comp_repay_tokens, 0);
        assert_eq!(summary.reasoning_dropped, 1);
        assert_eq!(summary.tool_results_masked, 2);
        assert_eq!(summary.ccr_handles.len(), 2);
        assert!(msgs[1]["content"][0]["content"].as_str().unwrap().contains("DECISION: src/main.rs:99 keep"));
        assert!(msgs[2]["content"].as_str().unwrap().contains("ERROR: src/foo.rs:12 missing"));
    }
}
