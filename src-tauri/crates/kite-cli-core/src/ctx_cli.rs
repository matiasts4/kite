//! CLI command dispatcher for `kite ctx ...` backed by the `kite-ctx` crate.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::Command;

use kite_ctx::{
    analyze_local_transcripts, analyze_transcript_files, apply_agent_setup, audit_host_prompts,
    build_workspace_snapshot, compare_benchmarks, discover_from_host, estimate_tokens,
    evaluate_hook_input, evaluate_session_start_input, execute_batch_search, execute_outline,
    execute_read_slices, execute_run_checks, fix_host_prompts,
    format_antigravity_session_start_json, format_benchmark_markdown, format_comparison_markdown,
    format_doctor_text, resolve_home_dir, run_doctor, run_mcp_stdio_proxy, scan_volatile_tokens,
    AgentTarget, BatchSearchRequest, BenchmarkOptions, CheckCommandItem, ContentKind,
    ContextEngine, ContextScope, ModelPricingRow, OutlineRequest, ReadMode, ReadSlicesRequest,
    RunChecksRequest, SearchQueryItem, SnapshotOptions, DEFAULT_MCP_MIN_BYTES,
};
use serde_json::json;

fn app_data_folder() -> &'static str {
    if cfg!(debug_assertions) {
        "Kite Code Dev"
    } else {
        "Kite Code"
    }
}

fn default_roaming_app_dir() -> PathBuf {
    #[cfg(test)]
    {
        static TEST_APPDATA_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        let dir = TEST_APPDATA_ROOT.get_or_init(|| {
            let p = std::env::temp_dir().join(format!(
                "kite-cli-core-test-{}",
                std::process::id(),
            ));
            let _ = std::fs::create_dir_all(&p);
            p
        });
        return dir.join(app_data_folder());
    }
    #[cfg(not(test))]
    {
        let base = std::env::var("APPDATA")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::var("USERPROFILE")
                    .or_else(|_| std::env::var("HOME"))
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .map(|home| PathBuf::from(home).join("AppData").join("Roaming"))
                    .unwrap_or_else(|| std::env::temp_dir().join("kite-appdata"))
            });
        base.join(app_data_folder())
    }
}

pub fn run_ctx_cli(args: &[String]) -> i32 {
    run_ctx_cli_with_io(args, None)
}

pub fn run_ctx_cli_with_roaming_dir(args: &[String], roaming_dir: &Path) -> i32 {
    run_ctx_cli_with_io_and_roaming_dir(args, None, roaming_dir)
}

fn open_engine() -> Result<ContextEngine, String> {
    ContextEngine::open_default().map_err(|e| format!("failed to open context store: {e}"))
}

pub fn run_ctx_cli_with_io(args: &[String], stdin_override: Option<&str>) -> i32 {
    let roaming_dir = default_roaming_app_dir();
    run_ctx_cli_with_io_and_roaming_dir(args, stdin_override, &roaming_dir)
}

fn run_ctx_cli_with_io_and_roaming_dir(
    args: &[String],
    stdin_override: Option<&str>,
    roaming_dir: &Path,
) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        print_usage();
        return 2;
    };

    if matches!(sub, "-h" | "--help" | "help") {
        print_usage();
        return 0;
    }

    match sub {
        "read" => cmd_read(&args[1..]),
        "exec" => cmd_exec(&args[1..]),
        "compress" => cmd_compress(&args[1..], stdin_override),
        "retrieve" => cmd_retrieve(&args[1..]),
        "share" => cmd_share(&args[1..], stdin_override),
        "stats" => cmd_stats(&args[1..]),
        "init" => cmd_init(&args[1..], roaming_dir),
        "session-start" => cmd_session_start(&args[1..], stdin_override),
        "hook-rewrite" => cmd_hook_rewrite(&args[1..], stdin_override),
        "mcp-proxy" => cmd_mcp_proxy(&args[1..]),
        "discover" => cmd_discover(&args[1..]),
        "audit" => cmd_audit(&args[1..]),
        "benchmark" => cmd_benchmark(&args[1..]),
        "doctor" => cmd_doctor(&args[1..]),
        "tool" => cmd_tool(&args[1..]),
        "kv-check" => cmd_kv_check(&args[1..], stdin_override),
        "browser" => cmd_browser(&args[1..], stdin_override),
        "android" => cmd_android(&args[1..]),
        "pricing" => cmd_pricing(&args[1..]),
        other => {
            eprintln!("Unknown `kite ctx` subcommand: {other}");
            print_usage();
            2
        }
    }
}

fn print_usage() {
    println!(
        "\
Usage: kite ctx <subcommand> [options]

Subcommands:
  read <path> [--mode auto|full|signatures|map|diff|lines:N-M] [--session <id>] [--fresh]
  exec [--session <id>] [--agent <name>] [--model <name>] [--no-cache] -- <command...>
  compress [--kind auto|json|diff|grep|log|paths|text]
  retrieve <hash> [--lines N-M] [--search <query>] [--context <n>] [--force]
  share put <key> [--agent <name>] [--scope user|project|session|agent|turn] [--scope-id <id>] [--content <text>]
  share get <key> [--scope user|project|session|agent|turn] [--scope-id <id>] [--full]
  stats [--session <id>] [--json] [--reset]
  init [--agent claude|antigravity|cursor|codex|gemini|opencode|grok|copilot|agents|all] [--check]
  session-start [--cwd <dir>]
  hook-rewrite [--agent <target>] [--command <cmd>]
  mcp-proxy [--server <name>] [--min-bytes <n>] -- <command...>
  discover [--json]
  audit [--json] [--fix]
  benchmark [--recent <n>] [--since <iso>] [--before <path> --after <path>] [--json]
  doctor [--json]
  tool <search|outline|slice|check> [options...] (direct CLI mode for workers without MCP)
  kv-check [--file <path>]
  browser snapshot --url <url> [--tab <id>] [--session <id>] [--mode auto|diff|full|stub] [--fresh] [--file <json>]
  browser recipes --origin <origin> [--json]
  browser cost [--session <id>] [--limit <n>] [--json]
  browser invalidate --tab <id> [--session <id>]
  android cost [--session <id>] [--limit <n>] [--json]
  pricing list [--json]
  pricing set --model <pattern> --input <usd_per_1m> [--cached <usd>] [--output <usd>] [--image-tokens <n>] [--json]"
    );
}

fn env_or_default(key: &str, default: &str) -> String {
    std::env::var(key)
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| default.to_string())
}

fn read_stdin_string(override_input: Option<&str>) -> Result<String, String> {
    if let Some(s) = override_input {
        return Ok(s.to_string());
    }
    let mut buf = String::new();
    std::io::stdin()
        .read_to_string(&mut buf)
        .map_err(|e| format!("failed to read stdin: {e}"))?;
    Ok(buf)
}

