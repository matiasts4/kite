use super::*;
use crate::remote::auth::AuthStore;
use crate::remote::events::RemoteEventBus;
use std::sync::atomic::{AtomicUsize, Ordering};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::{Response as HttpResponse, StatusCode as WsStatus};

struct TempDirGuard(PathBuf);
impl TempDirGuard {
    fn new() -> Self {
        let dir =
            std::env::temp_dir().join(format!("kite-remote-client-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }
    fn nodes_path(&self) -> PathBuf {
        self.0.join("remote-nodes.json")
    }
    fn gateway_path(&self) -> PathBuf {
        self.0.join("remote-gateway.json")
    }
}
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct MockServerState {
    live_runs: AtomicUsize,
    pending_approvals: AtomicUsize,
    active_ws_clients: AtomicUsize,
    total_ws_connections: AtomicUsize,
    stored_snapshot: Mutex<Option<Value>>,
    session_hit: Option<Arc<tokio::sync::Semaphore>>,
    session_release: Option<Arc<tokio::sync::Semaphore>>,
    rpc_hit: Option<Arc<tokio::sync::Semaphore>>,
    hold_thread_list: std::sync::atomic::AtomicBool,
    force_close_ws: tokio::sync::Notify,
    recorded_rpcs: Mutex<Vec<(String, Value)>>,
    advertise_context_mirror: std::sync::atomic::AtomicBool,
    mock_changes_files: Mutex<Vec<Value>>,
    mock_fetch_ahead: AtomicUsize,
    mock_fetch_behind: AtomicUsize,
    mock_fetch_dirty: std::sync::atomic::AtomicBool,
    mock_proposals: Mutex<Vec<Value>>,
    mirror_push_count: AtomicUsize,
    mirror_drain_count: AtomicUsize,
    mirror_push_notify: tokio::sync::Notify,
}

impl Default for MockServerState {
    fn default() -> Self {
        Self {
            live_runs: AtomicUsize::new(1),
            pending_approvals: AtomicUsize::new(1),
            active_ws_clients: AtomicUsize::new(0),
            total_ws_connections: AtomicUsize::new(0),
            stored_snapshot: Mutex::new(None),
            session_hit: None,
            session_release: None,
            rpc_hit: None,
            hold_thread_list: std::sync::atomic::AtomicBool::new(false),
            force_close_ws: tokio::sync::Notify::new(),
            recorded_rpcs: Mutex::new(Vec::new()),
            advertise_context_mirror: std::sync::atomic::AtomicBool::new(false),
            mock_changes_files: Mutex::new(Vec::new()),
            mock_fetch_ahead: AtomicUsize::new(0),
            mock_fetch_behind: AtomicUsize::new(0),
            mock_fetch_dirty: std::sync::atomic::AtomicBool::new(false),
            mock_proposals: Mutex::new(Vec::new()),
            mirror_push_count: AtomicUsize::new(0),
            mirror_drain_count: AtomicUsize::new(0),
            mirror_push_notify: tokio::sync::Notify::new(),
        }
    }
}

struct WsClientCountGuard(Arc<MockServerState>);
impl Drop for WsClientCountGuard {
    fn drop(&mut self) {
        self.0.active_ws_clients.fetch_sub(1, Ordering::SeqCst);
    }
}

#[test]
fn normalize_node_base_url_valid_and_invalid_cases() {
    assert_eq!(
        normalize_node_base_url("http://127.0.0.1:17420/").unwrap(),
        "http://127.0.0.1:17420"
    );
    assert_eq!(
        normalize_node_base_url("https://node.tailnet.ts.net/").unwrap(),
        "https://node.tailnet.ts.net"
    );
    assert_eq!(
        normalize_node_base_url("wss://node.tailnet.ts.net///").unwrap(),
        "https://node.tailnet.ts.net"
    );
    assert_eq!(
        normalize_node_base_url("WS://192.168.1.50:17420/").unwrap(),
        "http://192.168.1.50:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://[::1]:17420/").unwrap(),
        "http://[::1]:17420"
    );

    assert!(normalize_node_base_url("").is_err());
    assert!(normalize_node_base_url("   ").is_err());
    assert!(normalize_node_base_url("file:///etc/passwd").is_err());
    assert!(normalize_node_base_url("ftp://example.com").is_err());
    assert!(normalize_node_base_url("http://").is_err());
    assert!(normalize_node_base_url("http://user:pass@127.0.0.1:17420").is_err());
    assert!(normalize_node_base_url("http://bad host:17420").is_err());
    assert!(normalize_node_base_url("http://127.0.0.1:0").is_err());
    assert!(normalize_node_base_url("http://127.0.0.1:17420/api/v1").is_err());
    assert!(normalize_node_base_url("http://127.0.0.1:17420?foo=bar").is_err());
}

#[test]
fn normalize_node_base_url_rejects_public_cleartext_but_allows_private_tailscale_and_https() {
    assert!(normalize_node_base_url("http://vps.example.com:17420").is_err());
    assert!(normalize_node_base_url("ws://vps.example.com:17420").is_err());
    assert!(normalize_node_base_url("http://8.8.8.8:17420").is_err());

    assert_eq!(
        normalize_node_base_url("https://vps.example.com").unwrap(),
        "https://vps.example.com"
    );
    assert_eq!(
        normalize_node_base_url("http://100.64.0.12:17420").unwrap(),
        "http://100.64.0.12:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://127.0.0.1:17420").unwrap(),
        "http://127.0.0.1:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://localhost:17420").unwrap(),
        "http://localhost:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://[::1]:17420").unwrap(),
        "http://[::1]:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://192.168.1.42:17420").unwrap(),
        "http://192.168.1.42:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://10.0.0.5:17420").unwrap(),
        "http://10.0.0.5:17420"
    );
    assert_eq!(
        normalize_node_base_url("http://172.16.0.10:17420").unwrap(),
        "http://172.16.0.10:17420"
    );
}

#[test]
fn parse_pairing_uri_with_lan_and_tailscale_https_candidates() {
    let uri = "kite-remote://pair?v=1&host=192.168.1.42&port=17420&hosts=192.168.1.42,https%3A%2F%2Fvps-box.tailnet.ts.net,100.88.12.5&code=482910&secret=0123456789abcdef0123456789abcdef&name=VPS%20Node";
    let parsed = parse_pairing_uri(uri).expect("parse pairing uri");
    assert_eq!(parsed.base_url, "https://vps-box.tailnet.ts.net");
    assert_eq!(
        parsed.candidate_urls,
        vec![
            "http://192.168.1.42:17420".to_string(),
            "https://vps-box.tailnet.ts.net".to_string(),
            "http://100.88.12.5:17420".to_string(),
        ]
    );
    assert_eq!(parsed.code, "482910");
    assert_eq!(parsed.secret, "0123456789abcdef0123456789abcdef");
    assert_eq!(parsed.name.as_deref(), Some("VPS Node"));

    let lan_only = "kite-remote://pair?v=1&host=192.168.1.42&port=17420&hosts=192.168.1.42&code=111222&secret=abcdef0123456789abcdef0123456789";
    let parsed_lan = parse_pairing_uri(lan_only).expect("parse lan pairing uri");
    assert_eq!(parsed_lan.base_url, "http://192.168.1.42:17420");
}

