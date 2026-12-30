//! Agentic `kite_browser` action dispatcher for Blood Browser surfaces with full
//! `kite-ctx` AX snapshot compression, semantic delta diffing, recipes, and cost telemetry.

use kite_ctx::browser_cache::{
    canonicalize_route, extract_origin, BrowserReadMode, BrowserSnapshotInput,
    BrowserSnapshotOutcome,
};
use kite_ctx::BrowserCostOpInput;
use serde_json::{json, Value};
use tauri::Emitter;

use crate::browser;
use crate::browser_cdp::{
    ax_index_map, build_ax_tree_fallback_from_dom_rects, build_emulate_media_features,
    build_tab_host_facts, finalize_ax_with_dom_geometry, parse_cdp_ax_tree, redact_storage_entries,
    resolve_locator_in_index,
};
use crate::browser_cdp_dom::{
    CLEAR_WEB_STORAGE_JS, DomInteractiveRect, READ_PERFORMANCE_TIMING_JS, READ_WEB_STORAGE_JS,
    SCAN_INTERACTIVE_GEOMETRY_JS,
};
use crate::browser_policy::{evaluate_js_eval, PolicyDecision};

use super::session::{
    call_surface_cdp, capture_blood_frame, close_blood_surface, open_blood_surface,
    set_blood_viewport_size, sync_blood_page_meta_and_frame,
};

