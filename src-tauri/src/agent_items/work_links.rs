use super::store::write_atomic_json;
use super::types::{
    clamp_optional, clean_tid, extract_agent_id, get_field, items_lock, now_ms, validate_agent_id,
    DAY_MS, MAX_URL_CHARS,
};
use crate::persist::body;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const WORK_LINK_RETENTION_MS: i64 = 30 * DAY_MS;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentWorkLink {
    pub id: String,
    pub agent_id: String,
    pub thread_id: String,
    #[serde(default)]
    pub dispatch_id: Option<String>,
    #[serde(default)]
    pub subagent_thread_id: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub pr_url: Option<String>,
    pub status: String,
    pub updated_at_unix_ms: i64,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AgentWorkLinksStore {
    #[serde(default)]
    links: Vec<AgentWorkLink>,
}

fn work_links_file_at(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("work-links.json")
}

fn load_work_links_store_at(root: &Path, agent_id: &str) -> AgentWorkLinksStore {
    let Ok(safe_id) = validate_agent_id(agent_id) else {
        return AgentWorkLinksStore::default();
    };
    let path = work_links_file_at(root, &safe_id);
    let Ok(raw) = fs::read_to_string(&path) else {
        return AgentWorkLinksStore::default();
    };
    serde_json::from_str::<AgentWorkLinksStore>(&raw).unwrap_or_default()
}

fn save_work_links_store_at(
    root: &Path,
    agent_id: &str,
    store: &AgentWorkLinksStore,
) -> Result<(), String> {
    let safe_id = validate_agent_id(agent_id)?;
    let path = work_links_file_at(root, &safe_id);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create agent work links directory: {e}"))?;
    }
    let payload = serde_json::to_string_pretty(store)
        .map_err(|e| format!("Failed to serialize work links store: {e}"))?;
    write_atomic_json(&path, payload.as_bytes(), "agent work links file")
}

fn normalize_link_status(raw: &str) -> Result<String, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "active" => Ok("active".to_string()),
        "completed" => Ok("completed".to_string()),
        "superseded" => Ok("superseded".to_string()),
        other => Err(format!("Invalid work link status: {other}")),
    }
}

fn prune_expired_closed_links(store: &mut AgentWorkLinksStore, now_unix_ms: i64) {
    let cutoff = now_unix_ms.saturating_sub(WORK_LINK_RETENTION_MS);
    store
        .links
        .retain(|row| row.status == "active" || row.updated_at_unix_ms >= cutoff);
}

pub fn record_work_link_at(root: &Path, mut link: AgentWorkLink) -> Result<AgentWorkLink, String> {
    let safe_agent_id = validate_agent_id(&link.agent_id)?;
    let thread_id = clean_tid(&link.thread_id).to_string();
    if thread_id.is_empty() {
        return Err("threadId is required for AgentWorkLink.".to_string());
    }
    let status = if link.status.trim().is_empty() {
        "active".to_string()
    } else {
        normalize_link_status(&link.status)?
    };
    let now = now_ms();

    link.id = if link.id.trim().is_empty() {
        format!("wlink-{}", Uuid::new_v4().simple())
    } else {
        link.id.trim().to_string()
    };
    link.agent_id = safe_agent_id.clone();
    link.thread_id = thread_id.clone();
    link.dispatch_id = clamp_optional(link.dispatch_id.as_deref(), 128);
    link.subagent_thread_id = clamp_optional(link.subagent_thread_id.as_deref().map(clean_tid), 128);
    link.worktree_path = clamp_optional(link.worktree_path.as_deref(), 1024);
    link.pr_url = clamp_optional(link.pr_url.as_deref(), MAX_URL_CHARS);
    link.status = status.clone();
    if link.created_at_unix_ms <= 0 {
        link.created_at_unix_ms = now;
    }
    if link.updated_at_unix_ms <= 0 {
        link.updated_at_unix_ms = now;
    }

    let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_work_links_store_at(root, &safe_agent_id);
    if status == "active" {
        for existing in &mut store.links {
            if existing.agent_id == safe_agent_id
                && clean_tid(&existing.thread_id) == thread_id
                && existing.status == "active"
                && existing.id != link.id
            {
                existing.status = "superseded".to_string();
                existing.updated_at_unix_ms = link.updated_at_unix_ms;
            }
        }
    }
    if let Some(pos) = store.links.iter().position(|existing| existing.id == link.id) {
        store.links[pos] = link.clone();
    } else {
        store.links.insert(0, link.clone());
    }
    prune_expired_closed_links(&mut store, now.max(link.updated_at_unix_ms));
    save_work_links_store_at(root, &safe_agent_id, &store)?;
    Ok(link)
}

