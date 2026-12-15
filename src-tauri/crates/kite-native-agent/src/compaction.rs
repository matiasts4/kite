//! Two-stage token-budget compaction for Native Fast Lane message histories (`S4`).
//!
//! - **Stage 1**: Above 75% of `token_budget`, keeps the most recent turns
//!   untouched and replaces older oversized `NativeRole::Tool` outputs
//!   (> 1,200 chars) with deterministic excerpt/hash stubs while preserving
//!   `tool_call_id`.
//! - **Stage 2**: If still above 75% of `token_budget`, collapses the oldest
//!   non-system exchanges into a single `[Compacted Conversation Summary]`
//!   recap message while keeping system messages, the latest 2 turns, and
//!   `Assistant(tool_calls) -> Tool` pairing intact.

use std::collections::HashMap;

use super::types::{NativeMessage, NativeRole};

/// Trigger compaction once estimated conversation tokens exceed 75% of budget.
pub const COMPACTION_THRESHOLD_RATIO: f64 = 0.75;

const STAGE1_TOOL_OUTPUT_CHAR_THRESHOLD: usize = 1_200;
const STAGE1_HEAD_CHARS: usize = 200;
const STAGE1_TAIL_CHARS: usize = 120;
const COMPACTED_TOOL_PREFIX: &str = "[compacted tool output ";
const COMPACTED_SUMMARY_PREFIX: &str = "[Compacted Conversation Summary]";
const STAGE2_MAX_BULLETS: usize = 12;
const STAGE2_BULLET_EXCERPT_CHARS: usize = 140;
const FAST_PATH_THRESHOLD_RATIO: f64 = 0.35;

/// Persistent per-session fold and view-latch state across Native ReAct steps.
#[derive(Debug, Clone, Default)]
pub struct CompactionSessionState {
    pub fold_state: kite_ctx::FoldState,
    pub view_latch: kite_ctx::ViewLatchState,
    pub next_fold_seq: u64,
}

/// Outcome returned by [`compact_messages_with_engine`].
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CompactionOutcome {
    pub changed: bool,
    pub fast_path_skipped: bool,
    pub ccr_spills: usize,
    pub fold_event: Option<kite_ctx::FoldEventSample>,
}

/// Deterministic fast token estimate across all messages in `messages`.
pub fn estimate_tokens(messages: &[NativeMessage]) -> usize {
    messages.iter().map(estimate_message_tokens).sum()
}

fn estimate_message_tokens(msg: &NativeMessage) -> usize {
    let mut tokens = 4usize;
    tokens += kite_ctx::tokens::estimate_tokens(&msg.content);
    if let Some(id) = msg.tool_call_id.as_deref() {
        tokens += kite_ctx::tokens::estimate_tokens(id) + 2;
    }
    for call in &msg.tool_calls {
        tokens += 4
            + kite_ctx::tokens::estimate_tokens(&call.id)
            + kite_ctx::tokens::estimate_tokens(&call.name)
            + kite_ctx::tokens::estimate_tokens(&call.arguments);
    }
    tokens
}

fn threshold_for_budget(token_budget: usize) -> usize {
    ((token_budget as f64) * COMPACTION_THRESHOLD_RATIO) as usize
}

fn is_summary_recap(msg: &NativeMessage) -> bool {
    msg.content.trim_start().starts_with(COMPACTED_SUMMARY_PREFIX)
}

fn compact_tool_stub(tool_call_id: Option<&str>, raw: &str) -> String {
    let total_chars = raw.chars().count();
    let total_lines = raw.lines().count().max(1);
    let digest = kite_ctx::tokens::short_hash(raw);
    let head: String = raw.chars().take(STAGE1_HEAD_CHARS).collect();
    let tail: String = raw
        .chars()
        .skip(total_chars.saturating_sub(STAGE1_TAIL_CHARS))
        .collect();
    format!(
        "{COMPACTED_TOOL_PREFIX}id={} sha={} lines={} chars={}]\n{}\n...\n{}",
        tool_call_id.unwrap_or("unknown"),
        digest,
        total_lines,
        total_chars,
        head.trim_end(),
        tail.trim_start()
    )
}

