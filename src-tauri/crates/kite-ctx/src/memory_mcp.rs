//! Standalone JSON-RPC 2.0 MCP server for Kite Unified Memory (`kite ctx memory-mcp` & `/mcp/memory`).
//!
//! Zero Desktop dependency: operates directly on [`ContextEngine`]'s shared SQLite WAL store
//! (`~/.kite/ctx/store.db`) and exposes both:
//! - [`handle_memory_mcp_request`] for single-request JSON-RPC dispatch (reused by Streamable-HTTP
//!   endpoints in `dispatch/mcp_http.rs` and `remote/server.rs`), and
//! - [`run_memory_mcp_stdio`] for stdio MCP transport supporting both newline-delimited JSON-RPC
//!   and `Content-Length:` LSP-style framing.

use std::io::{BufRead, Write};
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde_json::{json, Value};

use crate::error::CtxError;
use crate::project_memory::{
    CompareObservationsInput, ConsolidateObservationsInput, JudgeRelationInput,
    SaveObservationExtInput, SaveObservationInput, SearchObservationsFilter,
    UpdateObservationInput, USER_SELECTED_AMBIGUOUS_REASON,
};
use crate::store::now_unix_secs;
use crate::ContextEngine;

pub const MEMORY_MCP_PROTOCOL_VERSION: &str = "2024-11-05";
pub const MEMORY_MCP_SERVER_NAME: &str = "kite-memory";
const MAX_FRAMED_BODY_BYTES: usize = 16 * 1024 * 1024;

/// Structured tool-level error returned inside an MCP `tools/call` response (`isError: true`).
#[derive(Debug)]
struct ToolCallError {
    code: &'static str,
    message: String,
    extra: Option<Value>,
}

impl ToolCallError {
    fn invalid(message: impl Into<String>) -> Self {
        Self {
            code: "invalid_input",
            message: message.into(),
            extra: None,
        }
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self {
            code: "not_found",
            message: message.into(),
            extra: None,
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            code: "internal_error",
            message: message.into(),
            extra: None,
        }
    }

    fn ambiguous(
        cwd: &str,
        available_projects: &[String],
        recovery_token: Option<&str>,
    ) -> Self {
        let message = format!(
            "ambiguous_project: multiple repositories found under '{}' ({}); ask the user to choose one and retry with project_choice_reason='{}' and the returned recovery_token",
            cwd,
            available_projects.join(", "),
            USER_SELECTED_AMBIGUOUS_REASON
        );
        Self {
            code: "ambiguous_project",
            message,
            extra: Some(json!({
                "cwd": cwd,
                "available_projects": available_projects,
                "recovery_token": recovery_token,
                "required_project_choice_reason": USER_SELECTED_AMBIGUOUS_REASON,
            })),
        }
    }

    fn from_ctx(err: CtxError) -> Self {
        match err {
            CtxError::InvalidInput(msg) => {
                let code = if msg.starts_with("ambiguous_project") {
                    "ambiguous_project"
                } else {
                    "invalid_input"
                };
                Self {
                    code,
                    message: msg,
                    extra: None,
                }
            }
            CtxError::NotFound(msg) => Self::not_found(msg),
            other => Self::internal(other.to_string()),
        }
    }

    fn into_json(self) -> Value {
        let mut obj = serde_json::Map::new();
        obj.insert("error".to_string(), json!(self.code));
        obj.insert("message".to_string(), json!(self.message));
        if let Some(Value::Object(extra_map)) = self.extra {
            for (k, v) in extra_map {
                obj.insert(k, v);
            }
        }
        Value::Object(obj)
    }
}

