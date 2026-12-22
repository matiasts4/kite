//! Antigravity `transcript.jsonl` and `transcript_full.jsonl` trace reader.

use std::collections::{BTreeMap, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{
    canonicalize_tool_name, extract_command_from_args, extract_exit_code_from_text,
    extract_file_paths_from_args, push_unique, session_id_from_path, summarize_args, AgentHost,
    NormalizedToolCall, SessionTrace, TokenUsageBreakdown,
};
use crate::Result;

/// Incremental delta returned by [`read_incremental`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct AntigravityDelta {
    pub items: Vec<NormalizedToolCall>,
    pub next_offset: u64,
    pub last_step_index: i64,
}

#[derive(Debug, Clone)]
struct PendingCall {
    call_id: Option<String>,
    call: NormalizedToolCall,
}

/// Incrementally read new tool calls from `transcript_full.jsonl` starting at byte `offset`
/// and filtering out steps with `step_index <= after_step_index`.
///
/// When `final_turn` is `false`, an incomplete trailing line without a terminating `\n`
/// is left unconsumed so the caller resumes cleanly on the next invocation.
pub fn read_incremental(
    path: &Path,
    offset: u64,
    after_step_index: i64,
    final_turn: bool,
) -> Result<AntigravityDelta> {
    let mut file = File::open(path)?;
    let len = file.metadata()?.len();
    let effective_offset = if len < offset { 0 } else { offset };
    file.seek(SeekFrom::Start(effective_offset))?;

    let mut buf = Vec::new();
    file.read_to_end(&mut buf)?;

    if buf.is_empty() {
        return Ok(AntigravityDelta {
            items: Vec::new(),
            next_offset: effective_offset,
            last_step_index: after_step_index,
        });
    }

    let consumed_len = if final_turn || buf.ends_with(b"\n") {
        buf.len()
    } else {
        match buf.iter().rposition(|&b| b == b'\n') {
            Some(pos) => pos + 1,
            None => {
                return Ok(AntigravityDelta {
                    items: Vec::new(),
                    next_offset: effective_offset,
                    last_step_index: after_step_index,
                });
            }
        }
    };

    let text = String::from_utf8_lossy(&buf[..consumed_len]);
    let mut items = Vec::new();
    let mut pending: VecDeque<PendingCall> = VecDeque::new();
    let mut last_step_index = after_step_index;

    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || !trimmed.starts_with('{') {
            continue;
        }
        let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };

        if let Some(step_idx) = extract_step_index(&val) {
            if step_idx <= after_step_index {
                continue;
            }
            if step_idx > last_step_index {
                last_step_index = step_idx;
            }
        }

        let step_type = val
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();

        if matches!(step_type.as_str(), "RUNNING" | "FINISH" | "SYSTEM") {
            continue;
        }

        if step_type == "PLANNER_RESPONSE" {
            flush_pending(&mut pending, &mut items);
            enqueue_planner_calls(&val, &mut pending);
            continue;
        }

        if matches!(step_type.as_str(), "MODEL" | "GENERIC" | "TOOL_RESULT") {
            apply_result_step(&val, &mut pending, &mut items);
        }
    }

    flush_pending(&mut pending, &mut items);

    Ok(AntigravityDelta {
        items,
        next_offset: effective_offset + consumed_len as u64,
        last_step_index,
    })
}

