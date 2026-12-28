use super::*;
use crate::agent_mind::learning::{AgentLearningRecord, LearnedStoreFile};
use crate::agent_mind::pending_writes::approve_pending_write_at;
use crate::agent_mind::skills::agent_skills_dir;
use crate::persist::{agents, paths, routines, workspaces, AgentProvenance, Workspace};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

fn test_lock() -> &'static Mutex<()> {
    static CELL: OnceLock<Mutex<()>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(()))
}

fn cleanup_test_state(
    agent_ids: &[String],
    routine_ids: &[String],
    ws_id: Option<&str>,
    dirs: &[&Path],
) {
    {
        let mut rlist = routines().lock().unwrap();
        rlist.retain(|r| {
            let rid = r.get("id").and_then(Value::as_str);
            let aid = r.get("agentId").and_then(Value::as_str);
            !rid.is_some_and(|id| routine_ids.iter().any(|x| x == id))
                && !aid.is_some_and(|id| agent_ids.iter().any(|x| x == id))
        });
    }
    {
        let mut alist = agents().lock().unwrap();
        alist.retain(|a| !agent_ids.iter().any(|id| id == &a.id));
    }
    if let Some(wid) = ws_id {
        workspaces().lock().unwrap().retain(|w| w.id != wid);
        paths().lock().unwrap().remove(wid);
    }
    for aid in agent_ids {
        let _ = set_agent_provenance(aid, &AgentProvenance::default());
    }
    for d in dirs {
        let _ = fs::remove_dir_all(d);
    }
}

#[test]
fn reconcile_dry_run_apply_backup_and_idempotency_for_legacy_product_owner() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let base = std::env::temp_dir().join(format!("kite-reconcile-e2e-{}", Uuid::new_v4()));
    let app_data_dir = base.join("appdata");
    let mind_root = app_data_dir.join("agents");
    let ws_right = base.join("ws-right");
    let ws_wrong = base.join("ws-wrong");
    fs::create_dir_all(&app_data_dir).unwrap();
    fs::create_dir_all(&mind_root).unwrap();
    fs::create_dir_all(&ws_right).unwrap();
    fs::create_dir_all(&ws_wrong).unwrap();
    fs::write(app_data_dir.join("kite.sqlite"), b"sqlite-snapshot-fixture").unwrap();

    let ws_id = Uuid::new_v4().to_string();
    let ws_name = format!("RightWorkspace-{}", &ws_id[..8]);
    workspaces().lock().unwrap().push(Workspace {
        id: ws_id.clone(),
        display_name: ws_name.clone(),
        created_at_unix_ms: 1_700_000_000_000,
        last_opened_at_unix_ms: 1_700_000_000_000,
        pinned: false,
        available: true,
    });
    paths()
        .lock()
        .unwrap()
        .insert(ws_id.clone(), ws_right.to_string_lossy().to_string());

    let po_id = Uuid::new_v4().to_string();
    let po_tpl = find_agent_template("product-owner").unwrap();
    let legacy_brief = format!(
        "{}\n\n## Autonomy\n- Legacy duplicated autonomy block\n",
        po_tpl.brief
    );

    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: po_id.clone(),
            name: "Product Owner".to_string(),
            engine: "antigravity".to_string(),
            purpose: legacy_brief.clone(),
            brief: legacy_brief.clone(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_000,
            pinned: true,
            order: 10,
            memory_budget: Some(3200),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![ws_name.clone()],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    // Clear provenance to simulate pre-v2 legacy install
    set_agent_provenance(&po_id, &AgentProvenance::default()).unwrap();

    // Autonomy config with wrong knowledgePack root + legacy filesystem_write=ask contradicting fullAccess
    let mut init_policies = BTreeMap::new();
    init_policies.insert("shell".to_string(), "deny".to_string());
    init_policies.insert("filesystem_write".to_string(), "ask".to_string());
    init_policies.insert("ctx".to_string(), "allow".to_string());
    let init_cfg = AgentAutonomyConfig {
        tool_policies: init_policies,
        max_turns_per_run: Some(16),
        max_duration_secs: Some(600),
        failover_engines: vec![],
        knowledge_packs: vec![KnowledgePackConfig {
            id: "kp-po".to_string(),
            name: "PO Context".to_string(),
            root_path: ws_wrong.to_string_lossy().to_string(),
            globs: vec!["README.md".to_string()],
            enabled: true,
        }],
        sensitive_path_rules: vec![],
        memory_write_approval: Some(false),
        ..AgentAutonomyConfig::default()
    };
    save_agent_autonomy_config(&po_id, &init_cfg).unwrap();

    // Populate agent mind dir:
    let agent_dir = mind_root.join(&po_id);
    let skills_dir = agent_skills_dir(&mind_root, &po_id);
    fs::create_dir_all(&skills_dir).unwrap();

    // 1) 200 ODD entries + 1 prompt entry + 1 dismissed key in learned.json
    let mut entries: Vec<AgentLearningRecord> = (0..200)
        .map(|i| AgentLearningRecord {
            id: format!("odd-{i}"),
            agent_id: po_id.clone(),
            text: format!("Legacy ODD entry #{i}"),
            summary: format!("Legacy ODD entry #{i}"),
            category: "decision".to_string(),
            source_kind: "odd".to_string(),
            source_ref: format!("odd/tasks/spec-{i}.md"),
            workspace_id: Some(ws_id.clone()),
            linked_thread_id: None,
            status: "active".to_string(),
            confidence: "explicit".to_string(),
            learned_at_unix_ms: 1000 + i as i64,
            last_seen_at_unix_ms: 1000 + i as i64,
            seen_count: 1,
            pinned: false,
        })
        .collect();
    entries.push(AgentLearningRecord {
        id: "prompt-keep-1".to_string(),
        agent_id: po_id.clone(),
        text: "Always prefer concise summaries.".to_string(),
        summary: "Always prefer concise summaries.".to_string(),
        category: "preference".to_string(),
        source_kind: "prompt".to_string(),
        source_ref: "thread:123".to_string(),
        workspace_id: Some(ws_id.clone()),
        linked_thread_id: None,
        status: "active".to_string(),
        confidence: "explicit".to_string(),
        learned_at_unix_ms: 5000,
        last_seen_at_unix_ms: 5000,
        seen_count: 1,
        pinned: true,
    });
    let learned_store = LearnedStoreFile {
        schema_version: 1,
        entries,
        dismissed_keys: vec!["keep-dismissed".to_string()],
        last_odd_sync_unix_ms: Some(9999),
    };
    fs::write(
        agent_dir.join("learned.json"),
        serde_json::to_vec_pretty(&learned_store).unwrap(),
    )
    .unwrap();

    // 2) Legacy untagged flat bundled skill (`product-roadmap-steward.md`) with long >80 char description
    let long_desc = "This legacy bundled skill description intentionally exceeds eighty characters to trigger stale_skill_description before upgrade.";
    let legacy_flat_skill = format!(
        "---\nname: Product Roadmap Steward\ndescription: {long_desc}\n---\n# Old Steps\nLegacy content.\n"
    );
    fs::write(skills_dir.join("product-roadmap-steward.md"), &legacy_flat_skill).unwrap();

    // Also seed `odd-spec-writer` as an explicitly user-edited/locked skill so it must stage instead of auto-overwrite
    fs::create_dir_all(skills_dir.join("odd-spec-writer")).unwrap();
    fs::write(
        skills_dir.join("odd-spec-writer").join("SKILL.md"),
        "---\nname: Custom Spec Writer\ndescription: User customized spec rules.\n---\n# Custom Body\nKeep my rules.\n",
    )
    .unwrap();
    // Legacy skills-meta.json: product-roadmap-steward has NO "origin" key (legacy), odd-spec-writer has locked=true
    fs::write(
        agent_dir.join("skills-meta.json"),
        serde_json::to_string_pretty(&json!({
            "product-roadmap-steward": {
                "enabled": true,
                "uses": 3,
                "patches": 0,
                "locked": false
            },
            "odd-spec-writer": {
                "enabled": true,
                "uses": 1,
                "patches": 1,
                "locked": true,
                "origin": "user"
            }
        }))
        .unwrap(),
    )
    .unwrap();

    // 3) Customized SOUL.md
    let custom_soul = "# Soul & Operating Posture\n\nMy custom Product Owner persona.\n";
    fs::write(agent_dir.join("SOUL.md"), custom_soul).unwrap();

    // 4) Legacy template routine missing missedRunPolicy and with legacy :::suggestion prompt + legacy PO overlapping routine
    let cos_id = Uuid::new_v4().to_string();
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: cos_id.clone(),
            name: "Workspace Chief of Staff".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Chief".to_string(),
            brief: find_agent_template("workspace-chief-of-staff").unwrap().brief.to_string(),
            avatar: None,
            created_at_unix_ms: 1_700_000_000_001,
            pinned: false,
            order: 11,
            memory_budget: Some(3200),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![ws_name.clone()],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    let cos_dir = mind_root.join(&cos_id);
    fs::create_dir_all(&cos_dir).unwrap();

    let po_routine_id = Uuid::new_v4().to_string();
    let cos_routine_id = Uuid::new_v4().to_string();
    let orphan_routine_id = Uuid::new_v4().to_string();
    let missing_agent_id = Uuid::new_v4().to_string();
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": po_routine_id,
            "agentId": po_id,
            "templateRoutineId": "product-owner-session-pulse",
            "name": "Session Open Roadmap & Focus Pulse",
            "prompt": "Old prompt with :::suggestion legacy syntax",
            "cadence": { "kind": "on_session_open" },
            "triggerType": "on_session_open",
            "routineMode": "look_around",
            "author": "template",
            "enabled": true
        }));
        rlist.push(json!({
            "id": cos_routine_id,
            "agentId": cos_id,
            "templateRoutineId": "chief-of-staff-look-around",
            "name": "Workspace Pulse & Blocker Scout",
            "prompt": "Old prompt with :::suggestion legacy syntax",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "triggerType": "schedule",
            "routineMode": "look_around",
            "author": "template",
            "workspaceId": ws_id,
            "enabled": true
        }));
        rlist.push(json!({
            "id": orphan_routine_id,
            "agentId": missing_agent_id,
            "name": "Ghost Routine",
            "prompt": "Do nothing",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": false
        }));
    }

    // 5) Orphaned agent directory & _workspace_learning cache dir
    let orphan_dir_id = Uuid::new_v4().to_string();
    fs::create_dir_all(mind_root.join(&orphan_dir_id)).unwrap();
    fs::write(mind_root.join(&orphan_dir_id).join("SOUL.md"), "ghost").unwrap();
    fs::create_dir_all(mind_root.join(WORKSPACE_LEARNING_DIR)).unwrap();
    fs::write(
        mind_root.join(WORKSPACE_LEARNING_DIR).join("learned.json"),
        "{}",
    )
    .unwrap();

    // === Phase 1: Dry-Run Inspect ===
    let dry_report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("dry_run succeeds");

    assert!(dry_report.dry_run);
    assert!(dry_report.backup_path.is_none());
    assert_eq!(dry_report.odd_entries_purged, 200);
    assert!(dry_report.orphans_found >= 3);
    assert_eq!(dry_report.orphans_cleaned, 0);
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "knowledge_pack_root_mismatch" && f.agent_id.as_deref() == Some(&po_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "charter_autonomy_contradiction"
            && f.auto_fixable
            && f.agent_id.as_deref() == Some(&po_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "legacy_odd_learning_bloat" && f.agent_id.as_deref() == Some(&po_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "stale_skill_description" && f.agent_id.as_deref() == Some(&po_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "stale_routine_contract" && f.agent_id.as_deref() == Some(&po_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "orphaned_agent_dir" && f.agent_id.as_deref() == Some(&orphan_dir_id)));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "stale_workspace_learning_cache"));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "orphaned_routine"));

    // Verify zero mutations occurred during dry_run
    assert!(!app_data_dir.join("backups").exists());
    assert!(!agent_dir.join("pending-writes.json").exists());
    assert!(skills_dir.join("product-roadmap-steward.md").is_file());
    assert!(mind_root.join(&orphan_dir_id).is_dir());
    assert!(mind_root.join(WORKSPACE_LEARNING_DIR).is_dir());
    let after_dry_learned: LearnedStoreFile =
        serde_json::from_str(&fs::read_to_string(agent_dir.join("learned.json")).unwrap())
            .unwrap();
    assert_eq!(after_dry_learned.entries.len(), 201);

    // === Phase 2: Non-Dry-Run Reconcile + Orphan Cleanup ===
    let apply_report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("non-dry-run reconcile succeeds");

    assert!(!apply_report.dry_run);
    let backup_str = apply_report
        .backup_path
        .as_deref()
        .expect("pre-reconcile backup created");
    let backup_dir = PathBuf::from(backup_str);
    assert!(backup_dir.is_dir());
    assert!(backup_dir.join("kite.sqlite").is_file());
    assert!(backup_dir.join("agents").join(&po_id).join("learned.json").is_file());

    // 1) All 200 ODD entries purged, prompt entry & dismissed keys preserved
    assert_eq!(apply_report.odd_entries_purged, 200);
    let after_purge_learned: LearnedStoreFile =
        serde_json::from_str(&fs::read_to_string(agent_dir.join("learned.json")).unwrap())
            .unwrap();
    assert_eq!(after_purge_learned.entries.len(), 1);
    assert_eq!(after_purge_learned.entries[0].id, "prompt-keep-1");
    assert_eq!(
        after_purge_learned.dismissed_keys,
        vec!["keep-dismissed".to_string()]
    );

    // 2) Untouched legacy bundled skill upgraded + flat removed + origin="template" + skill_ledger entry
    assert!(!skills_dir.join("product-roadmap-steward.md").exists());
    assert!(skills_dir.join("product-roadmap-steward").join("SKILL.md").is_file());
    assert!(skills_dir.join("proactive-workspace-pulse").join("SKILL.md").is_file());
    let upgraded_meta = read_skills_meta(&agent_dir);
    let steward_meta = upgraded_meta.get("product-roadmap-steward").unwrap();
    assert_eq!(steward_meta.origin, "template");
    assert_eq!(steward_meta.template_version, Some(3));
    assert!(steward_meta.baseline_sha256.is_some());
    let ledger =
        kite_ctx::list_skill_ledger(&skills_dir, Some("product-roadmap-steward"), 5).unwrap();
    assert!(!ledger.is_empty());
    assert_eq!(ledger[0].op, "upgrade");

    // 3) Locked/customized skill was NOT overwritten on disk
    let custom_spec_writer =
        fs::read_to_string(skills_dir.join("odd-spec-writer").join("SKILL.md")).unwrap();
    assert!(custom_spec_writer.contains("Keep my rules."));

    // 4) Brief had only trailing ## Autonomy -> auto-cleaned to tpl.brief
    {
        let alist = agents().lock().unwrap();
        let po = alist.iter().find(|a| a.id == po_id).unwrap();
        assert_eq!(po.brief, po_tpl.brief);
    }

    // 5) Safe additive policies ("memory", "routine") added without weakening existing policies
    let post_cfg = load_agent_autonomy_config(&po_id);
    assert_eq!(post_cfg.tool_policies.get("memory").map(String::as_str), Some("allow"));
    assert_eq!(post_cfg.tool_policies.get("routine").map(String::as_str), Some("allow"));
    assert_eq!(post_cfg.tool_policies.get("ctx").map(String::as_str), Some("allow"));

    // 6) Customized SOUL.md, locked skill, routine prompt diff, and Doctor config fixes staged
    let pending = list_pending_writes_at(&mind_root, &po_id, Some("pending")).unwrap();
    let cos_pending = list_pending_writes_at(&mind_root, &cos_id, Some("pending")).unwrap();
    assert!(pending.iter().any(|p| p.target_kind == "soul" && p.origin == "template_upgrade"));
    assert!(pending.iter().any(|p| p.target_kind == "skill" && p.target_id == "odd-spec-writer" && p.origin == "template_upgrade"));
    assert!(cos_pending.iter().any(|p| p.target_kind == "routine" && p.target_id == cos_routine_id && p.origin == "template_upgrade"));
    assert!(pending.iter().any(|p| p.target_kind == "config" && p.target_id == "knowledgePacks" && p.origin == "agent_doctor"));
    assert_eq!(post_cfg.tool_policies.get("filesystem_write").map(String::as_str), Some("allow"));
    assert_eq!(post_cfg.tool_policies.get("shell").map(String::as_str), Some("deny"));
    // SOUL.md preserved untouched on disk while staged
    assert_eq!(fs::read_to_string(agent_dir.join("SOUL.md")).unwrap(), custom_soul);

    // 7) AGENTS.md recompiled to progressive skill disclosure & provenance updated
    let compiled_agents = fs::read_to_string(agent_dir.join("AGENTS.md")).unwrap();
    assert!(compiled_agents.contains("## Available Skills (Progressive Disclosure)"));
    assert!(compiled_agents.contains("kite_skill"));
    let updated_prov = get_agent_provenance(&po_id);
    assert_eq!(updated_prov.template_id.as_deref(), Some("product-owner"));
    assert_eq!(updated_prov.template_version, Some(8));
    assert_eq!(updated_prov.reconciled_contract_version, Some(AGENT_CONTRACT_VERSION));

    // 8) Overlapping PO routine disabled (not deleted), active Chief of Staff routine backfilled
    {
        let rlist = routines().lock().unwrap();
        let po_r = rlist.iter().find(|r| r["id"] == po_routine_id).unwrap();
        assert_eq!(po_r["enabled"], json!(false));
        let cos_r = rlist.iter().find(|r| r["id"] == cos_routine_id).unwrap();
        assert_eq!(cos_r["missedRunPolicy"], json!("skip"));
        assert!(!rlist.iter().any(|r| r["id"] == orphan_routine_id));
    }

    // 9) Orphans cleaned & app_state updated
    assert!(apply_report.orphans_cleaned >= 3);
    assert!(!mind_root.join(&orphan_dir_id).exists());
    assert!(!mind_root.join(WORKSPACE_LEARNING_DIR).exists());
    assert_eq!(
        app_state_get(APP_STATE_RECONCILED_CONTRACT_KEY).as_deref(),
        Some(AGENT_CONTRACT_VERSION.to_string().as_str())
    );
    assert_eq!(
        app_state_get(APP_STATE_RECONCILED_APP_VERSION_KEY).as_deref(),
        Some(env!("CARGO_PKG_VERSION"))
    );

    // === Phase 3: Idempotent Immediate Re-Run ===
    let pending_count_before_rerun = pending.len();
    let rerun_report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("idempotent rerun succeeds");

    assert_eq!(rerun_report.odd_entries_purged, 0);
    assert_eq!(rerun_report.auto_applied_count, 0);
    assert_eq!(rerun_report.orphans_found, 0);
    assert_eq!(rerun_report.orphans_cleaned, 0);
    assert!(rerun_report.backup_path.is_none());
    let pending_after_rerun =
        list_pending_writes_at(&mind_root, &po_id, Some("pending")).unwrap();
    assert_eq!(pending_after_rerun.len(), pending_count_before_rerun);

    // === Phase 4: Approving Doctor Config Fixes Clears Doctor Findings ===
    for item in &pending_after_rerun {
        if item.target_kind == "config" {
            approve_pending_write_at(&mind_root, &po_id, &item.id).unwrap();
        }
    }
    let post_approve = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(po_id.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!post_approve
        .doctor_findings
        .iter()
        .any(|f| f.code == "knowledge_pack_root_mismatch" || f.code == "charter_autonomy_contradiction"));
    let final_cfg = load_agent_autonomy_config(&po_id);
    assert_eq!(final_cfg.tool_policies.get("shell").map(String::as_str), Some("deny"));
    assert_eq!(
        final_cfg.tool_policies.get("filesystem_write").map(String::as_str),
        Some("allow")
    );
    assert_eq!(
        normalize_comparable_path(&final_cfg.knowledge_packs[0].root_path),
        normalize_comparable_path(&ws_right.to_string_lossy())
    );

    cleanup_test_state(
        &[po_id, cos_id],
        &[po_routine_id, cos_routine_id, orphan_routine_id],
        Some(&ws_id),
        &[&base],
    );
}

