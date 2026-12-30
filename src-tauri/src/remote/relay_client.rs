use crate::remote::relay::{
    bridge_tcp_to_mux_stream, is_valid_relay_node_id, validate_relay_url, MuxStreamHandle,
    RelayFrame, RelayFrameType, StreamInbound, MAX_RELAY_STREAMS, RELAY_IDLE_TIMEOUT,
    RELAY_KEEPALIVE_INTERVAL,
};
use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, watch};
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;

const TUNNEL_OUTBOUND_CHANNEL_CAP: usize = 256;
const MAX_BACKOFF_SECS: u64 = 30;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RemoteRelayStatus {
    pub state: String,
    pub hub_node_id: Option<String>,
    pub hub_node_name: Option<String>,
    pub hub_base_url: Option<String>,
    pub peer_node_id: Option<String>,
    pub public_relay_url: Option<String>,
    pub active_streams: usize,
    pub last_error: Option<String>,
}

impl Default for RemoteRelayStatus {
    fn default() -> Self {
        Self {
            state: "disabled".to_string(),
            hub_node_id: None,
            hub_node_name: None,
            hub_base_url: None,
            peer_node_id: None,
            public_relay_url: None,
            active_streams: 0,
            last_error: None,
        }
    }
}

#[derive(Clone, PartialEq, Eq)]
struct TunnelSpec {
    hub_node_id: String,
    hub_node_name: String,
    hub_base_url: String,
    device_token: String,
    relay_base_url: String,
    peer_node_id: String,
    local_port_override: Option<u16>,
}

struct RunningTunnel {
    spec: TunnelSpec,
    shutdown_tx: watch::Sender<bool>,
    active_streams: Arc<AtomicUsize>,
    status: RemoteRelayStatus,
}

#[derive(Default)]
struct RelayClientManager {
    tunnels: HashMap<String, RunningTunnel>,
    primary_hub_id: Option<String>,
}

fn manager() -> &'static Mutex<RelayClientManager> {
    static MANAGER: OnceLock<Mutex<RelayClientManager>> = OnceLock::new();
    MANAGER.get_or_init(|| Mutex::new(RelayClientManager::default()))
}

fn build_relay_ws_url(base_url: &str, peer_node_id: &str) -> Result<String, String> {
    let trimmed = base_url.trim().trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();
    let ws_base = if lower.starts_with("https://") {
        format!("wss://{}", &trimmed["https://".len()..])
    } else if lower.starts_with("http://") {
        format!("ws://{}", &trimmed["http://".len()..])
    } else if lower.starts_with("wss://") || lower.starts_with("ws://") {
        trimmed.to_string()
    } else {
        return Err(format!("Unsupported relay hub URL scheme: {trimmed}"));
    };
    Ok(format!("{ws_base}/ws/relay?nodeId={peer_node_id}"))
}

fn build_public_relay_url(relay_base_url: &str, peer_node_id: &str) -> Option<String> {
    let raw = format!(
        "{}/r/{peer_node_id}",
        relay_base_url.trim().trim_end_matches('/')
    );
    validate_relay_url(&raw).ok().flatten()
}

fn update_status(hub_node_id: &str, f: impl FnOnce(&mut RemoteRelayStatus)) -> bool {
    let mut guard = manager().lock().unwrap_or_else(|e| e.into_inner());
    let Some(entry) = guard.tunnels.get_mut(hub_node_id) else {
        return false;
    };
    let prev_state = entry.status.state.clone();
    let prev_url = entry.status.public_relay_url.clone();
    f(&mut entry.status);
    entry.status.state != prev_state || entry.status.public_relay_url != prev_url
}

fn mirrored_relay_slot() -> &'static Mutex<Option<RemoteRelayStatus>> {
    static MIRRORED: OnceLock<Mutex<Option<RemoteRelayStatus>>> = OnceLock::new();
    MIRRORED.get_or_init(|| Mutex::new(None))
}

pub fn set_mirrored_relay_status(status: RemoteRelayStatus) {
    let mut guard = mirrored_relay_slot().lock().unwrap_or_else(|e| e.into_inner());
    if status.state == "disabled" && status.public_relay_url.is_none() {
        *guard = None;
    } else {
        *guard = Some(status);
    }
}

