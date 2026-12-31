//! Composite `kite-ctxd` RPC extension wiring semantic graph, hermetic check cache,
//! swarm singleflight coalescing, and speculative shadow verification.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};

use crate::daemon::client::try_call_default_with_timeout;
use crate::daemon::graph_ext::GraphDaemonExtension;
use crate::daemon::lifecycle::is_daemon_disabled;
use crate::daemon::server::DaemonRpcExtension;
use crate::error::{CtxError, Result};
use crate::graph_pool::{GraphPool, DEFAULT_GRAPH_POOL_CAP};
use crate::hermetic::global_hermetic_cache;
use crate::shadow_verify::{ShadowConfig, ShadowDiagnostic, ShadowVerifier};
use crate::singleflight::global_singleflight_hub;
use crate::tools::run_checks::{execute_run_checks, CheckCommandItem, RunChecksRequest};
use crate::ContextEngine;

const SHADOW_BRIDGE_TIMEOUT: Duration = Duration::from_millis(250);

/// Composite [`DaemonRpcExtension`] reusing one shared [`GraphPool`] across
/// graph queries and speculative shadow verification.
pub struct SpeculativeDaemonExtension {
    inner: GraphDaemonExtension,
    pool: Arc<GraphPool>,
    shadow: ShadowVerifier,
}

impl SpeculativeDaemonExtension {
    pub fn new(pool: Arc<GraphPool>, shadow_config: ShadowConfig) -> Self {
        let shadow = ShadowVerifier::new(Arc::clone(&pool), shadow_config);
        let inner = GraphDaemonExtension::new(Arc::clone(&pool));
        Self {
            inner,
            pool,
            shadow,
        }
    }

    pub fn pool(&self) -> &Arc<GraphPool> {
        &self.pool
    }

    pub fn shadow(&self) -> &ShadowVerifier {
        &self.shadow
    }
}

/// Default [`SpeculativeDaemonExtension`] with a shared 4-repo LRU [`GraphPool`]
/// and default [`ShadowConfig`].
pub fn default_speculative_daemon_extension() -> Arc<dyn DaemonRpcExtension> {
    let pool = Arc::new(GraphPool::new(DEFAULT_GRAPH_POOL_CAP));
    Arc::new(SpeculativeDaemonExtension::new(pool, ShadowConfig::default()))
}

impl DaemonRpcExtension for SpeculativeDaemonExtension {
    fn handle(
        &self,
        method: &str,
        params: &Value,
        engine: &ContextEngine,
    ) -> Option<Result<Value>> {
        match method {
            "run_checks" => Some(
                serde_json::from_value::<RunChecksRequest>(params.clone())
                    .map_err(Into::into)
                    .and_then(|req| {
                        let resp = execute_run_checks(Some(engine), &req);
                        serde_json::to_value(resp).map_err(Into::into)
                    }),
            ),
            "broker_run_check" => Some(handle_broker_run_check(params, engine)),
            "governor_stats" => Some(
                serde_json::to_value(crate::governor::global_verification_governor().stats())
                    .map_err(Into::into),
            ),
            "warm_runner_stats" => Some(
                serde_json::to_value(crate::warm_runner::global_warm_runner_pool().stats())
                    .map_err(Into::into),
            ),
            "cargo_batch_stats" => Some(
                serde_json::to_value(crate::cargo_batch::global_cargo_batch_coordinator().stats())
                    .map_err(Into::into),
            ),
            "shadow_notify_edit" => {
                let cwd = params
                    .get("cwd")
                    .or_else(|| params.get("root"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                let rel_path = params
                    .get("rel_path")
                    .or_else(|| params.get("path"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if cwd.is_empty() || rel_path.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "shadow_notify_edit requires 'cwd' and 'rel_path'".to_string(),
                    )));
                }
                let plan =
                    self.shadow
                        .notify_edit(Some(engine.clone()), Path::new(cwd), rel_path);
                let scheduled = plan.is_some();
                Some(Ok(json!({
                    "scheduled": scheduled,
                    "plan": plan,
                })))
            }
            "shadow_drain_diagnostics" => {
                let cwd = params
                    .get("cwd")
                    .or_else(|| params.get("root"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if cwd.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "shadow_drain_diagnostics requires 'cwd'".to_string(),
                    )));
                }
                let diagnostics = self.shadow.drain_diagnostics(Path::new(cwd));
                Some(Ok(json!({ "diagnostics": diagnostics })))
            }
            "shadow_post_tool" => {
                let cwd = params
                    .get("cwd")
                    .or_else(|| params.get("root"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                if cwd.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "shadow_post_tool requires 'cwd'".to_string(),
                    )));
                }
                let scheduled = params
                    .get("rel_path")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .and_then(|rel| {
                        self.shadow
                            .notify_edit(Some(engine.clone()), Path::new(cwd), rel)
                    })
                    .is_some();
                let diagnostics = self.shadow.drain_diagnostics(Path::new(cwd));
                Some(Ok(json!({ "scheduled": scheduled, "diagnostics": diagnostics })))
            }
            "shadow_status" => Some(serde_json::to_value(self.shadow.status()).map_err(Into::into)),
            "hermetic_stats" => {
                Some(serde_json::to_value(global_hermetic_cache().stats()).map_err(Into::into))
            }
            "singleflight_stats" => Some(
                serde_json::to_value(global_singleflight_hub().combined_stats())
                    .map_err(Into::into),
            ),
            _ => self.inner.handle(method, params, engine),
        }
    }
}

