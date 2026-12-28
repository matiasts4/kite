use crate::chat::threads::{
    apply_derived_title_if_needed, archived_at_ms, blank_thread, has_live_subagent_activity,
    hydrate_thread_binding, is_human_user_item, is_placeholder_title, summary_of_with_session, touch,
};
use crate::chat::utils::{clip_title, now_ms};
use crate::persist::{last_provider, persist_async, routines, threads};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::{Arc, Mutex, OnceLock};

pub const MAX_PROJECTION_ENTRIES: usize = 24;
pub const MAX_PROJECTION_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_CHANGED_FILES_CACHE_ENTRIES: usize = 256;

#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub struct ProjectionKey {
    pub thread_id: String,
    pub revision: String,
    pub session_state: String,
    pub is_warm: bool,
    pub status: String,
    pub tail_limit: Option<usize>,
    pub before_index: Option<usize>,
}

struct CachedProjection {
    value: Arc<Value>,
    bytes: usize,
}

#[derive(Default)]
struct ProjectionCache {
    entries: HashMap<ProjectionKey, CachedProjection>,
    order: VecDeque<ProjectionKey>,
    total_bytes: usize,
}

impl ProjectionCache {
    fn get(&mut self, key: &ProjectionKey) -> Option<Arc<Value>> {
        let value = Arc::clone(&self.entries.get(key)?.value);
        if let Some(pos) = self.order.iter().position(|k| k == key) {
            self.order.remove(pos);
            self.order.push_back(key.clone());
        }
        Some(value)
    }

    fn insert(&mut self, key: ProjectionKey, value: Arc<Value>) {
        let bytes = estimate_value_bytes(&value);
        if bytes > MAX_PROJECTION_BYTES {
            return;
        }
        if let Some(prev) = self.entries.remove(&key) {
            self.total_bytes = self.total_bytes.saturating_sub(prev.bytes);
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
            }
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, CachedProjection { value, bytes });
        self.total_bytes += bytes;
        while self.entries.len() > MAX_PROJECTION_ENTRIES || self.total_bytes > MAX_PROJECTION_BYTES {
            let Some(oldest) = self.order.pop_front() else { break };
            if let Some(removed) = self.entries.remove(&oldest) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
            }
        }
    }

    fn invalidate_thread(&mut self, thread_id: &str) {
        self.order.retain(|k| k.thread_id != thread_id);
        let doomed: Vec<ProjectionKey> = self.entries.keys().filter(|k| k.thread_id == thread_id).cloned().collect();
        for key in doomed {
            if let Some(removed) = self.entries.remove(&key) {
                self.total_bytes = self.total_bytes.saturating_sub(removed.bytes);
            }
        }
    }
}

#[derive(Default)]
struct ChangedFilesSummaryCache {
    entries: HashMap<(String, String), Arc<Value>>,
    order: VecDeque<(String, String)>,
}

impl ChangedFilesSummaryCache {
    fn snapshot(&self) -> HashMap<(String, String), Arc<Value>> {
        self.entries.clone()
    }

    fn insert(&mut self, thread_id: String, revision: String, summary: Value) {
        let key = (thread_id, revision);
        let arc_val = Arc::new(summary);
        if self.entries.contains_key(&key) {
            if let Some(pos) = self.order.iter().position(|k| k == &key) {
                self.order.remove(pos);
                self.order.push_back(key.clone());
            }
            self.entries.insert(key, arc_val);
            return;
        }
        self.order.push_back(key.clone());
        self.entries.insert(key, arc_val);
        while self.entries.len() > MAX_CHANGED_FILES_CACHE_ENTRIES {
            let Some(oldest) = self.order.pop_front() else { break };
            self.entries.remove(&oldest);
        }
    }

    fn invalidate_thread(&mut self, thread_id: &str) {
        self.order.retain(|(id, _)| id != thread_id);
        self.entries.retain(|(id, _), _| id != thread_id);
    }
}

fn changed_files_cache() -> &'static Mutex<ChangedFilesSummaryCache> {
    static CELL: OnceLock<Mutex<ChangedFilesSummaryCache>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(ChangedFilesSummaryCache::default()))
}

fn projection_cache() -> &'static Mutex<ProjectionCache> {
    static CELL: OnceLock<Mutex<ProjectionCache>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(ProjectionCache::default()))
}

fn inflight_repairs() -> &'static Mutex<HashSet<String>> {
    static CELL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

