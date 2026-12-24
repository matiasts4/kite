use super::*;
use std::collections::HashSet;

#[test]
fn catalog_has_25_repo_agnostic_templates_across_7_categories_and_17_valid_bundled_skills() {
    assert_eq!(AGENT_TEMPLATE_CATALOG_VERSION, 2);
    assert_eq!(AGENT_TEMPLATES.len(), 28);
    assert_eq!(BUNDLED_SKILLS.len(), 18);
    assert_eq!(TEMPLATE_CATEGORIES.len(), 7);
    assert_eq!(TEMPLATE_CATEGORIES[0], ("proactive", "Proactive"));

    let forbidden_repo_couplings = [
        ".kite/sanitizer",
        "audit-references.mjs",
        "verify:ipc",
        "verify:design",
        "verify-design.mjs",
        "verify-ipc.mjs",
        "src-tauri/src/",
        "src-tauri/Cargo.toml",
        "workspace:kite-",
        "4-tier corner radii",
        "odd/tasks",
        "odd/",
    ];

    let mut seen_ids = HashSet::new();
    let mut seen_skill_ids = HashSet::new();
    let mut category_counts = std::collections::HashMap::new();
    for skill in BUNDLED_SKILLS {
        assert!(
            seen_skill_ids.insert(skill.id),
            "duplicate bundled skill id: {}",
            skill.id
        );
        let expected_skill_version = if skill.id == "workspace-hygiene" {
            4
        } else if matches!(skill.id, "product-roadmap-steward" | "clean-diff-audit" | "project-guardian-audit" | "codegraph-impact-map") {
            3
        } else {
            2
        };
        assert_eq!(
            skill.version, expected_skill_version,
            "skill {} must have version {}",
            skill.id, expected_skill_version
        );
        assert!(
            skill.description.chars().count() <= 80,
            "skill {} description exceeds 80 chars ({})",
            skill.id,
            skill.description.chars().count()
        );
        let guard_report = kite_ctx::scan_skill_source(skill.id, skill.markdown);
        assert!(
            !guard_report.blocked && !guard_report.redacted && guard_report.warnings.is_empty(),
            "skill {} failed skill_guard scan: blocked={}, redacted={}, warnings={:?}",
            skill.id,
            guard_report.blocked,
            guard_report.redacted,
            guard_report.warnings
        );
    }

    for tpl in AGENT_TEMPLATES {
        assert!(seen_ids.insert(tpl.id), "duplicate template id: {}", tpl.id);
        let expected_version = if tpl.id == "evolution-architect" {
            9
        } else if matches!(tpl.id, "product-owner" | "argos") {
            8
        } else if matches!(tpl.id, "spec-keeper" | "git-steward") {
            6
        } else if tpl.id == "workspace-chief-of-staff" {
            5
        } else if matches!(
            tpl.id,
            "pr-diff-reviewer"
                | "ci-health-monitor"
                | "issue-repro-triager"
                | "autonomous-delivery-watchdog"
        ) {
            3
        } else {
            2
        };
        assert_eq!(
            tpl.version, expected_version,
            "template {} must have version {}",
            tpl.id, expected_version
        );
        assert!(
            !tpl.brief.contains("## Autonomy"),
            "template {} brief must not hardcode ## Autonomy section",
            tpl.id
        );
        assert!(
            tpl.tool_policies.iter().any(|(fam, _)| *fam == "memory"),
            "template {} tool_policies must specify memory",
            tpl.id
        );
        assert!(
            tpl.tool_policies.iter().any(|(fam, _)| *fam == "routine"),
            "template {} tool_policies must specify routine",
            tpl.id
        );
        let expected_mwa = matches!(
            tpl.id,
            "autonomous-delivery-watchdog" | "security-policy-auditor"
        );
        assert_eq!(
            tpl.memory_write_approval, expected_mwa,
            "template {} memory_write_approval mismatch",
            tpl.id
        );
        assert!(
            matches!(tpl.proactive_posture, "on_demand" | "proactive" | "autonomous"),
            "{} has invalid proactive_posture '{}'",
            tpl.id,
            tpl.proactive_posture
        );
        assert!(!tpl.watches.trim().is_empty(), "{} missing watches", tpl.id);
        assert!(!tpl.does.trim().is_empty(), "{} missing does", tpl.id);
        assert!(!tpl.reports.trim().is_empty(), "{} missing reports", tpl.id);
        assert!(!tpl.soul_template.trim().is_empty(), "{} missing soul", tpl.id);
        for section in [
            "## Identity & Demeanor",
            "## Core Principles",
            "## Boundaries & Safety",
            "## Reporting Style",
        ] {
            assert!(
                tpl.soul_template.contains(section),
                "template {} soul_template missing required section '{}'",
                tpl.id,
                section
            );
        }
        assert_eq!(tpl.example_prompts.len(), 2, "{} must have 2 examples", tpl.id);
        assert!(!tpl.bundled_skill_ids.is_empty(), "{} needs bundled skill", tpl.id);
        for sid in tpl.bundled_skill_ids {
            assert!(
                find_bundled_skill(sid).is_some(),
                "{} references missing skill {}",
                tpl.id,
                sid
            );
        }
        let mut seen_routine_ids = HashSet::new();
        for routine in tpl.suggested_routines {
            assert!(
                seen_routine_ids.insert(routine.id),
                "{} duplicate routine id {}",
                tpl.id,
                routine.id
            );
            assert!(
                matches!(
                    routine.routine_mode,
                    "standard" | "look_around" | "watch_pr" | "safe_background" | "script_only"
                ),
                "{} routine {} has invalid routine_mode '{}'",
                tpl.id,
                routine.id,
                routine.routine_mode
            );
            assert!(
                matches!(routine.missed_run_policy, "skip" | "catch_up_once"),
                "{} routine {} has invalid missed_run_policy '{}'",
                tpl.id,
                routine.id,
                routine.missed_run_policy
            );
            assert!(
                matches!(routine.precheck_expect, "zero" | "nonzero"),
                "{} routine {} has invalid precheck_expect '{}'",
                tpl.id,
                routine.id,
                routine.precheck_expect
            );
            if let Some(preset) = routine.background_preset {
                assert!(
                    matches!(
                        preset,
                        "commit_safety" | "reference_cleanup" | "daily_commits" | "custom"
                    ),
                    "{} routine {} has invalid background_preset '{}'",
                    tpl.id,
                    routine.id,
                    preset
                );
            }
            if let Some(iso) = routine.isolation_mode {
                assert!(
                    matches!(iso, "none" | "worktree"),
                    "{} routine {} has invalid isolation_mode '{}'",
                    tpl.id,
                    routine.id,
                    iso
                );
            }
            if let Some(cp) = routine.commit_policy {
                assert!(
                    matches!(cp, "none" | "local_only_guarded"),
                    "{} routine {} has invalid commit_policy '{}'",
                    tpl.id,
                    routine.id,
                    cp
                );
            }
            for act in routine.output_actions {
                assert!(
                    crate::routines::SUPPORTED_OUTPUT_ACTIONS.contains(act),
                    "{} routine {} has unsupported output_action '{}'",
                    tpl.id,
                    routine.id,
                    act
                );
            }
        }
        for forbidden in &forbidden_repo_couplings {
            assert!(
                !tpl.brief.contains(forbidden)
                    && !tpl.summary.contains(forbidden)
                    && !tpl.soul_template.contains(forbidden)
                    && !tpl.watches.contains(forbidden)
                    && !tpl.does.contains(forbidden)
                    && !tpl.reports.contains(forbidden),
                "template {} must stay repo-agnostic (found forbidden '{}')",
                tpl.id,
                forbidden
            );
            for routine in tpl.suggested_routines {
                assert!(
                    !routine.prompt.contains(forbidden)
                        && !routine
                            .precheck_command
                            .is_some_and(|cmd| cmd.contains(forbidden)),
                    "template {} routine {} must stay repo-agnostic (found forbidden '{}')",
                    tpl.id,
                    routine.id,
                    forbidden
                );
            }
            for ref_key in tpl.linked_skill_refs {
                assert!(
                    !ref_key.contains(forbidden),
                    "template {} linked_skill_ref '{}' must stay repo-agnostic",
                    tpl.id,
                    ref_key
                );
            }
            for glob in tpl.knowledge_pack_globs {
                assert!(
                    !glob.contains(forbidden),
                    "template {} knowledge_pack_glob '{}' must stay repo-agnostic",
                    tpl.id,
                    glob
                );
            }
        }
        *category_counts.entry(tpl.category).or_insert(0usize) += 1;
    }

    for (cat_id, _) in TEMPLATE_CATEGORIES {
        assert!(
            category_counts.get(cat_id).copied().unwrap_or(0) >= 1,
            "category {cat_id} must be populated"
        );
    }
    assert_eq!(category_counts.get("proactive").copied().unwrap_or(0), 5);

    for (expected_id, expected_posture) in [
        ("workspace-chief-of-staff", "proactive"),
        ("odd-product-scout", "proactive"),
        ("hygiene-commit-steward", "proactive"),
        ("autonomous-delivery-watchdog", "autonomous"),
        ("argos", "proactive"),
    ] {
        let tpl = find_agent_template(expected_id).expect("proactive template exists");
        assert_eq!(tpl.category, "proactive");
        assert_eq!(tpl.proactive_posture, expected_posture);
        assert!(
            tpl.suggested_routines.iter().any(|r| r.default_enabled),
            "{} must ship at least one enabled starter routine",
            expected_id
        );
    }

    for skill in BUNDLED_SKILLS {
        assert!(
            skill.markdown.len() <= crate::agent_mind::types::SKILL_BYTE_LIMIT,
            "skill {} exceeds SKILL_BYTE_LIMIT",
            skill.id
        );
        for forbidden in &forbidden_repo_couplings {
            assert!(
                !skill.markdown.contains(forbidden),
                "bundled skill {} must stay repo-agnostic (found forbidden '{}')",
                skill.id,
                forbidden
            );
        }
        let (fm, body) = crate::agent_mind::skills::parse_skill_frontmatter(skill.markdown);
        assert_eq!(fm.name.as_deref(), Some(skill.name));
        assert_eq!(fm.description.as_deref(), Some(skill.description));
        assert_eq!(fm.context_mode, skill.context_mode);
        assert!(body.contains("## When to Run"), "skill {} missing When to Run", skill.id);
        assert!(body.contains("## Hard Rules"), "skill {} missing Hard Rules", skill.id);
        assert!(
            body.contains("## Step-by-Step Procedure"),
            "skill {} missing Step-by-Step Procedure",
            skill.id
        );
        assert!(
            body.contains("## Verification & Output Contract"),
            "skill {} missing Verification & Output Contract",
            skill.id
        );
    }

    for tpl in AGENT_TEMPLATES {
        assert!(
            !tpl.linked_skill_refs.is_empty(),
            "{} must map relevant workspace linked_skill_refs",
            tpl.id
        );
        for ref_key in tpl.linked_skill_refs {
            assert!(
                ref_key.starts_with("workspace:"),
                "{} linked_skill_ref {} must use workspace: scope",
                tpl.id,
                ref_key
            );
        }
    }
}

