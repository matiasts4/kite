use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use kite_ctx::browser_cache::{
    compute_ax_hashes, redact_sensitive_browser_text, render_nodes_canonical, AxNode,
    BrowserReadMode, BrowserSnapshotInput, BrowserSnapshotOutcome,
};
use kite_ctx::browser_cost::BrowserCostOpInput;
use kite_ctx::browser_recipes::LocatorSpec;
use kite_ctx::error::Result;
use kite_ctx::tokens::estimate_tokens;
use kite_ctx::ContextEngine;

/// Filtering options applied to parsed Android accessibility/UI layouts.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct AndroidLayoutFilter {
    #[serde(default = "default_true")]
    pub on_screen_only: bool,
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub query: Option<String>,
    #[serde(default)]
    pub max_nodes: Option<usize>,
}

const fn default_true() -> bool {
    true
}

impl Default for AndroidLayoutFilter {
    fn default() -> Self {
        Self {
            on_screen_only: true,
            scope: None,
            query: None,
            max_nodes: None,
        }
    }
}

impl AndroidLayoutFilter {
    /// True when an explicit post-parse slice/search cap was requested beyond default off-screen culling.
    pub fn is_subset_active(&self) -> bool {
        self.scope
            .as_deref()
            .is_some_and(|s| !s.trim().is_empty())
            || self
                .query
                .as_deref()
                .is_some_and(|q| !q.trim().is_empty())
            || self.max_nodes.is_some()
    }
}

/// Interactive or semantic Android UI node indexed by `@aN`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AndroidElementRef {
    pub ref_id: String,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
    pub resource_id: Option<String>,
    pub content_desc: Option<String>,
    pub class_name: Option<String>,
    pub landmark: Option<String>,
    pub bounds: Option<(i32, i32, i32, i32)>,
    pub center: Option<(i32, i32)>,
    pub interactive: bool,
    pub scrollable: bool,
    pub disabled: bool,
    pub checked: Option<bool>,
    pub expanded: Option<bool>,
    pub off_screen: bool,
    pub stable_key: String,
    pub locator: LocatorSpec,
}

/// Canonical parse result derived from `android layout` JSON output.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AndroidLayoutParseResult {
    pub ax_nodes: Vec<AxNode>,
    pub elements: Vec<AndroidElementRef>,
    pub ref_map: HashMap<String, AndroidElementRef>,
    pub structure_hash: String,
    pub canonical_text: String,
    pub raw_json_tokens: usize,
    pub pruned_empty_wrappers: usize,
    pub hidden_off_screen: usize,
    pub total_raw_nodes: usize,
    #[serde(default, skip_serializing)]
    pub(crate) node_bounds: Vec<Option<(i32, i32, i32, i32)>>,
}

/// Request parameters for compressing and caching an Android screen layout snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AndroidSnapshotRequest {
    pub session_id: String,
    pub thread_id: Option<String>,
    pub device_serial: String,
    pub package_name: String,
    pub activity_name: String,
    pub raw_layout_json: String,
    pub mode: BrowserReadMode,
    pub fresh: bool,
    pub filter: AndroidLayoutFilter,
    pub agent: String,
    pub provider: String,
    pub model: String,
}

/// Compressed Android UI snapshot + cache/cost accounting returned to callers.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AndroidSnapshotOutput {
    pub origin: String,
    pub canonical_route: String,
    pub outcome: String,
    pub content: String,
    pub full_hash: String,
    pub structure_hash: String,
    pub chrome_hash: Option<String>,
    pub ccr_hash: Option<String>,
    pub raw_tokens: usize,
    pub delivered_tokens: usize,
    pub tokens_saved: usize,
    pub turn_index: usize,
    pub node_count: usize,
    pub ref_count: usize,
    pub pruned_empty_wrappers: usize,
    pub hidden_off_screen: usize,
    pub omitted_nodes: usize,
    pub parsed: AndroidLayoutParseResult,
}

#[derive(Debug, Clone)]
struct RawAndroidNode {
    depth: usize,
    class_name: Option<String>,
    text: String,
    content_desc: String,
    resource_id: Option<String>,
    interactions: Vec<String>,
    states: Vec<String>,
    enabled: bool,
    bounds: Option<(i32, i32, i32, i32)>,
    center: Option<(i32, i32)>,
    off_screen: bool,
    inferred_landmark: Option<String>,
}

