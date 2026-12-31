use crate::logger::log_trace;
use crate::persist::body;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{Emitter, Manager};
use uuid::Uuid;

#[path = "browser_viewport.rs"]
mod viewport_helpers;
pub use viewport_helpers::*;
#[path = "browser_dpi.rs"]
mod dpi_helpers;

/// Error codes returned to the UI. A rejected command is shown as an honest
/// error state; no surface or page data is ever fabricated for a missing id.
pub const ERR_INVALID: &str = "browser_invalid_request";
pub const ERR_NOT_FOUND: &str = "browser_not_found";
pub const ERR_UNAVAILABLE: &str = "browser_unavailable";
pub const ERR_DISABLED: &str = "browser_disabled";

const MAX_URL_LENGTH: usize = 2048;
const MAX_BOUNDS_VALUE: f64 = 32768.0;
const MIN_ZOOM_FACTOR: f64 = 0.5;
const MAX_ZOOM_FACTOR: f64 = 2.5;
const ZOOM_STEP: f64 = 0.1;
const AGENT_SUSPEND_DELAY_MS: u64 = 60_000;
const USER_SUSPEND_DELAY_MS: u64 = 30_000;
const DEFAULT_MAX_LIVE_AGENT_SURFACES: usize = 4;
/// Parked position for a hidden child webview (matches the UI's hide contract).
const OFFSCREEN: (f64, f64, f64, f64) = (-10000.0, -10000.0, 1.0, 1.0);

pub fn max_live_agent_surfaces() -> usize {
    std::env::var("KITE_BROWSER_MAX_AGENT_TABS")
        .ok()
        .and_then(|raw| raw.trim().parse::<usize>().ok())
        .map(|val| val.clamp(1, 12))
        .unwrap_or(DEFAULT_MAX_LIVE_AGENT_SURFACES)
}

static GLOBAL_BROWSER_OCCLUDED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static BROWSER_DRAG_PASSTHROUGH: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static DRAG_PASSTHROUGH_GEN: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);
#[cfg(windows)]
static CACHED_WINDOW_SCALE_BITS: std::sync::atomic::AtomicU64 =
    std::sync::atomic::AtomicU64::new(0);

pub fn is_browser_drag_passthrough_enabled() -> bool {
    BROWSER_DRAG_PASSTHROUGH.load(std::sync::atomic::Ordering::Acquire)
}

pub fn advance_browser_drag_passthrough(enabled: bool) -> u64 {
    BROWSER_DRAG_PASSTHROUGH.store(enabled, std::sync::atomic::Ordering::Release);
    DRAG_PASSTHROUGH_GEN.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1
}

pub fn current_browser_drag_passthrough_gen() -> u64 {
    DRAG_PASSTHROUGH_GEN.load(std::sync::atomic::Ordering::Acquire)
}

pub fn set_browser_drag_passthrough_flag(enabled: bool) -> bool {
    let _ = advance_browser_drag_passthrough(enabled);
    enabled
}

fn app_handle_slot() -> &'static Mutex<Option<tauri::AppHandle>> {
    static CELL: std::sync::OnceLock<Mutex<Option<tauri::AppHandle>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(None))
}

pub fn remember_app_handle(app: &tauri::AppHandle) {
    if let Ok(mut guard) = app_handle_slot().lock() {
        *guard = Some(app.clone());
    }
}

pub fn cached_app_handle() -> Option<tauri::AppHandle> {
    app_handle_slot().lock().ok().and_then(|g| g.clone())
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NavigationErrorInfo {
    pub code: String,
    pub title: String,
    pub message: String,
    pub url: String,
    pub is_localhost: bool,
    pub occurred_at_ms: u64,
}

pub fn is_browser_globally_occluded() -> bool {
    GLOBAL_BROWSER_OCCLUDED.load(std::sync::atomic::Ordering::Relaxed)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BrowserOcclusionCutout {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub radius: f64,
}

fn global_browser_cutouts() -> &'static Mutex<Vec<BrowserOcclusionCutout>> {
    static CELL: OnceLock<Mutex<Vec<BrowserOcclusionCutout>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(Vec::new()))
}

pub fn current_browser_occlusion_cutouts() -> Vec<BrowserOcclusionCutout> {
    global_browser_cutouts()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default()
}

pub fn set_browser_occlusion_cutouts(cutouts: Vec<BrowserOcclusionCutout>) {
    if let Ok(mut list) = global_browser_cutouts().lock() {
        *list = cutouts;
    }
}

fn parse_occlusion_cutouts(req: Option<&Value>) -> Vec<BrowserOcclusionCutout> {
    let Some(arr) = req.and_then(|r| r.get("cutouts")).and_then(Value::as_array) else {
        return Vec::new();
    };
    arr.iter()
        .take(32)
        .filter_map(|item| {
            let x = item.get("x").and_then(Value::as_f64)?;
            let y = item.get("y").and_then(Value::as_f64)?;
            let width = item.get("width").and_then(Value::as_f64)?;
            let height = item.get("height").and_then(Value::as_f64)?;
            if !x.is_finite()
                || !y.is_finite()
                || !width.is_finite()
                || !height.is_finite()
                || width < 1.0
                || height < 1.0
            {
                return None;
            }
            let radius = item
                .get("radius")
                .and_then(Value::as_f64)
                .filter(|r| r.is_finite())
                .unwrap_or(0.0)
                .clamp(0.0, 32.0);
            Some(BrowserOcclusionCutout {
                x,
                y,
                width,
                height,
                radius,
            })
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PhysicalCutoutRect {
    left: i32,
    top: i32,
    right: i32,
    bottom: i32,
    radius_px: i32,
}

#[derive(Debug, Clone, Copy, PartialEq)]
struct PendingWin32Bounds {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    notify_parent_pos: bool,
    needs_resume: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct SurfaceCutoutPlan {
    fully_covered: bool,
    local_cutouts: Vec<PhysicalCutoutRect>,
}

/// Intersects floating overlay cutout rects with a browser surface's bounds and produces
/// child-HWND-local physical rects for Win32 `SetWindowRgn` (`CombineRgn(RGN_DIFF)`).
fn compute_surface_win32_cutouts(
    surf_x: f64,
    surf_y: f64,
    surf_w: f64,
    surf_h: f64,
    scale: f64,
    cutouts: &[BrowserOcclusionCutout],
) -> SurfaceCutoutPlan {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let safe_w = surf_w.max(1.0);
    let safe_h = surf_h.max(1.0);
    let surf_area = safe_w * safe_h;
    let mut fully_covered = false;
    let mut local_cutouts = Vec::new();

    for cutout in cutouts {
        if !cutout.x.is_finite()
            || !cutout.y.is_finite()
            || !cutout.width.is_finite()
            || !cutout.height.is_finite()
            || cutout.width < 1.0
            || cutout.height < 1.0
        {
            continue;
        }
        // Pad by 1 logical px so 1px popover borders are never clipped by the child HWND edge.
        let cx1 = cutout.x - 1.0;
        let cy1 = cutout.y - 1.0;
        let cx2 = cutout.x + cutout.width + 1.0;
        let cy2 = cutout.y + cutout.height + 1.0;

        let ix1 = cx1.max(surf_x);
        let iy1 = cy1.max(surf_y);
        let ix2 = cx2.min(surf_x + safe_w);
        let iy2 = cy2.min(surf_y + safe_h);
        if ix2 <= ix1 + 0.5 || iy2 <= iy1 + 0.5 {
            continue;
        }
        let inter_area = (ix2 - ix1) * (iy2 - iy1);
        if inter_area >= surf_area * 0.98 {
            fully_covered = true;
        }
        // Keep overhanging edges unclipped in local coordinates so CombineRgn(RGN_DIFF)
        // clips cleanly at the child boundary without creating phantom rounded corners there.
        let left = ((cx1 - surf_x) * safe_scale).floor() as i32;
        let top = ((cy1 - surf_y) * safe_scale).floor() as i32;
        let right = ((cx2 - surf_x) * safe_scale).ceil() as i32;
        let bottom = ((cy2 - surf_y) * safe_scale).ceil() as i32;
        if right <= left || bottom <= top {
            continue;
        }
        let radius_px = (cutout.radius.clamp(0.0, 32.0) * safe_scale).round() as i32;
        local_cutouts.push(PhysicalCutoutRect {
            left,
            top,
            right,
            bottom,
            radius_px,
        });
    }

    SurfaceCutoutPlan {
        fully_covered,
        local_cutouts,
    }
}

pub fn is_surface_visible(surface_id: &str) -> bool {
    if is_browser_globally_occluded() {
        return false;
    }
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .is_some_and(|record| record.visible)
}

/// Returns whether a surface is currently attached and visible in RightDock,
/// ignoring temporary global popover occlusion.
pub fn is_surface_attached_visible(surface_id: &str) -> bool {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .is_some_and(|record| record.visible)
}

fn offscreen_bounds_for(width: f64, height: f64) -> (f64, f64, f64, f64) {
    (
        OFFSCREEN.0,
        OFFSCREEN.1,
        width.clamp(1.0, 3840.0),
        height.clamp(1.0, 2160.0),
    )
}

#[derive(Clone)]
pub struct SurfacePlacement {
    pub surface_id: String,
    pub workspace_id: Option<String>,
    pub owner_thread_id: Option<String>,
    pub label: String,
    pub url: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub visible: bool,
    pub isolated: bool,
    pub view: Value,
}

pub struct SurfaceRecord {
    pub surface_id: String,
    pub descriptor_id: String,
    pub workspace_id: Option<String>,
    pub url: String,
    pub title: String,
    pub visible: bool,
    pub revision: i64,
    pub label: String,
    pub design_mode: bool,
    pub loading: bool,
    pub load_seq: u64,
    pub history: Vec<String>,
    pub history_index: usize,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub owner_kind: String,
    pub owner_thread_id: Option<String>,
    pub creator_thread_id: Option<String>,
    pub agent_active: bool,
    pub status_pill: Option<String>,
    pub paused_for_auth: bool,
    pub pause_reason: Option<String>,
    pub takeover_requested: bool,
    pub isolated: bool,
    pub emulated_viewport: Option<(u32, u32, bool)>,
    pub cdp_viewport_override_active: bool,
    pub navigation_error: Option<NavigationErrorInfo>,
    pub zoom_factor: f64,
    pub viewport_zoom_override: Option<f64>,
    pub applied_zoom: Option<f64>,
    pub spawned_popups: Vec<String>,
    pub applied_position: Option<(f64, f64)>,
    pub applied_size: Option<(f64, f64)>,
    pub applied_scale: Option<f64>,
    pub applied_cutouts: Option<Vec<PhysicalCutoutRect>>,
    pub suspended: bool,
    pub last_active_ms: u64,
    pub cdp_inflight_count: usize,
    pub suspend_gen: u64,
    pub bounds_dispatch_pending: bool,
    pending_bounds: Option<PendingWin32Bounds>,
    pub memory_low: bool,
    pub memory_trim_gen: u64,
    pub bounds_seq: u64,
    pub favicon_url: Option<String>,
    pub dark_background: bool,
    pub engine: String,
    pub discarded: bool,
    pub discarded_at_ms: Option<u64>,
    pub saved_scroll_x: f64,
    pub saved_scroll_y: f64,
    pub discard_thumbnail_data_url: Option<String>,
}

pub fn surfaces() -> &'static Mutex<HashMap<String, SurfaceRecord>> {
    static CELL: std::sync::OnceLock<Mutex<HashMap<String, SurfaceRecord>>> = std::sync::OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Accepts an absolute http(s) address without control characters, whitespace,
/// or userinfo. Returns (stored URL, display URL); the display URL drops query and fragment.
pub fn browser_urls(raw: &str) -> Option<(String, String)> {
    let raw = raw.trim();
    if raw.len() > MAX_URL_LENGTH || raw.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return None;
    }
    if !(raw.starts_with("https://") || raw.starts_with("http://")) || authority_has_userinfo(raw) {
        return None;
    }
    let display = raw.split(['?', '#']).next().unwrap_or("").to_string();
    if hostname_of(&display).is_empty() {
        return None;
    }
    Some((raw.to_string(), display))
}

fn authority_has_userinfo(url: &str) -> bool {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    rest.split(['/', '?', '#']).next().unwrap_or("").contains('@')
}

pub fn hostname_of(url: &str) -> String {
    let rest = url
        .strip_prefix("https://")
        .or_else(|| url.strip_prefix("http://"))
        .unwrap_or(url);
    let hostport = rest.split('/').next().unwrap_or("");
    if let Some(inner) = hostport.strip_prefix('[') {
        inner.split(']').next().unwrap_or("").to_string()
    } else {
        hostport.split(':').next().unwrap_or("").to_string()
    }
}

pub fn transport_of(display: &str) -> &'static str {
    if display.starts_with("https://") {
        return "secure";
    }
    let host = hostname_of(display).to_ascii_lowercase();
    if host == "localhost" || host.ends_with(".localhost") || host == "::1" {
        return "local";
    }
    let parts: Vec<&str> = host.split('.').collect();
    let loopback = parts.len() == 4
        && parts[0] == "127"
        && parts.iter().all(|part| {
            !part.is_empty()
                && part.len() <= 3
                && part.bytes().all(|byte| byte.is_ascii_digit())
                && part.parse::<u16>().ok().is_some_and(|value| value <= 255)
        });
    if loopback { "local" } else { "insecure" }
}

pub fn surface_view(record: &SurfaceRecord) -> Value {
    let display = browser_urls(&record.url)
        .map(|(_, display)| display)
        .unwrap_or_else(|| record.url.clone());
    let transport = transport_of(&display);
    let can_go_back = record.history_index > 0;
    let can_go_forward = record.history_index + 1 < record.history.len();
    json!({
        "schemaVersion": 1,
        "surfaceId": record.surface_id,
        "descriptorId": record.descriptor_id,
        "workspaceId": record.workspace_id,
        "revision": record.revision,
        "displayUrl": display,
        "transportSecurity": transport,
        "title": record.title,
        "loading": record.loading,
        "canGoBack": can_go_back,
        "canGoForward": can_go_forward,
        "visible": record.visible,
        "designMode": record.design_mode,
        "ownerKind": record.owner_kind,
        "ownerThreadId": record.owner_thread_id,
        "agentActive": record.agent_active,
        "statusPill": record.status_pill,
        "pausedForAuth": record.paused_for_auth,
        "pauseReason": record.pause_reason,
        "takeoverRequested": record.takeover_requested,
        "isolated": record.isolated,
        "emulatedViewport": record.emulated_viewport.map(|(w, h, mobile)| json!({
            "width": w,
            "height": h,
            "mobile": mobile
        })),
        "navigationError": record.navigation_error,
        "zoomFactor": record.zoom_factor,
        "spawnedPopups": record.spawned_popups,
        "faviconUrl": record.favicon_url,
        "suspended": record.suspended,
        "discarded": record.discarded,
        "discardThumbnailDataUrl": record.discard_thumbnail_data_url,
        "engine": record.engine
    })
}

/// Maps WebView2 `COREWEBVIEW2_WEB_ERROR_STATUS` codes to a structured Kite navigation error.
/// Ignores benign statuses (`OPERATION_CANCELED`, `ERROR_HTTP_STATUS_CODE` so server-rendered
/// 404/500 error overlays like Vite/Next continue rendering normally, and auth challenges).
pub fn classify_web_error_status(status_code: i32, url: &str) -> Option<NavigationErrorInfo> {
    if matches!(status_code, 0 | 13 | 14 | 17 | 18) {
        return None;
    }
    let clean_url = browser_urls(url)
        .map(|(_, display)| display)
        .unwrap_or_else(|| url.trim().to_string());
    let host = hostname_of(&clean_url);
    let is_localhost = transport_of(&clean_url) == "local";
    let (code, title, message) = match status_code {
        1 | 2 | 3 | 4 | 5 => (
            "ERR_CERT_INVALID",
            "Security certificate error",
            format!("Could not verify a trusted TLS certificate for {host}."),
        ),
        6 => (
            "ERR_SERVER_UNREACHABLE",
            "Server unreachable",
            format!("The server at {host} could not be reached."),
        ),
        7 => (
            "ERR_TIMED_OUT",
            "Connection timed out",
            format!("{host} took too long to respond."),
        ),
        8 => (
            "ERR_INVALID_RESPONSE",
            "Invalid server response",
            format!("{host} sent an invalid or incomplete HTTP response."),
        ),
        9 => (
            "ERR_CONNECTION_ABORTED",
            "Connection aborted",
            format!("The connection to {host} was interrupted before completing."),
        ),
        10 => (
            "ERR_CONNECTION_RESET",
            "Connection reset",
            format!("The connection to {host} was reset unexpectedly."),
        ),
        11 => (
            "ERR_INTERNET_DISCONNECTED",
            "No internet connection",
            "Check your network connection and try loading this page again.".to_string(),
        ),
        12 => {
            if is_localhost {
                (
                    "ERR_CONNECTION_REFUSED",
                    "Local server isn't running",
                    format!(
                        "Nothing is responding at {clean_url}. Start your local dev server or pick a running server below."
                    ),
                )
            } else {
                (
                    "ERR_CONNECTION_REFUSED",
                    "Couldn't connect to server",
                    format!("{host} refused the connection."),
                )
            }
        }
        15 => (
            "ERR_NAME_NOT_RESOLVED",
            "Site can't be reached",
            format!("Check if there is a typo in {host}, or verify your DNS/network connection."),
        ),
        16 => (
            "ERR_TOO_MANY_REDIRECTS",
            "Too many redirects",
            format!("{host} redirected you too many times."),
        ),
        _ => (
            "ERR_NAVIGATION_FAILED",
            "Couldn't load this page",
            format!("Navigation to {clean_url} failed (status {status_code})."),
        ),
    };
    Some(NavigationErrorInfo {
        code: code.to_string(),
        title: title.to_string(),
        message,
        url: clean_url,
        is_localhost,
        occurred_at_ms: now_epoch_ms(),
    })
}

pub fn surface_navigation_error(surface_id: &str) -> Option<NavigationErrorInfo> {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .and_then(|r| r.navigation_error.clone())
}

pub fn surface_spawned_popups(surface_id: &str) -> Vec<String> {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .map(|r| r.spawned_popups.clone())
        .unwrap_or_default()
}

pub fn set_surface_design_mode(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    enabled: bool,
) -> Option<Value> {
    let view = {
        let mut map = surfaces().lock().unwrap();
        let record = map.get_mut(surface_id)?;
        if record.design_mode == enabled {
            return Some(surface_view(record));
        }
        record.design_mode = enabled;
        record.revision = record.revision.saturating_add(1);
        surface_view(record)
    };
    if let Some(handle) = app {
        let _ = handle.emit("browser:surface-updated", view.clone());
    }
    Some(view)
}

pub fn record_surface_navigation_error(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    error: Option<NavigationErrorInfo>,
) -> Option<Value> {
    let (view, label, should_park_offscreen, rx, ry, rw, rh) = {
        let mut map = surfaces().lock().unwrap();
        let record = map.get_mut(surface_id)?;
        let changed = record.navigation_error != error || (error.is_some() && record.loading);
        record.navigation_error = error.clone();
        if error.is_some() {
            record.loading = false;
            record.load_seq = record.load_seq.saturating_add(1);
        }
        if changed {
            record.revision = record.revision.saturating_add(1);
        }
        let should_park =
            record.navigation_error.is_some() || !record.visible || is_browser_globally_occluded();
        (
            surface_view(record),
            record.label.clone(),
            should_park,
            record.x,
            record.y,
            record.width,
            record.height,
        )
    };
    if error.is_some() {
        crate::browser_cdp::nav_wait_state(surface_id).notify.notify_waiters();
    }
    if let Some(handle) = app {
        if let Some(webview) = handle.get_webview(&label) {
            if !should_park_offscreen {
                sync_webview_suspension_lifecycle(handle, surface_id, &webview, false);
            }
            let (px, py, pw, ph) = if should_park_offscreen {
                offscreen_bounds_for(rw, rh)
            } else {
                (rx, ry, rw.max(1.0), rh.max(1.0))
            };
            apply_webview_bounds(Some(handle), surface_id, &webview, px, py, pw, ph);
            if should_park_offscreen {
                sync_webview_suspension_lifecycle(handle, surface_id, &webview, true);
            }
        }
        let _ = handle.emit("browser:surface-updated", view.clone());
    }
    Some(view)
}

pub fn placement_of(record: &SurfaceRecord) -> SurfacePlacement {
    SurfacePlacement {
        surface_id: record.surface_id.clone(),
        workspace_id: record.workspace_id.clone(),
        owner_thread_id: record.owner_thread_id.clone(),
        label: record.label.clone(),
        url: record.url.clone(),
        x: record.x,
        y: record.y,
        width: record.width,
        height: record.height,
        visible: record.visible,
        isolated: record.isolated,
        view: surface_view(record),
    }
}

fn label_for(surface_id: &str) -> String {
    format!("b{}", surface_id.replace('-', ""))
}

fn required_str<'a>(source: &'a Value, key: &str) -> Result<&'a str, String> {
    source
        .get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ERR_INVALID.to_string())
}

fn required_url(request: &Value) -> Result<String, String> {
    let raw = required_str(request, "url")?;
    browser_urls(raw)
        .map(|(stored, _)| stored)
        .ok_or_else(|| ERR_INVALID.to_string())
}

fn target_ids(request: &Value) -> Result<(String, String), String> {
    let target = request.get("target").unwrap_or(request);
    let surface_id = required_str(target, "surfaceId")?.to_string();
    let descriptor_id = required_str(target, "descriptorId")?.to_string();
    Ok((surface_id, descriptor_id))
}

/// Looks up a surface that the caller owns. Unknown or foreign ids are rejected.
fn existing_record_mut<'a>(
    map: &'a mut HashMap<String, SurfaceRecord>,
    surface_id: &str,
    descriptor_id: &str,
) -> Result<&'a mut SurfaceRecord, String> {
    match map.get_mut(surface_id) {
        Some(record) if record.descriptor_id == descriptor_id => Ok(record),
        _ => Err(ERR_NOT_FOUND.to_string()),
    }
}

fn existing_record<'a>(
    map: &'a HashMap<String, SurfaceRecord>,
    surface_id: &str,
    descriptor_id: &str,
) -> Result<&'a SurfaceRecord, String> {
    match map.get(surface_id) {
        Some(record) if record.descriptor_id == descriptor_id => Ok(record),
        _ => Err(ERR_NOT_FOUND.to_string()),
    }
}

