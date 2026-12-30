use crate::remote::auth::{
    host_name, is_tailscale_cgnat, percent_decode, AuthStore, PairError, PairedDeviceInfo,
    WS_TICKET_TTL_SECS,
};
use crate::remote::events::RemoteEventBus;
use crate::remote::preview_proxy::{
    extract_preview_cookie, handle_preview_bootstrap, is_reserved_control_path, proxy_http_request,
    PreviewSessionStore, MAX_PROXY_BODY_BYTES, PREVIEW_BOOTSTRAP_PATH,
};
use crate::remote::rpc::RpcContext;
use crate::remote::ws_transport;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::io::SeekFrom;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::watch;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{Response as HttpResponse, StatusCode};

const MAX_PAIR_BODY_BYTES: usize = 64 * 1024;
const MAX_ATTACHMENT_BODY_BYTES: usize = 15 * 1024 * 1024;
const MAX_ATTACHMENT_DECODED_BYTES: usize = 10 * 1024 * 1024;
const ENDPOINT_WATCHER_INTERVAL_SECS: u64 = 15;
const MAX_IN_FLIGHT_RPCS: usize = 16;
const RATE_LIMIT_FREE_ATTEMPTS: u32 = 3;
const RATE_LIMIT_MAX_BACKOFF_SECS: u64 = 300;

struct FailureRecord {
    failures: u32,
    locked_until: Option<Instant>,
}

#[derive(Default)]
pub(super) struct IpRateLimiter {
    entries: Mutex<HashMap<IpAddr, FailureRecord>>,
}

impl IpRateLimiter {
    pub(super) fn check(&self, ip: Option<IpAddr>) -> Option<u64> {
        let ip = ip?;
        let now = Instant::now();
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let rec = guard.get(&ip)?;
        if let Some(until) = rec.locked_until {
            if until > now {
                let secs = until.saturating_duration_since(now).as_secs().max(1);
                return Some(secs);
            }
        }
        let _ = guard.get_mut(&ip);
        None
    }

    pub(super) fn record_failure(&self, ip: Option<IpAddr>) {
        let Some(ip) = ip else { return };
        let now = Instant::now();
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        if guard.len() > 4096 {
            guard.retain(|_, v| v.locked_until.is_some_and(|u| u > now));
        }
        let rec = guard.entry(ip).or_insert(FailureRecord {
            failures: 0,
            locked_until: None,
        });
        rec.failures = rec.failures.saturating_add(1);
        if rec.failures >= RATE_LIMIT_FREE_ATTEMPTS {
            let exp = (rec.failures - RATE_LIMIT_FREE_ATTEMPTS).min(10);
            let backoff_secs = (1u64 << exp).min(RATE_LIMIT_MAX_BACKOFF_SECS);
            rec.locked_until = Some(now + Duration::from_secs(backoff_secs));
        }
    }

    pub(super) fn record_success(&self, ip: Option<IpAddr>) {
        let Some(ip) = ip else { return };
        self.entries
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(&ip);
    }
}

pub(super) fn is_allowed_cors_origin(origin: &str, configured_public_url: Option<&str>) -> bool {
    let trimmed = origin.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    if trimmed.eq_ignore_ascii_case("tauri://localhost")
        || trimmed.eq_ignore_ascii_case("http://tauri.localhost")
        || trimmed.eq_ignore_ascii_case("https://tauri.localhost")
    {
        return true;
    }
    if let Some(pub_url) = configured_public_url {
        let pub_norm = pub_url.trim().trim_end_matches('/');
        if !pub_norm.is_empty() && trimmed.trim_end_matches('/').eq_ignore_ascii_case(pub_norm) {
            return true;
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return false;
    };
    let authority = rest.trim_end_matches('/');
    if authority.is_empty() || authority.contains('/') || authority.contains('@') {
        return false;
    }
    let host = if authority.starts_with('[') {
        let Some(end_b) = authority.find(']') else {
            return false;
        };
        &authority[1..end_b]
    } else if let Some((h, _port)) = authority.split_once(':') {
        h
    } else {
        authority
    };
    if matches!(host, "localhost" | "127.0.0.1" | "::1") || host.ends_with(".local") {
        return true;
    }
    if lower.starts_with("https://") && (host == "kitecode.dev" || host.ends_with(".kitecode.dev")) {
        return true;
    }
    if host.ends_with(".ts.net") {
        return true;
    }
    if let Ok(ip) = host.parse::<Ipv4Addr>() {
        return is_tailscale_cgnat(ip) || crate::remote::lan::is_private_lan_ipv4(ip);
    }
    false
}

fn resolve_cors_origin(raw_headers: &[(String, String)], auth: &AuthStore) -> Option<String> {
    let origin = raw_headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case("origin"))
        .map(|(_, v)| v.trim())
        .filter(|v| !v.is_empty())?;
    let pub_url = auth.config_snapshot().public_url;
    if is_allowed_cors_origin(origin, pub_url.as_deref()) {
        Some(origin.to_string())
    } else {
        None
    }
}

pub(super) fn is_forwarded_https(
    peer_ip: Option<IpAddr>,
    raw_headers: &[(String, String)],
) -> bool {
    peer_ip.is_some_and(|ip| ip.is_loopback())
        && raw_headers.iter().any(|(k, v)| {
            k.eq_ignore_ascii_case("x-forwarded-proto")
                && v.split(',')
                    .next()
                    .is_some_and(|p| p.trim().eq_ignore_ascii_case("https"))
        })
}

fn format_cors_headers(allowed_origin: Option<&str>) -> String {
    match allowed_origin {
        Some(orig) => format!("Access-Control-Allow-Origin: {orig}\r\nVary: Origin\r\n"),
        None => "Vary: Origin\r\n".to_string(),
    }
}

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
    start_server_inner(bind_addr, auth, events, preview_sessions, None).await
}

#[cfg(test)]
pub(crate) async fn start_server_with_feed_dir(
    bind_addr: SocketAddr,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    mobile_feed_dir: Option<PathBuf>,
) -> Result<ServerHandle, String> {
    start_server_inner(
        bind_addr,
        auth,
        events,
        Arc::new(PreviewSessionStore::new()),
        mobile_feed_dir,
    )
    .await
}