fn str_prop(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    for key in keys {
        if let Some(s) = obj.get(*key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn bool_prop(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<bool> {
    for key in keys {
        if let Some(b) = obj.get(*key).and_then(Value::as_bool) {
            return Some(b);
        }
    }
    None
}

fn string_list_prop(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Vec<String> {
    let mut out = Vec::new();
    for key in keys {
        if let Some(arr) = obj.get(*key).and_then(Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    let norm = s.trim().to_ascii_lowercase();
                    if !norm.is_empty() && !out.contains(&norm) {
                        out.push(norm);
                    }
                }
            }
        }
    }
    out
}

/// Parse Android `[minX,minY][maxX,maxY]` bounds strings or numeric arrays/objects.
pub fn parse_android_bounds(val: &Value) -> Option<(i32, i32, i32, i32)> {
    if let Some(raw) = val.as_str() {
        let trimmed = raw.trim();
        let nums: Vec<i32> = trimmed
            .split(|c: char| !c.is_ascii_digit() && c != '-')
            .filter(|part| !part.is_empty())
            .filter_map(|part| part.parse::<i32>().ok())
            .collect();
        if nums.len() >= 4 {
            return Some((nums[0], nums[1], nums[2], nums[3]));
        }
        return None;
    }
    if let Some(arr) = val.as_array() {
        if arr.len() >= 4 {
            let x1 = arr[0].as_i64()? as i32;
            let y1 = arr[1].as_i64()? as i32;
            let x2 = arr[2].as_i64()? as i32;
            let y2 = arr[3].as_i64()? as i32;
            return Some((x1, y1, x2, y2));
        }
    }
    if let Some(obj) = val.as_object() {
        let x1 = obj.get("left").or_else(|| obj.get("minX")).and_then(Value::as_i64)? as i32;
        let y1 = obj.get("top").or_else(|| obj.get("minY")).and_then(Value::as_i64)? as i32;
        let x2 = obj.get("right").or_else(|| obj.get("maxX")).and_then(Value::as_i64)? as i32;
        let y2 = obj.get("bottom").or_else(|| obj.get("maxY")).and_then(Value::as_i64)? as i32;
        return Some((x1, y1, x2, y2));
    }
    None
}

/// Parse `[x,y]` center strings or `[x, y]` numeric arrays.
pub fn parse_android_center(val: &Value) -> Option<(i32, i32)> {
    if let Some(raw) = val.as_str() {
        let nums: Vec<i32> = raw
            .split(|c: char| !c.is_ascii_digit() && c != '-')
            .filter(|part| !part.is_empty())
            .filter_map(|part| part.parse::<i32>().ok())
            .collect();
        if nums.len() >= 2 {
            return Some((nums[0], nums[1]));
        }
        return None;
    }
    if let Some(arr) = val.as_array() {
        if arr.len() >= 2 {
            let x = arr[0].as_i64()? as i32;
            let y = arr[1].as_i64()? as i32;
            return Some((x, y));
        }
    }
    None
}

fn resource_id_leaf(resource_id: Option<&str>) -> Option<String> {
    let raw = resource_id?.trim();
    if raw.is_empty() {
        return None;
    }
    let after_slash = raw.rsplit('/').next().unwrap_or(raw);
    let leaf = after_slash.rsplit(':').next().unwrap_or(after_slash).trim();
    if leaf.is_empty() {
        None
    } else {
        Some(leaf.to_string())
    }
}

fn detect_dialog_class_or_id(class_name: Option<&str>, resource_id: Option<&str>) -> bool {
    let cls = class_name.unwrap_or("").to_ascii_lowercase();
    let rid = resource_id.unwrap_or("").to_ascii_lowercase();
    cls.contains("dialog")
        || cls.contains("bottomsheet")
        || cls.contains("modal")
        || cls.contains("popupwindow")
        || rid.contains("dialog")
        || rid.contains("bottom_sheet")
        || rid.contains("modal")
}

fn detect_nav_class_or_id(class_name: Option<&str>, resource_id: Option<&str>) -> bool {
    let cls = class_name.unwrap_or("").to_ascii_lowercase();
    let rid = resource_id.unwrap_or("").to_ascii_lowercase();
    cls.contains("bottomnavigation")
        || cls.contains("navigationbarview")
        || cls.contains("navigationview")
        || cls.contains("tablayout")
        || rid.contains("nav_bar")
        || rid.contains("bottom_nav")
        || rid.contains("bottom_navigation")
        || rid.contains("navigation_bar")
        || rid.contains("tab_bar")
}

fn detect_banner_class_or_id(class_name: Option<&str>, resource_id: Option<&str>) -> bool {
    let cls = class_name.unwrap_or("").to_ascii_lowercase();
    let rid = resource_id.unwrap_or("").to_ascii_lowercase();
    cls.contains("toolbar")
        || cls.contains("actionbar")
        || cls.contains("appbarlayout")
        || rid.contains("toolbar")
        || rid.contains("action_bar")
        || rid.contains("top_app_bar")
        || rid.contains("app_bar")
}

fn is_sensitive_android_label(
    text: &str,
    content_desc: &str,
    resource_id: Option<&str>,
    interactions: &[String],
) -> bool {
    if interactions.iter().any(|i| i == "password") {
        return true;
    }
    let hay = format!(
        "{} {} {}",
        text,
        content_desc,
        resource_id.unwrap_or("")
    )
    .to_ascii_lowercase();
    const NEEDLES: &[&str] = &[
        "password",
        "passwd",
        "passcode",
        "pin_input",
        "pin_code",
        "otp",
        "cvv",
        "cvc",
        "api_key",
        "apikey",
        "token",
        "secret",
        "credit_card",
        "card_number",
    ];
    NEEDLES.iter().any(|n| hay.contains(n))
}

fn map_android_role(class_name: Option<&str>, interactions: &[String], states: &[String]) -> String {
    let cls = class_name.unwrap_or("").to_ascii_lowercase();
    let leaf = cls.rsplit('.').next().unwrap_or(&cls);

    if leaf.contains("edittext") || leaf.contains("autocompletetextview") || interactions.iter().any(|i| i == "password") {
        return "textbox".to_string();
    }
    if leaf.contains("switch") || leaf.contains("togglebutton") {
        return "switch".to_string();
    }
    if leaf.contains("checkbox") {
        return "checkbox".to_string();
    }
    if leaf.contains("radiobutton") {
        return "radio".to_string();
    }
    if leaf.contains("tablayout$tabview") || leaf.contains("navigationbaritemview") || leaf.ends_with("tab") {
        return "tab".to_string();
    }
    if leaf.contains("webview") {
        return "webview".to_string();
    }
    if leaf.contains("recyclerview") || leaf.contains("listview") || leaf.contains("scrollview") {
        return "list".to_string();
    }
    if leaf.contains("button") || leaf.contains("floatingactionbutton") {
        return "button".to_string();
    }
    if leaf.contains("imageview") || leaf.contains("image") {
        return if interactions.iter().any(|i| i == "clickable") {
            "button".to_string()
        } else {
            "image".to_string()
        };
    }
    if leaf.contains("textview") {
        return if interactions.iter().any(|i| i == "clickable" || i == "long-clickable") {
            "button".to_string()
        } else {
            "text".to_string()
        };
    }
    if interactions.iter().any(|i| i == "checkable") || states.iter().any(|s| s == "checked") {
        return "checkbox".to_string();
    }
    if interactions.iter().any(|i| i == "clickable" || i == "long-clickable") {
        return "button".to_string();
    }
    if interactions.iter().any(|i| i == "scrollable") {
        return "list".to_string();
    }
    if interactions.iter().any(|i| i == "focusable") && leaf.contains("input") {
        return "textbox".to_string();
    }
    "group".to_string()
}

fn collect_android_nodes_from_value(
    val: &Value,
    depth: usize,
    inherited_landmark: Option<&str>,
    out: &mut Vec<RawAndroidNode>,
) {
    match val {
        Value::Array(items) => {
            for item in items {
                collect_android_nodes_from_value(item, depth, inherited_landmark, out);
            }
        }
        Value::Object(obj) => {
            if let Some(hierarchy) = obj.get("hierarchy") {
                collect_android_nodes_from_value(hierarchy, depth, inherited_landmark, out);
                return;
            }
            if let Some(elements) = obj.get("elements").or_else(|| obj.get("nodes")) {
                if !obj.contains_key("class") && !obj.contains_key("className") && !obj.contains_key("bounds") {
                    collect_android_nodes_from_value(elements, depth, inherited_landmark, out);
                    return;
                }
            }

            let class_name = str_prop(obj, &["class", "className"]);
            let resource_id = str_prop(obj, &["resourceId", "resource_id", "id"]);
            let text = str_prop(obj, &["text"]).unwrap_or_default();
            let content_desc = str_prop(
                obj,
                &["contentDesc", "content_desc", "contentDescription", "description"],
            )
            .unwrap_or_default();

            let mut interactions = string_list_prop(obj, &["interactions"]);
            for (flag, name) in [
                ("clickable", "clickable"),
                ("checkable", "checkable"),
                ("focusable", "focusable"),
                ("scrollable", "scrollable"),
                ("longClickable", "long-clickable"),
                ("long-clickable", "long-clickable"),
                ("password", "password"),
            ] {
                if bool_prop(obj, &[flag]) == Some(true)
                    && !interactions.iter().any(|i| i == name)
                {
                    interactions.push(name.to_string());
                }
            }

            let mut states = string_list_prop(obj, &["state", "states"]);
            for flag in ["checked", "focused", "selected"] {
                if bool_prop(obj, &[flag]) == Some(true) && !states.iter().any(|s| s == flag) {
                    states.push(flag.to_string());
                }
            }

            let enabled = bool_prop(obj, &["enabled"])
                .unwrap_or_else(|| !bool_prop(obj, &["disabled"]).unwrap_or(false));
            let bounds = obj.get("bounds").and_then(parse_android_bounds);
            let center = obj
                .get("center")
                .and_then(parse_android_center)
                .or_else(|| bounds.map(|(x1, y1, x2, y2)| ((x1 + x2) / 2, (y1 + y2) / 2)));
            let off_screen =
                bool_prop(obj, &["off-screen", "offScreen", "off_screen"]).unwrap_or(false);

            let explicit_landmark = if detect_dialog_class_or_id(
                class_name.as_deref(),
                resource_id.as_deref(),
            ) {
                Some("dialog")
            } else if detect_banner_class_or_id(class_name.as_deref(), resource_id.as_deref()) {
                Some("banner")
            } else if detect_nav_class_or_id(class_name.as_deref(), resource_id.as_deref()) {
                Some("navigation")
            } else {
                None
            };
            let next_inherited = explicit_landmark.or(inherited_landmark);

            out.push(RawAndroidNode {
                depth,
                class_name,
                text,
                content_desc,
                resource_id,
                interactions,
                states,
                enabled,
                bounds,
                center,
                off_screen,
                inferred_landmark: next_inherited.map(str::to_string),
            });

            if let Some(children) = obj
                .get("children")
                .or_else(|| obj.get("nodes"))
                .or_else(|| obj.get("elements"))
            {
                collect_android_nodes_from_value(children, depth + 1, next_inherited, out);
            }
        }
        _ => {}
    }
}

/// Normalize raw `android layout` JSON into pruned canonical [`AxNode`] entries and `@aN` element refs.
pub fn parse_android_layout_json(
    raw_json: &str,
    package_name: &str,
    activity_name: &str,
    filter: &AndroidLayoutFilter,
) -> std::result::Result<AndroidLayoutParseResult, String> {
    let trimmed = raw_json.trim();
    if trimmed.is_empty() {
        return Err("Empty Android layout JSON.".to_string());
    }
    let parsed: Value = serde_json::from_str(trimmed)
        .map_err(|e| format!("Invalid Android layout JSON: {e}"))?;

    let mut raw_nodes = Vec::new();
    collect_android_nodes_from_value(&parsed, 0, None, &mut raw_nodes);
    let total_raw_nodes = raw_nodes.len();

    let max_y2 = raw_nodes
        .iter()
        .filter_map(|n| n.bounds.map(|b| b.3))
        .max()
        .filter(|&y| y > 0)
        .unwrap_or(2400);
    let banner_cutoff = (max_y2 * 12) / 100;
    let nav_cutoff = (max_y2 * 85) / 100;

    let pkg_scope = if package_name.trim().is_empty() {
        activity_name.trim()
    } else {
        package_name.trim()
    };

    let mut pruned_empty_wrappers = 0usize;
    let mut hidden_off_screen = 0usize;
    let mut ax_nodes = Vec::new();
    let mut node_bounds = Vec::new();
    let mut elements = Vec::new();
    let mut ref_map = HashMap::new();
    let mut ordinals: HashMap<(String, String, String, String), usize> = HashMap::new();
    let mut next_ref = 1usize;

    for raw in raw_nodes {
        let mut landmark = raw.inferred_landmark.clone();
        if landmark.is_none() {
            if let Some((_, y1, _, y2)) = raw.bounds {
                if y2 <= banner_cutoff && y2 > 0 {
                    landmark = Some("banner".to_string());
                } else if y1 >= nav_cutoff {
                    landmark = Some("navigation".to_string());
                }
            }
        }
        let landmark_str = landmark.unwrap_or_else(|| "main".to_string());
        let role = map_android_role(
            raw.class_name.as_deref(),
            &raw.interactions,
            &raw.states,
        );

        let has_semantic_payload = !raw.text.is_empty()
            || !raw.content_desc.is_empty()
            || raw.resource_id.is_some()
            || !raw.interactions.is_empty()
            || role == "webview";
        if !has_semantic_payload {
            pruned_empty_wrappers += 1;
            continue;
        }
        // Generic empty wrapper containers that only have an id (like `android:id/content`)
        // without text, contentDesc, or interactions also add pure structural noise.
        if role == "group" && raw.text.is_empty() && raw.content_desc.is_empty() && raw.interactions.is_empty() {
            pruned_empty_wrappers += 1;
            continue;
        }

        if filter.on_screen_only && raw.off_screen {
            hidden_off_screen += 1;
            continue;
        }

        let sensitive = is_sensitive_android_label(
            &raw.text,
            &raw.content_desc,
            raw.resource_id.as_deref(),
            &raw.interactions,
        );

        let id_leaf = resource_id_leaf(raw.resource_id.as_deref());
        let clean_text = if sensitive && !raw.text.is_empty() {
            "[REDACTED]".to_string()
        } else {
            redact_sensitive_browser_text(&raw.text)
        };
        let clean_desc = redact_sensitive_browser_text(&raw.content_desc);

        let (name, value) = if role == "textbox" {
            let label = if !clean_desc.is_empty() {
                clean_desc.clone()
            } else if let Some(ref leaf) = id_leaf {
                leaf.clone()
            } else {
                String::new()
            };
            let val = if clean_text.is_empty() {
                None
            } else {
                Some(clean_text.clone())
            };
            (label, val)
        } else {
            let display = if !clean_text.is_empty() {
                clean_text.clone()
            } else if !clean_desc.is_empty() {
                clean_desc.clone()
            } else {
                id_leaf.clone().unwrap_or_default()
            };
            (display, None)
        };

        let interactive = raw
            .interactions
            .iter()
            .any(|i| i != "scrollable")
            || matches!(
                role.as_str(),
                "button" | "textbox" | "checkbox" | "switch" | "radio" | "tab"
            );
        let scrollable = raw.interactions.iter().any(|i| i == "scrollable") || role == "list";
        let disabled = !raw.enabled;
        let checked = if matches!(role.as_str(), "checkbox" | "switch" | "radio") {
            Some(raw.states.iter().any(|s| s == "checked"))
        } else {
            None
        };
        let expanded = if raw.states.iter().any(|s| s == "expanded") {
            Some(true)
        } else {
            None
        };

        let ref_id = if interactive || scrollable || center_usable(raw.center, &raw.interactions) {
            let id = format!("@a{next_ref}");
            next_ref += 1;
            Some(id)
        } else {
            None
        };

        let key_identity = raw
            .resource_id
            .as_deref()
            .filter(|_| !name.is_empty() || id_leaf.is_some())
            .unwrap_or(&name);
        let ord_key = (
            pkg_scope.to_string(),
            landmark_str.clone(),
            role.clone(),
            key_identity.to_string(),
        );
        let sibling_ordinal = {
            let entry = ordinals.entry(ord_key).or_insert(0);
            let cur = *entry;
            *entry += 1;
            cur
        };
        let stable_key = AxNode::compute_stable_key(
            pkg_scope,
            Some(&landmark_str),
            &role,
            key_identity,
            sibling_ordinal,
        );

        let depth = raw.depth;
        let ax_node = AxNode {
            ref_id: ref_id.clone(),
            role: role.clone(),
            name: name.clone(),
            value: value.clone(),
            landmark: Some(landmark_str.clone()),
            frame_id: pkg_scope.to_string(),
            depth,
            sibling_ordinal,
            interactive,
            disabled,
            checked,
            expanded,
            stable_key: stable_key.clone(),
        };
        ax_nodes.push(ax_node);
        node_bounds.push(raw.bounds);

        if let Some(ref assigned_ref) = ref_id {
            let elem = AndroidElementRef {
                ref_id: assigned_ref.clone(),
                role: role.clone(),
                name: name.clone(),
                value,
                resource_id: raw.resource_id.clone(),
                content_desc: if clean_desc.is_empty() {
                    None
                } else {
                    Some(clean_desc)
                },
                class_name: raw.class_name,
                landmark: Some(landmark_str.clone()),
                bounds: raw.bounds,
                center: raw.center,
                interactive,
                scrollable,
                disabled,
                checked,
                expanded,
                off_screen: raw.off_screen,
                stable_key: stable_key.clone(),
                locator: LocatorSpec {
                    role,
                    name,
                    landmark: Some(landmark_str),
                    stable_key: Some(stable_key),
                    css_fallback: raw.resource_id,
                },
            };
            ref_map.insert(assigned_ref.clone(), elem.clone());
            elements.push(elem);
        }
    }

    let (_, structure_hash) = compute_ax_hashes(&ax_nodes);
    let canonical_text = render_nodes_canonical(&ax_nodes);
    let raw_json_tokens = estimate_tokens(trimmed).max(1);

    Ok(AndroidLayoutParseResult {
        ax_nodes,
        elements,
        ref_map,
        structure_hash,
        canonical_text,
        raw_json_tokens,
        pruned_empty_wrappers,
        hidden_off_screen,
        total_raw_nodes,
        node_bounds,
    })
}

fn center_usable(center: Option<(i32, i32)>, interactions: &[String]) -> bool {
    center.is_some() && !interactions.is_empty()
}

fn bounds_contains(outer: (i32, i32, i32, i32), inner: (i32, i32, i32, i32)) -> bool {
    inner.0 >= outer.0 - 2
        && inner.1 >= outer.1 - 2
        && inner.2 <= outer.2 + 2
        && inner.3 <= outer.3 + 2
}

fn filter_android_ax_nodes(
    nodes: &[AxNode],
    node_bounds: &[Option<(i32, i32, i32, i32)>],
    filter: &AndroidLayoutFilter,
) -> (Vec<AxNode>, usize) {
    let scope_norm = filter
        .scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase());
    let query_norm = filter
        .query
        .as_deref()
        .map(str::trim)
        .filter(|q| !q.is_empty())
        .map(|q| q.to_ascii_lowercase());

    let mut matched: Vec<AxNode> = if let Some(ref sc) = scope_norm {
        if sc.starts_with("@a") {
            let mut in_sub = false;
            let mut root_depth = 0usize;
            let mut root_bounds: Option<(i32, i32, i32, i32)> = None;
            let mut slice = Vec::new();
            for (idx, n) in nodes.iter().enumerate() {
                if n.ref_id.as_deref().is_some_and(|r| r.eq_ignore_ascii_case(sc)) {
                    in_sub = true;
                    root_depth = n.depth;
                    root_bounds = node_bounds.get(idx).copied().flatten();
                    slice.push(n.clone());
                    continue;
                }
                if in_sub {
                    if n.depth > root_depth {
                        slice.push(n.clone());
                    } else if n.depth == root_depth {
                        let child_inside = root_bounds
                            .zip(node_bounds.get(idx).copied().flatten())
                            .is_some_and(|(outer, inner)| bounds_contains(outer, inner));
                        if child_inside {
                            slice.push(n.clone());
                        } else {
                            break;
                        }
                    } else {
                        break;
                    }
                }
            }
            slice
        } else {
            nodes
                .iter()
                .filter(|n| {
                    n.landmark
                        .as_deref()
                        .is_some_and(|lm| lm.eq_ignore_ascii_case(sc))
                })
                .cloned()
                .collect()
        }
    } else {
        nodes.to_vec()
    };

    if let Some(ref q) = query_norm {
        matched.retain(|n| {
            n.name.to_ascii_lowercase().contains(q)
                || n.role.to_ascii_lowercase().contains(q)
                || n.value
                    .as_deref()
                    .is_some_and(|v| v.to_ascii_lowercase().contains(q))
        });
    }

    let total = matched.len();
    let mut omitted = 0usize;
    if let Some(cap) = filter.max_nodes {
        let clamped = cap.clamp(10, 400);
        if total > clamped {
            omitted = total - clamped;
            matched.truncate(clamped);
        }
    }
    (matched, omitted)
}

/// Compress and store an Android screen layout via `kite-ctx`, emitting stubs, semantic diffs,
/// chrome-stripped layouts, or scoped slices with full telemetry and `BrowserCostStore` attribution.
pub fn ingest_android_layout(
    engine: &ContextEngine,
    req: &AndroidSnapshotRequest,
) -> Result<AndroidSnapshotOutput> {
    let pkg = req.package_name.trim();
    let safe_pkg = if pkg.is_empty() { "unknown.app" } else { pkg };
    let act = req.activity_name.trim().trim_start_matches('/');
    let safe_act = if act.is_empty() { "Main" } else { act };
    let url = format!("android://{safe_pkg}/{safe_act}");

    let parsed = parse_android_layout_json(&req.raw_layout_json, safe_pkg, safe_act, &req.filter)
        .map_err(|e| kite_ctx::error::CtxError::InvalidInput(e))?;

    let origin = format!("android://{safe_pkg}");
    let canonical_route = url.clone();
    let raw_tokens = parsed.raw_json_tokens;
    let tab_id = if req.device_serial.trim().is_empty() {
        "android-default"
    } else {
        req.device_serial.trim()
    };

    if req.filter.is_subset_active() {
        let (mut filtered_nodes, omitted) =
            filter_android_ax_nodes(&parsed.ax_nodes, &parsed.node_bounds, &req.filter);
        let scope_targets_chrome = req
            .filter
            .scope
            .as_deref()
            .is_some_and(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "banner" | "navigation"));
        if scope_targets_chrome {
            for node in &mut filtered_nodes {
                node.landmark = Some("main".to_string());
            }
        }
        let scope_key = format!(
            "scope={}|q={}|max={}",
            req.filter.scope.as_deref().unwrap_or(""),
            req.filter.query.as_deref().unwrap_or(""),
            req.filter
                .max_nodes
                .map(|m| m.to_string())
                .unwrap_or_default()
        );
        let scoped_url = format!("{url}#scoped");
        let snapshot_input = BrowserSnapshotInput {
            session_id: req.session_id.clone(),
            tab_id: format!("{tab_id}|{scope_key}"),
            url: scoped_url,
            title: Some(format!("{safe_pkg}/{safe_act}")),
            raw_text: String::new(),
            nodes: Some(filtered_nodes.clone()),
            mode: req.mode,
            fresh: req.fresh,
            agent: req.agent.clone(),
            provider: req.provider.clone(),
            model: req.model.clone(),
        };
        let res = engine.browser_cache().ingest_snapshot_for_channel(
            &snapshot_input,
            engine.ccr(),
            engine.ledger(),
            "android",
            Some(raw_tokens),
        )?;

        let (outcome_str, is_ax_stub, is_ax_diff, is_chrome_strip) = match res.outcome {
            BrowserSnapshotOutcome::UnchangedStub => ("unchanged_stub", true, false, false),
            BrowserSnapshotOutcome::SemanticDelta => ("semantic_delta", false, true, false),
            BrowserSnapshotOutcome::ChromeStrippedFull => ("scoped", false, false, true),
            BrowserSnapshotOutcome::Full => ("scoped", false, false, false),
        };
        let mut content = res.text;
        let full_ccr_hash = if omitted > 0 && !parsed.canonical_text.trim().is_empty() {
            let preview: String = parsed.canonical_text.chars().take(240).collect();
            engine
                .ccr()
                .put(&parsed.canonical_text, &preview, "android_layout", &canonical_route)
                .ok()
        } else {
            res.ccr_hash.clone()
        };
        if omitted > 0 && !is_ax_stub {
            let ccr_tag = full_ccr_hash
                .as_deref()
                .map(|h| format!(" — <<ccr:{h}>>"))
                .unwrap_or_default();
            content.push_str(&format!("\n... [+{omitted} omitted nodes{ccr_tag}]"));
        }
        let delivered_tokens = if omitted > 0 && !is_ax_stub {
            estimate_tokens(&content).max(res.delivered_tokens)
        } else {
            res.delivered_tokens
        };
        let tokens_saved = raw_tokens.saturating_sub(delivered_tokens);

        let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
            session_id: req.session_id.clone(),
            thread_id: req.thread_id.clone(),
            agent: req.agent.clone(),
            provider: req.provider.clone(),
            model: req.model.clone(),
            origin: origin.clone(),
            op_kind: format!("android_{outcome_str}"),
            raw_tokens,
            delivered_tokens,
            is_ax_stub,
            is_ax_diff,
            is_chrome_strip,
            ..Default::default()
        });

        return Ok(AndroidSnapshotOutput {
            origin,
            canonical_route,
            outcome: outcome_str.to_string(),
            content,
            full_hash: res.full_hash,
            structure_hash: parsed.structure_hash.clone(),
            chrome_hash: res.chrome_hash,
            ccr_hash: full_ccr_hash,
            raw_tokens,
            delivered_tokens,
            tokens_saved,
            turn_index: res.turn_index,
            node_count: filtered_nodes.len(),
            ref_count: parsed.elements.len(),
            pruned_empty_wrappers: parsed.pruned_empty_wrappers,
            hidden_off_screen: parsed.hidden_off_screen,
            omitted_nodes: omitted,
            parsed,
        });
    }

    let snapshot_input = BrowserSnapshotInput {
        session_id: req.session_id.clone(),
        tab_id: tab_id.to_string(),
        url,
        title: Some(format!("{safe_pkg}/{safe_act}")),
        raw_text: String::new(),
        nodes: Some(parsed.ax_nodes.clone()),
        mode: req.mode,
        fresh: req.fresh,
        agent: req.agent.clone(),
        provider: req.provider.clone(),
        model: req.model.clone(),
    };

    let res = engine.browser_cache().ingest_snapshot_for_channel(
        &snapshot_input,
        engine.ccr(),
        engine.ledger(),
        "android",
        Some(raw_tokens),
    )?;

    let (outcome_str, is_ax_stub, is_ax_diff, is_chrome_strip) = match res.outcome {
        BrowserSnapshotOutcome::UnchangedStub => ("unchanged_stub", true, false, false),
        BrowserSnapshotOutcome::SemanticDelta => ("semantic_delta", false, true, false),
        BrowserSnapshotOutcome::ChromeStrippedFull => ("chrome_stripped", false, false, true),
        BrowserSnapshotOutcome::Full => ("full", false, false, false),
    };

    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: req.session_id.clone(),
        thread_id: req.thread_id.clone(),
        agent: req.agent.clone(),
        provider: req.provider.clone(),
        model: req.model.clone(),
        origin: res.origin.clone(),
        op_kind: format!("android_{outcome_str}"),
        raw_tokens: res.raw_tokens,
        delivered_tokens: res.delivered_tokens,
        is_ax_stub,
        is_ax_diff,
        is_chrome_strip,
        ..Default::default()
    });

    let content = match res.outcome {
        BrowserSnapshotOutcome::ChromeStrippedFull | BrowserSnapshotOutcome::Full
            if !res.text.starts_with("AndroidScreen ") =>
        {
            format!("AndroidScreen \"{safe_pkg}/{safe_act}\"\n{}", res.text)
        }
        _ => res.text,
    };

    Ok(AndroidSnapshotOutput {
        origin: res.origin,
        canonical_route: res.canonical_route,
        outcome: outcome_str.to_string(),
        content,
        full_hash: res.full_hash,
        structure_hash: res.structure_hash,
        chrome_hash: res.chrome_hash,
        ccr_hash: res.ccr_hash,
        raw_tokens: res.raw_tokens,
        delivered_tokens: res.delivered_tokens,
        tokens_saved: res.tokens_saved,
        turn_index: res.turn_index,
        node_count: res.node_count,
        ref_count: parsed.elements.len(),
        pruned_empty_wrappers: parsed.pruned_empty_wrappers,
        hidden_off_screen: parsed.hidden_off_screen,
        omitted_nodes: 0,
        parsed,
    })
}

