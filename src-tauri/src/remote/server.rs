use crate::remote::auth::{host_name, percent_decode, AuthStore, PairError, PairedDeviceInfo};
use crate::remote::events::RemoteEventBus;
use crate::remote::preview_proxy::{
    extract_preview_cookie, handle_preview_bootstrap, is_reserved_control_path, proxy_http_request,
    PreviewSessionStore, MAX_PROXY_BODY_BYTES, PREVIEW_BOOTSTRAP_PATH,
};
use crate::remote::rpc::{dispatch_frame, RpcContext};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;
use std::io::SeekFrom;
use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{Response as HttpResponse, StatusCode};
use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;
use tokio_tungstenite::tungstenite::protocol::CloseFrame;
use tokio_tungstenite::tungstenite::Message;

const MAX_HEADER_BYTES: usize = 32 * 1024;
const MAX_PAIR_BODY_BYTES: usize = 64 * 1024;
const MAX_ATTACHMENT_BODY_BYTES: usize = 15 * 1024 * 1024;
const MAX_ATTACHMENT_DECODED_BYTES: usize = 10 * 1024 * 1024;
const HEARTBEAT_SECS: u64 = 25;
const ENDPOINT_WATCHER_INTERVAL_SECS: u64 = 15;
const MAX_IN_FLIGHT_RPCS: usize = 16;

pub struct ServerHandle {
    pub local_addr: SocketAddr,
    pub shutdown_tx: watch::Sender<bool>,
    pub join_handle: tokio::task::JoinHandle<()>,
    pub preview_sessions: Arc<PreviewSessionStore>,
}

pub async fn start_server(
    bind_addr: SocketAddr,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
) -> Result<ServerHandle, String> {
    start_server_with_previews(bind_addr, auth, events, Arc::new(PreviewSessionStore::new())).await
}

pub async fn start_server_with_previews(
    bind_addr: SocketAddr,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
) -> Result<ServerHandle, String> {
    let listener = TcpListener::bind(bind_addr)
        .await
        .map_err(|e| format!("Failed binding remote gateway on {bind_addr}: {e}"))?;
    let local_addr = listener
        .local_addr()
        .map_err(|e| format!("Failed reading local address: {e}"))?;
    preview_sessions.set_gateway_port(local_addr.port());
    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    crate::remote::mobile_update::spawn_update_watcher(Arc::clone(&events), shutdown_rx.clone());
    #[cfg(not(test))]
    spawn_endpoint_watcher(Arc::clone(&events), shutdown_rx.clone());
    crate::remote::events::spawn_activity_watcher(Arc::clone(&events), shutdown_rx.clone());

    let preview_sessions_loop = Arc::clone(&preview_sessions);
    let join_handle = tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        events.disconnect_all();
                        break;
                    }
                }
                accepted = listener.accept() => {
                    match accepted {
                        Ok((stream, _)) => {
                            let auth_c = Arc::clone(&auth);
                            let events_c = Arc::clone(&events);
                            let previews_c = Arc::clone(&preview_sessions_loop);
                            let shutdown_c = shutdown_rx.clone();
                            tokio::spawn(async move {
                                handle_connection(stream, auth_c, events_c, previews_c, shutdown_c).await;
                            });
                        }
                        Err(_) => tokio::time::sleep(Duration::from_millis(20)).await,
                    }
                }
            }
        }
    });

    Ok(ServerHandle {
        local_addr,
        shutdown_tx,
        join_handle,
        preview_sessions,
    })
}

#[cfg(not(test))]
fn spawn_endpoint_watcher(
    events: Arc<RemoteEventBus>,
    shutdown_rx: watch::Receiver<bool>,
) -> tokio::task::JoinHandle<()> {
    spawn_endpoint_watcher_with(
        events,
        shutdown_rx,
        Duration::from_secs(ENDPOINT_WATCHER_INTERVAL_SECS),
        crate::remote::current_candidate_urls,
    )
}

pub(crate) fn spawn_endpoint_watcher_with<F>(
    events: Arc<RemoteEventBus>,
    mut shutdown_rx: watch::Receiver<bool>,
    interval: Duration,
    probe: F,
) -> tokio::task::JoinHandle<()>
where
    F: Fn() -> Vec<String> + Send + Sync + 'static,
{
    let probe = Arc::new(probe);
    tokio::spawn(async move {
        let initial_probe = Arc::clone(&probe);
        let mut last_urls: Option<Vec<String>> = tokio::task::spawn_blocking(move || initial_probe())
            .await
            .ok()
            .filter(|urls| !urls.is_empty());

        let mut ticker = tokio::time::interval(interval);
        ticker.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        ticker.tick().await;

        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                _ = ticker.tick() => {
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    if events.connected_clients() == 0 {
                        continue;
                    }
                    let tick_probe = Arc::clone(&probe);
                    let current = tokio::task::spawn_blocking(move || tick_probe())
                        .await
                        .ok()
                        .unwrap_or_default();
                    if *shutdown_rx.borrow() {
                        break;
                    }
                    if !current.is_empty() && last_urls.as_ref() != Some(&current) {
                        last_urls = Some(current.clone());
                        events.publish(
                            "gateway.endpoints_changed",
                            json!({ "candidateUrls": current }),
                        );
                    }
                }
            }
        }
    })
}

async fn handle_connection(
    stream: TcpStream,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
    shutdown_rx: watch::Receiver<bool>,
) {
    let head = match peek_http_head(&stream).await {
        Some(bytes) => bytes,
        None => return,
    };
    let head_str = String::from_utf8_lossy(&head);
    let mut lines = head_str.lines();
    let req_line = lines.next().unwrap_or("");
    let target = req_line.split_whitespace().nth(1).unwrap_or("/");
    let path = target.split('?').next().unwrap_or("/");
    let is_ws_upgrade = lines.any(|line| {
        line.split_once(':').is_some_and(|(k, v)| {
            k.trim().eq_ignore_ascii_case("upgrade") && v.to_ascii_lowercase().contains("websocket")
        })
    });

    if is_ws_upgrade && (path == "/ws" || path.starts_with("/ws/")) {
        handle_ws_connection(stream, auth, events, preview_sessions, shutdown_rx).await;
    } else {
        handle_http_connection(stream, auth, events, preview_sessions).await;
    }
}

