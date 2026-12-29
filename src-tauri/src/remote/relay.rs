use crate::remote::auth::{percent_decode, AuthStore, PairedDeviceInfo};
use crate::remote::server::{
    extract_ws_credential, is_allowed_cors_origin, parse_query_str, reject_ws, write_http,
    IpRateLimiter, WsAuthCredential,
};
use crate::remote::ws_transport;
use futures_util::{SinkExt, StreamExt};
use serde_json::json;
use std::collections::HashMap;
use std::net::IpAddr;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, watch, Notify};
use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::Message;

pub const RELAY_HEADER_BYTES: usize = 9;
pub const RELAY_CHUNK_BYTES: usize = 64 * 1024;
pub const RELAY_INITIAL_WINDOW_BYTES: usize = 2 * 1024 * 1024;
pub const RELAY_WINDOW_UPDATE_THRESHOLD: usize = 256 * 1024;
pub const MAX_RELAY_STREAMS: usize = 32;
pub const RELAY_KEEPALIVE_INTERVAL: Duration = Duration::from_secs(20);
pub const RELAY_IDLE_TIMEOUT: Duration = Duration::from_secs(60);

/// Every Data frame consumes at least 4 KiB of flow-control credit, capping in-flight
/// frames at 2 MiB / 4 KiB = 512 (well below the 1024-slot inbound channel).
const RELAY_MIN_FRAME_CREDIT: usize = 4 * 1024;
const STREAM_INBOUND_CHANNEL_CAP: usize = 1024;
const TUNNEL_OUTBOUND_CHANNEL_CAP: usize = 256;
const MAX_WINDOW_BYTES: usize = RELAY_INITIAL_WINDOW_BYTES * 2;

#[repr(u8)]
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelayFrameType {
    Open = 1,
    Data = 2,
    Close = 3,
    Reset = 4,
    WindowUpdate = 5,
    Ping = 6,
    Pong = 7,
}

