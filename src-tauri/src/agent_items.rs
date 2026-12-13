use crate::persist::body;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

const MAX_ITEMS_PER_AGENT: usize = 250;
const MAX_TITLE_CHARS: usize = 240;
const MAX_DESCRIPTION_CHARS: usize = 4000;
const MAX_QUESTION_CHARS: usize = 2000;
const MAX_ANSWER_CHARS: usize = 4000;
const MAX_NOTE_CHARS: usize = 2000;
const MAX_URL_CHARS: usize = 2048;
const MAX_OPTIONS_PER_ITEM: usize = 12;

static ITEMS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn items_lock() -> &'static Mutex<()> {
    ITEMS_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub const VALID_STATUSES: &[&str] = &[
    "planned",
    "working",
    "waiting",
    "needs_you",
    "done",
    "canceled",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItemOption {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub recommended: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItem {
    pub id: String,
    pub agent_id: String,
    pub title: String,
    #[serde(default)]
    pub description: Option<String>,
    pub status: String,
    #[serde(default)]
    pub question: Option<String>,
    #[serde(default)]
    pub options: Vec<AgentWorkItemOption>,
    #[serde(default)]
    pub answer: Option<String>,
    #[serde(default)]
    pub selected_option_id: Option<String>,
    #[serde(default)]
    pub wait_note: Option<String>,
    #[serde(default)]
    pub linked_thread_id: Option<String>,
    #[serde(default)]
    pub linked_dispatch_id: Option<String>,
    #[serde(default)]
    pub external_url: Option<String>,
    #[serde(default)]
    pub snooze_until_unix_ms: Option<i64>,
    #[serde(default)]
    pub gate_kind: Option<String>,
    #[serde(default)]
    pub approval_request_id: Option<String>,
    #[serde(default)]
    pub linked_routine_id: Option<String>,
    #[serde(default)]
    pub linked_campaign_id: Option<String>,
    #[serde(default)]
    pub sensitive_modules: Vec<String>,
    #[serde(default)]
    pub target_paths: Vec<String>,
    #[serde(default)]
    pub command_preview: Option<String>,
    #[serde(default)]
    pub diff_stat: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deciding_layer: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub deciding_label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub decision_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider_clamp_notice: Option<String>,
    pub version: u64,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
    #[serde(default)]
    pub answered_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkItemsStore {
    #[serde(default)]
    pub items: Vec<AgentWorkItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentItemsRailSummary {
    pub needs_you_count: usize,
    pub snoozed_count: usize,
    pub active_item_count: usize,
    pub working_count: usize,
    pub waiting_count: usize,
    pub planned_count: usize,
    pub done_count: usize,
    #[serde(default)]
    pub sensitive_approval_count: usize,
    #[serde(default)]
    pub sensitive_modules: Vec<String>,
}

fn validate_agent_id(agent_id: &str) -> Result<String, String> {
    let trimmed = agent_id.trim();
    if trimmed.is_empty()
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.chars().any(|ch| ch.is_control())
    {
        return Err("Invalid agentId.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_status(status: &str) -> Result<String, String> {
    let normalized = status.trim().to_ascii_lowercase();
    if VALID_STATUSES.contains(&normalized.as_str()) {
        Ok(normalized)
    } else {
        Err(format!("Invalid work item status: {status}"))
    }
}

fn clamp_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

fn clamp_optional(raw: Option<&str>, max_chars: usize) -> Option<String> {
    raw.map(|s| clamp_trimmed(s, max_chars))
        .filter(|s| !s.is_empty())
}

fn parse_string_vec(raw: Option<&Value>, max_items: usize, max_chars: usize) -> Vec<String> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for entry in arr.iter().take(max_items) {
        if let Some(s) = entry
            .as_str()
            .map(|v| clamp_trimmed(v, max_chars))
            .filter(|v| !v.is_empty())
        {
            if !out.iter().any(|existing| existing == &s) {
                out.push(s);
            }
        }
    }
    out
}

fn clean_tid(raw: &str) -> &str {
    let trimmed = raw.trim();
    trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim()
}

fn items_file_at(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("items.json")
}

pub fn load_items_store_at(root: &Path, agent_id: &str) -> AgentWorkItemsStore {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return AgentWorkItemsStore::default();
    };
    let path = items_file_at(root, &safe_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return AgentWorkItemsStore::default();
    };
    serde_json::from_str::<AgentWorkItemsStore>(&raw).unwrap_or_default()
}

fn save_items_store_at(
    root: &Path,
    agent_id: &str,
    store: &AgentWorkItemsStore,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let path = items_file_at(root, &safe_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create agent items directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize agent items store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write agent items file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist agent items file: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn is_snoozed_at(item: &AgentWorkItem, now_unix_ms: i64) -> bool {
    item.snooze_until_unix_ms
        .is_some_and(|until| until > now_unix_ms)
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
            }
            "waiting" => {
                summary.waiting_count += 1;
                summary.active_item_count += 1;
            }
            "planned" => {
                summary.planned_count += 1;
                summary.active_item_count += 1;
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

fn version_conflict_error(expected: u64, current: u64) -> String {
    json!({
        "code": "version_conflict",
        "message": format!("Work item was modified concurrently (expected version {expected}, current version {current})."),
        "expectedVersion": expected,
        "currentVersion": current,
    })
    .to_string()
}

fn parse_options(raw: Option<&Value>) -> Vec<AgentWorkItemOption> {
    let Some(arr) = raw.and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(MAX_OPTIONS_PER_ITEM)
        .enumerate()
        .filter_map(|(idx, entry)| {
            let label = entry
                .get("label")
                .and_then(Value::as_str)
                .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
                .filter(|s| !s.is_empty())?;
            let id = entry
                .get("id")
                .and_then(Value::as_str)
                .map(|s| clamp_trimmed(s, 64))
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| format!("opt-{}", idx + 1));
            let description = clamp_optional(
                entry.get("description").and_then(Value::as_str),
                MAX_DESCRIPTION_CHARS,
            );
            let recommended = entry
                .get("recommended")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            Some(AgentWorkItemOption {
                id,
                label,
                description,
                recommended,
            })
        })
        .collect()
}

fn get_field<'a>(req: &'a Value, camel: &str, snake: &str) -> Option<&'a Value> {
    req.get(camel).or_else(|| req.get(snake))
}

fn extract_agent_id(req: &Value) -> Result<String, String> {
    let raw = get_field(req, "agentId", "agent_id")
        .and_then(Value::as_str)
        .unwrap_or("");
    validate_agent_id(raw)
}

pub(crate) fn emit_agent_items_changed(agent_id: &str, summary: &AgentItemsRailSummary) {
    let payload = json!({
        "agentId": agent_id,
        "summary": summary,
    });
    if !crate::host_events::emit_gui_event("kite:agent-items-changed", &payload) {
        crate::remote::publish_remote_event("agent.items_updated", payload);
    }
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

fn extract_expected_version(req: &Value) -> Option<u64> {
    req.get("expectedVersion")
        .or_else(|| req.get("expected_version"))
        .or_else(|| req.get("version"))
        .and_then(Value::as_u64)
}

fn extract_item_id(req: &Value) -> Result<String, String> {
    req.get("itemId")
        .or_else(|| req.get("item_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .ok_or_else(|| "itemId is required.".to_string())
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

pub fn create_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let title = req
        .get("title")
        .and_then(Value::as_str)
        .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "title is required.".to_string())?;

    let status = match req.get("status").and_then(Value::as_str) {
        Some(raw) if !raw.trim().is_empty() => validate_status(raw)?,
        _ => "planned".to_string(),
    };

    let now = now_ms();
    let item = AgentWorkItem {
        id: format!("item-{}", Uuid::new_v4().simple()),
        agent_id: agent_id.clone(),
        title,
        description: clamp_optional(
            req.get("description").and_then(Value::as_str),
            MAX_DESCRIPTION_CHARS,
        ),
        status,
        question: clamp_optional(
            req.get("question").and_then(Value::as_str),
            MAX_QUESTION_CHARS,
        ),
        options: parse_options(req.get("options")),
        answer: clamp_optional(req.get("answer").and_then(Value::as_str), MAX_ANSWER_CHARS),
        selected_option_id: clamp_optional(
            get_field(req, "selectedOptionId", "selected_option_id").and_then(Value::as_str),
            64,
        ),
        wait_note: clamp_optional(
            get_field(req, "waitNote", "wait_note").and_then(Value::as_str),
            MAX_NOTE_CHARS,
        ),
        linked_thread_id: clamp_optional(
            get_field(req, "linkedThreadId", "linked_thread_id").and_then(Value::as_str),
            128,
        ),
        linked_dispatch_id: clamp_optional(
            get_field(req, "linkedDispatchId", "linked_dispatch_id").and_then(Value::as_str),
            128,
        ),
        external_url: clamp_optional(
            get_field(req, "externalUrl", "external_url").and_then(Value::as_str),
            MAX_URL_CHARS,
        ),
        snooze_until_unix_ms: get_field(req, "snoozeUntilUnixMs", "snooze_until_unix_ms")
            .and_then(Value::as_i64),
        gate_kind: clamp_optional(
            get_field(req, "gateKind", "gate_kind").and_then(Value::as_str),
            64,
        ),
        approval_request_id: clamp_optional(
            get_field(req, "approvalRequestId", "approval_request_id").and_then(Value::as_str),
            128,
        ),
        linked_routine_id: clamp_optional(
            get_field(req, "linkedRoutineId", "linked_routine_id").and_then(Value::as_str),
            128,
        ),
        linked_campaign_id: clamp_optional(
            get_field(req, "linkedCampaignId", "linked_campaign_id").and_then(Value::as_str),
            128,
        ),
        sensitive_modules: parse_string_vec(get_field(req, "sensitiveModules", "sensitive_modules"), 24, 96),
        target_paths: parse_string_vec(get_field(req, "targetPaths", "target_paths"), 100, 512),
        command_preview: clamp_optional(
            get_field(req, "commandPreview", "command_preview").and_then(Value::as_str),
            512,
        ),
        diff_stat: clamp_optional(
            get_field(req, "diffStat", "diff_stat").and_then(Value::as_str),
            512,
        ),
        worktree_branch: clamp_optional(
            get_field(req, "worktreeBranch", "worktree_branch").and_then(Value::as_str),
            160,
        ),
        worktree_path: clamp_optional(
            get_field(req, "worktreePath", "worktree_path").and_then(Value::as_str),
            1024,
        ),
        deciding_layer: clamp_optional(
            get_field(req, "decidingLayer", "deciding_layer").and_then(Value::as_str),
            96,
        ),
        deciding_label: clamp_optional(
            get_field(req, "decidingLabel", "deciding_label").and_then(Value::as_str),
            160,
        ),
        decision_reason: clamp_optional(
            get_field(req, "decisionReason", "decision_reason").and_then(Value::as_str),
            1024,
        ),
        provider_clamp_notice: clamp_optional(
            get_field(req, "providerClampNotice", "provider_clamp_notice").and_then(Value::as_str),
            512,
        ),
        version: 1,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
        answered_at_unix_ms: None,
    };

    let summary = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        store.items.insert(0, item.clone());
        if store.items.len() > MAX_ITEMS_PER_AGENT {
            store.items.truncate(MAX_ITEMS_PER_AGENT);
        }
        save_items_store_at(root, &agent_id, &store)?;
        compute_rail_summary(&store, now)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "created": true,
        "item": item,
        "summary": summary,
    }))
}

pub fn update_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;
    let expected_version = extract_expected_version(req);

    let (updated, summary, became_needs_you) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        let prev_status = item.status.clone();

        if let Some(expected) = expected_version {
            if item.version != expected {
                return Err(version_conflict_error(expected, item.version));
            }
        }

        if let Some(title) = req
            .get("title")
            .and_then(Value::as_str)
            .map(|s| clamp_trimmed(s, MAX_TITLE_CHARS))
            .filter(|s| !s.is_empty())
        {
            item.title = title;
        }

        if let Some(desc_val) = req.get("description") {
            item.description = if desc_val.is_null() {
                None
            } else {
                clamp_optional(desc_val.as_str(), MAX_DESCRIPTION_CHARS)
            };
        }

        if let Some(status_raw) = req.get("status").and_then(Value::as_str) {
            item.status = validate_status(status_raw)?;
        }

        if let Some(q_val) = req.get("question") {
            item.question = if q_val.is_null() {
                None
            } else {
                clamp_optional(q_val.as_str(), MAX_QUESTION_CHARS)
            };
        }

        if let Some(opts_val) = req.get("options") {
            item.options = parse_options(Some(opts_val));
        }

        if let Some(note_val) = get_field(req, "waitNote", "wait_note") {
            item.wait_note = if note_val.is_null() {
                None
            } else {
                clamp_optional(note_val.as_str(), MAX_NOTE_CHARS)
            };
        }

        if let Some(thread_val) = get_field(req, "linkedThreadId", "linked_thread_id") {
            item.linked_thread_id = if thread_val.is_null() {
                None
            } else {
                clamp_optional(thread_val.as_str(), 128)
            };
        }

        if let Some(dispatch_val) = get_field(req, "linkedDispatchId", "linked_dispatch_id") {
            item.linked_dispatch_id = if dispatch_val.is_null() {
                None
            } else {
                clamp_optional(dispatch_val.as_str(), 128)
            };
        }

        if let Some(url_val) = get_field(req, "externalUrl", "external_url") {
            item.external_url = if url_val.is_null() {
                None
            } else {
                clamp_optional(url_val.as_str(), MAX_URL_CHARS)
            };
        }

        if let Some(snooze_val) = get_field(req, "snoozeUntilUnixMs", "snooze_until_unix_ms") {
            item.snooze_until_unix_ms = if snooze_val.is_null() {
                None
            } else {
                snooze_val.as_i64()
            };
        }

        item.version += 1;
        item.updated_at_unix_ms = now;
        let updated = item.clone();

        save_items_store_at(root, &agent_id, &store)?;
        let summary = compute_rail_summary(&store, now);
        let became_needs_you = prev_status != "needs_you" && updated.status == "needs_you";
        (updated, summary, became_needs_you)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "updated": true,
        "item": updated,
        "summary": summary,
        "becameNeedsYou": became_needs_you,
    }))
}