pub fn active_work_links_at(root: &Path, agent_id: &str) -> Vec<AgentWorkLink> {
    let store = load_work_links_store_at(root, agent_id);
    store
        .links
        .into_iter()
        .filter(|row| row.status == "active")
        .collect()
}

pub fn list_agent_work_links_at(root: &Path, req: &Value) -> Result<Value, String> {
    let agent_id = extract_agent_id(req)?;
    let include_closed = get_field(req, "includeClosed", "include_closed")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let store = load_work_links_store_at(root, &agent_id);
    let links: Vec<AgentWorkLink> = if include_closed {
        store.links
    } else {
        store
            .links
            .into_iter()
            .filter(|row| row.status == "active")
            .collect()
    };
    Ok(json!({
        "agentId": agent_id,
        "links": links,
    }))
}

pub fn render_active_work_link_note_at(
    root: &Path,
    agent_id: &str,
    thread_id: &str,
) -> Option<String> {
    let target_tid = clean_tid(thread_id);
    if target_tid.is_empty() {
        return None;
    }
    let active = active_work_links_at(root, agent_id);
    let link = active
        .into_iter()
        .find(|row| clean_tid(&row.thread_id) == target_tid)?;

    let mut refs = Vec::new();
    if let Some(ref d) = link.dispatch_id {
        refs.push(format!("dispatch_id={d}"));
    }
    if let Some(ref s) = link.subagent_thread_id {
        refs.push(format!("subagent_thread_id={s}"));
    }
    if let Some(ref wt) = link.worktree_path {
        refs.push(format!("worktree_path={wt}"));
    }
    if let Some(ref pr) = link.pr_url {
        refs.push(format!("pr_url={pr}"));
    }
    if refs.is_empty() {
        return None;
    }

    Some(format!(
        "Active work link for this thread ({}): {}. Steer the existing worker instead of spawning a duplicate.",
        link.id,
        refs.join(", ")
    ))
}

fn resolve_agent_id_for_thread(thread_id: &str) -> Option<String> {
    let target = clean_tid(thread_id);
    if target.is_empty() {
        return None;
    }
    let all = crate::persist::threads().lock().ok()?;
    let thread = all
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str).map(clean_tid) == Some(target))?;
    thread
        .get("profileId")
        .or_else(|| thread.get("agentId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub fn record_work_link_for_subagent_spawn(
    parent_thread_id: &str,
    child_thread_id: &str,
    dispatch_id: Option<&str>,
    worktree_path: Option<&str>,
) {
    let Some(agent_id) = resolve_agent_id_for_thread(parent_thread_id) else {
        return;
    };
    let now = now_ms();
    let _ = record_work_link_at(
        &crate::agent_mind::agents_root(),
        AgentWorkLink {
            id: String::new(),
            agent_id,
            thread_id: parent_thread_id.to_string(),
            dispatch_id: dispatch_id.map(str::to_string),
            subagent_thread_id: Some(child_thread_id.to_string()),
            worktree_path: worktree_path.map(str::to_string),
            pr_url: None,
            status: "active".to_string(),
            updated_at_unix_ms: now,
            created_at_unix_ms: now,
        },
    );
}

pub fn complete_work_link_for_subagent(child_thread_id: &str) {
    let child_clean = clean_tid(child_thread_id);
    if child_clean.is_empty() {
        return;
    }
    let parent_tid = {
        let Ok(all) = crate::persist::threads().lock() else {
            return;
        };
        all.iter()
            .find(|t| t.get("id").and_then(Value::as_str).map(clean_tid) == Some(child_clean))
            .and_then(|t| t.get("parentThreadId").and_then(Value::as_str))
            .map(str::to_string)
    };
    let Some(parent_tid) = parent_tid else {
        return;
    };
    let Some(agent_id) = resolve_agent_id_for_thread(&parent_tid) else {
        return;
    };
    let root = crate::agent_mind::agents_root();
    let now = now_ms();
    let _guard = items_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_work_links_store_at(&root, &agent_id);
    let mut changed = false;
    for link in &mut store.links {
        if link.status == "active"
            && link
                .subagent_thread_id
                .as_deref()
                .map(clean_tid)
                == Some(child_clean)
        {
            link.status = "completed".to_string();
            link.updated_at_unix_ms = now;
            changed = true;
        }
    }
    if changed {
        let _ = save_work_links_store_at(&root, &agent_id, &store);
    }
}

pub(crate) fn list_agent_work_links_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let root = crate::agent_mind::agents_root();
    list_agent_work_links_at(&root, &req)
}

#[tauri::command]
pub async fn list_agent_work_links(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_agent_work_links_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}
