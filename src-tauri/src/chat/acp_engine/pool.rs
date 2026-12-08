//! Generic multiplexed ACP daemon pool keyed by `(provider, cwd, env_fingerprint)`.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fmt;
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::chat::persistent::controls::{push_bounded, read_tail, tail_detail, PersistentControls};
use crate::chat::runtime::bounded_notice;
use crate::chat::session::{SessionTransport, SlashCommandInfo, TransportEvent, TransportSpec};
use crate::chat::utils::chat_log;
use crate::hidden_exec::HiddenChild;

use super::dialect::AcpDialectId;
use super::spec::AcpLaunchSpec;
use super::transport::{
    extract_config_options_snapshot, format_cancel_line, format_close_line,
    format_initialize_line, format_prompt_line, format_rpc_error_reply, format_session_load_line,
    format_session_new_line, format_set_config_option_line, format_set_mode_line,
    json_rpc_id_u64, launch_env_with_strip_overrides, normalize_reply_frame_id, parse_acp_line,
    record_pending_reverse_id, resolve_acp_program, rpc_error_text, session_id_of,
    write_line_to_writer, AcpProcessSpawner, RealAcpProcessSpawner, RpcId, ACP_CLOSE_TIMEOUT,
    ACP_HANDSHAKE_TIMEOUT, ACP_SESSION_LOAD_TIMEOUT,
};

/// Canonical pool isolation key `(provider, cwd, env_fingerprint)`.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct AcpPoolKey {
    pub provider: String,
    pub cwd: String,
    pub env_fingerprint: String,
}

/// Normalizes a working directory path for stable pool key comparison.
pub fn normalize_pool_cwd(cwd: Option<&str>) -> String {
    let raw = cwd.map(str::trim).filter(|s| !s.is_empty()).unwrap_or(".");
    if raw == "." {
        return ".".to_string();
    }
    let forward = raw.replace('\\', "/");
    let bytes = forward.as_bytes();
    let is_windows_drive_root =
        bytes.len() == 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/';
    let cleaned = if forward.len() > 1 && !is_windows_drive_root {
        forward.trim_end_matches('/').to_string()
    } else {
        forward
    };
    if cfg!(windows) {
        cleaned.to_ascii_lowercase()
    } else {
        cleaned
    }
}

fn is_per_thread_env_key(key: &str) -> bool {
    key.eq_ignore_ascii_case("KITE_THREAD_ID")
        || key.eq_ignore_ascii_case("KITE_ADDRESS")
        || key.eq_ignore_ascii_case("KITE_SESSION_ID")
        || key.eq_ignore_ascii_case("KITE_MODEL")
        || key.eq_ignore_ascii_case("KITE_AGENT_NAME")
        || key.eq_ignore_ascii_case("KITE_THREAD_MODE")
        || key.eq_ignore_ascii_case("KITE_MULTIPLEXED_DAEMON")
        || key.eq_ignore_ascii_case("AGY_CLI_DISABLE_AUTO_UPDATE")
}

/// Per-thread environment variables that must be removed from the inherited OS
/// environment when spawning a shared multiplexed ACP daemon so a parent terminal's
/// `KITE_ADDRESS` (e.g. `session:dock-term-...` in `tauri dev`) never leaks into
/// sibling threads or MCP children.
pub const SHARED_DAEMON_STRIP_ENV_KEYS: &[&str] = &[
    "KITE_ADDRESS",
    "KITE_THREAD_ID",
    "KITE_SESSION_ID",
    "KITE_MODEL",
    "KITE_AGENT_NAME",
];

/// Scrubs per-thread identity variables (`KITE_ADDRESS`, `KITE_THREAD_ID`,
/// `KITE_SESSION_ID`, `KITE_MODEL`, `KITE_AGENT_NAME`) before spawning a multiplexed daemon so Thread #1's
/// identity never leaks to sibling sessions, while injecting `KITE_THREAD_MODE=1` and
/// `KITE_MULTIPLEXED_DAEMON=1`.
pub fn shared_daemon_env(extra_env: &[(String, String)]) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::with_capacity(extra_env.len() + 2);
    for (key, value) in extra_env {
        let trimmed = key.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.eq_ignore_ascii_case("KITE_ADDRESS")
            || trimmed.eq_ignore_ascii_case("KITE_THREAD_ID")
            || trimmed.eq_ignore_ascii_case("KITE_SESSION_ID")
            || trimmed.eq_ignore_ascii_case("KITE_MODEL")
            || trimmed.eq_ignore_ascii_case("KITE_AGENT_NAME")
            || trimmed.eq_ignore_ascii_case("KITE_THREAD_MODE")
            || trimmed.eq_ignore_ascii_case("KITE_MULTIPLEXED_DAEMON")
        {
            continue;
        }
        out.push((trimmed.to_string(), value.clone()));
    }
    out.push(("KITE_THREAD_MODE".to_string(), "1".to_string()));
    out.push(("KITE_MULTIPLEXED_DAEMON".to_string(), "1".to_string()));
    out
}

/// Applies spec-level env merging and `env_to_strip` removal on top of `shared_daemon_env`.
pub fn shared_daemon_env_for_spec(
    spec: &AcpLaunchSpec,
    extra_env: &[(String, String)],
) -> Vec<(String, String)> {
    let scrubbed = shared_daemon_env(extra_env);
    launch_env_with_strip_overrides(spec, &scrubbed)
}

/// Computes a deterministic SHA-256 fingerprint for daemon-scoped environment overrides,
/// excluding per-thread correlation identifiers (`KITE_ADDRESS`, `KITE_THREAD_ID`,
/// `KITE_SESSION_ID`, `KITE_MODEL`, `KITE_AGENT_NAME`, `KITE_THREAD_MODE`, `KITE_MULTIPLEXED_DAEMON`).
pub fn compute_env_fingerprint(extra_env: &[(String, String)]) -> String {
    compute_env_fingerprint_with_mode(extra_env, None)
}