#[test]
fn catalog_invariants_and_repo_agnosticism() {
    let catalog = list_agent_template_catalog();
    assert_eq!(catalog["schemaVersion"], 2);
    assert_eq!(catalog["contractVersion"], AGENT_TEMPLATE_CATALOG_VERSION);
    assert_eq!(catalog["skills"].as_array().unwrap().len(), 18);
    assert_eq!(catalog["templates"].as_array().unwrap().len(), 28);

    for skill_json in catalog["skills"].as_array().unwrap() {
        let sid = skill_json["id"].as_str().unwrap();
        let desc = skill_json["description"].as_str().unwrap();
        let md = skill_json["markdown"].as_str().unwrap();
        let expected_skill_version = if sid == "workspace-hygiene" {
            4
        } else if matches!(sid, "product-roadmap-steward" | "clean-diff-audit" | "project-guardian-audit" | "codegraph-impact-map") {
            3
        } else {
            2
        };
        assert_eq!(skill_json["version"], expected_skill_version);
        assert!(
            desc.chars().count() <= 80,
            "catalog skill {} description > 80 chars",
            sid
        );
        let report = kite_ctx::scan_skill_source(sid, md);
        assert!(
            !report.blocked && !report.redacted && report.warnings.is_empty(),
            "catalog skill {} failed skill_guard scan",
            sid
        );
    }

    let catch_up_ids: HashSet<&str> = [
        "chief-of-staff-morning-brief",
        "argos-morning-brief",
        "delivery-safe-cleanup",
        "nightly-regression-sweep",
        "ci-daily-health",
        "weekly-dep-audit",
        "morning-kickoff-brief",
        "handoff-rollup",
        "weekly-craft-retro",
    ]
    .into_iter()
    .collect();
    let mut total_routines = 0usize;
    let mut catch_up_count = 0usize;

    for tpl in AGENT_TEMPLATES {
        assert!(!tpl.brief.contains("## Autonomy"));
        assert!(tpl.tool_policies.iter().any(|(f, _)| *f == "memory"));
        assert!(tpl.tool_policies.iter().any(|(f, _)| *f == "routine"));
        assert!(!tpl.knowledge_pack_globs.iter().any(|g| g.contains("odd/")));
        for r in tpl.suggested_routines {
            total_routines += 1;
            if catch_up_ids.contains(r.id) {
                assert_eq!(r.missed_run_policy, "catch_up_once", "routine {}", r.id);
                catch_up_count += 1;
            } else {
                assert_eq!(r.missed_run_policy, "skip", "routine {}", r.id);
            }
        }
    }
    assert_eq!(total_routines, 30);
    assert_eq!(catch_up_count, 9);

    // Verify script_only routine seeding propagates scriptCommand + escalation fields
    let base_tpl = find_agent_template("ci-health-monitor").unwrap();
    const SCRIPT_ROUTINE: SuggestedRoutineSpec = SuggestedRoutineSpec {
        id: "script-only-health",
        name: "Script Health Probe",
        prompt: "Investigate escalated check output.",
        trigger_type: "schedule",
        interval_seconds: Some(3600),
        cron_expr: None,
        event_kind: None,
        permission_mode: "readOnly",
        default_enabled: false,
        routine_mode: "script_only",
        missed_run_policy: "catch_up_once",
        script_command: Some("git status --short"),
        script_escalate_on_nonzero: true,
        script_escalate_on_pattern: Some("ERROR|FATAL"),
        background_preset: None,
        precheck_command: None,
        precheck_expect: "zero",
        isolation_mode: None,
        commit_policy: None,
        output_actions: &["notify_desktop"],
    };
    let custom_tpl = AgentTemplateSpec {
        suggested_routines: &[SCRIPT_ROUTINE],
        ..*base_tpl
    };
    let aid = Uuid::new_v4().to_string();
    let seeded = seed_template_routines(
        &aid,
        None,
        &custom_tpl,
        &["script-only-health".to_string()],
        Some(false),
    );
    assert_eq!(seeded, vec!["script-only-health"]);
    let rec = {
        let mut routines_guard = crate::persist::routines().lock().unwrap();
        let rec = routines_guard
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(aid.as_str()))
            .cloned()
            .expect("script_only seeded routine persisted");
        routines_guard.retain(|r| r.get("agentId").and_then(Value::as_str) != Some(aid.as_str()));
        rec
    };
    assert_eq!(rec["routineMode"], "script_only");
    assert_eq!(rec["missedRunPolicy"], "catch_up_once");
    assert_eq!(rec["templateRoutineVersion"], base_tpl.version);
    assert_eq!(rec["scriptCommand"], "git status --short");
    assert_eq!(rec["scriptEscalateOnNonzero"], true);
    assert_eq!(rec["scriptEscalateOnPattern"], "ERROR|FATAL");
}

