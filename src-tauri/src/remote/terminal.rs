use crate::remote::events::RemoteEventBus;
use crate::remote::rpc::{blocking, opt_str, RpcContext, RpcError};
use crate::remote::terminal_sanitize::{
    probe_process_cwd, AdaptiveCwdPoller, ReplayRing, TerminalOutputSanitizer,
};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

pub const MAX_REMOTE_TERMINALS: usize = 8;
const START_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_PTY_EVENT_CHUNK_BYTES: usize = 16 * 1024;

struct RemoteTerminalEntry {
    events: Arc<RemoteEventBus>,
    seq: AtomicU64,
    sanitizer: Mutex<TerminalOutputSanitizer>,
    replay_ring: Mutex<ReplayRing>,
    cwd_poller: Mutex<AdaptiveCwdPoller>,
    controller_device_id: Mutex<String>,
    root_pid: Mutex<Option<u32>>,
    initial_cwd: String,
    current_cwd: Mutex<String>,
    workspace_id: Option<String>,
    cols: AtomicU16,
    rows: AtomicU16,
    created_at_ms: i64,
}

static REMOTE_TERMINALS: OnceLock<Mutex<HashMap<String, Arc<RemoteTerminalEntry>>>> =
    OnceLock::new();
static ACTIVE_REMOTE_TERMINAL_COUNT: AtomicUsize = AtomicUsize::new(0);

fn registry() -> &'static Mutex<HashMap<String, Arc<RemoteTerminalEntry>>> {
    REMOTE_TERMINALS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn current_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn active_remote_terminal_count() -> usize {
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .len()
}

pub fn is_remote_terminal(session_id: &str) -> bool {
    if ACTIVE_REMOTE_TERMINAL_COUNT.load(Ordering::Acquire) == 0 {
        return false;
    }
    registry()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .contains_key(session_id)
}

pub(crate) fn extract_session_id(params: &Value) -> Result<String, RpcError> {
    opt_str(params, "sessionId")
        .or_else(|| opt_str(params, "terminalId"))
        .ok_or_else(|| RpcError::invalid_params("sessionId (or terminalId) is required."))
}

/// Called from `crate::terminal::lifecycle::spawn_pty_reader` whenever raw PTY bytes arrive.
/// Uses an atomic fast-path so local-only sessions incur zero lock overhead.
pub fn on_pty_output(session_id: &str, bytes: &[u8]) {
    if bytes.is_empty() || ACTIVE_REMOTE_TERMINAL_COUNT.load(Ordering::Acquire) == 0 {
        return;
    }
    let entry = {
        let guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(session_id).cloned()
    };
    let Some(entry) = entry else {
        return;
    };

    let sanitized = {
        let mut sanitizer = entry.sanitizer.lock().unwrap_or_else(|e| e.into_inner());
        sanitizer.sanitize(bytes)
    };
    if sanitized.is_empty() {
        return;
    }

    {
        let mut ring = entry.replay_ring.lock().unwrap_or_else(|e| e.into_inner());
        ring.push(&sanitized);
    }

    for chunk in sanitized.chunks(MAX_PTY_EVENT_CHUNK_BYTES) {
        let seq = entry.seq.fetch_add(1, Ordering::Relaxed) + 1;
        let payload = match std::str::from_utf8(chunk) {
            Ok(utf8) => json!({
                "sessionId": session_id,
                "seq": seq,
                "data": utf8,
            }),
            Err(_) => json!({
                "sessionId": session_id,
                "seq": seq,
                "data": String::from_utf8_lossy(chunk),
                "bytesBase64": crate::terminal::to_base64(chunk),
            }),
        };
        entry.events.publish("terminal.output", payload);
    }

    let now = Instant::now();
    let should_probe = {
        let mut poller = entry.cwd_poller.lock().unwrap_or_else(|e| e.into_inner());
        poller.mark_output();
        if poller.should_poll(now) {
            poller.begin_poll(now);
            true
        } else {
            false
        }
    };
    if should_probe {
        let pid = *entry.root_pid.lock().unwrap_or_else(|e| e.into_inner());
        let probed = pid.and_then(probe_process_cwd);
        let changed = {
            let mut poller = entry.cwd_poller.lock().unwrap_or_else(|e| e.into_inner());
            poller.finish_poll(probed.clone())
        };
        if changed {
            if let Some(new_cwd) = probed {
                *entry.current_cwd.lock().unwrap_or_else(|e| e.into_inner()) = new_cwd.clone();
                entry.events.publish(
                    "terminal.cwd",
                    json!({
                        "sessionId": session_id,
                        "cwd": new_cwd,
                    }),
                );
            }
        }
    }
}

