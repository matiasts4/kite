//! Core `CodeGraph` builder, incremental updater, and query engine.

use crate::csr::{CsrGraph, EdgeKind};
use crate::index::InvertedIndex;
use crate::intern::{FileId, StrId, StringInterner, SymId};
use crate::parser::{parse_source, LanguageKind, ParsedFile, SymKind};
use crate::persist::{read_snapshot, write_snapshot, SnapshotView};
use crate::resolver::{
    hex_full, is_binary_bytes, max_file_bytes, meta_mtime_size, path_stem, test_stem_candidates,
    walk_dir,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

/// Workspace file manifest metadata persisted in `.kgraph`.
#[derive(Clone, Debug)]
pub struct FileManifestEntry {
    pub file_id: FileId,
    pub rel_path_id: StrId,
    pub mtime_ns: u64,
    pub size_bytes: u64,
    pub content_blake3: [u8; 32],
    pub language: LanguageKind,
    pub is_test_file: bool,
}

/// Compact symbol record stored in dense `Vec<SymbolRecord>`.
#[derive(Clone, Debug)]
pub struct SymbolRecord {
    pub sym_id: SymId,
    pub file_id: FileId,
    pub name_id: StrId,
    pub fqn_id: StrId,
    pub kind: SymKind,
    pub start_line: u32,
    pub end_line: u32,
    pub sig_end_line: u32,
    pub body_blake3: [u8; 32],
    pub sig_blake3: [u8; 32],
    pub is_exported: bool,
    pub is_test: bool,
}

/// Materialized symbol result returned by graph queries.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SymbolHit {
    pub sym_id: u32,
    pub rel_path: String,
    pub name: String,
    pub fqn: String,
    pub kind: String,
    pub start_line: u32,
    pub end_line: u32,
    pub sig_end_line: u32,
    pub body_blake3: String,
    pub sig_blake3: String,
    pub is_exported: bool,
    pub is_test: bool,
    pub score: f32,
}

/// 1-hop typed neighbor reference.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct NeighborRef {
    pub sym_id: u32,
    pub rel_path: String,
    pub name: String,
    pub fqn: String,
    pub kind: String,
    pub edge_kind: String,
    pub direction: String,
    pub start_line: u32,
    pub sig_end_line: u32,
}

/// Blast-radius node returned by `impact`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ImpactNode {
    pub sym_id: u32,
    pub rel_path: String,
    pub fqn: String,
    pub kind: String,
    pub depth: usize,
    pub via_edge: String,
    pub is_test: bool,
}

/// Impacted test reference returned by `affected_tests`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AffectedTest {
    pub rel_path: String,
    pub symbol_fqn: Option<String>,
    pub reason: String,
    pub depth: usize,
}

/// Call/dependency path snippet for `explore`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CallPath {
    pub from_fqn: String,
    pub to_fqn: String,
    pub edge_kind: String,
}

/// Aggregated result from `explore`.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct ExploreResult {
    pub query: String,
    pub symbols: Vec<SymbolHit>,
    pub neighbors: Vec<NeighborRef>,
    pub paths: Vec<CallPath>,
}

/// Telemetry from `open_or_build`.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct RehydrateStats {
    pub loaded_from_snapshot: bool,
    pub snapshot_rebuilt: bool,
    pub reparsed_files: usize,
    pub added_files: usize,
    pub removed_files: usize,
    pub elapsed_ms: f64,
}

/// Graph footprint and runtime counters.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct GraphStats {
    pub files: usize,
    pub symbols: usize,
    pub edges: usize,
    pub approx_ram_bytes: usize,
    pub last_disk_bytes: u64,
    pub incremental_updates: u64,
}

/// Pure-Rust semantic code graph backed by `u32` interning, CSR slices, and an inverted index.
pub struct CodeGraph {
    root: PathBuf,
    pub(crate) interner: StringInterner,
    pub(crate) files: Vec<FileManifestEntry>,
    pub(crate) symbols: Vec<SymbolRecord>,
    csr: CsrGraph,
    index: InvertedIndex,
    path_to_file: HashMap<String, u32>,
    pub(crate) file_to_syms: HashMap<u32, Vec<u32>>,
    pub(crate) name_to_syms: HashMap<String, Vec<u32>>,
    pub(crate) stem_to_files: HashMap<String, Vec<u32>>,
    pub(crate) dead_files: HashSet<u32>,
    pub(crate) dead_syms: HashSet<u32>,
    extra_out: HashMap<u32, Vec<(u32, EdgeKind)>>,
    extra_in: HashMap<u32, Vec<(u32, EdgeKind)>>,
    last_disk_bytes: u64,
    incremental_updates: u64,
}