pub fn open_surface(request: &Value) -> Result<SurfacePlacement, String> {
    let target = request.get("target").unwrap_or(request);
    let owner = request.get("owner").unwrap_or(target);
    let descriptor_id = owner
        .get("descriptorId")
        .or_else(|| target.get("descriptorId"))
        .or_else(|| request.get("descriptorId"))
        .and_then(Value::as_str)
        .filter(|id| !id.is_empty())
        .ok_or_else(|| ERR_INVALID.to_string())?
        .to_string();
    let surface_id = request
        .get("surfaceId")
        .and_then(Value::as_str)
        .or_else(|| target.get("surfaceId").and_then(Value::as_str))
        .or_else(|| owner.get("surfaceId").and_then(Value::as_str))
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| Uuid::new_v4().to_string());
    let url = required_url(request)?;
    let visible = request.get("visible").and_then(Value::as_bool).unwrap_or(true);
    let (x, y, width, height, viewport_zoom_override) = read_bounds_with_zoom(request.get("bounds"))?;
    let workspace_id = owner
        .get("workspaceId")
        .or_else(|| request.get("workspaceId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string);
    let owner_kind = request
        .get("ownerKind")
        .or_else(|| owner.get("ownerKind"))
        .and_then(Value::as_str)
        .filter(|s| matches!(*s, "user" | "agent"))
        .unwrap_or("user")
        .to_string();
    let owner_thread_id = request
        .get("ownerThreadId")
        .or_else(|| owner.get("ownerThreadId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let creator_thread_id = request
        .get("creatorThreadId")
        .or_else(|| owner.get("creatorThreadId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let isolated = request
        .get("isolated")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let dark_background = request
        .get("darkMode")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let now_ms = now_epoch_ms();
    let record = SurfaceRecord {
        surface_id: surface_id.clone(),
        descriptor_id,
        workspace_id,
        url: url.clone(),
        title: String::new(),
        visible,
        revision: 1,
        label: label_for(&surface_id),
        design_mode: false,
        loading: false,
        load_seq: 0,
        history: vec![url],
        history_index: 0,
        x,
        y,
        width,
        height,
        owner_kind: owner_kind.clone(),
        owner_thread_id,
        creator_thread_id,
        agent_active: owner_kind == "agent",
        status_pill: None,
        paused_for_auth: false,
        pause_reason: None,
        takeover_requested: false,
        isolated,
        emulated_viewport: None,
        cdp_viewport_override_active: false,
        navigation_error: None,
        zoom_factor: 1.0,
        viewport_zoom_override,
        applied_zoom: None,
        spawned_popups: Vec::new(),
        applied_position: None,
        applied_size: None,
        applied_scale: None,
        applied_cutouts: None,
        suspended: false,
        last_active_ms: now_ms,
        cdp_inflight_count: 0,
        suspend_gen: 0,
        bounds_dispatch_pending: false,
        pending_bounds: None,
        memory_low: false,
        memory_trim_gen: 0,
        bounds_seq: 0,
        favicon_url: None,
        dark_background,
        engine: request
            .get("engine")
            .and_then(Value::as_str)
            .filter(|s| matches!(*s, "webview2" | "blood" | "local_chrome"))
            .unwrap_or("webview2")
            .to_string(),
        discarded: false,
        discarded_at_ms: None,
        saved_scroll_x: 0.0,
        saved_scroll_y: 0.0,
        discard_thumbnail_data_url: None,
    };
    let placement = placement_of(&record);
    surfaces().lock().unwrap().insert(surface_id, record);
    Ok(placement)
}

/// Navigates an existing surface. Visibility is owned by the presentation
/// contract, so navigation never reveals a surface that the UI has hidden.
pub fn navigate_surface(request: &Value) -> Result<SurfacePlacement, String> {
    let (surface_id, descriptor_id) = target_ids(request)?;
    let url = required_url(request)?;
    let mut map = surfaces().lock().unwrap();
    let record = existing_record_mut(&mut map, &surface_id, &descriptor_id)?;
    if record.url != url {
        record.history.truncate(record.history_index + 1);
        record.history.push(url.clone());
        record.history_index = record.history.len() - 1;
    }
    record.url = url;
    record.navigation_error = None;
    record.last_active_ms = now_epoch_ms();
    record.revision = record.revision.saturating_add(1);
    Ok(placement_of(record))
}

pub fn present_surface(request: &Value) -> Result<SurfacePlacement, String> {
    let (surface_id, descriptor_id) = target_ids(request)?;
    let visible = request
        .get("visible")
        .and_then(Value::as_bool)
        .ok_or_else(|| ERR_INVALID.to_string())?;
    let (x, y, width, height, zoom) = read_bounds_with_zoom(request.get("bounds"))?;
    let mut map = surfaces().lock().unwrap();
    let record = existing_record_mut(&mut map, &surface_id, &descriptor_id)?;
    record.visible = visible;
    record.x = x;
    record.y = y;
    record.width = width;
    record.height = height;
    record.viewport_zoom_override = zoom;
    record.last_active_ms = now_epoch_ms();
    record.bounds_seq = record.bounds_seq.saturating_add(1);
    record.revision = record.revision.saturating_add(1);
    let ws_for_bounds = record.workspace_id.clone();
    let placement = placement_of(record);
    drop(map);
    if visible && width >= 200.0 && height >= 200.0 {
        record_host_pane_bounds(ws_for_bounds.as_deref(), x, y, width, height);
        notify_surface_presented(&surface_id);
    }
    Ok(placement)
}

/// Fast-path geometry update for live splitter/container resize.
/// Updates `x/y/width/height` and optional device-preview `zoom` without bumping
/// `record.revision` or triggering full presentation serialization.
pub fn update_surface_bounds_fast(
    request: &Value,
) -> Result<(String, String, f64, f64, f64, f64, bool, u64), String> {
    let (surface_id, descriptor_id) = target_ids(request)?;
    let (x, y, width, height, zoom) = read_bounds_with_zoom(request.get("bounds"))?;
    let mut map = surfaces().lock().unwrap();
    let record = existing_record_mut(&mut map, &surface_id, &descriptor_id)?;
    record.x = x;
    record.y = y;
    record.width = width;
    record.height = height;
    record.viewport_zoom_override = zoom;
    record.last_active_ms = now_epoch_ms();
    record.bounds_seq = record.bounds_seq.saturating_add(1);
    let can_show = record.visible && record.navigation_error.is_none();
    let ws_for_bounds = record.workspace_id.clone();
    let out = (
        record.surface_id.clone(),
        record.label.clone(),
        x,
        y,
        width,
        height,
        can_show,
        record.bounds_seq,
    );
    drop(map);
    if can_show && width >= 200.0 && height >= 200.0 {
        record_host_pane_bounds(ws_for_bounds.as_deref(), x, y, width, height);
    }
    Ok(out)
}

pub fn control_surface(request: &Value) -> Result<(SurfacePlacement, String, bool), String> {
    let (surface_id, descriptor_id) = target_ids(request)?;
    let action = required_str(request, "action")?.to_string();
    if !matches!(
        action.as_str(),
        "back"
            | "forward"
            | "reload"
            | "stop"
            | "openExternal"
            | "startDesignMode"
            | "stopDesignMode"
            | "resetViewport"
            | "openDevTools"
            | "zoomIn"
            | "zoomOut"
            | "zoomReset"
            | "quoteSelection"
    ) {
        return Err(ERR_INVALID.to_string());
    }
    let mut map = surfaces().lock().unwrap();
    let record = existing_record_mut(&mut map, &surface_id, &descriptor_id)?;
    let mut traversed = false;
    match action.as_str() {
        "startDesignMode" => {
            record.design_mode = true;
            record.revision = record.revision.saturating_add(1);
        }
        "stopDesignMode" => {
            record.design_mode = false;
            record.revision = record.revision.saturating_add(1);
        }
        "reload" => {
            record.navigation_error = None;
            record.revision = record.revision.saturating_add(1);
        }
        "stop" => {
            record.loading = false;
            record.revision = record.revision.saturating_add(1);
        }
        "back" => {
            if record.history_index > 0 {
                record.history_index -= 1;
                record.url = record.history[record.history_index].clone();
                record.navigation_error = None;
                record.revision = record.revision.saturating_add(1);
                traversed = true;
            }
        }
        "forward" => {
            if record.history_index + 1 < record.history.len() {
                record.history_index += 1;
                record.url = record.history[record.history_index].clone();
                record.navigation_error = None;
                record.revision = record.revision.saturating_add(1);
                traversed = true;
            }
        }
        "zoomIn" => {
            let next = ((record.zoom_factor + ZOOM_STEP) * 100.0).round() / 100.0;
            record.zoom_factor = next.clamp(MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR);
            record.revision = record.revision.saturating_add(1);
        }
        "zoomOut" => {
            let next = ((record.zoom_factor - ZOOM_STEP) * 100.0).round() / 100.0;
            record.zoom_factor = next.clamp(MIN_ZOOM_FACTOR, MAX_ZOOM_FACTOR);
            record.revision = record.revision.saturating_add(1);
        }
        "zoomReset" => {
            record.zoom_factor = 1.0;
            record.revision = record.revision.saturating_add(1);
        }
        _ => {}
    }
    Ok((placement_of(record), action, traversed))
}

fn accepted_navigation_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    let (stored, _) = browser_urls(trimmed)?;
    (stored == trimmed).then_some(stored)
}

fn child_navigation_allowed(raw: &str) -> bool {
    let trimmed = raw.trim();
    let bare = trimmed.split(['?', '#']).next().unwrap_or(trimmed);
    // WebView2 can raise about:blank before the first http(s) document. It is not history.
    bare == "about:blank" || accepted_navigation_url(trimmed).is_some()
}

fn same_place(left: &str, right: &str) -> bool {
    if left == right {
        return true;
    }
    let (Ok(mut left_url), Ok(mut right_url)) = (tauri::Url::parse(left), tauri::Url::parse(right)) else {
        return false;
    };
    left_url.set_fragment(None);
    right_url.set_fragment(None);
    left_url == right_url
}

fn apply_observed_navigation(record: &mut SurfaceRecord, url: String) {
    let current = record
        .history
        .get(record.history_index)
        .map(|entry| entry.as_str())
        .unwrap_or(record.url.as_str());
    if same_place(current, &url) || same_place(&record.url, &url) {
        return;
    }
    if record.history_index > 0
        && record
            .history
            .get(record.history_index - 1)
            .is_some_and(|entry| same_place(entry, &url))
    {
        record.history_index -= 1;
        record.url = record.history[record.history_index].clone();
        record.revision = record.revision.saturating_add(1);
        return;
    }
    if record
        .history
        .get(record.history_index + 1)
        .is_some_and(|entry| same_place(entry, &url))
    {
        record.history_index += 1;
        record.url = record.history[record.history_index].clone();
        record.revision = record.revision.saturating_add(1);
        return;
    }
    record.history.truncate(record.history_index + 1);
    record.history.push(url.clone());
    record.history_index = record.history.len() - 1;
    record.url = url;
    record.revision = record.revision.saturating_add(1);
}

/// Records a navigation that originated in the child webview.
/// Rejected URLs (see `browser_urls`) return false and do not enter history.
fn record_child_navigation(label: &str, raw: &str) -> bool {
    let Some(url) = accepted_navigation_url(raw) else {
        return false;
    };
    let updated_view = {
        let mut map = surfaces().lock().unwrap();
        let Some(record) = map.values_mut().find(|record| record.label == label) else {
            return true;
        };
        let prev_rev = record.revision;
        apply_observed_navigation(record, url);
        (record.revision != prev_rev).then(|| surface_view(record))
    };
    if let (Some(app), Some(view)) = (
        cached_app_handle().or_else(|| crate::get_app_handle().cloned()),
        updated_view,
    ) {
        let _ = app.emit("browser:surface-updated", view);
    }
    true
}

/// Mirrors the child webview's load state so the UI reflects a loading page immediately.
fn record_child_loading(label: &str, loading: bool) {
    let updated_view = {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.values_mut().find(|record| record.label == label) {
            if !loading {
                record.load_seq = record.load_seq.saturating_add(1);
            }
            if record.loading != loading {
                record.loading = loading;
                record.revision = record.revision.saturating_add(1);
                Some(surface_view(record))
            } else {
                None
            }
        } else {
            None
        }
    };
    if let (Some(app), Some(view)) = (
        cached_app_handle().or_else(|| crate::get_app_handle().cloned()),
        updated_view,
    ) {
        let _ = app.emit("browser:surface-updated", view);
    }
}

pub fn surface_loading_state(surface_id: &str) -> Option<(bool, u64, String)> {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .map(|r| (r.loading, r.load_seq, r.url.clone()))
}

pub fn close_surface(request: &Value) -> Result<Option<String>, String> {
    let (surface_id, _) = target_ids(request)?;
    Ok(surfaces()
        .lock()
        .unwrap()
        .remove(&surface_id)
        .map(|record| record.label))
}

pub fn read_surface(request: &Value) -> Result<SurfacePlacement, String> {
    let (surface_id, descriptor_id) = target_ids(request)?;
    let map = surfaces().lock().unwrap();
    let record = existing_record(&map, &surface_id, &descriptor_id)?;
    Ok(placement_of(record))
}

fn take_inactive_browser_surface_labels(
    active_workspace_id: Option<&str>,
    active_surface_id: Option<&str>,
) -> Vec<String> {
    crate::browser_discard::take_inactive_browser_surface_labels(
        active_workspace_id,
        active_surface_id,
    )
}

const LOW_MEMORY_TRIM_DELAY_MS: u64 = 1_000;

#[derive(Debug, Clone, PartialEq, Eq)]
enum MemoryTargetAction {
    RestoreNormalNow,
    ScheduleLow { gen: u64, label: String },
    NoOp,
}

fn plan_memory_usage_transition(surface_id: &str, low: bool) -> MemoryTargetAction {
    let mut map = surfaces().lock().unwrap();
    let Some(record) = map.get_mut(surface_id) else {
        return MemoryTargetAction::NoOp;
    };
    if !low {
        record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
        if record.memory_low {
            record.memory_low = false;
            return MemoryTargetAction::RestoreNormalNow;
        }
        return MemoryTargetAction::NoOp;
    }
    if record.memory_low {
        return MemoryTargetAction::NoOp;
    }
    record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
    MemoryTargetAction::ScheduleLow {
        gen: record.memory_trim_gen,
        label: record.label.clone(),
    }
}

fn commit_scheduled_low_memory_trim(surface_id: &str, expected_gen: u64) -> Option<String> {
    let mut map = surfaces().lock().unwrap();
    let record = map.get_mut(surface_id)?;
    let still_backgrounded = !record.visible || is_browser_globally_occluded();
    if record.memory_trim_gen == expected_gen && !record.memory_low && still_backgrounded {
        record.memory_low = true;
        return Some(record.label.clone());
    }
    None
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SuspendTransitionAction {
    ResumeNow,
    ScheduleSuspend {
        gen: u64,
        label: String,
        delay_ms: u64,
    },
    NoOp,
}

fn plan_surface_suspend_transition(surface_id: &str, hide: bool) -> SuspendTransitionAction {
    let mut map = surfaces().lock().unwrap();
    let Some(record) = map.get_mut(surface_id) else {
        return SuspendTransitionAction::NoOp;
    };
    if !hide {
        record.suspend_gen = record.suspend_gen.saturating_add(1);
        record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
        record.last_active_ms = now_epoch_ms();
        let needs_resume = record.suspended || record.memory_low;
        record.suspended = false;
        record.memory_low = false;
        return if needs_resume {
            SuspendTransitionAction::ResumeNow
        } else {
            SuspendTransitionAction::NoOp
        };
    }
    if record.cdp_inflight_count > 0 || record.agent_active || record.suspended {
        return SuspendTransitionAction::NoOp;
    }
    record.suspend_gen = record.suspend_gen.saturating_add(1);
    let delay_ms = if record.owner_kind == "agent" {
        AGENT_SUSPEND_DELAY_MS
    } else {
        USER_SUSPEND_DELAY_MS
    };
    SuspendTransitionAction::ScheduleSuspend {
        gen: record.suspend_gen,
        label: record.label.clone(),
        delay_ms,
    }
}

fn ready_to_try_suspend(surface_id: &str, expected_gen: u64) -> Option<String> {
    let map = surfaces().lock().unwrap();
    let record = map.get(surface_id)?;
    let still_hidden = !record.visible || is_browser_globally_occluded();
    if record.suspend_gen == expected_gen
        && !record.suspended
        && !record.agent_active
        && record.cdp_inflight_count == 0
        && still_hidden
    {
        Some(record.label.clone())
    } else {
        None
    }
}

fn commit_scheduled_suspend(surface_id: &str, expected_gen: u64) -> Option<String> {
    let mut map = surfaces().lock().unwrap();
    let record = map.get_mut(surface_id)?;
    let still_hidden = !record.visible || is_browser_globally_occluded();
    if record.suspend_gen == expected_gen
        && !record.suspended
        && !record.agent_active
        && record.cdp_inflight_count == 0
        && still_hidden
    {
        record.suspended = true;
        record.memory_low = true;
        record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
        return Some(record.label.clone());
    }
    None
}

#[cfg(windows)]
fn set_webview_controller_visible(webview: &tauri::Webview, visible: bool, hide_hwnd: bool) {
    use windows::Win32::Foundation::HWND;

    let _ = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        let mut child_hwnd = HWND::default();
        let has_child_hwnd = unsafe { controller.ParentWindow(&mut child_hwnd) }.is_ok()
            && !child_hwnd.0.is_null()
            && !unsafe { win32_passthrough::GetParent(child_hwnd) }.0.is_null();
        if visible {
            if has_child_hwnd && !unsafe { win32_passthrough::is_window_visible(child_hwnd) } {
                unsafe {
                    let _ = win32_passthrough::ShowWindow(child_hwnd, win32_passthrough::SW_SHOWNA);
                }
            }
            let _ = unsafe { controller.SetIsVisible(true) };
        } else {
            let _ = unsafe { controller.SetIsVisible(false) };
            if hide_hwnd && has_child_hwnd {
                unsafe {
                    let _ = win32_passthrough::ShowWindow(child_hwnd, win32_passthrough::SW_HIDE);
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn set_webview_controller_visible(webview: &tauri::Webview, visible: bool, _hide_hwnd: bool) {
    if visible {
        let _ = webview.show();
    } else {
        let _ = webview.hide();
    }
}

#[cfg(windows)]
fn try_suspend_webview(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
    expected_gen: u64,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, ICoreWebView2_3, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
    };
    use webview2_com::TrySuspendCompletedHandler;
    use windows::core::Interface;
    use windows::Win32::Foundation::HWND;

    let app_cb = app.clone();
    let sid_cb = surface_id.to_string();
    let _ = webview.with_webview(move |platform_wv| {
        if ready_to_try_suspend(&sid_cb, expected_gen).is_none() {
            return;
        }
        let controller = platform_wv.controller();
        // WebView2 requires IsVisible == false before TrySuspend can succeed.
        let _ = unsafe { controller.SetIsVisible(false) };
        let mut child_hwnd = HWND::default();
        if unsafe { controller.ParentWindow(&mut child_hwnd) }.is_ok()
            && !child_hwnd.0.is_null()
            && !unsafe { win32_passthrough::GetParent(child_hwnd) }.0.is_null()
        {
            unsafe {
                let _ = win32_passthrough::ShowWindow(child_hwnd, win32_passthrough::SW_HIDE);
            }
        }
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };
        if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
            let _ = unsafe {
                core19.SetMemoryUsageTargetLevel(COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW)
            };
            if let Ok(mut map) = surfaces().lock() {
                if let Some(record) = map.get_mut(&sid_cb) {
                    let still_hidden = !record.visible || is_browser_globally_occluded();
                    if record.suspend_gen == expected_gen
                        && record.cdp_inflight_count == 0
                        && still_hidden
                    {
                        record.memory_low = true;
                    }
                }
            }
        }
        if let Ok(core3) = core.cast::<ICoreWebView2_3>() {
            let app_done = app_cb.clone();
            let sid_done = sid_cb.clone();
            let handler = TrySuspendCompletedHandler::create(Box::new(move |err, is_successful| {
                if err.is_ok() && is_successful {
                    if commit_scheduled_suspend(&sid_done, expected_gen).is_none() {
                        // Surface became visible or acquired a CDP lease while TrySuspend was
                        // completing; immediately resume so it never gets stuck suspended.
                        if let Some(wv) = webview_for_surface(&app_done, &sid_done) {
                            resume_webview_native(&wv);
                        }
                    }
                }
                Ok(())
            }));
            let _ = unsafe { core3.TrySuspend(&handler) };
        }
    });
}

#[cfg(not(windows))]
fn try_suspend_webview(
    _app: &tauri::AppHandle,
    _surface_id: &str,
    _webview: &tauri::Webview,
    _expected_gen: u64,
) {
}

#[cfg(windows)]
fn resume_webview_native(webview: &tauri::Webview) {
    let _ = webview.with_webview(move |platform_wv| {
        dpi_helpers::resume_controller_inline(&platform_wv.controller());
    });
}

#[cfg(not(windows))]
fn resume_webview_native(_webview: &tauri::Webview) {}

fn wake_surface_if_suspended(surface_id: &str, webview: &tauri::Webview) {
    if matches!(
        plan_surface_suspend_transition(surface_id, false),
        SuspendTransitionAction::ResumeNow
    ) {
        resume_webview_native(webview);
    }
}

fn sync_webview_suspension_lifecycle(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
    hide: bool,
) {
    match plan_surface_suspend_transition(surface_id, hide) {
        SuspendTransitionAction::ResumeNow => {
            resume_webview_native(webview);
        }
        SuspendTransitionAction::ScheduleSuspend { gen, delay_ms, .. } => {
            let app_handle = app.clone();
            let sid = surface_id.to_string();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
                if let Some(label) = ready_to_try_suspend(&sid, gen) {
                    if let Some(wv) = app_handle.get_webview(&label) {
                        try_suspend_webview(&app_handle, &sid, &wv, gen);
                    }
                }
            });
        }
        SuspendTransitionAction::NoOp => {}
    }
}

/// RAII lease held around every agent CDP operation so hidden surfaces automatically resume
/// before CDP traffic executes, stay awake while in-flight, and re-schedule hide + `TrySuspend`
/// once the last concurrent CDP operation completes.
pub struct SurfaceCdpLease {
    app: tauri::AppHandle,
    surface_id: String,
    webview: tauri::Webview,
}

pub fn acquire_surface_cdp_lease(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
) -> SurfaceCdpLease {
    let needs_resume = {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.get_mut(surface_id) {
            record.cdp_inflight_count = record.cdp_inflight_count.saturating_add(1);
            record.suspend_gen = record.suspend_gen.saturating_add(1);
            record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
            record.last_active_ms = now_epoch_ms();
            let wake = record.suspended || record.memory_low;
            record.suspended = false;
            record.memory_low = false;
            wake
        } else {
            false
        }
    };
    if needs_resume {
        resume_webview_native(webview);
    }
    SurfaceCdpLease {
        app: app.clone(),
        surface_id: surface_id.to_string(),
        webview: webview.clone(),
    }
}

impl Drop for SurfaceCdpLease {
    fn drop(&mut self) {
        let should_hide_and_suspend = {
            let mut map = surfaces().lock().unwrap();
            if let Some(record) = map.get_mut(&self.surface_id) {
                record.cdp_inflight_count = record.cdp_inflight_count.saturating_sub(1);
                record.last_active_ms = now_epoch_ms();
                record.cdp_inflight_count == 0
                    && (!record.visible || is_browser_globally_occluded())
            } else {
                false
            }
        };
        if should_hide_and_suspend {
            set_webview_controller_visible(&self.webview, false, true);
            sync_webview_suspension_lifecycle(&self.app, &self.surface_id, &self.webview, true);
            sync_webview_memory_usage_target_level(&self.app, &self.surface_id, &self.webview, true);
            crate::browser_discard::schedule_surface_idle_discard(&self.app, &self.surface_id);
        }
    }
}

/// RAII guard used exclusively around `Page.captureScreenshot` on hidden surfaces so Chromium
/// renders a real non-blank frame at offscreen `(-10000, -10000)` and immediately re-hides
/// `controller.SetIsVisible(false)` on drop.
pub struct OffscreenCaptureVisibilityGuard {
    app: tauri::AppHandle,
    surface_id: String,
    webview: tauri::Webview,
    was_hidden: bool,
}

pub fn acquire_offscreen_capture_visibility(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
) -> OffscreenCaptureVisibilityGuard {
    let (is_hidden, needs_resume, rw, rh) = {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.get_mut(surface_id) {
            let hidden = !record.visible
                || is_browser_globally_occluded()
                || record.navigation_error.is_some();
            let wake = if hidden {
                record.suspend_gen = record.suspend_gen.saturating_add(1);
                record.memory_trim_gen = record.memory_trim_gen.saturating_add(1);
                record.last_active_ms = now_epoch_ms();
                let was_s = record.suspended || record.memory_low;
                record.suspended = false;
                record.memory_low = false;
                was_s
            } else {
                false
            };
            (hidden, wake, record.width, record.height)
        } else {
            (false, false, 1280.0, 800.0)
        }
    };
    if is_hidden {
        if needs_resume {
            resume_webview_native(webview);
        }
        let (ox, oy, ow, oh) = offscreen_bounds_for(rw, rh);
        #[cfg(windows)]
        {
            use windows::Win32::Foundation::{HWND, RECT};
            let scale = cached_main_window_scale_factor(Some(app));
            let geom = compute_child_webview_win32_geometry(ox, oy, ow, oh, scale, false);
            let local_rect = RECT {
                left: geom.controller_left,
                top: geom.controller_top,
                right: geom.controller_right,
                bottom: geom.controller_bottom,
            };
            let _ = webview.with_webview(move |platform_wv| {
                let controller = platform_wv.controller();
                let mut child_hwnd = HWND::default();
                let has_child_hwnd = unsafe { controller.ParentWindow(&mut child_hwnd) }.is_ok()
                    && !child_hwnd.0.is_null()
                    && !unsafe { win32_passthrough::GetParent(child_hwnd) }.0.is_null();
                if has_child_hwnd {
                    unsafe {
                        let _ = win32_passthrough::set_window_pos(
                            child_hwnd,
                            HWND::default(),
                            geom.hwnd_x,
                            geom.hwnd_y,
                            geom.hwnd_width,
                            geom.hwnd_height,
                            win32_passthrough::SWP_NOACTIVATE | win32_passthrough::SWP_NOZORDER,
                        );
                        if !win32_passthrough::is_window_visible(child_hwnd) {
                            let _ = win32_passthrough::ShowWindow(
                                child_hwnd,
                                win32_passthrough::SW_SHOWNA,
                            );
                        }
                    }
                    let _ = unsafe { controller.SetBounds(local_rect) };
                }
                let _ = unsafe { controller.SetIsVisible(true) };
            });
        }
        #[cfg(not(windows))]
        {
            let _ = (ox, oy, ow, oh);
            let _ = webview.show();
        }
    }
    OffscreenCaptureVisibilityGuard {
        app: app.clone(),
        surface_id: surface_id.to_string(),
        webview: webview.clone(),
        was_hidden: is_hidden,
    }
}

impl Drop for OffscreenCaptureVisibilityGuard {
    fn drop(&mut self) {
        if !self.was_hidden {
            return;
        }
        let (still_hidden, cdp_inflight) = surfaces()
            .lock()
            .ok()
            .and_then(|map| {
                map.get(&self.surface_id).map(|r| {
                    (
                        !r.visible
                            || is_browser_globally_occluded()
                            || r.navigation_error.is_some(),
                        r.cdp_inflight_count,
                    )
                })
            })
            .unwrap_or((true, 0));
        if still_hidden {
            set_webview_controller_visible(&self.webview, false, true);
            if cdp_inflight == 0 {
                sync_webview_suspension_lifecycle(&self.app, &self.surface_id, &self.webview, true);
            }
        }
    }
}

#[allow(dead_code)]
fn sync_webview_memory_usage_target_level(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
    low: bool,
) {
    match plan_memory_usage_transition(surface_id, low) {
        MemoryTargetAction::RestoreNormalNow => {
            set_webview_memory_usage_target_level(webview, false);
        }
        MemoryTargetAction::ScheduleLow { gen, .. } => {
            let app_handle = app.clone();
            let sid = surface_id.to_string();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(LOW_MEMORY_TRIM_DELAY_MS)).await;
                if let Some(label) = commit_scheduled_low_memory_trim(&sid, gen) {
                    if let Some(wv) = app_handle.get_webview(&label) {
                        set_webview_memory_usage_target_level(&wv, true);
                    }
                }
            });
        }
        MemoryTargetAction::NoOp => {}
    }
}

#[cfg(windows)]
fn set_webview_memory_usage_target_level(webview: &tauri::Webview, low: bool) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_19, COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW,
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL,
    };
    use windows::core::Interface;

    let target_level = if low {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW
    } else {
        COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
    };
    let _ = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        if let Ok(core) = unsafe { controller.CoreWebView2() } {
            if let Ok(core19) = core.cast::<ICoreWebView2_19>() {
                let _ = unsafe { core19.SetMemoryUsageTargetLevel(target_level) };
            }
        }
    });
}

