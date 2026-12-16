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
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

pub(super) fn is_uuid(value: &str) -> bool {
    value.len() == 36 && Uuid::parse_str(value).is_ok()
}

pub(super) fn request_uuid(req: &Value, key: &str) -> RoutineResult<String> {
    req.get(key)
        .and_then(Value::as_str)
        .filter(|value| is_uuid(value))
        .map(str::to_string)
        .ok_or_else(|| invalid(INVALID_REQUEST))
}

pub(super) fn request_revision(req: &Value) -> RoutineResult<String> {
    req.get("expectedRevision")
        .and_then(Value::as_str)
        .filter(|value| {
            value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .map(str::to_string)
        .ok_or_else(|| invalid(INVALID_REQUEST))
}

pub(super) fn has_disallowed_control(text: &str, allow_line_breaks: bool) -> bool {
    text.chars().any(|ch| {
        let code = ch as u32;
        if allow_line_breaks && matches!(code, 9 | 10 | 13) {
            return false;
        }
        code <= 31 || (127..=159).contains(&code)
    })
}

pub(super) fn validate_text(
    raw: &str,
    label: &str,
    max_chars: usize,
    max_bytes: usize,
    allow_line_breaks: bool,
) -> RoutineResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(invalid(&format!("{label} is required.")));
    }
    if text.chars().count() > max_chars
        || text.len() > max_bytes
        || has_disallowed_control(text, allow_line_breaks)
    {
        return Err(invalid(&format!("{label} exceeds safe limit.")));
    }
    Ok(text.to_string())
}

pub(super) fn bounded_int(value: Option<&Value>, min: i64, max: i64) -> RoutineResult<i64> {
    value
        .and_then(Value::as_i64)
        .filter(|number| (min..=max).contains(number))
        .ok_or_else(|| invalid("Routine cadence is invalid."))
}

pub(super) fn validate_cadence(value: Option<&Value>) -> RoutineResult<Value> {
    let cadence = value
        .and_then(Value::as_object)
        .ok_or_else(|| invalid("Routine cadence is invalid."))?;
    match cadence.get("kind").and_then(Value::as_str) {
        Some("interval") => {
            if cadence.len() != 2 {
                return Err(invalid("Routine cadence is invalid."));
            }
            let seconds = cadence.get("seconds").cloned().unwrap_or(Value::Null);
            seconds
                .as_f64()
                .filter(|value| {
                    value.is_finite() && (MIN_INTERVAL_SECONDS..=MAX_INTERVAL_SECONDS).contains(value)
                })
                .ok_or_else(|| invalid("Routine cadence is invalid."))?;
            Ok(json!({ "kind": "interval", "seconds": seconds }))
        }
        Some("clock") => {
            if cadence.len() != 4 {
                return Err(invalid("Routine cadence is invalid."));
            }
            let hour = bounded_int(cadence.get("hour"), 0, 23)?;
            let minute = bounded_int(cadence.get("minute"), 0, 59)?;
            let weekdays = match cadence.get("weekdays") {
                Some(Value::Null) => Value::Null,
                Some(Value::Array(days)) if !days.is_empty() && days.len() <= 7 => {
                    let mut previous = 0;
                    let mut sorted = Vec::with_capacity(days.len());
                    for day in days {
                        let weekday = bounded_int(Some(day), 1, 7)?;
                        if weekday <= previous {
                            return Err(invalid("Routine weekdays must be unique and sorted."));
                        }
                        previous = weekday;
                        sorted.push(json!(weekday));
                    }
                    Value::Array(sorted)
                }
                _ => return Err(invalid("Routine cadence is invalid.")),
            };
            Ok(json!({ "kind": "clock", "hour": hour, "minute": minute, "weekdays": weekdays }))
        }
        Some("cron") => {
            let expr = cadence
                .get("expr")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid("Cron cadence requires non-empty 'expr'."))?;
            let _ = parse_cron_expr(expr)?;
            Ok(json!({ "kind": "cron", "expr": expr }))
        }
        Some("event") => {
            let event_kind = cadence
                .get("eventKind")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|k| SUPPORTED_EVENT_KINDS.contains(k))
                .ok_or_else(|| invalid("Routine eventKind is unsupported."))?;
            let debounce_secs = cadence
                .get("debounceSecs")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .min(86_400);
            let source_routine_id = cadence
                .get("sourceRoutineId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let mut out = json!({
                "kind": "event",
                "eventKind": event_kind,
                "debounceSecs": debounce_secs,
            });
            if let Some(src) = source_routine_id {
                out["sourceRoutineId"] = json!(src);
            }
            Ok(out)
        }
        Some("on_session_open") => Ok(json!({ "kind": "on_session_open" })),
        _ => Err(invalid("Routine cadence is invalid.")),
    }
}