fn str_field<'a>(v: &'a Value, k: &str) -> Option<&'a str> { v.get(k).and_then(Value::as_str) }
fn bool_field(v: &Value, k: &str) -> bool { v.get(k).and_then(Value::as_bool).unwrap_or(false) }
fn i64_field(v: &Value, k: &str) -> Option<i64> { v.get(k).and_then(Value::as_i64) }
fn non_empty_str<'a>(v: &'a Value, k: &str) -> Option<&'a str> { str_field(v, k).map(str::trim).filter(|s| !s.is_empty()) }

fn estimate_value_bytes(val: &Value) -> usize {
    match val {
        Value::Null | Value::Bool(_) | Value::Number(_) => 16,
        Value::String(s) => 24 + s.len(),
        Value::Array(arr) => 24 + arr.iter().map(estimate_value_bytes).sum::<usize>(),
        Value::Object(map) => 32 + map.iter().map(|(k, v)| 24 + k.len() + estimate_value_bytes(v)).sum::<usize>(),
    }
}

pub fn invalidate_thread_projection_cache(thread_id: &str) {
    if !thread_id.trim().is_empty() {
        if let Ok(mut cache) = projection_cache().lock() { cache.invalidate_thread(thread_id); }
        if let Ok(mut cf_cache) = changed_files_cache().lock() { cf_cache.invalidate_thread(thread_id); }
    }
}

/// Evicts cached projections for threads not currently active/hydrated so
/// idle renderer switches never keep 10-24 MB of duplicate projection JSON in RAM.
pub fn prune_idle_projection_cache() -> usize {
    let Ok(mut cache) = projection_cache().lock() else {
        return 0;
    };
    let before = cache.entries.len();
    if before <= 4 {
        return 0;
    }
    while cache.entries.len() > 4 {
        let Some(oldest) = cache.order.pop_front() else {
            break;
        };
        if let Some(removed) = cache.entries.remove(&oldest) {
            cache.total_bytes = cache.total_bytes.saturating_sub(removed.bytes);
        }
    }
    before.saturating_sub(cache.entries.len())
}

#[cfg(test)]
pub(crate) fn clear_projection_cache_for_tests() {
    if let Ok(mut c) = projection_cache().lock() { c.entries.clear(); c.order.clear(); c.total_bytes = 0; }
}

#[cfg(test)]
pub(crate) fn projection_cache_stats() -> (usize, usize) {
    projection_cache().lock().map(|c| (c.entries.len(), c.total_bytes)).unwrap_or((0, 0))
}

struct RepairGuard(String);
impl Drop for RepairGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = inflight_repairs().lock() { set.remove(&self.0); }
    }
}

pub fn schedule_background_thread_repair(thread_id: &str, snapshot_revision: Option<String>, stale_cutoff_ms: i64) {
    if thread_id.trim().is_empty() { return; }
    {
        let Ok(mut set) = inflight_repairs().lock() else { return };
        if !set.insert(thread_id.to_string()) { return; }
    }
    let tid = thread_id.to_string();
    let res = std::thread::Builder::new().name("kite-thread-repair".to_string()).spawn(move || {
        let _guard = RepairGuard(tid.clone());
        run_background_thread_repair(&tid, snapshot_revision.as_deref(), stale_cutoff_ms);
    });
    if res.is_err() {
        if let Ok(mut set) = inflight_repairs().lock() { set.remove(thread_id); }
    }
}