#[cfg(not(windows))]
fn set_webview_memory_usage_target_level(_webview: &tauri::Webview, _low: bool) {}

/// Parks every other currently-visible surface offscreen and trims its WebView2 memory target
/// level to LOW without closing its process, keeping background thread browsers alive.
fn take_other_visible_surface_targets(
    active_surface_id: Option<&str>,
) -> Vec<(String, String, f64, f64)> {
    let mut map = surfaces().lock().unwrap();
    let mut targets = Vec::new();
    for record in map.values_mut() {
        if active_surface_id.is_some_and(|sid| sid == record.surface_id) {
            continue;
        }
        if record.visible {
            record.visible = false;
            record.revision = record.revision.saturating_add(1);
            targets.push((
                record.surface_id.clone(),
                record.label.clone(),
                record.width,
                record.height,
            ));
        }
    }
    targets
}

fn hide_other_visible_surfaces_except(
    app: &tauri::AppHandle,
    active_surface_id: Option<&str>,
) -> usize {
    let targets = take_other_visible_surface_targets(active_surface_id);
    let mut hidden = 0;
    for (sid, label, rw, rh) in targets {
        if let Some(webview) = app.get_webview(&label) {
            let (px, py, pw, ph) = offscreen_bounds_for(rw, rh);
            apply_webview_bounds(Some(app), &sid, &webview, px, py, pw, ph);
            sync_webview_suspension_lifecycle(app, &sid, &webview, true);
            sync_webview_memory_usage_target_level(app, &sid, &webview, true);
            crate::browser_discard::schedule_surface_idle_discard(app, &sid);
            hidden += 1;
        }
    }
    hidden
}

fn close_inactive_browser_surfaces_except(
    app: &tauri::AppHandle,
    active_workspace_id: Option<&str>,
    active_surface_id: Option<&str>,
) -> usize {
    let labels = take_inactive_browser_surface_labels(active_workspace_id, active_surface_id);
    let mut closed = 0;
    for label in labels {
        if let Some(webview) = app.get_webview(&label) {
            if webview.close().is_ok() {
                closed += 1;
            }
        }
    }
    closed
}

#[allow(dead_code)]
pub fn close_inactive_browser_surfaces(
    app: &tauri::AppHandle,
    active_workspace_id: Option<&str>,
) -> usize {
    close_inactive_browser_surfaces_except(app, active_workspace_id, None)
}

#[cfg(windows)]
pub fn refresh_main_window_scale_factor(app: Option<&tauri::AppHandle>) -> f64 {
    let owned_fallback = if app.is_none() {
        cached_app_handle().or_else(|| crate::get_app_handle().cloned())
    } else {
        None
    };
    let handle_ref = app.or(owned_fallback.as_ref());
    let scale = handle_ref
        .and_then(|handle| {
            handle
                .get_window("main")
                .or_else(|| handle.windows().into_values().next())
        })
        .and_then(|win| win.scale_factor().ok())
        .filter(|sf| sf.is_finite() && *sf > 0.0)
        .unwrap_or(1.0);
    CACHED_WINDOW_SCALE_BITS.store(scale.to_bits(), std::sync::atomic::Ordering::Release);
    scale
}

#[cfg(not(windows))]
pub fn refresh_main_window_scale_factor(_app: Option<&tauri::AppHandle>) -> f64 {
    1.0
}

#[cfg(windows)]
pub fn set_cached_window_scale_factor(scale: f64) {
    if scale.is_finite() && scale > 0.0 {
        CACHED_WINDOW_SCALE_BITS.store(scale.to_bits(), std::sync::atomic::Ordering::Release);
    }
}

#[cfg(not(windows))]
pub fn set_cached_window_scale_factor(_scale: f64) {}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct ChildWebviewWin32Geometry {
    hwnd_x: i32,
    hwnd_y: i32,
    hwnd_width: i32,
    hwnd_height: i32,
    controller_left: i32,
    controller_top: i32,
    controller_right: i32,
    controller_bottom: i32,
    bring_to_front: bool,
}

/// Computes physical Win32 child wrapper HWND bounds and local `(0, 0)` controller bounds,
/// using exact right/bottom edge rounding (`round((x + w) * scale) - round(x * scale)`) so
/// fractional DPI scaling (1.25x, 1.5x) has zero 1–2px right/bottom drift.
fn compute_child_webview_win32_geometry(
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    scale: f64,
    notify_parent_pos: bool,
) -> ChildWebviewWin32Geometry {
    let safe_scale = if scale.is_finite() && scale > 0.0 {
        scale
    } else {
        1.0
    };
    let hwnd_x = (x * safe_scale).round() as i32;
    let hwnd_y = (y * safe_scale).round() as i32;
    let hwnd_right = ((x + width.max(1.0)) * safe_scale).round() as i32;
    let hwnd_bottom = ((y + height.max(1.0)) * safe_scale).round() as i32;
    let hwnd_width = (hwnd_right - hwnd_x).max(1);
    let hwnd_height = (hwnd_bottom - hwnd_y).max(1);
    ChildWebviewWin32Geometry {
        hwnd_x,
        hwnd_y,
        hwnd_width,
        hwnd_height,
        controller_left: 0,
        controller_top: 0,
        controller_right: hwnd_width,
        controller_bottom: hwnd_height,
        bring_to_front: notify_parent_pos && x > -5000.0 && y > -5000.0,
    }
}

#[cfg(windows)]
fn cached_main_window_scale_factor(app: Option<&tauri::AppHandle>) -> f64 {
    let bits = CACHED_WINDOW_SCALE_BITS.load(std::sync::atomic::Ordering::Acquire);
    if bits != 0 {
        let val = f64::from_bits(bits);
        if val.is_finite() && val > 0.0 {
            return val;
        }
    }
    refresh_main_window_scale_factor(app)
}

fn apply_webview_bounds(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    webview: &tauri::Webview,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) {
    apply_webview_bounds_with_resume(app, surface_id, webview, x, y, width, height, false);
}

fn apply_webview_bounds_with_resume(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    webview: &tauri::Webview,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    needs_resume: bool,
) {
    #[cfg(windows)]
    let _ = refresh_main_window_scale_factor(app);
    apply_webview_bounds_coalesced_inner(
        app,
        surface_id,
        webview,
        x,
        y,
        width,
        height,
        None,
        true,
        needs_resume,
    );
}

fn apply_webview_bounds_coalesced(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    webview: &tauri::Webview,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    expected_seq: Option<u64>,
    notify_parent_pos: bool,
) {
    apply_webview_bounds_coalesced_inner(
        app,
        surface_id,
        webview,
        x,
        y,
        width,
        height,
        expected_seq,
        notify_parent_pos,
        false,
    );
}

#[allow(clippy::too_many_arguments)]
fn apply_webview_bounds_coalesced_inner(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    webview: &tauri::Webview,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    _expected_seq: Option<u64>,
    notify_parent_pos: bool,
    needs_resume: bool,
) {
    #[cfg(windows)]
    {
        use windows::Win32::Foundation::{HWND, RECT};

        let should_dispatch = {
            let mut map = surfaces().lock().unwrap();
            match map.get_mut(surface_id) {
                Some(record) => {
                    let merged_notify = notify_parent_pos
                        || record
                            .pending_bounds
                            .is_some_and(|pending| pending.notify_parent_pos);
                    let merged_resume = needs_resume
                        || record
                            .pending_bounds
                            .is_some_and(|pending| pending.needs_resume);
                    record.pending_bounds = Some(PendingWin32Bounds {
                        x,
                        y,
                        width,
                        height,
                        notify_parent_pos: merged_notify,
                        needs_resume: merged_resume,
                    });
                    if record.bounds_dispatch_pending {
                        false
                    } else {
                        record.bounds_dispatch_pending = true;
                        true
                    }
                }
                None => true,
            }
        };
        if !should_dispatch {
            return;
        }

        let app_owned = app.cloned().or_else(cached_app_handle);
        let sid_owned = surface_id.to_string();
        let fallback_target = PendingWin32Bounds {
            x,
            y,
            width,
            height,
            notify_parent_pos,
            needs_resume,
        };
        let dispatched = webview.with_webview(move |platform_wv| {
            let (target, prev_pos, prev_size, prev_scale, prev_cutouts, cdp_inflight, target_zoom, prev_zoom) = {
                let mut map = surfaces().lock().unwrap();
                match map.get_mut(&sid_owned) {
                    Some(record) => {
                        record.bounds_dispatch_pending = false;
                        let taken = record.pending_bounds.take().unwrap_or(fallback_target);
                        (
                            taken,
                            record.applied_position,
                            record.applied_size,
                            record.applied_scale,
                            record.applied_cutouts.clone(),
                            record.cdp_inflight_count,
                            effective_surface_zoom(record),
                            record.applied_zoom,
                        )
                    }
                    None => (fallback_target, None, None, None, None, 0, 1.0, None),
                }
            };

            let scale = if target.notify_parent_pos {
                refresh_main_window_scale_factor(app_owned.as_ref())
            } else {
                cached_main_window_scale_factor(app_owned.as_ref())
            };
            let geom = compute_child_webview_win32_geometry(
                target.x,
                target.y,
                target.width,
                target.height,
                scale,
                target.notify_parent_pos,
            );
            let onscreen = target.x > -5000.0 && target.y > -5000.0;
            let local_cutouts = if onscreen {
                compute_surface_win32_cutouts(
                    target.x,
                    target.y,
                    target.width,
                    target.height,
                    scale,
                    &current_browser_occlusion_cutouts(),
                )
                .local_cutouts
            } else {
                Vec::new()
            };

            let prev_geom = match (prev_pos, prev_size) {
                (Some((px, py)), Some((pw, ph))) => Some(compute_child_webview_win32_geometry(
                    px,
                    py,
                    pw,
                    ph,
                    prev_scale.unwrap_or(scale),
                    false,
                )),
                _ => None,
            };
            let moved = match prev_pos {
                Some((ax, ay)) => (ax - target.x).abs() >= 0.5 || (ay - target.y).abs() >= 0.5,
                None => true,
            };
            let resized = match prev_size {
                Some((aw, ah)) => {
                    (aw - target.width).abs() >= 0.5 || (ah - target.height).abs() >= 0.5
                }
                None => true,
            };
            let scale_changed = prev_scale.is_some_and(|ps| (ps - scale).abs() > 1e-4);
            let cutouts_changed = match prev_cutouts.as_ref() {
                Some(prev) => {
                    prev != &local_cutouts
                        || (!local_cutouts.is_empty()
                            && prev_geom.is_none_or(|pg| {
                                pg.hwnd_width != geom.hwnd_width
                                    || pg.hwnd_height != geom.hwnd_height
                            }))
                }
                None => !local_cutouts.is_empty(),
            };
            let prev_onscreen = prev_pos.is_some_and(|(px, py)| px > -5000.0 && py > -5000.0);
            let visibility_changed = prev_pos.is_none() || prev_onscreen != onscreen;
            let zoom_changed = prev_zoom.is_none_or(|pz| (pz - target_zoom).abs() > 1e-4);

            if !moved
                && !resized
                && !scale_changed
                && !cutouts_changed
                && !visibility_changed
                && !zoom_changed
                && !target.notify_parent_pos
                && !target.needs_resume
            {
                return;
            }

            let expanding = prev_geom.is_some_and(|pg| {
                geom.hwnd_width > pg.hwnd_width || geom.hwnd_height > pg.hwnd_height
            });
            let local_rect = RECT {
                left: geom.controller_left,
                top: geom.controller_top,
                right: geom.controller_right,
                bottom: geom.controller_bottom,
            };
            let controller = platform_wv.controller();
            if onscreen && target.needs_resume {
                dpi_helpers::resume_controller_inline(&controller);
            }
            let mut child_hwnd = HWND::default();
            let has_child_hwnd = unsafe { controller.ParentWindow(&mut child_hwnd) }.is_ok()
                && !child_hwnd.0.is_null()
                && !unsafe { win32_passthrough::GetParent(child_hwnd) }.0.is_null();

            if has_child_hwnd {
                let (insert_after, base_flags) = if geom.bring_to_front {
                    (
                        win32_passthrough::HWND_TOP,
                        win32_passthrough::SWP_NOACTIVATE | win32_passthrough::SWP_NOOWNERZORDER,
                    )
                } else {
                    (
                        HWND::default(),
                        win32_passthrough::SWP_NOACTIVATE | win32_passthrough::SWP_NOZORDER,
                    )
                };
                let flags = if !target.notify_parent_pos && scale_changed { // Preserve pixels during left-edge drag; discard only on DPI change.
                    base_flags | win32_passthrough::SWP_NOCOPYBITS
                } else {
                    base_flags
                };

                if moved || resized || scale_changed || geom.bring_to_front {
                    if expanding {
                        // Expanding: grow child HWND first so WebView2 never clips during SetBounds.
                        unsafe {
                            let _ = win32_passthrough::set_window_pos(
                                child_hwnd,
                                insert_after,
                                geom.hwnd_x,
                                geom.hwnd_y,
                                geom.hwnd_width,
                                geom.hwnd_height,
                                flags,
                            );
                        }
                        let _ = unsafe { controller.SetBounds(local_rect) };
                    } else {
                        // Shrinking or same size: shrink controller first, then child HWND.
                        let _ = unsafe { controller.SetBounds(local_rect) };
                        unsafe {
                            let _ = win32_passthrough::set_window_pos(
                                child_hwnd,
                                insert_after,
                                geom.hwnd_x,
                                geom.hwnd_y,
                                geom.hwnd_width,
                                geom.hwnd_height,
                                flags,
                            );
                        }
                    }
                }

                if cutouts_changed {
                    unsafe {
                        win32_passthrough::apply_child_hwnd_region(
                            child_hwnd,
                            geom.hwnd_width,
                            geom.hwnd_height,
                            &local_cutouts,
                        );
                    }
                }

                if zoom_changed {
                    let _ = unsafe { controller.SetZoomFactor(target_zoom) };
                }

                if onscreen {
                    if visibility_changed || scale_changed || target.notify_parent_pos {
                        dpi_helpers::sync_child_controller_dpi(
                            &controller,
                            scale,
                            visibility_changed || scale_changed,
                        );
                    }
                    if visibility_changed || target.notify_parent_pos {
                        unsafe {
                            if !win32_passthrough::is_window_visible(child_hwnd) {
                                let _ = win32_passthrough::ShowWindow(
                                    child_hwnd,
                                    win32_passthrough::SW_SHOWNA,
                                );
                            }
                        }
                        let _ = unsafe { controller.SetIsVisible(true) };
                    }
                } else if cdp_inflight == 0 {
                    let _ = unsafe { controller.SetIsVisible(false) };
                    unsafe {
                        let _ = win32_passthrough::ShowWindow(
                            child_hwnd,
                            win32_passthrough::SW_HIDE,
                        );
                    }
                }
            } else {
                if moved || resized || scale_changed {
                    let _ = unsafe {
                        controller.SetBounds(RECT {
                            left: geom.hwnd_x,
                            top: geom.hwnd_y,
                            right: geom.hwnd_x + geom.hwnd_width,
                            bottom: geom.hwnd_y + geom.hwnd_height,
                        })
                    };
                }
                if zoom_changed {
                    let _ = unsafe { controller.SetZoomFactor(target_zoom) };
                }
                if onscreen {
                    if visibility_changed || scale_changed || target.notify_parent_pos {
                        dpi_helpers::sync_child_controller_dpi(
                            &controller,
                            scale,
                            visibility_changed || scale_changed,
                        );
                    }
                    if visibility_changed || target.notify_parent_pos {
                        let _ = unsafe { controller.SetIsVisible(true) };
                    }
                } else if cdp_inflight == 0 {
                    let _ = unsafe { controller.SetIsVisible(false) };
                }
            }

            if target.notify_parent_pos {
                let _ = unsafe { controller.NotifyParentWindowPositionChanged() };
            }

            // Record applied state only after Win32 positioning actually executed.
            if let Ok(mut map) = surfaces().lock() {
                if let Some(record) = map.get_mut(&sid_owned) {
                    record.applied_position = Some((target.x, target.y));
                    record.applied_size = Some((target.width, target.height));
                    record.applied_scale = Some(scale);
                    record.applied_cutouts = Some(local_cutouts);
                    record.applied_zoom = Some(target_zoom);
                }
            }
        });

        if dispatched.is_err() {
            if let Ok(mut map) = surfaces().lock() {
                if let Some(record) = map.get_mut(surface_id) {
                    record.bounds_dispatch_pending = false;
                    record.pending_bounds = None;
                }
            }
            let _ = webview.set_position(tauri::LogicalPosition::new(x, y));
            let _ = webview.set_size(tauri::LogicalSize::new(width, height));
        }
        return;
    }

    #[cfg(not(windows))]
    {
        let _ = (app, _expected_seq, notify_parent_pos);
        let (needs_move, needs_resize, target_zoom, needs_zoom) = {
            let map = surfaces().lock().unwrap();
            match map.get(surface_id) {
                Some(record) => {
                    let moved = match record.applied_position {
                        Some((ax, ay)) => (ax - x).abs() >= 0.5 || (ay - y).abs() >= 0.5,
                        None => true,
                    };
                    let resized = match record.applied_size {
                        Some((aw, ah)) => (aw - width).abs() >= 0.5 || (ah - height).abs() >= 0.5,
                        None => true,
                    };
                    let tz = effective_surface_zoom(record);
                    let zc = record.applied_zoom.is_none_or(|pz| (pz - tz).abs() > 1e-4);
                    (moved, resized, tz, zc)
                }
                None => (true, true, 1.0, false),
            }
        };
        if !needs_move && !needs_resize && !needs_zoom {
            return;
        }
        let is_offscreen = x <= OFFSCREEN.0 + 1.0 || y <= OFFSCREEN.1 + 1.0;
        if is_offscreen {
            let _ = webview.hide();
        }
        if needs_move {
            let _ = webview.set_position(tauri::LogicalPosition::new(x, y));
        }
        if needs_resize {
            let _ = webview.set_size(tauri::LogicalSize::new(width, height));
        }
        if needs_zoom {
            let _ = webview.set_zoom(target_zoom);
        }
        if !is_offscreen {
            let _ = webview.show();
        }
        if let Ok(mut map) = surfaces().lock() {
            if let Some(record) = map.get_mut(surface_id) {
                record.applied_position = Some((x, y));
                record.applied_size = Some((width, height));
                record.applied_zoom = Some(target_zoom);
            }
        }
    }
}

#[cfg(windows)]
fn stop_webview_navigation(webview: &tauri::Webview) {
    let _ = webview.with_webview(|platform_wv| {
        if let Ok(core) = unsafe { platform_wv.controller().CoreWebView2() } {
            let _ = unsafe { core.Stop() };
        }
    });
}

#[cfg(not(windows))]
fn stop_webview_navigation(webview: &tauri::Webview) {
    let _ = webview.eval("window.stop()");
}

#[cfg(windows)]
fn reload_webview_native(webview: &tauri::Webview, fallback_url: &str, prefer_navigate: bool) {
    if prefer_navigate {
        if let Ok(url) = fallback_url.parse() {
            let _ = webview.navigate(url);
            return;
        }
    }
    let fallback = fallback_url.to_string();
    let wv_clone = webview.clone();
    if webview
        .with_webview(move |platform_wv| {
            let ok = unsafe { platform_wv.controller().CoreWebView2() }
                .and_then(|core| unsafe { core.Reload() })
                .is_ok();
            if !ok {
                if let Ok(url) = fallback.parse() {
                    let _ = wv_clone.navigate(url);
                }
            }
        })
        .is_err()
    {
        if let Ok(url) = fallback_url.parse() {
            let _ = webview.navigate(url);
        } else {
            let _ = webview.reload();
        }
    }
}

#[cfg(not(windows))]
fn reload_webview_native(webview: &tauri::Webview, fallback_url: &str, prefer_navigate: bool) {
    if prefer_navigate {
        if let Ok(url) = fallback_url.parse() {
            let _ = webview.navigate(url);
            return;
        }
    }
    if webview.reload().is_err() {
        if let Ok(url) = fallback_url.parse() {
            let _ = webview.navigate(url);
        }
    }
}

#[cfg(windows)]
fn set_webview_zoom_factor(webview: &tauri::Webview, zoom: f64) {
    let clamped = zoom.clamp(MIN_DEVICE_ZOOM_FACTOR, MAX_ZOOM_FACTOR);
    let _ = webview.with_webview(move |platform_wv| {
        let _ = unsafe { platform_wv.controller().SetZoomFactor(clamped) };
    });
}

#[cfg(not(windows))]
fn set_webview_zoom_factor(webview: &tauri::Webview, zoom: f64) {
    let clamped = zoom.clamp(MIN_DEVICE_ZOOM_FACTOR, MAX_ZOOM_FACTOR);
    let _ = webview.set_zoom(clamped);
}

#[cfg(windows)]
fn open_webview_devtools(webview: &tauri::Webview) {
    let _ = webview.with_webview(move |platform_wv| {
        if let Ok(core) = unsafe { platform_wv.controller().CoreWebView2() } {
            let _ = unsafe { core.OpenDevToolsWindow() };
        }
    });
}

#[cfg(not(windows))]
fn open_webview_devtools(webview: &tauri::Webview) {
    #[cfg(debug_assertions)]
    webview.open_devtools();
    #[cfg(not(debug_assertions))]
    {
        let _ = webview;
    }
}

#[cfg(windows)]
fn clear_webview_profile_data(webview: &tauri::Webview) {
    use webview2_com::Microsoft::Web::WebView2::Win32 as wv2;
    use webview2_com::ClearBrowsingDataCompletedHandler;
    use windows::core::Interface;

    let _ = webview.with_webview(move |platform_wv| {
        if let Ok(core) = unsafe { platform_wv.controller().CoreWebView2() } {
            if let Ok(core13) = core.cast::<wv2::ICoreWebView2_13>() {
                if let Ok(profile) = unsafe { core13.Profile() } {
                    if let Ok(profile2) = profile.cast::<wv2::ICoreWebView2Profile2>() {
                        // Clear external cookies/cache/history without wiping Kite UI localStorage/IndexedDB.
                        let kinds = wv2::COREWEBVIEW2_BROWSING_DATA_KINDS_COOKIES
                            | wv2::COREWEBVIEW2_BROWSING_DATA_KINDS_DISK_CACHE
                            | wv2::COREWEBVIEW2_BROWSING_DATA_KINDS_DOWNLOAD_HISTORY
                            | wv2::COREWEBVIEW2_BROWSING_DATA_KINDS_GENERAL_AUTOFILL
                            | wv2::COREWEBVIEW2_BROWSING_DATA_KINDS_BROWSING_HISTORY;
                        let handler = ClearBrowsingDataCompletedHandler::create(Box::new(|_| Ok(())));
                        let _ = unsafe { profile2.ClearBrowsingData(kinds, &handler) };
                    }
                }
            }
        }
    });
}

#[cfg(not(windows))]
fn clear_webview_profile_data(webview: &tauri::Webview) {
    let _ = webview.clear_all_browsing_data();
}

