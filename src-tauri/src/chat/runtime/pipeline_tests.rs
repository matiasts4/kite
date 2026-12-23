use super::*;

#[test]
fn host_approval_broker_handles_always_allow_timeout_and_cancellation() {
    let aid = format!("ag-pipe-{}", Uuid::new_v4());
    let tid = format!("th-pipe-{}", Uuid::new_v4());
    let rid = format!("run-pipe-{}", Uuid::new_v4());

    {
        let mut list = threads().lock().unwrap();
        list.push(json!({
            "id": tid,
            "status": "running",
            "profileId": aid,
            "items": [],
            "pendingApproval": Value::Null,
        }));
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid.clone(), rid.clone());
        live.runs.insert(
            rid.clone(),
            super::super::state::TurnRun {
                revision: "rev".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "a1".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    // 1. Timeout returns Deny and clears pendingApproval
    let timed_out = request_host_tool_approval(
        &tid,
        Some(&aid),
        "kite_tasks",
        "tasks",
        "Allow kite_tasks?",
        "create task",
        "medium",
        "Write task",
        Duration::from_millis(25),
    )
    .unwrap();
    assert_eq!(timed_out, ApprovalDecision::Deny);
    {
        let list = threads().lock().unwrap();
        let t = list
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .unwrap();
        assert!(t["pendingApproval"].is_null());
        assert_eq!(t["status"], "running");
    }

    // 2. AlwaysAllow updates SQLite policy to "allow" and does NOT send ACP frame
    let tid_clone = tid.clone();
    let responder = std::thread::spawn(move || {
        for _ in 0..80 {
            let req_id = {
                let list = threads().lock().unwrap();
                list.iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_clone.as_str()))
                    .and_then(|t| t.pointer("/pendingApproval/id").and_then(Value::as_str))
                    .map(str::to_string)
            };
            if let Some(id) = req_id {
                assert!(id.starts_with("host-req-"));
                write_approval_to_run(&tid_clone, &id, "alwaysAllow");
                return;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    });

    let decision = request_host_tool_approval(
        &tid,
        Some(&aid),
        "kite_diff",
        "diff",
        "Allow kite_diff?",
        "inspect diff",
        "low",
        "Read diff",
        Duration::from_secs(2),
    )
    .unwrap();
    responder.join().unwrap();
    assert_eq!(decision, ApprovalDecision::AlwaysAllow);
    let cfg = crate::agents::load_agent_autonomy_config(&aid);
    assert_eq!(
        cfg.tool_policies.get("diff").map(String::as_str),
        Some("allow")
    );

    // 3. Cancellation unblocks pending waiter with DenyAndStop
    let tid_cancel = tid.clone();
    let canceller = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(30));
        cancel_host_approvals_for_thread(&tid_cancel);
    });
    let cancelled = request_host_tool_approval(
        &tid,
        Some(&aid),
        "kite_tasks",
        "tasks",
        "Allow kite_tasks?",
        "update task",
        "medium",
        "Write task",
        Duration::from_secs(2),
    )
    .unwrap();
    canceller.join().unwrap();
    assert_eq!(cancelled, ApprovalDecision::DenyAndStop);

    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(&rid);
        live.by_thread.remove(&tid);
    }
    threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
}

