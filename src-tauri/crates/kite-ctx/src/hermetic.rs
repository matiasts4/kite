//! Hermetic dependency-closure check cache backed by `kite-graph` + `ctx.db`.

use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use kite_graph::CodeGraph;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::graph_pool::GraphPool;
use crate::store::now_unix_secs;
use crate::tokens::estimate_tokens;
use crate::tools::run_checks::unwrap_trivial_windows_powershell;
use crate::{workspace_cache, ContextEngine};

pub const HERMETIC_TOOL_NAME: &str = "kite_hermetic_check";
pub const HERMETIC_CACHE_TTL_SECS: i64 = 7 * 24 * 3600;
pub const DEFAULT_HERMETIC_RAM_CAP: usize = 256;

const MAX_BFS_DEPTH: usize = 8;
const MAX_BFS_FILES: usize = 512;
const NEIGHBOR_LIMIT: usize = 64;
const SHELL_METACHARS: &[char] = &['|', '&', ';', '>', '<', '`', '$', '(', ')', '\n', '\r', '\0'];
const RELEVANT_ENV_VARS: &[&str] = &["RUSTFLAGS", "NODE_ENV", "CARGO_PROFILE"];
const JS_EXTS: &[&str] = &["ts", "tsx", "js", "jsx", "mts", "cts", "mjs", "cjs"];
const TS_EXTS: &[&str] = &["ts", "tsx", "mts", "cts"];
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CheckEcosystem { RustCargo, Vitest, TypeScriptTsc, Pytest, GoTest }
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedCheckTarget {
    pub ecosystem: CheckEcosystem, pub canonical_command: String,
    pub target_paths: Vec<String>, pub package_filter: Option<String>,
    pub manifest_path: Option<PathBuf>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HermeticClosure {
    pub fingerprint: String, pub ecosystem: CheckEcosystem,
    pub file_count: usize, pub canonical_command: String, pub closure_files: Vec<String>,
    pub cache_scope_root: String, pub eval_root: String,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct HermeticCacheEntry {
    pub exit_code: i32, pub timed_out: bool, pub elapsed_ms: u64, pub raw_bytes: usize,
    pub output: String, pub ccr_hash: Option<String>, pub source: String,
    pub closure_files: usize, pub recorded_at: i64,
}
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct HermeticCacheStats {
    pub hits: u64, pub misses: u64, pub shadow_hits: u64, pub stores: u64, pub ram_entries: usize,
}

/// Bounded RAM LRU cache with write-through persistence to `ContextEngine` (`ctx.db`).
pub struct HermeticCheckCache {
    max_entries: usize,
    lru_clock: AtomicU64,
    ram: Mutex<HashMap<String, (u64, HermeticCacheEntry)>>,
    hits: AtomicU64,
    misses: AtomicU64,
    shadow_hits: AtomicU64,
    stores: AtomicU64,
}

impl HermeticCheckCache {
    pub fn new(max_entries: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            lru_clock: AtomicU64::new(1),
            ram: Mutex::new(HashMap::new()),
            hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
            shadow_hits: AtomicU64::new(0),
            stores: AtomicU64::new(0),
        }
    }

    pub fn get(
        &self,
        engine: Option<&ContextEngine>,
        ws_root: &str,
        fingerprint: &str,
        canonical_args: &str,
    ) -> Option<HermeticCacheEntry> {
        let key = format!("{ws_root}|{fingerprint}|{canonical_args}");
        if let Some(entry) = self.ram_get(&key) {
            self.record_hit(&entry);
            return Some(entry);
        }
        if let Some(eng) = engine {
            if let Ok(Some(row)) = eng.shared().get_tool_cache(ws_root, fingerprint, HERMETIC_TOOL_NAME, canonical_args) {
                if let Ok(entry) = serde_json::from_str::<HermeticCacheEntry>(&row.compressed_output) {
                    self.ram_put(key, entry.clone());
                    self.record_hit(&entry);
                    return Some(entry);
                }
            }
        }
        self.misses.fetch_add(1, Ordering::Relaxed);
        None
    }

    pub fn put(
        &self,
        engine: Option<&ContextEngine>,
        ws_root: &str,
        fingerprint: &str,
        canonical_args: &str,
        entry: &HermeticCacheEntry,
    ) {
        self.ram_put(format!("{ws_root}|{fingerprint}|{canonical_args}"), entry.clone());
        self.stores.fetch_add(1, Ordering::Relaxed);
        if let Some(eng) = engine {
            if let Ok(payload) = serde_json::to_string(entry) {
                let raw_tokens = estimate_tokens(&entry.output).max(entry.raw_bytes / 4);
                let _ = eng.shared().clone().with_ttl(HERMETIC_CACHE_TTL_SECS)
                    .put_tool_cache_prebuilt_with_ccr(
                        ws_root, fingerprint, HERMETIC_TOOL_NAME, canonical_args,
                        &payload, raw_tokens, entry.ccr_hash.as_deref(),
                    );
            }
        }
    }

    pub fn clear_ram(&self) { self.ram.lock().clear(); }

    pub fn stats(&self) -> HermeticCacheStats {
        HermeticCacheStats {
            hits: self.hits.load(Ordering::Relaxed),
            misses: self.misses.load(Ordering::Relaxed),
            shadow_hits: self.shadow_hits.load(Ordering::Relaxed),
            stores: self.stores.load(Ordering::Relaxed),
            ram_entries: self.ram.lock().len(),
        }
    }

    fn record_hit(&self, entry: &HermeticCacheEntry) {
        self.hits.fetch_add(1, Ordering::Relaxed);
        if entry.source == "shadow_verify" { self.shadow_hits.fetch_add(1, Ordering::Relaxed); }
    }

    fn ram_get(&self, key: &str) -> Option<HermeticCacheEntry> {
        let mut map = self.ram.lock();
        let (tick, entry) = map.get_mut(key)?;
        *tick = self.lru_clock.fetch_add(1, Ordering::Relaxed);
        Some(entry.clone())
    }

    fn ram_put(&self, key: String, entry: HermeticCacheEntry) {
        let tick = self.lru_clock.fetch_add(1, Ordering::Relaxed);
        let mut map = self.ram.lock();
        if map.len() >= self.max_entries && !map.contains_key(&key) {
            if let Some(lru_key) = map.iter().min_by_key(|(_, (t, _))| *t).map(|(k, _)| k.clone()) {
                map.remove(&lru_key);
            }
        }
        map.insert(key, (tick, entry));
    }
}

pub fn global_hermetic_cache() -> &'static HermeticCheckCache {
    static GLOBAL: OnceLock<HermeticCheckCache> = OnceLock::new();
    GLOBAL.get_or_init(|| HermeticCheckCache::new(DEFAULT_HERMETIC_RAM_CAP))
}

