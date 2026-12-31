#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::atomic::AtomicU64;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use kite_ctx::browser_cache::{
    extract_origin, AxNode,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::browser;
use crate::browser_cdp_dom::{
    build_find_in_page_script, JsDialogState, TabHostFacts,
};
use tauri::Emitter;
use crate::browser_discovery::{self};
use crate::browser_policy::{
    self, load_policy_from_disk, scrub_headers, scrub_text_secrets,
};
#[allow(unused_imports)]
use super::*;

pub(super) const DEFAULT_CDP_TIMEOUT_MS: u64 = 10_000;
pub(super) const MAX_CONSOLE_ENTRIES: usize = 100;
pub(super) const MAX_NETWORK_ENTRIES: usize = 50;
pub(super) const MAX_CONSOLE_TEXT_CHARS: usize = 512;
pub(super) const DEFAULT_EMULATED_WIDTH: u32 = 1280;
pub(super) const DEFAULT_EMULATED_HEIGHT: u32 = 800;
pub(super) const DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS: usize = 2;
pub(super) const MIN_CONCURRENT_BROWSER_CDP_OPS: usize = 1;
pub(super) const MAX_CONCURRENT_BROWSER_CDP_OPS: usize = 6;
pub(super) const LOCAL_PORT_DISCOVERY_CACHE_TTL: Duration = Duration::from_secs(5);
pub(super) const BROWSER_POLICY_CACHE_TTL: Duration = Duration::from_secs(2);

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
pub(super) struct OriginAtlasState {
    pub(super) origin: String,
    pub(super) routes: Vec<String>,
    pub(super) chrome_hashes: Vec<String>,
    pub(super) error_endpoints: Vec<String>,
}

pub(super) fn origin_atlas_cache() -> &'static Mutex<HashMap<String, OriginAtlasState>> {
    static CELL: OnceLock<Mutex<HashMap<String, OriginAtlasState>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn batch_flow_freq_map() -> &'static Mutex<HashMap<String, usize>> {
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

pub(super) fn telemetry_map() -> &'static Mutex<HashMap<String, TabTelemetryState>> {
    static CELL: OnceLock<Mutex<HashMap<String, TabTelemetryState>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn ax_index_map() -> &'static Mutex<HashMap<String, AxSnapshotIndex>> {
    static CELL: OnceLock<Mutex<HashMap<String, AxSnapshotIndex>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn overlay_doc_script_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn overlay_stop_nonce_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn picker_nonce_map() -> &'static Mutex<HashMap<String, String>> {
    static CELL: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(super) fn get_or_create_overlay_stop_nonce(surface_id: &str) -> String {
    let mut map = overlay_stop_nonce_map().lock().unwrap();
    map.entry(surface_id.to_string())
        .or_insert_with(|| uuid::Uuid::new_v4().to_string())
        .clone()
}

pub(super) fn get_or_create_picker_nonce(surface_id: &str) -> String {
    let mut map = picker_nonce_map().lock().unwrap();
    map.entry(surface_id.to_string())
        .or_insert_with(|| uuid::Uuid::new_v4().to_string())
        .clone()
}

pub(super) fn auto_emulated_surfaces() -> &'static Mutex<HashSet<String>> {
    static CELL: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashSet::new()))
}

pub(super) fn parse_max_concurrent_browser_cdp_ops(raw: Option<&str>) -> usize {
    raw.and_then(|s| s.trim().parse::<usize>().ok())
        .map(|v| v.clamp(MIN_CONCURRENT_BROWSER_CDP_OPS, MAX_CONCURRENT_BROWSER_CDP_OPS))
        .unwrap_or(DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS)
}

pub(super) fn resolve_max_concurrent_browser_cdp_ops() -> usize {
    parse_max_concurrent_browser_cdp_ops(
        std::env::var("KITE_BROWSER_MAX_CONCURRENCY").ok().as_deref(),
    )
}

