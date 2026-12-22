#[test]
fn degenerate_terminal_turn_emits_activity_notice() {
    let ws = std::env::temp_dir().join(format!(
        "kite-native-degenerate-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&ws).unwrap();

    let provider = ScriptedProvider::new(vec![vec![NativeStreamChunk::Done]]);
    let registry = NativeToolRegistry::new();
    let config = ReactLoopConfig::new(test_endpoint(None), ws.clone());
    let mut history = Vec::new();
    let cancel = AtomicBool::new(false);
    let mut session_approved = false;
    let mut events = Vec::new();

    let outcome = run_react_loop(
        &provider,
        &registry,
        &config,
        &mut history,
        "Fix bug",
        &cancel,
        None,
        &mut session_approved,
        &mut |ev| events.push(ev),
    )
    .unwrap();
    assert_eq!(outcome.final_text, "");
    assert!(events.iter().any(|ev| matches!(ev, TransportEvent::Activity(a) if a.contains("degenerate_turn_notice") && a.contains("EmptyTerminalTurn"))));

    let _ = std::fs::remove_dir_all(&ws);
}

#[test]
fn oversized_tool_output_is_capped_before_entering_history() {
    let cap = kite_ctx::tool_output_cap::DEFAULT_TOOL_OUTPUT_CAP_BYTES;

    let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
    let mut raw_lines = vec![
        "HEAD_ANCHOR: start".to_string(),
        "api_key=sk-testsecretkeyvalue1234567890".to_string(),
    ];
    for i in 0..450 {
        raw_lines.push(format!(
            "line-{i:04}: diagnostic payload padding exceeding twenty kilobytes"
        ));
    }
    raw_lines.push("TAIL_ANCHOR: end".to_string());
    let oversized_ascii = raw_lines.join("\n");
    assert!(oversized_ascii.len() > 20_480);

    let capped_with_ccr =
        cap_native_tool_output("read_file", &oversized_ascii, Some(&engine));
    assert!(capped_with_ccr.len() <= cap);
    assert!(capped_with_ccr.contains("HEAD_ANCHOR: start"));
    assert!(capped_with_ccr.contains("TAIL_ANCHOR: end"));
    assert!(capped_with_ccr.contains("<<ccr:"));
    assert!(!capped_with_ccr.contains("sk-testsecretkeyvalue1234567890"));
    assert!(capped_with_ccr.contains("[REDACTED]"));

    let ws = temp_workspace("tool-cap");
    let mut body = String::from("HEAD_ANCHOR\n");
    for i in 0..800 {
        body.push_str(&format!("l{i:03} 日本語データ出力\n"));
    }
    body.push_str("TAIL_ANCHOR");
    std::fs::write(ws.join("oversized.txt"), &body).unwrap();

    let registry = NativeToolRegistry::new();
    let raw_read = registry.execute(&ws, "read_file", json!({ "path": "oversized.txt" }));
    assert!(raw_read.ok);
    assert!(
        raw_read.content.len() > 20_480,
        "expected raw tool output > 20 KB, got {} bytes",
        raw_read.content.len()
    );

    let provider = ScriptedProvider::new(vec![
        vec![
            NativeStreamChunk::ToolCallStart {
                id: "big_cap_call".into(),
                name: "read_file".into(),
            },
            NativeStreamChunk::ToolCallDelta {
                id: "big_cap_call".into(),
                arguments_delta: r#"{"path":"oversized.txt"}"#.into(),
            },
            NativeStreamChunk::Done,
        ],
        vec![
            NativeStreamChunk::TextDelta("Done reading.".into()),
            NativeStreamChunk::Done,
        ],
    ]);

    let mut config = ReactLoopConfig::new(test_endpoint(None), ws.clone());
    config.permission_mode = NativePermissionMode::ReadOnly;
    let mut history = Vec::new();
    let cancel = AtomicBool::new(false);
    let mut session_approved = false;
    let mut events = Vec::new();

    let outcome = run_react_loop(
        &provider,
        &registry,
        &config,
        &mut history,
        "Read oversized.txt",
        &cancel,
        None,
        &mut session_approved,
        &mut |ev| events.push(ev),
    )
    .unwrap();
    assert_eq!(outcome.steps_executed, 2);

    let tool_msg = history
        .iter()
        .find(|m| m.role == NativeRole::Tool && m.tool_call_id.as_deref() == Some("big_cap_call"))
        .expect("tool message in history");
    assert!(
        tool_msg.content.len() <= cap,
        "tool message exceeded 16 KB cap: {} bytes",
        tool_msg.content.len()
    );
    assert!(tool_msg.content.contains("HEAD_ANCHOR"));
    assert!(tool_msg.content.contains("TAIL_ANCHOR"));

    let seen = provider.seen_requests.lock().unwrap();
    let sent_tool_msg = seen[1]
        .messages
        .iter()
        .find(|m| m.role == NativeRole::Tool && m.tool_call_id.as_deref() == Some("big_cap_call"))
        .expect("tool message sent to provider");
    assert!(sent_tool_msg.content.len() <= cap);

    let _ = std::fs::remove_dir_all(&ws);
}