#[allow(clippy::too_many_arguments)]
pub fn build_hermetic_entry(
    exit_code: i32, timed_out: bool, elapsed_ms: u64, raw_bytes: usize,
    output: String, ccr_hash: Option<String>, source: &str, closure_files: usize,
) -> HermeticCacheEntry {
    HermeticCacheEntry {
        exit_code, timed_out, elapsed_ms, raw_bytes, output, ccr_hash,
        source: source.to_string(), closure_files, recorded_at: now_unix_secs(),
    }
}

/// Parse a command into a hermetic read-only check target, or `None` if unsafe/unknown.
pub fn parse_hermetic_check_target(cwd: &Path, command: &str) -> Option<ParsedCheckTarget> {
    let unwrapped = unwrap_trivial_windows_powershell(command);
    let effective = unwrapped.as_deref().unwrap_or(command).trim();
    if effective.is_empty() || effective.chars().any(|c| SHELL_METACHARS.contains(&c)) {
        return None;
    }
    let tokens = tokenize_simple(effective)?;
    if tokens.is_empty() || has_disallowed_flags(&tokens) {
        return None;
    }
    let bin = normalize_bin(&tokens[0]);
    match bin.as_str() {
        "cargo" => parse_cargo_target(cwd, &tokens[1..]),
        "vitest" => parse_vitest_target(&tokens[1..]),
        "tsc" => parse_tsc_target(&tokens[1..]),
        "npx" | "pnpm" | "yarn" => {
            let rest = if bin == "pnpm" && tokens.get(1).map(String::as_str) == Some("exec") {
                &tokens[2..]
            } else { &tokens[1..] };
            match normalize_bin(rest.first()?).as_str() {
                "vitest" => parse_vitest_target(&rest[1..]),
                "tsc" => parse_tsc_target(&rest[1..]),
                _ => None,
            }
        }
        "pytest" => parse_pytest_target(&tokens[1..]),
        "python" | "python3" if tokens.get(1).map(String::as_str) == Some("-m")
            && tokens.get(2).map(|s| normalize_bin(s) == "pytest").unwrap_or(false) =>
            parse_pytest_target(&tokens[3..]),
        "uv" if tokens.get(1).map(String::as_str) == Some("run")
            && tokens.get(2).map(|s| normalize_bin(s) == "pytest").unwrap_or(false) =>
            parse_pytest_target(&tokens[3..]),
        "go" if tokens.get(1).map(String::as_str) == Some("test") =>
            parse_go_test_target(&tokens[2..]),
        _ => None,
    }
}

/// Fast in-process workspace root resolution (walks upward for `.git` without spawning `git.exe`).
pub fn fast_workspace_root(cwd: &Path) -> Option<PathBuf> {
    let start = cwd.canonicalize().ok().or_else(|| cwd.exists().then(|| cwd.to_path_buf()))?;
    let mut cur = start.as_path();
    loop {
        if cur.join(".git").exists() {
            return Some(cur.to_path_buf());
        }
        match cur.parent() {
            Some(p) if p != cur => cur = p,
            _ => return Some(start),
        }
    }
}

/// Resolve the active worktree/slot root (`git rev-parse --show-toplevel`),
/// falling back to the canonicalized workspace root or `cwd`.
pub fn resolve_eval_root(cwd: &Path) -> PathBuf {
    let work_dir = if cwd.is_file() { cwd.parent().unwrap_or(cwd) } else { cwd };
    if let Ok(out) = crate::hidden_command("git")
        .args(["rev-parse", "--show-toplevel"]).current_dir(work_dir)
        .stdin(std::process::Stdio::null()).stdout(std::process::Stdio::piped()).stderr(std::process::Stdio::null())
        .output()
    {
        if out.status.success() {
            let raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if !raw.is_empty() {
                return PathBuf::from(crate::shared_ctx::canonical_workspace_root(Path::new(&raw)));
            }
        }
    }
    let fallback = fast_workspace_root(work_dir).unwrap_or_else(|| work_dir.to_path_buf());
    PathBuf::from(crate::shared_ctx::canonical_workspace_root(&fallback))
}

