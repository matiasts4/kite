use super::*;

#[test]
fn parses_command_ignores_unknown_fields_and_missing_file_starts_nothing() {
    let role = parse_role("command: codex\ndescription: Review\nextra: ignore\n\nLook carefully.\n").unwrap();
    assert_eq!(role.command, "codex");
    assert_eq!(role.description.as_deref(), Some("Review"));
    assert_eq!(role.body, "Look carefully.");
    assert!(parse_role("description: no command\n\nbody").is_err());

    let dir = std::env::temp_dir().join(format!("kite-dispatch-role-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    assert!(load_role(&dir, "missing").is_err());
    assert!(load_role(&dir, "../reviewer").is_err());
    let sample = ensure_sample_role(&dir).unwrap();
    assert!(sample.exists());
    let loaded = load_role(&dir, SAMPLE_ROLE_NAME).unwrap();
    assert_eq!(loaded.command, "auto");

    let rdir = roles_dir(&dir);
    let legacy_sample = "command: codex\ndescription: Review a task and report findings.\n\nReview the task. Report defects, risks, and a recommendation.\n";
    fs::write(rdir.join("review.md"), legacy_sample).unwrap();
    fs::write(rdir.join("reviewer.md"), legacy_sample).unwrap();
    assert_eq!(load_role(&dir, "review").unwrap().command, "auto");
    assert_eq!(load_role(&dir, "reviewer").unwrap().command, "auto");
    ensure_sample_role(&dir).unwrap();
    let on_disk = fs::read_to_string(rdir.join("reviewer.md")).unwrap();
    assert!(on_disk.starts_with("command: auto"), "on_disk={on_disk}");

    let browser_role = load_role(&dir, BROWSER_ROLE_NAME).unwrap();
    assert_eq!(browser_role.command, "auto");
    assert!(browser_role.body.contains("kite_browser"));
    assert!(browser_role.body.contains("availableRecipes"));

    let android_role = load_role(&dir, ANDROID_ROLE_NAME).unwrap();
    assert_eq!(android_role.command, "auto");
    assert!(android_role.body.contains("kite_android"));
    assert!(android_role.body.contains("availableRecipes"));
    assert!(android_role.body.contains("hostFacts"));

    for legacy in [
        LEGACY_BROWSER_ROLE_V1,
        LEGACY_BROWSER_ROLE_V2,
        LEGACY_BROWSER_ROLE_V3,
        LEGACY_BROWSER_ROLE_V4,
        LEGACY_BROWSER_ROLE_V5,
        LEGACY_BROWSER_ROLE_V6,
    ] {
        fs::write(rdir.join("browser.md"), legacy).unwrap();
        ensure_sample_role(&dir).unwrap();
        let upgraded = fs::read_to_string(rdir.join("browser.md")).unwrap();
        assert!(upgraded.contains("availableRecipes"), "expected upgraded browser role");
        assert!(upgraded.contains("hostFacts"));
        assert!(upgraded.contains("floating bottom Stop button"));
        assert!(upgraded.contains("surface_id"));
        assert!(upgraded.contains("new_tab: true"));
        assert!(upgraded.contains("automatically reuses your thread's existing tab"));
        assert!(upgraded.contains("interactive_only"));
        assert!(upgraded.contains("viewport_only"));
        assert!(upgraded.contains("emulate"));
        assert!(upgraded.contains("storage"));
        assert!(upgraded.contains("metrics"));
        assert!(upgraded.contains("navigationError"));
        assert!(upgraded.contains("parallel multi-agent fan-outs"));
        assert!(upgraded.contains("on-demand wake"));
        assert!(upgraded.contains("Call `close` on disposable tabs"));
    }

    let custom_browser = "command: auto\ndescription: Custom browser checks.\n\nKeep my custom steps.\n";
    fs::write(rdir.join("browser.md"), custom_browser).unwrap();
    ensure_sample_role(&dir).unwrap();
    let preserved = fs::read_to_string(rdir.join("browser.md")).unwrap();
    assert_eq!(preserved, custom_browser);

    let _ = fs::remove_dir_all(&dir);
}

#[test]
fn builtin_role_catalog_has_16_roles_aliases_overrides_and_archetype_inference() {
    let all = list_builtin_roles();
    assert_eq!(all.len(), 16);

    let expected_slugs = [
        "tracker", "researcher", "architect", "analyst", "hunter", "frontend", "backend",
        "debugger", "refactorer", "tester", "docs", "sentinel", "security", "perf", "scout",
        "watcher",
    ];
    for slug in expected_slugs {
        let found = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
        assert_eq!(found.slug, slug);
    }

    assert_eq!(find_builtin_role("  EXPLORER ").map(|r| r.slug), Some("tracker"));
    assert_eq!(find_builtin_role("planner").map(|r| r.slug), Some("architect"));
    assert_eq!(find_builtin_role("builder").map(|r| r.slug), Some("hunter"));
    assert_eq!(find_builtin_role("rust").map(|r| r.slug), Some("backend"));
    assert_eq!(find_builtin_role("verifier").map(|r| r.slug), Some("sentinel"));
    assert_eq!(find_builtin_role("appsec").map(|r| r.slug), Some("security"));
    assert_eq!(find_builtin_role("browser-qa").map(|r| r.slug), Some("scout"));
    assert_eq!(find_builtin_role("monitor").map(|r| r.slug), Some("watcher"));
    assert_eq!(find_builtin_role("nonexistent-role"), None);

    for spec in all {
        assert_eq!(
            crate::dispatch::mcp::tool_subset_for_role(spec.slug).is_some(),
            spec.read_only,
            "mcp::tool_subset_for_role must stay in sync with BUILTIN_ROLES read_only for {}",
            spec.slug
        );
        for alias in spec.aliases {
            assert_eq!(
                crate::dispatch::mcp::tool_subset_for_role(alias).is_some(),
                spec.read_only,
                "mcp::tool_subset_for_role must stay in sync with BUILTIN_ROLES alias {alias}"
            );
        }
    }
    assert!(is_read_only_role("tracker"));
    assert!(is_read_only_role("sentinel"));
    assert!(is_read_only_role("watcher"));
    assert!(is_read_only_role("reviewer"));
    assert!(is_read_only_role("review"));
    assert!(is_read_only_role("read-only"));
    assert!(!is_read_only_role("hunter"));
    assert!(!is_read_only_role("scout"));

    assert_eq!(infer_pack_archetype_for_role(Some("explorer"), "w1", None), "tracker");
    assert_eq!(infer_pack_archetype_for_role(Some("backend"), "w2", None), "hunter");
    assert_eq!(infer_pack_archetype_for_role(Some("security"), "w3", None), "sentinel");
    assert_eq!(infer_pack_archetype_for_role(Some("ui-qa"), "w4", None), "scout");
    assert_eq!(infer_pack_archetype_for_role(None, "worker-9", Some("monitor")), "watcher");
    assert_eq!(infer_pack_archetype_for_role(None, "custom-migrator", None), "hunter");

    let cfg = std::env::temp_dir().join(format!(
        "kite-builtin-override-cfg-{}",
        uuid::Uuid::new_v4().simple()
    ));
    let ws = std::env::temp_dir().join(format!(
        "kite-builtin-override-ws-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(roles_dir(&cfg)).unwrap();
    fs::create_dir_all(workspace_agents_dir(&ws)).unwrap();

    match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
        Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
            assert_eq!(rf.command, "auto");
            assert_eq!(rf.effort.as_deref(), Some("low"));
            assert!(rf.body.contains("Tracker"));
        }
        other => panic!("expected built-in MarkdownRole, got {other:?}"),
    }

    assert!(matches!(
        resolve_role_target(Some(&cfg), Some(&ws), "browser"),
        Some(ResolvedRoleTarget::MarkdownRole(_))
    ));
    assert!(matches!(
        resolve_role_target(Some(&cfg), Some(&ws), "reviewer"),
        Some(ResolvedRoleTarget::MarkdownRole(_))
    ));

    fs::write(
        roles_dir(&cfg).join("tracker.md"),
        "command: auto\neffort: medium\n\nConfig custom tracker.\n",
    )
    .unwrap();
    match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
        Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
            assert_eq!(rf.body, "Config custom tracker.");
            assert_eq!(rf.effort.as_deref(), Some("medium"));
        }
        other => panic!("expected config override, got {other:?}"),
    }

    fs::write(
        workspace_agents_dir(&ws).join("tracker.md"),
        "command: grok\neffort: low\n\nWorkspace custom tracker.\n",
    )
    .unwrap();
    match resolve_role_target(Some(&cfg), Some(&ws), "tracker") {
        Some(ResolvedRoleTarget::MarkdownRole(rf)) => {
            assert_eq!(rf.command, "grok");
            assert_eq!(rf.body, "Workspace custom tracker.");
        }
        other => panic!("expected workspace override, got {other:?}"),
    }

    let _ = fs::remove_dir_all(&cfg);
    let _ = fs::remove_dir_all(&ws);
}

