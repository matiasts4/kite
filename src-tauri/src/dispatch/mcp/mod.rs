//! Stdio JSON-RPC 2.0 MCP Server for `kite dispatch mcp` (`S13`).
//!
//! Exposes first-class typed orchestration tools (`kite_subagent_run`,
//! `kite_subagent_send`, `kite_subagent_wait`, `kite_subagent_read`, `kite_swarm`)
//! over both newline-delimited and `Content-Length:` framed JSON-RPC 2.0 streams.


use serde_json::{json, Value};

pub const SERVER_NAME: &str = "kite-dispatch";
pub const SERVER_VERSION: &str = env!("CARGO_PKG_VERSION");
pub const DEFAULT_PROTOCOL_VERSION: &str = "2024-11-05";
pub const DEFAULT_TIMEOUT_MS: u64 = 120_000;
pub const MAX_MCP_WAIT_TIMEOUT_MS: u64 = 150_000;
pub const MAX_MCP_READ_CHARS: usize = 8_000;

/// Resolve an MCP wait timeout in milliseconds, defaulting to [`DEFAULT_TIMEOUT_MS`]
/// and clamping to [`MAX_MCP_WAIT_TIMEOUT_MS`] so calls settle below external 3-minute RPC deadlines.
pub fn bounded_mcp_timeout_ms(args: &Value) -> u64 {
    args.get("timeout_ms")
        .or_else(|| args.get("timeoutMs"))
        .and_then(Value::as_u64)
        .unwrap_or(DEFAULT_TIMEOUT_MS)
        .min(MAX_MCP_WAIT_TIMEOUT_MS)
}

/// Truncate `text` to at most `max_chars` characters while preserving the most recent tail.
pub fn truncate_tail_chars(text: &str, max_chars: usize) -> String {
    let total_chars = text.chars().count();
    if total_chars <= max_chars {
        return text.to_string();
    }
    const PREFIX: &str = "... [truncated earlier output]\n";
    let prefix_len = PREFIX.chars().count();
    if max_chars <= prefix_len {
        return text
            .chars()
            .skip(total_chars.saturating_sub(max_chars))
            .collect();
    }
    let keep = max_chars - prefix_len;
    let start_byte = text
        .char_indices()
        .nth(total_chars - keep)
        .map(|(idx, _)| idx)
        .unwrap_or(0);
    format!("{PREFIX}{}", &text[start_byte..])
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Framing {
    Line,
    ContentLength,
}

/// Normalize a bare thread UUID/id (without `:`) to `"thread:<id>"`.
pub fn normalize_thread_target(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    if trimmed.contains(':') {
        trimmed.to_string()
    } else {
        format!("thread:{trimmed}")
    }
}

pub(crate) fn normalize_workspace_arg(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "inherit" => "inherit",
        "share" | "worktree" => "share",
        "branch" => "branch",
        _ => "inherit",
    }
}


#[allow(unused_imports)]
pub(super) use super as host;

mod cwd;
mod handlers;
mod permissions;
mod schemas;
mod stdio;

#[cfg(test)]
mod tests;

pub use permissions::{tool_subset_for_role, McpCallContext, ToolPermissions};
#[cfg(test)]
#[allow(unused_imports)]
pub use permissions::{
    strip_schema_compat_keywords, tool_definitions_for, tool_definitions_for_context,
    tool_definitions_for_with_options, LEARNING_CURATOR_ROLE_TOOLS, READ_ONLY_ROLE_TOOLS,
};
pub(crate) use permissions::{
    default_audit_db_path, effective_tool_subset_with_kind, is_readonly_memory_allowed_action,
    is_readonly_skill_allowed_action, is_readonly_swarm_allowed_action,
    record_mcp_policy_denial_with_thread_at,
};
#[cfg(test)]
#[allow(unused_imports)]
pub(crate) use permissions::{is_mutating_project_memory_action, is_project_memory_action};
#[cfg(test)]
#[allow(unused_imports)]
pub use schemas::tool_definitions;
pub use stdio::{handle_jsonrpc_message_with_context_sync, run_mcp_cli};
#[cfg(test)]
#[allow(unused_imports)]
pub use stdio::{
    default_cli_runner, handle_jsonrpc_message, handle_jsonrpc_message_with_context,
    handle_jsonrpc_message_with_permissions, read_jsonrpc_message, serve_mcp_stdio,
    write_jsonrpc_message,
};
#[cfg(test)]
pub(crate) use stdio::handle_jsonrpc_message_with_context_at;

#[cfg(test)]
#[allow(unused_imports)]
pub use handlers::subagents::build_subagent_run_argv;

#[cfg(test)]
pub(crate) use handlers::ops::{call_kite_agent_items_at, call_kite_agent_suggest_at};

