use crate::chat::threads::{
    apply_derived_title_if_needed, chat_item, is_internal_dispatch_item, sanitize_chat_text, touch,
    upsert_item,
};
use crate::chat::utils::now_ms;
use crate::chat::{
    apply_launch_choices, archived_at_ms, cancel_turn, configure_thread, create_thread, history, live_turns,
    load_thread, parse_attachments, provider_models_for, provider_ok, read_turn_updates, recover_thread,
    release_staged_attachment, remove_thread, rename_thread, set_agent_model, set_agent_plan, set_pinned,
    stage_blob_attachment, stage_dropped_path, stage_dropped_paths, start_turn_with_display_prompt_and_user_id,
    SendBinding, ThreadEventLog,
};
use crate::persist::{agents, body, load_grid, persist, save_grid, threads};
use std::path::Path;
use serde_json::{json, Value};
use uuid::Uuid;

use super::threads_cmd::request_thread_id;

pub fn list_chat_provider_models(request: Option<Value>) -> Value {
    let req = body(&request);
    let provider = req.and_then(|r| r.get("provider")).and_then(|v| v.as_str()).unwrap_or("");
    let force_refresh = req.and_then(|r| r.get("forceRefresh")).and_then(|v| v.as_bool()).unwrap_or(false);
    let connection_id = req
        .and_then(|r| r.get("connectionId").or_else(|| r.get("connection_id")))
        .and_then(|v| v.as_str());
    provider_models_for(provider, connection_id, force_refresh)
}

pub fn list_chat_providers(_request: Option<Value>) -> Value {
    crate::chat::models::list_chat_providers_snapshot()
}

pub fn list_provider_agents(request: Option<Value>) -> Value {
    let req = body(&request);
    let provider = req.and_then(|r| r.get("provider")).and_then(|v| v.as_str()).unwrap_or("");
    json!({
        "provider": provider,
        "agents": crate::chat::models::provider_agents(provider),
    })
}

pub fn list_live_chat_runs(_request: Option<Value>) -> Vec<Value> {
    // Snapshot active runs under live_turns lock, then drop live_turns BEFORE acquiring threads
    let active_runs: Vec<(String, Option<String>, Option<String>, i64, u64)> = {
        let live = live_turns().lock().unwrap();
        let mut list = Vec::new();
        for (run_id, run) in &live.runs {
            if run.finished {
                continue;
            }
            let thread_id = live
                .by_thread
                .iter()
                .find(|(_, id)| id.as_str() == run_id.as_str())
                .map(|(t, _)| t.clone());
            let line = run
                .assistant_text
                .lines()
                .last()
                .map(|s| s.chars().take(240).collect::<String>());
            list.push((
                run_id.clone(),
                thread_id,
                line,
                run.started_at_ms,
                run.next_sequence,
            ));
        }
        list
    };

    let items = threads().lock().unwrap();
    let mut active = Vec::new();
    for (run_id, thread_id, line, started_at_ms, next_sequence) in active_runs {
        let thread = thread_id
            .as_deref()
            .and_then(|tid| items.iter().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(tid)));

        let tid = thread_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        let profile_id = thread
            .and_then(|t| t.get("profileId").and_then(|v| v.as_str()))
            .map(|s| s.to_string());
        let workspace_id = thread
            .and_then(|t| t.get("workspaceId").and_then(|v| v.as_str()))
            .map(|s| s.to_string());
        let provider = thread
            .and_then(|t| t.get("provider").and_then(|v| v.as_str()))
            .unwrap_or("antigravity")
            .to_string();
        let title = thread
            .and_then(|t| t.get("title").and_then(|v| v.as_str()))
            .unwrap_or("Chat")
            .to_string();
        let needs_you = thread
            .map(|t| t.get("pendingApproval").is_some() && !t["pendingApproval"].is_null())
            .unwrap_or(false);
        let parent_thread_id = thread
            .and_then(|t| t.get("parentThreadId").and_then(|v| v.as_str()))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let started_by_agent = thread
            .and_then(|t| t.get("startedByAgent").and_then(|v| v.as_bool()))
            .unwrap_or(false);
        let side_chat = thread
            .and_then(|t| t.get("sideChat").and_then(|v| v.as_bool()))
            .unwrap_or(false);

        active.push(json!({
            "runId": run_id,
            "threadId": tid,
            "profileId": profile_id,
            "workspaceId": workspace_id,
            "provider": provider,
            "title": title,
            "needsYou": needs_you,
            "parentThreadId": parent_thread_id,
            "startedByAgent": started_by_agent,
            "sideChat": side_chat,
            "startedAtUnixMs": started_at_ms,
            "nextSequence": next_sequence,
            "line": line
        }));
    }
    active
}