fn handle_broker_run_check(params: &Value, engine: &ContextEngine) -> Result<Value> {
    let command = params
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CtxError::InvalidInput("broker_run_check requires 'command'".to_string()))?;
    let cwd = params
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let fresh = params.get("fresh").and_then(Value::as_bool).unwrap_or(false);
    let timeout_sec = params.get("timeout_sec").and_then(Value::as_u64);
    let output_mode = params
        .get("output_mode")
        .and_then(Value::as_str)
        .map(str::to_string);
    let before_hits = global_hermetic_cache().stats().hits;
    let req = RunChecksRequest {
        cwd: cwd.clone(),
        commands: vec![CheckCommandItem {
            id: None,
            name: None,
            command: command.to_string(),
            cwd,
            timeout_sec,
            after: Vec::new(),
            after_any: Vec::new(),
            reserve_output_bytes: None,
        }],
        concurrency: Some(1),
        timeout_sec,
        output_mode,
        max_bytes: None,
        fresh: Some(fresh),
        fail_fast: Some(false),
        session_id: params
            .get("session_id")
            .and_then(Value::as_str)
            .map(str::to_string),
        agent: params.get("agent").and_then(Value::as_str).map(str::to_string),
        provider: params
            .get("provider")
            .and_then(Value::as_str)
            .map(str::to_string),
        model: params.get("model").and_then(Value::as_str).map(str::to_string),
    };
    let resp = execute_run_checks(Some(engine), &req);
    let after_hits = global_hermetic_cache().stats().hits;
    let first = resp.results.first();
    let exit_code = first.map(|r| r.exit_code).unwrap_or(if resp.failed == 0 { 0 } else { 1 });
    let timed_out = first.map(|r| r.timed_out).unwrap_or(false);
    let output = first
        .map(|r| if r.output.is_empty() { resp.text.clone() } else { r.output.clone() })
        .unwrap_or(resp.text);
    let ccr_hash = first.and_then(|r| r.ccr_hash.clone());
    Ok(json!({
        "exit_code": exit_code,
        "timed_out": timed_out,
        "output": output,
        "cache_hit": after_hits > before_hits,
        "elapsed_ms": resp.elapsed_ms,
        "ccr_hash": ccr_hash,
    }))
}

