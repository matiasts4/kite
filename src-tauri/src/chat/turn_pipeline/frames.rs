use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::acp::{
    classify_tool_metadata, extract_subagent_meta, extract_swarm_meta, merge_subagent_meta,
    merge_swarm_meta, response_indicates_failure, SubagentMeta, SwarmMeta,
};
use crate::chat::session::ApprovalDecision;

use super::*;

pub(super) fn reverse_request(frame: &Value) -> Option<ProviderTurnEvent> {
    if frame.get("type").and_then(Value::as_str) == Some("control_request") {
        let subtype = frame.pointer("/request/subtype").and_then(Value::as_str)?;
        return match subtype {
            "can_use_tool" | "elicitation" | "hook_callback" => Some(approval_event(frame)),
            _ => None,
        };
    }
    let method = frame.get("method").and_then(Value::as_str)?;
    match method {
        "x.ai/ask_user_question"
        | "_x.ai/ask_user_question"
        | "AskUserQuestion"
        | "cursor/ask_question"
        | "item/tool/requestUserInput" => Some(ProviderTurnEvent::UserInputRequested {
            request: user_input_from(frame),
        }),
        "x.ai/exit_plan_mode" | "_x.ai/exit_plan_mode" | "cursor/create_plan" => Some(plan_event(
            method,
            frame.get("params").unwrap_or(frame),
        )),
        "session/request_permission"
        | "permission/request"
        | "item/commandExecution/requestApproval"
        | "item/fileChange/requestApproval"
        | "execCommandApproval"
        | "applyPatchApproval"
        | "mcpServer/elicitation/request"
        | "elicitation/create" => Some(approval_event(frame)),
        _ => None,
    }
}

pub(super) fn user_input_from(frame: &Value) -> UserInputRequest {
    let params = frame.get("params").unwrap_or(frame);
    let request_id = params
        .get("id")
        .or_else(|| frame.get("request_id"))
        .or_else(|| frame.get("id"))
        .and_then(|v| {
            v.as_str()
                .map(str::to_string)
                .or_else(|| v.as_i64().map(|n| n.to_string()))
                .or_else(|| v.as_u64().map(|n| n.to_string()))
        })
        .unwrap_or_else(|| "question".to_string());
    let rows = params
        .get("questions")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_else(|| vec![params.clone()]);
    let questions = rows
        .iter()
        .enumerate()
        .map(|(index, row)| UserQuestion {
            id: row
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("q{index}")),
            header: row
                .get("header")
                .or_else(|| row.get("question"))
                .and_then(Value::as_str)
                .unwrap_or("Question")
                .to_string(),
            options: row
                .get("options")
                .and_then(Value::as_array)
                .map(|options| {
                    options
                        .iter()
                        .filter_map(|option| {
                            option
                                .as_str()
                                .or_else(|| option.get("label").and_then(Value::as_str))
                                .map(str::to_string)
                        })
                        .collect()
                })
                .unwrap_or_default(),
            allow_custom_answer: row
                .get("allowCustomAnswer")
                .and_then(Value::as_bool)
                .unwrap_or(true),
            allow_attachments: row
                .get("allowAttachments")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            multi_select: row.get("multiSelect").and_then(Value::as_bool).unwrap_or(false),
        })
        .collect();
    UserInputRequest {
        request_id,
        questions,
    }
}