#[test]
fn reconcile_auto_upgrades_unmodified_soul_and_stages_customized_brief() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let base = std::env::temp_dir().join(format!("kite-reconcile-3way-{}", Uuid::new_v4()));
    let app_data_dir = base.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let aid = Uuid::new_v4().to_string();
    let ship_tpl = find_agent_template("ship-guard").unwrap();
    let custom_brief = "## Custom Ship Brief\nKeep my custom verification checklist.\n";
    let old_soul = "# Soul & Operating Posture\n\nOld ship guard v1 soul.\n";
    let old_soul_sha = sha256_hex(old_soul.as_bytes());

    agents().lock().unwrap().push(AgentProfile {
        id: aid.clone(),
        name: "Custom Ship Guard".to_string(),
        engine: "antigravity".to_string(),
        purpose: custom_brief.to_string(),
        brief: custom_brief.to_string(),
        avatar: None,
        created_at_unix_ms: 1_700_000_000_000,
        pinned: false,
        order: 11,
        memory_budget: Some(2800),
        reflection_mode: Some("auto".to_string()),
        allow_agent_scheduling: Some(true),
        allow_agent_messaging: Some(true),
        default_mode: Some("fullAccess".to_string()),
        default_plan: None,
        default_model: None,
        default_provider_options: vec![],
        place_display_names: vec![],
        disabled_plugin_ids: vec![],
        proactive_posture: Some("proactive".to_string()),
        default_node_id: None,
    });
    set_agent_provenance(
        &aid,
        &AgentProvenance {
            template_id: Some("ship-guard".to_string()),
            template_version: Some(1),
            reconciled_contract_version: Some(1),
        },
    )
    .unwrap();

    fs::create_dir_all(mind_root.join(&aid)).unwrap();
    fs::write(soul_path(&mind_root, &aid), old_soul).unwrap();
    set_mind_baseline_hash_at(&mind_root, &aid, "SOUL.md", &old_soul_sha).unwrap();

    let report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .unwrap();

    assert!(report
        .actions
        .iter()
        .any(|a| a.lane == "auto_applied" && a.target_kind == "soul"));
    assert!(report
        .actions
        .iter()
        .any(|a| a.lane == "staged" && a.target_kind == "brief"));

    let upgraded_soul = fs::read_to_string(soul_path(&mind_root, &aid)).unwrap();
    assert_eq!(
        upgraded_soul,
        format!("# Soul & Operating Posture\n\n{}\n", ship_tpl.soul_template.trim())
    );

    {
        let alist = agents().lock().unwrap();
        let ag = alist.iter().find(|a| a.id == aid).unwrap();
        assert_eq!(ag.brief, custom_brief);
    }

    let pending = list_pending_writes_at(&mind_root, &aid, Some("pending")).unwrap();
    assert_eq!(pending.len(), 1);
    assert_eq!(pending[0].target_kind, "brief");
    assert_eq!(pending[0].origin, "template_upgrade");

    cleanup_test_state(&[aid], &[], None, &[&base]);
}

#[test]
fn ipc_commands_parse_optional_wrapped_and_flat_requests_and_startup_hook_is_idempotent() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let dry_none = inspect_agent_reconciliation_sync(None).expect("inspect None works");
    assert_eq!(dry_none["dryRun"], json!(true));
    assert_eq!(dry_none["contractVersion"], json!(AGENT_CONTRACT_VERSION));
    assert!(dry_none["backupPath"].is_null());

    let dry_wrapped = inspect_agent_reconciliation_sync(Some(json!({
        "request": {
            "agentId": crate::agents::ARGOS_PRIMARY_AGENT_ID,
            "cleanupOrphans": false
        }
    })))
    .expect("inspect wrapped works");
    assert_eq!(dry_wrapped["dryRun"], json!(true));
    assert_eq!(dry_wrapped["agentsChecked"], json!(1));

    let run_dry = run_agent_reconciliation_sync(Some(json!({
        "dryRun": true,
        "agentId": crate::agents::ARGOS_PRIMARY_AGENT_ID
    })))
    .expect("run with dryRun=true works");
    assert_eq!(run_dry["dryRun"], json!(true));
    assert_eq!(run_dry["agentsChecked"], json!(1));

    reconcile_on_startup_if_needed();
    assert_eq!(
        app_state_get(APP_STATE_RECONCILED_CONTRACT_KEY).as_deref(),
        Some(AGENT_CONTRACT_VERSION.to_string().as_str())
    );
    assert_eq!(
        app_state_get(APP_STATE_RECONCILED_APP_VERSION_KEY).as_deref(),
        Some(env!("CARGO_PKG_VERSION"))
    );
    // Second call hits fast-path and stays clean
    reconcile_on_startup_if_needed();
}

