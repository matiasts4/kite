//! OpenAI Codex rollout JSONL trace reader and capability usage extractor.

use std::collections::HashMap;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_apply_patch_paths, extract_command_from_args,
    extract_exit_code_from_text, extract_file_paths_from_args, push_unique, session_id_from_path,
    summarize_args, AgentHost, CanonicalToolKind, NormalizedToolCall, SessionTrace,
    TokenUsageBreakdown,
};
use crate::Result;

/// Counts of Codex capability package tool invocations observed in a [`SessionTrace`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct CodexCapabilityUsage {
    pub collaboration: usize,
    pub goals: usize,
    pub image_media: usize,
}

/// Extract Codex capability package usage (`collaboration`, `goals`, `image_media`) from `trace`.
pub fn extract_codex_capability_usage(trace: &SessionTrace) -> CodexCapabilityUsage {
    let mut out = CodexCapabilityUsage::default();
    for call in &trace.tool_calls {
        let lower = call.name.trim().to_ascii_lowercase();
        if matches!(
            lower.as_str(),
            "spawn_agent" | "send_input" | "wait" | "close_agent" | "resume_agent"
        ) || lower.starts_with("collab")
        {
            out.collaboration += 1;
        } else if matches!(
            lower.as_str(),
            "update_plan" | "create_goal" | "update_goal" | "complete_goal"
        ) || lower.starts_with("goal_")
            || lower.starts_with("todo_")
        {
            out.goals += 1;
        } else if matches!(
            lower.as_str(),
            "view_image" | "generate_image" | "edit_image" | "screenshot"
        ) || lower.starts_with("image_")
        {
            out.image_media += 1;
        }
    }
    out
}

/// Parse a Codex rollout `.jsonl` file into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut trace = SessionTrace::empty(AgentHost::Codex, session_id_from_path(path));
    let mut pending_by_call_id: HashMap<String, usize> = HashMap::new();
    let mut cumulative_usage: Option<TokenUsageBreakdown> = None;
    let mut summed_usage = TokenUsageBreakdown::default();
    let mut has_summed_usage = false;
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
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();

        match event_type.as_str() {
            "session_meta" => {
                if let Some(payload) = val.get("payload") {
                    if let Some(id) = payload.get("id").and_then(Value::as_str) {
                        if !id.trim().is_empty() {
                            trace.session_id = id.trim().to_string();
                        }
                    }
                    if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                        record_cwd(&mut trace, &mut current_cwd, cwd);
                    }
                    if let Some(model) = payload.get("model").and_then(Value::as_str) {
                        set_model(&mut trace, model);
                    }
                }
            }
            "turn_context" => {
                if let Some(payload) = val.get("payload") {
                    if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                        record_cwd(&mut trace, &mut current_cwd, cwd);
                    }
                    if let Some(model) = payload.get("model").and_then(Value::as_str) {
                        set_model(&mut trace, model);
                    }
                }
            }
            "event_msg" => {
                if let Some(payload) = val.get("payload") {
                    let ptype = payload
                        .get("type")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_ascii_lowercase();
                    if ptype == "user_message" {
                        trace.prompts += 1;
                    } else if ptype == "token_count" {
                        if let Some(total) = payload
                            .get("info")
                            .and_then(|i| i.get("total_token_usage"))
                            .and_then(parse_codex_usage_obj)
                        {
                            let reqs = cumulative_usage.as_ref().map(|u| u.requests + 1).unwrap_or(1);
                            let mut next = total;
                            next.requests = reqs;
                            cumulative_usage = Some(next);
                        } else if let Some(last) = payload
                            .get("info")
                            .and_then(|i| i.get("last_token_usage"))
                            .and_then(parse_codex_usage_obj)
                        {
                            summed_usage.merge(&last);
                            has_summed_usage = true;
                        }
                    }
                }
            }
            "response_item" => {
                if let Some(payload) = val.get("payload") {
                    handle_response_item(
                        payload,
                        current_cwd.as_deref(),
                        &mut pending_by_call_id,
                        &mut trace,
                    );
                }
            }
            "item.completed" => {
                if let Some(item) = val.get("item") {
                    handle_completed_item(item, current_cwd.as_deref(), &mut trace);
                }
            }
            "turn.completed" => {
                if let Some(u) = val.get("usage").and_then(parse_codex_usage_obj) {
                    summed_usage.merge(&u);
                    has_summed_usage = true;
                }
            }
            _ => {
                if let Some(model) = val.get("model").and_then(Value::as_str) {
                    set_model(&mut trace, model);
                }
                if let Some(u) = val.get("usage").and_then(parse_codex_usage_obj) {
                    summed_usage.merge(&u);
                    has_summed_usage = true;
                }
            }
        }
    }

    let mut final_usage = cumulative_usage.or(if has_summed_usage {
        Some(summed_usage)
    } else {
        None
    });
    if let Some(ref mut u) = final_usage {
        if u.model.is_none() {
            u.model = trace.model.clone();
        }
    }
    trace.usage = final_usage;
    Ok(trace)
}