impl RelayFrameType {
    pub fn from_u8(val: u8) -> Option<Self> {
        match val {
            1 => Some(Self::Open),
            2 => Some(Self::Data),
            3 => Some(Self::Close),
            4 => Some(Self::Reset),
            5 => Some(Self::WindowUpdate),
            6 => Some(Self::Ping),
            7 => Some(Self::Pong),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayFrame {
    pub frame_type: RelayFrameType,
    pub stream_id: u32,
    pub aux: u32,
    pub payload: Vec<u8>,
}

impl RelayFrame {
    pub fn new(frame_type: RelayFrameType, stream_id: u32, aux: u32, payload: Vec<u8>) -> Self {
        Self {
            frame_type,
            stream_id,
            aux,
            payload,
        }
    }

    pub fn open(stream_id: u32) -> Self {
        Self::new(RelayFrameType::Open, stream_id, 0, Vec::new())
    }

    pub fn data(stream_id: u32, payload: Vec<u8>) -> Self {
        Self::new(RelayFrameType::Data, stream_id, 0, payload)
    }

    pub fn close(stream_id: u32) -> Self {
        Self::new(RelayFrameType::Close, stream_id, 0, Vec::new())
    }

    pub fn reset(stream_id: u32) -> Self {
        Self::new(RelayFrameType::Reset, stream_id, 0, Vec::new())
    }

    pub fn window_update(stream_id: u32, credit: u32) -> Self {
        Self::new(RelayFrameType::WindowUpdate, stream_id, credit, Vec::new())
    }

    pub fn ping(nonce: u32) -> Self {
        Self::new(RelayFrameType::Ping, 0, nonce, Vec::new())
    }

    pub fn pong(nonce: u32) -> Self {
        Self::new(RelayFrameType::Pong, 0, nonce, Vec::new())
    }

    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(RELAY_HEADER_BYTES + self.payload.len());
        out.push(self.frame_type as u8);
        out.extend_from_slice(&self.stream_id.to_be_bytes());
        out.extend_from_slice(&self.aux.to_be_bytes());
        out.extend_from_slice(&self.payload);
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < RELAY_HEADER_BYTES {
            return Err(format!(
                "Relay frame too short: {} bytes (expected >= {RELAY_HEADER_BYTES})",
                bytes.len()
            ));
        }
        let Some(frame_type) = RelayFrameType::from_u8(bytes[0]) else {
            return Err(format!("Unknown relay frame type: {}", bytes[0]));
        };
        let stream_id = u32::from_be_bytes([bytes[1], bytes[2], bytes[3], bytes[4]]);
        let aux = u32::from_be_bytes([bytes[5], bytes[6], bytes[7], bytes[8]]);
        let payload = bytes[RELAY_HEADER_BYTES..].to_vec();
        if matches!(frame_type, RelayFrameType::Data) && payload.len() > RELAY_CHUNK_BYTES {
            return Err(format!(
                "Relay Data frame payload too large: {} bytes (max {RELAY_CHUNK_BYTES})",
                payload.len()
            ));
        }
        if !matches!(frame_type, RelayFrameType::Data) && payload.len() > 1024 {
            return Err(format!(
                "Unexpected oversized payload on {:?} frame: {} bytes",
                frame_type,
                payload.len()
            ));
        }
        Ok(Self {
            frame_type,
            stream_id,
            aux,
            payload,
        })
    }
}

pub fn is_valid_relay_node_id(id: &str) -> bool {
    let len = id.len();
    if !(3..=64).contains(&len) {
        return false;
    }
    if id.eq_ignore_ascii_case("self")
        || id.eq_ignore_ascii_case("local")
        || id.eq_ignore_ascii_case("hub")
    {
        return false;
    }
    id.bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn validate_port_str(port_str: &str) -> Result<(), String> {
    let port: u16 = port_str
        .parse()
        .map_err(|_| format!("Invalid port '{port_str}' in relay URL."))?;
    if port == 0 {
        return Err("Relay URL port must be between 1 and 65535.".to_string());
    }
    Ok(())
}

pub fn validate_relay_url(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(char::is_whitespace) {
        return Err("Relay URL must not contain whitespace.".to_string());
    }
    if trimmed.contains('@') {
        return Err("Relay URL must not contain credentials or '@'.".to_string());
    }
    if trimmed.contains('?') || trimmed.contains('#') {
        return Err("Relay URL must not contain query strings or fragments.".to_string());
    }

    let lower = trimmed.to_ascii_lowercase();
    let (scheme, rest) = if lower.starts_with("https://") {
        ("https", &trimmed["https://".len()..])
    } else if lower.starts_with("http://") {
        ("http", &trimmed["http://".len()..])
    } else {
        return Err("Relay URL must start with https:// (or http://127.0.0.1 / http://localhost).".to_string());
    };

    let no_trailing = rest.trim_end_matches('/');
    let Some((authority, path_rest)) = no_trailing.split_once('/') else {
        return Err("Relay URL must include /r/<nodeId> path.".to_string());
    };
    if authority.is_empty() {
        return Err("Relay URL must include a non-empty hostname.".to_string());
    }

    let host_only = if authority.starts_with('[') {
        let Some(end_bracket) = authority.find(']') else {
            return Err("Relay URL has an unclosed IPv6 host bracket.".to_string());
        };
        let after = &authority[end_bracket + 1..];
        if !after.is_empty() {
            let Some(port_str) = after.strip_prefix(':') else {
                return Err("Relay URL has an invalid authority after host.".to_string());
            };
            validate_port_str(port_str)?;
        }
        &authority[..=end_bracket]
    } else if let Some((host, port_str)) = authority.split_once(':') {
        if port_str.contains(':') {
            return Err("IPv6 hosts in relay URL must be wrapped in brackets.".to_string());
        }
        validate_port_str(port_str)?;
        host
    } else {
        authority
    };

    if host_only.is_empty() {
        return Err("Relay URL must include a non-empty hostname.".to_string());
    }
    if scheme == "http" {
        let host_lower = host_only.to_ascii_lowercase();
        if !matches!(host_lower.as_str(), "127.0.0.1" | "localhost") {
            return Err("Cleartext http:// relay URLs are only allowed for 127.0.0.1 or localhost.".to_string());
        }
    }

    let Some(node_id) = path_rest.strip_prefix("r/") else {
        return Err("Relay URL path must be /r/<nodeId>.".to_string());
    };
    if node_id.contains('/') {
        return Err("Relay URL must not include extra path segments after /r/<nodeId>.".to_string());
    }
    if !is_valid_relay_node_id(node_id) {
        return Err(format!("Invalid relay nodeId '{node_id}'."));
    }

    Ok(Some(format!("{scheme}://{authority}/r/{node_id}")))
}

pub fn parse_relay_request_path(path: &str) -> Option<(String, String)> {
    let rest = path.strip_prefix("/r/")?;
    let (node_id, tail) = match rest.split_once('/') {
        Some((id, remaining)) => (id, format!("/{remaining}")),
        None => (rest, "/".to_string()),
    };
    if !is_valid_relay_node_id(node_id) {
        return None;
    }
    Some((node_id.to_string(), tail))
}

fn find_header_end(buf: &[u8]) -> Option<(usize, usize)> {
    if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
        return Some((pos, 4));
    }
    if let Some(pos) = buf.windows(2).position(|w| w == b"\n\n") {
        return Some((pos, 2));
    }
    None
}

pub fn rewrite_relay_http_head(
    raw_head: &[u8],
    node_id: &str,
    peer_ip: Option<IpAddr>,
) -> Option<Vec<u8>> {
    let (head_end, sep_len) = find_header_end(raw_head)?;
    let head_str = std::str::from_utf8(&raw_head[..head_end]).ok()?;
    let trailing = &raw_head[head_end + sep_len..];

    let mut lines = head_str.split('\n').map(|l| l.trim_end_matches('\r'));
    let req_line = lines.next()?;
    let mut parts = req_line.split_whitespace();
    let method = parts.next()?;
    let target = parts.next()?;
    let version = parts.next()?;

    let (path, query) = match target.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (target, None),
    };
    let (matched_node, rewritten_path) = parse_relay_request_path(path)?;
    if matched_node != node_id {
        return None;
    }
    let new_target = match query {
        Some(q) => format!("{rewritten_path}?{q}"),
        None => rewritten_path,
    };

    let raw_headers: Vec<&str> = lines.collect();
    let is_ws_upgrade = raw_headers.iter().any(|line| {
        line.split_once(':').is_some_and(|(k, v)| {
            k.trim().eq_ignore_ascii_case("upgrade")
                && v.to_ascii_lowercase().contains("websocket")
        })
    });
    let allow_forwarded_proto = peer_ip.is_some_and(|ip| ip.is_loopback());

    let mut out = String::with_capacity(raw_head.len() + 32);
    out.push_str(method);
    out.push(' ');
    out.push_str(&new_target);
    out.push(' ');
    out.push_str(version);
    out.push_str("\r\n");

    for line in raw_headers {
        if line.is_empty() {
            continue;
        }
        if let Some((key, _val)) = line.split_once(':') {
            let key_trim = key.trim();
            if key_trim.eq_ignore_ascii_case("x-forwarded-proto") && !allow_forwarded_proto {
                continue;
            }
            if !is_ws_upgrade && key_trim.eq_ignore_ascii_case("connection") {
                continue;
            }
        }
        out.push_str(line);
        out.push_str("\r\n");
    }

    if !is_ws_upgrade {
        out.push_str("Connection: close\r\n");
    }
    out.push_str("\r\n");

    let mut bytes = out.into_bytes();
    if !trailing.is_empty() {
        bytes.extend_from_slice(trailing);
    }
    Some(bytes)
}

#[derive(Debug)]
pub(crate) enum StreamInbound {
    Data(Vec<u8>),
    Close,
    Reset,
}

#[derive(Debug)]
pub(crate) struct SendWindow {
    available: Mutex<usize>,
    closed: Mutex<bool>,
    notify: Notify,
}

impl SendWindow {
    pub(crate) fn new(initial: usize) -> Self {
        Self {
            available: Mutex::new(initial),
            closed: Mutex::new(false),
            notify: Notify::new(),
        }
    }