#[test]
#[ignore = "Opt-in simulation against an isolated temporary snapshot copy of AppData"]
fn simulate_reconcile_on_isolated_snapshot_dir() {
    let Some(sim_env) = std::env::var_os("KITE_SIM_SNAPSHOT_APPDATA") else {
        return;
    };
    let appdata_env = std::env::var_os("APPDATA")
        .expect("APPDATA must point to an isolated temp directory");
    let appdata_path = PathBuf::from(&appdata_env);
    assert_eq!(appdata_path, PathBuf::from(&sim_env));

    let app_data_dir = crate::persist::roaming_app_dir();
    let temp_root = std::env::temp_dir();
    let norm_dir = normalize_comparable_path(&app_data_dir.to_string_lossy());
    let norm_temp = normalize_comparable_path(&temp_root.to_string_lossy());
    assert!(
        norm_dir.starts_with(&norm_temp),
        "Refusing simulation outside temp dir: {norm_dir}"
    );

    let mind_root = crate::agent_mind::agents_root();
    crate::persist::initial_state();

    let agents_before: Vec<(String, String, u64)> = {
        let list = agents().lock().unwrap();
        list.iter()
            .map(|a| {
                let sz = fs::metadata(mind_root.join(&a.id).join("AGENTS.md"))
                    .map(|m| m.len())
                    .unwrap_or(0);
                (a.id.clone(), a.name.clone(), sz)
            })
            .collect()
    };

    let dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("dry-run reconciliation succeeds on isolated snapshot");
    assert_eq!(dry.agents_checked, agents_before.len());
    assert!(dry.backup_path.is_none());

    let applied = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("apply reconciliation succeeds on isolated snapshot");
    assert!(applied.backup_path.is_some());

    let agents_after: Vec<(String, String, u64)> = agents_before
        .iter()
        .map(|(id, name, before_sz)| {
            let after_sz = fs::metadata(mind_root.join(id).join("AGENTS.md"))
                .map(|m| m.len())
                .unwrap_or(0);
            (name.clone(), format!("{before_sz}B"), after_sz)
        })
        .collect();

    let second = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("second apply is idempotent");
    assert_eq!(second.odd_entries_purged, 0);

    println!(
        "SIM_DRY_REPORT={}",
        serde_json::to_string(&dry).unwrap_or_default()
    );
    println!(
        "SIM_APPLIED_REPORT={}",
        serde_json::to_string(&applied).unwrap_or_default()
    );
    println!("SIM_AGENTS_MD_SIZES={agents_after:?}");
}

#[test]
fn reconcile_auto_heals_template_packs_and_routines_while_staging_custom() {
    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-ws-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    let ws_old_dir = temp_root.join("old-repo");
    let ws_new_dir = temp_root.join("new-repo");
    fs::create_dir_all(&mind_root).unwrap();
    fs::create_dir_all(&ws_old_dir).unwrap();
    fs::create_dir_all(&ws_new_dir).unwrap();
    fs::write(ws_old_dir.join("README.md"), "# Old").unwrap();
    fs::write(ws_new_dir.join("README.md"), "# New").unwrap();

    let ws_old_id = format!("ws-rec-old-{suffix}");
    let ws_new_id = format!("ws-rec-new-{suffix}");
    {
        let mut wss = workspaces().lock().unwrap();
        wss.push(Workspace {
            id: ws_old_id.clone(),
            display_name: format!("Rec Old {suffix}"),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        });
        wss.push(Workspace {
            id: ws_new_id.clone(),
            display_name: format!("Rec New {suffix}"),
            created_at_unix_ms: 2,
            last_opened_at_unix_ms: 2,
            pinned: false,
            available: true,
        });
        let mut ps = paths().lock().unwrap();
        ps.insert(ws_old_id.clone(), plain_display_path(&ws_old_dir));
        ps.insert(ws_new_id.clone(), plain_display_path(&ws_new_dir));
    }

    let aid = Uuid::new_v4().to_string();
    let tpl = find_agent_template("evolution-architect").unwrap();
    let new_ws_display = plain_display_path(&ws_new_dir);
    let old_ws_display = plain_display_path(&ws_old_dir);
    agents().lock().unwrap().push(AgentProfile {
        id: aid.clone(),
        name: tpl.name.to_string(),
        engine: "claude-code".to_string(),
        purpose: tpl.summary.to_string(),
        brief: tpl.brief.to_string(),
        avatar: None,
        created_at_unix_ms: 1,
        pinned: false,
        order: 1,
        memory_budget: None,
        reflection_mode: None,
        allow_agent_scheduling: Some(true),
        allow_agent_messaging: None,
        default_mode: Some("supervised".to_string()),
        default_plan: None,
        default_model: None,
        default_provider_options: Vec::new(),
        place_display_names: vec![new_ws_display.clone()],
        disabled_plugin_ids: Vec::new(),
        proactive_posture: Some("proactive".to_string()),
        default_node_id: None,
    });
    set_agent_provenance(
        &aid,
        &AgentProvenance {
            template_id: Some(tpl.id.to_string()),
            template_version: Some(tpl.version),
            reconciled_contract_version: Some(2),
        },
    )
    .unwrap();

    let cfg = AgentAutonomyConfig {
        knowledge_packs: vec![
            KnowledgePackConfig {
                id: "kp-evolution-architect-workspace".to_string(),
                name: "Workspace Overview".to_string(),
                root_path: old_ws_display.clone(),
                globs: vec!["*.md".to_string()],
                enabled: true,
            },
            KnowledgePackConfig {
                id: "kp-custom-notes".to_string(),
                name: "Custom Notes".to_string(),
                root_path: old_ws_display.clone(),
                globs: vec!["*.md".to_string()],
                enabled: true,
            },
        ],
        ..AgentAutonomyConfig::default()
    };
    save_agent_autonomy_config(&aid, &cfg).unwrap();

    let tpl_routine_id = format!("rt-tpl-{suffix}");
    let custom_routine_id = format!("rt-cust-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": tpl_routine_id,
            "agentId": aid,
            "workspaceId": ws_old_id,
            "name": "Template Routine",
            "prompt": "Scout workspace",
            "cadence": { "kind": "interval", "seconds": 900 },
            "missedRunPolicy": "skip",
            "author": "template",
            "templateRoutineId": "evolution-architect-charter-scout",
            "enabled": true
        }));
        rlist.push(json!({
            "id": custom_routine_id,
            "agentId": aid,
            "workspaceId": ws_old_id,
            "name": "Custom Routine",
            "prompt": "Check custom",
            "cadence": { "kind": "interval", "seconds": 900 },
            "missedRunPolicy": "skip",
            "author": "user",
            "enabled": true
        }));
    }

    let report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .expect("targeted v3 reconcile succeeds");
    assert!(report.auto_applied_count >= 2);
    assert!(report
        .doctor_findings
        .iter()
        .any(|f| f.code == "knowledge_pack_root_mismatch"));
    assert!(report
        .doctor_findings
        .iter()
        .any(|f| f.code == "routine_workspace_mismatch"));

    let post_cfg = load_agent_autonomy_config(&aid);
    assert_eq!(
        normalize_comparable_path(&post_cfg.knowledge_packs[0].root_path),
        normalize_comparable_path(&new_ws_display)
    );
    assert_eq!(
        normalize_comparable_path(&post_cfg.knowledge_packs[1].root_path),
        normalize_comparable_path(&old_ws_display)
    );

    let tpl_ws = routines()
        .lock()
        .unwrap()
        .iter()
        .find(|r| r["id"] == tpl_routine_id)
        .and_then(|r| r["workspaceId"].as_str().map(ToString::to_string));
    assert_eq!(tpl_ws, Some(ws_new_id.clone()));

    let custom_ws_before = routines()
        .lock()
        .unwrap()
        .iter()
        .find(|r| r["id"] == custom_routine_id)
        .and_then(|r| r["workspaceId"].as_str().map(ToString::to_string));
    assert_eq!(custom_ws_before, Some(ws_old_id.clone()));

    let pending = list_pending_writes_at(&mind_root, &aid, Some("pending")).unwrap();
    let custom_rt_pw = pending
        .iter()
        .find(|p| {
            p.target_kind == "routine"
                && p.target_id == custom_routine_id
                && p.origin == "agent_doctor"
        })
        .expect("custom routine mismatch should stage pending write");
    assert!(pending.iter().any(|p| {
        p.target_kind == "config"
            && p.target_id == "knowledgePacks"
            && p.origin == "agent_doctor"
    }));

    crate::agent_mind::pending_writes::approve_pending_write_at(
        &mind_root,
        &aid,
        &custom_rt_pw.id,
    )
    .unwrap();
    let custom_ws_after = routines()
        .lock()
        .unwrap()
        .iter()
        .find(|r| r["id"] == custom_routine_id)
        .and_then(|r| r["workspaceId"].as_str().map(ToString::to_string));
    assert_eq!(custom_ws_after, Some(ws_new_id.clone()));

    // Second run is idempotent for already auto-healed template pack and routine.
    let rerun = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert_eq!(rerun.auto_applied_count, 0);

    routines()
        .lock()
        .unwrap()
        .retain(|r| r["id"] != tpl_routine_id && r["id"] != custom_routine_id);
    agents().lock().unwrap().retain(|a| a.id != aid);
    workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_old_id && w.id != ws_new_id);
    let mut ps = paths().lock().unwrap();
    ps.remove(&ws_old_id);
    ps.remove(&ws_new_id);
    drop(ps);
    let _ = fs::remove_dir_all(&temp_root);
    let _ = fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
}

