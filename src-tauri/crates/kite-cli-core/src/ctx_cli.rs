//! CLI command dispatcher for `kite ctx ...` backed by the `kite-ctx` crate.

use std::io::{Read, Write};
use std::path::{Path, PathBuf};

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

#[cfg(test)]
fn app_data_folder() -> &'static str {
    crate::user_path::app_data_folder_name(cfg!(windows), cfg!(debug_assertions))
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
        crate::user_path::kite_app_data_dir(cfg!(debug_assertions))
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
        "facts" | "microskills" => cmd_facts(&args[1..]),
        "toolprune" => cmd_toolprune(&args[1..]),
        "loopguard" => cmd_loopguard(&args[1..]),
        "fold" => cmd_fold(&args[1..]),
        "config" => cmd_config(&args[1..]),
        "hook-event" => cmd_hook_event(&args[1..], stdin_override),
        "tool" => cmd_tool(&args[1..]),
        "kv-check" => cmd_kv_check(&args[1..], stdin_override),
        "browser" => cmd_browser(&args[1..], stdin_override),
        "android" => cmd_android(&args[1..]),
        "pricing" => cmd_pricing(&args[1..]),
        "cache-report" => cmd_cache_report(&args[1..]),
        "cache-diff" => cmd_cache_diff(&args[1..]),
        "storage" => cmd_storage(&args[1..]),
        "export" => cmd_export(&args[1..]),
        "bench-replay" => cmd_bench_replay(&args[1..]),
        "memory-mcp" => crate::memory_cli::run_memory_mcp_cli(&args[1..]), "memory" => crate::memory_cli::run_memory_cli(&args[1..]),
        "daemon" | "capsule" | "explore" | "impact" | "affected" => crate::ctx_cli_graph::run_graph_cli(sub, &args[1..]), "proxy" | "wrap" => crate::ctx_cli_proxy::run_proxy_cli(sub, &args[1..]),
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
  benchmark [--recent <n>] [--since <iso>] [--host <all|antigravity|claude|codex|copilot|opencode|cursor|grok>] [--effective] [--before <path> --after <path>] [--json]
  doctor [--host <h>] [--cwd <dir>] [--json]
  facts [list | forget <id...> | unforget <id...>] [--cwd <dir>] [--host <h>] [--json]
  toolprune <show | apply [item...] | restore [item...] | refresh-catalog | measure | apply-pending> [--cwd <dir>] [--host <h>] [--json]
  loopguard <status | reset | envelope> [--cwd <dir>] [--host <h>] [--session <id>] [--json]
  fold <run [--session <id>] [--transcript <path>] [--detached] | import-history [--dry-run | --status]> [--cwd <dir>] [--host <h>] [--json]
  config <show | set <k=v...> | unset <k...>> [--global] [--cwd <dir>] [--json]
  hook-event --agent <target> --event <name>
  tool <search|outline|slice|check|fetch> [options...] (direct CLI mode for workers without MCP)
  kv-check [--file <path>]
  browser snapshot --url <url> [--tab <id>] [--session <id>] [--mode auto|diff|full|stub] [--fresh] [--file <json>]
  browser recipes --origin <origin> [--json]
  browser cost [--session <id>] [--limit <n>] [--json]
  browser invalidate --tab <id> [--session <id>]
  android cost [--session <id>] [--limit <n>] [--json]
  pricing list [--json] | set --model <pattern> --input <usd_per_1m> [--cached <usd>] [--output <usd>] [--image-tokens <n>] [--json]
  daemon <start|run|stop|status|ping> [--endpoint <ep>] [--idle-secs <n>] [--json]
  capsule <query> [--cwd <dir>] [--budget <tokens>] [--session <id>] [--no-tests] [--no-diff] [--fresh] [--json]
  explore <query> [--cwd <dir>] [--limit <n>] [--budget <tokens>] [--fresh] [--json] | impact <target> [--cwd <dir>] [--depth <n>] [--json] | affected [file...] [--cwd <dir>] [--json]
  cache-report [--session <id>] [--full] [--json] | cache-diff <dir> [--json]
  storage <backup|repair|gc> [--keep N] [--days N] [--dry-run] [--from FILE] [--dir DIR] [--json] | export [session_id] [--full] [--jsonl] [--output FILE]
  bench-replay [--json] [--out <dir>] | memory-mcp [--cwd <dir>]
  memory <current-project|context|search|get|save|update|timeline|judge|compare|review|consolidate|merge-projects|prompts|capture-passive|sessions|sync|import|doctor> [options]"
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
    if let Some(code) = crate::ctx_cli_broker::try_exec_and_print(&cwd, &command_args, &session, &agent, &provider, &model, no_cache) { return code; }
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

    let joined_cmd = command_args.join(" ");
    let heavy_lock = kite_ctx::acquire_workspace_heavy_check_lock(
        &cwd,
        &joined_cmd,
        std::time::Duration::from_secs(180),
    );
    if let Some(ref guard) = heavy_lock {
        if guard.waited_ms() >= 2_000 {
            eprintln!(
                "[kite-ctx exec] waited {:.1}s for workspace heavy-check lock",
                guard.waited_ms() as f64 / 1000.0
            );
            let _ = std::io::stderr().flush();
        }
    }

    let prev_lock_env = std::env::var_os("KITE_CTX_HEAVY_LOCK_PATH");
    if let Some(lock_path) = heavy_lock.as_ref().and_then(|g| g.lock_path()) {
        std::env::set_var("KITE_CTX_HEAVY_LOCK_PATH", lock_path);
    }

    let output = spawn_child_command_with_heartbeat(program, &command_args[1..], &cwd);

    if heavy_lock.as_ref().and_then(|g| g.lock_path()).is_some() {
        if let Some(prev) = prev_lock_env {
            std::env::set_var("KITE_CTX_HEAVY_LOCK_PATH", prev);
        } else {
            std::env::remove_var("KITE_CTX_HEAVY_LOCK_PATH");
        }
    }
    drop(heavy_lock);

    let output = match output {
        Ok(out) => out,
        Err(err) => {
            eprintln!("Failed to run `{program}`: {err}");
            return 127;
        }
    };

    let exit_code = output.code;
    let fallback = kite_exec::fallback_preference_from_env();
    let stdout_dec = kite_exec::decode_vec_smart(output.stdout, fallback);
    let stderr_dec = kite_exec::decode_vec_smart(output.stderr, fallback);
    let total_lossy = stdout_dec.invalid_sequences + stderr_dec.invalid_sequences;
    let stdout = stdout_dec.text;
    let stderr = stderr_dec.text;

    let Some(engine) = engine_opt else {
        if !stdout.is_empty() {
            print!("{stdout}");
        }
        if !stderr.is_empty() {
            eprint!("{stderr}");
        }
        if let Some(warn) = kite_exec::format_lossy_warning(total_lossy) {
            eprintln!("{warn}");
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

    if let Some(warn) = kite_exec::format_lossy_warning(total_lossy) {
        eprintln!("{warn}");
    }

    exit_code
}

struct ExecChildOutput {
    code: i32,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

const EXEC_HEARTBEAT_INTERVAL: std::time::Duration = std::time::Duration::from_secs(25);

fn spawn_hidden_streaming_child(
    program: &str,
    rest: &[String],
    cwd: &Path,
) -> std::io::Result<kite_exec::HiddenChild> {
    let arg_refs: Vec<&str> = rest.iter().map(String::as_str).collect();
    match kite_exec::spawn_streaming(Path::new(program), &arg_refs, Some(cwd)) {
        Ok(child) => Ok(child),
        Err(err) if cfg!(windows) && err.kind() == std::io::ErrorKind::NotFound => {
            let mut cmd_args: Vec<&str> = Vec::with_capacity(rest.len() + 2);
            cmd_args.push("/C");
            cmd_args.push(program);
            cmd_args.extend(rest.iter().map(String::as_str));
            kite_exec::spawn_streaming(Path::new("cmd"), &cmd_args, Some(cwd))
        }
        Err(err) => Err(err),
    }
}

/// Runs a child command inside a `kite-exec` Windows Job Object (`KILL_ON_JOB_CLOSE`) so
/// canceling `kite ctx exec` terminates the entire `cargo.exe`/`rustc.exe`/`node.exe` process
/// tree with zero orphan lock holders, while emitting periodic stderr heartbeats during long
/// silent compiles so agents never mistake live builds for hangs.
fn spawn_child_command_with_heartbeat(
    program: &str,
    rest: &[String],
    cwd: &Path,
) -> std::io::Result<ExecChildOutput> {
    let mut child = spawn_hidden_streaming_child(program, rest, cwd)?;
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    // Drop stdin immediately so child commands never block waiting for EOF on stdin.
    drop(child.stdin.take());

    let started = std::time::Instant::now();
    let label = if let Some(first_arg) = rest.first() {
        format!("{program} {first_arg}")
    } else {
        program.to_string()
    };

    let (done_tx, done_rx) = std::sync::mpsc::channel::<()>();
    let (stdout_res, stderr_res, wait_res) = std::thread::scope(|s| {
        let out_handle = s.spawn(move || -> Vec<u8> {
            let mut buf = Vec::new();
            if let Some(mut reader) = stdout_pipe {
                let _ = reader.read_to_end(&mut buf);
            }
            buf
        });
        let err_handle = s.spawn(move || -> Vec<u8> {
            let mut buf = Vec::new();
            if let Some(mut reader) = stderr_pipe {
                let _ = reader.read_to_end(&mut buf);
            }
            buf
        });
        let hb_label = label.clone();
        let hb_handle = s.spawn(move || {
            while let Err(std::sync::mpsc::RecvTimeoutError::Timeout) =
                done_rx.recv_timeout(EXEC_HEARTBEAT_INTERVAL)
            {
                let secs = started.elapsed().as_secs();
                eprintln!("[kite-ctx exec] still running ({hb_label}, {secs}s)...");
                let _ = std::io::stderr().flush();
            }
        });

        let wait_res = child.wait();
        child.reap_descendants();
        let _ = done_tx.send(());
        let _ = hb_handle.join();
        let stdout = out_handle.join().unwrap_or_default();
        let stderr = err_handle.join().unwrap_or_default();
        (stdout, stderr, wait_res)
    });

    let code = wait_res.unwrap_or(1);
    Ok(ExecChildOutput {
        code,
        stdout: stdout_res,
        stderr: stderr_res,
    })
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
    let mut host: Option<String> = None;
    let mut effective = false;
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
            "--host" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    host = Some(val.clone());
                }
            }
            "--effective" => effective = true,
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

    let opts = BenchmarkOptions {
        recent,
        since_iso,
        host,
        effective,
    };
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
    let mut as_json = false;
    let mut explicit_cwd: Option<String> = None;
    let mut host_filter: Option<String> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--json" => as_json = true,
            "--cwd" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    explicit_cwd = Some(val.clone());
                }
            }
            "--host" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    host_filter = Some(val.clone());
                }
            }
            _ => {}
        }
        i += 1;
    }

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
    let ws = resolve_workspace_cwd(explicit_cwd.as_deref(), &home);
    let report = run_doctor(&engine, &home, &ws);
    if as_json {
        if let Some(ref host) = host_filter {
            let mut val = serde_json::to_value(&report).unwrap_or_else(|_| json!({}));
            if let Some(obj) = val.as_object_mut() {
                obj.insert("hostFilter".to_string(), json!(host));
            }
            println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
        } else {
            println!(
                "{}",
                serde_json::to_string_pretty(&report).unwrap_or_default()
            );
        }
    } else {
        println!("{}", format_doctor_text(&report));
    }
    let _ = std::io::stdout().flush();
    if report.ok { 0 } else { 1 }
}

