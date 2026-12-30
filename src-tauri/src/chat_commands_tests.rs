use super::*;
use super::threads_cmd::{resolve_initial_provider, ARCHIVE_RETENTION_MS};
use crate::chat::threads::blank_thread;
use crate::chat::{
    archived_at_ms, create_thread, history, live_turns, remove_thread, TurnRun,
};
use crate::persist::threads;
use serde_json::{json, Value};

#[test]
fn test_live_chat_runs_and_approval() {
    let thread_id = "test-thread-uuid-1111-2222-333344445555";
    let run_id = "test-run-uuid-1111-2222-333344445555";
    let run = TurnRun {
        revision: "rev1".into(),
        events: Vec::new(),
        next_sequence: 1,
        assistant_id: "ast1".into(),
        assistant_text: "Thinking about the task...".into(),
        child: None,
        stdin: None,
        closing: false,
        finished: false,
        started_at_ms: 1234567890,
        finished_at_ms: None,
        routine_id: None,
        delivered_through: 0,
        file_baselines: Default::default(),
    };
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.insert(run_id.into(), run);
        live.by_thread.insert(thread_id.into(), run_id.into());
    }

    let runs = turns_cmd::list_live_chat_runs(None);
    assert!(!runs.is_empty());
    let found = runs.iter().find(|r| r["threadId"] == thread_id).expect("run found");
    assert_eq!(found["runId"], run_id);
    assert_eq!(found["nextSequence"], 1);
    assert_eq!(found["line"], "Thinking about the task...");
    assert_eq!(found["startedAtUnixMs"], 1234567890);
    assert_eq!(found["needsYou"], false);

    // Test responding to approval
    let resp = turns_cmd::respond_chat_approval(Some(json!({
        "request": {
            "threadId": thread_id,
            "runId": run_id,
            "requestId": "req1",
            "decision": "approve"
        }
    })));
    assert_eq!(resp["pendingApproval"], Value::Null);

    // Clean up
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(run_id);
        live.by_thread.remove(thread_id);
    }
    crate::chat::remove_thread(thread_id);
}

struct RemoveThread(String);

impl Drop for RemoveThread {
    fn drop(&mut self) {
        let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            remove_thread(&self.0);
        }));
    }
}