#[test]
fn remote_node_info_redacts_device_token() {
    let secret_token = "super-secret-device-token-9f8e7d6c5b4a";
    let rec = RemoteNodeRecord {
        id: "node-1".to_string(),
        name: "Test Node".to_string(),
        base_url: "https://node.example.ts.net".to_string(),
        device_id: Some("dev-1".to_string()),
        device_token: secret_token.to_string(),
        host_name: Some("REMOTE-BOX".to_string()),
        protocol: Some("kite-remote/v1".to_string()),
        app_version: Some("0.1.123".to_string()),
        last_connected_at_unix_ms: Some(1_700_000_000_000),
        last_error: None,
        auto_connect: true,
        last_synced_at_unix_ms: Some(1_700_000_000_500),
        estop_pending: false,
        estop_pending_reason: None,
        estop_pending_by: None,
        host_profile: None,
        allow_automations: false,
    };
    let info = to_node_info(&rec, None);
    assert!(info.has_token);
    assert!(info.auto_connect);
    assert_eq!(info.last_synced_at_unix_ms, Some(1_700_000_000_500));
    let serialized = serde_json::to_string(&info).expect("serialize RemoteNodeInfo");
    assert!(!serialized.contains(secret_token));
    assert!(!serialized.contains("deviceToken"));
    assert!(serialized.contains("\"hasToken\":true"));
    assert!(serialized.contains("\"autoConnect\":true"));
}

#[test]
fn reconnect_backoff_secs_is_bounded_and_monotonic() {
    let expected = [2, 4, 8, 15, 30, 60];
    let mut prev = 0;
    for (attempt, &val) in expected.iter().enumerate() {
        let actual = reconnect_backoff_secs(attempt as u32);
        assert_eq!(actual, val);
        assert!(actual >= prev);
        prev = actual;
    }
    assert_eq!(reconnect_backoff_secs(6), 60);
    assert_eq!(reconnect_backoff_secs(99), 60);
    assert_eq!(reconnect_backoff_secs(u32::MAX), 60);
}

#[test]
fn auto_connect_persists_across_store_reload() {
    let dir = TempDirGuard::new();
    let legacy_json = json!({
        "nodes": [{
            "id": "legacy-node-1",
            "name": "Legacy VPS",
            "baseUrl": "https://legacy.tailnet.ts.net",
            "deviceId": "dev-legacy",
            "deviceToken": "tok-legacy-123"
        }]
    });
    std::fs::write(
        dir.nodes_path(),
        serde_json::to_string_pretty(&legacy_json).unwrap(),
    )
    .expect("write legacy nodes file");

    let store = RemoteNodeStore::new(dir.nodes_path());
    let initial = store.list_nodes();
    assert_eq!(initial.len(), 1);
    assert!(!initial[0].auto_connect);
    assert_eq!(initial[0].last_synced_at_unix_ms, None);

    let updated = store
        .set_auto_connect("legacy-node-1".to_string(), true)
        .expect("enable auto_connect");
    assert!(updated.auto_connect);

    let reloaded = RemoteNodeStore::new(dir.nodes_path());
    let after = reloaded.list_nodes();
    assert_eq!(after.len(), 1);
    assert!(after[0].auto_connect);

    let disabled = reloaded
        .set_auto_connect("legacy-node-1".to_string(), false)
        .expect("disable auto_connect");
    assert!(!disabled.auto_connect);

    let reloaded_again = RemoteNodeStore::new(dir.nodes_path());
    assert!(!reloaded_again.list_nodes()[0].auto_connect);
}

async fn spawn_mock_remote_node(
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
    let state = Arc::new(MockServerState::default());
    spawn_mock_remote_node_with_state(auth, events, state).await
}

async fn spawn_mock_remote_node_with_state(
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    state: Arc<MockServerState>,
) -> (std::net::SocketAddr, tokio::task::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock remote");
    let addr = listener.local_addr().expect("mock addr");
    let handle = tokio::spawn(async move {
        loop {
            let Ok((stream, _)) = listener.accept().await else {
                break;
            };
            let auth_c = Arc::clone(&auth);
            let events_c = Arc::clone(&events);
            let state_c = Arc::clone(&state);
            tokio::spawn(async move {
                handle_mock_connection(stream, auth_c, events_c, state_c).await;
            });
        }
    });
    (addr, handle)
}

