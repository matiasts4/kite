use super::autonomy::{
    load_agent_autonomy_config, load_agent_autonomy_config_from_conn, merge_autonomy_into_json,
    normalize_proactive_posture, sanitize_autonomy_config_patch, save_agent_autonomy_config,
    save_agent_autonomy_config_to_conn, sync_autonomy_knowledge_packs_to_mind,
};
use super::availability::{now_ms, teammate_engine};
use super::crud::{
    agent_profile_json, filter_valid_linked_skill_refs, parse_optional_bool,
    parse_string_list, plain_text, request_body, resolve_agent_default_workspace_id,
    sync_agent_workspace_dependents,
};
use super::paths::plain_display_path;
use super::types::*;
use crate::chat::live_turns;
use crate::persist::{agents, db_connection, persist, threads, AgentProfile};
use serde_json::{json, Value};
use std::path::Path;
use uuid::Uuid;

#[tauri::command]
pub async fn pick_agent_place_folder(
    app: tauri::AppHandle,
) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let picked = tokio::task::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose a project folder for agent Places")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("pick_agent_place_folder task failed: {e}"))?;

    let Some(file_path) = picked else {
        return Ok(None);
    };
    let path = file_path
        .into_path()
        .map_err(|e| format!("Invalid selected folder path: {e}"))?;
    Ok(Some(plain_display_path(&path)))
}

