use crate::chat::{
    archived_at_ms, configure_thread, create_thread,
    load_chat_thread_projected, load_thread, provider_ok, recover_thread, regenerate_thread_title,
    remove_thread, rename_thread_with_origin, set_agent_model, set_agent_plan, set_pinned,
    touch, ThreadEventLog,
};
use crate::persist::{body, persist, threads};
use serde_json::{json, Value};
#[cfg(test)]
use uuid::Uuid;

pub(crate) fn forget_thread(request: &Option<Value>) {
    if let Some(thread_id) = body(request).and_then(|req| req.get("threadId")).and_then(|v| v.as_str()) {
        remove_thread(thread_id);
    }
}

fn apply_optional_space_binding(thread_id: &str, req: Option<&Value>) -> Option<Value> {
    let r = req?;
    let wt = r
        .get("worktreePath")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let tx_id = r
        .get("workspaceTxId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let backend = r
        .get("workspaceBackend")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ws_mode = r
        .get("workspaceMode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let ws_env = r.get("workspaceEnv").filter(|v| v.is_object());
    if wt.is_none() && tx_id.is_none() && backend.is_none() && ws_env.is_none() {
        return None;
    }
    let valid_wt = wt.filter(|p| std::path::Path::new(p).is_dir());
    let mut updated: Option<Value> = None;
    if let Ok(mut all) = threads().lock() {
        if let Some(t) = all
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            if let Some(wt_path) = valid_wt {
                t["worktreePath"] = json!(wt_path);
                t["workingDirectory"] = json!(wt_path);
            }
            if let Some(tx) = tx_id {
                t["workspaceTxId"] = json!(tx);
            }
            if let Some(b) = backend {
                t["workspaceBackend"] = json!(b);
            }
            if let Some(m) = ws_mode.or(valid_wt.map(|_| "share")) {
                t["workspaceMode"] = json!(m);
            }
            if let Some(env_val) = ws_env {
                t["workspaceEnv"] = env_val.clone();
            }
            touch(t);
            updated = Some(t.clone());
        }
    }
    if updated.is_some() && !cfg!(test) {
        persist();
    }
    updated
}

pub fn create_general_chat(request: Option<Value>) -> Value {
    let req = body(&request);
    let provider = req.and_then(|r| r.get("provider")).and_then(|v| v.as_str()).unwrap_or("antigravity");
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str());
    let title = req
        .and_then(|r| r.get("title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("New Chat");
    let mut thread = create_thread(None, title, provider, workspace_id);
    let thread_id = thread.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    if req.is_some_and(|r| {
        ["mode", "model", "plan", "effort", "orchestrator"]
            .iter()
            .any(|key| r.get(*key).is_some_and(|v| !v.is_null()))
    }) {
        thread = configure_thread(&thread_id, req.unwrap_or(&Value::Null));
    }
    if let Some(bound) = apply_optional_space_binding(&thread_id, req) {
        return bound;
    }
    thread
}

pub(super) fn agent_engine_provider(engine: Option<&str>) -> &'static str {
    engine
        .and_then(crate::chat::models::canonical_thread_provider_id)
        .unwrap_or("antigravity")
}

/// A provider explicitly chosen in the agent draft wins over the agent engine.
/// An invalid or absent choice keeps the engine mapping, then antigravity.
pub(super) fn resolve_initial_provider(requested: Option<&str>, engine: Option<&str>) -> String {
    match requested {
        Some(provider) if provider_ok(provider) => provider.to_string(),
        _ => agent_engine_provider(engine).to_string(),
    }
}

pub fn create_agent_chat(request: Option<Value>) -> Value {
    let req = body(&request);
    let agent_id = req
        .and_then(|r| r.get("agentId"))
        .and_then(|v| v.as_str())
        .unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);

    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };

    let requested_provider = req.and_then(|r| r.get("provider")).and_then(|v| v.as_str());
    let engine = agent_opt.as_ref().map(|agent| agent.engine.as_str());
    let initial_provider = resolve_initial_provider(requested_provider, engine);
    let explicit_ws = req
        .and_then(|r| r.get("workspaceId"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let fallback_ws = if explicit_ws.is_none() {
        crate::persist::agents()
            .lock()
            .ok()
            .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned())
            .and_then(|profile| crate::agents::resolve_agent_default_workspace_id(req, &profile))
    } else {
        None
    };
    let effective_ws = explicit_ws.or(fallback_ws);

    let title = req
        .and_then(|r| r.get("title"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("New Agent Chat");
    let mut thread = create_thread(
        Some(agent_id),
        title,
        &initial_provider,
        effective_ws.as_deref(),
    );

    if let Some(agent) = agent_opt {
        if let Some(mode) = agent.default_mode {
            thread["mode"] = json!(mode);
        }
        if let Some(plan) = agent.default_plan {
            thread["plan"] = json!(plan);
        }
        if let Some(model) = agent.default_model {
            thread["model"] = json!(model);
        }
        if !agent.default_provider_options.is_empty() {
            thread["providerOptions"] = json!(agent.default_provider_options);
        }
        let current_effort = crate::chat::normalize::hydrated_effort(&thread);
        let reconciled_effort = crate::chat::models::resolve_effective_effort_for_provider(
            &initial_provider,
            None,
            thread.get("model").and_then(|v| v.as_str()),
            current_effort.as_deref(),
        );
        if reconciled_effort != current_effort {
            thread["providerOptions"] = crate::chat::normalize::effort_option(
                &thread["providerOptions"],
                reconciled_effort.as_deref(),
            );
            thread["effort"] = match reconciled_effort {
                Some(ref val) => json!(val),
                None => Value::Null,
            };
        }
        crate::chat::replace_thread(&thread);
    }

    let requested_mode = req.and_then(|r| r.get("mode")).and_then(|v| v.as_str());
    let requested_model = req.and_then(|r| r.get("model"));
    let requested_plan = req.and_then(|r| r.get("plan")).and_then(|v| v.as_bool());
    let requested_effort = req.and_then(|r| r.get("effort"));
    let requested_orchestrator = req
        .and_then(|r| r.get("orchestrator"))
        .filter(|v| !v.is_null());
    if requested_mode.is_some()
        || requested_model.is_some()
        || requested_plan.is_some()
        || requested_effort.is_some()
        || requested_orchestrator.is_some()
    {
        let mut patch = serde_json::Map::new();
        patch.insert("provider".into(), json!(initial_provider));
        if let Some(mode) = requested_mode {
            patch.insert("mode".into(), json!(mode));
        }
        if let Some(model) = requested_model {
            patch.insert("model".into(), model.clone());
        }
        if let Some(plan) = requested_plan {
            patch.insert("plan".into(), json!(plan));
        }
        if let Some(effort) = requested_effort {
            patch.insert("effort".into(), effort.clone());
        }
        if let Some(orchestrator) = requested_orchestrator {
            patch.insert("orchestrator".into(), orchestrator.clone());
        }
        let thread_id = thread.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
        let configured = configure_thread(&thread_id, &Value::Object(patch));
        return apply_optional_space_binding(&thread_id, req).unwrap_or(configured);
    }

    let thread_id = thread.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    apply_optional_space_binding(&thread_id, req).unwrap_or(thread)
}

fn parse_tail_slice_args(req: Option<&Value>) -> (Option<usize>, Option<usize>) {
    let tail_limit = req
        .and_then(|r| r.get("tailLimit").or_else(|| r.get("tailItems")))
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    let before_index = req
        .and_then(|r| r.get("beforeIndex"))
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    (tail_limit, before_index)
}

pub fn load_chat_thread(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req
        .and_then(|r| r.get("threadId"))
        .and_then(|v| v.as_str())
        .unwrap_or("11111111-1111-4111-8111-111111111111");
    let (tail_limit, before_index) = parse_tail_slice_args(req);
    load_chat_thread_projected(thread_id, None, "Chat Thread", tail_limit, before_index)
}

/// Returns lightweight orchestration metadata for a thread without hydrating
/// full transcript items or copying subagent step histories.
pub fn get_thread_orchestration_snapshot(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Value::Null;
    };

    let Ok(items) = threads().lock() else {
        return Value::Null;
    };
    let Some(t) = items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
    else {
        return Value::Null;
    };

    let status = t
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle")
        .to_string();
    let pending_approval = t.get("pendingApproval").cloned().unwrap_or(Value::Null);
    let swarm_state = t.get("swarmState").cloned().unwrap_or(Value::Null);
    let subagent_runs: Vec<Value> = t
        .get("subagentRuns")
        .and_then(Value::as_array)
        .map(|runs| {
            runs.iter()
                .map(|run| {
                    let mut slim = run.clone();
                    if let Some(obj) = slim.as_object_mut() {
                        obj.insert("items".to_string(), Value::Array(Vec::new()));
                    }
                    slim
                })
                .collect()
        })
        .unwrap_or_default();

    json!({
        "threadId": thread_id,
        "status": status,
        "pendingApproval": pending_approval,
        "subagentRuns": subagent_runs,
        "swarmState": swarm_state,
    })
}

pub fn load_agent_chat_thread(request: Option<Value>) -> Value {
    let req = body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    {
        let items = crate::persist::threads().lock().unwrap();
        if let Some(existing) = items
            .iter()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            if existing.get("profileId").and_then(|v| v.as_str()) != Some(agent_id) {
                return Value::Null;
            }
        }
    }
    let (tail_limit, before_index) = parse_tail_slice_args(req);
    load_chat_thread_projected(thread_id, Some(agent_id), "Agent Chat Thread", tail_limit, before_index)
}