async fn handle_mock_connection(
    mut stream: TcpStream,
    auth: Arc<AuthStore>,
    events: Arc<RemoteEventBus>,
    state: Arc<MockServerState>,
) {
    let mut peek_buf = vec![0u8; 8192];
    let Ok(n) = stream.peek(&mut peek_buf).await else {
        return;
    };
    let head = String::from_utf8_lossy(&peek_buf[..n]);
    let first_line = head.lines().next().unwrap_or("");
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let target = parts.next().unwrap_or("/");
    let path = target.split('?').next().unwrap_or("/");
    let is_ws = head.lines().any(|l| {
        l.split_once(':').is_some_and(|(k, v)| {
            k.trim().eq_ignore_ascii_case("upgrade")
                && v.to_ascii_lowercase().contains("websocket")
        })
    });

    if is_ws && path == "/ws" {
        let auth_ws = Arc::clone(&auth);
        let ws_res = tokio_tungstenite::accept_hdr_async(
            stream,
            move |req: &Request, resp: Response| -> Result<Response, ErrorResponse> {
                // Enforce Authorization: Bearer header (no ?token= query string leak).
                assert!(
                    req.uri().query().is_none(),
                    "WebSocket upgrade URI must not expose token in query string"
                );
                let token = req
                    .headers()
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|raw| {
                        let t = raw.trim();
                        if t.len() > 7 && t[..7].eq_ignore_ascii_case("bearer ") {
                            Some(t[7..].trim().to_string())
                        } else {
                            None
                        }
                    });
                if let Some(tok) = token {
                    if auth_ws.verify_device_token(&tok).is_some() {
                        return Ok(resp);
                    }
                }
                let mut err = HttpResponse::new(Some("unauthorized".to_string()));
                *err.status_mut() = WsStatus::UNAUTHORIZED;
                Err(err)
            },
        )
        .await;
        let Ok(ws) = ws_res else {
            return;
        };
        state.active_ws_clients.fetch_add(1, Ordering::SeqCst);
        let _ws_guard = WsClientCountGuard(Arc::clone(&state));
        let mut event_rx = events.subscribe_events();
        state.total_ws_connections.fetch_add(1, Ordering::SeqCst);
        let (mut tx, mut rx) = ws.split();
        loop {
            tokio::select! {
                _ = state.force_close_ws.notified() => {
                    let _ = tx.close().await;
                    break;
                }
                ev = event_rx.recv() => {
                    match ev {
                        Ok(push_ev) => {
                            if tx.send(Message::Text(push_ev.to_wire_json())).await.is_err() {
                                break;
                            }
                        }
                        Err(tokio::sync::broadcast::error::RecvError::Lagged(_)) => continue,
                        Err(_) => break,
                    }
                }
                msg_opt = rx.next() => {
                    let Some(Ok(msg)) = msg_opt else {
                        break;
                    };
                    match msg {
                        Message::Text(txt) => {
                            let Ok(val) = serde_json::from_str::<Value>(&txt) else {
                                continue;
                            };
                            let id = val.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                            let rpc_method = val.get("method").and_then(Value::as_str).unwrap_or("");
                            let params = val.get("params").cloned().unwrap_or_else(|| json!({}));
                            if rpc_method == "thread.list"
                                && state.hold_thread_list.load(Ordering::SeqCst)
                            {
                                if let Some(hit) = &state.rpc_hit {
                                    hit.add_permits(1);
                                }
                                continue;
                            }
                            let reply = match rpc_method {
                                "system.ping" => json!({
                                    "type": "res",
                                    "id": id,
                                    "ok": true,
                                    "result": { "ok": true, "serverTimeMs": 123456, "connectedClients": state.active_ws_clients.load(Ordering::SeqCst) }
                                }),
                                "workspace.list" => json!({
                                    "type": "res",
                                    "id": id,
                                    "ok": true,
                                    "result": {
                                        "workspaces": [{"id": "ws-1", "name": "kite"}, {"id": "ws-2", "name": "api"}],
                                        "paramsEcho": params
                                    }
                                }),
                                "system.bootstrap" => {
                                    let live_count = state.live_runs.load(Ordering::SeqCst);
                                    let approval_count = state.pending_approvals.load(Ordering::SeqCst);
                                    let live_runs: Vec<Value> = (0..live_count)
                                        .map(|i| json!({ "threadId": format!("th-{i}"), "status": "running" }))
                                        .collect();
                                    let pending_approvals: Vec<Value> = (0..approval_count)
                                        .map(|i| json!({ "threadId": format!("th-{i}"), "approval": {} }))
                                        .collect();
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "protocol": "kite-remote/v1",
                                            "hostName": "MOCK-VPS",
                                            "appVersion": "0.1.123",
                                            "hostProfile": {
                                                "os": "linux",
                                                "arch": "x86_64",
                                                "defaultShell": "bash",
                                                "guiCapable": false,
                                                "toolchains": ["cargo", "git"],
                                                "providers": ["codex"],
                                                "mcpServers": ["kite"],
                                                "hostName": "MOCK-VPS",
                                                "appVersion": "0.1.123",
                                                "detectedAtUnixMs": 1700000000000i64
                                            },
                                            "workspaces": [{"id": "ws-1", "name": "kite"}, {"id": "ws-2", "name": "api"}],
                                            "agents": [{"id": "ag-1", "name": "Sentinel"}],
                                            "liveRuns": live_runs,
                                            "pendingApprovals": pending_approvals,
                                            "capabilities": if state.advertise_context_mirror.load(Ordering::SeqCst) {
                                                json!(["contextMirror"])
                                            } else {
                                                json!([])
                                            }
                                        }
                                    })
                                }
                                "workspace.changes" => {
                                    let files = state
                                        .mock_changes_files
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .clone();
                                    let ahead = state.mock_fetch_ahead.load(Ordering::SeqCst);
                                    let behind = state.mock_fetch_behind.load(Ordering::SeqCst);
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "isRepo": true,
                                            "branch": "main",
                                            "files": files,
                                            "workspacePrefix": "",
                                            "upstream": {
                                                "ahead": ahead,
                                                "behind": behind
                                            }
                                        }
                                    })
                                }
                                "workspace.branches" => json!({
                                    "type": "res",
                                    "id": id,
                                    "ok": true,
                                    "result": {
                                        "current": "main",
                                        "branches": ["main"]
                                    }
                                }),
                                "workspace.git_fetch" => {
                                    state
                                        .recorded_rpcs
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .push((rpc_method.to_string(), params.clone()));
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "ok": true,
                                            "fetched": true,
                                            "branch": "main",
                                            "dirty": state.mock_fetch_dirty.load(Ordering::SeqCst),
                                            "ahead": state.mock_fetch_ahead.load(Ordering::SeqCst),
                                            "behind": state.mock_fetch_behind.load(Ordering::SeqCst)
                                        }
                                    })
                                }
                                "workspace.git_pull" => {
                                    state
                                        .recorded_rpcs
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .push((rpc_method.to_string(), params.clone()));
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "ok": true,
                                            "status": "updated",
                                            "updated": true,
                                            "branch": "main"
                                        }
                                    })
                                }
                                "context_mirror.push" => {
                                    state.mirror_push_count.fetch_add(1, Ordering::SeqCst);
                                    state
                                        .recorded_rpcs
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .push((rpc_method.to_string(), params.clone()));
                                    state.mirror_push_notify.notify_waiters();
                                    let checksum = params
                                        .get("payload")
                                        .and_then(|p| p.get("checksum"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("mock-checksum");
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "synced": true,
                                            "checksum": checksum,
                                            "syncedAtUnixMs": 1700000000000u64,
                                            "sourceHostName": "DESKTOP-TEST",
                                            "sourceOs": "windows",
                                            "workstreamCount": 0,
                                            "repoCount": 0,
                                            "projectMemoryCount": 0,
                                            "pendingRemoteProposalsCount": 0,
                                            "syncedAgentCount": 0,
                                            "skippedNoOp": false
                                        }
                                    })
                                }
                                "context_mirror.status" => json!({
                                    "type": "res",
                                    "id": id,
                                    "ok": true,
                                    "result": {
                                        "synced": true,
                                        "checksum": "mock-checksum",
                                        "syncedAtUnixMs": 1700000000000u64,
                                        "sourceHostName": "DESKTOP-TEST",
                                        "sourceOs": "windows",
                                        "workstreamCount": 0,
                                        "repoCount": 0,
                                        "projectMemoryCount": 0,
                                        "pendingRemoteProposalsCount": 0,
                                        "syncedAgentCount": 0,
                                        "skippedNoOp": false
                                    }
                                }),
                                "context_mirror.drain_proposals" => {
                                    state.mirror_drain_count.fetch_add(1, Ordering::SeqCst);
                                    let mut guard = state
                                        .mock_proposals
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner());
                                    let drained: Vec<Value> = guard.drain(..).collect();
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "proposals": drained
                                        }
                                    })
                                }
                                "thread.send" | "thread.queue" | "thread.approve" | "thread.respond_input" => {
                                    state
                                        .recorded_rpcs
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .push((rpc_method.to_string(), params.clone()));
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "ok": true,
                                            "method": rpc_method,
                                            "paramsEcho": params
                                        }
                                    })
                                }
                                "config.snapshot" => {
                                    let snap = state
                                        .stored_snapshot
                                        .lock()
                                        .unwrap_or_else(|e| e.into_inner())
                                        .clone()
                                        .unwrap_or_else(|| {
                                            crate::remote::config_sync::export_portable_config_snapshot()
                                                .ok()
                                                .and_then(|s| serde_json::to_value(s).ok())
                                                .unwrap_or_else(|| {
                                                    json!({
                                                        "schemaVersion": 1,
                                                        "exportedAtUnixMs": 1700000000000u64,
                                                        "sourceHostName": "MOCK-VPS",
                                                        "agents": [],
                                                        "playbooks": [],
                                                        "campaigns": [],
                                                        "preferences": {}
                                                    })
                                                })
                                        });
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": snap
                                    })
                                }
                                "config.apply" => {
                                    let dry_run = params.get("dryRun").and_then(Value::as_bool).unwrap_or(false);
                                    if !dry_run {
                                        if let Some(snap) = params.get("snapshot").cloned() {
                                            *state
                                                .stored_snapshot
                                                .lock()
                                                .unwrap_or_else(|e| e.into_inner()) = Some(snap);
                                        }
                                    }
                                    json!({
                                        "type": "res",
                                        "id": id,
                                        "ok": true,
                                        "result": {
                                            "applied": !dry_run,
                                            "dryRun": dry_run,
                                            "counts": {
                                                "agentsAdded": 1,
                                                "agentsUpdated": 0,
                                                "playbooksAdded": 0,
                                                "playbooksUpdated": 0,
                                                "campaignsAdded": 0,
                                                "campaignsUpdated": 0,
                                                "preferencesUpdated": 1
                                            },
                                            "skippedSensitiveCount": 0,
                                            "warnings": []
                                        }
                                    })
                                }
                                _ => json!({
                                    "type": "res",
                                    "id": id,
                                    "ok": false,
                                    "error": { "code": "method_not_found", "message": "unknown" }
                                }),
                            };
                            if tx.send(Message::Text(reply.to_string())).await.is_err() {
                                break;
                            }
                        }
                        Message::Close(_) => break,
                        _ => {}
                    }
                }
            }
        }
        return;
    }

    // Plain HTTP request read
    let mut req_buf = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end;
    loop {
        let Ok(read_n) = stream.read(&mut chunk).await else {
            return;
        };
        if read_n == 0 {
            return;
        }
        req_buf.extend_from_slice(&chunk[..read_n]);
        if let Some(pos) = req_buf.windows(4).position(|w| w == b"\r\n\r\n") {
            header_end = pos + 4;
            break;
        }
    }
    let header_str = String::from_utf8_lossy(&req_buf[..header_end]).into_owned();
    let content_len: usize = header_str
        .lines()
        .find_map(|l| {
            let (k, v) = l.split_once(':')?;
            if k.trim().eq_ignore_ascii_case("content-length") {
                v.trim().parse().ok()
            } else {
                None
            }
        })
        .unwrap_or(0);
    while req_buf.len() < header_end + content_len {
        let Ok(read_n) = stream.read(&mut chunk).await else {
            return;
        };
        if read_n == 0 {
            break;
        }
        req_buf.extend_from_slice(&chunk[..read_n]);
    }
    let body = &req_buf[header_end..header_end + content_len.min(req_buf.len() - header_end)];

    let auth_bearer = header_str.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        if k.trim().eq_ignore_ascii_case("authorization") {
            v.trim()
                .strip_prefix("Bearer ")
                .or_else(|| v.trim().strip_prefix("bearer "))
                .map(str::trim)
                .map(str::to_string)
        } else {
            None
        }
    });

    let (status_line, resp_json) = match (method, path) {
        ("GET", "/api/v1/health") => (
            "200 OK",
            json!({
                "ok": true,
                "protocol": "kite-remote/v1",
                "appVersion": "0.1.123",
                "hostName": "MOCK-VPS",
                "pairingActive": auth.has_active_pairing(),
            }),
        ),
        ("GET", "/api/v1/session") => {
            if let Some(hit) = &state.session_hit {
                hit.add_permits(1);
            }
            if let Some(release) = &state.session_release {
                if let Ok(permit) = release.acquire().await {
                    permit.forget();
                }
            }
            if let Some(dev) = auth_bearer
                .as_deref()
                .and_then(|t| auth.verify_device_token(t))
            {
                ("200 OK", json!({ "ok": true, "deviceId": dev.id }))
            } else {
                ("401 Unauthorized", json!({ "error": "unauthorized" }))
            }
        }
        ("POST", "/api/v1/pair") => {
            let parsed: Value = serde_json::from_slice(body).unwrap_or_default();
            let code = parsed.get("code").and_then(Value::as_str).unwrap_or("");
            let secret = parsed.get("secret").and_then(Value::as_str).unwrap_or("");
            let device_name = parsed
                .get("deviceName")
                .and_then(Value::as_str)
                .unwrap_or("");
            let platform = parsed.get("platform").and_then(Value::as_str).unwrap_or("");
            match auth.verify_and_consume_pairing(code, secret, device_name, platform) {
                Ok((dev, tok)) => (
                    "200 OK",
                    json!({
                        "deviceId": dev.id,
                        "deviceToken": tok,
                        "hostName": "MOCK-VPS",
                        "protocol": "kite-remote/v1",
                        "wsPath": "/ws"
                    }),
                ),
                Err(e) => ("401 Unauthorized", json!({ "error": format!("{e:?}") })),
            }
        }
        _ => ("404 Not Found", json!({ "error": "not found" })),
    };

    let body_str = resp_json.to_string();
    let raw_resp = format!(
        "HTTP/1.1 {status_line}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
        body_str.len(),
        body_str
    );
    let _ = stream.write_all(raw_resp.as_bytes()).await;
}

