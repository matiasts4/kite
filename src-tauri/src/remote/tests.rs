use super::auth::{
    constant_time_eq, parse_tailscale_ipv4_from_text, sha256_hex, AuthStore, PairError,
    DEFAULT_REMOTE_PORT,
};
use super::events::RemoteEventBus;
use super::server::{start_server, start_server_with_feed_dir, ServerHandle};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::http::header::{HeaderValue, AUTHORIZATION};
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::{Error as WsError, Message};
use uuid::Uuid;

struct TempDirGuard(PathBuf);
impl TempDirGuard {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("kite-remote-test-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }
    fn config_path(&self) -> PathBuf {
        self.0.join("remote-gateway.json")
    }
}
impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

struct RemoveThreadGuard(Option<String>);
impl Drop for RemoveThreadGuard {
    fn drop(&mut self) {
        if let Some(tid) = self.0.take() {
            crate::chat::remove_thread(&tid);
        }
    }
}

struct ServerGuard(Option<ServerHandle>);
impl Drop for ServerGuard {
    fn drop(&mut self) {
        if let Some(h) = self.0.take() {
            let _ = h.shutdown_tx.send(true);
            h.join_handle.abort();
        }
    }
}

async fn spawn_test_gateway(dir: &TempDirGuard) -> (Arc<AuthStore>, Arc<RemoteEventBus>, SocketAddr, ServerGuard) {
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let events = RemoteEventBus::new();
    let handle = start_server_with_feed_dir(
        SocketAddr::from(([127, 0, 0, 1], 0)),
        Arc::clone(&auth),
        Arc::clone(&events),
        Some(dir.0.join("mobile-updates")),
    )
    .await
    .expect("start loopback remote server");
    let addr = handle.local_addr;
    (auth, events, addr, ServerGuard(Some(handle)))
}

#[test]
fn config_persistence_and_validation_isolated() {
    let dir = TempDirGuard::new();
    let cfg_path = dir.config_path();

    let store = AuthStore::new(cfg_path.clone());
    let initial = store.config_snapshot();
    assert!(!initial.enabled);
    assert_eq!(initial.port, DEFAULT_REMOTE_PORT);
    assert_eq!(initial.bind_mode, "loopback");
    assert!(!initial.auto_start);

    assert!(store.configure(None, Some(0), None, None).is_err());
    assert!(store.configure(None, None, Some("wan".into()), None).is_err());

    let updated = store
        .configure(Some(true), Some(18420), Some("loopback".into()), Some(true))
        .expect("configure valid");
    assert!(updated.enabled);
    assert_eq!(updated.port, 18420);
    assert_eq!(updated.bind_mode, "loopback");
    assert!(updated.auto_start);

    let reloaded = AuthStore::new(cfg_path);
    let snap = reloaded.config_snapshot();
    assert!(snap.enabled);
    assert_eq!(snap.port, 18420);
    assert_eq!(snap.bind_mode, "loopback");
    assert!(snap.auto_start);
}

#[test]
fn pairing_code_ttl_single_use_and_uri() {
    let dir = TempDirGuard::new();
    let store = AuthStore::new(dir.config_path());
    store.configure(Some(true), Some(17420), Some("loopback".into()), None).unwrap();
    assert_eq!(super::auth::detect_candidate_hosts("loopback"), vec!["127.0.0.1".to_string()]);

    let pairing = store.create_pairing(Some(17420)).expect("create pairing");
    assert_eq!(pairing.code.len(), 6);
    assert!(pairing.code.chars().all(|c| c.is_ascii_digit()));
    assert_eq!(pairing.secret.len(), 32);
    assert!(pairing.secret.chars().all(|c| c.is_ascii_hexdigit()));
    assert!(pairing.uri.starts_with("kite-remote://pair?v=1&host="));
    assert!(pairing.uri.contains("&port=17420&hosts="));
    assert!(pairing.uri.contains(&format!("&code={}", pairing.code)));
    assert!(pairing.uri.contains(&format!("&secret={}", pairing.secret)));
    assert!(store.has_active_pairing());

    let err_bad = store
        .verify_and_consume_pairing("000000", &pairing.secret, "Pixel 9", "android")
        .unwrap_err();
    assert!(matches!(err_bad, PairError::Unauthorized(_)));

    let (device, token) = store
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .expect("pair success");
    assert_eq!(device.name, "Pixel 9");
    assert_eq!(device.platform, "android");
    assert_eq!(token.len(), 64);
    assert!(!store.has_active_pairing());

    let reuse = store
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap_err();
    assert!(matches!(reuse, PairError::Gone(_)));

    let pairing2 = store.create_pairing(Some(17420)).unwrap();
    store.expire_active_pairing_for_test();
    assert!(!store.has_active_pairing());
    let expired = store
        .verify_and_consume_pairing(&pairing2.code, &pairing2.secret, "iPhone", "ios")
        .unwrap_err();
    assert!(matches!(expired, PairError::Gone(_)));
}

#[test]
fn constant_time_token_verification_and_revocation() {
    let dir = TempDirGuard::new();
    let cfg_path = dir.config_path();
    let store = AuthStore::new(cfg_path.clone());
    let pairing = store.create_pairing(Some(17420)).unwrap();
    let (device, token) = store
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Galaxy S25", "android")
        .unwrap();

    assert!(constant_time_eq(b"abc123", b"abc123"));
    assert!(!constant_time_eq(b"abc123", b"abc124"));
    assert!(!constant_time_eq(b"abc", b"abcd"));

    let raw_disk = std::fs::read_to_string(&cfg_path).unwrap();
    assert!(!raw_disk.contains(&token), "raw token must never be stored on disk");
    assert!(raw_disk.contains(&sha256_hex(token.as_bytes())));

    assert!(store.verify_device_token(&token).is_some());
    assert!(store.verify_device_token("wrong-token").is_none());
    assert!(store.verify_device_token("").is_none());

    assert!(store.revoke_device(&device.id).expect("revoke"));
    assert!(store.verify_device_token(&token).is_none());
    assert!(store.list_devices().is_empty());
}

#[test]
fn tailscale_cgnat_ipconfig_parser() {
    let sample = r#"
Adaptador de Ethernet Ethernet:
   Dirección IPv4. . . . . . . . . . . . . . : 192.168.1.44(Preferido)
Adaptador desconocido Tailscale:
   IPv4 Address. . . . . . . . . . . : 100.88.14.22(Preferred)
   IPv4 Address. . . . . . . . . . . : 100.63.1.2
   IPv4 Address. . . . . . . . . . . : 100.128.0.1
   IPv4 Address. . . . . . . . . . . : 100.127.255.10
"#;
    let found = parse_tailscale_ipv4_from_text(sample);
    assert_eq!(found, vec!["100.88.14.22", "100.127.255.10"]);
}

#[tokio::test]
async fn argos_turn_registry_resolves_and_cancels() {
    let bus = RemoteEventBus::new();
    let rx = bus.register_argos_turn("req-1".into());
    assert!(bus.resolve_argos_turn("req-1", json!({ "reply": "Listo" })));
    let val = rx.await.unwrap();
    assert_eq!(val["reply"], "Listo");
    assert!(!bus.resolve_argos_turn("req-1", json!({})));

    let rx2 = bus.register_argos_turn("req-2".into());
    bus.cancel_argos_turn("req-2");
    assert!(rx2.await.is_err());
}

#[tokio::test]
async fn http_health_pair_errors_and_cors() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    let health = client.get(format!("{base}/api/v1/health")).send().await.unwrap();
    assert_eq!(health.status(), reqwest::StatusCode::OK);
    assert!(health.headers().get("access-control-allow-origin").is_none());
    let hjson: Value = health.json().await.unwrap();
    assert_eq!(hjson["ok"], true);
    assert_eq!(hjson["protocol"], "kite-remote/v1");
    assert_eq!(hjson["pairingActive"], false);

    let preflight = client
        .request(reqwest::Method::OPTIONS, format!("{base}/api/v1/pair"))
        .header("Origin", "http://127.0.0.1:5173")
        .send()
        .await
        .unwrap();
    assert_eq!(preflight.status(), reqwest::StatusCode::NO_CONTENT);
    assert_eq!(
        preflight.headers().get("access-control-allow-origin").unwrap(),
        "http://127.0.0.1:5173"
    );

    let no_session = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": "123456", "secret": "abc", "deviceName": "Phone", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(no_session.status(), reqwest::StatusCode::GONE);

    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let bad_req = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": pairing.code, "secret": pairing.secret, "deviceName": "", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(bad_req.status(), reqwest::StatusCode::BAD_REQUEST);

    let bad_code = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": "999999", "secret": pairing.secret, "deviceName": "Pixel", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(bad_code.status(), reqwest::StatusCode::UNAUTHORIZED);

    let oversized = "x".repeat(70 * 1024);
    let too_big = client.post(format!("{base}/api/v1/pair")).body(oversized).send().await.unwrap();
    assert_eq!(too_big.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

    let ok_pair = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": pairing.code, "secret": pairing.secret, "deviceName": "Pixel 9", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(ok_pair.status(), reqwest::StatusCode::OK);
    let pjson: Value = ok_pair.json().await.unwrap();
    assert_eq!(pjson["protocol"], "kite-remote/v1");
    assert_eq!(pjson["wsPath"], "/ws");
    let tok = pjson["deviceToken"].as_str().unwrap().to_string();
    assert!(!tok.is_empty());

    let sess_unauth = client.get(format!("{base}/api/v1/session")).send().await.unwrap();
    assert_eq!(sess_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);
    let sess_ok = client
        .get(format!("{base}/api/v1/session"))
        .bearer_auth(&tok)
        .send()
        .await
        .unwrap();
    assert_eq!(sess_ok.status(), reqwest::StatusCode::OK);
    let sjson: Value = sess_ok.json().await.unwrap();
    assert_eq!(sjson["ok"], true);

    let reused = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": pairing.code, "secret": pairing.secret, "deviceName": "Pixel 9", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(reused.status(), reqwest::StatusCode::GONE);

    let pairing2 = auth.create_pairing(Some(addr.port())).unwrap();
    auth.expire_active_pairing_for_test();
    let expired = client.post(format!("{base}/api/v1/pair"))
        .json(&json!({ "code": pairing2.code, "secret": pairing2.secret, "deviceName": "Pixel 9", "platform": "android" }))
        .send().await.unwrap();
    assert_eq!(expired.status(), reqwest::StatusCode::GONE);
}

#[tokio::test]
async fn ws_rejects_unauthorized_with_401() {
    let dir = TempDirGuard::new();
    let (_auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;

    for url in [format!("ws://{addr}/ws"), format!("ws://{addr}/ws?token=invalid-token")] {
        let err = tokio_tungstenite::connect_async(url).await.unwrap_err();
        match err {
            WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
            other => panic!("expected HTTP 401 error, got {other:?}"),
        }
    }
}

async fn connect_ws_bearer(
    addr: SocketAddr,
    token: &str,
) -> Result<
    (
        tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>,
        tokio_tungstenite::tungstenite::http::Response<Option<Vec<u8>>>,
    ),
    WsError,
> {
    let mut req = format!("ws://{addr}/ws")
        .into_client_request()
        .expect("ws request");
    req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).expect("bearer header"),
    );
    tokio_tungstenite::connect_async(req).await
}

async fn ws_rpc_call(
    ws_tx: &mut futures_util::stream::SplitSink<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>, Message>,
    ws_rx: &mut futures_util::stream::SplitStream<tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>>,
    id: &str,
    method: &str,
    params: Value,
) -> Value {
    ws_tx
        .send(Message::Text(json!({ "type": "req", "id": id, "method": method, "params": params }).to_string()))
        .await
        .expect("send req");
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        let next = tokio::time::timeout_at(deadline, ws_rx.next())
            .await
            .expect("rpc timeout")
            .expect("ws stream open")
            .expect("ws message");
        if let Message::Text(txt) = next {
            let v: Value = serde_json::from_str(&txt).unwrap();
            if v.get("type").and_then(Value::as_str) == Some("res")
                && v.get("id").and_then(Value::as_str) == Some(id)
            {
                return v;
            }
        }
    }
}

#[tokio::test]
async fn ws_rpc_end_to_end_revocation_and_clean_shutdown() {
    let dir = TempDirGuard::new();
    let (auth, events, addr, mut srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Android Test", "android")
        .unwrap();

    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    let (ws, _) = tokio_tungstenite::connect_async(req).await.expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let ping = ws_rpc_call(&mut ws_tx, &mut ws_rx, "r1", "system.ping", json!({})).await;
    assert_eq!(ping["ok"], true);
    assert!(ping["result"]["connectedClients"].as_u64().unwrap() >= 1);

    let boot = ws_rpc_call(&mut ws_tx, &mut ws_rx, "r2", "system.bootstrap", json!({})).await;
    assert_eq!(boot["ok"], true);
    assert_eq!(boot["result"]["protocol"], "kite-remote/v1");
    assert!(boot["result"]["voiceCapabilities"].is_object());
    assert!(boot["result"]["candidateUrls"].as_array().is_some_and(|a| !a.is_empty()));

    let created = ws_rpc_call(&mut ws_tx, &mut ws_rx, "r3", "thread.create", json!({ "kind": "general" })).await;
    assert_eq!(created["ok"], true);
    let tid = created["result"]["id"].as_str().unwrap().to_string();
    let _cleanup = RemoveThreadGuard(Some(tid.clone()));

    let listed = ws_rpc_call(&mut ws_tx, &mut ws_rx, "r4", "thread.list", json!({})).await;
    assert_eq!(listed["ok"], true);
    let found = listed["result"]["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .any(|s| s.get("id").and_then(Value::as_str) == Some(tid.as_str()));
    assert!(found, "created thread should appear in thread.list");

    let bad_voice = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "r5",
        "voice.transcribe",
        json!({ "audioBase64": "not!valid!b64" }),
    )
    .await;
    assert_eq!(bad_voice["ok"], false);
    assert_eq!(bad_voice["error"]["code"], "invalid_params");

    let empty_voice = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "r6",
        "voice.transcribe",
        json!({ "audioBase64": "" }),
    )
    .await;
    assert_eq!(empty_voice["ok"], false);
    assert_eq!(empty_voice["error"]["code"], "invalid_params");

    let no_gui_argos = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "r7",
        "voice.argos.turn",
        json!({ "transcript": "hola" }),
    )
    .await;
    assert_eq!(no_gui_argos["ok"], false);
    assert_eq!(no_gui_argos["error"]["code"], "argos_unavailable");

    // Revoking device disconnects live WS immediately and blocks reconnect.
    assert!(auth.revoke_device(&device.id).unwrap());
    events.disconnect_device(&device.id);

    let closed_cleanly = tokio::time::timeout(Duration::from_secs(3), async {
        while let Some(msg) = ws_rx.next().await {
            if matches!(msg, Ok(Message::Close(_)) | Err(_)) {
                return true;
            }
        }
        true
    })
    .await
    .unwrap_or(false);
    assert!(closed_cleanly, "revoked WS should disconnect immediately");

    let err_after_revoke = connect_ws_bearer(addr, &token)
        .await
        .unwrap_err();
    match err_after_revoke {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 after revocation, got {other:?}"),
    }

    // Clean shutdown exits server task promptly.
    let handle = srv.0.take().unwrap();
    let _ = handle.shutdown_tx.send(true);
    tokio::time::timeout(Duration::from_secs(3), handle.join_handle)
        .await
        .expect("server join within timeout")
        .expect("server exited cleanly");
}

#[test]
fn normalize_subagent_runs_flattens_wrapped_entries() {
    let wrapped = json!({
        "ok": true,
        "runs": [
            {
                "run": {
                    "subagentId": "sub-1",
                    "role": "Researcher",
                    "status": "running",
                    "items": []
                },
                "threadId": "thr-parent-1",
                "threadTitle": "Main Thread",
                "workspaceId": "ws-1"
            }
        ]
    });
    let flat = super::rpc::normalize_subagent_snapshot_runs(wrapped, None);
    let runs = flat["runs"].as_array().unwrap();
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0]["subagentId"], "sub-1");
    assert_eq!(runs[0]["parentThreadId"], "thr-parent-1");
    assert_eq!(runs[0]["workspaceId"], "ws-1");
}

#[test]
fn readonly_snapshot_does_not_mutate_delivered_through() {
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use std::collections::HashMap;

    let run_id = format!("run-ro-{}", Uuid::new_v4());
    {
        let mut live = live_turns().lock().unwrap();
        live.runs.insert(
            run_id.clone(),
            TurnRun {
                revision: "rev1".to_string(),
                events: vec![
                    json!({ "sequence": 1, "kind": "status", "status": "running" }),
                    json!({ "sequence": 2, "kind": "delta", "itemId": "a1", "text": "hola" }),
                ],
                next_sequence: 2,
                assistant_id: "a1".to_string(),
                assistant_text: "hola".to_string(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: 1000,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    let (events, next_seq, has_more, finished, resync) =
        super::events::snapshot_turn_updates_readonly(&run_id, 0);
    assert_eq!(events.len(), 2);
    assert_eq!(next_seq, 2);
    assert!(!has_more);
    assert!(!finished);
    assert!(!resync);

    {
        let mut live = live_turns().lock().unwrap();
        let delivered = live.runs.get(&run_id).unwrap().delivered_through;
        assert_eq!(delivered, 0, "remote snapshot must never advance Desktop delivered_through");
        live.runs.remove(&run_id);
    }
}

static REMOTE_ENV_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

struct EnvVarRestore {
    key: &'static str,
    prev: Option<std::ffi::OsString>,
}

impl EnvVarRestore {
    fn set(key: &'static str, value: &std::ffi::OsStr) -> Self {
        let prev = std::env::var_os(key);
        std::env::set_var(key, value);
        Self { key, prev }
    }

    fn clear(key: &'static str) -> Self {
        let prev = std::env::var_os(key);
        std::env::remove_var(key);
        Self { key, prev }
    }
}

impl Drop for EnvVarRestore {
    fn drop(&mut self) {
        match &self.prev {
            Some(v) => std::env::set_var(self.key, v),
            None => std::env::remove_var(self.key),
        }
    }
}

#[test]
fn mobile_update_manifest_safety_and_traversal_rejection() {
    use super::mobile_update::{
        check_mobile_update_in, is_safe_apk_filename, manifest_to_wire_json,
        read_latest_manifest_in, status_json_in, MobileUpdateManifest,
    };

    assert!(is_safe_apk_filename("kite-mobile-1.0.5.apk"));
    assert!(is_safe_apk_filename("KiteMobile.APK"));
    for unsafe_name in [
        "",
        ".apk",
        ".hidden.apk",
        "../evil.apk",
        "..\\evil.apk",
        "dir/app.apk",
        "dir\\app.apk",
        "foo..bar.apk",
        "app.zip",
        "app.apk ",
        " app.apk",
        "C:app.apk",
        "bad\"name.apk",
    ] {
        assert!(!is_safe_apk_filename(unsafe_name), "expected unsafe filename rejected: {unsafe_name:?}");
    }

    let dir = TempDirGuard::new();
    let outside_apk = dir.0.join("outside.apk");
    std::fs::write(&outside_apk, b"outside-apk-bytes").unwrap();
    let feed_dir = dir.0.join("feed");
    std::fs::create_dir_all(&feed_dir).unwrap();

    // Missing manifest -> None
    assert!(read_latest_manifest_in(&feed_dir).is_none());

    // Traversal attempt in manifest -> rejected
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "1.0.5",
            "versionCode": 5,
            "filename": "../outside.apk",
            "sha256": "deadbeef",
            "sizeBytes": 17
        })
        .to_string(),
    )
    .unwrap();
    assert!(read_latest_manifest_in(&feed_dir).is_none());

    // Non-existent APK file -> rejected
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "1.0.5",
            "versionCode": 5,
            "filename": "missing.apk",
            "sha256": "deadbeef",
            "sizeBytes": 17
        })
        .to_string(),
    )
    .unwrap();
    assert!(read_latest_manifest_in(&feed_dir).is_none());

    // Valid manifest + APK file -> accepted
    let apk_bytes = b"valid-apk-payload";
    std::fs::write(feed_dir.join("kite-mobile-1.0.5.apk"), apk_bytes).unwrap();
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "1.0.5",
            "versionCode": 5,
            "filename": "kite-mobile-1.0.5.apk",
            "sha256": sha256_hex(apk_bytes),
            "sizeBytes": apk_bytes.len(),
            "releaseNotes": "OTA fixes",
            "publishedAtUnixMs": 1791770000000i64
        })
        .to_string(),
    )
    .unwrap();

    let (parsed, path) = read_latest_manifest_in(&feed_dir).expect("valid manifest");
    assert_eq!(parsed.version_name, "1.0.5");
    assert_eq!(parsed.version_code, 5);
    assert_eq!(path, feed_dir.join("kite-mobile-1.0.5.apk"));

    let wire = manifest_to_wire_json(&parsed);
    assert_eq!(wire["downloadPath"], "/api/v1/mobile/update/apk");
    assert_eq!(wire["releaseNotes"], "OTA fixes");

    let newer = check_mobile_update_in(&feed_dir, Some(4));
    assert_eq!(newer["available"], true);
    assert_eq!(newer["updateAvailable"], true);
    assert_eq!(newer["currentVersionCode"], 4);
    assert_eq!(newer["manifest"]["versionCode"], 5);
    assert_eq!(newer["latest"]["versionCode"], 5);

    let same = check_mobile_update_in(&feed_dir, Some(5));
    assert_eq!(same["available"], true);
    assert_eq!(same["updateAvailable"], false);

    let status = status_json_in(&feed_dir);
    assert_eq!(status["available"], true);
    assert_eq!(status["versionName"], "1.0.5");
    assert_eq!(status["versionCode"], 5);

    let _dummy = MobileUpdateManifest {
        version_name: "1.0.0".into(),
        version_code: 1,
        filename: "app.apk".into(),
        sha256: "abc".into(),
        size_bytes: 1,
        release_notes: None,
        published_at_unix_ms: None,
    };
}

#[tokio::test]
async fn http_mobile_update_auth_streaming_and_rpc() {
    let _env_lock = REMOTE_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = TempDirGuard::new();
    let feed_dir = dir.0.join("mobile-feed");
    std::fs::create_dir_all(&feed_dir).unwrap();
    let _feed_env = EnvVarRestore::set("KITE_MOBILE_UPDATE_DIR", feed_dir.as_os_str());
    let _xi_env1 = EnvVarRestore::clear("ELEVENLABS_API_KEY");
    let _xi_env2 = EnvVarRestore::clear("XI_API_KEY");

    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    // Auth checks
    let unauth_meta = client.get(format!("{base}/api/v1/mobile/update")).send().await.unwrap();
    assert_eq!(unauth_meta.status(), reqwest::StatusCode::UNAUTHORIZED);
    let bad_meta = client
        .get(format!("{base}/api/v1/mobile/update?token=wrong"))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_meta.status(), reqwest::StatusCode::UNAUTHORIZED);
    let unauth_apk = client.get(format!("{base}/api/v1/mobile/update/apk")).send().await.unwrap();
    assert_eq!(unauth_apk.status(), reqwest::StatusCode::UNAUTHORIZED);

    // Empty feed -> available=false, APK -> 404
    let empty_meta = client
        .get(format!("{base}/api/v1/mobile/update?currentVersionCode=2"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(empty_meta.status(), reqwest::StatusCode::OK);
    let empty_json: Value = empty_meta.json().await.unwrap();
    assert_eq!(empty_json["available"], false);
    assert_eq!(empty_json["updateAvailable"], false);

    let missing_apk = client
        .get(format!("{base}/api/v1/mobile/update/apk"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(missing_apk.status(), reqwest::StatusCode::NOT_FOUND);

    // Multi-chunk APK (> 130 KiB to exercise 64 KiB streaming loop)
    let apk_payload: Vec<u8> = (0..(132 * 1024 + 17)).map(|i| (i % 251) as u8).collect();
    let apk_sha = sha256_hex(&apk_payload);
    let apk_name = "kite-mobile-1.2.0.apk";
    std::fs::write(feed_dir.join(apk_name), &apk_payload).unwrap();
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "1.2.0",
            "versionCode": 12,
            "filename": apk_name,
            "sha256": apk_sha,
            "sizeBytes": apk_payload.len(),
            "releaseNotes": "Streaming test build",
            "publishedAtUnixMs": 1791770100000i64
        })
        .to_string(),
    )
    .unwrap();

    // Update metadata check (newer)
    let update_resp = client
        .get(format!("{base}/api/v1/mobile/update?currentVersionCode=10"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(update_resp.status(), reqwest::StatusCode::OK);
    let ujson: Value = update_resp.json().await.unwrap();
    assert_eq!(ujson["available"], true);
    assert_eq!(ujson["updateAvailable"], true);
    assert_eq!(ujson["currentVersionCode"], 10);
    assert_eq!(ujson["manifest"]["versionCode"], 12);
    assert_eq!(ujson["latest"]["sha256"], apk_sha);

    // Query token auth must be rejected; Bearer auth + up-to-date check succeeds.
    let rejected_query = client
        .get(format!("{base}/api/v1/mobile/update?token={token}&currentVersionCode=12"))
        .send()
        .await
        .unwrap();
    assert_eq!(rejected_query.status(), reqwest::StatusCode::UNAUTHORIZED);

    let uptodate_resp = client
        .get(format!("{base}/api/v1/mobile/update?currentVersionCode=12"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(uptodate_resp.status(), reqwest::StatusCode::OK);
    let utjson: Value = uptodate_resp.json().await.unwrap();
    assert_eq!(utjson["available"], true);
    assert_eq!(utjson["updateAvailable"], false);

    // Stream APK with Bearer auth and verify headers + exact byte contents
    let apk_resp = client
        .get(format!("{base}/api/v1/mobile/update/apk"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(apk_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(
        apk_resp.headers().get("content-type").unwrap(),
        "application/vnd.android.package-archive"
    );
    assert_eq!(
        apk_resp.headers().get("content-length").unwrap().to_str().unwrap(),
        apk_payload.len().to_string()
    );
    assert_eq!(
        apk_resp.headers().get("content-disposition").unwrap(),
        "attachment; filename=\"kite-mobile-1.2.0.apk\""
    );
    assert_eq!(apk_resp.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);
    assert_eq!(apk_resp.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        apk_resp.headers().get("etag").unwrap().to_str().unwrap(),
        format!("\"{apk_sha}\"")
    );
    assert_eq!(apk_resp.headers().get("cache-control").unwrap(), "no-store");
    assert!(apk_resp.headers().get("access-control-allow-origin").is_none());
    let downloaded = apk_resp.bytes().await.unwrap();
    assert_eq!(downloaded.as_ref(), apk_payload.as_slice());

    // WS RPCs: mobile.update.check, system.bootstrap, voice.tts, voice.transcribe validation
    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let rpc_check = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "m1",
        "mobile.update.check",
        json!({ "currentVersionCode": 10 }),
    )
    .await;
    assert_eq!(rpc_check["ok"], true);
    assert_eq!(rpc_check["result"]["available"], true);
    assert_eq!(rpc_check["result"]["updateAvailable"], true);
    assert_eq!(rpc_check["result"]["manifest"]["filename"], apk_name);

    let rpc_bad = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "m2",
        "mobile.update.check",
        json!({ "currentVersionCode": "bad" }),
    )
    .await;
    assert_eq!(rpc_bad["ok"], false);
    assert_eq!(rpc_bad["error"]["code"], "invalid_params");

    let rpc_unknown = ws_rpc_call(&mut ws_tx, &mut ws_rx, "m3", "mobile.nope", json!({})).await;
    assert_eq!(rpc_unknown["ok"], false);
    assert_eq!(rpc_unknown["error"]["code"], "method_not_found");

    let boot = ws_rpc_call(&mut ws_tx, &mut ws_rx, "b1", "system.bootstrap", json!({})).await;
    assert_eq!(boot["ok"], true);
    assert_eq!(boot["result"]["mobileUpdate"]["versionCode"], 12);
    let vc = &boot["result"]["voiceCapabilities"];
    assert!(vc.get("cloudSttConfigured").is_some());
    assert!(vc.get("grokSttConfigured").is_some());
    assert!(vc.get("openaiSttConfigured").is_some());
    assert!(vc.get("offlineSttReady").is_some());
    assert!(vc.get("elevenLabsTtsConfigured").is_some());
    assert!(vc.get("realtimeConfigured").is_some());
    assert!(vc.get("realtimeProviders").is_some());
    assert_eq!(vc["defaultSttProvider"], "auto");
    assert!(vc["defaultTtsProvider"].is_string());
    assert!(vc["elevenLabsVoiceId"].is_string());
    assert!(vc["elevenLabsModel"].is_string());
    assert_eq!(vc["sttProviders"], json!(["auto", "grok", "openai", "offline"]));
    assert_eq!(vc["ttsProviders"], json!(["auto", "elevenlabs", "device"]));

    // voice.tts validation & device fallback
    let tts_missing_text = ws_rpc_call(&mut ws_tx, &mut ws_rx, "t1", "voice.tts", json!({})).await;
    assert_eq!(tts_missing_text["ok"], false);
    assert_eq!(tts_missing_text["error"]["code"], "invalid_params");

    let tts_bad_provider = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "t2",
        "voice.tts",
        json!({ "text": "Hola", "ttsProvider": "unknown" }),
    )
    .await;
    assert_eq!(tts_bad_provider["ok"], false);
    assert_eq!(tts_bad_provider["error"]["code"], "invalid_params");

    let tts_device = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "t3",
        "voice.tts",
        json!({ "text": "Hola", "ttsProvider": "device" }),
    )
    .await;
    assert_eq!(tts_device["ok"], true);
    assert_eq!(tts_device["result"]["provider"], "device");
    assert_eq!(tts_device["result"]["mimeType"], "text/plain");
    assert_eq!(tts_device["result"]["audioBase64"], "");

    if crate::credentials::resolve_provider_key("elevenlabs").is_none() {
        let tts_unavail = ws_rpc_call(
            &mut ws_tx,
            &mut ws_rx,
            "t4",
            "voice.tts",
            json!({ "text": "Hola", "ttsProvider": "elevenlabs" }),
        )
        .await;
        assert_eq!(tts_unavail["ok"], false);
        assert_eq!(tts_unavail["error"]["code"], "tts_unavailable");
    }

    let bad_stt_provider = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "s1",
        "voice.transcribe",
        json!({ "audioBase64": "AQID", "sttProvider": "invalid_provider" }),
    )
    .await;
    assert_eq!(bad_stt_provider["ok"], false);
    assert_eq!(bad_stt_provider["error"]["code"], "invalid_params");
}

#[test]
fn desktop_voice_settings_parsing_defaults_and_overrides() {
    use super::voice::{
        grok_stt_endpoints, normalize_stt_provider, normalize_tts_provider, DesktopVoiceSettings,
    };

    let def = DesktopVoiceSettings::from_json_str("{}");
    assert_eq!(def.grok_base_url, "https://api.x.ai/v1");
    assert_eq!(def.grok_model, "grok-voice-transcribe-2.0");
    assert_eq!(def.effective_grok_model(), "grok-voice-transcribe-2.0");
    assert_eq!(def.offline_stt_engine, None);
    assert_eq!(def.tts_engine, "auto");
    assert_eq!(def.default_tts_provider(), "auto");
    assert_eq!(def.elevenlabs_voice_id, "21m00Tcm4TlvDq8ikWAM");
    assert_eq!(def.elevenlabs_model, "eleven_v4_turbo");
    assert!((def.elevenlabs_stability - 0.5).abs() < 1e-6);
    assert!((def.elevenlabs_similarity - 0.8).abs() < 1e-6);

    let malformed = DesktopVoiceSettings::from_json_str("not-json");
    assert_eq!(malformed, def);

    let custom = DesktopVoiceSettings::from_json_str(
        &json!({
            "grokTranscriptionBaseUrl": "https://proxy.example/v1",
            "grokTranscriptionModel": "grok-stt-custom",
            "offlineSttEngine": "whisper",
            "ttsEngine": "web",
            "elevenlabsVoiceId": "customVoice123",
            "elevenlabsModel": "eleven_multilingual_v2",
            "elevenlabsStability": 1.4,
            "elevenlabsSimilarity": -0.2
        })
        .to_string(),
    );
    assert_eq!(custom.grok_base_url, "https://proxy.example/v1");
    assert_eq!(custom.grok_model, "grok-stt-custom");
    assert_eq!(custom.effective_grok_model(), "grok-stt-custom");
    assert_eq!(custom.offline_stt_engine.as_deref(), Some("whisper"));
    assert_eq!(custom.tts_engine, "web");
    assert_eq!(custom.default_tts_provider(), "device");
    assert_eq!(custom.elevenlabs_voice_id, "customVoice123");
    assert_eq!(custom.elevenlabs_model, "eleven_multilingual_v2");
    assert!((custom.elevenlabs_stability - 1.0).abs() < 1e-6);
    assert!((custom.elevenlabs_similarity - 0.0).abs() < 1e-6);

    let legacy_xai = DesktopVoiceSettings::from_json_str(
        &json!({
            "grokBaseUrl": "https://api.x.ai/v1",
            "grokTranscriptionModel": "whisper-large-v3"
        })
        .to_string(),
    );
    assert_eq!(legacy_xai.grok_base_url, "https://api.x.ai/v1");
    assert_eq!(legacy_xai.effective_grok_model(), "grok-voice-transcribe-2.0");

    let groq_custom = DesktopVoiceSettings::from_json_str(
        &json!({
            "grokTranscriptionBaseUrl": "https://api.groq.com/openai/v1",
            "grokTranscriptionModel": "whisper-large-v3"
        })
        .to_string(),
    );
    assert_eq!(groq_custom.effective_grok_model(), "whisper-large-v3");

    assert_eq!(
        grok_stt_endpoints("https://api.x.ai/v1/"),
        (
            "https://api.x.ai/v1/stt".to_string(),
            Some("https://api.x.ai/v1/audio/transcriptions".to_string())
        )
    );
    assert_eq!(
        grok_stt_endpoints("https://api.x.ai/v1/audio/transcriptions"),
        (
            "https://api.x.ai/v1/audio/transcriptions".to_string(),
            None
        )
    );
    assert_eq!(
        grok_stt_endpoints("https://api.groq.com/openai/v1"),
        (
            "https://api.groq.com/openai/v1/audio/transcriptions".to_string(),
            None
        )
    );

    let eleven = DesktopVoiceSettings::from_json_str(r#"{"ttsEngine":"elevenlabs"}"#);
    assert_eq!(eleven.default_tts_provider(), "elevenlabs");

    assert_eq!(normalize_stt_provider(None).unwrap(), "auto");
    assert_eq!(normalize_stt_provider(Some("GROK")).unwrap(), "grok");
    assert_eq!(normalize_stt_provider(Some("openai")).unwrap(), "openai");
    assert_eq!(normalize_stt_provider(Some("offline")).unwrap(), "offline");
    assert!(normalize_stt_provider(Some("other")).is_err());

    assert_eq!(normalize_tts_provider(None).unwrap(), "auto");
    assert_eq!(normalize_tts_provider(Some("elevenlabs")).unwrap(), "elevenlabs");
    assert_eq!(normalize_tts_provider(Some("device")).unwrap(), "device");
    assert!(normalize_tts_provider(Some("web")).is_err());
}

#[tokio::test]
async fn voice_stt_streaming_rpc_lifecycle_and_validation() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // 1. Reject invalid sttProvider and out-of-range / non-numeric sampleRate.
    let bad_provider = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-1",
        "voice.stt.start",
        json!({ "sttProvider": "bogus_provider" }),
    )
    .await;
    assert_eq!(bad_provider["ok"], false);
    assert_eq!(bad_provider["error"]["code"], "invalid_params");

    for bad_rate in [json!(4000), json!(96000), json!(-16000), json!("16000")] {
        let bad_rate_res = ws_rpc_call(
            &mut ws_tx,
            &mut ws_rx,
            "stt-rate",
            "voice.stt.start",
            json!({ "sampleRate": bad_rate }),
        )
        .await;
        assert_eq!(bad_rate_res["ok"], false);
        assert_eq!(bad_rate_res["error"]["code"], "invalid_params");
    }

    // 2. Start valid session -> chunk rejects unknown sessionId and odd-length PCM.
    let started = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-2",
        "voice.stt.start",
        json!({ "sttProvider": "offline", "sampleRate": 16000, "language": "es-ES" }),
    )
    .await;
    assert_eq!(started["ok"], true);
    let session_id = started["result"]["sessionId"].as_str().unwrap().to_string();
    assert!(!session_id.is_empty());
    assert_eq!(started["result"]["streaming"], false);
    assert_eq!(started["result"]["provider"], "offline");
    assert_eq!(started["result"]["sampleRate"], 16000);

    let unknown_chunk = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-3",
        "voice.stt.chunk",
        json!({ "sessionId": "missing-session", "pcm16Base64": "AQIDBA==" }),
    )
    .await;
    assert_eq!(unknown_chunk["ok"], false);
    assert_eq!(unknown_chunk["error"]["code"], "session_not_found");

    // "AQID" decodes to 3 bytes (odd length, invalid for 16-bit PCM).
    let odd_chunk = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-4",
        "voice.stt.chunk",
        json!({ "sessionId": session_id, "pcm16Base64": "AQID" }),
    )
    .await;
    assert_eq!(odd_chunk["ok"], false);
    assert_eq!(odd_chunk["error"]["code"], "invalid_params");

    // 3. Valid even PCM16LE chunk -> stop with cancel: true returns { ok: true, cancelled: true }.
    let ok_chunk = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-5",
        "voice.stt.chunk",
        json!({ "sessionId": session_id, "pcm16Base64": "AQIDBA==" }),
    )
    .await;
    assert_eq!(ok_chunk["ok"], true);
    assert_eq!(ok_chunk["result"]["ok"], true);

    let cancelled = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-6",
        "voice.stt.stop",
        json!({ "sessionId": session_id, "cancel": true }),
    )
    .await;
    assert_eq!(cancelled["ok"], true);
    assert_eq!(cancelled["result"]["ok"], true);
    assert_eq!(cancelled["result"]["cancelled"], true);
    assert_eq!(cancelled["result"]["text"], "");
    assert_eq!(cancelled["result"]["backend"], "cancelled");

    // 4. Unknown or already-stopped sessionId on voice.stt.stop returns session_not_found.
    let unknown_stop = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-7",
        "voice.stt.stop",
        json!({ "sessionId": session_id }),
    )
    .await;
    assert_eq!(unknown_stop["ok"], false);
    assert_eq!(unknown_stop["error"]["code"], "session_not_found");

    // Tiny non-cancelled session (< 1600 PCM bytes) settles cleanly with empty transcript.
    let started2 = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-8",
        "voice.stt.start",
        json!({ "sttProvider": "offline" }),
    )
    .await;
    assert_eq!(started2["ok"], true);
    let sid2 = started2["result"]["sessionId"].as_str().unwrap().to_string();
    assert_eq!(started2["result"]["sampleRate"], 16000);

    let ok_chunk2 = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-9",
        "voice.stt.chunk",
        json!({ "sessionId": sid2, "pcm16Base64": "AQIDBA==" }),
    )
    .await;
    assert_eq!(ok_chunk2["ok"], true);

    let stopped2 = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stt-10",
        "voice.stt.stop",
        json!({ "sessionId": sid2 }),
    )
    .await;
    assert_eq!(stopped2["ok"], true);
    assert_eq!(stopped2["result"]["text"], "");
    assert_eq!(stopped2["result"]["backend"], "offline_stt");
}