pub(super) fn approval_event(frame: &Value) -> ProviderTurnEvent {
    let params = frame
        .get("params")
        .or_else(|| frame.get("request"))
        .unwrap_or(frame);
    let raw_id = params
        .get("id")
        .or_else(|| frame.get("request_id"))
        .or_else(|| frame.get("id"));
    let (request_id, rpc_id_is_string) = match raw_id {
        Some(Value::String(s)) if !s.trim().is_empty() => (s.clone(), true),
        Some(Value::Number(n)) => (n.to_string(), false),
        _ => ("approval".to_string(), true),
    };
    let tool_call = params.get("toolCall").or_else(|| params.get("tool_call"));
    let fallback_kind = tool_call
        .and_then(|tc| tc.get("kind"))
        .and_then(Value::as_str)
        .map(str::trim)
        .map(|k| match k.to_ascii_lowercase().as_str() {
            "execute" | "command" => "bash",
            "edit" | "write" => "edit_file",
            _ => k,
        });
    let tool_name = params
        .get("toolName")
        .or_else(|| params.get("tool_name"))
        .or_else(|| tool_call.and_then(|tc| tc.get("name")))
        .or_else(|| tool_call.and_then(|tc| tc.get("toolName")))
        .or_else(|| tool_call.and_then(|tc| tc.get("tool_name")))
        .or_else(|| tool_call.and_then(|tc| tc.get("tool")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(fallback_kind)
        .unwrap_or("tool")
        .to_string();

    let raw_input = tool_call
        .and_then(|tc| {
            tc.get("rawInput")
                .or_else(|| tc.get("args"))
                .or_else(|| tc.get("input"))
                .or_else(|| tc.get("parameters"))
        })
        .or_else(|| {
            params
                .get("rawInput")
                .or_else(|| params.get("args"))
                .or_else(|| params.get("input"))
                .or_else(|| params.get("parameters"))
        })
        .cloned()
        .unwrap_or(Value::Null);

    let (tool_kind, _server, classified_title, command, file_path, _, _) =
        classify_tool_metadata(&tool_name, &raw_input);

    let title = params
        .get("title")
        .or_else(|| tool_call.and_then(|tc| tc.get("title")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if !classified_title.is_empty() && classified_title != tool_name {
                classified_title
            } else {
                "Approval requested".to_string()
            }
        });

    let detail = command
        .clone()
        .or_else(|| file_path.clone())
        .or_else(|| Some(title.clone()));
    let risk = match tool_kind.as_str() {
        "commandExecution" => Some("command".to_string()),
        "fileChange" => Some("fileChange".to_string()),
        "mcpToolCall" => Some("externalWrite".to_string()),
        _ => Some("tool".to_string()),
    };

    let options = params
        .get("options")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| {
                    let option_id = item
                        .get("optionId")
                        .or_else(|| item.get("id"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?
                        .to_string();
                    Some(crate::acp::AcpApprovalOption {
                        option_id,
                        name: item
                            .get("name")
                            .or_else(|| item.get("label"))
                            .and_then(Value::as_str)
                            .map(str::to_string),
                        kind: item
                            .get("kind")
                            .and_then(Value::as_str)
                            .map(str::to_string),
                    })
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();

    ProviderTurnEvent::ApprovalRequested {
        request_id,
        rpc_id_is_string,
        tool_name,
        title,
        detail,
        command,
        path: file_path,
        risk,
        parameters: raw_input,
        options,
    }
}

pub(super) fn plan_event(kind: &str, update: &Value) -> ProviderTurnEvent {
    let task_list = crate::acp::extract_task_list_from_plan_frame(kind, update);
    let body = task_list
        .as_ref()
        .map(crate::acp::format_task_list_markdown)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            update
                .get("plan")
                .or_else(|| update.get("body"))
                .or_else(|| update.get("delta"))
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .or_else(|| {
            update.get("plan").and_then(Value::as_array).map(|steps| {
                steps
                    .iter()
                    .filter_map(|step| {
                        let text = step.get("step").and_then(Value::as_str)?.trim();
                        if text.is_empty() {
                            return None;
                        }
                        let st = step
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("pending");
                        Some(format!("- [{st}] {text}"))
                    })
                    .collect::<Vec<_>>()
                    .join("\n")
            })
        })
        .unwrap_or_default();
    ProviderTurnEvent::PlanUpdated {
        title: update
            .get("title")
            .or_else(|| update.get("explanation"))
            .or_else(|| update.get("step"))
            .and_then(Value::as_str)
            .unwrap_or(if task_list.is_some() { "Tasks" } else { "Plan" })
            .to_string(),
        status: update
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or(if task_list.is_some() {
                "completed"
            } else {
                "proposed"
            })
            .to_string(),
        body,
        task_list,
    }
}

pub(super) fn text_delta(update: &Value) -> Vec<ProviderTurnEvent> {
    let text = update
        .get("text")
        .or_else(|| update.pointer("/content/text"))
        .or_else(|| update.pointer("/delta/text"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if text.is_empty() {
        Vec::new()
    } else {
        vec![ProviderTurnEvent::MessageDelta {
            text: text.to_string(),
        }]
    }
}

pub(super) fn reasoning_delta(update: &Value) -> Vec<ProviderTurnEvent> {
    let text = update
        .get("thinking")
        .or_else(|| update.get("text"))
        .or_else(|| update.get("delta"))
        .or_else(|| update.pointer("/delta/thinking"))
        .or_else(|| update.pointer("/delta/text"))
        .or_else(|| update.pointer("/content/text"))
        .and_then(Value::as_str)
        .unwrap_or("");
    if text.is_empty() {
        Vec::new()
    } else {
        vec![ProviderTurnEvent::ReasoningDelta {
            text: text.to_string(),
        }]
    }
}

pub(super) fn usage_events(update: &Value, frame: &Value) -> Vec<ProviderTurnEvent> {
    let billing_only = update.get("billingOnly").and_then(Value::as_bool) == Some(true);
    let usage = update
        .pointer("/tokenUsage/total")
        .or_else(|| update.get("tokenUsage"))
        .or_else(|| update.get("usage"))
        .or_else(|| update.pointer("/message/usage"))
        .or_else(|| update.pointer("/part/tokens"))
        .or_else(|| frame.get("usage"))
        .or_else(|| frame.pointer("/message/usage"))
        .unwrap_or(update);
    let input_tokens = usage
        .get("inputTokens")
        .or_else(|| usage.get("input_tokens"))
        .or_else(|| usage.get("input"))
        .or_else(|| usage.get("used"))
        .and_then(Value::as_i64);
    let output_tokens = usage
        .get("outputTokens")
        .or_else(|| usage.get("output_tokens"))
        .or_else(|| usage.get("output"))
        .and_then(Value::as_i64);
    if input_tokens.is_none() && output_tokens.is_none() {
        return Vec::new();
    }
    let cached_input_tokens = usage
        .get("cachedReadTokens")
        .or_else(|| usage.get("cachedInputTokens"))
        .or_else(|| usage.get("cached_input_tokens"))
        .or_else(|| usage.get("cache_read_input_tokens"))
        .or_else(|| usage.pointer("/cache/read"))
        .and_then(Value::as_i64);
    let context_window_tokens = usage
        .get("contextWindowTokens")
        .or_else(|| usage.get("context_window_tokens"))
        .or_else(|| usage.get("modelContextWindow"))
        .or_else(|| usage.get("size"))
        .or_else(|| update.pointer("/tokenUsage/modelContextWindow"))
        .or_else(|| update.get("modelContextWindow"))
        .or_else(|| update.get("size"))
        .and_then(Value::as_i64);
    let duration_seconds = usage
        .get("durationSeconds")
        .or_else(|| usage.get("duration_seconds"))
        .and_then(Value::as_f64)
        .or_else(|| {
            usage
                .get("elapsed_ms")
                .or_else(|| update.get("elapsed_ms"))
                .and_then(Value::as_f64)
                .map(|ms| ms / 1000.0)
        });
    let now_ms = crate::chat::utils::now_ms();
    let context_usage = if billing_only {
        None
    } else if update.pointer("/tokenUsage/last").is_some() {
        parse_codex_context_usage(update, now_ms)
    } else if update.get("sessionUpdate").and_then(Value::as_str) == Some("usage_update")
        && (update.get("used").is_some() || usage.get("used").is_some())
    {
        parse_acp_usage_update(update, now_ms)
    } else if update.pointer("/message/usage").is_some() {
        parse_claude_assistant_usage(update, now_ms)
    } else if frame.pointer("/message/usage").is_some() {
        parse_claude_assistant_usage(frame, now_ms)
    } else if let Some(in_tok) = input_tokens.filter(|&v| v > 0) {
        let cache_creation = usage
            .get("cache_creation_input_tokens")
            .or_else(|| usage.get("cacheCreationInputTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let cache_read = usage
            .get("cache_read_input_tokens")
            .or_else(|| usage.get("cacheReadInputTokens"))
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let window = context_window_tokens
            .filter(|&w| w > 0)
            .map(|tokens| ContextUsageWindow {
                tokens: tokens as u64,
                captured_at: now_ms,
            });
        Some(ContextUsageFacts {
            window,
            used: Some(ContextUsageUsed::Estimate {
                usage: ContextTokenEstimate {
                    input_tokens: in_tok as u64,
                    cache_creation_input_tokens: cache_creation,
                    cache_read_input_tokens: cache_read,
                    output_tokens: output_tokens.filter(|&v| v > 0).unwrap_or(0) as u64,
                },
                captured_at: now_ms,
            }),
        })
    } else {
        None
    };
    vec![ProviderTurnEvent::UsageUpdated {
        usage: usage_from_provider_with_context(
            input_tokens.unwrap_or(0),
            output_tokens.unwrap_or(0),
            cached_input_tokens,
            context_window_tokens,
            duration_seconds,
            context_usage,
            billing_only,
        ),
    }]
}

pub(super) fn explicit_tool_id(update: &Value) -> Option<String> {
    let src = update
        .get("part")
        .or_else(|| update.get("item"))
        .unwrap_or(update);
    for candidate in [
        src.get("toolCallId"),
        src.get("tool_call_id"),
        src.get("callID"),
        src.get("callId"),
        src.get("itemId"),
        src.get("item_id"),
        src.get("id"),
        update.get("toolCallId"),
        update.get("tool_call_id"),
        update.get("callID"),
        update.get("callId"),
        update.get("itemId"),
        update.get("item_id"),
        update.get("id"),
    ] {
        if let Some(id) = candidate
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(id.to_string());
        }
    }
    if let Some(idx) = src
        .get("step_index")
        .or_else(|| update.get("step_index"))
        .and_then(Value::as_i64)
    {
        return Some(format!("step-{idx}"));
    }
    None
}

pub(super) fn string_field(value: &Value, names: &[&str]) -> Option<String> {
    for name in names {
        if let Some(text) = value.get(*name).and_then(Value::as_str) {
            if !text.is_empty() {
                return Some(text.to_string());
            }
        }
    }
    None
}

pub(super) fn bounded(text: &str, max: usize) -> String {
    let trimmed = text.trim();
    if trimmed.chars().count() <= max {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max.saturating_sub(3)).collect();
    out.push_str("...");
    out
}

pub fn effort_option(options: &Value, effort: Option<&str>) -> Value {
    let mut rows: Vec<Value> = options
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|row| row.get("id").and_then(Value::as_str) != Some("effort"))
        .collect();
    if let Some(effort) = effort.map(str::trim).filter(|value| !value.is_empty()) {
        rows.push(json!({ "id": "effort", "value": effort }));
    }
    Value::Array(rows)
}

pub fn hydrated_effort(thread: &Value) -> Option<String> {
    thread
        .get("effort")
        .and_then(Value::as_str)
        .map(str::to_string)
        .filter(|value| !value.is_empty())
        .or_else(|| {
            thread
                .get("providerOptions")
                .and_then(Value::as_array)
                .and_then(|rows| {
                    rows.iter().find(|row| row.get("id").and_then(Value::as_str) == Some("effort"))
                })
                .and_then(|row| row.get("value").and_then(Value::as_str))
                .map(str::to_string)
                .filter(|value| !value.is_empty())
        })
}
