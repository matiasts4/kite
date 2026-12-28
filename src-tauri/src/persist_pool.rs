use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::Duration;

const MAX_READ_POOL_CONNS: usize = 2;

pub(crate) const DOMAIN_WORKSPACES: u8 = 1 << 0;
pub(crate) const DOMAIN_AGENTS: u8 = 1 << 1;
pub(crate) const DOMAIN_ROUTINES: u8 = 1 << 2;
pub(crate) const DOMAIN_NOTIFICATIONS: u8 = 1 << 3;
pub(crate) const DOMAIN_APP_STATE: u8 = 1 << 4;
pub(crate) const DOMAIN_THREADS: u8 = 1 << 5;
pub(crate) const DOMAIN_ALL: u8 = DOMAIN_WORKSPACES
    | DOMAIN_AGENTS
    | DOMAIN_ROUTINES
    | DOMAIN_NOTIFICATIONS
    | DOMAIN_APP_STATE
    | DOMAIN_THREADS;

static DIRTY_DOMAINS: AtomicU8 = AtomicU8::new(DOMAIN_ALL);
static THREADS_STRUCTURAL_DIRTY: AtomicBool = AtomicBool::new(true);

fn dirty_thread_ids() -> &'static Mutex<HashSet<String>> {
    static CELL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

pub fn mark_app_state_dirty() {
    DIRTY_DOMAINS.fetch_or(DOMAIN_APP_STATE, Ordering::Release);
}

pub fn mark_all_domains_dirty() {
    THREADS_STRUCTURAL_DIRTY.store(true, Ordering::Release);
    DIRTY_DOMAINS.fetch_or(DOMAIN_ALL, Ordering::Release);
}

pub fn mark_thread_dirty(thread_id: &str) {
    if !thread_id.trim().is_empty() {
        if let Ok(mut set) = dirty_thread_ids().lock() {
            set.insert(thread_id.to_string());
        }
    }
    DIRTY_DOMAINS.fetch_or(DOMAIN_THREADS, Ordering::Release);
}

pub fn mark_threads_structural_dirty() {
    THREADS_STRUCTURAL_DIRTY.store(true, Ordering::Release);
    DIRTY_DOMAINS.fetch_or(DOMAIN_THREADS, Ordering::Release);
}

pub(crate) fn mark_threads_dirty() {
    THREADS_STRUCTURAL_DIRTY.store(true, Ordering::Release);
    DIRTY_DOMAINS.fetch_or(DOMAIN_THREADS, Ordering::Release);
}

pub(crate) fn take_dirty_thread_ids() -> (Option<HashSet<String>>, bool) {
    let structural = THREADS_STRUCTURAL_DIRTY.swap(false, Ordering::AcqRel);
    let ids = dirty_thread_ids()
        .lock()
        .map(|mut set| std::mem::take(&mut *set))
        .unwrap_or_default();
    if structural || ids.is_empty() {
        (None, structural)
    } else {
        (Some(ids), false)
    }
}

pub(crate) fn restore_dirty_thread_ids(ids: Option<HashSet<String>>, structural: bool) {
    if structural {
        THREADS_STRUCTURAL_DIRTY.store(true, Ordering::Release);
    }
    if let Some(set) = ids {
        if !set.is_empty() {
            if let Ok(mut guard) = dirty_thread_ids().lock() {
                guard.extend(set);
            }
        }
    }
}

pub(crate) fn take_dirty_domains() -> u8 {
    DIRTY_DOMAINS.swap(0, Ordering::AcqRel)
}

pub(crate) fn restore_dirty_domains(mask: u8) {
    if mask != 0 {
        DIRTY_DOMAINS.fetch_or(mask, Ordering::Release);
    }
}

#[cfg(test)]
pub(crate) fn dirty_domains_snapshot_for_test() -> u8 {
    DIRTY_DOMAINS.load(Ordering::Acquire)
}

pub fn open_read_only_wal_conn(path: &Path) -> Result<Connection, rusqlite::Error> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)?;
    conn.execute_batch(
        "PRAGMA busy_timeout = 5000;
         PRAGMA query_only = ON;
         PRAGMA cache_size = -8000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 16777216;",
    )?;
    Ok(conn)
}

struct ReadConnPool {
    active_path: PathBuf,
    conns: Vec<Connection>,
}

impl ReadConnPool {
    fn new() -> Self {
        Self {
            active_path: PathBuf::new(),
            conns: Vec::new(),
        }
    }

