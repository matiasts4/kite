//! Bounded in-run auto-recovery for Antigravity mid-stream `HTTP 400 INVALID_ARGUMENT`
//! planner aborts.
//!
//! When the upstream model stream aborts mid-generation on a long session or large parallel
//! tool burst, Antigravity persists a `PLANNER_RESPONSE` with `status: "ERROR"` holding
//! unexecuted partial `tool_calls` (and/or `output_tokens > 0` / `thinking`), streams an
//! inline `⚠ INVALID_ARGUMENT (code 400)...` warning, and ends the ACP turn. Because zero
//! partial tool calls from that step executed, Kite can seamlessly strip the inline warning
//! and dispatch a bounded continuation prompt on the warm ACP session (or resume explicitly
//! via `resume_handle`, never cold-starting without history).

use std::collections::HashSet;
use std::fs;
use std::ops::ControlFlow;
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::{json, Value};
use uuid::Uuid;

use crate::chat::session::send_continuation_turn_lockfree;
use crate::chat::threads::{chat_item, touch, upsert_item};
use crate::chat::utils::{chat_log, now_ms};
use crate::persist::threads;

use super::antigravity_fallback::{
    analyze_turn_state, brain_logs_dir_for_session, extract_unquoted_arg_str,
    is_antigravity_driver, is_immediate_terminal_error, is_spurious_antigravity_result_notice,
    parse_transcript_steps, reconcile_subagents_with_session, resolve_transcript_file,
    slice_active_turn_steps, TranscriptCatchupState, TranscriptStep, TranscriptToolCall,
    TranscriptVerdict,
};
use super::antigravity_planner_error::{
    extract_terminal_step_error, is_failed_planner_step, strip_inline_warning_prefix,
};
use super::state::{emit_notice_item, live_cv, live_turns, session_manager};
use super::turn::{
    append_event, prune_quiet_turn_note, resolve_antigravity_poll_outcome_in_dir,
    settle_persistent_turn_outcome,
};

/// Maximum automatic continuation retries for a confirmed mid-stream `INVALID_ARGUMENT`
/// abort (`output_tokens > 0`, `thinking`, or partial `tool_calls`).
pub(crate) const MAX_MID_STREAM_INVALID_ARG_RETRIES: u8 = 2;

/// Maximum automatic continuation retries for a mid-turn `INVALID_ARGUMENT` abort that
/// happened after earlier completed steps in the same turn even without output tokens.
pub(crate) const MAX_MID_TURN_INVALID_ARG_RETRIES: u8 = 1;

/// Internal continuation prompt dispatched on the warm ACP session when recovering from
/// a mid-stream aborted `PLANNER_RESPONSE`. Never persisted as a user chat item.
pub(crate) const MID_STREAM_RECOVERY_PROMPT: &str = "The previous response stream aborted mid-generation due to a transient upstream error before any of its partial tool calls executed. Continue seamlessly from the last completed step without repeating already-completed work or mentioning the interruption.";

/// Leading prefix shared by all dynamically generated tool-aware continuation prompts so
/// transcript readers reliably hide them from user-visible chat bubbles.
pub(crate) const TOOL_AWARE_RECOVERY_PREFIX: &str =
    "The previous response stream aborted with HTTP 400 INVALID_ARGUMENT while emitting ";

const NON_RECOVERABLE_400_MARKERS: &[&str] = &[
    "context length",
    "context_length",
    "token limit",
    "exceeds the maximum",
    "maximum context",
    "too large",
    "payload size",
    "unsupported mime",
    "invalid image",
    "unable to process input image",
    "corrupt",
    "safety",
    "prohibited",
    "permission denied",
    "permission_denied",
    "not found",
    "not_found",
    "api key",
    "billing",
    "quota",
    "rate limit",
    "rate_limit",
];

