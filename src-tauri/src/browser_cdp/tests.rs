#[allow(unused_imports)]
use super::*;
#[allow(unused_imports)]
use kite_ctx::browser_cache::{
    canonicalize_route, extract_origin, redact_sensitive_browser_text, AxNode, BrowserReadMode,
    BrowserSnapshotInput, BrowserSnapshotOutcome,
};
#[allow(unused_imports)]
use kite_ctx::browser_recipes::{
    derive_param_slot_name, is_secret_locator, BrowserActionStep, BrowserRecipe,
    BrowserRecipeStore, LocatorSpec, RecipeLookupResult,
};
#[allow(unused_imports)]
use kite_ctx::{BrowserCostOpInput, ContentKind, ContextEngine, ContextScope, LedgerEventInput};
#[allow(unused_imports)]
use serde_json::{json, Value};
#[allow(unused_imports)]
use crate::browser;
#[allow(unused_imports)]
use crate::browser_policy;
#[allow(unused_imports)]
use std::collections::{HashMap, HashSet};
#[allow(unused_imports)]
use std::sync::atomic::Ordering;
#[allow(unused_imports)]
use std::time::Duration;
#[allow(unused_imports)]
use crate::browser_cdp_dom::{
    build_controlled_input_fallback_script, build_element_picker_script, build_find_in_page_script,
    build_fused_actionability_and_box_script, build_host_facts_receipt,
    build_live_agent_cursor_script, build_live_agent_lock_script,
    build_live_agent_persistence_script, build_live_agent_shield_passthrough_script,
    build_som_overlay_script, compute_downscale_factor, deep_query_center_script,
    deep_select_script, parse_actionability_result, parse_key_combo,
    reconcile_ax_with_dom_geometry, structured_extract_script, DomInteractiveRect, JsDialogState,
    SomBox, TabHostFacts,
};

#[test]
fn parses_cdp_ax_tree_assigns_refs_and_redacts_passwords() {
    let sample = json!({
        "nodes": [
            {
                "nodeId": "1",
                "ignored": false,
                "role": { "value": "RootWebArea" },
                "name": { "value": "Checkout" },
                "childIds": ["2", "3"]
            },
            {
                "nodeId": "2",
                "ignored": false,
                "role": { "value": "main" },
                "name": { "value": "" },
                "childIds": ["4", "5", "6"]
            },
            {
                "nodeId": "3",
                "ignored": true,
                "role": { "value": "generic" },
                "childIds": []
            },
            {
                "nodeId": "4",
                "ignored": false,
                "backendDOMNodeId": 101,
                "role": { "value": "textbox" },
                "name": { "value": "Password" },
                "value": { "value": "super-secret-123" },
                "properties": [{ "name": "inputType", "value": { "value": "password" } }],
                "childIds": []
            },
            {
                "nodeId": "5",
                "ignored": false,
                "backendDOMNodeId": 102,
                "role": { "value": "button" },
                "name": { "value": "Submit Order" },
                "childIds": []
            },
            {
                "nodeId": "6",
                "ignored": false,
                "role": { "value": "heading" },
                "name": { "value": "Order Summary" },
                "childIds": []
            }
        ]
    });

    let (nodes, index, text) =
        parse_cdp_ax_tree(&sample, "http://localhost:5173/checkout", "Checkout", false);
    assert!(nodes.len() >= 4);
    assert!(!text.contains("super-secret-123"));
    assert!(text.contains("[REDACTED]"));
    assert!(text.contains("button \"Submit Order\" [ref=e"));
    assert!(index.landmark_keys.contains(&"main".to_string()));

    let by_loc = resolve_locator_in_index(
        &index,
        None,
        Some(&LocatorSpec {
            role: "button".to_string(),
            name: "Submit Order".to_string(),
            landmark: Some("main".to_string()),
            stable_key: None,
            css_fallback: None,
        }),
    );
    assert!(by_loc.is_some());
    assert_eq!(by_loc.unwrap().backend_dom_node_id, Some(102));

    let by_ref = resolve_locator_in_index(&index, Some(&format!("@{}", by_loc.unwrap().ref_id)), None);
    assert_eq!(by_ref.unwrap().backend_dom_node_id, Some(102));
}

#[test]
fn telemetry_ring_buffers_bound_entries_and_scrub_secrets() {
    let sid = "test-cdp-telemetry-1";
    clear_surface_cdp_state(sid);

    ingest_cdp_event(
        sid,
        "Runtime.consoleAPICalled",
        &json!({
            "type": "error",
            "args": [{ "value": "Auth failed with Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.aaa.bbb" }]
        }),
    );
    ingest_cdp_event(
        sid,
        "Network.requestWillBeSent",
        &json!({
            "requestId": "req-1",
            "type": "XHR",
            "request": {
                "url": "http://localhost:5173/api/orders",
                "method": "POST",
                "headers": {
                    "Authorization": "Bearer secret-token-value",
                    "Content-Type": "application/json"
                }
            }
        }),
    );
    ingest_cdp_event(
        sid,
        "Network.responseReceived",
        &json!({
            "requestId": "req-1",
            "response": {
                "status": 500,
                "statusText": "Internal Server Error",
                "mimeType": "application/json",
                "headers": { "Set-Cookie": "sid=xyz" }
            }
        }),
    );

    let (c_err, n_err) = telemetry_map()
        .lock()
        .unwrap()
        .get(sid)
        .unwrap()
        .errors_only();
    assert_eq!(c_err.len(), 1);
    assert!(!c_err[0].text.contains("eyJhbGci"));
    assert!(c_err[0].text.contains("[REDACTED]"));
    assert_eq!(n_err.len(), 1);
    assert_eq!(n_err[0].status, Some(500));
    assert_eq!(
        n_err[0].request_headers.get("Authorization").and_then(Value::as_str),
        Some("[REDACTED]")
    );
    assert_eq!(
        n_err[0].response_headers.get("Set-Cookie").and_then(Value::as_str),
        Some("[REDACTED]")
    );

    ingest_cdp_event(
        sid,
        "Page.javascriptDialogOpening",
        &json!({
            "type": "confirm",
            "message": "Delete Bearer secret-token-value?",
            "url": "http://localhost:5173/admin"
        }),
    );
    let facts_open = build_tab_host_facts(sid, "http://localhost:5173/admin");
    assert_eq!(facts_open["activeDialog"]["dialogType"], "confirm");
    assert!(facts_open["activeDialog"]["message"]
        .as_str()
        .unwrap()
        .contains("[REDACTED]"));

    ingest_cdp_event(sid, "Page.javascriptDialogClosed", &json!({}));
    let facts_closed = build_tab_host_facts(sid, "http://localhost:5173/admin");
    assert!(facts_closed["activeDialog"].is_null());

    clear_surface_cdp_state(sid);
}