fn resolve_workspace_cwd(explicit: Option<&str>, fallback: &Path) -> PathBuf {
    explicit
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| fallback.to_path_buf()))
}

fn normalize_host_name(raw: &str) -> String {
    kite_ctx::trace::AgentHost::parse(raw)
        .map(|h| h.as_str().to_string())
        .unwrap_or_else(|| raw.trim().to_ascii_lowercase())
}

fn cmd_facts(args: &[String]) -> i32 {
    if args.first().map(String::as_str) == Some("purge-invalid") { return crate::ctx_cli_v1::cmd_facts_purge_invalid(&args[1..]); }
    let mut sub = "list";
    let mut start_idx = 0usize;
    if let Some(first) = args.first().map(String::as_str) {
        if matches!(first, "list" | "forget" | "unforget") { sub = first; start_idx = 1; }
    }

    let mut cwd_arg: Option<String> = None;
    let mut host_arg: Option<String> = None;
    let mut as_json = false;
    let mut ids: Vec<String> = Vec::new();

    let mut i = start_idx;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--host" => {
                i += 1;
                host_arg = args.get(i).cloned();
            }
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option for `kite ctx facts`: {flag}");
                return 2;
            }
            pos => ids.push(pos.to_string()),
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
    let home = resolve_home_dir();
    let workspace = resolve_workspace_cwd(cwd_arg.as_deref(), &home);
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&workspace);
    let ef = kite_ctx::env_facts::EnvFactsStore::new(engine.store().clone());

    let hosts: Vec<String> = if let Some(ref h) = host_arg {
        vec![normalize_host_name(h)]
    } else {
        kite_ctx::trace::AgentHost::ALL
            .iter()
            .map(|h| h.as_str().to_string())
            .collect()
    };

    match sub {
        "list" => {
            let mut all_facts = Vec::new();
            for h in &hosts {
                match ef.list_facts(&repo_key, h) {
                    Ok(mut rows) => all_facts.append(&mut rows),
                    Err(err) => {
                        eprintln!("Failed to list facts: {err}");
                        return 1;
                    }
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "repoKey": repo_key,
                        "facts": all_facts,
                    }))
                    .unwrap_or_default()
                );
            } else if all_facts.is_empty() {
                println!("No environment facts recorded for {repo_key}.");
            } else {
                for f in &all_facts {
                    println!(
                        "{} [{}] ({:?}, {}) fire={}/{} — {}",
                        f.fact_id,
                        f.host,
                        f.family,
                        f.lifecycle.state.as_str(),
                        f.lifecycle.fire_num,
                        f.lifecycle.fire_den,
                        f.params.render_claim().unwrap_or_default()
                    );
                }
            }
            let _ = std::io::stdout().flush();
            0
        }
        "forget" => {
            if ids.is_empty() {
                eprintln!("Usage: kite ctx facts forget <id...> [--cwd <dir>] [--host <h>] [--json]");
                return 2;
            }
            let mut count = 0usize;
            for h in &hosts {
                match ef.forget_facts(&repo_key, h, &ids) {
                    Ok(n) => count += n,
                    Err(err) => {
                        eprintln!("Failed to forget facts: {err}");
                        return 1;
                    }
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "repoKey": repo_key,
                        "forgotten": count,
                        "ids": ids,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!("Forgot {count} environment fact(s) for {repo_key}.");
            }
            let _ = std::io::stdout().flush();
            0
        }
        "unforget" => {
            if ids.is_empty() {
                eprintln!("Usage: kite ctx facts unforget <id...> [--cwd <dir>] [--host <h>] [--json]");
                return 2;
            }
            let mut count = 0usize;
            for h in &hosts {
                match ef.unforget_facts(&repo_key, h, &ids) {
                    Ok(n) => count += n,
                    Err(err) => {
                        eprintln!("Failed to unforget facts: {err}");
                        return 1;
                    }
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "repoKey": repo_key,
                        "restored": count,
                        "ids": ids,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!("Restored {count} environment fact(s) for {repo_key}.");
            }
            let _ = std::io::stdout().flush();
            0
        }
        _ => 2,
    }
}

fn parse_host_prune_target(raw: Option<&str>) -> Option<kite_ctx::tool_prune::HostPruneTarget> {
    let h = raw?.trim().to_ascii_lowercase();
    match h.as_str() {
        "claude" | "claude-code" | "claude_code" => Some(kite_ctx::tool_prune::HostPruneTarget::Claude),
        "codex" | "openai-codex" => Some(kite_ctx::tool_prune::HostPruneTarget::Codex),
        "copilot" | "copilot-cli" | "github-copilot" => Some(kite_ctx::tool_prune::HostPruneTarget::Copilot),
        _ => None,
    }
}

