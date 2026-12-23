use super::*;

fn test_profile(disabled: Vec<&str>) -> crate::persist::AgentProfile {
    crate::persist::AgentProfile {
        id: "agent-perm-test".to_string(),
        name: "PermTester".to_string(),
        engine: "codex".to_string(),
        purpose: "Testing".to_string(),
        brief: "Test".to_string(),
        avatar: None,
        created_at_unix_ms: 1_000,
        pinned: false,
        order: 0,
        memory_budget: Some(4_000),
        reflection_mode: None,
        allow_agent_scheduling: Some(false),
        allow_agent_messaging: Some(true),
        default_mode: None,
        default_plan: None,
        default_model: None,
        default_provider_options: Vec::new(),
        place_display_names: Vec::new(),
        disabled_plugin_ids: disabled.into_iter().map(str::to_string).collect(),
        proactive_posture: None,
        default_node_id: None,
    }
}

#[test]
fn build_thread_dispatch_env_for_agent_injects_permissions_and_strips_disabled_plugins() {
    let profile = test_profile(vec!["kite-dispatch", "kite-ctx"]);
    let mut env = build_thread_dispatch_env_for_agent(
        "th-perm-1",
        Some("ws-1"),
        None,
        Some(&profile),
    );
    append_context_engine_env(&mut env, "th-perm-1", Some("ws-1"), Some("PermTester"), Some("codex"), None);
    apply_agent_permissions_to_env(&mut env, &profile);

    let get_env = |key: &str| -> Option<String> {
        env.iter().find(|(k, _)| k == key).map(|(_, v)| v.clone())
    };
    assert_eq!(get_env("KITE_AGENT_ID").as_deref(), Some("agent-perm-test"));
    assert_eq!(get_env("KITE_ALLOW_SCHEDULING").as_deref(), Some("false"));
    assert_eq!(get_env("KITE_ALLOW_MESSAGING").as_deref(), Some("true"));
    assert_eq!(
        get_env("KITE_DISABLED_PLUGINS").as_deref(),
        Some("kite-dispatch,kite-ctx")
    );
    assert_eq!(get_env("KITE_DISPATCH"), None, "kite-dispatch must be omitted when disabled");
    assert_eq!(get_env("KITE_SKILL_FILE"), None, "KITE_SKILL_FILE must be omitted when disabled");
    assert_eq!(get_env("KITE_SESSION_ID"), None, "kite-ctx env must be omitted when disabled");
    assert_eq!(get_env("KITE_PROJECT"), None, "kite-ctx env must be omitted when disabled");

    let enabled_profile = test_profile(vec![]);
    let env_ok = build_thread_dispatch_env_for_agent(
        "th-perm-2",
        Some("ws-1"),
        None,
        Some(&enabled_profile),
    );
    assert!(env_ok.iter().any(|(k, v)| k == "KITE_DISPATCH" && v == "1"));
}

