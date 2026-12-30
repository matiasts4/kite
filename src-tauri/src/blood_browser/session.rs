//! Persistent per-tab WebSocket CDP session manager for Blood Browser surfaces.
//!
//! Each Blood Browser tab owns a lightweight Tokio task holding one persistent
//! `tokio_tungstenite` WebSocket connection to its CDP page target, eliminating
//! per-action handshake latency and streaming live Console/Network/Page events
//! into Kite's existing `browser_cdp` telemetry store.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tauri::{Emitter, Manager};
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::Message;

use super::config::append_query_token;
use super::daemon::{ensure_blood_daemon_running, BloodDaemonConnection};

static NEXT_BLOOD_RPC_ID: AtomicU64 = AtomicU64::new(1);

struct RpcRequest {
    method: String,
    params: Value,
    reply: oneshot::Sender<Result<Value, String>>,
}

struct BloodTabHandle {
    target_id: String,
    ws_url: String,
    base_url: String,
    token: Option<String>,
    width: u32,
    height: u32,
    tx: mpsc::UnboundedSender<RpcRequest>,
}

fn tab_registry() -> &'static Mutex<HashMap<String, BloodTabHandle>> {
    static CELL: OnceLock<Mutex<HashMap<String, BloodTabHandle>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Rewrites a Blood Browser `webSocketDebuggerUrl` (which inside Docker may advertise
/// `0.0.0.0:9222` or `127.0.0.1:9222`) to use our daemon's reachable host/port and token.
pub fn rewrite_ws_url_for_daemon(raw_ws: &str, base_url: &str, token: Option<&str>) -> String {
    let base_trimmed = base_url.trim().trim_end_matches('/');
    let ws_base = if let Some(rest) = base_trimmed.strip_prefix("https://") {
        format!("wss://{rest}")
    } else if let Some(rest) = base_trimmed.strip_prefix("http://") {
        format!("ws://{rest}")
    } else {
        base_trimmed.to_string()
    };

    let path_and_query = if let Some(after_scheme) = raw_ws.find("://").map(|i| &raw_ws[i + 3..]) {
        if let Some(slash) = after_scheme.find('/') {
            &after_scheme[slash..]
        } else {
            ""
        }
    } else if raw_ws.starts_with('/') {
        raw_ws
    } else {
        ""
    };

    let combined = if path_and_query.is_empty() {
        raw_ws.to_string()
    } else {
        format!("{ws_base}{path_and_query}")
    };

    match token {
        Some(tok) if !tok.trim().is_empty() => append_query_token(&combined, tok),
        _ => combined,
    }
}

/// Extracts `(target_id, raw_ws_url)` from a CDP `/json/new` or `/json/list` item.
pub fn parse_cdp_target_info(item: &Value) -> Option<(String, String)> {
    let id = item.get("id").and_then(Value::as_str)?.trim().to_string();
    let ws = item
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)?
        .trim()
        .to_string();
    if id.is_empty() || ws.is_empty() {
        None
    } else {
        Some((id, ws))
    }
}

async fn create_remote_target(
    conn: &BloodDaemonConnection,
    initial_url: &str,
) -> Result<(String, String), String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .build()
        .map_err(|err| format!("HTTP client error: {err}"))?;

    let encoded_url = if initial_url.trim().is_empty() {
        "about:blank".to_string()
    } else {
        url_encode_query(initial_url)
    };
    let endpoint = format!(
        "{}/json/new?{encoded_url}",
        conn.base_url.trim_end_matches('/')
    );
    let mut req = client.put(&endpoint);
    if let Some(tok) = conn.token.as_deref().filter(|t| !t.trim().is_empty()) {
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let resp = req
        .send()
        .await
        .map_err(|err| format!("Blood Browser /json/new failed ({endpoint}): {err}"))?;
    if !resp.status().is_success() {
        let status = resp.status();
        let body = resp.text().await.unwrap_or_default();
        return Err(format!("Blood Browser /json/new returned HTTP {status}: {body}"));
    }
    let payload: Value = resp
        .json()
        .await
        .map_err(|err| format!("Invalid JSON from Blood Browser /json/new: {err}"))?;
    let (id, raw_ws) = parse_cdp_target_info(&payload)
        .ok_or_else(|| format!("Blood Browser /json/new missing id/webSocketDebuggerUrl: {payload}"))?;
    let ws_url = rewrite_ws_url_for_daemon(&raw_ws, &conn.base_url, conn.token.as_deref());
    Ok((id, ws_url))
}

