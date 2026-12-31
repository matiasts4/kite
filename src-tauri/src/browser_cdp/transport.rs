#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use serde_json::{json, Value};

#[allow(unused_imports)]
use super::*;

// ============================================================================
// Pluggable CDP Transport (Windows WebView2 In-Process + Cross-Platform WS)
// ============================================================================

pub(super) const DEFAULT_EXTERNAL_CDP_URL: &str = "http://127.0.0.1:9222";
pub(super) static NEXT_CDP_RPC_ID: AtomicU64 = AtomicU64::new(1);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CdpEndpoint {
    /// Direct WebSocket debugger URL (`ws://...` or `wss://...`).
    WebSocket(String),
    /// HTTP DevTools discovery base URL (e.g. `http://127.0.0.1:9222`).
    HttpBase(String),
}

/// Normalizes a user/env CDP endpoint string into either a direct WebSocket URL
/// or an HTTP `/json/list` discovery base URL.
pub fn normalize_cdp_endpoint(raw: &str) -> Option<CdpEndpoint> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("ws://") || lower.starts_with("wss://") {
        return Some(CdpEndpoint::WebSocket(trimmed.to_string()));
    }
    if lower.starts_with("http://") || lower.starts_with("https://") {
        let base = strip_cdp_json_suffix(trimmed);
        return (!base.is_empty()).then_some(CdpEndpoint::HttpBase(base));
    }
    let port_candidate = trimmed.strip_prefix(':').unwrap_or(trimmed);
    if !port_candidate.is_empty() && port_candidate.bytes().all(|b| b.is_ascii_digit()) {
        if let Ok(port) = port_candidate.parse::<u16>() {
            if port > 0 {
                return Some(CdpEndpoint::HttpBase(format!("http://127.0.0.1:{port}")));
            }
        }
        return None;
    }
    if !trimmed.contains("://") && (trimmed.contains(':') || trimmed.contains('.')) {
        let with_scheme = format!("http://{trimmed}");
        let base = strip_cdp_json_suffix(&with_scheme);
        return (!base.is_empty()).then_some(CdpEndpoint::HttpBase(base));
    }
    None
}

pub(super) fn strip_cdp_json_suffix(url: &str) -> String {
    let mut base = url.trim_end_matches('/').to_string();
    for suffix in ["/json/list", "/json/version", "/json/protocol", "/json"] {
        if base.to_ascii_lowercase().ends_with(suffix) {
            let keep = base.len().saturating_sub(suffix.len());
            base.truncate(keep);
            base = base.trim_end_matches('/').to_string();
            break;
        }
    }
    base
}

pub(super) fn valid_cdp_ws_url(target: &Value) -> Option<String> {
    let ws = target
        .get("webSocketDebuggerUrl")
        .and_then(Value::as_str)?
        .trim();
    let lower = ws.to_ascii_lowercase();
    if lower.starts_with("ws://") || lower.starts_with("wss://") {
        Some(ws.to_string())
    } else {
        None
    }
}

/// Selects the best `webSocketDebuggerUrl` from a Chromium `/json/list` JSON array.
pub fn pick_cdp_page_target(targets: &Value) -> Result<String, String> {
    let list = targets
        .as_array()
        .ok_or_else(|| "CDP /json/list response is not a JSON array".to_string())?;

    // 1. Active non-blank, non-devtools page target
    for item in list {
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        let page_url = item.get("url").and_then(Value::as_str).unwrap_or("");
        if kind == "page"
            && !page_url.is_empty()
            && page_url != "about:blank"
            && !page_url.starts_with("devtools://")
        {
            if let Some(ws) = valid_cdp_ws_url(item) {
                return Ok(ws);
            }
        }
    }

    // 2. Any page target
    for item in list {
        if item.get("type").and_then(Value::as_str) == Some("page") {
            if let Some(ws) = valid_cdp_ws_url(item) {
                return Ok(ws);
            }
        }
    }

    // 3. Any non-worker target with a WebSocket URL
    for item in list {
        let kind = item.get("type").and_then(Value::as_str).unwrap_or("");
        if kind != "service_worker" && kind != "background_page" {
            if let Some(ws) = valid_cdp_ws_url(item) {
                return Ok(ws);
            }
        }
    }

    // 4. Last-resort any target with a WebSocket URL
    for item in list {
        if let Some(ws) = valid_cdp_ws_url(item) {
            return Ok(ws);
        }
    }

    Err("No CDP target with webSocketDebuggerUrl found in /json/list".to_string())
}

