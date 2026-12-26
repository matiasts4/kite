//! Viewport zoom, DPI scale-factor sync, CDP override tracking, and turn-settlement
//! browser surface lifecycle helpers (submodule of `crate::browser`).

use super::*;

pub(super) const MIN_DEVICE_ZOOM_FACTOR: f64 = 0.25;
const GLOBAL_HOST_BOUNDS_KEY: &str = "*";

static LAST_HOST_PANE_BOUNDS: OnceLock<Mutex<HashMap<String, (f64, f64, f64, f64)>>> =
    OnceLock::new();
static PRESENTATION_WAITERS: OnceLock<Mutex<HashMap<String, std::sync::Arc<tokio::sync::Notify>>>> =
    OnceLock::new();

fn last_host_pane_bounds() -> &'static Mutex<HashMap<String, (f64, f64, f64, f64)>> {
    LAST_HOST_PANE_BOUNDS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn presentation_waiters() -> &'static Mutex<HashMap<String, std::sync::Arc<tokio::sync::Notify>>> {
    PRESENTATION_WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Records the most recent real visible browser pane rect so newly opened visible agent tabs
/// seed at the true host pane proportions instead of blind `1280x800`.
pub(super) fn record_host_pane_bounds(
    workspace_id: Option<&str>,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
) {
    if !x.is_finite()
        || !y.is_finite()
        || !width.is_finite()
        || !height.is_finite()
        || x < 0.0
        || y < 0.0
        || width < 200.0
        || height < 200.0
    {
        return;
    }
    if let Ok(mut map) = last_host_pane_bounds().lock() {
        let rect = (x, y, width, height);
        map.insert(GLOBAL_HOST_BOUNDS_KEY.to_string(), rect);
        if let Some(ws) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
            map.insert(ws.to_string(), rect);
        }
    }
}

/// Resolves initial `(x, y, width, height)` for a newly opened agent surface.
/// Background/headless tabs keep desktop `1280x800`; revealed tabs prefer live visible panes,
/// then the last recorded host pane rect, then a realistic split-pane estimate of the main window.
pub(super) fn resolve_seed_bounds_for_open(
    app: Option<&tauri::AppHandle>,
    map: &HashMap<String, SurfaceRecord>,
    workspace_id: Option<&str>,
    will_reveal: bool,
) -> (f64, f64, f64, f64) {
    if !will_reveal {
        return (0.0, 40.0, 1280.0, 800.0);
    }
    let norm_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    if let Some(r) = map
        .values()
        .filter(|r| r.visible && r.width > 100.0 && r.height > 100.0)
        .find(|r| norm_ws.is_none() || r.workspace_id.as_deref() == norm_ws)
        .or_else(|| {
            map.values()
                .find(|r| r.visible && r.width > 100.0 && r.height > 100.0)
        })
    {
        return (r.x, r.y, r.width, r.height);
    }
    if let Ok(cache) = last_host_pane_bounds().lock() {
        if let Some(ws) = norm_ws {
            if let Some(rect) = cache.get(ws).copied() {
                return rect;
            }
        }
        if let Some(rect) = cache.get(GLOBAL_HOST_BOUNDS_KEY).copied() {
            return rect;
        }
    }
    if let Some(win) = app.and_then(|h| h.get_window("main")) {
        if let (Ok(size), Ok(scale)) = (win.inner_size(), win.scale_factor()) {
            let safe_scale = if scale.is_finite() && scale > 0.0 {
                scale
            } else {
                1.0
            };
            let win_w = (size.width as f64 / safe_scale).max(480.0);
            let win_h = (size.height as f64 / safe_scale).max(480.0);
            let est_w = ((win_w - 252.0).max(520.0) * 0.5).clamp(440.0, 960.0);
            let est_h = (win_h - 112.0).clamp(480.0, 920.0);
            let est_x = (win_w - est_w).max(0.0);
            return (est_x, 76.0, est_w, est_h);
        }
    }
    (0.0, 40.0, 1280.0, 800.0)
}