fn stage1_protected_start(messages: &[NativeMessage]) -> usize {
    let user_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == NativeRole::User && !is_summary_recap(m))
        .map(|(idx, _)| idx)
        .collect();

    if user_indices.len() >= 3 {
        return user_indices[user_indices.len() - 2];
    }
    if user_indices.len() == 2 {
        return user_indices[1];
    }

    let assistant_indices: Vec<usize> = messages
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == NativeRole::Assistant)
        .map(|(idx, _)| idx)
        .collect();

    if assistant_indices.len() >= 2 {
        return assistant_indices[assistant_indices.len() - 1];
    }

    messages.len()
}

fn stage2_protected_start(dialogue: &[NativeMessage]) -> usize {
    let user_indices: Vec<usize> = dialogue
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == NativeRole::User && !is_summary_recap(m))
        .map(|(idx, _)| idx)
        .collect();

    if user_indices.len() >= 3 {
        return user_indices[user_indices.len() - 2];
    }

    let assistant_indices: Vec<usize> = dialogue
        .iter()
        .enumerate()
        .filter(|(_, m)| m.role == NativeRole::Assistant)
        .map(|(idx, _)| idx)
        .collect();

    if assistant_indices.len() >= 3 {
        return assistant_indices[assistant_indices.len() - 2];
    }

    0
}

fn single_line_excerpt(raw: &str, max_chars: usize) -> String {
    let collapsed = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let count = collapsed.chars().count();
    if count <= max_chars {
        return collapsed;
    }
    let keep = max_chars.saturating_sub(3);
    let mut clipped: String = collapsed.chars().take(keep).collect();
    clipped.push_str("...");
    clipped
}

fn build_compacted_summary(collapsed: &[NativeMessage]) -> NativeMessage {
    let mut lines = vec![format!(
        "{COMPACTED_SUMMARY_PREFIX} ({} earlier messages collapsed)",
        collapsed.len()
    )];

    let mut bullet_count = 0usize;
    for msg in collapsed {
        if bullet_count >= STAGE2_MAX_BULLETS {
            let remaining = collapsed.len().saturating_sub(bullet_count);
            if remaining > 0 {
                lines.push(format!("- ... ({remaining} additional messages omitted)"));
            }
            break;
        }
        let role_label = match msg.role {
            NativeRole::System => "System",
            NativeRole::User => "User",
            NativeRole::Assistant => "Assistant",
            NativeRole::Tool => "Tool",
        };
        let body = if !msg.content.trim().is_empty() {
            single_line_excerpt(&msg.content, STAGE2_BULLET_EXCERPT_CHARS)
        } else if !msg.tool_calls.is_empty() {
            let names: Vec<&str> = msg.tool_calls.iter().map(|tc| tc.name.as_str()).collect();
            format!("called tools: {}", names.join(", "))
        } else {
            "(empty)".to_string()
        };
        if let Some(id) = msg.tool_call_id.as_deref() {
            lines.push(format!("- {role_label} [{id}]: {body}"));
        } else {
            lines.push(format!("- {role_label}: {body}"));
        }
        bullet_count += 1;
    }

    NativeMessage {
        role: NativeRole::User,
        content: lines.join("\n"),
        tool_call_id: None,
        tool_calls: Vec::new(),
        reasoning: None,
    }
}

fn ccr_tool_stub(
    ccr: Option<&kite_ctx::CcrStore>,
    tool_call_id: Option<&str>,
    raw: &str,
) -> (String, bool) {
    let fallback = compact_tool_stub(tool_call_id, raw);
    let Some(store) = ccr else {
        return (fallback, false);
    };
    match store.put(raw, &fallback, "native_tool_stage1", "native_agent") {
        Ok(hash) => {
            let total_chars = raw.chars().count();
            let total_lines = raw.lines().count().max(1);
            let head = single_line_excerpt(raw, STAGE1_HEAD_CHARS);
            let stub = format!(
                "{COMPACTED_TOOL_PREFIX}id={} <<ccr:{}>> lines={} chars={}]\n{}",
                tool_call_id.unwrap_or("unknown"),
                hash,
                total_lines,
                total_chars,
                head
            );
            (stub, true)
        }
        Err(_) => (fallback, false),
    }
}

