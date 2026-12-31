#[allow(unused_imports)]
use std::collections::{HashMap, HashSet, VecDeque};

use kite_ctx::browser_cache::{
    canonicalize_route, extract_origin, BrowserReadMode,
};
use serde_json::{json, Value};

use crate::browser;
use crate::browser_cdp_dom::REMOVE_LIVE_AGENT_OVERLAY_JS;
use crate::browser_discovery::{self, DiscoveredServer};
use crate::browser_policy::{
    self, evaluate_navigation_url, ApprovalKind, PolicyDecision,
};
#[allow(unused_imports)]
use super::*;

/// Normalizes agent-supplied browser URLs before policy & navigation checks.
/// Adds `http://` for scheme-less loopback hosts (`localhost:3000`, `127.0.0.1:5173`, `[::1]:8080`)
/// and `https://` for valid domain hosts while rejecting dangerous schemes, userinfo, and control chars.
pub(crate) fn normalize_agent_open_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control() || c.is_whitespace()) {
        return Err("Invalid URL: empty or contains whitespace/control characters".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return Ok(trimmed.to_string());
    }
    // Reject explicit non-http(s) schemes (javascript:, data:, file:, ftp:, chrome:, about:, etc.).
    if let Some(colon_idx) = trimmed.find(':') {
        let before_colon = &trimmed[..colon_idx];
        let after_colon = &trimmed[colon_idx + 1..];
        let is_port_suffix = !after_colon.is_empty()
            && after_colon
                .split(['/', '?', '#'])
                .next()
                .is_some_and(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()));
        let is_bracketed_ipv6 = trimmed.starts_with('[');
        if !is_port_suffix && !is_bracketed_ipv6 && !before_colon.contains('/') {
            return Err(format!("Unsupported URL scheme `{before_colon}:`"));
        }
    }
    let authority = trimmed.split(['/', '?', '#']).next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("Invalid URL authority".to_string());
    }
    let host = if let Some(inner) = authority.strip_prefix('[') {
        inner.split(']').next().unwrap_or("").to_ascii_lowercase()
    } else {
        authority.split(':').next().unwrap_or("").to_ascii_lowercase()
    };
    if host.is_empty() {
        return Err("Invalid URL host".to_string());
    }
    if browser_policy::is_loopback_host(&host) {
        return Ok(format!("http://{trimmed}"));
    }
    if host.contains('.') && !host.starts_with('.') && !host.ends_with('.') {
        return Ok(format!("https://{trimmed}"));
    }
    Err(format!("Invalid URL `{trimmed}`: include http:// or https://"))
}

