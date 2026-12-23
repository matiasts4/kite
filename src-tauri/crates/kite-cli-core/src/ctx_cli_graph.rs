//! CLI handlers for `kite ctx daemon`, `capsule`, `explore`, `impact`, and `affected`.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use kite_ctx::capsule::{
    compile_context_capsule, execute_graph_affected, execute_graph_explore, execute_graph_impact,
    CapsuleRequest, GraphAffectedRequest, GraphExploreRequest, GraphImpactRequest,
};
use kite_ctx::daemon::{
    self, default_speculative_daemon_extension, ensure_daemon_running, is_daemon_disabled,
    resolve_endpoint, DaemonServer, DaemonServerConfig,
};
use kite_ctx::graph_pool::global_graph_pool;
use kite_ctx::ContextEngine;
use serde_json::{json, Value};

/// Route `daemon | capsule | explore | impact | affected` CLI subcommands.
pub fn run_graph_cli(sub: &str, args: &[String]) -> i32 {
    match sub {
        "daemon" => cmd_daemon(args),
        "capsule" => cmd_capsule(args),
        "explore" => cmd_explore(args),
        "impact" => cmd_impact(args),
        "affected" => cmd_affected(args),
        other => {
            eprintln!("Unknown graph CLI subcommand: {other}");
            2
        }
    }
}

fn default_cwd() -> String {
    std::env::current_dir()
        .unwrap_or_else(|_| PathBuf::from("."))
        .to_string_lossy()
        .into_owned()
}