    pub(crate) async fn acquire(&self, max_bytes: usize) -> Option<usize> {
        loop {
            let notified = self.notify.notified();
            {
                if *self.closed.lock().unwrap_or_else(|e| e.into_inner()) {
                    return None;
                }
                let mut avail = self.available.lock().unwrap_or_else(|e| e.into_inner());
                if *avail > 0 {
                    let take = (*avail).min(max_bytes).min(RELAY_CHUNK_BYTES);
                    *avail -= take;
                    return Some(take);
                }
            }
            notified.await;
        }
    }

    pub(crate) fn add_credit(&self, delta: usize) {
        let mut avail = self.available.lock().unwrap_or_else(|e| e.into_inner());
        *avail = avail.saturating_add(delta).min(MAX_WINDOW_BYTES);
        drop(avail);
        self.notify.notify_waiters();
    }

    pub(crate) fn close(&self) {
        *self.closed.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.notify.notify_waiters();
    }
}

pub(crate) struct MuxStreamHandle {
    pub(crate) inbound_tx: mpsc::Sender<StreamInbound>,
    pub(crate) send_window: Arc<SendWindow>,
}

pub(crate) struct OpenedStream {
    pub(crate) stream_id: u32,
    pub(crate) inbound_rx: mpsc::Receiver<StreamInbound>,
    pub(crate) send_window: Arc<SendWindow>,
    pub(crate) outbound_tx: mpsc::Sender<RelayFrame>,
    pub(crate) cleanup_tx: mpsc::Sender<u32>,
    pub(crate) active_streams: Arc<AtomicUsize>,
}

impl MuxStreamHandle {
    pub(crate) fn new() -> (Self, mpsc::Receiver<StreamInbound>, Arc<SendWindow>) {
        let (tx, rx) = mpsc::channel(STREAM_INBOUND_CHANNEL_CAP);
        let win = Arc::new(SendWindow::new(RELAY_INITIAL_WINDOW_BYTES));
        (
            Self {
                inbound_tx: tx,
                send_window: Arc::clone(&win),
            },
            rx,
            win,
        )
    }
}

/// Bridges a local `TcpStream` with a multiplexed relay stream using per-stream credit-based
/// flow control (`2 MiB` initial window, `WindowUpdate` every `>= 256 KiB` consumed).
pub(crate) async fn bridge_tcp_to_mux_stream(
    tcp: TcpStream,
    stream_id: u32,
    initial_outbound: Vec<u8>,
    mut inbound_rx: mpsc::Receiver<StreamInbound>,
    send_window: Arc<SendWindow>,
    outbound_tx: mpsc::Sender<RelayFrame>,
    active_streams: Arc<AtomicUsize>,
    cleanup_tx: Option<mpsc::Sender<u32>>,
) {
    let _ = tcp.set_nodelay(true);
    let (mut tcp_read, mut tcp_write) = tcp.into_split();
    let (cancel_tx, mut cancel_rx) = watch::channel(false);

    let send_window_w = Arc::clone(&send_window);
    let outbound_w = outbound_tx.clone();
    let writer_task = tokio::spawn(async move {
        let mut unacked: usize = 0;
        while let Some(item) = inbound_rx.recv().await {
            match item {
                StreamInbound::Data(chunk) => {
                    if chunk.is_empty() {
                        continue;
                    }
                    if tcp_write.write_all(&chunk).await.is_err() {
                        let _ = outbound_w.send(RelayFrame::reset(stream_id)).await;
                        send_window_w.close();
                        let _ = cancel_tx.send(true);
                        return;
                    }
                    unacked = unacked.saturating_add(chunk.len().max(RELAY_MIN_FRAME_CREDIT));
                    if unacked >= RELAY_WINDOW_UPDATE_THRESHOLD {
                        let credit = unacked.min(u32::MAX as usize) as u32;
                        unacked = 0;
                        let _ = outbound_w.send(RelayFrame::window_update(stream_id, credit)).await;
                    }
                }
                StreamInbound::Close => {
                    let _ = tcp_write.flush().await;
                    let _ = tcp_write.shutdown().await;
                    return;
                }
                StreamInbound::Reset => {
                    send_window_w.close();
                    let _ = cancel_tx.send(true);
                    return;
                }
            }
        }
        send_window_w.close();
    });

    let outbound_r = outbound_tx.clone();
    let reader_task = tokio::spawn(async move {
        let mut offset = 0usize;
        while offset < initial_outbound.len() {
            let remaining = initial_outbound.len() - offset;
            let Some(grant) = send_window.acquire(remaining.max(RELAY_MIN_FRAME_CREDIT)).await else {
                return;
            };
            let take = grant.min(remaining);
            let credit_used = take.max(RELAY_MIN_FRAME_CREDIT).min(grant);
            if credit_used < grant {
                send_window.add_credit(grant - credit_used);
            }
            let frame = RelayFrame::data(stream_id, initial_outbound[offset..offset + take].to_vec());
            if outbound_r.send(frame).await.is_err() {
                return;
            }
            offset += take;
        }

        let mut buf = vec![0u8; RELAY_CHUNK_BYTES];
        loop {
            let grant = tokio::select! {
                _ = cancel_rx.changed() => return,
                g = send_window.acquire(buf.len()) => match g {
                    Some(n) => n,
                    None => return,
                }
            };
            let read_res = tokio::select! {
                _ = cancel_rx.changed() => return,
                r = tcp_read.read(&mut buf[..grant]) => r,
            };
            match read_res {
                Ok(0) => {
                    let _ = outbound_r.send(RelayFrame::close(stream_id)).await;
                    return;
                }
                Ok(n) => {
                    let credit_used = n.max(RELAY_MIN_FRAME_CREDIT).min(grant);
                    if credit_used < grant {
                        send_window.add_credit(grant - credit_used);
                    }
                    if outbound_r.send(RelayFrame::data(stream_id, buf[..n].to_vec())).await.is_err() {
                        return;
                    }
                }
                Err(_) => {
                    let _ = outbound_r.send(RelayFrame::reset(stream_id)).await;
                    return;
                }
            }
        }
    });

    let _ = tokio::join!(writer_task, reader_task);
    active_streams.fetch_sub(1, Ordering::Relaxed);
    if let Some(tx) = cleanup_tx {
        let _ = tx.send(stream_id).await;
    }
}

pub(crate) struct RelayOpenRequest {
    pub(crate) reply: oneshot::Sender<Result<OpenedStream, &'static str>>,
}

struct RelayTunnelEntry {
    owner_device_id: String,
    conn_id: u64,
    open_tx: mpsc::Sender<RelayOpenRequest>,
    active_streams: Arc<AtomicUsize>,
    replaced_tx: watch::Sender<bool>,
}

#[derive(Default)]
pub struct RelayRegistry {
    tunnels: Mutex<HashMap<String, RelayTunnelEntry>>,
    next_conn_id: AtomicU64,
}

impl RelayRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    pub(crate) fn register(
        &self,
        node_id: &str,
        owner_device_id: &str,
        open_tx: mpsc::Sender<RelayOpenRequest>,
        active_streams: Arc<AtomicUsize>,
    ) -> Result<(u64, watch::Receiver<bool>), String> {
        let mut guard = self.tunnels.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(node_id) {
            if existing.owner_device_id != owner_device_id {
                return Err(format!(
                    "Relay node '{node_id}' is already claimed by another device."
                ));
            }
            let _ = existing.replaced_tx.send(true);
        }
        let conn_id = self.next_conn_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (replaced_tx, replaced_rx) = watch::channel(false);
        guard.insert(
            node_id.to_string(),
            RelayTunnelEntry {
                owner_device_id: owner_device_id.to_string(),
                conn_id,
                open_tx,
                active_streams,
                replaced_tx,
            },
        );
        Ok((conn_id, replaced_rx))
    }

