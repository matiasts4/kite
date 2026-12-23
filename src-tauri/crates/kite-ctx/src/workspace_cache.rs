//! 64 MB 16-way sharded saturating-CLOCK RAM workspace cache + live directory watcher.

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
#[cfg(windows)]
use std::sync::Weak;
use std::time::{Duration, Instant, SystemTime};

use parking_lot::{Condvar, Mutex, RwLock};

pub const MAX_CACHE_CONTENT_BYTES: usize = 64 * 1024 * 1024;
pub const MAX_SINGLE_CACHED_FILE_BYTES: usize = 512 * 1024;
pub const CACHE_SHARD_COUNT: usize = 16;
pub const MAX_CLOCK_REF: u8 = 3;
pub const BINARY_SENTINEL_COST_BYTES: usize = 256;
pub const MAX_CACHED_TREE_ENTRIES: usize = 250_000;
pub const MAX_WATCHED_ROOTS: usize = 8;

const BINARY_SAMPLE_LIMIT: usize = 8192;

/// Detect whether `sample` contains binary NUL bytes while sparing UTF-16 LE/BE BOM text.
pub fn is_binary_sample(sample: &[u8]) -> bool {
    if sample.is_empty() {
        return false;
    }
    if (sample.starts_with(&[0xFF, 0xFE]) && !sample.starts_with(&[0xFF, 0xFE, 0x00, 0x00]))
        || sample.starts_with(&[0xFE, 0xFF])
    {
        return false;
    }
    memchr::memchr(0, sample).is_some()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedFileEntry {
    pub abs_path: PathBuf,
    pub rel_path: String,
    pub file_name: String,
    pub ext_lower: String,
    pub is_dir: bool,
    pub is_file: bool,
    pub is_symlink: bool,
}

#[derive(Debug, Clone)]
pub struct TreeRecord {
    pub root: PathBuf,
    pub hidden: bool,
    pub no_ignore: bool,
    pub max_depth: Option<usize>,
    pub entries: Arc<Vec<CachedFileEntry>>,
    pub skipped_ignored: usize,
    pub dirty: Arc<AtomicBool>,
    pub watcher_epoch: u64,
    pub built_at: Instant,
}

#[derive(Debug, Clone)]
pub enum SearchReadResult {
    Bytes(Arc<Vec<u8>>),
    SkipBinary,
    StreamFromDisk,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkspaceCacheStats {
    pub enabled: bool,
    pub watched_roots: usize,
    pub cached_trees: usize,
    pub cached_files: usize,
    pub content_bytes: usize,
    pub max_content_bytes: usize,
    pub tree_hits: u64,
    pub tree_misses: u64,
    pub content_hits: u64,
    pub content_misses: u64,
}

pub struct DirWatcher {
    pub watcher_id: u64,
    pub root: PathBuf,
    pub tree_epoch: AtomicU64,
    pub mutation_seq: AtomicU64,
    pub reset_epoch: AtomicU64,
    pub active: AtomicBool,
    #[cfg(windows)]
    last_used: AtomicU64,
    #[cfg(windows)]
    stop_event: AtomicUsize,
    #[cfg(windows)]
    thread: Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl std::fmt::Debug for DirWatcher {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("DirWatcher")
            .field("watcher_id", &self.watcher_id)
            .field("root", &self.root)
            .field("tree_epoch", &self.tree_epoch.load(Ordering::Relaxed))
            .field("mutation_seq", &self.mutation_seq.load(Ordering::Relaxed))
            .field("reset_epoch", &self.reset_epoch.load(Ordering::Relaxed))
            .field("active", &self.active.load(Ordering::Relaxed))
            .finish()
    }
}

impl DirWatcher {
    pub fn stop(&self) {
        self.active.store(false, Ordering::Release);
        #[cfg(windows)]
        {
            let ev = self.stop_event.load(Ordering::Acquire);
            if ev != 0 {
                unsafe {
                    windows_sys::Win32::System::Threading::SetEvent(
                        ev as windows_sys::Win32::Foundation::HANDLE,
                    );
                }
            }
            if let Some(handle) = self.thread.lock().take() {
                if handle.thread().id() != std::thread::current().id() {
                    let _ = handle.join();
                }
            }
        }
    }
}

#[cfg(windows)]
impl Drop for DirWatcher {
    fn drop(&mut self) {
        self.stop();
        let ev = self.stop_event.swap(0, Ordering::AcqRel);
        if ev != 0 {
            unsafe {
                windows_sys::Win32::Foundation::CloseHandle(
                    ev as windows_sys::Win32::Foundation::HANDLE,
                );
            }
        }
    }
}

type TreeKey = (PathBuf, bool, bool, Option<usize>);

struct InflightTreeBuild {
    done: AtomicBool,
    result: Mutex<Option<Arc<TreeRecord>>>,
    cv: Condvar,
}

pub struct TreeBuildGuard {
    inner: Arc<WorkspaceCacheInner>,
    key: TreeKey,
    inflight: Arc<InflightTreeBuild>,
}

impl std::fmt::Debug for TreeBuildGuard {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("TreeBuildGuard")
            .field("key", &self.key)
            .finish()
    }
}

impl Drop for TreeBuildGuard {
    fn drop(&mut self) {
        if !self.inflight.done.load(Ordering::Acquire) {
            let mut inflight_map = self.inner.inflight_trees.lock();
            if let Some(existing) = inflight_map.get(&self.key) {
                if Arc::ptr_eq(existing, &self.inflight) {
                    inflight_map.remove(&self.key);
                }
            }
            drop(inflight_map);

            let mut guard = self.inflight.result.lock();
            self.inflight.done.store(true, Ordering::Release);
            *guard = None;
            self.inflight.cv.notify_all();
        }
    }
}

pub enum TreeLookup {
    Hit(Arc<TreeRecord>),
    Lead(TreeBuildGuard),
    Bypass,
}

#[derive(Clone)]
enum CachedContentPayload {
    TextOrBytes(Arc<Vec<u8>>),
    BinarySentinel,
}

struct ContentSlot {
    key: PathBuf,
    payload: CachedContentPayload,
    cost_bytes: usize,
    ref_count: AtomicU8,
    watcher_id: Option<u64>,
    content_epoch: u64,
    mtime: Option<SystemTime>,
    file_len: u64,
}

#[derive(Default)]
struct ContentShard {
    slots: Vec<ContentSlot>,
    index: HashMap<PathBuf, usize>,
    hand: usize,
}

impl ContentShard {
    fn remove_at(&mut self, idx: usize, total_bytes: &AtomicUsize) -> usize {
        let removed_key = self.slots[idx].key.clone();
        let freed = self.slots[idx].cost_bytes;
        self.index.remove(&removed_key);
        self.slots.swap_remove(idx);
        if idx < self.slots.len() {
            let moved_key = self.slots[idx].key.clone();
            self.index.insert(moved_key, idx);
        }
        if self.slots.is_empty() || self.hand >= self.slots.len() {
            self.hand = 0;
        }
        total_bytes.fetch_sub(freed, Ordering::Relaxed);
        freed
    }

    fn remove_key(&mut self, key: &Path, total_bytes: &AtomicUsize) {
        if let Some(&idx) = self.index.get(key) {
            self.remove_at(idx, total_bytes);
        }
    }

    fn evict_one_clock(&mut self, total_bytes: &AtomicUsize) -> usize {
        if self.slots.is_empty() {
            return 0;
        }
        let max_steps = self.slots.len() * (MAX_CLOCK_REF as usize + 1) + 1;
        for _ in 0..max_steps {
            if self.hand >= self.slots.len() {
                self.hand = 0;
            }
            let cur_ref = self.slots[self.hand].ref_count.load(Ordering::Relaxed);
            if cur_ref == 0 {
                return self.remove_at(self.hand, total_bytes);
            }
            self.slots[self.hand]
                .ref_count
                .store(cur_ref - 1, Ordering::Relaxed);
            self.hand = (self.hand + 1) % self.slots.len();
        }
        0
    }

    fn clear(&mut self, total_bytes: &AtomicUsize) {
        let sum: usize = self.slots.iter().map(|s| s.cost_bytes).sum();
        self.slots.clear();
        self.index.clear();
        self.hand = 0;
        if sum > 0 {
            total_bytes.fetch_sub(sum, Ordering::Relaxed);
        }
    }
}

struct WorkspaceCacheInner {
    enabled: AtomicBool,
    max_content_bytes: usize,
    total_content_bytes: AtomicUsize,
    shards: [RwLock<ContentShard>; CACHE_SHARD_COUNT],
    watchers: Mutex<HashMap<PathBuf, Arc<DirWatcher>>>,
    trees: Mutex<HashMap<TreeKey, Arc<TreeRecord>>>,
    inflight_trees: Mutex<HashMap<TreeKey, Arc<InflightTreeBuild>>>,
    #[cfg(windows)]
    next_watcher_id: AtomicU64,
    use_seq: AtomicU64,
    tree_hits: AtomicU64,
    tree_misses: AtomicU64,
    content_hits: AtomicU64,
    content_misses: AtomicU64,
}

impl WorkspaceCacheInner {
    fn new(enabled: bool, max_content_bytes: usize) -> Self {
        Self {
            enabled: AtomicBool::new(enabled),
            max_content_bytes,
            total_content_bytes: AtomicUsize::new(0),
            shards: std::array::from_fn(|_| RwLock::new(ContentShard::default())),
            watchers: Mutex::new(HashMap::new()),
            trees: Mutex::new(HashMap::new()),
            inflight_trees: Mutex::new(HashMap::new()),
            #[cfg(windows)]
            next_watcher_id: AtomicU64::new(1),
            use_seq: AtomicU64::new(1),
            tree_hits: AtomicU64::new(0),
            tree_misses: AtomicU64::new(0),
            content_hits: AtomicU64::new(0),
            content_misses: AtomicU64::new(0),
        }
    }

    fn single_file_cap(&self) -> usize {
        MAX_SINGLE_CACHED_FILE_BYTES.min(self.max_content_bytes)
    }

    fn touch_seq(&self) -> u64 {
        self.use_seq.fetch_add(1, Ordering::Relaxed)
    }

    fn find_covering_watcher(&self, norm_path: &Path) -> Option<Arc<DirWatcher>> {
        let watchers = self.watchers.lock();
        let mut best: Option<(usize, Arc<DirWatcher>)> = None;
        for (root, watcher) in watchers.iter() {
            if watcher.active.load(Ordering::Acquire) && norm_path.starts_with(root) {
                let depth = root.as_os_str().len();
                if best.as_ref().map_or(true, |(best_len, _)| depth > *best_len) {
                    best = Some((depth, Arc::clone(watcher)));
                }
            }
        }
        best.map(|(_, w)| w)
    }

    fn ensure_watcher(self: &Arc<Self>, root_key: &Path) -> Option<Arc<DirWatcher>> {
        if !self.enabled.load(Ordering::Acquire) || !root_key.is_dir() {
            return None;
        }

        let seq = self.touch_seq();
        {
            let mut watchers = self.watchers.lock();
            if let Some(existing) = watchers.get(root_key) {
                if existing.active.load(Ordering::Acquire) {
                    #[cfg(windows)]
                    existing.last_used.store(seq, Ordering::Relaxed);
                    return Some(Arc::clone(existing));
                }
                let dead = watchers.remove(root_key);
                drop(watchers);
                if let Some(w) = dead {
                    w.stop();
                }
            }
        }

        #[cfg(not(windows))]
        {
            let _ = (self, seq);
            None
        }

        #[cfg(windows)]
        {
            let watcher_id = self.next_watcher_id.fetch_add(1, Ordering::Relaxed);
            let started = start_windows_watcher(
                Arc::downgrade(self),
                root_key.to_path_buf(),
                watcher_id,
                seq,
            )?;

            let mut evicted: Option<Arc<DirWatcher>> = None;
            let mut evicted_root: Option<PathBuf> = None;
            {
                let mut watchers = self.watchers.lock();
                if let Some(existing) = watchers.get(root_key) {
                    if existing.active.load(Ordering::Acquire) {
                        existing.last_used.store(seq, Ordering::Relaxed);
                        let res = Arc::clone(existing);
                        drop(watchers);
                        started.stop();
                        return Some(res);
                    }
                }
                if watchers.len() >= MAX_WATCHED_ROOTS {
                    if let Some((lru_root, _)) = watchers
                        .iter()
                        .min_by_key(|(_, w)| w.last_used.load(Ordering::Relaxed))
                        .map(|(k, v)| (k.clone(), v.watcher_id))
                    {
                        evicted = watchers.remove(&lru_root);
                        evicted_root = Some(lru_root);
                    }
                }
                watchers.insert(root_key.to_path_buf(), Arc::clone(&started));
            }

            if let Some(old) = evicted {
                old.stop();
            }
            if let Some(old_root) = evicted_root {
                self.invalidate_prefix(&old_root, true);
            }
            Some(started)
        }
    }

    fn invalidate_prefix(&self, prefix: &Path, bump_trees: bool) {
        if bump_trees {
            let mut trees = self.trees.lock();
            let victims: Vec<TreeKey> = trees
                .iter()
                .filter(|(k, _)| k.0.starts_with(prefix) || prefix.starts_with(&k.0))
                .map(|(k, _)| k.clone())
                .collect();
            for key in victims {
                if let Some(rec) = trees.remove(&key) {
                    rec.dirty.store(true, Ordering::Release);
                }
            }
        }

        for shard_lock in &self.shards {
            let mut shard = shard_lock.write();
            let mut idx = 0usize;
            while idx < shard.slots.len() {
                if shard.slots[idx].key.starts_with(prefix) {
                    shard.remove_at(idx, &self.total_content_bytes);
                } else {
                    idx += 1;
                }
            }
        }
    }

    #[cfg(windows)]
    fn invalidate_watcher_entries(&self, watcher_id: u64, root: &Path) {
        {
            let mut trees = self.trees.lock();
            let victims: Vec<TreeKey> = trees
                .keys()
                .filter(|k| k.0 == root || k.0.starts_with(root))
                .cloned()
                .collect();
            for key in victims {
                if let Some(rec) = trees.remove(&key) {
                    rec.dirty.store(true, Ordering::Release);
                }
            }
        }

        for shard_lock in &self.shards {
            let mut shard = shard_lock.write();
            let mut idx = 0usize;
            while idx < shard.slots.len() {
                if shard.slots[idx].watcher_id == Some(watcher_id)
                    || shard.slots[idx].key.starts_with(root)
                {
                    shard.remove_at(idx, &self.total_content_bytes);
                } else {
                    idx += 1;
                }
            }
        }
    }

    #[cfg(windows)]
    fn on_watcher_fs_event(&self, watcher: &DirWatcher, rel_path: &Path, created_or_deleted: bool) {
        // Ignore internal `.git` lock/metadata churn (e.g. `.git/index.lock` created by read-only
        // `git status`) so read-only git checks never thrash the workspace tree/content cache;
        // git state changes are verified directly via `.git/HEAD` & `.git/index` signatures.
        if rel_path.components().next().is_some_and(|c| {
            matches!(c, Component::Normal(name) if name.eq_ignore_ascii_case(".git"))
        }) {
            return;
        }
        watcher.mutation_seq.fetch_add(1, Ordering::Release);
        let full_key = normalize_cache_key(&watcher.root.join(rel_path));
        if created_or_deleted {
            watcher.tree_epoch.fetch_add(1, Ordering::Release);
            {
                let mut trees = self.trees.lock();
                let victims: Vec<TreeKey> = trees
                    .keys()
                    .filter(|k| full_key.starts_with(&k.0) || k.0 == watcher.root)
                    .cloned()
                    .collect();
                for key in victims {
                    if let Some(rec) = trees.remove(&key) {
                        rec.dirty.store(true, Ordering::Release);
                    }
                }
            }
            // Also evict any cached children if a directory was deleted or renamed.
            for shard_lock in &self.shards {
                let mut shard = shard_lock.write();
                let mut idx = 0usize;
                while idx < shard.slots.len() {
                    if shard.slots[idx].key == full_key || shard.slots[idx].key.starts_with(&full_key)
                    {
                        shard.remove_at(idx, &self.total_content_bytes);
                    } else {
                        idx += 1;
                    }
                }
            }
        } else {
            let idx = shard_index(&full_key);
            let mut shard = self.shards[idx].write();
            shard.remove_key(&full_key, &self.total_content_bytes);
        }
    }

    #[cfg(windows)]
    fn on_watcher_overflow(&self, watcher: &DirWatcher) {
        watcher.tree_epoch.fetch_add(1, Ordering::Release);
        watcher.mutation_seq.fetch_add(1, Ordering::Release);
        watcher.reset_epoch.fetch_add(1, Ordering::Release);
        self.invalidate_watcher_entries(watcher.watcher_id, &watcher.root);
    }

    fn insert_content_slot(&self, slot: ContentSlot) {
        let cost = slot.cost_bytes;
        if !self.enabled.load(Ordering::Acquire) || cost > self.max_content_bytes {
            return;
        }

        let target_idx = shard_index(&slot.key);
        let mut attempts = 0usize;
        while self.total_content_bytes.load(Ordering::Relaxed) + cost > self.max_content_bytes
            && attempts < CACHE_SHARD_COUNT * 4
        {
            let probe = (target_idx + attempts) % CACHE_SHARD_COUNT;
            let freed = {
                let mut shard = self.shards[probe].write();
                shard.evict_one_clock(&self.total_content_bytes)
            };
            if freed == 0 {
                attempts += 1;
            }
        }

        let mut shard = self.shards[target_idx].write();
        if let Some(&existing_idx) = shard.index.get(&slot.key) {
            let old_cost = shard.slots[existing_idx].cost_bytes;
            if self.total_content_bytes.load(Ordering::Relaxed) + cost
                <= self.max_content_bytes + old_cost
            {
                if cost >= old_cost {
                    self.total_content_bytes
                        .fetch_add(cost - old_cost, Ordering::Relaxed);
                } else {
                    self.total_content_bytes
                        .fetch_sub(old_cost - cost, Ordering::Relaxed);
                }
                shard.slots[existing_idx] = slot;
            } else {
                shard.remove_at(existing_idx, &self.total_content_bytes);
            }
            return;
        }

        while self.total_content_bytes.load(Ordering::Relaxed) + cost > self.max_content_bytes {
            if shard.evict_one_clock(&self.total_content_bytes) == 0 {
                return;
            }
        }

        let idx = shard.slots.len();
        self.total_content_bytes.fetch_add(cost, Ordering::Relaxed);
        shard.index.insert(slot.key.clone(), idx);
        shard.slots.push(slot);
    }

    fn lookup_cached_entry(
        &self,
        key: &Path,
        orig_path: &Path,
    ) -> Option<CachedContentPayload> {
        if !self.enabled.load(Ordering::Acquire) {
            return None;
        }

        let s_idx = shard_index(key);
        let watcher = self.find_covering_watcher(key);

        let stale = {
            let shard = self.shards[s_idx].read();
            let Some(&slot_idx) = shard.index.get(key) else {
                return None;
            };
            let slot = &shard.slots[slot_idx];
            let zero_syscall_valid = match (&watcher, slot.watcher_id) {
                (Some(w), Some(wid)) if w.watcher_id == wid && w.active.load(Ordering::Acquire) => {
                    slot.content_epoch == w.reset_epoch.load(Ordering::Acquire)
                }
                _ => false,
            };

            if zero_syscall_valid {
                let cur = slot.ref_count.load(Ordering::Relaxed);
                if cur < MAX_CLOCK_REF {
                    let _ = slot.ref_count.compare_exchange_weak(
                        cur,
                        cur + 1,
                        Ordering::Relaxed,
                        Ordering::Relaxed,
                    );
                }
                return Some(slot.payload.clone());
            }

            // Unwatched or watcher epoch changed: validate via metadata mtime + length.
            let mtime_valid = match std::fs::metadata(orig_path) {
                Ok(meta) => meta.len() == slot.file_len && meta.modified().ok() == slot.mtime,
                Err(_) => false,
            };
            if mtime_valid {
                let cur = slot.ref_count.load(Ordering::Relaxed);
                if cur < MAX_CLOCK_REF {
                    let _ = slot.ref_count.compare_exchange_weak(
                        cur,
                        cur + 1,
                        Ordering::Relaxed,
                        Ordering::Relaxed,
                    );
                }
                return Some(slot.payload.clone());
            }
            true
        };

        if stale {
            let mut shard = self.shards[s_idx].write();
            shard.remove_key(key, &self.total_content_bytes);
        }
        None
    }

    fn clear_all(&self) {
        let drained: Vec<Arc<DirWatcher>> = {
            let mut watchers = self.watchers.lock();
            watchers.drain().map(|(_, v)| v).collect()
        };
        for w in drained {
            w.stop();
        }

        {
            let mut trees = self.trees.lock();
            for (_, rec) in trees.drain() {
                rec.dirty.store(true, Ordering::Release);
            }
        }

        for shard_lock in &self.shards {
            let mut shard = shard_lock.write();
            shard.clear(&self.total_content_bytes);
        }
    }
}

impl Drop for WorkspaceCacheInner {
    fn drop(&mut self) {
        self.clear_all();
    }
}

pub struct WorkspaceCache {
    inner: Arc<WorkspaceCacheInner>,
}

impl std::fmt::Debug for WorkspaceCache {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("WorkspaceCache")
            .field("stats", &self.stats())
            .finish()
    }
}