fn record_cwd(trace: &mut SessionTrace, current_cwd: &mut Option<String>, cwd: &str) {
    let trimmed = cwd.trim();
    if trimmed.is_empty() {
        return;
    }
    push_unique(&mut trace.cwds, trimmed);
    if trace.repo_root.is_none() {
        trace.repo_root = Some(PathBuf::from(trimmed));
    }
    *current_cwd = Some(trimmed.to_string());
}

fn set_model(trace: &mut SessionTrace, model: &str) {
    let trimmed = model.trim();
    if !trimmed.is_empty() {
        trace.model = Some(trimmed.to_string());
    }
}

fn handle_response_item(
    payload: &Value,
    current_cwd: Option<&str>,
    pending_by_call_id: &mut HashMap<String, usize>,
    trace: &mut SessionTrace,
) {
    let ptype = payload
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    match ptype.as_str() {
        "function_call" | "custom_tool_call" | "local_shell_call" => {
            let name = payload
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or(if ptype == "local_shell_call" {
                    "local_shell"
                } else {
                    ""
                })
                .trim()
                .to_string();
            if name.is_empty() {
                return;
            }
            let raw_args = payload
                .get("arguments")
                .or_else(|| payload.get("input"))
                .or_else(|| payload.get("action"))
                .unwrap_or(&Value::Null);
            let parsed_args = parse_arguments_value(raw_args);
            let mut file_paths = extract_file_paths_from_args(&parsed_args);
            if name.eq_ignore_ascii_case("apply_patch") {
                if let Some(patch_str) = raw_args
                    .as_str()
                    .or_else(|| parsed_args.get("patch").and_then(Value::as_str))
                    .or_else(|| parsed_args.get("input").and_then(Value::as_str))
                {
                    for p in extract_apply_patch_paths(patch_str) {
                        push_unique(&mut file_paths, &p);
                    }
                }
            }

            let command = extract_command_from_args(&parsed_args).or_else(|| {
                parsed_args
                    .get("command")
                    .and_then(Value::as_array)
                    .map(|arr| {
                        arr.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join(" ")
                    })
                    .filter(|s| !s.is_empty())
            });

            let call = NormalizedToolCall {
                name: name.clone(),
                canonical_kind: canonicalize_tool_name(&name),
                args_summary: summarize_args(&parsed_args, 240),
                command,
                file_paths,
                output_text: None,
                exit_code: None,
                is_error: false,
                cwd: parsed_args
                    .get("workdir")
                    .or_else(|| parsed_args.get("cwd"))
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .or_else(|| current_cwd.map(str::to_string)),
            };
            let idx = trace.tool_calls.len();
            trace.tool_calls.push(call);
            if let Some(cid) = payload.get("call_id").and_then(Value::as_str) {
                pending_by_call_id.insert(cid.to_string(), idx);
            }
        }
        "function_call_output" | "custom_tool_call_output" => {
            let Some(cid) = payload.get("call_id").and_then(Value::as_str) else {
                return;
            };
            let Some(&idx) = pending_by_call_id.get(cid) else {
                return;
            };
            let Some(call) = trace.tool_calls.get_mut(idx) else {
                return;
            };
            let output_text = payload.get("output").and_then(|v| {
                v.as_str()
                    .map(str::to_string)
                    .or_else(|| (!v.is_null()).then(|| v.to_string()))
            });
            let parsed_exit = output_text
                .as_deref()
                .and_then(extract_exit_code_from_text);
            call.output_text = output_text;
            call.exit_code = parsed_exit;
            call.is_error = parsed_exit.is_some_and(|c| c != 0);
        }
        "message" => {
            if payload.get("role").and_then(Value::as_str) == Some("user") {
                trace.prompts += 1;
            }
        }
        _ => {}
    }
}

