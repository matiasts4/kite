use crate::persist::{last_provider, next_revision, persist, threads};
use serde_json::{json, Value};
use uuid::Uuid;

use crate::chat::models::{default_mode, mode_ok, normalize_model, provider_ok, sanitize_options};
use crate::chat::utils::{clip_title, now_ms};

/// Top-level fields of the durable thread JSON.
///
/// `blank_thread` writes exactly these names, and the renderer plus the native
/// readers depend on them. A projection that adds, drops, or renames one is a
/// compatibility break, so the event log fold is asserted against this list.
pub const THREAD_FIELD_NAMES: [&str; 30] = [
    "schemaVersion",
    "revision",
    "id",
    "profileId",
    "provider",
    "providerSessionId",
    "title",
    "items",
    "plans",
    "mode",
    "plan",
    "model",
    "providerOptions",
    "status",
    "usage",
    "workspaceId",
    "pinned",
    "pendingApproval",
    "parentThreadId",
    "parentToolCallId",
    "startedByAgent",
    "sideChat",
    "subagentRole",
    "workspaceMode",
    "swarmId",
    "swarmMemberName",
    "subagentRuns",
    "swarmState",
    "createdAtUnixMs",
    "updatedAtUnixMs",
];

pub fn blank_thread(
    id: &str,
    profile_id: Option<&str>,
    title: &str,
    provider: &str,
    workspace_id: Option<&str>,
) -> Value {
    let now = now_ms();
    let provider = if provider_ok(provider) { provider } else { "antigravity" };
    let last_model_raw = crate::persist::last_model().lock().unwrap().clone();
    let model_compatible = last_model_raw.as_deref().is_some_and(|m| {
        !m.trim().is_empty()
            && !crate::chat::models::model_likely_belongs_to_another_provider(provider, m)
    });
    let default_model_val = if model_compatible {
        last_model_raw
            .as_deref()
            .filter(|m| !m.trim().is_empty())
            .map(|m| json!(m))
            .unwrap_or(Value::Null)
    } else {
        Value::Null
    };
    let raw_default_effort = if model_compatible || last_model_raw.is_none() {
        crate::persist::last_effort().lock().unwrap().clone()
    } else {
        None
    };
    let default_effort_val = crate::chat::models::resolve_effective_effort_for_provider(
        provider,
        None,
        default_model_val.as_str(),
        raw_default_effort.as_deref(),
    );
    let provider_options = if let Some(ref effort) = default_effort_val {
        if !effort.trim().is_empty() {
            vec![json!({ "id": "effort", "value": effort })]
        } else {
            Vec::new()
        }
    } else {
        Vec::new()
    };
    let effort_json = default_effort_val
        .as_deref()
        .filter(|e| !e.trim().is_empty())
        .map(|e| json!(e))
        .unwrap_or(Value::Null);

    json!({
        "schemaVersion": 1,
        "revision": next_revision(),
        "id": id,
        "profileId": profile_id,
        "provider": provider,
        "providerSessionId": Value::Null,
        "title": clip_title(title),
        "items": [],
        "plans": [],
        "mode": default_mode(provider),
        "modeSource": "inherited",
        "plan": false,
        "model": default_model_val,
        "effort": effort_json,
        "orchestrator": Value::Null,
        "providerOptions": provider_options,
        "status": "idle",
        "unread": false,
        "usage": { "inputTokens": 0, "outputTokens": 0, "costUsd": 0.0 },
        "workspaceId": workspace_id,
        "pinned": false,
        "pendingApproval": Value::Null,
        "parentThreadId": Value::Null,
        "parentToolCallId": Value::Null,
        "startedByAgent": false,
        "sideChat": false,
        "subagentRole": Value::Null,
        "workspaceMode": Value::Null,
        "swarmId": Value::Null,
        "swarmMemberName": Value::Null,
        "subagentRuns": [],
        "swarmState": Value::Null,
        "availableCommands": [],
        "createdAtUnixMs": now,
        "updatedAtUnixMs": now
    })
}

pub fn create_thread(
    profile_id: Option<&str>,
    title: &str,
    provider: &str,
    workspace_id: Option<&str>,
) -> Value {
    let id = Uuid::new_v4().to_string();
    let thread = blank_thread(&id, profile_id, title, provider, workspace_id);
    threads().lock().unwrap().push(thread.clone());
    crate::chat::thread_index::index_thread(&thread);
    persist();
    thread
}

pub fn load_thread(thread_id: &str, profile_id: Option<&str>, title: &str) -> Value {
    // Check runtime liveness before acquiring threads() so locks never nest.
    let runtime_active = crate::chat::runtime::is_thread_runtime_active(thread_id);
    crate::persist::hydrate_thread(thread_id);
    let stale_cutoff_ms = now_ms().saturating_sub(5_000);
    let mut is_stale_for_heal = false;
    let mut items = threads().lock().unwrap();
    let compacted_runs =
        crate::chat::subagents::compact_settled_child_backed_run_items(items.as_mut_slice(), thread_id);
    let mut thread = if let Some(thread) = items
        .iter_mut()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        let mut mutated = false;
        if compacted_runs {
            touch(thread);
            mutated = true;
        }
        if crate::chat::runtime::post_reply::heal_persisted_connection_loss_after_reply(thread) {
            touch(thread);
            mutated = true;
        }
        is_stale_for_heal = thread
            .get("updatedAtUnixMs")
            .and_then(|v| v.as_i64())
            .is_none_or(|ts| ts <= stale_cutoff_ms);
        if !runtime_active
            && is_stale_for_heal
            && crate::chat::runtime::heal_orphaned_running_thread(thread, false)
        {
            touch(thread);
            mutated = true;
        }
        if apply_derived_title_if_needed(thread, "generated", false) {
            mutated = true;
        }
        let cloned = thread.clone();
        drop(items);
        if mutated {
            persist();
        }
        cloned
    } else {
        drop(items);
        let provider = last_provider().lock().unwrap().clone();
        let created = blank_thread(thread_id, profile_id, title, &provider, None);
        let mut relocked = threads().lock().unwrap();
        if let Some(existing) = relocked
            .iter()
            .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
        {
            existing.clone()
        } else {
            relocked.push(created.clone());
            drop(relocked);
            persist();
            created
        }
    };

    let stale_routine_id = thread
        .get("routineId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let current_title = thread
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("");
    if let Some(ref rid) = stale_routine_id {
        if is_placeholder_title(current_title) {
            // Read routines() only after threads() lock was released to prevent lock nesting.
            let resolved_name = crate::persist::routines()
                .lock()
                .ok()
                .and_then(|list| {
                    list.iter()
                        .find(|r| r.get("id").and_then(Value::as_str) == Some(rid.as_str()))
                        .and_then(|r| r.get("name").and_then(Value::as_str))
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                });
            let healed_title = resolved_name
                .map(|name| clip_title(&format!("Routine: {name}")))
                .unwrap_or_else(|| "Routine".to_string());
            if let Ok(mut relocked) = threads().lock() {
                if let Some(stored) = relocked
                    .iter_mut()
                    .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
                {
                    stored["title"] = json!(healed_title);
                    stored["titleOrigin"] = json!("routine");
                    touch(stored);
                    thread = stored.clone();
                }
            }
            persist();
        }
    }

    let status_str = thread.get("status").and_then(|v| v.as_str()).unwrap_or("idle");
    let (is_warm, session_state) = crate::chat::runtime::session_manager()
        .lock()
        .ok()
        .and_then(|mgr| mgr.status(thread_id))
        .map(|record| {
            let warm = record.is_warm();
            let state = if warm && record.is_idle() {
                "warm".to_string()
            } else {
                record.state.as_str().to_string()
            };
            (warm, state)
        })
        .unwrap_or_else(|| (false, "sleeping".to_string()));

    let is_settled = !is_warm && status_str != "running";
    thread["sessionState"] = json!(session_state);
    thread["isWarm"] = json!(is_warm);
    thread["isSettled"] = json!(is_settled);
    hydrate_thread_binding(&mut thread);
    let snapshot_revision = thread
        .get("revision")
        .and_then(Value::as_str)
        .map(str::to_string);
    let hydrated = crate::chat::subagents::hydrate_antigravity_subagents_on_load(&mut thread);

    // Check liveness outside threads() lock before reconciling idle orphans or persisting hydration.
    let runtime_now_active =
        runtime_active || crate::chat::runtime::is_thread_runtime_active(thread_id);
    let can_heal_idle_orphans = !runtime_now_active
        && is_stale_for_heal
        && thread.get("pendingApproval").is_none_or(Value::is_null)
        && thread.get("pendingUserInput").is_none_or(Value::is_null)
        && !has_live_subagent_activity(thread_id, &thread);
    if !runtime_now_active && (hydrated || can_heal_idle_orphans) {
        persist_loaded_thread_repairs(
            thread_id,
            &mut thread,
            snapshot_revision.as_deref(),
            hydrated,
            can_heal_idle_orphans,
            stale_cutoff_ms,
        );
    }

    thread
}

pub(crate) fn has_live_subagent_activity(thread_id: &str, thread: &Value) -> bool {
    let live_run = thread
        .get("subagentRuns")
        .and_then(Value::as_array)
        .is_some_and(|runs| {
            runs.iter().any(|r| {
                let status = r.get("status").and_then(Value::as_str);
                if matches!(status, Some("completed" | "failed" | "killed")) {
                    return false;
                }
                if let Some(cid) = r
                    .get("childThreadId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return crate::chat::runtime::is_thread_runtime_active(cid);
                }
                let sid = r.get("subagentId").and_then(Value::as_str).unwrap_or("");
                if !sid.is_empty() && crate::chat::subagents::has_active_tailer(thread_id, sid) {
                    return true;
                }
                r.get("transcriptUri")
                    .and_then(Value::as_str)
                    .and_then(crate::chat::subagents::resolve_local_transcript_path)
                    .and_then(|p| std::fs::metadata(p).ok())
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| std::time::SystemTime::now().duration_since(t).ok())
                    .is_some_and(|age| age.as_secs() < 30)
            })
        });
    if live_run {
        return true;
    }
    thread
        .pointer("/swarmState/members")
        .and_then(Value::as_array)
        .is_some_and(|members| {
            members.iter().any(|m| {
                m.get("state").and_then(Value::as_str) == Some("working")
                    && m.get("childThreadId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .is_some_and(crate::chat::runtime::is_thread_runtime_active)
            })
        })
}

fn persist_loaded_thread_repairs(
    thread_id: &str,
    thread: &mut Value,
    snapshot_revision: Option<&str>,
    hydrated: bool,
    can_heal_idle_orphans: bool,
    stale_cutoff_ms: i64,
) {
    let mut should_persist = false;
    crate::persist::hydrate_thread(thread_id);
    {
        let mut items = threads().lock().unwrap();
        let child_states: std::collections::HashMap<String, (String, bool)> = items
            .iter()
            .filter_map(|t| {
                let id = t.get("id").and_then(Value::as_str)?;
                let status = t.get("status").and_then(Value::as_str).unwrap_or("idle");
                let fresh = t
                    .get("updatedAtUnixMs")
                    .and_then(Value::as_i64)
                    .is_some_and(|ts| ts > stale_cutoff_ms);
                Some((id.to_string(), (status.to_string(), fresh)))
            })
            .collect();
        if let Some(stored) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            if stored.get("revision").and_then(Value::as_str) == snapshot_revision
                && stored.get("status").and_then(Value::as_str) != Some("running")
            {
                let mut mutated = false;
                if hydrated {
                    if let Some(v) = thread.get("items") {
                        stored["items"] = v.clone();
                    }
                    if let Some(v) = thread.get("subagentRuns") {
                        stored["subagentRuns"] = v.clone();
                    }
                    if let Some(v) = thread.get("swarmState") {
                        stored["swarmState"] = v.clone();
                    }
                    mutated = true;
                }
                if can_heal_idle_orphans {
                    let any_child_still_running_fresh = stored
                        .get("subagentRuns")
                        .and_then(Value::as_array)
                        .is_some_and(|runs| {
                            runs.iter().any(|r| {
                                let cur = r.get("status").and_then(Value::as_str);
                                if matches!(cur, Some("completed" | "failed" | "killed")) {
                                    return false;
                                }
                                let Some(cid) = r
                                    .get("childThreadId")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                else {
                                    return false;
                                };
                                child_states
                                    .get(cid)
                                    .is_some_and(|(st, fresh)| *fresh && matches!(st.as_str(), "running" | "waiting"))
                            })
                        });
                    if !any_child_still_running_fresh {
                        let now = now_ms();
                        if let Some(runs) = stored.get_mut("subagentRuns").and_then(Value::as_array_mut) {
                            for run in runs.iter_mut() {
                                let cur = run.get("status").and_then(Value::as_str);
                                if matches!(cur, Some("completed" | "failed" | "killed")) {
                                    continue;
                                }
                                let Some(cid) = run
                                    .get("childThreadId")
                                    .and_then(Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                else {
                                    continue;
                                };
                                let next_status = match child_states.get(cid).map(|(s, _)| s.as_str()) {
                                    Some("idle") => "completed",
                                    Some("error") => "failed",
                                    _ => continue,
                                };
                                run["status"] = json!(next_status);
                                run["updatedAtUnixMs"] = json!(now);
                                if run.get("completedAtUnixMs").is_none_or(Value::is_null) {
                                    run["completedAtUnixMs"] = json!(now);
                                }
                                mutated = true;
                            }
                        }
                        if crate::chat::runtime::heal_orphaned_thread_with_options(stored, false, true)
                        {
                            mutated = true;
                        }
                    }
                }
                if mutated {
                    touch(stored);
                    for field in [
                        "status",
                        "items",
                        "subagentRuns",
                        "swarmState",
                        "updatedAtUnixMs",
                        "revision",
                    ] {
                        if let Some(v) = stored.get(field) {
                            thread[field] = v.clone();
                        }
                    }
                    should_persist = true;
                }
            }
        }
    }
    if should_persist {
        persist();
    }
}