pub(super) fn validate_output_actions(value: Option<&Value>) -> RoutineResult<Vec<String>> {
    match value {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let Some(act) = item.as_str().map(str::trim) else {
                    return Err(invalid("Routine outputActions entries must be strings."));
                };
                if !SUPPORTED_OUTPUT_ACTIONS.contains(&act) {
                    return Err(invalid("Routine outputAction is unsupported."));
                }
                if !out.iter().any(|existing: &String| existing == act) {
                    out.push(act.to_string());
                }
            }
            Ok(out)
        }
        Some(_) => Err(invalid("Routine outputActions must be an array.")),
    }
}

pub(super) fn validate_max_retries(value: Option<&Value>) -> RoutineResult<u64> {
    match value {
        None | Some(Value::Null) => Ok(0),
        Some(v) => match v.as_u64() {
            Some(n) if n <= 3 => Ok(n),
            _ => Err(invalid("Routine maxRetries must be between 0 and 3.")),
        },
    }
}

pub(super) fn validate_workspace(value: Option<&Value>) -> RoutineResult<Value> {
    match value {
        None | Some(Value::Null) => Ok(Value::Null),
        Some(Value::String(id)) if is_uuid(id) => Ok(json!(id)),
        Some(_) => Err(invalid("Routine workspace is invalid.")),
    }
}

pub fn routine_permission_for_agent_mode(agent_mode: &str) -> &'static str {
    match agent_mode.trim().to_ascii_lowercase().as_str() {
        "readonly" | "read_only" | "read-only" | "plan" => "readOnly",
        "acceptedits" | "accept_edits" | "accept-edits" | "auto" => "auto",
        _ => "fullAccess",
    }
}

pub(super) fn default_permission_mode_for_agent(agent_id: Option<&str>) -> String {
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(agent_mode) = crate::persist::list_agents_snapshot()
            .into_iter()
            .find(|a| a.id == aid)
            .and_then(|a| a.default_mode)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return routine_permission_for_agent_mode(&agent_mode).to_string();
        }
    }
    routine_permission_for_agent_mode(&crate::subagent_settings::global_default_access_mode())
        .to_string()
}

pub fn sync_agent_routines_permission_mode(agent_id: &str, permission_mode: &str) -> usize {
    let valid_mode = match permission_mode.trim() {
        m @ ("readOnly" | "auto" | "fullAccess") => m,
        _ => DEFAULT_PERMISSION_MODE,
    };
    let mut updated = 0usize;
    {
        let mut list = routines().lock().unwrap();
        for rec in list.iter_mut() {
            if !owned_by(rec, agent_id) {
                continue;
            }
            if rec.get("permissionMode").and_then(Value::as_str) != Some(valid_mode) {
                rec["permissionMode"] = json!(valid_mode);
                updated += 1;
            }
        }
    }
    if updated > 0 {
        persist();
    }
    updated
}

pub fn sync_all_routines_permission_mode(permission_mode: &str) -> usize {
    let valid_mode = match permission_mode.trim() {
        m @ ("readOnly" | "auto" | "fullAccess") => m,
        _ => DEFAULT_PERMISSION_MODE,
    };
    let mut updated = 0usize;
    {
        let mut list = routines().lock().unwrap();
        for rec in list.iter_mut() {
            if rec.get("permissionMode").and_then(Value::as_str) != Some(valid_mode) {
                rec["permissionMode"] = json!(valid_mode);
                updated += 1;
            }
        }
    }
    if updated > 0 {
        persist();
    }
    updated
}

