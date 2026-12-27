//! Focused RED->GREEN unit tests for compaction-safe turn queueing and
//! single-owner post-compaction queue handoff.

use std::sync::mpsc;
use std::time::Duration;

use serde_json::{json, Value};
use uuid::Uuid;

use super::*;
use crate::chat::runtime::context_pipeline::{begin_compaction_run, is_compaction_active_for_thread};
use crate::chat::runtime::settle::finish_run_with_options;
use crate::chat::runtime::state::{live_turns, TurnRun};
use crate::chat::runtime::turn::start_turn_with_display_prompt_and_user_id;

fn make_compaction_turn_run() -> TurnRun {
    TurnRun {
        revision: "rev-cmp-q".into(),
        assistant_id: format!("asst-{}", Uuid::new_v4().simple()),
        assistant_text: String::new(),
        events: Vec::new(),
        next_sequence: 0,
        delivered_through: 0,
        started_at_ms: now_ms(),
        finished_at_ms: None,
        closing: false,
        finished: false,
        child: None,
        stdin: None,
        routine_id: None,
        file_baselines: HashMap::new(),
    }
}

fn seed_active_compaction(tid: &str, rid: &str, trigger: CompactionTrigger, queued: Vec<Value>) {
    let mut thread = crate::chat::threads::blank_thread(tid, None, "Compaction queue test", "antigravity", None);
    thread["status"] = json!("running");
    thread["queuedRuns"] = Value::Array(queued);
    let divider = begin_compaction_run(tid, rid, trigger, &thread);
    thread["items"] = json!([divider]);
    threads().lock().unwrap().push(thread);
    let mut live = live_turns().lock().unwrap();
    live.by_thread.insert(tid.to_string(), rid.to_string());
    live.runs.insert(rid.to_string(), make_compaction_turn_run());
}

fn cleanup_fixture(tid: &str, rid: &str) {
    threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid));
    let mut live = live_turns().lock().unwrap();
    live.by_thread.remove(tid);
    live.runs.remove(rid);
    if let Ok(mut hooks) = test_dispatch_hooks().lock() {
        hooks.remove(tid);
    }
}

#[test]
fn start_turn_queues_prompt_behind_active_compaction_without_cancelling_or_colliding() {
    let tid = format!("t-cmp-guard-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-guard-{}", Uuid::new_v4().simple());
    seed_active_compaction(&tid, &rid, CompactionTrigger::Auto, Vec::new());

    let attachment = json!({
        "resourceId": "res-1",
        "kind": "file",
        "displayName": "notes.md",
        "byteSize": 128
    });
    let res = start_turn_with_display_prompt_and_user_id(
        &tid,
        None,
        "continue after compaction",
        Some("continue after compaction"),
        vec![attachment.clone()],
        None,
        None,
        Some("u-optimistic-1"),
    );

    assert_eq!(
        res["queuedBehindCompaction"],
        json!(true),
        "start_turn must queue prompts behind active compaction instead of colliding"
    );
    assert_eq!(res["runId"], json!(rid), "must return the active compaction runId");
    assert!(is_compaction_active_for_thread(&tid), "compaction must stay active");

    let live_run = live_turns().lock().unwrap().by_thread.get(&tid).cloned();
    assert_eq!(live_run.as_deref(), Some(rid.as_str()), "live.by_thread must not be overwritten");

    let q = res["thread"]["queuedRuns"].as_array().expect("queuedRuns array");
    assert_eq!(q.len(), 1);
    assert_eq!(q[0]["text"], json!("continue after compaction"));
    assert_eq!(q[0]["attachments"].as_array().map(|a| a.len()), Some(1));
    assert_eq!(
        res["thread"]["items"].as_array().map(|items| items.len()),
        Some(1),
        "must not append premature user/assistant items while compaction is active"
    );

    // Duplicate bare /compact command while compaction is already active stays idempotent.
    let dup = start_turn_with_display_prompt_and_user_id(
        &tid,
        None,
        "/compact",
        None,
        Vec::new(),
        None,
        None,
        None,
    );
    assert_eq!(dup["compactionAlreadyActive"], json!(true));
    assert_eq!(dup["runId"], json!(rid));
    assert_eq!(
        dup["thread"]["queuedRuns"].as_array().map(|a| a.len()),
        Some(1),
        "duplicate /compact must not be queued behind active compaction"
    );

    let _ = crate::chat::runtime::context_pipeline::on_turn_settled(&tid, &rid, true, None);
    cleanup_fixture(&tid, &rid);
}

#[test]
fn claim_next_queued_run_honors_user_edit_over_cached_meta_and_preserves_fifo() {
    let tid = format!("t-cmp-edit-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-edit-{}", Uuid::new_v4().simple());
    seed_active_compaction(&tid, &rid, CompactionTrigger::Manual, Vec::new());

    let queued = try_queue_behind_active_compaction(
        &tid,
        Some("agent-1"),
        "expanded full prompt",
        Some("short display"),
        &[],
        None,
        Some(&SendBinding {
            connection_id: Some("conn-1".into()),
            supported_endpoint: None,
        }),
    )
    .expect("queued behind compaction");
    let qid = queued["queuedRunId"].as_str().unwrap().to_string();

    // User edits the queued row text in QueuedRunsControl and queues a second message.
    let mut thread = queued["thread"].clone();
    thread["queuedRuns"][0]["text"] = json!("edited by user");
    thread["queuedRuns"].as_array_mut().unwrap().push(json!({
        "id": "q-second",
        "text": "second prompt"
    }));

    let (first, remaining) = claim_next_queued_run_locked(&mut thread).expect("first row");
    assert_eq!(first.id, qid);
    assert_eq!(first.prompt, "edited by user", "user edit must win over cached prompt");
    assert_eq!(first.display_prompt, None);
    assert_eq!(first.profile_id.as_deref(), Some("agent-1"));
    assert_eq!(
        first.binding.as_ref().and_then(|b| b.connection_id.as_deref()),
        Some("conn-1")
    );
    assert_eq!(remaining.as_array().map(|a| a.len()), Some(1));
    assert_eq!(remaining[0]["id"], json!("q-second"));

    let _ = crate::chat::runtime::context_pipeline::on_turn_settled(&tid, &rid, true, None);
    cleanup_fixture(&tid, &rid);
}