pub fn current_relay_status() -> RemoteRelayStatus {
    let guard = manager().lock().unwrap_or_else(|e| e.into_inner());
    let chosen = guard
        .primary_hub_id
        .as_deref()
        .and_then(|id| guard.tunnels.get(id))
        .or_else(|| guard.tunnels.values().find(|t| t.status.state == "connected"))
        .or_else(|| guard.tunnels.values().next());
    if let Some(entry) = chosen {
        let mut snap = entry.status.clone();
        snap.active_streams = entry.active_streams.load(Ordering::Relaxed);
        return snap;
    }
    drop(guard);
    mirrored_relay_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
        .unwrap_or_default()
}

pub fn bootstrap_relay_info(hub_status: &Value) -> (Value, Vec<&'static str>) {
    let cfg = crate::remote::runtime().auth.config_snapshot();
    let is_hub = hub_status.get("isHub").and_then(Value::as_bool).unwrap_or(false);
    let enabled = is_hub || cfg.public_url.is_some();
    let mut caps = vec![
        "v2", "v3", "hub", "argosChief", "remoteNodes", "appearanceSync", "marketplace",
        "actionLedgerUndo", "hostProfile", "crossOsPorting", "eventReplay", "contextMirror",
        "memorySync", "wsGzip",
    ];
    if enabled {
        caps.push("relay");
    }
    let relay_val = serde_json::json!({
        "enabled": enabled,
        "baseUrl": cfg.public_url,
        "activeTunnels": crate::remote::relay::global_relay_registry().active_node_ids(),
    });
    (relay_val, caps)
}

pub fn active_public_relay_url() -> Option<String> {
    let guard = manager().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(url) = guard
        .tunnels
        .values()
        .find(|t| t.status.state == "connected" && t.status.public_relay_url.is_some())
        .and_then(|t| t.status.public_relay_url.clone())
    {
        return Some(url);
    }
    drop(guard);
    mirrored_relay_slot()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .as_ref()
        .filter(|s| s.state == "connected")
        .and_then(|s| s.public_relay_url.clone())
}

pub fn sync_hub_relay_tunnel(
    hub_node_id: String,
    hub_node_name: String,
    hub_base_url: String,
    device_token: String,
    relay_base_url: String,
) {
    sync_hub_relay_tunnel_inner(
        hub_node_id,
        hub_node_name,
        hub_base_url,
        device_token,
        relay_base_url,
        crate::remote::hub::stable_local_peer_node_id(),
        None,
    );
}

pub(crate) fn sync_hub_relay_tunnel_inner(
    hub_node_id: String,
    hub_node_name: String,
    hub_base_url: String,
    device_token: String,
    relay_base_url: String,
    peer_node_id: String,
    local_port_override: Option<u16>,
) {
    if !is_valid_relay_node_id(&peer_node_id) {
        crate::logger::log_trace(&format!(
            "relay_client: invalid local peer_node_id '{peer_node_id}', skipping tunnel"
        ));
        return;
    }
    let clean_hub_base = hub_base_url.trim().trim_end_matches('/').to_string();
    let clean_relay_base = relay_base_url.trim().trim_end_matches('/').to_string();
    if clean_hub_base.is_empty() || clean_relay_base.is_empty() || device_token.trim().is_empty() {
        return;
    }

    let spec = TunnelSpec {
        hub_node_id: hub_node_id.clone(),
        hub_node_name: hub_node_name.clone(),
        hub_base_url: clean_hub_base.clone(),
        device_token,
        relay_base_url: clean_relay_base.clone(),
        peer_node_id: peer_node_id.clone(),
        local_port_override,
    };

    let (shutdown_rx, active_streams) = {
        let mut guard = manager().lock().unwrap_or_else(|e| e.into_inner());
        if let Some(existing) = guard.tunnels.get(&hub_node_id) {
            if existing.spec == spec && !*existing.shutdown_tx.borrow() {
                guard.primary_hub_id = Some(hub_node_id);
                return;
            }
            let _ = existing.shutdown_tx.send(true);
        }
        let (shutdown_tx, shutdown_rx) = watch::channel(false);
        let active_streams = Arc::new(AtomicUsize::new(0));
        let status = RemoteRelayStatus {
            state: "connecting".to_string(),
            hub_node_id: Some(hub_node_id.clone()),
            hub_node_name: Some(hub_node_name),
            hub_base_url: Some(clean_hub_base),
            peer_node_id: Some(peer_node_id),
            public_relay_url: None,
            active_streams: 0,
            last_error: None,
        };
        guard.primary_hub_id = Some(hub_node_id.clone());
        guard.tunnels.insert(
            hub_node_id,
            RunningTunnel {
                spec: spec.clone(),
                shutdown_tx,
                active_streams: Arc::clone(&active_streams),
                status,
            },
        );
        (shutdown_rx, active_streams)
    };

    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        handle.spawn(run_tunnel_supervisor(spec, shutdown_rx, active_streams));
    } else {
        tauri::async_runtime::spawn(run_tunnel_supervisor(spec, shutdown_rx, active_streams));
    }
}

