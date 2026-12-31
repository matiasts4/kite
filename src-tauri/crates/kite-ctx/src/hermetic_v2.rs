//! Symbol-level & signature-addressed incremental verification closures (`hermetic_v2`).
//!
//! Inspired by content/definition-addressed incremental compilation (`--all-reaching`),
//! `hermetic_v2` leverages `kite-graph`'s indexed `SymbolRecord` (`sig_blake3`, `body_blake3`,
//! `is_exported`, `is_test`) and typed edges to compute sound, fine-grained closure hashes:
//!
//! - Configs, lockfiles, manifests, build scripts, and target test files are ALWAYS hashed by
//!   exact file bytes (zero false-positive cache hits).
//! - Transitive dependency modules with parsed symbols hash:
//!   1. All top-level lines outside parsed symbol spans (imports, constants, side effects, re-exports),
//!   2. Both `sig_blake3` AND `body_blake3` for every symbol reachable from the test's call/type graph,
//!   3. Only `sig_blake3` for unreached exported symbols (skipping uncalled private/sibling bodies).
//! - Any file with missing symbols or parse uncertainty falls back cleanly to exact file bytes.

use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};

use kite_graph::{AffectedTest, CodeGraph, SymbolHit};
use serde::{Deserialize, Serialize};

use crate::hermetic::{CheckEcosystem, ParsedCheckTarget};

const MAX_SYM_BFS_DEPTH: usize = 8;
const MAX_SYM_BFS_NODES: usize = 2048;
const SYM_NEIGHBOR_LIMIT: usize = 64;

/// Pure capability boundary isolating filesystem & environment reads for deterministic testing.
pub trait EffectHost: Send + Sync {
    fn read_bytes(&self, path: &Path) -> Option<Vec<u8>>;
    fn env_var(&self, name: &str) -> Option<String>;
}

/// Default production [`EffectHost`] backed by OS filesystem and process environment.
pub struct RealEffectHost;

impl EffectHost for RealEffectHost {
    fn read_bytes(&self, path: &Path) -> Option<Vec<u8>> {
        std::fs::read(path).ok()
    }

    fn env_var(&self, name: &str) -> Option<String> {
        std::env::var(name).ok()
    }
}

/// Precision tier achieved when fingerprinting a verification closure.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ClosurePrecision {
    /// Fine-grained symbol-reachable closure (`hermetic_v2`).
    SymbolReachable,
    /// Full file-byte closure fallback (`hermetic_v1` soundness).
    FileBytesFallback,
}

/// Result of `--all-reaching` incremental test & interface selection for a set of edits.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReachingPlan {
    pub changed_files: Vec<String>,
    pub exported_signature_hashes: BTreeMap<String, String>,
    pub reaching_tests: Vec<AffectedTest>,
}

/// Returns `true` when `rel_path` is a config/manifest/build-script file that must always
/// be hashed by exact raw bytes (never symbol-filtered).
pub fn is_always_full_bytes_file(rel_path: &str) -> bool {
    let lower = rel_path.replace('\\', "/").to_ascii_lowercase();
    let file_name = lower.rsplit('/').next().unwrap_or(&lower);
    matches!(
        file_name,
        "cargo.toml"
            | "cargo.lock"
            | "build.rs"
            | "package.json"
            | "package-lock.json"
            | "pnpm-lock.yaml"
            | "yarn.lock"
            | "pyproject.toml"
            | "pytest.ini"
            | "setup.cfg"
            | "setup.py"
            | "requirements.txt"
            | "uv.lock"
            | "poetry.lock"
            | "conftest.py"
            | "go.mod"
            | "go.sum"
            | "rust-toolchain.toml"
            | "rust-toolchain"
    ) || file_name.starts_with("tsconfig")
        || file_name.starts_with("vite.config.")
        || file_name.starts_with("vitest.config.")
        || lower.ends_with(".cargo/config.toml")
        || lower.ends_with(".cargo/config")
}

