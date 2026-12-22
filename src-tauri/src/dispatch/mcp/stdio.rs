use std::io::{BufRead, BufReader, Write};

use serde_json::{json, Value};

use super::permissions::{
    default_audit_db_path, record_mcp_policy_denial_with_thread_at, strip_schema_compat_keywords,
    tool_definitions_for_context, McpCallContext, ToolPermissions,
};
use super::{
    call_tool_with_permissions_and_context_at, call_tool_with_permissions_and_context_impl,
    Framing, McpRunner, DEFAULT_PROTOCOL_VERSION, SERVER_NAME, SERVER_VERSION,
};

pub fn handle_jsonrpc_message<'a>(
    msg: &Value,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_context(msg, &McpCallContext::default(), runner)
}

/// Handle a single JSON-RPC 2.0 request or notification message resolving per-session
/// permissions, workspaces, and `kite-ctx` session identity from `ctx` + env + SQLite.
pub fn handle_jsonrpc_message_with_context<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        None,
        None,
        McpRunner::Sequential(runner),
    )
}

pub fn handle_jsonrpc_message_with_context_sync<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    runner: &'a (dyn Fn(&[String]) -> (i32, String) + Sync),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context(ctx);
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        None,
        None,
        McpRunner::Parallel(runner),
    )
}

#[cfg(test)]
pub(crate) fn handle_jsonrpc_message_with_context_at<'a>(
    msg: &Value,
    ctx: &McpCallContext,
    kite_db_path: Option<&std::path::Path>,
    agents_root: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    let perms = ToolPermissions::from_env_and_context_at(ctx, kite_db_path, agents_root);
    let audit_db = if cfg!(test) {
        None
    } else {
        kite_db_path.map(std::path::Path::to_path_buf).or_else(default_audit_db_path)
    };
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        &perms,
        ctx,
        audit_db.as_deref(),
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}

/// Handle a single JSON-RPC 2.0 request or notification message with explicit [`ToolPermissions`].
/// Returns `None` for notifications that do not carry an `"id"`.
pub fn handle_jsonrpc_message_with_permissions<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        perms,
        &McpCallContext::default(),
        default_audit_db_path().as_deref(),
        None,
        McpRunner::Sequential(runner),
    )
}

#[cfg(test)]
pub(crate) fn handle_jsonrpc_message_with_permissions_and_context<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: &'a dyn Fn(&[String]) -> (i32, String),
) -> Option<Value> {
    handle_jsonrpc_message_with_permissions_and_context_impl(
        msg,
        perms,
        ctx,
        audit_db_path,
        kite_db_path,
        McpRunner::Sequential(runner),
    )
}