#[test]
fn archived_chat_is_hidden_then_restored_and_purged() {
    let created = create_thread(None, "Archive Probe", "claude", None);
    let thread_id = created.get("id").and_then(|value| value.as_str()).unwrap().to_string();
    let _cleanup = RemoveThread(thread_id.clone());

    let archived = threads_cmd::archive_chat_thread(Some(json!({ "threadId": thread_id })));
    assert_eq!(archived["deleted"], json!(true));
    let live = archived["history"]["summaries"].as_array().unwrap();
    assert!(live.iter().all(|row| row["id"] != thread_id));
    assert!(history(None)["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["id"] != thread_id));

    let listed = threads_cmd::list_archived_chats(Some(json!({ "profileId": Value::Null })));
    let row = listed.iter().find(|row| row["id"] == thread_id).expect("archived summary");
    assert_eq!(row["schemaVersion"], 1);
    assert_eq!(row["title"], "Archive Probe");
    assert_eq!(row["profileId"], Value::Null);
    let archived_at = row["archivedAtUnixMs"].as_i64().expect("archivedAtUnixMs");
    assert_eq!(row["expiresAtUnixMs"].as_i64().unwrap() - archived_at, ARCHIVE_RETENTION_MS);
    assert_eq!(row["revision"].as_str().map(|text| text.len()), Some(64));
    let stored = threads().lock().unwrap().iter().any(|thread| {
        thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str())
            && archived_at_ms(thread) == Some(archived_at)
    });
    assert!(stored, "archived thread stays stored");

    let restored = threads_cmd::restore_archived_chat(Some(json!({ "threadId": thread_id })));
    assert!(restored.is_null());
    assert!(history(None)["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|row| row["id"] == thread_id));
    assert!(threads_cmd::list_archived_chats(Some(json!({ "profileId": Value::Null })))
        .iter()
        .all(|row| row["id"] != thread_id));

    threads_cmd::archive_chat_thread(Some(json!({ "threadId": thread_id })));
    let purged = threads_cmd::purge_archived_chat(Some(json!({ "threadId": thread_id })));
    assert!(purged.is_null());
    assert!(threads_cmd::list_archived_chats(Some(json!({ "profileId": Value::Null })))
        .iter()
        .all(|row| row["id"] != thread_id));
    let gone = threads()
        .lock()
        .unwrap()
        .iter()
        .all(|thread| thread.get("id").and_then(|value| value.as_str()) != Some(thread_id.as_str()));
    assert!(gone);
}

#[test]
fn requested_provider_wins_over_agent_engine() {
    assert_eq!(
        resolve_initial_provider(Some("claude"), Some("codex")),
        "claude"
    );
}

#[test]
fn agent_engine_provider_applies_without_requested_provider() {
    assert_eq!(resolve_initial_provider(None, Some("codex")), "codex");
    assert_eq!(
        resolve_initial_provider(None, Some("claude-code")),
        "claude"
    );
}

#[test]
fn unknown_requested_provider_falls_back_to_agent_engine() {
    assert_eq!(
        resolve_initial_provider(Some("not-a-provider"), Some("gemini")),
        "gemini"
    );
}

#[test]
fn missing_agent_engine_falls_back_to_antigravity() {
    assert_eq!(resolve_initial_provider(None, None), "antigravity");
    assert_eq!(
        resolve_initial_provider(Some("not-a-provider"), None),
        "antigravity"
    );
}

#[test]
fn test_get_chat_session_status_command() {
    let missing = turns_cmd::get_chat_session_status(None);
    assert!(missing.get("error").is_some());

    let unknown = turns_cmd::get_chat_session_status(Some(json!({ "threadId": "non-existent-thread-xyz" })));
    assert_eq!(unknown["state"], "closed");
    assert_eq!(unknown["isWarm"], false);
    assert_eq!(unknown["hasResumeHandle"], false);
}

#[test]
fn thread_persists_subagent_and_swarm_metadata_and_serves_detail_commands() {
    use crate::chat::threads::{blank_thread, create_thread, summary_of, THREAD_FIELD_NAMES};

    let sample = blank_thread("blank-subagent-check", None, "Check", "claude", None);
    for key in [
        "parentThreadId",
        "parentToolCallId",
        "startedByAgent",
        "sideChat",
        "subagentRole",
        "workspaceMode",
        "swarmId",
        "swarmMemberName",
        "subagentRuns",
        "swarmState",
    ] {
        assert!(THREAD_FIELD_NAMES.contains(&key), "missing {key} in THREAD_FIELD_NAMES");
        assert!(sample.get(key).is_some(), "missing {key} in blank_thread");
    }

    let parent = create_thread(None, "Parent Thread", "claude", None);
    let parent_id = parent["id"].as_str().unwrap().to_string();
    let _cleanup_parent = RemoveThread(parent_id.clone());

    let child = create_thread(None, "Child Subagent", "grok", None);
    let child_id = child["id"].as_str().unwrap().to_string();
    let _cleanup_child = RemoveThread(child_id.clone());

    {
        let mut all = threads().lock().unwrap();
        if let Some(ch) = all.iter_mut().find(|t| t["id"] == child_id) {
            ch["parentThreadId"] = json!(parent_id);
            ch["parentToolCallId"] = json!("call_sub_1");
            ch["startedByAgent"] = json!(true);
            ch["subagentRole"] = json!("Code Reviewer");
            ch["workspaceMode"] = json!("share");
            ch["swarmId"] = json!("swarm_1");
            ch["swarmMemberName"] = json!("reviewer");
            ch["items"] = json!([{
                "id": "step_1",
                "kind": "tool",
                "title": "Read main.rs",
                "status": "completed",
                "text": "ok",
                "streaming": false,
                "exitCode": Value::Null,
                "createdAtUnixMs": 1,
                "attachments": []
            }]);
        }
        if let Some(p) = all.iter_mut().find(|t| t["id"] == parent_id) {
            p["subagentRuns"] = json!([{
                "subagentId": "sub_1",
                "parentThreadId": parent_id,
                "parentToolCallId": "call_sub_1",
                "role": "Code Reviewer",
                "provider": "grok",
                "model": "grok-mini",
                "workspaceMode": "share",
                "status": "running",
                "childThreadId": child_id,
                "stepCount": 1,
                "items": [],
                "startedAtUnixMs": 100,
                "updatedAtUnixMs": 100
            }]);
            p["swarmState"] = json!({
                "swarmId": "swarm_1",
                "title": "Audit Swarm",
                "coordinatorModel": "claude-opus-4-6",
                "members": [{
                    "name": "reviewer",
                    "role": "Code Reviewer",
                    "provider": "grok",
                    "model": "grok-mini",
                    "workspaceMode": "share",
                    "state": "working",
                    "channels": ["main"],
                    "childThreadId": child_id
                }],
                "posts": [{
                    "seq": 1,
                    "author": "coordinator",
                    "channel": "main",
                    "text": "@reviewer check src-tauri",
                    "mentions": ["@reviewer"],
                    "createdAtUnixMs": 100
                }],
                "channels": [{ "name": "main", "archived": false }]
            });
        }
    }

    let child_snap = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == child_id)
        .cloned()
        .unwrap();
    let child_summary = summary_of(&child_snap).expect("summary_of");
    assert_eq!(child_summary["parentThreadId"], parent_id);
    assert_eq!(child_summary["startedByAgent"], true);
    assert_eq!(child_summary["swarmMemberName"], "reviewer");

    let parent_snap = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == parent_id)
        .cloned()
        .unwrap();
    let parent_summary = summary_of(&parent_snap).expect("parent summary_of");
    let active_subs = parent_summary["activeSubagents"].as_array().expect("activeSubagents array");
    assert_eq!(active_subs.len(), 1);
    assert_eq!(active_subs[0]["subagentId"], "sub_1");
    assert_eq!(active_subs[0]["role"], "Code Reviewer");

    let detail = subagents_ui::get_thread_subagent_detail(Some(json!({
        "threadId": parent_id,
        "subagentId": "sub_1"
    })));
    assert_eq!(detail["subagentId"], "sub_1");
    assert_eq!(detail["items"].as_array().map(|a| a.len()), Some(1));

    let swarm = subagents_ui::get_thread_swarm_state(Some(json!({ "threadId": parent_id })));
    assert_eq!(swarm["title"], "Audit Swarm");
    assert_eq!(swarm["members"][0]["name"], "reviewer");

    // Verify async command wrapper roundtrips cleanly too.
    let detail_async = tauri::async_runtime::block_on(get_thread_subagent_detail(Some(json!({
        "threadId": parent_id,
        "subagentId": "sub_1"
    }))));
    assert_eq!(detail_async["subagentId"], "sub_1");
}

#[test]
fn interactive_subagent_and_swarm_ui_commands_drive_lifecycle() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let parent_id = format!("chat-cmd-ui-parent-{suffix}");
    let child_id = format!("chat-cmd-ui-child-{suffix}");
    let worker_id = format!("chat-cmd-ui-worker-{suffix}");
    let scratch = std::env::temp_dir().join(format!("kite-ui-cmd-{suffix}"));
    let _ = std::fs::create_dir_all(&scratch);
    struct UiCmdCleanup {
        ids: Vec<String>,
        dir: std::path::PathBuf,
    }
    impl Drop for UiCmdCleanup {
        fn drop(&mut self) {
            for id in &self.ids {
                crate::dispatch_wire::protocol::clear_thread_killed(id);
            }
            if let Ok(mut all) = threads().lock() {
                all.retain(|t| {
                    let id = t.get("id").and_then(Value::as_str).unwrap_or("");
                    !self.ids.iter().any(|x| x == id)
                });
            }
            let _ = std::fs::remove_dir_all(&self.dir);
        }
    }
    let _cleanup = UiCmdCleanup {
        ids: vec![parent_id.clone(), child_id.clone(), worker_id.clone()],
        dir: scratch.clone(),
    };
    {
        let mut all = threads().lock().unwrap();
        let mut parent = blank_thread(&parent_id, None, "Coordinator", "antigravity", None);
        parent["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
        parent["subagentRuns"] = json!([{
            "subagentId": "sub_ui_1",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_ui_1",
            "role": "Grok Verifier",
            "provider": "grok",
            "model": "grok-3-mini",
            "workspaceMode": "inherit",
            "status": "running",
            "childThreadId": child_id,
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100
        }]);
        parent["items"] = json!([{
            "id": "call_ui_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "Task",
            "title": "Grok Verifier",
            "status": "running"
        }]);
        all.push(parent);
        all.push(blank_thread(&child_id, None, "Child", "grok", None));
        let mut worker = blank_thread(&worker_id, None, "Worker", "grok", None);
        worker["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
        worker["swarmParentThreadId"] = json!(parent_id);
        worker["swarmMemberName"] = json!("analyst");
        worker["status"] = json!("error");
        all.push(worker);
    }

    // Seed swarm state cleanly
    let seeded = subagents_ui::swarm_post_from_ui(Some(json!({
        "threadId": parent_id,
        "channel": "main",
        "message": "Initial board note"
    })));
    assert_eq!(seeded["ok"], true);
    assert_eq!(seeded["swarmState"]["posts"].as_array().unwrap().len(), 1);

    // Register a stopped member directly on the swarm state so UI switch & kill can operate
    {
        let mut all = threads().lock().unwrap();
        let p = all.iter_mut().find(|t| t["id"] == parent_id).unwrap();
        p["swarmState"]["members"] = json!([{
            "name": "analyst",
            "role": "Analyst",
            "provider": "grok",
            "model": "grok-3-mini",
            "workspaceMode": "inherit",
            "state": "stopped",
            "channels": ["main"],
            "childThreadId": worker_id,
            "subagentId": worker_id
        }]);
    }

    // Stop active subagent run from UI
    let stopped = subagents_ui::stop_subagent_run(Some(json!({
        "threadId": parent_id,
        "subagentId": "sub_ui_1"
    })));
    assert_eq!(stopped["ok"], true);
    assert_eq!(stopped["run"]["status"], "killed");

    // Empty message on send_subagent_message must error cleanly
    let bad_send = subagents_ui::send_subagent_message(Some(json!({
        "threadId": parent_id,
        "subagentId": "sub_ui_1",
        "message": "   "
    })));
    assert!(bad_send.get("error").is_some());

    // Invalid provider on switch errors cleanly
    let bad_switch = subagents_ui::swarm_switch_worker_model(Some(json!({
        "threadId": parent_id,
        "name": "analyst",
        "provider": "not-a-provider",
        "model": "foo"
    })));
    assert!(bad_switch.get("error").is_some());

    let bad_kill = subagents_ui::swarm_kill_worker_from_ui(Some(json!({
        "threadId": parent_id,
        "name": "missing-member"
    })));
    assert!(bad_kill.get("error").is_some());

    let killed = subagents_ui::swarm_kill_worker_from_ui(Some(json!({
        "threadId": parent_id,
        "name": "analyst"
    })));
    assert_eq!(killed["ok"], true);
    assert_eq!(killed["swarmState"]["members"][0]["state"], "killed");
}

#[test]
fn list_all_subagent_runs_groups_active_first_and_excludes_archived() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let ws_a = format!("ws-a-{suffix}");
    let ws_b = format!("ws-b-{suffix}");
    let parent_done = format!("parent-done-{suffix}");
    let parent_live = format!("parent-live-{suffix}");
    let parent_arch = format!("parent-arch-{suffix}");
    let child_wait = format!("child-wait-{suffix}");
    struct MultiCleanup {
        ids: Vec<String>,
    }
    impl Drop for MultiCleanup {
        fn drop(&mut self) {
            if let Ok(mut all) = threads().lock() {
                all.retain(|t| {
                    let id = t.get("id").and_then(Value::as_str).unwrap_or("");
                    !self.ids.iter().any(|x| x == id)
                });
            }
        }
    }
    let _cleanup = MultiCleanup {
        ids: vec![
            parent_done.clone(),
            parent_live.clone(),
            parent_arch.clone(),
            child_wait.clone(),
        ],
    };

    {
        let mut all = threads().lock().unwrap();
        all.push(json!({
            "id": parent_done,
            "title": "Completed Thread",
            "workspaceId": ws_a,
            "provider": "claude",
            "model": "claude-opus-4-6",
            "subagentRuns": [{
                "subagentId": format!("sub-done-{suffix}"),
                "parentThreadId": parent_done,
                "parentToolCallId": "call-done",
                "role": "Researcher",
                "status": "completed",
                "stepCount": 3,
                "items": [{ "id": "heavy-1", "kind": "assistant", "text": "huge payload" }],
                "startedAtUnixMs": 1000,
                "updatedAtUnixMs": 5000
            }]
        }));
        all.push(json!({
            "id": child_wait,
            "title": "Waiting Child",
            "workspaceId": ws_b,
            "parentThreadId": parent_live,
            "startedByAgent": true,
            "status": "waiting",
            "provider": "grok",
            "model": "grok-4.7-build-fast",
            "pendingApproval": { "id": "apr-1", "title": "Approve tool" }
        }));
        all.push(json!({
            "id": parent_live,
            "title": "Live Thread",
            "workspaceId": ws_b,
            "provider": "gemini",
            "model": "gemini-3-pro",
            "subagentRuns": [{
                "subagentId": format!("sub-wait-{suffix}"),
                "parentThreadId": parent_live,
                "parentToolCallId": "call-wait",
                "childThreadId": child_wait,
                "role": "Security Auditor",
                "status": "running",
                "stepCount": 1,
                "items": [{ "id": "heavy-2", "kind": "tool", "title": "Read file" }],
                "startedAtUnixMs": 2000,
                "updatedAtUnixMs": 3000
            }]
        }));
        all.push(json!({
            "id": parent_arch,
            "title": "Archived Thread",
            "workspaceId": ws_a,
            "archivedAtUnixMs": 4000,
            "subagentRuns": [{
                "subagentId": format!("sub-arch-{suffix}"),
                "parentThreadId": parent_arch,
                "parentToolCallId": "call-arch",
                "role": "Old Agent",
                "status": "running",
                "stepCount": 0,
                "items": [],
                "startedAtUnixMs": 9000,
                "updatedAtUnixMs": 9000
            }]
        }));
    }

    // Default session-scoped snapshot hides completed pre-session runs until activated/resumed,
    // while keeping live/waiting runs and excluding archived parents.
    let snap_session = subagents_ui::list_all_subagent_runs(Some(json!({ "limit": 500 })));
    assert_eq!(snap_session["ok"], true);
    assert!(
        snap_session["historyCount"].as_u64().unwrap_or(0) >= 1,
        "completed pre-session run should be counted in historyCount"
    );
    let session_runs = snap_session["runs"].as_array().expect("session runs array");
    let session_matching: Vec<&Value> = session_runs
        .iter()
        .filter(|e| {
            let tid = e.get("threadId").and_then(Value::as_str).unwrap_or("");
            tid == parent_done || tid == parent_live || tid == parent_arch
        })
        .collect();
    assert_eq!(session_matching.len(), 1, "only live session run expected by default");
    assert_eq!(session_matching[0]["threadId"], parent_live);

    // Explicitly activating/resuming a previous thread surfaces its runs in this session.
    let snap_resumed = subagents_ui::list_all_subagent_runs(Some(json!({
        "limit": 500,
        "activeThreadIds": [&parent_done],
    })));
    let resumed_matching: Vec<&Value> = snap_resumed["runs"]
        .as_array()
        .expect("resumed runs array")
        .iter()
        .filter(|e| {
            let tid = e.get("threadId").and_then(Value::as_str).unwrap_or("");
            tid == parent_done || tid == parent_live || tid == parent_arch
        })
        .collect();
    assert_eq!(resumed_matching.len(), 2);

    let snap_all = subagents_ui::list_all_subagent_runs(Some(json!({
        "limit": 500,
        "includeHistory": true,
    })));
    assert_eq!(snap_all["ok"], true);
    let runs = snap_all["runs"].as_array().expect("runs array");
    let matching: Vec<&Value> = runs
        .iter()
        .filter(|e| {
            let tid = e.get("threadId").and_then(Value::as_str).unwrap_or("");
            tid == parent_done || tid == parent_live || tid == parent_arch
        })
        .collect();
    assert_eq!(matching.len(), 2, "archived parent must be excluded");
    assert_eq!(matching[0]["threadId"], parent_live);
    assert_eq!(matching[0]["hasPendingApproval"], true);
    assert_eq!(matching[0]["run"]["status"], "waiting");
    assert_eq!(matching[0]["run"]["items"].as_array().map(|a| a.len()), Some(0));
    assert_eq!(matching[1]["threadId"], parent_done);

    let snap_ws_a = subagents_ui::list_all_subagent_runs(Some(json!({
        "workspaceId": ws_a,
        "includeHistory": true,
    })));
    let ws_a_runs = snap_ws_a["runs"].as_array().expect("ws_a runs");
    assert_eq!(ws_a_runs.len(), 1);
    assert_eq!(ws_a_runs[0]["threadId"], parent_done);

    // Turning a pre-session parent thread in the current session also promotes its runs without includeHistory.
    {
        let mut all = threads().lock().unwrap();
        if let Some(done_thread) = all.iter_mut().find(|t| t.get("id").and_then(Value::as_str) == Some(parent_done.as_str())) {
            let mut turn_item = crate::chat::chat_item("u-resume", "user", "Resume thread", false);
            turn_item["createdAtUnixMs"] = json!(crate::chat::subagents::app_session_started_at_ms() + 10);
            done_thread["items"] = json!([turn_item]);
        }
    }
    let snap_after_turn = subagents_ui::list_all_subagent_runs(Some(json!({ "workspaceId": ws_a })));
    let ws_a_resumed = snap_after_turn["runs"].as_array().expect("ws_a resumed runs");
    assert_eq!(ws_a_resumed.len(), 1);
    assert_eq!(ws_a_resumed[0]["threadId"], parent_done);
}

#[test]
fn regenerate_chat_thread_title_derives_concise_title_from_transcript() {
    let tid = format!("regen-title-{}", uuid::Uuid::new_v4().simple());
    struct Cleanup(String);
    impl Drop for Cleanup {
        fn drop(&mut self) {
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t.get("id").and_then(Value::as_str) != Some(self.0.as_str()));
            }
        }
    }
    let _cleanup = Cleanup(tid.clone());
    {
        let mut all = threads().lock().unwrap();
        let mut thread = blank_thread(&tid, None, "New Chat", "claude", None);
        thread["items"] = json!([
            crate::chat::chat_item("u1", "user", "\n# Associate new thread with selected workspace", false),
            crate::chat::chat_item("a1", "assistant", "Done.", false)
        ]);
        all.push(thread);
    }

    let updated = threads_cmd::regenerate_chat_thread_title(Some(json!({
        "supportedSchemaVersion": 1,
        "threadId": tid
    })));
    assert_eq!(
        updated.get("title").and_then(Value::as_str),
        Some("Associate new thread with selected workspace")
    );
    assert_eq!(
        updated.get("titleOrigin").and_then(Value::as_str),
        Some("generated")
    );
}

