use super::*;
use crate::chat::runtime::state::{live_turns, TurnRun};
use crate::chat::subagents::parse_transcript_jsonl;
use crate::chat::utils::now_ms;
use crate::persist::threads;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const HTTP_400_ERR: &str = "transport error (InvalidArgument, HTTP 400): Request contains an invalid argument.: INVALID_ARGUMENT (code 400): Request contains an invalid argument.";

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

fn seed_live_run(tid: &str, rid: &str, assistant_id: &str, assistant_text: &str) {
    let now = now_ms();
    {
        let mut items = threads().lock().unwrap();
        items.push(json!({
            "id": tid,
            "title": "Antigravity Recovery Test",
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
                revision: "rev-rec".into(),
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

#[test]
fn mid_stream_400_with_output_tokens_and_partial_tools_recovers_and_strips_warning() {
    let tid = format!("rec-mid-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(
        &tid,
        &rid,
        &asst_id,
        "\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n",
    );

    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 267, "type": "USER_INPUT", "status": "DONE", "content": "Continua con ODD-1" }),
            json!({ "step_index": 284, "type": "GENERIC", "status": "DONE", "content": "saved" }),
            json!({
                "step_index": 285,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "error_code": 400,
                "output_tokens": 6086,
                "thinking": "Dispatching 3 parallel frontend subagents...",
                "tool_calls": [
                    { "name": "update_steps", "args": {} },
                    { "name": "call_mcp_tool", "args": { "ToolName": "mem_judge_many" } }
                ]
            }),
        ],
    );

    let sent = Arc::new(Mutex::new(Vec::<(String, String, bool)>::new()));
    let sent_clone = Arc::clone(&sent);
    let mut recovery = AntigravityRecoveryState::default();

    let next_baseline = try_recover_mid_stream_planner_error_with(
        &tid,
        &rid,
        &asst_id,
        "antigravity",
        Some(&dir),
        None,
        now_ms() - 5_000,
        None,
        HTTP_400_ERR,
        false,
        Duration::ZERO,
        &mut recovery,
        move |cmd, prompt, respawn| {
            sent_clone
                .lock()
                .unwrap()
                .push((cmd.to_string(), prompt.to_string(), respawn));
            Ok(())
        },
    );

    assert_eq!(next_baseline, Some(285));
    assert_eq!(recovery.attempts, 1);

    let calls = sent.lock().unwrap();
    assert_eq!(calls.len(), 1);
    assert!(
        is_internal_recovery_prompt(&calls[0].1),
        "tool-aware prompt must be recognized as internal recovery prompt: {}",
        calls[0].1
    );
    assert!(
        calls[0].1.contains("mem_judge_many") && calls[0].1.contains("mem_judge"),
        "prompt must ban mem_judge_many and recommend singular mem_judge: {}",
        calls[0].1
    );
    assert!(
        !calls[0].1.contains("update_steps"),
        "built-in sibling tools must not be blamed alongside MCP calls: {}",
        calls[0].1
    );
    assert!(!calls[0].2, "warm ACP end_turn must not force respawn");

    // Inline ⚠ warning must be stripped from both live buffer and persisted thread item,
    // and an upsert event must be queued so the frontend replaces it immediately.
    let (live_text, has_upsert) = {
        let live = live_turns().lock().unwrap();
        let run = live.runs.get(&rid).unwrap();
        let upsert = run
            .events
            .iter()
            .any(|ev| ev["kind"] == "upsert" && ev["item"]["id"] == asst_id && ev["item"]["text"] == "");
        (run.assistant_text.clone(), upsert)
    };
    assert_eq!(live_text, "");
    assert!(has_upsert, "must emit upsert event to clear inline warning in UI");

    let stored_text = {
        let all = threads().lock().unwrap();
        let t = all.iter().find(|t| t["id"] == tid).unwrap();
        t["items"][0]["text"].as_str().unwrap().to_string()
    };
    assert_eq!(stored_text, "");
}

#[test]
fn strip_warning_preserves_legitimate_earlier_assistant_prose() {
    let tid = format!("rec-prose-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(
        &tid,
        &rid,
        &asst_id,
        "Ajuste el orden del probe.\n\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n",
    );

    assert!(strip_trailing_inline_warning_from_assistant(
        &tid,
        &rid,
        &asst_id,
        HTTP_400_ERR
    ));

    let live = live_turns().lock().unwrap();
    assert_eq!(
        live.runs.get(&rid).unwrap().assistant_text,
        "Ajuste el orden del probe."
    );
    drop(live);
    let all = threads().lock().unwrap();
    let stored = all.iter().find(|t| t["id"] == tid).unwrap();
    assert_eq!(stored["items"][0]["text"], "Ajuste el orden del probe.");
}

#[test]
fn retry_budget_allows_two_mid_stream_attempts_then_stops() {
    let tid = format!("rec-cap-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");

    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 10, "type": "USER_INPUT", "status": "DONE", "content": "Go" }),
            json!({
                "step_index": 11,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "output_tokens": 500
            }),
        ],
    );

    let mut recovery = AntigravityRecoveryState::default();
    let mut dispatches = 0usize;

    let r1 = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| { dispatches += 1; Ok(()) },
    );
    assert_eq!(r1, Some(11));

    // Second mid-stream failure after continuation step 12.
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 10, "type": "USER_INPUT", "status": "DONE", "content": "Go" }),
            json!({ "step_index": 11, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 500 }),
            json!({ "step_index": 12, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }),
            json!({ "step_index": 13, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 900 }),
        ],
    );
    let r2 = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), Some(11), now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| { dispatches += 1; Ok(()) },
    );
    assert_eq!(r2, Some(13));
    assert_eq!(recovery.attempts, MAX_MID_STREAM_INVALID_ARG_RETRIES);

    // Third attempt must be refused so retries never loop.
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 10, "type": "USER_INPUT", "status": "DONE", "content": "Go" }),
            json!({ "step_index": 14, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }),
            json!({ "step_index": 15, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 400 }),
        ],
    );
    let r3 = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), Some(13), now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| { dispatches += 1; Ok(()) },
    );
    assert_eq!(r3, None, "must stop after MAX_MID_STREAM_INVALID_ARG_RETRIES");
    assert_eq!(dispatches, 2);
}