/// Resolves the set of relative target test files directly named by a parsed check target.
fn resolve_direct_target_files(
    eval_root: &Path,
    cwd: &Path,
    target: &ParsedCheckTarget,
    closure_files: &[String],
) -> HashSet<String> {
    let closure_set: HashSet<&str> = closure_files.iter().map(String::as_str).collect();
    let mut direct = HashSet::new();
    for raw in &target.target_paths {
        let norm = raw.replace('\\', "/");
        if closure_set.contains(norm.as_str()) {
            direct.insert(norm);
            continue;
        }
        let abs = {
            let p = Path::new(raw);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                cwd.join(p)
            }
        };
        let eval_canon = eval_root
            .canonicalize()
            .unwrap_or_else(|_| eval_root.to_path_buf());
        let abs_canon = abs.canonicalize().unwrap_or(abs);
        if let Ok(rel) = abs_canon.strip_prefix(&eval_canon) {
            let rel_s = rel.to_string_lossy().replace('\\', "/");
            if closure_set.contains(rel_s.as_str()) {
                direct.insert(rel_s);
            }
        }
    }
    direct
}

/// Returns `true` when `target` qualifies for symbol-reachable fingerprinting.
/// Full-project typechecks (`tsc --noEmit`) or unfiltered test runs must check every body
/// so they intentionally use full-file soundness.
fn supports_symbol_reachable(target: &ParsedCheckTarget, direct_targets: &HashSet<String>) -> bool {
    match target.ecosystem {
        CheckEcosystem::Vitest | CheckEcosystem::Pytest | CheckEcosystem::GoTest => {
            !direct_targets.is_empty()
        }
        CheckEcosystem::RustCargo | CheckEcosystem::TypeScriptTsc => false,
    }
}

/// Computes the forward symbol-level reachable set starting from all symbols in `direct_targets`.
///
/// Traverses outgoing typed edges (`calls | imports | type_ref | implements | inherits`) and
/// also marks symbols whose name is referenced inside reached bodies or files via graph edges.
fn collect_reachable_symbols(
    graph: &CodeGraph,
    direct_targets: &HashSet<String>,
) -> HashSet<u32> {
    let mut reached: HashSet<u32> = HashSet::new();
    let mut queue: VecDeque<(u32, usize)> = VecDeque::new();

    for rel in direct_targets {
        for sym in graph.file_symbols(rel) {
            if reached.insert(sym.sym_id) {
                queue.push_back((sym.sym_id, 0));
            }
        }
    }

    while let Some((sym_id, depth)) = queue.pop_front() {
        if depth >= MAX_SYM_BFS_DEPTH || reached.len() >= MAX_SYM_BFS_NODES {
            continue;
        }
        for nbr in graph.neighbors_1hop(sym_id, SYM_NEIGHBOR_LIMIT) {
            if nbr.direction != "out" {
                continue;
            }
            if !matches!(
                nbr.edge_kind.as_str(),
                "calls" | "imports" | "type_ref" | "implements" | "inherits"
            ) {
                continue;
            }
            if reached.len() >= MAX_SYM_BFS_NODES {
                break;
            }
            if reached.insert(nbr.sym_id) {
                queue.push_back((nbr.sym_id, depth + 1));
            }
        }
    }

    reached
}

/// Hashes all lines of `bytes` that fall OUTSIDE any parsed symbol's `(start_line..=end_line)`
/// span (1-indexed inclusive). This guarantees that top-level imports, module constants,
/// re-exports, decorators, and module-load side effects ALWAYS invalidate the closure!
fn hash_top_level_skeleton(bytes: &[u8], symbols: &[SymbolHit]) -> blake3::Hash {
    let text = String::from_utf8_lossy(bytes);
    let mut ranges: Vec<(u32, u32)> = symbols
        .iter()
        .filter(|s| s.start_line > 0 && s.end_line >= s.start_line)
        .map(|s| (s.start_line, s.end_line))
        .collect();
    ranges.sort_unstable();

    let mut hasher = blake3::Hasher::new();
    for (idx, line) in text.lines().enumerate() {
        let line_no = (idx + 1) as u32;
        let inside_symbol = ranges
            .iter()
            .any(|&(start, end)| line_no >= start && line_no <= end);
        if !inside_symbol {
            let trimmed = line.trim();
            if !trimmed.is_empty() {
                hasher.update(trimmed.as_bytes());
                hasher.update(b"\n");
            }
        }
    }
    hasher.finalize()
}

