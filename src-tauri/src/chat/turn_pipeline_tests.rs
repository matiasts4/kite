use std::time::{Duration, Instant};

use super::*;
use crate::chat::session::ApprovalDecision;
use serde_json::{json, Value};

#[test]
fn tool_frames_merge_path_status_and_output_by_id() {
    let mut tracker = ToolCallTracker::default();
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "call-1",
        "kind": "read",
        "title": "Read normalize.rs",
        "rawInput": { "path": "src-tauri/src/chat/normalize.rs" }
    }));
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "call-1",
        "status": "completed",
        "locations": [{ "path": "src-tauri/src/chat/normalize.rs" }],
        "diff": { "additions": 18, "deletions": 4 }
    }));
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call_content_chunk",
        "toolCallId": "call-1",
        "content": "merged\n"
    }));
    let snap = tracker.snapshot("call-1").expect("merged tool");
    assert_eq!(snap.path.as_deref(), Some("src-tauri/src/chat/normalize.rs"));
    assert_eq!(snap.status, "completed");
    assert_eq!(snap.additions, Some(18));
    assert_eq!(snap.deletions, Some(4));
    assert_eq!(snap.output, "merged\n");
    assert_eq!(snap.kind, "read");
}

#[test]
fn deltas_flush_the_first_chunk_and_hold_the_next_until_the_window() {
    let mut coalescer = DeltaCoalescer::new(DELTA_WINDOW);
    let start = Instant::now();
    let first = coalescer.push_message("Hello", false, start);
    assert_eq!(first.as_deref(), Some("Hello"));
    assert!(coalescer.push_message(" there", false, start).is_none());
    assert!(coalescer.poll(start + DELTA_WINDOW.saturating_sub(Duration::from_millis(1))).is_empty());
    let flushed = coalescer.poll(start + DELTA_WINDOW);
    assert_eq!(flushed, vec![" there".to_string()]);
    let closed = coalescer.push_reasoning("done", true, start);
    assert_eq!(closed.as_deref(), Some("done"));
}

#[test]
fn unknown_frames_become_notices() {
    let mut tracker = ToolCallTracker::default();
    let events = tracker.ingest(&json!({ "method": "session/dance", "params": {} }));
    assert!(matches!(
        events.first(),
        Some(ProviderTurnEvent::Notice { code, .. }) if code == "unknownFrame"
    ));
}

#[test]
fn reverse_requests_become_questions_plans_and_approvals() {
    let mut tracker = ToolCallTracker::default();
    let question = tracker.ingest(&json!({
        "method": "x.ai/ask_user_question",
        "id": "q-1",
        "params": {
            "questions": [{
                "id": "color",
                "header": "Color",
                "options": ["red", "blue"],
                "allowCustomAnswer": true,
                "allowAttachments": false
            }]
        }
    }));
    assert!(matches!(
        question.first(),
        Some(ProviderTurnEvent::UserInputRequested { request }) if request.request_id == "q-1"
    ));
    let plan = tracker.ingest(&json!({
        "method": "x.ai/exit_plan_mode",
        "params": { "title": "Ship it", "plan": "do the thing" }
    }));
    assert!(matches!(plan.first(), Some(ProviderTurnEvent::PlanUpdated { .. })));
    let approval = tracker.ingest(&json!({
        "method": "session/request_permission",
        "id": "perm-1",
        "params": { "toolName": "shell", "title": "Run tests" }
    }));
    assert!(matches!(
        approval.first(),
        Some(ProviderTurnEvent::ApprovalRequested { request_id, .. }) if request_id == "perm-1"
    ));
}

#[test]
fn grok_accept_edits_clamps_to_supervised_and_auto_approval_is_once() {
    let grok = effective_permission_mode("grok", "acceptEdits");
    assert!(grok.clamped);
    assert_eq!(grok.effective, PermissionMode::Supervised);
    assert_eq!(grok_permission_flag(grok.effective), "default");
    let fx = effective_permission_mode("fx", "fullAccess");
    assert_eq!(fx.effective, PermissionMode::Supervised);
    let muse = effective_permission_mode("muse", "auto");
    assert_eq!(muse.effective, PermissionMode::Supervised);
    assert_eq!(automatic_approval_decision(), ApprovalDecision::AllowOnce);
    assert!(should_auto_approve("fullAccess", "bash"));
    assert!(should_auto_approve("acceptEdits", "write_file"));
    assert!(!should_auto_approve("acceptEdits", "bash"));
    assert!(!should_auto_approve("supervised", "write_file"));
}

