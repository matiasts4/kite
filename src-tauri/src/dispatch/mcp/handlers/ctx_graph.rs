use super::super::cwd::{env_opt_str, resolve_mcp_default_cwd_with_context};
use super::super::permissions::{McpCallContext, ToolPermissions};
use super::super::tool_result;
use super::ctx::open_mcp_ctx_engine;
use serde_json::Value;
use std::time::Duration;

const GRAPH_DAEMON_RPC_TIMEOUT: Duration = Duration::from_secs(30);

fn should_probe_daemon() -> bool {
    if kite_ctx::daemon::is_daemon_disabled() {
        return false;
    }
    #[cfg(test)]
    {
        std::env::var_os(kite_ctx::daemon::ENV_DAEMON_ENDPOINT).is_some()
    }
    #[cfg(not(test))]
    {
        true
    }
}

fn try_daemon_graph_action(method: &str, params: Value) -> Option<Value> {
    if !should_probe_daemon() {
        return None;
    }
    let Some(resp) = kite_ctx::daemon::client::try_call_default_with_timeout(
        method,
        params,
        false,
        GRAPH_DAEMON_RPC_TIMEOUT,
    ) else {
        kite_ctx::daemon::kick_daemon_auto_start_background(None);
        return None;
    };
    if !resp.ok {
        return None;
    }
    let text = resp
        .result
        .as_ref()
        .and_then(|v| v.get("text"))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())?;
    Some(tool_result(text.to_string(), false))
}

fn opt_trimmed_str(args: &Value, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = args
            .get(*key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(s.to_string());
        }
    }
    None
}

