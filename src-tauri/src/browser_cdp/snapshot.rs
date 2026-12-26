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

/// Synthesizes a minimal CDP `Accessibility.getFullAXTree`-compatible payload from
/// live DOM interactive geometry rects when Chromium's AX tree times out on heavy SPAs.
pub(crate) fn build_ax_tree_fallback_from_dom_rects(rects: &[DomInteractiveRect]) -> Value {
    let mut nodes: Vec<Value> = Vec::with_capacity(rects.len() + 1);
    let mut child_ids: Vec<Value> = Vec::with_capacity(rects.len());
    for (idx, rect) in rects.iter().enumerate() {
        if rect.occluded || rect.width <= 0.0 || rect.height <= 0.0 {
            continue;
        }
        let nid = format!("dom-fallback-{}", idx + 1);
        child_ids.push(json!(nid.clone()));
        let role = if rect.role.trim().is_empty() {
            "button"
        } else {
            rect.role.as_str()
        };
        nodes.push(json!({
            "nodeId": nid,
            "ignored": false,
            "role": { "value": role },
            "name": { "value": rect.name },
            "childIds": []
        }));
    }
    let mut all_nodes = Vec::with_capacity(nodes.len() + 1);
    all_nodes.push(json!({
        "nodeId": "dom-fallback-root",
        "ignored": false,
        "role": { "value": "RootWebArea" },
        "name": { "value": "" },
        "childIds": child_ids
    }));
    all_nodes.extend(nodes);
    json!({ "nodes": all_nodes })
}