    fn borrow(&mut self, path: &Path) -> Option<Connection> {
        if self.active_path != path {
            self.conns.clear();
            self.active_path = path.to_path_buf();
        }
        if let Some(conn) = self.conns.pop() {
            return Some(conn);
        }
        open_read_only_wal_conn(path).ok()
    }

    fn release(&mut self, path: &Path, conn: Connection) {
        if self.active_path == path && self.conns.len() < MAX_READ_POOL_CONNS {
            self.conns.push(conn);
        }
    }
}

fn read_pool() -> &'static Mutex<ReadConnPool> {
    static POOL: OnceLock<Mutex<ReadConnPool>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(ReadConnPool::new()))
}

pub(crate) fn with_read_conn<T, F: FnOnce(&Connection) -> Option<T>>(f: F) -> Option<T> {
    let path = super::db_path();
    let borrowed = {
        let mut pool = read_pool().lock().ok()?;
        pool.borrow(&path)
    };
    if let Some(conn) = borrowed {
        let result = f(&conn);
        if let Ok(mut pool) = read_pool().lock() {
            pool.release(&path, conn);
        }
        return result;
    }
    let conn = super::db_connection().lock().ok()?;
    f(&conn)
}

struct PersistWorkerState {
    pending: bool,
    flushing: bool,
    flush_now: bool,
}

static PERSIST_WORKER: OnceLock<Arc<(Mutex<PersistWorkerState>, Condvar)>> = OnceLock::new();

fn persist_worker_pair() -> &'static Arc<(Mutex<PersistWorkerState>, Condvar)> {
    PERSIST_WORKER.get_or_init(|| {
        let pair = Arc::new((
            Mutex::new(PersistWorkerState {
                pending: false,
                flushing: false,
                flush_now: false,
            }),
            Condvar::new(),
        ));
        let worker_pair = Arc::clone(&pair);
        let _ = std::thread::Builder::new()
            .name("kite-persist-worker".to_string())
            .spawn(move || {
                let (lock, cv) = &*worker_pair;
                loop {
                    {
                        let mut st = lock.lock().unwrap();
                        while !st.pending {
                            st = cv.wait(st).unwrap();
                        }
                        if !st.flush_now {
                            let wait_dur =
                                Duration::from_millis(super::PERSIST_ASYNC_COALESCE_MS);
                            let (after, _) = cv
                                .wait_timeout_while(st, wait_dur, |s| s.pending && !s.flush_now)
                                .unwrap();
                            st = after;
                        }
                        st.pending = false;
                        st.flush_now = false;
                        st.flushing = true;
                    }
                    super::persist_dirty_now();
                    {
                        let mut st = lock.lock().unwrap();
                        st.flushing = false;
                        cv.notify_all();
                    }
                }
            });
        pair
    })
}

pub(crate) fn schedule_persist_async() {
    let (lock, cv) = &**persist_worker_pair();
    let mut st = lock.lock().unwrap();
    if !st.pending {
        st.pending = true;
        cv.notify_all();
    }
}

pub fn persist_app_state_async() {
    mark_app_state_dirty();
    schedule_persist_async();
}

pub fn persist_threads_only_async() {
    mark_threads_dirty();
    schedule_persist_async();
}

pub fn persist_thread_async(thread_id: &str) {
    mark_thread_dirty(thread_id);
    schedule_persist_async();
}

pub(crate) fn flush_persist_async_impl() {
    if !super::stores_initialized() {
        return;
    }
    if let Some(pair) = PERSIST_WORKER.get() {
        let (lock, cv) = &**pair;
        let mut st = lock.lock().unwrap();
        if st.pending || st.flushing {
            if st.pending {
                st.flush_now = true;
                cv.notify_all();
            }
            while st.pending || st.flushing {
                st = cv.wait(st).unwrap();
            }
        }
    }
}

pub fn estimate_thread_value_bytes(thread: &Value) -> usize {
    match thread {
        Value::Null => 4,
        Value::Bool(_) => 5,
        Value::Number(_) => 16,
        Value::String(s) => s.len() + 2,
        Value::Array(arr) => {
            2 + arr.len()
                + arr
                    .iter()
                    .map(estimate_thread_value_bytes)
                    .sum::<usize>()
        }
        Value::Object(map) => {
            2 + map
                .iter()
                .map(|(k, v)| k.len() + 4 + estimate_thread_value_bytes(v))
                .sum::<usize>()
        }
    }
}

