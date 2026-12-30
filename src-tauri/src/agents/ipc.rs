use super::audit_eval::now_unix_ms;
use super::autonomy::{
    load_agent_autonomy_config, sanitize_autonomy_config_patch, save_agent_autonomy_config,
    sync_autonomy_knowledge_packs_to_mind,
};
use super::availability::{availability_snapshot, now_ms, studio_dir, teammate_engine};
use super::crud::{
    create_agent, load_agent_profile, parse_string_list,
    plain_text, request_body, resolve_agent_default_workspace_id,
};
use super::drafts::{installs_path, read_json_array, write_json_array};
use super::paths::resolve_agent_authorized_roots;
use super::types::*;
use crate::persist::{agents, threads};
use crate::terminal::engine_installed;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub(super) fn is_token_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.')
}

pub(super) fn is_path_stop_char(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | '`' | ',' | ')' | ']' | '>' | ';')
}

/// Strips API keys/secrets and local absolute paths from exported `.kite-agent.json` bundle strings.
pub fn strip_bundle_secrets_and_paths(raw: &str) -> String {
    let mut pass1 = String::with_capacity(raw.len());
    let bytes = raw.as_bytes();
    let mut i = 0usize;
    let secret_prefixes = ["sk-", "ghp_", "gho_", "AIza", "xoxb-", "xoxp-"];
    let kv_prefixes = [
        "bearer ",
        "api_key=",
        "api_key:",
        "apikey=",
        "apikey:",
        "access_token=",
        "access_token:",
        "secret=",
        "secret:",
        "password=",
        "password:",
    ];

    while i < bytes.len() {
        let rest = &raw[i..];
        let mut matched_secret = false;
        for pref in secret_prefixes {
            if rest.starts_with(pref) {
                let mut end = i + pref.len();
                while end < bytes.len() && is_token_char(bytes[end]) {
                    end += 1;
                }
                pass1.push_str("[REDACTED]");
                i = end;
                matched_secret = true;
                break;
            }
        }
        if matched_secret {
            continue;
        }
        let rest_lower = rest.to_ascii_lowercase();
        let mut matched_kv = false;
        for kv in kv_prefixes {
            if rest_lower.starts_with(kv) {
                pass1.push_str(&raw[i..i + kv.len()]);
                let mut j = i + kv.len();
                while j < bytes.len() && bytes[j] == b' ' {
                    pass1.push(' ');
                    j += 1;
                }
                while j < bytes.len() && !bytes[j].is_ascii_whitespace() && bytes[j] != b'"' && bytes[j] != b'\'' {
                    j += 1;
                }
                pass1.push_str("[REDACTED]");
                i = j;
                matched_kv = true;
                break;
            }
        }
        if matched_kv {
            continue;
        }
        let ch = rest.chars().next().unwrap();
        pass1.push(ch);
        i += ch.len_utf8();
    }

    // Strip absolute local filesystem paths (`C:\...`, `/Users/...`, `/home/...`)
    let mut pass2 = String::with_capacity(pass1.len());
    let chars: Vec<(usize, char)> = pass1.char_indices().collect();
    let mut ci = 0usize;
    while ci < chars.len() {
        let (byte_pos, c) = chars[ci];
        let rem = &pass1[byte_pos..];
        let is_win_abs = ci + 2 < chars.len()
            && c.is_ascii_alphabetic()
            && chars[ci + 1].1 == ':'
            && (chars[ci + 2].1 == '\\' || chars[ci + 2].1 == '/');
        let is_unix_abs = rem.starts_with("/Users/") || rem.starts_with("/home/");
        if is_win_abs || is_unix_abs {
            pass2.push_str("<workspace>");
            while ci < chars.len() && !is_path_stop_char(chars[ci].1) {
                ci += 1;
            }
            continue;
        }
        pass2.push(c);
        ci += 1;
    }
    pass2
}

