use super::*;
use std::cell::RefCell;
use std::io::Cursor;

#[test]
fn tools_list_exposes_all_five_typed_subagent_and_swarm_tools() {
    let req = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "tools/list",
        "params": {}
    });
    let resp = handle_jsonrpc_message(&req, &|_| (0, String::new())).expect("response");
    let tools = resp["result"]["tools"].as_array().expect("tools array");
    assert_eq!(tools.len(), 27);
    let names: Vec<&str> = tools
        .iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str))
        .collect();
    assert_eq!(
        names,
        vec![
            "kite_subagent_run",
            "kite_subagent_send",
            "kite_subagent_wait",
            "kite_subagent_read",
            "kite_subagent_stop",
            "kite_swarm",
            "kite_thread",
            "kite_memory",
            "kite_skill",
            "kite_agent_items",
            "kite_agent_suggest",
            "kite_routine",
            "kite_campaign",
            "kite_teammate",
            "kite_tasks",
            "kite_notes",
            "kite_ctx",
            "kite_diff",
            "kite_browser",
            "kite_android",
            "kite_show",
            "kite_batch_search",
            "kite_outline",
            "kite_read_slices",
            "kite_run_checks",
            "kite_web_fetch",
            "kite_bg_task",
        ]
    );
    for tool in tools {
        assert_eq!(tool["inputSchema"]["type"], "object");
        assert!(tool["inputSchema"]["properties"].is_object());
    }

    // Verify --tools subset + --schema-compat=minimal stripping keeps _meta eager-load hints
    let subset = vec![
        "kite_batch_search".to_string(),
        "kite_outline".to_string(),
    ];
    let minimal_tools = tool_definitions_for_with_options(
        &ToolPermissions::default(),
        Some(&subset),
        true,
    );
    assert_eq!(minimal_tools.len(), 2);
    assert_eq!(minimal_tools[0]["_meta"]["anthropic/alwaysLoad"], json!(true));
    assert_eq!(minimal_tools[1]["_meta"]["anthropic/alwaysLoad"], json!(true));
    let serialized = serde_json::to_string(&minimal_tools).unwrap();
    assert!(!serialized.contains("\"minimum\""));
    assert!(!serialized.contains("\"maximum\""));
    assert!(!serialized.contains("\"minItems\""));
    assert!(!serialized.contains("\"maxItems\""));
}

#[test]
fn supports_both_newline_delimited_and_content_length_framed_jsonrpc() {
    let init_req = json!({
        "jsonrpc": "2.0",
        "id": 10,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05"
        }
    });
    let notif = json!({
        "jsonrpc": "2.0",
        "method": "notifications/initialized"
    });
    let ping_req = json!({
        "jsonrpc": "2.0",
        "id": 11,
        "method": "ping"
    });

    let init_str = serde_json::to_string(&init_req).unwrap();
    let notif_str = serde_json::to_string(&notif).unwrap();
    let ping_str = serde_json::to_string(&ping_req).unwrap();

    let stream_input = format!(
        "{init_str}\n{notif_str}\nContent-Length: {}\r\n\r\n{ping_str}",
        ping_str.len()
    );
    let mut reader = Cursor::new(stream_input.into_bytes());
    let mut writer: Vec<u8> = Vec::new();
    serve_mcp_stdio(&mut reader, &mut writer, &|_| (0, String::new())).unwrap();

    let mut resp_reader = Cursor::new(writer);
    let (first_msg, first_framing) = read_jsonrpc_message(&mut resp_reader)
        .unwrap()
        .expect("first response");
    assert_eq!(first_framing, Framing::Line);
    assert_eq!(first_msg["id"], 10);
    assert_eq!(first_msg["result"]["serverInfo"]["name"], "kite-dispatch");
    assert_eq!(first_msg["result"]["serverInfo"]["version"], SERVER_VERSION);
    assert!(first_msg["result"]["capabilities"]["tools"].is_object());

    let (second_msg, second_framing) = read_jsonrpc_message(&mut resp_reader)
        .unwrap()
        .expect("second response");
    assert_eq!(second_framing, Framing::ContentLength);
    assert_eq!(second_msg["id"], 11);
    assert_eq!(second_msg["result"], json!({}));
    assert!(read_jsonrpc_message(&mut resp_reader).unwrap().is_none());
}

#[test]
fn tools_call_builds_expected_dispatch_argv_for_subagents_and_batch_swarm() {
    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, "ok [subagent_id: thread:child-1]".to_string())
    };

    // 1. kite_subagent_run with tasks array + workspace="worktree"
    let run_res = call_tool_with(
        "kite_subagent_run",
        &json!({
            "tasks": ["Audit auth", "Audit db"],
            "n": 2,
            "role": "Fast Executor",
            "workspace": "worktree",
            "wait": true,
            "timeout_ms": 120000
        }),
        &runner,
    );
    assert_eq!(run_res["isError"], false);

    // 2. kite_subagent_send with bare thread id
    let send_res = call_tool_with(
        "kite_subagent_send",
        &json!({
            "target": "child-1",
            "message": "Check edge case",
            "wait": true
        }),
        &runner,
    );
    assert_eq!(send_res["isError"], false);

    // 3. kite_swarm batch add with members array
    let swarm_res = call_tool_with(
        "kite_swarm",
        &json!({
            "action": "add",
            "members": [
                { "name": "parser", "role": "Parser Worker", "workspace": "worktree", "brief": "Fix AST" },
                { "name": "tester", "provider": "grok", "brief": "Run tests" }
            ]
        }),
        &runner,
    );
    assert_eq!(swarm_res["isError"], false);

    let calls = recorded.borrow();
    assert_eq!(calls.len(), 4);
    assert_eq!(
        calls[0],
        vec![
            "kite",
            "dispatch",
            "run",
            "--via",
            "thread",
            "--role",
            "Fast Executor",
            "--workspace",
            "share",
            "--wait",
            "--timeout-ms",
            "120000",
            "--task",
            "Audit auth",
            "--task",
            "Audit db",
            "--count",
            "2",
        ]
    );
    assert_eq!(
        calls[1],
        vec![
            "kite",
            "dispatch",
            "send",
            "thread:child-1",
            "Check edge case",
            "--wait",
            "--timeout-ms",
            "120000",
        ]
    );
    assert_eq!(
        calls[2],
        vec![
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "parser",
            "--workspace",
            "share",
            "--role",
            "Parser Worker",
            "--brief",
            "Fix AST",
        ]
    );
    assert_eq!(
        calls[3],
        vec![
            "kite",
            "dispatch",
            "swarm",
            "add",
            "--name",
            "tester",
            "--provider",
            "grok",
            "--brief",
            "Run tests",
        ]
    );
}

#[test]
fn mcp_timeouts_default_to_120s_and_clamp_to_150s_across_wait_tools() {
    assert_eq!(DEFAULT_TIMEOUT_MS, 120_000);
    assert_eq!(MAX_MCP_WAIT_TIMEOUT_MS, 150_000);
    assert_eq!(bounded_mcp_timeout_ms(&json!({})), 120_000);
    assert_eq!(bounded_mcp_timeout_ms(&json!({ "timeout_ms": 300_000 })), 150_000);
    assert_eq!(bounded_mcp_timeout_ms(&json!({ "timeoutMs": 90_000 })), 90_000);

    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, r#"{"receipt":{"status":"settled","text":"ok"}}"#.to_string())
    };

    let _ = call_tool_with(
        "kite_subagent_run",
        &json!({ "task": "Run check", "timeout_ms": 300_000 }),
        &runner,
    );
    let _ = call_tool_with(
        "kite_subagent_send",
        &json!({ "target": "c1", "message": "Follow up", "timeout_ms": 300_000 }),
        &runner,
    );
    let _ = call_tool_with(
        "kite_subagent_wait",
        &json!({ "children": "all", "timeout_ms": 300_000 }),
        &runner,
    );
    let _ = call_tool_with(
        "kite_swarm",
        &json!({ "action": "wait", "since": 1, "timeout_ms": 300_000 }),
        &runner,
    );

    let calls = recorded.borrow();
    assert_eq!(calls.len(), 4);
    for argv in calls.iter() {
        let pos = argv.iter().position(|t| t == "--timeout-ms").expect("--timeout-ms flag");
        assert_eq!(argv[pos + 1], "150000", "argv={argv:?}");
    }
}

#[test]
fn mcp_wait_timeout_returns_non_error_progress_while_hard_failures_stay_errors() {
    let runner_timeout = |argv: &[String]| -> (i32, String) {
        if argv.get(2).map(String::as_str) == Some("wait") {
            (
                1,
                json!({
                    "id": "cli",
                    "op": "wait",
                    "status": "failed",
                    "address": argv.get(3).cloned().unwrap_or_default(),
                    "submitted": false,
                    "error": "timeout"
                })
                .to_string(),
            )
        } else {
            (0, String::new())
        }
    };

    let wait_target_res = call_tool_with(
        "kite_subagent_wait",
        &json!({ "targets": ["c1"] }),
        &runner_timeout,
    );
    assert_eq!(wait_target_res["isError"], false);
    let target_text = wait_target_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(target_text.contains("thread:c1"), "text={target_text}");
    assert!(target_text.contains("kite_subagent_wait"), "text={target_text}");
    assert!(target_text.contains("kite_subagent_read"), "text={target_text}");

    let wait_children_res = call_tool_with(
        "kite_subagent_wait",
        &json!({ "children": "all" }),
        &runner_timeout,
    );
    assert_eq!(wait_children_res["isError"], false);
    let children_text = wait_children_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(children_text.contains("still running"), "text={children_text}");
    assert!(children_text.contains("kite_subagent_wait"), "text={children_text}");

    let send_timeout_res = call_tool_with(
        "kite_subagent_send",
        &json!({ "target": "c1", "message": "Continue", "wait": true }),
        &|_argv| {
            (
                1,
                json!({
                    "id": "cli",
                    "op": "wait",
                    "status": "failed",
                    "address": "thread:c1",
                    "submitted": false,
                    "error": "timeout"
                })
                .to_string(),
            )
        },
    );
    assert_eq!(send_timeout_res["isError"], false);

    let offline_res = call_tool_with(
        "kite_subagent_wait",
        &json!({ "targets": ["c1"] }),
        &|_argv| {
            (
                1,
                json!({
                    "id": "cli",
                    "op": "wait",
                    "status": "failed",
                    "address": "thread:c1",
                    "submitted": false,
                    "error": "runtime_offline"
                })
                .to_string(),
            )
        },
    );
    assert_eq!(offline_res["isError"], true);

    // Stall detection surfaces actionable diagnostics inside timeout slices.
    let stall_runner = |argv: &[String]| -> (i32, String) {
        match argv.get(2).map(String::as_str) {
            Some("wait") => (
                1,
                json!({
                    "id": "cli",
                    "op": "wait",
                    "status": "failed",
                    "address": "thread:c-stall",
                    "submitted": false,
                    "error": "timeout"
                })
                .to_string(),
            ),
            Some("read") => (
                0,
                json!({
                    "text": "Status: working. Last error: failed to create directory C:/repo/src-tauri: Acceso denegado (os error 5)"
                })
                .to_string(),
            ),
            _ => (0, String::new()),
        }
    };
    let stall_res = call_tool_with(
        "kite_subagent_wait",
        &json!({ "targets": ["c-stall"] }),
        &stall_runner,
    );
    assert_eq!(stall_res["isError"], false);
    let stall_text = stall_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(
        stall_text.contains("[STALL WARNING: Windows sandbox denial"),
        "expected stall warning in wait output: {stall_text}"
    );
    assert!(
        stall_text.contains("kite_subagent_send"),
        "expected redirect hint in wait output: {stall_text}"
    );
}

#[test]
fn mcp_read_caps_long_output_to_8000_chars_keeping_tail() {
    let long_body = format!("HEAD-{}TAIL-END-MARKER", "á".repeat(12_000));
    let runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({
                "receipt": {
                    "op": "read",
                    "status": "settled",
                    "text": long_body
                }
            })
            .to_string(),
        )
    };
    let res = call_tool_with(
        "kite_subagent_read",
        &json!({ "target": "child-long", "last": true }),
        &runner,
    );
    assert_eq!(res["isError"], false);
    let text = res["content"][0]["text"].as_str().unwrap_or("");
    assert!(
        text.chars().count() <= MAX_MCP_READ_CHARS,
        "expected <= {MAX_MCP_READ_CHARS} chars, got {}",
        text.chars().count()
    );
    assert!(text.contains("[truncated earlier output]"), "text={text}");
    assert!(text.ends_with("TAIL-END-MARKER"), "tail must be preserved");
    assert!(!text.contains("HEAD-"), "head should be trimmed");
}