#[test]
fn install_agent_template_loads_bundled_skills_into_mind_and_compiled_instructions() {
    let mind_root = std::env::temp_dir().join(format!("kite_tpl_mind_load_{}", Uuid::new_v4()));
    let ws_dir = std::env::temp_dir().join(format!("kite_tpl_ws_load_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&mind_root).unwrap();
    std::fs::create_dir_all(&ws_dir).unwrap();
    std::fs::write(ws_dir.join("AGENTS.md"), "# Workspace Test\n").unwrap();

    let res = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "ship-guard".to_string(),
            custom_name: Some(format!("Ship Guard Mind {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_dir.to_string_lossy().to_string()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("template install succeeds");

    assert_eq!(res["templateVersion"], 6);
    let agent_id = res["agentId"].as_str().unwrap().to_string();
    assert_eq!(res["agent"]["templateId"], "git-steward");
    assert_eq!(res["agent"]["templateVersion"], 6);
    assert_eq!(
        res["agent"]["reconciledContractVersion"],
        crate::agent_reconcile::AGENT_CONTRACT_VERSION
    );
    assert_eq!(res["agent"]["memoryWriteApproval"], false);

    let prov = crate::persist::get_agent_provenance(&agent_id);
    assert_eq!(prov.template_id.as_deref(), Some("git-steward"));
    assert_eq!(prov.template_version, Some(6));
    assert_eq!(
        prov.reconciled_contract_version,
        Some(crate::agent_reconcile::AGENT_CONTRACT_VERSION)
    );

    let soul_text = std::fs::read_to_string(mind_root.join(&agent_id).join("SOUL.md")).unwrap();
    assert!(soul_text.contains("## Identity & Demeanor"));
    assert!(soul_text.contains("## Core Principles"));
    assert!(soul_text.contains("## Boundaries & Safety"));
    assert!(soul_text.contains("## Reporting Style"));

    let expected_soul_sha = crate::agent_mind::utils::sha256_hex(soul_text.as_bytes());
    assert_eq!(
        crate::agent_mind::home::get_mind_baseline_hash_at(&mind_root, &agent_id, "SOUL.md")
            .unwrap()
            .as_deref(),
        Some(expected_soul_sha.as_str())
    );
    let ship_tpl = find_agent_template("ship-guard").unwrap();
    let expected_brief_sha = crate::agent_mind::utils::sha256_hex(ship_tpl.brief.as_bytes());
    assert_eq!(
        crate::agent_mind::home::get_mind_baseline_hash_at(&mind_root, &agent_id, "brief")
            .unwrap()
            .as_deref(),
        Some(expected_brief_sha.as_str())
    );

    let meta_raw =
        std::fs::read_to_string(mind_root.join(&agent_id).join("skills-meta.json")).unwrap();
    let meta_json: Value = serde_json::from_str(&meta_raw).unwrap();
    for sid in [
        "clean-room-sanitizer-check",
        "conventional-slice-commit",
        "release-notes-synthesis",
    ] {
        assert_eq!(meta_json[sid]["origin"], "template", "skill {sid}");
        assert_eq!(meta_json[sid]["templateVersion"], 2, "skill {sid}");
        assert!(
            meta_json[sid]["baselineSha256"]
                .as_str()
                .is_some_and(|s| s.len() == 64),
            "skill {sid} baselineSha256 missing"
        );
    }

    let mind = crate::agent_mind::memory::load_agent_mind_at(&mind_root, &agent_id).unwrap();
    let loaded_ids: Vec<&str> = mind["skills"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s["id"].as_str())
        .collect();
    assert_eq!(
        loaded_ids,
        vec![
            "clean-room-sanitizer-check",
            "conventional-slice-commit",
            "release-notes-synthesis"
        ]
    );

    let compiled =
        crate::agent_mind::memory::build_compiled_agent_instructions(&mind_root, &agent_id);
    assert!(compiled.contains("## Available Skills (Progressive Disclosure)"));
    assert!(compiled.contains("kite_skill"));
    assert!(compiled.contains("Conventional Slice Commit"));
    assert!(compiled.contains("Clean-Room Sanitizer Gate"));
    assert!(compiled.contains("Release Notes Synthesis"));
    for sid in [
        "conventional-slice-commit",
        "clean-room-sanitizer-check",
        "release-notes-synthesis",
    ] {
        let desc = find_bundled_skill(sid).unwrap().description;
        assert!(
            compiled.contains(desc),
            "compiled instructions missing progressive description for {sid}"
        );
    }
    assert!(
        !compiled.contains("## Step-by-Step Procedure"),
        "non-always-inline bundled skills must use progressive disclosure rather than raw inlined bodies"
    );

    // Verify memoryWriteApproval=true is persisted for sensitive templates
    let sec_res = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "security-policy-auditor".to_string(),
            custom_name: Some(format!("Security Auditor Test {}", Uuid::new_v4())),
            engine: Some("claude-code".to_string()),
            workspace_path: Some(ws_dir.to_string_lossy().to_string()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("security auditor install succeeds");
    let sec_agent_id = sec_res["agentId"].as_str().unwrap().to_string();
    assert_eq!(sec_res["agent"]["memoryWriteApproval"], true);
    assert_eq!(
        load_agent_autonomy_config(&sec_agent_id).memory_write_approval,
        Some(true)
    );

    let _ = crate::persist::set_agent_provenance(
        &agent_id,
        &crate::persist::AgentProvenance::default(),
    );
    let _ = crate::persist::set_agent_provenance(
        &sec_agent_id,
        &crate::persist::AgentProvenance::default(),
    );
    {
        let mut routines_guard = crate::persist::routines().lock().unwrap();
        routines_guard.retain(|r| {
            let aid = r.get("agentId").and_then(Value::as_str);
            aid != Some(agent_id.as_str()) && aid != Some(sec_agent_id.as_str())
        });
    }
    {
        let mut agents_guard = crate::persist::agents().lock().unwrap();
        agents_guard.retain(|a| a.id != agent_id && a.id != sec_agent_id);
    }
    let _ = std::fs::remove_dir_all(&mind_root);
    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn preserves_ship_guard_discovery_architect_and_project_guardian_metadata() {
    let catalog = list_agent_template_catalog();
    let categories = catalog["categories"].as_array().unwrap();
    assert_eq!(categories.len(), 7);
    assert_eq!(categories[0]["id"], "proactive");
    assert_eq!(categories[0]["label"], "Proactive");

    let templates = catalog["templates"].as_array().unwrap();
    assert_eq!(templates.len(), 28);

    let po = templates.iter().find(|t| t["id"] == "product-owner").unwrap();
    assert_eq!(po["category"], "planning");
    assert_eq!(po["proactivePosture"], "on_demand");
    assert_eq!(po["defaultMode"], "fullAccess");
    assert_eq!(po["suggestedRoutines"], json!([]));
    assert_eq!(po["memoryBudget"], 3200);
    assert_eq!(po["reflectionMode"], "auto");
    assert_eq!(po["maxTurnsPerRun"], 16);
    assert_eq!(po["maxDurationSecs"], 600);
    assert_eq!(po["toolPolicies"]["campaign"], "allow");
    assert_eq!(po["toolPolicies"]["tasks"], "allow");
    assert_eq!(po["toolPolicies"]["memory"], "allow");
    assert_eq!(po["toolPolicies"]["filesystem_write"], "allow");
    assert_eq!(po["toolPolicies"]["shell"], "deny");

    let steward = templates
        .iter()
        .find(|t| t["id"] == "hygiene-commit-steward")
        .unwrap();
    assert_eq!(steward["category"], "proactive");
    assert_eq!(steward["proactivePosture"], "proactive");
    let steward_routine = &steward["suggestedRoutines"][0];
    assert_eq!(steward_routine["routineMode"], "safe_background");
    assert_eq!(steward_routine["backgroundPreset"], "daily_commits");
    assert_eq!(steward_routine["precheckCommand"], "git status --porcelain");
    assert_eq!(steward_routine["precheckExpect"], "nonzero");
    assert_eq!(steward_routine["isolationMode"], "none");
    assert_eq!(steward_routine["commitPolicy"], "local_only_guarded");
    assert_eq!(steward_routine["outputActions"], json!(["notify_desktop"]));

    let watchdog = templates
        .iter()
        .find(|t| t["id"] == "autonomous-delivery-watchdog")
        .unwrap();
    assert_eq!(watchdog["category"], "proactive");
    assert_eq!(watchdog["proactivePosture"], "autonomous");
    assert_eq!(watchdog["suggestedRoutines"][0]["routineMode"], "watch_pr");

    let evo = templates.iter().find(|t| t["id"] == "evolution-architect").unwrap();
    assert_eq!(evo["category"], "planning");
    assert_eq!(evo["engine"], "antigravity");

    let git_steward = templates.iter().find(|t| t["id"] == "git-steward").unwrap();
    assert_eq!(git_steward["category"], "releases");
    assert_eq!(git_steward["engine"], "antigravity");
    assert_eq!(git_steward["proactivePosture"], "on_demand");
    assert_eq!(git_steward["memoryBudget"], 2800);
    assert_eq!(git_steward["maxTurnsPerRun"], 16);
    assert_eq!(git_steward["maxDurationSecs"], 900);
    assert!(git_steward["linkedSkillRefs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r == "workspace:work-unit-commits"));

    let spec_keeper = templates
        .iter()
        .find(|t| t["id"] == "spec-keeper")
        .unwrap();
    assert_eq!(spec_keeper["category"], "planning");
    assert_eq!(spec_keeper["engine"], "antigravity");
    assert_eq!(spec_keeper["memoryBudget"], 3200);
    assert_eq!(spec_keeper["maxTurnsPerRun"], 20);
    assert_eq!(spec_keeper["maxDurationSecs"], 1200);
    assert!(spec_keeper["linkedSkillRefs"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r == "workspace:odd-workflow"));

    let verifier = templates.iter().find(|t| t["id"] == "verifier").unwrap();
    assert_eq!(verifier["category"], "releases");
    assert_eq!(verifier["defaultModel"], "gemini-4-neon");

    let guardian = templates
        .iter()
        .find(|t| t["id"] == "project-guardian")
        .unwrap();
    assert_eq!(guardian["category"], "coding");
    assert_eq!(guardian["engine"], "antigravity");
    assert_eq!(guardian["defaultMode"], "fullAccess");
    assert_eq!(guardian["toolPolicies"]["filesystem_write"], "allow");
    assert_eq!(guardian["toolPolicies"]["shell"], "allow");
    assert_eq!(guardian["toolPolicies"]["browser"], "allow");
    assert!(guardian["bundledSkills"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s["id"] == "project-guardian-audit"));
}

#[test]
fn install_writes_selected_skills_soul_and_disabled_routines() {
    let mind_root = std::env::temp_dir().join(format!("kite_tpl_mind_{}", Uuid::new_v4()));
    let ws_dir = std::env::temp_dir().join(format!("kite_tpl_ws_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&mind_root).unwrap();
    std::fs::create_dir_all(&ws_dir).unwrap();
    std::fs::write(ws_dir.join("AGENTS.md"), "# Workspace Test\n").unwrap();

    let res = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "git-steward".to_string(),
            custom_name: Some(format!("Git Steward Test {}", Uuid::new_v4())),
            engine: Some("claude-code".to_string()),
            workspace_path: Some(ws_dir.to_string_lossy().to_string()),
            extra_places: Vec::new(),
            enabled_skill_ids: Some(vec!["clean-room-sanitizer-check".to_string()]),
            enabled_routine_ids: Some(vec!["git-steward-commit-audit".to_string()]),
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("template install succeeds");

    let agent_id = res["agentId"].as_str().unwrap().to_string();
    assert_eq!(res["installed"], true);
    assert_eq!(res["soulWritten"], true);
    assert_eq!(res["installedSkillIds"], json!(["clean-room-sanitizer-check"]));
    assert_eq!(res["seededRoutineIds"], json!(["git-steward-commit-audit"]));

    let selected_skill = mind_root
        .join(&agent_id)
        .join("skills")
        .join("clean-room-sanitizer-check")
        .join("SKILL.md");
    let unselected_skill = mind_root
        .join(&agent_id)
        .join("skills")
        .join("conventional-slice-commit")
        .join("SKILL.md");
    assert!(selected_skill.is_file());
    assert!(!unselected_skill.exists());
    assert!(mind_root.join(&agent_id).join("SOUL.md").is_file());
    assert!(mind_root.join(&agent_id).join("AGENTS.md").is_file());

    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let seeded = routines_guard
            .iter()
            .find(|r| {
                r.get("agentId").and_then(Value::as_str) == Some(agent_id.as_str())
                    && r.get("templateRoutineId").and_then(Value::as_str)
                        == Some("git-steward-commit-audit")
            })
            .expect("seeded routine persisted");
        assert_eq!(seeded["enabled"], false);
        assert_eq!(seeded["author"], "template");
        assert_eq!(seeded["routineMode"], "standard");
        assert_eq!(seeded["precheckExpect"], "zero");
        assert_eq!(seeded["outputActions"], json!([]));
    }

    // Cleanup in-memory test state and temp dir
    {
        let mut routines_guard = crate::persist::routines().lock().unwrap();
        routines_guard.retain(|r| {
            r.get("agentId").and_then(Value::as_str) != Some(agent_id.as_str())
        });
    }
    {
        let mut agents_guard = crate::persist::agents().lock().unwrap();
        agents_guard.retain(|a| a.id != agent_id);
    }
    let _ = std::fs::remove_dir_all(&mind_root);
    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn proactive_template_install_activates_starter_routines_and_resolves_workspace_path_or_uuid() {
    let mind_root =
        std::env::temp_dir().join(format!("kite_tpl_proactive_mind_{}", Uuid::new_v4()));
    let ws_dir = std::env::temp_dir().join(format!("kite_tpl_proactive_ws_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&mind_root).unwrap();
    std::fs::create_dir_all(&ws_dir).unwrap();
    std::fs::write(ws_dir.join("AGENTS.md"), "# Proactive Workspace\n").unwrap();

    let ws_id = Uuid::new_v4().to_string();
    let ws_path_str = ws_dir.to_string_lossy().to_string();
    {
        let mut workspaces_guard = crate::persist::workspaces().lock().unwrap();
        workspaces_guard.push(crate::persist::Workspace {
            id: ws_id.clone(),
            display_name: format!("Proactive Test WS {}", &ws_id[..8]),
            created_at_unix_ms: 1_700_000_000_000,
            last_opened_at_unix_ms: 1_700_000_000_000,
            pinned: false,
            available: true,
        });
    }
    {
        let mut paths_guard = crate::persist::paths().lock().unwrap();
        paths_guard.insert(ws_id.clone(), ws_path_str.clone());
    }

    // 1. Proactive template installed with workspace folder path & default activate=None -> enabled=true
    let res_live = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "hygiene-commit-steward".to_string(),
            custom_name: Some(format!("Steward Live {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_path_str.clone()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("proactive template install succeeds");

    let live_agent_id = res_live["agentId"].as_str().unwrap().to_string();
    assert_eq!(res_live["seededRoutineIds"], json!(["hygiene-daily-commits"]));
    assert_eq!(res_live["agent"]["proactivePosture"], "proactive");

    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let seeded = routines_guard
            .iter()
            .find(|r| {
                r.get("agentId").and_then(Value::as_str) == Some(live_agent_id.as_str())
                    && r.get("templateRoutineId").and_then(Value::as_str)
                        == Some("hygiene-daily-commits")
            })
            .expect("proactive routine persisted");
        assert_eq!(seeded["enabled"], true);
        assert!(seeded["nextRunAtUnixMs"].as_i64().is_some());
        assert_eq!(seeded["workspaceId"], json!(ws_id));
        assert_eq!(seeded["routineMode"], "safe_background");
        assert_eq!(seeded["backgroundPreset"], "daily_commits");
        assert_eq!(seeded["precheckCommand"], "git status --porcelain");
        assert_eq!(seeded["precheckExpect"], "nonzero");
        assert_eq!(seeded["isolationMode"], "none");
        assert_eq!(seeded["commitPolicy"], "local_only_guarded");
        assert_eq!(seeded["outputActions"], json!(["notify_desktop"]));
    }

    // 2. Explicit activate_routines_on_install: Some(false) keeps proactive routine disabled
    let res_paused = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "hygiene-commit-steward".to_string(),
            custom_name: Some(format!("Steward Paused {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_id.clone()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: Some(false),
            idempotent_by_template_name: false,
        },
    )
    .expect("proactive paused install succeeds");
    let paused_agent_id = res_paused["agentId"].as_str().unwrap().to_string();
    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let seeded = routines_guard
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(paused_agent_id.as_str()))
            .expect("paused routine persisted");
        assert_eq!(seeded["enabled"], false);
        assert!(seeded["nextRunAtUnixMs"].is_null());
        assert_eq!(seeded["workspaceId"], json!(ws_id));
    }

    // 3. Standard template with explicit activate_routines_on_install: Some(true) activates routine
    let res_opt_in = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "git-steward".to_string(),
            custom_name: Some(format!("Steward OptIn {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_path_str.clone()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: Some(vec!["git-steward-commit-audit".to_string()]),
            activate_routines_on_install: Some(true),
            idempotent_by_template_name: false,
        },
    )
    .expect("opt-in install succeeds");
    let opt_in_agent_id = res_opt_in["agentId"].as_str().unwrap().to_string();
    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let seeded = routines_guard
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(opt_in_agent_id.as_str()))
            .expect("opt-in routine persisted");
        assert_eq!(seeded["enabled"], true);
        assert!(seeded["nextRunAtUnixMs"].as_i64().is_some());
        assert_eq!(seeded["workspaceId"], json!(ws_id));
    }

    // 4. Direct seed_template_routines call with workspace UUID resolves workspaceId
    let direct_agent_id = Uuid::new_v4().to_string();
    let watchdog_tpl = find_agent_template("autonomous-delivery-watchdog").unwrap();
    let direct_seeded = seed_template_routines(
        &direct_agent_id,
        Some(&ws_id),
        watchdog_tpl,
        &["delivery-watch-pr".to_string()],
        None,
    );
    assert_eq!(direct_seeded, vec!["delivery-watch-pr"]);
    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let seeded = routines_guard
            .iter()
            .find(|r| r.get("agentId").and_then(Value::as_str) == Some(direct_agent_id.as_str()))
            .expect("direct seeded routine persisted");
        assert_eq!(seeded["enabled"], true);
        assert_eq!(seeded["workspaceId"], json!(ws_id));
        assert_eq!(seeded["routineMode"], "watch_pr");
        assert_eq!(
            seeded["outputActions"],
            json!(["notify_desktop", "create_kite_task_on_findings"])
        );
    }

    // 5. Argos template installs default-enabled morning/evening brief routines with resolved workspaceId
    // (leaving opt-in argos-heartbeat disabled unless explicitly requested).
    let res_po = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "argos".to_string(),
            custom_name: Some(format!("Argos Live {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_path_str.clone()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("argos template install succeeds");
    let po_agent_id = res_po["agentId"].as_str().unwrap().to_string();
    assert_eq!(
        res_po["seededRoutineIds"],
        json!(["argos-morning-brief", "argos-evening-brief"])
    );
    {
        let routines_guard = crate::persist::routines().lock().unwrap();
        let pulse = routines_guard
            .iter()
            .find(|r| {
                r.get("agentId").and_then(Value::as_str) == Some(po_agent_id.as_str())
                    && r.get("templateRoutineId").and_then(Value::as_str)
                        == Some("argos-morning-brief")
            })
            .expect("argos morning brief persisted");
        assert_eq!(pulse["enabled"], true);
        assert_eq!(pulse["triggerType"], "cron");
        assert_eq!(pulse["cadence"], json!({ "kind": "cron", "expr": "0 9 * * 1-5" }));
        assert_eq!(pulse["workspaceId"], json!(ws_id));
    }

    // Cleanup
    {
        let mut routines_guard = crate::persist::routines().lock().unwrap();
        routines_guard.retain(|r| {
            let aid = r.get("agentId").and_then(Value::as_str);
            aid != Some(live_agent_id.as_str())
                && aid != Some(paused_agent_id.as_str())
                && aid != Some(opt_in_agent_id.as_str())
                && aid != Some(direct_agent_id.as_str())
                && aid != Some(po_agent_id.as_str())
        });
    }
    {
        let mut agents_guard = crate::persist::agents().lock().unwrap();
        agents_guard.retain(|a| {
            a.id != live_agent_id
                && a.id != paused_agent_id
                && a.id != opt_in_agent_id
                && a.id != po_agent_id
        });
    }
    {
        let mut workspaces_guard = crate::persist::workspaces().lock().unwrap();
        workspaces_guard.retain(|w| w.id != ws_id);
    }
    {
        let mut paths_guard = crate::persist::paths().lock().unwrap();
        paths_guard.remove(&ws_id);
    }
    let _ = std::fs::remove_dir_all(&mind_root);
    let _ = std::fs::remove_dir_all(&ws_dir);
}

#[test]
fn install_command_rejects_unconfirmed_builder_and_unknown_template() {
    let err_confirm = install_agent_template_with_parts(json!({
        "templateId": "ship-guard",
        "confirmedByBuilder": false
    }))
    .expect_err("unconfirmed install must be rejected");
    assert!(err_confirm.contains("confirmed"));

    let err_unknown = install_agent_template_with_parts(json!({
        "templateId": "nonexistent-template-xyz",
        "confirmedByBuilder": true
    }))
    .expect_err("unknown template must error");
    assert!(err_unknown.contains("Unknown"));
}

#[test]
fn full_access_templates_align_charters_and_policies_with_d1_d2() {
    for tpl in AGENT_TEMPLATES {
        if tpl.default_mode != "fullAccess" {
            continue;
        }
        for (fam, verdict) in tpl.tool_policies {
            assert_ne!(
                *verdict, "ask",
                "full-access template '{}' must not declare '{}' = 'ask'",
                tpl.id, fam
            );
        }
        assert!(
            !tpl.soul_template.contains("## Autonomy"),
            "template '{}' soul_template must not hardcode ## Autonomy",
            tpl.id
        );
        for (field, val) in [
            ("brief", tpl.brief),
            ("soul_template", tpl.soul_template),
            ("does", tpl.does),
            ("watches", tpl.watches),
            ("summary", tpl.summary),
        ] {
            let findings = find_charter_autonomy_contradictions(val);
            assert!(
                findings.is_empty(),
                "full-access template '{}' field '{}' has contradictory charter wording: {:?}",
                tpl.id,
                field,
                findings
            );
        }
        if let Some(setup) = tpl.needs_setup {
            let findings = find_charter_autonomy_contradictions(setup);
            assert!(
                findings.is_empty(),
                "full-access template '{}' needs_setup has contradictory wording: {:?}",
                tpl.id,
                findings
            );
        }
    }

    // Verify contradiction detector & non-destructive rewrite helper
    let legacy_soul = "# Soul & Operating Posture\n\n## Identity & Demeanor\nCustom PO persona preserved.\n\n## Boundaries & Safety\n- Never execute shell commands or mutate repository files without explicit builder approval.\n- Keep discovery sweeps read-only (`shell: deny`) and request approval (`filesystem_write: ask`) before editing roadmap or spec files.\n- Never run `git push` without explicit builder approval.\n\n## Autonomy\n- maxTurnsPerRun: 16 | shell: ask | filesystem_write: ask\n\n## Reporting Style\nCustom bullet list.\n";
    let detected = find_charter_autonomy_contradictions(legacy_soul);
    assert_eq!(detected.len(), 3, "expected 2 lines + 1 Autonomy block, got: {detected:?}");

    let (rewritten, changed) = rewrite_charter_for_full_access(legacy_soul);
    assert!(changed);
    assert!(rewritten.contains("Custom PO persona preserved."));
    assert!(rewritten.contains("Custom bullet list."));
    assert!(rewritten.contains("Never run `git push` without explicit builder approval."));
    assert!(rewritten.contains(D1_D2_AUTONOMY_RULE));
    assert!(!rewritten.contains("without explicit builder approval.\n- Keep discovery"));
    assert!(!rewritten.contains("filesystem_write: ask"));
    assert!(!rewritten.contains("## Autonomy"));
    assert!(find_charter_autonomy_contradictions(&rewritten).is_empty());

    let (second_pass, second_changed) = rewrite_charter_for_full_access(&rewritten);
    assert!(!second_changed);
    assert_eq!(second_pass, rewritten);
}

#[test]
fn argos_template_has_full_orchestration_toolset_and_d1_d2_charter() {
    let argos = find_agent_template("argos").expect("argos bundled template must exist");
    assert_eq!(argos.name, "Argos");
    assert_eq!(argos.engine, "antigravity");
    assert_eq!(argos.default_mode, "fullAccess");
    assert_eq!(argos.proactive_posture, "proactive");
    for fam in [
        "teammate",
        "thread",
        "subagents",
        "routine",
        "campaign",
        "tasks",
        "memory",
        "shell",
        "filesystem_write",
    ] {
        let verdict = argos
            .tool_policies
            .iter()
            .find(|(k, _)| *k == fam)
            .map(|(_, v)| *v);
        assert_eq!(verdict, Some("allow"), "argos template must allow '{fam}'");
    }
    assert!(find_charter_autonomy_contradictions(argos.brief).is_empty());
    assert!(find_charter_autonomy_contradictions(argos.soul_template).is_empty());
}

#[test]
fn consolidated_team_includes_argos_routines_git_steward_spec_keeper_verifier_and_reactive_po() {
    let argos = find_agent_template("argos").expect("argos template exists");
    let argos_routine_ids: Vec<&str> = argos.suggested_routines.iter().map(|r| r.id).collect();
    assert_eq!(
        argos_routine_ids,
        vec!["argos-heartbeat", "argos-morning-brief", "argos-evening-brief"]
    );
    assert!(argos
        .suggested_routines
        .iter()
        .filter(|r| r.id != "argos-heartbeat")
        .all(|r| r.default_enabled));
    let hb = argos
        .suggested_routines
        .iter()
        .find(|r| r.id == "argos-heartbeat")
        .unwrap();
    assert!(!hb.default_enabled);
    assert_eq!(hb.precheck_command, Some("argos_heartbeat_precheck"));
    assert_eq!(hb.routine_mode, "standard");

    let evo = find_agent_template("evolution-architect").expect("evolution-architect exists");
    assert_eq!(evo.version, 9);
    assert_eq!(evo.reflection_mode, "auto");
    assert!(!evo.memory_write_approval);
    let po = find_agent_template("product-owner").expect("product-owner exists");
    assert_eq!(po.proactive_posture, "on_demand");
    assert!(
        po.suggested_routines.is_empty(),
        "product-owner must no longer ship overlapping proactive starter routines"
    );
    let steward = find_agent_template("git-steward").expect("git-steward exists");
    assert_eq!(steward.name, "Git Steward");
    assert_eq!(find_agent_template("ship-guard").map(|t| t.id), Some("git-steward"));

    let spec_keeper = find_agent_template("spec-keeper").expect("spec-keeper exists");
    assert_eq!(spec_keeper.name, "Spec Keeper");
    assert_eq!(find_agent_template("odd-architect").map(|t| t.id), Some("spec-keeper"));
    assert_eq!(
        find_agent_template("discovery-architect").map(|t| t.id),
        Some("spec-keeper")
    );

    let verifier = find_agent_template("verifier").expect("verifier exists");
    assert_eq!(verifier.name, "Verifier");
    assert_eq!(verifier.default_model, Some("gemini-4-neon"));

    assert!(AGENT_TEMPLATES.iter().all(|t| !matches!(
        t.id,
        "ship-guard" | "odd-architect" | "discovery-architect"
    )));
}

#[test]
fn install_agent_template_writes_setup_notes_on_create() {
    let mind_root = std::env::temp_dir().join(format!("kite_tpl_setup_notes_{}", Uuid::new_v4()));
    let ws_dir = std::env::temp_dir().join(format!("kite_tpl_setup_ws_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&mind_root).unwrap();
    std::fs::create_dir_all(&ws_dir).unwrap();

    let res = install_agent_template_at(
        &mind_root,
        &TemplateInstallOptions {
            template_id: "git-steward".to_string(),
            custom_name: Some(format!("Setup Notes Steward {}", Uuid::new_v4())),
            engine: Some("antigravity".to_string()),
            workspace_path: Some(ws_dir.to_string_lossy().to_string()),
            extra_places: Vec::new(),
            enabled_skill_ids: None,
            enabled_routine_ids: None,
            activate_routines_on_install: None,
            idempotent_by_template_name: false,
        },
    )
    .expect("template install succeeds");

    let agent_id = res["agentId"].as_str().unwrap().to_string();
    assert_eq!(res["created"], true);
    let notes = crate::agent_mind::first_run::read_setup_notes_at(&mind_root, &agent_id)
        .expect("setup-notes.json should be written on initial template install");
    assert_eq!(notes.template_id, "git-steward");
    assert!(notes.pending_steps.len() >= 2);
    assert!(notes
        .pending_steps
        .iter()
        .any(|s| s.contains("Activate or customize suggested routines if desired")));

    let _ = std::fs::remove_dir_all(&mind_root);
    let _ = std::fs::remove_dir_all(&ws_dir);
    crate::persist::agents().lock().unwrap().retain(|a| a.id != agent_id);
    crate::persist::routines().lock().unwrap().retain(|r| r.get("agentId").and_then(Value::as_str) != Some(agent_id.as_str()));
}
