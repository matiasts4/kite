//! OpenCode 1.x / 2.x exported JSON session trace reader.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_command_from_args, extract_exit_code_from_text,
    extract_file_paths_from_args, push_unique, session_id_from_path, summarize_args, AgentHost,
    NormalizedToolCall, SessionTrace, TokenUsageBreakdown,
};
use crate::Result;

/// Parse an OpenCode 1.x/2.x exported JSON session file into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let raw = std::fs::read_to_string(path)?;
    let mut trace = SessionTrace::empty(AgentHost::OpenCode, session_id_from_path(path));

    let Ok(val) = serde_json::from_str::<Value>(&raw) else {
        // Fail open on malformed JSON.
        return Ok(trace);
    };

    if let Some(info) = val.get("info") {
        if let Some(id) = info.get("id").and_then(Value::as_str) {
            if !id.trim().is_empty() {
                trace.session_id = id.trim().to_string();
            }
        }
        if let Some(dir) = info.get("directory").and_then(Value::as_str) {
            let d = dir.trim();
            if !d.is_empty() {
                push_unique(&mut trace.cwds, d);
                trace.repo_root = Some(PathBuf::from(d));
            }
        }
    } else if let Some(id) = val
        .get("session_id")
        .or_else(|| val.get("id"))
        .and_then(Value::as_str)
    {
        if !id.trim().is_empty() {
            trace.session_id = id.trim().to_string();
        }
    }

    let mut usage = TokenUsageBreakdown::default();
    let mut has_usage = false;

    if let Some(messages) = val.get("messages").and_then(Value::as_array) {
        for msg in messages {
            let info = msg.get("info").unwrap_or(msg);
            let role = info
                .get("role")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();

            if role == "user" {
                trace.prompts += 1;
            }

            if let Some(model) = info
                .get("modelID")
                .or_else(|| info.get("model"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let m = model.trim().to_string();
                trace.model.get_or_insert_with(|| m.clone());
                usage.model.get_or_insert(m);
            }

            let msg_cwd = info
                .get("path")
                .and_then(|p| p.get("cwd").or_else(|| p.get("root")))
                .or_else(|| info.get("cwd"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if let Some(ref c) = msg_cwd {
                push_unique(&mut trace.cwds, c);
                if trace.repo_root.is_none() {
                    trace.repo_root = Some(PathBuf::from(c));
                }
            }

            if let Some(u) = extract_opencode_usage(info.get("tokens").or_else(|| info.get("usage")))
            {
                usage.merge(&u);
                has_usage = true;
            }

            if let Some(parts) = msg.get("parts").and_then(Value::as_array) {
                for part in parts {
                    if let Some(call) = parse_opencode_part(part, msg_cwd.as_deref()) {
                        trace.tool_calls.push(call);
                    }
                }
            }
        }
    }

    if has_usage {
        trace.usage = Some(usage);
    }
    Ok(trace)
}

fn parse_opencode_part(part: &Value, msg_cwd: Option<&str>) -> Option<NormalizedToolCall> {
    let ptype = part
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    match ptype.as_str() {
        // OpenCode 2.x format
        "tool" => {
            let name = part
                .get("tool")
                .or_else(|| part.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if name.is_empty() {
                return None;
            }
            let state = part.get("state").unwrap_or(&Value::Null);
            let input = state.get("input").unwrap_or(&Value::Null);
            let status = state
                .get("status")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_ascii_lowercase();
            let output_text = state
                .get("error")
                .or_else(|| state.get("output"))
                .and_then(|v| {
                    v.as_str()
                        .map(str::to_string)
                        .or_else(|| (!v.is_null()).then(|| v.to_string()))
                });
            let exit_code = state
                .get("metadata")
                .and_then(|m| m.get("exit").or_else(|| m.get("exit_code")))
                .and_then(Value::as_i64)
                .map(|c| c as i32)
                .or_else(|| output_text.as_deref().and_then(extract_exit_code_from_text));
            let is_error = status == "error"
                || state.get("error").is_some_and(|e| !e.is_null())
                || exit_code.is_some_and(|c| c != 0);

            Some(NormalizedToolCall {
                name: name.clone(),
                canonical_kind: canonicalize_tool_name(&name),
                args_summary: summarize_args(input, 240),
                command: extract_command_from_args(input),
                file_paths: extract_file_paths_from_args(input),
                output_text,
                exit_code,
                is_error,
                cwd: msg_cwd.map(str::to_string),
            })
        }
        // OpenCode 1.x format
        "tool-invocation" | "tool_invocation" => {
            let inv = part.get("toolInvocation").unwrap_or(part);
            let name = inv
                .get("toolName")
                .or_else(|| inv.get("name"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            if name.is_empty() {
                return None;
            }
            let args = inv
                .get("args")
                .or_else(|| inv.get("input"))
                .unwrap_or(&Value::Null);
            let output_text = inv.get("result").and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| (!v.is_null()).then(|| v.to_string()))
            });
            let exit_code = output_text.as_deref().and_then(extract_exit_code_from_text);
            let is_error = inv
                .get("state")
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("error"))
                || exit_code.is_some_and(|c| c != 0);

            Some(NormalizedToolCall {
                name: name.clone(),
                canonical_kind: canonicalize_tool_name(&name),
                args_summary: summarize_args(args, 240),
                command: extract_command_from_args(args),
                file_paths: extract_file_paths_from_args(args),
                output_text,
                exit_code,
                is_error,
                cwd: msg_cwd.map(str::to_string),
            })
        }
        _ => None,
    }
}

fn extract_opencode_usage(val: Option<&Value>) -> Option<TokenUsageBreakdown> {
    let obj = val?.as_object()?;
    let input_tokens = obj
        .get("input")
        .or_else(|| obj.get("input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = obj
        .get("output")
        .or_else(|| obj.get("output_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_obj = obj.get("cache").and_then(Value::as_object);
    let cache_read_input_tokens = cache_obj
        .and_then(|c| c.get("read"))
        .or_else(|| obj.get("cache_read_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_5m_input_tokens = cache_obj
        .and_then(|c| c.get("write"))
        .or_else(|| obj.get("cache_creation_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);

    if input_tokens == 0
        && output_tokens == 0
        && cache_read_input_tokens == 0
        && cache_creation_5m_input_tokens == 0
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
        model: None,
    })
}