/// Reopens a thread from its durable event log without starting a provider.
///
/// The recovered thread falls back to the stored compatibility snapshot when
/// the log is absent or unreadable. The response separates "a provider handle
/// exists" from "the renderer may resume": a session is offered only when the
/// recovered thread carries a provider-issued handle.
pub fn recover_chat_thread(request: Option<Value>) -> Value {
    let Some(thread_id) = request_thread_id(&request) else {
        return json!({
            "threadId": Value::Null,
            "thread": Value::Null,
            "events": [],
            "source": "snapshot",
            "resumeAvailable": false,
            "resumeHandle": Value::Null,
            "diagnostic": "a thread id is required",
            "readOnly": true
        });
    };
    let path = ThreadEventLog::default_path(&thread_id);
    let recovered = recover_thread(&thread_id, &path);
    let resume_available = recovered.resume_available();
    json!({
        "threadId": recovered.thread_id,
        "thread": recovered.thread,
        "events": recovered.events,
        "source": recovered.source.as_str(),
        "resumeAvailable": resume_available,
        "resumeHandle": recovered.resume_handle,
        "diagnostic": recovered.diagnostic,
        "readOnly": true
    })
}

pub fn rename_chat_thread(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let title = req.and_then(|r| r.get("title")).and_then(|v| v.as_str()).unwrap_or("Chat");
    let origin = req.and_then(|r| r.get("origin")).and_then(|v| v.as_str());
    rename_thread_with_origin(thread_id, None, title, origin)
}

pub fn rename_agent_chat_thread(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);
    let title = req.and_then(|r| r.get("title")).and_then(|v| v.as_str()).unwrap_or("Agent Chat");
    let origin = req.and_then(|r| r.get("origin")).and_then(|v| v.as_str());
    rename_thread_with_origin(thread_id, Some(agent_id), title, origin)
}

pub fn regenerate_chat_thread_title(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()) else {
        return Value::Null;
    };
    let profile_id = req
        .and_then(|r| r.get("profileId").or_else(|| r.get("agentId")))
        .and_then(|v| v.as_str());
    regenerate_thread_title(thread_id, profile_id)
}

pub fn search_chat_threads(request: Option<Value>) -> Value {
    crate::chat::search_fts::search_chat_threads_json(request)
}

pub fn set_chat_thread_pinned(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let pinned = req.and_then(|r| r.get("pinned")).and_then(|v| v.as_bool()).unwrap_or(false);
    set_pinned(thread_id, pinned)
}

pub fn set_agent_chat_model(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);
    let provider = req.and_then(|r| r.get("provider")).and_then(|v| v.as_str()).unwrap_or("antigravity");
    set_agent_model(agent_id, thread_id, provider, req.and_then(|r| r.get("model")))
}

pub fn set_agent_chat_plan(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);
    let plan = req.and_then(|r| r.get("plan")).and_then(|v| v.as_bool()).unwrap_or(false);
    set_agent_plan(agent_id, thread_id, plan)
}

pub fn update_chat_configuration(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req.and_then(|r| r.get("threadId")).and_then(|v| v.as_str()).unwrap_or("11111111-1111-4111-8111-111111111111");
    configure_thread(thread_id, req.unwrap_or(&Value::Null))
}

pub fn list_chat_summaries(_request: Option<Value>) -> Value {
    crate::chat::thread_cache::list_filtered_summaries(
        crate::chat::thread_cache::SummaryScope::TopLevel,
        false,
    )
}

pub fn list_agent_chat_summaries(request: Option<Value>) -> Value {
    let req = body(&request);
    let all_agents = req
        .and_then(|r| r.get("allAgents").or_else(|| r.get("all_agents")))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut res = if all_agents {
        crate::chat::thread_cache::list_filtered_summaries(
            crate::chat::thread_cache::SummaryScope::AllAgents,
            true,
        )
    } else {
        let agent_id = req.and_then(|req| req.get("agentId")).and_then(|v| v.as_str());
        let scope = match agent_id {
            Some(id) => crate::chat::thread_cache::SummaryScope::Agent(id),
            None => crate::chat::thread_cache::SummaryScope::TopLevel,
        };
        crate::chat::thread_cache::list_filtered_summaries(scope, true)
    };

    let offset = req
        .and_then(|r| r.get("offset"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(0);
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .map(|v| v as usize);
    let exclude_ids: std::collections::HashSet<String> = req
        .and_then(|r| r.get("excludeIds").or_else(|| r.get("exclude_ids")))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .collect()
        })
        .unwrap_or_default();

    let all_summaries = res
        .get("summaries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let total_count = all_summaries.len();

    let remaining: Vec<Value> = if exclude_ids.is_empty() {
        all_summaries
    } else {
        all_summaries
            .into_iter()
            .filter(|s| {
                s.get("id")
                    .and_then(Value::as_str)
                    .is_none_or(|id| !exclude_ids.contains(id))
            })
            .collect()
    };
    let remaining_len = remaining.len();
    let start = offset.min(remaining_len);
    let sliced: Vec<Value> = match limit {
        Some(lim) => remaining.into_iter().skip(start).take(lim).collect(),
        None => remaining.into_iter().skip(start).collect(),
    };
    let has_more = start.saturating_add(sliced.len()) < remaining_len;

    if let Some(obj) = res.as_object_mut() {
        obj.insert("summaries".to_string(), Value::Array(sliced));
        obj.insert("totalCount".to_string(), json!(total_count));
        obj.insert("hasMore".to_string(), json!(has_more));
    }
    res
}

pub fn mark_chat_thread_read(request: Option<Value>) -> Value {
    let Some(thread_id) = request_thread_id(&request) else {
        return json!({ "ok": false, "changed": false });
    };
    let mut thread_changed = false;
    let mut hydrated_once = false;
    loop {
        let mut items = threads().lock().unwrap();
        let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
        else {
            break;
        };
        let was_unread = thread.get("unread").and_then(Value::as_bool).unwrap_or(false);
        if !was_unread {
            break;
        }
        if crate::persist::is_thread_stub(thread) && !hydrated_once {
            drop(items);
            hydrated_once = true;
            let _ = crate::persist::hydrate_thread(&thread_id);
            continue;
        }
        thread["unread"] = json!(false);
        if let Some(obj) = thread.as_object_mut() {
            // Advance revision without bumping updatedAtUnixMs so dirty SQLite
            // persistence flushes `unread = false` without re-sorting the sidebar.
            obj.insert(
                "revision".into(),
                Value::String(crate::persist::next_revision()),
            );
        }
        thread_changed = true;
        break;
    }

    let mut notifs_changed = false;
    {
        let mut notifs = crate::persist::notifications().lock().unwrap();
        for item in notifs.iter_mut() {
            let matches_thread = item
                .pointer("/target/id")
                .and_then(Value::as_str)
                .is_some_and(|t| t == thread_id);
            let is_unread = item.get("isRead").and_then(Value::as_bool) == Some(false);
            let is_settled = item.pointer("/kind/kind").and_then(Value::as_str) == Some("settled");
            if matches_thread && is_unread && is_settled {
                item["isRead"] = json!(true);
                notifs_changed = true;
            }
        }
    }

    if thread_changed {
        crate::chat::thread_cache::invalidate_thread_projection_cache(&thread_id);
    }
    if thread_changed || notifs_changed {
        crate::persist::persist_async();
    }
    if notifs_changed {
        crate::notifications::emit_notifications_updated();
    }

    json!({
        "ok": true,
        "threadId": thread_id,
        "changed": thread_changed || notifs_changed
    })
}

pub(super) const ARCHIVE_RETENTION_MS: i64 = 30 * 24 * 60 * 60 * 1000;

pub(super) fn request_thread_id(request: &Option<Value>) -> Option<String> {
    body(request)
        .and_then(|req| req.get("threadId"))
        .and_then(|value| value.as_str())
        .map(|id| id.to_string())
}

pub(super) fn archive_thread(thread_id: &str) {
    let _ = crate::persist::hydrate_thread(thread_id);
    let mut items = threads().lock().unwrap();
    let Some(thread) = items
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id))
    else {
        return;
    };
    touch(thread);
    let archived_at = thread.get("updatedAtUnixMs").and_then(|value| value.as_i64()).unwrap_or(0);
    thread["archivedAtUnixMs"] = json!(archived_at);
    drop(items);
    persist();
}

