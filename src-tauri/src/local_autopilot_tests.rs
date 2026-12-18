use super::*;

fn sample_turn(mode: &str, turns_completed: i64, transcript: &str) -> AcceptedTurn {
    AcceptedTurn {
        agent_id: "agent-1".to_string(),
        agent_name: "Builder".to_string(),
        surface: "thread".to_string(),
        thread_id: Some("thread-1".to_string()),
        workspace_id: None,
        mode: mode.to_string(),
        task: "Ship feature".to_string(),
        engine: "claude-code".to_string(),
        transcript: transcript.to_string(),
        turns_completed,
        previous_prompts: Vec::new(),
        objective: None,
        max_turns: 12,
        max_wall_clock_mins: 20,
        started_at_unix_ms: None,
        verification_gates: Vec::new(),
        verification_results: Vec::new(),
        announce_via_argos: false,
        is_v2: true,
    }
}

#[test]
fn evaluate_autopilot_turn_handles_wait_prompt_advance_and_complete() {
    let busy = sample_turn("complete", 1, "Compiling kite-code v0.1.0...");
    let wait_res = evaluate_autopilot_turn(&busy, 59);
    assert_eq!(wait_res["action"], "wait");

    let first = sample_turn("complete", 0, "");
    let prompt_res = evaluate_autopilot_turn(&first, 60);
    assert_eq!(prompt_res["action"], "prompt");
    assert!(!prompt_res["prompt"].as_str().unwrap().is_empty());

    let done_turn = sample_turn("complete", 1, "All tests passed in 1.2s");
    let complete_res = evaluate_autopilot_turn(&done_turn, 59);
    assert_eq!(complete_res["action"], "complete");

    let dream_turn = sample_turn("dream", 1, "All tests passed in 1.2s");
    let advance_res = evaluate_autopilot_turn(&dream_turn, 239);
    assert_eq!(advance_res["action"], "advance");
}

#[test]
fn evaluate_autopilot_with_runner_uses_provider_json_and_falls_back_offline() {
    let turn = sample_turn("complete", 1, "Implemented auth handler.");
    let llm_res = evaluate_autopilot_with_runner(&turn, 11, 10_000, |_prov, _prompt| {
        Ok("```json\n{\"action\":\"prompt\",\"prompt\":\"Add unit tests for auth\",\"reason\":\"Missing tests\",\"objective\":\"Verify auth\"}\n```".to_string())
    });
    assert_eq!(llm_res["action"], "prompt");
    assert_eq!(llm_res["prompt"], "Add unit tests for auth");
    assert_eq!(llm_res["model"], "claude");

    let fallback_turn = sample_turn("complete", 1, "All tests passed");
    let offline_res =
        evaluate_autopilot_with_runner(&fallback_turn, 11, 10_000, |_p, _q| Err("offline".into()));
    assert_eq!(offline_res["action"], "complete");
}

#[test]
fn guardrails_stop_on_max_turns_wall_clock_and_repeated_prompt_loop() {
    let mut max_turn = sample_turn("complete", 12, "");
    max_turn.max_turns = 12;
    let res_turns = evaluate_autopilot_with_runner(&max_turn, 0, 100_000, |_, _| Err("off".into()));
    assert_eq!(res_turns["action"], "stuck");
    assert!(res_turns["reason"].as_str().unwrap().contains("Turn limit"));

    let mut wall_turn = sample_turn("complete", 1, "");
    wall_turn.max_wall_clock_mins = 10;
    wall_turn.started_at_unix_ms = Some(1_000);
    let res_wall =
        evaluate_autopilot_with_runner(&wall_turn, 10, 1_000 + 10 * 60_000, |_, _| Err("off".into()));
    assert_eq!(res_wall["action"], "stuck");
    assert!(res_wall["reason"].as_str().unwrap().contains("Wall-clock"));

    let mut loop_turn = sample_turn("complete", 2, "");
    loop_turn.previous_prompts = vec!["Run tests".into(), "Run tests".into()];
    let res_loop = evaluate_autopilot_with_runner(&loop_turn, 10, 10_000, |_, _| Err("off".into()));
    assert_eq!(res_loop["action"], "stuck");
    assert!(res_loop["reason"].as_str().unwrap().contains("Loop detected"));
}

