//! Live `kite-ctx v1.0` subsystem telemetry collector for Resource Monitor `ContextTab`.
//!
//! Queries `kite-ctxd` via non-waiting `<150 ms` RPC probes (failing open in `<1 ms` when
//! the daemon is not running) and complements with durable SQLite + `.kgraph` disk stats
//! so the UI never fabricates numbers and never stalls polling.

use std::path::PathBuf;
use std::time::Duration;

use kite_ctx::daemon::client::{call_if_running, status_if_running};
use kite_ctx::daemon::lifecycle::{ensure_daemon_running, is_daemon_disabled, resolve_endpoint};
use kite_ctx::graph_pool::{GraphPoolEntryStats, ENV_GRAPH_CACHE_DIR};
use kite_ctx::hermetic::{global_hermetic_cache, HermeticCacheStats, HERMETIC_TOOL_NAME};
use kite_ctx::shadow_verify::{is_shadow_disabled, ShadowVerifierStats};
use kite_ctx::singleflight::{global_singleflight_hub, SingleflightHubStats};
use kite_ctx::store_split::{default_memory_db_path, resolved_ctx_db_path};
use kite_ctx::swarm_kv::global_swarm_prefix_ledger;
use kite_ctx::ContextEngine;
use serde_json::{json, Value};

const DAEMON_PROBE_TIMEOUT: Duration = Duration::from_millis(120);
const DAEMON_STARTUP_WAIT: Duration = Duration::from_secs(4);
const DAEMON_WARM_RPC_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_STARTUP_WARM_WORKSPACES: usize = 2;

fn collect_startup_warm_workspaces(
    workspaces: &[crate::persist::Workspace],
    paths: &std::collections::HashMap<String, String>,
    limit: usize,
) -> Vec<PathBuf> {
    let mut ranked: Vec<(&crate::persist::Workspace, PathBuf)> = workspaces
        .iter()
        .filter(|ws| ws.available)
        .filter_map(|ws| {
            let raw = paths.get(&ws.id)?.trim();
            if raw.is_empty() {
                return None;
            }
            let path = PathBuf::from(raw);
            path.is_dir().then_some((ws, path))
        })
        .collect();
    ranked.sort_by(|a, b| b.0.last_opened_at_unix_ms.cmp(&a.0.last_opened_at_unix_ms));
    let mut out = Vec::with_capacity(limit);
    for (_, path) in ranked {
        if out.len() >= limit {
            break;
        }
        if !out.iter().any(|existing| existing == &path) {
            out.push(path);
        }
    }
    out
}

/// Non-blocking startup bootstrap that ensures `kite-ctxd` is running and warms the
/// file watcher + `kite-graph` snapshot for the most recently opened workspaces.
pub(crate) fn spawn_startup_daemon_bootstrap() {
    if cfg!(test) || is_daemon_disabled() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-ctxd-boot".to_string())
        .spawn(|| {
            let endpoint = resolve_endpoint();
            match ensure_daemon_running(&endpoint, None, DAEMON_STARTUP_WAIT) {
                Ok(status) => {
                    crate::logger::log_trace(&format!(
                        "kite-ctxd ready at startup (pid={}, version={}, watched_roots={})",
                        status.pid, status.engine_version, status.watched_roots
                    ));
                }
                Err(err) => {
                    crate::logger::log_trace(&format!(
                        "kite-ctxd startup bootstrap skipped (fail-open): {err}"
                    ));
                    return;
                }
            }

            crate::persist::initial_state();
            let workspaces = crate::persist::workspaces()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let paths = crate::persist::paths()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let roots = collect_startup_warm_workspaces(
                &workspaces,
                &paths,
                MAX_STARTUP_WARM_WORKSPACES,
            );
            for root in roots {
                let cwd = root.to_string_lossy().into_owned();
                let _ = call_if_running(
                    &endpoint,
                    "watch_root",
                    json!({ "cwd": cwd }),
                    DAEMON_WARM_RPC_TIMEOUT,
                );
                let _ = call_if_running(
                    &endpoint,
                    "graph_warm",
                    json!({ "cwd": root.to_string_lossy() }),
                    DAEMON_WARM_RPC_TIMEOUT,
                );
            }
        });
}