/// Pluggable CDP transport abstraction implemented by both Windows WebView2 in-process COM
/// and cross-platform external Chromium WebSocket CDP.
pub trait CdpTransport: Send + Sync {
    fn call_method<'a>(
        &'a self,
        method: &'a str,
        params: Value,
        timeout_ms: u64,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>>;
}

#[cfg(windows)]
pub struct WebView2CdpTransport<'a>(pub &'a tauri::Webview);

#[cfg(windows)]
impl CdpTransport for WebView2CdpTransport<'_> {
    fn call_method<'a>(
        &'a self,
        method: &'a str,
        params: Value,
        timeout_ms: u64,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
        Box::pin(call_webview2_in_process_cdp(self.0, method, params, timeout_ms))
    }
}

#[derive(Debug, Clone)]
pub struct ExternalWsCdpTransport {
    endpoint: CdpEndpoint,
    client: reqwest::Client,
}

impl ExternalWsCdpTransport {
    pub fn from_endpoint(endpoint: CdpEndpoint) -> Self {
        let client = reqwest::Client::builder()
            .timeout(Duration::from_millis(3000))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self { endpoint, client }
    }

    pub fn from_url(raw: &str) -> Result<Self, String> {
        let endpoint = normalize_cdp_endpoint(raw)
            .ok_or_else(|| format!("Invalid CDP endpoint URL: `{raw}`"))?;
        Ok(Self::from_endpoint(endpoint))
    }

    pub fn from_ws_url(ws_url: impl Into<String>) -> Result<Self, String> {
        let raw = ws_url.into();
        match normalize_cdp_endpoint(&raw) {
            Some(ep @ CdpEndpoint::WebSocket(_)) => Ok(Self::from_endpoint(ep)),
            _ => Err(format!("Expected ws:// or wss:// CDP URL, got `{raw}`")),
        }
    }

    pub fn endpoint(&self) -> &CdpEndpoint {
        &self.endpoint
    }

    pub async fn resolve_ws_url(&self, timeout_ms: u64) -> Result<String, String> {
        match &self.endpoint {
            CdpEndpoint::WebSocket(ws) => Ok(ws.clone()),
            CdpEndpoint::HttpBase(base) => {
                fetch_cdp_page_ws_url(&self.client, base, timeout_ms).await
            }
        }
    }

    pub async fn call_method(
        &self,
        method: &str,
        params: Value,
        timeout_ms: u64,
    ) -> Result<Value, String> {
        let ws_url = self.resolve_ws_url(timeout_ms).await?;
        let mut results = execute_ws_cdp_batch(&ws_url, vec![(method, params)], timeout_ms).await?;
        results
            .pop()
            .unwrap_or_else(|| Err(format!("CDP {method} returned empty response batch")))
    }

    pub async fn call_sequence(
        &self,
        calls: Vec<(&str, Value)>,
        timeout_ms: u64,
    ) -> Result<Vec<Result<Value, String>>, String> {
        if calls.is_empty() {
            return Ok(Vec::new());
        }
        let ws_url = self.resolve_ws_url(timeout_ms).await?;
        execute_ws_cdp_batch(&ws_url, calls, timeout_ms).await
    }
}

impl CdpTransport for ExternalWsCdpTransport {
    fn call_method<'a>(
        &'a self,
        method: &'a str,
        params: Value,
        timeout_ms: u64,
    ) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send + 'a>> {
        Box::pin(self.call_method(method, params, timeout_ms))
    }
}