pub fn answer_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;
    let expected_version = extract_expected_version(req);

    let option_id = clamp_optional(
        get_field(req, "optionId", "option_id").and_then(Value::as_str),
        64,
    );
    let answer_text = clamp_optional(req.get("answer").and_then(Value::as_str), MAX_ANSWER_CHARS);

    if option_id.is_none() && answer_text.is_none() {
        return Err("Either optionId or answer is required.".to_string());
    }

    let (snapshot, resolved_answer, option_known) = {
        let _guard = items_lock().lock().unwrap();
        let store = load_items_store_at(root, &agent_id);
        let Some(item) = store.items.iter().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };
        if let Some(expected) = expected_version {
            if item.version != expected {
                return Err(version_conflict_error(expected, item.version));
            }
        }

        let (resolved_answer, option_known) = if let Some(ref opt_id) = option_id {
            let matched = item.options.iter().find(|opt| &opt.id == opt_id);
            match (matched, answer_text.clone()) {
                (Some(opt), Some(custom)) => (format!("{}: {}", opt.label, custom), true),
                (Some(opt), None) => (opt.label.clone(), true),
                (None, Some(custom)) => (custom, false),
                (None, None) => return Err(format!("Unknown optionId: {opt_id}")),
            }
        } else {
            (answer_text.clone().unwrap_or_default(), false)
        };

        (item.clone(), resolved_answer, option_known)
    };

    let gate_kind = snapshot.gate_kind.as_deref();
    let mut gate_outcome = GateExecutionOutcome::default();

    match gate_kind {
        Some("live_tool_approval") => {
            let decision = resolve_live_tool_approval_decision(
                option_id.as_deref(),
                Some(resolved_answer.as_str()),
            );
            gate_outcome.next_status = Some(
                if decision == crate::chat::ApprovalDecision::DenyAndStop {
                    "canceled".to_string()
                } else {
                    "done".to_string()
                },
            );
            gate_outcome.live_decision = Some(decision);
        }
        Some("worktree_merge_approval") => {
            let action = resolve_apply_or_discard_action(
                option_id.as_deref(),
                option_known,
            )?;
            if action == ApplyOrDiscard::Apply {
                let merge_sha = execute_worktree_merge_approval(&snapshot, req)?;
                gate_outcome.next_status = Some("done".to_string());
                gate_outcome.merge_sha = merge_sha;
                if crate::persist::stores_initialized() {
                    let _ = crate::agents::record_agent_trust_outcome_at(
                        &crate::agent_mind::agents_root(),
                        &snapshot.agent_id,
                        crate::autonomy_guard::TrustOutcome::CleanIntegration,
                        snapshot.linked_routine_id.as_deref(),
                    );
                }
            } else {
                execute_worktree_discard(&snapshot, req)?;
                gate_outcome.next_status = Some("canceled".to_string());
                if crate::persist::stores_initialized() {
                    let _ = crate::agents::record_agent_trust_outcome_at(
                        &crate::agent_mind::agents_root(),
                        &snapshot.agent_id,
                        crate::autonomy_guard::TrustOutcome::Discard,
                        snapshot.linked_routine_id.as_deref(),
                    );
                }
            }
        }
        Some("commit_approval") => {
            let action = resolve_apply_or_discard_action(
                option_id.as_deref(),
                option_known,
            )?;
            if action == ApplyOrDiscard::Apply {
                let commit_sha = execute_commit_approval(&snapshot, req, answer_text.as_deref())?;
                gate_outcome.next_status = Some("done".to_string());
                gate_outcome.commit_sha = Some(commit_sha);
            } else {
                gate_outcome.next_status = Some("canceled".to_string());
            }
        }
        Some("campaign_launch_approval") => {
            let cid = snapshot
                .linked_campaign_id
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "Work item is missing linkedCampaignId for campaign_launch_approval.".to_string()
                })?;
            match resolve_campaign_launch_action(option_id.as_deref(), &resolved_answer) {
                "approve_and_start" => {
                    crate::agent_campaigns::start_agent_campaign(Some(json!({ "campaignId": cid })))?;
                    gate_outcome.next_status = Some("done".to_string());
                    gate_outcome.campaign_started = true;
                }
                "keep_draft" => {
                    gate_outcome.next_status = Some("done".to_string());
                    gate_outcome.campaign_started = false;
                }
                _ => {
                    let is_idle = crate::persist::db_connection()
                        .lock()
                        .ok()
                        .and_then(|conn| crate::agent_campaigns::get_campaign_in_conn(&conn, cid).ok().flatten())
                        .is_some_and(|c| c.status == "idle");
                    if is_idle {
                        crate::agent_campaigns::delete_agent_campaign(Some(json!({ "campaignId": cid })))?;
                    } else {
                        crate::agent_campaigns::pause_agent_campaign(Some(json!({
                            "campaignId": cid,
                            "reason": "Discarded from launch approval gate."
                        })))?;
                    }
                    gate_outcome.next_status = Some("canceled".to_string());
                    gate_outcome.campaign_started = false;
                }
            }
        }
        Some("trust_ladder_promotion") => {
            let chosen = option_id.as_deref().unwrap_or("").trim();
            if crate::persist::stores_initialized() {
                if chosen.eq_ignore_ascii_case("promote") {
                    let _ = crate::agents::accept_agent_trust_promotion(&snapshot.agent_id);
                } else if chosen.eq_ignore_ascii_case("keep_current") {
                    let _ = crate::agents::decline_agent_trust_promotion(&snapshot.agent_id);
                }
            }
            gate_outcome.next_status = Some("done".to_string());
        }
        _ => {}
    }

    let (answered, summary) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };

        if item.version != snapshot.version {
            return Err(version_conflict_error(snapshot.version, item.version));
        }

        if let Some(ref next_status) = gate_outcome.next_status {
            item.status = next_status.clone();
        } else if item.status == "needs_you" || item.status == "waiting" || item.status == "planned"
        {
            item.status = "working".to_string();
        }
        item.answer = Some(resolved_answer);
        item.selected_option_id = option_id;
        item.snooze_until_unix_ms = None;
        item.answered_at_unix_ms = Some(now);
        item.updated_at_unix_ms = now;
        item.version += 1;
        let answered = item.clone();

        save_items_store_at(root, &agent_id, &store)?;
        let summary = compute_rail_summary(&store, now);
        (answered, summary)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "answered": true,
        "item": answered,
        "summary": summary,
        "dispatched": false,
        "resumedThreadId": Value::Null,
        "mergeSha": gate_outcome.merge_sha,
        "commitSha": gate_outcome.commit_sha,
        "campaignStarted": gate_outcome.campaign_started,
    }))
}

pub fn delete_agent_work_item_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let item_id = extract_item_id(req)?;

    let summary = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let before = store.items.len();
        store.items.retain(|entry| entry.id != item_id);
        if store.items.len() == before {
            return Err("Work item not found.".to_string());
        }
        save_items_store_at(root, &agent_id, &store)?;
        compute_rail_summary(&store, now_ms())
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "deleted": true,
        "itemId": item_id,
        "summary": summary,
    }))
}

#[tauri::command]
pub fn list_agent_work_items(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    list_agent_work_items_at(&root, &req)
}

fn resolve_agent_display_name(agent_id: &str) -> String {
    let profile = crate::agents::agent_profile_json(agent_id);
    profile
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(agent_id)
        .to_string()
}