pub fn get_chat_session_status(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = match req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()) {
        Some(id) if !id.trim().is_empty() => id.trim(),
        _ => return json!({ "error": "threadId is required" }),
    };

    let session_status = crate::chat::runtime::session_manager()
        .lock()
        .unwrap()
        .status(thread_id);

    if let Some(record) = session_status {
        json!({
            "threadId": thread_id,
            "state": record.state.as_str(),
            "mode": record.mode.as_str(),
            "isWarm": record.is_warm(),
            "isIdle": record.is_idle(),
            "hasResumeHandle": record.resume_handle.is_some(),
            "resumeHandle": record.resume_handle,
            "lastActiveAtMs": record.last_active_at_ms,
        })
    } else {
        let provider_session_id = {
            let list = threads().lock().unwrap();
            list.iter()
                .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
                .and_then(|t| t.get("providerSessionId").and_then(|v| v.as_str()).map(|s| s.to_string()))
        };

        if let Some(handle) = provider_session_id {
            json!({
                "threadId": thread_id,
                "state": "reaped",
                "mode": "chat",
                "isWarm": false,
                "isIdle": false,
                "hasResumeHandle": true,
                "resumeHandle": handle,
                "lastActiveAtMs": 0,
            })
        } else {
            json!({
                "threadId": thread_id,
                "state": "closed",
                "mode": "chat",
                "isWarm": false,
                "isIdle": false,
                "hasResumeHandle": false,
                "resumeHandle": Value::Null,
                "lastActiveAtMs": 0,
            })
        }
    }
}

pub(super) fn handle_plan_action(thread_id: &str, plan_action: Option<&Value>) {
    let Some(action) = plan_action else { return };
    let kind = action.get("kind").and_then(|v| v.as_str()).unwrap_or("");
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items.iter_mut().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id)) {
        match kind {
            "new" => {
                thread["plan"] = json!(true);
            }
            "revise" => {
                thread["plan"] = json!(true);
                if let Some(plan_id) = action.get("planId").and_then(|v| v.as_str()) {
                    if let Some(plans) = thread.get_mut("plans").and_then(|v| v.as_array_mut()) {
                        if let Some(slot) = plans.iter_mut().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(plan_id)) {
                            slot["status"] = json!("revising");
                        }
                    }
                }
            }
            "implement" => {
                thread["plan"] = json!(false);
                if let Some(plan_id) = action.get("planId").and_then(|v| v.as_str()) {
                    if let Some(plans) = thread.get_mut("plans").and_then(|v| v.as_array_mut()) {
                        if let Some(slot) = plans.iter_mut().find(|p| p.get("id").and_then(|v| v.as_str()) == Some(plan_id)) {
                            slot["status"] = json!("implementing");
                        }
                    }
                }
            }
            _ => {}
        }
        touch(thread);
    }
}

pub(super) fn read_send_text(request: Option<&Value>, key: &str) -> Option<String> {
    request
        .and_then(|req| req.get(key))
        .and_then(|value| value.as_str())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
}

/// A send names the connection and the endpoint it wants only when the UI has
/// them. Absent values keep the local CLI's own account and defaults.
pub(super) fn send_binding(request: Option<&Value>) -> SendBinding {
    SendBinding {
        connection_id: read_send_text(request, "connectionId"),
        supported_endpoint: read_send_text(request, "supportedEndpoint"),
    }
}

