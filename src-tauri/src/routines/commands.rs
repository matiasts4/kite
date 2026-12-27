#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::scheduler::*;
use super::triggers::*;
use super::once_wait::*;

pub fn active_routine_agent_ids() -> HashSet<String> {
    let mut out = HashSet::new();
    let active_ids: HashSet<String> = in_flight_routines()
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    if let Ok(list) = routines().lock() {
        for rec in list.iter() {
            let Some(rid) = rec.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(aid) = rec.get("agentId").and_then(Value::as_str) else {
                continue;
            };
            if active_ids.contains(rid)
                || rec
                    .get("lastRunThreadId")
                    .and_then(Value::as_str)
                    .is_some_and(crate::chat::is_turn_running)
            {
                out.insert(aid.to_string());
            }
        }
    }
    out
}

pub(super) fn start_routine_run(agent_id: &str, routine_id: &str, expected: &str) -> RoutineResult<(String, String)> {
    let routine = {
        let list = routines().lock().unwrap();
        ensure_revision(&list, agent_id, expected)?;
        let found = list
            .iter()
            .find(|record| is_routine(record, agent_id, routine_id))
            .cloned();
        found.ok_or_else(not_found)?
    };
    execute_routine_record(agent_id, routine_id, &routine)
}

pub(crate) fn list_routines_sync(_request: Option<Value>) -> Value {
    routine_collection_snapshot()
}

