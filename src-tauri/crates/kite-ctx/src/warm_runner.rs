//! Resident warm Vitest & TypeScript daemon manager inside `kite-ctxd`.
//!
//! Keeps at most ONE warm Node/Vitest server and ONE warm TypeScript incremental
//! server per canonical repository (bound to an OS `MemoryCapJob` RAM ceiling),
//! serving verification misses across parallel agent slots without cold-booting
//! 20 separate Node + Vite + esbuild + jsdom trees.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

use kite_exec::job_object::{MemoryCapJob, ENV_EXEC_JOB_MEMORY_MB};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

/// Escape hatch disabling warm runner daemons (forces standard governed cold CLI).
pub const ENV_NO_WARM_RUNNER: &str = "KITE_CTX_NO_WARM_RUNNER";

/// Maximum concurrent repositories retained in the warm daemon pool.
const MAX_WARM_REPOS: usize = 2;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WarmDaemonKind {
    Vitest,
    Tsc,
}

impl WarmDaemonKind {
    fn script_rel(self) -> &'static str {
        match self {
            Self::Vitest => "scripts/vitest-warm-daemon.mjs",
            Self::Tsc => "scripts/tsc-warm-daemon.mjs",
        }
    }
}

/// Result returned by a warm verification daemon invocation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarmRunResult {
    pub exit_code: i32,
    pub timed_out: bool,
    pub elapsed_ms: u64,
    pub output: String,
    pub daemon_kind: WarmDaemonKind,
}

/// Telemetry snapshot exposed by `kite ctx daemon status` and `warm_runner_stats`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WarmRunnerStats {
    pub enabled: bool,
    pub active_daemons: usize,
    pub vitest_runs: u64,
    pub tsc_runs: u64,
    pub restarts: u64,
    pub fallbacks: u64,
}

struct WarmChild {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    last_used: Instant,
}

impl WarmChild {
    fn spawn(
        _kind: WarmDaemonKind,
        repo_root: &Path,
        script_path: &Path,
        vitest_workers: usize,
        job: Option<&MemoryCapJob>,
    ) -> std::io::Result<Self> {
        let mut cmd = crate::hidden_command("node");
        cmd.current_dir(repo_root)
            .arg(script_path)
            .arg(repo_root)
            .env("VITEST_MAX_WORKERS", vitest_workers.to_string())
            .env("NO_COLOR", "1")
            .env("UV_THREADPOOL_SIZE", "4")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        if let Some(j) = job {
            cmd.env(ENV_EXEC_JOB_MEMORY_MB, j.limit_mb().to_string());
        }
        let mut child = cmd.spawn()?;
        if let Some(j) = job {
            let _ = j.assign_pid(child.id());
        }
        let stdin = child.stdin.take().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "missing warm stdin")
        })?;
        let stdout = child.stdout.take().ok_or_else(|| {
            std::io::Error::new(std::io::ErrorKind::BrokenPipe, "missing warm stdout")
        })?;
        Ok(Self {
            child,
            stdin,
            stdout: BufReader::new(stdout),
            last_used: Instant::now(),
        })
    }

    fn request(&mut self, payload: &Value) -> std::io::Result<Value> {
        let line = serde_json::to_string(payload)
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidInput, e))?;
        writeln!(self.stdin, "{line}")?;
        self.stdin.flush()?;
        let mut resp_line = String::new();
        let n = self.stdout.read_line(&mut resp_line)?;
        if n == 0 {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                "warm daemon closed stdout",
            ));
        }
        self.last_used = Instant::now();
        serde_json::from_str::<Value>(resp_line.trim())
            .map_err(|e| std::io::Error::new(std::io::ErrorKind::InvalidData, e))
    }
}