fn compute_env_fingerprint_with_mode(
    extra_env: &[(String, String)],
    permission_salt: Option<&str>,
) -> String {
    let mut normalized: BTreeMap<String, String> = BTreeMap::new();
    for (raw_key, raw_val) in extra_env {
        let trimmed_key = raw_key.trim();
        if trimmed_key.is_empty() || is_per_thread_env_key(trimmed_key) {
            continue;
        }
        let key = if cfg!(windows) {
            trimmed_key.to_ascii_uppercase()
        } else {
            trimmed_key.to_string()
        };
        normalized.insert(key, raw_val.clone());
    }
    if let Some(salt) = permission_salt.map(str::trim).filter(|s| !s.is_empty()) {
        normalized.insert("__KITE_CLI_PERMISSION_MODE__".to_string(), salt.to_string());
    }
    if normalized.is_empty() {
        return "default".to_string();
    }
    let mut hasher = Sha256::new();
    for (key, value) in &normalized {
        hasher.update(key.as_bytes());
        hasher.update(b"=");
        hasher.update(value.as_bytes());
        hasher.update(b"\0");
    }
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(digest.len() * 2);
    for byte in digest {
        use std::fmt::Write as _;
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}

/// Derives the canonical [`AcpPoolKey`] `(provider, cwd, env_fingerprint)`.
pub fn pool_key_for(
    provider: &str,
    cwd: Option<&str>,
    extra_env: &[(String, String)],
) -> AcpPoolKey {
    AcpPoolKey {
        provider: provider.trim().to_ascii_lowercase(),
        cwd: normalize_pool_cwd(cwd),
        env_fingerprint: compute_env_fingerprint(extra_env),
    }
}

/// Derives an [`AcpPoolKey`] including any process-level CLI permission mode so
/// differing privileged modes never share a daemon process.
pub fn pool_key_for_spec(
    spec: &AcpLaunchSpec,
    cwd: Option<&str>,
    extra_env: &[(String, String)],
    permission_mode: Option<&str>,
) -> AcpPoolKey {
    let perm_salt = spec
        .permission_mode_flag
        .and_then(|_| spec.permission_modes.resolve(permission_mode));
    AcpPoolKey {
        provider: spec.id.to_string(),
        cwd: normalize_pool_cwd(cwd),
        env_fingerprint: compute_env_fingerprint_with_mode(extra_env, perm_salt),
    }
}

#[derive(Debug, Default)]
struct SessionMailbox {
    events: VecDeque<TransportEvent>,
    pending_available_commands: Option<Vec<SlashCommandInfo>>,
    in_flight_prompt_id: Option<u64>,
    prompt_settled: bool,
    exit_emitted: bool,
}

#[derive(Default)]
struct SessionRegistry {
    by_session: HashMap<String, Arc<Mutex<SessionMailbox>>>,
    notify_by_session: HashMap<String, Arc<Condvar>>,
    prompt_owners: HashMap<u64, String>,
    pre_registered_commands: HashMap<String, Vec<SlashCommandInfo>>,
}

#[derive(Default)]
struct RpcWaiters {
    waiters: HashMap<u64, Option<Value>>,
}

struct DaemonLifecycle {
    leases: usize,
    last_active_at: Instant,
    initialized: bool,
    killed: bool,
    child: Option<HiddenChild>,
    killer: Option<Box<dyn FnMut() + Send>>,
    stdout_reader: Option<JoinHandle<()>>,
    stderr_reader: Option<JoinHandle<()>>,
    stderr_tail: Arc<Mutex<String>>,
}

impl Default for DaemonLifecycle {
    fn default() -> Self {
        Self {
            leases: 0,
            last_active_at: Instant::now(),
            initialized: false,
            killed: false,
            child: None,
            killer: None,
            stdout_reader: None,
            stderr_reader: None,
            stderr_tail: Arc::new(Mutex::new(String::new())),
        }
    }
}

struct DaemonSharedState {
    provider_id: &'static str,
    dialect: AcpDialectId,
    next_id: AtomicU64,
    eof: AtomicBool,
    draining: AtomicBool,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    rpc: Mutex<RpcWaiters>,
    rpc_cv: Condvar,
    sessions: Mutex<SessionRegistry>,
    pending_reverse_ids: Mutex<HashMap<String, RpcId>>,
    lifecycle: Mutex<DaemonLifecycle>,
}

impl DaemonSharedState {
    fn new(provider_id: &'static str, dialect: AcpDialectId, initial_leases: usize) -> Self {
        Self {
            provider_id,
            dialect,
            next_id: AtomicU64::new(1),
            eof: AtomicBool::new(false),
            draining: AtomicBool::new(false),
            writer: Mutex::new(None),
            rpc: Mutex::new(RpcWaiters::default()),
            rpc_cv: Condvar::new(),
            sessions: Mutex::new(SessionRegistry::default()),
            pending_reverse_ids: Mutex::new(HashMap::new()),
            lifecycle: Mutex::new(DaemonLifecycle {
                leases: initial_leases,
                last_active_at: Instant::now(),
                ..DaemonLifecycle::default()
            }),
        }
    }
}

/// One long-lived multiplexed ACP process serving multiple logical sessions.
pub(crate) struct GenericAcpDaemon {
    init_lock: Mutex<()>,
    state: Arc<DaemonSharedState>,
}

impl fmt::Debug for GenericAcpDaemon {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("GenericAcpDaemon")
            .field("provider", &self.state.provider_id)
            .field("active_sessions", &self.active_session_count())
            .field("draining", &self.is_draining())
            .field("eof", &self.is_eof())
            .finish()
    }
}

impl GenericAcpDaemon {
    fn new_with_lease(provider_id: &'static str, dialect: AcpDialectId) -> Arc<Self> {
        Arc::new(Self {
            init_lock: Mutex::new(()),
            state: Arc::new(DaemonSharedState::new(provider_id, dialect, 1)),
        })
    }

    fn alloc_id(&self) -> u64 {
        self.state.next_id.fetch_add(1, Ordering::Relaxed)
    }

    fn is_eof(&self) -> bool {
        self.state.eof.load(Ordering::SeqCst)
    }

    fn is_draining(&self) -> bool {
        self.state.draining.load(Ordering::SeqCst)
    }

    #[cfg(test)]
    fn mark_draining(&self) {
        self.state.draining.store(true, Ordering::SeqCst);
    }

    fn lease_count(&self) -> usize {
        self.state
            .lifecycle
            .lock()
            .map(|lc| lc.leases)
            .unwrap_or(0)
    }

    fn is_alive(&self) -> bool {
        if self.is_eof() {
            return false;
        }
        self.state
            .lifecycle
            .lock()
            .map(|lc| !lc.killed)
            .unwrap_or(false)
    }

    fn try_acquire_lease(&self) -> bool {
        if self.is_eof() || self.is_draining() {
            return false;
        }
        let Ok(mut lc) = self.state.lifecycle.lock() else {
            return false;
        };
        if lc.killed || self.is_eof() || self.is_draining() {
            return false;
        }
        lc.leases += 1;
        lc.last_active_at = Instant::now();
        true
    }

    fn release_lease(&self) {
        if let Ok(mut lc) = self.state.lifecycle.lock() {
            lc.leases = lc.leases.saturating_sub(1);
            lc.last_active_at = Instant::now();
        }
    }

    fn touch_activity(&self) {
        if let Ok(mut lc) = self.state.lifecycle.lock() {
            lc.last_active_at = Instant::now();
        }
    }

    fn active_session_count(&self) -> usize {
        self.state
            .sessions
            .lock()
            .map(|reg| reg.by_session.len())
            .unwrap_or(0)
    }

    fn has_session(&self, session_id: &str) -> bool {
        self.state
            .sessions
            .lock()
            .map(|reg| reg.by_session.contains_key(session_id))
            .unwrap_or(false)
    }

    fn register_session_with_cv(
        &self,
        session_id: &str,
    ) -> (Arc<Mutex<SessionMailbox>>, Arc<Condvar>) {
        let mailbox = Arc::new(Mutex::new(SessionMailbox::default()));
        let event_cv = Arc::new(Condvar::new());
        if let Ok(mut reg) = self.state.sessions.lock() {
            if let Some(cmds) = reg.pre_registered_commands.remove(session_id) {
                if let Ok(mut mb) = mailbox.lock() {
                    mb.pending_available_commands = Some(cmds);
                }
            }
            reg.by_session
                .insert(session_id.to_string(), Arc::clone(&mailbox));
            reg.notify_by_session
                .insert(session_id.to_string(), Arc::clone(&event_cv));
        }
        self.touch_activity();
        (mailbox, event_cv)
    }

    fn unregister_session(&self, session_id: &str) {
        if let Ok(mut reg) = self.state.sessions.lock() {
            reg.by_session.remove(session_id);
            reg.notify_by_session.remove(session_id);
            reg.prompt_owners.retain(|_, owner| owner != session_id);
            reg.pre_registered_commands.remove(session_id);
        }
        self.touch_activity();
    }

    fn write_raw(&self, frame: &str) -> Result<(), String> {
        if self.is_eof() {
            return Err(format!("the shared {} acp daemon ended", self.state.provider_id));
        }
        write_line_to_writer(&self.state.writer, frame, self.state.provider_id)?;
        self.touch_activity();
        Ok(())
    }