pub(crate) fn select_eviction_victim_ids(
    entries: &[(String, usize, bool)],
    max_count: usize,
    max_bytes: usize,
) -> Vec<String> {
    let mut remaining_count = entries.len();
    let mut remaining_bytes: usize = entries.iter().map(|(_, b, _)| *b).sum();
    if remaining_count <= max_count && remaining_bytes <= max_bytes {
        return Vec::new();
    }
    let mut victims = Vec::new();
    for (id, bytes, is_protected) in entries {
        if remaining_count <= max_count && remaining_bytes <= max_bytes {
            break;
        }
        if *is_protected {
            continue;
        }
        victims.push(id.clone());
        remaining_count -= 1;
        remaining_bytes = remaining_bytes.saturating_sub(*bytes);
    }
    victims
}

fn hydrated_bytes_map() -> &'static Mutex<std::collections::HashMap<String, usize>> {
    static BYTES: OnceLock<Mutex<std::collections::HashMap<String, usize>>> = OnceLock::new();
    BYTES.get_or_init(|| Mutex::new(std::collections::HashMap::new()))
}

pub(crate) fn record_hydrated_thread_bytes(thread_id: &str, bytes: usize) {
    if let Ok(mut map) = hydrated_bytes_map().lock() {
        map.insert(thread_id.to_string(), bytes);
    }
}

pub(crate) fn remove_hydrated_thread_bytes(ids: &[String]) {
    if ids.is_empty() {
        return;
    }
    if let Ok(mut map) = hydrated_bytes_map().lock() {
        for id in ids {
            map.remove(id);
        }
    }
}

pub(crate) fn snapshot_hydrated_thread_bytes() -> std::collections::HashMap<String, usize> {
    hydrated_bytes_map()
        .lock()
        .map(|m| m.clone())
        .unwrap_or_default()
}

pub(crate) fn total_cached_hydrated_bytes() -> usize {
    hydrated_bytes_map()
        .lock()
        .map(|m| m.values().copied().sum())
        .unwrap_or(0)
}

pub(crate) fn should_schedule_background_eviction(
    lru_len: usize,
    tracked_bytes: usize,
    max_threads: usize,
    max_bytes: usize,
) -> bool {
    lru_len > max_threads || tracked_bytes > max_bytes
}

pub(crate) fn schedule_background_eviction(keep_thread_id: &str) {
    static EVICT_WORKER: OnceLock<Arc<(Mutex<Option<String>>, Condvar)>> = OnceLock::new();
    let pair = EVICT_WORKER.get_or_init(|| {
        let pair = Arc::new((Mutex::new(None::<String>), Condvar::new()));
        let worker_pair = Arc::clone(&pair);
        let _ = std::thread::Builder::new()
            .name("kite-lru-evict-worker".to_string())
            .spawn(move || {
                let (lock, cv) = &*worker_pair;
                loop {
                    let keep_id = {
                        let mut slot = lock.lock().unwrap();
                        while slot.is_none() {
                            slot = cv.wait(slot).unwrap();
                        }
                        slot.take().unwrap()
                    };
                    super::evict_excess_hydrated_threads(&[keep_id.as_str()]);
                }
            });
        pair
    });
    let (lock, cv) = &**pair;
    let mut slot = lock.lock().unwrap();
    *slot = Some(keep_thread_id.to_string());
    cv.notify_one();
}

pub(crate) fn apply_dirty_disk_snapshot_with_mask(
    tx: &rusqlite::Transaction<'_>,
    snapshot: &super::DirtyDiskSnapshot,
    mut rev_cache: Option<&mut super::ThreadRevCache>,
    mask: u8,
) -> Result<usize, rusqlite::Error> {
    if mask & DOMAIN_WORKSPACES != 0 {
        super::sync_workspaces_slice(tx, &snapshot.workspaces, &snapshot.paths)?;
    }
    if mask & DOMAIN_AGENTS != 0 {
        super::sync_agents(tx, &snapshot.agents)?;
    }
    let serialized_threads = if mask & DOMAIN_THREADS != 0 {
        if !snapshot.prepared_threads.is_empty() {
            let count = super::upsert_prepared_threads_into_tx(
                tx,
                &snapshot.prepared_threads,
                rev_cache.as_deref_mut(),
            )?;
            if snapshot.prune_absent {
                super::prune_absent_threads(tx, &snapshot.live_thread_ids, rev_cache)?;
            }
            count
        } else {
            super::sync_dirty_threads_with_prune(
                tx,
                &snapshot.dirty_threads,
                &snapshot.live_thread_ids,
                snapshot.prune_absent,
                rev_cache,
            )?
        }
    } else {
        0
    };
    if mask & DOMAIN_ROUTINES != 0 {
        super::sync_routines(tx, &snapshot.routines)?;
    }
    if mask & DOMAIN_NOTIFICATIONS != 0 {
        super::sync_notifications(tx, &snapshot.notifications)?;
    }
    if mask & DOMAIN_APP_STATE != 0 {
        super::sync_app_state_fields(
            tx,
            &snapshot.last_provider,
            snapshot.last_model.as_deref(),
            snapshot.last_effort.as_deref(),
            &snapshot.grid,
            snapshot.revision,
        )?;
    }
    Ok(serialized_threads)
}