#[test]
fn stt_session_pruning_evicts_stale_and_caps_at_four() {
    use super::voice::{prune_stt_sessions, SttLiveSession};
    use std::collections::HashMap;
    use std::time::Instant;

    let now = Instant::now();
    let stale_ts = now - Duration::from_secs(125);
    let mut map = HashMap::new();
    map.insert("stale-1".to_string(), SttLiveSession::dummy_for_test(stale_ts));
    map.insert("active-1".to_string(), SttLiveSession::dummy_for_test(now - Duration::from_secs(40)));
    map.insert("active-2".to_string(), SttLiveSession::dummy_for_test(now - Duration::from_secs(30)));
    map.insert("active-3".to_string(), SttLiveSession::dummy_for_test(now - Duration::from_secs(20)));
    map.insert("active-4".to_string(), SttLiveSession::dummy_for_test(now - Duration::from_secs(10)));

    let evicted = prune_stt_sessions(&mut map, now);
    // Stale entry plus oldest active ("active-1") evicted so inserting a new session leaves <= 4.
    assert_eq!(evicted.len(), 2);
    assert!(!map.contains_key("stale-1"));
    assert!(!map.contains_key("active-1"));
    assert_eq!(map.len(), 3);
}

#[tokio::test]
async fn voice_stt_grok_ws_stream_publishes_partials_and_flushes_audio_done() {
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::handshake::server::{Request, Response};

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();

    let (req_tx, req_rx) = tokio::sync::oneshot::channel::<(String, String)>();
    let server_task = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let mut req_tx = Some(req_tx);
        let ws_stream = tokio_tungstenite::accept_hdr_async(
            stream,
            move |req: &Request, resp: Response| {
                if let Some(tx) = req_tx.take() {
                    let uri = req.uri().to_string();
                    let auth = req
                        .headers()
                        .get("authorization")
                        .and_then(|v| v.to_str().ok())
                        .unwrap_or("")
                        .to_string();
                    let _ = tx.send((uri, auth));
                }
                Ok(resp)
            },
        )
        .await
        .unwrap();

        let (mut ws_tx, mut ws_rx) = ws_stream.split();
        let mut binary_frames = Vec::new();
        let mut saw_audio_done = false;

        if let Some(Ok(Message::Binary(bytes))) = ws_rx.next().await {
            binary_frames.push(bytes);
        }
        ws_tx
            .send(Message::Text(
                r#"{"type":"transcript","text":"hola","is_final":false}"#.to_string(),
            ))
            .await
            .unwrap();

        while let Some(Ok(msg)) = ws_rx.next().await {
            match msg {
                Message::Binary(bytes) => binary_frames.push(bytes),
                Message::Text(txt) if txt.contains(r#""type":"audio.done""#) => {
                    saw_audio_done = true;
                    ws_tx
                        .send(Message::Text(
                            r#"{"type":"transcript","text":"hola mundo","is_final":true}"#.to_string(),
                        ))
                        .await
                        .unwrap();
                    ws_tx
                        .send(Message::Text(r#"{"type":"Done"}"#.to_string()))
                        .await
                        .unwrap();
                    break;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        (binary_frames, saw_audio_done)
    });

    let events = RemoteEventBus::new();
    let mut event_rx = events.subscribe_events();
    let (frame_tx, frame_rx) = tokio::sync::mpsc::channel::<Vec<u8>>(16);
    let (stop_tx, stop_rx) = tokio::sync::watch::channel(false);
    let base_url = format!("http://{addr}/v1");

    let task = tokio::spawn(super::voice::run_grok_stt_ws_stream(
        Arc::clone(&events),
        "sess-ws-1".to_string(),
        "xai-test-key".to_string(),
        base_url,
        "es-ES".to_string(),
        16000,
        frame_rx,
        stop_rx,
    ));

    let (uri, auth) = req_rx.await.unwrap();
    assert_eq!(
        uri,
        "/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&language=es&endpointing=400"
    );
    assert_eq!(auth, "Bearer xai-test-key");

    frame_tx.try_send(vec![100u8, 0, 56, 255]).unwrap();
    let first_ev = tokio::time::timeout(Duration::from_secs(2), event_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(first_ev.event, "voice.stt_partial");
    assert_eq!(first_ev.payload["sessionId"], "sess-ws-1");
    assert_eq!(first_ev.payload["text"], "hola");
    assert_eq!(first_ev.payload["isFinal"], false);

    frame_tx.try_send(vec![44u8, 1, 112, 254]).unwrap();
    drop(frame_tx);
    stop_tx.send(true).unwrap();

    let final_ev = tokio::time::timeout(Duration::from_secs(2), event_rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(final_ev.event, "voice.stt_partial");
    assert_eq!(final_ev.payload["sessionId"], "sess-ws-1");
    assert_eq!(final_ev.payload["text"], "hola mundo");
    assert_eq!(final_ev.payload["isFinal"], true);

    let transcript = task.await.unwrap().unwrap();
    let (frames, saw_done) = server_task.await.unwrap();
    assert!(saw_done);
    assert_eq!(frames.len(), 2);
    assert_eq!(transcript, "hola mundo");
}

struct WorkspacePathGuard(String);
impl WorkspacePathGuard {
    fn register(dir: &std::path::Path) -> Self {
        let id = format!("ws-preview-{}", Uuid::new_v4());
        let plain = dir
            .canonicalize()
            .unwrap_or_else(|_| dir.to_path_buf())
            .to_string_lossy()
            .strip_prefix(r"\\?\")
            .map(str::to_string)
            .unwrap_or_else(|| dir.to_string_lossy().to_string());
        crate::persist::paths()
            .lock()
            .unwrap()
            .insert(id.clone(), plain);
        Self(id)
    }
}
impl Drop for WorkspacePathGuard {
    fn drop(&mut self) {
        crate::persist::paths().lock().unwrap().remove(&self.0);
    }
}

struct RemovePathGuard(PathBuf);
impl Drop for RemovePathGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tokio::test]
async fn workspace_file_preview_markdown_resolution_and_truncation() {
    let dir = TempDirGuard::new();
    let ws_dir = dir.0.join("ws");
    std::fs::create_dir_all(ws_dir.join("sub")).unwrap();
    std::fs::create_dir_all(ws_dir.join("docs").join("nested")).unwrap();
    std::fs::create_dir_all(ws_dir.join("deep").join("team")).unwrap();
    std::fs::create_dir_all(ws_dir.join(".git")).unwrap();
    std::fs::create_dir_all(ws_dir.join("node_modules").join("pkg")).unwrap();

    let space_md = ws_dir.join("sub").join("guide with spaces.md");
    std::fs::write(&space_md, "# Guide\nLine 10\n").unwrap();
    std::fs::write(ws_dir.join("shared.md"), "root shared").unwrap();
    std::fs::write(ws_dir.join("docs").join("nested").join("intro.md"), "intro").unwrap();
    std::fs::write(ws_dir.join("docs").join("nested").join("shared.md"), "nested shared").unwrap();
    std::fs::write(ws_dir.join("docs").join("parent.md"), "docs parent").unwrap();
    std::fs::write(ws_dir.join("deep").join("team").join("Architecture.MDX"), "# Arch\n").unwrap();
    std::fs::write(ws_dir.join(".git").join("ignored.md"), "secret git md").unwrap();
    std::fs::write(ws_dir.join("node_modules").join("pkg").join("ignored_nm.md"), "nm").unwrap();
    std::fs::write(ws_dir.join("c++_notes.md"), "C++ notes\n").unwrap();

    // >1 MiB Markdown file with a 4-byte UTF-8 char straddling MAX_MARKDOWN_BYTES (1_048_576).
    let max_md = super::file_preview::MAX_MARKDOWN_BYTES;
    let mut big_md = vec![b'a'; max_md - 2];
    big_md.extend_from_slice("🚀".as_bytes()); // 4 bytes at [max_md - 2 .. max_md + 2]
    big_md.extend_from_slice(&[b'b'; 128]);
    let big_md_path = ws_dir.join("large.markdown");
    std::fs::write(&big_md_path, &big_md).unwrap();

    let ws_guard = WorkspacePathGuard::register(&ws_dir);
    let (_auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let auth = &_auth;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // 1. file:/// URI with %20 spaces, quotes, and #L10-L20 anchor.
    let space_uri = format!(
        "`file:///{}#L10-L20`",
        space_md.to_string_lossy().replace('\\', "/").replace(' ', "%20")
    );
    let res_uri = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-1",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": space_uri }),
    )
    .await;
    assert_eq!(res_uri["ok"], true, "res_uri={res_uri}");
    assert_eq!(res_uri["result"]["kind"], "markdown");
    assert_eq!(res_uri["result"]["workspaceId"], ws_guard.0);
    assert_eq!(res_uri["result"]["relativePath"], "sub/guide with spaces.md");
    assert_eq!(res_uri["result"]["displayName"], "guide with spaces.md");
    assert_eq!(res_uri["result"]["mimeType"], "text/markdown");
    assert_eq!(res_uri["result"]["truncated"], false);
    assert_eq!(res_uri["result"]["text"], "# Guide\nLine 10\n");
    assert_eq!(res_uri["result"]["sizeBytes"], "# Guide\nLine 10\n".len());
    assert!(res_uri["result"]["modifiedAtMs"].as_i64().unwrap() > 0);

    // 1b. Windows leading `/C:/...` (or `file://localhost/...` on Unix) + `?query` + `#anchor` preserves path.
    let space_fwd = space_md.to_string_lossy().replace('\\', "/");
    let leading_slash_path = if cfg!(windows) {
        format!("\"/{space_fwd}?raw=1#top\"")
    } else {
        format!("\"file://localhost{space_fwd}?raw=1#top\"")
    };
    let res_win_slash = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-1b",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": leading_slash_path }),
    )
    .await;
    assert_eq!(res_win_slash["ok"], true, "res_win_slash={res_win_slash}");
    assert_eq!(res_win_slash["result"]["relativePath"], "sub/guide with spaces.md");

    // 2. relativeTo parent resolution prioritizes sibling over root `shared.md`, and handles `../parent.md`.
    let res_rel = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-2",
        "workspace.file_preview",
        json!({
            "workspaceId": ws_guard.0,
            "path": "shared.md:12:4",
            "relativeTo": "docs/nested/intro.md"
        }),
    )
    .await;
    assert_eq!(res_rel["ok"], true);
    assert_eq!(res_rel["result"]["relativePath"], "docs/nested/shared.md");
    assert_eq!(res_rel["result"]["text"], "nested shared");

    let res_parent = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-3",
        "workspace.file_preview",
        json!({
            "workspaceId": ws_guard.0,
            "path": "../parent.md",
            "relativeTo": "docs/nested/intro.md"
        }),
    )
    .await;
    assert_eq!(res_parent["ok"], true);
    assert_eq!(res_parent["result"]["relativePath"], "docs/parent.md");
    assert_eq!(res_parent["result"]["text"], "docs parent");

    // 3. Bounded DFS case-insensitive bare filename & skipped `.git` / `node_modules`.
    let res_dfs = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-4",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "architecture.mdx" }),
    )
    .await;
    assert_eq!(res_dfs["ok"], true);
    assert_eq!(res_dfs["result"]["relativePath"], "deep/team/Architecture.MDX");
    assert_eq!(res_dfs["result"]["mimeType"], "text/markdown");

    let res_git_skip = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-5",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "ignored.md" }),
    )
    .await;
    assert_eq!(res_git_skip["ok"], false);
    assert_eq!(res_git_skip["error"]["code"], "not_found");

    // 4. Filenames containing literal `+` must not be corrupted to space.
    let res_plus = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-6",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "c++_notes.md" }),
    )
    .await;
    assert_eq!(res_plus["ok"], true);
    assert_eq!(res_plus["result"]["text"], "C++ notes\n");

    // 5. >1 MiB Markdown truncation preserves UTF-8 boundary cleanly.
    let res_big = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "md-7",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "large.markdown" }),
    )
    .await;
    assert_eq!(res_big["ok"], true);
    assert_eq!(res_big["result"]["truncated"], true);
    assert_eq!(res_big["result"]["sizeBytes"], big_md.len());
    let truncated_text = res_big["result"]["text"].as_str().unwrap();
    assert_eq!(truncated_text.len(), max_md - 2);
    assert!(!truncated_text.contains('\u{FFFD}'));
    assert!(truncated_text.ends_with('a'));
}

#[tokio::test]
async fn workspace_file_preview_image_rpc_and_http_raw_streaming() {
    let dir = TempDirGuard::new();
    let ws_dir = dir.0.join("ws");
    std::fs::create_dir_all(ws_dir.join("assets")).unwrap();

    // >130 KiB image payload to exercise multi-chunk 64 KiB streaming and `+` in filename.
    let mut png_bytes = vec![0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
    png_bytes.extend((0..(132 * 1024 + 19)).map(|i| (i % 251) as u8));
    std::fs::write(ws_dir.join("assets").join("chart+1.png"), &png_bytes).unwrap();
    std::fs::write(ws_dir.join("assets").join("photo.JPG"), b"fake-jpeg").unwrap();

    // Also place a previewable file inside `roaming_app_dir()` to test allowed non-workspace root.
    let roaming_sub = crate::persist::roaming_app_dir().join(format!("preview-test-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&roaming_sub).unwrap();
    let _roaming_cleanup = RemovePathGuard(roaming_sub.clone());
    let roaming_webp = roaming_sub.join("avatar.webp");
    std::fs::write(&roaming_webp, b"RIFFwebpbytes").unwrap();

    let ws_guard = WorkspacePathGuard::register(&ws_dir);
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let img_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "img-1",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "assets/chart+1.png" }),
    )
    .await;
    assert_eq!(img_rpc["ok"], true, "img_rpc={img_rpc}");
    assert_eq!(img_rpc["result"]["kind"], "image");
    assert_eq!(img_rpc["result"]["workspaceId"], ws_guard.0);
    assert_eq!(img_rpc["result"]["relativePath"], "assets/chart+1.png");
    assert_eq!(img_rpc["result"]["displayName"], "chart+1.png");
    assert_eq!(img_rpc["result"]["mimeType"], "image/png");
    assert_eq!(img_rpc["result"]["sizeBytes"], png_bytes.len());
    let raw_path = img_rpc["result"]["rawPath"].as_str().unwrap().to_string();
    assert!(raw_path.starts_with("/api/v1/workspace/file/raw?path="));
    assert!(raw_path.contains("%2B"), "expected '+' encoded as %2B in {raw_path}");
    assert!(raw_path.contains(&format!("&workspaceId={}", ws_guard.0)));

    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    // Unauthorized request must return 401.
    let unauth = client.get(format!("{base}{raw_path}")).send().await.unwrap();
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // Authorized Bearer request streams exact PNG bytes and strict security headers.
    let ok_resp = client
        .get(format!("{base}{raw_path}"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(ok_resp.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(ok_resp.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        ok_resp.headers().get("content-length").unwrap().to_str().unwrap(),
        png_bytes.len().to_string()
    );
    assert_eq!(ok_resp.headers().get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(
        ok_resp.headers().get("content-security-policy").unwrap(),
        "default-src 'none'"
    );
    assert_eq!(
        ok_resp.headers().get("cache-control").unwrap(),
        "private, max-age=30"
    );
    assert!(
        ok_resp.headers().get("access-control-allow-origin").is_none()
    );
    let body = ok_resp.bytes().await.unwrap();
    assert_eq!(body.as_ref(), png_bytes.as_slice());

    // HEAD /api/v1/workspace/file/raw returns metadata without body bytes.
    let head_raw = client
        .head(format!("{base}{raw_path}"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(head_raw.status(), reqwest::StatusCode::OK);
    assert_eq!(head_raw.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        head_raw.headers().get("content-length").unwrap().to_str().unwrap(),
        png_bytes.len().to_string()
    );
    assert!(head_raw.bytes().await.unwrap().is_empty());

    // HTTP /api/v1/workspace/file/preview fallback returns same image/markdown metadata behind Bearer auth.
    let unauth_preview = client
        .get(format!("{base}/api/v1/workspace/file/preview?path=assets/chart%2B1.png"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth_preview.status(), reqwest::StatusCode::UNAUTHORIZED);

    let missing_path_param = client
        .get(format!("{base}/api/v1/workspace/file/preview"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(missing_path_param.status(), reqwest::StatusCode::BAD_REQUEST);

    let http_preview = client
        .get(format!(
            "{base}/api/v1/workspace/file/preview?workspaceId={}&path=assets%2Fchart%2B1.png",
            ws_guard.0
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(http_preview.status(), reqwest::StatusCode::OK);
    let preview_json: Value = http_preview.json().await.unwrap();
    assert_eq!(preview_json["kind"], "image");
    assert_eq!(preview_json["rawPath"], raw_path);
    assert_eq!(preview_json["sizeBytes"], png_bytes.len());

    // Single-use ticket auth + JPG mime type (for browser <img> tags).
    let jpg_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "img-2",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "assets/photo.JPG" }),
    )
    .await;
    assert_eq!(jpg_rpc["ok"], true);
    assert_eq!(jpg_rpc["result"]["mimeType"], "image/jpeg");
    let jpg_raw = jpg_rpc["result"]["rawPath"].as_str().unwrap();
    let ticket_resp = client
        .post(format!("{base}/api/v1/ws-ticket"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(ticket_resp.status(), reqwest::StatusCode::OK);
    let ticket_json: Value = ticket_resp.json().await.unwrap();
    let ticket = ticket_json["ticket"].as_str().unwrap();
    let jpg_resp = client
        .get(format!("{base}{jpg_raw}&ticket={ticket}"))
        .send()
        .await
        .unwrap();
    assert_eq!(jpg_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(jpg_resp.headers().get("content-type").unwrap(), "image/jpeg");
    assert_eq!(jpg_resp.bytes().await.unwrap().as_ref(), b"fake-jpeg");

    // Non-workspace allowed root (`roaming_app_dir`) resolves with `workspaceId: null` and streams cleanly.
    let roaming_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "img-3",
        "workspace.file_preview",
        json!({ "path": roaming_webp.to_string_lossy().to_string() }),
    )
    .await;
    assert_eq!(roaming_rpc["ok"], true, "roaming_rpc={roaming_rpc}");
    assert!(roaming_rpc["result"]["workspaceId"].is_null());
    assert_eq!(roaming_rpc["result"]["mimeType"], "image/webp");
    let roaming_raw = roaming_rpc["result"]["rawPath"].as_str().unwrap();
    assert!(!roaming_raw.contains("workspaceId="));
    let roaming_http = client
        .get(format!("{base}{roaming_raw}"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(roaming_http.status(), reqwest::StatusCode::OK);
    assert_eq!(roaming_http.headers().get("content-type").unwrap(), "image/webp");
    assert_eq!(roaming_http.bytes().await.unwrap().as_ref(), b"RIFFwebpbytes");

    // Non-workspace `.gemini/antigravity-cli/brain` root (e.g. CLI screenshots) resolves cleanly when present.
    if let Ok(home) = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME")) {
        let cli_brain = std::path::PathBuf::from(home.trim())
            .join(".gemini")
            .join("antigravity-cli")
            .join("brain");
        if cli_brain.is_dir() {
            let cli_sub = cli_brain.join(format!("preview-test-{}", Uuid::new_v4()));
            std::fs::create_dir_all(&cli_sub).unwrap();
            let _cli_cleanup = RemovePathGuard(cli_sub.clone());
            let shot = cli_sub.join("shot.png");
            std::fs::write(&shot, b"PNG_CLI_SHOT").unwrap();
            let cli_res = super::file_preview::build_preview_payload_for_http(
                None,
                &shot.to_string_lossy(),
                None,
            )
            .expect("antigravity-cli brain artifact should resolve");
            assert_eq!(cli_res["kind"], "image");
            assert_eq!(cli_res["displayName"], "shot.png");
        }
    }
}

#[tokio::test]
async fn workspace_file_preview_security_rejections() {
    let dir = TempDirGuard::new();
    let ws_dir = dir.0.join("ws");
    std::fs::create_dir_all(ws_dir.join("src")).unwrap();
    std::fs::write(dir.0.join("outside.md"), "outside secret").unwrap();
    std::fs::write(ws_dir.join("src").join("main.rs"), "fn main() {}").unwrap();
    std::fs::write(ws_dir.join(".env"), "API_KEY=secret").unwrap();
    std::fs::write(ws_dir.join("icon.svg"), "<svg></svg>").unwrap();
    std::fs::write(ws_dir.join("README"), "no ext").unwrap();

    // Oversized image (> 15 MiB) created sparsely via set_len.
    let huge_png = ws_dir.join("huge.png");
    {
        let f = std::fs::File::create(&huge_png).unwrap();
        f.set_len(super::file_preview::MAX_IMAGE_BYTES + 1).unwrap();
    }

    let ws_guard = WorkspacePathGuard::register(&ws_dir);
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();
    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    // 1. Path traversal (`../../outside.md`) rejected on both RPC and HTTP.
    let trav_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "sec-1",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "../../outside.md" }),
    )
    .await;
    assert_eq!(trav_rpc["ok"], false);
    assert_eq!(trav_rpc["error"]["code"], "invalid_params");

    let trav_http = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path=..%2F..%2Foutside.md&workspaceId={}",
            ws_guard.0
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(trav_http.status(), reqwest::StatusCode::BAD_REQUEST);

    // 2. Disallowed extensions (`.rs`, `.env`, `.svg`, no extension) -> `unsupported_file_type` and HTTP 415.
    for (idx, bad_file) in ["src/main.rs", ".env", "icon.svg", "README"].iter().enumerate() {
        let rpc_res = ws_rpc_call(
            &mut ws_tx,
            &mut ws_rx,
            &format!("ext-{idx}"),
            "workspace.file_preview",
            json!({ "workspaceId": ws_guard.0, "path": bad_file }),
        )
        .await;
        assert_eq!(rpc_res["ok"], false, "expected rejection for {bad_file}");
        assert_eq!(rpc_res["error"]["code"], "unsupported_file_type");
        assert_eq!(
            rpc_res["error"]["message"],
            "Only Markdown and image files can be previewed on mobile."
        );

        let http_res = client
            .get(format!(
                "{base}/api/v1/workspace/file/raw?path={}&workspaceId={}",
                super::auth::percent_encode(bad_file),
                ws_guard.0
            ))
            .bearer_auth(&token)
            .send()
            .await
            .unwrap();
        assert_eq!(
            http_res.status(),
            reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "expected HTTP 415 for {bad_file}"
        );
    }

    // 3. Oversized image (>15 MiB) -> `payload_too_large` RPC and HTTP 413.
    let big_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "sec-big",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "huge.png" }),
    )
    .await;
    assert_eq!(big_rpc["ok"], false);
    assert_eq!(big_rpc["error"]["code"], "payload_too_large");

    let big_http = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path=huge.png&workspaceId={}",
            ws_guard.0
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(big_http.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

    // 4. Empty path / NUL byte -> invalid_params / HTTP 400.
    let nul_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "sec-nul",
        "workspace.file_preview",
        json!({ "workspaceId": ws_guard.0, "path": "notes\0.md" }),
    )
    .await;
    assert_eq!(nul_rpc["ok"], false);
    assert_eq!(nul_rpc["error"]["code"], "invalid_params");

    let empty_http = client
        .get(format!("{base}/api/v1/workspace/file/raw?path="))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(empty_http.status(), reqwest::StatusCode::BAD_REQUEST);

    // 5. Arbitrary absolute path outside allowed roots (repo README.md, unregistered in test) -> 404 / not_found.
    let repo_readme = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("README.md");
    assert!(repo_readme.is_file());
    let outside_abs_rpc = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "sec-abs",
        "workspace.file_preview",
        json!({ "path": repo_readme.to_string_lossy().to_string() }),
    )
    .await;
    assert_eq!(outside_abs_rpc["ok"], false);
    assert_eq!(outside_abs_rpc["error"]["code"], "not_found");

    let outside_abs_http = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&repo_readme.to_string_lossy())
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(outside_abs_http.status(), reqwest::StatusCode::NOT_FOUND);
}


#[test]
fn tailscale_status_json_parser_extracts_dns_ipv4_and_funnel_capability() {
    let raw = r#"{
        "BackendState": "Running",
        "Self": {
            "DNSName": "desktop-kite.tail1234.ts.net.",
            "TailscaleIPs": ["fd7a:115c:a1e0::1", "100.88.14.9"],
            "Capabilities": ["https://tailscale.com/cap/funnel"]
        },
        "CurrentTailnet": {
            "MagicDNSSuffix": "tail1234.ts.net."
        }
    }"#;
    let parsed = super::tailscale::parse_tailscale_status_json(raw);
    assert_eq!(parsed.backend_state, "Running");
    assert!(parsed.running);
    assert_eq!(parsed.dns_name.as_deref(), Some("desktop-kite.tail1234.ts.net"));
    assert_eq!(parsed.ipv4.as_deref(), Some("100.88.14.9"));
    assert_eq!(parsed.magic_dns_suffix.as_deref(), Some("tail1234.ts.net"));
    assert!(parsed.funnel_capable);

    let stopped = super::tailscale::parse_tailscale_status_json(
        r#"{ "BackendState": "NeedsLogin", "Self": { "TailscaleIPs": [] } }"#,
    );
    assert_eq!(stopped.backend_state, "NeedsLogin");
    assert!(!stopped.running);
    assert!(!stopped.funnel_capable);
}

#[test]
fn tailscale_serve_status_json_parser_detects_serve_and_funnel_modes() {
    let serve_only = r#"{
        "Web": {
            "desktop-kite.tail1234.ts.net:443": {
                "Handlers": { "/": { "Proxy": "http://127.0.0.1:17420" } }
            }
        }
    }"#;
    assert_eq!(
        super::tailscale::parse_serve_status_json(serve_only, 17420, None),
        ("serve".to_string(), Some("https://desktop-kite.tail1234.ts.net".to_string()))
    );
    assert_eq!(
        super::tailscale::parse_serve_status_json(serve_only, 18420, None),
        ("off".to_string(), None)
    );

    let funnel_on = r#"{
        "Web": {
            "${TS_CERT_DOMAIN}:443": {
                "Handlers": { "/": { "Proxy": "http://localhost:17420/" } }
            }
        },
        "AllowFunnel": {
            "${TS_CERT_DOMAIN}:443": true
        }
    }"#;
    assert_eq!(
        super::tailscale::parse_serve_status_json(
            funnel_on,
            17420,
            Some("desktop-kite.tail1234.ts.net.")
        ),
        ("funnel".to_string(), Some("https://desktop-kite.tail1234.ts.net".to_string()))
    );
}