pub(crate) fn handle_jsonrpc_message_with_permissions_and_context_impl<'a>(
    msg: &Value,
    perms: &ToolPermissions,
    ctx: &McpCallContext,
    audit_db_path: Option<&std::path::Path>,
    kite_db_path: Option<&std::path::Path>,
    runner: McpRunner<'a>,
) -> Option<Value> {
    let method = msg.get("method").and_then(Value::as_str).unwrap_or("");
    let id = msg.get("id").cloned();

    if method.starts_with("notifications/") || id.is_none() {
        return None;
    }
    let id_val = id.unwrap_or(Value::Null);
    let params = msg.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => {
            let protocol_version = params
                .get("protocolVersion")
                .and_then(Value::as_str)
                .unwrap_or(DEFAULT_PROTOCOL_VERSION);
            let exposes_show = tool_definitions_for_context(perms, ctx)
                .iter()
                .any(|t| t.get("name").and_then(Value::as_str) == Some("kite_show"));
            let mut result = json!({
                "protocolVersion": protocol_version,
                "capabilities": {
                    "tools": {}
                },
                "serverInfo": {
                    "name": SERVER_NAME,
                    "version": SERVER_VERSION
                }
            });
            if exposes_show {
                match crate::show_canvas::store::read_agent_ui_mode() {
                    kite_show::surface::mode::AgentUiMode::Proactive => {
                        result["instructions"] = json!(
                            "`kite_show` renders interactive surfaces natively inline inside the chat (no sidebar needed) across 12 kinds: `diagram`, `sequence`, `erd`, `state`, `timeline`, `table`, `form`, `checklist` (supports `run: true`), `kanban` (supports `starts: true`), `chart`, `review`, and `html`. Reach for `kite_show` proactively when visual structure clearly helps: 4+ interacting parts -> `diagram`, component calls -> `sequence`, schema -> `erd`, lifecycle -> `state`, dated plan -> `timeline`, 4+ executable steps -> `checklist`, 3+ options -> `table`, 2+ user decisions -> `form`, numbers -> `chart`, multi-file diff -> `review`, custom visual -> `html`. FAST PATH (`kite-ctx`): emit directly from the inline templates in `kite_show`'s tool schema (including compact `\"id[kind]: Label\"` / `\"a->b: Label\"` shorthands) without reading internal schema/UI files; ground codebase visuals with at most 1-2 `kite_batch_search` or `kite_outline` calls (never run `codegraph sync`), keep diagrams crisp (5-10 high-signal nodes with repo-relative `\"path:line\"` refs), update existing surfaces by `id` via `action: \"update\"` + `patch`, emit at most 1 new surface per reply, and never claim to have rendered a surface unless `kite_show` succeeded in the current turn."
                        );
                    }
                    kite_show::surface::mode::AgentUiMode::WhenAsked => {
                        result["instructions"] = json!(
                            "`kite_show` renders interactive surfaces inline inside the chat, but Agent UI is set to When Asked: call `kite_show` only when the user explicitly asks for a diagram, chart, schema, table, form, checklist, board, code review, or visual, or to update an open surface with `action: \"update\"` and `patch`; otherwise reply in plain text or Markdown. FAST PATH (`kite-ctx`): when called, emit directly from `kite_show`'s inline schema templates (including compact `\"id[kind]: Label\"` / `\"a->b: Label\"` shorthands) using at most 1-2 `kite_batch_search` or `kite_outline` calls (never run `codegraph sync` or read internal schema files). Never claim to have rendered a surface unless `kite_show` succeeded in the current turn."
                        );
                    }
                    kite_show::surface::mode::AgentUiMode::Off => {}
                }
            }
            Some(json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": result
            }))
        }
        "ping" => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": {}
        })),
        "tools/list" => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "result": {
                "tools": tool_definitions_for_context(perms, ctx)
            }
        })),
        "tools/call" => {
            let tool_name = params.get("name").and_then(Value::as_str).unwrap_or("");
            let arguments = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let result = call_tool_with_permissions_and_context_impl(
                tool_name,
                &arguments,
                perms,
                ctx,
                audit_db_path,
                kite_db_path,
                runner,
            );
            Some(json!({
                "jsonrpc": "2.0",
                "id": id_val,
                "result": result
            }))
        }
        _ => Some(json!({
            "jsonrpc": "2.0",
            "id": id_val,
            "error": {
                "code": -32601,
                "message": format!("Method not found: {method}")
            }
        })),
    }
}

/// Read the next JSON-RPC 2.0 message from `reader`, supporting both newline-delimited
/// JSON lines and `Content-Length:` HTTP-style header framing.
pub fn read_jsonrpc_message<R: BufRead>(reader: &mut R) -> std::io::Result<Option<(Value, Framing)>> {
    let mut line = String::new();
    let mut content_length: Option<usize> = None;
    let mut in_headers = false;

    loop {
        line.clear();
        let n = reader.read_line(&mut line)?;
        if n == 0 {
            return Ok(None);
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            if in_headers {
                break;
            }
            continue;
        }
        if !in_headers && trimmed.starts_with('{') {
            let parsed: Value = serde_json::from_str(trimmed).map_err(|e| {
                std::io::Error::new(std::io::ErrorKind::InvalidData, format!("invalid json: {e}"))
            })?;
            return Ok(Some((parsed, Framing::Line)));
        }
        in_headers = true;
        if let Some((k, v)) = trimmed.split_once(':') {
            if k.trim().eq_ignore_ascii_case("Content-Length") {
                content_length = v.trim().parse::<usize>().ok();
            }
        }
    }

    let len = content_length.ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "missing Content-Length header",
        )
    })?;
    let mut buf = vec![0u8; len];
    reader.read_exact(&mut buf)?;
    let parsed: Value = serde_json::from_slice(&buf).map_err(|e| {
        std::io::Error::new(std::io::ErrorKind::InvalidData, format!("invalid json: {e}"))
    })?;
    Ok(Some((parsed, Framing::ContentLength)))
}