    fn write_normalized_frame(&self, frame: &str) -> Result<(), String> {
        let normalized = if let Ok(mut pending) = self.state.pending_reverse_ids.lock() {
            normalize_reply_frame_id(frame, &mut pending)
        } else {
            frame.trim_end().to_string()
        };
        self.write_raw(&normalized)
    }

    fn call_rpc(&self, id: u64, frame: &str, timeout: Duration) -> Result<Value, String> {
        {
            let mut rpc = self
                .state
                .rpc
                .lock()
                .map_err(|_| "the acp daemon rpc lock was poisoned".to_string())?;
            if self.is_eof() {
                return Err(format!(
                    "the shared {} acp daemon ended before answering",
                    self.state.provider_id
                ));
            }
            rpc.waiters.insert(id, None);
        }

        if let Err(err) = self.write_raw(frame) {
            if let Ok(mut rpc) = self.state.rpc.lock() {
                rpc.waiters.remove(&id);
            }
            return Err(err);
        }

        let deadline = Instant::now() + timeout;
        let mut rpc = self
            .state
            .rpc
            .lock()
            .map_err(|_| "the acp daemon rpc lock was poisoned".to_string())?;
        loop {
            if let Some(Some(resp)) = rpc.waiters.get(&id).cloned() {
                rpc.waiters.remove(&id);
                return Ok(resp);
            }
            if self.is_eof() {
                rpc.waiters.remove(&id);
                return Err(format!(
                    "the shared {} acp daemon ended before answering",
                    self.state.provider_id
                ));
            }
            let now = Instant::now();
            if now >= deadline {
                rpc.waiters.remove(&id);
                return Err(format!(
                    "the shared {} acp daemon did not answer within {} ms",
                    self.state.provider_id,
                    timeout.as_millis()
                ));
            }
            let (next, _) = self
                .state
                .rpc_cv
                .wait_timeout(rpc, deadline - now)
                .map_err(|_| "the acp daemon rpc lock was poisoned".to_string())?;
            rpc = next;
        }
    }

    fn ensure_initialized(
        &self,
        spawner: &dyn AcpProcessSpawner,
        program: &Path,
        args: &[String],
        cwd: Option<&Path>,
        extra_env: &[(String, String)],
        strip_keys: &[&str],
    ) -> Result<(), String> {
        let _init_guard = self
            .init_lock
            .lock()
            .map_err(|_| "the acp daemon init lock was poisoned".to_string())?;

        {
            let lc = self
                .state
                .lifecycle
                .lock()
                .map_err(|_| "the acp daemon lifecycle lock was poisoned".to_string())?;
            if lc.killed {
                return Err(format!(
                    "the shared {} acp daemon was shut down",
                    self.state.provider_id
                ));
            }
            if lc.initialized && !self.is_eof() {
                return Ok(());
            }
        }

        let mut merged_strips: Vec<&str> = Vec::with_capacity(
            strip_keys.len() + SHARED_DAEMON_STRIP_ENV_KEYS.len(),
        );
        merged_strips.extend_from_slice(strip_keys);
        for key in SHARED_DAEMON_STRIP_ENV_KEYS {
            if !merged_strips.iter().any(|k| k.eq_ignore_ascii_case(key)) {
                merged_strips.push(key);
            }
        }
        let mut spawned =
            spawner.spawn_with_strips(program, args, cwd, extra_env, &merged_strips)?;
        let tail = Arc::new(Mutex::new(String::new()));
        let stderr_reader = spawned.stderr.take().and_then(|mut pipe| {
            let tail_ref = Arc::clone(&tail);
            std::thread::Builder::new()
                .name(format!("{}-acp-stderr", self.state.provider_id))
                .spawn(move || read_tail(&mut pipe, tail_ref))
                .ok()
        });

        self.state.eof.store(false, Ordering::SeqCst);
        if let Ok(mut writer) = self.state.writer.lock() {
            *writer = Some(spawned.stdin);
        }

        let state_for_reader = Arc::clone(&self.state);
        let stdout = spawned.stdout;
        let stdout_reader = match std::thread::Builder::new()
            .name(format!("{}-acp-demux", self.state.provider_id))
            .spawn(move || read_daemon_stdout(stdout, state_for_reader))
        {
            Ok(handle) => handle,
            Err(err) => {
                if let Ok(mut writer) = self.state.writer.lock() {
                    *writer = None;
                }
                if let Some(mut child) = spawned.child.take() {
                    let _ = child.kill();
                    let _ = child.wait();
                }
                if let Some(mut killer) = spawned.killer.take() {
                    killer();
                }
                if let Some(handle) = stderr_reader {
                    let _ = handle.join();
                }
                return Err(format!("could not start acp demux reader thread: {err}"));
            }
        };

        {
            let mut lc = self
                .state
                .lifecycle
                .lock()
                .map_err(|_| "the acp daemon lifecycle lock was poisoned".to_string())?;
            lc.child = spawned.child;
            lc.killer = spawned.killer;
            lc.stdout_reader = Some(stdout_reader);
            lc.stderr_reader = stderr_reader;
            lc.stderr_tail = tail;
            lc.last_active_at = Instant::now();
        }

        let init_id = self.alloc_id();
        let init_frame = format_initialize_line(init_id, self.state.dialect);
        match self.call_rpc(init_id, &init_frame, ACP_HANDSHAKE_TIMEOUT) {
            Ok(resp) if resp.get("error").is_none() => {
                if let Ok(mut lc) = self.state.lifecycle.lock() {
                    lc.initialized = true;
                    lc.last_active_at = Instant::now();
                }
                Ok(())
            }
            Ok(resp) => {
                let err = format!(
                    "{} acp refused initialize: {}",
                    self.state.provider_id,
                    rpc_error_text(&resp)
                );
                self.shutdown();
                Err(err)
            }
            Err(err) => {
                self.shutdown();
                Err(err)
            }
        }
    }