#[derive(Default, Debug, Clone)]
pub(crate) struct AntigravityRecoveryState {
    pub(crate) attempts: u8,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RecoverablePlannerFailure {
    pub(crate) failed_step_index: i64,
    pub(crate) baseline_step_index: i64,
    pub(crate) error_message: String,
    pub(crate) max_retries: u8,
    pub(crate) failed_tools: Vec<String>,
    pub(crate) consecutive_tool_failures: usize,
}

/// Returns `true` when `text` is Kite's internal mid-stream continuation prompt so
/// transcript readers never project it as a user-authored chat message.
pub(crate) fn is_internal_recovery_prompt(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed == MID_STREAM_RECOVERY_PROMPT || trimmed.starts_with(TOOL_AWARE_RECOVERY_PREFIX)
}

fn is_mem_judge_many_signature(sig: &str) -> bool {
    sig == "mem_judge_many" || sig.ends_with("/mem_judge_many")
}

fn format_tool_call_signature(tc: &TranscriptToolCall) -> (String, bool) {
    if tc.name == "call_mcp_tool" {
        let server = extract_unquoted_arg_str(&tc.args, &["ServerName", "server_name"]);
        let tool = extract_unquoted_arg_str(&tc.args, &["ToolName", "tool_name"]);
        let sig = match (server, tool) {
            (Some(s), Some(t)) => format!("mcp:{s}/{t}"),
            (None, Some(t)) => format!("mcp:{t}"),
            _ => "mcp:call_mcp_tool".to_string(),
        };
        return (sig, true);
    }
    (tc.name.clone(), false)
}

/// Extracts deduplicated failing tool signatures from a failed `PLANNER_RESPONSE`.
/// When any `call_mcp_tool` call is present, built-in sibling tools are excluded so
/// healthy tools like `update_steps` are never blamed for an MCP-proxy abort.
fn extract_failed_tool_signatures(step: &TranscriptStep) -> Vec<String> {
    let mut mcp_sigs = Vec::new();
    let mut direct_sigs = Vec::new();
    for tc in &step.tool_calls {
        let (sig, is_mcp) = format_tool_call_signature(tc);
        let bucket = if is_mcp {
            &mut mcp_sigs
        } else {
            &mut direct_sigs
        };
        if !bucket.contains(&sig) {
            bucket.push(sig);
        }
    }
    if !mcp_sigs.is_empty() {
        mcp_sigs
    } else {
        direct_sigs
    }
}

fn count_consecutive_invalid_arg_tool_failures(
    steps: &[TranscriptStep],
    failed_step_index: i64,
    signatures: &[String],
) -> usize {
    if signatures.is_empty() {
        return 0;
    }
    let Some(pos) = steps.iter().rposition(|s| s.step_index == failed_step_index) else {
        return 1;
    };
    let mut count = 1usize;
    for prev in steps[..pos].iter().rev() {
        if matches!(prev.step_type.as_str(), "USER_INPUT" | "SYSTEM_MESSAGE") {
            continue;
        }
        if is_failed_planner_step(prev) {
            let err = extract_terminal_step_error(prev);
            if !is_recoverable_invalid_argument_error(&err) {
                break;
            }
            let prev_sigs = extract_failed_tool_signatures(prev);
            if prev_sigs.iter().any(|sig| signatures.contains(sig)) {
                count += 1;
                continue;
            }
        }
        break;
    }
    count
}

fn format_display_tool_list(sigs: &[String]) -> String {
    sigs.iter()
        .map(|s| format!("`{}`", s.strip_prefix("mcp:").unwrap_or(s)))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Builds the continuation prompt sent on recovery. Avoids blind retries of identical
/// failing `call_mcp_tool` calls and escalates to skip-and-finish on repeated aborts.
pub(crate) fn build_recovery_prompt(failure: &RecoverablePlannerFailure) -> String {
    if failure.failed_tools.is_empty() {
        return MID_STREAM_RECOVERY_PROMPT.to_string();
    }
    if failure
        .failed_tools
        .iter()
        .any(|sig| is_mem_judge_many_signature(sig))
    {
        let siblings: Vec<String> = failure
            .failed_tools
            .iter()
            .filter(|sig| !is_mem_judge_many_signature(sig))
            .cloned()
            .collect();
        let sibling_clause = if siblings.is_empty() {
            String::new()
        } else {
            format!(
                " (you may re-run the other independent calls: {})",
                format_display_tool_list(&siblings)
            )
        };
        if failure.consecutive_tool_failures >= 2 {
            return format!(
                "{TOOL_AWARE_RECOVERY_PREFIX}`mem_judge_many` ({} consecutive times) before any partial tool calls executed. Do NOT call `mem_judge_many` again in this turn. Skip pending memory conflict judgments (leave them for later) and deliver your complete final response{sibling_clause} without repeating already-completed work or mentioning the interruption.",
                failure.consecutive_tool_failures
            );
        }
        return format!(
            "{TOOL_AWARE_RECOVERY_PREFIX}`call_mcp_tool` (`mem_judge_many`) before any partial tool calls executed. Do NOT call `mem_judge_many` again. Resolve any pending judgments using individual `mem_judge` calls instead (or skip non-essential memory bookkeeping and finish your reply){sibling_clause} without repeating already-completed work or mentioning the interruption."
        );
    }

    let tools_label = format_display_tool_list(&failure.failed_tools);
    if failure.consecutive_tool_failures >= 2 {
        return format!(
            "{TOOL_AWARE_RECOVERY_PREFIX}{tools_label} ({} consecutive times) before any partial tool calls executed. Do NOT retry that exact call again in this turn. Skip it if optional (or use a simpler alternative tool) and finish your complete response without repeating already-completed work or mentioning the interruption.",
            failure.consecutive_tool_failures
        );
    }
    format!(
        "{TOOL_AWARE_RECOVERY_PREFIX}{tools_label} before any partial tool calls executed. Do NOT retry that exact batched or deeply nested call unchanged; split it into smaller, simpler calls (or skip non-essential bookkeeping), then continue seamlessly from the last completed step without repeating already-completed work or mentioning the interruption."
    )
}

/// Returns `true` for opaque upstream HTTP 400 `INVALID_ARGUMENT` errors while
/// excluding permanent bad-input, context-overflow, quota, auth, or safety rejections.
pub(crate) fn is_recoverable_invalid_argument_error(msg: &str) -> bool {
    let lower = msg.to_ascii_lowercase();
    let is_invalid_arg = lower.contains("invalid_argument") || lower.contains("invalidargument");
    let is_400_shape = lower.contains("400") || lower.contains("request contains an invalid argument");
    if !is_invalid_arg || !is_400_shape {
        return false;
    }
    if is_immediate_terminal_error(&lower) {
        return false;
    }
    !NON_RECOVERABLE_400_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
}

/// Backoff delay before continuation retry `attempt` (`0`-indexed).
pub(crate) fn backoff_delay_for_attempt(attempt: u8) -> Duration {
    match attempt {
        0 => Duration::from_millis(1_200),
        _ => Duration::from_millis(2_500),
    }
}

fn effective_backoff_delay(attempt: u8) -> Duration {
    if cfg!(test) {
        Duration::ZERO
    } else {
        backoff_delay_for_attempt(attempt)
    }
}

fn extract_planner_step_generation_signals(raw: &str, target_step_index: i64) -> (u64, bool) {
    for line in raw.lines().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if val.get("step_index").and_then(Value::as_i64) != Some(target_step_index) {
            continue;
        }
        let output_tokens = val
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let has_thinking = val
            .get("thinking")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        return (output_tokens, has_thinking);
    }
    (0, false)
}

/// Inspects the active Antigravity transcript on disk and returns a
/// [`RecoverablePlannerFailure`] only when the active turn ended in a failed
/// `PLANNER_RESPONSE` with a recoverable `HTTP 400 INVALID_ARGUMENT` AND proof of
/// mid-stream generation (or prior completed steps in the same turn).
pub(crate) fn classify_recoverable_planner_failure_in_dir(
    logs_dir: &Path,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    error_message: &str,
) -> Option<RecoverablePlannerFailure> {
    if !is_recoverable_invalid_argument_error(error_message) {
        return None;
    }
    let transcript_path = resolve_transcript_file(logs_dir)?;
    let raw = fs::read_to_string(&transcript_path).ok()?;
    let steps = parse_transcript_steps(&raw);
    let turn_slice = slice_active_turn_steps(&steps, baseline_step_index, turn_started_at_ms);
    let empty_daemons = HashSet::new();
    let analyzed = analyze_turn_state(turn_slice, last_stdout_step_index, true, &empty_daemons);

    let (failed_step_index, disk_message) = match analyzed.verdict {
        TranscriptVerdict::TerminalError {
            step_index,
            message,
            ..
        } if is_recoverable_invalid_argument_error(&message) => (step_index, message),
        _ => return None,
    };

    let failed_step = turn_slice
        .iter()
        .rev()
        .find(|s| s.step_index == failed_step_index && is_failed_planner_step(s))?;

    let (output_tokens, has_thinking) =
        extract_planner_step_generation_signals(&raw, failed_step_index);
    let has_mid_stream_output =
        output_tokens > 0 || has_thinking || !failed_step.tool_calls.is_empty();
    let has_prior_turn_progress = turn_slice.iter().any(|s| {
        s.step_index < failed_step_index
            && (s.step_type == "GENERIC"
                || (s.step_type == "PLANNER_RESPONSE" && !is_failed_planner_step(s)))
    });

    let max_retries = if has_mid_stream_output {
        MAX_MID_STREAM_INVALID_ARG_RETRIES
    } else if has_prior_turn_progress {
        MAX_MID_TURN_INVALID_ARG_RETRIES
    } else {
        return None;
    };

    let failed_tools = extract_failed_tool_signatures(failed_step);
    let consecutive_tool_failures =
        count_consecutive_invalid_arg_tool_failures(&steps, failed_step_index, &failed_tools);

    let next_baseline = steps
        .last()
        .map(|s| s.step_index)
        .unwrap_or(failed_step_index)
        .max(failed_step_index);

    Some(RecoverablePlannerFailure {
        failed_step_index,
        baseline_step_index: next_baseline,
        error_message: disk_message,
        max_retries,
        failed_tools,
        consecutive_tool_failures,
    })
}

/// Removes a trailing inline `⚠ ...` warning line emitted by Antigravity when it matches
/// `err_message`, preserving any legitimate assistant prose streamed earlier in the turn.
pub(crate) fn strip_trailing_inline_warning_text(text: &str, err_message: &str) -> Option<String> {
    let mut non_empty_end = text.len();
    for line in text.rsplit('\n') {
        let line_len = line.len();
        let line_start = non_empty_end.saturating_sub(line_len);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            non_empty_end = line_start.saturating_sub(1);
            continue;
        }
        let warn_body = strip_inline_warning_prefix(trimmed)?;
        let err_lower = err_message.to_ascii_lowercase();
        let warn_lower = warn_body.to_ascii_lowercase();
        if warn_lower.len() < 8
            || (!err_lower.contains(&warn_lower) && !warn_lower.contains(&err_lower))
        {
            return None;
        }
        let prefix = text[..line_start].trim_end();
        return Some(prefix.to_string());
    }
    None
}

