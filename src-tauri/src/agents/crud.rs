use super::audit_eval::now_unix_ms;
use super::autonomy::{
    load_agent_autonomy_config, merge_autonomy_into_json, normalize_proactive_posture,
    sanitize_autonomy_config_patch, save_agent_autonomy_config,
    sync_autonomy_knowledge_packs_to_mind,
};
use super::availability::{now_ms, teammate_engine};
use super::paths::{
    find_matching_workspace_id_for_place,
    normalize_comparable_path, path_within_or_equal, plain_display_path,
    resolve_agent_authorized_roots, resolve_agent_place_roots_only,
};
use super::profile::update_agent_profile;
use super::types::*;
use crate::persist::{agents, persist, threads, AgentProfile};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) fn decorate_agent_profile_json(mut base: Value, agent_id: &str) -> Value {
    let is_primary = is_argos_primary_agent_id(agent_id);
    if let Some(obj) = base.as_object_mut() {
        obj.insert("isPrimary".to_string(), json!(is_primary));
        obj.insert("nonDeletable".to_string(), json!(is_primary));
        if is_primary {
            obj.insert("pinned".to_string(), json!(true));
        }
    }
    base
}

pub fn agent_profile_json(agent_id: &str) -> Value {
    let found = {
        let items = agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    if let Some(agent) = found {
        let mut base = serde_json::to_value(&agent).unwrap_or_else(|_| json!({
            "id": agent.id,
            "name": agent.name,
            "engine": agent.engine,
            "purpose": if agent.purpose.is_empty() { &agent.brief } else { &agent.purpose },
            "brief": if agent.brief.is_empty() { &agent.purpose } else { &agent.brief },
            "avatar": agent.avatar,
            "createdAtUnixMs": agent.created_at_unix_ms,
            "pinned": agent.pinned,
            "order": agent.order,
            "memoryBudget": agent.memory_budget.unwrap_or(2200),
            "reflectionMode": agent.reflection_mode.as_deref().unwrap_or("ask"),
            "allowAgentScheduling": agent.allow_agent_scheduling.unwrap_or(true),
            "allowAgentMessaging": agent.allow_agent_messaging.unwrap_or(true),
            "defaultMode": agent.default_mode,
            "defaultPlan": agent.default_plan,
            "defaultModel": agent.default_model,
            "defaultProviderOptions": agent.default_provider_options,
            "placeDisplayNames": agent.place_display_names,
            "disabledPluginIds": agent.disabled_plugin_ids,
        }));
        if let Some(obj) = base.as_object_mut() {
            obj.insert(
                "proactivePosture".to_string(),
                json!(agent.effective_proactive_posture()),
            );
        }
        return decorate_agent_profile_json(merge_autonomy_into_json(base, agent_id), agent_id);
    }
    let argos = default_argos_primary_agent();
    let mut base = serde_json::to_value(&argos).unwrap_or_else(|_| json!({ "id": agent_id }));
    if let Some(obj) = base.as_object_mut() {
        obj.insert("id".to_string(), json!(agent_id));
        obj.insert(
            "proactivePosture".to_string(),
            json!(argos.effective_proactive_posture()),
        );
    }
    decorate_agent_profile_json(merge_autonomy_into_json(base, agent_id), agent_id)
}

pub fn update_agent(agent_id: &str, name: &str, brief: &str, engine: Option<&str>) -> Value {
    let req = json!({
        "agentId": agent_id,
        "name": name,
        "brief": brief,
        "engine": engine
    });
    update_agent_profile(Some(req))
}

pub(crate) fn list_agent_profiles_sync() -> Vec<Value> {
    let cloned = agents().lock().unwrap().clone();
    cloned
        .into_iter()
        .map(|agent| {
            let mut base = serde_json::to_value(&agent).unwrap_or_else(|_| json!({ "id": agent.id }));
            if let Some(obj) = base.as_object_mut() {
                obj.insert(
                    "proactivePosture".to_string(),
                    json!(agent.effective_proactive_posture()),
                );
            }
            decorate_agent_profile_json(merge_autonomy_into_json(base, &agent.id), &agent.id)
        })
        .collect()
}

#[tauri::command]
pub async fn list_agent_profiles() -> Result<Vec<Value>, String> {
    tauri::async_runtime::spawn_blocking(list_agent_profiles_sync)
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub fn list_agent_arrangement(_request: Option<Value>) -> Vec<AgentProfile> {
    agents().lock().unwrap().clone()
}

#[tauri::command]
pub fn set_agent_pinned(request: Value) -> Vec<AgentProfile> {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    let pinned = req.get("pinned").and_then(|v| v.as_bool()).unwrap_or(false);

    let cloned = {
        let mut state = agents().lock().unwrap();
        if let Some(a) = state.iter_mut().find(|a| a.id == agent_id) {
            a.pinned = if is_argos_primary_agent_id(agent_id) {
                true
            } else {
                pinned
            };
        }
        state.clone()
    };
    persist();
    cloned
}

#[tauri::command]
pub fn move_agent(request: Value) -> Vec<AgentProfile> {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId").and_then(|v| v.as_str()).unwrap_or("");
    let to_index = req.get("toIndex").and_then(|v| v.as_u64()).unwrap_or(0) as usize;

    let cloned = {
        let mut state = agents().lock().unwrap();
        if let Some(pos) = state.iter().position(|a| a.id == agent_id) {
            let item = state.remove(pos);
            let insert_idx = to_index.min(state.len());
            state.insert(insert_idx, item);
            for (i, agent) in state.iter_mut().enumerate() {
                agent.order = i as i32;
            }
        }
        state.clone()
    };
    persist();
    cloned
}

#[tauri::command]
pub fn load_agent_profile(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let agent_id = req.get("agentId")
        .and_then(|v| v.as_str())
        .unwrap_or(ARGOS_PRIMARY_AGENT_ID);
    agent_profile_json(agent_id)
}

pub(super) fn request_body(request: &Option<Value>) -> Option<&Value> {
    request.as_ref().map(|value| value.get("request").unwrap_or(value))
}

pub(super) fn plain_text(value: &str, limit: usize) -> String {
    value
        .chars()
        .filter(|ch| {
            let code = *ch as u32;
            *ch == '\n' || *ch == '\r' || *ch == '\t' || (code >= 32 && !(127..=159).contains(&code))
        })
        .take(limit)
        .collect::<String>()
        .trim()
        .to_string()
}

pub(super) fn parse_optional_bool(val: &Value) -> Option<bool> {
    if let Some(b) = val.as_bool() {
        Some(b)
    } else if let Some(s) = val.as_str() {
        Some(s == "true" || s == "1")
    } else {
        None
    }
}

pub(super) fn parse_string_list(req: Option<&Value>, keys: &[&str]) -> Option<Vec<String>> {
    let r = req?;
    for key in keys {
        if let Some(arr) = r.get(*key).and_then(Value::as_array) {
            let mut out = Vec::new();
            for item in arr {
                if let Some(s) = item.as_str() {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() && !out.iter().any(|e| e == trimmed) {
                        out.push(trimmed.to_string());
                    }
                }
            }
            return Some(out);
        }
    }
    None
}

pub(super) fn filter_valid_linked_skill_refs(refs: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    for raw in refs {
        if let Ok(valid) = crate::agent_mind::skills::validate_linked_skill_ref(raw) {
            if !out.iter().any(|e| e == &valid) {
                out.push(valid);
            }
        }
    }
    out
}

pub(super) fn parse_create_options(req: Option<&Value>) -> CreateAgentOptions {
    let avatar = req
        .and_then(|r| r.get("avatar"))
        .and_then(|v| {
            if v.is_null() {
                None
            } else if let Some(s) = v.as_str() {
                let trimmed = s.trim();
                if trimmed.is_empty() { None } else { Some(trimmed.to_string()) }
            } else {
                Some(v.to_string())
            }
        });
    let memory_budget = req.and_then(|r| r.get("memoryBudget")).and_then(Value::as_i64);
    let reflection_mode = req
        .and_then(|r| r.get("reflectionMode"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let allow_agent_scheduling = req
        .and_then(|r| r.get("allowAgentScheduling"))
        .and_then(Value::as_bool);
    let allow_agent_messaging = req
        .and_then(|r| r.get("allowAgentMessaging"))
        .and_then(Value::as_bool);
    let default_model = req
        .and_then(|r| r.get("defaultModel"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let default_mode = req
        .and_then(|r| r.get("defaultMode"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let default_plan = req
        .and_then(|r| r.get("defaultPlan"))
        .and_then(parse_optional_bool);
    let mut default_provider_options = req
        .and_then(|r| r.get("defaultProviderOptions"))
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    if let Some(effort) = req
        .and_then(|r| r.get("effort"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let has_effort = default_provider_options
            .iter()
            .any(|o| o.get("id").and_then(|v| v.as_str()) == Some("effort"));
        if !has_effort {
            default_provider_options.push(json!({ "id": "effort", "value": effort }));
        }
    }
    let place_display_names = parse_string_list(req, &["placeDisplayNames", "place_display_names"])
        .unwrap_or_default();
    let disabled_plugin_ids = parse_string_list(
        req,
        &["disabledPluginIds", "disabledPluginIDs", "disabled_plugin_ids"],
    )
    .unwrap_or_default();
    let linked_skill_refs = filter_valid_linked_skill_refs(
        &parse_string_list(req, &["linkedSkillRefs", "linked_skill_refs"]).unwrap_or_default(),
    );
    let proactive_posture = req
        .and_then(|r| r.get("proactivePosture").or_else(|| r.get("proactive_posture")))
        .and_then(Value::as_str)
        .and_then(normalize_proactive_posture)
        .map(str::to_string);
    let template_id = req
        .and_then(|r| r.get("templateId").or_else(|| r.get("template_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let template_version = req
        .and_then(|r| r.get("templateVersion").or_else(|| r.get("template_version")))
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    let reconciled_contract_version = req
        .and_then(|r| {
            r.get("reconciledContractVersion")
                .or_else(|| r.get("reconciled_contract_version"))
        })
        .and_then(Value::as_u64)
        .and_then(|v| u32::try_from(v).ok());
    CreateAgentOptions {
        avatar,
        memory_budget,
        reflection_mode,
        allow_agent_scheduling,
        allow_agent_messaging,
        default_model,
        default_mode,
        default_plan,
        default_provider_options,
        place_display_names,
        disabled_plugin_ids,
        linked_skill_refs,
        proactive_posture,
        template_id,
        template_version,
        reconciled_contract_version,
        autonomy_patch: req.cloned(),
    }
}

pub(super) fn push_agent(name: &str, engine: &str, purpose: &str) -> Value {
    push_agent_with_options(name, engine, purpose, CreateAgentOptions::default())
}

pub(super) fn push_agent_with_options(
    name: &str,
    engine: &str,
    purpose: &str,
    options: CreateAgentOptions,
) -> Value {
    let agent_id = Uuid::new_v4().to_string();
    let now = now_ms();
    let safe_name = {
        let trimmed = plain_text(name, 80);
        if trimmed.is_empty() { "New Agent".to_string() } else { trimmed }
    };
    let safe_engine = teammate_engine(Some(engine));
    let safe_purpose = plain_text(purpose, 4000);
    let safe_brief = safe_purpose.clone();
    let default_plan = if safe_engine == "claude-code" {
        options.default_plan
    } else {
        options.default_plan.map(|_| false)
    };
    let resolved_default_mode = options
        .default_mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| Some(crate::subagent_settings::global_default_access_mode()));
    let profile = {
        let mut state = agents().lock().unwrap();
        let next_order = state.len() as i32;
        let p = AgentProfile {
            id: agent_id.clone(),
            name: safe_name.clone(),
            engine: safe_engine.clone(),
            purpose: safe_purpose.clone(),
            brief: safe_brief.clone(),
            avatar: options.avatar.clone(),
            created_at_unix_ms: now,
            pinned: false,
            order: next_order,
            memory_budget: options.memory_budget,
            reflection_mode: options.reflection_mode.clone(),
            allow_agent_scheduling: options.allow_agent_scheduling,
            allow_agent_messaging: options.allow_agent_messaging,
            default_mode: resolved_default_mode.clone(),
            default_plan,
            default_model: options.default_model.clone(),
            default_provider_options: options.default_provider_options.clone(),
            place_display_names: options.place_display_names.clone(),
            disabled_plugin_ids: options.disabled_plugin_ids.clone(),
            proactive_posture: options.proactive_posture.clone(),
            default_node_id: None,
        };
        state.push(p.clone());
        p
    };
    persist();

    if options.template_id.is_some()
        || options.template_version.is_some()
        || options.reconciled_contract_version.is_some()
    {
        let _ = crate::persist::set_agent_provenance(
            &agent_id,
            &crate::persist::AgentProvenance {
                template_id: options.template_id.clone(),
                template_version: options.template_version,
                reconciled_contract_version: options.reconciled_contract_version,
            },
        );
    }

    if !options.linked_skill_refs.is_empty() {
        let _ = crate::persist::set_agent_linked_skill_refs(&agent_id, &options.linked_skill_refs);
    }

    let mind_root = crate::agent_mind::agents_root();
    if let Some(ref patch) = options.autonomy_patch {
        let has_autonomy_fields = patch.get("toolPolicies").is_some()
            || patch.get("maxTurnsPerRun").is_some()
            || patch.get("maxDurationSecs").is_some()
            || patch.get("failoverEngines").is_some()
            || patch.get("knowledgePacks").is_some()
            || patch.get("sensitivePathRules").is_some()
            || patch.get("sensitive_path_rules").is_some()
            || patch.get("memoryWriteApproval").is_some()
            || patch.get("memory_write_approval").is_some()
            || patch.get("gitStewardThreadHandoff").is_some()
            || patch.get("git_steward_thread_handoff").is_some();
        if has_autonomy_fields {
            let mut cfg = AgentAutonomyConfig::default();
            sanitize_autonomy_config_patch(patch, &mut cfg);
            let _ = save_agent_autonomy_config(&agent_id, &cfg);
            if patch.get("knowledgePacks").is_some() {
                let initial_ws_root =
                    resolve_agent_place_roots_only(&options.place_display_names)
                        .into_iter()
                        .next();
                sync_autonomy_knowledge_packs_to_mind(
                    &mind_root,
                    &agent_id,
                    &cfg,
                    initial_ws_root.as_deref(),
                );
            }
        }
    }

    let _ = crate::agent_mind::sync_agent_instructions(&mind_root, &agent_id);
    let mut base = serde_json::to_value(&profile).unwrap_or_else(|_| json!({
        "id": agent_id,
        "name": safe_name,
        "engine": safe_engine,
        "purpose": safe_purpose,
        "brief": safe_brief,
        "avatar": options.avatar,
        "createdAtUnixMs": now,
        "pinned": false,
        "order": profile.order,
        "defaultMode": resolved_default_mode,
        "defaultModel": options.default_model,
        "defaultProviderOptions": options.default_provider_options,
        "placeDisplayNames": options.place_display_names,
        "disabledPluginIds": options.disabled_plugin_ids,
        "proactivePosture": options.proactive_posture.as_deref().unwrap_or("on_demand"),
    }));
    if let Some(obj) = base.as_object_mut() {
        obj.insert(
            "proactivePosture".to_string(),
            json!(profile.effective_proactive_posture()),
        );
    }
    crate::remote::schedule_context_mirror_sync_debounced();
    merge_autonomy_into_json(base, &agent_id)
}

#[tauri::command]
pub fn create_agent(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("New Agent");
    let engine = req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()).unwrap_or("antigravity");
    let purpose = req.and_then(|r| r.get("purpose")).or_else(|| req.and_then(|r| r.get("brief"))).and_then(|v| v.as_str()).unwrap_or("");
    let options = parse_create_options(req);
    push_agent_with_options(name, engine, purpose, options)
}

pub(crate) fn resolve_agent_default_workspace_id(
    req: Option<&Value>,
    agent: &AgentProfile,
) -> Option<String> {
    if let Some(explicit) = req
        .and_then(|r| r.get("workspaceId").or_else(|| r.get("workspace_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(explicit.to_string());
    }
    if agent.place_display_names.is_empty() {
        return None;
    }
    for raw in &agent.place_display_names {
        let place = raw.trim();
        if place.is_empty() {
            continue;
        }
        if let Some(ws_id) = find_matching_workspace_id_for_place(place) {
            return Some(ws_id);
        }
    }
    None
}

pub(crate) fn sync_agent_workspace_dependents(
    agent: &crate::persist::AgentProfile,
    mind_root: &Path,
) {
    let primary_ws_id = resolve_agent_default_workspace_id(None, agent);
    let place_roots = resolve_agent_place_roots_only(&agent.place_display_names);
    let authorized_ws_ids: Vec<String> = agent
        .place_display_names
        .iter()
        .filter_map(|p| find_matching_workspace_id_for_place(p))
        .collect();
    let primary_root: Option<PathBuf> = primary_ws_id
        .as_deref()
        .and_then(crate::persist::workspace_path)
        .map(PathBuf::from)
        .or_else(|| place_roots.first().cloned());

    let all_ws_roots: Vec<String> = crate::persist::workspaces()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter_map(|w| crate::persist::workspace_path(&w.id))
                .map(|p| normalize_comparable_path(&p))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let authorized_cmp_roots: Vec<String> = place_roots
        .iter()
        .map(|p| normalize_comparable_path(&p.to_string_lossy()))
        .filter(|s| !s.is_empty())
        .collect();
    let is_other_workspace_path = |raw: &str| -> bool {
        let cmp = normalize_comparable_path(raw);
        if cmp.is_empty() {
            return false;
        }
        let in_any_registered = all_ws_roots
            .iter()
            .any(|ws_root| path_within_or_equal(&cmp, ws_root));
        let in_authorized_place = authorized_cmp_roots
            .iter()
            .any(|auth_root| path_within_or_equal(&cmp, auth_root));
        in_any_registered && !in_authorized_place
    };

    if let Some(ref target_root) = primary_root {
        let target_display = plain_display_path(target_root);
        let target_cmp = normalize_comparable_path(&target_display);
        let should_align_pack = |pack_id: &str, current_root: &str| -> bool {
            if pack_id.starts_with("kp-") && pack_id.ends_with("-workspace") {
                normalize_comparable_path(current_root) != target_cmp
            } else {
                current_root.trim().is_empty() || is_other_workspace_path(current_root)
            }
        };

        let mut autonomy = load_agent_autonomy_config(&agent.id);
        let mut autonomy_changed = false;
        for pack in &mut autonomy.knowledge_packs {
            if should_align_pack(&pack.id, &pack.root_path) {
                pack.root_path = target_display.clone();
                autonomy_changed = true;
            }
        }
        if autonomy_changed {
            let _ = save_agent_autonomy_config(&agent.id, &autonomy);
        }

        let mut index = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, &agent.id);
        let mut aligned_pack_ids: Vec<String> = Vec::new();
        for pack in &mut index.packs {
            if should_align_pack(&pack.id, &pack.root) {
                pack.root = target_display.clone();
                aligned_pack_ids.push(pack.id.clone());
            }
        }
        if !aligned_pack_ids.is_empty() {
            index.entries.retain(|e| !aligned_pack_ids.contains(&e.pack_id));
            index.chunks.retain(|c| !aligned_pack_ids.contains(&c.pack_id));
            let _ = crate::agent_mind::knowledge::save_knowledge_index_at(
                mind_root,
                &agent.id,
                &index,
            );
        }
        if autonomy_changed || !aligned_pack_ids.is_empty() {
            sync_autonomy_knowledge_packs_to_mind(
                mind_root,
                &agent.id,
                &autonomy,
                Some(target_root.as_path()),
            );
            let allowed_roots =
                resolve_agent_authorized_roots(Some(&agent.id), Some(target_root.as_path()));
            let _ = crate::agent_mind::knowledge::reindex_knowledge_packs_at(
                mind_root,
                &agent.id,
                &allowed_roots,
            );
        }
    }

    if let Some(ref target_ws_id) = primary_ws_id {
        let now_ms = now_unix_ms();
        let mut routines_changed = false;
        if let Ok(mut list) = crate::persist::routines().lock() {
            for rec in list.iter_mut() {
                if rec.get("agentId").and_then(Value::as_str) != Some(agent.id.as_str()) {
                    continue;
                }
                let current_ws = rec
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let is_template_or_starter = rec
                    .get("author")
                    .and_then(Value::as_str)
                    .is_some_and(|a| a == "template")
                    || rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    || rec
                        .get("templateRoutineId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                let should_rebind = if is_template_or_starter {
                    current_ws != target_ws_id.as_str()
                } else {
                    current_ws.is_empty() || !authorized_ws_ids.iter().any(|id| id == current_ws)
                };
                if should_rebind {
                    if let Some(obj) = rec.as_object_mut() {
                        obj.insert("workspaceId".to_string(), json!(target_ws_id));
                        obj.insert("updatedAtUnixMs".to_string(), json!(now_ms));
                        routines_changed = true;
                    }
                }
            }
        }
        if routines_changed {
            persist();
        }
    }

    let idle_thread_ids: Vec<String> = threads()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter_map(|thread| {
                    if thread.get("profileId").and_then(Value::as_str) != Some(agent.id.as_str()) {
                        return None;
                    }
                    let status_running = thread
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| matches!(s, "running" | "streaming"));
                    if status_running {
                        return None;
                    }
                    let tid = thread
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())?;
                    Some(tid.to_string())
                })
                .collect()
        })
        .unwrap_or_default();
    let invalidate_ids: Vec<String> = idle_thread_ids
        .into_iter()
        .filter(|tid| !crate::chat::is_turn_running(tid))
        .collect();
    if !invalidate_ids.is_empty() {
        if let Ok(mut manager) = crate::chat::runtime::session_manager().lock() {
            for tid in invalidate_ids {
                manager.invalidate_session(&tid);
            }
        }
    }
}
