//! v3 `LayoutSurfaceTreeNode` types, constants, and recursive validator.

use crate::schema::{is_valid_strict_slug, validate_safe_text};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

pub(crate) fn validate_bounded_f32(
    label: &str,
    val: Option<f32>,
    min: f32,
    max: f32,
) -> Result<(), String> {
    if let Some(v) = val {
        if !v.is_finite() || v < min || v > max {
            return Err(format!(
                "Template numeric field '{label}' ({v}) is out of bounds [{min}, {max}]."
            ));
        }
    }
    Ok(())
}

pub const SURFACE_TREE_MAX_DEPTH: usize = 5;
pub const SURFACE_TREE_MAX_NODES: usize = 24;
pub const SURFACE_TREE_MAX_PROPS: usize = 16;

pub const ALLOWLISTED_BUILTIN_SURFACES: &[&str] = &[
    "workspace",
    "files",
    "diffs",
    "browser",
    "show",
    "agents",
    "tasks",
    "terminal",
    "quotas",
    "skills",
    "odd-tracker",
    "project-roadmap",
];

pub const SURFACE_TARGET_PREFIXES: &[&str] = &[
    "band:",
    "mod:",
    "plugin-sidecar:",
    "plugin-mcp:",
];

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SurfaceSizeSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub px: Option<f32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub weight: Option<f32>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SurfaceChromeKind {
    #[default]
    Canvas,
    Chrome,
    Raised,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SurfacePaneHeaderSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_context_pct: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub show_subagent_count: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reveal_on_hover: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "kebab-case", deny_unknown_fields)]
pub enum LayoutSurfaceTreeNode {
    Row {
        id: String,
        children: Vec<LayoutSurfaceTreeNode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<SurfaceSizeSpec>,
        #[serde(default, rename = "minPx", skip_serializing_if = "Option::is_none")]
        min_px: Option<f32>,
        #[serde(default, rename = "maxPx", skip_serializing_if = "Option::is_none")]
        max_px: Option<f32>,
        #[serde(default, rename = "gapPx", skip_serializing_if = "Option::is_none")]
        gap_px: Option<f32>,
        #[serde(default, rename = "paddingPx", skip_serializing_if = "Option::is_none")]
        padding_px: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resizable: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hidden: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chrome: Option<SurfaceChromeKind>,
    },
    Column {
        id: String,
        children: Vec<LayoutSurfaceTreeNode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<SurfaceSizeSpec>,
        #[serde(default, rename = "minPx", skip_serializing_if = "Option::is_none")]
        min_px: Option<f32>,
        #[serde(default, rename = "maxPx", skip_serializing_if = "Option::is_none")]
        max_px: Option<f32>,
        #[serde(default, rename = "gapPx", skip_serializing_if = "Option::is_none")]
        gap_px: Option<f32>,
        #[serde(default, rename = "paddingPx", skip_serializing_if = "Option::is_none")]
        padding_px: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resizable: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hidden: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        chrome: Option<SurfaceChromeKind>,
    },
    Stack {
        id: String,
        #[serde(rename = "activeId")]
        active_id: String,
        #[serde(default, rename = "stateKey", skip_serializing_if = "Option::is_none")]
        state_key: Option<String>,
        children: Vec<LayoutSurfaceTreeNode>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<SurfaceSizeSpec>,
        #[serde(default, rename = "minPx", skip_serializing_if = "Option::is_none")]
        min_px: Option<f32>,
        #[serde(default, rename = "maxPx", skip_serializing_if = "Option::is_none")]
        max_px: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hidden: Option<bool>,
    },
    Surface {
        id: String,
        surface: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<SurfaceSizeSpec>,
        #[serde(default, rename = "minPx", skip_serializing_if = "Option::is_none")]
        min_px: Option<f32>,
        #[serde(default, rename = "maxPx", skip_serializing_if = "Option::is_none")]
        max_px: Option<f32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resizable: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hidden: Option<bool>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        props: Option<BTreeMap<String, serde_json::Value>>,
        #[serde(default, rename = "paneHeader", skip_serializing_if = "Option::is_none")]
        pane_header: Option<SurfacePaneHeaderSpec>,
    },
}