// Internal re-exports used by tests.rs via `use super::*;`
#[cfg(test)]
#[allow(unused_imports)]
use cwd::{lookup_workspace_folder_in_sqlite, parse_authorized_roots_env, resolve_mcp_default_cwd_with};
#[cfg(test)]
#[allow(unused_imports)]
use handlers::campaign::{call_kite_campaign, is_workspace_authorized_for_agent};
#[cfg(test)]
#[allow(unused_imports)]
use handlers::ctx::{call_kite_ctx_v5_action, open_mcp_ctx_engine};
#[cfg(test)]
#[allow(unused_imports)]
use handlers::memory::{
    execute_kite_memory_project_action, execute_kite_memory_project_action_with_perms,
    resolve_mcp_project_key, resolve_mcp_project_key_checked,
};
#[cfg(test)]
#[allow(unused_imports)]
use permissions::parse_tool_policies_env;
#[cfg(test)]
#[allow(unused_imports)]
use stdio::{extract_client_info_name, handle_jsonrpc_message_with_permissions_and_context};

pub(crate) fn tool_result(text: impl Into<String>, is_error: bool) -> Value {
    json!({
        "content": [
            {
                "type": "text",
                "text": text.into()
            }
        ],
        "isError": is_error
    })
}

pub(crate) fn extract_text_from_cli_output(raw: &str) -> String {
    let trimmed = raw.trim();
    if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
        let receipt = val.get("receipt").unwrap_or(&val);
        if let Some(text) = receipt.get("text").and_then(Value::as_str) {
            if !text.trim().is_empty() {
                return text.to_string();
            }
        }
        if let Some(text_out) = val.get("textOut").and_then(Value::as_str) {
            if !text_out.trim().is_empty() {
                return text_out.to_string();
            }
        }
    }
    trimmed.to_string()
}


pub fn call_tool_with<'a>(
    name: &str,
    args: &Value,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions(name, args, &ToolPermissions::default(), runner)
}


pub fn call_tool_with_permissions<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let default_db = default_audit_db_path();
    call_tool_with_permissions_at(name, args, perms, default_db.as_deref(), runner)
}


pub(crate) fn call_tool_with_permissions_at<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    audit_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions_and_context_at(
        name,
        args,
        perms,
        &McpCallContext::default(),
        audit_db_path,
        None,
        runner,
    )
}

#[derive(Clone, Copy)]
pub(crate) enum McpRunner<'a> {
    Sequential(&'a dyn Fn(&[String]) -> (i32, String)),
    Parallel(&'a (dyn Fn(&[String]) -> (i32, String) + Sync)),
}

impl<'a> McpRunner<'a> {
    fn as_dyn(&self) -> &'a dyn Fn(&[String]) -> (i32, String) {
        match self {
            Self::Sequential(f) => *f,
            Self::Parallel(f) => *f,
        }
    }
}