fn cmd_read(args: &[String]) -> i32 {
    let mut path: Option<String> = None;
    let mut mode_str = "auto".to_string();
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");
    let mut fresh = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--mode" | "-m" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    mode_str = val.clone();
                } else {
                    eprintln!("--mode requires a value");
                    return 2;
                }
            }
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                } else {
                    eprintln!("--session requires a value");
                    return 2;
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            "--fresh" => fresh = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if path.is_none() {
                    path = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
        i += 1;
    }

    let Some(file_path) = path else {
        eprintln!("Usage: kite ctx read <path> [--mode ...] [--session <id>] [--fresh]");
        return 2;
    };

    let mode = match ReadMode::parse(&mode_str) {
        Ok(m) => m,
        Err(err) => {
            eprintln!("{err}");
            return 2;
        }
    };

    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine.read_file_with_telemetry(
        &session,
        &file_path,
        mode,
        fresh,
        &agent,
        &provider,
        &model,
    ) {
        Ok(res) => {
            println!("{}", res.content);
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_exec(args: &[String]) -> i32 {
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");
    let mut no_cache = false;
    let mut command_args: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            command_args.extend(args[i + 1..].iter().cloned());
            break;
        }
        match arg {
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            "--no-cache" => no_cache = true,
            _ => {
                command_args.extend(args[i..].iter().cloned());
                break;
            }
        }
        i += 1;
    }

    let Some(program) = command_args.first() else {
        eprintln!("Usage: kite ctx exec [--session <id>] [--no-cache] -- <command...>");
        return 2;
    };

    let cwd = std::env::current_dir().unwrap_or_else(|_| std::path::PathBuf::from("."));
    let engine_opt = open_engine().ok();

    if !no_cache {
        if let Some(ref eng) = engine_opt {
            if let Ok(Some(cached_out)) =
                eng.try_exec_tool_cache(&command_args, &cwd, &session, &agent, &provider, &model)
            {
                if !cached_out.is_empty() {
                    println!("{cached_out}");
                    let _ = std::io::stdout().flush();
                }
                return 0;
            }
        }
    }

    let output = match spawn_child_command(program, &command_args[1..]) {
        Ok(out) => out,
        Err(err) => {
            eprintln!("Failed to run `{program}`: {err}");
            return 127;
        }
    };

    let exit_code = output.status.code().unwrap_or(1);
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();

    let Some(engine) = engine_opt else {
        if !stdout.is_empty() {
            print!("{stdout}");
        }
        if !stderr.is_empty() {
            eprint!("{stderr}");
        }
        return exit_code;
    };

    match engine.filter_command_with_telemetry(
        &command_args,
        &stdout,
        &stderr,
        exit_code,
        &session,
        &agent,
        &provider,
        &model,
    ) {
        Ok(filtered) => {
            if exit_code == 0 && !no_cache {
                let raw_tok = estimate_tokens(&stdout).saturating_add(estimate_tokens(&stderr));
                let _ = engine.store_exec_tool_cache(&command_args, &cwd, &filtered.text, raw_tok);
            }
            if !filtered.text.is_empty() {
                println!("{}", filtered.text);
                let _ = std::io::stdout().flush();
            }
        }
        Err(_) => {
            if !stdout.is_empty() {
                print!("{stdout}");
            }
            if !stderr.is_empty() {
                eprint!("{stderr}");
            }
        }
    }

    exit_code
}

#[cfg(windows)]
fn ctx_exec_creation_flags() -> u32 {
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    CREATE_NO_WINDOW
}

fn configure_hidden_window(_cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        _cmd.creation_flags(ctx_exec_creation_flags());
    }
}

fn spawn_child_command(
    program: &str,
    rest: &[String],
) -> std::io::Result<std::process::Output> {
    let mut primary = Command::new(program);
    configure_hidden_window(&mut primary);
    match primary.args(rest).output() {
        Ok(out) => Ok(out),
        Err(err) if cfg!(windows) && err.kind() == std::io::ErrorKind::NotFound => {
            let mut fallback = Command::new("cmd");
            configure_hidden_window(&mut fallback);
            fallback.arg("/C").arg(program).args(rest).output()
        }
        Err(err) => Err(err),
    }
}

fn parse_content_kind(raw: &str) -> Result<ContentKind, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "" | "auto" => Ok(ContentKind::Auto),
        "json" => Ok(ContentKind::Json),
        "diff" => Ok(ContentKind::Diff),
        "grep" | "search" => Ok(ContentKind::Grep),
        "paths" => Ok(ContentKind::Paths),
        "log" => Ok(ContentKind::Log),
        "text" => Ok(ContentKind::Text),
        other => Err(format!("unknown kind '{other}'")),
    }
}

