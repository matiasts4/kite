//! Native in-process WebView2 Chrome DevTools Protocol (CDP) automation engine.
//!
//! Uses `ICoreWebView2::CallDevToolsProtocolMethod` and `GetDevToolsProtocolEventReceiver`
//! directly in-process on Windows WebView2 child surfaces — zero external Chrome launch,
//! zero TCP remote-debugging ports, and full compatibility with Evergreen WebView2 >= 150.
//! Compresses snapshots, network/console diagnostics, and deterministic replay recipes
//! through `kite-ctx` v3.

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

const DEFAULT_CDP_TIMEOUT_MS: u64 = 10_000;
const MAX_CONSOLE_ENTRIES: usize = 100;
const MAX_NETWORK_ENTRIES: usize = 50;
const MAX_CONSOLE_TEXT_CHARS: usize = 512;
const DEFAULT_EMULATED_WIDTH: u32 = 1280;
const DEFAULT_EMULATED_HEIGHT: u32 = 800;
const DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS: usize = 2;
const MIN_CONCURRENT_BROWSER_CDP_OPS: usize = 1;
const MAX_CONCURRENT_BROWSER_CDP_OPS: usize = 6;
const LOCAL_PORT_DISCOVERY_CACHE_TTL: Duration = Duration::from_secs(5);
const BROWSER_POLICY_CACHE_TTL: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleEntry {
    pub level: String,
    pub text: String,
    pub source: Option<String>,
    pub line: Option<u64>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NetworkEntry {
    pub request_id: String,
    pub url: String,
    pub method: String,
    pub status: Option<u16>,
    pub status_text: Option<String>,
    pub resource_type: Option<String>,
    pub mime_type: Option<String>,
    pub failed: bool,
    pub error_text: Option<String>,
    pub request_headers: serde_json::Map<String, Value>,
    pub response_headers: serde_json::Map<String, Value>,
    pub timestamp_ms: u64,
}

#[derive(Debug, Default)]
pub struct TabTelemetryState {
    pub attached: bool,
    pub console: VecDeque<ConsoleEntry>,
    pub network: VecDeque<NetworkEntry>,
    pub in_flight: HashMap<String, NetworkEntry>,
    pub last_screenshot_hash: Option<String>,
    pub last_screenshot_turn: usize,
    pub screenshot_turn_counter: usize,
    pub active_dialog: Option<JsDialogState>,
    pub last_auto_dismissed_dialog: Option<String>,
    pub visited_origins: Vec<String>,
    pub blocked_origins: Vec<String>,
}

impl TabTelemetryState {
    pub fn push_console(&mut self, mut entry: ConsoleEntry) {
        entry.text = truncate_chars(&scrub_text_secrets(&entry.text), MAX_CONSOLE_TEXT_CHARS);
        if self.console.len() >= MAX_CONSOLE_ENTRIES {
            self.console.pop_front();
        }
        self.console.push_back(entry);
    }

    pub fn record_network_request(&mut self, entry: NetworkEntry) {
        if self.in_flight.len() > 128 {
            self.in_flight.clear();
        }
        self.in_flight.insert(entry.request_id.clone(), entry);
    }

    pub fn finish_network_request(
        &mut self,
        request_id: &str,
        status: Option<u16>,
        status_text: Option<String>,
        mime_type: Option<String>,
        response_headers: serde_json::Map<String, Value>,
        failed: bool,
        error_text: Option<String>,
    ) {
        let mut entry = self.in_flight.remove(request_id).unwrap_or_else(|| NetworkEntry {
            request_id: request_id.to_string(),
            url: String::new(),
            method: "GET".to_string(),
            status: None,
            status_text: None,
            resource_type: None,
            mime_type: None,
            failed: false,
            error_text: None,
            request_headers: serde_json::Map::new(),
            response_headers: serde_json::Map::new(),
            timestamp_ms: now_ms(),
        });
        entry.status = status.or(entry.status);
        entry.status_text = status_text.or(entry.status_text);
        entry.mime_type = mime_type.or(entry.mime_type);
        entry.response_headers = scrub_headers(&response_headers);
        entry.failed = failed || entry.status.is_some_and(|s| s >= 400);
        entry.error_text = error_text.map(|e| scrub_text_secrets(&e));

        if self.network.len() >= MAX_NETWORK_ENTRIES {
            // Prefer evicting an older 2xx/3xx entry before dropping a 4xx/5xx failure.
            if let Some(idx) = self.network.iter().position(|n| !n.failed) {
                self.network.remove(idx);
            } else {
                self.network.pop_front();
            }
        }
        self.network.push_back(entry);
    }

    pub fn errors_only(&self) -> (Vec<ConsoleEntry>, Vec<NetworkEntry>) {
        let console_errors = self
            .console
            .iter()
            .filter(|c| matches!(c.level.as_str(), "error" | "warning" | "warn" | "exception"))
            .cloned()
            .collect();
        let network_errors = self
            .network
            .iter()
            .filter(|n| n.failed || n.status.is_some_and(|s| s >= 400))
            .cloned()
            .collect();
        (console_errors, network_errors)
    }

    pub fn record_visited_origin(&mut self, url: &str) {
        let origin = extract_origin(url);
        if origin != "local" && !origin.is_empty() && !self.visited_origins.contains(&origin) {
            if self.visited_origins.len() >= 32 {
                self.visited_origins.remove(0);
            }
            self.visited_origins.push(origin);
        }
    }

    pub fn record_blocked_origin(&mut self, target: &str) {
        let trimmed = target.trim();
        if !trimmed.is_empty() && !self.blocked_origins.contains(&trimmed.to_string()) {
            if self.blocked_origins.len() >= 32 {
                self.blocked_origins.remove(0);
            }
            self.blocked_origins.push(trimmed.to_string());
        }
    }

    pub fn to_host_facts(&self, surface_id: &str) -> TabHostFacts {
        let (console_errs, net_errs) = self.errors_only();
        let hard_console = console_errs
            .iter()
            .filter(|c| matches!(c.level.as_str(), "error" | "exception"))
            .count();
        let paused_for_auth = browser::list_surface_views(None)
            .into_iter()
            .find(|v| v.get("surfaceId").and_then(Value::as_str) == Some(surface_id))
            .and_then(|v| v.get("pausedForAuth").and_then(Value::as_bool))
            .unwrap_or(false);
        let pending_approvals = browser_policy::list_pending_approvals()
            .into_iter()
            .filter(|a| a.surface_id.as_deref() == Some(surface_id) || a.surface_id.is_none())
            .count();
        TabHostFacts {
            visited_origins: self.visited_origins.clone(),
            blocked_origins: self.blocked_origins.clone(),
            pending_approvals,
            paused_for_auth,
            console_error_count: hard_console,
            network_error_count: net_errs.len(),
            last_screenshot_sha256: self.last_screenshot_hash.clone(),
            active_dialog: self.active_dialog.clone(),
            last_auto_dismissed_dialog: self.last_auto_dismissed_dialog.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexedAxRef {
    pub ref_id: String,
    pub backend_dom_node_id: Option<i64>,
    pub role: String,
    pub name: String,
    pub landmark: Option<String>,
    pub value: Option<String>,
    pub stable_key: String,
    pub interactive: bool,
    pub disabled: bool,
    #[serde(default)]
    pub in_viewport: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css_fallback: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rect: Option<(f64, f64, f64, f64)>,
}

#[derive(Debug, Clone, Default)]
pub struct SnapshotFilterOptions {
    pub scope: Option<String>,
    pub viewport_only: bool,
    pub query: Option<String>,
    pub max_nodes: Option<usize>,
}

impl SnapshotFilterOptions {
    pub fn from_request(req: &Value) -> Self {
        let scope = req
            .get("scope")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let viewport_only = req
            .get("viewportOnly")
            .or_else(|| req.get("viewport_only"))
            .and_then(Value::as_bool)
            .unwrap_or(false);
        let query = req
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let max_nodes = req
            .get("maxNodes")
            .or_else(|| req.get("max_nodes"))
            .and_then(Value::as_u64)
            .map(|n| (n as usize).clamp(10, 500));
        Self {
            scope,
            viewport_only,
            query,
            max_nodes,
        }
    }

    pub fn is_active(&self) -> bool {
        self.scope.is_some()
            || self.viewport_only
            || self.query.is_some()
            || self.max_nodes.is_some()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct OriginAtlasState {
    origin: String,
    routes: Vec<String>,
    chrome_hashes: Vec<String>,
    error_endpoints: Vec<String>,
}

fn origin_atlas_cache() -> &'static Mutex<HashMap<String, OriginAtlasState>> {
    static CELL: OnceLock<Mutex<HashMap<String, OriginAtlasState>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn batch_flow_freq_map() -> &'static Mutex<HashMap<String, usize>> {
    static CELL: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone, Default)]
pub struct AxSnapshotIndex {
    pub url: String,
    pub title: String,
    pub structure_hash: String,
    pub landmark_keys: Vec<String>,
    pub refs: HashMap<String, IndexedAxRef>,
    pub nodes: Vec<AxNode>,
}

fn telemetry_map() -> &'static Mutex<HashMap<String, TabTelemetryState>> {
    static CELL: OnceLock<Mutex<HashMap<String, TabTelemetryState>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn ax_index_map() -> &'static Mutex<HashMap<String, AxSnapshotIndex>> {
    static CELL: OnceLock<Mutex<HashMap<String, AxSnapshotIndex>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn overlay_doc_script_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn overlay_stop_nonce_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn picker_nonce_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn get_or_create_overlay_stop_nonce(surface_id: &str) -> String {
    let mut map = overlay_stop_nonce_map().lock().unwrap();
    map.entry(surface_id.to_string())
        .or_insert_with(|| uuid::Uuid::new_v4().to_string())
        .clone()
}

fn get_or_create_picker_nonce(surface_id: &str) -> String {
    let mut map = picker_nonce_map().lock().unwrap();
    map.entry(surface_id.to_string())
        .or_insert_with(|| uuid::Uuid::new_v4().to_string())
        .clone()
}

fn auto_emulated_surfaces() -> &'static Mutex<HashSet<String>> {
    static CELL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

fn parse_max_concurrent_browser_cdp_ops(raw: Option<&str>) -> usize {
    raw.and_then(|s| s.trim().parse::<usize>().ok())
        .map(|v| v.clamp(MIN_CONCURRENT_BROWSER_CDP_OPS, MAX_CONCURRENT_BROWSER_CDP_OPS))
        .unwrap_or(DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS)
}

fn resolve_max_concurrent_browser_cdp_ops() -> usize {
    parse_max_concurrent_browser_cdp_ops(
        std::env::var("KITE_BROWSER_MAX_CONCURRENCY").ok().as_deref(),
    )
}

fn browser_cdp_concurrency_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(resolve_max_concurrent_browser_cdp_ops())))
}

fn is_loopback_http_url(url: &str) -> bool {
    let raw = url.trim();
    if raw.is_empty() {
        return false;
    }
    if browser::transport_of(raw) == "local" {
        return true;
    }
    let rest = if raw.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("http://")) {
        &raw[7..]
    } else if raw.get(..8).is_some_and(|p| p.eq_ignore_ascii_case("https://")) {
        &raw[8..]
    } else if !raw.contains("://") {
        raw
    } else {
        return false;
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    let host_port = authority.rsplit('@').next().unwrap_or(authority);
    let host = if let Some(inner) = host_port.strip_prefix('[') {
        inner.split(']').next().unwrap_or("")
    } else {
        host_port.split(':').next().unwrap_or("")
    };
    browser_policy::is_loopback_host(host)
}

fn discovered_local_ports_cache() -> &'static Mutex<Option<(Instant, Vec<u16>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<u16>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

async fn discovered_local_ports_for_url(url: &str) -> Vec<u16> {
    if !is_loopback_http_url(url) {
        return Vec::new();
    }
    if let Ok(guard) = discovered_local_ports_cache().lock() {
        if let Some((cached_at, ports)) = guard.as_ref() {
            if cached_at.elapsed() < LOCAL_PORT_DISCOVERY_CACHE_TTL {
                return ports.clone();
            }
        }
    }
    let open_urls = browser::all_open_surface_urls();
    let ports = tokio::task::spawn_blocking(move || {
        browser_discovery::discover_local_servers(&[], &[], &open_urls)
            .into_iter()
            .map(|s| s.port)
            .collect::<Vec<u16>>()
    })
    .await
    .unwrap_or_default();
    if let Ok(mut guard) = discovered_local_ports_cache().lock() {
        *guard = Some((Instant::now(), ports.clone()));
    }
    ports
}

struct CachedBrowserPolicy {
    path: std::path::PathBuf,
    file_sig: Option<(u64, std::time::SystemTime)>,
    cached_at: Instant,
    policy: browser_policy::BrowserActuationPolicy,
}

fn browser_policy_cache() -> &'static Mutex<Option<CachedBrowserPolicy>> {
    static CACHE: OnceLock<Mutex<Option<CachedBrowserPolicy>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn cached_browser_policy() -> browser_policy::BrowserActuationPolicy {
    let path = browser_policy::policy_file_path();
    let file_sig = std::fs::metadata(&path)
        .ok()
        .and_then(|meta| Some((meta.len(), meta.modified().ok()?)));
    if let Ok(guard) = browser_policy_cache().lock() {
        if let Some(entry) = guard.as_ref() {
            if entry.path == path
                && entry.file_sig == file_sig
                && entry.cached_at.elapsed() < BROWSER_POLICY_CACHE_TTL
            {
                return entry.policy.clone();
            }
        }
    }
    let policy = load_policy_from_disk().unwrap_or_default();
    if let Ok(mut guard) = browser_policy_cache().lock() {
        *guard = Some(CachedBrowserPolicy {
            path,
            file_sig,
            cached_at: Instant::now(),
            policy: policy.clone(),
        });
    }
    policy
}

#[derive(Debug, Default)]
pub struct NavWaitState {
    pub notify: Arc<tokio::sync::Notify>,
    pub dom_content_loaded_seq: AtomicU64,
    pub load_seq: AtomicU64,
    pub spa_nav_seq: AtomicU64,
}

fn nav_wait_map() -> &'static Mutex<HashMap<String, Arc<NavWaitState>>> {
    static CELL: OnceLock<Mutex<HashMap<String, Arc<NavWaitState>>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub fn nav_wait_state(surface_id: &str) -> Arc<NavWaitState> {
    let mut map = nav_wait_map().lock().unwrap();
    map.entry(surface_id.to_string())
        .or_insert_with(|| Arc::new(NavWaitState::default()))
        .clone()
}

/// Immediately wakes any `wait_for_navigation_ready` waiter on `surface_id`
/// so user takeover/stop cancels in-flight navigation waits without delay.
pub fn notify_surface_takeover(surface_id: &str) {
    if let Ok(map) = nav_wait_map().lock() {
        if let Some(state) = map.get(surface_id) {
            state.notify.notify_waiters();
        }
    }
}

pub fn build_browser_agent_step_payload(
    surface_id: &str,
    step_index: usize,
    total_steps: usize,
    action: &str,
    label: &str,
    status: &str,
    elapsed_ms: u64,
    target_summary: &str,
) -> Value {
    json!({
        "surfaceId": surface_id,
        "stepIndex": step_index,
        "totalSteps": total_steps,
        "action": action,
        "label": label,
        "status": status,
        "elapsedMs": elapsed_ms,
        "targetSummary": target_summary,
    })
}

#[allow(clippy::too_many_arguments)]
fn emit_browser_agent_step(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    step_index: usize,
    total_steps: usize,
    action: &str,
    label: &str,
    status: &str,
    elapsed_ms: u64,
    target_summary: &str,
) {
    if let Some(handle) = app {
        let payload = build_browser_agent_step_payload(
            surface_id,
            step_index,
            total_steps,
            action,
            label,
            status,
            elapsed_ms,
            target_summary,
        );
        let _ = handle.emit("browser:agent-step", payload);
    }
}

pub fn snapshot_diagnostics(surface_id: &str) -> Value {
    let (console, network, errors_count) = telemetry_map()
        .lock()
        .ok()
        .and_then(|map| {
            map.get(surface_id).map(|st| {
                let console_entries: Vec<ConsoleEntry> = st.console.iter().cloned().collect();
                let network_entries: Vec<NetworkEntry> = st.network.iter().cloned().collect();
                let (c_err, n_err) = st.errors_only();
                let hard_console = c_err
                    .iter()
                    .filter(|c| matches!(c.level.as_str(), "error" | "exception"))
                    .count();
                (console_entries, network_entries, hard_console + n_err.len())
            })
        })
        .unwrap_or_default();
    json!({
        "ok": true,
        "surfaceId": surface_id,
        "console": console,
        "network": network,
        "errorsCount": errors_count,
    })
}

#[tauri::command]
pub async fn get_browser_diagnostics(request: Option<Value>) -> Result<Value, String> {
    let body = crate::persist::body(&request).unwrap_or(&Value::Null);
    let surface_id = body
        .get("surfaceId")
        .or_else(|| body.get("surface_id"))
        .or_else(|| body.get("tabId"))
        .or_else(|| body.get("tab_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "surfaceId is required".to_string())?;
    let is_attached = telemetry_map()
        .lock()
        .ok()
        .and_then(|map| map.get(surface_id).map(|st| st.attached))
        .unwrap_or(false);
    let app_opt = browser::cached_app_handle().or_else(|| crate::get_app_handle().cloned());
    if !is_attached {
        if let Some(ref app) = app_opt {
            if let Some(webview) = browser::webview_for_surface(app, surface_id) {
                let sid = surface_id.to_string();
                tauri::async_runtime::spawn(async move {
                    let _ = ensure_telemetry_attached(&sid, &webview).await;
                });
            }
        }
    }
    let mut diag = snapshot_diagnostics(surface_id);
    if let Some(ref app) = app_opt {
        if let Some(native_geom) = browser::inspect_native_webview_geometry(app, surface_id).await {
            if let Some(obj) = diag.as_object_mut() {
                obj.insert("nativeGeometry".to_string(), native_geom);
            }
        }
    }
    Ok(diag)
}

#[tauri::command]
pub async fn browser_capture_visual_sight(
    app: tauri::AppHandle,
    surface_id: Option<String>,
    quality: Option<u8>,
    dedup: Option<bool>,
) -> Value {
    let resolved_surface = surface_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(browser::most_recent_surface_id);

    let Some(sid) = resolved_surface else {
        return json!({
            "ok": false,
            "reason": "no_active_browser_surface"
        });
    };

    let Some(webview) = browser::webview_for_surface(&app, &sid) else {
        return json!({
            "ok": false,
            "surfaceId": sid,
            "reason": "browser_webview_unavailable"
        });
    };

    let safe_quality = quality.unwrap_or(70).clamp(40, 85);
    let enable_dedup = dedup.unwrap_or(true);
    match capture_screenshot(
        &webview,
        &sid,
        "argos-visual-sight",
        "jpeg",
        safe_quality,
        false,
        enable_dedup,
    )
    .await
    {
        Ok(mut payload) => {
            if let Some(obj) = payload.as_object_mut() {
                obj.insert(
                    "url".to_string(),
                    json!(browser::surface_url_of(&sid).unwrap_or_default()),
                );
            }
            payload
        }
        Err(err) => json!({
            "ok": false,
            "surfaceId": sid,
            "error": err
        }),
    }
}

#[tauri::command]
pub async fn browser_find_in_page(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let body = crate::persist::body(&request).unwrap_or(&Value::Null);
    let surface_id = body
        .get("surfaceId")
        .or_else(|| body.get("surface_id"))
        .or_else(|| body.get("tabId"))
        .or_else(|| body.get("tab_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "surfaceId is required".to_string())?;
    let query = body
        .get("query")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let forward = body
        .get("forward")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let clear = body
        .get("clear")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let webview = browser::webview_for_surface(&app, surface_id)
        .ok_or_else(|| format!("browser_not_found: no live webview for `{surface_id}`"))?;
    let expr = build_find_in_page_script(&query, forward, clear);
    let res = call_cdp(
        &webview,
        "Runtime.evaluate",
        json!({ "expression": expr, "returnByValue": true }),
        3000,
    )
    .await?;
    let val = res
        .get("result")
        .and_then(|r| r.get("value"))
        .cloned()
        .unwrap_or_else(|| json!({ "ok": true, "query": query, "activeIndex": 0, "totalMatches": 0 }));
    let active_index = val.get("activeIndex").and_then(Value::as_u64).unwrap_or(0);
    let total_matches = val.get("totalMatches").and_then(Value::as_u64).unwrap_or(0);
    Ok(json!({
        "ok": true,
        "query": if clear { "" } else { query.as_str() },
        "activeIndex": active_index,
        "totalMatches": total_matches,
    }))
}

pub fn clear_surface_cdp_state(surface_id: &str) {
    if let Ok(mut map) = telemetry_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut map) = nav_wait_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut map) = ax_index_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut map) = overlay_doc_script_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut map) = overlay_stop_nonce_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut map) = picker_nonce_map().lock() {
        map.remove(surface_id);
    }
    if let Ok(mut set) = auto_emulated_surfaces().lock() {
        set.remove(surface_id);
    }
}

/// Mounts the Shadow-DOM Element Picker overlay for interactive element capture into chat.
pub async fn start_element_picker(surface_id: &str, webview: &tauri::Webview) {
    let _ = ensure_telemetry_attached(surface_id, webview).await;
    let nonce = get_or_create_picker_nonce(surface_id);
    let expr = build_element_picker_script(&nonce);
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": expr }),
        2500,
    )
    .await;
}

/// Removes the Shadow-DOM Element Picker overlay cleanly.
pub async fn stop_element_picker(_surface_id: &str, webview: &tauri::Webview) {
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": REMOVE_ELEMENT_PICKER_JS }),
        2000,
    )
    .await;
}

/// Reads the currently highlighted text selection on the page and emits `browser:selection-quoted`.
pub async fn quote_page_selection(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
) {
    let res = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": READ_PAGE_SELECTION_JS, "returnByValue": true }),
        2500,
    )
    .await;
    if let Ok(val) = res {
        let raw_json = val
            .get("result")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("");
        if let Ok(parsed) = serde_json::from_str::<Value>(raw_json) {
            let text = parsed
                .get("text")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !text.is_empty() {
                let url = parsed
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let title = parsed
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let _ = app.emit(
                    "browser:selection-quoted",
                    json!({
                        "surfaceId": surface_id,
                        "url": scrub_text_secrets(&url),
                        "title": title,
                        "text": scrub_text_secrets(text),
                    }),
                );
            }
        }
    }
}

/// Clears cookies, HTTP cache, and web storage for an embedded browser surface.
pub async fn clear_surface_storage(surface_id: &str, webview: &tauri::Webview) -> Result<(), String> {
    let _ = ensure_telemetry_attached(surface_id, webview).await;
    let _ = call_cdp(webview, "Network.clearBrowserCookies", json!({}), 3000).await;
    let _ = call_cdp(webview, "Network.clearBrowserCache", json!({}), 3000).await;
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": CLEAR_WEB_STORAGE_JS, "returnByValue": true }),
        2500,
    )
    .await;
    Ok(())
}

/// Clears temporary background viewport emulation once an agent surface attaches to real pane bounds.
pub async fn clear_auto_background_viewport_emulation(
    surface_id: &str,
    webview: &tauri::Webview,
) {
    let should_clear = auto_emulated_surfaces()
        .lock()
        .ok()
        .is_some_and(|mut set| set.remove(surface_id));
    if should_clear {
        let _ = call_cdp(
            webview,
            "Emulation.clearDeviceMetricsOverride",
            json!({}),
            2500,
        )
        .await;
    }
}

/// Explicitly clears any CDP device metrics emulation on `webview` and updates surface metadata.
pub async fn clear_viewport_emulation(
    surface_id: &str,
    webview: &tauri::Webview,
    app: Option<&tauri::AppHandle>,
) {
    if let Ok(mut set) = auto_emulated_surfaces().lock() {
        set.remove(surface_id);
    }
    let _ = call_cdp(
        webview,
        "Emulation.clearDeviceMetricsOverride",
        json!({}),
        2500,
    )
    .await;
    browser::set_surface_emulated_viewport(app, surface_id, None);
}

async fn ensure_live_overlay_navigation_persistence(webview: &tauri::Webview, surface_id: &str) {
    let already_registered = overlay_doc_script_map()
        .lock()
        .ok()
        .is_some_and(|m| m.contains_key(surface_id));
    if already_registered {
        return;
    }
    let nonce = get_or_create_overlay_stop_nonce(surface_id);
    if let Ok(res) = call_cdp(
        webview,
        "Page.addScriptToEvaluateOnNewDocument",
        json!({ "source": build_live_agent_persistence_script(&nonce) }),
        2000,
    )
    .await
    {
        if let Some(id) = res.get("identifier").and_then(Value::as_str) {
            if let Ok(mut m) = overlay_doc_script_map().lock() {
                m.insert(surface_id.to_string(), id.to_string());
            }
        }
    }
}

/// Mounts the soft perimeter glow aura + user input lock shield on an agent-controlled surface.
pub async fn ensure_live_agent_lock_overlay_for_webview(
    webview: &tauri::Webview,
    surface_id: &str,
    label: Option<&str>,
) {
    let _ = ensure_telemetry_attached(surface_id, webview).await;
    ensure_live_overlay_navigation_persistence(webview, surface_id).await;
    let nonce = get_or_create_overlay_stop_nonce(surface_id);
    let lock_js = build_live_agent_lock_script(label, &nonce);
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": lock_js }),
        1500,
    )
    .await;
}

/// Mounts the soft perimeter glow aura + user input lock shield on a surface resolved via AppHandle.
pub async fn ensure_live_agent_lock_overlay(
    app: &tauri::AppHandle,
    surface_id: &str,
    label: Option<&str>,
) {
    if let Some(webview) = browser::webview_for_surface(app, surface_id) {
        ensure_live_agent_lock_overlay_for_webview(&webview, surface_id, label).await;
    }
}

async fn set_agent_shield_passthrough(webview: &tauri::Webview, enabled: bool) {
    let expr = build_live_agent_shield_passthrough_script(enabled);
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": expr }),
        1200,
    )
    .await;
}

async fn with_agent_shield_passthrough<F, T>(webview: &tauri::Webview, fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>>,
{
    set_agent_shield_passthrough(webview, true).await;
    let res = fut.await;
    set_agent_shield_passthrough(webview, false).await;
    res
}

/// Immediately clears the in-page cursor/activity overlay and removes document persistence.
pub async fn clear_live_agent_overlay(app: &tauri::AppHandle, surface_id: &str) {
    let script_id = overlay_doc_script_map()
        .lock()
        .ok()
        .and_then(|mut m| m.remove(surface_id));
    if let Ok(mut m) = overlay_stop_nonce_map().lock() {
        m.remove(surface_id);
    }
    if let Some(webview) = browser::webview_for_surface(app, surface_id) {
        let _ = call_cdp(
            &webview,
            "Runtime.evaluate",
            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
            1500,
        )
        .await;
        if let Some(id) = script_id {
            let _ = call_cdp(
                &webview,
                "Page.removeScriptToEvaluateOnNewDocument",
                json!({ "identifier": id }),
                1500,
            )
            .await;
        }
    }
}

fn resolve_step_target_display_name(surface_id: &str, step: &Value) -> Option<String> {
    let from_locator = step
        .get("locator")
        .and_then(|l| l.get("name"))
        .and_then(Value::as_str)
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty());
    if from_locator.is_some() {
        return from_locator;
    }

    let ref_str = step
        .get("ref")
        .or_else(|| step.get("refId"))
        .and_then(Value::as_str);
    ref_str.and_then(|rs| {
        ax_index_map().lock().ok().and_then(|map| {
            map.get(surface_id)
                .and_then(|idx| resolve_locator_in_index(idx, Some(rs), None))
                .map(|r| r.name.split_whitespace().collect::<Vec<_>>().join(" "))
                .filter(|s| !s.is_empty())
        })
    })
}

fn format_step_overlay_label(surface_id: &str, op: &str, step: &Value) -> String {
    let clean_op = op.trim().to_ascii_lowercase();
    let target_name = resolve_step_target_display_name(surface_id, step);
    match clean_op.as_str() {
        "click" | "double_click" | "right_click" => match target_name {
            Some(name) => format!("Clicking \"{}\"", truncate_chars(&name, 22)),
            None => "Clicking…".to_string(),
        },
        "fill" | "type" => match target_name {
            Some(name) => format!("Typing in \"{}\"", truncate_chars(&name, 20)),
            None => "Typing…".to_string(),
        },
        "hover" => match target_name {
            Some(name) => format!("Inspecting \"{}\"", truncate_chars(&name, 20)),
            None => "Inspecting…".to_string(),
        },
        "select" => "Selecting option…".to_string(),
        "scroll" => "Scrolling…".to_string(),
        "press" => "Pressing key…".to_string(),
        "drag" => "Dragging…".to_string(),
        "upload" => "Uploading file…".to_string(),
        "dialog" => "Handling dialog…".to_string(),
        "wait_for" | "assert_text" | "assert_url" | "assert_no_errors" | "extract" => {
            "Checking page…".to_string()
        }
        "resize" => "Resizing view…".to_string(),
        _ => "Agent active".to_string(),
    }
}