fn cmd_toolprune(args: &[String]) -> i32 {
    if args.first().map(String::as_str) == Some("settle") { return crate::ctx_cli_v1::cmd_toolprune_settle(&args[1..]); }
    let Some(sub) = args.first().map(String::as_str) else { eprintln!("Usage: kite ctx toolprune <show|apply|restore|refresh-catalog|measure|apply-pending|settle> [items...] [--cwd <dir>] [--host <h>] [--json]"); return 2; };

    let mut cwd_arg: Option<String> = None;
    let mut host_arg: Option<String> = None;
    let mut role = env_or_default("KITE_ROLE", "default");
    let mut as_json = false;
    let mut items: Vec<String> = Vec::new();

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--host" => {
                i += 1;
                host_arg = args.get(i).cloned();
            }
            "--role" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    role = v.clone();
                }
            }
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option for `kite ctx toolprune`: {flag}");
                return 2;
            }
            pos => items.push(pos.to_string()),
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
    let home = resolve_home_dir();
    let workspace = resolve_workspace_cwd(cwd_arg.as_deref(), &home);
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&workspace);
    let host_target = parse_host_prune_target(host_arg.as_deref());
    let scope_target = host_arg
        .as_deref()
        .map(normalize_host_name)
        .unwrap_or_else(|| "kite-dispatch".to_string());
    let tp = kite_ctx::tool_prune::ToolPruneStore::new(engine.store().clone());
    let now = kite_ctx::now_unix_secs();

    match sub {
        "show" => {
            let evidence = tp.list_evidence(&repo_key, &scope_target, &role).unwrap_or_default();
            let pending = tp.list_pending(&repo_key, &scope_target, &role).ok().flatten();
            let applied = tp.list_applied(&repo_key, &scope_target, &role).unwrap_or_default();
            let kept = tp.list_kept(&repo_key, &scope_target, &role).unwrap_or_default();
            let summary = tp.status_summary(&repo_key, &scope_target, &role).unwrap_or_default();
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "repoKey": repo_key,
                        "scopeTarget": scope_target,
                        "role": role,
                        "summary": summary,
                        "applied": applied,
                        "kept": kept,
                        "pending": pending,
                        "evidence": evidence,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!(
                    "Tool Prune ({repo_key} / {scope_target} / {role}): tracked={}, applied={}, kept={}, pending={}",
                    summary.tracked_tools, summary.applied_count, summary.kept_count, summary.pending_count
                );
                for a in &applied {
                    println!("  [applied] {} ({})", a.item_name, a.target_path);
                }
                for k in &kept {
                    println!("  [kept] {} ({})", k.item_name, k.target_path);
                }
            }
            let _ = std::io::stdout().flush();
            0
        }
        "apply" => {
            let target_items = if !items.is_empty() {
                items
            } else if let Ok(Some(pending)) = tp.list_pending(&repo_key, &scope_target, &role) {
                pending.items.into_iter().map(|it| it.tool_name).collect()
            } else {
                Vec::new()
            };

            if let Some(ht) = host_target {
                match kite_ctx::tool_prune::apply_host_prune(
                    &tp,
                    &repo_key,
                    &scope_target,
                    &role,
                    &workspace,
                    ht,
                    &target_items,
                    now,
                ) {
                    Ok(res) => {
                        if as_json {
                            println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                        } else {
                            println!(
                                "Applied {} tool-prune item(s) to {}",
                                res.added_items.len(),
                                res.target_path
                            );
                        }
                        let _ = std::io::stdout().flush();
                        0
                    }
                    Err(err) => {
                        eprintln!("Failed to apply host prune: {err}");
                        1
                    }
                }
            } else {
                for item in &target_items {
                    if let Err(err) = tp.mark_applied(&repo_key, &scope_target, &role, "mcp", item, now) {
                        eprintln!("Failed to mark `{item}` applied: {err}");
                        return 1;
                    }
                }
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "ok": true,
                            "repoKey": repo_key,
                            "scopeTarget": scope_target,
                            "applied": target_items,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    println!("Applied {} tool-prune item(s) for {scope_target}.", target_items.len());
                }
                let _ = std::io::stdout().flush();
                0
            }
        }
        "restore" => {
            let target_items: Vec<String> = if !items.is_empty() {
                items
            } else {
                tp.list_applied(&repo_key, &scope_target, &role)
                    .unwrap_or_default()
                    .into_iter()
                    .map(|r| r.item_name)
                    .collect()
            };

            if let Some(ht) = host_target {
                let items_opt = if target_items.is_empty() {
                    None
                } else {
                    Some(target_items.as_slice())
                };
                match kite_ctx::tool_prune::restore_host_prune(
                    &tp,
                    &repo_key,
                    &scope_target,
                    &role,
                    &workspace,
                    ht,
                    items_opt,
                    now,
                ) {
                    Ok(res) => {
                        if as_json {
                            println!("{}", serde_json::to_string_pretty(&res).unwrap_or_default());
                        } else {
                            println!(
                                "Restored {} tool-prune item(s) from {}",
                                res.removed_items.len(),
                                res.target_path
                            );
                        }
                        let _ = std::io::stdout().flush();
                        0
                    }
                    Err(err) => {
                        eprintln!("Failed to restore host prune: {err}");
                        1
                    }
                }
            } else {
                for item in &target_items {
                    if let Err(err) = tp.mark_kept(&repo_key, &scope_target, &role, "mcp", item, now) {
                        eprintln!("Failed to restore `{item}`: {err}");
                        return 1;
                    }
                }
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "ok": true,
                            "repoKey": repo_key,
                            "scopeTarget": scope_target,
                            "restored": target_items,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    println!("Restored {} tool-prune item(s) as kept.", target_items.len());
                }
                let _ = std::io::stdout().flush();
                0
            }
        }
        "refresh-catalog" => {
            let filter = host_arg
                .as_deref()
                .and_then(kite_ctx::trace::HostFilter::parse)
                .unwrap_or(kite_ctx::trace::HostFilter::All);
            let sessions = kite_ctx::trace::discover_host_sessions(&home, filter, Some(20));
            let mut catalog = std::collections::BTreeMap::new();
            for s in sessions {
                if let Ok(trace) = kite_ctx::trace::parse_session_trace(s.host, &s.path) {
                    for (k, v) in trace.tool_catalog {
                        catalog.entry(k).or_insert(v);
                    }
                }
            }
            if let Err(err) = tp.observe_catalog_at(&repo_key, &scope_target, &role, &catalog, now) {
                eprintln!("Failed to refresh catalog: {err}");
                return 1;
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "repoKey": repo_key,
                        "scopeTarget": scope_target,
                        "toolsObserved": catalog.len(),
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!("Refreshed catalog: {} tool(s) observed.", catalog.len());
            }
            let _ = std::io::stdout().flush();
            0
        }
        "measure" => {
            let summary = tp.status_summary(&repo_key, &scope_target, &role).unwrap_or_default();
            let evidence = tp.list_evidence(&repo_key, &scope_target, &role).unwrap_or_default();
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "repoKey": repo_key,
                        "scopeTarget": scope_target,
                        "role": role,
                        "summary": summary,
                        "evidenceCount": evidence.len(),
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!(
                    "Tool Prune Measure: tracked={}, applied={}, kept={}, pending={}",
                    summary.tracked_tools, summary.applied_count, summary.kept_count, summary.pending_count
                );
            }
            let _ = std::io::stdout().flush();
            0
        }
        "apply-pending" => {
            let cfg = kite_ctx::economy_config::EconomyConfigStore::new(engine.store().clone())
                .resolve(Some(&repo_key), None)
                .unwrap_or_default();
            match tp.settle_pending_quiet_window(&repo_key, &scope_target, &role, &cfg, now) {
                Ok(kite_ctx::tool_prune::QuietWindowOutcome::Ready { items: ready_items, reason }) => {
                    let names: Vec<String> = ready_items.into_iter().map(|it| it.tool_name).collect();
                    if let Some(ht) = host_target {
                        let _ = kite_ctx::tool_prune::apply_host_prune(
                            &tp,
                            &repo_key,
                            &scope_target,
                            &role,
                            &workspace,
                            ht,
                            &names,
                            now,
                        );
                    } else {
                        for name in &names {
                            let _ = tp.mark_applied(&repo_key, &scope_target, &role, "mcp", name, now);
                        }
                    }
                    let _ = tp.clear_pending(&repo_key, &scope_target, &role);
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "ok": true,
                                "state": "ready",
                                "reason": reason,
                                "applied": names,
                            }))
                            .unwrap_or_default()
                        );
                    } else {
                        println!("Applied {} pending tool(s).", names.len());
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Ok(outcome) => {
                    if as_json {
                        println!("{}", serde_json::to_string_pretty(&outcome).unwrap_or_default());
                    } else {
                        println!("Pending quiet window: {:?}", outcome);
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to settle pending prunes: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx toolprune` subcommand: {other}");
            2
        }
    }
}

fn cmd_loopguard(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx loopguard <status|reset|envelope> [--cwd <dir>] [--host <h>] [--session <id>] [--json]");
        return 2;
    };

    let mut cwd_arg: Option<String> = None;
    let mut host_arg: Option<String> = None;
    let mut session_arg: Option<String> = None;
    let mut as_json = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--host" => {
                i += 1;
                host_arg = args.get(i).cloned();
            }
            "--session" => {
                i += 1;
                session_arg = args.get(i).cloned();
            }
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option for `kite ctx loopguard`: {flag}");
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
    let home = resolve_home_dir();
    let workspace = resolve_workspace_cwd(cwd_arg.as_deref(), &home);
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&workspace);
    let host_str = host_arg
        .as_deref()
        .map(normalize_host_name)
        .unwrap_or_else(|| "antigravity".to_string());
    let lg = kite_ctx::loop_guard::LoopGuardStore::new(engine.store().clone());

    match sub {
        "status" => {
            let stats = lg.repo_stats(&repo_key, Some(&host_str)).unwrap_or_default();
            let events = lg.recent_events(&repo_key, 20).unwrap_or_default();
            let turn = session_arg
                .as_deref()
                .and_then(|sid| lg.load_turn(sid).ok().flatten());
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "repoKey": repo_key,
                        "host": host_str,
                        "stats": stats,
                        "recentEvents": events,
                        "turn": turn,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!(
                    "Loop Guard ({repo_key} / {host_str}): nudges={}, aborts={}, envelope={:?}",
                    stats.nudges, stats.aborts, stats.envelope
                );
            }
            let _ = std::io::stdout().flush();
            0
        }
        "reset" => {
            let sid = session_arg.unwrap_or_else(|| env_or_default("KITE_SESSION_ID", "default"));
            match lg.clear_turn(&sid) {
                Ok(cleared) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "ok": true,
                                "sessionId": sid,
                                "cleared": cleared,
                            }))
                            .unwrap_or_default()
                        );
                    } else {
                        println!("Loop guard reset for session `{sid}` (cleared={cleared}).");
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to reset loop guard: {err}");
                    1
                }
            }
        }
        "envelope" => {
            let cfg = kite_ctx::economy_config::EconomyConfigStore::new(engine.store().clone())
                .resolve(Some(&repo_key), None)
                .unwrap_or_default();
            match kite_ctx::loop_guard::load_envelope(engine.store(), &repo_key, &host_str) {
                Ok(tracker_opt) => {
                    let tracker = tracker_opt.unwrap_or_else(|| {
                        kite_ctx::loop_guard::EnvelopeTracker::new(
                            &repo_key,
                            &host_str,
                            cfg.loop_guard_level,
                        )
                    });
                    let current = tracker.current_envelope();
                    let thresholds = tracker.adapted_thresholds(cfg.loop_guard_level);
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "repoKey": repo_key,
                                "host": host_str,
                                "samples": tracker.resolved_turns.len(),
                                "envelope": current,
                                "thresholds": thresholds,
                            }))
                            .unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Envelope ({repo_key} / {host_str}): samples={}, envelope={:?}, min_turns={}, backstop_turns={}",
                            tracker.resolved_turns.len(),
                            current,
                            thresholds.min_turns,
                            thresholds.backstop_turns
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Failed to load loop-guard envelope: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx loopguard` subcommand: {other}");
            2
        }
    }
}