fn cmd_compress(args: &[String], stdin_override: Option<&str>) -> i32 {
    let mut kind_str = "auto".to_string();
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--kind" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    kind_str = val.clone();
                }
            }
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let kind = match parse_content_kind(&kind_str) {
        Ok(k) => k,
        Err(err) => {
            eprintln!("{err}");
            return 2;
        }
    };

    let input = match read_stdin_string(stdin_override) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine.compress_text(&input, kind, &session, &agent, &provider, &model) {
        Ok(res) => {
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn parse_line_range(spec: &str) -> Result<(usize, usize), String> {
    let parts: Vec<&str> = spec.split('-').collect();
    if parts.len() != 2 {
        return Err(format!("invalid line range '{spec}' (expected N-M)"));
    }
    let s = parts[0]
        .trim()
        .parse::<usize>()
        .map_err(|_| format!("invalid line start in '{spec}'"))?;
    let e = parts[1]
        .trim()
        .parse::<usize>()
        .map_err(|_| format!("invalid line end in '{spec}'"))?;
    if s == 0 || e < s {
        return Err(format!("invalid line bounds in '{spec}'"));
    }
    Ok((s, e))
}

fn cmd_retrieve(args: &[String]) -> i32 {
    let mut hash: Option<String> = None;
    let mut lines: Option<(usize, usize)> = None;
    let mut search: Option<String> = None;
    let mut force_full = false;
    let mut context_lines: usize = 2;
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--lines" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--lines requires N-M");
                    return 2;
                };
                match parse_line_range(val) {
                    Ok(r) => lines = Some(r),
                    Err(err) => {
                        eprintln!("{err}");
                        return 2;
                    }
                }
            }
            "--search" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    search = Some(val.clone());
                } else {
                    eprintln!("--search requires a query");
                    return 2;
                }
            }
            "--context" | "-C" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    match val.parse::<usize>() {
                        Ok(n) => context_lines = n.min(20),
                        Err(_) => {
                            eprintln!("--context requires a non-negative integer");
                            return 2;
                        }
                    }
                } else {
                    eprintln!("--context requires a number");
                    return 2;
                }
            }
            "--force" => force_full = true,
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if hash.is_none() {
                    hash = Some(pos.to_string());
                }
            }
        }
        i += 1;
    }

    let Some(key) = hash else {
        eprintln!("Usage: kite ctx retrieve <hash> [--lines N-M] [--search <query>] [--context <n>] [--force]");
        return 2;
    };

    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match engine.retrieve_ccr_with_options(
        &key,
        lines,
        search.as_deref(),
        force_full,
        context_lines,
        &session,
        &agent,
        &provider,
        &model,
    ) {
        Ok(res) => {
            println!("{}", res.content);
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

fn cmd_share(args: &[String], stdin_override: Option<&str>) -> i32 {
    let Some(op) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx share <put|get> <key> [options]");
        return 2;
    };

    let mut key: Option<String> = None;
    let mut scope_str = "project".to_string();
    let mut scope_id = env_or_default("KITE_PROJECT", "default");
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");
    let mut tree_hash: Option<String> = None;
    let mut content_arg: Option<String> = None;
    let mut full = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--scope" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    scope_str = val.clone();
                }
            }
            "--scope-id" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    scope_id = val.clone();
                }
            }
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            "--tree" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    tree_hash = Some(val.clone());
                }
            }
            "--content" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    content_arg = Some(val.clone());
                }
            }
            "--full" => full = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
            pos => {
                if key.is_none() {
                    key = Some(pos.to_string());
                }
            }
        }
        i += 1;
    }

    let Some(entry_key) = key else {
        eprintln!("Usage: kite ctx share <put|get> <key> [options]");
        return 2;
    };
    let scope = match ContextScope::parse(&scope_str) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("{err}");
            return 2;
        }
    };
    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match op {
        "put" => {
            let body = match content_arg {
                Some(c) => c,
                None => match read_stdin_string(stdin_override) {
                    Ok(s) => s,
                    Err(err) => {
                        eprintln!("{err}");
                        return 1;
                    }
                },
            };
            match engine.share_put_with_telemetry(
                scope,
                &scope_id,
                &entry_key,
                &body,
                &agent,
                &provider,
                tree_hash.as_deref(),
                &session,
                &model,
            ) {
                Ok(entry) => {
                    println!(
                        "{}",
                        json!({
                            "ok": true,
                            "key": entry.key,
                            "scope": entry.scope,
                            "ccr_hash": entry.ccr_hash,
                            "original_tokens": entry.original_tokens,
                            "compressed_tokens": entry.compressed_tokens,
                            "savings_percent": entry.savings_percent()
                        })
                    );
                    0
                }
                Err(err) => {
                    eprintln!("{err}");
                    1
                }
            }
        }
        "get" => match engine.share_get_with_telemetry(
            scope,
            &scope_id,
            &entry_key,
            full,
            &session,
            &agent,
            &provider,
            &model,
        ) {
            Ok(Some(text)) => {
                println!("{text}");
                let _ = std::io::stdout().flush();
                0
            }
            Ok(None) => {
                eprintln!("Shared entry '{entry_key}' not found or expired");
                1
            }
            Err(err) => {
                eprintln!("{err}");
                1
            }
        },
        other => {
            eprintln!("Unknown share subcommand: {other}");
            2
        }
    }
}

fn cmd_stats(args: &[String]) -> i32 {
    let mut session: Option<String> = None;
    let mut as_json = false;
    let mut reset = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = Some(val.clone());
                }
            }
            "--json" => as_json = true,
            "--reset" => reset = true,
            "--project" => {
                // Kept for CLI ergonomics; ledger already operates across workspace sessions.
            }
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    if reset {
        if let Err(err) = engine.ledger().reset() {
            eprintln!("{err}");
            return 1;
        }
        if as_json {
            println!("{}", json!({ "ok": true, "reset": true }));
        } else {
            println!("Context ledger reset.");
        }
        return 0;
    }

    let mut snap = match engine.ledger().snapshot(session.as_deref()) {
        Ok(s) => s,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };
    let home = resolve_home_dir();
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());
    snap.discovery = discover_from_host(&home, &workspace);
    snap.audit = audit_host_prompts(&home, &workspace);

    if as_json {
        println!("{}", serde_json::to_string_pretty(&snap).unwrap_or_default());
    } else {
        println!(
            "Kite Context Engine v{} — Lifetime saved: {} tokens ({:.1}%, ~${:.2}) across {} requests | Cache hits: {} ({:.1}%)",
            snap.engine_version,
            snap.lifetime.tokens_saved,
            snap.lifetime.savings_percent,
            snap.lifetime.estimated_usd_saved,
            snap.lifetime.requests,
            snap.lifetime.cache_hits,
            snap.lifetime.cache_hit_rate
        );
        if let Some(sid) = &snap.active_session_id {
            println!(
                "Session ({sid}): {} tokens saved ({:.1}%) across {} requests",
                snap.session.tokens_saved, snap.session.savings_percent, snap.session.requests
            );
        }
        for model in &snap.models {
            println!(
                "  model {}: {} tokens saved ({} reqs, ~${:.2})",
                model.model, model.tokens_saved, model.requests, model.savings_usd
            );
        }
    }
    let _ = std::io::stdout().flush();
    0
}

fn cmd_init(args: &[String], roaming_dir: &Path) -> i32 {
    let mut target_str = "all".to_string();
    let mut check_only = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    target_str = val.clone();
                } else {
                    eprintln!("--agent requires a target name");
                    return 2;
                }
            }
            "--check" => check_only = true,
            flag => {
                eprintln!("Unknown option: {flag}");
                return 2;
            }
        }
        i += 1;
    }

    let target = match AgentTarget::parse(&target_str) {
        Ok(t) => t,
        Err(err) => {
            eprintln!("{err}");
            return 2;
        }
    };

    let home = resolve_home_dir();
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());
    match apply_agent_setup(target, &home, &workspace, check_only) {
        Ok(actions) => {
            if !check_only {
                let shim_dir = roaming_dir.join("bin");
                let _ = crate::user_path::ensure_kite_bin_on_user_path(&shim_dir);
            }
            println!("{}", serde_json::to_string_pretty(&actions).unwrap_or_default());
            0
        }
        Err(err) => {
            eprintln!("{err}");
            1
        }
    }
}

pub fn is_ctx_hook_disabled_by_env() -> bool {
    if std::env::var("KITE_CTX_DISABLED").ok().as_deref() == Some("1") {
        return true;
    }
    std::env::var("KITE_DISABLED_PLUGINS")
        .ok()
        .is_some_and(|raw| {
            raw.split(',')
                .map(|s| s.trim().to_ascii_lowercase())
                .any(|p| p == "kite-ctx" || p == "ctx")
        })
}

fn emit_ctx_fail_open(agent_hint: Option<AgentTarget>) {
    if let Some(fallback) = kite_ctx::hooks::fail_open_response(agent_hint) {
        println!("{fallback}");
        let _ = std::io::stdout().flush();
    }
}

