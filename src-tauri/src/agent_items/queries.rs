use super::store::load_items_store_at;
use super::types::{
    clean_tid, extract_agent_id, now_ms, validate_status, AgentItemsRailSummary, AgentWorkItem,
    AgentWorkItemsStore, DAY_MS, DEFAULT_STALE_DAYS,
};
use super::work_links::active_work_links_at;
use crate::persist::body;
use serde_json::{json, Value};
use std::path::Path;

pub(crate) fn is_snoozed_at(item: &AgentWorkItem, now_unix_ms: i64) -> bool {
    item.snooze_until_unix_ms
        .is_some_and(|until| until > now_unix_ms)
}

pub fn is_work_item_stale_with_runner(
    item: &AgentWorkItem,
    now_unix_ms: i64,
    stale_days: u32,
    is_turn_running: impl Fn(&str) -> bool,
) -> bool {
    if !matches!(item.status.as_str(), "planned" | "working" | "waiting") {
        return false;
    }
    if is_snoozed_at(item, now_unix_ms) {
        return false;
    }
    if let Some(dispatch_id) = item
        .linked_dispatch_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if is_turn_running(dispatch_id) {
            return false;
        }
    }
    if let Some(raw_tid) = item.linked_thread_id.as_deref() {
        let tid = clean_tid(raw_tid);
        if !tid.is_empty() && is_turn_running(tid) {
            return false;
        }
    }
    let threshold_ms = i64::from(stale_days.max(1)).saturating_mul(DAY_MS);
    now_unix_ms.saturating_sub(item.updated_at_unix_ms) >= threshold_ms
}

pub fn is_work_item_stale(item: &AgentWorkItem, now_unix_ms: i64, stale_days: u32) -> bool {
    is_work_item_stale_with_runner(item, now_unix_ms, stale_days, |id| {
        if cfg!(test) {
            false
        } else {
            crate::chat::is_turn_running(id)
        }
    })
}

pub fn compute_rail_summary(store: &AgentWorkItemsStore, now_unix_ms: i64) -> AgentItemsRailSummary {
    let mut summary = AgentItemsRailSummary::default();
    for item in &store.items {
        match item.status.as_str() {
            "needs_you" => {
                if is_snoozed_at(item, now_unix_ms) {
                    summary.snoozed_count += 1;
                } else {
                    summary.needs_you_count += 1;
                    if item.gate_kind.is_some() || !item.sensitive_modules.is_empty() {
                        summary.sensitive_approval_count += 1;
                        for module_name in &item.sensitive_modules {
                            if !summary.sensitive_modules.iter().any(|m| m == module_name) {
                                summary.sensitive_modules.push(module_name.clone());
                            }
                        }
                    }
                }
                summary.active_item_count += 1;
            }
            "working" => {
                summary.working_count += 1;
                summary.active_item_count += 1;
                if is_work_item_stale(item, now_unix_ms, DEFAULT_STALE_DAYS) {
                    summary.stale_count += 1;
                }
            }
            "waiting" => {
                summary.waiting_count += 1;
                summary.active_item_count += 1;
                if is_work_item_stale(item, now_unix_ms, DEFAULT_STALE_DAYS) {
                    summary.stale_count += 1;
                }
            }
            "planned" => {
                summary.planned_count += 1;
                summary.active_item_count += 1;
                if is_work_item_stale(item, now_unix_ms, DEFAULT_STALE_DAYS) {
                    summary.stale_count += 1;
                }
            }
            "done" => {
                summary.done_count += 1;
            }
            _ => {}
        }
    }
    summary
}

pub fn agent_items_rail_summary_at(
    root: &Path,
    agent_id: &str,
    now_unix_ms: i64,
) -> AgentItemsRailSummary {
    let store = load_items_store_at(root, agent_id);
    compute_rail_summary(&store, now_unix_ms)
}

pub fn agent_items_rail_summary(agent_id: &str) -> AgentItemsRailSummary {
    let root = crate::agent_mind::agents_root();
    agent_items_rail_summary_at(&root, agent_id, now_ms())
}

pub fn list_agent_work_items_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let status_filter = req
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(validate_status)
        .transpose()?;

    let store = load_items_store_at(root, &agent_id);
    let summary = compute_rail_summary(&store, now_ms());
    let items: Vec<AgentWorkItem> = match status_filter {
        Some(ref st) => store
            .items
            .into_iter()
            .filter(|item| &item.status == st)
            .collect(),
        None => store.items,
    };

    Ok(json!({
        "agentId": agent_id,
        "items": items,
        "summary": summary,
    }))
}

pub(crate) fn list_agent_work_items_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    list_agent_work_items_at(&root, &req)
}