fn cmd_fold(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx fold <run|import-history> [options]");
        return 2;
    };

    let mut cwd_arg: Option<String> = None;
    let mut host_arg: Option<String> = None;
    let mut session_arg: Option<String> = None;
    let mut transcript_arg: Option<String> = None;
    let mut detached = false;
    let mut dry_run = false;
    let mut status_only = false;
    let mut as_json = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--host" => {
                i += 1;
                host_arg = args.get(i).cloned();
            }
            "--session" => {
                i += 1;
                session_arg = args.get(i).cloned();
            }
            "--transcript" => {
                i += 1;
                transcript_arg = args.get(i).cloned();
            }
            "--detached" => detached = true,
            "--dry-run" => dry_run = true,
            "--status" => status_only = true,
            "--json" => as_json = true,
            flag => {
                eprintln!("Unknown option for `kite ctx fold`: {flag}");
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
    let home = resolve_home_dir();
    let workspace = resolve_workspace_cwd(cwd_arg.as_deref(), &home);
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&workspace);
    let ef = kite_ctx::env_facts::EnvFactsStore::new(engine.store().clone());

    match sub {
        "run" => {
            let host_str = host_arg
                .as_deref()
                .map(normalize_host_name)
                .unwrap_or_else(|| "antigravity".to_string());
            let sid = session_arg.unwrap_or_else(|| env_or_default("KITE_SESSION_ID", "default"));
            let tpath = transcript_arg
                .as_deref()
                .map(PathBuf::from)
                .unwrap_or_default();

            if detached {
                match kite_ctx::env_facts::spawn_detached_fold(
                    engine.store(),
                    &sid,
                    &host_str,
                    &workspace,
                    &tpath,
                ) {
                    Ok(spawned) => {
                        if as_json {
                            println!(
                                "{}",
                                serde_json::to_string_pretty(&json!({
                                    "ok": true,
                                    "spawned": spawned,
                                    "sessionId": sid,
                                    "host": host_str,
                                }))
                                .unwrap_or_default()
                            );
                        } else {
                            println!("Detached fold for `{sid}` (spawned={spawned}).");
                        }
                        let _ = std::io::stdout().flush();
                        return 0;
                    }
                    Err(err) => {
                        eprintln!("Failed to spawn detached fold: {err}");
                        return 1;
                    }
                }
            }

            let trace_opt = if !tpath.as_os_str().is_empty() && tpath.is_file() {
                let detected_host = kite_ctx::trace::detect_host_from_path(&tpath)
                    .or_else(|| kite_ctx::trace::AgentHost::parse(&host_str))
                    .unwrap_or(kite_ctx::trace::AgentHost::Antigravity);
                kite_ctx::trace::parse_session_trace(detected_host, &tpath).ok()
            } else {
                let filter = kite_ctx::trace::AgentHost::parse(&host_str)
                    .map(kite_ctx::trace::HostFilter::Single)
                    .unwrap_or(kite_ctx::trace::HostFilter::All);
                kite_ctx::trace::discover_host_sessions(&home, filter, Some(50))
                    .into_iter()
                    .find(|s| s.session_id == sid)
                    .and_then(|s| kite_ctx::trace::parse_session_trace(s.host, &s.path).ok())
            };

            let Some(trace) = trace_opt else {
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "ok": true,
                            "folded": false,
                            "reason": "transcript_not_found",
                            "sessionId": sid,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    println!("No transcript found for session `{sid}`.");
                }
                let _ = std::io::stdout().flush();
                return 0;
            };

            match ef.fold_trace(&trace, &repo_key, false, None) {
                Ok(summary) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "ok": true,
                                "folded": summary.is_some(),
                                "summary": summary,
                            }))
                            .unwrap_or_default()
                        );
                    } else if let Some(s) = summary {
                        println!(
                            "Folded `{}` ({}): {} fact(s) updated.",
                            s.session_id, s.host, s.facts_updated
                        );
                    } else {
                        println!("Session `{sid}` already folded.");
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Fold failed: {err}");
                    1
                }
            }
        }
        "import-history" => {
            if status_only {
                let counts: (i64, i64, i64) = engine
                    .store()
                    .with_conn(|conn| {
                        let total: i64 =
                            conn.query_row("SELECT COUNT(*) FROM folded_sessions", [], |r| r.get(0))?;
                        let imported: i64 = conn.query_row(
                            "SELECT COUNT(*) FROM folded_sessions WHERE imported = 1",
                            [],
                            |r| r.get(0),
                        )?;
                        let pending: i64 = conn.query_row(
                            "SELECT COUNT(*) FROM folded_sessions WHERE status = 'pending'",
                            [],
                            |r| r.get(0),
                        )?;
                        Ok((total, imported, pending))
                    })
                    .unwrap_or((0, 0, 0));
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "totalFolded": counts.0,
                            "imported": counts.1,
                            "pending": counts.2,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    println!(
                        "Fold history status: total={}, imported={}, pending={}",
                        counts.0, counts.1, counts.2
                    );
                }
                let _ = std::io::stdout().flush();
                return 0;
            }

            let filter = host_arg
                .as_deref()
                .and_then(kite_ctx::trace::HostFilter::parse)
                .unwrap_or(kite_ctx::trace::HostFilter::All);
            let discovered = kite_ctx::trace::discover_host_sessions(&home, filter, None);

            if dry_run {
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&json!({
                            "dryRun": true,
                            "discovered": discovered.len(),
                            "repoKey": repo_key,
                        }))
                        .unwrap_or_default()
                    );
                } else {
                    println!("Dry run: {} session trace(s) discovered.", discovered.len());
                }
                let _ = std::io::stdout().flush();
                return 0;
            }

            let mut imported_count = 0usize;
            let mut skipped_count = 0usize;
            let mut facts_updated = 0usize;
            for item in discovered {
                let Ok(trace) = kite_ctx::trace::parse_session_trace(item.host, &item.path) else {
                    skipped_count += 1;
                    continue;
                };
                match ef.fold_trace(&trace, &repo_key, true, None) {
                    Ok(Some(sum)) => {
                        imported_count += 1;
                        facts_updated += sum.facts_updated;
                    }
                    Ok(None) => skipped_count += 1,
                    Err(_) => skipped_count += 1,
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "repoKey": repo_key,
                        "imported": imported_count,
                        "skipped": skipped_count,
                        "factsUpdated": facts_updated,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!(
                    "Imported {imported_count} session(s) ({skipped_count} skipped), {facts_updated} fact(s) updated."
                );
            }
            let _ = std::io::stdout().flush();
            0
        }
        other => {
            eprintln!("Unknown `kite ctx fold` subcommand: {other}");
            2
        }
    }
}