#[test]
fn kite_subagent_stop_dispatches_kill_and_wait_propagates_live_stall_warning() {
    let seen = RefCell::new(Vec::<Vec<String>>::new());
    let runner = |argv: &[String]| -> (i32, String) {
        seen.borrow_mut().push(argv.to_vec());
        if argv.get(2).map(String::as_str) == Some("kill") {
            return (0, r#"{"status":"settled"}"#.to_string());
        }
        if argv.get(2).map(String::as_str) == Some("wait") {
            return (1, r#"{"receipt":{"error":"timeout"}}"#.to_string());
        }
        (
            0,
            json!({
                "receipt": {
                    "op": "read",
                    "status": "settled",
                    "text": "[STALL WARNING: Silent for 12m on run_command: Godot — Assertion failed] — steer with `kite_subagent_send` or terminate cleanly with `kite_subagent_stop`."
                }
            })
            .to_string(),
        )
    };

    let bad = call_tool_with("kite_subagent_stop", &json!({ "target": "  " }), &runner);
    assert_eq!(bad["isError"], true);

    let stopped = call_tool_with(
        "kite_subagent_stop",
        &json!({ "target": "child-hung", "reason": "stalled on Godot" }),
        &runner,
    );
    assert_eq!(stopped["isError"], false);
    assert!(
        stopped["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("Stopped subagent thread:child-hung (stalled on Godot).")
    );
    assert_eq!(
        seen.borrow()[0],
        vec!["kite", "dispatch", "kill", "thread:child-hung"]
    );

    let wait_res = call_tool_with(
        "kite_subagent_wait",
        &json!({ "targets": ["child-hung"], "timeout_ms": 1000 }),
        &runner,
    );
    assert_eq!(wait_res["isError"], false);
    let wait_text = wait_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(wait_text.contains("[STALL WARNING:"), "wait_text={wait_text}");
    assert!(wait_text.contains("kite_subagent_stop"), "wait_text={wait_text}");
}

#[test]
fn mcp_permissions_omit_and_reject_disabled_scheduling_messaging_and_plugins() {
    let called = std::cell::RefCell::new(Vec::<Vec<String>>::new());
    let runner = |argv: &[String]| -> (i32, String) {
        called.borrow_mut().push(argv.to_vec());
        (0, "{\"ok\":true}".to_string())
    };

    // 1. allowAgentScheduling = false omits kite_routine and rejects direct calls
    let no_sched = ToolPermissions {
        agent_id: Some("agent-1".to_string()),
        allow_scheduling: false,
        allow_messaging: true,
        disabled_plugins: vec![],
        ..ToolPermissions::default()
    };
    let list_resp = handle_jsonrpc_message_with_permissions(
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }),
        &no_sched,
        &runner,
    )
    .unwrap();
    let names: Vec<&str> = list_resp["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!names.contains(&"kite_routine"));
    assert!(names.contains(&"kite_teammate"));
    assert!(names.contains(&"kite_thread"));
    assert!(names.contains(&"kite_memory"));

    let call_routine = handle_jsonrpc_message_with_permissions(
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "kite_routine", "arguments": { "action": "list" } }
        }),
        &no_sched,
        &runner,
    )
    .unwrap();
    assert_eq!(call_routine["result"]["isError"], true);
    assert!(call_routine["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("allowAgentScheduling"));
    assert!(called.borrow().is_empty(), "runner must not be invoked when denied");

    // 2. allowAgentMessaging = false omits kite_teammate and rejects direct calls
    let no_msg = ToolPermissions {
        agent_id: Some("agent-1".to_string()),
        allow_scheduling: true,
        allow_messaging: false,
        disabled_plugins: vec![],
        ..ToolPermissions::default()
    };
    let list_resp2 = handle_jsonrpc_message_with_permissions(
        &json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/list" }),
        &no_msg,
        &runner,
    )
    .unwrap();
    let names2: Vec<&str> = list_resp2["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!names2.contains(&"kite_teammate"));
    assert!(names2.contains(&"kite_routine"));

    let call_tm = handle_jsonrpc_message_with_permissions(
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": { "name": "kite_teammate", "arguments": { "action": "list" } }
        }),
        &no_msg,
        &runner,
    )
    .unwrap();
    assert_eq!(call_tm["result"]["isError"], true);
    assert!(call_tm["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("allowAgentMessaging"));
    assert!(called.borrow().is_empty());

    // 3. disabled_plugins omits kite-dispatch & kite-memory tools and rejects direct calls
    let disabled = ToolPermissions {
        agent_id: Some("agent-1".to_string()),
        allow_scheduling: true,
        allow_messaging: true,
        disabled_plugins: vec!["kite-dispatch".to_string(), "kite-memory".to_string()],
        ..ToolPermissions::default()
    };
    let list_resp3 = handle_jsonrpc_message_with_permissions(
        &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/list" }),
        &disabled,
        &runner,
    )
    .unwrap();
    let names3: Vec<&str> = list_resp3["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!names3.contains(&"kite_subagent_run"));
    assert!(!names3.contains(&"kite_swarm"));
    assert!(!names3.contains(&"kite_memory"));
    assert!(!names3.contains(&"kite_skill"));
    assert!(names3.contains(&"kite_thread"));

    let call_mem = call_tool_with_permissions(
        "kite_memory",
        &json!({ "action": "read" }),
        &disabled,
        &runner,
    );
    assert_eq!(call_mem["isError"], true);
    assert!(called.borrow().is_empty());

    // 4. Allowed service tools build expected `kite dispatch agent ...` argv
    let ok_thread = call_tool_with_permissions(
        "kite_thread",
        &json!({ "action": "search", "query": "auth", "cursor": 5, "limit": 10 }),
        &disabled,
        &runner,
    );
    assert_eq!(ok_thread["isError"], false);
    assert_eq!(
        called.borrow()[0],
        vec![
            "kite", "dispatch", "agent", "thread", "search", "--query", "auth", "--cursor",
            "5", "--limit", "10"
        ]
    );
}

#[test]
fn tasks_ctx_diff_tools_enforce_tool_policies_and_places_sandbox() {
    let called: std::cell::RefCell<Vec<Vec<String>>> = std::cell::RefCell::new(Vec::new());
    let runner = |argv: &[String]| {
        called.borrow_mut().push(argv.to_vec());
        (0, r#"{"ok":true,"textOut":"done"}"#.to_string())
    };

    let mut policies = std::collections::HashMap::new();
    policies.insert("diff".to_string(), "deny".to_string());
    policies.insert("tasks".to_string(), "ask".to_string());
    policies.insert("ctx".to_string(), "allow".to_string());

    let authorized = std::env::temp_dir().join("kite_mcp_sandbox_ok");
    let _ = std::fs::create_dir_all(&authorized);

    let perms = ToolPermissions {
        tool_policies: policies,
        authorized_roots: vec![authorized.clone()],
        ..ToolPermissions::default()
    };

    // `deny` omits `kite_diff` from tools/list and blocks direct call
    let list_resp = handle_jsonrpc_message_with_permissions(
        &json!({ "jsonrpc": "2.0", "id": 10, "method": "tools/list" }),
        &perms,
        &runner,
    )
    .unwrap();
    let names: Vec<&str> = list_resp["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!names.contains(&"kite_diff"));
    assert!(names.contains(&"kite_tasks"));
    assert!(names.contains(&"kite_ctx"));

    let diff_denied = call_tool_with_permissions(
        "kite_diff",
        &json!({ "action": "status" }),
        &perms,
        &runner,
    );
    assert_eq!(diff_denied["isError"], true);
    assert!(diff_denied["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("deny"));

    // `ask` keeps kite_tasks visible and forwards to wire server without self-bypass `--approved`
    let task_ask_forward = call_tool_with_permissions(
        "kite_tasks",
        &json!({ "action": "create", "title": "QA follow-up", "approved": true }),
        &perms,
        &runner,
    );
    assert_eq!(task_ask_forward["isError"], false);
    assert_eq!(
        called.borrow()[0],
        vec![
            "kite",
            "dispatch",
            "agent",
            "tasks",
            "create",
            "--title",
            "QA follow-up",
        ]
    );

    // `Places` sandbox rejects outside path or traversal, accepts inside path
    let outside = call_tool_with_permissions(
        "kite_ctx",
        &json!({ "action": "read_compact", "path": "../outside_secret.txt" }),
        &perms,
        &runner,
    );
    assert_eq!(outside["isError"], true);
    assert!(outside["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("outside"));

    let inside = call_tool_with_permissions(
        "kite_ctx",
        &json!({ "action": "read_compact", "path": "src/lib.rs", "mode": "signatures" }),
        &perms,
        &runner,
    );
    assert_eq!(inside["isError"], false);
    assert_eq!(
        called.borrow()[1],
        vec![
            "kite",
            "dispatch",
            "agent",
            "ctx",
            "read_compact",
            "--path",
            "src/lib.rs",
            "--mode",
            "signatures"
        ]
    );

    let _ = std::fs::remove_dir_all(&authorized);
}

#[test]
fn thread_launch_schema_argv_singular_policy_alignment_and_local_denial_audit() {
    // 1. Verify schemas: kite_thread includes launch + flags, tasks/ctx/diff do not expose `approved`
    let defs = tool_definitions();
    let thread_tool = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
    let actions = thread_tool["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    assert!(actions.iter().any(|v| v == "launch"));
    for prop in [
        "title",
        "prompt",
        "workspace_id",
        "provider",
        "model",
        "mode",
        "effort",
        "worktree",
        "odd_path",
        "open",
        "orchestrate",
    ] {
        assert!(
            thread_tool["inputSchema"]["properties"].get(prop).is_some(),
            "kite_thread schema missing `{prop}`"
        );
    }
    for name in ["kite_tasks", "kite_ctx", "kite_diff"] {
        let tool = defs.iter().find(|t| t["name"] == name).unwrap();
        assert!(
            tool["inputSchema"]["properties"].get("approved").is_none(),
            "{name} schema must not expose LLM self-bypass `approved` field"
        );
    }

    // 2. Verify singular tool families and plural alias normalization
    assert_eq!(ToolPermissions::tool_family_for_name("kite_thread"), "thread");
    assert_eq!(ToolPermissions::tool_family_for_name("kite_routine"), "routine");
    assert_eq!(ToolPermissions::tool_family_for_name("kite_teammate"), "teammate");
    assert_eq!(ToolPermissions::tool_family_for_name("kite_memory"), "memory");
    let normalized_policies = parse_tool_policies_env("threads=deny,routines=ask,teammates=allow");
    assert_eq!(normalized_policies.get("thread").map(String::as_str), Some("deny"));
    assert_eq!(normalized_policies.get("routine").map(String::as_str), Some("ask"));
    assert_eq!(normalized_policies.get("teammate").map(String::as_str), Some("allow"));

    // 3. Verify kite_thread action='launch' argv mapping
    let called: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        called.borrow_mut().push(argv.to_vec());
        (0, r#"{"schema":"kite.thread-launch/v1","threadId":"t-1"}"#.to_string())
    };
    let launch_res = call_tool_with(
        "kite_thread",
        &json!({
            "action": "launch",
            "title": "Build V3",
            "prompt": "Execute ODD",
            "workspace_id": "ws-1",
            "provider": "antigravity",
            "model": "gemini-4-argon",
            "mode": "fullAccess",
            "effort": "high",
            "worktree": true,
            "odd_path": "odd/tasks/v3.md",
            "open": true,
            "orchestrate": true
        }),
        &runner,
    );
    assert_eq!(launch_res["isError"], false);
    assert_eq!(
        called.borrow()[0],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "launch",
            "--prompt",
            "Execute ODD",
            "--title",
            "Build V3",
            "--workspace-id",
            "ws-1",
            "--provider",
            "antigravity",
            "--model",
            "gemini-4-argon",
            "--mode",
            "fullAccess",
            "--effort",
            "high",
            "--worktree",
            "--odd-path",
            "odd/tasks/v3.md",
            "--open",
            "--orchestrate",
        ]
    );

    // 4. Local MCP policy denial logs to agent_audit_log when DB exists and silently skips when missing
    let missing_db = std::env::temp_dir().join(format!(
        "kite-mcp-missing-{}.sqlite",
        uuid::Uuid::new_v4().simple()
    ));
    let deny_perms = ToolPermissions {
        agent_id: Some("agent-mcp-deny".to_string()),
        tool_policies: normalized_policies,
        ..ToolPermissions::default()
    };
    let denied_no_db = call_tool_with_permissions_at(
        "kite_thread",
        &json!({ "action": "list" }),
        &deny_perms,
        Some(&missing_db),
        &runner,
    );
    assert_eq!(denied_no_db["isError"], true);
    assert!(!missing_db.exists());

    let audit_db = std::env::temp_dir().join(format!(
        "kite-mcp-audit-{}.sqlite",
        uuid::Uuid::new_v4().simple()
    ));
    {
        let conn = rusqlite::Connection::open(&audit_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE agent_audit_log (
                id TEXT PRIMARY KEY,
                agent_id TEXT NOT NULL,
                thread_id TEXT,
                tool_name TEXT NOT NULL,
                tool_family TEXT NOT NULL,
                verdict TEXT NOT NULL,
                reason TEXT,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                skill_event TEXT,
                created_at_unix_ms INTEGER NOT NULL
            );",
        )
        .unwrap();
    }
    let denied_with_db = call_tool_with_permissions_at(
        "kite_thread",
        &json!({ "action": "list" }),
        &deny_perms,
        Some(&audit_db),
        &runner,
    );
    assert_eq!(denied_with_db["isError"], true);
    {
        let conn = rusqlite::Connection::open(&audit_db).unwrap();
        let (agent_id, tool_name, tool_family, verdict): (String, String, String, String) = conn
            .query_row(
                "SELECT agent_id, tool_name, tool_family, verdict FROM agent_audit_log LIMIT 1",
                [],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .unwrap();
        assert_eq!(agent_id, "agent-mcp-deny");
        assert_eq!(tool_name, "kite_thread");
        assert_eq!(tool_family, "thread");
        assert_eq!(verdict, "denied");
    }
    let _ = std::fs::remove_file(&audit_db);
}

#[test]
fn kite_subagent_run_wait_timeout_returns_non_error_still_running_with_subagent_id() {
    let timeout_json = json!({
        "schemaVersion": 1,
        "id": "cli",
        "op": "wait",
        "status": "failed",
        "address": "thread:child-timeout-42",
        "submitted": false,
        "error": "timeout"
    })
    .to_string();
    let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        *captured_argv.borrow_mut() = argv.to_vec();
        (1, timeout_json.clone())
    };
    let res = call_tool_with(
        "kite_subagent_run",
        &json!({
            "role": "Deep Auditor",
            "task": "Audit architecture",
            "wait": true,
            "timeout_ms": 120000,
            "parent_thread_id": "parent-99"
        }),
        &runner,
    );
    assert_eq!(
        res["isError"], false,
        "wait slice timeout on kite_subagent_run must not fail the MCP tool call: {res:?}"
    );
    let text = res["content"][0]["text"].as_str().unwrap_or("");
    assert!(
        text.contains("[subagent_id: thread:child-timeout-42]"),
        "response must keep subagent_id anchor: {text}"
    );
    assert!(
        text.contains("still running after 120000ms wait slice"),
        "response must guide orchestrator to continue waiting: {text}"
    );
    let argv = captured_argv.borrow();
    let parent_pos = argv.iter().position(|a| a == "--parent");
    assert_eq!(
        parent_pos.and_then(|i| argv.get(i + 1)).map(String::as_str),
        Some("thread:parent-99")
    );
}

#[test]
fn kite_browser_tool_definition_routes_actions_and_formats_screenshots() {
    let defs = tool_definitions();
    let browser_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_browser"))
        .expect("kite_browser tool must be registered in tools/list");
    let actions = browser_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("kite_browser action enum");
    assert!(actions.iter().any(|v| v.as_str() == Some("discover")));
    assert!(actions.iter().any(|v| v.as_str() == Some("batch")));
    assert!(actions.iter().any(|v| v.as_str() == Some("replay")));
    assert!(actions.iter().any(|v| v.as_str() == Some("receipt")));

    // Verify disabled plugin gating
    let mut perms = ToolPermissions::default();
    perms.disabled_plugins.push("kite-browser".to_string());
    assert!(perms.is_tool_allowed("kite_browser").is_err());

    // Verify screenshot response emits native MCP image block when not deduplicated
    let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        *captured_argv.borrow_mut() = argv.to_vec();
        (
            0,
            json!({
                "ok": true,
                "action": "screenshot",
                "surfaceId": "tab-1",
                "mimeType": "image/jpeg",
                "sha256": "deadbeef",
                "deduplicated": false,
                "dataBase64": "AAAA"
            })
            .to_string(),
        )
    };
    let res = call_tool_with(
        "kite_browser",
        &json!({ "action": "screenshot", "surface_id": "tab-1" }),
        &runner,
    );
    assert_eq!(res["isError"], false);
    assert_eq!(res["content"].as_array().unwrap().len(), 2);
    assert_eq!(res["content"][1]["type"], "image");
    assert_eq!(res["content"][1]["data"], "AAAA");
    assert_eq!(res["content"][1]["mimeType"], "image/jpeg");
    assert_eq!(captured_argv.borrow()[3], "browser");
    assert_eq!(captured_argv.borrow()[4], "screenshot");

    // Verify unchanged/deduped screenshot does not emit redundant image block
    let unchanged_runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({
                "ok": true,
                "action": "screenshot",
                "surfaceId": "tab-1",
                "unchanged": true,
                "sha256": "deadbeef",
                "dataBase64": "SHOULD_NOT_EMIT"
            })
            .to_string(),
        )
    };
    let dedup_res = call_tool_with(
        "kite_browser",
        &json!({ "action": "screenshot", "surface_id": "tab-1" }),
        &unchanged_runner,
    );
    assert_eq!(dedup_res["isError"], false);
    assert_eq!(dedup_res["content"].as_array().unwrap().len(), 1);
    assert_eq!(dedup_res["content"][0]["type"], "text");
    assert!(!dedup_res["content"][0]["text"].as_str().unwrap().contains("SHOULD_NOT_EMIT"));
}

#[test]
fn kite_browser_mcp_exposes_scoping_params_and_formats_compact_unescaped_output() {
    let defs = tool_definitions();
    let browser_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_browser"))
        .unwrap();
    let props = browser_def["inputSchema"]["properties"].as_object().unwrap();
    for key in [
        "scope",
        "viewport_only",
        "query",
        "max_nodes",
        "include_headers",
        "only_errors",
        "raw_json",
    ] {
        assert!(props.contains_key(key), "missing schema property {key}");
    }
    let modes = props["mode"]["enum"].as_array().unwrap();
    assert!(modes.iter().any(|v| v.as_str() == Some("interactive_only")));
    assert!(modes.iter().any(|v| v.as_str() == Some("summary")));

    let sample_open = json!({
        "ok": true,
        "action": "open",
        "surfaceId": "tab-42",
        "isolated": false,
        "navigatedReady": true,
        "surface": { "url": "http://localhost:5173/deals" },
        "availableRecipes": [{ "intent": "filter_deals", "paramSlots": ["stage"] }],
        "originAtlas": { "routes": ["/deals", "/leads"], "errorEndpoints": [] },
        "snapshot": {
            "ok": true,
            "surfaceId": "tab-42",
            "url": "http://localhost:5173/deals",
            "title": "Deals",
            "outcome": "diff",
            "snapshot": "main \"Workspace\"\n  button \"New Deal\" [@e1]\n  textbox \"Filter\" [@e2]",
            "rawTokens": 200,
            "deliveredTokens": 40,
            "nodeCount": 2,
            "refCount": 2
        },
        "hostFacts": {
            "visitedOrigins": ["http://localhost:5173"],
            "blockedOrigins": [],
            "consoleErrorCount": 0,
            "networkErrorCount": 0
        }
    });
    let runner_open = |_argv: &[String]| -> (i32, String) { (0, sample_open.to_string()) };

    let compact = call_tool_with(
        "kite_browser",
        &json!({ "action": "open", "url": "http://localhost:5173/deals" }),
        &runner_open,
    );
    let compact_text = compact["content"][0]["text"].as_str().unwrap();
    assert!(compact_text.contains("[browser:open] surface=tab-42"));
    assert!(compact_text.contains("recipes: filter_deals(params:[stage])"));
    assert!(compact_text.contains("atlas: routes=[/deals, /leads]"));
    assert!(compact_text.contains("tokens=200->40 (80% saved)"));
    assert!(compact_text.contains("\n  button \"New Deal\" [@e1]"));
    assert!(!compact_text.contains("\\\"New Deal\\\""));
    assert_eq!(compact_text.matches("hostFacts:").count(), 1);

    let raw = call_tool_with(
        "kite_browser",
        &json!({ "action": "open", "url": "http://localhost:5173/deals", "raw_json": true }),
        &runner_open,
    );
    let raw_text = raw["content"][0]["text"].as_str().unwrap();
    let parsed_back: Value = serde_json::from_str(raw_text).expect("raw_json preserves valid JSON");
    assert_eq!(parsed_back["surfaceId"], "tab-42");

    // Error/blocked responses stay full structured JSON even when raw_json is false.
    let blocked_runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({ "ok": false, "blocked": true, "decision": "deny", "reason": "Origin blocked" }).to_string(),
        )
    };
    let blocked = call_tool_with(
        "kite_browser",
        &json!({ "action": "open", "url": "https://blocked.example" }),
        &blocked_runner,
    );
    let blocked_json: Value = serde_json::from_str(blocked["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(blocked_json["blocked"], true);

    // Verify compact `batch` unwraps nested `steps[i].result` extract values + `ccrHash`.
    let batch_runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({
                "ok": true,
                "surfaceId": "tab-42",
                "completedSteps": 1,
                "totalSteps": 1,
                "steps": [
                    {
                        "index": 0,
                        "result": {
                            "op": "extract",
                            "value": "Revenue: $42,000",
                            "ccrHash": "abc12345"
                        }
                    }
                ]
            })
            .to_string(),
        )
    };
    let compact_batch = call_tool_with(
        "kite_browser",
        &json!({ "action": "batch", "surface_id": "tab-42", "steps": [{ "op": "extract" }] }),
        &batch_runner,
    );
    let batch_text = compact_batch["content"][0]["text"].as_str().unwrap();
    assert!(
        batch_text.contains("step#0 extract (ccr=abc12345): Revenue: $42,000"),
        "batch_text={batch_text}"
    );

    // Verify compact `receipt` reads BrowserCostTotals fields cleanly.
    let receipt_runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({
                "ok": true,
                "action": "receipt",
                "surfaceId": "tab-42",
                "hostFacts": {
                    "visitedOrigins": ["http://localhost:5173"],
                    "blockedOrigins": [],
                    "consoleErrorCount": 0,
                    "networkErrorCount": 0
                },
                "sessionCost": {
                    "actionCount": 12,
                    "rawTokens": 8000,
                    "deliveredTokens": 1600,
                    "tokensSaved": 6400,
                    "actualUsd": 0.0125,
                    "savedUsd": 0.05
                }
            })
            .to_string(),
        )
    };
    let compact_receipt = call_tool_with(
        "kite_browser",
        &json!({ "action": "receipt", "surface_id": "tab-42" }),
        &receipt_runner,
    );
    let receipt_text = compact_receipt["content"][0]["text"].as_str().unwrap();
    assert!(
        receipt_text.contains("cost: ops=12 tokens=8000->1600 saved=6400 usd=$0.0125 savedUsd=$0.0500"),
        "receipt_text={receipt_text}"
    );

    // Verify new emulate / storage / metrics actions are registered and compact-formatted.
    let actions = browser_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("kite_browser action enum");
    for expected_action in ["emulate", "storage", "metrics"] {
        assert!(
            actions.iter().any(|v| v.as_str() == Some(expected_action)),
            "missing kite_browser action {expected_action}"
        );
    }
    let metrics_runner = |_argv: &[String]| -> (i32, String) {
        (
            0,
            json!({
                "ok": true,
                "action": "metrics",
                "surfaceId": "tab-42",
                "metrics": {
                    "domNodes": 312,
                    "jsHeapUsedMB": 14.5,
                    "ttfbMs": 22,
                    "lcpMs": 410
                },
                "hostFacts": {
                    "visitedOrigins": ["http://localhost:5173"],
                    "blockedOrigins": [],
                    "consoleErrorCount": 0,
                    "networkErrorCount": 0,
                    "navigationError": { "code": "ERR_CONNECTION_REFUSED" },
                    "spawnedPopups": ["agent-tab-9"]
                }
            })
            .to_string(),
        )
    };
    let compact_metrics = call_tool_with(
        "kite_browser",
        &json!({ "action": "metrics", "surface_id": "tab-42" }),
        &metrics_runner,
    );
    let metrics_text = compact_metrics["content"][0]["text"].as_str().unwrap();
    assert!(metrics_text.contains("[browser:metrics] surface=tab-42 domNodes=312 jsHeapMB=14.50 ttfb=22ms lcp=410ms"));
    assert!(metrics_text.contains("navError=ERR_CONNECTION_REFUSED"));
    assert!(metrics_text.contains("popups=[agent-tab-9]"));
}

#[test]
fn v4_memory_items_and_suggestions_mcp_tools_are_registered_and_guarded() {
    let defs = tool_definitions();
    let mem_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_memory"))
        .expect("kite_memory schema registered");
    let mem_actions = mem_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("kite_memory action enum");
    assert!(mem_actions.iter().any(|v| v.as_str() == Some("forget_fact")));
    assert!(mem_actions.iter().any(|v| v.as_str() == Some("write_topic")));
    assert!(mem_actions.iter().any(|v| v.as_str() == Some("list_topics")));
    assert!(mem_actions.iter().any(|v| v.as_str() == Some("list_learned")));

    let bad_mem = call_tool_with(
        "kite_memory",
        &json!({ "action": "list_learned" }),
        &|_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) },
    );
    assert_eq!(bad_mem["isError"], true);
    let ok_mem = call_tool_with(
        "kite_memory",
        &json!({ "action": "list_learned", "agent_id": uuid::Uuid::new_v4().to_string(), "limit": 5 }),
        &|_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) },
    );
    assert_eq!(ok_mem["isError"], false);

    for tool_name in ["kite_agent_items", "kite_agent_suggest"] {
        let def = defs
            .iter()
            .find(|d| d.get("name").and_then(Value::as_str) == Some(tool_name))
            .expect("v4 MCP tool registered");
        assert!(def["inputSchema"]["properties"].get("approved").is_none());
    }

    assert_eq!(ToolPermissions::tool_family_for_name("kite_agent_items"), "tasks");
    assert_eq!(ToolPermissions::tool_family_for_name("kite_agent_suggest"), "routine");
    assert_eq!(ToolPermissions::tool_family_for_name("kite_campaign"), "routine");

    let mut perms = ToolPermissions::default();
    perms.disabled_plugins.push("tasks".to_string());
    assert!(perms.is_tool_allowed("kite_agent_items").is_err());

    let runner = |_argv: &[String]| -> (i32, String) { (0, "{}".to_string()) };
    let bad_item = call_tool_with(
        "kite_agent_items",
        &json!({ "action": "unknown" }),
        &runner,
    );
    assert_eq!(bad_item["isError"], true);
    let bad_sug = call_tool_with(
        "kite_agent_suggest",
        &json!({ "action": "unknown" }),
        &runner,
    );
    assert_eq!(bad_sug["isError"], true);
}

#[test]
fn mcp_tool_name_normalization_updates_family_policy_and_permissions() {
    assert_eq!(
        ToolPermissions::tool_family_for_name("mcp_kite-dispatch_33b92270_kite_diff"),
        "diff"
    );
    assert_eq!(
        ToolPermissions::tool_family_for_name("mcp__kite-dispatch__kite_campaign"),
        "routine"
    );
    assert_eq!(
        ToolPermissions::tool_family_for_name("mcp_evil_33b92270_kite_diff"),
        "custom"
    );

    let mut perms = ToolPermissions::default();
    perms.tool_policies.insert("diff".to_string(), "deny".to_string());
    perms
        .tool_policies
        .insert("routine".to_string(), "allow".to_string());
    assert_eq!(
        perms.policy_for_tool("mcp_kite-dispatch_33b92270_kite_diff"),
        "deny"
    );
    assert_eq!(
        perms.policy_for_tool("mcp__kite-dispatch__kite_campaign"),
        "allow"
    );
    assert!(perms
        .is_tool_allowed("mcp_kite-dispatch_33b92270_kite_diff")
        .is_err());

    let mut msg_perms = ToolPermissions::default();
    msg_perms.allow_messaging = false;
    assert!(msg_perms
        .is_tool_allowed("mcp_kite-dispatch_33b92270_kite_teammate")
        .is_err());
}

#[test]
fn subagent_run_supports_optional_workspace_path_and_thread_launch_warns_against_subtask_misuse() {
    let defs = tool_definitions();
    let sub_def = defs.iter().find(|t| t["name"] == "kite_subagent_run").unwrap();
    assert!(
        sub_def["inputSchema"]["properties"].get("workspace_path").is_some(),
        "kite_subagent_run schema must expose optional workspace_path"
    );
    let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
    let thread_desc = thread_def["description"].as_str().unwrap_or("");
    assert!(
        thread_desc.contains("NEVER use action='launch' for subtasks"),
        "kite_thread description must forbid subtask/fallback misuse: {thread_desc}"
    );

    let argv_default = build_subagent_run_argv(&json!({
        "role": "Worker",
        "task": "Inspect files",
        "wait": false
    }))
    .unwrap();
    assert!(
        !argv_default.iter().any(|a| a == "--cwd"),
        "default subagent run must omit --cwd when workspace_path is not provided: {argv_default:?}"
    );

    let argv_with_cwd = build_subagent_run_argv(&json!({
        "role": "Worker",
        "task": "Inspect files",
        "workspace_path": r"C:\Users\PC\Desktop\Proyectos\kite",
        "wait": false
    }))
    .unwrap();
    assert!(
        argv_with_cwd
            .windows(2)
            .any(|w| w[0] == "--cwd" && w[1] == r"C:\Users\PC\Desktop\Proyectos\kite"),
        "expected --cwd flag in argv: {argv_with_cwd:?}"
    );
}

#[test]
fn subagent_run_host_param_omitted_is_byte_identical_and_remote_targets_preserve_address() {
    let defs = tool_definitions();
    let sub_def = defs.iter().find(|t| t["name"] == "kite_subagent_run").unwrap();
    assert!(
        sub_def["inputSchema"]["properties"].get("host").is_some(),
        "kite_subagent_run schema must expose optional host"
    );

    let argv_without_host = build_subagent_run_argv(&json!({
        "role": "backend",
        "workspace": "share",
        "task": "Run unit tests",
        "wait": true,
        "timeout_ms": 60000
    }))
    .unwrap();
    assert_eq!(
        argv_without_host,
        vec![
            "kite",
            "dispatch",
            "run",
            "--via",
            "thread",
            "--role",
            "backend",
            "--workspace",
            "share",
            "--wait",
            "--timeout-ms",
            "60000",
            "Run unit tests"
        ]
    );

    let argv_with_host = build_subagent_run_argv(&json!({
        "role": "backend",
        "workspace": "share",
        "host": "vps-eu-1",
        "task": "Run unit tests",
        "wait": true,
        "timeout_ms": 60000
    }))
    .unwrap();
    assert!(
        argv_with_host
            .windows(2)
            .any(|w| w[0] == "--host" && w[1] == "vps-eu-1"),
        "expected --host flag in argv: {argv_with_host:?}"
    );

    // Remote thread addresses pass through normalize_thread_target intact.
    assert_eq!(
        normalize_thread_target("remote:vps-eu-1:thread:th-99"),
        "remote:vps-eu-1:thread:th-99"
    );
}