pub(super) async fn fetch_merged_ax_tree(
    webview: &tauri::Webview,
    top_origin: &str,
    allow_cross_origin_iframes: bool,
) -> Result<Value, String> {
    let mut raw_ax = match call_cdp(
        webview,
        "Accessibility.getFullAXTree",
        json!({ "depth": 18 }),
        DEFAULT_CDP_TIMEOUT_MS,
    )
    .await
    {
        Ok(ax) => ax,
        Err(primary_err) => match call_cdp(
            webview,
            "Accessibility.getFullAXTree",
            json!({ "depth": 10 }),
            7000,
        )
        .await
        {
            Ok(shallow_ax) => shallow_ax,
            Err(_) => {
                let dom_rects = scan_dom_interactive_geometry(webview).await;
                if !dom_rects.is_empty() {
                    return Ok(build_ax_tree_fallback_from_dom_rects(&dom_rects));
                }
                return Err(primary_err);
            }
        },
    };

    let Ok(frame_tree) = call_cdp(webview, "Page.getFrameTree", json!({}), 3000).await else {
        return Ok(raw_ax);
    };

    let mut child_frames: Vec<(String, String)> = Vec::new();
    fn collect_child_frames(node: &Value, is_root: bool, out: &mut Vec<(String, String)>) {
        if !is_root {
            if let Some(frame) = node.get("frame") {
                if let (Some(fid), Some(furl)) = (
                    frame.get("id").and_then(Value::as_str),
                    frame.get("url").and_then(Value::as_str),
                ) {
                    if !fid.is_empty() && !furl.starts_with("about:") {
                        out.push((fid.to_string(), furl.to_string()));
                    }
                }
            }
        }
        if let Some(children) = node.get("childFrames").and_then(Value::as_array) {
            for child in children {
                if out.len() >= 8 {
                    break;
                }
                collect_child_frames(child, false, out);
            }
        }
    }
    if let Some(ft) = frame_tree.get("frameTree") {
        collect_child_frames(ft, true, &mut child_frames);
    }
    if child_frames.is_empty() {
        return Ok(raw_ax);
    }

    let mut merged_nodes = raw_ax
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut extra_root_children: Vec<Value> = Vec::new();

    for (idx, (fid, furl)) in child_frames.into_iter().enumerate() {
        let same_origin = extract_origin(&furl) == top_origin;
        if !same_origin && !allow_cross_origin_iframes {
            continue;
        }
        let Ok(child_ax) = call_cdp(
            webview,
            "Accessibility.getFullAXTree",
            json!({ "frameId": fid, "depth": 14 }),
            3500,
        )
        .await
        else {
            continue;
        };
        let Some(nodes) = child_ax.get("nodes").and_then(Value::as_array) else {
            continue;
        };
        let prefix = format!("f{idx}:");
        for (nidx, node) in nodes.iter().enumerate() {
            let mut cloned = node.clone();
            if let Some(obj) = cloned.as_object_mut() {
                let nid = obj
                    .get("nodeId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                let new_nid = format!("{prefix}{nid}");
                if nidx == 0 {
                    extra_root_children.push(json!(new_nid.clone()));
                }
                obj.insert("nodeId".to_string(), json!(new_nid));
                obj.insert("frameId".to_string(), json!(fid.clone()));
                if let Some(cids) = obj.get("childIds").and_then(Value::as_array) {
                    let mapped_cids: Vec<Value> = cids
                        .iter()
                        .filter_map(Value::as_str)
                        .map(|c| json!(format!("{prefix}{c}")))
                        .collect();
                    obj.insert("childIds".to_string(), Value::Array(mapped_cids));
                }
            }
            merged_nodes.push(cloned);
        }
    }

    if !extra_root_children.is_empty() {
        if let Some(root_obj) = merged_nodes.first_mut().and_then(Value::as_object_mut) {
            let mut cids = root_obj
                .get("childIds")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            cids.extend(extra_root_children);
            root_obj.insert("childIds".to_string(), Value::Array(cids));
        }
    }
    raw_ax["nodes"] = Value::Array(merged_nodes);
    Ok(raw_ax)
}

pub(super) async fn scan_dom_interactive_geometry(webview: &tauri::Webview) -> Vec<DomInteractiveRect> {
    let Ok(eval) = call_cdp(
        webview,
        "Runtime.evaluate",
        json!({
            "expression": SCAN_INTERACTIVE_GEOMETRY_JS,
            "returnByValue": true
        }),
        4000,
    )
    .await
    else {
        return Vec::new();
    };
    let Some(raw) = eval
        .get("result")
        .and_then(|r| r.get("value"))
        .and_then(Value::as_str)
    else {
        return Vec::new();
    };
    serde_json::from_str::<Value>(raw)
        .ok()
        .and_then(|v| v.get("elements").cloned())
        .and_then(|elems| serde_json::from_value::<Vec<DomInteractiveRect>>(elems).ok())
        .unwrap_or_default()
}

pub(super) fn format_ax_node_compact_line(n: &AxNode) -> String {
    let indent = "  ".repeat(n.depth.min(8));
    let mut line = format!("{indent}- {}", n.role);
    if !n.name.is_empty() {
        line.push_str(&format!(" \"{}\"", truncate_chars(&n.name, 120)));
    }
    if let Some(ref rid) = n.ref_id {
        line.push_str(&format!(" [ref={rid}]"));
    }
    if let Some(ref val) = n.value {
        if !val.is_empty() {
            line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
        }
    }
    if n.disabled {
        line.push_str(" [disabled]");
    }
    if let Some(c) = n.checked {
        line.push_str(if c { " [checked]" } else { " [unchecked]" });
    }
    if let Some(e) = n.expanded {
        line.push_str(if e { " [expanded]" } else { " [collapsed]" });
    }
    line
}

pub(super) fn filter_snapshot_nodes(
    nodes: &[AxNode],
    index: &AxSnapshotIndex,
    opts: &SnapshotFilterOptions,
) -> (Vec<AxNode>, usize) {
    let mut selected: Vec<AxNode> = nodes.to_vec();

    if let Some(ref raw_scope) = opts.scope {
        let trimmed = raw_scope.trim();
        let ref_candidate = trimmed.trim_start_matches('@').trim_start_matches("ref=");
        if ref_candidate.starts_with('e') && ref_candidate[1..].chars().all(|c| c.is_ascii_digit()) {
            if let Some(pos) = selected
                .iter()
                .position(|n| n.ref_id.as_deref() == Some(ref_candidate))
            {
                let base_depth = selected[pos].depth;
                let mut scoped = vec![selected[pos].clone()];
                for node in &selected[pos + 1..] {
                    if node.depth <= base_depth {
                        break;
                    }
                    scoped.push(node.clone());
                }
                selected = scoped;
            }
        } else {
            let scope_lc = trimmed.to_ascii_lowercase();
            let mut scoped = Vec::new();
            let mut in_role_subtree_depth: Option<usize> = None;
            for node in &selected {
                let role_lc = node.role.to_ascii_lowercase();
                let lm_matches = node
                    .landmark
                    .as_deref()
                    .is_some_and(|lm| lm.eq_ignore_ascii_case(&scope_lc));
                if let Some(d) = in_role_subtree_depth {
                    if node.depth > d {
                        scoped.push(node.clone());
                        continue;
                    }
                    in_role_subtree_depth = None;
                }
                if role_lc == scope_lc {
                    in_role_subtree_depth = Some(node.depth);
                    scoped.push(node.clone());
                } else if lm_matches {
                    scoped.push(node.clone());
                }
            }
            if !scoped.is_empty() {
                selected = scoped;
            }
        }
    }

    if opts.viewport_only {
        selected.retain(|n| {
            if let Some(ref rid) = n.ref_id {
                if let Some(ir) = index.refs.get(rid) {
                    return ir.in_viewport || is_landmark_role(&n.role);
                }
            }
            !n.interactive
                && (is_landmark_role(&n.role)
                    || matches!(
                        n.role.to_ascii_lowercase().as_str(),
                        "heading" | "alert" | "status"
                    ))
        });
    }

    if let Some(ref q) = opts.query {
        let q_lc = q.to_ascii_lowercase();
        selected.retain(|n| {
            n.name.to_ascii_lowercase().contains(&q_lc)
                || n.value
                    .as_deref()
                    .is_some_and(|v| v.to_ascii_lowercase().contains(&q_lc))
                || n.role.to_ascii_lowercase().contains(&q_lc)
        });
    }

    let mut omitted = 0usize;
    if let Some(max_n) = opts.max_nodes {
        if selected.len() > max_n {
            omitted = selected.len() - max_n;
            selected.truncate(max_n);
        }
    }

    (selected, omitted)
}


pub async fn capture_ax_snapshot(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    mode: BrowserReadMode,
    fresh: bool,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    capture_ax_snapshot_with_options(
        webview,
        surface_id,
        session_id,
        mode,
        fresh,
        SnapshotFilterOptions::default(),
        agent,
        provider,
        model,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
pub async fn capture_ax_snapshot_with_options(
    webview: &tauri::Webview,
    surface_id: &str,
    session_id: &str,
    mode: BrowserReadMode,
    fresh: bool,
    filter_opts: SnapshotFilterOptions,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    ensure_telemetry_attached(surface_id, webview).await?;
    auto_dismiss_dialog_if_present(webview, surface_id).await;
    let (live_url, title) = read_page_meta(webview).await;
    if !title.is_empty() {
        browser::update_surface_title(surface_id, &title);
    }

    // Check for sensitive page pause before handing page state to agent.
    let effective_url = if live_url.is_empty() {
        browser::surface_url_of(surface_id).unwrap_or_default()
    } else {
        live_url.clone()
    };
    record_tab_visited_origin(surface_id, &effective_url);

    if let Some(sensitive) =
        browser_policy::detect_sensitive_page(&effective_url, Some(&title), None)
    {
        let reason = format!(
            "Paused on {:?} page ({effective_url}). Complete authentication or payment manually, then resume the agent.",
            sensitive
        );
        browser::set_browser_surface_paused(surface_id, true, Some(&reason));
        return Ok(json!({
            "ok": false,
            "pausedForUser": true,
            "sensitiveKind": sensitive,
            "surfaceId": surface_id,
            "url": effective_url,
            "title": title,
            "reason": reason,
            "hostFacts": build_tab_host_facts(surface_id, &effective_url)
        }));
    }

    let policy = cached_browser_policy();
    let origin = extract_origin(&effective_url);
    let canonical_route = canonicalize_route(&effective_url);
    let raw_ax = fetch_merged_ax_tree(webview, &origin, policy.allow_cross_origin_iframes).await?;

    let interactive_only = matches!(mode, BrowserReadMode::InteractiveOnly);
    let (parsed_nodes, parsed_index, parsed_text) =
        parse_cdp_ax_tree(&raw_ax, &effective_url, &title, interactive_only);

    let dom_rects = scan_dom_interactive_geometry(webview).await;
    let (ax_nodes, index, raw_text) = if dom_rects.is_empty() {
        (parsed_nodes, parsed_index, parsed_text)
    } else {
        finalize_ax_with_dom_geometry(parsed_nodes, &parsed_index, &dom_rects)
    };

    let ref_count = index.refs.len();
    let structure_hash = index.structure_hash.clone();

    if filter_opts.is_active() {
        let (filtered_nodes, omitted) = filter_snapshot_nodes(&ax_nodes, &index, &filter_opts);
        if let Ok(mut map) = ax_index_map().lock() {
            map.insert(surface_id.to_string(), index);
        }
        let raw_tokens = estimate_tokens(&raw_text);
        let engine_opt = crate::context_monitor::shared_context_engine().ok();
        let ccr_hash = engine_opt.as_ref().and_then(|eng| {
            let preview: String = raw_text.chars().take(240).collect();
            eng.ccr()
                .put(&raw_text, &preview, "browser_snapshot", &canonical_route)
                .ok()
        });

        let mut lines = Vec::with_capacity(filtered_nodes.len() + 2);
        let header = if title.trim().is_empty() {
            format!("RootWebArea \"{effective_url}\" [scoped]")
        } else {
            format!("RootWebArea \"{}\" ({effective_url}) [scoped]", truncate_chars(&title, 120))
        };
        lines.push(header);
        for node in &filtered_nodes {
            lines.push(format_ax_node_compact_line(node));
        }
        if omitted > 0 {
            let ccr_tag = ccr_hash
                .as_deref()
                .map(|h| format!(" — <<ccr:{h}>>"))
                .unwrap_or_default();
            lines.push(format!("... [+{omitted} omitted nodes{ccr_tag}]"));
        }
        let scoped_text = lines.join("\n");
        let delivered_tokens = estimate_tokens(&scoped_text);
        let tokens_saved = raw_tokens.saturating_sub(delivered_tokens);

        if let Some(ref engine) = engine_opt {
            update_origin_atlas(
                engine,
                &origin,
                &canonical_route,
                None,
                surface_id,
                agent,
                provider,
                model,
            );
            let _ = engine.ledger().record(&LedgerEventInput {
                session_id: session_id.to_string(),
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                category: "browser".to_string(),
                command_or_tool: "browser:snapshot_scoped".to_string(),
                raw_tokens,
                compressed_tokens: delivered_tokens,
                cache_hit: false,
                overhead_ms: 1,
            });
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                origin: origin.clone(),
                op_kind: "snapshot_scoped".to_string(),
                raw_tokens,
                delivered_tokens,
                ..Default::default()
            });
        }

        return Ok(json!({
            "ok": true,
            "surfaceId": surface_id,
            "url": effective_url,
            "title": title,
            "outcome": "scoped",
            "snapshot": scoped_text,
            "structureHash": structure_hash,
            "ccrHash": ccr_hash,
            "rawTokens": raw_tokens,
            "deliveredTokens": delivered_tokens,
            "tokensSaved": tokens_saved,
            "nodeCount": filtered_nodes.len(),
            "refCount": ref_count,
            "hostFacts": build_tab_host_facts(surface_id, &effective_url)
        }));
    }

    if let Ok(mut map) = ax_index_map().lock() {
        map.insert(surface_id.to_string(), index);
    }

    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        let input = BrowserSnapshotInput {
            session_id: session_id.to_string(),
            tab_id: surface_id.to_string(),
            url: effective_url.clone(),
            title: if title.is_empty() {
                None
            } else {
                Some(title.clone())
            },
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
            update_origin_atlas(
                &engine,
                &origin,
                &canonical_route,
                res.chrome_hash.as_deref(),
                surface_id,
                agent,
                provider,
                model,
            );
            let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
                session_id: session_id.to_string(),
                thread_id: None,
                agent: agent.to_string(),
                provider: provider.to_string(),
                model: model.to_string(),
                origin: origin.clone(),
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
                "hostFacts": build_tab_host_facts(surface_id, &effective_url)
            }));
        }
    }

    Ok(json!({
        "ok": true,
        "surfaceId": surface_id,
        "url": effective_url,
        "title": title,
        "outcome": "full",
        "snapshot": raw_text,
        "structureHash": structure_hash,
        "refCount": ref_count,
        "hostFacts": build_tab_host_facts(surface_id, &effective_url)
    }))
}