#[test]
fn create_agent_chat_preserves_workspace_id_and_overrides() {
    let agent_id = format!("test-agent-{}", uuid::Uuid::new_v4().simple());
    let ws_id = format!("test-ws-{}", uuid::Uuid::new_v4().simple());
    {
        let mut agents = crate::persist::agents().lock().unwrap();
        agents.push(crate::persist::AgentProfile {
            id: agent_id.clone(),
            name: "Workspace Agent".into(),
            engine: "claude".into(),
            purpose: "Test".into(),
            brief: "Test brief".into(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            order: 99,
            memory_budget: Some(6000),
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("readOnly".into()),
            default_plan: Some(false),
            default_model: Some("claude-sonnet-4-5".into()),
            default_provider_options: Vec::new(),
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });
    }
    struct AgentCleanup(String);
    impl Drop for AgentCleanup {
        fn drop(&mut self) {
            if let Ok(mut agents) = crate::persist::agents().lock() {
                agents.retain(|a| a.id != self.0);
            }
        }
    }
    let _agent_cleanup = AgentCleanup(agent_id.clone());

    let created = threads_cmd::create_agent_chat(Some(json!({
        "request": {
            "agentId": agent_id,
            "workspaceId": format!("  {}  ", ws_id),
            "plan": true,
            "effort": "high"
        }
    })));
    let tid = created.get("id").and_then(Value::as_str).unwrap().to_string();
    let _thread_cleanup = RemoveThread(tid);

    assert_eq!(created.get("workspaceId").and_then(Value::as_str), Some(ws_id.as_str()));
    assert_eq!(created.get("profileId").and_then(Value::as_str), Some(agent_id.as_str()));
    assert_eq!(created.get("plan").and_then(Value::as_bool), Some(true));
    assert_eq!(created.get("effort").and_then(Value::as_str), Some("high"));

    let blank_ws = threads_cmd::create_agent_chat(Some(json!({
        "request": {
            "agentId": agent_id,
            "workspaceId": "   "
        }
    })));
    let tid2 = blank_ws.get("id").and_then(Value::as_str).unwrap().to_string();
    let _thread_cleanup2 = RemoveThread(tid2);
    assert!(blank_ws.get("workspaceId").is_none_or(Value::is_null));
}

#[test]
fn load_agent_chat_thread_does_not_hijack_general_or_other_agent_threads() {
    let general_tid = format!("general-thread-{}", uuid::Uuid::new_v4().simple());
    let agent_a_tid = format!("agent-a-thread-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_general = RemoveThread(general_tid.clone());
    let _cleanup_agent_a = RemoveThread(agent_a_tid.clone());
    {
        let mut all = crate::persist::threads().lock().unwrap();
        all.push(blank_thread(&general_tid, None, "General Thread", "claude", None));
        all.push(blank_thread(
            &agent_a_tid,
            Some("agent-a"),
            "Agent A Thread",
            "antigravity",
            None,
        ));
    }

    let rejected_general = threads_cmd::load_agent_chat_thread(Some(json!({
        "request": {
            "agentId": "ship-guard",
            "threadId": general_tid
        }
    })));
    assert_eq!(rejected_general, Value::Null);

    let rejected_cross_agent = threads_cmd::load_agent_chat_thread(Some(json!({
        "request": {
            "agentId": "agent-b",
            "threadId": agent_a_tid
        }
    })));
    assert_eq!(rejected_cross_agent, Value::Null);

    // Ensure load_thread directly also preserves original profileId on existing threads.
    let direct_loaded = crate::chat::threads::load_thread(&general_tid, Some("ship-guard"), "Agent Chat");
    assert!(direct_loaded.get("profileId").is_none_or(Value::is_null));

    {
        let all = crate::persist::threads().lock().unwrap();
        let stored_general = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(general_tid.as_str()))
            .expect("general thread must remain stored");
        assert!(stored_general.get("profileId").is_none_or(Value::is_null));

        let stored_agent_a = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(agent_a_tid.as_str()))
            .expect("agent-a thread must remain stored");
        assert_eq!(
            stored_agent_a.get("profileId").and_then(Value::as_str),
            Some("agent-a")
        );
    }

    let owned_loaded = threads_cmd::load_agent_chat_thread(Some(json!({
        "request": {
            "agentId": "agent-a",
            "threadId": agent_a_tid
        }
    })));
    assert_eq!(owned_loaded.get("id").and_then(Value::as_str), Some(agent_a_tid.as_str()));
    assert_eq!(
        owned_loaded.get("profileId").and_then(Value::as_str),
        Some("agent-a")
    );
}

