//! Tauri IPC commands for Plugin Platform v2 manifest validation, capability
//! inspection, content-addressed staging/activation, and atomic rollback.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::persist::roaming_app_dir;
use crate::plugin_runtime::registry::global_plugins_dir_at;
use crate::plugin_runtime::v2_capabilities::{
    canonicalize_capabilities, compute_access_growth, compute_consent_fingerprint,
    AccessGrowthReport, PluginCapability,
};
use crate::plugin_runtime::v2_install_store::{
    load_install_state, rollback_plugin, stage_and_activate_plugin, PluginInstallState,
    StageActivateOutcome,
};
use crate::plugin_runtime::v2_manifest::{
    parse_and_validate_v2_manifest, ManifestValidationError, ValidatedManifestV2,
};

/// Response payload returned by `validate_plugin_v2_manifest`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatePluginV2ManifestResponse {
    pub valid: bool,
    pub manifest: Option<ValidatedManifestV2>,
    pub errors: Vec<ManifestValidationError>,
}

/// Response payload returned by `inspect_plugin_v2_capabilities`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InspectPluginV2CapabilitiesResponse {
    pub canonical_granted: Vec<String>,
    pub canonical_requested: Vec<String>,
    pub consent_fingerprint: String,
    pub access_growth: AccessGrowthReport,
}

fn v2_plugins_root() -> PathBuf {
    global_plugins_dir_at(&roaming_app_dir())
}

fn parse_capabilities(raw: &[String], label: &str) -> Result<Vec<PluginCapability>, String> {
    let mut parsed = Vec::with_capacity(raw.len());
    for entry in raw {
        let cap = PluginCapability::parse(entry)
            .map_err(|err| format!("Invalid capability in '{label}': {err}"))?;
        parsed.push(cap);
    }
    Ok(parsed)
}

fn stage_activate_impl(
    plugins_root: &Path,
    publisher: &str,
    plugin_id: &str,
    source_dir: &str,
    requested_capabilities: &[String],
    reconsent_granted: bool,
) -> Result<StageActivateOutcome, String> {
    let trimmed_source = source_dir.trim();
    if trimmed_source.is_empty() {
        return Err("Plugin source directory path must not be empty.".to_string());
    }
    let caps = parse_capabilities(requested_capabilities, "requestedCapabilities")?;
    stage_and_activate_plugin(
        plugins_root,
        publisher,
        plugin_id,
        Path::new(trimmed_source),
        &caps,
        reconsent_granted,
    )
}

#[tauri::command]
pub fn validate_plugin_v2_manifest(raw_json: String) -> ValidatePluginV2ManifestResponse {
    match parse_and_validate_v2_manifest(&raw_json) {
        Ok(manifest) => ValidatePluginV2ManifestResponse {
            valid: true,
            manifest: Some(manifest),
            errors: Vec::new(),
        },
        Err(errors) => ValidatePluginV2ManifestResponse {
            valid: false,
            manifest: None,
            errors,
        },
    }
}

#[tauri::command]
pub fn inspect_plugin_v2_capabilities(
    plugin_id: String,
    granted_capabilities: Vec<String>,
    requested_capabilities: Vec<String>,
) -> Result<InspectPluginV2CapabilitiesResponse, String> {
    let granted = canonicalize_capabilities(&parse_capabilities(
        &granted_capabilities,
        "grantedCapabilities",
    )?);
    let requested = canonicalize_capabilities(&parse_capabilities(
        &requested_capabilities,
        "requestedCapabilities",
    )?);
    let consent_fingerprint = compute_consent_fingerprint(&plugin_id, &requested);
    let access_growth = compute_access_growth(&granted, &requested);
    Ok(InspectPluginV2CapabilitiesResponse {
        canonical_granted: granted.iter().map(PluginCapability::to_canonical_string).collect(),
        canonical_requested: requested.iter().map(PluginCapability::to_canonical_string).collect(),
        consent_fingerprint,
        access_growth,
    })
}

#[tauri::command]
pub fn stage_activate_plugin_v2(
    publisher: String,
    plugin_id: String,
    source_dir: String,
    requested_capabilities: Vec<String>,
    reconsent_granted: bool,
) -> Result<StageActivateOutcome, String> {
    stage_activate_impl(
        &v2_plugins_root(),
        &publisher,
        &plugin_id,
        &source_dir,
        &requested_capabilities,
        reconsent_granted,
    )
}