#[test]
fn tailscale_approval_url_and_public_url_validation() {
    let cli_err = "Funnel is not enabled. Enable it here: https://login.tailscale.com/f/funnel?node=n12345abc.";
    assert_eq!(
        super::tailscale::extract_tailscale_approval_url(cli_err).as_deref(),
        Some("https://login.tailscale.com/f/funnel?node=n12345abc")
    );
    assert_eq!(
        super::tailscale::extract_tailscale_approval_url("no link here"),
        None
    );

    assert_eq!(super::tailscale::validate_public_url("   ").unwrap(), None);
    assert_eq!(
        super::tailscale::validate_public_url("HTTPS://desktop.tail1234.ts.net/").unwrap().as_deref(),
        Some("https://desktop.tail1234.ts.net")
    );
    assert_eq!(
        super::tailscale::validate_public_url("http://100.77.1.5:17420").unwrap().as_deref(),
        Some("http://100.77.1.5:17420")
    );
    assert!(super::tailscale::validate_public_url("ftp://example.com").is_err());
    assert!(super::tailscale::validate_public_url("https://user:pass@example.com").is_err());
    assert!(super::tailscale::validate_public_url("https://example.com/path").is_err());
    assert!(super::tailscale::validate_public_url("https://example.com?a=1").is_err());
    assert!(super::tailscale::validate_public_url("https://bad host.ts.net").is_err());
}

#[test]
fn candidate_urls_and_pairing_uri_preserve_https_tailscale_alongside_lan() {
    let urls = super::auth::build_candidate_urls(
        "lan",
        17420,
        &["192.168.1.50".to_string(), "100.64.0.12".to_string()],
        Some("https://desktop-kite.tail1234.ts.net"),
        Some("https://kite-custom.example.com"),
        Some("100.64.0.12"),
    );
    assert_eq!(
        urls,
        vec![
            "https://kite-custom.example.com",
            "https://desktop-kite.tail1234.ts.net",
            "http://192.168.1.50:17420",
            "http://100.64.0.12:17420",
        ]
    );

    let host_entries = super::auth::build_pairing_host_entries(
        "lan",
        &["192.168.1.50".to_string(), "100.64.0.12".to_string()],
        Some("https://desktop-kite.tail1234.ts.net"),
        Some("https://kite-custom.example.com"),
        Some("100.64.0.12"),
    );
    assert_eq!(
        host_entries,
        vec![
            "https://kite-custom.example.com",
            "https://desktop-kite.tail1234.ts.net",
            "192.168.1.50",
            "100.64.0.12",
        ]
    );

    let loopback_urls = super::auth::build_candidate_urls(
        "loopback",
        17420,
        &["127.0.0.1".to_string()],
        Some("https://desktop-kite.tail1234.ts.net"),
        None,
        None,
    );
    assert_eq!(
        loopback_urls,
        vec![
            "https://desktop-kite.tail1234.ts.net",
            "http://127.0.0.1:17420",
        ]
    );

    // When tailscaleMode == "off", Tailscale CGNAT IPs (100.64.0.0/10) are stripped
    // while LAN + Kite Relay URLs remain intact.
    let filtered_hosts = super::filter_hosts_for_tailscale_mode(
        &["192.168.1.50".to_string(), "100.95.165.4".to_string()],
        "off",
    );
    assert_eq!(filtered_hosts, vec!["192.168.1.50"]);
    let relay_only_urls = super::auth::build_candidate_urls_with_relay(
        "lan",
        17420,
        &filtered_hosts,
        None,
        None,
        Some("https://tunnel.kitecode.dev/r/peer-pc"),
        None,
    );
    assert_eq!(
        relay_only_urls,
        vec![
            "https://tunnel.kitecode.dev/r/peer-pc",
            "http://192.168.1.50:17420",
        ]
    );

    // Relay pairing URI with long tunnel.kitecode.dev slug + LAN IP must stay within QR Version 15 Level M cap (412 bytes)
    // and retain both relay and LAN routes when parsed back.
    let relay_dir = TempDirGuard::new();
    let relay_store = AuthStore::new(relay_dir.config_path());
    let relay_pairing = relay_store
        .create_pairing_with_urls_and_relay(
            Some(17420),
            None,
            None,
            Some("https://tunnel.kitecode.dev/r/peer-desktop-55p5vms"),
            None,
        )
        .unwrap();
    assert!(
        relay_pairing.uri.len() <= 412,
        "relay pairing URI ({} bytes) exceeded QR cap",
        relay_pairing.uri.len()
    );
    let parsed_relay_uri = crate::remote::client::parse_pairing_uri(&relay_pairing.uri).unwrap();
    assert_eq!(
        parsed_relay_uri.base_url,
        "https://tunnel.kitecode.dev/r/peer-desktop-55p5vms"
    );

    let dir = TempDirGuard::new();
    let store = AuthStore::new(dir.config_path());
    store
        .configure_full(
            Some(true),
            Some(17420),
            Some("loopback".into()),
            None,
            Some("https://custom.tail1234.ts.net".into()),
            Some("funnel".into()),
        )
        .unwrap();
    let pairing = store
        .create_pairing_with_urls(
            Some(17420),
            Some("https://desktop-kite.tail1234.ts.net"),
            Some("https://custom.tail1234.ts.net"),
            Some("100.64.0.12"),
        )
        .unwrap();
    assert!(pairing.hosts.contains(&"https://desktop-kite.tail1234.ts.net".to_string()));
    assert!(pairing.uri.contains("https%3A%2F%2Fdesktop-kite.tail1234.ts.net"));
    assert!(pairing.candidate_urls.contains(&"https://desktop-kite.tail1234.ts.net".to_string()));
}

#[test]
fn config_persists_public_url_and_tailscale_mode() {
    let dir = TempDirGuard::new();
    let cfg_path = dir.config_path();
    let store = AuthStore::new(cfg_path.clone());
    assert_eq!(store.config_snapshot().public_url, None);
    assert_eq!(store.config_snapshot().tailscale_mode, "off");

    assert!(store
        .configure_full(None, None, None, None, Some("notaurl".into()), None)
        .is_err());
    assert!(store
        .configure_full(None, None, None, None, None, Some("bogus".into()))
        .is_err());

    let updated = store
        .configure_full(
            Some(true),
            None,
            None,
            None,
            Some("https://pc.tail55.ts.net/".into()),
            Some("serve".into()),
        )
        .unwrap();
    assert_eq!(updated.public_url.as_deref(), Some("https://pc.tail55.ts.net"));
    assert_eq!(updated.tailscale_mode, "serve");

    let reloaded = AuthStore::new(cfg_path.clone());
    assert_eq!(
        reloaded.config_snapshot().public_url.as_deref(),
        Some("https://pc.tail55.ts.net")
    );
    assert_eq!(reloaded.config_snapshot().tailscale_mode, "serve");

    let cleared = reloaded
        .configure_full(None, None, None, None, Some("".into()), Some("off".into()))
        .unwrap();
    assert_eq!(cleared.public_url, None);
    assert_eq!(cleared.tailscale_mode, "off");
}

fn pair_full_scope_test_device(auth: &AuthStore, name: &str) -> String {
    let pairing = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (dev, _tok) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, name, "web")
        .unwrap();
    dev.id
}

#[tokio::test]
async fn rpc_bootstrap_includes_provider_models_and_provider_models_rpc_validates() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let device_id = pair_full_scope_test_device(&auth, "Bootstrap Test");
    let events = RemoteEventBus::new();
    let ctx = super::rpc::RpcContext {
        auth,
        events,
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    let boot_raw = super::rpc::dispatch_frame(
        &ctx,
        &json!({ "type": "req", "id": "boot-1", "method": "system.bootstrap", "params": {} }).to_string(),
    )
    .await
    .expect("bootstrap response");
    let boot: Value = serde_json::from_str(&boot_raw).unwrap();
    assert_eq!(boot["ok"], true);
    assert!(boot["result"]["providerModels"].is_object());

    let missing_raw = super::rpc::dispatch_frame(
        &ctx,
        &json!({ "type": "req", "id": "pm-1", "method": "provider.models", "params": {} }).to_string(),
    )
    .await
    .expect("missing provider error");
    let missing: Value = serde_json::from_str(&missing_raw).unwrap();
    assert_eq!(missing["ok"], false);
    assert_eq!(missing["error"]["code"], "invalid_params");

    let bad_raw = super::rpc::dispatch_frame(
        &ctx,
        &json!({ "type": "req", "id": "pm-2", "method": "provider.models", "params": { "provider": "nonexistent-engine" } }).to_string(),
    )
    .await
    .expect("unsupported provider error");
    let bad: Value = serde_json::from_str(&bad_raw).unwrap();
    assert_eq!(bad["ok"], false);
    assert_eq!(bad["error"]["code"], "invalid_params");

    let claude_raw = super::rpc::dispatch_frame(
        &ctx,
        &json!({ "type": "req", "id": "pm-3", "method": "provider.models", "params": { "provider": "claude" } }).to_string(),
    )
    .await
    .expect("claude models response");
    let claude: Value = serde_json::from_str(&claude_raw).unwrap();
    assert_eq!(claude["ok"], true);
    assert_eq!(claude["result"]["provider"], "claude");
    assert!(claude["result"]["models"].is_array());
    assert!(claude["result"]["catalogState"].is_string());
}

#[tokio::test]
async fn http_mobile_update_head_and_range_resumable() {
    let _env_lock = REMOTE_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = TempDirGuard::new();
    let feed_dir = dir.0.join("mobile-feed-range");
    std::fs::create_dir_all(&feed_dir).unwrap();
    let _feed_env = EnvVarRestore::set("KITE_MOBILE_UPDATE_DIR", feed_dir.as_os_str());

    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let apk_payload: Vec<u8> = (0..(150 * 1024 + 91)).map(|i| (i % 241) as u8).collect();
    let apk_sha = sha256_hex(&apk_payload);
    let apk_name = "KiteRemote-v0.2.9-b11.apk";
    std::fs::write(feed_dir.join(apk_name), &apk_payload).unwrap();
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "0.2.9",
            "versionCode": 11,
            "filename": apk_name,
            "sha256": apk_sha,
            "sizeBytes": apk_payload.len(),
            "releaseNotes": "Range test build",
            "publishedAtUnixMs": 1791770200000i64
        })
        .to_string(),
    )
    .unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}/api/v1/mobile/update/apk");

    let head_resp = client.head(&base).bearer_auth(&token).send().await.unwrap();
    assert_eq!(head_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(head_resp.headers().get("accept-ranges").unwrap(), "bytes");
    assert_eq!(
        head_resp.headers().get("content-length").unwrap().to_str().unwrap(),
        apk_payload.len().to_string()
    );
    assert_eq!(
        head_resp.headers().get("etag").unwrap().to_str().unwrap(),
        format!("\"{apk_sha}\"")
    );
    assert!(head_resp.bytes().await.unwrap().is_empty());

    let head_range = client
        .head(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-15")
        .send()
        .await
        .unwrap();
    assert_eq!(head_range.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        head_range.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes 0-15/{}", apk_payload.len())
    );
    assert_eq!(head_range.headers().get("content-length").unwrap().to_str().unwrap(), "16");
    assert!(head_range.bytes().await.unwrap().is_empty());

    let first_chunk = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-1023")
        .send()
        .await
        .unwrap();
    assert_eq!(first_chunk.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        first_chunk.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes 0-1023/{}", apk_payload.len())
    );
    assert_eq!(first_chunk.headers().get("content-length").unwrap().to_str().unwrap(), "1024");
    let first_bytes = first_chunk.bytes().await.unwrap();
    assert_eq!(first_bytes.as_ref(), &apk_payload[..1024]);

    let rest_chunk = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=1024-")
        .send()
        .await
        .unwrap();
    assert_eq!(rest_chunk.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        rest_chunk.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes 1024-{}/{}", apk_payload.len() - 1, apk_payload.len())
    );
    let rest_bytes = rest_chunk.bytes().await.unwrap();
    assert_eq!(rest_bytes.as_ref(), &apk_payload[1024..]);

    let suffix_chunk = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=-256")
        .send()
        .await
        .unwrap();
    assert_eq!(suffix_chunk.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    let suffix_bytes = suffix_chunk.bytes().await.unwrap();
    assert_eq!(suffix_bytes.as_ref(), &apk_payload[apk_payload.len() - 256..]);

    let oob_resp = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", format!("bytes={}-", apk_payload.len() + 50))
        .send()
        .await
        .unwrap();
    assert_eq!(oob_resp.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(
        oob_resp.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes */{}", apk_payload.len())
    );
}

#[tokio::test]
async fn endpoint_watcher_publishes_changes_only_when_clients_connected() {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
    let events = RemoteEventBus::new();
    let mut rx = events.subscribe_events();
    let (shutdown_tx, shutdown_rx) = tokio::sync::watch::channel(false);
    let flipped = Arc::new(AtomicBool::new(false));
    let flipped_c = Arc::clone(&flipped);
    let probe_calls = Arc::new(AtomicUsize::new(0));
    let probe_calls_c = Arc::clone(&probe_calls);

    let handle = super::server::spawn_endpoint_watcher_with(
        Arc::clone(&events),
        shutdown_rx,
        Duration::from_millis(25),
        move || {
            probe_calls_c.fetch_add(1, Ordering::SeqCst);
            if flipped_c.load(Ordering::SeqCst) {
                vec![
                    "http://192.168.1.19:17420".to_string(),
                    "https://desktop.tailnet.ts.net".to_string(),
                ]
            } else {
                vec![
                    "http://192.168.1.17:17420".to_string(),
                    "https://desktop.tailnet.ts.net".to_string(),
                ]
            }
        },
    );

    // Wait for the watcher's initial seed probe so .17 is recorded before flipping to .19.
    tokio::time::timeout(Duration::from_secs(2), async {
        while probe_calls.load(Ordering::SeqCst) == 0 {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("initial probe ran");

    // Change while no client is connected -> watcher skips probing and does not emit
    flipped.store(true, Ordering::SeqCst);
    tokio::time::sleep(Duration::from_millis(75)).await;
    assert_eq!(probe_calls.load(Ordering::SeqCst), 1);
    assert!(rx.try_recv().is_err());

    // Connect a dummy client -> watcher detects changed candidateUrls and publishes gateway.endpoints_changed
    let (conn_id, _kill) = events.register_connection("dev-1");
    let ev = tokio::time::timeout(Duration::from_secs(2), async {
        loop {
            match rx.recv().await {
                Ok(push) if push.event == "gateway.endpoints_changed" => return push,
                Ok(_) => continue,
                Err(e) => panic!("event bus closed: {e}"),
            }
        }
    })
    .await
    .expect("gateway.endpoints_changed published");
    assert_eq!(
        ev.payload["candidateUrls"],
        json!([
            "http://192.168.1.19:17420",
            "https://desktop.tailnet.ts.net"
        ])
    );

    events.unregister_connection("dev-1", conn_id);
    let _ = shutdown_tx.send(true);
    let _ = handle.await;
}

#[tokio::test]
async fn remote_thread_list_and_bootstrap_exclude_child_subagents_while_keeping_approvals() {
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use std::collections::HashMap;

    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Android Subagent Test", "android")
        .unwrap();

    let parent_id = format!("thr-rem-parent-{}", Uuid::new_v4());
    let child_running_id = format!("thr-rem-child-run-{}", Uuid::new_v4());
    let child_archived_id = format!("thr-rem-child-arch-{}", Uuid::new_v4());
    let child_approval_id = format!("thr-rem-child-appr-{}", Uuid::new_v4());
    let run_id = format!("run-rem-child-{}", Uuid::new_v4());

    let _g_parent = RemoveThreadGuard(Some(parent_id.clone()));
    let _g_run = RemoveThreadGuard(Some(child_running_id.clone()));
    let _g_arch = RemoveThreadGuard(Some(child_archived_id.clone()));
    let _g_appr = RemoveThreadGuard(Some(child_approval_id.clone()));

    struct LiveRunGuard(String, String);
    impl Drop for LiveRunGuard {
        fn drop(&mut self) {
            if let Ok(mut live) = live_turns().lock() {
                live.by_thread.remove(&self.0);
                live.runs.remove(&self.1);
            }
        }
    }
    let _g_live = LiveRunGuard(child_running_id.clone(), run_id.clone());

    {
        let mut parent = crate::chat::threads::blank_thread(&parent_id, None, "Main Feature", "antigravity", None);
        parent["status"] = json!("running");

        let mut child_run = crate::chat::threads::blank_thread(
            &child_running_id,
            None,
            "Onboarding Codebase Explorer",
            "antigravity",
            None,
        );
        child_run["parentThreadId"] = json!(parent_id);
        child_run["startedByAgent"] = json!(true);
        child_run["sideChat"] = json!(true);
        child_run["status"] = json!("running");

        let mut child_arch = crate::chat::threads::blank_thread(
            &child_archived_id,
            None,
            "Archived Subagent",
            "antigravity",
            None,
        );
        child_arch["parentThreadId"] = json!(parent_id);
        child_arch["startedByAgent"] = json!(true);
        child_arch["archivedAtUnixMs"] = json!(1_700_000_000_000i64);

        let mut child_appr = crate::chat::threads::blank_thread(
            &child_approval_id,
            None,
            "Approval Subagent",
            "antigravity",
            None,
        );
        child_appr["parentThreadId"] = json!(parent_id);
        child_appr["startedByAgent"] = json!(true);
        child_appr["sideChat"] = json!(true);
        child_appr["status"] = json!("waiting");
        child_appr["pendingApproval"] = json!({
            "requestId": "req-child-1",
            "toolName": "run_command",
            "command": "npm test"
        });

        let mut all = crate::persist::threads().lock().unwrap();
        all.push(parent);
        all.push(child_run);
        all.push(child_arch);
        all.push(child_appr);
    }

    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(child_running_id.clone(), run_id.clone());
        live.runs.insert(
            run_id.clone(),
            TurnRun {
                revision: "rev1".to_string(),
                events: Vec::new(),
                next_sequence: 0,
                assistant_id: "a1".to_string(),
                assistant_text: String::new(),
                child: None,
                stdin: None,
                closing: false,
                finished: false,
                started_at_ms: 1_700_000_000_000,
                finished_at_ms: None,
                routine_id: None,
                delivered_through: 0,
                file_baselines: HashMap::new(),
            },
        );
    }

    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    let (ws, _) = tokio_tungstenite::connect_async(req).await.expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let listed = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "sub-list-1",
        "thread.list",
        json!({ "includeArchived": true }),
    )
    .await;
    assert_eq!(listed["ok"], true);
    let summary_ids: Vec<&str> = listed["result"]["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert!(summary_ids.contains(&parent_id.as_str()), "parent thread must be present");
    assert!(!summary_ids.contains(&child_running_id.as_str()), "running child subagent must not appear in mobile thread.list");
    assert!(!summary_ids.contains(&child_archived_id.as_str()), "archived child subagent must not appear in mobile thread.list");
    assert!(!summary_ids.contains(&child_approval_id.as_str()), "approval-waiting child subagent must not appear as top-level mobile thread");

    let list_live_ids: Vec<&str> = listed["result"]["liveRuns"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r.get("threadId").and_then(Value::as_str))
        .collect();
    assert!(!list_live_ids.contains(&child_running_id.as_str()), "child subagent live run must be excluded from thread.list liveRuns");

    let boot = ws_rpc_call(&mut ws_tx, &mut ws_rx, "sub-boot-1", "system.bootstrap", json!({})).await;
    assert_eq!(boot["ok"], true);
    let boot_live_ids: Vec<&str> = boot["result"]["liveRuns"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r.get("threadId").and_then(Value::as_str))
        .collect();
    assert!(!boot_live_ids.contains(&child_running_id.as_str()), "child subagent live run must be excluded from system.bootstrap liveRuns");

    let boot_approval_ids: Vec<&str> = boot["result"]["pendingApprovals"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|a| a.get("threadId").and_then(Value::as_str))
        .collect();
    assert!(boot_approval_ids.contains(&child_approval_id.as_str()), "child subagent pending approvals must remain actionable in system.bootstrap");
}

#[tokio::test]
async fn http_mobile_update_conditional_if_range_if_match_416_and_cors() {
    let _env_lock = REMOTE_ENV_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let dir = TempDirGuard::new();
    let feed_dir = dir.0.join("mobile-feed-conditional");
    std::fs::create_dir_all(&feed_dir).unwrap();
    let _feed_env = EnvVarRestore::set("KITE_MOBILE_UPDATE_DIR", feed_dir.as_os_str());

    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let apk_payload: Vec<u8> = (0..(16 * 1024 + 37)).map(|i| (i % 239) as u8).collect();
    let apk_sha = sha256_hex(&apk_payload);
    let apk_name = "KiteRemote-v0.3.0-b13.apk";
    std::fs::write(feed_dir.join(apk_name), &apk_payload).unwrap();
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "0.3.0",
            "versionCode": 13,
            "filename": apk_name,
            "sha256": apk_sha,
            "sizeBytes": apk_payload.len(),
            "releaseNotes": "Conditional range test build",
            "publishedAtUnixMs": 1791770300000i64
        })
        .to_string(),
    )
    .unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}/api/v1/mobile/update/apk");

    // CORS preflight advertises If-Range and If-Match
    let preflight = client
        .request(reqwest::Method::OPTIONS, &base)
        .send()
        .await
        .unwrap();
    assert_eq!(preflight.status(), reqwest::StatusCode::NO_CONTENT);
    let allow_headers = preflight
        .headers()
        .get("access-control-allow-headers")
        .unwrap()
        .to_str()
        .unwrap()
        .to_ascii_lowercase();
    assert!(allow_headers.contains("if-range"), "CORS must allow If-Range: {allow_headers}");
    assert!(allow_headers.contains("if-match"), "CORS must allow If-Match: {allow_headers}");

    // If-Range quoted ETag match -> 206 Partial Content
    let quoted_match = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-1023")
        .header("If-Range", format!("\"{apk_sha}\""))
        .send()
        .await
        .unwrap();
    assert_eq!(quoted_match.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(
        quoted_match.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes 0-1023/{}", apk_payload.len())
    );
    assert_eq!(quoted_match.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);
    assert_eq!(quoted_match.bytes().await.unwrap().as_ref(), &apk_payload[..1024]);

    // If-Range unquoted sha256 match -> 206 Partial Content
    let unquoted_match = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=1024-2047")
        .header("If-Range", &apk_sha)
        .send()
        .await
        .unwrap();
    assert_eq!(unquoted_match.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(unquoted_match.bytes().await.unwrap().as_ref(), &apk_payload[1024..2048]);

    // If-Range mismatch -> ignore Range and serve full 200 OK with fresh ETag & X-Kite-Apk-Sha256
    let if_range_mismatch = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=1024-")
        .header("If-Range", "\"deadbeef0000\"")
        .send()
        .await
        .unwrap();
    assert_eq!(if_range_mismatch.status(), reqwest::StatusCode::OK);
    assert!(if_range_mismatch.headers().get("content-range").is_none());
    assert_eq!(
        if_range_mismatch.headers().get("etag").unwrap().to_str().unwrap(),
        format!("\"{apk_sha}\"")
    );
    assert_eq!(if_range_mismatch.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);
    assert_eq!(if_range_mismatch.bytes().await.unwrap().as_ref(), apk_payload.as_slice());

    // If-Range mismatch with out-of-bounds Range -> still 200 OK (RFC 9110 ignores Range before range validation)
    let if_range_oob_mismatch = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", format!("bytes={}-", apk_payload.len() + 5000))
        .header("If-Range", "\"old-bigger-apk-sha\"")
        .send()
        .await
        .unwrap();
    assert_eq!(if_range_oob_mismatch.status(), reqwest::StatusCode::OK);
    assert_eq!(if_range_oob_mismatch.bytes().await.unwrap().as_ref(), apk_payload.as_slice());

    // Weak ETag in If-Range must NOT match strong comparison -> full 200 OK
    let weak_if_range = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-127")
        .header("If-Range", format!("W/\"{apk_sha}\""))
        .send()
        .await
        .unwrap();
    assert_eq!(weak_if_range.status(), reqwest::StatusCode::OK);
    assert_eq!(weak_if_range.bytes().await.unwrap().as_ref(), apk_payload.as_slice());

    // If-Match mismatch -> 412 Precondition Failed with ETag and X-Kite-Apk-Sha256
    let if_match_fail = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-1023")
        .header("If-Match", "\"stale-etag-value\"")
        .send()
        .await
        .unwrap();
    assert_eq!(if_match_fail.status(), reqwest::StatusCode::PRECONDITION_FAILED);
    assert_eq!(
        if_match_fail.headers().get("etag").unwrap().to_str().unwrap(),
        format!("\"{apk_sha}\"")
    );
    assert_eq!(if_match_fail.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);
    assert!(if_match_fail.bytes().await.unwrap().is_empty());

    // HEAD with If-Match mismatch -> 412 Precondition Failed with headers
    let head_if_match_fail = client
        .head(&base)
        .bearer_auth(&token)
        .header("If-Match", "stale-unquoted")
        .send()
        .await
        .unwrap();
    assert_eq!(head_if_match_fail.status(), reqwest::StatusCode::PRECONDITION_FAILED);
    assert_eq!(head_if_match_fail.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);

    // If-Match matching current ETag or '*' allows 206 Partial Content
    let if_match_ok = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-511")
        .header("If-Match", format!("\"other\", \"{apk_sha}\""))
        .send()
        .await
        .unwrap();
    assert_eq!(if_match_ok.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(if_match_ok.bytes().await.unwrap().as_ref(), &apk_payload[..512]);

    let if_match_star = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", "bytes=0-511")
        .header("If-Match", "*")
        .send()
        .await
        .unwrap();
    assert_eq!(if_match_star.status(), reqwest::StatusCode::PARTIAL_CONTENT);
    assert_eq!(if_match_star.bytes().await.unwrap().as_ref(), &apk_payload[..512]);

    // 416 Range Not Satisfiable includes ETag and X-Kite-Apk-Sha256
    let oob_resp = client
        .get(&base)
        .bearer_auth(&token)
        .header("Range", format!("bytes={}-", apk_payload.len() + 50))
        .send()
        .await
        .unwrap();
    assert_eq!(oob_resp.status(), reqwest::StatusCode::RANGE_NOT_SATISFIABLE);
    assert_eq!(
        oob_resp.headers().get("content-range").unwrap().to_str().unwrap(),
        format!("bytes */{}", apk_payload.len())
    );
    assert_eq!(
        oob_resp.headers().get("etag").unwrap().to_str().unwrap(),
        format!("\"{apk_sha}\"")
    );
    assert_eq!(oob_resp.headers().get("x-kite-apk-sha256").unwrap(), &apk_sha);
}

#[test]
fn summary_of_exposes_revision_and_item_count_for_full_and_stub_threads() {
    let tid = format!("thr-sum-rev-{}", Uuid::new_v4());
    let mut full = crate::chat::threads::blank_thread(&tid, None, "Revision Probe", "antigravity", None);
    let initial_rev = full["revision"].as_str().expect("blank_thread revision").to_string();
    full["items"] = json!([
        crate::chat::threads::chat_item("u1", "user", "hello", false),
        crate::chat::threads::chat_item("a1", "assistant", "world", false)
    ]);

    let summary = crate::chat::threads::summary_of(&full).expect("full summary");
    assert_eq!(summary["revision"], json!(initial_rev));
    assert_eq!(summary["itemCount"], json!(2));
    assert_eq!(summary["hasContent"], json!(true));

    let stub = json!({
        "id": format!("thr-stub-rev-{}", Uuid::new_v4()),
        "revision": "000000000000000000000000000000000000000000000000000000000000002a",
        "title": "Stubbed Thread",
        "provider": "claude",
        "status": "idle",
        "items": [],
        "_kiteStub": true,
        "itemCount": 7,
        "createdAtUnixMs": 1_000,
        "updatedAtUnixMs": 2_000
    });
    let stub_summary = crate::chat::threads::summary_of(&stub).expect("stub summary");
    assert_eq!(
        stub_summary["revision"],
        json!("000000000000000000000000000000000000000000000000000000000000002a")
    );
    assert_eq!(stub_summary["itemCount"], json!(7));
    assert_eq!(stub_summary["hasContent"], json!(true));
}

#[tokio::test]
async fn rpc_thread_list_all_agents_and_thread_load_known_revision() {
    use crate::chat::runtime::state::{live_turns, TurnRun};
    use std::collections::HashMap;

    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Android Sync Test", "android")
        .unwrap();

    let ws_a = format!("ws-a-{}", Uuid::new_v4());
    let ws_b = format!("ws-b-{}", Uuid::new_v4());
    let agent_a = format!("agent-a-{}", Uuid::new_v4());
    let agent_b = format!("agent-b-{}", Uuid::new_v4());

    let gen_id = format!("thr-gen-sync-{}", Uuid::new_v4());
    let ag_a_id = format!("thr-aga-sync-{}", Uuid::new_v4());
    let ag_b_id = format!("thr-agb-sync-{}", Uuid::new_v4());
    let ag_b_arch_id = format!("thr-agb-arch-{}", Uuid::new_v4());
    let ag_child_id = format!("thr-aga-child-{}", Uuid::new_v4());
    let ag_a_run_id = format!("run-aga-{}", Uuid::new_v4());
    let gen_run_id = format!("run-gen-{}", Uuid::new_v4());

    let _g_gen = RemoveThreadGuard(Some(gen_id.clone()));
    let _g_aga = RemoveThreadGuard(Some(ag_a_id.clone()));
    let _g_agb = RemoveThreadGuard(Some(ag_b_id.clone()));
    let _g_agb_arch = RemoveThreadGuard(Some(ag_b_arch_id.clone()));
    let _g_child = RemoveThreadGuard(Some(ag_child_id.clone()));

    struct LiveRunGuard(Vec<(String, String)>);
    impl Drop for LiveRunGuard {
        fn drop(&mut self) {
            if let Ok(mut live) = live_turns().lock() {
                for (tid, rid) in &self.0 {
                    live.by_thread.remove(tid);
                    live.runs.remove(rid);
                }
            }
        }
    }
    let _g_live = LiveRunGuard(vec![
        (ag_a_id.clone(), ag_a_run_id.clone()),
        (gen_id.clone(), gen_run_id.clone()),
    ]);

    let gen_initial_rev: String;
    {
        let mut gen = crate::chat::threads::blank_thread(&gen_id, None, "General Thread", "claude", Some(&ws_a));
        gen["items"] = json!([crate::chat::threads::chat_item("u1", "user", "General hello", false)]);
        gen["status"] = json!("running");
        gen_initial_rev = gen["revision"].as_str().unwrap().to_string();

        let mut ag_a = crate::chat::threads::blank_thread(&ag_a_id, Some(&agent_a), "Agent A Session", "claude", Some(&ws_a));
        ag_a["status"] = json!("running");
        ag_a["items"] = json!([
            crate::chat::threads::chat_item("ua1", "user", "Audit code", false),
            crate::chat::threads::chat_item("aa1", "assistant", "Auditing", false)
        ]);

        let ag_b = crate::chat::threads::blank_thread(&ag_b_id, Some(&agent_b), "Agent B Session", "codex", Some(&ws_b));

        let mut ag_b_arch = crate::chat::threads::blank_thread(&ag_b_arch_id, Some(&agent_b), "Agent B Archived", "codex", Some(&ws_b));
        ag_b_arch["archivedAtUnixMs"] = json!(1_700_000_000_000i64);

        let mut ag_child = crate::chat::threads::blank_thread(&ag_child_id, Some(&agent_a), "Subagent Child", "claude", Some(&ws_a));
        ag_child["parentThreadId"] = json!(ag_a_id);
        ag_child["startedByAgent"] = json!(true);
        ag_child["sideChat"] = json!(true);

        let mut all = crate::persist::threads().lock().unwrap();
        all.push(gen);
        all.push(ag_a);
        all.push(ag_b);
        all.push(ag_b_arch);
        all.push(ag_child);
    }

    {
        let mut live = live_turns().lock().unwrap();
        for (tid, rid) in [(&ag_a_id, &ag_a_run_id), (&gen_id, &gen_run_id)] {
            live.by_thread.insert(tid.clone(), rid.clone());
            live.runs.insert(
                rid.clone(),
                TurnRun {
                    revision: "rev1".to_string(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: "a1".to_string(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: 1_700_000_000_000,
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }
    }

    let mut req = format!("ws://{addr}/ws").into_client_request().unwrap();
    req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    let (ws, _) = tokio_tungstenite::connect_async(req).await.expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // 1. Default thread.list returns general threads only (with revision & itemCount)
    let default_list = ws_rpc_call(&mut ws_tx, &mut ws_rx, "tl-1", "thread.list", json!({})).await;
    assert_eq!(default_list["ok"], true);
    let default_summaries = default_list["result"]["summaries"].as_array().unwrap();
    let gen_summary = default_summaries
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(gen_id.as_str()))
        .expect("general thread in default thread.list");
    assert_eq!(gen_summary["revision"], json!(gen_initial_rev));
    assert_eq!(gen_summary["itemCount"], json!(1));
    assert!(default_summaries.iter().all(|s| s.get("id").and_then(Value::as_str) != Some(ag_a_id.as_str())));
    assert!(default_summaries.iter().all(|s| s.get("id").and_then(Value::as_str) != Some(ag_b_id.as_str())));

    // 2. thread.list { allAgents: true } batches all agent profile threads in one RPC
    let all_agents_list = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "tl-2",
        "thread.list",
        json!({ "allAgents": true }),
    )
    .await;
    assert_eq!(all_agents_list["ok"], true);
    let all_agent_summaries = all_agents_list["result"]["summaries"].as_array().unwrap();
    let all_agent_ids: Vec<&str> = all_agent_summaries
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert!(all_agent_ids.contains(&ag_a_id.as_str()), "agent A thread must be included");
    assert!(all_agent_ids.contains(&ag_b_id.as_str()), "agent B thread must be included");
    assert!(!all_agent_ids.contains(&gen_id.as_str()), "general thread must be excluded from allAgents");
    assert!(!all_agent_ids.contains(&ag_b_arch_id.as_str()), "archived agent thread excluded without includeArchived");
    assert!(!all_agent_ids.contains(&ag_child_id.as_str()), "child subagent excluded from allAgents");

    let ag_a_summary = all_agent_summaries
        .iter()
        .find(|s| s.get("id").and_then(Value::as_str) == Some(ag_a_id.as_str()))
        .unwrap();
    assert_eq!(ag_a_summary["itemCount"], json!(2));
    assert!(ag_a_summary["revision"].as_str().is_some_and(|s| !s.is_empty()));

    let all_agent_live_ids: Vec<&str> = all_agents_list["result"]["liveRuns"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|r| r.get("threadId").and_then(Value::as_str))
        .collect();
    assert!(all_agent_live_ids.contains(&ag_a_id.as_str()), "agent live run must be included in allAgents");
    assert!(!all_agent_live_ids.contains(&gen_id.as_str()), "general live run must be excluded from allAgents");

    // 3. thread.list { allAgents: true, workspaceId: ws_b } scopes to ws_b
    let all_agents_ws_b = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "tl-3",
        "thread.list",
        json!({ "allAgents": true, "workspaceId": ws_b }),
    )
    .await;
    assert_eq!(all_agents_ws_b["ok"], true);
    let ws_b_ids: Vec<&str> = all_agents_ws_b["result"]["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert_eq!(ws_b_ids, vec![ag_b_id.as_str()]);

    // 4. thread.list { allAgents: true, includeArchived: true } includes archived agent threads only
    let all_agents_arch = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "tl-4",
        "thread.list",
        json!({ "allAgents": true, "includeArchived": true }),
    )
    .await;
    assert_eq!(all_agents_arch["ok"], true);
    let arch_ids: Vec<&str> = all_agents_arch["result"]["summaries"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(|s| s.get("id").and_then(Value::as_str))
        .collect();
    assert!(arch_ids.contains(&ag_b_arch_id.as_str()));
    assert!(!arch_ids.contains(&gen_id.as_str()));

    // 5. thread.load without knownRevision returns full transcript
    let full_load = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "ld-1",
        "thread.load",
        json!({ "threadId": gen_id }),
    )
    .await;
    assert_eq!(full_load["ok"], true);
    assert_eq!(full_load["result"]["id"], json!(gen_id));
    assert!(full_load["result"]["items"].as_array().is_some_and(|arr| arr.len() == 1));
    let loaded_rev = full_load["result"]["revision"].as_str().unwrap().to_string();

    // 6. thread.load with matching knownRevision (string) returns compact notModified response
    let not_mod_str = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "ld-2",
        "thread.load",
        json!({ "threadId": gen_id, "knownRevision": loaded_rev, "subscribe": true }),
    )
    .await;
    assert_eq!(not_mod_str["ok"], true);
    assert_eq!(not_mod_str["result"]["notModified"], json!(true));
    assert_eq!(not_mod_str["result"]["threadId"], json!(gen_id));
    assert_eq!(not_mod_str["result"]["revision"], json!(loaded_rev));
    assert!(not_mod_str["result"].get("items").is_none());

    // 7. thread.load with matching knownRevision (u64 numeric equivalent of 64-char hex revision) returns notModified
    let loaded_rev_num = u64::from_str_radix(&loaded_rev, 16).expect("hex revision parses as u64");
    let not_mod_num = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "ld-3",
        "thread.load",
        json!({ "threadId": gen_id, "knownRevision": loaded_rev_num }),
    )
    .await;
    assert_eq!(not_mod_num["ok"], true);
    assert_eq!(not_mod_num["result"]["notModified"], json!(true));
    assert_eq!(not_mod_num["result"]["threadId"], json!(gen_id));
    assert_eq!(not_mod_num["result"]["revision"], json!(loaded_rev));

    // 8. thread.load after revision changes returns full updated thread
    let _updated = crate::chat::threads::configure_thread(&gen_id, &json!({ "plan": true }));
    let changed_load = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "ld-4",
        "thread.load",
        json!({ "threadId": gen_id, "knownRevision": loaded_rev }),
    )
    .await;
    assert_eq!(changed_load["ok"], true);
    assert!(changed_load["result"].get("notModified").is_none());
    assert_eq!(changed_load["result"]["id"], json!(gen_id));
    assert_eq!(changed_load["result"]["plan"], json!(true));
    assert!(changed_load["result"]["items"].as_array().is_some_and(|arr| arr.len() == 1));
    assert_ne!(changed_load["result"]["revision"].as_str(), Some(loaded_rev.as_str()));
}

#[test]
fn preview_proxy_security_helpers_rewrite_redirects_and_block_reserved_paths() {
    use super::preview_proxy::{
        is_reserved_control_path, rewrite_loopback_location, sanitize_upstream_set_cookie,
        strip_preview_cookie_from_header,
    };

    // Reserved Kite Remote control paths (raw, uppercase, double slash, traversal, percent-encoded).
    for path in [
        "/__kite_preview__/open",
        "/__kite_preview__/other",
        "/ws",
        "/ws/sub",
        "/api/v1/health",
        "/api/v1/session",
        "/api/v1/pair",
        "/api/v1/mobile/update",
        "/api/v1/workspace/file/raw",
        "/api/v1/threads/t1/attachments",
        "//api/v1/health",
        "/API/V1/SESSION",
        "/api/v1/../v1/health",
        "/%61pi/v1/pair",
        "/%2561pi/v1/health",
    ] {
        assert!(is_reserved_control_path(path), "expected reserved control path: {path}");
    }

    // Normal app paths (including app's own /api/* routes) must remain proxyable.
    for path in ["/", "/assets/main.js", "/@vite/client", "/_next/static/chunk.js", "/api/todos", "/api/v1/todos"] {
        assert!(!is_reserved_control_path(path), "expected non-reserved app path: {path}");
    }

    // Redirect rewrite preserves query/path, respects port boundaries, leaves external URLs untouched.
    assert_eq!(rewrite_loopback_location("http://localhost:5173/dashboard?tab=1", 5173), "/dashboard?tab=1");
    assert_eq!(rewrite_loopback_location("http://127.0.0.1:5173", 5173), "/");
    assert_eq!(rewrite_loopback_location("http://[::1]:5173?ok=1", 5173), "/?ok=1");
    assert_eq!(rewrite_loopback_location("HTTP://LOCALHOST:5173/login", 5173), "/login");
    assert_eq!(rewrite_loopback_location("http://localhost:51730/other", 5173), "http://localhost:51730/other");
    assert_eq!(rewrite_loopback_location("https://example.com/oauth", 5173), "https://example.com/oauth");
    assert_eq!(rewrite_loopback_location("/relative/path", 5173), "/relative/path");

    // Cookie stripping protects preview session token while preserving app cookies.
    assert_eq!(
        strip_preview_cookie_from_header("kite_preview_session=secret123; app_sid=abc; theme=dark"),
        Some("app_sid=abc; theme=dark".to_string())
    );
    assert_eq!(strip_preview_cookie_from_header("kite_preview_session=secret123"), None);

    // Upstream Set-Cookie cannot poison kite_preview_session and drops Domain=localhost.
    assert_eq!(sanitize_upstream_set_cookie("kite_preview_session=evil; Path=/"), None);
    assert_eq!(
        sanitize_upstream_set_cookie("app_pref=dark; Domain=localhost; Path=/; HttpOnly"),
        Some("app_pref=dark; Path=/; HttpOnly".to_string())
    );
}

async fn spawn_mock_preview_app() -> (u16, tokio::task::JoinHandle<()>) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock preview app");
    let port = listener.local_addr().unwrap().port();
    let handle = tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                break;
            };
            tokio::spawn(async move {
                let mut buf = vec![0u8; 16384];
                let Ok(n) = sock.read(&mut buf).await else {
                    return;
                };
                if n == 0 {
                    return;
                }
                let raw = String::from_utf8_lossy(&buf[..n]).to_string();
                let (head, body_part) = raw.split_once("\r\n\r\n").unwrap_or((&raw, ""));
                let mut lines = head.lines();
                let req_line = lines.next().unwrap_or("");
                let mut parts = req_line.split_whitespace();
                let method = parts.next().unwrap_or("GET");
                let target = parts.next().unwrap_or("/");
                let mut host_hdr = String::new();
                let mut cookie_hdr = String::new();
                for line in lines {
                    if let Some((k, v)) = line.split_once(':') {
                        if k.eq_ignore_ascii_case("host") {
                            host_hdr = v.trim().to_string();
                        } else if k.eq_ignore_ascii_case("cookie") {
                            cookie_hdr = v.trim().to_string();
                        }
                    }
                }

                let resp = match (method, target) {
                    ("GET", "/") => {
                        let html = format!(
                            "<!doctype html><html><head><title>Demo Vite App</title>\
                             <script type=\"module\" src=\"/@vite/client\"></script></head>\
                             <body>host={host_hdr};cookie={cookie_hdr}</body></html>"
                        );
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            html.len(),
                            html
                        )
                    }
                    ("GET", "/assets/app.js?v=1") => {
                        let js = "console.log('kite preview asset ok');";
                        format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: application/javascript\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            js.len(),
                            js
                        )
                    }
                    ("POST", "/api/items") => {
                        let reply = json!({ "method": method, "echo": body_part, "host": host_hdr }).to_string();
                        format!(
                            "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            reply.len(),
                            reply
                        )
                    }
                    ("OPTIONS", "/api/items") => {
                        "HTTP/1.1 204 No Content\r\nX-Upstream-Preflight: yes\r\nAccess-Control-Allow-Methods: GET, POST, OPTIONS\r\nConnection: close\r\n\r\n".to_string()
                    }
                    ("GET", "/redirect-local") => {
                        format!(
                            "HTTP/1.1 302 Found\r\nLocation: http://localhost:{port}/dashboard?tab=1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                    }
                    ("GET", "/redirect-ip") => {
                        format!(
                            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:{port}/settings\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                        )
                    }
                    ("GET", "/redirect-external") => {
                        "HTTP/1.1 302 Found\r\nLocation: https://example.com/auth\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".to_string()
                    }
                    ("GET", "/chunked") => {
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n5\r\nhello\r\n6\r\n world\r\n0\r\n\r\n".to_string()
                    }
                    ("GET", "/poison-cookie") => {
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nSet-Cookie: kite_preview_session=evil; Path=/\r\nSet-Cookie: app_pref=dark; Domain=localhost; Path=/\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok".to_string()
                    }
                    _ => {
                        "HTTP/1.1 404 Not Found\r\nContent-Type: text/plain\r\nContent-Length: 9\r\nConnection: close\r\n\r\nnot found".to_string()
                    }
                };
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });
    (port, handle)
}

