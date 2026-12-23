//! CLI command dispatcher for `kite harness ...` backed by `kite-ctx::harness`.

use std::io::Write;
use std::path::{Path, PathBuf};

use kite_ctx::harness::{
    apply_harness, apply_harness_profile, execute_memory_cutover, format_harness_doctor_text,
    list_backups, plan_harness, preflight_external_memory_cutover, rollback_backup,
    run_harness_doctor, trim_host_always_on_rules, HarnessComponent, HarnessHost, HarnessOptions,
    HarnessProfile, PlanActionKind, TrimRulesOptions, DEFAULT_MIN_SECTION_BYTES,
    DEFAULT_TRIM_MAX_BYTES,
};
use kite_ctx::{resolve_home_dir, ContextEngine};

pub fn print_harness_usage() {
    println!(
        "\
Usage: kite harness <subcommand> [options]

Subcommands:
  plan [options]                                   Dry-run diff and rule token-budget check across hosts
  apply [options]                                  Backup and atomically apply managed MCP, rules, hooks, and guardrails
  sync [options]                                   Synchronize all detected/selected hosts atomically with backup
  backups [--kite-home <dir>] [--json]             List transactional backup manifests (newest first)
  rollback <backup_id> [--kite-home <dir>] [--json] Restore exact backed-up files and remove newly created files
  profile <economic|balanced|deep-audit> [--project <key>] [--json]
                                                   Apply coordinated economy + harness operating profile
  doctor [--home <dir>] [--cwd <dir>] [--json]     Run read-only multi-host harness & memory health checks
  migrate-memory [--preflight | --apply] [--db <path>] [--project <key>] [options]
                                                   Inspect or execute reversible external SQLite memory cutover
  trim-rules [--host claude|codex|all] [--dry-run] [--max-bytes N] [--json]
                                                   Losslessly externalize oversized inline rule sections with backup

Common options:
  --home <dir>                                     Override user home directory (default: detected home)
  --kite-home <dir>                                Override Kite home directory (default: <home>/.kite)
  --cwd <dir>                                      Override workspace directory (default: current working dir)
  --host <h>                                       Target host (repeatable or comma-separated: antigravity|claude|opencode|cursor|codex|gemini|copilot|grok)
  --component <c>                                  Managed component (repeatable or comma-separated: memory_mcp|always_on_rules|hooks|permission_guardrails)
  --profile <economic|balanced|deep-audit>         Coordinated profile preset (default: balanced)
  --replace-external-memory                        Disable duplicate legacy external memory MCP/rule entries (reversible)
  --guardrails                                     Enable sensitive-file permission guardrails (.env*, keys, SSH)
  --http-url <url>                                 Configure Streamable-HTTP MCP endpoint instead of stdio
  --http-token <token>                             Optional bearer token paired with --http-url
  --kite-bin <path>                                Executable path or name invoked by host configs (default: kite)
  --db <path>                                      Explicit external SQLite database path for migrate-memory
  --json                                           Emit machine-readable JSON output"
    );
}

/// Entry point for `kite harness <subcommand> [options]`.
pub fn run_harness_cli(args: &[String]) -> i32 {
    run_harness_cli_with_engine(None, args)
}

/// Testable entry point accepting an optional pre-opened [`ContextEngine`] to avoid touching
/// global store paths in isolated unit tests.
pub fn run_harness_cli_with_engine(engine_override: Option<&ContextEngine>, args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        print_harness_usage();
        return 2;
    };
    if matches!(sub, "-h" | "--help" | "help") {
        print_harness_usage();
        return 0;
    }

    let rest = &args[1..];
    match sub {
        "plan" => cmd_plan(rest),
        "apply" | "sync" => cmd_apply(rest),
        "backups" => cmd_backups(rest),
        "rollback" => cmd_rollback(rest),
        "profile" => cmd_profile(engine_override, rest),
        "doctor" => cmd_doctor(engine_override, rest),
        "migrate-memory" => cmd_migrate_memory(engine_override, rest),
        "trim-rules" => cmd_trim_rules(rest),
        other => {
            eprintln!("Unknown `kite harness` subcommand: {other}");
            print_harness_usage();
            2
        }
    }
}

