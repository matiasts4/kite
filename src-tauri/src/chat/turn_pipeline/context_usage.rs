//! 4-state active context occupancy facts, throttled persistence, and provider parsers.

use std::collections::{BTreeMap, VecDeque};
use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_THROTTLED_TURNS: usize = 64;
const THROTTLE_ELAPSED_MS: i64 = 15_000;
const THROTTLE_PERCENT_DELTA: f64 = 5.0;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsageCategory {
    pub name: String,
    pub tokens: u64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub deferred: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsageReport {
    pub model: String,
    pub used_tokens: u64,
    pub window_tokens: u64,
    pub percentage: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_compact_at_tokens: Option<u64>,
    #[serde(default)]
    pub categories: Vec<ContextUsageCategory>,
    pub captured_at: i64,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextTokenEstimate {
    pub input_tokens: u64,
    pub cache_creation_input_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub output_tokens: u64,
}

impl ContextTokenEstimate {
    pub fn context_tokens(&self) -> u64 {
        self.input_tokens
            .saturating_add(self.cache_creation_input_tokens)
            .saturating_add(self.cache_read_input_tokens)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsageWindow {
    pub tokens: u64,
    pub captured_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ContextUsageUsed {
    Report(ContextUsageReport),
    #[serde(rename_all = "camelCase")]
    Estimate { usage: ContextTokenEstimate, captured_at: i64 },
    #[serde(rename_all = "camelCase")]
    Percentage { percentage: f64, captured_at: i64 },
    #[serde(rename_all = "camelCase")]
    Unknown { captured_at: i64 },
}

impl ContextUsageUsed {
    pub fn captured_at(&self) -> i64 {
        match self {
            Self::Report(r) => r.captured_at,
            Self::Estimate { captured_at, .. }
            | Self::Percentage { captured_at, .. }
            | Self::Unknown { captured_at } => *captured_at,
        }
    }

    fn same_content(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Report(a), Self::Report(b)) => {
                a.model == b.model && a.used_tokens == b.used_tokens && a.window_tokens == b.window_tokens
                    && a.percentage == b.percentage && a.auto_compact_at_tokens == b.auto_compact_at_tokens
                    && a.categories == b.categories
            }
            (Self::Estimate { usage: a, .. }, Self::Estimate { usage: b, .. }) => a == b,
            (Self::Percentage { percentage: a, .. }, Self::Percentage { percentage: b, .. }) => (a - b).abs() < 1e-6,
            (Self::Unknown { .. }, Self::Unknown { .. }) => true,
            _ => false,
        }
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContextUsageFacts {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub window: Option<ContextUsageWindow>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub used: Option<ContextUsageUsed>,
}

impl ContextUsageFacts {
    pub fn unknown(captured_at: i64, preserve_window: Option<ContextUsageWindow>) -> Self {
        Self { window: preserve_window, used: Some(ContextUsageUsed::Unknown { captured_at }) }
    }

    pub fn merge_newer(&self, next: &Self) -> Self {
        let window = match (self.window, next.window) {
            (Some(a), Some(b)) => Some(if b.captured_at >= a.captured_at { b } else { a }),
            (a, b) => b.or(a),
        };
        let used = match (&self.used, &next.used) {
            (Some(a), Some(b)) => Some(if b.captured_at() >= a.captured_at() { b.clone() } else { a.clone() }),
            (a, b) => b.clone().or_else(|| a.clone()),
        };
        Self { window, used }
    }

    pub fn same_facts(&self, other: &Self) -> bool {
        self.window.map(|w| w.tokens) == other.window.map(|w| w.tokens)
            && match (&self.used, &other.used) {
                (Some(a), Some(b)) => a.same_content(b),
                (None, None) => true,
                _ => false,
            }
    }

    pub fn active_used_tokens(&self) -> Option<u64> {
        match &self.used {
            Some(ContextUsageUsed::Report(r)) => Some(r.used_tokens),
            Some(ContextUsageUsed::Estimate { usage, .. }) => Some(usage.context_tokens()),
            Some(ContextUsageUsed::Percentage { percentage, .. }) => self
                .active_window_tokens()
                .map(|w| ((w as f64) * (percentage.clamp(0.0, 100.0) / 100.0)).round() as u64),
            Some(ContextUsageUsed::Unknown { .. }) | None => None,
        }
    }

    pub fn active_window_tokens(&self) -> Option<u64> {
        self.window.map(|w| w.tokens).filter(|&t| t > 0).or_else(|| match &self.used {
            Some(ContextUsageUsed::Report(r)) if r.window_tokens > 0 => Some(r.window_tokens),
            _ => None,
        })
    }

    fn effective_percentage(&self) -> Option<f64> {
        match &self.used {
            Some(ContextUsageUsed::Report(r)) if r.window_tokens > 0 => Some((r.used_tokens as f64 / r.window_tokens as f64) * 100.0),
            Some(ContextUsageUsed::Report(r)) => Some(r.percentage as f64),
            Some(ContextUsageUsed::Percentage { percentage, .. }) => Some(*percentage),
            Some(ContextUsageUsed::Estimate { usage, .. }) => self.active_window_tokens().map(|w| (usage.context_tokens() as f64 / w as f64) * 100.0),
            Some(ContextUsageUsed::Unknown { .. }) | None => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ThrottleDecision { Persist, Hold, Unchanged }

#[derive(Debug, Clone)]
struct ThrottleEntry { facts: ContextUsageFacts, persisted_at_ms: i64 }

#[derive(Debug, Default, Clone)]
pub struct TurnContextUsageThrottle {
    entries: BTreeMap<String, ThrottleEntry>,
    order: VecDeque<String>,
}

impl TurnContextUsageThrottle {
    pub fn new() -> Self { Self::default() }

    pub fn record(&mut self, turn_key: &str, facts: &ContextUsageFacts, now_ms: i64, flush: bool) -> ThrottleDecision {
        let Some(prev) = self.entries.get(turn_key) else {
            self.insert(turn_key, facts, now_ms);
            return ThrottleDecision::Persist;
        };
        if prev.facts.same_facts(facts) { return ThrottleDecision::Unchanged; }
        let window_changed = prev.facts.active_window_tokens() != facts.active_window_tokens();
        let elapsed = now_ms.saturating_sub(prev.persisted_at_ms) >= THROTTLE_ELAPSED_MS;
        if flush || window_changed || elapsed || exceeds_delta(&prev.facts, facts) {
            self.insert(turn_key, facts, now_ms);
            ThrottleDecision::Persist
        } else {
            ThrottleDecision::Hold
        }
    }

    pub fn clear_turn(&mut self, turn_key: &str) {
        self.entries.remove(turn_key);
        self.order.retain(|k| k != turn_key);
    }

    fn insert(&mut self, turn_key: &str, facts: &ContextUsageFacts, now_ms: i64) {
        if !self.entries.contains_key(turn_key) {
            while self.entries.len() >= MAX_THROTTLED_TURNS {
                match self.order.pop_front() {
                    Some(oldest) => { self.entries.remove(&oldest); }
                    None => break,
                }
            }
            self.order.push_back(turn_key.to_string());
        }
        self.entries.insert(turn_key.to_string(), ThrottleEntry { facts: facts.clone(), persisted_at_ms: now_ms });
    }
}

fn exceeds_delta(prev: &ContextUsageFacts, next: &ContextUsageFacts) -> bool {
    match (prev.effective_percentage(), next.effective_percentage()) {
        (Some(a), Some(b)) => (a - b).abs() >= THROTTLE_PERCENT_DELTA,
        (None, Some(_)) | (Some(_), None) => true,
        (None, None) => match (prev.active_used_tokens(), next.active_used_tokens()) {
            (Some(a), Some(b)) => ((a.abs_diff(b) as f64) / (a.max(1) as f64)) * 100.0 >= THROTTLE_PERCENT_DELTA,
            (None, Some(_)) | (Some(_), None) => true,
            (None, None) => false,
        },
    }
}

/// Parses Codex `/tokenUsage/last/totalTokens` and `/tokenUsage/modelContextWindow` ONLY.
/// Never reads cumulative `/tokenUsage/total`.
pub fn parse_codex_context_usage(update: &Value, at_ms: i64) -> Option<ContextUsageFacts> {
    let last = update.pointer("/tokenUsage/last")?;
    let window = update.pointer("/tokenUsage/modelContextWindow").and_then(Value::as_u64).filter(|&w| w > 0)
        .map(|tokens| ContextUsageWindow { tokens, captured_at: at_ms });
    let total = last.get("totalTokens").or_else(|| last.get("total_tokens")).and_then(Value::as_u64).unwrap_or(0);
    if total == 0 { return window.map(|w| ContextUsageFacts { window: Some(w), used: None }); }
    if window.is_none() { return Some(ContextUsageFacts::unknown(at_ms, None)); }
    let output_tokens = last.get("outputTokens").or_else(|| last.get("output_tokens")).and_then(Value::as_u64).unwrap_or(0);
    Some(ContextUsageFacts {
        window,
        used: Some(ContextUsageUsed::Estimate {
            usage: ContextTokenEstimate { input_tokens: total, output_tokens, ..Default::default() },
            captured_at: at_ms,
        }),
    })
}

/// Parses ACP `usage_update` frames (`used` + `size`), ignoring `billingOnly: true`.
pub fn parse_acp_usage_update(update: &Value, at_ms: i64) -> Option<ContextUsageFacts> {
    if update.get("billingOnly").and_then(Value::as_bool) == Some(true) { return None; }
    let usage = update.get("usage").unwrap_or(update);
    let used_tokens = usage.get("used").or_else(|| update.get("used")).and_then(Value::as_u64);
    let size = usage.get("size").or_else(|| update.get("size")).and_then(Value::as_u64).filter(|&s| s > 0);
    if used_tokens.is_none() && size.is_none() { return None; }
    Some(ContextUsageFacts {
        window: size.map(|tokens| ContextUsageWindow { tokens, captured_at: at_ms }),
        used: used_tokens.map(|tokens| ContextUsageUsed::Estimate {
            usage: ContextTokenEstimate { input_tokens: tokens, ..Default::default() },
            captured_at: at_ms,
        }),
    })
}

/// Parses root-frame assistant usage, ignoring subagent frames and zero-total replies.
pub fn parse_claude_assistant_usage(message: &Value, at_ms: i64) -> Option<ContextUsageFacts> {
    let has_parent = message.get("parent_tool_use_id").or_else(|| message.get("parentToolUseId")).is_some_and(|v| !v.is_null())
        || message.pointer("/message/parent_tool_use_id").or_else(|| message.pointer("/message/parentToolUseId")).is_some_and(|v| !v.is_null());
    if has_parent { return None; }
    let usage = message.pointer("/message/usage").or_else(|| message.get("usage"))?;
    let estimate = ContextTokenEstimate {
        input_tokens: usage.get("input_tokens").or_else(|| usage.get("inputTokens")).and_then(Value::as_u64).unwrap_or(0),
        cache_creation_input_tokens: usage.get("cache_creation_input_tokens").or_else(|| usage.get("cacheCreationInputTokens")).and_then(Value::as_u64).unwrap_or(0),
        cache_read_input_tokens: usage.get("cache_read_input_tokens").or_else(|| usage.get("cacheReadInputTokens")).and_then(Value::as_u64).unwrap_or(0),
        output_tokens: usage.get("output_tokens").or_else(|| usage.get("outputTokens")).and_then(Value::as_u64).unwrap_or(0),
    };
    if estimate.context_tokens() == 0 { return None; }
    Some(ContextUsageFacts { window: None, used: Some(ContextUsageUsed::Estimate { usage: estimate, captured_at: at_ms }) })
}

/// Parses a structured `get_context_usage` report payload.
pub fn parse_claude_context_report(value: &Value, at_ms: i64) -> Option<ContextUsageFacts> {
    let window_tokens = value.get("rawMaxTokens").or_else(|| value.get("raw_max_tokens"))
        .or_else(|| value.get("maxTokens")).or_else(|| value.get("max_tokens"))
        .and_then(Value::as_u64).filter(|&w| w > 0)?;
    let used_tokens = value.get("totalTokens").or_else(|| value.get("total_tokens")).and_then(Value::as_u64)?;
    let percentage = value.get("percentage").and_then(Value::as_f64).map(|p| p.round().clamp(0.0, 100.0) as u64)
        .unwrap_or_else(|| ((used_tokens as f64 / window_tokens as f64) * 100.0).round().clamp(0.0, 100.0) as u64);
    let auto_compact_at_tokens = if value.get("isAutoCompactEnabled").or_else(|| value.get("is_auto_compact_enabled")).and_then(Value::as_bool).unwrap_or(false) {
        value.get("autoCompactThreshold").or_else(|| value.get("auto_compact_threshold")).and_then(Value::as_u64)
    } else { None };
    let categories = value.get("categories").and_then(Value::as_array).map(|arr| {
        arr.iter().filter_map(|item| {
            let name = item.get("name").and_then(Value::as_str)?.trim().to_string();
            let tokens = item.get("tokens").and_then(Value::as_u64)?;
            let deferred = item.get("isDeferred").or_else(|| item.get("is_deferred")).or_else(|| item.get("deferred")).and_then(Value::as_bool).unwrap_or(false);
            Some(ContextUsageCategory { name, tokens, deferred })
        }).collect()
    }).unwrap_or_default();
    let model = value.get("model").and_then(Value::as_str).unwrap_or("").to_string();
    Some(ContextUsageFacts {
        window: Some(ContextUsageWindow { tokens: window_tokens, captured_at: at_ms }),
        used: Some(ContextUsageUsed::Report(ContextUsageReport { model, used_tokens, window_tokens, percentage, auto_compact_at_tokens, categories, captured_at: at_ms })),
    })
}

/// Extracts main-thread `contextWindow` from `result.modelUsage`.
pub fn parse_claude_model_usage_window(result: &Value, active_model: Option<&str>) -> Option<u64> {
    let map = result.get("modelUsage").or_else(|| result.get("model_usage"))?.as_object()?;
    let read_win = |v: &Value| v.get("contextWindow").or_else(|| v.get("context_window")).and_then(Value::as_u64).filter(|&w| w > 0);
    if let Some(model) = active_model.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(w) = map.get(model).and_then(read_win) { return Some(w); }
        let lower = model.to_ascii_lowercase();
        if let Some((_, v)) = map.iter().find(|(k, _)| { let kl = k.to_ascii_lowercase(); kl == lower || kl.starts_with(&lower) || lower.starts_with(&kl) }) {
            return read_win(v);
        }
    }
    if map.len() == 1 { return map.values().next().and_then(read_win); }
    None
}

fn strip_ansi(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() { if next.is_ascii_alphabetic() { break; } }
            continue;
        }
        out.push(ch);
    }
    out
}

fn parse_token_number(raw: &str) -> Option<u64> {
    let clean = raw.trim().replace(',', "");
    if let Some(n) = clean.strip_suffix('k').or_else(|| clean.strip_suffix('K')) { return n.parse::<f64>().ok().map(|v| (v * 1_000.0).round() as u64); }
    if let Some(n) = clean.strip_suffix('m').or_else(|| clean.strip_suffix('M')) { return n.parse::<f64>().ok().map(|v| (v * 1_000_000.0).round() as u64); }
    clean.parse::<u64>().ok()
}

/// Parses `Context window: <N> tokens (<P>% used)` text reports and indented category bars.
pub fn parse_omp_context_report(text: &str, at_ms: i64) -> Option<ContextUsageFacts> {
    let (mut used_tokens, mut percentage, mut categories) = (None, None, Vec::new());
    for line in strip_ansi(text).lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("Context window:") {
            used_tokens = rest.split_whitespace().next().and_then(parse_token_number);
            if let (Some(open), Some(pct)) = (rest.find('('), rest.find('%')) {
                if pct > open { percentage = rest[open + 1..pct].trim().parse::<f64>().ok(); }
            }
            continue;
        }
        if (line.starts_with(' ') || line.starts_with('\t')) && used_tokens.is_some() {
            if let Some((label, right)) = trimmed.split_once(':') {
                let name = label.trim().trim_matches(|c: char| !c.is_alphanumeric() && !matches!(c, ' ' | '_' | '-')).trim().to_string();
                if let (false, Some(tokens)) = (name.is_empty(), right.split_whitespace().find_map(parse_token_number)) {
                    categories.push(ContextUsageCategory { name, tokens, deferred: false });
                }
            }
        }
    }
    match (used_tokens, percentage) {
        (Some(used), Some(pct)) if pct > 0.0 => {
            let window_tokens = ((used as f64) / (pct / 100.0)).round() as u64;
            Some(ContextUsageFacts {
                window: Some(ContextUsageWindow { tokens: window_tokens, captured_at: at_ms }),
                used: Some(ContextUsageUsed::Report(ContextUsageReport { model: String::new(), used_tokens: used, window_tokens, percentage: pct.round().clamp(0.0, 100.0) as u64, auto_compact_at_tokens: None, categories, captured_at: at_ms })),
            })
        }
        (None, Some(pct)) => Some(ContextUsageFacts { window: None, used: Some(ContextUsageUsed::Percentage { percentage: pct, captured_at: at_ms }) }),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn merge_newer_and_unknown_reset() {
        let win = ContextUsageWindow { tokens: 200_000, captured_at: 100 };
        let initial = ContextUsageFacts { window: Some(win), used: Some(ContextUsageUsed::Estimate { usage: ContextTokenEstimate { input_tokens: 10_000, cache_read_input_tokens: 5_000, ..Default::default() }, captured_at: 100 }) };
        assert_eq!(initial.active_used_tokens(), Some(15_000));
        let merged = initial.merge_newer(&ContextUsageFacts::unknown(200, Some(win)));
        assert_eq!(merged.active_window_tokens(), Some(200_000));
        assert_eq!(merged.active_used_tokens(), None);
        let stale = ContextUsageFacts { window: Some(ContextUsageWindow { tokens: 100_000, captured_at: 50 }), used: initial.used.clone() };
        assert_eq!(merged.merge_newer(&stale).active_window_tokens(), Some(200_000));
        assert_eq!(merged.merge_newer(&stale).active_used_tokens(), None);
        assert!(initial.same_facts(&ContextUsageFacts { window: Some(ContextUsageWindow { tokens: 200_000, captured_at: 999 }), used: initial.used.clone() }));
    }

    #[test]
    fn throttle_rules_and_bound() {
        let mut throttle = TurnContextUsageThrottle::new();
        let f = |used: u64, win: u64, at: i64| ContextUsageFacts { window: Some(ContextUsageWindow { tokens: win, captured_at: at }), used: Some(ContextUsageUsed::Estimate { usage: ContextTokenEstimate { input_tokens: used, ..Default::default() }, captured_at: at }) };
        assert_eq!(throttle.record("t1", &f(10_000, 100_000, 0), 0, false), ThrottleDecision::Persist);
        assert_eq!(throttle.record("t1", &f(10_000, 100_000, 100), 100, false), ThrottleDecision::Unchanged);
        assert_eq!(throttle.record("t1", &f(12_000, 100_000, 1_000), 1_000, false), ThrottleDecision::Hold);
        assert_eq!(throttle.record("t1", &f(15_000, 100_000, 2_000), 2_000, false), ThrottleDecision::Persist);
        assert_eq!(throttle.record("t1", &f(16_000, 100_000, 17_000), 17_000, false), ThrottleDecision::Persist);
        assert_eq!(throttle.record("t1", &f(16_000, 200_000, 17_100), 17_100, false), ThrottleDecision::Persist);
        assert_eq!(throttle.record("t1", &f(16_500, 200_000, 17_200), 17_200, true), ThrottleDecision::Persist);
        for i in 0..70 { throttle.record(&format!("turn-{i}"), &f(1_000, 100_000, i), i, false); }
        assert!(throttle.entries.len() <= MAX_THROTTLED_TURNS);
    }

    #[test]
    fn provider_parsers_cover_all_sources() {
        let codex = parse_codex_context_usage(&json!({ "tokenUsage": { "total": { "totalTokens": 999_999 }, "last": { "totalTokens": 4_200, "outputTokens": 200 }, "modelContextWindow": 200_000 } }), 10).unwrap();
        assert_eq!((codex.active_used_tokens(), codex.active_window_tokens()), (Some(4_200), Some(200_000)));
        assert!(matches!(parse_codex_context_usage(&json!({ "tokenUsage": { "last": { "totalTokens": 4_200 } } }), 11).unwrap().used, Some(ContextUsageUsed::Unknown { .. })));
        assert!(parse_acp_usage_update(&json!({ "billingOnly": true, "used": 500, "size": 10_000 }), 12).is_none());
        let acp = parse_acp_usage_update(&json!({ "used": 24_000, "size": 1_000_000 }), 12).unwrap();
        assert_eq!((acp.active_used_tokens(), acp.active_window_tokens()), (Some(24_000), Some(1_000_000)));
        assert!(parse_claude_assistant_usage(&json!({ "parent_tool_use_id": "tu-1", "message": { "usage": { "input_tokens": 100 } } }), 13).is_none());
        assert!(parse_claude_assistant_usage(&json!({ "message": { "usage": { "input_tokens": 0, "output_tokens": 5 } } }), 13).is_none());
        assert_eq!(parse_claude_assistant_usage(&json!({ "message": { "usage": { "input_tokens": 10, "cache_creation_input_tokens": 20, "cache_read_input_tokens": 30, "output_tokens": 5 } } }), 13).unwrap().active_used_tokens(), Some(60));
        let report = parse_claude_context_report(&json!({ "model": "m-1", "totalTokens": 50_000, "rawMaxTokens": 200_000, "percentage": 25, "isAutoCompactEnabled": true, "autoCompactThreshold": 180_000, "categories": [{ "name": "Tools", "tokens": 5_000, "isDeferred": true }] }), 14).unwrap();
        assert_eq!((report.active_used_tokens(), report.active_window_tokens()), (Some(50_000), Some(200_000)));
        assert_eq!(parse_claude_model_usage_window(&json!({ "modelUsage": { "m-1": { "contextWindow": 200_000 }, "m-2": { "contextWindow": 100_000 } } }), Some("m-1")), Some(200_000));
        let omp = parse_omp_context_report("\x1b[32mContext window: 50,000 tokens (25% used)\x1b[0m\n  System prompt: 5,000 tokens\n", 15).unwrap();
        assert_eq!((omp.active_used_tokens(), omp.active_window_tokens()), (Some(50_000), Some(200_000)));
    }
}