#[test]
fn finalizes_ax_tree_by_culling_occluded_widgets_and_merging_non_aria_clickables() {
    let sample = json!({
        "nodes": [
            {
                "nodeId": "1",
                "ignored": false,
                "role": { "value": "RootWebArea" },
                "name": { "value": "App" },
                "childIds": ["2"]
            },
            {
                "nodeId": "2",
                "ignored": false,
                "role": { "value": "main" },
                "name": { "value": "" },
                "childIds": ["3", "4"]
            },
            {
                "nodeId": "3",
                "ignored": false,
                "backendDOMNodeId": 201,
                "role": { "value": "button" },
                "name": { "value": "Primary CTA" },
                "childIds": []
            },
            {
                "nodeId": "4",
                "ignored": false,
                "backendDOMNodeId": 202,
                "role": { "value": "button" },
                "name": { "value": "Covered CTA" },
                "childIds": []
            }
        ]
    });
    let (nodes, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:5173/", "App", false);
    let rects = vec![
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Primary CTA".to_string(),
            tag: "button".to_string(),
            css_selector: "#primary-cta".to_string(),
            x: 10.0,
            y: 10.0,
            width: 120.0,
            height: 32.0,
            in_viewport: true,
            occluded: false,
            clickable_non_aria: false,
            landmark: None,
        },
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Covered CTA".to_string(),
            tag: "button".to_string(),
            css_selector: "#covered-cta".to_string(),
            x: 10.0,
            y: 60.0,
            width: 120.0,
            height: 32.0,
            in_viewport: true,
            occluded: true,
            clickable_non_aria: false,
            landmark: None,
        },
        DomInteractiveRect {
            role: "clickable".to_string(),
            name: "Widget Card".to_string(),
            tag: "div".to_string(),
            css_selector: "[data-testid=\"widget-card\"]".to_string(),
            x: 160.0,
            y: 10.0,
            width: 200.0,
            height: 80.0,
            in_viewport: true,
            occluded: false,
            clickable_non_aria: true,
            landmark: None,
        },
    ];

    let (final_nodes, final_idx, final_text) =
        finalize_ax_with_dom_geometry(nodes, &idx, &rects);
    assert!(!final_text.contains("Covered CTA"));
    assert!(final_text.contains("Primary CTA"));
    assert!(final_text.contains("clickable \"Widget Card\""));
    let widget_ref = resolve_locator_in_index(
        &final_idx,
        None,
        Some(&LocatorSpec {
            role: "clickable".to_string(),
            name: "Widget Card".to_string(),
            landmark: None,
            stable_key: None,
            css_fallback: None,
        }),
    )
    .expect("widget clickable indexed");
    assert_eq!(
        widget_ref.css_fallback.as_deref(),
        Some("[data-testid=\"widget-card\"]")
    );
    assert!(final_nodes.iter().any(|n| n.name == "Widget Card"));
}

#[test]
fn verifies_runtime_binding_stop_nonce_triggers_takeover_only_on_match() {
    let sid = "agent-binding-stop-test";
    let _ = browser::open_surface(&json!({
        "surfaceId": sid,
        "descriptorId": "agent-desc-binding",
        "url": "http://localhost:3000/",
        "visible": false,
        "ownerKind": "agent",
        "bounds": { "x": 0.0, "y": 40.0, "width": 800.0, "height": 600.0 }
    }))
    .unwrap();
    let nonce = get_or_create_overlay_stop_nonce(sid);
    assert!(!browser::is_agent_takeover_requested(sid));

    // Mismatched nonce or wrong binding name must be ignored.
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({ "name": "__kiteAgentControl", "payload": "stop:wrong-nonce" }),
    );
    assert!(!browser::is_agent_takeover_requested(sid));

    // Exact nonce triggers native agent takeover immediately.
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({ "name": "__kiteAgentControl", "payload": format!("stop:{nonce}") }),
    );
    assert!(browser::is_agent_takeover_requested(sid));

    // Resume (`resume:<nonce>` / `done:<nonce>`) restores agent control cleanly.
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({ "name": "__kiteAgentControl", "payload": format!("resume:{nonce}") }),
    );
    assert!(!browser::is_agent_takeover_requested(sid));

    // Instant Esc / viewport-click takeover (`takeover:<nonce>`) pauses & cancels pending waits.
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({ "name": "__kiteAgentControl", "payload": format!("takeover:{nonce}") }),
    );
    assert!(browser::is_agent_takeover_requested(sid));

    // Detach (`detach:<nonce>`) keeps agent disengaged cleanly.
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({ "name": "__kiteAgentControl", "payload": format!("detach:{nonce}") }),
    );
    assert!(browser::is_agent_takeover_requested(sid));

    clear_surface_cdp_state(sid);
}

#[test]
fn idle_cdp_auto_detach_state_machine_detaches_after_inactivity_and_reattaches() {
    let sid = "idle-cdp-detach-test";
    clear_surface_cdp_state(sid);
    {
        let mut map = telemetry_map().lock().unwrap();
        map.entry(sid.to_string()).or_default().attached = true;
    }
    touch_surface_cdp_activity(sid);

    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    // Immediately after activity -> NOT idle
    assert!(!is_surface_cdp_idle_for_detach(sid, now + 5_000, IDLE_CDP_DETACH_MS));
    // After 30s inactivity -> eligible for auto-detach
    assert!(is_surface_cdp_idle_for_detach(sid, now + IDLE_CDP_DETACH_MS + 100, IDLE_CDP_DETACH_MS));

    assert!(mark_surface_cdp_detached(sid));
    // Already detached -> idempotent false
    assert!(!mark_surface_cdp_detached(sid));
    assert!(!is_surface_cdp_idle_for_detach(sid, now + IDLE_CDP_DETACH_MS + 100, IDLE_CDP_DETACH_MS));

    clear_surface_cdp_state(sid);
}

