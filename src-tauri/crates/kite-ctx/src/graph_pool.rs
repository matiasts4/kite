//! LRU multi-repository `CodeGraph` pool with Base + per-slot overlay support,
//! synchronized with `WorkspaceCache` OS watchers.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use kite_graph::{
    collect_workspace_files, default_graph_cache_path, parse_source, AffectedTest, CodeGraph,
    ExploreResult, ImpactNode, LanguageKind, NeighborRef, SymbolHit,
};
use parking_lot::{Mutex, RwLock};
use serde::{Deserialize, Serialize};

use crate::error::{CtxError, Result};
use crate::shared_ctx::{canonical_git_workspace_root, canonical_workspace_root};
use crate::workspace_cache;

/// Default maximum number of active workspace semantic graphs kept in RAM.
pub const DEFAULT_GRAPH_POOL_CAP: usize = 4;

/// Optional environment override for `.kgraph` cache directory (useful for isolated tests).
pub const ENV_GRAPH_CACHE_DIR: &str = "KITE_GRAPH_CACHE_DIR";

/// High-bit tag applied to synthetic `sym_id` values emitted from per-slot overlays.
const OVERLAY_SYM_BIT: u32 = 0x8000_0000;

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
    #[serde(default)]
    pub active_overlays: usize,
    #[serde(default)]
    pub overlay_files: usize,
}

const GIT_STATUS_CACHE_TTL: Duration = Duration::from_secs(5);
const MAX_OVERLAY_FILE_BYTES: u64 = 1_048_576;

#[derive(Clone)]
struct SlotFileOverlay {
    mtime_ns: u64,
    size_bytes: u64,
    deleted: bool,
    symbols: Vec<SymbolHit>,
}

#[derive(Default)]
struct SlotOverlay {
    last_mutation_seq: u64,
    dirty_files: HashMap<String, SlotFileOverlay>,
    dirty_git_files: Option<(u64, Instant, HashSet<String>)>,
    git_diff_cache: HashMap<String, (u64, Instant, String)>,
}

/// Overlay-aware read view over one shared Base [`CodeGraph`] plus a slot's local dirty files.
///
/// For the main repository (or an untouched slot), `dirty_overrides` is empty and queries
/// pass straight through to the Base graph with zero copy overhead.
#[derive(Clone)]
pub struct SlotGraphView {
    base: Arc<RwLock<CodeGraph>>,
    dirty_overrides: HashMap<String, SlotFileOverlay>,
}

impl SlotGraphView {
    /// Return a reference to the shared Base [`CodeGraph`] handle.
    pub fn base_graph(&self) -> &Arc<RwLock<CodeGraph>> {
        &self.base
    }

    /// Number of locally overridden (modified or deleted) files in this slot view.
    pub fn overlay_file_count(&self) -> usize {
        self.dirty_overrides.len()
    }

    /// Search symbols across the Base graph and this slot's local overlay files.
    pub fn search_symbols(&self, query: &str, limit: usize) -> Vec<SymbolHit> {
        if self.dirty_overrides.is_empty() {
            return self.base.read().search_symbols(query, limit);
        }
        let mut hits: Vec<SymbolHit> = self
            .base
            .read()
            .search_symbols(query, limit.saturating_mul(2))
            .into_iter()
            .filter(|h| !self.dirty_overrides.contains_key(&h.rel_path))
            .collect();

        let q = query.trim().to_ascii_lowercase();
        let tokens: Vec<&str> = q
            .split(|c: char| !c.is_alphanumeric() && c != '_')
            .filter(|t| !t.is_empty())
            .collect();

        for (rel, ov) in &self.dirty_overrides {
            if ov.deleted {
                continue;
            }
            for sym in &ov.symbols {
                let score = score_overlay_symbol(sym, rel, &q, &tokens);
                if score > 0.0 {
                    let mut hit = sym.clone();
                    hit.score = score;
                    hits.push(hit);
                }
            }
        }

        hits.sort_by(|a, b| {
            b.score
                .partial_cmp(&a.score)
                .unwrap_or(std::cmp::Ordering::Equal)
                .then_with(|| a.rel_path.cmp(&b.rel_path))
                .then_with(|| a.start_line.cmp(&b.start_line))
        });
        hits.truncate(limit);
        hits
    }