#[tokio::test]
async fn preview_rpc_and_authenticated_reverse_proxy_end_to_end() {
    use tokio::io::AsyncWriteExt;

    let dir = TempDirGuard::new();
    let (auth, _events, addr, srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    // 1. Start mock Vite dev server, an unverified HTTP server, and a non-HTTP TCP listener.
    let (vite_port, vite_handle) = spawn_mock_preview_app().await;
    let (unverified_port, unverified_handle) = spawn_mock_preview_app().await;

    let raw_tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let non_http_port = raw_tcp.local_addr().unwrap().port();
    let non_http_handle = tokio::spawn(async move {
        while let Ok((mut s, _)) = raw_tcp.accept().await {
            let _ = s.write_all(b"NOT_HTTP_BANNER\r\n").await;
            let _ = s.shutdown().await;
        }
    });

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // 2. preview.start rejects port 0, privileged ports (<1024), gateway's own port, and unverified ports.
    for (id, bad_port) in [
        ("bad-0", 0u16),
        ("bad-80", 80u16),
        ("bad-self", addr.port()),
        ("bad-unverified", unverified_port),
    ] {
        let res = ws_rpc_call(
            &mut ws_tx,
            &mut ws_rx,
            id,
            "preview.start",
            json!({ "port": bad_port }),
        )
        .await;
        assert_eq!(res["ok"], false, "expected preview.start rejection for port {bad_port}: {res}");
        assert_eq!(res["error"]["code"], "invalid_params");
    }

    // 3. preview.servers discovers live HTTP dev server, excludes non-HTTP TCP and Kite's own port.
    let srv_res = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "disc-1",
        "preview.servers",
        json!({ "extraPorts": [vite_port, non_http_port, addr.port()] }),
    )
    .await;
    assert_eq!(srv_res["ok"], true, "srv_res={srv_res}");
    let servers = srv_res["result"]["servers"].as_array().unwrap();
    let found_vite = servers
        .iter()
        .find(|s| s["port"] == json!(vite_port))
        .expect("discovered mock Vite server");
    assert_eq!(found_vite["reachable"], json!(true));
    assert_eq!(found_vite["frameworkHint"], json!("Vite"));
    assert_eq!(found_vite["titleHint"], json!("Demo Vite App"));
    assert!(servers.iter().all(|s| s["port"] != json!(non_http_port)), "non-HTTP port must be excluded");
    assert!(servers.iter().all(|s| s["port"] != json!(addr.port())), "gateway self port must be excluded");

    // 4. preview.start succeeds for discovered port and returns 64-hex token + bootstrap metadata.
    let start_res = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "start-1",
        "preview.start",
        json!({ "port": vite_port }),
    )
    .await;
    assert_eq!(start_res["ok"], true, "start_res={start_res}");
    let session_id = start_res["result"]["sessionId"].as_str().unwrap().to_string();
    let preview_token = start_res["result"]["token"].as_str().unwrap().to_string();
    assert_eq!(preview_token.len(), 64);
    assert!(preview_token.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(start_res["result"]["port"], json!(vite_port));
    assert_eq!(start_res["result"]["frameworkHint"], json!("Vite"));
    assert_eq!(start_res["result"]["titleHint"], json!("Demo Vite App"));
    assert_eq!(start_res["result"]["cookieName"], json!("kite_preview_session"));
    assert_eq!(
        start_res["result"]["bootstrapPath"],
        json!(format!("/__kite_preview__/open?session={preview_token}"))
    );
    assert!(start_res["result"]["expiresAtUnixMs"].as_i64().unwrap() > super::auth::now_unix_ms());

    let client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .unwrap();
    let base = format!("http://{addr}");

    // 5. Unauthenticated requests MUST NEVER be proxied.
    let no_cookie = client.get(format!("{base}/")).send().await.unwrap();
    assert_eq!(no_cookie.status(), reqwest::StatusCode::NOT_FOUND);

    let bad_cookie = client
        .get(format!("{base}/"))
        .header("Cookie", format!("kite_preview_session={}", "0".repeat(64)))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_cookie.status(), reqwest::StatusCode::UNAUTHORIZED);

    let bad_open = client
        .get(format!("{base}/__kite_preview__/open?session=invalid"))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_open.status(), reqwest::StatusCode::UNAUTHORIZED);
    assert_eq!(bad_open.headers().get("cache-control").unwrap(), "no-store");

    // 6. Bootstrap route issues 302 -> / with HttpOnly SameSite=Lax cookie and no-store.
    let open_resp = client
        .get(format!("{base}/__kite_preview__/open?session={preview_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(open_resp.status(), reqwest::StatusCode::FOUND);
    assert_eq!(open_resp.headers().get("location").unwrap(), "/");
    assert_eq!(open_resp.headers().get("cache-control").unwrap(), "no-store");
    let set_cookie = open_resp.headers().get("set-cookie").unwrap().to_str().unwrap();
    assert!(set_cookie.contains(&format!("kite_preview_session={preview_token}")));
    assert!(set_cookie.contains("Path=/"));
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("SameSite=Lax"));

    let cookie_val = format!("kite_preview_session={preview_token}; app_sid=42");

    // 7. Authenticated root, asset, POST API, OPTIONS preflight, and chunked responses proxy cleanly.
    let root_resp = client
        .get(format!("{base}/"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(root_resp.status(), reqwest::StatusCode::OK);
    let root_body = root_resp.text().await.unwrap();
    assert!(root_body.contains("Demo Vite App"));
    assert!(root_body.contains(&format!("host=127.0.0.1:{vite_port}")), "Host header must be rewritten: {root_body}");
    assert!(root_body.contains("cookie=app_sid=42"), "app cookies preserved: {root_body}");
    assert!(!root_body.contains("kite_preview_session"), "preview session token must NOT leak upstream");

    let asset_resp = client
        .get(format!("{base}/assets/app.js?v=1"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(asset_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(asset_resp.headers().get("content-type").unwrap(), "application/javascript");
    assert_eq!(asset_resp.text().await.unwrap(), "console.log('kite preview asset ok');");

    let post_resp = client
        .post(format!("{base}/api/items"))
        .header("Cookie", &cookie_val)
        .header("Content-Type", "application/json")
        .body(r#"{"name":"kite"}"#)
        .send()
        .await
        .unwrap();
    assert_eq!(post_resp.status(), reqwest::StatusCode::CREATED);
    let post_json: Value = post_resp.json().await.unwrap();
    assert_eq!(post_json["method"], "POST");
    assert_eq!(post_json["echo"], r#"{"name":"kite"}"#);

    let opt_resp = client
        .request(reqwest::Method::OPTIONS, format!("{base}/api/items"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(opt_resp.status(), reqwest::StatusCode::NO_CONTENT);
    assert_eq!(opt_resp.headers().get("x-upstream-preflight").unwrap(), "yes");

    let chunked_resp = client
        .get(format!("{base}/chunked"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(chunked_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(chunked_resp.text().await.unwrap(), "hello world");

    // 8. Redirects from localhost / 127.0.0.1 are rewritten to relative paths; external redirects stay intact.
    let redir_local = client
        .get(format!("{base}/redirect-local"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(redir_local.status(), reqwest::StatusCode::FOUND);
    assert_eq!(redir_local.headers().get("location").unwrap(), "/dashboard?tab=1");

    let redir_ip = client
        .get(format!("{base}/redirect-ip"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(redir_ip.status(), reqwest::StatusCode::FOUND);
    assert_eq!(redir_ip.headers().get("location").unwrap(), "/settings");

    let redir_ext = client
        .get(format!("{base}/redirect-external"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(redir_ext.status(), reqwest::StatusCode::FOUND);
    assert_eq!(redir_ext.headers().get("location").unwrap(), "https://example.com/auth");

    // 9. Upstream Set-Cookie cannot overwrite kite_preview_session and drops Domain=localhost.
    let cookie_resp = client
        .get(format!("{base}/poison-cookie"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    let set_cookies: Vec<String> = cookie_resp
        .headers()
        .get_all("set-cookie")
        .iter()
        .filter_map(|v| v.to_str().ok().map(str::to_string))
        .collect();
    assert!(set_cookies.iter().all(|c| !c.contains("kite_preview_session")));
    assert_eq!(set_cookies, vec!["app_pref=dark; Path=/".to_string()]);

    // 10. Reserved Kite Remote control endpoints are NEVER proxied even with a valid preview cookie.
    let health_resp = client
        .get(format!("{base}/api/v1/health"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(health_resp.status(), reqwest::StatusCode::OK);
    let health_json: Value = health_resp.json().await.unwrap();
    assert_eq!(health_json["protocol"], "kite-remote/v1");

    let sess_no_bearer = client
        .get(format!("{base}/api/v1/session"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(sess_no_bearer.status(), reqwest::StatusCode::UNAUTHORIZED);

    for reserved in [
        "/api/v1/pair",
        "/api/v1/threads/t1/attachments",
        "/__kite_preview__/other",
        "//api/v1/health",
    ] {
        let r = client
            .get(format!("{base}{reserved}"))
            .header("Cookie", &cookie_val)
            .send()
            .await
            .unwrap();
        assert_eq!(
            r.status(),
            reqwest::StatusCode::NOT_FOUND,
            "reserved path {reserved} must never be proxied"
        );
    }

    // 11. preview.stop revokes the active session cookie immediately.
    let stop_res = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "stop-1",
        "preview.stop",
        json!({ "sessionId": session_id }),
    )
    .await;
    assert_eq!(stop_res["ok"], true);
    assert_eq!(stop_res["result"]["stopped"], json!(true));

    let after_stop = client
        .get(format!("{base}/"))
        .header("Cookie", &cookie_val)
        .send()
        .await
        .unwrap();
    assert_eq!(after_stop.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 12. Device revocation immediately invalidates active preview sessions bound to that device.
    let start2 = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "start-2",
        "preview.start",
        json!({ "port": vite_port }),
    )
    .await;
    assert_eq!(start2["ok"], true);
    let tok2 = start2["result"]["token"].as_str().unwrap().to_string();
    let ok2 = client
        .get(format!("{base}/"))
        .header("Cookie", format!("kite_preview_session={tok2}"))
        .send()
        .await
        .unwrap();
    assert_eq!(ok2.status(), reqwest::StatusCode::OK);

    assert!(auth.revoke_device(&device.id).unwrap());
    let after_revoke = client
        .get(format!("{base}/"))
        .header("Cookie", format!("kite_preview_session={tok2}"))
        .send()
        .await
        .unwrap();
    assert_eq!(after_revoke.status(), reqwest::StatusCode::UNAUTHORIZED);

    drop(srv);
    vite_handle.abort();
    unverified_handle.abort();
    non_http_handle.abort();
}

#[tokio::test]
async fn http_thread_attachments_staging_and_visual_proof_raw_containment() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let thread_id = format!("att-remote-{}", Uuid::new_v4().simple());
    // Valid 1x1 transparent PNG
    let png_b64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
    let expected_png_bytes = crate::chat_attachments::decode_base64(png_b64).unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}");
    let url = format!("{base}/api/v1/threads/{thread_id}/attachments");

    // 1. Unauthenticated upload rejected with 401.
    let unauth = client
        .post(&url)
        .json(&json!({
            "displayName": "shot.png",
            "mimeType": "image/png",
            "dataBase64": png_b64
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // 2. Invalid threadId segment rejected with 400.
    let bad_tid = client
        .post(format!("{base}/api/v1/threads/bad%20thread!/attachments"))
        .bearer_auth(&token)
        .json(&json!({
            "displayName": "shot.png",
            "mimeType": "image/png",
            "dataBase64": png_b64
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_tid.status(), reqwest::StatusCode::BAD_REQUEST);

    // 3. Unsupported MIME rejected with 415.
    let bad_mime = client
        .post(&url)
        .bearer_auth(&token)
        .json(&json!({
            "displayName": "vector.svg",
            "mimeType": "image/svg+xml",
            "dataBase64": png_b64
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_mime.status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // 4. Invalid base64 rejected with 400.
    let bad_b64 = client
        .post(&url)
        .bearer_auth(&token)
        .json(&json!({
            "displayName": "shot.png",
            "mimeType": "image/png",
            "dataBase64": "not!valid!base64"
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(bad_b64.status(), reqwest::StatusCode::BAD_REQUEST);

    // 5. Oversized payload (> 10 MiB decoded) rejected with 413.
    let oversized_b64 = "A".repeat((10 * 1024 * 1024 / 3) * 4 + 64);
    let too_big = client
        .post(&url)
        .bearer_auth(&token)
        .json(&json!({
            "displayName": "huge.png",
            "mimeType": "image/png",
            "dataBase64": oversized_b64
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(too_big.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

    // 6. Valid PNG staging returns 200 OK with StagedPayload and writes file under chat-attachments.
    let ok_resp = client
        .post(&url)
        .bearer_auth(&token)
        .json(&json!({
            "displayName": "mobile-capture",
            "mimeType": "image/png",
            "dataBase64": format!("data:image/png;base64,{png_b64}")
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(ok_resp.status(), reqwest::StatusCode::OK);
    let ok_json: Value = ok_resp.json().await.unwrap();
    assert_eq!(ok_json["ok"], json!(true));
    let attachment = &ok_json["attachment"];
    let resource_id = attachment["resourceId"].as_str().unwrap().to_string();
    let staged_path = attachment["path"].as_str().unwrap().to_string();
    assert_eq!(attachment["displayName"], json!("mobile-capture.png"));
    assert_eq!(attachment["mimeType"], json!("image/png"));
    assert_eq!(attachment["isDirectory"], json!(false));
    assert_eq!(attachment["byteSize"], json!(expected_png_bytes.len()));
    assert!(std::path::Path::new(&staged_path).is_file());

    // 7. GET /api/v1/workspace/file/raw resolves staged PNG by absolute path AND relative chat-attachments path.
    let raw_abs = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&staged_path)
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(raw_abs.status(), reqwest::StatusCode::OK);
    assert_eq!(raw_abs.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(raw_abs.headers().get("x-content-type-options").unwrap(), "nosniff");
    assert_eq!(raw_abs.bytes().await.unwrap().as_ref(), expected_png_bytes.as_slice());

    let rel_att_path = format!("chat-attachments/{thread_id}/{resource_id}/mobile-capture.png");
    let raw_rel = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&rel_att_path)
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(raw_rel.status(), reqwest::StatusCode::OK);
    assert_eq!(raw_rel.bytes().await.unwrap().as_ref(), expected_png_bytes.as_slice());

    // 8. Non-image files inside chat-attachments (e.g. .md or .txt) MUST be rejected with 415.
    let staged_dir = std::path::Path::new(&staged_path).parent().unwrap().to_path_buf();
    let att_md = staged_dir.join("secret-notes.md");
    std::fs::write(&att_md, "# do not serve markdown from chat-attachments").unwrap();
    let raw_att_md = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&att_md.to_string_lossy())
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(raw_att_md.status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // 9. Path traversal out of chat-attachments rejected with 400.
    let trav_att = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode("chat-attachments/../../outside.png")
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(trav_att.status(), reqwest::StatusCode::BAD_REQUEST);

    // 10. QA screenshot artifact directory (`%TEMP%/kite-android-qa`) serves raster PNG and rejects .md.
    let qa_dir = std::env::temp_dir().join("kite-android-qa");
    std::fs::create_dir_all(&qa_dir).unwrap();
    let qa_png = qa_dir.join(format!("qa-proof-{}.png", Uuid::new_v4().simple()));
    let qa_md = qa_dir.join(format!("qa-notes-{}.md", Uuid::new_v4().simple()));
    std::fs::write(&qa_png, &expected_png_bytes).unwrap();
    std::fs::write(&qa_md, "# qa markdown must not be served").unwrap();
    let _qa_png_guard = RemovePathGuard(qa_png.clone());
    let _qa_md_guard = RemovePathGuard(qa_md.clone());

    let qa_png_resp = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&qa_png.to_string_lossy())
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(qa_png_resp.status(), reqwest::StatusCode::OK);
    assert_eq!(qa_png_resp.bytes().await.unwrap().as_ref(), expected_png_bytes.as_slice());

    let qa_md_resp = client
        .get(format!(
            "{base}/api/v1/workspace/file/raw?path={}",
            super::auth::percent_encode(&qa_md.to_string_lossy())
        ))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(qa_md_resp.status(), reqwest::StatusCode::UNSUPPORTED_MEDIA_TYPE);

    // 11. thread.send validation rejects empty prompt without attachments AND rejects arbitrary unverified host paths,
    // while chat_attachments::parse_attachments resolves the staged payload cleanly.
    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let empty_send = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "send-empty",
        "thread.send",
        json!({ "threadId": thread_id, "prompt": "   " }),
    )
    .await;
    assert_eq!(empty_send["ok"], false);
    assert_eq!(empty_send["error"]["code"], "invalid_params");

    let repo_readme = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("README.md");
    let evil_path_send = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "send-evil",
        "thread.send",
        json!({
            "threadId": thread_id,
            "prompt": "read this",
            "attachments": [{ "resourceId": "not-staged", "path": repo_readme.to_string_lossy().to_string() }]
        }),
    )
    .await;
    assert_eq!(evil_path_send["ok"], false);
    assert_eq!(evil_path_send["error"]["code"], "invalid_params");

    // Verify parse_attachments resolves both full staged attachment object and attachmentIds array.
    let parsed_obj = crate::chat_attachments::parse_attachments(Some(&json!({
        "threadId": thread_id,
        "attachments": [attachment]
    })));
    assert_eq!(parsed_obj.len(), 1);
    assert_eq!(parsed_obj[0]["resourceId"], json!(resource_id));
    assert_eq!(parsed_obj[0]["path"], json!(staged_path));

    let parsed_ids = crate::chat_attachments::parse_attachments(Some(&json!({
        "threadId": thread_id,
        "attachmentIds": [resource_id]
    })));
    assert_eq!(parsed_ids.len(), 1);
    assert_eq!(parsed_ids[0]["path"], json!(staged_path));

    // Clean up staged attachment directory.
    crate::chat_attachments::release_staged_attachment(&thread_id, &resource_id);
    assert!(!std::path::Path::new(&staged_path).exists());
}

#[tokio::test]
async fn ws_campaign_and_agent_hitl_rpcs_and_evidence_auth() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Android HITL", "android")
        .unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    // Unauthenticated request to /api/v1/campaigns/evidence must be rejected with 401.
    let unauth = client
        .get(format!("{base}/api/v1/campaigns/evidence?sliceId=slice-1&artifactIndex=0"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    // Authenticated request missing sliceId must return 400.
    let missing_param = client
        .get(format!("{base}/api/v1/campaigns/evidence"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(missing_param.status(), reqwest::StatusCode::BAD_REQUEST);

    // Authenticated request for missing slice must return 400 or 404 (never 401/500).
    let missing_slice = client
        .get(format!("{base}/api/v1/campaigns/evidence?sliceId=missing-slice&artifactIndex=0"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert!(
        missing_slice.status() == reqwest::StatusCode::NOT_FOUND
            || missing_slice.status() == reqwest::StatusCode::BAD_REQUEST,
        "unexpected status for missing slice: {}",
        missing_slice.status()
    );

    // Connect WS and verify campaign.* + agent.suggestions.list + agent.items.list RPCs.
    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let campaigns = ws_rpc_call(&mut ws_tx, &mut ws_rx, "c1", "campaign.list", json!({})).await;
    assert_eq!(campaigns["ok"], true, "campaign.list failed: {campaigns}");
    assert!(campaigns["result"]["campaigns"].is_array());

    let digest = ws_rpc_call(&mut ws_tx, &mut ws_rx, "c2", "campaign.digest", json!({})).await;
    assert_eq!(digest["ok"], true, "campaign.digest failed: {digest}");

    let saved = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "c3",
        "campaign.save",
        json!({ "goal": "RPC Zero-Config Campaign" }),
    )
    .await;
    assert_eq!(saved["ok"], true, "campaign.save failed: {saved}");
    let cid = saved["result"]["campaign"]["id"]
        .as_str()
        .expect("saved campaign id")
        .to_string();

    let focused = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "c4",
        "campaign.upsert_focus",
        json!({ "campaignId": cid, "focus": { "title": "RPC Focus", "goal": "Focus via RPC" } }),
    )
    .await;
    assert_eq!(focused["ok"], true, "campaign.upsert_focus failed: {focused}");

    let accept_all = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "c5",
        "campaign.slice.accept_all",
        json!({ "campaignId": cid }),
    )
    .await;
    assert_eq!(accept_all["ok"], true, "campaign.slice.accept_all failed: {accept_all}");

    let launch_req = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "c6",
        "campaign.request_launch",
        json!({ "campaignId": cid, "message": "Launch via RPC test" }),
    )
    .await;
    assert_eq!(launch_req["ok"], true, "campaign.request_launch failed: {launch_req}");

    let _ = crate::agent_campaigns::delete_agent_campaign(Some(json!({ "campaignId": cid })));

    let suggestions = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "a1",
        "agent.suggestions.list",
        json!({ "agentId": "test-evolution-architect" }),
    )
    .await;
    assert_eq!(suggestions["ok"], true, "agent.suggestions.list failed: {suggestions}");

    let items = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "a2",
        "agent.items.list",
        json!({ "agentId": "test-evolution-architect" }),
    )
    .await;
    assert_eq!(items["ok"], true, "agent.items.list failed: {items}");
}

#[tokio::test]
async fn ws_agent_hitl_list_preserves_sensitive_approval_fields() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Android HITL", "android")
        .unwrap();

    let agent_id = format!("test-hitl-sens-{}", Uuid::new_v4().simple());
    let agents_root = crate::agent_mind::agents_root();
    struct AgentDirCleanup(PathBuf);
    impl Drop for AgentDirCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = AgentDirCleanup(agents_root.join(&agent_id));

    crate::agent_items::upsert_sensitive_approval_work_item_at(
        &agents_root,
        crate::agent_items::SensitiveApprovalWorkItemRequest {
            agent_id: agent_id.clone(),
            gate_kind: "worktree_merge_approval".to_string(),
            title: "Merge Swarm routine branch".to_string(),
            description: Some("Verified clean-room diff touching Swarm".to_string()),
            question: Some("Approve local merge?".to_string()),
            linked_thread_id: Some("thr-hitl-1".to_string()),
            approval_request_id: None,
            linked_routine_id: Some("rout-hitl-1".to_string()),
            sensitive_modules: vec!["Swarm".to_string()],
            target_paths: vec!["src-tauri/src/chat/swarm/state.rs".to_string()],
            command_preview: None,
            diff_stat: Some("1 file changed, 12 insertions(+)".to_string()),
            worktree_branch: Some("auto/routine-swarm-1".to_string()),
            worktree_path: None,
        },
    )
    .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    let items = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "s1",
        "agent.items.list",
        json!({ "agentId": agent_id }),
    )
    .await;
    assert_eq!(items["ok"], true, "agent.items.list failed: {items}");
    let row = &items["result"]["items"][0];
    assert_eq!(row["gateKind"], "worktree_merge_approval");
    assert_eq!(row["sensitiveModules"], json!(["Swarm"]));
    assert_eq!(
        row["targetPaths"],
        json!(["src-tauri/src/chat/swarm/state.rs"])
    );
    assert_eq!(row["diffStat"], "1 file changed, 12 insertions(+)");
    assert_eq!(items["result"]["summary"]["sensitiveApprovalCount"], 1);
    assert_eq!(
        items["result"]["summary"]["sensitiveModules"],
        json!(["Swarm"])
    );
}

#[tokio::test]
async fn ws_voice_realtime_start_rejects_when_desktop_session_active_and_isolates_stop() {
    use tokio::net::TcpListener;

    struct RealtimeDisconnectGuard;
    impl Drop for RealtimeDisconnectGuard {
        fn drop(&mut self) {
            crate::voice_realtime::disconnect_realtime();
        }
    }
    crate::voice_realtime::disconnect_realtime();
    let _rt_guard = RealtimeDisconnectGuard;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let rt_addr = listener.local_addr().unwrap();
    let (close_tx, close_rx) = tokio::sync::oneshot::channel::<()>();
    let mock_rt_server = tokio::spawn(async move {
        if let Ok((stream, _)) = listener.accept().await {
            if let Ok(ws) = tokio_tungstenite::accept_async(stream).await {
                let (mut tx, mut rx) = ws.split();
                tokio::select! {
                    _ = close_rx => {
                        let _ = tx.close().await;
                    }
                    _ = async {
                        while let Some(Ok(_)) = rx.next().await {}
                    } => {}
                }
            }
        }
    });

    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_device, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // Desktop-owned realtime session (capture_local_mic=true) blocks start, audio, truncate, and stop from mobile.
    crate::voice_realtime::install_test_realtime_handle(true);
    assert!(crate::voice_realtime::is_realtime_desktop_active());

    let desktop_audio_blocked = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-audio-blocked",
        "voice.realtime.audio",
        json!({ "pcm16Base64": "AAAA" }),
    )
    .await;
    assert_eq!(desktop_audio_blocked["result"]["ok"], json!(false));
    assert_eq!(desktop_audio_blocked["result"]["error"], json!("desktop_voice_session_active"));

    let desktop_trunc_blocked = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-trunc-blocked",
        "voice.realtime.truncate",
        json!({ "itemId": "item-1", "audioEndMs": 120 }),
    )
    .await;
    assert_eq!(desktop_trunc_blocked["result"]["ok"], json!(false));
    assert_eq!(desktop_trunc_blocked["result"]["error"], json!("desktop_voice_session_active"));

    let desktop_stop_blocked = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-stop-blocked",
        "voice.realtime.stop",
        json!({}),
    )
    .await;
    assert_eq!(desktop_stop_blocked["result"]["ok"], json!(false));
    assert_eq!(desktop_stop_blocked["result"]["error"], json!("desktop_voice_session_active"));
    assert!(
        crate::voice_realtime::is_realtime_desktop_active(),
        "mobile voice.realtime.stop must not disconnect an active desktop realtime session"
    );

    crate::voice_realtime::disconnect_realtime();

    // Remote-owned session (capture_local_mic=Some(false)) blocks concurrent start but allows remote stop.
    let connect_res = crate::voice_realtime::voice_realtime_connect(
        Some(format!("ws://{rt_addr}/v1/realtime")),
        Some("Ara".to_string()),
        Some("Remote realtime session".to_string()),
        None,
        None,
        None,
        None,
        Some("xai".to_string()),
        Some("xai-test-key".to_string()),
        None,
        Some(false),
        None,
        None,
        None, None,
    )
    .await;
    assert_eq!(connect_res["ok"], json!(true), "connect_res={connect_res}");
    assert!(crate::voice_realtime::is_realtime_connected());
    assert!(!crate::voice_realtime::is_realtime_desktop_active());

    let blocked = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-start-blocked",
        "voice.realtime.start",
        json!({ "provider": "xai" }),
    )
    .await;
    assert_eq!(blocked["ok"], json!(true), "blocked={blocked}");
    assert_eq!(blocked["result"]["ok"], json!(false));
    assert_eq!(
        blocked["result"]["error"],
        json!("desktop_voice_session_active")
    );
    assert_eq!(blocked["result"]["status"]["connected"], json!(true));
    assert_eq!(blocked["result"]["status"]["provider"], json!("xai"));
    assert!(
        crate::voice_realtime::is_realtime_connected(),
        "active realtime session must remain connected when mobile start is rejected"
    );

    let stopped = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-stop",
        "voice.realtime.stop",
        json!({}),
    )
    .await;
    assert_eq!(stopped["ok"], json!(true));
    assert_eq!(stopped["result"]["ok"], json!(true));
    assert!(!crate::voice_realtime::is_realtime_connected());

    // Once disconnected, voice.realtime.start reaches voice_realtime_connect(..., capture_local_mic=false)
    // and reports missing_credentials cleanly in isolated test vault without touching desktop mic.
    let unconfigured = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "rt-start-unconfigured",
        "voice.realtime.start",
        json!({ "provider": "xai" }),
    )
    .await;
    assert_eq!(unconfigured["ok"], json!(true), "unconfigured={unconfigured}");
    assert_eq!(unconfigured["result"]["ok"], json!(false));
    assert_eq!(
        unconfigured["result"]["error"],
        json!("missing_credentials")
    );
    assert_eq!(unconfigured["result"]["status"]["connected"], json!(false));

    let _ = close_tx.send(());
    mock_rt_server.abort();
}

fn make_rpc_test_ctx() -> crate::remote::rpc::RpcContext {
    let auth = Arc::new(AuthStore::new(
        std::env::temp_dir().join(format!("kite_rpc_v2_{}.json", uuid::Uuid::new_v4())),
    ));
    let device_id = pair_full_scope_test_device(&auth, "RPC v2 Test");
    crate::remote::rpc::RpcContext {
        auth,
        events: RemoteEventBus::new(),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id,
        preview_sessions: Arc::new(crate::remote::preview_proxy::PreviewSessionStore::new()),
    }
}

#[tokio::test]
async fn v2_locale_sync_bootstrap_and_set_locale_validation() {
    let ctx = make_rpc_test_ctx();
    let _ = crate::remote::set_app_locale("en", "test");
    let mut rx = ctx.events.subscribe_events();

    let boot = crate::remote::rpc::dispatch_method(&ctx, "system.bootstrap", json!({}))
        .await
        .expect("system.bootstrap should succeed");
    assert_eq!(boot["locale"], json!("en"));
    assert_eq!(boot["voiceCapabilities"]["sttStreaming"], json!(true));
    assert_eq!(boot["voiceCapabilities"]["voiceModeV2"], json!(true));
    assert_eq!(boot["voiceCapabilities"]["proactiveRadar"], json!(true));

    let invalid = crate::remote::rpc::dispatch_method(
        &ctx,
        "system.set_locale",
        json!({ "locale": "fr" }),
    )
    .await;
    assert!(invalid.is_err());
    assert_eq!(invalid.unwrap_err().code, "invalid_params");

    let res = crate::remote::rpc::dispatch_method(
        &ctx,
        "system.set_locale",
        json!({ "locale": "es" }),
    )
    .await
    .expect("system.set_locale es should succeed");
    assert_eq!(res, json!({ "ok": true, "locale": "es" }));
    assert_eq!(crate::remote::current_app_locale(), "es");

    let ev = tokio::time::timeout(std::time::Duration::from_secs(1), rx.recv())
        .await
        .expect("event timeout")
        .expect("broadcast recv");
    assert_eq!(ev.event, "system.locale_changed");
    assert_eq!(ev.payload["locale"], json!("es"));
    assert_eq!(ev.payload["source"], json!("remote"));

    let _ = crate::remote::set_app_locale("en", "test");
}

#[tokio::test]
async fn v2_context_summary_and_throttled_context_updated() {
    let ctx = make_rpc_test_ctx();
    let mut rx = ctx.events.subscribe_events();

    let summary = crate::remote::rpc::dispatch_method(&ctx, "context.summary", json!({}))
        .await
        .expect("context.summary should succeed");
    assert!(summary.get("ledger").is_some(), "summary={summary}");
    assert!(summary["ledger"].get("totalRequests").is_some());
    assert!(summary["ledger"].get("totalTokensSaved").is_some());
    assert!(summary["ledger"].get("activeCcrCount").is_some());
    assert!(summary["ledger"].get("savedTokens30d").is_some());

    assert!(ctx
        .events
        .publish_context_updated_at(Some("ws-1"), json!({ "reason": "a" }), 10_000));
    assert!(!ctx
        .events
        .publish_context_updated_at(Some("ws-1"), json!({ "reason": "b" }), 10_500));
    assert!(ctx
        .events
        .publish_context_updated_at(Some("ws-2"), json!({ "reason": "c" }), 10_500));
    assert!(ctx
        .events
        .publish_context_updated_at(Some("ws-1"), json!({ "reason": "d" }), 13_001));

    let ev1 = rx.recv().await.unwrap();
    let ev2 = rx.recv().await.unwrap();
    let ev3 = rx.recv().await.unwrap();
    assert_eq!(ev1.event, "context.updated");
    assert_eq!(ev1.payload["workspaceId"], json!("ws-1"));
    assert_eq!(ev2.payload["workspaceId"], json!("ws-2"));
    assert_eq!(ev3.payload["reason"], json!("d"));
}

#[tokio::test]
async fn v2_roadmap_snapshot_and_project_memory_rpcs() {
    struct RegisterWorkspacePathGuard(String);
    impl Drop for RegisterWorkspacePathGuard {
        fn drop(&mut self) {
            let mut map = crate::persist::paths().lock().unwrap_or_else(|e| e.into_inner());
            map.remove(&self.0);
        }
    }

    let temp = TempDirGuard::new();
    let outside = TempDirGuard::new();
    let ws_id = format!("remote-v2-ws-{}", uuid::Uuid::new_v4());
    {
        let mut map = crate::persist::paths().lock().unwrap_or_else(|e| e.into_inner());
        map.insert(ws_id.clone(), temp.0.to_string_lossy().to_string());
    }
    let _ws_guard = RegisterWorkspacePathGuard(ws_id);

    std::fs::create_dir_all(temp.0.join("odd").join("tasks")).unwrap();
    std::fs::write(
        temp.0.join("odd").join("tasks").join("demo.md"),
        "# Demo ODD\n\nStatus: in_progress\nModule: core\n\n## Tasks\n\n- [ ] **T1**: Do thing\n",
    )
    .unwrap();
    let ctx = make_rpc_test_ctx();
    let cwd_str = temp.0.to_string_lossy().to_string();

    let outside_err = crate::remote::rpc::dispatch_method(
        &ctx,
        "roadmap.snapshot",
        json!({ "cwd": outside.0.to_string_lossy().to_string() }),
    )
    .await;
    assert!(outside_err.is_err());
    assert_eq!(outside_err.unwrap_err().code, "invalid_params");

    let compact = crate::remote::rpc::dispatch_method(
        &ctx,
        "roadmap.snapshot",
        json!({ "cwd": cwd_str }),
    )
    .await
    .expect("roadmap.snapshot default should succeed");
    assert_eq!(compact["includeOdds"], json!(false));
    if let Some(mods) = compact["modules"].as_array() {
        for m in mods {
            assert_eq!(m["linkedOdds"], json!([]));
        }
    }

    let full = crate::remote::rpc::dispatch_method(
        &ctx,
        "roadmap.snapshot",
        json!({ "cwd": temp.0.to_string_lossy().to_string(), "includeOdds": true }),
    )
    .await
    .expect("roadmap.snapshot includeOdds=true should succeed");
    assert_eq!(full["includeOdds"], json!(true));

    let mem_ctx = crate::remote::rpc::dispatch_method(
        &ctx,
        "project_memory.context",
        json!({ "cwd": temp.0.to_string_lossy().to_string(), "maxChars": 999999 }),
    )
    .await
    .expect("project_memory.context should succeed");
    assert!(mem_ctx.get("projectKey").is_some());
    assert!(mem_ctx.get("markdown").is_some());

    let mem_search = crate::remote::rpc::dispatch_method(
        &ctx,
        "project_memory.search",
        json!({ "cwd": temp.0.to_string_lossy().to_string(), "query": "demo", "limit": 200 }),
    )
    .await
    .expect("project_memory.search should succeed");
    assert!(mem_search.get("observations").is_some());
}

#[tokio::test]
async fn v2_thread_summary_changed_files_mark_read_and_fast_load() {
    let tid = format!("remote-v2-thread-{}", uuid::Uuid::new_v4());
    let _cleanup = RemoveThreadGuard(Some(tid.clone()));
    let thread_json = json!({
        "id": tid,
        "title": "Fast Load V2",
        "revision": "rev-v2-1",
        "status": "idle",
        "unread": true,
        "provider": "antigravity",
        "items": [
            { "id": "i1", "kind": "user", "text": "hello" },
            { "id": "i2", "kind": "assistant", "text": "working" },
            {
                "id": "i3",
                "kind": "diff",
                "filePath": "src/app.ts",
                "diff": "diff --git a/src/app.ts b/src/app.ts\n+const a = 1;\n-const a = 0;\n"
            }
        ],
        "subagentRuns": [
            {
                "subagentId": "sub-1",
                "status": "finished",
                "changedFilesSummary": {
                    "filesCount": 1,
                    "addedLines": 2,
                    "removedLines": 1,
                    "paths": ["src/sub.ts"],
                    "files": [{ "path": "src/sub.ts", "additions": 2, "deletions": 1 }]
                }
            }
        ],
        "createdAtUnixMs": 1000,
        "updatedAtUnixMs": 2000
    });
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(thread_json.clone());
    }

    let summary = crate::chat::summary_of(&thread_json).expect("summary_of should succeed");
    assert!(
        summary.get("changedFilesSummary").is_some_and(|v| !v.is_null()),
        "summary_of must include aggregated changedFilesSummary: {summary}"
    );
    assert!(summary["changedFilesSummary"]["filesCount"].as_u64().unwrap_or(0) >= 1);

    let ctx = make_rpc_test_ctx();
    let mut rx = ctx.events.subscribe_events();

    let fast = crate::remote::rpc::dispatch_method(
        &ctx,
        "thread.load",
        json!({ "threadId": tid, "tailItems": 1, "includeSubagentFiles": false }),
    )
    .await
    .expect("thread.load fast should succeed");
    assert_eq!(fast["truncated"], json!(true));
    assert_eq!(fast["totalItems"], json!(3));
    assert_eq!(fast["items"].as_array().map(|a| a.len()), Some(1));
    assert_eq!(fast["items"][0]["id"], json!("i3"));
    let fast_earlier = fast["earlierTurnIndex"]
        .as_array()
        .expect("remote tail-sliced thread must expose earlierTurnIndex");
    assert_eq!(fast_earlier.len(), 1);
    assert_eq!(fast_earlier[0]["userItemId"], json!("i1"));
    assert_eq!(fast_earlier[0]["promptText"], json!("hello"));
    assert_eq!(fast_earlier[0]["assistantPreview"], json!("working"));
    assert_eq!(
        fast["changedFilesSummary"],
        json!([
            { "path": "src/app.ts", "additions": 1, "deletions": 1 },
            { "path": "src/sub.ts", "additions": 2, "deletions": 1 }
        ])
    );
    assert_eq!(fast["earlierChangedFilesSummary"], json!([]));
    assert!(fast["subagentRuns"][0]["changedFilesSummary"].get("files").is_none());
    assert_eq!(
        fast["subagentRuns"][0]["changedFilesSummary"]["filesCount"],
        json!(1)
    );

    let full = crate::remote::rpc::dispatch_method(
        &ctx,
        "thread.load",
        json!({ "threadId": tid }),
    )
    .await
    .expect("thread.load full should succeed");
    assert_eq!(full["truncated"], json!(false));
    assert_eq!(full["totalItems"], json!(3));
    assert_eq!(full["items"].as_array().map(|a| a.len()), Some(3));
    assert!(full.get("earlierTurnIndex").is_none());
    assert!(full["subagentRuns"][0]["changedFilesSummary"].get("files").is_some());

    let mark_res = crate::remote::rpc::dispatch_method(
        &ctx,
        "thread.mark_read",
        json!({ "threadId": tid }),
    )
    .await
    .expect("thread.mark_read should succeed");
    assert_eq!(mark_res["ok"], json!(true));
    assert_eq!(mark_res["unread"], json!(false));

    let ev = tokio::time::timeout(std::time::Duration::from_secs(1), rx.recv())
        .await
        .expect("event timeout")
        .expect("broadcast recv");
    assert_eq!(ev.event, "thread.summary_updated");
    assert_eq!(ev.payload["threadId"], json!(tid));
}

#[tokio::test]
async fn v2_voice_proactive_resolve_and_realtime_rpcs() {
    let ctx = make_rpc_test_ctx();
    let forbidden = crate::remote::rpc::dispatch_method(
        &ctx,
        "voice.proactive.resolve",
        json!({ "operation": "accept_campaign_slice", "sliceId": "s1" }),
    )
    .await;
    assert!(forbidden.is_err());
    assert_eq!(forbidden.unwrap_err().code, "invalid_params");

    let unconfirmed = crate::remote::rpc::dispatch_method(
        &ctx,
        "voice.proactive.resolve",
        json!({ "operation": "approve_campaign_proposal", "sliceId": "s1" }),
    )
    .await;
    assert!(unconfirmed.is_err());
    assert_eq!(unconfirmed.unwrap_err().code, "invalid_params");

    let send_text = crate::remote::rpc::dispatch_method(
        &ctx,
        "voice.realtime.send_text",
        json!({ "text": "hello" }),
    )
    .await
    .expect("voice.realtime.send_text should return structured response");
    assert_eq!(send_text["ok"], json!(false));

    let tool_res = crate::remote::rpc::dispatch_method(
        &ctx,
        "voice.realtime.tool_result",
        json!({ "callId": "call-1", "outputJson": "{}" }),
    )
    .await
    .expect("voice.realtime.tool_result should return structured response");
    assert_eq!(tool_res["ok"], json!(false));
}

#[tokio::test]
async fn v2_config_snapshot_and_apply_dry_run_rpc_round_trip() {
    let ctx = make_rpc_test_ctx();

    let snapshot = crate::remote::rpc::dispatch_method(&ctx, "config.snapshot", json!({}))
        .await
        .expect("config.snapshot RPC should succeed");
    assert_eq!(snapshot["schemaVersion"], json!(1));
    assert!(snapshot["agents"].is_array());
    assert!(snapshot["playbooks"].is_array());
    assert!(snapshot["campaigns"].is_array());
    assert!(snapshot["preferences"].is_object());

    let dry_run = crate::remote::rpc::dispatch_method(
        &ctx,
        "config.apply",
        json!({
            "snapshot": snapshot,
            "mode": "merge",
            "dryRun": true
        }),
    )
    .await
    .expect("config.apply dryRun RPC should succeed");
    assert_eq!(dry_run["applied"], json!(false));
    assert_eq!(dry_run["dryRun"], json!(true));
    assert!(dry_run["counts"].is_object());

    let bad_mode = crate::remote::rpc::dispatch_method(
        &ctx,
        "config.apply",
        json!({
            "snapshot": {
                "schemaVersion": 1,
                "exportedAtUnixMs": 1,
                "sourceHostName": "mock-node",
                "agents": [],
                "playbooks": [],
                "campaigns": [],
                "preferences": {}
            },
            "mode": "invalid-mode",
            "dryRun": true
        }),
    )
    .await;
    assert!(bad_mode.is_err());
    assert_eq!(bad_mode.unwrap_err().code, "invalid_params");
}

#[tokio::test]
async fn t6_routine_rpcs_route_and_validate_params() {
    let ctx = make_rpc_test_ctx();

    let listed = crate::remote::rpc::dispatch_method(&ctx, "routine.list", json!({}))
        .await
        .expect("routine.list should succeed");
    assert_eq!(listed["schemaVersion"], json!(1));
    assert!(listed["routines"].is_array());
    assert!(listed["agentRevisions"].is_array());

    let run_missing_id = crate::remote::rpc::dispatch_method(&ctx, "routine.run", json!({}))
        .await
        .expect_err("routine.run without routineId should fail");
    assert_eq!(run_missing_id.code, "invalid_params");

    let run_bad_id = crate::remote::rpc::dispatch_method(
        &ctx,
        "routine.run",
        json!({ "routineId": "not-a-uuid" }),
    )
    .await
    .expect_err("routine.run with non-uuid routineId should fail");
    assert_eq!(run_bad_id.code, "invalid_params");

    let missing_routine_id = Uuid::new_v4().to_string();
    let missing_agent_id = Uuid::new_v4().to_string();
    let fake_rev = "0".repeat(64);
    let run_unknown = crate::remote::rpc::dispatch_method(
        &ctx,
        "routine.run",
        json!({
            "agentId": missing_agent_id,
            "routineId": missing_routine_id,
            "expectedRevision": fake_rev
        }),
    )
    .await
    .expect_err("routine.run on unknown routine should return error");
    assert!(
        matches!(run_unknown.code.as_str(), "routine_not_found" | "routine_conflict"),
        "unexpected code: {}",
        run_unknown.code
    );

    let toggle_missing_id = crate::remote::rpc::dispatch_method(
        &ctx,
        "routine.toggle",
        json!({ "enabled": true }),
    )
    .await
    .expect_err("routine.toggle without routineId should fail");
    assert_eq!(toggle_missing_id.code, "invalid_params");

    let toggle_missing_enabled = crate::remote::rpc::dispatch_method(
        &ctx,
        "routine.toggle",
        json!({ "routineId": Uuid::new_v4().to_string() }),
    )
    .await
    .expect_err("routine.toggle without enabled should fail");
    assert_eq!(toggle_missing_enabled.code, "invalid_params");

    let toggle_unknown = crate::remote::rpc::dispatch_method(
        &ctx,
        "routine.toggle",
        json!({
            "agentId": Uuid::new_v4().to_string(),
            "routineId": Uuid::new_v4().to_string(),
            "expectedRevision": "0".repeat(64),
            "enabled": false
        }),
    )
    .await
    .expect_err("routine.toggle on unknown routine should return error");
    assert!(
        matches!(toggle_unknown.code.as_str(), "routine_not_found" | "routine_conflict"),
        "unexpected code: {}",
        toggle_unknown.code
    );
}

#[tokio::test]
async fn t6_agent_skills_rpcs_list_toggle_set_flags_and_rollback() {
    let ctx = make_rpc_test_ctx();
    let agent_id = Uuid::new_v4().to_string();
    let agents_root = crate::agent_mind::agents_root();
    struct AgentDirCleanup(PathBuf);
    impl Drop for AgentDirCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = AgentDirCleanup(agents_root.join(&agent_id));

    let v1_source = "---\nname: Deploy Gate\ndescription: Verify checks before shipping.\n---\nRun focused tests.\n";
    let v2_source = "---\nname: Deploy Gate\ndescription: Verify checks before shipping.\n---\nRun focused tests.\nRun design gate.\n";
    crate::agent_mind::skills::create_skill_package_at(
        &agents_root,
        &agent_id,
        "deploy-gate",
        v1_source,
        "agent",
        Some("initial"),
    )
    .expect("create skill");
    let patched = crate::agent_mind::skills::patch_skill_package_at(
        &agents_root,
        &agent_id,
        "deploy-gate",
        v2_source,
        "agent",
        Some("add design gate"),
    )
    .expect("patch skill");
    let patch_entry_id = match patched {
        crate::agent_mind::skills::SkillWriteOutcome::Committed { entry, .. } => entry.entry_id,
        crate::agent_mind::skills::SkillWriteOutcome::Staged { .. } => panic!("expected committed patch"),
    };

    let listed = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.list",
        json!({ "agentId": agent_id }),
    )
    .await
    .expect("agent.skills.list should succeed");
    assert_eq!(listed["agentId"], json!(agent_id));
    let skills = listed["skills"].as_array().unwrap();
    assert_eq!(skills.len(), 1);
    assert_eq!(skills[0]["id"], json!("deploy-gate"));
    assert_eq!(skills[0]["latestLedgerEntry"]["entryId"], json!(patch_entry_id));
    assert_eq!(listed["ledgerEntries"].as_array().map(|a| a.len()), Some(2));

    let toggled_off = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.toggle",
        json!({ "agentId": agent_id, "skillId": "deploy-gate", "enabled": false }),
    )
    .await
    .expect("agent.skills.toggle false should succeed");
    assert_eq!(toggled_off["skills"][0]["enabled"], json!(false));

    let bad_flags = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.set_flags",
        json!({ "agentId": agent_id, "skillId": "deploy-gate" }),
    )
    .await
    .expect_err("set_flags with no flags should fail");
    assert_eq!(bad_flags.code, "invalid_params");

    let flagged = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.set_flags",
        json!({
            "agentId": agent_id,
            "skillId": "deploy-gate",
            "locked": true,
            "pinned": true,
            "alwaysInline": true,
            "state": "active"
        }),
    )
    .await
    .expect("agent.skills.set_flags should succeed");
    assert_eq!(flagged["ok"], json!(true));
    assert_eq!(flagged["skill"]["locked"], json!(true));
    assert_eq!(flagged["skill"]["pinned"], json!(true));
    assert_eq!(flagged["skill"]["alwaysInline"], json!(true));

    let bad_mode = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.rollback",
        json!({ "agentId": agent_id, "entryId": patch_entry_id, "mode": "bad_mode" }),
    )
    .await
    .expect_err("rollback with unsupported mode should fail");
    assert_eq!(bad_mode.code, "invalid_params");

    let rolled = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.skills.rollback",
        json!({ "agentId": agent_id, "entryId": patch_entry_id, "mode": "revert_entry_change" }),
    )
    .await
    .expect("agent.skills.rollback should succeed");
    assert_eq!(rolled["rolledBack"], json!(true));
    assert_eq!(rolled["skillId"], json!("deploy-gate"));
}

#[tokio::test]
async fn t6_agent_pending_writes_rpcs_list_approve_reject_and_emit() {
    let ctx = make_rpc_test_ctx();
    let mut rx = ctx.events.subscribe_events();
    let agent_id = Uuid::new_v4().to_string();
    let agents_root = crate::agent_mind::agents_root();
    struct AgentDirCleanup(PathBuf);
    impl Drop for AgentDirCleanup {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _cleanup = AgentDirCleanup(agents_root.join(&agent_id));

    let w1 = crate::agent_mind::pending_writes::stage_pending_write_at(
        &agents_root,
        &agent_id,
        crate::agent_mind::pending_writes::NewPendingMindWrite {
            target_kind: "topic".to_string(),
            target_id: "release-checklist".to_string(),
            action: "replace".to_string(),
            summary: "Add release check".to_string(),
            diff_preview: "+ Always verify ipc".to_string(),
            proposed_content: "# Release Checklist\n- Always verify ipc\n".to_string(),
            origin: "review".to_string(),
            reason: Some("distilled".to_string()),
        },
    )
    .expect("stage w1");
    let w2 = crate::agent_mind::pending_writes::stage_pending_write_at(
        &agents_root,
        &agent_id,
        crate::agent_mind::pending_writes::NewPendingMindWrite {
            target_kind: "topic".to_string(),
            target_id: "style-notes".to_string(),
            action: "replace".to_string(),
            summary: "Update style note".to_string(),
            diff_preview: "+ Keep concise".to_string(),
            proposed_content: "# Style\n- Keep concise\n".to_string(),
            origin: "review".to_string(),
            reason: None,
        },
    )
    .expect("stage w2");

    let bad_status = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.pending_writes.list",
        json!({ "agentId": agent_id, "status": "bogus" }),
    )
    .await
    .expect_err("invalid status should fail");
    assert_eq!(bad_status.code, "invalid_params");

    let listed = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.pending_writes.list",
        json!({ "agentId": agent_id, "status": "pending" }),
    )
    .await
    .expect("pending_writes.list should succeed");
    assert_eq!(listed["pendingCount"], json!(2));
    assert_eq!(listed["entries"].as_array().map(|a| a.len()), Some(2));

    let approved = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.pending_writes.approve",
        json!({ "agentId": agent_id, "writeId": w1.id }),
    )
    .await
    .expect("pending_writes.approve should succeed");
    assert_eq!(approved["ok"], json!(true));
    assert_eq!(approved["entry"]["status"], json!("approved"));
    assert_eq!(approved["pendingCount"], json!(1));

    let ev1 = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("ev1 timeout")
        .expect("ev1 recv");
    assert_eq!(ev1.event, "agent_pending_writes_changed");
    assert_eq!(ev1.payload["agentId"], json!(agent_id));
    assert_eq!(ev1.payload["pendingCount"], json!(1));

    let rejected = crate::remote::rpc::dispatch_method(
        &ctx,
        "agent.pending_writes.reject",
        json!({ "agentId": agent_id, "writeId": w2.id }),
    )
    .await
    .expect("pending_writes.reject should succeed");
    assert_eq!(rejected["ok"], json!(true));
    assert_eq!(rejected["entry"]["status"], json!("rejected"));
    assert_eq!(rejected["pendingCount"], json!(0));

    let ev2 = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("ev2 timeout")
        .expect("ev2 recv");
    assert_eq!(ev2.event, "agent_pending_writes_changed");
    assert_eq!(ev2.payload["pendingCount"], json!(0));
}

#[test]
fn t6_system_estop_rpcs_and_governance_event_forwarding() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build current_thread runtime");

    rt.block_on(async {
        let _ = crate::estop::resume_estop_inner();
        let ctx = make_rpc_test_ctx();
        let mut rx = ctx.events.subscribe_events();

        let status0 = crate::remote::rpc::dispatch_method(&ctx, "system.estop.status", json!({}))
            .await
            .expect("system.estop.status should succeed");
        assert_eq!(status0["active"], json!(false));

        let bad_activate = crate::remote::rpc::dispatch_method(
            &ctx,
            "system.estop.activate",
            json!({ "reason": 123 }),
        )
        .await
        .expect_err("non-string reason should fail");
        assert_eq!(bad_activate.code, "invalid_params");

        let activated = crate::remote::rpc::dispatch_method(
            &ctx,
            "system.estop.activate",
            json!({ "reason": "Mobile emergency halt", "activatedBy": "mobile" }),
        )
        .await
        .expect("system.estop.activate should succeed");
        assert_eq!(activated["active"], json!(true));
        assert_eq!(activated["reason"], json!("Mobile emergency halt"));
        assert_eq!(activated["activatedBy"], json!("mobile"));

        let ev_act = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("estop activate event timeout")
            .expect("estop activate event recv");
        assert_eq!(ev_act.event, "estop_changed");
        assert_eq!(ev_act.payload["active"], json!(true));

        let resumed = crate::remote::rpc::dispatch_method(&ctx, "system.estop.resume", json!({}))
            .await
            .expect("system.estop.resume should succeed");
        assert_eq!(resumed["active"], json!(false));

        let ev_res = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("estop resume event timeout")
            .expect("estop resume event recv");
        assert_eq!(ev_res.event, "estop_changed");
        assert_eq!(ev_res.payload["active"], json!(false));

        assert!(ctx.events.forward_internal_governance_event(
            "kite:estop-changed",
            json!({ "active": true, "reason": "Bridge test" })
        ));
        assert!(ctx.events.forward_internal_governance_event(
            "kite:agent-pending-writes-changed",
            json!({ "agentId": "ag-1", "pendingCount": 3 })
        ));
        assert!(ctx.events.forward_internal_governance_event(
            "kite:agent-learning-review-finished",
            json!({ "agentId": "ag-1", "status": "completed", "appliedCount": 1, "stagedCount": 2 })
        ));
        assert!(!ctx.events.forward_internal_governance_event("kite:unrelated", json!({})));

        let e1 = rx.recv().await.unwrap();
        let e2 = rx.recv().await.unwrap();
        let e3 = rx.recv().await.unwrap();
        assert_eq!(e1.event, "estop_changed");
        assert_eq!(e1.payload["reason"], json!("Bridge test"));
        assert_eq!(e2.event, "agent_pending_writes_changed");
        assert_eq!(e2.payload["pendingCount"], json!(3));
        assert_eq!(e3.event, "agent_learning_review_finished");
        assert_eq!(e3.payload["stagedCount"], json!(2));
    });
}

#[test]
fn thread_send_forwards_client_message_id_and_deduplicates_active_retry() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build current_thread runtime");
    rt.block_on(async {
        let tid = format!("t-cmid-{}", uuid::Uuid::new_v4());
        let run_id = format!("run-cmid-{}", uuid::Uuid::new_v4());
        let client_msg_id = "mobile-msg-12345";

        let normalized = crate::remote::rpc::normalize_thread_send_params(json!({
            "threadId": tid,
            "prompt": "hello mobile",
            "clientMessageId": client_msg_id,
        }))
        .expect("normalize_thread_send_params");
        assert_eq!(normalized["userItemId"], json!(client_msg_id));

        {
            let mut items = crate::persist::threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "title": "Test CMID",
                "provider": "claude",
                "mode": "chat",
                "status": "running",
                "items": [
                    { "id": client_msg_id, "kind": "user", "text": "hello mobile", "streaming": false }
                ]
            }));
        }
        {
            use crate::chat::runtime::state::{live_turns, TurnRun};
            use std::collections::HashMap;
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), run_id.clone());
            live.runs.insert(
                run_id.clone(),
                TurnRun {
                    revision: "rev-test".to_string(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: "a-test".to_string(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: 1000,
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        let ctx = make_rpc_test_ctx();
        let res = crate::remote::rpc::dispatch_method(
            &ctx,
            "thread.send",
            json!({
                "threadId": tid,
                "prompt": "hello mobile",
                "clientMessageId": client_msg_id,
            }),
        )
        .await
        .expect("idempotent thread.send should succeed");
        assert_eq!(res["ok"], json!(true));
        assert_eq!(res["deduplicated"], json!(true));
        assert_eq!(res["runId"], json!(run_id));
        assert_eq!(res["clientMessageId"], json!(client_msg_id));

        {
            use crate::chat::runtime::state::live_turns;
            let mut live = live_turns().lock().unwrap();
            live.by_thread.remove(&tid);
            live.runs.remove(&run_id);
        }
        {
            let mut items = crate::persist::threads().lock().unwrap();
            items.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        }
    });
}

#[test]
fn thread_queue_and_send_while_running_and_auto_drain_eligibility() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build current_thread runtime");
    rt.block_on(async {
        let tid = format!("t-queue-{}", uuid::Uuid::new_v4());
        let run_id = format!("run-active-q-{}", uuid::Uuid::new_v4());
        {
            let mut items = crate::persist::threads().lock().unwrap();
            items.push(json!({
                "id": tid,
                "title": "Queue Test",
                "provider": "claude",
                "mode": "chat",
                "status": "running",
                "items": []
            }));
        }
        {
            use crate::chat::runtime::state::{live_turns, TurnRun};
            use std::collections::HashMap;
            let mut live = live_turns().lock().unwrap();
            live.by_thread.insert(tid.clone(), run_id.clone());
            live.runs.insert(
                run_id.clone(),
                TurnRun {
                    revision: "rev-test".to_string(),
                    events: Vec::new(),
                    next_sequence: 0,
                    assistant_id: "a-test".to_string(),
                    assistant_text: String::new(),
                    child: None,
                    stdin: None,
                    closing: false,
                    finished: false,
                    started_at_ms: 1000,
                    finished_at_ms: None,
                    routine_id: None,
                    delivered_through: 0,
                    file_baselines: HashMap::new(),
                },
            );
        }

        let ctx = make_rpc_test_ctx();
        let mut rx = ctx.events.subscribe_events();

        // 1. thread.queue appends queuedRun & emits thread.snapshot
        let q1 = crate::remote::rpc::dispatch_method(
            &ctx,
            "thread.queue",
            json!({
                "threadId": tid,
                "prompt": "first follow-up",
                "clientMessageId": "q-msg-1"
            }),
        )
        .await
        .expect("thread.queue");
        assert_eq!(q1["ok"], json!(true));
        assert_eq!(q1["queued"], json!(true));
        assert_eq!(q1["queuedRun"]["id"], json!("q-msg-1"));
        assert_eq!(q1["thread"]["queuedRuns"].as_array().unwrap().len(), 1);

        let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv())
            .await
            .expect("snapshot event timeout")
            .expect("snapshot event");
        assert_eq!(ev.event, "thread.snapshot");

        // 2. thread.send while active run exists defaults to queuing without clobbering active run
        let q2 = crate::remote::rpc::dispatch_method(
            &ctx,
            "thread.send",
            json!({
                "threadId": tid,
                "prompt": "second follow-up",
                "clientMessageId": "q-msg-2"
            }),
        )
        .await
        .expect("thread.send while running should queue");
        assert_eq!(q2["ok"], json!(true));
        assert_eq!(q2["queued"], json!(true));
        assert_eq!(q2["thread"]["queuedRuns"].as_array().unwrap().len(), 2);

        // 3. Auto-drain eligibility refuses while run is active, then pops atomically once idle
        assert!(crate::remote::events::pop_next_queued_run_if_eligible(&tid).is_none());
        {
            use crate::chat::runtime::state::live_turns;
            let mut live = live_turns().lock().unwrap();
            if let Some(run) = live.runs.get_mut(&run_id) {
                run.finished = true;
            }
        }
        {
            let mut items = crate::persist::threads().lock().unwrap();
            if let Some(t) = items.iter_mut().find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str())) {
                t["status"] = json!("idle");
            }
        }
        let popped = crate::remote::events::pop_next_queued_run_if_eligible(&tid)
            .expect("should pop head queuedRun when cleanly idle");
        assert_eq!(popped.1, "first follow-up");
        assert_eq!(popped.3.as_deref(), Some("q-msg-1"));
        let remaining_len = {
            let items = crate::persist::threads().lock().unwrap();
            items
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .and_then(|t| t.get("queuedRuns").and_then(Value::as_array))
                .map(|a| a.len())
                .unwrap_or(0)
        };
        assert_eq!(remaining_len, 1);

        {
            use crate::chat::runtime::state::live_turns;
            let mut live = live_turns().lock().unwrap();
            live.by_thread.remove(&tid);
            live.runs.remove(&run_id);
        }
        {
            let mut items = crate::persist::threads().lock().unwrap();
            items.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        }
    });
}

#[test]
fn agent_suggestions_dismiss_all_rpc_clears_pending() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("build current_thread runtime");
    rt.block_on(async {
        let ctx = make_rpc_test_ctx();
        let res = crate::remote::rpc::dispatch_method(
            &ctx,
            "agent.suggestions.dismiss_all",
            json!({ "agentId": "nonexistent-test-agent" }),
        )
        .await
        .expect("agent.suggestions.dismiss_all should succeed");
        assert_eq!(res["dismissed"], json!(true));
        assert_eq!(res["pendingCount"], json!(0));
    });
}

#[tokio::test]
async fn kite_remote_v3_appearance_sync_and_capabilities_bootstrap() {
    let ctx = make_rpc_test_ctx();
    let mut rx = ctx.events.subscribe_events();

    let boot = crate::remote::rpc::dispatch_method(&ctx, "system.bootstrap", json!({}))
        .await
        .expect("system.bootstrap");
    assert_eq!(boot["protocolVersion"], json!(3));
    let caps: Vec<&str> = boot["capabilities"]
        .as_array()
        .expect("capabilities array")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(caps.contains(&"argosChief"));
    assert!(caps.contains(&"remoteNodes"));
    assert!(caps.contains(&"appearanceSync"));
    assert!(caps.contains(&"marketplace"));
    assert!(caps.contains(&"actionLedgerUndo"));
    assert!(boot["appearance"].is_object());

    // Invalid appearanceMode rejected cleanly
    let bad = crate::remote::rpc::dispatch_method(
        &ctx,
        "system.appearance.set",
        json!({ "appearanceMode": "neon" }),
    )
    .await;
    assert!(bad.is_err());

    // Valid patch persists and publishes system.appearance_changed
    let set_res = crate::remote::rpc::dispatch_method(
        &ctx,
        "system.appearance.set",
        json!({
            "appearanceMode": "light",
            "darkThemeId": "tokyo-night",
            "lightThemeId": "kite-light",
            "wallpaperId": "aurora-mesh",
            "translucentGlass": false,
            "pixelPreset": "prowl",
            "pixelFxBudget": "eco"
        }),
    )
    .await
    .expect("system.appearance.set");
    assert_eq!(set_res["ok"], json!(true));
    assert_eq!(set_res["appearance"]["appearanceMode"], json!("light"));
    assert_eq!(set_res["appearance"]["darkThemeId"], json!("tokyo-night"));
    assert_eq!(set_res["appearance"]["wallpaperId"], json!("aurora-mesh"));
    assert_eq!(set_res["appearance"]["translucentGlass"], json!(false));
    assert_eq!(set_res["appearance"]["pixelPreset"], json!("prowl"));
    assert_eq!(set_res["appearance"]["pixelFxBudget"], json!("eco"));

    let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("appearance event timeout")
        .expect("appearance event");
    assert_eq!(ev.event, "system.appearance_changed");
    assert_eq!(ev.payload["source"], json!("remote"));
    assert_eq!(ev.payload["appearance"]["pixelPreset"], json!("prowl"));

    let got = crate::remote::rpc::dispatch_method(&ctx, "system.appearance.get", json!({}))
        .await
        .expect("system.appearance.get");
    assert_eq!(got["appearance"]["wallpaperId"], json!("aurora-mesh"));
}

#[tokio::test]
async fn kite_remote_v3_action_ledger_remote_nodes_and_marketplace_http() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Pixel 9", "android")
        .unwrap();

    let (ws, _) = connect_ws_bearer(addr, &token)
        .await
        .expect("authorized WS");
    let (mut ws_tx, mut ws_rx) = ws.split();

    // 1. thread.action_ledger returns empty list for unknown thread cleanly
    let ledger = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "v3-ledger",
        "thread.action_ledger",
        json!({ "threadId": "nonexistent-thread-v3" }),
    )
    .await;
    assert_eq!(ledger["ok"], json!(true));
    assert_eq!(ledger["result"]["entries"], json!([]));

    // 2. remote_nodes.list returns redacted nodes array (no secrets)
    let nodes = ws_rpc_call(&mut ws_tx, &mut ws_rx, "v3-nodes", "remote_nodes.list", json!({})).await;
    assert_eq!(nodes["ok"], json!(true));
    assert!(nodes["result"]["nodes"].is_array());
    let serialized_nodes = nodes["result"].to_string();
    assert!(!serialized_nodes.contains("deviceToken"));

    // 3. remote_nodes.sync_config rejects invalid direction
    let bad_sync = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "v3-sync-bad",
        "remote_nodes.sync_config",
        json!({ "nodeId": "node-1", "direction": "drop_table" }),
    )
    .await;
    assert_eq!(bad_sync["ok"], json!(false));
    assert_eq!(bad_sync["error"]["code"], json!("invalid_params"));

    // 4. marketplace.characters.catalog & marketplace.wallpapers.catalog work over WS
    let char_cat = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "v3-chars",
        "marketplace.characters.catalog",
        json!({}),
    )
    .await;
    assert_eq!(char_cat["ok"], json!(true), "char_cat={char_cat}");
    assert_eq!(char_cat["result"]["builtIn"].as_array().unwrap().len(), 2);

    let wp_cat = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "v3-wps",
        "marketplace.wallpapers.catalog",
        json!({}),
    )
    .await;
    assert_eq!(wp_cat["ok"], json!(true), "wp_cat={wp_cat}");
    assert!(wp_cat["result"]["catalog"]["entries"].is_array());

    // 5. HTTP /api/v1/marketplace/* enforces auth, rejects path traversal, and serves built-in sprite PNG
    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    let unauth = client
        .get(format!("{base}/api/v1/marketplace/characters/sprite?id=pack&file=coordinator-working.png"))
        .send()
        .await
        .unwrap();
    assert_eq!(unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    let traversal = client
        .get(format!("{base}/api/v1/marketplace/characters/sprite?id=pack&file=..%2F..%2Fsecret.png"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(traversal.status(), reqwest::StatusCode::BAD_REQUEST);

    let bad_wp = client
        .get(format!("{base}/api/v1/marketplace/wallpapers/preview?id=..%2Fetc"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(bad_wp.status(), reqwest::StatusCode::BAD_REQUEST);

    let builtin_sprite = client
        .get(format!("{base}/api/v1/marketplace/characters/sprite?id=pack&file=coordinator-working.png"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(builtin_sprite.status(), reqwest::StatusCode::OK);
    assert_eq!(builtin_sprite.headers().get("content-type").unwrap(), "image/png");
    assert_eq!(builtin_sprite.headers().get("x-content-type-options").unwrap(), "nosniff");
    let png_bytes = builtin_sprite.bytes().await.unwrap();
    assert!(png_bytes.starts_with(b"\x89PNG\r\n\x1a\n"));

    // 6. Preview proxy reserves /api/v1/marketplace
    assert!(super::preview_proxy::is_reserved_control_path("/api/v1/marketplace/characters/sprite"));
}

#[tokio::test]
async fn s1_headless_event_bridge_delivers_campaign_and_agent_events_without_app_handle() {
    assert!(crate::get_app_handle().is_none(), "expected headless test environment");
    let (bus, active) = super::boot_headless_event_bridge_for_test();
    assert!(active, "headless event bridge must stay active without AppHandle");

    let mut rx = bus.subscribe_events();

    // Real subsystem emitters (no AppHandle) must route to RemoteEventBus without dropping.
    let _ = crate::host_events::emit_gui_and_remote_event(
        "kite:agent-campaigns-changed",
        "campaign.updated",
        &json!({ "campaignId": "camp-headless-1" }),
    );
    crate::agent_items::store::emit_agent_items_changed(
        "argos",
        &crate::agent_items::AgentItemsRailSummary {
            needs_you_count: 2,
            ..Default::default()
        },
    );
    crate::agent_suggestions::emit_agent_suggestions_changed("argos", 1);
    crate::agent_mind::pending_writes::emit_pending_writes_changed("argos", 3);
    crate::agent_mind::review_loop::emit_learning_review_finished(
        "argos",
        "thread-lr-1",
        None,
        Some("completed"),
        true,
    );

    let mut seen = Vec::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while seen.len() < 5 && tokio::time::Instant::now() < deadline {
        if let Ok(Ok(ev)) = tokio::time::timeout(Duration::from_millis(250), rx.recv()).await {
            if matches!(
                ev.event.as_str(),
                "campaign.updated"
                    | "agent.items_updated"
                    | "agent.suggestions_updated"
                    | "agent_pending_writes_changed"
                    | "agent_learning_review_finished"
            ) {
                seen.push((ev.event, ev.payload));
            }
        }
    }

    assert!(seen.iter().any(|(e, p)| e == "campaign.updated" && p["campaignId"] == "camp-headless-1"));
    assert!(seen.iter().any(|(e, p)| e == "agent.items_updated" && p["agentId"] == "argos" && p["summary"]["needsYouCount"] == 2));
    assert!(seen.iter().any(|(e, p)| e == "agent.suggestions_updated" && p["pendingCount"] == 1));
    assert!(seen.iter().any(|(e, p)| e == "agent_pending_writes_changed" && p["pendingCount"] == 3));
    assert!(seen.iter().any(|(e, p)| e == "agent_learning_review_finished" && p["threadId"] == "thread-lr-1"));
}

#[tokio::test]
async fn s2_estop_fanout_activates_connected_and_queues_pending_on_reconnect() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let _ = crate::estop::resume_estop_inner();

    let dir_srv = TempDirGuard::new();
    let (auth_srv, _events_srv, addr, _srv) = spawn_test_gateway(&dir_srv).await;
    let pairing_a = auth_srv.create_pairing(Some(addr.port())).unwrap();
    let (dev_a, tok_a) = auth_srv
        .verify_and_consume_pairing(&pairing_a.code, &pairing_a.secret, "Desktop A", "web")
        .unwrap();
    let pairing_b = auth_srv.create_pairing(Some(addr.port())).unwrap();
    let (dev_b, tok_b) = auth_srv
        .verify_and_consume_pairing(&pairing_b.code, &pairing_b.secret, "Desktop B", "web")
        .unwrap();

    let dir_client = TempDirGuard::new();
    let store = super::client::RemoteNodeStore::new(dir_client.0.join("remote-nodes.json"));
    let base_url = format!("http://{addr}");
    let node_conn = store
        .add_node("Connected Node".to_string(), base_url.clone(), tok_a)
        .await
        .expect("add connected node");
    let node_off = store
        .add_node("Offline Node".to_string(), base_url, tok_b)
        .await
        .expect("add offline node");
    let _ = (dev_a, dev_b);

    store
        .connect_node(node_conn.id.clone())
        .await
        .expect("connect node_conn");

    store.activate_estop_fanout(Some("safety halt".to_string()), Some("desktop".to_string()));

    // Wait briefly for async RPC to connected node.
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        let nodes = store.list_nodes();
        let c = nodes.iter().find(|n| n.id == node_conn.id).unwrap();
        let o = nodes.iter().find(|n| n.id == node_off.id).unwrap();
        if c.estop_active && !c.estop_pending && o.estop_pending {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline,
            "timed out waiting for estop fanout: conn=({}, {}), off=({}, {})",
            c.estop_active,
            c.estop_pending,
            o.estop_active,
            o.estop_pending
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(crate::estop::is_estop_active(), "gateway ESTOP should be active");

    // Reset local gateway ESTOP before reconnecting offline node so we prove reconnect delivers it.
    let _ = crate::estop::resume_estop_inner();
    assert!(!crate::estop::is_estop_active());

    store
        .connect_node(node_off.id.clone())
        .await
        .expect("connect node_off");

    let deadline2 = tokio::time::Instant::now() + Duration::from_secs(2);
    loop {
        let nodes = store.list_nodes();
        let o = nodes.iter().find(|n| n.id == node_off.id).unwrap();
        if o.estop_active && !o.estop_pending {
            break;
        }
        assert!(
            tokio::time::Instant::now() < deadline2,
            "timed out waiting for pending estop delivery on reconnect"
        );
        tokio::time::sleep(Duration::from_millis(25)).await;
    }
    assert!(crate::estop::is_estop_active(), "pending ESTOP must activate on reconnect");
    let _ = crate::estop::resume_estop_inner();
    // Regression: resuming local ESTOP must NOT re-activate ESTOP on remote nodes.
    tokio::time::sleep(Duration::from_millis(120)).await;
    assert!(
        !crate::estop::is_estop_active(),
        "resume_estop_inner must never trigger remote ESTOP activation"
    );
}

#[tokio::test]
async fn s3_ws_ticket_query_rejection_cors_allowlist_and_rate_limit() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;
    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Phone", "ios")
        .unwrap();

    // 1. Long-lived ?token= rejected on both HTTP and WS
    let http_q = client
        .get(format!("{base}/api/v1/session?token={token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(http_q.status(), reqwest::StatusCode::UNAUTHORIZED);

    let ws_q_err = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?token={token}"))
        .await
        .unwrap_err();
    match ws_q_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 for ?token=, got {other:?}"),
    }

    // 2. Single-use WS ticket endpoint
    let ticket_unauth = client.post(format!("{base}/api/v1/ws-ticket")).send().await.unwrap();
    assert_eq!(ticket_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);

    let ticket_resp = client
        .post(format!("{base}/api/v1/ws-ticket"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(ticket_resp.status(), reqwest::StatusCode::OK);
    let tjson: Value = ticket_resp.json().await.unwrap();
    assert_eq!(tjson["ttlSecs"], 60);
    let ticket = tjson["ticket"].as_str().unwrap().to_string();

    let (ws_ok, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?ticket={ticket}"))
        .await
        .expect("single-use ticket connects");
    drop(ws_ok);

    // Reusing the same ticket must fail
    let ws_reuse = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?ticket={ticket}"))
        .await
        .unwrap_err();
    match ws_reuse {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 on ticket reuse, got {other:?}"),
    }

    // 3. CORS origin allowlist
    let allowed_loopback = client
        .get(format!("{base}/api/v1/health"))
        .header("Origin", "http://127.0.0.1:5173")
        .send()
        .await
        .unwrap();
    assert_eq!(
        allowed_loopback.headers().get("access-control-allow-origin").unwrap(),
        "http://127.0.0.1:5173"
    );
    let allowed_ts = client
        .get(format!("{base}/api/v1/health"))
        .header("Origin", "https://kite-vps.tailnet.ts.net")
        .send()
        .await
        .unwrap();
    assert_eq!(
        allowed_ts.headers().get("access-control-allow-origin").unwrap(),
        "https://kite-vps.tailnet.ts.net"
    );
    let evil_origin = client
        .get(format!("{base}/api/v1/health"))
        .header("Origin", "https://evil.example.com")
        .send()
        .await
        .unwrap();
    assert!(evil_origin.headers().get("access-control-allow-origin").is_none());

    // 3b. Private RFC1918 LAN & .local origins (Android RN WebSocketModule sends Origin matching target URL)
    for lan_origin in [
        "http://192.168.1.6:17420",
        "http://10.0.0.25:17420",
        "http://172.16.4.8:17420",
        "http://desktop-55p5vms.local:17420",
    ] {
        let lan_health = client
            .get(format!("{base}/api/v1/health"))
            .header("Origin", lan_origin)
            .send()
            .await
            .unwrap();
        assert_eq!(
            lan_health.headers().get("access-control-allow-origin").unwrap(),
            lan_origin,
            "expected LAN origin {lan_origin} to be allowed"
        );
    }
    let public_ip_origin = client
        .get(format!("{base}/api/v1/health"))
        .header("Origin", "http://8.8.8.8:17420")
        .send()
        .await
        .unwrap();
    assert!(public_ip_origin.headers().get("access-control-allow-origin").is_none());

    // WS upgrade with Android-style RFC1918 Origin succeeds; evil Origin gets 403
    let lan_ticket_resp = client
        .post(format!("{base}/api/v1/ws-ticket"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    let lan_ticket = lan_ticket_resp.json::<Value>().await.unwrap()["ticket"]
        .as_str()
        .unwrap()
        .to_string();
    let mut lan_ws_req = format!("ws://{addr}/ws?ticket={lan_ticket}")
        .into_client_request()
        .unwrap();
    lan_ws_req
        .headers_mut()
        .insert("Origin", "http://192.168.1.6:17420".parse().unwrap());
    let (ws_lan_ok, _) = tokio_tungstenite::connect_async(lan_ws_req)
        .await
        .expect("WS upgrade with private LAN Origin must succeed");
    drop(ws_lan_ok);

    let mut evil_ws_req = format!("ws://{addr}/ws?ticket=unused")
        .into_client_request()
        .unwrap();
    evil_ws_req
        .headers_mut()
        .insert("Origin", "https://evil.example.com".parse().unwrap());
    let evil_ws_err = tokio_tungstenite::connect_async(evil_ws_req).await.unwrap_err();
    match evil_ws_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::FORBIDDEN),
        other => panic!("expected 403 on evil WS origin, got {other:?}"),
    }

    // 3c. Authenticated /api/v1/session exposes hostName & candidateUrls; /api/v1/hub/peers enforces auth
    let sess_resp = client
        .get(format!("{base}/api/v1/session"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(sess_resp.status(), reqwest::StatusCode::OK);
    let sess_json: Value = sess_resp.json().await.unwrap();
    assert_eq!(sess_json["ok"], true);
    assert!(sess_json["hostName"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(sess_json["candidateUrls"].is_array());

    let hub_unauth = client.get(format!("{base}/api/v1/hub/peers")).send().await.unwrap();
    assert_eq!(hub_unauth.status(), reqwest::StatusCode::UNAUTHORIZED);
    let hub_ok = client
        .get(format!("{base}/api/v1/hub/peers"))
        .bearer_auth(&token)
        .send()
        .await
        .unwrap();
    assert_eq!(hub_ok.status(), reqwest::StatusCode::OK);
    let hub_json: Value = hub_ok.json().await.unwrap();
    assert_eq!(hub_json["ok"], true);
    assert!(hub_json["peers"].is_array());

    // 4. Per-IP exponential rate-limit lockout on failed /api/v1/pair
    let _p2 = auth.create_pairing(Some(addr.port())).unwrap();
    let mut got_429 = false;
    for _ in 0..5 {
        let resp = client
            .post(format!("{base}/api/v1/pair"))
            .json(&json!({
                "code": "000000",
                "secret": "wrong",
                "deviceName": "Attacker",
                "platform": "web"
            }))
            .send()
            .await
            .unwrap();
        if resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
            got_429 = true;
            break;
        }
    }
    assert!(got_429, "expected 429 Too Many Requests after repeated failed pair attempts");
}

#[tokio::test]
async fn s4_device_scopes_migration_and_rpc_enforcement() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let _ = crate::estop::resume_estop_inner();

    let dir = TempDirGuard::new();
    // Legacy config without `scopes` field must migrate to full admin scopes.
    let legacy_json = json!({
        "enabled": false,
        "port": DEFAULT_REMOTE_PORT,
        "bindMode": "lan",
        "devices": [{
            "id": "legacy-dev",
            "name": "Legacy Phone",
            "platform": "android",
            "tokenHashSha256": sha256_hex(b"legacy-secret-token"),
            "createdAtUnixMs": 1000,
            "lastSeenUnixMs": 1000
        }]
    });
    std::fs::write(dir.config_path(), serde_json::to_string_pretty(&legacy_json).unwrap()).unwrap();

    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let devices = auth.list_devices();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0].scopes, vec!["observe", "steer", "approve", "admin"]);

    // Pair an observe-only device and verify scope enforcement.
    let pairing = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (obs_dev, obs_tok) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing.code,
            &pairing.secret,
            "Observer Tablet",
            "web",
            Some(vec!["observe".to_string()]),
        )
        .unwrap();
    assert_eq!(obs_dev.scopes, vec!["observe"]);

    let events = RemoteEventBus::new();
    let handle = start_server(
        SocketAddr::from(([127, 0, 0, 1], 0)),
        Arc::clone(&auth),
        Arc::clone(&events),
    )
    .await
    .unwrap();
    let addr = handle.local_addr;
    let _srv = ServerGuard(Some(handle));

    let (ws, _) = connect_ws_bearer(addr, &obs_tok).await.unwrap();
    let (mut ws_tx, mut ws_rx) = ws.split();

    // Allowed: observe
    let ping = ws_rpc_call(&mut ws_tx, &mut ws_rx, "s1", "system.ping", json!({})).await;
    assert_eq!(ping["ok"], true);

    // Allowed: system.estop.activate is allowed for ALL scopes
    let estop_act = ws_rpc_call(
        &mut ws_tx,
        &mut ws_rx,
        "s2",
        "system.estop.activate",
        json!({ "reason": "observer emergency" }),
    )
    .await;
    assert_eq!(estop_act["ok"], true);

    // Forbidden: admin-only & steer-only methods
    for (id, method, params) in [
        ("f1", "system.estop.resume", json!({})),
        ("f2", "config.apply", json!({ "snapshot": {}, "mode": "merge" })),
        ("f3", "system.node_update", json!({ "action": "status" })),
        ("f4", "thread.create", json!({ "title": "blocked" })),
    ] {
        let res = ws_rpc_call(&mut ws_tx, &mut ws_rx, id, method, params).await;
        assert_eq!(res["ok"], false, "expected {method} to be forbidden");
        assert_eq!(res["error"]["code"], "forbidden", "expected forbidden for {method}");
    }

    // Revoking the paired device must fail CLOSED on any in-flight/subsequent RPC dispatch
    // (including system.estop.activate and observe methods).
    assert!(auth.revoke_device(&obs_dev.id).unwrap());
    let revoked_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: obs_dev.id.clone(),
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };
    for method in ["system.ping", "system.estop.activate", "system.node_update"] {
        let err = super::rpc::dispatch_method(&revoked_ctx, method, json!({}))
            .await
            .expect_err("revoked device must fail closed");
        assert_eq!(err.code, "unauthorized", "expected unauthorized for revoked device on {method}");
    }
    let _ = crate::estop::resume_estop_inner();
}

#[test]
fn s5_rpc_method_registry_has_no_unclassified_methods() {
    let rpc_src = include_str!("rpc.rs");
    let mut seen_methods = std::collections::HashSet::new();
    for spec in super::rpc::RPC_METHOD_REGISTRY {
        assert!(
            seen_methods.insert(spec.method),
            "duplicate method '{}' in RPC_METHOD_REGISTRY",
            spec.method
        );
    }

    // Scan rpc.rs for dispatched `"prefix.name"` string literals inside match arms.
    for line in rpc_src.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix('"') {
            if let Some((lit, after)) = rest.split_once('"') {
                let after_t = after.trim_start();
                if (after_t.starts_with("=>") || after_t.starts_with('|'))
                    && lit.contains('.')
                    && !lit.ends_with('.')
                    && lit.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '_')
                {
                    assert!(
                        super::rpc::find_rpc_method_spec(lit).is_some(),
                        "RPC method '{lit}' in rpc.rs is missing from RPC_METHOD_REGISTRY"
                    );
                }
            }
        }
    }

    // Verify expanded desktop allowlist and excluded voice.* methods.
    for allowed in [
        "routine.list",
        "routine.run",
        "routine.toggle",
        "preview.servers",
        "preview.start",
        "preview.stop",
        "system.estop.status",
        "system.estop.activate",
        "system.estop.resume",
        "system.node_update",
        "thread.queue",
        "thread.steer",
        "agent.skills.list",
        "agent.pending_writes.list",
        "workspace.git_fetch",
        "workspace.git_pull",
        "workspace.git_checkout_branch",
        "workspace.git_clone",
        "thread.rename",
        "thread.export_portable",
        "thread.import_portable",
        "events.replay",
        "receipts.summary",
        "budgets.status",
        "subagent.run",
        "subagent.wait",
        "campaign.save",
        "campaign.draft_from_roadmap",
        "campaign.upsert_focus",
        "campaign.request_launch",
        "campaign.slice.accept_all",
    ] {
        assert!(
            super::client::is_allowed_remote_rpc_method(allowed),
            "expected '{allowed}' to be desktop-allowed"
        );
    }
    for excluded in ["voice.tts", "voice.transcribe", "voice.realtime.start"] {
        assert!(
            !super::client::is_allowed_remote_rpc_method(excluded),
            "expected '{excluded}' to be desktop-excluded"
        );
    }
}

#[tokio::test]
async fn s9_workspace_git_fetch_pull_and_system_node_update() {
    let dir = TempDirGuard::new();
    let upstream_dir = dir.0.join("upstream.git");
    let seed_dir = dir.0.join("seed");
    let work_dir = dir.0.join("work");
    std::fs::create_dir_all(&upstream_dir).unwrap();
    std::fs::create_dir_all(&seed_dir).unwrap();

    let run = |cwd: &std::path::Path, args: &[&str]| {
        let out = crate::git::run_git(cwd, args).expect("git exec");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };

    run(&upstream_dir, &["init", "--bare", "-b", "main"]);
    run(&seed_dir, &["init", "-b", "main"]);
    run(&seed_dir, &["config", "user.email", "test@kite.local"]);
    run(&seed_dir, &["config", "user.name", "Kite Test"]);
    std::fs::write(seed_dir.join("README.md"), "v1\n").unwrap();
    run(&seed_dir, &["add", "."]);
    run(&seed_dir, &["commit", "-m", "initial"]);
    run(&seed_dir, &["remote", "add", "origin", &upstream_dir.to_string_lossy()]);
    run(&seed_dir, &["push", "-u", "origin", "main"]);

    run(&dir.0, &["clone", &upstream_dir.to_string_lossy(), "work"]);
    run(&work_dir, &["config", "user.email", "test@kite.local"]);
    run(&work_dir, &["config", "user.name", "Kite Test"]);

    // Advance upstream by one commit.
    std::fs::write(seed_dir.join("README.md"), "v2\n").unwrap();
    run(&seed_dir, &["add", "."]);
    run(&seed_dir, &["commit", "-m", "v2"]);
    run(&seed_dir, &["push", "origin", "main"]);

    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let device_id = pair_full_scope_test_device(&auth, "Node Update Admin");
    let events = RemoteEventBus::new();
    let ctx = super::rpc::RpcContext {
        auth,
        events,
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };
    let raw_unregistered_path = work_dir.to_string_lossy().to_string();

    // 0. Unregistered raw directory path must be rejected (no arbitrary filesystem traversal).
    let unreg_err = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_fetch",
        json!({ "workspaceId": raw_unregistered_path }),
    )
    .await
    .unwrap_err();
    assert_eq!(unreg_err.code, "not_a_repository");

    // Register work_dir as a managed workspace in persist.
    let ws_id = format!("ws-s9-{}", uuid::Uuid::new_v4().simple());
    let _ = crate::persist::remember_workspace(
        crate::persist::Workspace {
            id: ws_id.clone(),
            display_name: "S9 Test Repo".to_string(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        },
        work_dir.clone(),
    );

    // 0b. Git flag/argument injection attempts must be rejected before executing git.
    let inject_fetch = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_fetch",
        json!({ "workspaceId": ws_id, "remote": "--upload-pack=echo pwned" }),
    )
    .await
    .unwrap_err();
    assert_eq!(inject_fetch.code, "invalid_params");

    let inject_remote = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_pull",
        json!({ "workspaceId": ws_id, "remote": "ext::sh -c id" }),
    )
    .await
    .unwrap_err();
    assert_eq!(inject_remote.code, "invalid_params");

    let inject_branch = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_pull",
        json!({ "workspaceId": ws_id, "remote": "origin", "branch": "--no-ff" }),
    )
    .await
    .unwrap_err();
    assert_eq!(inject_branch.code, "invalid_params");

    let branch_no_remote = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_pull",
        json!({ "workspaceId": ws_id, "branch": "main" }),
    )
    .await
    .unwrap_err();
    assert_eq!(branch_no_remote.code, "invalid_params");

    // 1. system.node_update status sees behind == 1
    let status = super::rpc::dispatch_method(
        &ctx,
        "system.node_update",
        json!({ "action": "status", "workspaceId": ws_id }),
    )
    .await
    .expect("node_update status");
    assert_eq!(status["ok"], true);
    assert_eq!(status["behind"], 1);
    assert_eq!(status["updateAvailable"], true);

    // 2. Dirty working tree rejects workspace.git_pull cleanly
    std::fs::write(work_dir.join("dirty.txt"), "uncommitted\n").unwrap();
    let dirty_err = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_pull",
        json!({ "workspaceId": ws_id }),
    )
    .await
    .unwrap_err();
    assert_eq!(dirty_err.code, "dirty_working_tree");
    std::fs::remove_file(work_dir.join("dirty.txt")).unwrap();

    // 3. Clean workspace.git_fetch + workspace.git_pull with validated remote/branch fast-forwards cleanly
    let fetched = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_fetch",
        json!({ "workspaceId": ws_id, "remote": "origin" }),
    )
    .await
    .expect("git_fetch");
    assert_eq!(fetched["fetched"], true);

    let pulled = super::rpc::dispatch_method(
        &ctx,
        "workspace.git_pull",
        json!({ "workspaceId": ws_id, "remote": "origin", "branch": "main" }),
    )
    .await
    .expect("git_pull");
    assert_eq!(pulled["updated"], true);
    assert_eq!(pulled["status"], "updated");
    assert_eq!(
        std::fs::read_to_string(work_dir.join("README.md"))
            .unwrap()
            .trim(),
        "v2"
    );

    // 4. system.node_update pull_and_check when up to date
    let up_to_date = super::rpc::dispatch_method(
        &ctx,
        "system.node_update",
        json!({ "action": "pull_and_check", "workspaceId": ws_id }),
    )
    .await
    .expect("pull_and_check");
    assert_eq!(up_to_date["ok"], true);
    assert_eq!(up_to_date["updated"], false);
    assert_eq!(up_to_date["pullStatus"], "up_to_date");

    // Clean up registered test workspace.
    crate::persist::workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_id);
}

#[tokio::test]
async fn s2_s3_subagent_run_wait_and_workspace_list_git_metadata_contract() {
    let _estop_guard = crate::estop::EstopTestGuard::acquire();
    let _ = crate::estop::resume_estop_inner();

    let dir = TempDirGuard::new();
    let repo_dir = dir.0.join("repo");
    std::fs::create_dir_all(&repo_dir).unwrap();
    let run = |cwd: &std::path::Path, args: &[&str]| {
        let out = crate::git::run_git(cwd, args).expect("git exec");
        assert!(out.status.success(), "git {:?} failed", args);
    };
    run(&repo_dir, &["init", "-b", "feat/host-bridge"]);
    run(&repo_dir, &["config", "user.email", "test@kite.local"]);
    run(&repo_dir, &["config", "user.name", "Kite Test"]);
    std::fs::write(repo_dir.join("README.md"), "hello\n").unwrap();
    run(&repo_dir, &["add", "."]);
    run(&repo_dir, &["commit", "-m", "init"]);
    run(
        &repo_dir,
        &["remote", "add", "origin", "https://user:secret@github.com/Acme/Kite.git"],
    );

    let ws_id = format!("ws-host-bridge-{}", uuid::Uuid::new_v4().simple());
    let _ = crate::persist::remember_workspace(
        crate::persist::Workspace {
            id: ws_id.clone(),
            display_name: "Host Bridge Repo".to_string(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        },
        repo_dir.clone(),
    );

    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let admin_dev_id = pair_full_scope_test_device(&auth, "Host Bridge Admin");
    let pairing_obs = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (obs_dev, _obs_tok) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing_obs.code,
            &pairing_obs.secret,
            "Host Bridge Observer",
            "web",
            Some(vec!["observe".to_string()]),
        )
        .unwrap();
    let events = RemoteEventBus::new();

    let admin_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: admin_dev_id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };
    let obs_ctx = super::rpc::RpcContext {
        auth,
        events,
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: obs_dev.id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    // 1. workspace.list exposes credential-stripped gitRemoteUrl + gitBranch with zero local path leakage.
    let ws_list = super::rpc::dispatch_method(&obs_ctx, "workspace.list", json!({}))
        .await
        .expect("workspace.list");
    let entry = ws_list["workspaces"]
        .as_array()
        .unwrap()
        .iter()
        .find(|w| w["id"] == ws_id)
        .expect("registered workspace present");
    assert_eq!(entry["gitRemoteUrl"], json!("github.com/Acme/Kite"));
    assert_eq!(entry["gitBranch"], json!("feat/host-bridge"));
    assert!(entry.get("path").is_none(), "workspace.list must not leak raw filesystem paths");

    // 2. Scope enforcement: Observe cannot call subagent.run (Steer), but can call subagent.wait (Observe).
    let obs_run_err = super::rpc::dispatch_method(
        &obs_ctx,
        "subagent.run",
        json!({ "workspaceId": ws_id, "task": "hello" }),
    )
    .await
    .unwrap_err();
    assert_eq!(obs_run_err.code, "forbidden");

    let wait_missing = super::rpc::dispatch_method(
        &obs_ctx,
        "subagent.wait",
        json!({ "threadId": "nonexistent-thread-id", "timeoutMs": 500 }),
    )
    .await
    .expect("subagent.wait should succeed with Observe scope");
    assert_eq!(wait_missing["settled"], json!(true));
    assert_eq!(wait_missing["state"], json!("not_found"));

    // 3. subagent.wait settles immediately for a done thread and extracts final assistant text + telemetry.
    let done_tid = format!("th-done-{}", uuid::Uuid::new_v4().simple());
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": done_tid,
            "workspaceId": ws_id,
            "provider": "antigravity",
            "model": "gemini-4-hydrogen",
            "status": "done",
            "items": [
                { "id": "m1", "kind": "user", "text": "check status" },
                { "id": "t1", "kind": "tool", "title": "Read remote/rpc.rs", "status": "completed" },
                { "id": "m2", "kind": "assistant", "text": "Remote check green" }
            ]
        }));
    }
    let wait_done = super::rpc::dispatch_method(
        &admin_ctx,
        "subagent.wait",
        json!({ "threadId": done_tid, "timeoutMs": 1000 }),
    )
    .await
    .expect("subagent.wait on done thread");
    assert_eq!(wait_done["settled"], json!(true));
    assert_eq!(wait_done["state"], json!("done"));
    assert_eq!(wait_done["text"], json!("Remote check green"));
    assert_eq!(wait_done["telemetry"]["provider"], json!("antigravity"));
    assert_eq!(wait_done["telemetry"]["model"], json!("gemini-4-hydrogen"));
    assert_eq!(wait_done["telemetry"]["stepCount"], json!(1));
    assert_eq!(
        wait_done["telemetry"]["recentSteps"].as_array().map(Vec::len),
        Some(1)
    );
    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(done_tid.as_str()));

    // 3b. subagent.wait falls back to final error item text when an errored thread has no assistant output.
    let err_tid = format!("th-err-{}", uuid::Uuid::new_v4().simple());
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": err_tid,
            "workspaceId": ws_id,
            "status": "error",
            "items": [
                { "id": "m1", "kind": "user", "text": "run remote command" },
                { "id": "m2", "kind": "error", "text": "Provider CLI exited with code 1" }
            ]
        }));
    }
    let wait_err = super::rpc::dispatch_method(
        &admin_ctx,
        "subagent.wait",
        json!({ "threadId": err_tid, "timeoutMs": 1000 }),
    )
    .await
    .expect("subagent.wait on errored thread");
    assert_eq!(wait_err["settled"], json!(true));
    assert_eq!(wait_err["state"], json!("error"));
    assert_eq!(wait_err["text"], json!("Provider CLI exited with code 1"));
    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(err_tid.as_str()));

    // 4. subagent.run rejects unregistered path, missing task, and active ESTOP.
    let unreg_err = super::rpc::dispatch_method(
        &admin_ctx,
        "subagent.run",
        json!({ "workspaceId": repo_dir.to_string_lossy().to_string(), "task": "hello" }),
    )
    .await
    .unwrap_err();
    assert_eq!(unreg_err.code, "not_a_repository");

    let empty_task_err = super::rpc::dispatch_method(
        &admin_ctx,
        "subagent.run",
        json!({ "workspaceId": ws_id }),
    )
    .await
    .unwrap_err();
    assert_eq!(empty_task_err.code, "invalid_params");

    let _ = crate::estop::activate_estop_inner(Some("test halt".into()), Some("test".into()));
    let estop_err = super::rpc::dispatch_method(
        &admin_ctx,
        "subagent.run",
        json!({ "workspaceId": ws_id, "task": "hello" }),
    )
    .await
    .unwrap_err();
    assert_eq!(estop_err.code, "estop_active");
    let _ = crate::estop::resume_estop_inner();

    // Clean up registered test workspace.
    crate::persist::workspaces()
        .lock()
        .unwrap()
        .retain(|w| w.id != ws_id);
}