fn url_encode_query(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' | b':' | b'/' => {
                out.push(b as char);
            }
            _ => {
                use std::fmt::Write as _;
                let _ = write!(&mut out, "%{b:02X}");
            }
        }
    }
    out
}

fn spawn_ws_worker(surface_id: String, ws_url: String) -> mpsc::UnboundedSender<RpcRequest> {
    let (tx, mut rx) = mpsc::unbounded_channel::<RpcRequest>();
    tauri::async_runtime::spawn(async move {
        let mut pending: HashMap<u64, (String, oneshot::Sender<Result<Value, String>>)> =
            HashMap::new();
        let mut ws_opt = match tokio_tungstenite::connect_async(&ws_url).await {
            Ok((stream, _)) => Some(stream),
            Err(err) => {
                crate::logger::log_trace(&format!(
                    "[blood-browser] initial WS connect failed for {surface_id}: {err}"
                ));
                None
            }
        };

        loop {
            if let Some(ref mut ws) = ws_opt {
                tokio::select! {
                    maybe_req = rx.recv() => {
                        let Some(req) = maybe_req else {
                            let _ = ws.close(None).await;
                            break;
                        };
                        let id = NEXT_BLOOD_RPC_ID.fetch_add(1, Ordering::Relaxed);
                        let payload = json!({
                            "id": id,
                            "method": req.method,
                            "params": req.params,
                        });
                        match serde_json::to_string(&payload) {
                            Ok(text) => {
                                if let Err(err) = ws.send(Message::Text(text)).await {
                                    let _ = req.reply.send(Err(format!("Blood WS send error: {err}")));
                                    fail_all_pending(&mut pending, &format!("Blood WS disconnected: {err}"));
                                    ws_opt = None;
                                } else {
                                    pending.insert(id, (req.method, req.reply));
                                }
                            }
                            Err(err) => {
                                let _ = req.reply.send(Err(format!("CDP serialize error: {err}")));
                            }
                        }
                    }
                    maybe_msg = ws.next() => {
                        match maybe_msg {
                            Some(Ok(Message::Text(txt))) => {
                                if let Ok(val) = serde_json::from_str::<Value>(&txt) {
                                    if let Some(id) = val.get("id").and_then(Value::as_u64) {
                                        if let Some((method, reply)) = pending.remove(&id) {
                                            if let Some(err_obj) = val.get("error") {
                                                let code = err_obj.get("code").and_then(Value::as_i64).unwrap_or(-32000);
                                                let msg = err_obj.get("message").and_then(Value::as_str).unwrap_or("unknown CDP error");
                                                let _ = reply.send(Err(format!("CDP {method} error ({code}): {msg}")));
                                            } else {
                                                let res = val.get("result").cloned().unwrap_or_else(|| json!({}));
                                                let _ = reply.send(Ok(res));
                                            }
                                        }
                                    } else if let Some(method) = val.get("method").and_then(Value::as_str) {
                                        let params = val.get("params").cloned().unwrap_or_else(|| json!({}));
                                        crate::browser_cdp::ingest_cdp_event(&surface_id, method, &params);
                                    }
                                }
                            }
                            Some(Ok(Message::Ping(p))) => {
                                let _ = ws.send(Message::Pong(p)).await;
                            }
                            Some(Ok(Message::Close(_))) | None => {
                                fail_all_pending(&mut pending, "Blood WS closed by peer");
                                ws_opt = None;
                            }
                            Some(Ok(_)) => {}
                            Some(Err(err)) => {
                                fail_all_pending(&mut pending, &format!("Blood WS read error: {err}"));
                                ws_opt = None;
                            }
                        }
                    }
                }
            } else {
                let Some(req) = rx.recv().await else {
                    break;
                };
                match tokio_tungstenite::connect_async(&ws_url).await {
                    Ok((mut stream, _)) => {
                        let id = NEXT_BLOOD_RPC_ID.fetch_add(1, Ordering::Relaxed);
                        let payload = json!({
                            "id": id,
                            "method": req.method,
                            "params": req.params,
                        });
                        match serde_json::to_string(&payload) {
                            Ok(text) => {
                                if let Err(err) = stream.send(Message::Text(text)).await {
                                    let _ = req.reply.send(Err(format!("Blood WS reconnect send error: {err}")));
                                } else {
                                    pending.insert(id, (req.method, req.reply));
                                    ws_opt = Some(stream);
                                }
                            }
                            Err(err) => {
                                let _ = req.reply.send(Err(format!("CDP serialize error: {err}")));
                            }
                        }
                    }
                    Err(err) => {
                        let _ = req
                            .reply
                            .send(Err(format!("Blood WS connect failed ({ws_url}): {err}")));
                    }
                }
            }
        }
        fail_all_pending(&mut pending, "Blood Browser tab session closed");
    });
    tx
}

