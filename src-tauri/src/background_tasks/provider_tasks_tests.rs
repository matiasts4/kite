use super::*;
use crate::background_tasks::{
    list_tasks_for_owner_at, stop_task_at, test_wakeup_sink::TestWakeupGuard, unwatch_task_at,
};

struct TempDb {
    dir: PathBuf,
    db_path: PathBuf,
}

impl TempDb {
    fn new(prefix: &str) -> Self {
        let dir = std::env::temp_dir().join(format!("{prefix}-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("kite.sqlite");
        Self { dir, db_path }
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn provider_task_persists_across_list_and_stop_never_dispatches_prompt() {
    let tmp = TempDb::new("kite-bg-provider-stop");
    let owner = "thread-owner-1";
    let _guard = TestWakeupGuard::for_owner(owner);

    let meta = ProviderTaskMeta {
        provider: PROVIDER_ANTIGRAVITY.to_string(),
        task_id: "conv-1/task-42".to_string(),
        title: "Start Vite dev server".to_string(),
        command: Some("npm run dev".to_string()),
        cwd: Some("C:/repo".to_string()),
        is_daemon: true,
        started_at_unix_ms: 1_000,
    };
    assert!(upsert_provider_task_at(&tmp.db_path, owner, &meta).unwrap());
    // Duplicate upsert without changes returns false so UI events are not spammed.
    assert!(!upsert_provider_task_at(&tmp.db_path, owner, &meta).unwrap());

    let listed = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    let tasks = listed["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["targetKind"], "provider_task");
    assert_eq!(tasks[0]["status"], "running");
    assert_eq!(tasks[0]["stopRequested"], false);

    // Option A: stop never injects a user/system prompt or fakes a stopping state.
    let rec_id = provider_task_record_id(owner, PROVIDER_ANTIGRAVITY, "conv-1/task-42");
    let stop_res = stop_task_at(&tmp.db_path, &rec_id, Some(owner), true).unwrap();
    assert_eq!(stop_res["ok"], false);
    assert_eq!(stop_res["stopped"], false);
    assert_eq!(stop_res["stopRequested"], false);
    assert_eq!(stop_res["task"]["status"], "running");
    assert_eq!(stop_res["task"]["stopRequested"], false);
    assert!(_guard.take().is_empty(), "provider_task stop must never dispatch a chat prompt");

    // Settling confirms completion and prevents resurrection to running.
    assert!(settle_provider_task_at(
        &tmp.db_path,
        owner,
        PROVIDER_ANTIGRAVITY,
        "conv-1/task-42",
        "stopped",
        Some("Task canceled"),
    )
    .unwrap());
    assert!(!upsert_provider_task_at(&tmp.db_path, owner, &meta).unwrap());

    let after = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    assert_eq!(after["tasks"][0]["status"], "stopped");
    assert_eq!(after["tasks"][0]["stopRequested"], false);
}

#[test]
fn provider_tasks_are_isolated_per_owner_thread_even_for_identical_task_ids() {
    let tmp = TempDb::new("kite-bg-provider-isolation");
    let owner_a = "thread-a";
    let owner_b = "thread-b";
    let meta = ProviderTaskMeta {
        provider: PROVIDER_ANTIGRAVITY.to_string(),
        task_id: "conv-shared/task-7".to_string(),
        title: "Shared id command".to_string(),
        command: Some("npm run dev".to_string()),
        cwd: None,
        is_daemon: true,
        started_at_unix_ms: 1_000,
    };

    assert!(upsert_provider_task_at(&tmp.db_path, owner_a, &meta).unwrap());
    assert!(upsert_provider_task_at(&tmp.db_path, owner_b, &meta).unwrap());
    assert_ne!(
        provider_task_record_id(owner_a, PROVIDER_ANTIGRAVITY, "conv-shared/task-7"),
        provider_task_record_id(owner_b, PROVIDER_ANTIGRAVITY, "conv-shared/task-7"),
    );

    // Settling or dismissing thread A must never affect thread B.
    assert!(unwatch_task_at(
        &tmp.db_path,
        &provider_task_record_id(owner_a, PROVIDER_ANTIGRAVITY, "conv-shared/task-7"),
        Some(owner_a),
    )
    .unwrap());

    let list_a = list_tasks_for_owner_at(&tmp.db_path, owner_a, false);
    let list_b = list_tasks_for_owner_at(&tmp.db_path, owner_b, false);
    assert_eq!(list_a["tasks"][0]["status"], "stopped");
    assert_eq!(list_b["tasks"][0]["status"], "running");
}

#[test]
fn sync_antigravity_logs_projects_daemon_and_schedule_respects_teardown_and_dismiss() {
    let tmp = TempDb::new("kite-bg-provider-sync");
    let owner = "thread-owner-2";
    let session_dir = tmp.dir.join("conv-2");
    let logs_dir = session_dir.join(".system_generated").join("logs");
    let tasks_dir = session_dir.join(".system_generated").join("tasks");
    std::fs::create_dir_all(&logs_dir).unwrap();
    std::fs::create_dir_all(&tasks_dir).unwrap();
    std::fs::write(tasks_dir.join("task-10.log"), "VITE ready on :5173\n").unwrap();

    let transcript = [
        json!({
            "step_index": 1,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [
                {
                    "name": "run_command",
                    "args": {
                        "CommandLine": "npm run dev",
                        "toolSummary": "Start web server",
                        "IsDaemon": true,
                        "Cwd": "C:/web"
                    }
                },
                {
                    "name": "schedule",
                    "args": {
                        "DurationSeconds": 60,
                        "Prompt": "Check deploy"
                    }
                }
            ]
        }),
        json!({
            "step_index": 2,
            "type": "GENERIC",
            "status": "DONE",
            "content": "Tool is running as a background task with task id: conv-2/task-10"
        }),
        json!({
            "step_index": 3,
            "type": "GENERIC",
            "status": "DONE",
            "content": "Tool is running as a background task with task id: conv-2/task-11"
        }),
        json!({
            "step_index": 4,
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "content": "[Message] sender=conv-2/task-11 content=Task id \"conv-2/task-11\" finished with result:\nTimer fired"
        }),
    ]
    .iter()
    .map(Value::to_string)
    .collect::<Vec<_>>()
    .join("\n");
    std::fs::write(logs_dir.join("transcript_full.jsonl"), transcript).unwrap();

    // Only active task-10 is newly inserted; finished task-11 is not resurrected.
    let changed =
        sync_antigravity_provider_tasks_from_logs_at(&tmp.db_path, owner, &logs_dir).unwrap();
    assert_eq!(changed, 1);

    let listed = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    let tasks = listed["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["targetId"], "conv-2/task-10");
    assert_eq!(tasks[0]["title"], "Start web server");
    assert_eq!(tasks[0]["command"], "npm run dev");
    assert_eq!(tasks[0]["status"], "running");

    // Log tail reads safely and blocks traversal.
    let rec_id_10 = provider_task_record_id(owner, PROVIDER_ANTIGRAVITY, "conv-2/task-10");
    let tail = read_provider_task_log_tail(&rec_id_10, "conv-2/task-10", 200, Some(&logs_dir));
    assert_eq!(tail.as_deref(), Some("VITE ready on :5173"));
    assert!(read_provider_task_log_tail(
        &provider_task_record_id(owner, PROVIDER_ANTIGRAVITY, "../secret"),
        "../secret",
        200,
        Some(&logs_dir),
    )
    .is_none());

    // Dismissing task-10 marks it stopped so re-syncing logs does NOT resurrect it.
    assert!(unwatch_task_at(&tmp.db_path, &rec_id_10, Some(owner)).unwrap());
    let changed_after_dismiss =
        sync_antigravity_provider_tasks_from_logs_at(&tmp.db_path, owner, &logs_dir).unwrap();
    assert_eq!(changed_after_dismiss, 0);
    let after_dismiss = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    assert_eq!(after_dismiss["tasks"][0]["status"], "stopped");

    // Teardown + a new task started after teardown stays running.
    let mut lines = std::fs::read_to_string(logs_dir.join("transcript_full.jsonl")).unwrap();
    lines.push('\n');
    lines.push_str(
        &json!({
            "step_index": 5,
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "content": "[Message] sender=system content=All your subagents and background tasks have been stopped."
        })
        .to_string(),
    );
    lines.push('\n');
    lines.push_str(
        &json!({
            "step_index": 6,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [
                {
                    "name": "run_command",
                    "args": { "CommandLine": "node worker.js", "toolSummary": "Start worker" }
                }
            ]
        })
        .to_string(),
    );
    lines.push('\n');
    lines.push_str(
        &json!({
            "step_index": 7,
            "type": "GENERIC",
            "status": "DONE",
            "content": "Tool is running as a background task with task id: conv-2/task-12"
        })
        .to_string(),
    );
    std::fs::write(logs_dir.join("transcript_full.jsonl"), lines).unwrap();

    let changed2 =
        sync_antigravity_provider_tasks_from_logs_at(&tmp.db_path, owner, &logs_dir).unwrap();
    assert_eq!(changed2, 1);

    let listed2 = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    let arr2 = listed2["tasks"].as_array().unwrap();
    let t10 = arr2
        .iter()
        .find(|t| t["targetId"] == "conv-2/task-10")
        .unwrap();
    let t12 = arr2
        .iter()
        .find(|t| t["targetId"] == "conv-2/task-12")
        .unwrap();
    assert_eq!(t10["status"], "stopped");
    assert_eq!(t12["status"], "running");
}

#[test]
fn sync_rejects_quoted_fixtures_non_bg_tools_and_foreign_session_ids() {
    let tmp = TempDb::new("kite-bg-provider-ghost-guard");
    let owner = "thread-owner-guard";
    let session_dir = tmp.dir.join("conv-real");
    let logs_dir = session_dir.join(".system_generated").join("logs");
    std::fs::create_dir_all(&logs_dir).unwrap();

    let transcript = [
        json!({
            "step_index": 1,
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "tool_calls": [
                { "name": "read_file", "args": { "Path": "provider_tasks_tests.rs" } },
                { "name": "run_command", "args": { "CommandLine": "Select-String test" } },
                { "name": "run_command", "args": { "CommandLine": "echo foreign" } }
            ]
        }),
        // 1. Bare marker inside read_file must be ignored (wrong tool).
        json!({
            "step_index": 2,
            "type": "GENERIC",
            "status": "DONE",
            "content": "Tool is running as a background task with task id: conv-real/task-99"
        }),
        // 2. Quoted JSON fixture inside run_command stdout must be ignored (not line-anchored).
        json!({
            "step_index": 3,
            "type": "GENERIC",
            "status": "DONE",
            "content": "\"content\": \"Tool is running as a background task with task id: conv-real/task-100\""
        }),
        // 3. Bare marker for another session inside run_command must be ignored (cross-session).
        json!({
            "step_index": 4,
            "type": "GENERIC",
            "status": "DONE",
            "content": "Tool is running as a background task with task id: conv-other/task-101"
        }),
    ]
    .iter()
    .map(Value::to_string)
    .collect::<Vec<_>>()
    .join("\n");
    std::fs::write(logs_dir.join("transcript_full.jsonl"), transcript).unwrap();

    let changed =
        sync_antigravity_provider_tasks_from_logs_at(&tmp.db_path, owner, &logs_dir).unwrap();
    assert_eq!(changed, 0);

    // Live item ingestion enforces the same tool, anchor, and session gates.
    sync_antigravity_provider_task_from_item_at(
        &tmp.db_path,
        owner,
        Some("conv-real"),
        &json!({
            "toolName": "read_file",
            "text": "Tool is running as a background task with task id: conv-real/task-200"
        }),
    );
    sync_antigravity_provider_task_from_item_at(
        &tmp.db_path,
        owner,
        Some("conv-real"),
        &json!({
            "toolName": "run_command",
            "text": "\"content\": \"Tool is running as a background task with task id: conv-real/task-201\""
        }),
    );
    sync_antigravity_provider_task_from_item_at(
        &tmp.db_path,
        owner,
        Some("conv-real"),
        &json!({
            "toolName": "run_command",
            "text": "Tool is running as a background task with task id: conv-foreign/task-202"
        }),
    );
    sync_antigravity_provider_task_from_item_at(
        &tmp.db_path,
        owner,
        None,
        &json!({
            "toolName": "run_command",
            "text": "Tool is running as a background task with task id: conv-real/task-203"
        }),
    );
    assert!(list_tasks_for_owner_at(&tmp.db_path, owner, false)["tasks"]
        .as_array()
        .unwrap()
        .is_empty());

    // Genuine run_command envelope matching owning session IS projected.
    sync_antigravity_provider_task_from_item_at(
        &tmp.db_path,
        owner,
        Some("conv-real"),
        &json!({
            "toolName": "run_command",
            "args": { "CommandLine": "npm run dev", "toolSummary": "Start Vite" },
            "text": "Created At: 2026-12-21T22:00:00-03:00\nTool is running as a background task with task id: conv-real/task-204\n"
        }),
    );
    let listed = list_tasks_for_owner_at(&tmp.db_path, owner, false);
    let tasks = listed["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 1);
    assert_eq!(tasks[0]["targetId"], "conv-real/task-204");
}

#[test]
fn thread_bg_task_guidance_applies_only_to_enabled_top_level_threads() {
    let guidance = crate::chat::runtime::spawn::render_thread_background_task_guidance(false, &[])
        .expect("top-level thread should receive kite_bg_task guidance");
    assert!(guidance.contains("kite_bg_task"));
    assert!(guidance.contains("npm run dev"));

    assert!(crate::chat::runtime::spawn::render_thread_background_task_guidance(true, &[]).is_none());
    assert!(crate::chat::runtime::spawn::render_thread_background_task_guidance(
        false,
        &["kite-bg-task".to_string()],
    )
    .is_none());
    assert!(crate::chat::runtime::spawn::render_thread_background_task_guidance(
        false,
        &["shell".to_string()],
    )
    .is_none());
}