fn read_stdin_json_early_exit(override_input: Option<&str>) -> String {
    if let Some(s) = override_input {
        return s.to_string();
    }
    let mut stdin = std::io::stdin();
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 4096];
    const MAX_STDIN_BYTES: usize = 256 * 1024;
    while buf.len() < MAX_STDIN_BYTES {
        match stdin.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                let take = n.min(MAX_STDIN_BYTES - buf.len());
                buf.extend_from_slice(&chunk[..take]);
                if let Ok(text) = std::str::from_utf8(&buf) {
                    let trimmed = text.trim_start_matches('\u{feff}').trim();
                    if trimmed.starts_with('{')
                        && trimmed.ends_with('}')
                        && serde_json::from_str::<serde_json::Value>(trimmed)
                            .is_ok_and(|v| v.is_object())
                    {
                        break;
                    }
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn cmd_session_start(args: &[String], stdin_override: Option<&str>) -> i32 {
    if is_ctx_hook_disabled_by_env() {
        println!("{{}}");
        let _ = std::io::stdout().flush();
        return 0;
    }

    let mut explicit_cwd: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--cwd" {
            i += 1;
            if let Some(val) = args.get(i) {
                explicit_cwd = Some(val.clone());
            }
        }
        i += 1;
    }

    let opts = SnapshotOptions::default();
    let output = if let Some(dir) = explicit_cwd {
        let snap = build_workspace_snapshot(std::path::Path::new(&dir), &opts);
        format_antigravity_session_start_json(&snap)
    } else {
        let raw = read_stdin_json_early_exit(stdin_override);
        evaluate_session_start_input(&raw, &opts)
    };
    println!("{output}");
    let _ = std::io::stdout().flush();
    0
}

fn cmd_hook_rewrite(args: &[String], stdin_override: Option<&str>) -> i32 {
    let mut agent_hint: Option<AgentTarget> = None;
    let mut command_override: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent_hint = AgentTarget::parse(val).ok();
                }
            }
            "--command" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    command_override = Some(val.clone());
                }
            }
            _ => {}
        }
        i += 1;
    }

    if is_ctx_hook_disabled_by_env() {
        emit_ctx_fail_open(agent_hint);
        return 0;
    }

    let input = if command_override.is_some() {
        String::new()
    } else {
        match read_stdin_string(stdin_override) {
            Ok(s) => s,
            Err(_) => {
                emit_ctx_fail_open(agent_hint);
                return 0;
            }
        }
    };

    if let Some(output) = evaluate_hook_input(agent_hint, &input, command_override.as_deref()) {
        println!("{output}");
        let _ = std::io::stdout().flush();
    }
    0
}

fn cmd_mcp_proxy(args: &[String]) -> i32 {
    let mut server_name = "stdio".to_string();
    let mut min_bytes = DEFAULT_MCP_MIN_BYTES;
    let mut session = env_or_default("KITE_SESSION_ID", "default");
    let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
    let mut provider = env_or_default("KITE_PROVIDER", "local");
    let mut model = env_or_default("KITE_MODEL", "unknown");
    let mut command_args: Vec<String> = Vec::new();

    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--" {
            command_args.extend(args[i + 1..].iter().cloned());
            break;
        }
        match arg {
            "--server" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    server_name = val.clone();
                }
            }
            "--min-bytes" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    if let Ok(parsed) = val.parse::<usize>() {
                        min_bytes = parsed;
                    }
                }
            }
            "--session" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    session = val.clone();
                }
            }
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--provider" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    provider = val.clone();
                }
            }
            "--model" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    model = val.clone();
                }
            }
            _ => {
                command_args.extend(args[i..].iter().cloned());
                break;
            }
        }
        i += 1;
    }

    if command_args.is_empty() {
        eprintln!("Usage: kite ctx mcp-proxy [--server <name>] [--min-bytes <n>] -- <command...>");
        return 2;
    }

    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };

    match run_mcp_stdio_proxy(
        &engine,
        &server_name,
        min_bytes,
        &command_args,
        &session,
        &agent,
        &provider,
        &model,
    ) {
        Ok(code) => code,
        Err(err) => {
            eprintln!("MCP proxy failed: {err}");
            1
        }
    }
}

fn cmd_discover(args: &[String]) -> i32 {
    let as_json = args.iter().any(|a| a == "--json");
    let home = resolve_home_dir();
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());
    let summary = discover_from_host(&home, &workspace);

    if as_json {
        println!("{}", serde_json::to_string_pretty(&summary).unwrap_or_default());
    } else {
        println!(
            "Kite Context Discovery — Scanned: {} commands | Optimized: {} | Missed: {} (~{} tokens)",
            summary.scanned_commands,
            summary.already_optimized,
            summary.missed_commands,
            summary.estimated_missed_tokens
        );
        for cand in &summary.top_candidates {
            println!(
                "  {} — {}x (~{} tokens)",
                cand.command, cand.count, cand.estimated_missed_tokens
            );
        }
    }
    let _ = std::io::stdout().flush();
    0
}

fn cmd_audit(args: &[String]) -> i32 {
    let as_json = args.iter().any(|a| a == "--json");
    let apply_fix = args.iter().any(|a| a == "--fix");
    let home = resolve_home_dir();
    let workspace = std::env::current_dir().unwrap_or_else(|_| home.clone());

    if apply_fix {
        match fix_host_prompts(&home, &workspace) {
            Ok(res) => {
                if as_json {
                    println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                } else {
                    println!(
                        "Turn-0 Audit Fix — Removed {} block(s) across {} file(s), reclaimed ~{} tokens (remaining waste ~{} tokens)",
                        res.removed_blocks,
                        res.modified_files.len(),
                        res.tokens_reclaimed,
                        res.after.wasted_tokens
                    );
                    for f in &res.modified_files {
                        println!("  updated: {f}");
                    }
                }
                let _ = std::io::stdout().flush();
                return 0;
            }
            Err(err) => {
                eprintln!("Audit fix failed: {err}");
                return 1;
            }
        }
    }

    let summary = audit_host_prompts(&home, &workspace);
    if as_json {
        println!("{}", serde_json::to_string_pretty(&summary).unwrap_or_default());
    } else {
        println!(
            "Turn-0 Prompt Audit — {} file(s) (~{} static tokens) | Wasted: ~{} tokens (duplicates: {}, stale: {}, oversized: {})",
            summary.total_files,
            summary.total_tokens,
            summary.wasted_tokens,
            summary.duplicate_blocks,
            summary.stale_blocks,
            summary.oversized_files
        );
        for f in &summary.findings {
            let tag = if f.fixable { "[fixable]" } else { "[advisory]" };
            println!(
                "  {} {} ({}) — {}: ~{} tokens ({})",
                tag, f.kind, f.agent, f.label, f.wasted_tokens, f.path
            );
        }
    }
    let _ = std::io::stdout().flush();
    0
}

fn cmd_benchmark(args: &[String]) -> i32 {
    let mut recent: Option<usize> = None;
    let mut since_iso: Option<String> = None;
    let mut before_path: Option<String> = None;
    let mut after_path: Option<String> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--recent" => {
                i += 1;
                if let Some(val) = args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    recent = Some(val.max(1));
                }
            }
            "--since" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    since_iso = Some(val.clone());
                }
            }
            "--before" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    before_path = Some(val.clone());
                }
            }
            "--after" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    after_path = Some(val.clone());
                }
            }
            "--json" => as_json = true,
            _ => {}
        }
        i += 1;
    }

    let opts = BenchmarkOptions { recent, since_iso };
    if let (Some(b), Some(a)) = (before_path, after_path) {
        let before = analyze_transcript_files(&[std::path::PathBuf::from(b)], &opts);
        let after = analyze_transcript_files(&[std::path::PathBuf::from(a)], &opts);
        let cmp = compare_benchmarks(&before, &after);
        if as_json {
            println!("{}", serde_json::to_string_pretty(&cmp).unwrap_or_default());
        } else {
            println!("{}", format_comparison_markdown(&cmp));
        }
        let _ = std::io::stdout().flush();
        return 0;
    }

    let home = resolve_home_dir();
    let summary = analyze_local_transcripts(&home, &opts);
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&summary).unwrap_or_default()
        );
    } else {
        println!("{}", format_benchmark_markdown(&summary));
    }
    let _ = std::io::stdout().flush();
    0
}