/// Convenience module-level accessor returning the process-wide [`WorkspaceCache`] singleton.
pub fn global() -> &'static WorkspaceCache {
    WorkspaceCache::global()
}

impl WorkspaceCache {
    pub fn global() -> &'static WorkspaceCache {
        static GLOBAL: OnceLock<WorkspaceCache> = OnceLock::new();
        GLOBAL.get_or_init(|| {
            let disabled = std::env::var("KITE_NO_RAM_CACHE").map_or(false, |raw| {
                matches!(
                    raw.trim().to_ascii_lowercase().as_str(),
                    "1" | "true" | "yes" | "on"
                )
            });
            Self::with_capacity(!disabled, MAX_CACHE_CONTENT_BYTES)
        })
    }

    pub fn with_capacity(enabled: bool, max_content_bytes: usize) -> Self {
        Self {
            inner: Arc::new(WorkspaceCacheInner::new(enabled, max_content_bytes)),
        }
    }

    pub fn is_enabled(&self) -> bool {
        self.inner.enabled.load(Ordering::Acquire)
    }

    pub fn set_enabled(&self, val: bool) {
        self.inner.enabled.store(val, Ordering::Release);
        if !val {
            self.inner.clear_all();
        }
    }

    pub fn clear_all(&self) {
        self.inner.clear_all();
    }

    pub fn begin_watched_walk(&self, root: &Path) -> Option<(Arc<DirWatcher>, u64)> {
        if !self.is_enabled() {
            return None;
        }
        let root_key = normalize_cache_key(root);
        let watcher = self.inner.ensure_watcher(&root_key)?;
        let epoch = watcher.tree_epoch.load(Ordering::Acquire);
        Some((watcher, epoch))
    }

    pub fn watcher_epoch_for(&self, root: &Path) -> Option<(u64, u64, u64)> {
        if !self.is_enabled() {
            return None;
        }
        let root_key = normalize_cache_key(root);
        let watcher = self.inner.ensure_watcher(&root_key)?;
        if !watcher.active.load(Ordering::Acquire) {
            return None;
        }
        Some((
            watcher.watcher_id,
            watcher.tree_epoch.load(Ordering::Acquire),
            watcher.mutation_seq.load(Ordering::Acquire),
        ))
    }

    pub fn get_tree(
        &self,
        root: &Path,
        hidden: bool,
        no_ignore: bool,
        max_depth: Option<usize>,
    ) -> Option<Arc<TreeRecord>> {
        if !self.is_enabled() {
            return None;
        }
        let key: TreeKey = (normalize_cache_key(root), hidden, no_ignore, max_depth);
        let maybe_rec = {
            let trees = self.inner.trees.lock();
            trees.get(&key).cloned()
        }?;

        if maybe_rec.dirty.load(Ordering::Acquire) {
            let mut trees = self.inner.trees.lock();
            if trees
                .get(&key)
                .map_or(false, |cur| Arc::ptr_eq(cur, &maybe_rec))
            {
                trees.remove(&key);
            }
            return None;
        }

        let watcher_valid = {
            let watchers = self.inner.watchers.lock();
            watchers.get(&key.0).map_or(false, |w| {
                w.active.load(Ordering::Acquire)
                    && w.tree_epoch.load(Ordering::Acquire) == maybe_rec.watcher_epoch
            })
        };

        if !watcher_valid {
            maybe_rec.dirty.store(true, Ordering::Release);
            let mut trees = self.inner.trees.lock();
            if trees
                .get(&key)
                .map_or(false, |cur| Arc::ptr_eq(cur, &maybe_rec))
            {
                trees.remove(&key);
            }
            return None;
        }

        Some(maybe_rec)
    }

    pub fn get_or_lead_tree(
        &self,
        root: &Path,
        hidden: bool,
        no_ignore: bool,
        max_depth: Option<usize>,
        abort_flag: Option<&AtomicBool>,
    ) -> TreeLookup {
        if !self.is_enabled() {
            return TreeLookup::Bypass;
        }

        if let Some(hit) = self.get_tree(root, hidden, no_ignore, max_depth) {
            self.inner.tree_hits.fetch_add(1, Ordering::Relaxed);
            return TreeLookup::Hit(hit);
        }

        let key: TreeKey = (normalize_cache_key(root), hidden, no_ignore, max_depth);
        let existing_inflight = {
            let mut inflight_map = self.inner.inflight_trees.lock();
            if let Some(hit) = self.get_tree(root, hidden, no_ignore, max_depth) {
                self.inner.tree_hits.fetch_add(1, Ordering::Relaxed);
                return TreeLookup::Hit(hit);
            }
            if let Some(inflight) = inflight_map.get(&key) {
                Some(Arc::clone(inflight))
            } else {
                let created = Arc::new(InflightTreeBuild {
                    done: AtomicBool::new(false),
                    result: Mutex::new(None),
                    cv: Condvar::new(),
                });
                inflight_map.insert(key.clone(), Arc::clone(&created));
                self.inner.tree_misses.fetch_add(1, Ordering::Relaxed);
                return TreeLookup::Lead(TreeBuildGuard {
                    inner: Arc::clone(&self.inner),
                    key,
                    inflight: created,
                });
            }
        };

        if let Some(inflight) = existing_inflight {
            let mut guard = inflight.result.lock();
            while !inflight.done.load(Ordering::Acquire) {
                if abort_flag.is_some_and(|f| f.load(Ordering::Acquire)) {
                    return TreeLookup::Bypass;
                }
                inflight
                    .cv
                    .wait_for(&mut guard, Duration::from_millis(50));
            }
            if let Some(rec) = guard.as_ref() {
                if !rec.dirty.load(Ordering::Acquire) {
                    self.inner.tree_hits.fetch_add(1, Ordering::Relaxed);
                    return TreeLookup::Hit(Arc::clone(rec));
                }
            }
        }

        TreeLookup::Bypass
    }

    #[allow(clippy::too_many_arguments)]
    pub fn put_tree(
        &self,
        root: &Path,
        hidden: bool,
        no_ignore: bool,
        max_depth: Option<usize>,
        entries: Vec<CachedFileEntry>,
        skipped_ignored: usize,
        watcher: &DirWatcher,
        start_epoch: u64,
    ) -> Arc<TreeRecord> {
        let root_key = normalize_cache_key(root);
        let key: TreeKey = (root_key.clone(), hidden, no_ignore, max_depth);
        let stale = !watcher.active.load(Ordering::Acquire)
            || watcher.tree_epoch.load(Ordering::Acquire) != start_epoch
            || !self.is_enabled();

        let record = Arc::new(TreeRecord {
            root: root_key,
            hidden,
            no_ignore,
            max_depth,
            entries: Arc::new(entries),
            skipped_ignored,
            dirty: Arc::new(AtomicBool::new(stale)),
            watcher_epoch: start_epoch,
            built_at: Instant::now(),
        });

        if !stale && record.entries.len() <= MAX_CACHED_TREE_ENTRIES {
            let mut trees = self.inner.trees.lock();
            trees.remove(&key);
            let mut total_entries: usize = trees.values().map(|r| r.entries.len()).sum();
            while total_entries + record.entries.len() > MAX_CACHED_TREE_ENTRIES {
                let Some(oldest_key) = trees
                    .iter()
                    .min_by_key(|(_, r)| r.built_at)
                    .map(|(k, _)| k.clone())
                else {
                    break;
                };
                if let Some(evicted) = trees.remove(&oldest_key) {
                    total_entries = total_entries.saturating_sub(evicted.entries.len());
                    evicted.dirty.store(true, Ordering::Release);
                }
            }
            trees.insert(key.clone(), Arc::clone(&record));
        }

        let inflight = {
            let mut inflight_map = self.inner.inflight_trees.lock();
            inflight_map.remove(&key)
        };
        if let Some(inflight) = inflight {
            let mut guard = inflight.result.lock();
            *guard = Some(Arc::clone(&record));
            inflight.done.store(true, Ordering::Release);
            inflight.cv.notify_all();
        }

        record
    }

    pub fn read_file_cached(&self, path: &Path) -> std::io::Result<Arc<Vec<u8>>> {
        let key = normalize_cache_key(path);
        if let Some(CachedContentPayload::TextOrBytes(bytes)) =
            self.inner.lookup_cached_entry(&key, path)
        {
            self.inner.content_hits.fetch_add(1, Ordering::Relaxed);
            return Ok(bytes);
        }

        self.inner.content_misses.fetch_add(1, Ordering::Relaxed);

        let watcher = if self.is_enabled() {
            self.inner.find_covering_watcher(&key)
        } else {
            None
        };
        let mut_before = watcher
            .as_ref()
            .map(|w| w.mutation_seq.load(Ordering::Acquire));
        let reset_before = watcher
            .as_ref()
            .map(|w| w.reset_epoch.load(Ordering::Acquire))
            .unwrap_or(0);

        let meta = std::fs::metadata(path)?;
        let file_len = meta.len();
        let mtime = meta.modified().ok();
        let bytes = std::fs::read(path)?;
        let arc = Arc::new(bytes);

        if self.is_enabled() && arc.len() <= self.inner.single_file_cap() {
            let unchanged_during_read = match (&watcher, mut_before) {
                (Some(w), Some(before)) => {
                    w.active.load(Ordering::Acquire)
                        && w.mutation_seq.load(Ordering::Acquire) == before
                }
                _ => true,
            };
            if unchanged_during_read {
                self.inner.insert_content_slot(ContentSlot {
                    key,
                    payload: CachedContentPayload::TextOrBytes(Arc::clone(&arc)),
                    cost_bytes: arc.len().max(1),
                    ref_count: AtomicU8::new(1),
                    watcher_id: watcher.as_ref().map(|w| w.watcher_id),
                    content_epoch: reset_before,
                    mtime,
                    file_len,
                });
            }
        }

        Ok(arc)
    }

    pub fn read_for_search(&self, path: &Path) -> std::io::Result<SearchReadResult> {
        let key = normalize_cache_key(path);
        if let Some(payload) = self.inner.lookup_cached_entry(&key, path) {
            self.inner.content_hits.fetch_add(1, Ordering::Relaxed);
            return Ok(match payload {
                CachedContentPayload::TextOrBytes(bytes) => {
                    if is_binary_sample(&bytes[..bytes.len().min(BINARY_SAMPLE_LIMIT)]) {
                        SearchReadResult::SkipBinary
                    } else {
                        SearchReadResult::Bytes(bytes)
                    }
                }
                CachedContentPayload::BinarySentinel => SearchReadResult::SkipBinary,
            });
        }

        self.inner.content_misses.fetch_add(1, Ordering::Relaxed);

        let meta = std::fs::metadata(path)?;
        let file_len = meta.len();
        let cap = if self.is_enabled() {
            self.inner.single_file_cap()
        } else {
            MAX_SINGLE_CACHED_FILE_BYTES
        };
        if file_len as usize > cap {
            return Ok(SearchReadResult::StreamFromDisk);
        }

        let watcher = if self.is_enabled() {
            self.inner.find_covering_watcher(&key)
        } else {
            None
        };
        let mut_before = watcher
            .as_ref()
            .map(|w| w.mutation_seq.load(Ordering::Acquire));
        let reset_before = watcher
            .as_ref()
            .map(|w| w.reset_epoch.load(Ordering::Acquire))
            .unwrap_or(0);
        let mtime = meta.modified().ok();

        let bytes = std::fs::read(path)?;
        if bytes.len() > cap {
            return Ok(SearchReadResult::StreamFromDisk);
        }

        let sample = &bytes[..bytes.len().min(BINARY_SAMPLE_LIMIT)];
        let is_bin = is_binary_sample(sample);

        let unchanged_during_read = match (&watcher, mut_before) {
            (Some(w), Some(before)) => {
                w.active.load(Ordering::Acquire)
                    && w.mutation_seq.load(Ordering::Acquire) == before
            }
            _ => true,
        };

        if is_bin {
            if self.is_enabled() && unchanged_during_read {
                self.inner.insert_content_slot(ContentSlot {
                    key,
                    payload: CachedContentPayload::BinarySentinel,
                    cost_bytes: BINARY_SENTINEL_COST_BYTES,
                    ref_count: AtomicU8::new(1),
                    watcher_id: watcher.as_ref().map(|w| w.watcher_id),
                    content_epoch: reset_before,
                    mtime,
                    file_len,
                });
            }
            return Ok(SearchReadResult::SkipBinary);
        }

        let arc = Arc::new(bytes);
        if self.is_enabled() && unchanged_during_read {
            self.inner.insert_content_slot(ContentSlot {
                key,
                payload: CachedContentPayload::TextOrBytes(Arc::clone(&arc)),
                cost_bytes: arc.len().max(1),
                ref_count: AtomicU8::new(1),
                watcher_id: watcher.as_ref().map(|w| w.watcher_id),
                content_epoch: reset_before,
                mtime,
                file_len,
            });
        }

        Ok(SearchReadResult::Bytes(arc))
    }

    pub fn invalidate_file_mutation(&self, path: &Path, created_or_deleted: bool) {
        let key = normalize_cache_key(path);

        {
            let watchers = self.inner.watchers.lock();
            for (root, watcher) in watchers.iter() {
                if key.starts_with(root) || key == *root {
                    watcher.mutation_seq.fetch_add(1, Ordering::Release);
                    if created_or_deleted {
                        watcher.tree_epoch.fetch_add(1, Ordering::Release);
                    }
                }
            }
        }

        if created_or_deleted {
            let mut trees = self.inner.trees.lock();
            let victims: Vec<TreeKey> = trees
                .keys()
                .filter(|k| key.starts_with(&k.0) || k.0.starts_with(&key))
                .cloned()
                .collect();
            for tkey in victims {
                if let Some(rec) = trees.remove(&tkey) {
                    rec.dirty.store(true, Ordering::Release);
                }
            }
            drop(trees);

            for shard_lock in &self.inner.shards {
                let mut shard = shard_lock.write();
                let mut idx = 0usize;
                while idx < shard.slots.len() {
                    if shard.slots[idx].key == key || shard.slots[idx].key.starts_with(&key) {
                        shard.remove_at(idx, &self.inner.total_content_bytes);
                    } else {
                        idx += 1;
                    }
                }
            }
        } else {
            let s_idx = shard_index(&key);
            let mut shard = self.inner.shards[s_idx].write();
            shard.remove_key(&key, &self.inner.total_content_bytes);
        }
    }

    pub fn invalidate_tree(&self, path: &Path) {
        let key = normalize_cache_key(path);
        {
            let watchers = self.inner.watchers.lock();
            for (root, watcher) in watchers.iter() {
                if root.starts_with(&key) || key.starts_with(root) {
                    watcher.tree_epoch.fetch_add(1, Ordering::Release);
                    watcher.mutation_seq.fetch_add(1, Ordering::Release);
                }
            }
        }
        self.inner.invalidate_prefix(&key, true);
    }

    pub fn unwatch_root(&self, root: &Path) {
        let key = normalize_cache_key(root);
        let removed = {
            let mut watchers = self.inner.watchers.lock();
            watchers.remove(&key)
        };
        if let Some(watcher) = removed {
            watcher.stop();
        }
        self.inner.invalidate_prefix(&key, true);
    }

    pub fn stats(&self) -> WorkspaceCacheStats {
        let watched_roots = self.inner.watchers.lock().len();
        let cached_trees = self.inner.trees.lock().len();
        let mut cached_files = 0usize;
        for shard_lock in &self.inner.shards {
            cached_files += shard_lock.read().slots.len();
        }
        WorkspaceCacheStats {
            enabled: self.is_enabled(),
            watched_roots,
            cached_trees,
            cached_files,
            content_bytes: self.inner.total_content_bytes.load(Ordering::Relaxed),
            max_content_bytes: self.inner.max_content_bytes,
            tree_hits: self.inner.tree_hits.load(Ordering::Relaxed),
            tree_misses: self.inner.tree_misses.load(Ordering::Relaxed),
            content_hits: self.inner.content_hits.load(Ordering::Relaxed),
            content_misses: self.inner.content_misses.load(Ordering::Relaxed),
        }
    }
}