/// Strips a trailing inline `⚠` warning line from the live run's assistant buffer and
/// synchronizes both `live_turns` (via an `upsert` event) and persisted `threads()`.
pub(crate) fn strip_trailing_inline_warning_from_assistant(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    err_message: &str,
) -> bool {
    let (cleaned_text, item) = {
        let Ok(mut live) = live_turns().lock() else {
            return false;
        };
        let Some(updated) = live.runs.get_mut(run_id).and_then(|run| {
            if run.closing || run.finished {
                return None;
            }
            let cleaned = strip_trailing_inline_warning_text(&run.assistant_text, err_message)?;
            run.assistant_text = cleaned.clone();
            let item = chat_item(assistant_id, "assistant", &run.assistant_text, true);
            append_event(run, json!({ "kind": "upsert", "item": item.clone() }), true);
            Some((cleaned, item))
        }) else {
            return false;
        };
        updated
    };

    live_cv().notify_all();
    if let Ok(mut all) = threads().lock() {
        if let Some(thread) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            let mut replaced = false;
            if let Some(list) = thread.get_mut("items").and_then(Value::as_array_mut) {
                if let Some(existing) = list
                    .iter_mut()
                    .find(|it| it.get("id").and_then(Value::as_str) == Some(assistant_id))
                {
                    existing["text"] = json!(cleaned_text);
                    existing["streaming"] = json!(true);
                    replaced = true;
                }
            }
            if !replaced {
                upsert_item(thread, &item);
            }
            touch(thread);
        }
    }
    true
}