async fn animate_agent_cursor_for_step(
    webview: &tauri::Webview,
    surface_id: &str,
    action_kind: &str,
    label: &str,
    target_point: Option<(f64, f64)>,
    target_rect: Option<(f64, f64, f64, f64)>,
    trigger_ripple: bool,
    quiet_overlay: bool,
) {
    if quiet_overlay || !browser::is_surface_attached_visible(surface_id) {
        return;
    }
    let _ = ensure_telemetry_attached(surface_id, webview).await;
    ensure_live_overlay_navigation_persistence(webview, surface_id).await;
    let nonce = get_or_create_overlay_stop_nonce(surface_id);
    let overlay_js = build_live_agent_cursor_script(
        action_kind,
        label,
        target_point,
        target_rect,
        trigger_ripple,
        &nonce,
    );
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": overlay_js }),
        1500,
    )
    .await;
    if target_point.is_some() && browser::is_surface_visible(surface_id) {
        tokio::time::sleep(Duration::from_millis(140)).await;
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push('…');
    out
}

fn sha256_short(data: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data.as_bytes());
    let digest = hasher.finalize();
    format!("{:x}", digest).chars().take(16).collect()
}

// ============================================================================
// Pluggable CDP Transport (Windows WebView2 In-Process + Cross-Platform WS)
// ============================================================================

const DEFAULT_EXTERNAL_CDP_URL: &str = "http://127.0.0.1:9222";
static NEXT_CDP_RPC_ID: AtomicU64 = AtomicU64::new(1);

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

fn strip_cdp_json_suffix(url: &str) -> String {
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

fn valid_cdp_ws_url(target: &Value) -> Option<String> {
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

struct ManagedHeadlessChromium {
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

fn managed_chromium_slot() -> &'static Mutex<Option<ManagedHeadlessChromium>> {
    static CELL: OnceLock<Mutex<Option<ManagedHeadlessChromium>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

/// Terminates any auto-launched headless Chromium process and removes its temporary profile directory.
pub fn shutdown_managed_headless_chromium() {
    if let Ok(mut guard) = managed_chromium_slot().lock() {
        let _ = guard.take();
    }
}

async fn fetch_cdp_page_ws_url(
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

async fn execute_ws_cdp_batch(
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

fn find_chromium_binary() -> Option<String> {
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

fn should_auto_launch_headless_chromium() -> bool {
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

fn launch_managed_headless_chromium() -> Result<String, String> {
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

async fn resolve_external_ws_transport() -> Result<ExternalWsCdpTransport, String> {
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

fn explicit_external_cdp_url() -> Option<String> {
    std::env::var("KITE_BROWSER_CDP_URL")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn explicit_auto_launch_enabled() -> bool {
    matches!(
        std::env::var("KITE_BROWSER_AUTO_LAUNCH")
            .ok()
            .map(|s| s.trim().to_ascii_lowercase())
            .as_deref(),
        Some("1" | "true" | "yes")
    )
}

async fn resolve_cdp_backend<'a>(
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
async fn call_webview2_in_process_cdp(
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
async fn call_webview2_sequence_on_sta(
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

/// Attaches CDP console & network event listeners once per surface and enables required domains.
#[cfg(windows)]
pub async fn ensure_telemetry_attached(surface_id: &str, webview: &tauri::Webview) -> Result<(), String> {
    if explicit_external_cdp_url().is_some() || explicit_auto_launch_enabled() {
        return enable_external_cdp_domains(surface_id, webview).await;
    }
    use webview2_com::DevToolsProtocolEventReceivedEventHandler;
    use windows::core::{HSTRING, PCWSTR, PWSTR};

    {
        let mut map = telemetry_map().lock().unwrap();
        let entry = map.entry(surface_id.to_string()).or_default();
        if entry.attached {
            return Ok(());
        }
        entry.attached = true;
    }

    let sid_owned = surface_id.to_string();
    let attach_res = webview.with_webview(move |platform_wv| {
        let Ok(core) = (unsafe { platform_wv.controller().CoreWebView2() }) else {
            return;
        };

        let events = [
            "Runtime.consoleAPICalled",
            "Runtime.exceptionThrown",
            "Runtime.bindingCalled",
            "Network.requestWillBeSent",
            "Network.responseReceived",
            "Network.loadingFailed",
            "Page.javascriptDialogOpening",
            "Page.javascriptDialogClosed",
            "Page.domContentEventFired",
            "Page.loadEventFired",
            "Page.navigatedWithinDocument",
        ];

        for evt_name in events {
            let evt_h = HSTRING::from(evt_name);
            let receiver = match unsafe {
                core.GetDevToolsProtocolEventReceiver(PCWSTR::from_raw(evt_h.as_ptr()))
            } {
                Ok(r) => r,
                Err(_) => continue,
            };

            let sid = sid_owned.clone();
            let event_kind = evt_name.to_string();
            let handler = DevToolsProtocolEventReceivedEventHandler::create(Box::new(
                move |_wv, args| {
                    let Some(args) = args else {
                        return Ok(());
                    };
                    let mut raw_pwstr = PWSTR::null();
                    if unsafe { args.ParameterObjectAsJson(&mut raw_pwstr) }.is_err()
                        || raw_pwstr.is_null()
                    {
                        return Ok(());
                    }
                    let json_str = unsafe { raw_pwstr.to_string() }.unwrap_or_default();
                    unsafe {
                        windows::Win32::System::Com::CoTaskMemFree(Some(
                            raw_pwstr.as_ptr() as *const core::ffi::c_void,
                        ));
                    }
                    if let Ok(payload) = serde_json::from_str::<Value>(&json_str) {
                        ingest_cdp_event(&sid, &event_kind, &payload);
                    }
                    Ok(())
                },
            ));

            let mut token: i64 = 0;
            let _ = unsafe { receiver.add_DevToolsProtocolEventReceived(&handler, &mut token) };
        }
    });

    if let Err(err) = attach_res {
        if let Ok(mut map) = telemetry_map().lock() {
            if let Some(entry) = map.get_mut(surface_id) {
                entry.attached = false;
            }
        }
        return Err(format!("Failed to register CDP event receivers: {err}"));
    }

    let _ = call_cdp_sequence_on_sta(
        webview,
        vec![
            ("Runtime.enable", json!({})),
            ("Runtime.addBinding", json!({ "name": "__kiteAgentControl" })),
            ("Runtime.addBinding", json!({ "name": "__kiteElementPicker" })),
            (
                "Network.enable",
                json!({ "maxTotalBufferSize": 4_194_304, "maxResourceBufferSize": 262_144 }),
            ),
            ("Page.enable", json!({})),
            ("Accessibility.enable", json!({})),
            ("DOM.enable", json!({})),
        ],
        3000,
    )
    .await;
    Ok(())
}

#[cfg(not(windows))]
pub async fn ensure_telemetry_attached(
    surface_id: &str,
    webview: &tauri::Webview,
) -> Result<(), String> {
    enable_external_cdp_domains(surface_id, webview).await
}

async fn enable_external_cdp_domains(
    surface_id: &str,
    webview: &tauri::Webview,
) -> Result<(), String> {
    {
        let mut map = telemetry_map().lock().unwrap();
        let entry = map.entry(surface_id.to_string()).or_default();
        if entry.attached {
            return Ok(());
        }
        entry.attached = true;
    }

    if call_cdp_sequence_on_sta(
        webview,
        vec![
            ("Runtime.enable", json!({})),
            ("Runtime.addBinding", json!({ "name": "__kiteAgentControl" })),
            ("Runtime.addBinding", json!({ "name": "__kiteElementPicker" })),
            (
                "Network.enable",
                json!({ "maxTotalBufferSize": 4_194_304, "maxResourceBufferSize": 262_144 }),
            ),
            ("Page.enable", json!({})),
            ("Accessibility.enable", json!({})),
            ("DOM.enable", json!({})),
        ],
        3000,
    )
    .await
    .is_err()
    {
        if let Ok(mut map) = telemetry_map().lock() {
            if let Some(entry) = map.get_mut(surface_id) {
                entry.attached = false;
            }
        }
    }
    Ok(())
}

/// Processes raw CDP console/network events into bounded scrubbed ring buffers, and handles
/// authenticated in-page overlay bindings (`Runtime.bindingCalled`).
pub fn ingest_cdp_event(surface_id: &str, event_name: &str, payload: &Value) {
    match event_name {
        "Page.domContentEventFired" => {
            let nav = nav_wait_state(surface_id);
            nav.dom_content_loaded_seq.fetch_add(1, Ordering::Release);
            nav.notify.notify_waiters();
            return;
        }
        "Page.loadEventFired" => {
            let nav = nav_wait_state(surface_id);
            nav.load_seq.fetch_add(1, Ordering::Release);
            nav.notify.notify_waiters();
            return;
        }
        "Page.navigatedWithinDocument" => {
            let nav = nav_wait_state(surface_id);
            nav.spa_nav_seq.fetch_add(1, Ordering::Release);
            nav.notify.notify_waiters();
            return;
        }
        _ => {}
    }

    if event_name == "Runtime.bindingCalled" {
        let binding_name = payload.get("name").and_then(Value::as_str).unwrap_or("");
        if binding_name == "__kiteAgentControl" {
            let raw_arg = payload.get("payload").and_then(Value::as_str).unwrap_or("");
            let expected = overlay_stop_nonce_map()
                .lock()
                .ok()
                .and_then(|m| m.get(surface_id).cloned());
            if expected
                .as_deref()
                .is_some_and(|nonce| !nonce.is_empty() && raw_arg == format!("stop:{nonce}"))
            {
                let app = browser::cached_app_handle();
                let _ = browser::request_agent_takeover(surface_id, app.as_ref());
            }
        } else if binding_name == "__kiteElementPicker" {
            let raw_arg = payload.get("payload").and_then(Value::as_str).unwrap_or("");
            if let Ok(parsed) = serde_json::from_str::<Value>(raw_arg) {
                let got_nonce = parsed.get("nonce").and_then(Value::as_str).unwrap_or("");
                let expected = picker_nonce_map()
                    .lock()
                    .ok()
                    .and_then(|m| m.get(surface_id).cloned());
                if expected
                    .as_deref()
                    .is_some_and(|nonce| !nonce.is_empty() && got_nonce == nonce)
                {
                    let app = browser::cached_app_handle();
                    let _ = browser::set_surface_design_mode(app.as_ref(), surface_id, false);
                    if parsed.get("action").and_then(Value::as_str) == Some("pick") {
                        if let Some(handle) = app {
                            let safe_payload = sanitize_picked_element_payload(surface_id, &parsed);
                            let _ = handle.emit("browser:element-picked", safe_payload);
                        }
                    }
                }
            }
        }
        return;
    }

    let Ok(mut map) = telemetry_map().lock() else {
        return;
    };
    let state = map.entry(surface_id.to_string()).or_default();
    match event_name {
        "Runtime.consoleAPICalled" => {
            let level = payload
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("log")
                .to_ascii_lowercase();
            let args_text = payload
                .get("args")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|a| {
                            a.get("value")
                                .map(|v| {
                                    if let Some(s) = v.as_str() {
                                        s.to_string()
                                    } else {
                                        v.to_string()
                                    }
                                })
                                .or_else(|| {
                                    a.get("description")
                                        .and_then(Value::as_str)
                                        .map(str::to_string)
                                })
                        })
                        .collect::<Vec<_>>()
                        .join(" ")
                })
                .unwrap_or_default();
            let top_frame = payload
                .get("stackTrace")
                .and_then(|s| s.get("callFrames"))
                .and_then(Value::as_array)
                .and_then(|f| f.first());
            let source = top_frame
                .and_then(|f| f.get("url"))
                .and_then(Value::as_str)
                .map(|u| truncate_chars(u, 256));
            let line = top_frame.and_then(|f| f.get("lineNumber")).and_then(Value::as_u64);
            state.push_console(ConsoleEntry {
                level,
                text: args_text,
                source,
                line,
                timestamp_ms: now_ms(),
            });
        }
        "Runtime.exceptionThrown" => {
            let details = payload.get("exceptionDetails");
            let text = details
                .and_then(|d| {
                    d.get("exception")
                        .and_then(|e| e.get("description"))
                        .and_then(Value::as_str)
                        .or_else(|| d.get("text").and_then(Value::as_str))
                })
                .unwrap_or("Uncaught page exception")
                .to_string();
            let source = details
                .and_then(|d| d.get("url"))
                .and_then(Value::as_str)
                .map(|u| truncate_chars(u, 256));
            let line = details.and_then(|d| d.get("lineNumber")).and_then(Value::as_u64);
            state.push_console(ConsoleEntry {
                level: "exception".to_string(),
                text,
                source,
                line,
                timestamp_ms: now_ms(),
            });
        }
        "Network.requestWillBeSent" => {
            let Some(req_id) = payload.get("requestId").and_then(Value::as_str) else {
                return;
            };
            let req = payload.get("request");
            let url = req
                .and_then(|r| r.get("url"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            if url.starts_with("data:") {
                return;
            }
            let method = req
                .and_then(|r| r.get("method"))
                .and_then(Value::as_str)
                .unwrap_or("GET")
                .to_string();
            let raw_headers = req
                .and_then(|r| r.get("headers"))
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            let resource_type = payload
                .get("type")
                .and_then(Value::as_str)
                .map(str::to_string);
            state.record_network_request(NetworkEntry {
                request_id: req_id.to_string(),
                url: truncate_chars(&scrub_text_secrets(&url), 1024),
                method,
                status: None,
                status_text: None,
                resource_type,
                mime_type: None,
                failed: false,
                error_text: None,
                request_headers: scrub_headers(&raw_headers),
                response_headers: serde_json::Map::new(),
                timestamp_ms: now_ms(),
            });
        }
        "Network.responseReceived" => {
            let Some(req_id) = payload.get("requestId").and_then(Value::as_str) else {
                return;
            };
            let resp = payload.get("response");
            let status = resp
                .and_then(|r| r.get("status"))
                .and_then(Value::as_u64)
                .map(|s| s as u16);
            let status_text = resp
                .and_then(|r| r.get("statusText"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let mime_type = resp
                .and_then(|r| r.get("mimeType"))
                .and_then(Value::as_str)
                .map(str::to_string);
            let headers = resp
                .and_then(|r| r.get("headers"))
                .and_then(Value::as_object)
                .cloned()
                .unwrap_or_default();
            state.finish_network_request(
                req_id,
                status,
                status_text,
                mime_type,
                headers,
                false,
                None,
            );
        }
        "Network.loadingFailed" => {
            let Some(req_id) = payload.get("requestId").and_then(Value::as_str) else {
                return;
            };
            let err_text = payload
                .get("errorText")
                .and_then(Value::as_str)
                .unwrap_or("net::ERR_FAILED")
                .to_string();
            state.finish_network_request(
                req_id,
                None,
                None,
                None,
                serde_json::Map::new(),
                true,
                Some(err_text),
            );
        }
        "Page.javascriptDialogOpening" => {
            let dialog_type = payload
                .get("type")
                .and_then(Value::as_str)
                .unwrap_or("alert")
                .to_string();
            let message = payload
                .get("message")
                .and_then(Value::as_str)
                .map(|m| truncate_chars(&scrub_text_secrets(m), 300))
                .unwrap_or_default();
            let default_prompt = payload
                .get("defaultPrompt")
                .and_then(Value::as_str)
                .map(str::to_string);
            let url = payload
                .get("url")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            state.active_dialog = Some(JsDialogState {
                dialog_type,
                message,
                default_prompt,
                url,
                opened_at_ms: now_ms(),
            });
        }
        "Page.javascriptDialogClosed" => {
            state.active_dialog = None;
        }
        _ => {}
    }
}

fn sanitize_picked_element_payload(surface_id: &str, parsed: &Value) -> Value {
    let url = parsed.get("url").and_then(Value::as_str).unwrap_or("");
    let title = parsed.get("title").and_then(Value::as_str).unwrap_or("");
    let tag = parsed.get("tag").and_then(Value::as_str).unwrap_or("");
    let selector = parsed.get("selector").and_then(Value::as_str).unwrap_or("");
    let text = parsed.get("text").and_then(Value::as_str).unwrap_or("");
    let outer_html = parsed.get("outerHtml").and_then(Value::as_str).unwrap_or("");
    json!({
        "surfaceId": surface_id,
        "url": scrub_text_secrets(url),
        "title": title,
        "tag": tag,
        "selector": selector,
        "text": scrub_text_secrets(text),
        "outerHtml": scrub_text_secrets(outer_html),
        "rect": parsed.get("rect").cloned().unwrap_or(Value::Null),
        "styles": parsed.get("styles").cloned().unwrap_or(Value::Null),
    })
}

fn is_sensitive_storage_key(key: &str) -> bool {
    let lower = key.trim().to_ascii_lowercase();
    lower.contains("token")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("passwd")
        || lower.contains("auth")
        || lower.contains("session")
        || lower.contains("jwt")
        || lower.contains("cookie")
        || lower.contains("csrf")
        || lower.contains("xsrf")
        || lower.contains("api_key")
        || lower.contains("apikey")
        || lower.contains("credential")
}

pub fn redact_storage_entries(entries: &[Value]) -> Vec<Value> {
    entries
        .iter()
        .map(|entry| {
            let key = entry.get("key").and_then(Value::as_str).unwrap_or("");
            let raw_val = entry.get("value").and_then(Value::as_str).unwrap_or("");
            let redacted = is_sensitive_storage_key(key);
            let safe_value = if redacted {
                "[REDACTED]".to_string()
            } else {
                redact_sensitive_browser_text(&scrub_text_secrets(raw_val))
            };
            json!({
                "key": key,
                "value": safe_value,
                "redacted": redacted || safe_value != raw_val,
                "truncated": entry.get("truncated").and_then(Value::as_bool).unwrap_or(false),
            })
        })
        .collect()
}

pub fn build_emulate_media_features(
    color_scheme: Option<&str>,
    reduced_motion: Option<&str>,
) -> Vec<Value> {
    let mut features = Vec::new();
    if let Some(cs) = color_scheme {
        let normalized = cs.trim().to_ascii_lowercase();
        if matches!(normalized.as_str(), "dark" | "light" | "no-preference") {
            features.push(json!({ "name": "prefers-color-scheme", "value": normalized }));
        }
    }
    if let Some(rm) = reduced_motion {
        let normalized = rm.trim().to_ascii_lowercase();
        if matches!(normalized.as_str(), "reduce" | "no-preference") {
            features.push(json!({ "name": "prefers-reduced-motion", "value": normalized }));
        }
    }
    features
}

fn build_tab_host_facts(surface_id: &str, url: &str) -> Value {
    let facts = telemetry_map()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).map(|st| st.to_host_facts(surface_id)))
        .unwrap_or_default();
    let mut receipt = build_host_facts_receipt(surface_id, url, &facts);
    if let Some(obj) = receipt.as_object_mut() {
        if let Some(nav_err) = browser::surface_navigation_error(surface_id) {
            obj.insert("navigationError".to_string(), json!(nav_err));
        }
        let popups = browser::surface_spawned_popups(surface_id);
        if !popups.is_empty() {
            obj.insert("spawnedPopups".to_string(), json!(popups));
        }
    }
    receipt
}

fn record_tab_visited_origin(surface_id: &str, url: &str) {
    if let Ok(mut map) = telemetry_map().lock() {
        map.entry(surface_id.to_string())
            .or_default()
            .record_visited_origin(url);
    }
}

fn record_tab_blocked_origin(surface_id: &str, origin_or_rule: &str) {
    if let Ok(mut map) = telemetry_map().lock() {
        map.entry(surface_id.to_string())
            .or_default()
            .record_blocked_origin(origin_or_rule);
    }
}

async fn auto_dismiss_dialog_if_present(webview: &tauri::Webview, surface_id: &str) {
    let active = telemetry_map()
        .lock()
        .ok()
        .and_then(|m| m.get(surface_id).and_then(|s| s.active_dialog.clone()));
    if let Some(dlg) = active {
        let _ = call_cdp(
            webview,
            "Page.handleJavaScriptDialog",
            json!({ "accept": false }),
            2000,
        )
        .await;
        if let Ok(mut map) = telemetry_map().lock() {
            if let Some(st) = map.get_mut(surface_id) {
                st.active_dialog = None;
                st.last_auto_dismissed_dialog =
                    Some(format!("{}: {}", dlg.dialog_type, dlg.message));
            }
        }
    }
}

// ============================================================================
// Accessibility Tree Normalization & Compact @eN Ref Indexing
// ============================================================================

fn is_interactive_role(role: &str) -> bool {
    matches!(
        role.to_ascii_lowercase().as_str(),
        "button"
            | "link"
            | "textbox"
            | "searchbox"
            | "combobox"
            | "listbox"
            | "option"
            | "checkbox"
            | "radio"
            | "switch"
            | "slider"
            | "spinbutton"
            | "tab"
            | "menuitem"
            | "menuitemcheckbox"
            | "menuitemradio"
            | "treeitem"
    )
}

fn is_landmark_role(role: &str) -> bool {
    matches!(
        role.to_ascii_lowercase().as_str(),
        "banner"
            | "navigation"
            | "main"
            | "contentinfo"
            | "complementary"
            | "form"
            | "search"
            | "region"
            | "dialog"
            | "alertdialog"
    )
}

fn is_interesting_role(role: &str) -> bool {
    let lower = role.to_ascii_lowercase();
    is_interactive_role(&lower)
        || is_landmark_role(&lower)
        || matches!(
            lower.as_str(),
            "heading"
                | "status"
                | "alert"
                | "progressbar"
                | "table"
                | "row"
                | "cell"
                | "columnheader"
                | "img"
                | "article"
                | "list"
                | "listitem"
                | "rootwebarea"
        )
}

/// Converts a raw CDP `Accessibility.getFullAXTree` JSON payload into canonical `AxNode`s,
/// compact interactive `@eN` refs, and a clean indented ARIA snapshot string.
pub fn parse_cdp_ax_tree(
    raw_cdp_result: &Value,
    url: &str,
    title: &str,
    interactive_only: bool,
) -> (Vec<AxNode>, AxSnapshotIndex, String) {
    let raw_nodes = raw_cdp_result
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut by_id: HashMap<String, &Value> = HashMap::with_capacity(raw_nodes.len());
    for n in &raw_nodes {
        if let Some(id) = n.get("nodeId").and_then(Value::as_str) {
            by_id.insert(id.to_string(), n);
        }
    }

    let mut ax_nodes: Vec<AxNode> = Vec::new();
    let mut refs_map: HashMap<String, IndexedAxRef> = HashMap::new();
    let mut lines: Vec<String> = Vec::new();
    let mut ref_counter: usize = 0;
    let mut sibling_counts: HashMap<(String, String, String), usize> = HashMap::new();
    let mut landmark_set: HashSet<String> = HashSet::new();
    let mut visited: HashSet<String> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        node_id: &str,
        depth: usize,
        active_landmark: Option<&str>,
        by_id: &HashMap<String, &Value>,
        interactive_only: bool,
        visited: &mut HashSet<String>,
        sibling_counts: &mut HashMap<(String, String, String), usize>,
        landmark_set: &mut HashSet<String>,
        ref_counter: &mut usize,
        ax_nodes: &mut Vec<AxNode>,
        refs_map: &mut HashMap<String, IndexedAxRef>,
        lines: &mut Vec<String>,
    ) {
        if depth > 40 || !visited.insert(node_id.to_string()) {
            return;
        }
        let Some(node) = by_id.get(node_id) else {
            return;
        };
        let ignored = node.get("ignored").and_then(Value::as_bool).unwrap_or(false);
        let role = node
            .get("role")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let role_lower = role.to_ascii_lowercase();
        let name_raw = node
            .get("name")
            .and_then(|n| n.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let name = redact_sensitive_browser_text(&name_raw);

        let value_raw = node
            .get("value")
            .and_then(|v| v.get("value"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut disabled = false;
        let mut checked: Option<bool> = None;
        let mut expanded: Option<bool> = None;
        let mut is_password = false;

        if let Some(props) = node.get("properties").and_then(Value::as_array) {
            for prop in props {
                let pname = prop.get("name").and_then(Value::as_str).unwrap_or("");
                let pval = prop.get("value").and_then(|v| v.get("value"));
                match pname {
                    "disabled" => disabled = pval.and_then(Value::as_bool).unwrap_or(false),
                    "checked" => {
                        checked = pval.and_then(|v| {
                            v.as_bool()
                                .or_else(|| v.as_str().map(|s| s == "true"))
                        });
                    }
                    "expanded" => expanded = pval.and_then(Value::as_bool),
                    "inputType" => {
                        if pval
                            .and_then(Value::as_str)
                            .is_some_and(|t| t.eq_ignore_ascii_case("password"))
                        {
                            is_password = true;
                        }
                    }
                    _ => {}
                }
            }
        }

        let value = if is_password {
            Some("[REDACTED]".to_string())
        } else {
            value_raw.map(|v| redact_sensitive_browser_text(&v))
        };

        let next_landmark_owned: Option<String> = if is_landmark_role(&role_lower) {
            landmark_set.insert(role_lower.clone());
            Some(role_lower.clone())
        } else {
            active_landmark.map(str::to_string)
        };
        let next_landmark = next_landmark_owned.as_deref();

        let interactive = !ignored && is_interactive_role(&role_lower);
        let interesting = !ignored
            && is_interesting_role(&role_lower)
            && (!role_lower.is_empty())
            && (interactive
                || is_landmark_role(&role_lower)
                || !name.is_empty()
                || value.is_some());

        let emit_node = if interactive_only {
            interactive || is_landmark_role(&role_lower)
        } else {
            interesting
        };

        if emit_node && role_lower != "rootwebarea" {
            let frame_id = node
                .get("frameId")
                .and_then(Value::as_str)
                .unwrap_or("top")
                .to_string();
            let counter_key = (
                next_landmark.unwrap_or("root").to_string(),
                role_lower.clone(),
                name.clone(),
            );
            let ord = sibling_counts.entry(counter_key).or_insert(0);
            let sibling_ordinal = *ord;
            *ord += 1;

            let stable_key = AxNode::compute_stable_key(
                &frame_id,
                next_landmark,
                &role_lower,
                &name,
                sibling_ordinal,
            );
            let ref_id = if interactive || is_landmark_role(&role_lower) {
                *ref_counter += 1;
                Some(format!("e{}", *ref_counter))
            } else {
                None
            };

            let backend_dom_node_id = node.get("backendDOMNodeId").and_then(Value::as_i64);

            if let Some(ref rid) = ref_id {
                refs_map.insert(
                    rid.clone(),
                    IndexedAxRef {
                        ref_id: rid.clone(),
                        backend_dom_node_id,
                        role: role_lower.clone(),
                        name: name.clone(),
                        landmark: next_landmark.map(str::to_string),
                        value: value.clone(),
                        stable_key: stable_key.clone(),
                        interactive,
                        disabled,
                        in_viewport: true,
                        css_fallback: None,
                        rect: None,
                    },
                );
            }

            let indent = "  ".repeat(depth.min(8));
            let mut line = format!("{indent}- {role_lower}");
            if !name.is_empty() {
                line.push_str(&format!(" \"{}\"", truncate_chars(&name, 120)));
            }
            if let Some(ref rid) = ref_id {
                line.push_str(&format!(" [ref={rid}]"));
            }
            if let Some(ref val) = value {
                line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
            }
            if disabled {
                line.push_str(" [disabled]");
            }
            if let Some(c) = checked {
                line.push_str(if c { " [checked]" } else { " [unchecked]" });
            }
            if let Some(e) = expanded {
                line.push_str(if e { " [expanded]" } else { " [collapsed]" });
            }
            lines.push(line);

            ax_nodes.push(AxNode {
                ref_id,
                role: role_lower,
                name,
                value,
                landmark: next_landmark.map(str::to_string),
                frame_id,
                depth,
                sibling_ordinal,
                interactive,
                disabled,
                checked,
                expanded,
                stable_key,
            });
        }

        if let Some(children) = node.get("childIds").and_then(Value::as_array) {
            for cid in children.iter().filter_map(Value::as_str) {
                walk(
                    cid,
                    if emit_node { depth + 1 } else { depth },
                    next_landmark,
                    by_id,
                    interactive_only,
                    visited,
                    sibling_counts,
                    landmark_set,
                    ref_counter,
                    ax_nodes,
                    refs_map,
                    lines,
                );
            }
        }
    }

    if let Some(root_id) = raw_nodes
        .first()
        .and_then(|n| n.get("nodeId"))
        .and_then(Value::as_str)
    {
        walk(
            root_id,
            0,
            None,
            &by_id,
            interactive_only,
            &mut visited,
            &mut sibling_counts,
            &mut landmark_set,
            &mut ref_counter,
            &mut ax_nodes,
            &mut refs_map,
            &mut lines,
        );
    }

    let (_, structure_hash) = kite_ctx::browser_cache::compute_ax_hashes(&ax_nodes);
    let mut landmark_keys: Vec<String> = landmark_set.into_iter().collect();
    landmark_keys.sort();

    let header = if title.trim().is_empty() {
        format!("RootWebArea \"{url}\"")
    } else {
        format!("RootWebArea \"{}\" ({url})", truncate_chars(title, 120))
    };
    let mut full_text = String::with_capacity(header.len() + lines.len() * 48);
    full_text.push_str(&header);
    for l in &lines {
        full_text.push('\n');
        full_text.push_str(l);
    }

    let index = AxSnapshotIndex {
        url: url.to_string(),
        title: title.to_string(),
        structure_hash,
        landmark_keys,
        refs: refs_map,
        nodes: ax_nodes.clone(),
    };

    (ax_nodes, index, full_text)
}

/// Applies visibility/occlusion culling and appends discovered non-ARIA clickable widgets,
/// re-assigning clean `@e1..@eN` refs and rebuilding the indented ARIA text + `AxSnapshotIndex`.
pub fn finalize_ax_with_dom_geometry(
    ax_nodes: Vec<AxNode>,
    prior_index: &AxSnapshotIndex,
    rects: &[DomInteractiveRect],
) -> (Vec<AxNode>, AxSnapshotIndex, String) {
    let (mut kept_nodes, rect_by_stable_key, extra_non_aria) =
        reconcile_ax_with_dom_geometry(ax_nodes, rects);

    let backend_by_stable: HashMap<String, Option<i64>> = prior_index
        .refs
        .values()
        .map(|r| (r.stable_key.clone(), r.backend_dom_node_id))
        .collect();

    let mut refs_map: HashMap<String, IndexedAxRef> = HashMap::new();
    let mut lines: Vec<String> = Vec::with_capacity(kept_nodes.len() + extra_non_aria.len());
    let mut ref_counter: usize = 0;

    for node in &mut kept_nodes {
        let dom_rect = rect_by_stable_key.get(&node.stable_key);
        let assign_ref = node.interactive || is_landmark_role(&node.role);
        node.ref_id = if assign_ref {
            ref_counter += 1;
            Some(format!("e{ref_counter}"))
        } else {
            None
        };

        if let Some(ref rid) = node.ref_id {
            let backend_dom_node_id = backend_by_stable
                .get(&node.stable_key)
                .copied()
                .flatten();
            refs_map.insert(
                rid.clone(),
                IndexedAxRef {
                    ref_id: rid.clone(),
                    backend_dom_node_id,
                    role: node.role.clone(),
                    name: node.name.clone(),
                    landmark: node.landmark.clone(),
                    value: node.value.clone(),
                    stable_key: node.stable_key.clone(),
                    interactive: node.interactive,
                    disabled: node.disabled,
                    in_viewport: dom_rect.map(|r| r.in_viewport).unwrap_or(true),
                    css_fallback: dom_rect.map(|r| r.css_selector.clone()),
                    rect: dom_rect.map(|r| (r.x, r.y, r.width, r.height)),
                },
            );
        }

        let indent = "  ".repeat(node.depth.min(8));
        let mut line = format!("{indent}- {}", node.role);
        if !node.name.is_empty() {
            line.push_str(&format!(" \"{}\"", truncate_chars(&node.name, 120)));
        }
        if let Some(ref rid) = node.ref_id {
            line.push_str(&format!(" [ref={rid}]"));
        }
        if let Some(ref val) = node.value {
            line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
        }
        if node.disabled {
            line.push_str(" [disabled]");
        }
        if let Some(c) = node.checked {
            line.push_str(if c { " [checked]" } else { " [unchecked]" });
        }
        if let Some(e) = node.expanded {
            line.push_str(if e { " [expanded]" } else { " [collapsed]" });
        }
        lines.push(line);
    }

    for (ord, extra) in extra_non_aria.into_iter().enumerate() {
        ref_counter += 1;
        let rid = format!("e{ref_counter}");
        let clean_name = redact_sensitive_browser_text(&extra.name);
        let lm = extra.landmark.clone();
        let stable_key = AxNode::compute_stable_key(
            "top",
            lm.as_deref(),
            &extra.role,
            &clean_name,
            ord,
        );
        refs_map.insert(
            rid.clone(),
            IndexedAxRef {
                ref_id: rid.clone(),
                backend_dom_node_id: None,
                role: extra.role.clone(),
                name: clean_name.clone(),
                landmark: lm.clone(),
                value: None,
                stable_key: stable_key.clone(),
                interactive: true,
                disabled: false,
                in_viewport: extra.in_viewport,
                css_fallback: Some(extra.css_selector.clone()),
                rect: Some((extra.x, extra.y, extra.width, extra.height)),
            },
        );
        lines.push(format!(
            "  - {} \"{}\" [ref={rid}]",
            extra.role,
            truncate_chars(&clean_name, 120)
        ));
        kept_nodes.push(AxNode {
            ref_id: Some(rid),
            role: extra.role,
            name: clean_name,
            value: None,
            landmark: lm,
            frame_id: "top".to_string(),
            depth: 1,
            sibling_ordinal: ord,
            interactive: true,
            disabled: false,
            checked: None,
            expanded: None,
            stable_key,
        });
    }

    let (_, structure_hash) = kite_ctx::browser_cache::compute_ax_hashes(&kept_nodes);
    let header = if prior_index.title.trim().is_empty() {
        format!("RootWebArea \"{}\"", prior_index.url)
    } else {
        format!(
            "RootWebArea \"{}\" ({})",
            truncate_chars(&prior_index.title, 120),
            prior_index.url
        )
    };
    let mut full_text = String::with_capacity(header.len() + lines.len() * 48);
    full_text.push_str(&header);
    for l in &lines {
        full_text.push('\n');
        full_text.push_str(l);
    }

    let index = AxSnapshotIndex {
        url: prior_index.url.clone(),
        title: prior_index.title.clone(),
        structure_hash,
        landmark_keys: prior_index.landmark_keys.clone(),
        refs: refs_map,
        nodes: kept_nodes.clone(),
    };

    (kept_nodes, index, full_text)
}

/// Resolves a `@eN` ref, role+name, or locator spec against an `AxSnapshotIndex`.
pub fn resolve_locator_in_index<'a>(
    index: &'a AxSnapshotIndex,
    ref_or_selector: Option<&str>,
    locator: Option<&LocatorSpec>,
) -> Option<&'a IndexedAxRef> {
    if let Some(raw) = ref_or_selector {
        let cleaned = raw
            .trim()
            .trim_start_matches('@')
            .trim_start_matches("ref=");
        if let Some(found) = index.refs.get(cleaned) {
            return Some(found);
        }
    }
    if let Some(loc) = locator {
        if let Some(ref sk) = loc.stable_key {
            if let Some(found) = index.refs.values().find(|r| r.stable_key == *sk) {
                return Some(found);
            }
        }
        let target_role = loc.role.trim().to_ascii_lowercase();
        let target_name = loc.name.trim().to_ascii_lowercase();
        if let Some(found) = index.refs.values().find(|r| {
            r.role.eq_ignore_ascii_case(&target_role)
                && r.name.trim().to_ascii_lowercase() == target_name
                && loc
                    .landmark
                    .as_deref()
                    .is_none_or(|lm| r.landmark.as_deref() == Some(lm))
        }) {
            return Some(found);
        }
        if !target_name.is_empty() {
            if let Some(found) = index.refs.values().find(|r| {
                r.role.eq_ignore_ascii_case(&target_role)
                    && r.name.to_ascii_lowercase().contains(&target_name)
            }) {
                return Some(found);
            }
        }
    }
    None
}

// ============================================================================
// Live WebView2 CDP Operations (Snapshot, Emulation, Screenshot, Act, Batch)
// ============================================================================

pub async fn set_viewport_emulation(
    webview: &tauri::Webview,
    width: u32,
    height: u32,
    mobile: bool,
) -> Result<(), String> {
    call_cdp(
        webview,
        "Emulation.setDeviceMetricsOverride",
        json!({
            "width": width.clamp(320, 3840),
            "height": height.clamp(320, 2160),
            "deviceScaleFactor": 0,
            "mobile": mobile,
        }),
        4000,
    )
    .await
    .map(|_| ())
}

async fn await_policy_approval(
    app: Option<&tauri::AppHandle>,
    kind: ApprovalKind,
    url: &str,
    rule_hint: &str,
    reason: &str,
    surface_id: Option<&str>,
    thread_id: Option<&str>,
    request: &Value,
) -> Result<(), Value> {
    if is_session_approved(kind, rule_hint) {
        return Ok(());
    }

    let wait_for_approval = request
        .get("waitForApproval")
        .or_else(|| request.get("wait_for_approval"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let (meta, rx) = enqueue_approval(kind, url, rule_hint, reason, surface_id, thread_id);
    if let Some(app_handle) = app {
        let _ = tauri::Emitter::emit(app_handle, "browser:approval-requested", &meta);
    }

    if app.is_none() || !wait_for_approval {
        if app.is_none() {
            cancel_pending_approval(&meta.id);
        }
        return Err(json!({
            "ok": false,
            "requiresApproval": true,
            "decision": "ask",
            "approvalId": meta.id,
            "kind": kind,
            "reason": reason,
            "ruleHint": rule_hint
        }));
    }

    let timeout_ms = request
        .get("approvalTimeoutMs")
        .or_else(|| request.get("approval_timeout_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(120_000)
        .clamp(100, 300_000);

    match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
        Ok(Ok(ApprovalResolution::AllowOnce)) | Ok(Ok(ApprovalResolution::AllowDomain)) => Ok(()),
        Ok(Ok(ApprovalResolution::Deny)) => Err(json!({
            "ok": false,
            "blocked": true,
            "decision": "deny",
            "reason": format!("User denied browser action on {rule_hint}")
        })),
        Ok(Err(_)) | Err(_) => {
            cancel_pending_approval(&meta.id);
            Err(json!({
                "ok": false,
                "requiresApproval": true,
                "timedOut": true,
                "decision": "ask",
                "approvalId": meta.id,
                "reason": reason,
                "ruleHint": rule_hint
            }))
        }
    }
}

pub async fn wait_for_navigation_ready(
    webview: &tauri::Webview,
    surface_id: &str,
    target_url: &str,
    wait_until: &str,
    timeout_ms: u64,
) -> bool {
    let mode = wait_until.trim().to_ascii_lowercase();
    if mode == "none" {
        return true;
    }
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.clamp(200, 30_000));
    let target_is_blank = target_url.trim().eq_ignore_ascii_case("about:blank");
    let nav_state = nav_wait_state(surface_id);
    let mut idle_since: Option<Instant> = None;

    while Instant::now() < deadline {
        if browser::is_agent_takeover_requested(surface_id) {
            return false;
        }
        // Arm the Notify future BEFORE checking document.readyState so no CDP event is missed.
        let notified = nav_state.notify.notified();
        tokio::pin!(notified);

        let eval = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({
                "expression": "JSON.stringify({ ready: document.readyState || '', href: location.href || '' })",
                "returnByValue": true
            }),
            2000,
        )
        .await;
        let mut waiting_network_idle = false;
        if let Ok(val) = eval {
            if let Some(raw) = val
                .get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_str)
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                    let ready = parsed
                        .get("ready")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let href = parsed
                        .get("href")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let loading_flag = browser::surface_loading_state(surface_id)
                        .map(|(loading, _, _)| loading)
                        .unwrap_or(false);
                    let url_ready = target_is_blank || (!href.is_empty() && href != "about:blank");
                    if url_ready {
                        if mode == "domcontentloaded"
                            && (ready == "interactive" || ready == "complete")
                        {
                            return true;
                        }
                        let doc_loaded = ready == "complete" && !loading_flag;
                        if doc_loaded && mode != "networkidle" {
                            return true;
                        }
                        if doc_loaded && mode == "networkidle" {
                            let inflight_empty = telemetry_map()
                                .lock()
                                .ok()
                                .and_then(|m| m.get(surface_id).map(|st| st.in_flight.is_empty()))
                                .unwrap_or(true);
                            if inflight_empty {
                                let start = idle_since.get_or_insert_with(Instant::now);
                                if start.elapsed() >= Duration::from_millis(350) {
                                    return true;
                                }
                                waiting_network_idle = true;
                            } else {
                                idle_since = None;
                            }
                        }
                    }
                }
            }
        }

        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        if waiting_network_idle {
            let step = remaining.min(Duration::from_millis(120));
            tokio::time::sleep(step).await;
        } else {
            let step = remaining.min(Duration::from_millis(1500));
            let _ = tokio::time::timeout(step, notified).await;
        }
    }
    false
}

async fn read_page_meta(webview: &tauri::Webview) -> (String, String) {
    let eval = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({
            "expression": "JSON.stringify({ url: location.href, title: document.title || '' })",
            "returnByValue": true
        }),
        3000,
    )
    .await;
    if let Ok(val) = eval {
        if let Some(raw) = val
            .get("result")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                let url = parsed
                    .get("url")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let title = parsed
                    .get("title")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                return (url, title);
            }
        }
    }
    (String::new(), String::new())
}

async fn resolve_target_box(
    webview: &tauri::Webview,
    surface_id: &str,
    step: &Value,
    prefix: &str,
) -> Result<(f64, f64, Option<(f64, f64, f64, f64)>), String> {
    resolve_target_box_with_options(webview, surface_id, step, prefix, true).await
}

async fn resolve_target_box_with_options(
    webview: &tauri::Webview,
    surface_id: &str,
    step: &Value,
    prefix: &str,
    require_enabled: bool,
) -> Result<(f64, f64, Option<(f64, f64, f64, f64)>), String> {
    let x_key = if prefix.is_empty() { "x".to_string() } else { format!("{prefix}X") };
    let y_key = if prefix.is_empty() { "y".to_string() } else { format!("{prefix}Y") };
    if let (Some(x), Some(y)) = (
        step.get(&x_key).and_then(Value::as_f64),
        step.get(&y_key).and_then(Value::as_f64),
    ) {
        return Ok((x, y, None));
    }

    let ref_key = if prefix.is_empty() { "ref".to_string() } else { format!("{prefix}Ref") };
    let ref_id_key = if prefix.is_empty() { "refId".to_string() } else { format!("{prefix}RefId") };
    let sel_key = if prefix.is_empty() { "selector".to_string() } else { format!("{prefix}Selector") };

    let ref_str = step
        .get(&ref_key)
        .or_else(|| step.get(&ref_id_key))
        .and_then(Value::as_str);
    let locator: Option<LocatorSpec> = if prefix.is_empty() {
        step.get("locator")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
    } else {
        None
    };

    let (backend_node_id, ref_css_fallback, ref_rect) = {
        let map = ax_index_map().lock().unwrap();
        map.get(surface_id)
            .and_then(|idx| resolve_locator_in_index(idx, ref_str, locator.as_ref()))
            .map(|r| (r.backend_dom_node_id, r.css_fallback.clone(), r.rect))
            .unwrap_or((None, None, None))
    };

    let selector = step
        .get(&sel_key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .or(ref_css_fallback)
        .or_else(|| locator.as_ref().and_then(|l| l.css_fallback.clone()));

    if let Some(ref sel) = selector {
        let expr = build_fused_actionability_and_box_script(sel, require_enabled, true);
        let res = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            4000,
        )
        .await?;
        let val = res.get("result").and_then(|r| r.get("value")).unwrap_or(&Value::Null);
        let actionability = parse_actionability_result(val);
        if actionability.ok {
            let rbox = if actionability.width > 0.0 && actionability.height > 0.0 {
                Some((
                    actionability.x - actionability.width / 2.0,
                    actionability.y - actionability.height / 2.0,
                    actionability.width,
                    actionability.height,
                ))
            } else {
                ref_rect
            };
            return Ok((actionability.x, actionability.y, rbox));
        }
        match actionability.reason.as_deref() {
            Some("obscured_by") => {
                return Err(format!(
                    "obscured_by: target at ({:.0}, {:.0}) is obscured by {}",
                    actionability.x,
                    actionability.y,
                    actionability.obscured_by.as_deref().unwrap_or("unknown")
                ));
            }
            Some("element_disabled") => {
                return Err("element_disabled: target element is disabled".to_string());
            }
            Some("not_visible") => {
                return Err("not_visible: target element is not visible".to_string());
            }
            _ => {
                if backend_node_id.is_none() {
                    return Err(format!("Element not found for selector `{sel}`"));
                }
            }
        }
    }

    if let Some(backend_id) = backend_node_id {
        if let Ok(seq) = call_cdp_sequence_on_sta(
            webview,
            vec![
                ("DOM.scrollIntoViewIfNeeded", json!({ "backendNodeId": backend_id })),
                ("DOM.getBoxModel", json!({ "backendNodeId": backend_id })),
            ],
            3000,
        )
        .await
        {
            if let Some(Ok(box_res)) = seq.get(1) {
                if let Some(quad) = box_res
                    .get("model")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_array)
                {
                    if quad.len() >= 8 {
                        let x0 = quad[0].as_f64().unwrap_or(0.0);
                        let y0 = quad[1].as_f64().unwrap_or(0.0);
                        let x2 = quad[4].as_f64().unwrap_or(x0);
                        let y2 = quad[5].as_f64().unwrap_or(y0);
                        let w = (x2 - x0).abs();
                        let h = (y2 - y0).abs();
                        return Ok(((x0 + x2) / 2.0, (y0 + y2) / 2.0, Some((x0, y0, w, h))));
                    }
                }
            }
        }
    }

    if let Some((rx, ry, rw, rh)) = ref_rect {
        if rw > 0.0 && rh > 0.0 {
            return Ok((rx + rw / 2.0, ry + rh / 2.0, Some((rx, ry, rw, rh))));
        }
    }

    Err("Target element not resolved: provide `ref`, `selector`, `locator`, or `(x, y)` coordinates.".to_string())
}

async fn resolve_center_point(
    webview: &tauri::Webview,
    surface_id: &str,
    step: &Value,
) -> Result<(f64, f64), String> {
    let (x, y, _) = resolve_target_box(webview, surface_id, step, "").await?;
    Ok((x, y))
}

async fn dispatch_mouse_click_button(
    webview: &tauri::Webview,
    x: f64,
    y: f64,
    button: &str,
    click_count: u32,
) -> Result<(), String> {
    let results = call_cdp_sequence_on_sta(
        webview,
        vec![
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseMoved", "x": x, "y": y }),
            ),
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mousePressed", "x": x, "y": y, "button": button, "clickCount": click_count }),
            ),
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseReleased", "x": x, "y": y, "button": button, "clickCount": click_count }),
            ),
        ],
        3000,
    )
    .await?;
    for res in results {
        res?;
    }
    Ok(())
}

async fn dispatch_mouse_click(webview: &tauri::Webview, x: f64, y: f64, click_count: u32) -> Result<(), String> {
    dispatch_mouse_click_button(webview, x, y, "left", click_count).await
}

async fn dispatch_key_press(webview: &tauri::Webview, key: &str) -> Result<(), String> {
    let combo = parse_key_combo(key);
    call_cdp(
        webview,
        "Input.dispatchKeyEvent",
        json!({
            "type": "keyDown",
            "key": combo.key,
            "code": combo.code,
            "windowsVirtualKeyCode": combo.windows_virtual_key_code,
            "modifiers": combo.modifiers
        }),
        3000,
    )
    .await?;
    call_cdp(
        webview,
        "Input.dispatchKeyEvent",
        json!({
            "type": "keyUp",
            "key": combo.key,
            "code": combo.code,
            "windowsVirtualKeyCode": combo.windows_virtual_key_code,
            "modifiers": combo.modifiers
        }),
        3000,
    )
    .await?;
    Ok(())
}

async fn fetch_merged_ax_tree(
    webview: &tauri::Webview,
    top_origin: &str,
    allow_cross_origin_iframes: bool,
) -> Result<Value, String> {
    let mut raw_ax = call_cdp(
        webview,
        "Accessibility.getFullAXTree",
        json!({ "depth": 18 }),
        DEFAULT_CDP_TIMEOUT_MS,
    )
    .await?;

    let Ok(frame_tree) = call_cdp(webview, "Page.getFrameTree", json!({}), 3000).await else {
        return Ok(raw_ax);
    };

    let mut child_frames: Vec<(String, String)> = Vec::new();
    fn collect_child_frames(node: &Value, is_root: bool, out: &mut Vec<(String, String)>) {
        if !is_root {
            if let Some(frame) = node.get("frame") {
                if let (Some(fid), Some(furl)) = (
                    frame.get("id").and_then(Value::as_str),
                    frame.get("url").and_then(Value::as_str),
                ) {
                    if !fid.is_empty() && !furl.starts_with("about:") {
                        out.push((fid.to_string(), furl.to_string()));
                    }
                }
            }
        }
        if let Some(children) = node.get("childFrames").and_then(Value::as_array) {
            for child in children {
                if out.len() >= 8 {
                    break;
                }
                collect_child_frames(child, false, out);
            }
        }
    }
    if let Some(ft) = frame_tree.get("frameTree") {
        collect_child_frames(ft, true, &mut child_frames);
    }
    if child_frames.is_empty() {
        return Ok(raw_ax);
    }

    let mut merged_nodes = raw_ax
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut extra_root_children: Vec<Value> = Vec::new();

    for (idx, (fid, furl)) in child_frames.into_iter().enumerate() {
        let same_origin = extract_origin(&furl) == top_origin;
        if !same_origin && !allow_cross_origin_iframes {
            continue;
        }
        let Ok(child_ax) = call_cdp(
            webview,
            "Accessibility.getFullAXTree",
            json!({ "frameId": fid, "depth": 14 }),
            3500,
        )
        .await
        else {
            continue;
        };
        let Some(nodes) = child_ax.get("nodes").and_then(Value::as_array) else {
            continue;
        };
        let prefix = format!("f{idx}:");
        for (nidx, node) in nodes.iter().enumerate() {
            let mut cloned = node.clone();
            if let Some(obj) = cloned.as_object_mut() {
                let nid = obj
                    .get("nodeId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let new_nid = format!("{prefix}{nid}");
                if nidx == 0 {
                    extra_root_children.push(json!(new_nid.clone()));
                }
                obj.insert("nodeId".to_string(), json!(new_nid));
                obj.insert("frameId".to_string(), json!(fid.clone()));
                if let Some(cids) = obj.get("childIds").and_then(Value::as_array) {
                    let mapped_cids: Vec<Value> = cids
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|c| json!(format!("{prefix}{c}")))
                        .collect();
                    obj.insert("childIds".to_string(), Value::Array(mapped_cids));
                }
            }
            merged_nodes.push(cloned);
        }
    }

    if !extra_root_children.is_empty() {
        if let Some(root_obj) = merged_nodes.first_mut().and_then(Value::as_object_mut) {
            let mut cids = root_obj
                .get("childIds")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            cids.extend(extra_root_children);
            root_obj.insert("childIds".to_string(), Value::Array(cids));
        }
    }
    raw_ax["nodes"] = Value::Array(merged_nodes);
    Ok(raw_ax)
}

async fn scan_dom_interactive_geometry(webview: &tauri::Webview) -> Vec<DomInteractiveRect> {
    let Ok(eval) = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({
            "expression": SCAN_INTERACTIVE_GEOMETRY_JS,
            "returnByValue": true
        }),
        4000,
    )
    .await
    else {
        return Vec::new();
    };
    let Some(raw) = eval
        .get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
    else {
        return Vec::new();
    };
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("elements").cloned())
        .and_then(|elems| serde_json::from_value::<Vec<DomInteractiveRect>>(elems).ok())
        .unwrap_or_default()
}

