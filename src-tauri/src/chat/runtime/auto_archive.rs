//! Configurable inactivity-based soft-archiving for sidebar and agent chat threads.

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;
use tauri::Emitter;

use crate::chat::runtime::is_thread_runtime_active;
use crate::chat::threads::{archived_at_ms, has_live_subagent_activity, touch};
use crate::chat::utils::now_ms;
use crate::persist::{grid_slot, threads};

const AUTO_ARCHIVE_SETTINGS_FILENAME: &str = "auto-archive-settings.json";
pub const DEFAULT_AUTO_ARCHIVE_ENABLED: bool = false;
pub const DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS: u32 = 30;
pub const MIN_AUTO_ARCHIVE_INACTIVE_DAYS: u32 = 1;
pub const MAX_AUTO_ARCHIVE_INACTIVE_DAYS: u32 = 3650;
pub const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;
const STARTUP_SWEEP_DELAY_SECS: u64 = 5;
const HOURLY_SWEEP_INTERVAL_SECS: u64 = 60 * 60;
const MAX_ANCESTOR_HOPS: usize = 32;

fn default_inactive_days() -> u32 {
    DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS
}

pub fn clamp_inactive_days(days: u32) -> u32 {
    days.clamp(MIN_AUTO_ARCHIVE_INACTIVE_DAYS, MAX_AUTO_ARCHIVE_INACTIVE_DAYS)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAutoArchiveSettings {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "default_inactive_days")]
    pub inactive_days: u32,
}

impl Default for ChatAutoArchiveSettings {
    fn default() -> Self {
        Self {
            enabled: DEFAULT_AUTO_ARCHIVE_ENABLED,
            inactive_days: DEFAULT_AUTO_ARCHIVE_INACTIVE_DAYS,
        }
    }
}

impl ChatAutoArchiveSettings {
    pub fn normalized(self) -> Self {
        Self {
            enabled: self.enabled,
            inactive_days: clamp_inactive_days(self.inactive_days),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoArchivePreview {
    pub total_count: usize,
    pub sidebar_count: usize,
    pub agent_count: usize,
    pub inactive_days: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AutoArchiveSweepResult {
    pub archived_count: usize,
    pub sidebar_count: usize,
    pub agent_count: usize,
    pub archived_ids: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AutoArchiveCandidate {
    pub id: String,
    pub is_agent: bool,
}

static SETTINGS_CACHE: OnceLock<Mutex<Option<ChatAutoArchiveSettings>>> = OnceLock::new();
static ACTIVE_THREAD_IDS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static SWEEP_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn settings_cache() -> &'static Mutex<Option<ChatAutoArchiveSettings>> {
    SETTINGS_CACHE.get_or_init(|| Mutex::new(None))
}

fn lock_settings_cache() -> std::sync::MutexGuard<'static, Option<ChatAutoArchiveSettings>> {
    settings_cache().lock().unwrap_or_else(|err| err.into_inner())
}

fn active_thread_ids_slot() -> &'static Mutex<HashSet<String>> {
    ACTIVE_THREAD_IDS.get_or_init(|| Mutex::new(HashSet::new()))
}

fn sweep_lock() -> &'static Mutex<()> {
    SWEEP_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn auto_archive_settings_path() -> PathBuf {
    let lifecycle = crate::app_lifecycle::settings_path();
    lifecycle
        .parent()
        .map(|dir| dir.join(AUTO_ARCHIVE_SETTINGS_FILENAME))
        .unwrap_or_else(|| PathBuf::from(AUTO_ARCHIVE_SETTINGS_FILENAME))
}

pub fn load_auto_archive_settings_at(path: &Path) -> ChatAutoArchiveSettings {
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<ChatAutoArchiveSettings>(&raw).ok())
        .map(ChatAutoArchiveSettings::normalized)
        .unwrap_or_default()
}

pub fn save_auto_archive_settings_at(
    path: &Path,
    next: ChatAutoArchiveSettings,
) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed creating auto-archive settings directory: {err}"))?;
    }
    let normalized = next.normalized();
    let payload = serde_json::to_string_pretty(&normalized)
        .map_err(|err| format!("Failed serializing auto-archive settings: {err}"))?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, payload)
        .map_err(|err| format!("Failed writing temporary auto-archive settings: {err}"))?;
    if let Err(err) = fs::rename(&tmp, path) {
        let _ = fs::remove_file(path);
        fs::rename(&tmp, path).map_err(|rename_err| {
            format!("Failed committing auto-archive settings ({err}): {rename_err}")
        })?;
    }
    Ok(())
}

pub fn current_auto_archive_settings() -> ChatAutoArchiveSettings {
    let mut guard = lock_settings_cache();
    if let Some(cached) = *guard {
        return cached;
    }
    let loaded = load_auto_archive_settings_at(&auto_archive_settings_path());
    *guard = Some(loaded);
    loaded
}