#[test]
fn clap_usage_on_stderr_adds_no_assistant_item() {
    let projected = project_process_failure(
        Some(2),
        "error: a value is required for '--single <PROMPT>' but none was supplied\nUsage: grok -p <PROMPT>",
        "grok",
        &[],
    );
    assert!(projected.assistant_items.is_empty());
    assert!(matches!(
        projected.failure,
        Some(TurnFailure::CliUsageError { .. })
    ));
}

#[test]
fn auth_and_cli_flag_failures_classify_correctly() {
    let auth = classify_turn_failure(
        Some(1),
        "error: not authenticated. Run 'agy auth' to log in.",
        "antigravity",
    );
    assert!(matches!(auth, Some(TurnFailure::AuthRequired { .. })));

    let flag_err = classify_turn_failure(
        Some(2),
        "flags provided but not defined: -invalid-flag",
        "antigravity",
    );
    assert!(matches!(flag_err, Some(TurnFailure::CliUsageError { .. })));

    let model_err = classify_turn_failure(
        Some(1),
        "error: invalid model selection (--model \"Gemini 3.0 Flash\"): invalid model",
        "antigravity",
    );
    assert!(matches!(model_err, Some(TurnFailure::CliUsageError { .. })));
}

#[test]
fn usage_has_no_synthetic_cost_and_cancel_stays_silent() {
    let usage = usage_from_provider(10, 4, Some(2), Some(128_000), Some(1.5));
    let value = serde_json::to_value(&usage).unwrap();
    assert!(value.get("costUsd").is_none());
    assert_eq!(value["inputTokens"], 10);
    assert_eq!(completion_cue("cancelled", true), CompletionCue::Silent);
    assert_eq!(completion_cue("interrupted", false), CompletionCue::Silent);
    assert_eq!(completion_cue("completed", true), CompletionCue::Chime);
    assert_eq!(completion_cue("completed", false), CompletionCue::Silent);
}

#[test]
fn a_resume_handle_sends_only_the_new_delta() {
    for provider in ["grok", "antigravity", "codex", "claude", "cursor", "opencode"] {
        assert!(
            follow_up_uses_delta_only(Some("provider-session"), false),
            "{provider}"
        );
        assert!(!follow_up_uses_delta_only(None, false), "{provider}");
    }
    assert!(follow_up_uses_delta_only(None, true));
}

#[test]
fn catalogs_are_keyed_by_provider_and_connection() {
    assert_ne!(
        catalog_cache_key("grok", Some("acc-a")),
        catalog_cache_key("grok", Some("acc-b"))
    );
    assert_eq!(
        catalog_cache_key("agy", Some("acc-a")),
        catalog_cache_key("antigravity", Some("acc-a"))
    );
}

#[test]
fn effort_round_trips_through_provider_options() {
    let options = effort_option(&json!([]), Some("high"));
    let thread = json!({ "providerOptions": options });
    assert_eq!(hydrated_effort(&thread).as_deref(), Some("high"));
    let cleared = effort_option(&thread["providerOptions"], None);
    let cleared_thread = json!({ "providerOptions": cleared, "effort": Value::Null });
    assert!(hydrated_effort(&cleared_thread).is_none());
}

#[test]
fn tool_tracker_normalizes_subagent_and_swarm_calls_across_updates() {
    let mut tracker = ToolCallTracker::default();
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "sub-1",
        "name": "invoke_subagent",
        "title": "invoke_subagent",
        "rawInput": {
            "TypeName": "research",
            "Role": "Protocol Auditor",
            "Model": "flash_lite",
            "Workspace": "share",
            "Prompt": "Verify ACP frames."
        }
    }));
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "sub-1",
        "status": "completed",
        "rawOutput": "{\"conversationId\":\"conv-sub-1\",\"logAbsoluteUri\":\"file:///tmp/conv-sub-1.jsonl\"}"
    }));

    let sub_snap = tracker.snapshot("sub-1").expect("subagent snapshot");
    assert_eq!(sub_snap.kind, "subagent");
    assert_eq!(sub_snap.status, "completed");
    let meta = sub_snap.subagent_meta.as_ref().expect("subagent_meta");
    assert_eq!(meta.subagent_id, "conv-sub-1");
    assert_eq!(meta.role, "Protocol Auditor");
    assert_eq!(meta.model.as_deref(), Some("flash_lite"));
    assert_eq!(meta.workspace_mode.as_deref(), Some("share"));
    assert_eq!(
        meta.transcript_uri.as_deref(),
        Some("file:///tmp/conv-sub-1.jsonl")
    );

    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "swm-1",
        "name": "swarm",
        "rawInput": {
            "action": "title",
            "title": "Parser Rewrite"
        }
    }));
    let swarm_snap = tracker.snapshot("swm-1").expect("swarm snapshot");
    assert_eq!(swarm_snap.kind, "swarm");
    let swarm_meta = swarm_snap.swarm_meta.as_ref().expect("swarm_meta");
    assert_eq!(swarm_meta.action, "title");
    assert_eq!(swarm_meta.swarm_title.as_deref(), Some("Parser Rewrite"));
}