#[tokio::test]
async fn quarantined_legacy_mobile_ota_upgrade_bridge() {
    let dir = TempDirGuard::new();
    let feed_dir = dir.0.join("mobile-updates");
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;

    let pairing_android = auth.create_pairing(Some(addr.port())).unwrap();
    let (_android_dev, android_token) = auth
        .verify_and_consume_pairing(
            &pairing_android.code,
            &pairing_android.secret,
            "Pixel",
            "android",
        )
        .unwrap();

    let pairing_web = auth.create_pairing(Some(addr.port())).unwrap();
    let (_web_dev, web_token) = auth
        .verify_and_consume_pairing(&pairing_web.code, &pairing_web.secret, "Browser", "web")
        .unwrap();

    // 1. Missing manifest -> android ?token= still rejected with 401
    let missing_err = tokio_tungstenite::connect_async(format!(
        "ws://{addr}/ws?token={android_token}"
    ))
    .await
    .unwrap_err();
    match missing_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 without manifest, got {other:?}"),
    }

    // 2. Stage valid mobile update manifest + APK
    std::fs::create_dir_all(&feed_dir).unwrap();
    std::fs::write(feed_dir.join("kite-mobile-0.6.1.apk"), b"apk-bytes").unwrap();
    std::fs::write(
        feed_dir.join("manifest.json"),
        json!({
            "versionName": "0.6.1",
            "versionCode": 61,
            "filename": "kite-mobile-0.6.1.apk",
            "sha256": "abc123sha",
            "sizeBytes": 9,
            "releaseNotes": "Ticket WS auth"
        })
        .to_string(),
    )
    .unwrap();

    // 3. Android connects cleanly via POST /api/v1/ws-ticket + ?ticket= (before exhausting IP rate limit)
    let client = reqwest::Client::new();
    let ticket_resp = client
        .post(format!("http://{addr}/api/v1/ws-ticket"))
        .header("Authorization", format!("Bearer {android_token}"))
        .send()
        .await
        .unwrap();
    assert_eq!(ticket_resp.status(), StatusCode::OK);
    let ticket_json: Value = ticket_resp.json().await.unwrap();
    let ticket = ticket_json["ticket"].as_str().unwrap();

    let (mut ws, _) = tokio_tungstenite::connect_async(format!(
        "ws://{addr}/ws?ticket={ticket}"
    ))
    .await
    .expect("android ticket auth connects");

    // 4. Non-mobile platform (?token= with web) still rejected with 401
    let web_err =
        tokio_tungstenite::connect_async(format!("ws://{addr}/ws?token={web_token}"))
            .await
            .unwrap_err();
    match web_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 for web ?token=, got {other:?}"),
    }

    // 5. Android with staged manifest is STILL rejected with 401 on legacy ?token=
    let staged_err = tokio_tungstenite::connect_async(format!(
        "ws://{addr}/ws?token={android_token}"
    ))
    .await
    .unwrap_err();
    match staged_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::UNAUTHORIZED),
        other => panic!("expected 401 for ?token= even with staged manifest, got {other:?}"),
    }

    // 6. Invalid ?token= is rejected with 401 (or 429 if IP rate-limited)
    let bad_err = tokio_tungstenite::connect_async(format!("ws://{addr}/ws?token=not-valid"))
        .await
        .unwrap_err();
    match bad_err {
        WsError::Http(resp) => assert!(
            matches!(resp.status(), StatusCode::UNAUTHORIZED | StatusCode::TOO_MANY_REQUESTS),
            "expected 401 or 429 for invalid ?token=, got {}",
            resp.status()
        ),
        other => panic!("expected 401/429 for invalid ?token=, got {other:?}"),
    }

    async fn send_rpc<S>(ws: &mut S, id: &str, method: &str) -> Value
    where
        S: SinkExt<Message, Error = WsError> + StreamExt<Item = Result<Message, WsError>> + Unpin,
    {
        let req = json!({ "type": "req", "id": id, "method": method, "params": {} }).to_string();
        ws.send(Message::Text(req)).await.unwrap();
        loop {
            let msg = tokio::time::timeout(Duration::from_secs(2), ws.next())
                .await
                .expect("rpc reply timeout")
                .expect("ws stream open")
                .expect("valid ws frame");
            if let Message::Text(t) = msg {
                let v: Value = serde_json::from_str(&t).unwrap();
                if v.get("type").and_then(Value::as_str) == Some("res")
                    && v.get("id").and_then(Value::as_str) == Some(id)
                {
                    return v;
                }
            }
        }
    }

    let ping_res = send_rpc(&mut ws, "1", "system.ping").await;
    assert_eq!(ping_res["ok"], json!(true));

    let check_res = send_rpc(&mut ws, "2", "mobile.update.check").await;
    assert_eq!(check_res["ok"], json!(true));

    // 7. update_only RPC filter allows only system.ping and mobile.update.check (not system.bootstrap)
    let rpc_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&_events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: _android_dev.id.clone(),
        preview_sessions: Arc::new(crate::remote::preview_proxy::PreviewSessionStore::new()),
    };
    let bootstrap_blocked: Value = serde_json::from_str(
        &super::rpc::dispatch_frame_with_options(
            &rpc_ctx,
            &json!({ "type": "req", "id": "u1", "method": "system.bootstrap", "params": {} }).to_string(),
            true,
        )
        .await
        .unwrap(),
    )
    .unwrap();
    assert_eq!(bootstrap_blocked["ok"], json!(false));
    assert_eq!(bootstrap_blocked["error"]["code"], json!("upgrade_required"));

    let ping_allowed: Value = serde_json::from_str(
        &super::rpc::dispatch_frame_with_options(
            &rpc_ctx,
            &json!({ "type": "req", "id": "u2", "method": "system.ping", "params": {} }).to_string(),
            true,
        )
        .await
        .unwrap(),
    )
    .unwrap();
    assert_eq!(ping_allowed["ok"], json!(true));
}