fn notify_needs_you(item: &AgentWorkItem) {
    let agent_name = resolve_agent_display_name(&item.agent_id);
    crate::remote::publish_remote_event(
        "agent.needs_you",
        json!({
            "agentId": item.agent_id,
            "agentName": agent_name,
            "itemId": item.id,
            "title": item.title,
            "question": item.question,
            "linkedThreadId": item.linked_thread_id,
            "waitingForInput": true,
        }),
    );
    let notif_title = format!("{agent_name} needs your input");
    let body = item
        .question
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&item.title);
    let (_, outcome) = crate::notifications::upsert_agent_proactive_notification_with_tier_routing(
        &item.agent_id,
        &item.agent_id,
        &agent_name,
        "needsInput",
        &notif_title,
        body,
        true,
        crate::notifications::NotificationTier::Now,
        false,
    );
    if !crate::persist::is_argos_primary_agent_id(&item.agent_id) {
        let _ = crate::argos_brief::route_proactive_item_to_argos(
            crate::argos_brief::RouteProactiveItemInput {
                source_agent_id: item.agent_id.clone(),
                source_agent_name: Some(agent_name.clone()),
                kind: "needs_you".to_string(),
                dedup_key: Some(item.id.clone()),
                title: item.title.clone(),
                body: body.to_string(),
                tier: outcome.effective_tier.as_str().to_string(),
                linked_thread_id: item.linked_thread_id.clone(),
                linked_item_id: Some(item.id.clone()),
            },
        );
    }
}

#[tauri::command]
pub fn create_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = create_agent_work_item_at(&root, &req)?;
    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.status == "needs_you" {
            notify_needs_you(&item);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn update_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = update_agent_work_item_at(&root, &req)?;
    if result.get("becameNeedsYou").and_then(Value::as_bool) == Some(true) {
        if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
            notify_needs_you(&item);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn answer_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let mut result = answer_agent_work_item_at(&root, &req)?;

    let resume_thread = get_field(&req, "resumeThread", "resume_thread")
        .and_then(Value::as_bool)
        .unwrap_or(true);

    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.gate_kind.as_deref() == Some("live_tool_approval") {
            let decision = resolve_live_tool_approval_decision(
                item.selected_option_id.as_deref(),
                item.answer.as_deref(),
            );
            if let (Some(raw_tid), Some(req_id)) = (
                item.linked_thread_id.as_deref(),
                item.approval_request_id.as_deref(),
            ) {
                let tid = clean_tid(raw_tid);
                if !tid.is_empty() && !req_id.trim().is_empty() && !cfg!(test) {
                    crate::chat::respond_approval(tid, req_id.trim(), decision);
                    if let Some(obj) = result.as_object_mut() {
                        obj.insert("dispatched".to_string(), Value::Bool(true));
                        obj.insert("resumedThreadId".to_string(), Value::String(tid.to_string()));
                    }
                }
            }
            return Ok(result);
        }

        if item.gate_kind.is_none() {
            let positive = is_positive_work_item_decision(
                item.selected_option_id.as_deref(),
                item.answer.as_deref(),
            );
            if let Some(raw_tid) = item.linked_thread_id.as_deref() {
                let tid = clean_tid(raw_tid);
                if !tid.is_empty() && positive {
                    crate::chat::runtime::pipeline::grant_thread_proposal_approval(tid);
                }
                if !cfg!(test) && resume_thread && !tid.is_empty() && !crate::chat::is_turn_running(tid) {
                    let prompt = build_answer_resume_prompt(&item);
                    let (display_prompt, meta) = build_answer_display_and_meta(&item);
                    let _ = crate::chat::start_turn_with_display_prompt_and_meta(
                        tid,
                        Some(&item.agent_id),
                        &prompt,
                        Some(&display_prompt),
                        Vec::new(),
                        None,
                        None,
                        Some(meta),
                    );
                    if let Some(obj) = result.as_object_mut() {
                        obj.insert("dispatched".to_string(), Value::Bool(true));
                        obj.insert("resumedThreadId".to_string(), Value::String(tid.to_string()));
                    }
                }
            }
        }
    }

    Ok(result)
}

#[derive(Debug, Clone, Default)]
pub struct ApprovalGateDecisionMeta {
    pub deciding_layer: Option<String>,
    pub deciding_label: Option<String>,
    pub decision_reason: Option<String>,
    pub provider_clamp_notice: Option<String>,
}

impl ApprovalGateDecisionMeta {
    pub fn from_resolution(resolution: &crate::autonomy::AutonomyResolution) -> Self {
        Self {
            deciding_layer: Some(resolution.deciding_layer.as_str().to_string()),
            deciding_label: Some(resolution.deciding_label.clone()),
            decision_reason: Some(resolution.reason.clone()),
            provider_clamp_notice: if resolution.provider_clamped {
                resolution.provider_clamp_notice.clone()
            } else {
                None
            },
        }
    }
}

#[derive(Debug, Clone)]
pub struct SensitiveApprovalWorkItemRequest {
    pub agent_id: String,
    pub gate_kind: String,
    pub title: String,
    pub description: Option<String>,
    pub question: Option<String>,
    pub linked_thread_id: Option<String>,
    pub approval_request_id: Option<String>,
    pub linked_routine_id: Option<String>,
    pub sensitive_modules: Vec<String>,
    pub target_paths: Vec<String>,
    pub command_preview: Option<String>,
    pub diff_stat: Option<String>,
    pub worktree_branch: Option<String>,
    pub worktree_path: Option<String>,
}

fn gate_options_for_approval(
    gate_kind: &str,
    allow_risky_commands_for_session: bool,
) -> Vec<AgentWorkItemOption> {
    match gate_kind {
        "live_tool_approval" => {
            let mut opts = vec![AgentWorkItemOption {
                id: "allow_once".to_string(),
                label: "Approve once".to_string(),
                description: Some("Allow this single protected operation to proceed.".to_string()),
                recommended: false,
            }];
            if allow_risky_commands_for_session {
                opts.push(AgentWorkItemOption {
                    id: "allow_risky_commands".to_string(),
                    label: "Allow all commands".to_string(),
                    description: Some(
                        "Allow risky commands in this chat without asking again.".to_string(),
                    ),
                    recommended: false,
                });
            }
            opts.push(AgentWorkItemOption {
                id: "deny".to_string(),
                label: "Deny & continue".to_string(),
                description: Some("Deny this operation while keeping the turn active.".to_string()),
                recommended: false,
            });
            opts.push(AgentWorkItemOption {
                id: "deny_and_stop".to_string(),
                label: "Deny & stop".to_string(),
                description: Some("Deny this operation and halt the active run.".to_string()),
                recommended: false,
            });
            opts
        }
        "worktree_merge_approval" | "commit_approval" => vec![
            AgentWorkItemOption {
                id: "approve_and_apply".to_string(),
                label: "Approve & Apply".to_string(),
                description: Some("Re-verify hygiene checks and apply locally without pushing.".to_string()),
                recommended: false,
            },
            AgentWorkItemOption {
                id: "discard".to_string(),
                label: "Reject & Discard".to_string(),
                description: Some("Reject these changes and leave the main branch untouched.".to_string()),
                recommended: false,
            },
        ],
        _ => Vec::new(),
    }
}

fn normalize_gate_kind(raw: &str) -> Result<String, String> {
    match raw.trim() {
        "live_tool_approval" | "worktree_merge_approval" | "commit_approval" => {
            Ok(raw.trim().to_string())
        }
        other => Err(format!("Unsupported approval gateKind: {other}")),
    }
}

/// Inserts or updates a deduplicated `Needs You` sensitive-approval work item in `items.json`.
/// Never emits notifications or remote events (call `upsert_sensitive_approval_work_item` in production).
pub fn upsert_sensitive_approval_work_item_at(
    root: &Path,
    req: SensitiveApprovalWorkItemRequest,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_at_with_options(root, req, false)
}

pub fn upsert_sensitive_approval_work_item_at_with_options(
    root: &Path,
    req: SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_at_with_gate_meta(
        root,
        req,
        allow_risky_commands_for_session,
        None,
    )
}

pub fn upsert_sensitive_approval_work_item_at_with_gate_meta(
    root: &Path,
    req: SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
    gate_meta: Option<&ApprovalGateDecisionMeta>,
) -> Result<Value, String> {
    let agent_id = validate_agent_id(&req.agent_id)?;
    let gate_kind = normalize_gate_kind(&req.gate_kind)?;
    let title = clamp_trimmed(&req.title, MAX_TITLE_CHARS);
    if title.is_empty() {
        return Err("title is required for sensitive approval work item.".to_string());
    }
    let options = gate_options_for_approval(&gate_kind, allow_risky_commands_for_session);
    let clean_thread = clamp_optional(req.linked_thread_id.as_deref().map(clean_tid), 128);
    let clean_req_id = clamp_optional(req.approval_request_id.as_deref(), 128);
    let clean_routine = clamp_optional(req.linked_routine_id.as_deref(), 128);
    let clean_branch = clamp_optional(req.worktree_branch.as_deref(), 160);
    let clean_wt_path = clamp_optional(req.worktree_path.as_deref(), 1024);
    let clean_deciding_layer = gate_meta
        .and_then(|m| clamp_optional(m.deciding_layer.as_deref(), 96));
    let clean_deciding_label = gate_meta
        .and_then(|m| clamp_optional(m.deciding_label.as_deref(), 160));
    let clean_decision_reason = gate_meta
        .and_then(|m| clamp_optional(m.decision_reason.as_deref(), 1024));
    let clean_provider_clamp_notice = gate_meta
        .and_then(|m| clamp_optional(m.provider_clamp_notice.as_deref(), 512));

    let mut clean_modules = Vec::new();
    for m in req.sensitive_modules {
        let trimmed = clamp_trimmed(&m, 96);
        if !trimmed.is_empty() && !clean_modules.iter().any(|x| x == &trimmed) {
            clean_modules.push(trimmed);
        }
    }
    let mut clean_paths = Vec::new();
    for p in req.target_paths {
        let trimmed = clamp_trimmed(&p, 512);
        if !trimmed.is_empty() && !clean_paths.iter().any(|x| x == &trimmed) {
            clean_paths.push(trimmed);
        }
    }

    let (item, summary, created) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let existing_idx = store.items.iter().position(|existing| {
            if matches!(existing.status.as_str(), "done" | "canceled") {
                return false;
            }
            if existing.gate_kind.as_deref() != Some(gate_kind.as_str()) {
                return false;
            }
            if gate_kind == "live_tool_approval" {
                clean_thread.is_some()
                    && clean_req_id.is_some()
                    && existing.linked_thread_id.as_deref().map(clean_tid) == clean_thread.as_deref()
                    && existing.approval_request_id == clean_req_id
            } else if clean_routine.is_some() && clean_branch.is_some() {
                existing.linked_routine_id == clean_routine
                    && existing.worktree_branch == clean_branch
            } else if clean_routine.is_some() {
                existing.linked_routine_id == clean_routine
            } else {
                false
            }
        });

        let (saved_item, created) = if let Some(idx) = existing_idx {
            let entry = &mut store.items[idx];
            entry.title = title;
            entry.description = clamp_optional(req.description.as_deref(), MAX_DESCRIPTION_CHARS);
            entry.status = "needs_you".to_string();
            entry.question = clamp_optional(req.question.as_deref(), MAX_QUESTION_CHARS);
            entry.options = options;
            entry.linked_thread_id = clean_thread;
            entry.approval_request_id = clean_req_id;
            entry.linked_routine_id = clean_routine;
            entry.sensitive_modules = clean_modules;
            entry.target_paths = clean_paths;
            entry.command_preview = clamp_optional(req.command_preview.as_deref(), 512);
            entry.diff_stat = clamp_optional(req.diff_stat.as_deref(), 512);
            entry.worktree_branch = clean_branch;
            entry.worktree_path = clean_wt_path;
            entry.deciding_layer = clean_deciding_layer;
            entry.deciding_label = clean_deciding_label;
            entry.decision_reason = clean_decision_reason;
            entry.provider_clamp_notice = clean_provider_clamp_notice;
            entry.snooze_until_unix_ms = None;
            entry.updated_at_unix_ms = now;
            entry.version += 1;
            (entry.clone(), false)
        } else {
            let new_item = AgentWorkItem {
                id: format!("item-{}", Uuid::new_v4().simple()),
                agent_id: agent_id.clone(),
                title,
                description: clamp_optional(req.description.as_deref(), MAX_DESCRIPTION_CHARS),
                status: "needs_you".to_string(),
                question: clamp_optional(req.question.as_deref(), MAX_QUESTION_CHARS),
                options,
                answer: None,
                selected_option_id: None,
                wait_note: None,
                linked_thread_id: clean_thread,
                linked_dispatch_id: None,
                external_url: None,
                snooze_until_unix_ms: None,
                gate_kind: Some(gate_kind),
                approval_request_id: clean_req_id,
                linked_routine_id: clean_routine,
                linked_campaign_id: None,
                sensitive_modules: clean_modules,
                target_paths: clean_paths,
                command_preview: clamp_optional(req.command_preview.as_deref(), 512),
                diff_stat: clamp_optional(req.diff_stat.as_deref(), 512),
                worktree_branch: clean_branch,
                worktree_path: clean_wt_path,
                deciding_layer: clean_deciding_layer,
                deciding_label: clean_deciding_label,
                decision_reason: clean_decision_reason,
                provider_clamp_notice: clean_provider_clamp_notice,
                version: 1,
                created_at_unix_ms: now,
                updated_at_unix_ms: now,
                answered_at_unix_ms: None,
            };
            store.items.insert(0, new_item.clone());
            if store.items.len() > MAX_ITEMS_PER_AGENT {
                store.items.truncate(MAX_ITEMS_PER_AGENT);
            }
            (new_item, true)
        };

        save_items_store_at(root, &agent_id, &store)?;
        let summary = compute_rail_summary(&store, now);
        (saved_item, summary, created)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "upserted": true,
        "created": created,
        "item": item,
        "summary": summary,
    }))
}