#[tauri::command]
pub fn update_agent_profile(request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(ARGOS_PRIMARY_AGENT_ID);
    let name = req.and_then(|r| r.get("name")).and_then(|v| v.as_str()).unwrap_or("");
    let brief = req.and_then(|r| r.get("brief")).or_else(|| req.and_then(|r| r.get("purpose"))).and_then(|v| v.as_str()).unwrap_or("");
    let new_engine = req.and_then(|r| r.get("engine")).and_then(|v| v.as_str());
    let has_avatar_key = req
        .and_then(|r| r.as_object())
        .is_some_and(|o| o.contains_key("avatar"));
    let avatar = req.and_then(|r| r.get("avatar")).and_then(|v| if v.is_null() { None } else if v.is_string() { v.as_str().map(|s| s.to_string()) } else { Some(v.to_string()) });
    let memory_budget = req.and_then(|r| r.get("memoryBudget")).and_then(|v| v.as_i64());
    let reflection_mode = req.and_then(|r| r.get("reflectionMode")).and_then(|v| v.as_str()).map(|s| s.to_string());
    let allow_agent_scheduling = req.and_then(|r| r.get("allowAgentScheduling")).and_then(|v| v.as_bool());
    let allow_agent_messaging = req.and_then(|r| r.get("allowAgentMessaging")).and_then(|v| v.as_bool());
    let has_default_mode_key = req
        .and_then(|r| r.as_object())
        .is_some_and(|o| o.contains_key("defaultMode"));
    let default_mode = req.and_then(|r| r.get("defaultMode")).and_then(|v| {
        if v.is_null() {
            None
        } else {
            v.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(|s| {
                    crate::subagent_settings::normalize_access_mode(s)
                        .map(str::to_string)
                        .unwrap_or_else(|| s.to_string())
                })
        }
    });
    let sync_routines = req
        .and_then(|r| {
            r.get("syncRoutines")
                .or_else(|| r.get("sync_routines"))
        })
        .and_then(parse_optional_bool)
        .unwrap_or(true);
    let default_plan = req.and_then(|r| r.get("defaultPlan")).and_then(|v| {
        if let Some(b) = v.as_bool() {
            Some(b)
        } else if let Some(s) = v.as_str() {
            Some(s == "true" || s == "1")
        } else {
            None
        }
    });
    let default_model = req.and_then(|r| r.get("defaultModel")).and_then(|v| if v.is_null() { None } else { v.as_str().map(|s| s.to_string()) });
    let default_provider_options: Option<Vec<Value>> = req
        .and_then(|r| r.get("defaultProviderOptions"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.clone());
    let place_display_names: Option<Vec<String>> = req
        .and_then(|r| r.get("placeDisplayNames"))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|s| s.as_str().map(String::from)).collect());
    let disabled_plugin_ids: Option<Vec<String>> = req
        .and_then(|r| r.get("disabledPluginIds").or_else(|| r.get("disabledPluginIDs")))
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|s| s.as_str().map(String::from)).collect());
    let proactive_posture_patch: Option<String> = match req
        .and_then(|r| r.get("proactivePosture").or_else(|| r.get("proactive_posture")))
    {
        None | Some(Value::Null) => None,
        Some(Value::String(raw)) => match normalize_proactive_posture(raw) {
            Some(norm) => Some(norm.to_string()),
            None => {
                return json!({
                    "error": format!("Invalid proactivePosture '{raw}'. Expected 'on_demand', 'proactive', or 'autonomous'."),
                    "code": "invalid_proactive_posture",
                    "valid": false
                });
            }
        },
        Some(_) => {
            return json!({
                "error": "Invalid proactivePosture value. Expected 'on_demand', 'proactive', or 'autonomous'.",
                "code": "invalid_proactive_posture",
                "valid": false
            });
        }
    };
    let sync_starter_routines = req
        .and_then(|r| {
            r.get("syncStarterRoutines")
                .or_else(|| r.get("sync_starter_routines"))
        })
        .and_then(parse_optional_bool);

    let mut items = agents().lock().unwrap();
    if let Some(agent) = items.iter_mut().find(|a| a.id == agent_id) {
        if !name.trim().is_empty() {
            agent.name = name.trim().to_string();
        }
        if !brief.trim().is_empty() {
            agent.purpose = brief.trim().to_string();
            agent.brief = brief.trim().to_string();
        }
        if let Some(eng) = new_engine {
            let eng_clean = teammate_engine(Some(eng));
            if agent.engine != eng_clean {
                agent.engine = eng_clean.clone();
                if eng_clean != "claude-code" {
                    agent.default_plan = Some(false);
                }
                agent.default_model = None;
                agent.default_provider_options = vec![];
            }
        }
        if has_avatar_key {
            agent.avatar = avatar;
        }
        if let Some(mb) = memory_budget {
            agent.memory_budget = Some(mb);
        }
        if reflection_mode.is_some() {
            agent.reflection_mode = reflection_mode;
        }
        if let Some(sched) = allow_agent_scheduling {
            agent.allow_agent_scheduling = Some(sched);
        }
        if let Some(msg) = allow_agent_messaging {
            agent.allow_agent_messaging = Some(msg);
        }
        let default_mode_changed = has_default_mode_key;
        if has_default_mode_key {
            agent.default_mode = default_mode;
        }
        if default_plan.is_some() {
            if agent.engine == "claude-code" {
                agent.default_plan = default_plan;
            } else {
                agent.default_plan = Some(false);
            }
        }
        if default_model.is_some() {
            agent.default_model = default_model;
        }
        if let Some(opts) = default_provider_options {
            agent.default_provider_options = opts;
        }
        if let Some(ref places) = place_display_names {
            agent.place_display_names = places.clone();
        }
        if let Some(plugins) = disabled_plugin_ids {
            agent.disabled_plugin_ids = plugins;
        }
        let prev_posture = agent.effective_proactive_posture().to_string();
        if let Some(next_posture_val) = proactive_posture_patch {
            agent.proactive_posture = Some(next_posture_val);
        }
        let next_posture = agent.effective_proactive_posture().to_string();
        let posture_changed = prev_posture != next_posture;

        let cloned = agent.clone();
        drop(items);
        if default_mode_changed {
            let effective_mode = cloned
                .default_mode
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(crate::subagent_settings::global_default_access_mode);
            if let Ok(mut list) = threads().lock() {
                for thread in list.iter_mut() {
                    if thread.get("profileId").and_then(Value::as_str) != Some(agent_id) {
                        continue;
                    }
                    let tid = thread
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .trim();
                    let is_running = !tid.is_empty() && crate::chat::is_turn_running(tid);
                    let status_running = thread
                        .get("status")
                        .and_then(Value::as_str)
                        .is_some_and(|s| matches!(s, "running" | "streaming"));
                    if !is_running && !status_running {
                        if let Some(obj) = thread.as_object_mut() {
                            obj.insert("mode".to_string(), Value::String(effective_mode.clone()));
                        }
                    }
                }
            }
            if sync_routines {
                let routine_mode = crate::routines::routine_permission_for_agent_mode(&effective_mode);
                let _ = crate::routines::sync_agent_routines_permission_mode(agent_id, routine_mode);
            }
        }
        let mind_root = crate::agent_mind::agents_root();
        if let Some(req_val) = req {
            if let Some(raw_refs) = parse_string_list(Some(req_val), &["linkedSkillRefs", "linked_skill_refs"]) {
                let clean_refs = filter_valid_linked_skill_refs(&raw_refs);
                let _ = crate::persist::set_agent_linked_skill_refs(agent_id, &clean_refs);
            }
            let mut cfg = load_agent_autonomy_config(agent_id);
            sanitize_autonomy_config_patch(req_val, &mut cfg);
            let _ = save_agent_autonomy_config(agent_id, &cfg);
            if req_val.get("knowledgePacks").is_some() {
                sync_autonomy_knowledge_packs_to_mind(&mind_root, agent_id, &cfg, None);
            }
            if let Some(obj) = req_val.as_object() {
                let has_prov_key = obj.contains_key("templateId")
                    || obj.contains_key("template_id")
                    || obj.contains_key("templateVersion")
                    || obj.contains_key("template_version")
                    || obj.contains_key("reconciledContractVersion")
                    || obj.contains_key("reconciled_contract_version");
                if has_prov_key {
                    let mut prov = crate::persist::get_agent_provenance(agent_id);
                    if let Some(val) = obj.get("templateId").or_else(|| obj.get("template_id")) {
                        prov.template_id = val
                            .as_str()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                    }
                    if let Some(val) = obj.get("templateVersion").or_else(|| obj.get("template_version")) {
                        prov.template_version = if val.is_null() {
                            None
                        } else {
                            val.as_u64().and_then(|v| u32::try_from(v).ok())
                        };
                    }
                    if let Some(val) = obj
                        .get("reconciledContractVersion")
                        .or_else(|| obj.get("reconciled_contract_version"))
                    {
                        prov.reconciled_contract_version = if val.is_null() {
                            None
                        } else {
                            val.as_u64().and_then(|v| u32::try_from(v).ok())
                        };
                    }
                    let _ = crate::persist::set_agent_provenance(agent_id, &prov);
                }
            }
        }
        persist();
        let should_sync_starter = sync_starter_routines == Some(true)
            || (posture_changed
                && next_posture == "on_demand"
                && sync_starter_routines != Some(false));
        if should_sync_starter {
            let default_ws_id = resolve_agent_default_workspace_id(req, &cloned);
            crate::routines::ensure_starter_routine_for_posture(
                &cloned.id,
                &cloned.name,
                &next_posture,
                default_ws_id.as_deref(),
            );
        }
        if place_display_names.is_some() {
            sync_agent_workspace_dependents(&cloned, &mind_root);
        }
        let _ = crate::agent_mind::sync_agent_instructions(&mind_root, agent_id);
        let mut base = serde_json::to_value(&cloned).unwrap_or_else(|_| agent_profile_json(agent_id));
        if let Some(obj) = base.as_object_mut() {
            obj.insert(
                "proactivePosture".to_string(),
                json!(cloned.effective_proactive_posture()),
            );
        }
        crate::remote::schedule_context_mirror_sync_debounced();
        return merge_autonomy_into_json(base, agent_id);
    }
    drop(items);
    agent_profile_json(agent_id)
}