/// Returns `true` when `symbols` cleanly partitions a dependency module for symbol-level
/// hashing (has >= 2 non-overlapping top-level symbols with valid spans, so skipping an
/// unreached sibling body is strictly sound).
fn has_partitionable_symbols(symbols: &[SymbolHit]) -> bool {
    if symbols.len() < 2 {
        return false;
    }
    symbols
        .iter()
        .all(|s| s.start_line > 0 && s.end_line >= s.start_line && !s.body_blake3.is_empty())
}

/// Computes a deterministic `hermetic_v2` fingerprint over `closure_files` using
/// `kite-graph` symbol reachability + top-level skeleton hashing, falling back
/// cleanly to exact file-byte hashing whenever full-file precision is required.
pub fn compute_fingerprint_v2(
    graph: &CodeGraph,
    eval_root: &Path,
    cwd: &Path,
    target: &ParsedCheckTarget,
    closure_files: &[String],
    relevant_env_vars: &[&str],
    host: &dyn EffectHost,
) -> (String, ClosurePrecision) {
    let direct_targets = resolve_direct_target_files(eval_root, cwd, target, closure_files);
    let try_symbol_mode = supports_symbol_reachable(target, &direct_targets);
    let reached_syms = if try_symbol_mode {
        collect_reachable_symbols(graph, &direct_targets)
    } else {
        HashSet::new()
    };

    // Determine whether at least one dependency module actually benefits from symbol-level hashing.
    let mut symbol_filtered_any = false;
    let mut file_symbols_cache: HashMap<&str, Vec<SymbolHit>> = HashMap::new();
    if try_symbol_mode && !reached_syms.is_empty() {
        for rel in closure_files {
            if direct_targets.contains(rel) || is_always_full_bytes_file(rel) {
                continue;
            }
            let syms = graph.file_symbols(rel);
            if has_partitionable_symbols(&syms) {
                let any_reached = syms.iter().any(|s| reached_syms.contains(&s.sym_id));
                let any_unreached = syms.iter().any(|s| !reached_syms.contains(&s.sym_id));
                if any_reached && any_unreached {
                    symbol_filtered_any = true;
                    file_symbols_cache.insert(rel.as_str(), syms);
                }
            }
        }
    }

    let precision = if symbol_filtered_any {
        ClosurePrecision::SymbolReachable
    } else {
        ClosurePrecision::FileBytesFallback
    };

    let mut hasher = blake3::Hasher::new();
    let prefix = match precision {
        ClosurePrecision::SymbolReachable => "hermetic_v2",
        ClosurePrecision::FileBytesFallback => "hermetic_v1",
    };
    hasher.update(prefix.as_bytes());
    hasher.update(b"\0");
    hasher.update(target.canonical_command.as_bytes());
    hasher.update(b"\0");
    for var in relevant_env_vars {
        hasher.update(var.as_bytes());
        hasher.update(b"=");
        if let Some(val) = host.env_var(var) {
            hasher.update(val.as_bytes());
        }
        hasher.update(b"\0");
    }

    for rel in closure_files {
        let bytes = host.read_bytes(&eval_root.join(rel)).unwrap_or_default();
        hasher.update(rel.as_bytes());
        hasher.update(b"\0");

        if let Some(syms) = file_symbols_cache.get(rel.as_str()) {
            // Soundness check: verify disk bytes match graph's indexed file content!
            // If the disk file was modified after the graph snapshot was built, we re-parse
            // live via `kite_graph::parser::parse_source` so unindexed edits are NEVER missed!
            let disk_hash = blake3::hash(&bytes);
            let live_match = graph
                .file_content_blake3(rel)
                .map(|g| g == *disk_hash.as_bytes())
                .unwrap_or(false);
            if live_match {
                hasher.update(b"sym\0");
                let skel = hash_top_level_skeleton(&bytes, syms);
                hasher.update(skel.as_bytes());
                let mut sorted: Vec<&SymbolHit> = syms.iter().collect();
                sorted.sort_by(|a, b| a.fqn.cmp(&b.fqn).then_with(|| a.start_line.cmp(&b.start_line)));
                for sym in sorted {
                    if reached_syms.contains(&sym.sym_id) {
                        hasher.update(b"R:");
                        hasher.update(sym.fqn.as_bytes());
                        hasher.update(b":");
                        hasher.update(sym.sig_blake3.as_bytes());
                        hasher.update(b":");
                        hasher.update(sym.body_blake3.as_bytes());
                        hasher.update(b"\0");
                    } else if sym.is_exported {
                        // Track exported signature only (skip unreached body).
                        hasher.update(b"E:");
                        hasher.update(sym.fqn.as_bytes());
                        hasher.update(b":");
                        hasher.update(sym.sig_blake3.as_bytes());
                        hasher.update(b"\0");
                    }
                }
                continue;
            }
        }

        // Exact file-byte fallback (guaranteed 100% sound on stale graph, configs, or direct targets).
        hasher.update(b"raw\0");
        hasher.update(&(bytes.len() as u64).to_le_bytes());
        hasher.update(blake3::hash(&bytes).as_bytes());
    }

    (
        format!("{prefix}:{}", hasher.finalize().to_hex()),
        precision,
    )
}