fn run_background_thread_repair(thread_id: &str, snapshot_revision: Option<&str>, stale_cutoff_ms: i64) {
    if crate::chat::runtime::is_thread_runtime_active(thread_id) { return; }
    crate::persist::hydrate_thread(thread_id);
    let (compacted_runs, mut thread_copy) = {
        let Ok(mut items) = threads().lock() else { return };
        let compacted = crate::chat::subagents::compact_settled_child_backed_run_items(items.as_mut_slice(), thread_id);
        let Some(stored) = items.iter_mut().find(|t| str_field(t, "id") == Some(thread_id)) else { return };
        if compacted {
            touch(stored);
        } else if str_field(stored, "revision") != snapshot_revision || str_field(stored, "status") == Some("running") {
            return;
        }
        (compacted, stored.clone())
    };

    let hydrated = crate::chat::subagents::hydrate_antigravity_subagents_on_load(&mut thread_copy);
    let runtime_now_active = crate::chat::runtime::is_thread_runtime_active(thread_id);
    let is_stale = i64_field(&thread_copy, "updatedAtUnixMs").is_none_or(|ts| ts <= stale_cutoff_ms);
    let can_heal = !runtime_now_active
        && is_stale
        && thread_copy.get("pendingApproval").is_none_or(Value::is_null)
        && thread_copy.get("pendingUserInput").is_none_or(Value::is_null)
        && !has_live_subagent_activity(thread_id, &thread_copy);
    if runtime_now_active || (!compacted_runs && !hydrated && !can_heal) { return; }

    let next_rev = {
        let Ok(mut items) = threads().lock() else { return };
        let child_states: HashMap<String, (String, bool)> = if can_heal {
            items.iter().filter_map(|t| {
                let id = str_field(t, "id")?;
                let st = str_field(t, "status").unwrap_or("idle");
                let fresh = i64_field(t, "updatedAtUnixMs").is_some_and(|ts| ts > stale_cutoff_ms);
                Some((id.to_string(), (st.to_string(), fresh)))
            }).collect()
        } else { HashMap::new() };
        let Some(stored) = items.iter_mut().find(|t| str_field(t, "id") == Some(thread_id)) else { return };
        let rev_ok = compacted_runs || str_field(stored, "revision") == snapshot_revision;
        if !rev_ok || str_field(stored, "status") == Some("running") {
            compacted_runs.then(|| str_field(stored, "revision").unwrap_or("").to_string())
        } else {
            let mut mutated = false;
            if hydrated {
                for field in ["items", "subagentRuns", "swarmState"] {
                    if let Some(v) = thread_copy.get(field) { stored[field] = v.clone(); }
                }
                mutated = true;
            }
            if can_heal && !has_fresh_running_child(stored, &child_states) {
                mutated |= heal_child_runs_from_states(stored, &child_states);
                mutated |= crate::chat::runtime::heal_orphaned_thread_with_options(stored, false, true);
            }
            if mutated { touch(stored); }
            (compacted_runs || mutated).then(|| str_field(stored, "revision").unwrap_or("").to_string())
        }
    };

    if let Some(rev) = next_rev {
        invalidate_thread_projection_cache(thread_id);
        persist_async();
        if let Some(app) = crate::get_app_handle() {
            use tauri::Emitter;
            let _ = app.emit("chat-thread-repaired", json!({ "threadId": thread_id, "revision": rev }));
        }
    }
}

fn has_fresh_running_child(stored: &Value, child_states: &HashMap<String, (String, bool)>) -> bool {
    stored.get("subagentRuns").and_then(Value::as_array).is_some_and(|runs| {
        runs.iter().any(|r| {
            !matches!(str_field(r, "status"), Some("completed" | "failed" | "killed"))
                && non_empty_str(r, "childThreadId").is_some_and(|cid| {
                    child_states.get(cid).is_some_and(|(st, fresh)| *fresh && matches!(st.as_str(), "running" | "waiting"))
                })
        })
    })
}

fn heal_child_runs_from_states(stored: &mut Value, child_states: &HashMap<String, (String, bool)>) -> bool {
    let now = now_ms();
    let mut mutated = false;
    if let Some(runs) = stored.get_mut("subagentRuns").and_then(Value::as_array_mut) {
        for run in runs.iter_mut() {
            if matches!(str_field(run, "status"), Some("completed" | "failed" | "killed")) { continue; }
            let Some(cid) = non_empty_str(run, "childThreadId") else { continue };
            let next_status = match child_states.get(cid).map(|(s, _)| s.as_str()) {
                Some("idle") => "completed",
                Some("error") => "failed",
                _ => continue,
            };
            run["status"] = json!(next_status);
            run["updatedAtUnixMs"] = json!(now);
            if run.get("completedAtUnixMs").is_none_or(Value::is_null) { run["completedAtUnixMs"] = json!(now); }
            mutated = true;
        }
    }
    mutated
}

fn query_session_status(thread_id: &str) -> (bool, String) {
    crate::chat::runtime::session_manager()
        .lock()
        .ok()
        .and_then(|mgr| mgr.status(thread_id))
        .map(|rec| {
            let warm = rec.is_warm();
            let state = if warm && rec.is_idle() { "warm".to_string() } else { rec.state.as_str().to_string() };
            (warm, state)
        })
        .unwrap_or_else(|| (false, "sleeping".to_string()))
}

