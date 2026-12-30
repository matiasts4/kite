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
    assert!(matches!(
        classify_turn_failure(
            Some(1),
            r#"API error (attempt 3): request failed: Post "https://daily-cloudcode-pa.googleapis.com": dial tcp: i/o timeout"#,
            "antigravity"
        ),
        Some(TurnFailure::NetworkError { .. })
    ));
    assert!(matches!(
        classify_turn_failure(
            Some(1),
            "UNAVAILABLE (code 503): upstream connect error",
            "antigravity"
        ),
        Some(TurnFailure::NetworkError { .. })
    ));
    assert!(matches!(
        classify_turn_failure(
            Some(1),
            "The stream was interrupted: wsarecv: connection reset by peer",
            "antigravity"
        ),
        Some(TurnFailure::NetworkError { .. })
    ));
}

#[test]
fn sensitive_guard_vetoes_full_access_and_session_auto_while_preserving_non_sensitive_auto_approve() {
    let tid = format!("thr-sens-veto-{}", uuid::Uuid::new_v4().simple());
    let run_id = format!("run-sens-veto-{}", uuid::Uuid::new_v4().simple());

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(
            &tid,
            Some("agent-veto-test"),
            "Sensitive Veto Test",
            "antigravity",
            None,
        );
        t["mode"] = json!("fullAccess");
        t["status"] = json!("running");
        list.push(t);
    }

    // Grant session-wide auto-approval to verify sensitive guard vetoes even `session_auto`.
    crate::chat::runtime::pipeline::write_approval_to_run(&tid, "warmup-req", "allowForSession");

    // 1. Differential non-sensitive write in `fullAccess` + `session_auto` still auto-approves.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &tid,
        &run_id,
        "req-safe-doc",
        true,
        "write_file",
        "Write docs/guide.md",
        None,
        None,
        Some("docs/guide.md"),
        None,
        &json!({ "TargetFile": "docs/guide.md" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let thread = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        assert!(
            thread["pendingApproval"].is_null(),
            "non-sensitive write under fullAccess must still auto-approve"
        );
    }

    // 2. Read-only inspection of Swarm must NOT trigger a sensitive gate.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &tid,
        &run_id,
        "req-read-swarm",
        true,
        "read_file",
        "Read swarm state",
        None,
        None,
        Some("src-tauri/src/chat/swarm/state.rs"),
        None,
        &json!({ "Path": "src-tauri/src/chat/swarm/state.rs" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let thread = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        assert!(
            thread["pendingApproval"].is_null(),
            "read_file on Swarm must not trigger false sensitive gate"
        );
    }

    // 3. Swarm write via `..` traversal under `fullAccess` + `session_auto` MUST be vetoed!
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &tid,
        &run_id,
        "req-swarm-veto",
        true,
        "edit_file",
        "Edit Swarm state",
        None,
        None,
        Some("../chat/swarm/state.rs"),
        None,
        &json!({ "Path": "../chat/swarm/state.rs" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let thread = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        assert_eq!(thread["status"], json!("waiting"));
        assert_eq!(thread["pendingApproval"]["id"], json!("req-swarm-veto"));
        let modules = thread["pendingApproval"]["sensitiveGate"]["matchedModules"]
            .as_array()
            .expect("sensitiveGate.matchedModules");
        assert!(modules.iter().any(|m| m == "Swarm"));
        assert_eq!(
            thread["pendingApproval"]["sensitiveGate"]["severity"],
            json!("sensitive")
        );
    }

    // 4. Resolving via `crate::chat::respond_approval` clears pendingApproval and resumes running.
    crate::chat::respond_approval(&tid, "req-swarm-veto", ApprovalDecision::AllowOnce);
    {
        let list = crate::persist::threads().lock().unwrap();
        let thread = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        assert!(thread["pendingApproval"].is_null());
        assert_eq!(thread["status"], json!("running"));
    }

    // Clean up test thread + notifications.
    crate::chat::runtime::pipeline::clear_session_auto_approved(&tid);
    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    crate::persist::notifications()
        .lock()
        .unwrap()
        .retain(|n| n.pointer("/target/id").and_then(Value::as_str) != Some(tid.as_str()));
}

#[test]
fn proposal_approval_persists_across_ram_clear_and_inherits_up_to_3_parent_hops_without_cycles() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let root_id = format!("thr-prop-root-{suffix}");
    let hop1_id = format!("thr-prop-hop1-{suffix}");
    let hop2_id = format!("thr-prop-hop2-{suffix}");
    let hop3_id = format!("thr-prop-hop3-{suffix}");
    let hop4_id = format!("thr-prop-hop4-{suffix}");
    let cyc_a = format!("thr-prop-cyca-{suffix}");
    let cyc_b = format!("thr-prop-cycb-{suffix}");

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let make = |id: &str, parent: Option<&str>| {
            let mut t = crate::chat::threads::blank_thread(
                id,
                Some("agent-prop-test"),
                "Proposal Inheritance Test",
                "antigravity",
                None,
            );
            if let Some(p) = parent {
                t["parentThreadId"] = json!(p);
            }
            t
        };
        list.push(make(&root_id, None));
        list.push(make(&hop1_id, Some(&root_id)));
        list.push(make(&hop2_id, Some(&hop1_id)));
        list.push(make(&hop3_id, Some(&hop2_id)));
        list.push(make(&hop4_id, Some(&hop3_id)));
        list.push(make(&cyc_a, Some(&cyc_b)));
        list.push(make(&cyc_b, Some(&cyc_a)));
    }

    assert!(!crate::chat::runtime::pipeline::is_thread_proposal_approved(&root_id));
    crate::chat::runtime::pipeline::grant_thread_proposal_approval(&format!("thread:{root_id}"));

    {
        let list = crate::persist::threads().lock().unwrap();
        let root = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(root_id.as_str()))
            .unwrap();
        assert_eq!(root["proposalApproved"], json!(true));
    }

    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&root_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop1_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop2_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop3_id));
    assert!(
        !crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop4_id),
        "4th hop must exceed 3-hop parent inheritance limit"
    );
    assert!(
        !crate::chat::runtime::pipeline::is_thread_proposal_approved(&cyc_a),
        "parentThreadId cycles must terminate safely"
    );

    // Clear RAM cache to simulate restart; persisted proposalApproved must still resolve & inherit.
    crate::chat::runtime::pipeline::clear_ram_proposal_approval_for_test(&root_id);
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&root_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop1_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop2_id));
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop3_id));
    assert!(!crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop4_id));

    // Clearing session auto-approval clears both RAM and persisted proposalApproved.
    crate::chat::runtime::pipeline::clear_session_auto_approved(&root_id);
    {
        let list = crate::persist::threads().lock().unwrap();
        let root = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(root_id.as_str()))
            .unwrap();
        assert!(root["proposalApproved"].is_null());
    }
    assert!(!crate::chat::runtime::pipeline::is_thread_proposal_approved(&root_id));
    assert!(!crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop1_id));
    assert!(!crate::chat::runtime::pipeline::is_thread_proposal_approved(&hop3_id));

    crate::persist::threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str).unwrap_or("");
        ![&root_id, &hop1_id, &hop2_id, &hop3_id, &hop4_id, &cyc_a, &cyc_b]
            .iter()
            .any(|k| k.as_str() == id)
    });
}

