//! Live splitter drag resize planner, trailing settle scheduler, and page-matched
//! background color sync (submodule of `crate::browser`).

use super::*;

pub(super) const DRAG_INWARD_SET_BOUNDS_INTERVAL_MS: u64 = 95;
pub(super) const DRAG_OUTWARD_SET_BOUNDS_INTERVAL_MS: u64 = 55;
pub(super) const DRAG_OUTWARD_JUMP_BYPASS_PX: i32 = 96;
pub(super) const DRAG_INWARD_JUMP_BYPASS_PX: i32 = 160;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) struct Win32ResizeOps {
    pub update_hwnd: bool,
    pub hwnd_w: i32,
    pub hwnd_h: i32,
    pub update_controller: bool,
    pub ctrl_w: i32,
    pub ctrl_h: i32,
    pub defer_trailing_ms: Option<u64>,
}

/// Decouples outer child-HWND clipping (`SetWindowPos`) from Chromium `controller.SetBounds`
/// during active splitter drag so shrinking clips at 0-frame lag with zero YouTube relayout/RAM
/// churn and outward expansion caps DXGI swapchain allocations without exposing unpainted strips.
#[allow(clippy::too_many_arguments)]
pub(super) fn plan_win32_drag_resize(
    dragging: bool,
    onscreen: bool,
    moved: bool,
    resized: bool,
    scale_changed: bool,
    visibility_changed: bool,
    notify_parent_pos: bool,
    bring_to_front: bool,
    target_w: i32,
    target_h: i32,
    prev_ctrl: Option<(i32, i32)>,
    elapsed_since_ctrl_ms: u64,
) -> Win32ResizeOps {
    let any_geom = moved || resized || scale_changed || bring_to_front;
    let force_exact = !dragging
        || !onscreen
        || scale_changed
        || visibility_changed
        || notify_parent_pos
        || prev_ctrl.is_none();

    if force_exact {
        let ctrl_mismatch = prev_ctrl.is_none_or(|(cw, ch)| cw != target_w || ch != target_h);
        return Win32ResizeOps {
            update_hwnd: any_geom,
            hwnd_w: target_w,
            hwnd_h: target_h,
            update_controller: any_geom || ctrl_mismatch,
            ctrl_w: target_w,
            ctrl_h: target_h,
            defer_trailing_ms: None,
        };
    }

    let (prev_cw, prev_ch) = prev_ctrl.unwrap_or((target_w, target_h));
    if target_w == prev_cw && target_h == prev_ch {
        return Win32ResizeOps {
            update_hwnd: any_geom,
            hwnd_w: target_w,
            hwnd_h: target_h,
            update_controller: false,
            ctrl_w: prev_cw,
            ctrl_h: prev_ch,
            defer_trailing_ms: None,
        };
    }

    let expands_outward = target_w > prev_cw || target_h > prev_ch;
    if !expands_outward {
        // Inward shrink: clip child HWND immediately at 0-frame lag; throttle Chromium SetBounds.
        let shrink_delta = (prev_cw - target_w).max(0).max((prev_ch - target_h).max(0));
        if elapsed_since_ctrl_ms >= DRAG_INWARD_SET_BOUNDS_INTERVAL_MS
            || shrink_delta >= DRAG_INWARD_JUMP_BYPASS_PX
        {
            return Win32ResizeOps {
                update_hwnd: any_geom,
                hwnd_w: target_w,
                hwnd_h: target_h,
                update_controller: true,
                ctrl_w: target_w,
                ctrl_h: target_h,
                defer_trailing_ms: None,
            };
        }
        let wait = DRAG_INWARD_SET_BOUNDS_INTERVAL_MS
            .saturating_sub(elapsed_since_ctrl_ms)
            .clamp(16, DRAG_INWARD_SET_BOUNDS_INTERVAL_MS);
        return Win32ResizeOps {
            update_hwnd: any_geom,
            hwnd_w: target_w,
            hwnd_h: target_h,
            update_controller: false,
            ctrl_w: prev_cw,
            ctrl_h: prev_ch,
            defer_trailing_ms: Some(wait),
        };
    }

    // Outward expand: cap DXGI swapchain reallocations to ~18Hz unless a large jump occurs,
    // and never expand child HWND wider than the painted controller bounds.
    let outward_delta = (target_w - prev_cw).max(0).max((target_h - prev_ch).max(0));
    if elapsed_since_ctrl_ms >= DRAG_OUTWARD_SET_BOUNDS_INTERVAL_MS
        || outward_delta >= DRAG_OUTWARD_JUMP_BYPASS_PX
    {
        return Win32ResizeOps {
            update_hwnd: true,
            hwnd_w: target_w,
            hwnd_h: target_h,
            update_controller: true,
            ctrl_w: target_w,
            ctrl_h: target_h,
            defer_trailing_ms: None,
        };
    }

    let wait = DRAG_OUTWARD_SET_BOUNDS_INTERVAL_MS
        .saturating_sub(elapsed_since_ctrl_ms)
        .clamp(14, DRAG_OUTWARD_SET_BOUNDS_INTERVAL_MS);
    Win32ResizeOps {
        update_hwnd: false,
        hwnd_w: prev_cw,
        hwnd_h: prev_ch,
        update_controller: false,
        ctrl_w: prev_cw,
        ctrl_h: prev_ch,
        defer_trailing_ms: Some(wait),
    }
}

