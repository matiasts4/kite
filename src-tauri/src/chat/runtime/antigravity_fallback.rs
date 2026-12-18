//! Fallback transcript reader and projector for stalled Antigravity (`agy`) stdout streams.
//!
//! When Antigravity encounters a transient stream interruption during in-flight tool calls,
//! its CLI resumes internally and writes progress to `<brain>/<cid>/.system_generated/logs/`
//! while `stdout` stops emitting `step_update` and terminal `result` frames. This module
//! inspects that on-disk transcript outside locks and projects missing steps and completion
//! state back into the live Kite run and thread.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant, SystemTime};

use serde_json::{json, Value};

use crate::acp::{build_acp_tool_call, parse_output_json, response_indicates_failure, strip_mcp_prefix};
use crate::chat::subagents::{
    antigravity_brain_logs_dir, reconcile_antigravity_subagents_for_thread_with_session,
};
use crate::chat::threads::{sanitize_chat_text, touch};
use crate::persist::{persist_async, threads};

use super::antigravity_planner_error::{
    extract_terminal_step_error, is_error_step, is_failed_planner_status, is_failed_planner_step,
};
use super::state::{emit_notice_item, live_cv, live_turns};
use super::stream_json::{emit_fallback_step_deltas, record_acp_tool_update};
use super::turn::append_event;

pub const STALL_PROBE_DELAY: Duration = Duration::from_secs(12);
pub const STALL_PROBE_INTERVAL: Duration = Duration::from_secs(1);
pub const COMPLETED_SETTLE_GRACE: Duration = Duration::from_secs(5);
pub const IMMEDIATE_ERROR_SETTLE_GRACE: Duration = Duration::from_secs(8);
pub const TRANSIENT_ERROR_SETTLE_GRACE: Duration = Duration::from_secs(30);
pub const API_RETRY_ERROR_SETTLE_GRACE: Duration = Duration::from_secs(120);
pub const ACTIVE_PRIOR_TASK_LOG_WINDOW: Duration = Duration::from_secs(120);
pub const ACTIVE_NATIVE_SWARM_WINDOW: Duration = Duration::from_secs(300);

pub(crate) const BACKGROUND_TASK_MARKER: &str = "Tool is running as a background task with task id:";
const INTERRUPTED_TOOL_TEXT: &str = "Interrupted before completion; retried in subsequent steps.";

#[derive(Clone, Debug, PartialEq)]
pub struct TranscriptToolCall {
    pub name: String,
    pub args: Value,
}

#[derive(Clone, Debug, PartialEq)]
pub struct TranscriptStep {
    pub step_index: i64,
    pub step_type: String,
    pub status: String,
    pub created_at_ms: Option<i64>,
    pub error: Option<String>,
    pub content: String,
    pub tool_calls: Vec<TranscriptToolCall>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum TranscriptVerdict {
    NoCatchupNeeded,
    ActiveProgress,
    Completed {
        step_index: i64,
    },
    TerminalError {
        step_index: i64,
        message: String,
        immediate: bool,
    },
}

#[derive(Default)]
pub struct TranscriptCatchupState {
    pub baseline_step_index: Option<i64>,
    pub baseline_initialized: bool,
    pub projected_step_cursor: Option<i64>,
    pub max_projected_step_index: Option<i64>,
    pub last_file_len: u64,
    pub last_modified: Option<SystemTime>,
    pub cached_steps: Vec<TranscriptStep>,
    pub read_offset: u64,
    pub partial_line_tail: String,
    pub cached_path: Option<PathBuf>,
    pub settled_error_steps: HashSet<i64>,
    pub projected_planner_steps: HashSet<i64>,
    pub emitted_running_tool_steps: HashSet<i64>,
    pub completed_generic_steps: HashSet<i64>,
    pub superseded_tool_steps: HashSet<i64>,
    pub projected_misc_steps: HashSet<i64>,
    pub settled_task_ids: HashSet<String>,
    pub pending_tool_map: HashMap<i64, (String, TranscriptToolCall)>,
    pub pending_bg_task_tools: HashMap<String, (i64, String, TranscriptToolCall)>,
    pub has_open_async_work: bool,
    pub prior_task_log_guard_active: bool,
    pub native_swarm_guard_active: bool,
    pub catchup_activated: bool,
    pub last_verdict_key: Option<(i64, u8, Instant)>,
    pub last_verdict: Option<TranscriptVerdict>,
    pub last_live_stdout_at_ms: Option<i64>,
    pub last_error_step_created_at_ms: Option<i64>,
}

impl TranscriptCatchupState {
    pub fn has_open_async_work(&self) -> bool {
        self.has_open_async_work || !self.pending_bg_task_tools.is_empty()
    }

    /// Records live ACP stdout progress (`text`/`activity`) so fallback verdict stability
    /// clocks reset whenever the provider resumes streaming after a transient error.
    pub fn note_live_stdout_activity(&mut self, now_unix_ms: i64) {
        self.last_live_stdout_at_ms = Some(
            self.last_live_stdout_at_ms
                .map_or(now_unix_ms, |prev| prev.max(now_unix_ms)),
        );
        self.last_verdict_key = None;
    }

    /// Returns `(ok, error_message)` once a terminal transcript verdict has remained stable
    /// past its settle grace window and stdout has also stayed silent for `COMPLETED_SETTLE_GRACE`.
    pub fn ready_to_settle(
        &self,
        verdict: &TranscriptVerdict,
        now: Instant,
        stdout_silent_for: Duration,
    ) -> Option<(bool, String)> {
        match verdict {
            TranscriptVerdict::Completed { step_index } => {
                let (_, _, since) = self.last_verdict_key.filter(|(s, kind, _)| *s == *step_index && *kind == 1)?;
                if now.saturating_duration_since(since) >= COMPLETED_SETTLE_GRACE
                    && stdout_silent_for >= COMPLETED_SETTLE_GRACE
                {
                    Some((true, String::new()))
                } else {
                    None
                }
            }
            TranscriptVerdict::TerminalError {
                step_index,
                message,
                immediate,
            } => {
                let (_, _, since) = self.last_verdict_key.filter(|(s, kind, _)| *s == *step_index && *kind == 2)?;
                let superseded_by_live_stdout = !*immediate
                    && self
                        .last_live_stdout_at_ms
                        .zip(self.last_error_step_created_at_ms)
                        .is_some_and(|(live_ms, err_ms)| live_ms >= err_ms.saturating_add(1_000));
                let grace = if *immediate {
                    IMMEDIATE_ERROR_SETTLE_GRACE
                } else if is_in_flight_api_retry_error(message) || superseded_by_live_stdout {
                    API_RETRY_ERROR_SETTLE_GRACE
                } else {
                    TRANSIENT_ERROR_SETTLE_GRACE
                };
                let required_silence = if superseded_by_live_stdout {
                    grace
                } else {
                    COMPLETED_SETTLE_GRACE
                };
                if now.saturating_duration_since(since) >= grace
                    && stdout_silent_for >= required_silence
                {
                    Some((false, message.clone()))
                } else {
                    None
                }
            }
            _ => None,
        }
    }

    fn record_verdict_stability(&mut self, verdict: &TranscriptVerdict, now: Instant) {
        let next_key = match verdict {
            TranscriptVerdict::Completed { step_index } => Some((*step_index, 1u8)),
            TranscriptVerdict::TerminalError { step_index, .. } => Some((*step_index, 2u8)),
            _ => None,
        };
        match (self.last_verdict_key, next_key) {
            (Some((ps, pk, since)), Some((ns, nk))) if ps == ns && pk == nk => {
                self.last_verdict_key = Some((ns, nk, since));
            }
            (_, Some((ns, nk))) => {
                self.last_verdict_key = Some((ns, nk, now));
            }
            (_, None) => {
                self.last_verdict_key = None;
            }
        }
        self.last_verdict = Some(verdict.clone());
    }
}

#[derive(Debug, PartialEq, Eq)]
pub struct CatchupPollResult {
    pub projected_updates: bool,
    pub verdict: TranscriptVerdict,
}

pub fn is_antigravity_driver(driver: &str) -> bool {
    matches!(
        driver.trim().to_ascii_lowercase().as_str(),
        "antigravity" | "agy"
    )
}

pub fn extract_step_index_from_stream_line(line: &str) -> Option<i64> {
    let trimmed = line.trim();
    if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
        return None;
    }
    let val = serde_json::from_str::<Value>(trimmed).ok()?;
    val.pointer("/step_update/step_index")
        .and_then(Value::as_i64)
}

pub fn resolve_transcript_file(logs_dir: &Path) -> Option<PathBuf> {
    let full = logs_dir.join("transcript_full.jsonl");
    if full.is_file() {
        return Some(full);
    }
    let compact = logs_dir.join("transcript.jsonl");
    compact.is_file().then_some(compact)
}

pub fn read_baseline_max_step_for_session(session_id: &str) -> Option<i64> {
    let dir = antigravity_brain_logs_dir(session_id)?;
    read_baseline_max_step_in_dir(&dir)
}

pub fn read_baseline_max_step_in_dir(logs_dir: &Path) -> Option<i64> {
    let path = resolve_transcript_file(logs_dir)?;
    let raw = fs::read_to_string(path).ok()?;
    parse_transcript_steps(&raw).last().map(|s| s.step_index)
}

pub fn parse_transcript_step_line(trimmed: &str) -> Option<TranscriptStep> {
    if trimmed.is_empty() {
        return None;
    }
    let val = serde_json::from_str::<Value>(trimmed).ok()?;
    let step_index = val.get("step_index").and_then(Value::as_i64)?;
    let step_type = val
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    if step_type.is_empty() {
        return None;
    }
    let status = val
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("DONE")
        .trim()
        .to_ascii_uppercase();
    let created_at_ms = val
        .get("created_at")
        .and_then(Value::as_str)
        .and_then(|s| crate::quota::utils::chrono_parse_rfc3339(s).ok());
    let error = val
        .get("error")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let raw_content = val
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or("");
    let content = if matches!(step_type.as_str(), "PLANNER_RESPONSE" | "USER_INPUT") {
        sanitize_chat_text(raw_content)
    } else {
        raw_content.to_string()
    };
    let mut tool_calls = Vec::new();
    if let Some(tcs) = val.get("tool_calls").and_then(Value::as_array) {
        for tc in tcs {
            let raw_name = tc
                .get("name")
                .or_else(|| tc.get("tool_name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if raw_name.is_empty() {
                continue;
            }
            let args = tc
                .get("args")
                .or_else(|| tc.get("arguments"))
                .or_else(|| tc.get("parameters"))
                .or_else(|| tc.get("input"))
                .cloned()
                .unwrap_or(Value::Null);
            tool_calls.push(TranscriptToolCall {
                name: raw_name.to_string(),
                args,
            });
        }
    }
    Some(TranscriptStep {
        step_index,
        step_type,
        status,
        created_at_ms,
        error,
        content,
        tool_calls,
    })
}

pub fn parse_transcript_steps(raw: &str) -> Vec<TranscriptStep> {
    let mut steps: Vec<TranscriptStep> = raw
        .lines()
        .filter_map(|line| parse_transcript_step_line(line.trim()))
        .collect();
    steps.sort_by_key(|s| s.step_index);
    steps
}

fn upsert_cached_step(cached_steps: &mut Vec<TranscriptStep>, step: TranscriptStep) {
    if let Some(last) = cached_steps.last_mut() {
        if last.step_index < step.step_index {
            cached_steps.push(step);
            return;
        }
        if last.step_index == step.step_index {
            *last = step;
            return;
        }
    }
    match cached_steps.binary_search_by_key(&step.step_index, |s| s.step_index) {
        Ok(idx) => cached_steps[idx] = step,
        Err(idx) => cached_steps.insert(idx, step),
    }
}

fn read_transcript_incremental(path: &Path, len: u64, state: &mut TranscriptCatchupState) -> bool {
    if len < state.read_offset || state.cached_path.as_deref() != Some(path) {
        state.read_offset = 0;
        state.cached_steps.clear();
        state.partial_line_tail.clear();
        state.cached_path = Some(path.to_path_buf());
    }
    if len == state.read_offset {
        return true;
    }
    let Ok(mut file) = fs::File::open(path) else {
        return false;
    };
    if file.seek(SeekFrom::Start(state.read_offset)).is_err() {
        return false;
    }
    let mut buf = Vec::new();
    if file.read_to_end(&mut buf).is_err() {
        return false;
    }
    if buf.is_empty() {
        return true;
    }
    let (chunk_str, consumed_bytes): (std::borrow::Cow<'_, str>, usize) = match std::str::from_utf8(&buf) {
        Ok(s) => (std::borrow::Cow::Borrowed(s), buf.len()),
        Err(err) if err.error_len().is_none() => {
            let valid = err.valid_up_to();
            let s = std::str::from_utf8(&buf[..valid]).unwrap_or("");
            (std::borrow::Cow::Borrowed(s), valid)
        }
        Err(_) => (String::from_utf8_lossy(&buf), buf.len()),
    };
    state.read_offset += consumed_bytes as u64;
    if chunk_str.is_empty() {
        return true;
    }

    let combined: std::borrow::Cow<'_, str> = if state.partial_line_tail.is_empty() {
        chunk_str
    } else {
        let mut joined = std::mem::take(&mut state.partial_line_tail);
        joined.push_str(&chunk_str);
        std::borrow::Cow::Owned(joined)
    };

    for segment in combined.split_inclusive('\n') {
        if segment.ends_with('\n') {
            if let Some(step) = parse_transcript_step_line(segment.trim()) {
                upsert_cached_step(&mut state.cached_steps, step);
            }
        } else {
            let trimmed = segment.trim();
            if !trimmed.is_empty() {
                if let Some(step) = parse_transcript_step_line(trimmed) {
                    upsert_cached_step(&mut state.cached_steps, step);
                } else {
                    state.partial_line_tail = segment.to_string();
                }
            }
        }
    }
    true
}

pub fn slice_active_turn_steps<'a>(
    steps: &'a [TranscriptStep],
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
) -> &'a [TranscriptStep] {
    if steps.is_empty() {
        return &[];
    }
    let min_step = baseline_step_index.unwrap_or(-1);
    if let Some(pos) = steps.iter().rposition(|s| {
        s.step_type == "USER_INPUT"
            && s.step_index > min_step
            && s.created_at_ms
                .is_none_or(|ts| baseline_step_index.is_some() || ts >= turn_started_at_ms - 15_000)
    }) {
        return &steps[pos..];
    }
    if baseline_step_index.is_some() {
        if let Some(pos) = steps.iter().position(|s| s.step_index > min_step) {
            return &steps[pos..];
        }
        return &[];
    }
    if let Some(pos) = steps.iter().rposition(|s| s.step_type == "USER_INPUT") {
        return &steps[pos..];
    }
    steps
}

pub(crate) fn extract_background_task_id(content: &str) -> Option<String> {
    let idx = content.find(BACKGROUND_TASK_MARKER)?;
    let rest = &content[idx + BACKGROUND_TASK_MARKER.len()..];
    let token = rest
        .split_whitespace()
        .next()?
        .trim_matches(|ch: char| matches!(ch, '"' | '\'' | '.' | ',' | ')' | ']'));
    (!token.is_empty()).then(|| token.to_string())
}