fn env_session() -> Option<String> {
    std::env::var("KITE_SESSION_ID")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn try_daemon_rpc(method: &str, params: &Value) -> Option<Value> {
    if is_daemon_disabled() {
        return None;
    }
    let Some(resp) = daemon::client::try_call_default_with_timeout(
        method,
        params.clone(),
        false,
        Duration::from_secs(120),
    ) else {
        daemon::kick_daemon_auto_start_background(std::env::current_exe().ok());
        return None;
    };
    if resp.ok {
        resp.result
    } else {
        None
    }
}

fn cmd_daemon(args: &[String]) -> i32 {
    let Some(action) = args.first().map(String::as_str) else {
        eprintln!("Usage: kite ctx daemon <start|run|stop|status|ping> [--endpoint <ep>] [--idle-secs <n>] [--json]");
        return 2;
    };
    if matches!(action, "-h" | "--help" | "help") {
        println!("Usage: kite ctx daemon <start|run|stop|status|ping> [--endpoint <ep>] [--idle-secs <n>] [--json]");
        return 0;
    }
    if action == "proxy" {
        return crate::ctx_cli_proxy::run_proxy_cli("proxy", &args[1..]);
    }

    let mut endpoint_override: Option<String> = None;
    let mut idle_secs: Option<u64> = Some(30 * 60);
    let mut as_json = false;
    let mut i = 1;
    while i < args.len() {
        match args[i].as_str() {
            "--endpoint" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--endpoint requires a value");
                    return 2;
                };
                endpoint_override = Some(val.clone());
            }
            "--idle-secs" => {
                i += 1;
                let Some(val) = args.get(i) else {
                    eprintln!("--idle-secs requires a value");
                    return 2;
                };
                match val.parse::<u64>() {
                    Ok(n) => idle_secs = if n == 0 { None } else { Some(n) },
                    Err(_) => {
                        eprintln!("Invalid --idle-secs value: {val}");
                        return 2;
                    }
                }
            }
            "--json" => as_json = true,
            other => {
                eprintln!("Unknown option for `kite ctx daemon {action}`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let endpoint = endpoint_override.unwrap_or_else(resolve_endpoint);
    match action {
        "run" => {
            let engine = match ContextEngine::open_default() {
                Ok(e) => e,
                Err(err) => {
                    eprintln!("failed to open context store: {err}");
                    return 1;
                }
            };
            let cfg = DaemonServerConfig {
                endpoint,
                idle_timeout: idle_secs.map(Duration::from_secs),
                max_watched_roots: 8,
            };
            if let Err(err) = DaemonServer::new(cfg, engine)
                .with_extension(default_speculative_daemon_extension())
                .run_blocking()
            {
                eprintln!("kite-ctxd error: {err}");
                return 1;
            }
            0
        }
        "start" => {
            let exe = std::env::current_exe().ok();
            match ensure_daemon_running(&endpoint, exe.as_deref(), Duration::from_secs(3)) {
                Ok(s) => {
                    if as_json {
                        println!(
                            "{}",
                            serde_json::to_string_pretty(&json!({
                                "ok": true,
                                "endpoint": endpoint,
                                "status": s,
                            }))
                            .unwrap_or_default()
                        );
                    } else {
                        println!(
                            "kite-ctxd running at {endpoint} (pid={}, watched_roots={}, requests={})",
                            s.pid, s.watched_roots, s.requests_served
                        );
                    }
                    0
                }
                Err(err) => {
                    eprintln!("failed to start kite-ctxd at {endpoint}: {err}");
                    1
                }
            }
        }
        "stop" => match daemon::shutdown(&endpoint, Duration::from_secs(2)) {
            Ok(resp) if resp.ok => {
                if as_json {
                    println!("{}", json!({ "ok": true, "endpoint": endpoint, "stopped": true }));
                } else {
                    println!("kite-ctxd stopped ({endpoint})");
                }
                0
            }
            Ok(resp) => {
                eprintln!("kite-ctxd shutdown failed: {:?}", resp.error);
                1
            }
            Err(err) => {
                if as_json {
                    println!("{}", json!({ "ok": false, "endpoint": endpoint, "error": err.to_string() }));
                } else {
                    eprintln!("kite-ctxd not reachable at {endpoint}: {err}");
                }
                1
            }
        },
        "status" => match daemon::status(&endpoint, Duration::from_secs(2)) {
            Ok(st) => {
                if as_json {
                    println!("{}", serde_json::to_string_pretty(&st).unwrap_or_default());
                } else {
                    println!(
                        "kite-ctxd: running (pid={}, uptime={}s, requests={}, watched_roots={}, cached_files={}, endpoint={})",
                        st.pid, st.uptime_secs, st.requests_served, st.watched_roots, st.cached_files, endpoint
                    );
                }
                0
            }
            Err(err) => {
                if as_json {
                    println!("{}", json!({ "running": false, "endpoint": endpoint, "error": err.to_string() }));
                } else {
                    println!("kite-ctxd: stopped ({endpoint})");
                }
                1
            }
        },
        "ping" => {
            let t0 = Instant::now();
            match daemon::ping(&endpoint, Duration::from_secs(2)) {
                Ok(resp) if resp.ok => {
                    let rtt_ms = t0.elapsed().as_secs_f64() * 1000.0;
                    if as_json {
                        println!("{}", json!({ "ok": true, "endpoint": endpoint, "rtt_ms": rtt_ms }));
                    } else {
                        println!("pong from {endpoint} ({rtt_ms:.2} ms)");
                    }
                    0
                }
                Ok(resp) => {
                    eprintln!("ping failed: {:?}", resp.error);
                    1
                }
                Err(err) => {
                    if as_json {
                        println!("{}", json!({ "ok": false, "endpoint": endpoint, "error": err.to_string() }));
                    } else {
                        eprintln!("kite-ctxd not reachable at {endpoint}: {err}");
                    }
                    1
                }
            }
        }
        "graph-stats" | "shadow-status" | "hermetic-stats" => {
            let rpc = match action { "shadow-status" => "shadow_status", "hermetic-stats" => "hermetic_stats", _ => "graph_stats" };
            match daemon::client::call(&endpoint, rpc, json!({}), Duration::from_secs(5)) {
                Ok(resp) if resp.ok => { println!("{}", serde_json::to_string_pretty(&resp.result.unwrap_or_else(|| json!({}))).unwrap_or_else(|_| "{}".to_string())); 0 }
                Ok(resp) => { eprintln!("{action} failed: {:?}", resp.error); 1 }
                Err(err) => { eprintln!("kite-ctxd not reachable at {endpoint}: {err}"); 1 }
            }
        }
        other => {
            eprintln!("Unknown daemon action '{other}' (expected start|run|stop|status|ping|graph-stats|shadow-status|hermetic-stats)");
            2
        }
    }
}

fn cmd_capsule(args: &[String]) -> i32 {
    let mut query: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut budget: Option<usize> = None;
    let mut session: Option<String> = env_session();
    let mut swarm: Option<String> = None;
    let mut include_tests = true;
    let mut include_git_diff = true;
    let mut fresh = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                println!("Usage: kite ctx capsule <query> [--cwd <dir>] [--budget <tokens>] [--session <id>] [--swarm <id>] [--no-tests] [--no-diff] [--fresh] [--json]");
                return 0;
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).cloned();
            }
            "--budget" => {
                i += 1;
                budget = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--session" => {
                i += 1;
                session = args.get(i).cloned();
            }
            "--swarm" => {
                i += 1;
                swarm = args.get(i).cloned();
            }
            "--no-tests" => include_tests = false,
            "--no-diff" => include_git_diff = false,
            "--fresh" => fresh = true,
            "--json" => as_json = true,
            pos if !pos.starts_with('-') && query.is_none() => query = Some(pos.to_string()),
            other => {
                eprintln!("Unknown option for `kite ctx capsule`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let Some(query) = query.filter(|s| !s.trim().is_empty()) else {
        eprintln!("Usage: kite ctx capsule <query> [--cwd <dir>] [--budget <tokens>] [--session <id>] [--swarm <id>] [--no-tests] [--no-diff] [--fresh] [--json]");
        return 2;
    };
    let req = CapsuleRequest {
        cwd: cwd.unwrap_or_else(default_cwd),
        query,
        symbols: None,
        files: None,
        budget_tokens: budget,
        session_id: session,
        parent_session_id: None,
        swarm_id: swarm,
        include_tests: Some(include_tests),
        include_git_diff: Some(include_git_diff),
        fresh: Some(fresh),
    };

    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(val) = try_daemon_rpc("graph_capsule", &params) {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
            } else if let Some(text) = val.get("text").and_then(Value::as_str) {
                println!("{text}");
            }
            return 0;
        }
    }

    let engine = ContextEngine::open_default().ok();
    match compile_context_capsule(engine.as_ref(), global_graph_pool(), &req) {
        Ok(resp) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&resp).unwrap_or_default());
            } else {
                println!("{}", resp.text);
            }
            0
        }
        Err(err) => {
            eprintln!("capsule error: {err}");
            1
        }
    }
}

