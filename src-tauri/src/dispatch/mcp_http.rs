//! Centralized Loopback MCP HTTP/1.1 Hub (`S4`).
//!
//! Binds strictly to `127.0.0.1:0`, authenticates `POST /mcp` and
//! `POST /mcp/pool/<server_name>` with a 256-bit bearer token persisted to
//! `roaming_app_dir().join("mcp-hub.json")`, serves `GET /health`, routes
//! `POST /mcp` directly to `dispatch::mcp::handle_jsonrpc_message`, and
//! multiplexes `POST /mcp/pool/<server_name>` through [`SharedStdioMcpHub`].

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;

use super::mcp_hub::{
    global_stdio_mcp_hub, McpHubError, SharedStdioMcpHub, DEFAULT_MCP_REQUEST_TIMEOUT,
};

const MAX_HEADER_BYTES: usize = 64 * 1024;
const MAX_BODY_BYTES: usize = 16 * 1024 * 1024;
const HEADER_READ_IDLE_TIMEOUT: Duration = Duration::from_secs(30);
const BODY_READ_TIMEOUT: Duration = Duration::from_secs(30);
const HTTP_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(180);
const HTTP_HUB_TOKIO_WORKERS: usize = 2;
const HTTP_HUB_TOKIO_MAX_BLOCKING: usize = 8;

static HTTP_UPSTREAM_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();

fn http_upstream_client() -> &'static reqwest::Client {
    HTTP_UPSTREAM_CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(HTTP_UPSTREAM_TIMEOUT)
            .build()
            .unwrap_or_else(|_| reqwest::Client::new())
    })
}

fn sanitize_upstream_error(raw: &str, headers: &[(String, String)]) -> String {
    let mut sanitized = raw.to_string();
    for (_, val) in headers {
        let trimmed = val.trim();
        if trimmed.len() >= 4 && sanitized.contains(trimmed) {
            sanitized = sanitized.replace(trimmed, "[REDACTED]");
        }
    }
    sanitized
}

fn parse_http_upstream_payload(content_type: &str, bytes: &[u8]) -> Result<Value, String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|err| format!("Upstream HTTP MCP response is not valid UTF-8: {err}"))?;
    let trimmed = text.trim();
    let is_sse = content_type
        .to_ascii_lowercase()
        .contains("text/event-stream")
        || trimmed.starts_with("data:")
        || trimmed.starts_with("event:");

    if !is_sse {
        return serde_json::from_str::<Value>(trimmed)
            .map_err(|err| format!("Invalid JSON from upstream HTTP MCP server: {err}"));
    }

    let mut last_json: Option<Value> = None;
    let mut event_data_lines: Vec<&str> = Vec::new();
    for line in trimmed.lines().chain(std::iter::once("")) {
        let l = line.trim_end_matches('\r');
        if l.is_empty() {
            if !event_data_lines.is_empty() {
                let joined = event_data_lines.join("\n");
                event_data_lines.clear();
                let data = joined.trim();
                if !data.is_empty() && data != "[DONE]" {
                    if let Ok(val) = serde_json::from_str::<Value>(data) {
                        last_json = Some(val);
                    }
                }
            }
            continue;
        }
        if let Some(rest) = l.strip_prefix("data:") {
            event_data_lines.push(rest.trim_start());
        }
    }

    last_json.ok_or_else(|| "Upstream SSE response contained no JSON-RPC payload".to_string())
}

async fn forward_http_mcp_upstream(
    stream: &mut TcpStream,
    hub: &SharedStdioMcpHub,
    spec: &super::mcp_hub::HttpUpstreamSpec,
    req_headers: &HashMap<String, String>,
    body: &Value,
    orig_id: &Value,
    client_id: &str,
    keep_alive: bool,
) -> std::io::Result<()> {
    let mut builder = http_upstream_client()
        .post(&spec.url)
        .header("Content-Type", "application/json")
        .header("Accept", "application/json, text/event-stream");

    for (k, v) in &spec.headers {
        let key = k.trim();
        if !key.is_empty() {
            builder = builder.header(key, v.as_str());
        }
    }
    if let Some(session_id) = req_headers
        .get("mcp-session-id")
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
    {
        builder = builder.header("Mcp-Session-Id", session_id);
    }

    let resp = match builder.json(body).send().await {
        Ok(r) => r,
        Err(err) => {
            let safe_msg = sanitize_upstream_error(&err.to_string(), &spec.headers);
            return write_json_response(
                stream,
                502,
                "Bad Gateway",
                &[],
                &json!({
                    "jsonrpc": "2.0",
                    "id": orig_id,
                    "error": {
                        "code": -32000,
                        "message": format!("Upstream HTTP MCP '{}' request failed: {safe_msg}", spec.name)
                    }
                }),
                keep_alive,
            )
            .await;
        }
    };

    let status = resp.status();
    let upstream_session_id = resp
        .headers()
        .get("mcp-session-id")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let content_type = resp
        .headers()
        .get("content-type")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = match resp.bytes().await {
        Ok(b) => b,
        Err(err) => {
            let safe_msg = sanitize_upstream_error(&err.to_string(), &spec.headers);
            return write_json_response(
                stream,
                502,
                "Bad Gateway",
                &[],
                &json!({
                    "jsonrpc": "2.0",
                    "id": orig_id,
                    "error": {
                        "code": -32000,
                        "message": format!("Failed reading upstream HTTP MCP '{}' body: {safe_msg}", spec.name)
                    }
                }),
                keep_alive,
            )
            .await;
        }
    };

    let mut extra_headers: Vec<(&str, &str)> = Vec::new();
    if let Some(ref sid) = upstream_session_id {
        extra_headers.push(("Mcp-Session-Id", sid.as_str()));
    }

    if status.as_u16() == 202 || (status.is_success() && bytes.is_empty()) {
        return write_http_response(
            stream,
            202,
            "Accepted",
            &extra_headers,
            None,
            b"",
            keep_alive,
        )
        .await;
    }

    let parsed = match parse_http_upstream_payload(&content_type, &bytes) {
        Ok(val) => val,
        Err(err) => {
            let safe_msg = sanitize_upstream_error(&err, &spec.headers);
            return write_json_response(
                stream,
                502,
                "Bad Gateway",
                &extra_headers,
                &json!({
                    "jsonrpc": "2.0",
                    "id": orig_id,
                    "error": {
                        "code": -32000,
                        "message": format!("Upstream HTTP MCP '{}' returned HTTP {}: {safe_msg}", spec.name, status.as_u16())
                    }
                }),
                keep_alive,
            )
            .await;
        }
    };

    if !status.is_success() {
        return write_json_response(
            stream,
            status.as_u16(),
            status.canonical_reason().unwrap_or("Upstream Error"),
            &extra_headers,
            &parsed,
            keep_alive,
        )
        .await;
    }

    let bypass_compression = req_headers
        .get("x-kite-raw-response")
        .map(|v| v.trim() == "1")
        .unwrap_or(false);
    let final_payload = if bypass_compression {
        parsed
    } else {
        hub.maybe_compress_http_response(parsed, &spec.name, client_id)
    };

    write_json_response(
        stream,
        200,
        "OK",
        &extra_headers,
        &final_payload,
        keep_alive,
    )
    .await
}

/// Returns `true` unless `KITE_MCP_HTTP_HUB` is explicitly set to `"0"`.
pub fn mcp_hub_enabled_from_env() -> bool {
    std::env::var("KITE_MCP_HTTP_HUB").ok().as_deref() != Some("0")
}

/// Path to the persisted loopback MCP HTTP Hub discovery file (`mcp-hub.json`).
pub fn mcp_hub_endpoint_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("mcp-hub.json")
}

fn generate_bearer_token() -> String {
    format!(
        "{}{}",
        uuid::Uuid::new_v4().simple(),
        uuid::Uuid::new_v4().simple()
    )
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (&x, &y) in a.iter().zip(b.iter()) {
        diff |= x ^ y;
    }
    diff == 0
}

fn should_forward_swarm_wait_to_gui(is_daemon_process: bool, gui_endpoint_exists: bool) -> bool {
    is_daemon_process && gui_endpoint_exists
}

fn build_swarm_wait_cli_argv(
    since: u64,
    mentions_only: bool,
    wait_for: &[String],
    until: Option<&str>,
    channel: Option<&str>,
    timeout_ms: u64,
) -> Vec<String> {
    let mut argv = vec![
        "kite".to_string(),
        "dispatch".to_string(),
        "swarm".to_string(),
        "wait".to_string(),
        "--since".to_string(),
        since.to_string(),
        "--mentions-only".to_string(),
        if mentions_only { "true" } else { "false" }.to_string(),
    ];
    if !wait_for.is_empty() {
        argv.push("--wait-for".to_string());
        argv.push(wait_for.join(","));
    }
    if let Some(mode) = until.filter(|s| !s.trim().is_empty()) {
        argv.push("--until".to_string());
        argv.push(mode.to_string());
    }
    if let Some(ch) = channel.filter(|s| !s.trim().is_empty()) {
        argv.push("--channel".to_string());
        argv.push(ch.to_string());
    }
    argv.push("--timeout-ms".to_string());
    argv.push(timeout_ms.to_string());
    argv
}

/// Forwards a loopback CLI command over async Tokio TCP without occupying a blocking thread
/// on the HTTP hub's small `spawn_blocking` pool. Used by detached `kite-core` so
/// `kite_swarm action="wait"` wakes on the GUI process's live `SwarmState` and condvar.
async fn forward_loopback_cli_async_from_file(
    path: &Path,
    args: &[String],
    options: crate::dispatch::cli_wire::LoopbackCallOptions<'_>,
) -> Option<Value> {
    let bytes = tokio::fs::read(path).await.ok()?;
    let file = serde_json::from_slice::<Value>(&bytes).ok()?;
    let port = file.get("port").and_then(Value::as_u64).unwrap_or(0) as u16;
    let token = file.get("token").and_then(Value::as_str).unwrap_or("");
    if port == 0 || token.is_empty() {
        return None;
    }
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    let mut stream = tokio::time::timeout(
        Duration::from_millis(400),
        TcpStream::connect(addr),
    )
    .await
    .ok()?
    .ok()?;
    let payload = crate::dispatch::cli_wire::build_loopback_request_payload(token, args, options);
    let mut encoded = serde_json::to_vec(&payload).ok()?;
    encoded.push(b'\n');
    stream.write_all(&encoded).await.ok()?;
    stream.flush().await.ok()?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    let n = reader.read_line(&mut line).await.ok()?;
    if n == 0 {
        return None;
    }
    serde_json::from_str(line.trim()).ok()
}

fn jsonrpc_tool_result_from_loopback(id_val: Value, value: &Value) -> Value {
    let exit = value.get("exit").and_then(Value::as_i64).unwrap_or(1);
    let raw = serde_json::to_string(value).unwrap_or_default();
    let text = crate::dispatch::mcp::extract_text_from_cli_output(&raw);
    jsonrpc_tool_result(id_val, text, exit != 0)
}

fn bearer_authorized(headers: &HashMap<String, String>, expected_token: &str) -> bool {
    let Some(auth) = headers.get("authorization") else {
        return false;
    };
    let trimmed = auth.trim();
    let mut parts = trimmed.splitn(2, char::is_whitespace);
    let scheme = parts.next().unwrap_or("");
    let presented = parts.next().unwrap_or("").trim();
    if !scheme.eq_ignore_ascii_case("bearer") || presented.is_empty() {
        return false;
    }
    constant_time_eq(presented.as_bytes(), expected_token.as_bytes())
}

fn write_hub_endpoint_file(path: &Path, port: u16, token: &str) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let payload = json!({
        "url": format!("http://127.0.0.1:{port}"),
        "token": token,
        "pid": std::process::id(),
    });
    let bytes = serde_json::to_vec_pretty(&payload).unwrap_or_default();
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, &bytes).is_ok() {
        if std::fs::rename(&tmp, path).is_ok() {
            return Ok(());
        }
        let _ = std::fs::remove_file(&tmp);
    }
    std::fs::write(path, bytes)
}