/// Parse a full Antigravity `transcript.jsonl` or `transcript_full.jsonl` into [`SessionTrace`].
pub fn parse_session(path: &Path) -> Result<SessionTrace> {
    let file = File::open(path)?;
    let reader = BufReader::new(file);

    let mut session_id = infer_session_id_from_path(path);
    let mut trace = SessionTrace::empty(AgentHost::Antigravity, session_id.clone());
    let mut pending: VecDeque<PendingCall> = VecDeque::new();
    let mut usage = TokenUsageBreakdown::default();
    let mut has_usage = false;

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
            .get("session_id")
            .or_else(|| val.get("conversation_id"))
            .or_else(|| val.get("sessionId"))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            session_id = sid.trim().to_string();
            trace.session_id = session_id.clone();
        }

        if let Some(model) = val
            .get("model")
            .or_else(|| val.get("model_name"))
            .or_else(|| val.get("metadata").and_then(|m| m.get("model")))
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
        {
            let m = model.trim().to_string();
            if trace.model.is_none() {
                trace.model = Some(m.clone());
            }
            if usage.model.is_none() {
                usage.model = Some(m);
            }
        }

        for cwd_key in ["cwd", "workspace", "working_directory", "repo_root"] {
            if let Some(cwd) = val.get(cwd_key).and_then(Value::as_str) {
                push_unique(&mut trace.cwds, cwd);
                if trace.repo_root.is_none() && !cwd.trim().is_empty() {
                    trace.repo_root = Some(PathBuf::from(cwd.trim()));
                }
            }
        }

        if let Some(u) = extract_usage_from_step(&val) {
            usage.merge(&u);
            has_usage = true;
        }

        let step_type = val
            .get("type")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_ascii_uppercase();

        if matches!(step_type.as_str(), "RUNNING" | "FINISH" | "SYSTEM") {
            continue;
        }

        if matches!(step_type.as_str(), "USER_INPUT" | "USER") {
            trace.prompts += 1;
            continue;
        }

        if step_type == "PLANNER_RESPONSE" {
            flush_pending(&mut pending, &mut trace.tool_calls);
            enqueue_planner_calls(&val, &mut pending);
            for call in &pending {
                if let Some(cwd) = &call.call.cwd {
                    push_unique(&mut trace.cwds, cwd);
                    if trace.repo_root.is_none() {
                        trace.repo_root = Some(PathBuf::from(cwd));
                    }
                }
            }
            continue;
        }

        if matches!(step_type.as_str(), "MODEL" | "GENERIC" | "TOOL_RESULT") {
            apply_result_step(&val, &mut pending, &mut trace.tool_calls);
        }
    }

    flush_pending(&mut pending, &mut trace.tool_calls);

    // Populate tool_catalog from observed tool calls and any discovered MCP tool schemas.
    for call in &trace.tool_calls {
        let name = call.name.trim();
        if !name.is_empty() {
            trace.tool_catalog.entry(name.to_string()).or_default();
        }
    }
    if let Some(mcp_dir) = infer_antigravity_mcp_dir(path) {
        for (tool_name, desc) in discover_mcp_tool_catalog(&mcp_dir) {
            trace
                .tool_catalog
                .entry(tool_name)
                .and_modify(|existing| {
                    if existing.is_empty() && !desc.is_empty() {
                        *existing = desc.clone();
                    }
                })
                .or_insert(desc);
        }
    }

    if has_usage {
        trace.usage = Some(usage);
    }
    Ok(trace)
}

const MAX_MCP_SERVERS: usize = 64;
const MAX_MCP_TOOLS_PER_SERVER: usize = 256;
const MAX_MCP_SCHEMA_BYTES: u64 = 64 * 1024;
const MAX_MCP_DESC_CHARS: usize = 160;

/// Discover MCP tool names and compact descriptions from an Antigravity `mcp/<server>/*.json`
/// schema directory using bounded reads.
pub fn discover_mcp_tool_catalog(mcp_dir: &Path) -> BTreeMap<String, String> {
    let mut catalog = BTreeMap::new();
    let Ok(server_entries) = std::fs::read_dir(mcp_dir) else {
        return catalog;
    };
    let mut server_dirs: Vec<PathBuf> = server_entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    server_dirs.sort();
    server_dirs.truncate(MAX_MCP_SERVERS);

    for server_dir in server_dirs {
        let Ok(tool_entries) = std::fs::read_dir(&server_dir) else {
            continue;
        };
        let mut json_files: Vec<PathBuf> = tool_entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.extension()
                        .and_then(|e| e.to_str())
                        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
            })
            .collect();
        json_files.sort();
        json_files.truncate(MAX_MCP_TOOLS_PER_SERVER);

        for file in json_files {
            let Some(stem) = file.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if stem.eq_ignore_ascii_case("instructions") {
                continue;
            }
            let Ok(meta) = std::fs::metadata(&file) else {
                continue;
            };
            if meta.len() > MAX_MCP_SCHEMA_BYTES {
                continue;
            }
            let Ok(raw) = std::fs::read_to_string(&file) else {
                continue;
            };
            let Ok(val) = serde_json::from_str::<Value>(&raw) else {
                continue;
            };
            let name = val
                .get("name")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(stem)
                .to_string();
            let desc = val
                .get("description")
                .and_then(Value::as_str)
                .map(|s| {
                    let line = s.lines().next().unwrap_or("").trim();
                    let truncated: String = line.chars().take(MAX_MCP_DESC_CHARS).collect();
                    truncated
                })
                .unwrap_or_default();
            catalog
                .entry(name)
                .and_modify(|existing: &mut String| {
                    if existing.is_empty() && !desc.is_empty() {
                        *existing = desc.clone();
                    }
                })
                .or_insert(desc);
        }
    }

    catalog
}