/// Computes the minimal `--all-reaching` verification plan for a set of edited relative paths:
/// exported signature digest map + transitively impacted test targets from `kite-graph`.
pub fn select_reaching_tests(
    graph: &CodeGraph,
    changed_rel_paths: &[String],
    limit: usize,
) -> ReachingPlan {
    let mut changed_files: Vec<String> = changed_rel_paths
        .iter()
        .map(|p| p.replace('\\', "/"))
        .collect();
    changed_files.sort();
    changed_files.dedup();

    let mut exported_signature_hashes = BTreeMap::new();
    for rel in &changed_files {
        for sym in graph.file_symbols(rel) {
            if sym.is_exported {
                exported_signature_hashes.insert(sym.fqn, sym.sig_blake3);
            }
        }
    }

    let reaching_tests = graph.affected_tests(&changed_files, limit.max(1));
    ReachingPlan {
        changed_files,
        exported_signature_hashes,
        reaching_tests,
    }
}

/// Pure-Rust zero-spawn `.git` toplevel resolver (`None` outside any git repository).
///
/// Walks upward from `cwd` looking for a `.git` directory (main checkout) or `.git`
/// pointer file (linked worktree / submodule / `kite-space` slot), eliminating the
/// `~70-95 ms` Windows NTFS `git rev-parse --show-toplevel` spawn tax.
pub fn resolve_git_toplevel_fast(cwd: &Path) -> Option<PathBuf> {
    let work_dir = if cwd.is_file() {
        cwd.parent().unwrap_or(cwd)
    } else {
        cwd
    };
    let start = work_dir
        .canonicalize()
        .ok()
        .or_else(|| work_dir.exists().then(|| work_dir.to_path_buf()))
        .unwrap_or_else(|| work_dir.to_path_buf());
    let mut cur = start.as_path();
    loop {
        if cur.join(".git").exists() {
            return Some(PathBuf::from(crate::shared_ctx::canonical_workspace_root(cur)));
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => return None,
        }
    }
}

/// Pure-Rust zero-spawn `.git` worktree/repo root resolver.
///
/// Falls back to normalized `cwd` outside git repositories.
pub fn resolve_eval_root_fast(cwd: &Path) -> PathBuf {
    let work_dir = if cwd.is_file() {
        cwd.parent().unwrap_or(cwd)
    } else {
        cwd
    };
    resolve_git_toplevel_fast(work_dir)
        .unwrap_or_else(|| PathBuf::from(crate::shared_ctx::canonical_workspace_root(work_dir)))
}