/// Applies the global default access mode across all persisted agents, routines, and idle
/// agent/routine threads, returning `(agents_updated, routines_updated, threads_updated)`.
pub fn apply_global_access_mode_to_existing(access_mode: &str) -> (usize, usize, usize) {
    let target_mode = crate::subagent_settings::normalize_access_mode(access_mode)
        .unwrap_or(crate::subagent_settings::DEFAULT_GLOBAL_ACCESS_MODE);

    let mut agents_updated = 0usize;
    if let Ok(mut list) = agents().lock() {
        for agent in list.iter_mut() {
            let current = agent
                .default_mode
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            if current != Some(target_mode) {
                agent.default_mode = Some(target_mode.to_string());
                agents_updated += 1;
            }
        }
    }

    let mut threads_updated = 0usize;
    if let Ok(mut list) = threads().lock() {
        for thread in list.iter_mut() {
            let is_agent_or_routine = thread
                .get("profileId")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty())
                || thread
                    .get("routineId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .is_some_and(|s| !s.is_empty());
            if !is_agent_or_routine {
                continue;
            }
            let tid = thread
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let is_running = !tid.is_empty() && crate::chat::is_turn_running(&tid);
            let status_running = thread
                .get("status")
                .and_then(Value::as_str)
                .is_some_and(|s| matches!(s, "running" | "streaming"));
            if is_running || status_running {
                continue;
            }
            let current = thread.get("mode").and_then(Value::as_str).unwrap_or("");
            if current != target_mode {
                if let Some(obj) = thread.as_object_mut() {
                    obj.insert("mode".to_string(), Value::String(target_mode.to_string()));
                    if target_mode != "fullAccess" {
                        obj.insert("riskyCommandsApproved".to_string(), Value::Null);
                        if !tid.is_empty() {
                            crate::chat::runtime::pipeline::clear_thread_risky_commands_approval_ram(&tid);
                        }
                    }
                    threads_updated += 1;
                }
            }
        }
    }

    let routine_mode = crate::routines::routine_permission_for_agent_mode(target_mode);
    let routines_updated = crate::routines::sync_all_routines_permission_mode(routine_mode);

    if agents_updated > 0 || threads_updated > 0 {
        persist();
    }
    (agents_updated, routines_updated, threads_updated)
}