/// Handles `kite_browser(action="open")` when Blood Browser is the active engine.
#[allow(clippy::too_many_arguments)]
pub async fn execute_blood_open(
    app: Option<&tauri::AppHandle>,
    request: &Value,
    url: &str,
    session_id: &str,
    dock_owner_thread_id: Option<&str>,
    creator_thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let ws_id = request
        .get("workspaceId")
        .or_else(|| request.get("workspace_id"))
        .and_then(Value::as_str);
    let isolated = request
        .get("isolated")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let width = request.get("width").and_then(Value::as_u64).unwrap_or(1280) as u32;
    let height = request.get("height").and_then(Value::as_u64).unwrap_or(800) as u32;
    let include_snapshot = request
        .get("includeSnapshot")
        .or_else(|| request.get("include_snapshot"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let explicit_sid = request
        .get("surfaceId")
        .or_else(|| request.get("surface_id"))
        .or_else(|| request.get("tabId"))
        .or_else(|| request.get("tab_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let placement = if let Some(sid) = explicit_sid {
        let nav_req = json!({
            "surfaceId": sid,
            "descriptorId": "browser-main",
            "url": url,
        });
        match browser::navigate_surface(&nav_req) {
            Ok(p) => p,
            Err(_) => {
                let open_req = json!({
                    "surfaceId": sid,
                    "descriptorId": "browser-main",
                    "workspaceId": ws_id,
                    "ownerKind": "agent",
                    "ownerThreadId": dock_owner_thread_id,
                    "creatorThreadId": creator_thread_id,
                    "url": url,
                    "visible": true,
                    "isolated": isolated,
                    "bounds": { "x": 0, "y": 0, "width": width, "height": height },
                });
                match browser::open_surface(&open_req) {
                    Ok(p) => p,
                    Err(err) => return json!({ "ok": false, "error": err }),
                }
            }
        }
    } else {
        let open_req = json!({
            "descriptorId": "browser-main",
            "workspaceId": ws_id,
            "ownerKind": "agent",
            "ownerThreadId": dock_owner_thread_id,
            "creatorThreadId": creator_thread_id,
            "url": url,
            "visible": true,
            "isolated": isolated,
            "bounds": { "x": 0, "y": 0, "width": width, "height": height },
        });
        match browser::open_surface(&open_req) {
            Ok(p) => p,
            Err(err) => return json!({ "ok": false, "error": err }),
        }
    };

    if let Err(err) = open_blood_surface(app, &placement.surface_id, url, width, height).await {
        if let Ok(mut map) = browser::surfaces().lock() {
            map.remove(&placement.surface_id);
        }
        return json!({ "ok": false, "error": err });
    }

    if let Some(handle) = app {
        if let Ok(map) = browser::surfaces().lock() {
            if let Some(rec) = map.get(&placement.surface_id) {
                let _ = handle.emit("browser:surface-updated", browser::surface_view(rec));
            }
        }
    }

    let (live_url, live_title) = read_blood_page_meta(&placement.surface_id).await;
    let effective_url = if live_url.is_empty() {
        url.to_string()
    } else {
        live_url
    };
    let origin = extract_origin(&effective_url);
    let route = canonicalize_route(&effective_url);
    let available_recipes: Vec<Value> = crate::context_monitor::shared_context_engine()
        .ok()
        .and_then(|eng| eng.browser_recipes().list_matching_recipes(&origin, &route).ok())
        .unwrap_or_default()
        .into_iter()
        .map(|r| json!({ "recipeKey": r.recipe_key, "intent": r.intent, "steps": r.step_count }))
        .collect();

    let snapshot = if include_snapshot {
        capture_blood_ax_snapshot(
            &placement.surface_id,
            session_id,
            BrowserReadMode::Auto,
            false,
            agent,
            provider,
            model,
        )
        .await
        .ok()
    } else {
        None
    };

    json!({
        "ok": true,
        "action": "open",
        "engine": "blood",
        "surfaceId": placement.surface_id,
        "url": effective_url,
        "title": live_title,
        "availableRecipes": available_recipes,
        "snapshot": snapshot,
        "hostFacts": build_tab_host_facts(&placement.surface_id, &effective_url),
    })
}

/// Handles surface-scoped `kite_browser` actions (`snapshot`, `act`, `batch`, `screenshot`,
/// `eval`, `storage`, `perf`, `viewport`, `emulate`, `close`) on Blood Browser surfaces.
#[allow(clippy::too_many_arguments)]
pub async fn execute_blood_surface_action(
    app: Option<&tauri::AppHandle>,
    request: &Value,
    action: &str,
    surface_id: &str,
    session_id: &str,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    match action {
        "snapshot" => {
            let mode_raw = request.get("mode").and_then(Value::as_str).unwrap_or("auto");
            let fresh = request.get("fresh").and_then(Value::as_bool).unwrap_or(false);
            match capture_blood_ax_snapshot(
                surface_id,
                session_id,
                BrowserReadMode::from_str_lossy(mode_raw),
                fresh,
                agent,
                provider,
                model,
            )
            .await
            {
                Ok(v) => v,
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "act" => {
            let step = request.get("step").unwrap_or(request);
            match execute_blood_step(surface_id, step).await {
                Ok(detail) => {
                    let _ = sync_blood_page_meta_and_frame(app, surface_id).await;
                    json!({ "ok": true, "action": "act", "engine": "blood", "surfaceId": surface_id, "detail": detail })
                }
                Err(err) => json!({ "ok": false, "engine": "blood", "error": err }),
            }
        }
        "batch" => {
            let steps = request
                .get("steps")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut results = Vec::with_capacity(steps.len());
            for (idx, step) in steps.iter().enumerate() {
                match execute_blood_step(surface_id, step).await {
                    Ok(detail) => results.push(json!({ "step": idx, "ok": true, "detail": detail })),
                    Err(err) => {
                        let _ = sync_blood_page_meta_and_frame(app, surface_id).await;
                        return json!({
                            "ok": false,
                            "action": "batch",
                            "engine": "blood",
                            "surfaceId": surface_id,
                            "failedStep": idx,
                            "error": err,
                            "results": results,
                        });
                    }
                }
            }
            let _ = sync_blood_page_meta_and_frame(app, surface_id).await;
            json!({
                "ok": true,
                "action": "batch",
                "engine": "blood",
                "surfaceId": surface_id,
                "completed": results.len(),
                "results": results,
            })
        }
        "screenshot" => {
            let format = request.get("format").and_then(Value::as_str).unwrap_or("png");
            let quality = request.get("quality").and_then(Value::as_u64).unwrap_or(85) as u8;
            match capture_blood_frame(surface_id, format, quality).await {
                Ok(v) => v,
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "eval" => {
            let Some(expr) = request
                .get("expression")
                .or_else(|| request.get("script"))
                .and_then(Value::as_str)
            else {
                return json!({ "ok": false, "error": "`eval` requires `expression`" });
            };
            let current_url = browser::surface_url_of(surface_id).unwrap_or_default();
            let policy = crate::browser_policy::load_policy_from_disk().unwrap_or_default();
            match evaluate_js_eval(&current_url, &policy) {
                PolicyDecision::Allow => {}
                PolicyDecision::Deny { reason } => {
                    return json!({ "ok": false, "blocked": true, "decision": "deny", "reason": reason });
                }
                PolicyDecision::Ask { reason, .. } | PolicyDecision::PauseForUser { reason, .. } => {
                    return json!({
                        "ok": false,
                        "requiresApproval": true,
                        "decision": "ask",
                        "reason": reason
                    });
                }
            }
            match call_surface_cdp(
                surface_id,
                "Runtime.evaluate",
                json!({ "expression": expr, "returnByValue": true, "awaitPromise": true }),
                8000,
            )
            .await
            {
                Ok(res) => json!({ "ok": true, "action": "eval", "engine": "blood", "surfaceId": surface_id, "result": res }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "storage" => {
            let op = request.get("op").and_then(Value::as_str).unwrap_or("read");
            if op == "clear" {
                let _ = call_surface_cdp(surface_id, "Network.clearBrowserCookies", json!({}), 3000).await;
                let _ = call_surface_cdp(
                    surface_id,
                    "Runtime.evaluate",
                    json!({ "expression": CLEAR_WEB_STORAGE_JS, "returnByValue": true }),
                    3000,
                )
                .await;
                return json!({ "ok": true, "action": "storage", "op": "clear", "engine": "blood" });
            }
            let cookies = call_surface_cdp(surface_id, "Network.getCookies", json!({}), 3000)
                .await
                .unwrap_or_else(|_| json!({ "cookies": [] }));
            let web_storage = call_surface_cdp(
                surface_id,
                "Runtime.evaluate",
                json!({ "expression": READ_WEB_STORAGE_JS, "returnByValue": true }),
                3000,
            )
            .await
            .ok()
            .and_then(|v| v.get("result").and_then(|r| r.get("value")).and_then(Value::as_str).and_then(|s| serde_json::from_str::<Value>(s).ok()))
            .unwrap_or_else(|| json!({}));
            let cookie_slice = cookies
                .get("cookies")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let local_slice = web_storage
                .get("localStorage")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            let session_slice = web_storage
                .get("sessionStorage")
                .and_then(Value::as_array)
                .map(Vec::as_slice)
                .unwrap_or(&[]);
            json!({
                "ok": true,
                "action": "storage",
                "engine": "blood",
                "cookies": redact_storage_entries(cookie_slice),
                "webStorage": {
                    "localStorage": redact_storage_entries(local_slice),
                    "sessionStorage": redact_storage_entries(session_slice),
                },
            })
        }
        "perf" => {
            let _ = call_surface_cdp(surface_id, "Performance.enable", json!({}), 2000).await;
            let metrics = call_surface_cdp(surface_id, "Performance.getMetrics", json!({}), 2500)
                .await
                .unwrap_or_else(|_| json!({}));
            let timing = call_surface_cdp(
                surface_id,
                "Runtime.evaluate",
                json!({ "expression": READ_PERFORMANCE_TIMING_JS, "returnByValue": true }),
                2500,
            )
            .await
            .unwrap_or_else(|_| json!({}));
            json!({ "ok": true, "action": "perf", "engine": "blood", "metrics": metrics, "timing": timing })
        }
        "viewport" => {
            let w = request.get("width").and_then(Value::as_u64).unwrap_or(1280) as u32;
            let h = request.get("height").and_then(Value::as_u64).unwrap_or(800) as u32;
            match set_blood_viewport_size(surface_id, w, h).await {
                Ok(()) => {
                    let _ = sync_blood_page_meta_and_frame(app, surface_id).await;
                    json!({ "ok": true, "action": "viewport", "engine": "blood", "width": w, "height": h })
                }
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "emulate" => {
            let features = build_emulate_media_features(
                request.get("colorScheme").and_then(Value::as_str),
                request.get("reducedMotion").and_then(Value::as_str),
            );
            let _ = call_surface_cdp(
                surface_id,
                "Emulation.setEmulatedMedia",
                json!({ "features": features }),
                3000,
            )
            .await;
            let _ = sync_blood_page_meta_and_frame(app, surface_id).await;
            json!({ "ok": true, "action": "emulate", "engine": "blood" })
        }
        "close" => {
            close_blood_surface(surface_id);
            if let Ok(mut map) = browser::surfaces().lock() {
                map.remove(surface_id);
            }
            json!({ "ok": true, "action": "close", "engine": "blood", "closed": true })
        }
        other => json!({ "ok": false, "error": format!("Unsupported Blood Browser action `{other}`") }),
    }
}

async fn read_blood_page_meta(surface_id: &str) -> (String, String) {
    let Ok(eval) = call_surface_cdp(
        surface_id,
        "Runtime.evaluate",
        json!({
            "expression": "JSON.stringify({ url: location.href || '', title: document.title || '' })",
            "returnByValue": true
        }),
        3000,
    )
    .await
    else {
        return (String::new(), String::new());
    };
    let Some(raw) = eval
        .get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
    else {
        return (String::new(), String::new());
    };
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return (String::new(), String::new());
    };
    (
        val.get("url").and_then(Value::as_str).unwrap_or("").to_string(),
        val.get("title").and_then(Value::as_str).unwrap_or("").to_string(),
    )
}

async fn scan_blood_dom_rects(surface_id: &str) -> Vec<DomInteractiveRect> {
    let Ok(eval) = call_surface_cdp(
        surface_id,
        "Runtime.evaluate",
        json!({ "expression": SCAN_INTERACTIVE_GEOMETRY_JS, "returnByValue": true }),
        4000,
    )
    .await
    else {
        return Vec::new();
    };
    eval.get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|v| v.get("elements").cloned())
        .and_then(|elems| serde_json::from_value::<Vec<DomInteractiveRect>>(elems).ok())
        .unwrap_or_default()
}

/// Captures an AX/DOM snapshot from Blood Browser and compresses it through `kite-ctx`.
pub async fn capture_blood_ax_snapshot(
    surface_id: &str,
    session_id: &str,
    mode: BrowserReadMode,
    fresh: bool,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    let (live_url, title) = read_blood_page_meta(surface_id).await;
    let effective_url = if live_url.is_empty() {
        browser::surface_url_of(surface_id).unwrap_or_default()
    } else {
        live_url
    };
    let origin = extract_origin(&effective_url);
    let dom_rects = scan_blood_dom_rects(surface_id).await;

    let raw_ax = match call_surface_cdp(
        surface_id,
        "Accessibility.getFullAXTree",
        json!({ "depth": 16 }),
        8000,
    )
    .await
    {
        Ok(ax) if ax.get("nodes").and_then(Value::as_array).is_some_and(|n| !n.is_empty()) => ax,
        _ => build_ax_tree_fallback_from_dom_rects(&dom_rects),
    };

    let (parsed_nodes, parsed_index, parsed_text) =
        parse_cdp_ax_tree(&raw_ax, &effective_url, &title, false);
    let (ax_nodes, index, raw_text) = if dom_rects.is_empty() {
        (parsed_nodes, parsed_index, parsed_text)
    } else {
        finalize_ax_with_dom_geometry(parsed_nodes, &parsed_index, &dom_rects)
    };
    let ref_count = index.refs.len();
    let structure_hash = index.structure_hash.clone();

    if let Ok(mut map) = ax_index_map().lock() {
        map.insert(surface_id.to_string(), index);
    }

    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        let input = BrowserSnapshotInput {
            session_id: session_id.to_string(),
            tab_id: surface_id.to_string(),
            url: effective_url.clone(),
            title: (!title.is_empty()).then_some(title.clone()),
            raw_text: raw_text.clone(),
            nodes: Some(ax_nodes),
            mode,
            fresh,
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
        };
        if let Ok(res) = engine
            .browser_cache()
            .ingest_snapshot(&input, &engine.ccr(), &engine.ledger())
        {
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                origin,
                op_kind: "snapshot".to_string(),
                raw_tokens: res.raw_tokens,
                delivered_tokens: res.delivered_tokens,
                is_ax_stub: res.outcome == BrowserSnapshotOutcome::UnchangedStub,
                is_ax_diff: res.outcome == BrowserSnapshotOutcome::SemanticDelta,
                is_chrome_strip: res.outcome == BrowserSnapshotOutcome::ChromeStrippedFull,
                ..Default::default()
            });
            return Ok(json!({
                "ok": true,
                "engine": "blood",
                "surfaceId": surface_id,
                "url": effective_url,
                "title": title,
                "outcome": res.outcome,
                "snapshot": res.text,
                "fullHash": res.full_hash,
                "structureHash": res.structure_hash,
                "chromeHash": res.chrome_hash,
                "ccrHash": res.ccr_hash,
                "rawTokens": res.raw_tokens,
                "deliveredTokens": res.delivered_tokens,
                "tokensSaved": res.tokens_saved,
                "nodeCount": res.node_count,
                "refCount": ref_count,
                "hostFacts": build_tab_host_facts(surface_id, &effective_url),
            }));
        }
    }

    Ok(json!({
        "ok": true,
        "engine": "blood",
        "surfaceId": surface_id,
        "url": effective_url,
        "title": title,
        "outcome": "full",
        "snapshot": raw_text,
        "structureHash": structure_hash,
        "refCount": ref_count,
        "hostFacts": build_tab_host_facts(surface_id, &effective_url),
    }))
}

async fn resolve_blood_step_point(surface_id: &str, step: &Value) -> Result<(f64, f64), String> {
    if let (Some(x), Some(y)) = (step.get("x").and_then(Value::as_f64), step.get("y").and_then(Value::as_f64)) {
        return Ok((x, y));
    }
    if let Some(ref_str) = step.get("ref").and_then(Value::as_str) {
        let index_opt = ax_index_map().lock().ok().and_then(|m| m.get(surface_id).cloned());
        if let Some(index) = index_opt {
            if let Some(item) = resolve_locator_in_index(&index, Some(ref_str), None) {
                if let Some((rx, ry, rw, rh)) = item.rect {
                    return Ok((rx + rw / 2.0, ry + rh / 2.0));
                }
            }
        }
    }
    if let Some(selector) = step.get("selector").and_then(Value::as_str) {
        let sel_json = serde_json::to_string(selector).unwrap_or_else(|_| "\"\"".to_string());
        let expr = format!(
            "(() => {{ const el = document.querySelector({sel_json}); if (!el) return null; el.scrollIntoView({{block:'center',inline:'center'}}); const r = el.getBoundingClientRect(); return {{ x: r.left + r.width / 2, y: r.top + r.height / 2 }}; }})()"
        );
        let eval = call_surface_cdp(
            surface_id,
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            4000,
        )
        .await?;
        if let Some(pt) = eval.get("result").and_then(|r| r.get("value")) {
            if let (Some(x), Some(y)) = (pt.get("x").and_then(Value::as_f64), pt.get("y").and_then(Value::as_f64)) {
                return Ok((x, y));
            }
        }
        return Err(format!("Element not found for selector `{selector}`"));
    }
    Err("Action step requires `ref`, `selector`, or `(x, y)` coordinates".to_string())
}

async fn execute_blood_step(surface_id: &str, step: &Value) -> Result<Value, String> {
    let op = step
        .get("op")
        .or_else(|| step.get("action"))
        .and_then(Value::as_str)
        .unwrap_or("click")
        .trim()
        .to_ascii_lowercase();

    match op.as_str() {
        "click" | "dblclick" => {
            let (x, y) = resolve_blood_step_point(surface_id, step).await?;
            let clicks = if op == "dblclick" { 2 } else { 1 };
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchMouseEvent",
                json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": clicks }),
                4000,
            )
            .await?;
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": clicks }),
                4000,
            )
            .await?;
            Ok(json!({ "op": op, "x": x, "y": y }))
        }
        "hover" => {
            let (x, y) = resolve_blood_step_point(surface_id, step).await?;
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseMoved", "x": x, "y": y, "button": "none" }),
                3000,
            )
            .await?;
            Ok(json!({ "op": "hover", "x": x, "y": y }))
        }
        "fill" | "type" => {
            let text = step.get("value").or_else(|| step.get("text")).and_then(Value::as_str).unwrap_or("");
            if let Ok((x, y)) = resolve_blood_step_point(surface_id, step).await {
                let _ = call_surface_cdp(
                    surface_id,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mousePressed", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                    3000,
                )
                .await;
                let _ = call_surface_cdp(
                    surface_id,
                    "Input.dispatchMouseEvent",
                    json!({ "type": "mouseReleased", "x": x, "y": y, "button": "left", "clickCount": 1 }),
                    3000,
                )
                .await;
            }
            let _ = call_surface_cdp(surface_id, "Input.insertText", json!({ "text": text }), 4000).await?;
            Ok(json!({ "op": op, "chars": text.len() }))
        }
        "press" => {
            let key = step.get("key").or_else(|| step.get("value")).and_then(Value::as_str).unwrap_or("Enter");
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchKeyEvent",
                json!({ "type": "keyDown", "key": key }),
                3000,
            )
            .await?;
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchKeyEvent",
                json!({ "type": "keyUp", "key": key }),
                3000,
            )
            .await?;
            Ok(json!({ "op": "press", "key": key }))
        }
        "scroll" => {
            let dy = step.get("deltaY").or_else(|| step.get("y")).and_then(Value::as_f64).unwrap_or(400.0);
            let _ = call_surface_cdp(
                surface_id,
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseWheel", "x": 100.0, "y": 100.0, "deltaX": 0.0, "deltaY": dy }),
                3000,
            )
            .await?;
            Ok(json!({ "op": "scroll", "deltaY": dy }))
        }
        "wait" => {
            let ms = step.get("ms").or_else(|| step.get("timeoutMs")).and_then(Value::as_u64).unwrap_or(250).min(10_000);
            tokio::time::sleep(std::time::Duration::from_millis(ms)).await;
            Ok(json!({ "op": "wait", "ms": ms }))
        }
        other => Err(format!("Unsupported Blood action step `{other}`")),
    }
}
