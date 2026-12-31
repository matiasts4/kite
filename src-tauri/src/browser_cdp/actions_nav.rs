#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};
use std::time::{Duration, Instant};

use kite_ctx::browser_recipes::LocatorSpec;
use serde_json::{json, Value};

use crate::browser;
use crate::browser_cdp_dom::{
    build_fused_actionability_and_box_script, parse_actionability_result, parse_key_combo,
};
use crate::browser_policy::{
    self, cancel_pending_approval_if_orphaned, consume_session_approval,
    enqueue_approval_coalesced, ApprovalKind, ApprovalResolution,
};
#[allow(unused_imports)]
use super::*;

// ============================================================================
// Live WebView2 CDP Operations (Snapshot, Emulation, Screenshot, Act, Batch)
// ============================================================================

pub async fn set_viewport_emulation<'a>(
    target: impl Into<CdpTarget<'a>>,
    width: u32,
    height: u32,
    mobile: bool,
) -> Result<(), String> {
    match target.into() {
        CdpTarget::Blood(surface_id) => {
            crate::blood_browser::session::set_blood_viewport_metrics(
                surface_id,
                width.clamp(320, 3840),
                height.clamp(240, 2160),
                None,
            )
            .await
        }
        CdpTarget::WebView2(webview) => call_cdp(
            webview,
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": width.clamp(320, 3840),
                "height": height.clamp(320, 2160),
                "deviceScaleFactor": 0,
                "mobile": mobile,
            }),
            4000,
        )
        .await
        .map(|_| ()),
        CdpTarget::LocalChrome(surface_id) => call_cdp(
            CdpTarget::LocalChrome(surface_id),
            "Emulation.setDeviceMetricsOverride",
            json!({
                "width": width.clamp(320, 3840),
                "height": height.clamp(240, 2160),
                "deviceScaleFactor": 0,
                "mobile": mobile,
            }),
            4000,
        )
        .await
        .map(|_| ()),
    }
}