fn fail_all_pending(
    pending: &mut HashMap<u64, (String, oneshot::Sender<Result<Value, String>>)>,
    reason: &str,
) {
    for (_, (method, reply)) in pending.drain() {
        let _ = reply.send(Err(format!("CDP {method}: {reason}")));
    }
}

pub fn has_blood_surface(surface_id: &str) -> bool {
    tab_registry()
        .lock()
        .map(|m| m.contains_key(surface_id))
        .unwrap_or(false)
}

/// Counts currently tracked browser surfaces grouped by `(webview2, blood)`.
pub fn count_surfaces_by_engine() -> (usize, usize) {
    let Ok(map) = crate::browser::surfaces().lock() else {
        return (0, 0);
    };
    let mut wv = 0usize;
    let mut blood = 0usize;
    for rec in map.values() {
        if rec.engine == "blood" {
            blood += 1;
        } else {
            wv += 1;
        }
    }
    (wv, blood)
}

pub fn is_blood_surface(surface_id: &str) -> bool {
    has_blood_surface(surface_id)
        || crate::browser::surfaces()
            .lock()
            .ok()
            .and_then(|map| map.get(surface_id).map(|r| r.engine == "blood"))
            .unwrap_or(false)
}

/// Immediately closes all active WebView2 child webviews so switching away from
/// WebView2 (to Blood Browser or Disabled) frees WebView2 RAM right away.
pub fn teardown_all_webview2_surfaces(app: &tauri::AppHandle) -> usize {
    let targets: Vec<(String, String)> = {
        let Ok(mut map) = crate::browser::surfaces().lock() else {
            return 0;
        };
        let ids: Vec<(String, String)> = map
            .values()
            .filter(|r| r.engine != "blood")
            .map(|r| (r.surface_id.clone(), r.label.clone()))
            .collect();
        for (sid, _) in &ids {
            map.remove(sid);
        }
        ids
    };
    let mut closed = 0usize;
    for (sid, label) in targets {
        crate::browser_cdp::clear_surface_cdp_state(&sid);
        if let Some(webview) = app.get_webview(&label) {
            if webview.close().is_ok() {
                closed += 1;
            }
        }
    }
    let _ = app.emit(
        "browser:surfaces-cleared",
        json!({ "engine": "webview2", "closed": closed }),
    );
    closed
}

/// Sends a single CDP command over the persistent WebSocket for `surface_id`.
pub async fn call_surface_cdp(
    surface_id: &str,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    let tx = tab_registry()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).map(|h| h.tx.clone()))
        .ok_or_else(|| format!("blood_surface_not_found: no active Blood session for `{surface_id}`"))?;

    let (reply_tx, reply_rx) = oneshot::channel();
    tx.send(RpcRequest {
        method: method.to_string(),
        params,
        reply: reply_tx,
    })
    .map_err(|_| format!("Blood session channel closed for `{surface_id}`"))?;

    tokio::time::timeout(Duration::from_millis(timeout_ms.max(500)), reply_rx)
        .await
        .map_err(|_| format!("Blood CDP {method} timed out after {timeout_ms}ms"))?
        .map_err(|_| format!("Blood CDP {method} response channel dropped"))?
}

