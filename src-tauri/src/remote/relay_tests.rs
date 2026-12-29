use crate::remote::auth::AuthStore;
use crate::remote::events::RemoteEventBus;
use crate::remote::relay::{
    global_relay_registry, is_valid_relay_node_id, parse_relay_request_path,
    rewrite_relay_http_head, validate_relay_url, RelayFrame, RelayFrameType, RelayRegistry,
    RELAY_CHUNK_BYTES, RELAY_HEADER_BYTES,
};
use crate::remote::relay_client::{stop_hub_relay_tunnel, sync_hub_relay_tunnel_inner};
use crate::remote::server::start_server_with_feed_dir;
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::sync::mpsc;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::HeaderValue;
use tokio_tungstenite::tungstenite::Message;
use uuid::Uuid;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new() -> Self {
        let p = std::env::temp_dir().join(format!("kite-relay-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&p).expect("create temp dir");
        Self(p)
    }

    fn path(&self) -> &PathBuf {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    digest.iter().map(|b| format!("{b:02x}")).collect()
}

fn pair_device_token(auth: &AuthStore, name: &str, scopes: &[&str]) -> String {
    let pairing = auth
        .create_pairing_with_ttl(Some(17420), 300)
        .expect("create pairing");
    let scope_vec: Vec<String> = scopes.iter().map(|s| s.to_string()).collect();
    let (_, token) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing.code,
            &pairing.secret,
            name,
            "web",
            Some(scope_vec),
        )
        .expect("consume pairing");
    token
}

#[test]
fn binary_frame_codec_roundtrip_and_rejects_malformed() {
    let cases = vec![
        RelayFrame::open(1),
        RelayFrame::data(42, b"hello relay".to_vec()),
        RelayFrame::close(42),
        RelayFrame::reset(7),
        RelayFrame::window_update(42, 262_144),
        RelayFrame::ping(99),
        RelayFrame::pong(99),
    ];

    for frame in cases {
        let encoded = frame.encode();
        assert_eq!(encoded.len(), RELAY_HEADER_BYTES + frame.payload.len());
        let decoded = RelayFrame::decode(&encoded).expect("decode valid frame");
        assert_eq!(decoded, frame);
    }

    // Too short
    assert!(RelayFrame::decode(&[1, 0, 0]).is_err());
    // Unknown frame type
    assert!(RelayFrame::decode(&[99, 0, 0, 0, 1, 0, 0, 0, 0]).is_err());
    // Oversized Data payload
    let mut too_big = vec![RelayFrameType::Data as u8, 0, 0, 0, 1, 0, 0, 0, 0];
    too_big.extend(vec![0u8; RELAY_CHUNK_BYTES + 1]);
    assert!(RelayFrame::decode(&too_big).is_err());
}

#[test]
fn relay_node_id_and_url_validation() {
    assert!(is_valid_relay_node_id("peer-pc"));
    assert!(is_valid_relay_node_id("dev_box_01"));
    assert!(is_valid_relay_node_id("abc"));
    assert!(!is_valid_relay_node_id("ab"));
    assert!(!is_valid_relay_node_id("self"));
    assert!(!is_valid_relay_node_id("LOCAL"));
    assert!(!is_valid_relay_node_id("hub"));
    assert!(!is_valid_relay_node_id("bad/id"));
    assert!(!is_valid_relay_node_id("bad id"));
    assert!(!is_valid_relay_node_id(&"a".repeat(65)));

    assert_eq!(validate_relay_url("   ").unwrap(), None);
    assert_eq!(
        validate_relay_url("https://tunnel.kitecode.dev/r/peer-pc/")
            .unwrap()
            .as_deref(),
        Some("https://tunnel.kitecode.dev/r/peer-pc")
    );
    assert_eq!(
        validate_relay_url("http://127.0.0.1:17420/r/peer-pc")
            .unwrap()
            .as_deref(),
        Some("http://127.0.0.1:17420/r/peer-pc")
    );
    assert_eq!(
        validate_relay_url("http://localhost:17420/r/dev_box")
            .unwrap()
            .as_deref(),
        Some("http://localhost:17420/r/dev_box")
    );

    assert!(validate_relay_url("http://tunnel.kitecode.dev/r/peer-pc").is_err());
    assert!(validate_relay_url("https://user:pass@tunnel.kitecode.dev/r/peer-pc").is_err());
    assert!(validate_relay_url("https://tunnel.kitecode.dev/r/peer-pc?x=1").is_err());
    assert!(validate_relay_url("https://tunnel.kitecode.dev/r/peer-pc#frag").is_err());
    assert!(validate_relay_url("https://tunnel.kitecode.dev/r/peer-pc/extra").is_err());
    assert!(validate_relay_url("https://tunnel.kitecode.dev/other/peer-pc").is_err());
    assert!(validate_relay_url("https://tunnel.kitecode.dev/r/self").is_err());
}

#[test]
fn relay_path_parse_and_http_head_rewrite() {
    assert_eq!(
        parse_relay_request_path("/r/peer-pc"),
        Some(("peer-pc".to_string(), "/".to_string()))
    );
    assert_eq!(
        parse_relay_request_path("/r/peer-pc/api/v1/health"),
        Some(("peer-pc".to_string(), "/api/v1/health".to_string()))
    );
    assert_eq!(parse_relay_request_path("/r/self/api/v1/health"), None);
    assert_eq!(parse_relay_request_path("/api/v1/health"), None);

    // Plain HTTP from non-loopback: Connection normalized to close, X-Forwarded-Proto stripped
    let raw_http = b"GET /r/peer-pc/api/v1/health?foo=bar HTTP/1.1\r\nHost: tunnel.kitecode.dev\r\nConnection: keep-alive\r\nX-Forwarded-Proto: https\r\n\r\n";
    let rewritten = rewrite_relay_http_head(
        raw_http,
        "peer-pc",
        Some(IpAddr::V4(Ipv4Addr::new(203, 0, 113, 10))),
    )
    .expect("rewrite plain http");
    let text = String::from_utf8(rewritten).unwrap();
    assert!(text.starts_with("GET /api/v1/health?foo=bar HTTP/1.1\r\n"));
    assert!(text.contains("Connection: close\r\n"));
    assert!(!text.contains("keep-alive"));
    assert!(!text.contains("X-Forwarded-Proto"));

    // WebSocket upgrade from loopback (Caddy): Upgrade, Connection, X-Forwarded-Proto preserved
    let raw_ws = b"GET /r/peer-pc/ws?ticket=abc HTTP/1.1\r\nHost: tunnel.kitecode.dev\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Forwarded-Proto: https\r\n\r\n";
    let rewritten_ws = rewrite_relay_http_head(
        raw_ws,
        "peer-pc",
        Some(IpAddr::V4(Ipv4Addr::new(127, 0, 0, 1))),
    )
    .expect("rewrite ws upgrade");
    let ws_text = String::from_utf8(rewritten_ws).unwrap();
    assert!(ws_text.starts_with("GET /ws?ticket=abc HTTP/1.1\r\n"));
    assert!(ws_text.contains("Upgrade: websocket\r\n"));
    assert!(ws_text.contains("Connection: Upgrade\r\n"));
    assert!(ws_text.contains("X-Forwarded-Proto: https\r\n"));
}

#[test]
fn relay_registry_prevents_hijack_and_allows_same_device_reconnect() {
    let reg = RelayRegistry::new();
    let (tx1, _rx1) = mpsc::channel(4);
    let (conn1, mut replaced1) = reg
        .register("peer-alpha", "dev-1", tx1, Arc::new(Default::default()))
        .expect("initial registration");
    assert!(reg.has_active_tunnel("peer-alpha"));

    // Different device MUST be rejected
    let (tx_evil, _rx_evil) = mpsc::channel(4);
    assert!(reg
        .register("peer-alpha", "dev-2", tx_evil, Arc::new(Default::default()))
        .is_err());

    // Same device cleanly replaces previous tunnel
    let (tx2, _rx2) = mpsc::channel(4);
    let (conn2, _replaced2) = reg
        .register("peer-alpha", "dev-1", tx2, Arc::new(Default::default()))
        .expect("reconnect by same device");
    assert_ne!(conn1, conn2);
    assert!(*replaced1.borrow_and_update());

    // Unregistering stale conn1 does not drop conn2
    reg.unregister("peer-alpha", conn1);
    assert!(reg.has_active_tunnel("peer-alpha"));
    reg.unregister("peer-alpha", conn2);
    assert!(!reg.has_active_tunnel("peer-alpha"));
}

#[tokio::test]
async fn relay_ws_hijack_returns_403_and_offline_returns_503() {
    let dir = TempDirGuard::new();
    let hub_auth = Arc::new(AuthStore::new(dir.path().join("hub-auth.json")));
    let hub_events = RemoteEventBus::new();
    let hub = start_server_with_feed_dir(
        SocketAddr::from(([127, 0, 0, 1], 0)),
        Arc::clone(&hub_auth),
        hub_events,
        None,
    )
    .await
    .expect("start hub");
    let hub_port = hub.local_addr.port();

    let node_id = format!("test-sec-{}", &Uuid::new_v4().to_string()[..8]);

    // Offline peer returns 503 JSON with relay_peer_offline
    let mut tcp = TcpStream::connect(("127.0.0.1", hub_port)).await.unwrap();
    let req = format!(
        "GET /r/{node_id}/api/v1/health HTTP/1.1\r\nHost: 127.0.0.1:{hub_port}\r\nConnection: close\r\n\r\n"
    );
    tcp.write_all(req.as_bytes()).await.unwrap();
    let mut resp = String::new();
    tcp.read_to_string(&mut resp).await.unwrap();
    assert!(resp.starts_with("HTTP/1.1 503"), "expected 503, got: {resp}");
    assert!(resp.contains("relay_peer_offline"));

    // Register first device
    let tok1 = pair_device_token(&hub_auth, "dev-owner", &["observe", "steer"]);
    let tok2 = pair_device_token(&hub_auth, "dev-other", &["observe", "steer"]);

    let mut req1 = format!("ws://127.0.0.1:{hub_port}/ws/relay?nodeId={node_id}")
        .into_client_request()
        .unwrap();
    req1.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {tok1}")).unwrap(),
    );
    let (_ws1, _) = tokio_tungstenite::connect_async(req1)
        .await
        .expect("owner tunnel connect");

    // Second device attempting hijack MUST get HTTP 403
    let mut req2 = format!("ws://127.0.0.1:{hub_port}/ws/relay?nodeId={node_id}")
        .into_client_request()
        .unwrap();
    req2.headers_mut().insert(
        "Authorization",
        HeaderValue::from_str(&format!("Bearer {tok2}")).unwrap(),
    );
    let err = tokio_tungstenite::connect_async(req2)
        .await
        .expect_err("hijack must fail");
    let err_str = err.to_string();
    assert!(
        err_str.contains("403"),
        "expected HTTP 403 for hijack, got: {err_str}"
    );

    let _ = hub.shutdown_tx.send(true);
    let _ = hub.join_handle.await;
}