pub fn load_thread_fast(thread_id: &str, profile_id: Option<&str>, title: &str) -> Value {
    let runtime_active = crate::chat::runtime::is_thread_runtime_active(thread_id);
    crate::persist::hydrate_thread(thread_id);
    let stale_cutoff_ms = now_ms().saturating_sub(5_000);
    let mut items = threads().lock().unwrap();
    let mut thread = if let Some(thread) = items.iter_mut().find(|t| str_field(t, "id") == Some(thread_id)) {
        let mut mutated = false;
        if crate::chat::runtime::post_reply::heal_persisted_connection_loss_after_reply(thread) {
            touch(thread);
            mutated = true;
        }
        let is_stale = i64_field(thread, "updatedAtUnixMs").is_none_or(|ts| ts <= stale_cutoff_ms);
        if !runtime_active && is_stale && crate::chat::runtime::heal_orphaned_running_thread(thread, false) {
            touch(thread);
            mutated = true;
        }
        if apply_derived_title_if_needed(thread, "generated", false) { mutated = true; }
        let cloned = thread.clone();
        drop(items);
        if mutated { persist_async(); }
        cloned
    } else {
        drop(items);
        let provider = last_provider().lock().unwrap().clone();
        let created = blank_thread(thread_id, profile_id, title, &provider, None);
        let mut relocked = threads().lock().unwrap();
        if let Some(existing) = relocked.iter().find(|t| str_field(t, "id") == Some(thread_id)) {
            existing.clone()
        } else {
            relocked.push(created.clone());
            drop(relocked);
            persist_async();
            created
        }
    };

    if let Some(rid) = non_empty_str(&thread, "routineId").map(str::to_string) {
        if is_placeholder_title(str_field(&thread, "title").unwrap_or("")) {
            let resolved_name = routines().lock().ok().and_then(|list| {
                list.iter()
                    .find(|r| str_field(r, "id") == Some(rid.as_str()))
                    .and_then(|r| non_empty_str(r, "name"))
                    .map(str::to_string)
            });
            let healed_title = resolved_name.map(|n| clip_title(&format!("Routine: {n}"))).unwrap_or_else(|| "Routine".to_string());
            if let Ok(mut relocked) = threads().lock() {
                if let Some(stored) = relocked.iter_mut().find(|t| str_field(t, "id") == Some(thread_id)) {
                    stored["title"] = json!(healed_title);
                    stored["titleOrigin"] = json!("routine");
                    touch(stored);
                    thread = stored.clone();
                }
            }
            persist_async();
        }
    }

    let is_running_status = str_field(&thread, "status") == Some("running");
    let (is_warm, session_state) = query_session_status(thread_id);
    thread["sessionState"] = json!(session_state);
    thread["isWarm"] = json!(is_warm);
    thread["isSettled"] = json!(!is_warm && !is_running_status);
    hydrate_thread_binding(&mut thread);

    let snapshot_revision = str_field(&thread, "revision").map(str::to_string);
    if !runtime_active {
        schedule_background_thread_repair(thread_id, snapshot_revision, stale_cutoff_ms);
    }
    thread
}

const MIN_INITIAL_TAIL_USER_TURNS: usize = 2;
const INITIAL_TAIL_WIDEN_THRESHOLD: usize = 32;
const MAX_TURN_INDEX_PROMPT_CHARS: usize = 480;
const MAX_TURN_INDEX_ASSISTANT_CHARS: usize = 420;
const MAX_TURN_INDEX_WORK_CHARS: usize = 120;

fn clip_preview_chars(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() || max_chars == 0 {
        return String::new();
    }
    let mut out = String::new();
    for ch in trimmed.chars().take(max_chars) {
        out.push(ch);
    }
    out.trim_end().to_string()
}

fn is_protocol_only_assistant_line(trimmed: &str) -> bool {
    trimmed.starts_with('{')
        && trimmed.ends_with('}')
        && trimmed.contains("\"type\"")
        && (trimmed.contains("\"step-finish\"")
            || trimmed.contains("\"step_finish\"")
            || trimmed.contains("\"tool-call\"")
            || trimmed.contains("\"tokens\"")
            || trimmed.contains("\"sessionID\""))
}

fn append_assistant_preview(buf: &mut String, buf_chars: &mut usize, raw_text: &str) {
    if *buf_chars >= MAX_TURN_INDEX_ASSISTANT_CHARS {
        return;
    }
    for line in raw_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || is_protocol_only_assistant_line(trimmed) {
            continue;
        }
        if !buf.is_empty() {
            if *buf_chars >= MAX_TURN_INDEX_ASSISTANT_CHARS {
                return;
            }
            buf.push(' ');
            *buf_chars += 1;
        }
        for ch in trimmed.chars() {
            if *buf_chars >= MAX_TURN_INDEX_ASSISTANT_CHARS {
                return;
            }
            buf.push(ch);
            *buf_chars += 1;
        }
    }
}

