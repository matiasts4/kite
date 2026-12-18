//! Detection and error-extraction helpers for Antigravity `PLANNER_RESPONSE` steps
//! that abort with `status: "ERROR"` / `"FAILED"` / `"CANCELLED"` / `"ABORTED"`.
//!
//! When the upstream model stream fails mid-turn (e.g. HTTP 400 `INVALID_ARGUMENT`),
//! Antigravity can persist a `PLANNER_RESPONSE` with `status: "ERROR"` that still holds
//! unexecuted partial `tool_calls` and end the ACP prompt with `stopReason: "end_turn"`
//! after streaming a `⚠ ...` warning chunk. These helpers prevent fallback catchup from
//! projecting phantom tool cards and ensure unreported terminal transcript errors are
//! demoted from false-green completion to failed turns without false positives on
//! recovered turns whose final step has not flushed to disk yet.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use super::antigravity_fallback::{
    analyze_turn_state, has_active_native_swarm_workers, parse_transcript_steps,
    resolve_transcript_file, slice_active_turn_steps, TranscriptStep, TranscriptVerdict,
    ACTIVE_NATIVE_SWARM_WINDOW,
};

/// Returns `true` for terminal failure/cancellation statuses emitted on Antigravity
/// `PLANNER_RESPONSE` steps.
pub(crate) fn is_failed_planner_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_uppercase().as_str(),
        "ERROR" | "FAILED" | "CANCELLED" | "CANCELED" | "ABORTED"
    )
}

/// Returns `true` when a `PLANNER_RESPONSE` step ended in an error/aborted status.
pub(crate) fn is_failed_planner_step(step: &TranscriptStep) -> bool {
    step.step_type == "PLANNER_RESPONSE" && is_failed_planner_status(&step.status)
}

/// Returns `true` for either a dedicated `ERROR_MESSAGE` step or a failed `PLANNER_RESPONSE`.
pub(crate) fn is_error_step(step: &TranscriptStep) -> bool {
    step.step_type == "ERROR_MESSAGE" || is_failed_planner_step(step)
}

/// Extracts a human-readable error message from an `ERROR_MESSAGE` or failed `PLANNER_RESPONSE`.
pub(crate) fn extract_terminal_step_error(step: &TranscriptStep) -> String {
    if let Some(ref err) = step.error {
        let trimmed = err.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let trimmed = step.content.trim();
    let stripped = trimmed.strip_prefix("Error:").unwrap_or(trimmed).trim();
    if !stripped.is_empty() {
        return stripped.to_string();
    }
    if is_failed_planner_step(step) {
        return format!("antigravity planner step ended with status {}", step.status);
    }
    String::new()
}

pub(crate) fn strip_inline_warning_prefix(line: &str) -> Option<&str> {
    let trimmed = line.trim();
    let rest = trimmed.strip_prefix('⚠')?;
    let rest = rest.strip_prefix('\u{fe0f}').unwrap_or(rest).trim();
    (!rest.is_empty()).then_some(rest)
}

fn assistant_text_confirms_unrecovered_error(
    turn_slice: &[TranscriptStep],
    err_step_index: i64,
    err_message: &str,
    live_assistant_text: &str,
) -> bool {
    let trimmed = live_assistant_text.trim();
    if trimmed.is_empty() {
        return true;
    }

    let last_line = trimmed
        .lines()
        .rev()
        .find(|line| !line.trim().is_empty())
        .map(str::trim)
        .unwrap_or("");

    if let Some(warn_body) = strip_inline_warning_prefix(last_line) {
        let err_lower = err_message.to_ascii_lowercase();
        let warn_lower = warn_body.to_ascii_lowercase();
        if warn_lower.len() >= 8
            && (err_lower.contains(&warn_lower) || warn_lower.contains(&err_lower))
        {
            return true;
        }
    }

    // If zero new non-warning assistant text arrived after `err_step_index` (the entire
    // trailing streamed text already matches a completed pre-error planner step), then
    // the turn did not recover with an unflushed post-error reply.
    turn_slice.iter().any(|step| {
        step.step_index < err_step_index
            && step.step_type == "PLANNER_RESPONSE"
            && !is_failed_planner_step(step)
            && !step.content.trim().is_empty()
            && trimmed.ends_with(step.content.trim())
    })
}

/// Checks whether an Antigravity turn that ACP reported as `TurnEnded` (`ok = true`)
/// actually terminated in an unrecovered `TerminalError` on disk (e.g. a failed
/// `PLANNER_RESPONSE` with `HTTP 400 INVALID_ARGUMENT`).
///
/// Immune to transcript flush lag after recovery: if ACP already streamed fresh
/// non-warning assistant text not present in any step before the error, returns `None`.
pub(crate) fn detect_unreported_terminal_error_in_dir(
    logs_dir: &Path,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    live_assistant_text: &str,
) -> Option<String> {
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
        TranscriptVerdict::TerminalError {
            step_index,
            message,
            ..
        } if assistant_text_confirms_unrecovered_error(
            turn_slice,
            step_index,
            &message,
            live_assistant_text,
        ) =>
        {
            Some(message)
        }
        _ => None,
    }
}