pub fn stop_hub_relay_tunnel(hub_node_id: &str) {
    let was_connected = {
        let mut guard = manager().lock().unwrap_or_else(|e| e.into_inner());
        let removed = guard.tunnels.remove(hub_node_id);
        if guard.primary_hub_id.as_deref() == Some(hub_node_id) {
            guard.primary_hub_id = guard.tunnels.keys().next().cloned();
        }
        if let Some(entry) = removed {
            let _ = entry.shutdown_tx.send(true);
            entry.status.state == "connected"
        } else {
            false
        }
    };
    if was_connected {
        crate::remote::on_relay_state_changed();
    }
}

pub fn stop_all_relay_tunnels() {
    let any_connected = {
        let mut guard = manager().lock().unwrap_or_else(|e| e.into_inner());
        let mut connected = false;
        for (_, entry) in guard.tunnels.drain() {
            if entry.status.state == "connected" {
                connected = true;
            }
            let _ = entry.shutdown_tx.send(true);
        }
        guard.primary_hub_id = None;
        connected
    };
    if any_connected {
        crate::remote::on_relay_state_changed();
    }
}

async fn request_ws_ticket(base_url: &str, token: &str) -> Result<Option<String>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|e| format!("Failed creating HTTP client for relay ticket: {e}"))?;
    let url = format!("{base_url}/api/v1/ws-ticket");
    let resp = client
        .post(&url)
        .bearer_auth(token.trim())
        .send()
        .await
        .map_err(|e| format!("Failed requesting WS ticket for relay: {e}"))?;
    let status = resp.status();
    if status == reqwest::StatusCode::NOT_FOUND
        || status == reqwest::StatusCode::METHOD_NOT_ALLOWED
    {
        return Ok(None);
    }
    let body = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading WS ticket response: {e}"))?;
    if !status.is_success() {
        return Err(format!("WS ticket request failed ({status}): {body}"));
    }
    let val: Value = serde_json::from_str(&body)
        .map_err(|e| format!("Invalid WS ticket JSON: {e}"))?;
    let ticket = val
        .get("ticket")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .ok_or_else(|| "WS ticket response missing 'ticket' field.".to_string())?;
    Ok(Some(ticket))
}

async fn connect_relay_ws(
    spec: &TunnelSpec,
) -> Result<
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
    String,
> {
    let ws_url_base = build_relay_ws_url(&spec.hub_base_url, &spec.peer_node_id)?;
    let ticket = request_ws_ticket(&spec.hub_base_url, &spec.device_token).await?;
    let request = match ticket {
        Some(t) => {
            let full_url = format!("{ws_url_base}&ticket={t}");
            full_url
                .into_client_request()
                .map_err(|e| format!("Invalid relay WS URL: {e}"))?
        }
        None => {
            let mut req = ws_url_base
                .into_client_request()
                .map_err(|e| format!("Invalid relay WS URL: {e}"))?;
            let bearer = HeaderValue::from_str(&format!("Bearer {}", spec.device_token.trim()))
                .map_err(|e| format!("Invalid Authorization header: {e}"))?;
            req.headers_mut().insert("Authorization", bearer);
            req
        }
    };
    let (ws_stream, _) = tokio::time::timeout(
        Duration::from_secs(15),
        tokio_tungstenite::connect_async(request),
    )
    .await
    .map_err(|_| "Timed out connecting relay WebSocket.".to_string())?
    .map_err(|e| format!("Relay WebSocket connection failed: {e}"))?;
    Ok(ws_stream)
}