#[test]
fn leaf_code_and_lightweight_builtin_roles_use_slim_daemon_tier_and_bounded_effort() {
    for slug in ["hunter", "frontend", "backend", "debugger", "refactorer", "tester"] {
        let role = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
        assert_eq!(role.daemon_tier, "slim", "{slug} must use slim daemon_tier");
        assert_eq!(role.default_effort, "medium", "{slug} must default to medium effort");
    }
    for slug in ["tracker", "researcher", "analyst", "docs", "scout", "watcher"] {
        let role = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
        assert_eq!(role.daemon_tier, "slim", "{slug} must use slim daemon_tier");
        assert_eq!(role.default_effort, "low", "{slug} must default to low effort");
    }
    let parsed = parse_role("command: auto\ndaemon_tier: SLIM\n\nBody.\n").unwrap();
    assert_eq!(parsed.daemon_tier.as_deref(), Some("slim"));
    assert!(format_role_markdown(&parsed).contains("daemon_tier: slim"));
}

#[test]
fn builtin_rust_and_review_roles_forbid_workspace_and_unfiltered_monolith_tests() {
    for slug in ["hunter", "backend", "debugger", "refactorer", "tester", "sentinel", "security", "perf"] {
        let role = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
        assert!(role.instructions.contains("NEVER run `cargo test --workspace`"), "{slug} missing workspace ban");
        assert!(role.instructions.contains("--no-default-features"), "{slug} missing --no-default-features ban");
        assert!(role.instructions.contains("--bin kite-code <module>::"), "{slug} missing --bin kite-code <module>::");
        assert!(role.instructions.contains("cargo check --manifest-path src-tauri/Cargo.toml --bins"), "{slug} missing cargo check");
        if matches!(slug, "hunter" | "backend" | "tester") {
            assert!(role.instructions.contains("CARGO_TARGET_DIR") && role.instructions.contains("vcvars64.bat"), "{slug} missing CARGO_TARGET_DIR/vcvars64.bat ban");
        }
    }
}

