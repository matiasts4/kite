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

// ============================================================================
// Accessibility Tree Normalization & Compact @eN Ref Indexing
// ============================================================================

pub(super) fn is_interactive_role(role: &str) -> bool {
    matches!(
        role.to_ascii_lowercase().as_str(),
        "button"
            | "link"
            | "textbox"
            | "searchbox"
            | "combobox"
            | "listbox"
            | "option"
            | "checkbox"
            | "radio"
            | "switch"
            | "slider"
            | "spinbutton"
            | "tab"
            | "menuitem"
            | "menuitemcheckbox"
            | "menuitemradio"
            | "treeitem"
    )
}

pub(super) fn is_landmark_role(role: &str) -> bool {
    matches!(
        role.to_ascii_lowercase().as_str(),
        "banner"
            | "navigation"
            | "main"
            | "contentinfo"
            | "complementary"
            | "form"
            | "search"
            | "region"
            | "dialog"
            | "alertdialog"
    )
}

pub(super) fn is_interesting_role(role: &str) -> bool {
    let lower = role.to_ascii_lowercase();
    is_interactive_role(&lower)
        || is_landmark_role(&lower)
        || matches!(
            lower.as_str(),
            "heading"
                | "status"
                | "alert"
                | "progressbar"
                | "table"
                | "row"
                | "cell"
                | "columnheader"
                | "img"
                | "article"
                | "list"
                | "listitem"
                | "rootwebarea"
        )
}