fn infer_antigravity_mcp_dir(transcript_path: &Path) -> Option<PathBuf> {
    for anc in transcript_path.ancestors() {
        let name = anc.file_name().and_then(|n| n.to_str())?;
        if matches!(name, "antigravity-cli" | "antigravity") {
            let mcp = anc.join("mcp");
            if mcp.is_dir() {
                return Some(mcp);
            }
        }
    }
    None
}

fn infer_session_id_from_path(path: &Path) -> String {
    // Typical layout: .../<session_id>/.system_generated/logs/transcript.jsonl
    if let Some(logs_dir) = path.parent() {
        if logs_dir.file_name().and_then(|n| n.to_str()) == Some("logs") {
            if let Some(sys_dir) = logs_dir.parent() {
                if sys_dir.file_name().and_then(|n| n.to_str()) == Some(".system_generated") {
                    if let Some(session_dir) = sys_dir.parent() {
                        if let Some(name) = session_dir.file_name().and_then(|n| n.to_str()) {
                            if !name.is_empty() {
                                return name.to_string();
                            }
                        }
                    }
                }
            }
        }
    }
    session_id_from_path(path)
}

fn extract_step_index(val: &Value) -> Option<i64> {
    val.get("step_index")
        .or_else(|| val.get("stepIndex"))
        .and_then(Value::as_i64)
}