#[test]
fn verification_gates_require_verify_step_and_prompt_on_failure() {
    let mut turn = sample_turn("complete", 1, "All tests passed");
    turn.verification_gates = vec!["npx tsc --noEmit".to_string()];

    let verify_res = evaluate_autopilot_with_runner(&turn, 10, 10_000, |_, _| Err("off".into()));
    assert_eq!(verify_res["action"], "verify");
    assert_eq!(verify_res["gates"], json!(["npx tsc --noEmit"]));

    turn.verification_results = vec![VerificationGateResult {
        command: "npx tsc --noEmit".to_string(),
        passed: false,
        output: "TS2322 type mismatch".to_string(),
    }];
    let fail_res = evaluate_autopilot_with_runner(&turn, 10, 10_000, |_, _| Err("off".into()));
    assert_eq!(fail_res["action"], "prompt");
    assert!(fail_res["prompt"].as_str().unwrap().contains("TS2322"));

    turn.verification_results = vec![VerificationGateResult {
        command: "npx tsc --noEmit".to_string(),
        passed: true,
        output: "ok".to_string(),
    }];
    let pass_res = evaluate_autopilot_with_runner(&turn, 10, 10_000, |_, _| Err("off".into()));
    assert_eq!(pass_res["action"], "complete");
}

#[test]
fn verification_gate_allowlist_blocks_shell_injection_and_runs_safe_commands() {
    let unsafe_err =
        execute_verification_gates_with(&["npx tsc && rm -rf /".to_string()], None, |_, _, _| {
            Ok((true, String::new()))
        })
        .expect_err("must reject shell operators");
    assert!(unsafe_err.contains("disallowed shell operators"));

    let ok = execute_verification_gates_with(
        &["npx tsc --noEmit".to_string(), "cargo test agents".to_string()],
        None,
        |prog, _args, _dir| Ok((prog == "npx", format!("ran {prog}"))),
    )
    .unwrap();
    assert_eq!(ok["allPassed"], false);
    assert_eq!(ok["results"][0]["passed"], true);
    assert_eq!(ok["results"][1]["passed"], false);
}

#[test]
fn parse_autopilot_accepts_thread_surface_without_terminal_uuids() {
    let req = json!({
        "supportedSchemaVersion": 2,
        "surface": "thread",
        "agentId": "agent-1",
        "agentName": "Orion",
        "threadId": "thread-abc",
        "maxTurns": 8,
        "verificationGates": ["npx tsc --noEmit"],
        "announceViaArgos": true,
        "turn": {
            "supportedSchemaVersion": 1,
            "task": "",
            "mode": "complete",
            "engine": "antigravity",
            "transcript": "assistant: ready",
            "turnsCompleted": 0,
            "previousPrompts": [],
            "objective": null,
            "objectivesCompleted": 0,
            "completedObjectives": []
        }
    });
    let parsed = parse_autopilot(&req).expect("should parse thread payload");
    assert_eq!(parsed.surface, "thread");
    assert_eq!(parsed.thread_id.as_deref(), Some("thread-abc"));
    assert_eq!(parsed.max_turns, 8);
    assert!(parsed.announce_via_argos);
}

#[test]
fn resolve_turn_transcript_uses_non_empty_input_or_terminal_fallback() {
    assert_eq!(resolve_turn_transcript("live output", ""), "live output");
    assert_eq!(resolve_turn_transcript("   ", ""), "");
}

#[test]
fn parse_llm_decision_json_unpacks_antigravity_codex_and_claude_envelopes() {
    let agy_deltas = [
        r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"{\"action\":\"prompt\","}}"#,
        r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"\"prompt\":\"Run cargo test\",\"reason\":\"Need verification\"}"}}"#,
    ]
    .join("\n");
    let parsed_agy_deltas = parse_llm_decision_json(&agy_deltas, 9).expect("agy deltas should parse");
    assert_eq!(parsed_agy_deltas["action"], "prompt");
    assert_eq!(parsed_agy_deltas["prompt"], "Run cargo test");
    assert_eq!(parsed_agy_deltas["turnsRemaining"], 9);

    let agy_snapshot = r#"{"event":"step_update","step_update":{"step_type":"agent_response","text_delta":"{\"action\":\"complete\","}}
{"event":"step_update","step_update":{"step_type":"agent_response","text":"{\"action\":\"complete\",\"reason\":\"All checks green\",\"objective\":\"Ship\"}"}}"#;
    let parsed_agy_snap = parse_llm_decision_json(agy_snapshot, 5).expect("agy snapshot should parse cleanly");
    assert_eq!(parsed_agy_snap["action"], "complete");
    assert_eq!(parsed_agy_snap["reason"], "All checks green");

    let agy_content = r#"{"event":"step_update","step_update":{"step_type":"agent_response","content":"{\"action\":\"wait\",\"reason\":\"Still compiling\"}"}}"#;
    let parsed_agy_content = parse_llm_decision_json(agy_content, 4).expect("agy content should parse");
    assert_eq!(parsed_agy_content["action"], "wait");

    let codex_ndjson = [
        r#"{"type":"thread.started","thread_id":"th-1"}"#,
        r#"{"type":"item.completed","item":{"id":"it-1","type":"agent_message","text":"```json\n{\"action\":\"advance\",\"prompt\":\"Implement S2\",\"reason\":\"Ready\",\"objective\":\"S2\"}\n```"}}"#,
    ]
    .join("\n");
    let parsed_codex = parse_llm_decision_json(&codex_ndjson, 7).expect("codex item.completed should parse");
    assert_eq!(parsed_codex["action"], "advance");
    assert_eq!(parsed_codex["prompt"], "Implement S2");

    let claude_ndjson = [
        r#"{"type":"assistant","message":{"content":[{"type":"text","text":"Working..."}]}}"#,
        r#"{"type":"result","result":"{\"action\":\"complete\",\"reason\":\"Verified\",\"objective\":\"Done\"}"}"#,
    ]
    .join("\n");
    let parsed_claude = parse_llm_decision_json(&claude_ndjson, 3).expect("claude result should parse");
    assert_eq!(parsed_claude["action"], "complete");
    assert_eq!(parsed_claude["reason"], "Verified");
}