    fn shutdown(&self) {
        let (child, killer, stdout_reader, stderr_reader) = {
            let Ok(mut lc) = self.state.lifecycle.lock() else {
                return;
            };
            lc.killed = true;
            lc.initialized = false;
            (
                lc.child.take(),
                lc.killer.take(),
                lc.stdout_reader.take(),
                lc.stderr_reader.take(),
            )
        };
        self.state.eof.store(true, Ordering::SeqCst);
        self.state.rpc_cv.notify_all();
        if let Ok(mut writer) = self.state.writer.lock() {
            *writer = None;
        }
        if let Some(mut child) = child {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(mut killer) = killer {
            killer();
        }
        if let Some(handle) = stdout_reader {
            let _ = handle.join();
        }
        if let Some(handle) = stderr_reader {
            let _ = handle.join();
        }
    }

    fn try_mark_idle_for_reap(&self, idle_timeout: Duration) -> bool {
        let has_sessions = self
            .state
            .sessions
            .lock()
            .map(|reg| !reg.by_session.is_empty())
            .unwrap_or(true);
        if has_sessions {
            return false;
        }
        let is_draining = self.is_draining();
        let Ok(mut lc) = self.state.lifecycle.lock() else {
            return false;
        };
        if lc.killed || lc.leases > 0 {
            return false;
        }
        if is_draining || lc.last_active_at.elapsed() >= idle_timeout {
            lc.killed = true;
            true
        } else {
            false
        }
    }
}

fn handle_daemon_eof(state: &Arc<DaemonSharedState>) {
    state.eof.store(true, Ordering::SeqCst);
    state.rpc_cv.notify_all();

    let (killed, mut child, stderr_reader, stderr_tail) = {
        let Ok(mut lc) = state.lifecycle.lock() else {
            return;
        };
        (
            lc.killed,
            lc.child.take(),
            lc.stderr_reader.take(),
            Arc::clone(&lc.stderr_tail),
        )
    };

    let code = child.as_mut().and_then(|c| c.wait().ok());
    if let Some(handle) = stderr_reader {
        let _ = handle.join();
    }
    if killed {
        return;
    }

    let tail = stderr_tail.lock().map(|s| s.clone()).unwrap_or_default();
    let error = match code {
        Some(0) => None,
        Some(other) => Some(format!(
            "{} acp exited with code {other}{}",
            state.provider_id,
            tail_detail(&tail)
        )),
        None => Some(format!(
            "{} acp exited unexpectedly{}",
            state.provider_id,
            tail_detail(&tail)
        )),
    };

    let mailboxes: Vec<(Arc<Mutex<SessionMailbox>>, Option<Arc<Condvar>>)> = state
        .sessions
        .lock()
        .map(|reg| {
            reg.by_session
                .iter()
                .map(|(sid, mb)| (Arc::clone(mb), reg.notify_by_session.get(sid).cloned()))
                .collect()
        })
        .unwrap_or_default();

    for (mb, event_cv) in mailboxes {
        let mut pushed = false;
        if let Ok(mut guard) = mb.lock() {
            if !guard.exit_emitted {
                guard.exit_emitted = true;
                push_bounded(
                    &mut guard.events,
                    TransportEvent::Exit {
                        code,
                        error: error.clone(),
                    },
                );
                pushed = true;
            }
        }
        if pushed {
            if let Some(cv) = event_cv {
                cv.notify_all();
            }
        }
    }
}

fn read_daemon_stdout(stdout: Box<dyn Read + Send>, state: Arc<DaemonSharedState>) {
    let mut reader = BufReader::new(stdout);
    let mut line = String::new();
    loop {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let Ok(value) = serde_json::from_str::<Value>(trimmed) else {
                    chat_log(&format!(
                        "{} acp non-json stdout line ignored: {}",
                        state.provider_id,
                        bounded_notice(trimmed)
                    ));
                    continue;
                };

                let method = value.get("method").and_then(Value::as_str);
                if method.is_none()
                    && (value.get("result").is_some() || value.get("error").is_some())
                {
                    if let Some(id) = json_rpc_id_u64(&value) {
                        if let Ok(mut rpc) = state.rpc.lock() {
                            if let Some(slot) = rpc.waiters.get_mut(&id) {
                                *slot = Some(value.clone());
                                state.rpc_cv.notify_all();
                            }
                        }

                        let prompt_owner = state.sessions.lock().ok().and_then(|mut reg| {
                            let sid = reg.prompt_owners.remove(&id)?;
                            let mailbox = reg.by_session.get(&sid).cloned()?;
                            let cv = reg.notify_by_session.get(&sid).cloned();
                            Some((mailbox, cv))
                        });
                        if let Some((mailbox, event_cv)) = prompt_owner {
                            let parsed = parse_acp_line(
                                trimmed,
                                Some(id),
                                state.dialect,
                                state.provider_id,
                            );
                            let mut pushed = false;
                            if let Ok(mut mb) = mailbox.lock() {
                                if mb.in_flight_prompt_id == Some(id) {
                                    mb.in_flight_prompt_id = None;
                                }
                                if !mb.prompt_settled {
                                    mb.prompt_settled = true;
                                    for ev in parsed.events {
                                        push_bounded(&mut mb.events, ev);
                                        pushed = true;
                                    }
                                }
                            }
                            if pushed {
                                if let Some(cv) = event_cv {
                                    cv.notify_all();
                                }
                            }
                        }
                    }
                    continue;
                }

                let session_id = session_id_of(&value);
                let parsed = parse_acp_line(trimmed, None, state.dialect, state.provider_id);

                if let Some(ref reverse_id) = parsed.reverse_request_id {
                    if let Ok(mut pending) = state.pending_reverse_ids.lock() {
                        record_pending_reverse_id(&mut pending, reverse_id);
                    }
                }
                if let Some(ref auto_reply) = parsed.auto_reply {
                    let _ = write_line_to_writer(&state.writer, auto_reply, state.provider_id);
                }

                if let Some(sid) = session_id {
                    let target = state.sessions.lock().ok().and_then(|reg| {
                        let mailbox = reg.by_session.get(&sid).cloned()?;
                        let cv = reg.notify_by_session.get(&sid).cloned();
                        Some((mailbox, cv))
                    });
                    if let Some((mailbox, event_cv)) = target {
                        let mut auto_decline_unhandled = false;
                        let mut pushed = false;
                        if let Ok(mut mb) = mailbox.lock() {
                            if mb.in_flight_prompt_id.is_some() {
                                for ev in parsed.events {
                                    if matches!(
                                        ev,
                                        TransportEvent::TurnEnded | TransportEvent::TurnFailed(_)
                                    ) {
                                        mb.prompt_settled = true;
                                        mb.in_flight_prompt_id = None;
                                    }
                                    push_bounded(&mut mb.events, ev);
                                    pushed = true;
                                }
                            } else {
                                for ev in &parsed.events {
                                    if let TransportEvent::AvailableCommands(cmds) = ev {
                                        mb.pending_available_commands = Some(cmds.clone());
                                        pushed = true;
                                    }
                                }
                                auto_decline_unhandled = parsed
                                    .events
                                    .iter()
                                    .any(|ev| matches!(ev, TransportEvent::UnhandledRequest { .. }));
                            }
                        }
                        if pushed {
                            if let Some(cv) = event_cv {
                                cv.notify_all();
                            }
                        }
                        if auto_decline_unhandled {
                            if let Some(ref rev_id) = parsed.reverse_request_id {
                                if let Ok(mut pending) = state.pending_reverse_ids.lock() {
                                    pending.remove(&rev_id.as_display_string());
                                }
                                let reply = format_rpc_error_reply(
                                    rev_id,
                                    -32601,
                                    "method not handled",
                                );
                                let _ =
                                    write_line_to_writer(&state.writer, &reply, state.provider_id);
                            }
                        }
                    } else {
                        for ev in parsed.events {
                            if let TransportEvent::AvailableCommands(cmds) = ev {
                                if let Ok(mut reg) = state.sessions.lock() {
                                    if reg.pre_registered_commands.len() >= 64 {
                                        reg.pre_registered_commands.clear();
                                    }
                                    reg.pre_registered_commands.insert(sid.clone(), cmds);
                                }
                            }
                        }
                    }
                } else {
                    let has_unhandled = parsed
                        .events
                        .iter()
                        .any(|ev| matches!(ev, TransportEvent::UnhandledRequest { .. }));
                    if has_unhandled {
                        if let Some(ref rev_id) = parsed.reverse_request_id {
                            if let Ok(mut pending) = state.pending_reverse_ids.lock() {
                                pending.remove(&rev_id.as_display_string());
                            }
                            let reply =
                                format_rpc_error_reply(rev_id, -32601, "method not handled");
                            let _ = write_line_to_writer(&state.writer, &reply, state.provider_id);
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }
    handle_daemon_eof(&state);
}

pub const DEFAULT_ACP_MAX_SESSIONS_PER_SHARD: usize = 5;

fn parse_clamped_shard_limit(raw: Option<&str>) -> usize {
    raw.and_then(|v| v.trim().parse::<usize>().ok())
        .map(|n| n.clamp(1, 16))
        .unwrap_or(DEFAULT_ACP_MAX_SESSIONS_PER_SHARD)
}

/// Pool of multiplexed ACP daemons keyed by `(provider, cwd, env_fingerprint)`
/// with bounded per-shard concurrency and graceful draining.
pub struct GenericAcpDaemonPool {
    daemons: HashMap<AcpPoolKey, Vec<Arc<GenericAcpDaemon>>>,
    spawner: Arc<dyn AcpProcessSpawner>,
    max_sessions_per_shard: usize,
}

impl fmt::Debug for GenericAcpDaemonPool {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        let (daemons, sessions) = self.stats();
        formatter
            .debug_struct("GenericAcpDaemonPool")
            .field("active_daemons", &daemons)
            .field("active_sessions", &sessions)
            .field("max_sessions_per_shard", &self.max_sessions_per_shard)
            .finish()
    }
}

impl Default for GenericAcpDaemonPool {
    fn default() -> Self {
        Self::new()
    }
}

impl GenericAcpDaemonPool {
    pub fn new() -> Self {
        Self::with_spawner(Arc::new(RealAcpProcessSpawner))
    }

    pub fn with_spawner(spawner: Arc<dyn AcpProcessSpawner>) -> Self {
        let max_sessions_per_shard = parse_clamped_shard_limit(
            std::env::var("KITE_ACP_MAX_SESSIONS_PER_SHARD")
                .ok()
                .as_deref(),
        );
        Self {
            daemons: HashMap::new(),
            spawner,
            max_sessions_per_shard,
        }
    }

    #[cfg(test)]
    pub(crate) fn with_max_sessions_per_shard(
        spawner: Arc<dyn AcpProcessSpawner>,
        max_sessions_per_shard: usize,
    ) -> Self {
        Self {
            daemons: HashMap::new(),
            spawner,
            max_sessions_per_shard: max_sessions_per_shard.clamp(1, 16),
        }
    }

    /// Returns `(active_daemon_count, active_session_count)`.
    pub fn stats(&self) -> (usize, usize) {
        let mut daemon_count = 0usize;
        let mut session_count = 0usize;
        for shards in self.daemons.values() {
            for daemon in shards {
                if daemon.is_alive() {
                    daemon_count += 1;
                    session_count += daemon.active_session_count();
                }
            }
        }
        (daemon_count, session_count)
    }

    /// Lists keys for currently live daemons.
    pub fn active_keys(&self) -> Vec<AcpPoolKey> {
        self.daemons
            .iter()
            .filter(|(_, shards)| shards.iter().any(|d| d.is_alive()))
            .map(|(key, _)| key.clone())
            .collect()
    }

    fn take_idle_or_dead_daemons(&mut self, idle_timeout: Duration) -> Vec<Arc<GenericAcpDaemon>> {
        let mut keys_to_remove = Vec::new();
        let mut to_shutdown = Vec::new();

        for (key, shards) in &mut self.daemons {
            shards.retain(|daemon| {
                if daemon.try_mark_idle_for_reap(idle_timeout) {
                    to_shutdown.push(Arc::clone(daemon));
                    false
                } else if daemon.is_eof() {
                    let no_leases = daemon
                        .state
                        .lifecycle
                        .lock()
                        .map(|lc| lc.leases == 0)
                        .unwrap_or(false);
                    !(no_leases && daemon.active_session_count() == 0)
                } else {
                    true
                }
            });
            if shards.is_empty() {
                keys_to_remove.push(key.clone());
            }
        }

        for key in keys_to_remove {
            self.daemons.remove(&key);
        }

        to_shutdown
    }

    /// Reaps daemons with `active_sessions == 0` whose idle duration is `>= idle_timeout`,
    /// plus draining/EOF shards with zero leases immediately.
    pub fn reap_idle_daemons(&mut self, idle_timeout: Duration) -> usize {
        let to_shutdown = self.take_idle_or_dead_daemons(idle_timeout);
        let reaped = to_shutdown.len();
        for daemon in to_shutdown {
            daemon.shutdown();
        }
        reaped
    }

    /// Shuts down and removes all daemons in this pool.
    pub fn shutdown_all(&mut self) {
        let all: Vec<Arc<GenericAcpDaemon>> = self
            .daemons
            .drain()
            .flat_map(|(_, shards)| shards.into_iter())
            .collect();
        for daemon in all {
            daemon.shutdown();
        }
    }

    fn acquire_leased_slot(
        &mut self,
        key: &AcpPoolKey,
        spec: &AcpLaunchSpec,
    ) -> (Arc<GenericAcpDaemon>, Arc<dyn AcpProcessSpawner>) {
        let max_sessions = self.max_sessions_per_shard;
        if let Some(shards) = self.daemons.get(key) {
            let mut best_idx: Option<(usize, usize)> = None;
            for (idx, shard) in shards.iter().enumerate() {
                if !shard.is_alive() || shard.is_draining() {
                    continue;
                }
                let leases = shard.lease_count();
                if leases < max_sessions {
                    match best_idx {
                        None => best_idx = Some((idx, leases)),
                        Some((_, best_leases)) if leases < best_leases => {
                            best_idx = Some((idx, leases));
                        }
                        _ => {}
                    }
                }
            }
            if let Some((idx, _)) = best_idx {
                if shards[idx].try_acquire_lease() {
                    return (Arc::clone(&shards[idx]), Arc::clone(&self.spawner));
                }
            }
        }
        let fresh = GenericAcpDaemon::new_with_lease(spec.id, spec.dialect);
        self.daemons
            .entry(key.clone())
            .or_default()
            .push(Arc::clone(&fresh));
        (fresh, Arc::clone(&self.spawner))
    }

    fn remove_if_same(&mut self, key: &AcpPoolKey, candidate: &Arc<GenericAcpDaemon>) {
        if let Some(shards) = self.daemons.get_mut(key) {
            shards.retain(|current| !Arc::ptr_eq(current, candidate));
            if shards.is_empty() {
                self.daemons.remove(key);
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn age_daemon_idle_for_test(&self, key: &AcpPoolKey, age: Duration) {
        if let Some(shards) = self.daemons.get(key) {
            if let Some(backdated) = Instant::now().checked_sub(age) {
                for daemon in shards {
                    if let Ok(mut lc) = daemon.state.lifecycle.lock() {
                        lc.last_active_at = backdated;
                    }
                }
            }
        }
    }

    #[cfg(test)]
    pub(crate) fn mark_draining_for_test(&self, key: &AcpPoolKey) {
        if let Some(shards) = self.daemons.get(key) {
            for daemon in shards {
                daemon.mark_draining();
            }
        }
    }
}

/// Global singleton pool for multiplexed ACP daemons.
pub fn global_acp_pool() -> &'static Mutex<GenericAcpDaemonPool> {
    static POOL: OnceLock<Mutex<GenericAcpDaemonPool>> = OnceLock::new();
    POOL.get_or_init(|| Mutex::new(GenericAcpDaemonPool::new()))
}

fn reap_idle_in_pool(pool: &Mutex<GenericAcpDaemonPool>, idle_timeout: Duration) -> usize {
    let to_shutdown = {
        let Ok(mut guard) = pool.lock() else {
            return 0;
        };
        guard.take_idle_or_dead_daemons(idle_timeout)
    };
    let count = to_shutdown.len();
    for daemon in to_shutdown {
        daemon.shutdown();
    }
    count
}

/// Kills all pooled ACP daemons with zero active sessions whose idle elapsed time
/// meets or exceeds `idle_timeout`.
pub fn reap_idle_acp_daemons(idle_timeout: Duration) -> usize {
    reap_idle_in_pool(global_acp_pool(), idle_timeout)
}

/// Returns `(active_daemon_count, active_session_count)` for the global ACP pool.
pub fn acp_pool_stats() -> (usize, usize) {
    global_acp_pool()
        .lock()
        .map(|pool| pool.stats())
        .unwrap_or((0, 0))
}

fn acquire_or_create_daemon(
    pool: &Mutex<GenericAcpDaemonPool>,
    key: &AcpPoolKey,
    spec: &AcpLaunchSpec,
    program: &Path,
    args: &[String],
    cwd: Option<&Path>,
    extra_env: &[(String, String)],
) -> Result<Arc<GenericAcpDaemon>, String> {
    let (daemon, spawner) = {
        let mut guard = pool
            .lock()
            .map_err(|_| "the shared acp pool lock was poisoned".to_string())?;
        guard.acquire_leased_slot(key, spec)
    };

    if let Err(err) = daemon.ensure_initialized(
        spawner.as_ref(),
        program,
        args,
        cwd,
        extra_env,
        spec.env_to_strip,
    ) {
        daemon.release_lease();
        if let Ok(mut guard) = pool.lock() {
            guard.remove_if_same(key, &daemon);
        }
        return Err(err);
    }

    Ok(daemon)
}

/// Session transport backed by one logical ACP session inside a multiplexed
/// [`GenericAcpDaemonPool`].
pub struct PooledAcpSessionHandle {
    spec: &'static AcpLaunchSpec,
    controls: PersistentControls,
    applied_controls: PersistentControls,
    available_models: Vec<String>,
    available_thought_levels: Option<Vec<String>>,
    program: Option<PathBuf>,
    pool: Option<Arc<Mutex<GenericAcpDaemonPool>>>,
    daemon: Option<Arc<GenericAcpDaemon>>,
    session_id: Option<String>,
    mailbox: Option<Arc<Mutex<SessionMailbox>>>,
    event_cv: Option<Arc<Condvar>>,
    resume: Arc<Mutex<Option<String>>>,
    stopping: bool,
    spawns: u32,
}

impl PooledAcpSessionHandle {
    pub fn new(spec: &'static AcpLaunchSpec, controls: PersistentControls) -> Self {
        Self::with_program(spec, controls, None)
    }

    pub fn with_program(
        spec: &'static AcpLaunchSpec,
        controls: PersistentControls,
        program: Option<PathBuf>,
    ) -> Self {
        Self {
            spec,
            applied_controls: controls.clone(),
            controls,
            available_models: Vec::new(),
            available_thought_levels: None,
            program,
            pool: None,
            daemon: None,
            session_id: None,
            mailbox: None,
            event_cv: None,
            resume: Arc::new(Mutex::new(None)),
            stopping: false,
            spawns: 0,
        }
    }

    pub fn with_pool(
        spec: &'static AcpLaunchSpec,
        controls: PersistentControls,
        pool: Arc<Mutex<GenericAcpDaemonPool>>,
        program: Option<PathBuf>,
    ) -> Self {
        let mut handle = Self::with_program(spec, controls, program);
        handle.pool = Some(pool);
        handle
    }

    /// Blocks up to `timeout` waiting for new transport events to arrive in this
    /// session's mailbox, returning immediately when events are already queued.
    pub fn wait_for_events_notify(&self, timeout: Duration) {
        if self.stopping || timeout.is_zero() {
            return;
        }
        let (Some(mailbox), Some(event_cv)) = (&self.mailbox, &self.event_cv) else {
            return;
        };
        let Ok(guard) = mailbox.lock() else {
            return;
        };
        if !guard.events.is_empty() || guard.pending_available_commands.is_some() {
            return;
        }
        let _ = event_cv.wait_timeout(guard, timeout);
    }

    fn target_pool(&self) -> &Mutex<GenericAcpDaemonPool> {
        match &self.pool {
            Some(custom) => custom.as_ref(),
            None => global_acp_pool(),
        }
    }

    fn apply_config_option(
        spec: &'static AcpLaunchSpec,
        daemon: &GenericAcpDaemon,
        session_id: &str,
        config_id: &str,
        value: &str,
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<Value, String> {
        let id = daemon.alloc_id();
        let line = format_set_config_option_line(
            id,
            session_id,
            config_id,
            value,
            spec.models.wrapped_config_value,
        );
        let resp = daemon.call_rpc(id, &line, ACP_HANDSHAKE_TIMEOUT)?;
        if resp.get("error").is_some() {
            let code = resp.pointer("/error/code").and_then(Value::as_i64);
            let detail = rpc_error_text(&resp);
            if code == Some(-32601) {
                if let Some(mb) = mailbox {
                    if let Ok(mut guard) = mb.lock() {
                        push_bounded(
                            &mut guard.events,
                            TransportEvent::Notice(bounded_notice(&format!(
                                "{} acp ignored config `{config_id}`: {detail}",
                                spec.id
                            ))),
                        );
                    }
                }
                return Ok(Value::Null);
            }
            return Err(format!(
                "{} acp rejected config option `{config_id}` (`{value}`): {detail}",
                spec.id
            ));
        }
        Ok(resp)
    }

    #[allow(clippy::too_many_arguments)]
    fn apply_controls_to_session(
        spec: &'static AcpLaunchSpec,
        daemon: &GenericAcpDaemon,
        session_id: &str,
        controls: &PersistentControls,
        previous: Option<&PersistentControls>,
        available_models: &mut Vec<String>,
        available_thought_levels: &mut Option<Vec<String>>,
        mailbox: Option<&Arc<Mutex<SessionMailbox>>>,
    ) -> Result<(), String> {
        let model = controls
            .model
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let prev_model = previous.and_then(|p| {
            p.model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
        if let Some(model_val) = model {
            if previous.is_none() || prev_model != Some(model_val) {
                let resp = Self::apply_config_option(
                    spec,
                    daemon,
                    session_id,
                    spec.models.config_option_id,
                    model_val,
                    mailbox,
                )?;
                if let Some((next_models, next_thoughts)) = extract_config_options_snapshot(&resp) {
                    if !next_models.is_empty() {
                        *available_models = next_models;
                    }
                    *available_thought_levels = Some(next_thoughts);
                }
            }
        }

        if let Some(effort_cfg) = spec.models.effort_config_option_id {
            let effort = controls
                .effort
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let prev_effort = previous.and_then(|p| {
                p.effort
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            });
            if let Some(effort_val) = effort {
                if previous.is_none() || prev_effort != Some(effort_val) {
                    let _ = Self::apply_config_option(
                        spec,
                        daemon,
                        session_id,
                        effort_cfg,
                        effort_val,
                        mailbox,
                    )?;
                }
            }
        }

        if spec.supports_session_mode && spec.permission_mode_flag.is_none() {
            let mode = controls
                .permission_mode
                .as_deref()
                .and_then(|raw| spec.permission_modes.resolve_strict(raw));
            let prev_mode = previous
                .and_then(|p| p.permission_mode.as_deref())
                .and_then(|raw| spec.permission_modes.resolve_strict(raw));
            if let Some(mode_val) = mode {
                if previous.is_none() || prev_mode != Some(mode_val) {
                    if let Some(mode_cfg) = spec.models.mode_config_option_id {
                        let resp = Self::apply_config_option(
                            spec,
                            daemon,
                            session_id,
                            mode_cfg,
                            mode_val,
                            mailbox,
                        )?;
                        if resp.is_null() {
                            let mode_id = daemon.alloc_id();
                            let _ = daemon.call_rpc(
                                mode_id,
                                &format_set_mode_line(mode_id, session_id, mode_val),
                                ACP_HANDSHAKE_TIMEOUT,
                            );
                        }
                    } else {
                        let mode_id = daemon.alloc_id();
                        let _ = daemon.call_rpc(
                            mode_id,
                            &format_set_mode_line(mode_id, session_id, mode_val),
                            ACP_HANDSHAKE_TIMEOUT,
                        )?;
                    }
                }
            }
        }

        Ok(())
    }

    fn close_session_internal(&mut self, wait_close_ack: bool) {
        self.stopping = true;
        self.available_models.clear();
        self.available_thought_levels = None;
        let Some(daemon) = self.daemon.take() else {
            self.session_id = None;
            self.mailbox = None;
            self.event_cv = None;
            return;
        };
        let session_id = self.session_id.take();
        self.mailbox = None;
        self.event_cv = None;

        if let Some(sid) = session_id {
            if !daemon.is_eof() {
                let close_id = daemon.alloc_id();
                let close_frame = format_close_line(close_id, &sid);
                if wait_close_ack {
                    let _ = daemon.call_rpc(close_id, &close_frame, ACP_CLOSE_TIMEOUT);
                } else {
                    let _ = daemon.write_raw(&close_frame);
                }
            }
            daemon.unregister_session(&sid);
        }
        daemon.release_lease();
    }
}

impl fmt::Debug for PooledAcpSessionHandle {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter
            .debug_struct("PooledAcpSessionHandle")
            .field("provider", &self.spec.id)
            .field("controls", &self.controls)
            .field("session_id", &self.session_id)
            .field("spawns", &self.spawns)
            .field("stopping", &self.stopping)
            .finish()
    }
}

impl SessionTransport for PooledAcpSessionHandle {
    fn spawn(&mut self, spec: &TransportSpec) -> Result<(), String> {
        if !spec.driver.eq_ignore_ascii_case(self.spec.id) {
            return Err(format!(
                "{} does not match pooled ACP spec `{}`",
                spec.driver, self.spec.id
            ));
        }
        if self.session_id.is_some() && !self.stopping && self.is_alive() {
            return Err(format!("the {} acp session is already running", self.spec.id));
        }
        if self.daemon.is_some() {
            self.close_session_internal(false);
        }

        let program = match self.program.clone() {
            Some(program) => program,
            None => resolve_acp_program(self.spec)?,
        };
        let pool_key = pool_key_for_spec(
            self.spec,
            spec.working_directory.as_deref(),
            &spec.extra_env,
            self.controls.permission_mode.as_deref(),
        );
        let args = self
            .spec
            .build_args(self.controls.permission_mode.as_deref());
        let daemon_cwd = spec.working_directory.as_deref().map(Path::new);
        let daemon_env = shared_daemon_env_for_spec(self.spec, &spec.extra_env);
        let mut daemon = acquire_or_create_daemon(
            self.target_pool(),
            &pool_key,
            self.spec,
            &program,
            &args,
            daemon_cwd,
            &daemon_env,
        )?;

        let session_cwd = spec
            .working_directory
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(".");
        let requested_resume = spec
            .resume_handle
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let (session_id, mailbox, event_cv, open_response) = if let Some(ref handle) = requested_resume {
            let mut loaded: Option<(String, Arc<Mutex<SessionMailbox>>, Arc<Condvar>, Value)> = None;
            for attempt in 0..2 {
                let (mailbox, event_cv) = daemon.register_session_with_cv(handle);
                let open_id = daemon.alloc_id();
                let open_line = format_session_load_line(open_id, handle, session_cwd);
                match daemon.call_rpc(open_id, &open_line, ACP_SESSION_LOAD_TIMEOUT) {
                    Ok(resp) if resp.get("error").is_none() => {
                        let resolved_sid = session_id_of(&resp).unwrap_or_else(|| handle.clone());
                        let (final_mb, final_cv) = if resolved_sid != *handle {
                            daemon.unregister_session(handle);
                            daemon.register_session_with_cv(&resolved_sid)
                        } else {
                            (mailbox, event_cv)
                        };
                        if let Ok(mut mb) = final_mb.lock() {
                            mb.events.retain(|ev| matches!(ev, TransportEvent::Exit { .. }));
                        }
                        loaded = Some((resolved_sid, final_mb, final_cv, resp));
                        break;
                    }
                    Ok(resp) => {
                        let err_text = rpc_error_text(&resp);
                        daemon.unregister_session(handle);
                        daemon.release_lease();
                        crate::logger::log_session_diag(&format!(
                            "acp_pool_session_load_refused provider={} handle={} reason={}",
                            self.spec.id, handle, err_text
                        ));
                        return Err(format!(
                            "{} acp refused session/load: {}",
                            self.spec.id, err_text
                        ));
                    }
                    Err(err) => {
                        let dead_daemon = daemon.is_eof()
                            || (!err.contains("did not answer within") && !err.contains("poisoned"));
                        daemon.unregister_session(handle);
                        daemon.release_lease();
                        if attempt == 0 && dead_daemon {
                            crate::logger::log_session_diag(&format!(
                                "acp_pool_session_load_retry_eof provider={} handle={} reason={}",
                                self.spec.id, handle, err
                            ));
                            if let Ok(mut guard) = self.target_pool().lock() {
                                guard.remove_if_same(&pool_key, &daemon);
                            }
                            daemon = acquire_or_create_daemon(
                                self.target_pool(),
                                &pool_key,
                                self.spec,
                                &program,
                                &args,
                                daemon_cwd,
                                &daemon_env,
                            )?;
                            continue;
                        }
                        crate::logger::log_session_diag(&format!(
                            "acp_pool_session_load_failed provider={} handle={} dead_daemon={} reason={}",
                            self.spec.id, handle, dead_daemon, err
                        ));
                        return Err(err);
                    }
                }
            }
            match loaded {
                Some(ok) => ok,
                None => {
                    return Err(format!("{} acp session/load did not complete", self.spec.id));
                }
            }
        } else {
            let open_id = daemon.alloc_id();
            let open_line = format_session_new_line(open_id, session_cwd);
            let resp = match daemon.call_rpc(open_id, &open_line, ACP_HANDSHAKE_TIMEOUT) {
                Ok(resp) if resp.get("error").is_none() => resp,
                Ok(resp) => {
                    daemon.release_lease();
                    return Err(format!(
                        "{} acp refused session/new: {}",
                        self.spec.id,
                        rpc_error_text(&resp)
                    ));
                }
                Err(err) => {
                    daemon.release_lease();
                    return Err(err);
                }
            };
            let Some(sid) = session_id_of(&resp) else {
                daemon.release_lease();
                return Err(format!(
                    "{} acp session/new did not return a sessionId",
                    self.spec.id
                ));
            };
            let (mailbox, event_cv) = daemon.register_session_with_cv(&sid);
            (sid, mailbox, event_cv, resp)
        };

        let (mut available_models, mut available_thought_levels) =
            match extract_config_options_snapshot(&open_response) {
                Some((models, thoughts)) => (models, Some(thoughts)),
                None => (Vec::new(), None),
            };

        if let Err(err) = Self::apply_controls_to_session(
            self.spec,
            &daemon,
            &session_id,
            &self.controls,
            None,
            &mut available_models,
            &mut available_thought_levels,
            Some(&mailbox),
        ) {
            if requested_resume.is_some() && !daemon.is_eof() {
                crate::logger::log_session_diag(&format!(
                    "acp_pool_post_load_controls_failed provider={} session_id={} reason={}",
                    self.spec.id, session_id, err
                ));
                if let Ok(mut mb) = mailbox.lock() {
                    push_bounded(
                        &mut mb.events,
                        TransportEvent::Notice(bounded_notice(&format!(
                            "Resumed {} session, but applying updated controls failed ({err}); continuing with current session controls.",
                            self.spec.id
                        ))),
                    );
                }
            } else {
                if !daemon.is_eof() {
                    let close_id = daemon.alloc_id();
                    let _ = daemon.write_raw(&format_close_line(close_id, &session_id));
                }
                daemon.unregister_session(&session_id);
                daemon.release_lease();
                return Err(err);
            }
        }

        if let Ok(mut resume) = self.resume.lock() {
            *resume = Some(session_id.clone());
        }
        self.daemon = Some(daemon);
        self.session_id = Some(session_id);
        self.mailbox = Some(mailbox);
        self.event_cv = Some(event_cv);
        self.available_models = available_models;
        self.available_thought_levels = available_thought_levels;
        self.applied_controls = self.controls.clone();
        self.stopping = false;
        self.spawns += 1;
        Ok(())
    }

    fn write_turn(&mut self, prompt: &str) -> Result<(), String> {
        if self.stopping {
            return Err(format!("the {} acp session is already stopped", self.spec.id));
        }
        let Some(daemon) = self.daemon.clone() else {
            return Err(format!("the {} acp session has not spawned", self.spec.id));
        };
        let Some(session_id) = self.session_id.clone() else {
            return Err(format!("the {} acp session has no sessionId", self.spec.id));
        };
        let Some(mailbox) = self.mailbox.clone() else {
            return Err(format!("the {} acp session has no mailbox", self.spec.id));
        };
        if daemon.is_eof() {
            return Err(format!(
                "the shared {} acp daemon ended before the turn",
                self.spec.id
            ));
        }

        if self.applied_controls != self.controls {
            Self::apply_controls_to_session(
                self.spec,
                &daemon,
                &session_id,
                &self.controls,
                Some(&self.applied_controls),
                &mut self.available_models,
                &mut self.available_thought_levels,
                Some(&mailbox),
            )?;
            self.applied_controls = self.controls.clone();
        }

        let prompt_id = daemon.alloc_id();
        {
            if let Ok(mut mb) = mailbox.lock() {
                mb.events.retain(|ev| {
                    matches!(ev, TransportEvent::Exit { .. } | TransportEvent::Notice(_))
                });
                mb.in_flight_prompt_id = Some(prompt_id);
                mb.prompt_settled = false;
            }
            if let Ok(mut reg) = daemon.state.sessions.lock() {
                reg.prompt_owners.insert(prompt_id, session_id.clone());
            }
        }

        let frame = format_prompt_line(prompt_id, &session_id, prompt);
        if let Err(err) = daemon.write_raw(&frame) {
            if let Ok(mut mb) = mailbox.lock() {
                if mb.in_flight_prompt_id == Some(prompt_id) {
                    mb.in_flight_prompt_id = None;
                }
            }
            if let Ok(mut reg) = daemon.state.sessions.lock() {
                reg.prompt_owners.remove(&prompt_id);
            }
            return Err(err);
        }
        Ok(())
    }

    fn write_frame(&mut self, frame: &str) -> Result<(), String> {
        if self.stopping {
            return Err(format!("the {} acp session is already stopped", self.spec.id));
        }
        let Some(daemon) = &self.daemon else {
            return Err(format!("the {} acp session has no active daemon", self.spec.id));
        };
        daemon.write_normalized_frame(frame)
    }

    fn interrupt(&mut self) -> Result<(), String> {
        if self.stopping {
            return Ok(());
        }
        let has_in_flight = self
            .mailbox
            .as_ref()
            .and_then(|mb| mb.lock().ok().map(|g| g.in_flight_prompt_id.is_some()))
            .unwrap_or(false);
        if has_in_flight {
            if let (Some(daemon), Some(sid)) = (&self.daemon, &self.session_id) {
                if !daemon.is_eof() {
                    let _ = daemon.write_raw(&format_cancel_line(sid));
                }
            }
        }
        self.close_session_internal(true);
        Ok(())
    }

    fn stop(&mut self) -> Result<(), String> {
        if self.stopping && self.daemon.is_none() {
            return Ok(());
        }
        self.close_session_internal(true);
        Ok(())
    }

    fn spawn_count(&self) -> u32 {
        self.spawns
    }

    fn resume_handle(&self) -> Option<String> {
        self.resume.lock().ok().and_then(|guard| guard.clone())
    }

    fn drain(&mut self) -> Vec<TransportEvent> {
        let Some(mailbox) = &self.mailbox else {
            return Vec::new();
        };
        mailbox
            .lock()
            .map(|mut mb| {
                let mut out = Vec::new();
                if let Some(cmds) = mb.pending_available_commands.take() {
                    out.push(TransportEvent::AvailableCommands(cmds));
                }
                out.extend(mb.events.drain(..));
                out
            })
            .unwrap_or_default()
    }

    fn is_alive(&self) -> bool {
        if self.spawns == 0 {
            return !self.stopping;
        }
        if self.stopping {
            return false;
        }
        match (&self.daemon, &self.session_id) {
            (Some(daemon), Some(sid)) => daemon.is_alive() && daemon.has_session(sid),
            _ => false,
        }
    }

    fn controls(&self) -> Option<PersistentControls> {
        Some(self.controls.clone())
    }

    fn update_controls(&mut self, next: &PersistentControls) -> bool {
        if self.spawns == 0 {
            self.controls = next.clone();
            self.applied_controls = next.clone();
            return true;
        }
        if !self.is_alive() {
            return false;
        }
        if self.spec.permission_mode_flag.is_some()
            && self.controls.permission_mode != next.permission_mode
        {
            return false;
        }
        if self.controls == *next {
            return true;
        }
        let (Some(daemon), Some(session_id)) = (&self.daemon, &self.session_id) else {
            return false;
        };
        match Self::apply_controls_to_session(
            self.spec,
            daemon,
            session_id,
            next,
            Some(&self.controls),
            &mut self.available_models,
            &mut self.available_thought_levels,
            self.mailbox.as_ref(),
        ) {
            Ok(()) => {
                self.controls = next.clone();
                self.applied_controls = next.clone();
                true
            }
            Err(err) => {
                if !daemon.is_eof() {
                    crate::logger::log_session_diag(&format!(
                        "acp_pool_live_controls_failed provider={} session_id={} reason={}",
                        self.spec.id, session_id, err
                    ));
                    if let Some(mb) = self.mailbox.as_ref() {
                        if let Ok(mut guard) = mb.lock() {
                            push_bounded(
                                &mut guard.events,
                                TransportEvent::Notice(bounded_notice(&format!(
                                    "Could not update {} controls in-place ({err}); keeping warm session active.",
                                    self.spec.id
                                ))),
                            );
                        }
                    }
                    self.controls = next.clone();
                    self.applied_controls = next.clone();
                    true
                } else {
                    false
                }
            }
        }
    }

    fn is_multiplexed(&self) -> bool {
        true
    }

    fn event_waiter(&self) -> Option<Arc<dyn Fn(Duration) + Send + Sync>> {
        if self.stopping {
            return None;
        }
        let mailbox = Arc::clone(self.mailbox.as_ref()?);
        let event_cv = Arc::clone(self.event_cv.as_ref()?);
        Some(Arc::new(move |timeout: Duration| {
            if timeout.is_zero() {
                return;
            }
            let Ok(guard) = mailbox.lock() else {
                return;
            };
            if !guard.events.is_empty() || guard.pending_available_commands.is_some() {
                return;
            }
            let _ = event_cv.wait_timeout(guard, timeout);
        }))
    }
}

impl Drop for PooledAcpSessionHandle {
    fn drop(&mut self) {
        if self.daemon.is_some() {
            self.close_session_internal(false);
        }
    }
}