#[test]
fn rename_chat_thread_commands_respect_optional_origin_and_expose_in_summaries() {
    let tid = format!("rename-origin-gen-{}", uuid::Uuid::new_v4().simple());
    let agent_id = format!("rename-origin-ag-{}", uuid::Uuid::new_v4().simple());
    let agent_tid = format!("rename-origin-ag-th-{}", uuid::Uuid::new_v4().simple());
    let _cleanup1 = RemoveThread(tid.clone());
    let _cleanup2 = RemoveThread(agent_tid.clone());

    {
        let mut all = threads().lock().unwrap();
        all.push(blank_thread(&tid, None, "New Chat", "antigravity", None));
        all.push(blank_thread(
            &agent_tid,
            Some(&agent_id),
            "New Agent Chat",
            "claude",
            None,
        ));
    }

    // Provisional rename (e.g. Voice Mode / automated launch) does not lock titleOrigin as "user".
    let prov = threads_cmd::rename_chat_thread(Some(json!({
        "request": {
            "threadId": tid,
            "title": "Sesión de voz",
            "origin": "provisional"
        }
    })));
    assert_eq!(prov["title"], json!("Sesión de voz"));
    assert_eq!(prov["titleOrigin"], json!("provisional"));

    let gen_summaries = threads_cmd::list_chat_summaries(None);
    let found_gen = gen_summaries["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == tid)
        .expect("general summary present");
    assert_eq!(found_gen["titleOrigin"], json!("provisional"));

    // Omitting origin defaults to "user" manual lock.
    let manual = threads_cmd::rename_chat_thread(Some(json!({
        "request": {
            "threadId": tid,
            "title": "User Locked Title"
        }
    })));
    assert_eq!(manual["title"], json!("User Locked Title"));
    assert_eq!(manual["titleOrigin"], json!("user"));

    // Agent thread rename with provisional origin + summary exposure.
    let ag_prov = threads_cmd::rename_agent_chat_thread(Some(json!({
        "request": {
            "agentId": agent_id,
            "threadId": agent_tid,
            "title": "Draft Voice Prompt",
            "origin": "provisional"
        }
    })));
    assert_eq!(ag_prov["title"], json!("Draft Voice Prompt"));
    assert_eq!(ag_prov["titleOrigin"], json!("provisional"));

    let ag_summaries = threads_cmd::list_agent_chat_summaries(Some(json!({ "agentId": agent_id })));
    let found_ag = ag_summaries["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == agent_tid)
        .expect("agent summary present");
    assert_eq!(found_ag["titleOrigin"], json!("provisional"));
}

#[test]
fn sync_voice_turn_to_thread_persists_items_and_deduplicates_idempotently() {
    assert!(turns_cmd::sync_voice_turn_to_thread(None).is_err());
    assert!(turns_cmd::sync_voice_turn_to_thread(Some(json!({ "voiceTurnId": "vt-1" }))).is_err());
    assert!(turns_cmd::sync_voice_turn_to_thread(Some(json!({ "threadId": "missing-tid" }))).is_err());
    assert!(turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": "non-existent-thread-id",
        "voiceTurnId": "vt-1",
        "userPrompt": "Hola"
    })))
    .is_err());

    let created = create_thread(None, "New Chat", "antigravity", None);
    let tid = created["id"].as_str().unwrap().to_string();
    let _cleanup = RemoveThread(tid.clone());

    let empty_turn = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": tid,
        "voiceTurnId": "vt-empty",
        "userPrompt": "   ",
        "assistantReply": ""
    })))
    .expect("empty voice turn returns ok without mutating");
    assert_eq!(empty_turn["ok"], json!(true));
    assert_eq!(empty_turn["updated"], json!(false));

    let first = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "request": {
            "threadId": tid,
            "voiceTurnId": "turn-voice-1",
            "userPrompt": "Check git status for me",
            "assistantReply": "Working tree is clean.",
            "strategy": "cascaded",
            "source": "voice",
            "createdAtUnixMs": 1_700_000_001_000i64,
            "completedAtUnixMs": 1_700_000_002_500i64
        }
    })))
    .expect("first sync succeeds");
    assert_eq!(first["ok"], json!(true));
    assert_eq!(first["updated"], json!(true));
    assert_eq!(first["threadId"], json!(tid));
    assert_eq!(first["voiceTurnId"], json!("turn-voice-1"));

    {
        let (items, thread_title_origin) = {
            let all = threads().lock().unwrap();
            let thread = all.iter().find(|t| t["id"] == tid).expect("thread present");
            (
                thread["items"].as_array().expect("items array").clone(),
                thread["titleOrigin"].clone(),
            )
        };
        assert_eq!(items.len(), 2);
        assert_eq!(items[0]["id"], json!("vu_turn-voice-1"));
        assert_eq!(items[0]["kind"], json!("user"));
        assert_eq!(items[0]["text"], json!("Check git status for me"));
        assert_eq!(items[0]["origin"], json!("voice"));
        assert_eq!(items[0]["voiceTurnId"], json!("turn-voice-1"));
        assert_eq!(items[0]["inputSource"], json!("voice"));
        assert_eq!(items[0]["createdAtUnixMs"], json!(1_700_000_001_000i64));

        assert_eq!(items[1]["id"], json!("va_turn-voice-1"));
        assert_eq!(items[1]["kind"], json!("assistant"));
        assert_eq!(items[1]["text"], json!("Working tree is clean."));
        assert_eq!(items[1]["origin"], json!("voice"));
        assert_eq!(items[1]["voiceTurnId"], json!("turn-voice-1"));
        assert_eq!(items[1]["strategy"], json!("cascaded"));
        assert_eq!(items[1]["completedAtUnixMs"], json!(1_700_000_002_500i64));
        assert_eq!(thread_title_origin, json!("provisional"));
    }

    // Re-calling with identical voiceTurnId + payload is a strict no-op (no duplicate items).
    let repeat_same = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": tid,
        "voiceTurnId": "turn-voice-1",
        "userPrompt": "Check git status for me",
        "assistantReply": "Working tree is clean.",
        "strategy": "cascaded"
    })))
    .expect("idempotent repeat succeeds");
    assert_eq!(repeat_same["ok"], json!(true));
    assert_eq!(repeat_same["updated"], json!(false));
    {
        let len = {
            let all = threads().lock().unwrap();
            let thread = all.iter().find(|t| t["id"] == tid).unwrap();
            thread["items"].as_array().unwrap().len()
        };
        assert_eq!(len, 2);
    }

    // Re-calling with the same voiceTurnId and a revised assistant reply updates in-place.
    let updated_reply = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": tid,
        "voiceTurnId": "turn-voice-1",
        "userPrompt": "Check git status for me",
        "assistantReply": "Working tree has 1 modified file.",
        "completedAtUnixMs": 1_700_000_003_000i64
    })))
    .expect("in-place update succeeds");
    assert_eq!(updated_reply["ok"], json!(true));
    assert_eq!(updated_reply["updated"], json!(true));
    {
        let items = {
            let all = threads().lock().unwrap();
            let thread = all.iter().find(|t| t["id"] == tid).unwrap();
            thread["items"].as_array().unwrap().clone()
        };
        assert_eq!(items.len(), 2, "same voiceTurnId must never duplicate items");
        assert_eq!(items[1]["text"], json!("Working tree has 1 modified file."));
        assert_eq!(items[1]["completedAtUnixMs"], json!(1_700_000_003_000i64));
    }

    // A second distinct voiceTurnId appends a new user+assistant pair.
    let second = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": tid,
        "voiceTurnId": "turn-voice-2",
        "userPrompt": "Run unit tests",
        "assistantReply": "All tests passed.",
        "source": "texto"
    })))
    .expect("second turn appends");
    assert_eq!(second["updated"], json!(true));
    {
        let all = threads().lock().unwrap();
        let thread = all.iter().find(|t| t["id"] == tid).unwrap();
        let items = thread["items"].as_array().unwrap();
        assert_eq!(items.len(), 4);
        assert_eq!(items[2]["voiceTurnId"], json!("turn-voice-2"));
        assert_eq!(items[2]["origin"], json!("voice"));
        assert_eq!(items[2]["inputSource"], json!("text"));
        assert_eq!(items[3]["voiceTurnId"], json!("turn-voice-2"));
    }
}