/// Builds lightweight turn summaries for genuine human user turns occurring before `start`
/// so collapsed/tail-sliced threads still render the full lateral turn rail without sending
/// full historical item payloads.
pub fn build_earlier_turn_index(full_items: &[Value], start: usize) -> Vec<Value> {
    let slice_start = start.min(full_items.len());
    if slice_start == 0 {
        return Vec::new();
    }
    let user_indices: Vec<usize> = full_items
        .iter()
        .enumerate()
        .filter_map(|(idx, item)| is_human_user_item(item).then_some(idx))
        .collect();
    if user_indices.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::new();
    for (t_idx, &user_idx) in user_indices.iter().enumerate() {
        if user_idx >= slice_start {
            break;
        }
        let user_item = &full_items[user_idx];
        let Some(user_id) = non_empty_str(user_item, "id") else {
            continue;
        };
        let end_idx = user_indices
            .get(t_idx + 1)
            .copied()
            .unwrap_or(full_items.len());

        let prompt_text = clip_preview_chars(
            str_field(user_item, "text").unwrap_or(""),
            MAX_TURN_INDEX_PROMPT_CHARS,
        );
        let has_attachments = user_item
            .get("attachments")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());
        let created_at = i64_field(user_item, "createdAtUnixMs").unwrap_or(0);

        let mut assistant_buf = String::new();
        let mut assistant_chars = 0usize;
        let mut work_count = 0usize;
        let mut last_work_label: Option<&str> = None;

        for next in &full_items[(user_idx + 1)..end_idx] {
            match str_field(next, "kind") {
                Some("assistant") => {
                    if let Some(txt) = str_field(next, "text") {
                        append_assistant_preview(&mut assistant_buf, &mut assistant_chars, txt);
                    }
                }
                Some("tool" | "command" | "reasoning") => {
                    work_count += 1;
                    if let Some(label) = non_empty_str(next, "title")
                        .or_else(|| non_empty_str(next, "summary"))
                        .or_else(|| non_empty_str(next, "filePath"))
                    {
                        last_work_label = Some(label);
                    }
                }
                _ => {}
            }
        }

        let assistant_preview = assistant_buf.trim().to_string();
        let mut entry = serde_json::Map::new();
        entry.insert("userItemId".into(), json!(user_id));
        entry.insert("promptText".into(), json!(prompt_text));
        if !assistant_preview.is_empty() {
            entry.insert("assistantPreview".into(), json!(assistant_preview));
        }
        if has_attachments {
            entry.insert("hasAttachments".into(), json!(true));
        }
        if assistant_preview.is_empty() && work_count > 0 {
            entry.insert("hasWorkItems".into(), json!(true));
            if let Some(work_label) = last_work_label {
                let clipped = clip_preview_chars(work_label, MAX_TURN_INDEX_WORK_CHARS);
                if !clipped.is_empty() {
                    entry.insert("workPreview".into(), json!(clipped));
                }
            }
        }
        if created_at > 0 {
            entry.insert("createdAtUnixMs".into(), json!(created_at));
        }
        out.push(Value::Object(entry));
    }
    out
}

pub fn summarize_changed_file_entries(items: &[Value], runs: &[Value]) -> Value {
    crate::chat::subagents::summarize_changed_files_from_items_and_runs(items, runs)
        .and_then(|v| v.get("files").cloned())
        .unwrap_or_else(|| json!([]))
}

pub fn extract_tail_slice_projections(
    obj: &serde_json::Map<String, Value>,
    start: usize,
) -> (Vec<Value>, Value, Value) {
    let empty: &[Value] = &[];
    let items = obj.get("items").and_then(Value::as_array).map_or(empty, Vec::as_slice);
    let runs = obj.get("subagentRuns").and_then(Value::as_array).map_or(empty, Vec::as_slice);
    let prefix_end = start.min(items.len());
    (
        build_earlier_turn_index(items, prefix_end),
        summarize_changed_file_entries(items, runs),
        summarize_changed_file_entries(&items[..prefix_end], &[]),
    )
}

pub fn apply_tail_slice(thread: Value, tail_limit: Option<usize>, before_index: Option<usize>) -> Value {
    apply_tail_slice_with_min_turns(thread, tail_limit, before_index, 0)
}