#[test]
fn mcp_agent_items_and_suggest_accept_snake_case_and_autofill_linked_thread() {
    let root = std::env::temp_dir().join(format!(
        "kite-mcp-agent-tools-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&root).unwrap();

    let prev_addr = std::env::var("KITE_ADDRESS").ok();
    std::env::set_var("KITE_ADDRESS", "thread:thr-mcp-99");

    let perms = ToolPermissions {
        agent_id: Some("agent-mcp-1".to_string()),
        ..ToolPermissions::default()
    };

    let created_item = call_kite_agent_items_at(
        &root,
        &json!({
            "action": "create",
            "title": "Confirm release tag",
            "status": "needs_you",
            "question": "Tag v4.0 now?",
            "options": [{ "id": "yes", "label": "Tag now", "recommended": true }],
            "wait_note": "Waiting on builder"
        }),
        &perms,
    );
    if let Some(prev) = prev_addr {
        std::env::set_var("KITE_ADDRESS", prev);
    } else {
        std::env::remove_var("KITE_ADDRESS");
    }

    if created_item["isError"] == true
        && created_item["content"][0]["text"].as_str()
            == Some("kite_agent_items requires the Kite Code desktop runtime.")
    {
        let _ = std::fs::remove_dir_all(&root);
        return;
    }

    assert_eq!(created_item["isError"], false, "res={created_item:?}");
    let created_payload: Value =
        serde_json::from_str(created_item["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(created_payload["item"]["linkedThreadId"], "thr-mcp-99");
    assert_eq!(created_payload["item"]["waitNote"], "Waiting on builder");
    let item_id = created_payload["item"]["id"].as_str().unwrap().to_string();

    let answered_item = call_kite_agent_items_at(
        &root,
        &json!({
            "action": "answer",
            "agent_id": "agent-mcp-1",
            "item_id": item_id,
            "expected_version": 1,
            "option_id": "yes"
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(answered_item["isError"], false, "res={answered_item:?}");
    let answered_payload: Value =
        serde_json::from_str(answered_item["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(answered_payload["answered"], true);
    assert_eq!(answered_payload["item"]["selectedOptionId"], "yes");

    let created_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "create",
            "agent_id": "agent-mcp-1",
            "title": "Add MCP snake_case test",
            "summary": "Keep MCP tool calls reliable across parameter styles.",
            "technical_details": "Ensures snake_case arguments round-trip cleanly in call_kite_agent_suggest_at.",
            "why": "Ensures snake_case arguments round-trip cleanly",
            "ask": "Run cargo test",
            "impact": "high"
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(created_sug["isError"], false, "res={created_sug:?}");
    let sug_payload: Value =
        serde_json::from_str(created_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(
        sug_payload["suggestion"]["summary"],
        "Keep MCP tool calls reliable across parameter styles."
    );
    assert_eq!(
        sug_payload["suggestion"]["technicalDetails"],
        "Ensures snake_case arguments round-trip cleanly in call_kite_agent_suggest_at."
    );
    assert_eq!(sug_payload["suggestion"]["impact"], "high");
    let sug_id = sug_payload["suggestion"]["id"].as_str().unwrap().to_string();

    // Low-impact granular suggestions are rejected via MCP
    let low_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "create",
            "agent_id": "agent-mcp-1",
            "title": "Trivial whitespace nit",
            "summary": "Minor formatting tweak",
            "impact": "low"
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(low_sug["isError"], false, "res={low_sug:?}");
    let low_payload: Value =
        serde_json::from_str(low_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(low_payload["created"], false);
    assert_eq!(low_payload["suppressed"], true);

    let updated_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "update",
            "agent_id": "agent-mcp-1",
            "suggestion_id": sug_id,
            "title": "Add MCP snake_case update test",
            "why": "Updated rationale",
            "link": ""
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(updated_sug["isError"], false, "res={updated_sug:?}");
    let updated_payload: Value =
        serde_json::from_str(updated_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(updated_payload["updated"], true);
    assert_eq!(
        updated_payload["suggestion"]["title"],
        "Add MCP snake_case update test"
    );
    assert!(updated_payload["suggestion"]["updatedAtUnixMs"].as_i64().is_some());

    let resolved_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "resolve",
            "agent_id": "agent-mcp-1",
            "suggestion_id": sug_id
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(resolved_sug["isError"], false, "res={resolved_sug:?}");
    let resolved_payload: Value =
        serde_json::from_str(resolved_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(resolved_payload["resolved"], true);
    assert_eq!(resolved_payload["suggestion"]["status"], "resolved");

    let deleted_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "delete",
            "agent_id": "agent-mcp-1",
            "suggestion_id": sug_id
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(deleted_sug["isError"], false, "res={deleted_sug:?}");
    let deleted_payload: Value =
        serde_json::from_str(deleted_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(deleted_payload["deleted"], true);

    // Recreate after resolve/delete succeeds because dismissed_titles was not polluted
    let recreated_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "create",
            "agent_id": "agent-mcp-1",
            "title": "Add MCP snake_case update test",
            "why": "Fresh proposal",
            "ask": "Run cargo test"
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(recreated_sug["isError"], false, "res={recreated_sug:?}");
    let recreated_payload: Value =
        serde_json::from_str(recreated_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(recreated_payload["created"], true);
    let sug_id2 = recreated_payload["suggestion"]["id"]
        .as_str()
        .unwrap()
        .to_string();

    let dismissed_sug = call_kite_agent_suggest_at(
        &root,
        &json!({
            "action": "dismiss",
            "agent_id": "agent-mcp-1",
            "suggestion_id": sug_id2
        }),
        &ToolPermissions::default(),
    );
    assert_eq!(dismissed_sug["isError"], false, "res={dismissed_sug:?}");
    let dismissed_payload: Value =
        serde_json::from_str(dismissed_sug["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(dismissed_payload["dismissed"], true);

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn kite_android_tool_definition_routes_actions_and_formats_compact_output_and_screenshots() {
    let defs = tool_definitions();
    let android_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_android"))
        .expect("kite_android tool must be registered in tools/list");
    let actions = android_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("kite_android action enum");
    assert!(actions.iter().any(|v| v.as_str() == Some("discover")));
    assert!(actions.iter().any(|v| v.as_str() == Some("emulator")));
    assert!(actions.iter().any(|v| v.as_str() == Some("open")));
    assert!(actions.iter().any(|v| v.as_str() == Some("replay")));
    assert!(actions.iter().any(|v| v.as_str() == Some("screenshot")));
    assert!(actions.iter().any(|v| v.as_str() == Some("errors")));
    assert!(actions.iter().any(|v| v.as_str() == Some("preview")));

    let props = android_def["inputSchema"]["properties"]
        .as_object()
        .expect("kite_android properties");
    assert!(props.contains_key("headless"));
    assert!(props.contains_key("windowed"));
    assert!(props.contains_key("profile"));
    assert!(props.contains_key("project_dir"));
    assert!(props.contains_key("reference"));
    assert!(props.contains_key("fqns"));

    let mut perms = ToolPermissions::default();
    perms.disabled_plugins = vec!["kite-android".to_string()];
    assert!(perms.is_tool_allowed("kite_android").is_err());

    let sample_snap = json!({
        "ok": true,
        "action": "snapshot",
        "deviceSerial": "emulator-5554",
        "package": "dev.kite.mobile",
        "activity": "MainActivity",
        "route": "android://dev.kite.mobile/MainActivity",
        "outcome": "diff",
        "snapshot": "main\n  button \"Connect\" [@a1]",
        "rawTokens": 240,
        "deliveredTokens": 30,
        "nodeCount": 1,
        "refCount": 1,
        "hostFacts": {
            "deviceSerial": "emulator-5554",
            "currentPackage": "dev.kite.mobile",
            "currentActivity": "MainActivity",
            "visitedScreens": ["android://dev.kite.mobile/MainActivity"],
            "crashCount": 0,
            "pausedForAuth": false
        }
    });
    let runner_snap = |_argv: &[String]| -> (i32, String) { (0, sample_snap.to_string()) };
    let compact = call_tool_with(
        "kite_android",
        &json!({ "action": "snapshot", "device": "emulator-5554" }),
        &runner_snap,
    );
    let compact_text = compact["content"][0]["text"].as_str().unwrap();
    assert!(compact_text.contains("[android:snapshot] device=emulator-5554"));
    assert!(compact_text.contains("tokens=240->30 (87% saved)"));
    assert!(compact_text.contains("button \"Connect\" [@a1]"));
    assert!(compact_text.contains("hostFacts: device=emulator-5554 app=dev.kite.mobile/MainActivity"));

    let shot_payload = json!({
        "ok": true,
        "action": "screenshot",
        "deviceSerial": "emulator-5554",
        "deduplicated": false,
        "annotated": true,
        "sha256": "deadbeef12345678",
        "mimeType": "image/png",
        "dataBase64": "iVBORw0KGgo="
    });
    let runner_shot = |_argv: &[String]| -> (i32, String) { (0, shot_payload.to_string()) };
    let shot_res = call_tool_with(
        "kite_android",
        &json!({ "action": "screenshot", "annotate": true }),
        &runner_shot,
    );
    assert_eq!(shot_res["isError"], false);
    assert_eq!(shot_res["content"][1]["type"], "image");
    assert_eq!(shot_res["content"][1]["mimeType"], "image/png");
    assert_eq!(shot_res["content"][1]["data"], "iVBORw0KGgo=");
    assert!(!shot_res["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("iVBORw0KGgo="));

    let preview_payload = json!({
        "ok": true,
        "action": "preview",
        "op": "session",
        "conversationId": "conv-42",
        "reference": "gradle://.?:app@debug",
        "result": {
            "job": {
                "status": "completed",
                "images": ["/tmp/HomePreview_0.png"]
            }
        }
    });
    let runner_preview = |_argv: &[String]| -> (i32, String) { (0, preview_payload.to_string()) };
    let preview_res = call_tool_with(
        "kite_android",
        &json!({ "action": "preview", "op": "session", "reference": "gradle://.?:app@debug" }),
        &runner_preview,
    );
    let preview_text = preview_res["content"][0]["text"].as_str().unwrap();
    assert!(preview_text.contains("[android:preview:session] conv=conv-42"));
    assert!(preview_text.contains("status=completed"));
    assert!(preview_text.contains("images=1"));
    assert!(preview_text.contains("/tmp/HomePreview_0.png"));

    let profiles_payload = json!({
        "ok": true,
        "action": "emulator",
        "op": "profiles",
        "profiles": [
            { "id": "medium_phone", "name": "Medium Phone" },
            { "id": "pixel_8", "name": "Pixel 8" }
        ]
    });
    let runner_profiles = |_argv: &[String]| -> (i32, String) { (0, profiles_payload.to_string()) };
    let profiles_res = call_tool_with(
        "kite_android",
        &json!({ "action": "emulator", "op": "profiles" }),
        &runner_profiles,
    );
    let profiles_text = profiles_res["content"][0]["text"].as_str().unwrap();
    assert!(profiles_text.contains("medium_phone (Medium Phone)"));
    assert!(profiles_text.contains("pixel_8 (Pixel 8)"));

    let list_payload = json!({
        "ok": true,
        "action": "preview",
        "op": "list",
        "reference": "gradle://.?:app@debug",
        "previews": {
            "previews": [
                { "fqn": "com.example.HomeScreenKt.HomePreview" }
            ]
        }
    });
    let runner_list = |_argv: &[String]| -> (i32, String) { (0, list_payload.to_string()) };
    let list_res = call_tool_with(
        "kite_android",
        &json!({ "action": "preview", "op": "list" }),
        &runner_list,
    );
    let list_text = list_res["content"][0]["text"].as_str().unwrap();
    assert!(list_text.contains("com.example.HomeScreenKt.HomePreview"));

    let settings_payload = json!({
        "ok": true,
        "action": "preview",
        "op": "settings",
        "settings": { "use_daemon": true, "component_tree": true }
    });
    let runner_settings = |_argv: &[String]| -> (i32, String) { (0, settings_payload.to_string()) };
    let settings_res = call_tool_with(
        "kite_android",
        &json!({ "action": "preview", "op": "settings" }),
        &runner_settings,
    );
    let settings_text = settings_res["content"][0]["text"].as_str().unwrap();
    assert!(settings_text.contains("use_daemon=true component_tree=true"));
}

#[test]
fn parse_authorized_roots_env_supports_json_array_and_path_list() {
    let json_raw = std::ffi::OsString::from(r#"["C:\\repo\\alpha", " C:\\repo\\beta ", ""]"#);
    let parsed_json = parse_authorized_roots_env(&json_raw);
    assert_eq!(
        parsed_json,
        vec![
            std::path::PathBuf::from(r"C:\repo\alpha"),
            std::path::PathBuf::from(r"C:\repo\beta"),
        ]
    );

    let joined = std::env::join_paths([
        std::path::Path::new(r"C:\repo\one"),
        std::path::Path::new(r"C:\repo\two"),
    ])
    .unwrap();
    let parsed_paths = parse_authorized_roots_env(&joined);
    assert_eq!(
        parsed_paths,
        vec![
            std::path::PathBuf::from(r"C:\repo\one"),
            std::path::PathBuf::from(r"C:\repo\two"),
        ]
    );
}

#[test]
fn resolve_mcp_default_cwd_prefers_explicit_then_env_roots_workspace_id_over_plugin_dir() {
    let base = std::env::temp_dir().join(format!(
        "kite_mcp_cwd_test_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let ws_a = base.join("ws-alpha");
    let ws_b = base.join("ws-beta");
    let plugin_dir = base.join(".gemini").join("config").join("plugins").join("kite-dispatch");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let ws_a_str = ws_a.to_string_lossy().to_string();
    let ws_b_str = ws_b.to_string_lossy().to_string();

    // 1. Explicit args.cwd always wins
    let perms_with_root = ToolPermissions {
        authorized_roots: vec![ws_a.clone()],
        ..ToolPermissions::default()
    };
    assert_eq!(
        resolve_mcp_default_cwd_with(
            &json!({ "cwd": ws_b_str }),
            &perms_with_root,
            &[],
            &[Some("ws-1".to_string())],
            Some(&plugin_dir),
            |_| Some(ws_a_str.clone()),
        ),
        Some(ws_b_str.clone())
    );

    // 2. Authorized roots win over workspace_id, unauthorized env dir, and plugin_dir
    assert_eq!(
        resolve_mcp_default_cwd_with(
            &json!({}),
            &perms_with_root,
            &[Some(ws_b_str.clone())],
            &[Some("ws-1".to_string())],
            Some(&plugin_dir),
            |_| Some(ws_b_str.clone()),
        ),
        Some(ws_a_str.clone())
    );

    // 3. Workspace ID lookup resolves when process CWD is inside plugin directory
    let empty_perms = ToolPermissions::default();
    assert_eq!(
        resolve_mcp_default_cwd_with(
            &json!({}),
            &empty_perms,
            &[],
            &[Some("ws-id-123".to_string())],
            Some(&plugin_dir),
            |id| if id == "ws-id-123" { Some(ws_b_str.clone()) } else { None },
        ),
        Some(ws_b_str.clone())
    );

    // 4. Standalone host spawned in plugin dir infers workspace from absolute query path
    let nested_file = ws_a.join("src").join("lib.rs");
    std::fs::create_dir_all(nested_file.parent().unwrap()).unwrap();
    std::fs::create_dir_all(ws_a.join(".git")).unwrap();
    std::fs::write(&nested_file, "pub fn hi() {}\n").unwrap();
    assert_eq!(
        resolve_mcp_default_cwd_with(
            &json!({ "paths": [nested_file.to_string_lossy().to_string()] }),
            &empty_perms,
            &[],
            &[],
            Some(&plugin_dir),
            |_| None,
        ),
        Some(ws_a_str.clone())
    );

    // 5. SQLite lookup helper reads workspaces.folder_path cleanly
    let db_file = base.join("kite.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_file).unwrap();
        conn.execute(
            "CREATE TABLE workspaces (id TEXT PRIMARY KEY, folder_path TEXT NOT NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspaces (id, folder_path) VALUES (?1, ?2), (?3, ?4)",
            rusqlite::params![
                "ws-real",
                ws_a_str,
                "ws-plugin",
                plugin_dir.to_string_lossy().to_string()
            ],
        )
        .unwrap();
    }
    assert_eq!(
        lookup_workspace_folder_in_sqlite(&db_file, "ws-real"),
        Some(ws_a_str.clone())
    );
    assert_eq!(lookup_workspace_folder_in_sqlite(&db_file, "ws-plugin"), None);
    assert_eq!(lookup_workspace_folder_in_sqlite(&db_file, "ws-missing"), None);

    // 6. End-to-end in-process call uses authorized_roots when cwd is omitted
    let res = call_tool_with_permissions(
        "kite_batch_search",
        &json!({
            "queries": [{ "type": "text", "pattern": "pub fn hi" }]
        }),
        &perms_with_root,
        &|_| (0, String::new()),
    );
    assert_eq!(res["isError"], json!(false));
    let text = res["content"][0]["text"].as_str().unwrap_or("");
    assert!(text.contains("lib.rs"), "expected match inside authorized root, got: {text}");

    // 7. Places enforcement must block unauthorized paths in kite_read_slices slices & lineRanges
    let outside_file = ws_b.join("secret.rs");
    std::fs::write(&outside_file, "const SECRET: &str = \"no\";\n").unwrap();
    let outside_str = outside_file.to_string_lossy().to_string();

    let err_slices = perms_with_root
        .check_call_permissions(
            "kite_read_slices",
            &json!({ "slices": [{ "path": outside_str, "ranges": [[1, 1]] }] }),
        )
        .expect_err("slices[].path outside authorized_roots must be rejected");
    assert!(err_slices.contains("Path rejected"));

    let err_line_ranges = perms_with_root
        .check_call_permissions(
            "kite_read_slices",
            &json!({ "lineRanges": [format!("{outside_str}:1-1")] }),
        )
        .expect_err("lineRanges outside authorized_roots must be rejected");
    assert!(err_line_ranges.contains("Path rejected"));

    let err_traversal = perms_with_root
        .check_call_permissions(
            "kite_read_slices",
            &json!({ "line_ranges": ["../ws-beta/secret.rs:1-1"] }),
        )
        .expect_err("relative traversal in line_ranges must be rejected");
    assert!(err_traversal.contains("Path rejected"));

    // Authorized file inside ws_a passes check_call_permissions cleanly
    assert!(perms_with_root
        .check_call_permissions(
            "kite_read_slices",
            &json!({
                "slices": [{ "path": nested_file.to_string_lossy().to_string(), "ranges": [[1, 1]] }],
                "lineRanges": ["src/lib.rs:1-1"]
            }),
        )
        .is_ok());

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn kite_show_routes_validates_gates_and_falls_back_when_offline() {
    // 1. initialize returns proactive drawing instructions
    let init_resp = handle_jsonrpc_message(
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {} }),
        &|_| (0, String::new()),
    )
    .unwrap();
    let instructions = init_resp["result"]["instructions"].as_str().unwrap_or("");
    assert!(instructions.contains("kite_show"), "got: {instructions}");

    // 2. Disabled plugin gating blocks kite_show
    let disabled_perms = ToolPermissions {
        disabled_plugins: vec!["show".to_string()],
        ..ToolPermissions::default()
    };
    assert!(disabled_perms.is_tool_allowed("kite_show").is_err());

    // 3. Invalid payload reports exact JSON pointer without invoking runner
    let called = RefCell::new(false);
    let bad_res = call_tool_with_permissions(
        "kite_show",
        &json!({
            "pane": "Bad_Pane",
            "title": "Demo",
            "blocks": [{ "type": "markdown", "text": "hi" }]
        }),
        &ToolPermissions::default(),
        &|_| {
            *called.borrow_mut() = true;
            (0, "{}".to_string())
        },
    );
    assert_eq!(bad_res["isError"], json!(true));
    assert!(!*called.borrow());
    assert!(bad_res["content"][0]["text"]
        .as_str()
        .unwrap()
        .starts_with("at /pane:"));

    // 4. Valid payload routes through runner and falls back cleanly when runtime_offline
    let captured_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let offline_res = call_tool_with_permissions(
        "kite_show",
        &json!({
            "pane": "latency-kpis",
            "title": "Latency KPIs",
            "thread_id": "th-mcp-test",
            "blocks": [{ "type": "stats", "items": [{ "label": "P95", "value": "42ms" }] }]
        }),
        &ToolPermissions::default(),
        &|argv| {
            *captured_argv.borrow_mut() = argv.to_vec();
            (1, r#"{"error":"runtime_offline"}"#.to_string())
        },
    );
    assert_eq!(
        &captured_argv.borrow()[..5],
        &["kite", "dispatch", "agent", "show", "upsert"]
    );
    assert_eq!(offline_res["isError"], json!(false));
    let txt = offline_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(txt.contains("latency-kpis"), "got: {txt}");
    assert!(txt.contains("\"liveSync\": false"), "expected liveSync=false offline hint, got: {txt}");

    // 5. initialize omits kite_show instructions when show plugin is disabled or excluded from tool subset
    let disabled_init = handle_jsonrpc_message_with_permissions_and_context(
        &json!({ "jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {} }),
        &disabled_perms,
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    )
    .unwrap();
    assert!(
        disabled_init["result"].get("instructions").is_none(),
        "disabled show plugin must not inject kite_show instructions: {disabled_init:?}"
    );

    // 6. Multiplexed kite_show without explicit/env thread_id does NOT hardcode threadId="default" into wire payload
    let mux_argv: RefCell<Vec<String>> = RefCell::new(Vec::new());
    let mux_runner = |argv: &[String]| -> (i32, String) {
        *mux_argv.borrow_mut() = argv.to_vec();
        (0, r#"{"ok":true,"pane":"mux-check"}"#.to_string())
    };
    let mux_res = call_tool_with_permissions_and_context_impl(
        "kite_show",
        &json!({
            "pane": "mux-check",
            "title": "Mux Check",
            "blocks": [{ "type": "markdown", "text": "hello" }]
        }),
        &ToolPermissions::default(),
        &McpCallContext {
            multiplexed: true,
            ..McpCallContext::default()
        },
        None,
        None,
        McpRunner::Sequential(&mux_runner),
    );
    assert_eq!(mux_res["isError"], json!(false));
    let wire_payload_str = mux_argv.borrow().last().cloned().unwrap_or_default();
    let wire_payload: Value = serde_json::from_str(&wire_payload_str).expect("json payload");
    assert!(
        wire_payload.get("threadId").is_none(),
        "mcp must not pre-populate threadId=default before wire correlation: {wire_payload:?}"
    );
}

#[test]
fn kite_show_unified_surface_lifecycle_and_agent_ui_mode_gating() {
    use kite_show::surface::mode::AgentUiMode;

    struct ModeResetGuard;
    impl Drop for ModeResetGuard {
        fn drop(&mut self) {
            let _ = crate::show_canvas::store::write_agent_ui_mode(AgentUiMode::Proactive);
        }
    }
    let _guard = ModeResetGuard;
    crate::show_canvas::store::write_agent_ui_mode(AgentUiMode::Proactive).unwrap();

    // 1. Unified diagram show -> update (patch) -> close round-trip via offline store fallback
    let offline_runner = |_argv: &[String]| -> (i32, String) {
        (1, r#"{"error":"runtime_offline"}"#.to_string())
    };
    let show_res = call_tool_with_permissions(
        "kite_show",
        &json!({
            "action": "show",
            "id": "svc-arch",
            "kind": "diagram",
            "title": "Service Architecture",
            "thread_id": "th-unified-mcp",
            "spec": {
                "nodes": [
                    { "id": "api", "label": "API Gateway" },
                    { "id": "db", "label": "Primary DB" }
                ],
                "edges": [
                    { "from": "api", "to": "db", "label": "SQL" }
                ]
            }
        }),
        &ToolPermissions::default(),
        &offline_runner,
    );
    assert_eq!(show_res["isError"], json!(false), "show failed: {show_res:?}");
    let show_txt = show_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(show_txt.contains("svc-arch"), "got: {show_txt}");
    assert!(show_txt.contains("live inline UI was not notified"), "got: {show_txt}");

    let update_res = call_tool_with_permissions(
        "kite_show",
        &json!({
            "action": "update",
            "id": "svc-arch",
            "thread_id": "th-unified-mcp",
            "patch": {
                "nodes": [{ "id": "cache", "label": "Redis Cache" }],
                "edges": [{ "from": "api", "to": "cache", "label": "GET" }]
            }
        }),
        &ToolPermissions::default(),
        &offline_runner,
    );
    assert_eq!(update_res["isError"], json!(false), "update failed: {update_res:?}");
    let updated_view = crate::show_canvas::store::get_view("th-unified-mcp", "svc-arch")
        .unwrap()
        .expect("updated view exists");
    assert_eq!(updated_view.version, 2);
    assert!(!updated_view.closed);

    let close_res = call_tool_with_permissions(
        "kite_show",
        &json!({
            "action": "close",
            "id": "svc-arch",
            "thread_id": "th-unified-mcp"
        }),
        &ToolPermissions::default(),
        &offline_runner,
    );
    assert_eq!(close_res["isError"], json!(false), "close failed: {close_res:?}");
    let closed_view = crate::show_canvas::store::get_view("th-unified-mcp", "svc-arch")
        .unwrap()
        .expect("closed view exists");
    assert!(closed_view.closed);

    // 2. initialize instructions vary by AgentUiMode: Proactive vs WhenAsked vs Off
    let init_req = json!({ "jsonrpc": "2.0", "id": 10, "method": "initialize", "params": {} });
    let proactive_init = handle_jsonrpc_message(&init_req, &|_| (0, String::new())).unwrap();
    let proactive_instr = proactive_init["result"]["instructions"].as_str().unwrap_or("");
    assert!(
        proactive_instr.contains("proactively")
            && proactive_instr.contains("diagram")
            && proactive_instr.contains("kite_batch_search"),
        "expected proactive fast-path guidance, got: {proactive_instr}"
    );
    let defs = tool_definitions();
    let show_def = defs
        .iter()
        .find(|t| t["name"] == "kite_show")
        .expect("kite_show schema present");
    let show_desc = show_def["description"].as_str().unwrap_or("");
    let spec_desc = show_def["inputSchema"]["properties"]["spec"]["description"]
        .as_str()
        .unwrap_or("");
    assert!(
        show_desc.contains("FAST PATH") && show_desc.contains("kite_batch_search"),
        "expected fast-path tool description, got: {show_desc}"
    );
    for kind_marker in [
        "- diagram:",
        "- sequence:",
        "- erd:",
        "- state:",
        "- timeline:",
        "- table:",
        "- form:",
        "- checklist:",
        "- kanban:",
        "- chart:",
        "- review:",
        "- html:",
        "from->to",
    ] {
        assert!(
            spec_desc.contains(kind_marker),
            "kite_show spec description missing inline template marker '{kind_marker}'"
        );
    }

    crate::show_canvas::store::write_agent_ui_mode(AgentUiMode::WhenAsked).unwrap();
    let asked_init = handle_jsonrpc_message(&init_req, &|_| (0, String::new())).unwrap();
    let asked_instr = asked_init["result"]["instructions"].as_str().unwrap_or("");
    assert!(
        asked_instr.contains("When Asked") && asked_instr.contains("explicitly asks"),
        "expected when-asked guidance, got: {asked_instr}"
    );

    crate::show_canvas::store::write_agent_ui_mode(AgentUiMode::Off).unwrap();
    assert!(ToolPermissions::default().is_tool_allowed("kite_show").is_err());
    let off_tools = tool_definitions_for_context(&ToolPermissions::default(), &McpCallContext::default());
    assert!(
        !off_tools.iter().any(|t| t.get("name").and_then(Value::as_str) == Some("kite_show")),
        "AgentUiMode::Off must omit kite_show from tools/list"
    );
    let off_init = handle_jsonrpc_message(&init_req, &|_| (0, String::new())).unwrap();
    assert!(
        off_init["result"].get("instructions").is_none(),
        "AgentUiMode::Off must not inject kite_show instructions: {off_init:?}"
    );
    let off_call = call_tool_with_permissions(
        "kite_show",
        &json!({
            "pane": "legacy-ok",
            "title": "Legacy",
            "blocks": [{ "type": "markdown", "text": "hi" }]
        }),
        &ToolPermissions::default(),
        &|_| (0, "{}".to_string()),
    );
    assert_eq!(off_call["isError"], json!(true));
    assert!(
        off_call["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("Agent UI: Off"),
        "got: {off_call:?}"
    );
}

#[test]
fn kite_swarm_supports_n_tasks_system_role_and_view_action() {
    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, r#"{"receipt":{"status":"settled","text":"ok"}}"#.to_string())
    };

    let add_res = call_tool_with(
        "kite_swarm",
        &json!({
            "action": "add",
            "name": "slice",
            "n": 2,
            "tasks": ["part one", "part two"],
            "system_role": "narrator",
            "brief": "Summarize"
        }),
        &runner,
    );
    assert_eq!(add_res["isError"], json!(false));

    let view_res = call_tool_with(
        "kite_swarm",
        &json!({
            "action": "view",
            "view_json": { "headline": "All green", "version": 1 },
            "view_html": "<div>Green</div>"
        }),
        &runner,
    );
    assert_eq!(view_res["isError"], json!(false));

    let calls = recorded.borrow();
    assert_eq!(calls.len(), 2);
    assert!(calls[0].contains(&"--system-role".to_string()));
    assert!(calls[0].contains(&"narrator".to_string()));
    assert!(calls[0].contains(&"--n".to_string()));
    assert!(calls[0].contains(&"2".to_string()));
    assert!(calls[0].contains(&"--task".to_string()));
    assert!(calls[0].contains(&"part one".to_string()));
    assert!(calls[0].contains(&"part two".to_string()));
    assert_eq!(&calls[1][..4], &["kite", "dispatch", "swarm", "view"]);
    assert!(calls[1].contains(&"--json".to_string()));
    assert!(calls[1].contains(&"--html".to_string()));
}

#[test]
fn mcp_call_context_isolates_sessions_skips_dedup_when_multiplexed_without_session_and_pools_engine() {
    let base = std::env::temp_dir().join(format!(
        "kite-mcp-ctx-pool-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&base).unwrap();
    let target_file = base.join("module.rs");
    let content = (1..=30)
        .map(|i| format!("pub fn item_{i}(v: usize) -> usize {{ v + {i} }}"))
        .collect::<Vec<_>>()
        .join("\n");
    std::fs::write(&target_file, &content).unwrap();

    let noop_runner = |_: &[String]| (0, String::new());
    let call_slices = |ctx: &McpCallContext| -> Value {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "kite_read_slices",
                "arguments": {
                    "cwd": base.to_string_lossy().to_string(),
                    "lineRanges": ["module.rs:5-10"]
                }
            }
        });
        handle_jsonrpc_message_with_context(&req, ctx, &noop_runner).unwrap()
    };

    // 1. Session A initial read -> full slice lines; repeat -> [Unchanged] stub (proving pooled engine reuse!).
    let sid_a = format!("sess-a-{}", uuid::Uuid::new_v4().simple());
    let sid_b = format!("sess-b-{}", uuid::Uuid::new_v4().simple());
    let ctx_a = McpCallContext {
        session_id: Some(sid_a),
        multiplexed: true,
        ..Default::default()
    };
    let a1 = call_slices(&ctx_a);
    let a1_text = a1["result"]["content"][0]["text"].as_str().unwrap();
    assert!(a1_text.contains("item_5"), "got: {a1_text}");
    assert!(!a1_text.contains("Unchanged"));

    let a2 = call_slices(&ctx_a);
    let a2_text = a2["result"]["content"][0]["text"].as_str().unwrap();
    assert!(
        a2_text.contains("Unchanged since read #1"),
        "pooled engine must emit same-session stub, got: {a2_text}"
    );

    // 2. Session B must remain isolated from Session A and receive full lines.
    let ctx_b = McpCallContext {
        session_id: Some(sid_b),
        multiplexed: true,
        ..Default::default()
    };
    let b1 = call_slices(&ctx_b);
    let b1_text = b1["result"]["content"][0]["text"].as_str().unwrap();
    assert!(b1_text.contains("item_5"), "got: {b1_text}");
    assert!(!b1_text.contains("Unchanged"));

    // 3. Multiplexed with session_id = None -> never returns [Unchanged] across calls (read_slices & outline).
    let ctx_unattributed = McpCallContext {
        session_id: None,
        multiplexed: true,
        ..Default::default()
    };
    let m1 = call_slices(&ctx_unattributed);
    let m2 = call_slices(&ctx_unattributed);
    for resp in [&m1, &m2] {
        let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(txt.contains("item_5"), "got: {txt}");
        assert!(!txt.contains("Unchanged"), "unexpected stub: {txt}");
    }

    let outline_req = json!({
        "jsonrpc": "2.0",
        "id": 11,
        "method": "tools/call",
        "params": {
            "name": "kite_outline",
            "arguments": {
                "cwd": base.to_string_lossy().to_string(),
                "paths": ["module.rs"]
            }
        }
    });
    let o1 = handle_jsonrpc_message_with_context(&outline_req, &ctx_unattributed, &noop_runner).unwrap();
    let o2 = handle_jsonrpc_message_with_context(&outline_req, &ctx_unattributed, &noop_runner).unwrap();
    for resp in [&o1, &o2] {
        let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
        assert!(txt.contains("pub fn item_1"), "got: {txt}");
        assert!(!txt.contains("Unchanged outline"), "unexpected stub: {txt}");
    }

    // 4. Pooled singleton returns the same underlying engine across repeated & concurrent calls.
    let first_ptr = {
        let e = open_mcp_ctx_engine().unwrap();
        e.store().db_path().map(|p| p.to_path_buf())
    };
    std::thread::scope(|s| {
        for idx in 0..4 {
            let target_ctx = McpCallContext {
                session_id: Some(format!("concurrent-{idx}-{}", uuid::Uuid::new_v4().simple())),
                multiplexed: true,
                ..Default::default()
            };
            let req_clone = outline_req.clone();
            let expected_ptr = first_ptr.clone();
            s.spawn(move || {
                let e = open_mcp_ctx_engine().unwrap();
                assert_eq!(e.store().db_path().map(|p| p.to_path_buf()), expected_ptr);
                let resp =
                    handle_jsonrpc_message_with_context(&req_clone, &target_ctx, &noop_runner)
                        .unwrap();
                let txt = resp["result"]["content"][0]["text"].as_str().unwrap();
                assert!(txt.contains("pub fn item_1"));
            });
        }
    });

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn mcp_call_context_resolves_per_session_sqlite_policies_and_places_without_env_keys() {
    let base = std::env::temp_dir().join(format!(
        "kite-mcp-sqlite-perms-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let ws_a = base.join("ws-alpha");
    let ws_b = base.join("ws-beta");
    let agents_dir = base.join("agents");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::create_dir_all(&agents_dir).unwrap();
    std::fs::write(ws_a.join("alpha.rs"), "pub fn alpha_only() {}\n").unwrap();
    std::fs::write(ws_b.join("beta.rs"), "pub fn beta_only() {}\n").unwrap();

    let db_path = base.join("kite.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE workspaces (
                id TEXT PRIMARY KEY,
                display_name TEXT NOT NULL,
                folder_path TEXT NOT NULL
            );
            CREATE TABLE agents (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                engine TEXT NOT NULL,
                allow_agent_scheduling INTEGER,
                allow_agent_messaging INTEGER,
                place_display_names TEXT NOT NULL DEFAULT '[]',
                disabled_plugin_ids TEXT NOT NULL DEFAULT '[]'
            );
            CREATE TABLE agent_autonomy_config (
                agent_id TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                updated_at_unix_ms INTEGER NOT NULL
            );
            CREATE TABLE threads (
                id TEXT PRIMARY KEY,
                data TEXT NOT NULL
            );",
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3), (?4, ?5, ?6)",
            rusqlite::params![
                "ws-a-id",
                "AlphaPlace",
                ws_a.to_string_lossy().to_string(),
                "ws-b-id",
                "BetaPlace",
                ws_b.to_string_lossy().to_string(),
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agents (id, name, engine, allow_agent_scheduling, allow_agent_messaging, place_display_names, disabled_plugin_ids)
             VALUES (?1, 'AgentA', 'antigravity', 0, 1, ?2, ?3),
                    (?4, 'AgentB', 'antigravity', 1, 0, ?5, ?6)",
            rusqlite::params![
                "agent-alpha",
                json!(["AlphaPlace"]).to_string(),
                json!(["diff"]).to_string(),
                "agent-beta",
                json!(["BetaPlace"]).to_string(),
                json!([]).to_string(),
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms)
             VALUES (?1, ?2, 1000), (?3, ?4, 1000)",
            rusqlite::params![
                "agent-alpha",
                json!({ "toolPolicies": { "tasks": "deny", "ctx": "allow" } }).to_string(),
                "agent-beta",
                json!({ "toolPolicies": { "tasks": "allow", "ctx": "allow" } }).to_string(),
            ],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO threads (id, data) VALUES (?1, ?2), (?3, ?4)",
            rusqlite::params![
                "thread-alpha",
                json!({
                    "id": "thread-alpha",
                    "profileId": "agent-alpha",
                    "workspaceId": "ws-a-id"
                })
                .to_string(),
                "thread-beta",
                json!({
                    "id": "thread-beta",
                    "profileId": "agent-beta",
                    "workspaceId": "ws-b-id"
                })
                .to_string(),
            ],
        )
        .unwrap();
    }

    let noop_runner = |_: &[String]| (0, r#"{"ok":true}"#.to_string());
    // Sibling 1 resolved via thread session_id -> profileId = agent-alpha
    let ctx_alpha = McpCallContext {
        session_id: Some("thread-alpha".to_string()),
        multiplexed: true,
        ..Default::default()
    };
    // Denied tool family ("tasks") + disabled plugin ("diff") + scheduling disabled ("kite_routine")
    let denied_tasks = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": { "name": "kite_tasks", "arguments": { "action": "list" } }
        }),
        &ctx_alpha,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(denied_tasks["result"]["isError"], true);

    let denied_diff = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": { "name": "kite_diff", "arguments": { "action": "status" } }
        }),
        &ctx_alpha,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(denied_diff["result"]["isError"], true);

    // Authorized root ws_a succeeds; outside path ws_b/beta.rs is rejected fail-closed!
    let allowed_read = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "kite_read_slices",
                "arguments": { "lineRanges": ["alpha.rs:1-1"] }
            }
        }),
        &ctx_alpha,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(allowed_read["result"]["isError"], false);
    assert!(allowed_read["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("alpha_only"));

    let rejected_outside = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 4,
            "method": "tools/call",
            "params": {
                "name": "kite_read_slices",
                "arguments": {
                    "lineRanges": [format!("{}:1-1", ws_b.join("beta.rs").display())]
                }
            }
        }),
        &ctx_alpha,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(rejected_outside["result"]["isError"], true);
    assert!(rejected_outside["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Path rejected"));

    // Sibling 2 resolved via explicit ctx.agent_id = agent-beta can access ws_b and kite_tasks,
    // and tool_subset filters tools/list cleanly.
    let ctx_beta = McpCallContext {
        session_id: Some("thread-beta".to_string()),
        agent_id: Some("agent-beta".to_string()),
        multiplexed: true,
        tool_subset: Some(vec!["kite_read_slices".to_string(), "kite_tasks".to_string()]),
        ..Default::default()
    };
    let beta_list = handle_jsonrpc_message_with_context_at(
        &json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/list", "params": {} }),
        &ctx_beta,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    let tool_names: Vec<&str> = beta_list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert_eq!(tool_names, vec!["kite_tasks", "kite_read_slices"]);

    let beta_tasks = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 6,
            "method": "tools/call",
            "params": { "name": "kite_tasks", "arguments": { "action": "list" } }
        }),
        &ctx_beta,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(beta_tasks["result"]["isError"], false);

    let beta_read = handle_jsonrpc_message_with_context_at(
        &json!({
            "jsonrpc": "2.0",
            "id": 7,
            "method": "tools/call",
            "params": {
                "name": "kite_read_slices",
                "arguments": { "lineRanges": ["beta.rs:1-1"] }
            }
        }),
        &ctx_beta,
        Some(&db_path),
        Some(&agents_dir),
        &noop_runner,
    )
    .unwrap();
    assert_eq!(beta_read["result"]["isError"], false);
    assert!(beta_read["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("beta_only"));

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn tool_subset_for_role_scopes_readonly_roles_and_leaves_general_roles_unrestricted() {
    for role in [
        "research",
        " Research ",
        "RESEARCHER",
        "review",
        "Reviewer",
        "verifier",
        "  VERIFIER  ",
        "readonly",
        "read-only",
        "read_only",
    ] {
        let subset = tool_subset_for_role(role).expect("expected read-only subset");
        assert!(subset.contains(&"kite_ctx"));
        assert!(subset.contains(&"kite_batch_search"));
        assert!(subset.contains(&"kite_outline"));
        assert!(subset.contains(&"kite_read_slices"));
        assert!(subset.contains(&"kite_run_checks"));
        assert!(subset.contains(&"kite_diff"));
        assert!(subset.contains(&"kite_memory"));
        assert!(!subset.contains(&"kite_subagent_run"));
        assert!(!subset.contains(&"kite_subagent_send"));
        assert!(!subset.contains(&"kite_swarm"));
        assert!(!subset.contains(&"kite_tasks"));
        assert!(!subset.contains(&"kite_routine"));
        assert!(!subset.contains(&"kite_teammate"));
    }

    for role in ["worker", "coordinator", "writer", "general", "Fast Executor", ""] {
        assert_eq!(tool_subset_for_role(role), None, "role={role}");
    }
}

#[test]
fn role_scoped_tools_list_and_tools_call_fail_closed_for_disallowed_tools() {
    let perms = ToolPermissions::default();
    let runner_calls = std::sync::atomic::AtomicUsize::new(0);
    let counting_runner = |_argv: &[String]| {
        runner_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        (0, "ok".to_string())
    };

    // 1. Unrestricted "worker" / "" role preserves the full baseline tool set in tools/list.
    let baseline_names: Vec<String> = tool_definitions_for(&perms)
        .into_iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
        .collect();
    for unrestricted in ["worker", ""] {
        let ctx = McpCallContext::for_role(unrestricted);
        let list_resp = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
            &perms,
            &ctx,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        let names: Vec<String> = list_resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert_eq!(names, baseline_names);
        assert!(names.iter().any(|n| n == "kite_subagent_run"));
        assert!(names.iter().any(|n| n == "kite_swarm"));
        assert!(names.iter().any(|n| n == "kite_tasks"));
    }

    // 2. Role-scoped "research" / "reviewer" exposes only the 7 read-only tools in tools/list.
    for scoped_role in ["research", "reviewer"] {
        let ctx = McpCallContext::for_role(scoped_role);
        let list_resp = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
            &perms,
            &ctx,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        let names: Vec<&str> = list_resp["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(
            names,
            vec![
                "kite_memory",
                "kite_skill",
                "kite_ctx",
                "kite_diff",
                "kite_batch_search",
                "kite_outline",
                "kite_read_slices",
                "kite_run_checks",
                "kite_web_fetch",
            ],
            "unexpected tools/list for role={scoped_role}"
        );

        // Read-only role blocks mutating kite_skill action='create'.
        let readonly_skill_create = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 30,
                "method": "tools/call",
                "params": {
                    "name": "kite_skill",
                    "arguments": { "action": "create", "id": "ro-test", "content": "---\nname: X\n---\nbody\n" }
                }
            }),
            &perms,
            &ctx,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        assert_eq!(readonly_skill_create["result"]["isError"], true);

        // Learning curator exposes ONLY kite_skill + kite_memory and is NOT forced read-only.
        let curator_ctx = McpCallContext::for_role("learning-curator");
        assert!(curator_ctx.allow_learning_mutations);
        let curator_list = handle_jsonrpc_message_with_permissions_and_context(
            &json!({ "jsonrpc": "2.0", "id": 31, "method": "tools/list", "params": {} }),
            &perms,
            &curator_ctx,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        let curator_names: Vec<&str> = curator_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert_eq!(curator_names, vec!["kite_memory", "kite_skill"]);

        // 3. Fail-closed tools/call rejection for disallowed mutating/orchestration tools.
        let calls_before = runner_calls.load(std::sync::atomic::Ordering::SeqCst);
        for forbidden in ["kite_subagent_run", "kite_swarm", "kite_tasks", "kite_browser"] {
            let call_resp = handle_jsonrpc_message_with_permissions_and_context(
                &json!({
                    "jsonrpc": "2.0",
                    "id": 3,
                    "method": "tools/call",
                    "params": {
                        "name": forbidden,
                        "arguments": {}
                    }
                }),
                &perms,
                &ctx,
                None,
                None,
                &counting_runner,
            )
            .unwrap();
            assert_eq!(call_resp["result"]["isError"], true);
            let msg = call_resp["result"]["content"][0]["text"]
                .as_str()
                .unwrap_or("");
            assert!(
                msg.contains("Permission denied") && msg.contains(forbidden),
                "expected fail-closed subset rejection for {forbidden}, got: {msg}"
            );
        }
        assert_eq!(
            runner_calls.load(std::sync::atomic::Ordering::SeqCst),
            calls_before,
            "forbidden tools must fail closed before invoking runner"
        );

        // 4. Allowed read-only tool call succeeds through the subset gate.
        let allowed_call = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "kite_diff",
                    "arguments": { "action": "status" }
                }
            }),
            &perms,
            &ctx,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        assert_eq!(allowed_call["result"]["isError"], false);
        assert_eq!(allowed_call["result"]["content"][0]["text"], "ok");
    }
    assert_eq!(runner_calls.load(std::sync::atomic::Ordering::SeqCst), 2);
}

#[test]
fn fail_closed_places_blocks_stripped_agent_without_sqlite_record_but_allows_plain_thread() {
    let dir = std::env::temp_dir().join(format!(
        "kite-mcp-fail-closed-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db_path = dir.join("kite.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        conn.execute_batch(
            "CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT, place_display_names TEXT, disabled_plugins TEXT);
             CREATE TABLE agent_autonomy_config (agent_id TEXT PRIMARY KEY, data TEXT, updated_at_unix_ms INTEGER);
             CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT);",
        )
        .unwrap();
    }

    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let prev_roots = std::env::var("KITE_AUTHORIZED_ROOTS").ok();
    let prev_agent = std::env::var("KITE_AGENT_ID").ok();
    std::env::remove_var("KITE_AUTHORIZED_ROOTS");
    std::env::remove_var("KITE_AGENT_ID");

    let agent_ctx = McpCallContext {
        agent_id: Some("missing-agent-id".to_string()),
        multiplexed: true,
        ..Default::default()
    };
    let agent_perms = ToolPermissions::from_env_and_context_at(
        &agent_ctx,
        Some(&db_path),
        Some(&dir),
    );
    assert!(agent_perms.fail_closed_places);
    let denied = agent_perms
        .validate_path_against_places("src/lib.rs")
        .expect_err("explicit agent without SQLite Places metadata must fail closed");
    assert!(denied.contains("unable to verify authorized agent Places"));

    let plain_ctx = McpCallContext {
        agent_id: None,
        multiplexed: true,
        ..Default::default()
    };
    let plain_perms = ToolPermissions::from_env_and_context_at(
        &plain_ctx,
        Some(&db_path),
        Some(&dir),
    );
    assert!(!plain_perms.fail_closed_places);
    assert!(plain_perms.validate_path_against_places("src/lib.rs").is_ok());

    if let Some(v) = prev_roots {
        std::env::set_var("KITE_AUTHORIZED_ROOTS", v);
    }
    if let Some(v) = prev_agent {
        std::env::set_var("KITE_AGENT_ID", v);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn swarm_readonly_specialist_roles_exclude_standalone_kite_swarm_but_allow_board_actions_for_swarm_members() {
    for role in [
        "tracker",
        "researcher",
        "architect",
        "analyst",
        "sentinel",
        "security",
        "perf",
        "watcher",
        "monitor",
        "narrator",
    ] {
        let subset = tool_subset_for_role(role).expect("read-only specialist subset");
        assert!(
            !subset.contains(&"kite_swarm"),
            "standalone {role} must exclude kite_swarm"
        );
        assert!(subset.contains(&"kite_batch_search"));
    }

    for writable_role in ["hunter", "frontend", "backend", "debugger", "refactorer", "tester", "docs", "scout"] {
        assert_eq!(tool_subset_for_role(writable_role), None, "role={writable_role}");
    }

    let perms = ToolPermissions::default();
    let runner_calls = std::sync::atomic::AtomicUsize::new(0);
    let counting_runner = |_argv: &[String]| {
        runner_calls.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        (0, "ok".to_string())
    };

    // Standalone tracker cannot see or call kite_swarm.
    let standalone_tracker = McpCallContext::for_role("tracker");
    let standalone_list = handle_jsonrpc_message_with_permissions_and_context(
        &json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list", "params": {} }),
        &perms,
        &standalone_tracker,
        None,
        None,
        &counting_runner,
    )
    .unwrap();
    let standalone_names: Vec<&str> = standalone_list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(!standalone_names.contains(&"kite_swarm"));

    // Swarm-member tracker gets kite_swarm in tools/list, allows board actions, blocks mutations.
    let mut swarm_tracker = McpCallContext::for_role("tracker");
    swarm_tracker.swarm_member = Some("tracker-1".to_string());
    let swarm_list = handle_jsonrpc_message_with_permissions_and_context(
        &json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {} }),
        &perms,
        &swarm_tracker,
        None,
        None,
        &counting_runner,
    )
    .unwrap();
    let swarm_names: Vec<&str> = swarm_list["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|t| t["name"].as_str())
        .collect();
    assert!(swarm_names.contains(&"kite_swarm"));
    assert!(!swarm_names.contains(&"kite_subagent_run"));

    let post_ok = handle_jsonrpc_message_with_permissions_and_context(
        &json!({
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "post", "message": "@coordinator [done] mapped" }
            }
        }),
        &perms,
        &swarm_tracker,
        None,
        None,
        &counting_runner,
    )
    .unwrap();
    assert_eq!(post_ok["result"]["isError"], false);
    assert_eq!(runner_calls.load(std::sync::atomic::Ordering::SeqCst), 1);

    for forbidden_action in ["add", "kill", "title", "merge"] {
        let denied = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 4,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": { "action": forbidden_action, "name": "x", "brief": "y", "title": "z" }
                }
            }),
            &perms,
            &swarm_tracker,
            None,
            None,
            &counting_runner,
        )
        .unwrap();
        assert_eq!(denied["result"]["isError"], true, "action={forbidden_action}");
        let msg = denied["result"]["content"][0]["text"].as_str().unwrap_or("");
        assert!(
            msg.contains("read-only Swarm worker"),
            "expected read-only Swarm worker denial for {forbidden_action}, got: {msg}"
        );
    }
    assert_eq!(
        runner_calls.load(std::sync::atomic::Ordering::SeqCst),
        1,
        "disallowed swarm actions must fail closed before invoking runner"
    );
}

#[test]
fn kite_swarm_parallel_members_fork_wait_barrier_merge_and_analytics_argv() {
    let recorded: std::sync::Mutex<Vec<Vec<String>>> = std::sync::Mutex::new(Vec::new());
    let active_threads = std::sync::atomic::AtomicUsize::new(0);
    let max_concurrent = std::sync::atomic::AtomicUsize::new(0);

    let sync_runner = |argv: &[String]| -> (i32, String) {
        let cur = active_threads.fetch_add(1, std::sync::atomic::Ordering::SeqCst) + 1;
        let mut prev = max_concurrent.load(std::sync::atomic::Ordering::SeqCst);
        while cur > prev {
            match max_concurrent.compare_exchange_weak(
                prev,
                cur,
                std::sync::atomic::Ordering::SeqCst,
                std::sync::atomic::Ordering::SeqCst,
            ) {
                Ok(_) => break,
                Err(actual) => prev = actual,
            }
        }
        if argv.get(2).map(String::as_str) == Some("swarm")
            && argv.get(3).map(String::as_str) == Some("add")
        {
            std::thread::sleep(std::time::Duration::from_millis(25));
        }
        recorded.lock().unwrap().push(argv.to_vec());
        let name = argv
            .windows(2)
            .find(|w| w[0] == "--name")
            .map(|w| w[1].clone())
            .unwrap_or_else(|| "ok".to_string());
        active_threads.fetch_sub(1, std::sync::atomic::Ordering::SeqCst);
        (0, format!("spawned:{name}"))
    };

    let ctx = McpCallContext::default();
    let batch_resp = handle_jsonrpc_message_with_context_sync(
        &json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": {
                    "action": "add",
                    "fork": "coordinator",
                    "members": [
                        { "name": "alpha", "role": "tracker", "brief": "Map alpha" },
                        { "name": "beta", "role": "hunter", "fork": "alpha", "brief": "Edit beta" },
                        { "name": "gamma", "role": "sentinel", "brief": "Verify gamma" }
                    ]
                }
            }
        }),
        &ctx,
        &sync_runner,
    )
    .unwrap();
    assert_eq!(batch_resp["result"]["isError"], false);
    assert_eq!(
        batch_resp["result"]["content"][0]["text"],
        "spawned:alpha\nspawned:beta\nspawned:gamma"
    );
    assert!(
        max_concurrent.load(std::sync::atomic::Ordering::SeqCst) >= 2,
        "expected concurrent execution of members[] batch"
    );

    let wait_resp = handle_jsonrpc_message_with_context_sync(
        &json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": {
                    "action": "wait",
                    "since": 5,
                    "wait_for": ["alpha", "@beta"],
                    "until": "all_settled",
                    "channel": "backend",
                    "timeout_ms": 20000
                }
            }
        }),
        &ctx,
        &sync_runner,
    )
    .unwrap();
    assert_eq!(wait_resp["result"]["isError"], false);

    let merge_resp = handle_jsonrpc_message_with_context_sync(
        &json!({
            "jsonrpc": "2.0",
            "id": 12,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "merge", "name": "beta" }
            }
        }),
        &ctx,
        &sync_runner,
    )
    .unwrap();
    assert_eq!(merge_resp["result"]["isError"], false);

    let merge_keep_resp = handle_jsonrpc_message_with_context_sync(
        &json!({
            "jsonrpc": "2.0",
            "id": 121,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "merge", "name": "alpha", "cleanup": false }
            }
        }),
        &ctx,
        &sync_runner,
    )
    .unwrap();
    assert_eq!(merge_keep_resp["result"]["isError"], false);

    let analytics_resp = handle_jsonrpc_message_with_context_sync(
        &json!({
            "jsonrpc": "2.0",
            "id": 13,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "analytics", "min_count": 3, "json": true }
            }
        }),
        &ctx,
        &sync_runner,
    )
    .unwrap();
    assert_eq!(analytics_resp["result"]["isError"], false);

    let calls = recorded.lock().unwrap();
    let beta_add = calls
        .iter()
        .find(|a| a.windows(2).any(|w| w == ["--name", "beta"]))
        .expect("beta add argv");
    assert!(beta_add.windows(2).any(|w| w == ["--fork", "alpha"]));
    let alpha_add = calls
        .iter()
        .find(|a| a.windows(2).any(|w| w == ["--name", "alpha"]))
        .expect("alpha add argv");
    assert!(alpha_add.windows(2).any(|w| w == ["--fork", "coordinator"]));

    let wait_call = calls
        .iter()
        .find(|a| a.get(3).map(String::as_str) == Some("wait"))
        .expect("wait call");
    assert!(wait_call.windows(2).any(|w| w == ["--wait-for", "alpha,beta"]));
    assert!(wait_call.windows(2).any(|w| w == ["--until", "all_settled"]));
    assert!(wait_call.windows(2).any(|w| w == ["--channel", "backend"]));

    let merge_call = calls
        .iter()
        .find(|a| {
            a.get(3).map(String::as_str) == Some("merge")
                && a.windows(2).any(|w| w == ["--name", "beta"])
        })
        .expect("merge call");
    assert!(merge_call.contains(&"--cleanup".to_string()));

    let merge_keep_call = calls
        .iter()
        .find(|a| {
            a.get(3).map(String::as_str) == Some("merge")
                && a.windows(2).any(|w| w == ["--name", "alpha"])
        })
        .expect("merge keep call");
    assert!(merge_keep_call.contains(&"--no-cleanup".to_string()));

    let analytics_call = calls
        .iter()
        .find(|a| a.get(3).map(String::as_str) == Some("analytics"))
        .expect("analytics call");
    assert!(analytics_call.windows(2).any(|w| w == ["--min-count", "3"]));
    assert!(analytics_call.contains(&"--json".to_string()));
}