/// Non-blocking `PostToolUse` hook bridge to `kite-ctxd` shadow verification.
///
/// For edit/write tools with at least one file path, fires `shadow_notify_edit`
/// for the first edited file normalized relative to `cwd`. On every tool
/// boundary, drains pending shadow diagnostics and returns any formatted
/// (`<= 3`-line) blocks joined with newlines.
pub fn post_tool_shadow_bridge(
    cwd: &Path,
    tool_kind: &str,
    file_paths: &[String],
) -> Option<String> {
    if is_daemon_disabled() {
        return None;
    }
    let cwd_str = cwd.to_string_lossy();
    let kind_lc = tool_kind.trim().to_ascii_lowercase();
    let is_edit_tool = matches!(
        kind_lc.as_str(),
        "edit" | "write" | "file_edit" | "file_write"
    );
    let rel_path = if is_edit_tool {
        file_paths.first().and_then(|first| normalize_rel_to_cwd(cwd, first))
    } else {
        None
    };

    let resp = try_call_default_with_timeout(
        "shadow_post_tool",
        json!({ "cwd": cwd_str, "rel_path": rel_path }),
        false,
        SHADOW_BRIDGE_TIMEOUT,
    )?;
    if !resp.ok {
        return None;
    }
    let diags_val = resp.result?.get("diagnostics")?.clone();
    let diagnostics: Vec<ShadowDiagnostic> = serde_json::from_value(diags_val).ok()?;
    if diagnostics.is_empty() {
        return None;
    }
    let joined = diagnostics
        .into_iter()
        .map(|d| d.formatted.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    (!joined.is_empty()).then_some(joined)
}

fn normalize_rel_to_cwd(cwd: &Path, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let path = Path::new(trimmed);
    if !path.is_absolute() {
        return Some(trimmed.replace('\\', "/"));
    }
    let cwd_canon = cwd.canonicalize().unwrap_or_else(|_| cwd.to_path_buf());
    let path_canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    path_canon
        .strip_prefix(&cwd_canon)
        .or_else(|_| path.strip_prefix(cwd))
        .ok()
        .map(|rel| rel.to_string_lossy().replace('\\', "/"))
        .filter(|s| !s.is_empty())
}

/// Compact canonical workspace root helper aligned with `hermetic::fast_workspace_root`
/// and `shared_ctx::canonical_workspace_root` (no `\\?\` prefix drift on Windows, zero `git.exe` spawn).
#[allow(dead_code)]
pub(crate) fn canonical_ws_root_str(cwd: &Path) -> String {
    let base = crate::hermetic::fast_workspace_root(cwd).unwrap_or_else(|| cwd.to_path_buf());
    crate::shared_ctx::canonical_workspace_root(&base)
}

/// Compact probe returning `(hermetic_hits, hermetic_misses, sf_coalesced)` from a
/// live daemon if reachable, falling back to local process globals.
pub(crate) fn probe_exec_telemetry(endpoint: &str, timeout: Duration) -> (u64, u64, u64) {
    let (h_hits, h_misses) = crate::daemon::client::call_if_running(
        endpoint,
        "hermetic_stats",
        json!({}),
        timeout,
    )
    .ok()
    .filter(|r| r.ok)
    .and_then(|r| r.result)
    .and_then(|v| {
        Some((
            v.get("hits")?.as_u64()?,
            v.get("misses")?.as_u64()?,
        ))
    })
    .unwrap_or_else(|| {
        let s = global_hermetic_cache().stats();
        (s.hits, s.misses)
    });

    let sf_coalesced = crate::daemon::client::call_if_running(
        endpoint,
        "singleflight_stats",
        json!({}),
        timeout,
    )
    .ok()
    .filter(|r| r.ok)
    .and_then(|r| r.result)
    .and_then(|v| v.get("total_coalesced_followers")?.as_u64())
    .unwrap_or_else(|| global_singleflight_hub().combined_stats().total_coalesced_followers);

    (h_hits, h_misses, sf_coalesced)
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Barrier};
    use std::thread;

    use super::*;
    use crate::daemon::client;
    use crate::daemon::server::{DaemonServer, DaemonServerConfig};
    use crate::daemon::transport::DaemonEndpoint;
    use crate::graph_pool::ENV_GRAPH_CACHE_DIR;

    #[test]
    fn normalize_rel_handles_relative_and_absolute_paths() {
        let tmp = tempfile::tempdir().unwrap();
        let nested = tmp.path().join("src").join("lib.rs");
        std::fs::create_dir_all(nested.parent().unwrap()).unwrap();
        std::fs::write(&nested, "pub fn ok() {}\n").unwrap();

        assert_eq!(
            normalize_rel_to_cwd(tmp.path(), "src\\lib.rs").as_deref(),
            Some("src/lib.rs")
        );
        assert_eq!(
            normalize_rel_to_cwd(tmp.path(), &nested.to_string_lossy()).as_deref(),
            Some("src/lib.rs")
        );
        assert_eq!(normalize_rel_to_cwd(tmp.path(), "   "), None);
    }

    fn init_test_git_repo(dir: &Path) {
        let _ = crate::hidden_command("git").current_dir(dir).args(["init", "-q"]).status();
        let _ = std::fs::write(dir.join(".keep"), "ok\n");
    }

    #[test]
    fn daemon_serves_speculative_stats_and_coalesces_parallel_run_checks() {
        let cache = tempfile::tempdir().unwrap();
        let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache.path());

        let ws = tempfile::tempdir().unwrap();
        init_test_git_repo(ws.path());
        let endpoint = DaemonEndpoint::test_endpoint("speculative-ext");
        let engine = ContextEngine::open_in_memory().expect("in-memory engine");
        let cfg = DaemonServerConfig {
            endpoint: endpoint.clone(),
            idle_timeout: None,
            max_watched_roots: 4,
        };
        let mut handle = DaemonServer::new(cfg, engine)
            .with_extension(default_speculative_daemon_extension())
            .start_in_background()
            .expect("start daemon with speculative ext");

        // Verify stats RPC endpoints respond cleanly.
        for method in [
            "shadow_status",
            "hermetic_stats",
            "singleflight_stats",
            "governor_stats",
        ] {
            let resp = client::call(&endpoint, method, json!({}), Duration::from_secs(3))
                .expect("stats rpc");
            assert!(resp.ok, "{method} failed: {resp:?}");
        }

        // Verify broker_run_check executes cleanly and returns structured exit_code/output.
        let broker_resp = client::call(
            &endpoint,
            "broker_run_check",
            json!({
                "command": "echo broker-ok",
                "cwd": ws.path().to_string_lossy(),
                "fresh": true,
            }),
            Duration::from_secs(10),
        )
        .expect("broker_run_check rpc");
        assert!(broker_resp.ok, "broker_run_check failed: {broker_resp:?}");
        let broker_res = broker_resp.result.expect("broker result");
        assert_eq!(broker_res["exit_code"].as_i64(), Some(0));

        // Snapshot singleflight stats before launching N = 4 concurrent run_checks clients.
        let before = client::call(&endpoint, "singleflight_stats", json!({}), Duration::from_secs(3))
            .expect("sf before")
            .result
            .expect("sf result");
        let before_execs = before["checks"]["executions"].as_u64().unwrap_or(0);
        let before_coalesced = before["checks"]["coalesced_followers"].as_u64().unwrap_or(0);

        // Use a single cross-platform slow command with zero shell metacharacters.
        #[cfg(windows)]
        let slow_cmd = "ping -n 2 127.0.0.1".to_string();
        #[cfg(not(windows))]
        let slow_cmd = "sleep 0.25".to_string();

        const N: usize = 4;
        let barrier = Arc::new(Barrier::new(N));
        let cwd = ws.path().to_string_lossy().into_owned();
        let mut threads = Vec::with_capacity(N);
        for _ in 0..N {
            let ep = endpoint.clone();
            let b = Arc::clone(&barrier);
            let cwd_c = cwd.clone();
            let cmd_c = slow_cmd.clone();
            threads.push(thread::spawn(move || {
                b.wait();
                client::call(
                    &ep,
                    "run_checks",
                    json!({
                        "cwd": cwd_c,
                        "fresh": true,
                        "commands": [{ "name": "slow", "command": cmd_c }]
                    }),
                    Duration::from_secs(15),
                )
                .expect("run_checks rpc")
            }));
        }

        for t in threads {
            let resp = t.join().expect("client thread panicked");
            assert!(resp.ok, "run_checks RPC failed: {resp:?}");
            assert_eq!(resp.result.as_ref().and_then(|v| v.get("passed")).and_then(Value::as_u64), Some(1));
        }

        let after = client::call(&endpoint, "singleflight_stats", json!({}), Duration::from_secs(3))
            .expect("sf after")
            .result
            .expect("sf after result");
        let after_execs = after["checks"]["executions"].as_u64().unwrap_or(0);
        let after_coalesced = after["checks"]["coalesced_followers"].as_u64().unwrap_or(0);

        assert_eq!(
            after_execs - before_execs,
            1,
            "expected N=4 parallel run_checks RPCs to coalesce into 1 execution; before={before}, after={after}"
        );
        assert!(
            after_coalesced - before_coalesced >= (N - 1) as u64,
            "expected >= {} coalesced followers; before={before}, after={after}",
            N - 1
        );

        handle.stop();

        match old_env {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }

    #[test]
    #[ignore = "manual release benchmark for ODD 2 hermetic cache, shadow verify, and swarm singleflight"]
    fn bench_odd2_hermetic_shadow_singleflight() {
        use std::sync::Barrier;

        let cache_dir = tempfile::tempdir().unwrap();
        let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache_dir.path());

        let ws = tempfile::tempdir().unwrap();
        init_test_git_repo(ws.path());
        std::fs::create_dir_all(ws.path().join("crates/core/src")).unwrap();
        std::fs::create_dir_all(ws.path().join("crates/unrelated/src")).unwrap();
        std::fs::write(ws.path().join("Cargo.toml"), "[workspace]\nmembers = [\"crates/core\", \"crates/unrelated\"]\n").unwrap();
        std::fs::write(ws.path().join("crates/core/Cargo.toml"), "[package]\nname = \"core-pkg\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
        std::fs::write(ws.path().join("crates/core/src/lib.rs"), "pub fn core_v() -> i32 { 1 }\n").unwrap();
        std::fs::write(ws.path().join("crates/unrelated/Cargo.toml"), "[package]\nname = \"unrel\"\nversion = \"0.1.0\"\nedition = \"2021\"\n").unwrap();
        std::fs::write(ws.path().join("crates/unrelated/src/lib.rs"), "pub fn unrel_v() -> i32 { 1 }\n").unwrap();

        let db_path = cache_dir.path().join("odd2-bench.db");
        let engine = ContextEngine::open(&db_path).unwrap();
        let pool = Arc::new(GraphPool::new(2));
        let cmd = "cargo check -p core-pkg";
        let canonical_args = crate::shared_ctx::canonical_json_string(&json!({
            "command": cmd, "cwd": ".", "output_mode": "compact", "max_bytes": crate::output_budget::DEFAULT_INLINE_MAX_BYTES
        }));
        let ws_key = canonical_ws_root_str(ws.path());

        // 1. Hermetic cache across 10 mixed edits (6 unrelated -> hit, 4 in-closure -> miss)
        let init_closure = crate::hermetic::compute_hermetic_closure(&pool, ws.path(), cmd).unwrap();
        let entry = crate::hermetic::build_hermetic_entry(0, false, 120, 64, "ok".into(), None, "run_checks", init_closure.file_count);
        crate::hermetic::global_hermetic_cache().put(Some(&engine), &ws_key, &init_closure.fingerprint, &canonical_args, &entry);

        let mut hit_runs_ms = Vec::new();
        let mut hits = 0usize;
        let mut misses = 0usize;
        for i in 0..10 {
            if i < 6 {
                std::fs::write(ws.path().join("crates/unrelated/src/lib.rs"), format!("pub fn unrel_v() -> i32 {{ {i} }}\n")).unwrap();
                let _ = pool.notify_file_changed(ws.path(), "crates/unrelated/src/lib.rs");
            } else {
                std::fs::write(ws.path().join("crates/core/src/lib.rs"), format!("pub fn core_v() -> i32 {{ {i} }}\n")).unwrap();
                let _ = pool.notify_file_changed(ws.path(), "crates/core/src/lib.rs");
            }
            let t0 = std::time::Instant::now();
            let cl = crate::hermetic::compute_hermetic_closure(&pool, ws.path(), cmd).unwrap();
            let found = crate::hermetic::global_hermetic_cache().get(Some(&engine), &ws_key, &cl.fingerprint, &canonical_args);
            let ms = t0.elapsed().as_secs_f64() * 1000.0;
            if found.is_some() {
                hits += 1;
                hit_runs_ms.push(ms);
            } else {
                misses += 1;
            }
        }
        assert_eq!(hits, 6);
        assert_eq!(misses, 4);
        hit_runs_ms.sort_by(|a, b| a.total_cmp(b));

        // 2. N = 6 parallel swarm RPC singleflight coalescing over live daemon
        let endpoint = DaemonEndpoint::test_endpoint("odd2-sf-bench");
        let cfg = DaemonServerConfig { endpoint: endpoint.clone(), idle_timeout: None, max_watched_roots: 4 };
        let mut handle = DaemonServer::new(cfg, ContextEngine::open_in_memory().unwrap())
            .with_extension(default_speculative_daemon_extension())
            .start_in_background()
            .unwrap();
        let before = client::call(&endpoint, "singleflight_stats", json!({}), Duration::from_secs(3)).unwrap().result.unwrap();
        let b_ex = before["checks"]["executions"].as_u64().unwrap_or(0);
        let b_co = before["checks"]["coalesced_followers"].as_u64().unwrap_or(0);
        const WORKERS: usize = 6;
        let barrier = Arc::new(Barrier::new(WORKERS));
        let slow_cmd = if cfg!(windows) { "ping -n 2 127.0.0.1 >nul" } else { "sleep 0.25" };
        let cwd_s = ws.path().to_string_lossy().to_string();
        let t_sf = std::time::Instant::now();
        let mut handles = Vec::with_capacity(WORKERS);
        for _ in 0..WORKERS {
            let b = Arc::clone(&barrier);
            let ep = endpoint.clone();
            let c = cwd_s.clone();
            handles.push(std::thread::spawn(move || {
                b.wait();
                client::call(&ep, "run_checks", json!({ "cwd": c, "fresh": true, "commands": [{ "name": "swarm-check", "command": slow_cmd }] }), Duration::from_secs(15)).unwrap()
            }));
        }
        for h in handles { assert!(h.join().unwrap().ok); }
        let sf_wall_ms = t_sf.elapsed().as_secs_f64() * 1000.0;
        let after = client::call(&endpoint, "singleflight_stats", json!({}), Duration::from_secs(3)).unwrap().result.unwrap();
        let sf_execs = after["checks"]["executions"].as_u64().unwrap_or(0) - b_ex;
        let sf_coalesced = after["checks"]["coalesced_followers"].as_u64().unwrap_or(0) - b_co;
        handle.stop();

        let summary = format!(
            "ODD2_BENCH hermetic_hit_rate_pct={:.1} hermetic_hits={} hermetic_misses={} hermetic_hit_med_ms={:.3} hermetic_hit_max_ms={:.3} sf_workers={} sf_executions={} sf_coalesced={} sf_wall_ms={:.1}",
            (hits as f64 / 10.0) * 100.0,
            hits, misses,
            hit_runs_ms[hit_runs_ms.len() / 2],
            *hit_runs_ms.last().unwrap(),
            WORKERS, sf_execs, sf_coalesced, sf_wall_ms
        );
        println!("{summary}");
        if let Ok(out) = std::env::var("ODD2_BENCH_OUT") { let _ = std::fs::write(out, format!("{summary}\n")); }
        match old_env { Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v), None => std::env::remove_var(ENV_GRAPH_CACHE_DIR) }
    }
}