/// Schedules a bounds_seq-guarded trailing settle flush when active drag throttled `SetBounds`,
/// ensuring pausing mid-drag snaps cleanly to exact bounds without waiting for pointer release.
#[cfg(windows)]
pub(super) fn schedule_deferred_drag_settle(
    app: Option<tauri::AppHandle>,
    surface_id: String,
    expected_seq: u64,
    delay_ms: u64,
) {
    let Some(handle) = app.or_else(cached_app_handle) else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(delay_ms.clamp(14, 120))).await;
        let snapshot = {
            let Ok(map) = surfaces().lock() else {
                return;
            };
            map.get(&surface_id).and_then(|rec| {
                if rec.bounds_seq == expected_seq && rec.visible && rec.navigation_error.is_none() {
                    Some((rec.label.clone(), rec.x, rec.y, rec.width, rec.height))
                } else {
                    None
                }
            })
        };
        if let Some((label, x, y, width, height)) = snapshot {
            if !is_browser_globally_occluded() {
                if let Some(webview) = handle.get_webview(&label) {
                    apply_webview_bounds_coalesced_inner(
                        Some(&handle),
                        &surface_id,
                        &webview,
                        x,
                        y,
                        width.max(1.0),
                        height.max(1.0),
                        Some(expected_seq),
                        false,
                        false,
                        false,
                    );
                }
            }
        }
    });
}

/// Parses CSS `rgb(r, g, b)` or opaque `rgba(r, g, b, a)` (`a >= 0.1`) into `(r, g, b)`.
pub(super) fn parse_css_rgb_color(raw: &str) -> Option<(u8, u8, u8)> {
    let trimmed = raw.trim();
    let inner = trimmed
        .strip_prefix("rgba(")
        .or_else(|| trimmed.strip_prefix("rgb("))?
        .strip_suffix(')')?;
    let parts: Vec<&str> = inner
        .split([',', '/'])
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if parts.len() < 3 {
        return None;
    }
    let r = parts[0].parse::<f64>().ok()?.clamp(0.0, 255.0).round() as u8;
    let g = parts[1].parse::<f64>().ok()?.clamp(0.0, 255.0).round() as u8;
    let b = parts[2].parse::<f64>().ok()?.clamp(0.0, 255.0).round() as u8;
    if let Some(alpha_raw) = parts.get(3) {
        let alpha = alpha_raw.parse::<f64>().ok()?;
        if !alpha.is_finite() || alpha < 0.1 {
            return None;
        }
    }
    Some((r, g, b))
}

/// Samples the loaded page's computed opaque background color and syncs both WebView2's
/// `DefaultBackgroundColor` and the frontend `--browser-page-bg` surface color so live resize
/// edges blend seamlessly on both dark and light websites.
pub(super) fn spawn_sync_surface_page_bg(
    app: tauri::AppHandle,
    surface_id: String,
    webview: tauri::Webview,
) {
    tauri::async_runtime::spawn(async move {
        let expr = r#"(() => {
            const pick = (el) => {
                if (!el) return '';
                const bg = getComputedStyle(el).backgroundColor || '';
                return bg && bg !== 'transparent' && !bg.endsWith(', 0)') && !bg.endsWith('/ 0)') ? bg : '';
            };
            return pick(document.body) || pick(document.documentElement) || '';
        })()"#;
        let Ok(val) = crate::browser_cdp::call_cdp(
            &webview,
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            1200,
        )
        .await
        else {
            return;
        };
        let Some(raw) = val
            .get("result")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
        else {
            return;
        };
        let Some((r, g, b)) = parse_css_rgb_color(raw) else {
            return;
        };
        let hex = format!("#{r:02x}{g:02x}{b:02x}");

        #[cfg(windows)]
        {
            use webview2_com::Microsoft::Web::WebView2::Win32::{
                COREWEBVIEW2_COLOR, ICoreWebView2Controller2,
            };
            use windows::core::Interface;
            let _ = webview.with_webview(move |platform_wv| {
                if let Ok(controller2) = platform_wv.controller().cast::<ICoreWebView2Controller2>()
                {
                    let _ = unsafe {
                        controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                            A: 255,
                            R: r,
                            G: g,
                            B: b,
                        })
                    };
                }
            });
        }

        let updated_view = {
            let Ok(mut map) = surfaces().lock() else {
                return;
            };
            map.get_mut(&surface_id).and_then(|rec| {
                if rec.page_bg_color.as_deref() == Some(hex.as_str()) {
                    return None;
                }
                rec.page_bg_color = Some(hex);
                rec.revision = rec.revision.saturating_add(1);
                Some(surface_view(rec))
            })
        };
        if let Some(view) = updated_view {
            let _ = app.emit("browser:surface-updated", view);
        }
    });
}
