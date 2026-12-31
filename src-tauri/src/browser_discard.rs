//! True WebView2 tab discarding, bounded live-renderer caps, isolated browser
//! host environment helpers, scroll/thumbnail preservation, and idle dock teardown.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use kite_browser_core::engine::TabDiscardPolicy;
use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::browser::{self, SurfaceRecord};

/// Native Chromium flags applied exclusively to isolated embedded browser child surfaces
/// so hidden tabs clamp background timers while keeping offscreen CDP mouse input reliable.
pub const ISOLATED_BROWSER_WEBVIEW_ARGS: &str = "--background-timer-throttling";

/// Grace window before idle browser dock teardown reclaims any remaining idle browser renderers.
pub const DOCK_IDLE_TEARDOWN_MS: u64 = 30_000;

static DOCK_IDLE_GEN: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TabDiscardConfig {
    pub max_live_user_tabs: usize,
    pub max_live_agent_tabs: usize,
    pub agent_idle_discard_ms: u64,
    pub user_idle_discard_ms: u64,
    pub dock_idle_teardown_ms: u64,
}

impl Default for TabDiscardConfig {
    fn default() -> Self {
        Self::from_policy(&TabDiscardPolicy::default())
    }
}

impl TabDiscardConfig {
    pub fn from_policy(policy: &TabDiscardPolicy) -> Self {
        Self {
            max_live_user_tabs: policy.max_live_user_tabs.clamp(1, 16),
            max_live_agent_tabs: policy.max_live_agent_tabs.clamp(1, 12),
            agent_idle_discard_ms: policy.agent_discard_idle_secs.clamp(5, 600) * 1000,
            user_idle_discard_ms: policy.user_discard_idle_secs.clamp(10, 1800) * 1000,
            dock_idle_teardown_ms: DOCK_IDLE_TEARDOWN_MS,
        }
    }