pub(super) async fn await_policy_approval(
    app: Option<&tauri::AppHandle>,
    kind: ApprovalKind,
    url: &str,
    rule_hint: &str,
    reason: &str,
    surface_id: Option<&str>,
    thread_id: Option<&str>,
    request: &Value,
) -> Result<(), Value> {
    if consume_session_approval(kind, rule_hint) {
        return Ok(());
    }

    let wait_for_approval = request
        .get("waitForApproval")
        .or_else(|| request.get("wait_for_approval"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let effective_app = crate::browser_approval_hub::resolve_gui_app_handle(app);
    let (meta, rx, created_new) =
        enqueue_approval_coalesced(kind, url, rule_hint, reason, surface_id, thread_id);
    if created_new {
        crate::browser_approval_hub::emit_approval_requested(effective_app.as_ref(), &meta);
    }

    if effective_app.is_none() || !wait_for_approval {
        if effective_app.is_none() {
            drop(rx);
            if let Some(removed) = cancel_pending_approval_if_orphaned(&meta.id) {
                crate::browser_approval_hub::emit_approval_resolved(
                    None,
                    &removed.id,
                    None,
                    false,
                    Some(&removed),
                    None,
                );
            }
        }
        return Err(json!({
            "ok": false,
            "requiresApproval": true,
            "decision": "ask",
            "approvalId": meta.id,
            "kind": kind,
            "reason": reason,
            "ruleHint": meta.rule_hint
        }));
    }

    let timeout_ms = request
        .get("approvalTimeoutMs")
        .or_else(|| request.get("approval_timeout_ms"))
        .and_then(Value::as_u64)
        .unwrap_or(120_000)
        .clamp(100, 300_000);

    match tokio::time::timeout(Duration::from_millis(timeout_ms), rx).await {
        Ok(Ok(ApprovalResolution::AllowOnce)) | Ok(Ok(ApprovalResolution::AllowDomain)) => Ok(()),
        Ok(Ok(ApprovalResolution::Deny)) => Err(json!({
            "ok": false,
            "blocked": true,
            "decision": "deny",
            "reason": format!("User denied browser action on {}", meta.rule_hint)
        })),
        Ok(Err(_)) | Err(_) => {
            if let Some(removed) = cancel_pending_approval_if_orphaned(&meta.id) {
                crate::browser_approval_hub::emit_approval_resolved(
                    effective_app.as_ref(),
                    &removed.id,
                    None,
                    true,
                    Some(&removed),
                    None,
                );
            }
            Err(json!({
                "ok": false,
                "requiresApproval": true,
                "timedOut": true,
                "decision": "ask",
                "approvalId": meta.id,
                "reason": reason,
                "ruleHint": meta.rule_hint
            }))
        }
    }
}

pub async fn wait_for_navigation_ready<'a>(
    target: impl Into<CdpTarget<'a>>,
    surface_id: &str,
    target_url: &str,
    wait_until: &str,
    timeout_ms: u64,
) -> bool {
    wait_for_navigation_ready_from(target.into(), surface_id, target_url, wait_until, timeout_ms, None).await
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct NavigationReadinessReport {
    pub ready: bool,
    pub ready_state: String,
    pub in_flight_count: usize,
    pub elapsed_ms: u64,
    pub extended_for_localhost: bool,
}

fn is_loopback_target_url(target_url: &str) -> bool {
    tauri::Url::parse(target_url.trim())
        .ok()
        .and_then(|u| u.host_str().map(browser_policy::is_loopback_host))
        .unwrap_or(false)
}

/// Extends the navigation readiness ceiling for active localhost dev-server compiles
/// (Next.js / Vite / Turbopack first hit) so slow compilations settle instead of
/// bailing prematurely at 10s while requests are still actively in flight.
pub(crate) fn compute_adaptive_nav_deadline_ms(
    base_timeout_ms: u64,
    target_url: &str,
    loading_flag: bool,
    ready_state: &str,
    in_flight_count: usize,
) -> (u64, bool) {
    let base = base_timeout_ms.clamp(200, 30_000);
    let actively_progressing =
        loading_flag || in_flight_count > 0 || ready_state.eq_ignore_ascii_case("loading");
    if is_loopback_target_url(target_url) && base <= 15_000 && actively_progressing {
        let extended = (base.saturating_add(10_000)).min(22_000);
        if extended > base {
            return (extended, true);
        }
    }
    (base, false)
}

pub(crate) async fn wait_for_navigation_ready_from(
    target: CdpTarget<'_>,
    surface_id: &str,
    target_url: &str,
    wait_until: &str,
    timeout_ms: u64,
    prior_state: Option<(u64, String)>,
) -> bool {
    wait_for_navigation_ready_detailed(
        target,
        surface_id,
        target_url,
        wait_until,
        timeout_ms,
        prior_state,
    )
    .await
    .ready
}

pub(crate) async fn wait_for_navigation_ready_detailed<'a>(
    target: impl Into<CdpTarget<'a>>,
    surface_id: &str,
    target_url: &str,
    wait_until: &str,
    timeout_ms: u64,
    prior_state: Option<(u64, String)>,
) -> NavigationReadinessReport {
    let target = target.into();
    let mode = wait_until.trim().to_ascii_lowercase();
    if mode == "none" {
        return NavigationReadinessReport {
            ready: true,
            ready_state: "none".to_string(),
            in_flight_count: 0,
            elapsed_ms: 0,
            extended_for_localhost: false,
        };
    }
    let started = Instant::now();
    let base_timeout = timeout_ms.clamp(200, 30_000);
    let mut current_deadline_ms = base_timeout;
    let mut extended_for_localhost = false;
    let mut last_ready_state = String::new();
    let mut last_in_flight = 0usize;
    let target_is_blank = target_url.trim().eq_ignore_ascii_case("about:blank");
    let nav_state = nav_wait_state(surface_id);
    let mut idle_since: Option<Instant> = None;
    let mut nav_transition_observed = prior_state.is_none();

    loop {
        let deadline = started + Duration::from_millis(current_deadline_ms);
        if Instant::now() >= deadline {
            break;
        }
        if browser::is_agent_takeover_requested(surface_id)
            || browser::surface_navigation_error(surface_id).is_some()
        {
            return NavigationReadinessReport {
                ready: false,
                ready_state: last_ready_state,
                in_flight_count: last_in_flight,
                elapsed_ms: started.elapsed().as_millis() as u64,
                extended_for_localhost,
            };
        }
        // Arm the Notify future BEFORE checking document.readyState so no CDP event is missed.
        let notified = nav_state.notify.notified();
        tokio::pin!(notified);

        let eval = call_cdp(
            target,
            "Runtime.evaluate",
            json!({
                "expression": "JSON.stringify({ ready: document.readyState || '', href: location.href || '' })",
                "returnByValue": true
            }),
            2000,
        )
        .await;
        if browser::surface_navigation_error(surface_id).is_some() {
            return NavigationReadinessReport {
                ready: false,
                ready_state: last_ready_state,
                in_flight_count: last_in_flight,
                elapsed_ms: started.elapsed().as_millis() as u64,
                extended_for_localhost,
            };
        }
        let (loading_flag, cur_load_seq) = browser::surface_loading_state(surface_id)
            .map(|(loading, seq, _)| (loading, seq))
            .unwrap_or((false, 0));
        let in_flight_now = telemetry_map()
            .lock()
            .ok()
            .and_then(|m| m.get(surface_id).map(|st| st.in_flight.len()))
            .unwrap_or(0);
        last_in_flight = in_flight_now;

        let mut waiting_network_idle = false;
        let mut waiting_nav_start = false;
        if let Ok(val) = eval {
            if let Some(raw) = val
                .get("result")
                .and_then(|r| r.get("value"))
                .and_then(Value::as_str)
            {
                if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
                    let ready = parsed
                        .get("ready")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let href = parsed
                        .get("href")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if !ready.is_empty() {
                        last_ready_state = ready.to_string();
                    }
                    if let Some((prev_seq, ref prev_url)) = prior_state {
                        let target_differs = prev_url.trim_end_matches('/') != target_url.trim_end_matches('/');
                        let href_changed = !href.is_empty()
                            && href.trim_end_matches('/') != prev_url.trim_end_matches('/');
                        if loading_flag
                            || cur_load_seq > prev_seq
                            || href_changed
                            || !target_differs
                        {
                            nav_transition_observed = true;
                        } else if started.elapsed() < Duration::from_millis(800) {
                            waiting_nav_start = true;
                        } else {
                            nav_transition_observed = true;
                        }
                    }
                    let url_ready = target_is_blank || (!href.is_empty() && href != "about:blank");
                    if url_ready && nav_transition_observed && !waiting_nav_start {
                        if mode == "domcontentloaded"
                            && (ready == "interactive" || ready == "complete")
                        {
                            return NavigationReadinessReport {
                                ready: true,
                                ready_state: last_ready_state,
                                in_flight_count: in_flight_now,
                                elapsed_ms: started.elapsed().as_millis() as u64,
                                extended_for_localhost,
                            };
                        }
                        let doc_loaded = ready == "complete" && !loading_flag;
                        if doc_loaded && mode != "networkidle" {
                            return NavigationReadinessReport {
                                ready: true,
                                ready_state: last_ready_state,
                                in_flight_count: in_flight_now,
                                elapsed_ms: started.elapsed().as_millis() as u64,
                                extended_for_localhost,
                            };
                        }
                        if doc_loaded && mode == "networkidle" {
                            if in_flight_now == 0 {
                                let start = idle_since.get_or_insert_with(Instant::now);
                                if start.elapsed() >= Duration::from_millis(350) {
                                    return NavigationReadinessReport {
                                        ready: true,
                                        ready_state: last_ready_state,
                                        in_flight_count: 0,
                                        elapsed_ms: started.elapsed().as_millis() as u64,
                                        extended_for_localhost,
                                    };
                                }
                                waiting_network_idle = true;
                            } else {
                                idle_since = None;
                            }
                        }
                    }
                }
            }
        }

        if !extended_for_localhost {
            let (adaptive_ms, did_extend) = compute_adaptive_nav_deadline_ms(
                timeout_ms,
                target_url,
                loading_flag,
                &last_ready_state,
                in_flight_now,
            );
            if did_extend && adaptive_ms > current_deadline_ms {
                current_deadline_ms = adaptive_ms;
                extended_for_localhost = true;
            }
        }

        let effective_deadline = started + Duration::from_millis(current_deadline_ms);
        let remaining = effective_deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        if waiting_nav_start {
            let step = remaining.min(Duration::from_millis(80));
            let _ = tokio::time::timeout(step, notified).await;
        } else if waiting_network_idle {
            let step = remaining.min(Duration::from_millis(120));
            tokio::time::sleep(step).await;
        } else {
            let step = remaining.min(Duration::from_millis(400));
            let _ = tokio::time::timeout(step, notified).await;
        }
    }
    NavigationReadinessReport {
        ready: false,
        ready_state: if last_ready_state.is_empty() {
            "unknown".to_string()
        } else {
            last_ready_state
        },
        in_flight_count: last_in_flight,
        elapsed_ms: started.elapsed().as_millis() as u64,
        extended_for_localhost,
    }
}