fn cmd_config(args: &[String]) -> i32 {
    let mut sub = "show";
    let mut start_idx = 0usize;
    if let Some(first) = args.first().map(String::as_str) {
        if matches!(first, "show" | "set" | "unset") {
            sub = first;
            start_idx = 1;
        }
    }

    let mut global = false;
    let mut cwd_arg: Option<String> = None;
    let mut as_json = false;
    let mut positional: Vec<String> = Vec::new();

    let mut i = start_idx;
    while i < args.len() {
        match args[i].as_str() {
            "--global" => global = true,
            "--cwd" => {
                i += 1;
                cwd_arg = args.get(i).cloned();
            }
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option for `kite ctx config`: {flag}");
                return 2;
            }
            pos => positional.push(pos.to_string()),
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
    let home = resolve_home_dir();
    let workspace = resolve_workspace_cwd(cwd_arg.as_deref(), &home);
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&workspace);
    let scope = if global {
        kite_ctx::economy_config::ConfigScope::Global
    } else {
        kite_ctx::economy_config::ConfigScope::Repo(repo_key.clone())
    };
    let cfg_store = kite_ctx::economy_config::EconomyConfigStore::new(engine.store().clone());

    match sub {
        "show" => {
            let resolved = cfg_store.resolve(Some(&repo_key), None).unwrap_or_default();
            let global_overrides = cfg_store
                .list_keys(&kite_ctx::economy_config::ConfigScope::Global)
                .unwrap_or_default();
            let repo_overrides = cfg_store
                .list_keys(&kite_ctx::economy_config::ConfigScope::Repo(repo_key.clone()))
                .unwrap_or_default();
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "repoKey": repo_key,
                        "resolved": resolved,
                        "globalOverrides": global_overrides,
                        "repoOverrides": repo_overrides,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!(
                    "Economy Config ({repo_key}): enabled={}, shadow={}, loop_guard={}, level={}, env_facts={}, tool_prune={} ({}m), fold_mode={}, output_steering={} (v={}), effort_routing={}, reasoning_drop={}, image_rescale={} (max_dim={})",
                    resolved.enabled,
                    resolved.shadow,
                    resolved.loop_guard.as_str(),
                    resolved.loop_guard_level.as_str(),
                    resolved.env_facts.as_str(),
                    resolved.tool_prune.as_str(),
                    resolved.tool_prune_quiet_minutes,
                    resolved.fold_mode.as_str(),
                    resolved.output_steering,
                    resolved.verbosity_level,
                    resolved.effort_routing,
                    resolved.reasoning_drop,
                    resolved.image_rescale,
                    resolved.image_rescale_max_dim
                );
            }
            let _ = std::io::stdout().flush();
            0
        }
        "set" => {
            if positional.is_empty() {
                eprintln!("Usage: kite ctx config set <key=value...> [--global] [--cwd <dir>] [--json]");
                return 2;
            }
            let mut updated = serde_json::Map::new();
            for pair in &positional {
                let Some((k, v)) = pair.split_once('=') else {
                    eprintln!("Invalid config assignment `{pair}` (expected key=value)");
                    return 2;
                };
                match cfg_store.set_key(&scope, k.trim(), v.trim()) {
                    Ok(val) => {
                        updated.insert(k.trim().to_string(), val);
                    }
                    Err(err) => {
                        eprintln!("Failed to set `{}`: {err}", k.trim());
                        return 2;
                    }
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "scope": scope.scope_key(),
                        "updated": updated,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!("Updated {} config key(s) in scope {}.", updated.len(), scope.scope_key());
            }
            let _ = std::io::stdout().flush();
            0
        }
        "unset" => {
            if positional.is_empty() {
                eprintln!("Usage: kite ctx config unset <key...> [--global] [--cwd <dir>] [--json]");
                return 2;
            }
            let mut removed = Vec::new();
            for k in &positional {
                match cfg_store.unset_key(&scope, k.trim()) {
                    Ok(true) => removed.push(k.trim().to_string()),
                    Ok(false) => {}
                    Err(err) => {
                        eprintln!("Failed to unset `{}`: {err}", k.trim());
                        return 2;
                    }
                }
            }
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&json!({
                        "ok": true,
                        "scope": scope.scope_key(),
                        "removed": removed,
                    }))
                    .unwrap_or_default()
                );
            } else {
                println!("Removed {} config key(s) from scope {}.", removed.len(), scope.scope_key());
            }
            let _ = std::io::stdout().flush();
            0
        }
        _ => 2,
    }
}

fn cmd_hook_event(args: &[String], stdin_override: Option<&str>) -> i32 {
    let mut agent = String::new();
    let mut event = String::new();

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--agent" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    agent = val.clone();
                }
            }
            "--event" => {
                i += 1;
                if let Some(val) = args.get(i) {
                    event = val.clone();
                }
            }
            _ => {}
        }
        i += 1;
    }

    if is_ctx_hook_disabled_by_env() || agent.trim().is_empty() || event.trim().is_empty() {
        println!("{{}}");
        let _ = std::io::stdout().flush();
        return 0;
    }

    let input = read_stdin_json_early_exit(stdin_override);
    let out = match open_engine() {
        Ok(engine) => kite_ctx::hooks::evaluate_hook_event_json(
            agent.trim(),
            event.trim(),
            &input,
            engine.store(),
        ),
        Err(_) => "{}".to_string(),
    };
    println!("{out}");
    let _ = std::io::stdout().flush();
    0
}

