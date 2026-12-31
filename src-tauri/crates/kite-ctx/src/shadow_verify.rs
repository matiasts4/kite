//! Cancelable speculative shadow verification during LLM think time.

use std::collections::{HashMap, VecDeque};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::graph_pool::GraphPool;
use crate::hermetic::{
    build_hermetic_entry, compute_hermetic_closure, global_hermetic_cache, CheckEcosystem,
};
use crate::shared_ctx::{
    canonical_git_workspace_root, canonical_json_string, canonical_workspace_root,
};
use crate::store::now_unix_secs;
use crate::tools::run_checks::{
    acquire_workspace_heavy_check_lock, try_parse_direct_allowlisted_exec,
};
use crate::ContextEngine;

/// Environment variable that disables background shadow verification.
pub const ENV_NO_SHADOW: &str = "KITE_CTX_NO_SHADOW";

const SHADOW_DEFAULT_MAX_BYTES: usize = 8_800;
const SHADOW_DEBOUNCE_SLICE_MS: u64 = 10;
const SHADOW_POLL_SLICE_MS: u64 = 20;
const MAX_DIAGNOSTIC_LINE_CHARS: usize = 180;
const MAX_DIAGNOSTIC_LINES: usize = 3;
const MAX_CAPTURED_OUTPUT_BYTES: usize = 256 * 1024;
const DIAGNOSTIC_SIGNALS: &[&str] = &[
    "error[", "error:", "error ts", " ts", "fail", "failed",
    "panicked at", "assertionerror", "cannot find", "mismatched types", "--- fail",
];

