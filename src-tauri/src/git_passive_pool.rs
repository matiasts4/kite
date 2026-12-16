use crate::git::GitError;
use std::collections::HashMap;
use std::io::Read;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread;
use std::time::{Duration, Instant};

pub const MAX_CONCURRENT_PASSIVE_GIT: usize = 2;
pub const PASSIVE_GIT_TIMEOUT: Duration = Duration::from_secs(5);
pub const PASSIVE_GIT_MAX_STDOUT_BYTES: usize = 16 * 1024 * 1024;
pub const PASSIVE_GIT_PREFIX_ARGS: [&str; 5] = [
    "--no-optional-locks",
    "-c",
    "diff.autoRefreshIndex=false",
    "-c",
    "core.fsmonitor=false",
];

const MAX_STDERR_BYTES: usize = 1024 * 1024;
const POLL_INTERVAL: Duration = Duration::from_millis(5);

fn lock_unpoisoned<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[derive(Debug, Clone)]
pub struct PassiveGitOutput {
    pub status_code: Option<i32>,
    pub success: bool,
    pub stdout: Vec<u8>,
    pub stderr: Vec<u8>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub enum PassiveGitError {
    SpawnFailed(String),
    TimedOut(Duration),
    OutputTooLarge { limit_bytes: usize },
    Internal(String),
}

impl std::fmt::Display for PassiveGitError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SpawnFailed(msg) => write!(f, "Failed to execute git: {msg}"),
            Self::TimedOut(dur) => write!(
                f,
                "Passive git command timed out after {}ms",
                dur.as_millis()
            ),
            Self::OutputTooLarge { limit_bytes } => {
                write!(f, "Passive git output exceeded {limit_bytes} bytes")
            }
            Self::Internal(msg) => write!(f, "Passive git pool error: {msg}"),
        }
    }
}

impl std::error::Error for PassiveGitError {}

impl From<PassiveGitError> for GitError {
    fn from(err: PassiveGitError) -> Self {
        match err {
            PassiveGitError::TimedOut(_) => GitError::new("git_timeout", &err.to_string()),
            PassiveGitError::OutputTooLarge { .. } => {
                GitError::new("git_output_too_large", &err.to_string())
            }
            PassiveGitError::SpawnFailed(_) | PassiveGitError::Internal(_) => {
                GitError::new("git_failed", &err.to_string())
            }
        }
    }
}

type PassiveGitOutcome = Result<PassiveGitOutput, PassiveGitError>;
type FlightKey = (String, String);

struct Flight {
    generation: u64,
    result: Arc<(Mutex<Option<PassiveGitOutcome>>, Condvar)>,
}

struct PoolState {
    active: usize,
    in_flight: HashMap<FlightKey, Arc<Flight>>,
    generations: HashMap<String, u64>,
}

struct PoolGate {
    state: Mutex<PoolState>,
    cv: Condvar,
}

pub struct PassiveGitPermit {
    gate: Arc<PoolGate>,
}

impl Drop for PassiveGitPermit {
    fn drop(&mut self) {
        let mut state = lock_unpoisoned(&self.gate.state);
        if state.active > 0 {
            state.active -= 1;
        }
        self.gate.cv.notify_one();
    }
}

struct FlightCleanupGuard {
    gate: Arc<PoolGate>,
    key: FlightKey,
    flight: Arc<Flight>,
    completed: bool,
}

impl FlightCleanupGuard {
    fn finish(mut self, outcome: PassiveGitOutcome) {
        self.completed = true;
        publish_flight(&self.gate, &self.key, &self.flight, outcome);
    }
}

impl Drop for FlightCleanupGuard {
    fn drop(&mut self) {
        if !self.completed {
            publish_flight(
                &self.gate,
                &self.key,
                &self.flight,
                Err(PassiveGitError::Internal(
                    "Passive git worker panicked".to_string(),
                )),
            );
        }
    }
}

fn publish_flight(
    gate: &Arc<PoolGate>,
    key: &FlightKey,
    flight: &Arc<Flight>,
    outcome: PassiveGitOutcome,
) {
    {
        let mut state = lock_unpoisoned(&gate.state);
        if let Some(current) = state.in_flight.get(key) {
            if Arc::ptr_eq(current, flight) {
                state.in_flight.remove(key);
            }
        }
    }

    let (lock, cv) = &*flight.result;
    *lock_unpoisoned(lock) = Some(outcome);
    cv.notify_all();
}