#[derive(Default)]
struct ParsedHarnessArgs {
    home: Option<PathBuf>,
    kite_home: Option<PathBuf>,
    cwd: Option<PathBuf>,
    options: HarnessOptions,
    db_path: Option<PathBuf>,
    project: Option<String>,
    preflight: bool,
    apply_cutover: bool,
    dry_run: bool,
    max_bytes: Option<usize>,
    as_json: bool,
    positionals: Vec<String>,
}

impl ParsedHarnessArgs {
    fn resolved_home(&self) -> PathBuf {
        self.home.clone().unwrap_or_else(resolve_home_dir)
    }

    fn resolved_kite_home(&self, home: &Path) -> PathBuf {
        self.kite_home
            .clone()
            .unwrap_or_else(|| home.join(".kite"))
    }

    fn resolved_cwd(&self, home: &Path) -> PathBuf {
        self.cwd.clone().unwrap_or_else(|| {
            std::env::current_dir().unwrap_or_else(|_| home.to_path_buf())
        })
    }
}

fn require_val<'a>(args: &'a [String], i: &mut usize, flag: &str) -> Result<&'a str, i32> {
    *i += 1;
    match args.get(*i) {
        Some(v) => Ok(v.as_str()),
        None => {
            eprintln!("{flag} requires a value");
            Err(2)
        }
    }
}

fn parse_harness_args(args: &[String]) -> Result<ParsedHarnessArgs, i32> {
    let mut parsed = ParsedHarnessArgs::default();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" => {
                print_harness_usage();
                return Err(0);
            }
            "--home" => {
                let v = require_val(args, &mut i, "--home")?;
                parsed.home = Some(PathBuf::from(v));
            }
            "--kite-home" => {
                let v = require_val(args, &mut i, "--kite-home")?;
                parsed.kite_home = Some(PathBuf::from(v));
            }
            "--cwd" => {
                let v = require_val(args, &mut i, "--cwd")?;
                parsed.cwd = Some(PathBuf::from(v));
            }
            "--host" => {
                let v = require_val(args, &mut i, "--host")?;
                for part in v.split(',') {
                    let trimmed = part.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    if trimmed.eq_ignore_ascii_case("all") {
                        parsed.options.hosts.clear();
                        continue;
                    }
                    match HarnessHost::parse(trimmed) {
                        Ok(host) => {
                            if !parsed.options.hosts.contains(&host) {
                                parsed.options.hosts.push(host);
                            }
                        }
                        Err(err) => {
                            eprintln!("{err}");
                            return Err(2);
                        }
                    }
                }
            }
            "--component" => {
                let v = require_val(args, &mut i, "--component")?;
                for part in v.split(',') {
                    let trimmed = part.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    match HarnessComponent::parse(trimmed) {
                        Ok(comp) => {
                            if !parsed.options.components.contains(&comp) {
                                parsed.options.components.push(comp);
                            }
                        }
                        Err(err) => {
                            eprintln!("{err}");
                            return Err(2);
                        }
                    }
                }
            }
            "--profile" => {
                let v = require_val(args, &mut i, "--profile")?;
                match HarnessProfile::parse(v) {
                    Ok(p) => parsed.options.profile = p,
                    Err(err) => {
                        eprintln!("{err}");
                        return Err(2);
                    }
                }
            }
            "--replace-external-memory" => parsed.options.replace_external_memory = true,
            "--guardrails" => parsed.options.include_permission_guardrails = true,
            "--http-url" => {
                let v = require_val(args, &mut i, "--http-url")?;
                parsed.options.memory_http_url = Some(v.to_string());
            }
            "--http-token" => {
                let v = require_val(args, &mut i, "--http-token")?;
                parsed.options.memory_http_token = Some(v.to_string());
            }
            "--kite-bin" => {
                let v = require_val(args, &mut i, "--kite-bin")?;
                parsed.options.kite_bin = v.to_string();
            }
            "--db" => {
                let v = require_val(args, &mut i, "--db")?;
                parsed.db_path = Some(PathBuf::from(v));
            }
            "--project" | "--repo" => {
                let v = require_val(args, &mut i, "--project")?;
                parsed.project = Some(v.to_string());
            }
            "--preflight" => parsed.preflight = true,
            "--apply" => parsed.apply_cutover = true,
            "--dry-run" => parsed.dry_run = true,
            "--max-bytes" => {
                let v = require_val(args, &mut i, "--max-bytes")?;
                match v.parse::<usize>() {
                    Ok(n) if n > 0 => parsed.max_bytes = Some(n),
                    _ => {
                        eprintln!("--max-bytes requires a positive integer");
                        return Err(2);
                    }
                }
            }
            "--json" => parsed.as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return Err(2);
            }
            pos => parsed.positionals.push(pos.to_string()),
        }
        i += 1;
    }
    Ok(parsed)
}