pub fn apply_tail_slice_with_min_turns(
    mut thread: Value,
    tail_limit: Option<usize>,
    before_index: Option<usize>,
    min_user_turns: usize,
) -> Value {
    let Some(limit) = tail_limit.filter(|&l| l > 0) else { return thread };
    let full_items = thread.get("items").and_then(Value::as_array);
    let total = full_items.map_or(0, Vec::len);
    let end = before_index.map(|b| b.min(total)).unwrap_or(total);
    let mut start = end.saturating_sub(limit);
    // On initial tail load of heavy-tool threads, widen the slice up to 3x `limit`
    // so at least `min_user_turns` human user turns stay visible instead of cutting mid-turn.
    if before_index.is_none() && min_user_turns > 0 && start > 0 {
        if let Some(items) = full_items {
            let floor = end.saturating_sub(limit.saturating_mul(3));
            let mut user_turns = items[start..end].iter().filter(|it| is_human_user_item(it)).count();
            while start > floor && user_turns < min_user_turns {
                start -= 1;
                if is_human_user_item(&items[start]) {
                    user_turns += 1;
                }
            }
        }
    }
    let empty_runs: &[Value] = &[];
    let runs_slice = thread
        .get("subagentRuns")
        .and_then(Value::as_array)
        .map_or(empty_runs, Vec::as_slice);
    let (changed_files, earlier_changed_files, last_turn_at, earlier_turns) = if start > 0 {
        full_items
            .map(|items| {
                let turn_idx = items.iter().rposition(is_human_user_item);
                let files = summarize_changed_file_entries(items, runs_slice);
                let earlier_files = summarize_changed_file_entries(&items[..start], &[]);
                let ts = turn_idx.and_then(|i| items[i].get("createdAtUnixMs").and_then(Value::as_i64));
                let earlier = build_earlier_turn_index(items, start);
                (Some(files), Some(earlier_files), ts, earlier)
            })
            .unwrap_or((None, None, None, Vec::new()))
    } else {
        (None, None, None, Vec::new())
    };
    let sliced = full_items.map(|items| items[start..end].to_vec()).unwrap_or_default();
    if let Some(obj) = thread.as_object_mut() {
        obj.insert("items".into(), Value::Array(sliced));
        obj.insert("totalItemsCount".into(), json!(total));
        obj.insert("totalItems".into(), json!(total));
        obj.insert("loadedFromIndex".into(), json!(start));
        obj.insert("hasEarlierItems".into(), json!(start > 0));
        obj.insert("truncated".into(), json!(start > 0));
        if let Some(files) = changed_files { obj.insert("changedFilesSummary".into(), files); }
        if let Some(earlier_files) = earlier_changed_files {
            obj.insert("earlierChangedFilesSummary".into(), earlier_files);
        } else {
            obj.remove("earlierChangedFilesSummary");
        }
        if let Some(ts) = last_turn_at { obj.insert("lastTurnAtUnixMs".into(), json!(ts)); }
        if !earlier_turns.is_empty() {
            obj.insert("earlierTurnIndex".into(), Value::Array(earlier_turns));
        } else {
            obj.remove("earlierTurnIndex");
        }
    }
    thread
}

fn opt_trimmed_str<'a>(v: Option<&'a Value>) -> Option<&'a str> {
    v.and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty())
}

/// Returns true only when `patch` would actually mutate a stored hydrated thread,
/// skipping redundant `configure_thread` + synchronous `persist()` calls on repeat sends.
pub fn launch_choices_need_configure(
    thread_id: &str,
    patch: &serde_json::Map<String, Value>,
) -> bool {
    let Ok(items) = threads().lock() else { return true; };
    let Some(stored) = items.iter().find(|t| str_field(t, "id") == Some(thread_id)) else {
        return true;
    };
    if crate::persist::is_thread_stub(stored) {
        return true;
    }
    if let Some(provider) = patch.get("provider").and_then(Value::as_str) {
        if str_field(stored, "provider") != Some(provider) {
            return true;
        }
    }
    if let Some(mode) = patch.get("mode").and_then(Value::as_str) {
        if str_field(stored, "mode") != Some(mode)
            || str_field(stored, "modeSource") != Some("user")
        {
            return true;
        }
    }
    if let Some(model) = patch.get("model") {
        if opt_trimmed_str(Some(model)) != opt_trimmed_str(stored.get("model")) {
            return true;
        }
    }
    if let Some(effort) = patch.get("effort") {
        if opt_trimmed_str(Some(effort)) != opt_trimmed_str(stored.get("effort")) {
            return true;
        }
    }
    if let Some(orchestrator) = patch.get("orchestrator") {
        let stored_orch = stored.get("orchestrator").unwrap_or(&Value::Null);
        if stored_orch != orchestrator {
            return true;
        }
    }
    false
}

