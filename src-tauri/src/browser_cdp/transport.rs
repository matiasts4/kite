#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_ctx::browser_cache::{
    canonicalize_route, extract_origin, redact_sensitive_browser_text, AxNode, BrowserReadMode,
    BrowserSnapshotInput, BrowserSnapshotOutcome,
};
use kite_ctx::browser_recipes::{
    derive_param_slot_name, is_secret_locator, BrowserActionStep, BrowserRecipe,
    BrowserRecipeStore, LocatorSpec, RecipeLookupResult,
};
use kite_ctx::{
    compact_lossless, estimate_tokens, BrowserCostOpInput, ContentKind, ContextEngine,
    ContextScope, LedgerEventInput, SmartCrusher,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::browser;
use crate::browser_cdp_dom::{
    build_controlled_input_fallback_script, build_element_picker_script, build_find_in_page_script,
    build_fused_actionability_and_box_script, build_host_facts_receipt,
    build_live_agent_cursor_script, build_live_agent_lock_script,
    build_live_agent_persistence_script, build_live_agent_shield_passthrough_script,
    build_som_overlay_script, compute_downscale_factor, deep_query_center_script,
    deep_select_script, parse_actionability_result, parse_key_combo,
    reconcile_ax_with_dom_geometry, structured_extract_script, DomInteractiveRect, JsDialogState,
    SomBox, TabHostFacts, CLEAR_WEB_STORAGE_JS, HIDE_LIVE_AGENT_OVERLAY_FOR_CAPTURE_JS,
    REACT_SAFE_CLEAR_AND_FOCUS_JS, READ_PAGE_SELECTION_JS, READ_PERFORMANCE_TIMING_JS,
    READ_WEB_STORAGE_JS, REMOVE_ELEMENT_PICKER_JS, REMOVE_LIVE_AGENT_OVERLAY_JS,
    REMOVE_SOM_OVERLAY_JS, SCAN_INTERACTIVE_GEOMETRY_JS, SHOW_LIVE_AGENT_OVERLAY_AFTER_CAPTURE_JS,
};
use tauri::Emitter;
use crate::browser_discovery::{self, DiscoveredServer};
use crate::browser_policy::{
    self, cancel_pending_approval, enqueue_approval, evaluate_js_eval, evaluate_navigation_url,
    is_session_approved, load_policy_from_disk, scrub_headers, scrub_text_secrets, ApprovalKind,
    ApprovalResolution, PolicyDecision,
};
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

pub async fn call_cdp(
    webview: &tauri::Webview,
    method: &str,
    params: Value,
    timeout_ms: u64,
) -> Result<Value, String> {
    match resolve_cdp_backend(webview).await? {
        #[cfg(windows)]
        CdpBackend::WebView2InProcess(transport) => {
            transport.call_method(method, params, timeout_ms).await
        }
        CdpBackend::ExternalWs(transport, _) => {
            transport.call_method(method, params, timeout_ms).await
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
/// or pipelined over a single WebSocket batch when using `ExternalWsCdpTransport`.
pub async fn call_cdp_sequence_on_sta(
    webview: &tauri::Webview,
    calls: Vec<(&str, Value)>,
    timeout_ms: u64,
) -> Result<Vec<Result<Value, String>>, String> {
    if calls.is_empty() {
        return Ok(Vec::new());
    }
    match resolve_cdp_backend(webview).await? {
        #[cfg(windows)]
        CdpBackend::WebView2InProcess(_) => {
            call_webview2_sequence_on_sta(webview, calls, timeout_ms).await
        }
        CdpBackend::ExternalWs(transport, _) => transport.call_sequence(calls, timeout_ms).await,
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