/// Compute the deterministic dependency-closure fingerprint for `command` in `cwd`.
/// File bytes are always read from `eval_root` (`--show-toplevel`) while `cache_scope_root`
/// (`--git-common-dir`) provides the shared cache namespace across isolated slots/worktrees.
pub fn compute_hermetic_closure(pool: &GraphPool, cwd: &Path, command: &str) -> Option<HermeticClosure> {
    let target = parse_hermetic_check_target(cwd, command)?;
    if !cwd.exists() { return None; }
    let eval_root = resolve_eval_root(cwd);
    let cache_scope_root = crate::shared_ctx::canonical_workspace_root(
        &crate::shared_ctx::canonical_git_workspace_root(&eval_root),
    );
    let eval_root_str = crate::shared_ctx::canonical_workspace_root(&eval_root);
    let graph_arc = pool.get_or_open(&eval_root).ok()?;
    let graph = graph_arc.read();
    let mut files = match target.ecosystem {
        CheckEcosystem::RustCargo => collect_rust_closure(&eval_root, cwd, &target),
        CheckEcosystem::Vitest => collect_graph_closure(
            &eval_root, cwd, &graph, &target.target_paths, JS_EXTS,
            &["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock",
              "vitest.config.ts", "vitest.config.js", "vitest.config.mts",
              "vitest.config.mjs", "vite.config.ts", "vite.config.js", "vite.config.mts"],
            true,
        ),
        CheckEcosystem::TypeScriptTsc => collect_tsc_closure(&eval_root, cwd, &graph, &target),
        CheckEcosystem::Pytest => collect_graph_closure(
            &eval_root, cwd, &graph, &target.target_paths, &["py"],
            &["pyproject.toml", "pytest.ini", "setup.cfg", "setup.py",
              "requirements.txt", "uv.lock", "poetry.lock", "conftest.py"],
            false,
        ),
        CheckEcosystem::GoTest => collect_go_closure(&eval_root, cwd, &graph, &target),
    };
    drop(graph);

    let mut closure_files: Vec<String> = files.drain().collect();
    closure_files.sort();
    closure_files.dedup();

    let mut hasher = blake3::Hasher::new();
    hasher.update(b"hermetic_v1\0");
    hasher.update(target.canonical_command.as_bytes());
    hasher.update(b"\0");
    for var in RELEVANT_ENV_VARS {
        hasher.update(var.as_bytes());
        hasher.update(b"=");
        if let Ok(val) = std::env::var(var) { hasher.update(val.as_bytes()); }
        hasher.update(b"\0");
    }
    for rel in &closure_files {
        let bytes = read_bytes_cached(&eval_root.join(rel)).unwrap_or_default();
        hasher.update(rel.as_bytes());
        hasher.update(b"\0");
        hasher.update(&(bytes.len() as u64).to_le_bytes());
        hasher.update(blake3::hash(&bytes).as_bytes());
    }
    Some(HermeticClosure {
        fingerprint: format!("hermetic_v1:{}", hasher.finalize().to_hex()),
        ecosystem: target.ecosystem,
        file_count: closure_files.len(),
        canonical_command: target.canonical_command,
        closure_files,
        cache_scope_root,
        eval_root: eval_root_str,
    })
}

fn normalize_bin(raw: &str) -> String {
    let file = raw.rsplit(['/', '\\']).next().unwrap_or(raw).to_ascii_lowercase();
    for ext in [".exe", ".cmd", ".bat", ".ps1"] {
        if let Some(s) = file.strip_suffix(ext) { return s.to_string(); }
    }
    file
}

fn tokenize_simple(input: &str) -> Option<Vec<String>> {
    let (mut out, mut cur, mut quote, mut has_tok) = (Vec::new(), String::new(), None, false);
    for ch in input.chars() {
        match quote {
            Some(q) if ch == q => quote = None,
            Some(_) => cur.push(ch),
            None if ch == '\'' || ch == '"' => { quote = Some(ch); has_tok = true; }
            None if ch.is_whitespace() => {
                if has_tok { out.push(std::mem::take(&mut cur)); has_tok = false; }
            }
            None => { cur.push(ch); has_tok = true; }
        }
    }
    if quote.is_some() { return None; }
    if has_tok { out.push(cur); }
    Some(out)
}

fn has_disallowed_flags(tokens: &[String]) -> bool {
    tokens.iter().take_while(|t| t.as_str() != "--").any(|tok| {
        matches!(tok.to_ascii_lowercase().as_str(), "--nocapture" | "--fresh" | "--watch"
            | "-w" | "--watchall" | "--fix" | "--write" | "--update" | "-u" | "--ui")
    }) || tokens.iter().any(|t| t.eq_ignore_ascii_case("--nocapture"))
}

fn collect_positional_targets(args: &[String], value_flags: &[&str], strip_node_id: bool) -> Vec<String> {
    let (mut targets, mut i) = (Vec::new(), 0usize);
    while i < args.len() {
        let tok = &args[i];
        if tok == "--" { break; }
        if value_flags.contains(&tok.as_str()) { i += 2; continue; }
        if !tok.starts_with('-') {
            let clean = if strip_node_id { tok.split("::").next().unwrap_or(tok) } else { tok };
            targets.push(clean.replace('\\', "/"));
        }
        i += 1;
    }
    targets
}

fn parse_cargo_target(cwd: &Path, args: &[String]) -> Option<ParsedCheckTarget> {
    let sub = args.first()?.as_str();
    if !matches!(sub, "check" | "test" | "clippy") { return None; }
    let (mut pkg, mut manifest, mut target_paths, mut i) = (None, None, Vec::new(), 1usize);
    while i < args.len() && args[i] != "--" {
        let tok = &args[i];
        if tok == "-p" || tok == "--package" { pkg = Some(args.get(i + 1)?.clone()); i += 2; }
        else if let Some(v) = tok.strip_prefix("--package=") { pkg = Some(v.to_string()); i += 1; }
        else if tok == "--manifest-path" { manifest = Some(resolve_rel(cwd, args.get(i + 1)?)); i += 2; }
        else if let Some(v) = tok.strip_prefix("--manifest-path=") { manifest = Some(resolve_rel(cwd, v)); i += 1; }
        else if matches!(tok.as_str(), "--bin" | "--features" | "--target" | "--example" | "--bench" | "--test") {
            let v = args.get(i + 1)?;
            if tok == "--bin" || tok == "--test" { target_paths.push(v.clone()); }
            i += 2;
        } else { i += 1; }
    }
    let canonical_command = std::iter::once("cargo").chain(args.iter().map(String::as_str)).collect::<Vec<_>>().join(" ");
    Some(ParsedCheckTarget {
        ecosystem: CheckEcosystem::RustCargo, canonical_command,
        target_paths, package_filter: pkg, manifest_path: manifest,
    })
}