    pub fn active() -> Self {
        let policy = crate::browser_policy::load_policy_from_disk()
            .map(|p| p.discard_policy)
            .unwrap_or_default();
        let mut cfg = Self::from_policy(&policy);
        if let Ok(raw) = std::env::var("KITE_BROWSER_MAX_AGENT_TABS") {
            if let Ok(v) = raw.trim().parse::<usize>() {
                cfg.max_live_agent_tabs = v.clamp(1, 12);
            }
        }
        if let Ok(raw) = std::env::var("KITE_BROWSER_MAX_USER_TABS") {
            if let Ok(v) = raw.trim().parse::<usize>() {
                cfg.max_live_user_tabs = v.clamp(1, 16);
            }
        }
        cfg
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Resolves the dedicated isolated WebView2 user-data directory (`<appData>/browser-host-profile`)
/// decoupled from the main Kite UI WebView2 environment.
pub fn isolated_browser_data_dir(app: &tauri::AppHandle) -> PathBuf {
    let base = app
        .path()
        .app_local_data_dir()
        .ok()
        .or_else(|| app.path().app_data_dir().ok())
        .unwrap_or_else(|| {
            std::env::var("USERPROFILE")
                .or_else(|_| std::env::var("HOME"))
                .map(PathBuf::from)
                .unwrap_or_else(|_| std::env::temp_dir())
                .join(".kite")
        });
    let dir = base.join("browser-host-profile");
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Strips main-UI occlusion opt-out and debugging flags from an existing WebView2
/// browser-arguments string while preserving unrelated flags.
pub fn strip_occlusion_disable_flags(raw: &str) -> String {
    raw.split_whitespace()
        .filter(|token| {
            let lower = token.to_ascii_lowercase();
            lower != "--disable-backgrounding-occluded-windows"
                && lower != "--disable-features=calculateNativeWinOcclusion".to_ascii_lowercase()
                && lower != "--disable-background-timer-throttling"
                && lower != "--disable-renderer-backgrounding"
                && !lower.starts_with("--remote-debugging-port=")
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// Called once inside Tauri `.setup(...)` after the main Kite UI WebView2 environment has
/// initialized so subsequent isolated embedded browser child environments:
/// 1. Honor `.data_directory(isolated_browser_data_dir(app))` instead of being forced onto
///    the main window's `WEBVIEW2_USER_DATA_FOLDER` (which would fail with `0x8007139f`
///    `ERROR_INVALID_STATE` when environment browser args differ), and
/// 2. Retain Chromium's native occlusion throttling and background timer clamping without
///    attempting to rebind the main window's `--remote-debugging-port`.
pub fn sanitize_env_for_isolated_browser_surfaces() {
    std::env::remove_var("WEBVIEW2_USER_DATA_FOLDER");
    if let Ok(existing) = std::env::var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS") {
        let cleaned = strip_occlusion_disable_flags(&existing);
        if cleaned.is_empty() {
            std::env::remove_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS");
        } else {
            std::env::set_var("WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS", cleaned);
        }
    }
}

/// Determines whether `record` must NOT be discarded right now.
///
/// Crucially, settled/idle thread-owned tabs (`owner_thread_id.is_some()` with
/// `agent_active == false`, `cdp_inflight_count == 0`, `!visible`) are NO LONGER
/// permanently immune to discarding.
pub fn is_surface_protected_from_discard(
    record: &SurfaceRecord,
    active_surface_id: Option<&str>,
) -> bool {
    if active_surface_id.is_some_and(|sid| sid == record.surface_id) {
        return true;
    }
    record.visible
        || record.agent_active
        || record.cdp_inflight_count > 0
        || record.paused_for_auth
        || record.takeover_requested
}

/// Selects live WebView2 surfaces that should be discarded to reclaim renderer RAM:
/// 1. Any unprotected hidden surface that exceeded its idle threshold (`15s` agent / `45s` user).
/// 2. Excess LRU unprotected surfaces over `max_live_user_tabs` or `max_live_agent_tabs`.
pub fn select_discard_candidates(
    map: &HashMap<String, SurfaceRecord>,
    now_ms: u64,
    cfg: &TabDiscardConfig,
    active_surface_id: Option<&str>,
) -> Vec<String> {
    let mut selected: Vec<String> = Vec::new();
    let mut live_user: Vec<(&String, u64, bool)> = Vec::new();
    let mut live_agent: Vec<(&String, u64, bool)> = Vec::new();

    for record in map.values() {
        if record.discarded || record.engine != "webview2" {
            continue;
        }
        let protected = is_surface_protected_from_discard(record, active_surface_id);
        let idle_ms = now_ms.saturating_sub(record.last_active_ms);
        let is_agent_tab = record.owner_kind == "agent" || record.owner_thread_id.is_some();
        let threshold_ms = if is_agent_tab {
            cfg.agent_idle_discard_ms
        } else {
            cfg.user_idle_discard_ms
        };

        if !protected && idle_ms >= threshold_ms {
            selected.push(record.surface_id.clone());
            continue;
        }

        if is_agent_tab {
            live_agent.push((&record.surface_id, record.last_active_ms, protected));
        } else {
            live_user.push((&record.surface_id, record.last_active_ms, protected));
        }
    }

    // Enforce bounded live renderer caps via LRU among remaining unprotected live surfaces.
    let mut enforce_cap = |mut group: Vec<(&String, u64, bool)>, cap: usize| {
        if group.len() <= cap {
            return;
        }
        let excess = group.len() - cap;
        group.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(b.0)));
        let mut evicted = 0usize;
        for (sid, _, protected) in group {
            if evicted >= excess {
                break;
            }
            if !protected {
                selected.push(sid.clone());
                evicted += 1;
            }
        }
    };

    enforce_cap(live_user, cfg.max_live_user_tabs.max(1));
    enforce_cap(live_agent, cfg.max_live_agent_tabs.max(1));

    selected.sort();
    selected.dedup();
    selected
}

/// Counts live (non-discarded) WebView2 surfaces currently tracked.
pub fn live_webview2_surface_count(map: &HashMap<String, SurfaceRecord>) -> usize {
    map.values()
        .filter(|r| !r.discarded && r.engine == "webview2")
        .count()
}

/// Transitions a `SurfaceRecord` into `discarded = true`, preserving URL, title, history,
/// scroll offset, and optional freeze thumbnail while zeroing live visibility/loading flags.
pub fn mark_surface_discarded_in_state(
    surface_id: &str,
    scroll_x: f64,
    scroll_y: f64,
    thumbnail_data_url: Option<String>,
    now_ms: u64,
) -> Option<(String, Value)> {
    let mut map = browser::surfaces().lock().ok()?;
    let record = map.get_mut(surface_id)?;
    if record.discarded || is_surface_protected_from_discard(record, None) {
        return None;
    }
    record.discarded = true;
    record.discarded_at_ms = Some(now_ms);
    record.saved_scroll_x = if scroll_x.is_finite() { scroll_x.max(0.0) } else { 0.0 };
    record.saved_scroll_y = if scroll_y.is_finite() { scroll_y.max(0.0) } else { 0.0 };
    if thumbnail_data_url.is_some() {
        record.discard_thumbnail_data_url = thumbnail_data_url;
    }
    record.visible = false;
    record.loading = false;
    record.suspended = false;
    record.memory_low = false;
    record.applied_position = None;
    record.applied_size = None;
    record.revision = record.revision.saturating_add(1);
    Some((record.label.clone(), browser::surface_view(record)))
}

/// Clears the `discarded` flag when a user selects or an agent targets a discarded tab,
/// returning any saved `(scroll_x, scroll_y)` offset to restore after navigation completes.
pub fn prepare_surface_for_rehydration(surface_id: &str) -> Option<(f64, f64)> {
    let mut map = browser::surfaces().lock().ok()?;
    let record = map.get_mut(surface_id)?;
    let was_discarded = record.discarded;
    record.discarded = false;
    record.discarded_at_ms = None;
    record.last_active_ms = now_epoch_ms();
    if was_discarded {
        record.revision = record.revision.saturating_add(1);
        Some((record.saved_scroll_x, record.saved_scroll_y))
    } else {
        None
    }
}

/// Reads and consumes any pending saved scroll coordinates for `surface_id` once the
/// rehydrated WebView2 finishes loading.
pub fn take_pending_rehydration_scroll(surface_id: &str) -> Option<(f64, f64)> {
    let mut map = browser::surfaces().lock().ok()?;
    let record = map.get_mut(surface_id)?;
    if record.saved_scroll_x > 0.5 || record.saved_scroll_y > 0.5 {
        let coords = (record.saved_scroll_x, record.saved_scroll_y);
        record.saved_scroll_x = 0.0;
        record.saved_scroll_y = 0.0;
        Some(coords)
    } else {
        None
    }
}

/// True Tab Discard: captures best-effort scroll offset + compact JPEG freeze thumbnail,
/// marks `discarded = true`, clears CDP state, and calls `webview.close()` to reclaim
/// 100% of the tab's renderer & GPU memory.
pub async fn discard_surface_live(app: &tauri::AppHandle, surface_id: &str) -> bool {
    let (eligible, label) = {
        let Ok(map) = browser::surfaces().lock() else {
            return false;
        };
        match map.get(surface_id) {
            Some(rec)
                if !rec.discarded
                    && rec.engine == "webview2"
                    && !is_surface_protected_from_discard(rec, None) =>
            {
                (true, rec.label.clone())
            }
            _ => (false, String::new()),
        }
    };
    if !eligible {
        return false;
    }

    let mut scroll_x = 0.0f64;
    let mut scroll_y = 0.0f64;
    let mut thumbnail: Option<String> = None;

    if let Some(webview) = app.get_webview(&label) {
        if let Ok(val) = crate::browser_cdp::call_cdp(
            &webview,
            "Runtime.evaluate",
            json!({
                "expression": "JSON.stringify({ x: window.scrollX || 0, y: window.scrollY || 0 })",
                "returnByValue": true
            }),
            800,
        )
        .await
        {
            if let Some(raw) = val
                .get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_str)
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                    scroll_x = parsed.get("x").and_then(Value::as_f64).unwrap_or(0.0);
                    scroll_y = parsed.get("y").and_then(Value::as_f64).unwrap_or(0.0);
                }
            }
        }
        if let Ok(shot) = crate::browser_cdp::capture_screenshot_with_options(
            &webview,
            surface_id,
            "discard-thumb",
            crate::browser_cdp::ScreenshotOptions {
                format: "jpeg",
                quality: 58,
                full_page: false,
                dedup: false,
                annotate: false,
                max_edge: 720.0,
                full_resolution: false,
                record_cost: false,
                hide_agent_overlay: true,
                agent: "browser-discard",
                provider: "local",
                model: "webview2",
            },
        )
        .await
        {
            if let Some(b64) = shot.get("dataBase64").and_then(Value::as_str) {
                if !b64.is_empty() {
                    thumbnail = Some(format!("data:image/jpeg;base64,{b64}"));
                }
            }
        }
    }

