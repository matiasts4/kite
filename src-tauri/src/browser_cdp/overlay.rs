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
    let tracked_in_set = auto_emulated_surfaces()
        .lock()
        .ok()
        .is_some_and(|mut set| set.remove(surface_id));
    let dirty_without_explicit = browser::surface_needs_auto_viewport_clear(surface_id);
    if tracked_in_set || dirty_without_explicit {
        let _ = call_cdp(
            webview,
            "Emulation.clearDeviceMetricsOverride",
            json!({}),
            2500,
        )
        .await;
        browser::set_surface_cdp_viewport_override_active(surface_id, false);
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
    browser::set_surface_cdp_viewport_override_active(surface_id, false);
    browser::set_surface_emulated_viewport(app, surface_id, None);
}

pub(super) async fn ensure_live_overlay_navigation_persistence(webview: &tauri::Webview, surface_id: &str) {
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

pub(super) async fn set_agent_shield_passthrough(webview: &tauri::Webview, enabled: bool) {
    let expr = build_live_agent_shield_passthrough_script(enabled);
    let _ = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({ "expression": expr }),
        1200,
    )
    .await;
}

pub(super) async fn with_agent_shield_passthrough<F, T>(webview: &tauri::Webview, fut: F) -> Result<T, String>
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

pub(super) fn resolve_step_target_display_name(surface_id: &str, step: &Value) -> Option<String> {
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

pub(super) fn format_step_overlay_label(surface_id: &str, op: &str, step: &Value) -> String {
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

pub(super) async fn animate_agent_cursor_for_step(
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
        tokio::time::sleep(Duration::from_millis(35)).await;
    }
}

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub(super) fn truncate_chars(s: &str, max_chars: usize) -> String {
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max_chars).collect();
    out.push('…');
    out
}

pub(super) fn sha256_short(data: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(data.as_bytes());
    let digest = hasher.finalize();
    format!("{:x}", digest).chars().take(16).collect()
}