fn parse_vitest_target(args: &[String]) -> Option<ParsedCheckTarget> {
    if args.first().map(String::as_str) != Some("run") { return None; }
    let target_paths = collect_positional_targets(&args[1..], &["-c", "--config", "-t", "--testNamePattern", "--reporter", "--environment"], false);
    let mut parts = vec!["vitest".to_string(), "run".to_string()];
    parts.extend(args[1..].iter().cloned());
    Some(ParsedCheckTarget {
        ecosystem: CheckEcosystem::Vitest, canonical_command: parts.join(" "),
        target_paths, package_filter: None, manifest_path: None,
    })
}

fn parse_tsc_target(args: &[String]) -> Option<ParsedCheckTarget> {
    if !args.iter().any(|a| a.eq_ignore_ascii_case("--noemit")) { return None; }
    let (mut target_paths, mut i) = (Vec::new(), 0usize);
    while i < args.len() {
        let tok = &args[i];
        if tok == "-p" || tok == "--project" {
            if let Some(v) = args.get(i + 1) { target_paths.push(v.replace('\\', "/")); }
            i += 2;
        } else if let Some(v) = tok.strip_prefix("--project=") {
            target_paths.push(v.replace('\\', "/")); i += 1;
        } else { i += 1; }
    }
    let mut parts = vec!["tsc".to_string()];
    parts.extend(args.iter().cloned());
    Some(ParsedCheckTarget {
        ecosystem: CheckEcosystem::TypeScriptTsc, canonical_command: parts.join(" "),
        target_paths, package_filter: None, manifest_path: None,
    })
}

fn parse_pytest_target(args: &[String]) -> Option<ParsedCheckTarget> {
    let target_paths = collect_positional_targets(args, &["-k", "-m", "-c", "-o", "--rootdir", "--maxfail"], true);
    let mut parts = vec!["pytest".to_string()];
    parts.extend(args.iter().cloned());
    Some(ParsedCheckTarget {
        ecosystem: CheckEcosystem::Pytest, canonical_command: parts.join(" "),
        target_paths, package_filter: None, manifest_path: None,
    })
}

fn parse_go_test_target(args: &[String]) -> Option<ParsedCheckTarget> {
    let target_paths = collect_positional_targets(args, &["-run", "-bench", "-timeout", "-count", "-tags", "-parallel"], false);
    let mut parts = vec!["go".to_string(), "test".to_string()];
    parts.extend(args.iter().cloned());
    Some(ParsedCheckTarget {
        ecosystem: CheckEcosystem::GoTest, canonical_command: parts.join(" "),
        target_paths, package_filter: None, manifest_path: None,
    })
}

fn resolve_rel(cwd: &Path, raw: &str) -> PathBuf {
    let p = Path::new(raw);
    if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) }
}

fn collect_rust_closure(ws_root: &Path, cwd: &Path, target: &ParsedCheckTarget) -> HashSet<String> {
    let mut files = HashSet::new();
    let manifest = target.manifest_path.clone()
        .or_else(|| find_upward(cwd, ws_root, "Cargo.toml"))
        .unwrap_or_else(|| ws_root.join("Cargo.toml"));
    let manifest_dir = manifest.parent().unwrap_or(ws_root).to_path_buf();

    for root in [ws_root, manifest_dir.as_path()] {
        for cfg in ["Cargo.toml", "Cargo.lock", ".cargo/config.toml", ".cargo/config", "rust-toolchain.toml", "rust-toolchain"] {
            add_if_exists(ws_root, &root.join(cfg), &mut files);
        }
    }

    let root_toml = read_text_cached(&manifest).unwrap_or_default();
    let ws_deps: HashMap<String, PathBuf> = parse_cargo_path_deps(&manifest_dir, &root_toml, true)
        .into_iter()
        .filter_map(|(k, p)| k.map(|name| (name, p)))
        .collect();
    let mut pkg_to_dir: HashMap<String, PathBuf> = HashMap::new();
    let mut candidates = parse_cargo_workspace_members(&manifest_dir, &root_toml);
    candidates.push(manifest_dir.clone());
    for dir in candidates {
        if let Some(txt) = read_text_cached(&dir.join("Cargo.toml")) {
            if let Some(name) = parse_cargo_package_name(&txt) { pkg_to_dir.insert(name, dir); }
        }
    }

    let starts: Vec<PathBuf> = if let Some(ref pkg) = target.package_filter {
        vec![pkg_to_dir.get(pkg).cloned().unwrap_or_else(|| manifest_dir.clone())]
    } else {
        let mut s = vec![manifest_dir.clone()];
        for d in pkg_to_dir.values() { s.push(d.clone()); }
        s
    };
    let (mut visited, mut queue) = (HashSet::new(), VecDeque::from(starts));
    while let Some(dir) = queue.pop_front() {
        let canon = dir.canonicalize().unwrap_or(dir);
        if !visited.insert(canon.clone()) { continue; }
        add_dir_files_with_ext(ws_root, &canon, &["rs"], &mut files);
        add_if_exists(ws_root, &canon.join("Cargo.toml"), &mut files);
        add_if_exists(ws_root, &canon.join("build.rs"), &mut files);
        if let Some(txt) = read_text_cached(&canon.join("Cargo.toml")) {
            for (_, dep_dir) in parse_cargo_path_deps(&canon, &txt, false) { queue.push_back(dep_dir); }
            for name in parse_cargo_workspace_dep_names(&txt) {
                if let Some(d) = ws_deps.get(&name).or_else(|| pkg_to_dir.get(&name)) {
                    queue.push_back(d.clone());
                }
            }
        }
    }
    files
}