pub(super) fn browser_cdp_concurrency_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: OnceLock<Arc<tokio::sync::Semaphore>> = OnceLock::new();
    SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(resolve_max_concurrent_browser_cdp_ops())))
}

pub(super) fn is_loopback_http_url(url: &str) -> bool {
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

pub(super) fn discovered_local_ports_cache() -> &'static Mutex<Option<(Instant, Vec<u16>)>> {
    static CACHE: OnceLock<Mutex<Option<(Instant, Vec<u16>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

pub(super) async fn discovered_local_ports_for_url(url: &str) -> Vec<u16> {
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

pub(super) struct CachedBrowserPolicy {
    path: std::path::PathBuf,
    file_sig: Option<(u64, std::time::SystemTime)>,
    cached_at: Instant,
    policy: browser_policy::BrowserActuationPolicy,
}

pub(super) fn browser_policy_cache() -> &'static Mutex<Option<CachedBrowserPolicy>> {
    static CACHE: OnceLock<Mutex<Option<CachedBrowserPolicy>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Immediately replaces the in-memory browser policy cache after an interactive
/// approval (`Allow Domain`) or Settings update so the very next navigation never
/// observes a stale cache window.
pub fn update_cached_browser_policy(policy: browser_policy::BrowserActuationPolicy) {
    let path = browser_policy::policy_file_path();
    let file_sig = std::fs::metadata(&path)
        .ok()
        .and_then(|meta| Some((meta.len(), meta.modified().ok()?)));
    if let Ok(mut guard) = browser_policy_cache().lock() {
        *guard = Some(CachedBrowserPolicy {
            path,
            file_sig,
            cached_at: Instant::now(),
            policy,
        });
    }
}

/// Drops the in-memory browser policy cache so the next check reloads from disk.
pub fn invalidate_browser_policy_cache() {
    if let Ok(mut guard) = browser_policy_cache().lock() {
        *guard = None;
    }
}

pub(super) fn cached_browser_policy() -> browser_policy::BrowserActuationPolicy {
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

pub(super) fn nav_wait_map() -> &'static Mutex<HashMap<String, Arc<NavWaitState>>> {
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
pub(super) fn emit_browser_agent_step(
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
        if crate::blood_browser::session::is_blood_surface(surface_id) {
            let sid = surface_id.to_string();
            tauri::async_runtime::spawn(async move {
                let _ = ensure_telemetry_attached(&sid, CdpTarget::Blood(&sid)).await;
            });
        } else if let Some(ref app) = app_opt {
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

    let safe_quality = quality.unwrap_or(70).clamp(40, 85);
    let enable_dedup = dedup.unwrap_or(true);
    let shot_result = if crate::blood_browser::session::is_blood_surface(&sid) {
        capture_screenshot(
            CdpTarget::Blood(&sid),
            &sid,
            "argos-visual-sight",
            "jpeg",
            safe_quality,
            false,
            enable_dedup,
        )
        .await
    } else {
        let Some(webview) = browser::webview_for_surface(&app, &sid) else {
            return json!({
                "ok": false,
                "surfaceId": sid,
                "reason": "browser_webview_unavailable"
            });
        };
        capture_screenshot(
            &webview,
            &sid,
            "argos-visual-sight",
            "jpeg",
            safe_quality,
            false,
            enable_dedup,
        )
        .await
    };
    match shot_result {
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
    let expr = build_find_in_page_script(&query, forward, clear);
    let res = if crate::blood_browser::session::is_blood_surface(surface_id) {
        call_cdp(
            CdpTarget::Blood(surface_id),
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            3000,
        )
        .await?
    } else {
        let webview = browser::webview_for_surface(&app, surface_id)
            .ok_or_else(|| format!("browser_not_found: no live webview for `{surface_id}`"))?;
        call_cdp(
            &webview,
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            3000,
        )
        .await?
    };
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

