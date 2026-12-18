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

#[test]
fn restricted_thread_role_cannot_be_escalated_via_x_kite_role_header() {
    let tid = format!("restricted-role-test-{}", uuid::Uuid::new_v4().simple());
    {
        let mut threads = crate::persist::threads().lock().unwrap();
        threads.push(json!({
            "id": tid,
            "subagentRole": "research",
            "swarmMemberName": "scout-1"
        }));
    }

    // Caller attempts to escalate via X-Kite-Role: hunter
    let mut escalated_hdrs = HashMap::new();
    escalated_hdrs.insert("x-kite-thread-id".to_string(), tid.clone());
    escalated_hdrs.insert("x-kite-role".to_string(), "hunter".to_string());
    let resolved_escalated = resolve_mcp_http_call_headers("/mcp", &escalated_hdrs);
    assert_eq!(resolved_escalated.role.as_deref(), Some("research"));
    let subset = resolved_escalated
        .tool_subset
        .expect("restricted thread must keep research tool_subset");
    assert!(subset.iter().any(|t| t == "kite_outline"));
    assert!(!subset.iter().any(|t| t == "kite_subagent_run"));

    // Caller omits X-Kite-Role altogether
    let mut omitted_hdrs = HashMap::new();
    omitted_hdrs.insert("x-kite-thread-id".to_string(), tid.clone());
    let resolved_omitted = resolve_mcp_http_call_headers("/mcp", &omitted_hdrs);
    assert_eq!(resolved_omitted.role.as_deref(), Some("research"));
    assert!(resolved_omitted.tool_subset.is_some());

    // Cleanup
    let mut threads = crate::persist::threads().lock().unwrap();
    threads.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
}