#[test]
fn inherited_proposal_approval_auto_approves_non_sensitive_child_writes_but_vetoes_sensitive_modules() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let parent_id = format!("thr-inh-parent-{suffix}");
    let child_id = format!("thr-inh-child-{suffix}");
    let run_id = format!("run-inh-child-{suffix}");

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut parent = crate::chat::threads::blank_thread(
            &parent_id,
            None,
            "Parent Proposal Thread",
            "antigravity",
            None,
        );
        parent["mode"] = json!("supervised");
        let mut child = crate::chat::threads::blank_thread(
            &child_id,
            None,
            "Child Subagent Thread",
            "antigravity",
            None,
        );
        child["mode"] = json!("supervised");
        child["parentThreadId"] = json!(parent_id);
        child["startedByAgent"] = json!(true);
        child["status"] = json!("running");
        list.push(parent);
        list.push(child);
    }

    // Grant on parent and wipe RAM cache so child exercises persisted parent inheritance.
    crate::chat::runtime::pipeline::grant_thread_proposal_approval(&parent_id);
    crate::chat::runtime::pipeline::clear_ram_proposal_approval_for_test(&parent_id);
    assert!(crate::chat::runtime::pipeline::is_thread_proposal_approved(&child_id));

    // 1. Non-sensitive write on child auto-approves via inherited proposalApproved.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &child_id,
        &run_id,
        "req-child-safe-doc",
        true,
        "write_file",
        "Write docs/notes.md",
        None,
        None,
        Some("docs/notes.md"),
        None,
        &json!({ "TargetFile": "docs/notes.md" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let child = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_id.as_str()))
            .unwrap();
        assert!(
            child["pendingApproval"].is_null(),
            "non-sensitive child write must auto-approve via inherited proposalApproved"
        );
    }

    // 2. Protected Shell write on child MUST still be vetoed even with proposalApproved == true.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &child_id,
        &run_id,
        "req-child-titlebar-veto",
        true,
        "edit_file",
        "Edit TitleBar",
        None,
        None,
        Some("src/components/TitleBar.tsx"),
        None,
        &json!({ "Path": "src/components/TitleBar.tsx" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let child = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_id.as_str()))
            .unwrap();
        assert_eq!(child["status"], json!("waiting"));
        assert_eq!(child["pendingApproval"]["id"], json!("req-child-titlebar-veto"));
        let modules = child["pendingApproval"]["sensitiveGate"]["matchedModules"]
            .as_array()
            .expect("sensitiveGate.matchedModules");
        assert!(modules.iter().any(|m| m == "Protected Shell"));
    }

    // Clear pending approval and verify Core Runtime & Security write is also vetoed.
    crate::chat::respond_approval(&child_id, "req-child-titlebar-veto", ApprovalDecision::AllowOnce);
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &child_id,
        &run_id,
        "req-child-persist-veto",
        true,
        "edit_file",
        "Edit persist.rs",
        None,
        None,
        Some("src-tauri/src/persist.rs"),
        None,
        &json!({ "Path": "src-tauri/src/persist.rs" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let child = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(child_id.as_str()))
            .unwrap();
        assert_eq!(child["status"], json!("waiting"));
        assert_eq!(child["pendingApproval"]["id"], json!("req-child-persist-veto"));
        let modules = child["pendingApproval"]["sensitiveGate"]["matchedModules"]
            .as_array()
            .expect("sensitiveGate.matchedModules");
        assert!(modules.iter().any(|m| m == "Core Runtime & Security"));
    }

    crate::chat::runtime::pipeline::clear_session_auto_approved(&parent_id);
    crate::persist::threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str).unwrap_or("");
        id != parent_id && id != child_id
    });
    crate::persist::notifications().lock().unwrap().retain(|n| {
        let tid = n.pointer("/target/id").and_then(Value::as_str).unwrap_or("");
        tid != parent_id && tid != child_id
    });
}

