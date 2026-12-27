use super::*;
use serde_json::{json, Value};

    #[test]
    fn update_agent_profile_places_syncs_packs_routines_and_invalidates_idle_sessions() {
        let suffix = Uuid::new_v4().simple().to_string();
        let ws_old_id = format!("ws-old-{suffix}");
        let ws_new_id = format!("ws-new-{suffix}");
        let ws_old_dir = std::env::temp_dir().join(format!("kite-sync-old-{suffix}"));
        let ws_new_dir = std::env::temp_dir().join(format!("kite-sync-new-{suffix}"));
        std::fs::create_dir_all(&ws_old_dir).unwrap();
        std::fs::create_dir_all(&ws_new_dir).unwrap();
        std::fs::write(ws_old_dir.join("OLD.md"), "# Old Repo").unwrap();
        std::fs::write(ws_new_dir.join("NEW.md"), "# New Repo").unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_old_id.clone(),
                display_name: format!("Old Repo {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            wss.push(crate::persist::Workspace {
                id: ws_new_id.clone(),
                display_name: format!("New Repo {suffix}"),
                created_at_unix_ms: 2,
                last_opened_at_unix_ms: 2,
                pinned: false,
                available: true,
            });
            let mut ps = crate::persist::paths().lock().unwrap();
            ps.insert(ws_old_id.clone(), plain_display_path(&ws_old_dir));
            ps.insert(ws_new_id.clone(), plain_display_path(&ws_new_dir));
        }

        let created = create_agent(Some(json!({
            "name": "Sync Cascade Agent",
            "engine": "claude-code",
            "brief": "Cascades Places changes",
            "templateId": "evolution-architect",
            "placeDisplayNames": [plain_display_path(&ws_old_dir)]
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let mind_root = crate::agent_mind::agents_root();

        let mut cfg = load_agent_autonomy_config(&aid);
        cfg.knowledge_packs = vec![KnowledgePackConfig {
            id: "kp-evolution-architect-workspace".to_string(),
            name: "Workspace Overview".to_string(),
            root_path: plain_display_path(&ws_old_dir),
            globs: vec!["*.md".to_string()],
            enabled: true,
        }];
        save_agent_autonomy_config(&aid, &cfg).unwrap();
        sync_autonomy_knowledge_packs_to_mind(&mind_root, &aid, &cfg, Some(&ws_old_dir));

        let routine_id = format!("rt-sync-{suffix}");
        crate::persist::routines().lock().unwrap().push(json!({
            "id": routine_id,
            "agentId": aid,
            "workspaceId": ws_old_id,
            "author": "template",
            "templateRoutineId": "evolution-architect-charter-scout",
            "starterPosture": false,
            "title": "Charter Scout"
        }));

        let idle_tid = format!("thr-idle-sync-{suffix}");
        threads().lock().unwrap().push(json!({
            "id": idle_tid,
            "profileId": aid,
            "workspaceId": ws_old_id,
            "status": "idle"
        }));
        {
            let mut mgr = crate::chat::runtime::session_manager().lock().unwrap();
            let spec = crate::chat::session::SessionSpec {
                thread_id: idle_tid.clone(),
                driver: "antigravity".to_string(),
                connection_id: None,
                working_directory: Some(plain_display_path(&ws_old_dir)),
                mode: crate::chat::session::SessionMode::Persistent,
                recipe: None,
                resume_handle: None,
                extra_env: Vec::new(),
            };
            let transport = Box::new(crate::chat::session::ScriptedTransport::new());
            mgr.attach(spec, transport).unwrap();
            mgr.start(&idle_tid).unwrap();
        }

        let updated = update_agent_profile(Some(json!({
            "agentId": aid,
            "placeDisplayNames": [plain_display_path(&ws_new_dir)]
        })));
        assert_eq!(
            updated["placeDisplayNames"],
            json!([plain_display_path(&ws_new_dir)])
        );

        let updated_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(
            updated_cfg.knowledge_packs[0].root_path,
            plain_display_path(&ws_new_dir)
        );
        let updated_idx = crate::agent_mind::knowledge::load_knowledge_index_at(&mind_root, &aid);
        let pack_idx = updated_idx
            .packs
            .iter()
            .find(|p| p.id == "kp-evolution-architect-workspace")
            .unwrap();
        assert_eq!(
            normalize_comparable_path(&pack_idx.root),
            normalize_comparable_path(&plain_display_path(&ws_new_dir))
        );
        assert!(
            updated_idx
                .chunks
                .iter()
                .any(|c| c.path.ends_with("NEW.md")),
            "expected reindexed NEW.md chunk in {:?}",
            updated_idx.chunks
        );
        assert!(
            !updated_idx
                .chunks
                .iter()
                .any(|c| c.path.ends_with("OLD.md")),
            "stale OLD.md chunk must be purged"
        );

        let routine_ws = crate::persist::routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(routine_id.as_str()))
            .and_then(|r| r.get("workspaceId").and_then(Value::as_str).map(ToString::to_string));
        assert_eq!(routine_ws, Some(ws_new_id.clone()));

        assert!(
            crate::chat::runtime::session_manager()
                .lock()
                .unwrap()
                .status(&idle_tid)
                .is_none(),
            "idle warm session must be invalidated when Places change"
        );

        threads().lock().unwrap().retain(|t| t["id"] != idle_tid);
        crate::persist::routines()
            .lock()
            .unwrap()
            .retain(|r| r["id"] != routine_id);
        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_old_id && w.id != ws_new_id);
        let mut ps = crate::persist::paths().lock().unwrap();
        ps.remove(&ws_old_id);
        ps.remove(&ws_new_id);
        drop(ps);
        let _ = std::fs::remove_dir_all(&ws_old_dir);
        let _ = std::fs::remove_dir_all(&ws_new_dir);
        let _ = std::fs::remove_dir_all(mind_root.join(&aid));
    }

    #[test]
    fn continuous_evolution_defaults_and_explicit_overrides() {
        let default_cfg = AgentAutonomyConfig::default();
        assert!(is_continuous_evolution_enabled("evolution-architect", &default_cfg, None));
        assert!(is_continuous_evolution_enabled("custom-1", &default_cfg, Some("evolution-architect")));
        assert!(is_continuous_evolution_enabled("custom-2", &default_cfg, Some("product-owner")));
        assert!(is_continuous_evolution_enabled("custom-3", &default_cfg, Some("workspace-chief-of-staff")));
        assert!(!is_continuous_evolution_enabled("custom-blank", &default_cfg, None));

        let mut policy_allow = AgentAutonomyConfig::default();
        policy_allow.tool_policies.insert("campaign".into(), "allow".into());
        assert!(is_continuous_evolution_enabled("custom-blank", &policy_allow, None));

        let mut policy_deny = AgentAutonomyConfig::default();
        policy_deny.tool_policies.insert("campaign".into(), "deny".into());
        assert!(!is_continuous_evolution_enabled("evolution-architect", &policy_deny, None));

        let mut explicit_off = AgentAutonomyConfig::default();
        explicit_off.continuous_evolution_enabled = Some(false);
        explicit_off.tool_policies.insert("campaign".into(), "allow".into());
        assert!(!is_continuous_evolution_enabled("evolution-architect", &explicit_off, None));
    }

    #[test]
    fn continuous_evolution_toggle_syncs_tool_policies_and_persists() {
        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(&json!({ "continuousEvolutionEnabled": true }), &mut cfg);
        assert_eq!(cfg.continuous_evolution_enabled, Some(true));
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));

        sanitize_autonomy_config_patch(
            &json!({
                "continuousEvolutionEnabled": false,
                "toolPolicies": { "campaign": "ask" }
            }),
            &mut cfg,
        );
        assert_eq!(cfg.continuous_evolution_enabled, Some(false));
        assert_eq!(cfg.tool_policies.get("campaign").map(String::as_str), Some("ask"));

        let aid = format!("test-evo-agent-{}", now_ms());
        agents().lock().unwrap().push(AgentProfile {
            id: aid.clone(),
            name: "Custom Specialist".into(),
            engine: "antigravity".into(),
            purpose: "Test".into(),
            brief: "Test".into(),
            avatar: None,
            created_at_unix_ms: now_ms(),
            pinned: false,
            order: 99,
            memory_budget: Some(2200),
            reflection_mode: Some("ask".into()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("automatic".into()),
            default_plan: Some(false),
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".into()),
            default_node_id: None,
        });

        let initial = load_agent_profile(json!({ "agentId": aid }));
        assert_eq!(initial["continuousEvolutionEnabled"], json!(false));

        let enabled = update_agent_profile(Some(json!({
            "agentId": aid,
            "continuousEvolutionEnabled": true
        })));
        assert_eq!(enabled["continuousEvolutionEnabled"], json!(true));
        assert_eq!(enabled["toolPolicies"]["campaign"], json!("allow"));

        let listed = list_agent_profiles_sync();
        let entry = listed
            .iter()
            .find(|v| v.get("id").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent in list_agent_profiles");
        assert_eq!(entry["continuousEvolutionEnabled"], json!(true));

        let reloaded_cfg = load_agent_autonomy_config(&aid);
        assert_eq!(reloaded_cfg.continuous_evolution_enabled, Some(true));
        assert_eq!(reloaded_cfg.tool_policies.get("campaign").map(String::as_str), Some("allow"));

        let disabled = update_agent_profile(Some(json!({
            "agentId": aid,
            "continuousEvolutionEnabled": false
        })));
        assert_eq!(disabled["continuousEvolutionEnabled"], json!(false));
        assert_eq!(disabled["toolPolicies"]["campaign"], json!("deny"));

        agents().lock().unwrap().retain(|a| a.id != aid);
    }

    #[test]
    fn argos_primary_agent_is_seeded_pinned_non_deletable_and_auto_provisioned() {
        let seeded = crate::persist::seed_agents();
        let argos_seed = seeded
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos primary agent must be present in seed_agents()");
        assert!(is_argos_primary_agent_id(&argos_seed.id));
        assert_eq!(argos_seed.name, "Argos");
        assert!(argos_seed.pinned);
        assert_eq!(argos_seed.order, 0);
        assert_eq!(argos_seed.engine, "antigravity");
        assert_eq!(argos_seed.default_mode.as_deref(), Some("fullAccess"));
        assert_eq!(argos_seed.allow_agent_scheduling, Some(true));
        assert_eq!(argos_seed.allow_agent_messaging, Some(true));
        assert_eq!(seeded.len(), 1);

        // Reset in-memory agents without Argos to verify ensure_argos_primary_agent_at
        let temp_mind = std::env::temp_dir().join(format!("kite-argos-ensure-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&temp_mind).unwrap();

        let snapshot = {
            let mut list = agents().lock().unwrap();
            let prev = list.clone();
            list.retain(|a| !is_argos_primary_agent_id(&a.id));
            prev
        };

        let ensured = ensure_argos_primary_agent_at(&temp_mind).expect("ensure Argos succeeds");
        assert_eq!(ensured.id, ARGOS_PRIMARY_AGENT_ID);
        assert!(ensured.pinned);
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md").is_file());
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md").is_file());
        assert!(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md").is_file());

        // Existing SOUL/MEMORY/USER must NEVER be overwritten on subsequent ensure calls
        let custom_soul = "# Custom Argos Soul\nPreserved builder voice.\n";
        let custom_memory = "# Argos Memory\nPreserved memory entry.\n";
        let custom_user = "# User\nBuilder prefers Spanish.\n";
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md"), custom_soul).unwrap();
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md"), custom_memory).unwrap();
        std::fs::write(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md"), custom_user).unwrap();
        let _ = ensure_argos_primary_agent_at(&temp_mind).expect("idempotent ensure succeeds");
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("SOUL.md")).unwrap(),
            custom_soul
        );
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("MEMORY.md")).unwrap(),
            custom_memory
        );
        assert_eq!(
            std::fs::read_to_string(temp_mind.join(ARGOS_PRIMARY_AGENT_ID).join("USER.md")).unwrap(),
            custom_user
        );

        // Non-deletability and permanent pin enforcement
        let del = delete_agent_profile(Some(json!({ "agentId": ARGOS_PRIMARY_AGENT_ID })));
        assert_eq!(del["deleted"], json!(false));
        assert!(del["error"].as_str().unwrap_or("").to_lowercase().contains("primary"));
        assert!(agents().lock().unwrap().iter().any(|a| a.id == ARGOS_PRIMARY_AGENT_ID));

        let unpin_attempt = set_agent_pinned(json!({
            "agentId": ARGOS_PRIMARY_AGENT_ID,
            "pinned": false
        }));
        let argos_after_unpin = unpin_attempt
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos stays in roster");
        assert!(argos_after_unpin.pinned, "Argos cannot be unpinned");

        let profile = agent_profile_json(ARGOS_PRIMARY_AGENT_ID);
        assert_eq!(profile["isPrimary"], json!(true));
        assert_eq!(profile["nonDeletable"], json!(true));
        let listed = list_agent_profiles_sync();
        let listed_argos = listed
            .iter()
            .find(|v| v["id"] == ARGOS_PRIMARY_AGENT_ID)
            .expect("Argos in list_agent_profiles");
        assert_eq!(listed_argos["isPrimary"], json!(true));
        assert_eq!(listed_argos["nonDeletable"], json!(true));

        *agents().lock().unwrap() = snapshot;
        let _ = std::fs::remove_dir_all(&temp_mind);
    }

    #[test]
    fn agent_trust_ladder_and_budget_policy_roundtrip_and_promote_demote() {
        crate::persist::initial_state();
        let aid = format!("test-trust-{}", Uuid::new_v4());
        let temp_mind = std::env::temp_dir().join(format!("kite-agent-trust-{}", Uuid::new_v4()));
        std::fs::create_dir_all(temp_mind.join(&aid)).unwrap();

        let mut cfg = AgentAutonomyConfig::default();
        sanitize_autonomy_config_patch(
            &json!({
                "trustLevel": "audit",
                "budgetPolicy": {
                    "maxTokensPerDay": 250000,
                    "maxWallSecsPerDay": 1800,
                    "maxRunsPerDay": 12,
                    "circuitBreakerThreshold": 3,
                    "requireIdenticalErrorForBreaker": true
                }
            }),
            &mut cfg,
        );
        save_agent_autonomy_config(&aid, &cfg).unwrap();

        let loaded = load_agent_autonomy_config(&aid);
        assert_eq!(
            loaded.trust_ladder.as_ref().map(|t| t.level),
            Some(crate::autonomy_guard::TrustLevel::Audit)
        );
        assert_eq!(
            loaded.budget_policy.as_ref().and_then(|b| b.max_runs_per_day),
            Some(12)
        );

        for _ in 0..4 {
            let (_, tr) = record_agent_trust_outcome_at(
                &temp_mind,
                &aid,
                crate::autonomy_guard::TrustOutcome::CleanIntegration,
                None,
            )
            .unwrap();
            assert!(matches!(tr, crate::autonomy_guard::TrustTransition::Unchanged { .. }));
        }
        let (state5, tr5) = record_agent_trust_outcome_at(
            &temp_mind,
            &aid,
            crate::autonomy_guard::TrustOutcome::CleanIntegration,
            None,
        )
        .unwrap();
        assert!(matches!(
            tr5,
            crate::autonomy_guard::TrustTransition::PromotionProposed {
                from: crate::autonomy_guard::TrustLevel::Audit,
                to: crate::autonomy_guard::TrustLevel::WorktreeStage,
                consecutive_clean: 5,
            }
        ));
        assert_eq!(
            state5.pending_promotion_to,
            Some(crate::autonomy_guard::TrustLevel::WorktreeStage)
        );

        let accepted = accept_agent_trust_promotion(&aid).unwrap().expect("promotion accepted");
        assert!(matches!(
            accepted,
            crate::autonomy_guard::TrustTransition::Promoted {
                to: crate::autonomy_guard::TrustLevel::WorktreeStage,
                ..
            }
        ));

        let (demoted_state, demoted_tr) = record_agent_trust_outcome_at(
            &temp_mind,
            &aid,
            crate::autonomy_guard::TrustOutcome::Revert,
            None,
        )
        .unwrap();
        assert!(matches!(demoted_tr, crate::autonomy_guard::TrustTransition::Demoted { .. }));
        assert_eq!(demoted_state.level, crate::autonomy_guard::TrustLevel::Audit);

        let _ = std::fs::remove_dir_all(&temp_mind);
    }

    #[test]
    fn resolve_agent_authorized_roots_broadens_argos_without_places_and_restricts_specialists() {
        crate::persist::initial_state();
        let suffix = Uuid::new_v4().simple().to_string();
        let ws1_id = format!("ws-argos-1-{suffix}");
        let ws2_id = format!("ws-argos-2-{suffix}");
        let ws1_dir = std::env::temp_dir().join(format!("kite-argos-ws1-{suffix}"));
        let ws2_dir = std::env::temp_dir().join(format!("kite-argos-ws2-{suffix}"));
        std::fs::create_dir_all(&ws1_dir).unwrap();
        std::fs::create_dir_all(&ws2_dir).unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            for (id, name, dir) in [
                (&ws1_id, format!("Argos Repo 1 {suffix}"), &ws1_dir),
                (&ws2_id, format!("Argos Repo 2 {suffix}"), &ws2_dir),
            ] {
                wss.push(crate::persist::Workspace {
                    id: id.clone(),
                    display_name: name,
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
                crate::persist::paths()
                    .lock()
                    .unwrap()
                    .insert(id.clone(), plain_display_path(dir));
            }
        }

        // Ensure Argos primary agent exists and save/restore its original place_display_names.
        let _ = crate::persist::list_agents_snapshot();
        let orig_places = agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == ARGOS_PRIMARY_AGENT_ID)
            .map(|a| a.place_display_names.clone())
            .unwrap_or_default();

        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names.clear();
            }
        }

        let ws1_canon = normalize_lexical_path(&ws1_dir.canonicalize().unwrap_or(ws1_dir.clone()));
        let ws2_canon = normalize_lexical_path(&ws2_dir.canonicalize().unwrap_or(ws2_dir.clone()));

        let argos_roots = resolve_agent_authorized_roots(Some(ARGOS_PRIMARY_AGENT_ID), None);
        assert!(
            argos_roots.contains(&ws1_canon),
            "Argos without places must authorize ws1: {argos_roots:?}"
        );
        assert!(
            argos_roots.contains(&ws2_canon),
            "Argos without places must authorize ws2: {argos_roots:?}"
        );

        // Explicit places on Argos must still be respected.
        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names = vec![plain_display_path(&ws1_dir)];
            }
        }
        let argos_restricted_roots =
            resolve_agent_authorized_roots(Some(ARGOS_PRIMARY_AGENT_ID), None);
        assert!(argos_restricted_roots.contains(&ws1_canon));
        assert!(!argos_restricted_roots.contains(&ws2_canon));

        // Non-Argos specialist agent with empty places remains strictly restricted.
        let spec = create_agent(Some(json!({
            "name": "Restricted Specialist",
            "engine": "claude-code",
            "brief": "Stays scoped",
            "placeDisplayNames": []
        })));
        let spec_id = spec["id"].as_str().unwrap().to_string();
        let spec_roots = resolve_agent_authorized_roots(Some(&spec_id), None);
        assert!(!spec_roots.contains(&ws1_canon));
        assert!(!spec_roots.contains(&ws2_canon));

        // Cleanup
        {
            let mut list = agents().lock().unwrap();
            if let Some(argos) = list.iter_mut().find(|a| a.id == ARGOS_PRIMARY_AGENT_ID) {
                argos.place_display_names = orig_places;
            }
            list.retain(|a| a.id != spec_id);
        }
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws1_id && w.id != ws2_id);
        {
            let mut p = crate::persist::paths().lock().unwrap();
            p.remove(&ws1_id);
            p.remove(&ws2_id);
        }
        let _ = std::fs::remove_dir_all(&ws1_dir);
        let _ = std::fs::remove_dir_all(&ws2_dir);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&spec_id));
    }

    #[test]
    fn list_agent_rail_activity_defaults_to_top_3_including_idle_newest_first_and_tracks_total_count() {
        crate::persist::initial_state();
        let created = create_agent(Some(json!({
            "name": "Top3 Idle Projection Tester",
            "engine": "antigravity",
            "brief": "Tests default top-3 projection including idle conversations"
        })));
        let aid = created["id"].as_str().unwrap().to_string();
        let t_wait = format!("t-top3-wait-{}", Uuid::new_v4().simple());
        let t_run = format!("t-top3-run-{}", Uuid::new_v4().simple());
        let t_idle_old = format!("t-top3-idle-old-{}", Uuid::new_v4().simple());
        let t_idle_mid = format!("t-top3-idle-mid-{}", Uuid::new_v4().simple());
        let t_idle_new = format!("t-top3-idle-new-{}", Uuid::new_v4().simple());
        let t_arch = format!("t-top3-arch-{}", Uuid::new_v4().simple());
        let t_child = format!("t-top3-child-{}", Uuid::new_v4().simple());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": t_idle_old,
                "profileId": aid,
                "title": "Idle Old",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 100,
                "updatedAtUnixMs": 100,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_new,
                "profileId": aid,
                "title": "Idle Newest",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 150,
                "updatedAtUnixMs": 300,
                "items": []
            }));
            list.push(json!({
                "id": t_idle_mid,
                "profileId": aid,
                "title": "Idle Mid",
                "status": "idle",
                "unread": false,
                "createdAtUnixMs": 120,
                "updatedAtUnixMs": 200,
                "items": []
            }));
            list.push(json!({
                "id": t_wait,
                "profileId": aid,
                "title": "Waiting Chat",
                "status": "waiting",
                "unread": false,
                "createdAtUnixMs": 50,
                "updatedAtUnixMs": 50,
                "items": []
            }));
            list.push(json!({
                "id": t_run,
                "profileId": aid,
                "title": "Running Chat",
                "status": "running",
                "unread": false,
                "createdAtUnixMs": 60,
                "updatedAtUnixMs": 60,
                "items": []
            }));
            list.push(json!({
                "id": t_arch,
                "profileId": aid,
                "title": "Archived Chat",
                "status": "idle",
                "unread": false,
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            }));
            list.push(json!({
                "id": t_child,
                "profileId": aid,
                "parentThreadId": t_run,
                "startedByAgent": true,
                "title": "Child Chat",
                "status": "idle",
                "unread": false,
                "items": []
            }));
        }

        let default_rows = list_agent_rail_activity_sync(None);
        let default_row = default_rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");

        assert_eq!(default_row["totalConversationCount"], json!(5));
        assert_eq!(default_row["runningCount"], json!(1));
        assert_eq!(default_row["unreadCount"], json!(0));
        assert_eq!(default_row["needsYou"], json!(true));

        let top3 = default_row["childRuns"].as_array().expect("childRuns array");
        let top3_ids: Vec<&str> = top3
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(top3_ids, vec![t_wait.as_str(), t_run.as_str(), t_idle_new.as_str()]);
        assert_eq!(top3[2]["status"], json!("idle"));
        assert_eq!(top3[2]["attention"], json!("idle"));

        let expanded_rows = list_agent_rail_activity_sync(Some(json!({ "conversationsLimit": 10 })));
        let expanded_row = expanded_rows
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .expect("agent rail row should exist");
        let all_ids: Vec<&str> = expanded_row["childRuns"]
            .as_array()
            .expect("childRuns array")
            .iter()
            .filter_map(|c| c.get("threadId").and_then(Value::as_str))
            .collect();
        assert_eq!(
            all_ids,
            vec![
                t_wait.as_str(),
                t_run.as_str(),
                t_idle_new.as_str(),
                t_idle_mid.as_str(),
                t_idle_old.as_str(),
            ]
        );

        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(aid.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn autonomy_config_defaults_git_steward_handoff_true_and_patches_cleanly() {
        let default_cfg = AgentAutonomyConfig::default();
        assert!(default_cfg.git_steward_thread_handoff);

        let legacy: AgentAutonomyConfig =
            serde_json::from_str(r#"{"toolPolicies":{"shell":"ask"}}"#).expect("legacy json");
        assert!(legacy.git_steward_thread_handoff);

        let mut patched = legacy;
        sanitize_autonomy_config_patch(&json!({ "gitStewardThreadHandoff": false }), &mut patched);
        assert!(!patched.git_steward_thread_handoff);
    }

    #[test]
    fn agent_calibration_helpers_round_trip_global_and_agent_layers() {
        let tmp = std::env::temp_dir().join(format!("kite-agent-cal-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&tmp).unwrap();

        let global_saved =
            save_agent_calibration_at(&tmp, "global", Some("argos"), "Prefer macro upgrades.")
                .expect("global calibration save");
        assert_eq!(global_saved.global_markdown, "Prefer macro upgrades.");
        assert!(global_saved.agent_markdown.is_empty());

        let agent_saved =
            save_agent_calibration_at(&tmp, "agent", Some("argos"), "Keep briefs concise.")
                .expect("agent calibration save");
        assert_eq!(agent_saved.agent_markdown, "Keep briefs concise.");
        assert!(agent_saved.effective_markdown.contains("Prefer macro upgrades."));
        assert!(agent_saved.effective_markdown.contains("Keep briefs concise."));

        let err = save_agent_calibration_at(&tmp, "agent", None, "Missing id").unwrap_err();
        assert!(err.contains("agent_id is required"));

        let fetched = get_agent_calibration_at(&tmp, Some("argos"));
        assert_eq!(fetched, agent_saved);

        let _ = std::fs::remove_dir_all(&tmp);
    }