#[test]
fn formats_human_friendly_overlay_labels_without_raw_technical_ids() {
    let sid = "overlay-label-test";
    let click_named = format_step_overlay_label(
        sid,
        "click",
        &json!({ "locator": { "name": "Opportunities" }, "selector": "#nav-opps" }),
    );
    assert_eq!(click_named, "Clicking \"Opportunities\"");
    assert!(!click_named.contains("#nav-opps"));

    let click_ref_only = format_step_overlay_label(
        sid,
        "click",
        &json!({ "ref": "e10", "selector": "#inc-btn" }),
    );
    assert_eq!(click_ref_only, "Clicking…");
    assert!(!click_ref_only.contains("e10"));
    assert!(!click_ref_only.contains("#inc-btn"));

    let wait_lbl = format_step_overlay_label(sid, "wait_for", &json!({ "text": "Done" }));
    assert_eq!(wait_lbl, "Checking page…");
    assert!(!wait_lbl.contains("wait_for"));

    let fill_lbl = format_step_overlay_label(sid, "fill", &json!({ "value": "secret" }));
    assert_eq!(fill_lbl, "Typing…");
    assert!(!fill_lbl.contains("secret"));
}

#[test]
fn detects_resize_reset_variants_cleanly() {
    assert!(is_resize_reset(&json!({ "op": "resize", "reset": true })));
    assert!(is_resize_reset(&json!({ "op": "resize", "width": 0 })));
    assert!(is_resize_reset(&json!({ "op": "resize", "mode": "desktop" })));
    assert!(is_resize_reset(&json!({ "op": "resize", "mode": "reset" })));
    assert!(is_resize_reset(&json!({ "op": "resize", "mode": "native" })));
    assert!(!is_resize_reset(&json!({ "op": "resize", "width": 390, "height": 844 })));
    assert!(!is_resize_reset(&json!({ "op": "resize", "mode": "desktop", "width": 1280 })));
}

#[test]
fn explicit_surface_id_handles_camel_and_snake_case_aliases() {
    assert_eq!(
        explicit_surface_id(&json!({ "surfaceId": "tab-1" })).as_deref(),
        Some("tab-1")
    );
    assert_eq!(
        explicit_surface_id(&json!({ "surface_id": "tab-snake" })).as_deref(),
        Some("tab-snake")
    );
    assert_eq!(
        explicit_surface_id(&json!({ "tab_id": "tab-legacy" })).as_deref(),
        Some("tab-legacy")
    );
    assert_eq!(
        explicit_surface_id(&json!({ "tabId": "tab-camel" })).as_deref(),
        Some("tab-camel")
    );
    assert_eq!(explicit_surface_id(&json!({ "surface_id": "   " })), None);
    assert_eq!(explicit_surface_id(&json!({ "url": "http://localhost:3000" })), None);
}

#[test]
fn filter_snapshot_nodes_applies_scope_viewport_query_and_max_nodes() {
    let sample = json!({
        "nodes": [
            {
                "nodeId": "1",
                "role": { "value": "RootWebArea" },
                "name": { "value": "CRM App" },
                "childIds": ["2", "3"]
            },
            {
                "nodeId": "2",
                "role": { "value": "navigation" },
                "name": { "value": "Sidebar" },
                "childIds": ["4"]
            },
            {
                "nodeId": "4",
                "role": { "value": "link" },
                "name": { "value": "Settings" },
                "childIds": []
            },
            {
                "nodeId": "3",
                "role": { "value": "main" },
                "name": { "value": "Workspace" },
                "childIds": ["5", "6", "7"]
            },
            {
                "nodeId": "5",
                "role": { "value": "button" },
                "name": { "value": "Create Lead" },
                "childIds": []
            },
            {
                "nodeId": "6",
                "role": { "value": "button" },
                "name": { "value": "Create Deal" },
                "childIds": []
            },
            {
                "nodeId": "7",
                "role": { "value": "button" },
                "name": { "value": "Footer Archive" },
                "childIds": []
            }
        ]
    });
    let (nodes, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:5173/crm", "CRM", false);
    let rects = vec![
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Create Lead".to_string(),
            tag: "button".to_string(),
            css_selector: "#create-lead".to_string(),
            x: 100.0,
            y: 80.0,
            width: 110.0,
            height: 32.0,
            in_viewport: true,
            occluded: false,
            clickable_non_aria: false,
            landmark: Some("main".to_string()),
        },
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Create Deal".to_string(),
            tag: "button".to_string(),
            css_selector: "#create-deal".to_string(),
            x: 240.0,
            y: 80.0,
            width: 110.0,
            height: 32.0,
            in_viewport: true,
            occluded: false,
            clickable_non_aria: false,
            landmark: Some("main".to_string()),
        },
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Footer Archive".to_string(),
            tag: "button".to_string(),
            css_selector: "#footer-archive".to_string(),
            x: 100.0,
            y: 1900.0,
            width: 110.0,
            height: 32.0,
            in_viewport: false,
            occluded: false,
            clickable_non_aria: false,
            landmark: Some("main".to_string()),
        },
    ];
    let (final_nodes, final_idx, _) = finalize_ax_with_dom_geometry(nodes, &idx, &rects);

    let (scoped, omitted) = filter_snapshot_nodes(
        &final_nodes,
        &final_idx,
        &SnapshotFilterOptions {
            scope: Some("main".to_string()),
            viewport_only: true,
            query: Some("create".to_string()),
            max_nodes: Some(1),
        },
    );
    assert_eq!(scoped.len(), 1);
    assert_eq!(scoped[0].name, "Create Lead");
    assert_eq!(omitted, 1);
}