#[test]
fn agent_contract_v5_and_tool_prune_doctor_rules_dry_run_and_apply() {
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let temp_root = std::env::temp_dir().join(format!("kite-doctor-s9-{}", Uuid::new_v4()));
    let ws_root = temp_root.join("repo");
    fs::create_dir_all(ws_root.join(".codex")).unwrap();
    fs::create_dir_all(ws_root.join(".claude")).unwrap();

    // Initialize git repo and track `.codex/config.toml` with a `# kite-tool-prune:` tag.
    let init = crate::hidden_exec::hidden_command("git")
        .args(["init"])
        .current_dir(&ws_root)
        .output()
        .expect("git init");
    assert!(init.status.success());
    let codex_cfg = ws_root.join(".codex").join("config.toml");
    fs::write(
        &codex_cfg,
        "[features] # kite-tool-prune:section\ncollaboration = false # kite-tool-prune:collaboration\n",
    )
    .unwrap();
    let add = crate::hidden_exec::hidden_command("git")
        .args(["add", ".codex/config.toml"])
        .current_dir(&ws_root)
        .output()
        .expect("git add");
    assert!(add.status.success());

    // Write `.claude/settings.local.json` with protected `read_file` present, but `orphaned_mcp_tool` absent.
    let claude_cfg = ws_root.join(".claude").join("settings.local.json");
    fs::write(
        &claude_cfg,
        r#"{"permissions":{"deny":["read_file","UserCustomRule"]}}"#,
    )
    .unwrap();

    let store = kite_ctx::ContextStore::open(temp_root.join("ctx.db")).unwrap();
    let prune_store = kite_ctx::tool_prune::ToolPruneStore::new(store.clone());
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&ws_root);
    let now_secs = kite_ctx::now_unix_secs();

    prune_store
        .mark_applied(
            &repo_key,
            "claude",
            "default",
            ".claude/settings.local.json",
            "read_file",
            now_secs,
        )
        .unwrap();
    prune_store
        .mark_applied(
            &repo_key,
            "claude",
            "default",
            ".claude/settings.local.json",
            "orphaned_mcp_tool",
            now_secs,
        )
        .unwrap();

    let make_report = |dry_run: bool| ReconcileReport {
        contract_version: AGENT_CONTRACT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        dry_run,
        backup_path: None,
        agents_checked: 0,
        auto_applied_count: 0,
        staged_count: 0,
        odd_entries_purged: 0,
        orphans_found: 0,
        orphans_cleaned: 0,
        actions: Vec::new(),
        doctor_findings: Vec::new(),
    };

    // 1. Dry-run detects all 3 findings without mutating SQLite or disk.
    let mut dry_report = make_report(true);
    let dry_opts = ReconcileOptions {
        dry_run: true,
        fix_doctor_issues: true,
        ..ReconcileOptions::default()
    };
    reconcile_tool_prune_doctor(
        std::slice::from_ref(&ws_root),
        &store,
        &dry_opts,
        &mut dry_report,
    )
    .unwrap();
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "tool_prune_tracked_codex_config" && !f.auto_fixable));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "tool_prune_protected_override" && f.auto_fixable));
    assert!(dry_report
        .doctor_findings
        .iter()
        .any(|f| f.code == "tool_prune_orphaned_host_entry" && f.auto_fixable));
    assert_eq!(dry_report.auto_applied_count, 0);
    assert_eq!(
        prune_store
            .list_applied(&repo_key, "claude", "default")
            .unwrap()
            .len(),
        2
    );

    // 2. Apply mode restores protected `read_file` from host config + SQLite, and marks orphan `kept`.
    let mut apply_report = make_report(false);
    let apply_opts = ReconcileOptions {
        dry_run: false,
        fix_doctor_issues: true,
        ..ReconcileOptions::default()
    };
    reconcile_tool_prune_doctor(
        std::slice::from_ref(&ws_root),
        &store,
        &apply_opts,
        &mut apply_report,
    )
    .unwrap();
    assert_eq!(apply_report.auto_applied_count, 2);
    assert!(prune_store
        .list_applied(&repo_key, "claude", "default")
        .unwrap()
        .is_empty());
    let kept = prune_store
        .list_kept(&repo_key, "claude", "default")
        .unwrap();
    assert!(kept.iter().any(|r| r.item_name == "read_file"));
    assert!(kept.iter().any(|r| r.item_name == "orphaned_mcp_tool"));

    let claude_after = fs::read_to_string(&claude_cfg).unwrap();
    assert!(!claude_after.contains("read_file"));
    assert!(claude_after.contains("UserCustomRule"));

    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn autonomy_mode_contradiction_doctor_flags_fx_clamp_and_readonly_commit_routine() {
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-doctor-autonomy-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let fx_aid = Uuid::new_v4().to_string();
    let mismatch_aid = Uuid::new_v4().to_string();
    let mismatch_rid = format!("rt-ro-commit-{suffix}");

    {
        let mut list = agents().lock().unwrap();
        list.push(AgentProfile {
            id: fx_aid.clone(),
            name: "FX FullAccess Agent".to_string(),
            engine: "fx".to_string(),
            purpose: "Test".to_string(),
            brief: "Test".to_string(),
            avatar: None,
            created_at_unix_ms: 1,
            pinned: false,
            order: 98,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: None,
            default_node_id: None,
        });
        list.push(AgentProfile {
            id: mismatch_aid.clone(),
            name: "Routine Contradiction Agent".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Test".to_string(),
            brief: "Test".to_string(),
            avatar: None,
            created_at_unix_ms: 2,
            pinned: false,
            order: 99,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: None,
            default_node_id: None,
        });
    }
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": mismatch_rid,
            "agentId": mismatch_aid,
            "name": "Stuck ReadOnly Commit Routine",
            "prompt": "Commit safe docs",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "routineMode": "safe_background",
            "permissionMode": "readOnly",
            "commitPolicy": "local_only_guarded",
            "enabled": true
        }));
    }

    let fx_report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(fx_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: false,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(
        fx_report
            .doctor_findings
            .iter()
            .any(|f| f.code == "autonomy_mode_contradiction"
                && f.agent_id.as_deref() == Some(fx_aid.as_str())
                && f.message.contains("fx")),
        "expected fx clamp contradiction finding, got: {:?}",
        fx_report.doctor_findings
    );

    let rt_report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(mismatch_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: false,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(
        rt_report
            .doctor_findings
            .iter()
            .any(|f| f.code == "autonomy_mode_contradiction"
                && f.agent_id.as_deref() == Some(mismatch_aid.as_str())
                && f.message.contains("local_only_guarded")),
        "expected routine readOnly/commitPolicy contradiction finding, got: {:?}",
        rt_report.doctor_findings
    );

    routines()
        .lock()
        .unwrap()
        .retain(|r| r["id"] != mismatch_rid);
    agents()
        .lock()
        .unwrap()
        .retain(|a| a.id != fx_aid && a.id != mismatch_aid);
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn charter_autonomy_contradiction_doctor_flags_and_auto_fixes_preserving_custom_soul_and_memory() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-doctor-charter-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let disc_aid = Uuid::new_v4().to_string();
    let ro_aid = Uuid::new_v4().to_string();
    let legacy_purpose = "## Job\nCoordinate specs.\n\n## Never-List\n- Never execute shell commands or mutate repository files without explicit builder approval.\n\n## Autonomy\n- maxTurnsPerRun: 20 | shell: ask | filesystem_write: ask\n";
    let legacy_brief = "## Job\nCustom Discovery brief.\n\n## Never-List\n- Keep discovery sweeps read-only (`shell: deny`) and request approval (`filesystem_write: ask`) before editing roadmap or spec files.\n- Never run `git push` without explicit builder approval.\n";
    let custom_soul = "# Soul & Operating Posture\n\n## Identity & Demeanor\nCustom Discovery persona with Spanish preference.\n\n## Boundaries & Safety\n- Never execute shell commands or mutate repository files without explicit builder approval.\n- Never run `git push` without explicit builder approval.\n\n## Autonomy\n- maxTurnsPerRun: 20 | shell: ask | filesystem_write: ask\n\n## Reporting Style\nConcise tables.\n";
    let memory_content = "# Memory\n- Builder prefers incremental ODD slices.\n";

    {
        let mut list = agents().lock().unwrap();
        list.push(AgentProfile {
            id: disc_aid.clone(),
            name: "Custom Discovery Architect".to_string(),
            engine: "antigravity".to_string(),
            purpose: legacy_purpose.to_string(),
            brief: legacy_brief.to_string(),
            avatar: None,
            created_at_unix_ms: 10,
            pinned: false,
            order: 90,
            memory_budget: Some(3200),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".to_string()),
            default_node_id: None,
        });
        list.push(AgentProfile {
            id: ro_aid.clone(),
            name: "ReadOnly Agent".to_string(),
            engine: "antigravity".to_string(),
            purpose: legacy_purpose.to_string(),
            brief: legacy_brief.to_string(),
            avatar: None,
            created_at_unix_ms: 11,
            pinned: false,
            order: 91,
            memory_budget: Some(2000),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("readOnly".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: None,
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &disc_aid,
        &AgentProvenance {
            template_id: Some("discovery-architect".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(5),
        },
    )
    .unwrap();

    let mut disc_policies = BTreeMap::new();
    disc_policies.insert("ctx".to_string(), "allow".to_string());
    disc_policies.insert("memory".to_string(), "allow".to_string());
    disc_policies.insert("routine".to_string(), "allow".to_string());
    disc_policies.insert("filesystem_write".to_string(), "ask".to_string());
    disc_policies.insert("shell".to_string(), "ask".to_string());
    save_agent_autonomy_config(
        &disc_aid,
        &AgentAutonomyConfig {
            tool_policies: disc_policies,
            ..AgentAutonomyConfig::default()
        },
    )
    .unwrap();

    let disc_dir = mind_root.join(&disc_aid);
    fs::create_dir_all(&disc_dir).unwrap();
    fs::write(soul_path(&mind_root, &disc_aid), custom_soul).unwrap();
    fs::write(disc_dir.join("MEMORY.md"), memory_content).unwrap();

    // 1. Dry-run detects charter_autonomy_contradiction (auto_fixable=true) without mutating disk.
    let dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(disc_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(
        dry.doctor_findings
            .iter()
            .any(|f| f.code == "charter_autonomy_contradiction"
                && f.auto_fixable
                && f.agent_id.as_deref() == Some(disc_aid.as_str())),
        "expected charter_autonomy_contradiction in dry run, got: {:?}",
        dry.doctor_findings
    );
    assert_eq!(fs::read_to_string(soul_path(&mind_root, &disc_aid)).unwrap(), custom_soul);

    // Non-fullAccess agent must NOT trigger charter_autonomy_contradiction.
    let ro_dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(ro_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!ro_dry
        .doctor_findings
        .iter()
        .any(|f| f.code == "charter_autonomy_contradiction"));

    // 2. Apply with fix_doctor_issues=true fixes policies, purpose/brief, and SOUL.md while preserving custom SOUL & MEMORY.md.
    let applied = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(disc_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .unwrap();
    assert!(applied.auto_applied_count >= 3);

    let fixed_cfg = load_agent_autonomy_config(&disc_aid);
    assert_eq!(fixed_cfg.tool_policies.get("shell").map(String::as_str), Some("allow"));
    assert_eq!(
        fixed_cfg.tool_policies.get("filesystem_write").map(String::as_str),
        Some("allow")
    );

    let fixed_soul = fs::read_to_string(soul_path(&mind_root, &disc_aid)).unwrap();
    assert!(fixed_soul.contains("Custom Discovery persona with Spanish preference."));
    assert!(fixed_soul.contains("Concise tables."));
    assert!(fixed_soul.contains("Never run `git push` without explicit builder approval."));
    assert!(fixed_soul.contains(crate::agent_templates::D1_D2_AUTONOMY_RULE));
    assert!(!fixed_soul.contains("## Autonomy"));
    assert!(!fixed_soul.contains("mutate repository files without explicit builder approval"));
    assert_eq!(
        fs::read_to_string(disc_dir.join("MEMORY.md")).unwrap(),
        memory_content
    );

    {
        let alist = agents().lock().unwrap();
        let ag = alist.iter().find(|a| a.id == disc_aid).unwrap();
        assert!(!ag.purpose.contains("## Autonomy"));
        assert!(!ag.purpose.contains("mutate repository files without explicit builder approval"));
        assert!(ag.purpose.contains(crate::agent_templates::D1_D2_AUTONOMY_RULE));
        assert!(!ag.brief.contains("filesystem_write: ask"));
        assert!(ag.brief.contains("Custom Discovery brief."));
        assert!(ag.brief.contains("Never run `git push` without explicit builder approval."));
    }

    // 3. Immediate rerun is idempotent and reports zero charter_autonomy_contradiction findings.
    let rerun = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(disc_aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert_eq!(rerun.auto_applied_count, 0);
    assert!(!rerun
        .doctor_findings
        .iter()
        .any(|f| f.code == "charter_autonomy_contradiction"));

    cleanup_test_state(&[disc_aid, ro_aid], &[], None, &[&temp_root]);
}

#[test]
fn brief_policy_contradiction_flags_explicit_readonly_charter_with_allow_policies() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let temp_root = std::env::temp_dir().join(format!("kite-doctor-ro-brief-{}", Uuid::new_v4()));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let aid = Uuid::new_v4().to_string();
    let ro_brief = "## Job\nRead-only pulse.\n\n## Never-List\n- Never mutate repository files.\n- shell: deny\n";
    agents().lock().unwrap().push(AgentProfile {
        id: aid.clone(),
        name: "ReadOnly Pulse".to_string(),
        engine: "antigravity".to_string(),
        purpose: ro_brief.to_string(),
        brief: ro_brief.to_string(),
        avatar: None,
        created_at_unix_ms: 12,
        pinned: false,
        order: 92,
        memory_budget: None,
        reflection_mode: None,
        allow_agent_scheduling: None,
        allow_agent_messaging: None,
        default_mode: Some("fullAccess".to_string()),
        default_plan: None,
        default_model: None,
        default_provider_options: vec![],
        place_display_names: vec![],
        disabled_plugin_ids: vec![],
        proactive_posture: None,
        default_node_id: None,
    });
    let mut policies = BTreeMap::new();
    policies.insert("shell".to_string(), "allow".to_string());
    policies.insert("filesystem_write".to_string(), "allow".to_string());
    save_agent_autonomy_config(
        &aid,
        &AgentAutonomyConfig {
            tool_policies: policies,
            ..AgentAutonomyConfig::default()
        },
    )
    .unwrap();

    let report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: false,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(report
        .doctor_findings
        .iter()
        .any(|f| f.code == "brief_policy_contradiction"
            && f.agent_id.as_deref() == Some(aid.as_str())));

    cleanup_test_state(&[aid], &[], None, &[&temp_root]);
}

#[test]
fn reconcile_auto_provisions_argos_without_overwriting_existing_soul_or_memory() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-argos-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = {
        let mut list = agents().lock().unwrap();
        let prev = list.clone();
        list.retain(|a| !crate::agents::is_argos_primary_agent_id(&a.id));
        prev
    };

    let report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .expect("reconcile with Argos ensure succeeds");
    assert!(report.agents_checked >= 1);
    assert!(agents()
        .lock()
        .unwrap()
        .iter()
        .any(|a| a.id == crate::agents::ARGOS_PRIMARY_AGENT_ID && a.pinned));

    let argos_dir = mind_root.join(crate::agents::ARGOS_PRIMARY_AGENT_ID);
    assert!(argos_dir.join("SOUL.md").is_file());
    assert!(argos_dir.join("MEMORY.md").is_file());
    assert!(argos_dir.join("USER.md").is_file());

    // Customize Argos SOUL & MEMORY and ensure re-running reconcile never clobbers them
    let custom_soul = "# Soul & Operating Posture\n\nCustom builder-tuned Argos soul.\n";
    let custom_mem = "# Argos Memory\n- Builder prefers concise ES updates.\n";
    fs::write(argos_dir.join("SOUL.md"), custom_soul).unwrap();
    fs::write(argos_dir.join("MEMORY.md"), custom_mem).unwrap();

    let _second = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(crate::agents::ARGOS_PRIMARY_AGENT_ID.to_string()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .expect("second reconcile succeeds");
    assert_eq!(fs::read_to_string(argos_dir.join("SOUL.md")).unwrap(), custom_soul);
    assert_eq!(fs::read_to_string(argos_dir.join("MEMORY.md")).unwrap(), custom_mem);

    *agents().lock().unwrap() = prev_agents;
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn reconcile_s6_migrates_ship_guard_merges_architects_updates_po_disables_legacy_routines_and_seeds_argos() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-s6-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();
    let prev_threads = crate::persist::threads().lock().unwrap().clone();

    let ship_id = Uuid::new_v4().to_string();
    let disc_id = Uuid::new_v4().to_string();
    let odd_id = Uuid::new_v4().to_string();
    let po_id = Uuid::new_v4().to_string();

    {
        let mut alist = agents().lock().unwrap();
        alist.retain(|a| !crate::agents::is_argos_primary_agent_id(&a.id));
        alist.push(AgentProfile {
            id: ship_id.clone(),
            name: "Ship Guard".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Legacy Ship Guard".to_string(),
            brief: "Legacy Ship Guard".to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 2,
            memory_budget: Some(2800),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
        alist.push(AgentProfile {
            id: disc_id.clone(),
            name: "Discovery Architect".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Legacy Discovery".to_string(),
            brief: "Legacy Discovery".to_string(),
            avatar: None,
            created_at_unix_ms: 101,
            pinned: false,
            order: 3,
            memory_budget: Some(3200),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".to_string()),
            default_node_id: None,
        });
        alist.push(AgentProfile {
            id: odd_id.clone(),
            name: "ODD Architect".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Legacy ODD".to_string(),
            brief: "Legacy ODD".to_string(),
            avatar: None,
            created_at_unix_ms: 102,
            pinned: false,
            order: 4,
            memory_budget: Some(2800),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".to_string()),
            default_node_id: None,
        });
        alist.push(AgentProfile {
            id: po_id.clone(),
            name: "Product Owner".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Legacy PO".to_string(),
            brief: "Legacy PO".to_string(),
            avatar: None,
            created_at_unix_ms: 103,
            pinned: false,
            order: 5,
            memory_budget: Some(3200),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: Some(true),
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &ship_id,
        &AgentProvenance {
            template_id: Some("ship-guard".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();
    set_agent_provenance(
        &disc_id,
        &AgentProvenance {
            template_id: Some("discovery-architect".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();
    set_agent_provenance(
        &odd_id,
        &AgentProvenance {
            template_id: Some("odd-architect".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();
    set_agent_provenance(
        &po_id,
        &AgentProvenance {
            template_id: Some("product-owner".to_string()),
            template_version: Some(5),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();

    for (aid, soul, mem) in [
        (
            &ship_id,
            "# Soul & Operating Posture\n\nCustom Ship Guard soul rule.\n",
            "# Memory\n- Ship Guard custom memory line.\n",
        ),
        (
            &disc_id,
            "# Soul & Operating Posture\n\nCustom Discovery soul preference.\n",
            "# Memory\n- Discovery custom memory line.\n",
        ),
        (
            &odd_id,
            "# Soul & Operating Posture\n\nCustom ODD boundary note.\n",
            "# Memory\n- ODD unique memory line.\n",
        ),
        (
            &po_id,
            "# Soul & Operating Posture\n\nCustom PO judgement note.\n",
            "# Memory\n- Product Owner custom memory note preserved.\n",
        ),
    ] {
        let dir = mind_root.join(aid);
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("SOUL.md"), soul).unwrap();
        fs::write(dir.join("MEMORY.md"), mem).unwrap();
        fs::write(dir.join("memory.txt"), mem).unwrap();
    }

    let odd_thread_id = format!("t-odd-{suffix}");
    crate::persist::threads().lock().unwrap().push(json!({
        "id": odd_thread_id,
        "profileId": odd_id,
        "title": "Legacy ODD thread"
    }));

    let legacy_routine_ids = [
        format!("rt-disc-{suffix}"),
        format!("rt-camp-{suffix}"),
        format!("rt-po-open-{suffix}"),
        format!("rt-po-sync-{suffix}"),
        format!("rt-ship-look-{suffix}"),
    ];
    {
        let mut rlist = routines().lock().unwrap();
        rlist.retain(|r| r.get("agentId").and_then(Value::as_str) != Some(crate::agents::ARGOS_PRIMARY_AGENT_ID));
        for (rid, aid, name) in [
            (&legacy_routine_ids[0], &disc_id, "Discovery Spec & Gap Pulse"),
            (&legacy_routine_ids[1], &disc_id, "Campaign Charter & Slice Scout"),
            (&legacy_routine_ids[2], &po_id, "Session Open Roadmap & Focus Pulse"),
            (&legacy_routine_ids[3], &po_id, "Roadmap, Spec & Task Concordance Sync"),
            (&legacy_routine_ids[4], &ship_id, "Ship Guard — Proactive Look-Around"),
        ] {
            rlist.push(json!({
                "id": rid,
                "agentId": aid,
                "name": name,
                "prompt": "Legacy prompt",
                "cadence": { "kind": "interval", "seconds": 3600 },
                "enabled": true
            }));
        }
    }

    let report = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .expect("S6 reconcile succeeds");
    assert!(report.auto_applied_count >= 1);

    // 1) Ship Guard -> Git Steward preserving memory & SOUL
    let alist = agents().lock().unwrap().clone();
    let steward = alist.iter().find(|a| a.id == ship_id).expect("git steward kept id");
    assert_eq!(steward.name, "Git Steward");
    assert_eq!(get_agent_provenance(&ship_id).template_id.as_deref(), Some("git-steward"));
    assert!(fs::read_to_string(mind_root.join(&ship_id).join("SOUL.md")).unwrap().contains("Custom Ship Guard soul rule."));
    assert!(fs::read_to_string(mind_root.join(&ship_id).join("MEMORY.md")).unwrap().contains("Ship Guard custom memory line."));

    // 2) Discovery + ODD -> Spec Keeper preserving ALL unique memory/SOUL lines & keeping threads intact & archiving duplicate without deleting memory
    let spec_keeper = alist.iter().find(|a| a.id == disc_id).expect("spec keeper primary kept");
    assert_eq!(spec_keeper.name, "Spec Keeper");
    assert_eq!(get_agent_provenance(&disc_id).template_id.as_deref(), Some("spec-keeper"));
    assert!(alist.iter().all(|a| a.id != odd_id), "merged duplicate removed from active roster");
    let merged_mem = fs::read_to_string(mind_root.join(&disc_id).join("MEMORY.md")).unwrap();
    assert!(merged_mem.contains("Discovery custom memory line."));
    assert!(merged_mem.contains("ODD unique memory line."));
    let merged_soul = fs::read_to_string(mind_root.join(&disc_id).join("SOUL.md")).unwrap();
    assert!(merged_soul.contains("Custom Discovery soul preference."));
    assert!(merged_soul.contains("Custom ODD boundary note."));
    assert!(mind_root.join(&odd_id).join("MEMORY.md").is_file(), "archived duplicate memory must NOT be deleted even with cleanup_orphans=true");
    let odd_thread = crate::persist::threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == odd_thread_id)
        .cloned()
        .expect("legacy ODD thread preserved");
    assert_eq!(odd_thread["profileId"], json!(disc_id));

    // 3) Product Owner -> reactive/on_demand specialist preserving memory & SOUL
    let po = alist.iter().find(|a| a.id == po_id).expect("PO kept");
    assert_eq!(po.effective_proactive_posture(), "on_demand");
    assert!(fs::read_to_string(mind_root.join(&po_id).join("SOUL.md")).unwrap().contains("Custom PO judgement note."));
    assert!(fs::read_to_string(mind_root.join(&po_id).join("MEMORY.md")).unwrap().contains("Product Owner custom memory note preserved."));

    // 4) Overlapping legacy routines DISABLED (not deleted!)
    let rlist = routines().lock().unwrap().clone();
    for rid in &legacy_routine_ids {
        let rec = rlist.iter().find(|r| r["id"] == *rid).expect("legacy routine must NOT be deleted");
        assert_eq!(rec["enabled"], json!(false), "legacy routine {rid} must be disabled");
    }

    // 5) Argos consolidated routines seeded
    let argos_tpl_rids: Vec<String> = rlist
        .iter()
        .filter(|r| r["agentId"] == crate::agents::ARGOS_PRIMARY_AGENT_ID)
        .filter_map(|r| r["templateRoutineId"].as_str().map(str::to_string))
        .collect();
    for expected in ["argos-heartbeat", "argos-morning-brief", "argos-evening-brief"] {
        assert!(argos_tpl_rids.iter().any(|id| id == expected), "missing Argos routine {expected}");
    }

    // 6) Idempotent re-run does not duplicate Argos routines or re-apply migrations
    let rerun = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .expect("S6 idempotent rerun succeeds");
    assert_eq!(rerun.auto_applied_count, 0);

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    *crate::persist::threads().lock().unwrap() = prev_threads;
    for aid in [&ship_id, &disc_id, &odd_id, &po_id] {
        let _ = set_agent_provenance(aid, &AgentProvenance::default());
    }
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn reconcile_s6_preserves_secondary_overlapping_legacy_routines_with_cleanup_orphans() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-s6-sec-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();
    let prev_threads = crate::persist::threads().lock().unwrap().clone();

    let disc_id = Uuid::new_v4().to_string();
    let odd_id = Uuid::new_v4().to_string();

    {
        let mut alist = agents().lock().unwrap();
        alist.retain(|a| !crate::agents::is_argos_primary_agent_id(&a.id));
        for (aid, name, order) in [
            (&disc_id, "Discovery Architect", 3),
            (&odd_id, "ODD Architect", 4),
        ] {
            alist.push(AgentProfile {
                id: aid.clone(),
                name: name.to_string(),
                engine: "antigravity".to_string(),
                purpose: "Architect".to_string(),
                brief: "Architect".to_string(),
                avatar: None,
                created_at_unix_ms: 100 + order as i64,
                pinned: false,
                order,
                memory_budget: Some(3200),
                reflection_mode: Some("ask".to_string()),
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: Some("fullAccess".to_string()),
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: Some("on_demand".to_string()),
                default_node_id: None,
            });
        }
    }
    set_agent_provenance(
        &disc_id,
        &AgentProvenance {
            template_id: Some("discovery-architect".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();
    set_agent_provenance(
        &odd_id,
        &AgentProvenance {
            template_id: Some("odd-architect".to_string()),
            template_version: Some(3),
            reconciled_contract_version: Some(6),
        },
    )
    .unwrap();

    let sec_legacy_rid = format!("rt-odd-legacy-{suffix}");
    let sec_custom_rid = format!("rt-odd-custom-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": sec_legacy_rid,
            "agentId": odd_id,
            "name": "Roadmap, Spec & Task Concordance Sync",
            "prompt": "Legacy ODD sync",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "nextRunAtUnixMs": 9_999_999_i64
        }));
        rlist.push(json!({
            "id": sec_custom_rid,
            "agentId": odd_id,
            "name": "Custom Spec Review",
            "prompt": "Custom review",
            "cadence": { "kind": "interval", "seconds": 7200 },
            "enabled": true
        }));
    }

    reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: true,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .expect("S6 reconcile with cleanup_orphans succeeds");

    let rlist = routines().lock().unwrap().clone();
    let legacy = rlist
        .iter()
        .find(|r| r["id"] == sec_legacy_rid)
        .expect("secondary overlapping legacy routine must survive cleanup_orphans");
    assert_eq!(legacy["agentId"], json!(disc_id));
    assert_eq!(legacy["enabled"], json!(false));
    assert!(legacy["nextRunAtUnixMs"].is_null());
    assert_eq!(
        legacy["disabledReason"],
        json!("consolidated_into_argos_s6")
    );

    let custom = rlist
        .iter()
        .find(|r| r["id"] == sec_custom_rid)
        .expect("secondary custom routine must survive cleanup_orphans");
    assert_eq!(custom["agentId"], json!(disc_id));
    assert_eq!(custom["enabled"], json!(true));

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    *crate::persist::threads().lock().unwrap() = prev_threads;
    for aid in [&disc_id, &odd_id] {
        let _ = set_agent_provenance(aid, &AgentProvenance::default());
    }
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn doctor_v9_checks_shared_user_model_and_trust_budget_drift() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-v9-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();

    // Seed shared user.txt with routine boilerplate and missing USER.md mirror
    fs::write(
        mind_root.join("user.txt"),
        "HEARTBEAT_OK\nBuilder prefers Spanish.\n",
    )
    .unwrap();

    // Seed a readOnly agent with conflicting AutoMergeIntegration trust + drifted routine
    let aid = Uuid::new_v4().to_string();
    let rid = format!("rt-drift-{suffix}");
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: aid.clone(),
            name: "Drift Agent".to_string(),
            engine: "claude-code".to_string(),
            purpose: "Audit code".to_string(),
            brief: "Audit code".to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 90,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("readOnly".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: None,
            default_node_id: None,
        });
    }
    let mut cfg = crate::agents::AgentAutonomyConfig::default();
    cfg.trust_ladder = Some(crate::autonomy_guard::TrustLadderState::with_level(
        crate::autonomy_guard::TrustLevel::AutoMergeIntegration,
    ));
    crate::agents::save_agent_autonomy_config(&aid, &cfg).unwrap();
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": rid,
            "agentId": aid,
            "name": "Paused Routine Drift",
            "prompt": "Check drift",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "pausedReason": "budget_exceeded"
        }));
    }

    let dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(dry
        .doctor_findings
        .iter()
        .any(|f| f.code == "shared_user_model_hygiene"));
    assert!(dry
        .doctor_findings
        .iter()
        .any(|f| f.code == "autonomy_trust_or_budget_drift"));

    let applied = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert_eq!(applied.contract_version, AGENT_CONTRACT_VERSION);

    let user_md = fs::read_to_string(mind_root.join("USER.md")).unwrap();
    assert!(user_md.contains("Builder prefers Spanish."));
    assert!(!user_md.contains("HEARTBEAT_OK"));

    let fixed_cfg = crate::agents::load_agent_autonomy_config(&aid);
    assert_eq!(
        fixed_cfg.trust_ladder.as_ref().map(|t| t.level),
        Some(crate::autonomy_guard::TrustLevel::Audit)
    );
    let fixed_routine = routines()
        .lock()
        .unwrap()
        .iter()
        .find(|r| r["id"] == rid)
        .cloned()
        .unwrap();
    assert_eq!(fixed_routine["enabled"], json!(false));

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn doctor_flags_orphaned_remote_node_id_on_agent_routine_and_campaign() {
    assert_eq!(AGENT_CONTRACT_VERSION, 23);
    let known: HashSet<String> = ["node-paired-1".to_string()].into_iter().collect();

    let make_agent = |id: &str, name: &str, default_node_id: Option<&str>| AgentProfile {
        id: id.to_string(),
        name: name.to_string(),
        engine: "antigravity".to_string(),
        purpose: "Test".to_string(),
        brief: "Test".to_string(),
        avatar: None,
        created_at_unix_ms: 1,
        pinned: false,
        order: 0,
        memory_budget: None,
        reflection_mode: None,
        allow_agent_scheduling: None,
        allow_agent_messaging: None,
        default_mode: Some("fullAccess".to_string()),
        default_plan: None,
        default_model: None,
        default_provider_options: vec![],
        place_display_names: vec![],
        disabled_plugin_ids: vec![],
        proactive_posture: None,
        default_node_id: default_node_id.map(str::to_string),
    };

    let test_agents = vec![
        make_agent("a-none", "Local None", None),
        make_agent("a-local", "Local Explicit", Some("local")),
        make_agent("a-paired", "Paired Agent", Some("node-paired-1")),
        make_agent("a-orphan", "Orphan Agent", Some("node-missing-a")),
    ];

    let test_routines = vec![
        json!({ "id": "r-none", "name": "None Routine", "agentId": "a-none" }),
        json!({ "id": "r-local", "name": "Local Routine", "agentId": "a-local", "nodeId": "local" }),
        json!({ "id": "r-paired", "name": "Paired Routine", "agentId": "a-paired", "nodeId": "node-paired-1" }),
        json!({ "id": "r-orphan", "name": "Orphan Routine", "agentId": "a-orphan", "nodeId": "node-missing-r" }),
    ];

    let test_campaigns = vec![
        json!({ "id": "c-none", "name": "None Campaign", "agentId": "a-none", "nodeId": null }),
        json!({ "id": "c-local", "name": "Local Campaign", "agentId": "a-local", "nodeId": "Local" }),
        json!({ "id": "c-paired", "name": "Paired Campaign", "agentId": "a-paired", "nodeId": "node-paired-1" }),
        json!({ "id": "c-orphan", "name": "Orphan Campaign", "agentId": "a-orphan", "nodeId": "node-missing-c" }),
    ];

    let findings = check_orphaned_node_ids(
        &known,
        &test_agents,
        &test_routines,
        &test_campaigns,
    );
    assert_eq!(findings.len(), 3, "expected exactly 3 orphaned findings: {findings:?}");
    assert!(findings.iter().all(|f| f.severity == "warning" && f.code == "orphaned_remote_node_id" && !f.auto_fixable));
    assert!(findings.iter().any(|f| f.agent_id.as_deref() == Some("a-orphan") && f.message.contains("node-missing-a")));
    assert!(findings.iter().any(|f| f.message.contains("Orphan Routine") && f.message.contains("node-missing-r")));
    assert!(findings.iter().any(|f| f.message.contains("Orphan Campaign") && f.message.contains("node-missing-c")));
}

#[test]
fn reconcile_v11_disables_noisy_starter_look_around_routines_non_destructively() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-v11-a-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();

    let aid = Uuid::new_v4().to_string();
    let tpl = find_agent_template("evolution-architect").unwrap();
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: aid.clone(),
            name: format!("Evo Test {suffix}"),
            engine: "antigravity".to_string(),
            purpose: tpl.brief.to_string(),
            brief: tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 91,
            memory_budget: Some(3600),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &aid,
        &crate::persist::AgentProvenance {
            template_id: Some("evolution-architect".to_string()),
            template_version: Some(6),
            reconciled_contract_version: Some(AGENT_CONTRACT_VERSION),
        },
    )
    .unwrap();

    let noisy_rid = format!("rt-starter-noise-{suffix}");
    let user_rid = format!("rt-user-look-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": noisy_rid,
            "agentId": aid,
            "name": "Noisy Starter Look Around",
            "prompt": "Look around",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "starterPosture": true,
            "routineMode": "look_around",
            "precheckCommand": null,
            "nextRunAtUnixMs": 9999999999_i64
        }));
        rlist.push(json!({
            "id": user_rid,
            "agentId": aid,
            "name": "User Authored Look Around",
            "prompt": "User custom",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "starterPosture": false,
            "routineMode": "look_around",
            "precheckCommand": "",
            "nextRunAtUnixMs": 9999999999_i64
        }));
    }

    // Dry run detects finding without mutating
    let dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(dry
        .doctor_findings
        .iter()
        .any(|f| f.code == "noisy_starter_look_around_routine"
            && f.auto_fixable
            && f.message.contains(&noisy_rid)));
    assert!(!dry
        .doctor_findings
        .iter()
        .any(|f| f.message.contains(&user_rid)));

    // Apply disables starter routine non-destructively and leaves user routine untouched
    let apply = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .unwrap();
    assert!(apply.actions.iter().any(|a| a.lane == "auto_applied"
        && a.target_kind == "routine"
        && a.target_id == noisy_rid));

    {
        let rlist = routines().lock().unwrap();
        let noisy = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(noisy_rid.as_str()))
            .expect("noisy routine preserved, not deleted");
        assert_eq!(noisy["enabled"], false);
        assert_eq!(noisy["nextRunAtUnixMs"], Value::Null);
        assert_eq!(noisy["disabledReason"], "starter_look_around_noise_cleanup");

        let user_rt = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(user_rid.as_str()))
            .unwrap();
        assert_eq!(user_rt["enabled"], true);
    }

    // Second run is idempotent
    let second = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!second
        .doctor_findings
        .iter()
        .any(|f| f.code == "noisy_starter_look_around_routine"));

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    let _ = set_agent_provenance(&aid, &crate::persist::AgentProvenance::default());
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn reconcile_v11_auto_aligns_unmodified_argos_heartbeat_mode_and_stages_customized() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-v11-b-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();

    let aid = Uuid::new_v4().to_string();
    let tpl = find_agent_template("argos").unwrap();
    let hb_spec = tpl
        .suggested_routines
        .iter()
        .find(|r| r.id == "argos-heartbeat")
        .unwrap();
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: aid.clone(),
            name: format!("Argos Test {suffix}"),
            engine: "antigravity".to_string(),
            purpose: tpl.brief.to_string(),
            brief: tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 92,
            memory_budget: Some(2800),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &aid,
        &crate::persist::AgentProvenance {
            template_id: Some("argos".to_string()),
            template_version: Some(4),
            reconciled_contract_version: Some(10),
        },
    )
    .unwrap();

    let unmod_rid = format!("rt-argos-hb-unmod-{suffix}");
    let custom_rid = format!("rt-argos-hb-custom-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": unmod_rid,
            "agentId": aid,
            "name": hb_spec.name,
            "templateRoutineId": "argos-heartbeat",
            "author": "template",
            "prompt": hb_spec.prompt,
            "cadence": routine_spec_to_cadence(hb_spec),
            "routineMode": "look_around",
            "missedRunPolicy": hb_spec.missed_run_policy,
            "enabled": true
        }));
        rlist.push(json!({
            "id": custom_rid,
            "agentId": aid,
            "name": "Custom HB",
            "templateRoutineId": "argos-heartbeat",
            "author": "template",
            "prompt": "User customized heartbeat prompt",
            "cadence": routine_spec_to_cadence(hb_spec),
            "routineMode": "look_around",
            "missedRunPolicy": hb_spec.missed_run_policy,
            "enabled": true
        }));
    }

    let apply = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .unwrap();

    assert!(apply.actions.iter().any(|a| a.lane == "auto_applied"
        && a.target_kind == "routine"
        && a.target_id == unmod_rid));
    assert!(apply
        .actions
        .iter()
        .any(|a| a.lane == "staged" && a.target_kind == "routine" && a.target_id == custom_rid));

    {
        let rlist = routines().lock().unwrap();
        let unmod = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(unmod_rid.as_str()))
            .unwrap();
        assert_eq!(unmod["routineMode"], "standard");
        assert_eq!(unmod["templateRoutineVersion"], 8);

        let custom = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(custom_rid.as_str()))
            .unwrap();
        assert_eq!(custom["routineMode"], "look_around");
    }

    // Second run does not auto-apply unmod_rid again
    let second = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!second
        .actions
        .iter()
        .any(|a| a.lane == "auto_applied" && a.target_id == unmod_rid));

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    let _ = set_agent_provenance(&aid, &crate::persist::AgentProvenance::default());
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn reconcile_v11_migrates_evolution_architect_reflection_and_mwa_preserving_post_upgrade_overrides() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-v11-c-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let aid = Uuid::new_v4().to_string();
    let tpl = find_agent_template("evolution-architect").unwrap();
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: aid.clone(),
            name: format!("Evo Migrate {suffix}"),
            engine: "antigravity".to_string(),
            purpose: tpl.brief.to_string(),
            brief: tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 93,
            memory_budget: Some(3600),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: Some("gemini-4-neon".to_string()),
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &aid,
        &crate::persist::AgentProvenance {
            template_id: Some("evolution-architect".to_string()),
            template_version: Some(5),
            reconciled_contract_version: Some(10),
        },
    )
    .unwrap();
    let mut init_cfg = AgentAutonomyConfig::default();
    init_cfg.memory_write_approval = Some(true);
    save_agent_autonomy_config(&aid, &init_cfg).unwrap();

    // Dry run detects both alignments
    let dry = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(dry.actions.iter().any(|a| a.target_id == "reflectionMode"));
    assert!(dry
        .actions
        .iter()
        .any(|a| a.target_id == "memoryWriteApproval"));

    // Apply migrates to auto + false and bumps provenance to v6 / c11
    let apply = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    )
    .unwrap();
    assert!(apply.actions.iter().any(|a| a.target_id == "reflectionMode"));
    assert!(apply
        .actions
        .iter()
        .any(|a| a.target_id == "memoryWriteApproval"));
    {
        let alist = agents().lock().unwrap();
        let rec = alist.iter().find(|a| a.id == aid).unwrap();
        assert_eq!(rec.reflection_mode.as_deref(), Some("auto"));
    }
    assert_eq!(
        load_agent_autonomy_config(&aid).memory_write_approval,
        Some(false)
    );
    let prov = get_agent_provenance(&aid);
    assert_eq!(prov.template_version, Some(9));
    assert_eq!(prov.reconciled_contract_version, Some(AGENT_CONTRACT_VERSION));

    // User explicitly overrides back to "ask" + true after upgrade; reconcile must preserve!
    {
        let mut alist = agents().lock().unwrap();
        if let Some(rec) = alist.iter_mut().find(|a| a.id == aid) {
            rec.reflection_mode = Some("ask".to_string());
        }
    }
    let mut override_cfg = load_agent_autonomy_config(&aid);
    override_cfg.memory_write_approval = Some(true);
    save_agent_autonomy_config(&aid, &override_cfg).unwrap();

    let post = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!post.actions.iter().any(|a| a.target_id == "reflectionMode"));
    assert!(!post
        .actions
        .iter()
        .any(|a| a.target_id == "memoryWriteApproval"));
    {
        let alist = agents().lock().unwrap();
        let rec = alist.iter().find(|a| a.id == aid).unwrap();
        assert_eq!(rec.reflection_mode.as_deref(), Some("ask"));
    }
    assert_eq!(
        load_agent_autonomy_config(&aid).memory_write_approval,
        Some(true)
    );

    *agents().lock().unwrap() = prev_agents;
    let _ = set_agent_provenance(&aid, &crate::persist::AgentProvenance::default());
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn reconcile_v12_disables_unmodified_noisy_routines_aligns_posture_purges_noise_and_seeds_calibration()
{
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-reconcile-v12-{suffix}"));
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&mind_root).unwrap();

    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();

    let keeper_id = Uuid::new_v4().to_string();
    let steward_id = Uuid::new_v4().to_string();
    let keeper_tpl = find_agent_template("spec-keeper").unwrap();
    let steward_tpl = find_agent_template("git-steward").unwrap();

    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: keeper_id.clone(),
            name: format!("Spec Keeper {suffix}"),
            engine: "antigravity".to_string(),
            purpose: keeper_tpl.brief.to_string(),
            brief: keeper_tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: false,
            order: 93,
            memory_budget: Some(2200),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("supervised".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
        alist.push(AgentProfile {
            id: steward_id.clone(),
            name: format!("Git Steward {suffix}"),
            engine: "antigravity".to_string(),
            purpose: steward_tpl.brief.to_string(),
            brief: steward_tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 101,
            pinned: false,
            order: 94,
            memory_budget: Some(2200),
            reflection_mode: Some("ask".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("supervised".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &keeper_id,
        &crate::persist::AgentProvenance {
            template_id: Some("spec-keeper".to_string()),
            template_version: Some(4),
            reconciled_contract_version: Some(11),
        },
    )
    .unwrap();
    set_agent_provenance(
        &steward_id,
        &crate::persist::AgentProvenance {
            template_id: Some("git-steward".to_string()),
            template_version: Some(4),
            reconciled_contract_version: Some(11),
        },
    )
    .unwrap();

    // Seed existing per-agent CALIBRATION.md for git-steward to verify non-destructive seeding.
    crate::agent_mind::calibration::save_agent_calibration_at(
        &mind_root,
        &steward_id,
        "- Custom builder calibration that must not be overwritten.",
    )
    .unwrap();

    // Seed noisy learning + memory entry on spec-keeper.
    fs::create_dir_all(mind_root.join(&keeper_id)).unwrap();
    fs::write(
        mind_root.join(&keeper_id).join("memory.txt"),
        "## Facts\n- [Preference · thread:t1] recursive prompt echo line.\n- Quiero que me ayudes con esto.\n- Valid operational fact: always verify clean commits before release.\n",
    )
    .unwrap();

    let noisy_rid = format!("rt-odd-drift-{suffix}");
    let custom_rid = format!("rt-steward-custom-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": noisy_rid,
            "agentId": keeper_id,
            "name": "ODD Drift Audit",
            "templateRoutineId": "odd-drift-audit",
            "author": "template",
            "prompt": "Audit ODD drift.",
            "enabled": true
        }));
        rlist.push(json!({
            "id": custom_rid,
            "agentId": steward_id,
            "name": "Custom Commit Audit",
            "templateRoutineId": "git-steward-commit-audit",
            "author": "template",
            "userCustomized": true,
            "prompt": "Custom user commit audit prompt.",
            "enabled": true
        }));
    }

    // Dry-run should report both Doctor findings without mutating disk.
    let dry_keeper = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: true,
            agent_id: Some(keeper_id.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(dry_keeper
        .doctor_findings
        .iter()
        .any(|f| f.code == "noisy_calibrated_routine_v12" && f.auto_fixable));
    assert!(dry_keeper
        .doctor_findings
        .iter()
        .any(|f| f.code == "noisy_agent_memory_or_learnings" && f.auto_fixable));

    // Apply on both agents + global calibration check.
    let apply = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert_eq!(apply.contract_version, AGENT_CONTRACT_VERSION);

    // 1) Noisy unmodified routine disabled, customized routine preserved.
    {
        let rlist = routines().lock().unwrap();
        let noisy = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(noisy_rid.as_str()))
            .unwrap();
        assert_eq!(noisy["enabled"], json!(false));
        assert_eq!(noisy["disabledReason"], json!("calibration_v12_noise_cleanup"));

        let custom = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(custom_rid.as_str()))
            .unwrap();
        assert_eq!(custom["enabled"], json!(true));
    }

    // 2) Proactive posture aligned to on_demand for spec-keeper & git-steward.
    {
        let alist = agents().lock().unwrap();
        let k = alist.iter().find(|a| a.id == keeper_id).unwrap();
        assert_eq!(k.effective_proactive_posture(), "on_demand");
        let s = alist.iter().find(|a| a.id == steward_id).unwrap();
        assert_eq!(s.effective_proactive_posture(), "on_demand");
    }

    // 3) Noisy memory lines purged while valid line kept.
    let cleaned_mem = fs::read_to_string(mind_root.join(&keeper_id).join("memory.txt")).unwrap();
    assert!(!cleaned_mem.contains("recursive prompt echo line"));
    assert!(!cleaned_mem.contains("Quiero que me ayudes"));
    assert!(cleaned_mem.contains("Valid operational fact: always verify clean commits before release."));

    // 4) Global and per-agent CALIBRATION.md seeded non-destructively.
    assert!(crate::agent_mind::calibration::global_calibration_path(&mind_root).is_file());
    assert!(
        crate::agent_mind::calibration::agent_calibration_path(&mind_root, &keeper_id)
            .unwrap()
            .is_file()
    );
    let steward_cal =
        crate::agent_mind::calibration::read_agent_calibration_at(&mind_root, &steward_id);
    assert!(steward_cal.contains("Custom builder calibration that must not be overwritten."));

    // 5) Re-enabling routine & setting proactive post-v12 must be preserved on subsequent reconcile.
    {
        let mut alist = agents().lock().unwrap();
        if let Some(rec) = alist.iter_mut().find(|a| a.id == keeper_id) {
            rec.proactive_posture = Some("proactive".to_string());
        }
    }
    {
        let mut rlist = routines().lock().unwrap();
        if let Some(r) = rlist
            .iter_mut()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(noisy_rid.as_str()))
        {
            r["enabled"] = json!(true);
        }
    }
    let post = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(keeper_id.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert!(!post
        .actions
        .iter()
        .any(|a| a.target_id == "proactivePosture"));
    {
        let alist = agents().lock().unwrap();
        let k = alist.iter().find(|a| a.id == keeper_id).unwrap();
        assert_eq!(k.effective_proactive_posture(), "proactive");
    }
    {
        let rlist = routines().lock().unwrap();
        let noisy = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(noisy_rid.as_str()))
            .unwrap();
        assert_eq!(noisy["enabled"], json!(true));
    }

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    let _ = set_agent_provenance(&keeper_id, &crate::persist::AgentProvenance::default());
    let _ = set_agent_provenance(&steward_id, &crate::persist::AgentProvenance::default());
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn agent_contract_v13_ctx_doctor_detects_and_fixes_invalid_steering_and_orphaned_fold_state() {
    assert_eq!(AGENT_CONTRACT_VERSION, 23);

    let temp_root = std::env::temp_dir().join(format!("kite-doctor-v13-{}", Uuid::new_v4()));
    let store = kite_ctx::ContextStore::open(temp_root.join("ctx.db")).unwrap();

    let valid_fold_json =
        serde_json::to_string(&kite_ctx::fold_engine::FoldState::default()).unwrap();
    store
        .with_conn(|conn| {
            conn.execute(
                "INSERT INTO ctx_economy_config (scope_key, key, value_json, updated_at)
                 VALUES (?1, 'verbosity_level', '5', 100)",
                [kite_ctx::economy_config::GLOBAL_SCOPE_KEY],
            )?;
            conn.execute(
                "INSERT INTO ctx_economy_config (scope_key, key, value_json, updated_at)
                 VALUES ('repo-alpha', 'verbosity_level', '-1', 100)",
                [],
            )?;
            conn.execute(
                "INSERT INTO ctx_economy_config (scope_key, key, value_json, updated_at)
                 VALUES ('repo-valid', 'verbosity_level', '3', 100)",
                [],
            )?;
            conn.execute(
                "INSERT INTO fold_sessions (session_id, state_json, parent_session_id, updated_at)
                 VALUES ('sess-valid', ?1, NULL, 100)",
                [valid_fold_json.as_str()],
            )?;
            conn.execute(
                "INSERT INTO fold_sessions (session_id, state_json, parent_session_id, updated_at)
                 VALUES ('sess-corrupt', '{not valid json', NULL, 100)",
                [],
            )?;
            Ok(())
        })
        .unwrap();

    let make_report = |dry_run: bool| ReconcileReport {
        contract_version: AGENT_CONTRACT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        dry_run,
        backup_path: None,
        agents_checked: 0,
        auto_applied_count: 0,
        staged_count: 0,
        odd_entries_purged: 0,
        orphans_found: 0,
        orphans_cleaned: 0,
        actions: Vec::new(),
        doctor_findings: Vec::new(),
    };

    // 1. Dry-run detects both findings without mutating SQLite.
    let mut dry_report = make_report(true);
    let dry_opts = ReconcileOptions {
        dry_run: true,
        fix_doctor_issues: true,
        ..ReconcileOptions::default()
    };
    reconcile_ctx_v13_doctor(&store, &dry_opts, &mut dry_report).unwrap();
    assert_eq!(
        dry_report
            .doctor_findings
            .iter()
            .filter(|f| f.code == "ctx_output_steering_invalid_level" && f.auto_fixable)
            .count(),
        2
    );
    assert_eq!(
        dry_report
            .doctor_findings
            .iter()
            .filter(|f| f.code == "ctx_fold_orphaned_state" && f.auto_fixable)
            .count(),
        1
    );
    assert_eq!(dry_report.auto_applied_count, 0);

    // 2. Apply mode resets invalid verbosity_level rows to 2 and prunes corrupt fold_sessions row.
    let mut apply_report = make_report(false);
    let apply_opts = ReconcileOptions {
        dry_run: false,
        fix_doctor_issues: true,
        ..ReconcileOptions::default()
    };
    reconcile_ctx_v13_doctor(&store, &apply_opts, &mut apply_report).unwrap();
    assert_eq!(apply_report.auto_applied_count, 3);

    let cfg_store = kite_ctx::economy_config::EconomyConfigStore::new(store.clone());
    assert_eq!(cfg_store.resolve(None, None).unwrap().verbosity_level, 2);
    assert_eq!(
        cfg_store
            .resolve(Some("repo-alpha"), None)
            .unwrap()
            .verbosity_level,
        2
    );
    assert_eq!(
        cfg_store
            .resolve(Some("repo-valid"), None)
            .unwrap()
            .verbosity_level,
        3
    );

    let remaining_sessions: Vec<String> = store
        .with_conn(|conn| {
            let mut stmt =
                conn.prepare("SELECT session_id FROM fold_sessions ORDER BY session_id ASC")?;
            let mut rows = stmt.query([])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(r.get::<_, String>(0)?);
            }
            Ok(out)
        })
        .unwrap();
    assert_eq!(remaining_sessions, vec!["sess-valid".to_string()]);

    // 3. Re-running doctor after apply yields zero findings.
    let mut post_report = make_report(true);
    reconcile_ctx_v13_doctor(&store, &dry_opts, &mut post_report).unwrap();
    assert!(post_report.doctor_findings.is_empty());

    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn agent_contract_v14_doctor_detects_split_brain_rule_budget_and_memory_conflicts() {
    let _guard = test_lock().lock().unwrap_or_else(|e| e.into_inner());
    assert_eq!(AGENT_CONTRACT_VERSION, 23);
    crate::persist::initial_state();

    let suffix = Uuid::new_v4().simple().to_string();
    let temp_root = std::env::temp_dir().join(format!("kite-doctor-v14-{suffix}"));
    let fake_home = temp_root.join("home");
    let fake_ws = temp_root.join("workspace");
    let app_data_dir = temp_root.join("appdata");
    let mind_root = app_data_dir.join("agents");
    fs::create_dir_all(&fake_ws).unwrap();
    fs::create_dir_all(&mind_root).unwrap();

    // 1. Seed isolated external host config with:
    //    - duplicate legacy external memory MCP alongside kite-memory
    //    - oversized always_on rules directory exceeding HOST_RULE_WARNING_BYTES (24 KiB)
    let host_cfg_dir = fake_home.join(".gemini").join("config");
    let host_rules_dir = host_cfg_dir.join("rules");
    fs::create_dir_all(&host_rules_dir).unwrap();
    let mcp_path = host_cfg_dir.join("mcp_config.json");
    let initial_mcp = serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "kite-memory": { "command": "kite", "args": ["ctx", "memory-mcp"] },
            "external-memory": { "command": "memory-mcp", "args": [] }
        }
    }))
    .unwrap();
    fs::write(&mcp_path, &initial_mcp).unwrap();

    let oversized_rule_path = host_rules_dir.join("oversized-custom.md");
    let oversized_body = "x".repeat(kite_ctx::harness::HOST_RULE_WARNING_BYTES + 1024);
    fs::write(&oversized_rule_path, &oversized_body).unwrap();

    // 2. Seed isolated ContextEngine with a pending memory conflict (proposed relation).
    let engine = kite_ctx::ContextEngine::open(temp_root.join("ctx.db")).unwrap();
    let pm = engine.project_memory();
    let project_key = kite_ctx::derive_project_key(&fake_ws);
    let obs_a = pm
        .save_observation(kite_ctx::SaveObservationInput {
            project_key: project_key.clone(),
            scope: "project".to_string(),
            obs_type: "decision".to_string(),
            topic_key: Some("architecture/cache".to_string()),
            title: "Cache strategy A".to_string(),
            content: "Keep prompt prefixes byte-identical across turns.".to_string(),
            source_kind: "manual".to_string(),
            source_ref: "docs/cache.md".to_string(),
            source_agent: None,
            session_id: None,
            pinned: true,
            status: None,
        })
        .unwrap()
        .observation;
    let obs_b = pm
        .save_observation(kite_ctx::SaveObservationInput {
            project_key: project_key.clone(),
            scope: "project".to_string(),
            obs_type: "decision".to_string(),
            topic_key: Some("architecture/cache-alt".to_string()),
            title: "Cache strategy B".to_string(),
            content: "Draft note contradicting cache strategy A.".to_string(),
            source_kind: "manual".to_string(),
            source_ref: "docs/cache-alt.md".to_string(),
            source_agent: None,
            session_id: None,
            pinned: false,
            status: None,
        })
        .unwrap()
        .observation;
    let pending_rel = pm
        .add_relation(
            obs_a.id,
            obs_b.id,
            "conflicts_with",
            "Divergent cache strategies",
            "unit-test",
            0.9,
            "proposed",
        )
        .unwrap();

    let make_report = |dry_run: bool| ReconcileReport {
        contract_version: AGENT_CONTRACT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        dry_run,
        backup_path: None,
        agents_checked: 0,
        auto_applied_count: 0,
        staged_count: 0,
        odd_entries_purged: 0,
        orphans_found: 0,
        orphans_cleaned: 0,
        actions: Vec::new(),
        doctor_findings: Vec::new(),
    };

    // 3. Doctor detects all 3 findings strictly read-only without mutating disk.
    let mut report = make_report(true);
    reconcile_memory_harness_v14_doctor(&engine, &fake_home, &fake_ws, &mut report).unwrap();

    assert!(
        report
            .doctor_findings
            .iter()
            .any(|f| f.code == "memory_split_brain_external_mcp"
                && !f.auto_fixable
                && f.severity == "warning"),
        "expected memory_split_brain_external_mcp finding, got {:?}",
        report.doctor_findings
    );
    assert!(
        report
            .doctor_findings
            .iter()
            .any(|f| f.code == "harness_rule_budget_warning"
                && !f.auto_fixable
                && f.severity == "warning"),
        "expected harness_rule_budget_warning finding, got {:?}",
        report.doctor_findings
    );
    assert!(
        report
            .doctor_findings
            .iter()
            .any(|f| f.code == "memory_unresolved_conflicts"
                && !f.auto_fixable
                && f.severity == "warning"),
        "expected memory_unresolved_conflicts finding, got {:?}",
        report.doctor_findings
    );
    assert_eq!(report.auto_applied_count, 0);
    assert_eq!(fs::read_to_string(&mcp_path).unwrap(), initial_mcp);

    // 4. After resolving all 3 conditions, Doctor reports zero findings.
    fs::write(
        &mcp_path,
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "kite-memory": { "command": "kite", "args": ["ctx", "memory-mcp"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(&oversized_rule_path, "# Compact rule\n").unwrap();
    pm.judge_relation(
        pending_rel.id,
        "not_conflict",
        "confirmed",
        "Resolved in unit test",
        "unit-test",
    )
    .unwrap();

    let mut clean_report = make_report(true);
    reconcile_memory_harness_v14_doctor(&engine, &fake_home, &fake_ws, &mut clean_report)
        .unwrap();
    assert!(
        clean_report.doctor_findings.is_empty(),
        "expected zero v14 doctor findings after cleanup, got {:?}",
        clean_report.doctor_findings
    );

    // 5. Verify 3-way reconciliation cleanly upgrades contract 14 -> 15 without clobbering
    //    user-customized SOUL.md or user-disabled routines.
    let prev_agents = agents().lock().unwrap().clone();
    let prev_routines = routines().lock().unwrap().clone();
    let aid = Uuid::new_v4().to_string();
    let argos_tpl = find_agent_template("argos").unwrap();
    let custom_soul = "# Custom Argos Soul\nPreserve user voice.\n";
    fs::create_dir_all(mind_root.join(&aid)).unwrap();
    fs::write(mind_root.join(&aid).join("SOUL.md"), custom_soul).unwrap();
    {
        let mut alist = agents().lock().unwrap();
        alist.push(AgentProfile {
            id: aid.clone(),
            name: format!("Argos Custom {suffix}"),
            engine: "antigravity".to_string(),
            purpose: argos_tpl.brief.to_string(),
            brief: argos_tpl.brief.to_string(),
            avatar: None,
            created_at_unix_ms: 100,
            pinned: true,
            order: 99,
            memory_budget: Some(2800),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: Some(true),
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("proactive".to_string()),
            default_node_id: None,
        });
    }
    set_agent_provenance(
        &aid,
        &AgentProvenance {
            template_id: Some("argos".to_string()),
            template_version: Some(6),
            reconciled_contract_version: Some(14),
        },
    )
    .unwrap();
    let disabled_rid = format!("rt-argos-disabled-{suffix}");
    {
        let mut rlist = routines().lock().unwrap();
        rlist.push(json!({
            "id": disabled_rid,
            "agentId": aid,
            "name": "Argos Morning Brief",
            "templateRoutineId": "argos-morning-brief",
            "author": "template",
            "enabled": false,
            "prompt": argos_tpl.suggested_routines[1].prompt,
            "cadence": { "kind": "cron", "expr": "0 9 * * 1-5" }
        }));
    }

    let upgraded = reconcile_agents_at(
        &app_data_dir,
        &mind_root,
        ReconcileOptions {
            dry_run: false,
            agent_id: Some(aid.clone()),
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: false,
        },
    )
    .unwrap();
    assert_eq!(upgraded.contract_version, AGENT_CONTRACT_VERSION);
    assert_eq!(
        get_agent_provenance(&aid).reconciled_contract_version,
        Some(AGENT_CONTRACT_VERSION)
    );
    // Custom SOUL.md preserved untouched on disk (staged instead of overwritten).
    assert_eq!(
        fs::read_to_string(mind_root.join(&aid).join("SOUL.md")).unwrap(),
        custom_soul
    );
    // User-disabled routine remains disabled.
    {
        let rlist = routines().lock().unwrap();
        let rt = rlist
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(disabled_rid.as_str()))
            .unwrap();
        assert_eq!(rt["enabled"], json!(false));
    }

    *agents().lock().unwrap() = prev_agents;
    *routines().lock().unwrap() = prev_routines;
    let _ = set_agent_provenance(&aid, &AgentProvenance::default());
    let _ = fs::remove_dir_all(&temp_root);
}

#[test]
fn doctor_v18_flags_enabled_github_event_routine_without_workspace() {
    assert_eq!(AGENT_CONTRACT_VERSION, 23);
    let routines = vec![
        json!({
            "id": "gh-missing-ws",
            "name": "PR Opened Triage",
            "agentId": "agent-1",
            "enabled": true,
            "cadence": { "kind": "event", "eventKind": "github_pr_opened" },
            "workspaceId": ""
        }),
        json!({
            "id": "gh-bound-ws",
            "name": "CI Failed Watch",
            "agentId": "agent-1",
            "enabled": true,
            "cadence": { "kind": "event", "eventKind": "on_github_ci_failed" },
            "workspaceId": "ws-main"
        }),
        json!({
            "id": "gh-disabled",
            "name": "Disabled Issue Watch",
            "agentId": "agent-1",
            "enabled": false,
            "cadence": { "kind": "event", "eventKind": "github_issue_opened" }
        }),
        json!({
            "id": "local-git-commit",
            "name": "Local Commit Check",
            "agentId": "agent-1",
            "enabled": true,
            "cadence": { "kind": "event", "eventKind": "on_git_commit" }
        }),
    ];
    let findings = check_github_event_routine_hygiene(&routines);
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].code, "github_event_routine_hygiene");
    assert_eq!(findings[0].severity, "warning");
    assert!(!findings[0].auto_fixable);
    assert_eq!(findings[0].agent_id.as_deref(), Some("agent-1"));
    assert!(findings[0].message.contains("gh-missing-ws"));
}

#[test]
fn prune_old_pre_reconcile_backups_keeps_newest_and_preserves_other_dirs() {
    let tmp = std::env::temp_dir().join(format!(
        "kite-backup-prune-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let backups = tmp.join("backups");
    fs::create_dir_all(backups.join("pre-reconcile-c10-2026-01-01")).unwrap();
    fs::create_dir_all(backups.join("pre-reconcile-c11-2026-01-02")).unwrap();
    fs::create_dir_all(backups.join("pre-reconcile-c12-2026-01-03")).unwrap();
    fs::create_dir_all(backups.join("pre-reconcile-c13-2026-01-04")).unwrap();
    fs::create_dir_all(backups.join("manual-user-backup")).unwrap();

    let removed = prune_old_pre_reconcile_backups(&backups, 2);
    assert_eq!(removed, 2);
    let remaining: Vec<String> = fs::read_dir(&backups)
        .unwrap()
        .flatten()
        .map(|e| e.file_name().to_string_lossy().to_string())
        .collect();
    assert_eq!(remaining.len(), 3, "2 newest pre-reconcile + 1 manual backup remain");
    assert!(remaining.contains(&"manual-user-backup".to_string()));

    let _ = fs::remove_dir_all(&tmp);
}
