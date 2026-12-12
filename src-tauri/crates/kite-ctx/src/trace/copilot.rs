//! GitHub Copilot CLI and VS Code Copilot Chat JSONL trace reader.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_command_from_args, extract_exit_code_from_text,
    extract_file_paths_from_args, push_unique, session_id_from_path, summarize_args, AgentHost,
    CanonicalToolKind, NormalizedToolCall, SessionTrace, TokenUsageBreakdown,
};
use crate::Result;

/// Return `true` if `path` points to a VS Code Copilot Chat transcript directory.
pub fn is_vscode_copilot_chat_path(path: &Path) -> bool {
    let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    norm.contains("/github.copilot-chat/transcripts/")
}

/// Resolve the configured MCP server name for `tool_name` given `servers`, if any.
pub fn mcp_server_of(tool_name: &str, servers: &[String]) -> Option<String> {
    let trimmed = tool_name.trim();
    if let CanonicalToolKind::Mcp(server) = canonicalize_tool_name(trimmed) {
        if servers.is_empty()
            || servers
                .iter()
                .any(|s| s.eq_ignore_ascii_case(&server))
        {
            return Some(server);
        }
    }

    let lower = trimmed.to_ascii_lowercase();
    for server in servers {
        let s_lower = server.trim().to_ascii_lowercase();
        if s_lower.is_empty() {
            continue;
        }
        if lower.starts_with(&format!("{s_lower}__"))
            || lower.starts_with(&format!("{s_lower}_"))
            || lower.starts_with(&format!("{s_lower}/"))
            || lower.starts_with(&format!("{s_lower}:"))
            || lower.starts_with(&format!("{s_lower}-"))
        {
            return Some(server.clone());
        }
    }
    None
}

