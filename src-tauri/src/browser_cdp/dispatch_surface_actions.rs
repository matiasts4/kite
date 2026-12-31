#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::Instant;

use kite_ctx::browser_cache::{
    extract_origin, BrowserReadMode,
};
use kite_ctx::browser_recipes::BrowserActionStep;
use kite_ctx::BrowserCostOpInput;
use serde_json::{json, Value};

use crate::browser;
use crate::browser_cdp_dom::{
    CLEAR_WEB_STORAGE_JS, READ_PERFORMANCE_TIMING_JS,
    READ_WEB_STORAGE_JS, REMOVE_LIVE_AGENT_OVERLAY_JS,
};
use crate::browser_policy::{
    evaluate_js_eval, ApprovalKind, PolicyDecision,
};
#[allow(unused_imports)]
use super::*;

pub(super) async fn execute_surface_browser_action(
    app: Option<&tauri::AppHandle>,
    request: &Value,
    action: &str,
    session_id: &str,
    dock_owner_thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let Some(sid) = resolve_surface_id(request) else {
        return json!({ "ok": false, "error": "surfaceId / tab_id is required (call `open` or `tabs` first)" });
    };
    if action == "save_recipe" {
        let intent = request
            .get("intent")
            .and_then(Value::as_str)
            .unwrap_or("unnamed_flow");
        let route_pattern = request
            .get("routePattern")
            .or_else(|| request.get("route_pattern"))
            .and_then(Value::as_str);
        let steps: Vec<BrowserActionStep> = request
            .get("steps")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
            .unwrap_or_default();
        return save_recipe_for_surface(&sid, intent, route_pattern, steps);
    }

    let is_blood = crate::blood_browser::session::is_blood_surface(&sid);
    let is_chrome = crate::browser_chrome_attach::is_chrome_surface(&sid);
    let webview_opt = if is_blood || is_chrome {
        None
    } else {
        let Some(app_handle) = app else {
            return json!({ "ok": false, "error": "gui_unavailable: Kite Code desktop app must be running" });
        };
        let webview = match browser::webview_for_surface(app_handle, &sid) {
            Some(wv) => wv,
            None => match crate::browser_discard::rehydrate_discarded_surface(app_handle, &sid).await {
                Some(wv) => wv,
                None => {
                    return json!({ "ok": false, "error": format!("browser_not_found: no live webview for `{sid}`") });
                }
            },
        };
        Some(webview)
    };
    let target = match webview_opt.as_ref() {
        Some(wv) => CdpTarget::WebView2(wv),
        None if is_chrome => CdpTarget::LocalChrome(&sid),
        None => CdpTarget::Blood(&sid),
    };
    touch_surface_cdp_activity(&sid);

    // Acquire global CDP concurrency slot and RAII surface wake/re-suspend lease
    // for heavy WebView2 actions. `eval` acquires both AFTER policy approval so
    // waiting on human confirmation never holds a concurrency slot or keeps tabs awake.
    let _cdp_permit = if action != "eval" {
        browser_cdp_concurrency_semaphore().acquire().await.ok()
    } else {
        None
    };
    let _surface_lease = if action != "eval" {
        match (app, webview_opt.as_ref()) {
            (Some(app_handle), Some(wv)) => {
                Some(browser::acquire_surface_cdp_lease(app_handle, &sid, wv))
            }
            _ => None,
        }
    } else {
        None
    };
    // Wake offscreen compositor visibility during input-driven actions on hidden WebView2 tabs
    // so isolated backgrounded renderers never drop or defer CDP Input.dispatchMouseEvent/KeyEvent.
    let _offscreen_input_vis = if matches!(action, "act" | "batch" | "replay")
        && !browser::is_surface_visible(&sid)
    {
        match (app, webview_opt.as_ref()) {
            (Some(app_handle), Some(wv)) => {
                Some(browser::acquire_offscreen_capture_visibility(app_handle, &sid, wv))
            }
            _ => None,
        }
    } else {
        None
    };

    let thread_id = request
        .get("threadId")
        .or_else(|| request.get("thread_id"))
        .and_then(Value::as_str)
        .map(|s| s.strip_prefix("thread:").unwrap_or(s));

    let mut response = match action {
        "snapshot" => {
            let mode_raw = request
                .get("mode")
                .and_then(Value::as_str)
                .unwrap_or("auto");
            let fresh = request.get("fresh").and_then(Value::as_bool).unwrap_or(false);
            let filter_opts = SnapshotFilterOptions::from_request(request);
            match capture_ax_snapshot_with_options(
                target,
                &sid,
                session_id,
                BrowserReadMode::from_str_lossy(mode_raw),
                fresh,
                filter_opts,
                agent,
                provider,
                model,
            )
            .await
            {
                Ok(val) => val,
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "act" => {
            let step = request.get("step").unwrap_or(request);
            let current_url = browser::surface_url_of(&sid).unwrap_or_default();
            let quiet_overlay = request
                .get("quietOverlay")
                .or_else(|| request.get("quiet_overlay"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let op_name = step
                .get("op")
                .or_else(|| step.get("action"))
                .and_then(Value::as_str)
                .unwrap_or("act");
            let banner_label = format_step_overlay_label(&sid, op_name, step);
            let target_summary = resolve_step_target_display_name(&sid, step)
                .or_else(|| step.get("selector").and_then(Value::as_str).map(str::to_string))
                .or_else(|| step.get("ref").and_then(Value::as_str).map(str::to_string))
                .unwrap_or_default();
            let act_started = Instant::now();
            browser::set_browser_surface_agent_state(&sid, true, Some(&banner_label));
            emit_browser_agent_step(
                app,
                &sid,
                0,
                1,
                op_name,
                &banner_label,
                "running",
                0,
                &target_summary,
            );
            if quiet_overlay {
                let _ = call_cdp(
                    target,
                    "Runtime.evaluate",
                    json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                    1500,
                )
                .await;
            }
            let act_res = execute_single_step_with_overlay(
                target,
                &sid,
                step,
                Some(&banner_label),
                quiet_overlay,
                app,
            )
            .await;
            browser::set_browser_surface_agent_state(&sid, false, None);
            emit_browser_agent_step(
                app,
                &sid,
                0,
                1,
                op_name,
                &banner_label,
                if act_res.is_ok() { "done" } else { "error" },
                act_started.elapsed().as_millis() as u64,
                &target_summary,
            );
            match act_res {
                Ok(mut res) => {
                    let origin = extract_origin(&current_url);
                    let mut extract_compressed = false;
                    if res.get("op").and_then(Value::as_str) == Some("extract") {
                        if let Some(val) = res.get("value").cloned() {
                            let (comp_val, ccr_h) = compress_browser_value_payload(
                                val.clone(),
                                "extract",
                                session_id,
                                agent,
                                provider,
                                model,
                                &origin,
                            );
                            extract_compressed = comp_val != val;
                            if let Some(obj) = res.as_object_mut() {
                                obj.insert("value".to_string(), comp_val);
                                if let Some(h) = ccr_h {
                                    obj.insert("ccrHash".to_string(), json!(h));
                                }
                            }
                        }
                    }
                    if !extract_compressed {
                        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                                session_id: session_id.to_string(),
                                thread_id: thread_id.map(str::to_string),
                                agent: agent.to_string(),
                                provider: provider.to_string(),
                                model: model.to_string(),
                                origin,
                                op_kind: "act".to_string(),
                                raw_tokens: 0,
                                delivered_tokens: 0,
                                ..Default::default()
                            });
                        }
                    }
                    json!({
                        "ok": true,
                        "action": "act",
                        "surfaceId": sid,
                        "result": res,
                        "hostFacts": build_tab_host_facts(&sid, &current_url)
                    })
                }
                Err(err) => json!({
                    "ok": false,
                    "action": "act",
                    "surfaceId": sid,
                    "error": err,
                    "hostFacts": build_tab_host_facts(&sid, &current_url)
                }),
            }
        }
        "batch" => {
            let steps = request
                .get("steps")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let include_snap = request
                .get("includeSnapshot")
                .or_else(|| request.get("include_snapshot"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let auto_save_intent = request
                .get("autoSaveIntent")
                .or_else(|| request.get("auto_save_intent"))
                .or_else(|| request.get("intent"))
                .and_then(Value::as_str);
            let quiet_overlay = request
                .get("quietOverlay")
                .or_else(|| request.get("quiet_overlay"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            execute_batch(
                target,
                &sid,
                session_id,
                &steps,
                include_snap,
                auto_save_intent,
                quiet_overlay,
                agent,
                provider,
                model,
                app,
            )
            .await
        }
        "replay" => {
            let intent = request
                .get("intent")
                .and_then(Value::as_str)
                .unwrap_or("");
            let quiet_overlay = request
                .get("quietOverlay")
                .or_else(|| request.get("quiet_overlay"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let params: HashMap<String, String> = request
                .get("params")
                .and_then(Value::as_object)
                .map(|obj| {
                    obj.iter()
                        .filter_map(|(k, v)| v.as_str().map(|s| (k.clone(), s.to_string())))
                        .collect()
                })
                .unwrap_or_default();
            replay_recipe_on_surface(
                target,
                &sid,
                session_id,
                intent,
                &params,
                quiet_overlay,
                agent,
                provider,
                model,
                app,
            )
            .await
        }
        "screenshot" => {
            let fmt = request
                .get("format")
                .and_then(Value::as_str)
                .unwrap_or("jpeg");
            let quality = request.get("quality").and_then(Value::as_u64).unwrap_or(84) as u8;
            let full_page = request
                .get("fullPage")
                .or_else(|| request.get("full_page"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let dedup = request.get("dedup").and_then(Value::as_bool).unwrap_or(true);
            let annotate = request.get("annotate").and_then(Value::as_bool).unwrap_or(false);
            let max_edge = request
                .get("maxEdge")
                .or_else(|| request.get("max_edge"))
                .and_then(Value::as_f64)
                .unwrap_or(1600.0);
            let full_resolution = request
                .get("fullResolution")
                .or_else(|| request.get("full_resolution"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let hide_agent_overlay = !request
                .get("preserveOverlay")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            match capture_screenshot_with_options(
                target,
                &sid,
                session_id,
                ScreenshotOptions {
                    format: fmt,
                    quality,
                    full_page,
                    dedup,
                    annotate,
                    max_edge,
                    full_resolution,
                    record_cost: true,
                    hide_agent_overlay,
                    agent,
                    provider,
                    model,
                },
            )
            .await
            {
                Ok(val) => val,
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "eval" => {
            let Some(script) = request
                .get("script")
                .or_else(|| request.get("expression"))
                .and_then(Value::as_str)
            else {
                return json!({ "ok": false, "error": "`eval` requires `script`" });
            };
            let url = browser::surface_url_of(&sid).unwrap_or_default();
            let policy = cached_browser_policy();
            match evaluate_js_eval(&url, &policy) {
                PolicyDecision::Allow => {}
                PolicyDecision::Deny { reason } => {
                    record_tab_blocked_origin(&sid, &url);
                    return json!({ "ok": false, "blocked": true, "decision": "deny", "reason": reason });
                }
                PolicyDecision::Ask { reason, rule_hint } => {
                    if let Err(err_json) = await_policy_approval(
                        app,
                        ApprovalKind::JsEval,
                        &url,
                        &rule_hint,
                        &reason,
                        Some(&sid),
                        dock_owner_thread_id.as_deref(),
                        request,
                    )
                    .await
                    {
                        record_tab_blocked_origin(&sid, &rule_hint);
                        return err_json;
                    }
                }
                PolicyDecision::PauseForUser { kind, reason } => {
                    return json!({
                        "ok": false,
                        "pausedForUser": true,
                        "sensitiveKind": kind,
                        "reason": reason
                    });
                }
            }
            let _cdp_permit = browser_cdp_concurrency_semaphore().acquire().await.ok();
            let _surface_lease = match (app, webview_opt.as_ref()) {
                (Some(app_handle), Some(wv)) => {
                    Some(browser::acquire_surface_cdp_lease(app_handle, &sid, wv))
                }
                _ => None,
            };
            match call_cdp(
                target,
                "Runtime.evaluate",
                json!({ "expression": script, "returnByValue": true, "awaitPromise": true }),
                DEFAULT_CDP_TIMEOUT_MS,
            )
            .await
            {
                Ok(res) => {
                    let val = res
                        .get("result")
                        .and_then(|r| r.get("value"))
                        .cloned()
                        .unwrap_or(Value::Null);
                    let origin = extract_origin(&url);
                    let (comp_val, ccr_hash) = compress_browser_value_payload(
                        val,
                        "eval",
                        session_id,
                        agent,
                        provider,
                        model,
                        &origin,
                    );
                    let mut resp = json!({
                        "ok": true,
                        "action": "eval",
                        "surfaceId": sid,
                        "value": comp_val,
                        "hostFacts": build_tab_host_facts(&sid, &url)
                    });
                    if let (Some(h), Some(obj)) = (ccr_hash, resp.as_object_mut()) {
                        obj.insert("ccrHash".to_string(), json!(h));
                    }
                    resp
                }
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "emulate" => {
            let reset = request
                .get("reset")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let color_scheme = request
                .get("colorScheme")
                .or_else(|| request.get("color_scheme"))
                .and_then(Value::as_str);
            let reduced_motion = request
                .get("reducedMotion")
                .or_else(|| request.get("reduced_motion"))
                .and_then(Value::as_str);
            let offline = request.get("offline").and_then(Value::as_bool);
            let latency_ms = request
                .get("latencyMs")
                .or_else(|| request.get("latency_ms"))
                .and_then(Value::as_f64);
            let download_kbps = request
                .get("downloadKbps")
                .or_else(|| request.get("download_kbps"))
                .and_then(Value::as_f64);
            let upload_kbps = request
                .get("uploadKbps")
                .or_else(|| request.get("upload_kbps"))
                .and_then(Value::as_f64);

            let mut applied = Vec::new();
            if reset {
                let _ = call_cdp(
                    target,
                    "Emulation.setEmulatedMedia",
                    json!({ "media": "", "features": [] }),
                    2500,
                )
                .await;
                let _ = call_cdp(
                    target,
                    "Network.emulateNetworkConditions",
                    json!({
                        "offline": false,
                        "latency": 0,
                        "downloadThroughput": -1,
                        "uploadThroughput": -1
                    }),
                    2500,
                )
                .await;
                applied.push("reset");
            } else {
                let features = build_emulate_media_features(color_scheme, reduced_motion);
                if !features.is_empty() {
                    if let Err(err) = call_cdp(
                        target,
                        "Emulation.setEmulatedMedia",
                        json!({ "features": features }),
                        2500,
                    )
                    .await
                    {
                        return json!({ "ok": false, "error": err });
                    }
                    applied.push("media");
                }
                if offline.is_some()
                    || latency_ms.is_some()
                    || download_kbps.is_some()
                    || upload_kbps.is_some()
                {
                    let dl_bps = download_kbps
                        .map(|kbps| (kbps.max(0.0) * 1024.0) / 8.0)
                        .unwrap_or(-1.0);
                    let ul_bps = upload_kbps
                        .map(|kbps| (kbps.max(0.0) * 1024.0) / 8.0)
                        .unwrap_or(-1.0);
                    if let Err(err) = call_cdp(
                        target,
                        "Network.emulateNetworkConditions",
                        json!({
                            "offline": offline.unwrap_or(false),
                            "latency": latency_ms.unwrap_or(0.0).max(0.0),
                            "downloadThroughput": dl_bps,
                            "uploadThroughput": ul_bps
                        }),
                        2500,
                    )
                    .await
                    {
                        return json!({ "ok": false, "error": err });
                    }
                    applied.push("network");
                }
            }
            let url = browser::surface_url_of(&sid).unwrap_or_default();
            json!({
                "ok": true,
                "action": "emulate",
                "surfaceId": sid,
                "applied": applied,
                "colorScheme": color_scheme,
                "reducedMotion": reduced_motion,
                "offline": offline,
                "latencyMs": latency_ms,
                "hostFacts": build_tab_host_facts(&sid, &url)
            })
        }
        "storage" => {
            let op = request
                .get("op")
                .and_then(Value::as_str)
                .unwrap_or("get")
                .to_ascii_lowercase();
            let kind = request
                .get("kind")
                .and_then(Value::as_str)
                .unwrap_or("all")
                .to_ascii_lowercase();
            let url = browser::surface_url_of(&sid).unwrap_or_default();
            if op == "clear" {
                let clear_cookies = matches!(kind.as_str(), "all" | "cookies");
                let clear_web = matches!(kind.as_str(), "all" | "local" | "session");
                if clear_cookies {
                    let _ = call_cdp(target, "Network.clearBrowserCookies", json!({}), 3000).await;
                }
                if clear_web {
                    let expr = match kind.as_str() {
                        "local" => "(() => { try { localStorage.clear(); } catch {} return true; })()",
                        "session" => "(() => { try { sessionStorage.clear(); } catch {} return true; })()",
                        _ => CLEAR_WEB_STORAGE_JS,
                    };
                    let _ = call_cdp(
                        target,
                        "Runtime.evaluate",
                        json!({ "expression": expr, "returnByValue": true }),
                        2500,
                    )
                    .await;
                }
                json!({
                    "ok": true,
                    "action": "storage",
                    "op": "clear",
                    "kind": kind,
                    "surfaceId": sid,
                    "cleared": true,
                    "hostFacts": build_tab_host_facts(&sid, &url)
                })
            } else {
                let cookies_list = if matches!(kind.as_str(), "all" | "cookies") {
                    call_cdp(target, "Network.getCookies", json!({}), 3000)
                        .await
                        .ok()
                        .and_then(|v| v.get("cookies").and_then(Value::as_array).cloned())
                        .unwrap_or_default()
                        .into_iter()
                        .take(50)
                        .map(|c| {
                            let name = c.get("name").and_then(Value::as_str).unwrap_or("");
                            json!({
                                "name": name,
                                "domain": c.get("domain").and_then(Value::as_str).unwrap_or(""),
                                "path": c.get("path").and_then(Value::as_str).unwrap_or("/"),
                                "httpOnly": c.get("httpOnly").and_then(Value::as_bool).unwrap_or(false),
                                "secure": c.get("secure").and_then(Value::as_bool).unwrap_or(false),
                                "value": "[REDACTED]"
                            })
                        })
                        .collect::<Vec<_>>()
                } else {
                    Vec::new()
                };
                let web_parsed = if matches!(kind.as_str(), "all" | "local" | "session") {
                    call_cdp(
                        target,
                        "Runtime.evaluate",
                        json!({ "expression": READ_WEB_STORAGE_JS, "returnByValue": true }),
                        2500,
                    )
                    .await
                    .ok()
                    .and_then(|v| {
                        v.get("result")
                            .and_then(|r| r.get("value"))
                            .and_then(Value::as_str)
                            .and_then(|s| serde_json::from_str::<Value>(s).ok())
                    })
                    .unwrap_or_else(|| json!({}))
                } else {
                    json!({})
                };
                let local_entries = if matches!(kind.as_str(), "all" | "local") {
                    redact_storage_entries(
                        web_parsed
                            .get("localStorage")
                            .and_then(Value::as_array)
                            .map(Vec::as_slice)
                            .unwrap_or(&[]),
                    )
                } else {
                    Vec::new()
                };
                let session_entries = if matches!(kind.as_str(), "all" | "session") {
                    redact_storage_entries(
                        web_parsed
                            .get("sessionStorage")
                            .and_then(Value::as_array)
                            .map(Vec::as_slice)
                            .unwrap_or(&[]),
                    )
                } else {
                    Vec::new()
                };
                json!({
                    "ok": true,
                    "action": "storage",
                    "op": "get",
                    "kind": kind,
                    "surfaceId": sid,
                    "origin": web_parsed.get("origin").and_then(Value::as_str).unwrap_or(""),
                    "cookies": cookies_list,
                    "localStorage": local_entries,
                    "sessionStorage": session_entries,
                    "hostFacts": build_tab_host_facts(&sid, &url)
                })
            }
        }
        "metrics" => {
            let _ = call_cdp(target, "Performance.enable", json!({}), 2000).await;
            let perf_raw = call_cdp(target, "Performance.getMetrics", json!({}), 2500)
                .await
                .unwrap_or_else(|_| json!({}));
            let mut metric_map = HashMap::<String, f64>::new();
            if let Some(arr) = perf_raw.get("metrics").and_then(Value::as_array) {
                for item in arr {
                    if let (Some(name), Some(val)) = (
                        item.get("name").and_then(Value::as_str),
                        item.get("value").and_then(Value::as_f64),
                    ) {
                        metric_map.insert(name.to_string(), val);
                    }
                }
            }
            let timing = call_cdp(
                target,
                "Runtime.evaluate",
                json!({ "expression": READ_PERFORMANCE_TIMING_JS, "returnByValue": true }),
                2500,
            )
            .await
            .ok()
            .and_then(|v| {
                v.get("result")
                    .and_then(|r| r.get("value"))
                    .and_then(Value::as_str)
                    .and_then(|s| serde_json::from_str::<Value>(s).ok())
            })
            .unwrap_or_else(|| json!({}));
            let url = browser::surface_url_of(&sid).unwrap_or_default();
            let js_heap_used_mb = metric_map
                .get("JSHeapUsedSize")
                .map(|b| ((*b / (1024.0 * 1024.0)) * 100.0).round() / 100.0);
            let js_heap_total_mb = metric_map
                .get("JSHeapTotalSize")
                .map(|b| ((*b / (1024.0 * 1024.0)) * 100.0).round() / 100.0);
            let script_duration_ms = metric_map
                .get("ScriptDuration")
                .map(|s| (*s * 1000.0).round());
            json!({
                "ok": true,
                "action": "metrics",
                "surfaceId": sid,
                "metrics": {
                    "domNodes": timing.get("domNodes").and_then(Value::as_u64).or_else(|| metric_map.get("Nodes").map(|v| *v as u64)),
                    "jsHeapUsedMB": js_heap_used_mb,
                    "jsHeapTotalMB": js_heap_total_mb,
                    "layoutCount": metric_map.get("LayoutCount").map(|v| *v as u64),
                    "recalcStyleCount": metric_map.get("RecalcStyleCount").map(|v| *v as u64),
                    "scriptDurationMs": script_duration_ms,
                    "ttfbMs": timing.get("ttfbMs").cloned().unwrap_or(Value::Null),
                    "fcpMs": timing.get("fcpMs").cloned().unwrap_or(Value::Null),
                    "lcpMs": timing.get("lcpMs").cloned().unwrap_or(Value::Null),
                    "domContentLoadedMs": timing.get("domContentLoadedMs").cloned().unwrap_or(Value::Null),
                    "loadEventMs": timing.get("loadEventMs").cloned().unwrap_or(Value::Null),
                },
                "hostFacts": build_tab_host_facts(&sid, &url)
            })
        }
        _ => json!({ "ok": false, "error": format!("Unsupported action `{action}`") }),
    };

    schedule_idle_cdp_detach(app, &sid);
    if is_chrome {
        if let Some(obj) = response.as_object_mut() {
            obj.entry("engine".to_string()).or_insert_with(|| json!("local_chrome"));
        }
    }
    if is_blood {
        if matches!(action, "act" | "batch" | "replay" | "emulate") {
            crate::blood_browser::session::notify_blood_surface_mutated(app, &sid);
        }
        if let Some(obj) = response.as_object_mut() {
            obj.entry("engine".to_string()).or_insert_with(|| json!("blood"));
        }
    }
    response
}