fn format_ax_node_compact_line(n: &AxNode) -> String {
    let indent = "  ".repeat(n.depth.min(8));
    let mut line = format!("{indent}- {}", n.role);
    if !n.name.is_empty() {
        line.push_str(&format!(" \"{}\"", truncate_chars(&n.name, 120)));
    }
    if let Some(ref rid) = n.ref_id {
        line.push_str(&format!(" [ref={rid}]"));
    }
    if let Some(ref val) = n.value {
        if !val.is_empty() {
            line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
        }
    }
    if n.disabled {
        line.push_str(" [disabled]");
    }
    if let Some(c) = n.checked {
        line.push_str(if c { " [checked]" } else { " [unchecked]" });
    }
    if let Some(e) = n.expanded {
        line.push_str(if e { " [expanded]" } else { " [collapsed]" });
    }
    line
}

fn filter_snapshot_nodes(
    nodes: &[AxNode],
    index: &AxSnapshotIndex,
    opts: &SnapshotFilterOptions,
) -> (Vec<AxNode>, usize) {
    let mut selected: Vec<AxNode> = nodes.to_vec();

    if let Some(ref raw_scope) = opts.scope {
        let trimmed = raw_scope.trim();
        let ref_candidate = trimmed.trim_start_matches('@').trim_start_matches("ref=");
        if ref_candidate.starts_with('e') && ref_candidate[1..].chars().all(|c| c.is_ascii_digit()) {
            if let Some(pos) = selected
                .iter()
                .position(|n| n.ref_id.as_deref() == Some(ref_candidate))
            {
                let base_depth = selected[pos].depth;
                let mut scoped = vec![selected[pos].clone()];
                for node in &selected[pos + 1..] {
                    if node.depth <= base_depth {
                        break;
                    }
                    scoped.push(node.clone());
                }
                selected = scoped;
            }
        } else {
            let scope_lc = trimmed.to_ascii_lowercase();
            let mut scoped = Vec::new();
            let mut in_role_subtree_depth: Option<usize> = None;
            for node in &selected {
                let role_lc = node.role.to_ascii_lowercase();
                let lm_matches = node
                    .landmark
                    .as_deref()
                    .is_some_and(|lm| lm.eq_ignore_ascii_case(&scope_lc));
                if let Some(d) = in_role_subtree_depth {
                    if node.depth > d {
                        scoped.push(node.clone());
                        continue;
                    }
                    in_role_subtree_depth = None;
                }
                if role_lc == scope_lc {
                    in_role_subtree_depth = Some(node.depth);
                    scoped.push(node.clone());
                } else if lm_matches {
                    scoped.push(node.clone());
                }
            }
            if !scoped.is_empty() {
                selected = scoped;
            }
        }
    }

    if opts.viewport_only {
        selected.retain(|n| {
            if let Some(ref rid) = n.ref_id {
                if let Some(ir) = index.refs.get(rid) {
                    return ir.in_viewport || is_landmark_role(&n.role);
                }
            }
            !n.interactive
                && (is_landmark_role(&n.role)
                    || matches!(
                        n.role.to_ascii_lowercase().as_str(),
                        "heading" | "alert" | "status"
                    ))
        });
    }

    if let Some(ref q) = opts.query {
        let q_lc = q.to_ascii_lowercase();
        selected.retain(|n| {
            n.name.to_ascii_lowercase().contains(&q_lc)
                || n.value
                    .as_deref()
                    .is_some_and(|v| v.to_ascii_lowercase().contains(&q_lc))
                || n.role.to_ascii_lowercase().contains(&q_lc)
        });
    }

    let mut omitted = 0usize;
    if let Some(max_n) = opts.max_nodes {
        if selected.len() > max_n {
            omitted = selected.len() - max_n;
            selected.truncate(max_n);
        }
    }

    (selected, omitted)
}

fn push_bounded_unique(vec: &mut Vec<String>, item: String, max_len: usize) {
    let trimmed = item.trim();
    if trimmed.is_empty() {
        return;
    }
    if !vec.iter().any(|existing| existing == trimmed) {
        if vec.len() >= max_len {
            vec.remove(0);
        }
        vec.push(trimmed.to_string());
    }
}

fn read_origin_atlas(engine: &ContextEngine, origin: &str) -> Option<Value> {
    if origin.trim().is_empty() || origin == "local" {
        return None;
    }
    if let Ok(cache) = origin_atlas_cache().lock() {
        if let Some(state) = cache.get(origin) {
            return serde_json::to_value(state).ok();
        }
    }
    let key = format!("browser:origin:{origin}:atlas");
    let raw = engine
        .shared()
        .get(ContextScope::Project, "browser-atlas", &key, true)
        .ok()
        .flatten()?;
    let state = serde_json::from_str::<OriginAtlasState>(&raw).ok()?;
    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.insert(origin.to_string(), state.clone());
    }
    serde_json::to_value(state).ok()
}

#[allow(clippy::too_many_arguments)]
fn update_origin_atlas(
    engine: &ContextEngine,
    origin: &str,
    canonical_route: &str,
    chrome_hash: Option<&str>,
    surface_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
) {
    if origin.trim().is_empty() || origin == "local" {
        return;
    }
    let route_path = canonical_route
        .strip_prefix(origin)
        .filter(|s| !s.is_empty())
        .unwrap_or(canonical_route)
        .to_string();

    let net_errors: Vec<String> = telemetry_map()
        .lock()
        .ok()
        .and_then(|m| {
            m.get(surface_id).map(|st| {
                st.network
                    .iter()
                    .filter(|n| n.failed || n.status.is_some_and(|s| s >= 400))
                    .map(|n| format!("{} {} ({})", n.method, n.url.strip_prefix(origin).unwrap_or(&n.url), n.status.unwrap_or(0)))
                    .collect()
            })
        })
        .unwrap_or_default();

    let key = format!("browser:origin:{origin}:atlas");
    let mut state = origin_atlas_cache()
        .lock()
        .ok()
        .and_then(|m| m.get(origin).cloned())
        .or_else(|| {
            engine
                .shared()
                .get(ContextScope::Project, "browser-atlas", &key, true)
                .ok()
                .flatten()
                .and_then(|raw| serde_json::from_str::<OriginAtlasState>(&raw).ok())
        })
        .unwrap_or_else(|| OriginAtlasState {
            origin: origin.to_string(),
            ..Default::default()
        });

    let before = state.clone();
    push_bounded_unique(&mut state.routes, route_path, 20);
    if let Some(ch) = chrome_hash {
        push_bounded_unique(&mut state.chrome_hashes, ch.to_string(), 8);
    }
    for ep in net_errors {
        push_bounded_unique(&mut state.error_endpoints, ep, 10);
    }
    if state == before {
        return;
    }

    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.insert(origin.to_string(), state.clone());
    }
    if let Ok(serialized) = serde_json::to_string(&state) {
        let _ = engine.share_put_with_telemetry(
            ContextScope::Project,
            "browser-atlas",
            &key,
            &serialized,
            agent,
            provider,
            None,
            "browser-atlas",
            model,
        );
    }
}

fn strip_nested_host_facts(snap: Option<Value>) -> Option<Value> {
    snap.map(|mut v| {
        if let Some(obj) = v.as_object_mut() {
            obj.remove("hostFacts");
        }
        v
    })
}