fn cmd_tool(args: &[String]) -> i32 {
    let Some(sub) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx tool <search|outline|slice|check|fetch> [options...]");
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
                        ..Default::default()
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
                    ..Default::default()
                },
            );
            println!("{}", res.text);
            let _ = std::io::stdout().flush();
            if res.failed > 0 { 1 } else { 0 }
        }
        "fetch" => {
            let mut url: Option<String> = None;
            let mut mode: Option<String> = None;
            let mut query: Option<String> = None;
            let mut section: Option<String> = None;
            let mut find: Option<String> = None;
            let mut lines: Option<String> = None;
            let mut fresh = false;
            let mut max_bytes: Option<usize> = None;
            let mut i = 0;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--url" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--url requires a value");
                            return 2;
                        };
                        url = Some(val.clone());
                    }
                    "--mode" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--mode requires a value");
                            return 2;
                        };
                        mode = Some(val.clone());
                    }
                    "--query" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--query requires a value");
                            return 2;
                        };
                        query = Some(val.clone());
                    }
                    "--section" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--section requires a value");
                            return 2;
                        };
                        section = Some(val.clone());
                    }
                    "--find" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--find requires a value");
                            return 2;
                        };
                        find = Some(val.clone());
                    }
                    "--lines" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--lines requires a value");
                            return 2;
                        };
                        lines = Some(val.clone());
                    }
                    "--fresh" => fresh = true,
                    "--max-bytes" => {
                        i += 1;
                        let Some(val) = rest.get(i) else {
                            eprintln!("--max-bytes requires a value");
                            return 2;
                        };
                        let Ok(parsed) = val.parse::<usize>() else {
                            eprintln!("invalid --max-bytes value: {val}");
                            return 2;
                        };
                        max_bytes = Some(parsed);
                    }
                    flag if flag.starts_with('-') => {
                        eprintln!("Unknown option for `kite ctx tool fetch`: {flag}");
                        return 2;
                    }
                    pos => {
                        if url.is_none() {
                            url = Some(pos.to_string());
                        } else {
                            eprintln!("Unexpected positional argument for `kite ctx tool fetch`: {pos}");
                            return 2;
                        }
                    }
                }
                i += 1;
            }
            let Some(target_url) = url.filter(|u| !u.trim().is_empty()) else {
                eprintln!(
                    "Usage: kite ctx tool fetch <url> [--mode map|query|section|find|lines|raw] [--query <q>] [--section <s>] [--find <p>] [--lines <A-B>] [--fresh] [--max-bytes <n>]"
                );
                return 2;
            };
            let req = kite_ctx::web_fetch::WebFetchRequest {
                url: target_url,
                mode,
                query,
                section,
                find,
                lines,
                fresh,
                max_bytes,
                allow_cidrs: None,
            };
            match kite_ctx::web_fetch::execute_web_fetch(engine.as_ref(), &req) {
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
        other => {
            eprintln!("Unknown `kite ctx tool` target: {other} (expected search|outline|slice|check|fetch)");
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
                cache_write_5m_usd_per_1m: 0.0,
                cache_write_1h_usd_per_1m: 0.0,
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

fn cmd_cache_report(args: &[String]) -> i32 {
    let mut session: Option<String> = None;
    let mut full = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--session" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    session = Some(v.clone());
                } else {
                    eprintln!("--session requires a value");
                    return 2;
                }
            }
            "--full" => full = true,
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite ctx cache-report`: {other}");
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

    if let Some(sid) = session {
        match engine
            .cache_ledger()
            .build_session_report(&sid, &kite_ctx::PriceProfile::default())
        {
            Ok(report) => {
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&report).unwrap_or_default()
                    );
                } else {
                    print!("{}", kite_ctx::format_cache_report_text(&report, full));
                }
                let _ = std::io::stdout().flush();
                0
            }
            Err(err) => {
                eprintln!("Failed to build cache report for `{sid}`: {err}");
                1
            }
        }
    } else {
        match engine.cache_ledger().build_global_summary() {
            Ok(summary) => {
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&summary).unwrap_or_default()
                    );
                } else {
                    println!(
                        "GLOBAL GRAND LEDGER\n  sessions={} samples={} input={} cached={} ({:.1}%) output={}\n  new_content={} comp_repay={} ttl_repay={} total_folds={}",
                        summary.session_count,
                        summary.total_samples,
                        summary.total_input_tokens,
                        summary.total_cached_tokens,
                        summary.cache_hit_pct,
                        summary.total_output_tokens,
                        summary.total_new_content,
                        summary.total_comp_repay,
                        summary.total_ttl_repay,
                        summary.total_folds
                    );
                }
                let _ = std::io::stdout().flush();
                0
            }
            Err(err) => {
                eprintln!("Failed to build global cache summary: {err}");
                1
            }
        }
    }
}

fn cmd_cache_diff(args: &[String]) -> i32 {
    let mut dir: Option<String> = None;
    let mut as_json = false;

    for arg in args {
        match arg.as_str() {
            "--json" => as_json = true,
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option for `kite ctx cache-diff`: {flag}");
                return 2;
            }
            pos => {
                if dir.is_none() {
                    dir = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
            }
        }
    }

    let Some(dir_str) = dir else {
        eprintln!("Usage: kite ctx cache-diff <dir> [--json]");
        return 2;
    };

    match kite_ctx::analyze_cache_diff_dir(Path::new(&dir_str)) {
        Ok(report) => {
            if as_json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_default()
                );
            } else {
                println!(
                    "CACHE DIFF ({})\n  total_pairs={} pure_append={} mid_stream_rewrite={} prefix_stable_miss={}",
                    report.dir,
                    report.total_pairs,
                    report.pure_append,
                    report.mid_stream_rewrite,
                    report.prefix_stable_miss
                );
                let divergences: Vec<_> = report
                    .pairs
                    .iter()
                    .filter(|p| p.category != kite_ctx::PairCategory::PureAppend)
                    .take(10)
                    .collect();
                if !divergences.is_empty() {
                    println!("\nWORST DIVERGENCES");
                    for p in divergences {
                        if let Some(ref d) = p.divergence {
                            println!(
                                "  pair={} category={:?} attr={:?} offset={} msg_idx={:?} before={:?} after={:?}",
                                p.index,
                                p.category,
                                p.attribution,
                                d.offset,
                                d.message_index,
                                d.before_snippet,
                                d.after_snippet
                            );
                        } else {
                            println!(
                                "  pair={} category={:?} attr={:?} extra_bytes={}",
                                p.index, p.category, p.attribution, p.extra_bytes
                            );
                        }
                    }
                }
            }
            let _ = std::io::stdout().flush();
            0
        }
        Err(err) => {
            eprintln!("Failed to analyze cache diff in `{dir_str}`: {err}");
            1
        }
    }
}

fn cmd_storage(args: &[String]) -> i32 {
    if args.first().map(String::as_str) == Some("split") { return crate::ctx_cli_v1::cmd_storage_split(&args[1..]); }
    let Some(sub) = args.first().map(String::as_str) else { eprintln!("Usage: kite ctx storage <backup|repair|gc|split> [--keep N] [--days N] [--dry-run] [--from FILE] [--dir DIR] [--json]"); return 2; };

    let mut keep_n: usize = 5;
    let mut days: u64 = 30;
    let mut dry_run = false;
    let mut from_file: Option<PathBuf> = None;
    let mut dir_opt: Option<PathBuf> = None;
    let mut as_json = false;

    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--keep" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<usize>().ok()) {
                    keep_n = v.max(1);
                } else {
                    eprintln!("--keep requires a positive integer");
                    return 2;
                }
            }
            "--days" => {
                i += 1;
                if let Some(v) = args.get(i).and_then(|s| s.parse::<u64>().ok()) {
                    days = v;
                } else {
                    eprintln!("--days requires an integer");
                    return 2;
                }
            }
            "--dry-run" => dry_run = true,
            "--from" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    from_file = Some(PathBuf::from(v));
                } else {
                    eprintln!("--from requires a file path");
                    return 2;
                }
            }
            "--dir" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    dir_opt = Some(PathBuf::from(v));
                } else {
                    eprintln!("--dir requires a directory path");
                    return 2;
                }
            }
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite ctx storage`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let db_path = kite_ctx::default_db_path();
    match sub {
        "backup" => {
            let backup_dir = dir_opt.unwrap_or_else(|| {
                db_path
                    .parent()
                    .unwrap_or_else(|| Path::new("."))
                    .join("backups")
            });
            match kite_ctx::backup_store(&db_path, &backup_dir, keep_n) {
                Ok(report) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&report).unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Backup complete: {} ({} bytes, quick_check={}, kept={}, pruned={})",
                            report.backup_path.display(),
                            report.bytes,
                            report.quick_check,
                            report.kept_backups,
                            report.pruned_backups
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Storage backup failed: {err}");
                    1
                }
            }
        }
        "repair" => match kite_ctx::repair_store(&db_path, from_file.as_deref()) {
            Ok(report) => {
                if as_json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&report).unwrap_or_default()
                    );
                } else {
                    println!(
                        "Storage repair complete: strategy={} quick_check={} salvaged_rows={}",
                        report.strategy, report.quick_check, report.total_salvaged_rows
                    );
                }
                let _ = std::io::stdout().flush();
                0
            }
            Err(err) => {
                eprintln!("Storage repair failed: {err}");
                1
            }
        },
        "gc" => {
            let engine = match open_engine() {
                Ok(e) => e,
                Err(err) => {
                    eprintln!("{err}");
                    return 1;
                }
            };
            match kite_ctx::gc_store(engine.store(), days, dry_run) {
                Ok(report) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&report).unwrap_or_default()
                        );
                    } else {
                        println!(
                            "Storage GC (dry_run={}, days={}): expired_ccr={} deleted_chunks={} stale_folds={} trimmed_ledger_lines={} vacuumed={}",
                            report.dry_run,
                            report.older_than_days,
                            report.expired_ccr_entries,
                            report.deleted_ccr_chunks,
                            report.stale_fold_sessions,
                            report.trimmed_ledger_lines,
                            report.vacuumed
                        );
                    }
                    let _ = std::io::stdout().flush();
                    0
                }
                Err(err) => {
                    eprintln!("Storage GC failed: {err}");
                    1
                }
            }
        }
        other => {
            eprintln!("Unknown `kite ctx storage` subcommand: {other} (expected backup|repair|gc)");
            2
        }
    }
}