fn notify_sensitive_approval(item: &AgentWorkItem) {
    let agent_name = resolve_agent_display_name(&item.agent_id);
    let modules_label = if item.sensitive_modules.is_empty() {
        "Sensitive module".to_string()
    } else {
        item.sensitive_modules.join(", ")
    };
    let notif_title = format!("{agent_name} needs approval ({modules_label})");
    let body = item
        .question
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&item.title);
    let dedup_key = format!("sensitive_{}", item.id);

    let _ = crate::notifications::upsert_agent_proactive_notification(
        &dedup_key,
        &item.agent_id,
        &agent_name,
        "needsInput",
        &notif_title,
        body,
        true,
    );
    crate::remote::publish_remote_event(
        "agent.sensitive_approval_required",
        json!({
            "agentId": item.agent_id,
            "agentName": agent_name,
            "itemId": item.id,
            "title": item.title,
            "question": item.question,
            "gateKind": item.gate_kind,
            "approvalRequestId": item.approval_request_id,
            "linkedThreadId": item.linked_thread_id,
            "linkedRoutineId": item.linked_routine_id,
            "sensitiveModules": item.sensitive_modules,
            "targetPaths": item.target_paths,
            "commandPreview": item.command_preview,
            "diffStat": item.diff_stat,
            "worktreeBranch": item.worktree_branch,
            "decidingLayer": item.deciding_layer,
            "decidingLabel": item.deciding_label,
            "decisionReason": item.decision_reason,
            "providerClampNotice": item.provider_clamp_notice,
            "waitingForInput": true,
        }),
    );
}

/// Production wrapper that upserts a sensitive-approval work item and emits proactive
/// notifications + remote events strictly outside `items_lock()` and `threads()`.
pub fn upsert_sensitive_approval_work_item(
    req: SensitiveApprovalWorkItemRequest,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_with_options(req, false)
}

pub fn upsert_sensitive_approval_work_item_with_options(
    req: SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
) -> Result<Value, String> {
    upsert_sensitive_approval_work_item_with_gate_meta(
        req,
        allow_risky_commands_for_session,
        None,
    )
}

pub fn upsert_sensitive_approval_work_item_with_gate_meta(
    req: SensitiveApprovalWorkItemRequest,
    allow_risky_commands_for_session: bool,
    gate_meta: Option<&ApprovalGateDecisionMeta>,
) -> Result<Value, String> {
    let root = crate::agent_mind::agents_root();
    let result = upsert_sensitive_approval_work_item_at_with_gate_meta(
        &root,
        req,
        allow_risky_commands_for_session,
        gate_meta,
    )?;
    if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
        if item.status == "needs_you" {
            notify_sensitive_approval(&item);
        }
    }
    Ok(result)
}

/// Transitions active `live_tool_approval` items for `(agent_id, thread_id)` to `"canceled"`
/// when a turn settles or is canceled so stale approval dots never linger in the rail.
pub fn cancel_orphaned_approval_items_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
    approval_request_id: Option<&str>,
) -> Result<usize, String> {
    let safe_id = validate_agent_id(agent_id)?;
    let target_tid = clean_tid(thread_id);
    if target_tid.is_empty() {
        return Ok(0);
    }
    let target_req = approval_request_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let (canceled_count, summary) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &safe_id);
        if store.items.is_empty() {
            return Ok(0);
        }
        let now = now_ms();
        let mut count = 0usize;
        for item in &mut store.items {
            if item.gate_kind.as_deref() != Some("live_tool_approval") {
                continue;
            }
            if !matches!(item.status.as_str(), "needs_you" | "waiting") {
                continue;
            }
            if item.linked_thread_id.as_deref().map(clean_tid) != Some(target_tid) {
                continue;
            }
            if let Some(req_id) = target_req {
                if item.approval_request_id.as_deref() != Some(req_id) {
                    continue;
                }
            }
            item.status = "canceled".to_string();
            item.snooze_until_unix_ms = None;
            item.updated_at_unix_ms = now;
            item.version += 1;
            count += 1;
        }
        if count == 0 {
            return Ok(0);
        }
        save_items_store_at(root, &safe_id, &store)?;
        (count, compute_rail_summary(&store, now))
    };
    emit_agent_items_changed(&safe_id, &summary);
    Ok(canceled_count)
}

pub fn cancel_orphaned_approval_items(
    agent_id: &str,
    thread_id: &str,
    approval_request_id: Option<&str>,
) -> Result<usize, String> {
    let root = crate::agent_mind::agents_root();
    cancel_orphaned_approval_items_at(&root, agent_id, thread_id, approval_request_id)
}

#[derive(Debug, Default)]
struct GateExecutionOutcome {
    next_status: Option<String>,
    live_decision: Option<crate::chat::ApprovalDecision>,
    merge_sha: Option<String>,
    commit_sha: Option<String>,
    campaign_started: bool,
}

fn resolve_campaign_launch_action(option_id: Option<&str>, answer: &str) -> &'static str {
    match option_id.map(str::trim) {
        Some("approve_and_start") => return "approve_and_start",
        Some("keep_draft") => return "keep_draft",
        Some("discard") => return "discard",
        _ => {}
    }
    let low = answer.trim().to_ascii_lowercase();
    if low == "no"
        || low.contains("descart")
        || low.contains("discard")
        || low.contains("cancel")
        || low.contains("rechaz")
        || low.contains("reject")
    {
        "discard"
    } else if low.contains("borrador") || low.contains("draft") || low.contains("keep") {
        "keep_draft"
    } else {
        "approve_and_start"
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ApplyOrDiscard {
    Apply,
    Discard,
}

fn structured_gate_error(code: &str, message: &str) -> String {
    json!({
        "code": code,
        "message": message,
    })
    .to_string()
}

pub fn resolve_live_tool_approval_decision(
    selected_option_id: Option<&str>,
    _answer: Option<&str>,
) -> crate::chat::ApprovalDecision {
    match selected_option_id
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("allow_once" | "allowonce" | "approve_once") => crate::chat::ApprovalDecision::AllowOnce,
        Some(
            "allow_risky_commands"
            | "allowriskycommands"
            | "allow_risky_commands_for_session"
            | "allowriskycommandsforsession"
            | "allow_all_commands",
        ) => crate::chat::ApprovalDecision::AllowRiskyCommandsForSession,
        Some("deny_and_stop" | "denyandstop") => crate::chat::ApprovalDecision::DenyAndStop,
        // Fail closed on deny or any ambiguous free-text response.
        _ => crate::chat::ApprovalDecision::Deny,
    }
}

fn resolve_apply_or_discard_action(
    option_id: Option<&str>,
    option_known: bool,
) -> Result<ApplyOrDiscard, String> {
    if !option_known {
        return Err(structured_gate_error(
            "invalid_gate_option",
            "Explicit optionId ('approve_and_apply' or 'discard') is required for merge/commit approval gates.",
        ));
    }
    match option_id.map(str::trim) {
        Some("approve_and_apply") => Ok(ApplyOrDiscard::Apply),
        Some("discard") => Ok(ApplyOrDiscard::Discard),
        _ => Err(structured_gate_error(
            "invalid_gate_option",
            "Explicit optionId ('approve_and_apply' or 'discard') is required.",
        )),
    }
}

fn repo_root_from_worktree_path(wt_path: &str) -> Option<PathBuf> {
    let p = Path::new(wt_path.trim());
    let mut cur = Some(p);
    while let Some(dir) = cur {
        if dir.file_name().and_then(|n| n.to_str()) == Some("worktrees") {
            if let Some(kite_dir) = dir.parent() {
                if kite_dir.file_name().and_then(|n| n.to_str()) == Some(".kite") {
                    if let Some(root) = kite_dir.parent() {
                        return Some(root.to_path_buf());
                    }
                }
            }
        }
        cur = dir.parent();
    }
    None
}