    let Some((committed_label, updated_view)) = mark_surface_discarded_in_state(
        surface_id,
        scroll_x,
        scroll_y,
        thumbnail,
        now_epoch_ms(),
    ) else {
        return false;
    };

    crate::browser_cdp::clear_surface_cdp_state(surface_id);
    if let Some(webview) = app.get_webview(&committed_label) {
        let _ = webview.close();
    }
    let _ = app.emit("browser:surface-updated", updated_view);
    true
}

/// Immediately enforces bounded live renderer caps asynchronously after a tab opens or switches.
pub fn enforce_live_tab_caps_async(app: &tauri::AppHandle, active_surface_id: Option<&str>) {
    let candidates = {
        let Ok(map) = browser::surfaces().lock() else {
            return;
        };
        let cfg = TabDiscardConfig::active();
        select_discard_candidates(&map, now_epoch_ms(), &cfg, active_surface_id)
    };
    if candidates.is_empty() {
        return;
    }
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        for sid in candidates {
            let _ = discard_surface_live(&app_handle, &sid).await;
        }
    });
}

/// Schedules an idle discard check for `surface_id` after its configured idle window
/// (`15s` for settled agent/thread tabs, `45s` for hidden user tabs).
pub fn schedule_surface_idle_discard(app: &tauri::AppHandle, surface_id: &str) {
    let (delay_ms, expected_last_active) = {
        let Ok(map) = browser::surfaces().lock() else {
            return;
        };
        let Some(rec) = map.get(surface_id) else {
            return;
        };
        if rec.discarded || rec.engine != "webview2" {
            return;
        }
        let cfg = TabDiscardConfig::active();
        let is_agent = rec.owner_kind == "agent" || rec.owner_thread_id.is_some();
        let delay = if is_agent {
            cfg.agent_idle_discard_ms
        } else {
            cfg.user_idle_discard_ms
        };
        (delay, rec.last_active_ms)
    };

    let app_handle = app.clone();
    let sid = surface_id.to_string();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(delay_ms)).await;
        let still_stale = browser::surfaces()
            .lock()
            .ok()
            .and_then(|m| {
                m.get(&sid).map(|r| {
                    !r.discarded
                        && r.last_active_ms == expected_last_active
                        && !is_surface_protected_from_discard(r, None)
                })
            })
            .unwrap_or(false);
        if still_stale {
            let _ = discard_surface_live(&app_handle, &sid).await;
        }
    });
}