#[tokio::test]
async fn system_pairing_create_admin_scope_and_round_trip() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let events = RemoteEventBus::new();
    let preview_sessions = Arc::new(crate::remote::preview_proxy::PreviewSessionStore::new());

    let p_obs = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (obs_dev, _) = auth
        .verify_and_consume_pairing_with_scopes(
            &p_obs.code,
            &p_obs.secret,
            "Viewer",
            "web",
            Some(vec!["observe".to_string()]),
        )
        .unwrap();

    let p_adm = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (adm_dev, _) = auth
        .verify_and_consume_pairing(&p_adm.code, &p_adm.secret, "Desktop", "web")
        .unwrap();

    let obs_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: obs_dev.id,
        preview_sessions: Arc::clone(&preview_sessions),
    };
    let adm_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: adm_dev.id,
        preview_sessions,
    };

    let obs_err = super::rpc::dispatch_method(&obs_ctx, "system.pairing.create", json!({}))
        .await
        .unwrap_err();
    assert_eq!(obs_err.code, "forbidden");

    let created = super::rpc::dispatch_method(&adm_ctx, "system.pairing.create", json!({}))
        .await
        .expect("admin can create pairing");
    let code = created["code"].as_str().expect("code string");
    let secret = created["secret"].as_str().expect("secret string");
    assert!(!code.is_empty());
    assert!(!secret.is_empty());
    assert!(created["expiresAtUnixMs"].as_i64().unwrap_or(0) > 0);
    assert!(created["pairingUri"].as_str().is_some());
    assert!(created["candidateUrls"].as_array().is_some());

    let (paired_mobile, mobile_tok) = auth
        .verify_and_consume_pairing(code, secret, "Phone", "android")
        .expect("returned code+secret pairs new device");
    assert_eq!(paired_mobile.platform, "android");
    assert!(!mobile_tok.is_empty());
}