pub(crate) fn extract_system_message_sender(content: &str) -> Option<String> {
    let idx = content.find("sender=")?;
    let rest = &content[idx + "sender=".len()..];
    let token = rest
        .split_whitespace()
        .next()?
        .trim_matches(|ch: char| matches!(ch, '"' | '\'' | '.' | ',' | ';'));
    (!token.is_empty()).then(|| token.to_string())
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum SystemMessageKind {
    StillRunning { sender: String },
    TaskFinished { sender: String, output: String },
    TaskCanceled { sender: String, output: String },
    SystemTeardown,
    Other,
}

fn extract_system_message_envelope_body(raw: &str) -> &str {
    let mut slice = raw.trim();
    if let Some(close_idx) = slice.rfind("</SYSTEM_MESSAGE>") {
        let before_close = &slice[..close_idx];
        if let Some(open_idx) = before_close.rfind("<SYSTEM_MESSAGE>") {
            slice = &before_close[open_idx + "<SYSTEM_MESSAGE>".len()..];
        }
    } else if let Some(open_idx) = slice.rfind("<SYSTEM_MESSAGE>") {
        let after_open = &slice[open_idx + "<SYSTEM_MESSAGE>".len()..];
        if after_open.trim_start().starts_with("[Message]") {
            slice = after_open;
        }
    }
    slice = slice.trim();
    if slice.starts_with("[Message]") {
        let first_line_end = slice.find('\n').unwrap_or(slice.len());
        if let Some(content_pos) = slice[..first_line_end].find("content=") {
            slice = slice[content_pos + "content=".len()..].trim();
        }
    }
    slice
}

fn first_non_empty_line_lower(text: &str) -> String {
    text.lines()
        .find(|line| !line.trim().is_empty())
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase()
}

/// Strips the `<SYSTEM_MESSAGE>` / `[Message] ... content=` / `Task id "..." finished|canceled with result:`
/// wrapper from a background task completion or cancellation message so only the clean command output remains.
pub fn clean_background_task_system_message_output(raw: &str) -> String {
    let mut slice = extract_system_message_envelope_body(raw);
    if slice.starts_with("Task id ") {
        let header_end = slice.find('\n').unwrap_or(slice.len());
        let header = &slice[..header_end];
        let markers = [
            "finished with result:",
            "was canceled with result:",
            "was cancelled with result:",
        ];
        if let Some((pos, len)) = markers
            .iter()
            .filter_map(|m| header.find(m).map(|idx| (idx, m.len())))
            .min_by_key(|(idx, _)| *idx)
        {
            slice = slice[pos + len..].trim_start_matches([' ', '\t', '\r', '\n']);
        }
    }
    slice.trim().to_string()
}

pub(crate) fn classify_system_message(raw: &str) -> SystemMessageKind {
    let Some(sender) = extract_system_message_sender(raw) else {
        return SystemMessageKind::Other;
    };
    let body = extract_system_message_envelope_body(raw);
    let body_lower = body.to_ascii_lowercase();
    let first_line_lower = first_non_empty_line_lower(body);

    if sender.eq_ignore_ascii_case("system") {
        if body_lower.contains("all your subagents and background tasks have been stopped") {
            return SystemMessageKind::SystemTeardown;
        }
        return SystemMessageKind::Other;
    }

    if first_line_lower.starts_with("task id ") {
        if first_line_lower.contains("was canceled with result:")
            || first_line_lower.contains("was cancelled with result:")
        {
            return SystemMessageKind::TaskCanceled {
                sender,
                output: clean_background_task_system_message_output(raw),
            };
        }
        if first_line_lower.contains("finished with result:") {
            return SystemMessageKind::TaskFinished {
                sender,
                output: clean_background_task_system_message_output(raw),
            };
        }
    }

    if first_line_lower.starts_with("background command is still running")
        || first_line_lower.contains("is still running after ")
        || ((first_line_lower.starts_with("task ")
            || first_line_lower.starts_with("background task ")
            || first_line_lower.starts_with("schedule ")
            || first_line_lower.starts_with("workflow "))
            && first_line_lower.contains("still running"))
    {
        return SystemMessageKind::StillRunning { sender };
    }

    SystemMessageKind::TaskFinished {
        sender,
        output: clean_background_task_system_message_output(raw),
    }
}

pub(crate) fn is_still_running_system_message(raw: &str) -> bool {
    if matches!(classify_system_message(raw), SystemMessageKind::StillRunning { .. }) {
        return true;
    }
    let body = extract_system_message_envelope_body(raw);
    let first_line_lower = first_non_empty_line_lower(body);
    if first_line_lower.starts_with("task id ")
        && (first_line_lower.contains("finished with result:")
            || first_line_lower.contains("was canceled with result:")
            || first_line_lower.contains("was cancelled with result:"))
    {
        return false;
    }
    first_line_lower.starts_with("background command is still running")
        || first_line_lower.contains("is still running after ")
}

fn extract_invoked_subagent_cid(content: &str) -> Option<String> {
    if !content.contains("conversationId") && !content.contains("conversation_id") {
        return None;
    }
    let obj = parse_output_json(Some(content))?;
    if response_indicates_failure("", None, Some(&obj), Some(content)) {
        return None;
    }
    obj.get("conversationId")
        .or_else(|| obj.get("conversation_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn clean_error_text(step: &TranscriptStep) -> String {
    extract_terminal_step_error(step)
}

pub(crate) fn parse_retries_remaining(msg: &str) -> Option<u32> {
    let search_slice =
        if crate::chat::turn_pipeline::is_malformed_function_call_message(msg) {
            msg.rfind('}').map(|idx| &msg[idx + 1..]).unwrap_or(msg)
        } else {
            msg
        };
    let lower = search_slice.to_ascii_lowercase();
    let pos = lower.rfind("retries remaining:")?;
    let tail = lower[pos + "retries remaining:".len()..].trim_start();
    let digits: String = tail.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    digits.parse::<u32>().ok()
}

fn format_recovery_notice_error(err: &str) -> String {
    if crate::chat::turn_pipeline::is_malformed_function_call_message(err) {
        crate::chat::turn_pipeline::format_malformed_function_call_summary(err)
    } else {
        err.to_string()
    }
}

pub(crate) fn is_immediate_terminal_error(msg: &str) -> bool {
    if crate::chat::turn_pipeline::is_malformed_function_call_message(msg) {
        return false;
    }
    let lower = msg.to_ascii_lowercase();
    lower.contains("attempt 5")
        || lower.contains("individual quota reached")
        || lower.contains("resource_exhausted")
        || lower.contains("resource has been exhausted")
        || lower.contains("not authenticated")
        || lower.contains("authentication")
        || lower.contains("unauthorized")
}

/// Matches early provider retry errors (`API error (attempt 1)`..`attempt 4`) or self-healing
/// Antigravity retries (`Retries remaining: N` with `N > 0`) that are still backing off/retrying
/// unless they already indicate an immediate quota or auth failure.
pub(crate) fn is_in_flight_api_retry_error(msg: &str) -> bool {
    if is_immediate_terminal_error(msg) {
        return false;
    }
    if parse_retries_remaining(msg).is_some_and(|remaining| remaining > 0) {
        return true;
    }
    let lower = msg.to_ascii_lowercase();
    (1..=4).any(|attempt| lower.contains(&format!("api error (attempt {attempt})")))
}

fn unquote_json_scalar(val: &Value) -> Option<String> {
    match val {
        Value::Bool(b) => Some(b.to_string()),
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                return None;
            }
            if trimmed.starts_with('"') && trimmed.ends_with('"') && trimmed.len() >= 2 {
                if let Ok(unquoted) = serde_json::from_str::<String>(trimmed) {
                    let inner = unquoted.trim();
                    return (!inner.is_empty()).then(|| inner.to_string());
                }
                let inner = trimmed[1..trimmed.len() - 1].trim();
                return (!inner.is_empty()).then(|| inner.to_string());
            }
            Some(trimmed.to_string())
        }
        _ => None,
    }
}

fn extract_unquoted_arg_str(args: &Value, keys: &[&str]) -> Option<String> {
    keys.iter()
        .filter_map(|key| args.get(*key))
        .find_map(unquote_json_scalar)
}

fn extract_unquoted_arg_str_list(args: &Value, keys: &[&str]) -> Vec<String> {
    for key in keys {
        let Some(val) = args.get(*key) else {
            continue;
        };
        match val {
            Value::Array(arr) => {
                return arr.iter().filter_map(unquote_json_scalar).collect();
            }
            Value::String(raw) => {
                let mut candidate = raw.trim().to_string();
                for _ in 0..2 {
                    if let Ok(parsed) = serde_json::from_str::<Value>(&candidate) {
                        match parsed {
                            Value::Array(arr) => {
                                return arr.iter().filter_map(unquote_json_scalar).collect();
                            }
                            Value::String(inner) => {
                                candidate = inner.trim().to_string();
                                continue;
                            }
                            _ => break,
                        }
                    }
                    break;
                }
            }
            _ => {}
        }
    }
    Vec::new()
}

pub(crate) fn tool_call_is_daemon(tc: &TranscriptToolCall) -> bool {
    extract_unquoted_arg_str(&tc.args, &["IsDaemon", "is_daemon", "isDaemon"])
        .is_some_and(|v| v.eq_ignore_ascii_case("true"))
}

fn parse_manage_task_status_token(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "RUNNING" => Some(true),
        "DONE" | "COMPLETED" | "FAILED" | "ERROR" | "KILLED" | "CANCELED" | "CANCELLED"
        | "EXITED" | "STOPPED" => Some(false),
        _ => None,
    }
}

pub(crate) fn extract_manage_task_status_updates(content: &str) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    let mut current_task: Option<String> = None;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Task:") {
            let id = rest.trim();
            if !id.is_empty() {
                current_task = Some(id.to_string());
            }
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix("Status:") {
            if let Some(ref tid) = current_task {
                if let Some(is_running) = parse_manage_task_status_token(rest) {
                    out.push((tid.clone(), is_running));
                }
            }
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("/task-") && !lower.contains("daemon") {
            let has_running = trimmed
                .split(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
                .any(|tok| tok.eq_ignore_ascii_case("RUNNING"));
            if has_running {
                for token in trimmed.split_whitespace() {
                    let clean_tok = token.trim_matches(|ch: char| {
                        matches!(ch, '"' | '\'' | ',' | ')' | '(' | '[' | ']' | ':' | ';')
                    });
                    if let Some((_, suffix)) = clean_tok.split_once("/task-") {
                        if !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit()) {
                            out.push((clean_tok.to_string(), true));
                        }
                    }
                }
            }
        }
    }
    out
}