fn cmd_export(args: &[String]) -> i32 {
    let mut session_id: Option<String> = None;
    let mut full = false;
    let mut jsonl = false;
    let mut output_file: Option<PathBuf> = None;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--full" => full = true,
            "--jsonl" => jsonl = true,
            "--output" | "-o" => {
                i += 1;
                if let Some(v) = args.get(i) {
                    output_file = Some(PathBuf::from(v));
                } else {
                    eprintln!("--output requires a file path");
                    return 2;
                }
            }
            flag if flag.starts_with('-') => {
                eprintln!("Unknown option for `kite ctx export`: {flag}");
                return 2;
            }
            pos => {
                if session_id.is_none() {
                    session_id = Some(pos.to_string());
                } else {
                    eprintln!("Unexpected positional argument: {pos}");
                    return 2;
                }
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

    let rendered = match session_id {
        None => {
            let sessions: Vec<(String, i64)> = match engine.store().with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT session_id, MAX(ts) AS latest_ts FROM (
                        SELECT session_id, updated_at AS ts FROM fold_sessions
                        UNION ALL
                        SELECT session_id, at_ms / 1000 AS ts FROM cache_ledger_lines
                     )
                     GROUP BY session_id
                     ORDER BY latest_ts DESC, session_id ASC",
                )?;
                let mut rows = stmt.query([])?;
                let mut out = Vec::new();
                while let Some(r) = rows.next()? {
                    let sid: String = r.get(0)?;
                    let ts: i64 = r.get(1)?;
                    out.push((sid, ts));
                }
                Ok(out)
            }) {
                Ok(list) => list,
                Err(err) => {
                    eprintln!("Failed to list exportable sessions: {err}");
                    return 1;
                }
            };

            if jsonl {
                sessions
                    .iter()
                    .map(|(sid, ts)| {
                        serde_json::to_string(&json!({ "session_id": sid, "updated_at": ts }))
                            .unwrap_or_default()
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            } else if sessions.is_empty() {
                "No fold or cache-ledger sessions recorded.".to_string()
            } else {
                let mut out = String::from("# Exportable Sessions\n\n");
                for (sid, ts) in &sessions {
                    out.push_str(&format!("- `{sid}` (updated_at: {ts})\n"));
                }
                out
            }
        }
        Some(sid) => {
            let fold_state = match kite_ctx::load_fold_state(engine.store(), &sid) {
                Ok(s) => s,
                Err(err) => {
                    eprintln!("Failed to load fold state for `{sid}`: {err}");
                    return 1;
                }
            };
            let ledger_report = match engine
                .cache_ledger()
                .build_session_report(&sid, &kite_ctx::PriceProfile::default())
            {
                Ok(r) => r,
                Err(err) => {
                    eprintln!("Failed to load cache ledger for `{sid}`: {err}");
                    return 1;
                }
            };

            if jsonl {
                let mut lines = Vec::new();
                lines.push(
                    serde_json::to_string(&json!({
                        "kind": "session_summary",
                        "session_id": sid,
                        "ledger": ledger_report,
                        "has_fold_state": fold_state.is_some(),
                    }))
                    .unwrap_or_default(),
                );
                if let Some(ref fs) = fold_state {
                    for b in &fs.blocks {
                        let ccr_preview = b.ccr_hash.as_deref().and_then(|h| {
                            engine.ccr().retrieve(h).ok().map(|e| {
                                if full {
                                    e.original_text
                                } else {
                                    e.original_text.chars().take(240).collect()
                                }
                            })
                        });
                        lines.push(
                            serde_json::to_string(&json!({
                                "kind": "fold_block",
                                "session_id": sid,
                                "block": b,
                                "ccr_preview": ccr_preview,
                            }))
                            .unwrap_or_default(),
                        );
                    }
                }
                lines.join("\n")
            } else {
                let mut md = format!("# Kite Session Export: `{sid}`\n\n");
                md.push_str(&kite_ctx::format_cache_report_text(&ledger_report, full));
                md.push_str("\n## Fold Blocks\n\n");
                match fold_state {
                    None => md.push_str("_(no fold state persisted)_\n"),
                    Some(ref fs) if fs.blocks.is_empty() => {
                        md.push_str("_(0 fold blocks)_\n");
                    }
                    Some(ref fs) => {
                        md.push_str(&format!(
                            "Tokens compressed: {} | Compressions: {}\n\n",
                            fs.tokens_compressed, fs.compression_count
                        ));
                        for b in &fs.blocks {
                            md.push_str(&format!(
                                "### {} (T{}, active={}, restored_inline={}) — {}\n{}\n",
                                b.block_id, b.tier, b.active, b.restored_inline, b.topic, b.summary
                            ));
                            if let Some(ref hash) = b.ccr_hash {
                                md.push_str(&format!("- CCR: `<<ccr:{hash}>>`\n"));
                                if let Ok(entry) = engine.ccr().retrieve(hash) {
                                    let snippet: String = if full {
                                        entry.original_text
                                    } else {
                                        entry.original_text.chars().take(240).collect()
                                    };
                                    md.push_str(&format!("- Source preview:\n```\n{snippet}\n```\n"));
                                }
                            }
                            md.push('\n');
                        }
                    }
                }
                md
            }
        }
    };

    if let Some(path) = output_file {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        if let Err(err) = std::fs::write(&path, rendered.as_bytes()) {
            eprintln!("Failed to write export to `{}`: {err}", path.display());
            return 1;
        }
    } else {
        println!("{rendered}");
        let _ = std::io::stdout().flush();
    }
    0
}

