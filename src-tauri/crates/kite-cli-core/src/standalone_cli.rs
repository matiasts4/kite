//! Standalone `kite-ctx` CLI dispatcher (`setup`, `matrix`, `mcp`, `export-plugin`,
//! standalone `hook-rewrite`, and full delegation to `ctx_cli` / `harness_cli`).

use std::io::{Read, Write};
use std::path::PathBuf;

use kite_ctx::harness::{apply_harness, plan_harness, rollback_backup, HarnessHost};
use kite_ctx::{
    build_host_delivery_matrix, build_standalone_harness_options, evaluate_hook_input_for_bin,
    export_native_plugin, resolve_home_dir, run_ctx_mcp_stdio, wire_ctx_mcp_for_host, AgentTarget,
    ContextEngine, CtxMcpToolset, StandaloneSetupMode,
};
use serde_json::json;

pub fn print_standalone_usage() {
    println!(
        "\
kite-ctx {} — Zero-ML Rust + SQLite context optimization engine for AI coding agents

Usage: kite-ctx <subcommand> [options]

Standalone Onboarding & MCP:
  setup [--host <h|all>] [--mode optimal|hooks|mcp|full] [--with-mcp] [--with-memory]
        [--mcp-tools core|full] [--bin <path>] [--home <dir>] [--dry-run] [--json]
                                    Wire each host using its lowest-token native delivery tier
  matrix [--home <dir>] [--bin <path>] [--json]
                                    Show host-optimal delivery matrix (Plugins -> Hooks -> MCP)
  mcp [--tools core|full] [--cwd <dir>]
                                    Run compact zero-Tauri stdio MCP server (auto-pruning enabled)
  export-plugin --host claude|opencode|antigravity --out <dir> [--with-mcp] [--mcp-tools core|full]
                                    Export a ready-to-install native host plugin bundle
  rollback <backup_id> [--kite-home <dir>] [--json]
                                    Losslessly roll back a transactional setup backup
  version                           Print binary version

Core Context Engine & Telemetry:
  exec [--session <id>] [--no-cache] -- <command...>   Compress shell output + Auto-CCR spillover
  read <path> [--mode auto|full|signatures|map|diff|lines:N-M]
  compress [--kind auto|json|diff|grep|log|paths|text]
  retrieve <hash> [--lines N-M] [--search <query>] [--context <n>] [--force]
  mcp-proxy [--server <name>] [--min-bytes <n>] -- <command...>
  memory-mcp [--cwd <dir>]          Run standalone 24-tool SQLite Unified Memory MCP server
  tool <search|outline|slice|check|fetch> [options...]
  daemon <start|run|stop|status|ping> [--endpoint <ep>] [--idle-secs <n>] [--json]
  proxy [--port <n>] [--bind <127.0.0.1>] [--swarm <id>] [--print-env] [--json] [--check-only]
  wrap [--swarm <id>] [--session <id>] [--port <n>] -- <program> [args...]
  capsule <query> | explore <query> | impact <target> | affected [file...] [--cwd <dir>] [--json]
  stats | doctor | discover | audit | benchmark | bench-replay | cache-report | cache-diff
  facts | toolprune | loopguard | fold | config | storage | export | pricing | memory | harness",
        env!("CARGO_PKG_VERSION")
    );
}

/// Top-level entry point for the standalone `kite-ctx` binary.
pub fn run_standalone_ctx_cli(args: &[String], default_bin: &str) -> i32 {
    run_standalone_ctx_cli_with_io(args, default_bin, None)
}