pub(super) async fn read_page_meta<'a>(target: impl Into<CdpTarget<'a>>) -> (String, String) {
    let eval = call_cdp(
        target.into(),
        "Runtime.evaluate",
        json!({
            "expression": "JSON.stringify({ url: location.href, title: document.title || '' })",
            "returnByValue": true
        }),
        3000,
    )
    .await;
    if let Ok(val) = eval {
        if let Some(raw) = val
            .get("result")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
        {
            if let Ok(parsed) = serde_json::from_str::<Value>(raw) {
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
                return (url, title);
            }
        }
    }
    (String::new(), String::new())
}

pub(super) async fn resolve_target_box(
    target: CdpTarget<'_>,
    surface_id: &str,
    step: &Value,
    prefix: &str,
) -> Result<(f64, f64, Option<(f64, f64, f64, f64)>), String> {
    resolve_target_box_with_options(target, surface_id, step, prefix, true).await
}

pub(super) async fn resolve_target_box_with_options(
    target: CdpTarget<'_>,
    surface_id: &str,
    step: &Value,
    prefix: &str,
    require_enabled: bool,
) -> Result<(f64, f64, Option<(f64, f64, f64, f64)>), String> {
    let x_key = if prefix.is_empty() { "x".to_string() } else { format!("{prefix}X") };
    let y_key = if prefix.is_empty() { "y".to_string() } else { format!("{prefix}Y") };
    if let (Some(x), Some(y)) = (
        step.get(&x_key).and_then(Value::as_f64),
        step.get(&y_key).and_then(Value::as_f64),
    ) {
        return Ok((x, y, None));
    }

    let ref_key = if prefix.is_empty() { "ref".to_string() } else { format!("{prefix}Ref") };
    let ref_id_key = if prefix.is_empty() { "refId".to_string() } else { format!("{prefix}RefId") };
    let sel_key = if prefix.is_empty() { "selector".to_string() } else { format!("{prefix}Selector") };

    let ref_str = step
        .get(&ref_key)
        .or_else(|| step.get(&ref_id_key))
        .and_then(Value::as_str);
    let locator: Option<LocatorSpec> = if prefix.is_empty() {
        step.get("locator")
            .and_then(|v| serde_json::from_value(v.clone()).ok())
    } else {
        None
    };

    let (backend_node_id, ref_css_fallback, ref_rect) = {
        let map = ax_index_map().lock().unwrap();
        map.get(surface_id)
            .and_then(|idx| resolve_locator_in_index(idx, ref_str, locator.as_ref()))
            .map(|r| (r.backend_dom_node_id, r.css_fallback.clone(), r.rect))
            .unwrap_or((None, None, None))
    };

    let selector = step
        .get(&sel_key)
        .and_then(Value::as_str)
        .map(str::to_string)
        .or(ref_css_fallback)
        .or_else(|| locator.as_ref().and_then(|l| l.css_fallback.clone()));

    let mut deferred_eval_error: Option<String> = None;
    if let Some(ref sel) = selector {
        let expr = build_fused_actionability_and_box_script(sel, require_enabled, true);
        match call_cdp(
            target,
            "Runtime.evaluate",
            json!({ "expression": expr, "returnByValue": true }),
            5000,
        )
        .await
        {
            Ok(res) => {
                let val = res.get("result").and_then(|r| r.get("value")).unwrap_or(&Value::Null);
                let actionability = parse_actionability_result(val);
                if actionability.ok {
                    let rbox = if actionability.width > 0.0 && actionability.height > 0.0 {
                        Some((
                            actionability.x - actionability.width / 2.0,
                            actionability.y - actionability.height / 2.0,
                            actionability.width,
                            actionability.height,
                        ))
                    } else {
                        ref_rect
                    };
                    return Ok((actionability.x, actionability.y, rbox));
                }
                match actionability.reason.as_deref() {
                    Some("obscured_by") => {
                        return Err(format!(
                            "obscured_by: target at ({:.0}, {:.0}) is obscured by {}",
                            actionability.x,
                            actionability.y,
                            actionability.obscured_by.as_deref().unwrap_or("unknown")
                        ));
                    }
                    Some("element_disabled") => {
                        return Err("element_disabled: target element is disabled".to_string());
                    }
                    Some("not_visible") => {
                        return Err("not_visible: target element is not visible".to_string());
                    }
                    _ => {
                        if !should_fallback_after_eval_error(
                            backend_node_id.is_some(),
                            ref_rect.is_some(),
                        ) {
                            return Err(format!("Element not found for selector `{sel}`"));
                        }
                    }
                }
            }
            Err(eval_err) => {
                if !should_fallback_after_eval_error(
                    backend_node_id.is_some(),
                    ref_rect.is_some(),
                ) {
                    return Err(eval_err);
                }
                deferred_eval_error = Some(eval_err);
            }
        }
    }

    if let Some(backend_id) = backend_node_id {
        if let Ok(seq) = call_cdp_sequence_on_sta(
            target,
            vec![
                ("DOM.scrollIntoViewIfNeeded", json!({ "backendNodeId": backend_id })),
                ("DOM.getBoxModel", json!({ "backendNodeId": backend_id })),
            ],
            4500,
        )
        .await
        {
            if let Some(Ok(box_res)) = seq.get(1) {
                if let Some(quad) = box_res
                    .get("model")
                    .and_then(|m| m.get("content"))
                    .and_then(Value::as_array)
                {
                    if quad.len() >= 8 {
                        let x0 = quad[0].as_f64().unwrap_or(0.0);
                        let y0 = quad[1].as_f64().unwrap_or(0.0);
                        let x2 = quad[4].as_f64().unwrap_or(x0);
                        let y2 = quad[5].as_f64().unwrap_or(y0);
                        let w = (x2 - x0).abs();
                        let h = (y2 - y0).abs();
                        return Ok(((x0 + x2) / 2.0, (y0 + y2) / 2.0, Some((x0, y0, w, h))));
                    }
                }
            }
        }
    }

    if let Some((rx, ry, rw, rh)) = ref_rect {
        if rw > 0.0 && rh > 0.0 {
            return Ok((rx + rw / 2.0, ry + rh / 2.0, Some((rx, ry, rw, rh))));
        }
    }

    if let Some(eval_err) = deferred_eval_error {
        return Err(eval_err);
    }

    Err("Target element not resolved: provide `ref`, `selector`, `locator`, or `(x, y)` coordinates.".to_string())
}