fn cmd_explore(args: &[String]) -> i32 {
    let mut query: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut limit: Option<usize> = None;
    let mut budget: Option<usize> = None;
    let mut fresh = false;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                println!("Usage: kite ctx explore <query> [--cwd <dir>] [--limit <n>] [--budget <tokens>] [--fresh] [--json]");
                return 0;
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).cloned();
            }
            "--limit" => {
                i += 1;
                limit = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--budget" => {
                i += 1;
                budget = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--fresh" => fresh = true,
            "--json" => as_json = true,
            pos if !pos.starts_with('-') && query.is_none() => query = Some(pos.to_string()),
            other => {
                eprintln!("Unknown option for `kite ctx explore`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let Some(query) = query.filter(|s| !s.trim().is_empty()) else {
        eprintln!("Usage: kite ctx explore <query> [--cwd <dir>] [--limit <n>] [--budget <tokens>] [--fresh] [--json]");
        return 2;
    };
    let req = GraphExploreRequest {
        cwd: cwd.unwrap_or_else(default_cwd),
        query,
        limit,
        budget_tokens: budget,
        session_id: env_session(),
        swarm_id: None,
        fresh: Some(fresh),
    };

    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(val) = try_daemon_rpc("graph_explore", &params) {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
            } else if let Some(text) = val.get("text").and_then(Value::as_str) {
                println!("{text}");
            }
            return 0;
        }
    }

    let engine = ContextEngine::open_default().ok();
    match execute_graph_explore(engine.as_ref(), global_graph_pool(), &req) {
        Ok(resp) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&resp).unwrap_or_default());
            } else {
                println!("{}", resp.text);
            }
            0
        }
        Err(err) => {
            eprintln!("explore error: {err}");
            1
        }
    }
}

fn cmd_impact(args: &[String]) -> i32 {
    let mut target: Option<String> = None;
    let mut cwd: Option<String> = None;
    let mut depth: Option<usize> = None;
    let mut limit: Option<usize> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                println!("Usage: kite ctx impact <target> [--cwd <dir>] [--depth <n>] [--limit <n>] [--json]");
                return 0;
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).cloned();
            }
            "--depth" => {
                i += 1;
                depth = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--limit" => {
                i += 1;
                limit = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--json" => as_json = true,
            pos if !pos.starts_with('-') && target.is_none() => target = Some(pos.to_string()),
            other => {
                eprintln!("Unknown option for `kite ctx impact`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let Some(target) = target.filter(|s| !s.trim().is_empty()) else {
        eprintln!("Usage: kite ctx impact <target> [--cwd <dir>] [--depth <n>] [--limit <n>] [--json]");
        return 2;
    };
    let req = GraphImpactRequest {
        cwd: cwd.unwrap_or_else(default_cwd),
        target,
        max_depth: depth,
        limit,
    };

    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(val) = try_daemon_rpc("graph_impact", &params) {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
            } else if let Some(text) = val.get("text").and_then(Value::as_str) {
                println!("{text}");
            }
            return 0;
        }
    }

    match execute_graph_impact(global_graph_pool(), &req) {
        Ok(resp) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&resp).unwrap_or_default());
            } else {
                println!("{}", resp.text);
            }
            0
        }
        Err(err) => {
            eprintln!("impact error: {err}");
            1
        }
    }
}