async fn peek_http_head(stream: &TcpStream) -> Option<Vec<u8>> {
    let mut buf = [0u8; 8192];
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(2), stream.peek(&mut buf)).await else {
            return None;
        };
        if n == 0 {
            return None;
        }
        let slice = &buf[..n];
        if slice.windows(4).any(|w| w == b"\r\n\r\n")
            || slice.windows(2).any(|w| w == b"\n\n")
            || n == buf.len()
            || Instant::now() >= deadline
        {
            return Some(slice.to_vec());
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

fn reject_ws(status: StatusCode, message: &str) -> ErrorResponse {
    HttpResponse::builder()
        .status(status)
        .header("Content-Type", "application/json")
        .body(Some(json!({ "error": message }).to_string()))
        .unwrap_or_else(|_| HttpResponse::new(Some(message.to_string())))
}

fn extract_ws_token(req: &Request) -> Option<String> {
    if let Some(auth_val) = req.headers().get("authorization").and_then(|v| v.to_str().ok()) {
        let trimmed = auth_val.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let tok = trimmed[7..].trim();
            if !tok.is_empty() {
                return Some(tok.to_string());
            }
        }
    }
    let query = req.uri().query()?;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "token" {
                let decoded = percent_decode(v);
                if !decoded.trim().is_empty() {
                    return Some(decoded.trim().to_string());
                }
            }
        }
    }
    None
}

struct WsConnectionGuard {
    device_id: String,
    conn_id: u64,
    events: Arc<RemoteEventBus>,
    subscribed_threads: Arc<Mutex<HashSet<String>>>,
}

impl Drop for WsConnectionGuard {
    fn drop(&mut self) {
        let threads: Vec<String> = {
            let mut set = self.subscribed_threads.lock().unwrap_or_else(|e| e.into_inner());
            set.drain().collect()
        };
        for tid in threads {
            self.events.remove_thread_subscriber(&tid);
        }
        self.events.unregister_connection(&self.device_id, self.conn_id);
    }
}