fn compress_browser_value_payload(
    val: Value,
    kind_label: &str,
    session_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
    origin: &str,
) -> (Value, Option<String>) {
    let serialized = match &val {
        Value::String(s) => s.clone(),
        _ => serde_json::to_string(&val).unwrap_or_default(),
    };
    if serialized.len() <= 1500 {
        return (val, None);
    }
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return (val, None);
    };
    let raw_tokens = estimate_tokens(&serialized);
    let preview: String = serialized.chars().take(240).collect();
    let ccr_hash = engine
        .ccr()
        .put(&serialized, &preview, &format!("browser_{kind_label}"), origin)
        .ok();

    let compressed_str = if !matches!(val, Value::String(_)) {
        SmartCrusher::default()
            .crush(&serialized, Some(engine.ccr()))
            .map(|c| c.output)
            .unwrap_or_else(|_| compact_lossless(&serialized, ContentKind::Json))
    } else {
        let folded = compact_lossless(&serialized, ContentKind::Text);
        if folded.chars().count() > 1200 {
            let head: String = folded.chars().take(750).collect();
            let tail: String = folded
                .chars()
                .rev()
                .take(250)
                .collect::<String>()
                .chars()
                .rev()
                .collect();
            let ccr_tag = ccr_hash
                .as_deref()
                .map(|h| format!("<<ccr:{h}>>"))
                .unwrap_or_default();
            format!("{head}\n... [truncated {} chars {ccr_tag}] ...\n{tail}", folded.chars().count().saturating_sub(1000))
        } else {
            folded
        }
    };

    let comp_tokens = estimate_tokens(&compressed_str);
    if comp_tokens >= raw_tokens && compressed_str.len() >= serialized.len() {
        return (val, ccr_hash);
    }

    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: session_id.to_string(),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        category: "browser".to_string(),
        command_or_tool: format!("browser:{kind_label}_crush"),
        raw_tokens,
        compressed_tokens: comp_tokens,
        cache_hit: false,
        overhead_ms: 1,
    });
    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: session_id.to_string(),
        thread_id: None,
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        origin: origin.to_string(),
        op_kind: format!("{kind_label}_crush"),
        raw_tokens,
        delivered_tokens: comp_tokens,
        ..Default::default()
    });

    (Value::String(compressed_str), ccr_hash)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct LeanNetworkItem {
    method: String,
    status: Option<u16>,
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    resource_type: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    failed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_text: Option<String>,
}

fn is_static_asset_type(resource_type: Option<&str>) -> bool {
    resource_type.is_some_and(|rt| {
        matches!(
            rt.to_ascii_lowercase().as_str(),
            "script" | "stylesheet" | "font" | "image" | "media" | "manifest" | "other"
        )
    })
}

fn build_lean_network_payload(
    entries: &[NetworkEntry],
    include_headers: bool,
    only_errors: bool,
) -> Value {
    let filtered: Vec<&NetworkEntry> = if only_errors {
        entries
            .iter()
            .filter(|n| n.failed || n.status.is_some_and(|s| s >= 400))
            .collect()
    } else {
        entries.iter().collect()
    };

    if include_headers {
        return json!(filtered);
    }

    let mut items = Vec::new();
    let mut omitted_static = 0usize;
    for entry in filtered {
        let is_err = entry.failed || entry.status.is_some_and(|s| s >= 400);
        if !only_errors && !is_err && is_static_asset_type(entry.resource_type.as_deref()) {
            omitted_static += 1;
            continue;
        }
        items.push(LeanNetworkItem {
            method: entry.method.clone(),
            status: entry.status,
            url: entry.url.clone(),
            resource_type: entry.resource_type.clone(),
            failed: entry.failed,
            error_text: entry.error_text.clone(),
        });
    }
    json!({
        "entries": items,
        "omittedStaticAssets": omitted_static,
    })
}

fn dedup_console_entries(entries: &[ConsoleEntry]) -> Value {
    let mut out: Vec<Value> = Vec::new();
    let mut index_by_key: HashMap<(String, String, Option<String>), usize> = HashMap::new();
    for entry in entries {
        let key = (
            entry.level.clone(),
            entry.text.clone(),
            entry.source.clone(),
        );
        if let Some(&idx) = index_by_key.get(&key) {
            if let Some(obj) = out[idx].as_object_mut() {
                let prev = obj.get("count").and_then(Value::as_u64).unwrap_or(1);
                obj.insert("count".to_string(), json!(prev + 1));
            }
        } else {
            index_by_key.insert(key, out.len());
            out.push(json!({
                "level": entry.level,
                "text": entry.text,
                "source": entry.source,
                "line": entry.line,
                "count": 1
            }));
        }
    }
    Value::Array(out)
}

/// Captures a snapshot via in-process CDP and compresses/diffs it through `kite-ctx`.
fn record_telemetry_compression(
    kind: &str,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
    origin: &str,
    raw_tokens: usize,
    delivered_tokens: usize,
) {
    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        if raw_tokens > 0 && delivered_tokens < raw_tokens {
            let _ = engine.ledger().record(&LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                category: "browser".to_string(),
                command_or_tool: format!("browser:{kind}_crush"),
                raw_tokens,
                compressed_tokens: delivered_tokens,
                cache_hit: false,
                overhead_ms: 1,
            });
        }
        let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
            session_id: session_id.to_string(),
            thread_id: thread_id.map(str::to_string),
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            origin: origin.to_string(),
            op_kind: kind.to_string(),
            raw_tokens,
            delivered_tokens,
            ..Default::default()
        });
    }
}

fn format_telemetry_action_response(
    action: &str,
    surface_id: &str,
    raw_entries_json: &str,
    lean_payload: Value,
    origin: &str,
    deduplicated: bool,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let raw_tokens = estimate_tokens(raw_entries_json);
    let lean_json = serde_json::to_string(&lean_payload).unwrap_or_default();
    let lean_tokens = estimate_tokens(&lean_json);
    let engine_opt = crate::context_monitor::shared_context_engine().ok();

    let raw_ccr_hash = if raw_entries_json.len() >= 512 && lean_json.len() < raw_entries_json.len() {
        engine_opt.as_ref().and_then(|eng| {
            let preview: String = raw_entries_json.chars().take(240).collect();
            eng.ccr()
                .put(raw_entries_json, &preview, &format!("browser_{action}_raw"), origin)
                .ok()
        })
    } else {
        None
    };

    if lean_json.len() >= 1024 {
        if let Some(ref eng) = engine_opt {
            if let Ok(crushed) = SmartCrusher::default().crush(&lean_json, Some(eng.ccr())) {
                if crushed.compressed_tokens < lean_tokens {
                    record_telemetry_compression(
                        action,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                        origin,
                        raw_tokens,
                        crushed.compressed_tokens,
                    );
                    return json!({
                        "ok": true,
                        "action": action,
                        "surfaceId": surface_id,
                        "compressed": true,
                        "stage": crushed.stage,
                        "ccrHash": crushed.ccr_hash.or(raw_ccr_hash),
                        "output": crushed.output
                    });
                }
            }
        }
    }

    record_telemetry_compression(
        action,
        session_id,
        thread_id,
        agent,
        provider,
        model,
        origin,
        raw_tokens,
        lean_tokens,
    );
    let mut resp = json!({
        "ok": true,
        "action": action,
        "surfaceId": surface_id,
        "compressed": lean_tokens < raw_tokens,
        "deduplicated": deduplicated,
        "data": lean_payload
    });
    if let (Some(h), Some(obj)) = (raw_ccr_hash, resp.as_object_mut()) {
        obj.insert("ccrHash".to_string(), json!(h));
    }
    resp
}

pub async fn capture_ax_snapshot(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    mode: BrowserReadMode,
    fresh: bool,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    capture_ax_snapshot_with_options(
        webview,
        surface_id,
        session_id,
        mode,
        fresh,
        SnapshotFilterOptions::default(),
        agent,
        provider,
        model,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn capture_ax_snapshot_with_options(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    mode: BrowserReadMode,
    fresh: bool,
    filter_opts: SnapshotFilterOptions,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    ensure_telemetry_attached(surface_id, webview).await?;
    auto_dismiss_dialog_if_present(webview, surface_id).await;
    let (live_url, title) = read_page_meta(webview).await;
    if !title.is_empty() {
        browser::update_surface_title(surface_id, &title);
    }

    // Check for sensitive page pause before handing page state to agent.
    let effective_url = if live_url.is_empty() {
        browser::surface_url_of(surface_id).unwrap_or_default()
    } else {
        live_url.clone()
    };
    record_tab_visited_origin(surface_id, &effective_url);

    if let Some(sensitive) =
        browser_policy::detect_sensitive_page(&effective_url, Some(&title), None)
    {
        let reason = format!(
            "Paused on {:?} page ({effective_url}). Complete authentication or payment manually, then resume the agent.",
            sensitive
        );
        browser::set_browser_surface_paused(surface_id, true, Some(&reason));
        return Ok(json!({
            "ok": false,
            "pausedForUser": true,
            "sensitiveKind": sensitive,
            "surfaceId": surface_id,
            "url": effective_url,
            "title": title,
            "reason": reason,
            "hostFacts": build_tab_host_facts(surface_id, &effective_url)
        }));
    }

    let policy = cached_browser_policy();
    let origin = extract_origin(&effective_url);
    let canonical_route = canonicalize_route(&effective_url);
    let raw_ax = fetch_merged_ax_tree(webview, &origin, policy.allow_cross_origin_iframes).await?;

    let interactive_only = matches!(mode, BrowserReadMode::InteractiveOnly);
    let (parsed_nodes, parsed_index, parsed_text) =
        parse_cdp_ax_tree(&raw_ax, &effective_url, &title, interactive_only);

    let dom_rects = scan_dom_interactive_geometry(webview).await;
    let (ax_nodes, index, raw_text) = if dom_rects.is_empty() {
        (parsed_nodes, parsed_index, parsed_text)
    } else {
        finalize_ax_with_dom_geometry(parsed_nodes, &parsed_index, &dom_rects)
    };

    let ref_count = index.refs.len();
    let structure_hash = index.structure_hash.clone();

    if filter_opts.is_active() {
        let (filtered_nodes, omitted) = filter_snapshot_nodes(&ax_nodes, &index, &filter_opts);
        if let Ok(mut map) = ax_index_map().lock() {
            map.insert(surface_id.to_string(), index);
        }
        let raw_tokens = estimate_tokens(&raw_text);
        let engine_opt = crate::context_monitor::shared_context_engine().ok();
        let ccr_hash = engine_opt.as_ref().and_then(|eng| {
            let preview: String = raw_text.chars().take(240).collect();
            eng.ccr()
                .put(&raw_text, &preview, "browser_snapshot", &canonical_route)
                .ok()
        });

        let mut lines = Vec::with_capacity(filtered_nodes.len() + 2);
        let header = if title.trim().is_empty() {
            format!("RootWebArea \"{effective_url}\" [scoped]")
        } else {
            format!("RootWebArea \"{}\" ({effective_url}) [scoped]", truncate_chars(&title, 120))
        };
        lines.push(header);
        for node in &filtered_nodes {
            lines.push(format_ax_node_compact_line(node));
        }
        if omitted > 0 {
            let ccr_tag = ccr_hash
                .as_deref()
                .map(|h| format!(" — <<ccr:{h}>>"))
                .unwrap_or_default();
            lines.push(format!("... [+{omitted} omitted nodes{ccr_tag}]"));
        }
        let scoped_text = lines.join("\n");
        let delivered_tokens = estimate_tokens(&scoped_text);
        let tokens_saved = raw_tokens.saturating_sub(delivered_tokens);

        if let Some(ref engine) = engine_opt {
            update_origin_atlas(
                engine,
                &origin,
                &canonical_route,
                None,
                surface_id,
                agent,
                provider,
                model,
            );
            let _ = engine.ledger().record(&LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                category: "browser".to_string(),
                command_or_tool: "browser:snapshot_scoped".to_string(),
                raw_tokens,
                compressed_tokens: delivered_tokens,
                cache_hit: false,
                overhead_ms: 1,
            });
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                origin: origin.clone(),
                op_kind: "snapshot_scoped".to_string(),
                raw_tokens,
                delivered_tokens,
                ..Default::default()
            });
        }

        return Ok(json!({
            "ok": true,
            "surfaceId": surface_id,
            "url": effective_url,
            "title": title,
            "outcome": "scoped",
            "snapshot": scoped_text,
            "structureHash": structure_hash,
            "ccrHash": ccr_hash,
            "rawTokens": raw_tokens,
            "deliveredTokens": delivered_tokens,
            "tokensSaved": tokens_saved,
            "nodeCount": filtered_nodes.len(),
            "refCount": ref_count,
            "hostFacts": build_tab_host_facts(surface_id, &effective_url)
        }));
    }

    if let Ok(mut map) = ax_index_map().lock() {
        map.insert(surface_id.to_string(), index);
    }

    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        let input = BrowserSnapshotInput {
            session_id: session_id.to_string(),
            tab_id: surface_id.to_string(),
            url: effective_url.clone(),
            title: if title.is_empty() {
                None
            } else {
                Some(title.clone())
            },
            raw_text: raw_text.clone(),
            nodes: Some(ax_nodes),
            mode,
            fresh,
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
        };
        if let Ok(res) = engine
            .browser_cache()
            .ingest_snapshot(&input, &engine.ccr(), &engine.ledger())
        {
            update_origin_atlas(
                &engine,
                &origin,
                &canonical_route,
                res.chrome_hash.as_deref(),
                surface_id,
                agent,
                provider,
                model,
            );
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                origin: origin.clone(),
                op_kind: "snapshot".to_string(),
                raw_tokens: res.raw_tokens,
                delivered_tokens: res.delivered_tokens,
                is_ax_stub: res.outcome == BrowserSnapshotOutcome::UnchangedStub,
                is_ax_diff: res.outcome == BrowserSnapshotOutcome::SemanticDelta,
                is_chrome_strip: res.outcome == BrowserSnapshotOutcome::ChromeStrippedFull,
                ..Default::default()
            });
            return Ok(json!({
                "ok": true,
                "surfaceId": surface_id,
                "url": effective_url,
                "title": title,
                "outcome": res.outcome,
                "snapshot": res.text,
                "fullHash": res.full_hash,
                "structureHash": res.structure_hash,
                "chromeHash": res.chrome_hash,
                "ccrHash": res.ccr_hash,
                "rawTokens": res.raw_tokens,
                "deliveredTokens": res.delivered_tokens,
                "tokensSaved": res.tokens_saved,
                "nodeCount": res.node_count,
                "refCount": ref_count,
                "hostFacts": build_tab_host_facts(surface_id, &effective_url)
            }));
        }
    }

    Ok(json!({
        "ok": true,
        "surfaceId": surface_id,
        "url": effective_url,
        "title": title,
        "outcome": "full",
        "snapshot": raw_text,
        "structureHash": structure_hash,
        "refCount": ref_count,
        "hostFacts": build_tab_host_facts(surface_id, &effective_url)
    }))
}

#[derive(Debug, Clone)]
pub struct ScreenshotOptions<'a> {
    pub format: &'a str,
    pub quality: u8,
    pub full_page: bool,
    pub dedup: bool,
    pub annotate: bool,
    pub max_edge: f64,
    pub full_resolution: bool,
    pub record_cost: bool,
    pub hide_agent_overlay: bool,
    pub agent: &'a str,
    pub provider: &'a str,
    pub model: &'a str,
}

/// Captures an on-demand screenshot via CDP with SHA-256 deduplication and telemetry logging.
pub async fn capture_screenshot(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    format: &str,
    quality: u8,
    full_page: bool,
    dedup: bool,
) -> Result<Value, String> {
    capture_screenshot_with_options(
        webview,
        surface_id,
        session_id,
        ScreenshotOptions {
            format,
            quality,
            full_page,
            dedup,
            annotate: false,
            max_edge: 1024.0,
            full_resolution: false,
            record_cost: true,
            hide_agent_overlay: true,
            agent: "browser",
            provider: "local",
            model: "webview2-cdp",
        },
    )
    .await
}

pub async fn capture_screenshot_with_options(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    opts: ScreenshotOptions<'_>,
) -> Result<Value, String> {
    let app_handle_opt =
        browser::cached_app_handle().or_else(|| crate::get_app_handle().cloned());
    let _surface_lease = app_handle_opt
        .as_ref()
        .map(|app_handle| browser::acquire_surface_cdp_lease(app_handle, surface_id, webview));
    ensure_telemetry_attached(surface_id, webview).await?;
    let fmt = if opts.format.eq_ignore_ascii_case("png") {
        "png"
    } else {
        "jpeg"
    };

    let mut som_count = 0usize;
    if opts.annotate {
        let mut boxes: Vec<SomBox> = ax_index_map()
            .lock()
            .ok()
            .and_then(|m| {
                m.get(surface_id).map(|idx| {
                    idx.refs
                        .values()
                        .filter_map(|r| {
                            let (x, y, width, height) = r.rect?;
                            if r.interactive && width > 1.0 && height > 1.0 {
                                Some(SomBox {
                                    ref_id: r.ref_id.clone(),
                                    x,
                                    y,
                                    width,
                                    height,
                                    label: r.name.clone(),
                                })
                            } else {
                                None
                            }
                        })
                        .collect()
                })
            })
            .unwrap_or_default();
        if boxes.is_empty() {
            let rects = scan_dom_interactive_geometry(webview).await;
            boxes = rects
                .into_iter()
                .filter(|r| !r.occluded && r.in_viewport)
                .enumerate()
                .map(|(i, r)| SomBox {
                    ref_id: format!("e{}", i + 1),
                    x: r.x,
                    y: r.y,
                    width: r.width,
                    height: r.height,
                    label: r.name,
                })
                .collect();
        }
        if !boxes.is_empty() {
            som_count = boxes.len();
            let inject_js = build_som_overlay_script(&boxes);
            let _ = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({ "expression": inject_js, "returnByValue": true }),
                3000,
            )
            .await;
        }
    }

    let mut params = json!({
        "format": fmt,
        "fromSurface": true,
        "captureBeyondViewport": opts.full_page,
    });
    if fmt == "jpeg" {
        params["quality"] = json!(opts.quality.clamp(35, 95));
    }

    let mut applied_scale = 1.0;
    let mut used_clip = false;
    if !opts.full_resolution && !opts.full_page {
        if let Ok(metrics) = call_cdp(webview, "Page.getLayoutMetrics", json!({}), 2500).await {
            let vp = metrics
                .get("cssLayoutViewport")
                .or_else(|| metrics.get("layoutViewport"));
            if let Some(vp_obj) = vp {
                let vw = vp_obj.get("clientWidth").and_then(Value::as_f64).unwrap_or(0.0);
                let vh = vp_obj.get("clientHeight").and_then(Value::as_f64).unwrap_or(0.0);
                let scale = compute_downscale_factor(vw, vh, opts.max_edge);
                if scale < 0.999 && vw > 0.0 && vh > 0.0 {
                    applied_scale = scale;
                    used_clip = true;
                    params["clip"] = json!({
                        "x": 0,
                        "y": 0,
                        "width": vw,
                        "height": vh,
                        "scale": scale
                    });
                }
            }
        }
    }

    if opts.hide_agent_overlay {
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": HIDE_LIVE_AGENT_OVERLAY_FOR_CAPTURE_JS }),
            1000,
        )
        .await;
    }

    let was_hidden = !browser::is_surface_visible(surface_id);
    let _capture_vis = app_handle_opt.as_ref().map(|app_handle| {
        browser::acquire_offscreen_capture_visibility(app_handle, surface_id, webview)
    });
    if was_hidden {
        // Give Chromium a brief animation-frame turn after waking offscreen visibility so
        // WebView2 commits a real painted frame before Page.captureScreenshot.
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({
                "expression": "new Promise(r => { let done = false; const finish = () => { if (!done) { done = true; r(true); } }; requestAnimationFrame(() => requestAnimationFrame(finish)); setTimeout(finish, 80); })",
                "awaitPromise": true,
                "returnByValue": true
            }),
            500,
        )
        .await;
    }

    let mut shot_res = call_cdp(webview, "Page.captureScreenshot", params.clone(), DEFAULT_CDP_TIMEOUT_MS).await;
    if shot_res.is_err() && used_clip {
        if let Some(obj) = params.as_object_mut() {
            obj.remove("clip");
        }
        applied_scale = 1.0;
        shot_res = call_cdp(webview, "Page.captureScreenshot", params, DEFAULT_CDP_TIMEOUT_MS).await;
    }
    drop(_capture_vis);

    if opts.hide_agent_overlay {
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": SHOW_LIVE_AGENT_OVERLAY_AFTER_CAPTURE_JS }),
            1000,
        )
        .await;
    }

    if opts.annotate && som_count > 0 {
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": REMOVE_SOM_OVERLAY_JS }),
            2000,
        )
        .await;
    }

    let res = shot_res?;
    let data = res
        .get("data")
        .and_then(Value::as_str)
        .ok_or_else(|| "CDP Page.captureScreenshot returned empty data".to_string())?;
    let hash = sha256_short(data);
    let mime = if fmt == "png" { "image/png" } else { "image/jpeg" };

    let mut duplicate_turn: Option<usize> = None;
    if opts.record_cost {
        if let Ok(mut map) = telemetry_map().lock() {
            let st = map.entry(surface_id.to_string()).or_default();
            st.screenshot_turn_counter += 1;
            if opts.dedup && st.last_screenshot_hash.as_deref() == Some(hash.as_str()) {
                duplicate_turn = Some(st.last_screenshot_turn);
            } else {
                st.last_screenshot_hash = Some(hash.clone());
                st.last_screenshot_turn = st.screenshot_turn_counter;
            }
        }
    }

    let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
    let origin = extract_origin(&current_url);

    if opts.record_cost {
        if let Some(prev_turn) = duplicate_turn {
            if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                let shot_tokens = engine
                    .browser_cost()
                    .resolve_pricing_for_model(opts.model)
                    .map(|p| p.image_tokens_per_shot)
                    .unwrap_or(1300);
                let _ = engine.ledger().record(&LedgerEventInput {
                    session_id: session_id.to_string(),
                    agent: opts.agent.to_string(),
                    provider: opts.provider.to_string(),
                    model: opts.model.to_string(),
                    category: "browser".to_string(),
                    command_or_tool: "browser:screenshot_dedup".to_string(),
                    raw_tokens: shot_tokens,
                    compressed_tokens: 15,
                    cache_hit: true,
                    overhead_ms: 1,
                });
                let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                    session_id: session_id.to_string(),
                    thread_id: None,
                    agent: opts.agent.to_string(),
                    provider: opts.provider.to_string(),
                    model: opts.model.to_string(),
                    origin,
                    op_kind: "screenshot_dedup".to_string(),
                    raw_tokens: shot_tokens,
                    delivered_tokens: 15,
                    is_screenshot: true,
                    is_screenshot_dedup: true,
                    ..Default::default()
                });
            }
            return Ok(json!({
                "ok": true,
                "surfaceId": surface_id,
                "unchanged": true,
                "deduplicated": true,
                "annotated": opts.annotate && som_count > 0,
                "somCount": som_count,
                "scale": applied_scale,
                "sha256": hash,
                "mimeType": mime,
                "summary": format!("[Screenshot unchanged since capture #{prev_turn} — sha256:{hash}]"),
                "hostFacts": build_tab_host_facts(surface_id, &current_url)
            }));
        }

        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: opts.agent.to_string(),
                provider: opts.provider.to_string(),
                model: opts.model.to_string(),
                origin,
                op_kind: "screenshot".to_string(),
                raw_tokens: 0,
                delivered_tokens: 0,
                is_screenshot: true,
                is_screenshot_dedup: false,
                ..Default::default()
            });
        }
    }

    Ok(json!({
        "ok": true,
        "surfaceId": surface_id,
        "unchanged": false,
        "deduplicated": false,
        "annotated": opts.annotate && som_count > 0,
        "somCount": som_count,
        "scale": applied_scale,
        "sha256": hash,
        "mimeType": mime,
        "byteLength": data.len(),
        "dataBase64": data,
        "hostFacts": build_tab_host_facts(surface_id, &current_url)
    }))
}

fn is_resize_reset(step: &Value) -> bool {
    if step.get("reset").and_then(Value::as_bool).unwrap_or(false) {
        return true;
    }
    if step.get("width").and_then(Value::as_u64) == Some(0) {
        return true;
    }
    let reset_mode = step
        .get("mode")
        .and_then(Value::as_str)
        .is_some_and(|m| matches!(m.trim().to_ascii_lowercase().as_str(), "reset" | "native" | "desktop"));
    reset_mode && step.get("width").is_none()
}

/// Executes a single structured browser action or assertion step.
pub async fn execute_single_step(
    webview: &tauri::Webview,
    surface_id: &str,
    step: &Value,
) -> Result<Value, String> {
    execute_single_step_with_overlay(webview, surface_id, step, None, false, None).await
}