pub(super) fn validate_permission_mode(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_PERMISSION_MODE.to_string()),
        Some(Value::String(mode)) if matches!(mode.as_str(), "readOnly" | "auto" | "fullAccess") => {
            Ok(mode.clone())
        }
        Some(_) => Err(invalid("Routine permission mode is invalid.")),
    }
}

pub(super) fn validate_precheck_command(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_PRECHECK_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Precheck command exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Precheck command must be a string.")),
    }
}

pub(super) fn validate_precheck_expect(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok("zero".to_string()),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "zero" {
                Ok("zero".to_string())
            } else if trimmed == "nonzero" {
                Ok("nonzero".to_string())
            } else {
                Err(invalid("Routine precheckExpect must be 'zero' or 'nonzero'."))
            }
        }
        Some(_) => Err(invalid("Routine precheckExpect must be 'zero' or 'nonzero'.")),
    }
}

pub(super) fn validate_one_shot(value: Option<&Value>) -> RoutineResult<bool> {
    match value {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(flag)) => Ok(*flag),
        Some(_) => Err(invalid("Routine oneShot must be a boolean.")),
    }
}

pub(super) fn validate_deadline_unix_ms(value: Option<&Value>) -> RoutineResult<Option<i64>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => num
            .as_i64()
            .filter(|ts| *ts > 0)
            .map(Some)
            .ok_or_else(|| invalid("Routine deadlineUnixMs must be a positive timestamp.")),
        Some(_) => Err(invalid("Routine deadlineUnixMs must be a positive timestamp.")),
    }
}

pub(super) fn normalize_routine_node_id_str(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(crate) fn effective_routine_node_id(record: &Value) -> Option<String> {
    record
        .get("nodeId")
        .or_else(|| record.get("node_id"))
        .and_then(Value::as_str)
        .and_then(|s| normalize_routine_node_id_str(Some(s)))
}

pub(super) fn validate_routine_node_id(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
                return Ok(None);
            }
            if trimmed.len() > 256 || has_disallowed_control(trimmed, false) {
                return Err(invalid("Routine nodeId is invalid."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine nodeId must be a string or null.")),
    }
}

pub(super) fn validate_unattended_budget_policy(
    value: Option<&Value>,
) -> RoutineResult<Option<crate::remote::budgets::UnattendedBudgetPolicy>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(v) if v.is_object() => {
            let mut policy = serde_json::from_value::<
                crate::remote::budgets::UnattendedBudgetPolicy,
            >(v.clone())
            .map_err(|e| invalid(&format!("Routine budgetPolicy is invalid: {e}")))?;
            if v.get("maxWallTimeSecs").is_none() {
                if let Some(legacy_wall) = v.get("maxWallSecsPerDay").and_then(Value::as_u64) {
                    policy.max_wall_time_secs = Some(legacy_wall);
                }
            }
            Ok(Some(policy))
        }
        Some(_) => Err(invalid("Routine budgetPolicy must be an object or null.")),
    }
}

pub(super) fn effective_unattended_budget_policy(
    record: &Value,
    node_id: Option<&str>,
) -> Option<crate::remote::budgets::UnattendedBudgetPolicy> {
    if let Some(raw) = record
        .get("budgetPolicy")
        .or_else(|| record.get("budget_policy"))
        .filter(|v| v.is_object())
    {
        if let Ok(Some(policy)) = validate_unattended_budget_policy(Some(raw)) {
            return Some(policy);
        }
    }
    if node_id.is_some() {
        Some(crate::remote::budgets::UnattendedBudgetPolicy::default())
    } else {
        None
    }
}

pub(super) fn is_local_workspace_path_like(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let bytes = trimmed.as_bytes();
    let has_drive_prefix =
        bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    has_drive_prefix
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.starts_with("~/")
        || trimmed.starts_with("~\\")
        || trimmed.starts_with("file://")
        || trimmed.contains('/')
        || trimmed.contains('\\')
}