async fn run_tunnel_supervisor(
    spec: TunnelSpec,
    mut shutdown_rx: watch::Receiver<bool>,
    active_streams: Arc<AtomicUsize>,
) {
    let mut backoff_secs = 1u64;
    let public_relay_url = build_public_relay_url(&spec.relay_base_url, &spec.peer_node_id);

    loop {
        if *shutdown_rx.borrow() {
            break;
        }
        let changed = update_status(&spec.hub_node_id, |s| {
            s.state = "connecting".to_string();
        });
        if changed {
            crate::remote::on_relay_state_changed();
        }

        let ws_res = tokio::select! {
            _ = shutdown_rx.changed() => break,
            res = connect_relay_ws(&spec) => res,
        };

        match ws_res {
            Ok(ws_stream) => {
                backoff_secs = 1;
                let changed = update_status(&spec.hub_node_id, |s| {
                    s.state = "connected".to_string();
                    s.public_relay_url = public_relay_url.clone();
                    s.last_error = None;
                });
                if changed {
                    crate::remote::on_relay_state_changed();
                }

                run_connected_tunnel_loop(
                    ws_stream,
                    spec.local_port_override,
                    Arc::clone(&active_streams),
                    &mut shutdown_rx,
                )
                .await;

                if *shutdown_rx.borrow() {
                    break;
                }
                let changed = update_status(&spec.hub_node_id, |s| {
                    s.state = "disconnected".to_string();
                    s.public_relay_url = None;
                });
                if changed {
                    crate::remote::on_relay_state_changed();
                }
            }
            Err(err) => {
                let changed = update_status(&spec.hub_node_id, |s| {
                    s.state = "error".to_string();
                    s.public_relay_url = None;
                    s.last_error = Some(err.clone());
                });
                if changed {
                    crate::remote::on_relay_state_changed();
                }
            }
        }

        tokio::select! {
            _ = shutdown_rx.changed() => break,
            _ = tokio::time::sleep(Duration::from_secs(backoff_secs)) => {}
        }
        backoff_secs = (backoff_secs * 2).min(MAX_BACKOFF_SECS);
    }
}

async fn run_connected_tunnel_loop(
    ws_stream: tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<TcpStream>>,
    local_port_override: Option<u16>,
    active_streams: Arc<AtomicUsize>,
    shutdown_rx: &mut watch::Receiver<bool>,
) {
    let (mut ws_tx, mut ws_rx) = ws_stream.split();
    let (outbound_tx, mut outbound_rx) = mpsc::channel::<RelayFrame>(TUNNEL_OUTBOUND_CHANNEL_CAP);
    let (cleanup_tx, mut cleanup_rx) = mpsc::channel::<u32>(64);

    let writer_task = tokio::spawn(async move {
        while let Some(frame) = outbound_rx.recv().await {
            if ws_tx.send(Message::Binary(frame.encode())).await.is_err() {
                break;
            }
        }
        let _ = ws_tx.close().await;
    });

    let mut streams: HashMap<u32, MuxStreamHandle> = HashMap::new();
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
            Some(closed_id) = cleanup_rx.recv() => {
                if let Some(handle) = streams.remove(&closed_id) {
                    handle.send_window.close();
                }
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
                        let Ok(frame) = RelayFrame::decode(&bytes) else {
                            continue;
                        };
                        match frame.frame_type {
                            RelayFrameType::Open => {
                                let stream_id = frame.stream_id;
                                if streams.len() >= MAX_RELAY_STREAMS {
                                    let _ = outbound_tx.try_send(RelayFrame::reset(stream_id));
                                    continue;
                                }
                                let local_port = local_port_override.unwrap_or_else(crate::remote::current_port);
                                let (handle, inbound_rx, send_window) = MuxStreamHandle::new();
                                streams.insert(stream_id, handle);
                                active_streams.fetch_add(1, Ordering::Relaxed);
                                let out_tx = outbound_tx.clone();
                                let clean_tx = cleanup_tx.clone();
                                let active_c = Arc::clone(&active_streams);
                                tokio::spawn(async move {
                                    match TcpStream::connect(("127.0.0.1", local_port)).await {
                                        Ok(local_tcp) => {
                                            bridge_tcp_to_mux_stream(
                                                local_tcp,
                                                stream_id,
                                                Vec::new(),
                                                inbound_rx,
                                                send_window,
                                                out_tx,
                                                active_c,
                                                Some(clean_tx),
                                            )
                                            .await;
                                        }
                                        Err(_) => {
                                            let _ = out_tx.send(RelayFrame::reset(stream_id)).await;
                                            active_c.fetch_sub(1, Ordering::Relaxed);
                                            let _ = clean_tx.send(stream_id).await;
                                        }
                                    }
                                });
                            }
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
                            RelayFrameType::Pong => {}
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
