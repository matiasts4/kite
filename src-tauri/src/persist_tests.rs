use super::*;
use serde_json::json;

fn count_where(conn: &Connection, sql: &str, id: &str) -> i64 {
    conn.query_row(sql, [id], |row| row.get(0)).unwrap()
}

fn app_value(conn: &Connection, key: &str) -> String {
    conn.query_row(
        "SELECT value FROM app_state WHERE key = ?1",
        [key],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn test_sqlite_round_trip() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute_batch(
        "CREATE TABLE workspace_events (kind TEXT NOT NULL);
         CREATE TRIGGER workspace_deleted AFTER DELETE ON workspaces BEGIN
             INSERT INTO workspace_events (kind) VALUES ('delete');
         END;
         CREATE TRIGGER workspace_updated AFTER UPDATE ON workspaces BEGIN
             INSERT INTO workspace_events (kind) VALUES ('update');
         END;",
    )
    .unwrap();

    let workspace_id = "ws-round-trip";
    let thread_id = "th-round-trip";
    let routine_id = "rt-round-trip";
    let notification_id = "nt-round-trip";
    let mut state = DiskState {
        workspaces: vec![Workspace {
            id: workspace_id.into(),
            display_name: "Round Trip".into(),
            created_at_unix_ms: 11,
            last_opened_at_unix_ms: 22,
            pinned: true,
            available: false,
        }],
        paths: HashMap::from([(workspace_id.into(), r"E:\round-trip".into())]),
        agents: vec![AgentProfile {
            id: "ag-round-trip".into(), name: "Round Agent".into(), engine: "claude".into(),
            purpose: "round trip".into(), brief: "round trip".into(), avatar: None, created_at_unix_ms: 11, pinned: false, order: 0,
            memory_budget: None, reflection_mode: None, allow_agent_scheduling: None,
            allow_agent_messaging: None, default_mode: None, default_plan: None, default_model: None,
            default_provider_options: vec![], place_display_names: vec![], disabled_plugin_ids: vec![], proactive_posture: None, default_node_id: None,
        }],
        threads: vec![json!({ "id": thread_id, "createdAtUnixMs": 11, "updatedAtUnixMs": 33, "title": "kept" })],
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: json!({ "cols": 2 }),
        revision: 4,
        routines: vec![json!({ "id": routine_id, "enabled": true, "name": "once" })],
        notifications: vec![json!({ "id": notification_id, "isRead": false, "createdAtUnixMs": 44 })],
    };

    write_disk_state(&mut conn, &state).unwrap();

    let (name, folder, pinned, available): (String, String, i64, i64) = conn
        .query_row(
            "SELECT display_name, folder_path, pinned, available FROM workspaces WHERE id = ?1",
            [workspace_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    assert_eq!(name, "Round Trip");
    assert_eq!(folder, r"E:\round-trip");
    assert_eq!(pinned, 1);
    assert_eq!(available, 0);

    let (data, created, updated): (String, i64, i64) = conn
        .query_row(
            "SELECT data, created_at_unix_ms, updated_at_unix_ms FROM threads WHERE id = ?1",
            [thread_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap();
    let parsed: Value = serde_json::from_str(&data).unwrap();
    assert_eq!(parsed["id"], thread_id);
    assert_eq!(parsed["title"], "kept");
    assert_eq!(created, 11);
    assert_eq!(updated, 33);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "delete"), 0);

    state.workspaces[0].display_name = "Still here".into();
    state.threads[0]["title"] = json!("renamed");
    write_disk_state(&mut conn, &state).unwrap();

    let renamed: String = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1",
            [thread_id],
            |row| row.get(0),
        )
        .unwrap();
    let renamed: Value = serde_json::from_str(&renamed).unwrap();
    assert_eq!(renamed["title"], "renamed");
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", thread_id), 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "update"), 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "delete"), 0);

    state.threads.clear();
    state.routines.clear();
    state.notifications.clear();
    write_disk_state(&mut conn, &state).unwrap();

    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", thread_id), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM routines WHERE id = ?1", routine_id), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM notifications WHERE id = ?1", notification_id), 0);
    let routine_total: i64 = conn.query_row("SELECT COUNT(*) FROM routines", [], |row| row.get(0)).unwrap();
    let notification_total: i64 = conn
        .query_row("SELECT COUNT(*) FROM notifications", [], |row| row.get(0))
        .unwrap();
    assert_eq!(routine_total, 0);
    assert_eq!(notification_total, 0);

    let (name_after, workspace_total): (String, i64) = conn
        .query_row(
            "SELECT display_name, (SELECT COUNT(*) FROM workspaces) FROM workspaces WHERE id = ?1",
            [workspace_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .unwrap();
    assert_eq!(name_after, "Still here");
    assert_eq!(workspace_total, 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "delete"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "update"), 1);
    let agent_name: String = conn
        .query_row(
            "SELECT name FROM agents WHERE id = 'ag-round-trip'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(agent_name, "Round Agent");

    write_disk_state(&mut conn, &state).unwrap();
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "update"), 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM workspace_events WHERE kind = ?1", "delete"), 0);

    assert_eq!(app_value(&conn, "lastProvider"), "claude");
    assert_eq!(app_value(&conn, "revision"), "4");
    assert_eq!(app_value(&conn, "routinesSeeded"), "1");
    assert_eq!(app_value(&conn, "notificationsSeeded"), "1");
    let grid: Value = serde_json::from_str(&app_value(&conn, "grid")).unwrap();
    assert_eq!(grid["cols"], 2);
}

#[test]
fn test_differential_thread_sync_skips_unchanged_revisions_and_pragmas() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute_batch(
        "CREATE TABLE thread_events (id TEXT NOT NULL);
         CREATE TRIGGER thread_updated AFTER UPDATE ON threads BEGIN
             INSERT INTO thread_events (id) VALUES (NEW.id);
         END;",
    )
    .unwrap();

    let sync_mode: i64 = conn
        .query_row("PRAGMA synchronous", [], |row| row.get(0))
        .unwrap();
    let busy_ms: i64 = conn
        .query_row("PRAGMA busy_timeout", [], |row| row.get(0))
        .unwrap();
    assert_eq!(sync_mode, 1, "PRAGMA synchronous should be NORMAL (1)");
    assert_eq!(busy_ms, 5000, "PRAGMA busy_timeout should be 5000ms");

    let mut rev_cache = HashMap::new();
    let mut state = default_disk_state();
    state.threads = vec![
        json!({ "id": "th-unchanged", "revision": "rev-1", "createdAtUnixMs": 10, "updatedAtUnixMs": 20, "title": "First" }),
        json!({ "id": "th-mutated", "revision": "rev-2", "createdAtUnixMs": 10, "updatedAtUnixMs": 20, "title": "Second" }),
    ];

    let serialized_initial =
        write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(serialized_initial, 2);

    // Mutate only th-mutated; th-unchanged keeps its revision and should be skipped without serialization or SQL execution.
    state.threads[1]["revision"] = json!("rev-3");
    state.threads[1]["updatedAtUnixMs"] = json!(99);
    state.threads[1]["title"] = json!("Second Updated");

    let serialized_second =
        write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(
        serialized_second, 1,
        "only the mutated thread should be serialized on incremental sync"
    );
    assert_eq!(
        count_where(
            &conn,
            "SELECT COUNT(*) FROM thread_events WHERE id = ?1",
            "th-unchanged"
        ),
        0
    );
    assert_eq!(
        count_where(
            &conn,
            "SELECT COUNT(*) FROM thread_events WHERE id = ?1",
            "th-mutated"
        ),
        1
    );

    // Mutate only updatedAtUnixMs on th-unchanged; (revision, updatedAtUnixMs) stamp must detect it.
    state.threads[0]["updatedAtUnixMs"] = json!(55);
    let serialized_third =
        write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(serialized_third, 1);
}

#[test]
fn test_roaming_app_dir_isolates_default_appdata() {
    let fallback = Path::new(r"C:\Temp\kite-cargo-test-999");
    assert!(!is_isolated_test_appdata(r"C:\Users\PC\AppData\Roaming"));
    assert_eq!(
        resolve_test_roaming_app_dir(Some(r"C:\Users\PC\AppData\Roaming"), fallback),
        fallback.join(app_data_folder())
    );
    assert_eq!(
        resolve_test_roaming_app_dir(None, fallback),
        fallback.join(app_data_folder())
    );
    assert!(is_isolated_test_appdata(r"C:\Temp\f5-routines-test"));
    assert_eq!(
        resolve_test_roaming_app_dir(Some(r"C:\Temp\f5-routines-test"), fallback),
        PathBuf::from(r"C:\Temp\f5-routines-test").join(app_data_folder())
    );
    assert!(
        !roaming_app_dir()
            .to_string_lossy()
            .to_ascii_lowercase()
            .replace('\\', "/")
            .contains("/appdata/roaming/kite code dev"),
        "cargo test must never target the user's live Kite Code Dev AppData directory"
    );
}

#[test]
fn test_heal_loaded_threads_persists_cleaned_post_reply_connection_loss() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let mut state = default_disk_state();
    state.threads = vec![
        json!({
            "id": "th-post-reply",
            "revision": "rev-1",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "error",
            "turnFailure": {
                "kind": "processError",
                "exit_code": 1,
                "message": "API error (attempt 5): dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host"
            },
            "items": [
                { "id": "u1", "kind": "user", "text": "hola" },
                { "id": "a1", "kind": "assistant", "text": "Todo listo." },
                { "id": "n1", "kind": "notice", "text": "antigravity ended the turn with status ERROR" }
            ]
        }),
        json!({
            "id": "th-healthy",
            "revision": "rev-2",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "idle",
            "items": []
        }),
    ];
    write_disk_state(&mut conn, &state).unwrap();

    let healed_ids = heal_loaded_threads(&mut state.threads);
    assert!(healed_ids.contains("th-post-reply"));
    assert!(!healed_ids.contains("th-healthy"));

    let mut rev_cache = HashMap::new();
    let unhealed: Vec<Value> = state
        .threads
        .iter()
        .filter(|t| json_row_id(t).is_none_or(|id| !healed_ids.contains(id)))
        .cloned()
        .collect();
    for t in &unhealed {
        if let (Some(id), Some(stamp)) = (json_row_id(t), thread_sync_stamp(t)) {
            rev_cache.insert(id.to_string(), stamp);
        }
    }
    let written = write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(written, 1, "only the healed thread should be rewritten to SQLite");

    let persisted_json: String = conn
        .query_row("SELECT data FROM threads WHERE id = 'th-post-reply'", [], |r| r.get(0))
        .unwrap();
    let persisted: Value = serde_json::from_str(&persisted_json).unwrap();
    assert_eq!(persisted["status"], json!("idle"));
    assert!(persisted.get("turnFailure").is_none());
}

#[test]
fn test_heal_loaded_threads_settles_orphaned_running_threads_without_errors() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let mut state = default_disk_state();
    state.threads = vec![
        json!({
            "id": "th-orphan-running",
            "revision": "rev-1",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "title": "Build update",
            "titleOrigin": "provisional",
            "status": "running",
            "activePlanId": "p1",
            "plans": [{ "id": "p1", "status": "implementing" }],
            "swarmState": {
                "title": "Workers",
                "members": [{ "name": "worker-1", "state": "working" }]
            },
            "subagentRuns": [
                {
                    "subagentId": "sub-done",
                    "parentThreadId": "th-orphan-running",
                    "parentToolCallId": "call-done",
                    "role": "Spec Verifier",
                    "status": "completed",
                    "completedAtUnixMs": 123
                },
                {
                    "subagentId": "sub-live",
                    "parentThreadId": "th-orphan-running",
                    "parentToolCallId": "call-live",
                    "role": "Worker",
                    "status": "running",
                    "startedAtUnixMs": 50
                },
                {
                    "subagentId": "sub-waiting",
                    "parentThreadId": "th-orphan-running",
                    "parentToolCallId": "call-waiting",
                    "role": "Waiting Worker",
                    "status": "waiting",
                    "startedAtUnixMs": 60
                },
                {
                    "subagentId": "sub-queued",
                    "parentThreadId": "th-orphan-running",
                    "parentToolCallId": "call-queued",
                    "role": "Queued Worker",
                    "status": "queued",
                    "startedAtUnixMs": 70
                }
            ],
            "items": [
                { "id": "u1", "kind": "user", "text": "Genera la actualizacion" },
                { "id": "a1", "kind": "assistant", "text": "El build termino...", "streaming": true },
                { "id": "cmd1", "kind": "tool", "toolKind": "commandExecution", "toolName": "run_command", "status": "running", "streaming": true },
                {
                    "id": "call-done",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "completed",
                    "streaming": false,
                    "subagentMeta": { "subagentId": "sub-done", "status": "completed" }
                },
                {
                    "id": "call-live",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "running",
                    "streaming": true,
                    "subagentMeta": { "subagentId": "sub-live", "status": "running" }
                },
                {
                    "id": "call-waiting",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "running",
                    "streaming": true,
                    "subagentMeta": { "subagentId": "sub-waiting", "status": "waiting" }
                },
                {
                    "id": "call-queued",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "queued",
                    "streaming": false,
                    "subagentMeta": { "subagentId": "sub-queued", "status": "queued" }
                },
                { "id": "nq", "kind": "note", "text": "The provider has not sent an update. Stop the turn if this stays quiet." }
            ]
        }),
        json!({
            "id": "th-orphan-waiting-approval",
            "revision": "rev-2",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "running",
            "pendingApproval": { "requestId": "req-1", "toolName": "run_command" },
            "items": [
                { "id": "u1", "kind": "user", "text": "run check" }
            ]
        }),
        json!({
            "id": "th-already-waiting",
            "revision": "rev-3",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "waiting",
            "pendingUserInput": { "requestId": "ask-1", "questions": [] },
            "items": [
                { "id": "u1", "kind": "user", "text": "ask" },
                { "id": "t_ask", "kind": "tool", "status": "pending", "streaming": false }
            ]
        }),
    ];
    write_disk_state(&mut conn, &state).unwrap();

    let healed_ids = heal_loaded_threads(&mut state.threads);
    assert!(healed_ids.contains("th-orphan-running"));
    assert!(healed_ids.contains("th-orphan-waiting-approval"));
    assert!(!healed_ids.contains("th-already-waiting"));

    let mut rev_cache = HashMap::new();
    for t in &state.threads {
        if let (Some(id), Some(stamp)) = (json_row_id(t), thread_sync_stamp(t)) {
            if !healed_ids.contains(id) {
                rev_cache.insert(id.to_string(), stamp);
            }
        }
    }
    let written = write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(written, 2, "only the 2 healed threads should be rewritten to SQLite");

    let persisted_running_json: String = conn
        .query_row("SELECT data FROM threads WHERE id = 'th-orphan-running'", [], |r| r.get(0))
        .unwrap();
    let persisted: Value = serde_json::from_str(&persisted_running_json).unwrap();
    assert_eq!(persisted["status"], json!("idle"));
    assert!(persisted.get("turnFailure").is_none());
    assert!(persisted.get("stoppedByBuilder").is_none_or(|v| v == false));
    assert_eq!(persisted["titleOrigin"], json!("generated"));
    assert_eq!(persisted["plans"][0]["status"], json!("interrupted"));
    assert_eq!(persisted["swarmState"]["members"][0]["state"], json!("stopped"));

    let items = persisted["items"].as_array().unwrap();
    assert!(
        items.iter().all(|it| it["id"] != "nq"),
        "quiet note must be removed when healing orphaned running thread: {items:?}"
    );
    assert_eq!(items.iter().find(|it| it["id"] == "a1").unwrap()["streaming"], json!(false));
    let cmd = items.iter().find(|it| it["id"] == "cmd1").unwrap();
    assert_eq!(cmd["streaming"], json!(false));
    assert_eq!(cmd["status"], json!("stopped"));
    assert_eq!(
        items.iter().find(|it| it["id"] == "call-done").unwrap()["subagentMeta"]["status"],
        json!("completed")
    );
    let live_sub_item = items.iter().find(|it| it["id"] == "call-live").unwrap();
    assert_eq!(live_sub_item["streaming"], json!(false));
    assert_eq!(live_sub_item["subagentMeta"]["status"], json!("killed"));
    let waiting_sub_item = items.iter().find(|it| it["id"] == "call-waiting").unwrap();
    assert_eq!(waiting_sub_item["streaming"], json!(false));
    assert_eq!(waiting_sub_item["status"], json!("killed"));
    assert_eq!(waiting_sub_item["subagentMeta"]["status"], json!("killed"));
    let queued_sub_item = items.iter().find(|it| it["id"] == "call-queued").unwrap();
    assert_eq!(queued_sub_item["status"], json!("killed"));
    assert_eq!(queued_sub_item["subagentMeta"]["status"], json!("killed"));

    let runs = persisted["subagentRuns"].as_array().unwrap();
    assert_eq!(runs[0]["status"], json!("completed"));
    assert_eq!(runs[0]["completedAtUnixMs"], json!(123));
    assert_eq!(runs[1]["status"], json!("killed"));
    assert!(runs[1]["completedAtUnixMs"].as_i64().is_some());
    assert_eq!(runs[2]["status"], json!("killed"));
    assert!(runs[2]["completedAtUnixMs"].as_i64().is_some());
    assert_eq!(runs[3]["status"], json!("killed"));
    assert!(runs[3]["completedAtUnixMs"].as_i64().is_some());

    let waiting_json: String = conn
        .query_row("SELECT data FROM threads WHERE id = 'th-orphan-waiting-approval'", [], |r| r.get(0))
        .unwrap();
    let waiting: Value = serde_json::from_str(&waiting_json).unwrap();
    assert_eq!(waiting["status"], json!("waiting"));
}