#[tauri::command]
pub async fn list_routines(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_routines_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub fn create_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let expected = request_revision(req)?;
    let draft = req
        .get("draft")
        .filter(|value| value.is_object())
        .ok_or_else(|| invalid("Routine draft is required."))?;
    let name = validate_text(
        draft.get("name").and_then(Value::as_str).unwrap_or(""),
        "Routine name",
        MAX_NAME_CHARS,
        MAX_NAME_BYTES,
        false,
    )?;
    let routine_mode = validate_routine_mode(draft.get("routineMode"))?;
    let prompt = if routine_mode.as_deref() == Some("script_only") {
        let raw_prompt = draft.get("prompt").and_then(Value::as_str).unwrap_or("").trim();
        if raw_prompt.is_empty() {
            "Inspect and handle escalated script output.".to_string()
        } else {
            validate_text(
                raw_prompt,
                "Routine prompt",
                MAX_PROMPT_CHARS,
                MAX_PROMPT_BYTES,
                true,
            )?
        }
    } else {
        validate_text(
            draft.get("prompt").and_then(Value::as_str).unwrap_or(""),
            "Routine prompt",
            MAX_PROMPT_CHARS,
            MAX_PROMPT_BYTES,
            true,
        )?
    };
    let cadence = validate_cadence(draft.get("cadence"))?;
    let workspace = validate_workspace(draft.get("workspaceId"))?;
    let precheck_command = validate_precheck_command(draft.get("precheckCommand"))?;
    let precheck_expect = validate_precheck_expect(draft.get("precheckExpect"))?;
    let one_shot = validate_one_shot(draft.get("oneShot"))?;
    let once = validate_once_flag(draft.get("once"))?;
    let linked_work_item_id = validate_linked_work_item_id(
        draft
            .get("linkedWorkItemId")
            .or_else(|| draft.get("linkedItemId"))
            .or_else(|| draft.get("linked_item_id")),
    )?;
    let deadline_unix_ms = validate_deadline_unix_ms(draft.get("deadlineUnixMs"))?;
    let missed_run_policy = validate_missed_run_policy(draft.get("missedRunPolicy"))?;
    let missed_run_grace_secs = validate_missed_run_grace_secs(draft.get("missedRunGraceSecs"))?;
    let script_command = validate_script_command(draft.get("scriptCommand"))?;
    let escalate_on_exit_code =
        validate_escalate_on_exit_code(draft.get("escalateOnExitCode"))?;
    let escalate_pattern = validate_escalate_pattern(draft.get("escalatePattern"))?;
    if routine_mode.as_deref() == Some("script_only") && script_command.is_none() {
        return Err(invalid("script_only routine requires scriptCommand."));
    }
    let background_preset = validate_background_preset(draft.get("backgroundPreset"))?;
    let mut isolation_mode = validate_isolation_mode(draft.get("isolationMode"))?;
    let linked_skill_refs = validate_linked_skill_refs(draft.get("linkedSkillRefs"))?;
    let mut commit_policy = validate_commit_policy(draft.get("commitPolicy"))?;
    let sensitive_approval_policy =
        validate_sensitive_approval_policy(draft.get("sensitiveApprovalPolicy"))?;
    let node_id = validate_routine_node_id(draft.get("nodeId").or_else(|| draft.get("node_id")))?;
    check_routine_node_automations_allowed(node_id.as_deref())?;
    let budget_policy = validate_unattended_budget_policy(
        draft.get("budgetPolicy").or_else(|| draft.get("budget_policy")),
    )?;
    let permission_mode = match draft.get("permissionMode") {
        None | Some(Value::Null) => default_permission_mode_for_agent(Some(&agent_id)),
        raw => validate_permission_mode(raw)?,
    };
    if background_preset.as_deref() == Some("commit_safety") {
        isolation_mode = Some("none".to_string());
        commit_policy = Some("none".to_string());
    } else if background_preset.as_deref() == Some("daily_commits") {
        isolation_mode = Some("none".to_string());
        if commit_policy.is_none() {
            commit_policy = Some("local_only_guarded".to_string());
        }
    } else if routine_mode.as_deref() == Some("safe_background") && isolation_mode.is_none() {
        isolation_mode = Some("worktree".to_string());
    }
    let max_retries = validate_max_retries(draft.get("maxRetries"))?;
    let output_actions = validate_output_actions(draft.get("outputActions"))?;
    let trigger_type = draft
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| match cadence.get("kind").and_then(Value::as_str) {
            Some("event") => "event".to_string(),
            Some("cron") => "cron".to_string(),
            Some("on_session_open") => "on_session_open".to_string(),
            _ => "schedule".to_string(),
        });
    let notify_teammate_id = draft
        .get("notifyTeammateId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| json!(s))
        .unwrap_or(Value::Null);
    if !agent_exists(&agent_id) {
        return Err(agent_not_found());
    }
    let now = now_ms();
    let deadline_unix_ms = validate_once_wait_deadline(once, deadline_unix_ms, now)?;
    let record = json!({
        "id": Uuid::new_v4().to_string(),
        "agentId": agent_id,
        "name": name,
        "prompt": prompt,
        "cadence": cadence,
        "triggerType": trigger_type,
        "maxRetries": max_retries,
        "outputActions": output_actions,
        "notifyTeammateId": notify_teammate_id,
        "precheckCommand": precheck_command,
        "precheckExpect": precheck_expect,
        "oneShot": one_shot,
        "once": once,
        "linkedWorkItemId": linked_work_item_id,
        "linkedItemId": linked_work_item_id,
        "onceCompletedReason": Value::Null,
        "deadlineUnixMs": deadline_unix_ms,
        "routineMode": routine_mode,
        "missedRunPolicy": missed_run_policy,
        "missedRunGraceSecs": missed_run_grace_secs,
        "scriptCommand": script_command,
        "escalateOnExitCode": escalate_on_exit_code,
        "escalatePattern": escalate_pattern,
        "quotaHoldUntilMs": Value::Null,
        "backgroundPreset": background_preset,
        "isolationMode": isolation_mode,
        "linkedSkillRefs": linked_skill_refs,
        "commitPolicy": commit_policy,
        "sensitiveApprovalPolicy": sensitive_approval_policy,
        "lastRunStatus": Value::Null,
        "pendingApprovalItemId": Value::Null,
        "enabled": true,
        "author": "builder",
        "workspaceId": workspace,
        "nodeId": node_id,
        "budgetPolicy": budget_policy,
        "permissionMode": permission_mode,
        "createdAtUnixMs": now,
        "nextRunAtUnixMs": next_run_after(&cadence, now),
        "lastRunAtUnixMs": Value::Null,
        "lastRunThreadId": Value::Null,
        "lastError": Value::Null
    });
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        ensure_capacity(&list, &agent_id)?;
        ensure_name_free(&list, &agent_id, &name, None)?;
        list.push(record);
    }
    persist();
    Ok(routine_collection_snapshot())
}

