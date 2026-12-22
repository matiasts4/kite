use super::*;
    use serde_json::{json, Value};

    #[test]
    fn create_agent_persists_avatar_model_mode_and_effort() {
        let created = create_agent(Some(json!({
            "name": "Creation Integrity Agent",
            "engine": "claude-code",
            "purpose": "Verify create_agent persistence",
            "avatar": "{\"glyph\":\"rocket\"}",
            "defaultModel": "claude-sonnet-4-5",
            "defaultMode": "acceptEdits",
            "effort": "high"
        })));
        let id = created.get("id").and_then(Value::as_str).unwrap().to_string();
        assert_eq!(created.get("avatar").and_then(Value::as_str), Some("{\"glyph\":\"rocket\"}"));
        assert_eq!(created.get("defaultModel").and_then(Value::as_str), Some("claude-sonnet-4-5"));
        assert_eq!(created.get("defaultMode").and_then(Value::as_str), Some("acceptEdits"));
        let opts = created.get("defaultProviderOptions").and_then(Value::as_array).unwrap();
        assert!(opts.iter().any(|o| o.get("id").and_then(Value::as_str) == Some("effort") && o.get("value").and_then(Value::as_str) == Some("high")));

        // Clean up from in-memory roster
        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
    }

    #[test]
    fn update_agent_profile_persists_character_avatar_and_resets_on_null() {
        let created = create_agent(Some(json!({
            "name": "Character Avatar Agent",
            "engine": "claude-code",
            "purpose": "Verify character avatar update and reset"
        })));
        let id = created.get("id").and_then(Value::as_str).unwrap().to_string();

        let char_json = r#"{"form":"squircle","swatch":0,"eyes":"oval","kind":"character","character":{"packId":"anime-legends","archetype":"coordinator"}}"#;
        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent",
            "brief": "Verify character avatar update and reset",
            "avatar": char_json
        })));
        assert_eq!(updated.get("avatar").and_then(Value::as_str), Some(char_json));

        // Omitting `avatar` preserves the stored character avatar
        let partial = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent Renamed",
            "brief": "Verify character avatar update and reset"
        })));
        assert_eq!(partial.get("avatar").and_then(Value::as_str), Some(char_json));

        // Passing explicit `"avatar": null` clears the stored avatar cleanly
        let reset = update_agent_profile(Some(json!({
            "agentId": id,
            "name": "Character Avatar Agent Renamed",
            "brief": "Verify character avatar update and reset",
            "avatar": Value::Null
        })));
        assert!(reset.get("avatar").is_none_or(Value::is_null));

        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
    }

    #[test]
    fn accept_agent_draft_persists_avatar_model_mode_and_effort() {
        let req_id = Uuid::new_v4().to_string();
        let drafted = draft_agent_with_ai(Some(json!({
            "requestId": req_id,
            "seed": "Security auditor",
            "desiredEngine": "codex"
        })));
        assert!(drafted.get("draft").is_some());

        let accepted = accept_agent_draft(Some(json!({
            "requestId": req_id,
            "idempotencyKey": "idem-1",
            "name": "Security Auditor",
            "brief": "Audit security.",
            "engine": "codex",
            "avatar": "shield",
            "defaultModel": "gpt-5",
            "defaultMode": "readOnly",
            "effort": "medium",
            "proactivePosture": "proactive"
        })));
        let id = accepted.get("id").and_then(Value::as_str).unwrap().to_string();
        assert_eq!(accepted.get("avatar").and_then(Value::as_str), Some("shield"));
        assert_eq!(accepted.get("defaultModel").and_then(Value::as_str), Some("gpt-5"));
        assert_eq!(accepted.get("defaultMode").and_then(Value::as_str), Some("readOnly"));
        assert_eq!(accepted.get("proactivePosture").and_then(Value::as_str), Some("proactive"));
        let opts = accepted.get("defaultProviderOptions").and_then(Value::as_array).unwrap();
        assert!(opts.iter().any(|o| o.get("id").and_then(Value::as_str) == Some("effort") && o.get("value").and_then(Value::as_str) == Some("medium")));

        let mut items = agents().lock().unwrap();
        items.retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
    }

    #[test]
    fn draft_agent_with_runner_parses_live_json_and_falls_back_on_error() {
        let (name, brief) = draft_agent_with_runner(
            "Build a release engineer",
            "claude-code",
            |_provider, _prompt| {
                Ok("```json\n{\"name\":\"Release Engineer\",\"brief\":\"## Role\\nManage releases safely.\"}\n```".to_string())
            },
        );
        assert_eq!(name, "Release Engineer");
        assert!(brief.contains("Manage releases safely."));

        let (fallback_name, fallback_brief) = draft_agent_with_runner(
            "Create a frontend accessibility reviewer",
            "claude-code",
            |_provider, _prompt| Err("provider unavailable".to_string()),
        );
        assert!(!fallback_name.is_empty());
        assert!(fallback_brief.contains("## Execution Standards"));
    }

    #[test]
    fn run_provider_draft_prompt_refuses_live_cli_spawn_in_tests() {
        let err = run_provider_draft_prompt("grok", "Security auditor")
            .expect_err("unit tests must never spawn live external provider CLIs");
        assert!(err.contains("disabled in unit tests"), "got: {err}");
    }

    #[test]
    fn autonomy_config_roundtrips_and_places_sandbox_rejects_outside_paths() {
        let agent_id = format!("test-autonomy-{}", Uuid::new_v4());
        let mut cfg = AgentAutonomyConfig::default();
        cfg.tool_policies.insert("tasks".into(), "deny".into());
        cfg.tool_policies.insert("shell".into(), "ask".into());
        cfg.max_turns_per_run = Some(15);
        cfg.max_duration_secs = Some(600);
        cfg.failover_engines = vec!["codex".into(), "grok".into()];
        save_agent_autonomy_config(&agent_id, &cfg).expect("save autonomy config");

        let loaded = load_agent_autonomy_config(&agent_id);
        assert_eq!(loaded, cfg);

        let temp_root = std::env::temp_dir().join(format!("kite_places_root_{}", Uuid::new_v4()));
        let outside_root = std::env::temp_dir().join(format!("kite_places_out_{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_root).unwrap();
        std::fs::create_dir_all(&outside_root).unwrap();
        let inside_file = temp_root.join("notes.md");
        let outside_file = outside_root.join("secret.txt");
        std::fs::write(&inside_file, "ok").unwrap();
        std::fs::write(&outside_file, "secret").unwrap();

        let roots = vec![temp_root.clone()];
        assert!(validate_path_within_authorized_roots(&inside_file, &roots).is_ok());
        assert!(validate_path_within_authorized_roots(&outside_file, &roots).is_err());

        let _ = std::fs::remove_dir_all(&temp_root);
        let _ = std::fs::remove_dir_all(&outside_root);
    }

    #[test]
    fn audit_log_roundtrips_dry_run_eval_blocks_mutations_and_bundle_strips_secrets() {
        // 1. Audit log SQLite CRUD + filtering
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE agent_audit_log (
                id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, thread_id TEXT,
                tool_name TEXT NOT NULL, tool_family TEXT NOT NULL, verdict TEXT NOT NULL,
                reason TEXT, duration_ms INTEGER NOT NULL DEFAULT 0, skill_event TEXT,
                created_at_unix_ms INTEGER NOT NULL
            );",
        )
        .unwrap();
        record_agent_audit_in_conn(
            &conn,
            &AgentAuditLogEntry {
                id: "aud-1".into(),
                agent_id: "ag-audit".into(),
                thread_id: Some("t-1".into()),
                tool_name: "kite_diff".into(),
                tool_family: "diff".into(),
                verdict: "denied".into(),
                reason: Some("Policy denied".into()),
                duration_ms: 4,
                skill_event: None,
                created_at_unix_ms: 1000,
            },
        )
        .unwrap();
        let denied = list_agent_audit_log_in_conn(&conn, Some("ag-audit"), Some("denied"), None, 10).unwrap();
        assert_eq!(denied.len(), 1);
        assert_eq!(denied[0].tool_name, "kite_diff");

        // 2. Dry-run eval blocks mutating calls & computes token budget
        let mind_root = std::env::temp_dir().join(format!("kite_eval_mind_{}", Uuid::new_v4()));
        let eval_agent_id = format!("test-eval-{}", Uuid::new_v4());
        std::fs::create_dir_all(mind_root.join(&eval_agent_id)).unwrap();
        let res = eval_agent_prompts_at(
            &mind_root,
            &eval_agent_id,
            &[
                "Read diff status".to_string(),
                "Write file and run cargo test".to_string(),
            ],
        );
        assert_eq!(res["totalCases"], 2);
        assert!(res["blockedMutations"].as_u64().unwrap() >= 2);
        assert_eq!(res["results"][0]["passed"], true);
        assert_eq!(res["results"][1]["passed"], false);

        // 3. Bundle secret & path stripping + curated 28 templates
        let raw_secret = "Use key sk-testsecret12345 and Bearer abcdef99 in C:\\Users\\Dev\\secret\\repo or /home/dev/project.";
        let sanitized = strip_bundle_secrets_and_paths(raw_secret);
        assert!(!sanitized.contains("sk-testsecret12345"));
        assert!(!sanitized.contains("abcdef99"));
        assert!(!sanitized.contains("C:\\Users\\Dev"));
        assert!(!sanitized.contains("/home/dev/project"));
        assert!(sanitized.contains("[REDACTED]"));
        assert!(sanitized.contains("<workspace>"));

        let templates = list_curated_agent_templates();
        let tpl_arr = templates["templates"].as_array().unwrap();
        assert_eq!(tpl_arr.len(), 28);
        assert!(tpl_arr.iter().any(|t| t["id"] == "workspace-chief-of-staff" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "odd-product-scout" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "hygiene-commit-steward" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "autonomous-delivery-watchdog" && t["category"] == "proactive"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "product-owner" && t["category"] == "planning"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "project-guardian" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "verifier" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "spec-keeper" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "argos" && t["engine"] == "antigravity"));
        assert!(tpl_arr.iter().any(|t| t["id"] == "evolution-architect" && t["engine"] == "antigravity"));
        assert!(!tpl_arr.iter().any(|t| {
            let name = t["name"].as_str().unwrap_or("");
            name.contains("Blind Judge") || name.contains("QA Hunter") || name == "Watchdog"
        }));

        let summary = get_agent_autonomy_summary(None);
        assert!(summary["auditCounts"].is_object());
        assert!(summary["recentRoutineRuns"].is_array());
        let rail = list_agent_rail_activity_sync(None);
        if let Some(first) = rail.first() {
            assert!(first["runningSources"].is_array());
        }

        let _ = std::fs::remove_dir_all(&mind_root);
    }

    #[test]
    fn create_update_and_import_preserve_full_agent_fields_and_readiness_rubric() {
        let ws_dir = std::env::temp_dir().join(format!("kite-ag-rt-ws-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::write(ws_dir.join("AGENTS.md"), "# Workspace Rules\nClean room.\n").unwrap();

        let created = create_agent(Some(json!({
            "name": "Full Roundtrip Agent",
            "engine": "antigravity",
            "brief": "## Job\nKeep code clean.\n\n## Never-List\n- Never leak secrets.\n\n## First Task\nInspect status.",
            "memoryBudget": 3200,
            "reflectionMode": "auto",
            "allowAgentScheduling": true,
            "allowAgentMessaging": false,
            "placeDisplayNames": [ws_dir.to_string_lossy()],
            "disabledPluginIds": ["kite-ctx"],
            "linkedSkillRefs": ["workspace:odd-workflow"],
            "toolPolicies": { "shell": "ask", "filesystem_write": "ask", "ctx": "allow" },
            "maxTurnsPerRun": 12,
            "maxDurationSecs": 600,
            "failoverEngines": ["codex"],
            "sensitivePathRules": ["deploy/prod/**", "deploy/prod/**", "  ", "db/migrations/*.sql"],
            "knowledgePacks": [{ "name": "Agents", "rootPath": ws_dir.to_string_lossy(), "globs": ["AGENTS.md"], "enabled": true }]
        })));
        let id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["memoryBudget"], 3200);
        assert_eq!(created["reflectionMode"], "auto");
        assert_eq!(created["allowAgentMessaging"], false);
        assert_eq!(created["linkedSkillRefs"], json!(["workspace:odd-workflow"]));
        assert_eq!(created["toolPolicies"]["shell"], "ask");
        assert_eq!(created["failoverEngines"], json!(["codex"]));
        assert_eq!(
            created["sensitivePathRules"],
            json!(["deploy/prod/**", "db/migrations/*.sql"])
        );
        assert_eq!(created["knowledgePacks"][0]["name"], "Agents");

        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "linkedSkillRefs": ["workspace:odd-workflow", "workspace:kite-delivery-loop"],
            "toolPolicies": { "shell": "deny", "filesystem_write": "ask", "ctx": "allow" },
            "failoverEngines": ["claude-code"],
            "sensitivePathRules": ["infra/**", "src/billing/**"]
        })));
        assert_eq!(
            updated["linkedSkillRefs"],
            json!(["workspace:odd-workflow", "workspace:kite-delivery-loop"])
        );
        assert_eq!(updated["toolPolicies"]["shell"], "deny");
        assert_eq!(updated["failoverEngines"], json!(["claude-code"]));
        assert_eq!(
            updated["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );

        let bundle = export_agent_bundle(Some(json!({ "agentId": id }))).unwrap();
        assert_eq!(
            bundle["agent"]["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );
        let imported = import_agent_bundle(Some(json!({ "bundle": bundle }))).unwrap();
        let imported_id = imported["agent"]["id"].as_str().unwrap().to_string();
        assert_eq!(imported["agent"]["reflectionMode"], "auto");
        assert_eq!(imported["agent"]["memoryBudget"], 3200);
        assert_eq!(imported["agent"]["toolPolicies"]["shell"], "deny");
        assert_eq!(
            imported["agent"]["sensitivePathRules"],
            json!(["infra/**", "src/billing/**"])
        );
        assert_eq!(
            imported["agent"]["linkedSkillRefs"],
            json!(["workspace:odd-workflow", "workspace:kite-delivery-loop"])
        );

        let bare = create_agent(Some(json!({
            "name": "Bare Agent",
            "engine": "antigravity",
            "brief": "Helper"
        })));
        let bare_id = bare["id"].as_str().unwrap().to_string();
        let bare_eval = eval_agent_prompts_at(
            &crate::agent_mind::agents_root(),
            &bare_id,
            &["Read diff".to_string()],
        );
        assert!(bare_eval["readinessScore"].as_u64().unwrap() < 30);
        assert_eq!(bare_eval["readinessPillars"].as_array().unwrap().len(), 8);

        let rich_eval = eval_agent_prompts_at(
            &crate::agent_mind::agents_root(),
            &id,
            &["Read diff".to_string()],
        );
        assert!(
            rich_eval["readinessScore"].as_u64().unwrap() >= 85,
            "richly configured specialist should score >= 85, got {}",
            rich_eval["readinessScore"]
        );

        agents().lock().unwrap().retain(|a| a.id != id && a.id != imported_id && a.id != bare_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&imported_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&bare_id));
    }

    #[test]
    fn install_curated_agent_template_is_idempotent_for_ship_guard_and_discovery_architect() {
        let ws_dir = std::env::temp_dir().join(format!("kite-curated-ws-{}", Uuid::new_v4()));
        std::fs::create_dir_all(ws_dir.join("odd").join("tasks")).unwrap();
        std::fs::create_dir_all(ws_dir.join("docs")).unwrap();
        std::fs::write(ws_dir.join("AGENTS.md"), "# Kite Agents\n").unwrap();
        std::fs::write(ws_dir.join("odd").join("tasks").join("sample.md"), "# Sample ODD\n").unwrap();

        let ws_str = ws_dir.to_string_lossy().to_string();

        // Install Ship Guard twice (idempotent)
        let first_sg = install_curated_agent_template_core("ship-guard", Some(&ws_str), &[]).unwrap();
        assert_eq!(first_sg["created"], true);
        assert_eq!(first_sg["agent"]["engine"], "antigravity");
        assert!(
            first_sg["readinessScore"].as_u64().unwrap() >= 85,
            "ship-guard readiness must be >= 85, got {}",
            first_sg["readinessScore"]
        );
        let sg_id = first_sg["agentId"].as_str().unwrap().to_string();

        let second_sg = install_curated_agent_template_core("ship-guard", Some(&ws_str), &[]).unwrap();
        assert_eq!(second_sg["created"], false);
        assert_eq!(second_sg["agentId"].as_str(), Some(sg_id.as_str()));
        assert_eq!(
            second_sg["agent"]["linkedSkillRefs"],
            json!([
                "workspace:work-unit-commits",
                "workspace:pre-push-cleanroom-gate",
                "workspace:judgment-day"
            ])
        );

        // Install Discovery Architect via IPC entrypoint
        let da = install_curated_agent_template(json!({
            "request": {
                "templateId": "discovery-architect",
                "workspacePath": ws_str
            }
        }))
        .unwrap();
        assert_eq!(da["created"], true);
        assert_eq!(da["agent"]["engine"], "antigravity");
        assert!(
            da["readinessScore"].as_u64().unwrap() >= 85,
            "discovery-architect readiness must be >= 85, got {}",
            da["readinessScore"]
        );
        let da_id = da["agentId"].as_str().unwrap().to_string();
        assert_eq!(
            da["agent"]["linkedSkillRefs"],
            json!([
                "workspace:port-from-product",
                "workspace:odd-workflow",
                "workspace:cognitive-doc-design"
            ])
        );

        agents().lock().unwrap().retain(|a| a.id != sg_id && a.id != da_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&sg_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&da_id));
    }

    #[test]
    fn availability_snapshot_covers_all_29_teammate_engines() {
        let snap = availability_snapshot();
        let rows = snap["teammates"].as_array().expect("teammates array");
        let engines: Vec<&str> = rows
            .iter()
            .filter_map(|row| row.get("engine").and_then(|v| v.as_str()))
            .collect();
        for expected in [
            "claude-code",
            "codex",
            "cursor",
            "gemini",
            "github-copilot",
            "droid",
            "open-code",
            "opencode2",
            "deep-seek",
            "grok",
            "kimi",
            "kiro",
            "cline",
            "goose",
            "qwen-code",
            "hermes",
            "aug",
            "devin",
            "omp",
            "kilo",
            "mimo-code",
            "codebuddy",
            "pi",
            "amp",
            "antigravity",
            "gentle-shell",
            "qoder",
            "aider",
            "muse",
        ] {
            assert!(
                engines.contains(&expected),
                "availability_snapshot missing engine {expected}"
            );
        }
        assert_eq!(engines.len(), 29);
    }

    #[test]
    fn sensitive_path_rules_cap_at_50_and_rail_forwards_sensitive_approvals() {
        let many_rules: Vec<Value> = (0..75).map(|i| json!(format!("custom/rule-{i}/**"))).collect();
        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(&json!({ "sensitive_path_rules": many_rules }), &mut cfg);
        assert_eq!(cfg.sensitive_path_rules.len(), 50);
        assert_eq!(cfg.sensitive_path_rules[0], "custom/rule-0/**");
        assert_eq!(cfg.sensitive_path_rules[49], "custom/rule-49/**");

        let created = create_agent(Some(json!({
            "name": "Rail Sensitive Agent",
            "engine": "antigravity",
            "brief": "Checks rail activity"
        })));
        let id = created["id"].as_str().unwrap().to_string();
        let agents_root = crate::agent_mind::agents_root();
        let upserted = crate::agent_items::upsert_sensitive_approval_work_item_at(
            &agents_root,
            crate::agent_items::SensitiveApprovalWorkItemRequest {
                agent_id: id.clone(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Swarm edit".to_string(),
                description: None,
                question: Some("Allow?".to_string()),
                linked_thread_id: Some("thr-rail-1".to_string()),
                approval_request_id: Some("req-rail-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Swarm".to_string()],
                target_paths: vec!["src-tauri/src/chat/swarm/mod.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        assert_eq!(upserted["created"], true);

        let rail = list_agent_rail_activity_sync(None);
        let entry = rail
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(id.as_str()))
            .expect("agent rail entry");
        assert_eq!(entry["needsYou"], true);
        assert_eq!(entry["sensitiveApprovalCount"], 1);
        assert_eq!(entry["sensitiveModules"], json!(["Swarm"]));

        agents().lock().unwrap().retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(agents_root.join(&id));
    }

    #[test]
    fn update_agent_profile_propagates_default_mode_to_idle_threads_only() {
        let created = create_agent(Some(json!({
            "name": "Mode Sync Agent",
            "engine": "antigravity",
            "brief": "Propagates mode",
            "defaultMode": "supervised"
        })));
        let id = created["id"].as_str().unwrap().to_string();
        let idle_tid = format!("thr-idle-{}", Uuid::new_v4());
        let running_tid = format!("thr-run-{}", Uuid::new_v4());
        let other_tid = format!("thr-other-{}", Uuid::new_v4());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({ "id": idle_tid, "profileId": id, "mode": "supervised", "status": "idle" }));
            list.push(json!({ "id": running_tid, "profileId": id, "mode": "supervised", "status": "running" }));
            list.push(json!({ "id": other_tid, "profileId": "other-agent", "mode": "supervised", "status": "idle" }));
        }

        let updated = update_agent_profile(Some(json!({
            "agentId": id,
            "defaultMode": "fullAccess"
        })));
        assert_eq!(updated["defaultMode"], "fullAccess");

        {
            let list = threads().lock().unwrap();
            let idle_mode = list.iter().find(|t| t["id"] == idle_tid).and_then(|t| t["mode"].as_str());
            let run_mode = list.iter().find(|t| t["id"] == running_tid).and_then(|t| t["mode"].as_str());
            let other_mode = list.iter().find(|t| t["id"] == other_tid).and_then(|t| t["mode"].as_str());
            assert_eq!(idle_mode, Some("fullAccess"));
            assert_eq!(run_mode, Some("supervised"));
            assert_eq!(other_mode, Some("supervised"));
            drop(list);
        }

        threads().lock().unwrap().retain(|t| {
            let tid = t["id"].as_str().unwrap_or("");
            tid != idle_tid && tid != running_tid && tid != other_tid
        });
        agents().lock().unwrap().retain(|a| a.id != id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&id));
    }

    #[test]
    fn canonical_tool_families_include_campaign_and_subagents() {
        assert_eq!(CANONICAL_TOOL_FAMILIES.len(), 13);
        assert!(CANONICAL_TOOL_FAMILIES.contains(&"campaign"));
        assert!(CANONICAL_TOOL_FAMILIES.contains(&"subagents"));

        let agent_id = format!("test-families-{}", Uuid::new_v4());
        set_agent_tool_policy_allow(&agent_id, "campaign").expect("allow campaign family");
        set_agent_tool_policy_allow(&agent_id, "subagents").expect("allow subagents family");
        let cfg = load_agent_autonomy_config(&agent_id);
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));
        assert_eq!(cfg.tool_policies.get("subagents").map(String::as_str), Some("allow"));
    }

    #[test]
    fn proactive_posture_create_update_validation_and_starter_sync() {
        assert_eq!(normalize_proactive_posture("  PROACTIVE "), Some("proactive"));
        assert_eq!(normalize_proactive_posture("Autonomous"), Some("autonomous"));
        assert_eq!(normalize_proactive_posture("on_demand"), Some("on_demand"));
        assert_eq!(normalize_proactive_posture("turbo"), None);
        assert_eq!(normalize_proactive_posture(""), None);

        let default_agent = create_agent(Some(json!({
            "name": "Default Posture Agent",
            "engine": "antigravity",
            "brief": "Checks default posture"
        })));
        let default_id = default_agent["id"].as_str().unwrap().to_string();
        assert_eq!(default_agent["proactivePosture"], "on_demand");

        let proactive_agent = create_agent(Some(json!({
            "name": "Proactive Posture Agent",
            "engine": "antigravity",
            "brief": "Checks proactive posture",
            "proactivePosture": "  PROACTIVE "
        })));
        let proactive_id = proactive_agent["id"].as_str().unwrap().to_string();
        assert_eq!(proactive_agent["proactivePosture"], "proactive");

        // Invalid posture is rejected cleanly without mutating the stored profile
        let invalid = update_agent_profile(Some(json!({
            "agentId": proactive_id,
            "proactivePosture": "hyper_auto"
        })));
        assert_eq!(invalid["valid"], false);
        assert_eq!(invalid["code"], "invalid_proactive_posture");
        assert!(invalid["error"].as_str().is_some());
        assert_eq!(agent_profile_json(&proactive_id)["proactivePosture"], "proactive");

        // Valid posture update + syncStarterRoutines
        let updated = update_agent_profile(Some(json!({
            "agentId": default_id,
            "proactivePosture": "autonomous",
            "syncStarterRoutines": true
        })));
        assert_eq!(updated["proactivePosture"], "autonomous");
        assert_eq!(agent_profile_json(&default_id)["proactivePosture"], "autonomous");
        let has_starter = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .any(|r| r.get("agentId").and_then(Value::as_str) == Some(default_id.as_str()));
        assert!(
            has_starter,
            "syncStarterRoutines: true should ensure a starter routine for autonomous posture"
        );

        // Reverting back to on_demand WITHOUT syncStarterRoutines must pause starterPosture routines
        let reverted = update_agent_profile(Some(json!({
            "agentId": default_id,
            "proactivePosture": "on_demand"
        })));
        assert_eq!(reverted["proactivePosture"], "on_demand");
        let starter_still_enabled = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .any(|r| {
                r.get("agentId").and_then(Value::as_str) == Some(default_id.as_str())
                    && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && r.get("enabled").and_then(Value::as_bool) == Some(true)
            });
        assert!(
            !starter_still_enabled,
            "reverting posture to on_demand must pause starterPosture routines even without syncStarterRoutines"
        );

        crate::persist::routines()
            .lock()
            .unwrap()
            .retain(|r| r.get("agentId").and_then(Value::as_str) != Some(default_id.as_str()));
        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != default_id && a.id != proactive_id);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&default_id));
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&proactive_id));
    }