#[tauri::command]
pub fn rollback_plugin_v2(publisher: String, plugin_id: String) -> Result<PluginInstallState, String> {
    rollback_plugin(&v2_plugins_root(), &publisher, &plugin_id)
}

#[tauri::command]
pub fn get_plugin_v2_install_state(
    publisher: String,
    plugin_id: String,
) -> Result<Option<PluginInstallState>, String> {
    load_install_state(&v2_plugins_root(), &publisher, &plugin_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "kite-v2-cmd-{tag}-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn validate_manifest_command_returns_structured_response() {
        let valid_json = r#"{"schemaVersion":2,"publisher":"kite-labs","id":"sample","name":"Sample","version":"1.0.0","executionTier":"declarative","capabilities":["storage:own"]}"#;
        let ok = validate_plugin_v2_manifest(valid_json.to_string());
        assert!(ok.valid);
        assert!(ok.errors.is_empty());
        assert_eq!(ok.manifest.unwrap().qualified_id, "kite-labs.sample");

        let bad = validate_plugin_v2_manifest("{invalid".to_string());
        assert!(!bad.valid);
        assert!(bad.manifest.is_none());
        assert!(!bad.errors.is_empty());
    }

    #[test]
    fn inspect_capabilities_command_canonicalizes_and_rejects_unknown() {
        let report = inspect_plugin_v2_capabilities(
            "kite-labs.sample".to_string(),
            vec!["workspace:read".to_string()],
            vec![
                "network:hosts[B.Example.com, a.example.com]".to_string(),
                "workspace:read".to_string(),
                "workspace:write".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(report.canonical_granted, vec!["workspace:read"]);
        assert_eq!(
            report.canonical_requested,
            vec![
                "workspace:read",
                "workspace:write",
                "network:hosts[a.example.com,b.example.com]",
            ]
        );
        assert_eq!(report.consent_fingerprint.len(), 64);
        assert!(report.access_growth.requires_reconsent);

        let err = inspect_plugin_v2_capabilities(
            "kite-labs.sample".to_string(),
            vec![],
            vec!["unknown:cap".to_string()],
        )
        .unwrap_err();
        assert!(err.contains("requestedCapabilities"));
    }

    #[test]
    fn stage_activate_get_and_rollback_lifecycle_and_validation() {
        let base = temp_dir("lifecycle");
        let plugins_root = base.join("plugins");
        let src_v1 = base.join("v1");
        let src_v2 = base.join("v2");
        fs::create_dir_all(&src_v1).unwrap();
        fs::create_dir_all(&src_v2).unwrap();
        fs::write(src_v1.join("kite-plugin.json"), r#"{"version":"1.0.0"}"#).unwrap();
        fs::write(src_v2.join("kite-plugin.json"), r#"{"version":"2.0.0"}"#).unwrap();

        assert!(stage_activate_impl(&plugins_root, "kite-labs", "demo", "   ", &[], false).is_err());
        assert!(stage_activate_impl(
            &plugins_root,
            "kite-labs",
            "demo",
            src_v1.to_str().unwrap(),
            &["invalid:perm".to_string()],
            false,
        )
        .is_err());

        assert!(load_install_state(&plugins_root, "kite-labs", "demo").unwrap().is_none());

        let v1 = stage_activate_impl(
            &plugins_root,
            "kite-labs",
            "demo",
            src_v1.to_str().unwrap(),
            &["workspace:read".to_string()],
            false,
        )
        .unwrap();
        assert_eq!(
            load_install_state(&plugins_root, "kite-labs", "demo").unwrap().unwrap().active_hash,
            v1.state.active_hash
        );

        let v2 = stage_activate_impl(
            &plugins_root,
            "kite-labs",
            "demo",
            src_v2.to_str().unwrap(),
            &["workspace:read".to_string()],
            false,
        )
        .unwrap();
        assert_eq!(v2.state.previous_hash.as_deref(), Some(v1.state.active_hash.as_str()));

        let rolled = rollback_plugin(&plugins_root, "kite-labs", "demo").unwrap();
        assert_eq!(rolled.active_hash, v1.state.active_hash);
        let _ = fs::remove_dir_all(&base);
    }
}
