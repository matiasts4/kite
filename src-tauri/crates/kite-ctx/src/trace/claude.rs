//! Claude Code JSONL session trace reader.

use std::collections::HashMap;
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

/// Parse a Claude Code `.jsonl` session log into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut trace = SessionTrace::empty(AgentHost::Claude, session_id_from_path(path));
    let mut usage = TokenUsageBreakdown::default();
    let mut has_usage = false;
    let mut pending_by_id: HashMap<String, usize> = HashMap::new();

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

        if let Some(sid) = val
            .get("sessionId")
            .or_else(|| val.get("session_id"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            trace.session_id = sid.trim().to_string();
        }

        if let Some(cwd) = val.get("cwd").and_then(Value::as_str) {
            push_unique(&mut trace.cwds, cwd);
            if trace.repo_root.is_none() && !cwd.trim().is_empty() {
                trace.repo_root = Some(PathBuf::from(cwd.trim()));
            }
        }

        let entry_type = val
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();

        if entry_type == "system" {
            extract_system_tool_catalog(&val, &mut trace);
            continue;
        }

        let message = val.get("message").unwrap_or(&val);
        let role = message
            .get("role")
            .and_then(Value::as_str)
            .unwrap_or(&entry_type)
            .to_ascii_lowercase();

        if role == "assistant" || entry_type == "assistant" {
            if let Some(model) = message
                .get("model")
                .or_else(|| val.get("model"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let m = model.trim().to_string();
                trace.model.get_or_insert_with(|| m.clone());
                usage.model.get_or_insert(m);
            }

            if let Some(u) = extract_claude_usage(message.get("usage").or_else(|| val.get("usage")))
            {
                usage.merge(&u);
                has_usage = true;
            }

            if let Some(blocks) = message.get("content").and_then(Value::as_array) {
                let entry_cwd = val
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                for block in blocks {
                    if block.get("type").and_then(Value::as_str) != Some("tool_use") {
                        continue;
                    }
                    let name = block
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim()
                        .to_string();
                    if name.is_empty() {
                        continue;
                    }
                    let input = block.get("input").unwrap_or(&Value::Null);
                    let call = NormalizedToolCall {
                        name: name.clone(),
                        canonical_kind: canonicalize_tool_name(&name),
                        args_summary: summarize_args(input, 240),
                        command: extract_command_from_args(input),
                        file_paths: extract_file_paths_from_args(input),
                        output_text: None,
                        exit_code: None,
                        is_error: false,
                        cwd: entry_cwd.clone(),
                    };
                    let idx = trace.tool_calls.len();
                    trace.tool_calls.push(call);
                    if let Some(id) = block.get("id").and_then(Value::as_str) {
                        pending_by_id.insert(id.to_string(), idx);
                    }
                }
            }
            continue;
        }

        if role == "user" || entry_type == "user" {
            let is_meta = val.get("isMeta").and_then(Value::as_bool).unwrap_or(false);
            let content = message.get("content").unwrap_or(&Value::Null);
            let mut has_tool_result = false;
            let mut has_user_text = false;

            if let Some(s) = content.as_str() {
                if !s.trim().is_empty() {
                    has_user_text = true;
                }
            } else if let Some(blocks) = content.as_array() {
                for block in blocks {
                    match block.get("type").and_then(Value::as_str) {
                        Some("tool_result") => {
                            has_tool_result = true;
                            apply_claude_tool_result(block, &val, &pending_by_id, &mut trace);
                        }
                        Some("text") => {
                            if block
                                .get("text")
                                .and_then(Value::as_str)
                                .is_some_and(|t| !t.trim().is_empty())
                            {
                                has_user_text = true;
                            }
                        }
                        _ => {}
                    }
                }
            }

            if !is_meta && has_user_text && !has_tool_result {
                trace.prompts += 1;
            }
        }
    }

    if has_usage {
        trace.usage = Some(usage);
    }
    Ok(trace)
}

fn extract_system_tool_catalog(val: &Value, trace: &mut SessionTrace) {
    let subtype = val
        .get("subtype")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    if subtype != "init" && val.get("tools").is_none() {
        return;
    }
    if let Some(tools) = val.get("tools").and_then(Value::as_array) {
        for tool in tools {
            if let Some(name) = tool.as_str() {
                let trimmed = name.trim();
                if !trimmed.is_empty() {
                    trace.tool_catalog.entry(trimmed.to_string()).or_default();
                }
            } else if let Some(obj) = tool.as_object() {
                if let Some(name) = obj.get("name").and_then(Value::as_str) {
                    let desc = obj
                        .get("description")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    trace
                        .tool_catalog
                        .insert(name.trim().to_string(), desc);
                }
            }
        }
    }
}

fn apply_claude_tool_result(
    block: &Value,
    entry: &Value,
    pending_by_id: &HashMap<String, usize>,
    trace: &mut SessionTrace,
) {
    let Some(tool_use_id) = block.get("tool_use_id").and_then(Value::as_str) else {
        return;
    };
    let Some(&idx) = pending_by_id.get(tool_use_id) else {
        return;
    };
    let Some(call) = trace.tool_calls.get_mut(idx) else {
        return;
    };

    let output = extract_tool_result_text(block.get("content"));
    let meta_exit = entry
        .get("toolUseResult")
        .and_then(|r| r.get("exitCode").or_else(|| r.get("exit_code")))
        .and_then(Value::as_i64)
        .map(|c| c as i32);
    let parsed_exit = meta_exit.or_else(|| output.as_deref().and_then(extract_exit_code_from_text));
    let is_err_flag = block
        .get("is_error")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    call.output_text = output;
    call.exit_code = parsed_exit;
    call.is_error = is_err_flag || parsed_exit.is_some_and(|c| c != 0);
}

fn extract_tool_result_text(content: Option<&Value>) -> Option<String> {
    let val = content?;
    if let Some(s) = val.as_str() {
        return Some(s.to_string());
    }
    if let Some(arr) = val.as_array() {
        let mut parts = Vec::new();
        for item in arr {
            if let Some(text) = item.get("text").and_then(Value::as_str) {
                parts.push(text);
            } else if let Some(s) = item.as_str() {
                parts.push(s);
            }
        }
        if !parts.is_empty() {
            return Some(parts.join("\n"));
        }
    }
    if val.is_null() {
        None
    } else {
        Some(val.to_string())
    }
}

fn extract_claude_usage(usage_val: Option<&Value>) -> Option<TokenUsageBreakdown> {
    let u = usage_val?.as_object()?;
    let input_tokens = u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let cache_read_input_tokens = u
        .get("cache_read_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_total = u
        .get("cache_creation_input_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_obj = u.get("cache_creation").and_then(Value::as_object);
    let cache_creation_1h = cache_creation_obj
        .and_then(|c| c.get("ephemeral_1h_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_creation_5m = cache_creation_obj
        .and_then(|c| c.get("ephemeral_5m_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or_else(|| cache_creation_total.saturating_sub(cache_creation_1h));
    let output_tokens = u.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);

    if input_tokens == 0
        && cache_read_input_tokens == 0
        && cache_creation_5m == 0
        && cache_creation_1h == 0
        && output_tokens == 0
    {
        return None;
    }

    Some(TokenUsageBreakdown {
        input_tokens,
        cache_read_input_tokens,
        cache_creation_5m_input_tokens: cache_creation_5m,
        cache_creation_1h_input_tokens: cache_creation_1h,
        output_tokens,
        requests: 1,
        model: None,
    })
}