impl CodeGraph {
    /// Walk `root` and build a fresh semantic graph from scratch (parallel parse across CPU cores).
    pub fn build_workspace(root: &Path) -> Result<Self, String> {
        let canonical = root
            .canonicalize()
            .map_err(|e| format!("failed to canonicalize {}: {e}", root.display()))?;
        let mut discovered = Vec::new();
        walk_dir(&canonical, &canonical, &mut discovered);
        discovered.sort_unstable_by(|a, b| a.0.cmp(&b.0));

        // Parallelize file I/O + blake3 + Tree-Sitter parsing across bounded worker threads,
        // preserving exact deterministic sorted file order when ingesting into `CodeGraph`.
        let workers = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4)
            .clamp(1, 8)
            .min(discovered.len().max(1));
        let chunk_size = discovered.len().div_ceil(workers).max(1);
        let parsed_ordered: Vec<(String, u64, u64, [u8; 32], ParsedFile)> = if workers <= 1 || discovered.len() < 32 {
            discovered
                .into_iter()
                .filter_map(|(rel_path, abs_path, mtime_ns, size_bytes)| {
                    let bytes = std::fs::read(&abs_path).ok()?;
                    if is_binary_bytes(&bytes) { return None; }
                    let content_blake3 = *blake3::hash(&bytes).as_bytes();
                    let parsed = parse_source(&rel_path, &bytes);
                    Some((rel_path, mtime_ns, size_bytes, content_blake3, parsed))
                })
                .collect()
        } else {
            let mut results: Vec<Vec<(String, u64, u64, [u8; 32], ParsedFile)>> = Vec::with_capacity(workers);
            std::thread::scope(|scope| {
                let mut handles = Vec::with_capacity(workers);
                for chunk in discovered.chunks(chunk_size) {
                    handles.push(scope.spawn(move || {
                        let mut local = Vec::with_capacity(chunk.len());
                        for (rel_path, abs_path, mtime_ns, size_bytes) in chunk {
                            let Ok(bytes) = std::fs::read(abs_path) else { continue };
                            if is_binary_bytes(&bytes) { continue; }
                            let content_blake3 = *blake3::hash(&bytes).as_bytes();
                            let parsed = parse_source(rel_path, &bytes);
                            local.push((rel_path.clone(), *mtime_ns, *size_bytes, content_blake3, parsed));
                        }
                        local
                    }));
                }
                for h in handles {
                    if let Ok(part) = h.join() { results.push(part); }
                }
            });
            results.into_iter().flatten().collect()
        };

        let mut g = Self::empty(canonical);
        let mut parsed_files: Vec<(u32, ParsedFile)> = Vec::with_capacity(parsed_ordered.len());
        for (rel_path, mtime_ns, size_bytes, content_blake3, parsed) in parsed_ordered {
            let file_id = g.ingest_parsed_file(&rel_path, mtime_ns, size_bytes, content_blake3, &parsed);
            parsed_files.push((file_id, parsed));
        }

