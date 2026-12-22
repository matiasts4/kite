//! Isolated unit tests for `kite-ctx::harness` using `tempfile::TempDir` exclusively.
//! Never touches the real user home directory.

use std::fs;
use std::path::Path;

use rusqlite::Connection;
use serde_json::{json, Value};
use tempfile::TempDir;

use crate::economy_config::{EnvFactsMode, FoldMode, LoopGuardLevel, ToolPruneMode};
use crate::harness::adapters::{
    detect_installed_hosts, host_has_kite_hooks, host_has_kite_memory_mcp, host_mcp_config_path,
};
use crate::harness::backup::{
    apply_harness, list_backups, rollback_backup, validate_path_within_root,
};
use crate::harness::cutover::{
    detect_external_memory_db, execute_memory_cutover, preflight_external_memory_cutover,
};
use crate::harness::doctor::{format_harness_doctor_text, run_harness_doctor};
use crate::harness::planner::plan_harness;
use crate::harness::profiles::apply_harness_profile;
use crate::harness::rules::{
    managed_rule_modules, render_antigravity_rule, render_cursor_rule, total_managed_rule_bytes,
    upsert_all_managed_blocks, HOST_RULE_OVER_BUDGET_BYTES, HOST_RULE_WARNING_BYTES,
};
use crate::harness::types::{
    HarnessComponent, HarnessHost, HarnessOptions, HarnessProfile, PlanActionKind,
};
use crate::ContextEngine;