pub async fn execute_single_step_with_overlay(
    webview: &tauri::Webview,
    surface_id: &str,
    step: &Value,
    label_override: Option<&str>,
    quiet_overlay: bool,
    app: Option<&tauri::AppHandle>,
) -> Result<Value, String> {
    if browser::is_agent_takeover_requested(surface_id) {
        return Err("agent_takeover_requested: user stopped agent control on this tab.".to_string());
    }

    let op = step
        .get("op")
        .or_else(|| step.get("action"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    let step_label = label_override
        .map(str::to_string)
        .unwrap_or_else(|| format_step_overlay_label(surface_id, &op, step));

    let auto_dismiss = step
        .get("autoDismissDialogs")
        .or_else(|| step.get("auto_dismiss_dialogs"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    if op != "dialog" && auto_dismiss {
        auto_dismiss_dialog_if_present(webview, surface_id).await;
    }

    if !quiet_overlay
        && !matches!(
            op.as_str(),
            "click" | "double_click" | "right_click" | "hover" | "fill" | "type" | "drag"
        )
    {
        animate_agent_cursor_for_step(
            webview,
            surface_id,
            &op,
            &step_label,
            None,
            None,
            false,
            quiet_overlay,
        )
        .await;
    }

    match op.as_str() {
        "click" | "double_click" | "right_click" => {
            let (x, y, rect) = resolve_target_box(webview, surface_id, step, "").await?;
            animate_agent_cursor_for_step(
                webview,
                surface_id,
                &op,
                &step_label,
                Some((x, y)),
                rect,
                true,
                quiet_overlay,
            )
            .await;
            let (btn, count) = match op.as_str() {
                "double_click" => ("left", 2),
                "right_click" => ("right", 1),
                _ => ("left", 1),
            };
            with_agent_shield_passthrough(webview, dispatch_mouse_click_button(webview, x, y, btn, count)).await?;
            Ok(json!({ "op": op, "ok": true, "x": x, "y": y }))
        }
        "hover" => {
            let (x, y, rect) =
                resolve_target_box_with_options(webview, surface_id, step, "", false).await?;
            animate_agent_cursor_for_step(
                webview,
                surface_id,
                &op,
                &step_label,
                Some((x, y)),
                rect,
                false,
                quiet_overlay,
            )
            .await;
            with_agent_shield_passthrough(webview, async {
                call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseMoved", "x": x, "y": y }),
                    3000,
                )
                .await
                .map(|_| ())
            })
            .await?;
            Ok(json!({ "op": "hover", "ok": true, "x": x, "y": y }))
        }
        "fill" | "type" => {
            let text = step
                .get("value")
                .or_else(|| step.get("text"))
                .and_then(Value::as_str)
                .ok_or_else(|| format!("`{op}` requires `value` or `text`"))?;
            let (x, y, rect) = resolve_target_box(webview, surface_id, step, "").await?;
            animate_agent_cursor_for_step(
                webview,
                surface_id,
                &op,
                &step_label,
                Some((x, y)),
                rect,
                true,
                quiet_overlay,
            )
            .await;
            with_agent_shield_passthrough(webview, async {
                dispatch_mouse_click(webview, x, y, 1).await?;
                if op == "fill" {
                    let _ = call_cdp(
                        webview,
                        "Runtime.evaluate",
                        json!({ "expression": REACT_SAFE_CLEAR_AND_FOCUS_JS }),
                        2000,
                    )
                    .await;
                }
                call_cdp(webview, "Input.insertText", json!({ "text": text }), 3000)
                    .await
                    .map(|_| ())?;
                if op == "fill" {
                    let fallback_expr = build_controlled_input_fallback_script(text);
                    let _ = call_cdp(
                        webview,
                        "Runtime.evaluate",
                        json!({ "expression": fallback_expr, "returnByValue": true }),
                        2000,
                    )
                    .await;
                }
                Ok(())
            })
            .await?;
            Ok(json!({ "op": op, "ok": true, "chars": text.len() }))
        }
        "press" => {
            let key = step
                .get("key")
                .or_else(|| step.get("value"))
                .and_then(Value::as_str)
                .ok_or_else(|| "`press` requires `key`".to_string())?;
            with_agent_shield_passthrough(webview, dispatch_key_press(webview, key)).await?;
            Ok(json!({ "op": "press", "ok": true, "key": key }))
        }
        "scroll" => {
            let delta_x = step.get("deltaX").and_then(Value::as_f64).unwrap_or(0.0);
            let delta_y = step.get("deltaY").and_then(Value::as_f64).unwrap_or(400.0);
            let (x, y) = if step.get("ref").is_some() || step.get("selector").is_some() {
                resolve_center_point(webview, surface_id, step)
                    .await
                    .unwrap_or((640.0, 400.0))
            } else {
                (
                    step.get("x").and_then(Value::as_f64).unwrap_or(640.0),
                    step.get("y").and_then(Value::as_f64).unwrap_or(400.0),
                )
            };
            with_agent_shield_passthrough(webview, async {
                call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({
                        "type": "mouseWheel",
                        "x": x,
                        "y": y,
                        "deltaX": delta_x,
                        "deltaY": delta_y
                    }),
                    3000,
                )
                .await
                .map(|_| ())
            })
            .await?;
            Ok(json!({ "op": "scroll", "ok": true, "deltaX": delta_x, "deltaY": delta_y }))
        }
        "select" => {
            let value = step
                .get("value")
                .and_then(Value::as_str)
                .ok_or_else(|| "`select` requires `value`".to_string())?;
            let ref_str = step
                .get("ref")
                .or_else(|| step.get("refId"))
                .and_then(Value::as_str);
            let selector = step
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    ax_index_map()
                        .lock()
                        .ok()
                        .and_then(|m| {
                            m.get(surface_id)
                                .and_then(|idx| resolve_locator_in_index(idx, ref_str, None))
                                .and_then(|r| r.css_fallback.clone())
                        })
                })
                .ok_or_else(|| "`select` requires `selector` or indexed `ref`".to_string())?;
            let expr = deep_select_script(&selector, value);
            let res = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({ "expression": expr, "returnByValue": true }),
                3000,
            )
            .await?;
            let matched = res
                .get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !matched {
                return Err(format!("Select target `{selector}` not found"));
            }
            Ok(json!({ "op": "select", "ok": true, "selector": selector, "value": value }))
        }
        "drag" => {
            let (x1, y1, r1) = match resolve_target_box(webview, surface_id, step, "from").await {
                Ok(v) => v,
                Err(_) => resolve_target_box(webview, surface_id, step, "").await?,
            };
            let (x2, y2, r2) = resolve_target_box(webview, surface_id, step, "to").await?;
            animate_agent_cursor_for_step(
                webview,
                surface_id,
                &op,
                &step_label,
                Some((x1, y1)),
                r1,
                true,
                quiet_overlay,
            )
            .await;
            with_agent_shield_passthrough(webview, async {
                call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseMoved", "x": x1, "y": y1 }),
                    3000,
                )
                .await?;
                call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mousePressed", "x": x1, "y": y1, "button": "left", "clickCount": 1 }),
                    3000,
                )
                .await?;
                for i in 1..=4 {
                    let t = f64::from(i) / 4.0;
                    let mx = x1 + (x2 - x1) * t;
                    let my = y1 + (y2 - y1) * t;
                    call_cdp(
                        webview,
                        "Input.dispatchMouseEvent",
                        json!({ "type": "mouseMoved", "x": mx, "y": my, "button": "left" }),
                        2000,
                    )
                    .await?;
                    tokio::time::sleep(Duration::from_millis(20)).await;
                }
                animate_agent_cursor_for_step(
                    webview,
                    surface_id,
                    &op,
                    &step_label,
                    Some((x2, y2)),
                    r2,
                    false,
                    quiet_overlay,
                )
                .await;
                call_cdp(
                    webview,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseReleased", "x": x2, "y": y2, "button": "left", "clickCount": 1 }),
                    3000,
                )
                .await
                .map(|_| ())
            })
            .await?;
            Ok(json!({ "op": "drag", "ok": true, "fromX": x1, "fromY": y1, "toX": x2, "toY": y2 }))
        }
        "upload" => {
            let mut files: Vec<String> = step
                .get("files")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if files.is_empty() {
                if let Some(single) = step.get("file").or_else(|| step.get("path")).and_then(Value::as_str) {
                    files.push(single.to_string());
                }
            }
            if files.is_empty() {
                return Err("`upload` requires `files` or `file`".to_string());
            }
            for f in &files {
                if !std::path::Path::new(f).is_file() {
                    return Err(format!("Upload file not found: `{f}`"));
                }
            }

            let ref_str = step
                .get("ref")
                .or_else(|| step.get("refId"))
                .and_then(Value::as_str);
            let (backend_id, ref_css) = {
                let map = ax_index_map().lock().unwrap();
                map.get(surface_id)
                    .and_then(|idx| resolve_locator_in_index(idx, ref_str, None))
                    .map(|r| (r.backend_dom_node_id, r.css_fallback.clone()))
                    .unwrap_or((None, None))
            };
            if let Some(bid) = backend_id {
                call_cdp(
                    webview,
                    "DOM.setFileInputFiles",
                    json!({ "files": files, "backendNodeId": bid }),
                    4000,
                )
                .await?;
                return Ok(json!({ "op": "upload", "ok": true, "files": files.len() }));
            }
            let selector = step
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or(ref_css)
                .unwrap_or_else(|| "input[type=\"file\"]".to_string());
            let doc = call_cdp(webview, "DOM.getDocument", json!({ "depth": 1 }), 3000).await?;
            let root_id = doc
                .get("root")
                .and_then(|r| r.get("nodeId"))
                .and_then(Value::as_i64)
                .ok_or_else(|| "DOM.getDocument missing root nodeId".to_string())?;
            let q = call_cdp(
                webview,
                "DOM.querySelector",
                json!({ "nodeId": root_id, "selector": selector }),
                3000,
            )
            .await?;
            let target_node_id = q
                .get("nodeId")
                .and_then(Value::as_i64)
                .filter(|id| *id > 0)
                .ok_or_else(|| format!("File input not found for `{selector}`"))?;
            call_cdp(
                webview,
                "DOM.setFileInputFiles",
                json!({ "files": files, "nodeId": target_node_id }),
                4000,
            )
            .await?;
            Ok(json!({ "op": "upload", "ok": true, "files": files.len() }))
        }
        "dialog" => {
            let accept = step.get("accept").and_then(Value::as_bool).unwrap_or(true);
            let mut params = json!({ "accept": accept });
            if let Some(prompt_text) = step.get("promptText").or_else(|| step.get("text")).and_then(Value::as_str) {
                params["promptText"] = json!(prompt_text);
            }
            call_cdp(webview, "Page.handleJavaScriptDialog", params, 3000).await?;
            if let Ok(mut map) = telemetry_map().lock() {
                if let Some(st) = map.get_mut(surface_id) {
                    st.active_dialog = None;
                }
            }
            Ok(json!({ "op": "dialog", "ok": true, "accept": accept }))
        }
        "extract" => {
            let ref_str = step
                .get("ref")
                .or_else(|| step.get("refId"))
                .and_then(Value::as_str);
            let selector = step
                .get("selector")
                .and_then(Value::as_str)
                .map(str::to_string)
                .or_else(|| {
                    ref_str.and_then(|rs| {
                        ax_index_map().lock().ok().and_then(|m| {
                            m.get(surface_id)
                                .and_then(|idx| resolve_locator_in_index(idx, Some(rs), None))
                                .and_then(|r| r.css_fallback.clone())
                        })
                    })
                });
            let mode = step.get("mode").and_then(Value::as_str).unwrap_or("text");
            let attr = step.get("attr").and_then(Value::as_str);
            let expr = structured_extract_script(selector.as_deref(), mode, attr);
            let res = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({ "expression": expr, "returnByValue": true }),
                4000,
            )
            .await?;
            let mut val = res
                .get("result")
                .and_then(|r| r.get("value"))
                .cloned()
                .unwrap_or(Value::Null);
            if let Some(s) = val.as_str() {
                val = Value::String(scrub_text_secrets(s));
            }
            Ok(json!({ "op": "extract", "ok": true, "mode": mode, "value": val }))
        }
        "wait_for" => {
            let timeout_ms = step
                .get("timeoutMs")
                .and_then(Value::as_u64)
                .unwrap_or(5000)
                .clamp(100, 30_000);
            let target_text = step.get("text").and_then(Value::as_str);
            let target_sel = step.get("selector").and_then(Value::as_str);
            let target_url = step.get("urlContains").and_then(Value::as_str);
            let wait_hidden = step.get("hidden").and_then(Value::as_bool).unwrap_or(false);
            let network_idle_ms = step.get("networkIdleMs").and_then(Value::as_u64);
            let load_state = step.get("loadState").and_then(Value::as_str);

            if let Some(state) = load_state {
                let url = browser::surface_url_of(surface_id).unwrap_or_default();
                let ready = wait_for_navigation_ready(webview, surface_id, &url, state, timeout_ms).await;
                if !ready {
                    return Err(format!("wait_for loadState `{state}` timed out after {timeout_ms}ms"));
                }
                return Ok(json!({ "op": "wait_for", "ok": true, "loadState": state }));
            }

            let started = Instant::now();
            let mut idle_since: Option<Instant> = None;
            while started.elapsed() < Duration::from_millis(timeout_ms) {
                if browser::is_agent_takeover_requested(surface_id) {
                    return Err("agent_takeover_requested".to_string());
                }
                if let Some(idle_req_ms) = network_idle_ms {
                    let inflight_empty = telemetry_map()
                        .lock()
                        .ok()
                        .and_then(|m| m.get(surface_id).map(|st| st.in_flight.is_empty()))
                        .unwrap_or(true);
                    if inflight_empty {
                        let start = idle_since.get_or_insert_with(Instant::now);
                        if start.elapsed() >= Duration::from_millis(idle_req_ms.clamp(100, 5000)) {
                            return Ok(json!({ "op": "wait_for", "ok": true, "networkIdleMs": idle_req_ms }));
                        }
                    } else {
                        idle_since = None;
                    }
                } else if let Some(sub) = target_url {
                    let (url, _) = read_page_meta(webview).await;
                    if url.contains(sub) {
                        return Ok(json!({ "op": "wait_for", "ok": true, "url": url }));
                    }
                } else if let Some(sel) = target_sel {
                    let expr = format!("Boolean(({})({}))", "s => Boolean(document.querySelector(s))", serde_json::to_string(sel).unwrap_or_else(|_| "\"\"".to_string()));
                    let deep_expr = deep_query_center_script(sel);
                    let res = call_cdp(
                        webview,
                        "Runtime.evaluate",
                        json!({
                            "expression": format!("Boolean(({deep_expr}) || ({expr}))"),
                            "returnByValue": true
                        }),
                        2000,
                    )
                    .await;
                    let present = res
                        .ok()
                        .and_then(|v| v.get("result")?.get("value")?.as_bool())
                        .unwrap_or(false);
                    if (wait_hidden && !present) || (!wait_hidden && present) {
                        return Ok(json!({ "op": "wait_for", "ok": true, "selector": sel, "hidden": wait_hidden }));
                    }
                } else if let Some(txt) = target_text {
                    let txt_j = serde_json::to_string(txt).unwrap_or_else(|_| "\"\"".to_string());
                    let res = call_cdp(
                        webview,
                        "Runtime.evaluate",
                        json!({
                            "expression": format!("(document.body?.innerText || '').includes({txt_j})"),
                            "returnByValue": true
                        }),
                        2000,
                    )
                    .await;
                    let present = res
                        .ok()
                        .and_then(|v| v.get("result")?.get("value")?.as_bool())
                        .unwrap_or(false);
                    if (wait_hidden && !present) || (!wait_hidden && present) {
                        return Ok(json!({ "op": "wait_for", "ok": true, "text": txt, "hidden": wait_hidden }));
                    }
                } else {
                    tokio::time::sleep(Duration::from_millis(timeout_ms.min(500))).await;
                    return Ok(json!({ "op": "wait_for", "ok": true }));
                }
                tokio::time::sleep(Duration::from_millis(120)).await;
            }
            Err(format!("wait_for timed out after {timeout_ms}ms"))
        }
        "assert_text" => {
            let expected = step
                .get("expected")
                .or_else(|| step.get("text"))
                .or_else(|| step.get("value"))
                .and_then(Value::as_str)
                .ok_or_else(|| "`assert_text` requires `expected` or `text`".to_string())?;
            let exp_j = serde_json::to_string(expected).unwrap_or_else(|_| "\"\"".to_string());
            let res = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({
                    "expression": format!("(document.body?.innerText || '').includes({exp_j})"),
                    "returnByValue": true
                }),
                3000,
            )
            .await?;
            let passed = res
                .get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            if !passed {
                return Err(format!("Assertion failed: text `{expected}` not found on page"));
            }
            Ok(json!({ "op": "assert_text", "ok": true, "passed": true, "expected": expected }))
        }
        "assert_url" => {
            let expected = step
                .get("expected")
                .or_else(|| step.get("urlContains"))
                .or_else(|| step.get("value"))
                .and_then(Value::as_str)
                .ok_or_else(|| "`assert_url` requires `expected`".to_string())?;
            let (url, _) = read_page_meta(webview).await;
            if !url.contains(expected) {
                return Err(format!(
                    "Assertion failed: URL `{url}` does not contain `{expected}`"
                ));
            }
            Ok(json!({ "op": "assert_url", "ok": true, "passed": true, "actual": url, "expected": expected }))
        }
        "assert_no_errors" => {
            let (console_errs, net_errs) = telemetry_map()
                .lock()
                .ok()
                .and_then(|m| m.get(surface_id).map(|s| s.errors_only()))
                .unwrap_or_default();
            let hard_console: Vec<_> = console_errs
                .into_iter()
                .filter(|c| matches!(c.level.as_str(), "error" | "exception"))
                .collect();
            if !hard_console.is_empty() || !net_errs.is_empty() {
                return Err(format!(
                    "Assertion failed: {} console error(s), {} failed network request(s)",
                    hard_console.len(),
                    net_errs.len()
                ));
            }
            Ok(json!({ "op": "assert_no_errors", "ok": true, "passed": true }))
        }
        "resize" => {
            if is_resize_reset(step) {
                clear_viewport_emulation(surface_id, webview, app).await;
                return Ok(json!({ "op": "resize", "ok": true, "reset": true }));
            }
            let width = step
                .get("width")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_EMULATED_WIDTH as u64) as u32;
            let height = step
                .get("height")
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_EMULATED_HEIGHT as u64) as u32;
            let mobile = step.get("mobile").and_then(Value::as_bool).unwrap_or(width <= 500);
            set_viewport_emulation(webview, width, height, mobile).await?;
            browser::set_surface_emulated_viewport(app, surface_id, Some((width, height, mobile)));
            Ok(json!({ "op": "resize", "ok": true, "width": width, "height": height, "mobile": mobile }))
        }
        other => Err(format!("Unsupported browser action `{other}`")),
    }
}

fn step_to_recipe_action(
    idx: usize,
    surface_id: &str,
    step: &Value,
    used_slots: &mut HashSet<String>,
    auto_parameterize: bool,
) -> Option<BrowserActionStep> {
    let op = step
        .get("op")
        .or_else(|| step.get("action"))
        .and_then(Value::as_str)?
        .trim()
        .to_ascii_lowercase();
    let ref_str = step
        .get("ref")
        .or_else(|| step.get("refId"))
        .and_then(Value::as_str);
    let selector = step.get("selector").and_then(Value::as_str).map(str::to_string);
    let hint_locator: Option<LocatorSpec> = step
        .get("locator")
        .and_then(|v| serde_json::from_value(v.clone()).ok());

    let indexed = {
        let map = ax_index_map().lock().ok()?;
        map.get(surface_id).and_then(|idx_map| {
            resolve_locator_in_index(idx_map, ref_str, hint_locator.as_ref())
                .cloned()
                .or_else(|| {
                    selector.as_deref().and_then(|sel| {
                        idx_map
                            .refs
                            .values()
                            .find(|r| r.css_fallback.as_deref() == Some(sel))
                            .cloned()
                    })
                })
        })
    };

    let primary_locator = match indexed {
        Some(r) => LocatorSpec {
            role: r.role,
            name: r.name,
            landmark: r.landmark,
            stable_key: Some(r.stable_key),
            css_fallback: r.css_fallback.or(selector),
        },
        None => hint_locator.unwrap_or_else(|| LocatorSpec {
            role: if op == "fill" || op == "type" {
                "textbox".to_string()
            } else if op == "select" {
                "combobox".to_string()
            } else {
                "button".to_string()
            },
            name: String::new(),
            landmark: None,
            stable_key: None,
            css_fallback: selector,
        }),
    };

    if primary_locator.stable_key.is_none()
        && primary_locator.css_fallback.is_none()
        && !matches!(
            op.as_str(),
            "assert_text" | "assert_url" | "assert_no_errors" | "wait_for" | "press" | "scroll"
        )
    {
        return None;
    }

    let raw_val = step
        .get("value")
        .or_else(|| step.get("text"))
        .or_else(|| step.get("expected"))
        .or_else(|| step.get("urlContains"))
        .or_else(|| step.get("key"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let (value_or_param, param_slot, default_value) = if auto_parameterize
        && matches!(op.as_str(), "fill" | "type" | "select")
    {
        if let Some(val) = raw_val {
            let trimmed = val.trim();
            if trimmed.starts_with("{{") && trimmed.ends_with("}}") {
                (Some(val), None, None)
            } else {
                let base_slot = derive_param_slot_name(&primary_locator.role, &primary_locator.name, idx);
                let mut slot = base_slot.clone();
                let mut suffix = 2usize;
                while !used_slots.insert(slot.clone()) {
                    slot = format!("{base_slot}_{suffix}");
                    suffix += 1;
                }
                let is_secret = is_secret_locator(&primary_locator.role, &primary_locator.name)
                    || redact_sensitive_browser_text(trimmed) != trimmed;
                let placeholder = format!("{{{{{slot}}}}}");
                if is_secret {
                    (Some(placeholder), Some(slot), None)
                } else {
                    (Some(placeholder), Some(slot), Some(val))
                }
            }
        } else {
            (None, None, None)
        }
    } else {
        (raw_val, None, None)
    };

    Some(BrowserActionStep {
        step_index: idx,
        action: op,
        primary_locator,
        fallback_locators: Vec::new(),
        value_or_param,
        param_slot,
        default_value,
        expected_landmark_hash: None,
    })
}

fn route_slug_for_intent(route: &str) -> String {
    let path = route
        .split("://")
        .nth(1)
        .and_then(|rest| rest.find('/').map(|i| &rest[i..]))
        .unwrap_or(route);
    let slug: String = path
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c.to_ascii_lowercase() } else { '_' })
        .collect();
    let trimmed = slug.trim_matches('_');
    if trimmed.is_empty() {
        "root".to_string()
    } else {
        trimmed.chars().take(28).collect()
    }
}

fn maybe_mine_implicit_recipe(surface_id: &str, steps: &[BrowserActionStep]) -> Option<String> {
    if steps.len() < 2 {
        return None;
    }
    let url = browser::surface_url_of(surface_id).unwrap_or_default();
    let origin = extract_origin(&url);
    let route = canonicalize_route(&url);
    let has_assert = steps.iter().any(|s| s.action.starts_with("assert_"));
    let sig_parts: Vec<String> = steps
        .iter()
        .map(|s| {
            format!(
                "{}:{}:{}",
                s.action,
                s.primary_locator.role,
                s.primary_locator.name
            )
        })
        .collect();
    let sig = format!("{origin}|{route}|{}", sig_parts.join(">"));

    let count = if let Ok(mut map) = batch_flow_freq_map().lock() {
        if map.len() > 256 {
            map.clear();
        }
        let entry = map.entry(sig).or_insert(0);
        *entry += 1;
        *entry
    } else {
        1
    };

    if count < 2 && !(steps.len() >= 3 && has_assert) {
        return None;
    }

    let first_op = steps.first().map(|s| s.action.as_str()).unwrap_or("flow");
    let last_op = steps.last().map(|s| s.action.as_str()).unwrap_or("done");
    let intent = format!("auto:{}:{}_{}", route_slug_for_intent(&route), first_op, last_op);
    let saved = save_recipe_for_surface(surface_id, &intent, None, steps.to_vec());
    if saved.get("ok").and_then(Value::as_bool) == Some(true) {
        saved
            .get("recipeKey")
            .and_then(Value::as_str)
            .map(str::to_string)
    } else {
        None
    }
}

fn is_recoverable_locator_err(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("not found") || lower.contains("not resolved") || lower.contains("boxmodel")
}

/// Checks whether a live DOM element's tag/name/role signature has drifted from the
/// captured `LocatorSpec` during a multi-step batch.
pub fn has_locator_drifted(
    expected_role: &str,
    expected_name: &str,
    live_tag: &str,
    live_name: &str,
    live_role: &str,
) -> bool {
    let exp_role = expected_role.trim().to_ascii_lowercase();
    let exp_name = expected_name.trim().to_ascii_lowercase();
    let l_tag = live_tag.trim().to_ascii_lowercase();
    let l_role = live_role.trim().to_ascii_lowercase();
    let l_name = live_name.trim().to_ascii_lowercase();

    if l_tag.is_empty() {
        return true;
    }
    if !exp_name.is_empty() && !l_name.is_empty() && l_name != exp_name && !l_name.contains(&exp_name) && !exp_name.contains(&l_name) {
        return true;
    }
    if !exp_role.is_empty() && !l_role.is_empty() && l_role != exp_role {
        return true;
    }
    false
}

/// Runs a batched multi-step action sequence in one round-trip, stopping immediately
/// on user takeover, sensitive page transition, or unrecoverable failure.
#[allow(clippy::too_many_arguments)]
pub async fn execute_batch(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    steps: &[Value],
    include_final_snapshot: bool,
    auto_save_intent: Option<&str>,
    quiet_overlay: bool,
    agent: &str,
    provider: &str,
    model: &str,
    app: Option<&tauri::AppHandle>,
) -> Value {
    let mut results: Vec<Value> = Vec::with_capacity(steps.len());
    let mut captured_recipe_steps: Vec<BrowserActionStep> = Vec::with_capacity(steps.len());
    let mut healed_steps: Vec<usize> = Vec::new();
    let mut used_slots: HashSet<String> = HashSet::new();
    let total_steps = steps.len();

    for (idx, step) in steps.iter().enumerate() {
        let step_started = Instant::now();
        let label = step
            .get("op")
            .or_else(|| step.get("action"))
            .and_then(Value::as_str)
            .unwrap_or("step");
        let base_banner = format_step_overlay_label(surface_id, label, step);
        let banner_text = if total_steps > 1 {
            format!("{}/{} · {}", idx + 1, total_steps, base_banner)
        } else {
            base_banner.clone()
        };
        let target_summary = resolve_step_target_display_name(surface_id, step)
            .or_else(|| step.get("selector").and_then(Value::as_str).map(str::to_string))
            .or_else(|| step.get("ref").and_then(Value::as_str).map(str::to_string))
            .unwrap_or_default();
        browser::set_browser_surface_agent_state(surface_id, true, Some(&banner_text));
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            total_steps,
            label,
            &banner_text,
            "running",
            0,
            &target_summary,
        );

        if quiet_overlay {
            let _ = call_cdp(
                webview,
                "Runtime.evaluate",
                json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                1500,
            )
            .await;
        } else if browser::is_surface_attached_visible(surface_id) {
            ensure_live_overlay_navigation_persistence(webview, surface_id).await;
        }

        let mut rec_step_opt =
            step_to_recipe_action(idx, surface_id, step, &mut used_slots, true);

        // Mid-batch @eN drift guard on steps > 0: verify the target signature against live DOM
        // and re-resolve via LocatorSpec if a DOM mutation shifted the ref.
        let mut active_step = step.clone();
        if idx > 0 {
            let has_ref = step.get("ref").or_else(|| step.get("refId")).and_then(Value::as_str).is_some();
            if has_ref {
                if let Some(ref rec_step) = rec_step_opt {
                    if let Some(ref css) = rec_step.primary_locator.css_fallback {
                        let check_expr = build_fused_actionability_and_box_script(css, false, false);
                        if let Ok(check_res) = call_cdp(
                            webview,
                            "Runtime.evaluate",
                            json!({ "expression": check_expr, "returnByValue": true }),
                            2000,
                        )
                        .await
                        {
                            let val = check_res.get("result").and_then(|r| r.get("value")).unwrap_or(&Value::Null);
                            let parsed = parse_actionability_result(val);
                            let drifted = parsed.reason.as_deref() == Some("element_not_found")
                                || has_locator_drifted(
                                    &rec_step.primary_locator.role,
                                    &rec_step.primary_locator.name,
                                    &parsed.tag,
                                    &parsed.name,
                                    &parsed.role,
                                );
                            if drifted {
                                let _ = capture_ax_snapshot(
                                    webview,
                                    surface_id,
                                    session_id,
                                    BrowserReadMode::Diff,
                                    false,
                                    agent,
                                    provider,
                                    model,
                                )
                                .await;
                                if let Some(obj) = active_step.as_object_mut() {
                                    obj.entry("locator".to_string()).or_insert_with(|| {
                                        serde_json::to_value(&rec_step.primary_locator).unwrap_or(Value::Null)
                                    });
                                }
                                healed_steps.push(idx);
                            }
                        }
                    }
                }
            }
        }

        let mut step_result = execute_single_step_with_overlay(
            webview,
            surface_id,
            &active_step,
            Some(&banner_text),
            quiet_overlay,
            app,
        )
        .await;
        if let Err(ref err) = step_result {
            if idx > 0 && is_recoverable_locator_err(err) {
                let _ = capture_ax_snapshot(
                    webview,
                    surface_id,
                    session_id,
                    BrowserReadMode::Diff,
                    false,
                    agent,
                    provider,
                    model,
                )
                .await;
                let mut retry_payload = step.clone();
                if let Some(ref mut rec_step) = rec_step_opt {
                    if let Some(obj) = retry_payload.as_object_mut() {
                        obj.entry("locator".to_string()).or_insert_with(|| {
                            serde_json::to_value(&rec_step.primary_locator).unwrap_or(Value::Null)
                        });
                    }
                } else if let Some(refreshed) =
                    step_to_recipe_action(idx, surface_id, step, &mut used_slots, true)
                {
                    rec_step_opt = Some(refreshed);
                }
                let retried = execute_single_step_with_overlay(
                    webview,
                    surface_id,
                    &retry_payload,
                    Some(&banner_text),
                    quiet_overlay,
                    app,
                )
                .await;
                if retried.is_ok() {
                    healed_steps.push(idx);
                }
                step_result = retried;
            }
        }

        if let Some(rec_step) = rec_step_opt.or_else(|| {
            step_to_recipe_action(idx, surface_id, step, &mut used_slots, true)
        }) {
            captured_recipe_steps.push(rec_step);
        }

        match step_result {
            Ok(mut res) => {
                if res.get("op").and_then(Value::as_str) == Some("extract") {
                    if let Some(val) = res.get("value").cloned() {
                        let url_now = browser::surface_url_of(surface_id).unwrap_or_default();
                        let (comp_val, ccr_h) = compress_browser_value_payload(
                            val,
                            "extract",
                            session_id,
                            agent,
                            provider,
                            model,
                            &extract_origin(&url_now),
                        );
                        if let Some(obj) = res.as_object_mut() {
                            obj.insert("value".to_string(), comp_val);
                            if let Some(h) = ccr_h {
                                obj.insert("ccrHash".to_string(), json!(h));
                            }
                        }
                    }
                }
                results.push(json!({ "index": idx, "result": res }));
                emit_browser_agent_step(
                    app,
                    surface_id,
                    idx,
                    total_steps,
                    label,
                    &banner_text,
                    "done",
                    step_started.elapsed().as_millis() as u64,
                    &target_summary,
                );
            }
            Err(err) => {
                emit_browser_agent_step(
                    app,
                    surface_id,
                    idx,
                    total_steps,
                    label,
                    &banner_text,
                    "error",
                    step_started.elapsed().as_millis() as u64,
                    &target_summary,
                );
                let _ = call_cdp(
                    webview,
                    "Runtime.evaluate",
                    json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                    1500,
                )
                .await;
                browser::set_browser_surface_agent_state(surface_id, false, None);
                let snap = if include_final_snapshot {
                    strip_nested_host_facts(
                        capture_ax_snapshot(
                            webview,
                            surface_id,
                            session_id,
                            BrowserReadMode::Diff,
                            false,
                            agent,
                            provider,
                            model,
                        )
                        .await
                        .ok(),
                    )
                } else {
                    None
                };
                let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
                return json!({
                    "ok": false,
                    "surfaceId": surface_id,
                    "completedSteps": idx,
                    "totalSteps": steps.len(),
                    "failedStepIndex": idx,
                    "error": err,
                    "steps": results,
                    "healedSteps": healed_steps,
                    "snapshot": snap,
                    "hostFacts": build_tab_host_facts(surface_id, &current_url)
                });
            }
        }
    }

    if quiet_overlay {
        let _ = call_cdp(
            webview,
            "Runtime.evaluate",
            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
            1500,
        )
        .await;
    }
    browser::set_browser_surface_agent_state(surface_id, false, None);

    let mut saved_recipe_key: Option<String> = None;
    if let Some(intent) = auto_save_intent.map(str::trim).filter(|s| !s.is_empty()) {
        if captured_recipe_steps.len() >= 2 {
            let saved = save_recipe_for_surface(surface_id, intent, None, captured_recipe_steps);
            if saved.get("ok").and_then(Value::as_bool) == Some(true) {
                saved_recipe_key = saved
                    .get("recipeKey")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
        }
    } else {
        saved_recipe_key = maybe_mine_implicit_recipe(surface_id, &captured_recipe_steps);
    }

    let snap = if include_final_snapshot {
        strip_nested_host_facts(
            capture_ax_snapshot(
                webview,
                surface_id,
                session_id,
                BrowserReadMode::Diff,
                false,
                agent,
                provider,
                model,
            )
            .await
            .ok(),
        )
    } else {
        None
    };

    let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
            session_id: session_id.to_string(),
            thread_id: None,
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            origin: extract_origin(&current_url),
            op_kind: "batch".to_string(),
            raw_tokens: 0,
            delivered_tokens: 0,
            ..Default::default()
        });
    }

    json!({
        "ok": true,
        "surfaceId": surface_id,
        "completedSteps": steps.len(),
        "totalSteps": steps.len(),
        "steps": results,
        "healedSteps": healed_steps,
        "savedRecipeKey": saved_recipe_key,
        "snapshot": snap,
        "hostFacts": build_tab_host_facts(surface_id, &current_url)
    })
}

