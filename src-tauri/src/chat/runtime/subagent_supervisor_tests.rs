use super::*;
use crate::chat::runtime::state::TurnRun;
use crate::chat::threads::{blank_thread, remove_thread};
use std::collections::HashMap;

struct CleanupThreads(Vec<String>);
impl Drop for CleanupThreads {
    fn drop(&mut self) {
        for id in &self.0 {
            remove_thread(id);
        }
        if let Ok(mut live) = live_turns().lock() {
            for id in &self.0 {
                if let Some(rid) = live.by_thread.remove(id) {
                    live.runs.remove(&rid);
                }
            }
        }
    }
}

fn seed_parent_and_subagent(
    parent_id: &str,
    child_id: &str,
    run_id: &str,
) -> CleanupThreads {
    let now = now_ms();
    let mut parent = blank_thread(parent_id, None, "Parent", "antigravity", None);
    parent["status"] = json!("running");
    parent["subagentRuns"] = json!([{
        "subagentId": child_id,
        "parentThreadId": parent_id,
        "parentToolCallId": "call_spawn_1",
        "childThreadId": child_id,
        "role": "Worker",
        "status": "running",
        "stepCount": 1,
        "items": [],
        "startedAtUnixMs": now,
        "updatedAtUnixMs": now,
    }]);
    let mut child = blank_thread(child_id, None, "Worker", "antigravity", None);
    child["status"] = json!("running");
    child["parentThreadId"] = json!(parent_id);
    child["subagentRole"] = json!("Worker");
    child["startedByAgent"] = json!(true);
    child["sideChat"] = json!(true);
    child["items"] = json!([
        {
            "id": "call_godot",
            "kind": "tool",
            "toolName": "run_command",
            "command": "Godot_v4.8 --headless --script verify_worker3.gd",
            "status": "in_progress",
            "streaming": true,
            "text": "Tool is running as a background task with task id: sess/task-34"
        }
    ]);
    {
        let mut all = threads().lock().unwrap();
        all.push(parent);
        all.push(child);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(child_id.to_string(), run_id.to_string());
        live.runs.insert(
            run_id.to_string(),
            TurnRun {
                revision: String::new(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "a1".to_string(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }
    CleanupThreads(vec![child_id.to_string(), parent_id.to_string()])
}

#[test]
fn supervises_only_subagent_threads_never_top_level_chats() {
    let user_chat = blank_thread("u1", None, "User Chat", "antigravity", None);
    assert!(!is_supervised_subagent_thread(&user_chat));

    let mut child = blank_thread("c1", None, "Worker", "antigravity", None);
    child["parentThreadId"] = json!("u1");
    assert!(is_supervised_subagent_thread(&child));

    let mut swarm_worker = blank_thread("w1", None, "Swarm", "antigravity", None);
    swarm_worker["swarmMemberName"] = json!("hunter");
    assert!(is_supervised_subagent_thread(&swarm_worker));
}

#[test]
fn two_stage_supervisor_marks_soft_stall_with_log_tail_then_auto_stops() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let parent_id = format!("sup-parent-{suffix}");
    let child_id = format!("sup-child-{suffix}");
    let run_id = format!("sup-run-{suffix}");
    let _cleanup = seed_parent_and_subagent(&parent_id, &child_id, &run_id);

    let initial_updated_at = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == child_id)
        .and_then(|c| c.get("updatedAtUnixMs").and_then(Value::as_i64))
        .unwrap_or(0);

    let tmp = std::env::temp_dir().join(format!("kite-sup-test-{suffix}"));
    let tasks_dir = tmp.join("tasks");
    fs::create_dir_all(&tasks_dir).unwrap();
    fs::write(
        tasks_dir.join("task-34.log"),
        "Godot Engine v4.8\nSCRIPT ERROR: Assertion failed: Player layer must be 2\n",
    )
    .unwrap();

    let cfg = SilenceSupervisorConfig {
        soft_stall: Duration::from_millis(60),
        hard_timeout: Duration::from_millis(200),
        poll_interval: Duration::from_millis(20),
        logs_dir_override: Some(tmp.join("logs")),
        tasks_dir_override: Some(tasks_dir.clone()),
    };

    let tid = child_id.clone();
    let rid = run_id.clone();
    let handle = std::thread::spawn(move || watch_subagent_silence(&tid, &rid, cfg));

    // Wait for Stage 1 soft stall to appear before Stage 2 auto-stop.
    let mut saw_soft_stall = false;
    let deadline = Instant::now() + Duration::from_secs(2);
    while Instant::now() < deadline {
        let (child_stalled, parent_stalled, reason, child_updated_at) = {
            let all = threads().lock().unwrap();
            let c = all.iter().find(|t| t["id"] == child_id).unwrap();
            let p = all.iter().find(|t| t["id"] == parent_id).unwrap();
            (
                c.get("stalled").and_then(Value::as_bool) == Some(true),
                p["subagentRuns"][0].get("stalled").and_then(Value::as_bool) == Some(true),
                c.get("stallReason").and_then(Value::as_str).unwrap_or("").to_string(),
                c.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0),
            )
        };
        if child_stalled && parent_stalled {
            assert!(reason.contains("Assertion failed"), "reason={reason}");
            assert_eq!(
                child_updated_at, initial_updated_at,
                "Stage 1 stall notice must not touch updatedAtUnixMs"
            );
            saw_soft_stall = true;
            break;
        }
        std::thread::sleep(Duration::from_millis(15));
    }
    assert!(saw_soft_stall, "Stage 1 soft stall must trigger on child and parent");

    handle.join().expect("supervisor thread must terminate after Stage 2 auto-stop");

    let (child_status, child_stalled_after, parent_run_status, failure_msg) = {
        let all = threads().lock().unwrap();
        let c = all.iter().find(|t| t["id"] == child_id).unwrap();
        let p = all.iter().find(|t| t["id"] == parent_id).unwrap();
        (
            c["status"].as_str().unwrap_or("").to_string(),
            c.get("stalled").and_then(Value::as_bool).unwrap_or(false),
            p["subagentRuns"][0]["status"].as_str().unwrap_or("").to_string(),
            c.pointer("/turnFailure/message")
                .or_else(|| {
                    c["items"]
                        .as_array()
                        .and_then(|arr| arr.iter().rev().find(|it| it["kind"] == "error"))
                        .and_then(|it| it.get("text"))
                })
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        )
    };
    let _ = fs::remove_dir_all(&tmp);

    assert_eq!(child_status, "error", "Stage 2 must settle child thread as error");
    assert!(!child_stalled_after, "Settled thread must clear active stalled flag");
    assert_eq!(parent_run_status, "failed", "Parent subagent run must sync as failed");
    assert!(
        failure_msg.contains("auto-stopped due to inactivity")
            && failure_msg.contains("Assertion failed"),
        "failure_msg={failure_msg}"
    );
}

#[test]
fn supervisor_clears_soft_stall_on_activity_recovery_and_pauses_for_approval() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let parent_id = format!("sup-rec-parent-{suffix}");
    let child_id = format!("sup-rec-child-{suffix}");
    let run_id = format!("sup-rec-run-{suffix}");
    let _cleanup = seed_parent_and_subagent(&parent_id, &child_id, &run_id);

    let cfg = SilenceSupervisorConfig {
        soft_stall: Duration::from_millis(60),
        hard_timeout: Duration::from_millis(320),
        poll_interval: Duration::from_millis(15),
        logs_dir_override: None,
        tasks_dir_override: None,
    };
    let tid = child_id.clone();
    let rid = run_id.clone();
    let handle = std::thread::spawn(move || watch_subagent_silence(&tid, &rid, cfg));

    let wait_for_stalled = |expected: bool| -> bool {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            let val = threads()
                .lock()
                .unwrap()
                .iter()
                .find(|t| t["id"] == child_id)
                .and_then(|c| c.get("stalled").and_then(Value::as_bool))
                .unwrap_or(false);
            if val == expected {
                return true;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        false
    };

    // 1. Wait for Stage 1 soft stall.
    assert!(wait_for_stalled(true), "should enter soft stall first");

    // 2. Real activity arrives -> must clear soft stall automatically.
    {
        let mut all = threads().lock().unwrap();
        let c = all.iter_mut().find(|t| t["id"] == child_id).unwrap();
        c["items"]
            .as_array_mut()
            .unwrap()
            .push(json!({ "id": "a_progress", "kind": "assistant", "text": "Resumed work" }));
        c["updatedAtUnixMs"] = json!(now_ms() + 10);
    }
    assert!(wait_for_stalled(false), "real activity must clear soft stall");

    // 3. Stall again, then pause for approval -> must clear soft stall and never auto-stop past hard_timeout.
    assert!(wait_for_stalled(true), "should re-enter soft stall after renewed silence");
    {
        let mut all = threads().lock().unwrap();
        let c = all.iter_mut().find(|t| t["id"] == child_id).unwrap();
        c["status"] = json!("waiting");
        c["pendingApproval"] = json!({ "id": "req-1" });
    }
    std::thread::sleep(Duration::from_millis(380));
    let still_running = {
        let live = live_turns().lock().unwrap();
        live.runs.get(&run_id).is_some_and(|r| !r.finished)
    };
    let stalled_while_waiting = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == child_id)
        .and_then(|c| c.get("stalled").and_then(Value::as_bool))
        .unwrap_or(false);
    assert!(still_running, "supervisor must pause timer while waiting for approval");
    assert!(!stalled_while_waiting, "waiting for approval must clear stalled flag");

    // 4. Finish turn cleanly -> supervisor exits without killing.
    finish_run(&run_id, true, false, "");
    handle.join().expect("supervisor exits cleanly on finish");
}

#[test]
fn has_fresh_bg_task_activity_returns_false_after_silence_window_without_log_writes() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let tmp = std::env::temp_dir().join(format!("kite-bg-fresh-{suffix}"));
    let tasks = tmp.join("tasks");
    fs::create_dir_all(&tasks).unwrap();
    let log_path = tasks.join("task-34.log");
    fs::write(&log_path, "SCRIPT ERROR: Assertion failed\n").unwrap();

    let mut ids = HashSet::new();
    ids.insert("sess/task-34".to_string());

    assert!(has_fresh_bg_task_activity_in_dir(
        None,
        &ids,
        Duration::from_secs(10),
        Duration::from_secs(120),
        Some(&tasks)
    ));
    assert!(has_fresh_bg_task_activity_in_dir(
        None,
        &ids,
        Duration::from_secs(300),
        Duration::from_secs(120),
        Some(&tasks)
    ));
    std::thread::sleep(Duration::from_millis(25));
    assert!(!has_fresh_bg_task_activity_in_dir(
        None,
        &ids,
        Duration::from_secs(300),
        Duration::from_millis(1),
        Some(&tasks)
    ));
    let _ = fs::remove_dir_all(&tmp);
}