fn shard_index(key: &Path) -> usize {
    use std::hash::{Hash, Hasher};
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    key.hash(&mut hasher);
    (hasher.finish() as usize) & (CACHE_SHARD_COUNT - 1)
}

fn normalize_cache_key(path: &Path) -> PathBuf {
    let abs = if path.is_relative() {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    } else {
        path.to_path_buf()
    };

    let stripped = strip_verbatim_for_key(&abs);
    let mut out = PathBuf::new();
    for comp in stripped.components() {
        match comp {
            Component::Prefix(p) => {
                #[cfg(windows)]
                {
                    let s = p.as_os_str().to_string_lossy().to_ascii_lowercase();
                    out.push(s);
                }
                #[cfg(not(windows))]
                {
                    out.push(p.as_os_str());
                }
            }
            Component::RootDir => out.push(Component::RootDir.as_os_str()),
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            Component::Normal(seg) => {
                #[cfg(windows)]
                {
                    let s = seg.to_string_lossy().to_ascii_lowercase();
                    out.push(s);
                }
                #[cfg(not(windows))]
                {
                    out.push(seg);
                }
            }
        }
    }
    out
}

#[cfg(windows)]
fn strip_verbatim_for_key(path: &Path) -> PathBuf {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};

    const VERBATIM: [u16; 4] = [b'\\' as u16, b'\\' as u16, b'?' as u16, b'\\' as u16];
    const VERBATIM_UNC: [u16; 8] = [
        b'\\' as u16,
        b'\\' as u16,
        b'?' as u16,
        b'\\' as u16,
        b'U' as u16,
        b'N' as u16,
        b'C' as u16,
        b'\\' as u16,
    ];

    let wide: Vec<u16> = path.as_os_str().encode_wide().collect();
    if wide.starts_with(&VERBATIM_UNC) {
        let mut stripped = Vec::with_capacity(wide.len().saturating_sub(6));
        stripped.push(b'\\' as u16);
        stripped.push(b'\\' as u16);
        stripped.extend_from_slice(&wide[8..]);
        return PathBuf::from(OsString::from_wide(&stripped));
    }
    if wide.starts_with(&VERBATIM) {
        return PathBuf::from(OsString::from_wide(&wide[4..]));
    }
    path.to_path_buf()
}