/// Called from `crate::terminal::lifecycle::spawn_pty_reader` when a PTY exits naturally.
pub fn on_pty_exit(session_id: &str, exit_code: Option<i64>) {
    if ACTIVE_REMOTE_TERMINAL_COUNT.load(Ordering::Acquire) == 0 {
        return;
    }
    let entry = {
        let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        let removed = guard.remove(session_id);
        if removed.is_some() {
            ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
        }
        removed
    };
    if let Some(entry) = entry {
        entry.events.publish(
            "terminal.exit",
            json!({
                "sessionId": session_id,
                "exitCode": exit_code,
                "reason": "exited",
            }),
        );
    }
}

/// Immediately terminates every active remote PTY session (for example when ESTOP activates).
pub fn kill_all_remote_terminals(reason: &str) -> usize {
    if ACTIVE_REMOTE_TERMINAL_COUNT.load(Ordering::Acquire) == 0 {
        return 0;
    }
    let drained: Vec<(String, Arc<RemoteTerminalEntry>)> = {
        let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        let items: Vec<_> = guard.drain().collect();
        ACTIVE_REMOTE_TERMINAL_COUNT.store(0, Ordering::Release);
        items
    };
    let killed = drained.len();
    for (session_id, entry) in drained {
        let _ = crate::terminal::terminate_terminal_local_sync(json!({
            "sessionId": session_id,
            "preserveState": false,
        }));
        entry.events.publish(
            "terminal.exit",
            json!({
                "sessionId": session_id,
                "exitCode": Value::Null,
                "reason": reason,
            }),
        );
    }
    killed
}

fn validate_session_id(raw: &str) -> Result<String, RpcError> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 128
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
    {
        return Err(RpcError::invalid_params(
            "sessionId must be 1..=128 ASCII alphanumeric, '-', '_', or '.' characters.",
        ));
    }
    Ok(trimmed.to_string())
}

fn resolve_terminal_cwd(
    workspace_id: Option<&str>,
    cwd_param: Option<&str>,
) -> Result<PathBuf, RpcError> {
    if let Some(ws_id) = workspace_id {
        if let Some(path_str) = crate::persist::workspace_path(ws_id) {
            let pb = PathBuf::from(path_str);
            if pb.is_dir() {
                return Ok(pb);
            }
        }
        return Err(RpcError::new(
            "not_a_repository",
            format!("Workspace '{ws_id}' is not registered or its directory was not found."),
        ));
    }
    if let Some(cwd) = cwd_param {
        let pb = PathBuf::from(cwd);
        if pb.is_dir() {
            return Ok(pb);
        }
        return Err(RpcError::invalid_params(format!(
            "Directory '{cwd}' does not exist."
        )));
    }
    std::env::current_dir()
        .map_err(|e| RpcError::internal(format!("Failed resolving current directory: {e}")))
}

fn check_estop_allows_terminal(op: &str) -> Result<(), RpcError> {
    if crate::estop::is_estop_active() {
        return Err(RpcError::new(
            "estop_active",
            format!("Emergency Stop (ESTOP) is active; remote terminal '{op}' is blocked."),
        ));
    }
    Ok(())
}

pub async fn handle_terminal_rpc(
    ctx: &RpcContext,
    method: &str,
    params: Value,
) -> Result<Value, RpcError> {
    match method {
        "terminal.start" => handle_terminal_start(ctx, params).await,
        "terminal.write" => handle_terminal_write(params).await,
        "terminal.resize" => handle_terminal_resize(params).await,
        "terminal.kill" => handle_terminal_kill(params).await,
        "terminal.list" => handle_terminal_list().await,
        "terminal.attach" => handle_terminal_attach(ctx, params).await,
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown terminal RPC method '{method}'."),
        )),
    }
}