/// Converts a raw CDP `Accessibility.getFullAXTree` JSON payload into canonical `AxNode`s,
/// compact interactive `@eN` refs, and a clean indented ARIA snapshot string.
pub fn parse_cdp_ax_tree(
    raw_cdp_result: &Value,
    url: &str,
    title: &str,
    interactive_only: bool,
) -> (Vec<AxNode>, AxSnapshotIndex, String) {
    let raw_nodes = raw_cdp_result
        .get("nodes")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let mut by_id: HashMap<String, &Value> = HashMap::with_capacity(raw_nodes.len());
    for n in &raw_nodes {
        if let Some(id) = n.get("nodeId").and_then(Value::as_str) {
            by_id.insert(id.to_string(), n);
        }
    }

    let mut ax_nodes: Vec<AxNode> = Vec::new();
    let mut refs_map: HashMap<String, IndexedAxRef> = HashMap::new();
    let mut lines: Vec<String> = Vec::new();
    let mut ref_counter: usize = 0;
    let mut sibling_counts: HashMap<(String, String, String), usize> = HashMap::new();
    let mut landmark_set: HashSet<String> = HashSet::new();
    let mut visited: HashSet<String> = HashSet::new();

    #[allow(clippy::too_many_arguments)]
    fn walk(
        node_id: &str,
        depth: usize,
        active_landmark: Option<&str>,
        by_id: &HashMap<String, &Value>,
        interactive_only: bool,
        visited: &mut HashSet<String>,
        sibling_counts: &mut HashMap<(String, String, String), usize>,
        landmark_set: &mut HashSet<String>,
        ref_counter: &mut usize,
        ax_nodes: &mut Vec<AxNode>,
        refs_map: &mut HashMap<String, IndexedAxRef>,
        lines: &mut Vec<String>,
    ) {
        if depth > 40 || !visited.insert(node_id.to_string()) {
            return;
        }
        let Some(node) = by_id.get(node_id) else {
            return;
        };
        let ignored = node.get("ignored").and_then(Value::as_bool).unwrap_or(false);
        let role = node
            .get("role")
            .and_then(|r| r.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        let role_lower = role.to_ascii_lowercase();
        let name_raw = node
            .get("name")
            .and_then(|n| n.get("value"))
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let name = redact_sensitive_browser_text(&name_raw);

        let value_raw = node
            .get("value")
            .and_then(|v| v.get("value"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);

        let mut disabled = false;
        let mut checked: Option<bool> = None;
        let mut expanded: Option<bool> = None;
        let mut is_password = false;

        if let Some(props) = node.get("properties").and_then(Value::as_array) {
            for prop in props {
                let pname = prop.get("name").and_then(Value::as_str).unwrap_or("");
                let pval = prop.get("value").and_then(|v| v.get("value"));
                match pname {
                    "disabled" => disabled = pval.and_then(Value::as_bool).unwrap_or(false),
                    "checked" => {
                        checked = pval.and_then(|v| {
                            v.as_bool()
                                .or_else(|| v.as_str().map(|s| s == "true"))
                        });
                    }
                    "expanded" => expanded = pval.and_then(Value::as_bool),
                    "inputType" => {
                        if pval
                            .and_then(Value::as_str)
                            .is_some_and(|t| t.eq_ignore_ascii_case("password"))
                        {
                            is_password = true;
                        }
                    }
                    _ => {}
                }
            }
        }

        let value = if is_password {
            Some("[REDACTED]".to_string())
        } else {
            value_raw.map(|v| redact_sensitive_browser_text(&v))
        };

        let next_landmark_owned: Option<String> = if is_landmark_role(&role_lower) {
            landmark_set.insert(role_lower.clone());
            Some(role_lower.clone())
        } else {
            active_landmark.map(str::to_string)
        };
        let next_landmark = next_landmark_owned.as_deref();

        let interactive = !ignored && is_interactive_role(&role_lower);
        let interesting = !ignored
            && is_interesting_role(&role_lower)
            && (!role_lower.is_empty())
            && (interactive
                || is_landmark_role(&role_lower)
                || !name.is_empty()
                || value.is_some());

        let emit_node = if interactive_only {
            interactive || is_landmark_role(&role_lower)
        } else {
            interesting
        };

        if emit_node && role_lower != "rootwebarea" {
            let frame_id = node
                .get("frameId")
                .and_then(Value::as_str)
                .unwrap_or("top")
                .to_string();
            let counter_key = (
                next_landmark.unwrap_or("root").to_string(),
                role_lower.clone(),
                name.clone(),
            );
            let ord = sibling_counts.entry(counter_key).or_insert(0);
            let sibling_ordinal = *ord;
            *ord += 1;

            let stable_key = AxNode::compute_stable_key(
                &frame_id,
                next_landmark,
                &role_lower,
                &name,
                sibling_ordinal,
            );
            let ref_id = if interactive || is_landmark_role(&role_lower) {
                *ref_counter += 1;
                Some(format!("e{}", *ref_counter))
            } else {
                None
            };

            let backend_dom_node_id = node.get("backendDOMNodeId").and_then(Value::as_i64);

            if let Some(ref rid) = ref_id {
                refs_map.insert(
                    rid.clone(),
                    IndexedAxRef {
                        ref_id: rid.clone(),
                        backend_dom_node_id,
                        role: role_lower.clone(),
                        name: name.clone(),
                        landmark: next_landmark.map(str::to_string),
                        value: value.clone(),
                        stable_key: stable_key.clone(),
                        interactive,
                        disabled,
                        in_viewport: true,
                        css_fallback: None,
                        rect: None,
                    },
                );
            }

            let indent = "  ".repeat(depth.min(8));
            let mut line = format!("{indent}- {role_lower}");
            if !name.is_empty() {
                line.push_str(&format!(" \"{}\"", truncate_chars(&name, 120)));
            }
            if let Some(ref rid) = ref_id {
                line.push_str(&format!(" [ref={rid}]"));
            }
            if let Some(ref val) = value {
                line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
            }
            if disabled {
                line.push_str(" [disabled]");
            }
            if let Some(c) = checked {
                line.push_str(if c { " [checked]" } else { " [unchecked]" });
            }
            if let Some(e) = expanded {
                line.push_str(if e { " [expanded]" } else { " [collapsed]" });
            }
            lines.push(line);

            ax_nodes.push(AxNode {
                ref_id,
                role: role_lower,
                name,
                value,
                landmark: next_landmark.map(str::to_string),
                frame_id,
                depth,
                sibling_ordinal,
                interactive,
                disabled,
                checked,
                expanded,
                stable_key,
            });
        }

        if let Some(children) = node.get("childIds").and_then(Value::as_array) {
            for cid in children.iter().filter_map(Value::as_str) {
                walk(
                    cid,
                    if emit_node { depth + 1 } else { depth },
                    next_landmark,
                    by_id,
                    interactive_only,
                    visited,
                    sibling_counts,
                    landmark_set,
                    ref_counter,
                    ax_nodes,
                    refs_map,
                    lines,
                );
            }
        }
    }

    if let Some(root_id) = raw_nodes
        .first()
        .and_then(|n| n.get("nodeId"))
        .and_then(Value::as_str)
    {
        walk(
            root_id,
            0,
            None,
            &by_id,
            interactive_only,
            &mut visited,
            &mut sibling_counts,
            &mut landmark_set,
            &mut ref_counter,
            &mut ax_nodes,
            &mut refs_map,
            &mut lines,
        );
    }

    let (_, structure_hash) = kite_ctx::browser_cache::compute_ax_hashes(&ax_nodes);
    let mut landmark_keys: Vec<String> = landmark_set.into_iter().collect();
    landmark_keys.sort();

    let header = if title.trim().is_empty() {
        format!("RootWebArea \"{url}\"")
    } else {
        format!("RootWebArea \"{}\" ({url})", truncate_chars(title, 120))
    };
    let mut full_text = String::with_capacity(header.len() + lines.len() * 48);
    full_text.push_str(&header);
    for l in &lines {
        full_text.push('\n');
        full_text.push_str(l);
    }

    let index = AxSnapshotIndex {
        url: url.to_string(),
        title: title.to_string(),
        structure_hash,
        landmark_keys,
        refs: refs_map,
        nodes: ax_nodes.clone(),
    };

    (ax_nodes, index, full_text)
}

/// Applies visibility/occlusion culling and appends discovered non-ARIA clickable widgets,
/// re-assigning clean `@e1..@eN` refs and rebuilding the indented ARIA text + `AxSnapshotIndex`.
pub fn finalize_ax_with_dom_geometry(
    ax_nodes: Vec<AxNode>,
    prior_index: &AxSnapshotIndex,
    rects: &[DomInteractiveRect],
) -> (Vec<AxNode>, AxSnapshotIndex, String) {
    let (mut kept_nodes, rect_by_stable_key, extra_non_aria) =
        reconcile_ax_with_dom_geometry(ax_nodes, rects);

    let backend_by_stable: HashMap<String, Option<i64>> = prior_index
        .refs
        .values()
        .map(|r| (r.stable_key.clone(), r.backend_dom_node_id))
        .collect();

    let mut refs_map: HashMap<String, IndexedAxRef> = HashMap::new();
    let mut lines: Vec<String> = Vec::with_capacity(kept_nodes.len() + extra_non_aria.len());
    let mut ref_counter: usize = 0;

    for node in &mut kept_nodes {
        let dom_rect = rect_by_stable_key.get(&node.stable_key);
        let assign_ref = node.interactive || is_landmark_role(&node.role);
        node.ref_id = if assign_ref {
            ref_counter += 1;
            Some(format!("e{ref_counter}"))
        } else {
            None
        };

        if let Some(ref rid) = node.ref_id {
            let backend_dom_node_id = backend_by_stable
                .get(&node.stable_key)
                .copied()
                .flatten();
            refs_map.insert(
                rid.clone(),
                IndexedAxRef {
                    ref_id: rid.clone(),
                    backend_dom_node_id,
                    role: node.role.clone(),
                    name: node.name.clone(),
                    landmark: node.landmark.clone(),
                    value: node.value.clone(),
                    stable_key: node.stable_key.clone(),
                    interactive: node.interactive,
                    disabled: node.disabled,
                    in_viewport: dom_rect.map(|r| r.in_viewport).unwrap_or(true),
                    css_fallback: dom_rect.map(|r| r.css_selector.clone()),
                    rect: dom_rect.map(|r| (r.x, r.y, r.width, r.height)),
                },
            );
        }

        let indent = "  ".repeat(node.depth.min(8));
        let mut line = format!("{indent}- {}", node.role);
        if !node.name.is_empty() {
            line.push_str(&format!(" \"{}\"", truncate_chars(&node.name, 120)));
        }
        if let Some(ref rid) = node.ref_id {
            line.push_str(&format!(" [ref={rid}]"));
        }
        if let Some(ref val) = node.value {
            line.push_str(&format!(" val=\"{}\"", truncate_chars(val, 80)));
        }
        if node.disabled {
            line.push_str(" [disabled]");
        }
        if let Some(c) = node.checked {
            line.push_str(if c { " [checked]" } else { " [unchecked]" });
        }
        if let Some(e) = node.expanded {
            line.push_str(if e { " [expanded]" } else { " [collapsed]" });
        }
        lines.push(line);
    }

    for (ord, extra) in extra_non_aria.into_iter().enumerate() {
        ref_counter += 1;
        let rid = format!("e{ref_counter}");
        let clean_name = redact_sensitive_browser_text(&extra.name);
        let lm = extra.landmark.clone();
        let stable_key = AxNode::compute_stable_key(
            "top",
            lm.as_deref(),
            &extra.role,
            &clean_name,
            ord,
        );
        refs_map.insert(
            rid.clone(),
            IndexedAxRef {
                ref_id: rid.clone(),
                backend_dom_node_id: None,
                role: extra.role.clone(),
                name: clean_name.clone(),
                landmark: lm.clone(),
                value: None,
                stable_key: stable_key.clone(),
                interactive: true,
                disabled: false,
                in_viewport: extra.in_viewport,
                css_fallback: Some(extra.css_selector.clone()),
                rect: Some((extra.x, extra.y, extra.width, extra.height)),
            },
        );
        lines.push(format!(
            "  - {} \"{}\" [ref={rid}]",
            extra.role,
            truncate_chars(&clean_name, 120)
        ));
        kept_nodes.push(AxNode {
            ref_id: Some(rid),
            role: extra.role,
            name: clean_name,
            value: None,
            landmark: lm,
            frame_id: "top".to_string(),
            depth: 1,
            sibling_ordinal: ord,
            interactive: true,
            disabled: false,
            checked: None,
            expanded: None,
            stable_key,
        });
    }

    let (_, structure_hash) = kite_ctx::browser_cache::compute_ax_hashes(&kept_nodes);
    let header = if prior_index.title.trim().is_empty() {
        format!("RootWebArea \"{}\"", prior_index.url)
    } else {
        format!(
            "RootWebArea \"{}\" ({})",
            truncate_chars(&prior_index.title, 120),
            prior_index.url
        )
    };
    let mut full_text = String::with_capacity(header.len() + lines.len() * 48);
    full_text.push_str(&header);
    for l in &lines {
        full_text.push('\n');
        full_text.push_str(l);
    }

    let index = AxSnapshotIndex {
        url: prior_index.url.clone(),
        title: prior_index.title.clone(),
        structure_hash,
        landmark_keys: prior_index.landmark_keys.clone(),
        refs: refs_map,
        nodes: kept_nodes.clone(),
    };

    (kept_nodes, index, full_text)
}

/// Resolves a `@eN` ref, role+name, or locator spec against an `AxSnapshotIndex`.
pub fn resolve_locator_in_index<'a>(
    index: &'a AxSnapshotIndex,
    ref_or_selector: Option<&str>,
    locator: Option<&LocatorSpec>,
) -> Option<&'a IndexedAxRef> {
    if let Some(raw) = ref_or_selector {
        let cleaned = raw
            .trim()
            .trim_start_matches('@')
            .trim_start_matches("ref=");
        if let Some(found) = index.refs.get(cleaned) {
            return Some(found);
        }
    }
    if let Some(loc) = locator {
        if let Some(ref sk) = loc.stable_key {
            if let Some(found) = index.refs.values().find(|r| r.stable_key == *sk) {
                return Some(found);
            }
        }
        let target_role = loc.role.trim().to_ascii_lowercase();
        let target_name = loc.name.trim().to_ascii_lowercase();
        if let Some(found) = index.refs.values().find(|r| {
            r.role.eq_ignore_ascii_case(&target_role)
                && r.name.trim().to_ascii_lowercase() == target_name
                && loc
                    .landmark
                    .as_deref()
                    .is_none_or(|lm| r.landmark.as_deref() == Some(lm))
        }) {
            return Some(found);
        }
        if !target_name.is_empty() {
            if let Some(found) = index.refs.values().find(|r| {
                r.role.eq_ignore_ascii_case(&target_role)
                    && r.name.to_ascii_lowercase().contains(&target_name)
            }) {
                return Some(found);
            }
        }
    }
    None
}