/// Return the complete MCP tool definitions for all 24 unified `mem_*` tools.
pub fn memory_mcp_tool_definitions() -> Vec<Value> {
    vec![
        json!({
            "name": "mem_current_project",
            "description": "Resolve the canonical project key for a working directory (git_remote -> git_root -> dir_basename) with multi-repo ambiguity detection and recovery token issuance.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "cwd": { "type": "string", "description": "Absolute workspace directory path." },
                    "directory": { "type": "string", "description": "Alias for cwd." }
                }
            }
        }),
        json!({
            "name": "mem_context",
            "description": "Retrieve a bounded project memory context digest (optionally including personal scope) plus recent session summaries.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Canonical project key." },
                    "cwd": { "type": "string", "description": "Workspace directory used to resolve project when omitted." },
                    "include_personal": { "type": "boolean", "description": "Include personal-scope preferences/rules in the digest." },
                    "max_chars": { "type": "integer", "description": "Maximum digest character budget (default 4000)." },
                    "sessions_limit": { "type": "integer", "description": "Maximum recent sessions to return (default 5)." }
                }
            }
        }),
        json!({
            "name": "mem_search",
            "description": "Search memory observations via FTS5 BM25 with LIKE fallback, scope/type/status filtering, and cross-project support.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string", "description": "Search query text." },
                    "project": { "type": "string", "description": "Canonical project key." },
                    "cwd": { "type": "string", "description": "Workspace directory used to resolve project when omitted." },
                    "all_projects": { "type": "boolean", "description": "Search across all projects." },
                    "scope": { "type": "string", "enum": ["project", "personal", "global"] },
                    "type": { "type": "string", "description": "Filter by observation type (architecture, decision, bugfix, lesson, pattern, config, preference, discovery, odd_state)." },
                    "status": { "type": "string", "description": "Filter by lifecycle status (active, needs_review, superseded, parked)." },
                    "include_superseded": { "type": "boolean" },
                    "match_mode": { "type": "string", "enum": ["all", "any"] },
                    "response_format": { "type": "string", "enum": ["compact", "full"] },
                    "limit": { "type": "integer", "description": "Maximum results (default 20, max 500)." }
                }
            }
        }),
        json!({
            "name": "mem_get_observation",
            "description": "Fetch full untruncated observation content, revision history, and relation edges by ID.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "integer", "description": "Observation ID." },
                    "project": { "type": "string", "description": "Optional expected project key guard." }
                }
            }
        }),
        json!({
            "name": "mem_timeline",
            "description": "Return chronological observations immediately before and after a focus observation within its project.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "observation_id": { "type": "integer", "description": "Focus observation ID." },
                    "id": { "type": "integer", "description": "Alias for observation_id." },
                    "project": { "type": "string", "description": "Optional expected project key guard." },
                    "before": { "type": "integer", "description": "Number of preceding observations (default 5)." },
                    "after": { "type": "integer", "description": "Number of following observations (default 5)." }
                }
            }
        }),
        json!({
            "name": "mem_list_projects",
            "description": "List all known projects in the unified memory store with observation, pinned, session, and prompt counts.",
            "inputSchema": {
                "type": "object",
                "properties": {}
            }
        }),
        json!({
            "name": "mem_doctor",
            "description": "Run read-only diagnostics on SQLite integrity, schema version, FTS5 index parity, pending judgments, overdue reviews, and sync cursor lag.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "project": { "type": "string", "description": "Optional project key to scope pending judgment and review counts." },
                    "cwd": { "type": "string", "description": "Optional workspace directory." }
                }
            }
        }),
        json!({
            "name": "mem_save",
            "description": "Save or topic_key-upsert a secret-scrubbed, security-scanned memory observation. Automatically creates new projects when backed by a verified cwd, fails closed on unresolved ambiguity, and returns any pending relation judgment candidates.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "title": { "type": "string", "description": "Short searchable title." },
                    "content": { "type": "string", "description": "Structured observation body." },
                    "observation": { "type": "string", "description": "Alias for content." },
                    "type": { "type": "string", "description": "Observation type (bugfix, decision, architecture, discovery, pattern, config, preference, lesson)." },
                    "scope": { "type": "string", "enum": ["project", "personal", "global"] },
                    "topic_key": { "type": "string", "description": "Optional stable key for evolving-topic upsert." },
                    "project": { "type": "string", "description": "Canonical project key." },
                    "cwd": { "type": "string", "description": "Workspace directory for project verification/auto-creation." },
                    "session_id": { "type": "string" },
                    "pinned": { "type": "boolean" },
                    "status": { "type": "string" },
                    "source_kind": { "type": "string" },
                    "source_ref": { "type": "string" },
                    "source_agent": { "type": "string" },
                    "capture_prompt": { "description": "Optional prompt text to persist alongside the observation, or boolean flag." },
                    "project_choice_reason": { "type": "string", "description": "Required with recovery_token after ambiguous_project." },
                    "recovery_token": { "type": "string", "description": "Short-lived token returned by mem_current_project on ambiguous directories." }
                }
            }
        }),
        json!({
            "name": "mem_update",
            "description": "Update an existing observation in place while archiving the previous revision in version history.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "integer", "description": "Observation ID." },
                    "project": { "type": "string", "description": "Optional expected project key guard." },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "type": { "type": "string" },
                    "topic_key": { "type": "string" },
                    "scope": { "type": "string", "enum": ["project", "personal", "global"] },
                    "status": { "type": "string" },
                    "pinned": { "type": "boolean" }
                }
            }
        }),
        json!({
            "name": "mem_pin",
            "description": "Pin an observation so it stays prioritized in project context digests.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "integer" },
                    "project": { "type": "string", "description": "Optional expected project key guard." }
                }
            }
        }),
        json!({
            "name": "mem_unpin",
            "description": "Remove the pinned flag from an observation.",
            "inputSchema": {
                "type": "object",
                "required": ["id"],
                "properties": {
                    "id": { "type": "integer" },
                    "project": { "type": "string", "description": "Optional expected project key guard." }
                }
            }
        }),
        json!({
            "name": "mem_suggest_topic_key",
            "description": "Suggest a stable topic_key for a new or evolving observation, reusing an existing active topic_key in the project when a close title match exists.",
            "inputSchema": {
                "type": "object",
                "required": ["title"],
                "properties": {
                    "type": { "type": "string" },
                    "title": { "type": "string" },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_consolidate",
            "description": "Preview (default, zero writes) or atomically execute (confirm=true + matching fingerprint) consolidation of 2+ observations into one survivor with supersedes provenance.",
            "inputSchema": {
                "type": "object",
                "required": ["ids_to_delete", "new_title", "new_content"],
                "properties": {
                    "ids_to_delete": {
                        "type": "array",
                        "items": { "type": "integer" },
                        "description": "At least 2 distinct observation IDs to consolidate."
                    },
                    "new_title": { "type": "string" },
                    "new_content": { "type": "string" },
                    "expected_project": { "type": "string" },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "topic_key": { "type": "string" },
                    "type": { "type": "string" },
                    "scope": { "type": "string", "enum": ["project", "personal", "global"] },
                    "pinned": { "type": "boolean" },
                    "confirm": { "type": "boolean", "description": "False (default) returns preview + fingerprint; true atomically commits if fingerprint matches." },
                    "fingerprint": { "type": "string", "description": "SHA-256 fingerprint returned by the preview call." },
                    "session_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_judge",
            "description": "Record a confirmed relation verdict for a pending judgment (by rel-<hex> judgment_id or numeric ID), propagating supersedes status automatically.",
            "inputSchema": {
                "type": "object",
                "required": ["judgment_id", "relation"],
                "properties": {
                    "judgment_id": { "type": "string", "description": "Pending relation sync_id (rel-...) or numeric ID." },
                    "relation": { "type": "string", "enum": ["supersedes", "fixes", "conflicts_with", "compatible", "related", "scoped", "not_conflict"] },
                    "reason": { "type": "string" },
                    "evidence": { "type": "string" },
                    "confidence": { "type": "number" },
                    "session_id": { "type": "string" },
                    "actor": { "type": "string" },
                    "model_provenance": { "type": "string" },
                    "project": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_judge_many",
            "description": "Batch-judge multiple pending relation verdicts in order.",
            "inputSchema": {
                "type": "object",
                "required": ["verdicts"],
                "properties": {
                    "verdicts": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "required": ["judgment_id", "relation"],
                            "properties": {
                                "judgment_id": { "type": "string" },
                                "relation": { "type": "string" },
                                "reason": { "type": "string" },
                                "evidence": { "type": "string" },
                                "confidence": { "type": "number" },
                                "actor": { "type": "string" },
                                "model_provenance": { "type": "string" },
                                "project": { "type": "string" }
                            }
                        }
                    },
                    "project": { "type": "string" },
                    "session_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_compare",
            "description": "Compare two observations in the same project and persist a confirmed relation with provenance, caching not_conflict and propagating supersedes.",
            "inputSchema": {
                "type": "object",
                "required": ["memory_id_a", "memory_id_b", "relation"],
                "properties": {
                    "memory_id_a": { "type": "integer" },
                    "memory_id_b": { "type": "integer" },
                    "relation": { "type": "string", "enum": ["supersedes", "fixes", "conflicts_with", "compatible", "related", "scoped", "not_conflict"] },
                    "confidence": { "type": "number" },
                    "reasoning": { "type": "string" },
                    "model": { "type": "string" },
                    "actor": { "type": "string" },
                    "project": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_review",
            "description": "List observations due for lifecycle review (action='list') or mark a reviewed observation fresh again (action='mark_reviewed').",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "action": { "type": "string", "enum": ["list", "mark_reviewed"] },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "observation_id": { "type": "integer" },
                    "id": { "type": "integer" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "mem_capture_passive",
            "description": "Passively extract deduplicated lesson observations from '## Key Learnings:' / '## Aprendizajes Clave:' sections in text.",
            "inputSchema": {
                "type": "object",
                "required": ["content"],
                "properties": {
                    "content": { "type": "string" },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "source": { "type": "string" },
                    "session_id": { "type": "string" },
                    "project_choice_reason": { "type": "string" },
                    "recovery_token": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_save_prompt",
            "description": "Persist a deduplicated, secret-scrubbed user or agent prompt for the resolved project and session.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "content": { "type": "string" },
                    "prompt": { "type": "string", "description": "Alias for content." },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "session_id": { "type": "string" },
                    "role": { "type": "string" },
                    "project_choice_reason": { "type": "string" },
                    "recovery_token": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_search_prompts",
            "description": "Search persisted prompts using FTS5 with LIKE fallback, optionally filtered by project and session_id.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": { "type": "string" },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "session_id": { "type": "string" },
                    "limit": { "type": "integer" }
                }
            }
        }),
        json!({
            "name": "mem_session_start",
            "description": "Register an active memory session after resolving the repository directory cleanly (fails closed on ambiguous multi-repo directories).",
            "inputSchema": {
                "type": "object",
                "required": ["session_id"],
                "properties": {
                    "session_id": { "type": "string" },
                    "directory": { "type": "string" },
                    "cwd": { "type": "string" },
                    "title": { "type": "string" },
                    "agent_id": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_session_summary",
            "description": "Persist a structured session closeout or pre-compaction summary for the resolved project.",
            "inputSchema": {
                "type": "object",
                "required": ["session_id"],
                "properties": {
                    "session_id": { "type": "string" },
                    "project": { "type": "string" },
                    "cwd": { "type": "string" },
                    "title": { "type": "string" },
                    "content": { "type": "string" },
                    "summary": { "type": "string", "description": "Alias for content." },
                    "agent_id": { "type": "string" },
                    "project_choice_reason": { "type": "string" },
                    "recovery_token": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_session_end",
            "description": "Mark an existing memory session as ended with optional final summary.",
            "inputSchema": {
                "type": "object",
                "required": ["session_id"],
                "properties": {
                    "session_id": { "type": "string" },
                    "project": { "type": "string" },
                    "summary": { "type": "string" }
                }
            }
        }),
        json!({
            "name": "mem_session_finalize",
            "description": "Finalize an existing memory session with its immutable closeout summary.",
            "inputSchema": {
                "type": "object",
                "required": ["session_id"],
                "properties": {
                    "session_id": { "type": "string" },
                    "project": { "type": "string" },
                    "title": { "type": "string" },
                    "summary": { "type": "string" },
                    "content": { "type": "string" }
                }
            }
        }),
    ]
}

/// Dispatch a single JSON-RPC 2.0 MCP request against [`ContextEngine`].
///
/// Returns `None` for JSON-RPC notifications (messages with no `id` or `notifications/*` methods),
/// and `Some(response)` for requests — suitable for both stdio loops and HTTP Streamable-MCP routes.
pub fn handle_memory_mcp_request(
    engine: &ContextEngine,
    default_cwd: &Path,
    req: &Value,
) -> Option<Value> {
    let Some(obj) = req.as_object() else {
        return Some(jsonrpc_error(
            Value::Null,
            -32600,
            "Invalid Request: expected JSON object",
        ));
    };

    let id_opt = obj.get("id").filter(|v| !v.is_null()).cloned();
    let method = match obj.get("method").and_then(Value::as_str) {
        Some(m) => m,
        None => {
            return id_opt.map(|id| {
                jsonrpc_error(id, -32600, "Invalid Request: missing string 'method'")
            });
        }
    };

    if method == "notifications/initialized" || method.starts_with("notifications/") {
        return None;
    }

    let id = id_opt?;
    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));

    match method {
        "initialize" => Some(jsonrpc_ok(
            id,
            json!({
                "protocolVersion": MEMORY_MCP_PROTOCOL_VERSION,
                "capabilities": {
                    "tools": {
                        "listChanged": false
                    }
                },
                "serverInfo": {
                    "name": MEMORY_MCP_SERVER_NAME,
                    "version": env!("CARGO_PKG_VERSION")
                }
            }),
        )),
        "ping" => Some(jsonrpc_ok(id, json!({}))),
        "tools/list" => Some(jsonrpc_ok(
            id,
            json!({ "tools": memory_mcp_tool_definitions() }),
        )),
        "tools/call" => {
            let Some(tool_name) = params
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            else {
                return Some(jsonrpc_error(
                    id,
                    -32602,
                    "Invalid params: missing tool 'name'",
                ));
            };
            let args = params
                .get("arguments")
                .cloned()
                .unwrap_or_else(|| json!({}));
            if !args.is_object() {
                return Some(jsonrpc_error(
                    id,
                    -32602,
                    "Invalid params: 'arguments' must be a JSON object",
                ));
            }
            match dispatch_tool_call(engine, default_cwd, tool_name, &args) {
                Ok(Some(payload)) => Some(jsonrpc_ok(id, mcp_tool_ok(payload))),
                Ok(None) => Some(jsonrpc_error(
                    id,
                    -32602,
                    format!("Unknown tool: {tool_name}"),
                )),
                Err(tool_err) => Some(jsonrpc_ok(id, mcp_tool_error(tool_err))),
            }
        }
        other => Some(jsonrpc_error(
            id,
            -32601,
            format!("Method not found: {other}"),
        )),
    }
}

/// Run the standalone JSON-RPC 2.0 stdio loop over any `BufRead` / `Write` pair.
///
/// Supports BOTH newline-delimited JSON-RPC (standard MCP stdio) and `Content-Length:` LSP-style
/// framing cleanly, replying in the matching framing format for each incoming message.
pub fn run_memory_mcp_stdio<R: BufRead, W: Write>(
    engine: &ContextEngine,
    default_cwd: &Path,
    mut reader: R,
    mut writer: W,
) -> std::io::Result<()> {
    let mut line = String::new();
    loop {
        line.clear();
        let read_bytes = reader.read_line(&mut line)?;
        if read_bytes == 0 {
            break;
        }
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }

        let (payload, use_content_length) = if let Some(len_str) =
            strip_prefix_ignore_ascii_case(trimmed, "content-length:")
        {
            let Ok(content_len) = len_str.trim().parse::<usize>() else {
                write_jsonrpc_response(
                    &mut writer,
                    &jsonrpc_error(Value::Null, -32700, "Parse error: invalid Content-Length"),
                    true,
                )?;
                continue;
            };
            if content_len > MAX_FRAMED_BODY_BYTES {
                write_jsonrpc_response(
                    &mut writer,
                    &jsonrpc_error(Value::Null, -32600, "Invalid Request: frame exceeds size cap"),
                    true,
                )?;
                break;
            }
            // Consume remaining headers until blank separator line.
            loop {
                line.clear();
                let header_bytes = reader.read_line(&mut line)?;
                if header_bytes == 0 || line.trim().is_empty() {
                    break;
                }
            }
            let mut body = vec![0u8; content_len];
            reader.read_exact(&mut body)?;
            match String::from_utf8(body) {
                Ok(text) => (text, true),
                Err(_) => {
                    write_jsonrpc_response(
                        &mut writer,
                        &jsonrpc_error(Value::Null, -32700, "Parse error: invalid UTF-8 frame"),
                        true,
                    )?;
                    continue;
                }
            }
        } else {
            (trimmed.to_string(), false)
        };

        let parsed: Value = match serde_json::from_str(&payload) {
            Ok(v) => v,
            Err(err) => {
                write_jsonrpc_response(
                    &mut writer,
                    &jsonrpc_error(
                        Value::Null,
                        -32700,
                        format!("Parse error: {err}"),
                    ),
                    use_content_length,
                )?;
                continue;
            }
        };

        if let Some(response) = handle_memory_mcp_request(engine, default_cwd, &parsed) {
            write_jsonrpc_response(&mut writer, &response, use_content_length)?;
        }
    }
    Ok(())
}

fn strip_prefix_ignore_ascii_case<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    if s.len() < prefix.len() {
        return None;
    }
    let head = s.get(..prefix.len())?;
    if head.eq_ignore_ascii_case(prefix) {
        s.get(prefix.len()..)
    } else {
        None
    }
}

fn write_jsonrpc_response<W: Write>(
    writer: &mut W,
    response: &Value,
    use_content_length: bool,
) -> std::io::Result<()> {
    let encoded = serde_json::to_string(response).unwrap_or_else(|_| {
        r#"{"jsonrpc":"2.0","id":null,"error":{"code":-32603,"message":"serialization error"}}"#
            .to_string()
    });
    if use_content_length {
        write!(
            writer,
            "Content-Length: {}\r\n\r\n{}",
            encoded.len(),
            encoded
        )?;
    } else {
        writeln!(writer, "{encoded}")?;
    }
    writer.flush()
}

fn jsonrpc_ok(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": result
    })
}

fn jsonrpc_error(id: Value, code: i64, message: impl Into<String>) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "error": {
            "code": code,
            "message": message.into()
        }
    })
}

fn mcp_tool_ok(payload: Value) -> Value {
    let text = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "structuredContent": payload,
        "isError": false
    })
}

