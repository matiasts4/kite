use super::super::cwd::env_opt_str;
use super::super::handlers::ctx::open_mcp_ctx_engine;
use super::super::schemas::tool_definitions;
use super::context::*;
use serde_json::{json, Value};

pub fn strip_schema_compat_keywords(val: &mut Value) {
    match val {
        Value::Object(map) => {
            map.remove("minimum");
            map.remove("maximum");
            map.remove("minItems");
            map.remove("maxItems");
            for child in map.values_mut() {
                strip_schema_compat_keywords(child);
            }
        }
        Value::Array(arr) => {
            for item in arr.iter_mut() {
                strip_schema_compat_keywords(item);
            }
        }
        _ => {}
    }
}

pub(crate) fn resolve_mcp_prune_repo_key(ctx: &McpCallContext) -> String {
    if let Some(ws) = ctx
        .workspace_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return kite_ctx::economy_config::derive_canonical_repo_key(std::path::Path::new(ws));
    }
    if let Some(ws) = env_opt_str("KITE_WORKSPACE_PATH") {
        return kite_ctx::economy_config::derive_canonical_repo_key(std::path::Path::new(&ws));
    }
    if let Ok(cwd) = std::env::current_dir() {
        return kite_ctx::economy_config::derive_canonical_repo_key(&cwd);
    }
    "default".to_string()
}

pub(crate) fn resolve_mcp_prune_role(ctx: &McpCallContext) -> String {
    if let Some(role) = ctx
        .role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return role.to_string();
    }
    if let Some(role) = env_opt_str("KITE_SUBAGENT_ROLE").or_else(|| env_opt_str("KITE_ROLE")) {
        return role;
    }
    if ctx.allow_learning_mutations {
        return "learning-curator".to_string();
    }
    "default".to_string()
}

pub fn tool_definitions_for_with_options(
    perms: &ToolPermissions,
    allow_tools: Option<&[String]>,
    schema_compat_minimal: bool,
) -> Vec<Value> {
    tool_definitions_for_with_options_and_context(
        perms,
        allow_tools,
        schema_compat_minimal,
        &McpCallContext::default(),
    )
}

pub(crate) fn tool_definitions_for_with_options_and_context(
    perms: &ToolPermissions,
    allow_tools: Option<&[String]>,
    schema_compat_minimal: bool,
    ctx: &McpCallContext,
) -> Vec<Value> {
    let ctx_engine = open_mcp_ctx_engine();
    let repo_key = resolve_mcp_prune_repo_key(ctx);
    let role = resolve_mcp_prune_role(ctx);
    let env_pinned = env_mcp_tool_subset();
    let mut role_pinned: std::collections::HashSet<&str> = std::collections::HashSet::new();
    for &t in READ_ONLY_ROLE_TOOLS {
        role_pinned.insert(t);
    }
    for &t in LEARNING_CURATOR_ROLE_TOOLS {
        role_pinned.insert(t);
    }
    role_pinned.insert("kite_swarm");
    role_pinned.insert("deferred_wait");
    if let Some(ref env_tools) = env_pinned {
        for t in env_tools {
            role_pinned.insert(t.as_str());
        }
    }

    tool_definitions()
        .into_iter()
        .filter(|tool| {
            let Some(name) = tool.get("name").and_then(Value::as_str) else {
                return false;
            };
            if perms.is_tool_allowed(name).is_err() {
                return false;
            }
            if let Some(subset) = allow_tools {
                if !subset.is_empty()
                    && !subset
                        .iter()
                        .any(|allowed| allowed.eq_ignore_ascii_case(name))
                {
                    return false;
                }
            }
            if let Some(ref engine) = ctx_engine {
                if kite_ctx::tool_prune::McpToolFilter::should_hide_in_tools_list(
                    engine.store(),
                    &repo_key,
                    "kite-dispatch",
                    &role,
                    name,
                    &role_pinned,
                ) {
                    return false;
                }
            }
            true
        })
        .map(|mut tool| {
            if schema_compat_minimal {
                if let Some(schema) = tool.get_mut("inputSchema") {
                    strip_schema_compat_keywords(schema);
                }
            }
            if let Some(name) = tool.get("name").and_then(Value::as_str) {
                if EAGER_LOAD_CORE_TOOLS.contains(&name) {
                    if let Some(obj) = tool.as_object_mut() {
                        obj.insert(
                            "_meta".to_string(),
                            json!({ "anthropic/alwaysLoad": true }),
                        );
                    }
                }
            }
            tool
        })
        .collect()
}

pub(crate) const EAGER_LOAD_CORE_TOOLS: &[&str] = &[
    "kite_batch_search",
    "kite_outline",
    "kite_read_slices",
    "kite_run_checks",
    "kite_web_fetch",
    "kite_bg_task",
    "kite_ctx",
];