pub(super) fn clear_archived(thread_id: &str) {
    let _ = crate::persist::hydrate_thread(thread_id);
    let mut items = threads().lock().unwrap();
    let Some(thread) = items
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id))
    else {
        return;
    };
    if archived_at_ms(thread).is_none() {
        return;
    }
    if let Some(object) = thread.as_object_mut() {
        object.remove("archivedAtUnixMs");
        object.remove("expiresAtUnixMs");
    }
    touch(thread);
    drop(items);
    persist();
}

pub(super) fn purge_archived_thread(thread_id: &str) {
    let mut items = threads().lock().unwrap();
    let before = items.len();
    items.retain(|thread| {
        let same = thread.get("id").and_then(|value| value.as_str()) == Some(thread_id);
        !(same && archived_at_ms(thread).is_some())
    });
    let removed = items.len() != before;
    drop(items);
    if removed {
        persist();
    }
}

pub(super) fn archived_owner(thread: &Value, owner: Option<&str>) -> bool {
    let profile_id = thread.get("profileId").and_then(|value| value.as_str());
    match owner {
        Some(id) => profile_id == Some(id),
        None => profile_id.is_none(),
    }
}

pub(super) fn archived_summary(thread: &Value) -> Option<Value> {
    let archived_at = archived_at_ms(thread)?;
    let expires_at = archived_at.saturating_add(ARCHIVE_RETENTION_MS);
    let expires_at = if expires_at > archived_at {
        expires_at
    } else {
        archived_at.saturating_add(1)
    };
    let title = thread
        .get("title")
        .and_then(|value| value.as_str())
        .filter(|title| !title.is_empty())
        .unwrap_or("Chat");
    Some(json!({
        "schemaVersion": 1,
        "id": thread.get("id")?,
        "profileId": thread.get("profileId").and_then(|value| value.as_str()),
        "title": title,
        "revision": thread.get("revision")?,
        "archivedAtUnixMs": archived_at,
        "expiresAtUnixMs": expires_at,
        "provider": thread.get("provider").and_then(|value| value.as_str()).unwrap_or("antigravity"),
        "model": thread.get("model").and_then(|value| value.as_str())
    }))
}

pub fn list_archived_chats(request: Option<Value>) -> Vec<Value> {
    let req = body(&request);
    let owner = req.and_then(|r| r.get("profileId")).and_then(Value::as_str).map(str::to_string);
    let include_all = req.and_then(|r| r.get("includeAll")).and_then(Value::as_bool).unwrap_or(false) && owner.is_none();
    let agent_names = if include_all {
        crate::persist::agents().lock().unwrap_or_else(|e| e.into_inner()).iter().map(|a| (a.id.clone(), a.name.clone())).collect::<std::collections::HashMap<_, _>>()
    } else { std::collections::HashMap::new() };
    let items = threads().lock().unwrap();
    let mut rows: Vec<Value> = items.iter().filter(|t| include_all || archived_owner(t, owner.as_deref())).filter_map(|t| {
        let mut s = archived_summary(t)?;
        if let Some(name) = s.get("profileId").and_then(Value::as_str).and_then(|pid| agent_names.get(pid)) { s["agentName"] = json!(name); }
        Some(s)
    }).collect();
    rows.sort_by(|a, b| b.get("archivedAtUnixMs").and_then(Value::as_i64).unwrap_or(0).cmp(&a.get("archivedAtUnixMs").and_then(Value::as_i64).unwrap_or(0)));
    rows.truncate(1000);
    rows
}

pub fn restore_archived_chat(request: Option<Value>) -> Value {
    if let Some(thread_id) = request_thread_id(&request) {
        clear_archived(&thread_id);
    }
    Value::Null
}

pub fn archive_chat_thread(request: Option<Value>) -> Value {
    if let Some(thread_id) = request_thread_id(&request) {
        archive_thread(&thread_id);
    }
    json!({
        "deleted": true,
        "history": crate::chat::thread_cache::list_filtered_summaries(
            crate::chat::thread_cache::SummaryScope::TopLevel,
            false,
        )
    })
}

pub fn archive_agent_chat_thread(request: Option<Value>) -> Value {
    if let Some(thread_id) = request_thread_id(&request) {
        archive_thread(&thread_id);
    }
    let agent_id = body(&request).and_then(|req| req.get("agentId")).and_then(|v| v.as_str());
    let scope = match agent_id {
        Some(id) => crate::chat::thread_cache::SummaryScope::Agent(id),
        None => crate::chat::thread_cache::SummaryScope::TopLevel,
    };
    json!({
        "deleted": true,
        "history": crate::chat::thread_cache::list_filtered_summaries(scope, true)
    })
}

pub fn delete_chat_thread(request: Option<Value>) -> Value {
    forget_thread(&request);
    json!({
        "deleted": true,
        "history": crate::chat::thread_cache::list_filtered_summaries(
            crate::chat::thread_cache::SummaryScope::TopLevel,
            false,
        )
    })
}

pub fn delete_agent_chat_thread(request: Option<Value>) -> Value {
    forget_thread(&request);
    let agent_id = body(&request).and_then(|req| req.get("agentId")).and_then(|v| v.as_str());
    let scope = match agent_id {
        Some(id) => crate::chat::thread_cache::SummaryScope::Agent(id),
        None => crate::chat::thread_cache::SummaryScope::TopLevel,
    };
    json!({
        "deleted": true,
        "history": crate::chat::thread_cache::list_filtered_summaries(scope, true)
    })
}

pub fn purge_archived_chat(request: Option<Value>) -> Value {
    if let Some(thread_id) = request_thread_id(&request) {
        purge_archived_thread(&thread_id);
    }
    Value::Null
}


pub fn reorder_agent_chat_tabs(request: Option<Value>) -> Value {
    let req = body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str());
    let ids: Vec<String> = req
        .and_then(|r| r.get("threadIds"))
        .and_then(|v| v.as_array())
        .map(|items| items.iter().filter_map(|v| v.as_str().map(|s| s.to_string())).collect())
        .unwrap_or_default();
    if ids.is_empty() {
        return Value::Null;
    }
    {
        let mut items = threads().lock().unwrap();
        for (index, id) in ids.iter().enumerate() {
            if let Some(thread) = items.iter_mut().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id.as_str())) {
                if let Some(agent_id) = agent_id {
                    if thread.get("profileId").and_then(|v| v.as_str()) != Some(agent_id) {
                        continue;
                    }
                }
                thread["tabOrder"] = json!(index);
            }
        }
    }
    crate::persist::persist_async();
    Value::Null
}

fn truncate_utf8_chars(input: &str, max_bytes: usize) -> String {
    let trimmed = input.trim();
    if trimmed.len() <= max_bytes {
        return trimmed.to_string();
    }
    let mut end = max_bytes.saturating_sub(3);
    while end > 0 && !trimmed.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}...", &trimmed[..end])
}

