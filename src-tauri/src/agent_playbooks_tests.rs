use super::*;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

#[test]
fn resolve_playbook_waves_orders_parallel_and_serial_stages_and_rejects_cycles() {
    let valid = PlaybookDefinition {
        id: "pb-1".into(),
        name: "Feature Pipeline".into(),
        description: "Explore -> Implement -> Review".into(),
        stages: vec![
            PlaybookStage {
                stage_id: "explore-code".into(),
                title: "Explore Code".into(),
                agent_profile_id: "a1".into(),
                prompt_template: "Map files".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
            PlaybookStage {
                stage_id: "explore-docs".into(),
                title: "Explore Docs".into(),
                agent_profile_id: "a2".into(),
                prompt_template: "Check ODDs".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
            PlaybookStage {
                stage_id: "implement".into(),
                title: "Implement".into(),
                agent_profile_id: "a3".into(),
                prompt_template: "Write patch".into(),
                depends_on: vec!["explore-code".into(), "explore-docs".into()],
                workspace_mode: "share".into(),
                handoff_keys: vec!["patch-notes".into()],
            },
        ],
        created_at_unix_ms: 1,
        updated_at_unix_ms: 1,
    };
    let waves = resolve_playbook_waves(&valid).unwrap();
    assert_eq!(waves.len(), 2);
    assert_eq!(waves[0].len(), 2);
    assert_eq!(waves[1][0].stage_id, "implement");

    let cycle = PlaybookDefinition {
        stages: vec![
            PlaybookStage {
                stage_id: "a".into(),
                title: "A".into(),
                agent_profile_id: "a1".into(),
                prompt_template: "A".into(),
                depends_on: vec!["b".into()],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
            PlaybookStage {
                stage_id: "b".into(),
                title: "B".into(),
                agent_profile_id: "a2".into(),
                prompt_template: "B".into(),
                depends_on: vec!["a".into()],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
        ],
        ..valid
    };
    assert!(resolve_playbook_waves(&cycle).unwrap_err().contains("cycle"));
}

#[test]
fn playbook_runner_writes_shared_context_handoffs_and_halts_on_failure_with_retry() {
    let dir = std::env::temp_dir().join(format!("kite-pb-test-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let ctx = ContextEngine::open_in_memory().unwrap();

    let pb = PlaybookDefinition {
        id: "pb-2".into(),
        name: "Audit & Fix".into(),
        description: "Two-stage test".into(),
        stages: vec![
            PlaybookStage {
                stage_id: "scan".into(),
                title: "Scan".into(),
                agent_profile_id: "ag-1".into(),
                prompt_template: "Scan repo".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec!["scan-findings".into()],
            },
            PlaybookStage {
                stage_id: "fix".into(),
                title: "Fix".into(),
                agent_profile_id: "ag-2".into(),
                prompt_template: "Fix findings".into(),
                depends_on: vec!["scan".into()],
                workspace_mode: "share".into(),
                handoff_keys: vec![],
            },
        ],
        created_at_unix_ms: 1,
        updated_at_unix_ms: 1,
    };
    save_playbooks_at(&dir, &[pb.clone()]).unwrap();

    let fail_second = AtomicBool::new(true);
    let seen_prompts: Mutex<Vec<String>> = Mutex::new(Vec::new());
    let runner = |stage: &PlaybookStage, _run: &PlaybookRunRecord, prompt: &str| {
        seen_prompts.lock().unwrap().push(prompt.to_string());
        if stage.stage_id == "fix" && fail_second.load(Ordering::SeqCst) {
            return Err("Transient compile failure".to_string());
        }
        Ok((
            Some(format!("thread-{}", stage.stage_id)),
            format!("Output from {}", stage.stage_id),
        ))
    };

    let halted = run_playbook_at(&dir, &pb, None, "Check crate", Some(&ctx), &runner).unwrap();
    assert_eq!(halted.status, "halted");
    assert_eq!(halted.stages[0].status, "succeeded");
    assert_eq!(halted.stages[1].status, "failed");
    // Stage 2 received SharedContext handoff from Stage 1
    assert!(seen_prompts.lock().unwrap()[1].contains("Output from scan"));

    // Retry Stage 2 now succeeding
    fail_second.store(false, Ordering::SeqCst);
    let resumed = retry_playbook_stage_at(
        &dir,
        &halted.run_id,
        "fix",
        "Check crate",
        Some(&ctx),
        &runner,
    )
    .unwrap();
    assert_eq!(resumed.status, "succeeded");
    assert_eq!(resumed.stages[1].status, "succeeded");

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn parallel_wave_execution_runs_independent_stages_concurrently_and_propagates_real_output() {
    let dir = std::env::temp_dir().join(format!("kite-pb-par-{}", Uuid::new_v4()));
    fs::create_dir_all(&dir).unwrap();
    let ctx = ContextEngine::open_in_memory().unwrap();

    let pb = PlaybookDefinition {
        id: "pb-par".into(),
        name: "Parallel Wave".into(),
        description: "Two wave-0 stages in parallel then wave-1".into(),
        stages: vec![
            PlaybookStage {
                stage_id: "s1".into(),
                title: "Stage One".into(),
                agent_profile_id: "ag-a".into(),
                prompt_template: "Part A".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec!["a-key".into()],
            },
            PlaybookStage {
                stage_id: "s2".into(),
                title: "Stage Two".into(),
                agent_profile_id: "ag-b".into(),
                prompt_template: "Part B".into(),
                depends_on: vec![],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
            PlaybookStage {
                stage_id: "s3".into(),
                title: "Combine".into(),
                agent_profile_id: "ag-c".into(),
                prompt_template: "Synthesize".into(),
                depends_on: vec!["s1".into(), "s2".into()],
                workspace_mode: "inherit".into(),
                handoff_keys: vec![],
            },
        ],
        created_at_unix_ms: 1,
        updated_at_unix_ms: 1,
    };
    save_playbooks_at(&dir, &[pb.clone()]).unwrap();

    let in_wave_zero = AtomicUsize::new(0);
    let max_concurrent = AtomicUsize::new(0);
    let wave_one_prompt = Mutex::new(String::new());

    let runner = |stage: &PlaybookStage, _run: &PlaybookRunRecord, prompt: &str| {
        if stage.stage_id == "s1" || stage.stage_id == "s2" {
            let cur = in_wave_zero.fetch_add(1, Ordering::SeqCst) + 1;
            max_concurrent.fetch_max(cur, Ordering::SeqCst);
            std::thread::sleep(Duration::from_millis(80));
            in_wave_zero.fetch_sub(1, Ordering::SeqCst);
            return Ok((Some(format!("th-{}", stage.stage_id)), format!("Real output {}", stage.stage_id)));
        }
        *wave_one_prompt.lock().unwrap() = prompt.to_string();
        Ok((Some("th-s3".into()), "Combined synthesis".into()))
    };

    let run = run_playbook_at(&dir, &pb, None, "Ship", Some(&ctx), &runner).unwrap();
    assert_eq!(run.status, "succeeded");
    assert_eq!(max_concurrent.load(Ordering::SeqCst), 2, "wave 0 stages must execute concurrently");

    let combined_prompt = wave_one_prompt.lock().unwrap().clone();
    assert!(combined_prompt.contains("Real output s1"));
    assert!(combined_prompt.contains("Real output s2"));

    // Verify SharedContextStore telemetry retrieval uses canonical (run_id, agent_id, "kite", "playbook-runner") order
    let fetched = read_upstream_handoffs(Some(&ctx), &run.run_id, &pb.stages[2]);
    assert_eq!(fetched.len(), 2);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn antigravity_stage_runner_executes_real_thread_and_propagates_errors() {
    let ag_id = format!("ag-agy-{}", Uuid::new_v4().simple());
    struct CleanupGuard {
        agent_id: String,
        prefix: String,
    }
    impl Drop for CleanupGuard {
        fn drop(&mut self) {
            if let Ok(mut list) = agents().lock() {
                list.retain(|a| a.id != self.agent_id);
            }
            if let Ok(mut list) = crate::persist::threads().lock() {
                list.retain(|t| {
                    !t.get("title")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .starts_with(&self.prefix)
                });
            }
        }
    }
    let prefix = format!("Playbook: AgyReal-{}", Uuid::new_v4().simple());
    let _guard = CleanupGuard {
        agent_id: ag_id.clone(),
        prefix: prefix.clone(),
    };

    {
        let mut list = agents().lock().unwrap();
        list.push(crate::persist::AgentProfile {
            id: ag_id.clone(),
            name: "Ship Guard".into(),
            engine: "antigravity".into(),
            purpose: "Verify".into(),
            brief: "Verify".into(),
            avatar: None,
            created_at_unix_ms: 1,
            pinned: false,
            order: 99,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("acceptEdits".into()),
            default_plan: Some(false),
            default_model: Some("claude-sonnet-4-6".into()),
            default_provider_options: vec![json!({ "id": "effort", "value": "high" })],
            place_display_names: Vec::new(),
            disabled_plugin_ids: Vec::new(),
            proactive_posture: None,
            default_node_id: None,
        });
    }

    let stage = PlaybookStage {
        stage_id: "agy-stage".into(),
        title: "Agy Stage".into(),
        agent_profile_id: ag_id.clone(),
        prompt_template: "Inspect".into(),
        depends_on: vec![],
        workspace_mode: "inherit".into(),
        handoff_keys: vec![],
    };
    let run = PlaybookRunRecord {
        run_id: format!("pbrun-{}", Uuid::new_v4()),
        playbook_id: "pb-agy".into(),
        playbook_name: prefix.clone(),
        status: "running".into(),
        started_at_unix_ms: 1,
        finished_at_unix_ms: None,
        workspace_id: None,
        stages: vec![],
    };

    // Background settler watches for the newly created Antigravity thread's live turn and settles it with real output
    let expected_title = format!("Playbook: {prefix} · Agy Stage");
    let settler = std::thread::spawn(move || {
        for _ in 0..100 {
            let found = {
                let all = crate::persist::threads().lock().unwrap();
                all.iter()
                    .find(|t| t.get("title").and_then(Value::as_str) == Some(expected_title.as_str()))
                    .and_then(|t| t.get("id").and_then(Value::as_str).map(str::to_string))
            };
            if let Some(tid) = found {
                let run_id_opt = {
                    let live = crate::chat::runtime::live_turns().lock().unwrap();
                    live.by_thread.get(&tid).cloned()
                };
                if let Some(rid) = run_id_opt {
                    {
                        let mut live = crate::chat::runtime::live_turns().lock().unwrap();
                        if let Some(r) = live.runs.get_mut(&rid) {
                            r.assistant_text = "Verified clean diff on antigravity.".to_string();
                        }
                    }
                    crate::chat::runtime::finish_run(&rid, true, false, "");
                    return tid;
                }
            }
            std::thread::sleep(Duration::from_millis(15));
        }
        panic!("timed out waiting for antigravity stage thread turn");
    });

    let (tid_opt, settled_output) = default_stage_runner(&stage, &run, "Run check")
        .expect("antigravity stage must run through real chat turn");
    let settled_tid = settler.join().unwrap();
    assert_eq!(tid_opt.as_deref(), Some(settled_tid.as_str()));
    assert_eq!(settled_output, "Verified clean diff on antigravity.");

    // Confirm configure_thread applied profile defaults on the created antigravity thread
    let thread_snapshot = {
        let all = crate::persist::threads().lock().unwrap();
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(settled_tid.as_str()))
            .cloned()
            .unwrap()
    };
    assert_eq!(thread_snapshot["provider"], "antigravity");
    assert_eq!(thread_snapshot["model"], "claude-sonnet-4-6");
    assert_eq!(thread_snapshot["mode"], "acceptEdits");
    assert_eq!(thread_snapshot["effort"], "high");

    // Error propagation via await_turn_settlement
    let err_tid = crate::chat::create_thread(Some(&ag_id), &format!("{prefix}-err"), "antigravity", None)["id"]
        .as_str()
        .unwrap()
        .to_string();
    let err_run = crate::chat::start_turn(&err_tid, Some(&ag_id), "Fail", Vec::new(), None)["runId"]
        .as_str()
        .unwrap()
        .to_string();
    let err_run_clone = err_run.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        crate::chat::runtime::finish_run(&err_run_clone, false, false, "CLI failed with exit 1");
    });
    let err = await_turn_settlement(&err_tid, &err_run, Duration::from_secs(5))
        .expect_err("error turn must fail stage");
    assert!(err.contains("CLI failed"), "got: {err}");
}

#[test]
fn await_turn_settlement_preserves_large_json_output_without_12k_truncation() {
    let tid = crate::chat::create_thread(None, "Campaign Scout Large JSON", "antigravity", None)["id"]
        .as_str()
        .unwrap()
        .to_string();
    let run_id = crate::chat::start_turn(&tid, None, "Scout prompt", Vec::new(), None)["runId"]
        .as_str()
        .unwrap()
        .to_string();

    let big_payload = serde_json::json!({
        "title": "Large Scout JSON > 12KB",
        "focusId": "f1",
        "problemEvidence": [
            format!("src/Card.tsx:123 - <WireframePreview imageFailed={{true}} /> {}", "a".repeat(14_000))
        ],
        "proposedChange": "Fix race",
        "expectedUserValue": "Stable previews",
        "verificationPlan": "vitest",
        "tier": "tier2",
        "nonGoals": [],
        "focusSolid": false
    })
    .to_string();
    assert!(big_payload.len() > 14_000);

    let rid_clone = run_id.clone();
    let expected_clone = big_payload.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            if let Some(r) = live.runs.get_mut(&rid_clone) {
                r.assistant_text = expected_clone;
            }
        }
        crate::chat::runtime::finish_run(&rid_clone, true, false, "");
    });

    let output = await_turn_settlement(&tid, &run_id, Duration::from_secs(5))
        .expect("large JSON turn should settle cleanly");
    assert_eq!(output.len(), big_payload.len());
    let parsed = crate::agent_campaigns::debate::parse_candidate_proposal(&output, "f1")
        .expect("full untruncated >14KB JSON must parse cleanly");
    assert_eq!(parsed.title, "Large Scout JSON > 12KB");
}

#[test]
fn await_turn_settlement_prefers_watchdog_notice_over_progress_text_on_error() {
    let tid = crate::chat::create_thread(None, "Campaign Build Watchdog", "antigravity", None)["id"]
        .as_str()
        .unwrap()
        .to_string();
    let run_id = crate::chat::start_turn(&tid, None, "Build prompt", Vec::new(), None)["runId"]
        .as_str()
        .unwrap()
        .to_string();

    let tid_clone = tid.clone();
    let rid_clone = run_id.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(20));
        {
            let mut live = crate::chat::runtime::live_turns().lock().unwrap();
            if let Some(r) = live.runs.get_mut(&rid_clone) {
                r.assistant_text = "Waiting for cargo test...\n\nWaiting for verify:gate:fast...".to_string();
            }
        }
        {
            let mut all = crate::persist::threads().lock().unwrap();
            if let Some(t) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_clone.as_str()))
            {
                if let Some(arr) = t.get_mut("items").and_then(Value::as_array_mut) {
                    arr.push(serde_json::json!({
                        "id": "n_watchdog_test",
                        "kind": "notice",
                        "text": "Autonomous agent run exceeded maxDurationSecs (1800s) and was stopped.",
                        "streaming": false
                    }));
                }
            }
        }
        crate::chat::runtime::finish_run(
            &rid_clone,
            false,
            false,
            "Autonomous agent run exceeded maximum duration of 1800s.",
        );
    });

    let err = await_turn_settlement(&tid, &run_id, Duration::from_secs(5))
        .expect_err("watchdog-stopped build turn must return error");
    assert!(
        err.contains("maxDurationSecs (1800s)"),
        "expected watchdog timeout notice instead of assistant progress text, got: {err}"
    );
    assert!(
        !err.contains("Waiting for cargo test"),
        "progress text must not mask the timeout reason, got: {err}"
    );
}

#[test]
fn estop_blocks_run_agent_playbook() {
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

    let err = run_agent_playbook(Some(json!({ "playbookId": "pb-estop" })))
        .expect_err("run_agent_playbook must fail when ESTOP is active");
    assert!(err.contains("ESTOP"));
}
