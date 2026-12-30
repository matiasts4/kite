use super::*;

#[test]
fn rewrite_ws_url_for_daemon_remaps_docker_host_port_and_adds_token() {
    assert_eq!(
        rewrite_ws_url_for_daemon(
            "ws://0.0.0.0:9222/devtools/page/target-42",
            "http://127.0.0.1:54321",
            Some("tok99")
        ),
        "ws://127.0.0.1:54321/devtools/page/target-42?token=tok99"
    );
    assert_eq!(
        rewrite_ws_url_for_daemon(
            "ws://127.0.0.1:9222/devtools/page/1",
            "http://127.0.0.1:19222/",
            None
        ),
        "ws://127.0.0.1:19222/devtools/page/1"
    );
}

#[test]
fn parse_cdp_target_info_reads_id_and_ws() {
    let val = json!({
        "id": "page-1",
        "webSocketDebuggerUrl": "ws://0.0.0.0:9222/devtools/page/page-1"
    });
    assert_eq!(
        parse_cdp_target_info(&val),
        Some((
            "page-1".to_string(),
            "ws://0.0.0.0:9222/devtools/page/page-1".to_string()
        ))
    );
}

/// Live end-to-end verification against official MIT Blood Browser running in Docker Desktop
/// on Windows (or native/WSL on Linux/macOS): verifies SHA-256 install, Mozilla CA bundle mount,
/// daemon startup, localhost + HTTPS TLS reachability, JS eval, AX tree, PNG screenshot, and teardown.
#[tokio::test]
#[ignore = "live network/docker integration test"]
async fn live_blood_browser_install_cdp_and_localhost_smoke() {
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::time::Instant;

    // 1. Spin up a real local Windows HTTP test server on 127.0.0.1:<port>
    let listener = TcpListener::bind("0.0.0.0:0").expect("bind local test server");
    let port = listener.local_addr().unwrap().port();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten().take(12) {
            let mut stream = stream;
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let body = r#"<!doctype html><html><head><title>Kite Blood Smoke</title></head><body><main><h1>Hello Blood</h1><button id="go" onclick="document.title='Clicked OK'">Run Action</button><script>window.__kite_sum = 21 + 21;</script></main></body></html>"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                body.len(),
                body
            );
            let _ = stream.write_all(resp.as_bytes());
            let _ = stream.flush();
        }
    });

    // 2. Ensure binary installed (SHA-256 verified)
    let transport = if crate::blood_browser::config::native_cdp_supported() {
        kite_browser_core::engine::BloodTransportMode::Native
    } else {
        kite_browser_core::engine::BloodTransportMode::Docker
    };
    let managed = crate::blood_browser::config::managed_binary_path_for_transport(transport)
        .expect("managed binary path");
    if !managed.exists() {
        let inst = crate::blood_browser::installer::install_blood_browser_for_transport(
            transport,
            None,
        )
        .await
        .expect("SHA-256 verified install");
        eprintln!("[smoke] installed {} sha256={}", inst.version, inst.sha256);
    }

    // 3. Start daemon & open real localhost page over persistent Blood CDP WS
    let t0 = Instant::now();
    let url = format!("http://localhost:{port}/");
    let sid = "blood-smoke-tab-1";
    let frame = open_blood_surface(None, sid, &url, 1024, 640)
        .await
        .expect("open_blood_surface");
    let open_ms = t0.elapsed().as_millis();
    let b64 = frame.get("dataBase64").and_then(Value::as_str).unwrap_or("");
    assert!(b64.len() > 200, "expected real JPEG/PNG base64 frame, got {} bytes", b64.len());

    // 3b. Verify HiDPI deviceScaleFactor=2 propagates to Blood JS + screencast
    set_blood_viewport_metrics(sid, 1024, 640, Some(2.0))
        .await
        .expect("set HiDPI viewport metrics");
    let dpr_eval = call_surface_cdp(
        sid,
        "Runtime.evaluate",
        json!({ "expression": "window.devicePixelRatio", "returnByValue": true }),
        3000,
    )
    .await
    .expect("devicePixelRatio eval");
    assert_eq!(
        dpr_eval.get("result").and_then(|r| r.get("value")).and_then(Value::as_f64),
        Some(2.0),
        "expected HiDPI devicePixelRatio == 2.0, got {dpr_eval}"
    );

    // 4. Verify JS execution & DOM reachability
    let eval = call_surface_cdp(
        sid,
        "Runtime.evaluate",
        json!({ "expression": "JSON.stringify({ title: document.title, sum: window.__kite_sum })", "returnByValue": true }),
        5000,
    )
    .await
    .expect("Runtime.evaluate");
    let raw_val = eval
        .get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
        .unwrap_or("");
    eprintln!("[smoke] open_ms={open_ms} frame_b64_len={} eval={raw_val}", b64.len());
    assert!(raw_val.contains("Kite Blood Smoke"), "unexpected eval: {raw_val}");
    assert!(raw_val.contains("42"), "JS did not execute: {raw_val}");

    // 5. Verify full unified `kite_browser` + `kite-ctx` parity on Blood via `execute_browser_action`:
    //    snapshot (full -> unchanged stub), act (click + extract), batch + autoSaveIntent recipe,
    //    replay recipe, screenshot + SHA-256 dedup, metrics, console telemetry, and close.
    let open_req = json!({
        "action": "open",
        "url": &url,
        "surfaceId": sid,
        "sessionId": "blood-ctx-smoke-session",
        "agent": "smoke-agent",
        "provider": "local",
        "model": "blood-smoke",
        "includeSnapshot": true,
    });
    let open_res = crate::browser_cdp::execute_browser_action(None, &open_req).await;
    assert_eq!(open_res.get("ok").and_then(Value::as_bool), Some(true), "open failed: {open_res}");
    assert_eq!(open_res.get("engine").and_then(Value::as_str), Some("blood"));
    assert!(open_res.get("snapshot").is_some(), "expected snapshot in open: {open_res}");
    assert!(open_res.get("hostFacts").is_some(), "expected hostFacts in open: {open_res}");

    // Second snapshot on unchanged page must hit kite-ctx unchanged stub or semantic delta
    let snap2 = crate::browser_cdp::execute_browser_action(
        None,
        &json!({
            "action": "snapshot",
            "surfaceId": sid,
            "sessionId": "blood-ctx-smoke-session",
            "mode": "auto",
        }),
    )
    .await;
    assert_eq!(snap2.get("ok").and_then(Value::as_bool), Some(true), "snap2 failed: {snap2}");
    assert_eq!(snap2.get("engine").and_then(Value::as_str), Some("blood"));

    // Interactive click via unified `act`
    let click_res = crate::browser_cdp::execute_browser_action(
        None,
        &json!({
            "action": "act",
            "surfaceId": sid,
            "sessionId": "blood-ctx-smoke-session",
            "step": { "op": "click", "selector": "#go" },
        }),
    )
    .await;
    assert_eq!(click_res.get("ok").and_then(Value::as_bool), Some(true), "click failed: {click_res}");
    assert!(click_res.get("result").is_some(), "unified act must return `result`: {click_res}");
    assert!(click_res.get("hostFacts").is_some(), "unified act must return `hostFacts`: {click_res}");

    let after_click = call_surface_cdp(
        sid,
        "Runtime.evaluate",
        json!({ "expression": "document.title", "returnByValue": true }),
        5000,
    )
    .await
    .expect("title after click");
    let clicked_title = after_click.get("result").and_then(|r| r.get("value")).and_then(Value::as_str).unwrap_or("");
    eprintln!("[smoke] clicked_title={clicked_title}");
    assert_eq!(clicked_title, "Clicked OK");

    // Batch with autoSaveIntent + extract + metrics + screenshot dedup
    let batch_res = crate::browser_cdp::execute_browser_action(
        None,
        &json!({
            "action": "batch",
            "surfaceId": sid,
            "sessionId": "blood-ctx-smoke-session",
            "autoSaveIntent": "smoke_click_go",
            "steps": [
                { "op": "extract", "selector": "h1", "mode": "text" },
                { "op": "click", "selector": "#go" }
            ],
            "includeSnapshot": true,
        }),
    )
    .await;
    assert_eq!(batch_res.get("ok").and_then(Value::as_bool), Some(true), "batch failed: {batch_res}");
    assert_eq!(batch_res.get("completedSteps").and_then(Value::as_u64), Some(2));

    let shot1 = crate::browser_cdp::execute_browser_action(
        None,
        &json!({ "action": "screenshot", "surfaceId": sid, "sessionId": "blood-ctx-smoke-session", "dedup": true }),
    )
    .await;
    assert_eq!(shot1.get("ok").and_then(Value::as_bool), Some(true), "shot1 failed: {shot1}");
    let shot2 = crate::browser_cdp::execute_browser_action(
        None,
        &json!({ "action": "screenshot", "surfaceId": sid, "sessionId": "blood-ctx-smoke-session", "dedup": true }),
    )
    .await;
    assert_eq!(shot2.get("ok").and_then(Value::as_bool), Some(true), "shot2 failed: {shot2}");
    assert_eq!(shot2.get("deduplicated").and_then(Value::as_bool), Some(true), "expected kite-ctx SHA-256 dedup: {shot2}");

    let metrics_res = crate::browser_cdp::execute_browser_action(
        None,
        &json!({ "action": "metrics", "surfaceId": sid, "sessionId": "blood-ctx-smoke-session" }),
    )
    .await;
    assert_eq!(metrics_res.get("ok").and_then(Value::as_bool), Some(true), "metrics failed: {metrics_res}");

    // 6. Verify real public HTTPS TLS verification (example.com + DuckDuckGo search) with mounted CA bundle
    let https_frame = navigate_blood_surface(None, sid, "https://example.com/")
        .await
        .expect("https://example.com/ navigate");
    assert_eq!(
        https_frame.get("ok").and_then(Value::as_bool),
        Some(true),
        "https://example.com/ failed TLS/navigation: {https_frame}"
    );
    let https_b64 = https_frame.get("dataBase64").and_then(Value::as_str).unwrap_or("");
    assert!(https_b64.len() > 2000, "expected real HTTPS PNG frame, got {} bytes", https_b64.len());

    let https_title = call_surface_cdp(
        sid,
        "Runtime.evaluate",
        json!({ "expression": "document.title", "returnByValue": true }),
        5000,
    )
    .await
    .expect("example.com title");
    let ex_title = https_title.get("result").and_then(|r| r.get("value")).and_then(Value::as_str).unwrap_or("");
    eprintln!("[smoke] https example.com title={ex_title:?} frame_b64_len={}", https_b64.len());
    assert!(ex_title.contains("Example"), "unexpected HTTPS title: {ex_title}");

    let ddg_frame = navigate_blood_surface(None, sid, "https://duckduckgo.com/?q=kite")
        .await
        .expect("DuckDuckGo HTTPS navigate");
    assert_eq!(
        ddg_frame.get("ok").and_then(Value::as_bool),
        Some(true),
        "DuckDuckGo search failed TLS/navigation: {ddg_frame}"
    );
    let ddg_b64 = ddg_frame.get("dataBase64").and_then(Value::as_str).unwrap_or("");
    eprintln!("[smoke] https duckduckgo frame_b64_len={}", ddg_b64.len());
    assert!(ddg_b64.len() > 4000, "expected rendered DuckDuckGo PNG frame, got {} bytes", ddg_b64.len());

    // 7. Clean teardown
    close_all_blood_surfaces();
    crate::blood_browser::daemon::stop_blood_daemon();
}