fn collect_graph_closure(
    ws_root: &Path, cwd: &Path, graph: &CodeGraph, targets: &[String],
    exts: &[&str], configs: &[&str], include_tsconfig: bool,
) -> HashSet<String> {
    let mut files = HashSet::new();
    for dir in [ws_root, cwd] {
        for cfg in configs { add_if_exists(ws_root, &dir.join(cfg), &mut files); }
        if include_tsconfig { add_matching_configs(ws_root, dir, "tsconfig", ".json", &mut files); }
    }
    if targets.is_empty() {
        let prefix = rel_dir_prefix(ws_root, cwd);
        for rel in graph.manifest_mtime_sizes().keys() {
            if matches_prefix(rel, &prefix) && has_any_ext(rel, exts) { files.insert(rel.clone()); }
        }
        return files;
    }
    let mut seeds = Vec::new();
    for raw in targets {
        let abs = resolve_rel(cwd, raw);
        let cand = if abs.exists() { abs } else { ws_root.join(raw) };
        if let Some(rel) = to_rel_path(ws_root, &cand) {
            if cand.is_dir() {
                let pfx = format!("{}/", rel.trim_end_matches('/'));
                for f in graph.manifest_mtime_sizes().keys() {
                    if f.starts_with(&pfx) && has_any_ext(f, exts) { seeds.push(f.clone()); }
                }
            } else { seeds.push(rel); }
        }
    }
    bfs_forward_graph(graph, &seeds, &mut files);
    files
}

fn collect_tsc_closure(ws_root: &Path, cwd: &Path, graph: &CodeGraph, target: &ParsedCheckTarget) -> HashSet<String> {
    let mut files = HashSet::new();
    let project_dir = target.target_paths.first().map(|raw| {
        let p = resolve_rel(cwd, raw);
        if p.is_file() || raw.ends_with(".json") { p.parent().unwrap_or(cwd).to_path_buf() } else { p }
    }).unwrap_or_else(|| cwd.to_path_buf());
    for dir in [ws_root, project_dir.as_path()] {
        for cfg in ["package.json", "package-lock.json", "pnpm-lock.yaml", "yarn.lock"] {
            add_if_exists(ws_root, &dir.join(cfg), &mut files);
        }
        add_matching_configs(ws_root, dir, "tsconfig", ".json", &mut files);
    }
    let prefix = rel_dir_prefix(ws_root, &project_dir);
    for rel in graph.manifest_mtime_sizes().keys() {
        if matches_prefix(rel, &prefix) && has_any_ext(rel, TS_EXTS) { files.insert(rel.clone()); }
    }
    files
}

fn collect_go_closure(ws_root: &Path, cwd: &Path, graph: &CodeGraph, target: &ParsedCheckTarget) -> HashSet<String> {
    let mut files = HashSet::new();
    for dir in [ws_root, cwd] {
        for cfg in ["go.mod", "go.sum"] { add_if_exists(ws_root, &dir.join(cfg), &mut files); }
    }
    let targets = if target.target_paths.is_empty() { vec![".".to_string()] } else { target.target_paths.clone() };
    let mut seeds = Vec::new();
    for raw in targets {
        if let Some(sub) = raw.strip_suffix("/...") {
            let prefix = rel_dir_prefix(ws_root, &resolve_rel(cwd, sub.trim_start_matches("./")));
            for rel in graph.manifest_mtime_sizes().keys() {
                if matches_prefix(rel, &prefix) && has_any_ext(rel, &["go"]) { seeds.push(rel.clone()); }
            }
        } else {
            let dir = resolve_rel(cwd, raw.trim_start_matches("./"));
            if dir.is_dir() {
                if let Ok(rd) = std::fs::read_dir(&dir) {
                    for entry in rd.flatten() {
                        let p = entry.path();
                        if p.extension().and_then(|e| e.to_str()) == Some("go") {
                            if let Some(rel) = to_rel_path(ws_root, &p) { seeds.push(rel); }
                        }
                    }
                }
            } else if let Some(rel) = to_rel_path(ws_root, &dir) { seeds.push(rel); }
        }
    }
    bfs_forward_graph(graph, &seeds, &mut files);
    files
}

fn bfs_forward_graph(graph: &CodeGraph, seeds: &[String], out: &mut HashSet<String>) {
    let (mut visited, mut queue) = (HashSet::new(), VecDeque::new());
    for seed in seeds {
        let norm = seed.replace('\\', "/");
        if visited.insert(norm.clone()) {
            out.insert(norm.clone());
            queue.push_back((norm, 0usize));
        }
    }
    while let Some((rel, depth)) = queue.pop_front() {
        if depth >= MAX_BFS_DEPTH || visited.len() >= MAX_BFS_FILES { continue; }
        for sym in graph.file_symbols(&rel) {
            for nbr in graph.neighbors_1hop(sym.sym_id, NEIGHBOR_LIMIT) {
                if nbr.direction != "out" || !matches!(nbr.edge_kind.as_str(),
                    "imports" | "calls" | "implements" | "inherits" | "type_ref")
                { continue; }
                let next = nbr.rel_path.replace('\\', "/");
                if visited.len() >= MAX_BFS_FILES { break; }
                if visited.insert(next.clone()) {
                    out.insert(next.clone());
                    queue.push_back((next, depth + 1));
                }
            }
        }
    }
}

fn find_upward(start: &Path, stop_at: &Path, file_name: &str) -> Option<PathBuf> {
    let mut cur = start;
    loop {
        let cand = cur.join(file_name);
        if cand.is_file() { return Some(cand); }
        if cur == stop_at { return None; }
        cur = cur.parent()?;
    }
}

fn parse_cargo_package_name(toml: &str) -> Option<String> {
    let mut section = String::new();
    for line in toml.lines() {
        let t = line.split('#').next().unwrap_or("").trim();
        if t.starts_with('[') && t.ends_with(']') { section = t[1..t.len() - 1].trim().to_string(); continue; }
        if section == "package" {
            if let Some(val) = t.strip_prefix("name").and_then(|r| r.trim_start().strip_prefix('=')) {
                return extract_toml_string(val);
            }
        }
    }
    None
}