#[test]
fn kite_tasks_schema_and_argv_forward_project_and_odd_path() {
    let defs = tool_definitions();
    let tasks_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_tasks"))
        .expect("kite_tasks tool registered");
    let props = tasks_def["inputSchema"]["properties"].as_object().unwrap();
    assert!(props.contains_key("project"));
    assert!(props.contains_key("odd_path"));

    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, r#"{"ok":true,"textOut":"done"}"#.to_string())
    };

    let list_res = call_tool_with(
        "kite_tasks",
        &json!({
            "action": "list",
            "state": "To Do",
            "project": "proj-kite",
            "odd_path": "odd/tasks/roadmap.md",
            "limit": 10
        }),
        &runner,
    );
    assert_eq!(list_res["isError"], false);

    let create_res = call_tool_with(
        "kite_tasks",
        &json!({
            "action": "create",
            "title": "Wire project roadmap",
            "project": "proj-kite",
            "odd_path": "odd/tasks/roadmap.md"
        }),
        &runner,
    );
    assert_eq!(create_res["isError"], false);

    let update_res = call_tool_with(
        "kite_tasks",
        &json!({
            "action": "update",
            "id": "KITE-10",
            "project": "proj-kite",
            "odd_path": "odd/tasks/roadmap-v2.md"
        }),
        &runner,
    );
    assert_eq!(update_res["isError"], false);

    let calls = recorded.borrow();
    assert!(calls[0].windows(2).any(|w| w == ["--project", "proj-kite"]));
    assert!(calls[0]
        .windows(2)
        .any(|w| w == ["--odd-path", "odd/tasks/roadmap.md"]));
    assert!(calls[1].windows(2).any(|w| w == ["--project", "proj-kite"]));
    assert!(calls[1]
        .windows(2)
        .any(|w| w == ["--odd-path", "odd/tasks/roadmap.md"]));
    assert!(calls[2].windows(2).any(|w| w == ["--project", "proj-kite"]));
    assert!(calls[2]
        .windows(2)
        .any(|w| w == ["--odd-path", "odd/tasks/roadmap-v2.md"]));
}