/// Schedules a 30-second idle Browser Dock teardown whenever zero tabs remain visible
/// (or all tabs are closed), reclaiming residual live WebView2 renderers so idle RAM -> ~0 MB.
pub fn schedule_dock_idle_teardown(app: &tauri::AppHandle) {
    let gen = DOCK_IDLE_GEN.fetch_add(1, Ordering::AcqRel) + 1;
    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(DOCK_IDLE_TEARDOWN_MS)).await;
        if DOCK_IDLE_GEN.load(Ordering::Acquire) != gen {
            return;
        }
        let candidates: Vec<String> = {
            let Ok(map) = browser::surfaces().lock() else {
                return;
            };
            let any_visible = map.values().any(|r| r.visible && !r.discarded);
            if any_visible {
                return;
            }
            map.values()
                .filter(|r| {
                    !r.discarded
                        && r.engine == "webview2"
                        && !is_surface_protected_from_discard(r, None)
                })
                .map(|r| r.surface_id.clone())
                .collect()
        };
        for sid in candidates {
            let _ = discard_surface_live(&app_handle, &sid).await;
        }
    });
}

/// Cancels any pending idle dock teardown when a browser tab becomes active/visible again.
pub fn cancel_dock_idle_teardown() {
    DOCK_IDLE_GEN.fetch_add(1, Ordering::AcqRel);
}