#[test]
fn windows_cmd_gate_resolution_and_cwd_resolution_work() {
    let temp_dir = std::env::temp_dir().join(format!("kite-ap-gate-{}", Uuid::new_v4().simple()));
    std::fs::create_dir_all(&temp_dir).unwrap();
    let resolved = resolve_gate_cwd(Some(&temp_dir.to_string_lossy())).expect("existing directory resolves");
    assert_eq!(resolved, temp_dir);

    let res = execute_verification_gates_with(
        &["npx tsc --noEmit".to_string(), "npm test".to_string()],
        Some(&temp_dir),
        |prog, args, cwd| {
            assert!(cwd.is_some());
            assert!(matches!(prog, "npx" | "npm"));
            #[cfg(windows)]
            {
                assert!(matches!(
                    std::path::Path::new(prog).file_name().and_then(|s| s.to_str()),
                    Some("npx") | Some("npm")
                ));
            }
            Ok((true, format!("{prog} {} ok", args.join(" "))))
        },
    )
    .expect("gates should execute");
    assert_eq!(res["allPassed"], true);
    assert_eq!(res["results"][0]["command"], "npx tsc --noEmit");
    assert_eq!(res["results"][1]["command"], "npm test");
    let _ = std::fs::remove_dir_all(&temp_dir);
}

#[test]
fn guardrails_escalate_immediately_when_loop_guard_aborted_is_true() {
    let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
    let lg = kite_ctx::loop_guard::LoopGuardStore::new(store.clone());

    let mut guard = kite_ctx::loop_guard::TurnGuard::new("ap-sess-1", "kite", "repo-1");
    guard.aborted = true;
    lg.save_turn(&guard).unwrap();

    assert!(loop_guard_aborted_for_session(&store, "ap-sess-1"));
    assert!(!loop_guard_aborted_for_session(&store, "ap-sess-missing"));

    let turn = sample_turn("complete", 2, "Still trying to fix test.");
    let decision = evaluate_autopilot_with_runner_and_guard(
        &turn,
        8,
        10_000,
        loop_guard_aborted_for_session(&store, "ap-sess-1"),
        |_, _| panic!("runner must not be called when loop_guard_aborted is true"),
    );
    assert_eq!(decision["action"], "stuck");
    assert!(decision["reason"]
        .as_str()
        .unwrap()
        .contains("Loop guard escalated"));
}

#[test]
fn verification_gate_allowlist_requires_exact_tokens_and_rejects_metachars() {
    assert!(is_safe_verification_gate("npx vitest run foo.test.ts").is_ok());
    assert!(is_safe_verification_gate("cargo test -p kite-ctx").is_ok());
    assert!(is_safe_verification_gate("pytest tests/").is_ok());
    assert!(is_safe_verification_gate("go test ./...").is_ok());

    for bad in [
        "pytest_evil",
        "npm test && calc",
        "cargo test_evil",
        "npx vitest (calc)",
        "npm test %PATH%",
        "npx tsc ^calc",
    ] {
        assert!(
            is_safe_verification_gate(bad).is_err(),
            "expected `{bad}` to be rejected by verification gate allowlist"
        );
    }
}

#[test]
fn estop_blocks_autopilot_next_and_verification_gates() {
    struct EstopResetGuard {
        was_active: bool,
    }
    impl Drop for EstopResetGuard {
        fn drop(&mut self) {
            if !self.was_active {
                crate::estop::resume_estop_inner();
            }
        }
    }

    let was_active = crate::estop::is_estop_active();
    let _guard = EstopResetGuard { was_active };
    crate::estop::activate_estop_inner(
        Some("unit test estop".to_string()),
        Some("test".to_string()),
    );

    let next = autopilot_next_sync(Some(json!({ "agentId": "a1", "objective": "test" })));
    assert_eq!(next["action"], "stuck");
    assert!(next["reason"].as_str().unwrap_or("").contains("ESTOP"));

    let gate_err = run_autopilot_verification_gates_sync(Some(json!({
        "gates": ["cargo test -p kite-ctx"]
    })))
    .expect_err("verification gates must fail when ESTOP is active");
    assert!(gate_err.contains("ESTOP"));
}