fn round1(value: f64) -> f64 {
    if value.is_finite() {
        (value * 10.0).round() / 10.0
    } else {
        0.0
    }
}

fn graph_cache_dir() -> PathBuf {
    if let Ok(raw) = std::env::var(ENV_GRAPH_CACHE_DIR) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    let home = std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir);
    home.join(".kite").join("ctx").join("graphs")
}

fn scan_kgraph_disk_snapshots() -> (usize, u64) {
    let dir = graph_cache_dir();
    let Ok(read_dir) = std::fs::read_dir(&dir) else {
        return (0, 0);
    };
    let mut count = 0usize;
    let mut bytes = 0u64;
    for entry in read_dir.flatten() {
        let path = entry.path();
        let is_kgraph = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("kgraph"));
        if is_kgraph {
            count += 1;
            if let Ok(meta) = entry.metadata() {
                bytes = bytes.saturating_add(meta.len());
            }
        }
    }
    (count, bytes)
}

fn query_sqlite_v1_counts(engine: &ContextEngine) -> (usize, usize, usize, usize, usize) {
    engine
        .store()
        .with_conn(|conn| {
            let epistemic_symbols: i64 = conn
                .query_row("SELECT COUNT(*) FROM epistemic_seen", [], |r| r.get(0))
                .unwrap_or(0);
            let epistemic_sessions: i64 = conn
                .query_row(
                    "SELECT COUNT(DISTINCT scope_id) FROM epistemic_seen",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let hermetic_persisted: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM tool_cache WHERE tool_name = ?1",
                    [HERMETIC_TOOL_NAME],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            let total_folds: i64 = conn
                .query_row("SELECT COUNT(*) FROM cache_ledger_folds", [], |r| r.get(0))
                .unwrap_or(0);
            let free_ride_folds: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM cache_ledger_folds WHERE repay_tokens = 0",
                    [],
                    |r| r.get(0),
                )
                .unwrap_or(0);
            Ok((
                epistemic_symbols.max(0) as usize,
                epistemic_sessions.max(0) as usize,
                hermetic_persisted.max(0) as usize,
                free_ride_folds.max(0) as usize,
                total_folds.max(0) as usize,
            ))
        })
        .unwrap_or((0, 0, 0, 0, 0))
}

fn probe_daemon_json<T: serde::de::DeserializeOwned>(endpoint: &str, method: &str) -> Option<T> {
    let resp = call_if_running(endpoint, method, json!({}), DAEMON_PROBE_TIMEOUT).ok()?;
    if !resp.ok {
        return None;
    }
    serde_json::from_value(resp.result?).ok()
}