/// Returns `true` when `KITE_CTX_NO_SHADOW` is set to a truthy value (`1|true|yes|on`).
pub fn is_shadow_disabled() -> bool {
    std::env::var(ENV_NO_SHADOW)
        .map(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes" | "on"))
        .unwrap_or(false)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShadowConfig {
    pub enabled: bool,
    pub debounce_ms: u64,
    pub lock_wait_ms: u64,
    pub command_timeout_secs: u64,
    pub max_pending_diagnostics: usize,
}

impl Default for ShadowConfig {
    fn default() -> Self {
        Self {
            enabled: !is_shadow_disabled(),
            debounce_ms: 150,
            lock_wait_ms: 50,
            command_timeout_secs: 45,
            max_pending_diagnostics: 16,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShadowPlan {
    pub workspace_root: String,
    #[serde(default)]
    pub eval_root: String,
    pub changed_rel_path: String,
    pub command: String,
    pub closure_fingerprint: String,
    pub ecosystem: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ShadowDiagnostic {
    pub workspace_root: String,
    pub closure_fingerprint: String,
    pub command: String,
    pub exit_code: i32,
    pub lines: Vec<String>,
    pub formatted: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ShadowVerifierStats {
    pub enabled: bool,
    pub scheduled: u64,
    pub cancelled: u64,
    pub completed: u64,
    pub cache_writes: u64,
    pub failures: u64,
    pub lock_deferred: u64,
    pub diagnostics_pending: usize,
    pub diagnostics_delivered: u64,
}

#[derive(Debug, Clone)]
pub struct ShadowCommandOutput {
    pub exit_code: i32,
    pub timed_out: bool,
    pub cancelled: bool,
    pub elapsed_ms: u64,
    pub stdout: String,
    pub stderr: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ShadowRunOutcome {
    Cancelled, AlreadyCached, LockDeferred, StaleClosure,
    TimedOut, FailedToSpawn, Completed { exit_code: i32 },
}

struct InflightSlot {
    generation: u64,
    cancel: Arc<AtomicBool>,
}

struct ShadowInner {
    pool: Arc<GraphPool>,
    config: ShadowConfig,
    inflight: Mutex<HashMap<(String, String), InflightSlot>>,
    diagnostics: Mutex<VecDeque<ShadowDiagnostic>>,
    scheduled: AtomicU64,
    cancelled: AtomicU64,
    completed: AtomicU64,
    cache_writes: AtomicU64,
    failures: AtomicU64,
    lock_deferred: AtomicU64,
    diagnostics_delivered: AtomicU64,
}

/// Background cancelable shadow verifier backed by `GraphPool` and the hermetic check cache.
#[derive(Clone)]
pub struct ShadowVerifier {
    inner: Arc<ShadowInner>,
}

impl ShadowVerifier {
    pub fn new(pool: Arc<GraphPool>, config: ShadowConfig) -> Self {
        Self {
            inner: Arc::new(ShadowInner {
                pool,
                config,
                inflight: Mutex::new(HashMap::new()),
                diagnostics: Mutex::new(VecDeque::new()),
                scheduled: AtomicU64::new(0),
                cancelled: AtomicU64::new(0),
                completed: AtomicU64::new(0),
                cache_writes: AtomicU64::new(0),
                failures: AtomicU64::new(0),
                lock_deferred: AtomicU64::new(0),
                diagnostics_delivered: AtomicU64::new(0),
            }),
        }
    }

    /// Notify the verifier about an edited workspace-relative file and schedule its
    /// minimal read-only shadow check on a background thread.
    pub fn notify_edit(
        &self,
        engine: Option<ContextEngine>,
        ws_root: &Path,
        changed_rel_path: &str,
    ) -> Option<ShadowPlan> {
        if !self.inner.config.enabled || is_shadow_disabled() {
            return None;
        }
        if !crate::governor::global_verification_governor().allow_shadow_verify() {
            self.inner.lock_deferred.fetch_add(1, Ordering::Relaxed);
            return None;
        }
        let _ = self.inner.pool.notify_file_changed(ws_root, changed_rel_path);
        let plan = plan_minimal_shadow_check(&self.inner.pool, ws_root, changed_rel_path)?;
        let (generation, cancel) = self.register_inflight(&plan);
        let verifier = self.clone();
        let plan_bg = plan.clone();
        let _ = std::thread::Builder::new()
            .name("kite-shadow-verify".to_string())
            .spawn(move || {
                let _ = verifier.execute_plan_with_runner(
                    engine.as_ref(), &plan_bg, &cancel, false, execute_cancelable_command,
                );
                verifier.clear_inflight_if_current(&plan_bg, generation);
            });
        Some(plan)
    }

    /// Drain pending failure diagnostics for `ws_root`, dropping stale entries whose
    /// current closure fingerprint no longer matches disk (already fixed).
    pub fn drain_diagnostics(&self, ws_root: &Path) -> Vec<ShadowDiagnostic> {
        let eval_root = crate::hermetic::resolve_eval_root(ws_root);
        let canonical = resolve_workspace_path(&eval_root);
        let ws_key = canonical_workspace_root(&canonical);
        let drained: Vec<ShadowDiagnostic> = {
            let mut q = self.inner.diagnostics.lock();
            let (mut matching, mut keep) = (Vec::new(), VecDeque::with_capacity(q.len()));
            while let Some(diag) = q.pop_front() {
                if diag.workspace_root == ws_key { matching.push(diag); } else { keep.push_back(diag); }
            }
            *q = keep;
            matching
        };
        let surviving: Vec<ShadowDiagnostic> = drained
            .into_iter()
            .filter(|diag| {
                compute_hermetic_closure(&self.inner.pool, &eval_root, &diag.command)
                    .map(|c| c.fingerprint == diag.closure_fingerprint)
                    .unwrap_or(false)
            })
            .collect();
        if !surviving.is_empty() {
            self.inner.diagnostics_delivered.fetch_add(surviving.len() as u64, Ordering::Relaxed);
        }
        surviving
    }

    pub fn status(&self) -> ShadowVerifierStats {
        ShadowVerifierStats {
            enabled: self.inner.config.enabled && !is_shadow_disabled(),
            scheduled: self.inner.scheduled.load(Ordering::Relaxed),
            cancelled: self.inner.cancelled.load(Ordering::Relaxed),
            completed: self.inner.completed.load(Ordering::Relaxed),
            cache_writes: self.inner.cache_writes.load(Ordering::Relaxed),
            failures: self.inner.failures.load(Ordering::Relaxed),
            lock_deferred: self.inner.lock_deferred.load(Ordering::Relaxed),
            diagnostics_pending: self.inner.diagnostics.lock().len(),
            diagnostics_delivered: self.inner.diagnostics_delivered.load(Ordering::Relaxed),
        }
    }

    fn inflight_key(plan: &ShadowPlan) -> (String, String) {
        let scope = if plan.eval_root.is_empty() { &plan.workspace_root } else { &plan.eval_root };
        (scope.clone(), plan.command.clone())
    }

    fn register_inflight(&self, plan: &ShadowPlan) -> (u64, Arc<AtomicBool>) {
        let key = Self::inflight_key(plan);
        let new_cancel = Arc::new(AtomicBool::new(false));
        let mut inflight = self.inner.inflight.lock();
        let next_gen = if let Some(prev) = inflight.get(&key) {
            prev.cancel.store(true, Ordering::Release);
            self.inner.cancelled.fetch_add(1, Ordering::Relaxed);
            prev.generation + 1
        } else {
            1
        };
        inflight.insert(key, InflightSlot { generation: next_gen, cancel: Arc::clone(&new_cancel) });
        self.inner.scheduled.fetch_add(1, Ordering::Relaxed);
        (next_gen, new_cancel)
    }

    fn clear_inflight_if_current(&self, plan: &ShadowPlan, generation: u64) {
        let key = Self::inflight_key(plan);
        let mut inflight = self.inner.inflight.lock();
        if inflight.get(&key).map(|s| s.generation == generation).unwrap_or(false) {
            inflight.remove(&key);
        }
    }

    fn execute_plan_with_runner<F>(
        &self,
        engine: Option<&ContextEngine>,
        plan: &ShadowPlan,
        cancel: &Arc<AtomicBool>,
        skip_debounce: bool,
        runner: F,
    ) -> ShadowRunOutcome
    where
        F: FnOnce(&Path, &str, &Arc<AtomicBool>, Duration) -> Option<ShadowCommandOutput>,
    {
        if (!skip_debounce && !sleep_debounce_cancelable(self.inner.config.debounce_ms, cancel))
            || cancel.load(Ordering::Acquire)
        {
            return ShadowRunOutcome::Cancelled;
        }
        let canonical_args = shadow_canonical_args(&plan.command);
        if global_hermetic_cache()
            .get(engine, &plan.workspace_root, &plan.closure_fingerprint, &canonical_args)
            .is_some()
        {
            return ShadowRunOutcome::AlreadyCached;
        }
        let eval_path = if plan.eval_root.is_empty() {
            PathBuf::from(&plan.workspace_root)
        } else {
            PathBuf::from(&plan.eval_root)
        };
        let lock_wait = Duration::from_millis(self.inner.config.lock_wait_ms);
        let _heavy_guard = match acquire_workspace_heavy_check_lock(&eval_path, &plan.command, lock_wait) {
            Some(guard) if guard.lock_path().is_none() => {
                self.inner.lock_deferred.fetch_add(1, Ordering::Relaxed);
                return ShadowRunOutcome::LockDeferred;
            }
            other => other,
        };
        if cancel.load(Ordering::Acquire) { return ShadowRunOutcome::Cancelled; }

        let timeout = Duration::from_secs(self.inner.config.command_timeout_secs.max(1));
        let Some(run) = runner(&eval_path, &plan.command, cancel, timeout) else {
            return ShadowRunOutcome::FailedToSpawn;
        };
        if run.cancelled || cancel.load(Ordering::Acquire) { return ShadowRunOutcome::Cancelled; }
        if run.timed_out { return ShadowRunOutcome::TimedOut; }

        // Re-verify closure fingerprint on disk before caching or emitting diagnostics.
        let Some(fresh) = compute_hermetic_closure(&self.inner.pool, &eval_path, &plan.command) else {
            return ShadowRunOutcome::StaleClosure;
        };
        if fresh.fingerprint != plan.closure_fingerprint {
            return ShadowRunOutcome::StaleClosure;
        }

        let combined = combine_streams(&run.stdout, &run.stderr);
        let entry = build_hermetic_entry(
            run.exit_code, false, run.elapsed_ms, combined.len(),
            combined, None, "shadow_verify", fresh.file_count,
        );
        global_hermetic_cache().put(engine, &plan.workspace_root, &plan.closure_fingerprint, &canonical_args, &entry);
        self.inner.cache_writes.fetch_add(1, Ordering::Relaxed);
        self.inner.completed.fetch_add(1, Ordering::Relaxed);

        if run.exit_code != 0 {
            let lines = format_compact_shadow_diagnostic(&plan.command, run.exit_code, &run.stdout, &run.stderr);
            let formatted = lines.join("\n");
            self.push_diagnostic(ShadowDiagnostic {
                workspace_root: plan.workspace_root.clone(),
                closure_fingerprint: plan.closure_fingerprint.clone(),
                command: plan.command.clone(),
                exit_code: run.exit_code,
                lines,
                formatted,
                created_at: now_unix_secs(),
            });
            self.inner.failures.fetch_add(1, Ordering::Relaxed);
        } else {
            let mut q = self.inner.diagnostics.lock();
            q.retain(|d| !(d.workspace_root == plan.workspace_root && d.command == plan.command));
        }
        ShadowRunOutcome::Completed { exit_code: run.exit_code }
    }

    fn push_diagnostic(&self, diag: ShadowDiagnostic) {
        let cap = self.inner.config.max_pending_diagnostics.max(1);
        let mut q = self.inner.diagnostics.lock();
        q.retain(|d| !(d.workspace_root == diag.workspace_root && d.command == diag.command));
        while q.len() >= cap { q.pop_front(); }
        q.push_back(diag);
    }
}

/// Plan the single minimal read-only check command for `changed_rel_path` in `ws_root`,
/// double-verified by [`compute_hermetic_closure`].
pub fn plan_minimal_shadow_check(
    pool: &GraphPool,
    ws_root: &Path,
    changed_rel_path: &str,
) -> Option<ShadowPlan> {
    let norm_rel = normalize_rel_path(changed_rel_path);
    if norm_rel.is_empty() { return None; }
    let eval_root = crate::hermetic::resolve_eval_root(ws_root);
    let cache_root = resolve_workspace_path(&eval_root);
    let ext = Path::new(&norm_rel).extension().and_then(|e| e.to_str())?.to_ascii_lowercase();
    let command = match ext.as_str() {
        "rs" => plan_rust_check(&eval_root, &norm_rel)?,
        "ts" | "tsx" | "js" | "jsx" => plan_js_ts_check(pool, &eval_root, &norm_rel)?,
        "py" => plan_python_check(pool, &eval_root, &norm_rel)?,
        "go" => plan_go_check(&norm_rel),
        _ => return None,
    };
    let closure = compute_hermetic_closure(pool, &eval_root, &command)?;
    Some(ShadowPlan {
        workspace_root: canonical_workspace_root(&cache_root),
        eval_root: canonical_workspace_root(&eval_root),
        changed_rel_path: norm_rel,
        command,
        closure_fingerprint: closure.fingerprint,
        ecosystem: ecosystem_label(closure.ecosystem).to_string(),
    })
}

/// Format a failing shadow verification result into strictly `1..=3` high-signal lines.
pub fn format_compact_shadow_diagnostic(
    command: &str,
    exit_code: i32,
    stdout: &str,
    stderr: &str,
) -> Vec<String> {
    let mut lines = Vec::with_capacity(MAX_DIAGNOSTIC_LINES);
    lines.push(format!("[shadow-verify FAIL] {command} (exit {exit_code})"));
    let mut fallback = Vec::new();
    for raw in stderr.lines().chain(stdout.lines()) {
        let trimmed = raw.trim();
        if trimmed.is_empty() { continue; }
        let lower = trimmed.to_ascii_lowercase();
        let capped = truncate_chars(trimmed, MAX_DIAGNOSTIC_LINE_CHARS);
        if DIAGNOSTIC_SIGNALS.iter().any(|pat| lower.contains(pat)) {
            if !lines.iter().any(|e| e == &capped) {
                lines.push(capped);
                if lines.len() >= MAX_DIAGNOSTIC_LINES { return lines; }
            }
        } else if fallback.len() < 2 && !fallback.iter().any(|e| e == &capped) {
            fallback.push(capped);
        }
    }
    for line in fallback {
        if lines.len() >= MAX_DIAGNOSTIC_LINES { break; }
        if !lines.iter().any(|e| e == &line) { lines.push(line); }
    }
    lines
}

/// Canonical JSON args matching `tools::run_checks` cache lookup keys.
pub fn shadow_canonical_args(command: &str) -> String {
    canonical_json_string(&serde_json::json!({
        "command": command,
        "cwd": ".",
        "output_mode": "compact",
        "max_bytes": SHADOW_DEFAULT_MAX_BYTES,
    }))
}

fn plan_rust_check(ws_root: &Path, norm_rel: &str) -> Option<String> {
    let start_dir = ws_root.join(norm_rel).parent()?.to_path_buf();
    let crate_manifest = find_nearest_file_upward(&start_dir, ws_root, "Cargo.toml")?;
    let pkg_name = parse_cargo_package_name(&std::fs::read_to_string(&crate_manifest).ok()?)?;
    let crate_dir = crate_manifest.parent()?;
    let ws_manifest = crate_dir.parent().filter(|_| crate_dir != ws_root)
        .and_then(|parent| find_workspace_manifest_upward(parent, ws_root));
    if let Some(manifest) = ws_manifest {
        if manifest != ws_root.join("Cargo.toml") {
            let rel = manifest.strip_prefix(ws_root).ok()?.to_string_lossy().replace('\\', "/");
            return Some(format!("cargo check --manifest-path {rel} -p {pkg_name}"));
        }
    }
    Some(format!("cargo check -p {pkg_name}"))
}

fn plan_js_ts_check(pool: &GraphPool, ws_root: &Path, norm_rel: &str) -> Option<String> {
    let graph = pool.get_or_open(ws_root).ok()?;
    let test = graph.read().affected_tests(&[norm_rel.to_string()], 4).into_iter().find(|t| {
        let l = t.rel_path.to_ascii_lowercase();
        l.ends_with(".ts") || l.ends_with(".tsx") || l.ends_with(".js") || l.ends_with(".jsx")
    });
    if let Some(t) = test { return Some(format!("npx vitest run {}", normalize_rel_path(&t.rel_path))); }
    ws_root.join("tsconfig.json").is_file().then(|| "npx tsc --noEmit".to_string())
}

fn plan_python_check(pool: &GraphPool, ws_root: &Path, norm_rel: &str) -> Option<String> {
    let graph = pool.get_or_open(ws_root).ok()?;
    let test = graph.read().affected_tests(&[norm_rel.to_string()], 4).into_iter()
        .find(|t| t.rel_path.to_ascii_lowercase().ends_with(".py"))?;
    Some(format!("pytest -q {}", normalize_rel_path(&test.rel_path)))
}

fn plan_go_check(norm_rel: &str) -> String {
    match Path::new(norm_rel).parent().and_then(|p| p.to_str()) {
        Some(dir) if !dir.is_empty() && dir != "." => format!("go test ./{}", normalize_rel_path(dir)),
        _ => "go test .".to_string(),
    }
}

fn find_nearest_file_upward(start: &Path, stop_at: &Path, file_name: &str) -> Option<PathBuf> {
    let mut cur = start;
    loop {
        let cand = cur.join(file_name);
        if cand.is_file() { return Some(cand); }
        if cur == stop_at { return None; }
        cur = cur.parent()?;
    }
}

fn find_workspace_manifest_upward(start: &Path, stop_at: &Path) -> Option<PathBuf> {
    let mut cur = start;
    loop {
        let cand = cur.join("Cargo.toml");
        if cand.is_file() && std::fs::read_to_string(&cand).map(|t| t.contains("[workspace]")).unwrap_or(false) {
            return Some(cand);
        }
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
                let s = val.trim_start();
                let q = s.chars().next().filter(|c| *c == '"' || *c == '\'')?;
                return Some(s[1..1 + s[1..].find(q)?].to_string());
            }
        }
    }
    None
}

fn execute_cancelable_command(
    ws_path: &Path,
    command: &str,
    cancel: &Arc<AtomicBool>,
    timeout: Duration,
) -> Option<ShadowCommandOutput> {
    let mut cmd = if let Some((prog, args)) = try_parse_direct_allowlisted_exec(command) {
        let mut c = crate::hidden_command(prog);
        c.args(args);
        c
    } else {
        #[cfg(windows)]
        let c = { let mut x = crate::hidden_command("cmd"); x.args(["/C", command]); x };
        #[cfg(not(windows))]
        let c = { let mut x = crate::hidden_command("sh"); x.args(["-c", command]); x };
        c
    };
    let start = Instant::now();
    let mut child = cmd
        .current_dir(ws_path)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .ok()?;
    let stdout_h = child.stdout.take().map(spawn_bounded_reader);
    let stderr_h = child.stderr.take().map(spawn_bounded_reader);
    let (mut cancelled, mut timed_out, mut exit_code) = (false, false, -1);
    loop {
        if cancel.load(Ordering::Acquire) {
            cancelled = true;
            terminate_process_tree(&mut child);
            break;
        }
        if start.elapsed() >= timeout {
            timed_out = true;
            terminate_process_tree(&mut child);
            break;
        }
        match child.try_wait() {
            Ok(Some(status)) => { exit_code = status.code().unwrap_or(-1); break; }
            Ok(None) => std::thread::sleep(Duration::from_millis(SHADOW_POLL_SLICE_MS)),
            Err(_) => { terminate_process_tree(&mut child); break; }
        }
    }
    if cancelled || timed_out {
        return Some(ShadowCommandOutput {
            exit_code,
            timed_out,
            cancelled,
            elapsed_ms: start.elapsed().as_millis() as u64,
            stdout: String::new(),
            stderr: String::new(),
        });
    }
    Some(ShadowCommandOutput {
        exit_code,
        timed_out,
        cancelled,
        elapsed_ms: start.elapsed().as_millis() as u64,
        stdout: stdout_h.and_then(|h| h.join().ok()).unwrap_or_default(),
        stderr: stderr_h.and_then(|h| h.join().ok()).unwrap_or_default(),
    })
}

fn terminate_process_tree(child: &mut std::process::Child) {
    #[cfg(windows)]
    {
        let pid = child.id().to_string();
        let _ = crate::hidden_command("taskkill")
            .args(["/F", "/T", "/PID", &pid])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }
    let _ = child.kill();
    let _ = child.wait();
}

fn spawn_bounded_reader<R: Read + Send + 'static>(mut reader: R) -> std::thread::JoinHandle<String> {
    std::thread::spawn(move || {
        let (mut buf, mut chunk) = (Vec::new(), [0u8; 4096]);
        while buf.len() < MAX_CAPTURED_OUTPUT_BYTES {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => buf.extend_from_slice(&chunk[..n.min(MAX_CAPTURED_OUTPUT_BYTES - buf.len())]),
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    })
}

fn sleep_debounce_cancelable(debounce_ms: u64, cancel: &Arc<AtomicBool>) -> bool {
    let deadline = Instant::now() + Duration::from_millis(debounce_ms);
    while Instant::now() < deadline {
        if cancel.load(Ordering::Acquire) { return false; }
        let rem = deadline.saturating_duration_since(Instant::now());
        std::thread::sleep(rem.min(Duration::from_millis(SHADOW_DEBOUNCE_SLICE_MS)));
    }
    !cancel.load(Ordering::Acquire)
}

fn resolve_workspace_path(ws_root: &Path) -> PathBuf {
    let base = canonical_git_workspace_root(ws_root);
    let chosen = if base.exists() { base } else { ws_root.to_path_buf() };
    chosen.canonicalize().unwrap_or(chosen)
}

fn normalize_rel_path(raw: &str) -> String {
    raw.replace('\\', "/").trim().trim_start_matches("./").to_string()
}

fn ecosystem_label(eco: CheckEcosystem) -> &'static str {
    match eco {
        CheckEcosystem::RustCargo => "rust_cargo",
        CheckEcosystem::Vitest => "vitest",
        CheckEcosystem::TypeScriptTsc => "typescript_tsc",
        CheckEcosystem::Pytest => "pytest",
        CheckEcosystem::GoTest => "go_test",
    }
}

fn combine_streams(stdout: &str, stderr: &str) -> String {
    match (stdout.trim().is_empty(), stderr.trim().is_empty()) {
        (true, true) => String::new(),
        (false, true) => stdout.to_string(),
        (true, false) => stderr.to_string(),
        (false, false) => format!("{}\n{}", stdout.trim_end(), stderr.trim_end()),
    }
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let mut chars = input.chars();
    let out: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{}...", out.chars().take(max_chars.saturating_sub(3)).collect::<String>())
    } else {
        out
    }
}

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

    fn test_config() -> ShadowConfig {
        ShadowConfig { enabled: true, debounce_ms: 10, lock_wait_ms: 25, command_timeout_secs: 10, max_pending_diagnostics: 8 }
    }

    fn mock_out(exit_code: i32, stdout: &str, stderr: &str) -> Option<ShadowCommandOutput> {
        Some(ShadowCommandOutput { exit_code, timed_out: false, cancelled: false, elapsed_ms: 5, stdout: stdout.into(), stderr: stderr.into() })
    }

    #[test]
    fn plans_minimal_readonly_checks_across_ecosystems() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        let pool = Arc::new(GraphPool::new(2));

        std::fs::create_dir_all(ws.path().join("src-tauri/crates/demo/src")).unwrap();
        std::fs::write(ws.path().join("src-tauri/Cargo.toml"), "[workspace]\nmembers = [\"crates/*\"]\n").unwrap();
        std::fs::write(ws.path().join("src-tauri/crates/demo/Cargo.toml"), "[package]\nname = \"demo\"\nversion = \"0.1.0\"\n").unwrap();
        std::fs::write(ws.path().join("src-tauri/crates/demo/src/lib.rs"), "pub fn ok() -> i32 { 1 }\n").unwrap();
        let rs_plan = plan_minimal_shadow_check(&pool, ws.path(), "src-tauri/crates/demo/src/lib.rs").unwrap();
        assert_eq!(rs_plan.command, "cargo check --manifest-path src-tauri/Cargo.toml -p demo");
        assert_eq!(rs_plan.ecosystem, "rust_cargo");

        std::fs::create_dir_all(ws.path().join("web")).unwrap();
        std::fs::write(ws.path().join("tsconfig.json"), "{}").unwrap();
        std::fs::write(ws.path().join("web/math.ts"), "export const add = (a: number, b: number) => a + b;\n").unwrap();
        std::fs::write(ws.path().join("web/math.test.ts"), "import { add } from './math';\nadd(1, 2);\n").unwrap();
        std::fs::write(ws.path().join("web/orphan.ts"), "export const solo = 1;\n").unwrap();
        let _ = pool.get_or_open(ws.path()).unwrap();
        for f in ["web/math.ts", "web/math.test.ts", "web/orphan.ts"] { let _ = pool.notify_file_changed(ws.path(), f); }
        let ts_test_plan = plan_minimal_shadow_check(&pool, ws.path(), "web/math.ts").unwrap();
        assert_eq!(ts_test_plan.command, "npx vitest run web/math.test.ts");
        assert_eq!(ts_test_plan.ecosystem, "vitest");
        let ts_tsc_plan = plan_minimal_shadow_check(&pool, ws.path(), "web/orphan.ts").unwrap();
        assert_eq!(ts_tsc_plan.command, "npx tsc --noEmit");
        assert_eq!(ts_tsc_plan.ecosystem, "typescript_tsc");

        std::fs::create_dir_all(ws.path().join("py")).unwrap();
        std::fs::write(ws.path().join("py/calc.py"), "def mul(a, b):\n    return a * b\n").unwrap();
        std::fs::write(ws.path().join("py/test_calc.py"), "from calc import mul\n\ndef test_mul():\n    assert mul(2, 3) == 6\n").unwrap();
        for f in ["py/calc.py", "py/test_calc.py"] { let _ = pool.notify_file_changed(ws.path(), f); }
        let py_plan = plan_minimal_shadow_check(&pool, ws.path(), "py/calc.py").unwrap();
        assert_eq!(py_plan.command, "pytest -q py/test_calc.py");
        assert_eq!(py_plan.ecosystem, "pytest");

        std::fs::create_dir_all(ws.path().join("pkg/util")).unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/test\n").unwrap();
        std::fs::write(ws.path().join("pkg/util/util.go"), "package util\n").unwrap();
        let go_plan = plan_minimal_shadow_check(&pool, ws.path(), "pkg/util/util.go").unwrap();
        assert_eq!(go_plan.command, "go test ./pkg/util");
        assert_eq!(go_plan.ecosystem, "go_test");
    }

    #[test]
    fn shadow_verify_populates_hermetic_cache_for_zero_ms_hit() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/hit\n").unwrap();
        std::fs::write(ws.path().join("main.go"), "package main\n").unwrap();
        let pool = Arc::new(GraphPool::new(2));
        let verifier = ShadowVerifier::new(Arc::clone(&pool), test_config());
        let plan = plan_minimal_shadow_check(&pool, ws.path(), "main.go").unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let outcome = verifier.execute_plan_with_runner(None, &plan, &cancel, true, |_, _, _, _| mock_out(0, "ok .\n", ""));
        assert_eq!(outcome, ShadowRunOutcome::Completed { exit_code: 0 });
        let entry = global_hermetic_cache()
            .get(None, &plan.workspace_root, &plan.closure_fingerprint, &shadow_canonical_args(&plan.command))
            .expect("shadow result should populate hermetic cache");
        assert_eq!(entry.source, "shadow_verify");
        assert_eq!(entry.exit_code, 0);
        assert!(verifier.status().cache_writes >= 1);
    }

    #[test]
    fn rapid_second_edit_cancels_first_shadow_run() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/cancel\n").unwrap();
        std::fs::write(ws.path().join("a.go"), "package main\n// v1\n").unwrap();
        let pool = Arc::new(GraphPool::new(2));
        let verifier = ShadowVerifier::new(Arc::clone(&pool), test_config());
        let plan1 = plan_minimal_shadow_check(&pool, ws.path(), "a.go").unwrap();
        let (_, cancel1) = verifier.register_inflight(&plan1);
        std::fs::write(ws.path().join("a.go"), "package main\n// v2\n").unwrap();
        let plan2 = plan_minimal_shadow_check(&pool, ws.path(), "a.go").unwrap();
        let (_, cancel2) = verifier.register_inflight(&plan2);
        assert!(cancel1.load(Ordering::Acquire));
        assert!(!cancel2.load(Ordering::Acquire));
        assert_eq!(verifier.status().cancelled, 1);
        let r1 = verifier.execute_plan_with_runner(None, &plan1, &cancel1, true, |_, _, _, _| panic!("cancelled run must not execute"));
        assert_eq!(r1, ShadowRunOutcome::Cancelled);
    }

    #[test]
    fn failing_shadow_emits_max_3_lines_and_auto_drops_when_fixed() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::write(ws.path().join("go.mod"), "module example.com/fail\n").unwrap();
        std::fs::write(ws.path().join("app.go"), "package main\n// broken\n").unwrap();
        let pool = Arc::new(GraphPool::new(2));
        let verifier = ShadowVerifier::new(Arc::clone(&pool), test_config());
        let plan = plan_minimal_shadow_check(&pool, ws.path(), "app.go").unwrap();
        let cancel = Arc::new(AtomicBool::new(false));
        let noisy = "noise line\nerror[E0308]: mismatched types\nerror: aborting due to 1 error\nFAIL\nextra\n";
        assert_eq!(verifier.execute_plan_with_runner(None, &plan, &cancel, true, |_, _, _, _| mock_out(1, "", noisy)), ShadowRunOutcome::Completed { exit_code: 1 });
        let diags = verifier.drain_diagnostics(ws.path());
        assert_eq!(diags.len(), 1);
        assert!(diags[0].lines.len() <= 3);
        assert!(diags[0].lines[0].starts_with("[shadow-verify FAIL]"));
        assert!(verifier.drain_diagnostics(ws.path()).is_empty());

        std::fs::write(ws.path().join("app.go"), "package main\n// broken v2\n").unwrap();
        let plan2 = plan_minimal_shadow_check(&pool, ws.path(), "app.go").unwrap();
        assert_eq!(verifier.execute_plan_with_runner(None, &plan2, &cancel, true, |_, _, _, _| mock_out(1, "", "error: broken\n")), ShadowRunOutcome::Completed { exit_code: 1 });
        assert_eq!(verifier.status().diagnostics_pending, 1);
        std::fs::write(ws.path().join("app.go"), "package main\n// fixed\n").unwrap();
        assert!(verifier.drain_diagnostics(ws.path()).is_empty());
    }

    #[test]
    fn foreground_heavy_lock_defers_shadow_without_starvation() {
        let _env = TestEnvGuard::new();
        let ws = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(ws.path().join("src")).unwrap();
        std::fs::write(ws.path().join("Cargo.toml"), "[package]\nname = \"lk\"\nversion = \"0.1.0\"\n").unwrap();
        std::fs::write(ws.path().join("src/lib.rs"), "pub fn f() {}\n").unwrap();
        let pool = Arc::new(GraphPool::new(2));
        let verifier = ShadowVerifier::new(Arc::clone(&pool), test_config());
        let plan = plan_minimal_shadow_check(&pool, ws.path(), "src/lib.rs").unwrap();
        let _fg_lock = acquire_workspace_heavy_check_lock(ws.path(), &plan.command, Duration::from_secs(2)).unwrap();
        assert!(_fg_lock.lock_path().is_some());
        let cancel = Arc::new(AtomicBool::new(false));
        let out = verifier.execute_plan_with_runner(None, &plan, &cancel, true, |_, _, _, _| panic!("shadow must defer under foreground lock"));
        assert_eq!(out, ShadowRunOutcome::LockDeferred);
        assert_eq!(verifier.status().lock_deferred, 1);
    }
}
