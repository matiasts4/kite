use std::collections::{BTreeSet, HashMap};

use serde::{Deserialize, Serialize};

/// Minimal message projection used to plan closed-round reasoning drops.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReasoningMessageView {
    pub id: String,
    pub role: String,
    pub is_reasoning: bool,
    pub is_tool_call: bool,
    pub is_tool_result: bool,
    pub tool_call_id: Option<String>,
    pub text_len: usize,
}

/// Configuration for closed-round reasoning drop.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReasoningDropConfig {
    pub enabled: bool,
    pub threshold_chars: usize,
    pub tail: bool,
    pub strict_echo: bool,
}

impl Default for ReasoningDropConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            threshold_chars: 2048,
            tail: false,
            strict_echo: false,
        }
    }
}

/// Collect the contiguous `is_reasoning` run immediately preceding `anchor_idx`,
/// skipping any trailing non-reasoning assistant text messages between the run
/// and `anchor_idx`. If total reasoning chars exceed `threshold_chars`, insert
/// all IDs from that run into `drops`.
fn collect_preceding_reasoning_run(
    messages: &[ReasoningMessageView],
    anchor_idx: usize,
    threshold_chars: usize,
    drops: &mut BTreeSet<String>,
) {
    if anchor_idx == 0 {
        return;
    }

    let mut idx = anchor_idx;
    // Phase 1: skip non-reasoning assistant text messages directly before anchor.
    while idx > 0 {
        let prev = &messages[idx - 1];
        if prev.role == "assistant"
            && !prev.is_reasoning
            && !prev.is_tool_call
            && !prev.is_tool_result
        {
            idx -= 1;
        } else {
            break;
        }
    }

    // Phase 2: collect contiguous `is_reasoning` run.
    let mut run_ids: Vec<&str> = Vec::new();
    let mut total_chars = 0usize;
    while idx > 0 {
        let prev = &messages[idx - 1];
        if prev.is_reasoning {
            run_ids.push(prev.id.as_str());
            total_chars = total_chars.saturating_add(prev.text_len);
            idx -= 1;
        } else {
            break;
        }
    }

    if !run_ids.is_empty() && total_chars > threshold_chars {
        for id in run_ids {
            drops.insert(id.to_string());
        }
    }
}