    pub fn unregister(&self, node_id: &str, conn_id: u64) {
        let mut guard = self.tunnels.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.get(node_id) {
            if existing.conn_id == conn_id {
                guard.remove(node_id);
            }
        }
    }

    pub fn has_active_tunnel(&self, node_id: &str) -> bool {
        self.tunnels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .contains_key(node_id)
    }

    pub fn active_node_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .tunnels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .keys()
            .cloned()
            .collect();
        ids.sort();
        ids
    }

    pub fn active_stream_count(&self, node_id: &str) -> usize {
        self.tunnels
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(node_id)
            .map(|e| e.active_streams.load(Ordering::Relaxed))
            .unwrap_or(0)
    }

    pub(crate) async fn open_stream(&self, node_id: &str) -> Result<OpenedStream, &'static str> {
        let open_tx = {
            let guard = self.tunnels.lock().unwrap_or_else(|e| e.into_inner());
            guard
                .get(node_id)
                .map(|e| e.open_tx.clone())
                .ok_or("offline")?
        };
        let (reply_tx, reply_rx) = oneshot::channel();
        open_tx
            .send(RelayOpenRequest { reply: reply_tx })
            .await
            .map_err(|_| "offline")?;
        tokio::time::timeout(Duration::from_secs(5), reply_rx)
            .await
            .map_err(|_| "timeout")?
            .map_err(|_| "offline")?
    }
}