/// Focused read-only MCP tool subset for research, review, and verification workers.
pub const READ_ONLY_ROLE_TOOLS: &[&str] = &[
    "kite_ctx",
    "kite_diff",
    "kite_memory",
    "kite_batch_search",
    "kite_outline",
    "kite_read_slices",
    "kite_run_checks",
    "kite_web_fetch",
    "kite_skill",
];

/// Focused MCP tool subset for async background learning review workers (`learning-curator`),
/// strictly whitelisted to skill refinement and memory updates with zero code/shell/subagent power.
pub const LEARNING_CURATOR_ROLE_TOOLS: &[&str] = &["kite_skill", "kite_memory"];

pub(crate) fn is_learning_curator_role(role: &str) -> bool {
    matches!(
        role.trim().to_ascii_lowercase().as_str(),
        "learning-curator" | "learning_curator"
    )
}

/// Returns a focused MCP tool subset for specialist roles (`tracker`, `researcher`,
/// `architect`, `analyst`, `sentinel`, `security`, `perf`, `watcher`, `monitor`,
/// `narrator`, `reviewer`, `verifier`, `readonly`, or `learning-curator`).
/// Returns `None` (full allowed set per [`ToolPermissions`]) for coordinator/writer/general roles.
pub fn tool_subset_for_role(role: &str) -> Option<&'static [&'static str]> {
    let normalized = role.trim().to_ascii_lowercase();
    if is_learning_curator_role(&normalized) {
        return Some(LEARNING_CURATOR_ROLE_TOOLS);
    }
    match normalized.as_str() {
        "tracker"
        | "explorer"
        | "explore"
        | "mapper"
        | "research"
        | "researcher"
        | "architect"
        | "designer"
        | "planner"
        | "analyst"
        | "forensics"
        | "triage"
        | "sentinel"
        | "verifier"
        | "audit"
        | "auditor"
        | "qa"
        | "security"
        | "sec"
        | "appsec"
        | "perf"
        | "performance"
        | "optimizer"
        | "watcher"
        | "monitor"
        | "narrator"
        | "observer"
        | "review"
        | "reviewer"
        | "code reviewer"
        | "code-reviewer"
        | "spec verifier"
        | "spec-verifier"
        | "pr reviewer"
        | "pr-reviewer"
        | "readonly"
        | "read-only"
        | "read_only" => Some(READ_ONLY_ROLE_TOOLS),
        _ => None,
    }
}