pub enum CdpBackend<'a> {
    #[cfg(windows)]
    WebView2InProcess(WebView2CdpTransport<'a>),
    ExternalWs(ExternalWsCdpTransport, std::marker::PhantomData<&'a ()>),
}

/// Unified CDP execution target across native WebView2 child surfaces, Local Chrome
/// profile tabs, and legacy Blood surfaces.
#[derive(Clone, Copy)]
pub enum CdpTarget<'a> {
    WebView2(&'a tauri::Webview),
    LocalChrome(&'a str),
    Blood(&'a str),
}

impl<'a> From<&'a tauri::Webview> for CdpTarget<'a> {
    fn from(webview: &'a tauri::Webview) -> Self {
        Self::WebView2(webview)
    }
}

pub(super) struct ManagedHeadlessChromium {
    child: std::process::Child,
    base_url: String,
    user_data_dir: std::path::PathBuf,
}

impl Drop for ManagedHeadlessChromium {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = std::fs::remove_dir_all(&self.user_data_dir);
    }
}

pub(super) fn managed_chromium_slot() -> &'static Mutex<Option<ManagedHeadlessChromium>> {
    static CELL: OnceLock<Mutex<Option<ManagedHeadlessChromium>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

/// Terminates any auto-launched headless Chromium process and removes its temporary profile directory.
pub fn shutdown_managed_headless_chromium() {
    if let Ok(mut guard) = managed_chromium_slot().lock() {
        let _ = guard.take();
    }
}

pub(super) async fn fetch_cdp_page_ws_url(
    client: &reqwest::Client,
    base_url: &str,
    timeout_ms: u64,
) -> Result<String, String> {
    let list_url = format!("{}/json/list", base_url.trim_end_matches('/'));
    let resp = tokio::time::timeout(
        Duration::from_millis(timeout_ms.clamp(300, 5000)),
        client.get(&list_url).send(),
    )
    .await
    .map_err(|_| format!("Timed out querying CDP targets at {list_url}"))?
    .map_err(|err| format!("Failed to reach CDP endpoint {list_url}: {err}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "CDP discovery {list_url} returned HTTP {}",
            resp.status()
        ));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|err| format!("Invalid JSON from CDP discovery {list_url}: {err}"))?;
    pick_cdp_page_target(&body)
}

pub(super) async fn execute_ws_cdp_batch(
    ws_url: &str,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    use futures_util::{SinkExt, StreamExt};
    use tokio_tungstenite::tungstenite::Message;

    if calls.is_empty() {
        return Ok(Vec::new());
    }

    let total = calls.len();
    let deadline = Duration::from_millis(timeout_ms.max(500));

    tokio::time::timeout(deadline, async move {
        let (mut ws_stream, _) = tokio_tungstenite::connect_async(ws_url)
            .await
            .map_err(|err| format!("CDP WebSocket connect failed ({ws_url}): {err}"))?;

        let base_id = NEXT_CDP_RPC_ID.fetch_add(total as u64, Ordering::Relaxed) + 1;
        let mut pending: HashMap<u64, (usize, String)> = HashMap::with_capacity(total);
        let mut results: Vec<Option<Result<Value, String>>> = vec![None; total];

        for (idx, (method, params)) in calls.into_iter().enumerate() {
            let rpc_id = base_id + idx as u64;
            let payload = serde_json::to_string(&json!({
                "id": rpc_id,
                "method": method,
                "params": params,
            }))
            .map_err(|err| format!("Failed to serialize CDP request {method}: {err}"))?;
            pending.insert(rpc_id, (idx, method.to_string()));
            ws_stream
                .send(Message::Text(payload))
                .await
                .map_err(|err| format!("Failed to send CDP request {method}: {err}"))?;
        }

        while !pending.is_empty() {
            match ws_stream.next().await {
                Some(Ok(Message::Text(txt))) => {
                    let Ok(resp) = serde_json::from_str::<Value>(&txt) else {
                        continue;
                    };
                    let Some(id) = resp.get("id").and_then(Value::as_u64) else {
                        continue;
                    };
                    let Some((idx, method_name)) = pending.remove(&id) else {
                        continue;
                    };
                    if let Some(err_obj) = resp.get("error") {
                        let code = err_obj
                            .get("code")
                            .and_then(Value::as_i64)
                            .unwrap_or(-32000);
                        let msg = err_obj
                            .get("message")
                            .and_then(Value::as_str)
                            .unwrap_or("unknown CDP error");
                        results[idx] = Some(Err(format!("CDP {method_name} error ({code}): {msg}")));
                    } else {
                        let result_val = resp.get("result").cloned().unwrap_or_else(|| json!({}));
                        results[idx] = Some(Ok(result_val));
                    }
                }
                Some(Ok(Message::Ping(payload))) => {
                    let _ = ws_stream.send(Message::Pong(payload)).await;
                }
                Some(Ok(Message::Close(_))) | None => {
                    for (_, (idx, method_name)) in pending.drain() {
                        results[idx] = Some(Err(format!(
                            "CDP {method_name} aborted: WebSocket closed before response"
                        )));
                    }
                    break;
                }
                Some(Ok(_)) => {}
                Some(Err(err)) => {
                    return Err(format!("CDP WebSocket read error: {err}"));
                }
            }
        }

        let _ = ws_stream.close(None).await;

        Ok(results
            .into_iter()
            .map(|slot| slot.unwrap_or_else(|| Err("CDP response missing".to_string())))
            .collect())
    })
    .await
    .map_err(|_| format!("CDP WebSocket call timed out after {timeout_ms}ms"))?
}