/// Executes a verified `BrowserRecipe` deterministically at ~0 LLM tokens with 2-strike
/// quarantine and structured self-healing diagnostics if a step fails.
#[allow(clippy::too_many_arguments)]
pub async fn replay_recipe_on_surface(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    intent: &str,
    params: &HashMap<String, String>,
    quiet_overlay: bool,
    agent: &str,
    provider: &str,
    model: &str,
    app: Option<&tauri::AppHandle>,
) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable for recipe replay" });
    };

    let (url, _) = read_page_meta(webview).await;
    let effective_url = if url.is_empty() {
        browser::surface_url_of(surface_id).unwrap_or_default()
    } else {
        url
    };
    let origin = extract_origin(&effective_url);
    let route = canonicalize_route(&effective_url);

    let (structure_hash, landmark_keys) = {
        let map = ax_index_map().lock().unwrap();
        map.get(surface_id)
            .map(|idx| (idx.structure_hash.clone(), idx.landmark_keys.clone()))
            .unwrap_or_default()
    };

    let lookup = match engine.browser_recipes().resolve(
        &origin,
        &route,
        intent,
        &structure_hash,
        &landmark_keys,
    ) {
        Ok(r) => r,
        Err(err) => return json!({ "ok": false, "error": format!("recipe lookup failed: {err}") }),
    };

    let recipe = match lookup {
        RecipeLookupResult::Hit { recipe, .. } => recipe,
        RecipeLookupResult::Quarantined { recipe_key, reason } => {
            return json!({
                "ok": false,
                "status": "quarantined",
                "recipeKey": recipe_key,
                "reason": reason
            });
        }
        RecipeLookupResult::StructureMismatch {
            recipe_key,
            similarity,
            threshold,
        } => {
            return json!({
                "ok": false,
                "status": "structure_mismatch",
                "recipeKey": recipe_key,
                "similarity": similarity,
                "threshold": threshold
            });
        }
        RecipeLookupResult::Miss => {
            return json!({
                "ok": false,
                "status": "miss",
                "origin": origin,
                "route": route,
                "intent": intent
            });
        }
    };

    let resolved_steps = match engine
        .browser_recipes()
        .substitute_params(&recipe.steps, params)
    {
        Ok(steps) => steps,
        Err(err) => {
            return json!({
                "ok": false,
                "status": "param_error",
                "recipeKey": recipe.recipe_key,
                "error": format!("Recipe parameter substitution failed: {err}")
            });
        }
    };
    let step_count = resolved_steps.len();
    let mut healed_steps: Vec<usize> = Vec::new();

    let build_step_payload = |step: &BrowserActionStep, loc: &LocatorSpec| -> Value {
        let mut payload = json!({
            "op": step.action,
            "locator": loc,
        });
        if let Some(ref val) = step.value_or_param {
            payload["value"] = json!(val);
            match step.action.as_str() {
                "type" => {
                    payload["text"] = json!(val);
                }
                "assert_text" => {
                    payload["text"] = json!(val);
                    payload["expected"] = json!(val);
                }
                "assert_url" => {
                    payload["expected"] = json!(val);
                    payload["urlContains"] = json!(val);
                }
                "press" => {
                    payload["key"] = json!(val);
                }
                "wait_for" => {
                    payload["text"] = json!(val);
                }
                _ => {}
            }
        }
        if let Some(ref css) = loc.css_fallback {
            payload["selector"] = json!(css);
        }
        payload
    };

    for (idx, step) in resolved_steps.iter().enumerate() {
        let step_started = Instant::now();
        let base_replay_label = format_step_overlay_label(
            surface_id,
            &step.action,
            &json!({ "locator": &step.primary_locator }),
        );
        let replay_label = if step_count > 1 {
            format!("{}/{} · {}", idx + 1, step_count, base_replay_label)
        } else {
            base_replay_label
        };
        let target_summary = step.primary_locator.name.clone();
        browser::set_browser_surface_agent_state(
            surface_id,
            true,
            Some(&replay_label),
        );
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            step_count,
            &step.action,
            &replay_label,
            "running",
            0,
            &target_summary,
        );
        let mut candidates: Vec<&LocatorSpec> = Vec::with_capacity(1 + step.fallback_locators.len());
        candidates.push(&step.primary_locator);
        for fb in &step.fallback_locators {
            candidates.push(fb);
        }

        let mut last_err = String::new();
        let mut step_ok = false;
        let mut healed_loc: Option<LocatorSpec> = None;
        for (cand_idx, loc) in candidates.into_iter().enumerate() {
            let payload = build_step_payload(step, loc);
            match execute_single_step_with_overlay(
                webview,
                surface_id,
                &payload,
                Some(&replay_label),
                quiet_overlay,
                app,
            )
            .await
            {
                Ok(_) => {
                    step_ok = true;
                    if cand_idx > 0 {
                        healed_loc = Some(loc.clone());
                    }
                    break;
                }
                Err(err) => last_err = err,
            }
        }

        if !step_ok && is_recoverable_locator_err(&last_err) {
            let _ = capture_ax_snapshot(
                webview,
                surface_id,
                session_id,
                BrowserReadMode::Diff,
                false,
                agent,
                provider,
                model,
            )
            .await;
            let refreshed = {
                ax_index_map().lock().ok().and_then(|map| {
                    map.get(surface_id).and_then(|idx_map| {
                        resolve_locator_in_index(idx_map, None, Some(&step.primary_locator)).map(|r| {
                            LocatorSpec {
                                role: r.role.clone(),
                                name: r.name.clone(),
                                landmark: r.landmark.clone(),
                                stable_key: Some(r.stable_key.clone()),
                                css_fallback: r.css_fallback.clone(),
                            }
                        })
                    })
                })
            };
            if let Some(new_loc) = refreshed {
                let payload = build_step_payload(step, &new_loc);
                if execute_single_step_with_overlay(
                    webview,
                    surface_id,
                    &payload,
                    Some(&replay_label),
                    quiet_overlay,
                    app,
                )
                .await
                .is_ok()
                {
                    step_ok = true;
                    healed_loc = Some(new_loc);
                }
            }
        }

        if let Some(new_loc) = healed_loc {
            let (cur_sh, cur_lm) = {
                ax_index_map()
                    .lock()
                    .ok()
                    .and_then(|m| {
                        m.get(surface_id)
                            .map(|i| (i.structure_hash.clone(), i.landmark_keys.clone()))
                    })
                    .unwrap_or_default()
            };
            let _ = engine.browser_recipes().patch_step_and_heal(
                &recipe.recipe_key,
                step.step_index,
                new_loc,
                Some(cur_sh.as_str()).filter(|s| !s.is_empty()),
                if cur_lm.is_empty() { None } else { Some(&cur_lm) },
            );
            healed_steps.push(idx);
        }

        if !step_ok {
            emit_browser_agent_step(
                app,
                surface_id,
                idx,
                step_count,
                &step.action,
                &replay_label,
                "error",
                step_started.elapsed().as_millis() as u64,
                &target_summary,
            );
            browser::set_browser_surface_agent_state(surface_id, false, None);
            let quarantined = engine
                .browser_recipes()
                .record_failure(&recipe.recipe_key)
                .unwrap_or(false);
            let delta = strip_nested_host_facts(
                capture_ax_snapshot(
                    webview,
                    surface_id,
                    session_id,
                    BrowserReadMode::Diff,
                    false,
                    agent,
                    provider,
                    model,
                )
                .await
                .ok(),
            );
            return json!({
                "ok": false,
                "status": "needs_self_heal",
                "recipeKey": recipe.recipe_key,
                "failedStepIndex": idx,
                "failedStep": step,
                "error": last_err,
                "quarantined": quarantined,
                "healedSteps": healed_steps,
                "snapshot": delta
            });
        }
        emit_browser_agent_step(
            app,
            surface_id,
            idx,
            step_count,
            &step.action,
            &replay_label,
            "done",
            step_started.elapsed().as_millis() as u64,
            &target_summary,
        );
    }

    browser::set_browser_surface_agent_state(surface_id, false, None);
    let _ = engine.browser_recipes().record_success(&recipe.recipe_key);
    let estimated_saved = (step_count as usize).saturating_mul(2200).max(1500);
    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: session_id.to_string(),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        category: "browser".to_string(),
        command_or_tool: "browser:recipe_replay".to_string(),
        raw_tokens: estimated_saved,
        compressed_tokens: 0,
        cache_hit: true,
        overhead_ms: 1,
    });
    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: session_id.to_string(),
        thread_id: None,
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        origin: origin.clone(),
        op_kind: "replay".to_string(),
        raw_tokens: estimated_saved,
        delivered_tokens: 0,
        is_recipe_replay: true,
        ..Default::default()
    });

    json!({
        "ok": true,
        "status": "replayed",
        "recipeKey": recipe.recipe_key,
        "intent": intent,
        "stepsExecuted": step_count,
        "healedSteps": healed_steps,
        "tokensSaved": estimated_saved,
        "hostFacts": build_tab_host_facts(surface_id, &effective_url)
    })
}

/// Saves a verified multi-step flow into `kite-ctx` `BrowserRecipeStore` for 0-token replay.
pub fn save_recipe_for_surface(
    surface_id: &str,
    intent: &str,
    route_pattern: Option<&str>,
    steps: Vec<BrowserActionStep>,
) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable" });
    };
    let (url, structure_hash, landmark_keys) = {
        let map = ax_index_map().lock().unwrap();
        if let Some(idx) = map.get(surface_id) {
            (
                idx.url.clone(),
                idx.structure_hash.clone(),
                idx.landmark_keys.clone(),
            )
        } else {
            (
                browser::surface_url_of(surface_id).unwrap_or_default(),
                String::new(),
                Vec::new(),
            )
        }
    };
    let origin = extract_origin(&url);
    let canonical_route = canonicalize_route(&url);
    let pattern = route_pattern
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&canonical_route)
        .to_string();

    let recipe = BrowserRecipe {
        recipe_key: BrowserRecipeStore::make_recipe_key(&origin, &pattern, intent),
        origin,
        route_pattern: pattern,
        structure_hash,
        landmark_keys,
        intent: intent.to_string(),
        steps,
        success_count: 1,
        failure_count: 0,
        consecutive_failures: 0,
        quarantined: false,
        last_verified_at: 0,
        expires_at: 0,
        created_at: 0,
    };

    match engine.browser_recipes().upsert_recipe(recipe) {
        Ok(saved) => json!({
            "ok": true,
            "recipeKey": saved.recipe_key,
            "origin": saved.origin,
            "routePattern": saved.route_pattern,
            "intent": saved.intent,
            "steps": saved.steps.len()
        }),
        Err(err) => json!({ "ok": false, "error": format!("Failed to save recipe: {err}") }),
    }
}