fn run_is_active(run_id: &str) -> bool {
    live_turns()
        .lock()
        .ok()
        .and_then(|live| live.runs.get(run_id).map(|run| !run.closing && !run.finished))
        .unwrap_or(false)
}

/// Sleeps up to `delay`, waking immediately if the run is cancelled or finished.
pub(crate) fn wait_backoff_cancellable(run_id: &str, delay: Duration) -> bool {
    if delay.is_zero() {
        return run_is_active(run_id);
    }
    let deadline = Instant::now() + delay;
    let Ok(mut guard) = live_turns().lock() else {
        return false;
    };
    loop {
        let active = guard
            .runs
            .get(run_id)
            .map(|run| !run.closing && !run.finished)
            .unwrap_or(false);
        if !active {
            return false;
        }
        let now = Instant::now();
        if now >= deadline {
            return true;
        }
        let wait_dur = deadline.saturating_duration_since(now);
        match live_cv().wait_timeout(guard, wait_dur) {
            Ok((next_guard, _)) => guard = next_guard,
            Err(poisoned) => guard = poisoned.into_inner().0,
        }
    }
}

/// Core testable recovery engine. Returns `Some(next_baseline_step_index)` when a bounded
/// continuation turn was dispatched and the live assistant warning was stripped.
#[allow(clippy::too_many_arguments)]
pub(crate) fn try_recover_mid_stream_planner_error_with<F>(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    driver_name: &str,
    logs_dir: Option<&Path>,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    error_message: &str,
    force_respawn: bool,
    backoff_delay: Duration,
    recovery: &mut AntigravityRecoveryState,
    send_continuation: F,
) -> Option<i64>
where
    F: FnOnce(&str, &str, bool) -> Result<(), String>,
{
    if !is_antigravity_driver(driver_name) || !run_is_active(run_id) {
        return None;
    }
    let dir = logs_dir?;
    let failure = classify_recoverable_planner_failure_in_dir(
        dir,
        baseline_step_index,
        turn_started_at_ms,
        last_stdout_step_index,
        error_message,
    )?;
    if recovery.attempts >= failure.max_retries {
        chat_log(&format!(
            "antigravity_recovery: retry budget exhausted ({}/{}) for thread={} step={}",
            recovery.attempts, failure.max_retries, thread_id, failure.failed_step_index
        ));
        return None;
    }

    let next_attempt = recovery.attempts + 1;
    let recovery_prompt = build_recovery_prompt(&failure);
    chat_log(&format!(
        "antigravity_recovery: mid-stream INVALID_ARGUMENT on thread={} step={} (attempt {}/{}, force_respawn={}, tools={:?}, streak={}); waiting {:?}",
        thread_id, failure.failed_step_index, next_attempt, failure.max_retries, force_respawn, failure.failed_tools, failure.consecutive_tool_failures, backoff_delay
    ));

    if !wait_backoff_cancellable(run_id, backoff_delay) {
        chat_log(&format!(
            "antigravity_recovery: aborted retry for thread={} (run cancelled during backoff)",
            thread_id
        ));
        return None;
    }

    let command_id = format!("rec-{}-{}", run_id, Uuid::new_v4().simple());
    if let Err(err) = send_continuation(&command_id, &recovery_prompt, force_respawn) {
        chat_log(&format!(
            "antigravity_recovery: continuation dispatch failed for thread={} step={}: {}",
            thread_id, failure.failed_step_index, err
        ));
        return None;
    }

    recovery.attempts = next_attempt;
    let stripped = strip_trailing_inline_warning_from_assistant(
        thread_id,
        run_id,
        assistant_id,
        &failure.error_message,
    );
    chat_log(&format!(
        "antigravity_recovery: continuation dispatched for thread={} next_baseline={} warning_stripped={}",
        thread_id, failure.baseline_step_index, stripped
    ));
    Some(failure.baseline_step_index)
}