pub(super) fn find_chromium_binary() -> Option<String> {
    if let Ok(explicit) = std::env::var("KITE_BROWSER_CHROMIUM_BIN") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return Some(trimmed.to_string());
        }
    }
    #[cfg(windows)]
    let candidates = [
        r"C:\Program Files\Google\Chrome\Application\chrome.exe",
        r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
        "chrome.exe",
        "msedge.exe",
    ];
    #[cfg(not(windows))]
    let candidates = [
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "chromium",
        "chromium-browser",
        "google-chrome",
    ];
    for candidate in candidates {
        if candidate.contains('/') || candidate.contains('\\') {
            if std::path::Path::new(candidate).exists() {
                return Some(candidate.to_string());
            }
        } else {
            let probe = crate::hidden_exec::hidden_command(candidate)
                .arg("--version")
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
            if probe.is_ok() {
                return Some(candidate.to_string());
            }
        }
    }
    None
}

pub(super) fn should_auto_launch_headless_chromium() -> bool {
    match std::env::var("KITE_BROWSER_AUTO_LAUNCH")
        .ok()
        .map(|s| s.trim().to_ascii_lowercase())
        .as_deref()
    {
        Some("1" | "true" | "yes") => true,
        Some("0" | "false" | "no") => false,
        _ => cfg!(target_os = "linux"),
    }
}