fn cmd_doctor(args: &[String]) -> i32 {
    let as_json = args.iter().any(|a| a == "--json");
    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            if as_json {
                println!("{}", json!({ "ok": false, "error": err }));
            } else {
                eprintln!("{err}");
            }
            return 1;
        }
    };
    let home = resolve_home_dir();
    let ws = std::env::current_dir().unwrap_or_else(|_| home.clone());
    let report = run_doctor(&engine, &home, &ws);
    if as_json {
        println!(
            "{}",
            serde_json::to_string_pretty(&report).unwrap_or_default()
        );
    } else {
        println!("{}", format_doctor_text(&report));
    }
    let _ = std::io::stdout().flush();
    if report.ok { 0 } else { 1 }
}

fn cmd_tool(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx tool <search|outline|slice|check> [options...]");
        return 2;
    };
    let rest = &args[1..];
    let session = Some(env_or_default("KITE_SESSION_ID", "default"));
    let agent = Some(env_or_default("KITE_AGENT_NAME", "cli"));
    let provider = Some(env_or_default("KITE_PROVIDER", "local"));
    let model = Some(env_or_default("KITE_MODEL", "unknown"));
    let engine = open_engine().ok();

    match sub {
        "search" => {
            let mut cwd: Option<String> = None;
            let mut cur_path: Option<String> = None;
            let mut max_bytes: Option<usize> = None;
            let mut fresh = false;
            let mut queries: Vec<SearchQueryItem> = Vec::new();
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--fresh" => fresh = true,
                    "--cwd" => {
                        i += 1;
                        cwd = rest.get(i).cloned();
                    }
                    "--path" => {
                        i += 1;
                        cur_path = rest.get(i).cloned();
                    }
                    "--max-bytes" => {
                        i += 1;
                        max_bytes = rest.get(i).and_then(|v| v.parse::<usize>().ok());
                    }
                    "--text" | "--regex" | "--glob" | "--fuzzy" | "--git" | "--codegraph" => {
                        let qtype = rest[i].trim_start_matches("--").to_string();
                        i += 1;
                        if let Some(pat) = rest.get(i) {
                            queries.push(SearchQueryItem {
                                query_type: qtype,
                                pattern: pat.clone(),
                                path: cur_path.clone(),
                                glob: None,
                                file_type: None,
                                multiline: None,
                                output_mode: None,
                                sort_by: None,
                                case_sensitive: None,
                                context_lines: None,
                                max_results: None,
                            });
                        }
                    }
                    other => {
                        queries.push(SearchQueryItem {
                            query_type: "text".to_string(),
                            pattern: other.to_string(),
                            path: cur_path.clone(),
                            glob: None,
                            file_type: None,
                            multiline: None,
                            output_mode: None,
                            sort_by: None,
                            case_sensitive: None,
                            context_lines: None,
                            max_results: None,
                        });
                    }
                }
                i += 1;
            }
            if queries.is_empty() {
                eprintln!("Usage: kite ctx tool search [--cwd <dir>] [--path <subpath>] [--text|--regex|--glob|--fuzzy|--git|--codegraph <pattern>]...");
                return 2;
            }
            let res = execute_batch_search(
                engine.as_ref(),
                &BatchSearchRequest {
                    cwd,
                    queries,
                    max_bytes,
                    fresh: fresh.then_some(true),
                    session_id: session,
                    agent,
                    provider,
                    model,
                },
            );
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            0
        }
        "outline" => {
            let mut cwd: Option<String> = None;
            let mut fresh = false;
            let mut max_bytes: Option<usize> = None;
            let mut paths = Vec::new();
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--cwd" => {
                        i += 1;
                        cwd = rest.get(i).cloned();
                    }
                    "--fresh" => fresh = true,
                    "--max-bytes" => {
                        i += 1;
                        max_bytes = rest.get(i).and_then(|v| v.parse::<usize>().ok());
                    }
                    other => paths.push(other.to_string()),
                }
                i += 1;
            }
            if paths.is_empty() {
                eprintln!("Usage: kite ctx tool outline [--cwd <dir>] [--fresh] <file1> [file2...]");
                return 2;
            }
            let res = execute_outline(
                engine.as_ref(),
                &OutlineRequest {
                    cwd,
                    paths,
                    max_bytes,
                    fresh: Some(fresh),
                    session_id: session,
                    agent,
                    provider,
                    model,
                    skip_read_cache_dedup: false,
                },
            );
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            0
        }
        "slice" => {
            let mut cwd: Option<String> = None;
            let mut fresh = false;
            let mut max_bytes: Option<usize> = None;
            let mut outlines = Vec::new();
            let mut line_ranges = Vec::new();
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--cwd" => {
                        i += 1;
                        cwd = rest.get(i).cloned();
                    }
                    "--fresh" => fresh = true,
                    "--max-bytes" => {
                        i += 1;
                        max_bytes = rest.get(i).and_then(|v| v.parse::<usize>().ok());
                    }
                    "--outline" => {
                        i += 1;
                        if let Some(p) = rest.get(i) {
                            outlines.push(p.clone());
                        }
                    }
                    other => line_ranges.push(other.to_string()),
                }
                i += 1;
            }
            if outlines.is_empty() && line_ranges.is_empty() {
                eprintln!("Usage: kite ctx tool slice [--cwd <dir>] [--outline <file>] <path:start-end>...");
                return 2;
            }
            let res = execute_read_slices(
                engine.as_ref(),
                &ReadSlicesRequest {
                    cwd,
                    outlines: (!outlines.is_empty()).then_some(outlines),
                    slices: None,
                    line_ranges: (!line_ranges.is_empty()).then_some(line_ranges),
                    max_bytes,
                    fresh: Some(fresh),
                    session_id: session,
                    agent,
                    provider,
                    model,
                    skip_read_cache_dedup: false,
                },
            );
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            0
        }
        "check" => {
            let mut cwd: Option<String> = None;
            let mut output_mode = "compact".to_string();
            let mut concurrency: Option<usize> = None;
            let mut timeout_sec: Option<u64> = None;
            let mut max_bytes: Option<usize> = None;
            let mut fresh = false;
            let mut commands = Vec::new();
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--fresh" => fresh = true,
                    "--cwd" => {
                        i += 1;
                        cwd = rest.get(i).cloned();
                    }
                    "--compact" => output_mode = "compact".to_string(),
                    "--full" => output_mode = "full".to_string(),
                    "--concurrency" => {
                        i += 1;
                        concurrency = rest.get(i).and_then(|v| v.parse::<usize>().ok());
                    }
                    "--timeout" => {
                        i += 1;
                        timeout_sec = rest.get(i).and_then(|v| v.parse::<u64>().ok());
                    }
                    "--max-bytes" => {
                        i += 1;
                        max_bytes = rest.get(i).and_then(|v| v.parse::<usize>().ok());
                    }
                    other => commands.push(CheckCommandItem {
                        name: None,
                        command: other.to_string(),
                        cwd: None,
                        timeout_sec: None,
                    }),
                }
                i += 1;
            }
            if commands.is_empty() {
                eprintln!("Usage: kite ctx tool check [--cwd <dir>] [--compact|--full] <cmd1> [cmd2...]");
                return 2;
            }
            let res = execute_run_checks(
                engine.as_ref(),
                &RunChecksRequest {
                    cwd,
                    commands,
                    concurrency,
                    timeout_sec,
                    output_mode: Some(output_mode),
                    max_bytes,
                    fresh: fresh.then_some(true),
                    session_id: session,
                    agent,
                    provider,
                    model,
                },
            );
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            if res.failed > 0 { 1 } else { 0 }
        }
        other => {
            eprintln!("Unknown `kite ctx tool` target: {other} (expected search|outline|slice|check)");
            2
        }
    }
}