async fn handle_terminal_start(ctx: &RpcContext, params: Value) -> Result<Value, RpcError> {
    check_estop_allows_terminal("terminal.start")?;

    let session_id = match opt_str(&params, "sessionId") {
        Some(raw) => validate_session_id(&raw)?,
        None => format!("remote-term-{}", uuid::Uuid::new_v4().simple()),
    };
    let workspace_id = opt_str(&params, "workspaceId");
    let cwd_param = opt_str(&params, "cwd");
    let engine = opt_str(&params, "engine").unwrap_or_else(|| "shell".to_string());
    let cols = params
        .get("cols")
        .or_else(|| params.get("columns"))
        .and_then(Value::as_u64)
        .unwrap_or(80)
        .clamp(1, 500) as u16;
    let rows = params
        .get("rows")
        .and_then(Value::as_u64)
        .unwrap_or(24)
        .clamp(1, 200) as u16;

    let resolved_cwd = {
        let ws = workspace_id.clone();
        let cp = cwd_param.clone();
        blocking(move || resolve_terminal_cwd(ws.as_deref(), cp.as_deref())).await??
    };
    let cwd_str = resolved_cwd.to_string_lossy().into_owned();

    let (entry_arc, inserted) = {
        let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(&session_id) {
            (Arc::clone(existing), false)
        } else {
            if crate::terminal::has_local_terminal_instance(&session_id) {
                return Err(RpcError::new(
                    "forbidden",
                    format!("Session '{session_id}' belongs to a local-only terminal."),
                ));
            }
            if guard.len() >= MAX_REMOTE_TERMINALS {
                return Err(RpcError::new(
                    "terminal_limit_reached",
                    format!("Maximum of {MAX_REMOTE_TERMINALS} active remote terminals reached."),
                ));
            }
            let entry = Arc::new(RemoteTerminalEntry {
                events: Arc::clone(&ctx.events),
                seq: AtomicU64::new(0),
                sanitizer: Mutex::new(TerminalOutputSanitizer::new()),
                replay_ring: Mutex::new(ReplayRing::default()),
                cwd_poller: Mutex::new(AdaptiveCwdPoller::new(cwd_str.clone())),
                controller_device_id: Mutex::new(ctx.device_id.clone()),
                root_pid: Mutex::new(None),
                initial_cwd: cwd_str.clone(),
                current_cwd: Mutex::new(cwd_str.clone()),
                workspace_id: workspace_id.clone(),
                cols: AtomicU16::new(cols),
                rows: AtomicU16::new(rows),
                created_at_ms: current_unix_ms(),
            });
            guard.insert(session_id.clone(), Arc::clone(&entry));
            ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
            (entry, true)
        }
    };

    let req = json!({
        "sessionId": session_id,
        "workspaceId": workspace_id,
        "cwd": cwd_str,
        "engine": engine,
        "columns": cols,
        "rows": rows,
    });
    let mut start_handle =
        tokio::task::spawn_blocking(move || crate::terminal::start_terminal_local_sync(req));
    let start_res = match tokio::time::timeout(START_TIMEOUT, &mut start_handle).await {
        Ok(join_res) => join_res
            .map_err(|e| RpcError::internal(format!("Blocking terminal start failed: {e}")))?,
        Err(_) => {
            if inserted {
                let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
                guard.remove(&session_id);
                ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
            }
            let orphan_sid = session_id.clone();
            tokio::spawn(async move {
                let _ = start_handle.await;
                let _ = tokio::task::spawn_blocking(move || {
                    crate::terminal::terminate_terminal_local_sync(json!({
                        "sessionId": orphan_sid,
                        "preserveState": false,
                    }))
                })
                .await;
            });
            return Err(RpcError::new(
                "terminal_start_timeout",
                "Timed out starting remote terminal after 10s.",
            ));
        }
    };

    if let Some(err_msg) = start_res.get("error").and_then(Value::as_str) {
        if inserted {
            let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
            guard.remove(&session_id);
            ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
        }
        return Err(RpcError::internal(format!(
            "Failed starting remote terminal: {err_msg}"
        )));
    }

    if let Some(pid) = start_res
        .get("rootPid")
        .and_then(Value::as_u64)
        .map(|v| v as u32)
    {
        *entry_arc.root_pid.lock().unwrap_or_else(|e| e.into_inner()) = Some(pid);
    }

    if crate::estop::is_estop_active() {
        let _ = kill_all_remote_terminals("estop_activated");
        return Err(RpcError::new(
            "estop_active",
            "Emergency Stop (ESTOP) activated while starting remote terminal.",
        ));
    }

    Ok(json!({
        "ok": true,
        "sessionId": start_res.get("sessionId").cloned().unwrap_or_else(|| json!(session_id)),
        "attachedToExisting": start_res.get("attachedToExisting").and_then(Value::as_bool).unwrap_or(false),
        "rootPid": start_res.get("rootPid").cloned().unwrap_or(Value::Null),
        "cols": cols,
        "rows": rows,
        "cwd": cwd_str,
        "effectiveEngine": start_res.get("effectiveEngine").cloned().unwrap_or_else(|| json!(engine)),
    }))
}