#[test]
fn delta_flush_scheduler_flushes_on_single_worker_thread_and_keeps_earliest_deadline() {
    use std::collections::HashSet;
    use std::thread::ThreadId;

    struct TestScheduler {
        shared: Arc<(Mutex<DeltaScheduleState>, Condvar)>,
        worker: Option<std::thread::JoinHandle<()>>,
    }
    impl Drop for TestScheduler {
        fn drop(&mut self) {
            let (lock, cvar) = &*self.shared;
            if let Ok(mut state) = lock.lock() {
                state.stopped = true;
                cvar.notify_all();
            }
            if let Some(handle) = self.worker.take() {
                let _ = handle.join();
            }
        }
    }

    let shared = Arc::new((Mutex::new(DeltaScheduleState::default()), Condvar::new()));
    let flushed: Arc<Mutex<Vec<(String, String, String, ThreadId, Option<String>)>>> =
        Arc::new(Mutex::new(Vec::new()));
    let worker_shared = Arc::clone(&shared);
    let worker_flushed = Arc::clone(&flushed);
    let worker = std::thread::Builder::new()
        .name("kite-delta-flush-test".to_string())
        .spawn(move || {
            DeltaFlushScheduler::run_loop(worker_shared, move |tid, rid, aid| {
                let current = std::thread::current();
                worker_flushed.lock().unwrap().push((
                    tid.to_string(),
                    rid.to_string(),
                    aid.to_string(),
                    current.id(),
                    current.name().map(str::to_string),
                ));
            });
        })
        .unwrap();
    let _guard = TestScheduler {
        shared: Arc::clone(&shared),
        worker: Some(worker),
    };

    let now = Instant::now();
    let d_early = now + Duration::from_millis(25);
    let d_later = now + Duration::from_millis(400);
    // Repeatedly scheduling the same run_id must keep the earliest deadline (d_early), not push out to d_later.
    DeltaFlushScheduler::schedule_in(&shared, "t-1", "r-1", "a-1", d_early);
    DeltaFlushScheduler::schedule_in(&shared, "t-1", "r-1", "a-1", d_later);
    // Schedule a second run and a third that gets cleared before due.
    DeltaFlushScheduler::schedule_in(&shared, "t-2", "r-2", "a-2", now + Duration::from_millis(35));
    DeltaFlushScheduler::schedule_in(&shared, "t-3", "r-3", "a-3", now + Duration::from_millis(20));
    DeltaFlushScheduler::clear_in(&shared, "r-3");

    let wait_deadline = Instant::now() + Duration::from_millis(250);
    loop {
        if flushed.lock().unwrap().len() >= 2 || Instant::now() >= wait_deadline {
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    let calls = flushed.lock().unwrap();
    assert_eq!(calls.len(), 2, "r-1 and r-2 must flush without waiting 400ms; r-3 cleared");
    let thread_ids: HashSet<ThreadId> = calls.iter().map(|c| c.3).collect();
    assert_eq!(thread_ids.len(), 1, "all delta flushes must run on one thread");
    assert_eq!(calls[0].4.as_deref(), Some("kite-delta-flush-test"));
    let run_ids: HashSet<&str> = calls.iter().map(|c| c.1.as_str()).collect();
    assert!(run_ids.contains("r-1"));
    assert!(run_ids.contains("r-2"));
    assert!(!run_ids.contains("r-3"));
}

#[test]
fn singleton_delta_flush_scheduler_flushes_held_delta_to_live_run() {
    let tid = format!("th-delta-sched-{}", Uuid::new_v4());
    let rid = format!("run-delta-sched-{}", Uuid::new_v4());
    let aid = "asst-delta-1";

    {
        let mut list = threads().lock().unwrap();
        list.push(json!({
            "id": tid,
            "status": "running",
            "items": [],
        }));
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid.clone(), rid.clone());
        live.runs.insert(
            rid.clone(),
            super::super::state::TurnRun {
                revision: "rev".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: aid.into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    // First delta flushes immediately; second delta within DELTA_WINDOW is held and scheduled on singleton thread.
    let frame1 = json!({
        "params": {
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "text": "hello " }
            }
        }
    });
    let frame2 = json!({
        "params": {
            "update": {
                "sessionUpdate": "agent_message_chunk",
                "content": { "text": "world" }
            }
        }
    });
    assert!(apply_known_turn_pipeline(&tid, &rid, aid, &frame1));
    assert!(apply_known_turn_pipeline(&tid, &rid, aid, &frame2));

    let wait_deadline = Instant::now() + Duration::from_secs(1);
    loop {
        let text = live_turns()
            .lock()
            .unwrap()
            .runs
            .get(&rid)
            .map(|r| r.assistant_text.clone())
            .unwrap_or_default();
        if text == "hello world" || Instant::now() >= wait_deadline {
            assert_eq!(text, "hello world");
            break;
        }
        std::thread::sleep(Duration::from_millis(10));
    }

    clear_pending_delta_flush(&rid);
    pipeline_runs().lock().unwrap().remove(&rid);
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(&rid);
        live.by_thread.remove(&tid);
    }
    threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
}

#[test]
fn live_agent_tool_auto_approve_respects_full_access_proposal_grant_read_only_and_deny() {
    let created = crate::agents::create_agent(Some(json!({
        "name": "Macro Approval Agent",
        "engine": "antigravity",
        "brief": "Tests live permission resolution",
        "defaultMode": "fullAccess"
    })));
    let aid = created["id"].as_str().unwrap().to_string();

    // 1. Live fullAccess agent auto-approves routine shell/teammate even if thread mode is stale "supervised"
    let (eff_mode, auto_shell) = resolve_live_agent_tool_auto_approve(
        Some(&aid),
        "supervised",
        "antigravity",
        "bash",
        false,
        None,
    );
    assert_eq!(eff_mode, "fullAccess");
    assert!(auto_shell);

    let (_, auto_teammate) = resolve_live_agent_tool_auto_approve(
        Some(&aid),
        "supervised",
        "antigravity",
        "kite_teammate",
        false,
        None,
    );
    assert!(auto_teammate);

    // 2. Explicit "deny" in tool_policies overrides fullAccess and thread_proposal_approved
    let mut cfg = crate::agents::load_agent_autonomy_config(&aid);
    cfg.tool_policies.insert("shell".into(), "deny".into());
    crate::agents::save_agent_autonomy_config(&aid, &cfg).unwrap();
    let (_, denied_shell) = resolve_live_agent_tool_auto_approve(
        Some(&aid),
        "fullAccess",
        "antigravity",
        "bash",
        true,
        None,
    );
    assert!(!denied_shell, "explicit deny must never auto-approve");

    // 3. Safe read-only tools auto-approve even in supervised mode without proposal grant
    let (_, auto_read) = resolve_live_agent_tool_auto_approve(
        None,
        "supervised",
        "antigravity",
        "kite_ctx",
        false,
        None,
    );
    assert!(auto_read);

    // 4. Thread-scoped proposal approval grant auto-approves routine writes
    let tid = format!("th-grant-{}", Uuid::new_v4());
    assert!(!is_thread_proposal_approved(&tid));
    grant_thread_proposal_approval(&format!("thread:{tid}"));
    assert!(is_thread_proposal_approved(&tid));
    let (_, auto_write_after_grant) = resolve_live_agent_tool_auto_approve(
        None,
        "supervised",
        "antigravity",
        "write_file",
        is_thread_proposal_approved(&tid),
        None,
    );
    assert!(auto_write_after_grant);
    clear_session_auto_approved(&tid);

    // 5. Sensitive veto ALWAYS enforces Protected Shell, Sensitive Paths, and dangerous commands,
    // while allowing fullAccess / proposal-approved threads (including fullAccess routines)
    // outside those hard-protected zones.
    let routine_edit_eval = crate::sensitive_guard::SensitiveEvaluation {
        severity: "medium".to_string(),
        matched_modules: vec!["Chat".to_string()],
        matched_paths: vec!["src/components/Foo.tsx".to_string()],
        matches: vec![],
        reason: "feature edit".to_string(),
        is_built_in_locked: true,
        is_dangerous_command: false,
    };
    assert!(!should_veto_sensitive_action(
        &routine_edit_eval,
        true,
        false,
        true
    ));
    assert!(!should_veto_sensitive_action(
        &routine_edit_eval,
        true,
        true,
        true
    ));
    assert!(should_veto_sensitive_action(
        &routine_edit_eval,
        true,
        true,
        false
    ));

    let sensitive_paths_eval = crate::sensitive_guard::SensitiveEvaluation {
        severity: "high".to_string(),
        matched_modules: vec!["Sensitive Paths".to_string()],
        matched_paths: vec![".env.local".to_string()],
        matches: vec![],
        reason: "sensitive paths".to_string(),
        is_built_in_locked: true,
        is_dangerous_command: false,
    };
    assert!(should_veto_sensitive_action(
        &sensitive_paths_eval,
        true,
        true,
        true
    ));

    let protected_shell_eval = crate::sensitive_guard::SensitiveEvaluation {
        severity: "high".to_string(),
        matched_modules: vec!["Protected Shell".to_string()],
        matched_paths: vec!["src/components/TitleBar.tsx".to_string()],
        matches: vec![],
        reason: "protected shell".to_string(),
        is_built_in_locked: true,
        is_dangerous_command: false,
    };
    assert!(should_veto_sensitive_action(
        &protected_shell_eval,
        true,
        false,
        true
    ));

    let dangerous_cmd_eval = crate::sensitive_guard::SensitiveEvaluation {
        severity: "high".to_string(),
        matched_modules: vec!["Dangerous Command".to_string()],
        matched_paths: vec![],
        matches: vec![],
        reason: "git push".to_string(),
        is_built_in_locked: true,
        is_dangerous_command: true,
    };
    assert!(should_veto_sensitive_action(
        &dangerous_cmd_eval,
        true,
        false,
        true
    ));

    // Worktree trust: isolated worktrees allow Swarm, Chat, and Core Runtime & Security
    // edits without mid-turn stalls, while still strictly vetoing hard safety invariants.
    for module in ["Swarm", "Chat", "Core Runtime & Security"] {
        let worktree_ok_eval = crate::sensitive_guard::SensitiveEvaluation {
            severity: "medium".to_string(),
            matched_modules: vec![module.to_string()],
            matched_paths: vec!["src-tauri/src/dispatch/mcp.rs".to_string()],
            matches: vec![],
            reason: "isolated worktree edit".to_string(),
            is_built_in_locked: true,
            is_dangerous_command: false,
        };
        assert!(
            !should_veto_sensitive_action_with_worktree(
                &worktree_ok_eval,
                true,
                true,
                false,
                true
            ),
            "isolated worktree should allow {module}"
        );
    }

    let kite_internal_eval = crate::sensitive_guard::SensitiveEvaluation {
        severity: "high".to_string(),
        matched_modules: vec!["Sensitive Paths".to_string()],
        matched_paths: vec![".kite/tasks/secret.md".to_string()],
        matches: vec![],
        reason: "sensitive paths".to_string(),
        is_built_in_locked: true,
        is_dangerous_command: false,
    };
    assert!(should_veto_sensitive_action_with_worktree(
        &sensitive_paths_eval,
        true,
        true,
        true,
        true
    ));
    assert!(should_veto_sensitive_action_with_worktree(
        &kite_internal_eval,
        true,
        true,
        true,
        true
    ));
    assert!(should_veto_sensitive_action_with_worktree(
        &protected_shell_eval,
        true,
        false,
        true,
        true
    ));
    assert!(should_veto_sensitive_action_with_worktree(
        &dangerous_cmd_eval,
        true,
        false,
        true,
        true
    ));

    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn stale_inherited_thread_follows_live_agent_full_access_while_user_explicit_wins() {
    let created = crate::agents::create_agent(Some(json!({
        "name": "Live FullAccess Agent",
        "engine": "antigravity",
        "brief": "Checks Finding 2 live override",
        "defaultMode": "fullAccess"
    })));
    let aid = created["id"].as_str().unwrap().to_string();

    // Stale inherited acceptEdits thread (explicit "inherited" or missing modeSource) follows live fullAccess
    for source in [None, Some("inherited")] {
        let (eff, auto, res) = resolve_live_agent_tool_decision(
            Some(&aid),
            "acceptEdits",
            source,
            None,
            "antigravity",
            "bash",
            false,
            None,
            None,
        );
        assert_eq!(eff, "fullAccess");
        assert!(auto);
        assert_eq!(res.outcome, crate::autonomy::AutonomyOutcome::Allow);
    }

    // User-selected readOnly thread mode is strictly respected
    let (eff_user, auto_user, res_user) = resolve_live_agent_tool_decision(
        Some(&aid),
        "readOnly",
        Some("user"),
        None,
        "antigravity",
        "write_file",
        false,
        None,
        None,
    );
    assert_eq!(eff_user, "readOnly");
    assert!(!auto_user);
    assert_eq!(
        res_user.deciding_layer,
        crate::autonomy::AutonomyDecisionLayer::ThreadExplicitMode
    );

    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn project_approval_emits_why_metadata_for_fx_clamp_and_hard_veto_regressions() {
    crate::autonomy::reset_autonomy_gate_diagnostics_for_test();
    let suffix = Uuid::new_v4().simple().to_string();
    let created = crate::agents::create_agent(Some(json!({
        "name": format!("FX Clamp Agent {suffix}"),
        "engine": "antigravity",
        "brief": "Checks Finding 5 + hard vetoes",
        "defaultMode": "fullAccess"
    })));
    let aid = created["id"].as_str().unwrap().to_string();

    // 1. Provider clamp (fx) populates providerClampNotice + decidingLayer == "provider_clamp"
    let fx_tid = format!("th-fx-{suffix}");
    let fx_rid = format!("run-fx-{suffix}");
    {
        let mut list = threads().lock().unwrap();
        list.push(json!({
            "id": fx_tid,
            "provider": "fx",
            "mode": "fullAccess",
            "modeSource": "inherited",
            "profileId": aid,
            "status": "running",
            "items": [],
            "pendingApproval": Value::Null,
        }));
    }
    clear_acp_approval_wire(&fx_tid);
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(fx_tid.clone(), fx_rid.clone());
        live.runs.insert(
            fx_rid.clone(),
            super::super::state::TurnRun {
                revision: "rev".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: aid.clone(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    project_approval_with_meta(
        &fx_tid,
        &fx_rid,
        "req-fx-1",
        true,
        "bash",
        "Run ls",
        Some("ls"),
        Some("ls"),
        None,
        Some("command"),
        &json!({ "command": "ls" }),
        &[],
    );

    {
        let list = threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == fx_tid).unwrap();
        assert_eq!(t["pendingApproval"]["decidingLayer"], json!("provider_clamp"));
        assert_eq!(t["pendingApproval"]["decidingLabel"], json!("provider clamp"));
        assert!(t["pendingApproval"]["decisionReason"]
            .as_str()
            .unwrap()
            .contains("fx"));
        assert!(t["pendingApproval"]["providerClampNotice"]
            .as_str()
            .unwrap()
            .contains("clamped"));
    }

    // 2. Hard vetoes (TitleBar.tsx, .env*, dangerous command) still require approval under fullAccess
    let full_tid = format!("th-veto-{suffix}");
    let full_rid = format!("run-veto-{suffix}");
    {
        let mut list = threads().lock().unwrap();
        list.push(json!({
            "id": full_tid,
            "provider": "antigravity",
            "mode": "fullAccess",
            "modeSource": "user",
            "profileId": aid,
            "status": "running",
            "items": [],
            "pendingApproval": Value::Null,
        }));
    }
    clear_acp_approval_wire(&fx_tid);
    clear_acp_approval_wire(&full_tid);
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(full_tid.clone(), full_rid.clone());
        live.runs.insert(
            full_rid.clone(),
            super::super::state::TurnRun {
                revision: "rev".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: aid.clone(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    for (req_id, tool, cmd, path, expected_layer) in [
        (
            "req-veto-shell",
            "write_file",
            None,
            Some("src/components/TitleBar.tsx"),
            "hard_veto_protected_shell",
        ),
        (
            "req-veto-env",
            "bash",
            Some("cat .env.local"),
            None,
            "hard_veto_sensitive_path",
        ),
        (
            "req-veto-danger",
            "bash",
            Some("git push --force"),
            None,
            "hard_veto_dangerous_command",
        ),
    ] {
        project_approval_with_meta(
            &full_tid,
            &full_rid,
            req_id,
            true,
            tool,
            "Protected action",
            cmd.or(path),
            cmd,
            path,
            None,
            &json!({}),
            &[],
        );
        {
            let list = threads().lock().unwrap();
            let t = list.iter().find(|t| t["id"] == full_tid).unwrap();
            assert_eq!(t["status"], json!("waiting"), "expected waiting for {req_id}");
            assert_eq!(t["pendingApproval"]["id"], json!(req_id));
            assert_eq!(
                t["pendingApproval"]["decidingLayer"],
                json!(expected_layer),
                "wrong decidingLayer for {req_id}"
            );
        }
        respond_approval(&full_tid, req_id, ApprovalDecision::Deny);
    }

    let diag = crate::autonomy::snapshot_autonomy_gate_diagnostics();
    assert!(diag.asks_by_layer.get("provider_clamp").copied().unwrap_or(0) >= 1);
    assert!(diag.provider_clamps_by_provider.get("fx").copied().unwrap_or(0) >= 1);

    clear_acp_approval_wire(&fx_tid);
    clear_acp_approval_wire(&full_tid);
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(&fx_rid);
        live.runs.remove(&full_rid);
        live.by_thread.remove(&fx_tid);
        live.by_thread.remove(&full_tid);
    }
    threads()
        .lock()
        .unwrap()
        .retain(|t| t["id"] != fx_tid && t["id"] != full_tid);
    crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
    let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn session_auto_approve_is_scoped_to_approved_tool_family() {
    let tid = format!("t-session-family-{}", uuid::Uuid::new_v4());
    {
        let mut items = threads().lock().unwrap();
        items.push(json!({
            "id": tid,
            "status": "waiting",
            "pendingApproval": {
                "id": "req-write-1",
                "toolName": "write_file",
                "toolFamily": "filesystem_write"
            }
        }));
    }

    write_approval_to_run(&tid, "req-write-1", "allowForSession");

    assert!(
        !is_thread_proposal_approved(&tid),
        "per-family session approval must not grant blanket proposal approval"
    );
    assert!(
        is_thread_tool_family_session_approved(&tid, "edit_file"),
        "same tool_family (filesystem_write) must be auto-approved"
    );
    assert!(
        !is_thread_tool_family_session_approved(&tid, "run_command"),
        "different tool_family (shell) must NOT be auto-approved"
    );

    let (_, auto_write, _) = resolve_live_agent_tool_decision(
        None,
        "supervised",
        Some("user"),
        None,
        "codex",
        "edit_file",
        is_thread_proposal_approved(&tid)
            || is_thread_tool_family_session_approved(&tid, "edit_file"),
        None,
        None,
    );
    assert!(auto_write);

    let (_, auto_shell, _) = resolve_live_agent_tool_decision(
        None,
        "supervised",
        Some("user"),
        None,
        "codex",
        "run_command",
        is_thread_proposal_approved(&tid)
            || is_thread_tool_family_session_approved(&tid, "run_command"),
        None,
        None,
    );
    assert!(!auto_shell);

    clear_session_auto_approved(&tid);
    assert!(!is_thread_tool_family_session_approved(&tid, "edit_file"));
    threads().lock().unwrap().retain(|t| t["id"] != tid);
}

#[test]
fn concurrent_acp_approvals_queue_in_fifo_order_and_promote_on_resolve() {
    let suffix = Uuid::new_v4().simple().to_string();
    let tid = format!("th-fifo-{suffix}");
    let run_id = format!("run-fifo-{suffix}");
    let req_1 = format!("req-scp-1-{suffix}");
    let req_2 = format!("req-scp-2-{suffix}");

    struct Cleanup {
        tid: String,
        run_id: String,
        req_ids: Vec<String>,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            clear_acp_approval_wire(&self.tid);
            clear_thread_risky_commands_approval(&self.tid);
            if let Ok(mut live) = live_turns().lock() {
                live.runs.remove(&self.run_id);
                live.by_thread.remove(&self.tid);
            }
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t["id"] != self.tid);
            }
            if let Ok(mut notifs) = notifications().lock() {
                notifs.retain(|n| {
                    let id = n.get("id").and_then(Value::as_str).unwrap_or("");
                    let tid = n.pointer("/target/id").and_then(Value::as_str).unwrap_or("");
                    tid != self.tid && !self.req_ids.iter().any(|r| r == id)
                });
            }
        }
    }
    let _cleanup = Cleanup {
        tid: tid.clone(),
        run_id: run_id.clone(),
        req_ids: vec![req_1.clone(), req_2.clone()],
    };

    {
        let mut list = threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(&tid, None, "VPS Deploy", "antigravity", None);
        t["mode"] = json!("fullAccess");
        t["modeSource"] = json!("user");
        t["status"] = json!("running");
        list.push(t);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid.clone(), run_id.clone());
        live.runs.insert(
            run_id.clone(),
            super::super::state::TurnRun {
                revision: "rev".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: format!("asst-{suffix}"),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    // Two parallel sensitive-vetoed scp commands arrive before either is resolved.
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_1,
        false,
        "run_command",
        "Upload update-vps.sh",
        Some("scp -i .kite/vps/id_ed25519 update-vps.sh vps:/tmp/"),
        Some("scp -i .kite/vps/id_ed25519 update-vps.sh vps:/tmp/"),
        None,
        Some("command"),
        &json!({ "command": "scp -i .kite/vps/id_ed25519 update-vps.sh vps:/tmp/" }),
        &[],
    );
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_2,
        false,
        "run_command",
        "Upload mobile APK",
        Some("scp -i .kite/vps/id_ed25519 app.apk vps:/tmp/"),
        Some("scp -i .kite/vps/id_ed25519 app.apk vps:/tmp/"),
        None,
        Some("command"),
        &json!({ "command": "scp -i .kite/vps/id_ed25519 app.apk vps:/tmp/" }),
        &[],
    );

    {
        let list = threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(t["status"], json!("waiting"));
        assert_eq!(t["pendingApproval"]["id"], json!(req_1), "head must stay FIFO");
        let queue = t["pendingApprovals"].as_array().expect("pendingApprovals array");
        assert_eq!(queue.len(), 2);
        assert_eq!(queue[0]["id"], json!(req_1));
        assert_eq!(queue[1]["id"], json!(req_2));
    }
    {
        let notifs = notifications().lock().unwrap();
        assert!(
            notifs.iter().any(|n| n["id"] == req_1 && n["isWaitingForInput"] == true),
            "first approval must have its own waiting notification"
        );
        assert!(
            notifs.iter().any(|n| n["id"] == req_2 && n["isWaitingForInput"] == true),
            "second approval must NOT collapse into first approval notification"
        );
    }

    // Stale / unknown requestId must never clear or mutate the active queue.
    write_approval_to_run(&tid, "req-unknown-stale", "allowOnce");
    {
        let list = threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(t["pendingApproval"]["id"], json!(req_1));
        assert_eq!(t["status"], json!("waiting"));
        assert_eq!(t["pendingApprovals"].as_array().unwrap().len(), 2);
    }

    // Resolving req_1 via respond_chat_approval promotes req_2 and keeps status="waiting".
    let after_first = crate::chat_commands::respond_chat_approval_sync(Some(json!({
        "threadId": tid,
        "requestId": req_1,
        "decision": "allowOnce"
    })));
    assert_eq!(after_first["status"], json!("waiting"));
    assert_eq!(after_first["pendingApproval"]["id"], json!(req_2));
    assert_eq!(after_first["pendingApprovals"].as_array().unwrap().len(), 1);
    {
        let live = live_turns().lock().unwrap();
        let run = live.runs.get(&run_id).unwrap();
        assert!(
            !run.events.iter().any(|ev| {
                ev.get("kind").and_then(Value::as_str) == Some("status")
                    && ev.get("status").and_then(Value::as_str) == Some("running")
            }),
            "must NOT emit running status while another approval is still queued"
        );
    }
    {
        let notifs = notifications().lock().unwrap();
        let n1 = notifs.iter().find(|n| n["id"] == req_1).unwrap();
        let n2 = notifs.iter().find(|n| n["id"] == req_2).unwrap();
        assert_eq!(n1["isWaitingForInput"], json!(false));
        assert_eq!(n1["resolution"], json!("attended"));
        assert_eq!(n2["isWaitingForInput"], json!(true));
    }

    // Resolving req_2 clears pendingApproval, omits pendingApprovals, and resumes running.
    let after_second = crate::chat_commands::respond_chat_approval_sync(Some(json!({
        "threadId": tid,
        "requestId": req_2,
        "decision": "allowOnce"
    })));
    assert_eq!(after_second["status"], json!("running"));
    assert!(after_second["pendingApproval"].is_null());
    assert!(after_second.get("pendingApprovals").is_none());
    {
        let notifs = notifications().lock().unwrap();
        let n2 = notifs.iter().find(|n| n["id"] == req_2).unwrap();
        assert_eq!(n2["isWaitingForInput"], json!(false));
        assert_eq!(n2["resolution"], json!("attended"));
    }
}

#[test]
fn allow_risky_commands_drains_eligible_queued_siblings_but_preserves_hard_vetoes() {
    let suffix = Uuid::new_v4().simple().to_string();
    let tid = format!("th-risky-drain-{suffix}");
    let run_id = format!("run-risky-drain-{suffix}");
    let req_1 = format!("req-scp-a-{suffix}");
    let req_2 = format!("req-scp-b-{suffix}");
    let req_3 = format!("req-shell-veto-{suffix}");

    struct Cleanup {
        tid: String,
        run_id: String,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            clear_acp_approval_wire(&self.tid);
            clear_thread_risky_commands_approval(&self.tid);
            if let Ok(mut live) = live_turns().lock() {
                live.runs.remove(&self.run_id);
                live.by_thread.remove(&self.tid);
            }
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t["id"] != self.tid);
            }
            if let Ok(mut notifs) = notifications().lock() {
                notifs.retain(|n| n.pointer("/target/id").and_then(Value::as_str) != Some(&self.tid));
            }
        }
    }
    let _cleanup = Cleanup {
        tid: tid.clone(),
        run_id: run_id.clone(),
    };

    {
        let mut list = threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(&tid, None, "Risky Drain", "antigravity", None);
        t["mode"] = json!("fullAccess");
        t["modeSource"] = json!("user");
        t["status"] = json!("running");
        list.push(t);
    }

    project_approval_with_meta(
        &tid,
        &run_id,
        &req_1,
        false,
        "bash",
        "SCP 1",
        Some("scp -i .kite/vps/id_ed25519 a vps:/tmp/"),
        Some("scp -i .kite/vps/id_ed25519 a vps:/tmp/"),
        None,
        Some("command"),
        &json!({ "command": "scp -i .kite/vps/id_ed25519 a vps:/tmp/" }),
        &[],
    );
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_2,
        false,
        "bash",
        "SCP 2",
        Some("scp -i .kite/vps/id_ed25519 b vps:/tmp/"),
        Some("scp -i .kite/vps/id_ed25519 b vps:/tmp/"),
        None,
        Some("command"),
        &json!({ "command": "scp -i .kite/vps/id_ed25519 b vps:/tmp/" }),
        &[],
    );
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_3,
        false,
        "bash",
        "Edit TitleBar",
        Some("echo x > src/components/TitleBar.tsx"),
        Some("echo x > src/components/TitleBar.tsx"),
        None,
        Some("command"),
        &json!({ "command": "echo x > src/components/TitleBar.tsx" }),
        &[],
    );

    let after_opt_in = crate::chat_commands::respond_chat_approval_sync(Some(json!({
        "threadId": tid,
        "requestId": req_1,
        "decision": "allowRiskyCommandsForSession"
    })));
    // req_2 (bypassable scp) auto-drained; req_3 (Protected Shell) MUST stay queued.
    assert_eq!(after_opt_in["status"], json!("waiting"));
    assert_eq!(after_opt_in["pendingApproval"]["id"], json!(req_3));
    assert_eq!(after_opt_in["pendingApprovals"].as_array().unwrap().len(), 1);
    {
        let wire = pending_acp_approval_wire().lock().unwrap();
        assert!(!wire.contains_key(&(tid.clone(), req_1.clone())));
        assert!(!wire.contains_key(&(tid.clone(), req_2.clone())));
        assert!(wire.contains_key(&(tid.clone(), req_3.clone())));
    }
}