fn to_fold_role(role: NativeRole) -> kite_ctx::FoldRole {
    match role {
        NativeRole::System => kite_ctx::FoldRole::System,
        NativeRole::User => kite_ctx::FoldRole::User,
        NativeRole::Assistant => kite_ctx::FoldRole::Assistant,
        NativeRole::Tool => kite_ctx::FoldRole::Tool,
    }
}

fn to_fold_message(id: String, msg: &NativeMessage) -> kite_ctx::FoldMessage {
    let content_type = match msg.role {
        NativeRole::Tool => kite_ctx::FoldContentType::ToolResult,
        NativeRole::Assistant if !msg.tool_calls.is_empty() => kite_ctx::FoldContentType::ToolCall,
        _ => kite_ctx::FoldContentType::Text,
    };
    let tool_call_id = msg
        .tool_call_id
        .clone()
        .or_else(|| msg.tool_calls.first().map(|tc| tc.id.clone()));
    kite_ctx::FoldMessage {
        id,
        role: to_fold_role(msg.role),
        content_type,
        text: msg.content.clone(),
        tool_name: msg.tool_calls.first().map(|tc| tc.name.clone()),
        tool_call_id,
    }
}

/// Applies 2-stage token-budget compaction in-place when `estimate_tokens(messages)`
/// exceeds 75% of `token_budget`, pinning the first user message unconditionally
/// when Stage 2 runs. Returns `true` if `messages` was modified.
pub fn compact_messages(messages: &mut Vec<NativeMessage>, token_budget: usize) -> bool {
    if token_budget == 0 || messages.is_empty() {
        return false;
    }
    let threshold = threshold_for_budget(token_budget);
    if estimate_tokens(messages) <= threshold {
        return false;
    }

    let mut changed = false;

    // Stage 1: Compact older large tool outputs (> 1,200 chars) while preserving recent turns.
    let stage1_keep_from = stage1_protected_start(messages);
    for msg in messages.iter_mut().take(stage1_keep_from) {
        if msg.role == NativeRole::Tool
            && !msg.content.starts_with(COMPACTED_TOOL_PREFIX)
            && msg.content.chars().count() > STAGE1_TOOL_OUTPUT_CHAR_THRESHOLD
        {
            msg.content = compact_tool_stub(msg.tool_call_id.as_deref(), &msg.content);
            changed = true;
        }
    }

    if estimate_tokens(messages) <= threshold {
        return changed;
    }

    // Stage 2: Collapse oldest non-system dialogue/tool exchanges into a single recap message,
    // pinning the first user message unconditionally and preserving the latest 2 turns.
    let mut system_msgs: Vec<NativeMessage> = Vec::new();
    let mut dialogue: Vec<NativeMessage> = Vec::new();
    for msg in messages.drain(..) {
        if msg.role == NativeRole::System && !is_summary_recap(&msg) {
            system_msgs.push(msg);
        } else {
            dialogue.push(msg);
        }
    }

    let keep_from = stage2_protected_start(&dialogue);
    if keep_from > 0 && keep_from < dialogue.len() {
        let first_user_idx = dialogue[..keep_from]
            .iter()
            .position(|m| m.role == NativeRole::User && !is_summary_recap(m));
        let kept_tail = dialogue.split_off(keep_from);
        let mut to_collapse = Vec::new();
        let mut pinned_first_user: Option<NativeMessage> = None;
        for (idx, msg) in dialogue.into_iter().enumerate() {
            if Some(idx) == first_user_idx {
                pinned_first_user = Some(msg);
            } else {
                to_collapse.push(msg);
            }
        }
        messages.extend(system_msgs);
        if let Some(first_user) = pinned_first_user {
            messages.push(first_user);
        }
        if !to_collapse.is_empty() {
            messages.push(build_compacted_summary(&to_collapse));
            changed = true;
        }
        messages.extend(kept_tail);
    } else {
        messages.extend(system_msgs);
        messages.extend(dialogue);
    }

    changed
}