fn cmd_kv_check(args: &[String], stdin_override: Option<&str>) -> i32 {
    let mut file_path: Option<String> = None;
    let mut i = 0;
    while i < args.len() {
        if args[i] == "--file" {
            i += 1;
            file_path = args.get(i).cloned();
        }
        i += 1;
    }

    let text = match file_path {
        Some(path) => match std::fs::read_to_string(&path) {
            Ok(s) => s,
            Err(err) => {
                eprintln!("Failed to read {path}: {err}");
                return 1;
            }
        },
        None => match read_stdin_string(stdin_override) {
            Ok(s) => s,
            Err(err) => {
                eprintln!("{err}");
                return 1;
            }
        },
    };

    let findings = scan_volatile_tokens(&text);
    println!("{}", serde_json::to_string_pretty(&findings).unwrap_or_default());
    0
}

fn cmd_browser(args: &[String], stdin_override: Option<&str>) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx browser <snapshot|recipes|cost|invalidate> [options]");
        return 2;
    };
    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };
    match sub {
        "snapshot" => {
            let mut url = String::new();
            let mut tab_id = "default".to_string();
            let mut title = String::new();
            let mut session = env_or_default("KITE_SESSION_ID", "default");
            let mut agent = env_or_default("KITE_AGENT_NAME", "cli");
            let mut provider = env_or_default("KITE_PROVIDER", "local");
            let mut model = env_or_default("KITE_MODEL", "unknown");
            let mut mode_str = "auto".to_string();
            let mut fresh = false;
            let mut file_path: Option<String> = None;
            let mut as_json = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--url" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            url = v.clone();
                        }
                    }
                    "--tab" | "--tab-id" | "--surface-id" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            tab_id = v.clone();
                        }
                    }
                    "--title" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            title = v.clone();
                        }
                    }
                    "--session" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            session = v.clone();
                        }
                    }
                    "--agent" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            agent = v.clone();
                        }
                    }
                    "--provider" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            provider = v.clone();
                        }
                    }
                    "--model" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            model = v.clone();
                        }
                    }
                    "--mode" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            mode_str = v.clone();
                        }
                    }
                    "--fresh" => fresh = true,
                    "--json" => as_json = true,
                    "--file" => {
                        i += 1;
                        file_path = args.get(i).cloned();
                    }
                    other => {
                        eprintln!("Unknown option for `kite ctx browser snapshot`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            if url.trim().is_empty() {
                eprintln!("`kite ctx browser snapshot` requires `--url <url>`.");
                return 2;
            }
            let raw = match file_path {
                Some(path) => match std::fs::read_to_string(&path) {
                    Ok(s) => s,
                    Err(err) => {
                        eprintln!("Failed to read {path}: {err}");
                        return 1;
                    }
                },
                None => match read_stdin_string(stdin_override) {
                    Ok(s) => s,
                    Err(err) => {
                        eprintln!("{err}");
                        return 1;
                    }
                },
            };
            let nodes: Vec<kite_ctx::browser_cache::AxNode> = match serde_json::from_str(&raw) {
                Ok(n) => n,
                Err(err) => {
                    eprintln!("Invalid AxNode JSON array: {err}");
                    return 2;
                }
            };
            let input = kite_ctx::browser_cache::BrowserSnapshotInput {
                session_id: session,
                tab_id,
                url,
                title: if title.trim().is_empty() {
                    None
                } else {
                    Some(title)
                },
                raw_text: String::new(),
                nodes: Some(nodes),
                mode: kite_ctx::browser_cache::BrowserReadMode::from_str_lossy(&mode_str),
                fresh,
                agent,
                provider,
                model,
            };
            match engine
                .browser_cache()
                .ingest_snapshot(&input, &engine.ccr(), &engine.ledger())
            {
                Ok(res) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "ok": true,
                                "outcome": format!("{:?}", res.outcome),
                                "fullHash": res.full_hash,
                                "structureHash": res.structure_hash,
                                "rawTokens": res.raw_tokens,
                                "deliveredTokens": res.delivered_tokens,
                                "tokensSaved": res.tokens_saved,
                                "content": res.text,
                            }))
                            .unwrap_or_default()
                        );
                    } else {
                        println!("{}", res.text);
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Browser snapshot compression failed: {err}");
                    1
                }
            }
        }
        "recipes" => {
            let mut origin = String::new();
            let mut as_json = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--origin" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            origin = v.clone();
                        }
                    }
                    "--json" => as_json = true,
                    other if !other.starts_with('-') && origin.is_empty() => {
                        origin = other.to_string();
                    }
                    other => {
                        eprintln!("Unknown option for `kite ctx browser recipes`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            if origin.trim().is_empty() {
                eprintln!("`kite ctx browser recipes` requires `--origin <origin>`.");
                return 2;
            }
            match engine.browser_recipes().list_for_origin(&origin) {
                Ok(recipes) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&recipes).unwrap_or_default()
                        );
                    } else if recipes.is_empty() {
                        println!("No browser recipes stored for origin {origin}.");
                    } else {
                        for r in &recipes {
                            println!(
                                "{} [{}] steps={} ok={} fail={} quarantined={}",
                                r.recipe_key,
                                r.intent,
                                r.steps.len(),
                                r.success_count,
                                r.failure_count,
                                r.quarantined
                            );
                        }
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to list browser recipes: {err}");
                    1
                }
            }
        }
        "invalidate" => {
            let mut tab_id = String::new();
            let mut session = env_or_default("KITE_SESSION_ID", "default");
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--tab" | "--tab-id" | "--surface-id" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            tab_id = v.clone();
                        }
                    }
                    "--session" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            session = v.clone();
                        }
                    }
                    other if !other.starts_with('-') && tab_id.is_empty() => {
                        tab_id = other.to_string();
                    }
                    other => {
                        eprintln!("Unknown option for `kite ctx browser invalidate`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            if tab_id.trim().is_empty() {
                eprintln!("`kite ctx browser invalidate` requires `--tab <id>`.");
                return 2;
            }
            match engine.browser_cache().invalidate_tab(&session, &tab_id) {
                Ok(deleted) => {
                    println!(
                        "{}",
                        json!({ "ok": true, "sessionId": session, "tabId": tab_id, "invalidated": deleted })
                    );
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to invalidate tab cache: {err}");
                    1
                }
            }
        }
        "cost" => {
            let mut session: Option<String> = None;
            let mut limit: usize = 20;
            let mut as_json = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--session" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            session = Some(v.clone());
                        }
                    }
                    "--limit" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            if let Ok(n) = v.parse::<usize>() {
                                limit = n.clamp(1, 100);
                            }
                        }
                    }
                    "--json" => as_json = true,
                    other => {
                        eprintln!("Unknown option for `kite ctx browser cost`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            match engine.browser_cost().summary(session.as_deref(), limit) {
                Ok(summary) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&summary).unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Browser Economics — Lifetime: actual ${:.4} vs baseline ${:.4} (saved ${:.4}, {:.1}% | {} runs, {} ops) | Session: ${:.4} vs ${:.4} (saved {:.1}%)",
                            summary.lifetime.actual_usd,
                            summary.lifetime.baseline_usd,
                            summary.lifetime.saved_usd,
                            summary.lifetime.cost_reduction_pct,
                            summary.lifetime.runs,
                            summary.lifetime.action_count,
                            summary.session.actual_usd,
                            summary.session.baseline_usd,
                            summary.session.cost_reduction_pct,
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to read browser cost summary: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx browser` subcommand: {other}");
            2
        }
    }
}

fn cmd_android(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx android cost [--session <id>] [--limit <n>] [--json]");
        return 2;
    };
    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };
    match sub {
        "cost" => {
            let mut session: Option<String> = None;
            let mut limit: usize = 20;
            let mut as_json = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--session" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            session = Some(v.clone());
                        }
                    }
                    "--limit" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            if let Ok(n) = v.parse::<usize>() {
                                limit = n.clamp(1, 100);
                            }
                        }
                    }
                    "--json" => as_json = true,
                    other => {
                        eprintln!("Unknown option for `kite ctx android cost`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            match engine
                .browser_cost()
                .summary_for_origin_prefix("android://", session.as_deref(), limit)
            {
                Ok(summary) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&summary).unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Android Economics — Lifetime: actual ${:.4} vs baseline ${:.4} (saved ${:.4}, {:.1}% | {} runs, {} ops) | Session: ${:.4} vs ${:.4} (saved {:.1}%)",
                            summary.lifetime.actual_usd,
                            summary.lifetime.baseline_usd,
                            summary.lifetime.saved_usd,
                            summary.lifetime.cost_reduction_pct,
                            summary.lifetime.runs,
                            summary.lifetime.action_count,
                            summary.session.actual_usd,
                            summary.session.baseline_usd,
                            summary.session.cost_reduction_pct,
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to read Android cost summary: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx android` subcommand: {other}");
            2
        }
    }
}