fn emit_json(value: &impl serde::Serialize) -> i32 {
    match serde_json::to_string_pretty(value) {
        Ok(s) => {
            println!("{s}");
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("failed to serialize JSON: {err}");
            1
        }
    }
}

fn with_engine<F>(engine_override: Option<&ContextEngine>, f: F) -> i32
where
    F: FnOnce(&ContextEngine) -> i32,
{
    if let Some(eng) = engine_override {
        return f(eng);
    }
    match ContextEngine::open_default() {
        Ok(eng) => f(&eng),
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            1
        }
    }
}

fn cmd_plan(args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let home = parsed.resolved_home();
    match plan_harness(&home, &parsed.options) {
        Ok(plan) => {
            if parsed.as_json {
                emit_json(&plan)
            } else {
                println!(
                    "kite harness plan [profile={}] hosts={} create={} update={} disable={} skip={}",
                    plan.profile,
                    plan.target_hosts.len(),
                    plan.create_count,
                    plan.update_count,
                    plan.disable_count,
                    plan.skip_count
                );
                for action in &plan.actions {
                    let kind_label = match action.kind {
                        PlanActionKind::Create => "CREATE ",
                        PlanActionKind::Update => "UPDATE ",
                        PlanActionKind::Disable => "DISABLE",
                        PlanActionKind::Skip => "SKIP   ",
                    };
                    println!(
                        "  [{kind_label}] {:<11} {:<20} {} — {}",
                        action.host.as_str(),
                        action.component.as_str(),
                        action.path,
                        action.summary
                    );
                }
                for budget in &plan.rule_budgets {
                    let state = if budget.over_budget {
                        "OVER_BUDGET"
                    } else if budget.warning {
                        "WARN"
                    } else {
                        "OK"
                    };
                    println!(
                        "  rule-budget [{}] {}: {} B (~{} tok across {} file(s))",
                        state,
                        budget.host.display_name(),
                        budget.total_bytes,
                        budget.estimated_tokens,
                        budget.files.len()
                    );
                }
                for w in &plan.warnings {
                    println!("  warning: {w}");
                }
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_apply(args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let home = parsed.resolved_home();
    let kite_home = parsed.resolved_kite_home(&home);
    match apply_harness(&home, &kite_home, &parsed.options) {
        Ok(rep) => {
            if parsed.as_json {
                emit_json(&rep)
            } else {
                println!(
                    "Applied {} action(s) (create={}, update={}, disable={}, skip={}) backup_id={}",
                    rep.applied_count,
                    rep.created_count,
                    rep.updated_count,
                    rep.disabled_count,
                    rep.skipped_count,
                    rep.backup_id.as_deref().unwrap_or("<none>")
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_backups(args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let home = parsed.resolved_home();
    let kite_home = parsed.resolved_kite_home(&home);
    match list_backups(&kite_home) {
        Ok(manifests) => {
            if parsed.as_json {
                emit_json(&manifests)
            } else {
                if manifests.is_empty() {
                    println!("No harness backups found under {}.", kite_home.display());
                } else {
                    for m in manifests {
                        println!(
                            "{}  created={}  profile={}  files={}  reason={}",
                            m.backup_id,
                            m.created_at,
                            m.profile,
                            m.files.len(),
                            m.reason
                        );
                    }
                }
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_rollback(args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let Some(backup_id) = parsed.positionals.first().map(String::as_str) else {
        eprintln!("Usage: kite harness rollback <backup_id> [--kite-home <dir>] [--json]");
        return 2;
    };
    let home = parsed.resolved_home();
    let kite_home = parsed.resolved_kite_home(&home);
    match rollback_backup(&kite_home, backup_id) {
        Ok(rep) => {
            if parsed.as_json {
                emit_json(&rep)
            } else {
                println!(
                    "Rolled back '{}': restored={}, removed={}, skipped={}",
                    rep.backup_id,
                    rep.restored_files.len(),
                    rep.removed_files.len(),
                    rep.skipped_files.len()
                );
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_profile(engine_override: Option<&ContextEngine>, args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let profile = if let Some(pos) = parsed.positionals.first() {
        match HarnessProfile::parse(pos) {
            Ok(p) => p,
            Err(err) => {
                eprintln!("{err}");
                return 2;
            }
        }
    } else {
        parsed.options.profile
    };

    with_engine(engine_override, |engine| {
        match apply_harness_profile(engine, profile, parsed.project.as_deref()) {
            Ok(rep) => {
                if parsed.as_json {
                    emit_json(&rep)
                } else {
                    println!(
                        "Applied harness profile '{}' (scope={}, updated_keys={})",
                        rep.profile,
                        rep.scope,
                        rep.updated_keys.len()
                    );
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    })
}

fn cmd_doctor(engine_override: Option<&ContextEngine>, args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let home = parsed.resolved_home();
    let cwd = parsed.resolved_cwd(&home);
    with_engine(engine_override, |engine| {
        let report = run_harness_doctor(engine, &home, &cwd);
        if parsed.as_json {
            let code = emit_json(&report);
            if code != 0 {
                return code;
            }
        } else {
            println!("{}", format_harness_doctor_text(&report));
        }
        if report.ok { 0 } else { 1 }
    })
}

fn cmd_migrate_memory(engine_override: Option<&ContextEngine>, args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    if parsed.preflight && parsed.apply_cutover {
        eprintln!("Specify either --preflight or --apply, not both.");
        return 2;
    }

    let home = parsed.resolved_home();
    let kite_home = parsed.resolved_kite_home(&home);

    if parsed.apply_cutover {
        with_engine(engine_override, |engine| {
            match execute_memory_cutover(
                engine,
                &home,
                &kite_home,
                parsed.db_path.as_deref(),
                parsed.project.as_deref(),
                &parsed.options,
            ) {
                Ok(rep) => {
                    if parsed.as_json {
                        emit_json(&rep)
                    } else {
                        println!(
                            "Cutover complete from '{}': imported_obs={} (skipped={}), sessions={}, relations={}, verified={}, backup_id={}",
                            rep.db_path,
                            rep.imported_observations,
                            rep.skipped_observations,
                            rep.imported_sessions,
                            rep.imported_relations,
                            rep.verified_observation_count,
                            rep.backup_id.as_deref().unwrap_or("<none>")
                        );
                        0
                    }
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        })
    } else {
        match preflight_external_memory_cutover(&home, parsed.db_path.as_deref()) {
            Ok(pre) => {
                if parsed.as_json {
                    emit_json(&pre)
                } else {
                    println!(
                        "Migration preflight: db={} exists={} bytes={} projects=[{}] obs={} sessions={} relations={} prompts={}",
                        pre.db_path.as_deref().unwrap_or("<none>"),
                        pre.db_exists,
                        pre.db_bytes,
                        pre.discovered_projects.join(", "),
                        pre.observation_count,
                        pre.session_count,
                        pre.relation_count,
                        pre.prompt_count
                    );
                    for w in &pre.warnings {
                        println!("  warning: {w}");
                    }
                    0
                }
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        }
    }
}

fn cmd_trim_rules(args: &[String]) -> i32 {
    let parsed = match parse_harness_args(args) {
        Ok(p) => p,
        Err(code) => return code,
    };
    let home = parsed.resolved_home();
    let kite_home = parsed.resolved_kite_home(&home);
    let opts = TrimRulesOptions {
        hosts: parsed.options.hosts,
        max_bytes: parsed.max_bytes.unwrap_or(DEFAULT_TRIM_MAX_BYTES),
        min_section_bytes: DEFAULT_MIN_SECTION_BYTES,
        dry_run: parsed.dry_run,
    };
    match trim_host_always_on_rules(&home, &kite_home, &opts) {
        Ok(rep) => {
            if parsed.as_json {
                emit_json(&rep)
            } else {
                println!(
                    "kite harness trim-rules (dry_run={}) hosts={} backup_id={}",
                    rep.dry_run,
                    rep.results.len(),
                    rep.backup_id.as_deref().unwrap_or("<none>")
                );
                for r in &rep.results {
                    println!(
                        "  {:<11} {} B -> {} B  deduped={} extracted={}{}",
                        r.host.as_str(),
                        r.bytes_before,
                        r.bytes_after,
                        r.deduped_blocks,
                        r.extracted.len(),
                        r.skipped_reason
                            .as_deref()
                            .map(|s| format!(" ({s})"))
                            .unwrap_or_default()
                    );
                }
                0
            }
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicU64, Ordering};

    use kite_ctx::SaveObservationInput;

    use super::*;

    static HARNESS_TEST_SEQ: AtomicU64 = AtomicU64::new(1);

    struct TestDir(PathBuf);
    impl TestDir {
        fn new(prefix: &str) -> Self {
            let seq = HARNESS_TEST_SEQ.fetch_add(1, Ordering::Relaxed);
            let p = std::env::temp_dir().join(format!(
                "kite-harness-cli-{prefix}-{}-{seq}",
                std::process::id()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn harness_cli_plan_apply_sync_backups_profile_doctor_and_rollback() {
        let dir = TestDir::new("lifecycle");
        let home = dir.path().join("home");
        let kite_home = home.join(".kite");
        let cwd = dir.path().join("repo");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();
        std::fs::create_dir_all(cwd.join(".git")).unwrap();

        let home_str = home.to_string_lossy().into_owned();
        let kite_home_str = kite_home.to_string_lossy().into_owned();
        let cwd_str = cwd.to_string_lossy().into_owned();

        let engine = ContextEngine::open_in_memory().unwrap();

        // 1. Plan (dry-run)
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&[
                    "plan",
                    "--home",
                    &home_str,
                    "--host",
                    "claude,antigravity",
                    "--profile",
                    "balanced",
                    "--guardrails",
                    "--json"
                ])
            ),
            0
        );

        // 2. Apply creates transactional backup
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&[
                    "apply",
                    "--home",
                    &home_str,
                    "--kite-home",
                    &kite_home_str,
                    "--host",
                    "claude",
                    "--host",
                    "antigravity",
                    "--guardrails",
                    "--json"
                ])
            ),
            0
        );

        let backups = list_backups(&kite_home).unwrap();
        assert_eq!(backups.len(), 1);
        let backup_id = backups[0].backup_id.clone();

        // 3. Backups listing + idempotent sync
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["backups", "--kite-home", &kite_home_str, "--json"])
            ),
            0
        );
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&[
                    "sync",
                    "--home",
                    &home_str,
                    "--kite-home",
                    &kite_home_str,
                    "--host",
                    "claude,antigravity",
                    "--guardrails",
                    "--json"
                ])
            ),
            0
        );

        // 4. Profile + doctor
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["profile", "economic", "--json"])
            ),
            0
        );
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["doctor", "--home", &home_str, "--cwd", &cwd_str, "--json"])
            ),
            0
        );

        // 5. Rollback restores clean state
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["rollback", &backup_id, "--kite-home", &kite_home_str, "--json"])
            ),
            0
        );
    }

    #[test]
    fn harness_cli_migrate_memory_preflight_and_apply() {
        let dir = TestDir::new("migrate");
        let home = dir.path().join("home");
        let kite_home = home.join(".kite");
        std::fs::create_dir_all(home.join(".claude")).unwrap();

        // Seed an isolated external SQLite DB using ContextEngine::open
        let ext_db = dir.path().join("external_memory.db");
        {
            let ext_engine = ContextEngine::open(&ext_db).unwrap();
            ext_engine
                .project_memory()
                .save_observation(SaveObservationInput {
                    project_key: "migrated-app".to_string(),
                    scope: "project".to_string(),
                    obs_type: "decision".to_string(),
                    topic_key: Some("architecture/db".to_string()),
                    title: "Legacy SQLite decision".to_string(),
                    content: "Stored in external SQLite DB prior to Kite cutover.".to_string(),
                    source_kind: "manual".to_string(),
                    source_ref: "legacy".to_string(),
                    source_agent: None,
                    session_id: None,
                    pinned: true,
                    status: None,
                })
                .unwrap();
        }

        let home_str = home.to_string_lossy().into_owned();
        let kite_home_str = kite_home.to_string_lossy().into_owned();
        let ext_db_str = ext_db.to_string_lossy().into_owned();

        let target_engine = ContextEngine::open_in_memory().unwrap();

        assert_eq!(
            run_harness_cli_with_engine(
                Some(&target_engine),
                &s(&[
                    "migrate-memory",
                    "--preflight",
                    "--home",
                    &home_str,
                    "--db",
                    &ext_db_str,
                    "--json"
                ])
            ),
            0
        );

        assert_eq!(
            run_harness_cli_with_engine(
                Some(&target_engine),
                &s(&[
                    "migrate-memory",
                    "--apply",
                    "--home",
                    &home_str,
                    "--kite-home",
                    &kite_home_str,
                    "--host",
                    "claude",
                    "--db",
                    &ext_db_str,
                    "--json"
                ])
            ),
            0
        );

        let projects = target_engine.project_memory().list_projects().unwrap();
        assert!(
            projects.iter().any(|p| p.project_key == "migrated-app"),
            "expected migrated-app project in target engine: {projects:?}"
        );
    }

    #[test]
    fn harness_cli_trim_rules_dry_run_apply_and_rollback() {
        let dir = TestDir::new("trim");
        let home = dir.path().join("home");
        let kite_home = home.join(".kite");
        let claude_dir = home.join(".claude");
        std::fs::create_dir_all(&claude_dir).unwrap();
        let rule_path = claude_dir.join("CLAUDE.md");
        let mut content = String::from("# Rules\n\n<!-- kite-harness:memory:start -->\nKeep\n<!-- kite-harness:memory:end -->\n\n## Huge Section\n\n");
        for _ in 0..800 {
            content.push_str("Oversized inline workflow detail preserved in references.\n");
        }
        std::fs::write(&rule_path, &content).unwrap();

        let home_str = home.to_string_lossy().into_owned();
        let kite_home_str = kite_home.to_string_lossy().into_owned();
        let engine = ContextEngine::open_in_memory().unwrap();

        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["trim-rules", "--home", &home_str, "--kite-home", &kite_home_str, "--host", "claude", "--dry-run", "--max-bytes", "36864", "--json"])
            ),
            0
        );
        assert_eq!(std::fs::read_to_string(&rule_path).unwrap(), content);

        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["trim-rules", "--home", &home_str, "--kite-home", &kite_home_str, "--host", "all", "--max-bytes", "36864", "--json"])
            ),
            0
        );
        assert!(std::fs::read_to_string(&rule_path).unwrap().len() <= 36_864);
        let backups = list_backups(&kite_home).unwrap();
        assert_eq!(backups.len(), 1);
        assert_eq!(
            run_harness_cli_with_engine(
                Some(&engine),
                &s(&["rollback", &backups[0].backup_id, "--kite-home", &kite_home_str, "--json"])
            ),
            0
        );
        assert_eq!(std::fs::read_to_string(&rule_path).unwrap(), content);
    }
}
