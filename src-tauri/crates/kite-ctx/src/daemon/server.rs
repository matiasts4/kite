//! Resident `kite-ctxd` server hosting warm `ContextEngine`, `WorkspaceCache`,
//! and pluggable RPC extensions for graph & capsule handlers.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use parking_lot::RwLock;
use serde_json::{json, Value};

use crate::daemon::client;
use crate::daemon::protocol::{
    read_json_frame, write_json_frame, DaemonRequest, DaemonResponse, DaemonStatusSnapshot,
    DAEMON_PROTOCOL_VERSION,
};
use crate::daemon::transport::{DaemonEndpoint, DaemonListener, ReadWriteStream};
use crate::error::Result;
use crate::hooks::{evaluate_hook_input, evaluate_pre_tool_use_json, AgentTarget};
use crate::snapshot::{evaluate_session_start_input, SnapshotOptions};
use crate::tools::batch_search::{execute_batch_search, BatchSearchRequest};
use crate::workspace_cache;
use crate::ContextEngine;

/// Pluggable RPC extension trait for Wave 2 graph and context-capsule methods.
pub trait DaemonRpcExtension: Send + Sync {
    fn handle(
        &self,
        method: &str,
        params: &Value,
        engine: &ContextEngine,
    ) -> Option<Result<Value>>;
}

/// Configuration for [`DaemonServer`].
#[derive(Debug, Clone)]
pub struct DaemonServerConfig {
    pub endpoint: String,
    pub idle_timeout: Option<Duration>,
    pub max_watched_roots: usize,
}

impl Default for DaemonServerConfig {
    fn default() -> Self {
        Self {
            endpoint: DaemonEndpoint::default_endpoint(),
            idle_timeout: Some(Duration::from_secs(30 * 60)),
            max_watched_roots: workspace_cache::MAX_WATCHED_ROOTS,
        }
    }
}

struct SharedState {
    engine: ContextEngine,
    endpoint: String,
    running: Arc<AtomicBool>,
    started_at: Instant,
    requests_served: AtomicU64,
    last_activity_epoch_ms: AtomicU64,
    watched_roots: RwLock<Vec<PathBuf>>,
    max_watched_roots: usize,
    extension: Option<Arc<dyn DaemonRpcExtension>>,
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

impl SharedState {
    fn status_snapshot(&self) -> DaemonStatusSnapshot {
        let stats = workspace_cache::global().stats();
        DaemonStatusSnapshot {
            pid: std::process::id(),
            engine_version: env!("CARGO_PKG_VERSION").to_string(),
            protocol_version: DAEMON_PROTOCOL_VERSION,
            uptime_secs: self.started_at.elapsed().as_secs(),
            requests_served: self.requests_served.load(Ordering::Relaxed),
            watched_roots: stats.watched_roots,
            cached_files: stats.cached_files,
            cached_trees: stats.cached_trees,
            content_bytes: stats.content_bytes,
            endpoint: self.endpoint.clone(),
        }
    }

    fn record_watched_root(&self, raw_root: &Path) -> (PathBuf, bool, usize) {
        let canonical = raw_root
            .canonicalize()
            .unwrap_or_else(|_| raw_root.to_path_buf());
        let watching = workspace_cache::global()
            .begin_watched_walk(&canonical)
            .is_some();
        if watching {
            let mut roots = self.watched_roots.write();
            if !roots.iter().any(|r| r == &canonical) {
                if roots.len() >= self.max_watched_roots {
                    roots.remove(0);
                }
                roots.push(canonical.clone());
            }
        }
        let watched_count = workspace_cache::global().stats().watched_roots;
        (canonical, watching, watched_count)
    }