pub struct PassiveGitPool {
    gate: Arc<PoolGate>,
}

impl Default for PassiveGitPool {
    fn default() -> Self {
        Self::new()
    }
}

impl PassiveGitPool {
    pub fn new() -> Self {
        Self {
            gate: Arc::new(PoolGate {
                state: Mutex::new(PoolState {
                    active: 0,
                    in_flight: HashMap::new(),
                    generations: HashMap::new(),
                }),
                cv: Condvar::new(),
            }),
        }
    }

    pub fn canonical_worktree_key(dir: &Path) -> String {
        let resolved = std::fs::canonicalize(dir).unwrap_or_else(|_| dir.to_path_buf());
        resolved.to_string_lossy().to_string()
    }

    pub fn current_generation(&self, dir: &Path) -> u64 {
        let key = Self::canonical_worktree_key(dir);
        lock_unpoisoned(&self.gate.state)
            .generations
            .get(&key)
            .copied()
            .unwrap_or(0)
    }

    pub fn invalidate_worktree(&self, dir: &Path) -> u64 {
        let key = Self::canonical_worktree_key(dir);
        let mut state = lock_unpoisoned(&self.gate.state);
        let next = state.generations.get(&key).copied().unwrap_or(0) + 1;
        state.generations.insert(key, next);
        self.gate.cv.notify_all();
        next
    }

    fn acquire_permit(&self) -> PassiveGitPermit {
        let mut state = lock_unpoisoned(&self.gate.state);
        while state.active >= MAX_CONCURRENT_PASSIVE_GIT {
            state = self
                .gate
                .cv
                .wait(state)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        state.active += 1;
        PassiveGitPermit {
            gate: Arc::clone(&self.gate),
        }
    }

    fn wait_for_flight(flight: &Flight) -> PassiveGitOutcome {
        let (lock, cv) = &*flight.result;
        let mut slot = lock_unpoisoned(lock);
        while slot.is_none() {
            slot = cv
                .wait(slot)
                .unwrap_or_else(|poisoned| poisoned.into_inner());
        }
        slot.clone()
            .unwrap_or_else(|| Err(PassiveGitError::Internal("Missing flight outcome".to_string())))
    }

    pub fn run_coalesced<F>(
        &self,
        dir: &Path,
        command_key: &str,
        min_generation: u64,
        work: F,
    ) -> PassiveGitOutcome
    where
        F: FnOnce() -> PassiveGitOutcome,
    {
        let worktree_key = Self::canonical_worktree_key(dir);
        let flight_key = (worktree_key.clone(), command_key.to_string());

        let (flight, is_leader) = loop {
            let existing = {
                let mut state = lock_unpoisoned(&self.gate.state);
                if let Some(active_flight) = state.in_flight.get(&flight_key) {
                    Some((Arc::clone(active_flight), active_flight.generation >= min_generation))
                } else {
                    let current_gen = state.generations.get(&worktree_key).copied().unwrap_or(0);
                    let flight = Arc::new(Flight {
                        generation: current_gen.max(min_generation),
                        result: Arc::new((Mutex::new(None), Condvar::new())),
                    });
                    state.in_flight.insert(flight_key.clone(), Arc::clone(&flight));
                    break (flight, true);
                }
            };

            if let Some((active_flight, usable)) = existing {
                if usable {
                    break (active_flight, false);
                }
                // Stale in-flight scan started before our barrier: wait for it to finish, then retry.
                let _ = Self::wait_for_flight(&active_flight);
            }
        };

        if !is_leader {
            return Self::wait_for_flight(&flight);
        }

        let guard = FlightCleanupGuard {
            gate: Arc::clone(&self.gate),
            key: flight_key,
            flight: Arc::clone(&flight),
            completed: false,
        };

        let outcome = {
            let _permit = self.acquire_permit();
            match catch_unwind(AssertUnwindSafe(work)) {
                Ok(res) => res,
                Err(_) => Err(PassiveGitError::Internal(
                    "Passive git task panicked".to_string(),
                )),
            }
            // `_permit` drops here immediately before publishing result or caller parsing.
        };

        guard.finish(outcome.clone());
        outcome
    }

    #[cfg(test)]
    pub fn run_with_flight_for_test<F>(
        &self,
        dir: &Path,
        command_key: &str,
        min_generation: u64,
        work: F,
    ) -> PassiveGitOutcome
    where
        F: FnOnce() -> PassiveGitOutcome,
    {
        self.run_coalesced(dir, command_key, min_generation, work)
    }
}

static GLOBAL_POOL: OnceLock<PassiveGitPool> = OnceLock::new();

pub fn global_passive_git_pool() -> &'static PassiveGitPool {
    GLOBAL_POOL.get_or_init(PassiveGitPool::new)
}