#[test]
fn build_lean_network_and_dedup_console_strip_noise() {
    let mut headers = serde_json::Map::new();
    headers.insert("Authorization".to_string(), json!("Bearer secret"));
    headers.insert("X-Large-Padding".to_string(), json!("x".repeat(400)));

    let net = vec![
        NetworkEntry {
            request_id: "1".to_string(),
            url: "http://localhost:5173/assets/main.js".to_string(),
            method: "GET".to_string(),
            status: Some(200),
            status_text: Some("OK".to_string()),
            resource_type: Some("Script".to_string()),
            mime_type: Some("application/javascript".to_string()),
            failed: false,
            error_text: None,
            request_headers: headers.clone(),
            response_headers: headers.clone(),
            timestamp_ms: 1,
        },
        NetworkEntry {
            request_id: "2".to_string(),
            url: "http://localhost:5173/api/leads".to_string(),
            method: "GET".to_string(),
            status: Some(200),
            status_text: Some("OK".to_string()),
            resource_type: Some("XHR".to_string()),
            mime_type: Some("application/json".to_string()),
            failed: false,
            error_text: None,
            request_headers: headers.clone(),
            response_headers: headers.clone(),
            timestamp_ms: 2,
        },
        NetworkEntry {
            request_id: "3".to_string(),
            url: "http://localhost:5173/assets/broken.js".to_string(),
            method: "GET".to_string(),
            status: Some(500),
            status_text: Some("Err".to_string()),
            resource_type: Some("Script".to_string()),
            mime_type: Some("text/plain".to_string()),
            failed: true,
            error_text: Some("500".to_string()),
            request_headers: headers.clone(),
            response_headers: headers,
            timestamp_ms: 3,
        },
    ];

    let lean = build_lean_network_payload(&net, false, false);
    assert_eq!(lean["omittedStaticAssets"], 1);
    let entries = lean["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries[0].get("requestHeaders").is_none());
    assert_eq!(entries[1]["status"], 500);

    let err_only = build_lean_network_payload(&net, false, true);
    assert_eq!(err_only["entries"].as_array().unwrap().len(), 1);

    let console_entries = vec![
        ConsoleEntry {
            level: "warn".to_string(),
            text: "Deprecation notice".to_string(),
            source: Some("app.js".to_string()),
            line: Some(12),
            timestamp_ms: 1,
        },
        ConsoleEntry {
            level: "warn".to_string(),
            text: "Deprecation notice".to_string(),
            source: Some("app.js".to_string()),
            line: Some(12),
            timestamp_ms: 2,
        },
        ConsoleEntry {
            level: "error".to_string(),
            text: "Unhandled rejection".to_string(),
            source: None,
            line: None,
            timestamp_ms: 3,
        },
    ];
    let deduped = dedup_console_entries(&console_entries);
    let arr = deduped.as_array().unwrap();
    assert_eq!(arr.len(), 2);
    assert_eq!(arr[0]["count"], 2);
    assert_eq!(arr[1]["count"], 1);
}

#[test]
fn step_to_recipe_action_auto_parameterizes_safely() {
    let sid = "recipe-auto-param-test";
    let sample = json!({
        "nodes": [
            { "nodeId": "1", "role": { "value": "RootWebArea" }, "name": { "value": "Login" }, "childIds": ["2", "3"] },
            { "nodeId": "2", "role": { "value": "textbox" }, "name": { "value": "Work Email" }, "childIds": [] },
            { "nodeId": "3", "role": { "value": "textbox" }, "name": { "value": "Password" }, "childIds": [] }
        ]
    });
    let (_, idx, _) = parse_cdp_ax_tree(&sample, "http://localhost:3000/login", "Login", false);
    ax_index_map().lock().unwrap().insert(sid.to_string(), idx);

    let mut used = HashSet::new();
    let email_step = step_to_recipe_action(
        0,
        sid,
        &json!({ "op": "fill", "ref": "e1", "value": "alice@example.com" }),
        &mut used,
        true,
    )
    .expect("email step built");
    assert_eq!(email_step.primary_locator.name, "Work Email");
    assert_eq!(email_step.value_or_param.as_deref(), Some("{{work_email}}"));
    assert_eq!(email_step.default_value.as_deref(), Some("alice@example.com"));

    let pass_step = step_to_recipe_action(
        1,
        sid,
        &json!({ "op": "fill", "ref": "e2", "value": "super-secret-123" }),
        &mut used,
        true,
    )
    .expect("password step built");
    assert_eq!(pass_step.value_or_param.as_deref(), Some("{{password}}"));
    assert_eq!(pass_step.default_value, None);

    clear_surface_cdp_state(sid);
}

#[test]
fn origin_atlas_updates_and_reads_via_project_shared_store() {
    let engine = ContextEngine::open_in_memory().unwrap();
    let origin = "http://atlas-unit-test.local:49152";
    let surface = "surface-atlas-test";
    update_origin_atlas(
        &engine,
        origin,
        "http://atlas-unit-test.local:49152/deals/:id",
        Some("chrome_hash_1"),
        surface,
        "browser",
        "local",
        "webview2-cdp",
    );

    // Verify persistence in SharedContextStore even after clearing in-memory cache.
    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.remove(origin);
    }
    let atlas = read_origin_atlas(&engine, origin).expect("atlas persisted in sqlite");
    assert_eq!(atlas["routes"][0], "/deals/:id");
    assert_eq!(atlas["chromeHashes"][0], "chrome_hash_1");
    if let Ok(mut cache) = origin_atlas_cache().lock() {
        cache.remove(origin);
    }
}