fn resolve_repo_root_for_gate(item: &AgentWorkItem, req: &Value) -> Result<PathBuf, String> {
    if let Some(raw) = get_field(req, "repoRoot", "repo_root")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let p = PathBuf::from(raw);
        if p.join(".git").exists() {
            return Ok(p);
        }
        return Err(structured_gate_error(
            "invalid_repo_root",
            &format!("Repository root '{raw}' does not contain .git."),
        ));
    }

    if let Some(wt_path) = item.worktree_path.as_deref() {
        if let Some(root) = repo_root_from_worktree_path(wt_path) {
            if root.join(".git").exists() {
                return Ok(root);
            }
        }
    }

    if !cfg!(test) {
        if let Some(raw_tid) = item.linked_thread_id.as_deref() {
            let tid = clean_tid(raw_tid);
            let ws_path = crate::persist::threads()
                .lock()
                .ok()
                .and_then(|list| {
                    list.iter()
                        .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))
                        .and_then(|t| {
                            t.get("workingDirectory")
                                .and_then(Value::as_str)
                                .map(str::to_string)
                                .or_else(|| {
                                    t.get("workspaceId")
                                        .and_then(Value::as_str)
                                        .and_then(crate::persist::workspace_path)
                                })
                        })
                });
            if let Some(ws) = ws_path {
                let p = PathBuf::from(ws);
                if p.join(".git").exists() {
                    return Ok(p);
                }
            }
        }
        for root in crate::agents::resolve_agent_authorized_roots(Some(&item.agent_id), None) {
            if root.join(".git").exists() {
                return Ok(root);
            }
        }
    }

    Err(structured_gate_error(
        "repo_root_not_found",
        "Could not resolve git repository root for approval gate.",
    ))
}

fn run_clean_room_audit_if_present(dir: &Path) -> Result<(), String> {
    let script = dir.join(".kite").join("sanitizer").join("audit-references.mjs");
    if !script.is_file() {
        return Ok(());
    }
    let out = crate::hidden_exec::hidden_command("node")
        .current_dir(dir)
        .args([".kite/sanitizer/audit-references.mjs", "--check"])
        .output()
        .map_err(|e| format!("Failed to execute clean-room reference audit: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(format!("Clean-room reference audit failed: {detail}"));
    }
    Ok(())
}

fn validate_routine_branch_name(branch_name: &str) -> Result<(), String> {
    let trimmed = branch_name.trim();
    if !(trimmed.starts_with("auto/routine-") || trimmed.starts_with("auto/daily-")) {
        return Err(format!("Unsupported branch name '{trimmed}'."));
    }
    if trimmed.len() > 160
        || trimmed.contains("..")
        || trimmed.contains("//")
        || trimmed.ends_with('/')
        || trimmed.ends_with(".lock")
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_'))
    {
        return Err(format!("Unsafe branch name '{trimmed}'."));
    }
    Ok(())
}

fn merge_isolated_branch_checked(repo_root: &Path, branch_name: &str) -> Result<String, String> {
    if branch_name.starts_with("auto/evolve-") {
        return crate::chat::subagents::merge_campaign_branch_into_current(repo_root, branch_name);
    }
    if branch_name.starts_with("auto/routine-") || branch_name.starts_with("auto/daily-") {
        validate_routine_branch_name(branch_name)?;
        let status_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["status", "--porcelain"])
            .output()
            .map_err(|e| format!("Failed to check git status: {e}"))?;
        if !status_out.status.success() {
            return Err("Failed to inspect repository status before merge.".to_string());
        }
        let dirty_lines: Vec<String> = String::from_utf8_lossy(&status_out.stdout)
            .lines()
            .filter(|l| l.len() > 3)
            .map(|l| l[3..].trim().replace('\\', "/"))
            .collect();
        if !dirty_lines.is_empty() {
            let range = format!("HEAD...{branch_name}");
            let diff_out = crate::hidden_exec::hidden_command("git")
                .current_dir(repo_root)
                .args(["diff", "--name-only", &range])
                .output()
                .map_err(|e| format!("Failed to inspect branch diff: {e}"))?;
            if !diff_out.status.success() {
                return Err(format!("Could not inspect branch diff for '{branch_name}'."));
            }
            let touched: Vec<String> = String::from_utf8_lossy(&diff_out.stdout)
                .lines()
                .map(|l| l.trim().replace('\\', "/"))
                .filter(|l| !l.is_empty())
                .collect();
            let conflicts: Vec<&str> = dirty_lines
                .iter()
                .filter(|p| touched.iter().any(|t| t == *p))
                .map(String::as_str)
                .collect();
            if !conflicts.is_empty() {
                return Err(format!(
                    "Main workspace has uncommitted edits colliding with '{branch_name}': {}",
                    conflicts.join(", ")
                ));
            }
        }
        let merge_msg = format!("merge(routine): accept {branch_name}");
        let merge_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["merge", "--no-ff", branch_name, "-m", &merge_msg])
            .output()
            .map_err(|e| format!("Failed to run git merge: {e}"))?;
        if !merge_out.status.success() {
            let _ = crate::hidden_exec::hidden_command("git")
                .current_dir(repo_root)
                .args(["merge", "--abort"])
                .output();
            let stderr = String::from_utf8_lossy(&merge_out.stderr).trim().to_string();
            let stdout = String::from_utf8_lossy(&merge_out.stdout).trim().to_string();
            let detail = if stderr.is_empty() { stdout } else { stderr };
            return Err(format!("Local merge failed for '{branch_name}': {detail}"));
        }
        let sha_out = crate::hidden_exec::hidden_command("git")
            .current_dir(repo_root)
            .args(["rev-parse", "HEAD"])
            .output()
            .map_err(|e| format!("Failed to resolve HEAD SHA: {e}"))?;
        return Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string());
    }

    crate::chat::subagents::merge_campaign_branch_into_current(repo_root, branch_name)
}

fn delete_isolated_branch_checked(repo_root: &Path, branch_name: &str) -> Result<(), String> {
    if branch_name.starts_with("auto/evolve-") {
        return crate::chat::subagents::delete_campaign_branch(repo_root, branch_name);
    }
    validate_routine_branch_name(branch_name)?;
    let out = crate::hidden_exec::hidden_command("git")
        .current_dir(repo_root)
        .args(["branch", "-D", branch_name])
        .output()
        .map_err(|e| format!("Failed to delete branch '{branch_name}': {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            format!("Failed to delete local branch '{branch_name}'.")
        } else {
            stderr
        });
    }
    Ok(())
}

fn execute_worktree_merge_approval(
    item: &AgentWorkItem,
    req: &Value,
) -> Result<Option<String>, String> {
    let repo_root = resolve_repo_root_for_gate(item, req)?;
    let audit_dir = item
        .worktree_path
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
        .unwrap_or_else(|| repo_root.clone());
    run_clean_room_audit_if_present(&audit_dir)
        .map_err(|e| structured_gate_error("clean_room_audit_failed", &e))?;

    let merge_sha = if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(
            merge_isolated_branch_checked(&repo_root, branch)
                .map_err(|e| structured_gate_error("worktree_merge_failed", &e))?,
        )
    } else {
        None
    };

    if let Some(wt_path) = item
        .worktree_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::chat::subagents::remove_campaign_worktree(&repo_root, Path::new(wt_path), false)
            .map_err(|e| structured_gate_error("worktree_cleanup_failed", &e))?;
    }
    if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        delete_isolated_branch_checked(&repo_root, branch)
            .map_err(|e| structured_gate_error("branch_cleanup_failed", &e))?;
    }

    Ok(merge_sha)
}

fn execute_worktree_discard(item: &AgentWorkItem, req: &Value) -> Result<(), String> {
    let repo_root = resolve_repo_root_for_gate(item, req)?;
    if let Some(wt_path) = item
        .worktree_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        crate::chat::subagents::remove_campaign_worktree(&repo_root, Path::new(wt_path), true)
            .map_err(|e| structured_gate_error("worktree_cleanup_failed", &e))?;
    }
    if let Some(branch) = item
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        delete_isolated_branch_checked(&repo_root, branch)
            .map_err(|e| structured_gate_error("branch_cleanup_failed", &e))?;
    }
    Ok(())
}

fn validate_commit_target_paths(paths: &[String]) -> Result<Vec<String>, String> {
    if paths.is_empty() {
        return Err("targetPaths must be non-empty for commit_approval.".to_string());
    }
    let mut validated = Vec::new();
    for raw in paths {
        let norm = raw.trim().replace('\\', "/");
        let clean = norm.strip_prefix("./").unwrap_or(&norm).trim();
        if clean.is_empty() {
            continue;
        }
        let bytes = clean.as_bytes();
        let has_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
        if clean.starts_with('/') || has_drive || clean.split('/').any(|s| s == "..") {
            return Err(format!("Unsafe target path '{clean}' is not repository-relative."));
        }
        let segments: Vec<&str> = clean.split('/').collect();
        if segments.iter().any(|s| *s == ".kite" || *s == ".codegraph") {
            return Err(format!("Forbidden internal path '{clean}' cannot be committed."));
        }
        let basename = segments.last().copied().unwrap_or("");
        if basename.starts_with(".env") {
            return Err(format!("Forbidden environment file '{clean}' cannot be committed."));
        }
        if !validated.iter().any(|x| x == clean) {
            validated.push(clean.to_string());
        }
    }
    if validated.is_empty() {
        return Err("targetPaths must contain at least one valid repository path.".to_string());
    }
    Ok(validated)
}

fn diff_contains_secrets(diff_text: &str) -> bool {
    for line in diff_text.lines() {
        if line.starts_with("+++") || !line.starts_with('+') {
            continue;
        }
        let added = &line[1..];
        if crate::agent_mind::learning::contains_sensitive_token(added) {
            return true;
        }
        let upper = added.to_ascii_uppercase();
        if upper.contains("-----BEGIN ") && upper.contains("PRIVATE KEY") {
            return true;
        }
    }
    false
}

fn sanitize_conventional_commit_subject(raw: &str) -> String {
    let first_line = raw
        .lines()
        .map(str::trim)
        .find(|line| {
            !line.is_empty()
                && !line.to_ascii_lowercase().starts_with("co-authored-by:")
                && !line.to_ascii_lowercase().starts_with("generated by")
        })
        .unwrap_or("update verified workspace changes");
    let clipped: String = first_line.chars().take(120).collect();
    let lower = clipped.to_ascii_lowercase();
    let has_prefix = [
        "feat:", "feat(", "fix:", "fix(", "chore:", "chore(", "docs:", "docs(", "refactor:",
        "refactor(", "test:", "test(", "build:", "build(", "ci:", "ci(", "perf:", "perf(",
        "style:", "style(",
    ]
    .iter()
    .any(|p| lower.starts_with(p));
    if has_prefix {
        clipped
    } else {
        format!("chore(agent): {clipped}")
    }
}

