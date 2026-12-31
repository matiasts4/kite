use super::*;
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener as TokioTcpListener;
use tokio_tungstenite::tungstenite::Message;

#[test]
fn tracks_reuses_yields_and_cleans_up_only_kite_owned_targets() {
    let t1 = ChromeOwnedTarget {
        surface_id: "chrome-tab-unit-1".to_string(),
        target_id: "TGT-1".to_string(),
        ws_debugger_url: "ws://127.0.0.1:9222/devtools/page/TGT-1".to_string(),
        url: "http://localhost:3000/".to_string(),
        title: "App".to_string(),
        owner_thread_id: Some("thread-chrome-a".to_string()),
        last_active_ms: 1000,
        takeover_requested: false,
    };
    let t2 = ChromeOwnedTarget {
        surface_id: "chrome-tab-unit-2".to_string(),
        target_id: "TGT-2".to_string(),
        ws_debugger_url: "ws://127.0.0.1:9222/devtools/page/TGT-2".to_string(),
        url: "http://localhost:3000/b".to_string(),
        title: "App B".to_string(),
        owner_thread_id: Some("thread-chrome-b".to_string()),
        last_active_ms: 2000,
        takeover_requested: false,
    };
    track_kite_owned_chrome_target(t1);
    track_kite_owned_chrome_target(t2);

    assert!(is_chrome_surface("chrome-tab-unit-1"));
    let reused = find_reusable_chrome_surface_for_thread(Some("thread-chrome-a"))
        .expect("reusable thread target");
    assert_eq!(reused.target_id, "TGT-1");

    assert!(yield_chrome_target_to_user("chrome-tab-unit-1"));
    assert!(find_reusable_chrome_surface_for_thread(Some("thread-chrome-a")).is_none());
    assert!(target_ws_url_for("chrome-tab-unit-1").is_err());

    let removed = untrack_kite_owned_chrome_target("chrome-tab-unit-1");
    assert_eq!(removed.map(|(_, _, id)| id), Some("TGT-1".to_string()));
    assert!(untrack_kite_owned_chrome_target("user-non-kite-tab").is_none());
    assert_eq!(
        find_reusable_chrome_surface_for_thread(Some("thread-chrome-b"))
            .map(|t| t.target_id),
        Some("TGT-2".to_string())
    );

    let _ = untrack_kite_owned_chrome_target("chrome-tab-unit-2");
}

#[test]
fn selects_exact_requested_browser_kind_over_first_installed() {
    let installs = vec![
        DiscoveredChromeInstallation {
            kind: ChromeBrowserKind::Edge,
            browser_name: "Microsoft Edge".to_string(),
            user_data_dir: r"C:\Edge".to_string(),
            executable_path: Some(r"C:\Edge\msedge.exe".to_string()),
            active_port: None,
            profiles: vec![],
        },
        DiscoveredChromeInstallation {
            kind: ChromeBrowserKind::Brave,
            browser_name: "Brave Browser".to_string(),
            user_data_dir: r"C:\Brave".to_string(),
            executable_path: Some(r"C:\Brave\brave.exe".to_string()),
            active_port: None,
            profiles: vec![],
        },
    ];
    let picked = select_matching_installation(&installs, Some("brave"), None, None)
        .expect("picked brave");
    assert_eq!(picked.kind, ChromeBrowserKind::Brave);
    assert_eq!(picked.browser_name, "Brave Browser");
}

#[tokio::test]
async fn connects_opens_reuses_and_closes_tab_against_loopback_cdp_server() {
    let http_listener = TokioTcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_port = http_listener.local_addr().unwrap().port();
    let ws_listener = TokioTcpListener::bind("127.0.0.1:0").await.unwrap();
    let ws_port = ws_listener.local_addr().unwrap().port();
    let page_ws_url = format!("ws://127.0.0.1:{ws_port}/devtools/page/MOCK-1");
    let browser_ws_url = format!("ws://127.0.0.1:{ws_port}/devtools/browser/MOCK-B");

    let browser_ws_for_http = browser_ws_url.clone();
    let page_ws_for_http = page_ws_url.clone();
    let http_task = tokio::spawn(async move {
        for _ in 0..8 {
            let Ok((mut sock, _)) = http_listener.accept().await else {
                break;
            };
            let mut buf = [0u8; 2048];
            let n = sock.read(&mut buf).await.unwrap_or(0);
            let req = String::from_utf8_lossy(&buf[..n]);
            let first_line = req.lines().next().unwrap_or("");
            let body = if first_line.contains("/json/version") {
                json!({
                    "Browser": "Brave/136.0.0.0",
                    "webSocketDebuggerUrl": browser_ws_for_http
                })
                .to_string()
            } else if first_line.contains("/json/list") {
                json!([{
                    "id": "MOCK-1",
                    "type": "page",
                    "title": "Mock Page",
                    "url": "http://localhost:3000/",
                    "webSocketDebuggerUrl": page_ws_for_http
                }])
                .to_string()
            } else if first_line.contains("/json/new") {
                json!({
                    "id": "MOCK-1",
                    "title": "Mock Page",
                    "webSocketDebuggerUrl": page_ws_for_http
                })
                .to_string()
            } else {
                "\"Target is closing\"".to_string()
            };
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = sock.write_all(resp.as_bytes()).await;
        }
    });

    let ws_task = tokio::spawn(async move {
        for _ in 0..6 {
            let Ok((stream, _)) = ws_listener.accept().await else {
                break;
            };
            let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else {
                continue;
            };
            if let Some(Ok(Message::Text(txt))) = ws.next().await {
                let parsed: Value = serde_json::from_str(&txt).unwrap_or_default();
                let id = parsed.get("id").and_then(Value::as_u64).unwrap_or(1);
                let method = parsed.get("method").and_then(Value::as_str).unwrap_or("");
                let result = match method {
                    "Target.createTarget" => json!({ "targetId": "MOCK-1" }),
                    "Target.closeTarget" => json!({ "success": true }),
                    "Page.navigate" => json!({ "frameId": "F-1" }),
                    _ => json!({ "ok": true }),
                };
                let reply = json!({ "id": id, "result": result }).to_string();
                let _ = ws.send(Message::Text(reply)).await;
            }
        }
    });

    let (st, _) = connect_local_chrome(
        Some("Default"),
        Some(http_port),
        None,
        Some("brave"),
        None,
        &[],
    )
    .await
    .expect("connect to mock loopback CDP");
    assert!(st.connected);
    assert_eq!(st.endpoint.as_deref(), Some(format!("http://127.0.0.1:{http_port}").as_str()));

    let (tab1, reused1) =
        open_or_reuse_chrome_tab("http://localhost:3000/a", None, Some("thread-mock"), false)
            .await
            .expect("open mock tab");
    assert!(!reused1);
    assert_eq!(tab1.target_id, "MOCK-1");

    let (tab2, reused2) =
        open_or_reuse_chrome_tab("http://localhost:3000/b", None, Some("thread-mock"), false)
            .await
            .expect("reuse mock tab");
    assert!(reused2);
    assert_eq!(tab2.surface_id, tab1.surface_id);

    let after_disc = disconnect_local_chrome(true).await;
    assert!(!after_disc.connected);
    assert_eq!(after_disc.kite_owned_tab_count, 0);

    http_task.abort();
    ws_task.abort();
}