#[test]
fn tool_tracker_extracts_diff_counts_and_normalizes_file_change_kind() {
    let mut tracker = ToolCallTracker::default();
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "fc-acp-1",
        "kind": "edit",
        "name": "edit_file",
        "title": "Edit README.md",
        "rawInput": { "path": "README.md" }
    }));
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "fc-acp-1",
        "status": "completed",
        "content": [{
            "type": "diff",
            "path": "README.md",
            "oldText": "line a\nline b",
            "newText": "line a\nline b\nline c"
        }]
    }));
    let snap = tracker.snapshot("fc-acp-1").expect("file change snapshot");
    assert_eq!(snap.kind, "fileChange");
    assert_eq!(snap.path.as_deref(), Some("README.md"));
    assert_eq!(snap.additions, Some(1));
    assert_eq!(snap.deletions, Some(0));

    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "fc-raw-1",
        "name": "Edit",
        "rawInput": {
            "file_path": "src/lib.rs",
            "old_string": "fn a() {}\nfn b() {}",
            "new_string": "fn a() {}\nfn b_updated() {}\nfn c() {}"
        },
        "status": "completed"
    }));
    let raw_snap = tracker.snapshot("fc-raw-1").expect("raw diff snapshot");
    assert_eq!(raw_snap.kind, "fileChange");
    assert_eq!(raw_snap.path.as_deref(), Some("src/lib.rs"));
    assert_eq!(raw_snap.additions, Some(2));
    assert_eq!(raw_snap.deletions, Some(1));
}

#[test]
fn tool_tracker_marks_failed_cli_subagent_and_cleans_shell_redirections() {
    let mut tracker = ToolCallTracker::default();
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call",
        "toolCallId": "cli-sub-fail",
        "name": "run_command",
        "rawInput": {
            "CommandLine": "kite dispatch run --provider gemini \"Check routes\" 2>&1"
        }
    }));
    tracker.ingest(&json!({
        "sessionUpdate": "tool_call_update",
        "toolCallId": "cli-sub-fail",
        "status": "completed",
        "exitCode": 2,
        "rawOutput": "{\"status\":\"rejected\",\"exit\":2,\"error\":\"Unknown model gemini-2.5-flash\"}"
    }));

    let snap = tracker.snapshot("cli-sub-fail").expect("failed subagent snapshot");
    assert_eq!(snap.kind, "subagent");
    assert_eq!(snap.status, "failed");
    let meta = snap.subagent_meta.as_ref().expect("subagent_meta");
    assert_eq!(meta.role, "Gemini subagent");
    assert_eq!(meta.prompt.as_deref(), Some("Check routes"));
    assert_eq!(meta.status, "failed");
    assert_eq!(
        meta.latest_activity.as_deref(),
        Some("Unknown model gemini-2.5-flash")
    );
}

#[test]
fn classify_turn_failure_detects_resource_exhausted_and_reset_hint() {
    let bare = classify_turn_failure(Some(1), "RESOURCE_EXHAUSTED (code 429)", "antigravity");
    assert!(matches!(
        bare,
        Some(TurnFailure::UsageLimit { ref message, reset_at_unix_ms: None })
            if message.contains("RESOURCE_EXHAUSTED")
    ), "got {bare:?}");

    let with_reset = classify_turn_failure(
        Some(1),
        "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 1h30m5s.",
        "antigravity",
    );
    let Some(TurnFailure::UsageLimit { reset_at_unix_ms: Some(reset_at), .. }) = with_reset else {
        panic!("expected UsageLimit with parsed reset_at_unix_ms, got {with_reset:?}");
    };
    let delta_ms = reset_at - crate::chat::utils::now_ms();
    assert!(
        (5_390_000..=5_420_000).contains(&delta_ms),
        "expected ~1h30m5s delta ms, got {delta_ms}"
    );
}