pub(crate) fn env_mcp_tool_subset() -> Option<Vec<String>> {
    std::env::var("KITE_MCP_TOOLS")
        .ok()
        .map(|raw| {
            raw.split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
}

pub(crate) fn env_role_tool_subset() -> Option<Vec<String>> {
    let role = env_opt_str("KITE_SUBAGENT_ROLE").or_else(|| env_opt_str("KITE_ROLE"))?;
    tool_subset_for_role(&role).map(|tools| tools.iter().map(|s| (*s).to_string()).collect())
}

pub(crate) fn subset_is_exact_readonly_role_tools(tools: &[String]) -> bool {
    tools.len() == READ_ONLY_ROLE_TOOLS.len()
        && READ_ONLY_ROLE_TOOLS
            .iter()
            .all(|required| tools.iter().any(|t| t.eq_ignore_ascii_case(required)))
}

pub(crate) fn subset_is_readonly_role_tools(tools: &[String]) -> bool {
    !tools.is_empty()
        && tools.iter().all(|name| {
            READ_ONLY_ROLE_TOOLS
                .iter()
                .any(|allowed| allowed.eq_ignore_ascii_case(name))
                || name.eq_ignore_ascii_case("kite_swarm")
        })
}

pub(crate) fn is_readonly_swarm_allowed_action(action: &str) -> bool {
    matches!(
        action,
        "post" | "read" | "status" | "view" | "wait" | "radar" | "inspect_peer" | "check_overlap"
    )
}

pub(crate) fn is_readonly_memory_allowed_action(action: &str) -> bool {
    matches!(
        action,
        "read"
            | "search"
            | "search_project"
            | "get_observation"
            | "project_context"
            | "review_queue"
            | "list_topics"
            | "list_learned"
            | "current_project"
            | "timeline"
            | "list_projects"
            | "list_conflicts"
            | "pending_judgments"
            | "search_prompts"
            | "suggest_topic_key"
            | "doctor"
    )
}

pub(crate) fn is_project_memory_action(action: &str) -> bool {
    matches!(
        action,
        "save_observation"
            | "update_observation"
            | "delete_observation"
            | "search_project"
            | "get_observation"
            | "project_context"
            | "current_project"
            | "timeline"
            | "list_projects"
            | "list_conflicts"
            | "pending_judgments"
            | "search_prompts"
            | "suggest_topic_key"
            | "doctor"
            | "relate"
            | "judge"
            | "judge_many"
            | "compare"
            | "pin"
            | "review_queue"
            | "mark_reviewed"
            | "consolidate"
            | "merge_projects"
            | "capture_passive"
            | "save_prompt"
            | "session_start"
            | "session_summary"
            | "session_end"
            | "session_finalize"
            | "git_sync_export"
            | "git_sync_import"
    )
}

pub(crate) fn is_mutating_project_memory_action(action: &str, target: &str) -> bool {
    !is_readonly_memory_allowed_action(action)
        && (is_project_memory_action(action) || target.eq_ignore_ascii_case("project"))
}

pub(crate) fn is_readonly_skill_allowed_action(action: &str) -> bool {
    matches!(action, "list" | "view" | "history")
}

pub(crate) struct EffectiveToolSubset {
    pub(crate) subset: Option<Vec<String>>,
    pub(crate) is_readonly_role: bool,
    pub(crate) is_readonly_swarm_worker: bool,
}

pub(crate) fn effective_tool_subset_with_kind(ctx: &McpCallContext) -> EffectiveToolSubset {
    let is_swarm_member = ctx.resolved_swarm_member().is_some();
    let env_role = env_opt_str("KITE_SUBAGENT_ROLE")
        .or_else(|| env_opt_str("KITE_ROLE"))
        .unwrap_or_default();
    let is_learning_curator = ctx.allow_learning_mutations || is_learning_curator_role(&env_role);
    let role_subset = env_role_tool_subset().map(|mut tools| {
        if is_swarm_member && !tools.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm")) {
            tools.push("kite_swarm".to_string());
        }
        tools
    });
    let ctx_tools = ctx.tool_subset.as_ref().filter(|v| !v.is_empty()).cloned();
    let env_tools = if ctx_tools.is_none() {
        env_mcp_tool_subset()
    } else {
        None
    };

    let mut is_readonly_role = false;
    let subset = match (ctx_tools, env_tools, role_subset) {
        (Some(mut explicit), _, Some(role_tools)) => {
            if is_swarm_member
                && subset_is_exact_readonly_role_tools(&explicit)
                && !explicit.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm"))
            {
                explicit.push("kite_swarm".to_string());
            }
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            let intersected: Vec<String> = explicit
                .into_iter()
                .filter(|name| role_tools.iter().any(|r| r.eq_ignore_ascii_case(name)))
                .collect();
            Some(if intersected.is_empty() {
                vec!["__kite_no_tools_allowed__".to_string()]
            } else {
                intersected
            })
        }
        (Some(mut explicit), _, None) => {
            if subset_is_exact_readonly_role_tools(&explicit)
                && is_swarm_member
                && !explicit.iter().any(|t| t.eq_ignore_ascii_case("kite_swarm"))
            {
                explicit.push("kite_swarm".to_string());
            }
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            Some(explicit)
        }
        (None, Some(explicit), Some(role_tools)) => {
            is_readonly_role = !is_learning_curator;
            let intersected: Vec<String> = explicit
                .into_iter()
                .filter(|name| role_tools.iter().any(|r| r.eq_ignore_ascii_case(name)))
                .collect();
            Some(if intersected.is_empty() {
                vec!["__kite_no_tools_allowed__".to_string()]
            } else {
                intersected
            })
        }
        (None, Some(explicit), None) => {
            is_readonly_role = !is_learning_curator && subset_is_readonly_role_tools(&explicit);
            Some(explicit)
        }
        (None, None, Some(role_tools)) => {
            is_readonly_role = !is_learning_curator;
            Some(role_tools)
        }
        (None, None, None) => None,
    };
    EffectiveToolSubset {
        subset,
        is_readonly_role,
        is_readonly_swarm_worker: is_readonly_role && is_swarm_member,
    }
}

pub(crate) fn effective_tool_subset(ctx: &McpCallContext) -> Option<Vec<String>> {
    effective_tool_subset_with_kind(ctx).subset
}

pub fn tool_definitions_for(perms: &ToolPermissions) -> Vec<Value> {
    tool_definitions_for_context(perms, &McpCallContext::default())
}

pub fn tool_definitions_for_context(perms: &ToolPermissions, ctx: &McpCallContext) -> Vec<Value> {
    let subset = effective_tool_subset(ctx);
    let minimal = std::env::var("KITE_MCP_SCHEMA_COMPAT")
        .ok()
        .is_some_and(|v| v.trim().eq_ignore_ascii_case("minimal"));
    tool_definitions_for_with_options_and_context(perms, subset.as_deref(), minimal, ctx)
}