/// Executes a sequence of CDP calls over the same persistent Blood WebSocket session.
pub async fn call_surface_cdp_sequence(
    surface_id: &str,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    let mut results = Vec::with_capacity(calls.len());
    for (method, params) in calls {
        results.push(call_surface_cdp(surface_id, method, params, timeout_ms).await);
    }
    Ok(results)
}

/// Opens (or ensures) a Blood Browser page target for `surface_id`, navigates to `url`,
/// configures viewport metrics, enables diagnostics, and captures an initial rendered frame.
pub async fn open_blood_surface(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    url: &str,
    width: u32,
    height: u32,
) -> Result<Value, String> {
    let cfg = super::active_blood_runtime_config();
    let conn = ensure_blood_daemon_running(&cfg).await?;
    let w = width.clamp(320, 3840);
    let h = height.clamp(240, 2160);

    if !has_blood_surface(surface_id) {
        let (target_id, ws_url) = create_remote_target(&conn, "about:blank").await?;
        let tx = spawn_ws_worker(surface_id.to_string(), ws_url.clone());
        if let Ok(mut reg) = tab_registry().lock() {
            reg.insert(
                surface_id.to_string(),
                BloodTabHandle {
                    target_id,
                    ws_url,
                    base_url: conn.base_url.clone(),
                    token: conn.token.clone(),
                    width: w,
                    height: h,
                    tx,
                },
            );
        }
        let _ = call_surface_cdp(surface_id, "Page.enable", json!({}), 3000).await;
        let _ = call_surface_cdp(surface_id, "Runtime.enable", json!({}), 3000).await;
        let _ = call_surface_cdp(surface_id, "Network.enable", json!({}), 3000).await;
        let _ = call_surface_cdp(surface_id, "DOM.enable", json!({}), 3000).await;
    }

    let _ = set_blood_viewport_size(surface_id, w, h).await;
    navigate_blood_surface(app, surface_id, url).await
}

pub async fn set_blood_viewport_size(
    surface_id: &str,
    width: u32,
    height: u32,
) -> Result<(), String> {
    let w = width.clamp(320, 3840);
    let h = height.clamp(240, 2160);
    if let Ok(mut reg) = tab_registry().lock() {
        if let Some(handle) = reg.get_mut(surface_id) {
            handle.width = w;
            handle.height = h;
        }
    }
    let _ = call_surface_cdp(
        surface_id,
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": w,
            "height": h,
            "deviceScaleFactor": 1,
            "mobile": w <= 500
        }),
        4000,
    )
    .await?;
    Ok(())
}

fn blood_now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn is_localhost_url(url: &str) -> bool {
    let lower = url.to_ascii_lowercase();
    lower.contains("://localhost")
        || lower.contains("://127.0.0.1")
        || lower.contains("://[::1]")
}

fn update_blood_surface_record(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    loading: Option<bool>,
    url: Option<&str>,
    title: Option<&str>,
    navigation_error: Option<Option<crate::browser::NavigationErrorInfo>>,
) {
    let updated_view = {
        let Ok(mut map) = crate::browser::surfaces().lock() else {
            return;
        };
        map.get_mut(surface_id).and_then(|record| {
            let mut changed = false;
            if let Some(next_loading) = loading {
                if record.loading != next_loading {
                    record.loading = next_loading;
                    changed = true;
                }
            }
            if let Some(next_url) = url.map(str::trim).filter(|u| !u.is_empty() && *u != "about:blank") {
                if record.url != next_url {
                    if record.history.get(record.history_index).map(String::as_str) != Some(next_url) {
                        record.history.truncate(record.history_index + 1);
                        record.history.push(next_url.to_string());
                        record.history_index = record.history.len().saturating_sub(1);
                    }
                    record.url = next_url.to_string();
                    changed = true;
                }
            }
            if let Some(next_title) = title.map(str::trim).filter(|t| !t.is_empty()) {
                if record.title != next_title {
                    record.title = next_title.to_string();
                    changed = true;
                }
            }
            if let Some(next_err) = navigation_error {
                record.navigation_error = next_err;
                changed = true;
            }
            if changed {
                record.revision = record.revision.saturating_add(1);
                Some(crate::browser::surface_view(record))
            } else {
                None
            }
        })
    };

    if let (Some(handle), Some(view)) = (
        app.cloned()
            .or_else(crate::browser::cached_app_handle)
            .or_else(|| crate::get_app_handle().cloned()),
        updated_view,
    ) {
        let _ = handle.emit("browser:surface-updated", view);
    }
}