    fn dispatch(&self, listener: &DaemonListener, req: &DaemonRequest) -> DaemonResponse {
        let started = Instant::now();
        self.last_activity_epoch_ms
            .store(now_epoch_ms(), Ordering::Relaxed);
        self.requests_served.fetch_add(1, Ordering::Relaxed);

        let result: Result<Value> = match req.method.as_str() {
            "ping" => Ok(json!({
                "pong": true,
                "pid": std::process::id(),
                "engine_version": env!("CARGO_PKG_VERSION"),
            })),
            "status" => serde_json::to_value(self.status_snapshot()).map_err(Into::into),
            "shutdown" => {
                self.running.store(false, Ordering::Release);
                listener.wake_accept();
                Ok(json!({ "shutting_down": true }))
            }
            "watch_root" => {
                let raw = req
                    .params
                    .get("cwd")
                    .or_else(|| req.params.get("root"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                if raw.trim().is_empty() {
                    Err(crate::error::CtxError::InvalidInput(
                        "watch_root requires 'cwd' or 'root'".to_string(),
                    ))
                } else {
                    let (root, watching, watched_roots) =
                        self.record_watched_root(Path::new(raw.trim()));
                    Ok(json!({
                        "root": root.to_string_lossy(),
                        "watching": watching,
                        "watched_roots": watched_roots,
                    }))
                }
            }
            "workspace_stats" => {
                let s = workspace_cache::global().stats();
                Ok(json!({
                    "enabled": s.enabled,
                    "watched_roots": s.watched_roots,
                    "cached_trees": s.cached_trees,
                    "cached_files": s.cached_files,
                    "content_bytes": s.content_bytes,
                    "max_content_bytes": s.max_content_bytes,
                    "tree_hits": s.tree_hits,
                    "tree_misses": s.tree_misses,
                    "content_hits": s.content_hits,
                    "content_misses": s.content_misses,
                }))
            }
            "batch_search" => match serde_json::from_value::<BatchSearchRequest>(req.params.clone())
            {
                Ok(search_req) => {
                    let cwd_key = search_req.cwd.as_deref().unwrap_or("").trim().to_string();
                    let mutation_seq = if !cwd_key.is_empty() {
                        let (canon, _, _) = self.record_watched_root(Path::new(&cwd_key));
                        workspace_cache::global().watcher_epoch_for(&canon).map(|(_, _, seq)| seq).unwrap_or(0)
                    } else {
                        0
                    };
                    let canonical_params = crate::shared_ctx::canonical_json_string(&req.params);
                    let sf_key = crate::singleflight::search_singleflight_key(
                        &cwd_key,
                        mutation_seq,
                        &canonical_params,
                    );
                    let engine = &self.engine;
                    crate::singleflight::global_singleflight_hub()
                        .searches
                        .execute(&sf_key, || {
                            let resp = execute_batch_search(Some(engine), &search_req);
                            serde_json::to_string(&resp).map_err(|e| e.to_string())
                        })
                        .map_err(crate::error::CtxError::InvalidInput)
                        .and_then(|out| serde_json::from_str(&out.value).map_err(Into::into))
                }
                Err(err) => Err(err.into()),
            },
            "hook_session_start" => {
                let stdin_json = req
                    .params
                    .get("stdin_json")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| req.params.to_string());
                let output = evaluate_session_start_input(&stdin_json, &SnapshotOptions::default());
                Ok(json!({ "output": output }))
            }
            "hook_pre_tool_use" => {
                let stdin_json = req
                    .params
                    .get("stdin_json")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| req.params.to_string());
                let output = evaluate_pre_tool_use_json(&stdin_json);
                Ok(json!({ "output": output }))
            }
            "hook_rewrite" => {
                let agent = req
                    .params
                    .get("agent")
                    .and_then(|v| v.as_str())
                    .and_then(|s| AgentTarget::parse(s).ok());
                let stdin_json = req
                    .params
                    .get("stdin_json")
                    .and_then(|v| v.as_str())
                    .unwrap_or("{}");
                let cmd_override = req.params.get("command").and_then(|v| v.as_str());
                let output = evaluate_hook_input(agent, stdin_json, cmd_override);
                Ok(json!({ "output": output }))
            }
            other => {
                if let Some(ref ext) = self.extension {
                    match ext.handle(other, &req.params, &self.engine) {
                        Some(res) => res,
                        None => Err(crate::error::CtxError::InvalidInput(format!(
                            "unknown daemon method: {other}"
                        ))),
                    }
                } else {
                    Err(crate::error::CtxError::InvalidInput(format!(
                        "unknown daemon method: {other}"
                    )))
                }
            }
        };

        let elapsed_us = started.elapsed().as_micros() as u64;
        match result {
            Ok(val) => DaemonResponse::ok(req.id, elapsed_us, val),
            Err(err) => DaemonResponse::err(req.id, elapsed_us, err.to_string()),
        }
    }
}

fn serve_connection(
    mut stream: Box<dyn ReadWriteStream>,
    state: Arc<SharedState>,
    listener: Arc<DaemonListener>,
) {
    loop {
        let req: DaemonRequest = match read_json_frame(&mut *stream) {
            Ok(Some(req)) => req,
            Ok(None) => break,
            Err(err) => {
                let resp = DaemonResponse::err(0, 0, format!("frame error: {err}"));
                let _ = write_json_frame(&mut *stream, &resp);
                break;
            }
        };
        let resp = state.dispatch(&listener, &req);
        if write_json_frame(&mut *stream, &resp).is_err() {
            break;
        }
        if !state.running.load(Ordering::Acquire) {
            break;
        }
    }
}

fn run_accept_loop(
    state: Arc<SharedState>,
    listener: Arc<DaemonListener>,
    idle_timeout: Option<Duration>,
) {
    let mut workers: Vec<JoinHandle<()>> = Vec::new();
    let idle_watcher = idle_timeout.map(|timeout| {
        let state_bg = Arc::clone(&state);
        let listener_bg = Arc::clone(&listener);
        std::thread::spawn(move || {
            let step = Duration::from_millis(50).min(timeout);
            while state_bg.running.load(Ordering::Acquire) {
                std::thread::sleep(step);
                if !state_bg.running.load(Ordering::Acquire) {
                    break;
                }
                let last = state_bg.last_activity_epoch_ms.load(Ordering::Relaxed);
                let elapsed_ms = now_epoch_ms().saturating_sub(last);
                if elapsed_ms >= timeout.as_millis() as u64 {
                    state_bg.running.store(false, Ordering::Release);
                    listener_bg.wake_accept();
                    break;
                }
            }
        })
    });

    while state.running.load(Ordering::Acquire) {
        match listener.accept(&state.running) {
            Ok(Some(stream)) => {
                let st = Arc::clone(&state);
                let li = Arc::clone(&listener);
                workers.retain(|h| !h.is_finished());
                workers.push(std::thread::spawn(move || {
                    serve_connection(stream, st, li);
                }));
            }
            Ok(None) => break,
            Err(_) => {
                if !state.running.load(Ordering::Acquire) {
                    break;
                }
                std::thread::sleep(Duration::from_millis(10));
            }
        }
    }

    for handle in workers {
        let _ = handle.join();
    }
    if let Some(watcher) = idle_watcher {
        let _ = watcher.join();
    }
}

/// Handle to a background [`DaemonServer`] instance (for embedding or tests).
pub struct DaemonHandle {
    state: Arc<SharedState>,
    listener: Arc<DaemonListener>,
    accept_thread: Option<JoinHandle<()>>,
}

impl DaemonHandle {
    pub fn endpoint(&self) -> &str {
        &self.state.endpoint
    }