#[test]
fn engineering_and_review_roles_enforce_modularity_standard() {
    for slug in ["architect", "hunter", "frontend", "backend", "debugger", "refactorer", "sentinel"] {
        let role = find_builtin_role(slug).unwrap_or_else(|| panic!("missing {slug}"));
        assert!(role.instructions.contains("1,000"), "{slug} missing 1,000-line cap");
        assert!(role.instructions.contains("*_tests.rs"), "{slug} missing *_tests.rs rule");
    }
}

#[test]
fn parses_and_formats_default_node_id_and_aliases() {
    let role = parse_role("command: auto\ndefault_node_id: vps-1\n\nRun remotely.\n").unwrap();
    assert_eq!(role.default_node_id.as_deref(), Some("vps-1"));
    let formatted = format_role_markdown(&role);
    assert!(formatted.contains("default_node_id: vps-1"));
    assert_eq!(parse_role(&formatted).unwrap().default_node_id.as_deref(), Some("vps-1"));

    let host_alias = parse_role("command: auto\nhost:   ubuntu-vps  \n\nBody.\n").unwrap();
    assert_eq!(host_alias.default_node_id.as_deref(), Some("ubuntu-vps"));

    let kebab_alias = parse_role("command: auto\ndefault-node-id: linux-build-02\n\nBody.\n").unwrap();
    assert_eq!(kebab_alias.default_node_id.as_deref(), Some("linux-build-02"));

    let camel_alias = parse_role("command: auto\ndefaultNodeId: mac-arm64\n\nBody.\n").unwrap();
    assert_eq!(camel_alias.default_node_id.as_deref(), Some("mac-arm64"));

    for raw in [
        "command: auto\ndefault_node_id: local\n\nBody.\n",
        "command: auto\nhost: LOCAL\n\nBody.\n",
        "command: auto\ndefault_node_id:   \n\nBody.\n",
        "command: auto\n\nBody.\n",
    ] {
        let parsed = parse_role(raw).unwrap();
        assert_eq!(parsed.default_node_id, None, "expected None for:\n{raw}");
        assert!(!format_role_markdown(&parsed).contains("default_node_id:"));
    }
}