#[test]
fn kite_memory_project_schema_actions_and_policy_gates() {
    let defs = tool_definitions();
    let mem_def = defs
        .iter()
        .find(|d| d.get("name").and_then(Value::as_str) == Some("kite_memory"))
        .expect("kite_memory registered");
    let props = mem_def["inputSchema"]["properties"].as_object().unwrap();

    let targets = props["target"]["enum"].as_array().unwrap();
    for t in ["agent", "user", "project"] {
        assert!(targets.iter().any(|v| v.as_str() == Some(t)), "missing target {t}");
    }

    let actions = props["action"]["enum"].as_array().unwrap();
    for act in [
        "save_observation",
        "search_project",
        "get_observation",
        "project_context",
        "relate",
        "pin",
        "review_queue",
        "mark_reviewed",
        "session_summary",
    ] {
        assert!(
            actions.iter().any(|v| v.as_str() == Some(act)),
            "missing kite_memory action {act}"
        );
    }

    for prop in [
        "project_key",
        "title",
        "obs_type",
        "topic_key",
        "source_ref",
        "source_id",
        "target_id",
        "relation",
        "reason",
        "evidence",
        "id",
        "pinned",
        "include_superseded",
        "max_chars",
        "session_id",
    ] {
        assert!(props.contains_key(prop), "missing kite_memory prop {prop}");
    }

    // Round-trip all project memory actions against an isolated in-memory ContextEngine
    let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
    let pm = engine.project_memory();
    let pk = "kite-mcp-pm-test";

    let obs1 = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Legacy JSON Store",
            "content": "Initial prototype persisted JSON",
            "obs_type": "architecture",
            "topic_key": "storage/legacy"
        }),
        pk,
        Some("product-owner"),
        Some("sess-1"),
    )
    .unwrap();
    let id1 = obs1["observation"]["id"].as_i64().unwrap();

    let obs2 = execute_kite_memory_project_action(
        pm,
        "add",
        &json!({
            "target": "project",
            "text": "Migrated storage to SQLite FTS5",
            "obs_type": "decision"
        }),
        pk,
        Some("product-owner"),
        Some("sess-1"),
    )
    .unwrap();
    let id2 = obs2["observation"]["id"].as_i64().unwrap();

    let rel = execute_kite_memory_project_action(
        pm,
        "relate",
        &json!({
            "source_id": id2,
            "target_id": id1,
            "relation": "supersedes",
            "reason": "Replaced legacy JSON",
            "evidence": "schema v6"
        }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(rel["relation"], "supersedes");

    let found = execute_kite_memory_project_action(
        pm,
        "search_project",
        &json!({ "query": "SQLite", "include_superseded": false, "limit": 10 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(found["count"], 1);
    assert_eq!(found["observations"][0]["id"], id2);

    let detail = execute_kite_memory_project_action(
        pm,
        "get_observation",
        &json!({ "id": id2 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(detail["observation"]["id"], id2);

    let pinned = execute_kite_memory_project_action(
        pm,
        "pin",
        &json!({ "id": id2, "pinned": true }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(pinned["pinned"], true);

    let ctx_digest = execute_kite_memory_project_action(
        pm,
        "project_context",
        &json!({ "max_chars": 2000 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert!(ctx_digest["markdown"]
        .as_str()
        .unwrap()
        .contains("Migrated storage to SQLite FTS5"));

    engine
        .store()
        .with_conn(|conn| {
            conn.execute(
                "UPDATE pm_observations SET review_after = 1, status = 'needs_review' WHERE id = ?1",
                rusqlite::params![id2],
            )?;
            Ok(())
        })
        .unwrap();
    let rq = execute_kite_memory_project_action(
        pm,
        "review_queue",
        &json!({ "limit": 10 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(rq["count"], 1);

    let mr = execute_kite_memory_project_action(
        pm,
        "mark_reviewed",
        &json!({ "id": id2 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(mr["ok"], true);

    let sess = execute_kite_memory_project_action(
        pm,
        "session_summary",
        &json!({
            "session_id": "sess-1",
            "title": "Planning Checkpoint",
            "content": "Completed storage decision"
        }),
        pk,
        Some("product-owner"),
        Some("sess-1"),
    )
    .unwrap();
    assert_eq!(sess["sessionId"], "sess-1");

    // Read-only role blocks mutating memory and project memory actions fail-closed (even outside a swarm)
    let ro_ctx = McpCallContext::for_role("reviewer");
    let noop_runner = |_: &[String]| (0, "{}".to_string());
    for (mut_act, target_val) in [
        ("add", "agent"),
        ("add", "project"),
        ("forget_fact", "agent"),
        ("write_topic", "agent"),
        ("save_observation", "project"),
        ("relate", "project"),
        ("pin", "project"),
        ("mark_reviewed", "project"),
        ("session_summary", "project"),
    ] {
        let resp = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 99,
                "method": "tools/call",
                "params": {
                    "name": "kite_memory",
                    "arguments": {
                        "action": mut_act,
                        "target": target_val,
                        "text": "blocked",
                        "content": "blocked"
                    }
                }
            }),
            &ToolPermissions::default(),
            &ro_ctx,
            None,
            None,
            &noop_runner,
        )
        .unwrap();
        assert_eq!(resp["result"]["isError"], true, "expected {mut_act} ({target_val}) to fail closed for read-only role");
        assert!(resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Permission denied"));
    }

    // `ask` policy without an active thread fails closed on mutating project memory actions
    let ask_perms = ToolPermissions {
        agent_id: Some("ag-mem-ask".to_string()),
        tool_policies: std::collections::HashMap::from([("memory".into(), "ask".into())]),
        ..ToolPermissions::default()
    };
    let ask_resp = handle_jsonrpc_message_with_permissions_and_context(
        &json!({
            "jsonrpc": "2.0",
            "id": 100,
            "method": "tools/call",
            "params": {
                "name": "kite_memory",
                "arguments": { "action": "save_observation", "title": "T", "content": "C" }
            }
        }),
        &ask_perms,
        &McpCallContext::default(),
        None,
        None,
        &noop_runner,
    )
    .unwrap();
    assert_eq!(ask_resp["result"]["isError"], true);
    assert!(ask_resp["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("Policy denied"));
}

#[test]
fn project_memory_enforces_cross_project_isolation_places_slug_normalization_readonly_subsets_and_disabled_ctx() {
    let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
    let pm = engine.project_memory();
    let pk_a = "proj-alpha";
    let pk_b = "proj-beta";

    let obs_a = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({ "title": "Alpha Secret", "content": "Belongs to alpha" }),
        pk_a,
        None,
        None,
    )
    .unwrap();
    let id_a = obs_a["observation"]["id"].as_i64().unwrap();

    let obs_b = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({ "title": "Beta Secret", "content": "Belongs to beta" }),
        pk_b,
        None,
        None,
    )
    .unwrap();
    let id_b = obs_b["observation"]["id"].as_i64().unwrap();

    // Cross-project ID tampering fails closed on get, pin, mark_reviewed, and relate
    assert!(execute_kite_memory_project_action(
        pm,
        "get_observation",
        &json!({ "id": id_a }),
        pk_b,
        None,
        None,
    )
    .is_err());
    assert!(execute_kite_memory_project_action(
        pm,
        "pin",
        &json!({ "id": id_a, "pinned": true }),
        pk_b,
        None,
        None,
    )
    .is_err());
    assert!(execute_kite_memory_project_action(
        pm,
        "mark_reviewed",
        &json!({ "id": id_a }),
        pk_b,
        None,
        None,
    )
    .is_err());
    assert!(execute_kite_memory_project_action(
        pm,
        "relate",
        &json!({ "source_id": id_a, "target_id": id_b, "relation": "related" }),
        pk_a,
        None,
        None,
    )
    .is_err());

    // Project key normalization + authorized_roots validation
    let base = std::env::temp_dir().join(format!(
        "kite-mcp-pk-places-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let root_alpha = base.join("Alpha Repo");
    let root_outside = base.join("Outside Repo");
    std::fs::create_dir_all(&root_alpha).unwrap();
    std::fs::create_dir_all(&root_outside).unwrap();

    let perms_places = ToolPermissions {
        authorized_roots: vec![root_alpha.clone()],
        ..ToolPermissions::default()
    };
    let ctx_default = McpCallContext::default();
    assert_eq!(
        resolve_mcp_project_key(
            &json!({ "project_key": "  Alpha Repo / V2  " }),
            &ToolPermissions::default(),
            &ctx_default,
        ),
        "alpha-repo-v2"
    );
    assert_eq!(
        resolve_mcp_project_key_checked(
            &json!({ "project_key": "Alpha Repo" }),
            &perms_places,
            &ctx_default,
        )
        .unwrap(),
        "alpha-repo"
    );
    assert!(resolve_mcp_project_key_checked(
        &json!({ "project_key": "outside-repo" }),
        &perms_places,
        &ctx_default,
    )
    .is_err());
    assert!(resolve_mcp_project_key_checked(
        &json!({ "cwd": root_outside.to_string_lossy().to_string() }),
        &perms_places,
        &ctx_default,
    )
    .is_err());

    // Disabled kite-ctx / ctx plugin blocks project memory, while agent-local memory remains allowed
    let mut disabled_ctx_perms = ToolPermissions::default();
    disabled_ctx_perms.disabled_plugins.push("kite-ctx".to_string());
    let err_pm = disabled_ctx_perms
        .check_call_permissions(
            "kite_memory",
            &json!({ "action": "search_project", "query": "test" }),
        )
        .unwrap_err();
    assert!(err_pm.contains("kite-ctx"), "got: {err_pm}");
    let err_target = disabled_ctx_perms
        .check_call_permissions(
            "kite_memory",
            &json!({ "action": "read", "target": "project" }),
        )
        .unwrap_err();
    assert!(err_target.contains("kite-ctx"), "got: {err_target}");
    assert!(disabled_ctx_perms
        .check_call_permissions(
            "kite_memory",
            &json!({ "action": "read", "target": "agent" }),
        )
        .is_ok());

    // Narrow read-only explicit subset ["kite_memory", "kite_ctx"] blocks mutations (ctx.tool_subset and KITE_MCP_TOOLS)
    let narrow_ctx = McpCallContext {
        tool_subset: Some(vec!["kite_memory".to_string(), "kite_ctx".to_string()]),
        ..Default::default()
    };
    let eff_narrow = effective_tool_subset_with_kind(&narrow_ctx);
    assert!(eff_narrow.is_readonly_role);
    let noop_runner = |_: &[String]| (0, "{}".to_string());
    let denied_narrow = handle_jsonrpc_message_with_permissions_and_context(
        &json!({
            "jsonrpc": "2.0",
            "id": 201,
            "method": "tools/call",
            "params": {
                "name": "kite_memory",
                "arguments": { "action": "save_observation", "title": "T", "content": "C" }
            }
        }),
        &ToolPermissions::default(),
        &narrow_ctx,
        None,
        None,
        &noop_runner,
    )
    .unwrap();
    assert_eq!(denied_narrow["result"]["isError"], true);
    assert!(denied_narrow["result"]["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("read-only role"));
    assert!(check_http_mcp_tool_call_allowed(
        "kite_memory",
        &json!({ "action": "save_observation" }),
        &narrow_ctx,
    )
    .is_err());

    static ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _env_guard = ENV_LOCK.lock().unwrap_or_else(|p| p.into_inner());
    let prev_tools = std::env::var("KITE_MCP_TOOLS").ok();
    let prev_role = std::env::var("KITE_SUBAGENT_ROLE").ok();
    std::env::remove_var("KITE_SUBAGENT_ROLE");
    std::env::set_var("KITE_MCP_TOOLS", "kite_memory,kite_ctx");
    let env_eff = effective_tool_subset_with_kind(&McpCallContext::default());
    assert!(env_eff.is_readonly_role);
    match prev_tools {
        Some(v) => std::env::set_var("KITE_MCP_TOOLS", v),
        None => std::env::remove_var("KITE_MCP_TOOLS"),
    }
    if let Some(v) = prev_role {
        std::env::set_var("KITE_SUBAGENT_ROLE", v);
    }
    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn kite_thread_watch_teammate_watch_and_kite_bg_task_schemas_and_argv() {
    let defs = tool_definitions();

    // 1. kite_thread schema exposes watch/unwatch + watch options while retaining subtask prohibition.
    let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
    let thread_actions = thread_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    for act in ["list", "search", "read", "launch", "watch", "unwatch"] {
        assert!(
            thread_actions.iter().any(|v| v == act),
            "kite_thread missing action `{act}`"
        );
    }
    for prop in ["watch", "wake_policy", "batch_group", "label", "target"] {
        assert!(
            thread_def["inputSchema"]["properties"].get(prop).is_some(),
            "kite_thread schema missing `{prop}`"
        );
    }

    // 2. kite_teammate schema exposes optional watch flag.
    let tm_def = defs.iter().find(|t| t["name"] == "kite_teammate").unwrap();
    assert!(tm_def["inputSchema"]["properties"].get("watch").is_some());

    // 3. kite_bg_task schema exposes all 7 actions and expected properties.
    let bg_def = defs.iter().find(|t| t["name"] == "kite_bg_task").unwrap();
    let bg_actions = bg_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    for act in ["run", "list", "read", "write", "stop", "watch", "unwatch"] {
        assert!(
            bg_actions.iter().any(|v| v == act),
            "kite_bg_task missing action `{act}`"
        );
    }
    for prop in [
        "action",
        "command",
        "cwd",
        "label",
        "task_id",
        "input",
        "wait_for",
        "wait_ms",
        "timeout_ms",
        "target",
        "wake_policy",
        "batch_group",
        "scope",
        "max_chars",
        "force",
    ] {
        assert!(
            bg_def["inputSchema"]["properties"].get(prop).is_some(),
            "kite_bg_task schema missing `{prop}`"
        );
    }

    // 4. Permissions & pack disabling for kite_bg_task
    assert_eq!(ToolPermissions::tool_family_for_name("kite_bg_task"), "thread");
    for disabled_pack in ["bg-task", "kite-bg-task", "thread"] {
        let perms = ToolPermissions {
            disabled_plugins: vec![disabled_pack.to_string()],
            ..ToolPermissions::default()
        };
        assert!(
            perms.is_tool_allowed("kite_bg_task").is_err(),
            "kite_bg_task should be blocked when {disabled_pack} is disabled"
        );
    }

    let allowed_root = std::env::temp_dir().join(format!(
        "kite-mcp-bgtask-places-{}",
        uuid::Uuid::new_v4().simple()
    ));
    std::fs::create_dir_all(&allowed_root).unwrap();
    let places_perms = ToolPermissions {
        authorized_roots: vec![allowed_root.clone()],
        ..ToolPermissions::default()
    };
    assert!(places_perms
        .check_call_permissions(
            "kite_bg_task",
            &json!({ "action": "run", "command": "echo hi", "cwd": "../outside" })
        )
        .is_err());
    assert!(places_perms
        .check_call_permissions(
            "kite_bg_task",
            &json!({ "action": "run", "command": "echo hi", "cwd": allowed_root.to_string_lossy().to_string() })
        )
        .is_ok());

    // 5. Argv forwarding for kite_thread, kite_teammate, and kite_bg_task
    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, r#"{"ok":true,"textOut":"ok"}"#.to_string())
    };

    assert_eq!(
        call_tool_with(
            "kite_thread",
            &json!({
                "action": "launch",
                "prompt": "Audit wave",
                "watch": false,
                "wake_policy": "on_all",
                "batch_group": "wave2"
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_thread",
            &json!({
                "action": "watch",
                "thread_id": "th-77",
                "wake_policy": "on_each",
                "batch_group": "g1",
                "label": "Thread 77"
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_thread",
            &json!({ "action": "unwatch", "target": "th-77" }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_teammate",
            &json!({
                "action": "send",
                "target": "agent:po-1",
                "message": "Ping",
                "watch": false
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({
                "action": "run",
                "command": "npm test",
                "cwd": allowed_root.to_string_lossy().to_string(),
                "label": "Tests",
                "wake_policy": "on_all",
                "batch_group": "ci"
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({ "action": "list", "scope": "all" }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({ "action": "read", "task_id": "bg-1", "max_chars": 2048 }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({ "action": "stop", "task_id": "bg-1", "force": true }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({
                "action": "watch",
                "target": "session:term-9",
                "label": "Server",
                "wake_policy": "none",
                "batch_group": "srv"
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({ "action": "unwatch", "target": "bg-1" }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({
                "action": "write",
                "task_id": "bg-1",
                "input": "continue\n",
                "wait_for": "Ready",
                "wait_ms": 150,
                "timeout_ms": 5000,
                "max_chars": 4096
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({
                "action": "run",
                "command": "npm run dev",
                "wait_for": "port:5173",
                "wait_ms": 200,
                "timeout_ms": 8000,
                "max_chars": 2048
            }),
            &runner
        )["isError"],
        false
    );
    assert_eq!(
        call_tool_with(
            "kite_bg_task",
            &json!({
                "action": "read",
                "task_id": "bg-1",
                "wait_for": "Done",
                "wait_ms": 100,
                "timeout_ms": 4000
            }),
            &runner
        )["isError"],
        false
    );

    let calls = recorded.borrow();
    assert_eq!(calls.len(), 13);
    assert!(calls[0].contains(&"--no-watch".to_string()));
    assert!(calls[0].windows(2).any(|w| w == ["--wake-policy", "on_all"]));
    assert!(calls[0].windows(2).any(|w| w == ["--batch-group", "wave2"]));
    assert_eq!(
        calls[1],
        vec![
            "kite", "dispatch", "agent", "thread", "watch", "--thread-id", "th-77",
            "--wake-policy", "on_each", "--batch-group", "g1", "--label", "Thread 77"
        ]
    );
    assert_eq!(
        calls[2],
        vec!["kite", "dispatch", "agent", "thread", "unwatch", "--target", "th-77"]
    );
    assert_eq!(
        calls[3],
        vec![
            "kite", "dispatch", "agent", "teammate", "send", "--target", "agent:po-1",
            "--message", "Ping", "--no-watch"
        ]
    );
    assert_eq!(calls[4][0..6], ["kite", "dispatch", "agent", "bg-task", "run", "--command"]);
    assert!(calls[4].windows(2).any(|w| w == ["--wake-policy", "on_all"]));
    assert!(calls[4].windows(2).any(|w| w == ["--batch-group", "ci"]));
    assert_eq!(
        calls[5],
        vec!["kite", "dispatch", "agent", "bg-task", "list", "--scope", "all"]
    );
    assert_eq!(
        calls[6],
        vec![
            "kite", "dispatch", "agent", "bg-task", "read", "--task-id", "bg-1",
            "--max-chars", "2048"
        ]
    );
    assert_eq!(
        calls[7],
        vec!["kite", "dispatch", "agent", "bg-task", "stop", "--task-id", "bg-1", "--force"]
    );
    assert_eq!(
        calls[8],
        vec![
            "kite", "dispatch", "agent", "bg-task", "watch", "--target", "session:term-9",
            "--label", "Server", "--wake-policy", "none", "--batch-group", "srv"
        ]
    );
    assert_eq!(
        calls[9],
        vec!["kite", "dispatch", "agent", "bg-task", "unwatch", "--target", "bg-1"]
    );
    assert_eq!(
        calls[10],
        vec![
            "kite", "dispatch", "agent", "bg-task", "write", "--task-id", "bg-1",
            "--input", "continue\n", "--wait-for", "Ready", "--wait-ms", "150",
            "--timeout-ms", "5000", "--max-chars", "4096"
        ]
    );
    assert!(calls[11].windows(2).any(|w| w == ["--wait-for", "port:5173"]));
    assert!(calls[11].windows(2).any(|w| w == ["--wait-ms", "200"]));
    assert!(calls[11].windows(2).any(|w| w == ["--timeout-ms", "8000"]));
    assert!(calls[11].windows(2).any(|w| w == ["--max-chars", "2048"]));
    assert!(calls[12].windows(2).any(|w| w == ["--wait-for", "Done"]));
    assert!(calls[12].windows(2).any(|w| w == ["--wait-ms", "100"]));
    assert!(calls[12].windows(2).any(|w| w == ["--timeout-ms", "4000"]));

    assert_eq!(
        call_tool_with("kite_bg_task", &json!({ "action": "run" }), &runner)["isError"],
        true
    );
    assert_eq!(
        call_tool_with("kite_bg_task", &json!({ "action": "write", "task_id": "bg-1" }), &runner)["isError"],
        true
    );
    assert_eq!(
        call_tool_with("kite_thread", &json!({ "action": "watch" }), &runner)["isError"],
        true
    );

    let _ = std::fs::remove_dir_all(&allowed_root);
}

#[test]
fn kite_campaign_enforces_policies_and_workspace_collaboration() {
    let mut denied_perms = ToolPermissions::default();
    denied_perms.agent_id = Some("agent-a".to_string());
    denied_perms.allow_scheduling = true;
    denied_perms
        .tool_policies
        .insert("campaign".to_string(), "deny".to_string());
    let res = call_kite_campaign(
        &json!({ "action": "create", "goal": "Denied test" }),
        &denied_perms,
    );
    assert_eq!(res["isError"], true);
    assert!(res["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("deny"));

    let mut unauth_ws_perms = ToolPermissions::default();
    unauth_ws_perms.agent_id = Some("agent-a".to_string());
    unauth_ws_perms
        .tool_policies
        .insert("campaign".to_string(), "allow".to_string());
    let res_ws = call_kite_campaign(
        &json!({
            "action": "draft_from_roadmap",
            "workspace_id": "ws-nonexistent-unauth"
        }),
        &unauth_ws_perms,
    );
    assert_eq!(res_ws["isError"], true);
    assert!(res_ws["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("not authorized"));

    let res_slices = call_kite_campaign(
        &json!({ "action": "accept_all_ready" }),
        &unauth_ws_perms,
    );
    assert_eq!(res_slices["isError"], true);
    assert!(res_slices["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("requires 'campaign_id'"));

    // P1 Sentinel regression: action='update' must reject cross-workspace reassignment & nested agentId spoofing.
    let res_nested_agent = call_kite_campaign(
        &json!({
            "action": "update",
            "campaign_id": "camp-any",
            "campaign": { "agentId": "other-agent", "name": "Hijack" }
        }),
        &unauth_ws_perms,
    );
    assert_eq!(res_nested_agent["isError"], true);
    assert!(res_nested_agent["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("cannot assign campaign"));

    let res_update_ws = call_kite_campaign(
        &json!({
            "action": "update",
            "campaign_id": "camp-any",
            "campaign": { "workspaceId": "ws-nonexistent-unauth", "name": "Move WS" }
        }),
        &unauth_ws_perms,
    );
    assert_eq!(res_update_ws["isError"], true);
    assert!(res_update_ws["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("not authorized"));
}

#[test]
fn mcp_tool_pruning_omits_settled_tools_keeps_call_live_and_preserves_pinned_tools() {
    struct DbEnvGuard {
        prev: Option<String>,
    }
    impl Drop for DbEnvGuard {
        fn drop(&mut self) {
            match self.prev.as_deref() {
                Some(v) => std::env::set_var(kite_ctx::ENV_DB_PATH, v),
                None => std::env::remove_var(kite_ctx::ENV_DB_PATH),
            }
        }
    }

    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    let _guard = DbEnvGuard { prev };

    let temp_dir = std::env::temp_dir().join(format!(
        "kite-mcp-prune-test-{}-{}",
        std::process::id(),
        kite_ctx::now_unix_secs()
    ));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let db_path = temp_dir.join("ctx.db");
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db_path);

    let engine = kite_ctx::ContextEngine::open(&db_path).unwrap();
    let prune = kite_ctx::tool_prune::ToolPruneStore::new(engine.store().clone());
    let ws_path = temp_dir.to_string_lossy().to_string();
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&temp_dir);

    // Mark a non-pinned tool (`kite_android`) and protected/role-pinned tools as applied.
    for tool_name in [
        "kite_android",
        "kite_swarm",
        "kite_ctx",
        "kite_skill",
        "kite_memory",
    ] {
        prune
            .mark_applied(&repo_key, "kite-dispatch", "default", "mcp", tool_name, 100)
            .unwrap();
    }

    let ctx = McpCallContext {
        workspace_path: Some(ws_path.clone()),
        ..Default::default()
    };
    let perms = ToolPermissions::default();

    // 1. `kite_android` is omitted from tools/list, while role-pinned/protected tools remain immune.
    let defs = tool_definitions_for_context(&perms, &ctx);
    let names: Vec<&str> = defs
        .iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str))
        .collect();
    assert!(!names.contains(&"kite_android"));
    assert!(names.contains(&"kite_swarm"));
    assert!(names.contains(&"kite_ctx"));
    assert!(names.contains(&"kite_skill"));
    assert!(names.contains(&"kite_memory"));

    // 2. Live tools/call on `kite_android` still executes (not denied) and flips status to `kept`.
    let runner = |_argv: &[String]| (0, "ok".to_string());
    let call_res = call_tool_with_permissions_and_context_impl(
        "kite_android",
        &json!({ "action": "status" }),
        &perms,
        &ctx,
        None,
        None,
        McpRunner::Sequential(&runner),
    );
    let call_text = call_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(!call_text.contains("Permission denied"));

    // 3. `kite_android` immediately reappears on the next tools/list.
    let defs_after = tool_definitions_for_context(&perms, &ctx);
    let names_after: Vec<&str> = defs_after
        .iter()
        .filter_map(|t| t.get("name").and_then(Value::as_str))
        .collect();
    assert!(names_after.contains(&"kite_android"));

    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn kite_thread_porting_host_and_routine_campaign_node_id_schemas_and_argv() {
    let defs = tool_definitions();

    let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
    let thread_desc = thread_def["description"].as_str().unwrap_or("");
    assert!(thread_desc.contains("NEVER use action='launch' for subtasks"));
    assert!(thread_desc.contains("transfer"));
    assert!(thread_desc.contains("pull_back"));
    let actions = thread_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap();
    for act in ["list", "search", "read", "launch", "transfer", "pull_back", "watch", "unwatch"] {
        assert!(
            actions.iter().any(|v| v == act),
            "kite_thread missing action `{act}`"
        );
    }
    for prop in [
        "host",
        "include_dirty",
        "port_mode",
        "kickoff_prompt",
        "target_workspace_id",
    ] {
        assert!(
            thread_def["inputSchema"]["properties"].get(prop).is_some(),
            "kite_thread schema missing `{prop}`"
        );
    }

    let routine_def = defs.iter().find(|t| t["name"] == "kite_routine").unwrap();
    assert!(routine_def["inputSchema"]["properties"].get("node_id").is_some());
    let campaign_def = defs.iter().find(|t| t["name"] == "kite_campaign").unwrap();
    assert!(campaign_def["inputSchema"]["properties"].get("node_id").is_some());

    let recorded: RefCell<Vec<Vec<String>>> = RefCell::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.borrow_mut().push(argv.to_vec());
        (0, r#"{"ok":true}"#.to_string())
    };

    // 1. launch with host
    let res_launch = call_tool_with(
        "kite_thread",
        &json!({
            "action": "launch",
            "prompt": "Run Linux check",
            "host": "ubuntu-vps"
        }),
        &runner,
    );
    assert_eq!(res_launch["isError"], false);

    // 2. transfer using explicit thread_id & all porting flags
    let res_transfer = call_tool_with(
        "kite_thread",
        &json!({
            "action": "transfer",
            "thread_id": "thread:th-src-1",
            "host": "node-vps-1",
            "target_workspace_id": "ws-remote-2",
            "include_dirty": true,
            "worktree": true,
            "port_mode": "auto",
            "kickoff_prompt": "Continue on Linux",
            "title": "Linux Port",
            "watch": true,
            "wake_policy": "on_each",
            "batch_group": "port-g1"
        }),
        &runner,
    );
    assert_eq!(res_transfer["isError"], false);

    // 3. transfer omitting thread_id falls back to caller context session/KITE_ADDRESS
    let ctx = McpCallContext {
        session_id: Some("thread:th-caller-9".to_string()),
        ..Default::default()
    };
    let perms = ToolPermissions::default();
    let res_transfer_fallback = call_tool_with_permissions_and_context_impl(
        "kite_thread",
        &json!({
            "action": "transfer",
            "host": "ubuntu-vps",
            "include_dirty": false,
            "port_mode": "raw"
        }),
        &perms,
        &ctx,
        None,
        None,
        McpRunner::Sequential(&runner),
    );
    assert_eq!(res_transfer_fallback["isError"], false);

    // 4. pull_back via target and via host + thread_id
    let res_pull_target = call_tool_with(
        "kite_thread",
        &json!({
            "action": "pull_back",
            "target": "remote:node-vps-1:thread:th-r-7",
            "target_workspace_id": "ws-local-1",
            "include_dirty": false,
            "worktree": true
        }),
        &runner,
    );
    assert_eq!(res_pull_target["isError"], false);

    let res_pull_host = call_tool_with(
        "kite_thread",
        &json!({
            "action": "pull_back",
            "host": "ubuntu-vps",
            "thread_id": "th-r-8"
        }),
        &runner,
    );
    assert_eq!(res_pull_host["isError"], false);

    // 5. kite_routine create forwards --node-id
    let res_routine = call_tool_with(
        "kite_routine",
        &json!({
            "action": "create",
            "name": "Nightly VPS Sweep",
            "prompt": "Check logs",
            "cadence_seconds": 3600,
            "node_id": "node-vps-1"
        }),
        &runner,
    );
    assert_eq!(res_routine["isError"], false);

    // Validation error cases
    assert_eq!(
        call_tool_with("kite_thread", &json!({ "action": "transfer" }), &runner)["isError"],
        true
    );
    assert_eq!(
        call_tool_with("kite_thread", &json!({ "action": "pull_back" }), &runner)["isError"],
        true
    );

    let calls = recorded.borrow();
    assert_eq!(calls.len(), 6);
    assert!(calls[0].windows(2).any(|w| w == ["--host", "ubuntu-vps"]));
    assert_eq!(
        calls[1],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "transfer",
            "--thread-id",
            "th-src-1",
            "--host",
            "node-vps-1",
            "--target-workspace-id",
            "ws-remote-2",
            "--include-dirty",
            "--worktree",
            "--port-mode",
            "auto",
            "--kickoff-prompt",
            "Continue on Linux",
            "--title",
            "Linux Port",
            "--watch",
            "--wake-policy",
            "on_each",
            "--batch-group",
            "port-g1"
        ]
    );
    assert_eq!(
        calls[2],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "transfer",
            "--thread-id",
            "th-caller-9",
            "--host",
            "ubuntu-vps",
            "--no-dirty",
            "--port-mode",
            "raw"
        ]
    );
    assert_eq!(
        calls[3],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "pull-back",
            "--target",
            "remote:node-vps-1:thread:th-r-7",
            "--workspace-id",
            "ws-local-1",
            "--no-dirty",
            "--worktree"
        ]
    );
    assert_eq!(
        calls[4],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "pull-back",
            "--target",
            "remote:ubuntu-vps:thread:th-r-8"
        ]
    );
    assert!(calls[5].windows(2).any(|w| w == ["--node-id", "node-vps-1"]));
}

#[test]
fn kite_thread_workspaces_and_set_workspace_schema_and_argv() {
    let defs = tool_definitions();
    let thread_def = defs.iter().find(|t| t["name"] == "kite_thread").unwrap();
    let actions: Vec<&str> = thread_def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for act in ["workspaces", "set_workspace"] {
        assert!(
            actions.contains(&act),
            "kite_thread missing action `{act}`"
        );
    }

    let recorded: std::sync::Mutex<Vec<Vec<String>>> = std::sync::Mutex::new(Vec::new());
    let runner = |argv: &[String]| -> (i32, String) {
        recorded.lock().unwrap().push(argv.to_vec());
        (0, r#"{"ok":true}"#.to_string())
    };

    let res_ws = call_tool_with("kite_thread", &json!({ "action": "workspaces" }), &runner);
    assert_eq!(res_ws["isError"], json!(false));

    let res_set = call_tool_with(
        "kite_thread",
        &json!({
            "action": "set_workspace",
            "thread_id": "th-77",
            "workspace_id": "C:/repos/kite-mobile"
        }),
        &runner,
    );
    assert_eq!(res_set["isError"], json!(false));

    let res_err = call_tool_with("kite_thread", &json!({ "action": "set_workspace" }), &runner);
    assert_eq!(res_err["isError"], json!(true));

    let calls = recorded.lock().unwrap();
    assert_eq!(
        calls[0],
        vec!["kite", "dispatch", "agent", "thread", "workspaces"]
    );
    assert_eq!(
        calls[1],
        vec![
            "kite",
            "dispatch",
            "agent",
            "thread",
            "set-workspace",
            "--thread-id",
            "th-77",
            "--workspace-id",
            "C:/repos/kite-mobile"
        ]
    );
}

#[test]
fn argos_cross_project_authorization_and_specialist_restriction() {
    crate::persist::initial_state();
    let suffix = uuid::Uuid::new_v4().simple().to_string();
    let base = std::env::temp_dir().join(format!("kite-mcp-argos-{suffix}"));
    let ws_a = base.join("repo-a");
    let ws_b = base.join("repo-b");
    let agents_dir = base.join("agents");
    std::fs::create_dir_all(&ws_a).unwrap();
    std::fs::create_dir_all(&ws_b).unwrap();
    std::fs::create_dir_all(&agents_dir).unwrap();

    let ws_a_id = format!("ws-mcp-a-{suffix}");
    let ws_b_id = format!("ws-mcp-b-{suffix}");
    let ws_a_str = ws_a.to_string_lossy().to_string();
    let ws_b_str = ws_b.to_string_lossy().to_string();

    {
        let mut wss = crate::persist::workspaces().lock().unwrap();
        for (id, name, path_str) in [
            (&ws_a_id, "Repo A", &ws_a_str),
            (&ws_b_id, "Repo B", &ws_b_str),
        ] {
            wss.push(crate::persist::Workspace {
                id: id.clone(),
                display_name: name.to_string(),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            crate::persist::paths()
                .lock()
                .unwrap()
                .insert(id.clone(), path_str.clone());
        }
    }

    let spec = crate::agents::create_agent(Some(json!({
        "name": "MCP Restricted Specialist",
        "engine": "claude-code",
        "brief": "Restricted",
        "placeDisplayNames": []
    })));
    let spec_id = spec["id"].as_str().unwrap().to_string();

    let orig_argos_places = crate::persist::agents()
        .lock()
        .unwrap()
        .iter()
        .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
        .map(|a| a.place_display_names.clone())
        .unwrap_or_default();
    {
        let mut list = crate::persist::agents().lock().unwrap();
        if let Some(argos) = list
            .iter_mut()
            .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
        {
            argos.place_display_names.clear();
        }
    }

    assert!(is_workspace_authorized_for_agent(
        crate::persist::ARGOS_PRIMARY_AGENT_ID,
        Some(&ws_b_id)
    ));
    assert!(!is_workspace_authorized_for_agent(&spec_id, Some(&ws_b_id)));

    // Also verify SQLite-backed ToolPermissions::from_env_and_context_at for Argos vs specialist.
    let db_file = base.join("kite.sqlite");
    {
        let conn = rusqlite::Connection::open(&db_file).unwrap();
        conn.execute(
            "CREATE TABLE workspaces (id TEXT PRIMARY KEY, display_name TEXT, folder_path TEXT NOT NULL)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3), (?4, ?5, ?6)",
            rusqlite::params![ws_a_id, "Repo A", ws_a_str, ws_b_id, "Repo B", ws_b_str],
        )
        .unwrap();
        conn.execute(
            "CREATE TABLE agents (id TEXT PRIMARY KEY, place_display_names_json TEXT, allow_scheduling INTEGER, allow_messaging INTEGER, disabled_plugins_json TEXT)",
            [],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO agents (id, place_display_names_json, allow_scheduling, allow_messaging, disabled_plugins_json) VALUES (?1, '[]', 1, 1, '[]'), (?2, '[]', 1, 1, '[]')",
            rusqlite::params![crate::persist::ARGOS_PRIMARY_AGENT_ID, spec_id],
        )
        .unwrap();
    }

    let argos_ctx = McpCallContext {
        agent_id: Some(crate::persist::ARGOS_PRIMARY_AGENT_ID.to_string()),
        ..Default::default()
    };
    let argos_perms =
        ToolPermissions::from_env_and_context_at(&argos_ctx, Some(&db_file), Some(&agents_dir));
    assert!(crate::agents::validate_path_within_authorized_roots(
        &ws_b.join("file.txt"),
        &argos_perms.authorized_roots
    )
    .is_ok());

    let spec_ctx = McpCallContext {
        agent_id: Some(spec_id.clone()),
        ..Default::default()
    };
    let spec_perms =
        ToolPermissions::from_env_and_context_at(&spec_ctx, Some(&db_file), Some(&agents_dir));
    assert!(crate::agents::validate_path_within_authorized_roots(
        &ws_b.join("file.txt"),
        &spec_perms.authorized_roots
    )
    .is_err());

    // Cleanup
    {
        let mut list = crate::persist::agents().lock().unwrap();
        if let Some(argos) = list
            .iter_mut()
            .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
        {
            argos.place_display_names = orig_argos_places;
        }
        list.retain(|a| a.id != spec_id);
    }
    crate::persist::workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_a_id && w.id != ws_b_id);
    {
        let mut p = crate::persist::paths().lock().unwrap();
        p.remove(&ws_a_id);
        p.remove(&ws_b_id);
    }
    let _ = std::fs::remove_dir_all(&base);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&spec_id));
}

#[test]
fn kite_ctx_v5_schema_deterministic_and_exposes_new_actions() {
    let tools_a = tool_definitions();
    let tools_b = tool_definitions();
    assert_eq!(tools_a, tools_b, "tools/list schema must remain deterministic");
    let ctx_tool = tools_a
        .iter()
        .find(|t| t.get("name").and_then(Value::as_str) == Some("kite_ctx"))
        .expect("kite_ctx schema present");
    let actions: Vec<&str> = ctx_tool["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    for expected in [
        "fold_status",
        "fold_restore",
        "cache_report",
        "read_original_image",
    ] {
        assert!(
            actions.contains(&expected),
            "kite_ctx action enum missing '{expected}'"
        );
    }
    let props = ctx_tool["inputSchema"]["properties"].as_object().unwrap();
    for prop in ["session_id", "block_id", "to_file", "out_dir"] {
        assert!(props.contains_key(prop), "kite_ctx missing property '{prop}'");
    }
}

#[test]
fn kite_ctx_v5_fold_restore_places_validation_and_actions_roundtrip() {
    struct DbEnvGuard {
        prev: Option<String>,
    }
    impl Drop for DbEnvGuard {
        fn drop(&mut self) {
            match self.prev.as_deref() {
                Some(v) => std::env::set_var(kite_ctx::ENV_DB_PATH, v),
                None => std::env::remove_var(kite_ctx::ENV_DB_PATH),
            }
        }
    }
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    let _guard = DbEnvGuard { prev };
    let base = std::env::temp_dir().join(format!("kite-mcp-ctx-v5-{}", uuid::Uuid::new_v4().simple()));
    let ws_dir = base.join("ws");
    let outside_dir = base.join("outside");
    std::fs::create_dir_all(&ws_dir).unwrap();
    std::fs::create_dir_all(&outside_dir).unwrap();
    let db_path = base.join("ctx.sqlite");
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db_path);

    let engine = kite_ctx::ContextEngine::open(&db_path).unwrap();
    let sid = "mcp-v5-session";
    let msgs = vec![
        kite_ctx::FoldMessage {
            id: "u1".to_string(),
            role: kite_ctx::FoldRole::User,
            content_type: kite_ctx::FoldContentType::Text,
            text: "Root user prompt".to_string(),
            tool_name: None,
            tool_call_id: None,
        },
        kite_ctx::FoldMessage {
            id: "a1".to_string(),
            role: kite_ctx::FoldRole::Assistant,
            content_type: kite_ctx::FoldContentType::Text,
            text: "Folded assistant turn src/dispatch/mcp.rs:100".to_string(),
            tool_name: None,
            tool_call_id: None,
        },
    ];
    let cfg = kite_ctx::FoldConfig {
        preserve_recent_messages: 0,
        ..kite_ctx::FoldConfig::default()
    };
    let turn = kite_ctx::process_turn(&msgs, &kite_ctx::FoldState::default(), &cfg, 400);
    let a1_ref = turn.state.ref_by_raw.get("a1").unwrap().clone();
    let folded = kite_ctx::apply_fold(
        &msgs,
        &turn.state,
        &[kite_ctx::FoldRangeSpec {
            start_ref: a1_ref.clone(),
            end_ref: a1_ref,
            summary: String::new(),
            topic: Some("mcp_test".to_string()),
        }],
        &cfg,
        Some(engine.ccr()),
    );
    let block_id = folded.created_block_ids[0].clone();
    kite_ctx::save_fold_state(engine.store(), sid, None, &folded.state).unwrap();

    let img_hash = engine
        .ccr()
        .put(
            "data:image/png;base64,iVBORw0KGgo=",
            "[rescaled_image 320x240]",
            "image_rescale",
            kite_ctx::READ_ORIGINAL_IMAGE_TOOL,
        )
        .unwrap();

    let perms = ToolPermissions {
        authorized_roots: vec![ws_dir.clone()],
        ..Default::default()
    };
    // Reject out_dir outside authorized Places
    let err = perms
        .check_call_permissions(
            "kite_ctx",
            &json!({
                "action": "fold_restore",
                "session_id": sid,
                "block_id": block_id,
                "to_file": true,
                "out_dir": outside_dir.to_string_lossy(),
            }),
        )
        .expect_err("out_dir outside authorized Places must be rejected");
    assert!(err.contains("outside the authorized agent Places"));

    let ctx = McpCallContext::default();
    // fold_status
    let status_res = call_kite_ctx_v5_action(
        "fold_status",
        &json!({ "session_id": sid }),
        &perms,
        &ctx,
        None,
    );
    assert_eq!(status_res["isError"], false);
    assert!(status_res["content"][0]["text"].as_str().unwrap().contains("activeBlocks"));

    // fold_restore to authorized out_dir
    let restore_dir = ws_dir.join("restores");
    let restore_res = call_kite_ctx_v5_action(
        "fold_restore",
        &json!({
            "session_id": sid,
            "block_id": block_id,
            "to_file": true,
            "out_dir": restore_dir.to_string_lossy(),
        }),
        &perms,
        &ctx,
        None,
    );
    assert_eq!(restore_res["isError"], false);
    let restore_payload: Value =
        serde_json::from_str(restore_res["content"][0]["text"].as_str().unwrap()).unwrap();
    assert!(std::path::Path::new(restore_payload["path"].as_str().unwrap()).exists());

    // cache_report
    let report_res = call_kite_ctx_v5_action(
        "cache_report",
        &json!({ "session_id": sid, "full": true }),
        &perms,
        &ctx,
        None,
    );
    assert_eq!(report_res["isError"], false);

    // read_original_image
    let img_res = call_kite_ctx_v5_action(
        "read_original_image",
        &json!({ "hash": img_hash }),
        &perms,
        &ctx,
        None,
    );
    assert_eq!(img_res["isError"], false);
    assert!(img_res["content"][0]["text"]
        .as_str()
        .unwrap()
        .contains("data:image/png;base64,iVBORw0KGgo="));

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn kite_memory_v2_full_parity_workflows_and_readonly_mutation_gates() {
    let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
    let pm = engine.project_memory();
    let pk = "kite-v2-parity";

    let tmp_dir = std::env::temp_dir().join(format!(
        "kite-mcp-mem-v2-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let repo_dir = tmp_dir.join("sample-repo");
    std::fs::create_dir_all(&repo_dir).unwrap();

    // 1. current_project resolves directory cleanly
    let resolved = execute_kite_memory_project_action(
        pm,
        "current_project",
        &json!({ "cwd": repo_dir.to_string_lossy() }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(resolved["project"], "sample-repo");
    assert_eq!(resolved["projectSource"], "dir_basename");

    // 2. save_observation -> auto-detects pending judgments -> judge
    let obs1 = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "SQLite WAL concurrency baseline",
            "content": "Enable WAL mode and busy_timeout for shared SQLite store concurrency.",
            "obs_type": "architecture",
            "topic_key": "storage/wal",
            "capture_prompt": "How should we configure SQLite concurrency?"
        }),
        pk,
        Some("architect"),
        Some("sess-v2"),
    )
    .unwrap();
    let id1 = obs1["observation"]["id"].as_i64().unwrap();

    let obs2 = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "SQLite WAL busy timeout tuning",
            "content": "Set SQLite WAL busy_timeout to 5000ms for concurrent multi-host reads.",
            "obs_type": "decision"
        }),
        pk,
        Some("architect"),
        Some("sess-v2"),
    )
    .unwrap();
    let id2 = obs2["observation"]["id"].as_i64().unwrap();
    assert_eq!(obs2["judgmentRequired"], true);
    let pending = obs2["pendingJudgments"].as_array().unwrap();
    assert!(!pending.is_empty());
    let judgment_id = pending[0]["syncId"].as_str().unwrap().to_string();

    let conflicts = execute_kite_memory_project_action(
        pm,
        "list_conflicts",
        &json!({ "limit": 20 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(conflicts["count"].as_u64().unwrap(), 1);

    let judged = execute_kite_memory_project_action(
        pm,
        "judge",
        &json!({
            "judgment_id": judgment_id,
            "relation": "compatible",
            "reason": "Complementary WAL timeout setting",
            "confidence": 0.92,
            "model": "test-model"
        }),
        pk,
        Some("architect"),
        None,
    )
    .unwrap();
    assert_eq!(judged["applied"], true);

    // 3. update_observation + compare
    let updated = execute_kite_memory_project_action(
        pm,
        "update_observation",
        &json!({
            "id": id2,
            "content": "Set SQLite WAL busy_timeout to 5000ms and synchronous=NORMAL."
        }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(updated["revisionCount"], 2);

    let compared = execute_kite_memory_project_action(
        pm,
        "compare",
        &json!({
            "id_a": id2,
            "id_b": id1,
            "relation": "not_conflict",
            "confidence": 0.95,
            "reasoning": "Both WAL rules coexist cleanly",
            "model": "test-model"
        }),
        pk,
        Some("sentinel"),
        None,
    )
    .unwrap();
    assert_eq!(compared["cachedNotConflict"], true);

    // 4. timeline around id2
    let obs3 = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Post-WAL benchmark note",
            "content": "Verified zero SQLITE_BUSY errors under 8 parallel workers.",
            "obs_type": "lesson"
        }),
        pk,
        None,
        None,
    )
    .unwrap();
    let id3 = obs3["observation"]["id"].as_i64().unwrap();

    let tl = execute_kite_memory_project_action(
        pm,
        "timeline",
        &json!({ "id": id2, "before": 5, "after": 5 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(tl["focus"]["id"], id2);
    assert!(!tl["before"].as_array().unwrap().is_empty());
    assert!(!tl["after"].as_array().unwrap().is_empty());

    // 5. consolidate preview + confirm
    let preview = execute_kite_memory_project_action(
        pm,
        "consolidate",
        &json!({
            "source_ids": [id1, id2],
            "title": "Unified SQLite WAL Contract",
            "content": "Enable WAL mode, synchronous=NORMAL, and 5000ms busy_timeout.",
            "obs_type": "architecture",
            "confirm": false
        }),
        pk,
        Some("architect"),
        Some("sess-v2"),
    )
    .unwrap();
    assert_eq!(preview["applied"], false);
    assert_eq!(preview["driftDetected"], false);
    let fp = preview["fingerprint"].as_str().unwrap().to_string();

    let confirmed = execute_kite_memory_project_action(
        pm,
        "consolidate",
        &json!({
            "source_ids": [id1, id2],
            "title": "Unified SQLite WAL Contract",
            "content": "Enable WAL mode, synchronous=NORMAL, and 5000ms busy_timeout.",
            "obs_type": "architecture",
            "confirm": true,
            "fingerprint": fp
        }),
        pk,
        Some("architect"),
        Some("sess-v2"),
    )
    .unwrap();
    assert_eq!(confirmed["applied"], true);
    assert!(confirmed["survivorId"].as_i64().unwrap() > 0);

    // 6. capture_passive + save_prompt / search_prompts + suggest_topic_key
    let passive = execute_kite_memory_project_action(
        pm,
        "capture_passive",
        &json!({
            "content": "Summary\n\n## Key Learnings:\n- Always keep hidden_command for Windows subprocesses.\n- Never export personal scope to git sync.",
            "source": "session-close"
        }),
        pk,
        None,
        Some("sess-v2"),
    )
    .unwrap();
    assert_eq!(passive["saved"], 2);

    let prompt_saved = execute_kite_memory_project_action(
        pm,
        "save_prompt",
        &json!({
            "content": "Please keep Windows subprocess creation hidden.",
            "role": "user"
        }),
        pk,
        None,
        Some("sess-v2"),
    )
    .unwrap();
    assert!(prompt_saved["id"].as_i64().unwrap() > 0);

    let prompts_found = execute_kite_memory_project_action(
        pm,
        "search_prompts",
        &json!({ "query": "Windows subprocess", "limit": 10 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert!(prompts_found["count"].as_u64().unwrap() >= 1);

    let suggested = execute_kite_memory_project_action(
        pm,
        "suggest_topic_key",
        &json!({ "title": "Windows Subprocess Hygiene", "obs_type": "pattern" }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert!(suggested["topicKey"].as_str().unwrap().contains('/'));

    // 7. scope="personal" isolation & unified context + git_sync never leaks personal
    let personal_obs = execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Personal Editor Preference",
            "content": "Prefer concise diffs and conventional commits.",
            "obs_type": "preference",
            "scope": "personal"
        }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(personal_obs["observation"]["scope"], "personal");

    let personal_search = execute_kite_memory_project_action(
        pm,
        "search_project",
        &json!({ "scope": "personal", "query": "concise" }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(personal_search["count"], 1);

    let unified_ctx = execute_kite_memory_project_action(
        pm,
        "project_context",
        &json!({ "include_personal": true, "max_chars": 4000 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert!(unified_ctx["markdown"]
        .as_str()
        .unwrap()
        .contains("Personal Editor Preference"));

    let exported = execute_kite_memory_project_action(
        pm,
        "git_sync_export",
        &json!({ "cwd": repo_dir.to_string_lossy() }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(exported["skippedNonProjectScope"], 1);

    let imported = execute_kite_memory_project_action(
        pm,
        "git_sync_import",
        &json!({ "cwd": repo_dir.to_string_lossy() }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(imported["projectKey"], pk);

    // 8. session lifecycle + doctor + list_projects + delete_observation
    let s_start = execute_kite_memory_project_action(
        pm,
        "session_start",
        &json!({ "session_id": "sess-life", "title": "Wave 2C" }),
        pk,
        Some("backend"),
        None,
    )
    .unwrap();
    assert_eq!(s_start["status"], "active");
    let s_end = execute_kite_memory_project_action(
        pm,
        "session_end",
        &json!({ "session_id": "sess-life", "summary": "Completed bridge" }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(s_end["status"], "ended");
    let s_fin = execute_kite_memory_project_action(
        pm,
        "session_finalize",
        &json!({ "session_id": "sess-life", "summary": "Finalized bridge" }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(s_fin["status"], "finalized");

    let projects = execute_kite_memory_project_action(
        pm,
        "list_projects",
        &json!({}),
        pk,
        None,
        None,
    )
    .unwrap();
    assert!(projects["count"].as_u64().unwrap() >= 1);

    let doc = execute_kite_memory_project_action(
        pm,
        "doctor",
        &json!({}),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(doc["healthy"], true);

    let del = execute_kite_memory_project_action(
        pm,
        "delete_observation",
        &json!({ "id": id3 }),
        pk,
        None,
        None,
    )
    .unwrap();
    assert_eq!(del["deleted"], true);

    // 9. Read-only role blocks ALL new mutating actions fail-closed
    let ro_ctx = McpCallContext::for_role("reviewer");
    let noop_runner = |_: &[String]| (0, "{}".to_string());
    for ro_act in [
        "current_project",
        "timeline",
        "list_projects",
        "list_conflicts",
        "pending_judgments",
        "search_prompts",
        "suggest_topic_key",
        "doctor",
    ] {
        assert!(
            is_readonly_memory_allowed_action(ro_act),
            "expected {ro_act} to be allowed for read-only roles"
        );
        assert!(
            !is_mutating_project_memory_action(ro_act, "project"),
            "expected {ro_act} to be classified as non-mutating"
        );
    }
    for mut_act in [
        "update_observation",
        "delete_observation",
        "judge",
        "judge_many",
        "compare",
        "consolidate",
        "merge_projects",
        "capture_passive",
        "save_prompt",
        "session_start",
        "session_end",
        "session_finalize",
        "git_sync_export",
        "git_sync_import",
    ] {
        assert!(
            !is_readonly_memory_allowed_action(mut_act),
            "expected {mut_act} to be denied for read-only roles"
        );
        assert!(
            is_mutating_project_memory_action(mut_act, "project"),
            "expected {mut_act} to be classified as mutating"
        );
        let resp = handle_jsonrpc_message_with_permissions_and_context(
            &json!({
                "jsonrpc": "2.0",
                "id": 101,
                "method": "tools/call",
                "params": {
                    "name": "kite_memory",
                    "arguments": { "action": mut_act }
                }
            }),
            &ToolPermissions::default(),
            &ro_ctx,
            None,
            None,
            &noop_runner,
        )
        .unwrap();
        assert_eq!(
            resp["result"]["isError"], true,
            "expected read-only role to block kite_memory action='{mut_act}'"
        );
        assert!(resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Permission denied"));
    }

    let _ = std::fs::remove_dir_all(&tmp_dir);
}

#[test]
fn places_restricted_agent_cannot_bypass_project_memory_isolation() {
    let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
    let pm = engine.project_memory();

    let base = std::env::temp_dir().join(format!(
        "kite-mcp-places-mem-iso-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let root_alpha = base.join("Alpha Repo");
    let root_beta = base.join("Beta Repo");
    let root_outside = base.join("Outside Repo");
    std::fs::create_dir_all(&root_alpha).unwrap();
    std::fs::create_dir_all(&root_beta).unwrap();
    std::fs::create_dir_all(&root_outside).unwrap();

    let pk_alpha = kite_ctx::derive_project_key(&root_alpha);
    let pk_beta = kite_ctx::derive_project_key(&root_beta);
    let pk_outside = kite_ctx::derive_project_key(&root_outside);

    // Seed authorized alpha + unauthorized outside data (observations, conflicts, prompts, sessions)
    execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Alpha SQLite concurrency rule",
            "content": "Enable WAL mode and busy_timeout for Alpha SQLite concurrency.",
            "obs_type": "architecture"
        }),
        &pk_alpha,
        None,
        Some("sess-alpha"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Alpha SQLite concurrency timeout",
            "content": "Configure Alpha SQLite concurrency busy_timeout to 5000ms.",
            "obs_type": "decision"
        }),
        &pk_alpha,
        None,
        Some("sess-alpha"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Outside secret credential policy",
            "content": "Outside repo private secret policy with WAL mode concurrency.",
            "obs_type": "architecture"
        }),
        &pk_outside,
        None,
        Some("sess-outside"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({
            "title": "Outside secret credential rotation",
            "content": "Outside repo private secret policy rotation every 30 days.",
            "obs_type": "decision"
        }),
        &pk_outside,
        None,
        Some("sess-outside"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "save_prompt",
        &json!({ "content": "Shared keyword prompt for alpha workspace", "role": "user" }),
        &pk_alpha,
        None,
        Some("sess-alpha"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "save_prompt",
        &json!({ "content": "Shared keyword prompt for outside secret workspace", "role": "user" }),
        &pk_outside,
        None,
        Some("sess-outside"),
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "session_start",
        &json!({ "session_id": "sess-alpha", "title": "Alpha session" }),
        &pk_alpha,
        Some("backend"),
        None,
    )
    .unwrap();
    execute_kite_memory_project_action(
        pm,
        "session_start",
        &json!({ "session_id": "sess-outside", "title": "Outside session" }),
        &pk_outside,
        Some("backend"),
        None,
    )
    .unwrap();

    let perms_alpha = ToolPermissions {
        authorized_roots: vec![root_alpha.clone()],
        ..ToolPermissions::default()
    };

    // 1. merge_projects blocks unauthorized from_keys AND unauthorized to_key
    let err_merge_from = execute_kite_memory_project_action_with_perms(
        pm,
        "merge_projects",
        &json!({ "from_keys": [pk_outside], "to_key": pk_alpha }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .expect_err("merge_projects with unauthorized from_keys must fail");
    assert!(err_merge_from.contains("Permission denied"), "got: {err_merge_from}");

    let err_merge_to = execute_kite_memory_project_action_with_perms(
        pm,
        "merge_projects",
        &json!({ "from_keys": [pk_alpha], "to_key": pk_outside }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .expect_err("merge_projects with unauthorized to_key must fail");
    assert!(err_merge_to.contains("Permission denied"), "got: {err_merge_to}");

    // 2. search_project with all_projects: true filters strictly to authorized Places
    let search_all = execute_kite_memory_project_action_with_perms(
        pm,
        "search_project",
        &json!({ "all_projects": true, "query": "WAL", "limit": 20 }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    let search_rows = search_all["observations"].as_array().unwrap();
    assert!(!search_rows.is_empty());
    assert!(
        search_rows
            .iter()
            .all(|obs| obs["projectKey"].as_str() == Some(pk_alpha.as_str())),
        "all_projects search must not leak unauthorized projects: {search_rows:?}"
    );

    // 3. list_projects filters strictly to authorized Places
    let listed = execute_kite_memory_project_action_with_perms(
        pm,
        "list_projects",
        &json!({}),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    let project_keys: Vec<&str> = listed["projects"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|p| p["projectKey"].as_str())
        .collect();
    assert_eq!(project_keys, vec![pk_alpha.as_str()]);

    // 4. list_conflicts / pending_judgments with all_projects: true stays scoped to authorized project_key
    let conflicts = execute_kite_memory_project_action_with_perms(
        pm,
        "list_conflicts",
        &json!({ "all_projects": true, "limit": 50 }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    assert_eq!(conflicts["projectKey"].as_str(), Some(pk_alpha.as_str()));
    for j in conflicts["judgments"].as_array().unwrap() {
        assert!(
            !j["sourceTitle"]
                .as_str()
                .unwrap_or("")
                .contains("Outside"),
            "list_conflicts must not leak outside judgments: {j:?}"
        );
    }

    // 5. search_prompts with all_projects: true stays scoped to authorized project_key
    let prompts = execute_kite_memory_project_action_with_perms(
        pm,
        "search_prompts",
        &json!({ "all_projects": true, "query": "Shared keyword", "limit": 20 }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    assert_eq!(prompts["projectKey"].as_str(), Some(pk_alpha.as_str()));
    let prompt_rows = prompts["prompts"].as_array().unwrap();
    assert_eq!(prompt_rows.len(), 1);
    assert_eq!(prompt_rows[0]["projectKey"].as_str(), Some(pk_alpha.as_str()));

    // 6. doctor with all_projects: true stays scoped to authorized project_key
    let doctor = execute_kite_memory_project_action_with_perms(
        pm,
        "doctor",
        &json!({ "all_projects": true }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    assert_eq!(doctor["projectKey"].as_str(), Some(pk_alpha.as_str()));

    // 7. session_end and session_finalize reject sessions belonging to unauthorized projects
    let err_end = execute_kite_memory_project_action_with_perms(
        pm,
        "session_end",
        &json!({ "session_id": "sess-outside", "summary": "Tampered end" }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .expect_err("session_end on foreign project session must fail");
    assert!(err_end.contains("Permission denied"), "got: {err_end}");

    let err_fin = execute_kite_memory_project_action_with_perms(
        pm,
        "session_finalize",
        &json!({ "session_id": "sess-outside", "summary": "Tampered finalize" }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .expect_err("session_finalize on foreign project session must fail");
    assert!(err_fin.contains("Permission denied"), "got: {err_fin}");

    // Own project session_end and session_finalize still succeed
    let ok_end = execute_kite_memory_project_action_with_perms(
        pm,
        "session_end",
        &json!({ "session_id": "sess-alpha", "summary": "Authorized end" }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    assert_eq!(ok_end["status"], "ended");

    let ok_fin = execute_kite_memory_project_action_with_perms(
        pm,
        "session_finalize",
        &json!({ "session_id": "sess-alpha", "summary": "Authorized finalize" }),
        &pk_alpha,
        None,
        None,
        &perms_alpha,
    )
    .unwrap();
    assert_eq!(ok_fin["status"], "finalized");

    // 8. merge_projects succeeds when BOTH from_keys and to_key are in authorized_roots
    execute_kite_memory_project_action(
        pm,
        "save_observation",
        &json!({ "title": "Beta note", "content": "Note in authorized beta repo" }),
        &pk_beta,
        None,
        None,
    )
    .unwrap();
    let perms_alpha_beta = ToolPermissions {
        authorized_roots: vec![root_alpha.clone(), root_beta.clone()],
        ..ToolPermissions::default()
    };
    let ok_merge = execute_kite_memory_project_action_with_perms(
        pm,
        "merge_projects",
        &json!({ "from_keys": [pk_beta], "to_key": pk_alpha }),
        &pk_alpha,
        None,
        None,
        &perms_alpha_beta,
    )
    .unwrap();
    assert_eq!(ok_merge["targetProject"].as_str(), Some(pk_alpha.as_str()));
    assert_eq!(ok_merge["movedObservations"], 1);

    let _ = std::fs::remove_dir_all(&base);
}

#[test]
fn kite_web_fetch_schema_permissions_and_in_process_execution() {
    use std::io::{Read as _, Write as _};
    use std::net::TcpListener;

    let defs = tool_definitions();
    let fetch_def = defs
        .iter()
        .find(|t| t["name"] == "kite_web_fetch")
        .expect("kite_web_fetch must be registered");
    let serialized = serde_json::to_string(fetch_def).unwrap();
    assert!(!serialized.contains("\"anyOf\""));
    assert!(!serialized.contains("\"oneOf\""));
    assert!(READ_ONLY_ROLE_TOOLS.contains(&"kite_web_fetch"));
    assert_eq!(ToolPermissions::tool_family_for_name("kite_web_fetch"), "ctx");

    for pack in ["ctx", "kite-ctx"] {
        let perms = ToolPermissions {
            disabled_plugins: vec![pack.to_string()],
            ..ToolPermissions::default()
        };
        assert!(
            perms.is_tool_allowed("kite_web_fetch").is_err(),
            "kite_web_fetch must be blocked when {pack} is disabled"
        );
    }

    let listener = TcpListener::bind("127.0.0.1:0").expect("bind loopback");
    let port = listener.local_addr().unwrap().port();
    let server_thread = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let body = "<html><body><h1>Kite Docs</h1><p>Fast cached fetch.</p><pre><code>cargo test</code></pre></body></html>";
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    let res = call_tool_with_permissions_and_context_at(
        "kite_web_fetch",
        &json!({
            "url": format!("http://127.0.0.1:{port}/docs"),
            "mode": "map",
            "fresh": true
        }),
        &ToolPermissions::default(),
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    );
    let _ = server_thread.join();
    assert_eq!(res["isError"], json!(false), "res={res:?}");
    let text = res["content"][0]["text"].as_str().unwrap_or("");
    assert!(text.contains("Kite Docs"), "got: {text}");

    let missing_url = call_tool_with_permissions_and_context_at(
        "kite_web_fetch",
        &json!({ "url": "   " }),
        &ToolPermissions::default(),
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    );
    assert_eq!(missing_url["isError"], json!(true));

    let ssrf_blocked = call_tool_with_permissions_and_context_at(
        "kite_web_fetch",
        &json!({ "url": "http://169.254.169.254/latest/meta-data/", "fresh": true }),
        &ToolPermissions::default(),
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    );
    assert_eq!(ssrf_blocked["isError"], json!(true));
}

#[test]
fn kite_run_checks_dag_and_client_mtu_in_process() {
    let defs = tool_definitions();
    let rc_def = defs
        .iter()
        .find(|t| t["name"] == "kite_run_checks")
        .expect("kite_run_checks schema");
    let item_props = &rc_def["inputSchema"]["properties"]["commands"]["items"]["properties"];
    for field in ["id", "after", "after_any", "reserve_output_bytes"] {
        assert!(
            item_props.get(field).is_some(),
            "kite_run_checks item schema missing {field}"
        );
    }
    assert!(rc_def["inputSchema"]["properties"].get("fail_fast").is_some());
    assert!(rc_def["inputSchema"]["properties"].get("jobs").is_some());
    assert_eq!(
        rc_def["inputSchema"]["properties"]["maxBytes"]["maximum"],
        json!(16384)
    );

    let dag_res = call_tool_with_permissions_and_context_at(
        "kite_run_checks",
        &json!({
            "jobs": [
                {
                    "id": "first",
                    "cmd": "echo dag-first-ok",
                    "reserve_output_bytes": 512
                },
                {
                    "id": "second",
                    "command": "echo dag-second-ok",
                    "after": ["first"]
                }
            ],
            "fail_fast": true
        }),
        &ToolPermissions::default(),
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    );
    assert_eq!(dag_res["isError"], json!(false), "dag_res={dag_res:?}");
    let text = dag_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(text.contains("2 passed, 0 failed"), "got: {text}");

    let cycle_res = call_tool_with_permissions_and_context_at(
        "kite_run_checks",
        &json!({
            "commands": [
                { "id": "a", "command": "echo a", "after": ["b"] },
                { "id": "b", "command": "echo b", "after": ["a"] }
            ]
        }),
        &ToolPermissions::default(),
        &McpCallContext::default(),
        None,
        None,
        &|_| (0, String::new()),
    );
    assert_eq!(cycle_res["isError"], json!(true));
    let cycle_text = cycle_res["content"][0]["text"].as_str().unwrap_or("");
    assert!(cycle_text.contains("cycle"), "got: {cycle_text}");
}

#[test]
fn mcp_client_aware_mtu_and_eager_load_metadata() {
    let default_ctx = McpCallContext::default();
    assert_eq!(
        default_ctx.default_inline_mtu(),
        kite_ctx::output_budget::DEFAULT_INLINE_MAX_BYTES
    );

    let large_ctx = McpCallContext {
        client_name: Some("claude-code".to_string()),
        ..McpCallContext::default()
    };
    assert_eq!(
        large_ctx.default_inline_mtu(),
        kite_ctx::output_budget::DEFAULT_LARGE_WINDOW_INLINE_BYTES
    );

    let init_msg = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "clientInfo": { "name": "cursor", "version": "1.0" }
        }
    });
    assert_eq!(extract_client_info_name(&init_msg).as_deref(), Some("cursor"));

    let defs = tool_definitions_for_with_options(&ToolPermissions::default(), None, true);
    for core_tool in [
        "kite_batch_search",
        "kite_outline",
        "kite_read_slices",
        "kite_run_checks",
        "kite_web_fetch",
        "kite_bg_task",
        "kite_ctx",
    ] {
        let def = defs
            .iter()
            .find(|t| t["name"] == core_tool)
            .unwrap_or_else(|| panic!("missing core tool {core_tool}"));
        assert_eq!(
            def["_meta"]["anthropic/alwaysLoad"],
            json!(true),
            "{core_tool} must expose _meta.anthropic/alwaysLoad=true"
        );
    }
    let non_core = defs
        .iter()
        .find(|t| t["name"] == "kite_diff")
        .expect("kite_diff");
    assert!(non_core.get("_meta").is_none());
}

#[test]
fn mcp_subagent_run_and_swarm_add_forward_mission_titles_in_schema_and_argv() {
    let defs = tool_definitions_for(&ToolPermissions::default());
    let run_def = defs
        .iter()
        .find(|t| t["name"] == "kite_subagent_run")
        .expect("kite_subagent_run schema");
    assert!(run_def["inputSchema"]["properties"].get("title").is_some());
    assert!(run_def["inputSchema"]["properties"].get("titles").is_some());

    let swarm_def = defs
        .iter()
        .find(|t| t["name"] == "kite_swarm")
        .expect("kite_swarm schema");
    assert!(
        swarm_def["inputSchema"]["properties"]["members"]["items"]["properties"]
            .get("title")
            .is_some()
    );

    let single_argv = build_subagent_run_argv(&json!({
        "title": "Fix draft tab spinner",
        "role": "hunter",
        "task": "Fix loading spinner in draft tabs"
    }))
    .expect("single argv");
    assert!(single_argv.windows(2).any(|w| w == ["--title", "Fix draft tab spinner"]));
    assert!(single_argv.windows(2).any(|w| w == ["--role", "hunter"]));

    let batch_argv = build_subagent_run_argv(&json!({
        "role": "sentinel",
        "titles": ["Audit IPC schemas", "Check auth guards"],
        "tasks": ["Audit IPC", "Check auth"]
    }))
    .expect("batch argv");
    let emitted_titles: Vec<&str> = batch_argv
        .windows(2)
        .filter(|w| w[0] == "--title")
        .map(|w| w[1].as_str())
        .collect();
    assert_eq!(emitted_titles, vec!["Audit IPC schemas", "Check auth guards"]);

    let swarm_argv = super::handlers::swarm::build_swarm_add_member_argv(
        &json!({
            "name": "worker-1",
            "role": "hunter",
            "title": "Implement title badge",
            "brief": "Add role chip to UI"
        }),
        false,
        None,
    )
    .expect("swarm add member argv");
    assert!(swarm_argv.windows(2).any(|w| w == ["--title", "Implement title badge"]));
    assert!(swarm_argv.windows(2).any(|w| w == ["--role", "hunter"]));
}

#[test]
fn kite_agent_items_supports_work_links_journal_and_v20_schema_fields() {
    let defs = tool_definitions_for(&ToolPermissions::default());
    let def = defs
        .iter()
        .find(|t| t["name"] == "kite_agent_items")
        .expect("kite_agent_items schema");
    let actions = def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("action enum");
    assert!(actions.iter().any(|v| v == "list_work_links"));
    assert!(actions.iter().any(|v| v == "list_journal"));
    let props = &def["inputSchema"]["properties"];
    for key in [
        "force",
        "force_reason",
        "snooze_preset",
        "snooze_until_unix_ms",
        "linked_dispatch_id",
        "include_closed",
        "month",
        "limit",
    ] {
        assert!(props.get(key).is_some(), "missing property {key}");
    }

    let root = std::env::temp_dir().join(format!("kite-mcp-items-{}", uuid::Uuid::new_v4()));
    let aid = uuid::Uuid::new_v4().to_string();
    std::fs::create_dir_all(root.join(&aid)).unwrap();
    let perms = ToolPermissions {
        agent_id: Some(aid.clone()),
        ..ToolPermissions::default()
    };

    let links_res = super::handlers::ops::call_kite_agent_items_at(
        &root,
        &json!({ "action": "list_work_links", "include_closed": true }),
        &perms,
    );
    assert_eq!(links_res["isError"], false, "links_res={links_res}");

    crate::agent_mind::journal::append_work_item_journal_entry_at(
        &root,
        &aid,
        "item-1",
        "Older item",
        "done",
        None,
        None,
        1_704_067_200_000, // 2024-01
    )
    .unwrap();
    crate::agent_mind::journal::append_work_item_journal_entry_at(
        &root,
        &aid,
        "item-2",
        "Newer item",
        "done",
        None,
        None,
        1_709_217_000_000, // 2024-02
    )
    .unwrap();

    let journal_res = super::handlers::ops::call_kite_agent_items_at(
        &root,
        &json!({ "action": "list_journal", "month": "2024-01", "limit": 5 }),
        &perms,
    );
    assert_eq!(journal_res["isError"], false, "journal_res={journal_res}");
    let body: Value =
        serde_json::from_str(journal_res["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(body["entries"].as_array().unwrap().len(), 1);
    assert_eq!(body["entries"][0]["month"], "2024-01");
    assert_eq!(body["entries"][0]["itemId"], "item-1");

    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn kite_routine_forwards_v20_create_flags_and_handles_pr_watch_actions() {
    let defs = tool_definitions_for(&ToolPermissions::default());
    let def = defs
        .iter()
        .find(|t| t["name"] == "kite_routine")
        .expect("kite_routine schema");
    let actions = def["inputSchema"]["properties"]["action"]["enum"]
        .as_array()
        .expect("action enum");
    for act in ["watch_pr", "list_pr_watches", "pause_pr_watch"] {
        assert!(actions.iter().any(|v| v == act), "missing action {act}");
    }
    let props = &def["inputSchema"]["properties"];
    for key in [
        "once",
        "deadline_unix_ms",
        "linked_item_id",
        "cron_expr",
        "event_kind",
        "precheck_command",
        "precheck_expect",
        "routine_mode",
        "pr_subject",
        "pr_url",
        "watch_id",
        "reason",
    ] {
        assert!(props.get(key).is_some(), "missing property {key}");
    }

    let captured = std::cell::RefCell::new(Vec::<String>::new());
    let runner = |argv: &[String]| -> (i32, String) {
        *captured.borrow_mut() = argv.to_vec();
        (0, r#"{"ok":true}"#.to_string())
    };
    let perms = ToolPermissions {
        agent_id: Some("agent-r1".to_string()),
        ..ToolPermissions::default()
    };
    let create_res = super::handlers::tasks::handle_routine(
        &json!({
            "action": "create",
            "name": "Wait PR",
            "prompt": "Check CI status",
            "once": true,
            "deadline_unix_ms": 1_800_000_000_000i64,
            "linked_item_id": "item-7",
            "event_kind": "on_github_ci_failed",
            "precheck_command": "echo ok",
            "precheck_expect": "zero",
            "routine_mode": "watch_pr"
        }),
        &perms,
        &runner,
    );
    assert_eq!(create_res["isError"], false, "create_res={create_res}");
    let argv = captured.borrow();
    assert!(argv.iter().any(|a| a == "--once"));
    assert!(argv.windows(2).any(|w| w == ["--by", "1800000000000"]));
    assert!(argv.windows(2).any(|w| w == ["--linked-item-id", "item-7"]));
    assert!(argv.windows(2).any(|w| w == ["--event-kind", "on_github_ci_failed"]));
    assert!(argv.windows(2).any(|w| w == ["--precheck", "echo ok"]));
    assert!(argv.windows(2).any(|w| w == ["--precheck-expect", "zero"]));
    assert!(argv.windows(2).any(|w| w == ["--mode", "watch_pr"]));

    let root = std::env::temp_dir().join(format!("kite-mcp-prw-{}", uuid::Uuid::new_v4()));
    let watch_res = super::handlers::tasks::handle_routine_pr_watch_at(
        &root,
        "watch_pr",
        &json!({
            "pr_subject": "acme/kite#42",
            "pr_url": "https://github.com/acme/kite/pull/42",
            "linked_item_id": "item-7"
        }),
        Some("agent-r1"),
    );
    assert_eq!(watch_res["isError"], false, "watch_res={watch_res}");
    let created: Value =
        serde_json::from_str(watch_res["content"][0]["text"].as_str().unwrap()).unwrap();
    let watch_id = created["watch"]["id"].as_str().unwrap().to_string();

    let list_res = super::handlers::tasks::handle_routine_pr_watch_at(
        &root,
        "list_pr_watches",
        &json!({}),
        Some("agent-r1"),
    );
    assert_eq!(list_res["isError"], false, "list_res={list_res}");
    let listed: Value =
        serde_json::from_str(list_res["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(listed["watches"].as_array().unwrap().len(), 1);

    let pause_res = super::handlers::tasks::handle_routine_pr_watch_at(
        &root,
        "pause_pr_watch",
        &json!({ "watch_id": watch_id, "reason": "manual_stop" }),
        Some("agent-r1"),
    );
    assert_eq!(pause_res["isError"], false, "pause_res={pause_res}");
    let paused: Value =
        serde_json::from_str(pause_res["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(paused["watch"]["state"], "paused");
    assert_eq!(paused["watch"]["pauseReason"], "manual_stop");

    let _ = std::fs::remove_dir_all(&root);
}