#[test]
fn get_agent_voice_context_at_builds_bounded_agent_summary() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let root = std::env::temp_dir().join(format!("kite-voice-ctx-test-{suffix}"));
    std::fs::create_dir_all(&root).expect("create temp root");
    struct TempRootGuard(std::path::PathBuf);
    impl Drop for TempRootGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _root_guard = TempRootGuard(root.clone());

    assert!(turns_cmd::get_agent_voice_context_at(&root, Some(json!({}))).is_err());

    let agent_id = uuid::Uuid::new_v4().to_string();
    let tid = format!("voice-ctx-thread-{suffix}");
    let long_brief = format!("Atlas coordinates proactive reviews. {}", "brief detail ".repeat(35));
    let profile: crate::persist::AgentProfile = serde_json::from_value(json!({
        "id": agent_id,
        "name": "Atlas Voice",
        "engine": "claude",
        "purpose": "Autonomous reviewer",
        "brief": long_brief,
        "avatar": Value::Null,
        "createdAtUnixMs": 1_700_000_000_000i64,
        "pinned": false,
        "order": 99
    }))
    .expect("deserialize test AgentProfile");

    {
        let mut agents_list = crate::persist::agents().lock().unwrap();
        agents_list.push(profile);
    }
    struct AgentCleanup(String);
    impl Drop for AgentCleanup {
        fn drop(&mut self) {
            if let Ok(mut list) = crate::persist::agents().lock() {
                list.retain(|a| a.id != self.0);
            }
        }
    }
    let _agent_cleanup = AgentCleanup(agent_id.clone());
    let _thread_cleanup = RemoveThread(tid.clone());

    let long_soul = format!(
        "# Soul\nDirect, calm, proactive engineering steward.\n{}",
        "soul principle ".repeat(50)
    );
    crate::agent_mind::home::write_agent_soul_at(&root, &agent_id, &long_soul, None)
        .expect("write SOUL.md");

    let long_memory = format!(
        "- Always verify IPC bindings first.\n{}",
        "memory fact ".repeat(55)
    );
    std::fs::write(root.join(&agent_id).join("MEMORY.md"), &long_memory).expect("write MEMORY.md");

    // Active learned guardrail vs pending_review entry (only active should surface).
    crate::agent_mind::learning::record_learning_entry_at(
        &root,
        &agent_id,
        crate::agent_mind::learning::NewLearningInput {
            text: "Never force-push main branch during automated runs".into(),
            summary: None,
            category: "constraint".into(),
            source_kind: "manual".into(),
            source_ref: "voice-test".into(),
            workspace_id: None,
            linked_thread_id: Some(tid.clone()),
            status: "active".into(),
            confidence: "explicit".into(),
            pinned: true,
        },
        1_700_000_000_100,
    )
    .expect("record active learning");
    crate::agent_mind::learning::record_learning_entry_at(
        &root,
        &agent_id,
        crate::agent_mind::learning::NewLearningInput {
            text: "Pending unconfirmed draft preference should not appear".into(),
            summary: None,
            category: "preference".into(),
            source_kind: "prompt".into(),
            source_ref: "voice-test".into(),
            workspace_id: None,
            linked_thread_id: Some(tid.clone()),
            status: "pending_review".into(),
            confidence: "inferred".into(),
            pinned: false,
        },
        1_700_000_000_200,
    )
    .expect("record pending learning");

    // Enabled skill vs disabled skill.
    crate::agent_mind::skills::store_skill_file(
        &root,
        &agent_id,
        "ship-checklist",
        "---\nname: Ship Checklist\ndescription: Verify static gates before release.\n---\nRun gates.",
    )
    .expect("store enabled skill");
    crate::agent_mind::skills::store_skill_file(
        &root,
        &agent_id,
        "disabled-skill",
        "---\nname: Disabled Skill\ndescription: Should be excluded when disabled.\n---\nBody.",
    )
    .expect("store disabled skill");
    let mut skills_meta = std::collections::BTreeMap::new();
    skills_meta.insert(
        "disabled-skill".to_string(),
        crate::agent_mind::skills::SkillMeta {
            enabled: false,
            uses: 0,
            last_used: None,
            last_outcome: None,
            always_inline: false,
            ..Default::default()
        },
    );
    crate::agent_mind::skills::write_skills_meta(&root, &agent_id, &skills_meta)
        .expect("write skills-meta.json");

    // 4 needs_you items + 1 done item -> capped at 3 needs_you items.
    for idx in 1..=4 {
        crate::agent_items::create_agent_work_item_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": format!("Approval gate {idx}"),
                "status": "needs_you",
                "question": format!("Proceed with gate {idx}?")
            }),
        )
        .expect("create needs_you item");
    }
    crate::agent_items::create_agent_work_item_at(
        &root,
        &json!({
            "agentId": agent_id,
            "title": "Completed item ignored",
            "status": "done"
        }),
    )
    .expect("create done item");

    // 4 distinct pending suggestions + 1 dismissed -> capped at 3 pending suggestions.
    let suggestion_fixtures = [
        ("Audit token rotation schedule", "Observed stale auth refresh", "Inspect auth refresh"),
        ("Optimize sqlite journal checkpoint", "Observed WAL growth", "Inspect WAL checkpoint"),
        ("Consolidate sidebar badge counters", "Observed badge drift", "Inspect sidebar badges"),
        ("Stabilize voice reconnect backoff", "Observed socket retries", "Inspect reconnect loop"),
    ];
    for (title, why, ask) in suggestion_fixtures {
        crate::agent_suggestions::create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": title,
                "why": why,
                "ask": ask
            }),
        )
        .expect("create suggestion");
    }
    let dismissed_res = crate::agent_suggestions::create_agent_suggestion_at(
        &root,
        &json!({
            "agentId": agent_id,
            "title": "Dismissed idea excluded",
            "why": "Noise"
        }),
    )
    .expect("create suggestion to dismiss");
    let dismissed_id = dismissed_res["suggestion"]["id"].as_str().unwrap().to_string();
    crate::agent_suggestions::dismiss_agent_suggestion_at(
        &root,
        &json!({ "agentId": agent_id, "suggestionId": dismissed_id }),
    )
    .expect("dismiss suggestion");

    // Thread with internal dispatch item + 8 user/assistant messages -> last 6 non-internal messages.
    {
        let mut all = threads().lock().unwrap();
        let mut thread = blank_thread(&tid, Some(&agent_id), "Atlas Thread", "claude", None);
        let mut items = vec![crate::chat::chat_item(
            "u-internal",
            "user",
            "[kite from=\"thread:child-1\"]\nInternal dispatch wakeup",
            false,
        )];
        for idx in 1..=8 {
            let kind = if idx % 2 == 1 { "user" } else { "assistant" };
            items.push(crate::chat::chat_item(
                &format!("msg-{idx}"),
                kind,
                &format!("msg-{idx}: {}", "conversation turn ".repeat(18)),
                false,
            ));
        }
        thread["items"] = json!(items);
        all.push(thread);
    }

    let ctx = turns_cmd::get_agent_voice_context_at(
        &root,
        Some(json!({
            "request": {
                "agentId": agent_id,
                "threadId": tid
            }
        })),
    )
    .expect("get_agent_voice_context_at succeeds");

    assert_eq!(ctx["agentId"], json!(agent_id));
    assert_eq!(ctx["agentName"], json!("Atlas Voice"));
    assert_eq!(ctx["engine"], json!("claude"));

    let role_brief = ctx["roleBrief"].as_str().unwrap();
    let soul_summary = ctx["soulSummary"].as_str().unwrap();
    let memory_summary = ctx["memorySummary"].as_str().unwrap();
    let learned = ctx["learnedGuardrails"].as_str().unwrap();
    let compiled = ctx["compiledSummary"].as_str().unwrap();

    assert!(role_brief.chars().count() <= 240);
    assert!(soul_summary.chars().count() <= 420);
    assert!(memory_summary.chars().count() <= 420);
    assert!(learned.chars().count() <= 500);
    assert!(
        compiled.chars().count() <= 2_500,
        "compiledSummary exceeded 2,500 chars: {}",
        compiled.chars().count()
    );

    assert!(learned.contains("Never force-push main branch"));
    assert!(!learned.contains("Pending unconfirmed draft preference"));

    let skills = ctx["enabledSkills"].as_array().unwrap();
    assert!(skills.iter().any(|s| s["id"] == "ship-checklist"));
    assert!(!skills.iter().any(|s| s["id"] == "disabled-skill"));

    let needs_you = ctx["pendingNeedsYou"].as_array().unwrap();
    assert_eq!(needs_you.len(), 3);
    assert!(!needs_you.iter().any(|it| it["title"] == "Completed item ignored"));

    let suggestions = ctx["pendingSuggestions"].as_array().unwrap();
    assert_eq!(suggestions.len(), 3);
    assert!(!suggestions
        .iter()
        .any(|s| s["title"] == "Dismissed idea excluded"));

    let recent = ctx["recentMessages"].as_array().unwrap();
    assert_eq!(recent.len(), 6);
    assert!(!recent[0]["text"].as_str().unwrap().contains("Internal dispatch"));
    assert!(recent[0]["text"].as_str().unwrap().starts_with("msg-3:"));
    assert!(recent[5]["text"].as_str().unwrap().starts_with("msg-8:"));

    assert!(compiled.contains("Agente activo: Atlas Voice (motor: claude)"));
    assert!(compiled.contains("SOUL:"));
    assert!(compiled.contains("Memoria:"));
    assert!(compiled.contains("Skills activas: Ship Checklist"));
    assert!(compiled.contains("Needs You pendientes:"));
    assert!(compiled.contains("Sugerencias pendientes:"));
}

