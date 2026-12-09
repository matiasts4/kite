use crate::persist::body;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

const MAX_SUGGESTIONS_PER_AGENT: usize = 100;
const MAX_TITLE_CHARS: usize = 240;
const MAX_WHY_CHARS: usize = 2000;
const MAX_ASK_CHARS: usize = 8000;
const MAX_LINK_CHARS: usize = 2048;

static SUGGESTIONS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn suggestions_lock() -> &'static Mutex<()> {
    SUGGESTIONS_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSuggestion {
    pub id: String,
    pub agent_id: String,
    pub title: String,
    pub why: String,
    pub ask: String,
    #[serde(default)]
    pub link: Option<String>,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub source_routine_id: Option<String>,
    pub status: String,
    pub created_at_unix_ms: i64,
    #[serde(default)]
    pub updated_at_unix_ms: Option<i64>,
    #[serde(default)]
    pub decided_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentSuggestionsStore {
    #[serde(default)]
    pub suggestions: Vec<AgentSuggestion>,
    #[serde(default)]
    pub dismissed_titles: Vec<String>,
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

pub fn normalize_suggestion_title(title: &str) -> String {
    title
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn clamp_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

fn suggestions_file_at(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("suggestions.json")
}

pub fn load_suggestions_store_at(root: &Path, agent_id: &str) -> AgentSuggestionsStore {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return AgentSuggestionsStore::default();
    };
    let path = suggestions_file_at(root, &safe_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return AgentSuggestionsStore::default();
    };
    serde_json::from_str::<AgentSuggestionsStore>(&raw).unwrap_or_default()
}

fn save_suggestions_store_at(
    root: &Path,
    agent_id: &str,
    store: &AgentSuggestionsStore,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let path = suggestions_file_at(root, &safe_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("Failed to create suggestions directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize suggestions store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, payload.as_bytes())
        .map_err(|e| format!("Failed to write suggestions file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        fs::write(&path, payload.as_bytes())
            .map_err(|e| format!("Failed to persist suggestions file: {e}"))?;
        let _ = fs::remove_file(&tmp);
    }
    Ok(())
}

fn is_title_suppressed(store: &AgentSuggestionsStore, normalized_title: &str) -> bool {
    if normalized_title.is_empty() {
        return true;
    }
    if store
        .dismissed_titles
        .iter()
        .any(|t| normalize_suggestion_title(t) == normalized_title)
    {
        return true;
    }
    store
        .suggestions
        .iter()
        .any(|s| s.status == "pending" && normalize_suggestion_title(&s.title) == normalized_title)
}

fn count_pending(store: &AgentSuggestionsStore) -> usize {
    store
        .suggestions
        .iter()
        .filter(|s| s.status == "pending")
        .count()
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ParsedSuggestionPayload {
    title: Option<String>,
    why: Option<String>,
    ask: Option<String>,
    link: Option<String>,
}

fn strip_optional_code_fence(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("```") {
        let after_lang = rest
            .find('\n')
            .map(|idx| &rest[idx + 1..])
            .unwrap_or(rest);
        if let Some(body) = after_lang.strip_suffix("```") {
            return body.trim();
        }
    }
    trimmed
}

fn parse_suggestion_blocks(output: &str) -> Vec<(String, String, String, Option<String>)> {
    let mut results = Vec::new();
    let marker = ":::suggestion";
    let mut cursor = 0usize;

    while let Some(rel_start) = output[cursor..].find(marker) {
        let content_start = cursor + rel_start + marker.len();
        let Some(rel_end) = output[content_start..].find(":::") else {
            break;
        };
        let block_raw = &output[content_start..content_start + rel_end];
        cursor = content_start + rel_end + 3;

        let cleaned = strip_optional_code_fence(block_raw);
        let Ok(parsed) = serde_json::from_str::<ParsedSuggestionPayload>(cleaned) else {
            continue;
        };
        let title = clamp_trimmed(parsed.title.as_deref().unwrap_or(""), MAX_TITLE_CHARS);
        if title.is_empty() {
            continue;
        }
        let why = clamp_trimmed(parsed.why.as_deref().unwrap_or(""), MAX_WHY_CHARS);
        let raw_ask = clamp_trimmed(parsed.ask.as_deref().unwrap_or(""), MAX_ASK_CHARS);
        let ask = if raw_ask.is_empty() {
            title.clone()
        } else {
            raw_ask
        };
        let link = parsed
            .link
            .as_deref()
            .map(|l| clamp_trimmed(l, MAX_LINK_CHARS))
            .filter(|l| !l.is_empty());
        results.push((title, why, ask, link));
    }

    results
}

pub fn build_look_around_instruction_suffix_with_workspace_at(
    root: &Path,
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> String {
    let store = load_suggestions_store_at(root, agent_id);
    let builder_lang = crate::agent_mind::memory::resolve_builder_proposal_language_at(root);
    let mut lines = vec![
        "[Look-Around Mode (Read-Only)]".to_string(),
        "Perform a read-only inspection of the repository, recent changes, tests, or open work without modifying files or running destructive commands.".to_string(),
        "For each actionable improvement, open ODD completion step, or new feature idea worth proposing, emit a suggestion block in this exact format:".to_string(),
        ":::suggestion".to_string(),
        "{\"title\": \"Short actionable title\", \"why\": \"Concrete evidence observed\", \"ask\": \"Prompt to execute if accepted\", \"link\": \"optional/path/or/url\"}".to_string(),
        ":::".to_string(),
        format!("Write all user-facing fields (`title`, `why`, `ask`) in {builder_lang} (keep file paths, symbol names, and technical identifiers exact)."),
        "If nothing worth surfacing is found, respond solely with HEARTBEAT_OK.".to_string(),
    ];
    if let Some(dir) = workspace_dir {
        let taste = crate::agent_campaigns::debate::extract_odd_taste_profile(dir, &[]);
        if !taste.open_tasks.is_empty() {
            lines.push("Open ODD tasks (propose finishing these or aligned next steps):".to_string());
            for task in taste.open_tasks.iter().take(12) {
                lines.push(format!("- {task}"));
            }
        }
        if !taste.dislike_signals.is_empty() {
            lines.push("Learned user dislikes from ODDs (NEVER repeat or re-propose):".to_string());
            for signal in taste.dislike_signals.iter().take(10) {
                lines.push(format!("- {signal}"));
            }
        }
        if !taste.preference_signals.is_empty() {
            lines.push("Learned user preferences from ODDs (align improvements and new feature ideas with these):".to_string());
            for signal in taste.preference_signals.iter().take(10) {
                lines.push(format!("- {signal}"));
            }
        }
    }
    if !store.dismissed_titles.is_empty() {
        lines.push("Do NOT repeat these previously dismissed suggestions:".to_string());
        for title in store.dismissed_titles.iter().take(50) {
            lines.push(format!("- {title}"));
        }
    }
    lines.join("\n")
}

pub fn build_look_around_instruction_suffix_with_workspace(
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> String {
    let root = crate::agent_mind::agents_root();
    build_look_around_instruction_suffix_with_workspace_at(&root, agent_id, workspace_dir)
}

pub fn build_look_around_instruction_suffix_at(root: &Path, agent_id: &str) -> String {
    build_look_around_instruction_suffix_with_workspace_at(root, agent_id, None)
}

pub fn build_look_around_instruction_suffix(agent_id: &str) -> String {
    build_look_around_instruction_suffix_with_workspace(agent_id, None)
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

fn extract_suggestion_id(req: &Value) -> Result<String, String> {
    req.get("suggestionId")
        .or_else(|| req.get("suggestion_id"))
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .ok_or_else(|| "suggestionId is required.".to_string())
}

fn emit_agent_suggestions_changed(agent_id: &str, pending_count: usize) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            "kite:agent-suggestions-changed",
            json!({
                "agentId": agent_id,
                "pendingCount": pending_count,
            }),
        );
    }
}

pub fn extract_suggestions_from_output_at(
    root: &Path,
    agent_id: &str,
    routine_id: Option<&str>,
    workspace_id: Option<&str>,
    output: &str,
) -> usize {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return 0;
    };
    let parsed = parse_suggestion_blocks(output);
    if parsed.is_empty() {
        return 0;
    }

    let (added, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &safe_id);
        let mut added = 0usize;
        let now = now_ms();

        for (title, why, ask, link) in parsed {
            let norm = normalize_suggestion_title(&title);
            if is_title_suppressed(&store, &norm) {
                continue;
            }
            store.suggestions.insert(
                0,
                AgentSuggestion {
                    id: Uuid::new_v4().to_string(),
                    agent_id: safe_id.clone(),
                    title,
                    why,
                    ask,
                    link,
                    workspace_id: workspace_id.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                    source_routine_id: routine_id.map(str::trim).filter(|s| !s.is_empty()).map(str::to_string),
                    status: "pending".to_string(),
                    created_at_unix_ms: now,
                    updated_at_unix_ms: None,
                    decided_at_unix_ms: None,
                },
            );
            added += 1;
        }

        if added > 0 {
            if store.suggestions.len() > MAX_SUGGESTIONS_PER_AGENT {
                store.suggestions.truncate(MAX_SUGGESTIONS_PER_AGENT);
            }
            if save_suggestions_store_at(root, &safe_id, &store).is_err() {
                return 0;
            }
        }

        (added, count_pending(&store))
    };

    if added > 0 {
        emit_agent_suggestions_changed(&safe_id, pending_count);
    }

    added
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

fn notify_suggestions_created(
    agent_id: &str,
    added: usize,
    pending_count: usize,
    latest_title: Option<&str>,
) {
    if added == 0 {
        return;
    }
    let agent_name = resolve_agent_display_name(agent_id);
    crate::remote::publish_remote_event(
        "agent.suggestion_created",
        json!({
            "agentId": agent_id,
            "agentName": agent_name,
            "added": added,
            "pendingCount": pending_count,
            "latestTitle": latest_title,
        }),
    );
    let title = if added == 1 {
        format!("{agent_name}: New proposal")
    } else {
        format!("{agent_name}: {added} new proposals")
    };
    let body = match latest_title {
        Some(t) if added == 1 => t.to_string(),
        Some(t) => format!("{t} (+{} more; {pending_count} pending)", added - 1),
        None => format!("{pending_count} pending proposals in Look-Around."),
    };
    let _ = crate::notifications::upsert_agent_proactive_notification(
        agent_id,
        agent_id,
        &agent_name,
        "agentSuggestion",
        &title,
        &body,
        false,
    );
}

pub fn extract_suggestions_from_output(
    agent_id: &str,
    routine_id: Option<&str>,
    workspace_id: Option<&str>,
    output: &str,
) -> usize {
    let root = crate::agent_mind::agents_root();
    let added = extract_suggestions_from_output_at(&root, agent_id, routine_id, workspace_id, output);
    if added > 0 {
        if let Ok(safe_id) = validate_agent_id(agent_id) {
            let (pending_count, latest_title) = {
                let _guard = suggestions_lock().lock().unwrap();
                let store = load_suggestions_store_at(&root, &safe_id);
                let latest = store
                    .suggestions
                    .iter()
                    .find(|s| s.status == "pending")
                    .map(|s| s.title.clone());
                (count_pending(&store), latest)
            };
            notify_suggestions_created(&safe_id, added, pending_count, latest_title.as_deref());
        }
    }
    added
}

pub fn pending_suggestions_count_at(root: &Path, agent_id: &str) -> usize {
    let store = load_suggestions_store_at(root, agent_id);
    count_pending(&store)
}

pub fn pending_suggestions_count(agent_id: &str) -> usize {
    let root = crate::agent_mind::agents_root();
    pending_suggestions_count_at(&root, agent_id)
}

pub fn list_agent_suggestions_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let status_filter = req
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != "all");

    let _guard = suggestions_lock().lock().unwrap();
    let store = load_suggestions_store_at(root, &agent_id);
    let pending_count = count_pending(&store);
    let suggestions: Vec<AgentSuggestion> = match status_filter {
        Some(filter) => store
            .suggestions
            .into_iter()
            .filter(|s| s.status == filter)
            .collect(),
        None => store.suggestions,
    };

    Ok(json!({
        "agentId": agent_id,
        "suggestions": suggestions,
        "dismissedTitles": store.dismissed_titles,
        "pendingCount": pending_count,
    }))
}

pub fn create_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let title = clamp_trimmed(
        req.get("title").and_then(Value::as_str).unwrap_or(""),
        MAX_TITLE_CHARS,
    );
    if title.is_empty() {
        return Err("Suggestion title is required.".to_string());
    }
    let why = clamp_trimmed(
        req.get("why").and_then(Value::as_str).unwrap_or(""),
        MAX_WHY_CHARS,
    );
    let raw_ask = clamp_trimmed(
        req.get("ask").and_then(Value::as_str).unwrap_or(""),
        MAX_ASK_CHARS,
    );
    let ask = if raw_ask.is_empty() {
        title.clone()
    } else {
        raw_ask
    };
    let link = req
        .get("link")
        .and_then(Value::as_str)
        .map(|l| clamp_trimmed(l, MAX_LINK_CHARS))
        .filter(|l| !l.is_empty());
    let workspace_id = get_field(req, "workspaceId", "workspace_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let source_routine_id = get_field(req, "sourceRoutineId", "source_routine_id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (suggestion, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let norm = normalize_suggestion_title(&title);
        if is_title_suppressed(&store, &norm) {
            return Ok(json!({
                "created": false,
                "suppressed": true,
                "suggestion": Value::Null,
                "pendingCount": count_pending(&store),
            }));
        }

        let suggestion = AgentSuggestion {
            id: Uuid::new_v4().to_string(),
            agent_id: agent_id.clone(),
            title,
            why,
            ask,
            link,
            workspace_id,
            source_routine_id,
            status: "pending".to_string(),
            created_at_unix_ms: now_ms(),
            updated_at_unix_ms: None,
            decided_at_unix_ms: None,
        };
        store.suggestions.insert(0, suggestion.clone());
        if store.suggestions.len() > MAX_SUGGESTIONS_PER_AGENT {
            store.suggestions.truncate(MAX_SUGGESTIONS_PER_AGENT);
        }
        save_suggestions_store_at(root, &agent_id, &store)?;
        (suggestion, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "created": true,
        "suppressed": false,
        "suggestion": suggestion,
        "pendingCount": pending_count,
    }))
}

pub fn update_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };

        if let Some(title_val) = req.get("title") {
            let next_title = clamp_trimmed(
                title_val.as_str().unwrap_or(""),
                MAX_TITLE_CHARS,
            );
            if next_title.is_empty() {
                return Err("Suggestion title cannot be empty.".to_string());
            }
            item.title = next_title;
        }
        if let Some(why_val) = req.get("why") {
            item.why = clamp_trimmed(why_val.as_str().unwrap_or(""), MAX_WHY_CHARS);
        }
        if let Some(ask_val) = req.get("ask") {
            let next_ask = clamp_trimmed(ask_val.as_str().unwrap_or(""), MAX_ASK_CHARS);
            item.ask = if next_ask.is_empty() {
                item.title.clone()
            } else {
                next_ask
            };
        }
        if let Some(link_val) = req.get("link") {
            if link_val.is_null() {
                item.link = None;
            } else if let Some(raw_link) = link_val.as_str() {
                let next_link = clamp_trimmed(raw_link, MAX_LINK_CHARS);
                item.link = if next_link.is_empty() {
                    None
                } else {
                    Some(next_link)
                };
            }
        }
        item.updated_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "updated": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn resolve_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "resolved".to_string();
        item.decided_at_unix_ms = Some(now);
        item.updated_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "resolved": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn delete_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let pending_count = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let Some(idx) = store.suggestions.iter().position(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        store.suggestions.remove(idx);
        save_suggestions_store_at(root, &agent_id, &store)?;
        count_pending(&store)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "deleted": true,
        "suggestionId": suggestion_id,
        "pendingCount": pending_count,
    }))
}