pub(crate) fn should_fallback_after_eval_error(
    has_backend_node: bool,
    has_ref_rect: bool,
) -> bool {
    has_backend_node || has_ref_rect
}

pub(super) async fn resolve_center_point(
    target: CdpTarget<'_>,
    surface_id: &str,
    step: &Value,
) -> Result<(f64, f64), String> {
    let (x, y, _) = resolve_target_box(target, surface_id, step, "").await?;
    Ok((x, y))
}

pub(super) async fn dispatch_mouse_click_button(
    target: CdpTarget<'_>,
    x: f64,
    y: f64,
    button: &str,
    click_count: u32,
) -> Result<(), String> {
    let results = call_cdp_sequence_on_sta(
        target,
        vec![
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseMoved", "x": x, "y": y }),
            ),
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mousePressed", "x": x, "y": y, "button": button, "clickCount": click_count }),
            ),
            (
                "Input.dispatchMouseEvent",
                json!({ "type": "mouseReleased", "x": x, "y": y, "button": button, "clickCount": click_count }),
            ),
        ],
        6000,
    )
    .await?;
    for res in results {
        res?;
    }
    Ok(())
}

pub(super) async fn dispatch_mouse_click(target: CdpTarget<'_>, x: f64, y: f64, click_count: u32) -> Result<(), String> {
    dispatch_mouse_click_button(target, x, y, "left", click_count).await
}

pub(super) async fn dispatch_key_press(target: CdpTarget<'_>, key: &str) -> Result<(), String> {
    let combo = parse_key_combo(key);
    call_cdp(
        target,
        "Input.dispatchKeyEvent",
        json!({
            "type": "keyDown",
            "key": combo.key,
            "code": combo.code,
            "windowsVirtualKeyCode": combo.windows_virtual_key_code,
            "modifiers": combo.modifiers
        }),
        5000,
    )
    .await?;
    call_cdp(
        target,
        "Input.dispatchKeyEvent",
        json!({
            "type": "keyUp",
            "key": combo.key,
            "code": combo.code,
            "windowsVirtualKeyCode": combo.windows_virtual_key_code,
            "modifiers": combo.modifiers
        }),
        5000,
    )
    .await?;
    Ok(())
}