pub fn global_relay_registry() -> &'static RelayRegistry {
    static REGISTRY: OnceLock<RelayRegistry> = OnceLock::new();
    REGISTRY.get_or_init(RelayRegistry::new)
}

fn device_can_register_relay(device: &PairedDeviceInfo) -> bool {
    device.scopes.is_empty()
        || device
            .scopes
            .iter()
            .any(|s| s == "steer" || s == "admin")
}

struct RegisteredTunnelGuard {
    node_id: String,
    conn_id: u64,
}

impl Drop for RegisteredTunnelGuard {
    fn drop(&mut self) {
        global_relay_registry().unregister(&self.node_id, self.conn_id);
    }
}

pub(super) async fn handle_relay_tunnel_ws(
    stream: TcpStream,
    auth: Arc<AuthStore>,
    rate_limiter: Arc<IpRateLimiter>,
    peer_ip: Option<IpAddr>,
    mut shutdown_rx: watch::Receiver<bool>,
) {
    let authed_slot: Arc<Mutex<Option<(String, u64, watch::Receiver<bool>, mpsc::Receiver<RelayOpenRequest>, Arc<AtomicUsize>, bool)>>> =
        Arc::new(Mutex::new(None));
    let auth_c = Arc::clone(&auth);
    let limiter_c = Arc::clone(&rate_limiter);
    let slot_c = Arc::clone(&authed_slot);

    let ws_res = tokio_tungstenite::accept_hdr_async(stream, move |req: &Request, resp: Response| {
        if req.uri().path() != "/ws/relay" {
            return Err(reject_ws(
                StatusCode::NOT_FOUND,
                "Relay WebSocket path must be /ws/relay.",
            ));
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
        let raw_node_id = req
            .uri()
            .query()
            .and_then(|q| parse_query_str(q, "nodeId"))
            .map(|v| percent_decode(&v));
        let Some(node_id) = raw_node_id.filter(|id| is_valid_relay_node_id(id)) else {
            return Err(reject_ws(
                StatusCode::BAD_REQUEST,
                "Valid query parameter 'nodeId' is required.",
            ));
        };
        let Some(cred) = extract_ws_credential(req) else {
            return Err(reject_ws(
                StatusCode::UNAUTHORIZED,
                "Missing device token.",
            ));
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
            return Err(reject_ws(
                StatusCode::UNAUTHORIZED,
                "Invalid or revoked device token.",
            ));
        };
        if !device_can_register_relay(&device) {
            return Err(reject_ws(
                StatusCode::FORBIDDEN,
                "Relay registration requires 'steer' or 'admin' scope.",
            ));
        }
        limiter_c.record_success(peer_ip);

        let (open_tx, open_rx) = mpsc::channel(MAX_RELAY_STREAMS);
        let active_streams = Arc::new(AtomicUsize::new(0));
        let (conn_id, replaced_rx) = match global_relay_registry().register(
            &node_id,
            &device.id,
            open_tx,
            Arc::clone(&active_streams),
        ) {
            Ok(pair) => pair,
            Err(msg) => {
                return Err(reject_ws(StatusCode::FORBIDDEN, &msg));
            }
        };
        *slot_c.lock().unwrap_or_else(|e| e.into_inner()) = Some((
            node_id,
            conn_id,
            replaced_rx,
            open_rx,
            active_streams,
            needs_persist,
        ));
        Ok(resp)
    })
    .await;

    let Ok(ws_stream) = ws_res else { return };
    let Some((node_id, conn_id, mut replaced_rx, mut open_rx, active_streams, needs_persist)) =
        authed_slot.lock().unwrap_or_else(|e| e.into_inner()).take()
    else {
        return;
    };
    let _reg_guard = RegisteredTunnelGuard {
        node_id: node_id.clone(),
        conn_id,
    };

    if needs_persist {
        let auth_p = Arc::clone(&auth);
        let _ = tokio::task::spawn_blocking(move || auth_p.flush_config_to_disk());
    }

    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (outbound_tx, mut outbound_rx) = mpsc::channel::<RelayFrame>(TUNNEL_OUTBOUND_CHANNEL_CAP);
    let (cleanup_tx, mut cleanup_rx) = mpsc::channel::<u32>(MAX_RELAY_STREAMS * 2);

    let writer_task = tokio::spawn(async move {
        while let Some(frame) = outbound_rx.recv().await {
            if ws_tx.send(Message::Binary(frame.encode())).await.is_err() {
                break;
            }
        }
        let _ = ws_tx.close().await;
    });

    let mut streams: HashMap<u32, MuxStreamHandle> = HashMap::new();
    let mut next_stream_id: u32 = 1;
    let mut ping_nonce: u32 = 1;
    let mut keepalive = tokio::time::interval(RELAY_KEEPALIVE_INTERVAL);
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    keepalive.tick().await;
    let mut last_activity = tokio::time::Instant::now();

    loop {
        tokio::select! {
            changed = shutdown_rx.changed() => {
                if changed.is_err() || *shutdown_rx.borrow() {
                    break;
                }
            }
            changed = replaced_rx.changed() => {
                if changed.is_err() || *replaced_rx.borrow() {
                    break;
                }
            }
            Some(closed_id) = cleanup_rx.recv() => {
                if let Some(handle) = streams.remove(&closed_id) {
                    handle.send_window.close();
                }
            }
            Some(open_req) = open_rx.recv() => {
                if streams.len() >= MAX_RELAY_STREAMS {
                    let _ = open_req.reply.send(Err("stream_limit"));
                    continue;
                }
                let stream_id = next_stream_id;
                next_stream_id = next_stream_id.wrapping_add(1).max(1);
                let (handle, inbound_rx, send_window) = MuxStreamHandle::new();
                streams.insert(stream_id, handle);
                active_streams.fetch_add(1, Ordering::Relaxed);
                if outbound_tx.send(RelayFrame::open(stream_id)).await.is_err() {
                    streams.remove(&stream_id);
                    active_streams.fetch_sub(1, Ordering::Relaxed);
                    let _ = open_req.reply.send(Err("offline"));
                    break;
                }
                let _ = open_req.reply.send(Ok(OpenedStream {
                    stream_id,
                    inbound_rx,
                    send_window,
                    outbound_tx: outbound_tx.clone(),
                    cleanup_tx: cleanup_tx.clone(),
                    active_streams: Arc::clone(&active_streams),
                }));
            }
            _ = keepalive.tick() => {
                if last_activity.elapsed() >= RELAY_IDLE_TIMEOUT {
                    break;
                }
                let nonce = ping_nonce;
                ping_nonce = ping_nonce.wrapping_add(1);
                if outbound_tx.send(RelayFrame::ping(nonce)).await.is_err() {
                    break;
                }
            }
            msg = ws_rx.next() => {
                match msg {
                    Some(Ok(Message::Binary(bytes))) => {
                        last_activity = tokio::time::Instant::now();
                        let Ok(frame) = RelayFrame::decode(&bytes) else { continue; };
                        match frame.frame_type {
                            RelayFrameType::Data => {
                                let overflow = streams.get(&frame.stream_id).is_some_and(|h| {
                                    matches!(
                                        h.inbound_tx.try_send(StreamInbound::Data(frame.payload)),
                                        Err(mpsc::error::TrySendError::Full(_))
                                    )
                                });
                                if overflow {
                                    if let Some(h) = streams.remove(&frame.stream_id) {
                                        h.send_window.close();
                                    }
                                    let _ = outbound_tx.try_send(RelayFrame::reset(frame.stream_id));
                                }
                            }
                            RelayFrameType::Close => {
                                // Keep stream in map until local half completes so WindowUpdate credits still flow.
                                if let Some(handle) = streams.get(&frame.stream_id) {
                                    let _ = handle.inbound_tx.try_send(StreamInbound::Close);
                                }
                            }
                            RelayFrameType::Reset => {
                                if let Some(handle) = streams.remove(&frame.stream_id) {
                                    handle.send_window.close();
                                    let _ = handle.inbound_tx.try_send(StreamInbound::Reset);
                                }
                            }
                            RelayFrameType::WindowUpdate => {
                                if let Some(handle) = streams.get(&frame.stream_id) {
                                    handle.send_window.add_credit(frame.aux as usize);
                                }
                            }
                            RelayFrameType::Ping => {
                                let _ = outbound_tx.send(RelayFrame::pong(frame.aux)).await;
                            }
                            RelayFrameType::Pong | RelayFrameType::Open => {}
                        }
                    }
                    Some(Ok(Message::Ping(_))) | Some(Ok(Message::Pong(_))) => {
                        last_activity = tokio::time::Instant::now();
                    }
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(_)) => {}
                }
            }
        }
    }

    for (_, handle) in streams.drain() {
        handle.send_window.close();
        let _ = handle.inbound_tx.try_send(StreamInbound::Reset);
    }
    drop(cleanup_tx);
    drop(outbound_tx);
    let _ = writer_task.await;
}