fn parse_cargo_workspace_members(manifest_dir: &Path, toml: &str) -> Vec<PathBuf> {
    let (mut section, mut in_members, mut buf) = (String::new(), false, String::new());
    for line in toml.lines() {
        let t = line.split('#').next().unwrap_or("").trim();
        if t.starts_with('[') && t.ends_with(']') {
            section = t[1..t.len() - 1].trim().to_string(); in_members = false; continue;
        }
        if section != "workspace" { continue; }
        if !in_members {
            if let Some(val) = t.strip_prefix("members").and_then(|r| r.trim_start().strip_prefix('=')) {
                buf.push_str(val);
                if val.contains(']') { break; }
                in_members = true;
            }
        } else {
            buf.push_str(t);
            if t.contains(']') { break; }
        }
    }
    let mut dirs = Vec::new();
    for item in extract_toml_string_array(&buf) {
        if let Some(prefix) = item.strip_suffix("/*") {
            if let Ok(rd) = std::fs::read_dir(manifest_dir.join(prefix)) {
                for e in rd.flatten() {
                    let p = e.path();
                    if p.is_dir() && p.join("Cargo.toml").is_file() { dirs.push(p); }
                }
            }
        } else {
            let p = manifest_dir.join(item);
            if p.is_dir() { dirs.push(p); }
        }
    }
    dirs
}

fn extract_toml_path_key(line: &str) -> Option<&str> {
    let bytes = line.as_bytes();
    let mut i = 0usize;
    while let Some(pos) = line[i..].find("path") {
        let abs = i + pos;
        let before_ok = abs == 0
            || matches!(bytes[abs - 1], b' ' | b'\t' | b'{' | b',' | b'.');
        let after = abs + 4;
        if before_ok {
            if let Some(val) = line[after..].trim_start().strip_prefix('=') {
                return Some(val);
            }
        }
        i = after;
    }
    None
}

fn parse_cargo_path_deps(crate_dir: &Path, toml: &str, workspace_only: bool) -> Vec<(Option<String>, PathBuf)> {
    let (mut section, mut deps) = (String::new(), Vec::new());
    for line in toml.lines() {
        let t = line.split('#').next().unwrap_or("").trim();
        if t.starts_with('[') && t.ends_with(']') { section = t[1..t.len() - 1].trim().to_string(); continue; }
        let ok = if workspace_only {
            section == "workspace.dependencies" || section.starts_with("workspace.dependencies.")
        } else { is_cargo_dep_section(&section) };
        if !ok { continue; }
        if let Some(val) = extract_toml_path_key(t) {
            if let Some(rel) = extract_toml_string(val) {
                let c = crate_dir.join(rel);
                if c.is_dir() {
                    let dep_key = t.split_once('=').map(|(lhs, _)| lhs.trim()).and_then(|lhs| {
                        let clean = lhs.trim_end_matches(".path").trim();
                        if !clean.is_empty() && clean != "path" { Some(clean.to_string()) }
                        else { section.rsplit('.').next().map(str::to_string) }
                    });
                    deps.push((dep_key, c));
                }
            }
        }
    }
    deps
}

fn parse_cargo_workspace_dep_names(toml: &str) -> Vec<String> {
    let (mut section, mut names) = (String::new(), Vec::new());
    for line in toml.lines() {
        let t = line.split('#').next().unwrap_or("").trim();
        if t.starts_with('[') && t.ends_with(']') { section = t[1..t.len() - 1].trim().to_string(); continue; }
        if !is_cargo_dep_section(&section) || !(t.contains("workspace") && t.contains("true")) { continue; }
        if let Some((lhs, _)) = t.split_once('=') {
            let key = lhs.trim().trim_end_matches(".workspace").trim();
            if !key.is_empty() && key != "workspace" { names.push(key.to_string()); }
            else if let Some(rest) = section.rsplit('.').next() { names.push(rest.to_string()); }
        }
    }
    names
}

fn is_cargo_dep_section(section: &str) -> bool {
    matches!(section, "dependencies" | "dev-dependencies" | "build-dependencies")
        || section.starts_with("dependencies.")
        || section.starts_with("dev-dependencies.")
        || section.starts_with("build-dependencies.")
        || (section.starts_with("target.")
            && (section.ends_with(".dependencies")
                || section.ends_with(".dev-dependencies")
                || section.ends_with(".build-dependencies")))
}

fn extract_toml_string(raw: &str) -> Option<String> {
    let t = raw.trim_start();
    let q = t.chars().next().filter(|c| *c == '"' || *c == '\'')?;
    let rest = &t[1..];
    Some(rest[..rest.find(q)?].to_string())
}

fn extract_toml_string_array(raw: &str) -> Vec<String> {
    let (mut out, mut rest) = (Vec::new(), raw);
    while let Some(s) = rest.find(['"', '\'']) {
        let q = rest[s..].chars().next().unwrap_or('"');
        let inner = &rest[s + 1..];
        let Some(e) = inner.find(q) else { break; };
        out.push(inner[..e].to_string());
        rest = &inner[e + 1..];
    }
    out
}

fn add_dir_files_with_ext(ws_root: &Path, dir: &Path, exts: &[&str], out: &mut HashSet<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return; };
    for entry in rd.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if matches!(entry.file_name().to_string_lossy().as_ref(), "target" | ".git" | "node_modules" | "dist") { continue; }
            add_dir_files_with_ext(ws_root, &p, exts, out);
        } else if p.extension().and_then(|e| e.to_str()).map(|e| exts.iter().any(|a| a.eq_ignore_ascii_case(e))).unwrap_or(false) {
            if let Some(rel) = to_rel_path(ws_root, &p) { out.insert(rel); }
        }
    }
}