async fn handle_ws_connection(
    stream: TcpStream,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let authed_slot: Arc<Mutex<Option<(PairedDeviceInfo, bool)>>> = Arc::new(Mutex::new(None));
    let auth_c = Arc::clone(&auth);
    let slot_c = Arc::clone(&authed_slot);

    let ws_res = tokio_tungstenite::accept_hdr_async(stream, move |req: &Request, resp: Response| {
        if req.uri().path() != "/ws" {
            return Err(reject_ws(StatusCode::NOT_FOUND, "WebSocket path must be /ws."));
        }
        let Some(token) = extract_ws_token(req) else {
            return Err(reject_ws(StatusCode::UNAUTHORIZED, "Missing device token."));
        };
        let Some((device, needs_persist)) = auth_c.verify_device_token_no_io(&token) else {
            return Err(reject_ws(StatusCode::UNAUTHORIZED, "Invalid or revoked device token."));
        };
        *slot_c.lock().unwrap_or_else(|e| e.into_inner()) = Some((device, needs_persist));
        Ok(resp)
    })
    .await;

    let Ok(ws_stream) = ws_res else { return };
    let Some((device, needs_persist)) = authed_slot.lock().unwrap_or_else(|e| e.into_inner()).take() else {
        return;
    };
    if needs_persist {
        let auth_p = Arc::clone(&auth);
        let _ = tokio::task::spawn_blocking(move || auth_p.flush_config_to_disk());
    }

    let (conn_id, mut kill_rx) = events.register_connection(&device.id);
    let subscribed_threads = Arc::new(Mutex::new(HashSet::new()));
    let _guard = WsConnectionGuard {
        device_id: device.id.clone(),
        conn_id,
        events: Arc::clone(&events),
        subscribed_threads: Arc::clone(&subscribed_threads),
    };

    let ctx = Arc::new(RpcContext {
        auth,
        events: Arc::clone(&events),
        subscribed_threads: Arc::clone(&subscribed_threads),
        device_id: device.id.clone(),
        preview_sessions,
    });
    let rpc_sem = Arc::new(tokio::sync::Semaphore::new(MAX_IN_FLIGHT_RPCS));
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (out_tx, mut out_rx) = mpsc::unbounded_channel::<String>();
    let mut event_rx = events.subscribe_events();
    let mut heartbeat = tokio::time::interval(Duration::from_secs(HEARTBEAT_SECS));
    heartbeat.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    heartbeat.tick().await;

    loop {
        tokio::select! {
            msg = ws_rx.next() => match msg {
                Some(Ok(Message::Text(txt))) => {
                    let permit = match Arc::clone(&rpc_sem).try_acquire_owned() {
                        Ok(p) => p,
                        Err(_) => {
                            let req_id = serde_json::from_str::<Value>(&txt)
                                .ok()
                                .and_then(|v| v.get("id").and_then(Value::as_str).map(str::to_string))
                                .unwrap_or_default();
                            let err = crate::remote::rpc::err_frame(
                                &req_id,
                                crate::remote::rpc::RpcError::new("rate_limited", "Too many concurrent RPC requests."),
                            );
                            let _ = out_tx.send(err);
                            continue;
                        }
                    };
                    let ctx_c = Arc::clone(&ctx);
                    let out_tx_c = out_tx.clone();
                    tokio::spawn(async move {
                        let _permit = permit;
                        if let Some(reply) = dispatch_frame(&ctx_c, &txt).await {
                            let _ = out_tx_c.send(reply);
                        }
                    });
                }
                Some(Ok(Message::Ping(data))) => {
                    if ws_tx.send(Message::Pong(data)).await.is_err() { break; }
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                _ => {}
            },
            out = out_rx.recv() => match out {
                Some(txt) => if ws_tx.send(Message::Text(txt)).await.is_err() { break; },
                None => break,
            },
            ev = event_rx.recv() => match ev {
                Ok(push) => {
                    if let Some(ref tid) = push.thread_id {
                        if !subscribed_threads.lock().unwrap_or_else(|e| e.into_inner()).contains(tid) {
                            continue;
                        }
                    }
                    if ws_tx.send(Message::Text(push.to_wire_json())).await.is_err() { break; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    let (seq, ts) = events.next_seq_and_ts();
                    let notice = json!({
                        "type": "event",
                        "event": "gateway.resync_required",
                        "seq": seq,
                        "ts": ts,
                        "payload": { "skipped": skipped },
                    })
                    .to_string();
                    if ws_tx.send(Message::Text(notice)).await.is_err() { break; }
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            },
            _ = kill_rx.changed() => {
                if *kill_rx.borrow() {
                    let _ = ws_tx.send(Message::Close(Some(CloseFrame {
                        code: CloseCode::Policy,
                        reason: "Device revoked".into(),
                    }))).await;
                    break;
                }
            }
            _ = shutdown_rx.changed() => {
                if *shutdown_rx.borrow() {
                    let _ = ws_tx.send(Message::Close(Some(CloseFrame {
                        code: CloseCode::Away,
                        reason: "Gateway shutting down".into(),
                    }))).await;
                    break;
                }
            }
            _ = heartbeat.tick() => {
                let ping = json!({ "type": "ping", "ts": crate::remote::auth::now_unix_ms() }).to_string();
                if ws_tx.send(Message::Text(ping)).await.is_err() { break; }
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairBody {
    code: String,
    secret: String,
    device_name: String,
    platform: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct StageAttachmentBody {
    display_name: Option<String>,
    mime_type: Option<String>,
    data_base64: String,
}

enum HttpBodyError {
    TooLarge,
    Invalid(&'static str),
    Io,
}

fn is_valid_thread_segment(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 80
        && id
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
}

fn parse_thread_attachments_route(path: &str) -> Option<String> {
    let rest = path.strip_prefix("/api/v1/threads/")?;
    let raw_id = rest.strip_suffix("/attachments")?;
    if raw_id.is_empty() || raw_id.contains('/') || raw_id.contains('\\') {
        return None;
    }
    let decoded = percent_decode(raw_id);
    let trimmed = decoded.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn strip_data_url_prefix(raw: &str) -> (Option<&str>, &str) {
    let trimmed = raw.trim();
    if let Some(rest) = trimmed.strip_prefix("data:") {
        if let Some((meta, payload)) = rest.split_once(',') {
            let meta_lower = meta.to_ascii_lowercase();
            if meta_lower.ends_with(";base64") {
                let mime = meta[..meta.len() - 7].trim();
                let mime_opt = if mime.is_empty() { None } else { Some(mime) };
                return (mime_opt, payload.trim());
            }
        }
    }
    (None, trimmed)
}

fn is_allowed_mobile_attachment_mime(mime: &str) -> bool {
    matches!(
        mime.trim().to_ascii_lowercase().as_str(),
        "image/png"
            | "image/jpeg"
            | "image/jpg"
            | "image/webp"
            | "image/gif"
            | "image/bmp"
            | "text/plain"
    )
}

async fn read_http_body(
    stream: &mut TcpStream,
    initial_body: Vec<u8>,
    content_len: Option<usize>,
    is_chunked: bool,
    max_bytes: usize,
) -> Result<Vec<u8>, HttpBodyError> {
    if is_chunked {
        return read_chunked_http_body(stream, initial_body, max_bytes).await;
    }
    let expected = content_len.unwrap_or(0);
    if expected > max_bytes || initial_body.len() > max_bytes {
        return Err(HttpBodyError::TooLarge);
    }
    let mut body = initial_body;
    let mut tmp = [0u8; 8192];
    while body.len() < expected {
        let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp)).await
        else {
            return Err(HttpBodyError::Io);
        };
        if n == 0 {
            break;
        }
        body.extend_from_slice(&tmp[..n]);
        if body.len() > max_bytes {
            return Err(HttpBodyError::TooLarge);
        }
    }
    if expected > 0 && body.len() > expected {
        body.truncate(expected);
    }
    Ok(body)
}

async fn read_chunked_http_body(
    stream: &mut TcpStream,
    mut raw: Vec<u8>,
    max_bytes: usize,
) -> Result<Vec<u8>, HttpBodyError> {
    let mut decoded = Vec::new();
    let mut cursor = 0usize;
    let mut tmp = [0u8; 8192];

    loop {
        let line_end = loop {
            if let Some(rel) = find_subslice(&raw[cursor..], b"\r\n") {
                break cursor + rel;
            }
            if raw.len().saturating_sub(cursor) > 1024 {
                return Err(HttpBodyError::Invalid("Malformed chunked header"));
            }
            let Ok(Ok(n)) =
                tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp)).await
            else {
                return Err(HttpBodyError::Io);
            };
            if n == 0 {
                return Err(HttpBodyError::Invalid("Unexpected EOF in chunked body"));
            }
            raw.extend_from_slice(&tmp[..n]);
        };

        let size_line = String::from_utf8_lossy(&raw[cursor..line_end]);
        let size_hex = size_line.split(';').next().unwrap_or("").trim();
        let chunk_size = usize::from_str_radix(size_hex, 16)
            .map_err(|_| HttpBodyError::Invalid("Invalid chunk size"))?;
        cursor = line_end + 2;

        if chunk_size == 0 {
            break;
        }
        if decoded.len().saturating_add(chunk_size) > max_bytes {
            return Err(HttpBodyError::TooLarge);
        }

        let needed_end = cursor
            .checked_add(chunk_size)
            .and_then(|v| v.checked_add(2))
            .ok_or(HttpBodyError::TooLarge)?;
        while raw.len() < needed_end {
            let Ok(Ok(n)) =
                tokio::time::timeout(Duration::from_secs(10), stream.read(&mut tmp)).await
            else {
                return Err(HttpBodyError::Io);
            };
            if n == 0 {
                return Err(HttpBodyError::Invalid("Unexpected EOF in chunk payload"));
            }
            raw.extend_from_slice(&tmp[..n]);
        }

        decoded.extend_from_slice(&raw[cursor..cursor + chunk_size]);
        if &raw[cursor + chunk_size..cursor + chunk_size + 2] != b"\r\n" {
            return Err(HttpBodyError::Invalid("Missing CRLF after chunk"));
        }
        cursor = needed_end;
        if cursor > 65536 {
            raw.drain(..cursor);
            cursor = 0;
        }
    }

    Ok(decoded)
}

async fn handle_http_connection(
    mut stream: TcpStream,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
) {
    let mut buf = Vec::with_capacity(2048);
    let mut tmp = [0u8; 2048];
    let header_end: usize;
    let sep_len: usize;
    loop {
        let Ok(Ok(n)) = tokio::time::timeout(Duration::from_secs(5), stream.read(&mut tmp)).await else {
            return;
        };
        if n == 0 { return; }
        buf.extend_from_slice(&tmp[..n]);
        if let Some(pos) = find_subslice(&buf, b"\r\n\r\n") {
            header_end = pos; sep_len = 4; break;
        }
        if let Some(pos) = find_subslice(&buf, b"\n\n") {
            header_end = pos; sep_len = 2; break;
        }
        if buf.len() > MAX_HEADER_BYTES {
            let _ = write_http(&mut stream, 431, "Request Header Fields Too Large", Some(json!({ "error": "Headers too large" }))).await;
            return;
        }
    }

    let head_str = String::from_utf8_lossy(&buf[..header_end]);
    let mut lines = head_str.lines();
    let req_line = lines.next().unwrap_or("");
    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("").to_ascii_uppercase();
    let raw_target = parts.next().unwrap_or("/");
    let (path, raw_query) = raw_target.split_once('?').unwrap_or((raw_target, ""));

    let mut content_len: Option<usize> = None;
    let mut is_chunked = false;
    let mut auth_header: Option<String> = None;
    let mut range_header: Option<String> = None;
    let mut if_range_header: Option<String> = None;
    let mut if_match_header: Option<String> = None;
    let mut raw_headers: Vec<(String, String)> = Vec::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim();
            let val = v.trim();
            raw_headers.push((key.to_string(), val.to_string()));
            if key.eq_ignore_ascii_case("authorization") {
                auth_header = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("range") {
                range_header = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("if-range") {
                if_range_header = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("if-match") {
                if_match_header = Some(val.to_string());
            } else if key.eq_ignore_ascii_case("transfer-encoding") {
                if val.to_ascii_lowercase().contains("chunked") {
                    is_chunked = true;
                }
            } else if key.eq_ignore_ascii_case("content-length") {
                match val.parse::<usize>() {
                    Ok(len) => {
                        if let Some(prev) = content_len {
                            if prev != len {
                                let _ = write_http(
                                    &mut stream,
                                    400,
                                    "Bad Request",
                                    Some(json!({ "error": "Conflicting Content-Length headers" })),
                                )
                                .await;
                                return;
                            }
                        }
                        content_len = Some(len);
                    }
                    Err(_) => {
                        let _ = write_http(&mut stream, 400, "Bad Request", Some(json!({ "error": "Invalid Content-Length" }))).await;
                        return;
                    }
                }
            }
        }
    }

    if is_chunked && content_len.is_some() {
        let _ = write_http(
            &mut stream,
            400,
            "Bad Request",
            Some(json!({ "error": "Conflicting Transfer-Encoding and Content-Length headers" })),
        )
        .await;
        return;
    }

    let body_start = header_end + sep_len;
    let initial_body = buf[body_start..].to_vec();

    if method == "GET" && path == PREVIEW_BOOTSTRAP_PATH {
        let session_tok = parse_query_str(raw_query, "session");
        let is_https = raw_headers.iter().any(|(k, v)| {
            k.eq_ignore_ascii_case("x-forwarded-proto")
                && v.split(',')
                    .next()
                    .is_some_and(|p| p.trim().eq_ignore_ascii_case("https"))
        });
        handle_preview_bootstrap(
            &mut stream,
            session_tok.as_deref(),
            is_https,
            &auth,
            &preview_sessions,
        )
        .await;
        return;
    }

    if method == "POST" {
        if let Some(thread_id) = parse_thread_attachments_route(path) {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query)
                .await
                .is_none()
            {
                return;
            }
            if !is_valid_thread_segment(&thread_id) {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "Invalid threadId", "code": "invalid_params" })),
                )
                .await;
                return;
            }
            let body = match read_http_body(
                &mut stream,
                initial_body,
                content_len,
                is_chunked,
                MAX_ATTACHMENT_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http(
                        &mut stream,
                        413,
                        "Payload Too Large",
                        Some(json!({ "error": "Attachment payload exceeds the 10 MiB limit", "code": "payload_too_large" })),
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http(
                        &mut stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "invalid_params" })),
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };

            let Ok(req) = serde_json::from_slice::<StageAttachmentBody>(&body) else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "Malformed JSON payload", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let display_name = req
                .display_name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("attachment")
                .to_string();
            let (data_url_mime, clean_b64) = strip_data_url_prefix(&req.data_base64);
            if clean_b64.is_empty() {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "dataBase64 is required", "code": "invalid_params" })),
                )
                .await;
                return;
            }
            let explicit_mime = req
                .mime_type
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(data_url_mime);
            let mut effective_mime =
                crate::chat_attachments::infer_mime_type(&display_name, explicit_mime);
            if effective_mime.eq_ignore_ascii_case("image/jpg") {
                effective_mime = "image/jpeg".to_string();
            }
            if !is_allowed_mobile_attachment_mime(&effective_mime) {
                let _ = write_http(
                    &mut stream,
                    415,
                    "Unsupported Media Type",
                    Some(json!({ "error": format!("Unsupported attachment MIME type '{effective_mime}'"), "code": "unsupported_media_type" })),
                )
                .await;
                return;
            }
            let clean_b64_owned = clean_b64.to_string();
            let stage_res = tokio::task::spawn_blocking(move || {
                let compact_len = clean_b64_owned
                    .bytes()
                    .filter(|b| !b.is_ascii_whitespace())
                    .count();
                if compact_len > (MAX_ATTACHMENT_DECODED_BYTES / 3) * 4 + 4 {
                    return Err((413u16, "Payload Too Large", "payload_too_large", "Attachment exceeds 10 MiB limit"));
                }
                let Some(decoded) = crate::chat_attachments::decode_base64(&clean_b64_owned) else {
                    return Err((400u16, "Bad Request", "invalid_params", "Invalid base64 attachment data"));
                };
                if decoded.is_empty() {
                    return Err((400u16, "Bad Request", "invalid_params", "Attachment payload cannot be empty"));
                }
                if decoded.len() > MAX_ATTACHMENT_DECODED_BYTES {
                    return Err((413u16, "Payload Too Large", "payload_too_large", "Attachment exceeds 10 MiB limit"));
                }
                crate::chat_attachments::stage_blob_attachment_with_mime(
                    &thread_id,
                    &display_name,
                    Some(&effective_mime),
                    &clean_b64_owned,
                )
                .ok_or((500u16, "Internal Server Error", "internal_error", "Failed staging attachment"))
            })
            .await;

            match stage_res {
                Ok(Ok(staged)) => {
                    let _ = write_http(
                        &mut stream,
                        200,
                        "OK",
                        Some(json!({ "ok": true, "attachment": staged })),
                    )
                    .await;
                }
                Ok(Err((status, reason, code, msg))) => {
                    let _ = write_http(
                        &mut stream,
                        status,
                        reason,
                        Some(json!({ "error": msg, "code": code })),
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http(
                        &mut stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Attachment worker failed", "code": "internal_error" })),
                    )
                    .await;
                }
            }
            return;
        }
    }

    match (method.as_str(), path) {
        ("OPTIONS", p) if is_reserved_control_path(p) || extract_preview_cookie(&raw_headers).is_none() => {
            let _ = write_http(&mut stream, 204, "No Content", None).await;
        }
        ("GET", "/api/v1/health") => {
            let payload = json!({
                "ok": true,
                "protocol": "kite-remote/v1",
                "appVersion": env!("CARGO_PKG_VERSION"),
                "hostName": host_name(),
                "pairingActive": auth.has_active_pairing(),
            });
            let _ = write_http(&mut stream, 200, "OK", Some(payload)).await;
        }
        ("GET", "/api/v1/session") => {
            let Some(device) = verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query).await else {
                return;
            };
            let _ = write_http(&mut stream, 200, "OK", Some(json!({ "ok": true, "deviceId": device.id }))).await;
        }
        ("GET", "/api/v1/mobile/update") => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query).await.is_none() {
                return;
            }
            let current_version_code = parse_query_u32(raw_query, "currentVersionCode");
            let Ok(payload) = tokio::task::spawn_blocking(move || {
                crate::remote::mobile_update::check_mobile_update(current_version_code)
            })
            .await
            else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Mobile update check failed" })),
                )
                .await;
                return;
            };
            let _ = write_http(&mut stream, 200, "OK", Some(payload)).await;
        }
        ("GET" | "HEAD", "/api/v1/mobile/update/apk") => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query).await.is_none() {
                return;
            }
            let latest = tokio::task::spawn_blocking(crate::remote::mobile_update::read_latest_manifest)
                .await
                .ok()
                .flatten();
            let Some((manifest, apk_path)) = latest else {
                let _ = write_http(
                    &mut stream,
                    404,
                    "Not Found",
                    Some(json!({ "error": "No mobile APK update available" })),
                )
                .await;
                return;
            };
            let Ok(mut file) = tokio::fs::File::open(&apk_path).await else {
                let _ = write_http(
                    &mut stream,
                    404,
                    "Not Found",
                    Some(json!({ "error": "Mobile APK file not found" })),
                )
                .await;
                return;
            };
            let Ok(meta) = file.metadata().await else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Failed reading APK metadata" })),
                )
                .await;
                return;
            };
            let total_len = meta.len();
            let is_head = method == "HEAD";
            let safe_sha256: String = manifest
                .sha256
                .chars()
                .filter(|c| !matches!(c, '\r' | '\n' | '"'))
                .collect();
            let safe_filename: String = manifest
                .filename
                .chars()
                .filter(|c| !matches!(c, '\r' | '\n' | '"'))
                .collect();

            if let Some(raw_if_match) = if_match_header.as_deref() {
                if !if_match_satisfied(raw_if_match, &safe_sha256) {
                    let headers = format!(
                        "HTTP/1.1 412 Precondition Failed\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Content-Length: 0\r\n\
                         Access-Control-Allow-Origin: *\r\n\
                         Connection: close\r\n\r\n",
                        safe_sha256,
                        safe_sha256,
                    );
                    let _ = stream.write_all(headers.as_bytes()).await;
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                    return;
                }
            }

            let effective_range_header = match (range_header.as_deref(), if_range_header.as_deref()) {
                (Some(range_raw), Some(if_range_raw)) => {
                    if etag_matches_sha256(if_range_raw, &safe_sha256) {
                        Some(range_raw)
                    } else {
                        None
                    }
                }
                (Some(range_raw), None) => Some(range_raw),
                (None, _) => None,
            };

            match effective_range_header.map(|raw| parse_http_byte_range(raw, total_len)) {
                Some(Err(())) => {
                    let headers = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\n\
                         Content-Range: bytes */{}\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Content-Length: 0\r\n\
                         Access-Control-Allow-Origin: *\r\n\
                         Connection: close\r\n\r\n",
                        total_len,
                        safe_sha256,
                        safe_sha256,
                    );
                    let _ = stream.write_all(headers.as_bytes()).await;
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                    return;
                }
                Some(Ok(Some((start, end)))) => {
                    let range_len = end - start + 1;
                    let headers = format!(
                        "HTTP/1.1 206 Partial Content\r\n\
                         Content-Type: application/vnd.android.package-archive\r\n\
                         Content-Length: {}\r\n\
                         Content-Range: bytes {}-{}/{}\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         Content-Disposition: attachment; filename=\"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Access-Control-Allow-Origin: *\r\n\
                         Connection: close\r\n\r\n",
                        range_len,
                        start,
                        end,
                        total_len,
                        safe_sha256,
                        safe_filename,
                        safe_sha256,
                    );
                    if is_head {
                        let _ = stream.write_all(headers.as_bytes()).await;
                        let _ = stream.flush().await;
                        let _ = stream.shutdown().await;
                        return;
                    }
                    if file.seek(SeekFrom::Start(start)).await.is_err() {
                        return;
                    }
                    if stream_http_file_len(&mut stream, &headers, &mut file, range_len).await.is_err() {
                        return;
                    }
                }
                None | Some(Ok(None)) => {
                    let headers = format!(
                        "HTTP/1.1 200 OK\r\n\
                         Content-Type: application/vnd.android.package-archive\r\n\
                         Content-Length: {}\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         Content-Disposition: attachment; filename=\"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Access-Control-Allow-Origin: *\r\n\
                         Connection: close\r\n\r\n",
                        total_len,
                        safe_sha256,
                        safe_filename,
                        safe_sha256,
                    );
                    if is_head {
                        let _ = stream.write_all(headers.as_bytes()).await;
                        let _ = stream.flush().await;
                        let _ = stream.shutdown().await;
                        return;
                    }
                    if stream_http_file(&mut stream, &headers, &mut file).await.is_err() {
                        return;
                    }
                }
            }
        }
        ("GET", "/api/v1/workspace/file/preview") => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query)
                .await
                .is_none()
            {
                return;
            }
            let Some(raw_path) = parse_query_str(raw_query, "path") else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "path query parameter is required", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let workspace_id = parse_query_str(raw_query, "workspaceId");
            let relative_to = parse_query_str(raw_query, "relativeTo");
            let payload_res = tokio::task::spawn_blocking(move || {
                crate::remote::file_preview::build_preview_payload_for_http(
                    workspace_id.as_deref(),
                    &raw_path,
                    relative_to.as_deref(),
                )
            })
            .await;
            let Ok(res) = payload_res else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "File preview resolution failed", "code": "internal_error" })),
                )
                .await;
                return;
            };
            match res {
                Ok(payload) => {
                    let _ = write_http(&mut stream, 200, "OK", Some(payload)).await;
                }
                Err(err) => {
                    let _ = write_http(
                        &mut stream,
                        err.status,
                        err.reason,
                        Some(json!({ "error": err.message, "code": err.code })),
                    )
                    .await;
                }
            }
        }
        ("GET" | "HEAD", "/api/v1/campaigns/evidence") => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query)
                .await
                .is_none()
            {
                return;
            }
            let Some(slice_id) = parse_query_str(raw_query, "sliceId").filter(|s| !s.trim().is_empty()) else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "sliceId query parameter is required", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let Some(raw_idx) = parse_query_str(raw_query, "artifactIndex") else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "artifactIndex query parameter is required", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let Ok(artifact_index) = raw_idx.trim().parse::<usize>() else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "artifactIndex must be a non-negative integer", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let resolved_res = tokio::task::spawn_blocking(move || {
                crate::agent_campaigns::media::resolve_campaign_evidence_path(
                    &slice_id,
                    artifact_index,
                )
            })
            .await;
            let Ok(res) = resolved_res else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Evidence resolution failed", "code": "internal_error" })),
                )
                .await;
                return;
            };
            let (canon_path, mime_type) = match res {
                Ok(pair) => pair,
                Err(msg) => {
                    let lower = msg.to_ascii_lowercase();
                    let (status, reason, code) = if lower.contains("not found")
                        || lower.contains("missing")
                        || lower.contains("does not exist")
                        || lower.contains("out of range")
                    {
                        (404, "Not Found", "not_found")
                    } else {
                        (400, "Bad Request", "invalid_params")
                    };
                    let _ = write_http(
                        &mut stream,
                        status,
                        reason,
                        Some(json!({ "error": msg, "code": code })),
                    )
                    .await;
                    return;
                }
            };
            let Ok(mut file) = tokio::fs::File::open(&canon_path).await else {
                let _ = write_http(
                    &mut stream,
                    404,
                    "Not Found",
                    Some(json!({ "error": "Evidence file not found", "code": "not_found" })),
                )
                .await;
                return;
            };
            let Ok(meta) = file.metadata().await else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Failed reading evidence metadata", "code": "internal_error" })),
                )
                .await;
                return;
            };
            let is_head = method == "HEAD";
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 Accept-Ranges: bytes\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=30\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n",
                mime_type,
                meta.len(),
            );
            if is_head {
                let _ = stream.write_all(headers.as_bytes()).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            } else {
                let _ = stream_http_file(&mut stream, &headers, &mut file).await;
            }
        }
        ("GET" | "HEAD", "/api/v1/workspace/file/raw") => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query)
                .await
                .is_none()
            {
                return;
            }
            let Some(raw_path) = parse_query_str(raw_query, "path") else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "path query parameter is required", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let workspace_id = parse_query_str(raw_query, "workspaceId");
            let relative_to = parse_query_str(raw_query, "relativeTo");
            let resolved_res = tokio::task::spawn_blocking(move || {
                crate::remote::file_preview::resolve_raw_preview_for_http(
                    workspace_id.as_deref(),
                    &raw_path,
                    relative_to.as_deref(),
                )
            })
            .await;
            let Ok(res) = resolved_res else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "File preview resolution failed", "code": "internal_error" })),
                )
                .await;
                return;
            };
            let resolved = match res {
                Ok(r) => r,
                Err(err) => {
                    let _ = write_http(
                        &mut stream,
                        err.status,
                        err.reason,
                        Some(json!({ "error": err.message, "code": err.code })),
                    )
                    .await;
                    return;
                }
            };
            let Ok(mut file) = tokio::fs::File::open(&resolved.canon_path).await else {
                let _ = write_http(
                    &mut stream,
                    404,
                    "Not Found",
                    Some(json!({ "error": "Preview file not found", "code": "not_found" })),
                )
                .await;
                return;
            };
            let Ok(meta) = file.metadata().await else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Failed reading file metadata", "code": "internal_error" })),
                )
                .await;
                return;
            };
            if meta.len() > crate::remote::file_preview::MAX_IMAGE_BYTES {
                let _ = write_http(
                    &mut stream,
                    413,
                    "Payload Too Large",
                    Some(json!({ "error": "File exceeds the 15 MiB mobile preview limit.", "code": "payload_too_large" })),
                )
                .await;
                return;
            }
            let is_head = method == "HEAD";
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 Accept-Ranges: bytes\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=30\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n",
                resolved.mime_type,
                meta.len(),
            );
            if is_head {
                let _ = stream.write_all(headers.as_bytes()).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            } else {
                let _ = stream_http_file(&mut stream, &headers, &mut file).await;
            }
        }
        (
            "GET" | "HEAD",
            "/api/v1/marketplace/wallpapers/preview"
            | "/api/v1/marketplace/wallpapers/asset"
            | "/api/v1/marketplace/characters/preview"
            | "/api/v1/marketplace/characters/sprite",
        ) => {
            if verify_http_token(&mut stream, &auth, auth_header.as_deref(), raw_query)
                .await
                .is_none()
            {
                return;
            }
            let Some(id) = parse_query_str(raw_query, "id").filter(|s| !s.trim().is_empty()) else {
                let _ = write_http(
                    &mut stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "id query parameter is required", "code": "invalid_params" })),
                )
                .await;
                return;
            };
            let rel_file = parse_query_str(raw_query, "file");
            let route_path = path.to_string();
            let resolved_res = tokio::task::spawn_blocking(move || match route_path.as_str() {
                "/api/v1/marketplace/wallpapers/preview" => {
                    crate::remote::gallery_sync::resolve_wallpaper_preview_bytes(&id)
                }
                "/api/v1/marketplace/wallpapers/asset" => {
                    crate::remote::gallery_sync::resolve_wallpaper_asset_bytes(
                        &id,
                        rel_file.as_deref(),
                    )
                }
                "/api/v1/marketplace/characters/preview" => {
                    crate::remote::gallery_sync::resolve_character_preview_bytes(&id)
                }
                "/api/v1/marketplace/characters/sprite" => {
                    let file = rel_file.unwrap_or_default();
                    crate::remote::gallery_sync::resolve_character_sprite_bytes(&id, &file)
                }
                _ => Err((404, "Not Found".to_string())),
            })
            .await;

            let Ok(res) = resolved_res else {
                let _ = write_http(
                    &mut stream,
                    500,
                    "Internal Server Error",
                    Some(json!({ "error": "Marketplace asset resolution failed", "code": "internal_error" })),
                )
                .await;
                return;
            };

            let (bytes, mime_type) = match res {
                Ok(pair) => pair,
                Err((status, msg)) => {
                    let (reason, code) = match status {
                        400 => ("Bad Request", "invalid_params"),
                        403 => ("Forbidden", "forbidden"),
                        404 => ("Not Found", "not_found"),
                        413 => ("Payload Too Large", "payload_too_large"),
                        _ => ("Internal Server Error", "internal_error"),
                    };
                    let _ = write_http(
                        &mut stream,
                        status,
                        reason,
                        Some(json!({ "error": msg, "code": code })),
                    )
                    .await;
                    return;
                }
            };

            let is_head = method == "HEAD";
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=86400\r\n\
                 Access-Control-Allow-Origin: *\r\n\
                 Connection: close\r\n\r\n",
                mime_type,
                bytes.len(),
            );
            let _ = stream.write_all(headers.as_bytes()).await;
            if !is_head {
                let _ = stream.write_all(&bytes).await;
            }
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
        ("POST", "/api/v1/pair") => {
            let body = match read_http_body(
                &mut stream,
                initial_body,
                content_len,
                is_chunked,
                MAX_PAIR_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http(&mut stream, 413, "Payload Too Large", Some(json!({ "error": "Body exceeds 64 KiB limit" }))).await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http(&mut stream, 400, "Bad Request", Some(json!({ "error": msg }))).await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let Ok(req) = serde_json::from_slice::<PairBody>(&body) else {
                let _ = write_http(&mut stream, 400, "Bad Request", Some(json!({ "error": "Malformed JSON payload" }))).await;
                return;
            };
            let auth_c = Arc::clone(&auth);
            let pair_res = tokio::task::spawn_blocking(move || {
                auth_c.verify_and_consume_pairing(&req.code, &req.secret, &req.device_name, &req.platform)
            })
            .await;
            let Ok(result) = pair_res else {
                let _ = write_http(&mut stream, 500, "Internal Server Error", Some(json!({ "error": "Pairing worker failed" }))).await;
                return;
            };
            match result {
                Ok((device, token)) => {
                    events.publish("gateway.devices_changed", json!({ "count": auth.device_count() }));
                    let _ = write_http(&mut stream, 200, "OK", Some(json!({
                        "deviceId": device.id,
                        "deviceToken": token,
                        "hostName": host_name(),
                        "protocol": "kite-remote/v1",
                        "wsPath": "/ws",
                    }))).await;
                }
                Err(PairError::BadRequest(msg)) => { let _ = write_http(&mut stream, 400, "Bad Request", Some(json!({ "error": msg }))).await; }
                Err(PairError::Unauthorized(msg)) => {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let _ = write_http(&mut stream, 401, "Unauthorized", Some(json!({ "error": msg }))).await;
                }
                Err(PairError::Gone(msg)) => {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let _ = write_http(&mut stream, 410, "Gone", Some(json!({ "error": msg }))).await;
                }
            }
        }
        _ => {
            if !is_reserved_control_path(path) {
                if let Some(cookie_tok) = extract_preview_cookie(&raw_headers) {
                    if let Some(session) = preview_sessions.validate_token(&cookie_tok, &auth) {
                        let body = match read_http_body(
                            &mut stream,
                            initial_body,
                            content_len,
                            is_chunked,
                            MAX_PROXY_BODY_BYTES,
                        )
                        .await
                        {
                            Ok(b) => b,
                            Err(HttpBodyError::TooLarge) => {
                                let _ = write_http(
                                    &mut stream,
                                    413,
                                    "Payload Too Large",
                                    Some(json!({ "error": "Preview proxy body exceeds 16 MiB limit", "code": "payload_too_large" })),
                                )
                                .await;
                                return;
                            }
                            Err(HttpBodyError::Invalid(msg)) => {
                                let _ = write_http(
                                    &mut stream,
                                    400,
                                    "Bad Request",
                                    Some(json!({ "error": msg, "code": "invalid_request" })),
                                )
                                .await;
                                return;
                            }
                            Err(HttpBodyError::Io) => return,
                        };
                        proxy_http_request(&mut stream, &session, &method, raw_target, &raw_headers, body)
                            .await;
                        return;
                    }
                    let _ = write_http(
                        &mut stream,
                        401,
                        "Unauthorized",
                        Some(json!({ "error": "Invalid or expired preview session", "code": "unauthorized" })),
                    )
                    .await;
                    return;
                }
            }
            let _ = write_http(&mut stream, 404, "Not Found", Some(json!({ "error": "Not found" }))).await;
        }
    }
}

