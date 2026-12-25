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

pub(super) fn is_resize_reset(step: &Value) -> bool {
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
            browser::set_surface_cdp_viewport_override_active(surface_id, true);
            browser::set_surface_emulated_viewport(app, surface_id, Some((width, height, mobile)));
            Ok(json!({ "op": "resize", "ok": true, "width": width, "height": height, "mobile": mobile }))
        }
        other => Err(format!("Unsupported browser action `{other}`")),
    }
}

pub(super) fn step_to_recipe_action(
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

pub(super) fn route_slug_for_intent(route: &str) -> String {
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

pub(super) fn maybe_mine_implicit_recipe(surface_id: &str, steps: &[BrowserActionStep]) -> Option<String> {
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

pub(super) fn is_recoverable_locator_err(err: &str) -> bool {
    let lower = err.to_ascii_lowercase();
    lower.contains("not found") || lower.contains("not resolved") || lower.contains("boxmodel")
}