pub fn accept_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "accepted".to_string();
        item.decided_at_unix_ms = Some(now);
        let updated = item.clone();
        save_suggestions_store_at(root, &agent_id, &store)?;
        (updated, count_pending(&store))
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "accepted": true,
        "suggestion": updated,
        "pendingCount": pending_count,
    }))
}

pub fn dismiss_agent_suggestion_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let suggestion_id = extract_suggestion_id(req)?;

    let (updated, dismissed_titles, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let now = now_ms();
        let Some(item) = store.suggestions.iter_mut().find(|s| s.id == suggestion_id) else {
            return Err("Suggestion not found.".to_string());
        };
        item.status = "dismissed".to_string();
        item.decided_at_unix_ms = Some(now);
        let title = item.title.clone();
        let updated = item.clone();

        let norm = normalize_suggestion_title(&title);
        if !norm.is_empty()
            && !store
                .dismissed_titles
                .iter()
                .any(|existing| normalize_suggestion_title(existing) == norm)
        {
            store.dismissed_titles.push(title);
        }
        save_suggestions_store_at(root, &agent_id, &store)?;
        let pending_count = count_pending(&store);
        (updated, store.dismissed_titles, pending_count)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "dismissed": true,
        "suggestion": updated,
        "dismissedTitles": dismissed_titles,
        "pendingCount": pending_count,
    }))
}