#[test]
fn sync_voice_turn_to_thread_and_context_hydrate_dehydrated_stub_threads() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let root = std::env::temp_dir().join(format!("kite-voice-stub-test-{suffix}"));
    std::fs::create_dir_all(&root).expect("create temp root");
    struct TempRootGuard(std::path::PathBuf);
    impl Drop for TempRootGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _root_guard = TempRootGuard(root.clone());

    let agent_id = format!("agent-stub-{suffix}");
    let tid = format!("voice-stub-thread-{suffix}");

    let profile: crate::persist::AgentProfile = serde_json::from_value(json!({
        "id": agent_id,
        "name": "Stub Voice Steward",
        "engine": "claude",
        "purpose": "Stub hydration verification",
        "brief": "Keeps prior history intact across dehydrated stubs.",
        "avatar": Value::Null,
        "createdAtUnixMs": 1_700_000_000_000i64,
        "pinned": false,
        "order": 99
    }))
    .expect("deserialize test AgentProfile");

    {
        let mut agents_list = crate::persist::agents().lock().unwrap();
        agents_list.push(profile);
    }

    let mut full = blank_thread(&tid, Some(&agent_id), "Stub Hydration Thread", "claude", None);
    let mut u0 = crate::chat_item("u-prior-0", "user", "Check prior status", false);
    u0["createdAtUnixMs"] = json!(1_700_000_000_100i64);
    let mut a0 = crate::chat_item("a-prior-0", "assistant", "Prior status was clean.", false);
    a0["createdAtUnixMs"] = json!(1_700_000_000_200i64);
    crate::upsert_item(&mut full, &u0);
    crate::upsert_item(&mut full, &a0);

    {
        let mut all = threads().lock().unwrap();
        all.push(full.clone());
    }
    crate::persist::persist();

    // Dehydrate in-memory copy into a `_kiteStub: true` stub (`items: []`), matching startup / LRU eviction.
    {
        let mut all = threads().lock().unwrap();
        if let Some(entry) = all.iter_mut().find(|t| t["id"] == tid) {
            *entry = crate::persist::to_thread_stub(entry);
            assert!(crate::persist::is_thread_stub(entry));
        }
    }

    let ctx = turns_cmd::get_agent_voice_context_at(
        &root,
        Some(json!({
            "request": {
                "agentId": agent_id,
                "threadId": tid
            }
        })),
    )
    .expect("get_agent_voice_context_at hydrates stub thread");
    let recent = ctx["recentMessages"].as_array().unwrap();
    assert_eq!(recent.len(), 2, "must hydrate prior messages from stubbed thread");
    assert_eq!(recent[0]["text"], json!("Check prior status"));
    assert_eq!(recent[1]["text"], json!("Prior status was clean."));

    // Re-dehydrate and test sync_voice_turn_to_thread on a stub.
    {
        let mut all = threads().lock().unwrap();
        if let Some(entry) = all.iter_mut().find(|t| t["id"] == tid) {
            *entry = crate::persist::to_thread_stub(entry);
            assert!(crate::persist::is_thread_stub(entry));
        }
    }

    let synced = turns_cmd::sync_voice_turn_to_thread(Some(json!({
        "threadId": tid,
        "voiceTurnId": "turn-after-stub",
        "userPrompt": "Run post-hydration check",
        "assistantReply": "Post-hydration turn persisted.",
        "source": "voice"
    })))
    .expect("sync_voice_turn_to_thread succeeds on stub");
    assert_eq!(synced["updated"], json!(true));

    {
        let all = threads().lock().unwrap();
        let in_mem = all.iter().find(|t| t["id"] == tid).unwrap();
        assert!(!crate::persist::is_thread_stub(in_mem));
        let items = in_mem["items"].as_array().unwrap();
        assert_eq!(items.len(), 4, "must retain prior items plus appended voice turn");
    }

    let on_disk = crate::persist::find_thread_direct(&tid).expect("persisted in sqlite");
    assert_eq!(on_disk["items"].as_array().map(Vec::len), Some(4));

    // Clean up test fixtures.
    crate::persist::agents().lock().unwrap().retain(|a| a.id != agent_id);
    threads().lock().unwrap().retain(|t| t["id"] != tid);
}