#[derive(Clone)]
enum HubBackend {
    Global,
    Custom(Arc<SharedStdioMcpHub>),
}

impl HubBackend {
    fn as_ref(&self) -> &SharedStdioMcpHub {
        match self {
            Self::Global => global_stdio_mcp_hub(),
            Self::Custom(hub) => hub.as_ref(),
        }
    }
}

#[derive(Clone)]
struct ServerState {
    port: u16,
    token: String,
    hub: HubBackend,
    request_count: Arc<AtomicUsize>,
    next_conn_id: Arc<AtomicU64>,
}

struct GlobalHttpHubState {
    running: bool,
    port: u16,
    token: String,
    request_count: Arc<AtomicUsize>,
    shutdown_tx: watch::Sender<bool>,
}

static HUB_STATE: OnceLock<Mutex<Option<GlobalHttpHubState>>> = OnceLock::new();

fn hub_state_lock() -> &'static Mutex<Option<GlobalHttpHubState>> {
    HUB_STATE.get_or_init(|| Mutex::new(None))
}

#[cfg(test)]
fn persist_hub_endpoint_and_sync_at(
    endpoint_path: &Path,
    home_dir: Option<&Path>,
    port: u16,
    token: &str,
) -> std::io::Result<()> {
    write_hub_endpoint_file(endpoint_path, port, token)?;
    if let Some(home) = home_dir {
        let _ = crate::dispatch::cli::sync_antigravity_mcp_http_hub_config_at(home, port, token);
    }
    Ok(())
}

/// Starts the centralized loopback MCP HTTP Hub in the background (idempotent).
///
/// Binds strictly to `127.0.0.1:0`, writes `mcp-hub.json`, and returns `(port, token)`.
pub fn start_mcp_http_hub_background() -> Option<(u16, String)> {
    if !crate::dispatch::cli::use_mcp_http_hub_by_default() {
        return None;
    }
    let mut guard = hub_state_lock().lock().unwrap_or_else(|p| p.into_inner());
    if let Some(existing) = guard.as_ref().filter(|s| s.running) {
        return Some((existing.port, existing.token.clone()));
    }

    let std_listener = std::net::TcpListener::bind("127.0.0.1:0").ok()?;
    let port = std_listener.local_addr().ok()?.port();
    if std_listener.set_nonblocking(true).is_err() {
        return None;
    }

    let token = generate_bearer_token();
    let endpoint_path = mcp_hub_endpoint_path();
    if write_hub_endpoint_file(&endpoint_path, port, &token).is_err() {
        return None;
    }
    if !cfg!(test) {
        let _ = crate::dispatch::cli::sync_antigravity_mcp_http_hub_config(port, &token);
    }

    let request_count = Arc::new(AtomicUsize::new(0));
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let server_state = ServerState {
        port,
        token: token.clone(),
        hub: HubBackend::Global,
        request_count: Arc::clone(&request_count),
        next_conn_id: Arc::new(AtomicU64::new(1)),
    };

    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(async move {
            match TcpListener::from_std(std_listener) {
                Ok(listener) => run_accept_loop(listener, server_state, shutdown_rx).await,
                Err(err) => {
                    crate::logger::log_trace(&format!("mcp_http: TcpListener::from_std failed: {err}"));
                }
            }
        });
    } else {
        let spawned = std::thread::Builder::new()
            .name("kite-mcp-http-hub".to_string())
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Builder::new_multi_thread()
                    .worker_threads(HTTP_HUB_TOKIO_WORKERS)
                    .max_blocking_threads(HTTP_HUB_TOKIO_MAX_BLOCKING)
                    .enable_all()
                    .build()
                else {
                    return;
                };
                rt.block_on(async move {
                    match TcpListener::from_std(std_listener) {
                        Ok(listener) => run_accept_loop(listener, server_state, shutdown_rx).await,
                        Err(err) => {
                            crate::logger::log_trace(&format!(
                                "mcp_http: TcpListener::from_std failed: {err}"
                            ));
                        }
                    }
                });
            });
        if spawned.is_err() {
            return None;
        }
    }

    *guard = Some(GlobalHttpHubState {
        running: true,
        port,
        token: token.clone(),
        request_count,
        shutdown_tx,
    });

    Some((port, token))
}

fn parse_loopback_hub_endpoint(raw: &str) -> Option<(u16, String, Option<u64>)> {
    let val: Value = serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok()?;
    let url = val.get("url").and_then(Value::as_str)?.trim();
    let token = val
        .get("token")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?
        .to_string();
    let port_str = url
        .strip_prefix("http://127.0.0.1:")
        .or_else(|| url.strip_prefix("https://127.0.0.1:"))?
        .split('/')
        .next()?
        .trim();
    let port = port_str.parse::<u16>().ok().filter(|p| *p > 0)?;
    let pid = val.get("pid").and_then(Value::as_u64);
    Some((port, token, pid))
}

fn probe_loopback_port(port: u16) -> bool {
    let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
    std::net::TcpStream::connect_timeout(&addr, Duration::from_millis(50)).is_ok()
}

pub(crate) fn read_live_disk_hub_endpoint_at(path: &Path) -> Option<(u16, String)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let (port, token, _) = parse_loopback_hub_endpoint(&raw)?;
    probe_loopback_port(port).then_some((port, token))
}

pub(crate) fn read_live_detached_disk_hub_endpoint_at(
    path: &Path,
    current_pid: u32,
) -> Option<(u16, String)> {
    let raw = std::fs::read_to_string(path).ok()?;
    let (port, token, pid) = parse_loopback_hub_endpoint(&raw)?;
    let owner_pid = pid?;
    if owner_pid == u64::from(current_pid) {
        return None;
    }
    probe_loopback_port(port).then_some((port, token))
}

/// Returns the currently bound HTTP Hub `(port, token)` when running (checking
/// in-process state first and falling back to the live detached `mcp-hub.json`
/// loopback endpoint outside unit tests).
pub fn active_mcp_http_hub_endpoint() -> Option<(u16, String)> {
    if let Some((port, token)) = current_mcp_hub_info() {
        if port > 0 && !token.is_empty() {
            return Some((port, token));
        }
    }
    if !cfg!(test) && mcp_hub_enabled_from_env() {
        return read_live_disk_hub_endpoint_at(&mcp_hub_endpoint_path());
    }
    None
}

/// Returns `Some((port, token))` ONLY when the in-process HTTP Hub is NOT running
/// and `mcp-hub.json` contains a live reachable loopback endpoint owned by a
/// different process (`pid != std::process::id()`).
pub fn active_detached_mcp_http_hub_endpoint() -> Option<(u16, String)> {
    if current_mcp_hub_info().is_some_and(|(port, token)| port > 0 && !token.is_empty()) {
        return None;
    }
    if !cfg!(test) && mcp_hub_enabled_from_env() {
        return read_live_detached_disk_hub_endpoint_at(&mcp_hub_endpoint_path(), std::process::id());
    }
    None
}

/// Returns `(port, bearer_token)` if the global MCP HTTP Hub is currently running.
pub fn current_mcp_hub_info() -> Option<(u16, String)> {
    let guard = hub_state_lock().lock().unwrap_or_else(|p| p.into_inner());
    guard
        .as_ref()
        .filter(|s| s.running)
        .map(|s| (s.port, s.token.clone()))
}

/// Returns `(running, port, request_count)` for observability and health checks.
pub fn mcp_http_hub_stats() -> (bool, Option<u16>, usize) {
    let guard = hub_state_lock().lock().unwrap_or_else(|p| p.into_inner());
    match guard.as_ref() {
        Some(s) if s.running => (true, Some(s.port), s.request_count.load(Ordering::Relaxed)),
        _ => (false, None, 0),
    }
}

/// Shuts down the global MCP HTTP Hub listener and removes `mcp-hub.json` if owned by this PID.
pub fn shutdown_mcp_http_hub() {
    let state = {
        let mut guard = hub_state_lock().lock().unwrap_or_else(|p| p.into_inner());
        guard.take()
    };
    if let Some(s) = state {
        let _ = s.shutdown_tx.send(true);
    }
    let path = mcp_hub_endpoint_path();
    let remove_allowed = match std::fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
    {
        Some(file) => match file.get("pid").and_then(Value::as_u64) {
            Some(pid) => pid == u64::from(std::process::id()),
            None => true,
        },
        None => false,
    };
    if remove_allowed {
        let _ = std::fs::remove_file(path);
    }
}

async fn run_accept_loop(
    listener: TcpListener,
    state: ServerState,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    loop {
        tokio::select! {
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    break;
                }
            }
            accepted = listener.accept() => {
                match accepted {
                    Ok((stream, _peer)) => {
                        let _ = stream.set_nodelay(true);
                        let conn_state = state.clone();
                        let conn_shutdown = shutdown_rx.clone();
                        let conn_id = conn_state.next_conn_id.fetch_add(1, Ordering::Relaxed);
                        tokio::spawn(async move {
                            handle_connection(stream, conn_state, conn_id, conn_shutdown).await;
                        });
                    }
                    Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        }
    }
}

struct ParsedHttpRequest {
    method: String,
    target: String,
    headers: HashMap<String, String>,
    body: Vec<u8>,
    keep_alive: bool,
}

enum HttpReadError {
    BadRequest(&'static str),
    HeadersTooLarge,
    PayloadTooLarge,
    Io,
}

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    for i in 0..buf.len() {
        if i + 4 <= buf.len() && &buf[i..i + 4] == b"\r\n\r\n" {
            return Some((i, 4));
        }
        if i + 2 <= buf.len() && &buf[i..i + 2] == b"\n\n" {
            return Some((i, 2));
        }
    }
    None
}

async fn read_more_with_timeout(
    stream: &mut TcpStream,
    carry: &mut Vec<u8>,
    timeout: Duration,
) -> Result<usize, HttpReadError> {
    let mut chunk = [0u8; 4096];
    match tokio::time::timeout(timeout, stream.read(&mut chunk)).await {
        Ok(Ok(0)) => Ok(0),
        Ok(Ok(n)) => {
            carry.extend_from_slice(&chunk[..n]);
            Ok(n)
        }
        Ok(Err(_)) | Err(_) => Err(HttpReadError::Io),
    }
}

async fn read_chunked_body(
    stream: &mut TcpStream,
    carry: &mut Vec<u8>,
) -> Result<Vec<u8>, HttpReadError> {
    let mut out = Vec::new();
    loop {
        let line_end = loop {
            if let Some(pos) = carry.windows(2).position(|w| w == b"\r\n") {
                break pos;
            }
            if carry.len() > MAX_HEADER_BYTES {
                return Err(HttpReadError::BadRequest("chunk header too large"));
            }
            if read_more_with_timeout(stream, carry, BODY_READ_TIMEOUT).await? == 0 {
                return Err(HttpReadError::BadRequest("unexpected EOF in chunk header"));
            }
        };
        let size_line = String::from_utf8_lossy(&carry[..line_end]).to_string();
        carry.drain(..line_end + 2);
        let hex_part = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(hex_part, 16)
            .map_err(|_| HttpReadError::BadRequest("invalid chunk size"))?;
        if out.len().saturating_add(chunk_size) > MAX_BODY_BYTES {
            return Err(HttpReadError::PayloadTooLarge);
        }
        if chunk_size == 0 {
            // Consume trailing CRLF (or trailer lines ending in CRLFCRLF)
            loop {
                if carry.starts_with(b"\r\n") {
                    carry.drain(..2);
                    break;
                }
                if let Some(pos) = carry.windows(4).position(|w| w == b"\r\n\r\n") {
                    carry.drain(..pos + 4);
                    break;
                }
                if carry.len() > MAX_HEADER_BYTES {
                    return Err(HttpReadError::BadRequest("chunk trailer too large"));
                }
                if read_more_with_timeout(stream, carry, BODY_READ_TIMEOUT).await? == 0 {
                    break;
                }
            }
            break;
        }
        while carry.len() < chunk_size + 2 {
            if read_more_with_timeout(stream, carry, BODY_READ_TIMEOUT).await? == 0 {
                return Err(HttpReadError::BadRequest("unexpected EOF in chunk payload"));
            }
        }
        out.extend_from_slice(&carry[..chunk_size]);
        if &carry[chunk_size..chunk_size + 2] != b"\r\n" {
            return Err(HttpReadError::BadRequest("missing CRLF after chunk"));
        }
        carry.drain(..chunk_size + 2);
    }
    Ok(out)
}