#[test]
fn first_step_zero_output_400_never_retries() {
    let tid = format!("rec-zero-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");

    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 1, "type": "USER_INPUT", "status": "DONE", "content": "bad media" }),
            json!({
                "step_index": 2,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "output_tokens": 0
            }),
        ],
    );

    let mut recovery = AntigravityRecoveryState::default();
    let res = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| panic!("must not dispatch continuation on first-step zero-output 400"),
    );
    assert_eq!(res, None);
    assert_eq!(recovery.attempts, 0);
}

#[test]
fn non_recoverable_400_categories_and_cancelled_runs_never_retry() {
    assert!(!is_recoverable_invalid_argument_error(
        "INVALID_ARGUMENT (code 400): Request exceeds the maximum context length"
    ));
    assert!(!is_recoverable_invalid_argument_error(
        "INVALID_ARGUMENT (code 400): Unable to process input image (unsupported mime)"
    ));
    assert!(!is_recoverable_invalid_argument_error(
        "RESOURCE_EXHAUSTED (code 429): quota reached"
    ));
    assert!(is_recoverable_invalid_argument_error(HTTP_400_ERR));
    assert_eq!(backoff_delay_for_attempt(0), Duration::from_millis(1_200));
    assert_eq!(backoff_delay_for_attempt(1), Duration::from_millis(2_500));

    let tid = format!("rec-stop-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 1, "type": "USER_INPUT", "status": "DONE", "content": "Go" }),
            json!({ "step_index": 2, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 1200 }),
        ],
    );
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.get_mut(&rid).unwrap().closing = true;
    }

    let mut recovery = AntigravityRecoveryState::default();
    let res = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| panic!("cancelled run must never retry"),
    );
    assert_eq!(res, None);
}