fn cmd_affected(args: &[String]) -> i32 {
    let mut files: Vec<String> = Vec::new();
    let mut cwd: Option<String> = None;
    let mut limit: Option<usize> = None;
    let mut as_json = false;

    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "-h" | "--help" | "help" => {
                println!("Usage: kite ctx affected [file...] [--cwd <dir>] [--limit <n>] [--json]");
                return 0;
            }
            "--cwd" => {
                i += 1;
                cwd = args.get(i).cloned();
            }
            "--limit" => {
                i += 1;
                limit = args.get(i).and_then(|s| s.parse::<usize>().ok());
            }
            "--json" => as_json = true,
            pos if !pos.starts_with('-') => files.push(pos.to_string()),
            other => {
                eprintln!("Unknown option for `kite ctx affected`: {other}");
                return 2;
            }
        }
        i += 1;
    }

    let req = GraphAffectedRequest {
        cwd: cwd.unwrap_or_else(default_cwd),
        files: if files.is_empty() { None } else { Some(files) },
        limit,
    };

    if let Ok(params) = serde_json::to_value(&req) {
        if let Some(val) = try_daemon_rpc("graph_affected", &params) {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&val).unwrap_or_default());
            } else if let Some(text) = val.get("text").and_then(Value::as_str) {
                println!("{text}");
            }
            return 0;
        }
    }

    match execute_graph_affected(global_graph_pool(), &req) {
        Ok(resp) => {
            if as_json {
                println!("{}", serde_json::to_string_pretty(&resp).unwrap_or_default());
            } else {
                println!("{}", resp.text);
            }
            0
        }
        Err(err) => {
            eprintln!("affected error: {err}");
            1
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use kite_ctx::graph_pool::ENV_GRAPH_CACHE_DIR;
    use tempfile::TempDir;

    #[test]
    fn cli_graph_commands_work_in_process_on_temp_repo() {
        let cache = TempDir::new().unwrap();
        let old_cache = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        let old_no_daemon = std::env::var(daemon::ENV_NO_DAEMON).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache.path());
        std::env::set_var(daemon::ENV_NO_DAEMON, "1");

        let ws = TempDir::new().unwrap();
        let cwd = ws.path().to_string_lossy().into_owned();
        std::fs::write(
            ws.path().join("math.rs"),
            "pub fn cli_target_fn(v: i32) -> i32 {\n    v * 2\n}\n\npub fn cli_caller_fn(v: i32) -> i32 {\n    cli_target_fn(v)\n}\n",
        )
        .unwrap();
        std::fs::write(
            ws.path().join("math_test.rs"),
            "#[test]\nfn test_cli_caller() {\n    assert_eq!(cli_caller_fn(2), 4);\n}\n",
        )
        .unwrap();

        let s = |v: &str| v.to_string();
        assert_eq!(
            run_graph_cli("capsule", &[s("cli_target_fn"), s("--cwd"), cwd.clone(), s("--no-diff"), s("--json")]),
            0
        );
        assert_eq!(
            run_graph_cli("explore", &[s("cli_target_fn"), s("--cwd"), cwd.clone(), s("--limit"), s("5"), s("--json")]),
            0
        );
        assert_eq!(
            run_graph_cli("impact", &[s("cli_target_fn"), s("--cwd"), cwd.clone(), s("--depth"), s("2"), s("--json")]),
            0
        );
        assert_eq!(
            run_graph_cli("affected", &[s("math.rs"), s("--cwd"), cwd, s("--json")]),
            0
        );

        match old_cache {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
        match old_no_daemon {
            Some(v) => std::env::set_var(daemon::ENV_NO_DAEMON, v),
            None => std::env::remove_var(daemon::ENV_NO_DAEMON),
        }
    }
}
