//! Thin framed RPC client for `kite-ctxd`.

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde_json::{json, Value};

use crate::daemon::lifecycle;
use crate::daemon::protocol::{
    read_json_frame, write_json_frame, DaemonRequest, DaemonResponse, DaemonStatusSnapshot,
    DAEMON_PROTOCOL_VERSION,
};
use crate::daemon::transport;
use crate::error::{CtxError, Result};

static NEXT_REQUEST_ID: AtomicU64 = AtomicU64::new(1);

/// Send a single framed RPC call to `endpoint` and return the decoded response.
pub fn call(
    endpoint: &str,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<DaemonResponse> {
    call_with_connect(endpoint, method, params, timeout, true)
}

/// Send a framed RPC call without sleeping when no daemon listener exists yet.
pub fn call_if_running(
    endpoint: &str,
    method: &str,
    params: Value,
    timeout: Duration,
) -> Result<DaemonResponse> {
    call_with_connect(endpoint, method, params, timeout, false)
}

fn call_with_connect(
    endpoint: &str,
    method: &str,
    params: Value,
    timeout: Duration,
    retry_not_found: bool,
) -> Result<DaemonResponse> {
    let mut stream = if retry_not_found {
        transport::connect(endpoint, timeout)?
    } else {
        transport::connect_fast(endpoint, timeout)?
    };
    let req_id = NEXT_REQUEST_ID.fetch_add(1, Ordering::Relaxed);
    let req = DaemonRequest::new(req_id, method, params);
    write_json_frame(&mut *stream, &req)?;
    let Some(resp): Option<DaemonResponse> = read_json_frame(&mut *stream)? else {
        return Err(CtxError::Io(std::io::Error::new(
            std::io::ErrorKind::UnexpectedEof,
            "kite-ctxd closed connection before responding",
        )));
    };
    if resp.id != req_id {
        return Err(CtxError::InvalidInput(format!(
            "daemon response id mismatch: expected {req_id}, got {}",
            resp.id
        )));
    }
    Ok(resp)
}

/// Send a lightweight `ping` health check to `endpoint`.
pub fn ping(endpoint: &str, timeout: Duration) -> Result<DaemonResponse> {
    call(endpoint, "ping", json!({}), timeout)
}

/// Query the live [`DaemonStatusSnapshot`] from `endpoint`.
pub fn status(endpoint: &str, timeout: Duration) -> Result<DaemonStatusSnapshot> {
    decode_status_response(call(endpoint, "status", json!({}), timeout)?)
}

/// Fast non-waiting status probe that fails immediately if no daemon is listening.
pub fn status_if_running(endpoint: &str, timeout: Duration) -> Result<DaemonStatusSnapshot> {
    decode_status_response(call_if_running(endpoint, "status", json!({}), timeout)?)
}

fn decode_status_response(resp: DaemonResponse) -> Result<DaemonStatusSnapshot> {
    if !resp.ok {
        return Err(CtxError::InvalidInput(
            resp.error
                .unwrap_or_else(|| "status RPC failed".to_string()),
        ));
    }
    let val = resp
        .result
        .ok_or_else(|| CtxError::InvalidInput("status RPC returned empty result".to_string()))?;
    Ok(serde_json::from_value(val)?)
}

/// Request graceful shutdown of the daemon listening at `endpoint`.
pub fn shutdown(endpoint: &str, timeout: Duration) -> Result<DaemonResponse> {
    call(endpoint, "shutdown", json!({}), timeout)
}

/// Fail-open call against the resolved default daemon endpoint with a 5s RPC timeout.
pub fn try_call_default(method: &str, params: Value, auto_start: bool) -> Option<DaemonResponse> {
    try_call_default_with_timeout(method, params, auto_start, Duration::from_secs(5))
}

fn response_matches_current_protocol(resp: &DaemonResponse) -> bool {
    resp.engine_version == env!("CARGO_PKG_VERSION")
        && resp.protocol_version == DAEMON_PROTOCOL_VERSION
}

/// Fail-open call against the resolved default daemon endpoint with a custom RPC timeout.
///
/// When `auto_start` is `true`, tries a single-RTT `call_if_running` first; if the daemon is
/// offline or responds with a mismatched engine/protocol version, cycles the daemon via
/// `ensure_daemon_running` and retries once.
/// When `auto_start` is `false`, uses non-waiting `call_if_running` so callers fall back
/// immediately in `< 1 ms` when `kite-ctxd` is not running.
pub fn try_call_default_with_timeout(
    method: &str,
    params: Value,
    auto_start: bool,
    timeout: Duration,
) -> Option<DaemonResponse> {
    if lifecycle::is_daemon_disabled() {
        return None;
    }
    let endpoint = lifecycle::resolve_endpoint();
    if auto_start {
        if let Ok(resp) = call_if_running(&endpoint, method, params.clone(), timeout) {
            if response_matches_current_protocol(&resp) {
                return Some(resp);
            }
        }
        lifecycle::ensure_daemon_running(&endpoint, None, Duration::from_secs(2)).ok()?;
        call(&endpoint, method, params, timeout).ok()
    } else {
        call_if_running(&endpoint, method, params, timeout).ok()
    }
}