pub fn export_agent_bundle_at(mind_root: &Path, agent_id: &str) -> Result<Value, String> {
    let profile = agents()
        .lock()
        .ok()
        .and_then(|items| items.iter().find(|a| a.id == agent_id).cloned())
        .ok_or_else(|| format!("Agent '{agent_id}' not found."))?;
    let autonomy = load_agent_autonomy_config(agent_id);
    let safe_places: Vec<String> = profile
        .place_display_names
        .iter()
        .filter(|p| {
            let trimmed = p.trim();
            !trimmed.contains(":\\")
                && !trimmed.contains(":/")
                && !trimmed.starts_with("/Users/")
                && !trimmed.starts_with("/home/")
        })
        .cloned()
        .collect();
    let (skills_meta, _) = crate::agent_mind::skills::read_skills(&mind_root.join(agent_id).join("skills"));
    let exported_skills: Vec<Value> = skills_meta
        .into_iter()
        .filter_map(|s| {
            let sid = s.get("id")?.as_str()?.to_string();
            let nested_path = mind_root
                .join(agent_id)
                .join("skills")
                .join(&sid)
                .join("SKILL.md");
            let flat_path = mind_root
                .join(agent_id)
                .join("skills")
                .join(format!("{sid}.md"));
            let src = std::fs::read_to_string(&nested_path)
                .or_else(|_| std::fs::read_to_string(&flat_path))
                .unwrap_or_default();
            Some(json!({
                "id": sid,
                "name": s.get("name").and_then(Value::as_str).unwrap_or(&sid),
                "source": strip_bundle_secrets_and_paths(&src),
            }))
        })
        .collect();
    let kp_idx = crate::agent_mind::knowledge::load_knowledge_index_at(mind_root, agent_id);
    let exported_packs: Vec<Value> = kp_idx
        .packs
        .into_iter()
        .map(|p| {
            json!({
                "name": p.name,
                "globs": p.globs,
                "enabled": p.enabled,
            })
        })
        .collect();
    let exported_soul = std::fs::read_to_string(
        crate::agent_mind::home::soul_path(mind_root, agent_id),
    )
    .ok()
    .map(|raw| strip_bundle_secrets_and_paths(&raw))
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty());

    let routine_templates: Vec<Value> = crate::persist::routines()
        .lock()
        .ok()
        .map(|list| {
            list.iter()
                .filter(|r| r.get("agentId").and_then(Value::as_str) == Some(agent_id))
                .map(|r| {
                    let precheck = r
                        .get("precheckCommand")
                        .and_then(Value::as_str)
                        .map(strip_bundle_secrets_and_paths)
                        .filter(|s| !s.trim().is_empty());
                    json!({
                        "name": strip_bundle_secrets_and_paths(r.get("name").and_then(Value::as_str).unwrap_or("")),
                        "prompt": strip_bundle_secrets_and_paths(r.get("prompt").and_then(Value::as_str).unwrap_or("")),
                        "cadence": r.get("cadence").cloned().unwrap_or_else(|| json!({ "kind": "interval", "seconds": 3600 })),
                        "triggerType": r.get("triggerType").and_then(Value::as_str).unwrap_or("schedule"),
                        "routineMode": r.get("routineMode").and_then(Value::as_str).unwrap_or("standard"),
                        "missedRunPolicy": r.get("missedRunPolicy").and_then(Value::as_str).unwrap_or("skip"),
                        "precheckCommand": precheck,
                        "precheckExpect": r.get("precheckExpect").and_then(Value::as_str).unwrap_or("zero"),
                        "permissionMode": r.get("permissionMode").and_then(Value::as_str).unwrap_or("fullAccess"),
                        "enabled": r.get("enabled").and_then(Value::as_bool).unwrap_or(false),
                        "outputActions": r.get("outputActions").cloned().unwrap_or_else(|| json!([])),
                    })
                })
                .collect()
        })
        .unwrap_or_default();

    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let provenance = crate::persist::get_agent_provenance(agent_id);
    let mut exported_agent = json!({
        "name": profile.name,
        "engine": profile.engine,
        "purpose": strip_bundle_secrets_and_paths(&profile.purpose),
        "brief": strip_bundle_secrets_and_paths(&profile.brief),
        "memoryBudget": profile.memory_budget,
        "reflectionMode": profile.reflection_mode,
        "allowAgentScheduling": profile.allow_agent_scheduling,
        "allowAgentMessaging": profile.allow_agent_messaging,
        "defaultMode": profile.default_mode,
        "defaultPlan": profile.default_plan,
        "defaultModel": profile.default_model,
        "defaultProviderOptions": profile.default_provider_options,
        "placeDisplayNames": safe_places,
        "disabledPluginIds": profile.disabled_plugin_ids,
        "proactivePosture": profile.effective_proactive_posture(),
        "linkedSkillRefs": linked_skill_refs,
        "toolPolicies": autonomy.tool_policies,
        "maxTurnsPerRun": autonomy.max_turns_per_run,
        "maxDurationSecs": autonomy.max_duration_secs,
        "failoverEngines": autonomy.failover_engines,
        "sensitivePathRules": autonomy.sensitive_path_rules,
        "memoryWriteApproval": autonomy.memory_write_approval,
    });
    if let Some(obj) = exported_agent.as_object_mut() {
        if let Some(tid) = provenance.template_id {
            obj.insert("templateId".to_string(), json!(tid));
        }
        if let Some(tv) = provenance.template_version {
            obj.insert("templateVersion".to_string(), json!(tv));
        }
    }
    let mut payload = json!({
        "schema": "kite-agent/v1",
        "bundleVersion": 1,
        "exportedAtUnixMs": now_unix_ms(),
        "agent": exported_agent,
        "skills": exported_skills,
        "knowledgePacks": exported_packs,
        "routineTemplates": routine_templates,
    });
    if let Some(soul_text) = exported_soul {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("soul".to_string(), json!(soul_text));
        }
    }
    Ok(payload)
}