#[test]
fn deny_and_stop_drains_entire_pending_approval_queue() {
    let suffix = Uuid::new_v4().simple().to_string();
    let tid = format!("th-deny-stop-{suffix}");
    let run_id = format!("run-deny-stop-{suffix}");
    let req_1 = format!("req-ds-1-{suffix}");
    let req_2 = format!("req-ds-2-{suffix}");

    struct Cleanup {
        tid: String,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            clear_acp_approval_wire(&self.tid);
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t["id"] != self.tid);
            }
            if let Ok(mut notifs) = notifications().lock() {
                notifs.retain(|n| n.pointer("/target/id").and_then(Value::as_str) != Some(&self.tid));
            }
        }
    }
    let _cleanup = Cleanup { tid: tid.clone() };

    {
        let mut list = threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(&tid, None, "Deny Stop", "antigravity", None);
        t["mode"] = json!("fullAccess");
        t["modeSource"] = json!("user");
        t["status"] = json!("running");
        list.push(t);
    }

    project_approval_with_meta(
        &tid,
        &run_id,
        &req_1,
        false,
        "bash",
        "SCP 1",
        Some("cat .env"),
        Some("cat .env"),
        None,
        Some("command"),
        &json!({ "command": "cat .env" }),
        &[],
    );
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_2,
        false,
        "bash",
        "SCP 2",
        Some("cat .env.local"),
        Some("cat .env.local"),
        None,
        Some("command"),
        &json!({ "command": "cat .env.local" }),
        &[],
    );

    let after_stop = crate::chat_commands::respond_chat_approval_sync(Some(json!({
        "threadId": tid,
        "requestId": req_1,
        "decision": "denyAndStop"
    })));
    assert!(after_stop["pendingApproval"].is_null());
    assert!(after_stop.get("pendingApprovals").is_none());
    {
        let notifs = notifications().lock().unwrap();
        assert!(notifs
            .iter()
            .filter(|n| n.pointer("/target/id").and_then(Value::as_str) == Some(tid.as_str()))
            .all(|n| n["isWaitingForInput"] == json!(false)));
    }
}