pub(super) fn prepare_presentation_waiter(surface_id: &str) -> std::sync::Arc<tokio::sync::Notify> {
    let notify = std::sync::Arc::new(tokio::sync::Notify::new());
    if let Ok(mut map) = presentation_waiters().lock() {
        map.insert(surface_id.to_string(), notify.clone());
    }
    notify
}

pub(super) fn notify_surface_presented(surface_id: &str) {
    let waiter = presentation_waiters()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(surface_id));
    if let Some(notify) = waiter {
        notify.notify_waiters();
    }
}

pub(super) async fn wait_for_presentation_handshake(
    surface_id: &str,
    notify: std::sync::Arc<tokio::sync::Notify>,
    timeout: std::time::Duration,
) -> bool {
    let already_presented = surfaces()
        .lock()
        .ok()
        .and_then(|map| {
            map.get(surface_id)
                .map(|r| r.visible && r.width >= 200.0 && r.height >= 200.0)
        })
        .unwrap_or(false);
    if already_presented {
        let _ = presentation_waiters()
            .lock()
            .map(|mut map| map.remove(surface_id));
        return true;
    }
    let received = tokio::time::timeout(timeout, notify.notified()).await.is_ok();
    let _ = presentation_waiters()
        .lock()
        .map(|mut map| map.remove(surface_id));
    received
}

#[cfg(test)]
pub(super) fn clear_host_pane_bounds_for_test() {
    if let Ok(mut map) = last_host_pane_bounds().lock() {
        map.clear();
    }
    if let Ok(mut map) = presentation_waiters().lock() {
        map.clear();
    }
}

/// Parses required `x`/`y`/`width`/`height` bounds plus optional `zoom` (`0.25..=2.5`)
/// used by proportional responsive device previews (`Phone`, `Tablet`, `Custom`, `Laptop`).
pub(super) fn read_bounds_with_zoom(
    bounds: Option<&Value>,
) -> Result<(f64, f64, f64, f64, Option<f64>), String> {
    let bounds = bounds.ok_or_else(|| ERR_INVALID.to_string())?;
    let field = |key: &str| {
        bounds
            .get(key)
            .and_then(Value::as_f64)
            .filter(|value| value.is_finite())
            .ok_or_else(|| ERR_INVALID.to_string())
    };
    let (x, y, width, height) = (field("x")?, field("y")?, field("width")?, field("height")?);
    let in_range = |value: f64, min: f64| value >= min && value <= MAX_BOUNDS_VALUE;
    if !(in_range(x, 0.0) && in_range(y, 0.0) && in_range(width, 1.0) && in_range(height, 1.0)) {
        return Err(ERR_INVALID.to_string());
    }
    let zoom = match bounds.get("zoom") {
        None | Some(Value::Null) => None,
        Some(raw) => {
            let z = raw
                .as_f64()
                .filter(|v| v.is_finite() && *v > 0.0)
                .ok_or_else(|| ERR_INVALID.to_string())?;
            Some(z.clamp(MIN_DEVICE_ZOOM_FACTOR, MAX_ZOOM_FACTOR))
        }
    };
    Ok((x, y, width, height, zoom))
}

/// Returns the effective native WebView2 zoom factor for `record`.
/// Device-preview scaling (`viewport_zoom_override`) takes precedence over user zoom until
/// the surface returns to Desktop mode (`viewport_zoom_override == None`).
pub(super) fn effective_surface_zoom(record: &SurfaceRecord) -> f64 {
    record
        .viewport_zoom_override
        .unwrap_or(record.zoom_factor)
        .clamp(MIN_DEVICE_ZOOM_FACTOR, MAX_ZOOM_FACTOR)
}

/// Marks whether CDP `Emulation.setDeviceMetricsOverride` is currently active on `surface_id`.
pub fn set_surface_cdp_viewport_override_active(surface_id: &str, active: bool) {
    if let Ok(mut map) = surfaces().lock() {
        if let Some(record) = map.get_mut(surface_id) {
            record.cdp_viewport_override_active = active;
        }
    }
}