#[test]
fn subagent_transcript_hides_internal_recovery_prompt_as_user_bubble() {
    let tool_aware = build_recovery_prompt(&RecoverablePlannerFailure {
        failed_step_index: 263,
        baseline_step_index: 263,
        error_message: HTTP_400_ERR.to_string(),
        max_retries: MAX_MID_STREAM_INVALID_ARG_RETRIES,
        failed_tools: vec!["mcp:kite-memory/mem_judge_many".to_string()],
        consecutive_tool_failures: 1,
    });
    assert!(is_internal_recovery_prompt(&tool_aware));
    let content = [
        json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "Audit browser module" }).to_string(),
        json!({ "step_index": 1, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }).to_string(),
        json!({ "step_index": 2, "type": "USER_INPUT", "status": "DONE", "content": tool_aware }).to_string(),
        json!({ "step_index": 3, "type": "PLANNER_RESPONSE", "status": "DONE", "content": "Audit complete." }).to_string(),
    ]
    .join("\n");

    let items = parse_transcript_jsonl(&content, "sub-rec");
    let user_items: Vec<_> = items.iter().filter(|it| it["kind"] == "user").collect();
    assert_eq!(user_items.len(), 1);
    assert_eq!(user_items[0]["text"], "Audit browser module");
    assert!(items.iter().any(|it| it["kind"] == "assistant" && it["text"] == "Audit complete."));
}

#[test]
fn empty_tool_calls_mid_stream_400_uses_legacy_generic_recovery_prompt() {
    let tid = format!("rec-generic-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 10, "type": "USER_INPUT", "status": "DONE", "content": "Summarize" }),
            json!({
                "step_index": 11,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "output_tokens": 500
            }),
        ],
    );

    let sent = Arc::new(Mutex::new(Vec::<String>::new()));
    let sent_clone = Arc::clone(&sent);
    let mut recovery = AntigravityRecoveryState::default();
    let res = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        move |_, prompt, _| {
            sent_clone.lock().unwrap().push(prompt.to_string());
            Ok(())
        },
    );
    assert_eq!(res, Some(11));
    assert_eq!(sent.lock().unwrap().as_slice(), &[MID_STREAM_RECOVERY_PROMPT]);
}

#[test]
fn repeated_mem_judge_many_400_across_manual_continue_escalates_to_skip_and_finish() {
    let tid = format!("rec-loop-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");

    let jm_call = json!([
        {
            "name": "call_mcp_tool",
            "args": { "ServerName": "kite-memory", "ToolName": "mem_judge_many", "Arguments": { "project": "kite", "verdicts": [] } }
        }
    ]);
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 261, "type": "GENERIC", "status": "DONE", "content": "saved" }),
            json!({ "step_index": 263, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 234, "tool_calls": jm_call }),
            json!({ "step_index": 265, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }),
            json!({ "step_index": 266, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 260, "tool_calls": jm_call }),
            json!({ "step_index": 268, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }),
            json!({ "step_index": 269, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 261, "tool_calls": jm_call }),
            json!({ "step_index": 271, "type": "USER_INPUT", "status": "DONE", "content": "continua" }),
            json!({ "step_index": 272, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 454, "tool_calls": jm_call }),
        ],
    );

    let failure = classify_recoverable_planner_failure_in_dir(
        &dir,
        Some(269),
        now_ms() - 1_000,
        None,
        HTTP_400_ERR,
    )
    .expect("expected recoverable failure");
    assert_eq!(failure.failed_tools, vec!["mcp:kite-memory/mem_judge_many"]);
    assert_eq!(failure.consecutive_tool_failures, 4);

    let prompt = build_recovery_prompt(&failure);
    assert!(is_internal_recovery_prompt(&prompt));
    assert!(prompt.contains("4 consecutive times"), "got: {prompt}");
    assert!(prompt.contains("mem_judge_many"), "got: {prompt}");
    assert!(prompt.contains("Skip pending memory conflict judgments"), "got: {prompt}");
}