fn is_valid_surface_node_id(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    if bytes.is_empty() || bytes.len() > 49 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

pub fn is_valid_surface_state_key(raw: &str) -> bool {
    if matches!(raw, "__proto__" | "constructor" | "prototype") {
        return false;
    }
    let bytes = raw.as_bytes();
    if bytes.len() < 2 || bytes.len() > 96 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes.iter().all(|b| {
        b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(*b, b'.' | b'_' | b':' | b'-')
    })
}

pub fn is_valid_surface_target(raw: &str) -> bool {
    if ALLOWLISTED_BUILTIN_SURFACES.contains(&raw) {
        return true;
    }
    for prefix in SURFACE_TARGET_PREFIXES {
        if let Some(slug) = raw.strip_prefix(prefix) {
            return is_valid_strict_slug(slug);
        }
    }
    false
}

fn validate_surface_size_and_bounds(
    label: &str,
    size: Option<&SurfaceSizeSpec>,
    min_px: Option<f32>,
    max_px: Option<f32>,
) -> Result<(), String> {
    if let Some(spec) = size {
        if spec.px.is_none() && spec.weight.is_none() {
            return Err(format!(
                "Surface tree node '{label}.size' must specify 'px' or 'weight'."
            ));
        }
        validate_bounded_f32(&format!("{label}.size.px"), spec.px, 24.0, 2400.0)?;
        validate_bounded_f32(&format!("{label}.size.weight"), spec.weight, 0.1, 12.0)?;
    }
    validate_bounded_f32(&format!("{label}.minPx"), min_px, 24.0, 2400.0)?;
    validate_bounded_f32(&format!("{label}.maxPx"), max_px, 24.0, 2400.0)?;
    if let (Some(min), Some(max)) = (min_px, max_px) {
        if min > max {
            return Err(format!(
                "Surface tree node '{label}' has minPx ({min}) greater than maxPx ({max})."
            ));
        }
    }
    Ok(())
}

fn validate_surface_props(
    label: &str,
    props: &BTreeMap<String, serde_json::Value>,
) -> Result<(), String> {
    if props.len() > SURFACE_TREE_MAX_PROPS {
        return Err(format!(
            "Surface tree node '{label}.props' exceeds maximum of {SURFACE_TREE_MAX_PROPS} entries."
        ));
    }
    for (key, value) in props {
        if matches!(key.as_str(), "__proto__" | "constructor" | "prototype") {
            return Err(format!(
                "Surface tree node '{label}.props' contains forbidden key '{key}'."
            ));
        }
        if key.is_empty()
            || key.len() > 48
            || !key
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
        {
            return Err(format!(
                "Surface tree node '{label}.props' contains invalid key '{key}'."
            ));
        }
        match value {
            serde_json::Value::Bool(_) => {}
            serde_json::Value::Number(num) => {
                let Some(f) = num.as_f64() else {
                    return Err(format!(
                        "Surface tree node '{label}.props.{key}' must be a finite number."
                    ));
                };
                if !f.is_finite() {
                    return Err(format!(
                        "Surface tree node '{label}.props.{key}' must be a finite number."
                    ));
                }
            }
            serde_json::Value::String(s) => {
                validate_safe_text(&format!("{label}.props.{key}"), s, 280, true)?;
            }
            _ => {
                return Err(format!(
                    "Surface tree node '{label}.props.{key}' must be a flat scalar (boolean, number, or string)."
                ));
            }
        }
    }
    Ok(())
}

fn surface_tree_node_id(node: &LayoutSurfaceTreeNode) -> &str {
    match node {
        LayoutSurfaceTreeNode::Row { id, .. }
        | LayoutSurfaceTreeNode::Column { id, .. }
        | LayoutSurfaceTreeNode::Stack { id, .. }
        | LayoutSurfaceTreeNode::Surface { id, .. } => id.as_str(),
    }
}

fn validate_surface_tree_recursive(
    label: &str,
    node: &LayoutSurfaceTreeNode,
    depth: usize,
    seen_ids: &mut HashSet<String>,
    node_count: &mut usize,
    workspace_count: &mut usize,
) -> Result<(), String> {
    if depth > SURFACE_TREE_MAX_DEPTH {
        return Err(format!(
            "Surface tree '{label}' exceeds maximum depth of {SURFACE_TREE_MAX_DEPTH}."
        ));
    }
    *node_count += 1;
    if *node_count > SURFACE_TREE_MAX_NODES {
        return Err(format!(
            "Surface tree '{label}' exceeds maximum of {SURFACE_TREE_MAX_NODES} nodes."
        ));
    }

    let id = surface_tree_node_id(node);
    if !is_valid_surface_node_id(id) {
        return Err(format!(
            "Invalid surface tree node id '{id}' in '{label}': expected slug matching ^[a-z0-9][a-z0-9-]{{0,48}}$."
        ));
    }
    if !seen_ids.insert(id.to_string()) {
        return Err(format!(
            "Duplicate surface tree node id '{id}' in '{label}'."
        ));
    }

    match node {
        LayoutSurfaceTreeNode::Row {
            children,
            size,
            min_px,
            max_px,
            gap_px,
            padding_px,
            ..
        }
        | LayoutSurfaceTreeNode::Column {
            children,
            size,
            min_px,
            max_px,
            gap_px,
            padding_px,
            ..
        } => {
            if children.is_empty() {
                return Err(format!(
                    "Surface tree container '{label}' ('{id}') must have at least one child."
                ));
            }
            validate_surface_size_and_bounds(label, size.as_ref(), *min_px, *max_px)?;
            validate_bounded_f32(&format!("{label}.gapPx"), *gap_px, 0.0, 32.0)?;
            validate_bounded_f32(&format!("{label}.paddingPx"), *padding_px, 0.0, 32.0)?;
            for (idx, child) in children.iter().enumerate() {
                validate_surface_tree_recursive(
                    &format!("{label}.children[{idx}]"),
                    child,
                    depth + 1,
                    seen_ids,
                    node_count,
                    workspace_count,
                )?;
            }
        }
        LayoutSurfaceTreeNode::Stack {
            active_id,
            state_key,
            children,
            size,
            min_px,
            max_px,
            ..
        } => {
            if children.is_empty() {
                return Err(format!(
                    "Surface tree stack '{label}' ('{id}') must have at least one child."
                ));
            }
            validate_surface_size_and_bounds(label, size.as_ref(), *min_px, *max_px)?;
            if let Some(key) = state_key.as_deref() {
                if !is_valid_surface_state_key(key) {
                    return Err(format!(
                        "Invalid stateKey '{key}' in surface tree stack '{label}'."
                    ));
                }
            }
            let mut matched_active = false;
            for (idx, child) in children.iter().enumerate() {
                if surface_tree_node_id(child) == active_id {
                    matched_active = true;
                }
                validate_surface_tree_recursive(
                    &format!("{label}.children[{idx}]"),
                    child,
                    depth + 1,
                    seen_ids,
                    node_count,
                    workspace_count,
                )?;
            }
            if !matched_active {
                return Err(format!(
                    "Surface tree stack '{label}' activeId '{active_id}' must match one of its direct children."
                ));
            }
        }
        LayoutSurfaceTreeNode::Surface {
            surface,
            title,
            size,
            min_px,
            max_px,
            props,
            ..
        } => {
            if !is_valid_surface_target(surface) {
                return Err(format!(
                    "Invalid surface target '{surface}' in '{label}'."
                ));
            }
            if surface == "workspace" {
                *workspace_count += 1;
            }
            if let Some(t) = title.as_deref() {
                validate_safe_text(&format!("{label}.title"), t, 64, false)?;
            }
            validate_surface_size_and_bounds(label, size.as_ref(), *min_px, *max_px)?;
            if let Some(map) = props.as_ref() {
                validate_surface_props(label, map)?;
            }
        }
    }

    Ok(())
}

pub fn validate_surface_tree(label: &str, root: &LayoutSurfaceTreeNode) -> Result<(), String> {
    let mut seen_ids = HashSet::new();
    let mut node_count = 0usize;
    let mut workspace_count = 0usize;
    validate_surface_tree_recursive(
        label,
        root,
        1,
        &mut seen_ids,
        &mut node_count,
        &mut workspace_count,
    )?;
    if workspace_count != 1 {
        return Err(format!(
            "Surface tree '{label}' must contain exactly one 'workspace' surface (found {workspace_count})."
        ));
    }
    Ok(())
}