#[test]
fn subagent_browser_resume_assigns_surface_ownership_to_root_parent_thread() {
    let parent_id = "test-parent-browser-dock-owner-1";
    let child_id = "test-child-browser-subagent-1";
    let other_id = "test-unrelated-thread-1";
    let surface_id = "test-subagent-owner-surface-1";

    {
        let mut list = crate::persist::threads().lock().unwrap();
        list.retain(|t| {
            !matches!(
                t.get("id").and_then(Value::as_str),
                Some(id) if id == parent_id || id == child_id
            )
        });
        list.push(json!({
            "id": parent_id,
            "title": "CRM Conecta",
            "startedByAgent": false,
            "sideChat": false,
            "parentThreadId": Value::Null,
        }));
        list.push(json!({
            "id": child_id,
            "title": "browser",
            "startedByAgent": true,
            "sideChat": true,
            "parentThreadId": parent_id,
            "subagentRole": "browser",
        }));
    }

    let _ = browser::open_surface(&json!({
        "surfaceId": surface_id,
        "descriptorId": "desc-test-subagent-owner",
        "url": "http://localhost:3000/login",
        "visible": false,
        "ownerKind": "agent",
        "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
    }))
    .expect("open_surface should register test surface");

    let res = tauri::async_runtime::block_on(execute_browser_action(
        None,
        &json!({
            "action": "resume",
            "surfaceId": surface_id,
            "threadId": format!("thread:{child_id}"),
            "sessionId": child_id,
        }),
    ));

    let owner = res
        .get("surface")
        .and_then(|s| s.get("ownerThreadId"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let parent_surfaces =
        browser::list_surface_views_scoped(None, Some(parent_id), Some("thread"));
    let child_surfaces =
        browser::list_surface_views_scoped(None, Some(child_id), Some("thread"));
    let other_surfaces =
        browser::list_surface_views_scoped(None, Some(other_id), Some("thread"));

    let _ = browser::close_surface(&json!({ "surfaceId": surface_id }));
    {
        let mut list = crate::persist::threads().lock().unwrap();
        list.retain(|t| {
            !matches!(
                t.get("id").and_then(Value::as_str),
                Some(id) if id == parent_id || id == child_id
            )
        });
    }

    assert_eq!(res.get("ok").and_then(Value::as_bool), Some(true));
    assert_eq!(
        owner.as_deref(),
        Some(parent_id),
        "subagent browser surface must belong to root parent thread dock scope"
    );
    assert_eq!(
        parent_surfaces.len(),
        1,
        "parent thread dock must list the subagent's browser surface"
    );
    assert!(
        child_surfaces.is_empty(),
        "hidden subagent child thread must not hold an orphaned browser scope"
    );
    assert!(
        other_surfaces.is_empty(),
        "unrelated threads must remain strictly isolated"
    );
}

#[test]
fn redacts_storage_secrets_builds_emulate_features_and_tracks_picker_nonce() {
    let entries = vec![
        json!({ "key": "theme", "value": "dark", "truncated": false }),
        json!({ "key": "auth_token", "value": "eyJhbGciOiJIUzI1NiJ9.abcdef1234.sig12345", "truncated": false }),
        json!({ "key": "note", "value": "Bearer supersecrettoken12345", "truncated": false }),
    ];
    let redacted = redact_storage_entries(&entries);
    assert_eq!(redacted[0]["value"], "dark");
    assert_eq!(redacted[0]["redacted"], false);
    assert_eq!(redacted[1]["value"], "[REDACTED]");
    assert_eq!(redacted[1]["redacted"], true);
    assert!(redacted[2]["value"].as_str().unwrap().contains("[REDACTED]"));

    let feats = build_emulate_media_features(Some("dark"), Some("reduce"));
    assert_eq!(feats.len(), 2);
    assert_eq!(feats[0]["name"], "prefers-color-scheme");
    assert_eq!(feats[0]["value"], "dark");
    assert_eq!(feats[1]["name"], "prefers-reduced-motion");
    assert_eq!(feats[1]["value"], "reduce");

    // Element picker binding with matching nonce turns off design_mode; mismatched nonce ignored.
    let sid = "test-picker-nonce-surface";
    let _ = browser::open_surface(&json!({
        "surfaceId": sid,
        "descriptorId": "desc-picker",
        "url": "http://localhost:5173/",
        "visible": true,
        "bounds": { "x": 0.0, "y": 40.0, "width": 800.0, "height": 600.0 }
    }))
    .unwrap();
    let _ = browser::set_surface_design_mode(None, sid, true);
    let nonce = get_or_create_picker_nonce(sid);

    // Wrong nonce does not turn off design mode
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({
            "name": "__kiteElementPicker",
            "payload": json!({ "nonce": "wrong", "action": "cancel" }).to_string()
        }),
    );
    let still_on = browser::list_surface_views(None)
        .into_iter()
        .find(|v| v["surfaceId"] == sid)
        .unwrap();
    assert_eq!(still_on["designMode"], true);

    // Valid nonce turns off design mode
    ingest_cdp_event(
        sid,
        "Runtime.bindingCalled",
        &json!({
            "name": "__kiteElementPicker",
            "payload": json!({ "nonce": nonce, "action": "cancel" }).to_string()
        }),
    );
    let turned_off = browser::list_surface_views(None)
        .into_iter()
        .find(|v| v["surfaceId"] == sid)
        .unwrap();
    assert_eq!(turned_off["designMode"], false);

    // Host facts include navigationError when set
    let err = browser::classify_web_error_status(12, "http://localhost:5173/").unwrap();
    let _ = browser::record_surface_navigation_error(None, sid, Some(err));
    let facts = build_tab_host_facts(sid, "http://localhost:5173/");
    assert_eq!(facts["navigationError"]["code"], "ERR_CONNECTION_REFUSED");

    clear_surface_cdp_state(sid);
    let _ = browser::close_surface(&json!({ "surfaceId": sid }));
}

#[tokio::test]
async fn nav_wait_state_notifies_on_cdp_page_events() {
    let sid = "test-nav-wait-notify";
    clear_surface_cdp_state(sid);
    let state = nav_wait_state(sid);
    let notified = state.notify.notified();
    tokio::pin!(notified);

    ingest_cdp_event(sid, "Page.domContentEventFired", &json!({ "timestamp": 1.0 }));
    tokio::time::timeout(Duration::from_millis(200), notified)
        .await
        .expect("domContentEventFired should wake NavWaitState::notify");
    assert_eq!(state.dom_content_loaded_seq.load(Ordering::Acquire), 1);

    ingest_cdp_event(sid, "Page.loadEventFired", &json!({ "timestamp": 2.0 }));
    ingest_cdp_event(sid, "Page.navigatedWithinDocument", &json!({ "url": "http://localhost/next" }));
    assert_eq!(state.load_seq.load(Ordering::Acquire), 1);
    assert_eq!(state.spa_nav_seq.load(Ordering::Acquire), 1);

    let takeover_wait = state.notify.notified();
    tokio::pin!(takeover_wait);
    notify_surface_takeover(sid);
    tokio::time::timeout(Duration::from_millis(200), takeover_wait)
        .await
        .expect("notify_surface_takeover should wake pending navigation waiters immediately");
    clear_surface_cdp_state(sid);
}

#[tokio::test]
async fn diagnostics_drift_guard_and_agent_step_payload_work_cleanly() {
    let sid = "test-diag-surface";
    clear_surface_cdp_state(sid);

    ingest_cdp_event(
        sid,
        "Runtime.consoleAPICalled",
        &json!({
            "type": "error",
            "args": [{ "value": "Uncaught TypeError: Bearer supersecret12345" }]
        }),
    );
    ingest_cdp_event(
        sid,
        "Network.requestWillBeSent",
        &json!({
            "requestId": "req-1",
            "request": { "url": "http://localhost:3000/api/login", "method": "POST" }
        }),
    );
    ingest_cdp_event(
        sid,
        "Network.responseReceived",
        &json!({
            "requestId": "req-1",
            "response": { "status": 500, "statusText": "Internal Server Error", "mimeType": "application/json", "headers": {} }
        }),
    );

    let diag = get_browser_diagnostics(Some(json!({ "surfaceId": sid }))).await.unwrap();
    assert_eq!(diag["ok"], true);
    assert_eq!(diag["surfaceId"], sid);
    assert_eq!(diag["errorsCount"], 2);
    assert_eq!(diag["console"].as_array().unwrap().len(), 1);
    assert_eq!(diag["network"].as_array().unwrap().len(), 1);
    assert!(diag["console"][0]["text"].as_str().unwrap().contains("[REDACTED]"));

    assert!(!has_locator_drifted("button", "Save", "button", "Save", "button"));
    assert!(has_locator_drifted("button", "Save", "a", "Cancel", "link"));
    assert!(has_locator_drifted("button", "Save", "", "", ""));

    let step_evt = build_browser_agent_step_payload(
        sid,
        1,
        5,
        "fill",
        "2/5 · Typing in \"Email\"",
        "running",
        12,
        "Email",
    );
    assert_eq!(step_evt["surfaceId"], sid);
    assert_eq!(step_evt["stepIndex"], 1);
    assert_eq!(step_evt["totalSteps"], 5);
    assert_eq!(step_evt["action"], "fill");
    assert_eq!(step_evt["status"], "running");
    assert_eq!(step_evt["elapsedMs"], 12);
    assert_eq!(step_evt["targetSummary"], "Email");

    clear_surface_cdp_state(sid);
}

#[test]
fn browser_cdp_uses_shared_context_engine_and_triggers_live_monitor() {
    let _guard = crate::context_monitor::ctx_db_env_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let dir = std::env::temp_dir().join(format!(
        "kite_browser_cdp_shared_ctx_{}_{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db = dir.join("browser_shared_ctx.db");
    let prev = std::env::var(kite_ctx::ENV_DB_PATH).ok();
    std::env::set_var(kite_ctx::ENV_DB_PATH, &db);

    let before_emits = crate::context_monitor::context_monitor_emit_count();
    record_telemetry_compression(
        "console",
        "sess-shared-1",
        Some("thr-shared-1"),
        "browser",
        "google",
        "gemini-2.5-flash",
        "http://localhost:5173",
        2400,
        300,
    );

    let shared = crate::context_monitor::shared_context_engine().unwrap();
    let summary = shared
        .browser_cost()
        .summary(Some("sess-shared-1"), 5)
        .unwrap();
    assert_eq!(summary.session.raw_tokens, 2400);
    assert_eq!(summary.session.delivered_tokens, 300);

    let saved_recipe = save_recipe_for_surface(
        "surf-shared-1",
        "submit checkout form",
        Some("/checkout"),
        vec![BrowserActionStep {
            step_index: 0,
            action: "click".to_string(),
            primary_locator: LocatorSpec {
                role: "button".to_string(),
                name: "Submit".to_string(),
                landmark: Some("main".to_string()),
                stable_key: None,
                css_fallback: Some("#submit".to_string()),
            },
            fallback_locators: Vec::new(),
            value_or_param: None,
            param_slot: None,
            default_value: None,
            expected_landmark_hash: None,
        }],
    );
    assert_eq!(saved_recipe["ok"], true);

    std::thread::sleep(Duration::from_millis(650));
    let after_emits = crate::context_monitor::context_monitor_emit_count();
    assert!(
        after_emits > before_emits,
        "browser_cdp must route writes through shared_context_engine so live monitor hook fires (before={before_emits}, after={after_emits})"
    );

    if let Some(val) = prev {
        std::env::set_var(kite_ctx::ENV_DB_PATH, val);
    } else {
        std::env::remove_var(kite_ctx::ENV_DB_PATH);
    }
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn normalize_cdp_endpoint_handles_http_ws_host_port_and_invalid() {
    assert_eq!(
        normalize_cdp_endpoint("http://127.0.0.1:9222/"),
        Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
    );
    assert_eq!(
        normalize_cdp_endpoint("http://127.0.0.1:9222/json/list"),
        Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
    );
    assert_eq!(
        normalize_cdp_endpoint("https://cdp.internal:9443/json"),
        Some(CdpEndpoint::HttpBase("https://cdp.internal:9443".to_string()))
    );
    assert_eq!(
        normalize_cdp_endpoint("ws://127.0.0.1:9222/devtools/page/PAGE1"),
        Some(CdpEndpoint::WebSocket(
            "ws://127.0.0.1:9222/devtools/page/PAGE1".to_string()
        ))
    );
    assert_eq!(
        normalize_cdp_endpoint("9222"),
        Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
    );
    assert_eq!(
        normalize_cdp_endpoint(":9333"),
        Some(CdpEndpoint::HttpBase("http://127.0.0.1:9333".to_string()))
    );
    assert_eq!(
        normalize_cdp_endpoint("127.0.0.1:9222"),
        Some(CdpEndpoint::HttpBase("http://127.0.0.1:9222".to_string()))
    );
    assert_eq!(normalize_cdp_endpoint(""), None);
    assert_eq!(normalize_cdp_endpoint("   "), None);
    assert_eq!(normalize_cdp_endpoint("http://127.0.0.1:9222 bad"), None);
}

#[test]
fn pick_cdp_page_target_prefers_active_page_and_falls_back() {
    let mixed = json!([
        {
            "type": "service_worker",
            "url": "https://app.local/sw.js",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/SW1"
        },
        {
            "type": "page",
            "url": "devtools://devtools/bundled/inspector.html",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/DT1"
        },
        {
            "type": "page",
            "url": "about:blank",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/BLANK"
        },
        {
            "type": "page",
            "url": "http://localhost:5173/dashboard",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/ACTIVE"
        }
    ]);
    assert_eq!(
        pick_cdp_page_target(&mixed).unwrap(),
        "ws://127.0.0.1:9222/devtools/page/ACTIVE"
    );

    let blank_only = json!([
        {
            "type": "page",
            "url": "about:blank",
            "webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/page/BLANK"
        }
    ]);
    assert_eq!(
        pick_cdp_page_target(&blank_only).unwrap(),
        "ws://127.0.0.1:9222/devtools/page/BLANK"
    );

    let missing_ws = json!([
        { "type": "page", "url": "http://localhost:5173" }
    ]);
    assert!(pick_cdp_page_target(&missing_ws).is_err());
}

async fn spawn_mock_cdp_ws_server() -> (String, tokio::task::JoinHandle<()>) {
    use futures_util::{SinkExt, StreamExt};
    use tokio::net::TcpListener;
    use tokio_tungstenite::tungstenite::Message;

    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let ws_url = format!("ws://{addr}/devtools/page/MOCK1");

    let handle = tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            tokio::spawn(async move {
                let Ok(mut ws) = tokio_tungstenite::accept_async(stream).await else {
                    return;
                };
                while let Some(Ok(msg)) = ws.next().await {
                    let Message::Text(txt) = msg else { continue };
                    let Ok(req) = serde_json::from_str::<Value>(&txt) else {
                        continue;
                    };
                    let id = req.get("id").and_then(Value::as_u64).unwrap_or(0);
                    let method = req.get("method").and_then(Value::as_str).unwrap_or("");
                    match method {
                        "Page.navigate" => {
                            // Emit an async event frame first to verify the client ignores it.
                            let evt = json!({
                                "method": "Page.frameStartedLoading",
                                "params": { "frameId": "F1" }
                            });
                            let _ = ws.send(Message::Text(evt.to_string())).await;
                            let resp = json!({
                                "id": id,
                                "result": { "frameId": "F1", "loaderId": "L1" }
                            });
                            let _ = ws.send(Message::Text(resp.to_string())).await;
                        }
                        "Runtime.evaluate" => {
                            let resp = json!({
                                "id": id,
                                "error": {
                                    "code": -32000,
                                    "message": "Execution context was destroyed"
                                }
                            });
                            let _ = ws.send(Message::Text(resp.to_string())).await;
                        }
                        other => {
                            let resp = json!({
                                "id": id,
                                "result": { "echoMethod": other }
                            });
                            let _ = ws.send(Message::Text(resp.to_string())).await;
                        }
                    }
                }
            });
        }
    });

    (ws_url, handle)
}

#[tokio::test]
async fn external_ws_cdp_transport_round_trip_success_and_error() {
    let (ws_url, server_handle) = spawn_mock_cdp_ws_server().await;
    let transport = ExternalWsCdpTransport::from_ws_url(&ws_url).unwrap();

    let nav_res = CdpTransport::call_method(
        &transport,
        "Page.navigate",
        json!({ "url": "https://example.com" }),
        3000,
    )
    .await
    .expect("Page.navigate should succeed");
    assert_eq!(nav_res["frameId"], "F1");
    assert_eq!(nav_res["loaderId"], "L1");

    let eval_err = CdpTransport::call_method(
        &transport,
        "Runtime.evaluate",
        json!({ "expression": "1+1" }),
        3000,
    )
    .await
    .expect_err("CDP error payload must surface as Err");
    assert!(eval_err.contains("Runtime.evaluate"));
    assert!(eval_err.contains("-32000"));
    assert!(eval_err.contains("Execution context was destroyed"));

    let batch = transport
        .call_sequence(
            vec![
                ("DOM.enable", json!({})),
                ("Page.navigate", json!({ "url": "https://example.org" })),
            ],
            3000,
        )
        .await
        .expect("batched sequence should succeed");
    assert_eq!(batch.len(), 2);
    assert_eq!(batch[0].as_ref().unwrap()["echoMethod"], "DOM.enable");
    assert_eq!(batch[1].as_ref().unwrap()["frameId"], "F1");

    server_handle.abort();
}

#[tokio::test]
async fn external_ws_cdp_transport_discovers_target_over_http_json_list() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    let (ws_url, ws_handle) = spawn_mock_cdp_ws_server().await;
    let http_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let http_addr = http_listener.local_addr().unwrap();

    let targets_body = json!([
        {
            "id": "MOCK1",
            "type": "page",
            "title": "Mock Page",
            "url": "http://localhost:5173/",
            "webSocketDebuggerUrl": ws_url
        }
    ])
    .to_string();

    let http_handle = tokio::spawn(async move {
        while let Ok((mut sock, _)) = http_listener.accept().await {
            let body = targets_body.clone();
            tokio::spawn(async move {
                let mut buf = [0u8; 1024];
                let _ = sock.read(&mut buf).await;
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                let _ = sock.shutdown().await;
            });
        }
    });

    let transport = ExternalWsCdpTransport::from_url(&format!("http://{http_addr}")).unwrap();
    let res = transport
        .call_method("Page.getNavigationHistory", json!({}), 3000)
        .await
        .expect("HTTP discovery + WS CDP call should succeed");
    assert_eq!(res["echoMethod"], "Page.getNavigationHistory");

    http_handle.abort();
    ws_handle.abort();
}