fn looks_like_subagent_recipient(recipient: &str) -> bool {
    recipient.len() >= 8
        && !recipient.contains(' ')
        && !recipient.eq_ignore_ascii_case("parent")
        && !recipient.eq_ignore_ascii_case("user")
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(super) struct AnalyzedTurnState {
    pub(super) verdict: TranscriptVerdict,
    pub(super) has_open_async_work: bool,
    pub(super) resolved_bg_tasks: HashSet<String>,
    pub(super) all_tasks_torndown: bool,
}

#[derive(Default)]
struct AsyncStepTracker {
    open_bg_tasks: HashSet<String>,
    resolved_bg_tasks: HashSet<String>,
    all_tasks_torndown: bool,
    open_subagents: HashSet<String>,
    known_subagents: HashSet<String>,
    daemon_tool_steps: HashSet<i64>,
    daemon_task_ids: HashSet<String>,
    invoke_steps: HashSet<i64>,
    manage_task_steps: HashMap<i64, (String, Option<String>)>,
    send_message_steps: HashMap<i64, String>,
    manage_subagents_steps: HashMap<i64, (String, Vec<String>)>,
    expected_tool_steps: HashSet<i64>,
    finished_tool_steps: HashSet<i64>,
    active_running_generic: bool,
}

impl AsyncStepTracker {
    fn ingest_step(&mut self, step: &TranscriptStep, last_error_step: i64) {
        match step.step_type.as_str() {
            "PLANNER_RESPONSE" => {
                if !is_failed_planner_step(step) && !step.tool_calls.is_empty() {
                    let after_last_error = step.step_index > last_error_step;
                    for (idx, tc) in step.tool_calls.iter().enumerate() {
                        let expected_step = step.step_index + 1 + idx as i64;
                        let (_, clean) = strip_mcp_prefix(&tc.name, &Value::Null);
                        if tool_call_is_daemon(tc) {
                            self.daemon_tool_steps.insert(expected_step);
                        }
                        if clean == "invoke_subagent" {
                            self.invoke_steps.insert(expected_step);
                        } else if clean == "manage_task" {
                            let action = extract_unquoted_arg_str(&tc.args, &["Action", "action"])
                                .unwrap_or_default()
                                .to_ascii_lowercase();
                            let task_id =
                                extract_unquoted_arg_str(&tc.args, &["TaskId", "task_id", "taskId"]);
                            self.manage_task_steps
                                .insert(expected_step, (action, task_id));
                        } else if clean == "send_message" {
                            if let Some(recipient) =
                                extract_unquoted_arg_str(&tc.args, &["Recipient", "recipient"])
                            {
                                self.send_message_steps.insert(expected_step, recipient);
                            }
                        } else if clean == "manage_subagents" {
                            let action = extract_unquoted_arg_str(&tc.args, &["Action", "action"])
                                .unwrap_or_default()
                                .to_ascii_lowercase();
                            let cids = extract_unquoted_arg_str_list(
                                &tc.args,
                                &["ConversationIds", "conversation_ids", "conversationIds"],
                            );
                            self.manage_subagents_steps
                                .insert(expected_step, (action, cids));
                        }
                        if after_last_error {
                            self.expected_tool_steps.insert(expected_step);
                        }
                    }
                }
            }
            "GENERIC" => {
                let step_failed = matches!(step.status.as_str(), "ERROR" | "FAILED")
                    || step
                        .content
                        .contains("Encountered error in step execution:");
                if let Some(task_id) = extract_background_task_id(&step.content) {
                    if self.daemon_tool_steps.contains(&step.step_index) {
                        self.daemon_task_ids.insert(task_id);
                    } else {
                        self.open_bg_tasks.insert(task_id);
                    }
                    self.finished_tool_steps.insert(step.step_index);
                } else if step.status != "RUNNING" {
                    self.finished_tool_steps.insert(step.step_index);
                } else if step.step_index > last_error_step {
                    self.active_running_generic = true;
                }
                if self.invoke_steps.contains(&step.step_index) {
                    if let Some(cid) = extract_invoked_subagent_cid(&step.content) {
                        self.known_subagents.insert(cid.clone());
                        self.open_subagents.insert(cid);
                    }
                }
                if let Some((action, task_id_opt)) = self.manage_task_steps.get(&step.step_index) {
                    if !step_failed {
                        if action == "kill" {
                            if let Some(tid) = task_id_opt {
                                self.open_bg_tasks.remove(tid);
                                self.resolved_bg_tasks.insert(tid.clone());
                            }
                        } else {
                            for (tid, is_running) in extract_manage_task_status_updates(&step.content)
                            {
                                if self.daemon_task_ids.contains(&tid) {
                                    continue;
                                }
                                if is_running {
                                    self.open_bg_tasks.insert(tid);
                                } else {
                                    self.open_bg_tasks.remove(&tid);
                                    self.resolved_bg_tasks.insert(tid);
                                }
                            }
                        }
                    }
                }
                if let Some(recipient) = self.send_message_steps.get(&step.step_index) {
                    if !step_failed
                        && (self.known_subagents.contains(recipient)
                            || looks_like_subagent_recipient(recipient))
                    {
                        self.known_subagents.insert(recipient.clone());
                        self.open_subagents.insert(recipient.clone());
                    }
                }
                if let Some((action, cids)) = self.manage_subagents_steps.get(&step.step_index) {
                    if !step_failed {
                        if action == "kill_all" {
                            self.open_subagents.clear();
                        } else if action == "kill" {
                            for cid in cids {
                                self.open_subagents.remove(cid);
                            }
                        }
                    }
                }
            }
            "SYSTEM_MESSAGE" => match classify_system_message(&step.content) {
                SystemMessageKind::StillRunning { sender } => {
                    if !self.daemon_task_ids.contains(&sender) {
                        self.open_bg_tasks.insert(sender);
                    }
                }
                SystemMessageKind::TaskFinished { sender, .. }
                | SystemMessageKind::TaskCanceled { sender, .. } => {
                    self.open_bg_tasks.remove(&sender);
                    self.resolved_bg_tasks.insert(sender.clone());
                    self.open_subagents.remove(&sender);
                }
                SystemMessageKind::SystemTeardown => {
                    self.open_bg_tasks.clear();
                    self.open_subagents.clear();
                    self.all_tasks_torndown = true;
                }
                SystemMessageKind::Other => {}
            },
            _ => {}
        }
    }
}

fn collect_prior_async_context(prior_steps: &[&TranscriptStep]) -> (HashSet<String>, HashSet<String>) {
    let mut tracker = AsyncStepTracker::default();
    for step in prior_steps {
        tracker.ingest_step(step, -1);
    }
    (tracker.open_bg_tasks, tracker.daemon_task_ids)
}

fn has_recently_active_task_log(
    logs_dir: &Path,
    task_ids: &HashSet<String>,
    max_age: Duration,
) -> bool {
    let Some(tasks_dir) = logs_dir.parent().map(|p| p.join("tasks")) else {
        return false;
    };
    if !tasks_dir.is_dir() {
        return false;
    }
    let now = SystemTime::now();
    for task_id in task_ids {
        let segment = task_id.rsplit('/').next().unwrap_or(task_id.as_str()).trim();
        if segment.is_empty()
            || segment.contains("..")
            || segment.contains('/')
            || segment.contains('\\')
        {
            continue;
        }
        let log_path = tasks_dir.join(format!("{segment}.log"));
        let Ok(meta) = fs::metadata(&log_path) else {
            continue;
        };
        let Ok(modified) = meta.modified() else {
            continue;
        };
        if let Ok(age) = now.duration_since(modified) {
            if age <= max_age {
                return true;
            }
        } else {
            // Clock skew where mtime is slightly in the future still counts as active.
            return true;
        }
    }
    false
}

fn is_file_modified_within(path: &Path, now: SystemTime, max_age: Duration) -> bool {
    let Ok(meta) = fs::metadata(path) else {
        return false;
    };
    let Ok(modified) = meta.modified() else {
        return false;
    };
    match now.duration_since(modified) {
        Ok(age) => age <= max_age,
        Err(_) => true,
    }
}

fn is_valid_brain_cid(cid: &str) -> bool {
    !cid.is_empty()
        && cid.len() <= 128
        && cid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn read_last_non_empty_line(path: &Path) -> Option<String> {
    const TAIL_BYTES: u64 = 64 * 1024;
    let mut file = fs::File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    if len == 0 {
        return None;
    }
    if len > TAIL_BYTES {
        file.seek(SeekFrom::End(-(TAIL_BYTES as i64))).ok()?;
        let mut buf = Vec::with_capacity(TAIL_BYTES as usize);
        file.read_to_end(&mut buf).ok()?;
        let chunk = String::from_utf8_lossy(&buf);
        if let Some((_, after_first_nl)) = chunk.split_once('\n') {
            if let Some(last) = after_first_nl.lines().rev().find(|l| !l.trim().is_empty()) {
                return Some(last.to_string());
            }
        }
    }
    let raw = fs::read_to_string(path).ok()?;
    raw.lines()
        .rev()
        .find(|l| !l.trim().is_empty())
        .map(str::to_string)
}

fn has_native_swarm_manifest(logs_dir: &Path) -> bool {
    logs_dir
        .parent()
        .is_some_and(|sys_gen| sys_gen.join("swarm").join("members.json").is_file())
}

fn is_worker_transcript_actively_running(worker_logs_dir: &Path) -> bool {
    let Some(path) = resolve_transcript_file(worker_logs_dir) else {
        return false;
    };
    let Some(last_line) = read_last_non_empty_line(&path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(&last_line) else {
        return false;
    };
    let step_type = val
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_uppercase();
    let status = val
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("DONE")
        .to_ascii_uppercase();
    if is_failed_planner_status(&status) || step_type == "ERROR_MESSAGE" {
        return false;
    }
    if matches!(
        status.as_str(),
        "RUNNING" | "PENDING" | "IN_PROGRESS" | "GENERATING"
    ) {
        return true;
    }
    if step_type == "PLANNER_RESPONSE" {
        let has_tool_calls = val
            .get("tool_calls")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        return has_tool_calls || status != "DONE";
    }
    matches!(step_type.as_str(), "GENERIC" | "USER_INPUT")
}

/// Returns `true` when the Antigravity conversation owns a native `/swarm`
/// (`<brain>/<cid>/.system_generated/swarm/members.json`) with at least one
/// non-coordinator worker actively running/working (with fresh activity on
/// `members.json`, `board.jsonl`, or the worker's transcript/task logs).
///
/// Prevents fallback force-settle (`manager.stop`) from sending `session/cancel`
/// while the coordinator pauses waiting for native swarm worker board wakeups.
pub(crate) fn has_active_native_swarm_workers(logs_dir: &Path, max_age: Duration) -> bool {
    let Some(sys_gen_dir) = logs_dir.parent() else {
        return false;
    };
    let swarm_dir = sys_gen_dir.join("swarm");
    let members_path = swarm_dir.join("members.json");
    let Ok(raw) = fs::read_to_string(&members_path) else {
        return false;
    };
    let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
        return false;
    };
    let Some(members) = parsed.get("members").and_then(Value::as_object) else {
        return false;
    };

    let now = SystemTime::now();
    let board_path = swarm_dir.join("board.jsonl");
    let swarm_files_fresh = is_file_modified_within(&members_path, now, max_age)
        || is_file_modified_within(&board_path, now, max_age);
    let brain_root = sys_gen_dir.parent().and_then(Path::parent);

    for (name, entry) in members {
        let role = entry
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if name.eq_ignore_ascii_case("coordinator") || role.eq_ignore_ascii_case("coordinator") {
            continue;
        }
        let phase = entry
            .get("phase")
            .and_then(Value::as_str)
            .unwrap_or("RUNNING")
            .trim();
        let desired_state = entry
            .get("desired_state")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let killed = entry.get("killed").and_then(Value::as_bool).unwrap_or(false)
            || desired_state.eq_ignore_ascii_case("KILLED")
            || phase.eq_ignore_ascii_case("KILLED");
        if killed || phase.eq_ignore_ascii_case("STOPPED") {
            continue;
        }

        let wake_mode = entry
            .get("wake_mode")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        let member_working = wake_mode.eq_ignore_ascii_case("working")
            || (wake_mode.is_empty() && desired_state.eq_ignore_ascii_case("RUNNING"));

        let worker_cid = entry
            .get("conversation_id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|cid| is_valid_brain_cid(cid));

        let worker_logs_dir = brain_root
            .zip(worker_cid)
            .map(|(root, cid)| root.join(cid).join(".system_generated").join("logs"));
        let worker_transcript_fresh = match (brain_root, worker_cid) {
            (Some(root), Some(cid)) => {
                let worker_sys_gen = root.join(cid).join(".system_generated");
                let worker_logs = worker_sys_gen.join("logs");
                if resolve_transcript_file(&worker_logs)
                    .is_some_and(|p| is_file_modified_within(&p, now, max_age))
                {
                    true
                } else {
                    let worker_tasks = worker_sys_gen.join("tasks");
                    fs::read_dir(&worker_tasks).ok().is_some_and(|entries| {
                        entries.flatten().any(|e| {
                            e.path().extension().and_then(|s| s.to_str()) == Some("log")
                                && is_file_modified_within(&e.path(), now, max_age)
                        })
                    })
                }
            }
            _ => false,
        };

        if member_working && (swarm_files_fresh || worker_transcript_fresh) {
            return true;
        }
        if !member_working
            && worker_transcript_fresh
            && worker_logs_dir
                .as_deref()
                .is_some_and(is_worker_transcript_actively_running)
        {
            return true;
        }
    }
    false
}

pub(super) fn analyze_turn_state(
    turn_slice: &[TranscriptStep],
    last_stdout_step_index: Option<i64>,
    catchup_already_active: bool,
    prior_daemon_task_ids: &HashSet<String>,
) -> AnalyzedTurnState {
    if turn_slice.is_empty() {
        return AnalyzedTurnState {
            verdict: TranscriptVerdict::NoCatchupNeeded,
            has_open_async_work: false,
            resolved_bg_tasks: HashSet::new(),
            all_tasks_torndown: false,
        };
    }
    let max_step = turn_slice.last().map(|s| s.step_index).unwrap_or(-1);
    let has_non_user_work = turn_slice.iter().any(|s| s.step_type != "USER_INPUT");
    let advanced_past_stdout = match last_stdout_step_index {
        Some(seen) => max_step > seen,
        None => has_non_user_work,
    };
    let has_bg_or_system_work = turn_slice.iter().any(|s| {
        s.step_type == "SYSTEM_MESSAGE"
            || is_error_step(s)
            || (s.step_type == "GENERIC"
                && (extract_background_task_id(&s.content).is_some()
                    || !extract_manage_task_status_updates(&s.content).is_empty()))
    });

    let last_error_step = turn_slice
        .iter()
        .rev()
        .find(|s| is_error_step(s))
        .map(|s| s.step_index)
        .unwrap_or(-1);

    let mut tracker = AsyncStepTracker {
        daemon_task_ids: prior_daemon_task_ids.clone(),
        ..Default::default()
    };
    for step in turn_slice {
        tracker.ingest_step(step, last_error_step);
    }

    let has_open_async_work = !tracker.open_bg_tasks.is_empty() || !tracker.open_subagents.is_empty();

    if !catchup_already_active
        && !advanced_past_stdout
        && !has_bg_or_system_work
        && !has_open_async_work
    {
        return AnalyzedTurnState {
            verdict: TranscriptVerdict::NoCatchupNeeded,
            has_open_async_work,
            resolved_bg_tasks: tracker.resolved_bg_tasks,
            all_tasks_torndown: tracker.all_tasks_torndown,
        };
    }

    let unresolved_sync_tools = tracker
        .expected_tool_steps
        .iter()
        .any(|s| !tracker.finished_tool_steps.contains(s));
    let has_open_work = unresolved_sync_tools
        || tracker.active_running_generic
        || has_open_async_work;

    let Some(last) = turn_slice.last() else {
        return AnalyzedTurnState {
            verdict: TranscriptVerdict::NoCatchupNeeded,
            has_open_async_work,
            resolved_bg_tasks: tracker.resolved_bg_tasks,
            all_tasks_torndown: tracker.all_tasks_torndown,
        };
    };

    if last.step_type == "PLANNER_RESPONSE"
        && last.status == "DONE"
        && last.tool_calls.is_empty()
        && !last.content.trim().is_empty()
        && !has_open_work
    {
        return AnalyzedTurnState {
            verdict: TranscriptVerdict::Completed {
                step_index: last.step_index,
            },
            has_open_async_work,
            resolved_bg_tasks: tracker.resolved_bg_tasks,
            all_tasks_torndown: tracker.all_tasks_torndown,
        };
    }

    if is_error_step(last) && !has_open_work {
        let msg = clean_error_text(last);
        let immediate = is_immediate_terminal_error(&msg);
        return AnalyzedTurnState {
            verdict: TranscriptVerdict::TerminalError {
                step_index: last.step_index,
                message: msg,
                immediate,
            },
            has_open_async_work,
            resolved_bg_tasks: tracker.resolved_bg_tasks,
            all_tasks_torndown: tracker.all_tasks_torndown,
        };
    }

    AnalyzedTurnState {
        verdict: TranscriptVerdict::ActiveProgress,
        has_open_async_work,
        resolved_bg_tasks: tracker.resolved_bg_tasks,
        all_tasks_torndown: tracker.all_tasks_torndown,
    }
}

pub fn analyze_turn_verdict(
    turn_slice: &[TranscriptStep],
    last_stdout_step_index: Option<i64>,
    catchup_already_active: bool,
) -> TranscriptVerdict {
    analyze_turn_state(
        turn_slice,
        last_stdout_step_index,
        catchup_already_active,
        &HashSet::new(),
    )
    .verdict
}

#[derive(Clone, Debug)]
struct LiveAcpToolRef {
    id: String,
    tool_name: String,
    file_path: Option<String>,
    command: Option<String>,
    is_subagent: bool,
    subagent_role: Option<String>,
    subagent_prompt: Option<String>,
}

fn unwrap_transcript_mcp_args(args: &Value) -> Value {
    let inner = args.get("Arguments").or_else(|| args.get("arguments"));
    match inner {
        Some(Value::String(s)) => serde_json::from_str::<Value>(s.trim()).unwrap_or_else(|_| args.clone()),
        Some(other) if !other.is_null() => other.clone(),
        _ => args.clone(),
    }
}

fn extract_transcript_subagent_role_prompt(tc: &TranscriptToolCall) -> (Option<String>, Option<String>) {
    let args = unwrap_transcript_mcp_args(&tc.args);
    let pick = |keys: &[&str]| -> Option<String> {
        for k in keys {
            if let Some(s) = args
                .get(*k)
                .or_else(|| tc.args.get(*k))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(s.to_string());
            }
        }
        None
    };
    let role = pick(&["role", "Role"])
        .filter(|r| !r.eq_ignore_ascii_case("subagent"))
        .map(|r| r.to_ascii_lowercase());
    let prompt = pick(&["task", "Task", "prompt", "Prompt", "brief", "Brief"]);
    (role, prompt)
}

fn collect_turn_acp_tools(thread_id: &str, turn_started_at_ms: i64) -> Vec<LiveAcpToolRef> {
    let Ok(items) = threads().lock() else {
        return Vec::new();
    };
    let Some(thread) = items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
    else {
        return Vec::new();
    };
    let Some(thread_items) = thread.get("items").and_then(Value::as_array) else {
        return Vec::new();
    };
    thread_items
        .iter()
        .filter_map(|it| {
            let id = it.get("id").and_then(Value::as_str)?;
            if !id.starts_with("call_") {
                return None;
            }
            let created_ms = it
                .get("createdAtUnixMs")
                .and_then(Value::as_i64)
                .unwrap_or(0);
            if created_ms + 5_000 < turn_started_at_ms {
                return None;
            }
            let (_, resolved_name) = crate::chat::subagents::resolve_item_clean_tool_name(it);
            let tool_name = resolved_name.trim().to_string();
            let file_path = it
                .get("filePath")
                .and_then(Value::as_str)
                .map(crate::chat::subagents::normalize_tool_match_path)
                .filter(|s| !s.is_empty());
            let command = it
                .get("command")
                .and_then(Value::as_str)
                .map(crate::chat::subagents::normalize_tool_match_command)
                .filter(|s| !s.is_empty());
            let is_subagent = it.get("toolKind").and_then(Value::as_str) == Some("subagent")
                || it.get("subagentMeta").is_some()
                || crate::acp::is_subagent_tool_name(&tool_name)
                || crate::chat::subagents::is_invoke_subagent_tool_name(&tool_name);
            let subagent_role = it
                .pointer("/subagentMeta/role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("subagent"))
                .map(|s| s.to_ascii_lowercase());
            let subagent_prompt = it
                .pointer("/subagentMeta/prompt")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            Some(LiveAcpToolRef {
                id: id.to_string(),
                tool_name,
                file_path,
                command,
                is_subagent,
                subagent_role,
                subagent_prompt,
            })
        })
        .collect()
}

fn find_live_acp_tool_match_idx(
    live_acp_tools: &[LiveAcpToolRef],
    used: &mut HashSet<usize>,
    tc: &TranscriptToolCall,
) -> Option<usize> {
    if live_acp_tools.is_empty() {
        return None;
    }
    let (tool_kind, _srv, _title, cmd, path, _, _) =
        crate::acp::classify_tool_metadata(&tc.name, &tc.args);
    let norm_cmd = cmd
        .as_deref()
        .map(crate::chat::subagents::normalize_tool_match_command)
        .filter(|s| !s.is_empty());
    let norm_path = path
        .as_deref()
        .map(crate::chat::subagents::normalize_tool_match_path)
        .filter(|s| !s.is_empty());
    let tc_clean = crate::acp::strip_mcp_prefix(&tc.name, &tc.args).1;
    let is_subagent_tc = tool_kind == "subagent"
        || crate::acp::is_subagent_tool_name(&tc_clean)
        || crate::chat::subagents::is_invoke_subagent_tool_name(&tc_clean);

    let matched_idx = if is_subagent_tc {
        let (tc_role, tc_prompt) = extract_transcript_subagent_role_prompt(tc);
        // Prefer exact prompt match first, then role match, then any unused non-conflicting subagent call.
        let by_prompt = tc_prompt.as_deref().and_then(|p| {
            live_acp_tools.iter().enumerate().find_map(|(i, item)| {
                (!used.contains(&i)
                    && item.is_subagent
                    && item.subagent_prompt.as_deref() == Some(p))
                .then_some(i)
            })
        });
        let by_role = by_prompt.or_else(|| {
            tc_role.as_deref().and_then(|r| {
                live_acp_tools.iter().enumerate().find_map(|(i, item)| {
                    if used.contains(&i) || !item.is_subagent {
                        return None;
                    }
                    let prompts_conflict = tc_prompt.is_some()
                        && item.subagent_prompt.is_some()
                        && tc_prompt != item.subagent_prompt;
                    (!prompts_conflict && item.subagent_role.as_deref() == Some(r)).then_some(i)
                })
            })
        });
        by_role.or_else(|| {
            live_acp_tools.iter().enumerate().find_map(|(i, item)| {
                if used.contains(&i) || !item.is_subagent {
                    return None;
                }
                let prompts_conflict = tc_prompt.is_some()
                    && item.subagent_prompt.is_some()
                    && tc_prompt != item.subagent_prompt;
                let roles_conflict = tc_role.is_some()
                    && item.subagent_role.is_some()
                    && tc_role != item.subagent_role;
                (!prompts_conflict && !roles_conflict).then_some(i)
            })
        })
    } else if let Some(ref c) = norm_cmd {
        live_acp_tools.iter().enumerate().find_map(|(i, item)| {
            (!used.contains(&i) && item.command.as_deref() == Some(c.as_str())).then_some(i)
        })
    } else if let Some(ref p) = norm_path {
        live_acp_tools.iter().enumerate().find_map(|(i, item)| {
            if used.contains(&i) || item.file_path.as_deref() != Some(p.as_str()) {
                return None;
            }
            let compatible_name = tc_clean.is_empty()
                || item.tool_name.is_empty()
                || item.tool_name.eq_ignore_ascii_case(&tc_clean);
            compatible_name.then_some(i)
        })
    } else if !tc_clean.is_empty() && !tc_clean.eq_ignore_ascii_case("call_mcp_tool") {
        live_acp_tools.iter().enumerate().find_map(|(i, item)| {
            if used.contains(&i)
                || item.is_subagent
                || item.command.is_some()
                || item.file_path.is_some()
            {
                return None;
            }
            (!item.tool_name.is_empty()
                && !item.tool_name.eq_ignore_ascii_case("call_mcp_tool")
                && item.tool_name.eq_ignore_ascii_case(&tc_clean))
            .then_some(i)
        })
    } else {
        None
    };

    if let Some(idx) = matched_idx {
        used.insert(idx);
    }
    matched_idx
}

fn supersede_fallback_tool_item(
    thread_id: &str,
    run_id: &str,
    fallback_id: &str,
    live_call_id: &str,
) -> bool {
    let updated_live_item: Option<Value> = {
        let Ok(mut all_threads) = threads().lock() else {
            return false;
        };
        let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return false;
        };
        let removed_and_live = if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
            let fb_pos = items
                .iter()
                .position(|it| it.get("id").and_then(Value::as_str) == Some(fallback_id));
            let live_pos = items
                .iter()
                .position(|it| it.get("id").and_then(Value::as_str) == Some(live_call_id));
            if let (Some(fb_idx), Some(live_idx)) = (fb_pos, live_pos) {
                let fb_clone = items[fb_idx].clone();
                crate::chat::subagents::fold_superseded_fallback_into_live_item(
                    &fb_clone,
                    &mut items[live_idx],
                );
                let live_clone = items[live_idx].clone();
                items.remove(fb_idx);
                Some(live_clone)
            } else {
                None
            }
        } else {
            None
        };
        if let Some(live_clone) = removed_and_live {
            let mut repointed = HashMap::new();
            repointed.insert(fallback_id.to_string(), live_call_id.to_string());
            crate::chat::subagents::repoint_subagent_run_call_ids(thread, &repointed);
            touch(thread);
            Some(live_clone)
        } else {
            None
        }
    };

    let Some(live_item) = updated_live_item else {
        return false;
    };
    if let Ok(mut live) = live_turns().lock() {
        if let Some(run) = live.runs.get_mut(run_id) {
            append_event(run, json!({ "kind": "remove", "itemId": fallback_id }), true);
            append_event(run, json!({ "kind": "upsert", "item": live_item }), true);
        }
    }
    live_cv().notify_all();
    persist_async();
    true
}

fn record_tool_step(
    thread_id: &str,
    run_id: &str,
    tool_id: String,
    tc: TranscriptToolCall,
    status: &str,
    output: Option<String>,
) {
    let acp_tool = build_acp_tool_call(
        tool_id,
        &tc.name,
        tc.args,
        status.to_string(),
        output,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    );
    record_acp_tool_update(thread_id, run_id, acp_tool);
}

fn generic_step_status(step: &TranscriptStep, is_background_task: bool) -> (&'static str, bool) {
    if is_background_task {
        return ("running", false);
    }
    match step.status.as_str() {
        "ERROR" | "FAILED" => ("failed", true),
        "RUNNING" => ("running", false),
        _ if step.content.contains("Encountered error in step execution:") => ("failed", true),
        _ => ("completed", true),
    }
}

fn collapse_newlines(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut prev_nl = false;
    for ch in text.chars() {
        if ch == '\r' {
            continue;
        }
        if ch == '\n' {
            if !prev_nl {
                out.push('\n');
                prev_nl = true;
            }
        } else {
            prev_nl = false;
            out.push(ch);
        }
    }
    out
}

fn text_already_streamed(run_id: &str, text: &str) -> bool {
    let cleaned_needle = sanitize_chat_text(text);
    let needle = cleaned_needle.trim();
    if needle.is_empty() {
        return true;
    }
    let Ok(live) = live_turns().lock() else {
        return false;
    };
    let Some(run) = live.runs.get(run_id) else {
        return false;
    };
    let cleaned_existing = sanitize_chat_text(&run.assistant_text);
    let existing = cleaned_existing.trim();
    if existing.is_empty() {
        return false;
    }
    if existing == needle || existing.ends_with(needle) {
        return true;
    }
    if needle.len() >= 16 {
        if existing.contains(needle) {
            return true;
        }
        let collapsed_existing = collapse_newlines(existing);
        let collapsed_needle = collapse_newlines(needle);
        if !collapsed_needle.is_empty() && collapsed_existing.contains(&collapsed_needle) {
            return true;
        }
    }
    false
}

fn settle_pre_error_running_tools(
    thread_id: &str,
    run_id: &str,
    err_step: i64,
    active_bg_steps: &HashSet<i64>,
) -> bool {
    let prefix = format!("t_{run_id}_");
    let mut updated_items = Vec::new();
    {
        let Ok(mut all_threads) = threads().lock() else {
            return false;
        };
        let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        else {
            return false;
        };
        let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) else {
            return false;
        };
        for it in items.iter_mut() {
            let Some(id) = it.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(rest) = id.strip_prefix(&prefix) else {
                continue;
            };
            let Ok(step_num) = rest.parse::<i64>() else {
                continue;
            };
            if step_num >= err_step || active_bg_steps.contains(&step_num) {
                continue;
            }
            let is_subagent = it.get("toolKind").and_then(Value::as_str) == Some("subagent")
                || it.get("subagentMeta").is_some()
                || it
                    .get("toolName")
                    .and_then(Value::as_str)
                    .is_some_and(|n| strip_mcp_prefix(n, &Value::Null).1 == "invoke_subagent");
            if is_subagent {
                continue;
            }
            let is_running = it.get("streaming").and_then(Value::as_bool) == Some(true)
                || matches!(
                    it.get("status").and_then(Value::as_str),
                    Some("running" | "inProgress" | "in_progress" | "pending" | "started")
                );
            if !is_running {
                continue;
            }
            it["status"] = json!("failed");
            it["streaming"] = json!(false);
            if it
                .get("text")
                .and_then(Value::as_str)
                .is_none_or(|t| t.trim().is_empty())
            {
                it["text"] = json!(INTERRUPTED_TOOL_TEXT);
            }
            updated_items.push(it.clone());
        }
        if !updated_items.is_empty() {
            touch(thread);
        }
    }
    if updated_items.is_empty() {
        return false;
    }
    {
        if let Ok(mut live) = live_turns().lock() {
            if let Some(run) = live.runs.get_mut(run_id) {
                for item in &updated_items {
                    append_event(run, json!({ "kind": "upsert", "item": item }), true);
                }
            }
        }
    }
    live_cv().notify_all();
    persist_async();
    true
}