/// Projects `response["thread"]` for IPC (stripping nested subagent transcript blobs)
/// and applies optional `tailLimit` / `tailItems` slicing requested by the UI.
pub fn project_started_turn_response(mut response: Value, req: Option<&Value>) -> Value {
    let tail_limit = req
        .and_then(|r| r.get("tailLimit").or_else(|| r.get("tailItems")))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .filter(|&l| l > 0);
    if let Some(obj) = response.as_object_mut() {
        if let Some(raw_thread) = obj.remove("thread") {
            if raw_thread.is_object() {
                let projected = crate::chat::subagents::project_thread_for_ipc(raw_thread);
                let sliced = apply_tail_slice(projected, tail_limit, None);
                obj.insert("thread".into(), sliced);
            } else {
                obj.insert("thread".into(), raw_thread);
            }
        }
    }
    response
}

pub fn load_chat_thread_projected(
    thread_id: &str,
    profile_id: Option<&str>,
    title: &str,
    tail_limit: Option<usize>,
    before_index: Option<usize>,
) -> Value {
    let norm_tail = tail_limit.filter(|&l| l > 0);
    let norm_before = norm_tail.and(before_index);
    let (is_warm, session_state) = query_session_status(thread_id);
    // Strict lock order: acquire threads(), copy lightweight key fields, DROP threads(),
    // and only then touch projection_cache(). Never nest these mutexes.
    let maybe_key = threads().lock().ok().and_then(|items| {
        items
            .iter()
            .find(|t| str_field(t, "id") == Some(thread_id))
            .filter(|stored| !crate::persist::is_thread_stub(stored))
            .map(|stored| ProjectionKey {
                thread_id: thread_id.to_string(),
                revision: str_field(stored, "revision").unwrap_or("").to_string(),
                session_state: session_state.clone(),
                is_warm,
                status: str_field(stored, "status").unwrap_or("idle").to_string(),
                tail_limit: norm_tail,
                before_index: norm_before,
            })
    });
    if let Some(key) = maybe_key {
        let hit = projection_cache().lock().ok().and_then(|mut cache| cache.get(&key));
        if let Some(arc) = hit {
            return (*arc).clone();
        }
    }

    let thread = load_thread_fast(thread_id, profile_id, title);
    let min_user_turns = if norm_before.is_none()
        && norm_tail.is_some_and(|l| l >= INITIAL_TAIL_WIDEN_THRESHOLD)
    {
        MIN_INITIAL_TAIL_USER_TURNS
    } else {
        0
    };
    let sliced = apply_tail_slice_with_min_turns(
        crate::chat::subagents::project_thread_for_ipc(thread),
        norm_tail,
        norm_before,
        min_user_turns,
    );
    let key = ProjectionKey {
        thread_id: thread_id.to_string(),
        revision: str_field(&sliced, "revision").unwrap_or("").to_string(),
        session_state: str_field(&sliced, "sessionState").unwrap_or(&session_state).to_string(),
        is_warm: sliced.get("isWarm").and_then(Value::as_bool).unwrap_or(is_warm),
        status: str_field(&sliced, "status").unwrap_or("idle").to_string(),
        tail_limit: norm_tail,
        before_index: norm_before,
    };
    let arc_val = Arc::new(sliced.clone());
    if let Ok(mut cache) = projection_cache().lock() { cache.insert(key, arc_val); }
    sliced
}

pub enum SummaryScope<'a> { TopLevel, Agent(&'a str), AllAgents }

fn has_archived_ancestor(start_parent: Option<&str>, parent_info: &HashMap<&str, (bool, Option<&str>)>) -> bool {
    let mut cursor = start_parent;
    for _ in 0..16 {
        let Some(pid) = cursor else { break };
        let Some(&(archived, next_parent)) = parent_info.get(pid) else { break };
        if archived { return true; }
        cursor = next_parent;
    }
    false
}