async fn read_http_request(
    stream: &mut TcpStream,
    carry: &mut Vec<u8>,
) -> Result<Option<ParsedHttpRequest>, HttpReadError> {
    let (hdr_end, sep_len) = loop {
        if let Some(found) = find_header_end(carry) {
            break found;
        }
        if carry.len() > MAX_HEADER_BYTES {
            return Err(HttpReadError::HeadersTooLarge);
        }
        let timeout = if carry.is_empty() {
            HEADER_READ_IDLE_TIMEOUT
        } else {
            BODY_READ_TIMEOUT
        };
        let n = match read_more_with_timeout(stream, carry, timeout).await {
            Ok(n) => n,
            Err(_) if carry.is_empty() => return Ok(None),
            Err(err) => return Err(err),
        };
        if n == 0 {
            if carry.is_empty() {
                return Ok(None);
            }
            return Err(HttpReadError::BadRequest("incomplete HTTP headers"));
        }
    };

    let header_raw = String::from_utf8_lossy(&carry[..hdr_end]).to_string();
    carry.drain(..hdr_end + sep_len);

    let mut lines = header_raw.lines();
    let request_line = lines
        .next()
        .ok_or(HttpReadError::BadRequest("empty HTTP request line"))?
        .trim_end_matches('\r');
    let mut req_parts = request_line.split_whitespace();
    let method = req_parts
        .next()
        .ok_or(HttpReadError::BadRequest("missing HTTP method"))?
        .to_ascii_uppercase();
    let target = req_parts
        .next()
        .ok_or(HttpReadError::BadRequest("missing HTTP target"))?
        .to_string();
    let version = req_parts.next().unwrap_or("HTTP/1.1");

    let mut headers = HashMap::new();
    for line in lines {
        let trimmed = line.trim_end_matches('\r');
        if trimmed.is_empty() {
            continue;
        }
        if let Some((name, val)) = trimmed.split_once(':') {
            headers.insert(name.trim().to_ascii_lowercase(), val.trim().to_string());
        }
    }

    if headers
        .get("expect")
        .is_some_and(|v| v.eq_ignore_ascii_case("100-continue"))
    {
        if stream.write_all(b"HTTP/1.1 100 Continue\r\n\r\n").await.is_err() {
            return Err(HttpReadError::Io);
        }
    }

    let is_chunked = headers
        .get("transfer-encoding")
        .is_some_and(|v| v.to_ascii_lowercase().contains("chunked"));

    let body = if is_chunked {
        read_chunked_body(stream, carry).await?
    } else if let Some(raw_len) = headers.get("content-length") {
        let len = raw_len
            .trim()
            .parse::<usize>()
            .map_err(|_| HttpReadError::BadRequest("invalid Content-Length"))?;
        if len > MAX_BODY_BYTES {
            return Err(HttpReadError::PayloadTooLarge);
        }
        while carry.len() < len {
            if read_more_with_timeout(stream, carry, BODY_READ_TIMEOUT).await? == 0 {
                return Err(HttpReadError::BadRequest("unexpected EOF before Content-Length"));
            }
        }
        carry.drain(..len).collect()
    } else {
        Vec::new()
    };

    let conn_hdr = headers
        .get("connection")
        .map(|v| v.to_ascii_lowercase())
        .unwrap_or_default();
    let keep_alive = if version.eq_ignore_ascii_case("HTTP/1.0") {
        conn_hdr.contains("keep-alive")
    } else {
        !conn_hdr.contains("close")
    };

    Ok(Some(ParsedHttpRequest {
        method,
        target,
        headers,
        body,
        keep_alive,
    }))
}

async fn write_http_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, &str)],
    content_type: Option<&str>,
    body: &[u8],
    keep_alive: bool,
) -> std::io::Result<()> {
    let mut head = format!("HTTP/1.1 {status} {reason}\r\n");
    if let Some(ct) = content_type {
        head.push_str(&format!("Content-Type: {ct}\r\n"));
    }
    for (k, v) in extra_headers {
        head.push_str(&format!("{k}: {v}\r\n"));
    }
    head.push_str(&format!(
        "Content-Length: {}\r\nConnection: {}\r\nCache-Control: no-store\r\n\r\n",
        body.len(),
        if keep_alive { "keep-alive" } else { "close" }
    ));
    stream.write_all(head.as_bytes()).await?;
    if !body.is_empty() {
        stream.write_all(body).await?;
    }
    stream.flush().await
}

async fn write_json_response(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    extra_headers: &[(&str, &str)],
    payload: &Value,
    keep_alive: bool,
) -> std::io::Result<()> {
    let body = serde_json::to_vec(payload).unwrap_or_else(|_| b"{}".to_vec());
    write_http_response(
        stream,
        status,
        reason,
        extra_headers,
        Some("application/json"),
        &body,
        keep_alive,
    )
    .await
}

async fn handle_connection(
    mut stream: TcpStream,
    state: ServerState,
    conn_id: u64,
    shutdown_rx: watch::Receiver<bool>,
) {
    let mut carry = Vec::with_capacity(4096);
    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let req = match read_http_request(&mut stream, &mut carry).await {
            Ok(Some(req)) => req,
            Ok(None) => break,
            Err(HttpReadError::HeadersTooLarge) => {
                let _ = write_json_response(
                    &mut stream,
                    431,
                    "Request Header Fields Too Large",
                    &[],
                    &json!({ "error": "headers_too_large" }),
                    false,
                )
                .await;
                break;
            }
            Err(HttpReadError::PayloadTooLarge) => {
                let _ = write_json_response(
                    &mut stream,
                    413,
                    "Payload Too Large",
                    &[],
                    &json!({ "error": "payload_too_large" }),
                    false,
                )
                .await;
                break;
            }
            Err(HttpReadError::BadRequest(msg)) => {
                let _ = write_json_response(
                    &mut stream,
                    400,
                    "Bad Request",
                    &[],
                    &json!({ "error": msg }),
                    false,
                )
                .await;
                break;
            }
            Err(HttpReadError::Io) => break,
        };

        state.request_count.fetch_add(1, Ordering::Relaxed);
        let keep_alive = req.keep_alive;
        if dispatch_http_request(&mut stream, &state, conn_id, req)
            .await
            .is_err()
        {
            break;
        }
        if !keep_alive {
            break;
        }
    }
}

fn normalize_thread_address(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.contains(':') {
        Some(trimmed.to_string())
    } else {
        Some(format!("thread:{trimmed}"))
    }
}