fn handle_completed_item(item: &Value, current_cwd: Option<&str>, trace: &mut SessionTrace) {
    let itype = item
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_ascii_lowercase();

    match itype.as_str() {
        "command_execution" => {
            let command = item
                .get("command")
                .and_then(Value::as_str)
                .map(str::to_string);
            let output = item
                .get("aggregated_output")
                .or_else(|| item.get("output"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let exit_code = item
                .get("exit_code")
                .and_then(Value::as_i64)
                .map(|c| c as i32);
            let status_err = item
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|s| s.eq_ignore_ascii_case("failed"));

            trace.tool_calls.push(NormalizedToolCall {
                name: "command_execution".to_string(),
                canonical_kind: CanonicalToolKind::Shell,
                args_summary: command.clone().unwrap_or_default(),
                command,
                file_paths: Vec::new(),
                output_text: output,
                exit_code,
                is_error: status_err || exit_code.is_some_and(|c| c != 0),
                cwd: current_cwd.map(str::to_string),
            });
        }
        "file_change" => {
            let mut file_paths = Vec::new();
            let mut has_add = false;
            if let Some(changes) = item.get("changes").and_then(Value::as_array) {
                for ch in changes {
                    if let Some(p) = ch.get("path").and_then(Value::as_str) {
                        push_unique(&mut file_paths, p);
                    }
                    if ch.get("kind").and_then(Value::as_str) == Some("add") {
                        has_add = true;
                    }
                }
            }
            let kind = if has_add && file_paths.len() == 1 {
                CanonicalToolKind::Write
            } else {
                CanonicalToolKind::Edit
            };
            trace.tool_calls.push(NormalizedToolCall {
                name: "file_change".to_string(),
                canonical_kind: kind,
                args_summary: file_paths.join(", "),
                command: None,
                file_paths,
                output_text: None,
                exit_code: None,
                is_error: item
                    .get("status")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.eq_ignore_ascii_case("failed")),
                cwd: current_cwd.map(str::to_string),
            });
        }
        "mcp_tool_call" => {
            let server = item
                .get("server")
                .and_then(Value::as_str)
                .unwrap_or("mcp")
                .trim();
            let tool = item
                .get("tool")
                .and_then(Value::as_str)
                .unwrap_or("call")
                .trim();
            let args = item.get("arguments").unwrap_or(&Value::Null);
            let error = item.get("error").filter(|v| !v.is_null());
            let output_text = error
                .map(|v| v.to_string())
                .or_else(|| item.get("result").filter(|v| !v.is_null()).map(|v| v.to_string()));
            trace.tool_calls.push(NormalizedToolCall {
                name: format!("mcp__{server}__{tool}"),
                canonical_kind: CanonicalToolKind::Mcp(server.to_string()),
                args_summary: summarize_args(args, 240),
                command: None,
                file_paths: extract_file_paths_from_args(args),
                output_text,
                exit_code: None,
                is_error: error.is_some(),
                cwd: current_cwd.map(str::to_string),
            });
        }
        _ => {}
    }
}

fn parse_arguments_value(raw: &Value) -> Value {
    if let Some(s) = raw.as_str() {
        serde_json::from_str::<Value>(s).unwrap_or_else(|_| Value::String(s.to_string()))
    } else {
        raw.clone()
    }
}

fn parse_codex_usage_obj(val: &Value) -> Option<TokenUsageBreakdown> {
    let obj = val.as_object()?;
    let input_tokens = obj.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
    let cache_read_input_tokens = obj
        .get("cached_input_tokens")
        .or_else(|| obj.get("cache_read_input_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = obj
        .get("output_tokens")
        .and_then(Value::as_u64)
        .unwrap_or(0);

    if input_tokens == 0 && cache_read_input_tokens == 0 && output_tokens == 0 {
        return None;
    }

    Some(TokenUsageBreakdown {
        input_tokens,
        cache_read_input_tokens,
        cache_creation_5m_input_tokens: 0,
        cache_creation_1h_input_tokens: 0,
        output_tokens,
        requests: 1,
        model: None,
    })
}