pub fn start_chat_turn(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let prompt = req.and_then(|r| r.get("prompt")).and_then(|v| v.as_str()).unwrap_or("");
    let display_prompt = req.and_then(|r| r.get("displayPrompt")).and_then(|v| v.as_str());
    let user_item_id = read_send_text(req, "userItemId");
    apply_launch_choices(thread_id, req);
    handle_plan_action(thread_id, req.and_then(|r| r.get("planAction")));
    let attachments = parse_attachments(req);
    crate::chat::consume_staged_attachments(&attachments);
    let binding = send_binding(req);
    start_turn_with_display_prompt_and_user_id(
        thread_id,
        None,
        prompt,
        display_prompt,
        attachments,
        None,
        Some(&binding),
        user_item_id.as_deref(),
    )
}

pub fn start_agent_chat_turn(request: Option<Value>) -> Value {
    let req = body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or("c3333333-3333-4333-8333-333333333333");
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let prompt = req.and_then(|r| r.get("prompt")).and_then(|v| v.as_str()).unwrap_or("");
    let display_prompt = req.and_then(|r| r.get("displayPrompt")).and_then(|v| v.as_str());
    let user_item_id = read_send_text(req, "userItemId");
    apply_launch_choices(thread_id, req);
    handle_plan_action(thread_id, req.and_then(|r| r.get("planAction")));
    let attachments = parse_attachments(req);
    crate::chat::consume_staged_attachments(&attachments);
    let binding = send_binding(req);
    start_turn_with_display_prompt_and_user_id(
        thread_id,
        Some(agent_id),
        prompt,
        display_prompt,
        attachments,
        None,
        Some(&binding),
        user_item_id.as_deref(),
    )
}

pub fn read_chat_turn_updates(request: Option<Value>) -> Value {
    read_agent_chat_turn_updates(request)
}

pub fn read_agent_chat_turn_updates(request: Option<Value>) -> Value {
    let req = body(&request);
    let run_id = req.and_then(|r| r.get("runId")).and_then(|v| v.as_str()).unwrap_or("00000000-0000-4000-8000-000000000001");
    let after = req.and_then(|r| r.get("afterSequence")).and_then(|v| v.as_u64()).unwrap_or(0);
    let wait_ms = req.and_then(|r| r.get("waitMs")).and_then(|v| v.as_u64()).unwrap_or(0);
    read_turn_updates(run_id, after, wait_ms)
}

pub fn cancel_chat_turn(request: Option<Value>) -> Value {
    if let Some(req) = body(&request) {
        if let Some(thread_id) = req.get("threadId").and_then(|v| v.as_str()) {
            let preserve_children = req
                .get("preserveChildren")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            crate::chat::cancel_host_approvals_for_thread(thread_id);
            crate::chat::cancel_turn_with_options(thread_id, preserve_children);
        }
    }
    Value::Null
}

pub fn cancel_agent_chat_turn(request: Option<Value>) -> Value {
    if let Some(req) = body(&request) {
        if let Some(thread_id) = req.get("threadId").and_then(|v| v.as_str()) {
            let preserve_children = req
                .get("preserveChildren")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            crate::chat::cancel_host_approvals_for_thread(thread_id);
            crate::chat::cancel_turn_with_options(thread_id, preserve_children);
        }
    }
    Value::Null
}

pub fn respond_chat_approval(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req
        .and_then(|r| r.get("threadId"))
        .and_then(|v| v.as_str())
        .unwrap_or("11111111-1111-4111-8111-111111111111");
    let decision = req
        .and_then(|r| r.get("decision"))
        .and_then(|v| v.as_str())
        .unwrap_or("allowOnce");
    let request_id = req
        .and_then(|r| r.get("requestId"))
        .and_then(|v| v.as_str())
        .unwrap_or("");

    crate::chat::write_approval_to_run(thread_id, request_id, decision);

    let parsed = crate::chat::approval::parse_decision(decision);
    if parsed == Some(crate::chat::ApprovalDecision::DenyAndStop) || decision == "denyAndStop" {
        crate::chat::cancel_host_approvals_for_thread(thread_id);
        cancel_turn(thread_id);
    }

    let mut items = threads().lock().unwrap();
    if let Some(thread) = items.iter_mut().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id)) {
        thread["pendingApproval"] = Value::Null;
        if parsed != Some(crate::chat::ApprovalDecision::DenyAndStop)
            && decision != "denyAndStop"
            && thread.get("status").and_then(|v| v.as_str()) == Some("waiting")
        {
            thread["status"] = json!("running");
        }
        if decision == "allowForSession" || decision == "accept_for_session" {
            thread["mode"] = json!("fullAccess");
        }
        touch(thread);
        let updated = thread.clone();
        drop(items);
        persist();
        return updated;
    }
    drop(items);
    load_thread(thread_id, None, "Chat")
}

