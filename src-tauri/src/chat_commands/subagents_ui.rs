use crate::chat::{
    apply_launch_choices, archived_at_ms, cancel_turn, configure_thread, create_thread, history, live_turns,
    load_thread, parse_attachments, provider_models_for, provider_ok, read_turn_updates, recover_thread,
    release_staged_attachment, remove_thread, rename_thread, set_agent_model, set_agent_plan, set_pinned,
    stage_blob_attachment, stage_dropped_path, stage_dropped_paths, start_turn_with_binding, touch,
    SendBinding, ThreadEventLog,
};
use crate::persist::{body, load_grid, persist, save_grid, threads};
use serde_json::{json, Value};
use uuid::Uuid;

pub fn get_thread_subagent_detail(request: Option<Value>) -> Value {
    let req = body(&request);
    let thread_id = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let subagent_id = req
        .and_then(|r| r.get("subagentId").or_else(|| r.get("subagent_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(tid), Some(sid)) = (thread_id, subagent_id) else {
        return json!({ "error": "threadId and subagentId are required" });
    };
    crate::chat::subagents::build_subagent_detail(tid, sid).unwrap_or(Value::Null)
}

pub fn list_all_subagent_runs(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let thread_id = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(120);
    let include_history = req
        .and_then(|r| r.get("includeHistory").or_else(|| r.get("include_history")))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let active_thread_ids: std::collections::HashSet<String> = req
        .and_then(|r| r.get("activeThreadIds").or_else(|| r.get("active_thread_ids")))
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
    crate::chat::subagents::list_all_subagent_runs_snapshot_with_options(
        crate::chat::subagents::GlobalSubagentRunsOptions {
            workspace_id,
            thread_id,
            limit,
            include_history,
            active_thread_ids: if active_thread_ids.is_empty() {
                None
            } else {
                Some(&active_thread_ids)
            },
            session_started_at_ms: None,
        },
    )
}

fn build_swarm_state_with_attention(tid: &str) -> Value {
    let mut val = crate::chat::subagents::build_swarm_state(tid);
    if let Ok(mut state) = serde_json::from_value::<crate::chat::subagents::SwarmState>(val.clone()) {
        state.system_attention =
            crate::chat::swarm::compute_system_attention(&state, crate::chat::utils::now_ms());
        if let Ok(updated) = serde_json::to_value(&state) {
            val = updated;
        }
    }
    val
}

pub fn get_thread_swarm_state(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(tid) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "error": "threadId is required" });
    };
    build_swarm_state_with_attention(tid)
}

