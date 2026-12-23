//! LRU multi-repository `CodeGraph` pool synchronized with `WorkspaceCache` OS watchers.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use kite_graph::{collect_workspace_files, default_graph_cache_path, CodeGraph};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::workspace_cache;

/// Default maximum number of active workspace semantic graphs kept in RAM.
pub const DEFAULT_GRAPH_POOL_CAP: usize = 4;

/// Optional environment override for `.kgraph` cache directory (useful for isolated tests).
pub const ENV_GRAPH_CACHE_DIR: &str = "KITE_GRAPH_CACHE_DIR";

/// Per-workspace footprint and runtime telemetry reported by [`GraphPool::pool_stats`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct GraphPoolEntryStats {
    pub root: String,
    pub files: usize,
    pub symbols: usize,
    pub edges: usize,
    pub approx_ram_bytes: usize,
    pub last_disk_bytes: u64,
    pub incremental_updates: u64,
}

const GIT_STATUS_CACHE_TTL: Duration = Duration::from_secs(5);

struct PoolEntry {
    graph: Arc<RwLock<CodeGraph>>,
    snapshot_path: PathBuf,
    last_used: AtomicU64,
    last_mutation_seq: AtomicU64,
    manifest: Mutex<HashMap<String, (u64, u64)>>,
    dirty_git_files: Mutex<Option<(u64, Instant, HashSet<String>)>>,
    git_diff_cache: Mutex<HashMap<String, (u64, Instant, String)>>,
}

/// Thread-safe LRU pool holding warm `CodeGraph` instances for up to `max_entries` repos.
pub struct GraphPool {
    max_entries: usize,
    lru_clock: AtomicU64,
    entries: RwLock<HashMap<PathBuf, Arc<PoolEntry>>>,
}