#[cfg(not(windows))]
fn strip_verbatim_for_key(path: &Path) -> PathBuf {
    path.to_path_buf()
}

#[cfg(windows)]
fn start_windows_watcher(
    weak_inner: Weak<WorkspaceCacheInner>,
    root: PathBuf,
    watcher_id: u64,
    last_used: u64,
) -> Option<Arc<DirWatcher>> {
    use std::ffi::{c_void, OsString};
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use windows_sys::Win32::Foundation::{
        CloseHandle, GetLastError, ERROR_IO_PENDING, ERROR_NOTIFY_ENUM_DIR,
        ERROR_OPERATION_ABORTED, HANDLE, INVALID_HANDLE_VALUE, WAIT_OBJECT_0,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, ReadDirectoryChangesW, FILE_ACTION_ADDED, FILE_ACTION_REMOVED,
        FILE_ACTION_RENAMED_NEW_NAME, FILE_ACTION_RENAMED_OLD_NAME, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OVERLAPPED, FILE_LIST_DIRECTORY, FILE_NOTIFY_CHANGE_DIR_NAME,
        FILE_NOTIFY_CHANGE_FILE_NAME, FILE_NOTIFY_CHANGE_LAST_WRITE, FILE_NOTIFY_CHANGE_SIZE,
        FILE_NOTIFY_INFORMATION, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
        OPEN_EXISTING,
    };
    use windows_sys::Win32::System::IO::{CancelIoEx, GetOverlappedResult, OVERLAPPED};
    use windows_sys::Win32::System::Threading::{
        CreateEventW, ResetEvent, WaitForMultipleObjects, INFINITE,
    };

    let stop_event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
    if stop_event.is_null() {
        return None;
    }

    let watcher = Arc::new(DirWatcher {
        watcher_id,
        root: root.clone(),
        tree_epoch: AtomicU64::new(0),
        mutation_seq: AtomicU64::new(0),
        reset_epoch: AtomicU64::new(0),
        active: AtomicBool::new(true),
        last_used: AtomicU64::new(last_used),
        stop_event: AtomicUsize::new(stop_event as usize),
        thread: Mutex::new(None),
    });

    let weak_watcher = Arc::downgrade(&watcher);
    let (ready_tx, ready_rx) = std::sync::mpsc::sync_channel::<bool>(1);
    let stop_event_addr = stop_event as usize;

    let spawn_res = std::thread::Builder::new()
        .name(format!("kite-ctx-watch-{watcher_id}"))
        .spawn(move || {
            let mut wide_root: Vec<u16> = root.as_os_str().encode_wide().collect();
            wide_root.push(0);

            let h_dir = unsafe {
                CreateFileW(
                    wide_root.as_ptr(),
                    FILE_LIST_DIRECTORY,
                    FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                    std::ptr::null(),
                    OPEN_EXISTING,
                    FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OVERLAPPED,
                    std::ptr::null_mut(),
                )
            };
            if h_dir.is_null() || h_dir == INVALID_HANDLE_VALUE {
                if let Some(w) = weak_watcher.upgrade() {
                    w.active.store(false, Ordering::Release);
                }
                let _ = ready_tx.send(false);
                return;
            }

            let io_event = unsafe { CreateEventW(std::ptr::null(), 1, 0, std::ptr::null()) };
            if io_event.is_null() {
                unsafe {
                    CloseHandle(h_dir);
                }
                if let Some(w) = weak_watcher.upgrade() {
                    w.active.store(false, Ordering::Release);
                }
                let _ = ready_tx.send(false);
                return;
            }

            let mut buf = vec![0u32; 16 * 1024];
            let mut overlapped: OVERLAPPED = unsafe { std::mem::zeroed() };
            overlapped.hEvent = io_event;

            let filter = FILE_NOTIFY_CHANGE_FILE_NAME
                | FILE_NOTIFY_CHANGE_DIR_NAME
                | FILE_NOTIFY_CHANGE_SIZE
                | FILE_NOTIFY_CHANGE_LAST_WRITE;

            let issue_read = |buf: &mut [u32], overlapped: &mut OVERLAPPED| -> bool {
                unsafe {
                    let _ = ResetEvent(io_event);
                    *overlapped = std::mem::zeroed();
                    overlapped.hEvent = io_event;
                    let ok = ReadDirectoryChangesW(
                        h_dir,
                        buf.as_mut_ptr() as *mut c_void,
                        (buf.len() * std::mem::size_of::<u32>()) as u32,
                        1,
                        filter,
                        std::ptr::null_mut(),
                        overlapped as *mut OVERLAPPED,
                        None,
                    );
                    ok != 0 || GetLastError() == ERROR_IO_PENDING
                }
            };

            if !issue_read(&mut buf, &mut overlapped) {
                unsafe {
                    CloseHandle(io_event);
                    CloseHandle(h_dir);
                }
                if let Some(w) = weak_watcher.upgrade() {
                    w.active.store(false, Ordering::Release);
                }
                let _ = ready_tx.send(false);
                return;
            }

            let _ = ready_tx.send(true);
            let handles: [HANDLE; 2] = [io_event, stop_event_addr as HANDLE];

            loop {
                let wait = unsafe { WaitForMultipleObjects(2, handles.as_ptr(), 0, INFINITE) };
                if wait != WAIT_OBJECT_0 {
                    unsafe {
                        let _ = CancelIoEx(h_dir, std::ptr::null());
                        let mut xfer = 0u32;
                        let _ = GetOverlappedResult(h_dir, &overlapped, &mut xfer, 1);
                    }
                    break;
                }

                let mut bytes_returned = 0u32;
                let ok = unsafe {
                    GetOverlappedResult(h_dir, &overlapped, &mut bytes_returned, 0)
                };

                let Some(w) = weak_watcher.upgrade() else {
                    break;
                };
                if !w.active.load(Ordering::Acquire) {
                    break;
                }

                if ok == 0 {
                    let err = unsafe { GetLastError() };
                    if err == ERROR_OPERATION_ABORTED {
                        break;
                    }
                    if err == ERROR_NOTIFY_ENUM_DIR {
                        if let Some(inner) = weak_inner.upgrade() {
                            inner.on_watcher_overflow(&w);
                        }
                    } else {
                        w.active.store(false, Ordering::Release);
                        if let Some(inner) = weak_inner.upgrade() {
                            inner.on_watcher_overflow(&w);
                        }
                        break;
                    }
                } else if bytes_returned == 0 {
                    if let Some(inner) = weak_inner.upgrade() {
                        inner.on_watcher_overflow(&w);
                    }
                } else {
                    let total = bytes_returned as usize;
                    let mut offset = 0usize;
                    let inner_opt = weak_inner.upgrade();
                    while offset + 12 <= total {
                        let info_ptr = unsafe {
                            buf.as_ptr()
                                .cast::<u8>()
                                .add(offset)
                                .cast::<FILE_NOTIFY_INFORMATION>()
                        };
                        let info = unsafe { &*info_ptr };
                        let name_bytes = info.FileNameLength as usize;
                        if offset + 12 + name_bytes <= total {
                            let wide_slice = unsafe {
                                std::slice::from_raw_parts(
                                    info.FileName.as_ptr(),
                                    name_bytes / 2,
                                )
                            };
                            let rel_path = PathBuf::from(OsString::from_wide(wide_slice));
                            let created_or_deleted = matches!(
                                info.Action,
                                FILE_ACTION_ADDED
                                    | FILE_ACTION_REMOVED
                                    | FILE_ACTION_RENAMED_OLD_NAME
                                    | FILE_ACTION_RENAMED_NEW_NAME
                            );
                            if let Some(ref inner) = inner_opt {
                                inner.on_watcher_fs_event(&w, &rel_path, created_or_deleted);
                            }
                        }
                        if info.NextEntryOffset == 0 {
                            break;
                        }
                        let next = info.NextEntryOffset as usize;
                        if next < 12 || next % 4 != 0 {
                            break;
                        }
                        offset = offset.saturating_add(next);
                    }
                }

                drop(w);
                if !issue_read(&mut buf, &mut overlapped) {
                    if let Some(w) = weak_watcher.upgrade() {
                        w.active.store(false, Ordering::Release);
                        if let Some(inner) = weak_inner.upgrade() {
                            inner.on_watcher_overflow(&w);
                        }
                    }
                    break;
                }
            }

            unsafe {
                CloseHandle(io_event);
                CloseHandle(h_dir);
            }
        });

    let Ok(handle) = spawn_res else {
        watcher.active.store(false, Ordering::Release);
        return None;
    };
    *watcher.thread.lock() = Some(handle);

    match ready_rx.recv() {
        Ok(true) => Some(watcher),
        _ => {
            watcher.stop();
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn binary_sample_detects_nul_and_spares_utf16_bom() {
        assert!(!is_binary_sample(b""));
        assert!(!is_binary_sample(b"fn main() {}\n"));
        assert!(is_binary_sample(b"abc\x00def"));
        // UTF-16 LE BOM ("hi") contains NUL bytes
        assert!(!is_binary_sample(&[0xFF, 0xFE, b'h', 0x00, b'i', 0x00]));
        // UTF-16 BE BOM ("hi") contains NUL bytes
        assert!(!is_binary_sample(&[0xFE, 0xFF, 0x00, b'h', 0x00, b'i']));
        // UTF-32 LE BOM still treated as non-UTF-16 binary NUL sample
        assert!(is_binary_sample(&[0xFF, 0xFE, 0x00, 0x00, b'a', 0x00]));
    }

    #[test]
    fn saturating_clock_cache_evicts_cold_entries_within_capacity() {
        let dir = tempfile::tempdir().unwrap();
        let cache = WorkspaceCache::with_capacity(true, 1_000);

        let f1 = dir.path().join("f1.txt");
        let f2 = dir.path().join("f2.txt");
        let f3 = dir.path().join("f3.txt");
        std::fs::write(&f1, vec![b'a'; 450]).unwrap();
        std::fs::write(&f2, vec![b'b'; 450]).unwrap();
        std::fs::write(&f3, vec![b'c'; 450]).unwrap();

        let _ = cache.read_file_cached(&f1).unwrap();
        // Bump f1 ref count so it is warmer than f2
        let _ = cache.read_file_cached(&f1).unwrap();
        let _ = cache.read_file_cached(&f2).unwrap();
        assert!(cache.stats().content_bytes <= 1_000);

        // Inserting f3 (450 bytes) exceeds 1000 bytes and must evict under CLOCK
        let _ = cache.read_file_cached(&f3).unwrap();
        let st = cache.stats();
        assert!(st.content_bytes <= 1_000);
        assert!(st.cached_files <= 2);
        assert!(st.content_hits >= 1);
        assert!(st.content_misses >= 3);
    }

    #[test]
    fn read_for_search_caches_binary_sentinel_and_streams_oversized_files() {
        let dir = tempfile::tempdir().unwrap();
        let cache = WorkspaceCache::with_capacity(true, 4_096);

        let text_file = dir.path().join("code.rs");
        let bin_file = dir.path().join("blob.bin");
        let big_file = dir.path().join("huge.log");

        std::fs::write(&text_file, b"pub fn hello() {}\n").unwrap();
        std::fs::write(&bin_file, b"PNG\x00\x01\x02\x03").unwrap();
        std::fs::write(&big_file, vec![b'x'; 5_000]).unwrap();

        match cache.read_for_search(&text_file).unwrap() {
            SearchReadResult::Bytes(b) => assert_eq!(&b[..], b"pub fn hello() {}\n"),
            other => panic!("expected Bytes, got {other:?}"),
        }
        // Second search read hits RAM cache
        assert!(matches!(
            cache.read_for_search(&text_file).unwrap(),
            SearchReadResult::Bytes(_)
        ));

        assert!(matches!(
            cache.read_for_search(&bin_file).unwrap(),
            SearchReadResult::SkipBinary
        ));
        assert!(matches!(
            cache.read_for_search(&bin_file).unwrap(),
            SearchReadResult::SkipBinary
        ));
        // Binary sentinel costs BINARY_SENTINEL_COST_BYTES (256)
        assert_eq!(
            cache.stats().content_bytes,
            b"pub fn hello() {}\n".len() + BINARY_SENTINEL_COST_BYTES
        );

        // read_file_cached still returns raw bytes for the binary file
        let raw_bin = cache.read_file_cached(&bin_file).unwrap();
        assert_eq!(&raw_bin[..], b"PNG\x00\x01\x02\x03");

        assert!(matches!(
            cache.read_for_search(&big_file).unwrap(),
            SearchReadResult::StreamFromDisk
        ));
    }

    #[test]
    fn explicit_invalidation_and_disable_clear_cached_state() {
        let dir = tempfile::tempdir().unwrap();
        let cache = WorkspaceCache::with_capacity(true, MAX_CACHE_CONTENT_BYTES);
        let file = dir.path().join("note.txt");
        std::fs::write(&file, b"v1").unwrap();

        assert_eq!(&cache.read_file_cached(&file).unwrap()[..], b"v1");
        std::fs::write(&file, b"v2").unwrap();
        cache.invalidate_file_mutation(&file, false);
        assert_eq!(&cache.read_file_cached(&file).unwrap()[..], b"v2");

        cache.set_enabled(false);
        assert!(!cache.is_enabled());
        assert_eq!(cache.stats().cached_files, 0);
        assert!(matches!(
            cache.get_or_lead_tree(dir.path(), false, false, None, None),
            TreeLookup::Bypass
        ));
    }

    #[cfg(windows)]
    #[test]
    fn windows_watcher_tracks_epochs_coalesces_singleflight_and_invalidates_on_write() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let file = root.join("watched.txt");
        std::fs::write(&file, b"initial-content").unwrap();

        let cache = Arc::new(WorkspaceCache::with_capacity(true, MAX_CACHE_CONTENT_BYTES));
        let (watcher, start_epoch) = cache.begin_watched_walk(root).expect("windows watcher");
        assert!(watcher.active.load(Ordering::Acquire));

        let cache_follower = Arc::clone(&cache);
        let root_buf = root.to_path_buf();

        let lead = cache.get_or_lead_tree(root, false, false, None, None);
        assert!(matches!(lead, TreeLookup::Lead(_)));

        let follower_thread = std::thread::spawn(move || {
            cache_follower.get_or_lead_tree(&root_buf, false, false, None, None)
        });
        std::thread::sleep(Duration::from_millis(20));

        let entry = CachedFileEntry {
            abs_path: file.clone(),
            rel_path: "watched.txt".to_string(),
            file_name: "watched.txt".to_string(),
            ext_lower: "txt".to_string(),
            is_dir: false,
            is_file: true,
            is_symlink: false,
        };
        let put_rec = cache.put_tree(
            root,
            false,
            false,
            None,
            vec![entry],
            0,
            &watcher,
            start_epoch,
        );
        drop(lead);

        match follower_thread.join().unwrap() {
            TreeLookup::Hit(rec) => assert_eq!(rec.entries.len(), put_rec.entries.len()),
            _ => panic!("expected follower to coalesce onto Hit"),
        }

        // Warm read_file_cached under active watcher
        assert_eq!(&cache.read_file_cached(&file).unwrap()[..], b"initial-content");
        let seq_before = cache.watcher_epoch_for(root).unwrap().2;

        // Modify file on disk and wait briefly for overlapped ReadDirectoryChangesW notification
        std::fs::write(&file, b"updated-content").unwrap();
        let mut saw_bump = false;
        for _ in 0..40 {
            if cache.watcher_epoch_for(root).unwrap().2 > seq_before {
                saw_bump = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(saw_bump, "expected ReadDirectoryChangesW to bump mutation_seq");
        assert_eq!(&cache.read_file_cached(&file).unwrap()[..], b"updated-content");

        // Creating a new file bumps tree_epoch and dirties cached tree
        let created = root.join("added.txt");
        std::fs::write(&created, b"new").unwrap();
        let mut saw_tree_bump = false;
        for _ in 0..40 {
            if watcher.tree_epoch.load(Ordering::Acquire) > start_epoch {
                saw_tree_bump = true;
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(saw_tree_bump, "expected ReadDirectoryChangesW to bump tree_epoch on create");
        assert!(cache.get_tree(root, false, false, None).is_none());

        cache.unwatch_root(root);
        assert_eq!(cache.stats().watched_roots, 0);
    }

    #[test]
    fn singleflight_abandoned_lead_guard_wakes_waiter_without_deadlock() {
        let dir = tempfile::tempdir().unwrap();
        let cache = Arc::new(WorkspaceCache::with_capacity(true, MAX_CACHE_CONTENT_BYTES));
        let root = dir.path().to_path_buf();

        let lead = cache.get_or_lead_tree(&root, false, false, None, None);
        assert!(matches!(lead, TreeLookup::Lead(_)));

        let cache_follower = Arc::clone(&cache);
        let root_buf = root.clone();
        let handle = std::thread::spawn(move || {
            cache_follower.get_or_lead_tree(&root_buf, false, false, None, None)
        });

        std::thread::sleep(Duration::from_millis(20));
        // Drop guard without calling put_tree -> follower must wake cleanly with Bypass
        drop(lead);

        let res = handle.join().unwrap();
        assert!(matches!(res, TreeLookup::Bypass));
    }
}
