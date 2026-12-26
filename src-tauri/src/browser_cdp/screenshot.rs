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
            max_edge: 1600.0,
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
    let mut viewport_dims: Option<(f64, f64)> = None;
    if !opts.full_resolution && !opts.full_page {
        if let Ok(metrics) = call_cdp(webview, "Page.getLayoutMetrics", json!({}), 2500).await {
            let vp = metrics
                .get("cssLayoutViewport")
                .or_else(|| metrics.get("layoutViewport"));
            if let Some(vp_obj) = vp {
                let vw = vp_obj.get("clientWidth").and_then(Value::as_f64).unwrap_or(0.0);
                let vh = vp_obj.get("clientHeight").and_then(Value::as_f64).unwrap_or(0.0);
                if vw > 0.0 && vh > 0.0 {
                    viewport_dims = Some((vw, vh));
                }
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

    let mut out = json!({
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
    });
    if let (Some((vw, vh)), Some(obj)) = (viewport_dims, out.as_object_mut()) {
        obj.insert("viewportWidth".to_string(), json!(vw.round() as u32));
        obj.insert("viewportHeight".to_string(), json!(vh.round() as u32));
    }
    Ok(out)
}

