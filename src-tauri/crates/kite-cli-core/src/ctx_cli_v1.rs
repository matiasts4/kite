//! `kite-ctx` v1.0 Phase 0 CLI extensions:
//! - `kite ctx storage split [--dry-run] [--read-days N] [--cache-days N] [--json]`
//! - `kite ctx facts purge-invalid [--cwd <dir>] [--all] [--dry-run] [--json]`
//! - `kite ctx toolprune settle [--all] [--cwd <dir>] [--host <h>] [--role <r>] [--json]`

use std::io::Write;
use std::path::PathBuf;

use kite_ctx::{
    default_backup_dir, default_ctx_db_path, default_memory_db_path, legacy_store_db_path,
    now_unix_secs, resolve_home_dir, split_legacy_store, ContextEngine, SplitOptions,
    DEFAULT_READ_RECORDS_RETENTION_DAYS, DEFAULT_TOOL_CACHE_RETENTION_DAYS,
};

pub fn cmd_storage_split(args: &[String]) -> i32 {
    let mut opts = SplitOptions {
        dry_run: false,
        read_records_retention_days: DEFAULT_READ_RECORDS_RETENTION_DAYS,
        tool_cache_retention_days: DEFAULT_TOOL_CACHE_RETENTION_DAYS,
    };
    let mut legacy_override: Option<PathBuf> = None;
    let mut ctx_override: Option<PathBuf> = None;
    let mut mem_override: Option<PathBuf> = None;
    let mut backup_override: Option<PathBuf> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--dry-run" => opts.dry_run = true,
            "--json" => as_json = true,
            "--read-days" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<u64>().ok()) {
                    Some(v) => opts.read_records_retention_days = v,
                    None => {
                        eprintln!("--read-days requires an integer");
                        return 2;
                    }
                }
            }
            "--cache-days" => {
                i += 1;
                match args.get(i).and_then(|s| s.parse::<u64>().ok()) {
                    Some(v) => opts.tool_cache_retention_days = v,
                    None => {
                        eprintln!("--cache-days requires an integer");
                        return 2;
                    }
                }
            }
            "--from" => {
                i += 1;
                legacy_override = args.get(i).map(PathBuf::from);
            }
            "--ctx" => {
                i += 1;
                ctx_override = args.get(i).map(PathBuf::from);
            }
            "--memory" => {
                i += 1;
                mem_override = args.get(i).map(PathBuf::from);
            }
            "--backup-dir" | "--dir" => {
                i += 1;
                backup_override = args.get(i).map(PathBuf::from);
            }
            other => {
                eprintln!("Unknown option for `kite ctx storage split`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let legacy = legacy_override.unwrap_or_else(legacy_store_db_path);
    let ctx_path = ctx_override.unwrap_or_else(default_ctx_db_path);
    let mem_path = mem_override.unwrap_or_else(default_memory_db_path);
    let backup_dir = backup_override.unwrap_or_else(default_backup_dir);

    match split_legacy_store(&legacy, &ctx_path, &mem_path, &backup_dir, &opts) {
        Ok(report) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                );
            } else if let Some(ref reason) = report.skipped_reason {
                println!("Storage split skipped ({reason})");
            } else {
                println!(
                    "Storage split (dry_run={}): legacy={} B -> ctx.db={} B, memory.db={} B (pruned read_records={}, tool_cache={}, quick_check={}/{})",
                    report.dry_run,
                    report.legacy_bytes,
                    report.ctx_bytes,
                    report.memory_bytes,
                    report.pruned_read_records,
                    report.pruned_tool_cache,
                    report.quick_check_ctx,
                    report.quick_check_memory,
                );
            }
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("Storage split failed: {err}");
            1
        }
    }
}

