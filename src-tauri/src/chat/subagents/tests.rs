use serde_json::{json, Value};

use super::*;
use crate::acp::build_acp_tool_call;
use crate::chat::threads::{blank_thread, remove_thread, upsert_item};
use crate::persist::threads;

struct CleanupThread(String);
impl Drop for CleanupThread {
    fn drop(&mut self) {
        remove_thread(&self.0);
    }
}

#[test]
fn parses_local_transcript_jsonl_into_canonical_chat_items() {
    let content = concat!(
        r#"{"type":"USER_INPUT","content":"Check RightDock responsiveness"}"#, "\n",
        r#"{"type":"PLANNER_RESPONSE","thinking":"Inspecting dockConfig","tool_calls":[{"id":"tc-1","name":"read_file","arguments":{"path":"src/components/RightDock.tsx"},"status":"completed"}],"content":"RightDock uses clamp widths."}"#, "\n"
    );
    let items = parse_transcript_jsonl(content, "sub-jsonl-1");
    assert_eq!(items.len(), 4);
    assert_eq!(items[0]["kind"], "user");
    assert_eq!(items[1]["kind"], "reasoning");
    assert_eq!(items[2]["kind"], "tool");
    assert_eq!(items[2]["filePath"], "src/components/RightDock.tsx");
    assert_eq!(items[3]["kind"], "assistant");
}

#[test]
fn routes_parent_tool_use_id_frames_into_nested_subagent_run() {
    let tid = format!("subagent-nest-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let thread = blank_thread(&tid, None, "Main Thread", "claude", None);
    threads().lock().unwrap().push(thread);

    let parent_tool = build_acp_tool_call(
        "toolu_task_1".to_string(),
        "Task",
        json!({
            "description": "Codebase Explorer",
            "prompt": "Find dock config",
            "subagent_type": "Explore",
            "model": "haiku"
        }),
        "running".to_string(),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    );
    let parent_item = acp_tool_to_chat_item(&parent_tool);
    {
        let mut list = threads().lock().unwrap();
        let t = list.iter_mut().find(|t| t["id"] == tid).unwrap();
        upsert_item(t, &parent_item);
    }
    record_subagent_tool_call(&tid, &parent_item);

    let nested_tool = json!({
        "type": "assistant",
        "parent_tool_use_id": "toolu_task_1",
        "message": {
            "content": [{
                "type": "tool_use",
                "id": "toolu_inner_1",
                "name": "read_file",
                "input": { "file_path": "src/components/dock/dockConfig.tsx" }
            }]
        }
    });
    assert!(ingest_nested_subagent_frame(
        &tid,
        "run-1",
        "toolu_task_1",
        &nested_tool
    ));

    let detail = build_subagent_detail(&tid, "toolu_task_1").expect("detail");
    assert_eq!(detail["role"], "Codebase Explorer");
    assert_eq!(detail["stepCount"], 1);
    assert_eq!(detail["items"].as_array().unwrap().len(), 1);
    assert_eq!(detail["items"][0]["filePath"], "src/components/dock/dockConfig.tsx");

    // Parent thread must NOT have the nested inner tool flattened into its top-level items!
    let list = threads().lock().unwrap();
    let parent = list.iter().find(|t| t["id"] == tid).unwrap();
    assert_eq!(parent["items"].as_array().unwrap().len(), 1);
    assert_eq!(parent["items"][0]["subagentMeta"]["stepCount"], 1);
}

#[test]
fn records_swarm_state_channels_members_and_mentions() {
    let tid = format!("swarm-state-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "Main", "antigravity", None);
    thread["model"] = json!("claude-opus-4-6");
    threads().lock().unwrap().push(thread);

    let title_tool = acp_tool_to_chat_item(&build_acp_tool_call(
        "sw-1".into(),
        "swarm",
        json!({ "action": "title", "title": "Parser Rewrite" }),
        "completed".into(),
        None, None, None, None, None, None, None, None,
    ));
    record_swarm_tool_call(&tid, &title_tool);

    let add_tool = acp_tool_to_chat_item(&build_acp_tool_call(
        "sw-2".into(),
        "swarm",
        json!({
            "action": "add",
            "name": "verifier",
            "model": "flash",
            "workspace": "share",
            "brief": "Audit parser invariants"
        }),
        "completed".into(),
        None, None, None, None, None, None, None, None,
    ));
    record_swarm_tool_call(&tid, &add_tool);

    let post_tool = acp_tool_to_chat_item(&build_acp_tool_call(
        "sw-3".into(),
        "post_message",
        json!({ "channel": "parser", "message": "@verifier check #1" }),
        "completed".into(),
        None, None, None, None, None, None, None, None,
    ));
    record_swarm_tool_call(&tid, &post_tool);

    let state = build_swarm_state(&tid);
    assert_eq!(state["title"], "Parser Rewrite");
    assert_eq!(state["coordinatorModel"], "claude-opus-4-6");
    assert_eq!(state["members"][0]["name"], "verifier");
    assert_eq!(state["members"][0]["state"], "working");
    assert_eq!(state["posts"][0]["seq"], 1);
    assert_eq!(state["posts"][0]["channel"], "parser");
    assert_eq!(state["posts"][0]["mentions"][0], "@verifier");
}

#[test]
fn send_and_stop_subagent_helpers_update_parent_and_child_runs() {
    let parent_id = format!("steer-parent-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("steer-child-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let _cleanup_c = CleanupThread(child_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([{
        "subagentId": "sub_steer_1",
        "parentThreadId": parent_id,
        "parentToolCallId": "call_steer_1",
        "childThreadId": child_id,
        "role": "Researcher",
        "status": "completed",
        "stepCount": 1,
        "items": [],
        "startedAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "completedAtUnixMs": 200
    }]);
    parent["items"] = json!([{
        "id": "call_steer_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "Task",
        "status": "completed"
    }]);
    threads().lock().unwrap().push(parent);
    threads()
        .lock()
        .unwrap()
        .push(blank_thread(&child_id, None, "Child", "grok", None));

    let sent_prompts = std::sync::Arc::new(std::sync::Mutex::new(Vec::<String>::new()));
    let sent_clone = std::sync::Arc::clone(&sent_prompts);
    let mock_launcher = move |_cid: &str, prompt: &str| -> Result<(), String> {
        sent_clone.lock().unwrap().push(prompt.to_string());
        Ok(())
    };

    let steered = send_subagent_message_with_launcher(
        &parent_id,
        "sub_steer_1",
        "Verify edge case #2",
        Some(&mock_launcher),
    )
    .unwrap();
    assert_eq!(steered["status"], "running");
    assert_eq!(sent_prompts.lock().unwrap().as_slice(), &["Verify edge case #2"]);

    let stopped = cancel_subagent_thread(&parent_id, "sub_steer_1").unwrap();
    assert_eq!(stopped["status"], "killed");
    assert_eq!(stopped["latestActivity"], "Stopped by user");
    crate::chat::kill_registry::clear_thread_killed(&child_id);
}

#[test]
fn remembered_defaults_reject_incompatible_cross_provider_models() {
    assert!(crate::chat::models::model_likely_belongs_to_another_provider(
        "grok",
        "claude-opus-4-6"
    ));
    assert!(crate::chat::models::model_likely_belongs_to_another_provider(
        "grok",
        "gemini-3-flash"
    ));
    assert!(!crate::chat::models::model_likely_belongs_to_another_provider(
        "grok",
        "grok-code-fast"
    ));
    assert!(!crate::chat::models::model_likely_belongs_to_another_provider(
        "antigravity",
        "claude-opus-4-6"
    ));

    let poisoned_id = format!("poison-grok-{}", uuid::Uuid::new_v4().simple());
    let valid_id = format!("valid-grok-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupThread(poisoned_id.clone());
    let _c2 = CleanupThread(valid_id.clone());

    let mut valid_grok = blank_thread(&valid_id, None, "Valid Grok", "grok", None);
    valid_grok["model"] = json!("grok-code-fast");
    valid_grok["effort"] = json!("low");
    valid_grok["updatedAtUnixMs"] = json!(i64::MAX - 100);

    let mut poisoned_grok = blank_thread(&poisoned_id, None, "Poisoned Grok", "grok", None);
    poisoned_grok["model"] = json!("claude-opus-4-6");
    poisoned_grok["effort"] = json!("high");
    poisoned_grok["updatedAtUnixMs"] = json!(i64::MAX - 50);

    let profile_grok_id = format!("profile-grok-{}", uuid::Uuid::new_v4().simple());
    let _c3 = CleanupThread(profile_grok_id.clone());
    let mut profile_grok = blank_thread(&profile_grok_id, Some("agent-123"), "Profile Grok", "grok", None);
    profile_grok["model"] = json!("grok-4.20-beta");
    profile_grok["effort"] = json!("xhigh");
    profile_grok["updatedAtUnixMs"] = json!(i64::MAX - 10);

    threads().lock().unwrap().push(valid_grok);
    threads().lock().unwrap().push(poisoned_grok);
    threads().lock().unwrap().push(profile_grok);

    let (model, effort) = remembered_provider_defaults("grok");
    assert_eq!(model.as_deref(), Some("grok-code-fast"));
    assert_eq!(effort.as_deref(), Some("low"));
}

#[test]
fn nested_stream_deltas_preserve_order_and_tool_result_preserves_metadata() {
    let parent_id = format!("nested-parent-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(parent_id.clone());
    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([{
        "subagentId": "sub_nested_1",
        "parentThreadId": parent_id,
        "role": "Researcher",
        "status": "running",
        "stepCount": 0,
        "items": [],
        "startedAtUnixMs": 100,
        "updatedAtUnixMs": 100
    }]);
    threads().lock().unwrap().push(parent);

    // 1. Two thought delta chunks accumulate cleanly.
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "method": "session/update",
            "params": { "update": { "sessionUpdate": "agent_thought_chunk", "content": { "text": "Checking " } } }
        }),
    );
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "method": "session/update",
            "params": { "update": { "sessionUpdate": "agent_thought_chunk", "content": { "text": "Cargo.toml" } } }
        }),
    );

    // 2. A tool_use seals reasoning and creates a tool item with rich metadata.
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "type": "tool_use",
            "id": "call_read_1",
            "name": "read_file",
            "title": "Read Cargo.toml",
            "input": { "path": "Cargo.toml" }
        }),
    );

    // 3. A bare tool_result keeps existing toolName/toolKind/title.
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "type": "tool_result",
            "tool_use_id": "call_read_1",
            "content": "[package]\nname = \"kite-code\""
        }),
    );

    // 4. Two message chunks accumulate into a new assistant item after the tool call.
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "method": "session/update",
            "params": { "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "Found " } } }
        }),
    );
    ingest_nested_subagent_frame(
        &parent_id,
        "run_parent_1",
        "sub_nested_1",
        &json!({
            "method": "session/update",
            "params": { "update": { "sessionUpdate": "agent_message_chunk", "content": { "text": "kite-code." } } }
        }),
    );

    let detail = build_subagent_detail(&parent_id, "sub_nested_1").unwrap();
    let items = detail["items"].as_array().unwrap();
    assert_eq!(items.len(), 3, "items={items:?}");
    assert_eq!(items[0]["kind"], "reasoning");
    assert_eq!(items[0]["text"], "Checking Cargo.toml");
    assert_eq!(items[0]["streaming"], false);
    assert_eq!(items[1]["kind"], "tool");
    assert_eq!(items[1]["id"], "call_read_1");
    assert_eq!(items[1]["toolName"], "read_file");
    assert_eq!(items[1]["title"], "Read Cargo.toml");
    assert_eq!(items[1]["status"], "completed");
    assert_eq!(items[2]["kind"], "assistant");
    assert_eq!(items[2]["text"], "Found kite-code.");
}