pub(super) fn launch_managed_headless_chromium() -> Result<String, String> {
    let mut guard = managed_chromium_slot()
        .lock()
        .map_err(|_| "Managed Chromium mutex poisoned".to_string())?;
    if let Some(existing) = guard.as_mut() {
        if matches!(existing.child.try_wait(), Ok(None)) {
            return Ok(existing.base_url.clone());
        }
    }
    *guard = None;

    let bin = find_chromium_binary().ok_or_else(|| {
        "external_cdp_unavailable: set KITE_BROWSER_CDP_URL, start Chromium with --remote-debugging-port=9222, or install chromium".to_string()
    })?;
    let listener = std::net::TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("Failed to allocate ephemeral CDP port: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("Failed to read ephemeral CDP port: {err}"))?
        .port();
    drop(listener);

    let user_data_dir = std::env::temp_dir().join(format!(
        "kite-headless-cdp-{}-{}",
        std::process::id(),
        now_ms()
    ));
    let _ = std::fs::create_dir_all(&user_data_dir);

    let mut cmd = crate::hidden_exec::hidden_command(&bin);
    cmd.arg("--headless=new")
        .arg("--disable-gpu")
        .arg("--no-first-run")
        .arg("--no-default-browser-check")
        .arg(format!("--remote-debugging-port={port}"))
        .arg(format!("--user-data-dir={}", user_data_dir.display()))
        .arg("about:blank")
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    #[cfg(target_os = "linux")]
    {
        cmd.arg("--no-sandbox");
    }

    let child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn headless Chromium `{bin}`: {err}"))?;
    let base_url = format!("http://127.0.0.1:{port}");
    *guard = Some(ManagedHeadlessChromium {
        child,
        base_url: base_url.clone(),
        user_data_dir,
    });
    Ok(base_url)
}

pub(super) async fn resolve_external_ws_transport() -> Result<ExternalWsCdpTransport, String> {
    if let Ok(explicit) = std::env::var("KITE_BROWSER_CDP_URL") {
        if !explicit.trim().is_empty() {
            return ExternalWsCdpTransport::from_url(&explicit);
        }
    }

    if let Ok(mut guard) = managed_chromium_slot().lock() {
        if let Some(existing) = guard.as_mut() {
            if matches!(existing.child.try_wait(), Ok(None)) {
                return ExternalWsCdpTransport::from_url(&existing.base_url);
            }
        }
    }

    let default_transport = ExternalWsCdpTransport::from_url(DEFAULT_EXTERNAL_CDP_URL)?;
    if default_transport.resolve_ws_url(600).await.is_ok() {
        return Ok(default_transport);
    }

    if should_auto_launch_headless_chromium() {
        let base_url = tokio::task::spawn_blocking(launch_managed_headless_chromium)
            .await
            .map_err(|err| format!("Headless Chromium launch task failed: {err}"))??;
        let launched = ExternalWsCdpTransport::from_url(&base_url)?;
        for _ in 0..15 {
            if launched.resolve_ws_url(300).await.is_ok() {
                return Ok(launched);
            }
            tokio::time::sleep(Duration::from_millis(150)).await;
        }
        return Err(format!(
            "Headless Chromium launched at {base_url} but CDP /json/list did not become ready"
        ));
    }

    Err(
        "external_cdp_unavailable: set KITE_BROWSER_CDP_URL or start Chromium with --remote-debugging-port=9222 (or set KITE_BROWSER_AUTO_LAUNCH=1)"
            .to_string(),
    )
}

pub(super) fn explicit_external_cdp_url() -> Option<String> {
    std::env::var("KITE_BROWSER_CDP_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub(super) fn explicit_auto_launch_enabled() -> bool {
    matches!(
        std::env::var("KITE_BROWSER_AUTO_LAUNCH")
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes")
    )
}

pub(super) async fn resolve_cdp_backend<'a>(
    #[allow(unused_variables)] webview: &'a tauri::Webview,
) -> Result<CdpBackend<'a>, String> {
    if explicit_external_cdp_url().is_some() || explicit_auto_launch_enabled() {
        return Ok(CdpBackend::ExternalWs(
            resolve_external_ws_transport().await?,
            std::marker::PhantomData,
        ));
    }
    #[cfg(windows)]
    {
        Ok(CdpBackend::WebView2InProcess(WebView2CdpTransport(webview)))
    }
    #[cfg(not(windows))]
    {
        Ok(CdpBackend::ExternalWs(
            resolve_external_ws_transport().await?,
            std::marker::PhantomData,
        ))
    }
}

pub async fn call_cdp<'a>(
    target: impl Into<CdpTarget<'a>>,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    match target.into() {
        CdpTarget::WebView2(webview) => match resolve_cdp_backend(webview).await? {
            #[cfg(windows)]
            CdpBackend::WebView2InProcess(transport) => {
                transport.call_method(method, params, timeout_ms).await
            }
            CdpBackend::ExternalWs(transport, _) => {
                transport.call_method(method, params, timeout_ms).await
            }
        },
        CdpTarget::LocalChrome(surface_id) => {
            crate::browser_chrome_attach::call_chrome_surface_cdp(
                surface_id, method, params, timeout_ms,
            )
            .await
        }
        CdpTarget::Blood(surface_id) => {
            crate::blood_browser::session::call_surface_cdp(surface_id, method, params, timeout_ms)
                .await
        }
    }
}