#[test]
fn heal_loaded_threads_settles_idle_parents_holding_orphaned_subagents_items_and_swarms() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let dir = std::env::temp_dir().join(format!(
        "kite-persist-idle-heal-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let _guard = TempDirGuard(dir.clone());
    let done_logs = dir.join("done-sub").join(".system_generated").join("logs");
    fs::create_dir_all(&done_logs).unwrap();
    let done_file = done_logs.join("transcript.jsonl");
    fs::write(
        &done_file,
        format!(
            "{}\n",
            json!({
                "step_index": 8,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Final verdict: PASS."
            })
        ),
    )
    .unwrap();
    let done_uri = format!("file:///{}", done_file.to_string_lossy().replace('\\', "/"));

    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    let mut state = default_disk_state();
    state.threads = vec![
        json!({
            "id": "parent-idle-orphans",
            "revision": "rev-p1",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "idle",
            "provider": "antigravity",
            "providerSessionId": null,
            "swarmState": {
                "members": [{ "name": "worker-1", "state": "working" }]
            },
            "subagentRuns": [
                {
                    "subagentId": "done-sub",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-done-sub",
                    "role": "Spec Verifier",
                    "status": "running",
                    "transcriptUri": done_uri,
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 110
                },
                {
                    "subagentId": "aborted-sub",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-aborted-sub",
                    "role": "Aborted Worker",
                    "status": "running",
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 110
                },
                {
                    "subagentId": "child-settled",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-child-settled",
                    "childThreadId": "child-settled",
                    "role": "Settled Child",
                    "status": "running",
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 110
                },
                {
                    "subagentId": "child-crashed",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-child-crashed",
                    "childThreadId": "child-crashed",
                    "role": "Crashed Child",
                    "status": "running",
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 110
                },
                {
                    "subagentId": "killed-sub",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-463",
                    "role": "Split Verifier",
                    "status": "killed",
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 200,
                    "completedAtUnixMs": 200
                },
                {
                    "subagentId": "child-post-reply-healed",
                    "parentThreadId": "parent-idle-orphans",
                    "parentToolCallId": "call-child-healed",
                    "childThreadId": "child-post-reply-healed",
                    "role": "Post Reply Healed Child",
                    "status": "running",
                    "startedAtUnixMs": 100,
                    "updatedAtUnixMs": 110
                }
            ],
            "items": [
                {
                    "id": "call-done-sub",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "failed",
                    "streaming": false,
                    "text": "Interrupted before completion; retried in subsequent steps.",
                    "subagentMeta": { "subagentId": "done-sub", "status": "running", "transcriptUri": done_uri }
                },
                {
                    "id": "call-267-split",
                    "kind": "tool",
                    "toolKind": "subagent",
                    "toolName": "invoke_subagent",
                    "status": "failed",
                    "streaming": true,
                    "subagentMeta": { "subagentId": "killed-sub", "status": "running" }
                }
            ]
        }),
        json!({
            "id": "child-settled",
            "revision": "rev-c1",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "idle",
            "parentThreadId": "parent-idle-orphans",
            "items": [{ "id": "a1", "kind": "assistant", "text": "Done", "streaming": false }]
        }),
        json!({
            "id": "child-crashed",
            "revision": "rev-c2",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "running",
            "parentThreadId": "parent-idle-orphans",
            "items": [{ "id": "a2", "kind": "assistant", "text": "Working...", "streaming": true }]
        }),
        json!({
            "id": "child-post-reply-healed",
            "revision": "rev-c3",
            "createdAtUnixMs": 10,
            "updatedAtUnixMs": 20,
            "status": "error",
            "parentThreadId": "parent-idle-orphans",
            "turnFailure": {
                "kind": "processError",
                "exit_code": 1,
                "message": "API error (attempt 5): dial tcp: lookup daily-cloudcode-pa.googleapis.com: no such host"
            },
            "items": [
                { "id": "u3", "kind": "user", "text": "Run task" },
                { "id": "a3", "kind": "assistant", "text": "Completed work.", "streaming": false }
            ]
        }),
    ];
    write_disk_state(&mut conn, &state).unwrap();

    let healed = heal_loaded_threads(&mut state.threads);
    assert!(healed.contains("parent-idle-orphans"));
    assert!(healed.contains("child-crashed"));
    assert!(healed.contains("child-post-reply-healed"));

    let parent = state.threads.iter().find(|t| t["id"] == "parent-idle-orphans").unwrap();
    assert_eq!(parent["swarmState"]["members"][0]["state"], json!("stopped"));
    assert_eq!(parent["subagentRuns"][0]["status"], json!("completed"));
    assert_eq!(parent["subagentRuns"][1]["status"], json!("killed"));
    assert_eq!(parent["subagentRuns"][2]["status"], json!("completed"));
    assert_eq!(parent["subagentRuns"][3]["status"], json!("killed"));
    assert_eq!(parent["subagentRuns"][4]["status"], json!("killed"));
    assert_eq!(parent["subagentRuns"][5]["status"], json!("completed"));
    assert_eq!(parent["items"][0]["status"], json!("completed"));
    assert_eq!(parent["items"][0]["text"], json!(""));
    assert_eq!(parent["items"][0]["subagentMeta"]["status"], json!("completed"));
    assert_eq!(parent["items"][1]["streaming"], json!(false));
    assert_eq!(parent["items"][1]["subagentMeta"]["status"], json!("killed"));
}

#[test]
fn test_dirty_only_thread_snapshot_and_delete() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let mut threads = vec![
        json!({ "id": "t-dirty", "revision": "rev-1", "createdAtUnixMs": 10, "updatedAtUnixMs": 100, "title": "first" }),
        json!({ "id": "t-clean", "revision": "rev-1", "createdAtUnixMs": 20, "updatedAtUnixMs": 200, "title": "untouched" }),
    ];
    let mut rev_cache = ThreadRevCache::new();

    let (dirty_1, ids_1) = collect_dirty_threads(&threads, &rev_cache);
    assert_eq!(dirty_1.len(), 2);
    assert_eq!(ids_1, vec!["t-dirty", "t-clean"]);

    let snap_1 = DirtyDiskSnapshot {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        dirty_threads: dirty_1,
        live_thread_ids: ids_1,
        prepared_threads: Vec::new(),
        prune_absent: true,
        dirty_thread_ids_taken: None,
        structural_dirty_taken: false,
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    let written_1 = write_dirty_disk_state_with_cache(&mut conn, &snap_1, Some(&mut rev_cache)).unwrap();
    assert_eq!(written_1, 2);

    // Mutate only t-dirty; t-clean stays untouched.
    threads[0]["title"] = json!("updated-first");
    threads[0]["revision"] = json!("rev-2");
    threads[0]["updatedAtUnixMs"] = json!(150);

    let (dirty_2, ids_2) = collect_dirty_threads(&threads, &rev_cache);
    assert_eq!(dirty_2.len(), 1);
    assert_eq!(dirty_2[0]["id"], json!("t-dirty"));
    assert_eq!(ids_2, vec!["t-dirty", "t-clean"]);

    let snap_2 = DirtyDiskSnapshot {
        dirty_threads: dirty_2,
        live_thread_ids: ids_2,
        ..snap_1
    };
    let written_2 = write_dirty_disk_state_with_cache(&mut conn, &snap_2, Some(&mut rev_cache)).unwrap();
    assert_eq!(written_2, 1);

    let clean_title: String = conn
        .query_row("SELECT json_extract(data, '$.title') FROM threads WHERE id = 't-clean'", [], |r| r.get(0))
        .unwrap();
    let dirty_title: String = conn
        .query_row("SELECT json_extract(data, '$.title') FROM threads WHERE id = 't-dirty'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(clean_title, "untouched");
    assert_eq!(dirty_title, "updated-first");

    // Delete t-clean and flush; t-clean must be removed while t-dirty remains.
    threads.retain(|t| t["id"] != "t-clean");
    let (dirty_3, ids_3) = collect_dirty_threads(&threads, &rev_cache);
    assert!(dirty_3.is_empty());
    assert_eq!(ids_3, vec!["t-dirty"]);
    let snap_3 = DirtyDiskSnapshot {
        dirty_threads: dirty_3,
        live_thread_ids: ids_3,
        ..snap_2
    };
    let written_3 = write_dirty_disk_state_with_cache(&mut conn, &snap_3, Some(&mut rev_cache)).unwrap();
    assert_eq!(written_3, 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "t-clean"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "t-dirty"), 1);
}

#[test]
fn test_sqlite_pragmas_and_wal_checkpoint() {
    let dir = std::env::temp_dir().join(format!("kite-wal-test-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("test.sqlite");
    let wal_file = PathBuf::from(format!("{}-wal", db_file.display()));

    let conn = Connection::open(&db_file).unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let cache_size: i64 = conn.query_row("PRAGMA cache_size", [], |r| r.get(0)).unwrap();
    assert_eq!(cache_size, -8000);
    let auto_vacuum: i64 = conn.query_row("PRAGMA auto_vacuum", [], |r| r.get(0)).unwrap();
    assert_eq!(auto_vacuum, 2, "fresh DBs must default to INCREMENTAL auto_vacuum");
    let journal_mode: String = conn.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
    assert_eq!(journal_mode.to_ascii_lowercase(), "wal");

    conn.execute(
        "INSERT INTO app_state (key, value) VALUES ('k1', 'v1')",
        [],
    )
    .unwrap();
    let (busy, _log, _checkpointed) =
        checkpoint_wal_on_conn(&conn, Some(&wal_file), true).unwrap();
    assert_eq!(busy, 0);

    drop(conn);
    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn test_daemon_direct_sql_reads_without_stores() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute(
        "INSERT INTO workspaces (id, display_name, folder_path, created_at_unix_ms, last_opened_at_unix_ms, pinned, available, sort_order)
         VALUES ('ws-direct', 'Direct WS', 'C:/repo/direct', 1, 2, 1, 1, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, pinned, sort_order)
         VALUES ('ag-direct', 'Direct Agent', 'claude', 'purpose', 'brief text', 1, 0, 0)",
        [],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
         VALUES ('th-unloaded', '{\"id\":\"th-unloaded\"}', 1, 2)",
        [],
    )
    .unwrap();

    let (workspaces, _paths) = read_workspaces_from_conn(&conn).unwrap();
    assert_eq!(workspaces.len(), 1);
    assert_eq!(workspaces[0].id, "ws-direct");
    assert_eq!(
        read_workspace_path_from_conn(&conn, "ws-direct").as_deref(),
        Some("C:/repo/direct")
    );
    let agents = read_agents_from_conn(&conn).unwrap();
    assert_eq!(agents.len(), 1);
    assert_eq!(agents[0].id, "ag-direct");
    assert_eq!(
        read_agent_by_id_from_conn(&conn, "ag-direct").map(|a| a.brief),
        Some("brief text".to_string())
    );
}

#[test]
fn test_initial_state_moves_into_stores_once() {
    let _: () = initial_state();
    assert!(stores_initialized());
    // Calling initial_state() a second time is an idempotent no-op and all moved stores stay readable.
    let _: () = initial_state();
    assert!(stores_initialized());
    let _ws_len = workspaces().lock().unwrap().len();
    let _ag_len = agents().lock().unwrap().len();
    let _th_len = threads().lock().unwrap().len();
}

#[test]
fn test_seed_routines_have_valid_uuid_and_heal_migrates_legacy_seed() {
    for routine in seed_routines() {
        let id = routine
            .get("id")
            .and_then(Value::as_str)
            .expect("seeded routine must have id");
        assert!(
            uuid::Uuid::parse_str(id).is_ok(),
            "seeded routine id '{id}' must be a valid UUID"
        );
    }

    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    let legacy_id = "r1111111-1111-4111-8111-111111111111";
    conn.execute(
        "INSERT INTO routine_runs (run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error)
         VALUES ('run-legacy-1', ?1, 'c3333333-3333-4333-8333-333333333333', 'schedule', 'succeeded', 100, 200, 'th-1', 'ok', 0, 0, NULL)",
        [legacy_id],
    )
    .unwrap();

    let mut loaded_routines = vec![json!({
        "id": legacy_id,
        "agentId": "c3333333-3333-4333-8333-333333333333",
        "name": "Daily Project Health Check",
        "enabled": true,
    })];
    let mut loaded_notifications = vec![json!({
        "id": "e1111111-1111-4111-8111-111111111111",
        "routineId": legacy_id,
    })];

    let changed = heal_loaded_routines_in_conn(&conn, &mut loaded_routines, &mut loaded_notifications);
    assert!(changed, "legacy non-UUID routine id should be migrated");
    let healed_id = loaded_routines[0]["id"].as_str().unwrap();
    assert_eq!(healed_id, SEEDED_HEALTH_CHECK_ROUTINE_ID);
    assert!(uuid::Uuid::parse_str(healed_id).is_ok());
    assert_eq!(loaded_notifications[0]["routineId"].as_str(), Some(healed_id));

    let migrated_runs: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM routine_runs WHERE routine_id = ?1",
            [healed_id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(migrated_runs, 1);

    let changed_again =
        heal_loaded_routines_in_conn(&conn, &mut loaded_routines, &mut loaded_notifications);
    assert!(!changed_again, "healing legacy routine ids must be idempotent");
}

#[test]
fn test_stub_never_overwrites_full_row_or_gets_pruned_on_persist() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let full_stub_target = json!({
        "id": "th-stubbed",
        "title": "Full Title",
        "status": "idle",
        "provider": "claude",
        "model": "claude-sonnet-4-5",
        "effort": "high",
        "providerOptions": [{ "id": "opt-1" }],
        "workspaceId": "ws-1",
        "profileId": "ag-1",
        "parentThreadId": "parent-0",
        "providerSessionId": "sess-1",
        "archived": false,
        "startedByAgent": true,
        "workingDirectory": "C:/repo",
        "worktreePath": "C:/repo/.wt",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "revision": "rev-1",
        "usage": { "inputTokens": 42 },
        "mode": "fullAccess",
        "permissionMode": "auto",
        "sessionState": "ready",
        "lastActiveAtUnixMs": 200,
        "worktreeBranch": "feat/test",
        "unread": true,
        "subagentRuns": [{
            "subagentId": "sub-1",
            "status": "completed",
            "stepCount": 1,
            "items": [{ "id": "si-1", "kind": "assistant", "text": "sub output" }]
        }],
        "items": [
            { "id": "u1", "kind": "user", "text": "hello" },
            { "id": "a1", "kind": "assistant", "text": "world" }
        ]
    });
    let active_thread = json!({
        "id": "th-active",
        "title": "Active",
        "status": "idle",
        "createdAtUnixMs": 150,
        "updatedAtUnixMs": 250,
        "revision": "rev-2",
        "items": [{ "id": "u2", "kind": "user", "text": "stay full" }]
    });

    let mut rev_cache = ThreadRevCache::new();
    let initial = DiskState {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        threads: vec![full_stub_target.clone(), active_thread.clone()],
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state_with_cache(&mut conn, &initial, Some(&mut rev_cache)).unwrap();

    let stub = to_thread_stub(&full_stub_target);
    assert!(is_thread_stub(&stub));
    assert_eq!(stub["_kiteStub"], json!(true));
    assert_eq!(stub["itemCount"], json!(2));
    assert_eq!(stub["items"], json!([]));
    assert_eq!(
        stub["subagentRuns"][0]
            .get("items")
            .and_then(Value::as_array)
            .map_or(0, Vec::len),
        0
    );
    for key in [
        "id",
        "title",
        "status",
        "provider",
        "model",
        "effort",
        "providerOptions",
        "workspaceId",
        "profileId",
        "parentThreadId",
        "providerSessionId",
        "archived",
        "startedByAgent",
        "workingDirectory",
        "worktreePath",
        "createdAtUnixMs",
        "updatedAtUnixMs",
        "revision",
        "usage",
        "mode",
        "permissionMode",
        "sessionState",
        "lastActiveAtUnixMs",
        "worktreeBranch",
        "unread",
    ] {
        assert_eq!(stub.get(key), full_stub_target.get(key), "stub must preserve {key}");
    }
    // Stubbing an already-stubbed thread must preserve itemCount.
    let stub_again = to_thread_stub(&stub);
    assert_eq!(stub_again["itemCount"], json!(2));

    // Even if a stub is mutated in memory without hydration (or lacks revision), persist must neither
    // overwrite the SQLite row nor prune it.
    let mut mutated_stub = stub.clone();
    mutated_stub["title"] = json!("Must Not Clobber");
    mutated_stub["revision"] = json!("rev-stub-mutated");
    mutated_stub["updatedAtUnixMs"] = json!(999);

    let mut mutated_active = active_thread.clone();
    mutated_active["title"] = json!("Active Updated");
    mutated_active["revision"] = json!("rev-3");
    mutated_active["updatedAtUnixMs"] = json!(350);

    let in_mem = vec![mutated_stub.clone(), mutated_active.clone()];
    let (dirty, live_ids) = collect_dirty_threads(&in_mem, &rev_cache);
    assert_eq!(live_ids, vec!["th-stubbed", "th-active"]);
    assert_eq!(dirty.len(), 1);
    assert_eq!(dirty[0]["id"], json!("th-active"));

    let snap = DirtyDiskSnapshot {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        dirty_threads: dirty,
        live_thread_ids: live_ids,
        prepared_threads: Vec::new(),
        prune_absent: true,
        dirty_thread_ids_taken: None,
        structural_dirty_taken: false,
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 2,
        routines: vec![],
        notifications: vec![],
    };
    let written = write_dirty_disk_state_with_cache(&mut conn, &snap, Some(&mut rev_cache)).unwrap();
    assert_eq!(written, 1);

    // Also verify upsert_threads_into_tx directly skips stubs while collecting live_ids.
    let mut direct_no_cache_state = initial.clone();
    direct_no_cache_state.threads = vec![mutated_stub, mutated_active];
    let written_direct = write_disk_state_with_cache(&mut conn, &direct_no_cache_state, None).unwrap();
    assert_eq!(written_direct, 1);

    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "th-stubbed"), 1);
    let stored = find_thread_from_conn(&conn, "th-stubbed").unwrap();
    assert!(!is_thread_stub(&stored));
    assert_eq!(stored["title"], json!("Full Title"));
    assert_eq!(stored["items"].as_array().unwrap().len(), 2);
    assert_eq!(stored["subagentRuns"][0]["items"].as_array().unwrap().len(), 1);
}

#[test]
fn test_hydrate_thread_restores_full_items_and_clears_stub() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let full = json!({
        "id": "th-hydrate-1",
        "title": "Original",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "revision": "rev-1",
        "items": [
            { "id": "i1", "kind": "user", "text": "one" },
            { "id": "i2", "kind": "assistant", "text": "two" },
            { "id": "i3", "kind": "assistant", "text": "three" }
        ]
    });
    let mut rev_cache = ThreadRevCache::new();
    let state = DiskState {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        threads: vec![full.clone()],
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();

    let mut touched_stub = to_thread_stub(&full);
    touched_stub["title"] = json!("Renamed In Stub");
    touched_stub["updatedAtUnixMs"] = json!(250);
    touched_stub["revision"] = json!("rev-2");

    let mut mem_threads = vec![touched_stub];
    let mut lru = std::collections::VecDeque::new();

    assert!(!hydrate_thread_in_state(
        &mut conn,
        &mut mem_threads,
        &mut lru,
        &mut rev_cache,
        "missing-thread",
    ));
    assert!(hydrate_thread_in_state(
        &mut conn,
        &mut mem_threads,
        &mut lru,
        &mut rev_cache,
        "th-hydrate-1",
    ));
    assert!(!is_thread_stub(&mem_threads[0]));
    assert!(mem_threads[0].get("_kiteStub").is_none());
    assert!(mem_threads[0].get("itemCount").is_none());
    assert_eq!(mem_threads[0]["items"].as_array().unwrap().len(), 3);
    assert_eq!(mem_threads[0]["title"], json!("Renamed In Stub"));
    assert_eq!(mem_threads[0]["updatedAtUnixMs"], json!(250));
    assert_eq!(lru.back().map(String::as_str), Some("th-hydrate-1"));

    // Public hydrate_thread smoke check against global db_connection() and threads().
    struct PublicThreadCleanup {
        id: String,
    }
    impl Drop for PublicThreadCleanup {
        fn drop(&mut self) {
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| json_row_id(t) != Some(self.id.as_str()));
            }
            if let Ok(mut lru) = hydrated_lru().lock() {
                lru.retain(|id| id != &self.id);
            }
            if let Ok(mut revs) = persisted_thread_revs().lock() {
                revs.remove(&self.id);
            }
            if let Ok(conn) = db_connection().lock() {
                let _ = conn.execute("DELETE FROM threads WHERE id = ?1", [&self.id]);
            }
        }
    }

    let pub_tid = format!("th-pub-hydrate-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = PublicThreadCleanup { id: pub_tid.clone() };
    let pub_full = json!({
        "id": pub_tid,
        "title": "Public Hydrate",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "revision": "rev-pub-1",
        "items": [{ "id": "p1", "kind": "user", "text": "hi" }]
    });
    // Ensure PersistStores (and fresh-DB seed migration) are initialized BEFORE inserting `pub_tid`
    // so `load_or_migrate_sqlite` on a fresh temp DB does not prune the test row.
    let _ = threads();
    {
        let conn = db_connection().lock().unwrap();
        conn.execute(
            "INSERT OR REPLACE INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms) VALUES (?1, ?2, 100, 200)",
            params![pub_tid, serde_json::to_string(&pub_full).unwrap()],
        )
        .unwrap();
    }
    {
        let mut list = threads().lock().unwrap();
        list.push(to_thread_stub(&pub_full));
    }

    assert!(!hydrate_thread("nonexistent-public-thread-xyz"));
    assert!(hydrate_thread(&pub_tid));
    let list = threads().lock().unwrap();
    let hydrated = list.iter().find(|t| json_row_id(t) == Some(pub_tid.as_str())).unwrap();
    assert!(!is_thread_stub(hydrated));
    assert!(hydrated.get("_kiteStub").is_none());
    assert_eq!(hydrated["items"].as_array().unwrap().len(), 1);
}

#[test]
fn test_hydrate_lru_flushes_dirty_and_dehydrates_oldest_non_running() {
    assert_eq!(MAX_HYDRATED_THREADS, 10);
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let total_threads = MAX_HYDRATED_THREADS + 2;
    let trigger_idx = MAX_HYDRATED_THREADS + 1;
    let trigger_tid = format!("th-{trigger_idx}");
    let mut full_threads = Vec::new();
    for idx in 1..=total_threads {
        let status = match idx {
            1 => "running",
            2 => "waiting",
            _ => "idle",
        };
        full_threads.push(json!({
            "id": format!("th-{idx}"),
            "title": format!("Thread {idx}"),
            "status": status,
            "createdAtUnixMs": idx as i64 * 10,
            "updatedAtUnixMs": idx as i64 * 100,
            "revision": format!("rev-{idx}-v1"),
            "items": [{ "id": format!("item-{idx}-1"), "kind": "user", "text": format!("msg {idx}") }]
        }));
    }

    let mut rev_cache = ThreadRevCache::new();
    let state = DiskState {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        threads: full_threads.clone(),
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();

    let mut mem_threads: Vec<Value> = full_threads.iter().map(to_thread_stub).collect();
    let mut lru = std::collections::VecDeque::new();

    for idx in 1..=MAX_HYDRATED_THREADS {
        let tid = format!("th-{idx}");
        assert!(hydrate_thread_in_state(&mut conn, &mut mem_threads, &mut lru, &mut rev_cache, &tid));
    }
    assert!(mem_threads.iter().take(MAX_HYDRATED_THREADS).all(|t| !is_thread_stub(t)));

    // Mutate th-3 (oldest idle thread) in memory without calling persist() first.
    {
        let t3 = mem_threads.iter_mut().find(|t| t["id"] == "th-3").unwrap();
        t3["items"].as_array_mut().unwrap().push(json!({
            "id": "item-3-2",
            "kind": "assistant",
            "text": "unsaved reply"
        }));
        t3["revision"] = json!("rev-3-dirty");
        t3["updatedAtUnixMs"] = json!(9999);
    }

    // Hydrate trigger_tid -> exceeds MAX_HYDRATED_THREADS; must skip th-1 (running) & th-2 (waiting),
    // flush dirty th-3 to SQLite, and dehydrate th-3 to a stub.
    assert!(hydrate_thread_in_state(&mut conn, &mut mem_threads, &mut lru, &mut rev_cache, &trigger_tid));

    let t1 = mem_threads.iter().find(|t| t["id"] == "th-1").unwrap();
    let t2 = mem_threads.iter().find(|t| t["id"] == "th-2").unwrap();
    let t3 = mem_threads.iter().find(|t| t["id"] == "th-3").unwrap();
    let t_trig = mem_threads.iter().find(|t| t["id"] == trigger_tid.as_str()).unwrap();
    assert!(!is_thread_stub(t1), "running thread must never be dehydrated");
    assert!(!is_thread_stub(t2), "waiting thread must never be dehydrated");
    assert!(is_thread_stub(t3), "oldest idle thread must be dehydrated beyond MAX_HYDRATED_THREADS");
    assert_eq!(t3["itemCount"], json!(2));
    assert_eq!(t3["items"], json!([]));
    assert!(!is_thread_stub(t_trig));

    let persisted_t3 = find_thread_from_conn(&conn, "th-3").unwrap();
    assert_eq!(persisted_t3["revision"], json!("rev-3-dirty"));
    assert_eq!(persisted_t3["items"].as_array().unwrap().len(), 2);
    assert_eq!(persisted_t3["items"][1]["text"], json!("unsaved reply"));

    // Now dehydrate all idle threads except trigger_tid via dehydrate_idle_threads_in_state.
    let dehydrated = dehydrate_idle_threads_in_state(
        &mut conn,
        &mut mem_threads,
        &mut lru,
        &mut rev_cache,
        &[trigger_tid.as_str()],
    );
    assert_eq!(dehydrated, MAX_HYDRATED_THREADS - 3, "th-4..=MAX should dehydrate while th-1 (running), th-2 (waiting), trigger_tid (keep_ids) stay hydrated");
    assert!(!is_thread_stub(mem_threads.iter().find(|t| t["id"] == "th-1").unwrap()));
    assert!(!is_thread_stub(mem_threads.iter().find(|t| t["id"] == "th-2").unwrap()));
    assert!(!is_thread_stub(mem_threads.iter().find(|t| t["id"] == trigger_tid.as_str()).unwrap()));
    for idx in 3..=MAX_HYDRATED_THREADS {
        assert!(is_thread_stub(
            mem_threads.iter().find(|t| t["id"] == format!("th-{idx}")).unwrap()
        ));
    }
}

#[test]
fn test_dehydrate_excess_idle_threads_keeps_active_and_newest_idle_and_rehydrates_cleanly() {
    assert_eq!(MAX_HYDRATED_THREADS, 10);
    assert_eq!(MAX_IDLE_HYDRATED_THREADS, 4);

    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let total_excess = MAX_IDLE_HYDRATED_THREADS + 4; // 2 active (1, 2) + (MAX_IDLE + 2) idle
    let mut full_threads = Vec::new();
    for idx in 1..=total_excess {
        let status = match idx {
            1 => "running",
            2 => "waiting",
            _ => "idle",
        };
        full_threads.push(json!({
            "id": format!("th-excess-{idx}"),
            "title": format!("Excess Thread {idx}"),
            "status": status,
            "createdAtUnixMs": idx as i64 * 10,
            "updatedAtUnixMs": idx as i64 * 100,
            "revision": format!("rev-ex-{idx}-v1"),
            "items": [{ "id": format!("item-ex-{idx}-1"), "kind": "user", "text": format!("msg {idx}") }]
        }));
    }

    let mut rev_cache = ThreadRevCache::new();
    let state = DiskState {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        threads: full_threads.clone(),
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: Value::Null,
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state_with_cache(&mut conn, &state, Some(&mut rev_cache)).unwrap();

    let mut mem_threads: Vec<Value> = full_threads.iter().map(to_thread_stub).collect();
    let mut lru = std::collections::VecDeque::new();
    for idx in 1..=total_excess {
        let tid = format!("th-excess-{idx}");
        assert!(hydrate_thread_in_state(&mut conn, &mut mem_threads, &mut lru, &mut rev_cache, &tid));
    }

    // Mutate th-excess-3 (oldest idle) in memory without calling persist()
    {
        let t3 = mem_threads.iter_mut().find(|t| t["id"] == "th-excess-3").unwrap();
        t3["items"].as_array_mut().unwrap().push(json!({
            "id": "item-ex-3-2",
            "kind": "assistant",
            "text": "dirty before periodic dehydration"
        }));
        t3["revision"] = json!("rev-ex-3-dirty");
    }

    // (MAX_IDLE + 2) idle hydrated threads exist (3..=total_excess); capping to MAX_IDLE_HYDRATED_THREADS
    // must dehydrate oldest 2 idle threads (3, 4) while keeping running (1), waiting (2),
    // and newest MAX_IDLE_HYDRATED_THREADS idle threads (5..=total_excess) hydrated.
    let dehydrated = dehydrate_excess_idle_threads_in_state(
        &mut conn,
        &mut mem_threads,
        &mut lru,
        &mut rev_cache,
        MAX_IDLE_HYDRATED_THREADS,
    );
    assert_eq!(dehydrated, 2);

    for keep_idx in [1, 2].into_iter().chain(5..=total_excess) {
        let t = mem_threads
            .iter()
            .find(|t| t["id"] == format!("th-excess-{keep_idx}"))
            .unwrap();
        assert!(
            !is_thread_stub(t),
            "thread th-excess-{keep_idx} should remain hydrated"
        );
    }
    for stub_idx in [3, 4] {
        let t = mem_threads
            .iter()
            .find(|t| t["id"] == format!("th-excess-{stub_idx}"))
            .unwrap();
        assert!(
            is_thread_stub(t),
            "thread th-excess-{stub_idx} should be dehydrated"
        );
    }

    // Subsequent pass when already <= MAX_IDLE_HYDRATED_THREADS is a no-op
    assert_eq!(
        dehydrate_excess_idle_threads_in_state(
            &mut conn,
            &mut mem_threads,
            &mut lru,
            &mut rev_cache,
            MAX_IDLE_HYDRATED_THREADS,
        ),
        0
    );

    // Dirty edits on th-excess-3 survived in SQLite and rehydrate cleanly
    assert!(hydrate_thread_in_state(
        &mut conn,
        &mut mem_threads,
        &mut lru,
        &mut rev_cache,
        "th-excess-3"
    ));
    let rehydrated_t3 = mem_threads
        .iter()
        .find(|t| t["id"] == "th-excess-3")
        .unwrap();
    assert!(!is_thread_stub(rehydrated_t3));
    assert_eq!(rehydrated_t3["revision"], json!("rev-ex-3-dirty"));
    assert_eq!(rehydrated_t3["items"].as_array().unwrap().len(), 2);
    assert_eq!(
        rehydrated_t3["items"][1]["text"],
        json!("dirty before periodic dehydration")
    );
}

#[test]
fn test_direct_helpers_do_not_initialize_stores() {
    // Verify isolated _from_conn behavior first.
    let conn_mem = Connection::open_in_memory().unwrap();
    conn_mem.execute_batch(SCHEMA_SQL).unwrap();
    conn_mem.execute(
        "INSERT INTO workspaces (id, display_name, folder_path, created_at_unix_ms, last_opened_at_unix_ms, pinned, available, sort_order)
         VALUES ('ws-m1', 'Mem WS', 'C:/mem/ws', 1, 2, 0, 1, 0)",
        [],
    ).unwrap();
    conn_mem.execute(
        "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
         VALUES ('th-m1', ?1, 1, 2)",
        [serde_json::to_string(&json!({
            "id": "th-m1",
            "title": "Direct Query",
            "updatedAtUnixMs": 2,
            "items": [{ "id": "x1", "kind": "user", "text": "hello" }, { "id": "x2", "kind": "assistant", "text": "world" }]
        })).unwrap()],
    ).unwrap();

    assert_eq!(all_workspace_paths_from_conn(&conn_mem).get("ws-m1").map(String::as_str), Some("C:/mem/ws"));
    assert_eq!(find_thread_from_conn(&conn_mem, "th-m1").unwrap()["items"].as_array().unwrap().len(), 2);
    let mem_summaries = list_threads_summaries_from_conn(&conn_mem);
    assert_eq!(mem_summaries.len(), 1);
    assert!(is_thread_stub(&mem_summaries[0]));
    assert_eq!(mem_summaries[0]["itemCount"], json!(2));

    // Verify public *_direct helpers against db_connection() never touch stores().
    struct DirectDbCleanup {
        ws_id: String,
        th_id: String,
    }
    impl Drop for DirectDbCleanup {
        fn drop(&mut self) {
            if let Ok(conn) = db_connection().lock() {
                let _ = conn.execute("DELETE FROM workspaces WHERE id = ?1", [&self.ws_id]);
                let _ = conn.execute("DELETE FROM threads WHERE id = ?1", [&self.th_id]);
            }
        }
    }

    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let ws_id = format!("ws-direct-no-stores-{suffix}");
    let th_id = format!("th-direct-no-stores-{suffix}");
    let _cleanup = DirectDbCleanup { ws_id: ws_id.clone(), th_id: th_id.clone() };
    {
        let conn = db_connection().lock().unwrap();
        conn.execute(
            "INSERT INTO workspaces (id, display_name, folder_path, created_at_unix_ms, last_opened_at_unix_ms, pinned, available, sort_order)
             VALUES (?1, 'Direct Test WS', 'C:/direct/test', 10, 20, 0, 1, 999)",
            [&ws_id],
        ).unwrap();
        conn.execute(
            "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
             VALUES (?1, ?2, 10, 20)",
            params![
                th_id,
                serde_json::to_string(&json!({
                    "id": th_id,
                    "title": "Daemon Direct Thread",
                    "updatedAtUnixMs": 20,
                    "items": [{ "id": "d1", "kind": "user", "text": "one" }, { "id": "d2", "kind": "assistant", "text": "two" }]
                })).unwrap()
            ],
        ).unwrap();
    }

    reset_test_thread_touched_stores();
    let found = find_thread_direct(&th_id).expect("find_thread_direct must return inserted row");
    assert_eq!(found["items"].as_array().unwrap().len(), 2);

    let summaries = list_threads_direct_summaries();
    let summary = summaries.iter().find(|t| json_row_id(t) == Some(th_id.as_str())).expect("summary present");
    assert!(is_thread_stub(summary));
    assert_eq!(summary["items"], json!([]));
    assert_eq!(summary["itemCount"], json!(2));

    let ws_paths = all_workspace_paths_direct();
    assert_eq!(ws_paths.get(&ws_id).map(String::as_str), Some("C:/direct/test"));

    let ws_list = list_workspaces_direct();
    assert!(ws_list.iter().any(|w| w.id == ws_id));

    assert!(
        !test_thread_touched_stores(),
        "direct SQLite helpers must NEVER call stores() / initialize PersistStores"
    );
}

#[test]
fn test_migrate_compact_legacy_sqlite() {
    struct TempDirCleanup(PathBuf);
    impl Drop for TempDirCleanup {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    let root = std::env::temp_dir().join(format!("kite-compact-test-{}", uuid::Uuid::new_v4().simple()));
    fs::create_dir_all(&root).unwrap();
    let _cleanup = TempDirCleanup(root.clone());

    let db_file = root.join("compact.sqlite");
    let attachments_dir = root.join("chat-attachments");
    let existing_img = root.join("existing-preview.png");
    fs::write(&existing_img, b"existing-png-bytes").unwrap();
    let existing_img_str = existing_img.to_string_lossy().to_string();

    let raw_png_bytes = b"\x89PNG\r\n\x1a\nfake-legacy-image-payload";
    let b64_png = base64::engine::general_purpose::STANDARD.encode(raw_png_bytes);
    let data_url = format!("data:image/png;base64,{b64_png}");

    let mut conn = Connection::open(&db_file).unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute_batch(
        "CREATE TABLE dispatch_audit (
            id TEXT PRIMARY KEY,
            op TEXT NOT NULL,
            address TEXT NOT NULL,
            body TEXT NOT NULL,
            status TEXT NOT NULL,
            submitted INTEGER NOT NULL,
            historical INTEGER NOT NULL,
            sender_name TEXT NOT NULL,
            profile_id TEXT NOT NULL,
            error TEXT,
            created_ms INTEGER NOT NULL,
            thread_id TEXT
        );",
    ).unwrap();

    // Insert 2,050 dispatch_audit rows inside a transaction for speed.
    {
        let tx = conn.transaction().unwrap();
        let mut stmt = tx.prepare(
            "INSERT INTO dispatch_audit (id, op, address, body, status, submitted, historical, sender_name, profile_id, error, created_ms, thread_id)
             VALUES (?1, 'send', 'thread:t1', 'msg', 'ok', 1, 0, 'Agent', '', NULL, ?2, 't1')"
        ).unwrap();
        for i in 1..=2050i64 {
            stmt.execute(params![format!("aud-{i:04}"), i]).unwrap();
        }
        drop(stmt);
        tx.commit().unwrap();
    }

    // Create > 8 MiB of freelist pages so VACUUM runs as part of compaction.
    conn.execute_batch(
        "CREATE TABLE bloat_scratch (payload BLOB);
         INSERT INTO bloat_scratch (payload) VALUES (zeroblob(9 * 1024 * 1024));
         DROP TABLE bloat_scratch;",
    ).unwrap();
    let freelist_before: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0)).unwrap();
    assert!(freelist_before > 0);

    let legacy_thread = json!({
        "id": "th-legacy-compact",
        "title": "Legacy Thread",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "subagentRuns": [
            {
                "subagentId": "sub-child-done",
                "status": "completed",
                "childThreadId": "child-1",
                "items": [
                    { "id": "si-tool", "kind": "tool", "title": "Read file" },
                    { "id": "si-1", "kind": "assistant", "text": "duplicated child item" }
                ]
            },
            {
                "subagentId": "sub-transcript-killed",
                "status": "killed",
                "transcriptUri": "file:///tmp/transcript.jsonl",
                "items": [{ "id": "si-2", "kind": "assistant", "text": "duplicated transcript item" }]
            },
            {
                "subagentId": "sub-still-running",
                "status": "running",
                "childThreadId": "child-2",
                "items": [{ "id": "si-3", "kind": "assistant", "text": "keep while running" }]
            },
            {
                "subagentId": "sub-inline-only",
                "status": "completed",
                "items": [{ "id": "si-4", "kind": "assistant", "text": "keep inline without child or transcript" }]
            }
        ],
        "items": [
            {
                "id": "u1",
                "kind": "user",
                "text": "check attachments",
                "attachments": [
                    {
                        "resourceId": "att-existing",
                        "displayName": "existing-preview.png",
                        "path": existing_img_str,
                        "previewDataUrl": data_url
                    },
                    {
                        "resourceId": "att-inline-only",
                        "displayName": "pasted.png",
                        "previewDataUrl": data_url
                    }
                ]
            }
        ]
    });
    conn.execute(
        "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms) VALUES ('th-legacy-compact', ?1, 100, 200)",
        [serde_json::to_string(&legacy_thread).unwrap()],
    ).unwrap();

    let ran = migrate_compact_legacy_sqlite_with_attachments_dir(&mut conn, &attachments_dir).unwrap();
    assert!(ran, "first compaction must execute");
    assert_eq!(app_value(&conn, "legacy_bloat_compacted_v1"), "1");

    // Verify dispatch_audit trimmed to latest 2,000 rows.
    let audit_count: i64 = conn.query_row("SELECT COUNT(*) FROM dispatch_audit", [], |r| r.get(0)).unwrap();
    assert_eq!(audit_count, 2000);
    let min_created: i64 = conn.query_row("SELECT MIN(created_ms) FROM dispatch_audit", [], |r| r.get(0)).unwrap();
    assert_eq!(min_created, 51);

    // Verify freelist was reclaimed by VACUUM.
    let freelist_after: i64 = conn.query_row("PRAGMA freelist_count", [], |r| r.get(0)).unwrap();
    assert_eq!(freelist_after, 0);

    // Verify subagentRuns and attachments compaction.
    let compacted = find_thread_from_conn(&conn, "th-legacy-compact").unwrap();
    assert_eq!(compacted["subagentRuns"][0]["items"], json!([]));
    assert_eq!(compacted["subagentRuns"][0]["stepCount"], json!(1));
    assert_eq!(compacted["subagentRuns"][1]["items"], json!([]));
    assert_eq!(compacted["subagentRuns"][2]["items"].as_array().unwrap().len(), 1);
    assert_eq!(compacted["subagentRuns"][3]["items"].as_array().unwrap().len(), 1);

    let atts = compacted["items"][0]["attachments"].as_array().unwrap();
    assert!(atts[0].get("previewDataUrl").is_none());
    assert_eq!(atts[0]["path"], json!(existing_img.to_string_lossy().to_string()));

    assert!(atts[1].get("previewDataUrl").is_none());
    let written_path = atts[1]["path"].as_str().expect("externalized path must be set");
    assert!(written_path.ends_with("att-inline-only.png"), "unexpected path: {written_path}");
    assert_eq!(fs::read(written_path).unwrap(), raw_png_bytes);

    // Second run must short-circuit via app_state guard.
    let ran_again = migrate_compact_legacy_sqlite_with_attachments_dir(&mut conn, &attachments_dir).unwrap();
    assert!(!ran_again);
}

#[test]
fn test_prune_abandoned_empty_threads_removes_only_untouched_blanks_and_cleans_grid() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let mut threads = vec![
        // Eligible for pruning: untouched blank general chat, agent chat, empty title
        json!({
            "id": "empty-general",
            "title": "New Chat",
            "status": "idle",
            "items": [],
            "plans": [],
            "subagentRuns": [],
            "pinned": false,
            "startedByAgent": false,
            "sideChat": false,
            "providerSessionId": Value::Null,
            "createdAtUnixMs": 100,
            "updatedAtUnixMs": 100
        }),
        json!({
            "id": "empty-agent",
            "profileId": "ag-1",
            "title": "New Agent Chat",
            "status": "idle",
            "items": [],
            "pinned": false,
            "createdAtUnixMs": 101,
            "updatedAtUnixMs": 101
        }),
        json!({
            "id": "empty-blank-title",
            "title": "   ",
            "status": "idle",
            "items": [],
            "createdAtUnixMs": 102,
            "updatedAtUnixMs": 102
        }),
        // Must be preserved: every protected category
        json!({
            "id": "keep-with-items",
            "title": "New Chat",
            "status": "idle",
            "items": [{ "id": "u1", "kind": "user", "text": "hello" }],
            "createdAtUnixMs": 200,
            "updatedAtUnixMs": 200
        }),
        json!({
            "id": "keep-stub-with-content",
            "title": "New Chat",
            "status": "idle",
            "_kiteStub": true,
            "hasContent": true,
            "itemCount": 2,
            "items": [],
            "createdAtUnixMs": 201,
            "updatedAtUnixMs": 201
        }),
        json!({
            "id": "keep-renamed",
            "title": "Auth refactor notes",
            "status": "idle",
            "items": [],
            "createdAtUnixMs": 202,
            "updatedAtUnixMs": 202
        }),
        json!({
            "id": "keep-pinned",
            "title": "New Chat",
            "status": "idle",
            "pinned": true,
            "items": [],
            "createdAtUnixMs": 203,
            "updatedAtUnixMs": 203
        }),
        json!({
            "id": "keep-archived",
            "title": "New Chat",
            "status": "idle",
            "archivedAtUnixMs": 999,
            "items": [],
            "createdAtUnixMs": 204,
            "updatedAtUnixMs": 204
        }),
        json!({
            "id": "keep-provider-session",
            "title": "New Chat",
            "status": "idle",
            "providerSessionId": "sess-123",
            "items": [],
            "createdAtUnixMs": 205,
            "updatedAtUnixMs": 205
        }),
        json!({
            "id": "keep-queued",
            "title": "New Chat",
            "status": "idle",
            "items": [],
            "queuedRuns": [{ "id": "q1", "text": "run later" }],
            "createdAtUnixMs": 206,
            "updatedAtUnixMs": 206
        }),
        json!({
            "id": "keep-subagent-child",
            "title": "New Chat",
            "status": "idle",
            "parentThreadId": "keep-with-items",
            "items": [],
            "createdAtUnixMs": 207,
            "updatedAtUnixMs": 207
        }),
        json!({
            "id": "keep-swarm",
            "title": "New Chat",
            "status": "idle",
            "swarmId": "swarm-1",
            "items": [],
            "createdAtUnixMs": 208,
            "updatedAtUnixMs": 208
        }),
        json!({
            "id": "keep-routine",
            "title": "New Chat",
            "status": "idle",
            "routineId": "rt-1",
            "items": [],
            "createdAtUnixMs": 209,
            "updatedAtUnixMs": 209
        }),
        json!({
            "id": "keep-started-by-agent",
            "title": "New Chat",
            "status": "idle",
            "startedByAgent": true,
            "items": [],
            "createdAtUnixMs": 210,
            "updatedAtUnixMs": 210
        }),
    ];

    let mut grid = json!({
        "schemaVersion": 2,
        "threadIds": ["empty-general", "keep-with-items"],
        "focusedThreadId": "empty-general",
        "focusedLeafId": "leaf-empty",
        "root": {
            "type": "split",
            "id": "split-1",
            "axis": "vertical",
            "ratios": [0.5, 0.5],
            "children": [
                { "type": "leaf", "id": "leaf-empty", "threadId": "empty-general" },
                { "type": "leaf", "id": "leaf-real", "threadId": "keep-with-items" }
            ]
        }
    });

    let initial_state = DiskState {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        threads: threads.clone(),
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: grid.clone(),
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state(&mut conn, &initial_state).unwrap();

    let pruned = prune_abandoned_empty_threads(&mut threads, &mut grid);
    let pruned_set: std::collections::HashSet<&str> = pruned.iter().map(String::as_str).collect();
    assert_eq!(pruned_set.len(), 3);
    assert!(pruned_set.contains("empty-general"));
    assert!(pruned_set.contains("empty-agent"));
    assert!(pruned_set.contains("empty-blank-title"));
    assert_eq!(threads.len(), 11);

    // Split tree collapsed to surviving leaf and focus moved off pruned empty thread.
    assert_eq!(grid["threadIds"], json!(["keep-with-items"]));
    assert_eq!(grid["focusedThreadId"], json!("keep-with-items"));
    assert_eq!(grid["focusedLeafId"], json!("leaf-real"));
    assert_eq!(grid["root"]["type"], json!("leaf"));
    assert_eq!(grid["root"]["id"], json!("leaf-real"));
    assert_eq!(grid["root"]["threadId"], json!("keep-with-items"));

    // Persisting cleaned state deletes pruned rows from SQLite + FTS while keeping survivors.
    let cleaned_state = DiskState {
        threads,
        grid,
        ..initial_state
    };
    write_disk_state(&mut conn, &cleaned_state).unwrap();
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "empty-general"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "empty-agent"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "empty-blank-title"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM thread_search_fts WHERE thread_id = ?1", "empty-general"), 0);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "keep-with-items"), 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "keep-renamed"), 1);
    assert_eq!(count_where(&conn, "SELECT COUNT(*) FROM threads WHERE id = ?1", "keep-pinned"), 1);

    // Pruning a grid whose only thread was removed clears root and focus cleanly.
    let mut only_empty = vec![json!({
        "id": "only-empty",
        "title": "New Chat",
        "status": "idle",
        "items": []
    })];
    let mut only_empty_grid = json!({
        "schemaVersion": 2,
        "threadIds": ["only-empty"],
        "focusedThreadId": "only-empty",
        "focusedLeafId": "leaf-1",
        "root": { "type": "leaf", "id": "leaf-1", "threadId": "only-empty" }
    });
    let pruned_only = prune_abandoned_empty_threads(&mut only_empty, &mut only_empty_grid);
    assert_eq!(pruned_only, vec!["only-empty".to_string()]);
    assert_eq!(only_empty_grid["threadIds"], json!([]));
    assert!(only_empty_grid["focusedThreadId"].is_null());
    assert!(only_empty_grid["focusedLeafId"].is_null());
    assert!(only_empty_grid["root"].is_null());
}

#[test]
fn resolve_dock_owner_thread_id_walks_subagent_swarm_and_side_chat_ancestry() {
    let mut map: std::collections::HashMap<String, Value> = std::collections::HashMap::new();
    map.insert(
        "root-user".to_string(),
        json!({
            "id": "root-user",
            "startedByAgent": false,
            "sideChat": false,
            "parentThreadId": Value::Null,
        }),
    );
    map.insert(
        "subagent-browser".to_string(),
        json!({
            "id": "subagent-browser",
            "startedByAgent": true,
            "sideChat": true,
            "parentThreadId": "root-user",
            "subagentRole": "browser",
        }),
    );
    map.insert(
        "nested-grandchild".to_string(),
        json!({
            "id": "nested-grandchild",
            "startedByAgent": true,
            "parentThreadId": "subagent-browser",
        }),
    );
    map.insert(
        "swarm-worker".to_string(),
        json!({
            "id": "swarm-worker",
            "startedByAgent": true,
            "swarmParentThreadId": "root-user",
            "swarmMemberName": "qa-browser",
        }),
    );
    map.insert(
        "side-chat".to_string(),
        json!({
            "id": "side-chat",
            "startedByAgent": false,
            "sideChat": true,
            "parentThreadId": "root-user",
        }),
    );
    map.insert(
        "visible-user-child".to_string(),
        json!({
            "id": "visible-user-child",
            "startedByAgent": false,
            "sideChat": false,
            "parentThreadId": "root-user",
        }),
    );
    map.insert(
        "cycle-a".to_string(),
        json!({
            "id": "cycle-a",
            "startedByAgent": true,
            "parentThreadId": "cycle-b",
        }),
    );
    map.insert(
        "cycle-b".to_string(),
        json!({
            "id": "cycle-b",
            "startedByAgent": true,
            "parentThreadId": "cycle-a",
        }),
    );

    let resolve = |tid: &str| resolve_dock_owner_thread_id_with(tid, |id| map.get(id).cloned());

    assert_eq!(resolve("subagent-browser"), "root-user");
    assert_eq!(resolve("thread:subagent-browser"), "root-user");
    assert_eq!(resolve("nested-grandchild"), "root-user");
    assert_eq!(resolve("swarm-worker"), "root-user");
    assert_eq!(resolve("side-chat"), "root-user");

    // Top-level, visible user child, and unknown synthetic threads stay untouched.
    assert_eq!(resolve("root-user"), "root-user");
    assert_eq!(resolve("visible-user-child"), "visible-user-child");
    assert_eq!(resolve("thread-bg-synthetic"), "thread-bg-synthetic");

    // Cycles terminate safely without infinite loops.
    assert_eq!(resolve("cycle-a"), "cycle-b");
}

#[test]
fn test_migrate_agents_routines_full_access_v1() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    conn.execute(
        "INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, pinned, sort_order, default_mode)
         VALUES ('ag-ro', 'Ship Guard', 'antigravity', 'Audit', 'Audit', 100, 0, 0, 'acceptEdits'),
                ('ag-null', 'Legacy Agent', 'antigravity', 'Run', 'Run', 100, 0, 1, NULL)",
        [],
    )
    .unwrap();

    conn.execute(
        "INSERT INTO routines (id, data, enabled, last_run_at_unix_ms) VALUES
         ('rt-ro', ?1, 1, NULL),
         ('rt-wait', ?2, 1, NULL)",
        params![
            serde_json::to_string(&json!({
                "id": "rt-ro",
                "agentId": "ag-ro",
                "routineMode": "look_around",
                "permissionMode": "readOnly"
            }))
            .unwrap(),
            serde_json::to_string(&json!({
                "id": "rt-wait",
                "agentId": "ag-ro",
                "permissionMode": "auto",
                "lastRunStatus": "waiting_approval",
                "pendingApprovalItemId": "item-stale"
            }))
            .unwrap()
        ],
    )
    .unwrap();

    conn.execute(
        "INSERT INTO routine_runs (run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, thread_id)
         VALUES ('run-wait', 'rt-wait', 'ag-ro', 'on_git_commit', 'waiting_approval', 500, 'th-idle-agent')",
        [],
    )
    .unwrap();

    conn.execute(
        "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms) VALUES
         ('th-idle-agent', ?1, 100, 200),
         ('th-run-agent', ?2, 100, 200),
         ('th-user-chat', ?3, 100, 200)",
        params![
            serde_json::to_string(&json!({
                "id": "th-idle-agent",
                "profileId": "ag-ro",
                "routineId": "rt-ro",
                "status": "idle",
                "mode": "readOnly"
            }))
            .unwrap(),
            serde_json::to_string(&json!({
                "id": "th-run-agent",
                "profileId": "ag-ro",
                "status": "running",
                "mode": "acceptEdits"
            }))
            .unwrap(),
            serde_json::to_string(&json!({
                "id": "th-user-chat",
                "status": "idle",
                "mode": "readOnly"
            }))
            .unwrap()
        ],
    )
    .unwrap();

    let ran = migrate_agents_routines_full_access_v1(&mut conn).unwrap();
    assert!(ran, "first migration run should execute");
    assert_eq!(app_value(&conn, AGENTS_ROUTINES_FULL_ACCESS_MIGRATED_KEY), "1");

    let ag_ro_mode: String = conn
        .query_row("SELECT default_mode FROM agents WHERE id = 'ag-ro'", [], |r| r.get(0))
        .unwrap();
    let ag_null_mode: String = conn
        .query_row("SELECT default_mode FROM agents WHERE id = 'ag-null'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(ag_ro_mode, "fullAccess");
    assert_eq!(ag_null_mode, "fullAccess");

    let rt_ro_json: Value = serde_json::from_str(
        &conn
            .query_row("SELECT data FROM routines WHERE id = 'rt-ro'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
    )
    .unwrap();
    assert_eq!(rt_ro_json["permissionMode"], "fullAccess");

    let rt_wait_json: Value = serde_json::from_str(
        &conn
            .query_row("SELECT data FROM routines WHERE id = 'rt-wait'", [], |r| {
                r.get::<_, String>(0)
            })
            .unwrap(),
    )
    .unwrap();
    assert_eq!(rt_wait_json["permissionMode"], "fullAccess");
    assert_eq!(rt_wait_json["lastRunStatus"], Value::Null);
    assert_eq!(rt_wait_json["pendingApprovalItemId"], Value::Null);

    let run_status: String = conn
        .query_row(
            "SELECT status FROM routine_runs WHERE run_id = 'run-wait'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(run_status, "canceled");

    let th_idle = find_thread_from_conn(&conn, "th-idle-agent").unwrap();
    let th_run = find_thread_from_conn(&conn, "th-run-agent").unwrap();
    let th_user = find_thread_from_conn(&conn, "th-user-chat").unwrap();
    assert_eq!(th_idle["mode"], "fullAccess");
    assert_eq!(th_run["mode"], "acceptEdits", "active running thread should not be rewritten mid-turn");
    assert_eq!(th_user["mode"], "readOnly", "non-agent user chat should stay untouched");

    // User subsequently flips agent back to readOnly; second startup migration must be a no-op.
    conn.execute("UPDATE agents SET default_mode = 'readOnly' WHERE id = 'ag-ro'", [])
        .unwrap();
    let ran_again = migrate_agents_routines_full_access_v1(&mut conn).unwrap();
    assert!(!ran_again);
    let preserved_ro: String = conn
        .query_row("SELECT default_mode FROM agents WHERE id = 'ag-ro'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(preserved_ro, "readOnly");
}

fn build_synthetic_bench_thread(id: &str, item_count: usize) -> Value {
    let mut items = Vec::with_capacity(item_count);
    for idx in 0..item_count {
        let kind = match idx % 4 {
            0 => "user",
            1 => "tool",
            2 => "command",
            _ => "assistant",
        };
        let payload = format!(
            "Synthetic turn #{idx} touching `src/components/views/chat/SingleThreadPane.tsx` and `src-tauri/src/persist.rs` with payload {}",
            "x".repeat(if kind == "tool" || kind == "command" { 1800 } else { 420 })
        );
        items.push(json!({
            "id": format!("{id}-item-{idx}"),
            "kind": kind,
            "title": format!("Step {idx}"),
            "status": "completed",
            "streaming": false,
            "text": payload,
            "detail": if kind == "tool" { format!("diff --git a/src/file_{idx}.ts b/src/file_{idx}.ts\n+const v = {idx};") } else { String::new() },
            "createdAtUnixMs": 1_700_000_000_000i64 + (idx as i64) * 1000,
        }));
    }
    json!({
        "schemaVersion": 1,
        "revision": format!("{:064x}", item_count + 1),
        "id": id,
        "profileId": Value::Null,
        "provider": "antigravity",
        "providerSessionId": Value::Null,
        "title": format!("Bench Thread {item_count}"),
        "items": items,
        "plans": [],
        "mode": "fullAccess",
        "plan": false,
        "model": "claude-sonnet-4-5",
        "providerOptions": [],
        "status": "idle",
        "unread": false,
        "usage": { "inputTokens": item_count * 120, "outputTokens": item_count * 45, "costUsd": 0.01 },
        "workspaceId": "ws-bench",
        "pinned": false,
        "pendingApproval": Value::Null,
        "parentThreadId": Value::Null,
        "parentToolCallId": Value::Null,
        "startedByAgent": false,
        "sideChat": false,
        "subagentRole": Value::Null,
        "workspaceMode": Value::Null,
        "swarmId": Value::Null,
        "swarmMemberName": Value::Null,
        "subagentRuns": [],
        "swarmState": Value::Null,
        "availableCommands": [],
        "createdAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_050_000i64
    })
}

fn bench_stats_ms(samples: &mut [f64]) -> Value {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let n = samples.len();
    let median = if n == 0 {
        0.0
    } else if n % 2 == 1 {
        samples[n / 2]
    } else {
        (samples[n / 2 - 1] + samples[n / 2]) / 2.0
    };
    let p95_idx = (((n as f64) * 0.95).ceil() as usize).saturating_sub(1);
    let p95 = samples.get(p95_idx.min(n.saturating_sub(1))).copied().unwrap_or(0.0);
    let min = samples.first().copied().unwrap_or(0.0);
    let max = samples.last().copied().unwrap_or(0.0);
    json!({
        "trials": n,
        "medianMs": (median * 1000.0).round() / 1000.0,
        "p95Ms": (p95 * 1000.0).round() / 1000.0,
        "minMs": (min * 1000.0).round() / 1000.0,
        "maxMs": (max * 1000.0).round() / 1000.0,
    })
}

#[test]
fn fluidity_bench_suite() {
    use std::sync::{Arc, Mutex as StdMutex};
    use std::time::Instant;

    let full_bench = std::env::var("KITE_FLUIDITY_BENCH").as_deref() == Ok("1");
    let trials: usize = if full_bench { 7 } else { 1 };

    let dir = std::env::temp_dir().join(format!(
        "kite-fluidity-bench-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("bench.sqlite");

    let mut writer_conn = Connection::open(&db_file).unwrap();
    configure_sqlite_pragmas(&writer_conn).unwrap();
    writer_conn.execute_batch(SCHEMA_SQL).unwrap();

    let th_small = build_synthetic_bench_thread("th-bench-20", 20);
    let th_med = build_synthetic_bench_thread("th-bench-150", 150);
    let th_large = build_synthetic_bench_thread("th-bench-800", 800);
    let mut seed_threads = vec![th_small.clone(), th_med.clone(), th_large.clone()];
    for i in 0..40 {
        seed_threads.push(build_synthetic_bench_thread(&format!("th-extra-{i}"), 12));
    }

    let state = DiskState {
        workspaces: vec![Workspace {
            id: "ws-bench".into(),
            display_name: "Bench WS".into(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 2,
            pinned: false,
            available: true,
        }],
        paths: HashMap::from([("ws-bench".into(), dir.to_string_lossy().to_string())]),
        agents: vec![],
        threads: seed_threads.clone(),
        last_provider: "antigravity".into(),
        last_model: None,
        last_effort: None,
        grid: json!({ "threadIds": ["th-bench-20"], "focusedThreadId": "th-bench-20" }),
        revision: 10,
        routines: vec![],
        notifications: vec![],
    };
    write_disk_state(&mut writer_conn, &state).unwrap();

    let mut cold_20 = Vec::with_capacity(trials);
    let mut cold_150 = Vec::with_capacity(trials);
    let mut cold_800 = Vec::with_capacity(trials);
    let mut cold_800_tail50 = Vec::with_capacity(trials);
    let mut read_under_write = Vec::with_capacity(trials);
    let mut read_under_write_wal_pool = Vec::with_capacity(trials);
    let mut total_payload_bytes_800 = 0usize;
    let mut total_payload_bytes_800_tail50 = 0usize;
    let mut errors = 0usize;

    let read_conn = persist_pool::open_read_only_wal_conn(&db_file).unwrap();

    // Alternating A/B trials for cold load (A: full 800-item IPC vs B: tailLimit=50 IPC)
    for _ in 0..trials {
        for (tid, bucket, expected_len) in [
            ("th-bench-20", &mut cold_20, 20usize),
            ("th-bench-150", &mut cold_150, 150usize),
            ("th-bench-800", &mut cold_800, 800usize),
        ] {
            let t0 = Instant::now();
            let loaded = find_thread_from_conn(&writer_conn, tid);
            if let Some(mut val) = loaded {
                crate::chat::threads::hydrate_thread_binding(&mut val);
                let projected = crate::chat::subagents::project_thread_for_ipc(val);
                let bytes = serde_json::to_vec(&projected).unwrap_or_default();
                if tid == "th-bench-800" {
                    total_payload_bytes_800 = bytes.len();
                }
                let count = projected
                    .get("items")
                    .and_then(Value::as_array)
                    .map_or(0, Vec::len);
                if count != expected_len || bytes.is_empty() {
                    errors += 1;
                }
            } else {
                errors += 1;
            }
            bucket.push(t0.elapsed().as_secs_f64() * 1000.0);
        }

        // B: Tail-first load (tailLimit=50) via WAL read-only connection
        let t_tail = Instant::now();
        let loaded_tail = find_thread_from_conn(&read_conn, "th-bench-800");
        if let Some(mut val) = loaded_tail {
            crate::chat::threads::hydrate_thread_binding(&mut val);
            let projected = crate::chat::subagents::project_thread_for_ipc(val);
            let projected = crate::chat::thread_cache::apply_tail_slice(projected, Some(50), None);
            let bytes = serde_json::to_vec(&projected).unwrap_or_default();
            total_payload_bytes_800_tail50 = bytes.len();
            let count = projected
                .get("items")
                .and_then(Value::as_array)
                .map_or(0, Vec::len);
            if count != 50 || projected["hasEarlierItems"] != json!(true) || bytes.is_empty() {
                errors += 1;
            }
        } else {
            errors += 1;
        }
        cold_800_tail50.push(t_tail.elapsed().as_secs_f64() * 1000.0);
    }

    // Alternating A/B read-under-write contention:
    // A = single shared Mutex<Connection>, B = dedicated SQLite WAL read-only connection.
    let shared_conn = Arc::new(StdMutex::new(writer_conn));
    for trial_idx in 0..trials {
        // Trial A: single writer mutex blocks reader
        {
            let writer_arc = Arc::clone(&shared_conn);
            let mut write_state = state.clone();
            write_state.revision = 20 + trial_idx as u64 * 2;
            write_state.grid = json!({ "threadIds": ["th-bench-800"], "focusedThreadId": "th-bench-800", "seq": trial_idx * 2 });
            let handle = std::thread::spawn(move || {
                let mut guard = writer_arc.lock().unwrap();
                let _ = write_disk_state(&mut guard, &write_state);
                let _ = checkpoint_wal_on_conn(&guard, None, false);
            });
            std::thread::sleep(std::time::Duration::from_millis(2));
            let t0 = Instant::now();
            let read_ok = {
                let guard = shared_conn.lock().unwrap();
                find_thread_from_conn(&guard, "th-bench-150").is_some()
            };
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let _ = handle.join();
            if !read_ok {
                errors += 1;
            }
            read_under_write.push(elapsed_ms);
        }

        // Trial B: dedicated WAL read-only connection reads concurrently without waiting for writer mutex
        {
            let writer_arc = Arc::clone(&shared_conn);
            let mut write_state = state.clone();
            write_state.revision = 21 + trial_idx as u64 * 2;
            write_state.grid = json!({ "threadIds": ["th-bench-800"], "focusedThreadId": "th-bench-800", "seq": trial_idx * 2 + 1 });
            let handle = std::thread::spawn(move || {
                let mut guard = writer_arc.lock().unwrap();
                let _ = write_disk_state(&mut guard, &write_state);
                let _ = checkpoint_wal_on_conn(&guard, None, false);
            });
            std::thread::sleep(std::time::Duration::from_millis(2));
            let t0 = Instant::now();
            let read_ok = find_thread_from_conn(&read_conn, "th-bench-150").is_some();
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let _ = handle.join();
            if !read_ok {
                errors += 1;
            }
            read_under_write_wal_pool.push(elapsed_ms);
        }
    }
    drop(read_conn);
    drop(shared_conn);

    assert_eq!(errors, 0, "fluidity bench must produce zero errors");
    if full_bench {
        let report = json!({
            "mode": if cfg!(debug_assertions) { "debug" } else { "release" },
            "errors": errors,
            "payloadBytes800": total_payload_bytes_800,
            "payloadBytes800Tail50": total_payload_bytes_800_tail50,
            "metrics": {
                "sqlite_cold_load_20": bench_stats_ms(&mut cold_20),
                "sqlite_cold_load_150": bench_stats_ms(&mut cold_150),
                "sqlite_cold_load_800": bench_stats_ms(&mut cold_800),
                "sqlite_cold_load_800_tail50": bench_stats_ms(&mut cold_800_tail50),
                "sqlite_read_under_write_single_mutex": bench_stats_ms(&mut read_under_write),
                "sqlite_read_under_write_wal_pool": bench_stats_ms(&mut read_under_write_wal_pool),
            }
        });
        println!("FLUIDITY_RUST_BENCH_JSON:{report}");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

fn build_runtime_bench_thread(id: &str, item_count: usize, tool_text_bytes: usize, updated_at: i64) -> Value {
    let mut items = Vec::with_capacity(item_count);
    let big_tool_text = if tool_text_bytes > 0 { "t".repeat(tool_text_bytes) } else { String::new() };
    for idx in 0..item_count {
        let kind = match idx % 4 {
            0 => "user",
            1 => "tool",
            2 => "command",
            _ => "assistant",
        };
        let is_tool = kind == "tool";
        let text = if is_tool && tool_text_bytes > 0 {
            format!("Tool #{idx} output")
        } else {
            format!("Turn #{idx} concise content for runtime fluidity benchmark.")
        };
        let mut item = json!({
            "id": format!("{id}-item-{idx}"),
            "kind": kind,
            "title": format!("Step {idx}"),
            "status": "completed",
            "streaming": false,
            "text": text,
            "detail": "",
            "createdAtUnixMs": 1_700_000_000_000i64 + (idx as i64) * 1000,
        });
        if is_tool && !big_tool_text.is_empty() {
            item["toolText"] = Value::String(big_tool_text.clone());
        }
        items.push(item);
    }
    json!({
        "schemaVersion": 1,
        "revision": format!("{:064x}", updated_at as u64),
        "id": id,
        "profileId": Value::Null,
        "provider": "antigravity",
        "providerSessionId": Value::Null,
        "title": format!("Runtime Bench Thread {id}"),
        "items": items,
        "plans": [],
        "mode": "fullAccess",
        "plan": false,
        "model": "claude-sonnet-4-5",
        "providerOptions": [],
        "status": "idle",
        "unread": false,
        "usage": { "inputTokens": item_count * 120, "outputTokens": item_count * 45, "costUsd": 0.01 },
        "workspaceId": "ws-rt-bench",
        "pinned": false,
        "pendingApproval": Value::Null,
        "parentThreadId": Value::Null,
        "parentToolCallId": Value::Null,
        "startedByAgent": false,
        "sideChat": false,
        "subagentRole": Value::Null,
        "workspaceMode": Value::Null,
        "swarmId": Value::Null,
        "swarmMemberName": Value::Null,
        "subagentRuns": [],
        "swarmState": Value::Null,
        "availableCommands": [],
        "createdAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": updated_at
    })
}

fn explain_query_plan(conn: &Connection, sql: &str) -> Vec<String> {
    let Ok(mut stmt) = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")) else {
        return vec!["ERROR: failed to prepare EXPLAIN QUERY PLAN".to_string()];
    };
    let Ok(rows) = stmt.query_map([], |row| {
        let detail: String = row.get(3)?;
        Ok(detail)
    }) else {
        return vec!["ERROR: failed to query EXPLAIN QUERY PLAN".to_string()];
    };
    rows.flatten().collect()
}

#[test]
fn runtime_fluidity_rust_bench_suite() {
    use std::time::Instant;

    let full_bench = std::env::var("KITE_FLUIDITY_BENCH").as_deref() == Ok("1");
    let trials: usize = if full_bench { 7 } else { 1 };
    let expected_threads: usize = if full_bench { 400 } else { 12 };
    let delta_item_count: usize = if full_bench { 400 } else { 40 };
    let delta_ticks: usize = if full_bench { 20 } else { 3 };

    let dir = std::env::temp_dir().join(format!(
        "kite-runtime-fluidity-bench-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("runtime-bench.sqlite");

    let mut writer_conn = Connection::open(&db_file).unwrap();
    configure_sqlite_pragmas(&writer_conn).unwrap();
    writer_conn.execute_batch(SCHEMA_SQL).unwrap();

    let mut seed_threads = Vec::with_capacity(expected_threads);
    let base_ts = 1_700_000_000_000i64;
    if full_bench {
        // 300x15 small, 85x80 medium (4KB toolText on tool items), 15x250 large (25KB toolText on tool items)
        for i in 0..300 {
            seed_threads.push(build_runtime_bench_thread(&format!("th-rt-s-{i}"), 15, 0, base_ts + i as i64));
        }
        for i in 0..85 {
            seed_threads.push(build_runtime_bench_thread(&format!("th-rt-m-{i}"), 80, 4096, base_ts + 300 + i as i64));
        }
        for i in 0..15 {
            seed_threads.push(build_runtime_bench_thread(&format!("th-rt-l-{i}"), 250, 25_600, base_ts + 385 + i as i64));
        }
    } else {
        for i in 0..expected_threads {
            seed_threads.push(build_runtime_bench_thread(&format!("th-rt-smoke-{i}"), 12, 256, base_ts + i as i64));
        }
    }

    let mut state = DiskState {
        workspaces: vec![Workspace {
            id: "ws-rt-bench".into(),
            display_name: "Runtime Bench WS".into(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 2,
            pinned: false,
            available: true,
        }],
        paths: HashMap::from([("ws-rt-bench".into(), dir.to_string_lossy().to_string())]),
        agents: vec![],
        threads: seed_threads,
        last_provider: "antigravity".into(),
        last_model: None,
        last_effort: None,
        grid: json!({ "threadIds": [], "focusedThreadId": Value::Null }),
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };

    let mut rev_cache = ThreadRevCache::new();
    let initial_written = write_disk_state_with_cache(&mut writer_conn, &state, Some(&mut rev_cache)).unwrap();
    assert_eq!(initial_written, expected_threads, "initial seed should persist all threads");
    let _ = checkpoint_wal_on_conn(&writer_conn, None, true);
    let db_bytes = std::fs::metadata(&db_file).map(|m| m.len()).unwrap_or(0);

    let summaries_plan = explain_query_plan(
        &writer_conn,
        "SELECT data FROM threads ORDER BY updated_at_unix_ms ASC",
    );

    let mut errors = 0usize;
    let mut summaries_samples = Vec::with_capacity(trials);
    let mut summaries_row_count = 0usize;
    for _ in 0..trials {
        let t0 = Instant::now();
        let rows = list_threads_summaries_from_conn(&writer_conn);
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        summaries_row_count = rows.len();
        if summaries_row_count != expected_threads {
            errors += 1;
        }
        std::hint::black_box(&rows);
        summaries_samples.push(elapsed_ms);
    }

    let mut single_save_samples = Vec::with_capacity(trials);
    let dirty_idx = if full_bench { 300 } else { 0 };
    for trial in 0..trials {
        let new_rev = format!("{:064x}", 100_000 + trial as u64);
        let new_ts = base_ts + 10_000 + trial as i64;
        state.revision = 100 + trial as u64;
        if let Some(obj) = state.threads[dirty_idx].as_object_mut() {
            obj.insert("revision".to_string(), Value::String(new_rev));
            obj.insert("updatedAtUnixMs".to_string(), json!(new_ts));
            if let Some(items) = obj.get_mut("items").and_then(Value::as_array_mut) {
                if let Some(last) = items.last_mut().and_then(Value::as_object_mut) {
                    last.insert("text".to_string(), json!(format!("Updated tick {trial}")));
                }
            }
        }
        let t0 = Instant::now();
        let written = write_disk_state_with_cache(&mut writer_conn, &state, Some(&mut rev_cache)).unwrap_or(0);
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        if written != 1 {
            errors += 1;
        }
        single_save_samples.push(elapsed_ms);
    }

    let mut delta_samples = Vec::with_capacity(trials);
    let mut delta_emitted_total = 0usize;
    let base_items: Vec<Value> = (0..delta_item_count)
        .map(|i| {
            json!({
                "id": format!("step-{i}"),
                "kind": if i % 2 == 0 { "tool" } else { "reasoning" },
                "title": format!("Step {i}"),
                "status": "completed",
                "text": "x".repeat(512),
                "toolText": if i % 4 == 0 { "y".repeat(2048) } else { String::new() },
            })
        })
        .collect();
    let expected_delta_per_trial = delta_item_count + (delta_ticks - 1);
    for trial in 0..trials {
        let mut items = base_items.clone();
        let sub_id = format!("bench-sub-{trial}");
        let mut trial_deltas = 0usize;
        let t0 = Instant::now();
        for tick in 0..delta_ticks {
            if tick > 0 {
                if let Some(last) = items.last_mut().and_then(Value::as_object_mut) {
                    last.insert("text".to_string(), json!(format!("streaming tick {tick} {}", "z".repeat(512))));
                }
            }
            let settled = tick + 1 == delta_ticks;
            let delta = crate::chat::subagents::delta_step_items_for_bench("th-rt-bench", &sub_id, &items, settled);
            trial_deltas += delta.len();
            std::hint::black_box(&delta);
        }
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        delta_emitted_total = trial_deltas;
        if trial_deltas != expected_delta_per_trial {
            errors += 1;
        }
        delta_samples.push(elapsed_ms);
    }

    drop(writer_conn);
    assert_eq!(errors, 0, "runtime fluidity rust bench must produce zero errors");

    if full_bench {
        let report = json!({
            "mode": if cfg!(debug_assertions) { "debug" } else { "release" },
            "errors": errors,
            "threadCount": expected_threads,
            "dbBytes": db_bytes,
            "summariesRowCount": summaries_row_count,
            "summariesExplainQueryPlan": summaries_plan,
            "deltaItemCount": delta_item_count,
            "deltaTicks": delta_ticks,
            "deltaEmittedPerTrial": delta_emitted_total,
            "metrics": {
                "list_threads_summaries_400": bench_stats_ms(&mut summaries_samples),
                "single_dirty_thread_save_400": bench_stats_ms(&mut single_save_samples),
                "delta_step_items_400x20": bench_stats_ms(&mut delta_samples),
            }
        });
        println!("RUNTIME_FLUIDITY_RUST_BENCH_JSON:{report}");
    }

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_summary_json_migration_backfill_and_index_plan() {
    let conn = Connection::open_in_memory().unwrap();
    // Simulate legacy schema before summary_json, idx_threads_updated_at, and thread_blobs.
    conn.execute_batch(
        "CREATE TABLE threads (
            id TEXT PRIMARY KEY,
            data TEXT NOT NULL,
            created_at_unix_ms INTEGER NOT NULL,
            updated_at_unix_ms INTEGER NOT NULL
        );",
    )
    .unwrap();
    for (idx, updated) in [(1, 300i64), (2, 100i64), (3, 200i64)] {
        let th = json!({
            "id": format!("th-leg-{idx}"),
            "title": format!("Legacy {idx}"),
            "status": "idle",
            "createdAtUnixMs": 100,
            "updatedAtUnixMs": updated,
            "items": [{ "id": format!("it-{idx}"), "kind": "assistant", "text": "hello" }],
        });
        conn.execute(
            "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms) VALUES (?1, ?2, ?3, ?4)",
            params![format!("th-leg-{idx}"), serde_json::to_string(&th).unwrap(), 100i64, updated],
        )
        .unwrap();
    }

    // Migration must be idempotent.
    persist_blobs::ensure_threads_summary_and_blobs_schema(&conn).unwrap();
    persist_blobs::ensure_threads_summary_and_blobs_schema(&conn).unwrap();

    // Verify EXPLAIN QUERY PLAN uses idx_threads_updated_at with zero TEMP B-TREE.
    let mut plan_stmt = conn
        .prepare(
            "EXPLAIN QUERY PLAN
             SELECT summary_json, CASE WHEN summary_json IS NULL OR summary_json = '' THEN data ELSE NULL END
             FROM threads ORDER BY updated_at_unix_ms ASC",
        )
        .unwrap();
    let plan_details: Vec<String> = plan_stmt
        .query_map([], |row| row.get::<_, String>(3))
        .unwrap()
        .flatten()
        .collect();
    let plan_joined = plan_details.join(" | ");
    assert!(
        plan_joined.contains("idx_threads_updated_at"),
        "expected idx_threads_updated_at in plan, got: {plan_joined}"
    );
    assert!(
        !plan_joined.to_ascii_uppercase().contains("TEMP B-TREE"),
        "expected zero TEMP B-TREE in plan, got: {plan_joined}"
    );
    drop(plan_stmt);

    // First call emits all stubs and backfills summary_json lazily.
    let summaries = list_threads_summaries_from_conn(&conn);
    assert_eq!(summaries.len(), 3);
    assert_eq!(summaries[0]["id"], "th-leg-2");
    assert_eq!(summaries[1]["id"], "th-leg-3");
    assert_eq!(summaries[2]["id"], "th-leg-1");
    for s in &summaries {
        assert_eq!(s["_kiteStub"], true);
        assert_eq!(s["items"], json!([]));
        assert_eq!(s["itemCount"], 1);
    }

    let backfilled_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM threads WHERE summary_json IS NOT NULL AND summary_json != ''",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(backfilled_count, 3);
}

#[test]
fn test_cold_blob_offload_and_hydrate_lossless_roundtrip() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let big_tool_text = "A".repeat(COLD_BLOB_THRESHOLD_BYTES + 10_000);
    let big_diff = format!("@@ -1,1 +1,1 @@\n+{}", "D".repeat(COLD_BLOB_THRESHOLD_BYTES + 5_000));

    // Active running threads must NOT be offloaded.
    let mut running_thread = json!({
        "id": "th-running-no-offload",
        "status": "running",
        "items": [{ "id": "i1", "toolText": big_tool_text }]
    });
    assert_eq!(
        offload_large_thread_blobs(&conn, &mut running_thread).unwrap(),
        0
    );

    // Settled thread with duplicate toolText across main items + subagentRuns.
    let mut settled = json!({
        "id": "th-blob-rt",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "items": [
            { "id": "i1", "toolText": big_tool_text, "diff": big_diff },
            { "id": "i2", "toolText": "small" }
        ],
        "subagentRuns": [
            { "subagentId": "sub-1", "items": [{ "id": "si1", "toolText": big_tool_text }] }
        ]
    });
    let offloaded = offload_large_thread_blobs(&conn, &mut settled).unwrap();
    assert_eq!(offloaded, 3);
    assert!(settled["items"][0]["toolText"]
        .as_str()
        .is_some_and(|s| s.starts_with(BLOB_REF_PREFIX)));
    assert!(settled["items"][0]["diff"]
        .as_str()
        .is_some_and(|s| s.starts_with(BLOB_REF_PREFIX)));
    assert_eq!(settled["items"][1]["toolText"], "small");

    // Content-addressed deduplication: 3 offloaded fields -> 2 distinct blob rows.
    let blob_rows: i64 = conn
        .query_row("SELECT COUNT(*) FROM thread_blobs", [], |r| r.get(0))
        .unwrap();
    assert_eq!(blob_rows, 2);

    // Persist compact row and verify transparent hydration via find_thread_from_conn.
    let serialized = serde_json::to_string(&settled).unwrap();
    let summary_json = serde_json::to_string(&to_thread_stub(&settled)).unwrap();
    conn.execute(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params!["th-blob-rt", serialized, summary_json, 100i64, 200i64],
    )
    .unwrap();

    let loaded = find_thread_from_conn(&conn, "th-blob-rt").expect("thread should load");
    assert_eq!(loaded["items"][0]["toolText"].as_str(), Some(big_tool_text.as_str()));
    assert_eq!(loaded["items"][0]["diff"].as_str(), Some(big_diff.as_str()));
    assert_eq!(
        loaded["subagentRuns"][0]["items"][0]["toolText"].as_str(),
        Some(big_tool_text.as_str())
    );

    // Missing blob row must fall back gracefully without panicking.
    let mut missing = json!({
        "id": "th-missing-blob",
        "status": "idle",
        "items": [{ "id": "i1", "toolText": format!("{BLOB_REF_PREFIX}{}", "f".repeat(64)) }]
    });
    assert_eq!(hydrate_thread_blobs(&conn, &mut missing), 0);
}

#[test]
fn test_prepared_thread_row_and_dirty_thread_ids_preserves_domains() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    // Seed a non-thread domain row to verify thread-only writes never clobber it.
    conn.execute(
        "INSERT INTO routines (id, data, enabled, last_run_at_unix_ms) VALUES ('rt-keep', '{\"id\":\"rt-keep\"}', 1, NULL)",
        [],
    )
    .unwrap();

    let th = json!({
        "id": "th-prep-1",
        "title": "Prepared Row",
        "status": "idle",
        "revision": "rev-1",
        "createdAtUnixMs": 10,
        "updatedAtUnixMs": 20,
        "items": [{ "id": "m1", "kind": "user", "text": "hello world" }]
    });
    let prepared = prepare_thread_rows(&[th]);
    assert_eq!(prepared.len(), 1);
    let parsed_summary: Value = serde_json::from_str(&prepared[0].summary_json).unwrap();
    assert_eq!(parsed_summary["_kiteStub"], true);
    assert_eq!(parsed_summary["items"], json!([]));
    assert_eq!(parsed_summary["itemCount"], 1);

    let tx = conn.transaction().unwrap();
    let count = upsert_prepared_threads_into_tx(&tx, &prepared, None).unwrap();
    tx.commit().unwrap();
    assert_eq!(count, 1);

    let stored_summary: String = conn
        .query_row(
            "SELECT summary_json FROM threads WHERE id = 'th-prep-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(!stored_summary.is_empty());

    let routine_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM routines WHERE id = 'rt-keep'", [], |r| r.get(0))
        .unwrap();
    assert_eq!(routine_count, 1);

    // Clear structural flag, mark a single thread ID dirty, and verify targeted take.
    let _ = persist_pool::take_dirty_thread_ids();
    mark_thread_dirty("th-prep-1");
    let (ids_opt, structural) = persist_pool::take_dirty_thread_ids();
    assert!(!structural);
    assert_eq!(ids_opt.as_ref().map(|s| s.contains("th-prep-1")), Some(true));
}

#[test]
fn test_cold_blob_compaction_cursor_advances_past_unoffloadable_large_threads() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    persist_blobs::reset_cold_compaction_cursor_for_test();

    // Thread 1 (older, updated_at=100): >64 KB made of many small 4 KB items (0 blobs >8 KB threshold).
    let small_chunk = "s".repeat(4_000);
    let many_small_items: Vec<Value> = (0..30)
        .map(|i| json!({ "id": format!("sm-{i}"), "kind": "tool", "toolText": small_chunk }))
        .collect();
    let th_small_chunks = json!({
        "id": "th-unoffloadable-big",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 100,
        "items": many_small_items
    });
    let raw1 = serde_json::to_string(&th_small_chunks).unwrap();
    assert!(raw1.len() > 65_536);
    conn.execute(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params!["th-unoffloadable-big", raw1, "{}", 100i64, 100i64],
    )
    .unwrap();

    // Thread 2 (newer, updated_at=200): >1 MB with a single 1.1 MB toolText blob.
    let huge_blob = "B".repeat(1_150_000);
    let th_blob = json!({
        "id": "th-offloadable-big",
        "status": "idle",
        "createdAtUnixMs": 200,
        "updatedAtUnixMs": 200,
        "items": [{ "id": "bg-1", "kind": "tool", "toolText": huge_blob }]
    });
    let raw2 = serde_json::to_string(&th_blob).unwrap();
    assert!(raw2.len() > 1_048_576);
    conn.execute(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params!["th-offloadable-big", raw2, "{}", 200i64, 200i64],
    )
    .unwrap();

    // Batch 1 (limit=1) visits th-unoffloadable-big (0 offloaded) and advances cursor past it.
    let pass1 = persist_blobs::run_background_cold_blob_compaction_on_conn(&conn, 1);
    assert_eq!(pass1, 0);

    // Batch 2 (limit=1) must NOT starve on th-unoffloadable-big; it reaches th-offloadable-big!
    let pass2 = persist_blobs::run_background_cold_blob_compaction_on_conn(&conn, 1);
    assert_eq!(pass2, 1);

    let loaded = find_thread_from_conn(&conn, "th-offloadable-big").expect("should hydrate");
    assert_eq!(loaded["items"][0]["toolText"].as_str(), Some(huge_blob.as_str()));
    persist_blobs::reset_cold_compaction_cursor_for_test();
}

#[test]
fn test_v2_allowlist_stub_strips_heavy_fields_and_upgrades_streaming_startup_rows() {
    let mut conn = Connection::open_in_memory().unwrap();
    configure_sqlite_pragmas(&conn).unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let heavy_thread = json!({
        "id": "th-heavy-v2",
        "title": "Heavy Thread",
        "status": "idle",
        "provider": "antigravity",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "revision": "rev-heavy-1",
        "availableCommands": (0..100).map(|i| json!({ "name": format!("cmd-{i}"), "description": "x".repeat(120) })).collect::<Vec<_>>(),
        "actionLedger": (0..50).map(|i| json!({ "id": format!("act-{i}"), "payload": "y".repeat(200) })).collect::<Vec<_>>(),
        "swarmState": { "goal": "big swarm", "members": ["a", "b"] },
        "plans": [{ "id": "p1", "title": "Plan" }],
        "queuedRuns": [{ "id": "q1", "prompt": "queued" }],
        "subagentRuns": [
            { "subagentId": "sub-done", "status": "completed", "prompt": "z".repeat(4000), "items": [{ "id": "s1", "text": "done" }] },
            { "subagentId": "sub-live", "status": "running", "prompt": "w".repeat(400), "items": [{ "id": "s2", "text": "working" }] }
        ],
        "items": [
            { "id": "u1", "kind": "user", "text": "hello" },
            { "id": "a1", "kind": "assistant", "text": "world" }
        ]
    });

    let stub = to_thread_stub(&heavy_thread);
    assert_eq!(stub["_kiteStub"], json!(true));
    assert_eq!(stub["_kiteStubVersion"], json!(THREAD_STUB_VERSION));
    assert!(stub.get("availableCommands").is_none(), "stub must strip availableCommands");
    assert!(stub.get("actionLedger").is_none(), "stub must strip actionLedger");
    assert!(stub.get("swarmState").is_none(), "stub must strip swarmState");
    assert!(stub.get("plans").is_none(), "stub must strip plans");
    assert!(stub.get("queuedRuns").is_none(), "stub must strip queuedRuns");
    assert_eq!(stub["hasSwarmState"], json!(true));
    assert_eq!(stub["hasPlans"], json!(true));
    assert_eq!(stub["hasQueuedRuns"], json!(true));
    assert_eq!(stub["subagentCount"], json!(2));
    assert_eq!(stub["itemCount"], json!(2));
    // Only live/non-terminal subagent runs stay in the stub (with items stripped and prompt clipped).
    let runs = stub["subagentRuns"].as_array().expect("live run preserved");
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0]["subagentId"], json!("sub-live"));
    assert_eq!(runs[0]["items"], json!([]));
    assert!(runs[0]["prompt"].as_str().unwrap().chars().count() <= 121);
    // Stub stays compact (< 1 KB) despite >25 KB heavy metadata on the source thread.
    let stub_json = serde_json::to_string(&stub).unwrap();
    assert!(stub_json.len() < 1024, "v2 stub should stay < 1 KB, got {}", stub_json.len());

    // Simulate legacy v1 bloated summary_json in SQLite and verify streaming upgrade to v2.
    conn.execute(
        "INSERT INTO threads (id, data, summary_json, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![
            "th-heavy-v2",
            serde_json::to_string(&heavy_thread).unwrap(),
            "{\"id\":\"th-heavy-v2\",\"_kiteStub\":true,\"availableCommands\":[1,2,3]}",
            100i64,
            200i64
        ],
    )
    .unwrap();

    let loaded_stubs = persist_blobs::load_startup_thread_stubs_from_conn(&mut conn);
    assert_eq!(loaded_stubs.len(), 1);
    assert_eq!(loaded_stubs[0]["_kiteStubVersion"], json!(2));
    assert!(loaded_stubs[0].get("availableCommands").is_none());

    let persisted_summary: String = conn
        .query_row("SELECT summary_json FROM threads WHERE id = 'th-heavy-v2'", [], |r| r.get(0))
        .unwrap();
    assert!(persisted_summary.contains("\"_kiteStubVersion\":2"));
    assert!(!persisted_summary.contains("availableCommands"));

    // Verify covering index plan avoids scanning threads.data overflow pages.
    persist_blobs::ensure_threads_summary_and_blobs_schema(&conn).unwrap();
    let cover_plan = explain_query_plan(
        &conn,
        "SELECT id, summary_json FROM threads ORDER BY updated_at_unix_ms ASC",
    )
    .join(" | ");
    assert!(
        cover_plan.contains("COVERING INDEX idx_threads_updated_summary"),
        "expected covering index plan, got: {cover_plan}"
    );
}

#[test]
fn test_cold_blob_gzip_compression_and_legacy_uncompressed_compat() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let big_text = "repeated assistant transcript paragraph with structured diagnostics.\n".repeat(400);
    assert!(big_text.len() > COLD_BLOB_THRESHOLD_BYTES);

    let mut settled = json!({
        "id": "th-gz-1",
        "status": "idle",
        "items": [
            { "id": "a1", "kind": "assistant", "text": big_text, "detail": "d".repeat(COLD_BLOB_THRESHOLD_BYTES + 2048) }
        ]
    });
    let offloaded = offload_large_thread_blobs(&conn, &mut settled).unwrap();
    assert_eq!(offloaded, 2);

    // Verify stored blob is gzip-compressed and significantly smaller than raw UTF-8.
    let stored_bytes: Vec<u8> = conn
        .query_row("SELECT content FROM thread_blobs ORDER BY byte_len DESC LIMIT 1", [], |r| r.get(0))
        .unwrap();
    assert!(stored_bytes.len() >= 2 && stored_bytes[0] == 0x1f && stored_bytes[1] == 0x8b);
    assert!(stored_bytes.len() < big_text.len() / 4);

    // Insert a legacy uncompressed UTF-8 blob and verify transparent backwards-compatible hydrate.
    let legacy_raw = "legacy plain utf8 blob payload".repeat(400);
    let legacy_hash = "0".repeat(64);
    conn.execute(
        "INSERT INTO thread_blobs (hash, content, byte_len, created_at_unix_ms) VALUES (?1, ?2, ?3, 1)",
        params![legacy_hash, legacy_raw.as_bytes(), legacy_raw.len() as i64],
    )
    .unwrap();
    settled["items"].as_array_mut().unwrap().push(json!({
        "id": "a2",
        "kind": "tool",
        "toolText": format!("{BLOB_REF_PREFIX}{legacy_hash}")
    }));

    let hydrated = hydrate_thread_blobs(&conn, &mut settled);
    assert_eq!(hydrated, 3);
    assert_eq!(settled["items"][0]["text"].as_str(), Some(big_text.as_str()));
    assert_eq!(settled["items"][1]["toolText"].as_str(), Some(legacy_raw.as_str()));
}

#[test]
fn agent_provenance_roundtrips_in_conn_and_cache() {
    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute(
        "INSERT INTO agents (id, name, engine, purpose, created_at_unix_ms, pinned, sort_order)
         VALUES (?1, 'Tester', 'claude-code', 'Check provenance', 1, 0, 0)",
        params!["prov-conn-1"],
    )
    .unwrap();

    assert_eq!(
        get_agent_provenance_in_conn(&conn, "prov-conn-1"),
        AgentProvenance::default()
    );

    let prov = AgentProvenance {
        template_id: Some("  ship-guard  ".to_string()),
        template_version: Some(2),
        reconciled_contract_version: Some(2),
    };
    let updated = set_agent_provenance_in_conn(&conn, "prov-conn-1", &prov).unwrap();
    assert_eq!(updated, 1);

    let loaded = get_agent_provenance_in_conn(&conn, "prov-conn-1");
    assert_eq!(loaded.template_id.as_deref(), Some("ship-guard"));
    assert_eq!(loaded.template_version, Some(2));
    assert_eq!(loaded.reconciled_contract_version, Some(2));

    let mem_id = format!("mem-only-prov-{}", uuid::Uuid::new_v4());
    set_agent_provenance(&mem_id, &loaded).unwrap();
    assert_eq!(get_agent_provenance(&mem_id), loaded);

    set_agent_provenance(&mem_id, &AgentProvenance::default()).unwrap();
    assert_eq!(get_agent_provenance(&mem_id), AgentProvenance::default());
}

#[test]
fn seed_baseline_is_argos_only_and_purge_preserves_custom_rows() {
    let seeded = seed_agents();
    assert_eq!(seeded.len(), 1);
    assert_eq!(seeded[0].id, ARGOS_PRIMARY_AGENT_ID);
    assert_eq!(seeded[0].name, "Argos");
    let routines = seed_routines();
    assert_eq!(routines[0]["agentId"].as_str(), Some(ARGOS_PRIMARY_AGENT_ID));

    let conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();
    conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, memory_budget, reflection_mode) VALUES (?1, 'Orion', 'antigravity', 'Autonomous software engineering and code analysis assistant', 'Autonomous software engineering and code analysis assistant', ?2, 2200, 'ask')", params![LEGACY_SEEDED_ORION_AGENT_ID, LEGACY_SEEDED_CREATED_AT_UNIX_MS]).unwrap();
    conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms, memory_budget, reflection_mode) VALUES (?1, 'Claude Code', 'claude-code', 'Anthropic Claude coding agent in terminal', 'Custom brief', ?2, 2200, 'ask')", params![LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID, LEGACY_SEEDED_CREATED_AT_UNIX_MS]).unwrap();
    conn.execute("INSERT INTO agents (id, name, engine, purpose, brief, created_at_unix_ms) VALUES ('custom-1', 'Builder', 'codex', 'Custom', 'Custom', 1)", []).unwrap();
    assert_eq!(purge_untouched_legacy_seeded_agents_in_conn(&conn).unwrap(), 1);
    let remaining: Vec<String> = conn.prepare("SELECT id FROM agents ORDER BY id").unwrap().query_map([], |r| r.get(0)).unwrap().map(Result::unwrap).collect();
    assert_eq!(remaining, vec!["custom-1".to_string(), LEGACY_SEEDED_CLAUDE_CODE_AGENT_ID.to_string()]);
}