/// Plans a managed popup child tab inheriting parent workspace, scope, and ownership.
pub fn open_popup_surface_for_parent(
    parent_surface_id: &str,
    raw_url: &str,
) -> Result<(SurfacePlacement, bool), String> {
    let (stored_url, _) = browser_urls(raw_url).ok_or_else(|| ERR_INVALID.to_string())?;
    let parent_meta = {
        let map = surfaces().lock().unwrap();
        let parent = map
            .get(parent_surface_id)
            .ok_or_else(|| ERR_NOT_FOUND.to_string())?;
        (
            parent.descriptor_id.clone(),
            parent.workspace_id.clone(),
            parent.owner_kind.clone(),
            parent.owner_thread_id.clone(),
            parent.creator_thread_id.clone(),
            parent.isolated,
            parent.visible,
            parent.width,
            parent.height,
            parent.owner_kind == "agent" && !parent.takeover_requested,
        )
    };
    let (
        descriptor_id,
        workspace_id,
        owner_kind,
        owner_thread_id,
        creator_thread_id,
        isolated,
        parent_visible,
        width,
        height,
        is_agent_controlled,
    ) = parent_meta;

    if is_agent_controlled {
        let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
        let open_ports: Vec<u16> = all_open_surface_urls()
            .into_iter()
            .filter_map(|u| crate::browser_policy::parse_origin_and_port(&u))
            .filter(|(_, h, _)| crate::browser_policy::is_loopback_host(h))
            .map(|(_, _, p)| p)
            .collect();
        let decision =
            crate::browser_policy::evaluate_navigation_url(&stored_url, &policy, &open_ports);
        match decision {
            crate::browser_policy::PolicyDecision::Allow => {}
            crate::browser_policy::PolicyDecision::Ask { rule_hint, .. }
                if crate::browser_policy::is_session_approved(
                    crate::browser_policy::ApprovalKind::Navigation,
                    &rule_hint,
                ) => {}
            crate::browser_policy::PolicyDecision::Deny { reason } => {
                return Err(format!("popup_blocked: {reason}"));
            }
            crate::browser_policy::PolicyDecision::PauseForUser { reason, .. } => {
                return Err(format!("popup_paused: {reason}"));
            }
            crate::browser_policy::PolicyDecision::Ask { reason, .. } => {
                return Err(format!("popup_requires_approval: {reason}"));
            }
        }
    }

    let popup_id = if owner_kind == "agent" {
        format!("agent-tab-{}", Uuid::new_v4())
    } else {
        Uuid::new_v4().to_string()
    };
    let req = json!({
        "surfaceId": popup_id,
        "descriptorId": descriptor_id,
        "workspaceId": workspace_id,
        "url": stored_url,
        "visible": false,
        "ownerKind": owner_kind,
        "ownerThreadId": owner_thread_id,
        "creatorThreadId": creator_thread_id,
        "isolated": isolated,
        "bounds": {
            "x": 0.0,
            "y": 40.0,
            "width": width.max(320.0),
            "height": height.max(240.0)
        }
    });
    let placement = open_surface(&req)?;
    if let Ok(mut map) = surfaces().lock() {
        if let Some(parent) = map.get_mut(parent_surface_id) {
            if !parent.spawned_popups.contains(&placement.surface_id) {
                parent.spawned_popups.push(placement.surface_id.clone());
                parent.revision = parent.revision.saturating_add(1);
            }
        }
    }
    Ok((placement, parent_visible))
}

async fn handle_child_new_window_request(
    app: tauri::AppHandle,
    parent_surface_id: String,
    raw_url: String,
) {
    let parent_is_agent = surfaces()
        .lock()
        .ok()
        .and_then(|map| map.get(&parent_surface_id).map(|p| p.owner_kind == "agent"))
        .unwrap_or(false);
    if parent_is_agent {
        let _ = evict_excess_agent_surfaces_before_open(&app, Some(&parent_surface_id));
    }
    match open_popup_surface_for_parent(&parent_surface_id, &raw_url) {
        Ok((placement, should_reveal)) => {
            if let Err(err) = mount_browser(&app, &placement).await {
                surfaces().lock().unwrap().remove(&placement.surface_id);
                log_trace(&format!("browser popup mount failed: {err}"));
                return;
            }
            let _ = app.emit("browser:surface-updated", placement.view.clone());
            if should_reveal {
                let _ = app.emit(
                    "browser:reveal-surface",
                    json!({
                        "surfaceId": placement.surface_id,
                        "workspaceId": placement.workspace_id,
                        "ownerThreadId": placement.owner_thread_id,
                        "view": placement.view,
                    }),
                );
            }
        }
        Err(reason) => {
            log_trace(&format!(
                "browser popup rejected for parent {parent_surface_id} ({raw_url}): {reason}"
            ));
            let _ = app.emit(
                "browser:popup-blocked",
                json!({
                    "parentSurfaceId": parent_surface_id,
                    "url": raw_url,
                    "reason": reason,
                }),
            );
        }
    }
}

pub fn update_surface_favicon(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    url: Option<String>,
) {
    let normalized = url
        .map(|u| u.trim().to_string())
        .filter(|u| !u.is_empty() && u.len() <= MAX_URL_LENGTH);
    let view = {
        let mut map = surfaces().lock().unwrap();
        let Some(record) = map.get_mut(surface_id) else {
            return;
        };
        if record.favicon_url == normalized {
            return;
        }
        record.favicon_url = normalized;
        record.revision = record.revision.saturating_add(1);
        surface_view(record)
    };
    if let Some(handle) = app.cloned().or_else(cached_app_handle) {
        let _ = handle.emit("browser:surface-updated", view);
    }
}

#[cfg(windows)]
fn configure_child_webview_native(
    app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_COLOR, COREWEBVIEW2_WEB_ERROR_STATUS, ICoreWebView2Controller2,
        ICoreWebView2_15, ICoreWebView2_4,
    };
    use webview2_com::{
        DocumentTitleChangedEventHandler, DownloadStartingEventHandler,
        FaviconChangedEventHandler, NavigationCompletedEventHandler,
        NewWindowRequestedEventHandler,
    };
    use windows::core::{BOOL, HSTRING, Interface, PCWSTR, PWSTR};

    let dark_background = surfaces()
        .lock()
        .ok()
        .and_then(|map| map.get(surface_id).map(|r| r.dark_background))
        .unwrap_or(true);
    let app_for_nav = app.clone();
    let sid_for_nav = surface_id.to_string();
    let app_for_popup = app.clone();
    let sid_for_popup = surface_id.to_string();
    let app_for_dl = app.clone();
    let sid_for_dl = surface_id.to_string();
    let app_for_fav = app.clone();
    let sid_for_fav = surface_id.to_string();
    let app_for_title = app.clone();
    let sid_for_title = surface_id.to_string();

    let initial_scale = refresh_main_window_scale_factor(Some(app));
    let _ = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        dpi_helpers::configure_child_controller_dpi(&controller, initial_scale);
        if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
            let bg = if dark_background {
                COREWEBVIEW2_COLOR {
                    A: 255,
                    R: 0x14,
                    G: 0x14,
                    B: 0x14,
                }
            } else {
                COREWEBVIEW2_COLOR {
                    A: 255,
                    R: 0xfa,
                    G: 0xfa,
                    B: 0xfa,
                }
            };
            let _ = unsafe { controller2.SetDefaultBackgroundColor(bg) };
        }
        let Ok(core) = (unsafe { controller.CoreWebView2() }) else {
            return;
        };

        // 1. Disable Microsoft Edge's built-in error page so Kite renders its own themed view.
        if let Ok(settings) = unsafe { core.Settings() } {
            let _ = unsafe { settings.SetIsBuiltInErrorPageEnabled(false) };
        }

        // 2. Intercept NavigationCompleted to capture transport/DNS/TLS/connection failures.
        let nav_handler = NavigationCompletedEventHandler::create(Box::new(move |wv, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let mut is_success = BOOL(1);
            let _ = unsafe { args.IsSuccess(&mut is_success) };
            let mut web_error = COREWEBVIEW2_WEB_ERROR_STATUS(0);
            let _ = unsafe { args.WebErrorStatus(&mut web_error) };

            let mut current_url = String::new();
            if let Some(core_wv) = wv {
                let mut src_pwstr = PWSTR::null();
                if unsafe { core_wv.Source(&mut src_pwstr) }.is_ok() && !src_pwstr.is_null() {
                    current_url = unsafe { src_pwstr.to_string() }.unwrap_or_default();
                    unsafe {
                        windows::Win32::System::Com::CoTaskMemFree(Some(
                            src_pwstr.as_ptr() as *const core::ffi::c_void,
                        ));
                    }
                }
            }
            if current_url.is_empty() || current_url == "about:blank" {
                if let Some(known) = surface_url_of(&sid_for_nav) {
                    current_url = known;
                }
            }

            if !is_success.as_bool() {
                if let Some(err_info) = classify_web_error_status(web_error.0, &current_url) {
                    let app_clone = app_for_nav.clone();
                    let sid_clone = sid_for_nav.clone();
                    tauri::async_runtime::spawn(async move {
                        record_surface_navigation_error(Some(&app_clone), &sid_clone, Some(err_info));
                    });
                }
            } else {
                let had_error = surface_navigation_error(&sid_for_nav).is_some();
                if had_error {
                    let app_clone = app_for_nav.clone();
                    let sid_clone = sid_for_nav.clone();
                    tauri::async_runtime::spawn(async move {
                        record_surface_navigation_error(Some(&app_clone), &sid_clone, None);
                    });
                }
            }
            Ok(())
        }));
        let mut nav_token: i64 = 0;
        let _ = unsafe { core.add_NavigationCompleted(&nav_handler, &mut nav_token) };

        // 3. Intercept target="_blank" / window.open() into managed RightDock tabs.
        let popup_handler = NewWindowRequestedEventHandler::create(Box::new(move |_wv, args| {
            let Some(args) = args else {
                return Ok(());
            };
            let _ = unsafe { args.SetHandled(true) };
            let mut uri_pwstr = PWSTR::null();
            if unsafe { args.Uri(&mut uri_pwstr) }.is_ok() && !uri_pwstr.is_null() {
                let uri = unsafe { uri_pwstr.to_string() }.unwrap_or_default();
                unsafe {
                    windows::Win32::System::Com::CoTaskMemFree(Some(
                        uri_pwstr.as_ptr() as *const core::ffi::c_void,
                    ));
                }
                if !uri.trim().is_empty() {
                    let app_clone = app_for_popup.clone();
                    let sid_clone = sid_for_popup.clone();
                    tauri::async_runtime::spawn(async move {
                        handle_child_new_window_request(app_clone, sid_clone, uri).await;
                    });
                }
            }
            Ok(())
        }));
        let mut popup_token: i64 = 0;
        let _ = unsafe { core.add_NewWindowRequested(&popup_handler, &mut popup_token) };

        // 4. Enforce download guardrails via ICoreWebView2_4::add_DownloadStarting.
        if let Ok(core4) = core.cast::<ICoreWebView2_4>() {
            let dl_handler = DownloadStartingEventHandler::create(Box::new(move |_wv, args| {
                let Some(args) = args else {
                    return Ok(());
                };
                let mut dl_uri = String::new();
                if let Ok(op) = unsafe { args.DownloadOperation() } {
                    let mut uri_pwstr = PWSTR::null();
                    if unsafe { op.Uri(&mut uri_pwstr) }.is_ok() && !uri_pwstr.is_null() {
                        dl_uri = unsafe { uri_pwstr.to_string() }.unwrap_or_default();
                        unsafe {
                            windows::Win32::System::Com::CoTaskMemFree(Some(
                                uri_pwstr.as_ptr() as *const core::ffi::c_void,
                            ));
                        }
                    }
                }
                let mut result_path = String::new();
                let mut path_pwstr = PWSTR::null();
                if unsafe { args.ResultFilePath(&mut path_pwstr) }.is_ok() && !path_pwstr.is_null()
                {
                    result_path = unsafe { path_pwstr.to_string() }.unwrap_or_default();
                    unsafe {
                        windows::Win32::System::Com::CoTaskMemFree(Some(
                            path_pwstr.as_ptr() as *const core::ffi::c_void,
                        ));
                    }
                }
                let filename = std::path::Path::new(&result_path)
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("download")
                    .to_string();

                let (is_agent_controlled, owner_thread_id) = surfaces()
                    .lock()
                    .ok()
                    .and_then(|map| {
                        map.get(&sid_for_dl).map(|r| {
                            (
                                r.owner_kind == "agent" && !r.takeover_requested,
                                r.owner_thread_id.clone(),
                            )
                        })
                    })
                    .unwrap_or((false, None));

                let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
                let decision = crate::browser_policy::evaluate_download_request(
                    &dl_uri,
                    &filename,
                    is_agent_controlled,
                    &policy,
                );

                match decision {
                    crate::browser_policy::PolicyDecision::Deny { reason } => {
                        let _ = unsafe { args.SetCancel(true) };
                        let _ = unsafe { args.SetHandled(true) };
                        let _ = app_for_dl.emit(
                            "browser:download-event",
                            json!({
                                "status": "blocked",
                                "surfaceId": sid_for_dl,
                                "url": dl_uri,
                                "filename": filename,
                                "reason": reason,
                            }),
                        );
                    }
                    crate::browser_policy::PolicyDecision::Ask { reason, rule_hint } => {
                        if crate::browser_policy::is_session_approved(
                            crate::browser_policy::ApprovalKind::Download,
                            &rule_hint,
                        ) {
                            if let Some(ref dir) = policy.download_dir {
                                let trimmed = dir.trim();
                                if !trimmed.is_empty() {
                                    let target_path = std::path::Path::new(trimmed).join(&filename);
                                    let target_h = HSTRING::from(target_path.to_string_lossy().as_ref());
                                    let _ = unsafe {
                                        args.SetResultFilePath(PCWSTR::from_raw(target_h.as_ptr()))
                                    };
                                }
                            }
                            let _ = app_for_dl.emit(
                                "browser:download-event",
                                json!({
                                    "status": "started",
                                    "surfaceId": sid_for_dl,
                                    "url": dl_uri,
                                    "filename": filename,
                                }),
                            );
                        } else {
                            let _ = unsafe { args.SetCancel(true) };
                            let _ = unsafe { args.SetHandled(true) };
                            let (pending, _rx, created_new) =
                                crate::browser_policy::enqueue_approval_coalesced(
                                    crate::browser_policy::ApprovalKind::Download,
                                    &dl_uri,
                                    &rule_hint,
                                    &reason,
                                    Some(&sid_for_dl),
                                    owner_thread_id.as_deref(),
                                );
                            if created_new {
                                crate::browser_approval_hub::emit_approval_requested(
                                    Some(&app_for_dl),
                                    &pending,
                                );
                            }
                            let _ = app_for_dl.emit(
                                "browser:download-event",
                                json!({
                                    "status": "approval_required",
                                    "surfaceId": sid_for_dl,
                                    "url": dl_uri,
                                    "filename": filename,
                                    "reason": reason,
                                    "approvalId": pending.id,
                                }),
                            );
                        }
                    }
                    crate::browser_policy::PolicyDecision::Allow
                    | crate::browser_policy::PolicyDecision::PauseForUser { .. } => {
                        if let Some(ref dir) = policy.download_dir {
                            let trimmed = dir.trim();
                            if !trimmed.is_empty() {
                                let target_path = std::path::Path::new(trimmed).join(&filename);
                                let target_h = HSTRING::from(target_path.to_string_lossy().as_ref());
                                let _ = unsafe {
                                    args.SetResultFilePath(PCWSTR::from_raw(target_h.as_ptr()))
                                };
                            }
                        }
                        let _ = app_for_dl.emit(
                            "browser:download-event",
                            json!({
                                "status": "started",
                                "surfaceId": sid_for_dl,
                                "url": dl_uri,
                                "filename": filename,
                            }),
                        );
                    }
                }
                Ok(())
            }));
            let mut dl_token: i64 = 0;
            let _ = unsafe { core4.add_DownloadStarting(&dl_handler, &mut dl_token) };
        }

        // 5. Capture page favicon updates via ICoreWebView2_15::add_FaviconChanged.
        if let Ok(core15) = core.cast::<ICoreWebView2_15>() {
            let mut fav_pwstr = PWSTR::null();
            if unsafe { core15.FaviconUri(&mut fav_pwstr) }.is_ok() && !fav_pwstr.is_null() {
                let initial_fav = unsafe { fav_pwstr.to_string() }.unwrap_or_default();
                unsafe {
                    windows::Win32::System::Com::CoTaskMemFree(Some(
                        fav_pwstr.as_ptr() as *const core::ffi::c_void,
                    ));
                }
                if !initial_fav.trim().is_empty() {
                    let app_clone = app_for_fav.clone();
                    let sid_clone = sid_for_fav.clone();
                    tauri::async_runtime::spawn(async move {
                        update_surface_favicon(Some(&app_clone), &sid_clone, Some(initial_fav));
                    });
                }
            }
            let fav_handler = FaviconChangedEventHandler::create(Box::new(move |wv, _args| {
                let mut next_fav = String::new();
                if let Some(core_wv) = wv {
                    if let Ok(c15) = core_wv.cast::<ICoreWebView2_15>() {
                        let mut pwstr = PWSTR::null();
                        if unsafe { c15.FaviconUri(&mut pwstr) }.is_ok() && !pwstr.is_null() {
                            next_fav = unsafe { pwstr.to_string() }.unwrap_or_default();
                            unsafe {
                                windows::Win32::System::Com::CoTaskMemFree(Some(
                                    pwstr.as_ptr() as *const core::ffi::c_void,
                                ));
                            }
                        }
                    }
                }
                let app_clone = app_for_fav.clone();
                let sid_clone = sid_for_fav.clone();
                let fav_opt = if next_fav.trim().is_empty() {
                    None
                } else {
                    Some(next_fav)
                };
                tauri::async_runtime::spawn(async move {
                    update_surface_favicon(Some(&app_clone), &sid_clone, fav_opt);
                });
                Ok(())
            }));
            let mut fav_token: i64 = 0;
            let _ = unsafe { core15.add_FaviconChanged(&fav_handler, &mut fav_token) };
        }

        // 6. Keep tab title synchronized live for manual and agent browsing via DocumentTitleChanged.
        let title_handler = DocumentTitleChangedEventHandler::create(Box::new(move |wv, _args| {
            let mut next_title = String::new();
            if let Some(core_wv) = wv {
                let mut pwstr = PWSTR::null();
                if unsafe { core_wv.DocumentTitle(&mut pwstr) }.is_ok() && !pwstr.is_null() {
                    next_title = unsafe { pwstr.to_string() }.unwrap_or_default();
                    unsafe {
                        windows::Win32::System::Com::CoTaskMemFree(Some(
                            pwstr.as_ptr() as *const core::ffi::c_void,
                        ));
                    }
                }
            }
            if !next_title.trim().is_empty() {
                let app_clone = app_for_title.clone();
                let sid_clone = sid_for_title.clone();
                tauri::async_runtime::spawn(async move {
                    update_surface_title_and_emit(Some(&app_clone), &sid_clone, &next_title);
                });
            }
            Ok(())
        }));
        let mut title_token: i64 = 0;
        let _ = unsafe { core.add_DocumentTitleChanged(&title_handler, &mut title_token) };
    });
}

#[cfg(not(windows))]
fn configure_child_webview_native(
    _app: &tauri::AppHandle,
    surface_id: &str,
    webview: &tauri::Webview,
) {
    let dark_background = surfaces()
        .lock()
        .ok()
        .and_then(|map| map.get(surface_id).map(|r| r.dark_background))
        .unwrap_or(true);
    let bg = if dark_background {
        tauri::webview::Color(0x14, 0x14, 0x14, 0xff)
    } else {
        tauri::webview::Color(0xfa, 0xfa, 0xfa, 0xff)
    };
    let _ = webview.set_background_color(Some(bg));
}

fn surface_expects_blank(label: &str) -> bool {
    surfaces()
        .lock()
        .ok()
        .and_then(|map| {
            map.values()
                .find(|r| r.label == label)
                .map(|r| r.url.trim().eq_ignore_ascii_case("about:blank"))
        })
        .unwrap_or(false)
}

pub async fn mount_browser(app: &tauri::AppHandle, placement: &SurfacePlacement) -> Result<(), String> {
    mount_browser_with_url(app, placement, None).await
}

async fn mount_browser_with_url(
    app: &tauri::AppHandle,
    placement: &SurfacePlacement,
    initial_url_override: Option<&str>,
) -> Result<(), String> {
    remember_app_handle(app);
    if crate::blood_browser::is_browser_disabled() {
        return Err(ERR_DISABLED.to_string());
    }
    if placement.visible {
        crate::browser_discard::cancel_dock_idle_teardown();
        let _ = crate::browser_discard::prepare_surface_for_rehydration(&placement.surface_id);
        hide_other_visible_surfaces_except(app, Some(&placement.surface_id));
    }
    if placement.owner_thread_id.is_none() {
        close_inactive_browser_surfaces_except(
            app,
            placement.workspace_id.as_deref(),
            Some(&placement.surface_id),
        );
    }
    let window = app
        .get_window("main")
        .or_else(|| app.windows().into_values().next())
        .ok_or_else(|| {
            log_trace("browser mount skipped: main window missing");
            ERR_UNAVAILABLE.to_string()
        })?;
    let url: tauri::Url = initial_url_override
        .unwrap_or(placement.url.as_str())
        .parse()
        .map_err(|_| ERR_INVALID.to_string())?;
    let has_nav_error = surface_navigation_error(&placement.surface_id).is_some();
    let (x, y, width, height) =
        if placement.visible && !is_browser_globally_occluded() && !has_nav_error {
            (placement.x, placement.y, placement.width.max(1.0), placement.height.max(1.0))
        } else {
            offscreen_bounds_for(placement.width, placement.height)
        };
    if let Some(existing) = app.get_webview(&placement.label) {
        let is_actively_visible =
            placement.visible && !is_browser_globally_occluded() && !has_nav_error;
        if is_actively_visible {
            sync_webview_suspension_lifecycle(app, &placement.surface_id, &existing, false);
        } else {
            wake_surface_if_suspended(&placement.surface_id, &existing);
        }
        let _ = existing.navigate(url);
        apply_webview_bounds(Some(app), &placement.surface_id, &existing, x, y, width, height);
        #[cfg(not(windows))]
        if is_actively_visible {
            let _ = existing.show();
        } else {
            let _ = existing.hide();
        }
        if !is_actively_visible {
            sync_webview_suspension_lifecycle(app, &placement.surface_id, &existing, true);
        }
        if is_actively_visible {
            let sid = placement.surface_id.clone();
            let wv = existing.clone();
            tauri::async_runtime::spawn(async move {
                crate::browser_cdp::clear_auto_background_viewport_emulation(&sid, &wv).await;
            });
        }
        return Ok(());
    }
    // `on_navigation` and `on_page_load` are the Tauri 2 hooks enabled with the
    // unstable API. Both pass only the URL: WebView2 NavigationKind is not
    // available, and fragment-only navigations do not raise NavigationStarting.
    // An event whose URL matches an adjacent entry moves this stack. Command
    // back/forward moves the stack first, then navigates to that entry, so the
    // following event does not push a duplicate.
    // Share Kite's single WebView2 environment (zero duplicate Chromium browser/GPU/utility
    // processes, saving ~500 MB WS active RAM) while preserving per-tab site-isolated renderers,
    // TrySuspend + Low memory level, default-on tracker blocking, and true tab discarding.
    let build_child = || {
        let label = placement.label.clone();
        let sid_for_load = placement.surface_id.clone();
        let mut b = tauri::webview::WebviewBuilder::new(
            placement.label.clone(),
            tauri::WebviewUrl::External(url.clone()),
        );
        b = b
            .on_navigation(move |url| {
                if !child_navigation_allowed(url.as_str()) {
                    return false;
                }
                let _ = record_child_navigation(&label, url.as_str());
                true
            })
            .on_page_load(move |webview, payload| match payload.event() {
                tauri::webview::PageLoadEvent::Started => record_child_loading(webview.label(), true),
                tauri::webview::PageLoadEvent::Finished => {
                    let loaded_url = payload.url().as_str();
                    if loaded_url != "about:blank" || surface_expects_blank(webview.label()) {
                        record_child_loading(webview.label(), false);
                        let _ = record_child_navigation(webview.label(), loaded_url);
                        if let Some((sx, sy)) =
                            crate::browser_discard::take_pending_rehydration_scroll(&sid_for_load)
                        {
                            let _ = webview.eval(&format!("window.scrollTo({sx:.0}, {sy:.0});"));
                        }
                    }
                }
            });
        if placement.isolated {
            b = b.incognito(true);
        }
        b
    };
    let pos = tauri::LogicalPosition::new(x, y);
    let size = tauri::LogicalSize::new(width, height);
    window
        .add_child(build_child(), pos, size)
        .map(|webview| {
            let scale = refresh_main_window_scale_factor(Some(app));
            let cdp_inflight = {
                let mut map = surfaces().lock().unwrap();
                if let Some(record) = map.get_mut(&placement.surface_id) {
                    record.applied_position = Some((x, y));
                    record.applied_size = Some((width, height));
                    record.applied_scale = Some(scale);
                    record.applied_cutouts = Some(Vec::new());
                    record.cdp_inflight_count
                } else {
                    0
                }
            };
            configure_child_webview_native(app, &placement.surface_id, &webview);
            let is_actively_visible =
                placement.visible && !is_browser_globally_occluded() && !has_nav_error;
            let is_agent_hidden = !is_actively_visible && placement.owner_thread_id.is_some();
            crate::browser_network_filter::sync_surface_filter_for_visibility(
                app,
                &placement.surface_id,
                is_agent_hidden,
            );
            if !is_actively_visible && cdp_inflight == 0 {
                set_webview_controller_visible(&webview, false, true);
            }
            sync_webview_suspension_lifecycle(
                app,
                &placement.surface_id,
                &webview,
                !is_actively_visible,
            );
            sync_webview_memory_usage_target_level(
                app,
                &placement.surface_id,
                &webview,
                !is_actively_visible,
            );
            if !is_actively_visible {
                crate::browser_discard::schedule_surface_idle_discard(app, &placement.surface_id);
            }
            crate::browser_discard::enforce_live_tab_caps_async(app, Some(&placement.surface_id));
        })
        .map_err(|err| {
            log_trace(&format!("browser webview {} failed: {err}", placement.label));
            ERR_UNAVAILABLE.to_string()
        })
}