    /// Return symbols defined in `rel_path`, preferring this slot's overlay when modified.
    pub fn file_symbols(&self, rel_path: &str) -> Vec<SymbolHit> {
        let norm = rel_path.replace('\\', "/");
        if let Some(ov) = self.dirty_overrides.get(&norm) {
            return if ov.deleted {
                Vec::new()
            } else {
                ov.symbols.clone()
            };
        }
        self.base.read().file_symbols(&norm)
    }

    /// Return 1-hop typed neighbors for `sym_id` (empty for synthetic overlay IDs).
    pub fn neighbors_1hop(&self, sym_id: u32, limit: usize) -> Vec<NeighborRef> {
        if sym_id & OVERLAY_SYM_BIT != 0 {
            return Vec::new();
        }
        let base_neighbors = self.base.read().neighbors_1hop(sym_id, limit);
        if self.dirty_overrides.is_empty() {
            return base_neighbors;
        }
        base_neighbors
            .into_iter()
            .filter(|n| {
                !self
                    .dirty_overrides
                    .get(&n.rel_path)
                    .map(|ov| ov.deleted)
                    .unwrap_or(false)
            })
            .collect()
    }

    /// Compute reverse-dependency blast radius for `target`, filtering deleted slot files.
    pub fn impact(&self, target: &str, max_depth: usize, limit: usize) -> Vec<ImpactNode> {
        let nodes = self.base.read().impact(target, max_depth, limit);
        if self.dirty_overrides.is_empty() {
            return nodes;
        }
        nodes
            .into_iter()
            .filter(|n| {
                !self
                    .dirty_overrides
                    .get(&n.rel_path)
                    .map(|ov| ov.deleted)
                    .unwrap_or(false)
            })
            .collect()
    }

    /// Resolve tests affected by `changed_rel_paths`, filtering deleted slot files.
    pub fn affected_tests(&self, changed_rel_paths: &[String], limit: usize) -> Vec<AffectedTest> {
        let tests = self.base.read().affected_tests(changed_rel_paths, limit);
        if self.dirty_overrides.is_empty() {
            return tests;
        }
        tests
            .into_iter()
            .filter(|t| {
                !self
                    .dirty_overrides
                    .get(&t.rel_path)
                    .map(|ov| ov.deleted)
                    .unwrap_or(false)
            })
            .collect()
    }

    /// Run a ranked symbol exploration query combining Base graph and slot overlay symbols.
    pub fn explore(&self, query: &str, limit: usize) -> ExploreResult {
        if self.dirty_overrides.is_empty() {
            return self.base.read().explore(query, limit);
        }
        let symbols = self.search_symbols(query, limit);
        let mut seen_syms: HashSet<u32> = symbols.iter().map(|s| s.sym_id).collect();
        let mut neighbors: Vec<NeighborRef> = Vec::new();
        for hit in &symbols {
            if hit.sym_id & OVERLAY_SYM_BIT != 0 {
                continue;
            }
            for nr in self.neighbors_1hop(hit.sym_id, 4) {
                if seen_syms.insert(nr.sym_id) {
                    neighbors.push(nr);
                }
            }
        }
        neighbors.truncate(limit.saturating_mul(2));
        let paths = self.base.read().explore(query, limit).paths;
        ExploreResult {
            query: query.to_string(),
            symbols,
            neighbors,
            paths,
        }
    }
}

struct PoolEntry {
    base_root: PathBuf,
    graph: Arc<RwLock<CodeGraph>>,
    snapshot_path: PathBuf,
    last_used: AtomicU64,
    last_mutation_seq: AtomicU64,
    manifest: Mutex<HashMap<String, (u64, u64)>>,
    dirty_git_files: Mutex<Option<(u64, Instant, HashSet<String>)>>,
    git_diff_cache: Mutex<HashMap<String, (u64, Instant, String)>>,
    overlays: Mutex<HashMap<PathBuf, SlotOverlay>>,
}