/// Reversible, CCR-backed, view-latched, incremental hierarchical compaction for
/// Native Fast Lane ReAct loops.
pub fn compact_messages_with_engine(
    messages: &mut Vec<NativeMessage>,
    token_budget: usize,
    ccr: Option<&kite_ctx::CcrStore>,
    state: &mut CompactionSessionState,
) -> CompactionOutcome {
    if token_budget == 0 || messages.is_empty() {
        return CompactionOutcome::default();
    }

    let current_tokens = estimate_tokens(messages);
    let has_active_blocks = state
        .fold_state
        .blocks
        .iter()
        .any(|b| b.active && !b.restored_inline);
    let fast_path_limit = ((token_budget as f64) * FAST_PATH_THRESHOLD_RATIO) as usize;
    if current_tokens < fast_path_limit && !has_active_blocks {
        return CompactionOutcome {
            changed: false,
            fast_path_skipped: true,
            ccr_spills: 0,
            fold_event: None,
        };
    }

    let threshold = threshold_for_budget(token_budget);
    if current_tokens <= threshold {
        return CompactionOutcome::default();
    }

    let mut changed = false;
    let mut ccr_spills = 0usize;

    // Stage 1: CCR-backed tool output compaction stabilized by ViewLatch.
    let stage1_keep_from = stage1_protected_start(messages);
    let mut pre_fold: Vec<kite_ctx::FoldMessage> = Vec::with_capacity(messages.len());
    let mut post_fold: Vec<kite_ctx::FoldMessage> = Vec::with_capacity(messages.len());

    for (idx, msg) in messages.iter().enumerate() {
        let raw_id = format!("s1_{idx}");
        if !state.fold_state.ref_by_raw.contains_key(&raw_id) {
            if state.fold_state.next_ref_num == 0 {
                state.fold_state.next_ref_num = 1;
            }
            let r = kite_ctx::format_ref(state.fold_state.next_ref_num);
            state.fold_state.next_ref_num += 1;
            state.fold_state.ref_by_raw.insert(raw_id.clone(), r.clone());
            state.fold_state.raw_by_ref.insert(r, raw_id.clone());
        }
        let pre_msg = to_fold_message(raw_id, msg);
        let mut post_msg = pre_msg.clone();
        if idx < stage1_keep_from
            && msg.role == NativeRole::Tool
            && !msg.content.starts_with(COMPACTED_TOOL_PREFIX)
            && !msg.content.contains("<<ccr:")
            && msg.content.chars().count() > STAGE1_TOOL_OUTPUT_CHAR_THRESHOLD
        {
            let (stub, spilled) = ccr_tool_stub(ccr, msg.tool_call_id.as_deref(), &msg.content);
            if spilled {
                ccr_spills += 1;
            }
            post_msg.text = stub;
        }
        pre_fold.push(pre_msg);
        post_fold.push(post_msg);
    }

    let digest = kite_ctx::view_latch_config_digest(
        true,
        ccr.is_some(),
        STAGE1_TOOL_OUTPUT_CHAR_THRESHOLD,
    );
    let latched = kite_ctx::apply_view_latch(
        &pre_fold,
        &post_fold,
        &state.fold_state.ref_by_raw,
        &mut state.view_latch,
        &digest,
    );
    for (msg, latched_msg) in messages.iter_mut().zip(latched.into_iter()) {
        if msg.content != latched_msg.text {
            msg.content = latched_msg.text;
            changed = true;
        }
    }

    if estimate_tokens(messages) <= threshold {
        return CompactionOutcome {
            changed,
            fast_path_skipped: false,
            ccr_spills,
            fold_event: None,
        };
    }

    // Stage 2: Incremental hierarchical fold with unconditional first-user pin.
    let view_before = estimate_tokens(messages) as u64;
    let mut system_msgs: Vec<NativeMessage> = Vec::new();
    let mut dialogue: Vec<NativeMessage> = Vec::new();
    for msg in messages.drain(..) {
        if msg.role == NativeRole::System && !is_summary_recap(&msg) {
            system_msgs.push(msg);
        } else {
            dialogue.push(msg);
        }
    }

    let keep_from = stage2_protected_start(&dialogue);
    let fold_cfg = kite_ctx::FoldConfig {
        window_tokens: token_budget,
        fast_path_ratio: FAST_PATH_THRESHOLD_RATIO,
        min_context_ratio: 0.45,
        growth_floor_tokens: (token_budget / 4).min(50_000).max(1),
        preserve_recent_messages: dialogue.len().saturating_sub(keep_from).max(2),
        ..kite_ctx::FoldConfig::default()
    };

    let mut orig_by_id: HashMap<String, NativeMessage> = HashMap::with_capacity(dialogue.len());
    let mut fold_msgs: Vec<kite_ctx::FoldMessage> = Vec::with_capacity(dialogue.len());
    for (idx, msg) in dialogue.iter().enumerate() {
        let id = format!("dlg_{idx}");
        orig_by_id.insert(id.clone(), msg.clone());
        fold_msgs.push(to_fold_message(id, msg));
    }

    let turn_out = kite_ctx::process_turn(
        &fold_msgs,
        &state.fold_state,
        &fold_cfg,
        estimate_tokens(&dialogue),
    );
    state.fold_state = turn_out.state;

    let mut fold_event: Option<kite_ctx::FoldEventSample> = None;
    if keep_from > 0 && keep_from < fold_msgs.len() {
        let first_user_idx = dialogue[..keep_from]
            .iter()
            .position(|m| m.role == NativeRole::User && !is_summary_recap(m));
        let span_indices: Vec<usize> = (0..keep_from)
            .filter(|&i| Some(i) != first_user_idx)
            .collect();

        if let (Some(&first_idx), Some(&last_idx)) = (span_indices.first(), span_indices.last()) {
            let start_ref = state
                .fold_state
                .ref_by_raw
                .get(&fold_msgs[first_idx].id)
                .cloned();
            let end_ref = state
                .fold_state
                .ref_by_raw
                .get(&fold_msgs[last_idx].id)
                .cloned();

            if let (Some(start_ref), Some(end_ref)) = (start_ref, end_ref) {
                let spec = kite_ctx::FoldRangeSpec {
                    start_ref,
                    end_ref,
                    summary: String::new(),
                    topic: Some("native_react_history".to_string()),
                };
                let apply_res = kite_ctx::apply_fold(
                    &fold_msgs,
                    &state.fold_state,
                    &[spec],
                    &fold_cfg,
                    ccr,
                );
                if apply_res.blocks_created > 0 {
                    state.fold_state = apply_res.state;
                    kite_ctx::reset_view_latches(&mut state.view_latch);
                    let post_turn = kite_ctx::process_turn(
                        &fold_msgs,
                        &state.fold_state,
                        &fold_cfg,
                        estimate_tokens(&dialogue),
                    );
                    state.fold_state = post_turn.state;

                    messages.extend(system_msgs);
                    for fm in post_turn.messages {
                        if let Some(orig) = orig_by_id.remove(&fm.id) {
                            messages.push(orig);
                        } else {
                            messages.push(NativeMessage {
                                role: NativeRole::User,
                                content: fm.text,
                                tool_call_id: None,
                                tool_calls: Vec::new(),
                                reasoning: None,
                            });
                        }
                    }

                    let view_after = estimate_tokens(messages) as u64;
                    state.next_fold_seq += 1;
                    let block_id = apply_res
                        .created_block_ids
                        .first()
                        .cloned()
                        .unwrap_or_else(|| format!("b{}", state.next_fold_seq));
                    fold_event = Some(kite_ctx::FoldEventSample {
                        fold_seq: state.next_fold_seq,
                        block_id,
                        at_ms: kite_ctx::now_unix_secs() * 1000,
                        removed_tokens: apply_res.tokens_compressed as u64,
                        summary_tokens: apply_res.summary_tokens as u64,
                        divergence_start_tokens: apply_res.divergence_start_tokens as u64,
                        view_before,
                        view_after,
                    });
                    changed = true;

                    return CompactionOutcome {
                        changed,
                        fast_path_skipped: false,
                        ccr_spills,
                        fold_event,
                    };
                }
            }
        }
    }

    // No fold block created (e.g., all non-pinned messages already folded/protected).
    messages.extend(system_msgs);
    messages.extend(dialogue);

    CompactionOutcome {
        changed,
        fast_path_skipped: false,
        ccr_spills,
        fold_event,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::NativeToolCall;

    fn msg(role: NativeRole, content: &str) -> NativeMessage {
        NativeMessage {
            role,
            content: content.to_string(),
            tool_call_id: None,
            tool_calls: Vec::new(),
            reasoning: None,
        }
    }

    fn tool_call_msg(calls: Vec<(&str, &str, &str)>) -> NativeMessage {
        NativeMessage {
            role: NativeRole::Assistant,
            content: String::new(),
            tool_call_id: None,
            tool_calls: calls
                .into_iter()
                .map(|(id, name, args)| NativeToolCall {
                    id: id.to_string(),
                    name: name.to_string(),
                    arguments: args.to_string(),
                })
                .collect(),
            reasoning: None,
        }
    }

    fn tool_result_msg(id: &str, content: &str) -> NativeMessage {
        NativeMessage {
            role: NativeRole::Tool,
            content: content.to_string(),
            tool_call_id: Some(id.to_string()),
            tool_calls: Vec::new(),
            reasoning: None,
        }
    }

    #[test]
    fn noop_when_within_75_percent_budget() {
        let mut messages = vec![
            msg(NativeRole::System, "You are concise."),
            msg(NativeRole::User, "Hello"),
            msg(NativeRole::Assistant, "Hi there!"),
        ];
        let before = messages.clone();
        let tokens = estimate_tokens(&messages);
        let budget = (tokens * 2).max(100);
        assert!(!compact_messages(&mut messages, budget));
        assert_eq!(messages, before);
    }

    #[test]
    fn stage1_compacts_older_large_tool_outputs_and_preserves_recent_turns_and_ids() {
        let large_old = "line_data_alpha ".repeat(160); // ~2560 chars (> 1200)
        let large_recent = "line_data_recent ".repeat(140); // ~2380 chars (> 1200)
        assert!(large_old.chars().count() > 1_200);
        assert!(large_recent.chars().count() > 1_200);

        let mut messages = vec![
            msg(NativeRole::System, "System rules"),
            msg(NativeRole::User, "Turn 1"),
            tool_call_msg(vec![("call_old_1", "read_file", r#"{"path":"a.rs"}"#)]),
            tool_result_msg("call_old_1", &large_old),
            msg(NativeRole::Assistant, "Done turn 1."),
            msg(NativeRole::User, "Turn 2"),
            tool_call_msg(vec![("call_recent_2", "read_file", r#"{"path":"b.rs"}"#)]),
            tool_result_msg("call_recent_2", &large_recent),
            msg(NativeRole::User, "Turn 3"),
            msg(NativeRole::Assistant, "Working on turn 3."),
        ];

        let initial_tokens = estimate_tokens(&messages);
        // Set budget so initial > 75% (triggers Stage 1), while after compacting `call_old_1`
        // tokens drop safely below 75% (so Stage 2 is NOT needed and Turn 2 stays intact).
        let budget = initial_tokens + 100;
        assert!(initial_tokens > threshold_for_budget(budget));

        assert!(compact_messages(&mut messages, budget));
        assert!(estimate_tokens(&messages) <= threshold_for_budget(budget));

        // Older tool output was compacted while preserving its tool_call_id
        let old_tool = &messages[3];
        assert_eq!(old_tool.role, NativeRole::Tool);
        assert_eq!(old_tool.tool_call_id.as_deref(), Some("call_old_1"));
        assert!(old_tool.content.starts_with("[compacted tool output id=call_old_1"));
        assert!(old_tool.content.chars().count() < 600);

        // Recent turn 2 tool output was untouched
        let recent_tool = &messages[7];
        assert_eq!(recent_tool.tool_call_id.as_deref(), Some("call_recent_2"));
        assert_eq!(recent_tool.content, large_recent);

        // Stage 2 did not run
        assert!(!messages.iter().any(is_summary_recap));
    }

    #[test]
    fn stage2_collapses_oldest_turns_preserving_system_and_latest_two_turns() {
        let block = "detailed conversation context ".repeat(20); // ~600 chars, under 1200
        let mut messages = vec![
            msg(NativeRole::System, "Critical system directive."),
            msg(NativeRole::User, &format!("U1 {block}")),
            msg(NativeRole::Assistant, &format!("A1 {block}")),
            msg(NativeRole::User, &format!("U2 {block}")),
            msg(NativeRole::Assistant, &format!("A2 {block}")),
            msg(NativeRole::User, "U3 latest-2"),
            msg(NativeRole::Assistant, "A3 latest-2"),
            msg(NativeRole::User, "U4 latest-1"),
            msg(NativeRole::Assistant, "A4 latest-1"),
        ];

        let before_tokens = estimate_tokens(&messages);
        let budget = before_tokens / 2; // Tight budget forcing Stage 2
        assert!(compact_messages(&mut messages, budget));

        // System message preserved first, first user message pinned unconditionally
        assert_eq!(messages[0].role, NativeRole::System);
        assert_eq!(messages[0].content, "Critical system directive.");
        assert_eq!(messages[1].role, NativeRole::User);
        assert!(messages[1].content.starts_with("U1 "));

        // Summary message inserted after pinned first user message
        assert!(messages[2].content.starts_with(COMPACTED_SUMMARY_PREFIX));
        assert!(messages[2].content.contains("A1"));
        assert!(messages[2].content.contains("A2"));

        // Latest 2 turns preserved verbatim at the tail
        assert_eq!(messages.len(), 7);
        assert_eq!(messages[3].content, "U3 latest-2");
        assert_eq!(messages[4].content, "A3 latest-2");
        assert_eq!(messages[5].content, "U4 latest-1");
        assert_eq!(messages[6].content, "A4 latest-1");
        assert!(estimate_tokens(&messages) < before_tokens);
    }

    #[test]
    fn stage2_single_user_react_loop_preserves_tool_pairing() {
        let filler = "step trace output ".repeat(30);
        let mut messages = vec![
            msg(NativeRole::System, "Sys"),
            msg(NativeRole::User, "Solve task"),
            tool_call_msg(vec![("c1", "grep_search", "{}")]),
            tool_result_msg("c1", &filler),
            tool_call_msg(vec![("c2", "read_file", "{}")]),
            tool_result_msg("c2", &filler),
            tool_call_msg(vec![("c3", "read_file", "{}")]),
            tool_result_msg("c3", "kept-3"),
            tool_call_msg(vec![("c4", "edit_file", "{}")]),
            tool_result_msg("c4", "kept-4"),
        ];

        let before_tokens = estimate_tokens(&messages);
        assert!(compact_messages(&mut messages, before_tokens / 2));

        assert_eq!(messages[0].role, NativeRole::System);
        assert_eq!(messages[1].role, NativeRole::User);
        assert_eq!(messages[1].content, "Solve task");
        assert_eq!(messages[2].role, NativeRole::User);
        assert!(messages[2].content.starts_with(COMPACTED_SUMMARY_PREFIX));

        // Kept tail must start on an Assistant message (never an orphaned Tool message)
        assert_eq!(messages[3].role, NativeRole::Assistant);
        assert_eq!(messages[3].tool_calls[0].id, "c3");
        assert_eq!(messages[4].role, NativeRole::Tool);
        assert_eq!(messages[4].tool_call_id.as_deref(), Some("c3"));
        assert_eq!(messages[5].role, NativeRole::Assistant);
        assert_eq!(messages[5].tool_calls[0].id, "c4");
        assert_eq!(messages[6].role, NativeRole::Tool);
        assert_eq!(messages[6].tool_call_id.as_deref(), Some("c4"));
    }

    #[test]
    fn engine_fast_path_skips_below_35_percent_without_mutation() {
        let mut messages = vec![
            msg(NativeRole::System, "Sys"),
            msg(NativeRole::User, "Hello"),
            msg(NativeRole::Assistant, "Hi"),
        ];
        let before = messages.clone();
        let mut state = CompactionSessionState::default();
        let outcome = compact_messages_with_engine(&mut messages, 100_000, None, &mut state);
        assert!(!outcome.changed);
        assert!(outcome.fast_path_skipped);
        assert_eq!(messages, before);
    }

    #[test]
    fn engine_stage1_spills_to_ccr_and_latches_quiet_turns() {
        let store = kite_ctx::ContextStore::open_in_memory().unwrap();
        let ccr = kite_ctx::CcrStore::new(store);
        let large_old = "alpha_payload_line\n".repeat(120); // > 1200 chars

        let mut messages = vec![
            msg(NativeRole::System, "Sys"),
            msg(NativeRole::User, "Turn 1"),
            tool_call_msg(vec![("call_1", "read_file", "{}")]),
            tool_result_msg("call_1", &large_old),
            msg(NativeRole::Assistant, "Done 1"),
            msg(NativeRole::User, "Turn 2"),
            msg(NativeRole::Assistant, "Working 2"),
            msg(NativeRole::User, "Turn 3"),
        ];

        let initial_tokens = estimate_tokens(&messages);
        let budget = initial_tokens + 50;
        let mut state = CompactionSessionState::default();

        let out1 = compact_messages_with_engine(&mut messages, budget, Some(&ccr), &mut state);
        assert!(out1.changed);
        assert!(!out1.fast_path_skipped);
        assert_eq!(out1.ccr_spills, 1);
        assert!(messages[3].content.contains("<<ccr:"));
        assert!(!state.view_latch.entries.is_empty());

        // Extract CCR hash and verify full verbatim recovery
        let start = messages[3].content.find("<<ccr:").unwrap() + 6;
        let end = messages[3].content[start..].find(">>").unwrap() + start;
        let hash = &messages[3].content[start..end];
        let retrieved = ccr.retrieve(hash).unwrap();
        assert_eq!(retrieved.original_text, large_old);

        // Quiet turn: latched bytes remain identical
        let latched_copy = messages[3].content.clone();
        let out2 = compact_messages_with_engine(&mut messages, budget, Some(&ccr), &mut state);
        assert!(!out2.changed);
        assert_eq!(messages[3].content, latched_copy);
    }

    #[test]
    fn engine_stage2_folds_incrementally_pins_first_user_and_resets_view_latch() {
        let store = kite_ctx::ContextStore::open_in_memory().unwrap();
        let ccr = kite_ctx::CcrStore::new(store);
        let block = "detailed conversation context ".repeat(20);

        let mut messages = vec![
            msg(NativeRole::System, "Sys"),
            msg(NativeRole::User, "FIRST USER PINNED GOAL"),
            msg(NativeRole::Assistant, &format!("A1 {block}")),
            msg(NativeRole::User, &format!("U2 {block}")),
            msg(NativeRole::Assistant, &format!("A2 {block}")),
            msg(NativeRole::User, "U3 recent"),
            msg(NativeRole::Assistant, "A3 recent"),
            msg(NativeRole::User, "U4 latest"),
            msg(NativeRole::Assistant, "A4 latest"),
        ];

        let before_tokens = estimate_tokens(&messages);
        let budget = before_tokens / 2;
        let mut state = CompactionSessionState::default();
        // Seed a latch entry to verify reset_view_latches runs at fold boundary
        state.view_latch.entries.insert(
            "m00001".to_string(),
            kite_ctx::ViewLatchEntry {
                text: Some("stale".to_string()),
                hidden: false,
            },
        );

        let outcome = compact_messages_with_engine(&mut messages, budget, Some(&ccr), &mut state);
        assert!(outcome.changed);
        let ev = outcome.fold_event.expect("expected FoldEventSample");
        assert_eq!(ev.fold_seq, 1);
        assert!(ev.view_after < ev.view_before);
        assert!(state.view_latch.entries.is_empty());

        // First user message is unconditionally pinned verbatim
        assert!(messages.iter().any(|m| m.role == NativeRole::User && m.content == "FIRST USER PINNED GOAL"));
        // Fold block carries CCR pointer
        assert!(messages.iter().any(|m| m.content.contains("<<ccr:")));
    }
}
