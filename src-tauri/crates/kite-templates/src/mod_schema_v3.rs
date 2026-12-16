//! v3 Mod schema types (overlays, palette commands) and intent/shared-value validators.

use crate::mod_schema::{
    is_valid_ident_segment, validate_safe_browser_url, validate_safe_id_param,
    validate_safe_relative_file_param, validate_safe_template_text, validate_sandbox_identifier,
    ModIntentKind, ModIntentSpec, ModPrimitiveValue, ALLOWED_HOST_COMMANDS, ALLOWED_PANEL_TARGETS,
    ALLOWED_STAGE_TARGETS, FORBIDDEN_OBJECT_KEYS,
};
use crate::schema::{
    contains_unsafe_injection, is_valid_strict_slug, is_valid_surface_state_key,
    validate_safe_text, DEFAULT_TEMPLATE_ID,
};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

pub const MAX_MOD_PALETTE_COMMANDS: usize = 8;
pub const MAX_MOD_PALETTE_KEYWORDS: usize = 8;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModOverlayKind {
    Popup,
    Dialog,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ModOverlayAnchor {
    #[default]
    Center,
    Top,
    Right,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModOverlaySpec {
    pub kind: ModOverlayKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height_px: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<ModOverlayAnchor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub close_on_backdrop: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct ModPaletteCommandSpec {
    pub id: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub subtitle: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub keywords: Vec<String>,
    pub intent: ModIntentSpec,
}

fn validate_intent_param_map(
    label: &str,
    map: &std::collections::BTreeMap<String, ModPrimitiveValue>,
) -> Result<(), String> {
    if map.len() > 12 {
        return Err(format!("{label} exceeds maximum parameter count (12)."));
    }
    for (k, v) in map {
        if FORBIDDEN_OBJECT_KEYS.contains(&k.as_str()) || !is_valid_ident_segment(k) {
            return Err(format!("{label} contains invalid parameter key '{k}'."));
        }
        match v {
            ModPrimitiveValue::Float(f) if !f.is_finite() => {
                return Err(format!("{label}.{k} must be a finite number."));
            }
            ModPrimitiveValue::String(s) => {
                validate_safe_template_text(&format!("{label}.{k}"), s, 280)?;
            }
            _ => {}
        }
    }
    Ok(())
}

pub(crate) fn validate_intent_object(label: &str, intent: &ModIntentSpec) -> Result<(), String> {
    if let Some(lbl) = intent.label.as_deref() {
        validate_safe_text(&format!("{label}.label"), lbl, 48, false)?;
    }
    if let Some(params) = &intent.params {
        validate_intent_param_map(&format!("{label}.params"), params)?;
        // Template-form intent (`{ type, params?, label? }`) validated via params map.
        return Ok(());
    }
    if let Some(args) = &intent.args {
        validate_intent_param_map(&format!("{label}.args"), args)?;
    }
    match intent.kind {
        ModIntentKind::PanelOpen => {
            let target = intent
                .panel_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (panel.open) requires 'panelId' or 'target'."))?;
            if !ALLOWED_PANEL_TARGETS.contains(&target) {
                return Err(format!("{label} references disallowed panel target '{target}'."));
            }
        }
        ModIntentKind::StageOpen => {
            let target = intent
                .stage_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (stage.open) requires 'stageId' or 'target'."))?;
            if !ALLOWED_STAGE_TARGETS.contains(&target) {
                return Err(format!("{label} references disallowed stage target '{target}'."));
            }
        }
        ModIntentKind::SettingsOpen => {
            let tab = intent
                .tab
                .as_deref()
                .or(intent.target.as_deref())
                .unwrap_or("customizations");
            if !is_valid_strict_slug(tab) {
                return Err(format!("{label} references invalid settings tab '{tab}'."));
            }
        }
        ModIntentKind::PromptInsert => {
            let text = intent
                .text
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (prompt.insert) requires 'text'."))?;
            validate_safe_template_text(&format!("{label}.text"), text, 280)?;
        }
        ModIntentKind::FileOpen => {
            let path = intent
                .path
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (file.open) requires 'path'."))?;
            validate_safe_relative_file_param(&format!("{label}.path"), path)?;
        }
        ModIntentKind::ThreadFocus => {
            let id = intent
                .thread_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (thread.focus) requires 'threadId'."))?;
            validate_safe_id_param(&format!("{label}.threadId"), id)?;
        }
        ModIntentKind::AgentFocus => {
            let id = intent
                .agent_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (agent.focus) requires 'agentId'."))?;
            validate_safe_id_param(&format!("{label}.agentId"), id)?;
        }
        ModIntentKind::ApprovalResolve => {
            if let Some(tid) = intent.thread_id.as_deref() {
                validate_safe_id_param(&format!("{label}.threadId"), tid)?;
            }
            if let Some(aid) = intent.approval_id.as_deref() {
                validate_safe_id_param(&format!("{label}.approvalId"), aid)?;
            }
            if let Some(rid) = intent.request_id.as_deref() {
                validate_safe_id_param(&format!("{label}.requestId"), rid)?;
            }
            if let Some(decision) = intent.decision.as_deref() {
                if decision != "allowOnce" && decision != "approve" && decision != "deny" {
                    return Err(format!(
                        "{label}.decision must be 'approve', 'allowOnce', or 'deny', got '{decision}'."
                    ));
                }
            }
        }
        ModIntentKind::ModOpenDock => {
            let mod_id = intent
                .mod_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (mod.openDock) requires 'modId'."))?;
            if mod_id == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(mod_id) {
                validate_safe_id_param(&format!("{label}.modId"), mod_id)?;
                if !mod_id.starts_with("{{item.") {
                    return Err(format!("{label}.modId '{mod_id}' must be a valid mod slug."));
                }
            }
        }
        ModIntentKind::UrlOpenBrowser => {
            let url = intent
                .url
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (url.openBrowser) requires 'url'."))?;
            validate_safe_browser_url(&format!("{label}.url"), url)?;
        }
        ModIntentKind::CommandRun => {
            let cmd = intent
                .command_id
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (command.run) requires 'commandId' or 'command'."))?;
            if !ALLOWED_HOST_COMMANDS.contains(&cmd) {
                return Err(format!(
                    "{label}.commandId '{cmd}' is not in the safe host command allowlist."
                ));
            }
        }
        ModIntentKind::OverlayOpen => {
            let has_target = intent.mod_id.is_some()
                || intent.plugin_sidecar_id.is_some()
                || intent.mcp_server_name.is_some()
                || intent.target.is_some();
            if !has_target {
                return Err(format!(
                    "{label} (overlay.open) requires 'modId', 'pluginSidecarId', 'mcpServerName', or 'target'."
                ));
            }
            if let Some(mod_id) = intent.mod_id.as_deref() {
                if mod_id == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(mod_id) {
                    return Err(format!("{label}.modId '{mod_id}' must be a valid mod slug."));
                }
            }
            if let Some(sidecar_id) = intent.plugin_sidecar_id.as_deref() {
                validate_sandbox_identifier(&format!("{label}.pluginSidecarId"), sidecar_id)?;
            }
            if let Some(view_path) = intent.view_path.as_deref() {
                validate_safe_relative_file_param(&format!("{label}.viewPath"), view_path)?;
            }
            if let Some(server) = intent.mcp_server_name.as_deref() {
                validate_sandbox_identifier(&format!("{label}.mcpServerName"), server)?;
            }
            if let Some(uri) = intent.mcp_resource_uri.as_deref() {
                validate_safe_text(&format!("{label}.mcpResourceUri"), uri, 280, false)?;
            }
            if let Some(tool) = intent.mcp_tool_name.as_deref() {
                validate_sandbox_identifier(&format!("{label}.mcpToolName"), tool)?;
            }
            if let Some(title) = intent.title.as_deref() {
                validate_safe_text(&format!("{label}.title"), title, 80, false)?;
            }
            if let Some(w) = intent.width_px {
                if !(280..=1200).contains(&w) {
                    return Err(format!(
                        "{label}.widthPx ({w}) must be within [280, 1200]."
                    ));
                }
            }
            if let Some(h) = intent.height_px {
                if !(180..=900).contains(&h) {
                    return Err(format!(
                        "{label}.heightPx ({h}) must be within [180, 900]."
                    ));
                }
            }
        }
        ModIntentKind::OverlayClose => {
            if let Some(oid) = intent.overlay_id.as_deref().or(intent.target.as_deref()) {
                validate_safe_id_param(&format!("{label}.overlayId"), oid)?;
            }
        }
        ModIntentKind::SharedSet => {
            let key = intent
                .key
                .as_deref()
                .or(intent.target.as_deref())
                .ok_or_else(|| format!("{label} (shared.set) requires 'key'."))?;
            if !is_valid_surface_state_key(key) {
                return Err(format!(
                    "{label}.key '{key}' must match ^[a-z0-9][a-z0-9._:-]{{1,95}}$ and cannot be a prototype key."
                ));
            }
            if let Some(val) = intent.value.as_ref() {
                validate_safe_shared_value(&format!("{label}.value"), val, 0)?;
            }
        }
    }
    Ok(())
}

pub(crate) fn validate_safe_shared_value(
    label: &str,
    value: &serde_json::Value,
    depth: usize,
) -> Result<(), String> {
    if depth > 6 {
        return Err(format!("{label} exceeds maximum nesting depth (6)."));
    }
    match value {
        serde_json::Value::Null | serde_json::Value::Bool(_) => Ok(()),
        serde_json::Value::Number(num) => {
            if num.as_f64().is_some_and(f64::is_finite) {
                Ok(())
            } else {
                Err(format!("{label} contains non-finite number."))
            }
        }
        serde_json::Value::String(s) => {
            if contains_unsafe_injection(s) {
                Err(format!("{label} contains unsafe injection tokens."))
            } else {
                Ok(())
            }
        }
        serde_json::Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                validate_safe_shared_value(&format!("{label}[{idx}]"), item, depth + 1)?;
            }
            Ok(())
        }
        serde_json::Value::Object(map) => {
            for (k, v) in map {
                if FORBIDDEN_OBJECT_KEYS.contains(&k.as_str()) {
                    return Err(format!("{label} contains forbidden key '{k}'."));
                }
                validate_safe_shared_value(&format!("{label}.{k}"), v, depth + 1)?;
            }
            Ok(())
        }
    }
}

pub(crate) fn validate_mod_overlay_spec(overlay: &ModOverlaySpec) -> Result<(), String> {
    if let Some(w) = overlay.width_px {
        if !(280..=1200).contains(&w) {
            return Err(format!(
                "Mod field 'overlay.widthPx' ({w}) must be within [280, 1200]."
            ));
        }
    }
    if let Some(h) = overlay.height_px {
        if !(180..=900).contains(&h) {
            return Err(format!(
                "Mod field 'overlay.heightPx' ({h}) must be within [180, 900]."
            ));
        }
    }
    Ok(())
}

pub(crate) fn validate_mod_palette_commands(
    commands: &[ModPaletteCommandSpec],
) -> Result<(), String> {
    if commands.len() > MAX_MOD_PALETTE_COMMANDS {
        return Err(format!(
            "Mod field 'paletteCommands' exceeds maximum of {MAX_MOD_PALETTE_COMMANDS} entries."
        ));
    }
    let mut seen_cmd_ids = HashSet::new();
    for (idx, cmd) in commands.iter().enumerate() {
        let prefix = format!("paletteCommands[{idx}]");
        if !is_valid_strict_slug(&cmd.id) {
            return Err(format!(
                "Invalid palette command id '{}' at '{prefix}.id'.",
                cmd.id
            ));
        }
        if !seen_cmd_ids.insert(cmd.id.as_str()) {
            return Err(format!(
                "Duplicate palette command id '{}' in 'paletteCommands'.",
                cmd.id
            ));
        }
        validate_safe_text(&format!("{prefix}.title"), &cmd.title, 80, false)?;
        if let Some(sub) = cmd.subtitle.as_deref() {
            validate_safe_text(&format!("{prefix}.subtitle"), sub, 140, false)?;
        }
        if cmd.keywords.len() > MAX_MOD_PALETTE_KEYWORDS {
            return Err(format!(
                "Mod field '{prefix}.keywords' exceeds maximum of {MAX_MOD_PALETTE_KEYWORDS} entries."
            ));
        }
        for (k_idx, kw) in cmd.keywords.iter().enumerate() {
            validate_safe_text(&format!("{prefix}.keywords[{k_idx}]"), kw, 32, false)?;
        }
        validate_intent_object(&format!("{prefix}.intent"), &cmd.intent)?;
    }
    Ok(())
}