async fn wait_for_blood_document_settle(surface_id: &str) {
    for _ in 0..18 {
        let state = call_surface_cdp(
            surface_id,
            "Runtime.evaluate",
            json!({ "expression": "document.readyState", "returnByValue": true }),
            1500,
        )
        .await
        .ok()
        .and_then(|v| {
            v.get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_str)
                .map(str::to_string)
        });
        if matches!(state.as_deref(), Some("interactive" | "complete")) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    tokio::time::sleep(Duration::from_millis(100)).await;
}

fn spawn_delayed_blood_refresh(app: Option<&tauri::AppHandle>, surface_id: &str, delay_ms: u64) {
    let Some(handle) = app
        .cloned()
        .or_else(crate::browser::cached_app_handle)
        .or_else(|| crate::get_app_handle().cloned())
    else {
        return;
    };
    let sid = surface_id.to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        if has_blood_surface(&sid) {
            let _ = sync_blood_page_meta_and_frame(Some(&handle), &sid).await;
        }
    });
}

pub async fn navigate_blood_surface(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    url: &str,
) -> Result<Value, String> {
    if !url.is_empty() && url != "about:blank" {
        update_blood_surface_record(app, surface_id, Some(true), Some(url), None, Some(None));
        let nav = call_surface_cdp(surface_id, "Page.navigate", json!({ "url": url }), 20_000).await;
        let page_error = match nav {
            Ok(val) => val
                .get("errorText")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string),
            Err(err) => {
                if err.contains("blood_surface_not_found") || err.contains("Blood WS") {
                    return Err(err);
                }
                Some(err)
            }
        };
        if let Some(err_text) = page_error {
            update_blood_surface_record(
                app,
                surface_id,
                Some(false),
                Some(url),
                None,
                Some(Some(crate::browser::NavigationErrorInfo {
                    code: "blood_navigation_error".to_string(),
                    title: "This page could not be loaded".to_string(),
                    message: err_text.clone(),
                    url: url.to_string(),
                    is_localhost: is_localhost_url(url),
                    occurred_at_ms: blood_now_epoch_ms(),
                })),
            );
            return Ok(json!({
                "ok": false,
                "surfaceId": surface_id,
                "navigationError": err_text,
                "engine": "blood",
            }));
        }
        wait_for_blood_document_settle(surface_id).await;
    }
    let frame = sync_blood_page_meta_and_frame(app, surface_id).await?;
    spawn_delayed_blood_refresh(app, surface_id, 750);
    Ok(frame)
}

pub async fn control_blood_surface(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    action: &str,
) -> Result<Value, String> {
    match action {
        "reload" => {
            let _ = call_surface_cdp(surface_id, "Page.reload", json!({}), 10_000).await?;
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        "stop" => {
            let _ = call_surface_cdp(surface_id, "Page.stopLoading", json!({}), 3000).await;
        }
        "back" | "forward" => {
            if let Ok(hist) = call_surface_cdp(surface_id, "Page.getNavigationHistory", json!({}), 3000).await {
                let idx = hist.get("currentIndex").and_then(Value::as_i64).unwrap_or(0);
                let entries = hist.get("entries").and_then(Value::as_array);
                let target_idx = if action == "back" { idx - 1 } else { idx + 1 };
                if let Some(entry_id) = entries
                    .and_then(|arr| usize::try_from(target_idx).ok().and_then(|u| arr.get(u)))
                    .and_then(|e| e.get("id"))
                    .and_then(Value::as_i64)
                {
                    let _ = call_surface_cdp(
                        surface_id,
                        "Page.navigateToHistoryEntry",
                        json!({ "entryId": entry_id }),
                        8000,
                    )
                    .await;
                    tokio::time::sleep(Duration::from_millis(100)).await;
                }
            }
        }
        _ => {}
    }
    sync_blood_page_meta_and_frame(app, surface_id).await
}

/// Captures a PNG/JPEG viewport frame from the Blood Browser tab.
pub async fn capture_blood_frame(
    surface_id: &str,
    format: &str,
    quality: u8,
) -> Result<Value, String> {
    let fmt = if format.eq_ignore_ascii_case("jpeg") { "jpeg" } else { "png" };
    let mut params = json!({ "format": fmt });
    if fmt == "jpeg" {
        params["quality"] = json!(quality.clamp(30, 100));
    }
    let shot = call_surface_cdp(surface_id, "Page.captureScreenshot", params, 10_000).await?;
    let data = shot
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| "Blood Page.captureScreenshot returned no base64 data".to_string())?;
    let (width, height) = tab_registry()
        .lock()
        .ok()
        .and_then(|reg| reg.get(surface_id).map(|h| (h.width, h.height)))
        .unwrap_or((1280, 800));
    Ok(json!({
        "ok": true,
        "surfaceId": surface_id,
        "dataBase64": data,
        "mimeType": if fmt == "jpeg" { "image/jpeg" } else { "image/png" },
        "width": width,
        "height": height,
        "engine": "blood",
    }))
}