#[tauri::command]
pub async fn create_browser_surface(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    if crate::blood_browser::is_browser_disabled() {
        return Err(ERR_DISABLED.to_string());
    }
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let placement = open_surface(req)?;
    if crate::blood_browser::session::is_blood_surface(&placement.surface_id) {
        if let Err(err) = crate::blood_browser::session::open_blood_surface(
            Some(&app),
            &placement.surface_id,
            &placement.url,
            placement.width.max(320.0) as u32,
            placement.height.max(240.0) as u32,
        )
        .await
        {
            surfaces().lock().unwrap().remove(&placement.surface_id);
            return Err(err);
        }
        return Ok(surfaces().lock().unwrap().get(&placement.surface_id).map(surface_view).unwrap_or(placement.view));
    }
    if let Err(err) = mount_browser(&app, &placement).await {
        if let Some(surface_id) = placement.view.get("surfaceId").and_then(Value::as_str) {
            surfaces().lock().unwrap().remove(surface_id);
        }
        return Err(err);
    }
    Ok(placement.view)
}

#[tauri::command]
pub async fn navigate_browser_surface(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let placement = navigate_surface(req)?;
    if crate::blood_browser::session::is_blood_surface(&placement.surface_id) {
        let _ = crate::blood_browser::session::navigate_blood_surface(
            Some(&app),
            &placement.surface_id,
            &placement.url,
        )
        .await?;
        return Ok(surfaces().lock().unwrap().get(&placement.surface_id).map(surface_view).unwrap_or(placement.view));
    }
    match app.get_webview(&placement.label) {
        Some(webview) => {
            wake_surface_if_suspended(&placement.surface_id, &webview);
            let url: tauri::Url = placement
                .url
                .parse()
                .map_err(|_| ERR_INVALID.to_string())?;
            webview
                .navigate(url)
                .map_err(|_| ERR_UNAVAILABLE.to_string())?;
        }
        None => mount_browser(&app, &placement).await?,
    }
    Ok(placement.view)
}

#[tauri::command]
pub async fn update_browser_surface_presentation(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let placement = present_surface(req)?;
    if crate::blood_browser::session::is_blood_surface(&placement.surface_id) {
        if placement.visible {
            hide_other_visible_surfaces_except(&app, Some(&placement.surface_id));
        }
        return Ok(placement.view);
    }
    if placement.visible {
        hide_other_visible_surfaces_except(&app, Some(&placement.surface_id));
        if placement.owner_thread_id.is_none() {
            close_inactive_browser_surfaces_except(
                &app,
                placement.workspace_id.as_deref(),
                Some(&placement.surface_id),
            );
        }
    }
    match app.get_webview(&placement.label) {
        Some(webview) => {
            let has_nav_error = surface_navigation_error(&placement.surface_id).is_some();
            let is_actively_visible =
                placement.visible && !is_browser_globally_occluded() && !has_nav_error;
            let (x, y, width, height) = if is_actively_visible {
                (placement.x, placement.y, placement.width.max(1.0), placement.height.max(1.0))
            } else {
                offscreen_bounds_for(placement.width, placement.height)
            };
            let needs_resume = is_actively_visible
                && matches!(
                    plan_surface_suspend_transition(&placement.surface_id, false),
                    SuspendTransitionAction::ResumeNow
                );
            apply_webview_bounds_with_resume(
                Some(&app),
                &placement.surface_id,
                &webview,
                x,
                y,
                width,
                height,
                needs_resume,
            );
            if !is_actively_visible {
                sync_webview_suspension_lifecycle(&app, &placement.surface_id, &webview, true);
                sync_webview_memory_usage_target_level(&app, &placement.surface_id, &webview, true);
                crate::browser_discard::schedule_surface_idle_discard(&app, &placement.surface_id);
                crate::browser_discard::schedule_dock_idle_teardown(&app);
            } else {
                crate::browser_discard::cancel_dock_idle_teardown();
                sync_webview_memory_usage_target_level(&app, &placement.surface_id, &webview, false);
                crate::browser_network_filter::sync_surface_filter_for_visibility(&app, &placement.surface_id, false);
                crate::browser_discard::enforce_live_tab_caps_async(&app, Some(&placement.surface_id));
            }
            if is_actively_visible {
                #[cfg(windows)]
                if !is_browser_drag_passthrough_enabled()
                    && win32_passthrough::has_disabled_hwnds()
                {
                    let _ = app.run_on_main_thread(|| {
                        let _ = win32_passthrough::reenable_all_recorded_hwnds();
                    });
                }
                let sid = placement.surface_id.clone();
                let wv = webview.clone();
                tauri::async_runtime::spawn(async move {
                    crate::browser_cdp::clear_auto_background_viewport_emulation(&sid, &wv).await;
                });
            }
        }
        None if placement.visible => mount_browser(&app, &placement).await?,
        None => {}
    }
    Ok(placement.view)
}

#[tauri::command]
pub fn resize_browser_surface_bounds(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let (sid, label, x, y, width, height, can_show, expected_bounds_seq) =
        update_surface_bounds_fast(req)?;
    if crate::blood_browser::session::is_blood_surface(&sid) {
        return Ok(json!({ "ok": true }));
    }
    if can_show && !is_browser_globally_occluded() {
        if let Some(webview) = app.get_webview(&label) {
            apply_webview_bounds_coalesced(
                Some(&app),
                &sid,
                &webview,
                x,
                y,
                width.max(1.0),
                height.max(1.0),
                Some(expected_bounds_seq),
                false,
            );
        }
    }
    Ok(json!({ "ok": true }))
}

#[tauri::command]
pub async fn control_browser_surface(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    use tauri_plugin_opener::OpenerExt;
    remember_app_handle(&app);
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let had_nav_error_before_control = req
        .get("target")
        .unwrap_or(req)
        .get("surfaceId")
        .and_then(Value::as_str)
        .map(|sid| surface_navigation_error(sid).is_some())
        .unwrap_or(false);
    let (placement, action, traversed) = control_surface(req)?;
    if action == "openExternal" {
        let _ = app.opener().open_url(&placement.url, None::<&str>);
        return Ok(placement.view);
    }
    if crate::blood_browser::session::is_blood_surface(&placement.surface_id) {
        let _ = crate::blood_browser::session::control_blood_surface(
            Some(&app),
            &placement.surface_id,
            &action,
        )
        .await;
        let fresh = surfaces().lock().unwrap().get(&placement.surface_id).map(surface_view).unwrap_or(placement.view);
        let _ = app.emit("browser:surface-updated", fresh.clone());
        return Ok(fresh);
    }
    if action == "resetViewport" {
        if let Some(webview) = app.get_webview(&placement.label) {
            crate::browser_cdp::clear_viewport_emulation(&placement.surface_id, &webview, Some(&app))
                .await;
        } else {
            set_surface_emulated_viewport(Some(&app), &placement.surface_id, None);
        }
        let fresh_view = surfaces()
            .lock()
            .unwrap()
            .get(&placement.surface_id)
            .map(surface_view)
            .unwrap_or(placement.view);
        return Ok(fresh_view);
    }
    let zoom_factor = surfaces()
        .lock()
        .unwrap()
        .get(&placement.surface_id)
        .map(effective_surface_zoom)
        .unwrap_or(1.0);
    match app.get_webview(&placement.label) {
        Some(webview) => match action.as_str() {
            "back" | "forward" if traversed => {
                wake_surface_if_suspended(&placement.surface_id, &webview);
                if placement.visible && !is_browser_globally_occluded() {
                    apply_webview_bounds(
                        Some(&app),
                        &placement.surface_id,
                        &webview,
                        placement.x,
                        placement.y,
                        placement.width.max(1.0),
                        placement.height.max(1.0),
                    );
                }
                if let Ok(url) = placement.url.parse() {
                    let _ = webview.navigate(url);
                }
            }
            "reload" => {
                wake_surface_if_suspended(&placement.surface_id, &webview);
                if placement.visible && !is_browser_globally_occluded() {
                    apply_webview_bounds(
                        Some(&app),
                        &placement.surface_id,
                        &webview,
                        placement.x,
                        placement.y,
                        placement.width.max(1.0),
                        placement.height.max(1.0),
                    );
                }
                reload_webview_native(&webview, &placement.url, had_nav_error_before_control);
            }
            "stop" => {
                stop_webview_navigation(&webview);
            }
            "startDesignMode" => {
                crate::browser_cdp::start_element_picker(&placement.surface_id, &webview).await;
            }
            "stopDesignMode" => {
                crate::browser_cdp::stop_element_picker(&placement.surface_id, &webview).await;
            }
            "openDevTools" => {
                open_webview_devtools(&webview);
            }
            "zoomIn" | "zoomOut" | "zoomReset" => {
                set_webview_zoom_factor(&webview, zoom_factor);
                if let Ok(mut map) = surfaces().lock() {
                    if let Some(rec) = map.get_mut(&placement.surface_id) {
                        rec.applied_zoom = Some(zoom_factor);
                    }
                }
            }
            "quoteSelection" => {
                crate::browser_cdp::quote_page_selection(&app, &placement.surface_id, &webview)
                    .await;
            }
            _ => {}
        },
        None if placement.visible
            && matches!(action.as_str(), "back" | "forward" | "reload" | "startDesignMode") =>
        {
            mount_browser(&app, &placement).await?;
            if action == "startDesignMode" {
                if let Some(webview) = app.get_webview(&placement.label) {
                    crate::browser_cdp::start_element_picker(&placement.surface_id, &webview).await;
                }
            }
        }
        None => {}
    }
    if matches!(
        action.as_str(),
        "back" | "forward" | "reload" | "stop" | "zoomIn" | "zoomOut" | "zoomReset"
    ) {
        let _ = app.emit("browser:surface-updated", placement.view.clone());
    }
    Ok(placement.view)
}

#[tauri::command]
pub async fn close_browser_surface(app: tauri::AppHandle, request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let target_sid = target_ids(req).ok().map(|(sid, _)| sid);
    if let Some(sid) = target_sid.as_deref() {
        crate::browser_cdp::clear_surface_cdp_state(sid);
        crate::blood_browser::session::close_blood_surface(sid);
    }
    if let Some(label) = close_surface(req)? {
        if let Some(webview) = app.get_webview(&label) {
            let _ = webview.close();
        }
        if let Some(sid) = target_sid {
            let _ = app.emit("browser:surface-closed", json!({ "surfaceId": sid }));
        }
    }
    // Closing is idempotent: an id that is already gone counts as closed.
    Ok(json!({ "closed": true }))
}

#[tauri::command]
pub fn read_browser_surface(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    Ok(read_surface(req)?.view)
}

// ============================================================================
// Multi-Tab, Agent Ownership, Takeover, Discovery & CDP Tauri Commands
// ============================================================================

pub fn list_surface_views(workspace_id: Option<&str>) -> Vec<Value> {
    list_surface_views_scoped(workspace_id, None, None)
}

pub fn list_surface_views_scoped(
    workspace_id: Option<&str>,
    owner_thread_id: Option<&str>,
    scope: Option<&str>,
) -> Vec<Value> {
    let normalized_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let normalized_thread = owner_thread_id.map(str::trim).filter(|s| !s.is_empty());
    let normalized_scope = scope.map(str::trim).filter(|s| !s.is_empty());
    let map = surfaces().lock().unwrap();
    let mut views: Vec<(String, Value)> = map
        .values()
        .filter(|r| {
            if let Some(tid) = normalized_thread {
                return r.owner_thread_id.as_deref() == Some(tid);
            }
            if normalized_scope == Some("thread") {
                return false;
            }
            if normalized_scope == Some("code") {
                if r.owner_thread_id.is_some() && r.owner_kind != "agent" {
                    return false;
                }
            }
            match normalized_ws {
                Some(ws) => r.workspace_id.as_deref() == Some(ws) || r.owner_kind == "agent",
                None => true,
            }
        })
        .map(|r| (r.surface_id.clone(), surface_view(r)))
        .collect();
    views.sort_by(|a, b| a.0.cmp(&b.0));
    views.into_iter().map(|(_, v)| v).collect()
}

pub fn all_open_surface_urls() -> Vec<String> {
    let map = surfaces().lock().unwrap();
    map.values().map(|r| r.url.clone()).collect()
}

pub fn surface_url_of(surface_id: &str) -> Option<String> {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .map(|r| r.url.clone())
}

pub fn most_recent_surface_id() -> Option<String> {
    let map = surfaces().lock().unwrap();
    map.values()
        .max_by_key(|r| (r.agent_active, r.revision))
        .map(|r| r.surface_id.clone())
}

pub fn webview_for_surface(app: &tauri::AppHandle, surface_id: &str) -> Option<tauri::Webview> {
    let label = {
        let map = surfaces().lock().unwrap();
        map.get(surface_id).map(|r| r.label.clone())
    }?;
    app.get_webview(&label)
}

pub fn update_surface_title_and_emit(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    title: &str,
) {
    let updated_view = {
        let mut map = surfaces().lock().unwrap();
        map.get_mut(surface_id).and_then(|record| {
            if record.title != title {
                record.title = title.to_string();
                record.revision = record.revision.saturating_add(1);
                Some(surface_view(record))
            } else {
                None
            }
        })
    };
    if let (Some(handle), Some(view)) = (
        app.cloned()
            .or_else(cached_app_handle)
            .or_else(|| crate::get_app_handle().cloned()),
        updated_view,
    ) {
        let _ = handle.emit("browser:surface-updated", view);
    }
}

pub fn update_surface_title(surface_id: &str, title: &str) {
    update_surface_title_and_emit(None, surface_id, title);
}

pub fn is_agent_takeover_requested(surface_id: &str) -> bool {
    surfaces()
        .lock()
        .unwrap()
        .get(surface_id)
        .is_some_and(|r| r.takeover_requested)
}

pub fn set_surface_emulated_viewport(
    app: Option<&tauri::AppHandle>,
    surface_id: &str,
    viewport: Option<(u32, u32, bool)>,
) {
    let mut updated_view: Option<Value> = None;
    {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.get_mut(surface_id) {
            if record.emulated_viewport != viewport {
                record.emulated_viewport = viewport;
                record.revision = record.revision.saturating_add(1);
                updated_view = Some(surface_view(record));
            }
        }
    }
    if let (Some(handle), Some(view)) = (app.or_else(|| crate::get_app_handle()), updated_view) {
        let _ = handle.emit("browser:surface-updated", view);
    }
}

pub fn set_browser_surface_agent_state(
    surface_id: &str,
    active: bool,
    status_pill: Option<&str>,
) {
    let mut updated_view: Option<Value> = None;
    {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.get_mut(surface_id) {
            record.agent_active = active;
            record.status_pill = status_pill.map(str::to_string);
            record.revision = record.revision.saturating_add(1);
            updated_view = Some(surface_view(record));
        }
    }
    if let (Some(app), Some(view)) = (crate::get_app_handle(), updated_view) {
        let _ = app.emit("browser:surface-updated", view);
    }
}

pub fn set_browser_surface_paused(surface_id: &str, paused: bool, reason: Option<&str>) {
    let mut updated_view: Option<Value> = None;
    let mut should_lock = false;
    {
        let mut map = surfaces().lock().unwrap();
        if let Some(record) = map.get_mut(surface_id) {
            record.paused_for_auth = paused;
            record.pause_reason = reason.map(str::to_string);
            if paused {
                record.agent_active = false;
                record.status_pill = Some("Sign in required".to_string());
            } else {
                should_lock = record.owner_kind == "agent" && !record.takeover_requested;
            }
            record.revision = record.revision.saturating_add(1);
            updated_view = Some(surface_view(record));
        }
    }
    if let (Some(app), Some(view)) = (crate::get_app_handle(), updated_view) {
        let _ = app.emit("browser:surface-updated", view);
        let h_clone = app.clone();
        let sid = surface_id.to_string();
        if paused {
            tauri::async_runtime::spawn(async move {
                crate::browser_cdp::clear_live_agent_overlay(&h_clone, &sid).await;
            });
        } else if should_lock {
            tauri::async_runtime::spawn(async move {
                crate::browser_cdp::ensure_live_agent_lock_overlay(&h_clone, &sid, None).await;
            });
        }
    }
}

pub fn request_agent_takeover(
    surface_id: &str,
    app: Option<&tauri::AppHandle>,
) -> Result<Value, String> {
    let (view, label) = {
        let mut map = surfaces().lock().unwrap();
        let record = map
            .get_mut(surface_id)
            .ok_or_else(|| ERR_NOT_FOUND.to_string())?;
        record.takeover_requested = true;
        record.agent_active = false;
        record.paused_for_auth = false;
        record.pause_reason = None;
        record.owner_kind = "user".to_string();
        record.status_pill = Some("You took over".to_string());
        record.revision = record.revision.saturating_add(1);
        (surface_view(record), record.label.clone())
    };
    crate::browser_cdp::notify_surface_takeover(surface_id);
    if let Some(handle) = app
        .cloned()
        .or_else(cached_app_handle)
        .or_else(|| crate::get_app_handle().cloned())
    {
        let _ = handle.emit("browser:surface-updated", view.clone());
        // Unlock DOM immediately via direct eval so takeover never waits on queued CDP traffic.
        if let Some(webview) = handle.get_webview(&label) {
            let _ = webview.eval(kite_browser_core::cdp_dom::REMOVE_LIVE_AGENT_OVERLAY_JS);
        }
        let h_clone = handle.clone();
        let sid = surface_id.to_string();
        tauri::async_runtime::spawn(async move {
            crate::browser_cdp::clear_live_agent_overlay(&h_clone, &sid).await;
        });
    }
    Ok(view)
}

pub fn resume_agent_control(
    surface_id: &str,
    thread_id: Option<&str>,
    app: Option<&tauri::AppHandle>,
) -> Result<Value, String> {
    let view = {
        let mut map = surfaces().lock().unwrap();
        let record = map
            .get_mut(surface_id)
            .ok_or_else(|| ERR_NOT_FOUND.to_string())?;
        record.takeover_requested = false;
        record.paused_for_auth = false;
        record.pause_reason = None;
        record.owner_kind = "agent".to_string();
        if let Some(tid) = thread_id.filter(|s| !s.trim().is_empty()) {
            record.owner_thread_id = Some(tid.to_string());
        }
        record.agent_active = true;
        record.status_pill = Some("Agent resumed".to_string());
        record.revision = record.revision.saturating_add(1);
        surface_view(record)
    };
    if let Some(handle) = app.or_else(|| crate::get_app_handle()) {
        let _ = handle.emit("browser:surface-updated", view.clone());
        let h_clone = handle.clone();
        let sid = surface_id.to_string();
        tauri::async_runtime::spawn(async move {
            crate::browser_cdp::ensure_live_agent_lock_overlay(&h_clone, &sid, None).await;
        });
    }
    Ok(view)
}

pub fn close_surface_by_id(app: &tauri::AppHandle, surface_id: &str) -> Result<bool, String> {
    crate::browser_cdp::clear_surface_cdp_state(surface_id);
    crate::browser_network_filter::clear_surface_filter_state(surface_id);
    crate::blood_browser::session::close_blood_surface(surface_id);
    let removed = surfaces().lock().unwrap().remove(surface_id);
    if let Some(record) = removed {
        if let Some(webview) = app.get_webview(&record.label) {
            let _ = webview.close();
        }
        let _ = app.emit(
            "browser:surface-closed",
            json!({ "surfaceId": surface_id }),
        );
        crate::browser_discard::schedule_dock_idle_teardown(app);
        Ok(true)
    } else {
        Ok(false)
    }
}

fn should_reveal_agent_surface(
    map: &HashMap<String, SurfaceRecord>,
    target_surface_id: &str,
    workspace_id: Option<&str>,
    dock_owner_thread_id: Option<&str>,
    creator_thread_id: Option<&str>,
    reveal: bool,
) -> bool {
    if !reveal {
        return false;
    }
    let norm_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let norm_dock = dock_owner_thread_id.map(str::trim).filter(|s| !s.is_empty());
    let norm_creator = creator_thread_id.map(str::trim).filter(|s| !s.is_empty());

    for record in map.values() {
        if record.surface_id == target_surface_id || !record.visible {
            continue;
        }
        let same_scope = match norm_dock {
            Some(dock_tid) => record.owner_thread_id.as_deref() == Some(dock_tid),
            None => match norm_ws {
                Some(ws) => record.workspace_id.as_deref() == Some(ws),
                None => true,
            },
        };
        if !same_scope {
            continue;
        }
        let owned_by_user = record.owner_kind == "user";
        let owned_by_other_creator = record.creator_thread_id.is_some()
            && record.creator_thread_id.as_deref() != norm_creator;
        if owned_by_user || owned_by_other_creator {
            return false;
        }
    }
    true
}

fn select_lru_agent_eviction_ids(
    map: &HashMap<String, SurfaceRecord>,
    max_live: usize,
    protect_surface_id: Option<&str>,
) -> Vec<String> {
    crate::browser_discard::select_lru_agent_eviction_ids(map, max_live, protect_surface_id)
}

fn evict_excess_agent_surfaces_before_open(
    app: &tauri::AppHandle,
    protect_surface_id: Option<&str>,
) -> usize {
    let max_live = crate::browser_discard::TabDiscardConfig::active().max_live_agent_tabs;
    let to_evict = {
        let map = surfaces().lock().unwrap();
        select_lru_agent_eviction_ids(&map, max_live, protect_surface_id)
    };
    let mut evicted = 0usize;
    for sid in to_evict {
        if close_surface_by_id(app, &sid).unwrap_or(false) {
            evicted += 1;
        }
    }
    evicted
}

#[tauri::command]
pub async fn list_browser_surfaces(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let req = body(&request);
        let ws = req
            .and_then(|r| r.get("workspaceId").and_then(Value::as_str))
            .map(str::to_string);
        let owner_thread_id = req
            .and_then(|r| r.get("ownerThreadId").and_then(Value::as_str))
            .map(str::to_string);
        let scope = req
            .and_then(|r| r.get("scope").and_then(Value::as_str))
            .map(str::to_string);
        Ok(json!({
            "surfaces": list_surface_views_scoped(
                ws.as_deref(),
                owner_thread_id.as_deref(),
                scope.as_deref(),
            )
        }))
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub fn takeover_browser_surface(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let surface_id = required_str(req, "surfaceId")?;
    request_agent_takeover(surface_id, Some(&app))
}

#[tauri::command]
pub fn resume_browser_surface(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let surface_id = required_str(req, "surfaceId")?;
    let thread_id = req.get("threadId").and_then(Value::as_str);
    resume_agent_control(surface_id, thread_id, Some(&app))
}

#[tauri::command]
pub async fn discover_browser_servers(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let extra_ports: Vec<u16> = req
        .get("ports")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_u64().map(|p| p as u16))
                .collect()
        })
        .unwrap_or_default();
    let open_urls = all_open_surface_urls();
    let servers = tokio::task::spawn_blocking(move || {
        crate::browser_discovery::discover_local_servers(&extra_ports, &[], &open_urls)
    })
    .await
    .map_err(|e| format!("discovery task failed: {e}"))?;
    Ok(json!({ "servers": servers }))
}

#[tauri::command]
pub async fn capture_browser_surface_screenshot(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let surface_id = required_str(req, "surfaceId")?;
    let format = req.get("format").and_then(Value::as_str).unwrap_or("png");
    let quality = req.get("quality").and_then(Value::as_u64).unwrap_or(82) as u8;
    if crate::blood_browser::session::is_blood_surface(surface_id) {
        return crate::blood_browser::session::capture_blood_frame(surface_id, format, quality).await;
    }
    let wv = webview_for_surface(&app, surface_id).ok_or_else(|| ERR_NOT_FOUND.to_string())?;
    let record_cost = req
        .get("recordCost")
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let max_edge = req
        .get("maxEdge")
        .and_then(Value::as_f64)
        .unwrap_or(1024.0);
    let preserve_overlay = req
        .get("preserveOverlay")
        .and_then(Value::as_bool)
        .unwrap_or(!record_cost);
    crate::browser_cdp::capture_screenshot_with_options(
        &wv,
        surface_id,
        "ui-capture",
        crate::browser_cdp::ScreenshotOptions {
            format,
            quality,
            full_page: false,
            dedup: false,
            annotate: false,
            max_edge,
            full_resolution: false,
            record_cost,
            hide_agent_overlay: !preserve_overlay,
            agent: "ui",
            provider: "local",
            model: "webview2-cdp",
        },
    )
    .await
}