/// Evicts inactive cross-workspace non-protected surfaces (no longer granting blanket
/// immunity to settled `owner_thread_id.is_some()` tabs).
pub fn take_inactive_browser_surface_labels(
    active_workspace_id: Option<&str>,
    active_surface_id: Option<&str>,
) -> Vec<String> {
    let normalized_ws = active_workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let Ok(mut map) = browser::surfaces().lock() else {
        return Vec::new();
    };
    let mut labels = Vec::new();
    for record in map.values_mut() {
        if active_surface_id.is_some_and(|sid| sid == record.surface_id) {
            continue;
        }
        if record.agent_active
            || record.cdp_inflight_count > 0
            || record.paused_for_auth
            || record.takeover_requested
        {
            continue;
        }
        let same_workspace = match (normalized_ws, record.workspace_id.as_deref()) {
            (Some(active_ws), Some(rec_ws)) => active_ws == rec_ws,
            (None, None) => active_surface_id.is_none(),
            _ => false,
        };
        if !same_workspace {
            if record.visible || record.loading {
                record.visible = false;
                record.loading = false;
                record.revision = record.revision.saturating_add(1);
            }
            labels.push(record.label.clone());
        }
    }
    labels
}

/// Selects oldest unprotected hidden agent tabs exceeding `max_live` for eviction.
pub fn select_lru_agent_eviction_ids(
    map: &HashMap<String, SurfaceRecord>,
    max_live: usize,
    protect_surface_id: Option<&str>,
) -> Vec<String> {
    let cap = max_live.max(1);
    let total_agent = map
        .values()
        .filter(|r| r.owner_kind == "agent" && !r.discarded)
        .count();
    if total_agent < cap {
        return Vec::new();
    }
    let needed = (total_agent - cap) + 1;
    let mut candidates: Vec<(&String, u64)> = map
        .values()
        .filter(|r| {
            r.owner_kind == "agent"
                && !r.discarded
                && !r.visible
                && r.cdp_inflight_count == 0
                && !r.paused_for_auth
                && !r.takeover_requested
                && protect_surface_id.is_none_or(|pid| pid != r.surface_id)
        })
        .map(|r| (&r.surface_id, r.last_active_ms))
        .collect();
    candidates.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(b.0)));
    candidates
        .into_iter()
        .take(needed)
        .map(|(sid, _)| sid.clone())
        .collect()
}

/// Applies optional `discardPolicy` updates from `Settings -> Browser` into `BrowserActuationPolicy`.
pub fn apply_discard_policy_patch(
    policy: &mut crate::browser_policy::BrowserActuationPolicy,
    req: &Value,
) {
    let Some(obj) = req.get("discardPolicy").and_then(Value::as_object) else {
        return;
    };
    if let Some(v) = obj.get("maxLiveUserTabs").and_then(Value::as_u64) {
        policy.discard_policy.max_live_user_tabs = (v as usize).clamp(1, 16);
    }
    if let Some(v) = obj.get("maxLiveAgentTabs").and_then(Value::as_u64) {
        policy.discard_policy.max_live_agent_tabs = (v as usize).clamp(1, 12);
    }
    if let Some(v) = obj.get("agentDiscardIdleSecs").and_then(Value::as_u64) {
        policy.discard_policy.agent_discard_idle_secs = v.clamp(5, 600);
    }
    if let Some(v) = obj.get("userDiscardIdleSecs").and_then(Value::as_u64) {
        policy.discard_policy.user_discard_idle_secs = v.clamp(10, 1800);
    }
    if let Some(v) = obj.get("blockMediaInAgentTabs").and_then(Value::as_bool) {
        policy.discard_policy.block_media_in_agent_tabs = v;
    }
    if let Some(v) = obj.get("blockTrackersInHumanTabs").and_then(Value::as_bool) {
        policy.discard_policy.block_trackers_in_human_tabs = v;
    }
}