#[cfg(windows)]
pub(super) async fn call_webview2_in_process_cdp(
    webview: &tauri::Webview,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    use tokio::sync::oneshot;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{HSTRING, PCWSTR};

    let method_h = HSTRING::from(method);
    let params_json = serde_json::to_string(&params).unwrap_or_else(|_| "{}".to_string());
    let params_h = HSTRING::from(params_json.as_str());
    let method_name = method.to_string();

    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    let tx_cell = std::sync::Arc::new(Mutex::new(Some(tx)));

    let dispatch_res = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        let core_res = unsafe { controller.CoreWebView2() };
        let core = match core_res {
            Ok(c) => c,
            Err(err) => {
                if let Ok(mut guard) = tx_cell.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(Err(format!("CoreWebView2 unavailable: {err}")));
                    }
                }
                return;
            }
        };

        let tx_cb = tx_cell.clone();
        let m_cb = method_name.clone();
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
            move |hr: windows::core::Result<()>, result_str: String| {
                let outcome = match hr {
                    Err(err) => Err(format!("CDP {m_cb} failed: {err}")),
                    Ok(()) => Ok(if result_str.trim().is_empty() {
                        "{}".to_string()
                    } else {
                        result_str
                    }),
                };
                if let Ok(mut guard) = tx_cb.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(outcome);
                    }
                }
                Ok(())
            },
        ));

        let call_res = unsafe {
            core.CallDevToolsProtocolMethod(
                PCWSTR::from_raw(method_h.as_ptr()),
                PCWSTR::from_raw(params_h.as_ptr()),
                &handler,
            )
        };
        if let Err(err) = call_res {
            if let Ok(mut guard) = tx_cell.lock() {
                if let Some(sender) = guard.take() {
                    let _ = sender.send(Err(format!("CDP {method_name} invoke error: {err}")));
                }
            }
        }
    });

    if let Err(err) = dispatch_res {
        return Err(format!("Webview STA dispatch failed for {method}: {err}"));
    }

    let raw = tokio::time::timeout(Duration::from_millis(timeout_ms.max(500)), rx)
        .await
        .map_err(|_| format!("CDP {method} timed out after {timeout_ms}ms"))?
        .map_err(|_| format!("CDP {method} callback channel closed"))??;

    serde_json::from_str::<Value>(&raw)
        .map_err(|err| format!("CDP {method} returned invalid JSON: {err}"))
}

/// Executes a sequence of CDP calls inside ONE `webview.with_webview` Win32 STA dispatch on Windows,
/// pipelined over a single WebSocket batch for `ExternalWsCdpTransport`, or sequentially over a
/// persistent Blood Browser WebSocket session.
pub async fn call_cdp_sequence_on_sta<'a>(
    target: impl Into<CdpTarget<'a>>,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    if calls.is_empty() {
        return Ok(Vec::new());
    }
    match target.into() {
        CdpTarget::WebView2(webview) => match resolve_cdp_backend(webview).await? {
            #[cfg(windows)]
            CdpBackend::WebView2InProcess(_) => {
                call_webview2_sequence_on_sta(webview, calls, timeout_ms).await
            }
            CdpBackend::ExternalWs(transport, _) => transport.call_sequence(calls, timeout_ms).await,
        },
        CdpTarget::LocalChrome(surface_id) => {
            crate::browser_chrome_attach::call_chrome_surface_cdp_sequence(
                surface_id, calls, timeout_ms,
            )
            .await
        }
        CdpTarget::Blood(surface_id) => {
            crate::blood_browser::session::call_surface_cdp_sequence(surface_id, calls, timeout_ms)
                .await
        }
    }
}