pub fn set_active_thread_ids(ids: Vec<String>) {
    let mut guard = active_thread_ids_slot()
        .lock()
        .unwrap_or_else(|err| err.into_inner());
    guard.clear();
    for raw in ids {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            guard.insert(trimmed.to_string());
        }
    }
}

fn collect_grid_node_thread_ids(node: &Value, out: &mut HashSet<String>) {
    match node {
        Value::Object(map) => {
            if let Some(tid) = map
                .get("threadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                out.insert(tid.to_string());
            }
            for key in ["root", "first", "second", "children", "panes"] {
                if let Some(child) = map.get(key) {
                    collect_grid_node_thread_ids(child, out);
                }
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_grid_node_thread_ids(item, out);
            }
        }
        _ => {}
    }
}

pub fn collect_grid_thread_ids(grid: &Value) -> HashSet<String> {
    let mut out = HashSet::new();
    let Some(obj) = grid.as_object() else {
        return out;
    };
    if let Some(focused) = obj
        .get("focusedThreadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        out.insert(focused.to_string());
    }
    if let Some(arr) = obj.get("threadIds").and_then(Value::as_array) {
        for item in arr {
            if let Some(tid) = item.as_str().map(str::trim).filter(|s| !s.is_empty()) {
                out.insert(tid.to_string());
            }
        }
    }
    if let Some(root) = obj.get("root") {
        collect_grid_node_thread_ids(root, &mut out);
    }
    out
}

fn protected_open_thread_ids(extra_exclude: &[String]) -> HashSet<String> {
    let mut ids = {
        let grid_guard = grid_slot().lock().unwrap_or_else(|err| err.into_inner());
        collect_grid_thread_ids(&grid_guard)
    };
    {
        let active_guard = active_thread_ids_slot()
            .lock()
            .unwrap_or_else(|err| err.into_inner());
        ids.extend(active_guard.iter().cloned());
    }
    for raw in extra_exclude {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            ids.insert(trimmed.to_string());
        }
    }
    ids
}

fn is_agent_thread(thread: &Value) -> bool {
    thread
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
}

fn thread_parent_id(thread: &Value) -> Option<&str> {
    thread
        .get("parentThreadId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn thread_last_activity_ms(thread: &Value) -> Option<i64> {
    thread
        .get("updatedAtUnixMs")
        .and_then(Value::as_i64)
        .filter(|&ts| ts > 0)
        .or_else(|| {
            thread
                .get("createdAtUnixMs")
                .and_then(Value::as_i64)
                .filter(|&ts| ts > 0)
        })
}

struct ThreadEvalMeta<'a> {
    id: &'a str,
    parent_id: Option<&'a str>,
    is_agent: bool,
    is_archived: bool,
    is_pinned: bool,
    is_unread: bool,
    is_live: bool,
    is_open: bool,
    is_inactive_enough: bool,
}