/// Returns `true` when `ref_str` is a valid Android UI element ref (`@aN`).
pub fn is_valid_android_ref(ref_str: &str) -> bool {
    let trimmed = ref_str.trim();
    trimmed.starts_with("@a")
        && trimmed.len() >= 3
        && trimmed[2..].chars().all(|c| c.is_ascii_digit())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_screen_json(
        title: &str,
        status_text: &str,
        password_val: &str,
        include_dialog: bool,
        include_offscreen: bool,
    ) -> String {
        let mut nodes = vec![
            // Top toolbar (banner)
            json!({ "class": "android.widget.FrameLayout", "bounds": "[0,0][1080,2400]" }),
            json!({ "class": "androidx.appcompat.widget.Toolbar", "resourceId": "dev.kite.mobile:id/toolbar", "bounds": "[0,0][1080,180]" }),
            json!({ "class": "android.widget.ImageButton", "contentDesc": "Navigate up", "interactions": ["clickable"], "bounds": "[16,40][112,136]" }),
            json!({ "class": "android.widget.TextView", "text": title, "bounds": "[128,54][600,122]" }),
            json!({ "class": "android.widget.ImageButton", "contentDesc": "Settings", "interactions": ["clickable"], "bounds": "[950,40][1060,136]" }),
            // Empty decorative wrapper nodes (must be pruned)
            json!({ "class": "android.widget.LinearLayout", "bounds": "[0,180][1080,2100]" }),
            json!({ "class": "android.view.ViewGroup", "resourceId": "android:id/content", "bounds": "[0,180][1080,2100]" }),
            // Main body content
            json!({ "class": "android.widget.TextView", "text": status_text, "bounds": "[48,260][1032,330]" }),
            json!({ "class": "android.widget.EditText", "resourceId": "dev.kite.mobile:id/server_url", "contentDesc": "Server URL", "text": "http://192.168.1.17:17420", "interactions": ["clickable", "focusable"], "bounds": "[48,380][1032,500]" }),
            json!({ "class": "android.widget.EditText", "resourceId": "dev.kite.mobile:id/user_password", "contentDesc": "Password", "text": password_val, "interactions": ["clickable", "focusable", "password"], "bounds": "[48,540][1032,660]" }),
            json!({ "class": "android.widget.Button", "text": "Connect", "resourceId": "dev.kite.mobile:id/connect_btn", "interactions": ["clickable"], "bounds": "[48,700][1032,820]" }),
        ];

        for i in 1..=12 {
            nodes.push(json!({
                "class": "android.widget.TextView",
                "text": format!("Workspace Item #{i}"),
                "interactions": ["clickable"],
                "bounds": format!("[48,{}][1032,{}]", 840 + i * 70, 900 + i * 70)
            }));
        }

        if include_offscreen {
            nodes.push(json!({
                "class": "android.widget.Button",
                "text": "Below Fold Archive",
                "interactions": ["clickable"],
                "off-screen": true,
                "bounds": "[48,2500][1032,2620]"
            }));
        }

        if include_dialog {
            nodes.push(json!({
                "class": "androidx.appcompat.app.AlertDialog",
                "resourceId": "dev.kite.mobile:id/confirm_dialog",
                "bounds": "[80,700][1000,1500]",
                "children": [
                    { "class": "android.widget.TextView", "text": "Pair Desktop?", "bounds": "[120,760][960,840]" },
                    { "class": "android.widget.Button", "text": "Confirm Pair", "interactions": ["clickable"], "bounds": "[560,1360][940,1460]" },
                    { "class": "android.widget.Button", "text": "Cancel", "interactions": ["clickable"], "bounds": "[140,1360][480,1460]" }
                ]
            }));
        }

        // Bottom navigation bar
        nodes.push(json!({
            "class": "com.google.android.material.bottomnavigation.BottomNavigationView",
            "resourceId": "dev.kite.mobile:id/bottom_nav",
            "bounds": "[0,2140][1080,2400]",
            "children": [
                { "class": "android.widget.FrameLayout", "contentDesc": "Home", "interactions": ["clickable"], "bounds": "[0,2140][216,2400]" },
                { "class": "android.widget.FrameLayout", "contentDesc": "Threads", "interactions": ["clickable"], "state": ["selected"], "bounds": "[216,2140][432,2400]" },
                { "class": "android.widget.FrameLayout", "contentDesc": "Agents", "interactions": ["clickable"], "bounds": "[432,2140][648,2400]" },
                { "class": "android.widget.FrameLayout", "contentDesc": "Diffs", "interactions": ["clickable"], "bounds": "[648,2140][864,2400]" },
                { "class": "android.widget.FrameLayout", "contentDesc": "Settings", "interactions": ["clickable"], "bounds": "[864,2140][1080,2400]" }
            ]
        }));

        Value::Array(nodes).to_string()
    }

    #[test]
    fn parses_flat_and_tree_prunes_wrappers_redacts_passwords_and_assigns_refs() {
        let json = sample_screen_json("Kite Remote", "Disconnected", "super-secret-123", false, true);
        let parsed = parse_android_layout_json(
            &json,
            "dev.kite.mobile",
            "MainActivity",
            &AndroidLayoutFilter::default(),
        )
        .expect("parses layout");

        assert_eq!(parsed.pruned_empty_wrappers, 5);
        assert_eq!(parsed.hidden_off_screen, 1);
        assert!(!parsed.canonical_text.contains("super-secret-123"));
        assert!(parsed.canonical_text.contains("[REDACTED]"));
        assert!(parsed.elements.iter().all(|e| is_valid_android_ref(&e.ref_id)));
        let connect = parsed
            .elements
            .iter()
            .find(|e| e.name == "Connect")
            .expect("connect button indexed");
        assert_eq!(connect.center, Some((540, 760)));
        assert_eq!(
            connect.locator.css_fallback.as_deref(),
            Some("dev.kite.mobile:id/connect_btn")
        );

        let unfiltered = parse_android_layout_json(
            &json,
            "dev.kite.mobile",
            "MainActivity",
            &AndroidLayoutFilter {
                on_screen_only: false,
                ..Default::default()
            },
        )
        .expect("parses unfiltered");
        assert_eq!(unfiltered.hidden_off_screen, 0);
        assert!(unfiltered
            .canonical_text
            .contains("Below Fold Archive"));
    }

    #[test]
    fn compresses_repeated_reads_emits_diffs_factors_chrome_and_filters_cost_summary() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let make_req = |activity: &str, json: String, filter: AndroidLayoutFilter| AndroidSnapshotRequest {
            session_id: "and-bench".to_string(),
            thread_id: Some("thread-1".to_string()),
            device_serial: "emulator-5554".to_string(),
            package_name: "dev.kite.mobile".to_string(),
            activity_name: activity.to_string(),
            raw_layout_json: json,
            mode: BrowserReadMode::Auto,
            fresh: false,
            filter,
            agent: "android-agent".to_string(),
            provider: "antigravity".to_string(),
            model: "gemini-4-hydrogen".to_string(),
        };

        let mut total_raw = 0usize;
        let mut total_delivered = 0usize;
        let mut record = |out: AndroidSnapshotOutput| {
            total_raw += out.raw_tokens;
            total_delivered += out.delivered_tokens;
            out
        };

        // Turn 1: initial MainActivity render
        let s1 = sample_screen_json("Kite Remote", "Disconnected", "pass1", false, true);
        let r1 = record(
            ingest_android_layout(&engine, &make_req("MainActivity", s1.clone(), AndroidLayoutFilter::default()))
                .unwrap(),
        );
        assert_eq!(r1.outcome, "full");
        assert!(r1.delivered_tokens < r1.raw_tokens);

        // Turn 2: unchanged re-read -> unchanged_stub
        let r2 = record(
            ingest_android_layout(&engine, &make_req("MainActivity", s1.clone(), AndroidLayoutFilter::default()))
                .unwrap(),
        );
        assert_eq!(r2.outcome, "unchanged_stub");
        assert!(r2.content.contains("[Unchanged #1"));

        // Turn 3: state update -> semantic_delta
        let s2 = sample_screen_json("Kite Remote", "Connected to Studio", "pass1", false, false);
        let r3 = record(
            ingest_android_layout(&engine, &make_req("MainActivity", s2.clone(), AndroidLayoutFilter::default()))
                .unwrap(),
        );
        assert_eq!(r3.outcome, "semantic_delta");
        assert!(r3.content.contains("Connected to Studio"));

        // Turn 4: dialog opens -> semantic_delta including modal items
        let s3 = sample_screen_json("Kite Remote", "Connected to Studio", "pass1", true, false);
        let r4 = record(
            ingest_android_layout(&engine, &make_req("MainActivity", s3, AndroidLayoutFilter::default()))
                .unwrap(),
        );
        assert_eq!(r4.outcome, "semantic_delta");
        assert!(r4.content.contains("Confirm Pair"));

        // Turn 5: dialog closes -> Restored base layer stub (#2 because Turn 2 hit Unchanged #1)
        let r5 = record(
            ingest_android_layout(&engine, &make_req("MainActivity", s2, AndroidLayoutFilter::default()))
                .unwrap(),
        );
        assert_eq!(r5.outcome, "unchanged_stub");
        assert!(r5.content.contains("Restored #2"));

        // Turn 6: navigate to SettingsActivity sharing same app toolbar & bottom_nav -> chrome_stripped
        let settings_screen = sample_screen_json("Kite Remote", "Notifications enabled", "pass1", false, false);
        let r6 = record(
            ingest_android_layout(
                &engine,
                &make_req("SettingsActivity", settings_screen, AndroidLayoutFilter::default()),
            )
            .unwrap(),
        );
        assert_eq!(r6.outcome, "chrome_stripped");
        assert!(r6.content.contains("[chrome:"));

        // Scoped read filter test
        let r7 = ingest_android_layout(
            &engine,
            &make_req(
                "MainActivity",
                s1,
                AndroidLayoutFilter {
                    on_screen_only: true,
                    scope: Some("banner".to_string()),
                    query: None,
                    max_nodes: Some(10),
                },
            ),
        )
        .unwrap();
        assert_eq!(r7.outcome, "scoped");
        assert!(r7.content.contains("Navigate up"));

        let savings_pct = ((total_raw - total_delivered) as f64 / total_raw as f64) * 100.0;
        assert!(
            savings_pct >= 75.0,
            "expected >=75% token reduction across Android screen sequence, got {savings_pct:.1}% (raw={total_raw}, delivered={total_delivered})"
        );

        // Record a separate browser run and confirm android:// cost summary isolates Android runs.
        engine
            .browser_cost()
            .record_op(&BrowserCostOpInput {
                session_id: "web-session".to_string(),
                origin: "http://localhost:5173".to_string(),
                op_kind: "snapshot".to_string(),
                raw_tokens: 500,
                delivered_tokens: 100,
                model: "gemini-4-hydrogen".to_string(),
                ..Default::default()
            })
            .unwrap();
        let android_cost = engine
            .browser_cost()
            .summary_for_origin_prefix("android://", None, 20)
            .unwrap();
        assert_eq!(android_cost.lifetime.runs, 1);
        assert_eq!(android_cost.lifetime.ax_stubs, 2);
        assert_eq!(android_cost.lifetime.ax_diffs, 2);
        assert_eq!(android_cost.lifetime.chrome_strips, 1);

        let snap = engine.ledger().snapshot(Some("and-bench")).unwrap();
        assert!(snap
            .features
            .iter()
            .any(|f| f.feature.starts_with("android:")));

        // Verify scope=@aN works on flat layouts via spatial bounds and reuses cache stubs on repeat reads.
        let flat_scope_json = Value::Array(vec![
            json!({ "class": "android.widget.LinearLayout", "resourceId": "dev.kite.mobile:id/card", "interactions": ["clickable"], "bounds": "[20,200][1060,600]" }),
            json!({ "class": "android.widget.TextView", "text": "Inside Card Title", "bounds": "[40,220][800,300]" }),
            json!({ "class": "android.widget.Button", "text": "Card Action", "interactions": ["clickable"], "bounds": "[40,340][400,440]" }),
            json!({ "class": "android.widget.Button", "text": "Outside Button", "interactions": ["clickable"], "bounds": "[40,700][400,820]" }),
        ])
        .to_string();
        let scoped_flat_1 = ingest_android_layout(
            &engine,
            &make_req(
                "FlatScopeActivity",
                flat_scope_json.clone(),
                AndroidLayoutFilter {
                    on_screen_only: true,
                    scope: Some("@a1".to_string()),
                    query: None,
                    max_nodes: None,
                },
            ),
        )
        .unwrap();
        assert_eq!(scoped_flat_1.outcome, "scoped");
        assert!(scoped_flat_1.content.contains("Inside Card Title"));
        assert!(scoped_flat_1.content.contains("Card Action"));
        assert!(!scoped_flat_1.content.contains("Outside Button"));

        let scoped_flat_2 = ingest_android_layout(
            &engine,
            &make_req(
                "FlatScopeActivity",
                flat_scope_json,
                AndroidLayoutFilter {
                    on_screen_only: true,
                    scope: Some("@a1".to_string()),
                    query: None,
                    max_nodes: None,
                },
            ),
        )
        .unwrap();
        assert_eq!(scoped_flat_2.outcome, "unchanged_stub");
        assert_eq!(scoped_flat_2.turn_index, scoped_flat_1.turn_index);
    }
}