pub fn cmd_facts_purge_invalid(args: &[String]) -> i32 {
    let mut cwd_arg: Option<String> = None;
    let mut all_repos = false;
    let mut dry_run = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--all" => all_repos = true,
            "--dry-run" => dry_run = true,
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite ctx facts purge-invalid`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("Failed to open context store: {err}");
            return 1;
        }
    };
    let repo_key_opt = if all_repos {
        None
    } else {
        let ws = cwd_arg
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(resolve_home_dir);
        Some(kite_ctx::economy_config::derive_canonical_repo_key(&ws))
    };

    match kite_ctx::env_facts::purge_invalid_absent_tool_facts(
        engine.store(),
        repo_key_opt.as_deref(),
        dry_run,
    ) {
        Ok(report) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                );
            } else {
                println!(
                    "Purged {} invalid AbsentTool fact(s) (checked={}, cleared_injections={}, dry_run={})",
                    report.purged.len(),
                    report.checked,
                    report.cleared_injections,
                    dry_run
                );
                for item in &report.purged {
                    println!(
                        "  - {} [{} / {}]: {}",
                        item.fact_id, item.repo_key, item.host, item.tool
                    );
                }
            }
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("Failed to purge invalid facts: {err}");
            1
        }
    }
}

pub fn cmd_toolprune_settle(args: &[String]) -> i32 {
    let mut cwd_arg: Option<String> = None;
    let mut host_arg: Option<String> = None;
    let mut role = std::env::var("KITE_ROLE")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| "default".to_string());
    let mut all_pending = true;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
                all_pending = false;
            }
            "--host" => {
                i += 1;
                host_arg = args.get(i).cloned();
                all_pending = false;
            }
            "--role" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    role = v.clone();
                }
                all_pending = false;
            }
            "--all" => all_pending = true,
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite ctx toolprune settle`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("Failed to open context store: {err}");
            return 1;
        }
    };
    let now = now_unix_secs();

    let reports_res = if all_pending {
        kite_ctx::tool_prune::settle_all_ready_pending_prunes(engine.store(), now)
    } else {
        let ws = cwd_arg
            .map(PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(resolve_home_dir);
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&ws);
        let scope = host_arg.unwrap_or_else(|| "kite-dispatch".to_string());
        let cfg = match kite_ctx::economy_config::EconomyConfigStore::new(engine.store().clone())
            .resolve(Some(&repo_key), None)
        {
            Ok(c) => c,
            Err(err) => {
                eprintln!("Failed to resolve economy config: {err}");
                return 1;
            }
        };
        let prune = kite_ctx::tool_prune::ToolPruneStore::new(engine.store().clone());
        kite_ctx::tool_prune::apply_ready_quiet_window_prunes(
            &prune, &repo_key, &scope, &role, &cfg, now,
        )
        .map(|r| vec![r])
    };

    match reports_res {
        Ok(reports) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&reports).unwrap_or_default()
                );
            } else if reports.is_empty() {
                println!("No pending tool-prune proposals.");
            } else {
                for r in &reports {
                    println!(
                        "toolprune settle [{}/{}/{}]: state={} applied={} skipped={} remaining={}s",
                        r.repo_key,
                        r.scope_target,
                        r.role,
                        r.state,
                        r.applied_items.len(),
                        r.skipped_items.len(),
                        r.remaining_secs
                    );
                }
            }
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("Failed to settle pending tool-prune proposals: {err}");
            1
        }
    }
}

pub fn cmd_bench_replay_v1(args: &[String]) -> i32 {
    let mut as_json = false;
    let mut out_dir: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--v1" => {}
            "--json" => as_json = true,
            "--out" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    out_dir = Some(PathBuf::from(v));
                } else {
                    eprintln!("--out requires a directory path");
                    return 2;
                }
            }
            other => {
                eprintln!("Unknown option for `kite ctx bench-replay --v1`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let report = kite_ctx::replay_v1::run_v1_replay_benchmark();
    let md = kite_ctx::replay_v1::format_replay_v1_markdown(&report);
    let json_text = serde_json::to_string_pretty(&report).unwrap_or_default();

    if let Some(dir) = out_dir {
        if let Err(err) = std::fs::create_dir_all(&dir) {
            eprintln!("Failed to create output directory `{}`: {err}", dir.display());
            return 1;
        }
        if let Err(err) = std::fs::write(dir.join("report.md"), md.as_bytes()) {
            eprintln!("Failed to write report.md: {err}");
            return 1;
        }
        if let Err(err) = std::fs::write(dir.join("summary.json"), json_text.as_bytes()) {
            eprintln!("Failed to write summary.json: {err}");
            return 1;
        }
    }

    if as_json {
        println!("{json_text}");
    } else {
        print!("{md}");
    }
    let _ = std::io::stdout().flush();
    0
}