pub fn mark_worktree_mutated(dir: &Path) -> u64 {
    global_passive_git_pool().invalidate_worktree(dir)
}

fn read_bounded<R: Read>(mut reader: R, max_bytes: usize, overflow_flag: Option<&AtomicBool>) -> (Vec<u8>, bool) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => return (buf, false),
            Ok(n) => {
                if buf.len().saturating_add(n) > max_bytes {
                    if let Some(flag) = overflow_flag {
                        flag.store(true, Ordering::Release);
                    }
                    return (buf, true);
                }
                buf.extend_from_slice(&chunk[..n]);
            }
            Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => return (buf, false),
        }
    }
}

pub fn run_passive_git_command(
    dir: &Path,
    args: &[&str],
    timeout: Duration,
    max_stdout_bytes: usize,
) -> PassiveGitOutcome {
    let mut cmd = crate::hidden_exec::hidden_command("git");
    cmd.current_dir(dir);
    cmd.args(PASSIVE_GIT_PREFIX_ARGS);
    cmd.args(args);
    cmd.env("GIT_TERMINAL_PROMPT", "0");
    cmd.stdin(Stdio::null());
    cmd.stdout(Stdio::piped());
    cmd.stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|err| PassiveGitError::SpawnFailed(err.to_string()))?;

    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| PassiveGitError::Internal("Missing stdout pipe".to_string()))?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| PassiveGitError::Internal("Missing stderr pipe".to_string()))?;

    let stdout_overflow = Arc::new(AtomicBool::new(false));
    let stdout_overflow_flag = Arc::clone(&stdout_overflow);

    let stdout_handle = thread::spawn(move || read_bounded(stdout_pipe, max_stdout_bytes, Some(&stdout_overflow_flag)));
    let stderr_handle = thread::spawn(move || read_bounded(stderr_pipe, MAX_STDERR_BYTES, None));

    let deadline = Instant::now() + timeout;
    let status = loop {
        if stdout_overflow.load(Ordering::Acquire) {
            let _ = child.kill();
            let _ = child.wait();
            let _ = stdout_handle.join();
            let _ = stderr_handle.join();
            return Err(PassiveGitError::OutputTooLarge {
                limit_bytes: max_stdout_bytes,
            });
        }

        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(PassiveGitError::TimedOut(timeout));
                }
                thread::sleep(POLL_INTERVAL);
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(PassiveGitError::Internal(err.to_string()));
            }
        }
    };

    let (stdout, hit_stdout_cap) = stdout_handle
        .join()
        .unwrap_or_else(|_| (Vec::new(), false));
    let (stderr, _) = stderr_handle
        .join()
        .unwrap_or_else(|_| (Vec::new(), false));

    if hit_stdout_cap || stdout_overflow.load(Ordering::Acquire) {
        return Err(PassiveGitError::OutputTooLarge {
            limit_bytes: max_stdout_bytes,
        });
    }

    Ok(PassiveGitOutput {
        status_code: status.code(),
        success: status.success(),
        stdout,
        stderr,
        truncated: false,
    })
}

pub fn run_passive_git(dir: &Path, args: &[&str]) -> Result<PassiveGitOutput, GitError> {
    let pool = global_passive_git_pool();
    let min_gen = pool.current_generation(dir);
    let command_key = args.join("\x1f");
    pool.run_coalesced(dir, &command_key, min_gen, || {
        run_passive_git_command(dir, args, PASSIVE_GIT_TIMEOUT, PASSIVE_GIT_MAX_STDOUT_BYTES)
    })
    .map_err(GitError::from)
}

pub fn run_passive_git_with_args(dir: &Path, args: &[&str]) -> Result<PassiveGitOutput, GitError> {
    run_passive_git(dir, args)
}

#[cfg(test)]
#[path = "git_passive_pool_tests.rs"]
mod tests;