#[test]
fn is_loopback_http_url_classifies_loopback_and_external_urls() {
    assert!(is_loopback_http_url("http://localhost:3000"));
    assert!(is_loopback_http_url("https://localhost:5173/dashboard?tab=1"));
    assert!(is_loopback_http_url("http://app.localhost:8080/"));
    assert!(is_loopback_http_url("http://127.0.0.1:5173"));
    assert!(is_loopback_http_url("https://127.0.0.1:8443/api"));
    assert!(is_loopback_http_url("http://127.0.0.2:3000"));
    assert!(is_loopback_http_url("http://[::1]:5173/path"));
    assert!(is_loopback_http_url("https://[::1]:443"));
    assert!(is_loopback_http_url("localhost:3000"));

    assert!(!is_loopback_http_url("https://pro.reactbits.dev/components"));
    assert!(!is_loopback_http_url("https://example.com"));
    assert!(!is_loopback_http_url("https://localhost.example.com"));
    assert!(!is_loopback_http_url("https://localhost@example.com"));
    assert!(!is_loopback_http_url("file:///C:/Users/test/index.html"));
    assert!(!is_loopback_http_url(""));
}

#[test]
fn resolve_max_concurrent_browser_cdp_ops_defaults_and_clamps_env() {
    assert_eq!(
        parse_max_concurrent_browser_cdp_ops(None),
        DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
    );
    assert_eq!(
        parse_max_concurrent_browser_cdp_ops(Some("")),
        DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
    );
    assert_eq!(
        parse_max_concurrent_browser_cdp_ops(Some("invalid")),
        DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
    );
    assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("0")), 1);
    assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("1")), 1);
    assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("4")), 4);
    assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("6")), 6);
    assert_eq!(parse_max_concurrent_browser_cdp_ops(Some("99")), 6);

    let prev = std::env::var("KITE_BROWSER_MAX_CONCURRENCY").ok();
    std::env::remove_var("KITE_BROWSER_MAX_CONCURRENCY");
    assert_eq!(
        resolve_max_concurrent_browser_cdp_ops(),
        DEFAULT_MAX_CONCURRENT_BROWSER_CDP_OPS
    );
    std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "0");
    assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 1);
    std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "4");
    assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 4);
    std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", "20");
    assert_eq!(resolve_max_concurrent_browser_cdp_ops(), 6);
    match prev {
        Some(val) => std::env::set_var("KITE_BROWSER_MAX_CONCURRENCY", val),
        None => std::env::remove_var("KITE_BROWSER_MAX_CONCURRENCY"),
    }
}