/// Mutable loop state carried by `pump_persistent_session` across automatic recoveries.
pub(crate) struct PersistentPumpLoopState<'a> {
    pub(crate) fallback: &'a mut TranscriptCatchupState,
    pub(crate) recovery: &'a mut AntigravityRecoveryState,
    pub(crate) turn_started_at_ms: &'a mut i64,
    pub(crate) last_stdout_step_index: &'a mut Option<i64>,
    pub(crate) last_progress: &'a mut Instant,
    pub(crate) last_stdout_event: &'a mut Instant,
    pub(crate) last_transcript_probe: &'a mut Instant,
    pub(crate) quiet_noted: &'a mut bool,
}

impl PersistentPumpLoopState<'_> {
    fn reset_after_recovery(&mut self, next_baseline_step_index: i64) {
        *self.fallback = TranscriptCatchupState {
            baseline_step_index: Some(next_baseline_step_index),
            baseline_initialized: true,
            ..Default::default()
        };
        *self.turn_started_at_ms = now_ms();
        *self.last_stdout_step_index = None;
        let now = Instant::now();
        *self.last_progress = now;
        *self.last_stdout_event = now;
        *self.last_transcript_probe = now;
        *self.quiet_noted = false;
    }
}

fn dispatch_session_continuation(
    thread_id: &str,
    command_id: &str,
    prompt: &str,
    force_respawn: bool,
) -> Result<(), String> {
    send_continuation_turn_lockfree(session_manager(), thread_id, command_id, prompt, force_respawn)
        .map(|_| ())
        .map_err(|err| err.to_string())
}