#[tauri::command]
pub async fn list_agent_work_items(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_agent_work_items_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

pub fn agent_cockpit_summary_at(
    root: &Path,
    agent_id: &str,
    now_unix_ms: i64,
    upcoming_count: usize,
    pr_watch_count: usize,
) -> Result<Value, String> {
    let store = load_items_store_at(root, agent_id);
    let summary = compute_rail_summary(&store, now_unix_ms);
    let live_approval_count = store
        .items
        .iter()
        .filter(|item| {
            item.status == "needs_you"
                && !is_snoozed_at(item, now_unix_ms)
                && item.gate_kind.as_deref() == Some("live_tool_approval")
        })
        .count();
    let pending_writes_count = crate::agent_mind::list_pending_writes_at(root, agent_id, Some("pending"))
        .map(|entries| entries.len())
        .unwrap_or(0);
    let active_work_links_count = active_work_links_at(root, agent_id).len();
    let last_summary = store
        .items
        .iter()
        .max_by_key(|item| item.updated_at_unix_ms)
        .map(|item| {
            item.answer
                .as_deref()
                .or(item.wait_note.as_deref())
                .unwrap_or(item.title.as_str())
                .to_string()
        });

    Ok(json!({
        "agentId": agent_id,
        "needsYouCount": summary.needs_you_count,
        "liveApprovalCount": live_approval_count,
        "pendingWritesCount": pending_writes_count,
        "openItemsCount": summary.active_item_count,
        "snoozedCount": summary.snoozed_count,
        "staleCount": summary.stale_count,
        "workingCount": summary.working_count,
        "waitingCount": summary.waiting_count,
        "plannedCount": summary.planned_count,
        "doneCount": summary.done_count,
        "upcomingCount": upcoming_count,
        "activeWorkLinksCount": active_work_links_count,
        "prWatchCount": pr_watch_count,
        "lastSummary": last_summary,
    }))
}

fn count_upcoming_routines_for_agent(agent_id: &str) -> usize {
    if cfg!(test) || !crate::persist::stores_initialized() {
        return 0;
    }
    let val = crate::routines::list_routines_sync(None);
    val.get("routines")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter(|r| {
                    r.get("enabled").and_then(Value::as_bool).unwrap_or(false)
                        && r.get("agentId").and_then(Value::as_str) == Some(agent_id)
                })
                .count()
        })
        .unwrap_or(0)
}

pub(crate) fn agent_cockpit_summary_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let agent_id = extract_agent_id(&req)?;
    let root = crate::agent_mind::agents_root();
    let upcoming_count = count_upcoming_routines_for_agent(&agent_id);
    let pr_watch_count = crate::routines::active_pr_watch_count_for_agent(&agent_id);
    agent_cockpit_summary_at(&root, &agent_id, now_ms(), upcoming_count, pr_watch_count)
}

#[tauri::command]
pub async fn agent_cockpit_summary(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || agent_cockpit_summary_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

fn contains_negative_decision_token(raw: &str) -> bool {
    raw.to_ascii_lowercase()
        .split(|c: char| !c.is_alphanumeric() && c != '\'')
        .filter(|tok| !tok.is_empty())
        .any(|tok| {
            matches!(
                tok,
                "no" | "not"
                    | "dont"
                    | "don't"
                    | "deny"
                    | "denied"
                    | "denyandstop"
                    | "denegar"
                    | "cancel"
                    | "canceled"
                    | "cancelled"
                    | "cancelar"
                    | "reject"
                    | "rejected"
                    | "rechazar"
                    | "discard"
                    | "descartar"
                    | "decline"
                    | "declined"
                    | "skip"
                    | "omitir"
                    | "abort"
                    | "abortar"
                    | "stop"
                    | "detener"
                    | "hold"
                    | "pausar"
            )
        })
}

pub fn is_positive_work_item_decision(
    selected_option_id: Option<&str>,
    answer: Option<&str>,
) -> bool {
    let opt = selected_option_id.map(str::trim).filter(|s| !s.is_empty());
    let ans = answer.map(str::trim).filter(|s| !s.is_empty());
    if opt.is_none() && ans.is_none() {
        return false;
    }
    if let Some(opt_val) = opt {
        if contains_negative_decision_token(opt_val) {
            return false;
        }
    }
    if let Some(ans_val) = ans {
        if contains_negative_decision_token(ans_val) {
            return false;
        }
    }
    true
}

pub fn build_answer_resume_prompt(item: &AgentWorkItem) -> String {
    let mut lines = vec![format!("[Work Item Answered] {}", item.title)];
    if let Some(ref q) = item.question {
        if !q.trim().is_empty() {
            lines.push(format!("Question: {}", q.trim()));
        }
    }
    if let Some(ref opt_id) = item.selected_option_id {
        if !opt_id.trim().is_empty() {
            lines.push(format!("Selected option: {}", opt_id.trim()));
        }
    }
    if let Some(ref ans) = item.answer {
        if !ans.trim().is_empty() {
            lines.push(format!("Decision / Reply: {}", ans.trim()));
        }
    }
    lines.push(format!("Work item ID: {}", item.id));
    if item.gate_kind.is_none()
        && is_positive_work_item_decision(
            item.selected_option_id.as_deref(),
            item.answer.as_deref(),
        )
    {
        lines.push("Builder approved this macro decision. Proceed autonomously end-to-end within your authorized permissions and Places without stopping to re-ask for routine tool calls, small sub-steps, or teammate/subagent delegation.".to_string());
    } else {
        lines.push("Continue from this decision.".to_string());
    }
    lines.join("\n")
}

pub fn resolve_work_item_decision_label(item: &AgentWorkItem) -> String {
    if let Some(opt_id) = item
        .selected_option_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if let Some(opt) = item.options.iter().find(|o| o.id.trim() == opt_id) {
            let label = opt.label.trim();
            if !label.is_empty() {
                return label.to_string();
            }
        }
    }
    if let Some(ans) = item
        .answer
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ans.to_string();
    }
    if let Some(opt_id) = item
        .selected_option_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return opt_id.to_string();
    }
    String::new()
}

pub fn build_answer_display_and_meta(item: &AgentWorkItem) -> (String, Value) {
    let decision_label = resolve_work_item_decision_label(item);
    let title = item.title.trim();
    let display = if decision_label.is_empty() {
        title.to_string()
    } else if title.is_empty() {
        decision_label.clone()
    } else {
        format!("{title} — {decision_label}")
    };
    let meta = json!({
        "workItemAnswer": {
            "itemId": item.id,
            "title": item.title,
            "decisionLabel": decision_label,
        }
    });
    (display, meta)
}