#[tauri::command]
pub fn set_browser_global_occlusion(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request);
    let occluded = req
        .and_then(|r| r.get("occluded").and_then(Value::as_bool))
        .unwrap_or(false);
    let cutouts = parse_occlusion_cutouts(req);
    GLOBAL_BROWSER_OCCLUDED.store(occluded, std::sync::atomic::Ordering::Relaxed);
    set_browser_occlusion_cutouts(cutouts.clone());

    let targets: Vec<(String, String, f64, f64, f64, f64, bool)> = {
        let mut map = surfaces().lock().unwrap();
        map.values_mut()
            .filter(|record| record.visible)
            .map(|record| {
                record.bounds_seq = record.bounds_seq.saturating_add(1);
                (
                    record.surface_id.clone(),
                    record.label.clone(),
                    record.x,
                    record.y,
                    record.width,
                    record.height,
                    record.navigation_error.is_some(),
                )
            })
            .collect()
    };

    #[cfg(windows)]
    let scale = refresh_main_window_scale_factor(Some(&app));
    #[cfg(not(windows))]
    let scale = 1.0f64;

    let mut affected = 0usize;
    for (sid, label, rx, ry, rw, rh, has_nav_error) in targets {
        if let Some(webview) = app.get_webview(&label) {
            let plan = compute_surface_win32_cutouts(rx, ry, rw, rh, scale, &cutouts);
            let should_hide = occluded || has_nav_error || plan.fully_covered;
            let (px, py, pw, ph) = if should_hide {
                offscreen_bounds_for(rw, rh)
            } else {
                (rx, ry, rw.max(1.0), rh.max(1.0))
            };
            if !should_hide {
                sync_webview_suspension_lifecycle(&app, &sid, &webview, false);
            }
            apply_webview_bounds(Some(&app), &sid, &webview, px, py, pw, ph);
            if should_hide {
                sync_webview_suspension_lifecycle(&app, &sid, &webview, true);
            }
            affected += 1;
            if !should_hide {
                let wv = webview.clone();
                tauri::async_runtime::spawn(async move {
                    crate::browser_cdp::clear_auto_background_viewport_emulation(&sid, &wv).await;
                });
            }
        }
    }

    Ok(json!({
        "ok": true,
        "occluded": occluded,
        "cutoutCount": cutouts.len(),
        "affected": affected
    }))
}

#[cfg(windows)]
mod win32_passthrough {
    use super::PhysicalCutoutRect;
    use std::sync::{Mutex, OnceLock};
    use windows::core::BOOL;
    use windows::Win32::Foundation::{HWND, POINT, RECT};

    pub type Hrgn = *mut core::ffi::c_void;

    pub const HWND_TOP: HWND = HWND(std::ptr::null_mut());
    pub const SWP_NOZORDER: u32 = 0x0004;
    pub const SWP_NOACTIVATE: u32 = 0x0010;
    pub const SWP_NOCOPYBITS: u32 = 0x0100;
    pub const SWP_NOOWNERZORDER: u32 = 0x0200;
    pub const SW_HIDE: i32 = 0;
    pub const SW_SHOWNA: i32 = 8;
    pub const RGN_DIFF: i32 = 4;

    #[link(name = "gdi32")]
    unsafe extern "system" {
        fn CreateRectRgn(x1: i32, y1: i32, x2: i32, y2: i32) -> Hrgn;
        fn CreateRoundRectRgn(x1: i32, y1: i32, x2: i32, y2: i32, w: i32, h: i32) -> Hrgn;
        fn CombineRgn(hrgn_dst: Hrgn, hrgn_src1: Hrgn, hrgn_src2: Hrgn, i_mode: i32) -> i32;
        fn DeleteObject(ho: Hrgn) -> i32;
    }

    #[link(name = "user32")]
    unsafe extern "system" {
        pub fn EnableWindow(hwnd: HWND, b_enable: BOOL) -> BOOL;
        pub fn IsWindow(hwnd: HWND) -> BOOL;
        pub fn IsWindowEnabled(hwnd: HWND) -> BOOL;
        fn IsWindowVisible(hwnd: isize) -> i32;
        pub fn GetWindowRect(hwnd: HWND, lp_rect: *mut RECT) -> BOOL;
        pub fn GetParent(hwnd: HWND) -> HWND;
        pub fn ScreenToClient(hwnd: HWND, lp_point: *mut POINT) -> BOOL;
        fn SetWindowPos(
            hwnd: *mut core::ffi::c_void,
            hwnd_insert_after: *mut core::ffi::c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        pub fn ShowWindow(hwnd: HWND, n_cmd_show: i32) -> BOOL;
        fn SetWindowRgn(hwnd: *mut core::ffi::c_void, hrgn: Hrgn, b_redraw: i32) -> i32;
        fn GetWindowRgnBox(hwnd: *mut core::ffi::c_void, lprc: *mut RECT) -> i32;
    }

    pub unsafe fn is_window_visible(hwnd: HWND) -> bool {
        unsafe { IsWindowVisible(hwnd.0 as isize) != 0 }
    }

    pub unsafe fn set_window_pos(
        hwnd: HWND,
        hwnd_insert_after: HWND,
        x: i32,
        y: i32,
        cx: i32,
        cy: i32,
        u_flags: u32,
    ) -> bool {
        unsafe {
            SetWindowPos(hwnd.0, hwnd_insert_after.0, x, y, cx, cy, u_flags) != 0
        }
    }

    /// Applies a Win32 clipping region to a child browser HWND that punches out floating
    /// popover rectangles while keeping the remaining live WebView2 area animating at 60fps.
    /// Passing an empty cutout slice clears the window region (`SetWindowRgn(NULL)`).
    pub unsafe fn apply_child_hwnd_region(
        hwnd: HWND,
        phys_w: i32,
        phys_h: i32,
        local_cutouts: &[PhysicalCutoutRect],
    ) {
        if hwnd.0.is_null() {
            return;
        }
        if local_cutouts.is_empty() || phys_w <= 0 || phys_h <= 0 {
            let _ = unsafe { SetWindowRgn(hwnd.0, std::ptr::null_mut(), 1) };
            return;
        }
        let base_rgn = unsafe { CreateRectRgn(0, 0, phys_w, phys_h) };
        if base_rgn.is_null() {
            return;
        }
        for cutout in local_cutouts {
            let hole = if cutout.radius_px > 0 {
                let d = cutout.radius_px.saturating_mul(2);
                unsafe {
                    CreateRoundRectRgn(
                        cutout.left,
                        cutout.top,
                        cutout.right.saturating_add(1),
                        cutout.bottom.saturating_add(1),
                        d,
                        d,
                    )
                }
            } else {
                unsafe { CreateRectRgn(cutout.left, cutout.top, cutout.right, cutout.bottom) }
            };
            if !hole.is_null() {
                let _ = unsafe { CombineRgn(base_rgn, base_rgn, hole, RGN_DIFF) };
                let _ = unsafe { DeleteObject(hole) };
            }
        }
        // Win32 transfers HRGN ownership to the OS on success (!= 0); delete only on failure.
        let applied = unsafe { SetWindowRgn(hwnd.0, base_rgn, 1) };
        if applied == 0 {
            let _ = unsafe { DeleteObject(base_rgn) };
        }
    }

    pub unsafe fn window_rgn_type_label(hwnd: HWND) -> &'static str {
        if hwnd.0.is_null() {
            return "none";
        }
        let mut rgn_box = RECT::default();
        match unsafe { GetWindowRgnBox(hwnd.0, &mut rgn_box) } {
            0 => "none",
            1 => "null",
            2 => "simple",
            3 => "complex",
            _ => "unknown",
        }
    }

    fn disabled_hwnds() -> &'static Mutex<Vec<isize>> {
        static CELL: OnceLock<Mutex<Vec<isize>>> = OnceLock::new();
        CELL.get_or_init(|| Mutex::new(Vec::new()))
    }

    pub fn has_disabled_hwnds() -> bool {
        disabled_hwnds()
            .lock()
            .map(|list| !list.is_empty())
            .unwrap_or(false)
    }

    pub fn record_disabled_hwnd(hwnd: HWND) {
        let raw = hwnd.0 as isize;
        if raw == 0 {
            return;
        }
        if let Ok(mut list) = disabled_hwnds().lock() {
            if !list.contains(&raw) {
                list.push(raw);
            }
        }
    }

    pub fn reenable_all_recorded_hwnds() -> usize {
        let pending: Vec<isize> = disabled_hwnds()
            .lock()
            .map(|mut list| std::mem::take(&mut *list))
            .unwrap_or_default();
        let mut restored = 0usize;
        for raw in pending {
            let hwnd = HWND(raw as *mut core::ffi::c_void);
            if !hwnd.0.is_null() && unsafe { IsWindow(hwnd) }.as_bool() {
                unsafe {
                    let _ = EnableWindow(hwnd, BOOL(1));
                }
                restored += 1;
            }
        }
        restored
    }
}

#[cfg(windows)]
pub async fn inspect_native_webview_geometry(
    app: &tauri::AppHandle,
    surface_id: &str,
) -> Option<Value> {
    let webview = webview_for_surface(app, surface_id)?;
    let scale = cached_main_window_scale_factor(Some(app));
    let (tx, rx) = tokio::sync::oneshot::channel();
    let tx_cell = std::sync::Mutex::new(Some(tx));
    let dispatched = webview.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        let mut child_hwnd = windows::Win32::Foundation::HWND::default();
        let mut ctrl_rect = windows::Win32::Foundation::RECT::default();
        let _ = unsafe { controller.ParentWindow(&mut child_hwnd) };
        let _ = unsafe { controller.Bounds(&mut ctrl_rect) };
        let mut is_ctrl_visible = windows::core::BOOL(0);
        let _ = unsafe { controller.IsVisible(&mut is_ctrl_visible) };
        let mut ctrl_zoom = 1.0f64;
        let _ = unsafe { controller.ZoomFactor(&mut ctrl_zoom) };
        let rasterization_scale =
            dpi_helpers::read_child_controller_rasterization_scale(&controller);

        let mut hwnd_x = 0.0f64;
        let mut hwnd_y = 0.0f64;
        let mut hwnd_w = 0.0f64;
        let mut hwnd_h = 0.0f64;
        let mut hwnd_enabled = false;
        let mut hwnd_visible = false;
        let mut has_parent = false;
        let mut region_type = "none";

        if !child_hwnd.0.is_null() {
            let parent = unsafe { win32_passthrough::GetParent(child_hwnd) };
            has_parent = !parent.0.is_null();
            hwnd_enabled = unsafe { win32_passthrough::IsWindowEnabled(child_hwnd) }.as_bool();
            hwnd_visible = unsafe { win32_passthrough::is_window_visible(child_hwnd) };
            region_type = unsafe { win32_passthrough::window_rgn_type_label(child_hwnd) };
            let mut wr = windows::Win32::Foundation::RECT::default();
            if has_parent
                && unsafe { win32_passthrough::GetWindowRect(child_hwnd, &mut wr) }.as_bool()
            {
                let mut tl = windows::Win32::Foundation::POINT {
                    x: wr.left,
                    y: wr.top,
                };
                let mut br = windows::Win32::Foundation::POINT {
                    x: wr.right,
                    y: wr.bottom,
                };
                if unsafe { win32_passthrough::ScreenToClient(parent, &mut tl) }.as_bool()
                    && unsafe { win32_passthrough::ScreenToClient(parent, &mut br) }.as_bool()
                {
                    let inv = if scale > 0.0 { 1.0 / scale } else { 1.0 };
                    hwnd_x = (tl.x as f64) * inv;
                    hwnd_y = (tl.y as f64) * inv;
                    hwnd_w = ((br.x - tl.x) as f64) * inv;
                    hwnd_h = ((br.y - tl.y) as f64) * inv;
                }
            }
        }
        let active_cutout_count = if hwnd_x > -5000.0 && hwnd_y > -5000.0 && hwnd_w > 0.0 && hwnd_h > 0.0 {
            compute_surface_win32_cutouts(
                hwnd_x,
                hwnd_y,
                hwnd_w,
                hwnd_h,
                scale,
                &current_browser_occlusion_cutouts(),
            )
            .local_cutouts
            .len()
        } else {
            0
        };
        let payload = json!({
            "hwndX": hwnd_x,
            "hwndY": hwnd_y,
            "hwndWidth": hwnd_w,
            "hwndHeight": hwnd_h,
            "hwndEnabled": hwnd_enabled,
            "hwndVisible": hwnd_visible,
            "hasParent": has_parent,
            "controllerLeft": ctrl_rect.left,
            "controllerTop": ctrl_rect.top,
            "controllerWidth": ctrl_rect.right - ctrl_rect.left,
            "controllerHeight": ctrl_rect.bottom - ctrl_rect.top,
            "controllerVisible": is_ctrl_visible.as_bool(),
            "regionType": region_type,
            "cutoutCount": active_cutout_count,
            "scaleFactor": scale,
            "rasterizationScale": rasterization_scale,
            "zoomFactor": ctrl_zoom,
        });
        if let Ok(mut guard) = tx_cell.lock() {
            if let Some(sender) = guard.take() {
                let _ = sender.send(payload);
            }
        }
    });
    if dispatched.is_err() {
        return None;
    }
    tokio::time::timeout(std::time::Duration::from_millis(250), rx)
        .await
        .ok()
        .and_then(Result::ok)
}

#[cfg(not(windows))]
pub async fn inspect_native_webview_geometry(
    _app: &tauri::AppHandle,
    _surface_id: &str,
) -> Option<Value> {
    None
}

#[tauri::command]
pub fn set_browser_drag_passthrough(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let enabled = body(&request)
        .and_then(|req| req.get("enabled").and_then(Value::as_bool))
        .unwrap_or(false);
    let my_gen = advance_browser_drag_passthrough(enabled);

    #[cfg(windows)]
    let affected = {
        let labels: Vec<String> = {
            let map = surfaces().lock().unwrap();
            map.values()
                .filter(|record| !enabled || record.visible)
                .map(|record| record.label.clone())
                .collect()
        };
        let count = labels.len();
        let app_clone = app.clone();
        // Serialize all Win32 EnableWindow toggles strictly on the main thread behind `my_gen`
        // so an older `enabled=true` request can never disable a child HWND after `enabled=false`.
        let _ = app.run_on_main_thread(move || {
            if enabled {
                if current_browser_drag_passthrough_gen() != my_gen
                    || !is_browser_drag_passthrough_enabled()
                {
                    return;
                }
            } else {
                let _ = win32_passthrough::reenable_all_recorded_hwnds();
            }
            for label in labels {
                if enabled
                    && (current_browser_drag_passthrough_gen() != my_gen
                        || !is_browser_drag_passthrough_enabled())
                {
                    let _ = win32_passthrough::reenable_all_recorded_hwnds();
                    return;
                }
                if let Some(webview) = app_clone.get_webview(&label) {
                    let enable_child = !enabled;
                    let _ = webview.with_webview(move |platform_wv| {
                        let controller = platform_wv.controller();
                        let mut child_hwnd = windows::Win32::Foundation::HWND::default();
                        if unsafe { controller.ParentWindow(&mut child_hwnd) }.is_err()
                            || child_hwnd.0.is_null()
                            || unsafe { win32_passthrough::GetParent(child_hwnd) }.0.is_null()
                        {
                            return;
                        }
                        unsafe {
                            let _ = win32_passthrough::EnableWindow(
                                child_hwnd,
                                windows::core::BOOL::from(enable_child),
                            );
                        }
                        if !enable_child {
                            win32_passthrough::record_disabled_hwnd(child_hwnd);
                        } else {
                            // Refresh Chromium's screen-space anchor once drag completes.
                            let _ = unsafe { controller.NotifyParentWindowPositionChanged() };
                        }
                    });
                }
            }
        });
        count
    };
    #[cfg(not(windows))]
    let affected = {
        let _ = my_gen;
        let mut affected = 0usize;
        let globally_occluded = is_browser_globally_occluded();
        let targets: Vec<(String, bool)> = {
            let map = surfaces().lock().unwrap();
            map.values()
                .filter(|record| !enabled || record.visible)
                .map(|record| {
                    let should_show =
                        !enabled && record.visible && !globally_occluded && record.navigation_error.is_none();
                    (record.label.clone(), should_show)
                })
                .collect()
        };
        for (label, should_show) in targets {
            if let Some(webview) = app.get_webview(&label) {
                let res = if enabled {
                    webview.hide()
                } else if should_show {
                    webview.show()
                } else {
                    webview.hide()
                };
                if res.is_ok() {
                    affected += 1;
                }
            }
        }
        affected
    };

    Ok(json!({
        "ok": true,
        "enabled": enabled,
        "affected": affected
    }))
}

#[tauri::command]
pub async fn browser_agent_action(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    Ok(crate::browser_cdp::execute_browser_action(Some(&app), req).await)
}