pub fn respond_chat_user_input(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req
        .and_then(|item| item.get("threadId"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let answers = req
        .and_then(|item| item.get("answers"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    if thread_id.is_empty() {
        return Value::Null;
    }
    let request_id = {
        let items = threads().lock().unwrap();
        items
            .iter()
            .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id))
            .and_then(|thread| thread.get("pendingUserInput"))
            .and_then(|pending| pending.get("requestId").or_else(|| pending.get("request_id")))
            .and_then(|value| value.as_str())
            .unwrap_or("user-input")
            .to_string()
    };
    crate::chat::runtime::write_user_input_to_run(thread_id, &request_id, &answers);
    load_thread(thread_id, None, "Chat")
}

pub fn load_thread_grid(_request: Option<Value>) -> Value {
    load_grid()
}

pub fn save_thread_grid(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let grid = req.get("grid").cloned().unwrap_or(Value::Null);
    save_grid(grid);
    Value::Null
}

fn sanitize_voice_item_suffix(raw: &str) -> String {
    let filtered: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(48)
        .collect();
    if filtered.is_empty() {
        Uuid::new_v4().simple().to_string()
    } else {
        filtered
    }
}

fn clip_voice_chars(text: &str, max_chars: usize) -> String {
    let trimmed = text.trim();
    if trimmed.is_empty() || max_chars == 0 {
        return String::new();
    }
    let count = trimmed.chars().count();
    if count <= max_chars {
        return trimmed.to_string();
    }
    let take = max_chars.saturating_sub(1);
    let prefix: String = trimmed.chars().take(take).collect();
    format!("{}…", prefix.trim_end())
}

pub fn sync_voice_turn_to_thread(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| "request payload is required".to_string())?;
    let thread_id = req
        .get("threadId")
        .or_else(|| req.get("thread_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "threadId is required".to_string())?
        .to_string();
    let voice_turn_id = req
        .get("voiceTurnId")
        .or_else(|| req.get("voice_turn_id"))
        .or_else(|| req.get("turnId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "voiceTurnId is required".to_string())?
        .to_string();

    let user_prompt = req
        .get("userPrompt")
        .or_else(|| req.get("user_prompt"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    let assistant_reply = req
        .get("assistantReply")
        .or_else(|| req.get("assistant_reply"))
        .or_else(|| req.get("reply"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("")
        .to_string();
    if user_prompt.is_empty() && assistant_reply.is_empty() {
        return Ok(json!({
            "ok": true,
            "threadId": thread_id,
            "voiceTurnId": voice_turn_id,
            "updated": false,
        }));
    }

    let strategy = req
        .get("strategy")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let source = req
        .get("source")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("voice");
    let input_source = if source == "texto" || source == "text" {
        "text"
    } else {
        "voice"
    };
    let explicit_created_ms = req
        .get("createdAtUnixMs")
        .or_else(|| req.get("createdAt"))
        .and_then(Value::as_i64)
        .filter(|ts| *ts > 0);
    let created_ms = explicit_created_ms.unwrap_or_else(now_ms);
    let completed_ms = req
        .get("completedAtUnixMs")
        .or_else(|| req.get("completedAt"))
        .and_then(Value::as_i64)
        .filter(|ts| *ts > 0)
        .map(|ts| {
            if explicit_created_ms.is_some() && ts < created_ms {
                created_ms.saturating_add(1)
            } else {
                ts
            }
        })
        .unwrap_or_else(|| created_ms.saturating_add(1));

    let suffix = sanitize_voice_item_suffix(&voice_turn_id);
    let user_item_id = format!("vu_{suffix}");
    let assistant_item_id = format!("va_{suffix}");

    crate::persist::hydrate_thread(&thread_id);

    let mut mutated = false;
    let mut found_thread = false;
    {
        let mut all_threads = threads().lock().unwrap();
        if let Some(thread) = all_threads
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
        {
            found_thread = true;
            if !thread.get("items").is_some_and(Value::is_array) {
                thread["items"] = json!([]);
            }

            let existing_user = thread["items"].as_array().is_some_and(|arr| {
                arr.iter().any(|it| {
                    it.get("kind").and_then(Value::as_str) == Some("user")
                        && (it.get("voiceTurnId").and_then(Value::as_str)
                            == Some(voice_turn_id.as_str())
                            || it.get("id").and_then(Value::as_str) == Some(user_item_id.as_str()))
                })
            });
            if !user_prompt.is_empty() && !existing_user {
                let mut user_item = chat_item(&user_item_id, "user", &user_prompt, false);
                user_item["voiceTurnId"] = json!(voice_turn_id);
                user_item["origin"] = json!("voice");
                user_item["inputSource"] = json!(input_source);
                user_item["createdAtUnixMs"] = json!(created_ms);
                upsert_item(thread, &user_item);
                mutated = true;
            }

            if !assistant_reply.is_empty() {
                let existing_assistant_idx = thread["items"].as_array().and_then(|arr| {
                    arr.iter().position(|it| {
                        it.get("kind").and_then(Value::as_str) == Some("assistant")
                            && (it.get("voiceTurnId").and_then(Value::as_str)
                                == Some(voice_turn_id.as_str())
                                || it.get("id").and_then(Value::as_str)
                                    == Some(assistant_item_id.as_str()))
                    })
                });
                if let Some(idx) = existing_assistant_idx {
                    let sanitized = sanitize_chat_text(&assistant_reply);
                    let prev = thread["items"][idx]
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if prev != sanitized {
                        thread["items"][idx]["text"] = json!(sanitized);
                        thread["items"][idx]["streaming"] = json!(false);
                        thread["items"][idx]["completedAtUnixMs"] = json!(completed_ms);
                        mutated = true;
                    }
                } else {
                    let mut assistant_item =
                        chat_item(&assistant_item_id, "assistant", &assistant_reply, false);
                    assistant_item["voiceTurnId"] = json!(voice_turn_id);
                    assistant_item["origin"] = json!("voice");
                    assistant_item["createdAtUnixMs"] = json!(completed_ms);
                    assistant_item["completedAtUnixMs"] = json!(completed_ms);
                    if let Some(ref strat) = strategy {
                        assistant_item["strategy"] = json!(strat);
                    }
                    upsert_item(thread, &assistant_item);
                    mutated = true;
                }
            }

            if mutated {
                apply_derived_title_if_needed(thread, "provisional", false);
                touch(thread);
            }
        }
    }

    if !found_thread {
        return Err(format!("Thread not found: {thread_id}"));
    }

    if mutated {
        persist();
        if let Some(app) = crate::get_app_handle() {
            use tauri::Emitter;
            let _ = app.emit(
                "kite:thread-settled",
                json!({
                    "threadId": thread_id,
                    "origin": "voice",
                    "voiceTurnId": voice_turn_id,
                }),
            );
        }
    }

    Ok(json!({
        "ok": true,
        "threadId": thread_id,
        "voiceTurnId": voice_turn_id,
        "updated": mutated,
    }))
}

pub(crate) fn get_agent_voice_context_at(root: &Path, request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| "request payload is required".to_string())?;
    let agent_id = req
        .get("agentId")
        .or_else(|| req.get("agent_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "agentId is required".to_string())?
        .to_string();
    let thread_id = req
        .get("threadId")
        .or_else(|| req.get("thread_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let workspace_id = req
        .get("workspaceId")
        .or_else(|| req.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let profile = {
        let list = agents().lock().unwrap();
        list.iter().find(|a| a.id == agent_id).cloned()
    };

    let agent_name = profile
        .as_ref()
        .map(|p| p.name.clone())
        .unwrap_or_else(|| "Agent".to_string());
    let engine = profile
        .as_ref()
        .map(|p| p.engine.clone())
        .unwrap_or_else(|| "antigravity".to_string());
    let role_brief = profile
        .as_ref()
        .map(|p| {
            if !p.brief.trim().is_empty() {
                p.brief.clone()
            } else {
                p.purpose.clone()
            }
        })
        .unwrap_or_default();

    let soul_text = crate::agent_mind::home::load_agent_soul_at(root, &agent_id)
        .ok()
        .and_then(|v| v.get("soul").and_then(Value::as_str).map(ToString::to_string))
        .unwrap_or_default();
    let mind = crate::agent_mind::memory::load_agent_mind_at(root, &agent_id).ok();
    let memory_text = mind
        .as_ref()
        .and_then(|m| m.get("memory").and_then(Value::as_str))
        .unwrap_or("")
        .to_string();

    let enabled_skills: Vec<Value> = mind
        .as_ref()
        .and_then(|m| m.get("skills").and_then(Value::as_array))
        .map(|arr| {
            arr.iter()
                .filter(|s| s.get("enabled").and_then(Value::as_bool) != Some(false))
                .take(6)
                .map(|s| {
                    json!({
                        "id": s.get("id").and_then(Value::as_str).unwrap_or(""),
                        "name": s.get("name").and_then(Value::as_str).unwrap_or(""),
                        "description": clip_voice_chars(
                            s.get("description").and_then(Value::as_str).unwrap_or(""),
                            120
                        ),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let ws_ids: Vec<String> = workspace_id.iter().cloned().collect();
    let learned_guardrails = crate::agent_mind::learning::render_learned_guardrails_section_at(
        root,
        &agent_id,
        &ws_ids,
        600,
    );

    let agent_req = json!({ "agentId": agent_id });
    let pending_needs_you: Vec<Value> = crate::agent_items::list_agent_work_items_at(root, &agent_req)
        .ok()
        .and_then(|v| v.get("items").and_then(Value::as_array).cloned())
        .map(|arr| {
            arr.into_iter()
                .filter(|it| it.get("status").and_then(Value::as_str) == Some("needs_you"))
                .take(3)
                .map(|it| {
                    json!({
                        "id": it.get("id").and_then(Value::as_str).unwrap_or(""),
                        "title": clip_voice_chars(it.get("title").and_then(Value::as_str).unwrap_or(""), 90),
                        "question": clip_voice_chars(it.get("question").and_then(Value::as_str).unwrap_or(""), 140),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let pending_suggestions: Vec<Value> =
        crate::agent_suggestions::list_agent_suggestions_at(root, &agent_req)
            .ok()
            .and_then(|v| v.get("suggestions").and_then(Value::as_array).cloned())
            .map(|arr| {
                arr.into_iter()
                    .filter(|s| s.get("status").and_then(Value::as_str) == Some("pending"))
                    .take(3)
                    .map(|s| {
                        json!({
                            "id": s.get("id").and_then(Value::as_str).unwrap_or(""),
                            "title": clip_voice_chars(s.get("title").and_then(Value::as_str).unwrap_or(""), 90),
                            "why": clip_voice_chars(s.get("why").and_then(Value::as_str).unwrap_or(""), 120),
                        })
                    })
                    .collect()
            })
            .unwrap_or_default();

    let recent_messages: Vec<Value> = if let Some(ref tid) = thread_id {
        crate::persist::hydrate_thread(tid);
        let items_snapshot = {
            let all = threads().lock().unwrap();
            all.iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .and_then(|t| t.get("items").and_then(Value::as_array).cloned())
                .unwrap_or_default()
        };
        let mut msgs: Vec<Value> = items_snapshot
            .iter()
            .filter_map(|item| {
                let kind = item.get("kind").and_then(Value::as_str)?;
                if kind == "user" {
                    if is_internal_dispatch_item(item) {
                        return None;
                    }
                    let txt = clip_voice_chars(
                        item.get("text").and_then(Value::as_str).unwrap_or(""),
                        220,
                    );
                    if txt.is_empty() {
                        return None;
                    }
                    Some(json!({ "role": "user", "text": txt }))
                } else if kind == "assistant" {
                    let txt = clip_voice_chars(
                        item.get("text").and_then(Value::as_str).unwrap_or(""),
                        240,
                    );
                    if txt.is_empty() {
                        return None;
                    }
                    Some(json!({ "role": "assistant", "text": txt }))
                } else {
                    None
                }
            })
            .collect();
        if msgs.len() > 6 {
            msgs = msgs.split_off(msgs.len() - 6);
        }
        msgs
    } else {
        Vec::new()
    };

    let soul_summary = clip_voice_chars(&soul_text, 420);
    let memory_summary = clip_voice_chars(&memory_text, 420);
    let brief_summary = clip_voice_chars(&role_brief, 240);

    let mut sections: Vec<String> = Vec::new();
    sections.push(format!("Agente activo: {agent_name} (motor: {engine})"));
    if !brief_summary.is_empty() {
        sections.push(format!("Rol: {brief_summary}"));
    }
    if !soul_summary.is_empty() {
        sections.push(format!("SOUL:\n{soul_summary}"));
    }
    if !memory_summary.is_empty() {
        sections.push(format!("Memoria:\n{memory_summary}"));
    }
    if !learned_guardrails.trim().is_empty() {
        sections.push(clip_voice_chars(&learned_guardrails, 460));
    }
    if !enabled_skills.is_empty() {
        let skill_lines: Vec<String> = enabled_skills
            .iter()
            .filter_map(|s| {
                let name = s.get("name").and_then(Value::as_str).unwrap_or("");
                if name.is_empty() {
                    None
                } else {
                    Some(name.to_string())
                }
            })
            .collect();
        if !skill_lines.is_empty() {
            sections.push(format!("Skills activas: {}", skill_lines.join(", ")));
        }
    }
    if !pending_needs_you.is_empty() {
        let lines: Vec<String> = pending_needs_you
            .iter()
            .map(|it| {
                format!(
                    "- {} ({})",
                    it["title"].as_str().unwrap_or(""),
                    it["question"].as_str().unwrap_or("")
                )
            })
            .collect();
        sections.push(format!("Needs You pendientes:\n{}", lines.join("\n")));
    }
    if !pending_suggestions.is_empty() {
        let lines: Vec<String> = pending_suggestions
            .iter()
            .map(|s| {
                format!(
                    "- {} ({})",
                    s["title"].as_str().unwrap_or(""),
                    s["why"].as_str().unwrap_or("")
                )
            })
            .collect();
        sections.push(format!("Sugerencias pendientes:\n{}", lines.join("\n")));
    }
    if !recent_messages.is_empty() {
        let lines: Vec<String> = recent_messages
            .iter()
            .map(|m| {
                let who = if m["role"].as_str() == Some("user") {
                    "Usuario"
                } else {
                    agent_name.as_str()
                };
                format!("{who}: {}", m["text"].as_str().unwrap_or(""))
            })
            .collect();
        sections.push(format!("Mensajes recientes del hilo:\n{}", lines.join("\n")));
    }

    let compiled_summary = clip_voice_chars(&sections.join("\n\n"), 2_500);

    Ok(json!({
        "agentId": agent_id,
        "agentName": agent_name,
        "engine": engine,
        "roleBrief": brief_summary,
        "soulSummary": soul_summary,
        "memorySummary": memory_summary,
        "learnedGuardrails": clip_voice_chars(&learned_guardrails, 500),
        "enabledSkills": enabled_skills,
        "pendingNeedsYou": pending_needs_you,
        "pendingSuggestions": pending_suggestions,
        "recentMessages": recent_messages,
        "compiledSummary": compiled_summary,
    }))
}

pub fn get_agent_voice_context(request: Option<Value>) -> Result<Value, String> {
    let root = crate::agent_mind::agents_root();
    get_agent_voice_context_at(&root, request)
}