pub fn ensure_argos_primary_agent() -> Result<AgentProfile, String> {
    let mind_root = crate::agent_mind::agents_root();
    ensure_argos_primary_agent_at(&mind_root)
}

pub fn ensure_argos_primary_agent_at(mind_root: &Path) -> Result<AgentProfile, String> {
    let mut should_persist = false;
    let argos_profile = {
        let mut state = agents()
            .lock()
            .map_err(|e| format!("Failed to lock agents store: {e}"))?;
        if let Some(existing) = state.iter_mut().find(|a| is_argos_primary_agent_id(&a.id)) {
            if !existing.pinned {
                existing.pinned = true;
                should_persist = true;
            }
            if existing.allow_agent_scheduling.is_none() {
                existing.allow_agent_scheduling = Some(true);
                should_persist = true;
            }
            if existing.allow_agent_messaging.is_none() {
                existing.allow_agent_messaging = Some(true);
                should_persist = true;
            }
            existing.clone()
        } else {
            let mut seeded = default_argos_primary_agent();
            seeded.pinned = true;
            seeded.order = 0;
            for (idx, existing) in state.iter_mut().enumerate() {
                if existing.order <= 0 {
                    existing.order = (idx as i32) + 1;
                }
            }
            state.insert(0, seeded.clone());
            should_persist = true;
            seeded
        }
    };
    if should_persist {
        persist();
    }

    let argos_tpl = crate::agent_templates::find_agent_template("argos");
    if crate::persist::get_agent_provenance(ARGOS_PRIMARY_AGENT_ID)
        .template_id
        .is_none()
    {
        let _ = crate::persist::set_agent_provenance(
            ARGOS_PRIMARY_AGENT_ID,
            &crate::persist::AgentProvenance {
                template_id: Some("argos".to_string()),
                template_version: Some(argos_tpl.map(|t| t.version).unwrap_or(2)),
                reconciled_contract_version: None,
            },
        );
    }

    let mut cfg = load_agent_autonomy_config(ARGOS_PRIMARY_AGENT_ID);
    let mut cfg_changed = false;
    if let Some(tpl) = argos_tpl {
        for (fam, verdict) in tpl.tool_policies {
            if !cfg.tool_policies.contains_key(*fam) {
                cfg.tool_policies
                    .insert((*fam).to_string(), (*verdict).to_string());
                cfg_changed = true;
            }
        }
        if cfg.max_turns_per_run.is_none() {
            cfg.max_turns_per_run = Some(tpl.max_turns_per_run);
            cfg_changed = true;
        }
        if cfg.max_duration_secs.is_none() {
            cfg.max_duration_secs = Some(tpl.max_duration_secs);
            cfg_changed = true;
        }
        if cfg.memory_write_approval.is_none() {
            cfg.memory_write_approval = Some(tpl.memory_write_approval);
            cfg_changed = true;
        }
    } else {
        for fam in CANONICAL_TOOL_FAMILIES {
            if !cfg.tool_policies.contains_key(*fam) {
                cfg.tool_policies
                    .insert((*fam).to_string(), "allow".to_string());
                cfg_changed = true;
            }
        }
    }
    if cfg_changed {
        save_agent_autonomy_config(ARGOS_PRIMARY_AGENT_ID, &cfg)?;
    }

    let argos_dir = mind_root.join(ARGOS_PRIMARY_AGENT_ID);
    std::fs::create_dir_all(&argos_dir)
        .map_err(|e| format!("Failed to create Argos mind directory: {e}"))?;

    let soul_path = argos_dir.join("SOUL.md");
    if !soul_path.exists() {
        let soul_body = argos_tpl
            .map(|t| t.soul_template)
            .unwrap_or("## Identity & Demeanor\nCalm, decisive primary coordinator who speaks with one unified voice across chat, orb, and companion bar.\n");
        let _ = crate::agent_templates::write_soul_template_at(
            mind_root,
            ARGOS_PRIMARY_AGENT_ID,
            soul_body,
        )?;
    }

    let memory_md_path = argos_dir.join("MEMORY.md");
    let memory_txt_path = argos_dir.join("memory.txt");
    if !memory_md_path.exists() && !memory_txt_path.exists() {
        std::fs::write(
            &memory_md_path,
            "# Argos Memory\n\nPrimary system coordinator memory shared across chat and voice.\n",
        )
        .map_err(|e| format!("Failed to initialize Argos MEMORY.md: {e}"))?;
        let _ = crate::agent_mind::sync_memory_files_at(mind_root, ARGOS_PRIMARY_AGENT_ID);
    }

    let user_md_path = argos_dir.join("USER.md");
    if !user_md_path.exists() {
        std::fs::write(
            &user_md_path,
            "# Builder Profile\n\nShared builder preferences for Argos across chat and voice.\n",
        )
        .map_err(|e| format!("Failed to initialize Argos USER.md: {e}"))?;
    }

    if !argos_dir.join("AGENTS.md").exists() {
        let _ = crate::agent_mind::sync_agent_instructions(mind_root, ARGOS_PRIMARY_AGENT_ID);
    }

    Ok(argos_profile)
}

#[tauri::command]
pub fn delete_agent_profile(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(|v| v.as_str()).unwrap_or(ARGOS_PRIMARY_AGENT_ID);
    if is_argos_primary_agent_id(agent_id) {
        return json!({
            "schemaVersion": 1,
            "agentId": agent_id,
            "deleted": false,
            "cleanupPending": false,
            "error": "Argos is the primary system agent and cannot be deleted."
        });
    }
    {
        let mut state = agents().lock().unwrap();
        state.retain(|a| a.id != agent_id);
    }
    persist();
    crate::remote::schedule_context_mirror_sync_debounced();
    json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "deleted": true,
        "cleanupPending": false
    })
}