/// Reads current page title/URL, updates `SurfaceRecord`, captures a fresh frame,
/// and broadcasts `browser:blood-frame` + `browser:surface-updated`.
pub async fn sync_blood_page_meta_and_frame(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
) -> Result<Value, String> {
    let eval = call_surface_cdp(
        surface_id,
        "Runtime.evaluate",
        json!({
            "expression": "JSON.stringify({ url: location.href, title: document.title || '' })",
            "returnByValue": true
        }),
        3000,
    )
    .await;
    let (live_url, live_title) = eval
        .ok()
        .and_then(|val| {
            val.get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_str)
                .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        })
        .map(|meta| {
            (
                meta.get("url").and_then(Value::as_str).map(str::to_string),
                meta.get("title").and_then(Value::as_str).map(str::to_string),
            )
        })
        .unwrap_or((None, None));
    update_blood_surface_record(
        app,
        surface_id,
        Some(false),
        live_url.as_deref(),
        live_title.as_deref(),
        Some(None),
    );

    let frame = capture_blood_frame(surface_id, "png", 85).await?;
    if let Some(handle) = app {
        let _ = handle.emit("browser:blood-frame", frame.clone());
    }
    Ok(frame)
}

/// Forwards mouse, wheel, keyboard, or text input from Kite's `<canvas>` viewport to Blood CDP
/// and returns a refreshed rendered frame.
pub async fn dispatch_blood_input(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    input: &Value,
) -> Result<Value, String> {
    let kind = input
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    match kind.as_str() {
        "mouse" => {
            let event_type = input
                .get("eventType")
                .and_then(Value::as_str)
                .unwrap_or("mousePressed");
            let x = input.get("x").and_then(Value::as_f64).unwrap_or(0.0);
            let y = input.get("y").and_then(Value::as_f64).unwrap_or(0.0);
            let button = input.get("button").and_then(Value::as_str).unwrap_or("left");
            let click_count = input.get("clickCount").and_then(Value::as_i64).unwrap_or(1);
            let modifiers = input.get("modifiers").and_then(Value::as_i64).unwrap_or(0);
            let mut params = json!({
                "type": event_type,
                "x": x,
                "y": y,
                "button": button,
                "clickCount": click_count,
                "modifiers": modifiers,
            });
            if event_type == "mouseWheel" {
                params["deltaX"] = json!(input.get("deltaX").and_then(Value::as_f64).unwrap_or(0.0));
                params["deltaY"] = json!(input.get("deltaY").and_then(Value::as_f64).unwrap_or(0.0));
            }
            let _ = call_surface_cdp(surface_id, "Input.dispatchMouseEvent", params, 4000).await?;
        }
        "key" => {
            let event_type = input
                .get("eventType")
                .and_then(Value::as_str)
                .unwrap_or("keyDown");
            let key = input.get("key").and_then(Value::as_str).unwrap_or("");
            let code = input.get("code").and_then(Value::as_str).unwrap_or("");
            let text = input.get("text").and_then(Value::as_str).unwrap_or("");
            let modifiers = input.get("modifiers").and_then(Value::as_i64).unwrap_or(0);
            let params = json!({
                "type": event_type,
                "key": key,
                "code": code,
                "text": text,
                "modifiers": modifiers,
            });
            let _ = call_surface_cdp(surface_id, "Input.dispatchKeyEvent", params, 4000).await?;
        }
        "text" => {
            let text = input.get("text").and_then(Value::as_str).unwrap_or("");
            if !text.is_empty() {
                let _ = call_surface_cdp(
                    surface_id,
                    "Input.insertText",
                    json!({ "text": text }),
                    4000,
                )
                .await?;
            }
        }
        "resize" => {
            let width = input.get("width").and_then(Value::as_u64).unwrap_or(1280) as u32;
            let height = input.get("height").and_then(Value::as_u64).unwrap_or(800) as u32;
            set_blood_viewport_size(surface_id, width, height).await?;
        }
        "refresh" => {}
        other => {
            return Err(format!("Unsupported Blood input kind `{other}`"));
        }
    }

    let skip_capture = input
        .get("skipCapture")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    if skip_capture {
        return Ok(json!({
            "ok": true,
            "surfaceId": surface_id,
            "skipped": true,
            "engine": "blood",
        }));
    }

    if matches!(kind.as_str(), "mouse" | "key" | "text") {
        tokio::time::sleep(Duration::from_millis(45)).await;
    }
    let frame = sync_blood_page_meta_and_frame(app, surface_id).await?;
    let may_navigate = (kind == "mouse"
        && input.get("eventType").and_then(Value::as_str) == Some("mouseReleased"))
        || (kind == "key" && input.get("key").and_then(Value::as_str) == Some("Enter"));
    if may_navigate {
        spawn_delayed_blood_refresh(app, surface_id, 550);
    }
    Ok(frame)
}

