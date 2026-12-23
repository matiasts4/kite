//! Pluggable `kite-ctxd` RPC extension exposing semantic graph, capsule, and epistemic methods.

use std::path::Path;
use std::sync::Arc;

use serde_json::{json, Value};

use crate::capsule::{
    compile_context_capsule, execute_graph_affected, execute_graph_explore, execute_graph_impact,
    CapsuleRequest, GraphAffectedRequest, GraphExploreRequest, GraphImpactRequest,
};
use crate::daemon::server::DaemonRpcExtension;
use crate::epistemic::EpistemicScope;
use crate::error::{CtxError, Result};
use crate::graph_pool::{GraphPool, DEFAULT_GRAPH_POOL_CAP};
use crate::ContextEngine;

/// `DaemonRpcExtension` backed by an LRU [`GraphPool`].
pub struct GraphDaemonExtension {
    pool: Arc<GraphPool>,
}

impl GraphDaemonExtension {
    pub fn new(pool: Arc<GraphPool>) -> Self {
        Self { pool }
    }

    pub fn pool(&self) -> &GraphPool {
        &self.pool
    }
}

/// Default [`GraphDaemonExtension`] with its own 4-repo LRU pool.
pub fn default_graph_daemon_extension() -> Arc<dyn DaemonRpcExtension> {
    Arc::new(GraphDaemonExtension::new(Arc::new(GraphPool::new(
        DEFAULT_GRAPH_POOL_CAP,
    ))))
}