fn bundle_next_run_after_cadence(cadence: &Value, from_ms: i64) -> i64 {
    match cadence.get("kind").and_then(Value::as_str) {
        Some("interval") => {
            let seconds = cadence.get("seconds").and_then(Value::as_f64).unwrap_or(3600.0).max(60.0);
            from_ms.saturating_add((seconds * 1000.0).round() as i64)
        }
        Some("cron") => {
            let expr = cadence
                .get("expr")
                .and_then(Value::as_str)
                .unwrap_or("0 * * * *");
            crate::routines::next_cron_after(expr, from_ms)
        }
        Some("event" | "on_session_open") => from_ms.saturating_add(86_400_000 * 365),
        _ => from_ms.saturating_add(3_600_000),
    }
}

fn seed_bundle_routines(agent_id: &str, workspace_id: Option<&str>, templates: &[Value]) -> usize {
    if templates.is_empty() {
        return 0;
    }
    let now = now_unix_ms();
    let ws_val = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| json!(s))
        .unwrap_or(Value::Null);

    let mut to_insert: Vec<(String, Value)> = Vec::new();
    for item in templates {
        let Some(obj) = item.as_object() else {
            continue;
        };
        let name = strip_bundle_secrets_and_paths(
            obj.get("name").and_then(Value::as_str).unwrap_or(""),
        );
        let name = name.trim().to_string();
        let prompt = strip_bundle_secrets_and_paths(
            obj.get("prompt").and_then(Value::as_str).unwrap_or(""),
        );
        let prompt = prompt.trim().to_string();
        if name.is_empty() || prompt.is_empty() {
            continue;
        }
        let cadence = obj
            .get("cadence")
            .filter(|v| v.is_object())
            .cloned()
            .unwrap_or_else(|| json!({ "kind": "interval", "seconds": 3600 }));
        let cadence_kind = cadence.get("kind").and_then(Value::as_str).unwrap_or("interval");
        let trigger_type = obj
            .get("triggerType")
            .or_else(|| obj.get("trigger_type"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(match cadence_kind {
                "cron" => "cron",
                "event" => "event",
                "on_session_open" => "on_session_open",
                _ => "schedule",
            });
        let routine_mode = match obj
            .get("routineMode")
            .or_else(|| obj.get("routine_mode"))
            .and_then(Value::as_str)
            .unwrap_or("standard")
        {
            "look_around" => "look_around",
            "watch_pr" => "watch_pr",
            "safe_background" => "safe_background",
            _ => "standard",
        };
        let missed_run_policy = match obj
            .get("missedRunPolicy")
            .or_else(|| obj.get("missed_run_policy"))
            .and_then(Value::as_str)
            .unwrap_or("skip")
        {
            "catch_up_once" => "catch_up_once",
            _ => "skip",
        };
        let precheck_command = obj
            .get("precheckCommand")
            .or_else(|| obj.get("precheck_command"))
            .and_then(Value::as_str)
            .map(strip_bundle_secrets_and_paths)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let precheck_expect = match obj
            .get("precheckExpect")
            .or_else(|| obj.get("precheck_expect"))
            .and_then(Value::as_str)
            .unwrap_or("zero")
        {
            "nonzero" => "nonzero",
            _ => "zero",
        };
        let permission_mode = match obj
            .get("permissionMode")
            .or_else(|| obj.get("permission_mode"))
            .and_then(Value::as_str)
            .unwrap_or("fullAccess")
        {
            "readOnly" => "readOnly",
            "auto" => "auto",
            _ => "fullAccess",
        };
        let enabled = obj.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        let output_actions: Vec<String> = obj
            .get("outputActions")
            .or_else(|| obj.get("output_actions"))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
                    .collect()
            })
            .unwrap_or_default();
        let next_run_at = if enabled {
            json!(bundle_next_run_after_cadence(&cadence, now))
        } else {
            Value::Null
        };

        let record = json!({
            "id": Uuid::new_v4().to_string(),
            "agentId": agent_id,
            "name": name,
            "prompt": prompt,
            "cadence": cadence,
            "triggerType": trigger_type,
            "maxRetries": 0,
            "outputActions": output_actions,
            "notifyTeammateId": Value::Null,
            "precheckCommand": precheck_command,
            "precheckExpect": precheck_expect,
            "oneShot": false,
            "deadlineUnixMs": Value::Null,
            "routineMode": routine_mode,
            "missedRunPolicy": missed_run_policy,
            "backgroundPreset": Value::Null,
            "isolationMode": Value::Null,
            "commitPolicy": Value::Null,
            "lastRunStatus": Value::Null,
            "pendingApprovalItemId": Value::Null,
            "enabled": enabled,
            "author": "bundle_import",
            "workspaceId": ws_val,
            "permissionMode": permission_mode,
            "createdAtUnixMs": now,
            "nextRunAtUnixMs": next_run_at,
            "lastRunAtUnixMs": Value::Null,
            "lastRunThreadId": Value::Null,
            "lastError": Value::Null,
        });
        to_insert.push((name.to_lowercase(), record));
    }

    if to_insert.is_empty() {
        return 0;
    }

    let mut inserted = 0usize;
    if let Ok(mut list) = crate::persist::routines().lock() {
        for (lower_name, record) in to_insert {
            let duplicate = list.iter().any(|existing| {
                existing.get("agentId").and_then(Value::as_str) == Some(agent_id)
                    && existing
                        .get("name")
                        .and_then(Value::as_str)
                        .is_some_and(|n| n.to_lowercase() == lower_name)
            });
            if !duplicate {
                list.push(record);
                inserted += 1;
            }
        }
    }
    if inserted > 0 {
        crate::persist::persist();
    }
    inserted
}