async fn handle_terminal_write(params: Value) -> Result<Value, RpcError> {
    check_estop_allows_terminal("terminal.write")?;
    let session_id = extract_session_id(&params)?;
    if !is_remote_terminal(&session_id) {
        return Err(RpcError::new(
            "not_found",
            format!("Remote terminal session '{session_id}' not found."),
        ));
    }

    let raw_str = params
        .get("data")
        .or_else(|| params.get("input"))
        .and_then(Value::as_str)
        .map(str::to_string);

    if let Some(input) = raw_str {
        let byte_len = input.len();
        let sid = session_id.clone();
        let res = blocking(move || {
            crate::terminal::write_terminal_local_sync(json!({
                "sessionId": sid,
                "input": input,
            }))
        })
        .await?;
        if !res.get("ok").and_then(Value::as_bool).unwrap_or(false) {
            let msg = res
                .get("error")
                .and_then(Value::as_str)
                .unwrap_or("Failed writing to remote terminal.");
            return Err(RpcError::new("terminal_write_failed", msg));
        }
        return Ok(json!({
            "ok": true,
            "sessionId": session_id,
            "bytesWritten": byte_len,
        }));
    }

    if let Some(b64) = params.get("bytesBase64").and_then(Value::as_str) {
        let bytes = crate::terminal::decode_base64(b64)
            .ok_or_else(|| RpcError::invalid_params("bytesBase64 is not valid base64."))?;
        let byte_len = bytes.len();
        let sid = session_id.clone();
        blocking(move || {
            let inst = {
                let map = crate::terminal::get_terminals()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner());
                map.get(&sid).cloned()
            };
            let Some(inst) = inst else {
                return Err(RpcError::new("not_found", "Session not found"));
            };
            let write_res = if let Ok(mut writer) = inst.writer.lock() {
                writer
                    .write_all(&bytes)
                    .map_err(|e| RpcError::new("terminal_write_failed", e.to_string()))?;
                let _ = writer.flush();
                Ok(())
            } else {
                Err(RpcError::new(
                    "terminal_write_failed",
                    "Terminal writer unavailable",
                ))
            };
            write_res
        })
        .await??;
        return Ok(json!({
            "ok": true,
            "sessionId": session_id,
            "bytesWritten": byte_len,
        }));
    }

    Err(RpcError::invalid_params(
        "data, input, or bytesBase64 is required.",
    ))
}

async fn handle_terminal_resize(params: Value) -> Result<Value, RpcError> {
    check_estop_allows_terminal("terminal.resize")?;
    let session_id = extract_session_id(&params)?;
    let entry = {
        let guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&session_id).cloned()
    };
    let Some(entry) = entry else {
        return Err(RpcError::new(
            "not_found",
            format!("Remote terminal session '{session_id}' not found."),
        ));
    };

    let cols = params
        .get("cols")
        .or_else(|| params.get("columns"))
        .and_then(Value::as_u64)
        .ok_or_else(|| RpcError::invalid_params("cols (or columns) is required."))?;
    let rows = params
        .get("rows")
        .and_then(Value::as_u64)
        .ok_or_else(|| RpcError::invalid_params("rows is required."))?;

    if !(1..=500).contains(&cols) || !(1..=200).contains(&rows) {
        return Err(RpcError::invalid_params(
            "cols must be in 1..=500 and rows must be in 1..=200.",
        ));
    }
    let cols_u16 = cols as u16;
    let rows_u16 = rows as u16;
    let sid = session_id.clone();
    let res = blocking(move || {
        crate::terminal::resize_terminal_local_sync(json!({
            "sessionId": sid,
            "columns": cols_u16,
            "rows": rows_u16,
        }))
    })
    .await?;

    if !res.get("ok").and_then(Value::as_bool).unwrap_or(false) {
        let msg = res
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or("Failed resizing remote terminal.");
        return Err(RpcError::new("terminal_resize_failed", msg));
    }

    entry.cols.store(cols_u16, Ordering::Relaxed);
    entry.rows.store(rows_u16, Ordering::Relaxed);

    Ok(json!({
        "ok": true,
        "sessionId": session_id,
        "cols": cols_u16,
        "rows": rows_u16,
    }))
}

async fn handle_terminal_kill(params: Value) -> Result<Value, RpcError> {
    let session_id = extract_session_id(&params)?;
    let entry = {
        let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        let removed = guard.remove(&session_id);
        if removed.is_some() {
            ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
        }
        removed
    };
    let Some(entry) = entry else {
        return Err(RpcError::new(
            "not_found",
            format!("Remote terminal session '{session_id}' not found."),
        ));
    };

    let sid = session_id.clone();
    let res = blocking(move || {
        crate::terminal::terminate_terminal_local_sync(json!({
            "sessionId": sid,
            "preserveState": false,
        }))
    })
    .await?;

    entry.events.publish(
        "terminal.exit",
        json!({
            "sessionId": session_id,
            "exitCode": Value::Null,
            "reason": "killed",
        }),
    );

    Ok(json!({
        "ok": true,
        "sessionId": session_id,
        "terminated": res.get("terminated").and_then(Value::as_bool).unwrap_or(false),
    }))
}