fn add_matching_configs(ws_root: &Path, dir: &Path, prefix: &str, suffix: &str, out: &mut HashSet<String>) {
    let Ok(rd) = std::fs::read_dir(dir) else { return; };
    for entry in rd.flatten() {
        let p = entry.path();
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if p.is_file() && name.starts_with(prefix) && name.ends_with(suffix) {
            if let Some(rel) = to_rel_path(ws_root, &p) { out.insert(rel); }
        }
    }
}

fn add_if_exists(ws_root: &Path, path: &Path, out: &mut HashSet<String>) {
    if path.is_file() { if let Some(rel) = to_rel_path(ws_root, path) { out.insert(rel); } }
}

fn to_rel_path(ws_root: &Path, path: &Path) -> Option<String> {
    let canon = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    let root = ws_root.canonicalize().unwrap_or_else(|_| ws_root.to_path_buf());
    let s = canon.strip_prefix(&root).ok()?.to_string_lossy().replace('\\', "/");
    (!s.is_empty()).then_some(s)
}

fn rel_dir_prefix(ws_root: &Path, dir: &Path) -> String {
    to_rel_path(ws_root, dir).map(|s| format!("{}/", s.trim_end_matches('/'))).unwrap_or_default()
}

fn matches_prefix(rel: &str, prefix: &str) -> bool { prefix.is_empty() || rel.starts_with(prefix) }

fn has_any_ext(rel: &str, exts: &[&str]) -> bool {
    let lower = rel.to_ascii_lowercase();
    exts.iter().any(|e| lower.ends_with(&format!(".{e}")))
}

fn read_bytes_cached(abs: &Path) -> Option<Vec<u8>> {
    if let Ok(arc) = workspace_cache::global().read_file_cached(abs) { return Some((*arc).clone()); }
    std::fs::read(abs).ok()
}

fn read_text_cached(abs: &Path) -> Option<String> { String::from_utf8(read_bytes_cached(abs)?).ok() }