pub fn send_subagent_message(request: Option<Value>) -> Value {
    let req = body(&request);
    let tid = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let sid = req
        .and_then(|r| r.get("subagentId").or_else(|| r.get("subagent_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let message = req
        .and_then(|r| r.get("message"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(tid), Some(sid), Some(msg)) = (tid, sid, message) else {
        return json!({ "error": "threadId, subagentId, and non-empty message are required" });
    };
    match crate::chat::subagents::steer_subagent_thread(tid, sid, msg) {
        Ok(run) => json!({ "ok": true, "run": run }),
        Err(error) => json!({ "error": error }),
    }
}

pub fn stop_subagent_run(request: Option<Value>) -> Value {
    let req = body(&request);
    let tid = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let sid = req
        .and_then(|r| r.get("subagentId").or_else(|| r.get("subagent_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(tid), Some(sid)) = (tid, sid) else {
        return json!({ "error": "threadId and subagentId are required" });
    };
    match crate::chat::subagents::cancel_subagent_thread(tid, sid) {
        Ok(run) => json!({ "ok": true, "run": run }),
        Err(error) => json!({ "error": error }),
    }
}

pub fn swarm_post_from_ui(request: Option<Value>) -> Value {
    let req = body(&request);
    let tid = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let message = req
        .and_then(|r| r.get("message"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let channel = req
        .and_then(|r| r.get("channel"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let (Some(tid), Some(msg)) = (tid, message) else {
        return json!({ "error": "threadId and non-empty message are required" });
    };
    let from = format!("thread:{tid}");
    match crate::chat::swarm::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::Post {
            channel,
            text: msg.to_string(),
        },
        &from,
        None,
        None,
    ) {
        Ok(result) => json!({
            "ok": true,
            "result": result,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_switch_worker_model(request: Option<Value>) -> Value {
    let req = body(&request);
    let tid = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let name = req
        .and_then(|r| r.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = req
        .and_then(|r| r.get("model"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let raw_provider = req
        .and_then(|r| r.get("provider"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let provider = match raw_provider {
        Some(raw) => match crate::dispatch::cli::canonical_thread_provider(raw) {
            Some(canon) => Some(canon.to_string()),
            None => return json!({ "error": "invalid provider" }),
        },
        None => None,
    };
    let raw_effort = req
        .and_then(|r| r.get("effort"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let effort = match raw_effort {
        Some(raw) => match crate::dispatch::cli::normalize_effort(raw) {
            Some(norm) => Some(norm),
            None => return json!({ "error": "invalid effort" }),
        },
        None => None,
    };
    let override_stack = req
        .and_then(|r| r.get("overrideStack").or_else(|| r.get("override_stack")))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let (Some(tid), Some(name), Some(model)) = (tid, name, model) else {
        return json!({ "error": "threadId, name, and model are required" });
    };
    let settings = crate::subagent_settings::get_subagent_settings();
    let effective_provider = provider.clone().or_else(|| {
        let all = crate::persist::threads().lock().ok()?;
        let coord = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))?;
        if name.eq_ignore_ascii_case("coordinator") {
            return coord
                .get("provider")
                .or_else(|| coord.get("engine"))
                .and_then(Value::as_str)
                .map(str::to_string);
        }
        coord
            .get("swarmState")
            .and_then(|s| s.get("members"))
            .and_then(Value::as_array)?
            .iter()
            .find(|m| {
                m.get("name")
                    .and_then(Value::as_str)
                    .is_some_and(|n| n.eq_ignore_ascii_case(name))
            })
            .and_then(|m| m.get("provider").and_then(Value::as_str).map(str::to_string))
    });
    if let Err(detail) = crate::subagent_settings::check_stack_policy(
        &settings,
        effective_provider.as_deref(),
        Some(model),
        override_stack,
    ) {
        return json!({ "error": detail });
    }
    let from = format!("thread:{tid}");
    match crate::chat::swarm::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::Model {
            name: name.to_string(),
            provider,
            model: model.to_string(),
            effort,
            override_stack,
        },
        &from,
        None,
        None,
    ) {
        Ok(result) => json!({
            "ok": true,
            "result": result,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_kill_worker_from_ui(request: Option<Value>) -> Value {
    let req = body(&request);
    let tid = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let name = req
        .and_then(|r| r.get("name"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(tid), Some(name)) = (tid, name) else {
        return json!({ "error": "threadId and name are required" });
    };
    let from = format!("thread:{tid}");
    match crate::chat::swarm::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::Kill {
            name: name.to_string(),
        },
        &from,
        None,
        None,
    ) {
        Ok(result) => json!({
            "ok": true,
            "result": result,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_mark_read_from_ui(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(tid) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "error": "threadId is required" });
    };
    let seq = req.and_then(|r| r.get("seq")).and_then(Value::as_u64);
    match crate::chat::swarm::mark_swarm_read(tid, seq) {
        Ok(human_last_read_seq) => json!({
            "ok": true,
            "humanLastReadSeq": human_last_read_seq,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_channel_action_from_ui(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(tid) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "error": "threadId is required" });
    };
    let raw_action = req
        .and_then(|r| r.get("action"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let action = match raw_action.to_ascii_lowercase().as_str() {
        "create" => crate::dispatch::cli::SwarmChannelAction::Create,
        "subscribe" => crate::dispatch::cli::SwarmChannelAction::Subscribe,
        "unsubscribe" => crate::dispatch::cli::SwarmChannelAction::Unsubscribe,
        "archive" => crate::dispatch::cli::SwarmChannelAction::Archive,
        "list" => crate::dispatch::cli::SwarmChannelAction::List,
        _ => return json!({ "error": "Invalid channel action" }),
    };
    let channel = req
        .and_then(|r| r.get("channel"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let topic = req
        .and_then(|r| r.get("topic"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let member = req
        .and_then(|r| r.get("member").or_else(|| r.get("name")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let from = format!("thread:{tid}");
    match crate::chat::swarm::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::Channel {
            action,
            channel,
            topic,
            member,
        },
        &from,
        None,
        None,
    ) {
        Ok(result) => json!({
            "ok": true,
            "result": result,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_save_overview_from_ui(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(tid) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "error": "threadId is required" });
    };
    let view_json = req
        .and_then(|r| r.get("viewJson").or_else(|| r.get("view_json")))
        .and_then(|v| match v {
            Value::String(s) => {
                let trimmed = s.trim();
                if trimmed.is_empty() {
                    None
                } else {
                    Some(trimmed.to_string())
                }
            }
            Value::Null => None,
            other => serde_json::to_string(other).ok(),
        });
    let view_html = req
        .and_then(|r| r.get("viewHtml").or_else(|| r.get("view_html")))
        .and_then(Value::as_str)
        .map(str::to_string);
    if view_json.is_none() && view_html.is_none() {
        return json!({ "error": "viewJson or viewHtml is required" });
    }
    let from = format!("thread:{tid}");
    match crate::chat::swarm::execute_swarm_action(
        &crate::dispatch::cli::SwarmCommand::View {
            view_json,
            view_html,
        },
        &from,
        None,
        None,
    ) {
        Ok(result) => json!({
            "ok": true,
            "result": result,
            "swarmState": build_swarm_state_with_attention(tid),
        }),
        Err(err) => json!({ "error": err.code() }),
    }
}

pub fn swarm_get_role_analytics(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let min_count = req
        .and_then(|r| r.get("minCount").or_else(|| r.get("min_count")))
        .and_then(Value::as_u64)
        .map(|n| (n as usize).max(1))
        .unwrap_or(2);
    let analytics = crate::chat::swarm::telemetry::analyze_swarm_role_telemetry(
        workspace_path.as_deref(),
        min_count,
    );
    json!({
        "ok": true,
        "analytics": analytics,
    })
}

fn resolve_workspace_path_from_req(req: Option<&Value>) -> Option<std::path::PathBuf> {
    let explicit = req
        .and_then(|r| r.get("workspacePath").or_else(|| r.get("workspace_path")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(path) = explicit {
        return Some(std::path::PathBuf::from(path));
    }
    let workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            load_grid()
                .get("grid")
                .and_then(|g| g.get("activeWorkspaceId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    workspace_id
        .as_deref()
        .and_then(crate::persist::workspace_path)
        .map(std::path::PathBuf::from)
}

pub fn get_subagent_settings(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let refresh_providers = req
        .and_then(|r| r.get("refreshProviders").or_else(|| r.get("refresh_providers")))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let settings = crate::subagent_settings::get_subagent_settings();
    let discovery = if refresh_providers {
        crate::chat::models::discover_thread_providers_with_settings(false, &settings)
    } else {
        crate::chat::models::discover_thread_providers_fast(&settings)
    };
    let providers = discovery.get("providers").cloned().unwrap_or_else(|| json!([]));
    let roles = crate::subagent_settings::list_roles(workspace_path.as_deref());
    json!({
        "ok": true,
        "settings": settings,
        "providers": providers,
        "roles": roles,
        "workspacePath": workspace_path.as_ref().map(|p| p.to_string_lossy().to_string()),
    })
}

pub fn save_subagent_settings(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let apply_existing = req
        .and_then(|r| {
            r.get("applyAccessModeToExisting")
                .or_else(|| r.get("apply_access_mode_to_existing"))
        })
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let raw_settings = req
        .and_then(|r| r.get("settings").cloned())
        .or_else(|| req.cloned())
        .unwrap_or(Value::Null);
    let parsed: crate::subagent_settings::SubagentSettings =
        match serde_json::from_value(raw_settings) {
            Ok(v) => v,
            Err(err) => return json!({ "error": format!("Invalid subagent settings: {err}") }),
        };
    match crate::subagent_settings::save_subagent_settings(parsed) {
        Ok(settings) => {
            let applied_counts = if apply_existing {
                let (agents_updated, routines_updated, threads_updated) =
                    crate::agents::apply_global_access_mode_to_existing(
                        settings.effective_default_access_mode(),
                    );
                Some(json!({
                    "agentsUpdated": agents_updated,
                    "routinesUpdated": routines_updated,
                    "threadsUpdated": threads_updated,
                }))
            } else {
                None
            };
            let discovery = crate::chat::models::reproject_cached_thread_providers_with_settings(&settings);
            let providers = discovery.get("providers").cloned().unwrap_or_else(|| json!([]));
            let roles = crate::subagent_settings::list_roles(workspace_path.as_deref());
            let mut response = json!({
                "ok": true,
                "settings": settings,
                "providers": providers,
                "roles": roles,
                "workspacePath": workspace_path.as_ref().map(|p| p.to_string_lossy().to_string()),
            });
            if let Some(counts) = applied_counts {
                response["appliedCounts"] = counts;
            }
            response
        }
        Err(err) => json!({ "error": err }),
    }
}

pub fn list_subagent_roles(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let roles = crate::subagent_settings::list_roles(workspace_path.as_deref());
    json!({
        "ok": true,
        "roles": roles,
        "workspacePath": workspace_path.as_ref().map(|p| p.to_string_lossy().to_string()),
    })
}

pub fn save_subagent_role(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let raw_role = req
        .and_then(|r| r.get("role").cloned())
        .or_else(|| req.cloned())
        .unwrap_or(Value::Null);
    let input: crate::subagent_settings::SaveSubagentRoleInput =
        match serde_json::from_value(raw_role) {
            Ok(v) => v,
            Err(err) => return json!({ "error": format!("Invalid role payload: {err}") }),
        };
    match crate::subagent_settings::save_role(workspace_path.as_deref(), input) {
        Ok(role) => {
            let _ = crate::dispatch::cli::install_dispatch_skill();
            let roles = crate::subagent_settings::list_roles(workspace_path.as_deref());
            json!({
                "ok": true,
                "role": role,
                "roles": roles,
            })
        }
        Err(err) => json!({ "error": err }),
    }
}

pub fn delete_subagent_role(request: Option<Value>) -> Value {
    let req = body(&request);
    let workspace_path = resolve_workspace_path_from_req(req);
    let scope = req
        .and_then(|r| r.get("scope"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let slug = req
        .and_then(|r| r.get("slug"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (Some(scope), Some(slug)) = (scope, slug) else {
        return json!({ "error": "scope and slug are required" });
    };
    match crate::subagent_settings::delete_role(workspace_path.as_deref(), scope, slug) {
        Ok(()) => {
            let _ = crate::dispatch::cli::install_dispatch_skill();
            let roles = crate::subagent_settings::list_roles(workspace_path.as_deref());
            json!({
                "ok": true,
                "roles": roles,
            })
        }
        Err(err) => json!({ "error": err }),
    }
}

fn resolve_antigravity_cli_app_data() -> Option<std::path::PathBuf> {
    if let Ok(raw) = std::env::var("ANTIGRAVITY_SIDECAR_APP_DATA_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty()
            && trimmed == raw
            && !raw.contains(['\0', ',', ';'])
            && std::path::Path::new(trimmed).is_absolute()
        {
            return Some(std::path::PathBuf::from(trimmed));
        }
    }
    Some(
        crate::chat::utils::user_home_dir()
            .join(".gemini")
            .join("antigravity-cli"),
    )
}

fn is_valid_v1_actor_segment(seg: &str) -> bool {
    let valid_part = |part: &str| -> bool {
        let bytes = part.as_bytes();
        !bytes.is_empty()
            && bytes.len() <= 64
            && bytes[0].is_ascii_alphanumeric()
            && bytes
                .iter()
                .all(|b| b.is_ascii_alphanumeric() || matches!(*b, b'_' | b'.' | b'-'))
    };
    match seg.split_once('@') {
        Some((user, host)) => !host.contains('@') && valid_part(user) && valid_part(host),
        None => valid_part(seg),
    }
}

fn is_valid_native_swarm_conv_id(id: &str) -> bool {
    if id.is_empty() || id.contains("..") || id.contains('\\') || id.contains('\0') {
        return false;
    }
    if id.len() >= 8 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-') {
        return true;
    }
    let Some(rest) = id.strip_prefix("v1/") else {
        return false;
    };
    let parts: Vec<&str> = rest.split('/').collect();
    if parts.len() != 3 {
        return false;
    }
    let (realm, actor, leaf) = (parts[0], parts[1], parts[2]);
    let realm_ok = (1..=64).contains(&realm.len())
        && realm
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    let leaf_ok = (1..=128).contains(&leaf.len())
        && leaf.as_bytes()[0].is_ascii_alphanumeric()
        && leaf
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    realm_ok && is_valid_v1_actor_segment(actor) && leaf_ok
}

fn resolve_brain_subpath(
    app_data: &std::path::Path,
    conv_id: &str,
    rel: &[&str],
) -> Option<std::path::PathBuf> {
    if !is_valid_native_swarm_conv_id(conv_id) {
        return None;
    }
    let brain_root = app_data.join("brain");
    let mut conv_dir = brain_root.clone();
    for seg in conv_id.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        conv_dir.push(seg);
    }
    let mut target = conv_dir.clone();
    for seg in rel {
        if seg.is_empty() || *seg == "." || *seg == ".." || seg.contains(['/', '\\', '\0']) {
            return None;
        }
        target.push(seg);
    }
    if brain_root.exists() {
        let canon_root = std::fs::canonicalize(&brain_root).ok()?;
        if conv_dir.exists() {
            let canon_conv = std::fs::canonicalize(&conv_dir).ok()?;
            if !canon_conv.starts_with(&canon_root) {
                return None;
            }
        }
        if target.exists() {
            let canon_target = std::fs::canonicalize(&target).ok()?;
            if !canon_target.starts_with(&canon_root) {
                return None;
            }
        }
    }
    Some(target)
}

fn is_antigravity_provider(raw: Option<&str>) -> bool {
    raw.map(str::trim)
        .is_some_and(|p| p.eq_ignore_ascii_case("antigravity") || p.eq_ignore_ascii_case("agy"))
}

fn find_member_in_members_json(
    members_path: &std::path::Path,
    conv_id: &str,
) -> Option<(String, Option<String>, Option<String>)> {
    let raw = std::fs::read_to_string(members_path).ok()?;
    let parsed: Value = serde_json::from_str(&raw).ok()?;
    let members = parsed.get("members").and_then(Value::as_object)?;
    for (name, entry) in members {
        let cid = entry
            .get("conversation_id")
            .or_else(|| entry.get("conversationId"))
            .and_then(Value::as_str)
            .map(str::trim);
        if cid == Some(conv_id) {
            let role = entry
                .get("role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let model = entry
                .get("model")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            return Some((name.clone(), role, model));
        }
    }
    None
}

fn scan_brain_members_for_conv(
    app_data: &std::path::Path,
    conv_id: &str,
) -> Option<(String, Option<String>, Option<String>)> {
    let brain_root = app_data.join("brain");
    let entries = std::fs::read_dir(&brain_root).ok()?;
    for entry in entries.flatten().take(128) {
        let dir_name = entry.file_name();
        let Some(dir_str) = dir_name.to_str() else {
            continue;
        };
        if !is_valid_native_swarm_conv_id(dir_str) {
            continue;
        }
        let Some(members_path) =
            resolve_brain_subpath(app_data, dir_str, &[".system_generated", "swarm", "members.json"])
        else {
            continue;
        };
        if members_path.is_file() {
            if let Some(found) = find_member_in_members_json(&members_path, conv_id) {
                return Some(found);
            }
        }
    }
    None
}

fn has_native_swarm_on_disk(app_data: &std::path::Path, conv_id: &str) -> bool {
    if resolve_brain_subpath(app_data, conv_id, &[".system_generated", "swarm"])
        .is_some_and(|dir| dir.is_dir())
    {
        return true;
    }
    scan_brain_members_for_conv(app_data, conv_id).is_some()
}

fn parse_native_swarm_transcript(content: &str, conv_id: &str) -> Vec<Value> {
    const MAX_IMPORTED_ITEMS: usize = 200;
    let mut items = crate::chat::subagents::parse_transcript_jsonl(content, conv_id);
    for item in &mut items {
        if let Some(obj) = item.as_object_mut() {
            obj.remove("_appendDelta");
            obj.insert("streaming".to_string(), json!(false));
        }
    }
    if items.is_empty() && !content.trim().is_empty() {
        for (idx, line) in content.lines().enumerate() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let Ok(val) = serde_json::from_str::<Value>(trimmed) else {
                continue;
            };
            let Some(role) = val.get("role").and_then(Value::as_str).map(str::trim) else {
                continue;
            };
            let kind = match role.to_ascii_lowercase().as_str() {
                "user" | "human" => "user",
                "assistant" | "model" => "assistant",
                "thought" | "reasoning" => "reasoning",
                _ => continue,
            };
            let text = val
                .get("content")
                .or_else(|| val.get("text"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let cleaned = crate::chat::threads::sanitize_chat_text(text);
            if !cleaned.trim().is_empty() {
                let id = format!("native_swarm_{conv_id}_{idx}");
                items.push(crate::chat::threads::chat_item(&id, kind, &cleaned, false));
            }
        }
    }
    if items.len() > MAX_IMPORTED_ITEMS {
        items = items.split_off(items.len() - MAX_IMPORTED_ITEMS);
    }
    items
}

pub(crate) fn chat_get_thread_native_swarm_info_in(
    request: Option<Value>,
    app_data_override: Option<&std::path::Path>,
) -> Value {
    let req = body(&request);
    let Some(tid) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "ok": false, "error": "threadId is required" });
    };
    crate::persist::hydrate_thread(tid);
    let (provider, provider_session_id) = {
        let all = threads().lock().unwrap();
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
            .map(|t| {
                let p = t
                    .get("provider")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let psid = t
                    .get("providerSessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                (p, psid)
            })
            .unwrap_or((None, None))
    };

    let app_data = app_data_override
        .map(std::path::Path::to_path_buf)
        .or_else(resolve_antigravity_cli_app_data);
    let has_native_swarm = is_antigravity_provider(provider.as_deref())
        && provider_session_id.as_deref().is_some_and(|sid| {
            is_valid_native_swarm_conv_id(sid)
                && app_data
                    .as_deref()
                    .is_some_and(|ad| has_native_swarm_on_disk(ad, sid))
        });

    json!({
        "ok": true,
        "threadId": tid,
        "provider": provider,
        "providerSessionId": provider_session_id,
        "hasNativeSwarm": has_native_swarm,
        "sidecarId": "swarm/swarm_board",
    })
}

pub fn chat_get_thread_native_swarm_info(request: Option<Value>) -> Value {
    chat_get_thread_native_swarm_info_in(request, None)
}

pub(crate) fn chat_open_native_swarm_conversation_in(
    request: Option<Value>,
    app_data_override: Option<&std::path::Path>,
) -> Value {
    let req = body(&request);
    let Some(conv_id) = req
        .and_then(|r| r.get("conversationId").or_else(|| r.get("conversation_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return json!({ "ok": false, "error": "conversationId is required" });
    };
    if !is_valid_native_swarm_conv_id(conv_id) {
        return json!({ "ok": false, "error": "Invalid conversationId" });
    }
    let parent_thread_id = req
        .and_then(|r| r.get("parentThreadId").or_else(|| r.get("parent_thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let explicit_workspace_id = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    // Step A: Match existing non-archived Kite thread with providerSessionId == conversationId.
    {
        let all = threads().lock().unwrap();
        if let Some(existing_id) = all
            .iter()
            .filter(|t| {
                archived_at_ms(t).is_none()
                    && t.get("providerSessionId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        == Some(conv_id)
            })
            .filter_map(|t| t.get("id").and_then(Value::as_str).map(str::to_string))
            .next()
        {
            return json!({
                "ok": true,
                "threadId": existing_id,
                "existing": true,
            });
        }
    }

    if let Some(ref pid) = parent_thread_id {
        crate::persist::hydrate_thread(pid);
    }

    let (
        parent_provider_session_id,
        parent_workspace_id,
        parent_profile_id,
        parent_working_dir,
        parent_swarm_id,
    ) = if let Some(ref pid) = parent_thread_id {
        let all = threads().lock().unwrap();
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(pid.as_str()))
            .map(|p| {
                let psid = p
                    .get("providerSessionId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let ws_id = p
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let prof_id = p
                    .get("profileId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let cwd = p
                    .get("worktreePath")
                    .or_else(|| p.get("workingDirectory"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                let sw_id = p
                    .get("swarmId")
                    .or_else(|| p.pointer("/swarmState/swarmId"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                (psid, ws_id, prof_id, cwd, sw_id)
            })
            .unwrap_or((None, None, None, None, None))
    } else {
        (None, None, None, None, None)
    };

    let app_data = app_data_override
        .map(std::path::Path::to_path_buf)
        .or_else(resolve_antigravity_cli_app_data);

    let mut member_name: Option<String> = None;
    let mut member_role: Option<String> = None;
    let mut member_model: Option<String> = None;
    let mut items: Vec<Value> = Vec::new();

    if let Some(ref ad) = app_data {
        if resolve_brain_subpath(ad, conv_id, &[]).is_none() {
            return json!({ "ok": false, "error": "Invalid conversationId path" });
        }
        let found_member = parent_provider_session_id
            .as_deref()
            .and_then(|psid| {
                resolve_brain_subpath(ad, psid, &[".system_generated", "swarm", "members.json"])
            })
            .and_then(|p| find_member_in_members_json(&p, conv_id))
            .or_else(|| scan_brain_members_for_conv(ad, conv_id));
        if let Some((name, role, model)) = found_member {
            member_name = Some(name);
            member_role = role;
            member_model = model;
        }
        if let Some(transcript_path) =
            resolve_brain_subpath(ad, conv_id, &[".system_generated", "logs", "transcript.jsonl"])
        {
            if transcript_path.is_file() {
                if let Ok(raw) = std::fs::read_to_string(&transcript_path) {
                    items = parse_native_swarm_transcript(&raw, conv_id);
                }
            }
        }
    }

    let resolved_ws_id = explicit_workspace_id.or(parent_workspace_id);
    let title = match member_name.as_deref() {
        Some(name) => format!("@{name} — Native Swarm"),
        None => "Native Swarm Worker".to_string(),
    };
    let new_id = Uuid::new_v4().to_string();
    let mut thread = crate::chat::threads::blank_thread(
        &new_id,
        parent_profile_id.as_deref(),
        &title,
        "antigravity",
        resolved_ws_id.as_deref(),
    );
    thread["providerSessionId"] = json!(conv_id);
    thread["startedByAgent"] = json!(true);
    thread["sideChat"] = json!(true);
    if let Some(ref pid) = parent_thread_id {
        thread["parentThreadId"] = json!(pid);
        thread["swarmParentThreadId"] = json!(pid);
    }
    if let Some(ref mname) = member_name {
        thread["swarmMemberName"] = json!(mname);
    }
    if let Some(ref role) = member_role {
        thread["subagentRole"] = json!(role);
    }
    if let Some(ref model) = member_model {
        thread["model"] = json!(model);
    }
    if let Some(ref dir) = parent_working_dir {
        thread["workingDirectory"] = json!(dir);
    }
    if let Some(ref sid) = parent_swarm_id {
        thread["swarmId"] = json!(sid);
    }
    thread["items"] = Value::Array(items);

    {
        let mut all = threads().lock().unwrap();
        if let Some(existing_id) = all
            .iter()
            .filter(|t| {
                archived_at_ms(t).is_none()
                    && t.get("providerSessionId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        == Some(conv_id)
            })
            .filter_map(|t| t.get("id").and_then(Value::as_str).map(str::to_string))
            .next()
        {
            return json!({
                "ok": true,
                "threadId": existing_id,
                "existing": true,
            });
        }
        all.push(thread.clone());
    }
    crate::chat::thread_index::index_thread(&thread);
    persist();

    let event_payload = json!({
        "threadId": new_id,
        "workspaceId": resolved_ws_id,
        "title": title,
        "open": true,
    });
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit("chat:thread-created", event_payload.clone());
    }
    crate::core_daemon::broadcast_daemon_ui_event("chat:thread-created", event_payload);

    json!({
        "ok": true,
        "threadId": new_id,
        "existing": false,
        "memberName": member_name,
    })
}

pub fn chat_open_native_swarm_conversation(request: Option<Value>) -> Value {
    chat_open_native_swarm_conversation_in(request, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct CleanupThread(String);
    impl Drop for CleanupThread {
        fn drop(&mut self) {
            remove_thread(&self.0);
        }
    }

    struct CleanupDir(std::path::PathBuf);
    impl Drop for CleanupDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn native_swarm_info_detects_coordinator_swarm_dir() {
        let root = std::env::temp_dir().join(format!(
            "kite-native-swarm-info-{}",
            Uuid::new_v4().simple()
        ));
        let _dir_cleanup = CleanupDir(root.clone());
        let coord_conv = "11111111-2222-3333-4444-555555555555";
        let swarm_dir = root
            .join("brain")
            .join(coord_conv)
            .join(".system_generated")
            .join("swarm");
        std::fs::create_dir_all(&swarm_dir).unwrap();

        let tid = format!("native-info-{}", Uuid::new_v4().simple());
        let _t_cleanup = CleanupThread(tid.clone());
        let mut thread = crate::chat::threads::blank_thread(&tid, None, "Swarm Coord", "antigravity", None);
        thread["providerSessionId"] = json!(coord_conv);
        threads().lock().unwrap().push(thread);

        let info = chat_get_thread_native_swarm_info_in(
            Some(json!({ "threadId": tid })),
            Some(&root),
        );
        assert_eq!(info["ok"], true);
        assert_eq!(info["provider"], "antigravity");
        assert_eq!(info["providerSessionId"], coord_conv);
        assert_eq!(info["hasNativeSwarm"], true);
        assert_eq!(info["sidecarId"], "swarm/swarm_board");

        let no_swarm_tid = format!("native-info-none-{}", Uuid::new_v4().simple());
        let _t2_cleanup = CleanupThread(no_swarm_tid.clone());
        let mut no_swarm_thread =
            crate::chat::threads::blank_thread(&no_swarm_tid, None, "Plain", "antigravity", None);
        no_swarm_thread["providerSessionId"] = json!("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
        threads().lock().unwrap().push(no_swarm_thread);

        let info_none = chat_get_thread_native_swarm_info_in(
            Some(json!({ "threadId": no_swarm_tid })),
            Some(&root),
        );
        assert_eq!(info_none["ok"], true);
        assert_eq!(info_none["hasNativeSwarm"], false);
    }

    #[test]
    fn open_native_swarm_conversation_rejects_traversal_matches_existing_and_imports_transcript() {
        // 1. Path traversal / malformed IDs rejected
        for bad in ["../etc/passwd", "v1/a/../b/c", "abc", "foo\\bar", ""] {
            let res = chat_open_native_swarm_conversation_in(
                Some(json!({ "conversationId": bad })),
                None,
            );
            assert_eq!(res["ok"], false, "expected rejection for `{bad}`");
        }

        // 2. Existing thread match returns existing: true
        let existing_conv = "22222222-3333-4444-5555-666666666666";
        let existing_tid = format!("existing-native-{}", Uuid::new_v4().simple());
        let _t_existing = CleanupThread(existing_tid.clone());
        {
            let mut thread = crate::chat::threads::blank_thread(
                &existing_tid,
                None,
                "Existing Worker",
                "antigravity",
                None,
            );
            thread["providerSessionId"] = json!(existing_conv);
            threads().lock().unwrap().push(thread);
        }
        let existing_res = chat_open_native_swarm_conversation_in(
            Some(json!({ "conversationId": existing_conv })),
            None,
        );
        assert_eq!(existing_res["ok"], true);
        assert_eq!(existing_res["existing"], true);
        assert_eq!(existing_res["threadId"], existing_tid);

        // 3. New worker conversation imports transcript + member metadata from brain fixture
        let root = std::env::temp_dir().join(format!(
            "kite-native-swarm-open-{}",
            Uuid::new_v4().simple()
        ));
        let _dir_cleanup = CleanupDir(root.clone());
        let parent_conv = "33333333-4444-5555-6666-777777777777";
        let worker_conv = "44444444-5555-6666-7777-888888888888";

        let swarm_dir = root
            .join("brain")
            .join(parent_conv)
            .join(".system_generated")
            .join("swarm");
        std::fs::create_dir_all(&swarm_dir).unwrap();
        std::fs::write(
            swarm_dir.join("members.json"),
            json!({
                "title": "Parser Swarm",
                "members": {
                    "verifier": {
                        "conversation_id": worker_conv,
                        "role": "worker",
                        "model": "gemini-3-flash"
                    }
                }
            })
            .to_string(),
        )
        .unwrap();

        let logs_dir = root
            .join("brain")
            .join(worker_conv)
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&logs_dir).unwrap();
        let transcript_lines = [
            json!({ "type": "USER_INPUT", "content": "Verify parser invariants" }).to_string(),
            json!({
                "type": "PLANNER_RESPONSE",
                "thinking": "Checking AST nodes",
                "tool_calls": [{ "id": "tc-1", "name": "read_file", "args": { "Path": "src/lib.rs" }, "status": "completed", "output": "ok" }],
                "content": "Verified parser invariants cleanly."
            })
            .to_string(),
            "not-valid-json-should-not-panic".to_string(),
            json!({ "type": "UNKNOWN_EVENT", "foo": "bar" }).to_string(),
        ]
        .join("\n");
        std::fs::write(logs_dir.join("transcript.jsonl"), transcript_lines).unwrap();

        let parent_tid = format!("parent-native-{}", Uuid::new_v4().simple());
        let _t_parent = CleanupThread(parent_tid.clone());
        {
            let mut parent = crate::chat::threads::blank_thread(
                &parent_tid,
                None,
                "Coordinator",
                "antigravity",
                Some("ws-123"),
            );
            parent["providerSessionId"] = json!(parent_conv);
            threads().lock().unwrap().push(parent);
        }

        let opened = chat_open_native_swarm_conversation_in(
            Some(json!({
                "conversationId": worker_conv,
                "parentThreadId": parent_tid
            })),
            Some(&root),
        );
        assert_eq!(opened["ok"], true);
        assert_eq!(opened["existing"], false);
        assert_eq!(opened["memberName"], "verifier");
        let new_tid = opened["threadId"].as_str().unwrap().to_string();
        let _t_new = CleanupThread(new_tid.clone());

        let stored = {
            let all = threads().lock().unwrap();
            all.iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(new_tid.as_str()))
                .cloned()
                .expect("materialized worker thread")
        };
        assert_eq!(stored["provider"], "antigravity");
        assert_eq!(stored["providerSessionId"], worker_conv);
        assert_eq!(stored["parentThreadId"], parent_tid);
        assert_eq!(stored["workspaceId"], "ws-123");
        assert_eq!(stored["swarmMemberName"], "verifier");
        assert_eq!(stored["subagentRole"], "worker");
        assert_eq!(stored["model"], "gemini-3-flash");
        assert_eq!(stored["title"], "@verifier — Native Swarm");
        let items = stored["items"].as_array().expect("items array");
        assert!(items.len() >= 3, "expected user, reasoning/tool, assistant items; got {items:?}");
    }

    #[test]
    fn swarm_ui_mark_read_channel_action_and_save_overview_round_trip() {
        let tid = format!("swarm-ui-ops-{}", Uuid::new_v4().simple());
        let scratch = std::env::temp_dir().join(format!(
            "kite-swarm-ui-ops-{}",
            Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&scratch).unwrap();
        let _dir_cleanup = CleanupDir(scratch.clone());
        let _t_cleanup = CleanupThread(tid.clone());

        {
            let mut thread =
                crate::chat::threads::blank_thread(&tid, None, "UI Ops Swarm", "antigravity", None);
            thread["workingDirectory"] = json!(scratch.to_string_lossy().to_string());
            threads().lock().unwrap().push(thread);
        }

        // Seed 2 posts
        let p1 = swarm_post_from_ui(Some(json!({
            "threadId": tid,
            "message": "First post"
        })));
        assert_eq!(p1["ok"], true);
        let p2 = swarm_post_from_ui(Some(json!({
            "threadId": tid,
            "message": "Second post"
        })));
        assert_eq!(p2["ok"], true);

        // 1. swarm_mark_read_from_ui with explicit seq=1, then omitted seq (clamped to latest=2)
        let r1 = swarm_mark_read_from_ui(Some(json!({ "threadId": tid, "seq": 1 })));
        assert_eq!(r1["ok"], true);
        assert_eq!(r1["swarmState"]["humanLastReadSeq"], 1);
        let r2 = swarm_mark_read_from_ui(Some(json!({ "threadId": tid })));
        assert_eq!(r2["ok"], true);
        assert_eq!(r2["swarmState"]["humanLastReadSeq"], 2);

        // 2. swarm_channel_action_from_ui create + archive
        let ch_create = swarm_channel_action_from_ui(Some(json!({
            "threadId": tid,
            "action": "create",
            "channel": "backend",
            "topic": "Rust workers"
        })));
        assert_eq!(ch_create["ok"], true);
        let channels = ch_create["swarmState"]["channels"].as_array().unwrap();
        assert!(channels
            .iter()
            .any(|c| c["name"] == "backend" && c["topic"] == "Rust workers" && c["archived"] == false));

        let ch_archive = swarm_channel_action_from_ui(Some(json!({
            "threadId": tid,
            "action": "archive",
            "channel": "backend"
        })));
        assert_eq!(ch_archive["ok"], true);
        let channels_after = ch_archive["swarmState"]["channels"].as_array().unwrap();
        assert!(channels_after
            .iter()
            .any(|c| c["name"] == "backend" && c["archived"] == true));

        // 3. swarm_save_overview_from_ui valid + invalid rejection
        let ov_ok = swarm_save_overview_from_ui(Some(json!({
            "threadId": tid,
            "viewJson": { "headline": "UI Overview Ready", "version": 1 },
            "viewHtml": "<main>Overview</main>"
        })));
        assert_eq!(ov_ok["ok"], true);
        assert_eq!(
            ov_ok["swarmState"]["viewJson"]["headline"],
            "UI Overview Ready"
        );
        assert_eq!(ov_ok["swarmState"]["viewHtml"], "<main>Overview</main>");
        assert!(ov_ok["swarmState"].get("viewError").is_none());
    }
}