#[test]
fn cancel_subagent_thread_does_not_overwrite_already_completed_run() {
    let parent_id = format!("done-parent-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("done-child-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let _cleanup_c = CleanupThread(child_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([{
        "subagentId": "sub_done_1",
        "parentThreadId": parent_id,
        "parentToolCallId": "call_done_1",
        "childThreadId": child_id,
        "role": "Verifier",
        "status": "completed",
        "latestActivity": "All 5 checks passed",
        "stepCount": 2,
        "items": [],
        "startedAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "completedAtUnixMs": 200
    }]);
    parent["items"] = json!([{
        "id": "call_done_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "Task",
        "status": "completed",
        "subagentMeta": {
            "subagentId": "sub_done_1",
            "status": "completed",
            "latestActivity": "All 5 checks passed"
        }
    }]);
    threads().lock().unwrap().push(parent);
    threads()
        .lock()
        .unwrap()
        .push(blank_thread(&child_id, None, "Done Child", "grok", None));

    let res = cancel_subagent_thread(&parent_id, "sub_done_1").unwrap();
    assert_eq!(res["status"], "completed");
    assert_eq!(res["latestActivity"], "All 5 checks passed");
    assert!(!crate::chat::kill_registry::is_thread_killed(&child_id));

    let all = threads().lock().unwrap();
    let stored = all.iter().find(|t| t["id"] == parent_id).unwrap();
    assert_eq!(stored["items"][0]["status"], "completed");
    assert_eq!(stored["items"][0]["subagentMeta"]["status"], "completed");
}

#[test]
fn incremental_transcript_tail_state_parses_appends_and_flushes_eof() {
    let dir = std::env::temp_dir().join(format!("kite-tail-test-{}", uuid::Uuid::new_v4().simple()));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("transcript.jsonl");

    let mut state = TranscriptTailState::new();
    std::fs::write(
        &path,
        concat!(
            "{\"type\":\"USER_INPUT\",\"content\":\"Inspect lib\"}\n",
            "{\"type\":\"PLANNER_RESPONSE\",\"content\":\"Partial",
        ),
    )
    .unwrap();
    let first = state.read_incremental_items(&path, "sub_tail_1", false);
    assert_eq!(first.len(), 1);
    assert_eq!(first[0]["kind"], "user");
    assert_eq!(first[0]["text"], "Inspect lib");

    // Append remaining bytes without trailing newline, then flush on EOF.
    {
        use std::io::Write;
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        f.write_all(b" answer\"}").unwrap();
    }
    let before_eof = state.read_incremental_items(&path, "sub_tail_1", false);
    assert!(before_eof.is_empty());
    let flushed = state.read_incremental_items(&path, "sub_tail_1", true);
    assert_eq!(flushed.len(), 1);
    assert_eq!(flushed[0]["kind"], "assistant");
    assert_eq!(flushed[0]["text"], "Partial answer");

    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn nested_deltas_and_frames_split_cleanly_across_intervening_tools() {
    let mut items: Vec<Value> = Vec::new();
    let mut pre = crate::chat::threads::chat_item("sub_x_step_0_msg", "assistant", "Checking...", true);
    pre["_appendDelta"] = json!(true);
    upsert_nested_item(&mut items, &pre);

    upsert_nested_item(
        &mut items,
        &json!({
            "id": "call_1",
            "kind": "tool",
            "toolName": "read_file",
            "status": "completed"
        }),
    );

    let mut post1 = crate::chat::threads::chat_item("sub_x_step_0_msg", "assistant", "Done reading", true);
    post1["_appendDelta"] = json!(true);
    upsert_nested_item(&mut items, &post1);

    let mut post2 = crate::chat::threads::chat_item("sub_x_step_0_msg", "assistant", " cleanly.", true);
    post2["_appendDelta"] = json!(true);
    upsert_nested_item(&mut items, &post2);

    assert_eq!(items.len(), 3, "items={items:?}");
    assert_eq!(items[0]["text"], "Checking...");
    assert_eq!(items[0]["streaming"], false);
    assert_eq!(items[1]["kind"], "tool");
    assert_eq!(items[2]["text"], "Done reading cleanly.");
    assert_ne!(items[2]["id"], items[0]["id"]);
}

#[test]
fn cancel_subagent_thread_honors_natural_settlement_and_preserves_kill_with_live_turn() {
    let parent_id = format!("race-parent-{}", uuid::Uuid::new_v4().simple());
    let settled_child = format!("race-settled-{}", uuid::Uuid::new_v4().simple());
    let killed_child = format!("race-killed-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let _cleanup_s = CleanupThread(settled_child.clone());
    let _cleanup_k = CleanupThread(killed_child.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([
        {
            "subagentId": "sub_settled_race",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_settled",
            "childThreadId": settled_child,
            "role": "Worker A",
            "status": "running",
            "latestActivity": "Running step",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 150
        },
        {
            "subagentId": "sub_kill_live",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_killed",
            "childThreadId": killed_child,
            "role": "Worker B",
            "status": "running",
            "latestActivity": "Running tool",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 150
        }
    ]);
    parent["items"] = json!([
        {
            "id": "call_settled",
            "kind": "tool",
            "toolKind": "subagent",
            "status": "running",
            "subagentMeta": { "subagentId": "sub_settled_race", "childThreadId": settled_child, "status": "running" }
        },
        {
            "id": "call_killed",
            "kind": "tool",
            "toolKind": "subagent",
            "status": "running",
            "subagentMeta": { "subagentId": "sub_kill_live", "childThreadId": killed_child, "status": "running" }
        }
    ]);
    threads().lock().unwrap().push(parent);

    let mut c1 = blank_thread(&settled_child, None, "Child S", "grok", None);
    c1["parentThreadId"] = json!(parent_id);
    c1["status"] = json!("idle");
    c1["items"] = json!([{ "id": "a1", "kind": "assistant", "text": "Finished output" }]);
    let mut c2 = blank_thread(&killed_child, None, "Child K", "grok", None);
    c2["parentThreadId"] = json!(parent_id);
    c2["status"] = json!("running");
    c2["items"] = json!([{ "id": "t1", "kind": "tool", "toolName": "shell", "status": "running" }]);
    threads().lock().unwrap().push(c1);
    threads().lock().unwrap().push(c2);

    // 1. Natural settlement already won before Stop click -> Stop must NOT mark killed.
    assert!(crate::chat::kill_registry::try_mark_thread_settled(&settled_child));
    let settled_res = cancel_subagent_thread(&parent_id, "sub_settled_race").unwrap();
    assert_eq!(settled_res["status"], "completed");
    assert!(!crate::chat::kill_registry::is_thread_killed(&settled_child));

    // 2. Live child with active TurnRun: cancel_turn synchronously calls finish_run + sync_child_thread_to_parent,
    // and Stop must still preserve "killed" and "Stopped by user".
    let live_run_id = format!("run-live-kill-{}", uuid::Uuid::new_v4().simple());
    {
        use crate::chat::runtime::state::{live_turns, TurnRun};
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(killed_child.clone(), live_run_id.clone());
        live.runs.insert(
            live_run_id.clone(),
            TurnRun {
                revision: "1".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "asst_k".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: 100,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
    }
    let killed_res = cancel_subagent_thread(&parent_id, "sub_kill_live").unwrap();
    assert_eq!(killed_res["status"], "killed");
    assert_eq!(killed_res["latestActivity"], "Stopped by user");
    {
        use crate::chat::runtime::state::live_turns;
        let mut live = live_turns().lock().unwrap();
        live.by_thread.remove(&killed_child);
        live.runs.remove(&live_run_id);
    }
    crate::chat::kill_registry::clear_thread_killed(&settled_child);
    crate::chat::kill_registry::clear_thread_killed(&killed_child);
}

#[test]
fn sequential_retries_with_identical_role_and_prompt_stay_separate() {
    let parent_id = format!("parent-retry-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(parent_id.clone());
    let parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    threads().lock().unwrap().push(parent.clone());

    let unbound_failed_item = json!({
        "id": "call_retry_0_unbound",
        "kind": "toolCall",
        "toolKind": "subagent",
        "toolName": "kite dispatch run",
        "status": "error",
        "text": "initial dispatch validation failed",
        "subagentMeta": {
            "parentThreadId": parent_id,
            "role": "Fast Executor",
            "prompt": "Inspect package.json",
            "provider": "grok",
            "model": "grok-4.7",
            "status": "failed"
        }
    });
    {
        let mut guard = threads().lock().unwrap();
        let stored_parent = guard
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .unwrap();
        upsert_item(stored_parent, &unbound_failed_item);
        let items = stored_parent.get("items").and_then(Value::as_array).unwrap();
        assert_eq!(
            super::find_reclaimable_unbound_subagent_call_id(
                items,
                "Fast Executor",
                "Inspect package.json",
            ),
            None,
            "terminal unbound subagent tool calls must never be reclaimed"
        );
    }

    for idx in 1..=3 {
        let sub_id = format!("sub_retry_{idx}");
        let child_id = format!("child_retry_{idx}_{}", uuid::Uuid::new_v4().simple());
        let call_id = format!("call_retry_{idx}");
        let tool_item = json!({
            "id": call_id,
            "kind": "toolCall",
            "toolKind": "subagent",
            "toolName": "kite dispatch run",
            "status": "error",
            "text": format!("attempt {idx} failed"),
            "subagentMeta": {
                "subagentId": sub_id,
                "parentThreadId": parent_id,
                "childThreadId": child_id,
                "role": "Fast Executor",
                "prompt": "Inspect package.json",
                "provider": "grok",
                "model": "grok-4.7",
                "status": "failed"
            }
        });
        record_subagent_tool_call(&parent_id, &tool_item);
        {
            let mut guard = threads().lock().unwrap();
            let stored_parent = guard
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
                .unwrap();
            upsert_item(stored_parent, &tool_item);
        }

        // Simulated dispatch-subagent mirror card from subagent card emitter
        let mirror_item = json!({
            "id": format!("dispatch-subagent-{child_id}"),
            "kind": "toolCall",
            "toolKind": "subagent",
            "toolName": "Subagent: Fast Executor",
            "status": "error",
            "text": format!("attempt {idx} failed"),
            "subagentMeta": {
                "subagentId": sub_id,
                "parentThreadId": parent_id,
                "childThreadId": child_id,
                "role": "Fast Executor",
                "prompt": "Inspect package.json",
                "provider": "grok",
                "model": "grok-4.7",
                "status": "failed"
            }
        });
        {
            let mut guard = threads().lock().unwrap();
            let stored_parent = guard
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
                .unwrap();
            upsert_item(stored_parent, &mirror_item);
        }
    }

    let mut stored = {
        let guard = threads().lock().unwrap();
        guard
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .cloned()
            .unwrap()
    };
    reconcile_duplicate_subagent_state(&mut stored);

    let runs = stored["subagentRuns"].as_array().expect("subagentRuns array");
    assert_eq!(runs.len(), 3, "sequential retries must not collapse: {runs:?}");
    let items = stored["items"].as_array().expect("items array");
    let dispatch_items = items
        .iter()
        .filter(|it| {
            it.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.starts_with("dispatch-subagent-"))
        })
        .count();
    let real_items = items
        .iter()
        .filter(|it| {
            it.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| id.starts_with("call_retry_"))
        })
        .count();
    assert_eq!(real_items, 4, "terminal unbound retry and all 3 real tool call items must remain separate");
    let unbound_zero = items
        .iter()
        .find(|it| it.get("id").and_then(Value::as_str) == Some("call_retry_0_unbound"))
        .expect("unbound failed card must still exist");
    assert!(
        unbound_zero
            .pointer("/subagentMeta/childThreadId")
            .and_then(Value::as_str)
            .is_none_or(|s| s.trim().is_empty()),
        "reconcile_duplicate_subagent_state must not hijack a terminal unbound item: {unbound_zero:?}"
    );
    assert_eq!(
        dispatch_items, 0,
        "mirror cards with matching childThreadId should fold cleanly into their bound real tool calls"
    );
}

#[test]
fn sync_child_thread_to_parent_surfaces_turn_failure_message() {
    let parent_id = format!("parent-fail-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("child-fail-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupThread(parent_id.clone());
    let _c2 = CleanupThread(child_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([{
        "subagentId": "sub_fail_1",
        "parentThreadId": parent_id,
        "childThreadId": child_id,
        "role": "Fast Executor",
        "status": "running",
        "stepCount": 0,
        "items": [],
        "startedAtUnixMs": 100,
        "updatedAtUnixMs": 100
    }]);

    let mut child = blank_thread(&child_id, None, "Child", "grok", None);
    child["startedByAgent"] = json!(true);
    child["parentThreadId"] = json!(parent_id);
    child["status"] = json!("error");
    child["turnFailure"] = json!({ "message": "Provider rate limit exceeded" });
    child["items"] = json!([{
        "id": "u-1",
        "kind": "user",
        "text": "Do something quick"
    }]);

    {
        let mut guard = threads().lock().unwrap();
        guard.push(parent);
        guard.push(child);
    }

    sync_child_thread_to_parent(&child_id);

    {
        let guard = threads().lock().unwrap();
        let updated = guard
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .unwrap();
        let run = &updated["subagentRuns"][0];
        assert_eq!(run["status"], "failed");
        assert_eq!(run["latestActivity"], "Provider rate limit exceeded");
        let run_items = run["items"].as_array().expect("run items");
        assert!(
            run_items.is_empty(),
            "expected child-backed parent run items to stay empty, got: {run_items:?}"
        );
    }

    let detail = build_subagent_detail(&parent_id, "sub_fail_1")
        .expect("subagent detail should reconstruct child turn failure");
    let detail_items = detail["items"].as_array().expect("detail items");
    assert!(
        detail_items.iter().any(|it| {
            it.get("kind").and_then(Value::as_str) == Some("error")
                && it.get("text").and_then(Value::as_str) == Some("Provider rate limit exceeded")
        }),
        "expected canonical error item in detail items, got: {detail_items:?}"
    );
}

#[test]
fn reconcile_duplicate_subagent_state_downgrades_manage_subagents_and_inherits_parent_model() {
    let tid = format!("phantom-clean-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "Parent", "antigravity", None);
    thread["model"] = json!("gemini-4-argon");
    thread["items"] = json!([
        {
            "id": "t_manage_1",
            "kind": "tool",
            "toolName": "manage_subagents",
            "toolKind": "subagent",
            "title": "Subagent · Subagent",
            "detail": "",
            "text": "You have 1 active subagent(s):\n[]",
            "status": "completed",
            "subagentMeta": {
                "subagentId": "t_manage_1",
                "role": "Subagent",
                "provider": "antigravity",
                "model": null,
                "status": "completed",
                "stepCount": 0
            }
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": "t_manage_1",
            "parentThreadId": tid,
            "parentToolCallId": "t_manage_1",
            "role": "Subagent",
            "provider": "antigravity",
            "model": null,
            "status": "completed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100
        }
    ]);

    reconcile_duplicate_subagent_state(&mut thread);

    assert_eq!(thread["items"][0]["toolKind"], "dynamicToolCall");
    assert!(thread["items"][0].get("subagentMeta").is_none());
    assert!(
        thread["subagentRuns"].as_array().unwrap().is_empty(),
        "phantom manage_subagents run must be pruned"
    );

    // Also verify record_subagent_tool_call resolves "inherit"/missing model to parent's model
    threads().lock().unwrap().push(thread);
    let invoke_item = acp_tool_to_chat_item(&build_acp_tool_call(
        "t_invoke_1".into(),
        "invoke_subagent",
        json!({
            "Role": "Spec Verifier",
            "TypeName": "research",
            "Prompt": "Verify ODD",
            "Model": "inherit"
        }),
        "running".into(),
        None, None, None, None, None, None, None, None,
    ));
    {
        let mut guard = threads().lock().unwrap();
        let t = guard.iter_mut().find(|t| t["id"] == tid).unwrap();
        upsert_item(t, &invoke_item);
    }
    record_subagent_tool_call(&tid, &invoke_item);

    let (run_model, item_model) = {
        let guard = threads().lock().unwrap();
        let updated = guard.iter().find(|t| t["id"] == tid).unwrap();
        let run_model = updated["subagentRuns"][0]["model"].clone();
        let item_model = updated["items"]
            .as_array()
            .and_then(|arr| arr.iter().find(|it| it["id"] == "t_invoke_1"))
            .and_then(|it| it.pointer("/subagentMeta/model"))
            .cloned()
            .unwrap_or(Value::Null);
        (run_model, item_model)
    };
    assert_eq!(run_model, "gemini-4-argon");
    assert_eq!(item_model, "gemini-4-argon");
}

#[test]
fn reconcile_native_antigravity_subagents_surfaces_missed_invoke_with_inherited_model_and_transcript() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!("kite-agy-reconcile-{}", uuid::Uuid::new_v4().simple()));
    let _dir_guard = TempDirGuard(root.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    let cid = format!("cid-agy-{}", uuid::Uuid::new_v4().simple());
    let child_logs = root.join(&cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::create_dir_all(&child_logs).unwrap();

    let child_transcript = child_logs.join("transcript.jsonl");
    let child_lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-15T12:00:05Z",
            "tool_calls": [
                {
                    "id": "child_tc_1",
                    "name": "run_command",
                    "args": { "CommandLine": "npx vitest run" }
                }
            ]
        })
        .to_string(),
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-15T12:00:08Z",
            "content": "Verified thread checks cleanly."
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(&child_transcript, child_lines).unwrap();

    let child_uri = child_transcript.to_string_lossy().to_string();
    let parent_lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-15T12:00:01Z",
            "tool_calls": [
                {
                    "id": "call_invoke_1",
                    "name": "invoke_subagent",
                    "args": {
                        "Role": "Spec Verifier",
                        "TypeName": "research",
                        "Prompt": "Audit thread",
                        "Model": "inherit"
                    }
                }
            ]
        })
        .to_string(),
        json!({
            "type": "TOOL_RESPONSE",
            "created_at": "2026-11-15T12:00:02Z",
            "content": json!({
                "conversationId": cid,
                "logAbsoluteUri": child_uri
            }).to_string()
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(parent_logs.join("transcript_full.jsonl"), parent_lines).unwrap();

    let tid = format!("agy-parent-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Parent", "antigravity", None);
    thread["model"] = json!("gemini-4-argon");
    thread["providerSessionId"] = json!("parent-session-test");
    thread["items"] = json!([
        {
            "id": "u_1",
            "kind": "user",
            "text": "Audit thread",
            "createdAtUnixMs": 100
        },
        {
            "id": "t_manage_1",
            "kind": "tool",
            "toolName": "manage_subagents",
            "toolKind": "subagent",
            "title": "Subagent · Subagent",
            "detail": "",
            "text": json!([{
                "conversationId": cid,
                "role": "Spec Verifier",
                "type": "research",
                "state": "idle",
                "transcript": child_uri
            }]).to_string(),
            "status": "completed",
            "createdAtUnixMs": 200,
            "subagentMeta": {
                "subagentId": "t_manage_1",
                "role": "Subagent",
                "provider": "antigravity",
                "model": null,
                "status": "completed",
                "stepCount": 0
            }
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": "t_manage_1",
            "parentThreadId": tid,
            "parentToolCallId": "t_manage_1",
            "role": "Subagent",
            "provider": "antigravity",
            "model": null,
            "status": "completed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 200,
            "updatedAtUnixMs": 200
        }
    ]);

    hydrate_antigravity_subagents_with_logs_dir(&mut thread, Some(&parent_logs));

    let items = thread["items"].as_array().unwrap();
    let manage_item = items.iter().find(|it| it["id"] == "t_manage_1").unwrap();
    assert_eq!(manage_item["toolKind"], "dynamicToolCall");
    assert!(manage_item.get("subagentMeta").is_none());

    let invoke_item = items
        .iter()
        .find(|it| it.pointer("/subagentMeta/subagentId").and_then(Value::as_str) == Some(cid.as_str()))
        .expect("reconciled invoke_subagent item must exist");
    assert_eq!(invoke_item["toolKind"], "subagent");
    assert_eq!(invoke_item["subagentMeta"]["role"], "Spec Verifier");
    assert_eq!(invoke_item["subagentMeta"]["typeName"], "research");
    assert_eq!(invoke_item["subagentMeta"]["model"], "gemini-4-argon");
    assert_eq!(invoke_item["subagentMeta"]["prompt"], "Audit thread");
    assert!(invoke_item["subagentMeta"]["stepCount"].as_u64().unwrap_or(0) > 0);

    let runs = thread["subagentRuns"].as_array().unwrap();
    assert_eq!(runs.len(), 1, "phantom run must be gone and canonical run kept: {runs:?}");
    let run = &runs[0];
    assert_eq!(run["subagentId"], cid);
    assert_eq!(run["model"], "gemini-4-argon");
    assert_eq!(run["role"], "Spec Verifier");
    assert!(run["stepCount"].as_u64().unwrap_or(0) > 0);
    assert!(!run["items"].as_array().unwrap().is_empty());
}

#[test]
fn reconcile_native_antigravity_settles_running_discoveries_on_idle_parent_and_skips_clean_reload() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!("kite-agy-settled-{}", uuid::Uuid::new_v4().simple()));
    let _dir_guard = TempDirGuard(root.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    let cid = format!("cid-settled-{}", uuid::Uuid::new_v4().simple());
    let child_logs = root.join(&cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::create_dir_all(&child_logs).unwrap();

    let child_transcript = child_logs.join("transcript.jsonl");
    std::fs::write(
        &child_transcript,
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-15T12:00:05Z",
            "content": "Completed verification."
        })
        .to_string(),
    )
    .unwrap();
    let child_uri = child_transcript.to_string_lossy().to_string();

    // Parent transcript has TOOL_RESPONSE without manage_subagents status rows
    let parent_lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-15T12:00:01Z",
            "tool_calls": [{
                "id": "call_inv_settled",
                "name": "invoke_subagent",
                "args": { "Role": "Idle Checker", "TypeName": "research", "Prompt": "Check", "Model": "inherit" }
            }]
        })
        .to_string(),
        json!({
            "type": "TOOL_RESPONSE",
            "created_at": "2026-11-15T12:00:02Z",
            "content": json!({
                "conversationId": cid,
                "logAbsoluteUri": child_uri
            }).to_string()
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(parent_logs.join("transcript_full.jsonl"), parent_lines).unwrap();

    let tid = format!("agy-idle-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Settled Parent", "antigravity", None);
    thread["model"] = json!("gemini-4-argon");
    thread["providerSessionId"] = json!("parent-session-settled");
    thread["status"] = json!("idle");

    hydrate_antigravity_subagents_with_logs_dir(&mut thread, Some(&parent_logs));

    let items = thread["items"].as_array().unwrap();
    let invoke_item = items
        .iter()
        .find(|it| it.pointer("/subagentMeta/subagentId").and_then(Value::as_str) == Some(cid.as_str()))
        .expect("discovered invoke_subagent item");
    assert_eq!(invoke_item["status"], "completed");
    assert_eq!(invoke_item["streaming"], false);
    assert_eq!(invoke_item["subagentMeta"]["status"], "completed");

    let run = &thread["subagentRuns"][0];
    assert_eq!(run["status"], "completed");
    assert!(run.get("completedAtUnixMs").and_then(Value::as_i64).is_some());

    // Once hydrated, ordinary settled Antigravity thread must NOT re-trigger transcript reload
    assert!(
        !needs_antigravity_transcript_reconcile(&thread),
        "clean settled Antigravity thread must skip disk transcript parsing on load"
    );

    // An ordinary Antigravity thread without subagent items/runs must also skip disk reconcile
    let clean_settled = blank_thread("clean-agy-1", None, "Clean", "antigravity", None);
    assert!(!needs_antigravity_transcript_reconcile(&clean_settled));
}

#[test]
fn reconcile_preserves_real_terminal_zero_step_unmodeled_subagent_and_filters_spawn_inherit() {
    let tid = format!("real-zero-step-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "Unmodeled Parent", "antigravity", None);
    thread["model"] = json!("automatic");
    thread["items"] = json!([
        {
            "id": "t_real_fail",
            "kind": "tool",
            "toolName": "invoke_subagent",
            "toolKind": "subagent",
            "title": "Subagent · Subagent",
            "detail": "",
            "text": "Timed out",
            "status": "failed",
            "streaming": false,
            "subagentMeta": {
                "subagentId": "t_real_fail",
                "role": "Subagent",
                "provider": "antigravity",
                "model": null,
                "status": "failed",
                "stepCount": 0
            }
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": "t_real_fail",
            "parentThreadId": tid,
            "parentToolCallId": "t_real_fail",
            "role": "Subagent",
            "provider": "antigravity",
            "model": null,
            "status": "failed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100,
            "completedAtUnixMs": 150
        },
        {
            "subagentId": "t_orphan_ghost",
            "parentThreadId": tid,
            "parentToolCallId": "t_orphan_ghost",
            "role": "Subagent",
            "provider": "antigravity",
            "model": null,
            "status": "completed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100,
            "completedAtUnixMs": 150
        }
    ]);

    reconcile_duplicate_subagent_state(&mut thread);

    let runs = thread["subagentRuns"].as_array().unwrap();
    assert_eq!(runs.len(), 1, "real 0-step failed run must survive while orphan ghost is pruned: {runs:?}");
    assert_eq!(runs[0]["subagentId"], "t_real_fail");
    assert!(!needs_antigravity_transcript_reconcile(&thread));

    // Also verify spawn_child_subagent_thread filters literal "inherit" model and neither clones heavy parent nor hardcodes a model id when unconfigured
    let pid = format!("spawn-inherit-parent-{}", uuid::Uuid::new_v4().simple());
    let _p_cleanup = CleanupThread(pid.clone());
    let mut parent = blank_thread(&pid, None, "Parent", "antigravity", None);
    parent["model"] = json!("gemini-4-argon");
    threads().lock().unwrap().push(parent);

    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(pid),
        provider: Some("antigravity".into()),
        model: Some("inherit".into()),
        effort: None,
        role: Some("Spawned Worker".into()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".into(),
        fallback_cwd: None,
        task: "Check".into(),
    })
    .expect("spawn child");
    let _c_cleanup = CleanupThread(spawned.child_thread_id.clone());
    assert_eq!(spawned.model, None);
}

#[test]
fn errored_parent_keeps_child_completed_when_its_transcript_ended_with_a_final_response() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!("kite-agy-errored-{}", uuid::Uuid::new_v4().simple()));
    let _dir_guard = TempDirGuard(root.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();

    let make_child = |name: &str, last_step: Value| -> (String, String) {
        let cid = format!("cid-{name}-{}", uuid::Uuid::new_v4().simple());
        let logs = root.join(&cid).join(".system_generated").join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let transcript = logs.join("transcript.jsonl");
        std::fs::write(&transcript, last_step.to_string()).unwrap();
        (cid, transcript.to_string_lossy().to_string())
    };
    let (done_cid, done_uri) = make_child(
        "done",
        json!({ "type": "PLANNER_RESPONSE", "status": "DONE", "content": "{\"findings\":[]}" }),
    );
    let (cut_cid, cut_uri) = make_child(
        "cut",
        json!({
            "type": "PLANNER_RESPONSE",
            "status": "DONE",
            "content": "Reading files",
            "tool_calls": [{ "id": "c1", "name": "view_file", "args": {} }]
        }),
    );

    let mut lines = Vec::new();
    for (idx, (cid, uri)) in [(&done_cid, &done_uri), (&cut_cid, &cut_uri)].into_iter().enumerate() {
        lines.push(
            json!({
                "type": "PLANNER_RESPONSE",
                "created_at": format!("2026-11-15T12:00:0{}Z", idx * 2 + 1),
                "tool_calls": [{
                    "id": format!("call_inv_{idx}"),
                    "name": "invoke_subagent",
                    "args": { "Role": format!("Checker {idx}"), "TypeName": "research", "Prompt": "Check", "Model": "inherit" }
                }]
            })
            .to_string(),
        );
        lines.push(
            json!({
                "type": "TOOL_RESPONSE",
                "created_at": format!("2026-11-15T12:00:0{}Z", idx * 2 + 2),
                "content": json!({ "conversationId": cid, "logAbsoluteUri": uri }).to_string()
            })
            .to_string(),
        );
    }
    std::fs::write(parent_logs.join("transcript_full.jsonl"), lines.join("\n")).unwrap();

    let tid = format!("agy-errored-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Errored Parent", "antigravity", None);
    thread["model"] = json!("gemini-4-argon");
    thread["providerSessionId"] = json!("parent-session-errored");
    thread["status"] = json!("error");

    hydrate_antigravity_subagents_with_logs_dir(&mut thread, Some(&parent_logs));

    let status_of = |cid: &str| {
        thread["subagentRuns"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["subagentId"] == cid)
            .map(|r| r["status"].clone())
    };
    assert_eq!(status_of(&done_cid), Some(json!("completed")));
    assert_eq!(status_of(&cut_cid), Some(json!("failed")));
}

#[test]
fn latest_activity_never_surfaces_raw_json_reports() {
    let report = json!({
        "findings": [{ "location": "a.rs:1", "claim": "x" }, { "location": "b.rs:2", "claim": "y" }]
    })
    .to_string();
    let (_, activity) = summarize_run_progress(&[json!({ "kind": "assistant", "text": report })]);
    assert_eq!(activity.as_deref(), Some("Reported 2 findings"));

    let (_, truncated) =
        summarize_run_progress(&[json!({ "kind": "assistant", "text": "{\"findings\":[{\"loc" })]);
    assert_eq!(truncated.as_deref(), Some("Returned a structured report"));

    let (_, prose) =
        summarize_run_progress(&[json!({ "kind": "assistant", "text": "All good.\nDetails follow." })]);
    assert_eq!(prose.as_deref(), Some("All good."));
}

#[test]
fn reconcile_native_antigravity_preserves_completed_subagent_while_parent_is_running_and_ignores_missing_uri() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!(
        "kite-agy-completed-parent-active-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let _dir_guard = TempDirGuard(root.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    let cid_existing = format!("cid-done-{}", uuid::Uuid::new_v4().simple());
    let cid_new_done = format!("cid-new-done-{}", uuid::Uuid::new_v4().simple());
    let logs_existing = root.join(&cid_existing).join(".system_generated").join("logs");
    let logs_new_done = root.join(&cid_new_done).join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::create_dir_all(&logs_existing).unwrap();
    std::fs::create_dir_all(&logs_new_done).unwrap();

    // Existing subagent already completed earlier; another newly discovered invoke's transcript also finished.
    let existing_uri = logs_existing.join("transcript.jsonl").to_string_lossy().to_string();
    let new_done_uri = logs_new_done.join("transcript.jsonl").to_string_lossy().to_string();
    std::fs::write(
        &new_done_uri,
        json!({ "type": "PLANNER_RESPONSE", "status": "DONE", "content": "Finished check." }).to_string(),
    )
    .unwrap();

    let parent_lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-17T20:00:01Z",
            "tool_calls": [
                { "id": "inv_1", "name": "invoke_subagent", "args": { "Role": "First Verifier", "TypeName": "research", "Prompt": "P1" } },
                { "id": "inv_2", "name": "invoke_subagent", "args": { "Role": "Second Verifier", "TypeName": "research", "Prompt": "P2" } }
            ]
        })
        .to_string(),
        json!({
            "type": "GENERIC",
            "created_at": "2026-11-17T20:00:02Z",
            "content": format!("Created the following subagent:\n{}", json!({ "conversationId": cid_existing, "logAbsoluteUri": existing_uri }))
        })
        .to_string(),
        json!({
            "type": "GENERIC",
            "created_at": "2026-11-17T20:00:03Z",
            "content": format!("Created the following subagent:\n{}", json!({ "conversationId": cid_new_done, "logAbsoluteUri": new_done_uri }))
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(parent_logs.join("transcript_full.jsonl"), parent_lines).unwrap();

    let tid = format!("agy-active-parent-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Active Parent", "antigravity", None);
    thread["model"] = json!("gemini-4-hydrogen");
    thread["providerSessionId"] = json!("parent-session-active");
    thread["status"] = json!("running");
    thread["items"] = json!([
        {
            "id": "call_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · First Verifier",
            "status": "completed",
            "streaming": false,
            "subagentMeta": {
                "subagentId": cid_existing,
                "role": "First Verifier",
                "model": "gemini-4-hydrogen",
                "status": "completed",
                "transcriptUri": existing_uri,
                "stepCount": 5
            }
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": cid_existing,
            "parentThreadId": tid,
            "parentToolCallId": "call_1",
            "role": "First Verifier",
            "model": "gemini-4-hydrogen",
            "status": "completed",
            "transcriptUri": existing_uri,
            "stepCount": 5,
            "items": [{ "id": "s1", "kind": "assistant", "text": "Done" }],
            "completedAtUnixMs": 1000
        }
    ]);

    hydrate_antigravity_subagents_with_logs_dir(&mut thread, Some(&parent_logs));

    let runs = thread["subagentRuns"].as_array().unwrap();
    let existing_run = runs.iter().find(|r| r["subagentId"] == cid_existing).unwrap();
    assert_eq!(existing_run["status"], json!("completed"), "existing completed run must never regress to running");
    let new_done_run = runs.iter().find(|r| r["subagentId"] == cid_new_done).unwrap();
    assert_eq!(new_done_run["status"], json!("completed"), "completed child transcript must stay completed even while parent is running");

    let items = thread["items"].as_array().unwrap();
    let existing_item = items.iter().find(|it| it["id"] == "call_1").unwrap();
    assert_eq!(existing_item["status"], json!("completed"));
    assert_eq!(existing_item["streaming"], json!(false));
    assert_eq!(existing_item["subagentMeta"]["status"], json!("completed"));

    // Missing local transcript files with empty items must not infinitely re-trigger disk reconcile
    let mut missing_uri_thread = blank_thread("missing-uri-thread", None, "Missing URI", "antigravity", None);
    missing_uri_thread["providerSessionId"] = json!("parent-session-active");
    missing_uri_thread["subagentRuns"] = json!([{
        "subagentId": "sub-missing",
        "role": "Subagent",
        "model": "gemini-4-hydrogen",
        "status": "completed",
        "transcriptUri": root.join("nonexistent-missing-transcript.jsonl").to_string_lossy().to_string(),
        "items": []
    }]);
    assert!(
        !needs_antigravity_transcript_reconcile(&missing_uri_thread),
        "nonexistent local transcriptUri must not trigger endless reconcile loops on load"
    );
}

#[test]
fn parse_antigravity_parent_transcript_ignores_command_stdout_conversation_ids() {
    struct TempDirGuard(std::path::PathBuf);
    impl Drop for TempDirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    let root = std::env::temp_dir().join(format!(
        "kite-agy-stdout-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let _dir_guard = TempDirGuard(root.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();

    // Parent ran a shell test printing conversationId JSON without ever calling invoke_subagent
    let parent_lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-17T20:00:01Z",
            "tool_calls": [
                { "id": "call_cmd", "name": "run_command", "args": { "CommandLine": "cargo test" } }
            ]
        })
        .to_string(),
        json!({
            "type": "GENERIC",
            "created_at": "2026-11-17T20:00:02Z",
            "content": "let agy_out = r#\"{\"conversationId\":\"sub-conv-42\",\"logAbsoluteUri\":\"file:///tmp/transcript.jsonl\"}\"#;"
        })
        .to_string(),
        json!({
            "type": "SYSTEM_MESSAGE",
            "created_at": "2026-11-17T20:00:03Z",
            "content": "{\"conversationId\":\"sys-conv-99\"}"
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(parent_logs.join("transcript_full.jsonl"), parent_lines).unwrap();

    let tid = format!("agy-stdout-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Cmd Stdout", "antigravity", None);
    thread["providerSessionId"] = json!("parent-session-stdout");

    hydrate_antigravity_subagents_with_logs_dir(&mut thread, Some(&parent_logs));

    let runs = thread["subagentRuns"].as_array().cloned().unwrap_or_default();
    assert!(runs.is_empty(), "command stdout must never invent phantom subagentRuns: {runs:?}");
    let subagent_items: Vec<_> = thread["items"]
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|it| it.get("toolKind").and_then(Value::as_str) == Some("subagent") || it.get("subagentMeta").is_some())
        .collect();
    assert!(subagent_items.is_empty(), "command stdout must never invent phantom subagent items: {subagent_items:?}");
}

#[test]
fn parse_transcript_jsonl_strips_system_message_envelopes_and_skips_protocol_only_entries() {
    let lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "content": "user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] sender=sub1\n</SYSTEM_MESSAGE>"
        })
        .to_string(),
        json!({
            "type": "PLANNER_RESPONSE",
            "content": "Part one.\n<SYSTEM_MESSAGE>\n[Message] sender=sub2\n</SYSTEM_MESSAGE>Part two."
        })
        .to_string(),
        json!({
            "type": "PLANNER_RESPONSE",
            "content": "Discussing `<SYSTEM_MESSAGE>` tags in prose."
        })
        .to_string(),
        json!({
            "type": "assistant",
            "message": {
                "content": [
                    {
                        "type": "text",
                        "text": "user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] sender=sub3\n</SYSTEM_MESSAGE>"
                    }
                ]
            }
        })
        .to_string(),
    ]
    .join("\n");

    let items = parse_transcript_jsonl(&lines, "sub-clean");
    assert_eq!(items.len(), 2, "protocol-only entry must not produce an empty assistant item: {items:?}");
    assert_eq!(items[0]["text"], json!("Part one.\n\nPart two."));
    assert_eq!(items[1]["text"], json!("Discussing `<SYSTEM_MESSAGE>` tags in prose."));
}

#[test]
fn transcript_sync_and_reconcile_settle_completed_subagents_flush_unterminated_lines_prune_phantoms_and_downgrade_send_message() {
    let root = std::env::temp_dir().join(format!("kite-sub-settle-{}", uuid::Uuid::new_v4().simple()));
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    let eof_cid = format!("sub-eof-{}", uuid::Uuid::new_v4().simple());
    let eof_logs = root.join(&eof_cid).join(".system_generated").join("logs");
    let prior_cid = format!("sub-prior-{}", uuid::Uuid::new_v4().simple());
    let prior_logs = root.join(&prior_cid).join(".system_generated").join("logs");
    let active_cid = format!("sub-disc-{}", uuid::Uuid::new_v4().simple());
    let active_logs = root.join(&active_cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::create_dir_all(&eof_logs).unwrap();
    std::fs::create_dir_all(&prior_logs).unwrap();
    std::fs::create_dir_all(&active_logs).unwrap();

    // 1. Write child transcript WITHOUT a trailing newline on the final PLANNER_RESPONSE line.
    let eof_file = eof_logs.join("transcript.jsonl");
    let eof_content = format!(
        "{}\n{}",
        json!({ "step_index": 0, "type": "USER_INPUT", "status": "DONE", "content": "implement T15" }),
        json!({ "step_index": 1, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Implemented and verified T15." })
    );
    std::fs::write(&eof_file, eof_content.as_bytes()).unwrap();

    let mut tail = TranscriptTailState::new();
    let ended = child_transcript_ended_with_final_response(Some(&format!(
        "file:///{}",
        eof_file.to_string_lossy().replace('\\', "/")
    )));
    assert!(ended, "child_transcript_ended_with_final_response must detect final PLANNER_RESPONSE without trailing newline");
    let inc_items = tail.read_incremental_items(&eof_file, &eof_cid, ended);
    assert_eq!(
        inc_items.len(),
        2,
        "read_incremental_items with ended=true must flush a complete final JSON line even without trailing newline: {inc_items:?}"
    );

    // 2. Write prior-session child transcript and current-session discovered child transcript.
    let prior_file = prior_logs.join("transcript.jsonl");
    std::fs::write(
        &prior_file,
        format!(
            "{}\n",
            json!({ "step_index": 10, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Prior session subagent finished." })
        ),
    )
    .unwrap();
    let active_file = active_logs.join("transcript.jsonl");
    std::fs::write(
        &active_file,
        format!(
            "{}\n",
            json!({ "step_index": 5, "type": "PLANNER_RESPONSE", "status": "DONE", "tool_calls": [], "content": "Discovered subagent finished." })
        ),
    )
    .unwrap();

    // 3. Parent transcript has invoke_subagent for `active_cid` AND a completed background task `task-508`.
    let parent_lines = [
        json!({
            "step_index": 1,
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-18T00:00:01Z",
            "tool_calls": [{
                "name": "invoke_subagent",
                "args": { "Role": "Spec Verifier", "Prompt": "Verify specs", "Model": "inherit" }
            }]
        })
        .to_string(),
        json!({
            "step_index": 2,
            "type": "GENERIC",
            "created_at": "2026-11-18T00:00:02Z",
            "content": format!("Created the following subagent:\n{}", json!({
                "conversationId": active_cid,
                "logAbsoluteUri": format!("file:///{}", active_file.to_string_lossy().replace('\\', "/"))
            }))
        })
        .to_string(),
        json!({
            "step_index": 508,
            "type": "GENERIC",
            "status": "RUNNING",
            "created_at": "2026-11-18T00:01:00Z",
            "content": "Tool is running as a background task with task id: parent-sess/task-508\n"
        })
        .to_string(),
        json!({
            "step_index": 514,
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "created_at": "2026-11-18T00:01:10Z",
            "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-18T00:01:10Z sender=parent-sess/task-508 priority=MESSAGE_PRIORITY_HIGH content=Task id \"parent-sess/task-508\" finished with result:\nCommand exited with code 0.\n\nCommand output:\nTSC CLEAN\n</SYSTEM_MESSAGE>"
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(parent_logs.join("transcript_full.jsonl"), parent_lines).unwrap();

    let tid = format!("thread-sub-settle-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let eof_uri = format!("file:///{}", eof_file.to_string_lossy().replace('\\', "/"));
    let prior_uri = format!("file:///{}", prior_file.to_string_lossy().replace('\\', "/"));
    let active_uri = format!("file:///{}", active_file.to_string_lossy().replace('\\', "/"));

    let mut thread = blank_thread(&tid, None, "Subagent Settle Test", "antigravity", None);
    thread["status"] = json!("running");
    thread["model"] = json!("gemini-4-argon");
    thread["providerSessionId"] = json!("parent-sess");
    thread["items"] = json!([
        {
            "id": "t_run1_239",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · EOF Writer",
            "status": "failed",
            "streaming": false,
            "text": "Interrupted before completion; retried in subsequent steps.",
            "subagentMeta": {
                "subagentId": eof_cid,
                "role": "EOF Writer",
                "status": "running",
                "transcriptUri": eof_uri,
                "stepCount": 1
            }
        },
        {
            "id": "t_run1_240",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Prior Session Writer",
            "status": "failed",
            "streaming": false,
            "text": "Interrupted before completion; retried in subsequent steps.",
            "subagentMeta": {
                "subagentId": prior_cid,
                "role": "Prior Session Writer",
                "status": "running",
                "transcriptUri": prior_uri,
                "stepCount": 1
            }
        },
        {
            "id": "sub_sub-conv-42",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Subagent",
            "status": "completed",
            "streaming": false,
            "text": "",
            "subagentMeta": {
                "subagentId": "sub-conv-42",
                "role": "Subagent",
                "status": "completed",
                "transcriptUri": "file:///C:/nonexistent/sub-conv-42/transcript.jsonl",
                "stepCount": 0
            }
        },
        {
            "id": "t_91db3537_415",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Subagent",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": 1_899_999_999_000i64,
            "text": "",
            "subagentMeta": {
                "subagentId": "t_91db3537_415",
                "role": "Subagent",
                "status": "completed",
                "stepCount": 0
            }
        },
        {
            "id": format!("sub_{active_cid}"),
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Spec Verifier",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": 1_700_000_000_000i64,
            "text": "",
            "subagentMeta": {
                "subagentId": active_cid,
                "role": "Spec Verifier",
                "status": "running",
                "transcriptUri": active_uri,
                "stepCount": 1
            }
        },
        {
            "id": "t_run1_402",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "send_message",
            "title": "Subagent · Subagent",
            "status": "completed",
            "streaming": false,
            "text": "Message sent.",
            "subagentMeta": {
                "subagentId": active_cid,
                "role": "Subagent",
                "status": "completed",
                "stepCount": 0
            }
        },
        {
            "id": "t_run1_46",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Run frontend tests",
            "status": "completed",
            "streaming": false,
            "text": "The following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-18T00:00:10Z sender=parent-sess/task-46 priority=MESSAGE_PRIORITY_HIGH content=Task id \"parent-sess/task-46\" finished with result:\nCommand exited with code 0.\n\nCommand output:\nVITEST PASS\n</SYSTEM_MESSAGE>"
        },
        {
            "id": "t_run1_508",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Run `npx tsc --noEmit`",
            "status": "running",
            "streaming": true,
            "text": "Tool is running as a background task with task id: parent-sess/task-508\n"
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": eof_cid,
            "parentThreadId": tid,
            "parentToolCallId": "t_run1_239",
            "role": "EOF Writer",
            "status": "running",
            "transcriptUri": eof_uri,
            "stepCount": 1,
            "items": []
        },
        {
            "subagentId": prior_cid,
            "parentThreadId": tid,
            "parentToolCallId": "t_run1_240",
            "role": "Prior Session Writer",
            "status": "running",
            "transcriptUri": prior_uri,
            "stepCount": 1,
            "items": []
        },
        {
            "subagentId": "sub-conv-42",
            "parentThreadId": tid,
            "parentToolCallId": "sub_sub-conv-42",
            "role": "Subagent",
            "status": "completed",
            "transcriptUri": "file:///C:/nonexistent/sub-conv-42/transcript.jsonl",
            "stepCount": 0,
            "items": []
        },
        {
            "subagentId": "t_91db3537_415",
            "parentThreadId": tid,
            "parentToolCallId": "t_91db3537_415",
            "role": "Subagent",
            "status": "completed",
            "stepCount": 0,
            "items": []
        },
        {
            "subagentId": active_cid,
            "parentThreadId": tid,
            "parentToolCallId": format!("sub_{active_cid}"),
            "role": "Spec Verifier",
            "status": "running",
            "transcriptUri": active_uri,
            "stepCount": 1,
            "items": []
        }
    ]);
    threads().lock().unwrap().push(thread);

    // Syncing `eof_cid` directly must transition both run and parent item to completed and clear bogus interrupted text.
    sync_transcript_file(&tid, &eof_cid, &eof_uri);
    {
        let mut list = threads().lock().unwrap();
        let stored = list.iter_mut().find(|t| t["id"] == tid).unwrap();
        hydrate_antigravity_subagents_with_logs_dir(stored, Some(&parent_logs));
    }

    let final_thread = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == tid)
        .cloned()
        .unwrap();
    let final_items = final_thread["items"].as_array().unwrap();
    let final_runs = final_thread["subagentRuns"].as_array().unwrap();

    // Phantom `sub_sub-conv-42` and `t_91db3537_415` must be gone from both items and runs.
    assert!(
        !final_items.iter().any(|it| it["id"] == "sub_sub-conv-42" || it["id"] == "t_91db3537_415"),
        "phantom placeholders must be pruned from items: {final_items:?}"
    );
    assert!(
        !final_runs.iter().any(|r| r["subagentId"] == "sub-conv-42" || r["subagentId"] == "t_91db3537_415"),
        "phantom placeholders must be pruned from subagentRuns: {final_runs:?}"
    );

    // `eof_cid`, `prior_cid`, and `active_cid` must all be completed with cleared interrupted text.
    for (item_id, cid) in [
        ("t_run1_239", eof_cid.as_str()),
        ("t_run1_240", prior_cid.as_str()),
        (&format!("sub_{active_cid}"), active_cid.as_str()),
    ] {
        let it = final_items.iter().find(|i| i["id"] == item_id).expect(item_id);
        assert_eq!(it["status"], json!("completed"), "item {item_id} must be completed");
        assert_eq!(it["streaming"], json!(false));
        assert_eq!(it["subagentMeta"]["status"], json!("completed"));
        assert_eq!(it["text"], json!(""), "bogus interrupted text on {item_id} must be cleared");
        let run = final_runs.iter().find(|r| r["subagentId"] == cid).expect(cid);
        assert_eq!(run["status"], json!("completed"), "run {cid} must be completed");
        assert!(run["completedAtUnixMs"].as_i64().is_some());
    }

    // `send_message` item (`t_run1_402`) must be downgraded from `subagent` to `dynamicToolCall` without killing `active_cid` run.
    let send_it = final_items.iter().find(|i| i["id"] == "t_run1_402").expect("send_message item");
    assert_eq!(send_it["toolKind"], json!("dynamicToolCall"));
    assert!(send_it.get("subagentMeta").is_none());

    // Background `run_command` items `t_run1_46` and `t_run1_508` must be completed and free of `<SYSTEM_MESSAGE>`.
    for cmd_id in ["t_run1_46", "t_run1_508"] {
        let cmd_it = final_items.iter().find(|i| i["id"] == cmd_id).expect(cmd_id);
        assert_eq!(cmd_it["status"], json!("completed"), "{cmd_id} must be completed");
        assert_eq!(cmd_it["streaming"], json!(false));
        let txt = cmd_it["text"].as_str().unwrap_or("");
        assert!(
            !txt.contains("<SYSTEM_MESSAGE>") && !txt.contains("Tool is running as a background task"),
            "{cmd_id} text must be clean command output, got: {txt}"
        );
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn async_invoke_subagent_launch_stays_running_until_transcript_ends_and_placeholder_adopts_live() {
    let root = std::env::temp_dir().join(format!(
        "kite-async-invoke-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let child_cid = format!("cid-async-{}", uuid::Uuid::new_v4().simple());
    let child_logs = root.join(&child_cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&child_logs).unwrap();
    let child_file = child_logs.join("transcript.jsonl");
    // Child transcript is still mid-execution (tool call with no final PLANNER_RESPONSE yet).
    std::fs::write(
        &child_file,
        format!(
            "{}\n",
            json!({
                "step_index": 0,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [{ "id": "tc1", "name": "read_file", "args": { "Path": "src/App.tsx" } }],
                "content": ""
            })
        ),
    )
    .unwrap();
    let child_uri = format!("file:///{}", child_file.to_string_lossy().replace('\\', "/"));

    let tid = format!("thread-async-invoke-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "Async Launch Test", "antigravity", None);
    thread["status"] = json!("running");
    thread["model"] = json!("gemini-4-hydrogen");

    // 1. Direct invoke_subagent completion receipt with live child transcript must keep status "running".
    let invoke_out = format!(
        "Created the following subagent:\n{}",
        json!({ "conversationId": child_cid, "logAbsoluteUri": child_uri })
    );
    let invoke_item = acp_tool_to_chat_item(&build_acp_tool_call(
        "t_run_inv1".into(),
        "invoke_subagent",
        json!({
            "Role": "Async Explorer",
            "TypeName": "research",
            "Prompt": "Explore codebase",
            "Model": "inherit"
        }),
        "completed".into(),
        Some(invoke_out),
        None, None, None, None, None, None, None,
    ));
    upsert_item(&mut thread, &invoke_item);
    threads().lock().unwrap().push(thread);

    record_subagent_tool_call(&tid, &invoke_item);

    let snap = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == tid)
        .cloned()
        .unwrap();
    assert_eq!(
        snap["subagentRuns"][0]["status"],
        json!("running"),
        "async invoke_subagent launch must stay running while child transcript is active"
    );
    assert!(
        snap["subagentRuns"][0].get("completedAtUnixMs").is_none_or(Value::is_null),
        "async invoke_subagent launch must not record completedAtUnixMs at +2s"
    );
    let stored_item = snap["items"].as_array().unwrap().iter().find(|it| it["id"] == "t_run_inv1").unwrap();
    assert_eq!(stored_item["status"], json!("running"));
    assert_eq!(stored_item["subagentMeta"]["status"], json!("running"));

    // 2. Unbound 0-step placeholder prematurely marked "completed" must adopt into "running" when child is still active.
    let tid2 = format!("thread-async-ph-{}", uuid::Uuid::new_v4().simple());
    let _cleanup2 = CleanupThread(tid2.clone());
    let parent_logs = root.join("parent").join(".system_generated").join("logs");
    std::fs::create_dir_all(&parent_logs).unwrap();
    std::fs::write(
        parent_logs.join("transcript_full.jsonl"),
        [
            json!({
                "step_index": 1,
                "type": "PLANNER_RESPONSE",
                "tool_calls": [{ "name": "invoke_subagent", "args": { "Role": "Live Explorer", "Prompt": "Map", "Model": "inherit" } }]
            })
            .to_string(),
            json!({
                "step_index": 2,
                "type": "GENERIC",
                "content": format!("Created the following subagent:\n{}", json!({ "conversationId": child_cid, "logAbsoluteUri": child_uri }))
            })
            .to_string(),
        ]
        .join("\n"),
    )
    .unwrap();
    let mut thread2 = blank_thread(&tid2, None, "Placeholder Live Test", "antigravity", None);
    thread2["status"] = json!("running");
    thread2["items"] = json!([{
        "id": "t_run_ph_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "invoke_subagent",
        "title": "Subagent · Subagent",
        "status": "completed",
        "streaming": false,
        "createdAtUnixMs": 1_700_000_000_000i64,
        "subagentMeta": {
            "subagentId": "t_run_ph_1",
            "role": "Subagent",
            "status": "completed",
            "stepCount": 0
        }
    }]);
    thread2["subagentRuns"] = json!([{
        "subagentId": "t_run_ph_1",
        "parentThreadId": tid2,
        "parentToolCallId": "t_run_ph_1",
        "role": "Subagent",
        "status": "completed",
        "stepCount": 0,
        "items": [],
        "startedAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_002_000i64,
        "completedAtUnixMs": 1_700_000_002_000i64
    }]);
    hydrate_antigravity_subagents_with_logs_dir(&mut thread2, Some(&parent_logs));
    assert_eq!(thread2["subagentRuns"][0]["subagentId"], json!(child_cid));
    assert_eq!(thread2["subagentRuns"][0]["status"], json!("running"));
    assert!(thread2["subagentRuns"][0].get("completedAtUnixMs").is_none_or(Value::is_null));
    assert_eq!(thread2["items"][0]["status"], json!("running"));
    assert_eq!(thread2["items"][0]["subagentMeta"]["status"], json!("running"));

    // 3. Unbound 0-step "completed" placeholder receives live record_subagent_tool_call adoption -> both run & item become "running".
    let tid3 = format!("thread-live-rec-ph-{}", uuid::Uuid::new_v4().simple());
    let _cleanup3 = CleanupThread(tid3.clone());
    let mut thread3 = blank_thread(&tid3, None, "Record Placeholder Adoption", "antigravity", None);
    thread3["status"] = json!("running");
    thread3["items"] = json!([{
        "id": "t_rec_ph_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "invoke_subagent",
        "title": "Subagent · Subagent",
        "status": "completed",
        "streaming": false,
        "subagentMeta": {
            "subagentId": "t_rec_ph_1",
            "role": "Subagent",
            "status": "completed",
            "stepCount": 0
        }
    }]);
    thread3["subagentRuns"] = json!([{
        "subagentId": "t_rec_ph_1",
        "parentThreadId": tid3,
        "parentToolCallId": "t_rec_ph_1",
        "role": "Subagent",
        "status": "completed",
        "stepCount": 0,
        "items": [],
        "startedAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_002_000i64,
        "completedAtUnixMs": 1_700_000_002_000i64
    }]);
    threads().lock().unwrap().push(thread3);

    let live_bind_item = acp_tool_to_chat_item(&build_acp_tool_call(
        "t_rec_ph_1".into(),
        "invoke_subagent",
        json!({ "Role": "Live Binder", "TypeName": "research", "Prompt": "Map", "Model": "inherit" }),
        "completed".into(),
        Some(format!(
            "Created the following subagent:\n{}",
            json!({ "conversationId": child_cid, "logAbsoluteUri": child_uri })
        )),
        None, None, None, None, None, None, None,
    ));
    record_subagent_tool_call(&tid3, &live_bind_item);
    let snap3 = threads().lock().unwrap().iter().find(|t| t["id"] == tid3).cloned().unwrap();
    assert_eq!(snap3["subagentRuns"][0]["subagentId"], json!(child_cid));
    assert_eq!(snap3["subagentRuns"][0]["status"], json!("running"));
    assert!(snap3["subagentRuns"][0].get("completedAtUnixMs").is_none_or(Value::is_null));
    assert_eq!(snap3["items"][0]["status"], json!("running"));
    assert_eq!(snap3["items"][0]["subagentMeta"]["status"], json!("running"));

    // 4. Settled "idle" parent without active turn must NOT convert completed invoke_subagent receipt to "running".
    let tid4 = format!("thread-settled-parent-{}", uuid::Uuid::new_v4().simple());
    let _cleanup4 = CleanupThread(tid4.clone());
    let mut thread4 = blank_thread(&tid4, None, "Settled Parent", "antigravity", None);
    thread4["status"] = json!("idle");
    let settled_item = acp_tool_to_chat_item(&build_acp_tool_call(
        "t_settled_1".into(),
        "invoke_subagent",
        json!({ "Role": "Done Worker", "TypeName": "research", "Prompt": "Inspect" }),
        "completed".into(),
        Some(format!(
            "Created the following subagent:\n{}",
            json!({ "conversationId": child_cid, "logAbsoluteUri": child_uri })
        )),
        None, None, None, None, None, None, None,
    ));
    upsert_item(&mut thread4, &settled_item);
    threads().lock().unwrap().push(thread4);
    record_subagent_tool_call(&tid4, &settled_item);
    let snap4 = threads().lock().unwrap().iter().find(|t| t["id"] == tid4).cloned().unwrap();
    assert_eq!(
        snap4["subagentRuns"][0]["status"],
        json!("completed"),
        "settled idle parent must not force completed invoke_subagent receipt back to running"
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn load_thread_persists_null_session_completed_subagent_and_cancel_updates_all_matching_items() {
    let root = std::env::temp_dir().join(format!(
        "kite-load-heal-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let done_cid = format!("cid-done-{}", uuid::Uuid::new_v4().simple());
    let done_logs = root.join(&done_cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&done_logs).unwrap();
    let done_file = done_logs.join("transcript.jsonl");
    std::fs::write(
        &done_file,
        format!(
            "{}\n",
            json!({
                "step_index": 12,
                "type": "PLANNER_RESPONSE",
                "status": "DONE",
                "tool_calls": [],
                "content": "Completed all checks."
            })
        ),
    )
    .unwrap();
    let done_uri = format!("file:///{}", done_file.to_string_lossy().replace('\\', "/"));

    // 1. Idle thread with providerSessionId = null and completed transcript still marked "running"
    let tid = format!("thread-null-sess-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "Null Session Idle", "antigravity", None);
    thread["status"] = json!("idle");
    thread["providerSessionId"] = Value::Null;
    thread["updatedAtUnixMs"] = json!(crate::chat::utils::now_ms() - 60_000);
    thread["items"] = json!([{
        "id": "t_prev_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "invoke_subagent",
        "title": "Subagent · Verifier",
        "status": "failed",
        "streaming": true,
        "text": "Interrupted before completion; retried in subsequent steps.",
        "subagentMeta": {
            "subagentId": done_cid,
            "role": "Verifier",
            "status": "running",
            "transcriptUri": done_uri,
            "stepCount": 1
        }
    }]);
    thread["subagentRuns"] = json!([{
        "subagentId": done_cid,
        "parentThreadId": tid,
        "parentToolCallId": "t_prev_1",
        "role": "Verifier",
        "status": "running",
        "transcriptUri": done_uri,
        "stepCount": 1,
        "items": [{ "id": "x", "kind": "reasoning", "text": "step" }],
        "startedAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_001_000i64
    }]);
    threads().lock().unwrap().push(thread);

    assert!(
        needs_antigravity_transcript_reconcile(
            threads().lock().unwrap().iter().find(|t| t["id"] == tid).unwrap()
        ),
        "needs_antigravity_transcript_reconcile must not short-circuit when providerSessionId is null"
    );

    let loaded = crate::chat::threads::load_thread(&tid, None, "Null Session Idle");
    assert_eq!(loaded["subagentRuns"][0]["status"], json!("completed"));
    assert_eq!(loaded["items"][0]["status"], json!("completed"));
    assert_eq!(loaded["items"][0]["streaming"], json!(false));
    assert_eq!(loaded["items"][0]["subagentMeta"]["status"], json!("completed"));

    // Must ALSO be persisted into threads() so list_all_subagent_runs_snapshot sees the healed status!
    let in_memory = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == tid)
        .cloned()
        .unwrap();
    assert_eq!(
        in_memory["subagentRuns"][0]["status"],
        json!("completed"),
        "load_thread must persist reconciled subagent repair back into threads()"
    );

    // 2. cancel_subagent_thread must settle ALL items matching subagentId even when parentToolCallId shifted to a later item.
    let tid_kill = format!("thread-kill-all-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_kill = CleanupThread(tid_kill.clone());
    let mut kthread = blank_thread(&tid_kill, None, "Kill Split Items", "antigravity", None);
    kthread["status"] = json!("idle");
    kthread["items"] = json!([
        {
            "id": "t_267",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Verifier",
            "status": "failed",
            "streaming": true,
            "subagentMeta": {
                "subagentId": "sub-split-1",
                "role": "Verifier",
                "status": "running"
            }
        },
        {
            "id": "t_463",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "send_message",
            "title": "Subagent · Subagent",
            "status": "running",
            "streaming": true,
            "subagentMeta": {
                "subagentId": "sub-split-1",
                "role": "Subagent",
                "status": "running"
            }
        }
    ]);
    kthread["subagentRuns"] = json!([{
        "subagentId": "sub-split-1",
        "parentThreadId": tid_kill,
        "parentToolCallId": "t_463",
        "role": "Verifier",
        "status": "running",
        "startedAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_001_000i64
    }]);
    threads().lock().unwrap().push(kthread);

    cancel_subagent_thread(&tid_kill, "sub-split-1").expect("cancel ok");
    let after_kill = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == tid_kill)
        .cloned()
        .unwrap();
    for item_id in ["t_267", "t_463"] {
        let it = after_kill["items"].as_array().unwrap().iter().find(|i| i["id"] == item_id).unwrap();
        assert_eq!(it["streaming"], json!(false), "{item_id} streaming must be false");
        assert_eq!(
            it["subagentMeta"]["status"],
            json!("killed"),
            "{item_id} subagentMeta.status must be killed"
        );
    }

    // 3. list_all_subagent_runs_snapshot must reconcile stale running runs whose childThreadId is already idle/error.
    let child_idle_tid = format!("child-idle-{}", uuid::Uuid::new_v4().simple());
    let _c_child = CleanupThread(child_idle_tid.clone());
    let mut cthread = blank_thread(&child_idle_tid, None, "Child Idle", "antigravity", None);
    cthread["status"] = json!("idle");
    let parent_snap_tid = format!("parent-snap-{}", uuid::Uuid::new_v4().simple());
    let _c_parent = CleanupThread(parent_snap_tid.clone());
    let mut pthread = blank_thread(&parent_snap_tid, None, "Parent Snap", "antigravity", None);
    pthread["subagentRuns"] = json!([{
        "subagentId": child_idle_tid,
        "parentThreadId": parent_snap_tid,
        "parentToolCallId": "call-child",
        "childThreadId": child_idle_tid,
        "role": "Worker",
        "status": "running",
        "startedAtUnixMs": 1_700_000_000_000i64,
        "updatedAtUnixMs": 1_700_000_001_000i64
    }]);
    {
        let mut guard = threads().lock().unwrap();
        guard.push(cthread);
        guard.push(pthread);
    }
    let snap = list_all_subagent_runs_snapshot(None, 500);
    let found = snap["runs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|e| e["threadId"] == parent_snap_tid)
        .expect("parent entry");
    assert_eq!(
        found["run"]["status"],
        json!("completed"),
        "list_all_subagent_runs_snapshot must settle stale running run whose child thread is idle"
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn heavy_parent_spawns_lightweight_subagent_without_inheriting_xhigh_effort() {
    let parent_id = format!("heavy-parent-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());

    let prev_last_model = crate::persist::last_model().lock().unwrap().clone();
    let prev_last_effort = crate::persist::last_effort().lock().unwrap().clone();
    *crate::persist::last_model().lock().unwrap() = Some("gemini-4-argon".to_string());
    *crate::persist::last_effort().lock().unwrap() = Some("xhigh".to_string());

    let mut parent = blank_thread(&parent_id, None, "Heavy Parent", "antigravity", None);
    parent["model"] = json!("gemini-4-argon");
    set_thread_effort_option(&mut parent, "xhigh");

    // Pre-insert an unbound MCP `mcp_kite-dispatch_kite_subagent_run` tool call with workspace: "worktree"
    let mcp_call = acp_tool_to_chat_item(&build_acp_tool_call(
        "call_mcp_sub_1".to_string(),
        "mcp_kite-dispatch_kite_subagent_run",
        json!({
            "role": "Fast Executor",
            "workspace": "worktree",
            "task": "Audit lightweight routing"
        }),
        "running".to_string(),
        None, None, None, None, None, None, None, None,
    ));
    assert_eq!(mcp_call["toolKind"], "subagent");
    assert_eq!(mcp_call["subagentMeta"]["workspaceMode"], "share");
    upsert_item(&mut parent, &mcp_call);
    threads().lock().unwrap().push(parent);
    record_subagent_tool_call(&parent_id, &mcp_call);

    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: None,
        model: None,
        effort: None,
        role: Some("Fast Executor".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        task: "Audit lightweight routing".to_string(),
        fallback_cwd: None,
    });

    *crate::persist::last_model().lock().unwrap() = prev_last_model;
    *crate::persist::last_effort().lock().unwrap() = prev_last_effort;

    let res = spawned.expect("spawn child subagent thread");
    let _cleanup_c = CleanupThread(res.child_thread_id.clone());

    assert_eq!(res.provider, "antigravity");
    assert_eq!(
        res.model,
        None,
        "heavy parent (gemini-4-argon) with empty SubagentSettings and empty catalog must neither clone heavy parent nor hardcode gemini-4-hydrogen"
    );

    let guard = threads().lock().unwrap();
    let child = guard
        .iter()
        .find(|t| t["id"] == res.child_thread_id)
        .expect("child thread");
    assert!(child["model"].is_null(), "expected null child model, got: {:?}", child["model"]);
    assert!(
        child["effort"].is_null(),
        "child subagent must not inherit parent last_effort=xhigh when --effort is omitted: {:?}",
        child["effort"]
    );
    assert!(
        child["providerOptions"]
            .as_array()
            .is_none_or(|opts| opts.is_empty()),
        "child subagent providerOptions must not contain inherited effort: {:?}",
        child["providerOptions"]
    );

    let parent_after = guard
        .iter()
        .find(|t| t["id"] == parent_id)
        .expect("parent thread");
    let runs = parent_after["subagentRuns"].as_array().expect("subagentRuns");
    assert_eq!(
        runs.len(),
        1,
        "MCP kite_subagent_run tool call and spawned child thread must deduplicate into one SubagentRun: {runs:?}"
    );
    assert_eq!(runs[0]["childThreadId"], res.child_thread_id);
    assert!(runs[0]["model"].is_null(), "expected null run model, got: {:?}", runs[0]["model"]);
}

#[test]
fn mcp_wait_read_send_never_pollute_subagent_runs_or_hijack_parent_call_and_async_start_stays_running() {
    let parent_id = format!("mcp-ctrl-parent-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("mcp-ctrl-child-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let _cleanup_c = CleanupThread(child_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["status"] = json!("running");
    let mut child = blank_thread(&child_id, None, "Child", "antigravity", None);
    child["parentThreadId"] = json!(parent_id);
    child["status"] = json!("running");

    let spawn_item = acp_tool_to_chat_item(&build_acp_tool_call(
        "call_spawn_1".to_string(),
        "call_mcp_tool",
        json!({
            "ServerName": "kite-dispatch",
            "ToolName": "kite_subagent_run",
            "Arguments": {
                "role": "Fast Executor",
                "workspace": "worktree",
                "wait": false,
                "task": "Inspect auth"
            }
        }),
        "completed".to_string(),
        Some(format!("started thread:{child_id}")),
        None,
        None,
        None,
        None,
        None,
        None,
        None,
    ));
    assert_eq!(spawn_item["toolKind"], "subagent");
    upsert_item(&mut parent, &spawn_item);

    {
        let mut guard = threads().lock().unwrap();
        guard.push(parent);
        guard.push(child);
    }

    record_subagent_tool_call(&parent_id, &spawn_item);

    {
        let guard = threads().lock().unwrap();
        let stored = guard.iter().find(|t| t["id"] == parent_id).unwrap();
        let runs = stored["subagentRuns"].as_array().unwrap();
        assert_eq!(runs.len(), 1);
        assert_eq!(runs[0]["status"], "running", "wait:false spawn while child is running must stay running");
        assert_eq!(runs[0]["parentToolCallId"], "call_spawn_1");
        assert!(
            runs[0].get("completedAtUnixMs").is_none_or(Value::is_null),
            "running async spawn must not have completedAtUnixMs: {:?}",
            runs[0]
        );
        let stored_spawn = stored["items"].as_array().unwrap().iter().find(|i| i["id"] == "call_spawn_1").unwrap();
        assert_eq!(stored_spawn["status"], "running");
        assert_eq!(stored_spawn["subagentMeta"]["status"], "running");
    }

    // Now simulate wait / read / send calls (including legacy-shaped ones that carry subagentMeta)
    let wait_acp = acp_tool_to_chat_item(&build_acp_tool_call(
        "call_wait_1".to_string(),
        "call_mcp_tool",
        json!({
            "ServerName": "kite-dispatch",
            "ToolName": "kite_subagent_wait",
            "Arguments": { "children": "all" }
        }),
        "completed".to_string(),
        Some("active".to_string()),
        None, None, None, None, None, None, None,
    ));
    assert_eq!(wait_acp["toolKind"], "mcpToolCall");
    assert!(wait_acp.get("subagentMeta").is_none());

    let forged_read = json!({
        "id": "call_read_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "serverName": "kite-dispatch",
        "title": "Subagent · Subagent",
        "detail": "{\"ServerName\":\"kite-dispatch\",\"ToolName\":\"kite_subagent_read\",\"Arguments\":{\"target\":\"thread:x\"}}",
        "status": "completed",
        "subagentMeta": {
            "subagentId": child_id,
            "childThreadId": child_id,
            "role": "Subagent",
            "status": "completed"
        }
    });
    let forged_send = json!({
        "id": "call_send_1",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "mcp_kite-dispatch_kite_subagent_send",
        "title": "Subagent · Subagent",
        "detail": "",
        "status": "completed",
        "subagentMeta": {
            "subagentId": child_id,
            "childThreadId": child_id,
            "role": "Subagent",
            "status": "completed"
        }
    });

    {
        let mut guard = threads().lock().unwrap();
        let stored = guard.iter_mut().find(|t| t["id"] == parent_id).unwrap();
        upsert_item(stored, &wait_acp);
        upsert_item(stored, &forged_read);
        upsert_item(stored, &forged_send);
    }

    record_subagent_tool_call(&parent_id, &wait_acp);
    record_subagent_tool_call(&parent_id, &forged_read);
    record_subagent_tool_call(&parent_id, &forged_send);

    let guard = threads().lock().unwrap();
    let stored = guard.iter().find(|t| t["id"] == parent_id).unwrap();
    let runs = stored["subagentRuns"].as_array().unwrap();
    assert_eq!(runs.len(), 1, "wait/read/send must never create phantom runs: {runs:?}");
    assert_eq!(
        runs[0]["parentToolCallId"], "call_spawn_1",
        "read/send must never hijack parentToolCallId: {runs:?}"
    );
    assert_eq!(runs[0]["status"], "running");
    assert!(
        runs[0].get("completedAtUnixMs").is_none_or(Value::is_null),
        "read/send must never stamp completedAtUnixMs: {runs:?}"
    );

    let items = stored["items"].as_array().unwrap();
    let read_it = items.iter().find(|i| i["id"] == "call_read_1").unwrap();
    assert_eq!(read_it["toolKind"], "mcpToolCall");
    assert_eq!(read_it["title"], "kite-dispatch · kite_subagent_read");
    assert!(read_it.get("subagentMeta").is_none());

    let send_it = items.iter().find(|i| i["id"] == "call_send_1").unwrap();
    assert_eq!(send_it["toolKind"], "mcpToolCall");
    assert_eq!(send_it["title"], "kite-dispatch · kite_subagent_send");
    assert!(send_it.get("subagentMeta").is_none());
}

#[test]
fn sync_child_thread_to_parent_clears_stale_completed_timestamp_on_resumed_running_child() {
    let parent_id = format!("resume-parent-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("resume-child-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let _cleanup_c = CleanupThread(child_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["items"] = json!([
        {
            "id": "call_spawn_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "mcp_kite-dispatch_kite_subagent_run",
            "title": "Subagent · Worker",
            "status": "completed",
            "streaming": false,
            "subagentMeta": {
                "subagentId": child_id,
                "childThreadId": child_id,
                "role": "Worker",
                "workspaceMode": "share",
                "status": "completed"
            }
        },
        {
            "id": "call_read_1",
            "kind": "tool",
            "toolKind": "mcpToolCall",
            "toolName": "mcp_kite-dispatch_kite_subagent_read",
            "title": "kite-dispatch · kite_subagent_read",
            "status": "completed",
            "streaming": false
        },
        {
            "id": "call_wait_legacy",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Subagent",
            "detail": "{\"ServerName\":\"kite-dispatch\",\"ToolName\":\"kite_subagent_wait\"}",
            "status": "completed",
            "streaming": false,
            "subagentMeta": {
                "subagentId": child_id,
                "childThreadId": child_id,
                "role": "Subagent",
                "status": "completed"
            }
        }
    ]);
    parent["subagentRuns"] = json!([{
        "subagentId": child_id,
        "parentThreadId": parent_id,
        "parentToolCallId": "call_spawn_1",
        "childThreadId": child_id,
        "role": "Worker",
        "status": "completed",
        "stepCount": 1,
        "items": [],
        "startedAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "completedAtUnixMs": 200
    }]);

    let mut child = blank_thread(&child_id, None, "Child", "antigravity", None);
    child["parentThreadId"] = json!(parent_id);
    child["status"] = json!("running");
    child["items"] = json!([{ "id": "u1", "kind": "user", "text": "Resume work" }]);

    {
        let mut guard = threads().lock().unwrap();
        guard.push(parent);
        guard.push(child);
    }

    sync_child_thread_to_parent(&child_id);

    let guard = threads().lock().unwrap();
    let updated = guard.iter().find(|t| t["id"] == parent_id).unwrap();
    let run = &updated["subagentRuns"][0];
    assert_eq!(run["status"], "running");
    assert!(
        run.get("completedAtUnixMs").is_none(),
        "stale completedAtUnixMs must be removed when child is running: {run:?}"
    );
    let items = updated["items"].as_array().unwrap();
    let spawn_it = items.iter().find(|i| i["id"] == "call_spawn_1").unwrap();
    assert_eq!(spawn_it["status"], "running");
    assert_eq!(spawn_it["streaming"], true);

    let read_it = items.iter().find(|i| i["id"] == "call_read_1").unwrap();
    assert_eq!(read_it["status"], "completed", "prior read item must not be re-animated");

    let wait_it = items.iter().find(|i| i["id"] == "call_wait_legacy").unwrap();
    assert_eq!(wait_it["status"], "completed", "legacy wait item must not be re-animated");
    assert_eq!(wait_it["toolKind"], "mcpToolCall");
    assert!(wait_it.get("subagentMeta").is_none());
}

#[test]
fn reconcile_duplicate_subagent_state_heals_legacy_kite_dispatch_read_send_cards_and_phantom_wait_runs() {
    let tid = format!("legacy-heal-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("legacy-child-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());

    let mut thread = blank_thread(&tid, None, "Legacy Parent", "antigravity", None);
    thread["items"] = json!([
        {
            "id": "call_spawn_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Fast Executor",
            "detail": "{\"ServerName\":\"kite-dispatch\",\"ToolName\":\"kite_subagent_run\",\"Arguments\":{\"role\":\"Fast Executor\",\"workspace\":\"share\"}}",
            "status": "completed",
            "subagentMeta": {
                "subagentId": child_id,
                "childThreadId": child_id,
                "role": "Fast Executor",
                "workspaceMode": "share",
                "status": "completed",
                "stepCount": 3
            }
        },
        {
            "id": "call_wait_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Subagent",
            "detail": "{\"ServerName\":\"kite-dispatch\",\"ToolName\":\"kite_subagent_wait\",\"Arguments\":{\"children\":\"all\"}}",
            "status": "completed",
            "subagentMeta": {
                "subagentId": "call_wait_1",
                "role": "Subagent",
                "status": "completed",
                "stepCount": 0
            }
        },
        {
            "id": "call_wait_legacy_no_detail",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Subagent",
            "detail": "",
            "status": "completed",
            "subagentMeta": {
                "subagentId": "call_wait_legacy_no_detail",
                "role": "Subagent",
                "status": "completed",
                "stepCount": 0
            }
        },
        {
            "id": "call_read_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Subagent",
            "detail": "{\"ServerName\":\"kite-dispatch\",\"ToolName\":\"kite_subagent_read\",\"Arguments\":{\"target\":\"thread:child\"}}",
            "status": "completed",
            "subagentMeta": {
                "subagentId": child_id,
                "childThreadId": child_id,
                "role": "Subagent",
                "status": "completed",
                "stepCount": 0
            }
        },
        {
            "id": "call_send_legacy",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "serverName": "kite-dispatch",
            "title": "Subagent · Subagent",
            "detail": "",
            "status": "completed",
            "subagentMeta": {
                "subagentId": child_id,
                "childThreadId": child_id,
                "role": "Subagent",
                "prompt": "Follow-up task",
                "status": "completed",
                "stepCount": 0
            }
        }
    ]);
    thread["subagentRuns"] = json!([
        {
            "subagentId": "call_wait_1",
            "parentThreadId": tid,
            "parentToolCallId": "call_wait_1",
            "role": "Subagent",
            "status": "completed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 110
        },
        {
            "subagentId": "call_wait_legacy_no_detail",
            "parentThreadId": tid,
            "parentToolCallId": "call_wait_legacy_no_detail",
            "role": "Subagent",
            "status": "completed",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 120,
            "updatedAtUnixMs": 130
        },
        {
            "subagentId": child_id,
            "parentThreadId": tid,
            "parentToolCallId": "call_send_legacy",
            "childThreadId": child_id,
            "role": "Fast Executor",
            "workspaceMode": "share",
            "status": "completed",
            "stepCount": 3,
            "items": [{ "id": "s1", "kind": "assistant", "text": "Done" }],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 200,
            "completedAtUnixMs": 200
        }
    ]);

    assert!(needs_antigravity_transcript_reconcile(&thread));
    reconcile_duplicate_subagent_state(&mut thread);
    assert!(
        !needs_antigravity_transcript_reconcile(&thread),
        "after healing, needs_antigravity_transcript_reconcile must be false"
    );

    let runs = thread["subagentRuns"].as_array().unwrap();
    assert_eq!(runs.len(), 1, "phantom wait runs must be pruned: {runs:?}");
    assert_eq!(runs[0]["subagentId"], child_id);
    assert_eq!(
        runs[0]["parentToolCallId"], "call_spawn_1",
        "real run must be re-anchored onto original spawn item: {runs:?}"
    );

    let items = thread["items"].as_array().unwrap();
    let spawn = items.iter().find(|i| i["id"] == "call_spawn_1").unwrap();
    assert_eq!(spawn["toolKind"], "subagent");
    assert!(spawn.get("subagentMeta").is_some());

    for (id, expected_title) in [
        ("call_wait_1", "kite-dispatch · kite_subagent_wait"),
        ("call_wait_legacy_no_detail", "kite-dispatch · kite_subagent_wait"),
        ("call_read_1", "kite-dispatch · kite_subagent_read"),
        ("call_send_legacy", "kite-dispatch · kite_subagent_send"),
    ] {
        let it = items.iter().find(|i| i["id"] == id).unwrap();
        assert_eq!(it["toolKind"], "mcpToolCall", "{id} must be downgraded to mcpToolCall");
        assert_eq!(it["title"], expected_title, "{id} title mismatch");
        assert!(it.get("subagentMeta").is_none(), "{id} subagentMeta must be stripped");
    }
}

#[test]
fn spawn_child_subagent_thread_persists_profile_id_and_mode_and_compiles_charter() {
    let agent_id = format!("agent-sub-{}", uuid::Uuid::new_v4().simple());
    {
        let mut list = crate::persist::agents().lock().unwrap();
        list.push(crate::persist::AgentProfile {
            id: agent_id.clone(),
            name: "Chartered Specialist".to_string(),
            engine: "codex".to_string(),
            purpose: "Verify charter inheritance".to_string(),
            brief: "Always check invariants before editing.".to_string(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            order: 0,
            memory_budget: Some(4000),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("readOnly".to_string()),
            default_plan: Some(false),
            default_model: Some("gpt-5.3-codex".to_string()),
            default_provider_options: vec![json!({ "id": "effort", "value": "high" })],
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });
    }

    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("codex".into()),
        model: Some("gpt-5.3-codex".into()),
        effort: Some("high".into()),
        role: Some("Chartered Specialist".into()),
        title: None,
        agent_id: Some(agent_id.clone()),
        mode: Some("readOnly".into()),
        workspace_mode: "inherit".into(),
        fallback_cwd: None,
        task: "Inspect invariants".into(),
    })
    .expect("spawn child with agent_id");
    let _cleanup = CleanupThread(spawned.child_thread_id.clone());

    let child = {
        let all = threads().lock().unwrap();
        all.iter()
            .find(|t| t["id"] == spawned.child_thread_id)
            .unwrap()
            .clone()
    };
    assert_eq!(child["profileId"].as_str(), Some(agent_id.as_str()));
    assert_eq!(child["mode"].as_str(), Some("readOnly"));
    assert_eq!(child["model"].as_str(), Some("gpt-5.3-codex"));
    assert_eq!(child["effort"].as_str(), Some("high"));

    let snapshot = crate::chat::recipe::snapshot_for_agent(&agent_id)
        .expect("snapshot_for_agent must load bound AgentProfile");
    assert!(snapshot.role.contains("Always check invariants"));

    crate::persist::agents().lock().unwrap().retain(|a| a.id != agent_id);
}

#[test]
fn unspawned_failed_native_invoke_never_creates_subagent_run_and_retires_when_delegation_succeeds() {
    use crate::acp::{parse_acp_stream_line, AcpStreamEvent};
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use crate::chat::runtime::record_acp_tool_update;

    // 1. Live turn: native invoke_subagent starts RUNNING then fails via PreToolUse without spawning
    let tid = format!("live-blocked-invoke-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let run_id = format!("run-blocked-{}", uuid::Uuid::new_v4().simple());
    let mut parent = blank_thread(&tid, None, "Blocked Native Invoke", "antigravity", None);
    parent["model"] = json!("gemini-4-neon");
    parent["status"] = json!("running");
    threads().lock().unwrap().push(parent);
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid.clone(), run_id.clone());
        live.runs.insert(
            run_id.clone(),
            TurnRun {
                revision: "1".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "asst_blocked".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: 100,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
    }

    let running_line = r#"{"event":"step_update","step_update":{"step_index":40,"step_type":"subagent","tool_name":"invoke_subagent","state":"RUNNING","subagent_info":{"subagents":[{"type_name":"research","role":"Chat Keystroke Jump Investigator","initial_prompt":"Trace jump"}]}}}"#;
    let Some(AcpStreamEvent::ToolUpdate { tool: running_tool }) =
        parse_acp_stream_line(&tid, &run_id, running_line)
    else {
        panic!("expected RUNNING ToolUpdate");
    };
    let blocked_call_id = running_tool.id.clone();
    record_acp_tool_update(&tid, &run_id, running_tool);
    {
        let all = threads().lock().unwrap();
        let stored = all.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(stored["subagentRuns"].as_array().unwrap().len(), 1);
    }

    let failed_line = r#"{"event":"step_update","step_update":{"step_index":40,"step_type":"subagent","tool_name":"invoke_subagent","state":"ERROR","subagent_info":{"subagents":[{"type_name":"research","role":"Chat Keystroke Jump Investigator","initial_prompt":"Trace jump"}]}}}"#;
    let Some(AcpStreamEvent::ToolUpdate { tool: failed_tool }) =
        parse_acp_stream_line(&tid, &run_id, failed_line)
    else {
        panic!("expected ERROR ToolUpdate");
    };
    record_acp_tool_update(&tid, &run_id, failed_tool);
    {
        let all = threads().lock().unwrap();
        let stored = all.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(
            stored["subagentRuns"].as_array().unwrap().len(),
            0,
            "unspawned failed native invoke must not leave a SubagentRun in RightDock: {:?}",
            stored["subagentRuns"]
        );
        let item = stored["items"]
            .as_array()
            .unwrap()
            .iter()
            .find(|it| it["id"] == blocked_call_id)
            .expect("downgraded item present while retrying");
        assert_ne!(
            item["toolKind"], "subagent",
            "unspawned failed native invoke must downgrade out of SubagentActivityCard: {item:?}"
        );
        assert!(
            item.get("subagentMeta").is_none(),
            "downgraded item must drop subagentMeta: {item:?}"
        );
    }

    // Model retries via kite_subagent_run with a real childThreadId
    let child_id = format!("child-mcp-{}", uuid::Uuid::new_v4().simple());
    let _child_cleanup = CleanupThread(child_id.clone());
    let mut child = blank_thread(&child_id, None, "Child", "antigravity", None);
    child["parentThreadId"] = json!(tid);
    child["model"] = json!("gemini-4-hydrogen");
    child["startedByAgent"] = json!(true);
    child["subagentRole"] = json!("Chat Keystroke Jump Investigator");
    child["status"] = json!("idle");
    child["items"] = json!([
        { "id": "c-1", "kind": "reasoning", "text": "Inspecting composer" },
        { "id": "c-2", "kind": "assistant", "text": "Root cause found.", "streaming": false }
    ]);
    threads().lock().unwrap().push(child);

    let mcp_tool = build_acp_tool_call(
        format!("t_{run_id}_45"),
        "call_mcp_tool",
        json!({
            "ServerName": "kite-dispatch_kite-dispatch",
            "ToolName": "kite_subagent_run",
            "Arguments": { "role": "Chat Keystroke Jump Investigator", "task": "Trace jump" }
        }),
        "completed".to_string(),
        Some(json!({ "status": "completed", "target": format!("thread:{child_id}") }).to_string()),
        Some(12.0),
        Some("kite-dispatch".to_string()),
        None,
        None,
        None,
        None,
        None,
    );
    record_acp_tool_update(&tid, &run_id, mcp_tool);

    {
        let all = threads().lock().unwrap();
        let stored = all.iter().find(|t| t["id"] == tid).unwrap();
        let runs = stored["subagentRuns"].as_array().unwrap();
        assert_eq!(runs.len(), 1, "only real kite_subagent_run may remain: {runs:?}");
        assert_eq!(runs[0]["childThreadId"], child_id);
        let items = stored["items"].as_array().unwrap();
        assert!(
            items.iter().all(|it| it["id"] != blocked_call_id),
            "superseded blocked native invoke must be retired from timeline: {items:?}"
        );
    }
    let saw_remove = {
        let live = live_turns().lock().unwrap();
        live.runs
            .get(&run_id)
            .map(|r| {
                r.events.iter().any(|ev| {
                    ev.get("kind").and_then(Value::as_str) == Some("remove")
                        && ev.get("itemId").and_then(Value::as_str) == Some(blocked_call_id.as_str())
                })
            })
            .unwrap_or(false)
    };
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.remove(&tid);
        live.runs.remove(&run_id);
    }
    assert!(saw_remove, "live turn stream must emit remove event when blocked attempt is retired");

    // 2. Persisted legacy thread with null providerSessionId heals on load/reconcile
    let legacy_tid = format!("legacy-blocked-{}", uuid::Uuid::new_v4().simple());
    let _legacy_cleanup = CleanupThread(legacy_tid.clone());
    let mut legacy = blank_thread(&legacy_tid, None, "Legacy Blocked", "antigravity", None);
    legacy["providerSessionId"] = Value::Null;
    legacy["items"] = json!([
        {
            "id": "t_old_40",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "invoke_subagent",
            "title": "Subagent · Subagent",
            "status": "failed",
            "streaming": false,
            "detail": "",
            "text": "",
            "createdAtUnixMs": 1_700_000_000_000i64,
            "subagentMeta": {
                "subagentId": "t_old_40",
                "role": "Subagent",
                "model": "gemini-4-neon",
                "status": "failed",
                "stepCount": 0
            }
        },
        {
            "id": "t_old_45",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "title": "Subagent · Chat Keystroke Jump Investigator",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": 1_700_000_005_000i64,
            "subagentMeta": {
                "subagentId": "real-child-legacy",
                "childThreadId": "real-child-legacy",
                "role": "Chat Keystroke Jump Investigator",
                "model": "gemini-4-hydrogen",
                "status": "completed",
                "stepCount": 20
            }
        }
    ]);
    legacy["subagentRuns"] = json!([
        {
            "subagentId": "t_old_40",
            "parentThreadId": legacy_tid,
            "parentToolCallId": "t_old_40",
            "role": "Subagent",
            "model": "gemini-4-neon",
            "status": "failed",
            "stepCount": 0,
            "items": []
        },
        {
            "subagentId": "real-child-legacy",
            "parentThreadId": legacy_tid,
            "parentToolCallId": "t_old_45",
            "childThreadId": "real-child-legacy",
            "role": "Chat Keystroke Jump Investigator",
            "model": "gemini-4-hydrogen",
            "status": "completed",
            "stepCount": 20,
            "items": []
        }
    ]);
    assert!(
        needs_antigravity_transcript_reconcile(&legacy),
        "legacy thread with blocked 0-step native invoke must trigger reconcile even without providerSessionId"
    );
    let outcome = reconcile_antigravity_subagents_in_thread(&mut legacy, None, false);
    assert!(outcome.changed);
    assert_eq!(legacy["items"].as_array().unwrap().len(), 1);
    assert_eq!(legacy["items"][0]["id"], "t_old_45");
    assert_eq!(legacy["subagentRuns"].as_array().unwrap().len(), 1);
    assert_eq!(legacy["subagentRuns"][0]["subagentId"], "real-child-legacy");

    // 3. Prior-turn delegation must not falsely erase a later standalone blocked invoke that had no retry
    let mut later_unretried = legacy.clone();
    later_unretried["items"].as_array_mut().unwrap().push(json!({
        "id": "t_turn2_blocked",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "invoke_subagent",
        "title": "Subagent · Later Verifier",
        "status": "failed",
        "streaming": false,
        "text": "",
        "createdAtUnixMs": 1_700_000_100_000i64,
        "subagentMeta": {
            "subagentId": "t_turn2_blocked",
            "role": "Later Verifier",
            "model": "gemini-4-neon",
            "status": "failed",
            "stepCount": 0
        }
    }));
    later_unretried["subagentRuns"].as_array_mut().unwrap().push(json!({
        "subagentId": "t_turn2_blocked",
        "parentThreadId": legacy_tid,
        "parentToolCallId": "t_turn2_blocked",
        "role": "Later Verifier",
        "status": "failed",
        "stepCount": 0,
        "items": []
    }));
    reconcile_antigravity_subagents_in_thread(&mut later_unretried, None, false);
    assert_eq!(later_unretried["subagentRuns"].as_array().unwrap().len(), 1);
    let kept = later_unretried["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|it| it["id"] == "t_turn2_blocked")
        .expect("unretried later turn blocked invoke remains as plain tool row");
    assert_eq!(kept["toolKind"], "dynamicToolCall");
    assert_eq!(kept["title"], "invoke_subagent · Later Verifier");
}

#[test]
fn parent_transcript_pre_tool_hook_denial_pops_pending_invoke_without_poisoning_next_spawn() {
    let root = std::env::temp_dir().join(format!("kite-agy-deny-{}", uuid::Uuid::new_v4().simple()));
    let logs = root.join("parent").join(".system_generated").join("logs");
    let cid = format!("cid-after-deny-{}", uuid::Uuid::new_v4().simple());
    let child_logs = root.join(&cid).join(".system_generated").join("logs");
    std::fs::create_dir_all(&logs).unwrap();
    std::fs::create_dir_all(&child_logs).unwrap();
    let child_transcript = child_logs.join("transcript.jsonl");
    std::fs::write(
        &child_transcript,
        json!({ "type": "PLANNER_RESPONSE", "created_at": "2026-11-19T22:39:05Z", "content": "Done." }).to_string(),
    )
    .unwrap();

    let lines = [
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-19T22:37:54Z",
            "tool_calls": [{
                "id": "call_blocked",
                "name": "invoke_subagent",
                "args": { "Role": "Blocked Role", "Prompt": "Blocked Prompt" }
            }]
        })
        .to_string(),
        json!({
            "type": "GENERIC",
            "status": "ERROR",
            "error": "tool call denied by pre-tool hook: Native `invoke_subagent` is blocked because Kite Subagents is configured for `antigravity/gemini-4-hydrogen`.",
            "created_at": "2026-11-19T22:38:17Z",
            "content": "Encountered error in step execution: tool call denied by pre-tool hook: Native `invoke_subagent` is blocked."
        })
        .to_string(),
        json!({
            "type": "PLANNER_RESPONSE",
            "created_at": "2026-11-19T22:38:40Z",
            "tool_calls": [{
                "id": "call_real",
                "name": "invoke_subagent",
                "args": { "Role": "Real Role", "Prompt": "Real Prompt" }
            }]
        })
        .to_string(),
        json!({
            "type": "TOOL_RESPONSE",
            "created_at": "2026-11-19T22:38:41Z",
            "content": json!({
                "conversationId": cid,
                "logAbsoluteUri": child_transcript.to_string_lossy()
            }).to_string()
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(logs.join("transcript_full.jsonl"), lines).unwrap();

    let mut thread = blank_thread("agy-deny-queue", None, "Parent", "antigravity", None);
    thread["status"] = json!("idle");
    let outcome = reconcile_antigravity_subagents_in_thread(&mut thread, Some(&logs), true);
    assert!(outcome.changed);
    let runs = thread["subagentRuns"].as_array().unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0]["subagentId"], cid);
    assert_eq!(runs[0]["role"], "Real Role");
    assert_eq!(runs[0]["prompt"], "Real Prompt");

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn spawn_child_subagent_stamps_created_at_unix_ms_on_parent_tool_item() {
    let parent_id = format!("voice-sub-ts-parent-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let parent = blank_thread(&parent_id, None, "Sesión de voz", "antigravity", None);
    threads().lock().unwrap().push(parent);

    let before = crate::chat::utils::now_ms();
    let res = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("antigravity".to_string()),
        model: None,
        effort: None,
        role: Some("ODD Planner".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Audit voice mode roadmap".to_string(),
    })
    .expect("spawn child subagent");
    let _cleanup_c = CleanupThread(res.child_thread_id.clone());
    let after = crate::chat::utils::now_ms();

    let expected_tool_id = format!("dispatch-subagent-{}", res.child_thread_id);
    let all = threads().lock().unwrap();
    let stored_parent = all
        .iter()
        .find(|t| t["id"] == parent_id)
        .expect("parent exists");
    let tool_item = stored_parent["items"]
        .as_array()
        .expect("items array")
        .iter()
        .find(|it| it["id"] == expected_tool_id)
        .expect("dispatch-subagent tool item exists");
    let ts = tool_item
        .get("createdAtUnixMs")
        .and_then(Value::as_i64)
        .expect("dispatch-subagent tool item must carry createdAtUnixMs");
    assert!(
        ts >= before && ts <= after,
        "createdAtUnixMs ({ts}) should fall between {before} and {after}"
    );
}

#[test]
fn parallel_unbound_subagent_spawns_claim_matching_cards_and_settle_all_duplicate_runs() {
    let parent_id = format!("parallel-sub-parent-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(parent_id.clone());
    let mut parent = blank_thread(&parent_id, None, "Asistente", "antigravity", None);
    parent["status"] = json!("running");
    parent["items"] = json!([
        {
            "id": "t_parallel_241",
            "kind": "tool",
            "toolName": "call_mcp_tool",
            "toolKind": "subagent",
            "title": "Subagent · Grok Bot Desktop RE",
            "detail": "Task A: Grok Bot RE",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": 1_795_374_845_528i64,
            "subagentMeta": {
                "subagentId": "t_parallel_241",
                "role": "Grok Bot Desktop RE",
                "prompt": "Task A: Grok Bot RE",
                "status": "running",
                "stepCount": 0
            }
        },
        {
            "id": "t_parallel_242",
            "kind": "tool",
            "toolName": "call_mcp_tool",
            "toolKind": "subagent",
            "title": "Subagent · Kite-Ctx & Zed Conversational Audit",
            "detail": "Task B: Kite-Ctx Audit",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": 1_795_374_845_545i64,
            "subagentMeta": {
                "subagentId": "t_parallel_242",
                "role": "Kite-Ctx & Zed Conversational Audit",
                "prompt": "Task B: Kite-Ctx Audit",
                "status": "running",
                "stepCount": 0
            }
        }
    ]);
    threads().lock().unwrap().push(parent);

    // First parallel child spawned is Grok Bot (_241), even though _242 is newer and also live.
    let res_a = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Grok Bot Desktop RE".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Task A: Grok Bot RE".to_string(),
    })
    .expect("spawn child A");
    let _cleanup_a = CleanupThread(res_a.child_thread_id.clone());

    let res_b = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: Some(parent_id.clone()),
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Kite-Ctx & Zed Conversational Audit".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Task B: Kite-Ctx Audit".to_string(),
    })
    .expect("spawn child B");
    let _cleanup_b = CleanupThread(res_b.child_thread_id.clone());

    {
        let all = threads().lock().unwrap();
        let stored_parent = all.iter().find(|t| t["id"] == parent_id).unwrap();
        let runs = stored_parent["subagentRuns"].as_array().unwrap();
        assert_eq!(runs.len(), 2, "parallel spawns must produce 2 distinct runs without duplicates: {runs:?}");
        let run_a = runs.iter().find(|r| r["childThreadId"] == res_a.child_thread_id).unwrap();
        let run_b = runs.iter().find(|r| r["childThreadId"] == res_b.child_thread_id).unwrap();
        assert_eq!(run_a["parentToolCallId"], "t_parallel_241");
        assert_eq!(run_b["parentToolCallId"], "t_parallel_242");
    }

    // Even if a legacy duplicate dispatch-subagent-<cid> run exists and child B finishes,
    // sync_child_thread_to_parent must settle all matching runs and summary_of must not list child B as active.
    {
        let mut all = threads().lock().unwrap();
        if let Some(p) = all.iter_mut().find(|t| t["id"] == parent_id) {
            p["subagentRuns"].as_array_mut().unwrap().push(json!({
                "subagentId": res_b.child_thread_id,
                "parentThreadId": parent_id,
                "parentToolCallId": format!("dispatch-subagent-{}", res_b.child_thread_id),
                "childThreadId": res_b.child_thread_id,
                "role": "Kite-Ctx & Zed Conversational Audit",
                "status": "running",
                "stepCount": 0,
                "items": []
            }));
        }
        if let Some(child_b) = all.iter_mut().find(|t| t["id"] == res_b.child_thread_id) {
            child_b["status"] = json!("idle");
            child_b["items"] = json!([
                { "id": "b_tool_1", "kind": "tool", "title": "Read file", "status": "completed" },
                { "id": "b_ans_1", "kind": "assistant", "text": "Audit complete.", "status": "completed" }
            ]);
        }
    }
    sync_child_thread_to_parent(&res_b.child_thread_id);

    let all = threads().lock().unwrap();
    let stored_parent = all.iter().find(|t| t["id"] == parent_id).unwrap();
    for r in stored_parent["subagentRuns"].as_array().unwrap() {
        if r["childThreadId"] == res_b.child_thread_id {
            assert_eq!(r["status"], "completed", "every run for child B must settle: {r:?}");
        }
    }
    let item_241 = stored_parent["items"].as_array().unwrap().iter().find(|it| it["id"] == "t_parallel_241").unwrap();
    let item_242 = stored_parent["items"].as_array().unwrap().iter().find(|it| it["id"] == "t_parallel_242").unwrap();
    assert_eq!(item_241["subagentMeta"]["childThreadId"], res_a.child_thread_id);
    assert_eq!(item_242["subagentMeta"]["childThreadId"], res_b.child_thread_id);
    assert_eq!(item_242["subagentMeta"]["status"], "completed");

    let summary = crate::chat::threads::summary_of(stored_parent).expect("parent summary");
    let active_subs = summary["activeSubagents"].as_array().expect("activeSubagents");
    assert_eq!(active_subs.len(), 1, "only child A should remain active in summary_of: {active_subs:?}");
    assert_eq!(active_subs[0]["childThreadId"], res_a.child_thread_id);
}

#[test]
fn project_thread_for_ipc_backfills_missing_and_null_item_text() {
    let raw = json!({
        "id": "parent-proj-text",
        "title": "Test",
        "status": "idle",
        "items": [
            {
                "id": "dispatch-subagent-1",
                "kind": "tool",
                "toolKind": "subagent",
                "toolName": "dispatch_subagent",
                "title": "Worker",
                "detail": "Inspect module"
            },
            {
                "id": "msg-null-text",
                "kind": "assistant",
                "text": null
            },
            {
                "id": "msg-ok",
                "kind": "assistant",
                "text": "Kept text"
            }
        ],
        "subagentRuns": [
            {
                "subagentId": "sub-1",
                "role": "Worker",
                "status": "running",
                "items": [
                    { "id": "sub-tool-1", "kind": "tool", "title": "Read" }
                ]
            }
        ]
    });

    let projected = crate::chat::subagents::project_thread_for_ipc(raw);
    let items = projected["items"].as_array().unwrap();
    assert_eq!(items[0]["text"], json!(""));
    assert_eq!(items[1]["text"], json!(""));
    assert_eq!(items[2]["text"], json!("Kept text"));

    let run_items = projected["subagentRuns"][0]["items"].as_array().unwrap();
    assert_eq!(run_items[0]["text"], json!(""));
}

#[test]
fn spawn_child_subagent_thread_rejects_plugin_dir_and_resolves_workspace_id() {
    let err = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Worker".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: Some(r"C:\Users\PC\.gemini\config\plugins\kite-dispatch".to_string()),
        task: "Do work".to_string(),
    })
    .expect_err("plugin directory must fail closed");
    assert!(
        err.contains("plugin configuration directory"),
        "unexpected error: {err}"
    );

    let unique = uuid::Uuid::new_v4().simple().to_string();
    let ws_id = format!("ws-sub-fallback-{unique}");
    let ws_dir = std::env::temp_dir().join(format!("kite-sub-ws-{unique}"));
    let _ = std::fs::create_dir_all(&ws_dir);
    let ws_dir_str = ws_dir.to_string_lossy().to_string();
    {
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .push(crate::persist::Workspace {
                id: ws_id.clone(),
                display_name: "Sub Fallback WS".to_string(),
                created_at_unix_ms: 1_000,
                last_opened_at_unix_ms: 1_000,
                pinned: false,
                available: true,
            });
        crate::persist::paths()
            .lock()
            .unwrap()
            .insert(ws_id.clone(), ws_dir_str.clone());
    }

    let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Worker".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: Some(ws_dir_str),
        task: "Do work in repo".to_string(),
    })
    .expect("valid workspace dir should spawn");
    let _cleanup = CleanupThread(spawned.child_thread_id.clone());

    {
        let all = threads().lock().unwrap();
        let child = all
            .iter()
            .find(|t| t["id"] == spawned.child_thread_id)
            .expect("child thread exists");
        assert_eq!(child["workspaceId"], json!(ws_id));
    }

    crate::persist::paths().lock().unwrap().remove(&ws_id);
    crate::persist::workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_id);
    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn batch_tasks_kite_subagent_run_preserves_all_n_children_without_phantom_wrapper() {
    use crate::acp::{parse_acp_stream_line, AcpStreamEvent};
    use crate::chat::runtime::record_acp_tool_update;

    let tid = format!("batch-sub-parent-{}", uuid::Uuid::new_v4().simple());
    let run_id = format!("run-batch-{}", uuid::Uuid::new_v4().simple());
    let _cleanup_p = CleanupThread(tid.clone());

    let mut parent = blank_thread(&tid, None, "Orchestrator", "antigravity", None);
    parent["model"] = json!("gemini-pro-orchestrator-neon");
    parent["status"] = json!("running");
    threads().lock().unwrap().push(parent);

    // 1. Parent ACP streams batch `kite_subagent_run(tasks: [Task 1, Task 2, Task 3])`.
    let acp_start = json!({
        "event": "step_update",
        "step_update": {
            "step_index": 10,
            "step_type": "tool",
            "tool_call_id": "call_batch_3",
            "tool_name": "call_mcp_tool",
            "state": "RUNNING",
            "tool_info": {
                "ServerName": "kite-dispatch_kite-dispatch",
                "ToolName": "kite_subagent_run",
                "Arguments": {
                    "role": "Worker",
                    "tasks": ["Execute T1", "Execute T2", "Execute T3"]
                }
            }
        }
    })
    .to_string();
    let Some(AcpStreamEvent::ToolUpdate { tool: start_tool }) =
        parse_acp_stream_line(&tid, &run_id, &acp_start)
    else {
        panic!("expected ToolUpdate for batch start");
    };
    record_acp_tool_update(&tid, &run_id, start_tool);

    // 2. Dispatch spawns all 3 individual child subagents on lightweight model.
    let mut spawned_cids = Vec::new();
    let mut _cleanups = Vec::new();
    for (idx, task) in ["Execute T1", "Execute T2", "Execute T3"]
        .into_iter()
        .enumerate()
    {
        let res = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(tid.clone()),
            provider: Some("antigravity".to_string()),
            model: Some("gemini-4-hydrogen".to_string()),
            effort: None,
            role: Some(format!("Worker #{}", idx + 1)),
            title: None,
            agent_id: None,
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: task.to_string(),
        })
        .expect("spawn batch child");
        _cleanups.push(CleanupThread(res.child_thread_id.clone()));
        spawned_cids.push(res.child_thread_id);
    }

    // 3. Parent ACP settles batch call with multi-subagent output referencing all 3 thread IDs.
    let combined_out = format!(
        "=== Subagent 1 (thread:{0}) ===\nDone T1\n\n[subagent_id: thread:{0}]\n\n=== Subagent 2 (thread:{1}) ===\nDone T2\n\n[subagent_id: thread:{1}]\n\n=== Subagent 3 (thread:{2}) ===\nDone T3\n\n[subagent_id: thread:{2}]",
        spawned_cids[0], spawned_cids[1], spawned_cids[2]
    );
    let acp_done = json!({
        "event": "step_update",
        "step_update": {
            "step_index": 10,
            "step_type": "tool",
            "tool_call_id": "call_batch_3",
            "tool_name": "call_mcp_tool",
            "state": "DONE",
            "output": combined_out,
            "tool_info": {
                "ServerName": "kite-dispatch_kite-dispatch",
                "ToolName": "kite_subagent_run",
                "Arguments": {
                    "role": "Worker",
                    "tasks": ["Execute T1", "Execute T2", "Execute T3"]
                }
            }
        }
    })
    .to_string();
    let Some(AcpStreamEvent::ToolUpdate { tool: done_tool }) =
        parse_acp_stream_line(&tid, &run_id, &acp_done)
    else {
        panic!("expected ToolUpdate for batch done");
    };
    record_acp_tool_update(&tid, &run_id, done_tool);

    let all = threads().lock().unwrap();
    let stored = all.iter().find(|t| t["id"] == tid).unwrap();
    let runs = stored["subagentRuns"].as_array().unwrap();
    assert_eq!(
        runs.len(),
        3,
        "exactly the 3 child runs must remain (no phantom batch wrapper): {runs:?}"
    );
    for (idx, cid) in spawned_cids.iter().enumerate() {
        let run = runs
            .iter()
            .find(|r| r["childThreadId"].as_str() == Some(cid.as_str()))
            .expect("each spawned child run must survive");
        assert_eq!(run["model"], json!("gemini-4-hydrogen"));
        assert_eq!(run["role"], json!(format!("Worker #{}", idx + 1)));
    }
    let wrapper_item = stored["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|it| it["id"] == "call_batch_3")
        .expect("batch wrapper tool item kept in timeline");
    assert_eq!(wrapper_item["toolKind"], json!("mcpToolCall"));
    assert!(
        wrapper_item.get("subagentMeta").is_none(),
        "batch wrapper card must drop subagentMeta once real children exist: {wrapper_item:?}"
    );
}

#[test]
fn list_all_subagent_runs_keeps_concurrent_running_runs_stable_across_updated_at_ticks() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let ws = format!("ws-stable-order-{suffix}");
    let parent_a = format!("parent-stable-a-{suffix}");
    let parent_b = format!("parent-stable-b-{suffix}");
    let _cleanup_a = CleanupThread(parent_a.clone());
    let _cleanup_b = CleanupThread(parent_b.clone());

    let mut thread_a = blank_thread(&parent_a, None, "Thread A", "antigravity", Some(&ws));
    thread_a["subagentRuns"] = json!([
        {
            "subagentId": "sub-a-early",
            "parentThreadId": parent_a,
            "parentToolCallId": "call-a-early",
            "role": "Early Worker",
            "status": "running",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 1_000,
            "updatedAtUnixMs": 9_000
        },
        {
            "subagentId": "sub-a-late",
            "parentThreadId": parent_a,
            "parentToolCallId": "call-a-late",
            "role": "Late Worker",
            "status": "running",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 3_000,
            "updatedAtUnixMs": 3_500
        },
        {
            "subagentId": "sub-a-done-early",
            "parentThreadId": parent_a,
            "parentToolCallId": "call-a-done-early",
            "role": "Done Early",
            "status": "completed",
            "stepCount": 2,
            "items": [],
            "startedAtUnixMs": 500,
            "completedAtUnixMs": 1_500,
            "updatedAtUnixMs": 99_000
        },
        {
            "subagentId": "sub-a-done-late",
            "parentThreadId": parent_a,
            "parentToolCallId": "call-a-done-late",
            "role": "Done Late",
            "status": "completed",
            "stepCount": 2,
            "items": [],
            "startedAtUnixMs": 600,
            "completedAtUnixMs": 2_500,
            "updatedAtUnixMs": 2_500
        }
    ]);

    let mut thread_b = blank_thread(&parent_b, None, "Thread B", "antigravity", Some(&ws));
    thread_b["subagentRuns"] = json!([
        {
            "subagentId": "sub-b-mid",
            "parentThreadId": parent_b,
            "parentToolCallId": "call-b-mid",
            "role": "Mid Worker",
            "status": "running",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 2_000,
            "updatedAtUnixMs": 2_100
        }
    ]);

    {
        let mut guard = threads().lock().unwrap();
        guard.push(thread_a);
        guard.push(thread_b);
    }

    let order_ids = |snap: &Value| -> Vec<String> {
        snap["runs"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|e| e["run"]["subagentId"].as_str().map(str::to_string))
            .collect()
    };

    let snap1 = list_all_subagent_runs_snapshot(Some(&ws), 50);
    assert_eq!(
        order_ids(&snap1),
        vec![
            "sub-a-late",
            "sub-b-mid",
            "sub-a-early",
            "sub-a-done-late",
            "sub-a-done-early"
        ],
        "initial order must anchor active runs on startedAtUnixMs and settled runs on completedAtUnixMs"
    );

    // Advance updatedAtUnixMs on sub-b-mid above every other running subagent -> order must NOT change.
    {
        let mut guard = threads().lock().unwrap();
        let tb = guard.iter_mut().find(|t| t["id"] == parent_b).unwrap();
        tb["subagentRuns"][0]["updatedAtUnixMs"] = json!(50_000);
    }
    let snap2 = list_all_subagent_runs_snapshot(Some(&ws), 50);
    assert_eq!(
        order_ids(&snap2),
        vec![
            "sub-a-late",
            "sub-b-mid",
            "sub-a-early",
            "sub-a-done-late",
            "sub-a-done-early"
        ],
        "live updatedAtUnixMs ticks must never swap running subagent order"
    );

    // summary_of activeSubagents must expose startedAtUnixMs for stable left-sidebar child ordering.
    let summary_a = {
        let guard = threads().lock().unwrap();
        let ta = guard.iter().find(|t| t["id"] == parent_a).unwrap();
        crate::chat::threads::summary_of(ta).expect("parent_a summary")
    };
    let active_summaries = summary_a["activeSubagents"]
        .as_array()
        .expect("activeSubagents array");
    let early_summary = active_summaries
        .iter()
        .find(|item| item["subagentId"] == "sub-a-early")
        .expect("sub-a-early summary");
    assert_eq!(early_summary["startedAtUnixMs"], json!(1_000));
    let late_summary = active_summaries
        .iter()
        .find(|item| item["subagentId"] == "sub-a-late")
        .expect("sub-a-late summary");
    assert_eq!(late_summary["startedAtUnixMs"], json!(3_000));

    // Missing/zero startedAtUnixMs on running subagents tie-breaks deterministically by (threadId, subagentId),
    // never falling back to mutable updatedAtUnixMs.
    let ws_zero = format!("ws-zero-start-{suffix}");
    let parent_zero = format!("parent-zero-{suffix}");
    let _cleanup_zero = CleanupThread(parent_zero.clone());
    let mut thread_zero = blank_thread(&parent_zero, None, "Zero Start", "antigravity", Some(&ws_zero));
    thread_zero["subagentRuns"] = json!([
        {
            "subagentId": "sub-z",
            "parentThreadId": parent_zero,
            "parentToolCallId": "call-z",
            "role": "Worker Z",
            "status": "running",
            "stepCount": 1,
            "items": [],
            "startedAtUnixMs": 0,
            "updatedAtUnixMs": 99_000
        },
        {
            "subagentId": "sub-a",
            "parentThreadId": parent_zero,
            "parentToolCallId": "call-a",
            "role": "Worker A",
            "status": "running",
            "stepCount": 1,
            "items": [],
            "updatedAtUnixMs": 1_000
        }
    ]);
    threads().lock().unwrap().push(thread_zero);
    let snap_zero = list_all_subagent_runs_snapshot(Some(&ws_zero), 50);
    assert_eq!(
        order_ids(&snap_zero),
        vec!["sub-a", "sub-z"],
        "missing/zero startedAtUnixMs must tie-break deterministically by subagentId"
    );
}

#[test]
fn summarize_recent_steps_clips_skips_empty_reasoning_and_caps_in_order() {
    let long_cmd = format!("cargo test --manifest-path src-tauri/Cargo.toml {}", "x".repeat(80));
    let items = vec![
        json!({ "id": "u1", "kind": "user", "text": "Inspect telemetry" }),
        json!({ "id": "r-empty", "kind": "reasoning", "text": "   \n\t  " }),
        json!({ "id": "t1", "kind": "tool", "toolKind": "read", "title": "Read types.rs", "filePath": "src-tauri/src/chat/subagents/types.rs", "status": "completed", "streaming": false }),
        json!({ "id": "r1", "kind": "reasoning", "text": "Checking diff summary edge cases\nSecond line ignored", "streaming": false }),
        json!({ "id": "a1", "kind": "assistant", "text": "Intermediate note" }),
        json!({ "id": "c1", "kind": "command", "toolKind": "commandExecution", "title": "Run tests", "command": long_cmd, "status": "running", "streaming": true }),
        json!({ "id": "t2", "kind": "tool", "toolKind": "edit", "title": "Edit events.rs", "filePath": "src-tauri/src/chat/subagents/events.rs", "status": "completed", "streaming": false }),
    ];

    let previews = events::summarize_recent_steps(&items, 3);
    assert_eq!(previews.len(), 3);
    assert_eq!(previews[0]["id"], "r1");
    assert_eq!(previews[0]["kind"], "reasoning");
    assert_eq!(previews[0]["title"], "Checking diff summary edge cases");
    assert!(previews[0].get("target").is_none());

    assert_eq!(previews[1]["id"], "c1");
    assert_eq!(previews[1]["kind"], "command");
    assert_eq!(previews[1]["toolKind"], "commandExecution");
    assert_eq!(previews[1]["streaming"], true);
    let target = previews[1]["target"].as_str().expect("clipped target");
    assert!(target.ends_with('…'));
    assert!(target.chars().count() <= 81);

    assert_eq!(previews[2]["id"], "t2");
    assert_eq!(previews[2]["toolKind"], "edit");
    assert_eq!(previews[2]["target"], "src-tauri/src/chat/subagents/events.rs");
}

#[test]
fn summarize_changed_files_dedupes_paths_counts_diffs_and_caps_at_eight() {
    let read_only = vec![
        json!({ "id": "r1", "kind": "tool", "toolKind": "read", "filePath": "src/a.rs", "text": "fn main() {}" }),
    ];
    assert!(events::summarize_changed_files(&read_only).is_none());

    let mut items = vec![
        json!({
            "id": "e1",
            "kind": "tool",
            "toolKind": "edit",
            "filePath": "src/a.rs",
            "addedLines": 4,
            "removedLines": 1
        }),
        json!({
            "id": "e2",
            "kind": "tool",
            "toolKind": "fileChange",
            "filePath": if cfg!(windows) { "SRC\\A.RS" } else { "  src/a.rs  " },
            "addedLines": 2,
            "removedLines": 3
        }),
        json!({
            "id": "e3",
            "kind": "tool",
            "toolKind": "commandExecution",
            "filePath": "src/diff_only.rs",
            "text": "diff --git a/src/diff_only.rs b/src/diff_only.rs\n--- a/src/diff_only.rs\n+++ b/src/diff_only.rs\n@@ -1,2 +1,3 @@\n context\n-old line\n+new line 1\n+new line 2\n"
        }),
    ];
    for idx in 0..8 {
        items.push(json!({
            "id": format!("extra-{idx}"),
            "kind": "tool",
            "toolKind": "edit",
            "filePath": format!("src/file_{idx}.rs"),
            "addedLines": 1,
            "removedLines": 0
        }));
    }

    let summary = events::summarize_changed_files(&items).expect("changed files summary");
    assert_eq!(summary["filesCount"], 10);
    assert_eq!(summary["addedLines"], 16); // 4 + 2 + 2 + 8*1
    assert_eq!(summary["removedLines"], 5); // 1 + 3 + 1 + 0
    let paths = summary["paths"].as_array().expect("paths array");
    assert_eq!(paths.len(), 8);
    assert_eq!(paths[0], "src/a.rs");
    assert_eq!(paths[1], "src/diff_only.rs");
    let files = summary["files"].as_array().expect("files array must remain uncapped");
    assert_eq!(files.len(), 10);
    assert_eq!(files[0]["path"], "src/a.rs");
    assert_eq!(files[0]["additions"], 6);
    assert_eq!(files[0]["deletions"], 4);
    assert_eq!(files[1]["path"], "src/diff_only.rs");
    assert_eq!(files[1]["additions"], 2);
    assert_eq!(files[1]["deletions"], 1);
    assert_eq!(files[9]["path"], "src/file_7.rs");
    assert_eq!(files[9]["additions"], 1);
    assert_eq!(files[9]["deletions"], 0);
}

#[test]
fn sync_child_thread_to_parent_snapshots_telemetry_and_slimming_preserves_it() {
    let parent_id = format!("tele-parent-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("tele-child-{}", uuid::Uuid::new_v4().simple());
    let child_branch_fallback_id = format!("tele-branch-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupThread(parent_id.clone());
    let _c2 = CleanupThread(child_id.clone());
    let _c3 = CleanupThread(child_branch_fallback_id.clone());

    let mut parent = blank_thread(&parent_id, None, "Parent", "antigravity", None);
    parent["subagentRuns"] = json!([
        {
            "subagentId": "sub_tele_1",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_tele_1",
            "childThreadId": child_id,
            "role": "Implementer",
            "workspaceMode": "branch",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 100,
            "updatedAtUnixMs": 100
        },
        {
            "subagentId": "sub_tele_2",
            "parentThreadId": parent_id,
            "parentToolCallId": "call_tele_2",
            "childThreadId": child_branch_fallback_id,
            "role": "Verifier",
            "workspaceMode": "branch",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 110,
            "updatedAtUnixMs": 110
        }
    ]);

    let mut child = blank_thread(&child_id, None, "Child", "claude", None);
    child["startedByAgent"] = json!(true);
    child["parentThreadId"] = json!(parent_id);
    child["status"] = json!("idle");
    child["gitBranch"] = json!("feat/subagent-custom");
    child["usage"] = json!({ "inputTokens": 1200, "outputTokens": 340, "costUsd": 0.042 });
    child["items"] = json!([
        { "id": "u-1", "kind": "user", "text": "Implement feature" },
        { "id": "t-1", "kind": "tool", "toolKind": "read", "title": "Read mod.rs", "filePath": "src/mod.rs", "status": "completed" },
        { "id": "t-2", "kind": "tool", "toolKind": "edit", "title": "Edit lib.rs", "filePath": "src/lib.rs", "addedLines": 12, "removedLines": 3, "status": "completed" },
        { "id": "a-1", "kind": "assistant", "text": "Implemented changes." }
    ]);

    let mut child_fallback = blank_thread(&child_branch_fallback_id, None, "Branch Fallback", "grok", None);
    child_fallback["startedByAgent"] = json!(true);
    child_fallback["parentThreadId"] = json!(parent_id);
    child_fallback["status"] = json!("idle");
    child_fallback["workspaceMode"] = json!("branch");
    child_fallback["worktreePath"] = json!("C:\\repo\\.kite\\worktrees\\subagent-deadbeef");
    child_fallback["usage"] = json!({ "inputTokens": 0, "outputTokens": 0, "costUsd": 0.0 });
    child_fallback["items"] = json!([
        { "id": "t-fb-1", "kind": "tool", "toolKind": "read", "title": "Inspect tests", "status": "completed" }
    ]);

    {
        let mut guard = threads().lock().unwrap();
        guard.push(parent);
        guard.push(child);
        guard.push(child_fallback);
    }

    sync_child_thread_to_parent(&child_id);
    sync_child_thread_to_parent(&child_branch_fallback_id);

    let (run1, run2) = {
        let guard = threads().lock().unwrap();
        let updated = guard
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .unwrap();
        (
            updated["subagentRuns"][0].clone(),
            updated["subagentRuns"][1].clone(),
        )
    };

    assert_eq!(run1["status"], "completed");
    assert_eq!(run1["branchName"], "feat/subagent-custom");
    assert_eq!(run1["usage"]["inputTokens"], 1200);
    assert_eq!(run1["usage"]["outputTokens"], 340);
    assert_eq!(run1["changedFilesSummary"]["filesCount"], 1);
    assert_eq!(run1["changedFilesSummary"]["addedLines"], 12);
    assert_eq!(run1["changedFilesSummary"]["removedLines"], 3);
    assert_eq!(run1["recentSteps"].as_array().unwrap().len(), 2);
    assert_eq!(run1["recentSteps"][1]["id"], "t-2");

    // Roundtrip through SubagentRun struct
    let parsed: SubagentRun = serde_json::from_value(run1.clone()).expect("SubagentRun deserialize");
    assert_eq!(parsed.branch_name.as_deref(), Some("feat/subagent-custom"));
    assert_eq!(parsed.recent_steps.len(), 2);
    assert_eq!(parsed.changed_files_summary.as_ref().unwrap().files_count, 1);
    assert_eq!(parsed.usage.as_ref().unwrap().input_tokens, 1200);

    assert_eq!(run2["branchName"], "kite/subagent-deadbeef");
    assert!(run2.get("usage").is_none(), "zero usage must not be persisted on run");
    assert!(run2.get("changedFilesSummary").is_none());

    // Slimming subagentRunUpdated strips items while keeping telemetry fields intact.
    let mut run_with_items = run1.clone();
    run_with_items["items"] = json!([{ "id": "t-1", "kind": "tool", "title": "Read mod.rs" }]);
    let steps_payload =
        events::build_subagent_steps_payload(&parent_id, "sub_tele_1", &run_with_items, Vec::new());
    assert_eq!(steps_payload["kind"], "subagentStepsUpdated");
    assert_eq!(steps_payload["branchName"], "feat/subagent-custom");
    assert_eq!(steps_payload["changedFilesSummary"]["filesCount"], 1);
    assert_eq!(steps_payload["usage"]["inputTokens"], 1200);
    assert_eq!(steps_payload["recentSteps"].as_array().unwrap().len(), 2);

    let mut update_payload = json!({
        "kind": "subagentRunUpdated",
        "threadId": parent_id,
        "run": run_with_items
    });
    events::emit_slim_for_test(&mut update_payload);
    assert_eq!(update_payload["run"]["items"].as_array().unwrap().len(), 0);
    assert_eq!(update_payload["run"]["branchName"], "feat/subagent-custom");
    assert_eq!(update_payload["run"]["changedFilesSummary"]["filesCount"], 1);
    assert_eq!(update_payload["run"]["usage"]["outputTokens"], 340);
    assert_eq!(update_payload["run"]["recentSteps"].as_array().unwrap().len(), 2);
}

#[test]
fn reconcile_background_tasks_ignores_still_running_heartbeat_and_marks_canceled_stopped() {
    let root = std::env::temp_dir().join(format!(
        "kite-bg-reconcile-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let logs = root.join(".system_generated").join("logs");
    std::fs::create_dir_all(&logs).unwrap();

    let transcript = [
        json!({
            "step_index": 1,
            "type": "GENERIC",
            "status": "RUNNING",
            "content": "Tool is running as a background task with task id: parent-hb/task-10\n"
        })
        .to_string(),
        json!({
            "step_index": 2,
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:12:39Z sender=parent-hb/task-10 priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 300s: node render.mjs\n</SYSTEM_MESSAGE>"
        })
        .to_string(),
        json!({
            "step_index": 3,
            "type": "GENERIC",
            "status": "RUNNING",
            "content": "Tool is running as a background task with task id: parent-hb/task-11\n"
        })
        .to_string(),
        json!({
            "step_index": 4,
            "type": "SYSTEM_MESSAGE",
            "status": "DONE",
            "content": "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:13:00Z sender=parent-hb/task-11 priority=MESSAGE_PRIORITY_LOW content=Task id \"parent-hb/task-11\" was canceled with result:\nTool execution was canceled\n</SYSTEM_MESSAGE>"
        })
        .to_string(),
    ]
    .join("\n");
    std::fs::write(logs.join("transcript_full.jsonl"), transcript).unwrap();

    let tid = format!("thread-bg-reconcile-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(tid.clone());
    let mut thread = blank_thread(&tid, None, "BG Reconcile Test", "antigravity", None);
    thread["status"] = json!("running");
    thread["providerSessionId"] = json!("parent-hb");
    thread["items"] = json!([
        {
            "id": "t_r_10",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Render video",
            "status": "running",
            "streaming": true,
            "text": "Tool is running as a background task with task id: parent-hb/task-10\n"
        },
        {
            "id": "t_r_11",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Run tests",
            "status": "running",
            "streaming": true,
            "text": "Tool is running as a background task with task id: parent-hb/task-11\n"
        },
        {
            "id": "t_r_12",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Raw heartbeat item",
            "status": "running",
            "streaming": true,
            "text": "The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-02T22:12:39Z sender=parent-hb/task-12 priority=MESSAGE_PRIORITY_HIGH content=Background command is still running after 300s: node render.mjs\n</SYSTEM_MESSAGE>"
        }
    ]);

    let outcome = reconcile_antigravity_subagents_in_thread(&mut thread, Some(&logs), false);
    assert!(outcome.changed, "canceled task-11 should update");

    let items = thread["items"].as_array().unwrap();
    let item10 = items.iter().find(|i| i["id"] == "t_r_10").unwrap();
    assert_eq!(
        item10["status"],
        json!("running"),
        "still-running heartbeat must leave task-10 running"
    );
    assert_eq!(item10["streaming"], json!(true));

    let item11 = items.iter().find(|i| i["id"] == "t_r_11").unwrap();
    assert_eq!(
        item11["status"],
        json!("stopped"),
        "canceled task-11 must settle to stopped"
    );
    assert_eq!(item11["streaming"], json!(false));
    assert_eq!(item11["text"], json!("Tool execution was canceled"));

    let item12 = items.iter().find(|i| i["id"] == "t_r_12").unwrap();
    assert_eq!(
        item12["status"],
        json!("running"),
        "raw still-running <SYSTEM_MESSAGE> text must not mark item completed"
    );
    assert_eq!(item12["streaming"], json!(true));

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn list_all_subagent_runs_with_thread_id_returns_only_target_thread_runs() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let tid_a = format!("parent-scoped-a-{suffix}");
    let tid_b = format!("parent-scoped-b-{suffix}");
    let child_a = format!("child-scoped-a-{suffix}");
    let _clean_a = CleanupThread(tid_a.clone());
    let _clean_b = CleanupThread(tid_b.clone());
    let _clean_ca = CleanupThread(child_a.clone());

    let mut thread_a = blank_thread(&tid_a, None, "Target Thread", "claude", Some("ws-a"));
    thread_a["subagentRuns"] = json!([
        {
            "subagentId": "sub-a-live",
            "parentThreadId": tid_a,
            "childThreadId": child_a,
            "role": "Worker A",
            "status": "running",
            "startedAtUnixMs": 1_000,
            "updatedAtUnixMs": 2_000,
            "items": [{ "id": "i1", "kind": "tool", "text": "heavy payload" }]
        },
        {
            "subagentId": "sub-a-done",
            "parentThreadId": tid_a,
            "role": "Worker A Done",
            "status": "completed",
            "startedAtUnixMs": 500,
            "completedAtUnixMs": 900,
            "items": []
        }
    ]);

    let mut child_thread_a = blank_thread(&child_a, None, "Child A", "claude", Some("ws-a"));
    child_thread_a["parentThreadId"] = json!(tid_a);
    child_thread_a["status"] = json!("waiting");
    child_thread_a["pendingApproval"] = json!({ "requestId": "req-1", "toolName": "bash" });

    let mut thread_b = blank_thread(&tid_b, None, "Other Thread", "codex", Some("ws-a"));
    thread_b["subagentRuns"] = json!([
        {
            "subagentId": "sub-b-live",
            "parentThreadId": tid_b,
            "role": "Worker B",
            "status": "running",
            "startedAtUnixMs": 3_000,
            "updatedAtUnixMs": 3_500,
            "items": []
        }
    ]);

    {
        let mut all = threads().lock().unwrap();
        all.push(thread_a);
        all.push(child_thread_a);
        all.push(thread_b);
    }

    let snap = list_all_subagent_runs_snapshot_with_options(GlobalSubagentRunsOptions {
        workspace_id: None,
        thread_id: Some(&tid_a),
        limit: 120,
        include_history: true,
        active_thread_ids: None,
        session_started_at_ms: None,
    });

    let runs = snap["runs"].as_array().expect("runs array");
    assert_eq!(runs.len(), 2, "must include only runs belonging to target thread");
    assert!(
        runs.iter().all(|e| e["threadId"] == json!(tid_a)),
        "no runs from unrelated thread B may leak"
    );
    let live_entry = runs
        .iter()
        .find(|e| e["run"]["subagentId"] == json!("sub-a-live"))
        .expect("live entry present");
    assert_eq!(live_entry["hasPendingApproval"], json!(true));
    assert_eq!(live_entry["run"]["status"], json!("waiting"));
    assert_eq!(
        live_entry["run"]["items"].as_array().map(Vec::len),
        Some(0),
        "step transcripts remain stripped in scoped summary"
    );
}

#[test]
fn provider_call_and_trajectory_twin_collapse_in_record_dedupe_and_summary() {
    let parent_id = format!("thr-twin-parent-{}", uuid::Uuid::new_v4());
    let child_id = format!("thr-twin-child-{}", uuid::Uuid::new_v4());
    let mut parent = blank_thread(&parent_id, None, "CRM Conecta", "antigravity", Some("ws-crm"));
    parent["status"] = json!("running");
    let mut child = blank_thread(&child_id, None, "Onboarding Codebase Explorer", "antigravity", Some("ws-crm"));
    child["parentThreadId"] = json!(parent_id);
    child["startedByAgent"] = json!(true);
    child["sideChat"] = json!(true);
    child["subagentRole"] = json!("Onboarding Codebase Explorer");
    child["status"] = json!("running");
    {
        let mut all = threads().lock().unwrap();
        all.push(parent);
        all.push(child);
    }

    // 1. Live streamed ACP call arrives first, then child thread binds to it.
    let call_item = json!({
        "id": "call_17055708894291769457",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "status": "running",
        "title": "MCP Tool kite_subagent_run",
        "subagentMeta": {
            "subagentId": "call_17055708894291769457",
            "role": "Onboarding Codebase Explorer",
            "prompt": "Read-only exploration of onboarding modules",
            "status": "running",
            "provider": "antigravity",
            "model": "gemini-4-hydrogen"
        }
    });
    record_subagent_tool_call(&parent_id, &call_item);

    let bound_item = json!({
        "id": "call_17055708894291769457",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "dispatch_subagent",
        "status": "running",
        "title": "Subagent · Onboarding Codebase Explorer",
        "subagentMeta": {
            "subagentId": child_id,
            "childThreadId": child_id,
            "role": "Onboarding Codebase Explorer",
            "prompt": "Read-only exploration of onboarding modules",
            "status": "running",
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "latestActivity": "File /app/generated-theme.css"
        }
    });
    record_subagent_tool_call(&parent_id, &bound_item);

    // 2. Late trajectory mirror (`t_*`) arrives unbound while `wait: true` is still blocking.
    let twin_item = json!({
        "id": "t_4e98c9dd-2df6-4484-9c2a-d82519d1bf24_32",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "status": "running",
        "title": "Subagent · Onboarding Codebase Explorer",
        "subagentMeta": {
            "subagentId": "t_4e98c9dd-2df6-4484-9c2a-d82519d1bf24_32",
            "role": "Onboarding Codebase Explorer",
            "prompt": "Read-only exploration of onboarding modules",
            "status": "running",
            "provider": "antigravity",
            "model": "gemini-4-hydrogen"
        }
    });
    record_subagent_tool_call(&parent_id, &twin_item);

    // 3. Unspawned rejected call (`body_too_large`) + its `t_*` twin collapse to 1 failed run,
    //    while a distinct sequential retry (`call_*` #2) remains separate.
    let fail_call_1 = json!({
        "id": "call_5409253927599129817",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "status": "failed",
        "title": "MCP Tool kite_subagent_run",
        "subagentMeta": {
            "subagentId": "call_5409253927599129817",
            "role": "Rust Catalog Worker",
            "prompt": "Build catalog and mod store",
            "status": "failed",
            "latestActivity": "body_too_large"
        }
    });
    let fail_twin_1 = json!({
        "id": "t_21e9444a-4c11-4e47-8583-bb59ed8320df_111",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "status": "failed",
        "title": "Subagent · Rust Catalog Worker",
        "subagentMeta": {
            "subagentId": "t_21e9444a-4c11-4e47-8583-bb59ed8320df_111",
            "role": "Rust Catalog Worker",
            "prompt": "Build catalog and mod store",
            "status": "failed",
            "latestActivity": "body_too_large"
        }
    });
    let fail_retry_2 = json!({
        "id": "call_5409253927599999999",
        "kind": "tool",
        "toolKind": "subagent",
        "toolName": "call_mcp_tool",
        "status": "failed",
        "title": "MCP Tool kite_subagent_run",
        "subagentMeta": {
            "subagentId": "call_5409253927599999999",
            "role": "Rust Catalog Worker",
            "prompt": "Build catalog and mod store",
            "status": "failed",
            "latestActivity": "body_too_large"
        }
    });
    record_subagent_tool_call(&parent_id, &fail_call_1);
    record_subagent_tool_call(&parent_id, &fail_twin_1);
    record_subagent_tool_call(&parent_id, &fail_retry_2);

    let parent_snap = {
        let all = threads().lock().unwrap();
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .unwrap()
            .clone()
    };
    let runs = parent_snap["subagentRuns"].as_array().expect("subagentRuns");
    assert_eq!(runs.len(), 3, "1 backed running + 1 failed pair + 1 distinct retry: {runs:?}");
    assert_eq!(runs[0]["childThreadId"], json!(child_id));
    assert_eq!(runs[0]["parentToolCallId"], json!("call_17055708894291769457"));
    assert_eq!(runs[0]["latestActivity"], json!("File /app/generated-theme.css"));

    let summary = crate::chat::threads::summary_of(&parent_snap).expect("summary");
    assert_eq!(summary["activeSubagents"].as_array().unwrap().len(), 1);
    assert_eq!(summary["liveSubagentCount"], json!(1));

    // 4. Persisted raw duplicates (legacy/in-flight) also collapse cleanly in dedupe_runs_for_read & summary_of.
    let mut persisted = blank_thread("thr-persisted-twins", None, "Persisted", "antigravity", None);
    persisted["subagentRuns"] = json!([
        {
            "subagentId": "cid-live-1",
            "childThreadId": "cid-live-1",
            "parentToolCallId": "call_live_1",
            "role": "Onboarding Codebase Explorer",
            "prompt": "Explore onboarding",
            "status": "running",
            "latestActivity": "File /theme.css",
            "startedAtUnixMs": 1_000,
            "updatedAtUnixMs": 1_200
        },
        {
            "subagentId": "t_live_1",
            "parentToolCallId": "t_live_1",
            "role": "Onboarding Codebase Explorer",
            "prompt": "Explore onboarding",
            "status": "running",
            "startedAtUnixMs": 1_068,
            "updatedAtUnixMs": 1_068
        },
        {
            "subagentId": "call_fail_1",
            "parentToolCallId": "call_fail_1",
            "role": "Rust Catalog Worker",
            "prompt": "Too large prompt",
            "status": "failed",
            "latestActivity": "body_too_large",
            "startedAtUnixMs": 2_000,
            "updatedAtUnixMs": 2_000
        },
        {
            "subagentId": "t_fail_1",
            "parentToolCallId": "t_fail_1",
            "role": "Rust Catalog Worker",
            "prompt": "Too large prompt",
            "status": "failed",
            "latestActivity": "body_too_large",
            "startedAtUnixMs": 2_070,
            "updatedAtUnixMs": 2_070
        }
    ]);
    let deduped = dedupe_runs_for_read(persisted["subagentRuns"].as_array().unwrap());
    assert_eq!(deduped.len(), 2, "persisted twins must collapse cleanly: {deduped:?}");
    let persisted_summary = crate::chat::threads::summary_of(&persisted).expect("persisted summary");
    assert_eq!(persisted_summary["activeSubagents"].as_array().unwrap().len(), 1);
    assert_eq!(persisted_summary["subagentCount"], json!(2));
    assert_eq!(persisted_summary["liveSubagentCount"], json!(1));
}

struct CleanupAgentProfile(String);
impl Drop for CleanupAgentProfile {
    fn drop(&mut self) {
        if let Ok(mut list) = crate::persist::agents().lock() {
            list.retain(|a| a.id != self.0);
        }
    }
}

struct CleanupTempDir(std::path::PathBuf);
impl Drop for CleanupTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn make_test_agent_profile(
    id: &str,
    name: &str,
    engine: &str,
    disabled_plugin_ids: Vec<String>,
) -> crate::persist::AgentProfile {
    crate::persist::AgentProfile {
        id: id.to_string(),
        name: name.to_string(),
        engine: engine.to_string(),
        purpose: "Tier routing test agent".to_string(),
        brief: "Test agent profile".to_string(),
        avatar: None,
        created_at_unix_ms: 1_700_000_000_000,
        pinned: false,
        order: 0,
        memory_budget: Some(2200),
        reflection_mode: Some("ask".to_string()),
        allow_agent_scheduling: Some(true),
        allow_agent_messaging: Some(true),
        default_mode: Some("fullAccess".to_string()),
        default_plan: Some(false),
        default_model: None,
        default_provider_options: Vec::new(),
        place_display_names: Vec::new(),
        disabled_plugin_ids,
        proactive_posture: None,
        default_node_id: None,
    }
}

#[test]
fn resolve_subagent_daemon_tier_selects_slim_for_scoped_roles_and_full_otherwise() {
    for role in [
        "Codebase Researcher",
        "  researcher  ",
        "Reviewer",
        "Code Review",
        "Verifier",
        "Verify invariants",
        "Security Audit",
        "Codebase Explorer",
        "Search files",
        "Lint checker",
        "Health Check",
        "Issue Triage",
    ] {
        assert_eq!(
            resolve_subagent_daemon_tier(Some(role), None, false),
            "slim",
            "expected slim tier for scoped role {role:?}"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(Some(role), None, true),
            "full",
            "expected full tier when user plugins required for role {role:?}"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(Some(role), Some("FULL"), false),
            "full",
            "expected explicit full override for role {role:?}"
        );
    }

    for role in [
        None,
        Some(""),
        Some("   "),
        Some("Worker"),
        Some("Rust Catalog Worker"),
        Some("Feature Implementer"),
    ] {
        assert_eq!(
            resolve_subagent_daemon_tier(role, None, false),
            "full",
            "expected conservative full tier for role {role:?}"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(role, Some("  Slim  "), false),
            "slim",
            "expected explicit slim override for role {role:?} without user plugins"
        );
        assert_eq!(
            resolve_subagent_daemon_tier(role, Some("slim"), true),
            "full",
            "user plugin requirement must override slim for role {role:?}"
        );
    }
}

#[test]
fn agent_profile_requires_user_plugins_checks_profile_and_disabled_plugins() {
    assert!(!agent_profile_requires_user_plugins(None));
    assert!(!agent_profile_requires_user_plugins(Some("   ")));
    assert!(!agent_profile_requires_user_plugins(Some(
        "nonexistent-profile-id"
    )));

    let enabled_id = format!("agent-tier-enabled-{}", uuid::Uuid::new_v4().simple());
    let disabled_all_id = format!("agent-tier-disabled-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupAgentProfile(enabled_id.clone());
    let _c2 = CleanupAgentProfile(disabled_all_id.clone());

    {
        let mut list = crate::persist::agents().lock().unwrap();
        list.push(make_test_agent_profile(
            &enabled_id,
            "Plugin Enabled Agent",
            "antigravity",
            Vec::new(),
        ));
        list.push(make_test_agent_profile(
            &disabled_all_id,
            "Plugin Disabled Agent",
            "antigravity",
            vec!["*".to_string()],
        ));
    }

    assert!(agent_profile_requires_user_plugins(Some(&enabled_id)));
    assert!(!agent_profile_requires_user_plugins(Some(&disabled_all_id)));
}

#[test]
fn spawn_child_subagent_thread_stamps_daemon_tier_for_antigravity() {
    let profile_id = format!("agent-sub-tier-{}", uuid::Uuid::new_v4().simple());
    let disabled_profile_id = format!("agent-sub-noplug-{}", uuid::Uuid::new_v4().simple());
    let _cp1 = CleanupAgentProfile(profile_id.clone());
    let _cp2 = CleanupAgentProfile(disabled_profile_id.clone());
    {
        let mut list = crate::persist::agents().lock().unwrap();
        list.push(make_test_agent_profile(
            &profile_id,
            "Plugin Bound Reviewer",
            "antigravity",
            Vec::new(),
        ));
        list.push(make_test_agent_profile(
            &disabled_profile_id,
            "Plugin Free Researcher",
            "antigravity",
            vec!["all".to_string()],
        ));
    }

    let slim_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Codebase Researcher".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Inspect daemon tier".to_string(),
    })
    .expect("spawn slim antigravity subagent");
    let _ct1 = CleanupThread(slim_spawn.child_thread_id.clone());

    let agy_alias_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("agy".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Verifier".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Verify agy alias slim tier".to_string(),
    })
    .expect("spawn slim agy alias subagent");
    let _ct2 = CleanupThread(agy_alias_spawn.child_thread_id.clone());

    let worker_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Worker".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "General implementation task".to_string(),
    })
    .expect("spawn full worker subagent");
    let _ct3 = CleanupThread(worker_spawn.child_thread_id.clone());

    let plugin_bound_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Codebase Researcher".to_string()),
        title: None,
        agent_id: Some(profile_id.clone()),
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Profile-bound research task".to_string(),
    })
    .expect("spawn plugin-bound antigravity subagent");
    let _ct4 = CleanupThread(plugin_bound_spawn.child_thread_id.clone());

    let plugin_disabled_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: None,
        role: Some("Codebase Researcher".to_string()),
        title: None,
        agent_id: Some(disabled_profile_id.clone()),
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Plugin-disabled profile research task".to_string(),
    })
    .expect("spawn plugin-disabled antigravity subagent");
    let _ct5 = CleanupThread(plugin_disabled_spawn.child_thread_id.clone());

    let grok_spawn = spawn_child_subagent_thread(ChildSubagentSpawnParams {
        parent_thread_id: None,
        provider: Some("grok".to_string()),
        model: Some("grok-3-mini".to_string()),
        effort: None,
        role: Some("Codebase Researcher".to_string()),
        title: None,
        agent_id: None,
        mode: None,
        workspace_mode: "inherit".to_string(),
        fallback_cwd: None,
        task: "Non-antigravity subagent".to_string(),
    })
    .expect("spawn grok subagent");
    let _ct6 = CleanupThread(grok_spawn.child_thread_id.clone());

    let all = threads().lock().unwrap();
    let get_tier = |tid: &str| -> Option<String> {
        all.iter()
            .find(|t| t["id"] == tid)
            .and_then(|t| t.get("daemonTier"))
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    assert_eq!(get_tier(&slim_spawn.child_thread_id).as_deref(), Some("slim"));
    assert_eq!(get_tier(&agy_alias_spawn.child_thread_id).as_deref(), Some("slim"));
    assert_eq!(get_tier(&worker_spawn.child_thread_id).as_deref(), Some("full"));
    assert_eq!(
        get_tier(&plugin_bound_spawn.child_thread_id).as_deref(),
        Some("full")
    );
    assert_eq!(
        get_tier(&plugin_disabled_spawn.child_thread_id).as_deref(),
        Some("slim")
    );
    assert_eq!(get_tier(&grok_spawn.child_thread_id), None);
}

#[test]
fn swarm_worker_thread_stamps_daemon_tier_for_antigravity() {
    let coord_id = format!("swarm-tier-coord-{}", uuid::Uuid::new_v4().simple());
    let temp_dir = std::env::temp_dir().join(format!(
        "kite-swarm-tier-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let _dir_guard = CleanupTempDir(temp_dir.clone());
    let _coord_guard = CleanupThread(coord_id.clone());

    let profile_id = format!("swarm-tier-agent-{}", uuid::Uuid::new_v4().simple());
    let profile_name = format!("Swarm Chartered Researcher {}", uuid::Uuid::new_v4().simple());
    let _agent_guard = CleanupAgentProfile(profile_id.clone());
    {
        let mut list = crate::persist::agents().lock().unwrap();
        list.push(make_test_agent_profile(
            &profile_id,
            &profile_name,
            "antigravity",
            Vec::new(),
        ));
    }

    let cwd_str = temp_dir.to_string_lossy().to_string();
    let mut coord = blank_thread(&coord_id, None, "Swarm Tier Coord", "antigravity", None);
    coord["workingDirectory"] = json!(cwd_str);
    threads().lock().unwrap().push(coord);

    let coord_addr = format!("thread:{coord_id}");
    let noop_launcher = |_cid: &str, _prompt: &str| -> Result<(), String> { Ok(()) };

    let add_worker = |name: &str, provider: &str, role: Option<&str>| {
        crate::chat::swarm::execute_swarm_action(
            &crate::dispatch::cli::SwarmCommand::Add {
                name: name.into(),
                provider: Some(provider.into()),
                model: None,
                effort: None,
                workspace: Some("inherit".into()),
                channels: Vec::new(),
                fork: None,
                role: role.map(str::to_string),
                title: None,
                override_stack: false,
                count: None,
                tasks: Vec::new(),
                system_role: None,
                brief: format!("Task for {name}"),
            },
            &coord_addr,
            Some(&cwd_str),
            Some(&noop_launcher),
        )
        .unwrap();
    };

    add_worker("researcher", "antigravity", Some("Codebase Researcher"));
    add_worker("builder", "antigravity", Some("Implementation Worker"));
    add_worker("chartered", "antigravity", Some(&profile_name));
    add_worker("grok-auditor", "grok", Some("Audit"));

    let (researcher_id, researcher_tier, builder_id, builder_tier, chartered_id, chartered_tier, grok_id, grok_tier) = {
        let all = threads().lock().unwrap();
        let find_member = |name: &str| -> (String, Option<String>) {
            let thread = all
                .iter()
                .find(|t| {
                    t.get("swarmParentThreadId").and_then(Value::as_str) == Some(coord_id.as_str())
                        && t.get("swarmMemberName").and_then(Value::as_str) == Some(name)
                })
                .expect("swarm member child thread");
            let id = thread
                .get("id")
                .and_then(Value::as_str)
                .expect("swarm member child thread id")
                .to_string();
            let tier = thread
                .get("daemonTier")
                .and_then(Value::as_str)
                .map(str::to_string);
            (id, tier)
        };
        let (r_id, r_tier) = find_member("researcher");
        let (b_id, b_tier) = find_member("builder");
        let (c_id, c_tier) = find_member("chartered");
        let (g_id, g_tier) = find_member("grok-auditor");
        (r_id, r_tier, b_id, b_tier, c_id, c_tier, g_id, g_tier)
    };
    let _c1 = CleanupThread(researcher_id);
    let _c2 = CleanupThread(builder_id);
    let _c3 = CleanupThread(chartered_id);
    let _c4 = CleanupThread(grok_id);

    assert_eq!(researcher_tier.as_deref(), Some("slim"));
    assert_eq!(builder_tier.as_deref(), Some("full"));
    assert_eq!(chartered_tier.as_deref(), Some("full"));
    assert_eq!(grok_tier, None);
}

#[test]
fn changed_files_summary_rolls_up_nested_subagents_transcript_and_slimming() {
    let root_id = format!("chg-root-{}", uuid::Uuid::new_v4().simple());
    let child_id = format!("chg-child-{}", uuid::Uuid::new_v4().simple());
    let grandchild_id = format!("chg-grand-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupThread(root_id.clone());
    let _c2 = CleanupThread(child_id.clone());
    let _c3 = CleanupThread(grandchild_id.clone());

    let mut root = blank_thread(&root_id, None, "Root", "antigravity", None);
    root["subagentRuns"] = json!([
        {
            "subagentId": "sub_child_1",
            "parentThreadId": root_id,
            "parentToolCallId": "call_child_1",
            "childThreadId": child_id,
            "role": "Implementer",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 1_000,
            "updatedAtUnixMs": 1_000
        }
    ]);

    let mut child = blank_thread(&child_id, None, "Child", "antigravity", None);
    child["parentThreadId"] = json!(root_id);
    child["status"] = json!("idle");
    child["items"] = json!([
        {
            "id": "c-edit-1",
            "kind": "tool",
            "toolKind": "edit",
            "filePath": "C:/repo/kite/.kite/worktrees/subagent-123/src/shared.ts",
            "addedLines": 4,
            "removedLines": 1,
            "status": "completed"
        }
    ]);
    child["subagentRuns"] = json!([
        {
            "subagentId": "sub_grand_1",
            "parentThreadId": child_id,
            "parentToolCallId": "call_grand_1",
            "childThreadId": grandchild_id,
            "role": "Helper",
            "status": "running",
            "stepCount": 0,
            "items": [],
            "startedAtUnixMs": 1_100,
            "updatedAtUnixMs": 1_100
        }
    ]);

    let mut grandchild = blank_thread(&grandchild_id, None, "Grandchild", "antigravity", None);
    grandchild["parentThreadId"] = json!(child_id);
    grandchild["status"] = json!("idle");
    grandchild["items"] = json!([
        {
            "id": "g-edit-1",
            "kind": "tool",
            "toolKind": "edit",
            "filePath": "C:/repo/kite/src/shared.ts",
            "addedLines": 3,
            "removedLines": 2,
            "status": "completed"
        },
        {
            "id": "g-edit-2",
            "kind": "tool",
            "toolKind": "fileChange",
            "filePath": "C:/repo/kite/src/extra.ts",
            "addedLines": 5,
            "removedLines": 0,
            "status": "completed"
        }
    ]);

    {
        let mut all = threads().lock().unwrap();
        all.push(root);
        all.push(child);
        all.push(grandchild);
    }

    // Syncing grandchild updates child AND propagates up to root!
    sync_child_thread_to_parent(&grandchild_id);

    let root_snap = {
        let all = threads().lock().unwrap();
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(root_id.as_str()))
            .unwrap()
            .clone()
    };
    let summary = &root_snap["subagentRuns"][0]["changedFilesSummary"];
    assert_eq!(summary["filesCount"], json!(2));
    assert_eq!(summary["addedLines"], json!(12));
    assert_eq!(summary["removedLines"], json!(3));
    let files = summary["files"].as_array().expect("nested rollup files");
    assert_eq!(files.len(), 2);

    // Slimming via project_thread_for_ipc on transcript-backed inline runs preserves changedFilesSummary.
    let transcript_run_thread = json!({
        "id": "thr-ipc-preserve",
        "items": [],
        "subagentRuns": [
            {
                "subagentId": "sub_uri_1",
                "parentThreadId": "thr-ipc-preserve",
                "parentToolCallId": "call_uri_1",
                "transcriptUri": "file:///tmp/t.jsonl",
                "role": "Worker",
                "status": "completed",
                "stepCount": 1,
                "items": [
                    {
                        "id": "u-edit-1",
                        "kind": "tool",
                        "toolKind": "edit",
                        "filePath": "src/from_transcript.rs",
                        "addedLines": 7,
                        "removedLines": 2,
                        "status": "completed"
                    }
                ],
                "startedAtUnixMs": 1_000,
                "updatedAtUnixMs": 1_000
            }
        ]
    });
    let projected = project_thread_for_ipc(transcript_run_thread);
    assert_eq!(projected["subagentRuns"][0]["items"].as_array().unwrap().len(), 0);
    assert_eq!(
        projected["subagentRuns"][0]["changedFilesSummary"]["filesCount"],
        json!(1)
    );
    assert_eq!(
        projected["subagentRuns"][0]["changedFilesSummary"]["files"][0]["path"],
        json!("src/from_transcript.rs")
    );
    assert_eq!(
        projected["subagentRuns"][0]["changedFilesSummary"]["files"][0]["additions"],
        json!(7)
    );
}

#[test]
fn standalone_argos_subagent_appears_in_global_snapshot_detail_and_can_be_stopped() {
    let child_id = format!("argos-standalone-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(child_id.clone());

    let mut child = blank_thread(&child_id, None, "Inspect layout", "claude", Some("ws-argos"));
    child["startedByAgent"] = json!(true);
    child["sideChat"] = json!(true);
    child["subagentRole"] = json!("Explorer");
    child["status"] = json!("running");
    child["createdAtUnixMs"] = json!(5_000);
    child["updatedAtUnixMs"] = json!(6_000);
    child["items"] = json!([
        { "id": "u-1", "kind": "user", "text": "Inspect RightDock spacing", "timestamp": 5_000 },
        { "id": "t-1", "kind": "tool", "title": "Read argosFloat.css", "status": "completed", "timestamp": 5_200 },
        { "id": "a-1", "kind": "assistant", "text": "Checking dock CSS tokens", "timestamp": 5_500 }
    ]);

    threads().lock().unwrap().push(child);

    let snap = list_all_subagent_runs_snapshot_with_options(GlobalSubagentRunsOptions {
        workspace_id: Some("ws-argos"),
        thread_id: None,
        limit: 50,
        include_history: false,
        active_thread_ids: None,
        session_started_at_ms: Some(1_000),
    });
    let runs = snap["runs"].as_array().expect("runs array");
    let found = runs
        .iter()
        .find(|entry| entry["threadId"] == child_id)
        .expect("standalone child in global snapshot");
    assert_eq!(found["threadTitle"], json!("Argos Director"));
    assert_eq!(found["run"]["subagentId"], json!(child_id));
    assert_eq!(found["run"]["childThreadId"], json!(child_id));
    assert_eq!(found["run"]["role"], json!("Explorer"));
    assert_eq!(found["run"]["status"], json!("running"));
    assert_eq!(found["run"]["prompt"], json!("Inspect RightDock spacing"));

    let detail = build_subagent_detail(&child_id, &child_id).expect("standalone detail");
    assert_eq!(detail["subagentId"], json!(child_id));
    assert_eq!(detail["stepCount"], json!(1));
    assert_eq!(detail["items"].as_array().unwrap().len(), 2);
    assert_eq!(detail["items"][1]["text"], json!("Checking dock CSS tokens"));

    let stopped = cancel_subagent_thread(&child_id, &child_id).expect("cancel standalone run");
    assert_eq!(stopped["status"], json!("killed"));
    crate::chat::kill_registry::clear_thread_killed(&child_id);
}

#[test]
fn reconcile_duplicate_subagent_state_heals_persisted_provider_subagent_and_tool_twins() {
    let tid = format!("twin-heal-{}", uuid::Uuid::new_v4().simple());
    let mut thread = blank_thread(&tid, None, "Twin Heal", "antigravity", None);
    let t0 = 1_797_029_899_500i64;
    thread["subagentRuns"] = json!([
        {
            "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
            "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
            "parentThreadId": tid,
            "parentToolCallId": "t_run1_547",
            "role": "sentinel",
            "status": "running",
            "stepCount": 60,
            "items": []
        }
    ]);
    thread["items"] = json!([
        { "id": "u1", "kind": "user", "text": "audit wave 2" },
        // Interleaved stuck fallback twins + live ACP calls (exact live repro shape)
        {
            "id": "t_run1_546",
            "kind": "tool",
            "toolKind": "dynamicToolCall",
            "toolName": "manage_task",
            "title": "manage task",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": t0 + 9,
            "text": ""
        },
        {
            "id": "t_run1_547",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "title": "Subagent · sentinel",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": t0 + 16,
            "text": "started thread:25f7e582-d919-4392-b51b-a9aaf4b3df03",
            "subagentMeta": {
                "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "role": "sentinel",
                "status": "running",
                "stepCount": 60
            }
        },
        {
            "id": "call_12384989908638356285",
            "kind": "tool",
            "toolKind": "other",
            "toolName": "manage_task",
            "title": "Run manage_task",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 469,
            "text": ""
        },
        {
            "id": "call_12384989908638358512",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "title": "MCP Tool kite_subagent_run",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": t0 + 483,
            "text": "started thread:25f7e582-d919-4392-b51b-a9aaf4b3df03",
            "subagentMeta": {
                "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                "role": "sentinel",
                "model": "gemini-4-neon",
                "prompt": "Perform strict Sentinel audit",
                "status": "running",
                "stepCount": 60
            }
        },
        // Stuck running run_command twin + completed live call
        {
            "id": "t_run1_549",
            "kind": "tool",
            "toolKind": "commandExecution",
            "toolName": "run_command",
            "title": "Restore schemas",
            "command": "git checkout -- schema.json",
            "status": "running",
            "streaming": true,
            "createdAtUnixMs": t0 + 20_420,
            "text": ""
        },
        {
            "id": "call_14414604767596067849",
            "kind": "tool",
            "toolKind": "execute",
            "toolName": "run_command",
            "title": "git checkout -- schema.json",
            "command": "git checkout -- schema.json",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 20_493,
            "text": "{\"exit_code\":0}"
        },
        // Live MCP kite_thread followed 12.4s later by fallback twin
        {
            "id": "call_17839334224951154135",
            "kind": "tool",
            "toolKind": "execute",
            "toolName": "call_mcp_tool",
            "title": "MCP Tool kite_thread",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 100_000,
            "text": "{\"items\":[]}"
        },
        {
            "id": "t_run1_563",
            "kind": "tool",
            "toolKind": "mcpToolCall",
            "toolName": "call_mcp_tool",
            "title": "kite-dispatch · kite_thread",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 112_396,
            "text": "Created At: ..."
        },
        // Two distinct legitimate call_* wait calls must BOTH survive
        {
            "id": "call_wait_1",
            "kind": "tool",
            "toolKind": "execute",
            "toolName": "call_mcp_tool",
            "title": "MCP Tool kite_subagent_wait",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 200_000,
            "text": "slice 1"
        },
        {
            "id": "call_wait_2",
            "kind": "tool",
            "toolKind": "execute",
            "toolName": "call_mcp_tool",
            "title": "MCP Tool kite_subagent_wait",
            "status": "completed",
            "streaming": false,
            "createdAtUnixMs": t0 + 205_000,
            "text": "slice 2"
        }
    ]);

    reconcile_duplicate_subagent_state(&mut thread);

    let tool_ids: Vec<&str> = thread["items"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|i| i["kind"] == "tool")
        .filter_map(|i| i["id"].as_str())
        .collect();
    assert_eq!(
        tool_ids,
        vec![
            "call_12384989908638356285",
            "call_12384989908638358512",
            "call_14414604767596067849",
            "call_17839334224951154135",
            "call_wait_1",
            "call_wait_2",
        ],
        "all t_* fallback twins must collapse into their live call_* twins while keeping distinct call_* items intact"
    );
    let sentinel = thread["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "call_12384989908638358512")
        .unwrap();
    assert_eq!(sentinel["createdAtUnixMs"], json!(t0 + 16));
    assert_eq!(sentinel["subagentMeta"]["model"], json!("gemini-4-neon"));
    assert_eq!(
        thread["subagentRuns"][0]["parentToolCallId"],
        json!("call_12384989908638358512")
    );
    let manage = thread["items"]
        .as_array()
        .unwrap()
        .iter()
        .find(|i| i["id"] == "call_12384989908638356285")
        .unwrap();
    assert_eq!(manage["status"], json!("completed"));
    assert_eq!(manage["streaming"], json!(false));
}

#[test]
fn upsert_tool_snapshot_live_acp_call_supersedes_earlier_fallback_twin_and_emits_remove() {
    use crate::chat::normalize::ToolCallSnapshot;
    use crate::chat::runtime::{live_turns, upsert_tool_snapshot, TurnRun};

    let uid = uuid::Uuid::new_v4().simple().to_string();
    let tid = format!("live-supersede-t-{uid}");
    let rid = format!("live-supersede-r-{uid}");
    let _cleanup = CleanupThread(tid.clone());

    let t0 = crate::chat::utils::now_ms();
    {
        let mut t = blank_thread(&tid, None, "Live Supersede", "antigravity", None);
        t["status"] = json!("running");
        t["items"] = json!([
            {
                "id": format!("t_{rid}_546"),
                "kind": "tool",
                "toolKind": "dynamicToolCall",
                "toolName": "manage_task",
                "title": "manage task",
                "status": "running",
                "streaming": true,
                "createdAtUnixMs": t0,
                "text": ""
            },
            {
                "id": format!("t_{rid}_547"),
                "kind": "tool",
                "toolKind": "subagent",
                "toolName": "call_mcp_tool",
                "title": "Subagent · sentinel",
                "status": "running",
                "streaming": true,
                "createdAtUnixMs": t0 + 10,
                "text": "",
                "subagentMeta": {
                    "subagentId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                    "childThreadId": "25f7e582-d919-4392-b51b-a9aaf4b3df03",
                    "role": "sentinel",
                    "status": "running",
                    "stepCount": 3
                }
            }
        ]);
        threads().lock().unwrap().push(t);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.insert(
            rid.clone(),
            TurnRun {
                revision: "rev-sup".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: format!("a-{uid}"),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: t0,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
        live.by_thread.insert(tid.clone(), rid.clone());
    }

    upsert_tool_snapshot(
        &tid,
        &rid,
        &ToolCallSnapshot {
            id: "call_12384989908638356285".into(),
            title: "Run manage_task".into(),
            tool_name: Some("manage_task".into()),
            kind: "other".into(),
            status: "completed".into(),
            output: String::new(),
            command: None,
            path: None,
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            parent_tool_use_id: None,
            subagent_meta: None,
            swarm_meta: None,
            task_list: None,
        },
    );
    upsert_tool_snapshot(
        &tid,
        &rid,
        &ToolCallSnapshot {
            id: "call_12384989908638358512".into(),
            title: "MCP Tool kite_subagent_run".into(),
            tool_name: Some("call_mcp_tool".into()),
            kind: "subagent".into(),
            status: "running".into(),
            output: "started thread:25f7e582-d919-4392-b51b-a9aaf4b3df03".into(),
            command: None,
            path: None,
            query: None,
            additions: None,
            deletions: None,
            raw_input: None,
            parent_tool_use_id: None,
            subagent_meta: Some(crate::acp::SubagentMeta {
                subagent_id: "25f7e582-d919-4392-b51b-a9aaf4b3df03".into(),
                role: "sentinel".into(),
                title: None,
                type_name: Some("antigravity".into()),
                provider: Some("antigravity".into()),
                model: Some("gemini-4-neon".into()),
                workspace_mode: Some("inherit".into()),
                prompt: Some("Audit Wave 2".into()),
                status: "running".into(),
                transcript_uri: None,
                child_thread_id: Some("25f7e582-d919-4392-b51b-a9aaf4b3df03".into()),
                remote_host: None,
                step_count: 1,
                latest_activity: Some("Reading files".into()),
            }),
            swarm_meta: None,
            task_list: None,
        },
    );

    let tool_ids: Vec<String> = threads()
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
    let removed_ids: Vec<String> = {
        let mut live = live_turns().lock().unwrap();
        let ids = live
            .runs
            .get(&rid)
            .unwrap()
            .events
            .iter()
            .filter(|ev| ev.get("kind").and_then(Value::as_str) == Some("remove"))
            .filter_map(|ev| ev.get("itemId").and_then(Value::as_str).map(str::to_string))
            .collect();
        live.by_thread.remove(&tid);
        live.runs.remove(&rid);
        ids
    };

    assert_eq!(
        tool_ids,
        vec![
            "call_12384989908638356285".to_string(),
            "call_12384989908638358512".to_string(),
        ]
    );
    assert!(removed_ids.contains(&format!("t_{rid}_546")), "{removed_ids:?}");
    assert!(removed_ids.contains(&format!("t_{rid}_547")), "{removed_ids:?}");
}

#[test]
fn remote_subagent_async_launch_stays_running_without_parent_model_and_reconciles_on_wait() {
    let parent_id = format!("parent-remote-{}", uuid::Uuid::new_v4().simple());
    let _cleanup = CleanupThread(parent_id.clone());
    let remote_host = "cdc2bad3-9364-44f4-bd8d-62a99d022104";
    let remote_tid = "c92af7f4-0bb0-47b0-b83f-d822a748abe3";
    let remote_addr = format!("remote:{remote_host}:thread:{remote_tid}");

    let mut parent = blank_thread(&parent_id, None, "Argos Remote Run", "antigravity", Some("ws-remote"));
    parent["model"] = json!("gemini-4-neon");
    parent["items"] = json!([
        {
            "id": "call_remote_arch_1",
            "kind": "tool",
            "toolKind": "subagent",
            "toolName": "call_mcp_tool",
            "title": "MCP Tool kite_subagent_run",
            "status": "completed",
            "text": format!("started {remote_addr}\n[subagent_id: {remote_addr}] [host: {remote_host}]"),
            "subagentMeta": {
                "subagentId": remote_addr,
                "role": "architect",
                "workspaceMode": "inherit",
                "prompt": "Audit VPS gateway",
                "status": "running",
                "remoteHost": remote_host,
                "stepCount": 0
            }
        }
    ]);
    threads().lock().unwrap().push(parent);

    // 1. Async launch receipt completes the launch RPC (~0.9s), but the remote subagent
    //    must remain `running` with no `completedAtUnixMs` and must NOT stamp parent's `gemini-4-neon`.
    let launch_item = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == parent_id)
        .unwrap()["items"][0]
        .clone();
    record_subagent_tool_call(&parent_id, &launch_item);

    {
        let all = threads().lock().unwrap();
        let p = all.iter().find(|t| t["id"] == parent_id).unwrap();
        let runs = p["subagentRuns"].as_array().expect("subagentRuns");
        assert_eq!(runs.len(), 1, "expected 1 remote run: {runs:?}");
        let r = &runs[0];
        assert_eq!(r["subagentId"], json!(remote_addr));
        assert_eq!(r["remoteHost"], json!(remote_host));
        assert!(r.get("childThreadId").is_none_or(Value::is_null));
        assert_eq!(r["status"], json!("running"), "async remote launch must not close in 0.9s");
        assert!(
            r.get("completedAtUnixMs").is_none_or(Value::is_null),
            "running remote subagent must not stamp completedAtUnixMs prematurely"
        );
        assert!(
            r.get("model").is_none_or(Value::is_null),
            "remote subagent must not inherit local parent model gemini-4-neon: {r:?}"
        );
    }

    // 2. When `kite_subagent_wait` / `read` finishes on the remote node, sync reconciles
    //    real status, model, steps, latestActivity, usage, and completedAtUnixMs.
    sync_remote_subagent_to_parent(RemoteSubagentSyncPatch {
        parent_thread_id: parent_id.clone(),
        remote_address: remote_addr.clone(),
        remote_host: remote_host.to_string(),
        remote_host_name: Some("Ubuntu VPS".to_string()),
        role: Some("architect".to_string()),
        prompt: Some("Audit VPS gateway".to_string()),
        workspace_mode: Some("inherit".to_string()),
        status: "done".to_string(),
        provider: Some("antigravity".to_string()),
        model: Some("gemini-4-hydrogen".to_string()),
        step_count: Some(14),
        recent_steps: vec![json!({
            "id": "rs-1",
            "kind": "tool",
            "title": "Read remote/server.rs",
            "status": "completed",
            "streaming": false
        })],
        latest_activity: Some("Completed remote gateway audit".to_string()),
        usage: Some(json!({ "inputTokens": 4200, "outputTokens": 980, "costUsd": 0.012 })),
        items: Vec::new(),
        final_text: Some("### Audit Report\nAll checks clean.".to_string()),
        wall_ms: Some(71_200),
        settled: true,
        allow_reopen: false,
    });

    // 3. Replaying the async launch receipt later must NEVER regress the settled remote run back to `running`.
    record_subagent_tool_call(&parent_id, &launch_item);

    let all = threads().lock().unwrap();
    let p = all.iter().find(|t| t["id"] == parent_id).unwrap();
    let runs = p["subagentRuns"].as_array().expect("subagentRuns");
    assert_eq!(runs.len(), 1);
    let r = &runs[0];
    assert_eq!(r["subagentId"], json!(remote_addr));
    assert_eq!(r["parentToolCallId"], json!("call_remote_arch_1"));
    assert_eq!(r["remoteHost"], json!(remote_host));
    assert_eq!(r["remoteHostName"], json!("Ubuntu VPS"));
    assert_eq!(r["status"], json!("completed"));
    assert_eq!(r["model"], json!("gemini-4-hydrogen"));
    assert_eq!(r["stepCount"], json!(14));
    assert_eq!(r["latestActivity"], json!("Completed remote gateway audit"));
    assert!(r["completedAtUnixMs"].as_i64().is_some());
    assert_eq!(r["items"].as_array().unwrap().len(), 1);
    assert_eq!(p["items"][0]["status"], json!("completed"));
    assert_eq!(p["items"][0]["subagentMeta"]["model"], json!("gemini-4-hydrogen"));
    assert_eq!(p["items"][0]["subagentMeta"]["stepCount"], json!(14));

    // format_subagent_wait_output must not double-prefix remote addresses with `thread:`.
    let formatted_remote = format_subagent_wait_output("Report ready", &remote_addr);
    assert_eq!(
        formatted_remote,
        format!("Report ready\n\n[subagent_id: {remote_addr}]")
    );
    let formatted_local = format_subagent_wait_output("Report ready", "local-child-1");
    assert_eq!(
        formatted_local,
        "Report ready\n\n[subagent_id: thread:local-child-1]"
    );
}

#[test]
fn learning_curator_threads_are_excluded_from_subagents_and_other_agents_resolve_real_owner_name() {
    let review_id = format!("learning-review-{}", uuid::Uuid::new_v4().simple());
    let legacy_review_id = format!("legacy-learning-review-{}", uuid::Uuid::new_v4().simple());
    let custom_sub_id = format!("custom-agent-sub-{}", uuid::Uuid::new_v4().simple());
    let custom_agent_id = format!("agent-sentinel-{}", uuid::Uuid::new_v4().simple());
    let _c1 = CleanupThread(review_id.clone());
    let _c2 = CleanupThread(legacy_review_id.clone());
    let _c3 = CleanupThread(custom_sub_id.clone());

    let mut review = blank_thread(&review_id, None, "Learning Review", "antigravity", Some("ws-lr"));
    review["startedByAgent"] = json!(true);
    review["sideChat"] = json!(true);
    review["ephemeral"] = json!(true);
    review["subagentRole"] = json!("learning-curator");
    review["createdAtUnixMs"] = json!(5_000);
    review["updatedAtUnixMs"] = json!(6_000);

    let mut legacy_review = blank_thread(&legacy_review_id, None, "Learning Review", "antigravity", Some("ws-lr"));
    legacy_review["startedByAgent"] = json!(true);
    legacy_review["sideChat"] = json!(true);
    legacy_review["ephemeral"] = json!(true);
    legacy_review["createdAtUnixMs"] = json!(5_000);
    legacy_review["updatedAtUnixMs"] = json!(6_000);

    let mut custom_sub = blank_thread(&custom_sub_id, None, "Audit PR", "antigravity", Some("ws-lr"));
    custom_sub["startedByAgent"] = json!(true);
    custom_sub["sideChat"] = json!(true);
    custom_sub["subagentRole"] = json!("reviewer");
    custom_sub["profileId"] = json!(custom_agent_id);
    custom_sub["status"] = json!("running");
    custom_sub["createdAtUnixMs"] = json!(5_000);
    custom_sub["updatedAtUnixMs"] = json!(6_000);

    assert!(!is_standalone_subagent_thread(&review));
    assert!(!is_standalone_subagent_thread(&legacy_review));
    assert!(is_standalone_subagent_thread(&custom_sub));

    {
        let mut agents_guard = crate::persist::agents().lock().unwrap();
        let profile: crate::persist::AgentProfile = serde_json::from_value(json!({
            "id": custom_agent_id,
            "name": "Sentinel QA",
            "engine": "antigravity",
            "avatar": null,
            "createdAtUnixMs": 1_000,
            "pinned": false,
            "order": 99
        }))
        .expect("agent profile");
        agents_guard.push(profile);
    }
    threads().lock().unwrap().extend([review, legacy_review, custom_sub]);

    let snap = list_all_subagent_runs_snapshot_with_options(GlobalSubagentRunsOptions {
        workspace_id: Some("ws-lr"),
        thread_id: None,
        limit: 50,
        include_history: true,
        active_thread_ids: None,
        session_started_at_ms: Some(1_000),
    });

    // Cleanup test agent profile before asserting.
    crate::persist::agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != custom_agent_id);

    let runs = snap["runs"].as_array().expect("runs array");
    assert!(
        !runs.iter().any(|e| e["threadId"] == review_id),
        "learning-curator thread must never appear in Subagents snapshot"
    );
    assert!(
        !runs.iter().any(|e| e["threadId"] == legacy_review_id),
        "legacy ephemeral Learning Review thread must never appear in Subagents snapshot"
    );
    assert!(build_subagent_detail(&review_id, &review_id).is_none());

    let found_custom = runs
        .iter()
        .find(|e| e["threadId"] == custom_sub_id)
        .expect("legitimate standalone agent delegate must still appear");
    assert_eq!(
        found_custom["threadTitle"],
        json!("Sentinel QA"),
        "standalone subagent must resolve its owning agent name instead of hardcoding Argos Director"
    );
}