pub fn run_standalone_ctx_cli_with_io(
    args: &[String],
    default_bin: &str,
    stdin_override: Option<&str>,
) -> i32 {
    let Some(first) = args.first().map(String::as_str) else {
        print_standalone_usage();
        return 2;
    };

    if matches!(first, "-h" | "--help" | "help") {
        print_standalone_usage();
        return 0;
    }
    if matches!(first, "-V" | "--version" | "version") {
        println!("kite-ctx {}", env!("CARGO_PKG_VERSION"));
        return 0;
    }
    if first == "ctx" {
        return run_standalone_ctx_cli_with_io(&args[1..], default_bin, stdin_override);
    }

    let rest = &args[1..];
    match first {
        "matrix" => cmd_matrix(rest, default_bin),
        "setup" => cmd_setup(rest, default_bin),
        "mcp" => cmd_mcp(rest),
        "export-plugin" => cmd_export_plugin(rest, default_bin),
        "rollback" => cmd_rollback(rest),
        "hook-rewrite" => cmd_standalone_hook_rewrite(rest, default_bin, stdin_override),
        "daemon" | "capsule" | "explore" | "impact" | "affected" => {
            crate::ctx_cli_graph::run_graph_cli(first, rest)
        }
        "proxy" | "wrap" => crate::ctx_cli_proxy::run_proxy_cli(first, rest),
        "harness" => {
            let mut forwarded = rest.to_vec();
            let has_bin_flag = forwarded.iter().any(|a| a == "--kite-bin");
            if !has_bin_flag
                && matches!(
                    forwarded.first().map(String::as_str),
                    Some("plan" | "apply" | "sync" | "migrate-memory")
                )
            {
                forwarded.push("--kite-bin".to_string());
                forwarded.push(default_bin.to_string());
            }
            crate::harness_cli::run_harness_cli(&forwarded)
        }
        _ => crate::ctx_cli::run_ctx_cli_with_io(args, stdin_override),
    }
}