fn query_param_value<'a>(target: &'a str, key: &str) -> Option<&'a str> {
    let (_, query) = target.split_once('?')?;
    for pair in query.split('&') {
        let (k, v) = pair.split_once('=')?;
        if k.trim().eq_ignore_ascii_case(key) {
            let trimmed = v.trim();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct ResolvedMcpHttpCallHeaders {
    from_override: Option<String>,
    workspace_id_override: Option<String>,
    workspace_path_override: Option<String>,
    session_id: Option<String>,
    agent_id: Option<String>,
    swarm_member: Option<String>,
    multiplexed: bool,
    tool_subset: Option<Vec<String>>,
    role: Option<String>,
    client_name: Option<String>,
}

static HTTP_SESSION_CLIENT_NAMES: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn http_session_client_names() -> &'static Mutex<HashMap<String, String>> {
    HTTP_SESSION_CLIENT_NAMES.get_or_init(|| Mutex::new(HashMap::new()))
}

fn extract_initialize_client_name(body: &Value) -> Option<String> {
    if body.get("method").and_then(Value::as_str) != Some("initialize") {
        return None;
    }
    body.get("params")
        .and_then(|p| p.get("clientInfo"))
        .and_then(|c| c.get("name"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn record_http_session_client_name(session_key: &str, client_name: &str) {
    let key = session_key.trim();
    let val = client_name.trim();
    if key.is_empty() || val.is_empty() {
        return;
    }
    if let Ok(mut guard) = http_session_client_names().lock() {
        if guard.len() >= 256 && !guard.contains_key(key) {
            if let Some(evict_key) = guard.keys().next().cloned() {
                guard.remove(&evict_key);
            }
        }
        guard.insert(key.to_string(), val.to_string());
    }
}

fn lookup_http_session_client_name(session_key: &str) -> Option<String> {
    let key = session_key.trim();
    if key.is_empty() {
        return None;
    }
    http_session_client_names()
        .lock()
        .ok()
        .and_then(|guard| guard.get(key).cloned())
}

fn strip_thread_prefix(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim();
    (!stripped.is_empty()).then(|| stripped.to_string())
}

fn resolve_mcp_http_call_headers(
    target: &str,
    headers: &HashMap<String, String>,
) -> ResolvedMcpHttpCallHeaders {
    let from_override = headers
        .get("x-kite-address")
        .and_then(|s| normalize_thread_address(s))
        .or_else(|| {
            headers
                .get("x-kite-thread-id")
                .and_then(|s| normalize_thread_address(s))
        })
        .or_else(|| {
            query_param_value(target, "thread").and_then(normalize_thread_address)
        });
    let workspace_id_override = headers
        .get("x-kite-workspace-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let workspace_path_override = headers
        .get("x-kite-workspace-path")
        .map(|s| s.trim().to_string())
        .filter(|s| {
            !s.is_empty()
                && !crate::dispatch::cli_wire::is_plugin_config_directory(Path::new(s))
        });
    let session_id = headers
        .get("x-kite-thread-id")
        .and_then(|s| strip_thread_prefix(s))
        .or_else(|| {
            headers
                .get("x-kite-address")
                .and_then(|s| strip_thread_prefix(s))
        })
        .or_else(|| {
            headers
                .get("mcp-session-id")
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .or_else(|| query_param_value(target, "thread").and_then(strip_thread_prefix));
    let agent_id = headers
        .get("x-kite-agent-id")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let header_swarm_member = headers
        .get("x-kite-swarm-member")
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let multiplexed = from_override.is_none()
        || headers
            .get("x-kite-multiplexed")
            .is_some_and(|v| v.trim() == "1");
    let header_role_hint = headers
        .get("x-kite-role")
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| query_param_value(target, "profile"))
        .or_else(|| query_param_value(target, "role"))
        .map(str::to_string);
    let resolved_thread_id = from_override
        .as_deref()
        .and_then(strip_thread_prefix)
        .or_else(|| {
            headers
                .get("x-kite-thread-id")
                .and_then(|s| strip_thread_prefix(s))
        })
        .or_else(|| query_param_value(target, "thread").and_then(strip_thread_prefix));
    let (thread_role_fallback, thread_swarm_member_fallback) =
        if header_role_hint.is_none() || header_swarm_member.is_none() {
            resolved_thread_id
                .as_deref()
                .and_then(|tid| {
                    crate::persist::threads().lock().ok().and_then(|all| {
                        let t = all
                            .iter()
                            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid))?;
                        let role = t
                            .get("subagentRole")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        let member = t
                            .get("swarmMemberName")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(str::to_string);
                        Some((role, member))
                    })
                })
                .unwrap_or((None, None))
        } else {
            (None, None)
        };
    let swarm_member = header_swarm_member.or(thread_swarm_member_fallback);
    let effective_role = header_role_hint.or(thread_role_fallback);
    let tool_subset = effective_role
        .as_deref()
        .and_then(crate::dispatch::mcp::tool_subset_for_role)
        .map(|tools| tools.iter().map(|s| (*s).to_string()).collect());
    let client_name = headers
        .get("x-kite-client-name")
        .or_else(|| headers.get("x-kite-client"))
        .map(String::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| query_param_value(target, "client"))
        .map(str::to_string);
    ResolvedMcpHttpCallHeaders {
        from_override,
        workspace_id_override,
        workspace_path_override,
        session_id,
        agent_id,
        swarm_member,
        multiplexed,
        tool_subset,
        role: effective_role,
        client_name,
    }
}

fn parse_wait_for_arg(args: &Value) -> Vec<String> {
    let mut targets = Vec::new();
    let Some(raw) = args.get("wait_for").or_else(|| args.get("waitFor")) else {
        return targets;
    };
    let push_csv = |csv: &str, out: &mut Vec<String>| {
        for part in csv.split(',') {
            let member = part.trim().trim_start_matches('@').to_string();
            if !member.is_empty() && !out.contains(&member) {
                out.push(member);
            }
        }
    };
    match raw {
        Value::Array(arr) => {
            for item in arr.iter().filter_map(Value::as_str) {
                push_csv(item, &mut targets);
            }
        }
        Value::String(s) => push_csv(s, &mut targets),
        _ => {}
    }
    targets
}

fn jsonrpc_tool_result(id_val: Value, text: impl Into<String>, is_error: bool) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id_val,
        "result": {
            "content": [{ "type": "text", "text": text.into() }],
            "isError": is_error,
        }
    })
}

#[cfg(test)]
fn resolve_mcp_http_loopback_headers(
    target: &str,
    headers: &HashMap<String, String>,
) -> (Option<String>, Option<String>, Option<String>) {
    let resolved = resolve_mcp_http_call_headers(target, headers);
    (
        resolved.from_override,
        resolved.workspace_id_override,
        resolved.workspace_path_override,
    )
}

async fn dispatch_http_request(
    stream: &mut TcpStream,
    state: &ServerState,
    conn_id: u64,
    req: ParsedHttpRequest,
) -> std::io::Result<()> {
    let path = req.target.split('?').next().unwrap_or(&req.target);
    let keep_alive = req.keep_alive;

    if path == "/health" {
        if req.method == "GET" {
            return write_json_response(
                stream,
                200,
                "OK",
                &[],
                &json!({ "ok": true, "port": state.port }),
                keep_alive,
            )
            .await;
        }
        return write_json_response(
            stream,
            405,
            "Method Not Allowed",
            &[("Allow", "GET")],
            &json!({ "error": "method_not_allowed" }),
            keep_alive,
        )
        .await;
    }

    if path == "/mcp" || path.starts_with("/mcp/") {
        if !bearer_authorized(&req.headers, &state.token) {
            return write_json_response(
                stream,
                401,
                "Unauthorized",
                &[("WWW-Authenticate", "Bearer")],
                &json!({ "error": "unauthorized" }),
                keep_alive,
            )
            .await;
        }
    } else {
        return write_json_response(
            stream,
            404,
            "Not Found",
            &[],
            &json!({ "error": "not_found" }),
            keep_alive,
        )
        .await;
    }

    if path == "/mcp/memory" {
        if req.method != "POST" {
            return write_json_response(
                stream,
                405,
                "Method Not Allowed",
                &[("Allow", "POST")],
                &json!({ "error": "method_not_allowed" }),
                keep_alive,
            )
            .await;
        }
        let body: Value = match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(err) => {
                return write_json_response(
                    stream,
                    400,
                    "Bad Request",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    }),
                    keep_alive,
                )
                .await;
            }
        };
        let resolved_headers = resolve_mcp_http_call_headers(&req.target, &req.headers);
        let default_cwd = resolved_headers
            .workspace_path_override
            .or_else(|| req.headers.get("x-kite-cwd").cloned())
            .map(std::path::PathBuf::from)
            .or_else(|| std::env::current_dir().ok())
            .unwrap_or_else(|| std::path::PathBuf::from("."));
        let resp_opt = tokio::task::spawn_blocking(move || -> Result<Option<Value>, String> {
            let engine = kite_ctx::ContextEngine::open_default().map_err(|e| e.to_string())?;
            Ok(kite_ctx::handle_memory_mcp_request(
                &engine,
                &default_cwd,
                &body,
            ))
        })
        .await;
        match resp_opt {
            Ok(Ok(Some(resp))) => {
                return write_json_response(stream, 200, "OK", &[], &resp, keep_alive).await;
            }
            Ok(Ok(None)) => {
                return write_json_response(
                    stream,
                    202,
                    "Accepted",
                    &[],
                    &json!({ "ok": true }),
                    keep_alive,
                )
                .await;
            }
            Ok(Err(err)) => {
                return write_json_response(
                    stream,
                    500,
                    "Internal Server Error",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32603, "message": err }
                    }),
                    keep_alive,
                )
                .await;
            }
            Err(err) => {
                return write_json_response(
                    stream,
                    500,
                    "Internal Server Error",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32603, "message": format!("task join error: {err}") }
                    }),
                    keep_alive,
                )
                .await;
            }
        }
    }

    if path == "/mcp" {
        if req.method != "POST" {
            return write_json_response(
                stream,
                405,
                "Method Not Allowed",
                &[("Allow", "POST")],
                &json!({ "error": "method_not_allowed" }),
                keep_alive,
            )
            .await;
        }
        let body: Value = match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(err) => {
                return write_json_response(
                    stream,
                    400,
                    "Bad Request",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    }),
                    keep_alive,
                )
                .await;
            }
        };

        let mut resolved_headers = resolve_mcp_http_call_headers(&req.target, &req.headers);
        let client_session_key = resolved_headers
            .session_id
            .clone()
            .unwrap_or_else(|| format!("http-conn-{conn_id}"));
        if let Some(init_client) = extract_initialize_client_name(&body) {
            record_http_session_client_name(&client_session_key, &init_client);
            if resolved_headers.client_name.is_none() {
                resolved_headers.client_name = Some(init_client);
            }
        } else if resolved_headers.client_name.is_none() {
            resolved_headers.client_name = lookup_http_session_client_name(&client_session_key);
        }

        if body.get("method").and_then(Value::as_str) == Some("tools/call") {
            if let Some(id_val) = body.get("id").cloned() {
                let params = body.get("params");
                let tool_name = params
                    .and_then(|p| p.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let arguments = params
                    .and_then(|p| p.get("arguments"))
                    .filter(|v| !v.is_null())
                    .cloned()
                    .unwrap_or_else(|| json!({}));
                let action = arguments
                    .get("action")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if tool_name == "kite_swarm" && action == "wait" {
                    let caller_from = resolved_headers.from_override.clone().or_else(|| {
                        std::env::var("KITE_ADDRESS")
                            .ok()
                            .map(|s| s.trim().to_string())
                            .filter(|s| !s.is_empty())
                    });
                    if let Some(from_address) = caller_from {
                        let ctx = crate::dispatch::mcp::McpCallContext {
                            session_id: resolved_headers.session_id.clone(),
                            agent_id: resolved_headers.agent_id.clone(),
                            workspace_id: resolved_headers.workspace_id_override.clone(),
                            workspace_path: resolved_headers.workspace_path_override.clone(),
                            swarm_member: resolved_headers.swarm_member.clone(),
                            multiplexed: resolved_headers.multiplexed,
                            tool_subset: resolved_headers.tool_subset.clone(),
                            allow_learning_mutations: false,
                            role: resolved_headers.role.clone(),
                            client_name: resolved_headers.client_name.clone(),
                        };
                        if let Err(reason) = crate::dispatch::mcp::check_http_mcp_tool_call_allowed(
                            "kite_swarm",
                            &arguments,
                            &ctx,
                        ) {
                            let resp = jsonrpc_tool_result(id_val, reason, true);
                            return write_json_response(stream, 200, "OK", &[], &resp, keep_alive)
                                .await;
                        }
                        let since = arguments.get("since").and_then(Value::as_u64).unwrap_or(0);
                        let mentions_only = arguments
                            .get("mentions_only")
                            .or_else(|| arguments.get("mentionsOnly"))
                            .and_then(Value::as_bool)
                            .unwrap_or(false);
                        let timeout_ms = crate::dispatch::mcp::bounded_mcp_timeout_ms(&arguments);
                        let wait_for = parse_wait_for_arg(&arguments);
                        let until = arguments
                            .get("until")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().to_ascii_lowercase())
                            .filter(|s| !s.is_empty());
                        if let Some(ref mode) = until {
                            if !matches!(mode.as_str(), "any" | "all_settled") {
                                let resp = jsonrpc_tool_result(
                                    id_val,
                                    format!(
                                        "Invalid kite_swarm wait 'until' value '{mode}'. Expected: any, all_settled."
                                    ),
                                    true,
                                );
                                return write_json_response(
                                    stream,
                                    200,
                                    "OK",
                                    &[],
                                    &resp,
                                    keep_alive,
                                )
                                .await;
                            }
                        }
                        let channel = arguments
                            .get("channel")
                            .and_then(Value::as_str)
                            .map(|s| s.trim().trim_start_matches('#').to_ascii_lowercase())
                            .filter(|s| !s.is_empty());
                        let gui_endpoint = crate::dispatch::cli_wire::gui_endpoint_path();
                        let forwarded = if should_forward_swarm_wait_to_gui(
                            crate::persist::is_daemon_process(),
                            gui_endpoint.is_file(),
                        ) {
                            let argv = build_swarm_wait_cli_argv(
                                since,
                                mentions_only,
                                &wait_for,
                                until.as_deref(),
                                channel.as_deref(),
                                timeout_ms,
                            );
                            let options = crate::dispatch::cli_wire::LoopbackCallOptions {
                                from_override: Some(from_address.as_str()),
                                force_thread_mode: false,
                                force_multiplexed_daemon: false,
                                workspace_id_override: resolved_headers.workspace_id_override.as_deref(),
                                workspace_path_override: resolved_headers.workspace_path_override.as_deref(),
                            };
                            forward_loopback_cli_async_from_file(&gui_endpoint, &argv, options).await
                        } else {
                            None
                        };
                        let resp = if let Some(val) = forwarded {
                            jsonrpc_tool_result_from_loopback(id_val, &val)
                        } else {
                            match crate::chat::swarm::wait_swarm_async_with_options_cwd(
                                &from_address,
                                since,
                                mentions_only,
                                timeout_ms,
                                &wait_for,
                                until.as_deref(),
                                channel.as_deref(),
                                resolved_headers.workspace_path_override.as_deref(),
                            )
                            .await
                            {
                                Ok(text) => jsonrpc_tool_result(id_val, text, false),
                                Err(err) => jsonrpc_tool_result(id_val, err.code(), true),
                            }
                        };
                        return write_json_response(stream, 200, "OK", &[], &resp, keep_alive)
                            .await;
                    }
                }
            }
        }

        let result = tokio::task::spawn_blocking(move || {
            let options = crate::dispatch::cli_wire::LoopbackCallOptions {
                from_override: resolved_headers.from_override.as_deref(),
                force_thread_mode: resolved_headers.from_override.is_none(),
                force_multiplexed_daemon: resolved_headers.from_override.is_none(),
                workspace_id_override: resolved_headers.workspace_id_override.as_deref(),
                workspace_path_override: resolved_headers.workspace_path_override.as_deref(),
            };
            let ctx = crate::dispatch::mcp::McpCallContext {
                session_id: resolved_headers.session_id,
                agent_id: resolved_headers.agent_id,
                workspace_id: resolved_headers.workspace_id_override.clone(),
                workspace_path: resolved_headers.workspace_path_override.clone(),
                swarm_member: resolved_headers.swarm_member,
                multiplexed: resolved_headers.multiplexed,
                tool_subset: resolved_headers.tool_subset,
                allow_learning_mutations: false,
                role: resolved_headers.role,
                client_name: resolved_headers.client_name,
            };
            let runner = |argv: &[String]| {
                crate::dispatch::cli_wire::execute_cli_captured_with_options(
                    argv,
                    options,
                    None,
                )
            };
            crate::dispatch::mcp::handle_jsonrpc_message_with_context_sync(&body, &ctx, &runner)
        })
        .await;

        return match result {
            Ok(Some(resp)) => {
                write_json_response(stream, 200, "OK", &[], &resp, keep_alive).await
            }
            Ok(None) => {
                write_http_response(stream, 202, "Accepted", &[], None, b"", keep_alive).await
            }
            Err(err) => {
                write_json_response(
                    stream,
                    500,
                    "Internal Server Error",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32603, "message": format!("Internal error: {err}") }
                    }),
                    keep_alive,
                )
                .await
            }
        };
    }

    if let Some(server_name) = path.strip_prefix("/mcp/pool/") {
        if req.method != "POST" {
            return write_json_response(
                stream,
                405,
                "Method Not Allowed",
                &[("Allow", "POST")],
                &json!({ "error": "method_not_allowed" }),
                keep_alive,
            )
            .await;
        }
        if server_name.is_empty() || server_name.contains('/') {
            return write_json_response(
                stream,
                404,
                "Not Found",
                &[],
                &json!({ "error": "invalid_pool_server" }),
                keep_alive,
            )
            .await;
        }
        let body: Value = match serde_json::from_slice(&req.body) {
            Ok(v) => v,
            Err(err) => {
                return write_json_response(
                    stream,
                    400,
                    "Bad Request",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": format!("Parse error: {err}") }
                    }),
                    keep_alive,
                )
                .await;
            }
        };
        let orig_id = body.get("id").cloned().unwrap_or(Value::Null);
        let client_id = req
            .headers
            .get("mcp-session-id")
            .or_else(|| req.headers.get("x-kite-client-id"))
            .map(String::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("http-conn-{conn_id}"));

        let resolved_pool_headers = resolve_mcp_http_call_headers(&req.target, &req.headers);
        let hub_scope = crate::dispatch::mcp_hub::McpHubRequestScope {
            workspace_path: resolved_pool_headers.workspace_path_override,
            role: resolved_pool_headers.role,
        };

        let mut http_spec = state.hub.as_ref().get_http_server(server_name);
        if http_spec.is_none()
            && !state
                .hub
                .as_ref()
                .registered_all_server_names()
                .iter()
                .any(|n| n == server_name)
            && matches!(state.hub, HubBackend::Global)
            && !cfg!(test)
        {
            let ws_hint = req
                .headers
                .get("x-kite-workspace-path")
                .map(|s| PathBuf::from(s.trim()))
                .filter(|p| p.is_dir());
            let _ = tokio::task::spawn_blocking(move || {
                let _ = crate::plugin_runtime::sync_mcp_hub_only(ws_hint.as_deref());
            })
            .await;
            http_spec = state.hub.as_ref().get_http_server(server_name);
        }

        if let Some(spec) = http_spec {
            return forward_http_mcp_upstream(
                stream,
                state.hub.as_ref(),
                &spec,
                &req.headers,
                &body,
                &orig_id,
                &client_id,
                keep_alive,
            )
            .await;
        }

        let mut pool_result = state
            .hub
            .as_ref()
            .forward_jsonrpc_with_scope(
                server_name,
                &client_id,
                &body,
                DEFAULT_MCP_REQUEST_TIMEOUT,
                &hub_scope,
            )
            .await;
        if matches!(pool_result, Err(McpHubError::ServerNotRegistered(_)))
            && matches!(state.hub, HubBackend::Global)
            && !cfg!(test)
        {
            let ws_hint = req
                .headers
                .get("x-kite-workspace-path")
                .map(|s| PathBuf::from(s.trim()))
                .filter(|p| p.is_dir());
            let _ = tokio::task::spawn_blocking(move || {
                let _ = crate::plugin_runtime::sync_mcp_hub_only(ws_hint.as_deref());
            })
            .await;
            pool_result = state
                .hub
                .as_ref()
                .forward_jsonrpc_with_scope(
                    server_name,
                    &client_id,
                    &body,
                    DEFAULT_MCP_REQUEST_TIMEOUT,
                    &hub_scope,
                )
                .await;
        }

        return match pool_result {
            Ok(Some(resp)) => {
                write_json_response(stream, 200, "OK", &[], &resp, keep_alive).await
            }
            Ok(None) => {
                write_http_response(stream, 202, "Accepted", &[], None, b"", keep_alive).await
            }
            Err(McpHubError::ServerNotRegistered(msg)) => {
                write_json_response(
                    stream,
                    404,
                    "Not Found",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": orig_id,
                        "error": { "code": -32001, "message": msg }
                    }),
                    keep_alive,
                )
                .await
            }
            Err(McpHubError::Timeout(msg)) => {
                write_json_response(
                    stream,
                    504,
                    "Gateway Timeout",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": orig_id,
                        "error": { "code": -32002, "message": msg }
                    }),
                    keep_alive,
                )
                .await
            }
            Err(err) => {
                write_json_response(
                    stream,
                    502,
                    "Bad Gateway",
                    &[],
                    &json!({
                        "jsonrpc": "2.0",
                        "id": orig_id,
                        "error": { "code": -32000, "message": err.to_string() }
                    }),
                    keep_alive,
                )
                .await
            }
        };
    }

    write_json_response(
        stream,
        404,
        "Not Found",
        &[],
        &json!({ "error": "not_found" }),
        keep_alive,
    )
    .await
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;

    pub(crate) struct TestHttpServer {
        pub(crate) port: u16,
        pub(crate) token: String,
        pub(crate) request_count: Arc<AtomicUsize>,
        pub(crate) shutdown_tx: watch::Sender<bool>,
    }

    impl Drop for TestHttpServer {
        fn drop(&mut self) {
            let _ = self.shutdown_tx.send(true);
        }
    }

    pub(crate) async fn spawn_test_http_server(hub: Arc<SharedStdioMcpHub>) -> TestHttpServer {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let token = generate_bearer_token();
        let request_count = Arc::new(AtomicUsize::new(0));
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let state = ServerState {
            port,
            token: token.clone(),
            hub: HubBackend::Custom(hub),
            request_count: Arc::clone(&request_count),
            next_conn_id: Arc::new(AtomicU64::new(1)),
        };
        tokio::spawn(async move {
            run_accept_loop(listener, state, shutdown_rx).await;
        });
        TestHttpServer {
            port,
            token,
            request_count,
            shutdown_tx,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::test_support::*;
    use super::*;
    use crate::dispatch::mcp_hub::test_support::{make_mock_spawner, MockUpstreamMetrics};

    async fn send_http_request(
        port: u16,
        method: &str,
        path: &str,
        headers: &[(&str, &str)],
        body: &[u8],
    ) -> (u16, Vec<u8>) {
        let mut stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
        let mut raw = format!("{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n");
        for (k, v) in headers {
            raw.push_str(&format!("{k}: {v}\r\n"));
        }
        raw.push_str(&format!(
            "Content-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        ));
        stream.write_all(raw.as_bytes()).await.unwrap();
        if !body.is_empty() {
            stream.write_all(body).await.unwrap();
        }
        stream.flush().await.unwrap();

        let mut resp_bytes = Vec::new();
        stream.read_to_end(&mut resp_bytes).await.unwrap();
        let (hdr_end, sep_len) = find_header_end(&resp_bytes).expect("http response headers");
        let hdr_text = String::from_utf8_lossy(&resp_bytes[..hdr_end]);
        let status = hdr_text
            .lines()
            .next()
            .and_then(|l| l.split_whitespace().nth(1))
            .and_then(|s| s.parse::<u16>().ok())
            .expect("http status code");
        let body_out = resp_bytes[hdr_end + sep_len..].to_vec();
        (status, body_out)
    }

    static HUB_ENV_TEST_LOCK: Mutex<()> = Mutex::new(());

    struct HubEnvTestGuard {
        _lock: std::sync::MutexGuard<'static, ()>,
        prev_hub: Option<std::ffi::OsString>,
        cleanup_dir: Option<std::path::PathBuf>,
        shutdown_hub_on_drop: bool,
    }

    impl HubEnvTestGuard {
        fn new(shutdown_hub_on_drop: bool) -> Self {
            let lock = HUB_ENV_TEST_LOCK.lock().unwrap_or_else(|p| p.into_inner());
            let prev_hub = std::env::var_os("KITE_MCP_HTTP_HUB");
            Self {
                _lock: lock,
                prev_hub,
                cleanup_dir: None,
                shutdown_hub_on_drop,
            }
        }

        fn with_cleanup_dir(mut self, dir: std::path::PathBuf) -> Self {
            self.cleanup_dir = Some(dir);
            self
        }
    }

    impl Drop for HubEnvTestGuard {
        fn drop(&mut self) {
            if self.shutdown_hub_on_drop {
                shutdown_mcp_http_hub();
            }
            match self.prev_hub.take() {
                Some(v) => std::env::set_var("KITE_MCP_HTTP_HUB", v),
                None => std::env::remove_var("KITE_MCP_HTTP_HUB"),
            }
            if let Some(dir) = self.cleanup_dir.take() {
                let _ = std::fs::remove_dir_all(dir);
            }
        }
    }

    #[test]
    fn mcp_hub_enabled_from_env_defaults_true_and_respects_zero() {
        let _guard = HubEnvTestGuard::new(false);

        std::env::remove_var("KITE_MCP_HTTP_HUB");
        assert!(mcp_hub_enabled_from_env());

        std::env::set_var("KITE_MCP_HTTP_HUB", "1");
        assert!(mcp_hub_enabled_from_env());

        std::env::set_var("KITE_MCP_HTTP_HUB", "0");
        assert!(!mcp_hub_enabled_from_env());
    }

    #[tokio::test]
    async fn enforces_bearer_auth_serves_health_and_handles_direct_mcp_jsonrpc() {
        let hub = Arc::new(SharedStdioMcpHub::with_spawner(make_mock_spawner(
            Arc::new(MockUpstreamMetrics::default()),
            0,
        )));
        let srv = spawn_test_http_server(hub).await;

        // 1. GET /health succeeds without Bearer token
        let (status, body) = send_http_request(srv.port, "GET", "/health", &[], b"").await;
        assert_eq!(status, 200);
        let health: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(health["ok"], true);
        assert_eq!(health["port"], json!(srv.port));

        // 2. Missing or wrong Bearer token returns 401 Unauthorized on POST /mcp and /mcp/pool/mock
        let init_payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": { "protocolVersion": "2024-11-05" }
        }))
        .unwrap();
        let (unauth_status, _) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[("Content-Type", "application/json")],
            &init_payload,
        )
        .await;
        assert_eq!(unauth_status, 401);

        let (wrong_tok_status, _) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", "Bearer wrong-token"),
            ],
            &init_payload,
        )
        .await;
        assert_eq!(wrong_tok_status, 401);

        let (pool_unauth_status, _) = send_http_request(
            srv.port,
            "POST",
            "/mcp/pool/mock",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", "Bearer bad"),
            ],
            &init_payload,
        )
        .await;
        assert_eq!(pool_unauth_status, 401);

        // 3. Valid Bearer token serves POST /mcp initialize & tools/list
        let auth_hdr = format!("Bearer {}", srv.token);
        let (init_status, init_body) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
            ],
            &init_payload,
        )
        .await;
        assert_eq!(init_status, 200);
        let init_json: Value = serde_json::from_slice(&init_body).unwrap();
        assert_eq!(init_json["id"], 1);
        assert_eq!(init_json["result"]["serverInfo"]["name"], "kite-dispatch");

        let notif_payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "method": "notifications/initialized"
        }))
        .unwrap();
        let (notif_status, _) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
            ],
            &notif_payload,
        )
        .await;
        assert_eq!(notif_status, 202);

        let list_payload = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/list",
            "params": {}
        }))
        .unwrap();
        let (list_status, list_body) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
            ],
            &list_payload,
        )
        .await;
        assert_eq!(list_status, 200);
        let list_json: Value = serde_json::from_slice(&list_body).unwrap();
        assert_eq!(list_json["id"], 2);
        let tools = list_json["result"]["tools"].as_array().unwrap();
        assert!(tools.iter().any(|t| t["name"] == "kite_subagent_run"));
        assert!(srv.request_count.load(Ordering::Relaxed) >= 7);
    }

    #[tokio::test]
    async fn five_concurrent_http_clients_multiplex_over_pool_mock_to_one_upstream() {
        let metrics = Arc::new(MockUpstreamMetrics::default());
        let hub = Arc::new(SharedStdioMcpHub::with_spawner(make_mock_spawner(
            Arc::clone(&metrics),
            10,
        )));
        hub.register_server("mock", "mock-bin", &[], &[]);
        let srv = spawn_test_http_server(Arc::clone(&hub)).await;

        let tasks: Vec<_> = (0..5)
            .map(|idx| {
                let port = srv.port;
                let token = srv.token.clone();
                tokio::spawn(async move {
                    let auth = format!("Bearer {token}");
                    let client_hdr = format!("http-client-{idx}");

                    let list_req = serde_json::to_vec(&json!({
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "tools/list",
                        "params": {}
                    }))
                    .unwrap();
                    let (list_status, list_body) = send_http_request(
                        port,
                        "POST",
                        "/mcp/pool/mock",
                        &[
                            ("Content-Type", "application/json"),
                            ("Authorization", &auth),
                            ("X-Kite-Client-Id", &client_hdr),
                        ],
                        &list_req,
                    )
                    .await;
                    assert_eq!(list_status, 200);
                    let list_json: Value = serde_json::from_slice(&list_body).unwrap();
                    assert_eq!(list_json["id"], 1);
                    assert_eq!(list_json["result"]["tools"][0]["name"], "mock_echo");

                    let call_req = serde_json::to_vec(&json!({
                        "jsonrpc": "2.0",
                        "id": 77,
                        "method": "tools/call",
                        "params": {
                            "name": "mock_echo",
                            "arguments": { "tag": format!("http-{idx}") }
                        }
                    }))
                    .unwrap();
                    let (call_status, call_body) = send_http_request(
                        port,
                        "POST",
                        "/mcp/pool/mock",
                        &[
                            ("Content-Type", "application/json"),
                            ("Authorization", &auth),
                            ("X-Kite-Client-Id", &client_hdr),
                        ],
                        &call_req,
                    )
                    .await;
                    assert_eq!(call_status, 200);
                    let call_json: Value = serde_json::from_slice(&call_body).unwrap();
                    assert_eq!(call_json["id"], 77);
                    assert_eq!(
                        call_json["result"]["content"][0]["text"],
                        format!("echo:http-{idx}")
                    );
                })
            })
            .collect();

        for task in tasks {
            task.await.expect("http client task succeeded");
        }

        assert_eq!(metrics.spawn_count.load(Ordering::SeqCst), 1);
        assert_eq!(metrics.tools_list_count.load(Ordering::SeqCst), 1);
        assert_eq!(metrics.tool_call_count.load(Ordering::SeqCst), 5);
        assert_eq!(hub.active_upstream_count(), 1);
    }

    #[test]
    fn background_hub_persists_mcp_hub_json_and_tracks_stats() {
        use std::io::{Read as _, Write as _};

        let _guard = HubEnvTestGuard::new(true);
        std::env::remove_var("KITE_MCP_HTTP_HUB");

        let started = start_mcp_http_hub_background().expect("background hub should start");
        assert!(started.0 > 0);
        assert_eq!(started.1.len(), 64);
        assert_eq!(current_mcp_hub_info(), Some(started.clone()));

        // Calling start again is idempotent
        assert_eq!(start_mcp_http_hub_background(), Some(started.clone()));

        let persisted: Value =
            serde_json::from_slice(&std::fs::read(mcp_hub_endpoint_path()).unwrap()).unwrap();
        assert_eq!(persisted["url"], format!("http://127.0.0.1:{}", started.0));
        assert_eq!(persisted["token"], started.1);
        assert_eq!(persisted["pid"], json!(std::process::id()));

        // Real TCP GET /health against the spawned background server
        let mut sock = std::net::TcpStream::connect(("127.0.0.1", started.0)).unwrap();
        sock.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        sock.write_all(
            format!(
                "GET /health HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nConnection: close\r\n\r\n",
                started.0
            )
            .as_bytes(),
        )
        .unwrap();
        let mut raw_resp = String::new();
        sock.read_to_string(&mut raw_resp).unwrap();
        assert!(raw_resp.starts_with("HTTP/1.1 200 OK"), "resp={raw_resp}");
        assert!(raw_resp.contains("\"ok\":true"), "resp={raw_resp}");

        let (running, port, count) = mcp_http_hub_stats();
        assert!(running);
        assert_eq!(port, Some(started.0));
        assert!(count >= 1, "expected request_count >= 1, got {count}");

        shutdown_mcp_http_hub();
        assert_eq!(current_mcp_hub_info(), None);
        assert_eq!(mcp_http_hub_stats(), (false, None, 0));
        assert!(!mcp_hub_endpoint_path().exists());
    }

    #[test]
    fn mcp_http_header_and_query_extractors_resolve_thread_and_workspace_overrides() {
        let mut hdrs = HashMap::new();
        hdrs.insert("x-kite-thread-id".to_string(), "tid-raw-1".to_string());
        hdrs.insert("x-kite-workspace-id".to_string(), "ws-99".to_string());
        hdrs.insert(
            "x-kite-workspace-path".to_string(),
            r"C:\Users\PC\Desktop\Proyectos\kite".to_string(),
        );
        let (from, ws_id, ws_path) =
            resolve_mcp_http_loopback_headers("/mcp", &hdrs);
        assert_eq!(from.as_deref(), Some("thread:tid-raw-1"));
        assert_eq!(ws_id.as_deref(), Some("ws-99"));
        assert_eq!(
            ws_path.as_deref(),
            Some(r"C:\Users\PC\Desktop\Proyectos\kite")
        );

        let mut plugin_hdrs = HashMap::new();
        plugin_hdrs.insert(
            "x-kite-workspace-path".to_string(),
            r"C:\Users\PC\.gemini\config\plugins\kite-dispatch".to_string(),
        );
        let (q_from, q_ws_id, q_ws_path) =
            resolve_mcp_http_loopback_headers("/mcp?thread=tid-query-2", &plugin_hdrs);
        assert_eq!(q_from.as_deref(), Some("thread:tid-query-2"));
        assert_eq!(q_ws_id, None);
        assert_eq!(
            q_ws_path, None,
            "plugin config directory in X-Kite-Workspace-Path must be ignored"
        );
    }

    #[test]
    fn mcp_http_call_headers_extract_session_agent_multiplexed_and_sync_rotation() {
        // 1. Mcp-Session-Id takes precedence for session_id while X-Kite-Agent-Id sets agent_id
        // and missing thread header marks multiplexed = true.
        let mut hdrs = HashMap::new();
        hdrs.insert("mcp-session-id".to_string(), "mcp-client-42".to_string());
        hdrs.insert("x-kite-agent-id".to_string(), "agent-ops".to_string());
        let resolved = resolve_mcp_http_call_headers("/mcp", &hdrs);
        assert_eq!(resolved.session_id.as_deref(), Some("mcp-client-42"));
        assert_eq!(resolved.agent_id.as_deref(), Some("agent-ops"));
        assert!(resolved.multiplexed);
        assert_eq!(resolved.from_override, None);

        // 2. X-Kite-Address strips "thread:" prefix for session_id and sets multiplexed = false
        // unless X-Kite-Multiplexed: 1 is also present.
        let mut thread_hdrs = HashMap::new();
        thread_hdrs.insert("x-kite-address".to_string(), "thread:tid-99".to_string());
        let resolved_thread = resolve_mcp_http_call_headers("/mcp", &thread_hdrs);
        assert_eq!(resolved_thread.session_id.as_deref(), Some("tid-99"));
        assert_eq!(resolved_thread.from_override.as_deref(), Some("thread:tid-99"));
        assert!(!resolved_thread.multiplexed);

        thread_hdrs.insert("x-kite-multiplexed".to_string(), "1".to_string());
        let resolved_mux_override = resolve_mcp_http_call_headers("/mcp", &thread_hdrs);
        assert!(resolved_mux_override.multiplexed);

        // 3. ?thread= query param normalizes session_id when headers are absent.
        let resolved_query = resolve_mcp_http_call_headers("/mcp?thread=thread:q-7", &HashMap::new());
        assert_eq!(resolved_query.session_id.as_deref(), Some("q-7"));
        assert_eq!(resolved_query.from_override.as_deref(), Some("thread:q-7"));
        assert!(!resolved_query.multiplexed);

        // 4. Endpoint persist + Antigravity mcp_config.json sync updates across port/token rotation.
        let base = std::env::temp_dir().join(format!(
            "kite-mcp-http-sync-rot-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let _guard = HubEnvTestGuard::new(false).with_cleanup_dir(base.clone());
        std::env::remove_var("KITE_MCP_HTTP_HUB");
        let endpoint_file = base.join("mcp-hub.json");
        let home_dir = base.join("home");
        let agy_cfg_path = home_dir
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch")
            .join("mcp_config.json");
        std::fs::create_dir_all(agy_cfg_path.parent().unwrap()).unwrap();
        std::fs::write(
            &agy_cfg_path,
            serde_json::to_string_pretty(&json!({
                "mcpServers": {
                    "kite-dispatch": {
                        "command": "kite",
                        "args": ["dispatch", "mcp"]
                    }
                }
            }))
            .unwrap(),
        )
        .unwrap();

        persist_hub_endpoint_and_sync_at(&endpoint_file, Some(&home_dir), 45101, "tok-rot-1")
            .unwrap();
        persist_hub_endpoint_and_sync_at(&endpoint_file, Some(&home_dir), 45102, "tok-rot-2")
            .unwrap();

        let agy_cfg: Value =
            serde_json::from_str(&std::fs::read_to_string(&agy_cfg_path).unwrap()).unwrap();
        assert_eq!(
            agy_cfg["mcpServers"]["kite-dispatch"]["url"],
            "http://127.0.0.1:45102/mcp"
        );
        assert_eq!(
            agy_cfg["mcpServers"]["kite-dispatch"]["headers"]["Authorization"],
            "Bearer tok-rot-2"
        );
    }

    #[tokio::test]
    async fn post_mcp_propagates_session_id_and_skips_dedup_when_unattributed() {
        let hub = Arc::new(SharedStdioMcpHub::with_spawner(make_mock_spawner(
            Arc::new(MockUpstreamMetrics::default()),
            0,
        )));
        let srv = spawn_test_http_server(hub).await;
        let auth_hdr = format!("Bearer {}", srv.token);

        let dir = std::env::temp_dir().join(format!(
            "kite-http-readcache-iso-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let src = (1..=20)
            .map(|i| format!("pub fn http_line_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(dir.join("sample.rs"), &src).unwrap();

        let call_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 9,
            "method": "tools/call",
            "params": {
                "name": "kite_read_slices",
                "arguments": {
                    "cwd": dir.to_string_lossy().to_string(),
                    "lineRanges": ["sample.rs:4-8"]
                }
            }
        }))
        .unwrap();

        let sess_a = format!("http-sess-a-{}", uuid::Uuid::new_v4().simple());
        let sess_b = format!("http-sess-b-{}", uuid::Uuid::new_v4().simple());

        // Session A first call -> full slice; second call -> [Unchanged] stub.
        let (st_a1, b_a1) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("Mcp-Session-Id", &sess_a),
            ],
            &call_body,
        )
        .await;
        assert_eq!(st_a1, 200);
        let j_a1: Value = serde_json::from_slice(&b_a1).unwrap();
        assert!(j_a1["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("http_line_4"));

        let (st_a2, b_a2) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("Mcp-Session-Id", &sess_a),
            ],
            &call_body,
        )
        .await;
        assert_eq!(st_a2, 200);
        let j_a2: Value = serde_json::from_slice(&b_a2).unwrap();
        assert!(j_a2["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("Unchanged since read #1"));

        // Session B remains isolated -> gets full content.
        let (st_b1, b_b1) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("Mcp-Session-Id", &sess_b),
            ],
            &call_body,
        )
        .await;
        assert_eq!(st_b1, 200);
        let j_b1: Value = serde_json::from_slice(&b_b1).unwrap();
        let t_b1 = j_b1["result"]["content"][0]["text"].as_str().unwrap();
        assert!(t_b1.contains("http_line_4"));
        assert!(!t_b1.contains("Unchanged"));

        // Unattributed multiplexed callers (no Mcp-Session-Id, no thread) never collide on "default".
        for _ in 0..2 {
            let (st_u, b_u) = send_http_request(
                srv.port,
                "POST",
                "/mcp",
                &[
                    ("Content-Type", "application/json"),
                    ("Authorization", &auth_hdr),
                ],
                &call_body,
            )
            .await;
            assert_eq!(st_u, 200);
            let j_u: Value = serde_json::from_slice(&b_u).unwrap();
            let t_u = j_u["result"]["content"][0]["text"].as_str().unwrap();
            assert!(t_u.contains("http_line_4"));
            assert!(!t_u.contains("Unchanged"));
        }

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn resolve_mcp_http_call_headers_and_tools_list_respect_role_profile() {
        let mut hdrs = HashMap::new();
        hdrs.insert("x-kite-role".to_string(), "research".to_string());
        let resolved_research = resolve_mcp_http_call_headers("/mcp", &hdrs);
        let research_subset = resolved_research
            .tool_subset
            .expect("research header must scope tools");
        assert!(research_subset.iter().any(|t| t == "kite_outline"));
        assert!(!research_subset.iter().any(|t| t == "kite_subagent_run"));

        let resolved_profile =
            resolve_mcp_http_call_headers("/mcp?profile=reviewer", &HashMap::new());
        let reviewer_subset = resolved_profile
            .tool_subset
            .expect("reviewer query profile must scope tools");
        assert!(reviewer_subset.iter().any(|t| t == "kite_diff"));
        assert!(!reviewer_subset.iter().any(|t| t == "kite_swarm"));

        let resolved_worker =
            resolve_mcp_http_call_headers("/mcp?profile=worker", &HashMap::new());
        assert_eq!(resolved_worker.tool_subset, None);

        let hub = Arc::new(SharedStdioMcpHub::default());
        let srv = spawn_test_http_server(hub).await;
        let auth_hdr = format!("Bearer {}", srv.token);
        let list_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/list",
            "params": {}
        }))
        .unwrap();
        let (st, raw) = send_http_request(
            srv.port,
            "POST",
            "/mcp?profile=reviewer",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Role", "research"),
            ],
            &list_body,
        )
        .await;
        assert_eq!(st, 200);
        let parsed: Value = serde_json::from_slice(&raw).unwrap();
        let names: Vec<String> = parsed["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::to_string))
            .collect();
        assert!(names.iter().any(|n| n == "kite_batch_search"));
        assert!(!names.iter().any(|n| n == "kite_subagent_run"));
    }

    #[test]
    fn read_live_disk_hub_endpoint_at_returns_listening_endpoint_and_rejects_closed_port() {
        let dir = std::env::temp_dir().join(format!(
            "kite-mcp-hub-disk-live-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let hub_path = dir.join("mcp-hub.json");

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let live_port = listener.local_addr().unwrap().port();
        write_hub_endpoint_file(&hub_path, live_port, "disk-live-tok").unwrap();

        assert_eq!(
            read_live_disk_hub_endpoint_at(&hub_path),
            Some((live_port, "disk-live-tok".to_string()))
        );
        drop(listener);

        // Once listener stops on that ephemeral port, helper must reject the stale endpoint.
        assert_eq!(read_live_disk_hub_endpoint_at(&hub_path), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn resolve_mcp_http_call_headers_prefers_x_kite_thread_id_over_mcp_session_id() {
        let mut hdrs = HashMap::new();
        hdrs.insert("mcp-session-id".to_string(), "random-mcp-uuid-9".to_string());
        hdrs.insert("x-kite-thread-id".to_string(), "thr-explicit-1".to_string());
        let resolved = resolve_mcp_http_call_headers("/mcp", &hdrs);
        assert_eq!(resolved.session_id.as_deref(), Some("thr-explicit-1"));
        assert_eq!(
            resolved.from_override.as_deref(),
            Some("thread:thr-explicit-1")
        );

        let mut mcp_only = HashMap::new();
        mcp_only.insert("mcp-session-id".to_string(), "mcp-only-sess".to_string());
        let resolved_mcp_only = resolve_mcp_http_call_headers("/mcp", &mcp_only);
        assert_eq!(resolved_mcp_only.session_id.as_deref(), Some("mcp-only-sess"));
    }

    #[test]
    fn read_live_detached_disk_hub_endpoint_at_requires_different_pid_and_live_port() {
        let dir = std::env::temp_dir().join(format!(
            "kite-mcp-hub-detached-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let hub_path = dir.join("mcp-hub.json");

        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let live_port = listener.local_addr().unwrap().port();
        write_hub_endpoint_file(&hub_path, live_port, "detached-tok").unwrap();

        let self_pid = std::process::id();
        // Same PID must be rejected (in-process owner is not a detached daemon).
        assert_eq!(
            read_live_detached_disk_hub_endpoint_at(&hub_path, self_pid),
            None
        );

        // Different PID on a live port returns the endpoint.
        let other_pid = self_pid.wrapping_add(1).max(1);
        assert_eq!(
            read_live_detached_disk_hub_endpoint_at(&hub_path, other_pid),
            Some((live_port, "detached-tok".to_string()))
        );

        // Missing PID field must be rejected.
        std::fs::write(
            &hub_path,
            serde_json::to_vec(&json!({
                "url": format!("http://127.0.0.1:{live_port}"),
                "token": "detached-tok",
            }))
            .unwrap(),
        )
        .unwrap();
        assert_eq!(
            read_live_detached_disk_hub_endpoint_at(&hub_path, other_pid),
            None
        );

        // Restore valid file with other PID, then close listener -> rejected.
        std::fs::write(
            &hub_path,
            serde_json::to_vec(&json!({
                "url": format!("http://127.0.0.1:{live_port}"),
                "token": "detached-tok",
                "pid": other_pid,
            }))
            .unwrap(),
        )
        .unwrap();
        drop(listener);
        assert_eq!(
            read_live_detached_disk_hub_endpoint_at(&hub_path, self_pid),
            None
        );
        assert_eq!(active_detached_mcp_http_hub_endpoint(), None);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn swarm_member_header_enables_swarm_tools_and_12_concurrent_async_waiters_wake_without_starving() {
        let tid = format!("mcp-http-async-wait-{}", uuid::Uuid::new_v4().simple());
        let dir = std::env::temp_dir().join(format!(
            "kite-mcp-http-swarm-wait-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        {
            let mut thread = crate::chat::threads::blank_thread(
                &tid,
                None,
                "Async Wait Swarm",
                "antigravity",
                None,
            );
            thread["workingDirectory"] = json!(dir.to_string_lossy().to_string());
            crate::persist::threads().lock().unwrap().push(thread);
        }

        let hub = Arc::new(SharedStdioMcpHub::default());
        let srv = spawn_test_http_server(hub).await;
        let auth_hdr = format!("Bearer {}", srv.token);
        let addr = format!("thread:{tid}");

        // 1. X-Kite-Role: tracker + X-Kite-Swarm-Member includes kite_swarm in tools/list.
        let list_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": "tools/list",
            "params": {}
        }))
        .unwrap();
        let (st_list, raw_list) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Role", "tracker"),
                ("X-Kite-Swarm-Member", "tracker-1"),
            ],
            &list_body,
        )
        .await;
        assert_eq!(st_list, 200);
        let parsed_list: Value = serde_json::from_slice(&raw_list).unwrap();
        let tool_names: Vec<&str> = parsed_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(tool_names.contains(&"kite_swarm"));
        assert!(!tool_names.contains(&"kite_subagent_run"));

        // 2. Standalone reviewer (without X-Kite-Swarm-Member) is denied before entering async wait.
        let wait_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "wait", "since": 0, "timeout_ms": 5000 }
            }
        }))
        .unwrap();
        let (st_denied, raw_denied) = send_http_request(
            srv.port,
            "POST",
            "/mcp?profile=reviewer",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Address", &addr),
            ],
            &wait_body,
        )
        .await;
        assert_eq!(st_denied, 200);
        let denied_json: Value = serde_json::from_slice(&raw_denied).unwrap();
        assert_eq!(denied_json["result"]["isError"], true);
        assert!(denied_json["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("Permission denied"));

        // 3. 12 concurrent async HTTP waiters (> HTTP_HUB_TOKIO_MAX_BLOCKING = 8) all park and wake on 1 post.
        let mut handles = Vec::with_capacity(12);
        for idx in 0..12 {
            let port = srv.port;
            let auth = auth_hdr.clone();
            let thread_addr = addr.clone();
            let payload = serde_json::to_vec(&json!({
                "jsonrpc": "2.0",
                "id": 100 + idx,
                "method": "tools/call",
                "params": {
                    "name": "kite_swarm",
                    "arguments": {
                        "action": "wait",
                        "since": 0,
                        "until": "any",
                        "timeout_ms": 5000
                    }
                }
            }))
            .unwrap();
            handles.push(tokio::spawn(async move {
                send_http_request(
                    port,
                    "POST",
                    "/mcp",
                    &[
                        ("Content-Type", "application/json"),
                        ("Authorization", &auth),
                        ("X-Kite-Address", &thread_addr),
                    ],
                    &payload,
                )
                .await
            }));
        }

        tokio::time::sleep(std::time::Duration::from_millis(80)).await;
        let post_res = crate::chat::swarm::execute_swarm_action(
            &crate::dispatch::cli::SwarmCommand::Post {
                channel: None,
                text: "@coordinator async wake signal #1".to_string(),
            },
            &addr,
            None,
            None,
        );
        assert!(post_res.is_ok(), "post failed: {post_res:?}");

        let started = std::time::Instant::now();
        for h in handles {
            let (status, raw) = tokio::time::timeout(std::time::Duration::from_secs(3), h)
                .await
                .expect("waiter should wake without hitting 5s timeout")
                .expect("waiter task should not panic");
            assert_eq!(status, 200);
            let resp: Value = serde_json::from_slice(&raw).unwrap();
            assert_eq!(resp["result"]["isError"], false, "resp={resp}");
            let text = resp["result"]["content"][0]["text"].as_str().unwrap_or("");
            assert!(text.contains("async wake signal #1"), "text={text}");
        }
        assert!(
            started.elapsed() < std::time::Duration::from_secs(3),
            "12 waiters should resolve promptly on single post"
        );

        {
            let mut all = crate::persist::threads().lock().unwrap();
            all.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn http_mcp_falls_back_to_thread_subagent_role_and_swarm_member_when_headers_absent() {
        let swarm_tid = format!("mcp-http-fb-swarm-{}", uuid::Uuid::new_v4().simple());
        let standalone_tid = format!("mcp-http-fb-solo-{}", uuid::Uuid::new_v4().simple());
        {
            let mut swarm_worker = crate::chat::threads::blank_thread(
                &swarm_tid,
                None,
                "Tracker Worker",
                "claude",
                None,
            );
            swarm_worker["subagentRole"] = json!("tracker");
            swarm_worker["swarmMemberName"] = json!("tracker-1");

            let mut solo_reviewer = crate::chat::threads::blank_thread(
                &standalone_tid,
                None,
                "Solo Reviewer",
                "codex",
                None,
            );
            solo_reviewer["subagentRole"] = json!("reviewer");

            let mut all = crate::persist::threads().lock().unwrap();
            all.push(swarm_worker);
            all.push(solo_reviewer);
        }

        // 1. Direct header resolution picks up both subagentRole and swarmMemberName from thread state.
        let mut hdrs = HashMap::new();
        hdrs.insert("x-kite-address".to_string(), format!("thread:{swarm_tid}"));
        let resolved = resolve_mcp_http_call_headers("/mcp", &hdrs);
        assert_eq!(resolved.swarm_member.as_deref(), Some("tracker-1"));
        assert!(resolved.tool_subset.is_some());

        // 2. End-to-end HTTP tools/list + mutating tools/call enforcement without X-Kite-Role / X-Kite-Swarm-Member.
        let hub = Arc::new(SharedStdioMcpHub::default());
        let srv = spawn_test_http_server(hub).await;
        let auth_hdr = format!("Bearer {}", srv.token);
        let swarm_addr = format!("thread:{swarm_tid}");
        let solo_addr = format!("thread:{standalone_tid}");

        let list_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 10,
            "method": "tools/list",
            "params": {}
        }))
        .unwrap();
        let (st_list, raw_list) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Address", &swarm_addr),
            ],
            &list_body,
        )
        .await;
        assert_eq!(st_list, 200);
        let parsed_list: Value = serde_json::from_slice(&raw_list).unwrap();
        let tool_names: Vec<&str> = parsed_list["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(tool_names.contains(&"kite_swarm"), "tools={tool_names:?}");
        assert!(!tool_names.contains(&"kite_subagent_run"), "tools={tool_names:?}");

        let add_body = serde_json::to_vec(&json!({
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {
                "name": "kite_swarm",
                "arguments": { "action": "add", "name": "rogue", "brief": "nope" }
            }
        }))
        .unwrap();
        let (st_add, raw_add) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Address", &swarm_addr),
            ],
            &add_body,
        )
        .await;
        assert_eq!(st_add, 200);
        let add_resp: Value = serde_json::from_slice(&raw_add).unwrap();
        assert_eq!(add_resp["result"]["isError"], true, "resp={add_resp}");
        assert!(add_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("")
            .contains("Permission denied"));

        // 3. Standalone reviewer thread (no swarmMemberName) gets read-only subset WITHOUT kite_swarm.
        let (st_solo, raw_solo) = send_http_request(
            srv.port,
            "POST",
            "/mcp",
            &[
                ("Content-Type", "application/json"),
                ("Authorization", &auth_hdr),
                ("X-Kite-Address", &solo_addr),
            ],
            &list_body,
        )
        .await;
        assert_eq!(st_solo, 200);
        let parsed_solo: Value = serde_json::from_slice(&raw_solo).unwrap();
        let solo_tools: Vec<&str> = parsed_solo["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|t| t["name"].as_str())
            .collect();
        assert!(!solo_tools.contains(&"kite_swarm"), "solo_tools={solo_tools:?}");
        assert!(!solo_tools.contains(&"kite_subagent_run"), "solo_tools={solo_tools:?}");

        {
            let mut all = crate::persist::threads().lock().unwrap();
            all.retain(|t| {
                let id = t.get("id").and_then(Value::as_str);
                id != Some(swarm_tid.as_str()) && id != Some(standalone_tid.as_str())
            });
        }
    }

    #[test]
    fn swarm_wait_detached_daemon_forwards_async_to_gui_bridge_without_blocking() {
        assert!(should_forward_swarm_wait_to_gui(true, true));
        assert!(!should_forward_swarm_wait_to_gui(true, false));
        assert!(!should_forward_swarm_wait_to_gui(false, true));
        assert!(!should_forward_swarm_wait_to_gui(false, false));

        let argv = build_swarm_wait_cli_argv(
            4,
            true,
            &["worker-a".to_string(), "worker-b".to_string()],
            Some("all_settled"),
            Some("main"),
            45_000,
        );
        assert_eq!(
            argv,
            vec![
                "kite",
                "dispatch",
                "swarm",
                "wait",
                "--since",
                "4",
                "--mentions-only",
                "true",
                "--wait-for",
                "worker-a,worker-b",
                "--until",
                "all_settled",
                "--channel",
                "main",
                "--timeout-ms",
                "45000",
            ]
        );

        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async move {
            let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let port = listener.local_addr().unwrap().port();
            let tmp = std::env::temp_dir().join(format!(
                "kite-gui-wait-bridge-{}.json",
                uuid::Uuid::new_v4().simple()
            ));
            std::fs::write(
                &tmp,
                json!({ "port": port, "token": "gui-secret-token" }).to_string(),
            )
            .unwrap();

            let server_task = tokio::spawn(async move {
                let (stream, _) = listener.accept().await.unwrap();
                let (read_half, mut write_half) = stream.into_split();
                let mut reader = BufReader::new(read_half);
                let mut line = String::new();
                reader.read_line(&mut line).await.unwrap();
                let req: Value = serde_json::from_str(line.trim()).unwrap();
                assert_eq!(req["token"], "gui-secret-token");
                assert_eq!(req["from"], "thread:coord-123");
                assert_eq!(req["workspacePath"], "C:/repo/kite");
                assert_eq!(req["argv"][2], "swarm");
                assert_eq!(req["argv"][3], "wait");
                let reply = json!({
                    "exit": 0,
                    "receipt": {
                        "id": "r-1",
                        "op": "swarm",
                        "status": "settled",
                        "from": "thread:coord-123",
                        "text": "#6 [#main] @worker-a: @coordinator [done] all green"
                    }
                });
                let mut out = serde_json::to_vec(&reply).unwrap();
                out.push(b'\n');
                write_half.write_all(&out).await.unwrap();
                write_half.flush().await.unwrap();
            });

            let options = crate::dispatch::cli_wire::LoopbackCallOptions {
                from_override: Some("thread:coord-123"),
                force_thread_mode: false,
                force_multiplexed_daemon: false,
                workspace_id_override: Some("ws-1"),
                workspace_path_override: Some("C:/repo/kite"),
            };
            let forwarded = forward_loopback_cli_async_from_file(&tmp, &argv, options)
                .await
                .expect("async forward to GUI bridge must succeed");
            server_task.await.unwrap();
            let _ = std::fs::remove_file(&tmp);

            let tool_resp = jsonrpc_tool_result_from_loopback(json!(99), &forwarded);
            assert_eq!(tool_resp["result"]["isError"], json!(false));
            assert_eq!(
                tool_resp["result"]["content"][0]["text"],
                json!("#6 [#main] @worker-a: @coordinator [done] all green")
            );
        });
    }

    #[test]
    fn http_upstream_proxy_injects_headers_forwards_json_sse_and_raw_passthrough() {
        let rt = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap();
        rt.block_on(async {
            // Mock upstream HTTP MCP server.
            let upstream_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
            let upstream_port = upstream_listener.local_addr().unwrap().port();
            let seen_headers = Arc::new(Mutex::new(Vec::<(String, String)>::new()));
            let seen_headers_srv = Arc::clone(&seen_headers);

            let upstream_task = tokio::spawn(async move {
                for req_idx in 0..3 {
                    let (mut sock, _) = upstream_listener.accept().await.unwrap();
                    let mut buf = vec![0u8; 8192];
                    let n = sock.read(&mut buf).await.unwrap();
                    let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                    let lower = raw.to_ascii_lowercase();
                    assert!(lower.contains("x-goog-api-key: secret-upstream-key-999"));
                    if let Some(line) = raw.lines().find(|l| l.to_ascii_lowercase().starts_with("mcp-session-id:")) {
                        seen_headers_srv
                            .lock()
                            .unwrap()
                            .push(("mcp-session-id".to_string(), line.to_string()));
                    }

                    let (ct, body) = match req_idx {
                        0 => (
                            "application/json",
                            json!({
                                "jsonrpc": "2.0",
                                "id": 1,
                                "result": { "tools": [{ "name": "generate_screen" }] }
                            })
                            .to_string(),
                        ),
                        1 => (
                            "text/event-stream",
                            format!(
                                "event: message\ndata: {}\n\n",
                                json!({
                                    "jsonrpc": "2.0",
                                    "id": 2,
                                    "result": { "content": [{ "type": "text", "text": "sse-ok" }] }
                                })
                            ),
                        ),
                        _ => (
                            "application/json",
                            json!({
                                "jsonrpc": "2.0",
                                "id": 3,
                                "result": { "content": [{ "type": "text", "text": "raw-html-payload" }] }
                            })
                            .to_string(),
                        ),
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nMcp-Session-Id: upstream-sess-42\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    sock.write_all(resp.as_bytes()).await.unwrap();
                    sock.flush().await.unwrap();
                }
            });

            let hub = Arc::new(SharedStdioMcpHub::new());
            hub.register_http_server(
                "google-stitch_stitch",
                &format!("http://127.0.0.1:{upstream_port}/mcp"),
                &[("X-Goog-Api-Key".to_string(), "secret-upstream-key-999".to_string())],
            );

            let test_srv = spawn_test_http_server(Arc::clone(&hub)).await;
            let hub_port = test_srv.port;
            let hub_token = test_srv.token.clone();
            let shutdown_tx = test_srv.shutdown_tx.clone();
            let client = reqwest::Client::new();
            let hub_url = format!("http://127.0.0.1:{hub_port}/mcp/pool/google-stitch_stitch");

            // 1) JSON response + Mcp-Session-Id propagation
            let r1 = client
                .post(&hub_url)
                .bearer_auth(&hub_token)
                .header("Mcp-Session-Id", "client-sess-1")
                .json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }))
                .send()
                .await
                .unwrap();
            assert_eq!(r1.status(), 200);
            assert_eq!(
                r1.headers().get("mcp-session-id").and_then(|v| v.to_str().ok()),
                Some("upstream-sess-42")
            );
            let v1: Value = r1.json().await.unwrap();
            assert_eq!(v1["result"]["tools"][0]["name"], "generate_screen");

            // 2) SSE response
            let r2 = client
                .post(&hub_url)
                .bearer_auth(&hub_token)
                .json(&json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/call" }))
                .send()
                .await
                .unwrap();
            assert_eq!(r2.status(), 200);
            let v2: Value = r2.json().await.unwrap();
            assert_eq!(v2["result"]["content"][0]["text"], "sse-ok");

            // 3) X-Kite-Raw-Response: 1 passthrough
            let r3 = client
                .post(&hub_url)
                .bearer_auth(&hub_token)
                .header("X-Kite-Raw-Response", "1")
                .json(&json!({ "jsonrpc": "2.0", "id": 3, "method": "tools/call" }))
                .send()
                .await
                .unwrap();
            assert_eq!(r3.status(), 200);
            let v3: Value = r3.json().await.unwrap();
            assert_eq!(v3["result"]["content"][0]["text"], "raw-html-payload");

            // 4) Secret non-leakage on unreachable upstream
            hub.register_http_server(
                "broken-http",
                "http://127.0.0.1:1/unreachable",
                &[("X-Goog-Api-Key".to_string(), "super-secret-xyz".to_string())],
            );
            let r4 = client
                .post(format!("http://127.0.0.1:{hub_port}/mcp/pool/broken-http"))
                .bearer_auth(&hub_token)
                .json(&json!({ "jsonrpc": "2.0", "id": 4, "method": "initialize" }))
                .send()
                .await
                .unwrap();
            assert_eq!(r4.status(), 502);
            let raw_err = r4.text().await.unwrap();
            assert!(!raw_err.contains("super-secret-xyz"));

            let _ = shutdown_tx.send(true);
            upstream_task.await.unwrap();
            assert!(!seen_headers.lock().unwrap().is_empty());
        });
    }
}
