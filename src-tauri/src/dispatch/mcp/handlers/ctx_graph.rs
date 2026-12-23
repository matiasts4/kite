use super::super::cwd::{env_opt_str, resolve_mcp_default_cwd_with_context};
use super::super::permissions::{McpCallContext, ToolPermissions};
use super::super::tool_result;
use super::ctx::open_mcp_ctx_engine;
use serde_json::Value;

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
            &json!({ "target": "helper" }),
            &perms,
            &ctx,
            None,
        );
        assert!(is_error(&res), "expected out-of-places rejection: {res}");

        let _ = std::fs::remove_dir_all(&allowed);
        let _ = std::fs::remove_dir_all(&outside);
    }
}