#[cfg(windows)]
pub(super) async fn call_webview2_sequence_on_sta(
    webview: &tauri::Webview,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    use tokio::sync::oneshot;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::{HSTRING, PCWSTR};

    if calls.is_empty() {
        return Ok(Vec::new());
    }
    let total = calls.len();
    let prepared: Vec<(String, String)> = calls
        .into_iter()
        .map(|(m, p)| {
            let pj = serde_json::to_string(&p).unwrap_or_else(|_| "{}".to_string());
            (m.to_string(), pj)
        })
        .collect();

    let results: Arc<Mutex<Vec<Option<Result<String, String>>>>> =
        Arc::new(Mutex::new(vec![None; total]));
    let remaining = Arc::new(AtomicUsize::new(total));
    let (tx, rx) = oneshot::channel::<Vec<Result<String, String>>>();
    let tx_cell = Arc::new(Mutex::new(Some(tx)));

    let dispatch_res = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        let core_res = unsafe { controller.CoreWebView2() };
        let core = match core_res {
            Ok(c) => c,
            Err(err) => {
                if let Ok(mut guard) = tx_cell.lock() {
                    if let Some(sender) = guard.take() {
                        let _ = sender.send(
                            (0..total)
                                .map(|_| Err(format!("CoreWebView2 unavailable: {err}")))
                                .collect(),
                        );
                    }
                }
                return;
            }
        };

        for (idx, (method_name, params_json)) in prepared.into_iter().enumerate() {
            let method_h = HSTRING::from(method_name.as_str());
            let params_h = HSTRING::from(params_json.as_str());
            let res_cb = results.clone();
            let rem_cb = remaining.clone();
            let tx_cb = tx_cell.clone();
            let m_cb = method_name.clone();

            let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |hr: windows::core::Result<()>, result_str: String| {
                    let outcome = match hr {
                        Err(err) => Err(format!("CDP {m_cb} failed: {err}")),
                        Ok(()) => Ok(if result_str.trim().is_empty() {
                            "{}".to_string()
                        } else {
                            result_str
                        }),
                    };
                    if let Ok(mut guard) = res_cb.lock() {
                        if idx < guard.len() {
                            guard[idx] = Some(outcome);
                        }
                    }
                    if rem_cb.fetch_sub(1, Ordering::AcqRel) == 1 {
                        if let (Ok(mut guard), Ok(mut tx_guard)) = (res_cb.lock(), tx_cb.lock()) {
                            if let Some(sender) = tx_guard.take() {
                                let out = guard
                                    .iter_mut()
                                    .map(|slot| {
                                        slot.take().unwrap_or_else(|| {
                                            Err("CDP sequence slot missing".to_string())
                                        })
                                    })
                                    .collect();
                                let _ = sender.send(out);
                            }
                        }
                    }
                    Ok(())
                },
            ));

            let call_res = unsafe {
                core.CallDevToolsProtocolMethod(
                    PCWSTR::from_raw(method_h.as_ptr()),
                    PCWSTR::from_raw(params_h.as_ptr()),
                    &handler,
                )
            };
            if let Err(err) = call_res {
                if let Ok(mut guard) = results.lock() {
                    if idx < guard.len() {
                        guard[idx] = Some(Err(format!("CDP {method_name} invoke error: {err}")));
                    }
                }
                if remaining.fetch_sub(1, Ordering::AcqRel) == 1 {
                    if let (Ok(mut guard), Ok(mut tx_guard)) = (results.lock(), tx_cell.lock()) {
                        if let Some(sender) = tx_guard.take() {
                            let out = guard
                                .iter_mut()
                                .map(|slot| {
                                    slot.take().unwrap_or_else(|| {
                                        Err("CDP sequence slot missing".to_string())
                                    })
                                })
                                .collect();
                            let _ = sender.send(out);
                        }
                    }
                }
            }
        }
    });

    if let Err(err) = dispatch_res {
        return Err(format!("Webview STA sequence dispatch failed: {err}"));
    }

    let raw_list = tokio::time::timeout(Duration::from_millis(timeout_ms.max(500)), rx)
        .await
        .map_err(|_| format!("CDP sequence timed out after {timeout_ms}ms"))?
        .map_err(|_| "CDP sequence callback channel closed".to_string())?;

    Ok(raw_list
        .into_iter()
        .map(|res| {
            res.and_then(|raw| {
                serde_json::from_str::<Value>(&raw)
                    .map_err(|err| format!("CDP returned invalid JSON: {err}"))
            })
        })
        .collect())
}