#[cfg(test)]
#[path = "hermetic_slot_tests.rs"]
mod hermetic_slot_tests;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::graph_pool::ENV_GRAPH_CACHE_DIR;

    struct TestEnvGuard { _tmp: tempfile::TempDir, prev: Option<String> }
    impl TestEnvGuard {
        fn new() -> Self {
            let tmp = tempfile::tempdir().unwrap();
            let prev = std::env::var(ENV_GRAPH_CACHE_DIR).ok();
            std::env::set_var(ENV_GRAPH_CACHE_DIR, tmp.path());
            Self { _tmp: tmp, prev }
        }
    }
    impl Drop for TestEnvGuard {
        fn drop(&mut self) {
            match self.prev.take() {
                Some(v) => std::env::set_var(ENV_GRAPH_CACHE_DIR, v),
                None => std::env::remove_var(ENV_GRAPH_CACHE_DIR),
            }
        }
    }

    #[test]
    fn rejects_unsafe_non_hermetic_and_mutating_commands() {
        let cwd = Path::new(".");
        for bad in [
            "cargo test | cat", "cargo test && echo ok", "cargo test; ls",
            "cargo test > out.txt", "cargo test < in.txt", "cargo test $(whoami)",
            "cargo test -- --nocapture", "cargo check --fresh", "vitest",
            "npx vitest --watch", "npx vitest run -w", "tsc", "cargo build",
            "cargo fmt", "npm install", "git status",
            "powershell -Command \"cargo test && echo hi\"",
        ] {
            assert!(parse_hermetic_check_target(cwd, bad).is_none(), "expected None for {bad:?}");
        }
        let w = parse_hermetic_check_target(cwd, r#"powershell -NoProfile -Command "cargo check -p kite-ctx""#).unwrap();
        assert_eq!(w.ecosystem, CheckEcosystem::RustCargo);
        assert_eq!(w.package_filter.as_deref(), Some("kite-ctx"));
    }

    #[test]
    fn rust_cargo_closure_tracks_path_deps_and_ignores_unrelated_crate() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        for d in ["crates/app/src", "crates/libdep/src", "crates/unrelated/src"] {
            std::fs::create_dir_all(ws.path().join(d)).unwrap();
        }
        std::fs::write(ws.path().join("Cargo.toml"), "[workspace]\nmembers = [\"crates/*\"]\n").unwrap();
        std::fs::write(ws.path().join("crates/app/Cargo.toml"), "[package]\nname = \"app\"\nversion = \"0.1.0\"\n[dependencies]\nlibdep = { path = \"../libdep\" }\n").unwrap();
        std::fs::write(ws.path().join("crates/app/src/lib.rs"), "pub fn run() { libdep::help(); }\n").unwrap();
        std::fs::write(ws.path().join("crates/libdep/Cargo.toml"), "[package]\nname = \"libdep\"\nversion = \"0.1.0\"\n").unwrap();
        std::fs::write(ws.path().join("crates/libdep/src/lib.rs"), "pub fn help() -> i32 { 1 }\n").unwrap();
        std::fs::write(ws.path().join("crates/unrelated/Cargo.toml"), "[package]\nname = \"unrelated\"\nversion = \"0.1.0\"\n").unwrap();
        std::fs::write(ws.path().join("crates/unrelated/src/lib.rs"), "pub fn other() {}\n").unwrap();
        std::fs::write(ws.path().join("README.md"), "hello\n").unwrap();

        let pool = GraphPool::new(2);
        let c1 = compute_hermetic_closure(&pool, ws.path(), "cargo check -p app").unwrap();
        std::fs::write(ws.path().join("README.md"), "changed\n").unwrap();
        std::fs::write(ws.path().join("crates/unrelated/src/lib.rs"), "pub fn other() { let _ = 2; }\n").unwrap();
        assert_eq!(c1.fingerprint, compute_hermetic_closure(&pool, ws.path(), "cargo check -p app").unwrap().fingerprint);

        std::fs::write(ws.path().join("crates/libdep/src/lib.rs"), "pub fn help() -> i32 { 99 }\n").unwrap();
        let c3 = compute_hermetic_closure(&pool, ws.path(), "cargo check -p app").unwrap();
        assert_ne!(c1.fingerprint, c3.fingerprint);

        std::fs::write(ws.path().join("crates/app/Cargo.toml"), "[package]\nname = \"app\"\nversion = \"0.2.0\"\n[dependencies]\nlibdep = { path = \"../libdep\" }\n").unwrap();
        assert_ne!(c3.fingerprint, compute_hermetic_closure(&pool, ws.path(), "cargo check -p app").unwrap().fingerprint);
    }

    #[test]
    fn vitest_closure_follows_2hop_imports_and_ignores_unrelated() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(ws.path().join("src")).unwrap();
        std::fs::write(ws.path().join("package.json"), "{\"name\":\"demo\"}\n").unwrap();
        std::fs::write(ws.path().join("src/leaf.ts"), "export function leaf(): number { return 1; }\n").unwrap();
        std::fs::write(ws.path().join("src/mid.ts"), "import { leaf } from './leaf';\nexport function mid(): number { return leaf() + 1; }\n").unwrap();
        std::fs::write(ws.path().join("src/mid.test.ts"), "import { mid } from './mid';\nexport const res = mid();\n").unwrap();
        std::fs::write(ws.path().join("src/unrelated.ts"), "export const x = 42;\n").unwrap();

        let pool = GraphPool::new(2);
        let cmd = "npx vitest run src/mid.test.ts";
        let c1 = compute_hermetic_closure(&pool, ws.path(), cmd).unwrap();
        std::fs::write(ws.path().join("src/unrelated.ts"), "export const x = 100;\n").unwrap();
        assert_eq!(c1.fingerprint, compute_hermetic_closure(&pool, ws.path(), cmd).unwrap().fingerprint);

        std::fs::write(ws.path().join("src/leaf.ts"), "export function leaf(): number { return 7; }\n").unwrap();
        let _ = pool.notify_file_changed(ws.path(), "src/leaf.ts");
        let c3 = compute_hermetic_closure(&pool, ws.path(), cmd).unwrap();
        assert_ne!(c1.fingerprint, c3.fingerprint);

        std::fs::write(ws.path().join("package.json"), "{\"name\":\"demo\",\"version\":\"2\"}\n").unwrap();
        assert_ne!(c3.fingerprint, compute_hermetic_closure(&pool, ws.path(), cmd).unwrap().fingerprint);
    }

    #[test]
    fn tsc_pytest_and_go_closures_and_config_invalidation() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(ws.path().join("pkg")).unwrap();
        std::fs::write(ws.path().join("tsconfig.json"), "{\"compilerOptions\":{}}\n").unwrap();
        std::fs::write(ws.path().join("package.json"), "{\"name\":\"t\"}\n").unwrap();
        std::fs::write(ws.path().join("index.ts"), "export const a = 1;\n").unwrap();
        std::fs::write(ws.path().join("README.md"), "hi\n").unwrap();
        std::fs::write(ws.path().join("pyproject.toml"), "[project]\nname='p'\n").unwrap();
        std::fs::write(ws.path().join("test_a.py"), "def test_ok():\n    assert True\n").unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/demo\n\ngo 1.22\n").unwrap();
        std::fs::write(ws.path().join("pkg/a.go"), "package pkg\nfunc Add() int { return 1 }\n").unwrap();

        let pool = GraphPool::new(2);
        let t1 = compute_hermetic_closure(&pool, ws.path(), "npx tsc --noEmit").unwrap();
        std::fs::write(ws.path().join("README.md"), "changed\n").unwrap();
        assert_eq!(t1.fingerprint, compute_hermetic_closure(&pool, ws.path(), "npx tsc --noEmit").unwrap().fingerprint);
        std::fs::write(ws.path().join("tsconfig.json"), "{\"compilerOptions\":{\"strict\":true}}\n").unwrap();
        assert_ne!(t1.fingerprint, compute_hermetic_closure(&pool, ws.path(), "npx tsc --noEmit").unwrap().fingerprint);

        let p1 = compute_hermetic_closure(&pool, ws.path(), "pytest test_a.py").unwrap();
        std::fs::write(ws.path().join("pyproject.toml"), "[project]\nname='p2'\n").unwrap();
        assert_ne!(p1.fingerprint, compute_hermetic_closure(&pool, ws.path(), "pytest test_a.py").unwrap().fingerprint);

        let g1 = compute_hermetic_closure(&pool, ws.path(), "go test ./pkg").unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/demo\n\ngo 1.23\n").unwrap();
        assert_ne!(g1.fingerprint, compute_hermetic_closure(&pool, ws.path(), "go test ./pkg").unwrap().fingerprint);
    }

    #[test]
    fn cache_persists_across_fresh_context_engines_after_ram_clear() {
        let tmp = tempfile::tempdir().unwrap();
        let db_path = tmp.path().join("ctx.db");
        let cache = HermeticCheckCache::new(16);
        let entry = build_hermetic_entry(0, false, 12, 128, "ok".to_string(), None, "shadow_verify", 5);
        {
            let eng1 = ContextEngine::open(&db_path).unwrap();
            cache.put(Some(&eng1), "/ws", "hermetic_v1:abc", "cargo check -p app", &entry);
        }
        cache.clear_ram();
        let eng2 = ContextEngine::open(&db_path).unwrap();
        let hit = cache.get(Some(&eng2), "/ws", "hermetic_v1:abc", "cargo check -p app")
            .expect("expected ctx.db persistence hit");
        assert_eq!(hit, entry);
        let stats = cache.stats();
        assert_eq!((stats.hits, stats.shadow_hits, stats.stores), (1, 1, 1));
    }
}