pub(crate) fn snapshot_dirty_disk_state_with_mask(mask: u8) -> super::DirtyDiskSnapshot {
    // Lock, clone, and drop each mutex separately to prevent AB-BA deadlocks.
    let (workspaces, paths) = if mask & DOMAIN_WORKSPACES != 0 {
        (
            super::workspaces().lock().unwrap().clone(),
            super::paths().lock().unwrap().clone(),
        )
    } else {
        (Vec::new(), std::collections::HashMap::new())
    };
    let agents = if mask & DOMAIN_AGENTS != 0 {
        super::agents().lock().unwrap().clone()
    } else {
        Vec::new()
    };
    let (dirty_threads, live_thread_ids, prepared_threads, prune_absent, dirty_thread_ids_taken, structural_dirty_taken) =
        if mask & DOMAIN_THREADS != 0 {
            let (dirty_ids_opt, structural) = take_dirty_thread_ids();
            let (raw_dirty, live_ids, do_prune) = if let Some(ref id_set) = dirty_ids_opt {
                // Targeted fast path: lock threads(), clone ONLY dirty IDs, drop immediately.
                let threads_guard = super::threads().lock().unwrap();
                let mut dirty = Vec::with_capacity(id_set.len());
                for thread in threads_guard.iter() {
                    if let Some(id) = super::json_row_id(thread) {
                        if id_set.contains(id) && !super::is_thread_stub(thread) {
                            dirty.push(thread.clone());
                        }
                    }
                }
                drop(threads_guard);
                (dirty, Vec::new(), false)
            } else {
                // Full/structural path: lock persisted_thread_revs() and threads() separately.
                let known_revs = super::persisted_thread_revs().lock().unwrap().clone();
                let threads_guard = super::threads().lock().unwrap();
                let (dirty, live_ids) = super::collect_dirty_threads(&threads_guard, &known_revs);
                drop(threads_guard);
                (dirty, live_ids, true)
            };
            // Pre-serialize data_json + summary_json with ZERO locks held!
            let prepared = super::prepare_thread_rows(&raw_dirty);
            (raw_dirty, live_ids, prepared, do_prune, dirty_ids_opt, structural)
        } else {
            (Vec::new(), Vec::new(), Vec::new(), false, None, false)
        };
    let (last_provider, last_model, last_effort, grid, revision) = if mask & DOMAIN_APP_STATE != 0
    {
        let lp = super::last_provider().lock().unwrap().clone();
        let lm = super::last_model().lock().unwrap().clone();
        let le = super::last_effort().lock().unwrap().clone();
        let g = super::grid_slot().lock().unwrap().clone();
        let rev = *super::revision_counter().lock().unwrap();
        (lp, lm, le, g, rev)
    } else {
        (String::new(), None, None, Value::Null, 0)
    };
    let routines = if mask & DOMAIN_ROUTINES != 0 {
        super::routines().lock().unwrap().clone()
    } else {
        Vec::new()
    };
    let notifications = if mask & DOMAIN_NOTIFICATIONS != 0 {
        super::notifications().lock().unwrap().clone()
    } else {
        Vec::new()
    };
    super::DirtyDiskSnapshot {
        workspaces,
        paths,
        agents,
        dirty_threads,
        live_thread_ids,
        prepared_threads,
        prune_absent,
        dirty_thread_ids_taken,
        structural_dirty_taken,
        last_provider,
        last_model,
        last_effort,
        grid,
        revision,
        routines,
        notifications,
    }
}

