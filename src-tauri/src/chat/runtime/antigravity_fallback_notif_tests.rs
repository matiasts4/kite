//! Focused unit tests for Antigravity fallback error-grace resets and Kite subagent
//! active-child completion guards.

use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::time::{Duration, Instant};

use serde_json::json;

use super::{
    format_recovery_notice_error, poll_transcript_catchup_in_dir, TranscriptCatchupState,
    TranscriptVerdict, API_RETRY_ERROR_SETTLE_GRACE,
};
use crate::chat::runtime::state::{live_turns, TurnRun};
use crate::chat::utils::now_ms;
use crate::persist::threads;

struct Guard {
    tid: String,
    rid: String,
    dir: PathBuf,
}

impl Drop for Guard {
    fn drop(&mut self) {
        if let Ok(mut live) = live_turns().lock() {
            live.runs.remove(&self.rid);
            live.by_thread.remove(&self.tid);
        }
        if let Ok(mut items) = threads().lock() {
            items.retain(|t| t.get("id").and_then(serde_json::Value::as_str) != Some(self.tid.as_str()));
        }
        let _ = fs::remove_dir_all(&self.dir);
    }
}

fn seed(tid: &str, rid: &str, asst_id: &str, initial_tool_step: i64) {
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

    state.note_live_stdout_activity(err_created_ms + 9_000);
    assert_eq!(
        state.ready_to_settle(&err_verdict, t0 + Duration::from_secs(35), Duration::from_secs(12)),
        None,
    );

    let t1 = t0 + Duration::from_secs(21);
    state.record_verdict_stability(&err_verdict, t1);
    assert_eq!(
        state.ready_to_settle(&err_verdict, t1 + Duration::from_secs(30), Duration::from_secs(42)),
        None,
    );
    assert_eq!(
        state.ready_to_settle(&err_verdict, t1 + API_RETRY_ERROR_SETTLE_GRACE, Duration::from_secs(30)),
        None,
    );
    assert!(
        state
            .ready_to_settle(
                &err_verdict,
                t1 + API_RETRY_ERROR_SETTLE_GRACE,
                API_RETRY_ERROR_SETTLE_GRACE,
            )
            .is_some(),
    );

    let raw_malformed = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"secret fetch_quota payload\"}}\nPlease use a properly formatted function call\nRetries remaining: 3";
    let notice = format_recovery_notice_error(raw_malformed);
    assert!(notice.contains("call:default_api:call_mcp_tool"), "{notice}");
    assert!(notice.contains("Retries remaining: 3"), "{notice}");
    assert!(!notice.contains("fetch_quota"), "{notice}");
}

#[test]
fn poll_transcript_catchup_guards_completion_while_kite_subagent_is_active() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let tid = format!("fb-kite-sub-{suffix}");
    let rid = format!("run-fb-kite-sub-{suffix}");
    let asst_id = format!("asst-{suffix}");
    let dir = std::env::temp_dir().join(format!("kite_fb_kite_sub_{suffix}"));
    let _ = fs::create_dir_all(&dir);
    let _guard = Guard {
        tid: tid.clone(),
        rid: rid.clone(),
        dir: dir.clone(),
    };

    let turn_start_ms = now_ms();
    seed(&tid, &rid, &asst_id, 1);
    {
        let mut items = threads().lock().unwrap();
        let t = items.iter_mut().find(|t| t["id"] == tid).unwrap();
        t["subagentRuns"] = json!([{
            "subagentId": "sub-kite-1",
            "parentThreadId": tid,
            "status": "running"
        }]);
    }

    let transcript = json!({
        "step_index": 2,
        "type": "PLANNER_RESPONSE",
        "status": "DONE",
        "tool_calls": [],
        "content": "Delegated to subagent and pausing."
    })
    .to_string();
    fs::write(dir.join("transcript_full.jsonl"), format!("{transcript}\n")).unwrap();

    let mut state = TranscriptCatchupState {
        baseline_step_index: Some(1),
        baseline_initialized: true,
        ..Default::default()
    };
    let active_poll = poll_transcript_catchup_in_dir(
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
    assert_eq!(active_poll.verdict, TranscriptVerdict::ActiveProgress);

    {
        let mut items = threads().lock().unwrap();
        let t = items.iter_mut().find(|t| t["id"] == tid).unwrap();
        t["subagentRuns"][0]["status"] = json!("completed");
    }
    let settled_poll = poll_transcript_catchup_in_dir(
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
    assert!(matches!(
        settled_poll.verdict,
        TranscriptVerdict::Completed { step_index: 2 }
    ));
}