fn enqueue_planner_calls(val: &Value, pending: &mut VecDeque<PendingCall>) {
    let Some(calls) = val.get("tool_calls").and_then(Value::as_array) else {
        return;
    };
    let step_cwd = val
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    for call in calls {
        let name = call
            .get("name")
            .or_else(|| call.get("tool"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        if name.is_empty() {
            continue;
        }
        let args = call
            .get("args")
            .or_else(|| call.get("arguments"))
            .or_else(|| call.get("input"))
            .unwrap_or(&Value::Null);
        let call_id = call
            .get("id")
            .or_else(|| call.get("call_id"))
            .or_else(|| call.get("tool_call_id"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let cwd = args
            .get("Cwd")
            .or_else(|| args.get("cwd"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| step_cwd.clone());

        pending.push_back(PendingCall {
            call_id,
            call: NormalizedToolCall {
                name: name.clone(),
                canonical_kind: canonicalize_tool_name(&name),
                args_summary: summarize_args(args, 240),
                command: extract_command_from_args(args),
                file_paths: extract_file_paths_from_args(args),
                output_text: None,
                exit_code: None,
                is_error: false,
                cwd,
            },
        });
    }
}

fn apply_result_step(
    val: &Value,
    pending: &mut VecDeque<PendingCall>,
    out: &mut Vec<NormalizedToolCall>,
) {
    let call_id = val
        .get("tool_call_id")
        .or_else(|| val.get("call_id"))
        .or_else(|| val.get("id"))
        .and_then(Value::as_str);

    let matched = if let Some(cid) = call_id {
        if let Some(pos) = pending
            .iter()
            .position(|p| p.call_id.as_deref() == Some(cid))
        {
            pending.remove(pos)
        } else {
            pending.pop_front()
        }
    } else {
        pending.pop_front()
    };

    let Some(mut item) = matched.map(|p| p.call) else {
        return;
    };

    let output = extract_step_output(val);
    let status = val
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_uppercase();
    let status_err = matches!(status.as_str(), "ERROR" | "INVALID" | "FAILED");

    let explicit_exit = val
        .get("exit_code")
        .or_else(|| val.get("exitCode"))
        .and_then(Value::as_i64)
        .map(|c| c as i32);
    let parsed_exit = explicit_exit.or_else(|| output.as_deref().and_then(extract_exit_code_from_text));
    let explicit_err = val
        .get("is_error")
        .or_else(|| val.get("isError"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    item.output_text = output;
    item.exit_code = parsed_exit;
    item.is_error = status_err || explicit_err || parsed_exit.is_some_and(|c| c != 0);
    out.push(item);
}

fn flush_pending(pending: &mut VecDeque<PendingCall>, out: &mut Vec<NormalizedToolCall>) {
    while let Some(p) = pending.pop_front() {
        out.push(p.call);
    }
}

fn extract_step_output(val: &Value) -> Option<String> {
    for key in ["content", "output", "result", "response", "error"] {
        if let Some(v) = val.get(key) {
            if let Some(s) = v.as_str() {
                if !s.is_empty() {
                    return Some(s.to_string());
                }
            } else if !v.is_null() {
                return Some(v.to_string());
            }
        }
    }
    None
}

fn extract_usage_from_step(val: &Value) -> Option<TokenUsageBreakdown> {
    let usage_obj = val
        .get("usage")
        .or_else(|| val.get("token_usage"))
        .or_else(|| val.get("metadata").and_then(|m| m.get("usage")))?;
    if !usage_obj.is_object() {
        return None;
    }

    let input_tokens = usage_obj
        .get("input_tokens")
        .or_else(|| usage_obj.get("prompt_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let cache_read_input_tokens = usage_obj
        .get("cache_read_tokens")
        .or_else(|| usage_obj.get("cache_read_input_tokens"))
        .or_else(|| usage_obj.get("cached_tokens"))
        .and_then(Value::as_u64)
        .unwrap_or(0);
    let output_tokens = usage_obj
        .get("output_tokens")
        .or_else(|| usage_obj.get("completion_tokens"))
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

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn parse_session_populates_tool_catalog_from_calls_and_mcp_schemas() {
        let tmp = TempDir::new().unwrap();
        let agy_cli = tmp.path().join(".gemini").join("antigravity-cli");
        let mcp_srv = agy_cli.join("mcp").join("kite-memory");
        let logs_dir = agy_cli
            .join("brain")
            .join("sess-cat-1")
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&mcp_srv).unwrap();
        std::fs::create_dir_all(&logs_dir).unwrap();

        std::fs::write(
            mcp_srv.join("mem_search.json"),
            r#"{"name":"mem_search","description":"Search project memory\nSecond line"}"#,
        )
        .unwrap();
        std::fs::write(
            mcp_srv.join("mem_unused.json"),
            r#"{"name":"mem_unused","description":"Unused MCP tool"}"#,
        )
        .unwrap();
        std::fs::write(
            mcp_srv.join("instructions.json"),
            r#"{"name":"instructions","description":"should be skipped"}"#,
        )
        .unwrap();

        let transcript = logs_dir.join("transcript.jsonl");
        std::fs::write(
            &transcript,
            concat!(
                "{\"step_index\":0,\"type\":\"USER_INPUT\",\"content\":\"hi\"}\n",
                "{\"step_index\":1,\"type\":\"PLANNER_RESPONSE\",\"tool_calls\":[{\"id\":\"c1\",\"name\":\"read_file\",\"args\":{\"Path\":\"a.rs\"}}]}\n",
                "{\"step_index\":2,\"type\":\"TOOL_RESULT\",\"tool_call_id\":\"c1\",\"output\":\"ok\"}\n"
            ),
        )
        .unwrap();

        let trace = parse_session(&transcript).unwrap();
        assert_eq!(trace.prompts, 1);
        assert!(trace.tool_catalog.contains_key("read_file"));
        assert_eq!(
            trace.tool_catalog.get("mem_search").map(String::as_str),
            Some("Search project memory")
        );
        assert_eq!(
            trace.tool_catalog.get("mem_unused").map(String::as_str),
            Some("Unused MCP tool")
        );
        assert!(!trace.tool_catalog.contains_key("instructions"));
    }
}