fn cmd_pricing(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx pricing <list|set> [options]");
        return 2;
    };
    let engine = match open_engine() {
        Ok(e) => e,
        Err(err) => {
            eprintln!("{err}");
            return 1;
        }
    };
    match sub {
        "list" => {
            let as_json = args.iter().any(|a| a == "--json");
            match engine.browser_cost().list_pricing() {
                Ok(rows) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&rows).unwrap_or_default()
                        );
                    } else {
                        for r in &rows {
                            println!(
                                "{:<12} in=${:.3}/1M cached=${:.3}/1M out=${:.3}/1M img={}tok",
                                r.model_pattern,
                                r.input_usd_per_1m,
                                r.cached_input_usd_per_1m,
                                r.output_usd_per_1m,
                                r.image_tokens_per_shot
                            );
                        }
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to list pricing: {err}");
                    1
                }
            }
        }
        "set" => {
            let mut pattern = String::new();
            let mut input_usd: Option<f64> = None;
            let mut cached_usd: Option<f64> = None;
            let mut output_usd: Option<f64> = None;
            let mut image_tokens: usize = 1300;
            let mut as_json = false;
            let mut i = 1;
            while i < args.len() {
                match args[i].as_str() {
                    "--model" | "--pattern" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            pattern = v.clone();
                        }
                    }
                    "--input" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            input_usd = v.parse::<f64>().ok();
                        }
                    }
                    "--cached" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            cached_usd = v.parse::<f64>().ok();
                        }
                    }
                    "--output" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            output_usd = v.parse::<f64>().ok();
                        }
                    }
                    "--image-tokens" => {
                        i += 1;
                        if let Some(v) = args.get(i) {
                            if let Ok(n) = v.parse::<usize>() {
                                image_tokens = n;
                            }
                        }
                    }
                    "--json" => as_json = true,
                    other => {
                        eprintln!("Unknown option for `kite ctx pricing set`: {other}");
                        return 2;
                    }
                }
                i += 1;
            }
            let Some(inp) = input_usd else {
                eprintln!("`kite ctx pricing set` requires `--model <pattern>` and `--input <usd_per_1m>`.");
                return 2;
            };
            let row = ModelPricingRow {
                model_pattern: pattern,
                input_usd_per_1m: inp,
                cached_input_usd_per_1m: cached_usd.unwrap_or(inp * 0.25),
                output_usd_per_1m: output_usd.unwrap_or(inp * 4.0),
                image_tokens_per_shot: image_tokens,
                updated_at: 0,
            };
            match engine.browser_cost().upsert_pricing(row) {
                Ok(saved) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&saved).unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Updated pricing for `{}`: in=${:.3}/1M cached=${:.3}/1M out=${:.3}/1M img={}tok",
                            saved.model_pattern,
                            saved.input_usd_per_1m,
                            saved.cached_input_usd_per_1m,
                            saved.output_usd_per_1m,
                            saved.image_tokens_per_shot
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to save pricing: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx pricing` subcommand: {other}");
            2
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Mutex, OnceLock};

    fn env_lock() -> &'static Mutex<()> {
        static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
    }

    struct TestDir(std::path::PathBuf);
    impl TestDir {
        fn new(tag: &str) -> Self {
            let p = std::env::temp_dir().join(format!(
                "kite_{tag}_{}_{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&p).unwrap();
            Self(p)
        }
        fn path(&self) -> &std::path::Path {
            &self.0
        }
    }
    impl Drop for TestDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn cli_read_exec_compress_share_and_stats_roundtrip() {
        let _guard = env_lock().lock().unwrap();
        let dir = TestDir::new("ctx_cli");
        let db = dir.path().join("cli_test.db");
        let sample = dir.path().join("code.rs");
        std::fs::write(
            &sample,
            "pub fn hello() -> usize {\n    42\n}\npub fn bye() -> usize {\n    99\n}\n",
        )
        .unwrap();

        let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

        let args_read: Vec<String> = vec![
            "read".into(),
            sample.to_string_lossy().into_owned(),
            "--mode".into(),
            "signatures".into(),
            "--session".into(),
            "cli-s1".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_read, None), 0);

        let args_share_put: Vec<String> = vec![
            "share".into(),
            "put".into(),
            "findings".into(),
            "--scope".into(),
            "session".into(),
            "--scope-id".into(),
            "cli-s1".into(),
            "--content".into(),
            "line 1\nline 1\nline 1\n".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_share_put, None), 0);

        let args_share_get: Vec<String> = vec![
            "share".into(),
            "get".into(),
            "findings".into(),
            "--scope".into(),
            "session".into(),
            "--scope-id".into(),
            "cli-s1".into(),
            "--full".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_share_get, None), 0);

        let args_stats: Vec<String> = vec!["stats".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_stats, None), 0);

        let args_browser_snap: Vec<String> = vec![
            "browser".into(),
            "snapshot".into(),
            "--url".into(),
            "http://localhost:5173/dashboard".into(),
            "--tab".into(),
            "tab-cli-1".into(),
            "--session".into(),
            "cli-s1".into(),
            "--json".into(),
        ];
        let ax_nodes_json = r#"[{"ref_id":"@e1","role":"button","name":"Run Tests","value":null,"landmark":"main","frame_id":"main","depth":1,"sibling_ordinal":0,"interactive":true,"disabled":false,"checked":null,"expanded":null,"stable_key":"k-run-tests"}]"#;
        assert_eq!(run_ctx_cli_with_io(&args_browser_snap, Some(ax_nodes_json)), 0);
        // Second identical snapshot hits unchanged stub cleanly
        assert_eq!(run_ctx_cli_with_io(&args_browser_snap, Some(ax_nodes_json)), 0);

        let args_browser_recipes: Vec<String> = vec![
            "browser".into(),
            "recipes".into(),
            "--origin".into(),
            "http://localhost:5173".into(),
            "--json".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_browser_recipes, None), 0);

        let args_browser_inv: Vec<String> = vec![
            "browser".into(),
            "invalidate".into(),
            "--tab".into(),
            "tab-cli-1".into(),
            "--session".into(),
            "cli-s1".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_browser_inv, None), 0);

        let args_pricing_set: Vec<String> = vec![
            "pricing".into(),
            "set".into(),
            "--model".into(),
            "flash".into(),
            "--input".into(),
            "0.45".into(),
            "--image-tokens".into(),
            "850".into(),
            "--json".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_pricing_set, None), 0);

        let args_pricing_list: Vec<String> = vec!["pricing".into(), "list".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_pricing_list, None), 0);

        let args_browser_cost: Vec<String> =
            vec!["browser".into(), "cost".into(), "--session".into(), "cli-s1".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_browser_cost, None), 0);

        let args_android_cost: Vec<String> =
            vec!["android".into(), "cost".into(), "--session".into(), "cli-a1".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_android_cost, None), 0);

        let args_discover: Vec<String> = vec!["discover".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_discover, None), 0);

        let args_audit: Vec<String> = vec!["audit".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_audit, None), 0);

        let args_bench: Vec<String> = vec!["benchmark".into(), "--recent".into(), "2".into(), "--json".into()];
        assert_eq!(run_ctx_cli_with_io(&args_bench, None), 0);

        let args_doctor: Vec<String> = vec!["doctor".into(), "--json".into()];
        let doctor_code = run_ctx_cli_with_io(&args_doctor, None);
        assert!(doctor_code == 0 || doctor_code == 1);

        let args_tool_search: Vec<String> = vec![
            "tool".into(),
            "search".into(),
            "--cwd".into(),
            dir.path().to_string_lossy().into_owned(),
            "--text".into(),
            "hello".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_tool_search, None), 0);

        let args_tool_outline: Vec<String> = vec![
            "tool".into(),
            "outline".into(),
            "--cwd".into(),
            dir.path().to_string_lossy().into_owned(),
            sample.to_string_lossy().into_owned(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_tool_outline, None), 0);

        let args_session_start: Vec<String> = vec!["session-start".into()];
        assert_eq!(
            run_ctx_cli_with_io(
                &args_session_start,
                Some(&serde_json::json!({ "cwd": dir.path().to_string_lossy() }).to_string())
            ),
            0
        );
        assert_eq!(run_ctx_cli_with_io(&args_session_start, Some("{bad json")), 0);

        let args_hook_agy: Vec<String> =
            vec!["hook-rewrite".into(), "--agent".into(), "antigravity".into()];
        assert_eq!(
            run_ctx_cli_with_io(
                &args_hook_agy,
                Some(r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"cargo test"}}}"#)
            ),
            0
        );

        let args_hook_oc: Vec<String> = vec![
            "hook-rewrite".into(),
            "--agent".into(),
            "opencode".into(),
            "--command".into(),
            "git status".into(),
        ];
        assert_eq!(run_ctx_cli_with_io(&args_hook_oc, None), 0);

        // Exec propagates child exit code faithfully
        let exec_cmd = if cfg!(windows) {
            vec!["exec".into(), "--".into(), "cmd".into(), "/C".into(), "exit 7".into()]
        } else {
            vec!["exec".into(), "--".into(), "sh".into(), "-c".into(), "exit 7".into()]
        };
        assert_eq!(run_ctx_cli_with_io(&exec_cmd, None), 7);

        // Disabled via KITE_DISABLED_PLUGINS or KITE_CTX_DISABLED must fail-open without rewriting
        let prev_disabled = std::env::var("KITE_DISABLED_PLUGINS").ok();
        std::env::set_var("KITE_DISABLED_PLUGINS", "kite-ctx");
        assert!(is_ctx_hook_disabled_by_env());
        assert_eq!(
            run_ctx_cli_with_io(
                &args_hook_agy,
                Some(r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"cargo test"}}}"#)
            ),
            0
        );
        if let Some(prev) = prev_disabled {
            std::env::set_var("KITE_DISABLED_PLUGINS", prev);
        } else {
            std::env::remove_var("KITE_DISABLED_PLUGINS");
        }
        assert!(!is_ctx_hook_disabled_by_env());

        if let Some(prev) = prev_db {
            std::env::set_var(kite_ctx::ENV_DB_PATH, prev);
        } else {
            std::env::remove_var(kite_ctx::ENV_DB_PATH);
        }
    }

    #[cfg(windows)]
    #[test]
    fn ctx_exec_spawn_uses_create_no_window_without_detached_process() {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        let flags = ctx_exec_creation_flags();
        assert_ne!(flags & CREATE_NO_WINDOW, 0);
        assert_eq!(flags & DETACHED_PROCESS, 0);

        let out = spawn_child_command(
            "cmd",
            &["/C".to_string(), "echo ctx-hidden-ok".to_string()],
        )
        .expect("ctx exec child should run");
        assert!(out.status.success());
        assert!(String::from_utf8_lossy(&out.stdout).contains("ctx-hidden-ok"));
    }
}