fn execute_commit_approval(
    item: &AgentWorkItem,
    req: &Value,
    answer_hint: Option<&str>,
) -> Result<String, String> {
    let paths = validate_commit_target_paths(&item.target_paths)
        .map_err(|e| structured_gate_error("invalid_commit_paths", &e))?;
    let repo_root = resolve_repo_root_for_gate(item, req)?;

    run_clean_room_audit_if_present(&repo_root)
        .map_err(|e| structured_gate_error("clean_room_audit_failed", &e))?;

    let mut add_args = vec!["add", "--"];
    for p in &paths {
        add_args.push(p.as_str());
    }
    let add_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&add_args)
        .output()
        .map_err(|e| structured_gate_error("git_add_failed", &format!("git add failed: {e}")))?;
    if !add_out.status.success() {
        let stderr = String::from_utf8_lossy(&add_out.stderr).trim().to_string();
        return Err(structured_gate_error(
            "git_add_failed",
            &format!("git add failed: {stderr}"),
        ));
    }

    let mut diff_args = vec!["diff", "--cached", "--"];
    for p in &paths {
        diff_args.push(p.as_str());
    }
    let diff_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&diff_args)
        .output()
        .map_err(|e| structured_gate_error("git_diff_failed", &format!("git diff failed: {e}")))?;
    let diff_text = String::from_utf8_lossy(&diff_out.stdout);
    if diff_text.trim().is_empty() {
        return Err(structured_gate_error(
            "empty_staged_diff",
            "No staged changes found for targetPaths.",
        ));
    }
    if diff_contains_secrets(&diff_text) {
        let mut reset_args = vec!["reset", "HEAD", "--"];
        for p in &paths {
            reset_args.push(p.as_str());
        }
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo_root)
            .args(&reset_args)
            .output();
        return Err(structured_gate_error(
            "secret_detected",
            "Secret or credential pattern detected in staged diff; commit aborted.",
        ));
    }

    let subject_source = get_field(req, "commitMessage", "commit_message")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            answer_hint
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("Approve & Apply"))
        })
        .unwrap_or(&item.title);
    let commit_subject = sanitize_conventional_commit_subject(subject_source);

    let mut commit_args = vec!["commit", "-m", commit_subject.as_str(), "--"];
    for p in &paths {
        commit_args.push(p.as_str());
    }
    let commit_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(&commit_args)
        .output()
        .map_err(|e| {
            structured_gate_error("git_commit_failed", &format!("git commit failed: {e}"))
        })?;
    if !commit_out.status.success() {
        let stderr = String::from_utf8_lossy(&commit_out.stderr).trim().to_string();
        let stdout = String::from_utf8_lossy(&commit_out.stdout).trim().to_string();
        let detail = if stderr.is_empty() { stdout } else { stderr };
        return Err(structured_gate_error(
            "git_commit_failed",
            &format!("git commit failed: {detail}"),
        ));
    }

    let sha_out = crate::hidden_exec::hidden_command("git")
        .current_dir(&repo_root)
        .args(["rev-parse", "HEAD"])
        .output()
        .map_err(|e| structured_gate_error("git_sha_failed", &format!("rev-parse failed: {e}")))?;
    Ok(String::from_utf8_lossy(&sha_out.stdout).trim().to_string())
}