/// Rehydrates a discarded WebView2 surface transparently when targeted by an agent tool.
pub async fn rehydrate_discarded_surface(
    app: &tauri::AppHandle,
    surface_id: &str,
) -> Option<tauri::Webview> {
    let placement = {
        let map = browser::surfaces().lock().ok()?;
        let rec = map.get(surface_id)?;
        if !rec.discarded || rec.engine != "webview2" {
            return None;
        }
        browser::SurfacePlacement {
            surface_id: rec.surface_id.clone(),
            workspace_id: rec.workspace_id.clone(),
            owner_thread_id: rec.owner_thread_id.clone(),
            label: rec.label.clone(),
            url: rec.url.clone(),
            x: rec.x,
            y: rec.y,
            width: rec.width,
            height: rec.height,
            visible: rec.visible,
            isolated: rec.isolated,
            view: browser::surface_view(rec),
        }
    };
    let _ = prepare_surface_for_rehydration(surface_id);
    if browser::mount_browser(app, &placement).await.is_ok() {
        browser::webview_for_surface(app, surface_id)
    } else {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser::{open_surface, surfaces};
    use serde_json::json;

    fn test_bounds() -> Value {
        json!({ "x": 0, "y": 0, "width": 1024, "height": 768 })
    }

    fn clean_surfaces(ids: &[&str]) {
        if let Ok(mut map) = surfaces().lock() {
            for id in ids {
                map.remove(*id);
            }
        }
    }

    #[test]
    fn strips_occlusion_disable_flags_while_preserving_other_args() {
        let raw = "--foo=1 --remote-debugging-port=9222 --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --disable-features=CalculateNativeWinOcclusion --bar=2";
        assert_eq!(strip_occlusion_disable_flags(raw), "--foo=1 --bar=2");
        assert_eq!(
            strip_occlusion_disable_flags("--disable-backgrounding-occluded-windows"),
            ""
        );
    }

    #[test]
    fn settled_thread_owned_tabs_are_eligible_while_active_and_auth_paused_are_protected() {
        let ids = [
            "discard-test-settled-thread",
            "discard-test-active-agent",
            "discard-test-paused-auth",
        ];
        clean_surfaces(&ids);

        let _ = open_surface(&json!({
            "surfaceId": ids[0],
            "descriptorId": "d-0",
            "workspaceId": "ws-1",
            "ownerKind": "agent",
            "ownerThreadId": "thread-settled",
            "url": "http://localhost:3000/a",
            "visible": false,
            "bounds": test_bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": ids[1],
            "descriptorId": "d-1",
            "workspaceId": "ws-1",
            "ownerKind": "agent",
            "ownerThreadId": "thread-active",
            "url": "http://localhost:3000/b",
            "visible": false,
            "bounds": test_bounds()
        }))
        .unwrap();
        let _ = open_surface(&json!({
            "surfaceId": ids[2],
            "descriptorId": "d-2",
            "workspaceId": "ws-1",
            "ownerKind": "agent",
            "ownerThreadId": "thread-auth",
            "url": "https://github.com/login",
            "visible": false,
            "bounds": test_bounds()
        }))
        .unwrap();

        let now = now_epoch_ms() + 60_000;
        let cfg = TabDiscardConfig::default();

        {
            let mut map = surfaces().lock().unwrap();
            // Tab 0 settled (agent_active = false, no CDP inflight)
            let r0 = map.get_mut(ids[0]).unwrap();
            r0.agent_active = false;
            r0.cdp_inflight_count = 0;
            r0.last_active_ms = now - 20_000;

            // Tab 1 actively running
            let r1 = map.get_mut(ids[1]).unwrap();
            r1.agent_active = true;
            r1.last_active_ms = now - 20_000;

            // Tab 2 paused for user sign-in
            let r2 = map.get_mut(ids[2]).unwrap();
            r2.agent_active = false;
            r2.paused_for_auth = true;
            r2.last_active_ms = now - 20_000;

            let subset: HashMap<String, SurfaceRecord> = HashMap::new();
            let _ = subset;
            assert!(!is_surface_protected_from_discard(map.get(ids[0]).unwrap(), None));
            assert!(is_surface_protected_from_discard(map.get(ids[1]).unwrap(), None));
            assert!(is_surface_protected_from_discard(map.get(ids[2]).unwrap(), None));

            let candidates = select_discard_candidates(&map, now, &cfg, None);
            assert!(candidates.contains(&ids[0].to_string()));
            assert!(!candidates.contains(&ids[1].to_string()));
            assert!(!candidates.contains(&ids[2].to_string()));
        }

        clean_surfaces(&ids);
    }

    #[test]
    fn live_cap_evicts_lru_idle_tabs_and_rehydration_restores_url_and_scroll() {
        let ids = [
            "discard-lru-1",
            "discard-lru-2",
            "discard-lru-3",
            "discard-lru-4",
        ];
        clean_surfaces(&ids);

        let now = now_epoch_ms();
        for (idx, id) in ids.iter().enumerate() {
            let _ = open_surface(&json!({
                "surfaceId": id,
                "descriptorId": format!("desc-lru-{idx}"),
                "workspaceId": "ws-cap",
                "ownerKind": "user",
                "url": format!("https://example.com/page-{idx}"),
                "visible": idx == 3,
                "bounds": test_bounds()
            }))
            .unwrap();
        }

        {
            let mut map = surfaces().lock().unwrap();
            for (idx, id) in ids.iter().enumerate() {
                let rec = map.get_mut(*id).unwrap();
                rec.last_active_ms = now - ((4 - idx) as u64 * 1000);
            }
            let cfg = TabDiscardConfig {
                max_live_user_tabs: 3,
                max_live_agent_tabs: 2,
                agent_idle_discard_ms: 15_000,
                user_idle_discard_ms: 45_000,
                dock_idle_teardown_ms: 30_000,
            };
            // 4 live user tabs exceed cap 3 -> oldest unprotected LRU (discard-lru-1) selected
            let candidates = select_discard_candidates(&map, now, &cfg, Some(ids[3]));
            assert!(candidates.contains(&ids[0].to_string()));
            assert!(!candidates.contains(&ids[3].to_string()));
        }

        // Discard tab 0 with saved scroll & thumbnail
        let (_, view) = mark_surface_discarded_in_state(
            ids[0],
            12.0,
            480.0,
            Some("data:image/jpeg;base64,AAAA".to_string()),
            now,
        )
        .expect("discard tab 0");
        assert_eq!(view["discarded"], true);
        assert_eq!(view["displayUrl"], "https://example.com/page-0");
        assert_eq!(view["discardThumbnailDataUrl"], "data:image/jpeg;base64,AAAA");

        // Rehydrating tab 0 clears discarded flag and exposes saved scroll offset
        let scroll = prepare_surface_for_rehydration(ids[0]).expect("was discarded");
        assert_eq!(scroll, (12.0, 480.0));
        assert_eq!(take_pending_rehydration_scroll(ids[0]), Some((12.0, 480.0)));
        assert_eq!(take_pending_rehydration_scroll(ids[0]), None);

        let after = surfaces().lock().unwrap().get(ids[0]).unwrap().discarded;
        assert!(!after);

        // Removing all test tabs drops their live count to 0
        clean_surfaces(&ids);
        let remaining_live = surfaces()
            .lock()
            .unwrap()
            .iter()
            .filter(|(k, r)| ids.contains(&k.as_str()) && !r.discarded)
            .count();
        assert_eq!(remaining_live, 0);
    }
}