pub fn clear_dismissed_suggestions_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;

    let (cleared_count, dismissed_titles, pending_count) = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &agent_id);
        let cleared_count = store.dismissed_titles.len();
        store.dismissed_titles.clear();
        save_suggestions_store_at(root, &agent_id, &store)?;
        let pending_count = count_pending(&store);
        (cleared_count, store.dismissed_titles, pending_count)
    };
    emit_agent_suggestions_changed(&agent_id, pending_count);

    Ok(json!({
        "cleared": true,
        "clearedCount": cleared_count,
        "dismissedTitles": dismissed_titles,
        "pendingCount": pending_count,
    }))
}

pub(crate) fn record_dismissed_suggestion_title_at(
    root: &Path,
    agent_id: &str,
    title: &str,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let norm = normalize_suggestion_title(title);
    if norm.is_empty() {
        return Ok(());
    }
    let clean_title = clamp_trimmed(title, MAX_TITLE_CHARS);
    let pending_count = {
        let _guard = suggestions_lock().lock().unwrap();
        let mut store = load_suggestions_store_at(root, &safe_id);
        if store
            .dismissed_titles
            .iter()
            .any(|existing| normalize_suggestion_title(existing) == norm)
        {
            return Ok(());
        }
        store.dismissed_titles.push(clean_title);
        save_suggestions_store_at(root, &safe_id, &store)?;
        count_pending(&store)
    };
    emit_agent_suggestions_changed(&safe_id, pending_count);
    Ok(())
}