#[test]
fn cached_browser_policy_reloads_when_policy_file_changes() {
    let prev = std::env::var("KITE_BROWSER_POLICY_PATH").ok();
    let tmp_path = std::env::temp_dir().join(format!(
        "kite-browser-policy-cache-test-{}.json",
        uuid::Uuid::new_v4()
    ));
    std::env::set_var("KITE_BROWSER_POLICY_PATH", &tmp_path);

    let initial = cached_browser_policy();
    assert!(!initial.allow_cross_origin_iframes);

    let mut updated = browser_policy::BrowserActuationPolicy::default();
    updated.allow_cross_origin_iframes = true;
    browser_policy::save_policy_to_disk(&updated).expect("save updated policy");

    let reloaded = cached_browser_policy();
    assert!(reloaded.allow_cross_origin_iframes);

    let _ = std::fs::remove_file(&tmp_path);
    match prev {
        Some(val) => std::env::set_var("KITE_BROWSER_POLICY_PATH", val),
        None => std::env::remove_var("KITE_BROWSER_POLICY_PATH"),
    }
}

#[test]
fn normalizes_agent_open_urls_and_rejects_unsafe_schemes() {
    assert_eq!(
        normalize_agent_open_url("localhost:3000/login").unwrap(),
        "http://localhost:3000/login"
    );
    assert_eq!(
        normalize_agent_open_url("127.0.0.1:5173/dashboard?tab=1").unwrap(),
        "http://127.0.0.1:5173/dashboard?tab=1"
    );
    assert_eq!(
        normalize_agent_open_url("[::1]:8080/health").unwrap(),
        "http://[::1]:8080/health"
    );
    assert_eq!(
        normalize_agent_open_url("example.com/docs").unwrap(),
        "https://example.com/docs"
    );
    assert_eq!(
        normalize_agent_open_url("http://localhost:4000/").unwrap(),
        "http://localhost:4000/"
    );
    assert!(normalize_agent_open_url("javascript:alert(1)").is_err());
    assert!(normalize_agent_open_url("file:///etc/passwd").is_err());
    assert!(normalize_agent_open_url("data:text/html,<h1>x</h1>").is_err());
    assert!(normalize_agent_open_url("user:pass@localhost:3000").is_err());
    assert!(normalize_agent_open_url("   ").is_err());
}