#[tauri::command]
pub fn export_agent_bundle(request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request).ok_or_else(|| "Export request is required.".to_string())?;
    let agent_id = req
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "agentId is required.".to_string())?;
    export_agent_bundle_at(&crate::agent_mind::agents_root(), agent_id)
}

#[tauri::command]
pub fn import_agent_bundle(request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request).ok_or_else(|| "Import request is required.".to_string())?;
    let bundle = req.get("bundle").unwrap_or(req);
    let schema = bundle.get("schema").and_then(Value::as_str).unwrap_or("");
    if schema != "kite-agent/v1" && bundle.get("bundleVersion").and_then(Value::as_u64) != Some(1) {
        return Err("Invalid .kite-agent.json bundle schema. Expected 'kite-agent/v1'.".to_string());
    }
    let agent_obj = bundle
        .get("agent")
        .and_then(Value::as_object)
        .ok_or_else(|| "Bundle missing 'agent' object.".to_string())?;
    let raw_name = agent_obj
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Imported Specialist");
    let engine = agent_obj
        .get("engine")
        .and_then(Value::as_str)
        .unwrap_or("claude-code");
    let brief = strip_bundle_secrets_and_paths(
        agent_obj
            .get("brief")
            .or_else(|| agent_obj.get("purpose"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let linked_refs = parse_string_list(
        Some(&Value::Object(agent_obj.clone())),
        &["linkedSkillRefs", "linked_skill_refs"],
    )
    .or_else(|| parse_string_list(Some(bundle), &["linkedSkillRefs", "linked_skill_refs"]))
    .unwrap_or_default();
    let created = create_agent(Some(json!({
        "name": raw_name,
        "engine": engine,
        "brief": brief,
        "defaultMode": agent_obj.get("defaultMode").cloned().unwrap_or(Value::Null),
        "defaultModel": agent_obj.get("defaultModel").cloned().unwrap_or(Value::Null),
        "defaultPlan": agent_obj.get("defaultPlan").cloned().unwrap_or(Value::Null),
        "defaultProviderOptions": agent_obj.get("defaultProviderOptions").cloned().unwrap_or(json!([])),
        "memoryBudget": agent_obj.get("memoryBudget").cloned().unwrap_or(Value::Null),
        "reflectionMode": agent_obj.get("reflectionMode").cloned().unwrap_or(Value::Null),
        "allowAgentScheduling": agent_obj.get("allowAgentScheduling").cloned().unwrap_or(Value::Null),
        "allowAgentMessaging": agent_obj.get("allowAgentMessaging").cloned().unwrap_or(Value::Null),
        "placeDisplayNames": agent_obj.get("placeDisplayNames").cloned().unwrap_or(json!([])),
        "disabledPluginIds": agent_obj.get("disabledPluginIds").cloned().unwrap_or(json!([])),
        "proactivePosture": agent_obj
            .get("proactivePosture")
            .or_else(|| agent_obj.get("proactive_posture"))
            .cloned()
            .unwrap_or(Value::Null),
        "linkedSkillRefs": linked_refs,
        "templateId": agent_obj
            .get("templateId")
            .or_else(|| agent_obj.get("template_id"))
            .cloned()
            .unwrap_or(Value::Null),
        "templateVersion": agent_obj
            .get("templateVersion")
            .or_else(|| agent_obj.get("template_version"))
            .cloned()
            .unwrap_or(Value::Null),
    })));
    let new_id = created
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if new_id.is_empty() {
        return Err("Failed to create imported agent profile.".to_string());
    }
    let mut autonomy = AgentAutonomyConfig::default();
    sanitize_autonomy_config_patch(&Value::Object(agent_obj.clone()), &mut autonomy);
    if autonomy.knowledge_packs.is_empty() {
        if let Some(packs) = bundle.get("knowledgePacks").and_then(Value::as_array) {
            let mut patch_val = serde_json::Map::new();
            patch_val.insert("knowledgePacks".to_string(), Value::Array(packs.clone()));
            sanitize_autonomy_config_patch(&Value::Object(patch_val), &mut autonomy);
        }
    }
    let fallback_ws_root = resolve_agent_authorized_roots(Some(&new_id), None)
        .into_iter()
        .find(|p| p != &crate::agent_mind::get_agent_home_dir(&new_id));
    for pack in &mut autonomy.knowledge_packs {
        if pack.root_path.trim().is_empty() {
            if let Some(ref ws_root) = fallback_ws_root {
                pack.root_path = ws_root.to_string_lossy().to_string();
            }
        }
    }
    save_agent_autonomy_config(&new_id, &autonomy)?;

    let root = crate::agent_mind::agents_root();
    if !autonomy.knowledge_packs.is_empty() {
        sync_autonomy_knowledge_packs_to_mind(
            &root,
            &new_id,
            &autonomy,
            fallback_ws_root.as_deref(),
        );
    }

    if let Some(skills) = bundle.get("skills").and_then(Value::as_array) {
        let skills_dir = root.join(&new_id).join("skills");
        let _ = std::fs::create_dir_all(&skills_dir);
        for sk in skills {
            if let (Some(id), Some(src)) = (
                sk.get("id").and_then(Value::as_str),
                sk.get("source").and_then(Value::as_str),
            ) {
                let safe_id: String = id
                    .chars()
                    .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
                    .collect();
                if !safe_id.is_empty() {
                    let _ = std::fs::write(
                        skills_dir.join(format!("{safe_id}.md")),
                        strip_bundle_secrets_and_paths(src),
                    );
                }
            }
        }
    }
    let mut soul_imported = false;
    let raw_soul = bundle
        .get("soul")
        .or_else(|| agent_obj.get("soul"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    if let Some(soul_src) = raw_soul {
        let sanitized_soul = strip_bundle_secrets_and_paths(soul_src);
        if !sanitized_soul.trim().is_empty()
            && crate::agent_mind::home::write_agent_soul_at(&root, &new_id, &sanitized_soul, None)
                .is_ok()
        {
            let sha = crate::agent_mind::utils::sha256_hex(sanitized_soul.as_bytes());
            let _ = crate::agent_mind::home::set_mind_baseline_hash_at(
                &root, &new_id, "SOUL.md", &sha,
            );
            soul_imported = true;
        }
    }

    let imported_routine_count = bundle
        .get("routineTemplates")
        .or_else(|| bundle.get("routine_templates"))
        .and_then(Value::as_array)
        .map(|routines| {
            let primary_ws_id = agents()
                .lock()
                .ok()
                .and_then(|list| list.iter().find(|a| a.id == new_id).cloned())
                .and_then(|profile| resolve_agent_default_workspace_id(None, &profile));
            seed_bundle_routines(&new_id, primary_ws_id.as_deref(), routines)
        })
        .unwrap_or(0);

    let _ = crate::agent_mind::sync_agent_instructions(&root, &new_id);

    Ok(json!({
        "imported": true,
        "soulImported": soul_imported,
        "importedRoutineCount": imported_routine_count,
        "agent": load_agent_profile(json!({ "agentId": new_id })),
    }))
}

#[tauri::command]
pub fn list_curated_agent_templates() -> Value {
    crate::agent_templates::curated_templates_json()
}

pub fn install_curated_agent_template_core(
    template_id: &str,
    workspace_path: Option<&str>,
    extra_places: &[String],
) -> Result<Value, String> {
    crate::agent_templates::install_curated_template_legacy(
        template_id,
        workspace_path,
        extra_places,
    )
}

#[tauri::command]
pub fn install_curated_agent_template(request: Value) -> Result<Value, String> {
    let req = request.get("request").unwrap_or(&request);
    let template_id = req
        .get("templateId")
        .or_else(|| req.get("template_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "templateId is required.".to_string())?;
    let workspace_path = req
        .get("workspacePath")
        .or_else(|| req.get("workspace_path"))
        .or_else(|| req.get("workspaceId"))
        .or_else(|| req.get("workspace_id"))
        .and_then(Value::as_str);
    let extra_places = parse_string_list(Some(req), &["extraPlaces", "extra_places", "places"])
        .unwrap_or_default();
    install_curated_agent_template_core(template_id, workspace_path, &extra_places)
}

pub(super) fn install_action(value: Option<&str>) -> String {
    match value {
        Some("signIn") => "signIn".to_string(),
        Some("prerequisite") => "prerequisite".to_string(),
        _ => "install".to_string(),
    }
}

pub(super) fn display_line(action: &str, engine: &str) -> String {
    match action {
        "signIn" => format!("Sign in to {engine}"),
        "prerequisite" => format!("Install prerequisite for {engine}"),
        _ => format!("Install {engine}"),
    }
}

#[tauri::command]
pub fn start_agent_install(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    let req = request_body(&request);
    let raw_engine = req
        .and_then(|r| r.get("engine"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Engine ID is required".to_string())?;
    let session_id = req
        .and_then(|r| r.get("sessionId"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let action = install_action(req.and_then(|r| r.get("action")).and_then(|v| v.as_str()));
    let job = crate::agent_maintenance::start_agent_tool_job_direct(
        app,
        Some(json!({
            "engine": raw_engine,
            "action": "install"
        })),
    )?;
    Ok(json!({
        "schemaVersion": 1,
        "installId": job.job_id,
        "sessionId": session_id,
        "engine": job.engine,
        "action": action,
        "displayLine": display_line(&action, &job.engine),
        "job": job
    }))
}

#[tauri::command]
pub fn complete_agent_install(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let engine = teammate_engine(req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()));
    let install_id = req.and_then(|r| r.get("installId")).and_then(|v| v.as_str()).unwrap_or("");
    let jobs = read_json_array(&installs_path());
    let action = jobs
        .iter()
        .find(|job| job.get("installId").and_then(|v| v.as_str()) == Some(install_id))
        .and_then(|job| job.get("action").and_then(|v| v.as_str()))
        .map(|s| s.to_string())
        .unwrap_or_else(|| "install".to_string());
    let mut remaining = jobs;
    remaining.retain(|job| job.get("installId").and_then(|v| v.as_str()) != Some(install_id));
    write_json_array(&installs_path(), &remaining);
    json!({
        "schemaVersion": 1,
        "engine": engine,
        "action": action,
        "detected": engine_installed(&engine),
        "availability": availability_snapshot()
    })
}

#[tauri::command]
pub fn agent_install_open_docs(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let engine = teammate_engine(req.and_then(|r| r.get("engine")).and_then(|v| v.as_str()));
    let folder = studio_dir().join("agent-docs");
    let _ = std::fs::create_dir_all(&folder);
    let note = folder.join(format!("{engine}.txt"));
    if !note.exists() {
        let _ = std::fs::write(&note, format!("{engine} docs are kept on this computer.\n"));
    }
    let _ = std::process::Command::new("explorer").arg(&folder).spawn();
    Value::Null
}

pub(super) fn is_uuid(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 36
        && bytes.iter().enumerate().all(|(index, byte)| match index {
            8 | 13 | 18 | 23 => *byte == b'-',
            _ => byte.is_ascii_hexdigit(),
        })
}

pub(super) fn catalog_engine(value: &str) -> Option<&'static str> {
    match value {
        "claude" | "claude-code" => Some("claude-code"),
        "codex" => Some("codex"),
        "cursor" => Some("cursor"),
        "gemini" => Some("gemini"),
        "copilot" | "github-copilot" => Some("github-copilot"),
        "droid" => Some("droid"),
        "opencode" | "open-code" => Some("open-code"),
        "deepseek" | "deep-seek" => Some("deep-seek"),
        "grok" => Some("grok"),
        "kimi" => Some("kimi"),
        "amp" => Some("amp"),
        "antigravity" => Some("antigravity"),
        "aider" => Some("aider"),
        "muse" => Some("muse"),
        _ => None,
    }
}

#[tauri::command]
pub fn legacy_agent_sessions(request: Option<Value>) -> Value {
    let req = request_body(&request);
    let workspace_id = req.and_then(|r| r.get("workspaceId")).and_then(|v| v.as_str()).unwrap_or("");
    let thread_rows = threads().lock().unwrap().clone();
    let mut sessions = Vec::new();
    for thread in thread_rows {
        if thread.get("workspaceId").and_then(|v| v.as_str()) != Some(workspace_id) {
            continue;
        }
        let Some(pane_id) = thread.get("id").and_then(|v| v.as_str()).filter(|id| is_uuid(id)) else { continue };
        let provider = thread
            .get("provider")
            .or_else(|| thread.get("engine"))
            .and_then(|v| v.as_str())
            .unwrap_or("");
        let Some(engine) = catalog_engine(provider) else { continue };
        let title = thread
            .get("title")
            .and_then(|v| v.as_str())
            .map(|title| plain_text(title, 80))
            .filter(|title| !title.is_empty());
        let updated = thread.get("updatedAtUnixMs").and_then(|v| v.as_i64()).unwrap_or(0).max(0);
        sessions.push(json!({
            "paneId": pane_id,
            "engine": engine,
            "title": title,
            "updatedAtUnixMs": updated
        }));
        if sessions.len() == 200 {
            break;
        }
    }
    json!({
        "schemaVersion": 1,
        "sessions": sessions
    })
}

pub(super) fn messaging_pref_path() -> PathBuf {
    studio_dir().join("agent-messaging-preference.json")
}

#[tauri::command]
pub fn agent_messaging_preference() -> Value {
    let pref_path = messaging_pref_path();
    let val: Value = std::fs::read_to_string(&pref_path)
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or(Value::Null);
    let enabled = val.get("enabled").and_then(Value::as_bool).unwrap_or(true);
    let read_only = val.get("readOnly").and_then(Value::as_bool).unwrap_or(false);
    let revision = val
        .get("revision")
        .and_then(Value::as_str)
        .unwrap_or("rev-1")
        .to_string();
    json!({
        "schemaVersion": 1,
        "enabled": enabled,
        "readOnly": read_only,
        "revision": revision
    })
}

#[tauri::command]
pub fn set_agent_messaging_preference(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let enabled = req.and_then(|r| r.get("enabled")).and_then(Value::as_bool).unwrap_or(true);
    let read_only = req.and_then(|r| r.get("readOnly")).and_then(Value::as_bool).unwrap_or(false);
    let next_rev = format!("rev-{}", now_ms());
    let data = json!({
        "enabled": enabled,
        "readOnly": read_only,
        "revision": next_rev
    });
    let pref_path = messaging_pref_path();
    if let Some(parent) = pref_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let _ = std::fs::write(&pref_path, serde_json::to_string_pretty(&data).unwrap_or_default());
    json!({
        "schemaVersion": 1,
        "enabled": enabled,
        "readOnly": read_only,
        "revision": next_rev
    })
}

#[tauri::command]
pub fn agent_message_inbox(request: Option<Value>) -> Value {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let profile_id = req.and_then(|r| r.get("profileId")).and_then(Value::as_str).unwrap_or("");
    let before_seq: Option<u64> = req
        .and_then(|r| r.get("beforeSequence"))
        .and_then(Value::as_str)
        .and_then(|s| s.parse().ok())
        .or_else(|| req.and_then(|r| r.get("beforeSequence")).and_then(Value::as_u64));
    crate::dispatch_wire::inbox(profile_id, before_seq)
}

#[tauri::command]
pub fn send_agent_message(request: Option<Value>) -> Result<Value, String> {
    let req = request.as_ref().and_then(|r| r.get("request")).or(request.as_ref());
    let recipient_id = req
        .and_then(|r| r.get("recipientId").or_else(|| r.get("profileId")))
        .and_then(Value::as_str)
        .ok_or_else(|| "recipientId is required".to_string())?;
    let sender_id = req.and_then(|r| r.get("senderId")).and_then(Value::as_str).unwrap_or("user");
    let sender_name = req.and_then(|r| r.get("senderName")).and_then(Value::as_str).unwrap_or("Builder");
    let body = req.and_then(|r| r.get("body")).and_then(Value::as_str).ok_or_else(|| "body is required".to_string())?;
    let caller = if sender_id.is_empty() || sender_id == "user" || sender_id == "human" {
        "human"
    } else {
        "agent"
    };
    Ok(crate::dispatch_wire::send_agent(
        recipient_id,
        body,
        caller,
        sender_name,
        None,
    ))
}