#[tauri::command]
pub fn list_agent_suggestions(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    list_agent_suggestions_at(&root, &req)
}

#[tauri::command]
pub fn create_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    let result = create_agent_suggestion_at(&root, &req)?;
    if result.get("created").and_then(Value::as_bool) == Some(true) {
        if let Some(agent_id) = result
            .get("suggestion")
            .and_then(|s| s.get("agentId"))
            .and_then(Value::as_str)
        {
            let pending_count = result
                .get("pendingCount")
                .and_then(Value::as_u64)
                .unwrap_or(1) as usize;
            let latest_title = result
                .get("suggestion")
                .and_then(|s| s.get("title"))
                .and_then(Value::as_str);
            notify_suggestions_created(agent_id, 1, pending_count, latest_title);
        }
    }
    Ok(result)
}

#[tauri::command]
pub fn update_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    update_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn resolve_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    resolve_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn delete_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    delete_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn accept_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    accept_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn dismiss_agent_suggestion(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    dismiss_agent_suggestion_at(&root, &req)
}

#[tauri::command]
pub fn clear_dismissed_suggestions(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    clear_dismissed_suggestions_at(&root, &req)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root() -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-suggestions-test-{}",
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn create_list_and_accept_suggestions_persist_correctly() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Add retry backoff tests",
                "why": "Observed missing coverage on error branch",
                "ask": "Write unit tests for retry_backoff_secs",
                "link": "src-tauri/src/routines.rs"
            }),
        )
        .expect("create suggestion should succeed");

        assert_eq!(created["created"], json!(true));
        assert_eq!(created["suppressed"], json!(false));
        assert_eq!(created["pendingCount"], json!(1));
        let suggestion_id = created["suggestion"]["id"].as_str().unwrap().to_string();

        // Duplicate pending title is suppressed
        let dup = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "  add   RETRY backoff tests ",
                "why": "Duplicate",
                "ask": "Duplicate"
            }),
        )
        .expect("duplicate check should succeed");
        assert_eq!(dup["created"], json!(false));
        assert_eq!(dup["suppressed"], json!(true));
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 1);

        let accepted = accept_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": suggestion_id
            }),
        )
        .expect("accept should succeed");
        assert_eq!(accepted["accepted"], json!(true));
        assert_eq!(accepted["suggestion"]["status"], json!("accepted"));
        assert_eq!(accepted["pendingCount"], json!(0));

        let listed = list_agent_suggestions_at(
            &root,
            &json!({ "agentId": agent_id, "status": "accepted" }),
        )
        .expect("list should succeed");
        assert_eq!(listed["suggestions"].as_array().unwrap().len(), 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn dismiss_suppresses_future_extraction_and_clear_resets_memory() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let output = r#"
Here are findings:
:::suggestion
{"title": "Remove stale feature flag", "why": "Flag is always true in config", "ask": "Clean up flag references", "link": "src/flags.ts"}
:::
:::suggestion
```json
{"title": "Tighten IPC timeout", "why": "Slow commands hang", "ask": "Add 15s timeout"}
```
:::
:::suggestion
{"title": "", "why": "missing title should be ignored"}
:::
"#;

        let extracted = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            output,
        );
        assert_eq!(extracted, 2);
        assert_eq!(pending_suggestions_count_at(&root, &agent_id), 2);

        let listed = list_agent_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        let first_id = listed["suggestions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["title"] == "Remove stale feature flag")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();

        let dismissed = dismiss_agent_suggestion_at(
            &root,
            &json!({ "agentId": agent_id, "suggestionId": first_id }),
        )
        .unwrap();
        assert_eq!(dismissed["dismissed"], json!(true));
        assert_eq!(dismissed["pendingCount"], json!(1));
        assert_eq!(
            dismissed["dismissedTitles"],
            json!(["Remove stale feature flag"])
        );

        let suffix = build_look_around_instruction_suffix_at(&root, &agent_id);
        assert!(suffix.contains("[Look-Around Mode (Read-Only)]"));
        assert!(suffix.contains("Remove stale feature flag"));

        // Re-extracting same dismissed title (even with different casing/spacing) must be suppressed
        let re_extracted = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"remove  STALE feature flag\", \"why\": \"again\"}\n:::",
        );
        assert_eq!(re_extracted, 0);

        // Clearing dismissed memory allows it to be created again
        let cleared = clear_dismissed_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        assert_eq!(cleared["cleared"], json!(true));
        assert_eq!(cleared["clearedCount"], json!(1));
        assert_eq!(cleared["dismissedTitles"], json!([]));

        let after_clear = extract_suggestions_from_output_at(
            &root,
            &agent_id,
            Some("routine-1"),
            Some("ws-1"),
            ":::suggestion\n{\"title\": \"Remove stale feature flag\", \"why\": \"now allowed\"}\n:::",
        );
        assert_eq!(after_clear, 1);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn accepts_snake_case_keys_across_suggestion_operations() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agent_id": agent_id,
                "title": "Audit snake_case normalization",
                "why": "MCP callers pass snake_case fields.",
                "ask": "Verify MCP payload parity",
                "workspace_id": "ws-snake",
                "source_routine_id": "rtn-snake"
            }),
        )
        .expect("snake_case create should succeed");
        assert_eq!(created["created"], json!(true));
        assert_eq!(created["suggestion"]["workspaceId"], json!("ws-snake"));
        assert_eq!(created["suggestion"]["sourceRoutineId"], json!("rtn-snake"));
        let suggestion_id = created["suggestion"]["id"].as_str().unwrap().to_string();

        let listed = list_agent_suggestions_at(
            &root,
            &json!({ "agent_id": agent_id, "status": "pending" }),
        )
        .expect("snake_case list should succeed");
        assert_eq!(listed["pendingCount"], json!(1));

        let dismissed = dismiss_agent_suggestion_at(
            &root,
            &json!({ "agent_id": agent_id, "suggestion_id": suggestion_id }),
        )
        .expect("snake_case dismiss should succeed");
        assert_eq!(dismissed["dismissed"], json!(true));
        assert_eq!(dismissed["pendingCount"], json!(0));

        let cleared = clear_dismissed_suggestions_at(&root, &json!({ "agent_id": agent_id }))
            .expect("snake_case clear should succeed");
        assert_eq!(cleared["cleared"], json!(true));
        assert_eq!(cleared["clearedCount"], json!(1));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn look_around_suffix_with_workspace_injects_open_odds_and_taste_signals() {
        let root = temp_root();
        let ws = temp_root();
        let odd_dir = ws.join("odd").join("tasks");
        fs::create_dir_all(&odd_dir).unwrap();
        fs::write(
            odd_dir.join("proactive-sample.md"),
            "# Proactive Sample\n\n- [ ] Wire sidebar badge\n\n> \"No me convence usar modales pesados.\"\n> \"Prefiero tarjetas inline compactas siguiendo mi línea.\"\n",
        )
        .unwrap();

        let agent_id = Uuid::new_v4().to_string();
        record_dismissed_suggestion_title_at(&root, &agent_id, "Old Dismissed Idea").unwrap();

        let suffix = build_look_around_instruction_suffix_with_workspace_at(
            &root,
            &agent_id,
            Some(&ws),
        );
        assert!(suffix.contains("Wire sidebar badge"));
        assert!(suffix.contains("No me convence usar modales pesados"));
        assert!(suffix.contains("Prefiero tarjetas inline compactas"));
        assert!(suffix.contains("Old Dismissed Idea"));
        assert!(suffix.contains("Write all user-facing fields (`title`, `why`, `ask`) in Spanish"));

        fs::write(root.join("user.txt"), "Language: English\n").unwrap();
        let suffix_en = build_look_around_instruction_suffix_with_workspace_at(
            &root,
            &agent_id,
            Some(&ws),
        );
        assert!(suffix_en.contains("Write all user-facing fields (`title`, `why`, `ask`) in English"));

        let _ = fs::remove_dir_all(&root);
        let _ = fs::remove_dir_all(&ws);
    }

    #[test]
    fn update_resolve_and_delete_preserve_dismissed_titles() {
        let root = temp_root();
        let agent_id = Uuid::new_v4().to_string();

        let created = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor retry helper",
                "why": "Initial rationale",
                "ask": "Initial ask",
                "link": "src-tauri/src/retry.rs"
            }),
        )
        .expect("create should succeed");
        assert_eq!(created["suggestion"]["updatedAtUnixMs"], json!(null));
        let sid = created["suggestion"]["id"].as_str().unwrap().to_string();

        // Update fields and clear link with empty string
        let updated = update_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": sid,
                "title": "Refactor shared retry helper",
                "why": "Updated rationale",
                "link": ""
            }),
        )
        .expect("update should succeed");
        assert_eq!(updated["updated"], json!(true));
        assert_eq!(updated["suggestion"]["title"], json!("Refactor shared retry helper"));
        assert_eq!(updated["suggestion"]["why"], json!("Updated rationale"));
        assert_eq!(updated["suggestion"]["ask"], json!("Initial ask"));
        assert_eq!(updated["suggestion"]["link"], json!(null));
        assert!(updated["suggestion"]["updatedAtUnixMs"].as_i64().is_some());

        // Resolve marks status=resolved, sets timestamps, and does NOT pollute dismissed_titles
        let resolved = resolve_agent_suggestion_at(
            &root,
            &json!({
                "agent_id": agent_id,
                "suggestion_id": sid
            }),
        )
        .expect("resolve should succeed");
        assert_eq!(resolved["resolved"], json!(true));
        assert_eq!(resolved["suggestion"]["status"], json!("resolved"));
        assert!(resolved["suggestion"]["decidedAtUnixMs"].as_i64().is_some());
        assert!(resolved["suggestion"]["updatedAtUnixMs"].as_i64().is_some());
        assert_eq!(resolved["pendingCount"], json!(0));

        // Recreating with the same title succeeds because resolve did NOT add to dismissed_titles
        let recreated = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor shared retry helper",
                "why": "Follow-up",
                "ask": "Follow-up ask"
            }),
        )
        .expect("recreate after resolve should succeed");
        assert_eq!(recreated["created"], json!(true));
        assert_eq!(recreated["suppressed"], json!(false));
        let sid2 = recreated["suggestion"]["id"].as_str().unwrap().to_string();

        // Delete removes suggestion cleanly without polluting dismissed_titles
        let deleted = delete_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "suggestionId": sid2
            }),
        )
        .expect("delete should succeed");
        assert_eq!(deleted["deleted"], json!(true));
        assert_eq!(deleted["suggestionId"], json!(sid2));
        assert_eq!(deleted["pendingCount"], json!(0));

        let listed = list_agent_suggestions_at(&root, &json!({ "agentId": agent_id })).unwrap();
        assert_eq!(listed["dismissedTitles"], json!([]));
        assert_eq!(listed["suggestions"].as_array().unwrap().len(), 1);

        // Recreating the deleted title still succeeds
        let recreated2 = create_agent_suggestion_at(
            &root,
            &json!({
                "agentId": agent_id,
                "title": "Refactor shared retry helper",
                "why": "After delete",
                "ask": "After delete ask"
            }),
        )
        .expect("recreate after delete should succeed");
        assert_eq!(recreated2["created"], json!(true));

        let _ = fs::remove_dir_all(&root);
    }
}
