//! Prompt cache TTL tracking and idle compaction scheduling for long-lived contexts.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

pub const ONE_HOUR_MS: i64 = 60 * 60 * 1_000;
pub const FIVE_MIN_MS: i64 = 5 * 60 * 1_000;
pub const IDLE_COMPACTION_MIN_TOKENS: u64 = 200_000;
pub const IDLE_COMPACTION_DUE_RATIO: f64 = 0.9;
pub const LATEST_START_BEFORE_EXPIRY_MS: i64 = 2 * 60 * 1_000;
pub const AUTO_COMPACT_MIN_GROWTH_TOKENS: u64 = 30_000;
pub const AUTO_COMPACT_MIN_COOLDOWN_MS: i64 = 2 * 60 * 1_000;
pub const AUTO_COMPACT_MIN_HUMAN_TURNS: u32 = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PromptCacheClock {
    pub requested_at_ms: i64,
    pub ttl_ms: i64,
    pub context_tokens: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IdleCompactionDue {
    pub due_at_ms: i64,
    pub expires_at_ms: i64,
}

pub fn idle_compaction_due(clock: Option<&PromptCacheClock>) -> Option<IdleCompactionDue> {
    let clock = clock?;
    if clock.ttl_ms != ONE_HOUR_MS || clock.context_tokens < IDLE_COMPACTION_MIN_TOKENS {
        return None;
    }
    let due_offset_ms = (ONE_HOUR_MS as f64 * IDLE_COMPACTION_DUE_RATIO).round() as i64;
    Some(IdleCompactionDue {
        due_at_ms: clock.requested_at_ms.saturating_add(due_offset_ms),
        expires_at_ms: clock.requested_at_ms.saturating_add(ONE_HOUR_MS),
    })
}

pub fn is_too_late_for_idle_compaction(due: IdleCompactionDue, now_ms: i64) -> bool {
    now_ms > due.expires_at_ms.saturating_sub(LATEST_START_BEFORE_EXPIRY_MS)
}

fn read_u64(value: Option<&Value>) -> u64 {
    value.and_then(Value::as_u64).unwrap_or(0)
}

fn read_ttft_ms(frame: &Value, event: &Value) -> i64 {
    let raw = frame
        .get("ttft_ms")
        .or_else(|| event.get("ttft_ms"))
        .or_else(|| event.get("message").and_then(|m| m.get("ttft_ms")));
    raw.and_then(Value::as_i64).unwrap_or(0).max(0)
}

pub fn observe_claude_cache_clock(
    prev: Option<&PromptCacheClock>,
    frame: &Value,
    observed_at_ms: i64,
) -> Option<PromptCacheClock> {
    let frame_type = frame.get("type").and_then(Value::as_str);
    if frame_type == Some("conversation_reset") {
        return None;
    }
    if frame_type == Some("system") {
        let reset = matches!(frame.get("subtype").and_then(Value::as_str), Some("compact_boundary" | "conversation_reset"));
        return (!reset).then(|| prev.copied()).flatten();
    }
    if frame_type != Some("stream_event") {
        return prev.copied();
    }
    let Some(event) = frame.get("event").filter(|e| e.get("type").and_then(Value::as_str) == Some("message_start")) else {
        return prev.copied();
    };
    let Some(usage) = event.get("message").and_then(|m| m.get("usage")) else {
        return prev.copied();
    };

    let cache_creation = usage.get("cache_creation");
    let ephemeral_5m = read_u64(cache_creation.and_then(|c| c.get("ephemeral_5m_input_tokens")));
    let ephemeral_1h = read_u64(cache_creation.and_then(|c| c.get("ephemeral_1h_input_tokens")));
    let cache_read = read_u64(usage.get("cache_read_input_tokens"));

    let ttl_ms = if ephemeral_5m > 0 {
        FIVE_MIN_MS
    } else if ephemeral_1h > 0 {
        ONE_HOUR_MS
    } else if cache_read > 0 {
        match prev {
            Some(existing) => existing.ttl_ms,
            None => return None,
        }
    } else {
        return prev.copied();
    };

    let ttft_ms = read_ttft_ms(frame, event);
    let context_tokens = read_u64(usage.get("input_tokens"))
        .saturating_add(read_u64(usage.get("cache_creation_input_tokens")))
        .saturating_add(cache_read);

    Some(PromptCacheClock {
        requested_at_ms: observed_at_ms.saturating_sub(ttft_ms),
        ttl_ms,
        context_tokens,
    })
}

#[derive(Debug, Default)]
struct ThreadCompactionState {
    clock: Option<PromptCacheClock>,
    armed_turn_id: Option<String>,
    auto_compact_disabled: bool,
    busy: bool,
    last_provider: Option<String>,
    last_context_tokens: u64,
    last_activity_at_ms: Option<i64>,
    deterministic_consumed: bool,
    last_compacted_at_ms: Option<i64>,
    last_compacted_tokens: u64,
    human_turns_since_compaction: u32,
    auto_compaction_in_flight: bool,
}

#[derive(Debug, Default)]
pub struct IdleCompactionRegistry {
    threads: Mutex<HashMap<String, ThreadCompactionState>>,
}

static REGISTRY: OnceLock<IdleCompactionRegistry> = OnceLock::new();

pub fn idle_compaction_registry() -> &'static IdleCompactionRegistry {
    REGISTRY.get_or_init(IdleCompactionRegistry::new)
}