/// Pure deterministic evaluator returning all threads eligible for soft auto-archiving
/// at `now_ms` for the given inactivity threshold in days.
pub fn evaluate_auto_archive_candidates<FRuntime, FSubagent>(
    items: &[Value],
    now_ms: i64,
    inactive_days: u32,
    protected_open_ids: &HashSet<String>,
    mut is_runtime_active: FRuntime,
    mut has_live_subagent: FSubagent,
) -> Vec<AutoArchiveCandidate>
where
    FRuntime: FnMut(&str) -> bool,
    FSubagent: FnMut(&str, &Value) -> bool,
{
    let days = clamp_inactive_days(inactive_days);
    let cutoff_ms = now_ms.saturating_sub(i64::from(days).saturating_mul(MS_PER_DAY));

    let mut metas: Vec<ThreadEvalMeta<'_>> = Vec::with_capacity(items.len());
    let mut by_id: HashMap<&str, usize> = HashMap::with_capacity(items.len());

    for thread in items {
        let Some(id) = thread
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let is_archived = archived_at_ms(thread).is_some();
        let is_pinned = thread.get("pinned").and_then(Value::as_bool) == Some(true);
        let is_unread = thread.get("unread").and_then(Value::as_bool) == Some(true);
        let status = thread
            .get("status")
            .and_then(Value::as_str)
            .unwrap_or("idle");
        let is_status_active = matches!(status, "running" | "waiting" | "pendingApproval");
        let has_pending_approval = thread
            .get("pendingApproval")
            .is_some_and(|v| !v.is_null());
        let has_pending_input = thread
            .get("pendingUserInput")
            .is_some_and(|v| !v.is_null());
        let has_queued_runs = thread
            .get("queuedRuns")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        let is_live = is_status_active
            || has_pending_approval
            || has_pending_input
            || has_queued_runs
            || (!is_archived && (is_runtime_active(id) || has_live_subagent(id, thread)));
        let is_open = protected_open_ids.contains(id);
        let is_inactive_enough =
            thread_last_activity_ms(thread).is_some_and(|ts| ts <= cutoff_ms);

        let idx = metas.len();
        by_id.insert(id, idx);
        metas.push(ThreadEvalMeta {
            id,
            parent_id: thread_parent_id(thread),
            is_agent: is_agent_thread(thread),
            is_archived,
            is_pinned,
            is_unread,
            is_live,
            is_open,
            is_inactive_enough,
        });
    }

    // Any live, open, pinned, or unread child protects all of its ancestors.
    let mut protected_by_descendant: HashSet<&str> = HashSet::new();
    for meta in &metas {
        if meta.is_archived {
            continue;
        }
        if meta.is_live || meta.is_open || meta.is_pinned || meta.is_unread {
            let mut cursor = meta.parent_id;
            let mut hops = 0usize;
            while let Some(pid) = cursor {
                if hops >= MAX_ANCESTOR_HOPS || !protected_by_descendant.insert(pid) {
                    break;
                }
                hops += 1;
                cursor = by_id.get(pid).and_then(|&idx| metas[idx].parent_id);
            }
        }
    }

    let base_eligible: Vec<bool> = metas
        .iter()
        .map(|m| {
            !m.is_archived
                && !m.is_pinned
                && !m.is_unread
                && !m.is_live
                && !m.is_open
                && !protected_by_descendant.contains(m.id)
                && m.is_inactive_enough
        })
        .collect();

    // Never archive a subagent child out from under an unarchived, ineligible parent.
    let mut candidates = Vec::new();
    for (idx, meta) in metas.iter().enumerate() {
        if !base_eligible[idx] {
            continue;
        }
        let mut blocked_by_parent = false;
        let mut cursor = meta.parent_id;
        let mut hops = 0usize;
        while let Some(pid) = cursor {
            if hops >= MAX_ANCESTOR_HOPS {
                break;
            }
            hops += 1;
            let Some(&parent_idx) = by_id.get(pid) else {
                break;
            };
            let parent = &metas[parent_idx];
            if !parent.is_archived && !base_eligible[parent_idx] {
                blocked_by_parent = true;
                break;
            }
            cursor = parent.parent_id;
        }
        if !blocked_by_parent {
            candidates.push(AutoArchiveCandidate {
                id: meta.id.to_string(),
                is_agent: meta.is_agent,
            });
        }
    }

    candidates
}

pub fn preview_inactive_threads(
    inactive_days_override: Option<u32>,
    exclude_thread_ids: &[String],
) -> AutoArchivePreview {
    let settings = current_auto_archive_settings();
    let days = clamp_inactive_days(inactive_days_override.unwrap_or(settings.inactive_days));
    let protected = protected_open_thread_ids(exclude_thread_ids);
    let now = now_ms();
    let candidates = {
        let items = threads().lock().unwrap_or_else(|err| err.into_inner());
        evaluate_auto_archive_candidates(
            &items,
            now,
            days,
            &protected,
            is_thread_runtime_active,
            has_live_subagent_activity,
        )
    };
    let agent_count = candidates.iter().filter(|c| c.is_agent).count();
    let total_count = candidates.len();
    let sidebar_count = total_count.saturating_sub(agent_count);
    AutoArchivePreview {
        total_count,
        sidebar_count,
        agent_count,
        inactive_days: days,
    }
}