pub(super) fn run_async_bridge<F, T>(fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>> + Send + 'static,
    T: Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread {
            return tokio::task::block_in_place(|| handle.block_on(fut));
        }
        return std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("Failed to initialize async runtime: {e}"))?
                .block_on(fut)
        })
        .join()
        .map_err(|_| "Remote dispatch thread panicked.".to_string())?;
    }
    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        rt.block_on(fut)
    } else {
        tauri::async_runtime::block_on(fut)
    }
}

/// Dispatches a routine execution payload (`routine.run`) to a remote node through an
/// injectable RPC caller, stripping all local filesystem paths from the transmitted payload.
pub(crate) fn dispatch_routine_to_remote_node_with<F>(
    node_id: &str,
    routine_id: &str,
    routine: &Value,
    rpc_caller: F,
) -> Result<Value, String>
where
    F: FnOnce(&str, &str, Value) -> Result<Value, String>,
{
    let trimmed_node = normalize_routine_node_id_str(Some(node_id))
        .ok_or_else(|| "Remote node ID is required for remote routine dispatch.".to_string())?;
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Routine");
    let prompt = routine
        .get("prompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let workspace_id = routine
        .get("workspaceId")
        .or_else(|| routine.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !is_local_workspace_path_like(s))
        .map(str::to_string);
    let params = json!({
        "routineId": routine_id,
        "name": name,
        "prompt": prompt,
        "workspaceId": workspace_id,
    });
    rpc_caller(&trimmed_node, "routine.run", params)
}

pub(super) fn call_remote_node_rpc(nid: &str, method: &str, params: Value) -> Result<Value, String> {
    let nid_owned = nid.to_string();
    let method_owned = method.to_string();
    run_async_bridge(async move {
        crate::remote::client::default_store()
            .call_node_rpc(nid_owned, method_owned, Some(params))
            .await
    })
}

#[allow(dead_code)]
pub(crate) fn dispatch_routine_to_remote_node(
    node_id: &str,
    routine_id: &str,
    routine: &Value,
) -> Result<Value, String> {
    check_routine_node_automations_allowed(Some(node_id)).map_err(|e| e.message)?;
    dispatch_routine_to_remote_node_with(node_id, routine_id, routine, call_remote_node_rpc)
}

pub(super) fn check_routine_automations_enabled() -> RoutineResult<()> {
    if crate::remote::is_automations_disabled() {
        return Err(RoutineCommandError::new(
            "automations_disabled",
            "Background routines are disabled on this host (on-demand mode).",
        ));
    }
    Ok(())
}

pub(super) fn check_routine_node_automations_allowed(node_id: Option<&str>) -> RoutineResult<()> {
    if let Some(nid) = normalize_routine_node_id_str(node_id) {
        if let Err(err) = crate::remote::check_node_automations_allowed(&nid) {
            return Err(RoutineCommandError::new("node_automations_disabled", &err));
        }
    }
    Ok(())
}

pub(super) fn validate_routine_mode(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(
                trimmed,
                "standard" | "look_around" | "watch_pr" | "safe_background" | "script_only"
            ) {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine mode is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine mode is invalid.")),
    }
}

pub(super) fn validate_missed_run_policy(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_MISSED_RUN_POLICY.to_string()),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "skip" {
                Ok("skip".to_string())
            } else if trimmed == "catch_up_once" {
                Ok("catch_up_once".to_string())
            } else {
                Err(invalid(
                    "Routine missedRunPolicy must be 'skip' or 'catch_up_once'.",
                ))
            }
        }
        Some(_) => Err(invalid(
            "Routine missedRunPolicy must be 'skip' or 'catch_up_once'.",
        )),
    }
}

pub(super) fn validate_missed_run_grace_secs(value: Option<&Value>) -> RoutineResult<u64> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_MISSED_RUN_GRACE_SECS),
        Some(v) => v
            .as_u64()
            .filter(|secs| *secs <= MAX_MISSED_RUN_GRACE_SECS)
            .ok_or_else(|| {
                invalid("Routine missedRunGraceSecs must be between 0 and 604800.")
            }),
    }
}

pub(super) fn validate_script_command(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_PRECHECK_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Script command exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine scriptCommand must be a string.")),
    }
}

