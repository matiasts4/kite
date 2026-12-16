use super::super::permissions::McpCallContext;
use super::super::{extract_text_from_cli_output, normalize_thread_target, tool_result};
use serde_json::Value;

pub(crate) fn handle_thread(
    args: &Value,
    ctx: &McpCallContext,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> Value {
    let action = args
        .get("action")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "agent".to_string(),
        "thread".to_string(),
    ];
    match action {
        "list" => {
            argv.push("list".to_string());
            if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if let Some(aid) = args.get("agent_id").or_else(|| args.get("agentId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                argv.push("--cursor".to_string());
                argv.push(cursor.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "search" => {
            let query = args.get("query").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if query.is_empty() {
                return tool_result("kite_thread action='search' requires non-empty 'query'.", true);
            }
            argv.push("search".to_string());
            argv.push("--query".to_string());
            argv.push(query.to_string());
            if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if let Some(aid) = args.get("agent_id").or_else(|| args.get("agentId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--agent-id".to_string());
                argv.push(aid.to_string());
            }
            if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                argv.push("--cursor".to_string());
                argv.push(cursor.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "read" => {
            let thread_id = args
                .get("thread_id")
                .or_else(|| args.get("threadId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if thread_id.is_empty() {
                return tool_result("kite_thread action='read' requires non-empty 'thread_id'.", true);
            }
            argv.push("read".to_string());
            argv.push("--thread-id".to_string());
            argv.push(thread_id.to_string());
            if let Some(cursor) = args.get("cursor").and_then(Value::as_u64) {
                argv.push("--cursor".to_string());
                argv.push(cursor.to_string());
            }
            if let Some(limit) = args.get("limit").and_then(Value::as_u64) {
                argv.push("--limit".to_string());
                argv.push(limit.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "launch" => {
            let prompt = args.get("prompt").and_then(Value::as_str).map(str::trim).unwrap_or("");
            if prompt.is_empty() {
                return tool_result("kite_thread action='launch' requires non-empty 'prompt'.", true);
            }
            argv.push("launch".to_string());
            argv.push("--prompt".to_string());
            argv.push(prompt.to_string());
            if let Some(title) = args.get("title").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--title".to_string());
                argv.push(title.to_string());
            }
            if let Some(ws) = args.get("workspace_id").or_else(|| args.get("workspaceId")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if let Some(host) = args.get("host").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--host".to_string());
                argv.push(host.to_string());
            }
            if let Some(provider) = args.get("provider").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--provider".to_string());
                argv.push(provider.to_string());
            }
            if let Some(model) = args.get("model").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--model".to_string());
                argv.push(model.to_string());
            }
            if let Some(mode) = args.get("mode").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--mode".to_string());
                argv.push(mode.to_string());
            }
            if let Some(effort) = args.get("effort").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--effort".to_string());
                argv.push(effort.to_string());
            }
            if args.get("worktree").and_then(Value::as_bool) == Some(true) {
                argv.push("--worktree".to_string());
            }
            if let Some(odd_path) = args.get("odd_path").or_else(|| args.get("oddPath")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                argv.push("--odd-path".to_string());
                argv.push(odd_path.to_string());
            }
            if args.get("open").and_then(Value::as_bool) == Some(true) {
                argv.push("--open".to_string());
            }
            if args.get("orchestrate").and_then(Value::as_bool) == Some(true) {
                argv.push("--orchestrate".to_string());
            }
            if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
            }
            if let Some(wake_policy) = args
                .get("wake_policy")
                .or_else(|| args.get("wakePolicy"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wake-policy".to_string());
                argv.push(wake_policy.to_string());
            }
            if let Some(batch_group) = args
                .get("batch_group")
                .or_else(|| args.get("batchGroup"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--batch-group".to_string());
                argv.push(batch_group.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "transfer" => {
            let host = args
                .get("host")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("");
            if host.is_empty() {
                return tool_result("kite_thread action='transfer' requires non-empty 'host'.", true);
            }
            let thread_id = args
                .get("thread_id")
                .or_else(|| args.get("threadId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| ctx.resolved_thread_id());
            let Some(thread_id) = thread_id else {
                return tool_result(
                    "kite_thread action='transfer' requires 'thread_id' (or an active KITE_ADDRESS thread:<id>).",
                    true,
                );
            };
            argv.push("transfer".to_string());
            argv.push("--thread-id".to_string());
            argv.push(thread_id);
            argv.push("--host".to_string());
            argv.push(host.to_string());
            if let Some(tws) = args
                .get("target_workspace_id")
                .or_else(|| args.get("targetWorkspaceId"))
                .or_else(|| args.get("workspace_id"))
                .or_else(|| args.get("workspaceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--target-workspace-id".to_string());
                argv.push(tws.to_string());
            }
            if let Some(include_dirty) = args
                .get("include_dirty")
                .or_else(|| args.get("includeDirty"))
                .and_then(Value::as_bool)
            {
                argv.push(if include_dirty { "--include-dirty" } else { "--no-dirty" }.to_string());
            }
            if let Some(worktree) = args.get("worktree").and_then(Value::as_bool) {
                argv.push(if worktree { "--worktree" } else { "--no-worktree" }.to_string());
            }
            if let Some(port_mode) = args
                .get("port_mode")
                .or_else(|| args.get("portMode"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--port-mode".to_string());
                argv.push(port_mode.to_string());
            }
            if let Some(kickoff) = args
                .get("kickoff_prompt")
                .or_else(|| args.get("kickoffPrompt"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--kickoff-prompt".to_string());
                argv.push(kickoff.to_string());
            }
            if let Some(title) = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--title".to_string());
                argv.push(title.to_string());
            }
            if let Some(watch) = args.get("watch").and_then(Value::as_bool) {
                argv.push(if watch { "--watch" } else { "--no-watch" }.to_string());
            }
            if let Some(wake_policy) = args
                .get("wake_policy")
                .or_else(|| args.get("wakePolicy"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wake-policy".to_string());
                argv.push(wake_policy.to_string());
            }
            if let Some(batch_group) = args
                .get("batch_group")
                .or_else(|| args.get("batchGroup"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--batch-group".to_string());
                argv.push(batch_group.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "pull_back" => {
            let explicit_target = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let composed_target = if explicit_target.is_some() {
                explicit_target
            } else {
                let host = args
                    .get("host")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                let tid = args
                    .get("thread_id")
                    .or_else(|| args.get("threadId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
                    .filter(|s| !s.is_empty());
                match (host, tid) {
                    (Some(h), Some(t)) => Some(format!("remote:{h}:thread:{t}")),
                    _ => None,
                }
            };
            let Some(target) = composed_target else {
                return tool_result(
                    "kite_thread action='pull_back' requires 'target' (remote:<node>:thread:<tid>) or both 'host' and 'thread_id'.",
                    true,
                );
            };
            argv.push("pull-back".to_string());
            argv.push("--target".to_string());
            argv.push(target);
            if let Some(ws) = args
                .get("target_workspace_id")
                .or_else(|| args.get("targetWorkspaceId"))
                .or_else(|| args.get("workspace_id"))
                .or_else(|| args.get("workspaceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--workspace-id".to_string());
                argv.push(ws.to_string());
            }
            if let Some(include_dirty) = args
                .get("include_dirty")
                .or_else(|| args.get("includeDirty"))
                .and_then(Value::as_bool)
            {
                argv.push(if include_dirty { "--include-dirty" } else { "--no-dirty" }.to_string());
            }
            if let Some(worktree) = args
                .get("worktree")
                .or_else(|| args.get("create_worktree"))
                .or_else(|| args.get("createWorktree"))
                .and_then(Value::as_bool)
            {
                argv.push(if worktree { "--worktree" } else { "--no-worktree" }.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "watch" => {
            let thread_id = args
                .get("thread_id")
                .or_else(|| args.get("threadId"))
                .or_else(|| args.get("target"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if thread_id.is_empty() {
                return tool_result("kite_thread action='watch' requires non-empty 'thread_id'.", true);
            }
            argv.push("watch".to_string());
            argv.push("--thread-id".to_string());
            argv.push(thread_id.to_string());
            if let Some(wake_policy) = args
                .get("wake_policy")
                .or_else(|| args.get("wakePolicy"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--wake-policy".to_string());
                argv.push(wake_policy.to_string());
            }
            if let Some(batch_group) = args
                .get("batch_group")
                .or_else(|| args.get("batchGroup"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--batch-group".to_string());
                argv.push(batch_group.to_string());
            }
            if let Some(label) = args
                .get("label")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--label".to_string());
                argv.push(label.to_string());
            }
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "unwatch" => {
            let target = args
                .get("target")
                .or_else(|| args.get("thread_id"))
                .or_else(|| args.get("threadId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if target.is_empty() {
                return tool_result("kite_thread action='unwatch' requires non-empty 'target' or 'thread_id'.", true);
            }
            argv.push("unwatch".to_string());
            argv.push("--target".to_string());
            argv.push(target.to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "workspaces" => {
            argv.push("workspaces".to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        "set_workspace" => {
            let ws = args
                .get("workspace_id")
                .or_else(|| args.get("workspaceId"))
                .or_else(|| args.get("workspace"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if ws.is_empty() {
                return tool_result(
                    "kite_thread action='set_workspace' requires non-empty 'workspace_id' (registered project ID/name, existing directory path, or 'none').",
                    true,
                );
            }
            argv.push("set-workspace".to_string());
            if let Some(tid) = args
                .get("thread_id")
                .or_else(|| args.get("threadId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                argv.push("--thread-id".to_string());
                argv.push(tid.to_string());
            }
            argv.push("--workspace-id".to_string());
            argv.push(ws.to_string());
            let (code, out) = runner(&argv);
            tool_result(extract_text_from_cli_output(&out), code != 0)
        }
        other => tool_result(
            format!("Unknown kite_thread action '{other}'. Expected: list, search, read, workspaces, set_workspace, launch, transfer, pull_back, watch, unwatch."),
            true,
        ),
    }
}