impl Drop for WarmChild {
    fn drop(&mut self) {
        let _ = writeln!(self.stdin, r#"{{"id":0,"op":"shutdown"}}"#);
        let _ = self.stdin.flush();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// Thread-safe resident pool of warm Vitest & TypeScript daemons bounded by OS Job Object.
pub struct WarmRunnerPool {
    daemons: Mutex<HashMap<(WarmDaemonKind, PathBuf), WarmChild>>,
    job: Option<MemoryCapJob>,
    next_id: AtomicU64,
    vitest_runs: AtomicU64,
    tsc_runs: AtomicU64,
    restarts: AtomicU64,
    fallbacks: AtomicU64,
}

impl WarmRunnerPool {
    pub fn new() -> Self {
        Self {
            daemons: Mutex::new(HashMap::new()),
            job: MemoryCapJob::for_verification_plane().ok(),
            next_id: AtomicU64::new(1),
            vitest_runs: AtomicU64::new(0),
            tsc_runs: AtomicU64::new(0),
            restarts: AtomicU64::new(0),
            fallbacks: AtomicU64::new(0),
        }
    }

    pub fn is_disabled() -> bool {
        matches!(
            std::env::var(ENV_NO_WARM_RUNNER)
                .ok()
                .map(|v| v.trim().to_ascii_lowercase())
                .as_deref(),
            Some("1" | "true" | "yes")
        )
    }

    /// Runs scoped Vitest test files through the resident warm Vitest server when available.
    /// Returns `None` if disabled, script absent, or unsupported (caller falls back to cold CLI).
    pub fn try_run_vitest(
        &self,
        repo_root: &Path,
        cwd: &Path,
        files: &[String],
        vitest_workers: usize,
    ) -> Option<WarmRunResult> {
        if Self::is_disabled() || files.is_empty() {
            return None;
        }
        let script = repo_root.join(WarmDaemonKind::Vitest.script_rel());
        if !script.is_file() {
            return None;
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "id": id,
            "op": "run",
            "cwd": cwd.to_string_lossy(),
            "files": files,
        });
        match self.dispatch(WarmDaemonKind::Vitest, repo_root, &script, vitest_workers, &req) {
            Some(res) => {
                self.vitest_runs.fetch_add(1, Ordering::Relaxed);
                Some(res)
            }
            None => {
                self.fallbacks.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    /// Runs `tsc --noEmit` through the resident warm TypeScript daemon when available.
    pub fn try_run_tsc(
        &self,
        repo_root: &Path,
        cwd: &Path,
        project: Option<&str>,
        timeout_ms: u64,
    ) -> Option<WarmRunResult> {
        if Self::is_disabled() {
            return None;
        }
        let script = repo_root.join(WarmDaemonKind::Tsc.script_rel());
        if !script.is_file() {
            return None;
        }
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let req = json!({
            "id": id,
            "op": "run",
            "cwd": cwd.to_string_lossy(),
            "project": project,
            "timeoutMs": timeout_ms,
        });
        match self.dispatch(WarmDaemonKind::Tsc, repo_root, &script, 2, &req) {
            Some(res) => {
                self.tsc_runs.fetch_add(1, Ordering::Relaxed);
                Some(res)
            }
            None => {
                self.fallbacks.fetch_add(1, Ordering::Relaxed);
                None
            }
        }
    }

    /// Drops all resident warm daemons (invoked under Critical host RAM pressure or shutdown).
    pub fn evict_all(&self) {
        self.daemons.lock().clear();
    }

    pub fn stats(&self) -> WarmRunnerStats {
        WarmRunnerStats {
            enabled: !Self::is_disabled(),
            active_daemons: self.daemons.lock().len(),
            vitest_runs: self.vitest_runs.load(Ordering::Relaxed),
            tsc_runs: self.tsc_runs.load(Ordering::Relaxed),
            restarts: self.restarts.load(Ordering::Relaxed),
            fallbacks: self.fallbacks.load(Ordering::Relaxed),
        }
    }

    fn dispatch(
        &self,
        kind: WarmDaemonKind,
        repo_root: &Path,
        script: &Path,
        vitest_workers: usize,
        req: &Value,
    ) -> Option<WarmRunResult> {
        let key = (
            kind,
            repo_root
                .canonicalize()
                .unwrap_or_else(|_| repo_root.to_path_buf()),
        );
        let mut map = self.daemons.lock();
        if map.len() >= MAX_WARM_REPOS * 2 && !map.contains_key(&key) {
            if let Some(oldest) = map
                .iter()
                .min_by_key(|(_, c)| c.last_used)
                .map(|(k, _)| k.clone())
            {
                map.remove(&oldest);
            }
        }

        for attempt in 0..2 {
            if !map.contains_key(&key) {
                let child = WarmChild::spawn(
                    kind,
                    repo_root,
                    script,
                    vitest_workers,
                    self.job.as_ref(),
                )
                .ok()?;
                map.insert(key.clone(), child);
            }
            let child = map.get_mut(&key)?;
            match child.request(req) {
                Ok(val) => {
                    if val
                        .get("configStale")
                        .and_then(Value::as_bool)
                        .unwrap_or(false)
                        && attempt == 0
                    {
                        map.remove(&key);
                        self.restarts.fetch_add(1, Ordering::Relaxed);
                        continue;
                    }
                    if !val.get("ok").and_then(Value::as_bool).unwrap_or(false) {
                        return None;
                    }
                    return Some(WarmRunResult {
                        exit_code: val.get("exitCode").and_then(Value::as_i64).unwrap_or(1) as i32,
                        timed_out: val
                            .get("timedOut")
                            .and_then(Value::as_bool)
                            .unwrap_or(false),
                        elapsed_ms: val.get("elapsedMs").and_then(Value::as_u64).unwrap_or(0),
                        output: val
                            .get("output")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string(),
                        daemon_kind: kind,
                    });
                }
                Err(_) if attempt == 0 => {
                    map.remove(&key);
                    self.restarts.fetch_add(1, Ordering::Relaxed);
                }
                Err(_) => {
                    map.remove(&key);
                    return None;
                }
            }
        }
        None
    }
}

impl Default for WarmRunnerPool {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_warm_runner_pool() -> &'static WarmRunnerPool {
    static GLOBAL: OnceLock<WarmRunnerPool> = OnceLock::new();
    GLOBAL.get_or_init(WarmRunnerPool::new)
}

/// Attempts to dispatch an eligible Vitest or TypeScript `--noEmit` command through the
/// resident warm daemon pool; returns `None` to fall back seamlessly to cold governed CLI.
pub fn try_warm_fast_path(
    cwd: Option<&Path>,
    effective_cmd: &str,
    vitest_workers: usize,
    timeout_ms: u64,
) -> Option<WarmRunResult> {
    if WarmRunnerPool::is_disabled() {
        return None;
    }
    let dir = cwd
        .map(Path::to_path_buf)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    let parsed = crate::hermetic::parse_hermetic_check_target(&dir, effective_cmd)?;
    let eval_root = crate::hermetic::resolve_eval_root(&dir);
    let pool = global_warm_runner_pool();
    match parsed.ecosystem {
        crate::hermetic::CheckEcosystem::Vitest
            if !parsed.target_paths.is_empty()
                && !effective_cmd.contains(" -t ")
                && !effective_cmd.contains("--testNamePattern") =>
        {
            pool.try_run_vitest(&eval_root, &dir, &parsed.target_paths, vitest_workers)
        }
        crate::hermetic::CheckEcosystem::TypeScriptTsc => pool.try_run_tsc(
            &eval_root,
            &dir,
            parsed.target_paths.first().map(String::as_str),
            timeout_ms,
        ),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stats_reflect_empty_initial_pool() {
        let pool = WarmRunnerPool::new();
        let st = pool.stats();
        assert_eq!(st.active_daemons, 0);
        assert_eq!(st.vitest_runs, 0);
        assert_eq!(st.tsc_runs, 0);
    }

    #[test]
    fn returns_none_gracefully_when_scripts_absent() {
        let tmp = tempfile::tempdir().unwrap();
        let pool = WarmRunnerPool::new();
        assert!(pool
            .try_run_vitest(tmp.path(), tmp.path(), &["src/a.test.ts".into()], 2)
            .is_none());
        assert!(pool
            .try_run_tsc(tmp.path(), tmp.path(), None, 5_000)
            .is_none());
    }
}