/// Parse a Copilot CLI or VS Code Copilot Chat `.jsonl` trace into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut trace = SessionTrace::empty(AgentHost::Copilot, session_id_from_path(path));
    let mut pending_by_call_id: HashMap<String, usize> = HashMap::new();
    let mut usage = TokenUsageBreakdown::default();
    let mut has_usage = false;
    let mut current_cwd: Option<String> = None;

    for line_res in reader.lines() {
        let Ok(line) = line_res else {
            continue;
        };
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        let event_type = val
            .get("type")
            .or_else(|| val.get("event"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();
        let data = val.get("data").unwrap_or(&val);

        if let Some(sid) = data
            .get("sessionId")
            .or_else(|| data.get("session_id"))
            .or_else(|| val.get("sessionId"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            trace.session_id = sid.trim().to_string();
        }

        if let Some(cwd) = data
            .get("cwd")
            .or_else(|| val.get("cwd"))
            .and_then(Value::as_str)
        {
            let c = cwd.trim();
            if !c.is_empty() {
                push_unique(&mut trace.cwds, c);
                if trace.repo_root.is_none() {
                    trace.repo_root = Some(PathBuf::from(c));
                }
                current_cwd = Some(c.to_string());
            }
        }

        if let Some(model) = data
            .get("model")
            .or_else(|| val.get("model"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            let m = model.trim().to_string();
            trace.model.get_or_insert_with(|| m.clone());
            usage.model.get_or_insert(m);
        }

        if let Some(servers) = data
            .get("mcpServers")
            .or_else(|| data.get("tools"))
            .and_then(Value::as_array)
        {
            for entry in servers {
                if let Some(name) = entry.as_str() {
                    trace.tool_catalog.entry(name.to_string()).or_default();
                } else if let Some(name) = entry.get("name").and_then(Value::as_str) {
                    let desc = entry
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    trace.tool_catalog.insert(name.to_string(), desc);
                }
            }
        }

        match event_type.as_str() {
            "user.message" | "user_message" => {
                trace.prompts += 1;
            }
            "tool.execution_start" => {
                let tool_name = data
                    .get("toolName")
                    .or_else(|| data.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if tool_name.is_empty() {
                    continue;
                }
                let args = data
                    .get("arguments")
                    .or_else(|| data.get("input"))
                    .unwrap_or(&Value::Null);
                let call = NormalizedToolCall {
                    name: tool_name.clone(),
                    canonical_kind: canonicalize_tool_name(&tool_name),
                    args_summary: summarize_args(args, 240),
                    command: extract_command_from_args(args),
                    file_paths: extract_file_paths_from_args(args),
                    output_text: None,
                    exit_code: None,
                    is_error: false,
                    cwd: current_cwd.clone(),
                };
                let idx = trace.tool_calls.len();
                trace.tool_calls.push(call);
                if let Some(cid) = data
                    .get("toolCallId")
                    .or_else(|| data.get("callId"))
                    .or_else(|| data.get("id"))
                    .and_then(Value::as_str)
                {
                    pending_by_call_id.insert(cid.to_string(), idx);
                }
            }
            "tool.execution_complete" => {
                let Some(cid) = data
                    .get("toolCallId")
                    .or_else(|| data.get("callId"))
                    .or_else(|| data.get("id"))
                    .and_then(Value::as_str)
                else {
                    continue;
                };
                let Some(&idx) = pending_by_call_id.get(cid) else {
                    continue;
                };
                let Some(call) = trace.tool_calls.get_mut(idx) else {
                    continue;
                };

                let output = extract_copilot_output(data);
                let success = data.get("success").and_then(Value::as_bool);
                let parsed_exit = data
                    .get("exitCode")
                    .or_else(|| data.get("exit_code"))
                    .and_then(Value::as_i64)
                    .map(|c| c as i32)
                    .or_else(|| output.as_deref().and_then(extract_exit_code_from_text));

                call.output_text = output;
                call.exit_code = parsed_exit;
                call.is_error = success == Some(false)
                    || data.get("error").is_some_and(|e| !e.is_null())
                    || parsed_exit.is_some_and(|c| c != 0);
            }
            "assistant.usage" | "session.usage" | "usage" => {
                if let Some(u) = extract_copilot_usage(data) {
                    usage.merge(&u);
                    has_usage = true;
                }
            }
            _ => {
                if let Some(u) = data
                    .get("usage")
                    .and_then(extract_copilot_usage)
                {
                    usage.merge(&u);
                    has_usage = true;
                }
            }
        }
    }

    if has_usage {
        trace.usage = Some(usage);
    }
    Ok(trace)
}

fn extract_copilot_output(data: &Value) -> Option<String> {
    if let Some(content) = data
        .get("result")
        .and_then(|r| r.get("content").or_else(|| r.get("detailedContent")))
    {
        if let Some(s) = content.as_str() {
            return Some(s.to_string());
        }
        if !content.is_null() {
            return Some(content.to_string());
        }
    }
    for key in ["output", "error", "message"] {
        if let Some(v) = data.get(key) {
            if let Some(s) = v.as_str() {
                return Some(s.to_string());
            }
            if !v.is_null() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn extract_copilot_usage(data: &Value) -> Option<TokenUsageBreakdown> {
    let obj = data.as_object()?;
    let input_tokens = obj
        .get("inputTokens")
        .or_else(|| obj.get("input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read_input_tokens = obj
        .get("cacheReadTokens")
        .or_else(|| obj.get("cache_read_tokens"))
        .or_else(|| obj.get("cache_read_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_5m_input_tokens = obj
        .get("cacheWriteTokens")
        .or_else(|| obj.get("cache_creation_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = obj
        .get("outputTokens")
        .or_else(|| obj.get("output_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    if input_tokens == 0
        && cache_read_input_tokens == 0
        && cache_creation_5m_input_tokens == 0
        && output_tokens == 0
    {
        return None;
    }

    Some(TokenUsageBreakdown {
        input_tokens,
        cache_read_input_tokens,
        cache_creation_5m_input_tokens,
        cache_creation_1h_input_tokens: 0,
        output_tokens,
        requests: 1,
        model: obj
            .get("model")
            .and_then(Value::as_str)
            .map(str::to_string),
    })
}
