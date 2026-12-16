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

pub(super) async fn enable_external_cdp_domains(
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

pub(super) fn sanitize_picked_element_payload(surface_id: &str, parsed: &Value) -> Value {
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

pub(super) fn is_sensitive_storage_key(key: &str) -> bool {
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

pub(super) fn build_tab_host_facts(surface_id: &str, url: &str) -> Value {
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

pub(super) fn record_tab_visited_origin(surface_id: &str, url: &str) {
    if let Ok(mut map) = telemetry_map().lock() {
        map.entry(surface_id.to_string())
            .or_default()
            .record_visited_origin(url);
    }
}

pub(super) fn record_tab_blocked_origin(surface_id: &str, origin_or_rule: &str) {
    if let Ok(mut map) = telemetry_map().lock() {
        map.entry(surface_id.to_string())
            .or_default()
            .record_blocked_origin(origin_or_rule);
    }
}

pub(super) async fn auto_dismiss_dialog_if_present(webview: &tauri::Webview, surface_id: &str) {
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