pub fn sweep_inactive_threads(
    inactive_days_override: Option<u32>,
    exclude_thread_ids: &[String],
    respect_enabled: bool,
) -> AutoArchiveSweepResult {
    let _sweep_guard = sweep_lock().lock().unwrap_or_else(|err| err.into_inner());
    let settings = current_auto_archive_settings();
    if respect_enabled && !settings.enabled {
        return AutoArchiveSweepResult {
            archived_count: 0,
            sidebar_count: 0,
            agent_count: 0,
            archived_ids: Vec::new(),
        };
    }
    let days = clamp_inactive_days(inactive_days_override.unwrap_or(settings.inactive_days));
    let protected_initial = protected_open_thread_ids(exclude_thread_ids);
    let initial_ids: Vec<String> = {
        let items = threads().lock().unwrap_or_else(|err| err.into_inner());
        evaluate_auto_archive_candidates(
            &items,
            now_ms(),
            days,
            &protected_initial,
            is_thread_runtime_active,
            has_live_subagent_activity,
        )
        .into_iter()
        .map(|c| c.id)
        .collect()
    };

    if initial_ids.is_empty() {
        return AutoArchiveSweepResult {
            archived_count: 0,
            sidebar_count: 0,
            agent_count: 0,
            archived_ids: Vec::new(),
        };
    }

    // Hydrate stub threads outside the `threads()` lock to keep lock order safe.
    for id in &initial_ids {
        let _ = crate::persist::hydrate_thread(id);
    }

    // Re-evaluate under the lock after hydration so threads opened/pinned/resumed mid-flight stay safe.
    let protected_final = protected_open_thread_ids(exclude_thread_ids);
    let now = now_ms();
    let mut archived_ids = Vec::new();
    let mut sidebar_count = 0usize;
    let mut agent_count = 0usize;

    {
        let mut items = threads().lock().unwrap_or_else(|err| err.into_inner());
        let confirmed: HashSet<String> = evaluate_auto_archive_candidates(
            &items,
            now,
            days,
            &protected_final,
            is_thread_runtime_active,
            has_live_subagent_activity,
        )
        .into_iter()
        .map(|c| c.id)
        .collect();

        if !confirmed.is_empty() {
            for thread in items.iter_mut() {
                let Some(id) = thread
                    .get("id")
                    .and_then(Value::as_str)
                    .map(|s| s.to_string())
                else {
                    continue;
                };
                if !confirmed.contains(&id) {
                    continue;
                }
                let is_agent = is_agent_thread(thread);
                // Set archivedAtUnixMs before touch() so FTS5 immediately indexes archived = 1.
                thread["archivedAtUnixMs"] = json!(now);
                touch(thread);
                archived_ids.push(id);
                if is_agent {
                    agent_count += 1;
                } else {
                    sidebar_count += 1;
                }
            }
        }
    }

    let archived_count = archived_ids.len();
    if archived_count > 0 {
        crate::persist::persist_threads_only_async();
        if let Some(app) = crate::get_app_handle() {
            let _ = app.emit(
                "chat:thread-updated",
                json!({ "autoArchivedCount": archived_count }),
            );
        }
    }

    AutoArchiveSweepResult {
        archived_count,
        sidebar_count,
        agent_count,
        archived_ids,
    }
}

/// Spawns one process-wide background watcher that runs an auto-archive sweep
/// shortly after startup (once persisted threads are loaded) and then hourly.
pub fn start_auto_archive_watcher() {
    static STARTED: OnceLock<()> = OnceLock::new();
    if STARTED.set(()).is_err() {
        return;
    }
    let _ = std::thread::Builder::new()
        .name("kite-auto-archive".to_string())
        .spawn(|| {
            std::thread::sleep(Duration::from_secs(STARTUP_SWEEP_DELAY_SECS));
            let _ = crate::persist::initial_state();
            let _ = sweep_inactive_threads(None, &[], true);
            loop {
                std::thread::sleep(Duration::from_secs(HOURLY_SWEEP_INTERVAL_SECS));
                let _ = sweep_inactive_threads(None, &[], true);
            }
        });
}

#[tauri::command]
pub fn get_chat_auto_archive_settings() -> Result<ChatAutoArchiveSettings, String> {
    Ok(current_auto_archive_settings())
}

#[tauri::command]
pub fn set_chat_auto_archive_settings(
    enabled: Option<bool>,
    inactive_days: Option<u32>,
) -> Result<ChatAutoArchiveSettings, String> {
    let mut guard = lock_settings_cache();
    let path = auto_archive_settings_path();
    let mut next = guard.unwrap_or_else(|| load_auto_archive_settings_at(&path));
    if let Some(flag) = enabled {
        next.enabled = flag;
    }
    if let Some(days) = inactive_days {
        next.inactive_days = clamp_inactive_days(days);
    }
    let normalized = next.normalized();
    save_auto_archive_settings_at(&path, normalized)?;
    *guard = Some(normalized);
    Ok(normalized)
}

#[tauri::command]
pub async fn preview_chat_auto_archive(
    inactive_days: Option<u32>,
    exclude_thread_ids: Option<Vec<String>>,
) -> Result<AutoArchivePreview, String> {
    let excludes = exclude_thread_ids.unwrap_or_default();
    tokio::task::spawn_blocking(move || preview_inactive_threads(inactive_days, &excludes))
        .await
        .map_err(|err| format!("Failed computing auto-archive preview: {err}"))
}

#[tauri::command]
pub async fn run_chat_auto_archive_now(
    inactive_days: Option<u32>,
    exclude_thread_ids: Option<Vec<String>>,
) -> Result<AutoArchiveSweepResult, String> {
    let excludes = exclude_thread_ids.unwrap_or_default();
    tokio::task::spawn_blocking(move || sweep_inactive_threads(inactive_days, &excludes, false))
        .await
        .map_err(|err| format!("Failed running auto-archive sweep: {err}"))
}

#[tauri::command]
pub fn set_chat_auto_archive_active_threads(thread_ids: Vec<String>) -> Result<(), String> {
    set_active_thread_ids(thread_ids);
    Ok(())
}

#[cfg(test)]
#[path = "auto_archive_tests.rs"]
mod tests;