fn cmd_matrix(args: &[String], default_bin: &str) -> i32 {
    let mut home: Option<PathBuf> = None;
    let mut bin = default_bin.to_string();
    let mut as_json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--home" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--home requires a value");
                    return 2;
                };
                home = Some(PathBuf::from(val));
            }
            "--bin" | "--kite-bin" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--bin requires a value");
                    return 2;
                };
                bin = val.clone();
            }
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite-ctx matrix`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let resolved_home = home.unwrap_or_else(resolve_home_dir);
    let matrix = build_host_delivery_matrix(&resolved_home, &bin);
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&matrix).unwrap_or_else(|_| "[]".to_string())
        );
        return 0;
    }

    println!("kite-ctx Host-Optimal Delivery Matrix (lowest-token native integration per host)\n");
    for p in &matrix {
        let state = if p.host == "generic-mcp" {
            "universal"
        } else if p.installed {
            if p.hooks_installed || p.mcp_installed {
                "installed + wired"
            } else {
                "installed"
            }
        } else {
            "not detected"
        };
        println!(
            "- {:<14} [{}] | {}\n  Primary : {}\n  Turn-0  : ~{} tok optimal (~{} tok with core MCP)\n  Why     : {}",
            p.display_name,
            state,
            p.optimal_tier.label(),
            p.primary_mechanism,
            p.estimated_turn0_tokens_optimal,
            p.estimated_turn0_tokens_with_core_mcp,
            p.rationale
        );
    }
    0
}

fn cmd_setup(args: &[String], default_bin: &str) -> i32 {
    let mut hosts: Vec<HarnessHost> = Vec::new();
    let mut mode = StandaloneSetupMode::Optimal;
    let mut with_mcp = false;
    let mut with_memory = false;
    let mut toolset = CtxMcpToolset::Core;
    let mut bin = default_bin.to_string();
    let mut home: Option<PathBuf> = None;
    let mut kite_home: Option<PathBuf> = None;
    let mut dry_run = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--host" | "--agent" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--host requires a value");
                    return 2;
                };
                for part in val.split(',').map(str::trim).filter(|s| !s.is_empty()) {
                    if part.eq_ignore_ascii_case("all") {
                        hosts.clear();
                        break;
                    }
                    match HarnessHost::parse(part) {
                        Ok(h) => {
                            if !hosts.contains(&h) {
                                hosts.push(h);
                            }
                        }
                        Err(err) => {
                            eprintln!("{err}");
                            return 2;
                        }
                    }
                }
            }
            "--mode" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--mode requires a value");
                    return 2;
                };
                match StandaloneSetupMode::parse(val) {
                    Ok(m) => mode = m,
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--with-mcp" => with_mcp = true,
            "--with-memory" => with_memory = true,
            "--mcp-tools" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--mcp-tools requires a value");
                    return 2;
                };
                match CtxMcpToolset::parse(val) {
                    Ok(ts) => toolset = ts,
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--bin" | "--kite-bin" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--bin requires a value");
                    return 2;
                };
                bin = val.clone();
            }
            "--home" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--home requires a value");
                    return 2;
                };
                home = Some(PathBuf::from(val));
            }
            "--kite-home" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--kite-home requires a value");
                    return 2;
                };
                kite_home = Some(PathBuf::from(val));
            }
            "--dry-run" | "--check" => dry_run = true,
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite-ctx setup`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let resolved_home = home.unwrap_or_else(resolve_home_dir);
    let resolved_kite_home = kite_home.unwrap_or_else(|| resolved_home.join(".kite"));
    let wire_mcp = with_mcp || matches!(mode, StandaloneSetupMode::Mcp | StandaloneSetupMode::Full);

    let harness_opts = build_standalone_harness_options(hosts.clone(), mode, with_memory, &bin);
    let mut backup_id: Option<String> = None;
    let mut planned_or_applied = 0usize;
    let mut target_hosts: Vec<HarnessHost> = hosts;

    if !harness_opts.components.is_empty() {
        if dry_run {
            match plan_harness(&resolved_home, &harness_opts) {
                Ok(plan) => {
                    target_hosts = plan.target_hosts.clone();
                    planned_or_applied = plan.create_count + plan.update_count + plan.disable_count;
                }
                Err(err) => {
                    eprintln!("setup plan failed: {err}");
                    return 1;
                }
            }
        } else {
            match apply_harness(&resolved_home, &resolved_kite_home, &harness_opts) {
                Ok(rep) => {
                    backup_id = rep.backup_id.clone();
                    target_hosts = rep.plan.target_hosts.clone();
                    planned_or_applied = rep.applied_count;
                }
                Err(err) => {
                    eprintln!("setup apply failed: {err}");
                    return 1;
                }
            }
        }
    } else if target_hosts.is_empty() {
        target_hosts = kite_ctx::harness::adapters::detect_installed_hosts(&resolved_home);
    }

    let mut mcp_wired: Vec<String> = Vec::new();
    if wire_mcp {
        for &host in &target_hosts {
            match wire_ctx_mcp_for_host(host, &resolved_home, &bin, toolset, dry_run) {
                Ok((path, changed)) => {
                    if changed {
                        mcp_wired.push(format!("{} -> {}", host.as_str(), path.display()));
                    }
                }
                Err(err) => {
                    eprintln!("failed to wire kite-ctx MCP for {}: {err}", host.as_str());
                    return 1;
                }
            }
        }
    }

    let summary = json!({
        "dryRun": dry_run,
        "mode": mode,
        "binary": bin,
        "targetHosts": target_hosts.iter().map(|h| h.as_str()).collect::<Vec<_>>(),
        "harnessChanges": planned_or_applied,
        "mcpWired": mcp_wired,
        "mcpToolset": if wire_mcp { Some(toolset.as_str()) } else { None },
        "backupId": backup_id,
    });
    if as_json {
        println!("{}", serde_json::to_string_pretty(&summary).unwrap_or_default());
    } else {
        let verb = if dry_run { "Planned" } else { "Applied" };
        println!(
            "{verb} kite-ctx standalone setup (mode={:?}, hosts={:?}, harness_changes={}, mcp_wired={})",
            mode,
            target_hosts.iter().map(|h| h.as_str()).collect::<Vec<_>>(),
            planned_or_applied,
            mcp_wired.len()
        );
        if let Some(id) = backup_id {
            println!("Transactional backup: {id} (undo via `kite-ctx rollback {id}`)");
        }
    }
    0
}