impl DaemonRpcExtension for GraphDaemonExtension {
    fn handle(
        &self,
        method: &str,
        params: &Value,
        engine: &ContextEngine,
    ) -> Option<Result<Value>> {
        match method {
            "graph_capsule" => Some(
                serde_json::from_value::<CapsuleRequest>(params.clone())
                    .map_err(Into::into)
                    .and_then(|req| compile_context_capsule(Some(engine), &self.pool, &req))
                    .and_then(|resp| serde_json::to_value(resp).map_err(Into::into)),
            ),
            "graph_explore" => Some(
                serde_json::from_value::<GraphExploreRequest>(params.clone())
                    .map_err(Into::into)
                    .and_then(|req| execute_graph_explore(Some(engine), &self.pool, &req))
                    .and_then(|resp| serde_json::to_value(resp).map_err(Into::into)),
            ),
            "graph_impact" => Some(
                serde_json::from_value::<GraphImpactRequest>(params.clone())
                    .map_err(Into::into)
                    .and_then(|req| execute_graph_impact(&self.pool, &req))
                    .and_then(|resp| serde_json::to_value(resp).map_err(Into::into)),
            ),
            "graph_affected" => Some(
                serde_json::from_value::<GraphAffectedRequest>(params.clone())
                    .map_err(Into::into)
                    .and_then(|req| execute_graph_affected(&self.pool, &req))
                    .and_then(|resp| serde_json::to_value(resp).map_err(Into::into)),
            ),
            "graph_stats" => {
                let stats = self.pool.pool_stats();
                Some(serde_json::to_value(stats).map_err(Into::into))
            }
            "graph_warm" => {
                let cwd = params
                    .get("cwd")
                    .or_else(|| params.get("root"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if cwd.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "graph_warm requires 'cwd' or 'root'".to_string(),
                    )));
                }
                let res = self.pool.get_or_open(Path::new(cwd)).map(|graph| {
                    let s = graph.read().stats();
                    json!({
                        "ok": true,
                        "root": cwd,
                        "files": s.files,
                        "symbols": s.symbols,
                        "edges": s.edges,
                    })
                });
                Some(res)
            }
            "graph_notify_change" => {
                let cwd = params
                    .get("cwd")
                    .or_else(|| params.get("root"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let rel_path = params
                    .get("rel_path")
                    .or_else(|| params.get("path"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if cwd.is_empty() || rel_path.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "graph_notify_change requires 'cwd' and 'rel_path'".to_string(),
                    )));
                }
                Some(
                    self.pool
                        .notify_file_changed(Path::new(cwd), rel_path)
                        .map(|updated| json!({ "updated": updated, "rel_path": rel_path })),
                )
            }
            "epistemic_mark_seen" => {
                let session_id = params
                    .get("session_id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let repo_key = params
                    .get("repo_key")
                    .or_else(|| params.get("cwd"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let rel_path = params
                    .get("rel_path")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                let symbol_fqn = params
                    .get("symbol_fqn")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .trim();
                if session_id.is_empty() || rel_path.is_empty() || symbol_fqn.is_empty() {
                    return Some(Err(CtxError::InvalidInput(
                        "epistemic_mark_seen requires 'session_id', 'rel_path', and 'symbol_fqn'"
                            .to_string(),
                    )));
                }
                let body_blake3 = params
                    .get("body_blake3")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let sig_blake3 = params
                    .get("sig_blake3")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let body_snapshot = params
                    .get("body_snapshot")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let scope = EpistemicScope::session(session_id)
                    .with_parent(
                        params
                            .get("parent_session_id")
                            .and_then(|v| v.as_str())
                            .map(str::to_string),
                    )
                    .with_swarm(
                        params
                            .get("swarm_id")
                            .and_then(|v| v.as_str())
                            .map(str::to_string),
                    );
                let epi = engine.epistemic();
                Some(
                    epi.mark_seen(
                        &scope,
                        repo_key,
                        rel_path,
                        symbol_fqn,
                        body_blake3,
                        sig_blake3,
                        body_snapshot,
                    )
                    .map(|turn| json!({ "ok": true, "turn": turn })),
                )
            }
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use serde_json::json;

    use super::*;
    use crate::daemon::client;
    use crate::daemon::server::{DaemonServer, DaemonServerConfig};
    use crate::daemon::transport::DaemonEndpoint;
    use crate::graph_pool::ENV_GRAPH_CACHE_DIR;

    #[test]
    fn daemon_serves_graph_capsule_and_explore() {
        let cache = tempfile::tempdir().unwrap();
        let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache.path());

        let ws = tempfile::tempdir().unwrap();
        std::fs::write(
            ws.path().join("lib.rs"),
            "pub fn daemon_capsule_marker(n: u32) -> u32 {\n    n.saturating_mul(2)\n}\n",
        )
        .unwrap();

        let endpoint = DaemonEndpoint::test_endpoint("graph-ext");
        let engine = ContextEngine::open_in_memory().expect("in-memory engine");
        let cfg = DaemonServerConfig {
            endpoint: endpoint.clone(),
            idle_timeout: None,
            max_watched_roots: 4,
        };
        let mut handle = DaemonServer::new(cfg, engine)
            .with_extension(default_graph_daemon_extension())
            .start_in_background()
            .expect("start daemon with graph ext");

        let cwd = ws.path().to_string_lossy().to_string();

        let cap = client::call(
            &endpoint,
            "graph_capsule",
            json!({
                "cwd": cwd,
                "query": "daemon_capsule_marker",
                "session_id": "daemon-s1",
                "budget_tokens": 1000,
                "include_git_diff": false
            }),
            Duration::from_secs(5),
        )
        .expect("graph_capsule rpc");
        assert!(cap.ok, "graph_capsule failed: {cap:?}");
        let cap_text = cap
            .result
            .as_ref()
            .and_then(|v| v.get("text"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        assert!(cap_text.contains("daemon_capsule_marker"), "missing symbol in capsule: {cap_text}");

        // Second call hits epistemic stub over RPC
        let cap2 = client::call(
            &endpoint,
            "graph_capsule",
            json!({
                "cwd": cwd,
                "query": "daemon_capsule_marker",
                "session_id": "daemon-s1",
                "budget_tokens": 1000,
                "include_git_diff": false
            }),
            Duration::from_secs(5),
        )
        .expect("graph_capsule rpc 2");
        assert!(cap2.ok, "graph_capsule 2 failed: {cap2:?}");
        let stubbed = cap2
            .result
            .as_ref()
            .and_then(|v| v.get("stubbed_count"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        assert!(stubbed >= 1, "expected stubbed_count >= 1, got {cap2:?}");

        let exp = client::call(
            &endpoint,
            "graph_explore",
            json!({
                "cwd": cwd,
                "query": "daemon_capsule_marker",
                "limit": 4
            }),
            Duration::from_secs(5),
        )
        .expect("graph_explore rpc");
        assert!(exp.ok, "graph_explore failed: {exp:?}");
        let syms = exp
            .result
            .as_ref()
            .and_then(|v| v.get("symbols"))
            .and_then(|v| v.as_array())
            .map(Vec::len)
            .unwrap_or(0);
        assert!(syms >= 1, "expected symbols >= 1, got {exp:?}");

        let stats = client::call(&endpoint, "graph_stats", json!({}), Duration::from_secs(3))
            .expect("graph_stats rpc");
        assert!(stats.ok, "graph_stats failed: {stats:?}");

        let warm = client::call(
            &endpoint,
            "graph_warm",
            json!({ "cwd": cwd }),
            Duration::from_secs(5),
        )
        .expect("graph_warm rpc");
        assert!(warm.ok, "graph_warm failed: {warm:?}");
        let warm_files = warm
            .result
            .as_ref()
            .and_then(|v| v.get("files"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        let warm_symbols = warm
            .result
            .as_ref()
            .and_then(|v| v.get("symbols"))
            .and_then(|v| v.as_u64())
            .unwrap_or(0);
        assert!(warm_files >= 1, "expected graph_warm files >= 1, got {warm:?}");
        assert!(warm_symbols >= 1, "expected graph_warm symbols >= 1, got {warm:?}");

        handle.stop();

        match old_env {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }
}