impl IdleCompactionRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_threads(&self) -> std::sync::MutexGuard<'_, HashMap<String, ThreadCompactionState>> {
        self.threads.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn observe_claude_frame(&self, thread_id: &str, frame: &Value, observed_at_ms: i64) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        let next = observe_claude_cache_clock(state.clock.as_ref(), frame, observed_at_ms);
        if next.is_none() {
            state.armed_turn_id = None;
        }
        state.clock = next;
    }

    pub fn mark_turn_started(&self, thread_id: &str) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.busy = true;
        state.armed_turn_id = None;
    }

    pub fn mark_turn_completed(&self, thread_id: &str, turn_id: impl Into<String>) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.busy = false;
        state.armed_turn_id = Some(turn_id.into());
    }

    pub fn set_auto_compact_disabled(&self, thread_id: &str, disabled: bool) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.auto_compact_disabled = disabled;
    }

    pub fn clear_thread(&self, thread_id: &str) {
        self.lock_threads().remove(thread_id);
    }

    /// Records a genuine human user turn so post-turn auto-compaction anti-thrash rules
    /// know new conversation progress occurred since the last compaction.
    pub fn record_human_turn(&self, thread_id: &str) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.human_turns_since_compaction = state.human_turns_since_compaction.saturating_add(1);
    }

    /// Marks a compaction completed (manual, idle, or auto) so idle compaction will not
    /// immediately re-fire and auto-compaction enforces its anti-thrash growth/cooldown guard.
    pub fn record_compaction_completed(
        &self,
        thread_id: &str,
        post_tokens: Option<u64>,
        at_ms: i64,
    ) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.busy = false;
        state.armed_turn_id = None;
        state.clock = None;
        state.last_context_tokens = post_tokens.unwrap_or(0);
        state.last_activity_at_ms = Some(at_ms);
        state.deterministic_consumed = true;
        state.last_compacted_at_ms = Some(at_ms);
        state.last_compacted_tokens = post_tokens.unwrap_or(0);
        state.human_turns_since_compaction = 0;
        state.auto_compaction_in_flight = false;
    }

    pub fn clear_auto_compaction_in_flight(&self, thread_id: &str) {
        let mut guard = self.lock_threads();
        if let Some(state) = guard.get_mut(thread_id) {
            state.auto_compaction_in_flight = false;
        }
    }

    /// Atomically evaluates whether a settled thread should trigger post-turn auto-compaction
    /// and claims the in-flight slot to prevent concurrent or back-to-back thrashing.
    pub fn try_claim_post_turn_auto_compaction(
        &self,
        thread_id: &str,
        used_tokens: u64,
        threshold_tokens: u64,
        now_ms: i64,
    ) -> bool {
        if threshold_tokens == 0 || used_tokens < threshold_tokens {
            return false;
        }
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        if state.auto_compact_disabled || state.auto_compaction_in_flight {
            return false;
        }
        if let Some(last_at) = state.last_compacted_at_ms {
            let grew_enough = used_tokens
                >= state
                    .last_compacted_tokens
                    .saturating_add(AUTO_COMPACT_MIN_GROWTH_TOKENS);
            let cooldown_elapsed = now_ms.saturating_sub(last_at) >= AUTO_COMPACT_MIN_COOLDOWN_MS;
            let enough_turns =
                state.human_turns_since_compaction >= AUTO_COMPACT_MIN_HUMAN_TURNS;
            if !(grew_enough && (enough_turns || cooldown_elapsed)) {
                return false;
            }
        }
        state.auto_compaction_in_flight = true;
        true
    }

    pub fn observe_thread_activity(
        &self,
        thread_id: &str,
        provider: &str,
        context_tokens: u64,
        observed_at_ms: i64,
    ) {
        let mut guard = self.lock_threads();
        let state = guard.entry(thread_id.to_string()).or_default();
        state.busy = false;
        state.last_provider = Some(provider.trim().to_ascii_lowercase());
        state.last_context_tokens = context_tokens;
        state.last_activity_at_ms = Some(observed_at_ms);
        state.deterministic_consumed = false;
    }

    pub fn take_due_deterministic_threads(
        &self,
        now_ms: i64,
        enabled: bool,
        min_tokens: u64,
        idle_minutes: u64,
    ) -> Vec<String> {
        if !enabled || idle_minutes == 0 {
            return Vec::new();
        }
        let idle_ms = (idle_minutes as i64).saturating_mul(60 * 1_000);
        let mut guard = self.lock_threads();
        let mut due_threads = Vec::new();
        for (thread_id, state) in guard.iter_mut() {
            if state.busy || state.auto_compact_disabled || state.deterministic_consumed {
                continue;
            }
            if state.last_provider.as_deref() == Some("claude") {
                continue;
            }
            if state.last_context_tokens < min_tokens {
                continue;
            }
            let Some(last_at) = state.last_activity_at_ms else {
                continue;
            };
            if now_ms.saturating_sub(last_at) >= idle_ms {
                state.deterministic_consumed = true;
                due_threads.push(thread_id.clone());
            }
        }
        due_threads
    }

    pub fn take_due_threads(&self, now_ms: i64, enabled: bool) -> Vec<(String, String)> {
        if !enabled {
            return Vec::new();
        }
        let mut guard = self.lock_threads();
        let mut due_threads = Vec::new();
        for (thread_id, state) in guard.iter_mut() {
            if state.busy || state.auto_compact_disabled || state.armed_turn_id.is_none() {
                continue;
            }
            let Some(due) = idle_compaction_due(state.clock.as_ref()) else {
                continue;
            };
            if is_too_late_for_idle_compaction(due, now_ms) {
                state.armed_turn_id = None;
            } else if now_ms >= due.due_at_ms {
                due_threads.extend(state.armed_turn_id.take().map(|tid| (thread_id.clone(), tid)));
            }
        }
        due_threads
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn message_start(input: u64, created: u64, read: u64, eph_5m: u64, eph_1h: u64, ttft: i64) -> Value {
        json!({
            "type": "stream_event", "ttft_ms": ttft,
            "event": { "type": "message_start", "message": { "usage": {
                "input_tokens": input,
                "cache_creation_input_tokens": created,
                "cache_read_input_tokens": read,
                "cache_creation": { "ephemeral_5m_input_tokens": eph_5m, "ephemeral_1h_input_tokens": eph_1h }
            } } }
        })
    }

    #[test]
    fn due_window_requires_one_hour_ttl_and_min_tokens() {
        let short_ttl = PromptCacheClock { requested_at_ms: 1_000, ttl_ms: FIVE_MIN_MS, context_tokens: 300_000 };
        assert_eq!(idle_compaction_due(Some(&short_ttl)), None);

        let small_ctx = PromptCacheClock { requested_at_ms: 1_000, ttl_ms: ONE_HOUR_MS, context_tokens: 199_999 };
        assert_eq!(idle_compaction_due(Some(&small_ctx)), None);

        let eligible = PromptCacheClock { requested_at_ms: 10_000, ttl_ms: ONE_HOUR_MS, context_tokens: 200_000 };
        let due = idle_compaction_due(Some(&eligible)).expect("eligible clock should be due");
        assert_eq!(due.due_at_ms, 10_000 + 54 * 60 * 1_000);
        assert_eq!(due.expires_at_ms, 10_000 + ONE_HOUR_MS);
        assert!(!is_too_late_for_idle_compaction(due, due.expires_at_ms - LATEST_START_BEFORE_EXPIRY_MS));
        assert!(is_too_late_for_idle_compaction(due, due.expires_at_ms - LATEST_START_BEFORE_EXPIRY_MS + 1));
    }

    #[test]
    fn observe_claude_frame_tracks_ttl_renewal_and_resets() {
        let first = message_start(5_000, 200_000, 0, 0, 200_000, 1_500);
        let clock = observe_claude_cache_clock(None, &first, 10_000).expect("1h clock created");
        assert_eq!(clock.requested_at_ms, 8_500);
        assert_eq!(clock.ttl_ms, ONE_HOUR_MS);
        assert_eq!(clock.context_tokens, 205_000);

        let renewal = message_start(2_000, 0, 210_000, 0, 0, 500);
        let renewed = observe_claude_cache_clock(Some(&clock), &renewal, 50_000).expect("1h clock renewed");
        assert_eq!(renewed.requested_at_ms, 49_500);
        assert_eq!(renewed.ttl_ms, ONE_HOUR_MS);
        assert_eq!(renewed.context_tokens, 212_000);

        let five_min = message_start(1_000, 10_000, 0, 10_000, 0, 0);
        let downgraded = observe_claude_cache_clock(Some(&renewed), &five_min, 60_000).expect("5m clock");
        assert_eq!(downgraded.ttl_ms, FIVE_MIN_MS);

        let unrelated = json!({ "type": "stream_event", "event": { "type": "content_block_delta" } });
        assert_eq!(observe_claude_cache_clock(Some(&downgraded), &unrelated, 61_000), Some(downgraded));
        assert_eq!(observe_claude_cache_clock(Some(&downgraded), &json!({ "type": "system", "subtype": "compact_boundary" }), 62_000), None);
        assert_eq!(observe_claude_cache_clock(Some(&downgraded), &json!({ "type": "conversation_reset" }), 62_000), None);
    }

    #[test]
    fn registry_fires_once_when_idle_eligible_and_in_window() {
        let registry = IdleCompactionRegistry::new();
        let frame = message_start(10_000, 200_000, 0, 0, 200_000, 0);
        registry.observe_claude_frame("t1", &frame, 1_000);
        registry.mark_turn_completed("t1", "turn-1");

        let due_at = 1_000 + 54 * 60 * 1_000;
        assert!(registry.take_due_threads(due_at - 1, true).is_empty());
        assert!(registry.take_due_threads(due_at, false).is_empty());
        assert_eq!(registry.take_due_threads(due_at, true), vec![("t1".to_string(), "turn-1".to_string())]);
        assert!(registry.take_due_threads(due_at + 10_000, true).is_empty());

        registry.mark_turn_completed("t1", "turn-2");
        registry.set_auto_compact_disabled("t1", true);
        assert!(registry.take_due_threads(due_at + 1_000, true).is_empty());

        registry.set_auto_compact_disabled("t1", false);
        registry.mark_turn_started("t1");
        assert!(registry.take_due_threads(due_at + 1_000, true).is_empty());

        registry.mark_turn_completed("t1", "turn-3");
        assert!(registry.take_due_threads(1_000 + 59 * 60 * 1_000, true).is_empty());
        registry.clear_thread("t1");
        assert!(registry.take_due_threads(due_at, true).is_empty());
    }

    #[test]
    fn deterministic_idle_compaction_triggers_once_for_non_claude_threads() {
        let registry = IdleCompactionRegistry::new();
        let t0 = 10_000_i64;
        let fifteen_min = 15 * 60 * 1_000_i64;

        registry.observe_thread_activity("agy-1", "antigravity", 130_000, t0);
        registry.observe_thread_activity("claude-1", "claude", 250_000, t0);
        registry.observe_thread_activity("small-1", "codex", 90_000, t0);

        // Disabled or before idle_minutes elapsed -> nothing due.
        assert!(registry
            .take_due_deterministic_threads(t0 + fifteen_min, false, 120_000, 15)
            .is_empty());
        assert!(registry
            .take_due_deterministic_threads(t0 + fifteen_min - 1, true, 120_000, 15)
            .is_empty());

        // Only non-Claude thread above min_tokens is due, and only once.
        assert_eq!(
            registry.take_due_deterministic_threads(t0 + fifteen_min, true, 120_000, 15),
            vec!["agy-1".to_string()]
        );
        assert!(registry
            .take_due_deterministic_threads(t0 + fifteen_min + 60_000, true, 120_000, 15)
            .is_empty());

        // New activity re-arms the thread cleanly.
        registry.observe_thread_activity("agy-1", "antigravity", 140_000, t0 + 2 * fifteen_min);
        assert_eq!(
            registry.take_due_deterministic_threads(t0 + 3 * fifteen_min, true, 120_000, 15),
            vec!["agy-1".to_string()]
        );

        // Busy threads are skipped.
        registry.observe_thread_activity("codex-1", "codex", 150_000, t0);
        registry.mark_turn_started("codex-1");
        assert!(registry
            .take_due_deterministic_threads(t0 + fifteen_min, true, 120_000, 15)
            .is_empty());
    }

    #[test]
    fn post_turn_auto_compaction_enforces_threshold_cooldown_and_prevents_idle_retrigger() {
        let registry = IdleCompactionRegistry::new();
        let t0 = 100_000_i64;

        // Below threshold -> does not claim.
        assert!(!registry.try_claim_post_turn_auto_compaction("t-auto", 199_999, 200_000, t0));

        // At threshold -> claims once, blocks concurrent duplicate claim.
        assert!(registry.try_claim_post_turn_auto_compaction("t-auto", 205_000, 200_000, t0));
        assert!(!registry.try_claim_post_turn_auto_compaction("t-auto", 210_000, 200_000, t0 + 1_000));

        // Completing compaction records post-compaction baseline and consumes idle timer.
        registry.record_compaction_completed("t-auto", Some(185_000), t0 + 5_000);
        assert!(registry
            .take_due_deterministic_threads(t0 + 20 * 60 * 1_000, true, 120_000, 15)
            .is_empty());

        // Immediately after compaction, slight usage above threshold without enough growth/turns is blocked.
        assert!(!registry.try_claim_post_turn_auto_compaction("t-auto", 205_000, 200_000, t0 + 10_000));

        // After >= 30k token growth AND >= 2 human turns, auto-compaction is allowed again.
        registry.record_human_turn("t-auto");
        registry.record_human_turn("t-auto");
        assert!(registry.try_claim_post_turn_auto_compaction("t-auto", 220_000, 200_000, t0 + 15_000));

        // Provider opt-out suppresses auto-compaction cleanly.
        registry.clear_auto_compaction_in_flight("t-auto");
        registry.set_auto_compact_disabled("t-auto", true);
        assert!(!registry.try_claim_post_turn_auto_compaction("t-auto", 260_000, 200_000, t0 + 500_000));
    }
}