pub fn poll_transcript_catchup_for_session(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    session_id: &str,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    state: &mut TranscriptCatchupState,
    force_read: bool,
) -> CatchupPollResult {
    let Some(dir) = antigravity_brain_logs_dir(session_id) else {
        return CatchupPollResult {
            projected_updates: false,
            verdict: TranscriptVerdict::NoCatchupNeeded,
        };
    };
    poll_transcript_catchup_in_dir(
        thread_id,
        run_id,
        assistant_id,
        Some(session_id),
        &dir,
        turn_started_at_ms,
        last_stdout_step_index,
        state,
        force_read,
    )
}

/// Matches transient stream interruption or early API-retry errors (excluding immediate quota/auth/network failures).
pub(crate) fn is_transient_stream_interruption(message: &str) -> bool {
    let lower = message.to_ascii_lowercase();
    (lower.contains("the stream was interrupted")
        || lower.contains("stream was interrupted")
        || is_in_flight_api_retry_error(&lower))
        && !is_immediate_terminal_error(&lower)
}

/// True when `text` is an Antigravity `"result"` error notice emitted alongside a spurious interruption.
pub(crate) fn is_spurious_antigravity_result_notice(text: &str) -> bool {
    let trimmed = text.trim();
    trimmed == "antigravity ended the turn with status ERROR"
        || trimmed.starts_with("antigravity error:")
}

/// Resolves the brain log directory for an Antigravity conversation ID.
pub(crate) fn brain_logs_dir_for_session(session_id: &str) -> Option<PathBuf> {
    antigravity_brain_logs_dir(session_id)
}

/// Returns `Some(step_index)` when the active turn slice in `logs_dir` already ended cleanly in `Completed`.
pub(crate) fn verify_completed_turn_on_disk_in_dir(
    logs_dir: &Path,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
) -> Option<i64> {
    let transcript_path = resolve_transcript_file(logs_dir)?;
    let raw = fs::read_to_string(&transcript_path).ok()?;
    let steps = parse_transcript_steps(&raw);
    let turn_slice = slice_active_turn_steps(&steps, baseline_step_index, turn_started_at_ms);
    let empty_daemons = HashSet::new();
    let analyzed = analyze_turn_state(turn_slice, last_stdout_step_index, true, &empty_daemons);
    if !analyzed.all_tasks_torndown
        && has_active_native_swarm_workers(logs_dir, ACTIVE_NATIVE_SWARM_WINDOW)
    {
        return None;
    }
    match analyzed.verdict {
        TranscriptVerdict::Completed { step_index } => Some(step_index),
        _ => None,
    }
}

pub fn poll_transcript_catchup_in_dir(
    thread_id: &str,
    run_id: &str,
    assistant_id: &str,
    session_id: Option<&str>,
    logs_dir: &Path,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    state: &mut TranscriptCatchupState,
    force_read: bool,
) -> CatchupPollResult {
    let Some(path) = resolve_transcript_file(logs_dir) else {
        return CatchupPollResult {
            projected_updates: false,
            verdict: TranscriptVerdict::NoCatchupNeeded,
        };
    };
    let Ok(meta) = fs::metadata(&path) else {
        return CatchupPollResult {
            projected_updates: false,
            verdict: TranscriptVerdict::NoCatchupNeeded,
        };
    };
    let len = meta.len();
    let modified = meta.modified().ok();
    if !force_read
        && state.catchup_activated
        && !state.prior_task_log_guard_active
        && !state.native_swarm_guard_active
        && !has_native_swarm_manifest(logs_dir)
        && state.cached_path.as_deref() == Some(path.as_path())
        && len == state.last_file_len
        && modified == state.last_modified
    {
        let cached_verdict = state
            .last_verdict
            .clone()
            .unwrap_or(TranscriptVerdict::ActiveProgress);
        return CatchupPollResult {
            projected_updates: false,
            verdict: cached_verdict,
        };
    }

    if !read_transcript_incremental(&path, len, state) {
        return CatchupPollResult {
            projected_updates: false,
            verdict: TranscriptVerdict::NoCatchupNeeded,
        };
    }
    state.last_file_len = len;
    state.last_modified = modified;

    let turn_start_pos = {
        let slice = slice_active_turn_steps(
            &state.cached_steps,
            state.baseline_step_index,
            turn_started_at_ms,
        );
        state.cached_steps.len() - slice.len()
    };
    let (analyzed, mut prior_open_bg) = {
        let turn_slice = &state.cached_steps[turn_start_pos..];
        let turn_start_idx = turn_slice.first().map(|s| s.step_index).unwrap_or(i64::MAX);
        let prior_steps: Vec<&TranscriptStep> = state
            .cached_steps
            .iter()
            .filter(|s| s.step_index < turn_start_idx)
            .collect();
        let (prior_open_bg, prior_daemon_task_ids) = collect_prior_async_context(&prior_steps);

        let analyzed = analyze_turn_state(
            turn_slice,
            last_stdout_step_index,
            state.catchup_activated,
            &prior_daemon_task_ids,
        );
        (analyzed, prior_open_bg)
    };
    if analyzed.all_tasks_torndown {
        prior_open_bg.clear();
    } else {
        for resolved in &analyzed.resolved_bg_tasks {
            prior_open_bg.remove(resolved);
        }
    }
    let prior_log_live = !prior_open_bg.is_empty()
        && has_recently_active_task_log(logs_dir, &prior_open_bg, ACTIVE_PRIOR_TASK_LOG_WINDOW);
    let native_swarm_live = !analyzed.all_tasks_torndown
        && has_active_native_swarm_workers(logs_dir, ACTIVE_NATIVE_SWARM_WINDOW);
    let external_async_live = prior_log_live || native_swarm_live;

    let mut verdict = analyzed.verdict;
    let mut has_open_async_work = analyzed.has_open_async_work;
    if external_async_live
        && matches!(
            verdict,
            TranscriptVerdict::NoCatchupNeeded | TranscriptVerdict::Completed { .. }
        )
    {
        verdict = TranscriptVerdict::ActiveProgress;
        has_open_async_work = true;
    } else if external_async_live {
        has_open_async_work = true;
    }

    state.has_open_async_work = has_open_async_work;
    state.prior_task_log_guard_active = prior_log_live;
    state.native_swarm_guard_active = native_swarm_live;

    if matches!(verdict, TranscriptVerdict::NoCatchupNeeded) {
        return CatchupPollResult {
            projected_updates: false,
            verdict,
        };
    }

    state.catchup_activated = true;
    state.last_error_step_created_at_ms = match &verdict {
        TranscriptVerdict::TerminalError { step_index, .. } => state
            .cached_steps
            .iter()
            .rev()
            .find(|s| s.step_index == *step_index)
            .and_then(|s| s.created_at_ms),
        _ => None,
    };
    state.record_verdict_stability(&verdict, Instant::now());
    let floor_step = last_stdout_step_index.unwrap_or(-1);
    let seed_step = state
        .projected_step_cursor
        .map_or(floor_step, |prev| prev.max(floor_step));
    state.projected_step_cursor = Some(seed_step);
    let turn_slice = &state.cached_steps[turn_start_pos..];
    let generic_steps_by_index: HashMap<i64, &TranscriptStep> = turn_slice
        .iter()
        .filter(|s| s.step_type == "GENERIC")
        .map(|s| (s.step_index, s))
        .collect();
    let non_generic_step_indices: HashSet<i64> = turn_slice
        .iter()
        .filter(|s| s.step_type != "GENERIC")
        .map(|s| s.step_index)
        .collect();
    let latest_error_step = turn_slice
        .iter()
        .filter(|s| is_error_step(s))
        .map(|s| s.step_index)
        .max();

    let mut projected = false;
    let mut saw_system_or_subagent = false;
    let live_acp_tools = collect_turn_acp_tools(thread_id, turn_started_at_ms);
    let mut used_acp_indices: HashSet<usize> = HashSet::new();
    let mut superseded_steps: Vec<(i64, String, String)> = Vec::new();

    for step in turn_slice {
        if step.step_type == "PLANNER_RESPONSE"
            && !is_failed_planner_step(step)
            && !step.tool_calls.is_empty()
        {
            for (idx, tc) in step.tool_calls.iter().enumerate() {
                let expected_step = step.step_index + 1 + idx as i64;
                let tool_id = format!("t_{run_id}_{expected_step}");
                if let Some(match_idx) =
                    find_live_acp_tool_match_idx(&live_acp_tools, &mut used_acp_indices, tc)
                {
                    superseded_steps.push((
                        expected_step,
                        tool_id,
                        live_acp_tools[match_idx].id.clone(),
                    ));
                    continue;
                }
                state
                    .pending_tool_map
                    .entry(expected_step)
                    .or_insert_with(|| (tool_id, tc.clone()));
            }
        }
    }
    let extra_superseded: Vec<(i64, String, String)> = state
        .pending_tool_map
        .iter()
        .filter_map(|(&step_idx, (tool_id, tc))| {
            find_live_acp_tool_match_idx(&live_acp_tools, &mut used_acp_indices, tc)
                .map(|match_idx| (step_idx, tool_id.clone(), live_acp_tools[match_idx].id.clone()))
        })
        .collect();
    superseded_steps.extend(extra_superseded);
    for (expected_step, fallback_id, live_call_id) in superseded_steps {
        state.pending_tool_map.remove(&expected_step);
        state
            .pending_bg_task_tools
            .retain(|_, (step_idx, _, _)| *step_idx != expected_step);
        state.completed_generic_steps.insert(expected_step);
        let was_emitted = state.emitted_running_tool_steps.remove(&expected_step);
        let first_supersede = state.superseded_tool_steps.insert(expected_step);
        if (was_emitted || first_supersede)
            && supersede_fallback_tool_item(thread_id, run_id, &fallback_id, &live_call_id)
        {
            projected = true;
        }
    }

    for step in turn_slice {
        if step.step_type == "GENERIC" && !state.completed_generic_steps.contains(&step.step_index) {
            if let Some(task_id) = extract_background_task_id(&step.content) {
                if !state.settled_task_ids.contains(&task_id) {
                    if let Some((tool_id, tc)) = state.pending_tool_map.get(&step.step_index).cloned() {
                        if !tool_call_is_daemon(&tc) {
                            state
                                .pending_bg_task_tools
                                .insert(task_id, (step.step_index, tool_id, tc));
                        }
                    }
                }
            }
        }
        if step.step_type == "SYSTEM_MESSAGE" {
            match classify_system_message(&step.content) {
                SystemMessageKind::StillRunning { .. } | SystemMessageKind::Other => {}
                SystemMessageKind::TaskFinished { sender, output } => {
                    if !state.settled_task_ids.contains(&sender) {
                        if let Some((gen_step_idx, tool_id, tc)) =
                            state.pending_bg_task_tools.remove(&sender)
                        {
                            record_tool_step(
                                thread_id,
                                run_id,
                                tool_id,
                                tc,
                                "completed",
                                (!output.is_empty()).then_some(output),
                            );
                            state.completed_generic_steps.insert(gen_step_idx);
                            projected = true;
                        }
                        state.settled_task_ids.insert(sender);
                    }
                }
                SystemMessageKind::TaskCanceled { sender, output } => {
                    if !state.settled_task_ids.contains(&sender) {
                        if let Some((gen_step_idx, tool_id, tc)) =
                            state.pending_bg_task_tools.remove(&sender)
                        {
                            record_tool_step(
                                thread_id,
                                run_id,
                                tool_id,
                                tc,
                                "stopped",
                                (!output.is_empty()).then_some(output),
                            );
                            state.completed_generic_steps.insert(gen_step_idx);
                            projected = true;
                        }
                        state.settled_task_ids.insert(sender);
                    }
                }
                SystemMessageKind::SystemTeardown => {
                    let pending: Vec<(String, (i64, String, TranscriptToolCall))> =
                        state.pending_bg_task_tools.drain().collect();
                    for (sender, (gen_step_idx, tool_id, tc)) in pending {
                        record_tool_step(thread_id, run_id, tool_id, tc, "stopped", None);
                        state.completed_generic_steps.insert(gen_step_idx);
                        state.settled_task_ids.insert(sender);
                        projected = true;
                    }
                }
            }
        }
    }

    let active_bg_steps: HashSet<i64> = state
        .pending_bg_task_tools
        .values()
        .map(|(step_idx, _, _)| *step_idx)
        .collect();

    for step in turn_slice {
        if is_error_step(step) && !state.settled_error_steps.contains(&step.step_index) {
            if settle_pre_error_running_tools(thread_id, run_id, step.step_index, &active_bg_steps) {
                projected = true;
            }
            if step.step_type == "ERROR_MESSAGE" && step.step_index > seed_step {
                let err = clean_error_text(step);
                if !err.is_empty() {
                    let display_err = format_recovery_notice_error(&err);
                    emit_notice_item(
                        thread_id,
                        run_id,
                        &format!("antigravity stream interrupted; continuing turn recovery: {display_err}"),
                    );
                    projected = true;
                }
            }
            state.settled_error_steps.insert(step.step_index);
        }
    }

    for step in turn_slice {
        match step.step_type.as_str() {
            "PLANNER_RESPONSE" => {
                if is_failed_planner_step(step) {
                    continue;
                }
                if !step.tool_calls.is_empty() {
                    for idx in 0..step.tool_calls.len() {
                        let expected_step = step.step_index + 1 + idx as i64;
                        if expected_step <= seed_step
                            || state.completed_generic_steps.contains(&expected_step)
                        {
                            continue;
                        }
                        let Some((tool_id, tc)) = state.pending_tool_map.get(&expected_step).cloned() else {
                            continue;
                        };
                        let (tool_kind, ..) = crate::acp::classify_tool_metadata(&tc.name, &tc.args);
                        let is_subagent_call = tool_kind == "subagent"
                            || crate::chat::subagents::is_invoke_subagent_tool_name(&tc.name);
                        let interrupted_tool = !is_subagent_call
                            && !active_bg_steps.contains(&expected_step)
                            && (latest_error_step.is_some_and(|e| expected_step < e)
                                || (!generic_steps_by_index.contains_key(&expected_step)
                                    && non_generic_step_indices.contains(&expected_step)));
                        if let Some(gen_step) = generic_steps_by_index.get(&expected_step) {
                            let is_bg = extract_background_task_id(&gen_step.content).is_some();
                            let (status, is_done) = if interrupted_tool && gen_step.status == "RUNNING" {
                                ("failed", true)
                            } else {
                                generic_step_status(gen_step, is_bg)
                            };
                            if !is_done && !state.emitted_running_tool_steps.insert(expected_step) {
                                continue;
                            }
                            let out = if status == "failed" && gen_step.content.trim().is_empty() {
                                Some(INTERRUPTED_TOOL_TEXT.to_string())
                            } else {
                                (!gen_step.content.trim().is_empty()).then(|| gen_step.content.clone())
                            };
                            record_tool_step(thread_id, run_id, tool_id, tc, status, out);
                            if is_done {
                                state.completed_generic_steps.insert(expected_step);
                            }
                            projected = true;
                        } else if interrupted_tool {
                            record_tool_step(
                                thread_id,
                                run_id,
                                tool_id,
                                tc,
                                "failed",
                                Some(INTERRUPTED_TOOL_TEXT.to_string()),
                            );
                            state.completed_generic_steps.insert(expected_step);
                            projected = true;
                        } else if state.emitted_running_tool_steps.insert(expected_step) {
                            record_tool_step(thread_id, run_id, tool_id, tc, "running", None);
                            projected = true;
                        }
                    }
                }
                let max_seen_step = seed_step.max(state.max_projected_step_index.unwrap_or(-1));
                if step.step_index > max_seen_step
                    && state.projected_planner_steps.insert(step.step_index)
                {
                    let cleaned_content = sanitize_chat_text(&step.content);
                    if !cleaned_content.trim().is_empty()
                        && !text_already_streamed(run_id, &cleaned_content)
                    {
                        if emit_fallback_step_deltas(
                            thread_id,
                            run_id,
                            assistant_id,
                            step.step_index,
                            &cleaned_content,
                        ) {
                            projected = true;
                        }
                    }
                    state.max_projected_step_index = Some(
                        state
                            .max_projected_step_index
                            .map_or(step.step_index, |prev| prev.max(step.step_index)),
                    );
                }
            }
            "GENERIC" => {
                if step.step_index > seed_step {
                    if step.content.contains("conversationId") && state.projected_misc_steps.insert(step.step_index) {
                        saw_system_or_subagent = true;
                    }
                    if !state.completed_generic_steps.contains(&step.step_index) {
                        let is_bg = extract_background_task_id(&step.content).is_some();
                        let (status, is_done) = generic_step_status(step, is_bg);
                        if is_done || state.emitted_running_tool_steps.insert(step.step_index) {
                            if let Some((tool_id, tc)) = state.pending_tool_map.get(&step.step_index).cloned() {
                                let out = (!step.content.trim().is_empty()).then(|| step.content.clone());
                                record_tool_step(thread_id, run_id, tool_id, tc, status, out);
                                projected = true;
                            }
                        }
                        if is_done {
                            state.completed_generic_steps.insert(step.step_index);
                        }
                    }
                }
            }
            "SYSTEM_MESSAGE" => {
                if state.projected_misc_steps.insert(step.step_index) {
                    saw_system_or_subagent = true;
                }
            }
            _ => {}
        }
    }

    if projected || saw_system_or_subagent {
        if let Some(cid) = session_id {
            reconcile_antigravity_subagents_for_thread_with_session(
                thread_id,
                Some(run_id),
                Some(cid),
            );
        }
    }

    CatchupPollResult {
        projected_updates: projected,
        verdict,
    }
}