pub fn hydrate_thread_binding(thread: &mut Value) {
    if let Some(effort) = crate::chat::normalize::hydrated_effort(thread) {
        thread["effort"] = json!(effort);
    } else if thread.get("effort").and_then(|value| value.as_str()).is_none() {
        thread["effort"] = Value::Null;
    }
    if thread.get("connectionId").is_none() {
        thread["connectionId"] = Value::Null;
    }
    if thread.get("agent").is_none() {
        if let Some(agent) = thread.get("workMode").and_then(|value| value.as_str()) {
            thread["agent"] = json!(agent);
        }
    }
    if !thread.get("items").is_some_and(|value| value.is_array()) {
        thread["items"] = json!([]);
    }
    if let Some(items) = thread.get_mut("items").and_then(Value::as_array_mut) {
        for item in items.iter_mut() {
            if item.get("kind").and_then(Value::as_str) == Some("assistant") {
                if let Some(raw) = item.get("text").and_then(Value::as_str) {
                    if raw.contains("<SYSTEM_MESSAGE>") {
                        let cleaned = sanitize_chat_text(raw);
                        if cleaned != raw {
                            item["text"] = json!(cleaned);
                        }
                    }
                }
            }
        }
    }
    for (key, default) in [
        ("parentThreadId", Value::Null),
        ("parentToolCallId", Value::Null),
        ("startedByAgent", json!(false)),
        ("sideChat", json!(false)),
        ("subagentRole", Value::Null),
        ("workspaceMode", Value::Null),
        ("swarmId", Value::Null),
        ("swarmMemberName", Value::Null),
        ("subagentRuns", json!([])),
        ("swarmState", Value::Null),
        ("orchestrator", Value::Null),
        ("availableCommands", json!([])),
        ("modeSource", json!("inherited")),
    ] {
        if thread.get(key).is_none() {
            thread[key] = default;
        }
    }
    crate::chat::subagents::reconcile_duplicate_subagent_state(thread);
}

pub fn rename_thread_with_origin(
    thread_id: &str,
    profile_id: Option<&str>,
    title: &str,
    origin: Option<&str>,
) -> Value {
    let resolved_origin = match origin.map(str::trim) {
        Some("provisional") => "provisional",
        _ => "user",
    };
    crate::persist::hydrate_thread(thread_id);
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        let current_origin = thread
            .get("titleOrigin")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        if resolved_origin == "provisional"
            && matches!(current_origin, "user" | "llm" | "provider" | "routine" | "campaign" | "swarm")
        {
            return thread.clone();
        }
        let clipped = clip_title(title);
        thread["title"] = json!(clipped);
        if !is_placeholder_title(&clipped) {
            thread["titleOrigin"] = json!(resolved_origin);
        }
        if let Some(profile_id) = profile_id {
            thread["profileId"] = json!(profile_id);
        }
        touch(thread);
        let cloned = thread.clone();
        drop(items);
        persist();
        return cloned;
    }
    drop(items);
    load_thread(thread_id, profile_id, title)
}

pub fn rename_thread(thread_id: &str, profile_id: Option<&str>, title: &str) -> Value {
    rename_thread_with_origin(thread_id, profile_id, title, Some("user"))
}

fn emit_thread_commands_updated_event(thread_id: &str, commands: &Value) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            "chat-thread-commands-updated",
            json!({
                "threadId": thread_id,
                "availableCommands": commands,
            }),
        );
    }
}

/// Persists provider-advertised slash commands onto `thread["availableCommands"]`
/// and notifies listeners when the list changed.
pub fn apply_thread_available_commands(
    thread_id: &str,
    commands: &[crate::chat::session::SlashCommandInfo],
) -> bool {
    if thread_id.trim().is_empty() {
        return false;
    }
    let next_value = serde_json::to_value(commands).unwrap_or_else(|_| json!([]));
    let mut updated = false;
    {
        let mut items = threads().lock().unwrap();
        if let Some(thread) = items
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            if thread.get("availableCommands") != Some(&next_value) {
                thread["availableCommands"] = next_value.clone();
                touch(thread);
                updated = true;
            }
        }
    }
    if updated {
        persist();
        emit_thread_commands_updated_event(thread_id, &next_value);
    }
    updated
}

pub fn set_pinned(thread_id: &str, pinned: bool) -> Value {
    crate::persist::hydrate_thread(thread_id);
    let mut items = threads().lock().unwrap();
    if let Some(thread) = items
        .iter_mut()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        thread["pinned"] = json!(pinned);
        touch(thread);
        let cloned = thread.clone();
        drop(items);
        persist();
        return cloned;
    }
    drop(items);
    load_thread(thread_id, None, "Chat")
}