#[tokio::test]
async fn s3_remote_terminal_pty_echo_resize_and_kill_round_trip() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let device_id = pair_full_scope_test_device(&auth, "Remote Terminal Steer");
    let events = RemoteEventBus::new();
    let mut rx = events.subscribe_events();
    let ctx = super::rpc::RpcContext {
        auth,
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    // Ensure ESTOP is cleared before starting the PTY.
    let _ = crate::estop::resume_estop_inner();

    let started = super::rpc::dispatch_method(
        &ctx,
        "terminal.start",
        json!({
            "cwd": dir.0.to_string_lossy().to_string(),
            "cols": 90,
            "rows": 28,
            "engine": "shell"
        }),
    )
    .await
    .expect("terminal.start succeeds");
    assert_eq!(started["ok"], true);
    let session_id = started["sessionId"]
        .as_str()
        .expect("sessionId string")
        .to_string();
    assert!(super::terminal::is_remote_terminal(&session_id));
    assert!(crate::terminal::has_local_terminal_instance(&session_id));

    // Resize the PTY
    let resized = super::rpc::dispatch_method(
        &ctx,
        "terminal.resize",
        json!({
            "sessionId": session_id,
            "cols": 120,
            "rows": 40
        }),
    )
    .await
    .expect("terminal.resize succeeds");
    assert_eq!(resized["ok"], true);
    assert_eq!(resized["cols"], 120);
    assert_eq!(resized["rows"], 40);

    // Write a unique echo marker and assert it streams over the WS event bus
    let marker = format!("KITE_S3_ECHO_{}", uuid::Uuid::new_v4().simple());
    let wrote = super::rpc::dispatch_method(
        &ctx,
        "terminal.write",
        json!({
            "sessionId": session_id,
            "data": format!("echo {marker}\n")
        }),
    )
    .await
    .expect("terminal.write succeeds");
    assert_eq!(wrote["ok"], true);

    let mut collected = String::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(6);
    while tokio::time::Instant::now() < deadline && !collected.contains(&marker) {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, rx.recv()).await {
            Ok(Ok(ev)) if ev.event == "terminal.output" => {
                if ev.payload.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str())
                {
                    if let Some(chunk) = ev.payload.get("data").and_then(Value::as_str) {
                        collected.push_str(chunk);
                    }
                }
            }
            Ok(Ok(_)) => continue,
            Ok(Err(tokio::sync::broadcast::error::RecvError::Lagged(_))) => continue,
            _ => break,
        }
    }
    assert!(
        collected.contains(&marker),
        "expected terminal.output stream to contain '{marker}', got: {collected:?}"
    );

    // Kill the remote PTY and verify terminal.exit is broadcast + cleanup happened
    let killed = super::rpc::dispatch_method(
        &ctx,
        "terminal.kill",
        json!({ "sessionId": session_id }),
    )
    .await
    .expect("terminal.kill succeeds");
    assert_eq!(killed["ok"], true);
    assert_eq!(killed["terminated"], true);
    assert!(!super::terminal::is_remote_terminal(&session_id));
    assert!(!crate::terminal::has_local_terminal_instance(&session_id));

    let mut saw_exit = false;
    let exit_deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while tokio::time::Instant::now() < exit_deadline {
        let remaining = exit_deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, rx.recv()).await {
            Ok(Ok(ev)) if ev.event == "terminal.exit" => {
                if ev.payload.get("sessionId").and_then(Value::as_str) == Some(session_id.as_str())
                {
                    assert_eq!(ev.payload["reason"], "killed");
                    saw_exit = true;
                    break;
                }
            }
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }
    assert!(saw_exit, "expected terminal.exit event after terminal.kill");
}

#[tokio::test]
async fn s3_remote_terminal_enforces_steer_scope() {
    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let events = RemoteEventBus::new();

    let p_obs = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (obs_dev, _) = auth
        .verify_and_consume_pairing_with_scopes(
            &p_obs.code,
            &p_obs.secret,
            "ObserveOnly",
            "web",
            Some(vec!["observe".to_string()]),
        )
        .unwrap();

    let obs_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events,
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: obs_dev.id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    for (method, params) in [
        ("terminal.start", json!({ "cwd": dir.0.to_string_lossy().to_string() })),
        ("terminal.write", json!({ "sessionId": "s1", "data": "ls\n" })),
        ("terminal.resize", json!({ "sessionId": "s1", "cols": 80, "rows": 24 })),
        ("terminal.kill", json!({ "sessionId": "s1" })),
    ] {
        let err = super::rpc::dispatch_method(&obs_ctx, method, params)
            .await
            .unwrap_err();
        assert_eq!(
            err.code, "forbidden",
            "expected observe-only device to be rejected on {method}"
        );
    }
}

#[tokio::test]
async fn s3_remote_terminal_estop_kills_all_remote_ptys_and_blocks_new_ones() {
    struct EstopResetGuard;
    impl Drop for EstopResetGuard {
        fn drop(&mut self) {
            let _ = super::terminal::kill_all_remote_terminals("test_cleanup");
            let _ = crate::estop::resume_estop_inner();
        }
    }
    let _reset = EstopResetGuard;
    let _ = crate::estop::resume_estop_inner();

    let dir = TempDirGuard::new();
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let device_id = pair_full_scope_test_device(&auth, "ESTOP Terminal Test");
    let events = RemoteEventBus::new();
    let mut rx = events.subscribe_events();
    let ctx = super::rpc::RpcContext {
        auth,
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    let s1 = super::rpc::dispatch_method(
        &ctx,
        "terminal.start",
        json!({ "cwd": dir.0.to_string_lossy().to_string(), "engine": "shell" }),
    )
    .await
    .expect("start pty 1")["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    let s2 = super::rpc::dispatch_method(
        &ctx,
        "terminal.start",
        json!({ "cwd": dir.0.to_string_lossy().to_string(), "engine": "shell" }),
    )
    .await
    .expect("start pty 2")["sessionId"]
        .as_str()
        .unwrap()
        .to_string();

    assert!(super::terminal::is_remote_terminal(&s1));
    assert!(super::terminal::is_remote_terminal(&s2));

    // Activate ESTOP via RPC
    let estop_res = super::rpc::dispatch_method(
        &ctx,
        "system.estop.activate",
        json!({ "reason": "s3 test estop", "activatedBy": "test" }),
    )
    .await
    .expect("estop activate succeeds");
    assert_eq!(estop_res["active"], true);

    // Both remote PTYs must be killed and unregistered immediately
    assert!(!super::terminal::is_remote_terminal(&s1));
    assert!(!super::terminal::is_remote_terminal(&s2));
    assert!(!crate::terminal::has_local_terminal_instance(&s1));
    assert!(!crate::terminal::has_local_terminal_instance(&s2));
    assert_eq!(super::terminal::active_remote_terminal_count(), 0);

    // Verify terminal.exit events with reason "estop_activated" were emitted for both sessions
    let mut exited_ids = std::collections::HashSet::new();
    let deadline = tokio::time::Instant::now() + Duration::from_secs(2);
    while tokio::time::Instant::now() < deadline && exited_ids.len() < 2 {
        let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
        match tokio::time::timeout(remaining, rx.recv()).await {
            Ok(Ok(ev)) if ev.event == "terminal.exit" => {
                if ev.payload.get("reason").and_then(Value::as_str) == Some("estop_activated") {
                    if let Some(sid) = ev.payload.get("sessionId").and_then(Value::as_str) {
                        if sid == s1 || sid == s2 {
                            exited_ids.insert(sid.to_string());
                        }
                    }
                }
            }
            Ok(Ok(_)) => continue,
            _ => break,
        }
    }
    assert!(exited_ids.contains(&s1), "expected ESTOP exit event for {s1}");
    assert!(exited_ids.contains(&s2), "expected ESTOP exit event for {s2}");

    // Starting new remote terminals must be blocked while ESTOP is active
    let blocked = super::rpc::dispatch_method(
        &ctx,
        "terminal.start",
        json!({ "cwd": dir.0.to_string_lossy().to_string(), "engine": "shell" }),
    )
    .await
    .unwrap_err();
    assert_eq!(blocked.code, "estop_active");
}

struct RemoveWorkspaceGuard(Option<String>);
impl Drop for RemoveWorkspaceGuard {
    fn drop(&mut self) {
        if let Some(ws_id) = self.0.take() {
            crate::persist::workspaces()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .retain(|w| w.id != ws_id);
            crate::persist::paths()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .remove(&ws_id);
        }
    }
}

fn make_rpc_test_contexts(
    dir: &TempDirGuard,
) -> (
    Arc<AuthStore>,
    Arc<RemoteEventBus>,
    super::rpc::RpcContext,
    super::rpc::RpcContext,
) {
    let auth = Arc::new(AuthStore::new(dir.config_path()));
    let admin_dev_id = pair_full_scope_test_device(&auth, "Wave2 Admin");
    let pairing_obs = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (obs_dev, _) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing_obs.code,
            &pairing_obs.secret,
            "Wave2 Observer",
            "web",
            Some(vec!["observe".to_string()]),
        )
        .unwrap();
    let events = RemoteEventBus::new();
    let preview_sessions = Arc::new(super::preview_proxy::PreviewSessionStore::new());
    let admin_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: admin_dev_id,
        preview_sessions: Arc::clone(&preview_sessions),
    };
    let obs_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: obs_dev.id,
        preview_sessions,
    };
    (auth, events, admin_ctx, obs_ctx)
}

#[tokio::test]
async fn wave2_bootstrap_includes_host_profile_and_latest_event_seq() {
    let dir = TempDirGuard::new();
    let (_auth, events, _admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);

    events.publish("gateway.ping_note", json!({ "n": 1 }));
    events.publish_for_thread("thr-boot-1", "thread.delta", json!({ "n": 2 }));
    assert_eq!(events.latest_seq(), 2);

    let boot = super::rpc::dispatch_method(&obs_ctx, "system.bootstrap", json!({}))
        .await
        .expect("system.bootstrap");

    assert_eq!(boot["latestEventSeq"], json!(2));
    let profile = &boot["hostProfile"];
    assert!(profile.is_object(), "hostProfile must be present");
    assert!(
        matches!(
            profile["os"].as_str(),
            Some("windows" | "linux" | "macos" | "unknown")
        ),
        "unexpected hostProfile.os: {:?}",
        profile["os"]
    );
    assert!(!profile["arch"].as_str().unwrap_or("").is_empty());
    assert!(!profile["defaultShell"].as_str().unwrap_or("").is_empty());
    assert!(profile["toolchains"].is_array());
    assert!(profile["providers"].is_array());
    assert!(profile["mcpServers"].is_array());

    let caps: Vec<&str> = boot["capabilities"]
        .as_array()
        .unwrap()
        .iter()
        .filter_map(Value::as_str)
        .collect();
    assert!(caps.contains(&"hostProfile"));
    assert!(caps.contains(&"crossOsPorting"));
    assert!(caps.contains(&"eventReplay"));
}