fn seed_all_eight_host_dirs(home: &Path) {
    fs::create_dir_all(home.join(".gemini").join("config").join("rules")).unwrap();
    fs::create_dir_all(home.join(".claude")).unwrap();
    fs::create_dir_all(home.join(".config").join("opencode")).unwrap();
    fs::create_dir_all(home.join(".cursor").join("rules")).unwrap();
    fs::create_dir_all(home.join(".codex")).unwrap();
    fs::write(
        home.join(".gemini").join("settings.json"),
        serde_json::to_string_pretty(&json!({
            "theme": "dark",
            "mcpServers": {
                "user-tool": { "command": "npx", "args": ["-y", "user-tool"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::create_dir_all(home.join(".copilot")).unwrap();
    fs::create_dir_all(home.join(".grok")).unwrap();
}

#[test]
fn managed_rule_modules_fit_budget_and_preserve_user_text() {
    let total = total_managed_rule_bytes();
    assert!(
        total > 5_000 && total < 10_500,
        "expected ~8.5 KB compact rule total, got {total} B"
    );
    assert!(total < HOST_RULE_WARNING_BYTES);

    let modules = managed_rule_modules();
    assert_eq!(modules.len(), 3);
    assert!(
        modules[0].body.contains("singular `mem_judge`"),
        "memory rule must recommend singular mem_judge"
    );
    assert!(
        modules[0].body.contains("Avoid `mem_judge_many`"),
        "memory rule must warn against mem_judge_many over tool proxies"
    );
    assert!(render_antigravity_rule(&modules[0]).starts_with("---\ntrigger: always_on\n---"));
    assert!(render_cursor_rule(&modules[1]).contains("alwaysApply: true"));

    let existing = "# My Custom Rules\n\nKeep TypeScript strict.\n";
    let merged_once = upsert_all_managed_blocks(existing);
    assert!(merged_once.contains("# My Custom Rules"));
    assert!(merged_once.contains("Keep TypeScript strict."));
    assert!(merged_once.contains("<!-- kite-harness:memory:start -->"));
    assert!(merged_once.contains("<!-- kite-harness:odd:start -->"));
    assert!(merged_once.contains("<!-- kite-harness:ctx:start -->"));

    let merged_twice = upsert_all_managed_blocks(&merged_once);
    assert_eq!(
        merged_once, merged_twice,
        "delimited rule block upsert must be idempotent"
    );
}

#[test]
fn host_component_and_profile_parsing_roundtrip() {
    assert_eq!(HarnessHost::all().len(), 8);
    for &host in HarnessHost::all() {
        assert_eq!(HarnessHost::parse(host.as_str()).unwrap(), host);
        assert!(!host.display_name().is_empty());
    }
    assert_eq!(HarnessHost::parse("agy").unwrap(), HarnessHost::Antigravity);
    assert_eq!(
        HarnessHost::parse("claude-code").unwrap(),
        HarnessHost::Claude
    );
    assert_eq!(
        HarnessHost::parse("github-copilot").unwrap(),
        HarnessHost::Copilot
    );
    assert!(HarnessHost::parse("nonexistent-host").is_err());

    for &comp in HarnessComponent::all() {
        assert_eq!(HarnessComponent::parse(comp.as_str()).unwrap(), comp);
    }

    assert_eq!(
        HarnessProfile::parse("economic").unwrap(),
        HarnessProfile::Economic
    );
    assert_eq!(
        HarnessProfile::parse("balanced").unwrap(),
        HarnessProfile::Balanced
    );
    assert_eq!(
        HarnessProfile::parse("deep-audit").unwrap(),
        HarnessProfile::DeepAudit
    );
    assert_eq!(
        HarnessProfile::parse("deep_audit").unwrap(),
        HarnessProfile::DeepAudit
    );
}

#[test]
fn all_eight_host_adapters_create_preserve_user_content_and_stay_idempotent() {
    let temp_home = TempDir::new().unwrap();
    let temp_kite = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = temp_kite.path();

    seed_all_eight_host_dirs(home);

    // Seed user-authored files across hosts that MUST be preserved.
    fs::write(
        home.join(".claude").join("CLAUDE.md"),
        "# User Claude Notes\n\nPrefer concise diffs.\n",
    )
    .unwrap();
    let agents_local = home
        .join(".config")
        .join("opencode")
        .join("AGENTS.local.md");
    fs::write(&agents_local, "Personal local override\n").unwrap();
    fs::write(
        home.join(".codex").join("config.toml"),
        "model = \"gpt-5\"\n\n[mcp_servers.custom]\ncommand = \"node\"\nargs = [\"server.js\"]\n",
    )
    .unwrap();

    let detected = detect_installed_hosts(home);
    assert_eq!(detected.len(), 8, "all 8 seeded hosts should be detected");

    let opts = HarnessOptions {
        include_permission_guardrails: true,
        ..HarnessOptions::default()
    };

    // Dry-run plan must NOT mutate disk.
    let dry_plan = plan_harness(home, &opts).unwrap();
    assert!(dry_plan.has_changes);
    assert!(dry_plan.create_count > 0);
    assert!(!home.join(".claude.json").exists());

    // Apply atomically with backup.
    let applied = apply_harness(home, kite_home, &opts).unwrap();
    assert!(applied.backup_id.is_some());
    assert!(applied.applied_count > 0);

    // Verify every host has kite-memory MCP and hooks installed.
    for &host in HarnessHost::all() {
        assert!(
            host_has_kite_memory_mcp(host, home),
            "{} should have kite-memory MCP wired",
            host.display_name()
        );
        assert!(
            host_has_kite_hooks(host, home),
            "{} should have hooks installed",
            host.display_name()
        );
    }

    // Verify user content & conventions preserved.
    let claude_md = fs::read_to_string(home.join(".claude").join("CLAUDE.md")).unwrap();
    assert!(claude_md.contains("# User Claude Notes"));
    assert!(claude_md.contains("<!-- kite-harness:memory:start -->"));

    let claude_settings: Value =
        serde_json::from_str(&fs::read_to_string(home.join(".claude").join("settings.json")).unwrap())
            .unwrap();
    let deny_list = claude_settings["permissions"]["deny"].as_array().unwrap();
    assert!(deny_list.iter().any(|v| v.as_str() == Some("Read(.env)")));

    let opencode_plugin = fs::read_to_string(
        home.join(".config")
            .join("opencode")
            .join("plugins")
            .join("kite-harness.ts"),
    )
    .unwrap();
    assert!(opencode_plugin.contains("windowsHide: true"));
    assert_eq!(
        fs::read_to_string(&agents_local).unwrap(),
        "Personal local override\n"
    );

    let codex_toml = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert!(codex_toml.contains("model = \"gpt-5\""));
    assert!(codex_toml.contains("[mcp_servers.custom]"));
    assert!(codex_toml.contains("[mcp_servers.kite-memory]"));

    let gemini_settings: Value = serde_json::from_str(
        &fs::read_to_string(home.join(".gemini").join("settings.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(gemini_settings["theme"], "dark");
    assert!(gemini_settings["mcpServers"]["user-tool"].is_object());
    assert!(gemini_settings["mcpServers"]["kite-memory"].is_object());

    // Re-running plan must be a 100% no-op (idempotent).
    let second_plan = plan_harness(home, &opts).unwrap();
    assert!(
        !second_plan.has_changes,
        "second plan should have zero changes; got actions: {:?}",
        second_plan
            .actions
            .iter()
            .filter(|a| a.kind != PlanActionKind::Skip)
            .map(|a| (&a.path, a.kind))
            .collect::<Vec<_>>()
    );

    // Also verify Streamable-HTTP URL wiring across standard JSON, OpenCode, and Codex TOML.
    let http_opts = HarnessOptions {
        hosts: vec![
            HarnessHost::Claude,
            HarnessHost::OpenCode,
            HarnessHost::Codex,
        ],
        components: vec![HarnessComponent::MemoryMcp],
        memory_http_url: Some("https://node.example.com/mcp/memory".to_string()),
        memory_http_token: Some("tok-secret-test".to_string()),
        ..HarnessOptions::default()
    };
    let http_apply = apply_harness(home, kite_home, &http_opts).unwrap();
    assert_eq!(http_apply.updated_count, 3);

    let claude_json: Value =
        serde_json::from_str(&fs::read_to_string(home.join(".claude.json")).unwrap()).unwrap();
    assert_eq!(
        claude_json["mcpServers"]["kite-memory"]["type"],
        Value::String("http".to_string())
    );
    assert_eq!(
        claude_json["mcpServers"]["kite-memory"]["url"],
        Value::String("https://node.example.com/mcp/memory".to_string())
    );

    let opencode_json: Value = serde_json::from_str(
        &fs::read_to_string(home.join(".config").join("opencode").join("opencode.json")).unwrap(),
    )
    .unwrap();
    assert_eq!(opencode_json["mcp"]["kite-memory"]["type"], "remote");

    let codex_http_toml = fs::read_to_string(home.join(".codex").join("config.toml")).unwrap();
    assert!(codex_http_toml.contains("url = \"https://node.example.com/mcp/memory\""));
    assert!(codex_http_toml.contains("Authorization = \"Bearer tok-secret-test\""));
}

#[test]
fn rule_budget_detects_warning_and_over_budget_thresholds() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let rules_dir = home.join(".gemini").join("config").join("rules");
    fs::create_dir_all(&rules_dir).unwrap();

    // Add a 20 KB user rule file -> with ~8.5 KB Kite rules total exceeds 24 KiB warning cap.
    fs::write(rules_dir.join("user-large.md"), "x".repeat(20_000)).unwrap();

    let plan_warn = plan_harness(home, &HarnessOptions::default()).unwrap();
    let agy_budget = plan_warn
        .rule_budgets
        .iter()
        .find(|b| b.host == HarnessHost::Antigravity)
        .unwrap();
    assert!(agy_budget.total_bytes > HOST_RULE_WARNING_BYTES);
    assert!(agy_budget.warning);
    assert!(!agy_budget.over_budget);

    // Push past 40 KiB over-budget cap.
    fs::write(rules_dir.join("user-huge.md"), "y".repeat(25_000)).unwrap();
    let plan_over = plan_harness(home, &HarnessOptions::default()).unwrap();
    let agy_over = plan_over
        .rule_budgets
        .iter()
        .find(|b| b.host == HarnessHost::Antigravity)
        .unwrap();
    assert!(agy_over.total_bytes > HOST_RULE_OVER_BUDGET_BYTES);
    assert!(agy_over.over_budget);

    let engine = ContextEngine::open_in_memory().unwrap();
    let doc = run_harness_doctor(&engine, home, home);
    let budget_check = doc
        .checks
        .iter()
        .find(|c| c.name == "always_on_rule_budget")
        .unwrap();
    assert_eq!(budget_check.status, "fail");
    assert!(!doc.ok);
}

#[test]
fn atomic_backup_and_lossless_rollback_restores_overwritten_and_deletes_created() {
    let temp_home = TempDir::new().unwrap();
    let temp_kite = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = temp_kite.path();

    let agy_cfg_dir = home.join(".gemini").join("config");
    let rules_dir = agy_cfg_dir.join("rules");
    fs::create_dir_all(&rules_dir).unwrap();

    let mcp_path = agy_cfg_dir.join("mcp_config.json");
    let original_mcp = serde_json::to_string_pretty(&json!({
        "mcpServers": {
            "engram": { "command": "engram", "args": ["mcp"] },
            "context7": { "command": "npx", "args": ["-y", "@upstash/context7-mcp"] }
        }
    }))
    .unwrap();
    fs::write(&mcp_path, &original_mcp).unwrap();

    let legacy_rule = rules_dir.join("gentle-ai-02-engram-protocol.md");
    let original_legacy_rule = "# Legacy External Memory Rule\nDo not lose on rollback.\n";
    fs::write(&legacy_rule, original_legacy_rule).unwrap();

    let persona_rule = rules_dir.join("gentle-ai-01-persona.md");
    fs::write(&persona_rule, "# User Persona\nStay warm.\n").unwrap();

    let opts = HarnessOptions {
        hosts: vec![HarnessHost::Antigravity],
        replace_external_memory: true,
        ..HarnessOptions::default()
    };

    let apply_rep = apply_harness(home, kite_home, &opts).unwrap();
    let backup_id = apply_rep.backup_id.clone().expect("backup_id must exist");
    assert!(apply_rep.disabled_count >= 1);

    // After apply: legacy MCP & legacy rule disabled; kite-memory & kite rules created; persona untouched.
    let updated_mcp: Value =
        serde_json::from_str(&fs::read_to_string(&mcp_path).unwrap()).unwrap();
    assert!(updated_mcp["mcpServers"].get("engram").is_none());
    assert!(updated_mcp["mcpServers"].get("context7").is_some());
    assert!(updated_mcp["mcpServers"].get("kite-memory").is_some());
    assert!(!legacy_rule.exists());
    assert!(rules_dir.join("kite-01-memory.md").is_file());
    assert!(persona_rule.is_file());

    let backups = list_backups(kite_home).unwrap();
    assert_eq!(backups.len(), 1);
    assert_eq!(backups[0].backup_id, backup_id);

    // Rollback must restore mcp_config.json + legacy rule byte-for-byte and remove newly created Kite files.
    let rb = rollback_backup(kite_home, &backup_id).unwrap();
    assert!(rb.restored_files.len() >= 2);
    assert!(rb.removed_files.len() >= 3);

    assert_eq!(fs::read_to_string(&mcp_path).unwrap(), original_mcp);
    assert_eq!(
        fs::read_to_string(&legacy_rule).unwrap(),
        original_legacy_rule
    );
    assert!(!rules_dir.join("kite-01-memory.md").exists());
    assert!(!rules_dir.join("kite-02-odd.md").exists());
    assert!(!rules_dir.join("kite-03-ctx.md").exists());
    assert!(persona_rule.is_file());
}

#[test]
fn symlink_escape_and_path_traversal_are_rejected() {
    let temp_home = TempDir::new().unwrap();
    let temp_outside = TempDir::new().unwrap();
    let temp_kite = TempDir::new().unwrap();
    let home = temp_home.path();
    let outside = temp_outside.path();

    // Unconditional traversal & outside-root rejection across all OSes.
    assert!(validate_path_within_root(home, &outside.join("evil.json")).is_err());
    assert!(
        validate_path_within_root(home, &home.join(".claude").join("..").join("..").join("x"))
            .is_err()
    );

    // Real symlink escape check when OS permits symlink creation.
    let outside_file = outside.join("target.json");
    fs::write(&outside_file, "{\"untouched\":true}").unwrap();

    let agy_dir = home.join(".gemini").join("config");
    fs::create_dir_all(&agy_dir).unwrap();
    let link_path = agy_dir.join("mcp_config.json");

    #[cfg(unix)]
    let link_res = std::os::unix::fs::symlink(&outside_file, &link_path);
    #[cfg(windows)]
    let link_res = std::os::windows::fs::symlink_file(&outside_file, &link_path);

    if link_res.is_ok() {
        assert!(validate_path_within_root(home, &link_path).is_err());
        let opts = HarnessOptions {
            hosts: vec![HarnessHost::Antigravity],
            ..HarnessOptions::default()
        };
        let err = apply_harness(home, temp_kite.path(), &opts);
        assert!(err.is_err(), "apply_harness must refuse symlinked target");
        assert_eq!(
            fs::read_to_string(&outside_file).unwrap(),
            "{\"untouched\":true}",
            "outside symlink target must remain untouched"
        );
        // Zero other files should have been created either (pre-validation abort).
        assert!(!agy_dir.join("rules").join("kite-01-memory.md").exists());
    }
}

#[test]
fn harness_profiles_update_economy_config_presets() {
    let engine = ContextEngine::open_in_memory().unwrap();

    let eco = apply_harness_profile(&engine, HarnessProfile::Economic, None).unwrap();
    assert_eq!(eco.profile, HarnessProfile::Economic);
    assert_eq!(eco.resolved_config.loop_guard_level, LoopGuardLevel::Aggressive);
    assert_eq!(eco.resolved_config.verbosity_level, 1);
    assert_eq!(eco.resolved_config.image_rescale_max_dim, 1024);

    let deep = apply_harness_profile(&engine, HarnessProfile::DeepAudit, Some("repo-alpha"))
        .unwrap();
    assert_eq!(deep.scope, "repo-alpha");
    assert_eq!(
        deep.resolved_config.loop_guard_level,
        LoopGuardLevel::Conservative
    );
    assert_eq!(deep.resolved_config.env_facts, EnvFactsMode::On);
    assert_eq!(deep.resolved_config.tool_prune, ToolPruneMode::Propose);
    assert_eq!(deep.resolved_config.fold_mode, FoldMode::Off);
    assert!(!deep.resolved_config.reasoning_drop);
    assert!(deep.recommended_options.include_permission_guardrails);

    let bal = apply_harness_profile(&engine, HarnessProfile::Balanced, Some("repo-alpha")).unwrap();
    assert_eq!(bal.resolved_config.loop_guard_level, LoopGuardLevel::Default);
    assert_eq!(bal.resolved_config.verbosity_level, 2);
}

#[test]
fn external_sqlite_cutover_preflight_execute_and_rollback() {
    let temp_home = TempDir::new().unwrap();
    let temp_kite = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = temp_kite.path();

    // Seed fake Antigravity & Claude configs with legacy external memory MCP.
    fs::create_dir_all(home.join(".gemini").join("config")).unwrap();
    fs::create_dir_all(home.join(".claude")).unwrap();
    let agy_mcp = host_mcp_config_path(HarnessHost::Antigravity, home);
    fs::write(
        &agy_mcp,
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": { "command": "engram", "args": ["mcp"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    let claude_mcp = host_mcp_config_path(HarnessHost::Claude, home);
    fs::write(
        &claude_mcp,
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": { "command": "engram", "args": ["mcp"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    // Create a synthetic external SQLite memory database under fake home.
    let ext_dir = home.join(".engram");
    fs::create_dir_all(&ext_dir).unwrap();
    let ext_db = ext_dir.join("engram.db");
    {
        let conn = Connection::open(&ext_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE observations (
                id INTEGER PRIMARY KEY,
                project TEXT,
                type TEXT,
                topic_key TEXT,
                title TEXT,
                content TEXT,
                created_at INTEGER,
                updated_at INTEGER
             );
             CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                project TEXT,
                summary TEXT,
                started_at INTEGER,
                ended_at INTEGER
             );
             CREATE TABLE memory_relations (
                source_id INTEGER,
                target_id INTEGER,
                relation TEXT,
                reason TEXT,
                confidence REAL,
                judgment_status TEXT
             );
             CREATE TABLE user_prompts (
                id INTEGER PRIMARY KEY,
                project TEXT,
                content TEXT
             );
             INSERT INTO observations VALUES
                (1, 'alpha-repo', 'decision', 'arch/db', 'Use SQLite WAL', 'WAL avoids lock timeouts across hosts', 1700000000, 1700000100),
                (2, 'alpha-repo', 'bugfix', 'fix/wal', 'Fix busy timeout', 'Set 5s busy_timeout on all connections', 1700000200, 1700000300),
                (3, 'beta-repo', 'pattern', 'ui/tokens', 'Use semantic tokens', 'Never use arbitrary pixel radii', 1700000400, 1700000500);
             INSERT INTO sessions VALUES
                ('s1', 'alpha-repo', 'Implemented WAL configuration', 1700000000, 1700000300);
             INSERT INTO memory_relations VALUES
                (2, 1, 'related', 'Both address WAL concurrency', 0.9, 'confirmed');
             INSERT INTO user_prompts VALUES
                (1, 'alpha-repo', 'Configure SQLite WAL safely');",
        )
        .unwrap();
    }

    assert_eq!(detect_external_memory_db(home), Some(ext_db.clone()));

    // Preflight must be strictly read-only and report accurate counts.
    let pre = preflight_external_memory_cutover(home, None).unwrap();
    assert!(pre.db_exists);
    assert_eq!(pre.discovered_projects, vec!["alpha-repo", "beta-repo"]);
    assert_eq!(pre.observation_count, 3);
    assert_eq!(pre.session_count, 1);
    assert_eq!(pre.relation_count, 1);
    assert_eq!(pre.prompt_count, 1);
    assert!(pre.harness_plan.has_changes);

    // Execute full cutover.
    let engine = ContextEngine::open_in_memory().unwrap();
    let report = execute_memory_cutover(
        &engine,
        home,
        &kite_home,
        None,
        None,
        &HarnessOptions::default(),
    )
    .unwrap();

    assert_eq!(report.imported_observations, 3);
    assert_eq!(report.imported_sessions, 1);
    assert_eq!(report.imported_relations, 1);
    assert_eq!(report.verified_observation_count, 3);
    assert_eq!(report.imported_projects, vec!["alpha-repo", "beta-repo"]);

    let backup_id = report.backup_id.clone().expect("cutover must create backup");
    let agy_after: Value = serde_json::from_str(&fs::read_to_string(&agy_mcp).unwrap()).unwrap();
    assert!(agy_after["mcpServers"].get("engram").is_none());
    assert!(agy_after["mcpServers"].get("kite-memory").is_some());

    // 1-command rollback restores legacy external MCPs without losing imported Kite observations.
    rollback_backup(kite_home, &backup_id).unwrap();
    let agy_restored: Value = serde_json::from_str(&fs::read_to_string(&agy_mcp).unwrap()).unwrap();
    assert!(agy_restored["mcpServers"].get("engram").is_some());
    assert!(agy_restored["mcpServers"].get("kite-memory").is_none());
    assert_eq!(
        engine
            .project_memory()
            .get_project_stats("alpha-repo", crate::store::now_unix_secs())
            .unwrap()
            .active_count,
        2
    );
}

#[test]
fn harness_doctor_is_read_only_and_reports_split_brain_then_healthy() {
    let temp_home = TempDir::new().unwrap();
    let temp_ws = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let agy_cfg = home.join(".gemini").join("config");
    fs::create_dir_all(&agy_cfg).unwrap();
    fs::write(
        agy_cfg.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": { "command": "engram", "args": ["mcp"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let engine = ContextEngine::open_in_memory().unwrap();
    let before = run_harness_doctor(&engine, home, temp_ws.path());
    assert!(before.ok); // warnings don't fail doctor
    assert_eq!(before.checks.len(), 6);
    assert_eq!(
        before
            .checks
            .iter()
            .find(|c| c.name == "kite_memory_mcp_wired")
            .unwrap()
            .status,
        "warn"
    );
    assert_eq!(
        before
            .checks
            .iter()
            .find(|c| c.name == "split_brain_external_memory")
            .unwrap()
            .status,
        "warn"
    );
    assert!(!kite_home.exists(), "doctor must be strictly read-only");
    assert!(format_harness_doctor_text(&before).contains("kite harness doctor"));

    // Apply harness with cutover -> doctor should report all 6 checks OK.
    let opts = HarnessOptions {
        replace_external_memory: true,
        ..HarnessOptions::default()
    };
    apply_harness(home, &kite_home, &opts).unwrap();

    let after = run_harness_doctor(&engine, home, temp_ws.path());
    assert!(after.ok);
    for check in &after.checks {
        assert_eq!(
            check.status, "ok",
            "expected check '{}' to be ok, got '{}' ({})",
            check.name, check.status, check.detail
        );
    }
}

#[test]
fn codex_toml_cutover_preserves_array_of_tables_after_removed_mcp_section() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let codex_dir = home.join(".codex");
    fs::create_dir_all(&codex_dir).unwrap();
    let codex_toml = codex_dir.join("config.toml");
    fs::write(
        &codex_toml,
        r#"model = "gpt-5"

[mcp_servers.engram]
command = "engram"
args = ["mcp"]

[[projects]]
path = "/work/kite"
trust_level = "trusted"

[[projects]]
path = "/work/other"
trust_level = "trusted"
"#,
    )
    .unwrap();

    let opts = HarnessOptions {
        hosts: vec![HarnessHost::Codex],
        replace_external_memory: true,
        ..HarnessOptions::default()
    };
    apply_harness(home, &kite_home, &opts).unwrap();

    let updated = fs::read_to_string(&codex_toml).unwrap();
    assert!(
        !updated.contains("[mcp_servers.engram]"),
        "legacy engram MCP section must be removed"
    );
    assert!(
        updated.contains("[mcp_servers.kite-memory]"),
        "kite-memory MCP section must be installed"
    );
    assert!(
        updated.contains("[[projects]]"),
        "array-of-tables [[projects]] header immediately after removed MCP section must be preserved"
    );
    assert!(updated.contains("path = \"/work/kite\""));
    assert!(updated.contains("path = \"/work/other\""));
    assert!(updated.contains("trust_level = \"trusted\""));
}

#[test]
fn harness_doctor_ignores_soft_deleted_overdue_observations() {
    let temp_home = TempDir::new().unwrap();
    let temp_ws = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let agy_cfg = home.join(".gemini").join("config");
    fs::create_dir_all(&agy_cfg).unwrap();
    fs::write(agy_cfg.join("mcp_config.json"), "{}\n").unwrap();

    let opts = HarnessOptions {
        replace_external_memory: true,
        ..HarnessOptions::default()
    };
    apply_harness(home, &kite_home, &opts).unwrap();

    let engine = ContextEngine::open_in_memory().unwrap();
    let pm = engine.project_memory();

    // Create two overdue / needs_review observations and soft-delete both of them
    let obs1 = pm
        .save_observation(crate::project_memory::SaveObservationInput {
            project_key: "kite".to_string(),
            scope: "project".to_string(),
            obs_type: "config".to_string(),
            topic_key: Some("doc/deleted-needs-review".to_string()),
            title: "Deleted Needs Review".to_string(),
            content: "Should not trigger doctor warning once deleted".to_string(),
            source_kind: "manual".to_string(),
            source_ref: String::new(),
            source_agent: None,
            session_id: None,
            pinned: false,
            status: Some("needs_review".to_string()),
        })
        .unwrap()
        .observation;
    let obs2 = pm
        .save_observation(crate::project_memory::SaveObservationInput {
            project_key: "kite".to_string(),
            scope: "project".to_string(),
            obs_type: "config".to_string(),
            topic_key: Some("doc/deleted-overdue".to_string()),
            title: "Deleted Overdue".to_string(),
            content: "Overdue review_after but soft-deleted".to_string(),
            source_kind: "manual".to_string(),
            source_ref: String::new(),
            source_agent: None,
            session_id: None,
            pinned: false,
            status: None,
        })
        .unwrap()
        .observation;

    // Set review_after in the past for obs2, then soft-delete both
    let past_ts = crate::store::now_unix_secs() - 3600;
    engine
        .store()
        .with_conn(|conn| {
            conn.execute(
                "UPDATE pm_observations SET review_after = ?1 WHERE id = ?2",
                rusqlite::params![past_ts, obs2.id],
            )?;
            Ok(())
        })
        .unwrap();
    pm.soft_delete_observation(obs1.id, Some("kite")).unwrap();
    pm.soft_delete_observation(obs2.id, Some("kite")).unwrap();

    let report = run_harness_doctor(&engine, home, temp_ws.path());
    let db_check = report
        .checks
        .iter()
        .find(|c| c.name == "memory_db_health")
        .unwrap();
    assert_eq!(
        db_check.status, "ok",
        "soft-deleted overdue observations must not trigger memory_db_health warning: {}",
        db_check.detail
    );
    assert!(
        db_check
            .detail
            .contains("0 active observation(s), 0 pending judgments, 0 review due"),
        "unexpected memory_db_health detail: {}",
        db_check.detail
    );
}

#[test]
fn external_memory_cutover_imports_null_and_empty_project_rows_alongside_named_projects() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let agy_cfg = home.join(".gemini").join("config");
    fs::create_dir_all(&agy_cfg).unwrap();
    fs::write(
        agy_cfg.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": { "command": "engram", "args": ["mcp"] }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let ext_dir = home.join(".engram");
    fs::create_dir_all(&ext_dir).unwrap();
    let ext_db = ext_dir.join("engram.db");
    {
        let conn = rusqlite::Connection::open(&ext_db).unwrap();
        conn.execute_batch(
            "CREATE TABLE observations (
                id INTEGER PRIMARY KEY,
                project TEXT,
                type TEXT,
                title TEXT,
                content TEXT,
                created_at INTEGER,
                deleted_at INTEGER
            );
            CREATE TABLE sessions (
                id TEXT PRIMARY KEY,
                project TEXT,
                summary TEXT,
                started_at INTEGER
            );
            INSERT INTO observations (id, project, type, title, content, created_at, deleted_at) VALUES
                (1, 'alpha-repo', 'decision', 'Alpha Note 1', 'Named project decision 1', 1700000000, NULL),
                (2, 'alpha-repo', 'lesson', 'Alpha Note 2', 'Named project lesson 2', 1700000001, NULL),
                (3, NULL, 'decision', 'Unattributed Null Note', 'Observation with NULL project', 1700000002, NULL),
                (4, '   ', 'pattern', 'Unattributed Blank Note', 'Observation with blank project', 1700000003, NULL);
            INSERT INTO sessions (id, project, summary, started_at) VALUES
                ('s-alpha', 'alpha-repo', 'Alpha session', 1700000000),
                ('s-null', NULL, 'Unattributed session', 1700000005);",
        )
        .unwrap();
    }

    let engine = ContextEngine::open_in_memory().unwrap();
    let report = execute_memory_cutover(
        &engine,
        home,
        &kite_home,
        None,
        None,
        &HarnessOptions::default(),
    )
    .unwrap();

    assert_eq!(report.imported_observations, 4);
    assert_eq!(report.verified_observation_count, 4);
    assert_eq!(report.imported_sessions, 2);
    assert_eq!(
        report.imported_projects,
        vec!["alpha-repo", "default-workspace"]
    );

    let now = crate::store::now_unix_secs();
    assert_eq!(
        engine
            .project_memory()
            .get_project_stats("alpha-repo", now)
            .unwrap()
            .active_count,
        2
    );
    assert_eq!(
        engine
            .project_memory()
            .get_project_stats("default-workspace", now)
            .unwrap()
            .active_count,
        2
    );
}

#[test]
fn antigravity_proxy_wrapped_external_memory_plugin_and_hooks_disable_and_rollback() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let plugin_dir = home
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("legacy-ext-mem");
    fs::create_dir_all(&plugin_dir).unwrap();
    let plugin_mcp = plugin_dir.join("mcp_config.json");
    let plugin_hooks = plugin_dir.join("hooks.json");
    fs::write(
        &plugin_mcp,
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": {
                    "command": "C:\\Users\\PC\\AppData\\Roaming\\Kite Code\\bin\\kite.exe",
                    "args": ["mcp-proxy", "--name", "ext_engram", "--", "engram.exe", "mcp"]
                }
            }
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(&plugin_hooks, r#"{"SessionStart":[{"command":"echo legacy"}]}"#).unwrap();

    let opts = HarnessOptions {
        hosts: vec![HarnessHost::Antigravity],
        replace_external_memory: true,
        ..HarnessOptions::default()
    };
    let applied = apply_harness(home, &kite_home, &opts).unwrap();
    let backup_id = applied.backup_id.expect("backup created");

    let mcp_after: Value = serde_json::from_str(&fs::read_to_string(&plugin_mcp).unwrap()).unwrap();
    assert!(mcp_after["mcpServers"].get("engram").is_none());
    assert!(!plugin_hooks.exists(), "legacy plugin hooks.json should be archived/disabled");

    rollback_backup(&kite_home, &backup_id).unwrap();
    let mcp_restored: Value = serde_json::from_str(&fs::read_to_string(&plugin_mcp).unwrap()).unwrap();
    assert!(mcp_restored["mcpServers"].get("engram").is_some());
    assert!(plugin_hooks.exists(), "rollback must restore plugin hooks.json");
}

#[test]
fn antigravity_strips_duplicate_kite_gemini_md_and_disables_duplicate_plugins_with_rollback() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let gemini_dir = home.join(".gemini");
    let rules_dir = gemini_dir.join("config").join("rules");
    let kite_ctx_plugin = gemini_dir.join("config").join("plugins").join("kite-ctx");
    let kite_dispatch_plugin = gemini_dir.join("config").join("plugins").join("kite-dispatch");
    fs::create_dir_all(&rules_dir).unwrap();
    fs::create_dir_all(kite_ctx_plugin.join("rules")).unwrap();
    fs::create_dir_all(kite_dispatch_plugin.join("rules")).unwrap();

    let orig_gemini_md = concat!(
        "<!-- CODEGRAPH_START -->\nUse CodeGraph first.\n<!-- CODEGRAPH_END -->\n\n",
        "User personal note: keep replies concise.\n\n",
        "<!-- kite-harness:memory:start -->\ndup mem\n<!-- kite-harness:memory:end -->\n\n",
        "<!-- kite-harness:odd:start -->\ndup odd\n<!-- kite-harness:odd:end -->\n\n",
        "<!-- kite-harness:ctx:start -->\ndup ctx\n<!-- kite-harness:ctx:end -->\n\n",
        "<!-- kite-ctx:start -->\nlegacy ctx\n<!-- kite-ctx:end -->\n\n",
        "<!-- kite-dispatch:start -->\nlegacy dispatch\n<!-- kite-dispatch:end -->\n"
    );
    let gemini_md_path = gemini_dir.join("GEMINI.md");
    fs::write(&gemini_md_path, orig_gemini_md).unwrap();
    fs::write(
        kite_ctx_plugin.join("hooks.json"),
        r#"{"kite-ctx":{"SessionStart":[]}}"#,
    )
    .unwrap();
    fs::write(kite_ctx_plugin.join("rules").join("AGENTS.md"), "# dup ctx\n").unwrap();
    fs::write(
        kite_dispatch_plugin.join("rules").join("AGENTS.md"),
        "# dup dispatch\n",
    )
    .unwrap();

    let opts = HarnessOptions {
        hosts: vec![HarnessHost::Antigravity],
        ..HarnessOptions::default()
    };
    let applied = apply_harness(home, &kite_home, &opts).unwrap();
    let backup_id = applied.backup_id.expect("backup created");

    let gemini_after = fs::read_to_string(&gemini_md_path).unwrap();
    assert!(gemini_after.contains("<!-- CODEGRAPH_START -->"));
    assert!(gemini_after.contains("Use CodeGraph first."));
    assert!(gemini_after.contains("User personal note: keep replies concise."));
    assert!(!gemini_after.contains("kite-harness:memory:start"));
    assert!(!gemini_after.contains("kite-harness:odd:start"));
    assert!(!gemini_after.contains("kite-harness:ctx:start"));
    assert!(!gemini_after.contains("kite-ctx:start"));
    assert!(!gemini_after.contains("kite-dispatch:start"));

    assert!(!kite_ctx_plugin.join("hooks.json").exists());
    assert!(!kite_ctx_plugin.join("rules").join("AGENTS.md").exists());
    assert!(
        kite_dispatch_plugin.join("rules").join("AGENTS.md").exists(),
        "plugins/kite-dispatch/rules/AGENTS.md must remain as the single canonical dispatch rule copy"
    );

    // Idempotent re-plan has zero pending changes even with Gemini host also present.
    let replan = plan_harness(
        home,
        &HarnessOptions {
            hosts: vec![HarnessHost::Antigravity, HarnessHost::Gemini],
            ..HarnessOptions::default()
        },
    )
    .unwrap();
    let gemini_md_actions: Vec<_> = replan
        .actions
        .iter()
        .filter(|a| a.path.ends_with("GEMINI.md") && a.kind != PlanActionKind::Skip)
        .collect();
    assert!(
        gemini_md_actions.is_empty(),
        "GEMINI.md must not be re-written when Antigravity manages config/rules: {gemini_md_actions:?}"
    );

    // Rollback restores original GEMINI.md and duplicate plugin files cleanly.
    rollback_backup(&kite_home, &backup_id).unwrap();
    assert_eq!(fs::read_to_string(&gemini_md_path).unwrap(), orig_gemini_md);
    assert!(kite_ctx_plugin.join("hooks.json").is_file());
    assert!(kite_ctx_plugin.join("rules").join("AGENTS.md").is_file());
    assert!(kite_dispatch_plugin.join("rules").join("AGENTS.md").is_file());
}

#[test]
fn antigravity_gemini_md_only_kite_blocks_becomes_clean_empty() {
    let temp_home = TempDir::new().unwrap();
    let home = temp_home.path();
    let kite_home = home.join(".kite");

    let gemini_dir = home.join(".gemini");
    fs::create_dir_all(gemini_dir.join("config").join("rules")).unwrap();
    let gemini_md_path = gemini_dir.join("GEMINI.md");
    fs::write(
        &gemini_md_path,
        "<!-- kite-harness:memory:start -->\ndup\n<!-- kite-harness:memory:end -->\n\n<!-- kite-ctx:start -->\ndup\n<!-- kite-ctx:end -->\n",
    )
    .unwrap();

    apply_harness(
        home,
        &kite_home,
        &HarnessOptions {
            hosts: vec![HarnessHost::Antigravity],
            ..HarnessOptions::default()
        },
    )
    .unwrap();
    assert_eq!(fs::read_to_string(&gemini_md_path).unwrap(), "");
}
