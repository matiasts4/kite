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

fn emit_agent_items_changed(agent_id: &str, summary: &AgentItemsRailSummary) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            "kite:agent-items-changed",
            json!({
                "agentId": agent_id,
                "summary": summary,
            }),
        );
    }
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
    lines.push("Continue from this decision.".to_string());
    lines.join("\n")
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

    let (updated, summary) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };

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
        (updated, summary)
    };
    emit_agent_items_changed(&agent_id, &summary);

    Ok(json!({
        "updated": true,
        "item": updated,
        "summary": summary,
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

    let (answered, summary) = {
        let _guard = items_lock().lock().unwrap();
        let mut store = load_items_store_at(root, &agent_id);
        let now = now_ms();

        let Some(item) = store.items.iter_mut().find(|entry| entry.id == item_id) else {
            return Err("Work item not found.".to_string());
        };

        if let Some(expected) = expected_version {
            if item.version != expected {
                return Err(version_conflict_error(expected, item.version));
            }
        }

        let resolved_answer = if let Some(ref opt_id) = option_id {
            let matched = item.options.iter().find(|opt| &opt.id == opt_id);
            match (matched, answer_text) {
                (Some(opt), Some(custom)) => format!("{}: {}", opt.label, custom),
                (Some(opt), None) => opt.label.clone(),
                (None, Some(custom)) => custom,
                (None, None) => return Err(format!("Unknown optionId: {opt_id}")),
            }
        } else {
            answer_text.unwrap_or_default()
        };

        if item.status == "needs_you" || item.status == "waiting" || item.status == "planned" {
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

#[tauri::command]
pub fn create_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    create_agent_work_item_at(&root, &req)
}

#[tauri::command]
pub fn update_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    update_agent_work_item_at(&root, &req)
}

#[tauri::command]
pub fn answer_agent_work_item(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let mut result = answer_agent_work_item_at(&root, &req)?;

    let resume_thread = get_field(&req, "resumeThread", "resume_thread")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if !cfg!(test) && resume_thread {
        if let Ok(item) = serde_json::from_value::<AgentWorkItem>(result["item"].clone()) {
            if let Some(raw_tid) = item.linked_thread_id.as_deref() {
                let tid = raw_tid.trim().strip_prefix("thread:").unwrap_or(raw_tid.trim());
                if !tid.is_empty() && !crate::chat::is_turn_running(tid) {
                    let prompt = build_answer_resume_prompt(&item);
                    let _ = crate::chat::start_turn(
                        tid,
                        Some(&item.agent_id),
                        &prompt,
                        Vec::new(),
                        None,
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
}
