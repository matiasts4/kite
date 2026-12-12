//! Grok CLI JSON-RPC `session/update` JSONL and sibling `usage.json` trace reader.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_command_from_args, extract_exit_code_from_text,
    extract_file_paths_from_args, push_unique, session_id_from_path, summarize_args, AgentHost,
    NormalizedToolCall, SessionTrace, TokenUsageBreakdown,
};
use crate::Result;

/// Parse a Grok `.jsonl` session log (plus optional sibling `usage.json`) into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut trace = SessionTrace::empty(AgentHost::Grok, session_id_from_path(path));
    let mut pending_by_call_id: HashMap<String, usize> = HashMap::new();
    let mut seen_prompt_indices: HashSet<u64> = HashSet::new();
    let mut in_unindexed_prompt = false;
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

        let params = val.get("params").unwrap_or(&val);
        if let Some(sid) = params
            .get("sessionId")
            .or_else(|| val.get("sessionId"))
            .or_else(|| val.get("session_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            trace.session_id = sid.trim().to_string();
        }

        if let Some(cwd) = params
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

        let update = params
            .get("update")
            .or_else(|| val.get("update"))
            .unwrap_or(params);
        let update_kind = update
            .get("sessionUpdate")
            .or_else(|| update.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();

        match update_kind.as_str() {
            "user_message_chunk" => {
                let prompt_idx = val
                    .get("_meta")
                    .or_else(|| params.get("_meta"))
                    .or_else(|| update.get("_meta"))
                    .and_then(|m| m.get("promptIndex"))
                    .and_then(Value::as_u64);
                if let Some(idx) = prompt_idx {
                    if seen_prompt_indices.insert(idx) {
                        trace.prompts += 1;
                    }
                    in_unindexed_prompt = false;
                } else if !in_unindexed_prompt {
                    trace.prompts += 1;
                    in_unindexed_prompt = true;
                }
            }
            "tool_call" => {
                in_unindexed_prompt = false;
                let name = update
                    .get("title")
                    .or_else(|| update.get("name"))
                    .or_else(|| update.get("kind"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let input = update
                    .get("rawInput")
                    .or_else(|| update.get("input"))
                    .or_else(|| update.get("arguments"))
                    .unwrap_or(&Value::Null);
                let call = NormalizedToolCall {
                    name: name.clone(),
                    canonical_kind: canonicalize_tool_name(&name),
                    args_summary: summarize_args(input, 240),
                    command: extract_command_from_args(input),
                    file_paths: extract_file_paths_from_args(input),
                    output_text: None,
                    exit_code: None,
                    is_error: false,
                    cwd: current_cwd.clone(),
                };
                let idx = trace.tool_calls.len();
                trace.tool_calls.push(call);
                if let Some(cid) = update.get("toolCallId").and_then(Value::as_str) {
                    pending_by_call_id.insert(cid.to_string(), idx);
                }
            }
            "tool_call_update" => {
                in_unindexed_prompt = false;
                let Some(cid) = update.get("toolCallId").and_then(Value::as_str) else {
                    continue;
                };
                let Some(&idx) = pending_by_call_id.get(cid) else {
                    continue;
                };
                let Some(call) = trace.tool_calls.get_mut(idx) else {
                    continue;
                };

                let raw_out = update
                    .get("rawOutput")
                    .or_else(|| update.get("output"))
                    .unwrap_or(&Value::Null);
                let decoded_output = decode_grok_output(raw_out)
                    .or_else(|| decode_grok_content(update.get("content")));
                let output_for_prompt_text = raw_out
                    .get("output_for_prompt")
                    .and_then(Value::as_str)
                    .map(str::to_string);

                let exit_code = raw_out
                    .get("exitCode")
                    .or_else(|| raw_out.get("exit_code"))
                    .and_then(Value::as_i64)
                    .map(|c| c as i32)
                    .or_else(|| {
                        output_for_prompt_text
                            .as_deref()
                            .and_then(extract_exit_code_from_text)
                    })
                    .or_else(|| {
                        decoded_output
                            .as_deref()
                            .and_then(extract_exit_code_from_text)
                    });

                let status_err = update
                    .get("status")
                    .and_then(Value::as_str)
                    .is_some_and(|s| {
                        matches!(s.to_ascii_lowercase().as_str(), "failed" | "error")
                    });

                call.output_text = decoded_output.or(output_for_prompt_text);
                call.exit_code = exit_code;
                call.is_error = status_err || exit_code.is_some_and(|c| c != 0);
            }
            _ => {
                in_unindexed_prompt = false;
            }
        }
    }

    if let Some(usage) = read_sibling_usage_json(path) {
        if trace.model.is_none() {
            trace.model = usage.model.clone();
        }
        trace.usage = Some(usage);
    }

    Ok(trace)
}

fn decode_grok_output(raw_out: &Value) -> Option<String> {
    if let Some(s) = raw_out.as_str() {
        return Some(s.to_string());
    }
    if let Some(arr) = raw_out.as_array() {
        return decode_byte_array(arr);
    }
    if let Some(obj) = raw_out.as_object() {
        for key in ["output", "stdout", "stderr", "text"] {
            if let Some(v) = obj.get(key) {
                if let Some(s) = v.as_str() {
                    return Some(s.to_string());
                }
                if let Some(arr) = v.as_array() {
                    if let Some(decoded) = decode_byte_array(arr) {
                        return Some(decoded);
                    }
                }
            }
        }
    }
    None
}

fn decode_grok_content(content: Option<&Value>) -> Option<String> {
    let val = content?;
    if let Some(s) = val.as_str() {
        return Some(s.to_string());
    }
    if let Some(arr) = val.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(text) = item
                .get("content")
                .and_then(|c| c.get("text"))
                .or_else(|| item.get("text"))
                .and_then(Value::as_str)
            {
                parts.push(text.to_string());
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }
    None
}

fn decode_byte_array(arr: &[Value]) -> Option<String> {
    if arr.is_empty() {
        return Some(String::new());
    }
    let mut bytes = Vec::with_capacity(arr.len());
    for item in arr {
        let b = item.as_u64()?;
        if b > u8::MAX as u64 {
            return None;
        }
        bytes.push(b as u8);
    }
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn read_sibling_usage_json(session_path: &Path) -> Option<TokenUsageBreakdown> {
    let usage_path = session_path.with_file_name("usage.json");
    let raw = std::fs::read_to_string(usage_path).ok()?;
    let val = serde_json::from_str::<Value>(&raw).ok()?;
    let obj = val.as_object()?;

    let total_input = obj
        .get("inputTokens")
        .or_else(|| obj.get("input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cached_read = obj
        .get("cachedReadTokens")
        .or_else(|| obj.get("cache_read_input_tokens"))
        .or_else(|| obj.get("cache_read_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = obj
        .get("outputTokens")
        .or_else(|| obj.get("output_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let requests = obj
        .get("requests")
        .and_then(Value::as_u64)
        .unwrap_or(1) as usize;
    let model = obj
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let fresh_input = total_input.saturating_sub(cached_read);

    Some(TokenUsageBreakdown {
        input_tokens: fresh_input,
        cache_read_input_tokens: cached_read,
        cache_creation_5m_input_tokens: 0,
        cache_creation_1h_input_tokens: 0,
        output_tokens,
        requests,
        model,
    })
}