/// Plan reasoning/thinking message IDs eligible for omission from closed rounds.
///
/// Rules:
/// - Returns empty set immediately when `!config.enabled || config.strict_echo || messages.is_empty()`.
/// - A tool round at index `i` is CLOSED iff its matching `tool_result` exists at
///   `ri > i` AND `ri < messages.len() - 1` (at least one message follows it).
///   In-flight rounds are never touched.
/// - Walks backward from `i` skipping assistant text messages to collect the
///   contiguous preceding `is_reasoning` run; if summed `text_len > config.threshold_chars`,
///   adds all reasoning IDs in that run to the drop set.
/// - When `config.tail` is true, also covers closed non-final assistant text messages
///   (`i < messages.len() - 1`).
pub fn plan_closed_round_reasoning_drops(
    messages: &[ReasoningMessageView],
    config: &ReasoningDropConfig,
) -> BTreeSet<String> {
    let mut drops = BTreeSet::new();
    if !config.enabled || config.strict_echo || messages.is_empty() {
        return drops;
    }

    let mut first_result_idx: HashMap<&str, usize> = HashMap::new();
    for (idx, msg) in messages.iter().enumerate() {
        if msg.is_tool_result {
            if let Some(cid) = msg.tool_call_id.as_deref() {
                first_result_idx.entry(cid).or_insert(idx);
            }
        }
    }

    let last_idx = messages.len() - 1;
    for (i, msg) in messages.iter().enumerate() {
        let is_closed_tool_round = msg.is_tool_call
            && msg
                .tool_call_id
                .as_deref()
                .and_then(|cid| first_result_idx.get(cid).copied())
                .is_some_and(|ri| ri > i && ri < last_idx);

        let is_closed_assistant_tail = config.tail
            && i < last_idx
            && msg.role == "assistant"
            && !msg.is_reasoning
            && !msg.is_tool_call
            && !msg.is_tool_result;

        if is_closed_tool_round || is_closed_assistant_tail {
            collect_preceding_reasoning_run(messages, i, config.threshold_chars, &mut drops);
        }
    }

    drops
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reasoning(id: &str, len: usize) -> ReasoningMessageView {
        ReasoningMessageView {
            id: id.to_string(),
            role: "assistant".to_string(),
            is_reasoning: true,
            is_tool_call: false,
            is_tool_result: false,
            tool_call_id: None,
            text_len: len,
        }
    }

    fn assistant_text(id: &str, len: usize) -> ReasoningMessageView {
        ReasoningMessageView {
            id: id.to_string(),
            role: "assistant".to_string(),
            is_reasoning: false,
            is_tool_call: false,
            is_tool_result: false,
            tool_call_id: None,
            text_len: len,
        }
    }

    fn tool_call(id: &str, call_id: &str) -> ReasoningMessageView {
        ReasoningMessageView {
            id: id.to_string(),
            role: "assistant".to_string(),
            is_reasoning: false,
            is_tool_call: true,
            is_tool_result: false,
            tool_call_id: Some(call_id.to_string()),
            text_len: 32,
        }
    }

    fn tool_result(id: &str, call_id: &str) -> ReasoningMessageView {
        ReasoningMessageView {
            id: id.to_string(),
            role: "user".to_string(),
            is_reasoning: false,
            is_tool_call: false,
            is_tool_result: true,
            tool_call_id: Some(call_id.to_string()),
            text_len: 64,
        }
    }

    #[test]
    fn drops_closed_round_reasoning_and_spares_inflight_round() {
        let msgs = vec![
            reasoning("r1a", 1200),
            reasoning("r1b", 1200),
            assistant_text("a1", 40),
            tool_call("tc1", "c1"),
            tool_result("tr1", "c1"),
            // Round 2: result is the final message -> still in-flight!
            reasoning("r2", 5000),
            tool_call("tc2", "c2"),
            tool_result("tr2", "c2"),
        ];

        let drops = plan_closed_round_reasoning_drops(&msgs, &ReasoningDropConfig::default());
        assert!(drops.contains("r1a"));
        assert!(drops.contains("r1b"));
        assert!(!drops.contains("r2"));
        assert!(!drops.contains("a1"));
    }

    #[test]
    fn respects_strict_echo_and_enabled_kill_switches() {
        let msgs = vec![
            reasoning("r1", 4096),
            tool_call("tc1", "c1"),
            tool_result("tr1", "c1"),
            assistant_text("final", 20),
        ];

        let strict_cfg = ReasoningDropConfig {
            strict_echo: true,
            ..Default::default()
        };
        assert!(plan_closed_round_reasoning_drops(&msgs, &strict_cfg).is_empty());

        let disabled_cfg = ReasoningDropConfig {
            enabled: false,
            ..Default::default()
        };
        assert!(plan_closed_round_reasoning_drops(&msgs, &disabled_cfg).is_empty());
    }

    #[test]
    fn respects_threshold_and_tail_option() {
        let msgs = vec![
            reasoning("r_small", 2048), // not > 2048
            tool_call("tc1", "c1"),
            tool_result("tr1", "c1"),
            reasoning("r_tail", 3000),
            assistant_text("a_mid", 50),
            assistant_text("a_final", 50),
        ];

        let no_tail = plan_closed_round_reasoning_drops(&msgs, &ReasoningDropConfig::default());
        assert!(no_tail.is_empty());

        let with_tail = plan_closed_round_reasoning_drops(
            &msgs,
            &ReasoningDropConfig {
                tail: true,
                ..Default::default()
            },
        );
        assert!(with_tail.contains("r_tail"));
        assert!(!with_tail.contains("r_small"));
    }
}
