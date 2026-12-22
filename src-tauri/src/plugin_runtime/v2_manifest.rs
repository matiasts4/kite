//! Unified `kite-plugin.json` v2 manifest schema, tier-capability validator, and consent digest.

use std::path::{Component, Path};

use serde::{Deserialize, Serialize};

use crate::plugin_runtime::v2_capabilities::{
    canonicalize_capabilities, compute_consent_fingerprint, PluginCapability, PluginExecutionTier,
};

pub const MANIFEST_SCHEMA_VERSION_V2: u32 = 2;
const MAX_SLUG_LEN: usize = 64;

/// Unified `kite-plugin.json` v2 manifest contract.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KitePluginManifestV2 {
    pub schema_version: u32,
    pub id: String,
    pub publisher: String,
    pub name: String,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub execution_tier: PluginExecutionTier,
    #[serde(default)]
    pub capabilities: Vec<PluginCapability>,
    #[serde(default)]
    pub slots: Vec<ManifestSlotV2>,
    #[serde(default)]
    pub status_bar_items: Vec<ManifestStatusBarItemV2>,
    #[serde(default)]
    pub keybindings: Vec<ManifestKeybindingV2>,
    #[serde(default)]
    pub tsx_components: Vec<ManifestTsxComponentV2>,
    #[serde(default)]
    pub mcp_servers: Vec<ManifestMcpServerV2>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidecar: Option<ManifestSidecarV2>,
    #[serde(default)]
    pub hooks: Vec<ManifestHookV2>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSlotV2 {
    pub id: String,
    pub slot: String,
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestStatusBarItemV2 {
    pub id: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tooltip: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub alignment: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestKeybindingV2 {
    pub command: String,
    pub key: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub when: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestTsxComponentV2 {
    pub id: String,
    pub title: String,
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestMcpServerV2 {
    pub id: String,
    pub transport: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestSidecarV2 {
    pub id: String,
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub has_web_ui: bool,
}
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestHookV2 { pub id: String, pub event: String, pub entrypoint: String }
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ManifestValidationError { pub field: String, pub code: String, pub message: String }

impl ManifestValidationError {
    fn new(field: impl Into<String>, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self { field: field.into(), code: code.into(), message: message.into() }
    }
}

/// Validated v2 manifest paired with canonical capabilities and SHA-256 consent fingerprint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedManifestV2 {
    pub manifest: KitePluginManifestV2,
    pub qualified_id: String,
    pub canonical_capabilities: Vec<PluginCapability>,
    pub consent_fingerprint: String,
}

fn is_valid_slug(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    let edge = |b: u8| b.is_ascii_lowercase() || b.is_ascii_digit();
    !bytes.is_empty()
        && bytes.len() <= MAX_SLUG_LEN
        && edge(bytes[0])
        && edge(bytes[bytes.len() - 1])
        && bytes.iter().all(|&b| edge(b) || b == b'-')
}

fn is_valid_semver_ident(ident: &str, no_leading_zero: bool) -> bool {
    !ident.is_empty()
        && ident.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        && (!no_leading_zero || !ident.bytes().all(|b| b.is_ascii_digit()) || ident == "0" || !ident.starts_with('0'))
}

fn is_valid_semver(raw: &str) -> bool {
    let (without_build, build) = raw.split_once('+').map_or((raw, None), |(h, t)| (h, Some(t)));
    if build.is_some_and(|m| m.contains('+') || !m.split('.').all(|id| is_valid_semver_ident(id, false))) {
        return false;
    }
    let (core, pre) = without_build.split_once('-').map_or((without_build, None), |(h, t)| (h, Some(t)));
    let parts: Vec<&str> = core.split('.').collect();
    parts.len() == 3
        && parts.iter().all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && (*p == "0" || !p.starts_with('0')))
        && pre.map_or(true, |p| p.split('.').all(|id| is_valid_semver_ident(id, true)))
}

fn is_safe_relative_path(raw: &str) -> bool {
    let t = raw.trim();
    if t.is_empty() || t != raw || t == "." || t.contains('\0') || t.contains('\\') || t.contains(':') || t.starts_with('/') {
        return false;
    }
    let p = Path::new(t);
    !p.is_absolute() && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
}

fn is_safe_tsx_path(raw: &str) -> bool { is_safe_relative_path(raw) && (raw.ends_with(".tsx") || raw.ends_with(".ts")) }

fn capability_allowed_for_tier(tier: PluginExecutionTier, cap: &PluginCapability) -> bool {
    match tier {
        PluginExecutionTier::Data => matches!(
            cap,
            PluginCapability::WorkspaceRead
                | PluginCapability::AgentRead
                | PluginCapability::StorageOwn
                | PluginCapability::SettingsOwn
                | PluginCapability::NotificationsShow
                | PluginCapability::AppearanceWrite
        ),
        PluginExecutionTier::Declarative | PluginExecutionTier::SandboxedUi => !matches!(
            cap,
            PluginCapability::SidecarSpawn
                | PluginCapability::TerminalSend
                | PluginCapability::WorkspaceWrite
                | PluginCapability::HooksIntercept
        ),
        PluginExecutionTier::ManagedSidecar => !matches!(cap, PluginCapability::HooksIntercept),
        PluginExecutionTier::TrustedWorker => true,
    }
}

fn validate_tier_contributions(m: &KitePluginManifestV2, errs: &mut Vec<ManifestValidationError>) {
    let tier = m.execution_tier;
    if tier == PluginExecutionTier::Data {
        for (field, hit) in [
            ("slots", !m.slots.is_empty()),
            ("statusBarItems", !m.status_bar_items.is_empty()),
            ("keybindings", !m.keybindings.is_empty()),
            ("mcpServers", !m.mcp_servers.is_empty()),
        ] {
            if hit {
                errs.push(ManifestValidationError::new(field, "tier_contribution_forbidden", format!("Tier '{tier}' must not declare '{field}'.")));
            }
        }
    }
    if !m.tsx_components.is_empty() && tier < PluginExecutionTier::SandboxedUi {
        errs.push(ManifestValidationError::new("tsxComponents", "tier_contribution_forbidden", "TSX components require 'sandboxed-ui' or higher."));
    }
    if m.sidecar.is_some() && tier < PluginExecutionTier::ManagedSidecar {
        errs.push(ManifestValidationError::new("sidecar", "tier_contribution_forbidden", "Sidecar requires 'managed-sidecar' or higher."));
    }
    if !m.hooks.is_empty() && tier < PluginExecutionTier::TrustedWorker {
        errs.push(ManifestValidationError::new("hooks", "tier_contribution_forbidden", "Hooks require 'trusted-worker'."));
    }
}

/// Parses and validates a raw `kite-plugin.json` v2 manifest string.
pub fn parse_and_validate_v2_manifest(
    raw_json: &str,
) -> Result<ValidatedManifestV2, Vec<ManifestValidationError>> {
    let manifest: KitePluginManifestV2 = serde_json::from_str(raw_json).map_err(|err| {
        vec![ManifestValidationError::new("manifest", "invalid_json", format!("Failed to parse kite-plugin.json v2: {err}"))]
    })?;

    let mut errs = Vec::new();
    if manifest.schema_version != MANIFEST_SCHEMA_VERSION_V2 {
        errs.push(ManifestValidationError::new("schemaVersion", "unsupported_schema_version", format!("Expected schemaVersion {MANIFEST_SCHEMA_VERSION_V2}, got {}.", manifest.schema_version)));
    }
    if !is_valid_slug(&manifest.publisher) {
        errs.push(ManifestValidationError::new("publisher", "invalid_slug", "Publisher must be a lowercase slug (1..=64 chars)."));
    }
    if !is_valid_slug(&manifest.id) {
        errs.push(ManifestValidationError::new("id", "invalid_slug", "Plugin id must be a lowercase slug (1..=64 chars)."));
    }
    if manifest.name.trim().is_empty() {
        errs.push(ManifestValidationError::new("name", "required", "Plugin name must not be empty."));
    }
    if !is_valid_semver(&manifest.version) {
        errs.push(ManifestValidationError::new("version", "invalid_semver", format!("Version '{}' is not valid SemVer.", manifest.version)));
    }
    for cap in &manifest.capabilities {
        if !capability_allowed_for_tier(manifest.execution_tier, cap) {
            errs.push(ManifestValidationError::new("capabilities", "capability_exceeds_tier", format!("Capability '{}' exceeds tier '{}'.", cap.to_canonical_string(), manifest.execution_tier)));
        }
    }
    validate_tier_contributions(&manifest, &mut errs);
    for (i, c) in manifest.tsx_components.iter().enumerate() {
        if c.id.trim().is_empty() || c.title.trim().is_empty() {
            errs.push(ManifestValidationError::new(format!("tsxComponents[{i}]"), "required", "TSX component requires id and title."));
        }
        if !is_safe_tsx_path(&c.path) {
            errs.push(ManifestValidationError::new(format!("tsxComponents[{i}].path"), "invalid_tsx_path", format!("Invalid TSX path '{}'.", c.path)));
        }
    }
    for (i, s) in manifest.slots.iter().enumerate() {
        if s.component.as_deref().is_some_and(|p| !is_safe_tsx_path(p)) {
            errs.push(ManifestValidationError::new(format!("slots[{i}].component"), "invalid_tsx_path", "Slot component must be a safe relative .ts/.tsx path."));
        }
    }
    for (i, srv) in manifest.mcp_servers.iter().enumerate() {
        let valid = match srv.transport.as_str() {
            "stdio" => srv.command.as_deref().is_some_and(|c| !c.trim().is_empty()),
            "http" => srv.url.as_deref().is_some_and(|u| !u.trim().is_empty()),
            _ => false,
        };
        if !valid {
            errs.push(ManifestValidationError::new(format!("mcpServers[{i}]"), "invalid_mcp_server", "MCP server requires stdio+command or http+url."));
        }
    }
    if manifest.sidecar.as_ref().is_some_and(|s| s.id.trim().is_empty() || s.command.trim().is_empty()) {
        errs.push(ManifestValidationError::new("sidecar", "invalid_sidecar", "Sidecar requires non-empty id and command."));
    }
    for (i, h) in manifest.hooks.iter().enumerate() {
        if h.id.trim().is_empty() || h.event.trim().is_empty() || !is_safe_relative_path(&h.entrypoint) {
            errs.push(ManifestValidationError::new(format!("hooks[{i}]"), "invalid_hook", "Hook requires id, event, and safe relative entrypoint."));
        }
    }
    if !errs.is_empty() { return Err(errs); }
    let qualified_id = format!("{}.{}", manifest.publisher, manifest.id);
    let canonical_capabilities = canonicalize_capabilities(&manifest.capabilities);
    let consent_fingerprint = compute_consent_fingerprint(&qualified_id, &canonical_capabilities);
    Ok(ValidatedManifestV2 { manifest, qualified_id, canonical_capabilities, consent_fingerprint })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base(tier: &str, caps: &str, extra: &str) -> String {
        format!(r#"{{"schemaVersion":2,"publisher":"kite-labs","id":"demo-pack","name":"Demo","version":"1.2.3-beta.1+b4","executionTier":"{tier}","capabilities":[{caps}]{extra}}}"#)
    }

    #[test]
    fn accepts_valid_manifests_across_all_five_tiers() {
        assert!(parse_and_validate_v2_manifest(&base("data", r#""appearance:write""#, "")).is_ok());
        assert!(parse_and_validate_v2_manifest(&base("declarative", r#""storage:own","mcp:invoke""#, r#","statusBarItems":[{"id":"s1","text":"OK"}],"mcpServers":[{"id":"m1","transport":"http","url":"http://127.0.0.1:4100/mcp"}]"#)).is_ok());
        assert!(parse_and_validate_v2_manifest(&base("sandboxed-ui", r#""storage:own","network:hosts[api.example.com]""#, r#","tsxComponents":[{"id":"p","title":"Panel","path":"ui/Panel.tsx"}]"#)).is_ok());
        assert!(parse_and_validate_v2_manifest(&base("managed-sidecar", r#""sidecar:spawn","terminal:send""#, r#","sidecar":{"id":"svc","command":"bin/svc"}"#)).is_ok());
        assert!(parse_and_validate_v2_manifest(&base("trusted-worker", r#""hooks:intercept","workspace:write""#, r#","hooks":[{"id":"h1","event":"tool.before","entrypoint":"hooks/pre.js"}]"#)).is_ok());
    }

    #[test]
    fn rejects_tier_capability_escalation() {
        let errs = parse_and_validate_v2_manifest(&base("data", r#""sidecar:spawn","terminal:send","workspace:write","hooks:intercept""#, "")).unwrap_err();
        assert_eq!(errs.len(), 4);
        assert!(errs.iter().all(|e| e.code == "capability_exceeds_tier"));
    }

    #[test]
    fn rejects_tier_contribution_escalation() {
        let errs = parse_and_validate_v2_manifest(&base("declarative", r#""storage:own""#, r#","tsxComponents":[{"id":"p","title":"P","path":"ui/P.tsx"}],"sidecar":{"id":"s","command":"run"},"hooks":[{"id":"h","event":"e","entrypoint":"h.js"}]"#)).unwrap_err();
        assert!(errs.iter().any(|e| e.field == "tsxComponents"));
        assert!(errs.iter().any(|e| e.field == "sidecar"));
        assert!(errs.iter().any(|e| e.field == "hooks"));
    }

    #[test]
    fn rejects_tsx_path_traversal_and_bad_extensions() {
        for bad in ["../escape.tsx", "ui/../../escape.tsx", "/abs/Panel.tsx", "C:/win/Panel.tsx", "ui\\Panel.tsx", "ui/Panel.js"] {
            let json_path = serde_json::to_string(bad).unwrap();
            let raw = base("sandboxed-ui", r#""storage:own""#, &format!(r#","tsxComponents":[{{"id":"p","title":"P","path":{json_path}}}]"#));
            let errs = parse_and_validate_v2_manifest(&raw).unwrap_err();
            assert!(errs.iter().any(|e| e.code == "invalid_tsx_path"), "expected invalid_tsx_path for {bad:?}, got {errs:?}");
        }
    }

    #[test]
    fn rejects_invalid_slugs_schema_version_and_semver() {
        let bad = r#"{"schemaVersion":1,"publisher":"../Evil","id":"-bad-","name":" ","version":"01.2","executionTier":"data"}"#;
        let errs = parse_and_validate_v2_manifest(bad).unwrap_err();
        assert!(errs.iter().any(|e| e.code == "unsupported_schema_version"));
        assert!(errs.iter().any(|e| e.field == "publisher"));
        assert!(errs.iter().any(|e| e.field == "id"));
        assert!(errs.iter().any(|e| e.field == "name"));
        assert!(errs.iter().any(|e| e.code == "invalid_semver"));
    }

    #[test]
    fn rejects_invalid_json_and_malformed_contributions() {
        assert_eq!(parse_and_validate_v2_manifest("{bad").unwrap_err()[0].code, "invalid_json");
        let raw = base("trusted-worker", r#""hooks:intercept""#, r#","mcpServers":[{"id":"m","transport":"stdio"}],"sidecar":{"id":"","command":""},"hooks":[{"id":"h","event":"e","entrypoint":"../x.js"}]"#);
        let errs = parse_and_validate_v2_manifest(&raw).unwrap_err();
        assert!(errs.iter().any(|e| e.code == "invalid_mcp_server"));
        assert!(errs.iter().any(|e| e.code == "invalid_sidecar"));
        assert!(errs.iter().any(|e| e.code == "invalid_hook"));
    }

    #[test]
    fn computes_deterministic_consent_fingerprint_via_v2_capabilities() {
        let va = parse_and_validate_v2_manifest(&base("sandboxed-ui", r#""workspace:read","network:hosts[B.Example.com, a.example.com]""#, "")).unwrap();
        let vb = parse_and_validate_v2_manifest(&base("sandboxed-ui", r#""network:hosts[a.example.com]","workspace:read","network:hosts[b.example.com]""#, "")).unwrap();
        assert_eq!(va.qualified_id, "kite-labs.demo-pack");
        assert_eq!(va.consent_fingerprint.len(), 64);
        assert_eq!(va.consent_fingerprint, vb.consent_fingerprint);
        assert_eq!(va.consent_fingerprint, compute_consent_fingerprint(&va.qualified_id, &va.canonical_capabilities));
    }
}