/// Demotes a false-green Antigravity ACP `ok = true` outcome to `(false, err)` when the
/// active turn on disk ended in an unrecovered `TerminalError` (e.g. a failed
/// `PLANNER_RESPONSE` with HTTP 400 `INVALID_ARGUMENT`).
#[allow(clippy::too_many_arguments)]
pub(crate) fn demote_unreported_terminal_error_in_dir(
    thread_id: &str,
    logs_dir: &Path,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    live_assistant_text: &str,
    ok: &mut bool,
    error: &mut String,
) {
    if !*ok {
        return;
    }
    if let Some(err_msg) = detect_unreported_terminal_error_in_dir(
        logs_dir,
        baseline_step_index,
        turn_started_at_ms,
        last_stdout_step_index,
        live_assistant_text,
    ) {
        crate::chat::utils::chat_log(&format!(
            "pump_persistent_session: demoting unreported terminal transcript error to ok=false for thread={}: {}",
            thread_id, err_msg
        ));
        *ok = false;
        *error = err_msg;
    }
}

/// Reads the active run's streamed assistant buffer, demotes any unreported on-disk
/// `TerminalError` on a false-green Antigravity outcome, and returns whether the live
/// assistant buffer is empty (`false` if the run is not registered).
#[allow(clippy::too_many_arguments)]
pub(crate) fn reconcile_live_turn_planner_error_in_dir(
    thread_id: &str,
    run_id: &str,
    logs_dir: &Path,
    baseline_step_index: Option<i64>,
    turn_started_at_ms: i64,
    last_stdout_step_index: Option<i64>,
    ok: &mut bool,
    error: &mut String,
) -> bool {
    let live_assistant_text = super::state::live_turns()
        .lock()
        .ok()
        .and_then(|live| live.runs.get(run_id).map(|r| r.assistant_text.clone()));
    let live_assistant_empty = live_assistant_text
        .as_deref()
        .map(|text| text.trim().is_empty())
        .unwrap_or(false);
    demote_unreported_terminal_error_in_dir(
        thread_id,
        logs_dir,
        baseline_step_index,
        turn_started_at_ms,
        last_stdout_step_index,
        live_assistant_text.as_deref().unwrap_or(""),
        ok,
        error,
    );
    live_assistant_empty
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::runtime::antigravity_fallback::{
        analyze_turn_verdict, poll_transcript_catchup_in_dir, TranscriptCatchupState,
    };
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use crate::chat::runtime::turn::{
        resolve_antigravity_poll_outcome_in_dir, settle_persistent_turn_outcome,
    };
    use crate::chat::subagents::parse_transcript_jsonl;
    use crate::chat::utils::now_ms;
    use crate::persist::threads;
    use serde_json::{json, Value};
    use std::path::PathBuf;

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

    fn seed_thread_and_run(tid: &str, rid: &str, assistant_id: &str, assistant_text: &str) {
        let now = now_ms();
        {
            let mut items = threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "title": "Failed Planner Regression Test",
                "provider": "antigravity",
                "status": "running",
                "items": [
                    {
                        "id": assistant_id,
                        "kind": "assistant",
                        "text": assistant_text,
                        "streaming": true,
                        "createdAtUnixMs": now
                    }
                ],
                "updatedAtUnixMs": now
            }));
        }
        {
            let mut live = live_turns().lock().unwrap();
            live.runs.insert(
                rid.to_string(),
                TurnRun {
                    revision: "rev-pe".into(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: assistant_id.to_string(),
                    assistant_text: assistant_text.to_string(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: now,
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: std::collections::HashMap::new(),
                },
            );
            live.by_thread.insert(tid.to_string(), rid.to_string());
        }
    }

    fn write_jsonl(dir: &Path, rows: &[Value]) {
        fs::create_dir_all(dir).unwrap();
        let body = rows
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n")
            + "\n";
        fs::write(dir.join("transcript_full.jsonl"), body).unwrap();
    }

    const HTTP_400_ERR: &str = "transport error (InvalidArgument, HTTP 400): Request contains an invalid argument.: INVALID_ARGUMENT (code 400): Request contains an invalid argument.";

    #[test]
    fn failed_planner_response_with_tool_calls_emits_terminal_error_and_zero_phantom_tools() {
        let tid = format!("planner-err-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("run-{}", uuid::Uuid::new_v4().simple());
        let dir = std::env::temp_dir().join(format!("kite_planner_err_{tid}"));
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        let asst_id = format!("a_{rid}");
        seed_thread_and_run(&tid, &rid, &asst_id, "Corriendo verificacion final.");

        let rows = [
            json!({ "step_index": 320, "type": "USER_INPUT", "status": "DONE", "content": "Cerra el ODD" }),
            json!({ "step_index": 321, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Corriendo verificacion final." }),
            json!({
                "step_index": 333,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "tool_calls": [{
                    "name": "call_mcp_tool",
                    "args": {
                        "ServerName": "kite-memory",
                        "ToolName": "mem_judge_many",
                        "Arguments": { "project": "kite", "verdicts": [] }
                    }
                }]
            }),
        ];
        write_jsonl(&dir, &rows);

        let steps = parse_transcript_steps(
            &fs::read_to_string(dir.join("transcript_full.jsonl")).unwrap(),
        );
        match analyze_turn_verdict(&steps, None, false) {
            TranscriptVerdict::TerminalError {
                step_index,
                message,
                ..
            } => {
                assert_eq!(step_index, 333);
                assert!(message.contains("INVALID_ARGUMENT"), "got: {message}");
            }
            other => panic!("expected TerminalError on failed PLANNER_RESPONSE, got {other:?}"),
        }

        let mut state = TranscriptCatchupState::default();
        let res = poll_transcript_catchup_in_dir(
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
        assert!(
            matches!(res.verdict, TranscriptVerdict::TerminalError { step_index: 333, .. }),
            "expected TerminalError verdict, got {:?}",
            res.verdict
        );

        let all = threads().lock().unwrap();
        let stored = all.iter().find(|t| t["id"] == tid).unwrap();
        let items = stored["items"].as_array().unwrap();
        let phantom_prefix = format!("t_{rid}_");
        assert!(
            items.iter().all(|it| {
                !it["id"]
                    .as_str()
                    .unwrap_or("")
                    .starts_with(&phantom_prefix)
            }),
            "aborted PLANNER_RESPONSE must never project phantom tool items: {items:?}"
        );
    }

    #[test]
    fn resolve_antigravity_poll_outcome_demotes_acp_ok_when_disk_ended_in_failed_planner_with_warning() {
        let tid = format!("planner-demote-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("run-{}", uuid::Uuid::new_v4().simple());
        let dir = std::env::temp_dir().join(format!("kite_planner_demote_{tid}"));
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        let asst_id = format!("a_{rid}");
        let streamed_text = "Ajuste el orden del probe.\n\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n";
        seed_thread_and_run(&tid, &rid, &asst_id, streamed_text);

        let rows = [
            json!({ "step_index": 320, "type": "USER_INPUT", "status": "DONE", "content": "Cerra el ODD" }),
            json!({ "step_index": 321, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Ajuste el orden del probe." }),
            json!({
                "step_index": 333,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "tool_calls": [{
                    "name": "call_mcp_tool",
                    "args": {
                        "ServerName": "kite-memory",
                        "ToolName": "mem_judge_many",
                        "Arguments": { "project": "kite", "verdicts": [] }
                    }
                }]
            }),
        ];
        write_jsonl(&dir, &rows);

        // Even with catchup_activated=true (slow >12s failure), outcome must demote to ok=false
        // and leave zero phantom completed tool items.
        let mut fallback = TranscriptCatchupState {
            catchup_activated: true,
            ..Default::default()
        };
        let (ok, err) = resolve_antigravity_poll_outcome_in_dir(
            &tid,
            &rid,
            &asst_id,
            "antigravity",
            Some(&dir),
            None,
            now_ms() - 5_000,
            None,
            &mut fallback,
            false,
            Vec::new(),
            (true, String::new()),
        );
        settle_persistent_turn_outcome(&tid, &rid, ok, &err);

        assert!(!ok, "ACP ok=true must be demoted when transcript ended in failed PLANNER_RESPONSE");
        assert!(err.contains("INVALID_ARGUMENT"), "unexpected err: {err}");

        let all = threads().lock().unwrap();
        let stored = all.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(stored["status"], json!("error"));
        assert!(stored.get("turnFailure").is_some());
        let items = stored["items"].as_array().unwrap();
        assert!(
            items.iter().any(|it| it["kind"] == "error"),
            "settled failed turn must emit an error item: {items:?}"
        );
        assert!(
            items.iter().all(|it| !it["id"].as_str().unwrap_or("").starts_with(&format!("t_{rid}_"))),
            "no phantom t_* tool item may survive settlement: {items:?}"
        );
    }

    #[test]
    fn resolve_antigravity_poll_outcome_demotes_fast_failed_planner_without_warning_chunk() {
        let tid = format!("planner-fast-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("run-{}", uuid::Uuid::new_v4().simple());
        let dir = std::env::temp_dir().join(format!("kite_planner_fast_{tid}"));
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        let asst_id = format!("a_{rid}");
        seed_thread_and_run(&tid, &rid, &asst_id, "Corriendo E2E sobre el binario nuevo.");

        let rows = [
            json!({ "step_index": 10, "type": "USER_INPUT", "status": "DONE", "content": "Ejecuta" }),
            json!({ "step_index": 11, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Corriendo E2E sobre el binario nuevo." }),
            json!({ "step_index": 12, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR }),
        ];
        write_jsonl(&dir, &rows);

        // Fast failure (<12s): catchup_activated is still false.
        let mut fallback = TranscriptCatchupState::default();
        let (ok, err) = resolve_antigravity_poll_outcome_in_dir(
            &tid,
            &rid,
            &asst_id,
            "antigravity",
            Some(&dir),
            None,
            now_ms() - 2_000,
            None,
            &mut fallback,
            false,
            Vec::new(),
            (true, String::new()),
        );
        assert!(!ok, "fast failed PLANNER_RESPONSE with no post-error reply must demote ok=true");
        assert!(err.contains("INVALID_ARGUMENT"), "unexpected err: {err}");
    }

    #[test]
    fn resolve_antigravity_poll_outcome_preserves_ok_on_unflushed_post_error_recovery_reply() {
        let tid = format!("planner-raceb-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("run-{}", uuid::Uuid::new_v4().simple());
        let dir = std::env::temp_dir().join(format!("kite_planner_raceb_{tid}"));
        let _guard = CleanupGuard {
            tid: tid.clone(),
            rid: rid.clone(),
            dir: dir.clone(),
        };
        let asst_id = format!("a_{rid}");
        // ACP already streamed a brand-new recovered reply that has not flushed to disk yet.
        seed_thread_and_run(
            &tid,
            &rid,
            &asst_id,
            "Corriendo verificacion.\n\nTodo listo y verificado en verde.\n⚠ Recorda reiniciar el servidor local.",
        );

        let rows = [
            json!({ "step_index": 100, "type": "USER_INPUT", "status": "DONE", "content": "Verifica" }),
            json!({ "step_index": 101, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Corriendo verificacion." }),
            json!({ "step_index": 102, "type": "ERROR_MESSAGE", "status": "DONE", "error": "The stream was interrupted." }),
        ];
        write_jsonl(&dir, &rows);

        let mut fallback = TranscriptCatchupState::default();
        let (ok, err) = resolve_antigravity_poll_outcome_in_dir(
            &tid,
            &rid,
            &asst_id,
            "antigravity",
            Some(&dir),
            None,
            now_ms() - 5_000,
            None,
            &mut fallback,
            false,
            Vec::new(),
            (true, String::new()),
        );
        assert!(
            ok && err.is_empty(),
            "unflushed post-error recovery reply (even containing a markdown ⚠ line) must NEVER be demoted to error; got ok={ok}, err={err:?}"
        );
    }

    #[test]
    fn earlier_failed_planner_response_followed_by_successful_retry_completes_cleanly() {
        let steps = parse_transcript_steps(
            &[
                json!({ "step_index": 1, "type": "USER_INPUT", "status": "DONE", "content": "Aplica" }).to_string(),
                json!({
                    "step_index": 2,
                    "type": "PLANNER_RESPONSE",
                    "status": "ERROR",
                    "error": HTTP_400_ERR,
                    "tool_calls": [{ "name": "call_mcp_tool", "args": { "ToolName": "mem_judge_many" } }]
                }).to_string(),
                json!({ "step_index": 4, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Reintento exitoso." }).to_string(),
            ]
            .join("\n"),
        );

        assert_eq!(
            analyze_turn_verdict(&steps, None, false),
            TranscriptVerdict::Completed { step_index: 4 },
            "aborted tool_calls on earlier failed PLANNER_RESPONSE must not block later Completed verdict"
        );
    }

    #[test]
    fn subagent_transcript_skips_aborted_tool_calls_on_failed_planner_response() {
        let content = [
            json!({
                "step_index": 5,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "tool_calls": [{
                    "name": "call_mcp_tool",
                    "args": { "ServerName": "kite-memory", "ToolName": "mem_judge_many" }
                }]
            })
            .to_string(),
        ]
        .join("\n");

        let items = parse_transcript_jsonl(&content, "sub-1");
        assert!(
            items.iter().all(|it| it["kind"] != "tool"),
            "subagent transcript must not emit completed tool cards for a failed PLANNER_RESPONSE: {items:?}"
        );
        assert!(
            items
                .iter()
                .any(|it| it["kind"] == "error" && it["text"].as_str().unwrap_or("").contains("INVALID_ARGUMENT")),
            "subagent transcript must surface the failed PLANNER_RESPONSE error: {items:?}"
        );
    }
}