/// Write a JSON-RPC 2.0 response using the same framing (`Line` or `ContentLength`)
/// as the request.
pub fn write_jsonrpc_message<W: Write>(
    writer: &mut W,
    message: &Value,
    framing: Framing,
) -> std::io::Result<()> {
    let payload = serde_json::to_string(message).map_err(std::io::Error::other)?;
    match framing {
        Framing::Line => {
            writeln!(writer, "{payload}")?;
        }
        Framing::ContentLength => {
            write!(
                writer,
                "Content-Length: {}\r\n\r\n{}",
                payload.len(),
                payload
            )?;
        }
    }
    writer.flush()
}

pub(crate) fn extract_client_info_name(msg: &Value) -> Option<String> {
    if msg.get("method").and_then(Value::as_str) != Some("initialize") {
        return None;
    }
    msg.get("params")
        .and_then(|p| p.get("clientInfo"))
        .and_then(|c| c.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn serve_mcp_stdio<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    runner: &dyn Fn(&[String]) -> (i32, String),
) -> std::io::Result<()> {
    let mut ctx = McpCallContext::default();
    while let Some((msg, framing)) = read_jsonrpc_message(reader)? {
        if let Some(client_name) = extract_client_info_name(&msg) {
            ctx.client_name = Some(client_name);
        }
        if let Some(resp) = handle_jsonrpc_message_with_context(&msg, &ctx, runner) {
            write_jsonrpc_message(writer, &resp, framing)?;
        }
    }
    Ok(())
}

pub(crate) fn serve_mcp_stdio_sync<R: BufRead, W: Write>(
    reader: &mut R,
    writer: &mut W,
    runner: &(dyn Fn(&[String]) -> (i32, String) + Sync),
) -> std::io::Result<()> {
    let mut ctx = McpCallContext::default();
    while let Some((msg, framing)) = read_jsonrpc_message(reader)? {
        if let Some(client_name) = extract_client_info_name(&msg) {
            ctx.client_name = Some(client_name);
        }
        if let Some(resp) = handle_jsonrpc_message_with_context_sync(&msg, &ctx, runner) {
            write_jsonrpc_message(writer, &resp, framing)?;
        }
    }
    Ok(())
}

/// Default CLI runner bridging MCP tool calls through `cli_wire::execute_cli_captured`.
pub fn default_cli_runner(argv: &[String]) -> (i32, String) {
    super::host::execute_cli_captured(argv, None)
}

pub fn run_mcp_cli(args: &[String]) -> i32 {
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "--tools" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_MCP_TOOLS", val);
            }
        } else if let Some(val) = arg.strip_prefix("--tools=") {
            std::env::set_var("KITE_MCP_TOOLS", val);
        } else if arg == "--schema-compat" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_MCP_SCHEMA_COMPAT", val);
            }
        } else if let Some(val) = arg.strip_prefix("--schema-compat=") {
            std::env::set_var("KITE_MCP_SCHEMA_COMPAT", val);
        } else if arg == "--role" {
            i += 1;
            if let Some(val) = args.get(i) {
                std::env::set_var("KITE_SUBAGENT_ROLE", val);
            }
        } else if let Some(val) = arg.strip_prefix("--role=") {
            std::env::set_var("KITE_SUBAGENT_ROLE", val);
        }
        i += 1;
    }
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut reader = BufReader::new(stdin.lock());
    let mut writer = stdout.lock();
    match serve_mcp_stdio_sync(&mut reader, &mut writer, &default_cli_runner) {
        Ok(()) => 0,
        Err(_) => 1,
    }
}