pub fn inspect_chat_thread_compact(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = request_thread_id(&request) else {
        return json!({
            "ok": false,
            "error": "threadId is required"
        });
    };
    let max_turns = req
        .and_then(|r| r.get("maxTurns"))
        .and_then(Value::as_u64)
        .unwrap_or(4)
        .clamp(1, 12) as usize;
    let max_turn_chars = req
        .and_then(|r| r.get("maxTurnChars"))
        .and_then(Value::as_u64)
        .unwrap_or(600)
        .clamp(200, 1600) as usize;
    let include_tools = req
        .and_then(|r| r.get("includeTools"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let include_subagents = req
        .and_then(|r| r.get("includeSubagents"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    crate::persist::hydrate_thread(&thread_id);
    let exists = threads()
        .lock()
        .unwrap()
        .iter()
        .any(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()));
    if !exists {
        return json!({
            "ok": false,
            "threadId": thread_id,
            "error": "thread not found"
        });
    }

    let thread =
        crate::chat::subagents::project_thread_for_ipc(load_thread(&thread_id, None, "Chat Thread"));
    let title = thread
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Chat");
    let status = thread
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle");
    let provider = thread
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("antigravity");
    let model = thread.get("model").cloned().unwrap_or(Value::Null);
    let workspace_id = thread.get("workspaceId").cloned().unwrap_or(Value::Null);
    let pending_approval = thread.get("pendingApproval").cloned().unwrap_or(Value::Null);
    let pending_user_input = thread.get("pendingUserInput").cloned().unwrap_or(Value::Null);
    let needs_you = !pending_approval.is_null()
        || !pending_user_input.is_null()
        || matches!(status, "pendingApproval" | "waiting");

    let items = thread
        .get("items")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let total_items = items.len();

    let mut last_assistant_item_id: Option<String> = None;
    let mut turns: Vec<Value> = items
        .iter()
        .filter_map(|item| {
            if item
                .get("internalDispatch")
                .and_then(Value::as_bool)
                .unwrap_or(false)
            {
                return None;
            }
            let kind = item
                .get("kind")
                .or_else(|| item.get("role"))
                .and_then(Value::as_str)?;
            if !matches!(kind, "user" | "assistant") {
                return None;
            }
            let text = item.get("text").and_then(Value::as_str)?.trim();
            if text.is_empty() {
                return None;
            }
            let item_id = item
                .get("id")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if kind == "assistant" {
                if let Some(id) = item_id {
                    last_assistant_item_id = Some(id.to_string());
                }
            }
            let mut obj = serde_json::Map::new();
            if let Some(id) = item_id {
                obj.insert("id".into(), json!(id));
            }
            obj.insert("role".into(), json!(kind));
            obj.insert("text".into(), json!(truncate_utf8_chars(text, max_turn_chars)));
            if let Some(ts) = item
                .get("timestamp")
                .or_else(|| item.get("createdAtUnixMs"))
                .or_else(|| item.get("updatedAtUnixMs"))
                .filter(|v| !v.is_null())
            {
                obj.insert("timestamp".into(), ts.clone());
            }
            Some(Value::Object(obj))
        })
        .collect();
    if turns.len() > max_turns {
        turns = turns.split_off(turns.len() - max_turns);
    }

    let mut failed_tools: Vec<Value> = Vec::new();
    let mut active_tools: Vec<Value> = Vec::new();
    if include_tools {
        for item in items {
            let kind = item
                .get("kind")
                .or_else(|| item.get("role"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let has_tool_name = item.get("toolName").and_then(Value::as_str).is_some();
            if !matches!(kind, "tool" | "command" | "error") && !has_tool_name {
                continue;
            }
            let name = item
                .get("toolName")
                .or_else(|| item.get("name"))
                .or_else(|| item.get("title"))
                .or_else(|| item.get("toolKind"))
                .and_then(Value::as_str)
                .unwrap_or(if kind == "error" { "error" } else { "tool" });
            let item_status = item.get("status").and_then(Value::as_str).unwrap_or("");
            let summary = item
                .get("summary")
                .or_else(|| item.get("title"))
                .or_else(|| item.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let err_str = item
                .get("error")
                .or_else(|| item.get("errorMessage"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let is_failed = kind == "error"
                || matches!(item_status, "failed" | "error")
                || !err_str.trim().is_empty();
            let is_active = !is_failed
                && (matches!(item_status, "running" | "pending" | "waiting" | "streaming")
                    || item
                        .get("streaming")
                        .and_then(Value::as_bool)
                        .unwrap_or(false));
            if is_failed {
                let err_val = if err_str.trim().is_empty() {
                    summary
                } else {
                    err_str
                };
                failed_tools.push(json!({
                    "name": name,
                    "summary": truncate_utf8_chars(summary, 240),
                    "error": truncate_utf8_chars(err_val, 320),
                }));
            } else if is_active {
                active_tools.push(json!({
                    "name": name,
                    "status": if item_status.is_empty() { "running" } else { item_status },
                    "summary": truncate_utf8_chars(summary, 240),
                }));
            }
        }
        if failed_tools.len() > 8 {
            failed_tools = failed_tools.split_off(failed_tools.len() - 8);
        }
        if active_tools.len() > 8 {
            active_tools = active_tools.split_off(active_tools.len() - 8);
        }
    }

    let mut subagent_runs: Vec<Value> = Vec::new();
    if include_subagents {
        if let Some(runs) = thread.get("subagentRuns").and_then(Value::as_array) {
            for run in runs {
                let id = run
                    .get("subagentId")
                    .or_else(|| run.get("id"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let role = run
                    .get("role")
                    .and_then(Value::as_str)
                    .unwrap_or("subagent");
                let run_status = run
                    .get("status")
                    .and_then(Value::as_str)
                    .unwrap_or("unknown");
                let summary = run
                    .get("summary")
                    .or_else(|| run.get("findingsSummary"))
                    .or_else(|| run.get("prompt"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let changed_files_count = run
                    .get("changedFilesCount")
                    .and_then(Value::as_u64)
                    .or_else(|| {
                        run.get("changedFiles")
                            .and_then(Value::as_array)
                            .map(|a| a.len() as u64)
                    });
                let mut entry = serde_json::Map::new();
                entry.insert("id".into(), json!(id));
                entry.insert("role".into(), json!(role));
                entry.insert("status".into(), json!(run_status));
                entry.insert("summary".into(), json!(truncate_utf8_chars(summary, 240)));
                if let Some(count) = changed_files_count {
                    entry.insert("changedFilesCount".into(), json!(count));
                }
                subagent_runs.push(Value::Object(entry));
            }
            if subagent_runs.len() > 12 {
                subagent_runs = subagent_runs.split_off(subagent_runs.len() - 12);
            }
        }
    }

    let mut digest_lines = Vec::new();
    digest_lines.push(format!(
        "Thread: {title} (status: {status}, provider: {provider}, model: {}, workspace: {}, items: {total_items})",
        model.as_str().unwrap_or("default"),
        workspace_id.as_str().unwrap_or("none")
    ));
    if !pending_approval.is_null() {
        let appr_title = pending_approval
            .get("title")
            .or_else(|| pending_approval.get("toolName"))
            .and_then(Value::as_str)
            .unwrap_or("pending approval");
        digest_lines.push(format!("Pending Approval: {appr_title}"));
    }
    if !pending_user_input.is_null() {
        let prompt = pending_user_input
            .get("question")
            .or_else(|| pending_user_input.get("title"))
            .and_then(Value::as_str)
            .unwrap_or("pending user input");
        digest_lines.push(format!("Pending User Input: {prompt}"));
    }
    if !failed_tools.is_empty() {
        digest_lines.push("Failed Tools:".to_string());
        for ft in &failed_tools {
            digest_lines.push(format!(
                "- {}: {}",
                ft.get("name").and_then(Value::as_str).unwrap_or("tool"),
                ft.get("error").and_then(Value::as_str).unwrap_or("")
            ));
        }
    }
    if !active_tools.is_empty() {
        digest_lines.push("Active Tools:".to_string());
        for at in &active_tools {
            digest_lines.push(format!(
                "- {} [{}]: {}",
                at.get("name").and_then(Value::as_str).unwrap_or("tool"),
                at.get("status").and_then(Value::as_str).unwrap_or("running"),
                at.get("summary").and_then(Value::as_str).unwrap_or("")
            ));
        }
    }
    if !subagent_runs.is_empty() {
        digest_lines.push("Subagent Runs:".to_string());
        for sr in &subagent_runs {
            digest_lines.push(format!(
                "- {} [{}]: {}",
                sr.get("role").and_then(Value::as_str).unwrap_or("subagent"),
                sr.get("status").and_then(Value::as_str).unwrap_or("unknown"),
                sr.get("summary").and_then(Value::as_str).unwrap_or("")
            ));
        }
    }
    if !turns.is_empty() {
        digest_lines.push("Recent Turns:".to_string());
        for turn in &turns {
            digest_lines.push(format!(
                "[{}] {}",
                turn.get("role").and_then(Value::as_str).unwrap_or("turn"),
                turn.get("text").and_then(Value::as_str).unwrap_or("")
            ));
        }
    }
    let full_digest = truncate_utf8_chars(&digest_lines.join("\n"), 16_000);

    json!({
        "ok": true,
        "threadId": thread_id,
        "title": title,
        "status": status,
        "provider": provider,
        "model": model,
        "workspaceId": workspace_id,
        "pendingApproval": pending_approval,
        "pendingUserInput": pending_user_input,
        "needsYou": needs_you,
        "totalItems": total_items,
        "lastAssistantItemId": last_assistant_item_id,
        "recentTurns": turns,
        "failedTools": failed_tools,
        "activeTools": active_tools,
        "subagentRuns": subagent_runs,
        "fullDigest": full_digest,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn flat_history_filtering_excludes_side_chats_and_settled_children() {
        let agent_id = format!("prof-flat-{}", Uuid::new_v4().simple());
        let side_tid = format!("side-{}", Uuid::new_v4().simple());
        let settled_child_tid = format!("child-idle-{}", Uuid::new_v4().simple());
        let active_child_tid = format!("child-run-{}", Uuid::new_v4().simple());
        let input_child_tid = format!("child-input-{}", Uuid::new_v4().simple());
        let top_tid = format!("top-{}", Uuid::new_v4().simple());

        let agent_side_tid = format!("agent-side-{}", Uuid::new_v4().simple());
        let agent_settled_child_tid = format!("agent-child-idle-{}", Uuid::new_v4().simple());
        let agent_active_child_tid = format!("agent-child-run-{}", Uuid::new_v4().simple());
        let agent_input_child_tid = format!("agent-child-input-{}", Uuid::new_v4().simple());
        let agent_top_tid = format!("agent-top-{}", Uuid::new_v4().simple());

        {
            let mut all = threads().lock().unwrap();
            // General Threads (no profileId) belong exclusively in Threads history.
            all.push(json!({
                "id": side_tid,
                "title": "Side Chat",
                "profileId": Value::Null,
                "provider": "grok",
                "status": "running",
                "sideChat": true,
                "startedByAgent": false,
                "updatedAtUnixMs": 100
            }));
            all.push(json!({
                "id": settled_child_tid,
                "title": "Settled Subagent",
                "profileId": Value::Null,
                "provider": "grok",
                "status": "idle",
                "sideChat": true,
                "startedByAgent": true,
                "parentThreadId": top_tid,
                "updatedAtUnixMs": 200
            }));
            all.push(json!({
                "id": active_child_tid,
                "title": "Active Subagent",
                "profileId": Value::Null,
                "provider": "grok",
                "status": "running",
                "sideChat": true,
                "startedByAgent": true,
                "parentThreadId": top_tid,
                "updatedAtUnixMs": 300
            }));
            all.push(json!({
                "id": input_child_tid,
                "title": "Input Child",
                "profileId": Value::Null,
                "provider": "codex",
                "status": "idle",
                "sideChat": true,
                "startedByAgent": false,
                "parentThreadId": top_tid,
                "pendingUserInput": { "requestId": "req-1", "questions": [] },
                "updatedAtUnixMs": 350
            }));
            all.push(json!({
                "id": top_tid,
                "title": "Top Thread",
                "profileId": Value::Null,
                "provider": "antigravity",
                "status": "idle",
                "updatedAtUnixMs": 400
            }));

            // Agent chats (non-empty profileId) belong exclusively in that Agent's chat list.
            all.push(json!({
                "id": agent_side_tid,
                "title": "Agent Side Chat",
                "profileId": agent_id,
                "provider": "grok",
                "status": "running",
                "sideChat": true,
                "startedByAgent": false,
                "updatedAtUnixMs": 110
            }));
            all.push(json!({
                "id": agent_settled_child_tid,
                "title": "Agent Settled Subagent",
                "profileId": agent_id,
                "provider": "grok",
                "status": "idle",
                "sideChat": true,
                "startedByAgent": true,
                "parentThreadId": agent_top_tid,
                "updatedAtUnixMs": 210
            }));
            all.push(json!({
                "id": agent_active_child_tid,
                "title": "Agent Active Subagent",
                "profileId": agent_id,
                "provider": "grok",
                "status": "running",
                "sideChat": true,
                "startedByAgent": true,
                "parentThreadId": agent_top_tid,
                "updatedAtUnixMs": 310
            }));
            all.push(json!({
                "id": agent_input_child_tid,
                "title": "Agent Input Child",
                "profileId": agent_id,
                "provider": "codex",
                "status": "idle",
                "sideChat": true,
                "startedByAgent": false,
                "parentThreadId": agent_top_tid,
                "pendingUserInput": { "requestId": "req-2", "questions": [] },
                "updatedAtUnixMs": 360
            }));
            all.push(json!({
                "id": agent_top_tid,
                "title": "Agent Top Thread",
                "profileId": agent_id,
                "provider": "antigravity",
                "status": "idle",
                "updatedAtUnixMs": 410
            }));
        }

        let top_res = list_chat_summaries(None);
        let top_ids: Vec<&str> = top_res["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str))
            .collect();
        assert!(!top_ids.contains(&side_tid.as_str()), "ids={top_ids:?}");
        assert!(!top_ids.contains(&settled_child_tid.as_str()), "ids={top_ids:?}");
        assert!(top_ids.contains(&active_child_tid.as_str()), "ids={top_ids:?}");
        assert!(top_ids.contains(&input_child_tid.as_str()), "ids={top_ids:?}");
        assert!(top_ids.contains(&top_tid.as_str()), "ids={top_ids:?}");
        assert!(!top_ids.contains(&agent_top_tid.as_str()), "agent chats must never appear in Threads");
        assert!(!top_ids.contains(&agent_active_child_tid.as_str()), "agent child chats must never appear in Threads");
        assert!(!top_ids.contains(&agent_input_child_tid.as_str()), "agent input chats must never appear in Threads");

        let agent_res = list_agent_chat_summaries(Some(json!({ "agentId": agent_id })));
        let agent_ids: Vec<&str> = agent_res["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str))
            .collect();
        assert!(!agent_ids.contains(&agent_side_tid.as_str()), "ids={agent_ids:?}");
        assert!(!agent_ids.contains(&agent_settled_child_tid.as_str()), "ids={agent_ids:?}");
        assert!(!agent_ids.contains(&agent_active_child_tid.as_str()), "ids={agent_ids:?}");
        assert!(!agent_ids.contains(&agent_input_child_tid.as_str()), "ids={agent_ids:?}");
        assert!(agent_ids.contains(&agent_top_tid.as_str()), "ids={agent_ids:?}");
        assert!(!agent_ids.contains(&top_tid.as_str()), "Threads must never appear in Agent chat summaries");

        threads().lock().unwrap().retain(|t| {
            let id = t.get("id").and_then(Value::as_str).unwrap_or("");
            ![
                side_tid.as_str(),
                settled_child_tid.as_str(),
                active_child_tid.as_str(),
                input_child_tid.as_str(),
                top_tid.as_str(),
                agent_side_tid.as_str(),
                agent_settled_child_tid.as_str(),
                agent_active_child_tid.as_str(),
                agent_input_child_tid.as_str(),
                agent_top_tid.as_str(),
            ]
            .contains(&id)
        });
    }

    #[test]
    fn flat_history_excludes_active_children_of_archived_parents() {
        let arch_parent = format!("arch-parent-{}", Uuid::new_v4().simple());
        let arch_active_child = format!("arch-child-{}", Uuid::new_v4().simple());
        let arch_wait_child = format!("arch-wait-{}", Uuid::new_v4().simple());

        {
            let mut all = threads().lock().unwrap();
            all.push(json!({
                "id": arch_parent,
                "title": "Archived Parent",
                "provider": "antigravity",
                "status": "idle",
                "archivedAtUnixMs": 1794746728540i64,
                "updatedAtUnixMs": 100
            }));
            all.push(json!({
                "id": arch_active_child,
                "title": "Orphan Running Child",
                "provider": "grok",
                "status": "running",
                "sideChat": true,
                "startedByAgent": true,
                "parentThreadId": arch_parent,
                "updatedAtUnixMs": 200
            }));
            all.push(json!({
                "id": arch_wait_child,
                "title": "Orphan Waiting Child",
                "provider": "claude",
                "status": "waiting",
                "startedByAgent": false,
                "parentThreadId": arch_parent,
                "pendingApproval": { "id": "apr-x", "title": "Approve tool" },
                "updatedAtUnixMs": 300
            }));
        }

        let res = list_chat_summaries(None);
        let ids: Vec<&str> = res["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str))
            .collect();
        assert!(!ids.contains(&arch_parent.as_str()), "ids={ids:?}");
        assert!(!ids.contains(&arch_active_child.as_str()), "ids={ids:?}");
        assert!(!ids.contains(&arch_wait_child.as_str()), "ids={ids:?}");

        threads().lock().unwrap().retain(|t| {
            let id = t.get("id").and_then(Value::as_str).unwrap_or("");
            id != arch_parent && id != arch_active_child && id != arch_wait_child
        });
    }

    #[test]
    fn agent_engine_provider_maps_all_chat_engines_without_antigravity_fallback() {
        for engine in [
            "antigravity",
            "grok",
            "codex",
            "claude",
            "cursor",
            "opencode",
            "opencode2",
            "gemini",
            "copilot",
            "kimi",
            "droid",
            "kiro",
            "cline",
            "goose",
            "qwen-code",
            "hermes",
            "aug",
            "devin",
            "omp",
            "kilo",
            "mimo-code",
            "codebuddy",
            "pi",
        ] {
            assert_eq!(agent_engine_provider(Some(engine)), engine, "{engine}");
        }
        assert_eq!(agent_engine_provider(Some("agy")), "antigravity");
        assert_eq!(agent_engine_provider(Some("claude-code")), "claude");
        assert_eq!(agent_engine_provider(Some("open-code")), "opencode");
        assert_eq!(agent_engine_provider(None), "antigravity");
    }

    #[test]
    fn create_chat_routes_preserve_orchestrator_config() {
        let _prefs_lock = crate::chat::threads::test_thread_prefs_lock();
        struct DropThreads(Vec<String>);
        impl Drop for DropThreads {
            fn drop(&mut self) {
                for id in &self.0 {
                    remove_thread(id);
                }
            }
        }

        let mut cleanup = DropThreads(Vec::new());
        let agent_id = format!("agent-orch-{}", Uuid::new_v4().simple());

        let created_agent = create_agent_chat(Some(json!({
            "agentId": agent_id,
            "provider": "antigravity",
            "model": "gemini-pro-orchestrator-neon",
            "mode": "build",
            "orchestrator": {
                "planner": { "modelId": "claude-opus-5-5", "effort": "high" },
                "executor": { "modelId": "claude-sonnet-5-5", "effort": "medium" }
            }
        })));
        if let Some(id) = created_agent.get("id").and_then(Value::as_str) {
            cleanup.0.push(id.to_string());
        }
        assert_eq!(
            created_agent["orchestrator"]["planner"]["modelId"],
            "claude-opus-5-5"
        );
        assert_eq!(
            created_agent["orchestrator"]["executor"]["modelId"],
            "claude-sonnet-5-5"
        );

        let orchestrator_only_agent = create_agent_chat(Some(json!({
            "agentId": agent_id,
            "provider": "antigravity",
            "orchestrator": {
                "planner": { "modelId": "gemini-4-argon", "effort": "low" }
            }
        })));
        if let Some(id) = orchestrator_only_agent.get("id").and_then(Value::as_str) {
            cleanup.0.push(id.to_string());
        }
        assert_eq!(
            orchestrator_only_agent["orchestrator"]["planner"]["modelId"],
            "gemini-4-argon"
        );

        let created_general = create_general_chat(Some(json!({
            "provider": "antigravity",
            "model": "gemini-pro-orchestrator-neon",
            "orchestrator": {
                "planner": { "modelId": "gemini-4-carbon", "effort": "medium" },
                "executor": { "modelId": "gemini-4-neon", "effort": "high" }
            }
        })));
        if let Some(id) = created_general.get("id").and_then(Value::as_str) {
            cleanup.0.push(id.to_string());
        }
        assert_eq!(
            created_general["orchestrator"]["planner"]["modelId"],
            "gemini-4-carbon"
        );
        assert_eq!(
            created_general["orchestrator"]["executor"]["effort"],
            "high"
        );
    }

    #[test]
    fn list_agent_chat_summaries_all_agents_batches_profiles_and_exposes_subagent_counts() {
        let suffix = Uuid::new_v4().simple().to_string();
        let ag1 = format!("agent-batch-1-{suffix}");
        let ag2 = format!("agent-batch-2-{suffix}");
        let t_ag1 = format!("t-ag1-{suffix}");
        let t_ag2 = format!("t-ag2-{suffix}");
        let t_arch = format!("t-ag-arch-{suffix}");
        let t_gen = format!("t-gen-{suffix}");
        {
            let mut all = threads().lock().unwrap();
            all.push(json!({
                "id": t_ag1,
                "profileId": ag1,
                "title": "Agent One Chat",
                "provider": "claude",
                "status": "running",
                "updatedAtUnixMs": 500,
                "subagentRuns": [
                    {
                        "subagentId": "sub-1",
                        "role": "Scout",
                        "prompt": "Explore files",
                        "status": "running",
                        "childThreadId": format!("child-1-{suffix}")
                    },
                    {
                        "subagentId": "sub-1-placeholder",
                        "role": "Scout",
                        "prompt": "Explore files",
                        "status": "running"
                    },
                    {
                        "subagentId": "sub-2",
                        "role": "Reviewer",
                        "prompt": "Check diff",
                        "status": "waiting"
                    },
                    {
                        "subagentId": "sub-3",
                        "role": "Done Worker",
                        "prompt": "Finished task",
                        "status": "completed"
                    }
                ]
            }));
            all.push(json!({
                "id": t_ag2,
                "profileId": ag2,
                "title": "Agent Two Chat",
                "provider": "codex",
                "status": "idle",
                "updatedAtUnixMs": 400
            }));
            all.push(json!({
                "id": t_arch,
                "profileId": ag1,
                "title": "Archived Agent Chat",
                "provider": "claude",
                "archivedAtUnixMs": 100,
                "updatedAtUnixMs": 300
            }));
            all.push(json!({
                "id": t_gen,
                "title": "General Chat",
                "provider": "claude",
                "status": "idle",
                "updatedAtUnixMs": 600
            }));
        }

        let res = list_agent_chat_summaries(Some(json!({ "allAgents": true })));
        let summaries = res["summaries"].as_array().expect("summaries array");
        let found_ag1 = summaries
            .iter()
            .find(|s| s.get("id").and_then(Value::as_str) == Some(t_ag1.as_str()))
            .expect("agent 1 chat included");
        assert_eq!(found_ag1["profileId"], json!(ag1));
        assert_eq!(found_ag1["subagentCount"], json!(3));
        assert_eq!(found_ag1["liveSubagentCount"], json!(2));
        assert_eq!(found_ag1["waitingSubagentCount"], json!(1));

        assert!(
            summaries
                .iter()
                .any(|s| s.get("id").and_then(Value::as_str) == Some(t_ag2.as_str())),
            "agent 2 chat included in batch"
        );
        assert!(
            !summaries
                .iter()
                .any(|s| s.get("id").and_then(Value::as_str) == Some(t_arch.as_str())),
            "archived agent chat excluded"
        );
        assert!(
            !summaries
                .iter()
                .any(|s| s.get("id").and_then(Value::as_str) == Some(t_gen.as_str())),
            "non-agent general chat excluded"
        );

        threads().lock().unwrap().retain(|t| {
            let id = t.get("id").and_then(Value::as_str).unwrap_or("");
            id != t_ag1 && id != t_ag2 && id != t_arch && id != t_gen
        });
    }

    #[test]
    fn mark_chat_thread_read_persists_to_sqlite_for_hydrated_and_stubbed_threads() {
        let suffix = Uuid::new_v4().simple().to_string();
        let tid_hydrated = format!("t-read-hydrated-{suffix}");
        let tid_stub = format!("t-read-stub-{suffix}");
        let tid_already_read_stub = format!("t-read-clean-stub-{suffix}");

        let rev_hydrated_before = crate::persist::next_revision();
        let rev_stub_before = crate::persist::next_revision();
        let rev_clean_before = crate::persist::next_revision();

        let make_thread = |id: &str, rev: &str, updated: i64, unread: bool| {
            json!({
                "id": id,
                "title": "Unread persistence test",
                "provider": "antigravity",
                "status": "idle",
                "unread": unread,
                "revision": rev,
                "createdAtUnixMs": 100_000,
                "updatedAtUnixMs": updated,
                "lastCompletedAtUnixMs": updated,
                "items": [
                    { "id": format!("u-{id}"), "kind": "user", "text": "hello" },
                    { "id": format!("a-{id}"), "kind": "assistant", "text": "done" }
                ]
            })
        };

        let t_hydrated = make_thread(&tid_hydrated, &rev_hydrated_before, 123_456, true);
        let t_stub = make_thread(&tid_stub, &rev_stub_before, 234_567, true);
        let t_clean = make_thread(&tid_already_read_stub, &rev_clean_before, 345_678, false);

        {
            let mut all = threads().lock().unwrap();
            all.push(t_hydrated);
            all.push(t_stub.clone());
            all.push(t_clean.clone());
        }
        persist();

        // Confirm initial disk state has unread = true for both unread threads.
        assert_eq!(
            crate::persist::find_thread_direct(&tid_hydrated)
                .and_then(|t| t.get("unread").and_then(Value::as_bool)),
            Some(true),
            "hydrated thread must start unread in SQLite"
        );
        assert_eq!(
            crate::persist::find_thread_direct(&tid_stub)
                .and_then(|t| t.get("unread").and_then(Value::as_bool)),
            Some(true),
            "stub target thread must start unread in SQLite"
        );

        // Simulate startup / LRU dehydration by replacing the second and third threads with stubs in RAM.
        {
            let mut all = threads().lock().unwrap();
            for t in all.iter_mut() {
                let id = t.get("id").and_then(Value::as_str).unwrap_or("");
                if id == tid_stub || id == tid_already_read_stub {
                    *t = crate::persist::to_thread_stub(t);
                }
            }
        }

        // 1. Marking a hydrated unread thread read must flush unread = false to SQLite without bumping updatedAtUnixMs.
        let res_hydrated = mark_chat_thread_read(Some(json!({ "threadId": tid_hydrated })));
        assert_eq!(res_hydrated["ok"], json!(true));
        assert_eq!(res_hydrated["changed"], json!(true));
        crate::persist::flush_persist_async();

        let disk_hydrated = crate::persist::find_thread_direct(&tid_hydrated)
            .expect("hydrated thread must remain in SQLite");
        assert_eq!(
            disk_hydrated.get("unread").and_then(Value::as_bool),
            Some(false),
            "mark_chat_thread_read must persist unread = false to SQLite for hydrated threads"
        );
        assert_eq!(
            disk_hydrated.get("updatedAtUnixMs").and_then(Value::as_i64),
            Some(123_456),
            "reading a thread must not shift updatedAtUnixMs"
        );
        assert_ne!(
            disk_hydrated.get("revision").and_then(Value::as_str),
            Some(rev_hydrated_before.as_str()),
            "reading an unread thread must advance revision so dirty persistence flushes it"
        );
        assert_eq!(
            disk_hydrated
                .get("items")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(2),
            "hydrated thread items must remain intact on disk"
        );

        // 2. Marking a stubbed unread thread read must hydrate it first and persist unread = false + intact items to SQLite.
        let res_stub = mark_chat_thread_read(Some(json!({ "threadId": tid_stub })));
        assert_eq!(res_stub["ok"], json!(true));
        assert_eq!(res_stub["changed"], json!(true));
        crate::persist::flush_persist_async();

        let disk_stub = crate::persist::find_thread_direct(&tid_stub)
            .expect("stubbed thread must remain in SQLite");
        assert_eq!(
            disk_stub.get("unread").and_then(Value::as_bool),
            Some(false),
            "mark_chat_thread_read must persist unread = false to SQLite for stubbed threads"
        );
        assert_eq!(
            disk_stub.get("updatedAtUnixMs").and_then(Value::as_i64),
            Some(234_567),
            "reading a stubbed thread must not shift updatedAtUnixMs"
        );
        assert_ne!(
            disk_stub.get("revision").and_then(Value::as_str),
            Some(rev_stub_before.as_str()),
            "reading a stubbed unread thread must advance revision"
        );
        assert_eq!(
            disk_stub
                .get("items")
                .and_then(Value::as_array)
                .map(Vec::len),
            Some(2),
            "hydrating before persisting must preserve full thread items on disk"
        );
        let restarted_summary = crate::chat::threads::summary_of(&crate::persist::to_thread_stub(&disk_stub))
            .expect("restarted summary");
        assert_eq!(restarted_summary["unread"], json!(false));
        assert_eq!(restarted_summary["isSettled"], json!(true));

        // 3. Marking an already-read stubbed thread is a no-op and does not needlessly hydrate it.
        let res_clean = mark_chat_thread_read(Some(json!({ "threadId": tid_already_read_stub })));
        assert_eq!(res_clean["ok"], json!(true));
        assert_eq!(res_clean["changed"], json!(false));
        {
            let all = threads().lock().unwrap();
            let clean_in_mem = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid_already_read_stub.as_str()))
                .expect("already-read thread present");
            assert!(
                crate::persist::is_thread_stub(clean_in_mem),
                "already-read stub must not be needlessly hydrated"
            );
            assert_eq!(
                clean_in_mem.get("revision").and_then(Value::as_str),
                Some(rev_clean_before.as_str()),
                "already-read thread revision must remain unchanged"
            );
        }

        // Cleanup
        threads().lock().unwrap().retain(|t| {
            let id = t.get("id").and_then(Value::as_str).unwrap_or("");
            id != tid_hydrated && id != tid_stub && id != tid_already_read_stub
        });
        persist();
    }

    #[test]
    fn inspect_chat_thread_compact_projects_bounded_diagnostics_and_handles_missing_thread() {
        let missing = inspect_chat_thread_compact(Some(json!({
            "threadId": format!("missing-{}", Uuid::new_v4().simple())
        })));
        assert_eq!(missing["ok"], json!(false));

        let tid = format!("inspect-{}", Uuid::new_v4().simple());
        {
            let mut all = threads().lock().unwrap();
            all.push(json!({
                "id": tid,
                "title": "Auth Refactor Thread",
                "status": "pendingApproval",
                "provider": "claude",
                "model": "claude-sonnet-4",
                "workspaceId": "ws-auth",
                "pendingApproval": { "id": "apr-1", "title": "Run cargo test" },
                "items": [
                    { "id": "u1", "kind": "user", "text": "Turn 1 user" },
                    { "id": "a1", "kind": "assistant", "text": "Turn 1 assistant" },
                    { "id": "u2", "kind": "user", "text": "Turn 2 user" },
                    { "id": "a2", "kind": "assistant", "text": "Turn 2 assistant" },
                    { "id": "u-int", "kind": "user", "text": "Hidden wakeup", "internalDispatch": true },
                    { "id": "t-fail", "kind": "tool", "toolName": "run_command", "status": "failed", "summary": "cargo test", "error": "exit code 101" },
                    { "id": "t-act", "kind": "tool", "toolName": "read_file", "status": "running", "summary": "Reading auth.rs" }
                ],
                "subagentRuns": [
                    { "subagentId": "sub-1", "role": "tracker", "status": "completed", "summary": "Mapped auth symbols", "changedFilesCount": 2 }
                ]
            }));
        }

        let compact = inspect_chat_thread_compact(Some(json!({
            "threadId": tid,
            "maxTurns": 2,
            "includeTools": true,
            "includeSubagents": true
        })));
        assert_eq!(compact["ok"], json!(true));
        assert_eq!(compact["title"], json!("Auth Refactor Thread"));
        assert_eq!(compact["needsYou"], json!(true));
        assert_eq!(compact["totalItems"], json!(7));
        let turns = compact["recentTurns"].as_array().unwrap();
        assert_eq!(turns.len(), 2);
        assert_eq!(turns[0]["text"], json!("Turn 2 user"));
        assert_eq!(turns[1]["text"], json!("Turn 2 assistant"));
        assert_eq!(compact["failedTools"].as_array().unwrap().len(), 1);
        assert_eq!(compact["failedTools"][0]["name"], json!("run_command"));
        assert_eq!(compact["failedTools"][0]["error"], json!("exit code 101"));
        assert_eq!(compact["activeTools"].as_array().unwrap().len(), 1);
        assert_eq!(compact["activeTools"][0]["name"], json!("read_file"));
        assert_eq!(compact["subagentRuns"].as_array().unwrap().len(), 1);
        assert_eq!(compact["subagentRuns"][0]["changedFilesCount"], json!(2));
        assert!(compact["fullDigest"].as_str().unwrap().contains("Pending Approval: Run cargo test"));

        let no_tools_no_subs = inspect_chat_thread_compact(Some(json!({
            "threadId": tid,
            "includeTools": false,
            "includeSubagents": false
        })));
        assert_eq!(no_tools_no_subs["failedTools"].as_array().unwrap().len(), 0);
        assert_eq!(no_tools_no_subs["activeTools"].as_array().unwrap().len(), 0);
        assert_eq!(no_tools_no_subs["subagentRuns"].as_array().unwrap().len(), 0);

        threads().lock().unwrap().retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn inspect_chat_thread_compact_supports_max_turn_chars_turn_ids_and_last_assistant_item_id() {
        let tid = format!("inspect-rec-{}", Uuid::new_v4().simple());
        let long_recommendation = format!(
            "Recomendaciones:\n1. {}\n2. {}\n3. Mantener compatibilidad total con sesiones activas.",
            "a".repeat(360),
            "b".repeat(360)
        );
        {
            let mut all = threads().lock().unwrap();
            all.push(json!({
                "id": tid,
                "title": "Argos Context Flow",
                "status": "idle",
                "provider": "claude",
                "workspaceId": "ws-kite",
                "items": [
                    { "id": "u-10", "kind": "user", "text": "Qué recomiendas para el flujo de contexto?" },
                    { "id": "a-11", "kind": "assistant", "text": long_recommendation },
                    { "id": "a-int", "kind": "assistant", "text": "Internal dispatch note", "internalDispatch": true }
                ]
            }));
        }

        // Default preserves 600-char cap while adding id & lastAssistantItemId
        let default_compact = inspect_chat_thread_compact(Some(json!({
            "threadId": tid,
            "maxTurns": 4
        })));
        assert_eq!(default_compact["ok"], json!(true));
        assert_eq!(default_compact["lastAssistantItemId"], json!("a-11"));
        let default_turns = default_compact["recentTurns"].as_array().unwrap();
        assert_eq!(default_turns.len(), 2);
        assert_eq!(default_turns[0]["id"], json!("u-10"));
        assert_eq!(default_turns[1]["id"], json!("a-11"));
        assert!(default_turns[1]["text"].as_str().unwrap().chars().count() <= 600);

        // Custom maxTurnChars preserves full multi-point recommendations past 600 chars
        let wider = inspect_chat_thread_compact(Some(json!({
            "threadId": tid,
            "maxTurns": 4,
            "maxTurnChars": 1200
        })));
        assert_eq!(wider["ok"], json!(true));
        let wider_text = wider["recentTurns"][1]["text"].as_str().unwrap();
        assert!(
            wider_text.contains("3. Mantener compatibilidad total"),
            "expected wider maxTurnChars to preserve recommendation #3, got len {}",
            wider_text.len()
        );

        threads().lock().unwrap().retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    }

    #[test]
    fn list_agent_chat_summaries_supports_pagination_and_exclude_ids_without_hydrating_stubs() {
        crate::persist::initial_state();
        let suffix = Uuid::new_v4().simple().to_string();
        let agent_id = format!("agent-page-{suffix}");
        let mut ids = Vec::new();
        for i in 0..5 {
            ids.push(format!("th-page-{i}-{suffix}"));
        }
        let archived_id = format!("th-page-arch-{suffix}");
        let child_id = format!("th-page-child-{suffix}");

        {
            let mut all = threads().lock().unwrap();
            for (idx, id) in ids.iter().enumerate() {
                all.push(crate::persist::to_thread_stub(&json!({
                    "id": id,
                    "profileId": agent_id,
                    "title": format!("Thread {idx}"),
                    "status": "idle",
                    "unread": false,
                    "updatedAtUnixMs": 1_000 + (idx as i64) * 100,
                    "items": []
                })));
            }
            all.push(crate::persist::to_thread_stub(&json!({
                "id": archived_id,
                "profileId": agent_id,
                "title": "Archived",
                "status": "idle",
                "archivedAtUnixMs": 1_700_000_000_000i64,
                "items": []
            })));
            all.push(crate::persist::to_thread_stub(&json!({
                "id": child_id,
                "profileId": agent_id,
                "parentThreadId": ids[0],
                "startedByAgent": true,
                "title": "Child",
                "status": "idle",
                "items": []
            })));
        }

        // 1. Omitted offset/limit returns all 5 summaries + totalCount=5, hasMore=false.
        let full = list_agent_chat_summaries(Some(json!({ "agentId": agent_id })));
        let full_arr = full["summaries"].as_array().expect("summaries array");
        assert_eq!(full_arr.len(), 5);
        assert_eq!(full["totalCount"], json!(5));
        assert_eq!(full["hasMore"], json!(false));

        let ordered_ids: Vec<String> = full_arr
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();

        // 2. Paginated pages (offset=0,2,4 with limit=2).
        let page1 = list_agent_chat_summaries(Some(json!({
            "agentId": agent_id,
            "offset": 0,
            "limit": 2
        })));
        assert_eq!(page1["totalCount"], json!(5));
        assert_eq!(page1["hasMore"], json!(true));
        let p1_ids: Vec<String> = page1["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert_eq!(p1_ids, ordered_ids[0..2]);

        let page2 = list_agent_chat_summaries(Some(json!({
            "agentId": agent_id,
            "offset": 2,
            "limit": 2
        })));
        assert_eq!(page2["totalCount"], json!(5));
        assert_eq!(page2["hasMore"], json!(true));
        let p2_ids: Vec<String> = page2["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert_eq!(p2_ids, ordered_ids[2..4]);

        let page3 = list_agent_chat_summaries(Some(json!({
            "agentId": agent_id,
            "offset": 4,
            "limit": 2
        })));
        assert_eq!(page3["totalCount"], json!(5));
        assert_eq!(page3["hasMore"], json!(false));
        let p3_ids: Vec<String> = page3["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert_eq!(p3_ids, ordered_ids[4..5]);

        // 3. excludeIds deduplicates top-3 without skipping remaining items.
        let excluded = list_agent_chat_summaries(Some(json!({
            "agentId": agent_id,
            "excludeIds": [&ordered_ids[0], &ordered_ids[2], &ordered_ids[4]],
            "offset": 0,
            "limit": 2
        })));
        assert_eq!(excluded["totalCount"], json!(5));
        assert_eq!(excluded["hasMore"], json!(false));
        let ex_ids: Vec<String> = excluded["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert_eq!(ex_ids, vec![ordered_ids[1].clone(), ordered_ids[3].clone()]);

        // 4. Verify all stub threads remained unhydrated.
        {
            let all = threads().lock().unwrap();
            for id in &ids {
                let t = all
                    .iter()
                    .find(|t| t.get("id").and_then(Value::as_str) == Some(id.as_str()))
                    .unwrap();
                assert!(
                    crate::persist::is_thread_stub(t),
                    "list_agent_chat_summaries must not hydrate stub thread {id}"
                );
            }
        }

        // Cleanup
        threads().lock().unwrap().retain(|t| {
            t.get("profileId").and_then(Value::as_str) != Some(agent_id.as_str())
        });
    }
}