#[tokio::test]
async fn relay_loopback_e2e_health_range_apk_and_ws_rpc() {
    let dir = TempDirGuard::new();
    let hub_auth = Arc::new(AuthStore::new(dir.path().join("hub-auth.json")));
    let hub_events = RemoteEventBus::new();
    let hub = start_server_with_feed_dir(
        SocketAddr::from(([127, 0, 0, 1], 0)),
        Arc::clone(&hub_auth),
        hub_events,
        None,
    )
    .await
    .expect("start hub");
    let hub_port = hub.local_addr.port();

    // Prepare 3 MiB APK fixture (> 2 MiB initial flow control window)
    let feed_dir = dir.path().join("mobile-feed");
    std::fs::create_dir_all(&feed_dir).unwrap();
    let mut apk_bytes = vec![0u8; 3 * 1024 * 1024];
    for (i, b) in apk_bytes.iter_mut().enumerate() {
        *b = ((i.wrapping_mul(31).wrapping_add(17)) % 251) as u8;
    }
    let apk_sha = sha256_hex(&apk_bytes);
    let apk_path = feed_dir.join("kite-mobile.apk");
    std::fs::write(&apk_path, &apk_bytes).unwrap();
    let manifest = json!({
        "versionName": "9.9.9",
        "versionCode": 999,
        "filename": "kite-mobile.apk",
        "sizeBytes": apk_bytes.len(),
        "sha256": apk_sha,
        "publishedAtUnixMs": 1_700_000_000_000i64,
    });
    std::fs::write(
        feed_dir.join("manifest.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let desk_auth = Arc::new(AuthStore::new(dir.path().join("desk-auth.json")));
    let desk_events = RemoteEventBus::new();
    let desktop = start_server_with_feed_dir(
        SocketAddr::from(([127, 0, 0, 1], 0)),
        Arc::clone(&desk_auth),
        desk_events,
        Some(feed_dir.clone()),
    )
    .await
    .expect("start desktop");
    let desk_port = desktop.local_addr.port();

    let hub_token = pair_device_token(&hub_auth, "desktop-tunnel", &["observe", "steer", "admin"]);
    let desktop_mobile_token = pair_device_token(&desk_auth, "mobile-e2e", &["observe", "steer"]);
    let node_id = format!("peer-e2e-{}", &Uuid::new_v4().to_string()[..8]);
    let hub_id = format!("hub-e2e-{}", &Uuid::new_v4().to_string()[..8]);
    let hub_base = format!("http://127.0.0.1:{hub_port}");

    sync_hub_relay_tunnel_inner(
        hub_id.clone(),
        "Test Hub".to_string(),
        hub_base.clone(),
        hub_token,
        hub_base.clone(),
        node_id.clone(),
        Some(desk_port),
    );

    // Wait for tunnel registration on Hub
    let mut registered = false;
    for _ in 0..50 {
        if global_relay_registry().has_active_tunnel(&node_id) {
            registered = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(registered, "relay tunnel failed to register on Hub");

    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()
        .unwrap();

    // 1. GET /r/<nodeId>/api/v1/health
    let health_resp = client
        .get(format!("{hub_base}/r/{node_id}/api/v1/health"))
        .send()
        .await
        .expect("relay health request");
    assert_eq!(health_resp.status(), 200);
    let health_json: Value = health_resp.json().await.unwrap();
    assert_eq!(health_json.get("ok").and_then(Value::as_bool), Some(true));

    // 2. GET /r/<nodeId>/api/v1/mobile/update/apk with Range crossing 1 MiB..2 MiB
    //    AND full 3 MiB download exceeding the 2 MiB initial flow control window
    let range_resp = client
        .get(format!("{hub_base}/r/{node_id}/api/v1/mobile/update/apk"))
        .bearer_auth(&desktop_mobile_token)
        .header("Range", "bytes=1048576-2097151")
        .send()
        .await
        .expect("relay apk range request");
    assert_eq!(range_resp.status(), 206);
    let range_bytes = range_resp.bytes().await.unwrap();
    assert_eq!(range_bytes.len(), 1_048_576);
    assert_eq!(
        sha256_hex(&range_bytes),
        sha256_hex(&apk_bytes[1_048_576..2_097_152])
    );

    let full_resp = client
        .get(format!("{hub_base}/r/{node_id}/api/v1/mobile/update/apk"))
        .bearer_auth(&desktop_mobile_token)
        .send()
        .await
        .expect("relay full 3 MiB apk request");
    assert_eq!(full_resp.status(), 200);
    let full_bytes = full_resp.bytes().await.unwrap();
    assert_eq!(full_bytes.len(), apk_bytes.len());
    assert_eq!(sha256_hex(&full_bytes), apk_sha);

    // 3. Full WebSocket upgrade + system.ping RPC through relay
    let ticket_resp = client
        .post(format!("{hub_base}/r/{node_id}/api/v1/ws-ticket"))
        .bearer_auth(&desktop_mobile_token)
        .send()
        .await
        .expect("relay ws-ticket request");
    assert_eq!(ticket_resp.status(), 200);
    let ticket_json: Value = ticket_resp.json().await.unwrap();
    let ticket = ticket_json
        .get("ticket")
        .and_then(Value::as_str)
        .expect("ticket");

    let ws_url = format!("ws://127.0.0.1:{hub_port}/r/{node_id}/ws?ticket={ticket}");
    let (mut ws_tx, mut ws_rx) = tokio_tungstenite::connect_async(&ws_url)
        .await
        .expect("connect relayed ws")
        .0
        .split();

    let ping_req = json!({
        "type": "req",
        "id": "relay-ping-1",
        "method": "system.ping",
        "params": {}
    });
    ws_tx
        .send(Message::Text(ping_req.to_string()))
        .await
        .expect("send relayed ping");

    let mut ping_ok = false;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while tokio::time::Instant::now() < deadline {
        let Some(Ok(msg)) = tokio::time::timeout(Duration::from_secs(2), ws_rx.next())
            .await
            .ok()
            .flatten()
        else {
            break;
        };
        if let Message::Text(text) = msg {
            if let Ok(val) = serde_json::from_str::<Value>(&text) {
                if val.get("id").and_then(Value::as_str) == Some("relay-ping-1") {
                    assert_eq!(val.get("ok").and_then(Value::as_bool), Some(true));
                    ping_ok = true;
                    break;
                }
            }
        }
    }
    assert!(ping_ok, "expected system.ping ok:true through relay WS");

    let _ = ws_tx.close().await;
    stop_hub_relay_tunnel(&hub_id);
    let _ = desktop.shutdown_tx.send(true);
    let _ = desktop.join_handle.await;
    let _ = hub.shutdown_tx.send(true);
    let _ = hub.join_handle.await;
}