fn opt_string_vec(args: &Value, key: &str) -> Option<Vec<String>> {
    let arr = args.get(key)?.as_array()?;
    let items: Vec<String> = arr
        .iter()
        .filter_map(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

fn opt_usize(args: &Value, key: &str) -> Option<usize> {
    args.get(key)
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
}

pub(crate) fn call_kite_ctx_graph_action(
    action: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
) -> Value {
    let Some(cwd) = resolve_mcp_default_cwd_with_context(args, perms, ctx, kite_db_path)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
    else {
        return tool_result(
            format!("kite_ctx {action} requires a workspace 'cwd' inside authorized agent Places."),
            true,
        );
    };

    if let Err(err) = perms.validate_path_against_places(&cwd) {
        return tool_result(err, true);
    }

    let engine = open_mcp_ctx_engine();
    let pool = kite_ctx::global_graph_pool();
    let session_id = opt_trimmed_str(args, &["session_id", "sessionId"])
        .or_else(|| ctx.resolved_session_id());
    let swarm_id = opt_trimmed_str(args, &["swarm_id", "swarmId"])
        .or_else(|| env_opt_str("KITE_SWARM_ID"));

    match action {
        "capsule" => {
            let query = opt_trimmed_str(args, &["query"]).unwrap_or_default();
            let symbols = opt_string_vec(args, "symbols");
            let files = opt_string_vec(args, "files");
            if query.is_empty() && symbols.is_none() && files.is_none() {
                return tool_result(
                    "kite_ctx capsule requires non-empty 'query', 'symbols', or 'files'.",
                    true,
                );
            }
            let req = kite_ctx::CapsuleRequest {
                cwd,
                query,
                symbols,
                files,
                budget_tokens: opt_usize(args, "budget_tokens"),
                session_id,
                parent_session_id: opt_trimmed_str(args, &["parent_session_id", "parentSessionId"]),
                swarm_id,
                include_tests: args.get("include_tests").and_then(Value::as_bool),
                include_git_diff: args.get("include_git_diff").and_then(Value::as_bool),
                fresh: args.get("fresh").and_then(Value::as_bool),
            };
            if let Ok(params) = serde_json::to_value(&req) {
                if let Some(res) = try_daemon_graph_action("graph_capsule", params) {
                    return res;
                }
            }
            match kite_ctx::compile_context_capsule(engine.as_ref(), pool, &req) {
                Ok(res) => tool_result(res.text, false),
                Err(err) => tool_result(format!("kite_ctx capsule failed: {err}"), true),
            }
        }
        "explore" => {
            let Some(query) = opt_trimmed_str(args, &["query"]) else {
                return tool_result("kite_ctx explore requires non-empty 'query'.", true);
            };
            let req = kite_ctx::GraphExploreRequest {
                cwd,
                query,
                limit: opt_usize(args, "limit"),
                budget_tokens: opt_usize(args, "budget_tokens"),
                session_id,
                swarm_id,
                fresh: args.get("fresh").and_then(Value::as_bool),
            };
            if let Ok(params) = serde_json::to_value(&req) {
                if let Some(res) = try_daemon_graph_action("graph_explore", params) {
                    return res;
                }
            }
            match kite_ctx::execute_graph_explore(engine.as_ref(), pool, &req) {
                Ok(res) => tool_result(res.text, false),
                Err(err) => tool_result(format!("kite_ctx explore failed: {err}"), true),
            }
        }
        "impact" => {
            let Some(target) = opt_trimmed_str(args, &["target"]) else {
                return tool_result("kite_ctx impact requires non-empty 'target'.", true);
            };
            let req = kite_ctx::GraphImpactRequest {
                cwd,
                target,
                max_depth: opt_usize(args, "max_depth"),
                limit: opt_usize(args, "limit"),
            };
            if let Ok(params) = serde_json::to_value(&req) {
                if let Some(res) = try_daemon_graph_action("graph_impact", params) {
                    return res;
                }
            }
            match kite_ctx::execute_graph_impact(pool, &req) {
                Ok(res) => tool_result(res.text, false),
                Err(err) => tool_result(format!("kite_ctx impact failed: {err}"), true),
            }
        }
        "affected" => {
            let req = kite_ctx::GraphAffectedRequest {
                cwd,
                files: opt_string_vec(args, "files"),
                limit: opt_usize(args, "limit"),
            };
            if let Ok(params) = serde_json::to_value(&req) {
                if let Some(res) = try_daemon_graph_action("graph_affected", params) {
                    return res;
                }
            }
            match kite_ctx::execute_graph_affected(pool, &req) {
                Ok(res) => tool_result(res.text, false),
                Err(err) => tool_result(format!("kite_ctx affected failed: {err}"), true),
            }
        }
        other => tool_result(format!("Unsupported kite_ctx graph action '{other}'."), true),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::collections::HashMap;
    use std::path::PathBuf;

    fn make_temp_workspace(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-ctx-graph-mcp-{label}-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("src")).expect("create src");
        std::fs::create_dir_all(dir.join("tests")).expect("create tests");
        std::fs::write(
            dir.join("src/lib.rs"),
            "pub fn helper(x: i32) -> i32 { x + 1 }\npub fn caller(x: i32) -> i32 { helper(x) * 2 }\n",
        )
        .expect("write lib.rs");
        std::fs::write(
            dir.join("tests/smoke.rs"),
            "#[test]\nfn calls_caller() { assert_eq!(caller(2), 6); }\n",
        )
        .expect("write smoke.rs");
        dir
    }

    fn perms_with_root(root: PathBuf) -> ToolPermissions {
        ToolPermissions {
            agent_id: Some("test-agent".to_string()),
            allow_scheduling: false,
            allow_messaging: false,
            disabled_plugins: Vec::new(),
            tool_policies: HashMap::new(),
            approved_tools: Vec::new(),
            authorized_roots: vec![root],
            fail_closed_places: false,
        }
    }

    fn is_error(val: &Value) -> bool {
        val.get("isError").and_then(Value::as_bool).unwrap_or(false)
    }

    fn result_text(val: &Value) -> String {
        val.pointer("/content/0/text")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string()
    }

    #[test]
    fn graph_actions_succeed_inside_authorized_place() {
        let ws = make_temp_workspace("ok");
        let perms = perms_with_root(ws.clone());
        let ctx = McpCallContext {
            session_id: Some("sess-graph-mcp-test".to_string()),
            workspace_path: Some(ws.to_string_lossy().to_string()),
            ..McpCallContext::default()
        };

        let capsule = call_kite_ctx_graph_action(
            "capsule",
            &json!({ "query": "helper", "budget_tokens": 512, "include_tests": true, "include_git_diff": false }),
            &perms,
            &ctx,
            None,
        );
        assert!(!is_error(&capsule), "capsule failed: {}", result_text(&capsule));
        assert!(!result_text(&capsule).is_empty());

        let explore = call_kite_ctx_graph_action(
            "explore",
            &json!({ "query": "caller", "limit": 5, "budget_tokens": 512 }),
            &perms,
            &ctx,
            None,
        );
        assert!(!is_error(&explore), "explore failed: {}", result_text(&explore));

        let impact = call_kite_ctx_graph_action(
            "impact",
            &json!({ "target": "helper", "max_depth": 2, "limit": 16 }),
            &perms,
            &ctx,
            None,
        );
        assert!(!is_error(&impact), "impact failed: {}", result_text(&impact));

        let affected = call_kite_ctx_graph_action(
            "affected",
            &json!({ "files": ["src/lib.rs"], "limit": 16 }),
            &perms,
            &ctx,
            None,
        );
        assert!(!is_error(&affected), "affected failed: {}", result_text(&affected));

        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn graph_action_rejects_cwd_outside_authorized_places() {
        let allowed = make_temp_workspace("allowed");
        let outside = make_temp_workspace("outside");
        let perms = perms_with_root(allowed.clone());
        let ctx = McpCallContext {
            workspace_path: Some(outside.to_string_lossy().to_string()),
            ..McpCallContext::default()
        };

        let res = call_kite_ctx_graph_action(
            "impact",
            &json!({ "cwd": outside.to_string_lossy(), "target": "helper" }),
            &perms,
            &ctx,
            None,
        );
        assert!(is_error(&res), "expected out-of-places rejection: {res}");

        let _ = std::fs::remove_dir_all(&allowed);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[test]
    fn graph_action_routes_through_live_daemon_when_endpoint_set() {
        let ws = make_temp_workspace("daemon-route");
        let endpoint = kite_ctx::daemon::DaemonEndpoint::test_endpoint("mcp-ctx-graph");
        let engine = kite_ctx::ContextEngine::open_in_memory().expect("in-memory engine");
        let cfg = kite_ctx::daemon::DaemonServerConfig {
            endpoint: endpoint.clone(),
            idle_timeout: None,
            max_watched_roots: 4,
        };
        let mut handle = kite_ctx::daemon::DaemonServer::new(cfg, engine)
            .with_extension(kite_ctx::daemon::default_speculative_daemon_extension())
            .start_in_background()
            .expect("start daemon");

        let prev_ep = std::env::var_os(kite_ctx::daemon::ENV_DAEMON_ENDPOINT);
        let prev_no = std::env::var_os(kite_ctx::daemon::ENV_NO_DAEMON);
        std::env::set_var(kite_ctx::daemon::ENV_DAEMON_ENDPOINT, &endpoint);
        std::env::remove_var(kite_ctx::daemon::ENV_NO_DAEMON);

        let perms = perms_with_root(ws.clone());
        let ctx = McpCallContext {
            session_id: Some("sess-daemon-route".to_string()),
            workspace_path: Some(ws.to_string_lossy().to_string()),
            ..McpCallContext::default()
        };
        let res = call_kite_ctx_graph_action(
            "capsule",
            &json!({ "query": "helper", "budget_tokens": 512, "include_git_diff": false }),
            &perms,
            &ctx,
            None,
        );
        let status = handle.status().expect("daemon status");

        match prev_ep {
            Some(v) => std::env::set_var(kite_ctx::daemon::ENV_DAEMON_ENDPOINT, v),
            None => std::env::remove_var(kite_ctx::daemon::ENV_DAEMON_ENDPOINT),
        }
        match prev_no {
            Some(v) => std::env::set_var(kite_ctx::daemon::ENV_NO_DAEMON, v),
            None => std::env::remove_var(kite_ctx::daemon::ENV_NO_DAEMON),
        }
        handle.stop();
        let _ = std::fs::remove_dir_all(&ws);

        assert!(!is_error(&res), "daemon-routed capsule failed: {}", result_text(&res));
        assert!(
            result_text(&res).contains("helper"),
            "missing helper in daemon capsule: {}",
            result_text(&res)
        );
        assert!(
            status.requests_served >= 2,
            "expected daemon to serve graph_capsule + status, got {}",
            status.requests_served
        );
    }
}