/// Unified high-level dispatcher shared by `kite_browser` MCP, `kite browser` CLI,
/// `dispatch_wire` GUI handler, and Tauri IPC commands.
pub async fn execute_browser_action(app: Option<&tauri::AppHandle>, request: &Value) -> Value {
    let action = request
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let session_id = request
        .get("sessionId")
        .or_else(|| request.get("session_id"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    let thread_id = request
        .get("threadId")
        .or_else(|| request.get("thread_id"))
        .and_then(Value::as_str)
        .map(|s| s.strip_prefix("thread:").unwrap_or(s));
    let creator_thread_id = thread_id.map(str::trim).filter(|s| !s.is_empty());
    let dock_owner_thread_id = creator_thread_id.map(crate::persist::resolve_dock_owner_thread_id);
    let agent = request
        .get("agent")
        .and_then(Value::as_str)
        .unwrap_or("browser-agent");
    let provider = request
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("local");
    let model = request
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("webview2-cdp");

    match action.as_str() {
        "discover" => {
            let extra_ports: Vec<u16> = request
                .get("ports")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|p| p as u16))
                        .collect()
                })
                .unwrap_or_default();
            let snippets: Vec<String> = request
                .get("terminalSnippets")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let open_urls = browser::all_open_surface_urls();
            let servers: Vec<DiscoveredServer> = tokio::task::spawn_blocking(move || {
                browser_discovery::discover_local_servers(&extra_ports, &snippets, &open_urls)
            })
            .await
            .unwrap_or_default();
            let engine_opt = crate::context_monitor::shared_context_engine().ok();
            let enriched_servers: Vec<Value> = servers
                .into_iter()
                .map(|srv| {
                    let origin = extract_origin(&srv.url);
                    let mut obj = serde_json::to_value(&srv).unwrap_or_else(|_| json!({}));
                    if let (Some(map), Some(eng)) = (obj.as_object_mut(), engine_opt.as_deref()) {
                        let known_routes = read_origin_atlas(eng, &origin)
                            .and_then(|v| v.get("routes").cloned())
                            .unwrap_or_else(|| json!([]));
                        let recipe_count = eng
                            .browser_recipes()
                            .list_for_origin(&origin)
                            .map(|r| r.len())
                            .unwrap_or(0);
                        map.insert("knownRoutes".to_string(), known_routes);
                        map.insert("recipeCount".to_string(), json!(recipe_count));
                    }
                    obj
                })
                .collect();
            let tabs = browser::list_surface_views(
                request
                    .get("workspaceId")
                    .or_else(|| request.get("workspace_id"))
                    .and_then(Value::as_str),
            );
            json!({
                "ok": true,
                "action": "discover",
                "servers": enriched_servers,
                "openTabs": tabs
            })
        }
        "tabs" => {
            let ws = request
                .get("workspaceId")
                .or_else(|| request.get("workspace_id"))
                .and_then(Value::as_str);
            json!({
                "ok": true,
                "action": "tabs",
                "tabs": browser::list_surface_views(ws)
            })
        }
        "takeover" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            match browser::request_agent_takeover(&sid, app) {
                Ok(view) => json!({ "ok": true, "action": "takeover", "surface": view }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "resume" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            match browser::resume_agent_control(&sid, dock_owner_thread_id.as_deref(), app) {
                Ok(view) => json!({ "ok": true, "action": "resume", "surface": view }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "open" => {
            let Some(url) = request.get("url").and_then(Value::as_str) else {
                return json!({ "ok": false, "error": "`open` requires `url`" });
            };
            let policy = cached_browser_policy();
            let discovered_ports = discovered_local_ports_for_url(url).await;
            match evaluate_navigation_url(url, &policy, &discovered_ports) {
                PolicyDecision::Allow => {}
                PolicyDecision::Deny { reason } => {
                    if let Some(sid) = explicit_surface_id(request) {
                        record_tab_blocked_origin(&sid, url);
                    }
                    return json!({ "ok": false, "blocked": true, "decision": "deny", "reason": reason });
                }
                PolicyDecision::Ask { reason, rule_hint } => {
                    let req_sid = explicit_surface_id(request);
                    if let Err(err_json) = await_policy_approval(
                        app,
                        ApprovalKind::Navigation,
                        url,
                        &rule_hint,
                        &reason,
                        req_sid.as_deref(),
                        dock_owner_thread_id.as_deref(),
                        request,
                    )
                    .await
                    {
                        if let Some(ref sid) = req_sid {
                            record_tab_blocked_origin(sid, &rule_hint);
                        }
                        return err_json;
                    }
                }
                PolicyDecision::PauseForUser { kind, reason } => {
                    return json!({
                        "ok": false,
                        "pausedForUser": true,
                        "sensitiveKind": kind,
                        "reason": reason
                    });
                }
            }

            let Some(app_handle) = app else {
                return json!({
                    "ok": false,
                    "error": "gui_unavailable: Kite Code desktop window must be running to open embedded browser tabs."
                });
            };
            let ws_id = request
                .get("workspaceId")
                .or_else(|| request.get("workspace_id"))
                .and_then(Value::as_str);
            let isolated = request
                .get("isolated")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let background = request
                .get("background")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let requested_sid = explicit_surface_id(request);
            let wait_until = request
                .get("waitUntil")
                .or_else(|| request.get("wait_until"))
                .and_then(Value::as_str)
                .unwrap_or("load");
            let wait_timeout_ms = request
                .get("timeoutMs")
                .or_else(|| request.get("timeout_ms"))
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_CDP_TIMEOUT_MS);
            let include_snapshot = request
                .get("includeSnapshot")
                .or_else(|| request.get("include_snapshot"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let quiet_overlay = request
                .get("quietOverlay")
                .or_else(|| request.get("quiet_overlay"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

            let _cdp_permit = browser_cdp_concurrency_semaphore().acquire().await.ok();
            match browser::open_or_navigate_agent_surface_for_creator(
                app_handle,
                requested_sid.as_deref(),
                url,
                ws_id,
                dock_owner_thread_id.as_deref(),
                creator_thread_id,
                !background,
                isolated,
            )
            .await
            {
                Ok((placement, webview, actually_revealed)) => {
                    let _surface_lease = browser::acquire_surface_cdp_lease(
                        app_handle,
                        &placement.surface_id,
                        &webview,
                    );
                    let _ = ensure_telemetry_attached(&placement.surface_id, &webview).await;
                    let explicit_viewport =
                        request.get("width").is_some() || request.get("height").is_some();
                    if background
                        || !actually_revealed
                        || explicit_viewport
                        || !browser::is_surface_attached_visible(&placement.surface_id)
                    {
                        let w = request
                            .get("width")
                            .and_then(Value::as_u64)
                            .unwrap_or(DEFAULT_EMULATED_WIDTH as u64)
                            as u32;
                        let h = request
                            .get("height")
                            .and_then(Value::as_u64)
                            .unwrap_or(DEFAULT_EMULATED_HEIGHT as u64)
                            as u32;
                        let mobile = request
                            .get("mobile")
                            .and_then(Value::as_bool)
                            .unwrap_or(w <= 500);
                        let is_auto_bg = !background
                            && !explicit_viewport
                            && (!actually_revealed
                                || !browser::is_surface_attached_visible(&placement.surface_id));
                        if is_auto_bg {
                            if let Ok(mut set) = auto_emulated_surfaces().lock() {
                                set.insert(placement.surface_id.clone());
                            }
                        }
                        let _ = set_viewport_emulation(&webview, w, h, mobile).await;
                        if is_auto_bg {
                            let still_tracked = auto_emulated_surfaces()
                                .lock()
                                .ok()
                                .is_some_and(|s| s.contains(&placement.surface_id));
                            if browser::is_surface_attached_visible(&placement.surface_id)
                                || !still_tracked
                            {
                                clear_viewport_emulation(
                                    &placement.surface_id,
                                    &webview,
                                    Some(app_handle),
                                )
                                .await;
                            }
                        } else if explicit_viewport {
                            browser::set_surface_emulated_viewport(
                                Some(app_handle),
                                &placement.surface_id,
                                Some((w, h, mobile)),
                            );
                        }
                    }
                    let navigated_ready = wait_for_navigation_ready(
                        &webview,
                        &placement.surface_id,
                        url,
                        wait_until,
                        wait_timeout_ms,
                    )
                    .await;
                    if quiet_overlay {
                        let _ = call_cdp(
                            &webview,
                            "Runtime.evaluate",
                            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                            1500,
                        )
                        .await;
                    } else if !background
                        && actually_revealed
                        && !browser::is_agent_takeover_requested(&placement.surface_id)
                    {
                        ensure_live_agent_lock_overlay_for_webview(
                            &webview,
                            &placement.surface_id,
                            None,
                        )
                        .await;
                    }
                    let (live_url, live_title) = read_page_meta(&webview).await;
                    if !live_title.trim().is_empty() {
                        browser::update_surface_title(&placement.surface_id, &live_title);
                    }
                    if !browser::is_agent_takeover_requested(&placement.surface_id) {
                        browser::set_browser_surface_agent_state(&placement.surface_id, false, None);
                    }
                    let effective_url = if live_url.is_empty() {
                        placement.url.clone()
                    } else {
                        live_url
                    };
                    let origin = extract_origin(&effective_url);
                    let route = canonicalize_route(&effective_url);
                    let engine_opt = crate::context_monitor::shared_context_engine().ok();
                    let available_recipes = engine_opt
                        .as_ref()
                        .and_then(|engine| {
                            engine
                                .browser_recipes()
                                .list_matching_recipes(&origin, &route)
                                .ok()
                        })
                        .unwrap_or_default();
                    let origin_atlas = engine_opt
                        .as_deref()
                        .and_then(|engine| read_origin_atlas(engine, &origin));
                    let snapshot = if include_snapshot {
                        let mode_raw = request
                            .get("mode")
                            .and_then(Value::as_str)
                            .unwrap_or("auto");
                        let filter_opts = SnapshotFilterOptions::from_request(request);
                        strip_nested_host_facts(
                            capture_ax_snapshot_with_options(
                                &webview,
                                &placement.surface_id,
                                session_id,
                                BrowserReadMode::from_str_lossy(mode_raw),
                                false,
                                filter_opts,
                                agent,
                                provider,
                                model,
                            )
                            .await
                            .ok(),
                        )
                    } else {
                        None
                    };
                    let refreshed_view = browser::list_surface_views(ws_id)
                        .into_iter()
                        .find(|v| v.get("surfaceId").and_then(Value::as_str) == Some(placement.surface_id.as_str()))
                        .unwrap_or(placement.view);
                    let mut open_resp = json!({
                        "ok": true,
                        "action": "open",
                        "surfaceId": placement.surface_id,
                        "isolated": placement.isolated,
                        "navigatedReady": navigated_ready,
                        "surface": refreshed_view,
                        "availableRecipes": available_recipes,
                        "snapshot": snapshot,
                        "hostFacts": build_tab_host_facts(&placement.surface_id, &effective_url)
                    });
                    if let (Some(nav_err), Some(obj)) = (
                        browser::surface_navigation_error(&placement.surface_id),
                        open_resp.as_object_mut(),
                    ) {
                        obj.insert("navigationError".to_string(), json!(nav_err));
                    }
                    if let (Some(atlas), Some(obj)) = (origin_atlas, open_resp.as_object_mut()) {
                        obj.insert("originAtlas".to_string(), atlas);
                    }
                    open_resp
                }
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "close" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            clear_surface_cdp_state(&sid);
            if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                let _ = engine.browser_cache().invalidate_tab(session_id, &sid);
            }
            if let Some(app_handle) = app {
                let _ = browser::close_surface_by_id(app_handle, &sid);
            }
            json!({ "ok": true, "action": "close", "surfaceId": sid, "closed": true })
        }
        "console" | "network" | "errors" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            let include_headers = request
                .get("includeHeaders")
                .or_else(|| request.get("include_headers"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let only_errors = request
                .get("onlyErrors")
                .or_else(|| request.get("only_errors"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

            enum TelemetrySlice {
                Console(Vec<ConsoleEntry>),
                Network(Vec<NetworkEntry>),
                Errors(Vec<ConsoleEntry>, Vec<NetworkEntry>),
            }

            let slice = {
                let map = telemetry_map().lock().unwrap();
                let Some(st) = map.get(&sid) else {
                    return json!({
                        "ok": true,
                        "action": action,
                        "surfaceId": sid,
                        "console": [],
                        "network": []
                    });
                };
                match action.as_str() {
                    "console" => TelemetrySlice::Console(st.console.iter().cloned().collect()),
                    "network" => TelemetrySlice::Network(st.network.iter().cloned().collect()),
                    _ => {
                        let (c_err, n_err) = st.errors_only();
                        TelemetrySlice::Errors(c_err, n_err)
                    }
                }
            };

            let current_url = browser::surface_url_of(&sid).unwrap_or_default();
            let origin = extract_origin(&current_url);
            match slice {
                TelemetrySlice::Console(entries) => {
                    let raw_json = serde_json::to_string(&entries).unwrap_or_default();
                    let deduped = dedup_console_entries(&entries);
                    let dedup_count_changed = deduped
                        .as_array()
                        .is_some_and(|arr| arr.len() < entries.len());
                    format_telemetry_action_response(
                        "console",
                        &sid,
                        &raw_json,
                        deduped,
                        &origin,
                        dedup_count_changed,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                    )
                }
                TelemetrySlice::Network(entries) => {
                    let raw_json = serde_json::to_string(&entries).unwrap_or_default();
                    let lean_payload =
                        build_lean_network_payload(&entries, include_headers, only_errors);
                    format_telemetry_action_response(
                        "network",
                        &sid,
                        &raw_json,
                        lean_payload,
                        &origin,
                        false,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                    )
                }
                TelemetrySlice::Errors(c_err, n_err) => {
                    let deduped_console = dedup_console_entries(&c_err);
                    let net_errors = if include_headers {
                        json!(n_err)
                    } else {
                        build_lean_network_payload(&n_err, false, true)
                            .get("entries")
                            .cloned()
                            .unwrap_or_else(|| json!([]))
                    };
                    json!({
                        "ok": true,
                        "action": "errors",
                        "surfaceId": sid,
                        "data": {
                            "consoleErrors": deduped_console,
                            "networkErrors": net_errors
                        }
                    })
                }
            }
        }
        "receipt" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            let current_url = browser::surface_url_of(&sid).unwrap_or_default();
            let cost_summary = crate::context_monitor::shared_context_engine()
                .ok()
                .and_then(|e| e.browser_cost().summary(Some(session_id), 10).ok());
            json!({
                "ok": true,
                "action": "receipt",
                "surfaceId": sid,
                "hostFacts": build_tab_host_facts(&sid, &current_url),
                "sessionCost": cost_summary.map(|c| c.session)
            })
        }
        "snapshot" | "act" | "batch" | "replay" | "save_recipe" | "screenshot" | "eval"
        | "emulate" | "storage" | "metrics" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required (call `open` or `tabs` first)" });
            };
            if action == "save_recipe" {
                let intent = request
                    .get("intent")
                    .and_then(Value::as_str)
                    .unwrap_or("unnamed_flow");
                let route_pattern = request
                    .get("routePattern")
                    .or_else(|| request.get("route_pattern"))
                    .and_then(Value::as_str);
                let steps: Vec<BrowserActionStep> = request
                    .get("steps")
                    .and_then(|v| serde_json::from_value(v.clone()).ok())
                    .unwrap_or_default();
                return save_recipe_for_surface(&sid, intent, route_pattern, steps);
            }

            let Some(app_handle) = app else {
                return json!({ "ok": false, "error": "gui_unavailable: Kite Code desktop app must be running" });
            };
            let Some(webview) = browser::webview_for_surface(app_handle, &sid) else {
                return json!({ "ok": false, "error": format!("browser_not_found: no live webview for `{sid}`") });
            };

            // Acquire global CDP concurrency slot and RAII surface wake/re-suspend lease
            // for heavy WebView2 actions. `eval` acquires both AFTER policy approval so
            // waiting on human confirmation never holds a concurrency slot or keeps tabs awake.
            let _cdp_permit = if action != "eval" {
                browser_cdp_concurrency_semaphore().acquire().await.ok()
            } else {
                None
            };
            let _surface_lease = if action != "eval" {
                Some(browser::acquire_surface_cdp_lease(app_handle, &sid, &webview))
            } else {
                None
            };

            match action.as_str() {
                "snapshot" => {
                    let mode_raw = request
                        .get("mode")
                        .and_then(Value::as_str)
                        .unwrap_or("auto");
                    let fresh = request.get("fresh").and_then(Value::as_bool).unwrap_or(false);
                    let filter_opts = SnapshotFilterOptions::from_request(request);
                    match capture_ax_snapshot_with_options(
                        &webview,
                        &sid,
                        session_id,
                        BrowserReadMode::from_str_lossy(mode_raw),
                        fresh,
                        filter_opts,
                        agent,
                        provider,
                        model,
                    )
                    .await
                    {
                        Ok(val) => val,
                        Err(err) => json!({ "ok": false, "error": err }),
                    }
                }
                "act" => {
                    let step = request.get("step").unwrap_or(request);
                    let current_url = browser::surface_url_of(&sid).unwrap_or_default();
                    let quiet_overlay = request
                        .get("quietOverlay")
                        .or_else(|| request.get("quiet_overlay"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let op_name = step
                        .get("op")
                        .or_else(|| step.get("action"))
                        .and_then(Value::as_str)
                        .unwrap_or("act");
                    let banner_label = format_step_overlay_label(&sid, op_name, step);
                    let target_summary = resolve_step_target_display_name(&sid, step)
                        .or_else(|| step.get("selector").and_then(Value::as_str).map(str::to_string))
                        .or_else(|| step.get("ref").and_then(Value::as_str).map(str::to_string))
                        .unwrap_or_default();
                    let act_started = Instant::now();
                    browser::set_browser_surface_agent_state(&sid, true, Some(&banner_label));
                    emit_browser_agent_step(
                        app,
                        &sid,
                        0,
                        1,
                        op_name,
                        &banner_label,
                        "running",
                        0,
                        &target_summary,
                    );
                    if quiet_overlay {
                        let _ = call_cdp(
                            &webview,
                            "Runtime.evaluate",
                            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                            1500,
                        )
                        .await;
                    }
                    let act_res = execute_single_step_with_overlay(
                        &webview,
                        &sid,
                        step,
                        Some(&banner_label),
                        quiet_overlay,
                        app,
                    )
                    .await;
                    browser::set_browser_surface_agent_state(&sid, false, None);
                    emit_browser_agent_step(
                        app,
                        &sid,
                        0,
                        1,
                        op_name,
                        &banner_label,
                        if act_res.is_ok() { "done" } else { "error" },
                        act_started.elapsed().as_millis() as u64,
                        &target_summary,
                    );
                    match act_res {
                        Ok(mut res) => {
                            let origin = extract_origin(&current_url);
                            let mut extract_compressed = false;
                            if res.get("op").and_then(Value::as_str) == Some("extract") {
                                if let Some(val) = res.get("value").cloned() {
                                    let (comp_val, ccr_h) = compress_browser_value_payload(
                                        val.clone(),
                                        "extract",
                                        session_id,
                                        agent,
                                        provider,
                                        model,
                                        &origin,
                                    );
                                    extract_compressed = comp_val != val;
                                    if let Some(obj) = res.as_object_mut() {
                                        obj.insert("value".to_string(), comp_val);
                                        if let Some(h) = ccr_h {
                                            obj.insert("ccrHash".to_string(), json!(h));
                                        }
                                    }
                                }
                            }
                            if !extract_compressed {
                                if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                                    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                                        session_id: session_id.to_string(),
                                        thread_id: thread_id.map(str::to_string),
                                        agent: agent.to_string(),
                                        provider: provider.to_string(),
                                        model: model.to_string(),
                                        origin,
                                        op_kind: "act".to_string(),
                                        raw_tokens: 0,
                                        delivered_tokens: 0,
                                        ..Default::default()
                                    });
                                }
                            }
                            json!({
                                "ok": true,
                                "action": "act",
                                "surfaceId": sid,
                                "result": res,
                                "hostFacts": build_tab_host_facts(&sid, &current_url)
                            })
                        }
                        Err(err) => json!({
                            "ok": false,
                            "action": "act",
                            "surfaceId": sid,
                            "error": err,
                            "hostFacts": build_tab_host_facts(&sid, &current_url)
                        }),
                    }
                }
                "batch" => {
                    let steps = request
                        .get("steps")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    let include_snap = request
                        .get("includeSnapshot")
                        .or_else(|| request.get("include_snapshot"))
                        .and_then(Value::as_bool)
                        .unwrap_or(true);
                    let auto_save_intent = request
                        .get("autoSaveIntent")
                        .or_else(|| request.get("auto_save_intent"))
                        .or_else(|| request.get("intent"))
                        .and_then(Value::as_str);
                    let quiet_overlay = request
                        .get("quietOverlay")
                        .or_else(|| request.get("quiet_overlay"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    execute_batch(
                        &webview,
                        &sid,
                        session_id,
                        &steps,
                        include_snap,
                        auto_save_intent,
                        quiet_overlay,
                        agent,
                        provider,
                        model,
                        app,
                    )
                    .await
                }
                "replay" => {
                    let intent = request
                        .get("intent")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let quiet_overlay = request
                        .get("quietOverlay")
                        .or_else(|| request.get("quiet_overlay"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let params: HashMap<String, String> = request
                        .get("params")
                        .and_then(Value::as_object)
                        .map(|obj| {
                            obj.iter()
                                .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                                .collect()
                        })
                        .unwrap_or_default();
                    replay_recipe_on_surface(
                        &webview,
                        &sid,
                        session_id,
                        intent,
                        &params,
                        quiet_overlay,
                        agent,
                        provider,
                        model,
                        app,
                    )
                    .await
                }
                "screenshot" => {
                    let fmt = request
                        .get("format")
                        .and_then(Value::as_str)
                        .unwrap_or("jpeg");
                    let quality = request.get("quality").and_then(Value::as_u64).unwrap_or(78) as u8;
                    let full_page = request
                        .get("fullPage")
                        .or_else(|| request.get("full_page"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let dedup = request.get("dedup").and_then(Value::as_bool).unwrap_or(true);
                    let annotate = request.get("annotate").and_then(Value::as_bool).unwrap_or(false);
                    let max_edge = request
                        .get("maxEdge")
                        .or_else(|| request.get("max_edge"))
                        .and_then(Value::as_f64)
                        .unwrap_or(1024.0);
                    let full_resolution = request
                        .get("fullResolution")
                        .or_else(|| request.get("full_resolution"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let hide_agent_overlay = !request
                        .get("preserveOverlay")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    match capture_screenshot_with_options(
                        &webview,
                        &sid,
                        session_id,
                        ScreenshotOptions {
                            format: fmt,
                            quality,
                            full_page,
                            dedup,
                            annotate,
                            max_edge,
                            full_resolution,
                            record_cost: true,
                            hide_agent_overlay,
                            agent,
                            provider,
                            model,
                        },
                    )
                    .await
                    {
                        Ok(val) => val,
                        Err(err) => json!({ "ok": false, "error": err }),
                    }
                }
                "eval" => {
                    let Some(script) = request
                        .get("script")
                        .or_else(|| request.get("expression"))
                        .and_then(Value::as_str)
                    else {
                        return json!({ "ok": false, "error": "`eval` requires `script`" });
                    };
                    let url = browser::surface_url_of(&sid).unwrap_or_default();
                    let policy = cached_browser_policy();
                    match evaluate_js_eval(&url, &policy) {
                        PolicyDecision::Allow => {}
                        PolicyDecision::Deny { reason } => {
                            record_tab_blocked_origin(&sid, &url);
                            return json!({ "ok": false, "blocked": true, "decision": "deny", "reason": reason });
                        }
                        PolicyDecision::Ask { reason, rule_hint } => {
                            if let Err(err_json) = await_policy_approval(
                                app,
                                ApprovalKind::JsEval,
                                &url,
                                &rule_hint,
                                &reason,
                                Some(&sid),
                                dock_owner_thread_id.as_deref(),
                                request,
                            )
                            .await
                            {
                                record_tab_blocked_origin(&sid, &rule_hint);
                                return err_json;
                            }
                        }
                        PolicyDecision::PauseForUser { kind, reason } => {
                            return json!({
                                "ok": false,
                                "pausedForUser": true,
                                "sensitiveKind": kind,
                                "reason": reason
                            });
                        }
                    }
                    let _cdp_permit = browser_cdp_concurrency_semaphore().acquire().await.ok();
                    let _surface_lease =
                        browser::acquire_surface_cdp_lease(app_handle, &sid, &webview);
                    match call_cdp(
                        &webview,
                        "Runtime.evaluate",
                        json!({ "expression": script, "returnByValue": true, "awaitPromise": true }),
                        DEFAULT_CDP_TIMEOUT_MS,
                    )
                    .await
                    {
                        Ok(res) => {
                            let val = res
                                .get("result")
                                .and_then(|r| r.get("value"))
                                .cloned()
                                .unwrap_or(Value::Null);
                            let origin = extract_origin(&url);
                            let (comp_val, ccr_hash) = compress_browser_value_payload(
                                val,
                                "eval",
                                session_id,
                                agent,
                                provider,
                                model,
                                &origin,
                            );
                            let mut resp = json!({
                                "ok": true,
                                "action": "eval",
                                "surfaceId": sid,
                                "value": comp_val,
                                "hostFacts": build_tab_host_facts(&sid, &url)
                            });
                            if let (Some(h), Some(obj)) = (ccr_hash, resp.as_object_mut()) {
                                obj.insert("ccrHash".to_string(), json!(h));
                            }
                            resp
                        }
                        Err(err) => json!({ "ok": false, "error": err }),
                    }
                }
                "emulate" => {
                    let reset = request
                        .get("reset")
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let color_scheme = request
                        .get("colorScheme")
                        .or_else(|| request.get("color_scheme"))
                        .and_then(Value::as_str);
                    let reduced_motion = request
                        .get("reducedMotion")
                        .or_else(|| request.get("reduced_motion"))
                        .and_then(Value::as_str);
                    let offline = request.get("offline").and_then(Value::as_bool);
                    let latency_ms = request
                        .get("latencyMs")
                        .or_else(|| request.get("latency_ms"))
                        .and_then(Value::as_f64);
                    let download_kbps = request
                        .get("downloadKbps")
                        .or_else(|| request.get("download_kbps"))
                        .and_then(Value::as_f64);
                    let upload_kbps = request
                        .get("uploadKbps")
                        .or_else(|| request.get("upload_kbps"))
                        .and_then(Value::as_f64);

                    let mut applied = Vec::new();
                    if reset {
                        let _ = call_cdp(
                            &webview,
                            "Emulation.setEmulatedMedia",
                            json!({ "media": "", "features": [] }),
                            2500,
                        )
                        .await;
                        let _ = call_cdp(
                            &webview,
                            "Network.emulateNetworkConditions",
                            json!({
                                "offline": false,
                                "latency": 0,
                                "downloadThroughput": -1,
                                "uploadThroughput": -1
                            }),
                            2500,
                        )
                        .await;
                        applied.push("reset");
                    } else {
                        let features = build_emulate_media_features(color_scheme, reduced_motion);
                        if !features.is_empty() {
                            if let Err(err) = call_cdp(
                                &webview,
                                "Emulation.setEmulatedMedia",
                                json!({ "features": features }),
                                2500,
                            )
                            .await
                            {
                                return json!({ "ok": false, "error": err });
                            }
                            applied.push("media");
                        }
                        if offline.is_some()
                            || latency_ms.is_some()
                            || download_kbps.is_some()
                            || upload_kbps.is_some()
                        {
                            let dl_bps = download_kbps
                                .map(|kbps| (kbps.max(0.0) * 1024.0) / 8.0)
                                .unwrap_or(-1.0);
                            let ul_bps = upload_kbps
                                .map(|kbps| (kbps.max(0.0) * 1024.0) / 8.0)
                                .unwrap_or(-1.0);
                            if let Err(err) = call_cdp(
                                &webview,
                                "Network.emulateNetworkConditions",
                                json!({
                                    "offline": offline.unwrap_or(false),
                                    "latency": latency_ms.unwrap_or(0.0).max(0.0),
                                    "downloadThroughput": dl_bps,
                                    "uploadThroughput": ul_bps
                                }),
                                2500,
                            )
                            .await
                            {
                                return json!({ "ok": false, "error": err });
                            }
                            applied.push("network");
                        }
                    }
                    let url = browser::surface_url_of(&sid).unwrap_or_default();
                    json!({
                        "ok": true,
                        "action": "emulate",
                        "surfaceId": sid,
                        "applied": applied,
                        "colorScheme": color_scheme,
                        "reducedMotion": reduced_motion,
                        "offline": offline,
                        "latencyMs": latency_ms,
                        "hostFacts": build_tab_host_facts(&sid, &url)
                    })
                }
                "storage" => {
                    let op = request
                        .get("op")
                        .and_then(Value::as_str)
                        .unwrap_or("get")
                        .to_ascii_lowercase();
                    let kind = request
                        .get("kind")
                        .and_then(Value::as_str)
                        .unwrap_or("all")
                        .to_ascii_lowercase();
                    let url = browser::surface_url_of(&sid).unwrap_or_default();
                    if op == "clear" {
                        let clear_cookies = matches!(kind.as_str(), "all" | "cookies");
                        let clear_web = matches!(kind.as_str(), "all" | "local" | "session");
                        if clear_cookies {
                            let _ = call_cdp(&webview, "Network.clearBrowserCookies", json!({}), 3000).await;
                        }
                        if clear_web {
                            let expr = match kind.as_str() {
                                "local" => "(() => { try { localStorage.clear(); } catch {} return true; })()",
                                "session" => "(() => { try { sessionStorage.clear(); } catch {} return true; })()",
                                _ => CLEAR_WEB_STORAGE_JS,
                            };
                            let _ = call_cdp(
                                &webview,
                                "Runtime.evaluate",
                                json!({ "expression": expr, "returnByValue": true }),
                                2500,
                            )
                            .await;
                        }
                        json!({
                            "ok": true,
                            "action": "storage",
                            "op": "clear",
                            "kind": kind,
                            "surfaceId": sid,
                            "cleared": true,
                            "hostFacts": build_tab_host_facts(&sid, &url)
                        })
                    } else {
                        let cookies_list = if matches!(kind.as_str(), "all" | "cookies") {
                            call_cdp(&webview, "Network.getCookies", json!({}), 3000)
                                .await
                                .ok()
                                .and_then(|v| v.get("cookies").and_then(Value::as_array).cloned())
                                .unwrap_or_default()
                                .into_iter()
                                .take(50)
                                .map(|c| {
                                    let name = c.get("name").and_then(Value::as_str).unwrap_or("");
                                    json!({
                                        "name": name,
                                        "domain": c.get("domain").and_then(Value::as_str).unwrap_or(""),
                                        "path": c.get("path").and_then(Value::as_str).unwrap_or("/"),
                                        "httpOnly": c.get("httpOnly").and_then(Value::as_bool).unwrap_or(false),
                                        "secure": c.get("secure").and_then(Value::as_bool).unwrap_or(false),
                                        "value": "[REDACTED]"
                                    })
                                })
                                .collect::<Vec<_>>()
                        } else {
                            Vec::new()
                        };
                        let web_parsed = if matches!(kind.as_str(), "all" | "local" | "session") {
                            call_cdp(
                                &webview,
                                "Runtime.evaluate",
                                json!({ "expression": READ_WEB_STORAGE_JS, "returnByValue": true }),
                                2500,
                            )
                            .await
                            .ok()
                            .and_then(|v| {
                                v.get("result")
                                    .and_then(|r| r.get("value"))
                                    .and_then(Value::as_str)
                                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
                            })
                            .unwrap_or_else(|| json!({}))
                        } else {
                            json!({})
                        };
                        let local_entries = if matches!(kind.as_str(), "all" | "local") {
                            redact_storage_entries(
                                web_parsed
                                    .get("localStorage")
                                    .and_then(Value::as_array)
                                    .map(Vec::as_slice)
                                    .unwrap_or(&[]),
                            )
                        } else {
                            Vec::new()
                        };
                        let session_entries = if matches!(kind.as_str(), "all" | "session") {
                            redact_storage_entries(
                                web_parsed
                                    .get("sessionStorage")
                                    .and_then(Value::as_array)
                                    .map(Vec::as_slice)
                                    .unwrap_or(&[]),
                            )
                        } else {
                            Vec::new()
                        };
                        json!({
                            "ok": true,
                            "action": "storage",
                            "op": "get",
                            "kind": kind,
                            "surfaceId": sid,
                            "origin": web_parsed.get("origin").and_then(Value::as_str).unwrap_or(""),
                            "cookies": cookies_list,
                            "localStorage": local_entries,
                            "sessionStorage": session_entries,
                            "hostFacts": build_tab_host_facts(&sid, &url)
                        })
                    }
                }
                "metrics" => {
                    let _ = call_cdp(&webview, "Performance.enable", json!({}), 2000).await;
                    let perf_raw = call_cdp(&webview, "Performance.getMetrics", json!({}), 2500)
                        .await
                        .unwrap_or_else(|_| json!({}));
                    let mut metric_map = HashMap::<String, f64>::new();
                    if let Some(arr) = perf_raw.get("metrics").and_then(Value::as_array) {
                        for item in arr {
                            if let (Some(name), Some(val)) = (
                                item.get("name").and_then(Value::as_str),
                                item.get("value").and_then(Value::as_f64),
                            ) {
                                metric_map.insert(name.to_string(), val);
                            }
                        }
                    }
                    let timing = call_cdp(
                        &webview,
                        "Runtime.evaluate",
                        json!({ "expression": READ_PERFORMANCE_TIMING_JS, "returnByValue": true }),
                        2500,
                    )
                    .await
                    .ok()
                    .and_then(|v| {
                        v.get("result")
                            .and_then(|r| r.get("value"))
                            .and_then(Value::as_str)
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    })
                    .unwrap_or_else(|| json!({}));
                    let url = browser::surface_url_of(&sid).unwrap_or_default();
                    let js_heap_used_mb = metric_map
                        .get("JSHeapUsedSize")
                        .map(|b| ((*b / (1024.0 * 1024.0)) * 100.0).round() / 100.0);
                    let js_heap_total_mb = metric_map
                        .get("JSHeapTotalSize")
                        .map(|b| ((*b / (1024.0 * 1024.0)) * 100.0).round() / 100.0);
                    let script_duration_ms = metric_map
                        .get("ScriptDuration")
                        .map(|s| (*s * 1000.0).round());
                    json!({
                        "ok": true,
                        "action": "metrics",
                        "surfaceId": sid,
                        "metrics": {
                            "domNodes": timing.get("domNodes").and_then(Value::as_u64).or_else(|| metric_map.get("Nodes").map(|v| *v as u64)),
                            "jsHeapUsedMB": js_heap_used_mb,
                            "jsHeapTotalMB": js_heap_total_mb,
                            "layoutCount": metric_map.get("LayoutCount").map(|v| *v as u64),
                            "recalcStyleCount": metric_map.get("RecalcStyleCount").map(|v| *v as u64),
                            "scriptDurationMs": script_duration_ms,
                            "ttfbMs": timing.get("ttfbMs").cloned().unwrap_or(Value::Null),
                            "fcpMs": timing.get("fcpMs").cloned().unwrap_or(Value::Null),
                            "lcpMs": timing.get("lcpMs").cloned().unwrap_or(Value::Null),
                            "domContentLoadedMs": timing.get("domContentLoadedMs").cloned().unwrap_or(Value::Null),
                            "loadEventMs": timing.get("loadEventMs").cloned().unwrap_or(Value::Null),
                        },
                        "hostFacts": build_tab_host_facts(&sid, &url)
                    })
                }
                _ => json!({ "ok": false, "error": format!("Unsupported action `{action}`") }),
            }
        }
        other => json!({
            "ok": false,
            "error": format!("Unknown kite_browser action `{other}`. Valid actions: discover, tabs, open, close, snapshot, act, batch, replay, save_recipe, console, network, errors, screenshot, eval, emulate, storage, metrics, takeover, resume, receipt.")
        }),
    }
}

fn explicit_surface_id(request: &Value) -> Option<String> {
    request
        .get("surfaceId")
        .or_else(|| request.get("surface_id"))
        .or_else(|| request.get("tab_id"))
        .or_else(|| request.get("tabId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

fn resolve_surface_id(request: &Value) -> Option<String> {
    explicit_surface_id(request).or_else(browser::most_recent_surface_id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cdp_ax_tree_assigns_refs_and_redacts_passwords() {
        let sample = json!({
            "nodes": [
                {
                    "nodeId": "1",
                    "ignored": false,
                    "role": { "value": "RootWebArea" },
                    "name": { "value": "Checkout" },
                    "childIds": ["2", "3"]
                },
                {
                    "nodeId": "2",
                    "ignored": false,
                    "role": { "value": "main" },
                    "name": { "value": "" },
                    "childIds": ["4", "5", "6"]
                },
                {
                    "nodeId": "3",
                    "ignored": true,
                    "role": { "value": "generic" },
                    "childIds": []
                },
                {
                    "nodeId": "4",
                    "ignored": false,
                    "backendDOMNodeId": 101,
                    "role": { "value": "textbox" },
                    "name": { "value": "Password" },
                    "value": { "value": "super-secret-123" },
                    "properties": [{ "name": "inputType", "value": { "value": "password" } }],
                    "childIds": []
                },
                {
                    "nodeId": "5",
                    "ignored": false,
                    "backendDOMNodeId": 102,
                    "role": { "value": "button" },
                    "name": { "value": "Submit Order" },
                    "childIds": []
                },
                {
                    "nodeId": "6",
                    "ignored": false,
                    "role": { "value": "heading" },
                    "name": { "value": "Order Summary" },
                    "childIds": []
                }
            ]
        });

        let (nodes, index, text) =
            parse_cdp_ax_tree(&sample, "http://localhost:5173/checkout", "Checkout", false);
        assert!(nodes.len() >= 4);
        assert!(!text.contains("super-secret-123"));
        assert!(text.contains("[REDACTED]"));
        assert!(text.contains("button \"Submit Order\" [ref=e"));
        assert!(index.landmark_keys.contains(&"main".to_string()));

        let by_loc = resolve_locator_in_index(
            &index,
            None,
            Some(&LocatorSpec {
                role: "button".to_string(),
                name: "Submit Order".to_string(),
                landmark: Some("main".to_string()),
                stable_key: None,
                css_fallback: None,
            }),
        );
        assert!(by_loc.is_some());
        assert_eq!(by_loc.unwrap().backend_dom_node_id, Some(102));

        let by_ref = resolve_locator_in_index(&index, Some(&format!("@{}", by_loc.unwrap().ref_id)), None);
        assert_eq!(by_ref.unwrap().backend_dom_node_id, Some(102));
    }

    #[test]
    fn telemetry_ring_buffers_bound_entries_and_scrub_secrets() {
        let sid = "test-cdp-telemetry-1";
        clear_surface_cdp_state(sid);

        ingest_cdp_event(
            sid,
            "Runtime.consoleAPICalled",
            &json!({
                "type": "error",
                "args": [{ "value": "Auth failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb" }]
            }),
        );
        ingest_cdp_event(
            sid,
            "Network.requestWillBeSent",
            &json!({
                "requestId": "req-1",
                "type": "XHR",
                "request": {
                    "url": "http://localhost:5173/api/orders",
                    "method": "POST",
                    "headers": {
                        "Authorization": "Bearer secret-token-value",
                        "Content-Type": "application/json"
                    }
                }
            }),
        );
        ingest_cdp_event(
            sid,
            "Network.responseReceived",
            &json!({
                "requestId": "req-1",
                "response": {
                    "status": 500,
                    "statusText": "Internal Server Error",
                    "mimeType": "application/json",
                    "headers": { "Set-Cookie": "sid=xyz" }
                }
            }),
        );

        let (c_err, n_err) = telemetry_map()
            .lock()
            .unwrap()
            .get(sid)
            .unwrap()
            .errors_only();
        assert_eq!(c_err.len(), 1);
        assert!(!c_err[0].text.contains("eyJhbGci"));
        assert!(c_err[0].text.contains("[REDACTED]"));
        assert_eq!(n_err.len(), 1);
        assert_eq!(n_err[0].status, Some(500));
        assert_eq!(
            n_err[0].request_headers.get("Authorization").and_then(Value::as_str),
            Some("[REDACTED]")
        );
        assert_eq!(
            n_err[0].response_headers.get("Set-Cookie").and_then(Value::as_str),
            Some("[REDACTED]")
        );

        ingest_cdp_event(
            sid,
            "Page.javascriptDialogOpening",
            &json!({
                "type": "confirm",
                "message": "Delete Bearer secret-token-value?",
                "url": "http://localhost:5173/admin"
            }),
        );
        let facts_open = build_tab_host_facts(sid, "http://localhost:5173/admin");
        assert_eq!(facts_open["activeDialog"]["dialogType"], "confirm");
        assert!(facts_open["activeDialog"]["message"]
            .as_str()
            .unwrap()
            .contains("[REDACTED]"));

        ingest_cdp_event(sid, "Page.javascriptDialogClosed", &json!({}));
        let facts_closed = build_tab_host_facts(sid, "http://localhost:5173/admin");
        assert!(facts_closed["activeDialog"].is_null());

        clear_surface_cdp_state(sid);
    }

    #[test]
    fn finalizes_ax_tree_by_culling_occluded_widgets_and_merging_non_aria_clickables() {
        let sample = json!({
            "nodes": [
                {
                    "nodeId": "1",
                    "ignored": false,
                    "role": { "value": "RootWebArea" },
                    "name": { "value": "App" },
                    "childIds": ["2"]
                },
                {
                    "nodeId": "2",
                    "ignored": false,
                    "role": { "value": "main" },
                    "name": { "value": "" },
                    "childIds": ["3", "4"]
                },
                {
                    "nodeId": "3",
                    "ignored": false,
                    "backendDOMNodeId": 201,
                    "role": { "value": "button" },
                    "name": { "value": "Primary CTA" },
                    "childIds": []
                },
                {
                    "nodeId": "4",
                    "ignored": false,
                    "backendDOMNodeId": 202,
                    "role": { "value": "button" },
                    "name": { "value": "Covered CTA" },
                    "childIds": []
                }
            ]
        });
        let (nodes, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:5173/", "App", false);
        let rects = vec![
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Primary CTA".to_string(),
                tag: "button".to_string(),
                css_selector: "#primary-cta".to_string(),
                x: 10.0,
                y: 10.0,
                width: 120.0,
                height: 32.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: false,
                landmark: None,
            },
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Covered CTA".to_string(),
                tag: "button".to_string(),
                css_selector: "#covered-cta".to_string(),
                x: 10.0,
                y: 60.0,
                width: 120.0,
                height: 32.0,
                in_viewport: true,
                occluded: true,
                clickable_non_aria: false,
                landmark: None,
            },
            DomInteractiveRect {
                role: "clickable".to_string(),
                name: "Widget Card".to_string(),
                tag: "div".to_string(),
                css_selector: "[data-testid=\"widget-card\"]".to_string(),
                x: 160.0,
                y: 10.0,
                width: 200.0,
                height: 80.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: true,
                landmark: None,
            },
        ];

        let (final_nodes, final_idx, final_text) =
            finalize_ax_with_dom_geometry(nodes, &idx, &rects);
        assert!(!final_text.contains("Covered CTA"));
        assert!(final_text.contains("Primary CTA"));
        assert!(final_text.contains("clickable \"Widget Card\""));
        let widget_ref = resolve_locator_in_index(
            &final_idx,
            None,
            Some(&LocatorSpec {
                role: "clickable".to_string(),
                name: "Widget Card".to_string(),
                landmark: None,
                stable_key: None,
                css_fallback: None,
            }),
        )
        .expect("widget clickable indexed");
        assert_eq!(
            widget_ref.css_fallback.as_deref(),
            Some("[data-testid=\"widget-card\"]")
        );
        assert!(final_nodes.iter().any(|n| n.name == "Widget Card"));
    }

    #[test]
    fn verifies_runtime_binding_stop_nonce_triggers_takeover_only_on_match() {
        let sid = "agent-binding-stop-test";
        let _ = browser::open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "agent-desc-binding",
            "url": "http://localhost:3000/",
            "visible": false,
            "ownerKind": "agent",
            "bounds": { "x": 0.0, "y": 40.0, "width": 800.0, "height": 600.0 }
        }))
        .unwrap();
        let nonce = get_or_create_overlay_stop_nonce(sid);
        assert!(!browser::is_agent_takeover_requested(sid));

        // Mismatched nonce or wrong binding name must be ignored.
        ingest_cdp_event(
            sid,
            "Runtime.bindingCalled",
            &json!({ "name": "__kiteAgentControl", "payload": "stop:wrong-nonce" }),
        );
        assert!(!browser::is_agent_takeover_requested(sid));

        // Exact nonce triggers native agent takeover immediately.
        ingest_cdp_event(
            sid,
            "Runtime.bindingCalled",
            &json!({ "name": "__kiteAgentControl", "payload": format!("stop:{nonce}") }),
        );
        assert!(browser::is_agent_takeover_requested(sid));

        clear_surface_cdp_state(sid);
    }

    #[test]
    fn formats_human_friendly_overlay_labels_without_raw_technical_ids() {
        let sid = "overlay-label-test";
        let click_named = format_step_overlay_label(
            sid,
            "click",
            &json!({ "locator": { "name": "Opportunities" }, "selector": "#nav-opps" }),
        );
        assert_eq!(click_named, "Clicking \"Opportunities\"");
        assert!(!click_named.contains("#nav-opps"));

        let click_ref_only = format_step_overlay_label(
            sid,
            "click",
            &json!({ "ref": "e10", "selector": "#inc-btn" }),
        );
        assert_eq!(click_ref_only, "Clicking…");
        assert!(!click_ref_only.contains("e10"));
        assert!(!click_ref_only.contains("#inc-btn"));

        let wait_lbl = format_step_overlay_label(sid, "wait_for", &json!({ "text": "Done" }));
        assert_eq!(wait_lbl, "Checking page…");
        assert!(!wait_lbl.contains("wait_for"));

        let fill_lbl = format_step_overlay_label(sid, "fill", &json!({ "value": "secret" }));
        assert_eq!(fill_lbl, "Typing…");
        assert!(!fill_lbl.contains("secret"));
    }

    #[test]
    fn detects_resize_reset_variants_cleanly() {
        assert!(is_resize_reset(&json!({ "op": "resize", "reset": true })));
        assert!(is_resize_reset(&json!({ "op": "resize", "width": 0 })));
        assert!(is_resize_reset(&json!({ "op": "resize", "mode": "desktop" })));
        assert!(is_resize_reset(&json!({ "op": "resize", "mode": "reset" })));
        assert!(is_resize_reset(&json!({ "op": "resize", "mode": "native" })));
        assert!(!is_resize_reset(&json!({ "op": "resize", "width": 390, "height": 844 })));
        assert!(!is_resize_reset(&json!({ "op": "resize", "mode": "desktop", "width": 1280 })));
    }

    #[test]
    fn explicit_surface_id_handles_camel_and_snake_case_aliases() {
        assert_eq!(
            explicit_surface_id(&json!({ "surfaceId": "tab-1" })).as_deref(),
            Some("tab-1")
        );
        assert_eq!(
            explicit_surface_id(&json!({ "surface_id": "tab-snake" })).as_deref(),
            Some("tab-snake")
        );
        assert_eq!(
            explicit_surface_id(&json!({ "tab_id": "tab-legacy" })).as_deref(),
            Some("tab-legacy")
        );
        assert_eq!(
            explicit_surface_id(&json!({ "tabId": "tab-camel" })).as_deref(),
            Some("tab-camel")
        );
        assert_eq!(explicit_surface_id(&json!({ "surface_id": "   " })), None);
        assert_eq!(explicit_surface_id(&json!({ "url": "http://localhost:3000" })), None);
    }

    #[test]
    fn filter_snapshot_nodes_applies_scope_viewport_query_and_max_nodes() {
        let sample = json!({
            "nodes": [
                {
                    "nodeId": "1",
                    "role": { "value": "RootWebArea" },
                    "name": { "value": "CRM App" },
                    "childIds": ["2", "3"]
                },
                {
                    "nodeId": "2",
                    "role": { "value": "navigation" },
                    "name": { "value": "Sidebar" },
                    "childIds": ["4"]
                },
                {
                    "nodeId": "4",
                    "role": { "value": "link" },
                    "name": { "value": "Settings" },
                    "childIds": []
                },
                {
                    "nodeId": "3",
                    "role": { "value": "main" },
                    "name": { "value": "Workspace" },
                    "childIds": ["5", "6", "7"]
                },
                {
                    "nodeId": "5",
                    "role": { "value": "button" },
                    "name": { "value": "Create Lead" },
                    "childIds": []
                },
                {
                    "nodeId": "6",
                    "role": { "value": "button" },
                    "name": { "value": "Create Deal" },
                    "childIds": []
                },
                {
                    "nodeId": "7",
                    "role": { "value": "button" },
                    "name": { "value": "Footer Archive" },
                    "childIds": []
                }
            ]
        });
        let (nodes, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:5173/crm", "CRM", false);
        let rects = vec![
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Create Lead".to_string(),
                tag: "button".to_string(),
                css_selector: "#create-lead".to_string(),
                x: 100.0,
                y: 80.0,
                width: 110.0,
                height: 32.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: false,
                landmark: Some("main".to_string()),
            },
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Create Deal".to_string(),
                tag: "button".to_string(),
                css_selector: "#create-deal".to_string(),
                x: 240.0,
                y: 80.0,
                width: 110.0,
                height: 32.0,
                in_viewport: true,
                occluded: false,
                clickable_non_aria: false,
                landmark: Some("main".to_string()),
            },
            DomInteractiveRect {
                role: "button".to_string(),
                name: "Footer Archive".to_string(),
                tag: "button".to_string(),
                css_selector: "#footer-archive".to_string(),
                x: 100.0,
                y: 1900.0,
                width: 110.0,
                height: 32.0,
                in_viewport: false,
                occluded: false,
                clickable_non_aria: false,
                landmark: Some("main".to_string()),
            },
        ];
        let (final_nodes, final_idx, _) = finalize_ax_with_dom_geometry(nodes, &idx, &rects);

        let (scoped, omitted) = filter_snapshot_nodes(
            &final_nodes,
            &final_idx,
            &SnapshotFilterOptions {
                scope: Some("main".to_string()),
                viewport_only: true,
                query: Some("create".to_string()),
                max_nodes: Some(1),
            },
        );
        assert_eq!(scoped.len(), 1);
        assert_eq!(scoped[0].name, "Create Lead");
        assert_eq!(omitted, 1);
    }

    #[test]
    fn build_lean_network_and_dedup_console_strip_noise() {
        let mut headers = serde_json::Map::new();
        headers.insert("Authorization".to_string(), json!("Bearer secret"));
        headers.insert("X-Large-Padding".to_string(), json!("x".repeat(400)));

        let net = vec![
            NetworkEntry {
                request_id: "1".to_string(),
                url: "http://localhost:5173/assets/main.js".to_string(),
                method: "GET".to_string(),
                status: Some(200),
                status_text: Some("OK".to_string()),
                resource_type: Some("Script".to_string()),
                mime_type: Some("application/javascript".to_string()),
                failed: false,
                error_text: None,
                request_headers: headers.clone(),
                response_headers: headers.clone(),
                timestamp_ms: 1,
            },
            NetworkEntry {
                request_id: "2".to_string(),
                url: "http://localhost:5173/api/leads".to_string(),
                method: "GET".to_string(),
                status: Some(200),
                status_text: Some("OK".to_string()),
                resource_type: Some("XHR".to_string()),
                mime_type: Some("application/json".to_string()),
                failed: false,
                error_text: None,
                request_headers: headers.clone(),
                response_headers: headers.clone(),
                timestamp_ms: 2,
            },
            NetworkEntry {
                request_id: "3".to_string(),
                url: "http://localhost:5173/assets/broken.js".to_string(),
                method: "GET".to_string(),
                status: Some(500),
                status_text: Some("Err".to_string()),
                resource_type: Some("Script".to_string()),
                mime_type: Some("text/plain".to_string()),
                failed: true,
                error_text: Some("500".to_string()),
                request_headers: headers.clone(),
                response_headers: headers,
                timestamp_ms: 3,
            },
        ];

        let lean = build_lean_network_payload(&net, false, false);
        assert_eq!(lean["omittedStaticAssets"], 1);
        let entries = lean["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert!(entries[0].get("requestHeaders").is_none());
        assert_eq!(entries[1]["status"], 500);

        let err_only = build_lean_network_payload(&net, false, true);
        assert_eq!(err_only["entries"].as_array().unwrap().len(), 1);

        let console_entries = vec![
            ConsoleEntry {
                level: "warn".to_string(),
                text: "Deprecation notice".to_string(),
                source: Some("app.js".to_string()),
                line: Some(12),
                timestamp_ms: 1,
            },
            ConsoleEntry {
                level: "warn".to_string(),
                text: "Deprecation notice".to_string(),
                source: Some("app.js".to_string()),
                line: Some(12),
                timestamp_ms: 2,
            },
            ConsoleEntry {
                level: "error".to_string(),
                text: "Unhandled rejection".to_string(),
                source: None,
                line: None,
                timestamp_ms: 3,
            },
        ];
        let deduped = dedup_console_entries(&console_entries);
        let arr = deduped.as_array().unwrap();
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["count"], 2);
        assert_eq!(arr[1]["count"], 1);
    }

    #[test]
    fn step_to_recipe_action_auto_parameterizes_safely() {
        let sid = "recipe-auto-param-test";
        let sample = json!({
            "nodes": [
                { "nodeId": "1", "role": { "value": "RootWebArea" }, "name": { "value": "Login" }, "childIds": ["2", "3"] },
                { "nodeId": "2", "role": { "value": "textbox" }, "name": { "value": "Work Email" }, "childIds": [] },
                { "nodeId": "3", "role": { "value": "textbox" }, "name": { "value": "Password" }, "childIds": [] }
            ]
        });
        let (_, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:3000/login", "Login", false);
        ax_index_map().lock().unwrap().insert(sid.to_string(), idx);

        let mut used = HashSet::new();
        let email_step = step_to_recipe_action(
            0,
            sid,
            &json!({ "op": "fill", "ref": "e1", "value": "alice@example.com" }),
            &mut used,
            true,
        )
        .expect("email step built");
        assert_eq!(email_step.primary_locator.name, "Work Email");
        assert_eq!(email_step.value_or_param.as_deref(), Some("{{work_email}}"));
        assert_eq!(email_step.default_value.as_deref(), Some("alice@example.com"));

        let pass_step = step_to_recipe_action(
            1,
            sid,
            &json!({ "op": "fill", "ref": "e2", "value": "super-secret-123" }),
            &mut used,
            true,
        )
        .expect("password step built");
        assert_eq!(pass_step.value_or_param.as_deref(), Some("{{password}}"));
        assert_eq!(pass_step.default_value, None);

        clear_surface_cdp_state(sid);
    }

    #[test]
    fn origin_atlas_updates_and_reads_via_project_shared_store() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let origin = "http://atlas-unit-test.local:49152";
        let surface = "surface-atlas-test";
        update_origin_atlas(
            &engine,
            origin,
            "http://atlas-unit-test.local:49152/deals/:id",
            Some("chrome_hash_1"),
            surface,
            "browser",
            "local",
            "webview2-cdp",
        );

        // Verify persistence in SharedContextStore even after clearing in-memory cache.
        if let Ok(mut cache) = origin_atlas_cache().lock() {
            cache.remove(origin);
        }
        let atlas = read_origin_atlas(&engine, origin).expect("atlas persisted in sqlite");
        assert_eq!(atlas["routes"][0], "/deals/:id");
        assert_eq!(atlas["chromeHashes"][0], "chrome_hash_1");
        if let Ok(mut cache) = origin_atlas_cache().lock() {
            cache.remove(origin);
        }
    }

    #[test]
    fn subagent_browser_resume_assigns_surface_ownership_to_root_parent_thread() {
        let parent_id = "test-parent-browser-dock-owner-1";
        let child_id = "test-child-browser-subagent-1";
        let other_id = "test-unrelated-thread-1";
        let surface_id = "test-subagent-owner-surface-1";

        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.retain(|t| {
                !matches!(
                    t.get("id").and_then(Value::as_str),
                    Some(id) if id == parent_id || id == child_id
                )
            });
            list.push(json!({
                "id": parent_id,
                "title": "CRM Conecta",
                "startedByAgent": false,
                "sideChat": false,
                "parentThreadId": Value::Null,
            }));
            list.push(json!({
                "id": child_id,
                "title": "browser",
                "startedByAgent": true,
                "sideChat": true,
                "parentThreadId": parent_id,
                "subagentRole": "browser",
            }));
        }

        let _ = browser::open_surface(&json!({
            "surfaceId": surface_id,
            "descriptorId": "desc-test-subagent-owner",
            "url": "http://localhost:3000/login",
            "visible": false,
            "ownerKind": "agent",
            "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
        }))
        .expect("open_surface should register test surface");

        let res = tauri::async_runtime::block_on(execute_browser_action(
            None,
            &json!({
                "action": "resume",
                "surfaceId": surface_id,
                "threadId": format!("thread:{child_id}"),
                "sessionId": child_id,
            }),
        ));

        let owner = res
            .get("surface")
            .and_then(|s| s.get("ownerThreadId"))
            .and_then(Value::as_str)
            .map(str::to_string);
        let parent_surfaces =
            browser::list_surface_views_scoped(None, Some(parent_id), Some("thread"));
        let child_surfaces =
            browser::list_surface_views_scoped(None, Some(child_id), Some("thread"));
        let other_surfaces =
            browser::list_surface_views_scoped(None, Some(other_id), Some("thread"));

        let _ = browser::close_surface(&json!({ "surfaceId": surface_id }));
        {
            let mut list = crate::persist::threads().lock().unwrap();
            list.retain(|t| {
                !matches!(
                    t.get("id").and_then(Value::as_str),
                    Some(id) if id == parent_id || id == child_id
                )
            });
        }

        assert_eq!(res.get("ok").and_then(Value::as_bool), Some(true));
        assert_eq!(
            owner.as_deref(),
            Some(parent_id),
            "subagent browser surface must belong to root parent thread dock scope"
        );
        assert_eq!(
            parent_surfaces.len(),
            1,
            "parent thread dock must list the subagent's browser surface"
        );
        assert!(
            child_surfaces.is_empty(),
            "hidden subagent child thread must not hold an orphaned browser scope"
        );
        assert!(
            other_surfaces.is_empty(),
            "unrelated threads must remain strictly isolated"
        );
    }

    #[test]
    fn redacts_storage_secrets_builds_emulate_features_and_tracks_picker_nonce() {
        let entries = vec![
            json!({ "key": "theme", "value": "dark", "truncated": false }),
            json!({ "key": "auth_token", "value": "eyJhbGciOiJIUzI1NiJ9.abcdef1234.sig12345", "truncated": false }),
            json!({ "key": "note", "value": "Bearer supersecrettoken12345", "truncated": false }),
        ];
        let redacted = redact_storage_entries(&entries);
        assert_eq!(redacted[0]["value"], "dark");
        assert_eq!(redacted[0]["redacted"], false);
        assert_eq!(redacted[1]["value"], "[REDACTED]");
        assert_eq!(redacted[1]["redacted"], true);
        assert!(redacted[2]["value"].as_str().unwrap().contains("[REDACTED]"));

        let feats = build_emulate_media_features(Some("dark"), Some("reduce"));
        assert_eq!(feats.len(), 2);
        assert_eq!(feats[0]["name"], "prefers-color-scheme");
        assert_eq!(feats[0]["value"], "dark");
        assert_eq!(feats[1]["name"], "prefers-reduced-motion");
        assert_eq!(feats[1]["value"], "reduce");

        // Element picker binding with matching nonce turns off design_mode; mismatched nonce ignored.
        let sid = "test-picker-nonce-surface";
        let _ = browser::open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-picker",
            "url": "http://localhost:5173/",
            "visible": true,
            "bounds": { "x": 0.0, "y": 40.0, "width": 800.0, "height": 600.0 }
        }))
        .unwrap();
        let _ = browser::set_surface_design_mode(None, sid, true);
        let nonce = get_or_create_picker_nonce(sid);

        // Wrong nonce does not turn off design mode
        ingest_cdp_event(
            sid,
            "Runtime.bindingCalled",
            &json!({
                "name": "__kiteElementPicker",
                "payload": json!({ "nonce": "wrong", "action": "cancel" }).to_string()
            }),
        );
        let still_on = browser::list_surface_views(None)
            .into_iter()
            .find(|v| v["surfaceId"] == sid)
            .unwrap();
        assert_eq!(still_on["designMode"], true);

        // Valid nonce turns off design mode
        ingest_cdp_event(
            sid,
            "Runtime.bindingCalled",
            &json!({
                "name": "__kiteElementPicker",
                "payload": json!({ "nonce": nonce, "action": "cancel" }).to_string()
            }),
        );
        let turned_off = browser::list_surface_views(None)
            .into_iter()
            .find(|v| v["surfaceId"] == sid)
            .unwrap();
        assert_eq!(turned_off["designMode"], false);

        // Host facts include navigationError when set
        let err = browser::classify_web_error_status(12, "http://localhost:5173/").unwrap();
        let _ = browser::record_surface_navigation_error(None, sid, Some(err));
        let facts = build_tab_host_facts(sid, "http://localhost:5173/");
        assert_eq!(facts["navigationError"]["code"], "ERR_CONNECTION_REFUSED");

        clear_surface_cdp_state(sid);
        let _ = browser::close_surface(&json!({ "surfaceId": sid }));
    }

    #[tokio::test]
    async fn nav_wait_state_notifies_on_cdp_page_events() {
        let sid = "test-nav-wait-notify";
        clear_surface_cdp_state(sid);
        let state = nav_wait_state(sid);
        let notified = state.notify.notified();
        tokio::pin!(notified);

        ingest_cdp_event(sid, "Page.domContentEventFired", &json!({ "timestamp": 1.0 }));
        tokio::time::timeout(Duration::from_millis(200), notified)
            .await
            .expect("domContentEventFired should wake NavWaitState::notify");
        assert_eq!(state.dom_content_loaded_seq.load(Ordering::Acquire), 1);

        ingest_cdp_event(sid, "Page.loadEventFired", &json!({ "timestamp": 2.0 }));
        ingest_cdp_event(sid, "Page.navigatedWithinDocument", &json!({ "url": "http://localhost/next" }));
        assert_eq!(state.load_seq.load(Ordering::Acquire), 1);
        assert_eq!(state.spa_nav_seq.load(Ordering::Acquire), 1);

        let takeover_wait = state.notify.notified();
        tokio::pin!(takeover_wait);
        notify_surface_takeover(sid);
        tokio::time::timeout(Duration::from_millis(200), takeover_wait)
            .await
            .expect("notify_surface_takeover should wake pending navigation waiters immediately");
        clear_surface_cdp_state(sid);
    }

    #[tokio::test]
    async fn diagnostics_drift_guard_and_agent_step_payload_work_cleanly() {
        let sid = "test-diag-surface";
        clear_surface_cdp_state(sid);

        ingest_cdp_event(
            sid,
            "Runtime.consoleAPICalled",
            &json!({
                "type": "error",
                "args": [{ "value": "Uncaught TypeError: Bearer supersecret12345" }]
            }),
        );
        ingest_cdp_event(
            sid,
            "Network.requestWillBeSent",
            &json!({
                "requestId": "req-1",
                "request": { "url": "http://localhost:3000/api/login", "method": "POST" }
            }),
        );
        ingest_cdp_event(
            sid,
            "Network.responseReceived",
            &json!({
                "requestId": "req-1",
                "response": { "status": 500, "statusText": "Internal Server Error", "mimeType": "application/json", "headers": {} }
            }),
        );

        let diag = get_browser_diagnostics(Some(json!({ "surfaceId": sid }))).await.unwrap();
        assert_eq!(diag["ok"], true);
        assert_eq!(diag["surfaceId"], sid);
        assert_eq!(diag["errorsCount"], 2);
        assert_eq!(diag["console"].as_array().unwrap().len(), 1);
        assert_eq!(diag["network"].as_array().unwrap().len(), 1);
        assert!(diag["console"][0]["text"].as_str().unwrap().contains("[REDACTED]"));

        assert!(!has_locator_drifted("button", "Save", "button", "Save", "button"));
        assert!(has_locator_drifted("button", "Save", "a", "Cancel", "link"));
        assert!(has_locator_drifted("button", "Save", "", "", ""));

        let step_evt = build_browser_agent_step_payload(
            sid,
            1,
            5,
            "fill",
            "2/5 · Typing in \"Email\"",
            "running",
            12,
            "Email",
        );
        assert_eq!(step_evt["surfaceId"], sid);
        assert_eq!(step_evt["stepIndex"], 1);
        assert_eq!(step_evt["totalSteps"], 5);
        assert_eq!(step_evt["action"], "fill");
        assert_eq!(step_evt["status"], "running");
        assert_eq!(step_evt["elapsedMs"], 12);
        assert_eq!(step_evt["targetSummary"], "Email");

        clear_surface_cdp_state(sid);
    }

    #[test]
    fn browser_cdp_uses_shared_context_engine_and_triggers_live_monitor() {
        let _guard = crate::context_monitor::ctx_db_env_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let dir = std::env::temp_dir().join(format!(
            "kite_browser_cdp_shared_ctx_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db = dir.join("browser_shared_ctx.db");
        let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
        std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

        let before_emits = crate::context_monitor::context_monitor_emit_count();
        record_telemetry_compression(
            "console",
            "sess-shared-1",
            Some("thr-shared-1"),
            "browser",
            "google",
            "gemini-2.5-flash",
            "http://localhost:5173",
            2400,
            300,
        );

        let shared = crate::context_monitor::shared_context_engine().unwrap();
        let summary = shared
            .browser_cost()
            .summary(Some("sess-shared-1"), 5)
            .unwrap();
        assert_eq!(summary.session.raw_tokens, 2400);
        assert_eq!(summary.session.delivered_tokens, 300);

        let saved_recipe = save_recipe_for_surface(
            "surf-shared-1",
            "submit checkout form",
            Some("/checkout"),
            vec![BrowserActionStep {
                step_index: 0,
                action: "click".to_string(),
                primary_locator: LocatorSpec {
                    role: "button".to_string(),
                    name: "Submit".to_string(),
                    landmark: Some("main".to_string()),
                    stable_key: None,
                    css_fallback: Some("#submit".to_string()),
                },
                fallback_locators: Vec::new(),
                value_or_param: None,
                param_slot: None,
                default_value: None,
                expected_landmark_hash: None,
            }],
        );
        assert_eq!(saved_recipe["ok"], true);

        std::thread::sleep(Duration::from_millis(650));
        let after_emits = crate::context_monitor::context_monitor_emit_count();
        assert!(
            after_emits > before_emits,
            "browser_cdp must route writes through shared_context_engine so live monitor hook fires (before={before_emits}, after={after_emits})"
        );

        if let Some(val) = prev {
            std::env::set_var(kite_ctx::ENV_DB_PATH, val);
        } else {
            std::env::remove_var(kite_ctx::ENV_DB_PATH);
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn normalize_cdp_endpoint_handles_http_ws_host_port_and_invalid() {
        assert_eq!(
            normalize_cdp_endpoint("http://127.0.0.1:9222/"),
            Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
        );
        assert_eq!(
            normalize_cdp_endpoint("http://127.0.0.1:9222/json/list"),
            Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
        );
        assert_eq!(
            normalize_cdp_endpoint("https://cdp.internal:9443/json"),
            Some(CdpEndpoint::HttpBase("https://cdp.internal:9443".to_string()))
        );
        assert_eq!(
            normalize_cdp_endpoint("ws://127.0.0.1:9222/devtools/page/PAGE1"),
            Some(CdpEndpoint::WebSocket(
                "ws://127.0.0.1:9222/devtools/page/PAGE1".to_string()
            ))
        );
        assert_eq!(
            normalize_cdp_endpoint("9222"),
            Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
        );
        assert_eq!(
            normalize_cdp_endpoint(":9333"),
            Some(CdpEndpoint::HttpBase("http://127.0.0.1:9333".to_string()))
        );
        assert_eq!(
            normalize_cdp_endpoint("127.0.0.1:9222"),
            Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
        );
        assert_eq!(normalize_cdp_endpoint(""), None);
        assert_eq!(normalize_cdp_endpoint("   "), None);
        assert_eq!(normalize_cdp_endpoint("http://127.0.0.1:9222 bad"), None);
    }

    #[test]
    fn pick_cdp_page_target_prefers_active_page_and_falls_back() {
        let mixed = json!([
            {
                "type": "service_worker",
                "url": "https://app.local/sw.js",
                "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/SW1"
            },
            {
                "type": "page",
                "url": "devtools://devtools/bundled/inspector.html",
                "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/DT1"
            },
            {
                "type": "page",
                "url": "about:blank",
                "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/BLANK"
            },
            {
                "type": "page",
                "url": "http://localhost:5173/dashboard",
                "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/ACTIVE"
            }
        ]);
        assert_eq!(
            pick_cdp_page_target(&mixed).unwrap(),
            "ws://127.0.0.1:9222/devtools/page/ACTIVE"
        );

        let blank_only = json!([
            {
                "type": "page",
                "url": "about:blank",
                "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/BLANK"
            }
        ]);
        assert_eq!(
            pick_cdp_page_target(&blank_only).unwrap(),
            "ws://127.0.0.1:9222/devtools/page/BLANK"
        );

        let missing_ws = json!([
            { "type": "page", "url": "http://localhost:5173" }
        ]);
        assert!(pick_cdp_page_target(&missing_ws).is_err());
    }

    async fn spawn_mock_cdp_ws_server() -> (String, tokio::task::JoinHandle<()>) {
        use futures_util::{SinkExt, StreamExt};
        use tokio::net::TcpListener;
        use tokio_tungstenite::tungstenite::Message;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let ws_url = format!("ws://{addr}/devtools/page/MOCK1");

        let handle = tokio::spawn(async move {
            while let Ok((stream, _)) = listener.accept().await {
                tokio::spawn(async move {
                    let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else {
                        return;
                    };
                    while let Some(Ok(msg)) = ws.next().await {
                        let Message::Text(txt) = msg else { continue };
                        let Ok(req) = serde_json::from_str::<Value>(&txt) else {
                            continue;
                        };
                        let id = req.get("id").and_then(Value::as_u64).unwrap_or(0);
                        let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                        match method {
                            "Page.navigate" => {
                                // Emit an async event frame first to verify the client ignores it.
                                let evt = json!({
                                    "method": "Page.frameStartedLoading",
                                    "params": { "frameId": "F1" }
                                });
                                let _ = ws.send(Message::Text(evt.to_string())).await;
                                let resp = json!({
                                    "id": id,
                                    "result": { "frameId": "F1", "loaderId": "L1" }
                                });
                                let _ = ws.send(Message::Text(resp.to_string())).await;
                            }
                            "Runtime.evaluate" => {
                                let resp = json!({
                                    "id": id,
                                    "error": {
                                        "code": -32000,
                                        "message": "Execution context was destroyed"
                                    }
                                });
                                let _ = ws.send(Message::Text(resp.to_string())).await;
                            }
                            other => {
                                let resp = json!({
                                    "id": id,
                                    "result": { "echoMethod": other }
                                });
                                let _ = ws.send(Message::Text(resp.to_string())).await;
                            }
                        }
                    }
                });
            }
        });

        (ws_url, handle)
    }

    #[tokio::test]
    async fn external_ws_cdp_transport_round_trip_success_and_error() {
        let (ws_url, server_handle) = spawn_mock_cdp_ws_server().await;
        let transport = ExternalWsCdpTransport::from_ws_url(&ws_url).unwrap();

        let nav_res = CdpTransport::call_method(
            &transport,
            "Page.navigate",
            json!({ "url": "https://example.com" }),
            3000,
        )
        .await
        .expect("Page.navigate should succeed");
        assert_eq!(nav_res["frameId"], "F1");
        assert_eq!(nav_res["loaderId"], "L1");

        let eval_err = CdpTransport::call_method(
            &transport,
            "Runtime.evaluate",
            json!({ "expression": "1+1" }),
            3000,
        )
        .await
        .expect_err("CDP error payload must surface as Err");
        assert!(eval_err.contains("Runtime.evaluate"));
        assert!(eval_err.contains("-32000"));
        assert!(eval_err.contains("Execution context was destroyed"));

        let batch = transport
            .call_sequence(
                vec![
                    ("DOM.enable", json!({})),
                    ("Page.navigate", json!({ "url": "https://example.org" })),
                ],
                3000,
            )
            .await
            .expect("batched sequence should succeed");
        assert_eq!(batch.len(), 2);
        assert_eq!(batch[0].as_ref().unwrap()["echoMethod"], "DOM.enable");
        assert_eq!(batch[1].as_ref().unwrap()["frameId"], "F1");

        server_handle.abort();
    }

    #[tokio::test]
    async fn external_ws_cdp_transport_discovers_target_over_http_json_list() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let (ws_url, ws_handle) = spawn_mock_cdp_ws_server().await;
        let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let http_addr = http_listener.local_addr().unwrap();

        let targets_body = json!([
            {
                "id": "MOCK1",
                "type": "page",
                "title": "Mock Page",
                "url": "http://localhost:5173/",
                "webSocketDebuggerUrl": ws_url
            }
        ])
        .to_string();

        let http_handle = tokio::spawn(async move {
            while let Ok((mut sock, _)) = http_listener.accept().await {
                let body = targets_body.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    let _ = sock.read(&mut buf).await;
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = sock.write_all(resp.as_bytes()).await;
                    let _ = sock.shutdown().await;
                });
            }
        });

        let transport = ExternalWsCdpTransport::from_url(&format!("http://{http_addr}")).unwrap();
        let res = transport
            .call_method("Page.getNavigationHistory", json!({}), 3000)
            .await
            .expect("HTTP discovery + WS CDP call should succeed");
        assert_eq!(res["echoMethod"], "Page.getNavigationHistory");

        http_handle.abort();
        ws_handle.abort();
    }

    #[test]
    fn is_loopback_http_url_classifies_loopback_and_external_urls() {
        assert!(is_loopback_http_url("http://localhost:3000"));
        assert!(is_loopback_http_url("https://localhost:5173/dashboard?tab=1"));
        assert!(is_loopback_http_url("http://app.localhost:8080/"));
        assert!(is_loopback_http_url("http://127.0.0.1:5173"));
        assert!(is_loopback_http_url("https://127.0.0.1:8443/api"));
        assert!(is_loopback_http_url("http://127.0.0.2:3000"));
        assert!(is_loopback_http_url("http://[::1]:5173/path"));
        assert!(is_loopback_http_url("https://[::1]:443"));
        assert!(is_loopback_http_url("localhost:3000"));

        assert!(!is_loopback_http_url("https://pro.reactbits.dev/components"));
        assert!(!is_loopback_http_url("https://example.com"));
        assert!(!is_loopback_http_url("https://localhost.example.com"));
        assert!(!is_loopback_http_url("https://localhost@example.com"));
        assert!(!is_loopback_http_url("file:///C:/Users/test/index.html"));
        assert!(!is_loopback_http_url(""));
    }

    #[test]
    fn resolve_max_concurrent_browser_cdp_ops_defaults_and_clamps_env() {
        assert_eq!(
            parse_max_concurrent_browser_cdp_ops(None),
            DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
        );
        assert_eq!(
            parse_max_concurrent_browser_cdp_ops(Some("")),
            DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
        );
        assert_eq!(
            parse_max_concurrent_browser_cdp_ops(Some("invalid")),
            DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
        );
        assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("0")), 1);
        assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("1")), 1);
        assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("4")), 4);
        assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("6")), 6);
        assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("99")), 6);

        let prev = std::env::var("KITE_BROWSER_MAX_CONCURRENCY").ok();
        std::env::remove_var("KITE_BROWSER_MAX_CONCURRENCY");
        assert_eq!(
            resolve_max_concurrent_browser_cdp_ops(),
            DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
        );
        std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "0");
        assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 1);
        std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "4");
        assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 4);
        std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "20");
        assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 6);
        match prev {
            Some(val) => std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", val),
            None => std::env::remove_var("KITE_BROWSER_MAX_CONCURRENCY"),
        }
    }

    #[test]
    fn cached_browser_policy_reloads_when_policy_file_changes() {
        let prev = std::env::var("KITE_BROWSER_POLICY_PATH").ok();
        let tmp_path = std::env::temp_dir().join(format!(
            "kite-browser-policy-cache-test-{}.json",
            uuid::Uuid::new_v4()
        ));
        std::env::set_var("KITE_BROWSER_POLICY_PATH", &tmp_path);

        let initial = cached_browser_policy();
        assert!(!initial.allow_cross_origin_iframes);

        let mut updated = browser_policy::BrowserActuationPolicy::default();
        updated.allow_cross_origin_iframes = true;
        browser_policy::save_policy_to_disk(&updated).expect("save updated policy");

        let reloaded = cached_browser_policy();
        assert!(reloaded.allow_cross_origin_iframes);

        let _ = std::fs::remove_file(&tmp_path);
        match prev {
            Some(val) => std::env::set_var("KITE_BROWSER_POLICY_PATH", val),
            None => std::env::remove_var("KITE_BROWSER_POLICY_PATH"),
        }
    }
}