fn cmd_bench_replay(args: &[String]) -> i32 {
    if args.iter().any(|a| a == "--v1") { return crate::ctx_cli_v1::cmd_bench_replay_v1(args); }
    let mut as_json = false;
    let mut out_dir: Option<PathBuf> = None;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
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
                eprintln!("Unknown option for `kite ctx bench-replay`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let report = kite_ctx::replay_bench::run_default_replay_benchmark();
    let md = kite_ctx::replay_bench::format_replay_markdown(&report);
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
    fn ctx_exec_spawn_uses_hidden_job_object_without_console_popup() {
        let dir = TestDir::new("ctx_exec_hidden_spawn");
        let out = spawn_child_command_with_heartbeat(
            "cmd",
            &["/C".to_string(), "echo ctx-hidden-ok".to_string()],
            dir.path(),
        )
        .expect("ctx exec child should run");
        assert_eq!(out.code, 0);
        assert!(String::from_utf8_lossy(&out.stdout).contains("ctx-hidden-ok"));
    }

    #[test]
    fn cli_economy_subcommands_facts_toolprune_loopguard_fold_config_hook_event() {
        let _guard = env_lock().lock().unwrap();
        let dir = TestDir::new("ctx_cli_economy");
        let db = dir.path().join("cli_econ.db");
        let ws = dir.path().join("repo");
        std::fs::create_dir_all(&ws).unwrap();

        let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

        let ws_str = ws.to_string_lossy().into_owned();

        // 1. config set / show / unset
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "config".into(),
                    "set".into(),
                    "loop_guard_level=aggressive".into(),
                    "tool_prune_quiet_minutes=30".into(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["config".into(), "show".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "config".into(),
                    "unset".into(),
                    "tool_prune_quiet_minutes".into(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 2. facts / microskills alias
        assert_eq!(
            run_ctx_cli_with_io(
                &["facts".into(), "list".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["microskills".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );

        // 3. toolprune show / apply / restore / measure / apply-pending
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "toolprune".into(),
                    "apply".into(),
                    "unused_mcp_tool".into(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["toolprune".into(), "show".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "toolprune".into(),
                    "restore".into(),
                    "unused_mcp_tool".into(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["toolprune".into(), "measure".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["toolprune".into(), "apply-pending".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );

        // 4. loopguard status / envelope / reset
        assert_eq!(
            run_ctx_cli_with_io(
                &["loopguard".into(), "status".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["loopguard".into(), "envelope".into(), "--cwd".into(), ws_str.clone(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "loopguard".into(),
                    "reset".into(),
                    "--session".into(),
                    "s-cli-lg".into(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 5. fold run + import-history --status / --dry-run
        let transcript = dir.path().join("claude-fold.jsonl");
        std::fs::write(
            &transcript,
            concat!(
                r#"{"type":"user","message":{"role":"user","content":"Run tests"}}"#, "\n",
                r#"{"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"pytest"}}]}}"#, "\n",
                r#"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"pytest: command not found","is_error":true}]}}"#, "\n"
            ),
        )
        .unwrap();
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "fold".into(),
                    "run".into(),
                    "--session".into(),
                    "s-fold-1".into(),
                    "--host".into(),
                    "claude".into(),
                    "--transcript".into(),
                    transcript.to_string_lossy().into_owned(),
                    "--cwd".into(),
                    ws_str.clone(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["fold".into(), "import-history".into(), "--status".into(), "--json".into()],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["fold".into(), "import-history".into(), "--dry-run".into(), "--json".into()],
                None
            ),
            0
        );

        // 6. hook-event fail-open on valid and malformed JSON
        assert_eq!(
            run_ctx_cli_with_io(
                &["hook-event".into(), "--agent".into(), "claude".into(), "--event".into(), "Stop".into()],
                Some("{}")
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &["hook-event".into(), "--agent".into(), "claude".into(), "--event".into(), "PostToolUse".into()],
                Some("{not-valid-json")
            ),
            0
        );

        // 7. benchmark --host --effective & doctor --host --cwd
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "benchmark".into(),
                    "--host".into(),
                    "all".into(),
                    "--effective".into(),
                    "--recent".into(),
                    "2".into(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        let doc_code = run_ctx_cli_with_io(
            &[
                "doctor".into(),
                "--host".into(),
                "all".into(),
                "--cwd".into(),
                ws_str,
                "--json".into(),
            ],
            None
        );
        assert!(doc_code == 0 || doc_code == 1);

        if let Some(prev) = prev_db {
            std::env::set_var(kite_ctx::ENV_DB_PATH, prev);
        } else {
            std::env::remove_var(kite_ctx::ENV_DB_PATH);
        }
    }

    #[test]
    fn spawn_child_command_with_heartbeat_captures_stdout_via_job_object_exec() {
        let dir = TestDir::new("ctx_exec_job_heartbeat");
        #[cfg(windows)]
        let (prog, args) = (
            "cmd",
            vec!["/C".to_string(), "echo".to_string(), "kite-job-ok".to_string()],
        );
        #[cfg(not(windows))]
        let (prog, args) = ("echo", vec!["kite-job-ok".to_string()]);

        let out = spawn_child_command_with_heartbeat(prog, &args, dir.path()).unwrap();
        assert_eq!(out.code, 0);
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains("kite-job-ok"), "unexpected stdout: {text:?}");
    }

    #[test]
    fn cli_cache_report_cache_diff_storage_and_export() {
        let _guard = env_lock().lock().unwrap();
        let dir = TestDir::new("ctx_cli_v5");
        let db = dir.path().join("cli_v5.db");
        let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

        // Seed fold state + cache ledger sample + CCR entry
        {
            let engine = ContextEngine::open(&db).unwrap();
            engine
                .cache_ledger()
                .record_sample(
                    "sess-cli-v5",
                    &kite_ctx::CacheSample {
                        at_ms: 1_000,
                        input_tokens: 12_000,
                        cached_tokens: 9_000,
                        output_tokens: 400,
                    },
                    &kite_ctx::SampleMeta::default(),
                )
                .unwrap();
            let mut fold_state = kite_ctx::FoldState::default();
            let ccr_hash = engine
                .ccr()
                .put(
                    "archived fold source text",
                    "Summarized block",
                    "fold_t1",
                    "fold_cli_test",
                )
                .unwrap();
            fold_state.blocks.push(kite_ctx::FoldBlock {
                block_id: "b001".to_string(),
                run_id: "r001".to_string(),
                tier: 1,
                topic: "CLI test".to_string(),
                summary: "Summarized block".to_string(),
                direct_message_ids: vec!["m1".to_string()],
                effective_message_ids: vec!["m1".to_string()],
                direct_block_ids: Vec::new(),
                ccr_hash: Some(ccr_hash),
                created_at: 1_000,
                survived_count: 1,
                generation: kite_ctx::BlockGeneration::Young,
                active: true,
                restored_inline: false,
            });
            kite_ctx::save_fold_state(engine.store(), "sess-cli-v5", None, &fold_state).unwrap();
        }

        // 1. config set for new economy keys
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "config".into(),
                    "set".into(),
                    "fold_mode=auto".into(),
                    "output_steering=on".into(),
                    "verbosity_level=2".into(),
                    "effort_routing=true".into(),
                    "reasoning_drop=on".into(),
                    "image_rescale=on".into(),
                    "image_rescale_max_dim=1280".into(),
                    "--global".into(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 2. cache-report (global & session)
        assert_eq!(
            run_ctx_cli_with_io(&["cache-report".into(), "--json".into()], None),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "cache-report".into(),
                    "--session".into(),
                    "sess-cli-v5".into(),
                    "--full".into(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 3. cache-diff
        let diff_dir = dir.path().join("diff-reqs");
        std::fs::create_dir_all(&diff_dir).unwrap();
        std::fs::write(
            diff_dir.join("001-REQ.json"),
            r#"{"messages":[{"role":"user","content":"hello"}]}"#,
        )
        .unwrap();
        std::fs::write(
            diff_dir.join("002-REQ.json"),
            r#"{"messages":[{"role":"user","content":"hello"},{"role":"assistant","content":"hi"}]}"#,
        )
        .unwrap();
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "cache-diff".into(),
                    diff_dir.to_string_lossy().into_owned(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 4. storage backup & gc --dry-run
        let backup_dir = dir.path().join("backups");
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "storage".into(),
                    "backup".into(),
                    "--dir".into(),
                    backup_dir.to_string_lossy().into_owned(),
                    "--keep".into(),
                    "2".into(),
                    "--json".into(),
                ],
                None
            ),
            0
        );
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "storage".into(),
                    "gc".into(),
                    "--days".into(),
                    "30".into(),
                    "--dry-run".into(),
                    "--json".into(),
                ],
                None
            ),
            0
        );

        // 5. export (list + session markdown + session jsonl to file)
        assert_eq!(run_ctx_cli_with_io(&["export".into()], None), 0);
        let export_md = dir.path().join("export.md");
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "export".into(),
                    "sess-cli-v5".into(),
                    "--full".into(),
                    "--output".into(),
                    export_md.to_string_lossy().into_owned(),
                ],
                None
            ),
            0
        );
        let md_text = std::fs::read_to_string(&export_md).unwrap();
        assert!(md_text.contains("sess-cli-v5"));
        assert!(md_text.contains("archived fold source text"));

        let export_jsonl = dir.path().join("export.jsonl");
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "export".into(),
                    "sess-cli-v5".into(),
                    "--jsonl".into(),
                    "--output".into(),
                    export_jsonl.to_string_lossy().into_owned(),
                ],
                None
            ),
            0
        );
        let jsonl_text = std::fs::read_to_string(&export_jsonl).unwrap();
        assert!(jsonl_text.lines().count() >= 2);

        if let Some(prev) = prev_db {
            std::env::set_var(kite_ctx::ENV_DB_PATH, prev);
        } else {
            std::env::remove_var(kite_ctx::ENV_DB_PATH);
        }
    }

    #[test]
    fn cli_tool_fetch_fetches_local_http_and_validates_usage() {
        use std::io::{Read as _, Write as _};
        use std::net::TcpListener;

        let _guard = env_lock().lock().unwrap();
        let dir = TestDir::new("ctx_cli_tool_fetch");
        let db = dir.path().join("cli_fetch.db");
        let prev_db = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

        // Missing URL returns usage code 2
        assert_eq!(run_ctx_cli_with_io(&["tool".into(), "fetch".into()], None), 2);
        assert_eq!(
            run_ctx_cli_with_io(
                &["tool".into(), "fetch".into(), "http://127.0.0.1:1".into(), "--max-bytes".into(), "abc".into()],
                None
            ),
            2
        );

        let body = "<html><body><main><h1>Kite Fetch CLI</h1><h2>Caching</h2><p>Cached web distillation works end to end.</p></main></body></html>";
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf);
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes());
                let _ = stream.flush();
            }
        });

        let url = format!("http://127.0.0.1:{port}/guide");
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "tool".into(),
                    "fetch".into(),
                    url.clone(),
                    "--mode".into(),
                    "map".into(),
                    "--fresh".into(),
                    "--max-bytes".into(),
                    "2000".into(),
                ],
                None
            ),
            0
        );
        server.join().unwrap();

        // Warm cache hit succeeds even after local HTTP server has stopped
        assert_eq!(
            run_ctx_cli_with_io(
                &[
                    "tool".into(),
                    "fetch".into(),
                    url,
                    "--mode".into(),
                    "query".into(),
                    "--query".into(),
                    "distillation".into(),
                ],
                None
            ),
            0
        );

        if let Some(prev) = prev_db {
            std::env::set_var(kite_ctx::ENV_DB_PATH, prev);
        } else {
            std::env::remove_var(kite_ctx::ENV_DB_PATH);
        }
    }

    #[cfg(windows)]
    #[test]
    fn spawn_child_command_with_heartbeat_reaps_orphan_grandchild_without_hanging() {
        let dir = TestDir::new("ctx_exec_orphan_reap");
        let started = std::time::Instant::now();
        let args = vec![
            "-NoProfile".to_string(),
            "-Command".to_string(),
            "$p = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c ping -n 15 127.0.0.1 >nul' -PassThru -WindowStyle Hidden; Write-Output ('ctx-orphan-parent-done:' + $p.Id)".to_string(),
        ];
        let out = spawn_child_command_with_heartbeat("powershell.exe", &args, dir.path())
            .expect("spawn_child_command_with_heartbeat should finish promptly");
        let elapsed = started.elapsed();

        assert_eq!(out.code, 0);
        assert!(
            elapsed < std::time::Duration::from_secs(6),
            "kite ctx exec hung {elapsed:?} waiting on orphan grandchild stdout handle"
        );
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(
            text.contains("ctx-orphan-parent-done:"),
            "unexpected stdout: {text:?}"
        );
    }
}
