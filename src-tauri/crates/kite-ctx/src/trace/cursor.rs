//! Cursor JSONL and hook-recorded event trace reader.

use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};

use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_command_from_args, extract_exit_code_from_text,
    extract_file_paths_from_args, push_unique, session_id_from_path, summarize_args, AgentHost,
    CanonicalToolKind, NormalizedToolCall, SessionTrace,
};
use crate::Result;

/// Parse a Cursor `.jsonl` or hook-recorded event log into a [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut trace = SessionTrace::empty(AgentHost::Cursor, session_id_from_path(path));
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

        if let Some(sid) = val
            .get("conversation_id")
            .or_else(|| val.get("session_id"))
            .or_else(|| val.get("sessionId"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            trace.session_id = sid.trim().to_string();
        }

        if let Some(cwd) = val.get("cwd").and_then(Value::as_str) {
            record_cwd(&mut trace, &mut current_cwd, cwd);
        } else if let Some(roots) = val.get("workspace_roots").and_then(Value::as_array) {
            if let Some(first) = roots.first().and_then(Value::as_str) {
                record_cwd(&mut trace, &mut current_cwd, first);
            }
        }

        if let Some(model) = val
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            trace.model.get_or_insert_with(|| model.trim().to_string());
        }

        let event = val
            .get("hook_event_name")
            .or_else(|| val.get("event"))
            .or_else(|| val.get("type"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_lowercase();

        match event.as_str() {
            "sessionstart" | "session_start" => {
                // Metadata already captured above.
            }
            "beforesubmitprompt" | "userpromptsubmit" | "user_prompt_submit" | "prompt" => {
                trace.prompts += 1;
            }
            "posttooluse" | "post_tool_use" | "tool_use" => {
                let name = val
                    .get("tool_name")
                    .or_else(|| val.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if name.is_empty() {
                    continue;
                }
                let input = val
                    .get("tool_input")
                    .or_else(|| val.get("input"))
                    .or_else(|| val.get("args"))
                    .unwrap_or(&Value::Null);
                let output_text = val
                    .get("tool_output")
                    .or_else(|| val.get("output"))
                    .and_then(|v| {
                        v.as_str()
                            .map(str::to_string)
                            .or_else(|| (!v.is_null()).then(|| v.to_string()))
                    });
                let exit_code = val
                    .get("exit_code")
                    .or_else(|| val.get("exitCode"))
                    .and_then(Value::as_i64)
                    .map(|c| c as i32)
                    .or_else(|| output_text.as_deref().and_then(extract_exit_code_from_text));
                let is_error = val
                    .get("is_error")
                    .and_then(Value::as_bool)
                    .unwrap_or(false)
                    || val.get("error").is_some_and(|e| !e.is_null())
                    || exit_code.is_some_and(|c| c != 0);

                trace.tool_calls.push(NormalizedToolCall {
                    name: name.clone(),
                    canonical_kind: canonicalize_tool_name(&name),
                    args_summary: summarize_args(input, 240),
                    command: extract_command_from_args(input),
                    file_paths: extract_file_paths_from_args(input),
                    output_text,
                    exit_code,
                    is_error,
                    cwd: current_cwd.clone(),
                });
            }
            "aftershellexecution" | "after_shell_execution" | "shell" => {
                let command = val
                    .get("command")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let output_text = val
                    .get("output")
                    .or_else(|| val.get("stdout"))
                    .and_then(|v| {
                        v.as_str()
                            .map(str::to_string)
                            .or_else(|| (!v.is_null()).then(|| v.to_string()))
                    });
                let exit_code = val
                    .get("exit_code")
                    .or_else(|| val.get("exitCode"))
                    .and_then(Value::as_i64)
                    .map(|c| c as i32)
                    .or_else(|| output_text.as_deref().and_then(extract_exit_code_from_text));

                trace.tool_calls.push(NormalizedToolCall {
                    name: "afterShellExecution".to_string(),
                    canonical_kind: CanonicalToolKind::Shell,
                    args_summary: command.clone().unwrap_or_default(),
                    command,
                    file_paths: Vec::new(),
                    output_text,
                    exit_code,
                    is_error: exit_code.is_some_and(|c| c != 0),
                    cwd: current_cwd.clone(),
                });
            }
            _ => {
                // Fallback for Cursor agent-transcripts role-based lines.
                let role = val
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if role == "user" {
                    trace.prompts += 1;
                } else if role == "assistant" {
                    if let Some(blocks) = val
                        .get("message")
                        .and_then(|m| m.get("content"))
                        .or_else(|| val.get("content"))
                        .and_then(Value::as_array)
                    {
                        for block in blocks {
                            if block.get("type").and_then(Value::as_str) == Some("tool_use") {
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
                                trace.tool_calls.push(NormalizedToolCall {
                                    name: name.clone(),
                                    canonical_kind: canonicalize_tool_name(&name),
                                    args_summary: summarize_args(input, 240),
                                    command: extract_command_from_args(input),
                                    file_paths: extract_file_paths_from_args(input),
                                    output_text: None,
                                    exit_code: None,
                                    is_error: false,
                                    cwd: current_cwd.clone(),
                                });
                            }
                        }
                    }
                }
            }
        }
    }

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