#[test]
fn settling_compaction_auto_drains_queued_prompt_on_success_and_failure_but_not_on_manual_stop() {
    // 1. Success -> claims q1, emits compactionDrainingQueue + remaining [q2], and dispatches q1.
    let tid_ok = format!("t-cmp-drain-ok-{}", Uuid::new_v4().simple());
    let rid_ok = format!("run-cmp-drain-ok-{}", Uuid::new_v4().simple());
    seed_active_compaction(
        &tid_ok,
        &rid_ok,
        CompactionTrigger::Manual,
        vec![
            json!({ "id": "q-1", "text": "first waiting prompt" }),
            json!({ "id": "q-2", "text": "second waiting prompt" }),
        ],
    );
    let (tx_ok, rx_ok) = mpsc::channel();
    test_dispatch_hooks()
        .lock()
        .unwrap()
        .insert(tid_ok.clone(), Box::new(move |t, c| { let _ = tx_ok.send((t.to_string(), c)); }));

    finish_run_with_options(&rid_ok, true, false, "", false);

    let (dispatched_tid, claimed) = rx_ok
        .recv_timeout(Duration::from_secs(2))
        .expect("compaction success must auto-dispatch queuedRuns[0]");
    assert_eq!(dispatched_tid, tid_ok);
    assert_eq!(claimed.id, "q-1");
    assert_eq!(claimed.prompt, "first waiting prompt");
    assert!(!is_handoff_active(&tid_ok), "handoff guard must drop before dispatch");

    let finished_ev = live_turns()
        .lock()
        .unwrap()
        .runs
        .get(&rid_ok)
        .and_then(|r| r.events.iter().find(|e| e["kind"] == "finished").cloned())
        .expect("finished event");
    assert_eq!(finished_ev["wasCompaction"], json!(true));
    assert_eq!(finished_ev["compactionDrainingQueue"], json!(true));
    assert_eq!(finished_ev["queuedRuns"].as_array().map(|a| a.len()), Some(1));
    assert_eq!(finished_ev["queuedRuns"][0]["id"], json!("q-2"));

    // 2. Failure (Option 1) -> still claims & dispatches waiting prompt so user message is never stuck.
    let tid_fail = format!("t-cmp-drain-fail-{}", Uuid::new_v4().simple());
    let rid_fail = format!("run-cmp-drain-fail-{}", Uuid::new_v4().simple());
    seed_active_compaction(
        &tid_fail,
        &rid_fail,
        CompactionTrigger::Manual,
        vec![json!({ "id": "q-fail-1", "text": "send even if compact failed" })],
    );
    let (tx_fail, rx_fail) = mpsc::channel();
    test_dispatch_hooks()
        .lock()
        .unwrap()
        .insert(tid_fail.clone(), Box::new(move |t, c| { let _ = tx_fail.send((t.to_string(), c)); }));

    finish_run_with_options(&rid_fail, false, false, "provider compact error", false);

    let (_, claimed_fail) = rx_fail
        .recv_timeout(Duration::from_secs(2))
        .expect("compaction failure must still auto-dispatch waiting prompt");
    assert_eq!(claimed_fail.id, "q-fail-1");
    assert_eq!(claimed_fail.prompt, "send even if compact failed");

    // 3. Explicit manual stop -> keeps queuedRuns intact and does NOT auto-dispatch.
    let tid_stop = format!("t-cmp-drain-stop-{}", Uuid::new_v4().simple());
    let rid_stop = format!("run-cmp-drain-stop-{}", Uuid::new_v4().simple());
    seed_active_compaction(
        &tid_stop,
        &rid_stop,
        CompactionTrigger::Manual,
        vec![json!({ "id": "q-stop-1", "text": "stay queued after manual stop" })],
    );
    let (tx_stop, rx_stop) = mpsc::channel();
    test_dispatch_hooks()
        .lock()
        .unwrap()
        .insert(tid_stop.clone(), Box::new(move |t, c| { let _ = tx_stop.send((t.to_string(), c)); }));

    finish_run_with_options(&rid_stop, false, true, "", false);

    assert!(
        rx_stop.recv_timeout(Duration::from_millis(120)).is_err(),
        "manual stop must not auto-dispatch queued runs"
    );
    let remaining_after_stop = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == tid_stop)
        .and_then(|t| t["queuedRuns"].as_array().map(|a| a.len()));
    assert_eq!(remaining_after_stop, Some(1));

    cleanup_fixture(&tid_ok, &rid_ok);
    cleanup_fixture(&tid_fail, &rid_fail);
    cleanup_fixture(&tid_stop, &rid_stop);
}