impl GraphPool {
    pub fn new(max_entries: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            lru_clock: AtomicU64::new(1),
            entries: RwLock::new(HashMap::new()),
        }
    }

    /// Return a cached `CodeGraph` for `root` (reconciling only dirty files if the OS
    /// watcher `mutation_seq` advanced), or load/build and insert it with LRU eviction.
    pub fn get_or_open(&self, root: &Path) -> Result<Arc<RwLock<CodeGraph>>> {
        let canonical = root
            .canonicalize()
            .map_err(|e| CtxError::InvalidInput(format!("cannot canonicalize {}: {e}", root.display())))?;

        let _ = workspace_cache::global().begin_watched_walk(&canonical);
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(&canonical)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);

        if let Some(entry) = self.entries.read().get(&canonical).cloned() {
            entry
                .last_used
                .store(self.lru_clock.fetch_add(1, Ordering::Relaxed), Ordering::Relaxed);
            let prev_seq = entry.last_mutation_seq.load(Ordering::Acquire);
            if current_seq != prev_seq {
                reconcile_dirty_files(&canonical, &entry);
                entry.last_mutation_seq.store(current_seq, Ordering::Release);
            }
            return Ok(Arc::clone(&entry.graph));
        }

        let snapshot_path = resolve_snapshot_path(&canonical);
        let (graph, _stats) = CodeGraph::open_or_build(&canonical, &snapshot_path)
            .map_err(CtxError::InvalidInput)?;
        let manifest = graph.manifest_mtime_sizes();
        let entry = Arc::new(PoolEntry {
            graph: Arc::new(RwLock::new(graph)),
            snapshot_path,
            last_used: AtomicU64::new(self.lru_clock.fetch_add(1, Ordering::Relaxed)),
            last_mutation_seq: AtomicU64::new(current_seq),
            manifest: Mutex::new(manifest),
            dirty_git_files: Mutex::new(None),
            git_diff_cache: Mutex::new(HashMap::new()),
        });

        let evicted = {
            let mut map = self.entries.write();
            if let Some(existing) = map.get(&canonical).cloned() {
                return Ok(Arc::clone(&existing.graph));
            }
            let mut victim: Option<Arc<PoolEntry>> = None;
            if map.len() >= self.max_entries {
                if let Some(lru_key) = map
                    .iter()
                    .min_by_key(|(_, e)| e.last_used.load(Ordering::Relaxed))
                    .map(|(k, _)| k.clone())
                {
                    victim = map.remove(&lru_key);
                }
            }
            map.insert(canonical, Arc::clone(&entry));
            victim
        };

        if let Some(old) = evicted {
            let _ = old.graph.write().save_snapshot(&old.snapshot_path);
        }

        Ok(Arc::clone(&entry.graph))
    }

    /// Incrementally patch a single workspace-relative file inside an already-open graph.
    pub fn notify_file_changed(&self, root: &Path, rel_path: &str) -> Result<bool> {
        let canonical = root
            .canonicalize()
            .unwrap_or_else(|_| root.to_path_buf());
        let Some(entry) = self.entries.read().get(&canonical).cloned() else {
            return Ok(false);
        };
        let norm_rel = rel_path.replace('\\', "/");
        let updated = entry
            .graph
            .write()
            .update_file(&canonical, &norm_rel)
            .map_err(CtxError::InvalidInput)?;
        let abs = canonical.join(&norm_rel);
        workspace_cache::global().invalidate_file_mutation(&abs, !abs.exists());
        {
            let mut manifest = entry.manifest.lock();
            if let Ok(meta) = std::fs::metadata(&abs) {
                manifest.insert(norm_rel, file_mtime_size(&meta));
            } else {
                manifest.remove(&norm_rel);
            }
        }
        if let Some((_, _, seq)) = workspace_cache::global().watcher_epoch_for(&canonical) {
            entry.last_mutation_seq.store(seq, Ordering::Release);
        }
        *entry.dirty_git_files.lock() = None;
        entry.git_diff_cache.lock().clear();
        entry
            .last_used
            .store(self.lru_clock.fetch_add(1, Ordering::Relaxed), Ordering::Relaxed);
        Ok(updated)
    }

    /// Return cached compact `git diff --unified=2` for `files`, refreshing only when
    /// the watcher `mutation_seq` advances or the short TTL expires.
    pub fn git_diff_for_files(&self, canonical: &Path, files: &[String]) -> Option<String> {
        if files.is_empty() || !canonical.join(".git").exists() {
            return None;
        }
        let mut sorted: Vec<String> = files.iter().take(12).cloned().collect();
        sorted.sort();
        sorted.dedup();
        let cache_key = sorted.join("|");
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(canonical)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);

        let entry = self.entries.read().get(canonical).cloned();
        if let Some(ref e) = entry {
            let guard = e.git_diff_cache.lock();
            if let Some((seq, ts, diff)) = guard.get(&cache_key) {
                if *seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                    return (!diff.is_empty()).then(|| diff.clone());
                }
            }
        }

        let mut cmd = crate::hidden_command("git");
        cmd.current_dir(canonical)
            .arg("diff")
            .arg("--unified=2")
            .arg("--");
        for f in &sorted {
            cmd.arg(f);
        }
        let output = cmd.output().ok()?;
        let diff_str = if output.status.success() {
            String::from_utf8_lossy(&output.stdout).trim().to_string()
        } else {
            String::new()
        };

        if let Some(e) = entry {
            let mut guard = e.git_diff_cache.lock();
            if guard.len() >= 32 {
                guard.clear();
            }
            guard.insert(cache_key, (current_seq, Instant::now(), diff_str.clone()));
        }
        (!diff_str.is_empty()).then_some(diff_str)
    }

    /// Return the cached set of git-dirty relative paths for `canonical`, refreshing only
    /// when the OS watcher `mutation_seq` advances or the short TTL expires.
    pub fn git_dirty_files(&self, canonical: &Path) -> Option<HashSet<String>> {
        if !canonical.join(".git").exists() {
            return None;
        }
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(canonical)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);
        let entry = self.entries.read().get(canonical).cloned();
        if let Some(ref e) = entry {
            let guard = e.dirty_git_files.lock();
            if let Some((seq, ts, ref files)) = *guard {
                if seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                    return Some(files.clone());
                }
            }
        }
        let fresh = read_git_dirty_files(canonical)?;
        if let Some(e) = entry {
            *e.dirty_git_files.lock() = Some((current_seq, Instant::now(), fresh.clone()));
        }
        Some(fresh)
    }

    /// Return footprint and incremental-update statistics for all currently resident graphs.
    pub fn pool_stats(&self) -> Vec<GraphPoolEntryStats> {
        let entries: Vec<(PathBuf, Arc<PoolEntry>)> = self
            .entries
            .read()
            .iter()
            .map(|(k, v)| (k.clone(), Arc::clone(v)))
            .collect();
        entries
            .into_iter()
            .map(|(root, entry)| {
                let s = entry.graph.read().stats();
                GraphPoolEntryStats {
                    root: root.to_string_lossy().replace('\\', "/"),
                    files: s.files,
                    symbols: s.symbols,
                    edges: s.edges,
                    approx_ram_bytes: s.approx_ram_bytes,
                    last_disk_bytes: s.last_disk_bytes,
                    incremental_updates: s.incremental_updates,
                }
            })
            .collect()
    }
}