/// Returns true when a surface has an active CDP viewport override without an explicit
/// user/agent `emulated_viewport`, so attaching visibly must clear it unconditionally.
pub fn surface_needs_auto_viewport_clear(surface_id: &str) -> bool {
    surfaces()
        .lock()
        .ok()
        .and_then(|map| {
            map.get(surface_id)
                .map(|r| r.cdp_viewport_override_active && r.emulated_viewport.is_none())
        })
        .unwrap_or(false)
}

/// Returns true when `surface_id` already has usable offscreen dimensions (`>= 320x320`),
/// avoiding unnecessary `Emulation.setDeviceMetricsOverride(1280, 800)` calls on agent open.
pub fn surface_has_usable_offscreen_bounds(surface_id: &str) -> bool {
    surfaces()
        .lock()
        .ok()
        .and_then(|map| map.get(surface_id).map(|r| r.width >= 320.0 && r.height >= 320.0))
        .unwrap_or(false)
}

/// Updates cached DPI scale factor and immediately re-applies physical Win32 bounds for
/// every visible child WebView2 so monitor/DPI transitions never leave clipped surfaces.
pub fn handle_main_window_scale_factor_changed(app: &tauri::AppHandle, scale: f64) {
    set_cached_window_scale_factor(scale);
    if is_browser_globally_occluded() {
        return;
    }
    let visible_targets: Vec<(String, String, f64, f64, f64, f64)> = surfaces()
        .lock()
        .ok()
        .map(|map| {
            map.values()
                .filter(|r| r.visible && r.navigation_error.is_none())
                .map(|r| (r.surface_id.clone(), r.label.clone(), r.x, r.y, r.width, r.height))
                .collect()
        })
        .unwrap_or_default();
    for (sid, label, x, y, w, h) in visible_targets {
        if let Some(webview) = app.get_webview(&label) {
            apply_webview_bounds_coalesced(
                Some(app),
                &sid,
                &webview,
                x,
                y,
                w.max(1.0),
                h.max(1.0),
                None,
                true,
            );
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ReapPlan {
    pub close_ids: Vec<String>,
    pub released_visible: Vec<(String, String, Value)>,
}

pub(super) fn plan_reap_settled_subagent_surfaces(
    map: &mut HashMap<String, SurfaceRecord>,
    subagent_thread_id: &str,
) -> ReapPlan {
    let tid = subagent_thread_id.trim();
    if tid.is_empty() {
        return ReapPlan {
            close_ids: Vec::new(),
            released_visible: Vec::new(),
        };
    }
    let mut candidate_ids: Vec<String> = Vec::new();
    let mut queue: std::collections::VecDeque<String> = map
        .values()
        .filter(|r| r.creator_thread_id.as_deref() == Some(tid))
        .map(|r| r.surface_id.clone())
        .collect();
    let mut seen = std::collections::HashSet::new();
    while let Some(sid) = queue.pop_front() {
        if !seen.insert(sid.clone()) {
            continue;
        }
        candidate_ids.push(sid.clone());
        if let Some(record) = map.get(&sid) {
            for popup_id in &record.spawned_popups {
                if !seen.contains(popup_id) {
                    queue.push_back(popup_id.clone());
                }
            }
        }
    }
    candidate_ids.sort();

    let mut close_ids = Vec::new();
    let mut released_visible = Vec::new();
    for sid in candidate_ids {
        let Some(record) = map.get_mut(&sid) else {
            continue;
        };
        if record.paused_for_auth || record.takeover_requested || record.owner_kind == "user" {
            continue;
        }
        if record.visible {
            record.agent_active = false;
            record.owner_kind = "user".to_string();
            record.status_pill = None;
            record.revision = record.revision.saturating_add(1);
            released_visible.push((
                record.surface_id.clone(),
                record.label.clone(),
                surface_view(record),
            ));
        } else {
            close_ids.push(sid);
        }
    }

    ReapPlan {
        close_ids,
        released_visible,
    }
}

/// Reaps hidden browser surfaces (and spawned popups) created by a settled subagent while
/// preserving any tab currently visible onscreen by releasing agent ownership cleanly.
pub fn reap_settled_subagent_surfaces(
    app: &tauri::AppHandle,
    subagent_thread_id: &str,
) -> usize {
    let plan = {
        let mut map = surfaces().lock().unwrap();
        plan_reap_settled_subagent_surfaces(&mut map, subagent_thread_id)
    };
    let mut closed = 0usize;
    for sid in plan.close_ids {
        if close_surface_by_id(app, &sid).unwrap_or(false) {
            closed += 1;
        }
    }
    for (sid, label, view) in plan.released_visible {
        release_visible_surface_overlay(app, &sid, &label, view);
    }
    closed
}

/// Selects an existing reusable browser surface for `open` when `surface_id` is omitted,
/// `new_tab` is false, and `isolated` is false.
///
/// Priority:
/// - Tier 0: Exact `creator_thread_id` match (reuses a thread's or subagent's own tab across
///   turns, including visible tabs released back to `owner_kind = "user"` on turn settlement).
/// - Tier 1: Main-thread caller (`creator == dock_owner`) reusing an idle settled agent-created
///   tab (`creator_thread_id.is_some()`, `owner_kind = "user"`, `!agent_active`) in the same
///   `dock_owner_thread_id` scope.
///
/// Never hijacks isolated tabs, manual user tabs (`creator_thread_id.is_none()`),
/// `paused_for_auth` / `takeover_requested` tabs, in-flight CDP tabs, another active
/// subagent's tab, or a visible tab when `reveal == false` (`background: true`).
pub(super) fn find_reusable_thread_surface_id(
    map: &HashMap<String, SurfaceRecord>,
    workspace_id: Option<&str>,
    dock_owner_thread_id: Option<&str>,
    creator_thread_id: Option<&str>,
    reveal: bool,
    isolated: bool,
) -> Option<String> {
    if isolated {
        return None;
    }
    let norm_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let norm_dock = dock_owner_thread_id.map(str::trim).filter(|s| !s.is_empty());
    let norm_creator = creator_thread_id.map(str::trim).filter(|s| !s.is_empty());
    if norm_creator.is_none() && norm_dock.is_none() {
        return None;
    }
    let is_main_thread_caller = norm_creator == norm_dock || norm_creator.is_none();

    let mut best: Option<(u8, bool, u64, &str)> = None;
    for record in map.values() {
        if record.isolated
            || record.paused_for_auth
            || record.takeover_requested
            || record.cdp_inflight_count > 0
        {
            continue;
        }
        if !reveal && record.visible {
            continue;
        }
        if let (Some(req_ws), Some(rec_ws)) = (norm_ws, record.workspace_id.as_deref()) {
            if rec_ws != req_ws {
                continue;
            }
        }
        let tier = if norm_creator.is_some() && record.creator_thread_id.as_deref() == norm_creator
        {
            Some(0u8)
        } else if is_main_thread_caller
            && norm_dock.is_some()
            && record.owner_thread_id.as_deref() == norm_dock
            && record.creator_thread_id.is_some()
            && record.owner_kind == "user"
            && !record.agent_active
        {
            Some(1u8)
        } else {
            None
        };
        let Some(tier) = tier else {
            continue;
        };
        let replace = match best {
            None => true,
            Some((b_tier, b_hidden, b_last, b_id)) => {
                (
                    tier,
                    !record.visible,
                    std::cmp::Reverse(record.last_active_ms),
                    record.surface_id.as_str(),
                ) < (b_tier, b_hidden, std::cmp::Reverse(b_last), b_id)
            }
        };
        if replace {
            best = Some((
                tier,
                !record.visible,
                record.last_active_ms,
                record.surface_id.as_str(),
            ));
        }
    }
    best.map(|(_, _, _, sid)| sid.to_string())
}

/// Public lookup helper so `browser_cdp` can snapshot `prior_nav_state` before navigating
/// an auto-reused surface.
pub fn find_reusable_thread_surface_id_for_open(
    workspace_id: Option<&str>,
    dock_owner_thread_id: Option<&str>,
    creator_thread_id: Option<&str>,
    reveal: bool,
    isolated: bool,
) -> Option<String> {
    surfaces().lock().ok().and_then(|map| {
        find_reusable_thread_surface_id(
            &map,
            workspace_id,
            dock_owner_thread_id,
            creator_thread_id,
            reveal,
            isolated,
        )
    })
}

pub(super) fn plan_release_settled_thread_agent_surfaces(
    map: &mut HashMap<String, SurfaceRecord>,
    thread_id: &str,
) -> ReapPlan {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return ReapPlan {
            close_ids: Vec::new(),
            released_visible: Vec::new(),
        };
    }
    let mut candidate_ids: Vec<String> = Vec::new();
    let mut queue: std::collections::VecDeque<String> = map
        .values()
        .filter(|r| {
            r.owner_kind == "agent"
                && (r.creator_thread_id.as_deref() == Some(tid)
                    || (r.creator_thread_id.is_none()
                        && r.owner_thread_id.as_deref() == Some(tid)))
        })
        .map(|r| r.surface_id.clone())
        .collect();
    let mut seen = std::collections::HashSet::new();
    while let Some(sid) = queue.pop_front() {
        if !seen.insert(sid.clone()) {
            continue;
        }
        candidate_ids.push(sid.clone());
        if let Some(record) = map.get(&sid) {
            for popup_id in &record.spawned_popups {
                if !seen.contains(popup_id) {
                    queue.push_back(popup_id.clone());
                }
            }
        }
    }
    candidate_ids.sort();

    let mut close_ids = Vec::new();
    let mut released_visible = Vec::new();
    for sid in candidate_ids {
        let Some(record) = map.get_mut(&sid) else {
            continue;
        };
        if record.paused_for_auth || record.takeover_requested || record.owner_kind == "user" {
            continue;
        }
        if record.visible {
            record.agent_active = false;
            record.owner_kind = "user".to_string();
            record.status_pill = None;
            record.revision = record.revision.saturating_add(1);
            released_visible.push((
                record.surface_id.clone(),
                record.label.clone(),
                surface_view(record),
            ));
        } else if record.cdp_inflight_count == 0 {
            close_ids.push(sid);
        }
    }
    ReapPlan {
        close_ids,
        released_visible,
    }
}

/// Settles agent browser tabs for a main thread once its turn finishes:
/// - Visible tabs stay open and auto-reusable for future turns with lock overlays removed.
/// - Hidden background tabs (and their spawned popups) are closed immediately to reclaim RAM.
/// - Auth-paused, user-taken-over, and other active subagents' tabs are never touched.
pub fn release_settled_thread_agent_surfaces(
    app: &tauri::AppHandle,
    thread_id: &str,
) -> usize {
    let plan = {
        let mut map = surfaces().lock().unwrap();
        plan_release_settled_thread_agent_surfaces(&mut map, thread_id)
    };
    let mut settled = 0usize;
    for sid in plan.close_ids {
        if close_surface_by_id(app, &sid).unwrap_or(false) {
            settled += 1;
        }
    }
    for (sid, label, view) in plan.released_visible {
        release_visible_surface_overlay(app, &sid, &label, view);
        settled += 1;
    }
    settled
}

fn release_visible_surface_overlay(
    app: &tauri::AppHandle,
    sid: &str,
    label: &str,
    view: Value,
) {
    let _ = app.emit("browser:surface-updated", view);
    if let Some(webview) = app.get_webview(label) {
        let _ = webview.eval(kite_browser_core::cdp_dom::REMOVE_LIVE_AGENT_OVERLAY_JS);
    }
    let app_clone = app.clone();
    let sid_clone = sid.to_string();
    tauri::async_runtime::spawn(async move {
        crate::browser_cdp::clear_live_agent_overlay(&app_clone, &sid_clone).await;
    });
}

fn emit_reveal_surface_event(app: &tauri::AppHandle, placement: &SurfacePlacement) {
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

/// Opens a new agent-owned tab or navigates an existing tab safely offscreen.
///
/// Agent-opened tabs ALWAYS mount hidden (`visible: false`) and never steal whole-window
/// coordinates. When `requested_surface_id` is `None` and `!new_tab`, this automatically reuses
/// an eligible surface belonging to the same thread instead of cloning duplicate tabs. When
/// `reveal` is `true` (`background: false`), this emits `browser:reveal-surface` and waits
/// briefly for real host pane bounds before navigating so pages boot at true pane proportions.
pub async fn open_or_navigate_agent_surface_for_creator(
    app: &tauri::AppHandle,
    requested_surface_id: Option<&str>,
    url: &str,
    workspace_id: Option<&str>,
    dock_owner_thread_id: Option<&str>,
    creator_thread_id: Option<&str>,
    reveal: bool,
    isolated: bool,
    new_tab: bool,
) -> Result<(SurfacePlacement, tauri::Webview, bool, bool), String> {
    let (stored_url, _) = browser_urls(url).ok_or_else(|| ERR_INVALID.to_string())?;
    let norm_creator = creator_thread_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let existing_match = {
        let mut map = surfaces().lock().unwrap();
        let target_sid = requested_surface_id.map(str::to_string).or_else(|| {
            if new_tab {
                None
            } else {
                find_reusable_thread_surface_id(
                    &map,
                    workspace_id,
                    dock_owner_thread_id,
                    norm_creator,
                    reveal,
                    isolated,
                )
            }
        });
        let updated = target_sid.as_deref().and_then(|sid| {
            map.get_mut(sid).map(|record| {
                if record.url != stored_url {
                    record.history.truncate(record.history_index + 1);
                    record.history.push(stored_url.clone());
                    record.history_index = record.history.len() - 1;
                }
                record.url = stored_url.clone();
                record.navigation_error = None;
                record.loading = true;
                record.load_seq = record.load_seq.saturating_add(1);
                record.owner_kind = "agent".to_string();
                if let Some(cid) = norm_creator {
                    record.creator_thread_id = Some(cid.to_string());
                }
                record.agent_active = true;
                record.takeover_requested = false;
                record.paused_for_auth = false;
                record.pause_reason = None;
                record.status_pill = Some("Navigating…".to_string());
                record.last_active_ms = now_epoch_ms();
                record.revision = record.revision.saturating_add(1);
                placement_of(record)
            })
        });
        updated.map(|placement| {
            let actually_revealed = should_reveal_agent_surface(
                &map,
                &placement.surface_id,
                workspace_id,
                dock_owner_thread_id,
                norm_creator,
                reveal,
            );
            (placement, actually_revealed)
        })
    };
    if let Some((placement, actually_revealed)) = existing_match {
        if let Some(wv) = app.get_webview(&placement.label) {
            let _ = app.emit("browser:surface-updated", placement.view.clone());
            if actually_revealed {
                let waiter = (!placement.visible)
                    .then(|| prepare_presentation_waiter(&placement.surface_id));
                emit_reveal_surface_event(app, &placement);
                if let Some(notify) = waiter {
                    let _ = wait_for_presentation_handshake(
                        &placement.surface_id,
                        notify,
                        std::time::Duration::from_millis(180),
                    )
                    .await;
                }
            }
            wake_surface_if_suspended(&placement.surface_id, &wv);
            let parsed: tauri::Url = placement.url.parse().map_err(|_| ERR_INVALID.to_string())?;
            wv.navigate(parsed).map_err(|_| ERR_UNAVAILABLE.to_string())?;
            return Ok((placement, wv, actually_revealed, true));
        }
        mount_browser(app, &placement).await?;
        let wv = app
            .get_webview(&placement.label)
            .ok_or_else(|| ERR_UNAVAILABLE.to_string())?;
        let _ = app.emit("browser:surface-updated", placement.view.clone());
        if actually_revealed {
            emit_reveal_surface_event(app, &placement);
        }
        return Ok((placement, wv, actually_revealed, true));
    }

    let surface_id = requested_surface_id
        .map(str::to_string)
        .unwrap_or_else(|| format!("agent-tab-{}", Uuid::new_v4()));
    let _ = evict_excess_agent_surfaces_before_open(app, Some(&surface_id));

    let (actually_revealed, seed_x, seed_y, seed_width, seed_height) = {
        let map = surfaces().lock().unwrap();
        let will_reveal = should_reveal_agent_surface(
            &map,
            &surface_id,
            workspace_id,
            dock_owner_thread_id,
            norm_creator,
            reveal,
        );
        let (sx, sy, sw, sh) =
            resolve_seed_bounds_for_open(Some(app), &map, workspace_id, will_reveal);
        (will_reveal, sx, sy, sw, sh)
    };
    let open_req = json!({
        "surfaceId": surface_id,
        "descriptorId": format!("agent-desc-{}", dock_owner_thread_id.unwrap_or("default")),
        "workspaceId": workspace_id,
        "url": stored_url,
        "visible": false,
        "ownerKind": "agent",
        "ownerThreadId": dock_owner_thread_id,
        "creatorThreadId": norm_creator,
        "isolated": isolated,
        "bounds": { "x": seed_x, "y": seed_y, "width": seed_width, "height": seed_height }
    });
    let placement = open_surface(&open_req)?;
    let waiter = actually_revealed.then(|| prepare_presentation_waiter(&placement.surface_id));
    let initial_override = if actually_revealed && !stored_url.eq_ignore_ascii_case("about:blank") {
        Some("about:blank")
    } else {
        None
    };
    if let Err(err) = mount_browser_with_url(app, &placement, initial_override).await {
        surfaces().lock().unwrap().remove(&placement.surface_id);
        return Err(err);
    }
    let wv = app
        .get_webview(&placement.label)
        .ok_or_else(|| ERR_UNAVAILABLE.to_string())?;
    let _ = app.emit("browser:surface-updated", placement.view.clone());
    if actually_revealed {
        emit_reveal_surface_event(app, &placement);
        if let Some(notify) = waiter {
            let _ = wait_for_presentation_handshake(
                &placement.surface_id,
                notify,
                std::time::Duration::from_millis(250),
            )
            .await;
        }
        if initial_override.is_some() {
            if let Ok(mut map) = surfaces().lock() {
                if let Some(record) = map.get_mut(&placement.surface_id) {
                    record.loading = true;
                    record.load_seq = record.load_seq.saturating_add(1);
                }
            }
            let parsed: tauri::Url = placement.url.parse().map_err(|_| ERR_INVALID.to_string())?;
            wv.navigate(parsed).map_err(|_| ERR_UNAVAILABLE.to_string())?;
        }
    }
    Ok((placement, wv, actually_revealed, false))
}

pub async fn open_or_navigate_agent_surface(
    app: &tauri::AppHandle,
    requested_surface_id: Option<&str>,
    url: &str,
    workspace_id: Option<&str>,
    thread_id: Option<&str>,
    reveal: bool,
    isolated: bool,
) -> Result<(SurfacePlacement, tauri::Webview), String> {
    let (placement, wv, _revealed, _reused) = open_or_navigate_agent_surface_for_creator(
        app,
        requested_surface_id,
        url,
        workspace_id,
        thread_id,
        None,
        reveal,
        isolated,
        false,
    )
    .await?;
    Ok((placement, wv))
}