#[tauri::command]
pub async fn list_browser_approvals(_request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let pending = crate::browser_policy::list_pending_approvals();
        let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
        Ok(json!({
            "ok": true,
            "pending": pending,
            "policy": policy
        }))
    })
    .await
    .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub fn resolve_browser_approval(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let approval_id = req
        .get("approvalId")
        .or_else(|| req.get("id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| ERR_INVALID.to_string())?;
    let decision_raw = required_str(req, "decision")?;
    let decision = crate::browser_policy::ApprovalResolution::parse_lossy(decision_raw)
        .ok_or_else(|| ERR_INVALID.to_string())?;
    let persist_deny = req
        .get("persistDeny")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let (approval, policy) =
        crate::browser_policy::resolve_pending_approval(approval_id, decision, persist_deny)?;
    crate::browser_cdp::update_cached_browser_policy(policy.clone());
    let payload = crate::browser_approval_hub::emit_approval_resolved(
        Some(&app),
        &approval.id,
        Some(decision),
        false,
        Some(&approval),
        Some(&policy),
    );
    Ok(payload)
}

#[tauri::command]
pub fn get_browser_policy(_request: Option<Value>) -> Result<Value, String> {
    let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
    Ok(json!({ "ok": true, "policy": policy }))
}

#[tauri::command]
pub async fn clear_browser_session_data(
    app: tauri::AppHandle,
    _request: Option<Value>,
) -> Result<Value, String> {
    let labels: Vec<(String, String)> = {
        let map = surfaces().lock().unwrap();
        map.values()
            .map(|r| (r.surface_id.clone(), r.label.clone()))
            .collect()
    };
    let mut cleared = 0usize;
    let mut cleared_profile = false;
    for (sid, label) in labels {
        if let Some(webview) = app.get_webview(&label) {
            if !cleared_profile {
                clear_webview_profile_data(&webview);
                cleared_profile = true;
            }
            let _ = crate::browser_cdp::clear_surface_storage(&sid, &webview).await;
            cleared += 1;
        }
    }
    Ok(json!({ "ok": true, "clearedSurfaces": cleared, "clearedProfile": cleared_profile }))
}

#[tauri::command]
pub fn update_browser_policy(
    app: tauri::AppHandle,
    request: Option<Value>,
) -> Result<Value, String> {
    let req = body(&request).ok_or_else(|| ERR_INVALID.to_string())?;
    let mut policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();

    if let Some(auto_loopback) = req
        .get("autoAllowDiscoveredLoopback")
        .and_then(Value::as_bool)
    {
        policy.auto_allow_discovered_loopback = auto_loopback;
    }
    if let Some(cross_iframes) = req.get("allowCrossOriginIframes").and_then(Value::as_bool) {
        policy.allow_cross_origin_iframes = cross_iframes;
    }
    if let Some(js_eval) = req.get("jsEvalPolicy").and_then(Value::as_str) {
        policy.js_eval_policy = match js_eval.trim().to_ascii_lowercase().as_str() {
            "allow" => crate::browser_policy::JsEvalPolicy::Allow,
            "deny" => crate::browser_policy::JsEvalPolicy::Deny,
            "ask" => crate::browser_policy::JsEvalPolicy::Ask,
            _ => return Err(ERR_INVALID.to_string()),
        };
    }
    if let Some(allow_pattern) = req.get("addAllowRule").and_then(Value::as_str) {
        crate::browser_policy::add_or_update_rule(
            &mut policy,
            allow_pattern,
            crate::browser_policy::PolicyDecision::Allow,
        );
    }
    if let Some(deny_pattern) = req.get("addDenyRule").and_then(Value::as_str) {
        crate::browser_policy::add_or_update_rule(
            &mut policy,
            deny_pattern,
            crate::browser_policy::PolicyDecision::Deny {
                reason: "Blocked by browser policy".to_string(),
            },
        );
    }
    if let Some(eval_domain) = req.get("allowJsEvalDomain").and_then(Value::as_str) {
        crate::browser_policy::allow_js_eval_for_domain(&mut policy, eval_domain);
    }
    if let Some(rm_eval_domain) = req.get("removeJsEvalDomain").and_then(Value::as_str) {
        crate::browser_policy::remove_js_eval_domain(&mut policy, rm_eval_domain);
    }
    if let Some(rm_pattern) = req.get("removeRule").and_then(Value::as_str) {
        crate::browser_policy::remove_rule(&mut policy, rm_pattern);
    }
    if let Some(dl_allow) = req.get("addDownloadAllowRule").and_then(Value::as_str) {
        crate::browser_policy::add_or_update_download_rule(
            &mut policy,
            dl_allow,
            crate::browser_policy::PolicyDecision::Allow,
        );
    }
    if let Some(dl_deny) = req.get("addDownloadDenyRule").and_then(Value::as_str) {
        crate::browser_policy::add_or_update_download_rule(
            &mut policy,
            dl_deny,
            crate::browser_policy::PolicyDecision::Deny {
                reason: "Download blocked by browser policy".to_string(),
            },
        );
    }
    if let Some(rm_dl) = req.get("removeDownloadRule").and_then(Value::as_str) {
        crate::browser_policy::remove_download_rule(&mut policy, rm_dl);
    }
    if let Some(dl_dir_val) = req.get("downloadDir") {
        if dl_dir_val.is_null() {
            policy.download_dir = None;
        } else if let Some(dir_str) = dl_dir_val.as_str() {
            let trimmed = dir_str.trim();
            policy.download_dir = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
    }

    crate::browser_discard::apply_discard_policy_patch(&mut policy, req);

    crate::browser_policy::save_policy_to_disk(&policy)?;
    crate::browser_cdp::update_cached_browser_policy(policy.clone());
    let _ = app.emit("browser:policy-updated", policy.clone());
    Ok(json!({ "ok": true, "policy": policy }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn browser_test_lock() -> std::sync::MutexGuard<'static, ()> {
        static LOCK: std::sync::OnceLock<Mutex<()>> = std::sync::OnceLock::new();
        LOCK.get_or_init(|| Mutex::new(()))
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn target(surface_id: &str, descriptor_id: &str) -> Value {
        json!({ "surfaceId": surface_id, "descriptorId": descriptor_id })
    }

    fn bounds() -> Value {
        json!({ "x": 10.0, "y": 20.0, "width": 800.0, "height": 600.0 })
    }

    #[test]
    fn test_browser_history_and_design_mode() {
        let _guard = browser_test_lock();
        let sid = "test-surface-1";
        let open_req = json!({
            "target": target(sid, "desc-test-1"),
            "url": "https://example.com/page1?foo=bar#section",
            "visible": true,
            "bounds": bounds()
        });
        let placement = open_surface(&open_req).unwrap();
        assert_eq!(placement.view["canGoBack"], false);
        assert_eq!(placement.view["canGoForward"], false);
        assert_eq!(placement.view["displayUrl"], "https://example.com/page1");
        assert_eq!(placement.view["designMode"], false);

        // Navigate to page 2
        let nav_req = json!({
            "target": target(sid, "desc-test-1"),
            "url": "https://example.com/page2"
        });
        let p2 = navigate_surface(&nav_req).unwrap();
        assert_eq!(p2.view["canGoBack"], true);
        assert_eq!(p2.view["canGoForward"], false);
        assert_eq!(p2.view["displayUrl"], "https://example.com/page2");

        // Action: startDesignMode
        let ctrl_req = json!({
            "target": target(sid, "desc-test-1"),
            "action": "startDesignMode"
        });
        let (p_design, _, traversed) = control_surface(&ctrl_req).unwrap();
        assert_eq!(p_design.view["designMode"], true);
        assert!(!traversed);

        // Action: back
        let back_req = json!({
            "target": target(sid, "desc-test-1"),
            "action": "back"
        });
        let (p_back, _, traversed) = control_surface(&back_req).unwrap();
        assert!(traversed);
        assert_eq!(p_back.view["canGoBack"], false);
        assert_eq!(p_back.view["canGoForward"], true);
        assert_eq!(p_back.view["displayUrl"], "https://example.com/page1");

        surfaces().lock().unwrap().remove(sid);
    }

    fn history_snapshot(surface_id: &str) -> (usize, usize, i64, String) {
        let map = surfaces().lock().unwrap();
        let record = map.get(surface_id).unwrap();
        (
            record.history.len(),
            record.history_index,
            record.revision,
            record.url.clone(),
        )
    }

    #[test]
    fn test_in_page_navigation_updates_history_stack() {
        let _guard = browser_test_lock();
        let sid = "test-surface-in-page";
        let open_req = json!({
            "target": target(sid, "desc"),
            "url": "https://example.com/page1",
            "bounds": bounds()
        });
        let placement = open_surface(&open_req).unwrap();
        let label = placement.label.clone();
        assert_eq!(placement.view["canGoBack"], false);
        assert_eq!(placement.view["transportSecurity"], "secure");

        assert!(record_child_navigation(&label, "https://example.com/page2"));
        let (len, index, revision, _) = history_snapshot(sid);
        assert_eq!((len, index), (2, 1));
        assert!(revision > 1);
        let view = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(view["displayUrl"], "https://example.com/page2");
        assert_eq!(view["canGoBack"], true);
        assert_eq!(view["canGoForward"], false);
        assert_eq!(view["transportSecurity"], "secure");

        assert!(record_child_navigation(
            &label,
            "http://example.com/search?q=1#top"
        ));
        let view = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(view["displayUrl"], "http://example.com/search");
        assert_eq!(view["transportSecurity"], "insecure");
        assert_eq!(view["canGoBack"], true);
        assert_eq!(view["canGoForward"], false);
        let (len, index, revision, url) = history_snapshot(sid);
        assert_eq!((len, index), (3, 2));
        assert_eq!(url, "http://example.com/search?q=1#top");

        let long = format!("https://example.com/{}", "a".repeat(2100));
        assert!(!record_child_navigation(&label, &long));
        assert!(!record_child_navigation(&label, "https://user:pw@example.com/secret"));
        assert!(!record_child_navigation(&label, "javascript:alert(1)"));
        assert!(!record_child_navigation(&label, "https://"));
        assert!(!record_child_navigation(&label, "https://example.com/a b"));
        assert!(!child_navigation_allowed("file:///C:/secret"));
        assert!(child_navigation_allowed("about:blank"));
        assert!(!record_child_navigation(&label, "about:blank"));
        let (len_after_reject, index_after_reject, revision_after_reject, _) = history_snapshot(sid);
        assert_eq!((len_after_reject, index_after_reject, revision_after_reject), (len, index, revision));

        let (back, _, traversed) = control_surface(&json!({
            "target": target(sid, "desc"),
            "action": "back"
        }))
        .unwrap();
        assert!(traversed);
        assert_eq!(back.view["displayUrl"], "https://example.com/page2");
        assert_eq!(back.view["canGoForward"], true);
        assert!(record_child_navigation(&label, "https://example.com/page2"));
        let (len, index, revision_at_page2, _) = history_snapshot(sid);
        assert_eq!((len, index), (3, 1));

        let (forward, _, traversed) = control_surface(&json!({
            "target": target(sid, "desc"),
            "action": "forward"
        }))
        .unwrap();
        assert!(traversed);
        assert_eq!(forward.view["displayUrl"], "http://example.com/search");
        assert!(record_child_navigation(&label, "http://example.com/search?q=1"));
        let (len, index, _, _) = history_snapshot(sid);
        assert_eq!((len, index), (3, 2));

        assert!(record_child_navigation(&label, "https://example.com/page2"));
        let (len, index, _, url) = history_snapshot(sid);
        assert_eq!((len, index), (3, 1));
        assert_eq!(url, "https://example.com/page2");
        let view = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(view["canGoBack"], true);
        assert_eq!(view["canGoForward"], true);
        assert_eq!(view["displayUrl"], "https://example.com/page2");

        assert!(record_child_navigation(&label, "http://127.0.0.1/app"));
        let (len, index, revision, _) = history_snapshot(sid);
        assert_eq!((len, index), (3, 2));
        assert!(revision > revision_at_page2);
        let view = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(view["displayUrl"], "http://127.0.0.1/app");
        assert_eq!(view["transportSecurity"], "local");
        assert_eq!(view["canGoBack"], true);
        assert_eq!(view["canGoForward"], false);

        let (_, _, traversed) = control_surface(&json!({
            "target": target(sid, "desc"),
            "action": "back"
        }))
        .unwrap();
        assert!(traversed);
        let (_, _, traversed) = control_surface(&json!({
            "target": target(sid, "desc"),
            "action": "back"
        }))
        .unwrap();
        assert!(traversed);
        let (len, index, _, url) = history_snapshot(sid);
        assert_eq!((len, index), (3, 0));
        assert_eq!(url, "https://example.com/page1");
        let (_, _, traversed) = control_surface(&json!({
            "target": target(sid, "desc"),
            "action": "back"
        }))
        .unwrap();
        assert!(!traversed);

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn test_unknown_surface_is_rejected_not_fabricated() {
        let missing = json!({ "target": target("missing-surface-a7", "desc") });
        assert_eq!(read_surface(&missing).err().as_deref(), Some(ERR_NOT_FOUND));
        let reload = json!({ "target": target("missing-surface-a7", "desc"), "action": "reload" });
        assert_eq!(control_surface(&reload).err().as_deref(), Some(ERR_NOT_FOUND));
        let present = json!({
            "target": target("missing-surface-a7", "desc"),
            "bounds": bounds(),
            "visible": true
        });
        assert_eq!(present_surface(&present).err().as_deref(), Some(ERR_NOT_FOUND));
        let nav = json!({ "target": target("missing-surface-a7", "desc"), "url": "https://example.com/" });
        assert_eq!(navigate_surface(&nav).err().as_deref(), Some(ERR_NOT_FOUND));
    }

    #[test]
    fn test_foreign_descriptor_cannot_touch_surface() {
        let _guard = browser_test_lock();
        let sid = "test-surface-foreign";
        open_surface(&json!({
            "target": target(sid, "owner-desc"),
            "url": "https://example.com/",
            "bounds": bounds()
        }))
        .unwrap();
        assert_eq!(
            read_surface(&json!({ "target": target(sid, "other-desc") })).err().as_deref(),
            Some(ERR_NOT_FOUND)
        );
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn test_presentation_visibility_is_not_forced_by_navigation() {
        let _guard = browser_test_lock();
        let sid = "test-surface-visibility";
        open_surface(&json!({
            "target": target(sid, "desc"),
            "url": "https://example.com/",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let navigated = navigate_surface(&json!({
            "target": target(sid, "desc"),
            "url": "https://example.com/next"
        }))
        .unwrap();
        assert_eq!(navigated.view["visible"], false);
        let shown = present_surface(&json!({
            "target": target(sid, "desc"),
            "bounds": bounds(),
            "visible": true
        }))
        .unwrap();
        assert_eq!(shown.view["visible"], true);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn test_presentation_bounds_follow_the_contract() {
        let _guard = browser_test_lock();
        let sid = "test-surface-bounds";
        open_surface(&json!({
            "target": target(sid, "desc"),
            "url": "https://example.com/",
            "bounds": bounds()
        }))
        .unwrap();
        let negative = json!({
            "target": target(sid, "desc"),
            "bounds": { "x": -1.0, "y": 0.0, "width": 10.0, "height": 10.0 },
            "visible": true
        });
        assert_eq!(present_surface(&negative).err().as_deref(), Some(ERR_INVALID));
        let empty = json!({
            "target": target(sid, "desc"),
            "bounds": { "x": 0.0, "y": 0.0, "width": 0.0, "height": 10.0 },
            "visible": true
        });
        assert_eq!(present_surface(&empty).err().as_deref(), Some(ERR_INVALID));
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn test_url_policy() {
        assert!(browser_urls("https://example.com/@user").is_some());
        assert!(browser_urls("https://user:pw@example.com/secret").is_none());
        assert!(browser_urls("javascript:alert(1)").is_none());
        assert!(browser_urls("https://").is_none());
        assert!(browser_urls("https://example.com/a b").is_none());
        assert!(browser_urls("http://localhost:3000/").is_some());
        assert!(browser_urls(&format!("https://example.com/{}", "a".repeat(2100))).is_none());
    }

    #[test]
    fn test_child_loading_mirrors_page_load_and_bumps_revision() {
        let _guard = browser_test_lock();
        let sid = "test-surface-loading";
        let placement = open_surface(&json!({
            "target": target(sid, "desc"),
            "url": "https://example.com/",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let label = placement.label.clone();
        let before = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        record_child_loading(&label, true);
        let during = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(during["loading"], true);
        assert!(during["revision"].as_i64() > before["revision"].as_i64());
        record_child_loading(&label, false);
        let after = read_surface(&json!({ "target": target(sid, "desc") })).unwrap().view;
        assert_eq!(after["loading"], false);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn test_open_surface_with_owner_scope_and_target_descriptor() {
        let _guard = browser_test_lock();
        let sid = "test-surface-owner-scope";
        let placement = open_surface(&json!({
            "owner": {
                "scope": "workspace",
                "workspaceId": "ws-123",
                "windowLabel": "main"
            },
            "target": target(sid, "desc-456"),
            "url": "https://example.com/portal",
            "bounds": bounds()
        }))
        .unwrap();
        assert_eq!(placement.view["surfaceId"], sid);
        assert_eq!(placement.view["descriptorId"], "desc-456");
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn inactive_workspace_eviction_targets_other_workspaces_while_preserving_url_history() {
        let _guard = browser_test_lock();
        let sid_a = "test-evict-ws-a";
        let sid_b = "test-evict-ws-b";
        let p_a = open_surface(&json!({
            "owner": { "workspaceId": "ws-alpha", "descriptorId": "desc-a" },
            "target": target(sid_a, "desc-a"),
            "url": "https://example.com/a1",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        navigate_surface(&json!({
            "target": target(sid_a, "desc-a"),
            "url": "https://example.com/a2"
        }))
        .unwrap();
        record_child_loading(&p_a.label, true);

        let p_b = open_surface(&json!({
            "owner": { "workspaceId": "ws-beta", "descriptorId": "desc-b" },
            "target": target(sid_b, "desc-b"),
            "url": "https://example.com/b1",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        let prev_a_rev = read_surface(&json!({ "target": target(sid_a, "desc-a") }))
            .unwrap()
            .view["revision"]
            .as_i64()
            .unwrap();

        let evicted = take_inactive_browser_surface_labels(Some("ws-beta"), Some(sid_b));
        assert!(evicted.contains(&p_a.label));
        assert!(!evicted.contains(&p_b.label));

        // Surface A keeps its URL, back history, and bumps revision when visibility/loading reset.
        let view_a = read_surface(&json!({ "target": target(sid_a, "desc-a") }))
            .unwrap()
            .view;
        assert_eq!(view_a["visible"], false);
        assert_eq!(view_a["loading"], false);
        assert_eq!(view_a["displayUrl"], "https://example.com/a2");
        assert_eq!(view_a["canGoBack"], true);
        assert!(view_a["revision"].as_i64().unwrap() > prev_a_rev);

        // Returning to workspace A restores presentation cleanly without ERR_NOT_FOUND.
        let restored_a = present_surface(&json!({
            "target": target(sid_a, "desc-a"),
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        assert_eq!(restored_a.url, "https://example.com/a2");
        assert_eq!(restored_a.view["visible"], true);
        assert_eq!(restored_a.view["canGoBack"], true);

        // Now workspace B is inactive.
        let evicted_back = take_inactive_browser_surface_labels(Some("ws-alpha"), Some(sid_a));
        assert!(evicted_back.contains(&p_b.label));
        assert!(!evicted_back.contains(&p_a.label));

        surfaces().lock().unwrap().remove(sid_a);
        surfaces().lock().unwrap().remove(sid_b);
    }

    #[test]
    fn agent_owned_tab_survives_workspace_eviction_and_supports_takeover_resume() {
        let _guard = browser_test_lock();
        let sid_agent = "test-agent-tab-1";
        let sid_user = "test-user-tab-1";

        let p_agent = open_surface(&json!({
            "surfaceId": sid_agent,
            "descriptorId": "agent-desc-t1",
            "workspaceId": "ws-alpha",
            "ownerKind": "agent",
            "ownerThreadId": "thread-abc",
            "url": "http://localhost:5173/checkout",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        assert_eq!(p_agent.view["ownerKind"], "agent");
        assert_eq!(p_agent.view["ownerThreadId"], "thread-abc");
        assert_eq!(p_agent.view["agentActive"], true);

        let p_user = open_surface(&json!({
            "surfaceId": sid_user,
            "descriptorId": "user-desc-1",
            "workspaceId": "ws-beta",
            "url": "https://example.com/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        // Switching to ws-beta must NOT evict the active background agent tab from ws-alpha.
        let evicted = take_inactive_browser_surface_labels(Some("ws-beta"), Some(sid_user));
        assert!(!evicted.contains(&p_agent.label));
        assert!(!evicted.contains(&p_user.label));

        // User takes over the agent tab -> immediately halts agent control and transfers ownership.
        let taken = request_agent_takeover(sid_agent, None).unwrap();
        assert_eq!(taken["ownerKind"], "user");
        assert_eq!(taken["agentActive"], false);
        assert_eq!(taken["takeoverRequested"], true);
        assert!(is_agent_takeover_requested(sid_agent));

        // Resuming agent control clears takeover and restores agent ownership.
        let resumed = resume_agent_control(sid_agent, Some("thread-abc"), None).unwrap();
        assert_eq!(resumed["ownerKind"], "agent");
        assert_eq!(resumed["agentActive"], true);
        assert_eq!(resumed["takeoverRequested"], false);
        assert!(!is_agent_takeover_requested(sid_agent));

        // Multi-tab listing exposes both tabs.
        let all = list_surface_views(None);
        assert!(all.iter().any(|v| v["surfaceId"] == sid_agent));
        assert!(all.iter().any(|v| v["surfaceId"] == sid_user));

        surfaces().lock().unwrap().remove(sid_agent);
        surfaces().lock().unwrap().remove(sid_user);
    }

    #[test]
    fn surface_tracks_isolation_and_load_sequence_updates() {
        let _guard = browser_test_lock();
        let sid = "test-surface-iso-seq";
        let placement = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-iso",
            "url": "http://localhost:5173/",
            "isolated": true,
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        assert!(placement.isolated);
        assert_eq!(placement.view["isolated"], true);

        let label = placement.label.clone();
        assert_eq!(surface_loading_state(sid).map(|(_, seq, _)| seq), Some(0));
        record_child_loading(&label, true);
        assert_eq!(surface_loading_state(sid).map(|(loading, seq, _)| (loading, seq)), Some((true, 0)));
        record_child_loading(&label, false);
        assert_eq!(surface_loading_state(sid).map(|(loading, seq, _)| (loading, seq)), Some((false, 1)));

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn agent_surface_spawns_offscreen_and_respects_global_occlusion() {
        let _guard = browser_test_lock();
        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        let sid = "test-agent-safe-bounds";
        let placement = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "agent-desc-safe",
            "ownerKind": "agent",
            "url": "http://localhost:3000/",
            "visible": false,
            "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
        }))
        .unwrap();
        assert!(!placement.visible);
        assert_eq!(placement.view["visible"], false);
        assert!(!is_surface_visible(sid));

        // Attaching into measured RightDock bounds makes it visible until globally occluded.
        let attached = present_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "agent-desc-safe",
            "visible": true,
            "bounds": { "x": 860.0, "y": 110.0, "width": 480.0, "height": 680.0 }
        }))
        .unwrap();
        assert!(attached.visible);
        assert!(is_surface_visible(sid));

        GLOBAL_BROWSER_OCCLUDED.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(is_browser_globally_occluded());
        assert!(!is_surface_visible(sid));

        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        assert!(is_surface_visible(sid));
        let off = offscreen_bounds_for(480.0, 680.0);
        assert_eq!(off, (-10000.0, -10000.0, 480.0, 680.0));

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn is_surface_attached_visible_ignores_global_occlusion() {
        let _guard = browser_test_lock();
        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        let sid = "test-attached-visible-occlusion";
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-attached",
            "url": "http://localhost:3000/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        assert!(is_surface_visible(sid));
        assert!(is_surface_attached_visible(sid));

        GLOBAL_BROWSER_OCCLUDED.store(true, std::sync::atomic::Ordering::Relaxed);
        assert!(!is_surface_visible(sid));
        assert!(is_surface_attached_visible(sid));

        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn emulated_viewport_serializes_in_surface_view_and_clears() {
        let _guard = browser_test_lock();
        let sid = "test-emulated-viewport-state";
        let opened = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-emu",
            "url": "http://localhost:3000/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        assert!(opened.view["emulatedViewport"].is_null());

        set_surface_emulated_viewport(None, sid, Some((390, 844, true)));
        let updated = read_surface(&json!({
            "target": { "surfaceId": sid, "descriptorId": "desc-emu" }
        }))
        .unwrap();
        assert_eq!(updated.view["emulatedViewport"]["width"], 390);
        assert_eq!(updated.view["emulatedViewport"]["height"], 844);
        assert_eq!(updated.view["emulatedViewport"]["mobile"], true);

        set_surface_emulated_viewport(None, sid, None);
        let cleared = read_surface(&json!({
            "target": { "surfaceId": sid, "descriptorId": "desc-emu" }
        }))
        .unwrap();
        assert!(cleared.view["emulatedViewport"].is_null());

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn scoped_surface_listing_isolates_threads_and_code_mode() {
        let _guard = browser_test_lock();
        let sid_a = "test-scoped-thread-a";
        let sid_b = "test-scoped-thread-b";
        let sid_code = "test-scoped-code";

        let _ = open_surface(&json!({
            "surfaceId": sid_a,
            "descriptorId": "desc-thread-a",
            "workspaceId": "ws-shared",
            "ownerThreadId": "thread-a",
            "url": "http://localhost:3001/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": sid_b,
            "descriptorId": "desc-thread-b",
            "workspaceId": "ws-shared",
            "ownerThreadId": "thread-b",
            "url": "http://localhost:3002/",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": sid_code,
            "descriptorId": "desc-code",
            "workspaceId": "ws-shared",
            "url": "http://localhost:3003/",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();

        let only_a = list_surface_views_scoped(Some("ws-shared"), Some("thread-a"), Some("thread"));
        assert_eq!(only_a.len(), 1);
        assert_eq!(only_a[0]["surfaceId"], sid_a);

        let only_b = list_surface_views_scoped(Some("ws-shared"), Some("thread-b"), Some("thread"));
        assert_eq!(only_b.len(), 1);
        assert_eq!(only_b[0]["surfaceId"], sid_b);

        let empty_thread = list_surface_views_scoped(Some("ws-shared"), None, Some("thread"));
        assert!(empty_thread.is_empty());

        let only_code = list_surface_views_scoped(Some("ws-shared"), None, Some("code"));
        assert!(only_code.iter().any(|v| v["surfaceId"] == sid_code));
        assert!(!only_code.iter().any(|v| v["surfaceId"] == sid_a));
        assert!(!only_code.iter().any(|v| v["surfaceId"] == sid_b));

        surfaces().lock().unwrap().remove(sid_a);
        surfaces().lock().unwrap().remove(sid_b);
        surfaces().lock().unwrap().remove(sid_code);
    }

    #[test]
    fn thread_owned_surfaces_survive_eviction_and_park_offscreen_when_another_surface_shows() {
        let _guard = browser_test_lock();
        let sid_a = "test-live-thread-a";
        let sid_b = "test-live-thread-b";

        let p_a = open_surface(&json!({
            "surfaceId": sid_a,
            "descriptorId": "desc-live-a",
            "workspaceId": "ws-alpha",
            "ownerThreadId": "thread-live-a",
            "url": "http://localhost:4173/a",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let p_b = open_surface(&json!({
            "surfaceId": sid_b,
            "descriptorId": "desc-live-b",
            "workspaceId": "ws-beta",
            "ownerThreadId": "thread-live-b",
            "url": "http://localhost:4173/b",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        // Settled (non-active) thread-owned surfaces ARE now eligible for cross-workspace eviction
        // instead of hoarding WebView2 renderers forever; actively executing ones stay protected.
        let evicted = take_inactive_browser_surface_labels(Some("ws-beta"), Some(sid_b));
        assert!(evicted.contains(&p_a.label));
        assert!(!evicted.contains(&p_b.label));

        // Mark thread A visible again and verify parking parks it offscreen while keeping metadata.
        {
            let mut map = surfaces().lock().unwrap();
            if let Some(rec) = map.get_mut(sid_a) {
                rec.visible = true;
            }
        }
        let parked = take_other_visible_surface_targets(Some(sid_b));
        assert!(parked.iter().any(|(sid, _, _, _)| sid == sid_a));
        assert!(!parked.iter().any(|(sid, _, _, _)| sid == sid_b));

        let view_a = read_surface(&json!({ "target": target(sid_a, "desc-live-a") }))
            .unwrap()
            .view;
        assert_eq!(view_a["visible"], false);
        assert_eq!(view_a["displayUrl"], "http://localhost:4173/a");

        surfaces().lock().unwrap().remove(sid_a);
        surfaces().lock().unwrap().remove(sid_b);
    }

    #[test]
    fn debounced_low_memory_trim_cancels_on_rapid_foreground_and_commits_when_still_hidden() {
        let _guard = browser_test_lock();
        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        let sid = "test-debounced-low-mem";
        let opened = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-debounced-mem",
            "workspaceId": "ws-alpha",
            "ownerThreadId": "thread-debounced",
            "url": "http://localhost:4173/mem",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        // Foregrounding while already NORMAL is a pure no-op (zero Win32 COM stall).
        assert_eq!(plan_memory_usage_transition(sid, false), MemoryTargetAction::NoOp);

        // Backgrounding schedules a debounced LOW transition.
        let _ = present_surface(&json!({
            "target": target(sid, "desc-debounced-mem"),
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let gen1 = match plan_memory_usage_transition(sid, true) {
            MemoryTargetAction::ScheduleLow { gen, label } => {
                assert_eq!(label, opened.label);
                gen
            }
            other => panic!("expected ScheduleLow, got {other:?}"),
        };

        // Rapid switch back to foreground cancels the pending LOW timer without RestoreNormalNow.
        let _ = present_surface(&json!({
            "target": target(sid, "desc-debounced-mem"),
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        assert_eq!(plan_memory_usage_transition(sid, false), MemoryTargetAction::NoOp);
        assert_eq!(commit_scheduled_low_memory_trim(sid, gen1), None);

        // Backgrounding again and letting the timer fire commits memory_low = true.
        let _ = present_surface(&json!({
            "target": target(sid, "desc-debounced-mem"),
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let gen2 = match plan_memory_usage_transition(sid, true) {
            MemoryTargetAction::ScheduleLow { gen, .. } => gen,
            other => panic!("expected ScheduleLow, got {other:?}"),
        };
        assert_eq!(commit_scheduled_low_memory_trim(sid, gen2), Some(opened.label));

        // Duplicate hide while already LOW is a no-op; returning to foreground restores NORMAL once.
        assert_eq!(plan_memory_usage_transition(sid, true), MemoryTargetAction::NoOp);
        assert_eq!(plan_memory_usage_transition(sid, false), MemoryTargetAction::RestoreNormalNow);
        assert_eq!(plan_memory_usage_transition(sid, false), MemoryTargetAction::NoOp);

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn classifies_web_error_statuses_and_tracks_navigation_error_lifecycle() {
        let _guard = browser_test_lock();
        // Benign or HTTP-body statuses must NOT replace server-rendered error pages.
        assert!(classify_web_error_status(0, "http://localhost:3000").is_none());
        assert!(classify_web_error_status(13, "http://localhost:3000/404").is_none());
        assert!(classify_web_error_status(14, "http://localhost:3000").is_none());

        let local_refused = classify_web_error_status(12, "http://localhost:5173/app")
            .expect("connection refused classified");
        assert_eq!(local_refused.code, "ERR_CONNECTION_REFUSED");
        assert!(local_refused.is_localhost);
        assert!(local_refused.title.contains("Local server"));

        let dns_err = classify_web_error_status(15, "https://missing.example.invalid/")
            .expect("DNS error classified");
        assert_eq!(dns_err.code, "ERR_NAME_NOT_RESOLVED");
        assert!(!dns_err.is_localhost);

        let sid = "test-nav-error-lifecycle";
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-nav-err",
            "url": "http://localhost:5173/app",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        let err_view = record_surface_navigation_error(None, sid, Some(local_refused.clone()))
            .expect("error view");
        assert_eq!(err_view["navigationError"]["code"], "ERR_CONNECTION_REFUSED");
        assert_eq!(surface_navigation_error(sid), Some(local_refused));

        // Reload clears navigationError cleanly.
        let (reloaded, action, _) = control_surface(&json!({
            "target": target(sid, "desc-nav-err"),
            "action": "reload"
        }))
        .unwrap();
        assert_eq!(action, "reload");
        assert!(reloaded.view["navigationError"].is_null());
        assert!(surface_navigation_error(sid).is_none());

        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn zoom_controls_clamp_and_reset_and_popup_inherits_parent_scope() {
        let _guard = browser_test_lock();
        let sid = "test-zoom-popup-parent";
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-zoom-popup",
            "workspaceId": "ws-popup",
            "ownerThreadId": "thread-popup-1",
            "url": "http://localhost:5173/home",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        let (z1, _, _) = control_surface(&json!({
            "target": target(sid, "desc-zoom-popup"),
            "action": "zoomIn"
        }))
        .unwrap();
        assert_eq!(z1.view["zoomFactor"], 1.1);

        let (z2, _, _) = control_surface(&json!({
            "target": target(sid, "desc-zoom-popup"),
            "action": "zoomReset"
        }))
        .unwrap();
        assert_eq!(z2.view["zoomFactor"], 1.0);

        let (popup, parent_visible) =
            open_popup_surface_for_parent(sid, "https://docs.example.com/guide")
                .expect("popup opens");
        assert!(parent_visible);
        assert_eq!(popup.workspace_id.as_deref(), Some("ws-popup"));
        assert_eq!(popup.owner_thread_id.as_deref(), Some("thread-popup-1"));
        assert_eq!(surface_spawned_popups(sid), vec![popup.surface_id.clone()]);

        surfaces().lock().unwrap().remove(&popup.surface_id);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn fast_bounds_resize_updates_geometry_and_bounds_seq_without_bumping_revision() {
        let _guard = browser_test_lock();
        let sid = "test-fast-resize";
        let initial = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-fast-resize",
            "url": "https://example.com/resize",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let initial_rev = initial.view["revision"].as_i64().unwrap();

        let (out_sid, _label, x, y, w, h, can_show, seq1) = update_surface_bounds_fast(&json!({
            "target": target(sid, "desc-fast-resize"),
            "bounds": { "x": 120.0, "y": 40.0, "width": 640.0, "height": 480.0 }
        }))
        .unwrap();
        assert_eq!(out_sid, sid);
        assert_eq!((x, y, w, h), (120.0, 40.0, 640.0, 480.0));
        assert!(can_show);
        assert_eq!(seq1, 1);

        let (_, _, _, _, _, _, _, seq2) = update_surface_bounds_fast(&json!({
            "target": target(sid, "desc-fast-resize"),
            "bounds": { "x": 140.0, "y": 40.0, "width": 620.0, "height": 480.0 }
        }))
        .unwrap();
        assert_eq!(seq2, 2);

        let map = surfaces().lock().unwrap();
        let rec = map.get(sid).unwrap();
        assert_eq!(rec.revision, initial_rev);
        assert_eq!(rec.bounds_seq, 2);
        assert_eq!((rec.x, rec.y, rec.width, rec.height), (140.0, 40.0, 620.0, 480.0));
        drop(map);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn favicon_url_serializes_in_surface_view_and_updates_revision() {
        let _guard = browser_test_lock();
        let sid = "test-favicon-view";
        let initial = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-favicon",
            "url": "https://example.com/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        assert!(initial.view["faviconUrl"].is_null());

        update_surface_favicon(None, sid, Some("https://example.com/favicon.ico".into()));
        let map = surfaces().lock().unwrap();
        let view = surface_view(map.get(sid).unwrap());
        assert_eq!(view["faviconUrl"], "https://example.com/favicon.ico");
        assert_eq!(view["revision"], 2);
        drop(map);
        surfaces().lock().unwrap().remove(sid);
    }

    #[test]
    fn drag_passthrough_flag_toggles_cleanly() {
        let _guard = browser_test_lock();
        set_browser_drag_passthrough_flag(false);
        assert!(!is_browser_drag_passthrough_enabled());
        let g1 = advance_browser_drag_passthrough(true);
        assert!(is_browser_drag_passthrough_enabled());
        let g2 = advance_browser_drag_passthrough(false);
        assert!(!is_browser_drag_passthrough_enabled());
        assert!(g2 > g1, "passthrough generation must advance monotonically to cancel stale disables");
        assert_eq!(current_browser_drag_passthrough_gen(), g2);
    }

    #[test]
    fn stop_control_clears_loading_and_bumps_revision_and_title_updates_live() {
        let _guard = browser_test_lock();
        let sid = "test-stop-and-title";
        let initial = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-stop-title",
            "url": "https://example.com/slow",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let label = initial.label.clone();
        record_child_loading(&label, true);
        let rev_loading = surfaces().lock().unwrap().get(sid).unwrap().revision;
        assert!(surfaces().lock().unwrap().get(sid).unwrap().loading);

        let (stopped, action, _) = control_surface(&json!({
            "target": target(sid, "desc-stop-title"),
            "action": "stop"
        }))
        .unwrap();
        assert_eq!(action, "stop");
        assert_eq!(stopped.view["loading"], false);
        assert!(stopped.view["revision"].as_i64().unwrap() > rev_loading);

        let rev_before_title = stopped.view["revision"].as_i64().unwrap();
        update_surface_title_and_emit(None, sid, "Loaded Dashboard");
        let rec = surfaces().lock().unwrap().remove(sid).unwrap();
        assert_eq!(rec.title, "Loaded Dashboard");
        assert!(rec.revision > rev_before_title);
    }

    #[test]
    fn child_webview_win32_geometry_keeps_controller_local_and_moves_hwnd_onscreen_and_offscreen() {
        let onscreen = compute_child_webview_win32_geometry(820.0, 118.0, 520.0, 680.0, 1.25, true);
        assert_eq!(onscreen.hwnd_x, 1025);
        assert_eq!(onscreen.hwnd_y, 148);
        assert_eq!(onscreen.hwnd_width, 650);
        assert_eq!(onscreen.hwnd_height, 850);
        assert_eq!(onscreen.controller_left, 0);
        assert_eq!(onscreen.controller_top, 0);
        assert_eq!(onscreen.controller_right, 650);
        assert_eq!(onscreen.controller_bottom, 850);
        assert!(onscreen.bring_to_front);

        let dragging = compute_child_webview_win32_geometry(760.0, 118.0, 580.0, 680.0, 1.0, false);
        assert_eq!(dragging.hwnd_x, 760);
        assert_eq!(dragging.controller_left, 0);
        assert_eq!(dragging.controller_right, 580);
        assert!(!dragging.bring_to_front);

        let offscreen = compute_child_webview_win32_geometry(-10000.0, -10000.0, 520.0, 680.0, 1.5, true);
        assert_eq!(offscreen.hwnd_x, -15000);
        assert_eq!(offscreen.hwnd_y, -15000);
        assert_eq!(offscreen.controller_left, 0);
        assert_eq!(offscreen.controller_top, 0);
        assert!(!offscreen.bring_to_front);
    }

    #[test]
    fn present_surface_bumps_bounds_seq_to_invalidate_stale_resizes() {
        let _guard = browser_test_lock();
        let sid = "test-bounds-seq-present";
        open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-seq",
            "url": "https://example.com/",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let (_, _, _, _, _, _, _, seq1) = update_surface_bounds_fast(&json!({
            "target": target(sid, "desc-seq"),
            "bounds": { "x": 100.0, "y": 80.0, "width": 440.0, "height": 600.0 }
        }))
        .unwrap();
        present_surface(&json!({
            "target": target(sid, "desc-seq"),
            "visible": false,
            "bounds": { "x": 100.0, "y": 80.0, "width": 440.0, "height": 600.0 }
        }))
        .unwrap();
        let seq2 = surfaces().lock().unwrap().remove(sid).unwrap().bounds_seq;
        assert!(seq2 > seq1, "present_surface must advance bounds_seq to cancel stale drag ticks");
    }

    #[test]
    fn surface_win32_cutouts_ignores_non_overlapping_and_computes_partial_and_full_coverage() {
        let non_overlap = vec![BrowserOcclusionCutout {
            x: 40.0,
            y: 80.0,
            width: 240.0,
            height: 300.0,
            radius: 12.0,
        }];
        let plan_none = compute_surface_win32_cutouts(800.0, 100.0, 500.0, 700.0, 1.25, &non_overlap);
        assert!(!plan_none.fully_covered);
        assert!(plan_none.local_cutouts.is_empty());

        // Popover hanging across the top-right edge of the browser pane.
        let partial = vec![BrowserOcclusionCutout {
            x: 1050.0,
            y: 60.0,
            width: 240.0,
            height: 220.0,
            radius: 12.0,
        }];
        let plan_partial = compute_surface_win32_cutouts(800.0, 100.0, 500.0, 700.0, 1.0, &partial);
        assert!(!plan_partial.fully_covered);
        assert_eq!(plan_partial.local_cutouts.len(), 1);
        let hole = plan_partial.local_cutouts[0];
        // Padded by 1px and kept unclipped on top (-41) so RGN_DIFF clips cleanly at y=0.
        assert_eq!(hole.left, 249);
        assert_eq!(hole.top, -41);
        assert_eq!(hole.right, 491);
        assert_eq!(hole.bottom, 181);
        assert_eq!(hole.radius_px, 12);

        // Full-coverage overlay covering >=98% of the browser surface triggers offscreen park.
        let full = vec![BrowserOcclusionCutout {
            x: 800.0,
            y: 100.0,
            width: 500.0,
            height: 700.0,
            radius: 0.0,
        }];
        let plan_full = compute_surface_win32_cutouts(800.0, 100.0, 500.0, 700.0, 1.0, &full);
        assert!(plan_full.fully_covered);
        assert_eq!(plan_full.local_cutouts.len(), 1);
    }

    #[test]
    fn parse_occlusion_cutouts_validates_and_clamps_entries() {
        let req = json!({
            "occluded": false,
            "cutouts": [
                { "x": 100.0, "y": 44.0, "width": 260.0, "height": 320.0, "radius": 14.0 },
                { "x": 0.0, "y": 0.0, "width": 0.0, "height": 100.0 },
                { "x": 200.0, "y": 50.0, "width": 120.0, "height": 80.0, "radius": 99.0 }
            ]
        });
        let parsed = parse_occlusion_cutouts(Some(&req));
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].radius, 14.0);
        assert_eq!(parsed[1].radius, 32.0);
    }

    #[test]
    fn child_webview_win32_geometry_fractional_dpi_edge_rounding_has_zero_drift() {
        // At 1.25x: x=100.4 -> 125.5 (126), right=(100.4+200.4)*1.25 = 376.0 (376) -> width=250.
        // Independent width rounding would give round(200.4*1.25)=251 -> right=377 (+1px drift).
        let g125 = compute_child_webview_win32_geometry(100.4, 50.4, 200.4, 100.4, 1.25, false);
        assert_eq!(g125.hwnd_x, 126);
        assert_eq!(g125.hwnd_y, 63);
        assert_eq!(g125.hwnd_x + g125.hwnd_width, 376);
        assert_eq!(g125.hwnd_y + g125.hwnd_height, 189);
        assert_eq!(g125.hwnd_width, 250);
        assert_eq!(g125.hwnd_height, 126);
        assert_eq!(g125.controller_right, g125.hwnd_width);
        assert_eq!(g125.controller_bottom, g125.hwnd_height);

        // At 1.5x: x=10.3 -> 15.45 (15), right=(10.3+100.3)*1.5 = 165.9 (166) -> width=151.
        // Independent width rounding would give round(100.3*1.5)=150 -> right=165 (-1px drift).
        let g150 = compute_child_webview_win32_geometry(10.3, 20.3, 100.3, 200.3, 1.5, true);
        assert_eq!(g150.hwnd_x, 15);
        assert_eq!(g150.hwnd_y, 30);
        assert_eq!(g150.hwnd_x + g150.hwnd_width, 166);
        assert_eq!(g150.hwnd_y + g150.hwnd_height, 331);
        assert_eq!(g150.hwnd_width, 151);
        assert_eq!(g150.hwnd_height, 301);
        assert!(g150.bring_to_front);
    }

    #[test]
    fn lru_agent_eviction_enforces_cap_and_protects_active_visible_paused_takeover_and_user_tabs() {
        let _guard = browser_test_lock();
        let ids = [
            "test-lru-oldest",
            "test-lru-second",
            "test-lru-visible",
            "test-lru-inflight",
            "test-lru-paused",
            "test-lru-takeover",
            "test-lru-user",
        ];
        for (idx, sid) in ids.iter().enumerate() {
            let is_user = *sid == "test-lru-user";
            let is_visible = *sid == "test-lru-visible";
            let _ = open_surface(&json!({
                "surfaceId": sid,
                "descriptorId": format!("desc-lru-{idx}"),
                "ownerKind": if is_user { "user" } else { "agent" },
                "url": format!("http://localhost:3000/{idx}"),
                "visible": is_visible,
                "bounds": bounds()
            }))
            .unwrap();
        }
        {
            let mut map = surfaces().lock().unwrap();
            map.get_mut("test-lru-oldest").unwrap().last_active_ms = 100;
            map.get_mut("test-lru-second").unwrap().last_active_ms = 200;
            map.get_mut("test-lru-visible").unwrap().last_active_ms = 50;
            let inflight = map.get_mut("test-lru-inflight").unwrap();
            inflight.last_active_ms = 60;
            inflight.cdp_inflight_count = 1;
            let paused = map.get_mut("test-lru-paused").unwrap();
            paused.last_active_ms = 70;
            paused.paused_for_auth = true;
            let takeover = map.get_mut("test-lru-takeover").unwrap();
            takeover.last_active_ms = 80;
            takeover.takeover_requested = true;
            map.get_mut("test-lru-user").unwrap().last_active_ms = 10;

            // 6 agent tabs live, cap = 4 -> need to evict (6 - 4) + 1 = 3, but only 2 are evictable
            // (oldest and second), and they must be returned in oldest-first LRU order.
            let evict = select_lru_agent_eviction_ids(&map, 4, None);
            assert_eq!(evict, vec!["test-lru-oldest", "test-lru-second"]);

            // Protecting oldest evicts only second.
            let evict_protected =
                select_lru_agent_eviction_ids(&map, 4, Some("test-lru-oldest"));
            assert_eq!(evict_protected, vec!["test-lru-second"]);

            // Below cap (cap = 8) evicts nothing.
            assert!(select_lru_agent_eviction_ids(&map, 8, None).is_empty());
        }
        let mut map = surfaces().lock().unwrap();
        for sid in ids {
            map.remove(sid);
        }
    }

    #[test]
    fn should_reveal_agent_surface_prevents_hijacking_user_or_other_subagent_tabs() {
        let _guard = browser_test_lock();
        let sid_user = "test-reveal-user";
        let sid_sub_a = "test-reveal-sub-a";
        let sid_sub_a2 = "test-reveal-sub-a2";
        let sid_sub_b = "test-reveal-sub-b";
        let sid_other_dock = "test-reveal-other-dock";

        let _ = open_surface(&json!({
            "surfaceId": sid_user,
            "descriptorId": "desc-rev-user",
            "workspaceId": "ws-rev",
            "ownerKind": "user",
            "ownerThreadId": "dock-thread-1",
            "url": "http://localhost:3000/u",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": sid_sub_a,
            "descriptorId": "desc-rev-a",
            "workspaceId": "ws-rev",
            "ownerKind": "agent",
            "ownerThreadId": "dock-thread-1",
            "creatorThreadId": "subagent-a",
            "url": "http://localhost:3000/a",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": sid_other_dock,
            "descriptorId": "desc-rev-other",
            "workspaceId": "ws-rev",
            "ownerKind": "user",
            "ownerThreadId": "dock-thread-2",
            "url": "http://localhost:3000/other",
            "visible": true,
            "bounds": bounds()
        }))
        .unwrap();

        {
            let mut map = surfaces().lock().unwrap();
            // reveal == false always returns false.
            assert!(!should_reveal_agent_surface(
                &map,
                sid_sub_a,
                Some("ws-rev"),
                Some("dock-thread-1"),
                Some("subagent-a"),
                false
            ));
            // Visible user tab in dock-thread-1 blocks agent reveal.
            assert!(!should_reveal_agent_surface(
                &map,
                sid_sub_a,
                Some("ws-rev"),
                Some("dock-thread-1"),
                Some("subagent-a"),
                true
            ));

            // Hide user tab, make subagent-a visible:
            map.get_mut(sid_user).unwrap().visible = false;
            map.get_mut(sid_sub_a).unwrap().visible = true;

            // Another concurrent subagent (subagent-b) in the same dock scope must NOT hijack subagent-a.
            assert!(!should_reveal_agent_surface(
                &map,
                sid_sub_b,
                Some("ws-rev"),
                Some("dock-thread-1"),
                Some("subagent-b"),
                true
            ));
            // Same creator (subagent-a) opening/switching to a second tab MAY reveal.
            assert!(should_reveal_agent_surface(
                &map,
                sid_sub_a2,
                Some("ws-rev"),
                Some("dock-thread-1"),
                Some("subagent-a"),
                true
            ));
            // A visible user tab in dock-thread-2 does NOT block reveal in dock-thread-3.
            assert!(should_reveal_agent_surface(
                &map,
                sid_sub_b,
                Some("ws-rev"),
                Some("dock-thread-3"),
                Some("subagent-b"),
                true
            ));
        }

        let mut map = surfaces().lock().unwrap();
        map.remove(sid_user);
        map.remove(sid_sub_a);
        map.remove(sid_other_dock);
    }

    #[test]
    fn surface_suspend_state_machine_respects_delay_cdp_inflight_and_cancellation() {
        let _guard = browser_test_lock();
        GLOBAL_BROWSER_OCCLUDED.store(false, std::sync::atomic::Ordering::Relaxed);
        let sid_agent = "test-suspend-agent";
        let sid_user = "test-suspend-user";

        let _ = open_surface(&json!({
            "surfaceId": sid_agent,
            "descriptorId": "desc-susp-agent",
            "ownerKind": "agent",
            "url": "http://localhost:3000/agent",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": sid_user,
            "descriptorId": "desc-susp-user",
            "ownerKind": "user",
            "url": "http://localhost:3000/user",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();

        // While an agent step is actively running (`agent_active == true`), never suspend.
        assert_eq!(
            plan_surface_suspend_transition(sid_agent, true),
            SuspendTransitionAction::NoOp
        );
        {
            let mut map = surfaces().lock().unwrap();
            map.get_mut(sid_agent).unwrap().agent_active = false;
        }

        // Between LLM turns, agent tabs stay warm for 60s and user tabs for 30s.
        assert!(AGENT_SUSPEND_DELAY_MS >= 45_000);
        let agent_gen = match plan_surface_suspend_transition(sid_agent, true) {
            SuspendTransitionAction::ScheduleSuspend { gen, delay_ms, .. } => {
                assert_eq!(delay_ms, AGENT_SUSPEND_DELAY_MS);
                gen
            }
            other => panic!("expected ScheduleSuspend for agent, got {other:?}"),
        };
        match plan_surface_suspend_transition(sid_user, true) {
            SuspendTransitionAction::ScheduleSuspend { delay_ms, .. } => {
                assert_eq!(delay_ms, USER_SUSPEND_DELAY_MS);
            }
            other => panic!("expected ScheduleSuspend for user, got {other:?}"),
        }

        // Active CDP lease cancels commit and prevents new scheduling while in-flight.
        {
            let mut map = surfaces().lock().unwrap();
            map.get_mut(sid_agent).unwrap().cdp_inflight_count = 1;
        }
        assert!(commit_scheduled_suspend(sid_agent, agent_gen).is_none());
        assert_eq!(
            plan_surface_suspend_transition(sid_agent, true),
            SuspendTransitionAction::NoOp
        );

        // Once CDP finishes, scheduling and committing marks suspended = true & memory_low = true.
        {
            let mut map = surfaces().lock().unwrap();
            map.get_mut(sid_agent).unwrap().cdp_inflight_count = 0;
        }
        let gen2 = match plan_surface_suspend_transition(sid_agent, true) {
            SuspendTransitionAction::ScheduleSuspend { gen, .. } => gen,
            other => panic!("expected ScheduleSuspend, got {other:?}"),
        };
        assert!(commit_scheduled_suspend(sid_agent, gen2).is_some());
        {
            let map = surfaces().lock().unwrap();
            let rec = map.get(sid_agent).unwrap();
            assert!(rec.suspended);
            assert!(rec.memory_low);
            assert_eq!(surface_view(rec)["suspended"], true);
        }

        // Duplicate hide while suspended is a NoOp; showing returns ResumeNow once.
        assert_eq!(
            plan_surface_suspend_transition(sid_agent, true),
            SuspendTransitionAction::NoOp
        );
        assert_eq!(
            plan_surface_suspend_transition(sid_agent, false),
            SuspendTransitionAction::ResumeNow
        );
        assert_eq!(
            plan_surface_suspend_transition(sid_agent, false),
            SuspendTransitionAction::NoOp
        );
        {
            let map = surfaces().lock().unwrap();
            let rec = map.get(sid_agent).unwrap();
            assert!(!rec.suspended);
            assert!(!rec.memory_low);
        }

        let mut map = surfaces().lock().unwrap();
        map.remove(sid_agent);
        map.remove(sid_user);
    }

    #[test]
    fn reap_settled_subagent_plan_closes_hidden_and_popups_releases_visible_and_protects_auth_takeover() {
        let _guard = browser_test_lock();
        let sub_id = "subagent-settle-42";
        let sid_hidden = "test-reap-hidden";
        let sid_visible = "test-reap-visible";
        let sid_paused = "test-reap-paused";
        let sid_takeover = "test-reap-takeover";
        let sid_other_sub = "test-reap-other-sub";

        for (sid, visible, creator) in [
            (sid_hidden, false, sub_id),
            (sid_visible, true, sub_id),
            (sid_paused, false, sub_id),
            (sid_takeover, false, sub_id),
            (sid_other_sub, false, "subagent-other-99"),
        ] {
            let _ = open_surface(&json!({
                "surfaceId": sid,
                "descriptorId": format!("desc-{sid}"),
                "ownerKind": "agent",
                "ownerThreadId": "parent-dock-1",
                "creatorThreadId": creator,
                "url": "http://localhost:3000/reap",
                "visible": visible,
                "bounds": bounds()
            }))
            .unwrap();
        }
        // Verify open_popup_surface_for_parent propagates creator_thread_id to child popups.
        let sid_popup_parent = "test-reap-popup-inherit-parent";
        let _ = open_surface(&json!({
            "surfaceId": sid_popup_parent,
            "descriptorId": "desc-popup-inherit",
            "ownerKind": "user",
            "ownerThreadId": "parent-dock-1",
            "creatorThreadId": "creator-inherit-7",
            "url": "https://docs.example.com/start",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();
        let (inherited_popup, _) =
            open_popup_surface_for_parent(sid_popup_parent, "https://docs.example.com/popup")
                .expect("popup opens");
        assert_eq!(
            surfaces()
                .lock()
                .unwrap()
                .get(&inherited_popup.surface_id)
                .unwrap()
                .creator_thread_id
                .as_deref(),
            Some("creator-inherit-7")
        );

        // Attach a spawned popup (even without creatorThreadId set directly) to sid_hidden
        // to verify transitive reaping via spawned_popups.
        let popup_id = "test-reap-spawned-popup".to_string();
        let _ = open_surface(&json!({
            "surfaceId": &popup_id,
            "descriptorId": "desc-reap-popup",
            "ownerKind": "agent",
            "ownerThreadId": "parent-dock-1",
            "url": "http://localhost:3000/popup",
            "visible": false,
            "bounds": bounds()
        }))
        .unwrap();

        {
            let mut map = surfaces().lock().unwrap();
            map.get_mut(sid_hidden)
                .unwrap()
                .spawned_popups
                .push(popup_id.clone());
            map.get_mut(sid_paused).unwrap().paused_for_auth = true;
            map.get_mut(sid_takeover).unwrap().takeover_requested = true;

            let plan = plan_reap_settled_subagent_surfaces(&mut map, sub_id);

            assert!(plan.close_ids.contains(&sid_hidden.to_string()));
            assert!(plan.close_ids.contains(&popup_id));
            assert!(!plan.close_ids.contains(&sid_visible.to_string()));
            assert!(!plan.close_ids.contains(&sid_paused.to_string()));
            assert!(!plan.close_ids.contains(&sid_takeover.to_string()));
            assert!(!plan.close_ids.contains(&sid_other_sub.to_string()));

            assert_eq!(plan.released_visible.len(), 1);
            assert_eq!(plan.released_visible[0].0, sid_visible);
            let vis_rec = map.get(sid_visible).unwrap();
            assert!(!vis_rec.agent_active);
            assert_eq!(vis_rec.owner_kind, "user");
            assert!(vis_rec.status_pill.is_none());
        }

        let mut map = surfaces().lock().unwrap();
        for sid in [
            sid_hidden,
            sid_visible,
            sid_paused,
            sid_takeover,
            sid_other_sub,
            sid_popup_parent,
            inherited_popup.surface_id.as_str(),
            popup_id.as_str(),
        ] {
            map.remove(sid);
        }
    }
}

#[cfg(test)]
#[path = "browser_resize_tests.rs"]
mod resize_tests;