#[tokio::test]
async fn persistent_session_receives_push_event_and_cancels_cleanly_on_disconnect() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let state = Arc::new(MockServerState::default());
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let (_dev, valid_token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node(
            "Persistent VPS".to_string(),
            format!("http://{addr}"),
            valid_token,
        )
        .await
        .expect("add node");

    let boot = store
        .connect_node(node.id.clone())
        .await
        .expect("connect node");
    assert_eq!(boot.node.status, "connected");
    assert_eq!(boot.node.live_run_count, Some(1));
    assert_eq!(boot.node.pending_approval_count, Some(1));

    // Wait until background persistent WS session connects (connection #1 was probe_and_bootstrap)
    let wait_ws = tokio::time::timeout(Duration::from_secs(3), async {
        while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await;
    assert!(wait_ws.is_ok(), "persistent WS session should connect");

    // Update server-side counts and push an event frame
    state.live_runs.store(2, Ordering::SeqCst);
    state.pending_approvals.store(3, Ordering::SeqCst);
    events.publish("thread.summary_updated", json!({ "threadId": "th-1" }));

    let wait_updated = tokio::time::timeout(Duration::from_secs(3), async {
        loop {
            let nodes = store.list_nodes();
            if nodes[0].live_run_count == Some(2) && nodes[0].pending_approval_count == Some(3)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(
        wait_updated.is_ok(),
        "push event should refresh live node counters"
    );

    // Disconnecting cancels the persistent WS session cleanly
    let disconnected = store.disconnect_node(node.id.clone()).expect("disconnect");
    assert_eq!(disconnected.status, "disconnected");
    assert_eq!(disconnected.live_run_count, None);
    assert_eq!(disconnected.pending_approval_count, None);

    let wait_closed = tokio::time::timeout(Duration::from_secs(3), async {
        while state.active_ws_clients.load(Ordering::SeqCst) > 0 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await;
    assert!(
        wait_closed.is_ok(),
        "disconnect_node should cancel background WS task"
    );

    server_task.abort();
}

#[tokio::test]
async fn sync_node_config_push_pull_and_merge_round_trip() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let (addr, server_task) =
        spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let (_dev, valid_token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node(
            "Sync VPS".to_string(),
            format!("http://{addr}"),
            valid_token,
        )
        .await
        .expect("add node");

    let invalid = store
        .sync_node_config(node.id.clone(), "invalid".to_string(), false)
        .await
        .unwrap_err();
    assert!(invalid.contains("Unsupported config sync direction"));

    let push_res = store
        .sync_node_config(node.id.clone(), "push".to_string(), false)
        .await
        .expect("push config");
    assert_eq!(push_res.node_id, node.id);
    assert_eq!(push_res.direction, "push");
    assert!(!push_res.dry_run);
    assert!(push_res.local_applied.is_none());
    assert!(push_res.remote_applied.is_some());

    let first_synced_at = store.list_nodes()[0]
        .last_synced_at_unix_ms
        .expect("last_synced_at_unix_ms persisted after push");

    let pull_dry = store
        .sync_node_config(node.id.clone(), "pull".to_string(), true)
        .await
        .expect("pull dry_run");
    assert_eq!(pull_dry.direction, "pull");
    assert!(pull_dry.dry_run);
    assert!(pull_dry.local_applied.is_some());
    assert!(pull_dry.remote_applied.is_none());
    assert_eq!(
        store.list_nodes()[0].last_synced_at_unix_ms,
        Some(first_synced_at)
    );

    let merge_res = store
        .sync_node_config(node.id.clone(), "merge".to_string(), false)
        .await
        .expect("merge config");
    assert_eq!(merge_res.direction, "merge");
    assert!(!merge_res.dry_run);
    assert!(merge_res.local_applied.is_some());
    assert!(merge_res.remote_applied.is_some());
    assert!(store.list_nodes()[0]
        .last_synced_at_unix_ms
        .is_some_and(|ts| ts >= first_synced_at));

    server_task.abort();
}

#[tokio::test]
async fn end_to_end_pair_connect_bootstrap_disconnect_remove() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let (addr, server_task) =
        spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let base_url = format!("http://{addr}");

    let store = RemoteNodeStore::new(dir.nodes_path());
    assert!(store.list_nodes().is_empty());

    let pairing_uri = format!(
        "kite-remote://pair?v=1&host=127.0.0.1&port={}&hosts=127.0.0.1&code={}&secret={}&name=My%20VPS",
        addr.port(),
        pairing.code,
        pairing.secret
    );

    let paired = store
        .pair_node(None, Some(pairing_uri), None, None, None)
        .await
        .expect("pair node");
    assert_eq!(paired.name, "My VPS");
    assert_eq!(paired.base_url, base_url);
    assert_eq!(paired.status, "disconnected");
    assert!(paired.has_token);
    assert_eq!(paired.host_name.as_deref(), Some("MOCK-VPS"));
    assert_eq!(paired.protocol.as_deref(), Some("kite-remote/v1"));

    // Verify persistence reloads cleanly without leaking token into DTO
    let reloaded = RemoteNodeStore::new(dir.nodes_path());
    let listed = reloaded.list_nodes();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].id, paired.id);
    assert!(listed[0].has_token);

    let boot = reloaded
        .connect_node(paired.id.clone())
        .await
        .expect("connect and bootstrap");
    assert_eq!(boot.node.status, "connected");
    assert_eq!(boot.node.latency_ms, Some(boot.latency_ms));
    assert_eq!(boot.host_name.as_deref(), Some("MOCK-VPS"));
    assert_eq!(boot.app_version.as_deref(), Some("0.1.123"));
    assert_eq!(boot.protocol.as_deref(), Some("kite-remote/v1"));
    assert_eq!(boot.workspace_count, 2);
    assert_eq!(boot.agent_count, 1);
    assert_eq!(boot.live_run_count, 1);
    assert_eq!(boot.pending_approval_count, 1);
    assert_eq!(boot.workspaces.len(), 2);
    assert_eq!(boot.agents.len(), 1);
    assert_eq!(boot.live_runs.len(), 1);

    let boot2 = reloaded
        .bootstrap_node(paired.id.clone())
        .await
        .expect("bootstrap_node");
    assert_eq!(boot2.workspace_count, 2);

    let disconnected = reloaded
        .disconnect_node(paired.id.clone())
        .expect("disconnect");
    assert_eq!(disconnected.status, "disconnected");
    assert_eq!(disconnected.latency_ms, None);

    // Revoking device on server causes connect to transition node to "error"
    let dev_id = paired.device_id.clone().expect("device id");
    assert!(auth.revoke_device(&dev_id).expect("revoke"));
    let err = reloaded.connect_node(paired.id.clone()).await.unwrap_err();
    assert!(err.contains("401"));
    let after_err = reloaded.list_nodes();
    assert_eq!(after_err[0].status, "error");
    assert!(after_err[0].last_error.is_some());

    let remaining = reloaded.remove_node(paired.id.clone()).expect("remove");
    assert!(remaining.is_empty());

    // Test remote_node_add with an invalid token fails before persisting
    let add_err = reloaded
        .add_node(
            "Bad Node".to_string(),
            base_url.clone(),
            "invalid-token".to_string(),
        )
        .await
        .unwrap_err();
    assert!(add_err.contains("401"));
    assert!(reloaded.list_nodes().is_empty());

    // Test remote_node_add with a valid paired token succeeds
    let pairing2 = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing 2");
    let (_dev2, valid_token) = auth
        .verify_and_consume_pairing(&pairing2.code, &pairing2.secret, "Desktop", "web")
        .expect("consume pairing 2");
    let added = reloaded
        .add_node("Direct Token Node".to_string(), base_url, valid_token)
        .await
        .expect("add node");
    assert_eq!(added.name, "Direct Token Node");
    assert_eq!(added.host_name.as_deref(), Some("MOCK-VPS"));
    assert!(added.has_token);

    server_task.abort();
}

#[tokio::test]
async fn disconnect_and_remove_during_connect_do_not_resurrect_or_leak() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let session_hit = Arc::new(tokio::sync::Semaphore::new(0));
    let session_release = Arc::new(tokio::sync::Semaphore::new(0));
    let mock_state = Arc::new(MockServerState {
        session_hit: Some(Arc::clone(&session_hit)),
        session_release: Some(Arc::clone(&session_release)),
        ..MockServerState::default()
    });
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&mock_state),
    )
    .await;

    let base_url = format!("http://{addr}");
    let pairing = auth.create_pairing(Some(addr.port())).expect("pairing 1");
    let (dev_a, tok_a) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume 1");

    let store = RemoteNodeStore::new(dir.nodes_path());
    let node_a = store
        .insert_record(RemoteNodeRecord {
            id: "node-race-disconnect".to_string(),
            name: "Race Disconnect".to_string(),
            base_url: base_url.clone(),
            device_id: Some(dev_a.id.clone()),
            device_token: tok_a,
            host_name: Some("MOCK-VPS".to_string()),
            protocol: Some("kite-remote/v1".to_string()),
            app_version: Some("0.1.123".to_string()),
            last_connected_at_unix_ms: None,
            last_error: None,
            auto_connect: false,
            last_synced_at_unix_ms: None,
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        })
        .expect("insert node_a");

    // Case 1: Disconnect while connect_node is mid-probe must cancel cleanly without spawning WS.
    let store_c1 = store.clone();
    let id_a = node_a.id.clone();
    let connect_task = tokio::spawn(async move { store_c1.connect_node(id_a).await });

    tokio::time::timeout(Duration::from_secs(3), session_hit.acquire())
        .await
        .expect("hit session endpoint")
        .expect("semaphore open")
        .forget();
    assert_eq!(store.list_nodes()[0].status, "connecting");

    let disc = store
        .disconnect_node(node_a.id.clone())
        .expect("disconnect during connect");
    assert_eq!(disc.status, "disconnected");

    session_release.add_permits(1);
    let connect_res = tokio::time::timeout(Duration::from_secs(5), connect_task)
        .await
        .expect("connect finishes")
        .expect("join ok");
    assert!(connect_res.is_err(), "superseded connect must return Err");
    assert_eq!(store.list_nodes()[0].status, "disconnected");
    assert_eq!(mock_state.total_ws_connections.load(Ordering::SeqCst), 0);
    assert_eq!(mock_state.active_ws_clients.load(Ordering::SeqCst), 0);
    {
        let guard = store.lock_state();
        assert!(!guard.active_sessions.contains_key(&node_a.id));
        assert!(!guard.active_rpc_senders.contains_key(&node_a.id));
        assert!(!guard.active_session_tokens.contains_key(&node_a.id));
    }

    // Case 2: Remove while connect_node is mid-probe (even if probe fails with 401) must leave zero ghost runtime entries.
    let store_c2 = store.clone();
    let id_a2 = node_a.id.clone();
    let connect_task_2 = tokio::spawn(async move { store_c2.connect_node(id_a2).await });

    tokio::time::timeout(Duration::from_secs(3), session_hit.acquire())
        .await
        .expect("hit session endpoint 2")
        .expect("semaphore open 2")
        .forget();
    assert!(auth.revoke_device(&dev_a.id).expect("revoke"));
    let remaining = store
        .remove_node(node_a.id.clone())
        .expect("remove during connect");
    assert!(remaining.is_empty());

    session_release.add_permits(1);
    let connect_res_2 = tokio::time::timeout(Duration::from_secs(5), connect_task_2)
        .await
        .expect("connect 2 finishes")
        .expect("join 2 ok");
    assert!(connect_res_2.is_err());
    assert!(store.list_nodes().is_empty());
    {
        let guard = store.lock_state();
        assert!(!guard.runtime.contains_key(&node_a.id));
        assert!(!guard.active_sessions.contains_key(&node_a.id));
        assert!(!guard.active_rpc_senders.contains_key(&node_a.id));
        assert!(!guard.active_session_tokens.contains_key(&node_a.id));
    }

    server_task.abort();
}

#[tokio::test]
async fn remote_rpc_allowlist_and_param_validation() {
    let allowed = [
        "system.ping",
        "system.bootstrap",
        "workspace.list",
        "workspace.branches",
        "workspace.changes",
        "workspace.file_diff",
        "workspace.file_preview",
        "workspace.git_fetch",
        "workspace.git_pull",
        "context_mirror.push",
        "context_mirror.status",
        "context_mirror.drain_proposals",
        "system.node_update",
        "terminal.start",
        "terminal.write",
        "terminal.resize",
        "terminal.kill",
        "thread.list",
        "thread.load",
        "thread.create",
        "thread.send",
        "thread.cancel",
        "thread.configure",
        "thread.approve",
        "thread.respond_input",
        "thread.mark_read",
        "thread.subscribe",
        "thread.unsubscribe",
        "agent.list",
        "agent.playbooks.list",
        "agent.playbooks.run",
        "agent.suggestions.list",
        "agent.suggestions.accept",
        "agent.suggestions.dismiss",
        "agent.items.list",
        "agent.items.answer",
        "subagent.list",
        "subagent.send",
        "subagent.stop",
        "swarm.state",
        "swarm.post",
        "swarm.kill",
        "campaign.list",
        "campaign.digest",
        "campaign.start",
        "campaign.pause",
        "campaign.resume",
        "campaign.proposal.approve",
        "campaign.slice.accept",
        "campaign.slice.reject",
        "context.summary",
        "roadmap.snapshot",
        "project_memory.context",
        "project_memory.search",
        "provider.models",
        "config.snapshot",
        "config.apply",
    ];
    for method in allowed {
        assert!(
            is_allowed_remote_rpc_method(method),
            "expected '{method}' to be allowed"
        );
    }

    for disallowed in [
        "",
        "   ",
        " system.ping ",
        "shell.exec",
        "system.shutdown",
        "thread.delete",
        "workspace.delete",
        "unknown.method",
    ] {
        assert!(
            !is_allowed_remote_rpc_method(disallowed),
            "expected '{disallowed}' to be rejected"
        );
    }

    let dir = TempDirGuard::new();
    let store = RemoteNodeStore::new(dir.nodes_path());
    store
        .insert_record(RemoteNodeRecord {
            id: "node-empty-tok".to_string(),
            name: "No Token".to_string(),
            base_url: "http://127.0.0.1:17420".to_string(),
            device_id: None,
            device_token: "   ".to_string(),
            host_name: None,
            protocol: None,
            app_version: None,
            last_connected_at_unix_ms: None,
            last_error: None,
            auto_connect: false,
            last_synced_at_unix_ms: None,
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        })
        .expect("insert node");

    let err_id = store
        .call_node_rpc("   ".to_string(), "system.ping".to_string(), None)
        .await
        .unwrap_err();
    assert!(err_id.contains("nodeId"));

    let err_method = store
        .call_node_rpc("node-empty-tok".to_string(), "shell.exec".to_string(), None)
        .await
        .unwrap_err();
    assert!(err_method.contains("not allowed"));

    let err_empty_method = store
        .call_node_rpc("node-empty-tok".to_string(), "   ".to_string(), None)
        .await
        .unwrap_err();
    assert!(err_empty_method.contains("not allowed"));

    for bad_param in [json!([1, 2]), json!("str"), json!(42), json!(true)] {
        let err_param = store
            .call_node_rpc(
                "node-empty-tok".to_string(),
                "workspace.list".to_string(),
                Some(bad_param),
            )
            .await
            .unwrap_err();
        assert!(err_param.contains("JSON object"));
    }

    let err_missing = store
        .call_node_rpc("does-not-exist".to_string(), "workspace.list".to_string(), None)
        .await
        .unwrap_err();
    assert!(err_missing.contains("not found"));

    let err_tok = store
        .call_node_rpc("node-empty-tok".to_string(), "workspace.list".to_string(), None)
        .await
        .unwrap_err();
    assert!(err_tok.contains("no stored device token"));
}

#[tokio::test]
async fn remote_node_rpc_multiplexes_over_live_persistent_ws_and_cancels_on_disconnect() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let rpc_hit = Arc::new(tokio::sync::Semaphore::new(0));
    let state = Arc::new(MockServerState {
        rpc_hit: Some(Arc::clone(&rpc_hit)),
        hold_thread_list: std::sync::atomic::AtomicBool::new(true),
        ..MockServerState::default()
    });
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let (dev, valid_token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node(
            "RPC Multiplex VPS".to_string(),
            format!("http://{addr}"),
            valid_token.clone(),
        )
        .await
        .expect("add node");

    let boot = store
        .connect_node(node.id.clone())
        .await
        .expect("connect node");
    assert_eq!(boot.node.status, "connected");

    // Wait until background persistent WS session is connected (#1 probe_and_bootstrap, #2 persistent).
    tokio::time::timeout(Duration::from_secs(3), async {
        while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("persistent WS session connected");

    let conns_before = state.total_ws_connections.load(Ordering::SeqCst);

    let ws_res = store
        .call_node_rpc(
            node.id.clone(),
            "workspace.list".to_string(),
            Some(json!({ "includeStats": true })),
        )
        .await
        .expect("workspace.list over live WS");
    assert_eq!(
        ws_res.get("workspaces").and_then(Value::as_array).map(|a| a.len()),
        Some(2)
    );
    assert_eq!(
        ws_res
            .get("paramsEcho")
            .and_then(|p| p.get("includeStats"))
            .and_then(Value::as_bool),
        Some(true)
    );

    let ping_res = store
        .call_node_rpc(node.id.clone(), "  system.ping  ".to_string(), Some(Value::Null))
        .await
        .expect("system.ping over live WS");
    assert_eq!(ping_res.get("ok").and_then(Value::as_bool), Some(true));

    let unknown_err = store
        .call_node_rpc(node.id.clone(), "agent.list".to_string(), None)
        .await
        .unwrap_err();
    assert!(unknown_err.contains("unknown"));
    assert!(!unknown_err.contains(&valid_token));

    // All live RPCs reused the existing persistent WS without opening a second socket.
    assert_eq!(state.total_ws_connections.load(Ordering::SeqCst), conns_before);

    // Server-pushed event frames (including non-refresh streaming events) forward to host_events.
    let headless_before = crate::host_events::headless_event_count();
    events.publish("thread.delta", json!({ "threadId": "th-1", "delta": "hi" }));
    tokio::time::timeout(Duration::from_secs(3), async {
        while crate::host_events::headless_event_count() <= headless_before {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("non-refresh push event forwarded via host_events");

    // In-flight RPC is cancelled cleanly when disconnect_node is called.
    let store_inflight = store.clone();
    let node_id_inflight = node.id.clone();
    let inflight_task = tokio::spawn(async move {
        store_inflight
            .call_node_rpc(node_id_inflight, "thread.list".to_string(), None)
            .await
    });

    tokio::time::timeout(Duration::from_secs(3), rpc_hit.acquire())
        .await
        .expect("mock WS received held thread.list RPC")
        .expect("semaphore open")
        .forget();

    let disconnected = store
        .disconnect_node(node.id.clone())
        .expect("disconnect node");
    assert_eq!(disconnected.status, "disconnected");

    let inflight_res = tokio::time::timeout(Duration::from_secs(3), inflight_task)
        .await
        .expect("in-flight RPC resolves promptly on disconnect")
        .expect("join ok");
    let inflight_err = inflight_res.unwrap_err();
    assert!(
        inflight_err.contains("disconnected"),
        "unexpected disconnect error: {inflight_err}"
    );
    {
        let guard = store.lock_state();
        assert!(!guard.active_rpc_senders.contains_key(&node.id));
    }

    tokio::time::timeout(Duration::from_secs(3), async {
        while state.active_ws_clients.load(Ordering::SeqCst) > 0 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("persistent WS closed after disconnect");

    // When disconnected, call_node_rpc falls back cleanly to a 1-shot authenticated WS RPC.
    let fallback_res = store
        .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
        .await
        .expect("1-shot fallback workspace.list when disconnected");
    assert_eq!(
        fallback_res
            .get("workspaces")
            .and_then(Value::as_array)
            .map(|a| a.len()),
        Some(2)
    );
    assert_eq!(
        state.total_ws_connections.load(Ordering::SeqCst),
        conns_before + 1
    );

    // Revoked token on 1-shot fallback returns redacted error.
    assert!(auth.revoke_device(&dev.id).expect("revoke"));
    let revoked_err = store
        .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
        .await
        .unwrap_err();
    assert!(revoked_err.contains("401"));
    assert!(!revoked_err.contains(&valid_token));

    server_task.abort();
}

#[tokio::test]
async fn s8_offline_outbox_enqueues_dedupes_by_client_message_id_and_fails_fast_non_idempotent() {
    assert!(is_idempotent_outbox_method("thread.send"));
    assert!(is_idempotent_outbox_method("thread.queue"));
    assert!(is_idempotent_outbox_method("thread.approve"));
    assert!(is_idempotent_outbox_method("thread.respond_input"));
    assert!(!is_idempotent_outbox_method("thread.create"));
    assert!(!is_idempotent_outbox_method("workspace.list"));
    assert!(!is_idempotent_outbox_method("workspace.git_pull"));
    assert!(!is_idempotent_outbox_method("subagent.run"));

    let dir = TempDirGuard::new();
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .insert_record(RemoteNodeRecord {
            id: "node-outbox-1".to_string(),
            name: "Outbox VPS".to_string(),
            base_url: "http://127.0.0.1:17420".to_string(),
            device_id: Some("dev-1".to_string()),
            device_token: "tok-outbox-secret".to_string(),
            host_name: None,
            protocol: None,
            app_version: None,
            last_connected_at_unix_ms: None,
            last_error: None,
            auto_connect: false,
            last_synced_at_unix_ms: None,
            estop_pending: false,
            estop_pending_reason: None,
            estop_pending_by: None,
            host_profile: None,
            allow_automations: false,
        })
        .expect("insert node");

    {
        let mut guard = store.lock_state();
        guard.runtime.entry(node.id.clone()).or_default().status = "reconnecting".to_string();
    }

    let res1 = store
        .call_node_rpc(
            node.id.clone(),
            "thread.send".to_string(),
            Some(json!({ "threadId": "th-1", "prompt": "hello", "clientMessageId": "cmid-1" })),
        )
        .await
        .expect("enqueue thread.send");
    assert_eq!(res1.get("queued").and_then(Value::as_bool), Some(true));
    assert_eq!(res1.get("clientMessageId").and_then(Value::as_str), Some("cmid-1"));
    assert_eq!(res1.get("queuedCount").and_then(Value::as_u64), Some(1));
    assert_eq!(store.outbox_count(&node.id), 1);

    // Duplicate clientMessageId must deduplicate.
    let res_dup = store
        .call_node_rpc(
            node.id.clone(),
            "thread.send".to_string(),
            Some(json!({ "threadId": "th-1", "prompt": "hello", "clientMessageId": "cmid-1" })),
        )
        .await
        .expect("dedupe thread.send");
    assert_eq!(res_dup.get("queued").and_then(Value::as_bool), Some(true));
    assert_eq!(res_dup.get("deduplicated").and_then(Value::as_bool), Some(true));
    assert_eq!(store.outbox_count(&node.id), 1);

    // thread.queue without clientMessageId auto-generates one.
    let res_q = store
        .call_node_rpc(
            node.id.clone(),
            "thread.queue".to_string(),
            Some(json!({ "threadId": "th-1", "prompt": "next" })),
        )
        .await
        .expect("enqueue thread.queue");
    assert_eq!(res_q.get("queued").and_then(Value::as_bool), Some(true));
    assert!(res_q
        .get("clientMessageId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.is_empty()));
    assert_eq!(store.outbox_count(&node.id), 2);

    // thread.approve & thread.respond_input deduce deterministic keys from threadId + requestId.
    let _ = store
        .call_node_rpc(
            node.id.clone(),
            "thread.approve".to_string(),
            Some(json!({ "threadId": "th-1", "requestId": "req-1", "decision": "allow" })),
        )
        .await
        .expect("enqueue thread.approve");
    let _ = store
        .call_node_rpc(
            node.id.clone(),
            "thread.approve".to_string(),
            Some(json!({ "threadId": "th-1", "requestId": "req-1", "decision": "allow" })),
        )
        .await
        .expect("dedupe thread.approve");
    assert_eq!(store.outbox_count(&node.id), 3);

    let _ = store
        .call_node_rpc(
            node.id.clone(),
            "thread.respond_input".to_string(),
            Some(json!({ "threadId": "th-1", "requestId": "inp-1", "answers": {} })),
        )
        .await
        .expect("enqueue thread.respond_input");
    let _ = store
        .call_node_rpc(
            node.id.clone(),
            "thread.respond_input".to_string(),
            Some(json!({ "threadId": "th-1", "requestId": "inp-1", "answers": {} })),
        )
        .await
        .expect("dedupe thread.respond_input");
    assert_eq!(store.outbox_count(&node.id), 4);
    assert_eq!(store.list_nodes()[0].pending_outbox_count, 4);

    // Non-idempotent calls MUST still fail fast while reconnecting.
    let non_idemp = store
        .call_node_rpc(node.id.clone(), "workspace.list".to_string(), None)
        .await
        .unwrap_err();
    assert!(non_idemp.contains("reconnecting"));
    assert_eq!(store.outbox_count(&node.id), 4);

    // Enforce MAX_OUTBOX_PER_NODE cap.
    for idx in 4..MAX_OUTBOX_PER_NODE {
        store
            .enqueue_outbox_item(
                &node.id,
                "thread.send",
                json!({ "threadId": "th-1", "prompt": format!("msg-{idx}"), "clientMessageId": format!("cap-{idx}") }),
            )
            .expect("enqueue within limit");
    }
    assert_eq!(store.outbox_count(&node.id), MAX_OUTBOX_PER_NODE);
    let overflow = store
        .enqueue_outbox_item(
            &node.id,
            "thread.send",
            json!({ "threadId": "th-1", "prompt": "overflow", "clientMessageId": "cap-overflow" }),
        )
        .unwrap_err();
    assert!(overflow.contains("limit"));
}

#[tokio::test]
async fn s8_offline_outbox_replays_in_fifo_order_on_reconnect() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let state = Arc::new(MockServerState::default());
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let (_dev, valid_token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node(
            "FIFO Replay VPS".to_string(),
            format!("http://{addr}"),
            valid_token,
        )
        .await
        .expect("add node");

    store
        .connect_node(node.id.clone())
        .await
        .expect("connect node");

    tokio::time::timeout(Duration::from_secs(3), async {
        while state.total_ws_connections.load(Ordering::SeqCst) < 2 {
            tokio::time::sleep(Duration::from_millis(15)).await;
        }
    })
    .await
    .expect("persistent WS session connected");

    // Drop the persistent WS so the client transitions into "reconnecting" during backoff.
    state.force_close_ws.notify_one();

    tokio::time::timeout(Duration::from_secs(3), async {
        while store.list_nodes()[0].status != "reconnecting" {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .expect("node entered reconnecting state");

    let q1 = store
        .call_node_rpc(
            node.id.clone(),
            "thread.send".to_string(),
            Some(json!({ "threadId": "th-1", "prompt": "first", "clientMessageId": "fifo-1" })),
        )
        .await
        .expect("queue first");
    assert_eq!(q1.get("queued").and_then(Value::as_bool), Some(true));

    let q2 = store
        .call_node_rpc(
            node.id.clone(),
            "thread.queue".to_string(),
            Some(json!({ "threadId": "th-1", "prompt": "second", "clientMessageId": "fifo-2" })),
        )
        .await
        .expect("queue second");
    assert_eq!(q2.get("queued").and_then(Value::as_bool), Some(true));

    let q3 = store
        .call_node_rpc(
            node.id.clone(),
            "thread.approve".to_string(),
            Some(json!({ "threadId": "th-1", "requestId": "req-fifo-3", "decision": "allow" })),
        )
        .await
        .expect("queue third");
    assert_eq!(q3.get("queued").and_then(Value::as_bool), Some(true));

    assert_eq!(store.outbox_count(&node.id), 3);
    assert_eq!(store.list_nodes()[0].pending_outbox_count, 3);

    // Wait for reconnect + automatic FIFO flush.
    tokio::time::timeout(Duration::from_secs(8), async {
        loop {
            let recorded_len = state
                .recorded_rpcs
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .len();
            if store.outbox_count(&node.id) == 0 && recorded_len == 3 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    })
    .await
    .expect("outbox flushed on reconnect");

    let recorded = state
        .recorded_rpcs
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    assert_eq!(recorded.len(), 3);
    assert_eq!(recorded[0].0, "thread.send");
    assert_eq!(recorded[0].1.get("clientMessageId").and_then(Value::as_str), Some("fifo-1"));
    assert_eq!(recorded[1].0, "thread.queue");
    assert_eq!(recorded[1].1.get("clientMessageId").and_then(Value::as_str), Some("fifo-2"));
    assert_eq!(recorded[2].0, "thread.approve");
    assert_eq!(recorded[2].1.get("requestId").and_then(Value::as_str), Some("req-fifo-3"));
    assert_eq!(store.list_nodes()[0].pending_outbox_count, 0);

    store.shutdown_all_sessions();
    server_task.abort();
}

#[tokio::test]
async fn s3_bootstrap_hydrates_host_profile_on_node_info() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let (addr, server_task) =
        spawn_mock_remote_node(Arc::clone(&auth), Arc::clone(&events)).await;

    let pairing = auth
        .create_pairing(Some(addr.port()))
        .expect("create pairing");
    let pairing_uri = format!(
        "kite-remote://pair?v=1&host=127.0.0.1&port={}&hosts=127.0.0.1&code={}&secret={}&name=Linux%20Node",
        addr.port(),
        pairing.code,
        pairing.secret
    );

    let store = RemoteNodeStore::new(dir.nodes_path());
    let paired = store
        .pair_node(None, Some(pairing_uri), None, None, None)
        .await
        .expect("pair node");
    assert!(paired.host_profile.is_none());

    let boot = store
        .connect_node(paired.id.clone())
        .await
        .expect("connect and bootstrap");

    let boot_hp = boot.host_profile.as_ref().expect("bootstrap host_profile");
    assert_eq!(boot_hp.os, "linux");
    assert_eq!(boot_hp.arch, "x86_64");
    assert_eq!(boot_hp.default_shell, "bash");
    assert!(!boot_hp.gui_capable);
    assert_eq!(boot_hp.toolchains, vec!["cargo".to_string(), "git".to_string()]);

    let node_hp = boot
        .node
        .host_profile
        .as_ref()
        .expect("node info host_profile");
    assert_eq!(node_hp, boot_hp);

    // Verify hostProfile is persisted on RemoteNodeRecord across store reload.
    let reloaded = RemoteNodeStore::new(dir.nodes_path());
    let listed = reloaded.list_nodes();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].host_profile.as_ref(), Some(boot_hp));

    store.shutdown_all_sessions();
    server_task.abort();
}

#[tokio::test]
async fn fast_forward_workspace_refuses_dirty_and_diverged_trees() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let state = Arc::new(MockServerState::default());
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node("FF Guard VPS".to_string(), format!("http://{addr}"), token)
        .await
        .expect("add node");
    store.connect_node(node.id.clone()).await.expect("connect");

    // 1. Dirty working tree must refuse before calling git_fetch/git_pull.
    *state.mock_changes_files.lock().unwrap() = vec![json!({ "path": "src/main.rs" })];
    let dirty_err = store
        .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
        .await
        .unwrap_err();
    assert!(dirty_err.contains("uncommitted change"));
    assert!(state.recorded_rpcs.lock().unwrap().is_empty());

    // 2. Diverged branch (ahead > 0 && behind > 0) must refuse after git_fetch without git_pull.
    state.mock_changes_files.lock().unwrap().clear();
    state.mock_fetch_ahead.store(2, Ordering::SeqCst);
    state.mock_fetch_behind.store(3, Ordering::SeqCst);
    let div_err = store
        .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
        .await
        .unwrap_err();
    assert!(div_err.contains("diverged"));
    {
        let rpcs = state.recorded_rpcs.lock().unwrap();
        assert_eq!(rpcs.len(), 1);
        assert_eq!(rpcs[0].0, "workspace.git_fetch");
    }

    // 3. Clean fast-forwardable branch runs git_fetch then git_pull.
    state.mock_fetch_ahead.store(0, Ordering::SeqCst);
    state.mock_fetch_behind.store(1, Ordering::SeqCst);
    let ok_res = store
        .fast_forward_workspace(node.id.clone(), "ws-1".to_string())
        .await
        .expect("clean fast-forward");
    assert_eq!(ok_res.get("ok").and_then(Value::as_bool), Some(true));
    {
        let rpcs = state.recorded_rpcs.lock().unwrap();
        assert_eq!(rpcs.len(), 3);
        assert_eq!(rpcs[1].0, "workspace.git_fetch");
        assert_eq!(rpcs[2].0, "workspace.git_pull");
    }

    store.shutdown_all_sessions();
    server_task.abort();
}

#[tokio::test]
async fn repo_freshness_compares_remote_against_local_states() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let state = Arc::new(MockServerState::default());
    state.mock_fetch_ahead.store(1, Ordering::SeqCst);
    state.mock_fetch_behind.store(2, Ordering::SeqCst);
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node("Freshness VPS".to_string(), format!("http://{addr}"), token)
        .await
        .expect("add node");
    store.connect_node(node.id.clone()).await.expect("connect");

    let freshness = store
        .repo_freshness(node.id.clone(), "ws-1".to_string())
        .await
        .expect("repo freshness");
    let serialized = serde_json::to_value(&freshness).expect("serialize freshness");
    assert_eq!(serialized.get("workspaceId").and_then(Value::as_str), Some("ws-1"));

    store.shutdown_all_sessions();
    server_task.abort();
}

#[tokio::test]
async fn connect_pushes_context_mirror_and_drains_proposals_with_checksum_dedup() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.gateway_path()));
    let events = RemoteEventBus::new();
    let state = Arc::new(MockServerState::default());
    state.advertise_context_mirror.store(true, Ordering::SeqCst);
    *state.mock_proposals.lock().unwrap() = vec![json!({
        "threadId": "th-remote-1",
        "workspaceName": "kite",
        "branch": "main",
        "title": "Remote check",
        "summary": "Verified remote build",
        "finishedAtUnixMs": 1700000000000u64
    })];
    let (addr, server_task) = spawn_mock_remote_node_with_state(
        Arc::clone(&auth),
        Arc::clone(&events),
        Arc::clone(&state),
    )
    .await;

    let pairing = auth.create_pairing(Some(addr.port())).expect("create pairing");
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Desktop", "web")
        .expect("consume pairing");
    let store = RemoteNodeStore::new(dir.nodes_path());
    let node = store
        .add_node("Mirror VPS".to_string(), format!("http://{addr}"), token)
        .await
        .expect("add node");
    store.connect_node(node.id.clone()).await.expect("connect");

    tokio::time::timeout(Duration::from_secs(5), async {
        while state.mirror_push_count.load(Ordering::SeqCst) == 0
            || state.mirror_drain_count.load(Ordering::SeqCst) == 0
        {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("initial mirror push and proposal drain on connect");

    let pushes_after_connect = state.mirror_push_count.load(Ordering::SeqCst);
    let noop_status = store
        .sync_context_mirror_for_node(node.id.clone(), false)
        .await
        .expect("deduped non-forced sync");
    assert!(noop_status.skipped_no_op);
    assert_eq!(state.mirror_push_count.load(Ordering::SeqCst), pushes_after_connect);

    let forced_status = store
        .sync_context_mirror_for_node(node.id.clone(), true)
        .await
        .expect("forced sync");
    assert!(!forced_status.skipped_no_op);
    assert_eq!(
        state.mirror_push_count.load(Ordering::SeqCst),
        pushes_after_connect + 1
    );

    store.shutdown_all_sessions();
    server_task.abort();
}