fn refresh_entry_cwd(entry: &RemoteTerminalEntry) -> String {
    let pid = *entry.root_pid.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(probed) = pid.and_then(probe_process_cwd) {
        if !probed.is_empty() {
            *entry.current_cwd.lock().unwrap_or_else(|e| e.into_inner()) = probed.clone();
            return probed;
        }
    }
    let current = entry.current_cwd.lock().unwrap_or_else(|e| e.into_inner());
    if current.is_empty() {
        entry.initial_cwd.clone()
    } else {
        current.clone()
    }
}

async fn handle_terminal_list() -> Result<Value, RpcError> {
    let entries: Vec<(String, Arc<RemoteTerminalEntry>)> = {
        let guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        guard
            .iter()
            .map(|(k, v)| (k.clone(), Arc::clone(v)))
            .collect()
    };

    let mut terminals = Vec::with_capacity(entries.len());
    for (session_id, entry) in entries {
        let cwd = refresh_entry_cwd(&entry);
        let controller_device_id = entry
            .controller_device_id
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let root_pid = *entry.root_pid.lock().unwrap_or_else(|e| e.into_inner());
        terminals.push(json!({
            "sessionId": session_id,
            "workspaceId": entry.workspace_id,
            "cwd": cwd,
            "cols": entry.cols.load(Ordering::Relaxed),
            "rows": entry.rows.load(Ordering::Relaxed),
            "controllerDeviceId": controller_device_id,
            "rootPid": root_pid,
            "createdAtMs": entry.created_at_ms,
        }));
    }

    Ok(json!({
        "ok": true,
        "terminals": terminals,
    }))
}

async fn handle_terminal_attach(ctx: &RpcContext, params: Value) -> Result<Value, RpcError> {
    check_estop_allows_terminal("terminal.attach")?;
    let session_id = extract_session_id(&params)?;
    let force = params.get("force").and_then(Value::as_bool).unwrap_or(false);

    let entry = {
        let guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        guard.get(&session_id).cloned()
    };
    let Some(entry) = entry else {
        return Err(RpcError::new(
            "not_found",
            format!("Remote terminal session '{session_id}' not found."),
        ));
    };

    let controller_device_id = {
        let mut ctrl = entry
            .controller_device_id
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if *ctrl != ctx.device_id && !force {
            return Err(RpcError::new(
                "terminal_busy",
                format!("Remote terminal '{session_id}' is controlled by another device."),
            ));
        }
        *ctrl = ctx.device_id.clone();
        ctrl.clone()
    };

    {
        let mut poller = entry.cwd_poller.lock().unwrap_or_else(|e| e.into_inner());
        poller.on_focus_or_attach();
    }
    let cwd = refresh_entry_cwd(&entry);

    let replay = {
        let ring = entry.replay_ring.lock().unwrap_or_else(|e| e.into_inner());
        ring.snapshot_utf8()
    };

    let sid = session_id.clone();
    let snapshot_lines = blocking(move || {
        let inst = {
            let map = crate::terminal::get_terminals()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.get(&sid).cloned()
        };
        let Some(inst) = inst else {
            return Vec::new();
        };
        let Ok(mut vt) = inst.vt_engine.lock() else {
            return Vec::new();
        };
        match vt.get_snapshot_diff(0, false, None) {
            crate::vt_engine::TerminalSnapshotPollResponse::Snapshot { snapshot, .. } => snapshot
                .dirty_rows
                .into_iter()
                .map(|row| {
                    let line: String = row
                        .cells
                        .into_iter()
                        .filter(|c| c.width != 0)
                        .map(|c| c.ch)
                        .collect();
                    line.trim_end().to_string()
                })
                .collect(),
            _ => Vec::new(),
        }
    })
    .await?;

    Ok(json!({
        "ok": true,
        "sessionId": session_id,
        "cwd": cwd,
        "cols": entry.cols.load(Ordering::Relaxed),
        "rows": entry.rows.load(Ordering::Relaxed),
        "replay": replay,
        "snapshotLines": snapshot_lines,
        "controllerDeviceId": controller_device_id,
    }))
}