    pub fn status(&self) -> Result<DaemonStatusSnapshot> {
        client::status(&self.state.endpoint, Duration::from_secs(2))
    }

    pub fn stop(&mut self) {
        if self.state.running.swap(false, Ordering::AcqRel) {
            self.listener.wake_accept();
        }
        if let Some(handle) = self.accept_thread.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for DaemonHandle {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Resident `kite-ctxd` RPC server.
pub struct DaemonServer {
    config: DaemonServerConfig,
    engine: ContextEngine,
    extension: Option<Arc<dyn DaemonRpcExtension>>,
}

impl DaemonServer {
    pub fn new(config: DaemonServerConfig, engine: ContextEngine) -> Self {
        Self {
            config,
            engine,
            extension: None,
        }
    }

    pub fn with_extension(mut self, extension: Arc<dyn DaemonRpcExtension>) -> Self {
        self.extension = Some(extension);
        self
    }

    fn build_shared(&self) -> (Arc<SharedState>, Option<Duration>) {
        let state = Arc::new(SharedState {
            engine: self.engine.clone(),
            endpoint: self.config.endpoint.clone(),
            running: Arc::new(AtomicBool::new(true)),
            started_at: Instant::now(),
            requests_served: AtomicU64::new(0),
            last_activity_epoch_ms: AtomicU64::new(now_epoch_ms()),
            watched_roots: RwLock::new(Vec::new()),
            max_watched_roots: self.config.max_watched_roots.max(1),
            extension: self.extension.clone(),
        });
        (state, self.config.idle_timeout)
    }

    /// Bind immediately and run the daemon accept loop on a background thread.
    pub fn start_in_background(self) -> Result<DaemonHandle> {
        let listener = Arc::new(DaemonListener::bind(&self.config.endpoint)?);
        let (state, idle_timeout) = self.build_shared();
        let st = Arc::clone(&state);
        let li = Arc::clone(&listener);
        let accept_thread = std::thread::spawn(move || {
            run_accept_loop(st, li, idle_timeout);
        });
        Ok(DaemonHandle {
            state,
            listener,
            accept_thread: Some(accept_thread),
        })
    }

    /// Bind and block until `shutdown` RPC or `idle_timeout` terminates the daemon.
    pub fn run_blocking(self) -> Result<()> {
        let listener = Arc::new(DaemonListener::bind(&self.config.endpoint)?);
        let (state, idle_timeout) = self.build_shared();
        run_accept_loop(state, listener, idle_timeout);
        Ok(())
    }
}