fn cmd_mcp(args: &[String]) -> i32 {
    let mut cwd_arg: Option<PathBuf> = None;
    let mut toolset = CtxMcpToolset::Core;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                println!("Usage: kite-ctx mcp [--tools core|full] [--cwd <dir>]");
                return 0;
            }
            "--tools" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--tools requires core|full");
                    return 2;
                };
                match CtxMcpToolset::parse(val) {
                    Ok(ts) => toolset = ts,
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--cwd" | "--directory" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--cwd requires a directory");
                    return 2;
                };
                cwd_arg = Some(PathBuf::from(val));
            }
            other => {
                eprintln!("Unknown option for `kite-ctx mcp`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let cwd = cwd_arg
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let engine = match ContextEngine::open_default() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("failed to open context store: {err}");
            return 1;
        }
    };
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    if let Err(err) = run_ctx_mcp_stdio(&engine, &cwd, toolset, stdin.lock(), stdout.lock()) {
        eprintln!("kite-ctx mcp server error: {err}");
        return 1;
    }
    0
}

fn cmd_export_plugin(args: &[String], default_bin: &str) -> i32 {
    let mut host: Option<HarnessHost> = None;
    let mut out_dir: Option<PathBuf> = None;
    let mut bin = default_bin.to_string();
    let mut with_mcp = false;
    let mut toolset = CtxMcpToolset::Core;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--host" | "--agent" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--host requires a value");
                    return 2;
                };
                match HarnessHost::parse(val) {
                    Ok(h) => host = Some(h),
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--out" | "-o" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--out requires a directory");
                    return 2;
                };
                out_dir = Some(PathBuf::from(val));
            }
            "--bin" | "--kite-bin" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--bin requires a value");
                    return 2;
                };
                bin = val.clone();
            }
            "--with-mcp" => with_mcp = true,
            "--mcp-tools" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--mcp-tools requires core|full");
                    return 2;
                };
                match CtxMcpToolset::parse(val) {
                    Ok(ts) => toolset = ts,
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite-ctx export-plugin`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let (Some(target_host), Some(target_dir)) = (host, out_dir) else {
        eprintln!("Usage: kite-ctx export-plugin --host claude|opencode|antigravity --out <dir> [--with-mcp]");
        return 2;
    };
    match export_native_plugin(target_host, &target_dir, &bin, with_mcp, toolset) {
        Ok(report) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());
            } else {
                println!(
                    "Exported native {} plugin to {} ({} files)",
                    report.host,
                    report.output_dir,
                    report.files.len()
                );
            }
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_rollback(args: &[String]) -> i32 {
    let mut backup_id: Option<String> = None;
    let mut kite_home: Option<PathBuf> = None;
    let mut as_json = false;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--kite-home" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--kite-home requires a value");
                    return 2;
                };
                kite_home = Some(PathBuf::from(val));
            }
            "--json" => as_json = true,
            pos if !pos.starts_with('-') && backup_id.is_none() => backup_id = Some(pos.to_string()),
            other => {
                eprintln!("Unknown argument for `kite-ctx rollback`: {other}");
                return 2;
            }
        }
        i += 1;
    }
    let Some(id) = backup_id else {
        eprintln!("Usage: kite-ctx rollback <backup_id> [--kite-home <dir>] [--json]");
        return 2;
    };
    let kh = kite_home.unwrap_or_else(|| resolve_home_dir().join(".kite"));
    match rollback_backup(&kh, &id) {
        Ok(rep) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&rep).unwrap_or_default());
            } else {
                println!(
                    "Rolled back {} (restored={}, removed={})",
                    rep.backup_id,
                    rep.restored_files.len(),
                    rep.removed_files.len()
                );
            }
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_standalone_hook_rewrite(
    args: &[String],
    default_bin: &str,
    stdin_override: Option<&str>,
) -> i32 {
    let mut agent_hint: Option<AgentTarget> = None;
    let mut cmd_override: Option<String> = None;
    let mut bin = default_bin.to_string();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" | "-a" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    agent_hint = AgentTarget::parse(v).ok();
                }
            }
            "--command" | "-c" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    cmd_override = Some(v.clone());
                }
            }
            "--bin" | "--kite-bin" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    bin = v.clone();
                }
            }
            _ => {}
        }
        i += 1;
    }

    let stdin_text = if cmd_override.is_some() {
        String::new()
    } else if let Some(s) = stdin_override {
        s.to_string()
    } else {
        let mut buf = String::new();
        let _ = std::io::stdin().read_to_string(&mut buf);
        buf
    };

    if let Some(out) = evaluate_hook_input_for_bin(agent_hint, &stdin_text, cmd_override.as_deref(), &bin) {
        println!("{out}");
        let _ = std::io::stdout().flush();
    }
    0
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn standalone_cli_matrix_setup_rollback_and_plugin_export() {
        let tmp = TempDir::new().unwrap();
        std::fs::create_dir_all(tmp.path().join(".claude")).unwrap();
        let home_str = tmp.path().display().to_string();
        let kh_str = tmp.path().join(".kite").display().to_string();

        // 1. Version & matrix
        assert_eq!(run_standalone_ctx_cli(&["--version".to_string()], "kite-ctx"), 0);
        assert_eq!(
            run_standalone_ctx_cli(&["matrix".to_string(), "--home".to_string(), home_str.clone(), "--json".to_string()], "kite-ctx"),
            0
        );

        // 2. Dry-run and real setup (optimal mode)
        assert_eq!(
            run_standalone_ctx_cli(
                &[
                    "setup".to_string(),
                    "--home".to_string(),
                    home_str.clone(),
                    "--kite-home".to_string(),
                    kh_str.clone(),
                    "--dry-run".to_string(),
                ],
                "kite-ctx"
            ),
            0
        );
        assert_eq!(
            run_standalone_ctx_cli(
                &[
                    "setup".to_string(),
                    "--host".to_string(),
                    "claude".to_string(),
                    "--mode".to_string(),
                    "full".to_string(),
                    "--home".to_string(),
                    home_str.clone(),
                    "--kite-home".to_string(),
                    kh_str.clone(),
                ],
                "kite-ctx"
            ),
            0
        );
        let settings = std::fs::read_to_string(tmp.path().join(".claude/settings.json")).unwrap();
        assert!(settings.contains("kite-ctx hook-rewrite --agent claude"));
        let claude_mcp = std::fs::read_to_string(tmp.path().join(".claude.json")).unwrap();
        assert!(claude_mcp.contains("\"kite-ctx\""));

        // 3. Plugin export
        let plugin_out = tmp.path().join("exported-claude");
        assert_eq!(
            run_standalone_ctx_cli(
                &[
                    "export-plugin".to_string(),
                    "--host".to_string(),
                    "claude".to_string(),
                    "--out".to_string(),
                    plugin_out.display().to_string(),
                    "--with-mcp".to_string(),
                ],
                "kite-ctx"
            ),
            0
        );
        assert!(plugin_out.join(".claude-plugin/plugin.json").is_file());
        assert!(plugin_out.join(".mcp.json").is_file());

        // 4. Standalone hook-rewrite
        let rc = run_standalone_ctx_cli_with_io(
            &[
                "hook-rewrite".to_string(),
                "--agent".to_string(),
                "claude".to_string(),
                "--command".to_string(),
                "cargo test -p kite-ctx".to_string(),
            ],
            "kite-ctx",
            None,
        );
        assert_eq!(rc, 0);
    }
}