#[test]
fn create_agent_chat_inherits_primary_place_workspace_when_omitted_and_respects_override() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let ws_primary_id = format!("ws-chat-pri-{suffix}");
    let ws_override_id = format!("ws-chat-ovr-{suffix}");
    let ws_primary_dir = std::env::temp_dir().join(format!("kite-chat-pri-{suffix}"));
    let ws_override_dir = std::env::temp_dir().join(format!("kite-chat-ovr-{suffix}"));
    std::fs::create_dir_all(&ws_primary_dir).unwrap();
    std::fs::create_dir_all(&ws_override_dir).unwrap();

    {
        let mut wss = crate::persist::workspaces().lock().unwrap();
        wss.push(crate::persist::Workspace {
            id: ws_primary_id.clone(),
            display_name: format!("Chat Primary {suffix}"),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        });
        wss.push(crate::persist::Workspace {
            id: ws_override_id.clone(),
            display_name: format!("Chat Override {suffix}"),
            created_at_unix_ms: 2,
            last_opened_at_unix_ms: 2,
            pinned: false,
            available: true,
        });
        let mut ps = crate::persist::paths().lock().unwrap();
        ps.insert(
            ws_primary_id.clone(),
            ws_primary_dir.to_string_lossy().to_string(),
        );
        ps.insert(
            ws_override_id.clone(),
            ws_override_dir.to_string_lossy().to_string(),
        );
    }

    let agent_id = format!("agent-chat-ws-{suffix}");
    crate::persist::agents()
        .lock()
        .unwrap()
        .push(crate::persist::AgentProfile {
            id: agent_id.clone(),
            name: "Chat Default Workspace Agent".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Test".to_string(),
            brief: "Inherits primary Place".to_string(),
            avatar: None,
            created_at_unix_ms: 1,
            pinned: false,
            order: 1,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("supervised".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: Vec::new(),
            place_display_names: vec![ws_primary_dir.to_string_lossy().to_string()],
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });

    let inherited = threads_cmd::create_agent_chat(Some(json!({
        "request": {
            "agentId": agent_id
        }
    })));
    let inherited_tid = inherited["id"].as_str().unwrap().to_string();
    let _cleanup1 = RemoveThread(inherited_tid);
    assert_eq!(inherited["workspaceId"], json!(ws_primary_id));

    let overridden = threads_cmd::create_agent_chat(Some(json!({
        "request": {
            "agentId": agent_id,
            "workspaceId": ws_override_id
        }
    })));
    let overridden_tid = overridden["id"].as_str().unwrap().to_string();
    let _cleanup2 = RemoveThread(overridden_tid);
    assert_eq!(overridden["workspaceId"], json!(ws_override_id));

    crate::persist::agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != agent_id);
    crate::persist::workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_primary_id && w.id != ws_override_id);
    let mut ps = crate::persist::paths().lock().unwrap();
    ps.remove(&ws_primary_id);
    ps.remove(&ws_override_id);
    drop(ps);
    let _ = std::fs::remove_dir_all(&ws_primary_dir);
    let _ = std::fs::remove_dir_all(&ws_override_dir);
}