#[tauri::command]
pub fn delete_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    delete_agent_work_item_at(&root, &req)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-agent-items-test-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn work_item_lifecycle_and_option_answer_transitions_to_working() {
        let root = temp_root();
        let created = create_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-1",
                "title": "Choose deployment target",
                "status": "needs_you",
                "question": "Which region should we deploy to?",
                "options": [
                    { "id": "us", "label": "US East", "description": "Lowest latency", "recommended": true },
                    { "id": "eu", "label": "EU West", "recommended": false }
                ],
                "linkedThreadId": "thread-42"
            }),
        )
        .unwrap();

        let item_id = created["item"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["item"]["version"], 1);
        assert_eq!(created["summary"]["needsYouCount"], 1);

        let answered = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-1",
                "itemId": item_id,
                "expectedVersion": 1,
                "optionId": "us"
            }),
        )
        .unwrap();

        assert_eq!(answered["answered"], true);
        assert_eq!(answered["item"]["status"], "working");
        assert_eq!(answered["item"]["answer"], "US East");
        assert_eq!(answered["item"]["selectedOptionId"], "us");
        assert_eq!(answered["item"]["version"], 2);
        assert_eq!(answered["summary"]["needsYouCount"], 0);
        assert_eq!(answered["summary"]["workingCount"], 1);

        let listed = list_agent_work_items_at(&root, &json!({ "agentId": "agent-1" })).unwrap();
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);

        let deleted = delete_agent_work_item_at(
            &root,
            &json!({ "agentId": "agent-1", "itemId": item_id }),
        )
        .unwrap();
        assert_eq!(deleted["deleted"], true);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn enforces_optimistic_concurrency_with_version_conflict() {
        let root = temp_root();
        let created = create_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-2",
                "title": "Review migration",
                "status": "needs_you",
                "question": "Approve schema change?"
            }),
        )
        .unwrap();
        let item_id = created["item"]["id"].as_str().unwrap().to_string();

        let updated = update_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-2",
                "itemId": item_id,
                "expectedVersion": 1,
                "waitNote": "Checking index size"
            }),
        )
        .unwrap();
        assert_eq!(updated["item"]["version"], 2);

        let stale_update = update_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-2",
                "itemId": item_id,
                "expectedVersion": 1,
                "status": "done"
            }),
        )
        .unwrap_err();
        let parsed_err: Value = serde_json::from_str(&stale_update).unwrap();
        assert_eq!(parsed_err["code"], "version_conflict");
        assert_eq!(parsed_err["expectedVersion"], 1);
        assert_eq!(parsed_err["currentVersion"], 2);

        let stale_answer = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-2",
                "itemId": item_id,
                "expectedVersion": 1,
                "answer": "Approved"
            }),
        )
        .unwrap_err();
        let parsed_ans_err: Value = serde_json::from_str(&stale_answer).unwrap();
        assert_eq!(parsed_ans_err["code"], "version_conflict");

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn excludes_snoozed_items_from_needs_you_rail_summary() {
        let root = temp_root();
        let future_ms = now_ms() + 3_600_000;
        let past_ms = now_ms() - 60_000;

        create_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-3",
                "title": "Snoozed decision",
                "status": "needs_you",
                "snoozeUntilUnixMs": future_ms
            }),
        )
        .unwrap();

        create_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-3",
                "title": "Expired snooze decision",
                "status": "needs_you",
                "snoozeUntilUnixMs": past_ms
            }),
        )
        .unwrap();

        let summary = agent_items_rail_summary_at(&root, "agent-3", now_ms());
        assert_eq!(summary.needs_you_count, 1);
        assert_eq!(summary.snoozed_count, 1);
        assert_eq!(summary.active_item_count, 2);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn accepts_snake_case_keys_and_formats_answer_resume_prompt() {
        let root = temp_root();
        let created = create_agent_work_item_at(
            &root,
            &json!({
                "agent_id": "agent-snake",
                "title": "Approve deploy window",
                "status": "needs_you",
                "question": "Deploy at 18:00 UTC?",
                "options": [
                    { "id": "ship", "label": "Ship at 18:00", "recommended": true }
                ],
                "wait_note": "Waiting on sign-off",
                "linked_thread_id": "thr-snake-1",
                "linked_dispatch_id": "disp-1",
                "external_url": "https://example.com/pr/1"
            }),
        )
        .unwrap();

        let item_id = created["item"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["item"]["waitNote"], "Waiting on sign-off");
        assert_eq!(created["item"]["linkedThreadId"], "thr-snake-1");
        assert_eq!(created["item"]["linkedDispatchId"], "disp-1");
        assert_eq!(created["item"]["externalUrl"], "https://example.com/pr/1");

        let updated = update_agent_work_item_at(
            &root,
            &json!({
                "agent_id": "agent-snake",
                "item_id": item_id,
                "expected_version": 1,
                "wait_note": "Updated note",
                "snooze_until_unix_ms": null
            }),
        )
        .unwrap();
        assert_eq!(updated["item"]["version"], 2);
        assert_eq!(updated["item"]["waitNote"], "Updated note");

        let answered = answer_agent_work_item_at(
            &root,
            &json!({
                "agent_id": "agent-snake",
                "item_id": item_id,
                "expected_version": 2,
                "option_id": "ship",
                "resume_thread": false
            }),
        )
        .unwrap();
        assert_eq!(answered["answered"], true);
        assert_eq!(answered["item"]["selectedOptionId"], "ship");
        assert_eq!(answered["item"]["answer"], "Ship at 18:00");

        let item: AgentWorkItem = serde_json::from_value(answered["item"].clone()).unwrap();
        let prompt = build_answer_resume_prompt(&item);
        assert!(prompt.contains("Approve deploy window"));
        assert!(prompt.contains("Deploy at 18:00 UTC?"));
        assert!(prompt.contains("Ship at 18:00"));
        assert!(prompt.contains(&item.id));

        let listed = list_agent_work_items_at(&root, &json!({ "agent_id": "agent-snake" })).unwrap();
        assert_eq!(listed["items"].as_array().unwrap().len(), 1);

        let deleted = delete_agent_work_item_at(
            &root,
            &json!({ "agent_id": "agent-snake", "item_id": item_id }),
        )
        .unwrap();
        assert_eq!(deleted["deleted"], true);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn update_reports_became_needs_you_only_on_transition() {
        let root = temp_root();
        let created = create_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-ny",
                "title": "Check API schema",
                "status": "working"
            }),
        )
        .unwrap();
        let item_id = created["item"]["id"].as_str().unwrap();

        let same_status = update_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-ny",
                "itemId": item_id,
                "status": "working"
            }),
        )
        .unwrap();
        assert_eq!(same_status["becameNeedsYou"], json!(false));

        let transitioned = update_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-ny",
                "itemId": item_id,
                "status": "needs_you",
                "question": "Proceed with v2?"
            }),
        )
        .unwrap();
        assert_eq!(transitioned["becameNeedsYou"], json!(true));

        let still_needs_you = update_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-ny",
                "itemId": item_id,
                "status": "needs_you"
            }),
        )
        .unwrap();
        assert_eq!(still_needs_you["becameNeedsYou"], json!(false));

        let _ = fs::remove_dir_all(&root);
    }

    fn init_temp_git_repo() -> PathBuf {
        let dir = temp_root();
        let run = |args: &[&str]| {
            let out = crate::hidden_exec::hidden_command("git")
                .current_dir(&dir)
                .args(args)
                .output()
                .expect("git exec");
            assert!(
                out.status.success(),
                "git {:?} failed: {}",
                args,
                String::from_utf8_lossy(&out.stderr)
            );
        };
        run(&["init"]);
        run(&["config", "user.name", "Kite Test"]);
        run(&["config", "user.email", "kite@example.com"]);
        fs::write(dir.join("README.md"), "# Base\n").unwrap();
        run(&["add", "--", "README.md"]);
        run(&["commit", "-m", "chore: initial commit"]);
        dir
    }

    #[test]
    fn sensitive_approval_upsert_dedups_rail_summary_and_orphan_cancel() {
        let root = temp_root();
        let first = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-sec".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Swarm edit".to_string(),
                description: Some("Edit swarm/state.rs".to_string()),
                question: Some("Allow Swarm modification?".to_string()),
                linked_thread_id: Some("thread:thr-1".to_string()),
                approval_request_id: Some("req-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Swarm".to_string(), "Chat".to_string()],
                target_paths: vec!["src-tauri/src/chat/swarm/state.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        assert_eq!(first["created"], true);
        let first_id = first["item"]["id"].as_str().unwrap().to_string();
        assert_eq!(first["summary"]["sensitiveApprovalCount"], 1);
        assert_eq!(
            first["summary"]["sensitiveModules"],
            json!(["Swarm", "Chat"])
        );
        assert_eq!(
            first["item"]["options"]
                .as_array()
                .unwrap()
                .iter()
                .map(|o| o["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["allow_once", "deny", "deny_and_stop"]
        );

        // Repeat upsert with same (linked_thread_id, approval_request_id) updates in place.
        let second = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-sec".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Swarm edit (updated)".to_string(),
                description: None,
                question: Some("Updated question?".to_string()),
                linked_thread_id: Some("thr-1".to_string()),
                approval_request_id: Some("req-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Swarm".to_string()],
                target_paths: vec!["src-tauri/src/chat/swarm/state.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        assert_eq!(second["created"], false);
        assert_eq!(second["item"]["id"], first_id);
        assert_eq!(second["item"]["version"], 2);

        let canceled =
            cancel_orphaned_approval_items_at(&root, "agent-sec", "thread:thr-1", None).unwrap();
        assert_eq!(canceled, 1);

        let summary = agent_items_rail_summary_at(&root, "agent-sec", now_ms());
        assert_eq!(summary.needs_you_count, 0);
        assert_eq!(summary.sensitive_approval_count, 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn live_tool_approval_resolution_fails_closed_and_sets_expected_status() {
        let root = temp_root();
        let created = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-live".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Chat edit".to_string(),
                description: None,
                question: Some("Approve?".to_string()),
                linked_thread_id: Some("thr-live-1".to_string()),
                approval_request_id: Some("req-live-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Chat".to_string()],
                target_paths: vec!["src-tauri/src/chat/mod.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        let id1 = created["item"]["id"].as_str().unwrap().to_string();

        // Ambiguous text answer fails closed to Deny and marks done.
        let ambig = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-live",
                "itemId": id1,
                "expectedVersion": 1,
                "answer": "looks fine I guess"
            }),
        )
        .unwrap();
        assert_eq!(ambig["item"]["status"], "done");
        assert_eq!(
            resolve_live_tool_approval_decision(
                ambig["item"]["selectedOptionId"].as_str(),
                ambig["item"]["answer"].as_str(),
            ),
            crate::chat::ApprovalDecision::Deny
        );

        let created2 = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-live".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve Swarm stop".to_string(),
                description: None,
                question: Some("Approve?".to_string()),
                linked_thread_id: Some("thr-live-2".to_string()),
                approval_request_id: Some("req-live-2".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Swarm".to_string()],
                target_paths: vec!["src-tauri/src/chat/swarm/mod.rs".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        let id2 = created2["item"]["id"].as_str().unwrap().to_string();

        let stopped = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-live",
                "itemId": id2,
                "expectedVersion": 1,
                "optionId": "deny_and_stop"
            }),
        )
        .unwrap();
        assert_eq!(stopped["item"]["status"], "canceled");
        assert_eq!(
            resolve_live_tool_approval_decision(
                stopped["item"]["selectedOptionId"].as_str(),
                stopped["item"]["answer"].as_str(),
            ),
            crate::chat::ApprovalDecision::DenyAndStop
        );

        let created3 = upsert_sensitive_approval_work_item_at_with_options(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-live".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approve .env command".to_string(),
                description: None,
                question: Some("Allow bash on .env?".to_string()),
                linked_thread_id: Some("thr-live-3".to_string()),
                approval_request_id: Some("req-live-3".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec!["Sensitive Paths".to_string()],
                target_paths: vec![".env".to_string()],
                command_preview: Some("cat .env".to_string()),
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
            true,
        )
        .unwrap();
        assert_eq!(
            created3["item"]["options"]
                .as_array()
                .unwrap()
                .iter()
                .map(|o| o["id"].as_str().unwrap())
                .collect::<Vec<_>>(),
            vec!["allow_once", "allow_risky_commands", "deny", "deny_and_stop"]
        );
        assert_eq!(
            resolve_live_tool_approval_decision(Some("allow_risky_commands"), None),
            crate::chat::ApprovalDecision::AllowRiskyCommandsForSession
        );

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn worktree_merge_approval_merges_preserves_on_failure_and_discards_cleanly() {
        let root = temp_root();
        let repo = init_temp_git_repo();
        let branch = "auto/evolve-test-merge";
        let wt = crate::chat::subagents::provision_campaign_worktree(&repo, branch, "merge-ok").unwrap();
        fs::write(wt.join("docs_note.md"), "safe change\n").unwrap();
        let git_wt = |args: &[&str]| {
            let out = crate::hidden_exec::hidden_command("git")
                .current_dir(&wt)
                .args(args)
                .output()
                .unwrap();
            assert!(out.status.success());
        };
        git_wt(&["add", "--", "docs_note.md"]);
        git_wt(&["commit", "-m", "docs: add note"]);

        // Seed dirty collision in main repo to verify failed merge NEVER deletes worktree!
        fs::write(repo.join("docs_note.md"), "conflicting local edit\n").unwrap();

        let item = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-wt".to_string(),
                gate_kind: "worktree_merge_approval".to_string(),
                title: "Merge routine worktree".to_string(),
                description: None,
                question: Some("Merge branch?".to_string()),
                linked_thread_id: None,
                approval_request_id: None,
                linked_routine_id: Some("rout-1".to_string()),
                sensitive_modules: vec!["Swarm".to_string()],
                target_paths: vec!["docs_note.md".to_string()],
                command_preview: None,
                diff_stat: Some("1 file changed".to_string()),
                worktree_branch: Some(branch.to_string()),
                worktree_path: Some(wt.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        let item_id = item["item"]["id"].as_str().unwrap().to_string();

        let failed = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-wt",
                "itemId": item_id,
                "expectedVersion": 1,
                "optionId": "approve_and_apply",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap_err();
        assert!(failed.contains("worktree_merge_failed"), "got: {failed}");
        assert!(wt.exists(), "worktree must NEVER be removed when merge fails");

        // Remove colliding file in main repo, then approve_and_apply succeeds.
        fs::remove_file(repo.join("docs_note.md")).unwrap();
        let merged = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-wt",
                "itemId": item_id,
                "expectedVersion": 1,
                "optionId": "approve_and_apply",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap();
        assert_eq!(merged["item"]["status"], "done");
        assert!(merged["mergeSha"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(repo.join("docs_note.md").is_file());
        assert!(!wt.exists(), "worktree cleaned up after successful merge");

        // Now verify discard path removes worktree + branch without touching main tree.
        let branch_discard = "auto/evolve-test-discard";
        let wt_discard =
            crate::chat::subagents::provision_campaign_worktree(&repo, branch_discard, "discard-ok")
                .unwrap();
        fs::write(wt_discard.join("discard_only.md"), "discard me\n").unwrap();
        let discard_item = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-wt".to_string(),
                gate_kind: "worktree_merge_approval".to_string(),
                title: "Discard routine worktree".to_string(),
                description: None,
                question: Some("Merge or discard?".to_string()),
                linked_thread_id: None,
                approval_request_id: None,
                linked_routine_id: Some("rout-2".to_string()),
                sensitive_modules: vec!["Chat".to_string()],
                target_paths: vec!["discard_only.md".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: Some(branch_discard.to_string()),
                worktree_path: Some(wt_discard.to_string_lossy().to_string()),
            },
        )
        .unwrap();
        let discard_id = discard_item["item"]["id"].as_str().unwrap().to_string();
        let discarded = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-wt",
                "itemId": discard_id,
                "expectedVersion": 1,
                "optionId": "discard",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap();
        assert_eq!(discarded["item"]["status"], "canceled");
        assert!(!wt_discard.exists());
        assert!(!repo.join("discard_only.md").exists());

        let _ = fs::remove_dir_all(&repo);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn commit_approval_enforces_explicit_paths_blocks_secrets_and_commits_cleanly() {
        let root = temp_root();
        let repo = init_temp_git_repo();
        fs::write(repo.join("safe_doc.md"), "clean documentation\n").unwrap();
        fs::write(repo.join("unrelated.txt"), "do not commit me\n").unwrap();
        fs::write(repo.join(".env.local"), "SECRET_KEY=sk-test1234567890\n").unwrap();

        // 1. Forbidden `.env.local` path must be rejected before staging.
        let bad_env = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-commit".to_string(),
                gate_kind: "commit_approval".to_string(),
                title: "Commit env file".to_string(),
                description: None,
                question: Some("Commit?".to_string()),
                linked_thread_id: None,
                approval_request_id: None,
                linked_routine_id: Some("rout-c1".to_string()),
                sensitive_modules: vec!["Sensitive Paths".to_string()],
                target_paths: vec![".env.local".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        let bad_err = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-commit",
                "itemId": bad_env["item"]["id"],
                "expectedVersion": 1,
                "optionId": "approve_and_apply",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap_err();
        assert!(bad_err.contains("invalid_commit_paths"), "got: {bad_err}");

        // 2. Valid path containing a secret token must abort commit and unstage.
        fs::write(repo.join("leaked.txt"), "api_key=sk-1234567890abcdef\n").unwrap();
        let secret_item = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-commit".to_string(),
                gate_kind: "commit_approval".to_string(),
                title: "Commit leaked file".to_string(),
                description: None,
                question: Some("Commit?".to_string()),
                linked_thread_id: None,
                approval_request_id: None,
                linked_routine_id: Some("rout-c2".to_string()),
                sensitive_modules: vec!["Chat".to_string()],
                target_paths: vec!["leaked.txt".to_string()],
                command_preview: None,
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        let secret_err = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-commit",
                "itemId": secret_item["item"]["id"],
                "expectedVersion": 1,
                "optionId": "approve_and_apply",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap_err();
        assert!(secret_err.contains("secret_detected"), "got: {secret_err}");

        // 3. Clean explicit path commits ONLY `safe_doc.md` as Conventional Commit with zero Co-Authored-By.
        let good_item = upsert_sensitive_approval_work_item_at(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-commit".to_string(),
                gate_kind: "commit_approval".to_string(),
                title: "docs: add safe documentation".to_string(),
                description: None,
                question: Some("Commit safe_doc.md?".to_string()),
                linked_thread_id: None,
                approval_request_id: None,
                linked_routine_id: Some("rout-c3".to_string()),
                sensitive_modules: vec!["Chat".to_string()],
                target_paths: vec!["safe_doc.md".to_string()],
                command_preview: None,
                diff_stat: Some("1 file changed".to_string()),
                worktree_branch: None,
                worktree_path: None,
            },
        )
        .unwrap();
        let committed = answer_agent_work_item_at(
            &root,
            &json!({
                "agentId": "agent-commit",
                "itemId": good_item["item"]["id"],
                "expectedVersion": 1,
                "optionId": "approve_and_apply",
                "repoRoot": repo.to_string_lossy()
            }),
        )
        .unwrap();
        assert_eq!(committed["item"]["status"], "done");
        assert!(committed["commitSha"].as_str().is_some_and(|s| !s.is_empty()));

        let show_out = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["show", "--stat", "HEAD"])
            .output()
            .unwrap();
        let show_str = String::from_utf8_lossy(&show_out.stdout);
        assert!(show_str.contains("docs: add safe documentation"));
        assert!(show_str.contains("safe_doc.md"));
        assert!(!show_str.contains("unrelated.txt"));
        assert!(!show_str.to_ascii_lowercase().contains("co-authored-by"));

        let _ = fs::remove_dir_all(&repo);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn positive_macro_work_item_decision_enriches_resume_prompt_with_autonomy_directive() {
        assert!(is_positive_work_item_decision(Some("approve"), None));
        assert!(is_positive_work_item_decision(None, Some("Sí, adelante con la propuesta")));
        assert!(!is_positive_work_item_decision(Some("deny"), None));
        assert!(!is_positive_work_item_decision(Some("discard"), None));
        assert!(!is_positive_work_item_decision(Some("cancel_proposal"), None));
        assert!(!is_positive_work_item_decision(Some("no_thanks"), None));
        assert!(!is_positive_work_item_decision(Some("skip"), None));
        assert!(!is_positive_work_item_decision(None, Some("rechazar")));
        assert!(!is_positive_work_item_decision(None, Some("No aprobar")));
        assert!(!is_positive_work_item_decision(None, Some("No, cancelar")));
        assert!(!is_positive_work_item_decision(None, Some("descartar")));
        assert!(!is_positive_work_item_decision(None, Some("don't approve")));
        assert!(!is_positive_work_item_decision(Some("approve"), Some("No, cancelar")));

        let mut item = AgentWorkItem {
            id: "item-macro-1".to_string(),
            agent_id: "agent-macro".to_string(),
            title: "Implementar inspector de propuestas".to_string(),
            description: Some("Detalle".to_string()),
            status: "done".to_string(),
            question: Some("¿Aprobar implementación?".to_string()),
            options: vec![],
            selected_option_id: Some("approve".to_string()),
            answer: Some("Aprobado".to_string()),
            wait_note: None,
            linked_thread_id: Some("thr-macro-1".to_string()),
            linked_dispatch_id: None,
            external_url: None,
            snooze_until_unix_ms: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 2,
            answered_at_unix_ms: Some(2),
            version: 2,
            gate_kind: None,
            approval_request_id: None,
            linked_routine_id: None,
            linked_campaign_id: None,
            sensitive_modules: vec![],
            target_paths: vec![],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
            deciding_layer: None,
            deciding_label: None,
            decision_reason: None,
            provider_clamp_notice: None,
        };
        let prompt_pos = build_answer_resume_prompt(&item);
        assert!(prompt_pos.contains("Builder approved this macro decision"));
        assert!(prompt_pos.contains("teammate/subagent delegation"));

        item.selected_option_id = Some("reject".to_string());
        let prompt_neg = build_answer_resume_prompt(&item);
        assert!(!prompt_neg.contains("Builder approved this macro decision"));
        assert!(prompt_neg.contains("Continue from this decision."));
    }

    #[test]
    fn build_answer_display_and_meta_resolves_option_label_and_fallbacks() {
        let mut item = AgentWorkItem {
            id: "item-chip-1".to_string(),
            agent_id: "agent-chip".to_string(),
            title: "Deploy release".to_string(),
            description: None,
            status: "done".to_string(),
            question: Some("Proceed with deploy?".to_string()),
            options: vec![
                AgentWorkItemOption {
                    id: "ship_now".to_string(),
                    label: "Ship to production".to_string(),
                    description: None,
                    recommended: true,
                },
                AgentWorkItemOption {
                    id: "hold".to_string(),
                    label: "Hold".to_string(),
                    description: None,
                    recommended: false,
                },
            ],
            selected_option_id: Some("ship_now".to_string()),
            answer: Some("fallback text".to_string()),
            wait_note: None,
            linked_thread_id: Some("thr-chip".to_string()),
            linked_dispatch_id: None,
            external_url: None,
            snooze_until_unix_ms: None,
            created_at_unix_ms: 1,
            updated_at_unix_ms: 2,
            answered_at_unix_ms: Some(2),
            version: 2,
            gate_kind: None,
            approval_request_id: None,
            linked_routine_id: None,
            linked_campaign_id: None,
            sensitive_modules: vec![],
            target_paths: vec![],
            command_preview: None,
            diff_stat: None,
            worktree_branch: None,
            worktree_path: None,
            deciding_layer: None,
            deciding_label: None,
            decision_reason: None,
            provider_clamp_notice: None,
        };

        let (display, meta) = build_answer_display_and_meta(&item);
        assert_eq!(display, "Deploy release — Ship to production");
        assert_eq!(meta["workItemAnswer"]["itemId"], json!("item-chip-1"));
        assert_eq!(meta["workItemAnswer"]["title"], json!("Deploy release"));
        assert_eq!(
            meta["workItemAnswer"]["decisionLabel"],
            json!("Ship to production")
        );

        // Falls back to answer when selected_option_id is not in options
        item.selected_option_id = Some("custom".to_string());
        let (display2, meta2) = build_answer_display_and_meta(&item);
        assert_eq!(display2, "Deploy release — fallback text");
        assert_eq!(meta2["workItemAnswer"]["decisionLabel"], json!("fallback text"));

        // Falls back to selected_option_id when answer is empty
        item.answer = Some("   ".to_string());
        let (display3, meta3) = build_answer_display_and_meta(&item);
        assert_eq!(display3, "Deploy release — custom");
        assert_eq!(meta3["workItemAnswer"]["decisionLabel"], json!("custom"));
    }

    #[test]
    fn campaign_launch_approval_supports_keep_draft_and_action_resolution() {
        assert_eq!(
            resolve_campaign_launch_action(Some("approve_and_start"), "Aprobar y ejecutar"),
            "approve_and_start"
        );
        assert_eq!(
            resolve_campaign_launch_action(Some("keep_draft"), "Dejar como borrador"),
            "keep_draft"
        );
        assert_eq!(
            resolve_campaign_launch_action(Some("discard"), "Descartar campaña"),
            "discard"
        );
        assert_eq!(
            resolve_campaign_launch_action(None, "Sí, dale para adelante"),
            "approve_and_start"
        );
        assert_eq!(
            resolve_campaign_launch_action(None, "Dejalo como borrador por ahora"),
            "keep_draft"
        );
        assert_eq!(
            resolve_campaign_launch_action(None, "Mejor descartar"),
            "discard"
        );

        let tmp = std::env::temp_dir().join(format!("kite_items_camp_{}", Uuid::new_v4().simple()));
        let created = create_agent_work_item_at(
            &tmp,
            &json!({
                "agentId": "agent-evo",
                "title": "Aprobar campaña: Zero Config",
                "status": "needs_you",
                "gateKind": "campaign_launch_approval",
                "linkedCampaignId": "camp-demo-1",
                "question": "¿Ejecutamos?",
                "options": [
                    { "id": "approve_and_start", "label": "Aprobar y ejecutar", "recommended": true },
                    { "id": "keep_draft", "label": "Dejar como borrador", "recommended": false },
                    { "id": "discard", "label": "Descartar campaña", "recommended": false }
                ]
            }),
        )
        .unwrap();
        let item_id = created["item"]["id"].as_str().unwrap().to_string();
        assert_eq!(created["item"]["linkedCampaignId"], json!("camp-demo-1"));

        let answered = answer_agent_work_item_at(
            &tmp,
            &json!({
                "agentId": "agent-evo",
                "itemId": item_id,
                "optionId": "keep_draft"
            }),
        )
        .unwrap();
        assert_eq!(answered["item"]["status"], json!("done"));
        assert_eq!(answered["campaignStarted"], json!(false));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn live_tool_approval_work_item_persists_autonomy_decision_metadata() {
        let root = temp_root();
        let meta = ApprovalGateDecisionMeta {
            deciding_layer: Some("provider_clamp".to_string()),
            deciding_label: Some("provider clamp".to_string()),
            decision_reason: Some(
                "Provider 'fx' does not support 'fullAccess'; clamped to 'supervised'.".to_string(),
            ),
            provider_clamp_notice: Some(
                "Provider 'fx' does not support 'fullAccess'; clamped to 'supervised'.".to_string(),
            ),
        };
        let res = upsert_sensitive_approval_work_item_at_with_gate_meta(
            &root,
            SensitiveApprovalWorkItemRequest {
                agent_id: "agent-why".to_string(),
                gate_kind: "live_tool_approval".to_string(),
                title: "Approval required".to_string(),
                description: None,
                question: Some("Allow bash?".to_string()),
                linked_thread_id: Some("thr-why-1".to_string()),
                approval_request_id: Some("req-why-1".to_string()),
                linked_routine_id: None,
                sensitive_modules: vec![],
                target_paths: vec![],
                command_preview: Some("ls".to_string()),
                diff_stat: None,
                worktree_branch: None,
                worktree_path: None,
            },
            false,
            Some(&meta),
        )
        .unwrap();

        assert_eq!(res["item"]["decidingLayer"], json!("provider_clamp"));
        assert_eq!(res["item"]["decidingLabel"], json!("provider clamp"));
        assert!(res["item"]["decisionReason"]
            .as_str()
            .unwrap()
            .contains("clamped to 'supervised'"));
        assert!(res["item"]["providerClampNotice"]
            .as_str()
            .unwrap()
            .contains("fx"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn notify_needs_you_routes_non_argos_item_to_argos_once() {
        crate::persist::initial_state();
        let agents_root = crate::agent_mind::agents_root();
        let agent_id = format!("agent-needs-you-dedup-{}", Uuid::new_v4().simple());
        let created = create_agent_work_item_at(
            &agents_root,
            &json!({
                "agentId": agent_id,
                "title": "Confirm database migration strategy",
                "status": "needs_you",
                "question": "Proceed with online backfill?",
                "linkedThreadId": "thread-worker-99"
            }),
        )
        .expect("create needs_you item");
        let item: AgentWorkItem =
            serde_json::from_value(created["item"].clone()).expect("deserialize work item");

        notify_needs_you(&item);

        let routed = crate::argos_brief::list_routed_proactive_items_at(&agents_root);
        let matching: Vec<_> = routed
            .iter()
            .filter(|entry| entry.source_agent_id == agent_id)
            .collect();
        assert_eq!(
            matching.len(),
            1,
            "non-Argos needs_you item must produce exactly ONE routed entry in routed_proactive.json, got: {matching:?}"
        );
        assert_eq!(matching[0].kind, "needs_you");
        assert_eq!(matching[0].dedup_key, item.id);
        assert_eq!(matching[0].linked_item_id.as_deref(), Some(item.id.as_str()));

        let _ = fs::remove_dir_all(agents_root.join(&agent_id));
    }
}