// ============================================================================
// Idle CDP Auto-Detach / Transparent Re-Attach (30s Inactivity)
// ============================================================================

pub const IDLE_CDP_DETACH_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy)]
pub(crate) struct SurfaceCdpActivity {
    pub last_activity_ms: u64,
    pub gen: u64,
}

fn cdp_activity_map() -> &'static Mutex<HashMap<String, SurfaceCdpActivity>> {
    static CELL: OnceLock<Mutex<HashMap<String, SurfaceCdpActivity>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn cdp_now_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Records CDP tool activity on `surface_id`, returning the monotonic generation used
/// to cancel pending idle auto-detach timers.
pub fn touch_surface_cdp_activity(surface_id: &str) -> u64 {
    let now = cdp_now_epoch_ms();
    if let Ok(mut map) = cdp_activity_map().lock() {
        let entry = map.entry(surface_id.to_string()).or_insert(SurfaceCdpActivity {
            last_activity_ms: now,
            gen: 0,
        });
        entry.last_activity_ms = now;
        entry.gen = entry.gen.saturating_add(1);
        return entry.gen;
    }
    0
}

/// Returns `true` when `surface_id` has been idle for at least `idle_ms` and is currently attached.
pub fn is_surface_cdp_idle_for_detach(surface_id: &str, now_ms: u64, idle_ms: u64) -> bool {
    let attached = telemetry_map()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).map(|s| s.attached))
        .unwrap_or(false);
    if !attached {
        return false;
    }
    cdp_activity_map()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).copied())
        .is_some_and(|act| now_ms.saturating_sub(act.last_activity_ms) >= idle_ms)
}

/// Flips telemetry attachment state to `false` so the next CDP tool call re-attaches transparently.
pub fn mark_surface_cdp_detached(surface_id: &str) -> bool {
    if let Ok(mut map) = telemetry_map().lock() {
        if let Some(entry) = map.get_mut(surface_id) {
            if entry.attached {
                entry.attached = false;
                return true;
            }
        }
    }
    false
}

/// Schedules automatic CDP domain detachment after 30s of zero agent tool activity.
pub fn schedule_idle_cdp_detach(app: Option<&tauri::AppHandle>, surface_id: &str) {
    let expected_gen = touch_surface_cdp_activity(surface_id);
    let sid = surface_id.to_string();
    let app_opt = app
        .cloned()
        .or_else(crate::browser::cached_app_handle)
        .or_else(|| crate::get_app_handle().cloned());
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(IDLE_CDP_DETACH_MS)).await;
        let still_idle = cdp_activity_map()
            .lock()
            .ok()
            .and_then(|m| m.get(&sid).copied())
            .is_some_and(|act| act.gen == expected_gen);
        if !still_idle {
            return;
        }
        if !mark_surface_cdp_detached(&sid) {
            return;
        }
        let disable_calls = vec![
            ("Page.disable", json!({})),
            ("Network.disable", json!({})),
            ("Runtime.disable", json!({})),
            ("DOM.disable", json!({})),
            ("Accessibility.disable", json!({})),
        ];
        if crate::browser_chrome_attach::is_chrome_surface(&sid) {
            let _ = call_cdp_sequence_on_sta(CdpTarget::LocalChrome(&sid), disable_calls, 1500).await;
        } else if let Some(ref handle) = app_opt {
            if let Some(wv) = crate::browser::webview_for_surface(handle, &sid) {
                let _ = call_cdp_sequence_on_sta(CdpTarget::WebView2(&wv), disable_calls, 1500).await;
            }
        }
    });
}