#[test]
fn apply_agent_permissions_injects_tool_policies_and_authorized_roots() {
    let aid = format!("ag-env-{}", uuid::Uuid::new_v4());
    let mut cfg = crate::agents::AgentAutonomyConfig::default();
    cfg.tool_policies.insert("shell".into(), "deny".into());
    cfg.tool_policies.insert("tasks".into(), "allow".into());
    crate::agents::save_agent_autonomy_config(&aid, &cfg).unwrap();

    let ws_dir = std::env::temp_dir().join(format!("kite-spawn-ws-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&ws_dir).unwrap();

    let mut profile = test_profile(vec![]);
    profile.id = aid.clone();

    let mut env = Vec::new();
    apply_agent_permissions_to_env_with_workspace(&mut env, &profile, Some(&ws_dir));
    let policies_str = env
        .iter()
        .find(|(k, _)| k == "KITE_TOOL_POLICIES")
        .map(|(_, v)| v.as_str())
        .expect("KITE_TOOL_POLICIES must be injected");
    let policies_val: Value = serde_json::from_str(policies_str).unwrap();
    assert_eq!(policies_val["shell"], "deny");
    assert_eq!(policies_val["tasks"], "allow");
    assert_eq!(policies_val["filesystem_write"], "ask");

    let roots_str = env
        .iter()
        .find(|(k, _)| k == "KITE_AUTHORIZED_ROOTS")
        .map(|(_, v)| v.as_str())
        .expect("KITE_AUTHORIZED_ROOTS must be injected");
    let roots_val: Vec<String> = serde_json::from_str(roots_str).unwrap();
    assert!(!roots_val.is_empty());

    profile.disabled_plugin_ids = vec!["kite-dispatch".into()];
    let mut stripped_env = vec![("KITE_DISPATCH".into(), "1".into())];
    apply_agent_permissions_to_env_with_workspace(&mut stripped_env, &profile, Some(&ws_dir));
    assert!(!stripped_env.iter().any(|(k, _)| k == "KITE_TOOL_POLICIES"));
    assert!(!stripped_env.iter().any(|(k, _)| k == "KITE_AUTHORIZED_ROOTS"));
    assert!(!stripped_env.iter().any(|(k, _)| k == "KITE_DISPATCH"));

    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn spawn_failover_selects_configured_fallback_on_availability_error() {
    let mut tried = Vec::new();
    let res = resolve_spawn_plan_with_failover_using(
        "antigravity",
        &["claude-code".into(), "codex".into()],
        |cand, is_primary| {
            tried.push((cand.to_string(), is_primary));
            if cand == "antigravity" {
                Err("Antigravity CLI (agy) is not installed.".to_string())
            } else {
                Ok(SpawnPlan {
                    endpoint: spawn_endpoint("claude").unwrap(),
                    program: PathBuf::from("claude"),
                    args: vec!["-p".into(), "hi".into()],
                    connection_id: None,
                })
            }
        },
    )
    .expect("should failover to claude");
    assert_eq!(res.0, "claude");
    assert!(res.2.is_some());
    assert_eq!(
        tried,
        vec![("antigravity".into(), true), ("claude".into(), false)]
    );
}

#[test]
fn duration_watch_stops_timed_out_run_and_records_skill_outcome() {
    let root = std::env::temp_dir().join(format!("kite-spawn-skill-{}", uuid::Uuid::new_v4()));
    let aid = uuid::Uuid::new_v4().to_string();
    let skills_dir = root.join(&aid).join("skills");
    std::fs::create_dir_all(&skills_dir).unwrap();
    std::fs::write(
        skills_dir.join("check-ship.md"),
        "---\nname: Check Ship\ndescription: Ship guard\n---\nSteps.\n",
    )
    .unwrap();

    let tid = format!("th-dur-{}", uuid::Uuid::new_v4());
    let rid = format!("run-dur-{}", uuid::Uuid::new_v4());
    {
        let mut list = crate::persist::threads().lock().unwrap();
        list.push(serde_json::json!({
            "id": tid,
            "status": "running",
            "profileId": aid,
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
                assistant_id: "a1".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: crate::chat::utils::now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
    }

    watch_agent_turn_lifecycle(
        &tid,
        &rid,
        &aid,
        &root,
        &["check-ship".to_string()],
        Some(std::time::Duration::from_millis(40)),
    );

    let finished = live_turns()
        .lock()
        .unwrap()
        .runs
        .get(&rid)
        .map(|r| r.finished)
        .unwrap_or(false);
    assert!(finished, "duration watchdog must settle overdue turn");

    let (skills, _) = crate::agent_mind::skills::read_skills(&skills_dir);
    assert_eq!(skills[0]["uses"], 1);
    assert_eq!(skills[0]["lastOutcome"], "failed");

    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(&rid);
        live.by_thread.remove(&tid);
    }
    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn resolve_turn_max_duration_skips_interactive_chats_and_enforces_autonomous_runs() {
    assert_eq!(resolve_turn_max_duration(Some(900), false), None);
    assert_eq!(
        resolve_turn_max_duration(Some(900), true),
        Some(std::time::Duration::from_secs(900))
    );
    assert_eq!(resolve_turn_max_duration(Some(0), true), None);
    assert_eq!(resolve_turn_max_duration(None, true), None);
    assert_eq!(autonomous_hard_timeout_secs(900), 1800);
    assert_eq!(autonomous_hard_timeout_secs(5000), 7200);
    assert_eq!(
        autonomous_outer_wait_timeout(Some(900), 1800),
        std::time::Duration::from_secs(1815)
    );
    assert_eq!(
        autonomous_outer_wait_timeout(None, 1800),
        std::time::Duration::from_secs(1800)
    );
}

#[test]
fn watch_agent_turn_lifecycle_defers_autonomous_timeout_while_child_subagent_is_running() {
    let root = std::env::temp_dir().join(format!(
        "kite_watchdog_subagent_grace_{}",
        uuid::Uuid::new_v4()
    ));
    let aid = uuid::Uuid::new_v4().to_string();
    let skills_dir = root.join(&aid).join("skills");
    std::fs::create_dir_all(&skills_dir).unwrap();
    std::fs::write(
        skills_dir.join("orchestrate.md"),
        "---\nname: Orchestrate\ndescription: Delegate\n---\nWait cleanly.",
    )
    .unwrap();

    let parent_tid = format!("t-watch-parent-{}", uuid::Uuid::new_v4());
    let parent_rid = format!("r-watch-parent-{}", uuid::Uuid::new_v4());
    let child_tid = format!("t-watch-child-{}", uuid::Uuid::new_v4());
    let child_rid = format!("r-watch-child-{}", uuid::Uuid::new_v4());

    {
        let mut threads_guard = crate::persist::threads().lock().unwrap();
        threads_guard.push(serde_json::json!({
            "id": parent_tid,
            "status": "running",
            "items": [],
            "subagentRuns": [{
                "subagentId": "sub-1",
                "childThreadId": child_tid,
                "status": "running",
            }],
        }));
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(parent_tid.clone(), parent_rid.clone());
        live.by_thread.insert(child_tid.clone(), child_rid.clone());
        live.runs.insert(
            parent_rid.clone(),
            super::super::state::TurnRun {
                revision: "rev-p".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "a-p".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: crate::chat::utils::now_ms(),
                finished_at_ms: None,
                routine_id: Some("routine-1".into()),
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
        live.runs.insert(
            child_rid.clone(),
            super::super::state::TurnRun {
                revision: "rev-c".into(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "a-c".into(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: crate::chat::utils::now_ms(),
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: std::collections::HashMap::new(),
            },
        );
    }

    let watch_tid = parent_tid.clone();
    let watch_rid = parent_rid.clone();
    let watch_aid = aid.clone();
    let watch_root = root.clone();
    let handle = std::thread::spawn(move || {
        watch_agent_turn_lifecycle(
            &watch_tid,
            &watch_rid,
            &watch_aid,
            &watch_root,
            &["orchestrate".to_string()],
            Some(std::time::Duration::from_millis(80)),
        );
    });

    std::thread::sleep(std::time::Duration::from_millis(105));
    let still_running_past_initial_cap = live_turns()
        .lock()
        .unwrap()
        .runs
        .get(&parent_rid)
        .is_some_and(|r| !r.finished);
    assert!(
        still_running_past_initial_cap,
        "watchdog must defer autonomous timeout while a child subagent is live"
    );

    {
        let mut live = live_turns().lock().unwrap();
        if let Some(child_run) = live.runs.get_mut(&child_rid) {
            child_run.finished = true;
        }
        if let Some(parent_run) = live.runs.get_mut(&parent_rid) {
            parent_run.finished = true;
            parent_run.events.push(serde_json::json!({
                "kind": "finished",
                "ok": true,
                "stoppedByBuilder": false,
            }));
        }
        super::super::state::live_cv().notify_all();
    }

    handle.join().expect("watchdog thread should finish cleanly");

    let (skills, _) = crate::agent_mind::skills::read_skills(&skills_dir);
    assert_eq!(skills[0]["uses"], 1);
    assert_eq!(skills[0]["lastOutcome"], "completed");

    {
        let mut live = live_turns().lock().unwrap();
        live.runs.remove(&parent_rid);
        live.runs.remove(&child_rid);
        live.by_thread.remove(&parent_tid);
        live.by_thread.remove(&child_tid);
    }
    crate::persist::threads().lock().unwrap().retain(|t| {
        t.get("id").and_then(Value::as_str) != Some(parent_tid.as_str())
    });
    let _ = std::fs::remove_dir_all(&root);
}

#[test]
fn build_verified_resume_args_wires_claude_stream_json_verbose_and_resume() {
    let args = build_verified_resume_args(
        "claude",
        "acceptEdits",
        Some("claude-sess-42"),
        Some("claude-sonnet-4-5"),
        Some("high"),
        "fix tests",
        Some("---\nname: helper\n---\n-Be careful"),
    )
    .expect("claude args");
    assert_eq!(
        args,
        vec![
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "acceptEdits",
            "--resume",
            "claude-sess-42",
            "--model",
            "claude-sonnet-4-5",
            "--append-system-prompt",
            " -Be careful",
            "fix tests",
        ]
    );

    let turn_one = build_verified_resume_args(
        "claude",
        "readOnly",
        None,
        None,
        None,
        "inspect",
        None,
    )
    .expect("claude turn 1");
    assert_eq!(
        turn_one,
        vec![
            "-p",
            "--output-format",
            "stream-json",
            "--verbose",
            "--permission-mode",
            "plan",
            "Read-only mode: do not create, edit, or delete files.\n\ninspect",
        ]
    );
}

#[test]
fn build_verified_resume_args_wires_gemini_resume_and_stream_json() {
    let resumed = build_verified_resume_args(
        "gemini",
        "fullAccess",
        Some("gem-sess-9"),
        Some("gemini-2.5-pro"),
        None,
        "continue work",
        Some("Role: Analyst"),
    )
    .expect("gemini resumed");
    assert_eq!(
        resumed,
        vec![
            "--resume",
            "gem-sess-9",
            "--output-format",
            "stream-json",
            "--prompt",
            "--- Agent Instructions & Context ---\nRole: Analyst\n--- End Agent Instructions ---\n\ncontinue work",
        ]
    );

    let initial = build_verified_resume_args(
        "gemini",
        "readOnly",
        Some("   "),
        None,
        None,
        "start",
        None,
    )
    .expect("gemini initial");
    assert_eq!(
        initial,
        vec![
            "--output-format",
            "stream-json",
            "--prompt",
            "Read-only mode: do not create, edit, or delete files.\n\nstart",
        ]
    );
}

#[test]
fn build_verified_resume_args_wires_cursor_resume_and_delegates_others() {
    let cursor_resumed = build_verified_resume_args(
        "cursor",
        "fullAccess",
        Some("cur-sess-7"),
        Some("ignored-model"),
        None,
        "check status",
        None,
    )
    .expect("cursor resumed");
    assert_eq!(
        cursor_resumed,
        vec!["-p", "check status", "--resume", "cur-sess-7"]
    );

    let cursor_initial = build_verified_resume_args(
        "cursor",
        "acceptEdits",
        None,
        None,
        None,
        "hello",
        None,
    )
    .expect("cursor initial");
    assert_eq!(cursor_initial, vec!["-p", "hello"]);

    let codex = build_verified_resume_args(
        "codex",
        "acceptEdits",
        Some("codex-sess-1"),
        Some("gpt-5"),
        None,
        "run check",
        None,
    )
    .expect("codex delegated");
    assert_eq!(
        codex,
        vec![
            "exec",
            "resume",
            "codex-sess-1",
            "--skip-git-repo-check",
            "--dangerously-bypass-approvals-and-sandbox",
            "--model",
            "gpt-5",
            "--json",
            "run check",
        ]
    );

    let err = build_verified_resume_args(
        "not-a-provider",
        "fullAccess",
        None,
        None,
        None,
        "hello",
        None,
    )
    .expect_err("unknown provider must fail");
    assert!(err.contains("no local chat command"), "{err}");
}

#[test]
fn dispatch_env_injects_active_sidecars_json_and_instructions_merge_wraps_none() {
    let ws_id = format!("ws-sidecar-test-{}", uuid::Uuid::new_v4());
    let ws_dir =
        std::env::temp_dir().join(format!("kite-spawn-sidecar-{}", uuid::Uuid::new_v4()));
    let sidecar_dir = ws_dir
        .join(".agents")
        .join("plugins")
        .join("ws-ext")
        .join("sidecars")
        .join("panel");
    std::fs::create_dir_all(&sidecar_dir).unwrap();
    std::fs::write(
        ws_dir
            .join(".agents")
            .join("plugins")
            .join("ws-ext")
            .join("plugin.json"),
        r#"{"name":"ws-ext","displayName":"WS Ext"}"#,
    )
    .unwrap();
    std::fs::write(
        sidecar_dir.join("sidecar.json"),
        r#"{"command":"node","args":["s.mjs"],"display_name":"Panel","has_web_ui":true,"ui_config":{"views":[{"title":"Panel","path":"/hub"}]}}"#,
    )
    .unwrap();

    struct WorkspacePathCleanup(String, PathBuf);
    impl Drop for WorkspacePathCleanup {
        fn drop(&mut self) {
            if let Ok(mut paths) = crate::persist::paths().lock() {
                paths.remove(&self.0);
            }
            let _ = std::fs::remove_dir_all(&self.1);
        }
    }
    let _cleanup = WorkspacePathCleanup(ws_id.clone(), ws_dir.clone());
    crate::persist::paths()
        .lock()
        .unwrap()
        .insert(ws_id.clone(), ws_dir.to_string_lossy().to_string());

    let enabled_profile = test_profile(vec![]);
    let env = build_thread_dispatch_env_for_agent(
        "th-sidecar-1",
        Some(&ws_id),
        None,
        Some(&enabled_profile),
    );
    let sidecars_raw = env
        .iter()
        .find(|(k, _)| k == "KITE_ACTIVE_SIDECARS_JSON")
        .map(|(_, v)| v.as_str())
        .expect("KITE_ACTIVE_SIDECARS_JSON must be injected");
    let parsed: Vec<Value> = serde_json::from_str(sidecars_raw).unwrap();
    assert_eq!(parsed.len(), 1);
    assert_eq!(parsed[0]["namespacedId"], "ws-ext/panel");
    assert_eq!(parsed[0]["sidecarUri"], "sidecar://ws-ext/panel/hub");

    let disabled_profile = test_profile(vec!["ws-ext"]);
    let env_disabled = build_thread_dispatch_env_for_agent(
        "th-sidecar-2",
        Some(&ws_id),
        None,
        Some(&disabled_profile),
    );
    assert!(
        !env_disabled
            .iter()
            .any(|(k, _)| k == "KITE_ACTIVE_SIDECARS_JSON"),
        "disabled plugin sidecars must not be injected"
    );

    assert_eq!(
        merge_instructions_with_plugin_context(None, Some("<plugin_skills>x</plugin_skills>".into())).as_deref(),
        Some("<plugin_skills>x</plugin_skills>")
    );
    assert_eq!(
        merge_instructions_with_plugin_context(
            Some("Agent Role".into()),
            Some("<plugin_rules>y</plugin_rules>".into())
        )
        .as_deref(),
        Some("Agent Role\n\n<plugin_rules>y</plugin_rules>")
    );
}

#[test]
fn prepare_prompt_arg_preserves_user_prompt_when_instructions_exceed_argv_limit() {
    let huge_instructions = format!(
        "<plugin_skills>{}</plugin_skills>\n<plugin_rules>{}</plugin_rules>\n<plugin_sidecars>sidecar</plugin_sidecars>",
        "s".repeat(7_000),
        "r".repeat(9_000),
    );
    let user_prompt = "Revisa el swarm de desarrollo y arregla los comandos slash.";
    let prepared = prepare_prompt_arg(
        "antigravity",
        "fullAccess",
        user_prompt,
        Some(&huge_instructions),
    );
    assert!(
        prepared.chars().count() <= crate::chat::utils::MAX_ARGV_CHARS,
        "prepared arg must stay within MAX_ARGV_CHARS, got {}",
        prepared.chars().count()
    );
    assert!(
        prepared.ends_with(user_prompt),
        "user prompt must NEVER be truncated by injected plugin context"
    );
    assert!(
        prepared.contains("--- End Agent Instructions ---"),
        "instruction envelope delimiter must remain well-formed"
    );

    let huge_user_prompt = "u".repeat(11_990);
    let prepared_huge_user = prepare_prompt_arg(
        "antigravity",
        "fullAccess",
        &huge_user_prompt,
        Some(&huge_instructions),
    );
    assert_eq!(
        prepared_huge_user, huge_user_prompt,
        "when user prompt fills argv budget, drop injected context instead of clipping user text"
    );
}

#[test]
fn subagent_role_env_and_slim_plugin_context_routing_behave_cleanly() {
    let mut env = Vec::new();
    append_subagent_role_env(&mut env, Some("  tracker "), Some(" worker-1 "));
    assert_eq!(
        env.iter().find(|(k, _)| k == "KITE_SUBAGENT_ROLE").map(|(_, v)| v.as_str()),
        Some("tracker")
    );
    assert_eq!(
        env.iter().find(|(k, _)| k == "KITE_SWARM_MEMBER").map(|(_, v)| v.as_str()),
        Some("worker-1")
    );

    let mut blank_env = Vec::new();
    append_subagent_role_env(&mut blank_env, Some("   "), None);
    assert!(blank_env.is_empty());

    let slim_thread = serde_json::json!({ "daemonTier": "slim" });
    assert!(should_use_slim_plugin_context(&slim_thread, "claude"));

    let ephemeral_agy = serde_json::json!({ "ephemeral": true });
    assert!(should_use_slim_plugin_context(&ephemeral_agy, "antigravity"));
    assert!(!should_use_slim_plugin_context(&ephemeral_agy, "claude"));

    let swarm_agy = serde_json::json!({ "swarmMemberName": "hunter-1" });
    assert!(should_use_slim_plugin_context(&swarm_agy, "agy"));

    let main_thread = serde_json::json!({ "daemonTier": "full" });
    assert!(!should_use_slim_plugin_context(&main_thread, "antigravity"));
}

#[test]
fn append_worktree_and_resource_caps_env_injects_shared_target_and_respects_overrides() {
    let tmp = std::env::temp_dir().join(format!("kite-spawn-caps-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(tmp.join("src-tauri")).unwrap();
    std::fs::write(
        tmp.join("src-tauri").join("Cargo.toml"),
        "[package]\nname = \"kite-code\"\n",
    )
    .unwrap();
    assert!(crate::git::run_git(&tmp, &["init"]).unwrap().status.success());
    assert!(crate::git::run_git(&tmp, &["config", "user.email", "test@kite.local"])
        .unwrap()
        .status
        .success());
    assert!(crate::git::run_git(&tmp, &["config", "user.name", "Kite Test"])
        .unwrap()
        .status
        .success());
    std::fs::write(tmp.join("README.md"), "hello\n").unwrap();
    assert!(crate::git::run_git(&tmp, &["add", "."]).unwrap().status.success());
    assert!(crate::git::run_git(&tmp, &["commit", "-m", "init"])
        .unwrap()
        .status
        .success());

    let wt = crate::chat::subagents::provision_subagent_worktree(&tmp, "share", "caps1")
        .unwrap();

    let mut child_env = Vec::new();
    append_worktree_and_resource_caps_env_with(&mut child_env, Some(&wt), true, |_| None);

    let expected_target = tmp.join("src-tauri").join("target");
    let actual_target = child_env
        .iter()
        .find(|(k, _)| k == "CARGO_TARGET_DIR")
        .map(|(_, v)| PathBuf::from(v))
        .expect("CARGO_TARGET_DIR should be injected");
    assert_eq!(
        std::fs::canonicalize(&actual_target).unwrap_or(actual_target),
        std::fs::canonicalize(&expected_target).unwrap_or(expected_target)
    );
    assert_eq!(
        child_env.iter().find(|(k, _)| k == "CARGO_BUILD_JOBS").map(|(_, v)| v.as_str()),
        Some("2")
    );
    assert_eq!(
        child_env.iter().find(|(k, _)| k == "RAYON_NUM_THREADS").map(|(_, v)| v.as_str()),
        Some("2")
    );
    assert_eq!(
        child_env.iter().find(|(k, _)| k == "VITEST_MAX_WORKERS").map(|(_, v)| v.as_str()),
        Some("1")
    );
    assert_eq!(
        child_env.iter().find(|(k, _)| k == "NODE_OPTIONS").map(|(_, v)| v.as_str()),
        Some("--max-old-space-size=2048")
    );

    let mut overridden_env = vec![
        ("CARGO_BUILD_JOBS".to_string(), "4".to_string()),
        ("CARGO_TARGET_DIR".to_string(), "/custom/target".to_string()),
    ];
    append_worktree_and_resource_caps_env_with(&mut overridden_env, Some(&wt), true, |k| {
        if k == "VITEST_MAX_WORKERS" {
            Some("3".to_string())
        } else {
            None
        }
    });
    assert_eq!(
        overridden_env.iter().find(|(k, _)| k == "CARGO_BUILD_JOBS").map(|(_, v)| v.as_str()),
        Some("4")
    );
    assert_eq!(
        overridden_env.iter().find(|(k, _)| k == "CARGO_TARGET_DIR").map(|(_, v)| v.as_str()),
        Some("/custom/target")
    );
    assert!(
        !overridden_env.iter().any(|(k, _)| k == "VITEST_MAX_WORKERS"),
        "process-level VITEST_MAX_WORKERS override must not be overwritten"
    );
    assert_eq!(
        overridden_env.iter().find(|(k, _)| k == "NODE_OPTIONS").map(|(_, v)| v.as_str()),
        Some("--max-old-space-size=2048")
    );

    let mut parent_env = Vec::new();
    append_worktree_and_resource_caps_env_with(&mut parent_env, Some(&wt), false, |_| None);
    assert!(parent_env.iter().any(|(k, _)| k == "CARGO_TARGET_DIR"));
    assert!(!parent_env.iter().any(|(k, _)| k == "CARGO_BUILD_JOBS"));
    assert!(!parent_env.iter().any(|(k, _)| k == "VITEST_MAX_WORKERS"));

    crate::chat::subagents::try_remove_clean_worktree_path(
        &wt.to_string_lossy(),
        "share",
    );
    let _ = std::fs::remove_dir_all(&tmp);
}

#[allow(clippy::too_many_arguments)]
fn make_mind_fingerprint(
    revision: &str,
    soul_hash: &str,
    soul_summary: &str,
    guardrails_hash: &str,
    guardrails_lines: Vec<&str>,
    memory_hash: &str,
    memory_topics: Vec<&str>,
    skills_hash: &str,
    skills_list: Vec<&str>,
    policy_hash: &str,
    policy_summary: &str,
    project_memory_hash: &str,
    project_memory_summary: &str,
) -> AgentMindFingerprint {
    AgentMindFingerprint {
        revision: revision.to_string(),
        soul_hash: soul_hash.to_string(),
        soul_summary: soul_summary.to_string(),
        guardrails_hash: guardrails_hash.to_string(),
        guardrails_lines: guardrails_lines.into_iter().map(str::to_string).collect(),
        memory_hash: memory_hash.to_string(),
        memory_topics: memory_topics.into_iter().map(str::to_string).collect(),
        memory_preview: "core notes".to_string(),
        skills_hash: skills_hash.to_string(),
        skills_list: skills_list.into_iter().map(str::to_string).collect(),
        policy_hash: policy_hash.to_string(),
        policy_summary: policy_summary.to_string(),
        project_memory_hash: project_memory_hash.to_string(),
        project_memory_summary: project_memory_summary.to_string(),
    }
}

#[test]
fn warm_mind_delta_prepends_only_when_changed_and_zero_overhead_when_unchanged_or_cold() {
    let mut tracked: HashMap<String, AgentMindFingerprint> = HashMap::new();
    let tid = "thr-warm-mind-1";
    let fp1 = make_mind_fingerprint(
        "rev-1",
        "soul-1",
        "Concise engineer",
        "guard-1",
        vec!["[constraint] Never skip tests"],
        "mem-1",
        vec!["memory/arch.md"],
        "skills-1",
        vec!["root-cause"],
        "pol-1",
        "posture=proactive",
        "pm-1",
        "Keep shared ODDs in Project Memory.",
    );

    assert_eq!(
        prepare_warm_prompt_with_mind_delta_in_map(&tracked, tid, None, "Check build"),
        "Check build"
    );

    assert_eq!(
        prepare_warm_prompt_with_mind_delta_in_map(&tracked, tid, Some(&fp1), "Check build"),
        "Check build"
    );
    commit_thread_mind_fingerprint_in_map(&mut tracked, tid, Some(&fp1));

    assert_eq!(
        prepare_warm_prompt_with_mind_delta_in_map(&tracked, tid, Some(&fp1), "Run next step"),
        "Run next step"
    );

    let fp2 = make_mind_fingerprint(
        "rev-2",
        "soul-2",
        "Proactive delivery lead",
        "guard-2",
        vec!["[constraint] Never skip tests", "[preference] Keep replies short"],
        "mem-2",
        vec!["memory/arch.md", "memory/release.md"],
        "skills-2",
        vec!["root-cause", "global:review"],
        "pol-1",
        "posture=proactive",
        "pm-2",
        "[pinned] [decision] WIP limit is 2 modules",
    );
    let warm_updated =
        prepare_warm_prompt_with_mind_delta_in_map(&tracked, tid, Some(&fp2), "Deploy check");
    assert!(warm_updated.starts_with("[Agent Mind Update]\n"));
    assert!(warm_updated.contains("- Soul: Proactive delivery lead"));
    assert!(warm_updated.contains("- Guardrails (2 active): [preference] Keep replies short"));
    assert!(warm_updated.contains("- Memory: +memory/release.md"));
    assert!(warm_updated.contains("- Skills: +global:review"));
    assert!(!warm_updated.contains("- Policies:"));
    assert!(warm_updated.contains("- Shared Project Memory: [pinned] [decision] WIP limit is 2 modules"));
    assert!(warm_updated.ends_with("\n\nDeploy check"));

    commit_thread_mind_fingerprint_in_map(&mut tracked, tid, Some(&fp2));
    assert_eq!(
        prepare_warm_prompt_with_mind_delta_in_map(&tracked, tid, Some(&fp2), "All good?"),
        "All good?"
    );
}

#[test]
fn compose_thread_dispatch_env_clears_inherited_multiplexed_daemon_flag() {
    let env = compose_thread_dispatch_env(
        "thr-ded-1",
        Some("ws-1"),
        Path::new("C:/kite/skill.md"),
        Path::new("C:/kite/bin"),
        None,
        "C:/Windows/System32",
    );
    assert!(
        env.iter()
            .any(|(k, v)| k == "KITE_MULTIPLEXED_DAEMON" && v == "0"),
        "dedicated per-thread dispatch env must explicitly clear KITE_MULTIPLEXED_DAEMON"
    );
    assert!(
        env.iter()
            .any(|(k, v)| k == "KITE_ADDRESS" && v == "thread:thr-ded-1"),
        "dedicated per-thread dispatch env must preserve KITE_ADDRESS"
    );
}

#[test]
fn shared_project_memory_applies_to_workspace_bound_autonomous_profiles() {
    let _guard = crate::context_monitor::ctx_db_env_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let prev = std::env::var("KITE_CTX_DISABLED").ok();
    std::env::remove_var("KITE_CTX_DISABLED");

    assert!(should_inject_shared_project_memory(true, &[]));
    assert!(!should_inject_shared_project_memory(false, &[]));
    assert!(!should_inject_shared_project_memory(
        true,
        &["kite-ctx".to_string()],
    ));

    std::env::set_var("KITE_CTX_DISABLED", "1");
    assert!(!should_inject_shared_project_memory(true, &[]));

    if let Some(val) = prev {
        std::env::set_var("KITE_CTX_DISABLED", val);
    } else {
        std::env::remove_var("KITE_CTX_DISABLED");
    }
}

#[test]
fn estop_blocks_autonomous_routine_subagent_and_campaign_spawns_only() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let _ = crate::estop::resume_estop_inner();

    let interactive_thread = serde_json::json!({
        "id": "th-interactive-1",
        "startedByAgent": false,
        "sideChat": false,
        "ephemeral": false,
    });
    let subagent_thread = serde_json::json!({
        "id": "th-subagent-1",
        "startedByAgent": true,
        "subagentRole": "tracker",
        "parentThreadId": "th-parent-1",
    });
    let routine_thread = serde_json::json!({
        "id": "th-routine-1",
        "routineId": "routine-42",
    });
    let campaign_thread = serde_json::json!({
        "id": "th-campaign-1",
    });

    assert!(check_autonomous_spawn_estop_guard(&subagent_thread, None).is_ok());
    assert!(check_autonomous_spawn_estop_guard(&routine_thread, Some("routine-42")).is_ok());

    let _ = crate::estop::activate_estop_inner(
        Some("Operator halt".to_string()),
        Some("test".to_string()),
    );

    assert!(check_autonomous_spawn_estop_guard(&interactive_thread, None).is_ok());
    let sub_err = check_autonomous_spawn_estop_guard(&subagent_thread, None)
        .expect_err("subagent spawn must be blocked by E-STOP");
    assert!(sub_err.contains("Global E-STOP is active"));

    let routine_err = check_autonomous_spawn_estop_guard(&routine_thread, Some("routine-42"))
        .expect_err("routine spawn must be blocked by E-STOP");
    assert!(routine_err.contains("Global E-STOP is active"));

    let campaign_err = check_autonomous_spawn_estop_guard(&campaign_thread, Some("camp-99"))
        .expect_err("campaign spawn must be blocked by E-STOP");
    assert!(campaign_err.contains("Global E-STOP is active"));

    let _ = crate::estop::resume_estop_inner();
    assert!(check_autonomous_spawn_estop_guard(&subagent_thread, None).is_ok());
}