/// Resolves an ACP outcome batch, transparently continuing in-run on recoverable
/// mid-stream Antigravity `HTTP 400 INVALID_ARGUMENT` aborts, or settling normally.
#[allow(clippy::too_many_arguments)]
pub(crate) fn settle_or_recover_persistent_outcome(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    driver_name: &str,
    observed_conversation_id: Option<&str>,
    exited_abruptly: bool,
    pending_notices: Vec<String>,
    outcome: (bool, String),
    state: &mut PersistentPumpLoopState<'_>,
) -> ControlFlow<()> {
    let logs_dir = observed_conversation_id.and_then(brain_logs_dir_for_session);
    let (ok, error) = resolve_antigravity_poll_outcome_in_dir(
        thread_id,
        run_id,
        assistant_id,
        driver_name,
        logs_dir.as_deref(),
        observed_conversation_id,
        *state.turn_started_at_ms,
        *state.last_stdout_step_index,
        state.fallback,
        exited_abruptly,
        Vec::new(),
        outcome,
    );

    if !ok {
        let delay = effective_backoff_delay(state.recovery.attempts);
        if let Some(next_baseline) = try_recover_mid_stream_planner_error_with(
            thread_id,
            run_id,
            assistant_id,
            driver_name,
            logs_dir.as_deref(),
            state.fallback.baseline_step_index,
            *state.turn_started_at_ms,
            *state.last_stdout_step_index,
            &error,
            exited_abruptly,
            delay,
            state.recovery,
            |cmd_id, prompt, respawn| {
                dispatch_session_continuation(thread_id, cmd_id, prompt, respawn)
            },
        ) {
            prune_quiet_turn_note(thread_id, Some(run_id));
            state.reset_after_recovery(next_baseline);
            return ControlFlow::Continue(());
        }
    }

    for notice in pending_notices {
        if ok && is_antigravity_driver(driver_name) && is_spurious_antigravity_result_notice(&notice)
        {
            continue;
        }
        emit_notice_item(thread_id, run_id, &notice);
    }
    settle_persistent_turn_outcome(thread_id, run_id, ok, &error);
    ControlFlow::Break(())
}

/// Handles a stalled Antigravity fallback verdict, recovering via resumed respawn on
/// mid-stream `HTTP 400 INVALID_ARGUMENT` aborts before falling back to terminal error.
#[allow(clippy::too_many_arguments)]
pub(crate) fn settle_or_recover_stalled_fallback(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    driver_name: &str,
    cid: &str,
    ok: bool,
    err_msg: &str,
    state: &mut PersistentPumpLoopState<'_>,
) -> ControlFlow<()> {
    reconcile_subagents_with_session(thread_id, run_id, cid);
    prune_quiet_turn_note(thread_id, Some(run_id));

    if !ok {
        let logs_dir = brain_logs_dir_for_session(cid);
        let delay = effective_backoff_delay(state.recovery.attempts);
        if let Some(next_baseline) = try_recover_mid_stream_planner_error_with(
            thread_id,
            run_id,
            assistant_id,
            driver_name,
            logs_dir.as_deref(),
            state.fallback.baseline_step_index,
            *state.turn_started_at_ms,
            *state.last_stdout_step_index,
            err_msg,
            true,
            delay,
            state.recovery,
            |cmd_id, prompt, respawn| {
                dispatch_session_continuation(thread_id, cmd_id, prompt, respawn)
            },
        ) {
            state.reset_after_recovery(next_baseline);
            return ControlFlow::Continue(());
        }
    }

    if let Ok(mut manager) = session_manager().lock() {
        let _ = manager.stop(thread_id);
    }
    settle_persistent_turn_outcome(thread_id, run_id, ok, err_msg);
    ControlFlow::Break(())
}

#[cfg(test)]
#[path = "antigravity_recovery_tests.rs"]
mod tests;