#[test]
fn parallel_auto_approved_tool_does_not_clobber_queued_sensitive_approval() {
    let suffix = Uuid::new_v4().simple().to_string();
    let tid = format!("th-auto-sibling-{suffix}");
    let run_id = format!("run-auto-sibling-{suffix}");
    let req_sensitive = format!("req-sens-{suffix}");
    let req_safe = format!("req-safe-{suffix}");

    struct Cleanup {
        tid: String,
    }
    impl Drop for Cleanup {
        fn drop(&mut self) {
            clear_acp_approval_wire(&self.tid);
            if let Ok(mut list) = threads().lock() {
                list.retain(|t| t["id"] != self.tid);
            }
            if let Ok(mut notifs) = notifications().lock() {
                notifs.retain(|n| n.pointer("/target/id").and_then(Value::as_str) != Some(&self.tid));
            }
        }
    }
    let _cleanup = Cleanup { tid: tid.clone() };

    {
        let mut list = threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(&tid, None, "Mixed Parallel", "antigravity", None);
        t["mode"] = json!("fullAccess");
        t["modeSource"] = json!("user");
        t["status"] = json!("running");
        list.push(t);
    }

    // 1. Sensitive command queues on the thread.
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_sensitive,
        false,
        "bash",
        "SCP key",
        Some("scp -i .kite/vps/id_ed25519 a vps:/tmp/"),
        Some("scp -i .kite/vps/id_ed25519 a vps:/tmp/"),
        None,
        Some("command"),
        &json!({ "command": "scp -i .kite/vps/id_ed25519 a vps:/tmp/" }),
        &[],
    );

    // 2. Parallel non-sensitive tool auto-approves immediately without disturbing req_sensitive.
    project_approval_with_meta(
        &tid,
        &run_id,
        &req_safe,
        false,
        "read_file",
        "Read docs/guide.md",
        Some("docs/guide.md"),
        None,
        Some("docs/guide.md"),
        None,
        &json!({ "Path": "docs/guide.md" }),
        &[],
    );

    {
        let list = threads().lock().unwrap();
        let t = list.iter().find(|t| t["id"] == tid).unwrap();
        assert_eq!(t["status"], json!("waiting"));
        assert_eq!(t["pendingApproval"]["id"], json!(req_sensitive));
        assert_eq!(t["pendingApprovals"].as_array().unwrap().len(), 1);
    }
    {
        let wire = pending_acp_approval_wire().lock().unwrap();
        assert!(
            !wire.contains_key(&(tid.clone(), req_safe.clone())),
            "auto-approved sibling must consume and reply to its own wire metadata"
        );
        assert!(
            wire.contains_key(&(tid.clone(), req_sensitive.clone())),
            "queued sensitive approval wire metadata must remain intact"
        );
    }
}