pub fn configure_thread(thread_id: &str, patch: &Value) -> Value {
    crate::persist::hydrate_thread(thread_id);
    let mut items = threads().lock().unwrap();
    if items
        .iter()
        .all(|t| t.get("id").and_then(|v| v.as_str()) != Some(thread_id))
    {
        drop(items);
        let created = blank_thread(thread_id, None, "Chat", "antigravity", None);
        threads().lock().unwrap().push(created);
        items = threads().lock().unwrap();
    }
    if let Some(thread) = items
        .iter_mut()
        .find(|t| t.get("id").and_then(|v| v.as_str()) == Some(thread_id))
    {
        let current_provider = thread
            .get("provider")
            .and_then(|v| v.as_str())
            .unwrap_or("antigravity")
            .to_string();
        let provider = patch
            .get("provider")
            .and_then(|v| v.as_str())
            .filter(|p| provider_ok(p))
            .unwrap_or(&current_provider)
            .to_string();
        let requested_mode = patch.get("mode").and_then(|v| v.as_str()).unwrap_or("");
        let has_explicit_mode_patch = mode_ok(&provider, requested_mode);
        let explicit_mode_source = patch
            .get("modeSource")
            .and_then(|v| v.as_str())
            .map(str::trim)
            .filter(|s| s.eq_ignore_ascii_case("user") || s.eq_ignore_ascii_case("inherited"))
            .map(|s| {
                if s.eq_ignore_ascii_case("user") {
                    "user"
                } else {
                    "inherited"
                }
            });
        let mode = if has_explicit_mode_patch {
            requested_mode.to_string()
        } else if mode_ok(
            &provider,
            thread.get("mode").and_then(|v| v.as_str()).unwrap_or(""),
        ) {
            thread
                .get("mode")
                .and_then(|v| v.as_str())
                .unwrap_or(default_mode(&provider))
                .to_string()
        } else {
            default_mode(&provider).to_string()
        };
        if let Some(plan) = patch.get("plan").and_then(|v| v.as_bool()) {
            thread["plan"] = json!(plan);
        }
        if let Some(agent) = patch
            .get("agent")
            .or_else(|| patch.get("workMode"))
            .and_then(|v| v.as_str())
        {
            thread["agent"] = json!(agent);
            thread["workMode"] = json!(agent);
            if agent == "plan" {
                thread["plan"] = json!(true);
            } else if agent == "build" {
                thread["plan"] = json!(false);
            }
        }
        let mut new_last_model: Option<String> = None;
        let mut new_last_effort: Option<Option<String>> = None;
        if patch.get("model").is_some() {
            let normalized = normalize_model(patch.get("model"));
            if let Some(m) = normalized.as_str() {
                if !m.trim().is_empty() {
                    new_last_model = Some(m.trim().to_string());
                }
            }
            thread["model"] = normalized;
        }
        if let Some(options) = patch.get("providerOptions").and_then(|v| v.as_array()) {
            thread["providerOptions"] = Value::Array(sanitize_options(options));
        }
        if patch.get("effort").is_some() {
            let effort = patch.get("effort").and_then(|value| value.as_str());
            thread["providerOptions"] = crate::chat::normalize::effort_option(
                &thread["providerOptions"],
                effort,
            );
            thread["effort"] = match effort {
                Some(value) if !value.trim().is_empty() => {
                    let trimmed = value.trim().to_string();
                    new_last_effort = Some(Some(trimmed.clone()));
                    json!(trimmed)
                }
                _ => {
                    new_last_effort = Some(None);
                    Value::Null
                }
            };
        }
        if patch.get("model").is_some()
            || patch.get("provider").is_some()
            || patch.get("effort").is_some()
        {
            let active_model = thread.get("model").and_then(|v| v.as_str());
            let current_effort = crate::chat::normalize::hydrated_effort(thread);
            let reconciled = crate::chat::models::resolve_effective_effort_for_provider(
                &provider,
                None,
                active_model,
                current_effort.as_deref(),
            );
            if reconciled != current_effort {
                thread["providerOptions"] = crate::chat::normalize::effort_option(
                    &thread["providerOptions"],
                    reconciled.as_deref(),
                );
                thread["effort"] = match reconciled {
                    Some(ref value) => json!(value),
                    None => Value::Null,
                };
                if patch.get("effort").is_some() {
                    new_last_effort = Some(reconciled);
                }
            }
        }
        if let Some(orch_patch) = patch.get("orchestrator") {
            let cached_models = crate::chat::models::cached_provider_models(&provider, None);
            thread["orchestrator"] = crate::chat::models::sanitize_orchestrator_patch_with_existing(
                orch_patch,
                thread.get("orchestrator"),
                &cached_models,
            );
        }
        if provider != "antigravity" {
            thread["orchestrator"] = Value::Null;
        }
        let switched_provider = provider != current_provider;
        let fresh_context = patch
            .get("freshContext")
            .and_then(|v| v.as_bool())
            == Some(true);
        hydrate_thread_binding(thread);
        if switched_provider {
            thread["providerSessionId"] = Value::Null;
            thread["availableCommands"] = json!([]);
        }
        if fresh_context {
            thread["providerSessionId"] = Value::Null;
            let item_count = thread
                .get("items")
                .and_then(|v| v.as_array())
                .map(|arr| arr.len())
                .unwrap_or(0);
            thread["contextResetItemCount"] = json!(item_count);
        }
        if switched_provider || fresh_context { crate::chat::runtime::context_pipeline::reset_thread_context_value(thread, switched_provider, fresh_context); }
        thread["provider"] = json!(provider);
        thread["mode"] = json!(mode);
        if let Some(source) = explicit_mode_source {
            thread["modeSource"] = json!(source);
        } else if has_explicit_mode_patch {
            thread["modeSource"] = json!("user");
        } else if thread.get("modeSource").is_none() {
            thread["modeSource"] = json!("inherited");
        }
        let clear_risky_bypass = fresh_context || mode != "fullAccess";
        if clear_risky_bypass
            && thread
                .get("riskyCommandsApproved")
                .is_some_and(|v| !v.is_null())
        {
            thread["riskyCommandsApproved"] = Value::Null;
        }
        if let Some(queue) = patch.get("queuedRuns").and_then(|value| value.as_array()) {
            let rows: Vec<Value> = queue
                .iter()
                .filter_map(|row| {
                    let text = row
                        .get("text")
                        .and_then(|value| value.as_str())
                        .map(str::trim)
                        .unwrap_or("");
                    let attachments = crate::chat::parse_attachments(Some(row));
                    if text.is_empty() && attachments.is_empty() {
                        return None;
                    }
                    let id = row
                        .get("id")
                        .and_then(|value| value.as_str())
                        .filter(|id| !id.is_empty())
                        .unwrap_or("queued");
                    let mut entry = json!({ "id": id, "text": text });
                    if !attachments.is_empty() {
                        entry["attachments"] = Value::Array(attachments);
                    }
                    if let Some(ts) = row.get("createdAtUnixMs").and_then(|v| v.as_i64()) {
                        entry["createdAtUnixMs"] = json!(ts);
                    }
                    Some(entry)
                })
                .take(32)
                .collect();
            thread["queuedRuns"] = Value::Array(rows);
        }
        let mut switched_workspace = false;
        if let Some(ws) = patch.get("workspaceId") {
            let next_ws = if ws.is_null() {
                Value::Null
            } else if let Some(ws_str) = ws.as_str() {
                let trimmed = ws_str.trim();
                if trimmed.is_empty() { Value::Null } else { json!(trimmed) }
            } else {
                ws.clone()
            };
            let prev_ws = thread
                .get("workspaceId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            let next_ws_opt = next_ws
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string);
            if prev_ws != next_ws_opt {
                switched_workspace = true;
                thread["workspaceId"] = next_ws;
                let is_worktree = thread
                    .get("worktreePath")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
                if !is_worktree {
                    thread["workingDirectory"] = Value::Null;
                }
                thread["providerSessionId"] = Value::Null;
            }
        }
        let updated_provider = thread["provider"].as_str().unwrap_or("antigravity").to_string();
        let preserve_global_defaults = patch
            .get("preserveGlobalDefaults")
            .and_then(Value::as_bool)
            == Some(true)
            || thread.get("sideChat").and_then(Value::as_bool) == Some(true)
            || thread.get("ephemeral").and_then(Value::as_bool) == Some(true)
            || thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
            || patch.get("sideChat").and_then(Value::as_bool) == Some(true)
            || patch.get("ephemeral").and_then(Value::as_bool) == Some(true)
            || thread
                .get("campaignId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || thread
                .get("routineId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || patch
                .get("routineId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || thread
                .get("parentThreadId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
            || thread
                .get("swarmId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty());
        touch(thread);
        let mut cloned = thread.clone();
        drop(items);
        if clear_risky_bypass {
            crate::chat::runtime::pipeline::clear_thread_risky_commands_approval_ram(thread_id);
        }
        if fresh_context || switched_provider || switched_workspace {
            if let Some(refreshed) = crate::chat::runtime::session_liveness::invalidate_after_thread_reconfigure(
                thread_id,
                fresh_context,
                switched_provider,
            ) {
                cloned = refreshed;
            }
        }
        if !preserve_global_defaults {
            if let Some(m) = new_last_model {
                *crate::persist::last_model().lock().unwrap() = Some(m);
            }
            if let Some(next_effort) = new_last_effort {
                *crate::persist::last_effort().lock().unwrap() = next_effort;
            }
            *last_provider().lock().unwrap() = updated_provider;
        }
        persist();
        return cloned;
    }
    drop(items);
    load_thread(thread_id, None, "Chat")
}

pub fn set_agent_model(
    agent_id: &str,
    thread_id: &str,
    provider: &str,
    model: Option<&Value>,
) -> Value {
    let provider = if provider_ok(provider) { provider } else { "antigravity" };
    let patch = json!({
        "provider": provider,
        "model": model.cloned().unwrap_or(Value::Null)
    });
    let mut thread = configure_thread(thread_id, &patch);
    thread["profileId"] = json!(agent_id);
    replace_thread(&thread);
    thread
}

pub fn set_agent_plan(agent_id: &str, thread_id: &str, plan: bool) -> Value {
    let mut thread = load_thread(thread_id, Some(agent_id), "Agent Chat");
    thread["profileId"] = json!(agent_id);
    thread["plan"] = json!(plan);
    touch(&mut thread);
    replace_thread(&thread);
    thread
}

pub(crate) fn replace_thread(thread: &Value) {
    let id = thread.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if !id.is_empty() && !crate::persist::is_thread_stub(thread) {
        crate::persist::hydrate_thread(id);
    }
    let mut items = threads().lock().unwrap();
    if let Some(slot) = items.iter_mut().find(|t| t.get("id").and_then(|v| v.as_str()) == Some(id)) {
        *slot = thread.clone();
    } else {
        items.push(thread.clone());
    }
    drop(items);
    crate::chat::thread_index::index_thread(thread);
    crate::chat::thread_cache::invalidate_thread_projection_cache(id);
    persist();
}

pub(crate) fn touch(thread: &mut Value) {
    if let Some(object) = thread.as_object_mut() {
        object.insert("revision".into(), Value::String(next_revision()));
        object.insert("updatedAtUnixMs".into(), json!(now_ms()));
    }
    crate::chat::thread_index::index_thread(thread);
    if let Some(id) = thread.get("id").and_then(Value::as_str) { crate::chat::thread_cache::invalidate_thread_projection_cache(id); }
}

pub(crate) fn archived_at_ms(thread: &Value) -> Option<i64> {
    thread.get("archivedAtUnixMs").and_then(|value| value.as_i64())
}

enum HistoryScope<'a> {
    TopLevel,
    Agent(&'a str),
    AllAgents,
}

pub fn history(agent_id: Option<&str>) -> Value {
    match agent_id {
        Some(id) => history_for_scope(HistoryScope::Agent(id)),
        None => history_for_scope(HistoryScope::TopLevel),
    }
}

pub fn all_agent_history() -> Value {
    history_for_scope(HistoryScope::AllAgents)
}

pub(crate) fn is_summary_working(s: &Value) -> bool {
    let status = s.get("status").and_then(Value::as_str);
    let is_compacting = s.get("isCompacting").and_then(Value::as_bool).unwrap_or(false);
    (status == Some("running") && !is_compacting)
        || status == Some("waiting")
        || s.get("liveSubagentCount").and_then(Value::as_u64).unwrap_or(0) > 0
        || s.get("waitingSubagentCount").and_then(Value::as_u64).unwrap_or(0) > 0
}

fn history_for_scope(scope: HistoryScope<'_>) -> Value {
    let (filtered, mutated): (Vec<Value>, bool) = {
        let mut items = threads().lock().unwrap();
        let mut mutated = false;
        let mut out = Vec::new();
        for thread in items.iter_mut() {
            let matches_agent = match scope {
                HistoryScope::Agent(id) => {
                    thread.get("profileId").and_then(|v| v.as_str()) == Some(id)
                }
                HistoryScope::AllAgents => thread
                    .get("profileId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty()),
                HistoryScope::TopLevel => thread
                    .get("profileId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .is_none_or(|s| s.is_empty()),
            };
            if !matches_agent || archived_at_ms(thread).is_some() {
                continue;
            }
            if !crate::persist::is_thread_stub(thread)
                && apply_derived_title_if_needed(thread, "generated", false)
            {
                mutated = true;
            }
            out.push(thread.clone());
        }
        (out, mutated)
    };
    if mutated {
        persist();
    }
    let mut summaries: Vec<Value> = filtered.iter().filter_map(summary_of).collect();
    if matches!(scope, HistoryScope::TopLevel | HistoryScope::AllAgents) {
        summaries.sort_by(|a, b| {
            let working_a = is_summary_working(a);
            let working_b = is_summary_working(b);
            let working_cmp = working_b.cmp(&working_a);
            if working_cmp != std::cmp::Ordering::Equal {
                return working_cmp;
            }
            let sort_ts = |s: &Value, working: bool| -> i64 {
                if working {
                    s.get("lastTurnAtUnixMs")
                        .and_then(Value::as_i64)
                        .or_else(|| s.get("updatedAtUnixMs").and_then(Value::as_i64))
                        .or_else(|| s.get("createdAtUnixMs").and_then(Value::as_i64))
                        .unwrap_or(0)
                } else {
                    s.get("lastCompletedAtUnixMs")
                        .and_then(Value::as_i64)
                        .or_else(|| s.get("lastTurnAtUnixMs").and_then(Value::as_i64))
                        .or_else(|| s.get("updatedAtUnixMs").and_then(Value::as_i64))
                        .or_else(|| s.get("createdAtUnixMs").and_then(Value::as_i64))
                        .unwrap_or(0)
                }
            };
            let cmp = sort_ts(b, working_b).cmp(&sort_ts(a, working_a));
            if cmp != std::cmp::Ordering::Equal {
                return cmp;
            }
            let created_b = b.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
            let created_a = a.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
            let created_cmp = created_b.cmp(&created_a);
            if created_cmp != std::cmp::Ordering::Equal {
                return created_cmp;
            }
            let id_a = a.get("id").and_then(Value::as_str).unwrap_or("");
            let id_b = b.get("id").and_then(Value::as_str).unwrap_or("");
            id_a.cmp(id_b)
        });
    }
    let provider = last_provider().lock().unwrap().clone();
    json!({
        "schemaVersion": 1,
        "summaries": summaries,
        "lastProvider": provider,
        "readOnly": false,
        "skippedThreads": 0,
        "recoveryMessage": Value::Null
    })
}

fn is_waiting_subagent_status(status: &str) -> bool {
    matches!(
        status.trim().to_ascii_lowercase().as_str(),
        "waiting" | "needsinput" | "pendingapproval" | "pending_approval" | "blocked"
    )
}

fn is_active_subagent_status(status: &str) -> bool {
    is_waiting_subagent_status(status)
        || matches!(
            status.trim().to_ascii_lowercase().as_str(),
            "running" | "queued" | "pending" | "inprogress" | "in_progress" | "started"
        )
}

fn subagent_summary_counts(thread: &Value) -> (usize, usize, usize) {
    let stub_total = if crate::persist::is_thread_stub(thread) {
        thread
            .get("subagentCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize
    } else {
        0
    };
    let Some(raw_runs) = thread.get("subagentRuns").and_then(Value::as_array) else {
        return (stub_total, 0, 0);
    };
    if raw_runs.is_empty() {
        return (stub_total, 0, 0);
    }
    if raw_runs.len() == 1 {
        let status = raw_runs[0].get("status").and_then(Value::as_str).unwrap_or("");
        let waiting = usize::from(is_waiting_subagent_status(status));
        let live = usize::from(is_active_subagent_status(status));
        return (1usize.max(stub_total), live, waiting);
    }
    let deduped = crate::chat::subagents::dedupe_runs_for_read(raw_runs);
    let mut live = 0usize;
    let mut waiting = 0usize;
    for run in &deduped {
        let status = run.get("status").and_then(Value::as_str).unwrap_or("");
        if is_waiting_subagent_status(status) {
            waiting += 1;
            live += 1;
        } else if is_active_subagent_status(status) {
            live += 1;
        }
    }
    (deduped.len().max(stub_total), live, waiting)
}

fn clip_subagent_summary_prompt(raw: &str) -> Option<String> {
    let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    if clean.is_empty() {
        return None;
    }
    let mut chars = clean.chars();
    let head: String = chars.by_ref().take(72).collect();
    if chars.next().is_some() {
        Some(format!("{}…", head.trim_end()))
    } else {
        Some(head)
    }
}

fn active_subagent_summaries(thread: &Value) -> Vec<Value> {
    let Some(raw_runs) = thread.get("subagentRuns").and_then(Value::as_array) else {
        return Vec::new();
    };
    let deduped = crate::chat::subagents::dedupe_runs_for_read(raw_runs);
    let mut out = Vec::new();
    let mut seen_ids = std::collections::HashSet::new();
    let mut seen_children = std::collections::HashSet::new();
    for run in raw_runs {
        let status = run
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !is_active_subagent_status(status) {
            if let Some(sid) = run
                .get("subagentId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                seen_ids.insert(sid.to_string());
            }
            if let Some(ctid) = run
                .get("childThreadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                seen_children.insert(ctid.to_string());
            }
        }
    }
    for run in &deduped {
        let status = run
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim();
        if !is_active_subagent_status(status) {
            continue;
        }
        let subagent_id = run
            .get("subagentId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let child_thread_id = run
            .get("childThreadId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref sid) = subagent_id {
            if !seen_ids.insert(sid.clone()) {
                continue;
            }
        }
        if let Some(ref ctid) = child_thread_id {
            if !seen_children.insert(ctid.clone()) {
                continue;
            }
        }
        let prompt = run
            .get("prompt")
            .and_then(Value::as_str)
            .and_then(clip_subagent_summary_prompt);
        let model = run
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| json!(s))
            .unwrap_or(Value::Null);
        let latest_activity = run
            .get("latestActivity")
            .and_then(Value::as_str)
            .and_then(|raw| {
                let clean = raw.split_whitespace().collect::<Vec<_>>().join(" ");
                if clean.is_empty() {
                    return None;
                }
                let mut chars = clean.chars();
                let head: String = chars.by_ref().take(100).collect();
                if chars.next().is_some() {
                    Some(format!("{}…", head.trim_end()))
                } else {
                    Some(head)
                }
            });
        let step_count = run
            .get("stepCount")
            .and_then(Value::as_u64)
            .map(|n| json!(n))
            .or_else(|| {
                run.get("items")
                    .and_then(Value::as_array)
                    .filter(|arr| !arr.is_empty())
                    .map(|arr| {
                        let count = arr
                            .iter()
                            .filter(|it| {
                                matches!(
                                    it.get("kind").and_then(Value::as_str),
                                    Some("tool" | "command" | "reasoning")
                                )
                            })
                            .count();
                        json!(count)
                    })
            })
            .unwrap_or(Value::Null);
        out.push(json!({
            "subagentId": subagent_id,
            "role": run.get("role").cloned().unwrap_or(Value::Null),
            "typeName": run.get("typeName").cloned().unwrap_or(Value::Null),
            "provider": run.get("provider").cloned().unwrap_or(Value::Null),
            "model": model,
            "status": status,
            "childThreadId": child_thread_id,
            "swarmId": run.get("swarmId").cloned().unwrap_or(Value::Null),
            "swarmMemberName": run.get("swarmMemberName").cloned().unwrap_or(Value::Null),
            "prompt": prompt,
            "latestActivity": latest_activity,
            "stepCount": step_count,
            "startedAtUnixMs": run.get("startedAtUnixMs").cloned().unwrap_or(Value::Null),
            "updatedAtUnixMs": run.get("updatedAtUnixMs").cloned().unwrap_or(Value::Null)
        }));
    }
    out
}

pub(crate) fn last_turn_at_unix_ms(thread: &Value) -> Option<i64> {
    thread
        .get("items")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .filter(|item| is_human_user_item(item))
                .filter_map(|item| item.get("createdAtUnixMs").and_then(Value::as_i64))
                .max()
        })
        .or_else(|| {
            crate::persist::is_thread_stub(thread)
                .then(|| thread.get("lastTurnAtUnixMs").and_then(Value::as_i64))
                .flatten()
        })
}

pub(crate) fn last_completed_at_unix_ms(thread: &Value) -> Option<i64> {
    let item_max = thread
        .get("items")
        .and_then(Value::as_array)
        .and_then(|items| {
            items
                .iter()
                .filter(|item| {
                    matches!(
                        item.get("kind").and_then(Value::as_str),
                        Some("assistant" | "error")
                    ) && !item.get("streaming").and_then(Value::as_bool).unwrap_or(false)
                })
                .filter_map(|item| item.get("createdAtUnixMs").and_then(Value::as_i64))
                .max()
        });
    let stored = thread.get("lastCompletedAtUnixMs").and_then(Value::as_i64);
    match (stored, item_max) {
        (Some(a), Some(b)) => Some(a.max(b)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}

pub fn summary_of(thread: &Value) -> Option<Value> {
    let thread_id = thread.get("id")?.as_str()?;
    let session = crate::chat::runtime::session_manager().lock().ok()
        .and_then(|mgr| mgr.status(thread_id))
        .map(|r| (r.is_warm(), if r.is_warm() && r.is_idle() { "warm".into() } else { r.state.as_str().into() }))
        .unwrap_or_else(|| (false, "sleeping".into()));
    summary_of_with_session(thread, session)
}

pub fn summary_of_with_session(thread: &Value, (is_warm, session_state): (bool, String)) -> Option<Value> {
    let thread_id = thread.get("id")?.as_str()?;
    let status_val = thread.get("status").cloned().unwrap_or(json!("idle"));
    let status_str = status_val.as_str().unwrap_or("idle");

    let has_pending_approval = thread.get("pendingApproval").is_some_and(|v| !v.is_null());
    let has_pending_user_input = thread.get("pendingUserInput").is_some_and(|v| !v.is_null());
    let unread = thread.get("unread").and_then(Value::as_bool).unwrap_or(false);
    let compaction_trigger = crate::chat::runtime::context_pipeline::active_compaction_trigger_for_thread(thread_id);
    let is_compacting = compaction_trigger.is_some();
    let eff_status = if status_str == "running" && is_compacting { "idle" } else { status_str };
    let is_settled = !unread && !matches!(eff_status, "running" | "waiting" | "pendingApproval") && !has_pending_approval && !has_pending_user_input;
    let items_len = thread
        .get("items")
        .and_then(Value::as_array)
        .map_or(0, Vec::len);
    let item_count = if crate::persist::is_thread_stub(thread) {
        let stub_count = thread
            .get("itemCount")
            .and_then(Value::as_u64)
            .unwrap_or(0) as usize;
        stub_count.max(items_len)
    } else {
        items_len
    };
    let has_content = item_count > 0
        || (crate::persist::is_thread_stub(thread)
            && thread
                .get("hasContent")
                .and_then(Value::as_bool)
                .unwrap_or(false));

    let (subagent_count, live_subagent_count, waiting_subagent_count) =
        subagent_summary_counts(thread);
    let empty_slice: &[Value] = &[];
    let items_slice = thread
        .get("items")
        .and_then(Value::as_array)
        .map_or(empty_slice, Vec::as_slice);
    let runs_slice = thread
        .get("subagentRuns")
        .and_then(Value::as_array)
        .map_or(empty_slice, Vec::as_slice);
    let changed_files_summary = crate::chat::subagents::summarize_changed_files_from_items_and_runs(
        items_slice,
        runs_slice,
    )
    .or_else(|| {
        thread
            .get("changedFilesSummary")
            .filter(|v| !v.is_null())
            .cloned()
    });

    let raw_title = thread.get("title").and_then(Value::as_str).unwrap_or("");
    let has_routine_id = thread
        .get("routineId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let display_title = if has_routine_id && is_placeholder_title(raw_title) {
        "Routine".to_string()
    } else if crate::chat::title_gen::is_protocol_directive_title(raw_title) {
        derive_thread_title_from_thread(thread).unwrap_or_else(|| "Chat".to_string())
    } else if raw_title.trim().is_empty() {
        "Chat".to_string()
    } else {
        raw_title.to_string()
    };

    Some(json!({
        "id": thread_id,
        "revision": thread.get("revision").cloned().unwrap_or(Value::Null),
        "profileId": thread.get("profileId").cloned().unwrap_or(Value::Null),
        "routineId": thread.get("routineId").cloned().unwrap_or(Value::Null),
        "campaignId": thread.get("campaignId").cloned().unwrap_or(Value::Null),
        "campaignStage": thread.get("campaignStage").cloned().unwrap_or(Value::Null),
        "title": display_title,
        "titleOrigin": thread.get("titleOrigin").cloned().unwrap_or(Value::Null),
        "provider": thread.get("provider").cloned().unwrap_or(json!("antigravity")),
        "status": status_val,
        "isCompacting": is_compacting,
        "compactionTrigger": compaction_trigger,
        "unread": unread,
        "sessionState": session_state,
        "isWarm": is_warm,
        "isSettled": is_settled,
        "hasContent": has_content,
        "itemCount": item_count,
        "workspaceId": thread.get("workspaceId").cloned().unwrap_or(Value::Null),
        "workingDirectory": thread.get("workingDirectory").cloned().unwrap_or(Value::Null),
        "worktreePath": thread.get("worktreePath").cloned().unwrap_or(Value::Null),
        "pinned": thread.get("pinned").cloned().unwrap_or(json!(false)),
        "parentThreadId": thread.get("parentThreadId").cloned().unwrap_or(Value::Null),
        "parentToolCallId": thread.get("parentToolCallId").cloned().unwrap_or(Value::Null),
        "startedByAgent": thread.get("startedByAgent").cloned().unwrap_or(json!(false)),
        "sideChat": thread.get("sideChat").cloned().unwrap_or(json!(false)),
        "subagentRole": thread.get("subagentRole").cloned().unwrap_or(Value::Null),
        "workspaceMode": thread.get("workspaceMode").cloned().unwrap_or(Value::Null),
        "swarmId": thread.get("swarmId").cloned().unwrap_or(Value::Null),
        "swarmMemberName": thread.get("swarmMemberName").cloned().unwrap_or(Value::Null),
        "pendingApproval": thread.get("pendingApproval").cloned().unwrap_or(Value::Null),
        "pendingUserInput": thread.get("pendingUserInput").cloned().unwrap_or(Value::Null),
        "activeSubagents": active_subagent_summaries(thread),
        "subagentCount": subagent_count,
        "liveSubagentCount": live_subagent_count,
        "waitingSubagentCount": waiting_subagent_count,
        "changedFilesSummary": changed_files_summary.unwrap_or(Value::Null),
        "lastTurnAtUnixMs": last_turn_at_unix_ms(thread),
        "lastCompletedAtUnixMs": last_completed_at_unix_ms(thread),
        "createdAtUnixMs": thread.get("createdAtUnixMs").cloned().unwrap_or(json!(now_ms())),
        "updatedAtUnixMs": thread.get("updatedAtUnixMs").cloned().unwrap_or(json!(now_ms()))
    }))
}

pub fn remove_thread(thread_id: &str) -> Value {
    threads().lock().unwrap().retain(|t| t.get("id").and_then(|v| v.as_str()) != Some(thread_id));
    crate::chat::thread_index::remove_from_index(thread_id);
    crate::chat::thread_cache::invalidate_thread_projection_cache(thread_id);
    persist();
    history(None)
}

pub fn chat_item(id: &str, kind: &str, text: &str, streaming: bool) -> Value {
    json!({
        "id": id,
        "kind": kind,
        "text": sanitize_chat_text(text),
        "title": Value::Null,
        "detail": Value::Null,
        "status": Value::Null,
        "streaming": streaming,
        "exitCode": Value::Null,
        "createdAtUnixMs": now_ms(),
        "attachments": []
    })
}

const KITE_ENVELOPE_AGENT_HEADER: &str = "\nThis is another agent, not the person.\n";

/// Returns true when a prompt string is an internal agent-to-agent dispatch envelope
/// or Swarm coordinator wakeup rather than a human-entered message.
pub fn is_internal_dispatch_prompt(prompt: &str) -> bool {
    let normalized = prompt.replace("\r\n", "\n");
    let trimmed = normalized.trim_start();
    if trimmed.starts_with("[kite from=\"")
        && trimmed.contains(KITE_ENVELOPE_AGENT_HEADER)
        && (trimmed.contains("\nBODY:\n") || trimmed.ends_with("\nBODY:"))
    {
        return true;
    }
    trimmed.starts_with("[Swarm Coordinator Wakeup — ")
}

/// Returns true when a stored transcript item is an internal dispatch wakeup turn.
pub fn is_internal_dispatch_item(item: &Value) -> bool {
    if item.get("kind").and_then(|v| v.as_str()) != Some("user") {
        return false;
    }
    if item.get("internalDispatch").and_then(|v| v.as_bool()) == Some(true) {
        return true;
    }
    item.get("text")
        .and_then(|v| v.as_str())
        .is_some_and(is_internal_dispatch_prompt)
}

/// Returns true for genuine human user items (excluding internal dispatch wakeups and
/// synthetic compaction command markers).
pub fn is_human_user_item(item: &Value) -> bool {
    item.get("kind").and_then(|k| k.as_str()) == Some("user")
        && !is_internal_dispatch_item(item)
        && item.get("internalCompaction").and_then(Value::as_bool) != Some(true)
}

/// Finds the first (`latest = false`) or most recent (`latest = true`) human user prompt text.
pub fn human_user_prompt(thread: &Value, latest: bool) -> Option<&str> {
    let items = thread.get("items").and_then(|v| v.as_array())?;
    let matched = if latest {
        items.iter().rev().find(|it| is_human_user_item(it))
    } else {
        items.iter().find(|it| is_human_user_item(it))
    };
    matched.and_then(|it| it.get("text").and_then(|t| t.as_str()))
}

/// Returns true when `title` is still a default placeholder or corrupted directive token
/// rather than a real conversation title.
pub fn is_placeholder_title(title: &str) -> bool {
    let trimmed = title.trim();
    trimmed.is_empty()
        || matches!(
            trimmed,
            "New Chat" | "New Agent Chat" | "Chat" | "Chat Thread"
        )
        || crate::chat::title_gen::is_protocol_directive_title(trimmed)
}

/// Cleans a raw prompt or response snippet into a concise single-line thread title.
pub fn clean_title_candidate(raw: &str, max_chars: usize) -> Option<String> {
    crate::chat::title_gen::clean_heuristic_title(raw, max_chars)
}

/// Derives a concise non-placeholder title from a thread's human prompts, attachments, or response.
pub fn derive_thread_title_from_thread(thread: &Value) -> Option<String> {
    crate::chat::title_gen::derive_heuristic_thread_title(thread)
}

/// Sets a derived thread title when the current title is still a placeholder or provisional.
/// Never overwrites user-authored (`"user"`), semantic LLM (`"llm"`), or provider (`"provider"`) titles.
pub fn apply_derived_title_if_needed(
    thread: &mut Value,
    origin: &str,
    refine_provisional: bool,
) -> bool {
    let current_origin = thread
        .get("titleOrigin")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let has_routine_id = thread
        .get("routineId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    let has_campaign_id = thread
        .get("campaignId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty());
    if matches!(current_origin, "user" | "llm" | "provider" | "routine" | "campaign" | "swarm")
        || has_routine_id
        || has_campaign_id
    {
        return false;
    }

    let current_title = thread
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let should_derive = is_placeholder_title(current_title)
        || crate::chat::title_swarm::is_swarm_command_title(current_title)
        || (refine_provisional && current_origin == "provisional");
    if !should_derive {
        return false;
    }

    let Some(derived) = crate::chat::title_swarm::swarm_title_from_thread(thread)
        .or_else(|| derive_thread_title_from_thread(thread))
    else {
        return false;
    };

    let changed = current_title != derived || current_origin != origin;
    if changed {
        thread["title"] = json!(derived);
        thread["titleOrigin"] = json!(origin);
    }
    changed
}

/// Re-derives and persists a thread's title from its stored transcript items.
pub fn regenerate_thread_title(thread_id: &str, profile_id: Option<&str>) -> Value {
    crate::chat::title_gen::regenerate_semantic_title(thread_id, profile_id)
}

pub use kite_acp::sanitize::sanitize_chat_text;
pub(crate) use kite_acp::sanitize::{
    sanitize_chat_text_with_state, starts_with_system_message_envelope_header, SanitizedChatText,
};

pub fn upsert_item(thread: &mut Value, item: &Value) {
    let id = item.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
    let Some(list) = thread
        .as_object_mut()
        .and_then(|object| object.get_mut("items"))
        .and_then(|items| items.as_array_mut())
    else {
        return;
    };
    if let Some(pos) = list
        .iter()
        .position(|existing| existing.get("id").and_then(|v| v.as_str()) == Some(id.as_str()))
    {
        let prev_text_len = list[pos]
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .len();
        let new_text_len = item
            .get("text")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .len();
        let has_tools_after = list[pos + 1..].iter().any(|later| {
            matches!(
                later.get("kind").and_then(|v| v.as_str()),
                Some("tool" | "command")
            )
        });
        let is_streaming_update =
            item.get("streaming").and_then(|v| v.as_bool()) == Some(true) && new_text_len > 0;
        let move_assistant_to_tail = item.get("kind").and_then(|v| v.as_str()) == Some("assistant")
            && (new_text_len > prev_text_len || (has_tools_after && is_streaming_update))
            && pos + 1 < list.len()
            && !list[pos + 1..]
                .iter()
                .any(|later| later.get("kind").and_then(|v| v.as_str()) == Some("user"));
        let slot = &mut list[pos];
        if let (Some(existing_obj), Some(new_obj)) = (slot.as_object_mut(), item.as_object()) {
            for (k, v) in new_obj {
                if v.is_null() {
                    continue;
                }
                if k == "createdAtUnixMs"
                    && existing_obj
                        .get(k)
                        .and_then(|x| x.as_i64())
                        .is_some_and(|x| x > 0)
                {
                    continue;
                }
                if let Some(s) = v.as_str() {
                    if (s.is_empty() || s == "tool")
                        && existing_obj
                            .get(k)
                            .and_then(|x| x.as_str())
                            .map(|x| !x.is_empty() && x != "tool")
                            .unwrap_or(false)
                    {
                        continue;
                    }
                }
                existing_obj.insert(k.clone(), v.clone());
            }
        } else {
            *slot = item.clone();
        }
        if move_assistant_to_tail {
            let moved = list.remove(pos);
            list.push(moved);
        }
    } else {
        list.push(item.clone());
    }
    crate::chat::thread_index::index_thread(thread);
}

pub const REWIND_THREAD_MISSING: &str = "That thread is not stored.";
pub const REWIND_MESSAGE_MISSING: &str = "That message is not in this thread.";

/// Drops the chosen user message and every later item.
///
/// This does not touch git and does not delete the thread. A missing thread or
/// a missing user message leaves the stored thread unchanged. When a valid
/// rewind runs, any active turn is cancelled first, stale turn metadata and
/// `providerSessionId` are cleared, and any warm persistent session for the
/// thread is invalidated so the next turn rebuilds clean context from the
/// truncated transcript.
pub fn rewind_thread_transcript(thread_id: &str, message_id: &str) -> Result<String, String> {
    if thread_id.is_empty() {
        return Err(REWIND_THREAD_MISSING.to_string());
    }
    if message_id.is_empty() {
        return Err(REWIND_MESSAGE_MISSING.to_string());
    }
    crate::persist::hydrate_thread(thread_id);
    let needs_cancel = {
        let stored = threads().lock().unwrap();
        let Some(thread) = stored
            .iter()
            .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id))
        else {
            return Err(REWIND_THREAD_MISSING.to_string());
        };
        let Some(items) = thread.get("items").and_then(|value| value.as_array()) else {
            return Err(REWIND_MESSAGE_MISSING.to_string());
        };
        let found = items.iter().any(|item| {
            item.get("id").and_then(|value| value.as_str()) == Some(message_id)
                && item.get("kind").and_then(|value| value.as_str()) == Some("user")
        });
        if !found {
            return Err(REWIND_MESSAGE_MISSING.to_string());
        }
        let status_running = matches!(
            thread.get("status").and_then(|value| value.as_str()),
            Some("running" | "waiting")
        );
        let live_running = crate::chat::runtime::live_turns()
            .lock()
            .ok()
            .and_then(|live| {
                live.by_thread
                    .get(thread_id)
                    .and_then(|rid| live.runs.get(rid))
                    .map(|run| !run.finished)
            })
            .unwrap_or(false);
        status_running || live_running
    };
    if needs_cancel {
        crate::chat::cancel_turn(thread_id);
    }
    let mut stored = threads().lock().unwrap();
    let Some(thread) = stored
        .iter_mut()
        .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id))
    else {
        return Err(REWIND_THREAD_MISSING.to_string());
    };
    let (text, truncated_len) = {
        let Some(items) = thread.get_mut("items").and_then(|value| value.as_array_mut()) else {
            return Err(REWIND_MESSAGE_MISSING.to_string());
        };
        let Some(index) = items.iter().position(|item| {
            item.get("id").and_then(|value| value.as_str()) == Some(message_id)
                && item.get("kind").and_then(|value| value.as_str()) == Some("user")
        }) else {
            return Err(REWIND_MESSAGE_MISSING.to_string());
        };
        let text = items
            .get(index)
            .and_then(|item| item.get("text"))
            .and_then(|value| value.as_str())
            .unwrap_or("")
            .to_string();
        items.truncate(index);
        (text, index)
    };
    thread["providerSessionId"] = Value::Null;
    thread["status"] = json!("idle");
    thread["stoppedByBuilder"] = json!(false);
    crate::chat::runtime::approval_queue::clear_all_pending_approvals(thread);
    thread["pendingUserInput"] = Value::Null;
    if let Some(reset_count) = thread.get("contextResetItemCount").and_then(|v| v.as_u64()) {
        if (reset_count as usize) > truncated_len {
            thread["contextResetItemCount"] = json!(truncated_len);
        }
    }
    if let Some(obj) = thread.as_object_mut() {
        obj.remove("turnFailure");
        obj.remove("quotaHandoffOffer");
        obj.remove("reflectionCandidate");
    }
    touch(thread);
    drop(stored);
    if let Ok(mut manager) = crate::chat::runtime::session_manager().lock() {
        manager.invalidate_session(thread_id);
    }
    persist();
    Ok(text)
}

pub fn apply_launch_choices(thread_id: &str, req: Option<&Value>) {
    let Some(req) = req else {
        return;
    };
    let mut patch = serde_json::Map::new();
    if let Some(provider) = req.get("provider").and_then(|v| v.as_str()) {
        patch.insert("provider".to_string(), json!(provider));
    }
    if let Some(mode) = req.get("mode").and_then(|v| v.as_str()) {
        patch.insert("mode".to_string(), json!(mode));
    }
    if let Some(model) = req.get("model") {
        patch.insert("model".to_string(), model.clone());
    }
    if let Some(effort) = req.get("effort") {
        patch.insert("effort".to_string(), effort.clone());
    }
    if let Some(orchestrator) = req.get("orchestrator") {
        patch.insert("orchestrator".to_string(), orchestrator.clone());
    }
    if !patch.is_empty() && crate::chat::thread_cache::launch_choices_need_configure(thread_id, &patch) {
        configure_thread(thread_id, &Value::Object(patch));
    }
}

#[cfg(test)]
pub(crate) fn test_thread_prefs_lock() -> std::sync::MutexGuard<'static, ()> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

#[cfg(test)]
mod rewind {
    use super::*;

    struct RemoveThread(String);

    impl Drop for RemoveThread {
        fn drop(&mut self) {
            if !threads().is_poisoned() && !std::thread::panicking() {
                remove_thread(&self.0);
            } else if let Ok(mut list) = threads().lock() {
                list.retain(|thread| thread.get("id").and_then(|v| v.as_str()) != Some(&self.0));
            }
        }
    }

    fn item_ids(thread: &Value) -> Vec<String> {
        thread
            .get("items")
            .and_then(|value| value.as_array())
            .unwrap_or(&Vec::new())
            .iter()
            .filter_map(|item| item.get("id").and_then(|value| value.as_str()).map(str::to_string))
            .collect()
    }

    #[test]
    fn truncation_removes_the_chosen_user_message_and_later_items_without_git() {
        let created = create_thread(None, "Rewind Probe", "claude", None);
        let thread_id = created
            .get("id")
            .and_then(|value| value.as_str())
            .unwrap()
            .to_string();
        let _cleanup = RemoveThread(thread_id.clone());
        {
            let mut stored = threads().lock().unwrap();
            let thread = stored
                .iter_mut()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .expect("created thread");
            thread["items"] = json!([
                chat_item("early", "user", "keep me", false),
                chat_item("mid", "assistant", "earlier answer", false),
                chat_item("target", "user", "rewrite this", false),
                chat_item("later", "assistant", "later answer", false),
                chat_item("tail", "tool", "later tool", false)
            ]);
        }

        let before = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("thread before rewind")
        };
        let missing = rewind_thread_transcript(&thread_id, "missing-message").expect_err("missing id");
        assert!(!missing.is_empty());
        let assistant = rewind_thread_transcript(&thread_id, "mid").expect_err("not a user message");
        assert!(!assistant.is_empty());
        let unchanged = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("thread still stored")
        };
        assert_eq!(unchanged, before, "a missing id must not change the thread");
        assert_eq!(item_ids(&unchanged), vec!["early", "mid", "target", "later", "tail"]);

        let text = rewind_thread_transcript(&thread_id, "target").expect("rewind");
        assert_eq!(text, "rewrite this");
        let after = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("thread survives rewind")
        };
        assert_eq!(after.get("id").and_then(|value| value.as_str()), Some(thread_id.as_str()));
        assert_eq!(after.get("title").and_then(|value| value.as_str()), Some("Rewind Probe"));
        assert_eq!(item_ids(&after), vec!["early", "mid"]);
        assert_eq!(after["items"][0]["text"], "keep me");
        assert_eq!(after["items"][1]["text"], "earlier answer");
    }

    #[test]
    fn rewind_clears_provider_session_and_turn_state_across_repeated_agent_edits() {
        let created = create_thread(Some("argos"), "Argos Rewind Probe", "antigravity", None);
        let thread_id = created
            .get("id")
            .and_then(|value| value.as_str())
            .unwrap()
            .to_string();
        let _cleanup = RemoveThread(thread_id.clone());
        {
            let mut stored = threads().lock().unwrap();
            let thread = stored
                .iter_mut()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .expect("created agent thread");
            thread["providerSessionId"] = json!("agy-sess-before-rewind");
            thread["status"] = json!("idle");
            thread["stoppedByBuilder"] = json!(true);
            thread["pendingApproval"] = json!({ "requestId": "req-1" });
            thread["pendingUserInput"] = json!({ "requestId": "inp-1" });
            thread["turnFailure"] = json!({ "kind": "cancelled", "message": "stopped" });
            thread["contextResetItemCount"] = json!(5);
            thread["items"] = json!([
                chat_item("early-user", "user", "initial question", false),
                chat_item("early-assistant", "assistant", "initial reply", false),
                chat_item("edit-v1", "user", "first draft", false)
            ]);
        }

        // First edit after stopping the turn
        let first = rewind_thread_transcript(&thread_id, "edit-v1").expect("first rewind");
        assert_eq!(first, "first draft");
        {
            let mut stored = threads().lock().unwrap();
            let thread = stored
                .iter_mut()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .expect("thread after first rewind");
            assert_eq!(item_ids(thread), vec!["early-user", "early-assistant"]);
            assert_eq!(thread["providerSessionId"], Value::Null);
            assert_eq!(thread["status"], json!("idle"));
            assert_eq!(thread["stoppedByBuilder"], json!(false));
            assert_eq!(thread["pendingApproval"], Value::Null);
            assert_eq!(thread["pendingUserInput"], Value::Null);
            assert!(thread.get("turnFailure").is_none());
            assert_eq!(thread["contextResetItemCount"], json!(2));

            // User sends edited v2
            thread["items"]
                .as_array_mut()
                .unwrap()
                .push(chat_item("edit-v2", "user", "second draft", false));
            thread["providerSessionId"] = json!("agy-sess-v2");
        }

        // Second edit right after sending v2
        let second = rewind_thread_transcript(&thread_id, "edit-v2").expect("second rewind");
        assert_eq!(second, "second draft");
        let after_second = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("thread after second rewind")
        };
        assert_eq!(item_ids(&after_second), vec!["early-user", "early-assistant"]);
        assert_eq!(after_second["providerSessionId"], Value::Null);
    }

    #[test]
    fn restore_command_refuses_before_git_when_flags_are_false() {
        let created = create_thread(None, "Restore Probe", "claude", None);
        let thread_id = created
            .get("id")
            .and_then(|value| value.as_str())
            .unwrap()
            .to_string();
        let _cleanup = RemoveThread(thread_id.clone());
        {
            let mut stored = threads().lock().unwrap();
            let thread = stored
                .iter_mut()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .expect("created thread");
            thread["providerCanRewind"] = json!(false);
            thread["isolatedCheckout"] = json!(true);
            thread["checkpointRef"] = json!("refs/kite/checkpoints/thread-1/run-1");
            thread["items"] = json!([chat_item("keep", "user", "stay", false)]);
        }
        let before = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("thread before restore")
        };

        let refused = tauri::async_runtime::block_on(crate::chat_commands::restore_thread_checkpoint(Some(json!({
            "threadId": thread_id,
            "folder": "C:/this/path/must/not/be/used"
        }))));
        assert_eq!(refused["restored"], json!(false));
        assert_eq!(
            refused["error"],
            json!("The provider cannot rewind this conversation.")
        );

        {
            let mut stored = threads().lock().unwrap();
            let thread = stored
                .iter_mut()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .expect("thread still stored");
            thread["providerCanRewind"] = json!(true);
            thread["isolatedCheckout"] = json!(false);
        }
        let shared = tauri::async_runtime::block_on(crate::chat_commands::restore_thread_checkpoint(Some(json!({
            "threadId": thread_id,
            "worktree": "/tmp/not-a-worktree"
        }))));
        assert_eq!(shared["restored"], json!(false));
        assert_eq!(
            shared["error"],
            json!("File restore stays off unless this thread has its own isolated checkout.")
        );

        let after = {
            let stored = threads().lock().unwrap();
            stored
                .iter()
                .find(|thread| thread.get("id").and_then(|value| value.as_str()) == Some(thread_id.as_str()))
                .cloned()
                .expect("restore must not delete the thread")
        };
        assert_eq!(item_ids(&after), item_ids(&before));
        assert_eq!(after["items"][0]["text"], "stay");

        let unknown = "missing-rewind-thread-does-not-exist";
        let missing = tauri::async_runtime::block_on(crate::chat_commands::restore_thread_checkpoint(Some(json!({
            "threadId": unknown
        }))));
        assert_eq!(missing["restored"], json!(false));
        assert!(missing["error"].as_str().is_some_and(|text| !text.is_empty()));
        let created_anyway = threads().lock().unwrap().iter().any(|thread| {
            thread.get("id").and_then(|value| value.as_str()) == Some(unknown)
        });
        assert!(!created_anyway, "a missing thread must not be created");
    }

    #[test]
    fn blank_thread_remembers_last_selected_model_and_effort() {
        let _prefs_lock = test_thread_prefs_lock();
        let tid = "temp-thread-model-memory";
        let _cleanup = RemoveThread(tid.to_string());
        configure_thread(tid, &json!({
            "model": "gemini-3.8-flash",
            "effort": "medium"
        }));
        let blank = blank_thread("blank-probe-id", None, "New Chat", "antigravity", None);
        assert_eq!(blank["model"], json!("gemini-3.8-flash"));
        assert_eq!(blank["effort"], json!("medium"));
        assert!(blank["providerOptions"].as_array().unwrap().iter().any(|opt| {
            opt["id"] == "effort" && opt["value"] == "medium"
        }));

        // Switching to a non-effort Antigravity model clears effort and does not inherit stale last_effort.
        let updated = configure_thread(tid, &json!({
            "provider": "antigravity",
            "model": "gemini-pro-orchestrator-neon"
        }));
        assert_eq!(updated["model"], json!("gemini-pro-orchestrator-neon"));
        assert!(updated["effort"].is_null(), "effort must clear on orchestrator model: {updated}");
        assert!(
            !updated["providerOptions"]
                .as_array()
                .unwrap()
                .iter()
                .any(|opt| opt["id"] == "effort"),
            "providerOptions must strip effort on orchestrator model"
        );
        let orch_blank = blank_thread("blank-orch-probe-id", None, "New Chat", "antigravity", None);
        assert_eq!(orch_blank["model"], json!("gemini-pro-orchestrator-neon"));
        assert!(orch_blank["effort"].is_null());
        assert!(orch_blank["providerOptions"].as_array().unwrap().is_empty());

        // Explicitly resetting effort to null must clear persist::last_effort() so new threads do not inherit stale effort.
        configure_thread(tid, &json!({
            "provider": "antigravity",
            "model": "gemini-3.8-flash",
            "effort": "high"
        }));
        let cleared = configure_thread(tid, &json!({ "effort": Value::Null }));
        assert!(cleared["effort"].is_null());
        let after_clear = blank_thread("blank-after-clear-id", None, "New Chat", "antigravity", None);
        assert_eq!(after_clear["model"], json!("gemini-3.8-flash"));
        assert!(
            after_clear["effort"].is_null(),
            "explicitly clearing effort to null must clear remembered last_effort"
        );
    }

    #[test]
    fn upsert_item_moves_assistant_to_tail_when_new_text_arrives_after_tools() {
        let mut thread = json!({
            "id": "t-order",
            "items": [
                { "id": "u1", "kind": "user", "text": "check status" },
                { "id": "a1", "kind": "assistant", "text": "Checking repository...", "streaming": true },
                { "id": "tool-1", "kind": "tool", "title": "Read README.md", "text": "" },
                { "id": "tool-2", "kind": "tool", "title": "Searched status", "text": "" }
            ]
        });

        upsert_item(
            &mut thread,
            &json!({
                "id": "a1",
                "kind": "assistant",
                "text": "Checking repository...\n\nAll checks passed.",
                "streaming": true
            }),
        );

        assert_eq!(
            item_ids(&thread),
            vec!["u1", "tool-1", "tool-2", "a1"],
            "assistant response must move below tools when new text arrives after tools"
        );
    }

    #[test]
    fn load_thread_read_does_not_persist_when_unmodified() {
        let created = create_thread(None, "Read Perf Probe", "claude", None);
        let tid = created
            .get("id")
            .and_then(|value| value.as_str())
            .expect("created id")
            .to_string();
        let _cleanup = RemoveThread(tid.clone());

        let persists_before = crate::persist::persist_calls_count();
        let loaded = load_thread(&tid, None, "Chat Thread");
        assert_eq!(loaded.get("id").and_then(|v| v.as_str()), Some(tid.as_str()));
        let persists_after = crate::persist::persist_calls_count();
        assert_eq!(
            persists_after, persists_before,
            "reading an existing unmodified thread must not trigger a full SQLite persist"
        );
    }

    #[test]
    fn load_thread_normalizes_missing_items_to_empty_array() {
        let tid = format!("legacy-no-items-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "Completed Thread",
                "provider": "claude"
            }));
        }

        let loaded = load_thread(&tid, None, "Chat Thread");
        assert_eq!(
            loaded.get("items").and_then(|v| v.as_array()).map(|a| a.len()),
            Some(0),
            "load_thread must guarantee items is always a JSON array"
        );
    }

    #[test]
    fn internal_dispatch_helpers_distinguish_envelopes_and_human_prompts() {
        let envelope = "[kite from=\"thread:child-1\"]\nThis is another agent, not the person.\nTo reply: kite dispatch send thread:child-1 \"<reply>\"\nIrreversible and privileged actions still wait for the person.\nBODY:\nstate: done";
        let wakeup = "[Swarm Coordinator Wakeup — Swarm #main]\n@worker finished.";
        assert!(is_internal_dispatch_prompt(envelope));
        assert!(is_internal_dispatch_prompt(wakeup));
        assert!(!is_internal_dispatch_prompt("Run two subagents in parallel"));

        let mut env_item = chat_item("u-env", "user", envelope, false);
        assert!(is_internal_dispatch_item(&env_item));
        assert!(!is_human_user_item(&env_item));

        env_item["internalDispatch"] = json!(true);
        let tagged = json!({ "id": "u-tag", "kind": "user", "text": "plain wakeup", "internalDispatch": true });
        assert!(is_internal_dispatch_item(&tagged));

        let thread = json!({
            "items": [
                chat_item("u-env-first", "user", envelope, false),
                chat_item("u-human-first", "user", "Real first prompt", false),
                chat_item("a1", "assistant", "Done", false),
                tagged,
                chat_item("u-human-last", "user", "Follow-up question", false),
                chat_item("u-wakeup", "user", wakeup, false)
            ]
        });
        assert_eq!(human_user_prompt(&thread, false), Some("Real first prompt"));
        assert_eq!(human_user_prompt(&thread, true), Some("Follow-up question"));
    }

    #[test]
    fn clean_title_candidate_handles_leading_newlines_markdown_fences_quotes_and_pua_tokens() {
        assert_eq!(
            clean_title_candidate("\n\n  # Fix thread sidebar routing\nDetails below", 60).as_deref(),
            Some("Fix thread sidebar routing")
        );
        assert_eq!(
            clean_title_candidate("> Quoted context\n\nWhy does workspaceId stay null?", 60).as_deref(),
            Some("Why does workspaceId stay null?")
        );
        assert_eq!(
            clean_title_candidate("```ts\nconst x = 1;\n```", 60).as_deref(),
            Some("const x = 1;")
        );
        // Mention chip payload: {"k":"file","i":"src/App.tsx","l":"App.tsx"}
        // Citation chip payload: {"m":"q","q":"quoted text","c":"Explain this hook"}
        let with_pua = "\u{E002}eyJrIjoiZmlsZSIsImkiOiJzcmMvQXBwLnRzeCIsImwiOiJBcHAudHN4In0\u{E003} \u{E000}eyJtIjoicSIsInEiOiJxdW90ZWQgdGV4dCIsImMiOiJFeHBsYWluIHRoaXMgaG9vayJ9\u{E001}";
        assert_eq!(
            clean_title_candidate(with_pua, 60).as_deref(),
            Some("@App.tsx Explain this hook")
        );
    }

    #[test]
    fn apply_derived_title_heals_placeholders_and_preserves_user_renames() {
        let mut stale = json!({
            "id": "stale-1",
            "title": "New Chat",
            "items": [
                chat_item("u1", "user", "\n- Debug workspace association in ThreadRoster", false)
            ]
        });
        assert!(apply_derived_title_if_needed(&mut stale, "generated", false));
        assert_eq!(
            stale.get("title").and_then(|v| v.as_str()),
            Some("Debug workspace association in ThreadRoster")
        );
        assert_eq!(
            stale.get("titleOrigin").and_then(|v| v.as_str()),
            Some("generated")
        );

        let mut manual = json!({
            "id": "manual-1",
            "title": "My Custom Name",
            "titleOrigin": "user",
            "items": [
                chat_item("u1", "user", "Some long prompt that should not overwrite manual title", false)
            ]
        });
        assert!(!apply_derived_title_if_needed(&mut manual, "generated", true));
        assert_eq!(
            manual.get("title").and_then(|v| v.as_str()),
            Some("My Custom Name")
        );
    }

    #[test]
    fn load_thread_and_history_heal_persisted_placeholder_titles() {
        let tid = format!("heal-placeholder-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());
        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": tid,
                "title": "New Chat",
                "provider": "claude",
                "status": "idle",
                "items": [
                    chat_item("u1", "user", "Hola", false),
                    chat_item("u2", "user", "Fix missing thread titles on New Chat", false)
                ]
            }));
        }

        let loaded = load_thread(&tid, None, "New Chat");
        assert_eq!(
            loaded.get("title").and_then(|v| v.as_str()),
            Some("Fix missing thread titles on New Chat")
        );

        let renamed = rename_thread(&tid, None, "Pinned Manual Title");
        assert_eq!(renamed.get("title").and_then(|v| v.as_str()), Some("Pinned Manual Title"));
        assert_eq!(renamed.get("titleOrigin").and_then(|v| v.as_str()), Some("user"));

        let regenerated = regenerate_thread_title(&tid, None);
        assert_eq!(
            regenerated.get("title").and_then(|v| v.as_str()),
            Some("Fix missing thread titles on New Chat")
        );
        assert_eq!(
            regenerated.get("titleOrigin").and_then(|v| v.as_str()),
            Some("generated")
        );
    }

    #[test]
    fn derive_title_falls_back_to_attachment_or_assistant_when_prompt_empty() {
        let mut att_item = chat_item("u1", "user", "   ", false);
        att_item["attachments"] = json!([{ "fileName": "architecture-diagram.png" }]);
        let att_thread = json!({ "items": [att_item] });
        assert_eq!(
            derive_thread_title_from_thread(&att_thread).as_deref(),
            Some("architecture-diagram.png")
        );

        let assistant_only = json!({
            "items": [
                chat_item("u1", "user", "   ", false),
                chat_item("a1", "assistant", "Here is the summary of your repository setup", false)
            ]
        });
        assert_eq!(
            derive_thread_title_from_thread(&assistant_only).as_deref(),
            Some("Here is the summary of your repository setup")
        );
    }

    #[test]
    fn sanitize_chat_text_strips_system_message_envelopes_and_repairs_paragraph_seams() {
        let complete = "Checking files.\n\nuser\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user. It is provided by the system as important information to pay attention to.\n\n<SYSTEM_MESSAGE>\n[Message] timestamp=2026-11-18T01:00:00Z sender=sub1 content=OK\n</SYSTEM_MESSAGE>Confirmado, ya terminó.";
        assert_eq!(
            sanitize_chat_text(complete),
            "Checking files.\n\nConfirmado, ya terminó."
        );

        let crlf_standalone = "Before.\r\n\r\nuser\r\n<SYSTEM_MESSAGE>\r\n[Message] sender=task-1 content=done\r\n</SYSTEM_MESSAGE>After.";
        assert_eq!(sanitize_chat_text(crlf_standalone), "Before.\n\nAfter.");

        let unclosed = "Partial answer.\n\nuser\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] sender=sub2";
        assert_eq!(sanitize_chat_text(unclosed), "Partial answer.");

        let unclosed_only = "user\nThe following is a <SYSTEM_MESSAGE> not actually sent by the user.\n<SYSTEM_MESSAGE>\n[Message] pending";
        assert_eq!(sanitize_chat_text(unclosed_only), "");

        let code_mention = "We sanitize `<SYSTEM_MESSAGE>` and prose mentioning <SYSTEM_MESSAGE> tags safely.";
        assert_eq!(sanitize_chat_text(code_mention), code_mention);

        let world_delta = " world";
        assert_eq!(sanitize_chat_text(world_delta), " world");
    }

    #[test]
    fn summary_of_computes_last_turn_at_unix_ms_from_human_user_items() {
        let tid = format!("turn-ts-{}", uuid::Uuid::new_v4().simple());
        let empty = json!({
            "id": format!("{tid}-empty"),
            "title": "Empty",
            "provider": "claude",
            "status": "idle",
            "items": [],
            "createdAtUnixMs": 1_000,
            "updatedAtUnixMs": 1_000
        });
        let empty_summary = summary_of(&empty).expect("empty summary");
        assert_eq!(empty_summary["lastTurnAtUnixMs"], Value::Null);

        let mut u1 = chat_item("u1", "user", "First turn", false);
        u1["createdAtUnixMs"] = json!(1_500);
        let mut u2 = chat_item("u2", "user", "Second turn", false);
        u2["createdAtUnixMs"] = json!(3_200);
        let mut internal = chat_item("u-int", "user", "Internal wakeup", false);
        internal["internalDispatch"] = json!(true);
        internal["createdAtUnixMs"] = json!(4_800);

        let populated = json!({
            "id": tid,
            "title": "Active",
            "provider": "claude",
            "status": "running",
            "items": [u1, u2, internal],
            "createdAtUnixMs": 1_000,
            "updatedAtUnixMs": 9_999
        });
        let summary = summary_of(&populated).expect("populated summary");
        assert_eq!(summary["lastTurnAtUnixMs"], json!(3_200));
        assert_eq!(summary["lastCompletedAtUnixMs"], Value::Null);
    }

    #[test]
    fn summary_of_and_stub_preserve_last_completed_at_unix_ms() {
        let tid = format!("completed-ts-{}", uuid::Uuid::new_v4().simple());
        let mut u1 = chat_item("u1", "user", "Prompt", false);
        u1["createdAtUnixMs"] = json!(1_000);
        let mut a1 = chat_item("a1", "assistant", "Done", false);
        a1["createdAtUnixMs"] = json!(2_400);
        let mut streaming = chat_item("a2", "assistant", "Working...", true);
        streaming["createdAtUnixMs"] = json!(9_000);

        let populated = json!({
            "id": tid,
            "title": "Completed",
            "provider": "claude",
            "status": "idle",
            "items": [u1, a1, streaming],
            "createdAtUnixMs": 900,
            "updatedAtUnixMs": 9_000
        });
        let summary = summary_of(&populated).expect("summary");
        assert_eq!(summary["lastCompletedAtUnixMs"], json!(2_400));

        let stub = crate::persist::to_thread_stub(&populated);
        let stub_summary = summary_of(&stub).expect("stub summary");
        assert_eq!(stub_summary["lastTurnAtUnixMs"], json!(1_000));
        assert_eq!(stub_summary["lastCompletedAtUnixMs"], json!(2_400));
    }

    #[test]
    fn history_orders_working_above_finished_and_finished_by_completion_time() {
        let run_old = format!("hist-run-old-{}", uuid::Uuid::new_v4().simple());
        let run_new = format!("hist-run-new-{}", uuid::Uuid::new_v4().simple());
        let done_fast_unread = format!("hist-done-fast-{}", uuid::Uuid::new_v4().simple());
        let done_later_read = format!("hist-done-later-{}", uuid::Uuid::new_v4().simple());
        let _c1 = RemoveThread(run_old.clone());
        let _c2 = RemoveThread(run_new.clone());
        let _c3 = RemoveThread(done_fast_unread.clone());
        let _c4 = RemoveThread(done_later_read.clone());

        let make_user = |id: &str, ts: i64| {
            let mut item = chat_item(id, "user", "Prompt", false);
            item["createdAtUnixMs"] = json!(ts);
            item
        };

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": run_old,
                "profileId": Value::Null,
                "title": "Running Old",
                "provider": "claude",
                "status": "running",
                "items": [make_user("u-ro", 1_000)],
                "createdAtUnixMs": 1_000,
                "updatedAtUnixMs": 1_000
            }));
            list.push(json!({
                "id": done_fast_unread,
                "profileId": Value::Null,
                "title": "Done Fast Unread",
                "provider": "claude",
                "status": "idle",
                "unread": true,
                "items": [make_user("u-df", 2_500)],
                "lastCompletedAtUnixMs": 2_600,
                "createdAtUnixMs": 2_500,
                "updatedAtUnixMs": 2_600
            }));
            list.push(json!({
                "id": done_later_read,
                "profileId": Value::Null,
                "title": "Done Later Read",
                "provider": "claude",
                "status": "idle",
                "unread": false,
                "items": [make_user("u-dl", 1_500)],
                "lastCompletedAtUnixMs": 3_100,
                "createdAtUnixMs": 1_500,
                "updatedAtUnixMs": 3_100
            }));
            list.push(json!({
                "id": run_new,
                "profileId": Value::Null,
                "title": "Running New",
                "provider": "claude",
                "status": "running",
                "items": [make_user("u-rn", 2_000)],
                "createdAtUnixMs": 2_000,
                "updatedAtUnixMs": 2_000
            }));
        }

        let res = history(None);
        let ids: Vec<String> = res["summaries"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
            .filter(|id| {
                id == &run_old || id == &run_new || id == &done_fast_unread || id == &done_later_read
            })
            .collect();
        assert_eq!(
            ids,
            vec![run_new, run_old, done_later_read, done_fast_unread],
            "working threads must stay above finished threads; finished threads order by completion time regardless of unread"
        );
    }

    #[test]
    fn history_for_threads_orders_newest_first_and_keeps_concurrent_working_stable() {
        let agent_id = format!("prof-order-{}", uuid::Uuid::new_v4().simple());
        let old_id = format!("hist-old-{}", uuid::Uuid::new_v4().simple());
        let mid_id = format!("hist-mid-{}", uuid::Uuid::new_v4().simple());
        let new_id = format!("hist-new-{}", uuid::Uuid::new_v4().simple());
        let gen_old_id = format!("gen-old-{}", uuid::Uuid::new_v4().simple());
        let gen_mid_id = format!("gen-mid-{}", uuid::Uuid::new_v4().simple());
        let gen_new_id = format!("gen-new-{}", uuid::Uuid::new_v4().simple());
        let _cleanup_old = RemoveThread(old_id.clone());
        let _cleanup_mid = RemoveThread(mid_id.clone());
        let _cleanup_new = RemoveThread(new_id.clone());
        let _cleanup_gen_old = RemoveThread(gen_old_id.clone());
        let _cleanup_gen_mid = RemoveThread(gen_mid_id.clone());
        let _cleanup_gen_new = RemoveThread(gen_new_id.clone());

        let make_user = |id: &str, ts: i64| {
            let mut item = chat_item(id, "user", "Prompt", false);
            item["createdAtUnixMs"] = json!(ts);
            item
        };

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": gen_old_id,
                "profileId": Value::Null,
                "title": "General Old",
                "provider": "claude",
                "status": "idle",
                "items": [make_user("g-u-old", 1_000)],
                "createdAtUnixMs": 1_000,
                "updatedAtUnixMs": 1_100
            }));
            list.push(json!({
                "id": gen_mid_id,
                "profileId": Value::Null,
                "title": "General Mid Working",
                "provider": "claude",
                "status": "running",
                "items": [make_user("g-u-mid", 2_000)],
                "createdAtUnixMs": 1_500,
                "updatedAtUnixMs": 2_000
            }));
            list.push(json!({
                "id": gen_new_id,
                "profileId": Value::Null,
                "title": "General New Working",
                "provider": "claude",
                "status": "running",
                "items": [make_user("g-u-new", 3_000)],
                "createdAtUnixMs": 2_500,
                "updatedAtUnixMs": 3_000
            }));
            list.push(json!({
                "id": old_id,
                "profileId": agent_id,
                "title": "Old",
                "provider": "claude",
                "status": "idle",
                "items": [make_user("u-old", 1_000)],
                "createdAtUnixMs": 1_000,
                "updatedAtUnixMs": 1_100
            }));
            list.push(json!({
                "id": mid_id,
                "profileId": agent_id,
                "title": "Mid Working",
                "provider": "claude",
                "status": "running",
                "items": [make_user("u-mid", 2_000)],
                "createdAtUnixMs": 1_500,
                "updatedAtUnixMs": 2_000
            }));
            list.push(json!({
                "id": new_id,
                "profileId": agent_id,
                "title": "New Working",
                "provider": "claude",
                "status": "running",
                "items": [make_user("u-new", 3_000)],
                "createdAtUnixMs": 2_500,
                "updatedAtUnixMs": 3_000
            }));
        }

        let ordered_ids = |res: Value| -> Vec<String> {
            res["summaries"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
                .filter(|id| {
                    id == &old_id
                        || id == &mid_id
                        || id == &new_id
                        || id == &gen_old_id
                        || id == &gen_mid_id
                        || id == &gen_new_id
                })
                .collect()
        };

        assert_eq!(
            ordered_ids(history(None)),
            vec![gen_new_id.clone(), gen_mid_id.clone(), gen_old_id.clone()],
            "general Threads history(None) must exclude Agent chats (non-empty profileId)"
        );
        assert_eq!(
            ordered_ids(history(Some(&agent_id))),
            vec![old_id.clone(), mid_id.clone(), new_id.clone()],
            "agent-scoped history must keep existing insertion/tabOrder ordering unchanged and exclude general threads"
        );

        // Streaming chunk touch() advances updatedAtUnixMs on gen_mid_id above gen_new_id while both run.
        {
            let mut list = threads().lock().unwrap();
            if let Some(mid) = list.iter_mut().find(|t| t.get("id").and_then(Value::as_str) == Some(&gen_mid_id)) {
                mid["updatedAtUnixMs"] = json!(9_999);
            }
        }
        assert_eq!(ordered_ids(history(None)), vec![gen_new_id.clone(), gen_mid_id.clone(), gen_old_id.clone()]);
    }

    #[test]
    fn summary_of_and_history_preserve_stub_metadata_without_hydrating() {
        let stub_id = format!("stub-summary-{}", uuid::Uuid::new_v4().simple());
        let empty_stub_id = format!("stub-empty-{}", uuid::Uuid::new_v4().simple());
        let _cleanup_1 = RemoveThread(stub_id.clone());
        let _cleanup_2 = RemoveThread(empty_stub_id.clone());

        {
            let mut list = threads().lock().unwrap();
            list.push(json!({
                "id": stub_id,
                "profileId": Value::Null,
                "title": "New Chat",
                "provider": "claude",
                "status": "idle",
                "items": [],
                "_kiteStub": true,
                "itemCount": 4,
                "lastTurnAtUnixMs": 42_000,
                "createdAtUnixMs": 1_000,
                "updatedAtUnixMs": 50_000
            }));
            list.push(json!({
                "id": empty_stub_id,
                "profileId": Value::Null,
                "title": "Empty Stub",
                "provider": "claude",
                "status": "idle",
                "items": [],
                "_kiteStub": true,
                "itemCount": 0,
                "createdAtUnixMs": 1_000,
                "updatedAtUnixMs": 10_000
            }));
        }

        let res = history(None);
        let summaries = res["summaries"].as_array().expect("summaries");
        let populated = summaries
            .iter()
            .find(|s| s.get("id").and_then(Value::as_str) == Some(stub_id.as_str()))
            .expect("populated stub summary");
        assert_eq!(populated["hasContent"], json!(true));
        assert_eq!(populated["lastTurnAtUnixMs"], json!(42_000));
        assert_eq!(populated["title"], json!("New Chat"));

        let empty = summaries
            .iter()
            .find(|s| s.get("id").and_then(Value::as_str) == Some(empty_stub_id.as_str()))
            .expect("empty stub summary");
        assert_eq!(empty["hasContent"], json!(false));

        let stored_stub = threads()
            .lock()
            .unwrap()
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(stub_id.as_str()))
            .cloned()
            .expect("stub still in threads()");
        assert!(crate::persist::is_thread_stub(&stored_stub));
    }

    #[test]
    fn configure_thread_and_apply_launch_choices_persist_orchestrator_and_clear_on_provider_switch() {
        let _prefs_lock = test_thread_prefs_lock();
        let tid = format!("orch-thread-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());
        let blank = blank_thread(&tid, None, "Orch Test", "antigravity", None);
        assert_eq!(blank["orchestrator"], Value::Null);
        threads().lock().unwrap().push(blank);

        apply_launch_choices(
            &tid,
            Some(&json!({
                "provider": "antigravity",
                "model": "gemini-pro-orchestrator-neon",
                "effort": "high",
                "orchestrator": {
                    "planner": { "modelId": "claude-opus-5-5", "effort": "high" },
                    "executor": { "modelId": "claude-sonnet-5-5", "effort": "medium" }
                }
            })),
        );

        let after_launch = configure_thread(
            &tid,
            &json!({
                "orchestrator": {
                    "executor": { "modelId": "gemini-4-neon", "effort": "xhigh" }
                }
            }),
        );
        assert_eq!(after_launch["effort"], Value::Null);
        assert_eq!(after_launch["orchestrator"]["planner"]["modelId"], "claude-opus-5-5");
        assert_eq!(after_launch["orchestrator"]["planner"]["effort"], "high");
        assert_eq!(after_launch["orchestrator"]["executor"]["modelId"], "gemini-4-neon");
        assert_eq!(after_launch["orchestrator"]["executor"]["effort"], "xhigh");

        let switched = configure_thread(&tid, &json!({ "provider": "claude" }));
        assert_eq!(switched["orchestrator"], Value::Null);
    }

    #[test]
    fn active_subagent_summaries_include_model_clipped_latest_activity_and_step_count() {
        let long_activity = format!("Running deep verification across modules: {}", "z".repeat(120));
        let thread = json!({
            "id": "parent-active-tele",
            "title": "Parent",
            "provider": "antigravity",
            "status": "running",
            "items": [],
            "subagentRuns": [
                {
                    "subagentId": "sub-child-1",
                    "childThreadId": "child-thread-1",
                    "role": "Implementer",
                    "provider": "claude",
                    "model": "claude-sonnet-4-5",
                    "status": "running",
                    "stepCount": 4,
                    "latestActivity": long_activity,
                    "startedAtUnixMs": 1_000,
                    "updatedAtUnixMs": 2_000
                },
                {
                    "subagentId": "sub-embedded-2",
                    "role": "Explorer",
                    "provider": "grok",
                    "model": "grok-code-fast",
                    "status": "waiting",
                    "latestActivity": "  Checking   active_subagent_summaries  ",
                    "items": [
                        { "id": "s1", "kind": "tool", "title": "Read threads.rs" },
                        { "id": "s2", "kind": "reasoning", "text": "Inspecting schema" }
                    ],
                    "startedAtUnixMs": 1_200,
                    "updatedAtUnixMs": 2_200
                },
                {
                    "subagentId": "sub-done-3",
                    "role": "Done",
                    "status": "completed",
                    "stepCount": 9,
                    "latestActivity": "Completed"
                }
            ]
        });

        let summary = summary_of(&thread).expect("summary");
        let active = summary["activeSubagents"].as_array().expect("activeSubagents");
        assert_eq!(active.len(), 2);

        assert_eq!(active[0]["subagentId"], "sub-child-1");
        assert_eq!(active[0]["model"], "claude-sonnet-4-5");
        assert_eq!(active[0]["stepCount"], 4);
        let clipped = active[0]["latestActivity"].as_str().expect("clipped activity");
        assert!(clipped.ends_with('…'));
        assert!(clipped.chars().count() <= 101);

        assert_eq!(active[1]["subagentId"], "sub-embedded-2");
        assert_eq!(active[1]["model"], "grok-code-fast");
        assert_eq!(active[1]["stepCount"], 2);
        assert_eq!(active[1]["latestActivity"], "Checking active_subagent_summaries");
    }

    #[test]
    fn rename_thread_with_origin_supports_provisional_and_summary_exposes_title_origin() {
        let created = create_thread(None, "New Chat", "claude", None);
        let tid = created["id"].as_str().unwrap().to_string();
        let _cleanup = RemoveThread(tid.clone());

        let initial_summary = summary_of(&created).expect("initial summary");
        assert_eq!(initial_summary["titleOrigin"], Value::Null);

        let prov = rename_thread_with_origin(&tid, None, "Sesión de voz", Some("provisional"));
        assert_eq!(prov["title"], json!("Sesión de voz"));
        assert_eq!(prov["titleOrigin"], json!("provisional"));
        let prov_summary = summary_of(&prov).expect("provisional summary");
        assert_eq!(prov_summary["titleOrigin"], json!("provisional"));

        let user_renamed = rename_thread_with_origin(&tid, None, "Manual Custom Title", None);
        assert_eq!(user_renamed["title"], json!("Manual Custom Title"));
        assert_eq!(user_renamed["titleOrigin"], json!("user"));
        let user_summary = summary_of(&user_renamed).expect("user summary");
        assert_eq!(user_summary["titleOrigin"], json!("user"));

        // Provisional rename must not downgrade an existing user/llm/provider title.
        let blocked = rename_thread_with_origin(&tid, None, "Overwrite Attempt", Some("provisional"));
        assert_eq!(blocked["title"], json!("Manual Custom Title"));
        assert_eq!(blocked["titleOrigin"], json!("user"));

        // Derived title helper must also respect provider titles.
        let mut provider_titled = json!({
            "id": "prov-lock",
            "title": "Provider Title",
            "titleOrigin": "provider",
            "items": [chat_item("u1", "user", "Some long prompt here", false)]
        });
        assert!(!apply_derived_title_if_needed(&mut provider_titled, "generated", true));
        assert_eq!(provider_titled["title"], json!("Provider Title"));
    }

    #[test]
    fn configure_thread_fresh_context_clears_provider_session_id_without_dropping_items_and_invalidates_warm_session() {
        let tid = format!("fresh-ctx-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());

        let mut thread = blank_thread(&tid, None, "Clear Context Test", "antigravity", None);
        thread["providerSessionId"] = json!("provider-sess-123");
        thread["items"] = json!([
            chat_item("u1", "user", "First turn prompt", false),
            chat_item("a1", "assistant", "First turn reply", false),
        ]);
        replace_thread(&thread);

        {
            let mut mgr = crate::chat::runtime::session_manager().lock().unwrap();
            let spec = crate::chat::session::SessionSpec {
                thread_id: tid.clone(),
                driver: "antigravity".to_string(),
                connection_id: None,
                working_directory: None,
                mode: crate::chat::session::SessionMode::Persistent,
                recipe: None,
                resume_handle: Some("provider-sess-123".to_string()),
                extra_env: Vec::new(),
            };
            let transport = Box::new(
                crate::chat::session::ScriptedTransport::new()
                    .with_resume_handle("provider-sess-123"),
            );
            mgr.attach(spec, transport).unwrap();
            mgr.start(&tid).unwrap();
            assert!(mgr.status(&tid).is_some());
        }

        let updated = configure_thread(&tid, &json!({ "freshContext": true }));
        assert_eq!(updated["providerSessionId"], Value::Null);
        assert_eq!(updated["items"].as_array().map(Vec::len), Some(2));
        assert_eq!(updated["items"][0]["text"], json!("First turn prompt"));
        assert_eq!(updated["items"][1]["text"], json!("First turn reply"));
        assert!(
            crate::chat::runtime::session_manager()
                .lock()
                .unwrap()
                .status(&tid)
                .is_none(),
            "freshContext: true must invalidate any warm session in session_manager"
        );
    }

    #[test]
    fn apply_thread_available_commands_persists_and_clears_on_provider_switch() {
        let tid = format!("cmd-thread-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());

        let thread = blank_thread(&tid, None, "Commands Test", "antigravity", None);
        assert_eq!(thread["availableCommands"], json!([]));
        replace_thread(&thread);

        let cmds = vec![crate::chat::session::SlashCommandInfo {
            name: "/compact".to_string(),
            description: Some("Compact conversation".to_string()),
            input_hint: Some("focus".to_string()),
        }];
        assert!(apply_thread_available_commands(&tid, &cmds));
        assert!(!apply_thread_available_commands(&tid, &cmds));

        let loaded = load_thread(&tid, None, "Commands Test");
        assert_eq!(
            loaded["availableCommands"],
            json!([{
                "name": "/compact",
                "description": "Compact conversation",
                "inputHint": "focus"
            }])
        );

        let switched = configure_thread(&tid, &json!({ "provider": "claude" }));
        assert_eq!(switched["availableCommands"], json!([]));
    }

    #[test]
    fn routine_threads_resist_title_overwrite_and_self_heal_corrupted_suggestion_titles() {
        let tid = format!("routine-heal-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("r-heal-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());

        assert!(is_placeholder_title(":::suggestion"));

        {
            let mut list = crate::persist::routines().lock().unwrap();
            list.push(json!({
                "id": rid,
                "name": "Roadmap Pulse"
            }));
        }

        let mut thread = blank_thread(&tid, Some("agent-po"), ":::suggestion", "antigravity", None);
        thread["routineId"] = json!(rid);
        thread["items"] = json!([
            chat_item("u1", "user", "[Look-Around Mode] inspect workspace", false),
            chat_item("a1", "assistant", ":::suggestion {\"title\": \"Fix\"} :::", false),
        ]);
        replace_thread(&thread);

        assert!(!apply_derived_title_if_needed(&mut thread, "generated", true));
        let summary = summary_of(&thread).expect("summary should exist");
        assert_eq!(summary["title"], json!("Routine"));

        let loaded = load_thread(&tid, Some("agent-po"), "New Chat");
        assert_eq!(loaded["title"], json!("Routine: Roadmap Pulse"));
        assert_eq!(loaded["titleOrigin"], json!("routine"));

        crate::persist::routines()
            .lock()
            .unwrap()
            .retain(|r| r.get("id").and_then(Value::as_str) != Some(rid.as_str()));
    }

    #[test]
    fn summary_of_preserves_routine_id_and_null_for_manual_chats() {
        let aid = format!("agent-sum-{}", uuid::Uuid::new_v4().simple());
        let manual_tid = format!("manual-sum-{}", uuid::Uuid::new_v4().simple());
        let routine_tid = format!("routine-sum-{}", uuid::Uuid::new_v4().simple());
        let rid = format!("r-sum-{}", uuid::Uuid::new_v4().simple());
        let _cleanup_manual = RemoveThread(manual_tid.clone());
        let _cleanup_routine = RemoveThread(routine_tid.clone());

        let manual = blank_thread(&manual_tid, Some(&aid), "Direct Chat", "antigravity", None);
        let mut routine = blank_thread(&routine_tid, Some(&aid), "Routine Run", "antigravity", None);
        routine["routineId"] = json!(rid);

        replace_thread(&manual);
        replace_thread(&routine);

        let manual_summary = summary_of(&manual).expect("manual summary");
        let routine_summary = summary_of(&routine).expect("routine summary");
        assert_eq!(manual_summary["routineId"], Value::Null);
        assert_eq!(routine_summary["routineId"], json!(rid));

        let hist = history(Some(&aid));
        let rows = hist["summaries"].as_array().expect("summaries array");
        let listed_manual = rows
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(manual_tid.as_str()))
            .expect("manual listed");
        let listed_routine = rows
            .iter()
            .find(|r| r.get("id").and_then(Value::as_str) == Some(routine_tid.as_str()))
            .expect("routine listed");
        assert_eq!(listed_manual["campaignId"], Value::Null);
        assert_eq!(listed_manual["campaignStage"], Value::Null);
        assert_eq!(listed_routine["routineId"], json!(rid));

        let mut campaign_thread =
            blank_thread(&format!("camp-sum-{}", uuid::Uuid::new_v4().simple()), Some(&aid), "Campaign Scout", "antigravity", None);
        campaign_thread["campaignId"] = json!("camp-123");
        campaign_thread["campaignStage"] = json!("scout");
        let camp_summary = summary_of(&campaign_thread).expect("campaign summary");
        assert_eq!(camp_summary["campaignId"], json!("camp-123"));
        assert_eq!(camp_summary["campaignStage"], json!("scout"));
        assert_eq!(listed_manual["routineId"], Value::Null);
        assert_eq!(listed_routine["routineId"], json!(rid));
    }

    #[test]
    fn configure_thread_workspace_switch_clears_stale_cwd_and_invalidates_warm_session() {
        let tid = format!("ws-switch-{}", uuid::Uuid::new_v4().simple());
        let _cleanup = RemoveThread(tid.clone());

        let mut thread = blank_thread(&tid, None, "Workspace Switch Test", "antigravity", Some("ws-old"));
        thread["workingDirectory"] = json!("C:/old-repo");
        thread["providerSessionId"] = json!("provider-sess-old");
        replace_thread(&thread);

        {
            let mut mgr = crate::chat::runtime::session_manager().lock().unwrap();
            let spec = crate::chat::session::SessionSpec {
                thread_id: tid.clone(),
                driver: "antigravity".to_string(),
                connection_id: None,
                working_directory: Some("C:/old-repo".to_string()),
                mode: crate::chat::session::SessionMode::Persistent,
                recipe: None,
                resume_handle: Some("provider-sess-old".to_string()),
                extra_env: Vec::new(),
            };
            let transport = Box::new(
                crate::chat::session::ScriptedTransport::new()
                    .with_resume_handle("provider-sess-old"),
            );
            mgr.attach(spec, transport).unwrap();
            mgr.start(&tid).unwrap();
            assert!(mgr.status(&tid).is_some());
        }

        let updated = configure_thread(&tid, &json!({ "workspaceId": "ws-new" }));
        assert_eq!(updated["workspaceId"], json!("ws-new"));
        assert_eq!(updated["workingDirectory"], Value::Null);
        assert_eq!(updated["providerSessionId"], Value::Null);
        assert!(
            crate::chat::runtime::session_manager()
                .lock()
                .unwrap()
                .status(&tid)
                .is_none(),
            "switching workspaceId must invalidate warm persistent session"
        );
    }

    #[test]
    fn thread_mode_source_defaults_inherited_and_marks_user_on_explicit_mode_change() {
        let created = create_thread(None, "Mode Source Check", "claude", None);
        let tid = created["id"].as_str().unwrap().to_string();
        let _cleanup = RemoveThread(tid.clone());
        assert_eq!(created["modeSource"], json!("inherited"));

        let model_only = configure_thread(&tid, &json!({ "title": "Renamed" }));
        assert_eq!(model_only["modeSource"], json!("inherited"));

        let user_set = configure_thread(&tid, &json!({ "mode": "readOnly" }));
        assert_eq!(user_set["mode"], json!("readOnly"));
        assert_eq!(user_set["modeSource"], json!("user"));

        let still_user = configure_thread(&tid, &json!({ "title": "Renamed Again" }));
        assert_eq!(still_user["modeSource"], json!("user"));
    }

    #[test]
    fn background_and_campaign_configure_thread_does_not_poison_global_last_model_or_effort() {
        let prev_model = crate::persist::last_model().lock().unwrap().clone();
        let prev_effort = crate::persist::last_effort().lock().unwrap().clone();
        let prev_provider = crate::persist::last_provider().lock().unwrap().clone();

        *crate::persist::last_model().lock().unwrap() = Some("gemini-4-neon".to_string());
        *crate::persist::last_effort().lock().unwrap() = Some("xhigh".to_string());
        *crate::persist::last_provider().lock().unwrap() = "antigravity".to_string();

        let review = create_thread(None, "Learning Review", "antigravity", None);
        let review_tid = review["id"].as_str().unwrap().to_string();
        let _c1 = RemoveThread(review_tid.clone());
        let configured_review = configure_thread(
            &review_tid,
            &json!({
                "provider": "antigravity",
                "model": "gemini-4-hydrogen",
                "effort": "low",
                "sideChat": true,
                "ephemeral": true,
                "preserveGlobalDefaults": true
            }),
        );
        assert_eq!(configured_review["model"], json!("gemini-4-hydrogen"));
        assert_eq!(configured_review["effort"], json!("low"));
        assert_eq!(
            crate::persist::last_model().lock().unwrap().as_deref(),
            Some("gemini-4-neon")
        );
        assert_eq!(
            crate::persist::last_effort().lock().unwrap().as_deref(),
            Some("xhigh")
        );

        let camp = create_thread(None, "Campaign Scout", "antigravity", None);
        let camp_tid = camp["id"].as_str().unwrap().to_string();
        let _c2 = RemoveThread(camp_tid.clone());
        {
            let mut all = threads().lock().unwrap();
            if let Some(t) = all.iter_mut().find(|t| t["id"] == camp_tid) {
                t["campaignId"] = json!("camp-test");
            }
        }
        let configured_camp = configure_thread(
            &camp_tid,
            &json!({
                "provider": "codex",
                "model": "o3-mini",
                "effort": "low"
            }),
        );
        assert_eq!(configured_camp["model"], json!("o3-mini"));
        assert_eq!(
            crate::persist::last_model().lock().unwrap().as_deref(),
            Some("gemini-4-neon")
        );
        assert_eq!(
            crate::persist::last_effort().lock().unwrap().as_deref(),
            Some("xhigh")
        );
        assert_eq!(
            crate::persist::last_provider().lock().unwrap().as_str(),
            "antigravity"
        );

        // Verify legacy `{ provider, effort }` providerOptions normalize inside sanitize_options.
        let sanitized = crate::chat::models::sanitize_options(&[json!({
            "provider": "antigravity",
            "effort": "high"
        })]);
        assert_eq!(sanitized, vec![json!({ "id": "effort", "value": "high" })]);
        assert_eq!(
            crate::chat::models::extract_effort_from_provider_options(&[json!({
                "provider": "antigravity",
                "effort": "high"
            })])
            .as_deref(),
            Some("high")
        );

        *crate::persist::last_model().lock().unwrap() = prev_model;
        *crate::persist::last_effort().lock().unwrap() = prev_effort;
        *crate::persist::last_provider().lock().unwrap() = prev_provider;
    }

    #[test]
    fn summary_of_exposes_working_directory_and_worktree_path() {
        let mut thread = blank_thread("th-wd-summary", None, "Mobile Task", "antigravity", None);
        thread["workingDirectory"] = json!(r"C:\Users\PC\Desktop\Proyectos\kite-mobile");
        thread["worktreePath"] = Value::Null;
        let summary = summary_of(&thread).expect("summary_of should succeed");
        assert!(summary["workspaceId"].is_null());
        assert_eq!(
            summary["workingDirectory"],
            json!(r"C:\Users\PC\Desktop\Proyectos\kite-mobile")
        );
        assert!(summary["worktreePath"].is_null());
    }
}