#[test]
fn mixed_batch_and_nested_mcp_tools_generate_targeted_recovery_prompts() {
    let mixed = build_recovery_prompt(&RecoverablePlannerFailure {
        failed_step_index: 285,
        baseline_step_index: 285,
        error_message: HTTP_400_ERR.to_string(),
        max_retries: MAX_MID_STREAM_INVALID_ARG_RETRIES,
        failed_tools: vec![
            "mcp:kite-memory/mem_judge_many".to_string(),
            "mcp:kite-dispatch_02afdcc4/kite_subagent_run".to_string(),
        ],
        consecutive_tool_failures: 1,
    });
    assert!(mixed.contains("Do NOT call `mem_judge_many` again"), "got: {mixed}");
    assert!(mixed.contains("kite_subagent_run"), "must preserve sibling tool: {mixed}");

    let swarm_first = build_recovery_prompt(&RecoverablePlannerFailure {
        failed_step_index: 57,
        baseline_step_index: 57,
        error_message: HTTP_400_ERR.to_string(),
        max_retries: MAX_MID_STREAM_INVALID_ARG_RETRIES,
        failed_tools: vec!["mcp:kite-dispatch/kite_swarm".to_string()],
        consecutive_tool_failures: 1,
    });
    assert!(swarm_first.contains("kite-dispatch/kite_swarm"), "got: {swarm_first}");
    assert!(swarm_first.contains("split it into smaller"), "got: {swarm_first}");

    let swarm_repeat = build_recovery_prompt(&RecoverablePlannerFailure {
        failed_step_index: 59,
        baseline_step_index: 59,
        error_message: HTTP_400_ERR.to_string(),
        max_retries: MAX_MID_STREAM_INVALID_ARG_RETRIES,
        failed_tools: vec!["mcp:kite-dispatch/kite_swarm".to_string()],
        consecutive_tool_failures: 2,
    });
    assert!(swarm_repeat.contains("2 consecutive times"), "got: {swarm_repeat}");
    assert!(swarm_repeat.contains("Do NOT retry that exact call again"), "got: {swarm_repeat}");
}

#[test]
fn mid_turn_400_after_prior_tool_progress_gets_one_retry_even_with_zero_output_tokens() {
    let tid = format!("rec-midturn-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    seed_live_run(&tid, &rid, &asst_id, "");

    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 20, "type": "USER_INPUT", "status": "DONE", "content": "Run audit" }),
            json!({ "step_index": 21, "type": "GENERIC", "status": "DONE", "content": "ok" }),
            json!({
                "step_index": 22,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "output_tokens": 0
            }),
        ],
    );

    let mut recovery = AntigravityRecoveryState::default();
    let r1 = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| Ok(()),
    );
    assert_eq!(r1, Some(22));
    assert_eq!(recovery.attempts, 1);

    // Budget for zero-output mid-turn 400 is strictly 1.
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 20, "type": "USER_INPUT", "status": "DONE", "content": "Run audit" }),
            json!({ "step_index": 23, "type": "USER_INPUT", "status": "DONE", "content": MID_STREAM_RECOVERY_PROMPT }),
            json!({ "step_index": 24, "type": "GENERIC", "status": "DONE", "content": "ok" }),
            json!({
                "step_index": 25,
                "type": "PLANNER_RESPONSE",
                "status": "ERROR",
                "error": HTTP_400_ERR,
                "output_tokens": 0
            }),
        ],
    );
    let r2 = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), Some(22), now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| panic!("mid-turn zero-output 400 must be capped at 1 retry"),
    );
    assert_eq!(r2, None);
}

#[test]
fn dispatch_failure_leaves_warning_untouched_and_does_not_increment_attempts() {
    let tid = format!("rec-dfail-{}", Uuid::new_v4().simple());
    let rid = format!("run-{}", Uuid::new_v4().simple());
    let dir = std::env::temp_dir().join(format!("kite_ag_rec_{tid}"));
    let _guard = CleanupGuard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };
    let asst_id = format!("a_{rid}");
    let warn = "\n⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.\n";
    seed_live_run(&tid, &rid, &asst_id, warn);
    write_jsonl(
        &dir,
        &[
            json!({ "step_index": 1, "type": "USER_INPUT", "status": "DONE", "content": "Go" }),
            json!({ "step_index": 2, "type": "PLANNER_RESPONSE", "status": "ERROR", "error": HTTP_400_ERR, "output_tokens": 800 }),
        ],
    );

    let mut recovery = AntigravityRecoveryState::default();
    let res = try_recover_mid_stream_planner_error_with(
        &tid, &rid, &asst_id, "antigravity", Some(&dir), None, now_ms() - 1_000, None,
        HTTP_400_ERR, false, Duration::ZERO, &mut recovery,
        |_, _, _| Err("transport dead without resume handle".to_string()),
    );
    assert_eq!(res, None);
    assert_eq!(recovery.attempts, 0);
    let live = live_turns().lock().unwrap();
    assert_eq!(live.runs.get(&rid).unwrap().assistant_text, warn);
}