#[test]
fn agy_acp_request_permission_extracts_tool_call_and_usage_update_accepts_used() {
    let mut tracker = ToolCallTracker::default();
    let perm_frame = json!({
        "jsonrpc": "2.0",
        "method": "session/request_permission",
        "params": {
            "sessionId": "s-agy-1",
            "toolCall": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_123",
                "name": "run_command",
                "args": { "CommandLine": "Test-Path .codegraph; git log -n 15 --oneline" },
                "status": "pending",
                "kind": "execute",
                "title": "Test-Path .codegraph; git log -n 15 --oneline",
                "rawInput": { "CommandLine": "Test-Path .codegraph; git log -n 15 --oneline" }
            },
            "options": [
                { "optionId": "allow", "name": "Allow", "kind": "allow_once" },
                { "optionId": "deny", "name": "Deny", "kind": "reject_once" }
            ]
        },
        "id": "1"
    });
    let events = tracker.ingest(&perm_frame);
    match events.first() {
        Some(ProviderTurnEvent::ApprovalRequested {
            request_id,
            rpc_id_is_string,
            tool_name,
            command,
            options,
            ..
        }) => {
            assert_eq!(request_id, "1");
            assert!(*rpc_id_is_string);
            assert_eq!(tool_name, "run_command");
            assert_eq!(
                command.as_deref(),
                Some("Test-Path .codegraph; git log -n 15 --oneline")
            );
            assert_eq!(options.len(), 2);
            assert_eq!(options[0].option_id, "allow");
            assert!(!crate::chat::normalize::should_auto_approve(
                "acceptEdits",
                tool_name
            ));
            assert!(crate::chat::normalize::should_auto_approve(
                "acceptEdits",
                "edit_file"
            ));
        }
        other => panic!("expected ApprovalRequested, got {other:?}"),
    }

    let usage_events = tracker.ingest(&json!({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": "s-agy-1",
            "update": {
                "sessionUpdate": "usage_update",
                "used": 24345,
                "size": 1048576
            }
        }
    }));
    match usage_events.first() {
        Some(ProviderTurnEvent::UsageUpdated { usage }) => {
            assert_eq!(usage.input_tokens, 24345);
        }
        other => panic!("expected UsageUpdated, got {other:?}"),
    }
}

#[test]
fn acp_tool_call_preserves_normalized_tool_name_and_ignores_wait_timeout_failure() {
    let mut tracker = ToolCallTracker::default();
    let invoke_events = tracker.ingest(&json!({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": "s-agy-2",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_invoke_1",
                "title": "Run invoke_subagent",
                "status": "failed",
                "rawOutput": "Denied by PreToolUse pre-tool hook: native invoke_subagent is blocked"
            }
        }
    }));
    match invoke_events.first() {
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) => {
            assert_eq!(tool.tool_name.as_deref(), Some("invoke_subagent"));
            assert_eq!(tool.kind, "subagent");
            assert_eq!(tool.status, "failed");
        }
        other => panic!("expected ToolCallUpdated, got {other:?}"),
    }

    let timeout_events = tracker.ingest(&json!({
        "jsonrpc": "2.0",
        "method": "session/update",
        "params": {
            "sessionId": "s-agy-2",
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_kite_run_1",
                "title": "MCP Tool kite_subagent_run",
                "status": "completed",
                "rawInput": { "role": "Verifier", "task": "Inspect build" },
                "rawOutput": "{\"op\":\"wait\",\"status\":\"failed\",\"error\":\"timeout\",\"address\":\"thread:child-abc12345\",\"submitted\":false}"
            }
        }
    }));
    match timeout_events.first() {
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) => {
            assert_eq!(tool.tool_name.as_deref(), Some("kite_subagent_run"));
            assert_ne!(
                tool.status, "failed",
                "wait-slice timeout receipt must not force failed status in tracker"
            );
        }
        other => panic!("expected ToolCallUpdated, got {other:?}"),
    }
}

