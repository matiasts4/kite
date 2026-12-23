//! Native semantic graph query integration for `batch_search`.
//!
//! Replaces the legacy external `codegraph` CLI subprocess with:
//! 1. Non-blocking warm `kite-ctxd` RPC probe (`auto_start = false`),
//! 2. Transparent in-process fallback via [`crate::capsule::execute_graph_explore`]
//!    and [`crate::graph_pool::global_graph_pool`].

use std::path::Path;

use serde_json::json;

use crate::capsule::{execute_graph_explore, GraphExploreRequest};
use crate::graph_pool::global_graph_pool;
use crate::tools::batch_search::SearchQueryItem;
use crate::ContextEngine;

/// Execute a native semantic graph query (`codegraph`, `graph`, or `explore`).
///
/// Returns `(formatted_text, timed_out)`. Never spawns an external `codegraph` CLI
/// subprocess and never requires a `.codegraph/` directory on disk.
pub fn execute_native_graph_query(
    target: &Path,
    item: &SearchQueryItem,
    engine: Option<&ContextEngine>,
) -> (String, bool) {
    let pattern = item.pattern.trim();
    if pattern.is_empty() {
        return ("Empty graph query pattern.".to_string(), false);
    }

    let target_dir = if target.is_file() {
        target.parent().unwrap_or(target)
    } else {
        target
    };
    let cwd = target_dir.to_string_lossy().into_owned();
    let limit = item.max_results.unwrap_or(10).clamp(1, 50);

    // Fast path: probe an already-running `kite-ctxd` without spawning one.
    if !crate::daemon::is_daemon_disabled() {
        if let Some(resp) = crate::daemon::client::try_call_default(
            "graph_explore",
            json!({
                "cwd": cwd,
                "query": pattern,
                "limit": limit,
            }),
            false,
        ) {
            if resp.ok {
                if let Some(text) = resp
                    .result
                    .as_ref()
                    .and_then(|v| v.get("text"))
                    .and_then(|v| v.as_str())
                {
                    if !text.trim().is_empty() {
                        return (text.to_string(), false);
                    }
                }
            }
        } else {
            crate::daemon::kick_daemon_auto_start_background(None);
        }
    }

    // In-process fallback backed by the global LRU GraphPool.
    let req = GraphExploreRequest {
        cwd,
        query: pattern.to_string(),
        limit: Some(limit),
        budget_tokens: None,
        session_id: None,
        swarm_id: None,
        fresh: None,
    };
    match execute_graph_explore(engine, global_graph_pool(), &req) {
        Ok(resp) => {
            if resp.text.trim().is_empty() {
                ("(no graph results)".to_string(), false)
            } else {
                (resp.text, false)
            }
        }
        Err(err) => (format!("[graph query failed: {err}]"), false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph_pool::ENV_GRAPH_CACHE_DIR;
    use tempfile::TempDir;

    #[test]
    fn native_graph_query_finds_symbols_without_codegraph_dir_or_cli() {
        let cache = TempDir::new().unwrap();
        let old_cache = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        let old_no_daemon = std::env::var(crate::daemon::ENV_NO_DAEMON).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache.path());
        std::env::set_var(crate::daemon::ENV_NO_DAEMON, "1");

        let ws = TempDir::new().unwrap();
        std::fs::create_dir_all(ws.path().join("src")).unwrap();
        std::fs::write(
            ws.path().join("src/budget.rs"),
            "pub fn compute_budget(x: usize) -> usize {\n    x.saturating_add(42)\n}\n\npub fn caller_fn(v: usize) -> usize {\n    compute_budget(v)\n}\n",
        )
        .unwrap();
        assert!(!ws.path().join(".codegraph").exists());

        for qtype in ["codegraph", "graph", "explore"] {
            let item = SearchQueryItem {
                query_type: qtype.to_string(),
                pattern: "compute_budget".to_string(),
                max_results: Some(5),
                ..Default::default()
            };
            let (out, timed_out) = execute_native_graph_query(ws.path(), &item, None);
            assert!(!timed_out, "query type {qtype} timed out");
            assert!(
                out.contains("compute_budget"),
                "query type {qtype} missed symbol: {out}"
            );
            assert!(
                out.contains("budget.rs"),
                "query type {qtype} missed path: {out}"
            );
        }

        let empty_item = SearchQueryItem {
            query_type: "graph".to_string(),
            pattern: "   ".to_string(),
            ..Default::default()
        };
        let (empty_out, timed_out) = execute_native_graph_query(ws.path(), &empty_item, None);
        assert!(!timed_out);
        assert!(empty_out.contains("Empty graph query pattern"));

        match old_cache {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
        match old_no_daemon {
            Some(v) => std::env::set_var(crate::daemon::ENV_NO_DAEMON, v),
            None => std::env::remove_var(crate::daemon::ENV_NO_DAEMON),
        }
    }
}