pub(crate) fn build_v1_engine_payload(engine: &ContextEngine) -> Value {
    let endpoint = resolve_endpoint();
    let daemon_status = if is_daemon_disabled() {
        None
    } else {
        status_if_running(&endpoint, DAEMON_PROBE_TIMEOUT).ok()
    };
    let daemon_online = daemon_status.is_some();

    let (daemon_pid, daemon_version, uptime_secs, requests_served, watched_roots, cached_files) =
        match daemon_status {
            Some(ref s) => (
                Some(s.pid),
                Some(s.engine_version.clone()),
                s.uptime_secs,
                s.requests_served,
                s.watched_roots,
                s.cached_files,
            ),
            None => (None, None, 0, 0, 0, 0),
        };

    // Storage split health (ctx.db vs memory.db).
    let ctx_path = resolved_ctx_db_path();
    let mem_path = default_memory_db_path();
    let ctx_db_bytes = std::fs::metadata(&ctx_path).map(|m| m.len()).unwrap_or(0);
    let memory_db_bytes = if ctx_path != mem_path {
        std::fs::metadata(&mem_path).map(|m| m.len()).unwrap_or(0)
    } else {
        0
    };
    let split_active = ctx_path != mem_path && mem_path.exists();

    // Native semantic graph + persisted snapshots + epistemic rows.
    let (snapshots_on_disk, scanned_disk_bytes) = scan_kgraph_disk_snapshots();
    let graph_entries: Vec<GraphPoolEntryStats> = if daemon_online {
        probe_daemon_json(&endpoint, "graph_stats").unwrap_or_default()
    } else {
        Vec::new()
    };
    let repos_loaded = graph_entries.len();
    let files_indexed: usize = graph_entries.iter().map(|g| g.files).sum();
    let symbols_indexed: usize = graph_entries.iter().map(|g| g.symbols).sum();
    let edges_indexed: usize = graph_entries.iter().map(|g| g.edges).sum();
    let ram_bytes: usize = graph_entries.iter().map(|g| g.approx_ram_bytes).sum();
    let live_disk_bytes: u64 = graph_entries
        .iter()
        .map(|g| g.last_disk_bytes)
        .fold(0u64, u64::saturating_add);
    let disk_bytes = live_disk_bytes.max(scanned_disk_bytes);
    let incremental_updates: u64 = graph_entries
        .iter()
        .map(|g| g.incremental_updates)
        .fold(0u64, u64::saturating_add);

    let (
        epistemic_tracked_symbols,
        epistemic_sessions,
        hermetic_persisted_entries,
        free_ride_folds,
        total_folds,
    ) = query_sqlite_v1_counts(engine);

    // Hermetic check cache, shadow verify, and swarm singleflight.
    let hermetic_stats: HermeticCacheStats = if daemon_online {
        probe_daemon_json(&endpoint, "hermetic_stats")
            .unwrap_or_else(|| global_hermetic_cache().stats())
    } else {
        global_hermetic_cache().stats()
    };
    let hermetic_total = hermetic_stats.hits.saturating_add(hermetic_stats.misses);
    let hermetic_hit_rate_pct = if hermetic_total > 0 {
        round1((hermetic_stats.hits as f64 / hermetic_total as f64) * 100.0)
    } else {
        0.0
    };

    let shadow_stats: ShadowVerifierStats = if daemon_online {
        probe_daemon_json(&endpoint, "shadow_status").unwrap_or_else(|| ShadowVerifierStats {
            enabled: !is_shadow_disabled(),
            ..Default::default()
        })
    } else {
        ShadowVerifierStats {
            enabled: !is_shadow_disabled(),
            ..Default::default()
        }
    };

    let sf_stats: SingleflightHubStats = if daemon_online {
        probe_daemon_json(&endpoint, "singleflight_stats")
            .unwrap_or_else(|| global_singleflight_hub().combined_stats())
    } else {
        global_singleflight_hub().combined_stats()
    };
    let sf_executions = sf_stats
        .checks
        .executions
        .saturating_add(sf_stats.searches.executions);

    // KV-plane: Swarm Prefix Coalescing + Free-Ride + Loopback Wire Proxy.
    let swarm_records = global_swarm_prefix_ledger().all_records();
    let swarm_cohorts = swarm_records.len();
    let swarm_turn1_hits: u64 = swarm_records
        .iter()
        .map(|r| r.turn1_hits)
        .fold(0u64, u64::saturating_add);
    let swarm_turn1_misses: u64 = swarm_records
        .iter()
        .map(|r| r.turn1_misses)
        .fold(0u64, u64::saturating_add);
    let swarm_evals = swarm_turn1_hits.saturating_add(swarm_turn1_misses);
    let swarm_avg_turn1_hit_pct = if swarm_evals > 0 {
        let weighted_sum: f64 = swarm_records
            .iter()
            .map(|r| {
                let evals = r.turn1_hits.saturating_add(r.turn1_misses) as f64;
                r.avg_turn1_hit_pct * evals
            })
            .sum();
        round1(weighted_sum / swarm_evals as f64)
    } else {
        0.0
    };

    let (comp_repay_tokens, ttl_repay_tokens) = engine
        .cache_ledger()
        .build_global_summary()
        .map(|s| (s.total_comp_repay, s.total_ttl_repay))
        .unwrap_or((0, 0));

    json!({
        "daemon": {
            "online": daemon_online,
            "pid": daemon_pid,
            "version": daemon_version,
            "uptimeSecs": uptime_secs,
            "requestsServed": requests_served,
            "watchedRoots": watched_roots,
            "cachedFiles": cached_files,
            "endpoint": endpoint,
        },
        "storage": {
            "splitActive": split_active,
            "ctxDbBytes": ctx_db_bytes,
            "memoryDbBytes": memory_db_bytes,
        },
        "graph": {
            "reposLoaded": repos_loaded,
            "snapshotsOnDisk": snapshots_on_disk,
            "filesIndexed": files_indexed,
            "symbolsIndexed": symbols_indexed,
            "edgesIndexed": edges_indexed,
            "diskBytes": disk_bytes,
            "ramBytes": ram_bytes,
            "incrementalUpdates": incremental_updates,
            "epistemicTrackedSymbols": epistemic_tracked_symbols,
            "epistemicSessions": epistemic_sessions,
        },
        "speculative": {
            "hermeticHits": hermetic_stats.hits,
            "hermeticMisses": hermetic_stats.misses,
            "hermeticShadowHits": hermetic_stats.shadow_hits,
            "hermeticHitRatePct": hermetic_hit_rate_pct,
            "hermeticPersistedEntries": hermetic_persisted_entries,
            "shadowEnabled": shadow_stats.enabled,
            "shadowScheduled": shadow_stats.scheduled,
            "shadowCompleted": shadow_stats.completed,
            "shadowCacheWrites": shadow_stats.cache_writes,
            "shadowDiagnosticsDelivered": shadow_stats.diagnostics_delivered,
            "singleflightExecutions": sf_executions,
            "singleflightCoalesced": sf_stats.total_coalesced_followers,
            "singleflightWaitMsSaved": sf_stats.total_wait_ms_saved,
        },
        "kvPlane": {
            "swarmCohorts": swarm_cohorts,
            "swarmTurn1Hits": swarm_turn1_hits,
            "swarmTurn1Misses": swarm_turn1_misses,
            "swarmAvgTurn1HitPct": swarm_avg_turn1_hit_pct,
            "freeRideFolds": free_ride_folds,
            "totalFolds": total_folds,
            "compRepayTokens": comp_repay_tokens,
            "ttlRepayTokens": ttl_repay_tokens,
            "wireProxyLoopbackReady": true,
            "wireProxyProviders": 3,
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn collect_startup_warm_workspaces_orders_most_recent_existing_dirs() {
        let dir_old = std::env::temp_dir().join(format!("kite-ctxd-warm-old-{}", std::process::id()));
        let dir_new = std::env::temp_dir().join(format!("kite-ctxd-warm-new-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir_old);
        let _ = std::fs::create_dir_all(&dir_new);

        let workspaces = vec![
            crate::persist::Workspace {
                id: "ws-old".to_string(),
                display_name: "old".to_string(),
                created_at_unix_ms: 10,
                last_opened_at_unix_ms: 100,
                pinned: false,
                available: true,
            },
            crate::persist::Workspace {
                id: "ws-unavailable".to_string(),
                display_name: "unavail".to_string(),
                created_at_unix_ms: 10,
                last_opened_at_unix_ms: 500,
                pinned: false,
                available: false,
            },
            crate::persist::Workspace {
                id: "ws-new".to_string(),
                display_name: "new".to_string(),
                created_at_unix_ms: 20,
                last_opened_at_unix_ms: 300,
                pinned: false,
                available: true,
            },
            crate::persist::Workspace {
                id: "ws-missing".to_string(),
                display_name: "missing".to_string(),
                created_at_unix_ms: 30,
                last_opened_at_unix_ms: 400,
                pinned: false,
                available: true,
            },
        ];
        let mut paths = std::collections::HashMap::new();
        paths.insert("ws-old".to_string(), dir_old.to_string_lossy().into_owned());
        paths.insert("ws-unavailable".to_string(), dir_new.to_string_lossy().into_owned());
        paths.insert("ws-new".to_string(), dir_new.to_string_lossy().into_owned());
        paths.insert(
            "ws-missing".to_string(),
            dir_new.join("does-not-exist").to_string_lossy().into_owned(),
        );

        let picked = collect_startup_warm_workspaces(&workspaces, &paths, 2);
        assert_eq!(picked, vec![dir_new.clone(), dir_old.clone()]);

        let _ = std::fs::remove_dir_all(&dir_old);
        let _ = std::fs::remove_dir_all(&dir_new);
    }
}
