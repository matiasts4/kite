use crate::remote::events::RemoteEventBus;
use crate::remote::rpc::{blocking, opt_str, req_str, RpcContext, RpcError};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};

struct RemoteTerminalEntry {
    events: Arc<RemoteEventBus>,
    seq: AtomicU64,
    _device_id: String,
    _workspace_id: Option<String>,
}

static REMOTE_TERMINALS: OnceLock<Mutex<HashMap<String, Arc<RemoteTerminalEntry>>>> =
    OnceLock::new();
static ACTIVE_REMOTE_TERMINAL_COUNT: AtomicUsize = AtomicUsize::new(0);

fn registry() -> &'static Mutex<HashMap<String, Arc<RemoteTerminalEntry>>> {
    REMOTE_TERMINALS.get_or_init(|| Mutex::new(HashMap::new()))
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

const MAX_PTY_EVENT_CHUNK_BYTES: usize = 16 * 1024;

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
    for chunk in bytes.chunks(MAX_PTY_EVENT_CHUNK_BYTES) {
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

    // Prevent remote clients from attaching to local-only desktop PTYs.
    let inserted = {
        let mut guard = registry().lock().unwrap_or_else(|e| e.into_inner());
        let already_remote = guard.contains_key(&session_id);
        if !already_remote && crate::terminal::has_local_terminal_instance(&session_id) {
            return Err(RpcError::new(
                "forbidden",
                format!("Session '{session_id}' belongs to a local-only terminal."),
            ));
        }
        if !already_remote {
            guard.insert(
                session_id.clone(),
                Arc::new(RemoteTerminalEntry {
                    events: Arc::clone(&ctx.events),
                    seq: AtomicU64::new(0),
                    _device_id: ctx.device_id.clone(),
                    _workspace_id: workspace_id.clone(),
                }),
            );
            ACTIVE_REMOTE_TERMINAL_COUNT.store(guard.len(), Ordering::Release);
            true
        } else {
            false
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
    let start_res = blocking(move || crate::terminal::start_terminal_local_sync(req)).await?;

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

    // Re-check ESTOP after spawn to close any race where ESTOP fired mid-spawn.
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
    let session_id = req_str(&params, "sessionId")?;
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
            let res = if let Ok(mut writer) = inst.writer.lock() {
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
            res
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
    let session_id = req_str(&params, "sessionId")?;
    if !is_remote_terminal(&session_id) {
        return Err(RpcError::new(
            "not_found",
            format!("Remote terminal session '{session_id}' not found."),
        ));
    }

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

    Ok(json!({
        "ok": true,
        "sessionId": session_id,
        "cols": cols_u16,
        "rows": rows_u16,
    }))
}

async fn handle_terminal_kill(params: Value) -> Result<Value, RpcError> {
    let session_id = req_str(&params, "sessionId")?;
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