fn mcp_tool_error(err: ToolCallError) -> Value {
    let payload = err.into_json();
    let text = serde_json::to_string(&payload).unwrap_or_else(|_| "{}".to_string());
    json!({
        "content": [
            {
                "type": "text",
                "text": text
            }
        ],
        "structuredContent": payload,
        "isError": true
    })
}

fn opt_str<'a>(args: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for &key in keys {
        if let Some(val) = args.get(key).and_then(Value::as_str) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

fn opt_i64(args: &Value, keys: &[&str]) -> Option<i64> {
    for &key in keys {
        if let Some(v) = args.get(key) {
            if let Some(n) = v.as_i64() {
                return Some(n);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<i64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn opt_usize(args: &Value, keys: &[&str]) -> Option<usize> {
    opt_i64(args, keys).and_then(|n| usize::try_from(n).ok())
}

fn opt_bool(args: &Value, keys: &[&str]) -> Option<bool> {
    for &key in keys {
        if let Some(v) = args.get(key) {
            if let Some(b) = v.as_bool() {
                return Some(b);
            }
            if let Some(s) = v.as_str() {
                match s.trim().to_ascii_lowercase().as_str() {
                    "true" | "1" | "yes" => return Some(true),
                    "false" | "0" | "no" => return Some(false),
                    _ => {}
                }
            }
        }
    }
    None
}

fn opt_f64(args: &Value, keys: &[&str]) -> Option<f64> {
    for &key in keys {
        if let Some(v) = args.get(key) {
            if let Some(n) = v.as_f64() {
                return Some(n);
            }
            if let Some(s) = v.as_str() {
                if let Ok(n) = s.trim().parse::<f64>() {
                    return Some(n);
                }
            }
        }
    }
    None
}

fn opt_id_string(args: &Value, keys: &[&str]) -> Option<String> {
    for &key in keys {
        if let Some(v) = args.get(key) {
            if let Some(s) = v.as_str() {
                let t = s.trim();
                if !t.is_empty() {
                    return Some(t.to_string());
                }
            } else if let Some(n) = v.as_i64() {
                return Some(n.to_string());
            }
        }
    }
    None
}

fn effective_cwd(args: &Value, default_cwd: &Path) -> Option<PathBuf> {
    if let Some(raw) = opt_str(args, &["cwd", "directory"]) {
        return Some(PathBuf::from(raw));
    }
    if !default_cwd.as_os_str().is_empty() {
        return Some(default_cwd.to_path_buf());
    }
    None
}

fn resolve_read_project_key(
    engine: &ContextEngine,
    default_cwd: &Path,
    args: &Value,
) -> std::result::Result<Option<String>, ToolCallError> {
    if let Some(explicit) = opt_str(args, &["project", "expected_project"]) {
        return Ok(Some(explicit.to_string()));
    }
    let Some(cwd) = effective_cwd(args, default_cwd) else {
        return Ok(None);
    };
    let res = engine
        .project_memory()
        .resolve_project(&cwd)
        .map_err(ToolCallError::from_ctx)?;
    if res.project_source == "ambiguous" {
        return Err(ToolCallError::ambiguous(
            &res.cwd,
            &res.available_projects,
            res.recovery_token.as_deref(),
        ));
    }
    Ok(res.project)
}

fn resolve_write_project_key(
    engine: &ContextEngine,
    default_cwd: &Path,
    args: &Value,
    allow_personal_fallback: bool,
) -> std::result::Result<String, ToolCallError> {
    let explicit = opt_str(args, &["project", "expected_project"]);
    let reason = opt_str(args, &["project_choice_reason"]);
    let token = opt_str(args, &["recovery_token"]);
    let cwd = effective_cwd(args, default_cwd);

    // Pre-check ambiguity when no recovery_token is supplied so we return the exact
    // structured recovery_token and available_projects list from a single DB issuance.
    if token.is_none() {
        if let Some(ref cwd_path) = cwd {
            let res = engine
                .project_memory()
                .resolve_project(cwd_path)
                .map_err(ToolCallError::from_ctx)?;
            if res.project_source == "ambiguous" {
                return Err(ToolCallError::ambiguous(
                    &res.cwd,
                    &res.available_projects,
                    res.recovery_token.as_deref(),
                ));
            }
            if res.project.is_none() && explicit.is_none() && allow_personal_fallback {
                return Ok("personal".to_string());
            }
        } else if explicit.is_none() && allow_personal_fallback {
            return Ok("personal".to_string());
        }
    }

    engine
        .project_memory()
        .resolve_write_project(cwd.as_deref(), explicit, reason, token)
        .map_err(ToolCallError::from_ctx)
}

fn dispatch_tool_call(
    engine: &ContextEngine,
    default_cwd: &Path,
    name: &str,
    args: &Value,
) -> std::result::Result<Option<Value>, ToolCallError> {
    let pm = engine.project_memory();

    let result = match name {
        "mem_current_project" => {
            let cwd = effective_cwd(args, default_cwd).unwrap_or_default();
            let res = pm.resolve_project(&cwd).map_err(ToolCallError::from_ctx)?;
            json!({
                "project": res.project,
                "project_source": res.project_source,
                "project_path": if res.cwd.is_empty() { Value::Null } else { json!(res.cwd) },
                "cwd": res.cwd,
                "available_projects": res.available_projects,
                "recovery_token": res.recovery_token,
                "known_in_db": res.known_in_db
            })
        }
        "mem_context" => {
            let include_personal = opt_bool(args, &["include_personal"]).unwrap_or(false);
            let max_chars = opt_usize(args, &["max_chars"]).unwrap_or(4000);
            let sessions_limit = opt_usize(args, &["sessions_limit"]).unwrap_or(5);
            let project = resolve_read_project_key(engine, default_cwd, args)?.unwrap_or_default();
            if project.is_empty() && !include_personal {
                return Err(ToolCallError::invalid(
                    "project could not be resolved; pass 'project' or a valid 'cwd'",
                ));
            }
            let digest = pm
                .get_unified_context_digest(&project, include_personal, max_chars)
                .map_err(ToolCallError::from_ctx)?;
            let recent_sessions = if project.is_empty() {
                Vec::new()
            } else {
                pm.recent_sessions(&project, sessions_limit)
                    .map_err(ToolCallError::from_ctx)?
            };
            json!({
                "project": digest.project_key,
                "markdown": digest.markdown,
                "entry_count": digest.entry_count,
                "needs_review_count": digest.needs_review_count,
                "char_count": digest.char_count,
                "recent_sessions": recent_sessions
            })
        }
        "mem_search" => {
            let all_projects = opt_bool(args, &["all_projects"]).unwrap_or(false);
            let scope = opt_str(args, &["scope"]).map(str::to_string);
            let project_key = if all_projects {
                opt_str(args, &["project"]).map(str::to_string)
            } else if scope.as_deref() == Some("personal")
                && opt_str(args, &["project", "cwd", "directory"]).is_none()
            {
                None
            } else {
                resolve_read_project_key(engine, default_cwd, args)?
            };
            let filter = SearchObservationsFilter {
                project_key: project_key.clone(),
                all_projects,
                query: opt_str(args, &["query"]).map(str::to_string),
                scope,
                obs_type: opt_str(args, &["type", "obs_type"]).map(str::to_string),
                status: opt_str(args, &["status"]).map(str::to_string),
                match_mode: opt_str(args, &["match_mode"])
                    .unwrap_or("all")
                    .to_string(),
                include_superseded: opt_bool(args, &["include_superseded"]).unwrap_or(false),
                limit: opt_usize(args, &["limit"]).unwrap_or(20),
            };
            let results = pm
                .search_observations_filtered(filter)
                .map_err(ToolCallError::from_ctx)?;
            let response_format = opt_str(args, &["response_format"]).unwrap_or("compact");
            let items: Value = if response_format.eq_ignore_ascii_case("compact") {
                Value::Array(
                    results
                        .iter()
                        .map(|o| {
                            json!({
                                "id": o.id,
                                "sync_id": o.sync_id,
                                "project_key": o.project_key,
                                "type": o.obs_type,
                                "topic_key": o.topic_key,
                                "title": o.title,
                                "summary": o.summary,
                                "pinned": o.pinned,
                                "status": o.status,
                                "needs_review": o.needs_review,
                                "revision_count": o.revision_count,
                                "relation_count": o.relation_count,
                                "updated_at": o.updated_at
                            })
                        })
                        .collect(),
                )
            } else {
                serde_json::to_value(&results).map_err(|e| ToolCallError::internal(e.to_string()))?
            };
            json!({
                "project": project_key,
                "all_projects": all_projects,
                "count": results.len(),
                "response_format": response_format,
                "results": items
            })
        }
        "mem_get_observation" => {
            let id = opt_i64(args, &["id", "observation_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'id'"))?;
            let project = opt_str(args, &["project"]);
            let detail = pm
                .get_observation_for_project(id, project)
                .map_err(ToolCallError::from_ctx)?
                .ok_or_else(|| ToolCallError::not_found(format!("observation {id} not found")))?;
            serde_json::to_value(&detail).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_timeline" => {
            let obs_id = opt_i64(args, &["observation_id", "id"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'observation_id'"))?;
            let project = opt_str(args, &["project"]);
            let before = opt_usize(args, &["before"]).unwrap_or(5);
            let after = opt_usize(args, &["after"]).unwrap_or(5);
            let timeline = pm
                .get_timeline(obs_id, project, before, after)
                .map_err(ToolCallError::from_ctx)?
                .ok_or_else(|| {
                    ToolCallError::not_found(format!("observation {obs_id} not found"))
                })?;
            serde_json::to_value(&timeline).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_list_projects" => {
            let projects = pm.list_projects().map_err(ToolCallError::from_ctx)?;
            json!({
                "count": projects.len(),
                "projects": projects
            })
        }
        "mem_doctor" => {
            let project = if let Some(p) = opt_str(args, &["project"]) {
                Some(p.to_string())
            } else if let Some(cwd_raw) = opt_str(args, &["cwd", "directory"]) {
                let res = pm
                    .resolve_project(Path::new(cwd_raw))
                    .map_err(ToolCallError::from_ctx)?;
                res.project
            } else {
                None
            };
            let report = pm
                .diagnose_memory(project.as_deref())
                .map_err(ToolCallError::from_ctx)?;
            serde_json::to_value(&report).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_save" => {
            let scope = opt_str(args, &["scope"]).unwrap_or("project").to_string();
            let allow_personal = scope.eq_ignore_ascii_case("personal");
            let project_key =
                resolve_write_project_key(engine, default_cwd, args, allow_personal)?;

            let title = opt_str(args, &["title"]).unwrap_or("").to_string();
            let content = opt_str(args, &["content", "observation"])
                .unwrap_or("")
                .to_string();
            if title.is_empty() && content.is_empty() {
                return Err(ToolCallError::invalid(
                    "mem_save requires at least 'title' or 'content'",
                ));
            }
            let obs_type = opt_str(args, &["type", "obs_type"])
                .unwrap_or("discovery")
                .to_string();
            let capture_prompt = args
                .get("capture_prompt")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let outcome = pm
                .save_observation_ext(SaveObservationExtInput {
                    base: SaveObservationInput {
                        project_key: project_key.clone(),
                        scope,
                        obs_type,
                        topic_key: opt_str(args, &["topic_key"]).map(str::to_string),
                        title,
                        content,
                        source_kind: opt_str(args, &["source_kind"])
                            .unwrap_or("mcp")
                            .to_string(),
                        source_ref: opt_str(args, &["source_ref"])
                            .unwrap_or("memory_mcp")
                            .to_string(),
                        source_agent: opt_str(args, &["source_agent"]).map(str::to_string),
                        session_id: opt_str(args, &["session_id"]).map(str::to_string),
                        pinned: opt_bool(args, &["pinned"]).unwrap_or(false),
                        status: opt_str(args, &["status"]).map(str::to_string),
                    },
                    cwd: None, // Already validated & resolved above via resolve_write_project_key.
                    project_choice_reason: None,
                    recovery_token: None,
                    capture_prompt,
                })
                .map_err(ToolCallError::from_ctx)?;

            let candidates: Vec<Value> = outcome
                .pending_judgments
                .iter()
                .map(|pj| {
                    json!({
                        "judgment_id": pj.sync_id,
                        "id": pj.id,
                        "sync_id": pj.sync_id,
                        "source_id": pj.source_id,
                        "target_id": pj.target_id,
                        "relation": pj.relation,
                        "reason": pj.reason,
                        "evidence": pj.evidence,
                        "confidence": pj.confidence,
                        "judgment_status": pj.judgment_status,
                        "source_title": pj.source_title,
                        "target_title": pj.target_title,
                        "target_summary": pj.target_summary
                    })
                })
                .collect();

            json!({
                "observation": outcome.observation,
                "created": outcome.created,
                "project": project_key,
                "candidate_related_ids": outcome.candidate_related_ids,
                "judgment_required": outcome.judgment_required,
                "candidates": candidates,
                "pending_judgments": outcome.pending_judgments
            })
        }
        "mem_update" => {
            let id = opt_i64(args, &["id", "observation_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'id'"))?;
            let updated = pm
                .update_observation(UpdateObservationInput {
                    id,
                    expected_project_key: opt_str(args, &["project", "expected_project"])
                        .map(str::to_string),
                    title: opt_str(args, &["title"]).map(str::to_string),
                    content: opt_str(args, &["content", "observation"]).map(str::to_string),
                    obs_type: opt_str(args, &["type", "obs_type"]).map(str::to_string),
                    topic_key: args
                        .get("topic_key")
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    scope: opt_str(args, &["scope"]).map(str::to_string),
                    status: opt_str(args, &["status"]).map(str::to_string),
                    pinned: opt_bool(args, &["pinned"]),
                })
                .map_err(ToolCallError::from_ctx)?
                .ok_or_else(|| ToolCallError::not_found(format!("observation {id} not found")))?;
            json!({ "observation": updated })
        }
        "mem_pin" => {
            let id = opt_i64(args, &["id", "observation_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'id'"))?;
            let project = opt_str(args, &["project"]);
            let updated = pm
                .pin_observation_for_project(id, true, project)
                .map_err(ToolCallError::from_ctx)?;
            if !updated {
                return Err(ToolCallError::not_found(format!(
                    "observation {id} not found"
                )));
            }
            json!({ "id": id, "pinned": true })
        }
        "mem_unpin" => {
            let id = opt_i64(args, &["id", "observation_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'id'"))?;
            let project = opt_str(args, &["project"]);
            let updated = pm
                .pin_observation_for_project(id, false, project)
                .map_err(ToolCallError::from_ctx)?;
            if !updated {
                return Err(ToolCallError::not_found(format!(
                    "observation {id} not found"
                )));
            }
            json!({ "id": id, "pinned": false })
        }
        "mem_suggest_topic_key" => {
            let title = opt_str(args, &["title"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'title'"))?;
            let obs_type = opt_str(args, &["type", "obs_type"]).unwrap_or("discovery");
            let project = resolve_read_project_key(engine, default_cwd, args)?.unwrap_or_default();
            let topic_key = pm
                .suggest_topic_key(&project, obs_type, title)
                .map_err(ToolCallError::from_ctx)?;
            json!({
                "project": project,
                "type": obs_type,
                "topic_key": topic_key
            })
        }
        "mem_consolidate" => {
            let ids_val = args
                .get("ids_to_delete")
                .or_else(|| args.get("source_ids"))
                .and_then(Value::as_array)
                .ok_or_else(|| {
                    ToolCallError::invalid("missing required integer array 'ids_to_delete'")
                })?;
            let mut source_ids = Vec::with_capacity(ids_val.len());
            for item in ids_val {
                let id = item
                    .as_i64()
                    .or_else(|| item.as_str().and_then(|s| s.trim().parse::<i64>().ok()))
                    .ok_or_else(|| {
                        ToolCallError::invalid("all elements of 'ids_to_delete' must be integers")
                    })?;
                source_ids.push(id);
            }
            let title = opt_str(args, &["new_title", "title"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'new_title'"))?
                .to_string();
            let content = opt_str(args, &["new_content", "content"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'new_content'"))?
                .to_string();
            let project_key = match opt_str(args, &["expected_project", "project"]) {
                Some(p) => p.to_string(),
                None => resolve_read_project_key(engine, default_cwd, args)?
                    .ok_or_else(|| {
                        ToolCallError::invalid(
                            "missing 'expected_project' (and could not resolve from cwd)",
                        )
                    })?,
            };
            let outcome = pm
                .consolidate_observations(ConsolidateObservationsInput {
                    project_key,
                    source_ids,
                    title,
                    content,
                    obs_type: opt_str(args, &["type", "obs_type"]).map(str::to_string),
                    topic_key: opt_str(args, &["topic_key"]).map(str::to_string),
                    scope: opt_str(args, &["scope"]).map(str::to_string),
                    pinned: opt_bool(args, &["pinned"]).unwrap_or(false),
                    confirm: opt_bool(args, &["confirm"]).unwrap_or(false),
                    fingerprint: opt_str(args, &["fingerprint"]).map(str::to_string),
                    source_agent: opt_str(args, &["source_agent"]).map(str::to_string),
                    session_id: opt_str(args, &["session_id"]).map(str::to_string),
                })
                .map_err(ToolCallError::from_ctx)?;
            serde_json::to_value(&outcome).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_judge" => {
            let input = parse_judge_input(args, None, None)?;
            let outcome = pm
                .judge_pending_relation(input)
                .map_err(ToolCallError::from_ctx)?;
            serde_json::to_value(&outcome).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_judge_many" => {
            let verdicts = args
                .get("verdicts")
                .and_then(Value::as_array)
                .ok_or_else(|| ToolCallError::invalid("missing required array 'verdicts'"))?;
            let default_project = opt_str(args, &["project", "expected_project"]);
            let default_actor = opt_str(args, &["actor", "session_id"]);
            let mut inputs = Vec::with_capacity(verdicts.len());
            for item in verdicts {
                inputs.push(parse_judge_input(item, default_project, default_actor)?);
            }
            let results = pm.judge_many(inputs).map_err(ToolCallError::from_ctx)?;
            json!({
                "count": results.len(),
                "results": results
            })
        }
        "mem_compare" => {
            let id_a = opt_i64(args, &["memory_id_a", "id_a"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'memory_id_a'"))?;
            let id_b = opt_i64(args, &["memory_id_b", "id_b"])
                .ok_or_else(|| ToolCallError::invalid("missing required integer 'memory_id_b'"))?;
            let relation = opt_str(args, &["relation"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'relation'"))?
                .to_string();
            let confidence = opt_f64(args, &["confidence"]).unwrap_or(0.9);
            let reasoning = opt_str(args, &["reasoning", "reason"])
                .unwrap_or("")
                .to_string();
            let outcome = pm
                .compare_observations(CompareObservationsInput {
                    id_a,
                    id_b,
                    relation,
                    confidence,
                    reasoning,
                    model: opt_str(args, &["model", "model_provenance"]).map(str::to_string),
                    actor: opt_str(args, &["actor"]).map(str::to_string),
                    expected_project_key: opt_str(args, &["project", "expected_project"])
                        .map(str::to_string),
                })
                .map_err(ToolCallError::from_ctx)?;
            serde_json::to_value(&outcome).map_err(|e| ToolCallError::internal(e.to_string()))?
        }
        "mem_review" => {
            let action = opt_str(args, &["action"]).unwrap_or("list");
            match action.to_ascii_lowercase().as_str() {
                "list" => {
                    let project = resolve_read_project_key(engine, default_cwd, args)?
                        .ok_or_else(|| {
                            ToolCallError::invalid(
                                "mem_review action='list' requires 'project' or a valid 'cwd'",
                            )
                        })?;
                    let limit = opt_usize(args, &["limit"]).unwrap_or(20);
                    let queue = pm
                        .list_review_queue(&project, now_unix_secs(), limit)
                        .map_err(ToolCallError::from_ctx)?;
                    json!({
                        "action": "list",
                        "project": project,
                        "count": queue.len(),
                        "items": queue
                    })
                }
                "mark_reviewed" => {
                    let obs_id = opt_i64(args, &["observation_id", "id"]).ok_or_else(|| {
                        ToolCallError::invalid(
                            "mem_review action='mark_reviewed' requires 'observation_id'",
                        )
                    })?;
                    let project = opt_str(args, &["project"]);
                    let updated = pm
                        .mark_reviewed_for_project(obs_id, project)
                        .map_err(ToolCallError::from_ctx)?;
                    if !updated {
                        return Err(ToolCallError::not_found(format!(
                            "observation {obs_id} not found"
                        )));
                    }
                    json!({
                        "action": "mark_reviewed",
                        "observation_id": obs_id,
                        "reviewed": true
                    })
                }
                other => {
                    return Err(ToolCallError::invalid(format!(
                        "unknown mem_review action '{other}' (expected 'list' or 'mark_reviewed')"
                    )));
                }
            }
        }
        "mem_capture_passive" => {
            let content = opt_str(args, &["content"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'content'"))?;
            let project = resolve_write_project_key(engine, default_cwd, args, false)?;
            let source = opt_str(args, &["source"]).unwrap_or("memory_mcp");
            let session_id = opt_str(args, &["session_id"]);
            let report = pm
                .capture_passive(&project, content, source, session_id)
                .map_err(ToolCallError::from_ctx)?;
            json!({
                "project": project,
                "report": report
            })
        }
        "mem_save_prompt" => {
            let content = opt_str(args, &["content", "prompt"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'content'"))?;
            let project = resolve_write_project_key(engine, default_cwd, args, false)?;
            let session_id = opt_str(args, &["session_id"]);
            let role = opt_str(args, &["role"]).unwrap_or("user");
            let prompt = pm
                .save_prompt(&project, session_id, role, content)
                .map_err(ToolCallError::from_ctx)?;
            json!({ "prompt": prompt })
        }
        "mem_search_prompts" => {
            let project = resolve_read_project_key(engine, default_cwd, args)?;
            let query = opt_str(args, &["query"]);
            let session_id = opt_str(args, &["session_id"]);
            let limit = opt_usize(args, &["limit"]).unwrap_or(20);
            let prompts = pm
                .search_prompts(project.as_deref(), query, session_id, limit)
                .map_err(ToolCallError::from_ctx)?;
            json!({
                "project": project,
                "count": prompts.len(),
                "prompts": prompts
            })
        }
        "mem_session_start" => {
            let session_id = opt_str(args, &["session_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'session_id'"))?;
            let cwd = effective_cwd(args, default_cwd).ok_or_else(|| {
                ToolCallError::invalid("mem_session_start requires 'directory' or 'cwd'")
            })?;
            let res = pm.resolve_project(&cwd).map_err(ToolCallError::from_ctx)?;
            if res.project_source == "ambiguous" {
                return Err(ToolCallError::ambiguous(
                    &res.cwd,
                    &res.available_projects,
                    res.recovery_token.as_deref(),
                ));
            }
            let project = res.project.ok_or_else(|| {
                ToolCallError::invalid(format!(
                    "cannot resolve project from directory '{}'",
                    cwd.display()
                ))
            })?;
            let title = opt_str(args, &["title"]);
            let agent_id = opt_str(args, &["agent_id"]);
            let record = pm
                .session_start(session_id, &project, agent_id, title)
                .map_err(ToolCallError::from_ctx)?;
            json!({
                "session": record,
                "project_source": res.project_source
            })
        }
        "mem_session_summary" => {
            let session_id = opt_str(args, &["session_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'session_id'"))?;
            let content = opt_str(args, &["content", "summary"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'content'"))?;
            let project = resolve_write_project_key(engine, default_cwd, args, false)?;
            let title = opt_str(args, &["title"]).unwrap_or("Session Summary");
            let agent_id = opt_str(args, &["agent_id"]);
            let summary = pm
                .save_session_summary(session_id, &project, agent_id, title, content)
                .map_err(ToolCallError::from_ctx)?;
            json!({ "session": summary })
        }
        "mem_session_end" => {
            let session_id = opt_str(args, &["session_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'session_id'"))?;
            let summary = opt_str(args, &["summary", "content"]);
            if let Some(exp) = opt_str(args, &["project"]) {
                verify_session_project(engine, session_id, exp)?;
            }
            let record = pm
                .session_end(session_id, summary)
                .map_err(ToolCallError::from_ctx)?
                .ok_or_else(|| {
                    ToolCallError::not_found(format!("session '{session_id}' not found"))
                })?;
            json!({ "session": record })
        }
        "mem_session_finalize" => {
            let session_id = opt_str(args, &["session_id"])
                .ok_or_else(|| ToolCallError::invalid("missing required string 'session_id'"))?;
            let title = opt_str(args, &["title"]);
            let summary = opt_str(args, &["summary", "content"]).unwrap_or("");
            if let Some(exp) = opt_str(args, &["project"]) {
                verify_session_project(engine, session_id, exp)?;
            }
            let record = pm
                .session_finalize(session_id, title, summary)
                .map_err(ToolCallError::from_ctx)?
                .ok_or_else(|| {
                    ToolCallError::not_found(format!("session '{session_id}' not found"))
                })?;
            json!({ "session": record })
        }
        _ => return Ok(None),
    };

    Ok(Some(result))
}

fn verify_session_project(
    engine: &ContextEngine,
    session_id: &str,
    expected_project: &str,
) -> std::result::Result<(), ToolCallError> {
    let owner: Option<String> = engine
        .store()
        .with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT project_key FROM pm_sessions WHERE session_id = ?1",
                    params![session_id],
                    |r| r.get(0),
                )
                .optional()?;
            Ok(row)
        })
        .map_err(ToolCallError::from_ctx)?;
    if let Some(owner_pk) = owner {
        if owner_pk != expected_project {
            return Err(ToolCallError::invalid(format!(
                "session '{session_id}' belongs to project '{owner_pk}', not '{expected_project}'"
            )));
        }
    }
    Ok(())
}

fn parse_judge_input(
    args: &Value,
    default_project: Option<&str>,
    default_actor: Option<&str>,
) -> std::result::Result<JudgeRelationInput, ToolCallError> {
    let judgment_id = opt_id_string(args, &["judgment_id", "id"])
        .ok_or_else(|| ToolCallError::invalid("missing required 'judgment_id'"))?;
    let relation = opt_str(args, &["relation"])
        .ok_or_else(|| ToolCallError::invalid("missing required string 'relation'"))?
        .to_string();
    let actor = opt_str(args, &["actor", "session_id"])
        .or(default_actor)
        .map(str::to_string);
    let expected_project_key = opt_str(args, &["project", "expected_project"])
        .or(default_project)
        .map(str::to_string);
    Ok(JudgeRelationInput {
        judgment_id,
        relation,
        reason: opt_str(args, &["reason"]).unwrap_or("").to_string(),
        evidence: opt_str(args, &["evidence"]).unwrap_or("").to_string(),
        confidence: opt_f64(args, &["confidence"]),
        actor,
        model_provenance: opt_str(args, &["model_provenance", "model"]).map(str::to_string),
        expected_project_key,
    })
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use tempfile::TempDir;

    use super::*;

    fn send_stdio(engine: &ContextEngine, cwd: &Path, requests: &[Value]) -> Vec<Value> {
        let mut input = String::new();
        for req in requests {
            input.push_str(&serde_json::to_string(req).unwrap());
            input.push('\n');
        }
        let reader = Cursor::new(input.into_bytes());
        let mut out = Vec::new();
        run_memory_mcp_stdio(engine, cwd, reader, &mut out).unwrap();
        let text = String::from_utf8(out).unwrap();
        text.lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| serde_json::from_str::<Value>(l).unwrap())
            .collect()
    }

    fn call_tool_json(engine: &ContextEngine, cwd: &Path, name: &str, args: Value) -> (Value, bool) {
        let req = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/call",
            "params": {
                "name": name,
                "arguments": args
            }
        });
        let resp = handle_memory_mcp_request(engine, cwd, &req).expect("response expected");
        assert!(resp.get("error").is_none(), "unexpected RPC error: {resp}");
        let result = &resp["result"];
        let is_err = result["isError"].as_bool().unwrap_or(false);
        let text = result["content"][0]["text"].as_str().unwrap();
        let payload: Value = serde_json::from_str(text).unwrap();
        (payload, is_err)
    }

    #[test]
    fn initialize_tools_list_and_content_length_framing() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let tmp = TempDir::new().unwrap();
        let repo = tmp.path().join("alpha-repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();

        // 1. Newline-delimited JSON-RPC pipe
        let resps = send_stdio(
            &engine,
            &repo,
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}),
                json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
                json!({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
            ],
        );
        // Notification must emit zero response -> exactly 3 responses.
        assert_eq!(resps.len(), 3);
        assert_eq!(resps[0]["result"]["protocolVersion"], "2024-11-05");
        assert_eq!(resps[0]["result"]["serverInfo"]["name"], "kite-memory");
        assert_eq!(resps[1]["id"], 2);
        let tools = resps[2]["result"]["tools"].as_array().unwrap();
        assert_eq!(tools.len(), 24);

        let tool_names: Vec<&str> = tools
            .iter()
            .map(|t| t["name"].as_str().unwrap())
            .collect();
        for expected in [
            "mem_current_project",
            "mem_context",
            "mem_search",
            "mem_get_observation",
            "mem_timeline",
            "mem_list_projects",
            "mem_doctor",
            "mem_save",
            "mem_update",
            "mem_pin",
            "mem_unpin",
            "mem_suggest_topic_key",
            "mem_consolidate",
            "mem_judge",
            "mem_judge_many",
            "mem_compare",
            "mem_review",
            "mem_capture_passive",
            "mem_save_prompt",
            "mem_search_prompts",
            "mem_session_start",
            "mem_session_summary",
            "mem_session_end",
            "mem_session_finalize",
        ] {
            assert!(
                tool_names.contains(&expected),
                "missing expected MCP tool '{expected}'"
            );
        }

        // 2. Content-Length LSP-style framing
        let ping_body = r#"{"jsonrpc":"2.0","id":99,"method":"ping"}"#;
        let framed_in = format!("Content-Length: {}\r\n\r\n{}", ping_body.len(), ping_body);
        let mut out = Vec::new();
        run_memory_mcp_stdio(&engine, &repo, Cursor::new(framed_in.into_bytes()), &mut out)
            .unwrap();
        let out_str = String::from_utf8(out).unwrap();
        assert!(out_str.starts_with("Content-Length: "));
        let (_, json_part) = out_str.split_once("\r\n\r\n").unwrap();
        let parsed: Value = serde_json::from_str(json_part).unwrap();
        assert_eq!(parsed["id"], 99);
    }

    #[test]
    fn current_project_auto_create_and_ambiguity_fail_closed() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let tmp = TempDir::new().unwrap();

        // Brand-new non-git folder auto-creates on save
        let brand_new = tmp.path().join("Brand New App");
        std::fs::create_dir_all(&brand_new).unwrap();
        let (cur, is_err) = call_tool_json(&engine, &brand_new, "mem_current_project", json!({}));
        assert!(!is_err);
        assert_eq!(cur["project"], "brand-new-app");
        assert_eq!(cur["project_source"], "dir_basename");
        assert_eq!(cur["known_in_db"], false);

        let (saved, is_err) = call_tool_json(
            &engine,
            &brand_new,
            "mem_save",
            json!({
                "title": "Initial architecture",
                "content": "Uses WAL SQLite for local memory",
                "type": "architecture"
            }),
        );
        assert!(!is_err, "auto-create save failed: {saved}");
        assert_eq!(saved["project"], "brand-new-app");
        assert_eq!(saved["created"], true);

        // Multi-repo parent directory fails closed on ambiguity and recovers with token
        let parent = tmp.path().join("workspace-root");
        std::fs::create_dir_all(parent.join("repo-one").join(".git")).unwrap();
        std::fs::create_dir_all(parent.join("repo-two").join(".git")).unwrap();

        let (ambig, is_err) = call_tool_json(&engine, &parent, "mem_current_project", json!({}));
        assert!(!is_err);
        assert_eq!(ambig["project_source"], "ambiguous");
        assert!(ambig["project"].is_null());
        let token = ambig["recovery_token"].as_str().unwrap().to_string();
        assert!(!token.is_empty());

        // Write without token fails closed
        let (blocked, is_err) = call_tool_json(
            &engine,
            &parent,
            "mem_save",
            json!({
                "title": "Should fail",
                "content": "Unresolved ambiguity"
            }),
        );
        assert!(is_err);
        assert_eq!(blocked["error"], "ambiguous_project");

        // Session start on ambiguous dir also fails closed
        let (sess_err, is_err) = call_tool_json(
            &engine,
            &parent,
            "mem_session_start",
            json!({ "session_id": "s-ambig" }),
        );
        assert!(is_err);
        assert_eq!(sess_err["error"], "ambiguous_project");

        // Write WITH valid recovery_token + required reason succeeds
        let (recovered, is_err) = call_tool_json(
            &engine,
            &parent,
            "mem_save",
            json!({
                "title": "Recovered decision",
                "content": "Explicitly selected repo-one after ambiguity prompt",
                "project": "repo-one",
                "project_choice_reason": USER_SELECTED_AMBIGUOUS_REASON,
                "recovery_token": token
            }),
        );
        assert!(!is_err, "recovery save failed: {recovered}");
        assert_eq!(recovered["project"], "repo-one");
    }

    #[test]
    fn full_memory_mcp_stdio_roundtrip() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let tmp = TempDir::new().unwrap();
        let repo = tmp.path().join("kite-mcp-e2e");
        std::fs::create_dir_all(repo.join(".git")).unwrap();

        // 1. Start session and save prompt
        let (s_start, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_session_start",
            json!({ "session_id": "sess-1", "title": "MCP Roundtrip" }),
        );
        assert!(!is_err, "{s_start}");
        assert_eq!(s_start["session"]["status"], "active");

        let (prm, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_save_prompt",
            json!({ "session_id": "sess-1", "content": "How should we cache SQLite WAL connections?" }),
        );
        assert!(!is_err, "{prm}");

        // 2. Save two overlapping observations so pending judgment candidate is proposed
        let (obs1_res, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_save",
            json!({
                "title": "SQLite WAL connection pool strategy",
                "content": "Use WAL mode with 5s busy_timeout for concurrent SQLite access across hosts.",
                "type": "architecture",
                "session_id": "sess-1"
            }),
        );
        assert!(!is_err, "{obs1_res}");
        let id1 = obs1_res["observation"]["id"].as_i64().unwrap();

        let (obs2_res, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_save",
            json!({
                "title": "SQLite WAL connection busy timeout update",
                "content": "Keep SQLite WAL busy_timeout at 5000ms and run single-writer IMMEDIATE transactions.",
                "type": "decision",
                "session_id": "sess-1"
            }),
        );
        assert!(!is_err, "{obs2_res}");
        let id2 = obs2_res["observation"]["id"].as_i64().unwrap();
        assert_eq!(obs2_res["judgment_required"], true);
        let jid = obs2_res["candidates"][0]["judgment_id"]
            .as_str()
            .unwrap()
            .to_string();

        // 3. Judge pending relation as compatible
        let (judged, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_judge",
            json!({
                "judgment_id": jid,
                "relation": "compatible",
                "reason": "Complementary WAL settings",
                "evidence": "Both apply to store.db"
            }),
        );
        assert!(!is_err, "{judged}");
        assert_eq!(judged["applied"], true);

        // 4. Search + timeline + pin + update
        let (searched, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_search",
            json!({ "query": "SQLite WAL", "response_format": "compact" }),
        );
        assert!(!is_err, "{searched}");
        assert!(searched["count"].as_u64().unwrap() >= 2);

        let (tl, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_timeline",
            json!({ "observation_id": id2, "before": 5, "after": 5 }),
        );
        assert!(!is_err, "{tl}");
        assert_eq!(tl["focus"]["id"], id2);
        assert_eq!(tl["before"].as_array().unwrap().len(), 1);
        assert_eq!(tl["before"][0]["id"], id1);

        let (_, is_err) = call_tool_json(&engine, &repo, "mem_pin", json!({ "id": id1 }));
        assert!(!is_err);
        let (upd, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_update",
            json!({ "id": id1, "title": "SQLite WAL connection pool strategy v2" }),
        );
        assert!(!is_err, "{upd}");
        assert_eq!(upd["observation"]["revisionCount"], 2);

        // 5. Consolidate preview -> confirm round-trip
        let (preview, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_consolidate",
            json!({
                "ids_to_delete": [id1, id2],
                "new_title": "Unified SQLite WAL Policy",
                "new_content": "Always use WAL mode, 5000ms busy_timeout, and IMMEDIATE write transactions.",
                "type": "architecture"
            }),
        );
        assert!(!is_err, "{preview}");
        assert_eq!(preview["applied"], false);
        let fp = preview["fingerprint"].as_str().unwrap().to_string();

        let (committed, is_err) = call_tool_json(
            &engine,
            &repo,
            "mem_consolidate",
            json!({
                "ids_to_delete": [id1, id2],
                "new_title": "Unified SQLite WAL Policy",
                "new_content": "Always use WAL mode, 5000ms busy_timeout, and IMMEDIATE write transactions.",
                "type": "architecture",
                "confirm": true,
                "fingerprint": fp
            }),
        );
        assert!(!is_err, "{committed}");
        assert_eq!(committed["applied"], true);
        assert!(committed["survivorId"].as_i64().is_some());

        // 6. Passive capture, prompt search, context, session close, doctor over stdio pipe
        let pipe_resps = send_stdio(
            &engine,
            &repo,
            &[
                json!({
                    "jsonrpc": "2.0",
                    "id": 10,
                    "method": "tools/call",
                    "params": {
                        "name": "mem_capture_passive",
                        "arguments": {
                            "content": "## Key Learnings:\n- Always verify FTS5 parity via mem_doctor.\n"
                        }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "id": 11,
                    "method": "tools/call",
                    "params": {
                        "name": "mem_search_prompts",
                        "arguments": { "query": "WAL" }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "id": 12,
                    "method": "tools/call",
                    "params": {
                        "name": "mem_session_summary",
                        "arguments": {
                            "session_id": "sess-1",
                            "title": "Done",
                            "content": "Completed MCP memory roundtrip verification."
                        }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "id": 13,
                    "method": "tools/call",
                    "params": {
                        "name": "mem_session_finalize",
                        "arguments": {
                            "session_id": "sess-1",
                            "summary": "Finalized cleanly."
                        }
                    }
                }),
                json!({
                    "jsonrpc": "2.0",
                    "id": 14,
                    "method": "tools/call",
                    "params": {
                        "name": "mem_doctor",
                        "arguments": {}
                    }
                }),
            ],
        );
        assert_eq!(pipe_resps.len(), 5);
        for resp in &pipe_resps {
            assert_eq!(
                resp["result"]["isError"], false,
                "unexpected tool error in pipe: {resp}"
            );
        }
        let doctor_payload: Value =
            serde_json::from_str(pipe_resps[4]["result"]["content"][0]["text"].as_str().unwrap())
                .unwrap();
        assert_eq!(doctor_payload["healthy"], true);
    }
}