pub fn reconcile_subagents_with_session(thread_id: &str, run_id: &str, session_id: &str) {
    reconcile_antigravity_subagents_for_thread_with_session(
        thread_id,
        Some(run_id),
        Some(session_id),
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use crate::chat::utils::now_ms;

    struct CleanupGuard {
        tid: String,
        rid: String,
        dir: PathBuf,
    }

    impl Drop for CleanupGuard {
        fn drop(&mut self) {
            if let Ok(mut live) = live_turns().lock() {
                live.runs.remove(&self.rid);
                live.by_thread.remove(&self.tid);
            }
            if let Ok(mut items) = threads().lock() {
                items.retain(|t| t.get("id").and_then(Value::as_str) != Some(self.tid.as_str()));
            }
            let _ = fs::remove_dir_all(&self.dir);
        }
    }

    fn seed_thread_and_run(tid: &str, rid: &str, asst_id: &str, initial_tool_step: i64) {
        {
            let mut items = threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "status": "running",
                "title": "Fallback Test",
                "provider": "antigravity",
                "items": [
                    { "id": "u1", "kind": "user", "text": "fix it" },
                    {
                        "id": format!("t_{rid}_{initial_tool_step}"),
                        "kind": "tool",
                        "toolKind": "fileChange",
                        "toolName": "edit_file",
                        "title": "Edit toast.ts",
                        "status": "running",
                        "streaming": true,
                        "text": ""
                    }
                ]
            }));
        }
        let mut live = live_turns().lock().unwrap();
        live.runs.insert(
            rid.to_string(),
            TurnRun {
                revision: "rev-fb".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: asst_id.to_string(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
        live.by_thread.insert(tid.to_string(), rid.to_string());
    }

    #[test]
    fn stalled_edit_transcript_settles_pre_error_tool_waits_for_async_tasks_then_completes() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-thread-{uid}");
        let rid = format!("fb-run-{uid}");
        let asst_id = format!("fb-asst-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-fb-test-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 282);

        let tpath = dir.join("transcript_full.jsonl");
        let turn_start_ms = now_ms() - 5_000;
        let phase1 = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-17T21:44:13Z", "content": "fix it" }),
            json!({ "step_index": 281, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{ "name": "edit_file", "args": { "Path": "src/lib/toast.ts" } }, { "name": "edit_file", "args": { "Path": "src/lib/toast.css" } }], "content": "" }),
            json!({ "step_index": 284, "type": "ERROR_MESSAGE", "status": "DONE", "error": "The stream was interrupted. Please continue the task you were working on.", "content": "Error: The stream was interrupted. Please continue the task you were working on." }),
            json!({ "step_index": 285, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{ "name": "edit_file", "args": { "Path": "src/lib/toast.ts", "Target": "a", "Replacement": "b" } }, { "name": "invoke_subagent", "args": { "Role": "Verifier" } }], "content": "" }),
            json!({ "step_index": 286, "type": "GENERIC", "status": "DONE", "content": "Made 1 replacement in toast.ts" }),
            json!({ "step_index": 287, "type": "GENERIC", "status": "DONE", "content": "{\"conversationId\":\"sub-verify-1\"}" }),
            json!({ "step_index": 288, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Esperando al verificador." }),
        ];
        fs::write(
            &tpath,
            phase1.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let r1 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            Some(282),
            &mut state,
            true,
        );
        assert!(r1.projected_updates, "expected catch-up updates after stall");
        assert_eq!(
            r1.verdict,
            TranscriptVerdict::ActiveProgress,
            "open invoke_subagent must keep turn active instead of prematurely settling on narration"
        );

        let items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let interrupted_item = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_282"))
            .expect("initial edit item");
        assert_eq!(interrupted_item["status"], json!("failed"));
        assert_eq!(interrupted_item["streaming"], json!(false));
        let interrupted_second_item = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_283"))
            .expect("interrupted unstarted batch sibling item");
        assert_eq!(interrupted_second_item["status"], json!("failed"));
        assert_eq!(interrupted_second_item["streaming"], json!(false));
        assert_eq!(interrupted_second_item["text"], json!(INTERRUPTED_TOOL_TEXT));
        let post_edit_item = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_286"))
            .expect("recovered edit item");
        assert_eq!(post_edit_item["status"], json!("completed"));

        let mut phase2 = phase1.to_vec();
        phase2.extend([
            json!({ "step_index": 289, "type": "SYSTEM_MESSAGE", "status": "DONE", "content": "[Message] sender=sub-verify-1 content=PASS" }),
            json!({ "step_index": 290, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "npx vitest run" } }], "content": "" }),
            json!({ "step_index": 291, "type": "GENERIC", "status": "RUNNING", "content": "Tool is running as a background task with task id: conv-1/task-291" }),
            json!({ "step_index": 292, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Corriendo suite completa." }),
        ]);
        fs::write(
            &tpath,
            phase2.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let r2 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            Some(282),
            &mut state,
            true,
        );
        assert!(r2.projected_updates);
        assert_eq!(
            r2.verdict,
            TranscriptVerdict::ActiveProgress,
            "open background task-291 must keep turn active"
        );

        let mut phase3 = phase2.clone();
        phase3.extend([
            json!({ "step_index": 293, "type": "SYSTEM_MESSAGE", "status": "DONE", "content": "[Message] sender=conv-1/task-291 content=1387 passed" }),
            json!({ "step_index": 294, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Listo: todo corregido." }),
        ]);
        fs::write(
            &tpath,
            phase3.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let r3 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            Some(282),
            &mut state,
            true,
        );
        assert!(r3.projected_updates);
        assert_eq!(r3.verdict, TranscriptVerdict::Completed { step_index: 294 });

        let final_items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let bg_cmd_item = final_items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_291"))
            .expect("background run_command item");
        assert_eq!(
            bg_cmd_item["status"],
            json!("completed"),
            "background command item must finish cleanly once its SYSTEM_MESSAGE arrives"
        );
        let asst_text = final_items
            .into_iter()
            .filter(|it| it["kind"] == "assistant")
            .filter_map(|it| it["text"].as_str().map(str::to_string))
            .collect::<Vec<_>>()
            .join("\n");
        assert!(
            asst_text.contains("Listo: todo corregido."),
            "assistant response must include final recovered text, got: {asst_text}"
        );
    }

    #[test]
    fn unrecovered_error_verdict_classifies_immediate_vs_transient_errors() {
        let immediate_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "go" }).to_string(),
                json!({ "step_index": 1, "type": "ERROR_MESSAGE", "status": "DONE", "error": "API error (attempt 5): dial tcp: lookup host", "content": "Error: API error (attempt 5): dial tcp: lookup host" }).to_string(),
            ]
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&immediate_steps, None, false),
            TranscriptVerdict::TerminalError {
                step_index: 1,
                message: "API error (attempt 5): dial tcp: lookup host".to_string(),
                immediate: true,
            }
        );

        let auth_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "go" }).to_string(),
                json!({ "step_index": 1, "type": "ERROR_MESSAGE", "status": "DONE", "error": "authentication failed: expired token", "content": "Error: authentication failed: expired token" }).to_string(),
            ]
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&auth_steps, None, false),
            TranscriptVerdict::TerminalError {
                step_index: 1,
                message: "authentication failed: expired token".to_string(),
                immediate: true,
            }
        );

        let retry_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "go" }).to_string(),
                json!({ "step_index": 1, "type": "ERROR_MESSAGE", "status": "DONE", "error": "The stream was interrupted.", "content": "Error: The stream was interrupted." }).to_string(),
            ]
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&retry_steps, None, false),
            TranscriptVerdict::TerminalError {
                step_index: 1,
                message: "The stream was interrupted.".to_string(),
                immediate: false,
            }
        );
    }

    #[test]
    fn turn_slicer_ignores_previous_turn_steps_using_baseline() {
        let steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-17T10:00:00Z", "content": "turn 1" }).to_string(),
                json!({ "step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-17T10:01:00Z", "tool_calls": [], "content": "done 1" }).to_string(),
                json!({ "step_index": 2, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-17T11:00:00Z", "content": "turn 2" }).to_string(),
                json!({ "step_index": 3, "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": "2026-11-17T11:00:05Z", "tool_calls": [], "content": "done 2" }).to_string(),
            ]
            .join("\n"),
        );
        let turn2_start_ms = crate::quota::utils::chrono_parse_rfc3339("2026-11-17T11:00:00Z").unwrap();
        let sliced = slice_active_turn_steps(&steps, Some(1), turn2_start_ms);
        assert_eq!(sliced.first().map(|s| s.step_index), Some(2));
        assert_eq!(sliced.last().map(|s| s.step_index), Some(3));
    }

    #[test]
    fn extracts_step_index_from_antigravity_step_update_frame() {
        let line = r#"{"event":"step_update","step_update":{"step_index":282,"step_type":"tool"}}"#;
        assert_eq!(extract_step_index_from_stream_line(line), Some(282));
        assert_eq!(extract_step_index_from_stream_line(r#"{"event":"init"}"#), None);
    }

    #[test]
    fn ready_to_settle_enforces_grace_windows_before_settling() {
        let mut state = TranscriptCatchupState::default();
        let t0 = Instant::now();

        let completed = TranscriptVerdict::Completed { step_index: 12 };
        state.record_verdict_stability(&completed, t0);
        assert_eq!(
            state.ready_to_settle(&completed, t0 + Duration::from_secs(2), Duration::from_secs(15)),
            None
        );
        assert_eq!(
            state.ready_to_settle(&completed, t0 + Duration::from_secs(5), Duration::from_secs(15)),
            Some((true, String::new()))
        );

        let transient_err = TranscriptVerdict::TerminalError {
            step_index: 13,
            message: "The stream was interrupted.".to_string(),
            immediate: false,
        };
        state.record_verdict_stability(&transient_err, t0);
        assert_eq!(
            state.ready_to_settle(&transient_err, t0 + Duration::from_secs(10), Duration::from_secs(20)),
            None
        );
        assert_eq!(
            state.ready_to_settle(&transient_err, t0 + Duration::from_secs(30), Duration::from_secs(30)),
            Some((false, "The stream was interrupted.".to_string()))
        );

        let immediate_err = TranscriptVerdict::TerminalError {
            step_index: 14,
            message: "API error (attempt 5)".to_string(),
            immediate: true,
        };
        state.record_verdict_stability(&immediate_err, t0);
        assert_eq!(
            state.ready_to_settle(&immediate_err, t0 + Duration::from_secs(8), Duration::from_secs(12)),
            Some((false, "API error (attempt 5)".to_string()))
        );
    }

    #[test]
    fn non_generic_step_collision_does_not_mark_interrupted_tool_completed() {
        let tid = format!("th-fb-col-{}", now_ms());
        let rid = format!("run-fb-col-{}", now_ms());
        let asst_id = format!("asst-col-{}", now_ms());
        let dir = std::env::temp_dir().join(format!("kite_fb_col_{}", now_ms()));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 11);

        let tpath = dir.join("transcript_full.jsonl");
        let rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-11-17T21:44:13Z", "content": "fix it" }),
            json!({ "step_index": 10, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{ "name": "edit_file", "args": { "Path": "a.ts" } }, { "name": "grep", "args": { "Pattern": "foo" } }], "content": "" }),
            json!({ "step_index": 12, "type": "ERROR_MESSAGE", "status": "DONE", "error": "The stream was interrupted.", "content": "Error: The stream was interrupted." }),
            json!({ "step_index": 13, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Recovered cleanly." }),
        ];
        fs::write(
            &tpath,
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let res = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            Some(10),
            &mut state,
            true,
        );
        assert_eq!(res.verdict, TranscriptVerdict::Completed { step_index: 13 });
        let items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let collided = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_12"))
            .expect("colliding batch tool item");
        assert_eq!(
            collided["status"],
            json!("failed"),
            "ERROR_MESSAGE landing on expected_step must not mark tool completed"
        );
        assert_eq!(collided["text"], json!(INTERRUPTED_TOOL_TEXT));
    }

    #[test]
    fn fallback_never_replays_earlier_steps_after_newer_step_and_dedups_sanitized_text() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-mono-{uid}");
        let rid = format!("fb-mono-r-{uid}");
        let asst_id = format!("fb-mono-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-mono-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 474);
        {
            let mut live = live_turns().lock().unwrap();
            if let Some(run) = live.runs.get_mut(&rid) {
                run.assistant_text = "Step 479 confirmed.".to_string();
            }
        }

        let tpath = dir.join("transcript_full.jsonl");
        let rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "check" }),
            json!({ "step_index": 474, "type": "GENERIC", "status": "DONE", "content": "read ok" }),
            json!({ "step_index": 475, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Old step 475 narration." }),
            json!({ "step_index": 479, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n</SYSTEM_MESSAGE>Step 479 confirmed." }),
        ];
        fs::write(
            &tpath,
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        // Simulate earlier catchup poll having initialized projected_step_cursor=474 before stdout reached 479.
        let mut state = TranscriptCatchupState {
            projected_step_cursor: Some(474),
            catchup_activated: true,
            ..Default::default()
        };
        let res = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            Some(479),
            &mut state,
            true,
        );
        assert_eq!(res.verdict, TranscriptVerdict::Completed { step_index: 479 });
        let text = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid)
            .map(|r| r.assistant_text.clone())
            .unwrap();
        assert_eq!(
            text, "Step 479 confirmed.",
            "step 475 must never replay after stdout step 479, and sanitized 479 must dedup cleanly"
        );

        // Distinct caught-up PLANNER_RESPONSE steps separate with \n\n even without intervening tool items.
        let uid2 = uuid::Uuid::new_v4().simple().to_string();
        let tid2 = format!("fb-sep-{uid2}");
        let rid2 = format!("fb-sep-r-{uid2}");
        let asst_id2 = format!("fb-sep-a-{uid2}");
        let dir2 = std::env::temp_dir().join(format!("kite-agy-sep-{uid2}"));
        fs::create_dir_all(&dir2).unwrap();
        let _guard2 = CleanupGuard {
            tid: tid2.clone(),
            rid: rid2.clone(),
            dir: dir2.clone(),
        };
        {
            let mut items = threads().lock().unwrap();
            items.push(json!({
                "id": tid2,
                "status": "running",
                "title": "Fallback Sep",
                "provider": "antigravity",
                "items": [
                    { "id": "u1", "kind": "user", "text": "go" },
                    { "id": asst_id2, "kind": "assistant", "text": "", "streaming": true }
                ]
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.insert(
                rid2.clone(),
                TurnRun {
                    revision: "rev-sep".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: asst_id2.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
            live.by_thread.insert(tid2.clone(), rid2.clone());
        }
        let rows2 = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "go" }),
            json!({ "step_index": 10, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "First step." }),
            json!({ "step_index": 11, "type": "SYSTEM_MESSAGE", "status": "DONE", "content": "[Message] sender=s1 content=done" }),
            json!({ "step_index": 12, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Second step." }),
        ];
        fs::write(
            dir2.join("transcript_full.jsonl"),
            rows2.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        let mut state2 = TranscriptCatchupState::default();
        let _ = poll_transcript_catchup_in_dir(
            &tid2,
            &rid2,
            &asst_id2,
            None,
            &dir2,
            now_ms() - 5_000,
            None,
            &mut state2,
            true,
        );
        let text2 = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid2)
            .map(|r| r.assistant_text.clone())
            .unwrap();
        assert_eq!(text2, "First step.\n\nSecond step.");
    }

    #[test]
    fn fallback_settles_bg_task_when_stdout_advanced_past_system_message_strips_envelope_and_preserves_subagents_across_parent_error() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-bgsys-{uid}");
        let rid = format!("fb-bgsys-r-{uid}");
        let asst_id = format!("fb-bgsys-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-bgsys-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };

        {
            let mut items = threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "status": "running",
                "title": "Fallback BG & Subagent",
                "provider": "antigravity",
                "items": [
                    { "id": "u1", "kind": "user", "text": "run checks" },
                    {
                        "id": format!("t_{rid}_239"),
                        "kind": "tool",
                        "toolKind": "subagent",
                        "toolName": "invoke_subagent",
                        "title": "Subagent · Frontend Writer",
                        "status": "running",
                        "streaming": true,
                        "text": "",
                        "subagentMeta": {
                            "subagentId": "sub-writer-1",
                            "role": "Frontend Writer",
                            "status": "running",
                            "stepCount": 12
                        }
                    },
                    {
                        "id": format!("t_{rid}_508"),
                        "kind": "tool",
                        "toolKind": "commandExecution",
                        "toolName": "run_command",
                        "title": "Run `npx tsc --noEmit`",
                        "status": "running",
                        "streaming": true,
                        "text": "Tool is running as a background task with task id: sess-bg/task-508\n"
                    },
                    { "id": asst_id, "kind": "assistant", "text": "Everything succeeded.", "streaming": true }
                ]
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: "rev-bgsys".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: asst_id.clone(),
                    assistant_text: "Everything succeeded.".into(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
            live.by_thread.insert(tid.clone(), rid.clone());
        }

        let rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "run checks" }),
            json!({
                "step_index": 507,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "content": "",
                "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "npx tsc --noEmit" } }]
            }),
            json!({
                "step_index": 508,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "Tool is running as a background task with task id: sess-bg/task-508\n"
            }),
            json!({
                "step_index": 510,
                "type": "ERROR_MESSAGE",
                "status": "DONE",
                "error": "The stream was interrupted. Please continue the task you were working on."
            }),
            json!({
                "step_index": 514,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-18T03:07:31Z sender=sess-bg/task-508 priority=MESSAGE_PRIORITY_HIGH content=Task id \"sess-bg/task-508\" finished with result:\nCommand exited with code 0.\n\nCommand output:\nALL GREEN\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 515,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Everything succeeded."
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        // Simulate stdout having already seen step 515 without previously activating catchup.
        let mut state = TranscriptCatchupState::default();
        let res = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            Some(515),
            &mut state,
            true,
        );
        assert_eq!(res.verdict, TranscriptVerdict::Completed { step_index: 515 });

        let items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let bg_item = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_508"))
            .expect("bg run_command item");
        assert_eq!(bg_item["status"], json!("completed"));
        assert_eq!(bg_item["streaming"], json!(false));
        let bg_text = bg_item["text"].as_str().unwrap_or("");
        assert!(
            !bg_text.contains("<SYSTEM_MESSAGE>") && !bg_text.contains("not actually sent by the user"),
            "background task output must strip <SYSTEM_MESSAGE> envelope, got: {bg_text}"
        );
        assert!(
            bg_text.contains("Command exited with code 0.") && bg_text.contains("ALL GREEN"),
            "background task output must keep clean command output, got: {bg_text}"
        );

        let sub_item = items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_239"))
            .expect("subagent item");
        assert_ne!(
            sub_item["status"],
            json!("failed"),
            "parent stream error must not mark invoke_subagent item failed with INTERRUPTED_TOOL_TEXT"
        );
        assert_ne!(sub_item["text"], json!(INTERRUPTED_TOOL_TEXT));
    }

    #[test]
    fn planner_response_interrupted_tool_loop_never_fails_pending_invoke_subagent() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-sub-skip-{uid}");
        let rid = format!("fb-sub-skip-r-{uid}");
        let asst_id = format!("fb-sub-skip-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-fb-sub-skip-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        {
            let mut items = threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "status": "running",
                "title": "Subagent Planner Loop Skip",
                "provider": "antigravity",
                "items": [{ "id": "u1", "kind": "user", "text": "delegate" }]
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: "rev-sub-skip".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: asst_id.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now_ms(),
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
            live.by_thread.insert(tid.clone(), rid.clone());
        }

        let rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "delegate" }),
            json!({
                "step_index": 10,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "content": "",
                "tool_calls": [{ "name": "invoke_subagent", "args": { "Role": "Explorer", "Prompt": "Check" } }]
            }),
            json!({
                "step_index": 12,
                "type": "ERROR_MESSAGE",
                "status": "DONE",
                "error": "The stream was interrupted. Please continue the task you were working on."
            }),
            json!({
                "step_index": 13,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Continuing after interruption."
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let _ = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            None,
            &mut state,
            true,
        );

        let items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        if let Some(sub_it) = items.iter().find(|it| it["id"] == format!("t_{rid}_11")) {
            assert_ne!(
                sub_it["status"],
                json!("failed"),
                "PLANNER_RESPONSE interrupted_tool loop must never fail invoke_subagent: {sub_it:?}"
            );
            assert_ne!(sub_it["text"], json!(INTERRUPTED_TOOL_TEXT));
        }
    }

    #[test]
    fn verify_completed_turn_on_disk_detects_clean_turn_despite_prior_error_step() {
        struct TempDirGuard(PathBuf);
        impl Drop for TempDirGuard {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        let dir = std::env::temp_dir().join(format!(
            "kite-fallback-verify-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let _cleanup = TempDirGuard(dir.clone());
        let t_base = now_ms();

        // Simulate prior-turn ERROR_MESSAGE followed by a clean turn already streamed via stdout.
        let rows = [
            json!({ "step_index": 161, "type": "USER_INPUT", "status": "DONE", "content": "old turn" }),
            json!({
                "step_index": 163,
                "type": "ERROR_MESSAGE",
                "status": "DONE",
                "error": "The stream was interrupted. Please continue the task you were working on."
            }),
            json!({ "step_index": 165, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Old recovered." }),
            json!({ "step_index": 351, "type": "USER_INPUT", "status": "DONE", "content": "Quiero que analicemos toda la parte del voice mode" }),
            json!({ "step_index": 352, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [{ "name": "read_file", "args": {} }], "content": "" }),
            json!({ "step_index": 353, "type": "GENERIC", "status": "DONE", "content": "ok" }),
            json!({ "step_index": 356, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Aquí tienes el análisis completo." }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        assert!(is_transient_stream_interruption(
            "The stream was interrupted. Please continue the task you were working on."
        ));
        assert!(!is_transient_stream_interruption(
            "API error (attempt 5): dial tcp: lookup host"
        ));
        assert_eq!(
            verify_completed_turn_on_disk_in_dir(&dir, Some(165), t_base, Some(356)),
            Some(356),
            "clean active turn after historical ERROR_MESSAGE must validate even when last_stdout_step_index == max_step"
        );

        // If a brand new unrecovered ERROR_MESSAGE terminates the active turn, must return None.
        let mut unrecovered = rows.to_vec();
        unrecovered.push(json!({
            "step_index": 357,
            "type": "ERROR_MESSAGE",
            "status": "DONE",
            "error": "The stream was interrupted. Please continue the task you were working on."
        }));
        fs::write(
            dir.join("transcript_full.jsonl"),
            unrecovered.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        assert_eq!(
            verify_completed_turn_on_disk_in_dir(&dir, Some(165), t_base, Some(356)),
            None,
            "trailing ERROR_MESSAGE inside active turn must not be promoted as completed"
        );
    }

    #[test]
    fn ready_to_settle_enforces_api_retry_grace_without_changing_stream_or_immediate_windows() {
        let mut state = TranscriptCatchupState::default();
        let t0 = Instant::now();

        let api_503 = TranscriptVerdict::TerminalError {
            step_index: 119,
            message: "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable.".to_string(),
            immediate: false,
        };
        state.record_verdict_stability(&api_503, t0);
        assert_eq!(
            state.ready_to_settle(&api_503, t0 + Duration::from_secs(30), Duration::from_secs(42)),
            None,
            "attempt 1 503 must not be killed at 30s transient grace while agy is retrying"
        );
        assert_eq!(
            state.ready_to_settle(&api_503, t0 + Duration::from_secs(119), Duration::from_secs(131)),
            None
        );
        assert_eq!(
            state.ready_to_settle(&api_503, t0 + API_RETRY_ERROR_SETTLE_GRACE, Duration::from_secs(132)),
            Some((false, "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable.".to_string()))
        );

        let api_attempt_4 = TranscriptVerdict::TerminalError {
            step_index: 120,
            message: "API error (attempt 4): request failed: Post \"https://example.invalid\": timeout".to_string(),
            immediate: false,
        };
        state.record_verdict_stability(&api_attempt_4, t0);
        assert_eq!(
            state.ready_to_settle(&api_attempt_4, t0 + Duration::from_secs(45), Duration::from_secs(60)),
            None
        );
        assert_eq!(
            state.ready_to_settle(&api_attempt_4, t0 + API_RETRY_ERROR_SETTLE_GRACE, Duration::from_secs(132)),
            Some((false, "API error (attempt 4): request failed: Post \"https://example.invalid\": timeout".to_string()))
        );

        // Existing 8s immediate quota/attempt-5 and 30s stream-interrupted behavior must hold.
        let api_quota = TranscriptVerdict::TerminalError {
            step_index: 121,
            message: "API error (attempt 1): RESOURCE_EXHAUSTED".to_string(),
            immediate: true,
        };
        state.record_verdict_stability(&api_quota, t0);
        assert_eq!(
            state.ready_to_settle(&api_quota, t0 + IMMEDIATE_ERROR_SETTLE_GRACE, Duration::from_secs(15)),
            Some((false, "API error (attempt 1): RESOURCE_EXHAUSTED".to_string()))
        );

        let stream_interrupted = TranscriptVerdict::TerminalError {
            step_index: 122,
            message: "The stream was interrupted.".to_string(),
            immediate: false,
        };
        state.record_verdict_stability(&stream_interrupted, t0);
        assert_eq!(
            state.ready_to_settle(&stream_interrupted, t0 + Duration::from_secs(10), Duration::from_secs(20)),
            None
        );
        assert_eq!(
            state.ready_to_settle(&stream_interrupted, t0 + TRANSIENT_ERROR_SETTLE_GRACE, Duration::from_secs(30)),
            Some((false, "The stream was interrupted.".to_string()))
        );
    }

    #[test]
    fn is_transient_stream_interruption_accepts_early_api_retry_errors_and_rejects_terminal_errors() {
        struct TempDirGuard(PathBuf);
        impl Drop for TempDirGuard {
            fn drop(&mut self) {
                let _ = fs::remove_dir_all(&self.0);
            }
        }
        assert!(is_transient_stream_interruption(
            "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable."
        ));
        assert!(is_transient_stream_interruption(
            "API error (attempt 4): request failed: connection reset"
        ));
        assert!(!is_transient_stream_interruption(
            "API error (attempt 5): UNAVAILABLE (code 503): The service is currently unavailable."
        ));
        assert!(!is_transient_stream_interruption(
            "API error (attempt 1): RESOURCE_EXHAUSTED"
        ));
        assert!(!is_transient_stream_interruption(
            "API error (attempt 1): authentication failed"
        ));

        let dir = std::env::temp_dir().join(format!(
            "kite-fallback-retry-verify-{}",
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        let _cleanup = TempDirGuard(dir.clone());
        let t_base = now_ms();

        let unrecovered = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "fix buttons" }),
            json!({
                "step_index": 119,
                "type": "ERROR_MESSAGE",
                "status": "DONE",
                "error": "API error (attempt 1): UNAVAILABLE (code 503): The service is currently unavailable."
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            unrecovered.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        assert_eq!(
            verify_completed_turn_on_disk_in_dir(&dir, None, t_base, Some(118)),
            None,
            "trailing unrecovered 503 must never be treated as completed"
        );

        let mut recovered = unrecovered.to_vec();
        recovered.push(json!({
            "step_index": 120,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [],
            "content": "Listo."
        }));
        fs::write(
            dir.join("transcript_full.jsonl"),
            recovered.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        assert_eq!(
            verify_completed_turn_on_disk_in_dir(&dir, None, t_base, Some(120)),
            Some(120)
        );
    }

    #[test]
    fn fallback_catchup_skips_tool_already_streamed_by_acp() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-dedup-t-{uid}");
        let rid = format!("fb-dedup-r-{uid}");
        let asst_id = format!("fb-dedup-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-fb-dedup-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };

        let turn_start_ms = now_ms();
        threads().lock().unwrap().push(json!({
            "id": tid,
            "status": "idle",
            "title": "Dedup Test",
            "provider": "antigravity",
            "items": [
                { "id": "u1", "kind": "user", "text": "check" },
                {
                    "id": "call_2415074881387755261",
                    "kind": "tool",
                    "toolKind": "commandExecution",
                    "toolName": "run_command",
                    "command": "Test-Path .codegraph; kite ctx exec -- git log -n 15 --oneline",
                    "status": "failed",
                    "createdAtUnixMs": turn_start_ms + 100
                }
            ]
        }));
        live_turns().lock().unwrap().runs.insert(
            rid.clone(),
            TurnRun {
                revision: "rev-dedup".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: asst_id.clone(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: turn_start_ms,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
        live_turns()
            .lock()
            .unwrap()
            .by_thread
            .insert(tid.clone(), rid.clone());

        let rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "check" }),
            json!({
                "step_index": 8,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{
                    "name": "run_command",
                    "args": { "CommandLine": "Test-Path .codegraph; git log -n 15 --oneline" }
                }],
                "content": ""
            }),
            json!({ "step_index": 9, "type": "GENERIC", "status": "ERROR", "content": "user denied permission" }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let _ = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            true,
        );

        let stored = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .cloned()
            .unwrap();
        let items = stored["items"].as_array().unwrap();
        let tool_ids: Vec<&str> = items
            .iter()
            .filter(|i| i.get("kind").and_then(Value::as_str) == Some("tool"))
            .filter_map(|i| i.get("id").and_then(Value::as_str))
            .collect();
        assert_eq!(tool_ids, vec!["call_2415074881387755261"]);
    }

    #[test]
    fn still_running_heartbeat_keeps_bg_task_open_and_prevents_premature_completion() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-heartbeat-{uid}");
        let rid = format!("fb-heartbeat-r-{uid}");
        let asst_id = format!("fb-heartbeat-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-heartbeat-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };

        seed_thread_and_run(&tid, &rid, &asst_id, 276);
        let tpath = dir.join("transcript_full.jsonl");
        let phase1 = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "render trailer" }),
            json!({
                "step_index": 275,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{
                    "name": "run_command",
                    "args": {
                        "CommandLine": "node video/scripts/render-video.mjs",
                        "NotificationTimeoutSeconds": 300
                    }
                }],
                "content": ""
            }),
            json!({
                "step_index": 276,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "Created At: 2026-12-02T19:07:27-03:00\nTool is running as a background task with task id: conv-hb/task-276\nTask Description: node video/scripts/render-video.mjs\n"
            }),
            json!({
                "step_index": 277,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Lancé el renderizado en segundo plano (`task-276`)."
            }),
            json!({
                "step_index": 278,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:12:39Z sender=conv-hb/task-276 priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 300s: node video/scripts/render-video.mjs\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 279,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{
                    "name": "manage_task",
                    "args": { "Action": "\"status\"", "TaskId": "\"conv-hb/task-276\"" }
                }],
                "content": ""
            }),
            json!({
                "step_index": 280,
                "type": "GENERIC",
                "status": "DONE",
                "content": "Task: conv-hb/task-276\nStatus: RUNNING\nLog output:\nRendered 1466/2520, time remaining: 3m 49s\n"
            }),
            json!({
                "step_index": 281,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "El renderizado sigue avanzando (`1466/2520` frames)."
            }),
        ];
        fs::write(
            &tpath,
            phase1.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let r1 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            Some(281),
            &mut state,
            true,
        );
        assert_eq!(
            r1.verdict,
            TranscriptVerdict::ActiveProgress,
            "300s still-running heartbeat + manage_task(RUNNING) must keep turn ActiveProgress"
        );
        assert!(state.has_open_async_work());
        assert_eq!(
            state.ready_to_settle(&r1.verdict, Instant::now() + Duration::from_secs(60), Duration::from_secs(60)),
            None
        );

        let mid_items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let bg_mid = mid_items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_276"))
            .expect("bg item after heartbeat");
        assert_eq!(bg_mid["status"], json!("running"));
        assert_eq!(bg_mid["streaming"], json!(true));

        let mut phase2 = phase1.to_vec();
        phase2.extend([
            json!({
                "step_index": 282,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:16:10Z sender=conv-hb/task-276 priority=MESSAGE_PRIORITY_HIGH content=Task id \"conv-hb/task-276\" finished with result:\nCommand exited with code 0.\n\nCommand output:\nRendered 2520/2520\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 283,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Listo: el trailer MP4 quedó renderizado."
            }),
        ]);
        fs::write(
            &tpath,
            phase2.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();

        let r2 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            Some(281),
            &mut state,
            true,
        );
        assert_eq!(r2.verdict, TranscriptVerdict::Completed { step_index: 283 });
        assert!(!state.has_open_async_work());

        let final_items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let bg_done = final_items
            .iter()
            .find(|it| it["id"] == format!("t_{rid}_276"))
            .expect("bg item after finish");
        assert_eq!(bg_done["status"], json!("completed"));
        assert_eq!(bg_done["streaming"], json!(false));
        let txt = bg_done["text"].as_str().unwrap_or("");
        assert!(txt.contains("Rendered 2520/2520"), "got: {txt}");
        assert!(!txt.contains("<SYSTEM_MESSAGE>"));
    }

    #[test]
    fn canceled_bg_task_system_teardown_daemon_exclusion_and_finished_still_running_stdout() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-edge-{uid}");
        let rid = format!("fb-edge-r-{uid}");
        let asst_id = format!("fb-edge-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-edge-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 11);

        // 1. Canceled task settles tool item to "stopped" with header stripped and allows Completed.
        let cancel_rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "run" }),
            json!({
                "step_index": 10,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "npm test" } }],
                "content": ""
            }),
            json!({
                "step_index": 11,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "Tool is running as a background task with task id: conv-edge/task-11\n"
            }),
            json!({
                "step_index": 12,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:08:55Z sender=conv-edge/task-11 priority=MESSAGE_PRIORITY_LOW content=Task id \"conv-edge/task-11\" was canceled with result:\nTool execution was canceled\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 13,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Cancelado."
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            cancel_rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        let mut st = TranscriptCatchupState::default();
        let res_cancel = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            None,
            &mut st,
            true,
        );
        assert_eq!(res_cancel.verdict, TranscriptVerdict::Completed { step_index: 13 });
        assert!(!st.has_open_async_work());
        let items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let canceled_it = items.iter().find(|it| it["id"] == format!("t_{rid}_11")).unwrap();
        assert_eq!(canceled_it["status"], json!("stopped"));
        assert_eq!(canceled_it["streaming"], json!(false));
        assert_eq!(canceled_it["text"], json!("Tool execution was canceled"));

        // 2. sender=system teardown clears open bg tasks/subagents and settles open tools to "stopped".
        let teardown_rows = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "run2" }),
            json!({
                "step_index": 20,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "cargo build" } }],
                "content": ""
            }),
            json!({
                "step_index": 21,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "Tool is running as a background task with task id: conv-edge/task-21\n"
            }),
            json!({
                "step_index": 22,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:16:09Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 23,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Reiniciando."
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            teardown_rows.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        let mut st_td = TranscriptCatchupState::default();
        let res_td = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            now_ms() - 5_000,
            None,
            &mut st_td,
            true,
        );
        assert_eq!(res_td.verdict, TranscriptVerdict::Completed { step_index: 23 });
        assert!(!st_td.has_open_async_work());
        let td_items = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t["items"].as_array().cloned())
            .unwrap();
        let td_it = td_items.iter().find(|it| it["id"] == format!("t_{rid}_21")).unwrap();
        assert_eq!(td_it["status"], json!("stopped"));
        assert_eq!(td_it["streaming"], json!(false));

        // 3. IsDaemon: true (bool and stringified "true") never blocks completion.
        let daemon_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "start dev server" }),
                json!({
                    "step_index": 1,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [
                        { "name": "run_command", "args": { "CommandLine": "npm run dev", "IsDaemon": true } },
                        { "name": "schedule", "args": { "CronExpression": "*/5 * * * *", "IsDaemon": "\"true\"" } }
                    ],
                    "content": ""
                }),
                json!({
                    "step_index": 2,
                    "type": "GENERIC",
                    "status": "RUNNING",
                    "content": "Tool is running as a background task with task id: conv-edge/task-2\n"
                }),
                json!({
                    "step_index": 3,
                    "type": "GENERIC",
                    "status": "RUNNING",
                    "content": "Tool is running as a background task with task id: conv-edge/task-3\n"
                }),
                json!({
                    "step_index": 4,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [],
                    "content": "Dev server y daemon activos."
                }),
            ]
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&daemon_steps, None, false),
            TranscriptVerdict::Completed { step_index: 4 }
        );

        // 4. Finished task whose stdout quotes "Background command is still running" still classifies as TaskFinished.
        let finished_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "run" }),
                json!({
                    "step_index": 1,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "cargo test" } }],
                    "content": ""
                }),
                json!({
                    "step_index": 2,
                    "type": "GENERIC",
                    "status": "RUNNING",
                    "content": "Tool is running as a background task with task id: conv-edge/task-99\n"
                }),
                json!({
                    "step_index": 3,
                    "type": "SYSTEM_MESSAGE",
                    "status": "DONE",
                    "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:20:00Z sender=conv-edge/task-99 priority=MESSAGE_PRIORITY_HIGH content=Task id \"conv-edge/task-99\" finished with result:\nCommand exited with code 0.\n\nCommand output:\nBackground command is still running test passed\n</SYSTEM_MESSAGE>"
                }),
                json!({
                    "step_index": 4,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [],
                    "content": "Pasaron todos."
                }),
            ]
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&finished_steps, None, false),
            TranscriptVerdict::Completed { step_index: 4 }
        );
    }

    #[test]
    fn cross_turn_manage_task_running_and_live_prior_task_log_prevent_premature_settle() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-xturn-{uid}");
        let rid = format!("fb-xturn-r-{uid}");
        let asst_id = format!("fb-xturn-a-{uid}");
        let brain_dir = std::env::temp_dir().join(format!("kite-agy-xturn-{uid}"));
        let logs_dir = brain_dir.join(".system_generated").join("logs");
        let tasks_dir = brain_dir.join(".system_generated").join("tasks");
        fs::create_dir_all(&logs_dir).unwrap();
        fs::create_dir_all(&tasks_dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: brain_dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 10);

        let base_rows = vec![
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-12-02T19:00:00Z", "content": "render" }),
            json!({
                "step_index": 1,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "run_command", "args": { "CommandLine": "node render.mjs" } }],
                "content": ""
            }),
            json!({
                "step_index": 2,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "Tool is running as a background task with task id: conv-xt/task-276\n"
            }),
            json!({
                "step_index": 3,
                "type": "USER_INPUT",
                "status": "DONE",
                "created_at": "2026-12-02T19:16:00Z",
                "content": "cuanto le falta?"
            }),
        ];

        // Subcase A: Turn 2 checks manage_task(status) -> Status: RUNNING -> narrates status.
        let mut sub_a = base_rows.clone();
        sub_a.extend([
            json!({
                "step_index": 4,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "manage_task", "args": { "Action": "\"status\"", "TaskId": "\"conv-xt/task-276\"" } }],
                "content": ""
            }),
            json!({
                "step_index": 5,
                "type": "GENERIC",
                "status": "DONE",
                "content": "Task: conv-xt/task-276\nStatus: RUNNING\nLast progress: 1s ago\n"
            }),
            json!({
                "step_index": 6,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Faltan 3 minutos."
            }),
        ]);
        fs::write(
            logs_dir.join("transcript_full.jsonl"),
            sub_a.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        let mut st_a = TranscriptCatchupState {
            baseline_step_index: Some(2),
            baseline_initialized: true,
            ..Default::default()
        };
        let res_a = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &logs_dir,
            now_ms() - 5_000,
            Some(6),
            &mut st_a,
            true,
        );
        assert_eq!(res_a.verdict, TranscriptVerdict::ActiveProgress);
        assert!(st_a.has_open_async_work());

        // Subcase B: Turn 2 has NO manage_task, only a reply, while ../tasks/task-276.log is active on disk.
        let mut sub_b = base_rows.clone();
        sub_b.push(json!({
            "step_index": 4,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [],
            "content": "Sigo esperando que termine."
        }));
        fs::write(
            logs_dir.join("transcript_full.jsonl"),
            sub_b.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        fs::write(tasks_dir.join("task-276.log"), "Rendered 1900/2520\n").unwrap();
        let mut st_b = TranscriptCatchupState {
            baseline_step_index: Some(2),
            baseline_initialized: true,
            ..Default::default()
        };
        let res_b = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &logs_dir,
            now_ms() - 5_000,
            Some(4),
            &mut st_b,
            true,
        );
        assert_eq!(
            res_b.verdict,
            TranscriptVerdict::ActiveProgress,
            "recently updated prior-turn task-276.log must keep Turn 2 ActiveProgress"
        );
        assert!(st_b.has_open_async_work());

        // Subcase C: SystemTeardown between Turn 1 and Turn 2 (or manage_task kill / DONE) allows Completed.
        let _ = fs::remove_file(tasks_dir.join("task-276.log"));
        let mut sub_c = sub_a.clone();
        sub_c.extend([
            json!({
                "step_index": 7,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "manage_task", "args": { "Action": "\"status\"", "TaskId": "\"conv-xt/task-276\"" } }],
                "content": ""
            }),
            json!({
                "step_index": 8,
                "type": "GENERIC",
                "status": "DONE",
                "content": "Task: conv-xt/task-276\nStatus: DONE\n"
            }),
            json!({
                "step_index": 9,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Terminó."
            }),
        ]);
        fs::write(
            logs_dir.join("transcript_full.jsonl"),
            sub_c.iter().map(|v| v.to_string()).collect::<Vec<_>>().join("\n") + "\n",
        )
        .unwrap();
        let mut st_c = TranscriptCatchupState {
            baseline_step_index: Some(2),
            baseline_initialized: true,
            ..Default::default()
        };
        let res_c = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &logs_dir,
            now_ms() - 5_000,
            Some(9),
            &mut st_c,
            true,
        );
        assert_eq!(res_c.verdict, TranscriptVerdict::Completed { step_index: 9 });
        assert!(!st_c.has_open_async_work());
    }

    #[test]
    fn send_message_revives_open_subagent_and_manage_subagents_kill_clears_it() {
        let sub_cid = "sub-revive-1234abcd";
        let revived_steps = parse_transcript_steps(
            &[
                json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "check" }),
                json!({
                    "step_index": 1,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [{ "name": "invoke_subagent", "args": { "Role": "Verifier" } }],
                    "content": ""
                }),
                json!({
                    "step_index": 2,
                    "type": "GENERIC",
                    "status": "DONE",
                    "content": json!({ "conversationId": sub_cid }).to_string()
                }),
                json!({
                    "step_index": 3,
                    "type": "SYSTEM_MESSAGE",
                    "status": "DONE",
                    "content": format!("[Message] sender={sub_cid} content=First pass ok")
                }),
                json!({
                    "step_index": 4,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [{ "name": "send_message", "args": { "Recipient": sub_cid, "Message": "Re-verify" } }],
                    "content": ""
                }),
                json!({
                    "step_index": 5,
                    "type": "GENERIC",
                    "status": "DONE",
                    "content": "Message sent."
                }),
                json!({
                    "step_index": 6,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [],
                    "content": "Esperando la re-verificación del subagente."
                }),
            ]
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        );
        assert_eq!(
            analyze_turn_verdict(&revived_steps, None, false),
            TranscriptVerdict::ActiveProgress,
            "send_message to existing subagent must keep turn ActiveProgress"
        );

        let mut killed_steps = revived_steps.clone();
        killed_steps.extend(parse_transcript_steps(
            &[
                json!({
                    "step_index": 7,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [{ "name": "manage_subagents", "args": { "Action": "\"kill\"", "ConversationIds": format!("[\"{sub_cid}\"]") } }],
                    "content": ""
                }),
                json!({
                    "step_index": 8,
                    "type": "GENERIC",
                    "status": "DONE",
                    "content": "Killed subagents."
                }),
                json!({
                    "step_index": 9,
                    "type": "PLANNER_RESPONSE",
                    "status": "DONE",
                    "tool_calls": [],
                    "content": "Subagente cerrado."
                }),
            ]
            .iter()
            .map(|v| v.to_string())
            .collect::<Vec<_>>()
            .join("\n"),
        ));
        assert_eq!(
            analyze_turn_verdict(&killed_steps, None, false),
            TranscriptVerdict::Completed { step_index: 9 }
        );
    }

    #[test]
    fn native_swarm_running_workers_prevent_fallback_force_settle_until_parked_or_killed() {
        let unique = uuid::Uuid::new_v4().simple().to_string();
        let brain_root = std::env::temp_dir().join(format!("kite-native-swarm-fb-{unique}"));
        let coord_cid = format!("coord-{unique}");
        let worker_cid = format!("worker-{unique}");
        let coord_sys_gen = brain_root.join(&coord_cid).join(".system_generated");
        let coord_logs = coord_sys_gen.join("logs");
        let coord_swarm = coord_sys_gen.join("swarm");
        let worker_logs = brain_root.join(&worker_cid).join(".system_generated").join("logs");
        fs::create_dir_all(&coord_logs).unwrap();
        fs::create_dir_all(&coord_swarm).unwrap();
        fs::create_dir_all(&worker_logs).unwrap();

        let tid = format!("tid-native-swarm-{unique}");
        let run_id = format!("run-native-swarm-{unique}");
        let assistant_id = format!("a-native-swarm-{unique}");
        let _cleanup = CleanupGuard {
            tid: tid.clone(),
            rid: run_id.clone(),
            dir: brain_root.clone(),
        };
        {
            let mut list = threads().lock().unwrap();
            let mut thread = crate::chat::threads::blank_thread(
                &tid,
                None,
                "Native Swarm Audit",
                "antigravity",
                None,
            );
            thread["items"] = json!([crate::chat::threads::chat_item(
                &assistant_id,
                "assistant",
                "",
                true
            )]);
            list.push(thread);
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), run_id.clone());
            live.runs.insert(
                run_id.clone(),
                TurnRun {
                    revision: "rev-1".to_string(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: assistant_id.clone(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: 1_000,
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        // Coordinator spawned native swarm worker and ended its turn waiting for @coordinator board wakeup.
        let coord_transcript = [
            json!({
                "step_index": 0,
                "type": "USER_INPUT",
                "status": "DONE",
                "created_at": "2026-12-05T19:20:00Z",
                "content": "/swarm audit"
            }),
            json!({
                "step_index": 1,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "name": "swarm", "args": { "action": "\"add\"", "name": "\"ag-protocol\"" } }],
                "content": ""
            }),
            json!({
                "step_index": 2,
                "type": "GENERIC",
                "status": "DONE",
                "content": "{\"status\":\"added\",\"name\":\"ag-protocol\"}"
            }),
            json!({
                "step_index": 3,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Launched the native swarm; waiting for worker reports."
            }),
        ]
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n");
        fs::write(coord_logs.join("transcript.jsonl"), &coord_transcript).unwrap();

        let members_running = json!({
            "title": "Native Audit",
            "members": {
                "coordinator": {
                    "conversation_id": &coord_cid,
                    "role": "coordinator",
                    "phase": "RUNNING",
                    "wake_mode": "mentions",
                    "killed": false
                },
                "ag-protocol": {
                    "conversation_id": &worker_cid,
                    "role": "worker",
                    "desired_state": "RUNNING",
                    "phase": "RUNNING",
                    "wake_mode": "working",
                    "killed": false
                }
            }
        });
        fs::write(
            coord_swarm.join("members.json"),
            serde_json::to_string_pretty(&members_running).unwrap(),
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let res1 = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            false,
        );
        assert_eq!(
            res1.verdict,
            TranscriptVerdict::ActiveProgress,
            "active native swarm worker must prevent fallback from marking coordinator turn Completed"
        );
        assert!(state.has_open_async_work());
        assert!(state.native_swarm_guard_active);
        assert!(
            verify_completed_turn_on_disk_in_dir(&coord_logs, None, 0, Some(2)).is_none(),
            "spurious-interruption disk verifier must also treat active native swarm as incomplete"
        );
        assert!(
            state
                .ready_to_settle(&res1.verdict, Instant::now() + Duration::from_secs(60), Duration::from_secs(60))
                .is_none(),
            "ready_to_settle must NEVER trigger manager.stop while native swarm worker is running"
        );

        // Even if wake_mode flips to "mentions", an actively running worker transcript still keeps guard alive.
        let members_mentions = json!({
            "title": "Native Audit",
            "members": {
                "coordinator": {
                    "conversation_id": &coord_cid,
                    "role": "coordinator",
                    "phase": "RUNNING",
                    "wake_mode": "mentions",
                    "killed": false
                },
                "ag-protocol": {
                    "conversation_id": &worker_cid,
                    "role": "worker",
                    "desired_state": "RUNNING",
                    "phase": "RUNNING",
                    "wake_mode": "mentions",
                    "killed": false
                }
            }
        });
        fs::write(
            coord_swarm.join("members.json"),
            serde_json::to_string_pretty(&members_mentions).unwrap(),
        )
        .unwrap();
        fs::write(
            worker_logs.join("transcript.jsonl"),
            json!({
                "step_index": 4,
                "type": "GENERIC",
                "status": "RUNNING",
                "content": "reading files..."
            })
            .to_string(),
        )
        .unwrap();
        let res_woken = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            false,
        );
        assert_eq!(res_woken.verdict, TranscriptVerdict::ActiveProgress);
        assert!(state.native_swarm_guard_active);

        // A cancelled/errored worker transcript while parked must NOT keep the guard alive.
        fs::write(
            worker_logs.join("transcript.jsonl"),
            json!({
                "step_index": 5,
                "type": "GENERIC",
                "status": "CANCELLED",
                "content": "user force cancellation"
            })
            .to_string(),
        )
        .unwrap();
        let res_cancelled = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            false,
        );
        assert_eq!(res_cancelled.verdict, TranscriptVerdict::Completed { step_index: 3 });
        assert!(!state.native_swarm_guard_active);

        // Once the worker settles its transcript AND is parked (wake_mode=mentions), fallback may settle cleanly.
        fs::write(
            worker_logs.join("transcript.jsonl"),
            json!({
                "step_index": 5,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Posted report to board."
            })
            .to_string(),
        )
        .unwrap();
        let res_done = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            false,
        );
        assert_eq!(res_done.verdict, TranscriptVerdict::Completed { step_index: 3 });
        assert!(!state.native_swarm_guard_active);
        assert!(!state.has_open_async_work());
        assert_eq!(
            verify_completed_turn_on_disk_in_dir(&coord_logs, None, 0, Some(2)),
            Some(3)
        );

        // If a parked swarm wakes a worker back up during the settle grace window, the cache must NOT serve stale Completed.
        fs::write(
            coord_swarm.join("members.json"),
            serde_json::to_string_pretty(&members_running).unwrap(),
        )
        .unwrap();
        let res_rewoken = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            false,
        );
        assert_eq!(res_rewoken.verdict, TranscriptVerdict::ActiveProgress);
        assert!(state.native_swarm_guard_active);

        // SystemTeardown in coordinator transcript must also clear the guard even if members.json is stale.
        let torn_down_transcript = format!(
            "{coord_transcript}\n{}\n{}",
            json!({
                "step_index": 4,
                "type": "SYSTEM_MESSAGE",
                "status": "DONE",
                "content": "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-05T19:30:00Z sender=system priority=MESSAGE_PRIORITY_LOW content=[Notice] All your subagents and background tasks have been stopped due to server restart.\n</SYSTEM_MESSAGE>"
            }),
            json!({
                "step_index": 5,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Swarm stopped after restart."
            })
        );
        fs::write(coord_logs.join("transcript.jsonl"), torn_down_transcript).unwrap();
        let res_teardown = poll_transcript_catchup_in_dir(
            &tid,
            &run_id,
            &assistant_id,
            Some(&coord_cid),
            &coord_logs,
            0,
            Some(2),
            &mut state,
            true,
        );
        assert_eq!(res_teardown.verdict, TranscriptVerdict::Completed { step_index: 5 });
        assert!(!state.native_swarm_guard_active);
    }

    #[test]
    fn incremental_poll_seeks_from_read_offset_without_rereading_earlier_bytes() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-inc-seek-{uid}");
        let rid = format!("fb-inc-seek-r-{uid}");
        let asst_id = format!("fb-inc-seek-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-inc-seek-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 1);

        let tpath = dir.join("transcript_full.jsonl");
        let turn_start_ms = now_ms() - 5_000;
        let initial = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-12-05T10:00:00Z", "content": "check" }),
            json!({ "step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "First step" }),
        ]
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n")
            + "\n";
        fs::write(&tpath, &initial).unwrap();

        let mut state = TranscriptCatchupState::default();
        let r1 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert_eq!(r1.verdict, TranscriptVerdict::Completed { step_index: 1 });
        let initial_len = initial.len() as u64;
        assert_eq!(state.read_offset, initial_len);
        assert_eq!(state.cached_steps.len(), 2);

        // Overwrite bytes 0..initial_len with spaces of identical byte length while appending step 2.
        // If poll 2 re-read from offset 0, cached steps 0 and 1 would disappear.
        let appended = format!(
            "{}\n",
            json!({ "step_index": 2, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Appended step" })
        );
        let mut combined = " ".repeat(initial.len() - 1);
        combined.push('\n');
        combined.push_str(&appended);
        fs::write(&tpath, &combined).unwrap();

        let r2 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert!(r2.projected_updates);
        assert_eq!(r2.verdict, TranscriptVerdict::Completed { step_index: 2 });
        assert_eq!(state.read_offset, combined.len() as u64);
        assert_eq!(
            state.cached_steps.iter().map(|s| s.step_index).collect::<Vec<_>>(),
            vec![0, 1, 2]
        );
        let asst_text = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid)
            .map(|r| r.assistant_text.clone())
            .unwrap();
        assert!(asst_text.contains("Appended step"), "got: {asst_text}");
    }

    #[test]
    fn incremental_poll_waits_for_split_trailing_jsonl_line_and_handles_crlf() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-inc-split-{uid}");
        let rid = format!("fb-inc-split-r-{uid}");
        let asst_id = format!("fb-inc-split-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-inc-split-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 1);

        let tpath = dir.join("transcript_full.jsonl");
        let turn_start_ms = now_ms() - 5_000;
        let full_step1 = json!({
            "step_index": 1,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [],
            "content": "Split line ok 🚀"
        })
        .to_string();
        let split_at = full_step1.len() / 2;
        let part1 = format!(
            "{}\r\n{}",
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "created_at": "2026-12-05T10:00:00Z", "content": "check" }),
            &full_step1[..split_at]
        );
        fs::write(&tpath, &part1).unwrap();

        let mut state = TranscriptCatchupState::default();
        let r1 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert_eq!(r1.verdict, TranscriptVerdict::NoCatchupNeeded);
        assert!(!r1.projected_updates);
        assert_eq!(state.cached_steps.len(), 1);
        assert_eq!(state.read_offset, part1.len() as u64);
        assert_eq!(state.partial_line_tail, &full_step1[..split_at]);

        let part2 = format!("{part1}{}\r\n", &full_step1[split_at..]);
        fs::write(&tpath, &part2).unwrap();

        let r2 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert!(r2.projected_updates);
        assert_eq!(r2.verdict, TranscriptVerdict::Completed { step_index: 1 });
        assert!(state.partial_line_tail.is_empty());
        assert_eq!(state.read_offset, part2.len() as u64);
        assert_eq!(
            state.cached_steps.iter().map(|s| s.step_index).collect::<Vec<_>>(),
            vec![0, 1]
        );
        let asst_text = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid)
            .map(|r| r.assistant_text.clone())
            .unwrap();
        assert_eq!(asst_text, "Split line ok 🚀");
    }

    #[test]
    fn incremental_poll_resets_cache_and_rereads_on_file_truncation() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-inc-trunc-{uid}");
        let rid = format!("fb-inc-trunc-r-{uid}");
        let asst_id = format!("fb-inc-trunc-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-inc-trunc-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 1);

        let tpath = dir.join("transcript_full.jsonl");
        let turn_start_ms = now_ms() - 5_000;
        let padded = "x".repeat(400);
        let initial = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "first" }),
            json!({ "step_index": 1, "type": "GENERIC", "status": "DONE", "content": padded }),
            json!({ "step_index": 2, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Initial done" }),
        ]
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n")
            + "\n";
        fs::write(&tpath, &initial).unwrap();

        let mut state = TranscriptCatchupState::default();
        let r1 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert_eq!(r1.verdict, TranscriptVerdict::Completed { step_index: 2 });
        assert_eq!(state.read_offset, initial.len() as u64);
        assert_eq!(state.cached_steps.len(), 3);

        let truncated = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "reset" }),
            json!({ "step_index": 10, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Fresh truncated" }),
        ]
        .iter()
        .map(|v| v.to_string())
        .collect::<Vec<_>>()
        .join("\n")
            + "\n";
        assert!((truncated.len() as u64) < state.read_offset);
        fs::write(&tpath, &truncated).unwrap();

        let r2 = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            false,
        );
        assert!(r2.projected_updates);
        assert_eq!(r2.verdict, TranscriptVerdict::Completed { step_index: 10 });
        assert_eq!(state.read_offset, truncated.len() as u64);
        assert!(state.partial_line_tail.is_empty());
        assert_eq!(
            state.cached_steps.iter().map(|s| s.step_index).collect::<Vec<_>>(),
            vec![0, 10]
        );
    }

    #[ignore]
    #[test]
    fn bench_ab_incremental_seek_and_single_pass_parse() {
        use crate::chat::persistent::antigravity_acp::parse_agy_acp_value;
        use std::hint::black_box;
        use std::io::Write;
        use std::time::Instant;

        fn median_f64(mut vals: Vec<f64>) -> (f64, f64, f64) {
            vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mid = vals.len() / 2;
            let med = if vals.len() % 2 == 0 {
                (vals[mid - 1] + vals[mid]) / 2.0
            } else {
                vals[mid]
            };
            (med, vals[0], vals[vals.len() - 1])
        }

        // Part 1: Incremental catchup on a ~2 MB synthetic transcript across 8 poll ticks.
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("bench-fb-inc-{uid}");
        let rid = format!("bench-fb-inc-r-{uid}");
        let asst_id = format!("bench-fb-inc-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-bench-inc-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        seed_thread_and_run(&tid, &rid, &asst_id, 1);

        let tpath = dir.join("transcript_full.jsonl");
        let turn_start_ms = now_ms() - 5_000;
        let payload = "y".repeat(1_200);
        let mut base = String::with_capacity(2_100_000);
        base.push_str(&json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "bench" }).to_string());
        base.push('\n');
        for idx in 1..1_600 {
            base.push_str(
                &json!({ "step_index": idx, "type": "GENERIC", "status": "DONE", "content": payload })
                    .to_string(),
            );
            base.push('\n');
        }
        let ticks: Vec<String> = (1_600..1_608)
            .map(|idx| {
                let status = if idx == 1_607 { "DONE" } else { "RUNNING" };
                format!(
                    "{}\n",
                    json!({
                        "step_index": idx,
                        "type": "PLANNER_RESPONSE",
                        "status": status,
                        "tool_calls": [],
                        "content": format!("delta-{idx}")
                    })
                )
            })
            .collect();

        let run_catchup_arm = |incremental: bool| -> (f64, usize) {
            fs::write(&tpath, &base).unwrap();
            let mut state = TranscriptCatchupState::default();
            let mut errors = 0usize;
            if incremental {
                let _ = poll_transcript_catchup_in_dir(
                    &tid,
                    &rid,
                    &asst_id,
                    None,
                    &dir,
                    turn_start_ms,
                    None,
                    &mut state,
                    false,
                );
            } else {
                let initial_raw = fs::read_to_string(&tpath).unwrap();
                let cnt = initial_raw
                    .lines()
                    .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                    .count();
                black_box(cnt);
            }

            let t0 = Instant::now();
            for (i, line) in ticks.iter().enumerate() {
                let mut f = fs::OpenOptions::new().append(true).open(&tpath).unwrap();
                f.write_all(line.as_bytes()).unwrap();
                drop(f);
                if incremental {
                    let r = poll_transcript_catchup_in_dir(
                        &tid,
                        &rid,
                        &asst_id,
                        None,
                        &dir,
                        turn_start_ms,
                        None,
                        &mut state,
                        false,
                    );
                    if i + 1 == ticks.len()
                        && r.verdict != (TranscriptVerdict::Completed { step_index: 1_607 })
                    {
                        errors += 1;
                    }
                    black_box(r.verdict);
                } else {
                    let raw = fs::read_to_string(&tpath).unwrap();
                    let parsed: Vec<Value> = raw
                        .lines()
                        .filter_map(|l| serde_json::from_str::<Value>(l).ok())
                        .collect();
                    if parsed.is_empty() {
                        errors += 1;
                    }
                    black_box(parsed.len());
                }
            }
            (t0.elapsed().as_secs_f64() * 1000.0, errors)
        };

        let _ = run_catchup_arm(false);
        let _ = run_catchup_arm(true);
        let mut inc_a = Vec::new();
        let mut inc_b = Vec::new();
        let mut inc_err = 0usize;
        for trial in 0..6 {
            if trial % 2 == 0 {
                let (ma, ea) = run_catchup_arm(false);
                let (mb, eb) = run_catchup_arm(true);
                inc_a.push(ma);
                inc_b.push(mb);
                inc_err += ea + eb;
            } else {
                let (mb, eb) = run_catchup_arm(true);
                let (ma, ea) = run_catchup_arm(false);
                inc_a.push(ma);
                inc_b.push(mb);
                inc_err += ea + eb;
            }
        }
        let (ia_med, ia_min, ia_max) = median_f64(inc_a);
        let (ib_med, ib_min, ib_max) = median_f64(inc_b);

        // Part 2: Single-pass parse_agy_acp_value vs 3x re-parse on 2,000 ACP frames.
        let frames: Vec<String> = (0..2_000)
            .map(|idx| {
                json!({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": "acp-bench-1",
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": { "type": "text", "text": format!("chunk-{idx} payload") }
                        }
                    }
                })
                .to_string()
            })
            .collect();

        let run_parse_arm = |single_pass: bool| -> (f64, usize) {
            let t0 = Instant::now();
            let mut errors = 0usize;
            for line in &frames {
                if single_pass {
                    let val: Value = serde_json::from_str(line).unwrap();
                    let parsed = parse_agy_acp_value(&val, line, Some(7));
                    if parsed.events.is_empty() {
                        errors += 1;
                    }
                    black_box(parsed.events);
                } else {
                    let v1: Value = serde_json::from_str(line).unwrap();
                    let v2: Value = serde_json::from_str(line).unwrap();
                    let v3: Value = serde_json::from_str(line).unwrap();
                    let parsed = parse_agy_acp_value(&v3, line, Some(7));
                    if v1.get("method").is_none() || v2.get("params").is_none() || parsed.events.is_empty() {
                        errors += 1;
                    }
                    black_box((v1, v2, parsed.events));
                }
            }
            (t0.elapsed().as_secs_f64() * 1000.0, errors)
        };

        let _ = run_parse_arm(false);
        let _ = run_parse_arm(true);
        let mut p_a = Vec::new();
        let mut p_b = Vec::new();
        let mut p_err = 0usize;
        for trial in 0..6 {
            if trial % 2 == 0 {
                let (ma, ea) = run_parse_arm(false);
                let (mb, eb) = run_parse_arm(true);
                p_a.push(ma);
                p_b.push(mb);
                p_err += ea + eb;
            } else {
                let (mb, eb) = run_parse_arm(true);
                let (ma, ea) = run_parse_arm(false);
                p_a.push(ma);
                p_b.push(mb);
                p_err += ea + eb;
            }
        }
        let (pa_med, pa_min, pa_max) = median_f64(p_a);
        let (pb_med, pb_min, pb_max) = median_f64(p_b);

        println!(
            "BENCH_CATCHUP_2MB_8_TICKS: trials=6 file_bytes={} A_full_reread_median_ms={ia_med:.2} A_range_ms={ia_min:.2}..{ia_max:.2} B_seek_median_ms={ib_med:.2} B_range_ms={ib_min:.2}..{ib_max:.2} speedup={:.2}x errors={inc_err}",
            base.len(),
            ia_med / ib_med.max(0.001)
        );
        println!(
            "BENCH_ACP_FRAME_PARSE_2K: trials=6 A_3x_reparse_median_ms={pa_med:.2} A_range_ms={pa_min:.2}..{pa_max:.2} B_single_pass_median_ms={pb_med:.2} B_range_ms={pb_min:.2}..{pb_max:.2} speedup={:.2}x errors={p_err}",
            pa_med / pb_med.max(0.001)
        );
        assert_eq!(inc_err, 0);
        assert_eq!(p_err, 0);
        assert!(ib_med < ia_med);
        assert!(pb_med < pa_med);
    }

    #[test]
    fn malformed_function_call_with_retries_remaining_gets_extended_grace_and_ignores_embedded_keywords() {
        let malformed_err = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"authentication failed, unauthorized, resource_exhausted, fetch_quota, attempt 5\"}}\nPlease use a properly formatted function call\nRetries remaining: 3";
        let steps = vec![
            TranscriptStep {
                step_index: 0,
                step_type: "USER_INPUT".to_string(),
                status: "DONE".to_string(),
                created_at_ms: Some(1_000),
                error: None,
                content: "run audit".to_string(),
                tool_calls: Vec::new(),
            },
            TranscriptStep {
                step_index: 52,
                step_type: "ERROR_MESSAGE".to_string(),
                status: "DONE".to_string(),
                created_at_ms: Some(2_000),
                error: Some(malformed_err.to_string()),
                content: format!("Error: {malformed_err}"),
                tool_calls: Vec::new(),
            },
        ];

        let verdict = analyze_turn_verdict(&steps, Some(50), false);
        match &verdict {
            TranscriptVerdict::TerminalError {
                step_index,
                immediate,
                ..
            } => {
                assert_eq!(*step_index, 52);
                assert!(
                    !*immediate,
                    "malformed tool-call payload mentioning authentication/resource_exhausted/attempt 5 must never be treated as an immediate terminal error"
                );
            }
            other => panic!("expected TerminalError verdict for trailing ERROR_MESSAGE, got {other:?}"),
        }

        assert!(
            is_transient_stream_interruption(malformed_err),
            "malformed function call with Retries remaining: 3 must be treated as an in-flight retryable interruption"
        );

        let mut state = TranscriptCatchupState::default();
        let t0 = Instant::now();
        state.record_verdict_stability(&verdict, t0);
        assert_eq!(
            state.ready_to_settle(&verdict, t0 + Duration::from_secs(30), Duration::from_secs(42)),
            None,
            "malformed function call with Retries remaining: 3 must NOT be killed at 30s"
        );
        assert_eq!(
            state.ready_to_settle(&verdict, t0 + Duration::from_secs(119), Duration::from_secs(131)),
            None,
            "malformed function call with Retries remaining: 3 must remain alive through 119s"
        );
        assert!(
            state
                .ready_to_settle(&verdict, t0 + API_RETRY_ERROR_SETTLE_GRACE, Duration::from_secs(132))
                .is_some(),
            "malformed function call must still settle if truly hung past API_RETRY_ERROR_SETTLE_GRACE"
        );

        let exhausted_err = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"authentication failed\"}}\nPlease use a properly formatted function call\nRetries remaining: 0";
        let exhausted_verdict = TranscriptVerdict::TerminalError {
            step_index: 53,
            message: exhausted_err.to_string(),
            immediate: is_immediate_terminal_error(exhausted_err),
        };
        assert!(
            !is_immediate_terminal_error(exhausted_err),
            "embedded payload keywords must still not flip immediate=true"
        );
        state.record_verdict_stability(&exhausted_verdict, t0);
        assert!(
            state
                .ready_to_settle(&exhausted_verdict, t0 + TRANSIENT_ERROR_SETTLE_GRACE, Duration::from_secs(35))
                .is_some(),
            "Retries remaining: 0 must not wait 120s"
        );
    }

    #[test]
    fn live_stdout_activity_after_error_resets_verdict_timer_and_extends_grace() {
        let err_created_ms = 1_796_602_923_000i64;
        let err_verdict = TranscriptVerdict::TerminalError {
            step_index: 52,
            message: "The stream was interrupted.".to_string(),
            immediate: false,
        };
        let mut state = TranscriptCatchupState {
            last_error_step_created_at_ms: Some(err_created_ms),
            ..Default::default()
        };
        let t0 = Instant::now();
        state.record_verdict_stability(&err_verdict, t0);

        // Live ACP stdout thinking arrives 9s AFTER step 52 -> resets last_verdict_key!
        state.note_live_stdout_activity(err_created_ms + 9_000);
        assert_eq!(
            state.ready_to_settle(&err_verdict, t0 + Duration::from_secs(35), Duration::from_secs(12)),
            None,
            "live stdout must clear stale verdict stability key so reconnect silence cannot instant-kill"
        );

        // Even after re-recording stability on step 52, superseded_by_live_stdout extends grace to 120s
        // AND requires full 120s of stdout silence.
        let t1 = t0 + Duration::from_secs(21);
        state.record_verdict_stability(&err_verdict, t1);
        assert_eq!(
            state.ready_to_settle(&err_verdict, t1 + Duration::from_secs(30), Duration::from_secs(42)),
            None,
            "error already superseded by live stdout must not settle at 30s"
        );
        assert_eq!(
            state.ready_to_settle(&err_verdict, t1 + API_RETRY_ERROR_SETTLE_GRACE, Duration::from_secs(30)),
            None,
            "error superseded by live stdout must also require stdout_silent_for >= grace"
        );
        assert!(
            state
                .ready_to_settle(
                    &err_verdict,
                    t1 + API_RETRY_ERROR_SETTLE_GRACE,
                    API_RETRY_ERROR_SETTLE_GRACE,
                )
                .is_some(),
            "superseded error must still settle cleanly once truly silent for full retry grace"
        );

        // Recovery notice formatting strips raw malformed tool payload while preserving retry suffix.
        let raw_malformed = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"secret fetch_quota payload\"}}\nPlease use a properly formatted function call\nRetries remaining: 3";
        let notice = format_recovery_notice_error(raw_malformed);
        assert!(notice.contains("call:default_api:call_mcp_tool"), "{notice}");
        assert!(notice.contains("Retries remaining: 3"), "{notice}");
        assert!(!notice.contains("fetch_quota"), "{notice}");
    }

    #[test]
    fn fallback_skips_mcp_and_subagent_acp_calls_and_supersedes_earlier_twins() {
        let uid = uuid::Uuid::new_v4().simple().to_string();
        let tid = format!("fb-mcp-twin-t-{uid}");
        let rid = format!("fb-mcp-twin-r-{uid}");
        let asst_id = format!("fb-mcp-twin-a-{uid}");
        let dir = std::env::temp_dir().join(format!("kite-agy-fb-mcp-twin-{uid}"));
        fs::create_dir_all(&dir).unwrap();
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };

        let turn_start_ms = now_ms();
        threads().lock().unwrap().push(json!({
            "id": tid,
            "status": "running",
            "title": "MCP Twin Dedup Test",
            "provider": "antigravity",
            "subagentRuns": [{
                "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "parentThreadId": tid,
                "parentToolCallId": format!("t_{rid}_11"),
                "role": "sentinel",
                "status": "running",
                "stepCount": 5,
                "items": []
            }],
            "items": [
                { "id": "u1", "kind": "user", "text": "audit" },
                // Already-streamed live MCP tool with ACP "MCP Tool <name>" title
                {
                    "id": "call_17839334224951154135",
                    "kind": "tool",
                    "toolKind": "execute",
                    "toolName": "call_mcp_tool",
                    "title": "MCP Tool kite_thread",
                    "status": "completed",
                    "streaming": false,
                    "createdAtUnixMs": turn_start_ms + 100
                },
                // Already-streamed write_file with Windows path separator vs /C:/... in transcript
                {
                    "id": "call_17036784291863242785",
                    "kind": "tool",
                    "toolKind": "fileChange",
                    "toolName": "write_file",
                    "title": "File /C:/repo/src/main.rs",
                    "filePath": "C:\\repo\\src\\main.rs",
                    "status": "completed",
                    "streaming": false,
                    "createdAtUnixMs": turn_start_ms + 200
                }
            ]
        }));
        live_turns().lock().unwrap().runs.insert(
            rid.clone(),
            TurnRun {
                revision: "rev-mcp-twin".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: asst_id.clone(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: turn_start_ms,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
        live_turns()
            .lock()
            .unwrap()
            .by_thread
            .insert(tid.clone(), rid.clone());

        // Poll 1: transcript has kite_thread (already live), write_file (already live),
        // plus manage_task (step 10) and kite_subagent_run (step 11) NOT yet on stdout.
        let rows_poll1 = [
            json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "audit" }),
            json!({
                "step_index": 5,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [
                    { "name": "call_mcp_tool", "args": { "ServerName": "kite-dispatch_1", "ToolName": "kite_thread", "Arguments": { "action": "read" } } },
                    { "name": "write_file", "args": { "Path": "/C:/repo/src/main.rs", "Content": "fn main() {}" } }
                ],
                "content": ""
            }),
            json!({ "step_index": 6, "type": "GENERIC", "status": "DONE", "content": "ok" }),
            json!({ "step_index": 7, "type": "GENERIC", "status": "DONE", "content": "ok" }),
            json!({
                "step_index": 9,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [
                    { "name": "manage_task", "args": { "Action": "list" } },
                    { "name": "call_mcp_tool", "args": { "ServerName": "kite-dispatch_1", "ToolName": "kite_subagent_run", "Arguments": { "role": "sentinel", "task": "Audit Wave 2" } } }
                ],
                "content": ""
            }),
        ];
        fs::write(
            dir.join("transcript_full.jsonl"),
            rows_poll1
                .iter()
                .map(|v| v.to_string())
                .collect::<Vec<_>>()
                .join("\n")
                + "\n",
        )
        .unwrap();

        let mut state = TranscriptCatchupState::default();
        let _ = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            true,
        );

        let tool_ids_after_poll1: Vec<String> = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .unwrap()["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["kind"] == "tool")
            .filter_map(|i| i["id"].as_str().map(str::to_string))
            .collect();
        // Steps 6 & 7 (kite_thread & write_file) MUST NOT be duplicated; only steps 10 & 11 project.
        assert_eq!(
            tool_ids_after_poll1,
            vec![
                "call_17839334224951154135".to_string(),
                "call_17036784291863242785".to_string(),
                format!("t_{rid}_10"),
                format!("t_{rid}_11"),
            ]
        );

        // Now live ACP stdout catches up and emits call_* items for manage_task & kite_subagent_run!
        {
            let mut all = threads().lock().unwrap();
            let thread = all.iter_mut().find(|t| t["id"] == tid).unwrap();
            let items = thread["items"].as_array_mut().unwrap();
            items.push(json!({
                "id": "call_12384989908638356285",
                "kind": "tool",
                "toolKind": "other",
                "toolName": "manage_task",
                "title": "Run manage_task",
                "status": "completed",
                "streaming": false,
                "createdAtUnixMs": turn_start_ms + 900
            }));
            items.push(json!({
                "id": "call_12384989908638358512",
                "kind": "tool",
                "toolKind": "subagent",
                "toolName": "call_mcp_tool",
                "title": "MCP Tool kite_subagent_run",
                "status": "running",
                "streaming": true,
                "createdAtUnixMs": turn_start_ms + 910,
                "subagentMeta": {
                    "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                    "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                    "role": "sentinel",
                    "prompt": "Audit Wave 2",
                    "status": "running",
                    "stepCount": 5
                }
            }));
        }

        // Poll 2: fallback must REMOVE earlier t_* twins instead of leaving them orphaned in running!
        let _ = poll_transcript_catchup_in_dir(
            &tid,
            &rid,
            &asst_id,
            None,
            &dir,
            turn_start_ms,
            None,
            &mut state,
            true,
        );

        let stored = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t["id"] == tid)
            .cloned()
            .unwrap();
        let tool_ids_after_poll2: Vec<&str> = stored["items"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["kind"] == "tool")
            .filter_map(|i| i["id"].as_str())
            .collect();
        assert_eq!(
            tool_ids_after_poll2,
            vec![
                "call_17839334224951154135",
                "call_17036784291863242785",
                "call_12384989908638356285",
                "call_12384989908638358512",
            ]
        );
        assert_eq!(
            stored["subagentRuns"][0]["parentToolCallId"],
            json!("call_12384989908638358512"),
            "subagentRun parentToolCallId must repoint to live call_* when fallback twin is superseded"
        );

        let removed_ids: Vec<String> = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid)
            .unwrap()
            .events
            .iter()
            .filter(|ev| ev.get("kind").and_then(Value::as_str) == Some("remove"))
            .filter_map(|ev| ev.get("itemId").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert!(removed_ids.contains(&format!("t_{rid}_10")), "{removed_ids:?}");
        assert!(removed_ids.contains(&format!("t_{rid}_11")), "{removed_ids:?}");
    }
}