pub(super) fn validate_escalate_on_exit_code(value: Option<&Value>) -> RoutineResult<Option<i32>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .map(Some)
            .ok_or_else(|| invalid("Routine escalateOnExitCode must be a 32-bit integer.")),
    }
}

pub(super) fn validate_escalate_pattern(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_ESCALATE_PATTERN_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Routine escalatePattern exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine escalatePattern must be a string.")),
    }
}

pub(super) fn validate_background_preset(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(
                trimmed,
                "commit_safety" | "reference_cleanup" | "daily_commits" | "custom"
            ) {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine backgroundPreset is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine backgroundPreset is invalid.")),
    }
}

pub(super) fn validate_isolation_mode(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "none" | "worktree") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine isolationMode is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine isolationMode is invalid.")),
    }
}

pub(super) fn validate_commit_policy(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "none" | "local_only_guarded") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine commitPolicy is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine commitPolicy is invalid.")),
    }
}

pub(super) fn validate_sensitive_approval_policy(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "inherit_strict" | "always_ask") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine sensitiveApprovalPolicy is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine sensitiveApprovalPolicy is invalid.")),
    }
}

pub(super) fn validate_linked_skill_refs(value: Option<&Value>) -> RoutineResult<Vec<String>> {
    let Some(val) = value else {
        return Ok(Vec::new());
    };
    if val.is_null() {
        return Ok(Vec::new());
    }
    let Some(arr) = val.as_array() else {
        return Err(invalid("Routine linkedSkillRefs must be an array."));
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(raw) = item.as_str() else {
            return Err(invalid("Routine linkedSkillRefs entries must be strings."));
        };
        let normalized = crate::agent_mind::skills::validate_linked_skill_ref(raw)
            .map_err(|err| invalid(&err.message))?;
        if !out.iter().any(|existing| existing == &normalized) {
            out.push(normalized);
            if out.len() >= MAX_LINKED_SKILL_REFS {
                break;
            }
        }
    }
    Ok(out)
}

pub(super) fn effective_routine_mode(record: &Value) -> &str {
    record
        .get("routineMode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("standard")
}

pub(super) fn effective_background_preset(record: &Value) -> Option<&str> {
    record
        .get("backgroundPreset")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

pub(super) fn effective_isolation_mode(record: &Value) -> &str {
    if effective_routine_mode(record) != "safe_background" {
        return "none";
    }
    if matches!(
        effective_background_preset(record),
        Some("commit_safety" | "daily_commits")
    ) {
        return "none";
    }
    match record.get("isolationMode").and_then(Value::as_str).map(str::trim) {
        Some("none") => "none",
        Some("worktree") => "worktree",
        _ => "worktree",
    }
}

pub(super) fn effective_precheck_expect(record: &Value) -> &str {
    match record.get("precheckExpect").and_then(Value::as_str).map(str::trim) {
        Some("nonzero") => "nonzero",
        _ => "zero",
    }
}

pub(super) fn effective_missed_run_policy(record: &Value) -> &str {
    match record.get("missedRunPolicy").and_then(Value::as_str).map(str::trim) {
        Some("catch_up_once") => "catch_up_once",
        _ => DEFAULT_MISSED_RUN_POLICY,
    }
}

pub(super) fn effective_missed_run_grace_secs(record: &Value) -> u64 {
    record
        .get("missedRunGraceSecs")
        .and_then(Value::as_u64)
        .filter(|secs| *secs <= MAX_MISSED_RUN_GRACE_SECS)
        .unwrap_or(DEFAULT_MISSED_RUN_GRACE_SECS)
}

pub(super) fn is_quota_or_rate_limit_error(msg: &str) -> bool {
    let trimmed = msg.trim();
    if trimmed.is_empty()
        || crate::chat::turn_pipeline::is_malformed_function_call_message(trimmed)
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("resource_exhausted")
        || lower.contains("resource has been exhausted")
        || lower.contains("quota")
        || lower.contains("429")
        || lower.contains("rate limit")
        || lower.contains("rate_limit")
        || lower.contains("rate-limit")
        || lower.contains("too many requests")
        || lower.contains("exhausted your capacity")
}