async fn start_server_inner(
    bind_addr: SocketAddr,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    preview_sessions: Arc<PreviewSessionStore>,
    mobile_feed_dir: Option<PathBuf>,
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
    #[cfg(not(test))]
    if bind_addr.ip().is_unspecified() {
        crate::remote::lan_discovery::spawn_lan_discovery_responder(local_addr.port(), shutdown_rx.clone());
    }
    crate::remote::events::spawn_activity_watcher(Arc::clone(&events), shutdown_rx.clone());

    let preview_sessions_loop = Arc::clone(&preview_sessions);
    let rate_limiter = Arc::new(IpRateLimiter::default());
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
                            let limiter_c = Arc::clone(&rate_limiter);
                            let shutdown_c = shutdown_rx.clone();
                            let feed_dir_c = mobile_feed_dir.clone();
                            tokio::spawn(async move {
                                handle_connection(stream, auth_c, events_c, previews_c, limiter_c, shutdown_c, feed_dir_c).await;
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
                    if events.connected_clients() == 0
                        && crate::remote::relay_client::active_public_relay_url().is_none()
                    {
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
                        events.publish("gateway.endpoints_changed", json!({ "candidateUrls": &current }));
                        crate::remote::client::schedule_hub_peer_checkin_refresh();
                        crate::core_daemon::broadcast_daemon_ui_event(
                            "kite:remote-endpoints-changed",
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
    rate_limiter: Arc<IpRateLimiter>,
    shutdown_rx: watch::Receiver<bool>,
    mobile_feed_dir: Option<PathBuf>,
) {
    let peer_ip = stream.peer_addr().ok().map(|a| a.ip());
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

    if is_ws_upgrade && path == "/ws/relay" {
        crate::remote::relay::handle_relay_tunnel_ws(stream, auth, rate_limiter, peer_ip, shutdown_rx).await;
    } else if let Some((relay_node_id, _)) = crate::remote::relay::parse_relay_request_path(path) {
        crate::remote::relay::handle_relay_client_connection(stream, relay_node_id, rate_limiter, peer_ip).await;
    } else if is_ws_upgrade && (path == "/ws" || path.starts_with("/ws/")) {
        handle_ws_connection(stream, auth, events, preview_sessions, rate_limiter, peer_ip, shutdown_rx, mobile_feed_dir).await;
    } else {
        handle_http_connection(stream, auth, events, preview_sessions, rate_limiter, peer_ip, mobile_feed_dir).await;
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

pub(super) fn reject_ws(status: StatusCode, message: &str) -> ErrorResponse {
    HttpResponse::builder()
        .status(status)
        .header("Content-Type", "application/json")
        .body(Some(json!({ "error": message }).to_string()))
        .unwrap_or_else(|_| HttpResponse::new(Some(message.to_string())))
}

pub(super) enum WsAuthCredential {
    Bearer(String),
    Ticket(String),
    RejectedQueryToken,
}

pub(super) fn extract_ws_credential(req: &Request) -> Option<WsAuthCredential> {
    if let Some(auth_val) = req.headers().get("authorization").and_then(|v| v.to_str().ok()) {
        let trimmed = auth_val.trim();
        if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
            let tok = trimmed[7..].trim();
            if !tok.is_empty() {
                return Some(WsAuthCredential::Bearer(tok.to_string()));
            }
        }
    }
    let query = req.uri().query()?;
    let mut query_token: Option<String> = None;
    for pair in query.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k == "ticket" {
                let decoded = percent_decode(v);
                if !decoded.trim().is_empty() {
                    return Some(WsAuthCredential::Ticket(decoded.trim().to_string()));
                }
            } else if k == "token" && !v.trim().is_empty() {
                let decoded = percent_decode(v);
                let trimmed = decoded.trim();
                if !trimmed.is_empty() {
                    query_token = Some(trimmed.to_string());
                }
            }
        }
    }
    if query_token.is_some() {
        Some(WsAuthCredential::RejectedQueryToken)
    } else {
        None
    }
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
    rate_limiter: Arc<IpRateLimiter>,
    peer_ip: Option<IpAddr>,
    shutdown_rx: watch::Receiver<bool>,
    _mobile_feed_dir: Option<PathBuf>,
) {
    let authed_slot: Arc<
        Mutex<
            Option<(
                PairedDeviceInfo,
                bool,
                Option<crate::remote::mobile_update::MobileUpdateManifest>,
                bool,
            )>,
        >,
    > = Arc::new(Mutex::new(None));
    let auth_c = Arc::clone(&auth);
    let limiter_c = Arc::clone(&rate_limiter);
    let slot_c = Arc::clone(&authed_slot);

    let ws_res = tokio_tungstenite::accept_hdr_async(stream, move |req: &Request, resp: Response| {
        if req.uri().path() != "/ws" {
            return Err(reject_ws(StatusCode::NOT_FOUND, "WebSocket path must be /ws."));
        }
        if let Some(origin_hdr) = req.headers().get("origin") {
            let origin = origin_hdr.to_str().map(str::trim).unwrap_or("");
            let pub_url = auth_c.config_snapshot().public_url;
            if !is_allowed_cors_origin(origin, pub_url.as_deref()) {
                return Err(reject_ws(StatusCode::FORBIDDEN, "Origin not allowed."));
            }
        }
        if let Some(retry_secs) = limiter_c.check(peer_ip) {
            return Err(reject_ws(
                StatusCode::TOO_MANY_REQUESTS,
                &format!("Too many failed auth attempts. Retry in {retry_secs}s."),
            ));
        }
        let Some(cred) = extract_ws_credential(req) else {
            return Err(reject_ws(StatusCode::UNAUTHORIZED, "Missing device token."));
        };
        let verified = match cred {
            WsAuthCredential::Bearer(token) => auth_c.verify_device_token_no_io(&token),
            WsAuthCredential::Ticket(ticket) => auth_c.consume_ws_ticket(&ticket),
            WsAuthCredential::RejectedQueryToken => {
                limiter_c.record_failure(peer_ip);
                return Err(reject_ws(
                    StatusCode::UNAUTHORIZED,
                    "Query parameter 'token' is not accepted; use Authorization: Bearer or ?ticket=.",
                ));
            }
        };
        let Some((device, needs_persist)) = verified else {
            limiter_c.record_failure(peer_ip);
            return Err(reject_ws(StatusCode::UNAUTHORIZED, "Invalid or revoked device token."));
        };
        limiter_c.record_success(peer_ip);
        let compress_gzip = ws_transport::query_requests_gzip(req.uri().query());
        *slot_c.lock().unwrap_or_else(|e| e.into_inner()) = Some((device, needs_persist, None, compress_gzip));
        Ok(resp)
    })
    .await;

    let Ok(ws_stream) = ws_res else { return };
    let Some((device, needs_persist, staged_manifest, compress_gzip)) =
        authed_slot.lock().unwrap_or_else(|e| e.into_inner()).take()
    else {
        return;
    };
    let update_only = staged_manifest.is_some();
    if needs_persist {
        let auth_p = Arc::clone(&auth);
        let _ = tokio::task::spawn_blocking(move || auth_p.flush_config_to_disk());
    }

    let (conn_id, kill_rx) = events.register_connection(&device.id);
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
    ws_transport::run_server_ws_loop_with_options(
        ws_stream,
        ctx,
        events,
        subscribed_threads,
        staged_manifest,
        update_only,
        kill_rx,
        shutdown_rx,
        MAX_IN_FLIGHT_RPCS,
        compress_gzip,
    )
    .await;
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairBody {
    code: String,
    secret: String,
    device_name: String,
    platform: String,
    #[serde(default)]
    scopes: Option<Vec<String>>,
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
    ws_transport::read_http_body_bounded(
        stream,
        initial_body,
        expected,
        max_bytes,
        ws_transport::HTTP_BODY_READ_TIMEOUT,
    )
    .await
    .map_err(|code| match code {
        413 => HttpBodyError::TooLarge,
        _ => HttpBodyError::Io,
    })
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
    rate_limiter: Arc<IpRateLimiter>,
    peer_ip: Option<IpAddr>,
    mobile_feed_dir: Option<PathBuf>,
) {
    let (buf, header_end, sep_len) =
        match ws_transport::read_http_head_bounded(&mut stream, ws_transport::HTTP_MAX_HEADER_BYTES).await {
            Ok(Some(res)) => res,
            Ok(None) => return,
            Err(_) => {
                let _ = write_http(&mut stream, 431, "Request Header Fields Too Large", Some(json!({ "error": "Headers too large" }))).await;
                return;
            }
        };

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
    let cors_origin = resolve_cors_origin(&raw_headers, &auth);

    if method == "GET" && path == PREVIEW_BOOTSTRAP_PATH {
        let session_tok = parse_query_str(raw_query, "session");
        let is_https = is_forwarded_https(peer_ip, &raw_headers);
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(
                &mut stream,
                &device,
                "steer",
                path,
                cors_origin.as_deref(),
            )
            .await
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
            let Ok(_upload_permit) = ws_transport::media_upload_semaphore().clone().acquire_owned().await else {
                return;
            };
            let body_res = if is_chunked {
                read_http_body(
                    &mut stream,
                    initial_body,
                    content_len,
                    true,
                    MAX_ATTACHMENT_BODY_BYTES,
                )
                .await
            } else {
                ws_transport::read_http_body_bounded(
                    &mut stream,
                    initial_body,
                    content_len.unwrap_or(0),
                    MAX_ATTACHMENT_BODY_BYTES,
                    ws_transport::HTTP_MEDIA_UPLOAD_TIMEOUT,
                )
                .await
                .map_err(|code| match code {
                    413 => HttpBodyError::TooLarge,
                    _ => HttpBodyError::Io,
                })
            };
            let body = match body_res {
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
        ("OPTIONS", p)
            if is_reserved_control_path(p)
                || p.starts_with("/api/v1/memory/")
                || p == "/mcp/memory"
                || extract_preview_cookie(&raw_headers).is_none() =>
        {
            let _ = write_http_cors(&mut stream, 204, "No Content", None, cors_origin.as_deref()).await;
        }
        ("GET", "/api/v1/health") => {
            let payload = json!({
                "ok": true,
                "protocol": "kite-remote/v1",
                "appVersion": env!("CARGO_PKG_VERSION"),
                "hostName": host_name(),
                "hostOs": std::env::consts::OS,
                "isHub": crate::remote::hub::global_hub_store().state_snapshot().is_hub,
                "pairingActive": auth.has_active_pairing(),
            });
            let _ = write_http_cors(&mut stream, 200, "OK", Some(payload), cors_origin.as_deref()).await;
        }
        ("POST", "/api/v1/ws-ticket") => {
            let Some(device) = verify_http_bearer_only(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            let (ticket, expires_at_unix_ms) = auth.issue_ws_ticket(&device.id);
            let _ = write_http_cors(
                &mut stream,
                200,
                "OK",
                Some(json!({
                    "ticket": ticket,
                    "expiresAtUnixMs": expires_at_unix_ms,
                    "ttlSecs": WS_TICKET_TTL_SECS,
                })),
                cors_origin.as_deref(),
            )
            .await;
        }
        ("GET", "/api/v1/session") => {
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            let _ = write_http_cors(
                &mut stream,
                200,
                "OK",
                Some(json!({
                    "ok": true, "deviceId": device.id, "scopes": device.scopes,
                    "hostName": host_name(), "candidateUrls": crate::remote::current_candidate_urls(),
                })),
                cors_origin.as_deref(),
            )
            .await;
        }
        ("GET", "/api/v1/hub/peers") => {
            let Some(device) = verify_http_token(&mut stream, &auth, &rate_limiter, peer_ip, auth_header.as_deref(), raw_query, cors_origin.as_deref()).await else { return };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await { return }
            let payload = crate::remote::hub::hub_peers_http_payload().await;
            let _ = write_http_cors(&mut stream, 200, "OK", Some(payload), cors_origin.as_deref()).await;
        }
        ("GET", "/api/v1/mobile/update") => {
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
                return;
            }
            let latest = tokio::task::spawn_blocking(move || match mobile_feed_dir {
                Some(dir) => crate::remote::mobile_update::read_latest_manifest_in(&dir)
                    .or_else(crate::remote::mobile_update::read_latest_manifest),
                None => crate::remote::mobile_update::read_latest_manifest(),
            })
            .await.ok().flatten();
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
                    let cors_hdrs = format_cors_headers(cors_origin.as_deref());
                    let headers = format!(
                        "HTTP/1.1 412 Precondition Failed\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Content-Length: 0\r\n\
                         {}\
                         Connection: close\r\n\r\n",
                        safe_sha256,
                        safe_sha256,
                        cors_hdrs,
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
                    let cors_hdrs = format_cors_headers(cors_origin.as_deref());
                    let headers = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\n\
                         Content-Range: bytes */{}\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         Content-Length: 0\r\n\
                         {}\
                         Connection: close\r\n\r\n",
                        total_len,
                        safe_sha256,
                        safe_sha256,
                        cors_hdrs,
                    );
                    let _ = stream.write_all(headers.as_bytes()).await;
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                    return;
                }
                Some(Ok(Some((start, end)))) => {
                    let range_len = end - start + 1;
                    let cors_hdrs = format_cors_headers(cors_origin.as_deref());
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
                         {}\
                         Connection: close\r\n\r\n",
                        range_len,
                        start,
                        end,
                        total_len,
                        safe_sha256,
                        safe_filename,
                        safe_sha256,
                        cors_hdrs,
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
                    let cors_hdrs = format_cors_headers(cors_origin.as_deref());
                    let headers = format!(
                        "HTTP/1.1 200 OK\r\n\
                         Content-Type: application/vnd.android.package-archive\r\n\
                         Content-Length: {}\r\n\
                         Accept-Ranges: bytes\r\n\
                         ETag: \"{}\"\r\n\
                         Content-Disposition: attachment; filename=\"{}\"\r\n\
                         X-Kite-Apk-Sha256: {}\r\n\
                         Cache-Control: no-store\r\n\
                         {}\
                         Connection: close\r\n\r\n",
                        total_len,
                        safe_sha256,
                        safe_filename,
                        safe_sha256,
                        cors_hdrs,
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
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
            let cors_hdrs = format_cors_headers(cors_origin.as_deref());
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 Accept-Ranges: bytes\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=30\r\n\
                 {}\
                 Connection: close\r\n\r\n",
                mime_type,
                meta.len(),
                cors_hdrs,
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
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
            let cors_hdrs = format_cors_headers(cors_origin.as_deref());
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 Accept-Ranges: bytes\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=30\r\n\
                 {}\
                 Connection: close\r\n\r\n",
                resolved.mime_type,
                meta.len(),
                cors_hdrs,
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
            let Some(device) = verify_http_token(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                raw_query,
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            if !require_http_scope(&mut stream, &device, "observe", path, cors_origin.as_deref()).await {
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
            let cors_hdrs = format_cors_headers(cors_origin.as_deref());
            let headers = format!(
                "HTTP/1.1 200 OK\r\n\
                 Content-Type: {}\r\n\
                 Content-Length: {}\r\n\
                 X-Content-Type-Options: nosniff\r\n\
                 Content-Security-Policy: default-src 'none'\r\n\
                 Cache-Control: private, max-age=86400\r\n\
                 {}\
                 Connection: close\r\n\r\n",
                mime_type,
                bytes.len(),
                cors_hdrs,
            );
            let _ = stream.write_all(headers.as_bytes()).await;
            if !is_head {
                let _ = stream.write_all(&bytes).await;
            }
            let _ = stream.flush().await;
            let _ = stream.shutdown().await;
        }
        (
            "GET",
            "/api/v1/memory/context" | "/api/v1/memory/search" | "/api/v1/memory/doctor",
        )
        | (
            "POST",
            "/api/v1/memory/save"
            | "/api/v1/memory/deltas/pull"
            | "/api/v1/memory/deltas/push"
            | "/mcp/memory",
        ) => {
            handle_http_memory_route(
                &mut stream,
                &auth,
                &events,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                cors_origin.as_deref(),
                method.as_str(),
                path,
                raw_query,
                initial_body,
                content_len,
                is_chunked,
            )
            .await;
        }
        ("POST", "/api/v1/pair") => {
            if let Some(retry_secs) = rate_limiter.check(peer_ip) {
                let _ = write_http_cors(
                    &mut stream,
                    429,
                    "Too Many Requests",
                    Some(json!({
                        "error": format!("Too many failed pairing attempts. Retry in {retry_secs}s."),
                        "retryAfterSecs": retry_secs,
                    })),
                    cors_origin.as_deref(),
                )
                .await;
                return;
            }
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
                    let _ = write_http_cors(&mut stream, 413, "Payload Too Large", Some(json!({ "error": "Body exceeds 64 KiB limit" })), cors_origin.as_deref()).await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http_cors(&mut stream, 400, "Bad Request", Some(json!({ "error": msg })), cors_origin.as_deref()).await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let Ok(req) = serde_json::from_slice::<PairBody>(&body) else {
                let _ = write_http_cors(&mut stream, 400, "Bad Request", Some(json!({ "error": "Malformed JSON payload" })), cors_origin.as_deref()).await;
                return;
            };
            let auth_c = Arc::clone(&auth);
            let pair_res = tokio::task::spawn_blocking(move || {
                auth_c.verify_and_consume_pairing_with_scopes(
                    &req.code,
                    &req.secret,
                    &req.device_name,
                    &req.platform,
                    req.scopes,
                )
            })
            .await;
            let Ok(result) = pair_res else {
                let _ = write_http_cors(&mut stream, 500, "Internal Server Error", Some(json!({ "error": "Pairing worker failed" })), cors_origin.as_deref()).await;
                return;
            };
            match result {
                Ok((device, token)) => {
                    rate_limiter.record_success(peer_ip);
                    events.publish("gateway.devices_changed", json!({ "count": auth.device_count() }));
                    let _ = write_http_cors(&mut stream, 200, "OK", Some(json!({
                        "deviceId": device.id,
                        "deviceToken": token,
                        "scopes": device.scopes,
                        "hostName": host_name(),
                        "protocol": "kite-remote/v1",
                        "wsPath": "/ws",
                    })), cors_origin.as_deref()).await;
                }
                Err(PairError::BadRequest(msg)) => { let _ = write_http_cors(&mut stream, 400, "Bad Request", Some(json!({ "error": msg })), cors_origin.as_deref()).await; }
                Err(PairError::Unauthorized(msg)) => {
                    rate_limiter.record_failure(peer_ip);
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let _ = write_http_cors(&mut stream, 401, "Unauthorized", Some(json!({ "error": msg })), cors_origin.as_deref()).await;
                }
                Err(PairError::Gone(msg)) => {
                    rate_limiter.record_failure(peer_ip);
                    tokio::time::sleep(Duration::from_millis(250)).await;
                    let _ = write_http_cors(&mut stream, 410, "Gone", Some(json!({ "error": msg })), cors_origin.as_deref()).await;
                }
            }
        }
        (m, p)
            if p.starts_with("/api/v1/push/")
                || p.starts_with("/api/v1/notify/")
                || p == "/api/v1/watch/digest"
                || (p.starts_with("/api/v1/approvals/") && p.ends_with("/decide")) =>
        {
            let Some(device) = verify_http_bearer_only(
                &mut stream,
                &auth,
                &rate_limiter,
                peer_ip,
                auth_header.as_deref(),
                cors_origin.as_deref(),
            )
            .await
            else {
                return;
            };
            let body = if m == "POST" {
                match read_http_body(&mut stream, initial_body, content_len, is_chunked, MAX_PAIR_BODY_BYTES).await {
                    Ok(b) => b,
                    Err(HttpBodyError::TooLarge) => {
                        let _ = write_http_cors(&mut stream, 413, "Payload Too Large", Some(json!({ "error": "Body exceeds 64 KiB limit" })), cors_origin.as_deref()).await;
                        return;
                    }
                    Err(HttpBodyError::Invalid(msg)) => {
                        let _ = write_http_cors(&mut stream, 400, "Bad Request", Some(json!({ "error": msg })), cors_origin.as_deref()).await;
                        return;
                    }
                    Err(HttpBodyError::Io) => return,
                }
            } else {
                Vec::new()
            };
            if let Some((status, reason, payload)) =
                crate::remote::push_quota_rpc::try_handle_push_or_approval_http(m, p, &body, &device, &events).await
            {
                let _ = write_http_cors(&mut stream, status, reason, Some(payload), cors_origin.as_deref()).await;
            } else {
                let _ = write_http_cors(&mut stream, 404, "Not Found", Some(json!({ "error": "Not found" })), cors_origin.as_deref()).await;
            }
        }
        _ => {
            if !is_reserved_control_path(path)
                && !path.starts_with("/api/v1/memory/")
                && path != "/mcp/memory"
            {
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

enum HttpAuthCredential {
    Bearer(String),
    Ticket(String),
    RejectedQueryToken,
}

fn extract_http_credential(auth_header: Option<&str>, raw_query: &str) -> Option<HttpAuthCredential> {
    if let Some(tok) = auth_header
        .and_then(|raw| {
            let trimmed = raw.trim();
            if trimmed.len() > 7 && trimmed[..7].eq_ignore_ascii_case("bearer ") {
                Some(trimmed[7..].trim())
            } else {
                None
            }
        })
        .filter(|s| !s.is_empty())
    {
        return Some(HttpAuthCredential::Bearer(tok.to_string()));
    }
    if let Some(ticket) = parse_query_str(raw_query, "ticket") {
        return Some(HttpAuthCredential::Ticket(ticket));
    }
    if parse_query_str(raw_query, "token").is_some() {
        return Some(HttpAuthCredential::RejectedQueryToken);
    }
    None
}

pub(super) fn parse_query_str(raw_query: &str, key: &str) -> Option<String> {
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

fn parse_query_usize(raw_query: &str, key: &str) -> Option<usize> {
    raw_query.split('&').find_map(|kv| {
        let (k, v) = kv.split_once('=')?;
        if k == key {
            let decoded = percent_decode(v.trim());
            decoded.trim().parse::<usize>().ok()
        } else {
            None
        }
    })
}

fn parse_query_bool(raw_query: &str, key: &str) -> Option<bool> {
    let raw = parse_query_str(raw_query, key)?;
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

fn device_has_scope(device: &PairedDeviceInfo, required: &str) -> bool {
    device
        .scopes
        .iter()
        .any(|s| s.eq_ignore_ascii_case("admin") || s.eq_ignore_ascii_case(required))
}

async fn require_http_scope(
    stream: &mut TcpStream,
    device: &PairedDeviceInfo,
    required_scope: &str,
    path: &str,
    cors_origin: Option<&str>,
) -> bool {
    if device_has_scope(device, required_scope) {
        return true;
    }
    let _ = write_http_cors(
        stream,
        403,
        "Forbidden",
        Some(json!({
            "error": format!("Device lacks required '{required_scope}' scope for '{path}'."),
            "code": "forbidden",
        })),
        cors_origin,
    )
    .await;
    false
}

#[allow(clippy::too_many_arguments)]
async fn handle_http_memory_route(
    stream: &mut TcpStream,
    auth: &Arc<AuthStore>,
    events: &Arc<RemoteEventBus>,
    rate_limiter: &Arc<IpRateLimiter>,
    peer_ip: Option<IpAddr>,
    auth_header: Option<&str>,
    cors_origin: Option<&str>,
    method: &str,
    path: &str,
    raw_query: &str,
    initial_body: Vec<u8>,
    content_len: Option<usize>,
    is_chunked: bool,
) {
    let Some(device) = verify_http_bearer_only(
        stream,
        auth,
        rate_limiter,
        peer_ip,
        auth_header,
        cors_origin,
    )
    .await
    else {
        return;
    };

    let required_scope = match (method, path) {
        ("POST", "/api/v1/memory/save" | "/api/v1/memory/deltas/push") => "steer",
        _ => "observe",
    };
    if !device_has_scope(&device, required_scope) {
        let _ = write_http_cors(
            stream,
            403,
            "Forbidden",
            Some(json!({
                "error": format!("Device lacks required '{required_scope}' scope for '{path}'."),
                "code": "forbidden",
            })),
            cors_origin,
        )
        .await;
        return;
    }

    match (method, path) {
        ("GET", "/api/v1/memory/context") => {
            let project_opt = parse_query_str(raw_query, "project")
                .or_else(|| parse_query_str(raw_query, "projectKey"));
            let cwd_opt = parse_query_str(raw_query, "cwd");
            let include_personal = parse_query_bool(raw_query, "includePersonal").unwrap_or(true);
            let max_chars = parse_query_usize(raw_query, "maxChars")
                .unwrap_or(2400)
                .clamp(1, 16_000);
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let pm = engine.project_memory();
                let mut project = project_opt.unwrap_or_default();
                if project.is_empty() {
                    if let Some(cwd) = cwd_opt {
                        if let Ok(resolved) = pm.resolve_project(Path::new(&cwd)) {
                            if let Some(p) = resolved.project {
                                project = p;
                            }
                        }
                    }
                }
                let digest = pm
                    .get_unified_context_digest(&project, include_personal, max_chars)
                    .map_err(|e| e.to_string())?;
                serde_json::to_value(digest).map_err(|e| e.to_string())
            })
            .await;
            match res {
                Ok(Ok(payload)) => {
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": msg, "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Memory context worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("GET", "/api/v1/memory/search") => {
            let filter = kite_ctx::SearchObservationsFilter {
                project_key: parse_query_str(raw_query, "project")
                    .or_else(|| parse_query_str(raw_query, "projectKey")),
                all_projects: parse_query_bool(raw_query, "allProjects").unwrap_or(false),
                query: parse_query_str(raw_query, "query")
                    .or_else(|| parse_query_str(raw_query, "q")),
                scope: parse_query_str(raw_query, "scope"),
                obs_type: parse_query_str(raw_query, "obsType")
                    .or_else(|| parse_query_str(raw_query, "type")),
                status: parse_query_str(raw_query, "status"),
                match_mode: parse_query_str(raw_query, "matchMode")
                    .unwrap_or_else(|| "all".to_string()),
                include_superseded: parse_query_bool(raw_query, "includeSuperseded")
                    .unwrap_or(false),
                limit: parse_query_usize(raw_query, "limit")
                    .unwrap_or(20)
                    .clamp(1, 50),
            };
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let items = engine
                    .project_memory()
                    .search_observations_filtered(filter)
                    .map_err(|e| e.to_string())?;
                Ok(json!({ "observations": items, "count": items.len() }))
            })
            .await;
            match res {
                Ok(Ok(payload)) => {
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": msg, "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Memory search worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("GET", "/api/v1/memory/doctor") => {
            let project_opt = parse_query_str(raw_query, "project")
                .or_else(|| parse_query_str(raw_query, "projectKey"));
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let report = engine
                    .project_memory()
                    .diagnose_memory(project_opt.as_deref())
                    .map_err(|e| e.to_string())?;
                serde_json::to_value(report).map_err(|e| e.to_string())
            })
            .await;
            match res {
                Ok(Ok(payload)) => {
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": msg, "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Memory doctor worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("POST", "/api/v1/memory/save") => {
            let body = match read_http_body(
                stream,
                initial_body,
                content_len,
                is_chunked,
                crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http_cors(
                        stream,
                        413,
                        "Payload Too Large",
                        Some(json!({ "error": "Memory payload exceeds 1 MiB limit", "code": "payload_too_large" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "invalid_params" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let Ok(val) = serde_json::from_slice::<Value>(&body) else {
                let _ = write_http_cors(
                    stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "Malformed JSON payload", "code": "invalid_params" })),
                    cors_origin,
                )
                .await;
                return;
            };
            let pick_str = |keys: &[&str]| -> Option<String> {
                for k in keys {
                    if let Some(s) = val.get(*k).and_then(Value::as_str) {
                        let t = s.trim();
                        if !t.is_empty() {
                            return Some(t.to_string());
                        }
                    }
                }
                None
            };
            let raw_title = pick_str(&["title"]).unwrap_or_default();
            let raw_content = pick_str(&["content"]).unwrap_or_default();
            if raw_title.is_empty() && raw_content.is_empty() {
                let _ = write_http_cors(
                    stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "title or content is required", "code": "invalid_params" })),
                    cors_origin,
                )
                .await;
                return;
            }
            let title = match crate::remote::memory_sync::guard_and_scrub_text(&raw_title, "title") {
                Ok(v) => v,
                Err(msg) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "security_blocked" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
            };
            let content = match crate::remote::memory_sync::guard_and_scrub_text(&raw_content, "content") {
                Ok(v) => v,
                Err(msg) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "security_blocked" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
            };
            let capture_prompt = match pick_str(&["capturePrompt", "capture_prompt"]) {
                Some(raw_p) => match crate::remote::memory_sync::guard_and_scrub_text(&raw_p, "capture_prompt") {
                    Ok(v) => Some(v),
                    Err(msg) => {
                        let _ = write_http_cors(
                            stream,
                            400,
                            "Bad Request",
                            Some(json!({ "error": msg, "code": "security_blocked" })),
                            cors_origin,
                        )
                        .await;
                        return;
                    }
                },
                None => None,
            };
            let scope = pick_str(&["scope"]).unwrap_or_else(|| "project".to_string());
            let cwd = pick_str(&["cwd", "directory"]);
            let mut project_key = pick_str(&["project", "projectKey", "project_key"]).unwrap_or_default();
            if project_key.is_empty() && cwd.is_none() && scope.eq_ignore_ascii_case("personal") {
                project_key = "personal".to_string();
            }
            let input = kite_ctx::SaveObservationExtInput {
                base: kite_ctx::SaveObservationInput {
                    project_key,
                    scope,
                    obs_type: pick_str(&["obsType", "obs_type", "type"])
                        .unwrap_or_else(|| "discovery".to_string()),
                    topic_key: pick_str(&["topicKey", "topic_key"]),
                    title,
                    content,
                    source_kind: pick_str(&["sourceKind", "source_kind"])
                        .unwrap_or_else(|| "remote_http".to_string()),
                    source_ref: pick_str(&["sourceRef", "source_ref"]).unwrap_or_default(),
                    source_agent: pick_str(&["sourceAgent", "source_agent"]),
                    session_id: pick_str(&["sessionId", "session_id"]),
                    pinned: val.get("pinned").and_then(Value::as_bool).unwrap_or(false),
                    status: pick_str(&["status"]),
                },
                cwd,
                project_choice_reason: pick_str(&["projectChoiceReason", "project_choice_reason"]),
                recovery_token: pick_str(&["recoveryToken", "recovery_token"]),
                capture_prompt,
            };
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let outcome = engine
                    .project_memory()
                    .save_observation_ext(input)
                    .map_err(|e| e.to_string())?;
                serde_json::to_value(outcome).map_err(|e| e.to_string())
            })
            .await;
            match res {
                Ok(Ok(payload)) => {
                    events.publish("memory_sync.updated", json!({ "source": "http_save" }));
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "invalid_params" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Memory save worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("POST", "/api/v1/memory/deltas/pull") => {
            let body = match read_http_body(
                stream,
                initial_body,
                content_len,
                is_chunked,
                crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http_cors(
                        stream,
                        413,
                        "Payload Too Large",
                        Some(json!({ "error": "Delta pull request exceeds 1 MiB limit", "code": "payload_too_large" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "invalid_params" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let params: crate::remote::memory_sync::MemorySyncPullParams = if body.is_empty() {
                Default::default()
            } else {
                match serde_json::from_slice(&body) {
                    Ok(p) => p,
                    Err(_) => {
                        let _ = write_http_cors(
                            stream,
                            400,
                            "Bad Request",
                            Some(json!({ "error": "Malformed JSON payload", "code": "invalid_params" })),
                            cors_origin,
                        )
                        .await;
                        return;
                    }
                }
            };
            let peer_id = params.peer_id.unwrap_or_else(|| device.id.clone());
            let since_seq = params.since_seq.max(0);
            let exclude_origin = params.exclude_origin;
            let max_bytes = params
                .max_bytes
                .unwrap_or(crate::remote::memory_sync::DEFAULT_DELTA_BATCH_BYTES)
                .min(crate::remote::memory_sync::MAX_DELTA_BATCH_BYTES);
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                let pull = crate::remote::memory_sync::handle_pull_deltas(
                    &engine,
                    &peer_id,
                    since_seq,
                    exclude_origin.as_deref(),
                    max_bytes,
                )?;
                serde_json::to_value(pull).map_err(|e| e.to_string())
            })
            .await;
            match res {
                Ok(Ok(payload)) => {
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": msg, "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Delta pull worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("POST", "/api/v1/memory/deltas/push") => {
            let body = match read_http_body(
                stream,
                initial_body,
                content_len,
                is_chunked,
                crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http_cors(
                        stream,
                        413,
                        "Payload Too Large",
                        Some(json!({ "error": "Delta push batch exceeds 1 MiB limit", "code": "payload_too_large" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({ "error": msg, "code": "invalid_params" })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let Ok(raw_val) = serde_json::from_slice::<Value>(&body) else {
                let _ = write_http_cors(
                    stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "Malformed JSON payload", "code": "invalid_params" })),
                    cors_origin,
                )
                .await;
                return;
            };
            let peer_id = raw_val
                .get("peerId")
                .or_else(|| raw_val.get("peer_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| device.id.clone());
            let batch_val = raw_val.get("batch").cloned().unwrap_or(raw_val);
            let Ok(batch) = serde_json::from_value::<kite_ctx::DeltaSyncBatch>(batch_val) else {
                let _ = write_http_cors(
                    stream,
                    400,
                    "Bad Request",
                    Some(json!({ "error": "Invalid DeltaSyncBatch payload", "code": "invalid_params" })),
                    cors_origin,
                )
                .await;
                return;
            };
            let res = tokio::task::spawn_blocking(move || -> Result<crate::remote::memory_sync::MemorySyncPushResult, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                crate::remote::memory_sync::handle_push_deltas(&engine, &peer_id, batch)
            })
            .await;
            match res {
                Ok(Ok(push_res)) => {
                    let mutated = push_res.applied_observations
                        + push_res.updated_observations
                        + push_res.applied_relations
                        + push_res.applied_sessions
                        + push_res.applied_prompts;
                    if mutated > 0 || push_res.conflict_observations > 0 {
                        events.publish(
                            "memory_sync.updated",
                            json!({
                                "source": "http_deltas_push",
                                "appliedObservations": push_res.applied_observations,
                                "updatedObservations": push_res.updated_observations,
                                "conflictObservations": push_res.conflict_observations,
                                "currentSeq": push_res.current_seq,
                                "serverNodeId": push_res.server_node_id,
                            }),
                        );
                    }
                    let payload = serde_json::to_value(push_res).unwrap_or_else(|_| json!({ "ok": true }));
                    let _ = write_http_cors(stream, 200, "OK", Some(payload), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": msg, "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({ "error": "Delta push worker failed", "code": "internal_error" })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        ("POST", "/mcp/memory") => {
            let body = match read_http_body(
                stream,
                initial_body,
                content_len,
                is_chunked,
                crate::remote::memory_sync::MAX_MEMORY_SYNC_BODY_BYTES,
            )
            .await
            {
                Ok(b) => b,
                Err(HttpBodyError::TooLarge) => {
                    let _ = write_http_cors(
                        stream,
                        413,
                        "Payload Too Large",
                        Some(json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32600, "message": "MCP request exceeds 1 MiB limit" }
                        })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Invalid(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        400,
                        "Bad Request",
                        Some(json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32700, "message": msg }
                        })),
                        cors_origin,
                    )
                    .await;
                    return;
                }
                Err(HttpBodyError::Io) => return,
            };
            let Ok(rpc_body) = serde_json::from_slice::<Value>(&body) else {
                let _ = write_http_cors(
                    stream,
                    400,
                    "Bad Request",
                    Some(json!({
                        "jsonrpc": "2.0",
                        "id": Value::Null,
                        "error": { "code": -32700, "message": "Parse error: invalid JSON" }
                    })),
                    cors_origin,
                )
                .await;
                return;
            };
            let allow_writes = device_has_scope(&device, "steer");
            let tool_name_opt = rpc_body
                .get("params")
                .and_then(|p| p.get("name"))
                .and_then(Value::as_str);
            let is_write_call = rpc_body.get("method").and_then(Value::as_str) == Some("tools/call")
                && match tool_name_opt {
                    Some(
                        "mem_save"
                        | "mem_update"
                        | "mem_judge"
                        | "mem_compare"
                        | "mem_pin"
                        | "mem_unpin"
                        | "mem_session_summary",
                    ) => true,
                    Some("mem_review") => rpc_body
                        .get("params")
                        .and_then(|p| p.get("arguments"))
                        .and_then(|a| a.get("action"))
                        .and_then(Value::as_str)
                        .is_some_and(|act| !act.trim().eq_ignore_ascii_case("list")),
                    _ => false,
                };
            let res = tokio::task::spawn_blocking(move || -> Result<Value, String> {
                let engine = crate::context_monitor::shared_context_engine()?;
                Ok(crate::remote::memory_sync::handle_remote_memory_http_mcp(
                    &engine,
                    allow_writes,
                    &rpc_body,
                ))
            })
            .await;
            match res {
                Ok(Ok(reply)) => {
                    if allow_writes
                        && is_write_call
                        && reply.get("error").is_none()
                        && reply
                            .get("result")
                            .and_then(|r| r.get("isError"))
                            .and_then(Value::as_bool)
                            != Some(true)
                    {
                        events.publish("memory_sync.updated", json!({ "source": "http_mcp" }));
                    }
                    let _ = write_http_cors(stream, 200, "OK", Some(reply), cors_origin).await;
                }
                Ok(Err(msg)) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32603, "message": msg }
                        })),
                        cors_origin,
                    )
                    .await;
                }
                Err(_) => {
                    let _ = write_http_cors(
                        stream,
                        500,
                        "Internal Server Error",
                        Some(json!({
                            "jsonrpc": "2.0",
                            "id": Value::Null,
                            "error": { "code": -32603, "message": "Remote MCP memory worker failed" }
                        })),
                        cors_origin,
                    )
                    .await;
                }
            }
        }
        _ => {
            let _ = write_http_cors(
                stream,
                404,
                "Not Found",
                Some(json!({ "error": "Not found" })),
                cors_origin,
            )
            .await;
        }
    }
}

async fn verify_http_bearer_only(
    stream: &mut TcpStream,
    auth: &Arc<AuthStore>,
    rate_limiter: &IpRateLimiter,
    peer_ip: Option<IpAddr>,
    auth_header: Option<&str>,
    cors_origin: Option<&str>,
) -> Option<PairedDeviceInfo> {
    if let Some(retry_secs) = rate_limiter.check(peer_ip) {
        let _ = write_http_cors(
            stream,
            429,
            "Too Many Requests",
            Some(json!({
                "error": format!("Too many failed auth attempts. Retry in {retry_secs}s."),
                "retryAfterSecs": retry_secs,
            })),
            cors_origin,
        )
        .await;
        return None;
    }
    let Some(HttpAuthCredential::Bearer(tok)) = extract_http_credential(auth_header, "") else {
        let _ = write_http_cors(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Authorization: Bearer <token> header is required" })),
            cors_origin,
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
        rate_limiter.record_failure(peer_ip);
        let _ = write_http_cors(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Invalid or revoked device token" })),
            cors_origin,
        )
        .await;
    } else {
        rate_limiter.record_success(peer_ip);
    }
    verified
}

async fn verify_http_token(
    stream: &mut TcpStream,
    auth: &Arc<AuthStore>,
    rate_limiter: &IpRateLimiter,
    peer_ip: Option<IpAddr>,
    auth_header: Option<&str>,
    raw_query: &str,
    cors_origin: Option<&str>,
) -> Option<PairedDeviceInfo> {
    if let Some(retry_secs) = rate_limiter.check(peer_ip) {
        let _ = write_http_cors(
            stream,
            429,
            "Too Many Requests",
            Some(json!({
                "error": format!("Too many failed auth attempts. Retry in {retry_secs}s."),
                "retryAfterSecs": retry_secs,
            })),
            cors_origin,
        )
        .await;
        return None;
    }
    let Some(cred) = extract_http_credential(auth_header, raw_query) else {
        let _ = write_http_cors(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Missing device token" })),
            cors_origin,
        )
        .await;
        return None;
    };
    let auth_c = Arc::clone(auth);
    let verified = match cred {
        HttpAuthCredential::Bearer(tok) => {
            tokio::task::spawn_blocking(move || auth_c.verify_device_token(&tok))
                .await
                .ok()
                .flatten()
        }
        HttpAuthCredential::Ticket(ticket) => tokio::task::spawn_blocking(move || {
            let (info, should_persist) = auth_c.consume_ws_ticket(&ticket)?;
            if should_persist {
                let _ = auth_c.flush_config_to_disk();
            }
            Some(info)
        })
        .await
        .ok()
        .flatten(),
        HttpAuthCredential::RejectedQueryToken => {
            rate_limiter.record_failure(peer_ip);
            let _ = write_http_cors(
                stream,
                401,
                "Unauthorized",
                Some(json!({ "error": "Query parameter 'token' is not accepted; use Authorization: Bearer or ?ticket=." })),
                cors_origin,
            )
            .await;
            return None;
        }
    };
    if verified.is_none() {
        rate_limiter.record_failure(peer_ip);
        let _ = write_http_cors(
            stream,
            401,
            "Unauthorized",
            Some(json!({ "error": "Invalid or revoked device token" })),
            cors_origin,
        )
        .await;
    } else {
        rate_limiter.record_success(peer_ip);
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

pub(super) async fn write_http(stream: &mut TcpStream, status: u16, reason: &str, json_body: Option<Value>) -> std::io::Result<()> {
    write_http_cors(stream, status, reason, json_body, None).await
}

async fn write_http_cors(
    stream: &mut TcpStream,
    status: u16,
    reason: &str,
    json_body: Option<Value>,
    allowed_origin: Option<&str>,
) -> std::io::Result<()> {
    let body_bytes = json_body.map(|v| v.to_string().into_bytes()).unwrap_or_default();
    let content_type = if body_bytes.is_empty() { "" } else { "Content-Type: application/json\r\n" };
    let cors_hdrs = format_cors_headers(allowed_origin);
    let head = format!(
        "HTTP/1.1 {status} {reason}\r\n{content_type}Content-Length: {}\r\n\
         {}\
         Access-Control-Allow-Headers: Content-Type, Authorization, Range, If-Range, If-Match\r\n\
         Access-Control-Allow-Methods: GET, HEAD, POST, OPTIONS\r\n\
         Connection: close\r\n\r\n",
        body_bytes.len(),
        cors_hdrs,
    );
    stream.write_all(head.as_bytes()).await?;
    if !body_bytes.is_empty() {
        stream.write_all(&body_bytes).await?;
    }
    stream.flush().await?;
    let _ = stream.shutdown().await;
    Ok(())
}