fn extract_http_token(auth_header: Option<&str>, raw_query: &str) -> Option<String> {
    auth_header
        .and_then(|raw| {
            let trimmed = raw.trim();
            if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
                Some(trimmed[7..].trim())
            } else {
                None
            }
        })
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            raw_query.split('&').find_map(|kv| {
                let (k, v) = kv.split_once('=')?;
                if k == "token" && !v.trim().is_empty() {
                    let decoded = percent_decode(v.trim());
                    let tok = decoded.trim();
                    if tok.is_empty() { None } else { Some(tok.to_string()) }
                } else {
                    None
                }
            })
        })
}

fn parse_query_str(raw_query: &str, key: &str) -> Option<String> {
    raw_query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        if k == key {
            let decoded = percent_decode(v.trim());
            let trimmed = decoded.trim_matches(' ');
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        } else {
            None
        }
    })
}

fn parse_query_u32(raw_query: &str, key: &str) -> Option<u32> {
    raw_query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        if k == key {
            let decoded = percent_decode(v.trim());
            decoded.trim().parse::<u32>().ok()
        } else {
            None
        }
    })
}

async fn verify_http_token(
    stream: &mut TcpStream,
    auth: &Arc<AuthStore>,
    auth_header: Option<&str>,
    raw_query: &str,
) -> Option<PairedDeviceInfo> {
    let Some(tok) = extract_http_token(auth_header, raw_query) else {
        let _ = write_http(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Missing device token" })),
        )
        .await;
        return None;
    };
    let auth_c = Arc::clone(auth);
    let verified = tokio::task::spawn_blocking(move || auth_c.verify_device_token(&tok))
        .await
        .ok()
        .flatten();
    if verified.is_none() {
        let _ = write_http(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Invalid or revoked device token" })),
        )
        .await;
    }
    verified
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn etag_matches_sha256(raw: &str, current_sha256: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || current_sha256.is_empty() {
        return false;
    }
    // RFC 9110 strong comparison rejects weak entity-tags (`W/"..."`).
    if trimmed.len() >= 2 && trimmed[..2].eq_ignore_ascii_case("w/") {
        return false;
    }
    let unquoted = if trimmed.len() >= 2 && trimmed.starts_with('"') && trimmed.ends_with('"') {
        &trimmed[1..trimmed.len() - 1]
    } else {
        trimmed
    };
    !unquoted.is_empty() && unquoted.eq_ignore_ascii_case(current_sha256)
}

fn if_match_satisfied(raw_header: &str, current_sha256: &str) -> bool {
    raw_header.split(',').any(|entry| {
        let item = entry.trim();
        item == "*" || etag_matches_sha256(item, current_sha256)
    })
}

fn parse_http_byte_range(raw: &str, total_len: u64) -> Result<Option<(u64, u64)>, ()> {
    let Some((unit, spec)) = raw.trim().split_once('=') else {
        return Ok(None);
    };
    if !unit.trim().eq_ignore_ascii_case("bytes") {
        return Ok(None);
    }
    let spec = spec.trim();
    if spec.is_empty() || spec.contains(',') {
        return Ok(None);
    }
    let Some((start_s, end_s)) = spec.split_once('-') else {
        return Err(());
    };
    if total_len == 0 {
        return Err(());
    }
    match (start_s.trim(), end_s.trim()) {
        ("", "") => Err(()),
        ("", suffix_s) => {
            let suffix = suffix_s.parse::<u64>().map_err(|_| ())?;
            if suffix == 0 {
                return Err(());
            }
            let start = total_len.saturating_sub(suffix);
            Ok(Some((start, total_len - 1)))
        }
        (start_s, "") => {
            let start = start_s.parse::<u64>().map_err(|_| ())?;
            if start >= total_len {
                return Err(());
            }
            Ok(Some((start, total_len - 1)))
        }
        (start_s, end_s) => {
            let start = start_s.parse::<u64>().map_err(|_| ())?;
            let end = end_s.parse::<u64>().map_err(|_| ())?;
            if start >= total_len || end < start {
                return Err(());
            }
            Ok(Some((start, end.min(total_len - 1))))
        }
    }
}

async fn stream_http_file_len(
    stream: &mut TcpStream,
    headers: &str,
    file: &mut tokio::fs::File,
    mut remaining: u64,
) -> std::io::Result<()> {
    stream.write_all(headers.as_bytes()).await?;
    let mut chunk = vec![0u8; 65536];
    while remaining > 0 {
        let to_read = (chunk.len() as u64).min(remaining) as usize;
        let n = file.read(&mut chunk[..to_read]).await?;
        if n == 0 {
            break;
        }
        stream.write_all(&chunk[..n]).await?;
        remaining -= n as u64;
    }
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

async fn stream_http_file(
    stream: &mut TcpStream,
    headers: &str,
    file: &mut tokio::fs::File,
) -> std::io::Result<()> {
    stream.write_all(headers.as_bytes()).await?;
    let mut chunk = vec![0u8; 65536];
    loop {
        let n = file.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        stream.write_all(&chunk[..n]).await?;
    }
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}

async fn write_http(stream: &mut TcpStream, status: u16, reason: &str, json_body: Option<Value>) -> std::io::Result<()> {
    let body_bytes = json_body.map(|v| v.to_string().into_bytes()).unwrap_or_default();
    let content_type = if body_bytes.is_empty() { "" } else { "Content-Type: application/json\r\n" };
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n{content_type}Content-Length: {}\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Allow-Headers: Content-Type, Authorization, Range, If-Range, If-Match\r\n\
         Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\r\n\
         Connection: close\r\n\r\n",
        body_bytes.len()
    );
    stream.write_all(head.as_bytes()).await?;
    if !body_bytes.is_empty() {
        stream.write_all(&body_bytes).await?;
    }
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}
