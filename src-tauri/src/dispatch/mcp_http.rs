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
        #[cfg(unix)]
        crate::persist::set_private_dir_perms(parent);
    }
    let payload = json!({
        "url": format!("http://127.0.0.1:{port}"),
        "token": token,
        "pid": std::process::id(),
    });
    let bytes = serde_json::to_vec_pretty(&payload).unwrap_or_default();
    let tmp = path.with_extension("json.tmp");
    if crate::persist::write_private_file(&tmp, &bytes).is_ok() {
        if std::fs::rename(&tmp, path).is_ok() {
            #[cfg(unix)]
            crate::persist::set_private_file_perms(path);
            return Ok(());
        }
        let _ = std::fs::remove_file(&tmp);
    }
    crate::persist::write_private_file(path, &bytes)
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
    let (thread_role_fallback, thread_swarm_member_fallback) = resolved_thread_id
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
        .unwrap_or((None, None));
    let swarm_member = header_swarm_member.or(thread_swarm_member_fallback);
    // Recorded thread subagentRole is authoritative; caller-supplied headers cannot widen it.
    let effective_role = thread_role_fallback.or(header_role_hint);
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
#[path = "mcp_http_tests.rs"]
mod tests;