/// Closes a Blood Browser target remotely and drops its local WebSocket task.
pub fn close_blood_surface(surface_id: &str) {
    let removed = tab_registry()
        .lock()
        .ok()
        .and_then(|mut reg| reg.remove(surface_id));
    if let Some(handle) = removed {
        let endpoint = format!(
            "{}/json/close/{}",
            handle.base_url.trim_end_matches('/'),
            handle.target_id
        );
        let token = handle.token.clone();
        tauri::async_runtime::spawn(async move {
            let Ok(client) = reqwest::Client::builder()
                .timeout(Duration::from_secs(3))
                .build()
            else {
                return;
            };
            let mut req = client.get(&endpoint);
            if let Some(tok) = token.as_deref().filter(|t| !t.trim().is_empty()) {
                req = req.header("Authorization", format!("Bearer {tok}"));
            }
            let _ = req.send().await;
        });
    }
}

pub fn close_all_blood_surfaces_with_app(app: Option<&tauri::AppHandle>) -> usize {
    let ws_ids: Vec<String> = tab_registry()
        .lock()
        .map(|reg| reg.keys().cloned().collect())
        .unwrap_or_default();
    for id in &ws_ids {
        close_blood_surface(id);
    }
    let removed_records: Vec<String> = {
        let Ok(mut map) = crate::browser::surfaces().lock() else {
            return ws_ids.len();
        };
        let ids: Vec<String> = map
            .values()
            .filter(|r| r.engine == "blood")
            .map(|r| r.surface_id.clone())
            .collect();
        for sid in &ids {
            map.remove(sid);
        }
        ids
    };
    for sid in &removed_records {
        crate::browser_cdp::clear_surface_cdp_state(sid);
    }
    let closed = removed_records.len().max(ws_ids.len());
    if let Some(handle) = app {
        let _ = handle.emit(
            "browser:surfaces-cleared",
            json!({ "engine": "blood", "closed": closed }),
        );
    }
    closed
}

pub fn close_all_blood_surfaces() {
    let _ = close_all_blood_surfaces_with_app(None);
}

/// Keeps `Arc` reference available for future batched session diagnostics.
#[allow(dead_code)]
fn _assert_send_sync(_: Arc<Mutex<()>>) {}

#[cfg(test)]
#[path = "session_tests.rs"]
mod tests;