#[test]
fn adaptive_nav_deadline_extends_active_localhost_compiles_and_bounds_idle_or_remote_urls() {
    // Active Next.js localhost compile extends 10s default to 20s.
    assert_eq!(
        compute_adaptive_nav_deadline_ms(10_000, "http://localhost:3000/lab", true, "loading", 2),
        (20_000, true)
    );
    // Caps extension at 22s for 15s base timeout.
    assert_eq!(
        compute_adaptive_nav_deadline_ms(15_000, "http://127.0.0.1:5173/", false, "interactive", 1),
        (22_000, true)
    );
    // Remote URLs do not extend beyond caller budget.
    assert_eq!(
        compute_adaptive_nav_deadline_ms(10_000, "https://example.com/", true, "loading", 2),
        (10_000, false)
    );
    // Already complete with zero in-flight requests does not extend.
    assert_eq!(
        compute_adaptive_nav_deadline_ms(10_000, "http://localhost:3000/", false, "complete", 0),
        (10_000, false)
    );
}

#[test]
fn target_resolution_eval_error_falls_back_when_ax_backend_or_rect_exists() {
    assert!(should_fallback_after_eval_error(true, false));
    assert!(should_fallback_after_eval_error(false, true));
    assert!(should_fallback_after_eval_error(true, true));
    assert!(!should_fallback_after_eval_error(false, false));
}

#[test]
fn dom_geometry_fallback_synthesizes_parseable_interactive_ax_tree() {
    let rects = vec![
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Save Changes".to_string(),
            tag: "button".to_string(),
            css_selector: "button.save".to_string(),
            x: 120.0,
            y: 240.0,
            width: 96.0,
            height: 32.0,
            in_viewport: true,
            occluded: false,
            clickable_non_aria: false,
            landmark: None,
        },
        DomInteractiveRect {
            role: "button".to_string(),
            name: "Hidden Behind Modal".to_string(),
            tag: "button".to_string(),
            css_selector: "button.hidden".to_string(),
            x: 10.0,
            y: 10.0,
            width: 50.0,
            height: 20.0,
            in_viewport: true,
            occluded: true,
            clickable_non_aria: false,
            landmark: None,
        },
    ];
    let fallback_ax = build_ax_tree_fallback_from_dom_rects(&rects);
    let (nodes, index, text) =
        parse_cdp_ax_tree(&fallback_ax, "http://localhost:3000/lab", "Lab", false);
    assert_eq!(index.refs.len(), 1);
    assert!(text.contains("Save Changes"));
    assert!(nodes
        .iter()
        .any(|n| n.role == "button" && n.name == "Save Changes" && n.ref_id.is_some()));
    assert!(!nodes.iter().any(|n| n.name == "Hidden Behind Modal"));
}