#[tokio::test]
async fn wave2_thread_rename_updates_title_and_rejects_invalid() {
    let dir = TempDirGuard::new();
    let (_auth, events, admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);
    let mut rx = events.subscribe_events();

    let tid = format!("th-rename-{}", Uuid::new_v4().simple());
    let _cleanup = RemoveThreadGuard(Some(tid.clone()));
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": tid,
            "title": "Initial Title",
            "titleOrigin": "provisional",
            "provider": "antigravity",
            "status": "idle",
            "items": [],
            "createdAtUnixMs": 1000,
            "updatedAtUnixMs": 1000,
        }));
    }

    // Observe-only device must be rejected.
    let forbidden = super::rpc::dispatch_method(
        &obs_ctx,
        "thread.rename",
        json!({ "threadId": tid, "title": "Blocked Rename" }),
    )
    .await
    .unwrap_err();
    assert_eq!(forbidden.code, "forbidden");

    // Empty, control-char, and >200-char titles must be rejected.
    for bad_title in [
        "".to_string(),
        "   ".to_string(),
        "line1\nline2".to_string(),
        "tab\there".to_string(),
        "x".repeat(201),
    ] {
        let err = super::rpc::dispatch_method(
            &admin_ctx,
            "thread.rename",
            json!({ "threadId": tid, "title": bad_title }),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "invalid_params");
    }

    // Nonexistent thread returns not_found.
    let missing_err = super::rpc::dispatch_method(
        &admin_ctx,
        "thread.rename",
        json!({ "threadId": "nonexistent-rename-id", "title": "Valid Title" }),
    )
    .await
    .unwrap_err();
    assert_eq!(missing_err.code, "not_found");

    // Valid rename persists, indexes, and broadcasts thread.summary_updated.
    let renamed = super::rpc::dispatch_method(
        &admin_ctx,
        "thread.rename",
        json!({ "threadId": tid, "title": "  Clean Ported Title  " }),
    )
    .await
    .expect("thread.rename succeeds");
    assert_eq!(renamed["ok"], json!(true));
    assert_eq!(renamed["threadId"], json!(tid));
    assert_eq!(renamed["title"], json!("Clean Ported Title"));

    {
        let threads = crate::persist::threads().lock().unwrap();
        let stored = threads
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
            .expect("thread exists");
        assert_eq!(stored["title"], json!("Clean Ported Title"));
        assert_eq!(stored["titleOrigin"], json!("user"));
    }

    let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("summary_updated event timeout")
        .expect("summary_updated event");
    assert_eq!(ev.event, "thread.summary_updated");
    assert_eq!(ev.payload["threadId"], json!(tid));
    assert_eq!(ev.payload["summary"]["title"], json!("Clean Ported Title"));
}

#[tokio::test]
async fn wave2_events_replay_replays_since_cursor_and_enforces_observe_scope() {
    let dir = TempDirGuard::new();
    let (_auth, events, _admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);

    events.publish_for_thread("thr-a", "thread.delta", json!({ "step": 1 }));
    events.publish_for_thread("thr-a", "thread.delta", json!({ "step": 2 }));
    events.publish_for_thread("thr-b", "thread.delta", json!({ "step": 99 }));
    events.publish("estop_changed", json!({ "active": false }));

    let missing_cursor = super::rpc::dispatch_method(&obs_ctx, "events.replay", json!({}))
        .await
        .unwrap_err();
    assert_eq!(missing_cursor.code, "invalid_params");

    let page = super::rpc::dispatch_method(
        &obs_ctx,
        "events.replay",
        json!({ "afterSeq": 1, "threadId": "thr-a", "limit": 50 }),
    )
    .await
    .expect("events.replay succeeds with observe scope");

    assert_eq!(page["latestSeq"], json!(4));
    assert_eq!(page["oldestAvailableSeq"], json!(1));
    assert_eq!(page["resyncRequired"], json!(false));
    assert_eq!(page["truncated"], json!(false));

    let replayed = page["events"].as_array().unwrap();
    assert_eq!(replayed.len(), 2);
    assert_eq!(replayed[0]["seq"], json!(2));
    assert_eq!(replayed[0]["event"], json!("thread.delta"));
    assert_eq!(replayed[1]["seq"], json!(4));
    assert_eq!(replayed[1]["event"], json!("estop_changed"));
}

#[tokio::test]
async fn wave2_workspace_git_clone_rejects_unsafe_urls_flags_and_traversal() {
    let dir = TempDirGuard::new();
    let (_auth, _events, admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);

    // Observe-only device cannot clone.
    let obs_err = super::rpc::dispatch_method(
        &obs_ctx,
        "workspace.git_clone",
        json!({ "gitUrl": "https://github.com/acme/repo.git" }),
    )
    .await
    .unwrap_err();
    assert_eq!(obs_err.code, "forbidden");

    // Reject file://, http://, flag injection, traversal, whitespace, control chars, malformed SCP URLs.
    for bad_url in [
        "",
        "   ",
        "file:///etc/passwd",
        "FILE://localhost/tmp/repo",
        "http://github.com/acme/repo.git",
        "--upload-pack=sh",
        "-c",
        "https://github.com/acme/../secret.git",
        "https://github.com/acme/repo with spaces.git",
        "https://github.com/acme/repo.git\n",
        "git@github.com",
        "git@-evil:org/repo.git",
        "ext::sh -c id",
    ] {
        let err = super::rpc::dispatch_method(
            &admin_ctx,
            "workspace.git_clone",
            json!({ "gitUrl": bad_url }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.code, "invalid_params",
            "expected invalid_params for gitUrl={bad_url:?}"
        );
    }

    // Reject unsafe directoryName values.
    for bad_dir in ["../escape", "foo/bar", "foo\\bar", ".git", "-dash", "bad dir", "a..b"] {
        let err = super::rpc::dispatch_method(
            &admin_ctx,
            "workspace.git_clone",
            json!({
                "gitUrl": "https://github.com/acme/repo.git",
                "directoryName": bad_dir,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.code, "invalid_params",
            "expected invalid_params for directoryName={bad_dir:?}"
        );
    }

    // Reject branch flag injection.
    for bad_branch in ["--upload-pack=id", "feat..evil", "bad branch"] {
        let err = super::rpc::dispatch_method(
            &admin_ctx,
            "workspace.git_clone",
            json!({
                "gitUrl": "https://github.com/acme/repo.git",
                "directoryName": "safe-repo",
                "branch": bad_branch,
            }),
        )
        .await
        .unwrap_err();
        assert_eq!(
            err.code, "invalid_params",
            "expected invalid_params for branch={bad_branch:?}"
        );
    }
}

#[tokio::test]
async fn wave2_workspace_git_checkout_branch_and_dirty_guard() {
    let dir = TempDirGuard::new();
    let (_auth, _events, admin_ctx, _obs_ctx) = make_rpc_test_contexts(&dir);
    let repo_dir = dir.0.join("checkout-repo");
    std::fs::create_dir_all(&repo_dir).unwrap();

    let run = |cwd: &std::path::Path, args: &[&str]| {
        let out = crate::git::run_git(cwd, args).expect("git exec");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    };
    run(&repo_dir, &["init", "-b", "main"]);
    run(&repo_dir, &["config", "user.email", "test@kite.local"]);
    run(&repo_dir, &["config", "user.name", "Kite Test"]);
    std::fs::write(repo_dir.join("README.md"), "init\n").unwrap();
    std::fs::write(repo_dir.join(".gitignore"), ".kite/\n").unwrap();
    run(&repo_dir, &["add", "."]);
    run(&repo_dir, &["commit", "-m", "init"]);

    let ws_id = format!("ws-checkout-{}", Uuid::new_v4().simple());
    let _ws_cleanup = RemoveWorkspaceGuard(Some(ws_id.clone()));
    let _ = crate::persist::remember_workspace(
        crate::persist::Workspace {
            id: ws_id.clone(),
            display_name: "Checkout Repo".to_string(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        },
        repo_dir.clone(),
    );

    // Dirty tree blocks direct checkout, but allows createWorktree: true.
    std::fs::write(repo_dir.join("dirty.txt"), "uncommitted\n").unwrap();
    let dirty_err = super::rpc::dispatch_method(
        &admin_ctx,
        "workspace.git_checkout_branch",
        json!({ "workspaceId": ws_id, "branch": "feat/topic", "createIfMissing": true }),
    )
    .await
    .unwrap_err();
    assert_eq!(dirty_err.code, "dirty_working_tree");

    let wt_res = super::rpc::dispatch_method(
        &admin_ctx,
        "workspace.git_checkout_branch",
        json!({ "workspaceId": ws_id, "branch": "feat/topic", "createWorktree": true }),
    )
    .await
    .expect("createWorktree succeeds on dirty repo");
    assert_eq!(wt_res["ok"], json!(true));
    assert_eq!(wt_res["worktreeCreated"], json!(true));
    assert!(wt_res["branch"]
        .as_str()
        .unwrap_or("")
        .starts_with("kite/port/"));

    // Clean tree checks out new branch when createIfMissing: true.
    std::fs::remove_file(repo_dir.join("dirty.txt")).unwrap();
    let co_res = super::rpc::dispatch_method(
        &admin_ctx,
        "workspace.git_checkout_branch",
        json!({ "workspaceId": ws_id, "branch": "feat/clean-branch", "createIfMissing": true }),
    )
    .await
    .expect("checkout createIfMissing succeeds");
    assert_eq!(co_res["ok"], json!(true));
    assert_eq!(co_res["branch"], json!("feat/clean-branch"));
    assert_eq!(co_res["worktreeCreated"], json!(false));
}

#[tokio::test]
async fn wave2_thread_export_and_import_portable_round_trip() {
    let dir = TempDirGuard::new();
    let (_auth, events, admin_ctx, _obs_ctx) = make_rpc_test_contexts(&dir);
    let mut rx = events.subscribe_events();

    let src_dir = dir.0.join("src-repo");
    let dst_dir = dir.0.join("dst-repo");
    std::fs::create_dir_all(&src_dir).unwrap();
    std::fs::create_dir_all(&dst_dir).unwrap();

    let init_repo = |repo: &std::path::Path| {
        let run = |args: &[&str]| {
            let out = crate::git::run_git(repo, args).expect("git exec");
            assert!(out.status.success(), "git {:?} failed", args);
        };
        run(&["init", "-b", "main"]);
        run(&["config", "user.email", "test@kite.local"]);
        run(&["config", "user.name", "Kite Test"]);
        std::fs::write(repo.join("lib.rs"), "pub fn ver() -> u32 { 1 }\n").unwrap();
        run(&["add", "."]);
        run(&["commit", "-m", "init"]);
    };
    init_repo(&src_dir);
    init_repo(&dst_dir);

    // Dirty edit + safe untracked file + sensitive .env on source workspace.
    std::fs::write(src_dir.join("lib.rs"), "pub fn ver() -> u32 { 2 }\n").unwrap();
    std::fs::write(src_dir.join("notes.md"), "port notes\n").unwrap();
    std::fs::write(src_dir.join(".env"), "SECRET=do_not_port\n").unwrap();

    let src_ws_id = format!("ws-src-port-{}", Uuid::new_v4().simple());
    let dst_ws_id = format!("ws-dst-port-{}", Uuid::new_v4().simple());
    let _src_ws_guard = RemoveWorkspaceGuard(Some(src_ws_id.clone()));
    let _dst_ws_guard = RemoveWorkspaceGuard(Some(dst_ws_id.clone()));

    let _ = crate::persist::remember_workspace(
        crate::persist::Workspace {
            id: src_ws_id.clone(),
            display_name: "Source Repo".to_string(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        },
        src_dir.clone(),
    );
    let _ = crate::persist::remember_workspace(
        crate::persist::Workspace {
            id: dst_ws_id.clone(),
            display_name: "Target Repo".to_string(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 1,
            pinned: false,
            available: true,
        },
        dst_dir.clone(),
    );

    let src_tid = format!("th-port-src-{}", Uuid::new_v4().simple());
    let _src_thr_guard = RemoveThreadGuard(Some(src_tid.clone()));
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": src_tid,
            "title": "Fix cross-OS build",
            "workspaceId": src_ws_id,
            "provider": "codex",
            "providerSessionId": "private-session-xyz",
            "apiKey": "sk-proj-secret12345",
            "status": "idle",
            "items": [
                {
                    "id": "u1",
                    "kind": "user",
                    "text": "Check C:\\Users\\alice\\repo\\lib.rs without Bearer secret_tok_99"
                }
            ],
            "createdAtUnixMs": 1000,
            "updatedAtUnixMs": 1000,
        }));
    }

    let exported = super::rpc::dispatch_method(
        &admin_ctx,
        "thread.export_portable",
        json!({ "threadId": src_tid, "includeDirty": true }),
    )
    .await
    .expect("thread.export_portable");
    assert_eq!(exported["ok"], json!(true));
    let bundle = exported["bundle"].clone();
    assert_eq!(bundle["schemaVersion"], json!(2));
    assert_eq!(bundle["thread"]["providerSessionId"], Value::Null);
    assert!(bundle["thread"].get("apiKey").is_none());
    assert!(bundle["sourceHost"]["os"].as_str().is_some());
    assert!(bundle["dirtyPatch"]["unifiedDiff"]
        .as_str()
        .unwrap_or("")
        .contains("pub fn ver() -> u32 { 2 }"));
    let exported_text = bundle["thread"]["items"][0]["text"].as_str().unwrap();
    assert!(!exported_text.contains(r"C:\Users\alice"));
    assert!(!exported_text.contains("secret_tok_99"));

    let imported = super::rpc::dispatch_method(
        &admin_ctx,
        "thread.import_portable",
        json!({
            "bundle": bundle,
            "workspaceId": dst_ws_id,
            "sourceNodeId": "win-dev-1",
            "createWorktree": true,
            "applyDirtyPatch": true,
            "portMode": "auto",
            "titleOverride": "Ported Build Fix"
        }),
    )
    .await
    .expect("thread.import_portable");
    assert_eq!(imported["ok"], json!(true));
    let imported_tid = imported["threadId"].as_str().unwrap().to_string();
    let _imp_thr_guard = RemoveThreadGuard(Some(imported_tid.clone()));
    assert_eq!(imported["title"], json!("Ported Build Fix"));
    assert_eq!(imported["dirtyPatchApplied"], json!(true));
    assert_eq!(imported["resynced"], json!(false));
    assert!(imported["worktreeBranch"]
        .as_str()
        .unwrap_or("")
        .starts_with("kite/port/"));
    assert!(imported["portReport"]["manifestXml"]
        .as_str()
        .unwrap_or("")
        .contains("<host_port_manifest"));

    let wt_path = std::path::PathBuf::from(imported["worktreePath"].as_str().unwrap());
    assert!(std::fs::read_to_string(wt_path.join("lib.rs"))
        .unwrap()
        .contains("pub fn ver() -> u32 { 2 }"));
    assert_eq!(
        std::fs::read_to_string(wt_path.join("notes.md")).unwrap(),
        "port notes\n"
    );
    assert!(!wt_path.join(".env").exists());

    let ev = tokio::time::timeout(Duration::from_secs(1), rx.recv())
        .await
        .expect("import summary_updated timeout")
        .expect("import summary_updated event");
    assert_eq!(ev.event, "thread.summary_updated");
    assert_eq!(ev.payload["threadId"], json!(imported_tid));
}

#[tokio::test]
async fn wave2_receipts_budgets_and_standardized_load_wait_receipt() {
    let dir = TempDirGuard::new();
    let (_auth, _events, _admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);

    let tid = format!("th-rcpt-{}", Uuid::new_v4().simple());
    let _cleanup = RemoveThreadGuard(Some(tid.clone()));
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": tid,
            "title": "Usage Thread",
            "provider": "codex",
            "model": "gpt-5",
            "status": "done",
            "usage": {
                "inputTokens": 300,
                "outputTokens": 120,
                "costUsd": 0.015,
                "wallMs": 900
            },
            "items": [
                { "id": "u1", "kind": "user", "text": "ping" },
                { "id": "a1", "kind": "assistant", "text": "pong" }
            ],
            "createdAtUnixMs": 1000,
            "updatedAtUnixMs": 1000,
        }));
    }

    let loaded = super::rpc::dispatch_method(
        &obs_ctx,
        "thread.load",
        json!({ "threadId": tid }),
    )
    .await
    .expect("thread.load");
    assert_eq!(loaded["receipt"]["inputTokens"], json!(300));
    assert_eq!(loaded["receipt"]["outputTokens"], json!(120));
    assert_eq!(loaded["receipt"]["totalTokens"], json!(420));
    assert_eq!(loaded["receipt"]["costUsd"], json!(0.015));
    assert_eq!(loaded["receipt"]["wallMs"], json!(900));

    let waited = super::rpc::dispatch_method(
        &obs_ctx,
        "subagent.wait",
        json!({ "threadId": tid, "timeoutMs": 500 }),
    )
    .await
    .expect("subagent.wait");
    assert_eq!(waited["receipt"]["totalTokens"], json!(420));
    assert_eq!(waited["results"][0]["receipt"]["totalTokens"], json!(420));

    let summaries = super::rpc::dispatch_method(
        &obs_ctx,
        "receipts.summary",
        json!({ "limit": 10 }),
    )
    .await
    .expect("receipts.summary");
    assert!(summaries["summaries"].is_array());
    assert!(summaries["recent"].is_array());

    let budgets = super::rpc::dispatch_method(&obs_ctx, "budgets.status", json!({}))
        .await
        .expect("budgets.status");
    assert!(budgets["scopes"].is_array());
}

struct AutomationsDisabledGuard;
impl Drop for AutomationsDisabledGuard {
    fn drop(&mut self) {
        super::set_automations_disabled(false);
    }
}

#[test]
fn remote_node_policy_defaults_persists_and_checks_host_profile() {
    let dir = TempDirGuard::new();
    let nodes_path = dir.0.join("remote-nodes.json");
    let seed = json!({
        "nodes": [
            {
                "id": "vps-1",
                "name": "VPS Node",
                "baseUrl": "https://vps.example.ts.net",
                "deviceToken": "tok-1"
            },
            {
                "id": "vps-2",
                "name": "VPS No Auto",
                "baseUrl": "https://vps2.example.ts.net",
                "deviceToken": "tok-2",
                "allowAutomations": true,
                "hostProfile": {
                    "os": "linux",
                    "automationsEnabled": false
                }
            }
        ]
    });
    std::fs::write(&nodes_path, serde_json::to_string_pretty(&seed).unwrap())
        .expect("write seed remote-nodes.json");

    let store = super::client::RemoteNodeStore::new(nodes_path.clone());
    let nodes = store.list_nodes();
    let vps1 = nodes.iter().find(|n| n.id == "vps-1").expect("vps-1");
    assert!(!vps1.allow_automations, "allow_automations must default to false");

    let err_policy = store
        .check_node_automations_allowed("vps-1")
        .expect_err("must reject when allow_automations is false");
    assert!(err_policy.contains("on-demand only"), "unexpected err: {err_policy}");

    let err_missing = store
        .check_node_automations_allowed("missing-node")
        .expect_err("must reject unknown node");
    assert!(err_missing.contains("not found"));

    let updated = store
        .set_node_policy("vps-1", true)
        .expect("set_node_policy true");
    assert!(updated.allow_automations);
    store
        .check_node_automations_allowed("vps-1")
        .expect("allowed once policy is true and host_profile is None");

    // Reload from disk to verify persistence.
    let reloaded = super::client::RemoteNodeStore::new(nodes_path);
    let vps1_reloaded = reloaded
        .list_nodes()
        .into_iter()
        .find(|n| n.id == "vps-1")
        .expect("vps-1 reloaded");
    assert!(vps1_reloaded.allow_automations);

    let err_host_disabled = reloaded
        .check_node_automations_allowed("vps-2")
        .expect_err("must reject when host_profile.automations_enabled is false");
    assert!(
        err_host_disabled.contains("--no-automations"),
        "unexpected err: {err_host_disabled}"
    );
}

#[tokio::test]
async fn rpc_blocks_unattended_automations_when_disabled_but_allows_interactive() {
    let _guard = AutomationsDisabledGuard;
    super::set_automations_disabled(true);

    let ctx = make_rpc_test_ctx();
    for method in ["campaign.start", "playbook.run", "agent.playbooks.run", "routine.run"] {
        let frame_raw = super::rpc::dispatch_frame(
            &ctx,
            &json!({ "type": "req", "id": "req-1", "method": method, "params": {} }).to_string(),
        )
        .await
        .expect("response frame");
        let frame: Value = serde_json::from_str(&frame_raw).expect("valid json");
        assert_eq!(frame["ok"], json!(false), "method {method} should fail");
        assert_eq!(
            frame["error"]["code"],
            json!("automations_disabled"),
            "method {method} should return automations_disabled"
        );
    }

    let ping_res = super::rpc::dispatch_method(&ctx, "system.ping", json!({}))
        .await
        .expect("system.ping must remain allowed");
    assert_eq!(ping_res["ok"], json!(true));
}

#[test]
fn sanitize_git_remote_url_strips_credentials_and_preserves_clean_urls() {
    assert_eq!(
        super::rpc::sanitize_git_remote_url("https://user:s3cr3t@github.com/org/repo.git"),
        "https://github.com/org/repo.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("https://ghp_token123@github.com/org/repo.git"),
        "https://github.com/org/repo.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("http://alice:pass@git.internal:8080/team/app.git"),
        "http://git.internal:8080/team/app.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("https://github.com/org/repo.git"),
        "https://github.com/org/repo.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("git@github.com:org/repo.git"),
        "git@github.com:org/repo.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("ssh://git@github.com/org/repo.git"),
        "ssh://git@github.com/org/repo.git"
    );
    assert_eq!(
        super::rpc::sanitize_git_remote_url("ssh://user:pass@github.com/org/repo.git"),
        "ssh://github.com/org/repo.git"
    );
}

static CONTEXT_MIRROR_TEST_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
async fn context_mirror_bootstrap_advertises_capability_and_enforces_scopes() {
    let _guard = CONTEXT_MIRROR_TEST_LOCK.lock().await;
    let dir = TempDirGuard::new();
    let (auth, events, _admin_ctx, obs_ctx) = make_rpc_test_contexts(&dir);

    let boot = super::rpc::dispatch_method(&obs_ctx, "system.bootstrap", json!({}))
        .await
        .expect("system.bootstrap succeeds");
    let caps = boot["capabilities"]
        .as_array()
        .expect("capabilities must be an array");
    assert!(
        caps.iter().any(|c| c.as_str() == Some("contextMirror")),
        "system.bootstrap capabilities must include contextMirror: {caps:?}"
    );

    let status = super::rpc::dispatch_method(&obs_ctx, "context_mirror.status", json!({}))
        .await
        .expect("observe scope can call context_mirror.status");
    assert!(status.get("synced").and_then(Value::as_bool).is_some());
    assert!(status.get("pendingRemoteProposalsCount").is_some());

    let push_err = super::rpc::dispatch_method(&obs_ctx, "context_mirror.push", json!({}))
        .await
        .expect_err("observe scope must not call context_mirror.push");
    assert_eq!(push_err.code, "forbidden");

    let drain_err =
        super::rpc::dispatch_method(&obs_ctx, "context_mirror.drain_proposals", json!({}))
            .await
            .expect_err("observe scope must not call context_mirror.drain_proposals");
    assert_eq!(drain_err.code, "forbidden");

    let pairing_steer = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (steer_dev, _) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing_steer.code,
            &pairing_steer.secret,
            "Mirror Steer",
            "web",
            Some(vec!["observe".to_string(), "steer".to_string()]),
        )
        .unwrap();
    let steer_ctx = super::rpc::RpcContext {
        auth: Arc::clone(&auth),
        events,
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: steer_dev.id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    let drained =
        super::rpc::dispatch_method(&steer_ctx, "context_mirror.drain_proposals", json!({}))
            .await
            .expect("steer scope can call context_mirror.drain_proposals");
    assert_eq!(drained["ok"], json!(true));
    assert!(drained["proposals"].is_array());
    assert_eq!(
        drained["count"].as_u64(),
        Some(drained["proposals"].as_array().unwrap().len() as u64)
    );

    let status_after =
        super::rpc::dispatch_method(&obs_ctx, "context_mirror.status", json!({}))
            .await
            .expect("context_mirror.status succeeds after drain");
    assert_eq!(status_after["pendingRemoteProposalsCount"], json!(0));
}

#[tokio::test]
async fn context_mirror_push_validates_persists_dedups_and_publishes_event() {
    let _guard = CONTEXT_MIRROR_TEST_LOCK.lock().await;
    let dir = TempDirGuard::new();
    let (auth, events, _admin_ctx, _obs_ctx) = make_rpc_test_contexts(&dir);
    let pairing_steer = auth.create_pairing(Some(DEFAULT_REMOTE_PORT)).unwrap();
    let (steer_dev, _) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing_steer.code,
            &pairing_steer.secret,
            "Mirror Steer Push",
            "web",
            Some(vec!["observe".to_string(), "steer".to_string()]),
        )
        .unwrap();
    let steer_ctx = super::rpc::RpcContext {
        auth,
        events: Arc::clone(&events),
        subscribed_threads: Arc::new(std::sync::Mutex::new(std::collections::HashSet::new())),
        device_id: steer_dev.id,
        preview_sessions: Arc::new(super::preview_proxy::PreviewSessionStore::new()),
    };

    let bad_schema = super::rpc::dispatch_method(
        &steer_ctx,
        "context_mirror.push",
        json!({
            "payload": {
                "schemaVersion": 999,
                "exportedAtUnixMs": 1_700_000_000_000u64,
                "sourceHostName": "desktop-primary",
                "sourceOs": "windows",
                "checksum": "bad-schema",
                "sharedUserMd": "",
                "argosMemoryMd": "",
                "argosLearned": [],
                "projectMemoryDigest": [],
                "activeWorkstreams": [],
                "repoStates": []
            }
        }),
    )
    .await
    .expect_err("invalid schemaVersion must be rejected");
    assert_eq!(bad_schema.code, "invalid_params");

    let oversized_text = "x".repeat(super::context_mirror::MAX_CONTEXT_MIRROR_PAYLOAD_BYTES + 1024);
    let oversized_err = super::rpc::dispatch_method(
        &steer_ctx,
        "context_mirror.push",
        json!({
            "payload": {
                "schemaVersion": super::context_mirror::CONTEXT_MIRROR_SCHEMA_VERSION,
                "exportedAtUnixMs": 1_700_000_000_000u64,
                "sourceHostName": "desktop-primary",
                "sourceOs": "windows",
                "checksum": "oversized",
                "sharedUserMd": oversized_text,
                "argosMemoryMd": "",
                "argosLearned": [],
                "projectMemoryDigest": [],
                "activeWorkstreams": [],
                "repoStates": []
            }
        }),
    )
    .await
    .expect_err("oversized payload must be rejected");
    assert_eq!(oversized_err.code, "invalid_params");

    let unique_checksum = format!("sha256-rpc-test-{}", Uuid::new_v4().simple());
    let valid_payload = json!({
        "schemaVersion": super::context_mirror::CONTEXT_MIRROR_SCHEMA_VERSION,
        "exportedAtUnixMs": 1_700_000_000_000u64,
        "sourceHostName": "desktop-primary",
        "sourceOs": "windows",
        "checksum": unique_checksum,
        "sharedUserMd": "# User\nPrefers concise replies.\n",
        "sharedCalibrationMd": "# Calibration\nMacro consolidated waves.\n",
        "argosMemoryMd": "# Argos Memory\nPrimary brain.\n",
        "argosLearned": [],
        "agentSnapshots": [
            {
                "agentId": "evolution-architect",
                "name": "Evolution Architect",
                "purpose": "Macro UX upgrades",
                "engine": "claude-code",
                "proactivePosture": "proactive",
                "reflectionMode": "auto",
                "soulMd": "# Soul\n",
                "calibrationMd": "# Agent Calibration\n",
                "memoryMd": "# Memory\n"
            }
        ],
        "projectMemoryDigest": [],
        "activeWorkstreams": [],
        "repoStates": []
    });

    let mut rx = events.subscribe_events();
    let pushed = super::rpc::dispatch_method(
        &steer_ctx,
        "context_mirror.push",
        json!({ "payload": valid_payload.clone() }),
    )
    .await
    .expect("valid context_mirror.push succeeds");
    assert_eq!(pushed["ok"], json!(true));
    assert_eq!(pushed["updated"], json!(true));
    assert_eq!(pushed["skippedNoOp"], json!(false));
    assert_eq!(pushed["synced"], json!(true));
    assert_eq!(pushed["syncedAgentCount"], json!(1));
    assert_eq!(pushed["checksum"], json!(unique_checksum));
    assert_eq!(pushed["sourceHostName"], json!("desktop-primary"));
    assert_eq!(pushed["sourceOs"], json!("windows"));

    let roaming = crate::persist::roaming_app_dir();
    assert!(roaming.join("primary-context-mirror.json").is_file());
    assert!(roaming.join("context-mirror").join("mirror-user.md").is_file());
    assert!(roaming.join("context-mirror").join("mirror-calibration.md").is_file());
    assert!(roaming.join("context-mirror").join("mirror-roster.json").is_file());
    assert!(roaming.join("context-mirror").join("mirror-memory.md").is_file());
    assert!(roaming.join("context-mirror").join("mirror-learned.json").is_file());

    let ev = tokio::time::timeout(Duration::from_secs(2), rx.recv())
        .await
        .expect("timed out waiting for context_mirror.updated")
        .expect("event channel open");
    assert_eq!(ev.event, "context_mirror.updated");
    assert_eq!(ev.payload["checksum"], json!(unique_checksum));

    let deduped = super::rpc::dispatch_method(
        &steer_ctx,
        "context_mirror.push",
        valid_payload,
    )
    .await
    .expect("duplicate checksum context_mirror.push succeeds as no-op");
    assert_eq!(deduped["ok"], json!(true));
    assert_eq!(deduped["updated"], json!(false));
    assert_eq!(deduped["skippedNoOp"], json!(true));
    assert_eq!(deduped["checksum"], json!(unique_checksum));
}

#[tokio::test]
async fn approve_only_device_rejected_with_403_on_http_read_and_attachment_routes() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;

    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, approve_token) = auth
        .verify_and_consume_pairing_with_scopes(
            &pairing.code,
            &pairing.secret,
            "Approver",
            "android",
            Some(vec!["approve".to_string()]),
        )
        .unwrap();

    let client = reqwest::Client::new();
    let base = format!("http://{addr}");

    for path in [
        "/api/v1/mobile/update",
        "/api/v1/mobile/update/apk",
        "/api/v1/workspace/file/preview?path=README.md",
        "/api/v1/campaigns/evidence?sliceId=s1&artifactIndex=0",
        "/api/v1/workspace/file/raw?path=shot.png",
        "/api/v1/marketplace/wallpapers/preview?id=w1",
    ] {
        let resp = client
            .get(format!("{base}{path}"))
            .header("Authorization", format!("Bearer {approve_token}"))
            .send()
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            reqwest::StatusCode::FORBIDDEN,
            "expected 403 for approve-only device on GET {path}"
        );
    }

    let att_resp = client
        .post(format!("{base}/api/v1/threads/thread-1/attachments"))
        .header("Authorization", format!("Bearer {approve_token}"))
        .json(&json!({
            "displayName": "test.txt",
            "mimeType": "text/plain",
            "dataBase64": "aGVsbG8="
        }))
        .send()
        .await
        .unwrap();
    assert_eq!(
        att_resp.status(),
        reqwest::StatusCode::FORBIDDEN,
        "expected 403 for approve-only device on POST /api/v1/threads/thread-1/attachments"
    );
}

#[tokio::test]
async fn ws_rejects_disallowed_origin_header_with_403() {
    let dir = TempDirGuard::new();
    let (auth, _events, addr, _srv) = spawn_test_gateway(&dir).await;

    let pairing = auth.create_pairing(Some(addr.port())).unwrap();
    let (_dev, token) = auth
        .verify_and_consume_pairing(&pairing.code, &pairing.secret, "Phone", "android")
        .unwrap();

    let mut evil_req = format!("ws://{addr}/ws").into_client_request().unwrap();
    evil_req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    evil_req
        .headers_mut()
        .insert("Origin", HeaderValue::from_static("https://evil.example.com"));

    let evil_err = tokio_tungstenite::connect_async(evil_req).await.unwrap_err();
    match evil_err {
        WsError::Http(resp) => assert_eq!(resp.status(), StatusCode::FORBIDDEN),
        other => panic!("expected 403 for evil Origin on WS upgrade, got {other:?}"),
    }

    let mut ok_req = format!("ws://{addr}/ws").into_client_request().unwrap();
    ok_req.headers_mut().insert(
        AUTHORIZATION,
        HeaderValue::from_str(&format!("Bearer {token}")).unwrap(),
    );
    ok_req
        .headers_mut()
        .insert("Origin", HeaderValue::from_static("http://127.0.0.1:5173"));
    let (mut ok_ws, _) = tokio_tungstenite::connect_async(ok_req)
        .await
        .expect("allowed loopback Origin should upgrade");
    let _ = ok_ws.close(None).await;
}

#[test]
fn preview_bootstrap_ignores_x_forwarded_proto_from_non_loopback_peer() {
    let headers = vec![("X-Forwarded-Proto".to_string(), "https".to_string())];
    assert!(super::server::is_forwarded_https(
        Some(std::net::IpAddr::from([127, 0, 0, 1])),
        &headers
    ));
    assert!(!super::server::is_forwarded_https(
        Some(std::net::IpAddr::from([192, 168, 1, 50])),
        &headers
    ));
    assert!(!super::server::is_forwarded_https(None, &headers));
}