/// Unified high-level dispatcher shared by `kite_browser` MCP, `kite browser` CLI,
/// `dispatch_wire` GUI handler, and Tauri IPC commands.
pub async fn execute_browser_action(app: Option<&tauri::AppHandle>, request: &Value) -> Value {
    let action = request
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let session_id = request
        .get("sessionId")
        .or_else(|| request.get("session_id"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    let thread_id = request
        .get("threadId")
        .or_else(|| request.get("thread_id"))
        .and_then(Value::as_str)
        .map(|s| s.strip_prefix("thread:").unwrap_or(s));
    let creator_thread_id = thread_id.map(str::trim).filter(|s| !s.is_empty());
    let dock_owner_thread_id = creator_thread_id.map(crate::persist::resolve_dock_owner_thread_id);
    let agent = request
        .get("agent")
        .and_then(Value::as_str)
        .unwrap_or("browser-agent");
    let provider = request
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("local");
    let model = request
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("webview2-cdp");

    if crate::blood_browser::is_browser_disabled()
        && !matches!(action.as_str(), "discover" | "tabs" | "cost" | "recipes")
    {
        return json!({
            "ok": false,
            "error": "browser_disabled: embedded browser is disabled in Settings -> Browser."
        });
    }

    match action.as_str() {
        "discover" => {
            let extra_ports: Vec<u16> = request
                .get("ports")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_u64().map(|p| p as u16))
                        .collect()
                })
                .unwrap_or_default();
            let snippets: Vec<String> = request
                .get("terminalSnippets")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            let open_urls = browser::all_open_surface_urls();
            let servers: Vec<DiscoveredServer> = tokio::task::spawn_blocking(move || {
                browser_discovery::discover_local_servers(&extra_ports, &snippets, &open_urls)
            })
            .await
            .unwrap_or_default();
            let engine_opt = crate::context_monitor::shared_context_engine().ok();
            let enriched_servers: Vec<Value> = servers
                .into_iter()
                .map(|srv| {
                    let origin = extract_origin(&srv.url);
                    let mut obj = serde_json::to_value(&srv).unwrap_or_else(|_| json!({}));
                    if let (Some(map), Some(eng)) = (obj.as_object_mut(), engine_opt.as_deref()) {
                        let known_routes = read_origin_atlas(eng, &origin)
                            .and_then(|v| v.get("routes").cloned())
                            .unwrap_or_else(|| json!([]));
                        let recipe_count = eng
                            .browser_recipes()
                            .list_for_origin(&origin)
                            .map(|r| r.len())
                            .unwrap_or(0);
                        map.insert("knownRoutes".to_string(), known_routes);
                        map.insert("recipeCount".to_string(), json!(recipe_count));
                    }
                    obj
                })
                .collect();
            let tabs = browser::list_surface_views(
                request
                    .get("workspaceId")
                    .or_else(|| request.get("workspace_id"))
                    .and_then(Value::as_str),
            );
            json!({
                "ok": true,
                "action": "discover",
                "servers": enriched_servers,
                "openTabs": tabs
            })
        }
        "tabs" => {
            let ws = request
                .get("workspaceId")
                .or_else(|| request.get("workspace_id"))
                .and_then(Value::as_str);
            json!({
                "ok": true,
                "action": "tabs",
                "tabs": browser::list_surface_views(ws)
            })
        }
        "takeover" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            match browser::request_agent_takeover(&sid, app) {
                Ok(view) => json!({ "ok": true, "action": "takeover", "surface": view }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "resume" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            match browser::resume_agent_control(&sid, dock_owner_thread_id.as_deref(), app) {
                Ok(view) => json!({ "ok": true, "action": "resume", "surface": view }),
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "open" => {
            let Some(raw_url) = request.get("url").and_then(Value::as_str) else {
                return json!({ "ok": false, "error": "`open` requires `url`" });
            };
            let normalized_url = match normalize_agent_open_url(raw_url) {
                Ok(u) => u,
                Err(reason) => return json!({ "ok": false, "error": reason }),
            };
            let url = normalized_url.as_str();
            let policy = cached_browser_policy();
            let discovered_ports = discovered_local_ports_for_url(url).await;
            match evaluate_navigation_url(url, &policy, &discovered_ports) {
                PolicyDecision::Allow => {}
                PolicyDecision::Deny { reason } => {
                    if let Some(sid) = explicit_surface_id(request) {
                        record_tab_blocked_origin(&sid, url);
                    }
                    return json!({ "ok": false, "blocked": true, "decision": "deny", "reason": reason });
                }
                PolicyDecision::Ask { reason, rule_hint } => {
                    let req_sid = explicit_surface_id(request);
                    if let Err(err_json) = await_policy_approval(
                        app,
                        ApprovalKind::Navigation,
                        url,
                        &rule_hint,
                        &reason,
                        req_sid.as_deref(),
                        dock_owner_thread_id.as_deref(),
                        request,
                    )
                    .await
                    {
                        if let Some(ref sid) = req_sid {
                            record_tab_blocked_origin(sid, &rule_hint);
                        }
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

            let ws_id = request
                .get("workspaceId")
                .or_else(|| request.get("workspace_id"))
                .and_then(Value::as_str);
            let isolated = request
                .get("isolated")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let background = request
                .get("background")
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let new_tab = request
                .get("newTab")
                .or_else(|| request.get("new_tab"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let requested_sid = explicit_surface_id(request);
            let candidate_reuse_sid = if requested_sid.is_none() && !new_tab {
                browser::find_reusable_thread_surface_id_for_open(
                    ws_id,
                    dock_owner_thread_id.as_deref(),
                    creator_thread_id,
                    !background,
                    isolated,
                )
            } else {
                None
            };
            let wait_until = request
                .get("waitUntil")
                .or_else(|| request.get("wait_until"))
                .and_then(Value::as_str)
                .unwrap_or("load");
            let wait_timeout_ms = request
                .get("timeoutMs")
                .or_else(|| request.get("timeout_ms"))
                .and_then(Value::as_u64)
                .unwrap_or(DEFAULT_CDP_TIMEOUT_MS);
            let include_snapshot = request
                .get("includeSnapshot")
                .or_else(|| request.get("include_snapshot"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let quiet_overlay = request
                .get("quietOverlay")
                .or_else(|| request.get("quiet_overlay"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

            let prior_nav_state = requested_sid
                .as_deref()
                .or(candidate_reuse_sid.as_deref())
                .and_then(|sid| {
                    browser::surface_loading_state(sid).map(|(_, seq, prev_url)| (seq, prev_url))
                });

            let requested_is_blood = requested_sid
                .as_deref()
                .is_some_and(crate::blood_browser::session::is_blood_surface);
            // Blood Browser default is retired; never auto-bootstrap Blood on normal agent `open`.
            let try_blood = requested_is_blood;

            let requested_is_chrome = requested_sid
                .as_deref()
                .is_some_and(crate::browser_chrome_attach::is_chrome_surface);
            if requested_is_chrome
                || (!isolated
                    && !requested_is_blood
                    && crate::browser_chrome_attach::should_agents_use_local_chrome())
            {
                if let Some(resp) = crate::browser_chrome_attach::try_execute_local_chrome_open(
                    app,
                    url,
                    requested_sid.as_deref(),
                    dock_owner_thread_id.as_deref(),
                    new_tab,
                    background,
                    wait_until,
                    wait_timeout_ms,
                    include_snapshot,
                    request,
                    &policy,
                    session_id,
                    agent,
                    provider,
                    model,
                )
                .await
                {
                    return resp;
                }
            }

            let _cdp_permit = browser_cdp_concurrency_semaphore().acquire().await.ok();
            let mut blood_fallback_reason: Option<String> = None;

            if try_blood {
                let reuse_blood_sid = if requested_is_blood {
                    requested_sid.clone()
                } else {
                    candidate_reuse_sid
                        .as_deref()
                        .filter(|sid| crate::blood_browser::session::is_blood_surface(sid))
                        .map(str::to_string)
                };
                let w = request
                    .get("width")
                    .and_then(Value::as_u64)
                    .unwrap_or(DEFAULT_EMULATED_WIDTH as u64) as u32;
                let h = request
                    .get("height")
                    .and_then(Value::as_u64)
                    .unwrap_or(DEFAULT_EMULATED_HEIGHT as u64) as u32;
                match crate::blood_browser::session::open_or_navigate_blood_agent_surface(
                    app,
                    reuse_blood_sid.as_deref(),
                    requested_sid.as_deref(),
                    url,
                    ws_id,
                    dock_owner_thread_id.as_deref(),
                    creator_thread_id,
                    !background,
                    isolated,
                    w,
                    h,
                )
                .await
                {
                    Ok((placement, actually_revealed, reused_existing)) => {
                        let target = CdpTarget::Blood(&placement.surface_id);
                        let _ = ensure_telemetry_attached(&placement.surface_id, target).await;
                        if request.get("width").is_some() || request.get("height").is_some() {
                            let mobile = request
                                .get("mobile")
                                .and_then(Value::as_bool)
                                .unwrap_or(w <= 500);
                            browser::set_surface_emulated_viewport(
                                app,
                                &placement.surface_id,
                                Some((w, h, mobile)),
                            );
                        }
                        let readiness = wait_for_navigation_ready_detailed(
                            target,
                            &placement.surface_id,
                            url,
                            wait_until,
                            wait_timeout_ms,
                            prior_nav_state.clone(),
                        )
                        .await;
                        let navigated_ready = readiness.ready;
                        if quiet_overlay {
                            let _ = call_cdp(
                                target,
                                "Runtime.evaluate",
                                json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                                1500,
                            )
                            .await;
                        } else if !background
                            && actually_revealed
                            && !browser::is_agent_takeover_requested(&placement.surface_id)
                        {
                            ensure_live_agent_lock_overlay_for_webview(
                                target,
                                &placement.surface_id,
                                None,
                            )
                            .await;
                        }
                        let (live_url, live_title) = read_page_meta(target).await;
                        if !live_title.trim().is_empty() {
                            browser::update_surface_title(&placement.surface_id, &live_title);
                        }
                        if !browser::is_agent_takeover_requested(&placement.surface_id) {
                            browser::set_browser_surface_agent_state(
                                &placement.surface_id,
                                false,
                                None,
                            );
                        }
                        let effective_url = if live_url.is_empty() {
                            placement.url.clone()
                        } else {
                            live_url
                        };
                        let origin = extract_origin(&effective_url);
                        let route = canonicalize_route(&effective_url);
                        let engine_opt = crate::context_monitor::shared_context_engine().ok();
                        let available_recipes = engine_opt
                            .as_ref()
                            .and_then(|engine| {
                                engine
                                    .browser_recipes()
                                    .list_matching_recipes(&origin, &route)
                                    .ok()
                            })
                            .unwrap_or_default();
                        let origin_atlas = engine_opt
                            .as_deref()
                            .and_then(|engine| read_origin_atlas(engine, &origin));
                        let snapshot = if include_snapshot {
                            let mode_raw = request
                                .get("mode")
                                .and_then(Value::as_str)
                                .unwrap_or("auto");
                            let filter_opts = SnapshotFilterOptions::from_request(request);
                            strip_nested_host_facts(
                                capture_ax_snapshot_with_options(
                                    target,
                                    &placement.surface_id,
                                    session_id,
                                    BrowserReadMode::from_str_lossy(mode_raw),
                                    false,
                                    filter_opts,
                                    agent,
                                    provider,
                                    model,
                                )
                                .await
                                .ok(),
                            )
                        } else {
                            None
                        };
                        crate::blood_browser::session::notify_blood_surface_mutated(
                            app,
                            &placement.surface_id,
                        );
                        let refreshed_view = browser::list_surface_views(ws_id)
                            .into_iter()
                            .find(|v| {
                                v.get("surfaceId").and_then(Value::as_str)
                                    == Some(placement.surface_id.as_str())
                            })
                            .unwrap_or(placement.view);
                        let mut open_resp = json!({
                            "ok": true,
                            "action": "open",
                            "engine": "blood",
                            "surfaceId": placement.surface_id,
                            "reused": reused_existing,
                            "isolated": placement.isolated,
                            "revealed": actually_revealed,
                            "navigatedReady": navigated_ready,
                            "surface": refreshed_view,
                            "availableRecipes": available_recipes,
                            "snapshot": snapshot,
                            "hostFacts": build_tab_host_facts(&placement.surface_id, &effective_url)
                        });
                        if !navigated_ready {
                            if let Some(obj) = open_resp.as_object_mut() {
                                obj.insert(
                                    "readinessDiagnostics".to_string(),
                                    json!({
                                        "readyState": readiness.ready_state,
                                        "inFlightCount": readiness.in_flight_count,
                                        "elapsedMs": readiness.elapsed_ms,
                                        "extendedForLocalhost": readiness.extended_for_localhost,
                                    }),
                                );
                            }
                        }
                        if let Some(nav_err) =
                            browser::surface_navigation_error(&placement.surface_id)
                        {
                            let is_local = nav_err.is_localhost;
                            if let Some(obj) = open_resp.as_object_mut() {
                                obj.insert("navigationError".to_string(), json!(nav_err));
                            }
                            if is_local {
                                let open_urls = browser::all_open_surface_urls();
                                let discovered: Vec<String> =
                                    tokio::task::spawn_blocking(move || {
                                        browser_discovery::discover_local_servers(
                                            &[],
                                            &[],
                                            &open_urls,
                                        )
                                        .into_iter()
                                        .filter(|s| s.reachable)
                                        .map(|s| s.url)
                                        .collect()
                                    })
                                    .await
                                    .unwrap_or_default();
                                if !discovered.is_empty() {
                                    if let Some(obj) = open_resp.as_object_mut() {
                                        obj.insert(
                                            "discoveredServers".to_string(),
                                            json!(discovered),
                                        );
                                    }
                                }
                            }
                        }
                        if let (Some(atlas), Some(obj)) = (origin_atlas, open_resp.as_object_mut())
                        {
                            obj.insert("originAtlas".to_string(), atlas);
                        }
                        return open_resp;
                    }
                    Err(err) => {
                        crate::logger::log_trace(&format!(
                            "[blood-browser] agent open fallback to WebView2: {err}"
                        ));
                        blood_fallback_reason = Some(err);
                    }
                }
            }

            let Some(app_handle) = app else {
                let err = blood_fallback_reason.unwrap_or_else(|| {
                    "gui_unavailable: Kite Code desktop window must be running to open embedded browser tabs."
                        .to_string()
                });
                return json!({
                    "ok": false,
                    "error": err
                });
            };
            match browser::open_or_navigate_agent_surface_for_creator(
                app_handle,
                requested_sid.as_deref(),
                url,
                ws_id,
                dock_owner_thread_id.as_deref(),
                creator_thread_id,
                !background,
                isolated,
                new_tab,
            )
            .await
            {
                Ok((placement, webview, actually_revealed, reused_existing)) => {
                    let _surface_lease = browser::acquire_surface_cdp_lease(
                        app_handle,
                        &placement.surface_id,
                        &webview,
                    );
                    let _ = ensure_telemetry_attached(&placement.surface_id, &webview).await;
                    let filter_profile = crate::browser_network_filter::resolve_surface_filter_profile(
                        background || !actually_revealed,
                        &policy.discard_policy,
                    );
                    let _ = crate::browser_network_filter::apply_network_filter_profile(
                        &placement.surface_id,
                        &webview,
                        filter_profile,
                    )
                    .await;
                    schedule_idle_cdp_detach(Some(app_handle), &placement.surface_id);
                    let explicit_viewport =
                        request.get("width").is_some() || request.get("height").is_some();
                    let needs_fallback_bg_viewport = !explicit_viewport
                        && !browser::is_surface_attached_visible(&placement.surface_id)
                        && !browser::surface_has_usable_offscreen_bounds(&placement.surface_id);
                    if explicit_viewport || needs_fallback_bg_viewport {
                        let w = request
                            .get("width")
                            .and_then(Value::as_u64)
                            .unwrap_or(DEFAULT_EMULATED_WIDTH as u64)
                            as u32;
                        let h = request
                            .get("height")
                            .and_then(Value::as_u64)
                            .unwrap_or(DEFAULT_EMULATED_HEIGHT as u64)
                            as u32;
                        let mobile = request
                            .get("mobile")
                            .and_then(Value::as_bool)
                            .unwrap_or(w <= 500);
                        if !explicit_viewport {
                            if let Ok(mut set) = auto_emulated_surfaces().lock() {
                                set.insert(placement.surface_id.clone());
                            }
                        }
                        if set_viewport_emulation(&webview, w, h, mobile).await.is_ok() {
                            browser::set_surface_cdp_viewport_override_active(
                                &placement.surface_id,
                                true,
                            );
                        }
                        if explicit_viewport {
                            browser::set_surface_emulated_viewport(
                                Some(app_handle),
                                &placement.surface_id,
                                Some((w, h, mobile)),
                            );
                        } else if browser::is_surface_attached_visible(&placement.surface_id) {
                            clear_auto_background_viewport_emulation(
                                &placement.surface_id,
                                &webview,
                            )
                            .await;
                        }
                    } else if actually_revealed
                        && browser::surface_needs_auto_viewport_clear(&placement.surface_id)
                    {
                        clear_auto_background_viewport_emulation(&placement.surface_id, &webview)
                            .await;
                    }
                    let readiness = wait_for_navigation_ready_detailed(
                        &webview,
                        &placement.surface_id,
                        url,
                        wait_until,
                        wait_timeout_ms,
                        prior_nav_state,
                    )
                    .await;
                    let navigated_ready = readiness.ready;
                    if quiet_overlay {
                        let _ = call_cdp(
                            &webview,
                            "Runtime.evaluate",
                            json!({ "expression": REMOVE_LIVE_AGENT_OVERLAY_JS }),
                            1500,
                        )
                        .await;
                    } else if !background
                        && actually_revealed
                        && !browser::is_agent_takeover_requested(&placement.surface_id)
                    {
                        ensure_live_agent_lock_overlay_for_webview(
                            &webview,
                            &placement.surface_id,
                            None,
                        )
                        .await;
                    }
                    let (live_url, live_title) = read_page_meta(&webview).await;
                    if !live_title.trim().is_empty() {
                        browser::update_surface_title(&placement.surface_id, &live_title);
                    }
                    if !browser::is_agent_takeover_requested(&placement.surface_id) {
                        browser::set_browser_surface_agent_state(&placement.surface_id, false, None);
                    }
                    let effective_url = if live_url.is_empty() {
                        placement.url.clone()
                    } else {
                        live_url
                    };
                    let origin = extract_origin(&effective_url);
                    let route = canonicalize_route(&effective_url);
                    let engine_opt = crate::context_monitor::shared_context_engine().ok();
                    let available_recipes = engine_opt
                        .as_ref()
                        .and_then(|engine| {
                            engine
                                .browser_recipes()
                                .list_matching_recipes(&origin, &route)
                                .ok()
                        })
                        .unwrap_or_default();
                    let origin_atlas = engine_opt
                        .as_deref()
                        .and_then(|engine| read_origin_atlas(engine, &origin));
                    let snapshot = if include_snapshot {
                        let mode_raw = request
                            .get("mode")
                            .and_then(Value::as_str)
                            .unwrap_or("auto");
                        let filter_opts = SnapshotFilterOptions::from_request(request);
                        strip_nested_host_facts(
                            capture_ax_snapshot_with_options(
                                &webview,
                                &placement.surface_id,
                                session_id,
                                BrowserReadMode::from_str_lossy(mode_raw),
                                false,
                                filter_opts,
                                agent,
                                provider,
                                model,
                            )
                            .await
                            .ok(),
                        )
                    } else {
                        None
                    };
                    let refreshed_view = browser::list_surface_views(ws_id)
                        .into_iter()
                        .find(|v| v.get("surfaceId").and_then(Value::as_str) == Some(placement.surface_id.as_str()))
                        .unwrap_or(placement.view);
                    let mut open_resp = json!({
                        "ok": true,
                        "action": "open",
                        "surfaceId": placement.surface_id,
                        "reused": reused_existing,
                        "isolated": placement.isolated,
                        "revealed": actually_revealed,
                        "navigatedReady": navigated_ready,
                        "surface": refreshed_view,
                        "availableRecipes": available_recipes,
                        "snapshot": snapshot,
                        "hostFacts": build_tab_host_facts(&placement.surface_id, &effective_url)
                    });
                    if !navigated_ready {
                        if let Some(obj) = open_resp.as_object_mut() {
                            obj.insert(
                                "readinessDiagnostics".to_string(),
                                json!({
                                    "readyState": readiness.ready_state,
                                    "inFlightCount": readiness.in_flight_count,
                                    "elapsedMs": readiness.elapsed_ms,
                                    "extendedForLocalhost": readiness.extended_for_localhost,
                                }),
                            );
                        }
                    }
                    if let Some(nav_err) = browser::surface_navigation_error(&placement.surface_id) {
                        let is_local = nav_err.is_localhost;
                        if let Some(obj) = open_resp.as_object_mut() {
                            obj.insert("navigationError".to_string(), json!(nav_err));
                        }
                        if is_local {
                            let open_urls = browser::all_open_surface_urls();
                            let discovered: Vec<String> = tokio::task::spawn_blocking(move || {
                                browser_discovery::discover_local_servers(&[], &[], &open_urls)
                                    .into_iter()
                                    .filter(|s| s.reachable)
                                    .map(|s| s.url)
                                    .collect()
                            })
                            .await
                            .unwrap_or_default();
                            if !discovered.is_empty() {
                                if let Some(obj) = open_resp.as_object_mut() {
                                    obj.insert("discoveredServers".to_string(), json!(discovered));
                                }
                            }
                        }
                    }
                    if let (Some(atlas), Some(obj)) = (origin_atlas, open_resp.as_object_mut()) {
                        obj.insert("originAtlas".to_string(), atlas);
                    }
                    if let (Some(reason), Some(obj)) =
                        (blood_fallback_reason, open_resp.as_object_mut())
                    {
                        obj.insert("engine".to_string(), json!("webview2"));
                        obj.insert(
                            "engineFallback".to_string(),
                            json!({ "from": "blood", "to": "webview2", "reason": reason }),
                        );
                    }
                    open_resp
                }
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "close" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            clear_surface_cdp_state(&sid);
            crate::browser_network_filter::clear_surface_filter_state(&sid);
            if crate::browser_chrome_attach::is_chrome_surface(&sid) {
                let _ = crate::browser_chrome_attach::close_kite_owned_chrome_tab(&sid).await;
                return json!({ "ok": true, "action": "close", "surfaceId": sid, "closed": true });
            }
            if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                let _ = engine.browser_cache().invalidate_tab(session_id, &sid);
            }
            if let Some(app_handle) = app {
                let _ = browser::close_surface_by_id(app_handle, &sid);
            } else {
                crate::blood_browser::session::close_blood_surface(&sid);
                if let Ok(mut map) = browser::surfaces().lock() {
                    map.remove(&sid);
                }
            }
            json!({ "ok": true, "action": "close", "surfaceId": sid, "closed": true })
        }
        "console" | "network" | "errors" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            let include_headers = request
                .get("includeHeaders")
                .or_else(|| request.get("include_headers"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let only_errors = request
                .get("onlyErrors")
                .or_else(|| request.get("only_errors"))
                .and_then(Value::as_bool)
                .unwrap_or(false);

            enum TelemetrySlice {
                Console(Vec<ConsoleEntry>),
                Network(Vec<NetworkEntry>),
                Errors(Vec<ConsoleEntry>, Vec<NetworkEntry>),
            }

            let slice = {
                let map = telemetry_map().lock().unwrap();
                let Some(st) = map.get(&sid) else {
                    return json!({
                        "ok": true,
                        "action": action,
                        "surfaceId": sid,
                        "console": [],
                        "network": []
                    });
                };
                match action.as_str() {
                    "console" => TelemetrySlice::Console(st.console.iter().cloned().collect()),
                    "network" => TelemetrySlice::Network(st.network.iter().cloned().collect()),
                    _ => {
                        let (c_err, n_err) = st.errors_only();
                        TelemetrySlice::Errors(c_err, n_err)
                    }
                }
            };

            let current_url = browser::surface_url_of(&sid).unwrap_or_default();
            let origin = extract_origin(&current_url);
            match slice {
                TelemetrySlice::Console(entries) => {
                    let raw_json = serde_json::to_string(&entries).unwrap_or_default();
                    let deduped = dedup_console_entries(&entries);
                    let dedup_count_changed = deduped
                        .as_array()
                        .is_some_and(|arr| arr.len() < entries.len());
                    format_telemetry_action_response(
                        "console",
                        &sid,
                        &raw_json,
                        deduped,
                        &origin,
                        dedup_count_changed,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                    )
                }
                TelemetrySlice::Network(entries) => {
                    let raw_json = serde_json::to_string(&entries).unwrap_or_default();
                    let lean_payload =
                        build_lean_network_payload(&entries, include_headers, only_errors);
                    format_telemetry_action_response(
                        "network",
                        &sid,
                        &raw_json,
                        lean_payload,
                        &origin,
                        false,
                        session_id,
                        thread_id,
                        agent,
                        provider,
                        model,
                    )
                }
                TelemetrySlice::Errors(c_err, n_err) => {
                    let deduped_console = dedup_console_entries(&c_err);
                    let net_errors = if include_headers {
                        json!(n_err)
                    } else {
                        build_lean_network_payload(&n_err, false, true)
                            .get("entries")
                            .cloned()
                            .unwrap_or_else(|| json!([]))
                    };
                    json!({
                        "ok": true,
                        "action": "errors",
                        "surfaceId": sid,
                        "data": {
                            "consoleErrors": deduped_console,
                            "networkErrors": net_errors
                        }
                    })
                }
            }
        }
        "receipt" => {
            let Some(sid) = resolve_surface_id(request) else {
                return json!({ "ok": false, "error": "surfaceId / tab_id is required" });
            };
            let current_url = browser::surface_url_of(&sid).unwrap_or_default();
            let cost_summary = crate::context_monitor::shared_context_engine()
                .ok()
                .and_then(|e| e.browser_cost().summary(Some(session_id), 10).ok());
            json!({
                "ok": true,
                "action": "receipt",
                "surfaceId": sid,
                "hostFacts": build_tab_host_facts(&sid, &current_url),
                "sessionCost": cost_summary.map(|c| c.session)
            })
        }
        "snapshot" | "act" | "batch" | "replay" | "save_recipe" | "screenshot" | "eval"
        | "emulate" | "storage" | "metrics" => {
            super::dispatch_surface_actions::execute_surface_browser_action(
                app,
                request,
                &action,
                session_id,
                dock_owner_thread_id.as_deref(),
                agent,
                provider,
                model,
            )
            .await
        }
        other => json!({
            "ok": false,
            "error": format!("Unknown kite_browser action `{other}`. Valid actions: discover, tabs, open, close, snapshot, act, batch, replay, save_recipe, console, network, errors, screenshot, eval, emulate, storage, metrics, takeover, resume, receipt.")
        }),
    }
}

pub(super) fn explicit_surface_id(request: &Value) -> Option<String> {
    request
        .get("surfaceId")
        .or_else(|| request.get("surface_id"))
        .or_else(|| request.get("tab_id"))
        .or_else(|| request.get("tabId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(super) fn resolve_surface_id(request: &Value) -> Option<String> {
    explicit_surface_id(request).or_else(browser::most_recent_surface_id)
}