pub(crate) fn check_http_mcp_tool_call_allowed(
    tool_name: &str,
    args: &Value,
    ctx: &McpCallContext,
) -> Result<(), String> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    let eff = effective_tool_subset_with_kind(ctx);
    if let Some(subset) = eff.subset.as_ref().filter(|v| !v.is_empty()) {
        if !subset
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(tool_name))
        {
            let reason = format!(
                "Permission denied: tool '{tool_name}' is not enabled in the active MCP tool subset."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if let Err(reason) = perms.check_call_permissions(tool_name, args) {
        if let Some(db_path) = default_audit_db_path() {
            record_mcp_policy_denial_with_thread_at(
                &db_path,
                &perms,
                ctx.resolved_thread_id().as_deref(),
                tool_name,
                &reason,
            );
        }
        return Err(reason);
    }
    if tool_name == "kite_swarm" && eff.is_readonly_swarm_worker {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_swarm_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only Swarm worker cannot execute kite_swarm action '{action}'. Allowed board actions: post, read, status, view, wait."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if tool_name == "kite_memory" && eff.is_readonly_role {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_memory_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only role cannot execute kite_memory action='{action}'."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    if tool_name == "kite_skill" && eff.is_readonly_role {
        let action = args
            .get("action")
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !is_readonly_skill_allowed_action(action) {
            let reason = format!(
                "Permission denied: read-only role cannot execute kite_skill action='{action}'."
            );
            if let Some(db_path) = default_audit_db_path() {
                record_mcp_policy_denial_with_thread_at(
                    &db_path,
                    &perms,
                    ctx.resolved_thread_id().as_deref(),
                    tool_name,
                    &reason,
                );
            }
            return Err(reason);
        }
    }
    Ok(())
}

pub(crate) fn call_tool_with_permissions_and_context_at<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Value {
    call_tool_with_permissions_and_context_impl(
        name,
        args,
        perms,
        ctx,
        audit_db_path,
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}


pub(crate) fn call_tool_with_permissions_and_context_impl<'a>(
    name: &str,
    args: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner_mode: McpRunner<'a>,
) -> Value {
    let runner = runner_mode.as_dyn();
    let eff = permissions::effective_tool_subset_with_kind(ctx);
    let readonly_swarm_worker = eff.is_readonly_swarm_worker;
    let readonly_role = eff.is_readonly_role;
    if let Some(subset) = eff.subset.as_ref().filter(|v| !v.is_empty()) {
        if !subset
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(name))
        {
            let reason = format!(
                "Permission denied: tool '{name}' is not enabled in the active MCP tool subset."
            );
            if let Some(db_path) = audit_db_path {
                permissions::record_mcp_policy_denial_with_thread_at(
                    db_path,
                    perms,
                    ctx.resolved_thread_id().as_deref(),
                    name,
                    &reason,
                );
            }
            return tool_result(reason, true);
        }
    }
    if let Err(reason) = perms.check_call_permissions(name, args) {
        if let Some(db_path) = audit_db_path {
            permissions::record_mcp_policy_denial_with_thread_at(
                db_path,
                perms,
                ctx.resolved_thread_id().as_deref(),
                name,
                &reason,
            );
        }
        return tool_result(reason, true);
    }
    if let Some(engine) = handlers::ctx::open_mcp_ctx_engine() {
        let repo_key = permissions::resolve_mcp_prune_repo_key(ctx);
        let role = permissions::resolve_mcp_prune_role(ctx);
        let _ = kite_ctx::tool_prune::McpToolFilter::on_mcp_tool_call(
            engine.store(),
            &repo_key,
            "kite-dispatch",
            &role,
            name,
            kite_ctx::now_unix_secs(),
        );
    }
    match name {
        "kite_subagent_run" => handlers::subagents::handle_subagent_run(args, runner),
        "kite_subagent_send" => handlers::subagents::handle_subagent_send(args, runner),
        "kite_subagent_wait" => handlers::subagents::handle_subagent_wait(args, runner),
        "kite_subagent_read" => handlers::subagents::handle_subagent_read(args, runner),
        "kite_subagent_stop" => handlers::subagents::handle_subagent_stop(args, runner),
        "kite_swarm" => {
            handlers::swarm::handle_swarm(args, runner_mode, runner, readonly_swarm_worker)
        }
        "kite_thread" => handlers::threads::handle_thread(args, ctx, runner),
        "kite_bg_task" => handlers::bg_task::handle_bg_task(args, runner),
        "kite_memory" => handlers::memory::handle_memory(
            args,
            perms,
            ctx,
            audit_db_path,
            runner,
            readonly_role,
        ),
        "kite_skill" => {
            handlers::ops::handle_skill(args, perms, ctx, audit_db_path, readonly_role)
        }
        "kite_routine" => handlers::tasks::handle_routine(args, perms, runner),
        "kite_teammate" => handlers::tasks::handle_teammate(args, runner),
        "kite_tasks" => handlers::tasks::handle_tasks(args, runner),
        "kite_notes" => crate::quick_notes::mcp::call_kite_notes_at(
            &crate::persist::roaming_app_dir(),
            args,
            perms.policy_for_tool("kite_notes"),
            ctx.agent_id.as_deref().or(perms.agent_id.as_deref()),
            readonly_role,
        ),
        "kite_ctx" => handlers::ctx::handle_ctx(args, perms, ctx, kite_db_path, runner),
        "kite_diff" => handlers::ops::handle_diff(args, runner),
        "kite_browser" => handlers::browser::handle_browser(args, runner),
        "kite_android" => handlers::android::handle_android(args, runner),
        "kite_show" => handlers::ops::handle_show(args, ctx, runner),
        "kite_agent_items" => handlers::ops::call_kite_agent_items_with_context_at(
            &crate::agent_mind::agents_root(),
            args,
            perms,
            ctx,
        ),
        "kite_agent_suggest" => handlers::ops::call_kite_agent_suggest_at(
            &crate::agent_mind::agents_root(),
            args,
            perms,
        ),
        "kite_campaign" => handlers::campaign::call_kite_campaign(args, perms),
        "kite_batch_search" => {
            handlers::ctx_tools::call_kite_batch_search_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_outline" => {
            handlers::ctx_tools::call_kite_outline_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_read_slices" => {
            handlers::ctx_tools::call_kite_read_slices_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_run_checks" => {
            handlers::ctx_tools::call_kite_run_checks_in_process(args, perms, ctx, kite_db_path)
        }
        "kite_web_fetch" => handlers::ctx_tools::call_kite_web_fetch_in_process(args, ctx),
        other => tool_result(format!("Unknown tool '{other}'."), true),
    }
}