#[test]
fn codex_claude_pi_and_dialect_reverse_requests_project_cleanly() {
    let mut tracker = ToolCallTracker::default();

    let codex_approval = tracker.ingest(&json!({
        "id": 77,
        "method": "item/commandExecution/requestApproval",
        "params": { "command": "cargo test", "reason": "Run unit suite" }
    }));
    assert!(matches!(
        codex_approval.first(),
        Some(ProviderTurnEvent::ApprovalRequested { request_id, rpc_id_is_string: false, .. })
            if request_id == "77"
    ));

    let codex_input = tracker.ingest(&json!({
        "id": "ui-1",
        "method": "item/tool/requestUserInput",
        "params": {
            "questions": [{
                "id": "env",
                "header": "Target",
                "options": ["dev", "prod"]
            }]
        }
    }));
    assert!(matches!(
        codex_input.first(),
        Some(ProviderTurnEvent::UserInputRequested { request }) if request.request_id == "ui-1"
    ));

    let claude_perm = tracker.ingest(&json!({
        "type": "control_request",
        "request_id": "req_9",
        "request": {
            "subtype": "can_use_tool",
            "tool_name": "Bash",
            "input": { "command": "git status" }
        }
    }));
    assert!(matches!(
        claude_perm.first(),
        Some(ProviderTurnEvent::ApprovalRequested { request_id, rpc_id_is_string: true, tool_name, .. })
            if request_id == "req_9" && tool_name == "Bash"
    ));

    let cursor_q = tracker.ingest(&json!({
        "jsonrpc": "2.0",
        "id": "cq-1",
        "method": "cursor/ask_question",
        "params": { "questions": [{ "id": "q1", "question": "Proceed?", "options": ["yes", "no"] }] }
    }));
    assert!(matches!(
        cursor_q.first(),
        Some(ProviderTurnEvent::UserInputRequested { request }) if request.request_id == "cq-1"
    ));

    let pi_tool = tracker.ingest(&json!({
        "type": "tool_execution_start",
        "toolCallId": "pi-t1",
        "toolName": "bash",
        "args": { "command": "ls" }
    }));
    assert!(matches!(
        pi_tool.first(),
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) if tool.id == "pi-t1"
    ));
}

#[test]
fn codex_and_claude_streaming_frames_project_without_unknown_frame_notices() {
    let mut tracker = ToolCallTracker::default();

    let codex_reasoning = tracker.ingest(&json!({
        "method": "item/reasoning/textDelta",
        "params": { "itemId": "rs-1", "delta": "Checking files..." }
    }));
    assert!(matches!(
        codex_reasoning.first(),
        Some(ProviderTurnEvent::ReasoningDelta { text }) if text == "Checking files..."
    ));

    let codex_msg_start = tracker.ingest(&json!({
        "method": "item/started",
        "params": { "item": { "id": "msg-1", "type": "agentMessage" } }
    }));
    assert!(codex_msg_start.is_empty());
    assert!(ToolCallTracker::is_recognized_benign_frame(&json!({
        "method": "item/started",
        "params": { "item": { "id": "msg-1", "type": "agentMessage" } }
    })));

    let codex_tool = tracker.ingest(&json!({
        "method": "item/started",
        "params": {
            "item": {
                "id": "cmd-1",
                "type": "commandExecution",
                "command": "cargo check",
                "status": "inProgress"
            }
        }
    }));
    assert!(matches!(
        codex_tool.first(),
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) if tool.id == "cmd-1"
    ));

    let codex_chunk = tracker.ingest(&json!({
        "method": "item/commandExecution/outputDelta",
        "params": { "itemId": "cmd-1", "delta": "Compiling kite...\n" }
    }));
    match codex_chunk.first() {
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) => {
            assert_eq!(tool.id, "cmd-1");
            assert!(tool.output.contains("Compiling kite..."), "{}", tool.output);
        }
        other => panic!("expected ToolCallUpdated for outputDelta, got {other:?}"),
    }

    let codex_usage = tracker.ingest(&json!({
        "method": "thread/tokenUsage/updated",
        "params": {
            "tokenUsage": {
                "total": {
                    "inputTokens": 420,
                    "outputTokens": 80,
                    "cachedInputTokens": 120
                },
                "modelContextWindow": 200000
            }
        }
    }));
    assert!(matches!(
        codex_usage.first(),
        Some(ProviderTurnEvent::UsageUpdated { usage })
            if usage.input_tokens == 420 && usage.output_tokens == 80 && usage.context_window_tokens == Some(200000)
    ));

    let codex_plan = tracker.ingest(&json!({
        "method": "turn/plan/updated",
        "params": {
            "explanation": "Rollout plan",
            "plan": [{ "step": "Run cargo test", "status": "completed" }]
        }
    }));
    assert!(matches!(
        codex_plan.first(),
        Some(ProviderTurnEvent::PlanUpdated { title, body, .. })
            if title == "Rollout plan" && body.contains("Run cargo test")
    ));

    assert!(ToolCallTracker::is_recognized_benign_frame(&json!({
        "method": "turn/diff/updated",
        "params": { "diff": "" }
    })));

    let claude_thinking = tracker.ingest(&json!({
        "type": "stream_event",
        "event": {
            "type": "content_block_delta",
            "delta": { "type": "thinking_delta", "thinking": "Step 1" }
        }
    }));
    assert!(matches!(
        claude_thinking.first(),
        Some(ProviderTurnEvent::ReasoningDelta { text }) if text == "Step 1"
    ));

    let claude_tool = tracker.ingest(&json!({
        "type": "stream_event",
        "event": {
            "type": "content_block_start",
            "content_block": { "type": "tool_use", "id": "tu-1", "name": "Read" }
        }
    }));
    assert!(matches!(
        claude_tool.first(),
        Some(ProviderTurnEvent::ToolCallUpdated { tool }) if tool.id == "tu-1"
    ));

    let claude_usage = tracker.ingest(&json!({
        "type": "stream_event",
        "event": {
            "type": "message_delta",
            "usage": { "input_tokens": 90, "output_tokens": 15 }
        }
    }));
    assert!(matches!(
        claude_usage.first(),
        Some(ProviderTurnEvent::UsageUpdated { usage }) if usage.output_tokens == 15
    ));

    assert!(ToolCallTracker::is_recognized_benign_frame(&json!({
        "type": "stream_event",
        "event": { "type": "content_block_stop", "index": 0 }
    })));
    assert!(!ToolCallTracker::is_recognized_benign_frame(&json!({
        "method": "unknown/future_method"
    })));
}