#[tauri::command]
pub fn update_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let update = req
        .get("update")
        .filter(|value| value.is_object())
        .ok_or_else(|| invalid("Routine update is required."))?;
    let name = validate_text(
        update.get("name").and_then(Value::as_str).unwrap_or(""),
        "Routine name",
        MAX_NAME_CHARS,
        MAX_NAME_BYTES,
        false,
    )?;
    let next_routine_mode = if update.get("routineMode").is_some() {
        Some(validate_routine_mode(update.get("routineMode"))?)
    } else {
        None
    };
    let prompt = if next_routine_mode
        .as_ref()
        .and_then(|opt| opt.as_deref())
        == Some("script_only")
    {
        let raw_prompt = update.get("prompt").and_then(Value::as_str).unwrap_or("").trim();
        if raw_prompt.is_empty() {
            "Inspect and handle escalated script output.".to_string()
        } else {
            validate_text(
                raw_prompt,
                "Routine prompt",
                MAX_PROMPT_CHARS,
                MAX_PROMPT_BYTES,
                true,
            )?
        }
    } else {
        validate_text(
            update.get("prompt").and_then(Value::as_str).unwrap_or(""),
            "Routine prompt",
            MAX_PROMPT_CHARS,
            MAX_PROMPT_BYTES,
            true,
        )?
    };
    let cadence = validate_cadence(update.get("cadence"))?;
    let workspace = validate_workspace(update.get("workspaceId"))?;
    let next_permission_mode = if update.get("permissionMode").is_some() {
        Some(validate_permission_mode(update.get("permissionMode"))?)
    } else {
        None
    };
    let next_max_retries = if update.get("maxRetries").is_some() {
        Some(validate_max_retries(update.get("maxRetries"))?)
    } else {
        None
    };
    let next_output_actions = if update.get("outputActions").is_some() {
        Some(validate_output_actions(update.get("outputActions"))?)
    } else {
        None
    };
    let next_trigger_type = update
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let next_precheck_command = if update.get("precheckCommand").is_some() {
        Some(validate_precheck_command(update.get("precheckCommand"))?)
    } else {
        None
    };
    let next_precheck_expect = if update.get("precheckExpect").is_some() {
        Some(validate_precheck_expect(update.get("precheckExpect"))?)
    } else {
        None
    };
    let next_one_shot = if update.get("oneShot").is_some() {
        Some(validate_one_shot(update.get("oneShot"))?)
    } else {
        None
    };
    let next_once = if update.get("once").is_some() {
        Some(validate_once_flag(update.get("once"))?)
    } else {
        None
    };
    let next_linked_work_item_id = if update.get("linkedWorkItemId").is_some()
        || update.get("linkedItemId").is_some()
        || update.get("linked_item_id").is_some()
    {
        Some(validate_linked_work_item_id(
            update
                .get("linkedWorkItemId")
                .or_else(|| update.get("linkedItemId"))
                .or_else(|| update.get("linked_item_id")),
        )?)
    } else {
        None
    };
    let next_deadline_unix_ms = if update.get("deadlineUnixMs").is_some() {
        Some(validate_deadline_unix_ms(update.get("deadlineUnixMs"))?)
    } else {
        None
    };
    let next_missed_run_policy = if update.get("missedRunPolicy").is_some() {
        Some(validate_missed_run_policy(update.get("missedRunPolicy"))?)
    } else {
        None
    };
    let next_missed_run_grace_secs = if update.get("missedRunGraceSecs").is_some() {
        Some(validate_missed_run_grace_secs(
            update.get("missedRunGraceSecs"),
        )?)
    } else {
        None
    };
    let next_script_command = if update.get("scriptCommand").is_some() {
        Some(validate_script_command(update.get("scriptCommand"))?)
    } else {
        None
    };
    let next_escalate_on_exit_code = if update.get("escalateOnExitCode").is_some() {
        Some(validate_escalate_on_exit_code(
            update.get("escalateOnExitCode"),
        )?)
    } else {
        None
    };
    let next_escalate_pattern = if update.get("escalatePattern").is_some() {
        Some(validate_escalate_pattern(update.get("escalatePattern"))?)
    } else {
        None
    };
    let next_background_preset = if update.get("backgroundPreset").is_some() {
        Some(validate_background_preset(update.get("backgroundPreset"))?)
    } else {
        None
    };
    let next_isolation_mode = if update.get("isolationMode").is_some() {
        Some(validate_isolation_mode(update.get("isolationMode"))?)
    } else {
        None
    };
    let next_linked_skill_refs = if update.get("linkedSkillRefs").is_some() {
        Some(validate_linked_skill_refs(update.get("linkedSkillRefs"))?)
    } else {
        None
    };
    let next_commit_policy = if update.get("commitPolicy").is_some() {
        Some(validate_commit_policy(update.get("commitPolicy"))?)
    } else {
        None
    };
    let next_sensitive_approval_policy = if update.get("sensitiveApprovalPolicy").is_some() {
        Some(validate_sensitive_approval_policy(
            update.get("sensitiveApprovalPolicy"),
        )?)
    } else {
        None
    };
    let next_node_id = if update.get("nodeId").is_some() || update.get("node_id").is_some() {
        Some(validate_routine_node_id(
            update.get("nodeId").or_else(|| update.get("node_id")),
        )?)
    } else {
        None
    };
    let next_budget_policy =
        if update.get("budgetPolicy").is_some() || update.get("budget_policy").is_some() {
            Some(validate_unattended_budget_policy(
                update
                    .get("budgetPolicy")
                    .or_else(|| update.get("budget_policy")),
            )?)
        } else {
            None
        };
    let next_teammate_id: Option<Option<String>> = update
        .get("notifyTeammateId")
        .or_else(|| update.get("notify_teammate_id"))
        .map(|val| {
            if val.is_null() {
                Ok(None)
            } else if let Some(raw) = val.as_str() {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(trimmed.to_string()))
                }
            } else {
                Err(invalid("Routine notifyTeammateId must be a string or null."))
            }
        })
        .transpose()?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        ensure_name_free(&list, &agent_id, &name, Some(routine_id.as_str()))?;
        let index = list
            .iter()
            .position(|record| is_routine(record, &agent_id, &routine_id))
            .ok_or_else(not_found)?;
        let now = now_ms();
        let effective_next_mode = match &next_routine_mode {
            Some(Some(m)) => m.as_str(),
            Some(None) => "standard",
            None => effective_routine_mode(&list[index]),
        };
        let has_next_script_cmd = match &next_script_command {
            Some(opt) => opt
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty()),
            None => list[index]
                .get("scriptCommand")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty()),
        };
        if effective_next_mode == "script_only" && !has_next_script_cmd {
            return Err(invalid("script_only routine requires scriptCommand."));
        }
        if let Some(Some(ref nid)) = next_node_id {
            check_routine_node_automations_allowed(Some(nid))?;
        }
        let record = &mut list[index];
        record["name"] = json!(name);
        record["prompt"] = json!(prompt);
        record["cadence"] = cadence.clone();
        record["workspaceId"] = workspace;
        if let Some(mode) = next_permission_mode {
            record["permissionMode"] = json!(mode);
        }
        if let Some(retries) = next_max_retries {
            record["maxRetries"] = json!(retries);
        }
        if let Some(actions) = next_output_actions {
            record["outputActions"] = json!(actions);
        }
        if let Some(tt) = next_trigger_type {
            record["triggerType"] = json!(tt);
        }
        if let Some(tm_opt) = next_teammate_id {
            record["notifyTeammateId"] = match tm_opt {
                Some(tm) => json!(tm),
                None => Value::Null,
            };
        }
        if let Some(cmd_opt) = next_precheck_command {
            record["precheckCommand"] = json!(cmd_opt);
        }
        if let Some(expect_str) = next_precheck_expect {
            record["precheckExpect"] = json!(expect_str);
        }
        if let Some(flag) = next_one_shot {
            record["oneShot"] = json!(flag);
        }
        if let Some(flag) = next_once {
            record["once"] = json!(flag);
        }
        if let Some(item_opt) = next_linked_work_item_id {
            record["linkedWorkItemId"] = json!(item_opt);
            record["linkedItemId"] = json!(item_opt);
        }
        if let Some(deadline_opt) = next_deadline_unix_ms {
            let created_at = record
                .get("createdAtUnixMs")
                .and_then(Value::as_i64)
                .unwrap_or(now);
            let effective_once = is_once_wait_routine(record);
            let validated = validate_once_wait_deadline(effective_once, deadline_opt, created_at)?;
            record["deadlineUnixMs"] = json!(validated);
        }
        if let Some(mode_opt) = next_routine_mode {
            record["routineMode"] = json!(mode_opt);
        }
        if let Some(policy_str) = next_missed_run_policy {
            record["missedRunPolicy"] = json!(policy_str);
        }
        if let Some(grace_secs) = next_missed_run_grace_secs {
            record["missedRunGraceSecs"] = json!(grace_secs);
        }
        if let Some(cmd_opt) = next_script_command {
            record["scriptCommand"] = json!(cmd_opt);
        }
        if let Some(exit_opt) = next_escalate_on_exit_code {
            record["escalateOnExitCode"] = json!(exit_opt);
        }
        if let Some(pat_opt) = next_escalate_pattern {
            record["escalatePattern"] = json!(pat_opt);
        }
        if let Some(preset_opt) = next_background_preset {
            record["backgroundPreset"] = json!(preset_opt);
        }
        if let Some(iso_opt) = next_isolation_mode {
            record["isolationMode"] = json!(iso_opt);
        }
        if let Some(skills) = next_linked_skill_refs {
            record["linkedSkillRefs"] = json!(skills);
        }
        if let Some(cp_opt) = next_commit_policy {
            record["commitPolicy"] = json!(cp_opt);
        }
        if let Some(sap_opt) = next_sensitive_approval_policy {
            record["sensitiveApprovalPolicy"] = json!(sap_opt);
        }
        if let Some(nid_opt) = next_node_id {
            record["nodeId"] = json!(nid_opt);
        }
        if let Some(bp_opt) = next_budget_policy {
            record["budgetPolicy"] = json!(bp_opt);
        }
        if effective_background_preset(record) == Some("commit_safety") {
            record["isolationMode"] = json!("none");
            record["commitPolicy"] = json!("none");
        } else if effective_background_preset(record) == Some("daily_commits") {
            record["isolationMode"] = json!("none");
            if record
                .get("commitPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                record["commitPolicy"] = json!("local_only_guarded");
            }
        } else if effective_routine_mode(record) == "safe_background"
            && record
                .get("isolationMode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
        {
            record["isolationMode"] = json!("worktree");
        }
        if record.get("enabled").and_then(Value::as_bool) == Some(true) {
            record["nextRunAtUnixMs"] = json!(next_run_after(&cadence, now));
        }
    }
    persist();
    Ok(routine_collection_snapshot())
}