/// Process-wide singleton [`GraphPool`] with default capacity of 4 active workspaces.
pub fn global_graph_pool() -> &'static GraphPool {
    static GLOBAL: OnceLock<GraphPool> = OnceLock::new();
    GLOBAL.get_or_init(|| GraphPool::new(DEFAULT_GRAPH_POOL_CAP))
}

fn resolve_snapshot_path(canonical_root: &Path) -> PathBuf {
    default_graph_cache_path(canonical_root)
}

fn file_mtime_size(meta: &std::fs::Metadata) -> (u64, u64) {
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_nanos() as u64)
        .unwrap_or(0);
    (mtime_ns, meta.len())
}

fn read_git_dirty_files(canonical: &Path) -> Option<HashSet<String>> {
    let output = crate::hidden_command("git")
        .current_dir(canonical)
        .args(["status", "--porcelain"])
        .output()
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let set = String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| {
            let trimmed = line.get(3..)?.trim();
            if trimmed.is_empty() {
                return None;
            }
            let path = trimmed
                .split(" -> ")
                .last()
                .unwrap_or(trimmed)
                .trim_matches('"');
            Some(path.replace('\\', "/"))
        })
        .collect();
    Some(set)
}

fn snapshot_workspace_manifest(root: &Path) -> HashMap<String, (u64, u64)> {
    collect_workspace_files(root)
        .into_iter()
        .map(|(rel, _abs, mtime_ns, size_bytes)| (rel, (mtime_ns, size_bytes)))
        .collect()
}

fn reconcile_dirty_files(root: &Path, entry: &PoolEntry) {
    let current = snapshot_workspace_manifest(root);
    let mut prev = entry.manifest.lock();
    let mut changed = Vec::new();
    for (rel, sig) in &current {
        if prev.get(rel) != Some(sig) {
            changed.push(rel.clone());
        }
    }
    for rel in prev.keys() {
        if !current.contains_key(rel) {
            changed.push(rel.clone());
        }
    }
    if !changed.is_empty() {
        let mut graph = entry.graph.write();
        for rel in &changed {
            let _ = graph.update_file(root, rel);
        }
    }
    *prev = current;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn open_cache_hit_notify_and_lru_eviction() {
        let cache_dir = tempfile::tempdir().unwrap();
        let old_env = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
        std::env::set_var(ENV_GRAPH_CACHE_DIR, cache_dir.path());

        let pool = GraphPool::new(2);
        let ws1 = tempfile::tempdir().unwrap();
        let ws2 = tempfile::tempdir().unwrap();
        let ws3 = tempfile::tempdir().unwrap();

        std::fs::write(ws1.path().join("a.rs"), "pub fn alpha() -> i32 { 1 }\n").unwrap();
        std::fs::write(ws2.path().join("b.rs"), "pub fn beta() -> i32 { 2 }\n").unwrap();
        std::fs::write(ws3.path().join("c.rs"), "pub fn gamma() -> i32 { 3 }\n").unwrap();

        let g1 = pool.get_or_open(ws1.path()).unwrap();
        let g1_again = pool.get_or_open(ws1.path()).unwrap();
        assert!(Arc::ptr_eq(&g1, &g1_again));

        // Incremental notify
        std::fs::write(ws1.path().join("a.rs"), "pub fn alpha_v2() -> i32 { 42 }\n").unwrap();
        let changed = pool.notify_file_changed(ws1.path(), "a.rs").unwrap();
        assert!(changed);
        let hits = g1.read().search_symbols("alpha_v2", 5);
        assert!(!hits.is_empty());

        let _g2 = pool.get_or_open(ws2.path()).unwrap();
        assert_eq!(pool.pool_stats().len(), 2);

        // Touch ws1 so ws2 is LRU, then open ws3 -> evicts ws2
        let _ = pool.get_or_open(ws1.path()).unwrap();
        let _g3 = pool.get_or_open(ws3.path()).unwrap();
        let stats = pool.pool_stats();
        assert_eq!(stats.len(), 2);

        match old_env {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }
}