/// Thread-safe LRU pool holding one warm Base `CodeGraph` per canonical common repository
/// plus lightweight per-slot overlays keyed by physical slot root.
pub struct GraphPool {
    max_entries: usize,
    lru_clock: AtomicU64,
    evictions: AtomicU64,
    entries: RwLock<HashMap<PathBuf, Arc<PoolEntry>>>,
}

impl GraphPool {
    pub fn new(max_entries: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            lru_clock: AtomicU64::new(1),
            evictions: AtomicU64::new(0),
            entries: RwLock::new(HashMap::new()),
        }
    }

    /// Total number of LRU evictions performed since this pool was created.
    pub fn eviction_count(&self) -> u64 {
        self.evictions.load(Ordering::Relaxed)
    }

    /// Return the shared Base `CodeGraph` for `root` (keyed by canonical git common-dir
    /// root so parallel slots/worktrees share one Base graph and one `.kgraph` snapshot).
    pub fn get_or_open(&self, root: &Path) -> Result<Arc<RwLock<CodeGraph>>> {
        let (slot_root, base_root, entry) = self.open_entry(root)?;
        if slot_root != base_root {
            reconcile_slot_overlay(&slot_root, &entry);
        }
        Ok(Arc::clone(&entry.graph))
    }

    /// Return an overlay-aware [`SlotGraphView`] backed by the shared Base `CodeGraph`
    /// plus the small set of dirty/modified files in `root`.
    pub fn get_or_open_view(&self, root: &Path) -> Result<SlotGraphView> {
        let (slot_root, base_root, entry) = self.open_entry(root)?;
        let dirty_overrides = if slot_root == base_root {
            HashMap::new()
        } else {
            reconcile_slot_overlay(&slot_root, &entry)
        };
        Ok(SlotGraphView {
            base: Arc::clone(&entry.graph),
            dirty_overrides,
        })
    }

    fn open_entry(&self, root: &Path) -> Result<(PathBuf, PathBuf, Arc<PoolEntry>)> {
        let canonical = root.canonicalize().map_err(|e| {
            CtxError::InvalidInput(format!("cannot canonicalize {}: {e}", root.display()))
        })?;
        let slot_root = normalize_key(&canonical);
        let base_root = normalize_key(&canonical_git_workspace_root(&canonical));

        let _ = workspace_cache::global().begin_watched_walk(&base_root);
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(&base_root)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);

        if let Some(entry) = self.entries.read().get(&base_root).cloned() {
            entry
                .last_used
                .store(self.lru_clock.fetch_add(1, Ordering::Relaxed), Ordering::Relaxed);
            if slot_root == base_root {
                let prev_seq = entry.last_mutation_seq.load(Ordering::Acquire);
                if current_seq != prev_seq {
                    reconcile_dirty_files(&entry.base_root, &entry);
                    entry.last_mutation_seq.store(current_seq, Ordering::Release);
                }
            }
            return Ok((slot_root, base_root, entry));
        }

        let snapshot_path = resolve_snapshot_path(&base_root);
        let (graph, _stats) = CodeGraph::open_or_build(&base_root, &snapshot_path)
            .map_err(CtxError::InvalidInput)?;
        let manifest = graph.manifest_mtime_sizes();
        let entry = Arc::new(PoolEntry {
            base_root: base_root.clone(),
            graph: Arc::new(RwLock::new(graph)),
            snapshot_path,
            last_used: AtomicU64::new(self.lru_clock.fetch_add(1, Ordering::Relaxed)),
            last_mutation_seq: AtomicU64::new(current_seq),
            manifest: Mutex::new(manifest),
            dirty_git_files: Mutex::new(None),
            git_diff_cache: Mutex::new(HashMap::new()),
            overlays: Mutex::new(HashMap::new()),
        });

        let evicted = {
            let mut map = self.entries.write();
            if let Some(existing) = map.get(&base_root).cloned() {
                return Ok((slot_root, base_root, existing));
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
            map.insert(base_root.clone(), Arc::clone(&entry));
            victim
        };

        if let Some(old) = evicted {
            self.evictions.fetch_add(1, Ordering::Relaxed);
            let _ = old.graph.write().save_snapshot(&old.snapshot_path);
        }

        Ok((slot_root, base_root, entry))
    }

    /// Incrementally patch a single workspace-relative file inside an already-open graph.
    ///
    /// For the main repo root this updates the shared Base `CodeGraph`. For a parallel
    /// slot/worktree root this updates ONLY that slot's lightweight overlay so other slots
    /// and the Base graph remain untouched.
    pub fn notify_file_changed(&self, root: &Path, rel_path: &str) -> Result<bool> {
        let canonical = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
        let slot_root = normalize_key(&canonical);
        let base_root = normalize_key(&canonical_git_workspace_root(&canonical));
        let Some(entry) = self.entries.read().get(&base_root).cloned() else {
            return Ok(false);
        };
        let norm_rel = rel_path.replace('\\', "/");
        let abs = slot_root.join(&norm_rel);

        if slot_root != base_root {
            let overlay_entry = build_file_overlay(&slot_root, &norm_rel);
            let mut overlays = entry.overlays.lock();
            let slot_ov = overlays.entry(slot_root.clone()).or_default();
            slot_ov.dirty_files.insert(norm_rel, overlay_entry);
            slot_ov.dirty_git_files = None;
            slot_ov.git_diff_cache.clear();
            workspace_cache::global().invalidate_file_mutation(&abs, !abs.exists());
            if let Some((_, _, seq)) = workspace_cache::global().watcher_epoch_for(&slot_root) {
                slot_ov.last_mutation_seq = seq;
            }
            entry
                .last_used
                .store(self.lru_clock.fetch_add(1, Ordering::Relaxed), Ordering::Relaxed);
            return Ok(true);
        }

        let updated = entry
            .graph
            .write()
            .update_file(&entry.base_root, &norm_rel)
            .map_err(CtxError::InvalidInput)?;
        workspace_cache::global().invalidate_file_mutation(&abs, !abs.exists());
        {
            let mut manifest = entry.manifest.lock();
            if let Ok(meta) = std::fs::metadata(&abs) {
                manifest.insert(norm_rel, file_mtime_size(&meta));
            } else {
                manifest.remove(&norm_rel);
            }
        }
        if let Some((_, _, seq)) = workspace_cache::global().watcher_epoch_for(&base_root) {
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
        let slot_root = normalize_key(canonical);
        let base_root = normalize_key(&canonical_git_workspace_root(canonical));
        let mut sorted: Vec<String> = files.iter().take(12).cloned().collect();
        sorted.sort();
        sorted.dedup();
        let cache_key = sorted.join("|");
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(&slot_root)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);

        let entry = self.entries.read().get(&base_root).cloned();
        if let Some(ref e) = entry {
            if slot_root != base_root {
                let overlays = e.overlays.lock();
                if let Some(ov) = overlays.get(&slot_root) {
                    if let Some((seq, ts, diff)) = ov.git_diff_cache.get(&cache_key) {
                        if *seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                            return (!diff.is_empty()).then(|| diff.clone());
                        }
                    }
                }
            } else {
                let guard = e.git_diff_cache.lock();
                if let Some((seq, ts, diff)) = guard.get(&cache_key) {
                    if *seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                        return (!diff.is_empty()).then(|| diff.clone());
                    }
                }
            }
        }

        let mut cmd = crate::hidden_command("git");
        cmd.current_dir(&slot_root)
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
            if slot_root != base_root {
                let mut overlays = e.overlays.lock();
                let ov = overlays.entry(slot_root).or_default();
                if ov.git_diff_cache.len() >= 32 {
                    ov.git_diff_cache.clear();
                }
                ov.git_diff_cache
                    .insert(cache_key, (current_seq, Instant::now(), diff_str.clone()));
            } else {
                let mut guard = e.git_diff_cache.lock();
                if guard.len() >= 32 {
                    guard.clear();
                }
                guard.insert(cache_key, (current_seq, Instant::now(), diff_str.clone()));
            }
        }
        (!diff_str.is_empty()).then_some(diff_str)
    }

    /// Return the cached set of git-dirty relative paths for `canonical`, refreshing only
    /// when the OS watcher `mutation_seq` advances or the short TTL expires.
    pub fn git_dirty_files(&self, canonical: &Path) -> Option<HashSet<String>> {
        if !canonical.join(".git").exists() {
            return None;
        }
        let slot_root = normalize_key(canonical);
        let base_root = normalize_key(&canonical_git_workspace_root(canonical));
        let current_seq = workspace_cache::global()
            .watcher_epoch_for(&slot_root)
            .map(|(_, _, seq)| seq)
            .unwrap_or(0);
        let entry = self.entries.read().get(&base_root).cloned();
        if let Some(ref e) = entry {
            if slot_root != base_root {
                let overlays = e.overlays.lock();
                if let Some(ov) = overlays.get(&slot_root) {
                    if let Some((seq, ts, ref files)) = ov.dirty_git_files {
                        if seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                            return Some(files.clone());
                        }
                    }
                }
            } else {
                let guard = e.dirty_git_files.lock();
                if let Some((seq, ts, ref files)) = *guard {
                    if seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                        return Some(files.clone());
                    }
                }
            }
        }
        let fresh = read_git_dirty_files(&slot_root)?;
        if let Some(e) = entry {
            if slot_root != base_root {
                let mut overlays = e.overlays.lock();
                let ov = overlays.entry(slot_root).or_default();
                ov.dirty_git_files = Some((current_seq, Instant::now(), fresh.clone()));
            } else {
                *e.dirty_git_files.lock() = Some((current_seq, Instant::now(), fresh.clone()));
            }
        }
        Some(fresh)
    }

    /// Return footprint and incremental-update statistics for all currently resident Base graphs.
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
                let (active_overlays, overlay_files) = {
                    let overlays = entry.overlays.lock();
                    let active = overlays.len();
                    let files: usize = overlays.values().map(|o| o.dirty_files.len()).sum();
                    (active, files)
                };
                GraphPoolEntryStats {
                    root: root.to_string_lossy().replace('\\', "/"),
                    files: s.files,
                    symbols: s.symbols,
                    edges: s.edges,
                    approx_ram_bytes: s.approx_ram_bytes,
                    last_disk_bytes: s.last_disk_bytes,
                    incremental_updates: s.incremental_updates,
                    active_overlays,
                    overlay_files,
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

fn normalize_key(path: &Path) -> PathBuf {
    PathBuf::from(canonical_workspace_root(path))
}

fn resolve_snapshot_path(base_root: &Path) -> PathBuf {
    default_graph_cache_path(base_root)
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

fn build_file_overlay(slot_root: &Path, norm_rel: &str) -> SlotFileOverlay {
    let abs = slot_root.join(norm_rel);
    let Ok(meta) = std::fs::metadata(&abs) else {
        return SlotFileOverlay {
            mtime_ns: 0,
            size_bytes: 0,
            deleted: true,
            symbols: Vec::new(),
        };
    };
    let (mtime_ns, size_bytes) = file_mtime_size(&meta);
    if !meta.is_file() || size_bytes > MAX_OVERLAY_FILE_BYTES {
        return SlotFileOverlay {
            mtime_ns,
            size_bytes,
            deleted: false,
            symbols: Vec::new(),
        };
    }
    if LanguageKind::from_path(norm_rel).is_none() {
        return SlotFileOverlay {
            mtime_ns,
            size_bytes,
            deleted: false,
            symbols: Vec::new(),
        };
    }
    let Ok(bytes) = std::fs::read(&abs) else {
        return SlotFileOverlay {
            mtime_ns,
            size_bytes,
            deleted: false,
            symbols: Vec::new(),
        };
    };
    let parsed = parse_source(norm_rel, &bytes);
    let file_hash = blake3::hash(norm_rel.as_bytes()).as_bytes()[0..4]
        .iter()
        .fold(0u32, |acc, &b| (acc << 8) | b as u32);
    let symbols = parsed
        .symbols
        .into_iter()
        .enumerate()
        .map(|(idx, sym)| {
            let sym_id = OVERLAY_SYM_BIT | ((file_hash.wrapping_add(idx as u32)) & 0x7fff_ffff);
            SymbolHit {
                sym_id,
                rel_path: norm_rel.to_string(),
                name: sym.name,
                fqn: sym.fqn,
                kind: sym.kind.as_str().to_string(),
                start_line: sym.start_line,
                end_line: sym.end_line,
                sig_end_line: sym.sig_end_line,
                body_blake3: blake3::Hash::from_bytes(sym.body_blake3).to_hex().to_string(),
                sig_blake3: blake3::Hash::from_bytes(sym.sig_blake3).to_hex().to_string(),
                is_exported: sym.is_exported,
                is_test: sym.is_test,
                score: 1.0,
            }
        })
        .collect();
    SlotFileOverlay {
        mtime_ns,
        size_bytes,
        deleted: false,
        symbols,
    }
}

fn score_overlay_symbol(sym: &SymbolHit, rel_path: &str, q_lower: &str, tokens: &[&str]) -> f32 {
    if q_lower.is_empty() {
        return 0.0;
    }
    let name_l = sym.name.to_ascii_lowercase();
    let fqn_l = sym.fqn.to_ascii_lowercase();
    let path_l = rel_path.to_ascii_lowercase();
    if name_l == q_lower || fqn_l == q_lower {
        return 100.0;
    }
    let mut score = 0.0f32;
    if name_l.contains(q_lower) {
        score += 40.0;
    } else if fqn_l.contains(q_lower) {
        score += 25.0;
    }
    if !tokens.is_empty() {
        let mut matched = 0usize;
        for tok in tokens {
            if name_l.contains(tok) || fqn_l.contains(tok) || path_l.contains(tok) {
                matched += 1;
            }
        }
        if matched == tokens.len() {
            score += 15.0 + matched as f32 * 2.0;
        } else if matched > 0 {
            score += matched as f32 * 2.0;
        }
    }
    score
}

fn reconcile_slot_overlay(slot_root: &Path, entry: &PoolEntry) -> HashMap<String, SlotFileOverlay> {
    let current_seq = workspace_cache::global()
        .watcher_epoch_for(slot_root)
        .map(|(_, _, seq)| seq)
        .unwrap_or(0);

    let cached_dirty = {
        let overlays = entry.overlays.lock();
        overlays.get(slot_root).and_then(|ov| {
            let (seq, ts, ref files) = ov.dirty_git_files.as_ref()?;
            if *seq == current_seq && ts.elapsed() < GIT_STATUS_CACHE_TTL {
                Some(files.clone())
            } else {
                None
            }
        })
    };

    let git_dirty = cached_dirty.or_else(|| read_git_dirty_files(slot_root));
    let mut overlays = entry.overlays.lock();
    let ov = overlays.entry(slot_root.to_path_buf()).or_default();

    if let Some(dirty_set) = git_dirty {
        ov.dirty_git_files = Some((current_seq, Instant::now(), dirty_set.clone()));
        ov.dirty_files.retain(|rel, _| dirty_set.contains(rel));
        for rel in &dirty_set {
            let needs_refresh = match ov.dirty_files.get(rel) {
                None => true,
                Some(existing) => match std::fs::metadata(slot_root.join(rel)) {
                    Ok(meta) => {
                        existing.deleted || file_mtime_size(&meta) != (existing.mtime_ns, existing.size_bytes)
                    }
                    Err(_) => !existing.deleted,
                },
            };
            if needs_refresh {
                ov.dirty_files
                    .insert(rel.clone(), build_file_overlay(slot_root, rel));
            }
        }
    }
    ov.last_mutation_seq = current_seq;
    ov.dirty_files.clone()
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
        assert_eq!(pool.eviction_count(), 1);

        match old_env {
            Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
            None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
        }
    }
}