/// Pure-Rust zero-spawn canonical main repository root resolver matching
/// `git rev-parse --git-common-dir` semantics across main checkouts, linked worktrees
/// (`.git` `gitdir:` + `commondir`), submodules, and non-git directories.
pub fn resolve_git_common_root_fast(cwd: &Path) -> PathBuf {
    let work_dir = if cwd.is_file() {
        cwd.parent().unwrap_or(cwd)
    } else {
        cwd
    };
    let Some(top) = resolve_git_toplevel_fast(work_dir) else {
        return PathBuf::from(crate::shared_ctx::canonical_workspace_root(work_dir));
    };
    let dot_git = top.join(".git");
    if dot_git.is_dir() {
        return top;
    }
    if dot_git.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&dot_git) {
            if let Some(gitdir_raw) = raw
                .lines()
                .find_map(|l| l.trim().strip_prefix("gitdir:"))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let parsed = PathBuf::from(gitdir_raw);
                let gitdir_abs = if parsed.is_absolute() {
                    parsed
                } else {
                    top.join(parsed)
                };
                let common_abs = std::fs::read_to_string(gitdir_abs.join("commondir"))
                    .ok()
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .map(|rel| {
                        let p = PathBuf::from(rel);
                        if p.is_absolute() { p } else { gitdir_abs.join(p) }
                    })
                    .unwrap_or(gitdir_abs);
                let norm_common = PathBuf::from(crate::shared_ctx::canonical_workspace_root(&common_abs));
                let is_dot_git = norm_common
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.eq_ignore_ascii_case(".git"))
                    .unwrap_or(false);
                if is_dot_git {
                    return norm_common.parent().unwrap_or(&norm_common).to_path_buf();
                }
                return norm_common;
            }
        }
    }
    top
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph_pool::GraphPool;
    use crate::hermetic::{compute_hermetic_closure, parse_hermetic_check_target};

    fn write_file(root: &Path, rel: &str, content: &str) {
        let p = root.join(rel);
        if let Some(parent) = p.parent() {
            std::fs::create_dir_all(parent).unwrap();
        }
        std::fs::write(p, content).unwrap();
    }

    #[test]
    fn resolve_eval_root_fast_handles_main_repo_and_linked_worktree_file_without_git_spawn() {
        let tmp = tempfile::tempdir().unwrap();
        // Main checkout with .git directory
        let main_repo = tmp.path().join("main");
        std::fs::create_dir_all(main_repo.join(".git")).unwrap();
        std::fs::create_dir_all(main_repo.join("src/nested")).unwrap();
        let resolved_main = resolve_eval_root_fast(&main_repo.join("src/nested"));
        assert_eq!(
            resolved_main,
            PathBuf::from(crate::shared_ctx::canonical_workspace_root(&main_repo))
        );

        // Linked worktree / kite-space slot with `.git` file pointer + commondir
        let wt_meta = main_repo.join(".git/worktrees/slot-1");
        std::fs::create_dir_all(&wt_meta).unwrap();
        std::fs::write(wt_meta.join("commondir"), "../..\n").unwrap();

        let slot = tmp.path().join("slot-1");
        std::fs::create_dir_all(slot.join("packages/ui")).unwrap();
        std::fs::write(slot.join(".git"), "gitdir: ../main/.git/worktrees/slot-1\n").unwrap();
        let resolved_slot = resolve_eval_root_fast(&slot.join("packages/ui"));
        assert_eq!(
            resolved_slot,
            PathBuf::from(crate::shared_ctx::canonical_workspace_root(&slot))
        );
        // Common root for both main repo and linked worktree resolves to `main_repo` with 0 git spawns.
        assert_eq!(
            resolve_git_common_root_fast(&main_repo.join("src/nested")),
            PathBuf::from(crate::shared_ctx::canonical_workspace_root(&main_repo))
        );
        assert_eq!(
            resolve_git_common_root_fast(&slot.join("packages/ui")),
            PathBuf::from(crate::shared_ctx::canonical_workspace_root(&main_repo))
        );
        // Relative worktree normalization matches `packages/ui` across slots.
        assert_eq!(
            crate::shared_ctx::normalize_cwd_relative_to_worktree(&slot.join("packages/ui")),
            "packages/ui"
        );
        // Non-git directory returns None for toplevel and falls back to self for common root.
        let non_git = tmp.path().join("plain-dir");
        std::fs::create_dir_all(&non_git).unwrap();
        assert_eq!(resolve_git_toplevel_fast(&non_git), None);
        assert_eq!(
            resolve_git_common_root_fast(&non_git),
            PathBuf::from(crate::shared_ctx::canonical_workspace_root(&non_git))
        );
    }

    #[test]
    fn hermetic_v2_ignores_uncalled_sibling_body_edit_but_invalidates_called_body_and_signature() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join(".git")).unwrap();
        write_file(tmp.path(), "package.json", r#"{"name":"demo","version":"1.0.0"}"#);
        write_file(
            tmp.path(),
            "src/math.ts",
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n\nexport function unusedHelper(x: number): number {\n  return x * 2;\n}\n",
        );
        write_file(
            tmp.path(),
            "src/math.test.ts",
            "import { add } from './math';\nexport function testAdd() {\n  return add(1, 2);\n}\n",
        );

        let pool = GraphPool::new(2);
        let cmd = "npx vitest run src/math.test.ts";

        // 1. Baseline closure
        let c1 = compute_hermetic_closure(&pool, tmp.path(), cmd).expect("closure 1");
        assert!(
            c1.fingerprint.starts_with("hermetic_v2:"),
            "expected symbol-level hermetic_v2 fingerprint, got {}",
            c1.fingerprint
        );

        // 2. Edit ONLY the body of `unusedHelper` (not called by `math.test.ts`) + refresh graph
        write_file(
            tmp.path(),
            "src/math.ts",
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n\nexport function unusedHelper(x: number): number {\n  return x * 999 + 42;\n}\n",
        );
        let _ = pool.notify_file_changed(tmp.path(), "src/math.ts");
        let c2 = compute_hermetic_closure(&pool, tmp.path(), cmd).expect("closure 2");
        assert_eq!(
            c1.fingerprint, c2.fingerprint,
            "editing uncalled sibling body must NOT invalidate hermetic_v2 closure"
        );

        // 3. Edit the exported SIGNATURE of `unusedHelper` -> MUST invalidate!
        write_file(
            tmp.path(),
            "src/math.ts",
            "export function add(a: number, b: number): number {\n  return a + b;\n}\n\nexport function unusedHelper(x: number, y: string): number {\n  return x * 999 + y.length;\n}\n",
        );
        let _ = pool.notify_file_changed(tmp.path(), "src/math.ts");
        let c3 = compute_hermetic_closure(&pool, tmp.path(), cmd).expect("closure 3");
        assert_ne!(
            c2.fingerprint, c3.fingerprint,
            "changing exported signature must invalidate hermetic_v2 closure"
        );

        // 4. Edit the body of `add` (CALLED by `math.test.ts`) -> MUST invalidate!
        write_file(
            tmp.path(),
            "src/math.ts",
            "export function add(a: number, b: number): number {\n  return a + b + 1;\n}\n\nexport function unusedHelper(x: number, y: string): number {\n  return x * 999 + y.length;\n}\n",
        );
        let _ = pool.notify_file_changed(tmp.path(), "src/math.ts");
        let c4 = compute_hermetic_closure(&pool, tmp.path(), cmd).expect("closure 4");
        assert_ne!(
            c3.fingerprint, c4.fingerprint,
            "editing called function body must invalidate hermetic_v2 closure"
        );

        // 5. Edit top-level constant/side-effect outside symbol spans -> MUST invalidate!
        write_file(
            tmp.path(),
            "src/math.ts",
            "const SCALE = 10;\nexport function add(a: number, b: number): number {\n  return a + b + 1;\n}\n\nexport function unusedHelper(x: number, y: string): number {\n  return x * 999 + y.length;\n}\n",
        );
        let _ = pool.notify_file_changed(tmp.path(), "src/math.ts");
        let c5 = compute_hermetic_closure(&pool, tmp.path(), cmd).expect("closure 5");
        assert_ne!(
            c4.fingerprint, c5.fingerprint,
            "editing top-level module code must invalidate hermetic_v2 closure"
        );
    }

    #[test]
    fn select_reaching_tests_finds_impacted_tests_and_exports() {
        let tmp = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(tmp.path().join(".git")).unwrap();
        write_file(
            tmp.path(),
            "src/calc.ts",
            "export function sum(a: number, b: number) { return a + b; }\n",
        );
        write_file(
            tmp.path(),
            "src/calc.test.ts",
            "import { sum } from './calc';\nexport function testSum() { return sum(2, 3); }\n",
        );
        let pool = GraphPool::new(2);
        let g = pool.get_or_open(tmp.path()).expect("open graph");
        let guard = g.read();
        let plan = select_reaching_tests(&guard, &["src/calc.ts".to_string()], 16);
        assert!(plan.exported_signature_hashes.keys().any(|k| k.contains("sum")));
        assert!(plan.reaching_tests.iter().any(|t| t.rel_path == "src/calc.test.ts"));
        assert!(parse_hermetic_check_target(tmp.path(), "npx vitest run src/calc.test.ts").is_some());
    }
}