pub fn list_filtered_summaries(scope: SummaryScope<'_>, is_agent_chat: bool) -> Value {
    let matches_scope = |t: &Value| -> bool {
        let profile = str_field(t, "profileId");
        match scope {
            SummaryScope::Agent(id) => profile == Some(id),
            SummaryScope::AllAgents => profile.map(str::trim).is_some_and(|s| !s.is_empty()),
            SummaryScope::TopLevel => profile.map(str::trim).is_none_or(|s| s.is_empty()),
        }
    };

    let warm_states = crate::chat::runtime::session_manager()
        .lock()
        .map(|mgr| mgr.snapshot_warm_states())
        .unwrap_or_default();

    // Snapshot memoized changedFilesSummary BEFORE acquiring threads().lock()
    // so list_filtered_summaries avoids re-scanning items of unchanged hydrated threads
    // while holding the global threads mutex.
    let cached_changed_files = changed_files_cache()
        .lock()
        .map(|c| c.snapshot())
        .unwrap_or_default();

    let (mut summaries, newly_computed_files, mutated): (Vec<Value>, Vec<(String, String, Value)>, bool) = {
        let mut items = threads().lock().unwrap();
        let mut mutated = false;
        for thread in items.iter_mut() {
            if matches_scope(thread) && archived_at_ms(thread).is_none()
                && !crate::persist::is_thread_stub(thread)
                && apply_derived_title_if_needed(thread, "generated", false)
            {
                mutated = true;
            }
        }
        let parent_info: HashMap<&str, (bool, Option<&str>)> = items.iter().filter_map(|t| {
            Some((str_field(t, "id")?, (archived_at_ms(t).is_some(), non_empty_str(t, "parentThreadId"))))
        }).collect();
        let mut pending_files: Vec<(String, String, Value)> = Vec::new();
        let out = items.iter().filter(|t| {
            if !matches_scope(t) || archived_at_ms(t).is_some() { return false; }
            let parent_id = non_empty_str(t, "parentThreadId");
            if has_archived_ancestor(parent_id, &parent_info) { return false; }
            let side_chat = bool_field(t, "sideChat");
            let started_by_agent = bool_field(t, "startedByAgent");
            let has_parent = parent_id.is_some();
            if is_agent_chat { return !side_chat && !(started_by_agent && has_parent); }
            if !side_chat && !(started_by_agent && has_parent) { return true; }
            let status = str_field(t, "status").unwrap_or("idle");
            let has_approval = t.get("pendingApproval").is_some_and(|v| !v.is_null());
            let has_input = t.get("pendingUserInput").is_some_and(|v| !v.is_null());
            has_parent && (started_by_agent || side_chat)
                && (matches!(status, "running" | "waiting" | "pendingApproval") || has_approval || has_input)
        }).filter_map(|t| {
            let tid = str_field(t, "id")?;
            let rev = str_field(t, "revision").unwrap_or("");
            let session = warm_states.get(tid).cloned().unwrap_or_else(|| (false, "sleeping".to_string()));
            if !crate::persist::is_thread_stub(t) && !rev.is_empty() {
                if let Some(cached_cf) = cached_changed_files.get(&(tid.to_string(), rev.to_string())) {
                    let mut stub = crate::persist::to_thread_stub(t);
                    if let Some(obj) = stub.as_object_mut() {
                        obj.insert("changedFilesSummary".into(), (**cached_cf).clone());
                    }
                    return summary_of_with_session(&stub, session);
                }
            }
            let summary = summary_of_with_session(t, session)?;
            if !crate::persist::is_thread_stub(t) && !rev.is_empty() {
                if let Some(cf) = summary.get("changedFilesSummary") {
                    pending_files.push((tid.to_string(), rev.to_string(), cf.clone()));
                }
            }
            Some(summary)
        }).collect();
        (out, pending_files, mutated)
    };
    if !newly_computed_files.is_empty() {
        if let Ok(mut cf_cache) = changed_files_cache().lock() {
            for (tid, rev, cf) in newly_computed_files {
                cf_cache.insert(tid, rev, cf);
            }
        }
    }
    if mutated { persist_async(); }
    if matches!(scope, SummaryScope::TopLevel | SummaryScope::AllAgents) {
        summaries.sort_by(|a, b| {
            let (wa, wb) = (
                crate::chat::threads::is_summary_working(a),
                crate::chat::threads::is_summary_working(b),
            );
            let sort_ts = |s: &Value, w: bool| -> i64 {
                if w { i64_field(s, "lastTurnAtUnixMs") } else { i64_field(s, "lastCompletedAtUnixMs").or_else(|| i64_field(s, "lastTurnAtUnixMs")) }
                    .or_else(|| i64_field(s, "updatedAtUnixMs"))
                    .or_else(|| i64_field(s, "createdAtUnixMs"))
                    .unwrap_or(0)
            };
            wb.cmp(&wa)
                .then_with(|| sort_ts(b, wb).cmp(&sort_ts(a, wa)))
                .then_with(|| i64_field(b, "createdAtUnixMs").unwrap_or(0).cmp(&i64_field(a, "createdAtUnixMs").unwrap_or(0)))
                .then_with(|| str_field(a, "id").unwrap_or("").cmp(str_field(b, "id").unwrap_or("")))
        });
    }
    let provider = last_provider().lock().unwrap().clone();
    json!({ "schemaVersion": 1, "summaries": summaries, "lastProvider": provider, "readOnly": false, "skippedThreads": 0, "recoveryMessage": Value::Null })
}

#[cfg(test)]
#[path = "thread_cache_tests.rs"]
mod tests;