fn prune_split_tree_node(
    node: &Value,
    removed: &HashSet<String>,
) -> Option<Value> {
    let kind = node.get("type").and_then(Value::as_str)?;
    match kind {
        "leaf" => {
            if let Some(tid) = node.get("threadId").and_then(Value::as_str) {
                if removed.contains(tid) {
                    return None;
                }
            }
            Some(node.clone())
        }
        "split" => {
            let children = node.get("children").and_then(Value::as_array)?;
            let raw_ratios = node.get("ratios").and_then(Value::as_array);
            let mut kept_children = Vec::with_capacity(children.len());
            let mut kept_ratios = Vec::with_capacity(children.len());
            for (idx, child) in children.iter().enumerate() {
                if let Some(next_child) = prune_split_tree_node(child, removed) {
                    kept_children.push(next_child);
                    let ratio = raw_ratios
                        .and_then(|arr| arr.get(idx))
                        .and_then(Value::as_f64)
                        .filter(|r| r.is_finite() && *r > 0.0)
                        .unwrap_or(1.0);
                    kept_ratios.push(ratio);
                }
            }
            match kept_children.len() {
                0 => None,
                1 => kept_children.into_iter().next(),
                n => {
                    let sum: f64 = kept_ratios.iter().sum();
                    let normalized: Vec<f64> = if sum > 0.0 {
                        kept_ratios.into_iter().map(|r| r / sum).collect()
                    } else {
                        vec![1.0 / (n as f64); n]
                    };
                    let mut next = node.clone();
                    if let Some(obj) = next.as_object_mut() {
                        obj.insert("children".to_string(), Value::Array(kept_children));
                        obj.insert("ratios".to_string(), json!(normalized));
                    }
                    Some(next)
                }
            }
        }
        _ => Some(node.clone()),
    }
}

fn collect_split_leaves(node: &Value, out: &mut Vec<(Option<String>, Option<String>)>) {
    match node.get("type").and_then(Value::as_str) {
        Some("leaf") => {
            let leaf_id = node.get("id").and_then(Value::as_str).map(str::to_string);
            let thread_id = node.get("threadId").and_then(Value::as_str).map(str::to_string);
            out.push((leaf_id, thread_id));
        }
        Some("split") => {
            if let Some(children) = node.get("children").and_then(Value::as_array) {
                for child in children {
                    collect_split_leaves(child, out);
                }
            }
        }
        _ => {}
    }
}

pub(crate) fn prune_grid_thread_ids(
    grid: &mut Value,
    removed: &HashSet<String>,
) -> bool {
    if removed.is_empty() {
        return false;
    }
    let Some(obj) = grid.as_object() else {
        return false;
    };
    let before = grid.clone();
    let had_root = obj.get("root").is_some_and(|v| !v.is_null());
    let next_root = obj
        .get("root")
        .filter(|v| !v.is_null())
        .and_then(|root| prune_split_tree_node(root, removed));

    let mut leaves: Vec<(Option<String>, Option<String>)> = Vec::new();
    if let Some(ref root) = next_root {
        collect_split_leaves(root, &mut leaves);
    }

    let mut next_ids: Vec<String> = Vec::new();
    let mut seen = HashSet::new();
    if had_root {
        for (_, tid_opt) in &leaves {
            if let Some(tid) = tid_opt {
                if !tid.is_empty() && !removed.contains(tid) && seen.insert(tid.clone()) {
                    next_ids.push(tid.clone());
                }
            }
        }
    } else if let Some(arr) = obj.get("threadIds").and_then(Value::as_array) {
        for item in arr {
            if let Some(tid) = item.as_str() {
                if !tid.is_empty() && !removed.contains(tid) && seen.insert(tid.to_string()) {
                    next_ids.push(tid.to_string());
                }
            }
        }
    }

    if let Some(map) = grid.as_object_mut() {
        if had_root {
            map.insert("root".to_string(), next_root.unwrap_or(Value::Null));
        }
        if map.contains_key("threadIds") || had_root {
            map.insert(
                "threadIds".to_string(),
                Value::Array(next_ids.iter().cloned().map(Value::String).collect()),
            );
        }
        let focused_removed = map
            .get("focusedThreadId")
            .and_then(Value::as_str)
            .is_some_and(|id| removed.contains(id));
        if focused_removed {
            let fallback = next_ids
                .first()
                .cloned()
                .map(Value::String)
                .unwrap_or(Value::Null);
            map.insert("focusedThreadId".to_string(), fallback);
        }
        if map.contains_key("focusedLeafId") {
            let current_leaf = map.get("focusedLeafId").and_then(Value::as_str);
            let leaf_still_present = current_leaf.is_some_and(|lid| {
                leaves.iter().any(|(candidate, _)| candidate.as_deref() == Some(lid))
            });
            if !leaf_still_present {
                let fallback_leaf = leaves
                    .iter()
                    .find_map(|(lid, _)| lid.clone())
                    .map(Value::String)
                    .unwrap_or(Value::Null);
                map.insert("focusedLeafId".to_string(), fallback_leaf);
            }
        }
    }

    *grid != before
}