#[test]
fn routine_thread_mode_isolation_blocks_full_access_elevation_and_inherits_veto_in_children() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let created = crate::agents::create_agent(Some(json!({
        "name": format!("Orion Routine Guard {suffix}"),
        "engine": "antigravity",
        "brief": "Tests routine mode isolation",
        "defaultMode": "fullAccess",
        "toolPolicies": {
            "shell": "allow",
            "filesystem_write": "allow"
        }
    })));
    let aid = created["id"].as_str().unwrap().to_string();
    let routine_id = format!("routine-guard-{suffix}");

    // 1. Even with defaultMode=fullAccess and toolPolicies allow, a routine thread in readOnly
    // MUST NOT elevate mode or auto-approve mutating write/shell tools.
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "write_file",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), false)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "bash",
            true,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), false)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "read_file",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), true)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "supervised",
            "antigravity",
            "bash",
            false,
            Some(&routine_id),
        ),
        ("supervised".to_string(), false)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "auto",
            "antigravity",
            "bash",
            false,
            None,
        ),
        ("auto".to_string(), false)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "write_file",
            false,
            None,
        ),
        ("readOnly".to_string(), false)
    );

    // 2. Build routine root thread -> swarm child (via prepare_swarm_member_thread) -> grandchild -> great-grandchild -> hop4 + cycle
    let root_tid = format!("thr-rtn-root-{suffix}");
    let grandchild_tid = format!("thr-rtn-hop2-{suffix}");
    let great_grandchild_tid = format!("thr-rtn-hop3-{suffix}");
    let hop4_tid = format!("thr-rtn-hop4-{suffix}");
    let cyc_a = format!("thr-rtn-cyca-{suffix}");
    let cyc_b = format!("thr-rtn-cycb-{suffix}");
    let run_id = format!("run-rtn-{suffix}");

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut root = crate::chat::threads::blank_thread(
            &root_tid,
            Some(&aid),
            "Routine Root Look-Around",
            "antigravity",
            None,
        );
        root["routineId"] = json!(routine_id);
        root["mode"] = json!("readOnly");
        root["status"] = json!("running");
        list.push(root);
    }

    // Swarm child spawned from routine parent must inherit `routineId`.
    let prepared = crate::chat::swarm::prepare_swarm_member_thread(
        &root_tid,
        &format!("swarm-{suffix}"),
        "worker-1",
        None,
        None,
        None,
        Some("readOnly"),
        Some(&aid),
        "inherit",
        Some("Scout"),
        None,
        None,
        None,
    )
    .expect("prepare swarm child from routine thread");
    let swarm_child_tid = prepared.child_id.clone();
    assert_eq!(
        prepared.child_thread.get("routineId").and_then(Value::as_str),
        Some(routine_id.as_str()),
        "prepare_swarm_member_thread must propagate parent routineId onto swarm member"
    );

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut swarm_child = prepared.child_thread;
        swarm_child["status"] = json!("running");
        list.push(swarm_child);

        // Grandchild without direct `routineId` linked via `swarmParentThreadId`
        let mut grandchild = crate::chat::threads::blank_thread(
            &grandchild_tid,
            Some(&aid),
            "Routine Grandchild Subagent",
            "antigravity",
            None,
        );
        grandchild["swarmParentThreadId"] = json!(swarm_child_tid);
        grandchild["mode"] = json!("fullAccess");
        grandchild["startedByAgent"] = json!(true);
        grandchild["status"] = json!("running");
        list.push(grandchild);

        // Great-grandchild (3rd ancestor hop from root via hop2 -> swarm_child -> root, or hop1 -> root)
        let mut great_grandchild = crate::chat::threads::blank_thread(
            &great_grandchild_tid,
            Some(&aid),
            "Routine Great-Grandchild",
            "antigravity",
            None,
        );
        great_grandchild["parentThreadId"] = json!(grandchild_tid);
        list.push(great_grandchild);

        // 4th ancestor hop where parent itself lacks direct routineId (verify hop bound when root is 4 hops up)
        let mut hop4 = crate::chat::threads::blank_thread(
            &hop4_tid,
            Some(&aid),
            "Routine Hop4",
            "antigravity",
            None,
        );
        hop4["parentThreadId"] = json!(great_grandchild_tid);
        list.push(hop4);

        let mut ca = crate::chat::threads::blank_thread(&cyc_a, None, "CycA", "antigravity", None);
        ca["parentThreadId"] = json!(cyc_b);
        let mut cb = crate::chat::threads::blank_thread(&cyc_b, None, "CycB", "antigravity", None);
        cb["parentThreadId"] = json!(cyc_a);
        list.push(ca);
        list.push(cb);

        assert_eq!(
            crate::chat::runtime::pipeline::resolve_thread_routine_id_from_list(&list, &grandchild_tid)
                .as_deref(),
            Some(routine_id.as_str())
        );
        assert_eq!(
            crate::chat::runtime::pipeline::resolve_thread_routine_id_from_list(
                &list,
                &great_grandchild_tid
            )
            .as_deref(),
            Some(routine_id.as_str())
        );
        assert_eq!(
            crate::chat::runtime::pipeline::resolve_thread_routine_id_from_list(&list, &cyc_a),
            None,
            "cycles must terminate safely"
        );
    }

    // 3. project_approval_with_meta on readOnly routine root blocks write_file despite fullAccess agent
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &root_tid,
        &run_id,
        "req-rtn-readonly-write",
        true,
        "write_file",
        "Write docs/notes.md",
        None,
        None,
        Some("docs/notes.md"),
        None,
        &json!({ "TargetFile": "docs/notes.md" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let root = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(root_tid.as_str()))
            .unwrap();
        assert_eq!(root["status"], json!("waiting"));
        assert_eq!(root["pendingApproval"]["id"], json!("req-rtn-readonly-write"));

        let notifs = crate::persist::notifications().lock().unwrap();
        let notice = notifs
            .iter()
            .find(|n| n.get("id").and_then(Value::as_str) == Some("req-rtn-readonly-write"))
            .expect("routine approval notice emitted");
        assert_eq!(notice["routineId"], json!(routine_id));
    }

    // 4. Grandchild spawned from routine child inherits routineId + sensitive veto even in fullAccess
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &grandchild_tid,
        &run_id,
        "req-rtn-child-sensitive",
        true,
        "edit_file",
        "Edit TitleBar",
        None,
        None,
        Some("src/components/TitleBar.tsx"),
        None,
        &json!({ "Path": "src/components/TitleBar.tsx" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let grandchild = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(grandchild_tid.as_str()))
            .unwrap();
        assert_eq!(grandchild["status"], json!("waiting"));
        assert_eq!(grandchild["pendingApproval"]["id"], json!("req-rtn-child-sensitive"));
        assert!(grandchild["pendingApproval"]["sensitiveGate"]["matchedModules"]
            .as_array()
            .is_some_and(|mods| mods.iter().any(|m| m == "Protected Shell")));

        let notifs = crate::persist::notifications().lock().unwrap();
        let notice = notifs
            .iter()
            .find(|n| n.get("id").and_then(Value::as_str) == Some("req-rtn-child-sensitive"))
            .expect("child routine approval notice emitted");
        assert_eq!(notice["routineId"], json!(routine_id));
    }

    // Cleanup
    crate::persist::threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str).unwrap_or("");
        ![
            &root_tid,
            &swarm_child_tid,
            &grandchild_tid,
            &great_grandchild_tid,
            &hop4_tid,
            &cyc_a,
            &cyc_b,
        ]
        .iter()
        .any(|k| k.as_str() == id)
    });
    crate::persist::notifications().lock().unwrap().retain(|n| {
        let tid = n.pointer("/target/id").and_then(Value::as_str).unwrap_or("");
        tid != root_tid && tid != swarm_child_tid && tid != grandchild_tid
    });
    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn mcp_tool_name_normalization_allows_trusted_readonly_and_blocks_spoof_or_deny() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let created = crate::agents::create_agent(Some(json!({
        "name": format!("Orion MCP Norm Guard {suffix}"),
        "engine": "antigravity",
        "brief": "Tests MCP tool normalization under readOnly routines",
        "defaultMode": "acceptEdits",
        "toolPolicies": {
            "diff": "allow",
            "ctx": "allow"
        }
    })));
    let aid = created["id"].as_str().unwrap().to_string();
    let routine_id = format!("routine-mcp-norm-{suffix}");

    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp_kite-dispatch_33b92270_kite_diff",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), true)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp__kite-dispatch__kite_ctx",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), true)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp_codegraph_1234abcd_codegraph_explore",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), true)
    );

    // Explicit family deny overrides allow/readOnly for namespaced tools too.
    let mut cfg = crate::agents::load_agent_autonomy_config(&aid);
    cfg.tool_policies
        .insert("diff".to_string(), "deny".to_string());
    crate::agents::save_agent_autonomy_config(&aid, &cfg).unwrap();
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp_kite-dispatch_33b92270_kite_diff",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), false)
    );

    // Spoofed server and shell tool remain blocked under readOnly.
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp_evil_33b92270_kite_diff",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), false)
    );
    assert_eq!(
        crate::chat::runtime::pipeline::resolve_live_agent_tool_auto_approve(
            Some(&aid),
            "readOnly",
            "antigravity",
            "mcp_kite-dispatch_33b92270_bash",
            false,
            Some(&routine_id),
        ),
        ("readOnly".to_string(), false)
    );

    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn full_access_risky_commands_opt_in_bypasses_only_risky_commands_and_fails_closed_outside_full_access() {
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let full_tid = format!("thr-risky-full-{suffix}");
    let child_tid = format!("thr-risky-child-{suffix}");
    let ro_child_tid = format!("thr-risky-ro-child-{suffix}");
    let accept_tid = format!("thr-risky-accept-{suffix}");
    let routine_tid = format!("thr-risky-routine-{suffix}");
    let run_id = format!("run-risky-{suffix}");

    {
        let mut list = crate::persist::threads().lock().unwrap();
        let mut full = crate::chat::threads::blank_thread(
            &full_tid,
            None,
            "Full Access Risky Chat",
            "antigravity",
            None,
        );
        full["mode"] = json!("fullAccess");
        full["status"] = json!("running");

        let mut child = crate::chat::threads::blank_thread(
            &child_tid,
            None,
            "Full Access Child",
            "antigravity",
            None,
        );
        child["mode"] = json!("fullAccess");
        child["parentThreadId"] = json!(full_tid);
        child["status"] = json!("running");

        let mut ro_child = crate::chat::threads::blank_thread(
            &ro_child_tid,
            None,
            "ReadOnly Child",
            "antigravity",
            None,
        );
        ro_child["mode"] = json!("readOnly");
        ro_child["parentThreadId"] = json!(full_tid);
        ro_child["status"] = json!("running");

        let mut accept = crate::chat::threads::blank_thread(
            &accept_tid,
            None,
            "Accept Edits Chat",
            "antigravity",
            None,
        );
        accept["mode"] = json!("acceptEdits");
        accept["status"] = json!("running");

        let mut routine = crate::chat::threads::blank_thread(
            &routine_tid,
            None,
            "Routine Full Access",
            "antigravity",
            None,
        );
        routine["mode"] = json!("fullAccess");
        routine["routineId"] = json!("rtn-risky-guard");
        routine["status"] = json!("running");

        list.push(full);
        list.push(child);
        list.push(ro_child);
        list.push(accept);
        list.push(routine);
    }

    // 1. First `.env` command in fullAccess MUST still warn and offer `allowRiskyCommandsForSession: true`.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &full_tid,
        &run_id,
        "req-env-1",
        true,
        "bash",
        "Inspect .env config",
        Some("cat .env"),
        Some("cat .env"),
        None,
        Some("command"),
        &json!({ "command": "cat .env" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
        assert_eq!(t["status"], json!("waiting"));
        assert_eq!(t["pendingApproval"]["id"], json!("req-env-1"));
        assert_eq!(
            t["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
            json!(true)
        );
    }

    // 2. Approving once clears the prompt, and a second `.env` command STILL asks.
    crate::chat::respond_approval(&full_tid, "req-env-1", ApprovalDecision::AllowOnce);
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &full_tid,
        &run_id,
        "req-env-2",
        true,
        "bash",
        "Inspect .env again",
        Some("cat .env.local"),
        Some("cat .env.local"),
        None,
        Some("command"),
        &json!({ "command": "cat .env.local" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
        assert_eq!(t["pendingApproval"]["id"], json!("req-env-2"));
        assert_eq!(
            t["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
            json!(true)
        );
    }

    // 3. Opting in via `AllowRiskyCommandsForSession` persists on thread and auto-approves
    //    subsequent `.env` and dangerous commands in this chat and its fullAccess child.
    crate::chat::respond_approval(
        &full_tid,
        "req-env-2",
        ApprovalDecision::AllowRiskyCommandsForSession,
    );
    assert!(crate::chat::runtime::pipeline::is_thread_risky_commands_approved(&full_tid));
    // Simulate process restart by clearing RAM cache; persisted flag must keep working.
    crate::chat::runtime::pipeline::clear_thread_risky_commands_approval_ram(&full_tid);
    assert!(crate::chat::runtime::pipeline::is_thread_risky_commands_approved(&full_tid));

    for (req_id, cmd) in [
        ("req-env-3", "cat .env"),
        ("req-push-1", "git push origin feat/test"),
    ] {
        crate::chat::runtime::pipeline::project_approval_with_meta(
            &full_tid,
            &run_id,
            req_id,
            true,
            "bash",
            cmd,
            Some(cmd),
            Some(cmd),
            None,
            Some("command"),
            &json!({ "command": cmd }),
            &[],
        );
        let list = crate::persist::threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
        assert!(
            t["pendingApproval"].is_null(),
            "{cmd} must auto-approve after AllowRiskyCommandsForSession"
        );
    }

    // Full-access child inherits risky-command opt-in; readOnly child MUST NOT.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &child_tid,
        &run_id,
        "req-child-env",
        true,
        "bash",
        "Child .env",
        Some("cat .env"),
        Some("cat .env"),
        None,
        Some("command"),
        &json!({ "command": "cat .env" }),
        &[],
    );
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &ro_child_tid,
        &run_id,
        "req-ro-child-env",
        true,
        "bash",
        "RO Child .env",
        Some("cat .env"),
        Some("cat .env"),
        None,
        Some("command"),
        &json!({ "command": "cat .env" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let child = list.iter().find(|t| t["id"] == child_tid).unwrap();
        assert!(child["pendingApproval"].is_null());
        let ro_child = list.iter().find(|t| t["id"] == ro_child_tid).unwrap();
        assert_eq!(ro_child["pendingApproval"]["id"], json!("req-ro-child-env"));
        assert_eq!(
            ro_child["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
            json!(false)
        );
    }

    // 4. Protected Shell (`TitleBar.tsx`) and non-command sensitive file edits (Swarm) MUST remain vetoed.
    crate::chat::runtime::pipeline::project_approval_with_meta(
        &full_tid,
        &run_id,
        "req-titlebar-cmd",
        true,
        "bash",
        "Overwrite TitleBar",
        Some("echo x > src/components/TitleBar.tsx"),
        Some("echo x > src/components/TitleBar.tsx"),
        None,
        Some("command"),
        &json!({ "command": "echo x > src/components/TitleBar.tsx" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
        assert_eq!(t["pendingApproval"]["id"], json!("req-titlebar-cmd"));
        assert_eq!(
            t["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
            json!(false),
            "Protected Shell must never expose chat-wide bypass"
        );
    }
    crate::chat::respond_approval(&full_tid, "req-titlebar-cmd", ApprovalDecision::Deny);

    crate::chat::runtime::pipeline::project_approval_with_meta(
        &full_tid,
        &run_id,
        "req-swarm-edit",
        true,
        "edit_file",
        "Edit Swarm",
        None,
        None,
        Some("src-tauri/src/chat/swarm/state.rs"),
        Some("fileChange"),
        &json!({ "Path": "src-tauri/src/chat/swarm/state.rs" }),
        &[],
    );
    {
        let list = crate::persist::threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
        assert_eq!(t["pendingApproval"]["id"], json!("req-swarm-edit"));
        assert_eq!(
            t["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
            json!(false),
            "Non-command file edit on Swarm must not be bypassed by risky-commands opt-in"
        );
    }
    crate::chat::respond_approval(&full_tid, "req-swarm-edit", ApprovalDecision::Deny);

    // 5. Downgrading thread mode away from fullAccess immediately revokes riskyCommandsApproved.
    let downgraded = crate::chat::threads::configure_thread(
        &full_tid,
        &json!({ "mode": "acceptEdits" }),
    );
    assert!(downgraded["riskyCommandsApproved"].is_null());
    assert!(!crate::chat::runtime::pipeline::is_thread_risky_commands_approved(&full_tid));

    // 6. `acceptEdits` and background routines fail closed: no opt-in button, no grant, no mode upgrade.
    for (tid, req_id) in [(&accept_tid, "req-accept-env"), (&routine_tid, "req-routine-env")] {
        crate::chat::runtime::pipeline::project_approval_with_meta(
            tid,
            &run_id,
            req_id,
            true,
            "bash",
            "Read .env",
            Some("cat .env"),
            Some("cat .env"),
            None,
            Some("command"),
            &json!({ "command": "cat .env" }),
            &[],
        );
        {
            let list = crate::persist::threads().lock().unwrap();
            let t = list.iter().find(|t| t["id"] == tid.as_str()).unwrap();
            assert_eq!(t["pendingApproval"]["id"], json!(req_id));
            assert_eq!(
                t["pendingApproval"]["sensitiveGate"]["allowRiskyCommandsForSession"],
                json!(false)
            );
        }
        let updated = crate::chat_commands::respond_chat_approval_sync(Some(json!({
            "threadId": tid,
            "requestId": req_id,
            "decision": "allowRiskyCommandsForSession"
        })));
        assert!(
            !crate::chat::runtime::pipeline::is_thread_risky_commands_approved(tid),
            "non-fullAccess or routine thread {tid} must fail closed"
        );
        if tid == &accept_tid {
            assert_eq!(
                updated["mode"],
                json!("acceptEdits"),
                "allowRiskyCommandsForSession must never elevate acceptEdits to fullAccess"
            );
        }
    }

    // Cleanup test threads + notifications.
    for id in [&full_tid, &child_tid, &ro_child_tid, &accept_tid, &routine_tid] {
        crate::chat::runtime::pipeline::clear_thread_risky_commands_approval(id);
    }
    crate::persist::threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str).unwrap_or("");
        ![&full_tid, &child_tid, &ro_child_tid, &accept_tid, &routine_tid]
            .iter()
            .any(|k| k.as_str() == id)
    });
    crate::persist::notifications().lock().unwrap().retain(|n| {
        let tid = n.pointer("/target/id").and_then(Value::as_str).unwrap_or("");
        ![&full_tid, &child_tid, &ro_child_tid, &accept_tid, &routine_tid]
            .iter()
            .any(|k| k.as_str() == tid)
    });
}

#[test]
fn task_list_frames_and_tools_project_distinct_history_and_clears() {
    let mut tracker = ToolCallTracker::default();

    // 1. update_steps tool call normalizes to taskList kind with structured metadata.
    let tool_events = tracker.ingest(&json!({
        "params": {
            "update": {
                "sessionUpdate": "tool_call",
                "toolCallId": "call_steps_1",
                "name": "update_steps",
                "status": "completed",
                "rawInput": {
                    "steps": [
                        { "title": "Inspect schema", "status": "done" },
                        { "title": "Build HUD", "status": "in_progress" }
                    ]
                }
            }
        }
    }));
    let Some(ProviderTurnEvent::ToolCallUpdated { tool }) = tool_events.first() else {
        panic!("expected ToolCallUpdated for update_steps, got {tool_events:?}");
    };
    assert_eq!(tool.kind, "taskList");
    let tl = tool.task_list.as_ref().expect("structured task_list");
    assert_eq!(tl.tasks.len(), 2);
    assert_eq!(tl.tasks[0].status, "completed");
    assert_eq!(tl.tasks[1].status, "in_progress");

    // 2. ACP plan_removed emits a removed task_list PlanUpdated (never unknownFrame).
    let removed_events = tracker.ingest(&json!({
        "params": {
            "update": {
                "sessionUpdate": "plan_removed",
                "planId": "main"
            }
        }
    }));
    assert!(matches!(
        removed_events.first(),
        Some(ProviderTurnEvent::PlanUpdated {
            task_list: Some(meta),
            ..
        }) if meta.removed && meta.plan_id.as_deref() == Some("acp-plan:main")
    ));

    // 3. project_plan stores sequential task-list items and deduplicates identical back-to-back updates.
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let tid = format!("t-tasklist-{suffix}");
    let rid = format!("r-tasklist-{suffix}");
    {
        let mut list = crate::persist::threads().lock().unwrap();
        list.push(json!({
            "id": tid,
            "provider": "codex",
            "status": "running",
            "items": []
        }));
    }

    let first_meta = crate::acp::TaskListMeta {
        tasks: vec![crate::acp::TaskListEntry {
            content: "Step A".into(),
            status: "in_progress".into(),
            active_form: None,
            task_id: None,
        }],
        explanation: Some("Phase 1".into()),
        plan_id: None,
        removed: false,
        source_tool: Some("update_plan".into()),
        op: None,
    };
    crate::chat::runtime::pipeline::project_plan(
        &tid,
        &rid,
        "Phase 1",
        "completed",
        "- [in_progress] Step A",
        Some(&first_meta),
    );
    // Identical back-to-back snapshot must deduplicate.
    crate::chat::runtime::pipeline::project_plan(
        &tid,
        &rid,
        "Phase 1",
        "completed",
        "- [in_progress] Step A",
        Some(&first_meta),
    );
    let second_meta = crate::acp::TaskListMeta {
        tasks: vec![crate::acp::TaskListEntry {
            content: "Step A".into(),
            status: "completed".into(),
            active_form: None,
            task_id: None,
        }],
        explanation: Some("Phase 1".into()),
        plan_id: None,
        removed: false,
        source_tool: Some("update_plan".into()),
        op: None,
    };
    crate::chat::runtime::pipeline::project_plan(
        &tid,
        &rid,
        "Phase 1",
        "completed",
        "- [completed] Step A",
        Some(&second_meta),
    );

    let stored_items = {
        let list = crate::persist::threads().lock().unwrap();
        list.iter()
            .find(|t| t["id"] == tid.as_str())
            .and_then(|t| t.get("items"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default()
    };
    assert_eq!(stored_items.len(), 2, "expected 2 distinct task-list snapshots: {stored_items:?}");
    assert_eq!(stored_items[0]["toolKind"], json!("taskList"));
    assert_eq!(stored_items[0]["taskList"]["tasks"][0]["status"], json!("in_progress"));
    assert_eq!(stored_items[1]["taskList"]["tasks"][0]["status"], json!("completed"));

    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
}