#[test]
fn available_commands_update_emits_commands_only_when_non_empty() {
    let mut tracker = ToolCallTracker::default();
    let empty = tracker.ingest(&json!({
        "method": "session/update",
        "params": {
            "sessionId": "s-1",
            "update": { "sessionUpdate": "available_commands_update" }
        }
    }));
    assert!(empty.is_empty());

    let populated = tracker.ingest(&json!({
        "method": "session/update",
        "params": {
            "sessionId": "s-1",
            "update": {
                "sessionUpdate": "available_commands_update",
                "availableCommands": [
                    { "name": "review", "description": "Code review", "input": { "hint": "branch" } }
                ]
            }
        }
    }));
    assert_eq!(
        populated,
        vec![ProviderTurnEvent::AvailableCommands {
            commands: vec![crate::chat::session::SlashCommandInfo {
                name: "/review".to_string(),
                description: Some("Code review".to_string()),
                input_hint: Some("branch".to_string()),
            }]
        }]
    );
}

#[test]
fn malformed_function_call_payload_keywords_do_not_misclassify_as_usage_limit_or_auth() {
    let malformed_with_quota = "A response attempt was discarded because it contained an improperly formatted function call: Malformed function call: call:default_api:call_mcp_tool{Arguments:{content: \"LiveStageExecutor::fetch_quota passes force: false, rate limit, sign in, login, unauthorized, usage: foo\"}}\nPlease use a properly formatted function call\nRetries remaining: 3";
    let failure = classify_turn_failure(Some(1), malformed_with_quota, "antigravity")
        .expect("malformed function call must still produce a failure");
    match failure {
        TurnFailure::ProcessError { message, .. } => {
            assert!(
                message.to_ascii_lowercase().contains("malformed function call")
                    || message.to_ascii_lowercase().contains("improperly formatted function call"),
                "expected malformed function call summary, got: {message}"
            );
            assert!(
                !message.contains("fetch_quota"),
                "dumped raw tool payload must be stripped from the banner message: {message}"
            );
        }
        other => panic!(
            "malformed function call mentioning quota/login in tool args must classify as ProcessError, got {other:?}"
        ),
    }

    // Differential check: genuine quota & auth failures must keep their exact classification.
    assert!(matches!(
        classify_turn_failure(
            Some(1),
            "Individual quota reached. Resets in 129h9m59s.",
            "antigravity"
        ),
        Some(TurnFailure::UsageLimit { .. })
    ));
    assert!(matches!(
        classify_turn_failure(
            Some(1),
            "API error (attempt 5): RESOURCE_EXHAUSTED: rate limit exceeded",
            "antigravity"
        ),
        Some(TurnFailure::UsageLimit { .. })
    ));
    assert!(matches!(
        classify_turn_failure(Some(1), "authentication required: please sign in", "antigravity"),
        Some(TurnFailure::AuthRequired { .. })
    ));
}