        let mut edges = Vec::new();
        for (file_id, parsed) in &parsed_files {
            g.resolve_edges_for_file(*file_id, parsed, &mut edges);
        }
        g.add_convention_test_edges(&mut edges);
        g.csr = CsrGraph::build(g.symbols.len(), &edges);
        Ok(g)
    }

    /// Load a `.kgraph` snapshot if valid and reconcile changed files, or build fresh.
    pub fn open_or_build(
        root: &Path,
        snapshot_path: &Path,
    ) -> Result<(Self, RehydrateStats), String> {
        let start = std::time::Instant::now();
        let canonical = root
            .canonicalize()
            .map_err(|e| format!("failed to canonicalize {}: {e}", root.display()))?;
        let mut stats = RehydrateStats::default();

        if snapshot_path.exists() {
            if let Ok(snap) = read_snapshot(snapshot_path) {
                let disk_bytes = std::fs::metadata(snapshot_path).map(|m| m.len()).unwrap_or(0);
                let mut g = Self::from_snapshot(canonical.clone(), snap, disk_bytes);
                stats.loaded_from_snapshot = true;

                let mut discovered = Vec::new();
                walk_dir(&canonical, &canonical, &mut discovered);
                let mut disk_map: HashMap<String, (u64, u64)> =
                    HashMap::with_capacity(discovered.len());
                for (rel, _abs, mtime_ns, size_bytes) in discovered {
                    disk_map.insert(rel, (mtime_ns, size_bytes));
                }

                let existing_paths: Vec<String> = g.path_to_file.keys().cloned().collect();
                for rel in existing_paths {
                    match disk_map.remove(&rel) {
                        None => {
                            if g.remove_file(&rel) {
                                stats.removed_files += 1;
                            }
                        }
                        Some((mtime_ns, size_bytes)) => {
                            let fid = g.path_to_file[&rel];
                            let entry = &g.files[fid as usize];
                            if entry.mtime_ns != mtime_ns || entry.size_bytes != size_bytes {
                                if g.update_file(&canonical, &rel).unwrap_or(false) {
                                    stats.reparsed_files += 1;
                                }
                            }
                        }
                    }
                }
                for rel in disk_map.into_keys() {
                    if g.update_file(&canonical, &rel).unwrap_or(false) {
                        stats.added_files += 1;
                    }
                }

                if stats.reparsed_files + stats.added_files + stats.removed_files > 0 {
                    let _ = g.save_snapshot(snapshot_path);
                }
                stats.elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
                return Ok((g, stats));
            }
        }

        let mut g = Self::build_workspace(&canonical)?;
        stats.snapshot_rebuilt = true;
        stats.added_files = g.files.len();
        let _ = g.save_snapshot(snapshot_path);
        stats.elapsed_ms = start.elapsed().as_secs_f64() * 1000.0;
        Ok((g, stats))
    }

    /// Persist the graph atomically to `snapshot_path`, returning bytes written.
    pub fn save_snapshot(&mut self, snapshot_path: &Path) -> Result<u64, String> {
        let bytes = write_snapshot(
            snapshot_path,
            SnapshotView {
                interner: &self.interner,
                files: &self.files,
                symbols: &self.symbols,
                csr: &self.csr,
                index: &self.index,
            },
        )?;
        self.last_disk_bytes = bytes;
        Ok(bytes)
    }

    /// Incrementally re-parse and patch a single workspace-relative file from disk.
    pub fn update_file(&mut self, root: &Path, rel_path: &str) -> Result<bool, String> {
        let norm_rel = rel_path.replace('\\', "/");
        if LanguageKind::from_path(&norm_rel).is_none() {
            return Ok(false);
        }
        let abs = root.join(&norm_rel);
        if !abs.exists() {
            return Ok(self.remove_file(&norm_rel));
        }
        let meta = std::fs::metadata(&abs)
            .map_err(|e| format!("failed to stat {}: {e}", abs.display()))?;
        if meta.len() > max_file_bytes() {
            return Ok(false);
        }
        let (mtime_ns, _size_bytes) = meta_mtime_size(&meta);
        let bytes = std::fs::read(&abs)
            .map_err(|e| format!("failed to read {}: {e}", abs.display()))?;
        self.update_file_bytes(&norm_rel, &bytes, mtime_ns)
    }

    /// Incrementally re-parse and patch a single workspace-relative file from in-memory bytes.
    pub fn update_file_bytes(
        &mut self,
        rel_path: &str,
        bytes: &[u8],
        mtime_ns: u64,
    ) -> Result<bool, String> {
        let norm_rel = rel_path.replace('\\', "/");
        if LanguageKind::from_path(&norm_rel).is_none() {
            return Ok(false);
        }
        let size_bytes = bytes.len() as u64;
        if size_bytes > max_file_bytes() || is_binary_bytes(bytes) {
            return Ok(false);
        }
        let new_hash = *blake3::hash(bytes).as_bytes();

        // Preserve live incoming caller edges keyed by symbol FQN so incremental updates
        // of dependency modules never break `impact()`, `affected_tests()`, or `hermetic_v2`.
        let mut preserved_in: HashMap<StrId, Vec<(u32, EdgeKind)>> = HashMap::new();
        if let Some(&old_fid) = self.path_to_file.get(&norm_rel) {
            let old = &self.files[old_fid as usize];
            if !self.dead_files.contains(&old_fid) && old.content_blake3 == new_hash {
                self.files[old_fid as usize].mtime_ns = mtime_ns;
                self.files[old_fid as usize].size_bytes = size_bytes;
                return Ok(false);
            }
            if let Some(old_syms) = self.file_to_syms.get(&old_fid).cloned() {
                for old_sid in old_syms {
                    if self.dead_syms.contains(&old_sid) {
                        continue;
                    }
                    let fqn_id = self.symbols[old_sid as usize].fqn_id;
                    let incoming: Vec<(u32, EdgeKind)> = self
                        .iter_in_edges(old_sid)
                        .filter(|(src, _)| !self.dead_syms.contains(src))
                        .collect();
                    if !incoming.is_empty() {
                        preserved_in.entry(fqn_id).or_default().extend(incoming);
                    }
                }
            }
            self.tombstone_file(old_fid);
        }

        let parsed = parse_source(&norm_rel, bytes);
        let file_id = self.ingest_parsed_file(&norm_rel, mtime_ns, size_bytes, new_hash, &parsed);
        let mut new_edges = Vec::new();
        self.resolve_edges_for_file(file_id, &parsed, &mut new_edges);
        for e in new_edges {
            self.extra_out.entry(e.src).or_default().push((e.dst, e.kind));
            self.extra_in.entry(e.dst).or_default().push((e.src, e.kind));
        }
        if !preserved_in.is_empty() {
            if let Some(new_syms) = self.file_to_syms.get(&file_id).cloned() {
                for new_sid in new_syms {
                    let fqn_id = self.symbols[new_sid as usize].fqn_id;
                    if let Some(callers) = preserved_in.remove(&fqn_id) {
                        for (src, kind) in callers {
                            if !self.dead_syms.contains(&src) && src != new_sid {
                                self.extra_out.entry(src).or_default().push((new_sid, kind));
                                self.extra_in.entry(new_sid).or_default().push((src, kind));
                            }
                        }
                    }
                }
            }
        }
        self.incremental_updates += 1;
        Ok(true)
    }

    /// Tombstone all symbols belonging to `rel_path`.
    pub fn remove_file(&mut self, rel_path: &str) -> bool {
        let norm_rel = rel_path.replace('\\', "/");
        let Some(fid) = self.path_to_file.remove(&norm_rel) else {
            return false;
        };
        self.tombstone_file(fid);
        self.incremental_updates += 1;
        true
    }

    /// Ranked symbol search using the camelCase/snake_case inverted index.
    pub fn search_symbols(&self, query: &str, limit: usize) -> Vec<SymbolHit> {
        self.index
            .search(query, &self.interner, &self.symbols, &self.files, &self.dead_syms, limit)
            .into_iter()
            .filter_map(|(sid, score)| self.materialize_hit(sid, score))
            .collect()
    }

    /// Return all live symbols declared in `rel_path`.
    pub fn file_symbols(&self, rel_path: &str) -> Vec<SymbolHit> {
        let norm = rel_path.replace('\\', "/");
        let Some(&fid) = self.path_to_file.get(&norm) else {
            return Vec::new();
        };
        if self.dead_files.contains(&fid) {
            return Vec::new();
        }
        self.file_to_syms
            .get(&fid)
            .into_iter()
            .flatten()
            .copied()
            .filter(|sid| !self.dead_syms.contains(sid))
            .filter_map(|sid| self.materialize_hit(sid, 1.0))
            .collect()
    }

    /// Return direct 1-hop outgoing and incoming neighbors for `sym_id`.
    pub fn neighbors_1hop(&self, sym_id: u32, limit: usize) -> Vec<NeighborRef> {
        let mut out = Vec::new();
        let mut seen = HashSet::new();
        for (dst, kind) in self.iter_out_edges(sym_id) {
            if out.len() >= limit {
                break;
            }
            if !self.dead_syms.contains(&dst) && seen.insert((dst, kind, "out")) {
                if let Some(nr) = self.materialize_neighbor(dst, kind, "out") {
                    out.push(nr);
                }
            }
        }
        for (src, kind) in self.iter_in_edges(sym_id) {
            if out.len() >= limit {
                break;
            }
            if !self.dead_syms.contains(&src) && seen.insert((src, kind, "in")) {
                if let Some(nr) = self.materialize_neighbor(src, kind, "in") {
                    out.push(nr);
                }
            }
        }
        out
    }

    /// Reverse-dependency blast radius BFS from a symbol name, FQN, or relative path.
    pub fn impact(&self, target: &str, max_depth: usize, limit: usize) -> Vec<ImpactNode> {
        let seeds = self.resolve_seed_syms(target);
        if seeds.is_empty() || limit == 0 {
            return Vec::new();
        }
        let mut visited: HashSet<u32> = seeds.iter().copied().collect();
        let mut queue: VecDeque<(u32, usize)> = seeds.into_iter().map(|s| (s, 0)).collect();
        let mut results = Vec::new();

        while let Some((node, depth)) = queue.pop_front() {
            if depth >= max_depth || results.len() >= limit {
                continue;
            }
            for (src, kind) in self.iter_in_edges(node) {
                if self.dead_syms.contains(&src) || !visited.insert(src) {
                    continue;
                }
                if let Some(sym) = self.symbols.get(src as usize) {
                    results.push(ImpactNode {
                        sym_id: src,
                        rel_path: self.file_rel_path(sym.file_id).to_string(),
                        fqn: self.interner.get(sym.fqn_id).to_string(),
                        kind: sym.kind.as_str().to_string(),
                        depth: depth + 1,
                        via_edge: kind.as_str().to_string(),
                        is_test: sym.is_test,
                    });
                    if results.len() >= limit {
                        break;
                    }
                    queue.push_back((src, depth + 1));
                }
            }
            for (dst, kind) in self.iter_out_edges(node) {
                if kind != EdgeKind::Tests || self.dead_syms.contains(&dst) || !visited.insert(dst) {
                    continue;
                }
                if let Some(sym) = self.symbols.get(dst as usize) {
                    results.push(ImpactNode {
                        sym_id: dst,
                        rel_path: self.file_rel_path(sym.file_id).to_string(),
                        fqn: self.interner.get(sym.fqn_id).to_string(),
                        kind: sym.kind.as_str().to_string(),
                        depth: depth + 1,
                        via_edge: kind.as_str().to_string(),
                        is_test: true,
                    });
                    if results.len() >= limit {
                        break;
                    }
                }
            }
        }
        results
    }

    /// Transitively resolve test files/symbols impacted by changed workspace-relative paths.
    pub fn affected_tests(&self, changed_rel_paths: &[String], limit: usize) -> Vec<AffectedTest> {
        let mut results = Vec::new();
        let mut seen_files = HashSet::new();
        let mut visited_syms = HashSet::new();
        let mut queue = VecDeque::new();

        for raw_path in changed_rel_paths {
            let norm = raw_path.replace('\\', "/");
            if let Some(&fid) = self.path_to_file.get(&norm) {
                if let Some(f) = self.files.get(fid as usize) {
                    if f.is_test_file && seen_files.insert(norm.clone()) {
                        results.push(AffectedTest {
                            rel_path: norm.clone(),
                            symbol_fqn: None,
                            reason: "changed_test_file".to_string(),
                            depth: 0,
                        });
                    }
                }
                if let Some(syms) = self.file_to_syms.get(&fid) {
                    for &sid in syms {
                        if !self.dead_syms.contains(&sid) && visited_syms.insert(sid) {
                            queue.push_back((sid, 0usize));
                        }
                    }
                }
            }
            for candidate in test_stem_candidates(&path_stem(&norm)) {
                if let Some(fids) = self.stem_to_files.get(&candidate) {
                    for &cfid in fids {
                        if !self.dead_files.contains(&cfid) {
                            let cpath = self.interner.get(self.files[cfid as usize].rel_path_id).to_string();
                            if seen_files.insert(cpath.clone()) && results.len() < limit {
                                results.push(AffectedTest {
                                    rel_path: cpath,
                                    symbol_fqn: None,
                                    reason: "naming_convention".to_string(),
                                    depth: 1,
                                });
                            }
                        }
                    }
                }
            }
        }

        while let Some((sid, depth)) = queue.pop_front() {
            if depth >= 4 || results.len() >= limit {
                continue;
            }
            for (dst, kind) in self.iter_out_edges(sid) {
                if kind == EdgeKind::Tests && !self.dead_syms.contains(&dst) {
                    if let Some(sym) = self.symbols.get(dst as usize) {
                        let rpath = self.file_rel_path(sym.file_id).to_string();
                        if seen_files.insert(rpath.clone()) {
                            results.push(AffectedTest {
                                rel_path: rpath,
                                symbol_fqn: Some(self.interner.get(sym.fqn_id).to_string()),
                                reason: "tests_edge".to_string(),
                                depth: depth + 1,
                            });
                        }
                    }
                }
            }
            for (src, kind) in self.iter_in_edges(sid) {
                if self.dead_syms.contains(&src) || !visited_syms.insert(src) {
                    continue;
                }
                if let Some(sym) = self.symbols.get(src as usize) {
                    let f = &self.files[sym.file_id.0 as usize];
                    if sym.is_test || f.is_test_file {
                        let rpath = self.interner.get(f.rel_path_id).to_string();
                        if seen_files.insert(rpath.clone()) {
                            results.push(AffectedTest {
                                rel_path: rpath,
                                symbol_fqn: Some(self.interner.get(sym.fqn_id).to_string()),
                                reason: format!("reverse_{}", kind.as_str()),
                                depth: depth + 1,
                            });
                        }
                    } else {
                        queue.push_back((src, depth + 1));
                    }
                }
            }
        }
        results.truncate(limit);
        results
    }

    /// Explore top ranked symbols along with 1-hop neighbors and connecting edges.
    pub fn explore(&self, query: &str, limit: usize) -> ExploreResult {
        let symbols = self.search_symbols(query, limit);
        let mut neighbors = Vec::new();
        let mut paths = Vec::new();
        let mut seen_n = HashSet::new();
        for hit in &symbols {
            for n in self.neighbors_1hop(hit.sym_id, 6) {
                let (from_fqn, to_fqn) = if n.direction == "out" {
                    (hit.fqn.clone(), n.fqn.clone())
                } else {
                    (n.fqn.clone(), hit.fqn.clone())
                };
                if paths.len() < limit * 4 {
                    paths.push(CallPath {
                        from_fqn,
                        to_fqn,
                        edge_kind: n.edge_kind.clone(),
                    });
                }
                if seen_n.insert(n.sym_id) && neighbors.len() < limit * 3 {
                    neighbors.push(n);
                }
            }
        }
        ExploreResult {
            query: query.to_string(),
            symbols,
            neighbors,
            paths,
        }
    }

    /// Graph footprint and runtime telemetry.
    pub fn stats(&self) -> GraphStats {
        let extra_edges: usize = self.extra_out.values().map(Vec::len).sum();
        let approx_ram_bytes = self.interner.approx_bytes()
            + self.files.capacity() * std::mem::size_of::<FileManifestEntry>()
            + self.symbols.capacity() * std::mem::size_of::<SymbolRecord>()
            + self.csr.approx_bytes()
            + self.index.approx_bytes();
        GraphStats {
            files: self.files.len().saturating_sub(self.dead_files.len()),
            symbols: self.symbols.len().saturating_sub(self.dead_syms.len()),
            edges: self.csr.edge_count() + extra_edges,
            approx_ram_bytes,
            last_disk_bytes: self.last_disk_bytes,
            incremental_updates: self.incremental_updates,
        }
    }

    /// Workspace root path.
    pub fn root(&self) -> &Path {
        &self.root
    }

    /// Returns the indexed `blake3` content digest of `rel_path`, if present and live.
    pub fn file_content_blake3(&self, rel_path: &str) -> Option<[u8; 32]> {
        let norm = rel_path.replace('\\', "/");
        let &fid = self.path_to_file.get(&norm)?;
        if self.dead_files.contains(&fid) {
            return None;
        }
        self.files.get(fid as usize).map(|f| f.content_blake3)
    }

    /// Export live `(rel_path -> (mtime_ns, size_bytes))` manifest without re-walking disk.
    pub fn manifest_mtime_sizes(&self) -> HashMap<String, (u64, u64)> {
        let mut out = HashMap::with_capacity(self.files.len());
        for f in &self.files {
            if !self.dead_files.contains(&f.file_id.0) {
                out.insert(
                    self.interner.get(f.rel_path_id).to_string(),
                    (f.mtime_ns, f.size_bytes),
                );
            }
        }
        out
    }

    /// Read a line slice from a live workspace file (1-based inclusive).
    pub fn read_file_lines(&self, rel_path: &str, start_line: u32, end_line: u32) -> Option<String> {
        let content = std::fs::read_to_string(self.root.join(rel_path)).ok()?;
        let lines: Vec<&str> = content.lines().collect();
        let s = start_line.saturating_sub(1) as usize;
        let e = (end_line as usize).min(lines.len());
        if s >= e {
            return Some(String::new());
        }
        Some(lines[s..e].join("\n"))
    }

    fn empty(root: PathBuf) -> Self {
        Self {
            root,
            interner: StringInterner::new(),
            files: Vec::new(),
            symbols: Vec::new(),
            csr: CsrGraph::empty(0),
            index: InvertedIndex::new(),
            path_to_file: HashMap::new(),
            file_to_syms: HashMap::new(),
            name_to_syms: HashMap::new(),
            stem_to_files: HashMap::new(),
            dead_files: HashSet::new(),
            dead_syms: HashSet::new(),
            extra_out: HashMap::new(),
            extra_in: HashMap::new(),
            last_disk_bytes: 0,
            incremental_updates: 0,
        }
    }

    fn from_snapshot(root: PathBuf, snap: crate::persist::DecodedSnapshot, disk_bytes: u64) -> Self {
        let mut path_to_file = HashMap::with_capacity(snap.files.len());
        let mut stem_to_files: HashMap<String, Vec<u32>> = HashMap::with_capacity(snap.files.len());
        for f in &snap.files {
            let rel = snap.interner.get(f.rel_path_id).to_string();
            stem_to_files.entry(path_stem(&rel)).or_default().push(f.file_id.0);
            path_to_file.insert(rel, f.file_id.0);
        }
        let mut file_to_syms: HashMap<u32, Vec<u32>> = HashMap::with_capacity(snap.files.len());
        let mut name_to_syms: HashMap<String, Vec<u32>> = HashMap::with_capacity(snap.symbols.len());
        for s in &snap.symbols {
            file_to_syms.entry(s.file_id.0).or_default().push(s.sym_id.0);
            name_to_syms
                .entry(snap.interner.get(s.name_id).to_string())
                .or_default()
                .push(s.sym_id.0);
        }
        Self {
            root,
            interner: snap.interner,
            files: snap.files,
            symbols: snap.symbols,
            csr: snap.csr,
            index: snap.index,
            path_to_file,
            file_to_syms,
            name_to_syms,
            stem_to_files,
            dead_files: HashSet::new(),
            dead_syms: HashSet::new(),
            extra_out: HashMap::new(),
            extra_in: HashMap::new(),
            last_disk_bytes: disk_bytes,
            incremental_updates: 0,
        }
    }

    fn ingest_parsed_file(
        &mut self,
        rel_path: &str,
        mtime_ns: u64,
        size_bytes: u64,
        content_blake3: [u8; 32],
        parsed: &ParsedFile,
    ) -> u32 {
        let file_id = self.files.len() as u32;
        let rel_path_id = self.interner.intern(rel_path);
        self.files.push(FileManifestEntry {
            file_id: FileId(file_id),
            rel_path_id,
            mtime_ns,
            size_bytes,
            content_blake3,
            language: parsed.language,
            is_test_file: parsed.is_test_file,
        });
        self.path_to_file.insert(rel_path.to_string(), file_id);
        self.stem_to_files
            .entry(path_stem(rel_path))
            .or_default()
            .push(file_id);

        let mut fsyms = Vec::with_capacity(parsed.symbols.len());
        for ps in &parsed.symbols {
            let sym_id = self.symbols.len() as u32;
            let name_id = self.interner.intern(&ps.name);
            let fqn_id = self.interner.intern(&ps.fqn);
            self.symbols.push(SymbolRecord {
                sym_id: SymId(sym_id),
                file_id: FileId(file_id),
                name_id,
                fqn_id,
                kind: ps.kind,
                start_line: ps.start_line,
                end_line: ps.end_line,
                sig_end_line: ps.sig_end_line,
                body_blake3: ps.body_blake3,
                sig_blake3: ps.sig_blake3,
                is_exported: ps.is_exported,
                is_test: ps.is_test,
            });
            self.index
                .insert_symbol(sym_id, &mut self.interner, &ps.name, &ps.fqn, rel_path);
            self.name_to_syms.entry(ps.name.clone()).or_default().push(sym_id);
            fsyms.push(sym_id);
        }
        self.file_to_syms.insert(file_id, fsyms);
        file_id
    }

    fn tombstone_file(&mut self, fid: u32) {
        self.dead_files.insert(fid);
        if let Some(syms) = self.file_to_syms.remove(&fid) {
            // O(1) logical tombstoning: `InvertedIndex::search` and all graph traversals
            // filter `self.dead_syms`, avoiding O(posting_len) Vec shifts on hot single-file edits.
            for sid in syms {
                self.dead_syms.insert(sid);
            }
        }
    }

    fn iter_out_edges(&self, node: u32) -> impl Iterator<Item = (u32, EdgeKind)> + '_ {
        self.csr
            .out_edges(node)
            .chain(self.extra_out.get(&node).into_iter().flatten().copied())
    }

    fn iter_in_edges(&self, node: u32) -> impl Iterator<Item = (u32, EdgeKind)> + '_ {
        self.csr
            .in_edges(node)
            .chain(self.extra_in.get(&node).into_iter().flatten().copied())
    }

    fn resolve_seed_syms(&self, target: &str) -> Vec<u32> {
        let norm = target.replace('\\', "/");
        if let Some(&fid) = self.path_to_file.get(&norm) {
            return self
                .file_to_syms
                .get(&fid)
                .into_iter()
                .flatten()
                .copied()
                .filter(|sid| !self.dead_syms.contains(sid))
                .collect();
        }
        if let Some(syms) = self.name_to_syms.get(target) {
            let live: Vec<u32> = syms
                .iter()
                .copied()
                .filter(|sid| !self.dead_syms.contains(sid))
                .collect();
            if !live.is_empty() {
                return live;
            }
        }
        self.search_symbols(target, 5).into_iter().map(|h| h.sym_id).collect()
    }

    fn file_rel_path(&self, fid: FileId) -> &str {
        self.files
            .get(fid.0 as usize)
            .map(|f| self.interner.get(f.rel_path_id))
            .unwrap_or("")
    }

    fn materialize_hit(&self, sym_id: u32, score: f32) -> Option<SymbolHit> {
        let s = self.symbols.get(sym_id as usize)?;
        Some(SymbolHit {
            sym_id,
            rel_path: self.file_rel_path(s.file_id).to_string(),
            name: self.interner.get(s.name_id).to_string(),
            fqn: self.interner.get(s.fqn_id).to_string(),
            kind: s.kind.as_str().to_string(),
            start_line: s.start_line,
            end_line: s.end_line,
            sig_end_line: s.sig_end_line,
            body_blake3: hex_full(&s.body_blake3),
            sig_blake3: hex_full(&s.sig_blake3),
            is_exported: s.is_exported,
            is_test: s.is_test,
            score,
        })
    }

    fn materialize_neighbor(&self, sym_id: u32, edge_kind: EdgeKind, dir: &str) -> Option<NeighborRef> {
        let s = self.symbols.get(sym_id as usize)?;
        Some(NeighborRef {
            sym_id,
            rel_path: self.file_rel_path(s.file_id).to_string(),
            name: self.interner.get(s.name_id).to_string(),
            fqn: self.interner.get(s.fqn_id).to_string(),
            kind: s.kind.as_str().to_string(),
            edge_kind: edge_kind.as_str().to_string(),
            direction: dir.to_string(),
            start_line: s.start_line,
            sig_end_line: s.sig_end_line,
        })
    }
}