pub(super) async fn handle_relay_client_connection(
    mut stream: TcpStream,
    node_id: String,
    rate_limiter: Arc<IpRateLimiter>,
    peer_ip: Option<IpAddr>,
) {
    if let Some(retry_secs) = rate_limiter.check(peer_ip) {
        let _ = write_http(
            &mut stream,
            429,
            "Too Many Requests",
            Some(json!({ "error": format!("Too many requests. Retry in {retry_secs}s."), "code": "rate_limited" })),
        ).await;
        return;
    }

    let (buf, header_end, sep_len) =
        match ws_transport::read_http_head_bounded(&mut stream, ws_transport::HTTP_MAX_HEADER_BYTES).await {
            Ok(Some(res)) => res,
            Ok(None) => return,
            Err(_) => {
                let _ = write_http(&mut stream, 431, "Request Header Fields Too Large", Some(json!({ "error": "Headers too large" }))).await;
                return;
            }
        };

    let Some(rewritten_head) = rewrite_relay_http_head(&buf[..header_end + sep_len], &node_id, peer_ip) else {
        let _ = write_http(&mut stream, 400, "Bad Request", Some(json!({ "error": "Invalid relay request path", "code": "invalid_relay_path" }))).await;
        return;
    };

    let mut initial_payload = rewritten_head;
    if header_end + sep_len < buf.len() {
        initial_payload.extend_from_slice(&buf[header_end + sep_len..]);
    }

    let opened = match global_relay_registry().open_stream(&node_id).await {
        Ok(s) => s,
        Err("stream_limit") => {
            let _ = write_http(&mut stream, 503, "Service Unavailable", Some(json!({ "error": "Relay tunnel stream limit reached", "code": "relay_stream_limit" }))).await;
            return;
        }
        Err(_) => {
            let _ = write_http(&mut stream, 503, "Service Unavailable", Some(json!({ "error": "Desktop node is offline", "code": "relay_peer_offline" }))).await;
            return;
        }
    };

    bridge_tcp_to_mux_stream(
        stream,
        opened.stream_id,
        initial_payload,
        opened.inbound_rx,
        opened.send_window,
        opened.outbound_tx,
        opened.active_streams,
        Some(opened.cleanup_tx),
    )
    .await;
}
