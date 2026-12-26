//! Viewport zoom, DPI scale-factor sync, CDP override tracking, and turn-settlement
//! browser surface lifecycle helpers (submodule of `crate::browser`).

use super::*;

pub(super) const MIN_DEVICE_ZOOM_FACTOR: f64 = 0.25;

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