#[test]
fn test_get_thread_orchestration_snapshot_includes_parent_metadata() {
    let tid = "test-orch-snapshot-parent-meta-1111";
    let _cleanup = RemoveThread(tid.to_string());
    let mut thread = blank_thread(tid, None, "Evaluar portar Kite a Blood", "antigravity", Some("ws-kite"));
    thread["model"] = json!("gemini-neon");
    thread["status"] = json!("running");
    thread["subagentRuns"] = json!([
        {
            "subagentId": "sub-1",
            "role": "hunter",
            "provider": "antigravity",
            "model": "gemini-helium",
            "items": [{ "id": "step-1", "kind": "assistant", "text": "verbose step" }]
        }
    ]);
    {
        let mut all = threads().lock().unwrap();
        all.push(thread);
    }

    let snap = threads_cmd::get_thread_orchestration_snapshot(Some(json!({ "threadId": tid })));
    assert_eq!(snap["threadId"], json!(tid));
    assert_eq!(snap["title"], json!("Evaluar portar Kite a Blood"));
    assert_eq!(snap["provider"], json!("antigravity"));
    assert_eq!(snap["model"], json!("gemini-neon"));
    assert_eq!(snap["workspaceId"], json!("ws-kite"));
    assert_eq!(snap["status"], json!("running"));
    assert_eq!(snap["subagentRuns"][0]["items"], json!([]));
}