#[tauri::command]
pub fn delete_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        let before = list.len();
        list.retain(|record| !is_routine(record, &agent_id, &routine_id));
        if list.len() == before {
            return Err(not_found());
        }
    }
    persist();
    if let Ok(path) = resolve_notepad_path(
        &crate::agent_mind::agents_root(),
        &agent_id,
        &routine_id,
        false,
    ) {
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(json!({
        "deleted": true,
        "snapshot": routine_collection_snapshot()
    }))
}

pub(super) fn ensure_not_estopped_with(estop_active: bool) -> RoutineResult<()> {
    if estop_active {
        Err(RoutineCommandError::new("estop_active", ESTOP_ACTIVE_MESSAGE))
    } else {
        Ok(())
    }
}

pub(super) fn run_routine_now_with_estop(
    request: Option<Value>,
    estop_active: bool,
) -> RoutineResult<Value> {
    ensure_not_estopped_with(estop_active)?;
    check_routine_automations_enabled()?;
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let request_id = request_uuid(req, "requestId")?;
    if request_id == NIL_UUID {
        return Err(invalid("The routine run request identifier is invalid."));
    }
    if let Some(thread_id) = reserve_run_request(&request_id, &routine_id)? {
        return Ok(json!({
            "started": false,
            "replayed": true,
            "threadId": thread_id,
            "runId": Value::Null,
            "snapshot": routine_collection_snapshot()
        }));
    }
    match start_routine_run(&agent_id, &routine_id, &expected) {
        Ok((thread_id, run_id)) => {
            if thread_id.is_empty() {
                release_run_request(&request_id);
                return Ok(json!({
                    "started": false,
                    "skipped": true,
                    "replayed": false,
                    "threadId": Value::Null,
                    "runId": run_id,
                    "snapshot": routine_collection_snapshot()
                }));
            }
            complete_run_request(&request_id, &routine_id, &thread_id);
            Ok(json!({
                "started": true,
                "skipped": false,
                "replayed": false,
                "threadId": thread_id,
                "runId": run_id,
                "snapshot": routine_collection_snapshot()
            }))
        }
        Err(error) => {
            release_run_request(&request_id);
            Err(error)
        }
    }
}

#[tauri::command]
pub fn run_routine_now(request: Option<Value>) -> RoutineResult<Value> {
    run_routine_now_with_estop(request, crate::estop::is_estop_active())
}

#[tauri::command]
pub fn set_routine_enabled(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let enabled = req
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid(INVALID_REQUEST))?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        let index = list
            .iter()
            .position(|record| is_routine(record, &agent_id, &routine_id))
            .ok_or_else(not_found)?;
        let now = now_ms();
        if enabled {
            let existing_node = effective_routine_node_id(&list[index]);
            check_routine_node_automations_allowed(existing_node.as_deref())?;
        }
        let record = &mut list[index];
        record["enabled"] = json!(enabled);
        if enabled {
            let next = next_run_after(&record["cadence"], now);
            record["nextRunAtUnixMs"] = json!(next);
        }
    }
    persist();
    Ok(routine_collection_snapshot())
}

