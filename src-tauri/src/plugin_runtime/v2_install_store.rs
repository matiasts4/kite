//! Content-addressed Plugin Platform v2 install store and 1-click atomic rollback.
//! Layout: `<plugins_root>/<publisher>.<plugin_id>/<content_sha256>/` plus `state.json`.

use std::fmt::Write as _;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::plugin_runtime::v2_capabilities::{
    canonicalize_capabilities, compute_access_growth, compute_consent_fingerprint,
    AccessGrowthReport, PluginCapability,
};

const STATE_FILE_NAME: &str = "state.json";
const MAX_SLUG_LEN: usize = 64;

/// Persisted pointer metadata for a content-addressed plugin installation.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginInstallState {
    pub publisher: String,
    pub plugin_id: String,
    pub active_hash: String,
    pub previous_hash: Option<String>,
    pub installed_hashes: Vec<String>,
    pub granted_capabilities: Vec<PluginCapability>,
    pub consent_fingerprint: String,
}

/// Outcome returned after staging and atomically activating a plugin version.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StageActivateOutcome {
    pub state: PluginInstallState,
    pub install_dir: PathBuf,
    pub access_growth: AccessGrowthReport,
}

/// Validates a publisher or plugin identifier slug against path traversal and invalid bytes.
pub fn validate_plugin_slug(raw: &str) -> Result<String, String> {
    if raw.contains('\0') {
        return Err("Plugin identifier must not contain null bytes.".to_string());
    }
    if raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return Err(format!("Plugin identifier '{raw}' contains forbidden path traversal characters."));
    }
    if raw.is_empty() || raw != raw.trim() {
        return Err("Plugin identifier must be non-empty without surrounding whitespace.".to_string());
    }
    if raw.len() > MAX_SLUG_LEN {
        return Err(format!("Plugin identifier '{raw}' exceeds maximum length ({MAX_SLUG_LEN})."));
    }
    if !raw.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_')) {
        return Err(format!("Plugin identifier '{raw}' may only contain ASCII letters, digits, '-' or '_'."));
    }
    Ok(raw.to_ascii_lowercase())
}

fn validate_content_hash(raw: &str) -> Result<String, String> {
    if raw.contains('\0') || raw.contains('/') || raw.contains('\\') || raw.contains("..") {
        return Err(format!("Invalid content hash '{raw}'."));
    }
    if raw.len() != 64 || !raw.chars().all(|c| c.is_ascii_hexdigit()) {
        return Err(format!("Content hash '{raw}' must be a 64-character SHA-256 hex digest."));
    }
    Ok(raw.to_ascii_lowercase())
}

/// Returns `<plugins_root>/<publisher>.<plugin_id>` after validating both slugs.
pub fn plugin_root_dir(plugins_root: &Path, publisher: &str, plugin_id: &str) -> Result<PathBuf, String> {
    Ok(plugins_root.join(format!("{}.{}", validate_plugin_slug(publisher)?, validate_plugin_slug(plugin_id)?)))
}

/// Returns `<plugins_root>/<publisher>.<plugin_id>/state.json`.
pub fn state_file_path(plugins_root: &Path, publisher: &str, plugin_id: &str) -> Result<PathBuf, String> {
    Ok(plugin_root_dir(plugins_root, publisher, plugin_id)?.join(STATE_FILE_NAME))
}

/// Loads `state.json` if present, returning `Ok(None)` for fresh installations.
pub fn load_install_state(
    plugins_root: &Path,
    publisher: &str,
    plugin_id: &str,
) -> Result<Option<PluginInstallState>, String> {
    let path = state_file_path(plugins_root, publisher, plugin_id)?;
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(None),
        Err(err) => return Err(format!("Failed to read plugin state '{}': {err}", path.display())),
    };
    serde_json::from_slice::<PluginInstallState>(&bytes)
        .map(Some)
        .map_err(|err| format!("Failed to parse plugin state '{}': {err}", path.display()))
}

fn write_json_atomic<T: Serialize>(target: &Path, value: &T) -> Result<(), String> {
    let parent = target.parent().ok_or_else(|| format!("Target path '{}' has no parent.", target.display()))?;
    fs::create_dir_all(parent).map_err(|err| format!("Failed to create '{}': {err}", parent.display()))?;
    let bytes = serde_json::to_vec_pretty(value).map_err(|err| format!("Failed to serialize state: {err}"))?;
    let file_name = target.file_name().and_then(|n| n.to_str()).unwrap_or(STATE_FILE_NAME);
    let tmp_path = parent.join(format!("{file_name}.tmp-{}", uuid::Uuid::new_v4().simple()));
    let write_res = (|| -> std::io::Result<()> {
        let mut file = File::create(&tmp_path)?;
        file.write_all(&bytes)?;
        file.sync_all()
    })();
    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to write temp state '{}': {err}", tmp_path.display()));
    }
    if let Err(err) = fs::rename(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to atomically replace '{}': {err}", target.display()));
    }
    Ok(())
}

fn collect_relative_files(root: &Path, dir: &Path, out: &mut Vec<(String, PathBuf)>) -> Result<(), String> {
    for entry in fs::read_dir(dir).map_err(|err| format!("Failed to read '{}': {err}", dir.display()))? {
        let path = entry.map_err(|err| format!("Failed to read dir entry: {err}"))?.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| format!("Failed to inspect '{}': {err}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!("Symlinks are not permitted in plugin bundle: '{}'", path.display()));
        }
        if meta.is_dir() {
            collect_relative_files(root, &path, out)?;
        } else if meta.is_file() {
            let rel = path.strip_prefix(root).map_err(|err| format!("Relative path error: {err}"))?;
            let key = rel.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect::<Vec<_>>().join("/");
            out.push((key, path));
        }
    }
    Ok(())
}

/// Computes a deterministic SHA-256 hex digest across all regular files inside `dir`.
pub fn compute_tree_sha256(dir: &Path) -> Result<String, String> {
    if !dir.is_dir() {
        return Err(format!("Plugin source directory '{}' does not exist.", dir.display()));
    }
    let mut files = Vec::new();
    collect_relative_files(dir, dir, &mut files)?;
    files.sort_by(|a, b| a.0.cmp(&b.0));
    let mut hasher = Sha256::new();
    for (rel_key, path) in files {
        let data = fs::read(&path).map_err(|err| format!("Failed to read '{}': {err}", path.display()))?;
        hasher.update(rel_key.as_bytes());
        hasher.update([0u8]);
        hasher.update((data.len() as u64).to_le_bytes());
        hasher.update([0u8]);
        hasher.update(&data);
        hasher.update([0u8]);
    }
    let mut hex = String::with_capacity(64);
    for byte in hasher.finalize() {
        let _ = write!(&mut hex, "{byte:02x}");
    }
    Ok(hex)
}

fn stage_bundle_dir(plugin_root: &Path, source_dir: &Path, content_hash: &str) -> Result<PathBuf, String> {
    let target_dir = plugin_root.join(content_hash);
    if target_dir.is_dir() {
        return Ok(target_dir);
    }
    fs::create_dir_all(plugin_root).map_err(|err| format!("Failed to create '{}': {err}", plugin_root.display()))?;
    let staging_dir = plugin_root.join(format!(".{content_hash}.stage-{}", uuid::Uuid::new_v4().simple()));
    let mut files = Vec::new();
    collect_relative_files(source_dir, source_dir, &mut files)?;
    let copy_res = (|| -> Result<(), String> {
        fs::create_dir_all(&staging_dir).map_err(|err| format!("Failed to create staging dir: {err}"))?;
        for (rel_key, src_path) in files {
            let mut dst_path = staging_dir.clone();
            for seg in rel_key.split('/') {
                dst_path.push(seg);
            }
            if let Some(parent) = dst_path.parent() {
                fs::create_dir_all(parent).map_err(|err| format!("Failed to create subdir: {err}"))?;
            }
            fs::copy(&src_path, &dst_path)
                .map_err(|err| format!("Failed to copy '{}' to '{}': {err}", src_path.display(), dst_path.display()))?;
        }
        Ok(())
    })();
    if let Err(err) = copy_res {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }
    if let Err(err) = fs::rename(&staging_dir, &target_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        if !target_dir.is_dir() {
            return Err(format!("Failed to finalize staged dir '{}': {err}", target_dir.display()));
        }
    }
    Ok(target_dir)
}

/// Stages `source_dir` under `<plugins_root>/<pub>.<id>/<sha256>/` and atomically activates it.
/// Upgrades that expand capabilities or network hosts fail without modifying `state.json`
/// unless `reconsent_granted` is `true`.
pub fn stage_and_activate_plugin(
    plugins_root: &Path,
    publisher: &str,
    plugin_id: &str,
    source_dir: &Path,
    requested_capabilities: &[PluginCapability],
    reconsent_granted: bool,
) -> Result<StageActivateOutcome, String> {
    let pub_slug = validate_plugin_slug(publisher)?;
    let id_slug = validate_plugin_slug(plugin_id)?;
    let qualified_id = format!("{pub_slug}.{id_slug}");
    let plugin_root = plugins_root.join(&qualified_id);
    let existing = load_install_state(plugins_root, &pub_slug, &id_slug)?;
    let requested = canonicalize_capabilities(requested_capabilities);

    let access_growth = match existing.as_ref() {
        Some(prev) => compute_access_growth(&prev.granted_capabilities, &requested),
        None => compute_access_growth(&[], &requested),
    };
    if existing.is_some() && access_growth.requires_reconsent && !reconsent_granted {
        return Err(format!(
            "Plugin '{qualified_id}' upgrade expands requested permissions and requires explicit re-consent \
             (added capabilities: {:?}, added hosts: {:?}).",
            access_growth.added_capabilities, access_growth.added_network_hosts
        ));
    }

    let content_hash = compute_tree_sha256(source_dir)?;
    let install_dir = stage_bundle_dir(&plugin_root, source_dir, &content_hash)?;
    let (previous_hash, mut installed_hashes) = match existing {
        Some(prev) => {
            let prev_ptr = if prev.active_hash != content_hash { Some(prev.active_hash) } else { prev.previous_hash };
            (prev_ptr, prev.installed_hashes)
        }
        None => (None, Vec::new()),
    };
    if !installed_hashes.iter().any(|h| h == &content_hash) {
        installed_hashes.push(content_hash.clone());
    }
    let state = PluginInstallState {
        publisher: pub_slug,
        plugin_id: id_slug,
        active_hash: content_hash,
        previous_hash,
        installed_hashes,
        consent_fingerprint: compute_consent_fingerprint(&qualified_id, &requested),
        granted_capabilities: requested,
    };
    write_json_atomic(&plugin_root.join(STATE_FILE_NAME), &state)?;
    Ok(StageActivateOutcome { state, install_dir, access_growth })
}

/// Atomically swaps `active_hash` back to `previous_hash` (1-click rollback).
pub fn rollback_plugin(plugins_root: &Path, publisher: &str, plugin_id: &str) -> Result<PluginInstallState, String> {
    let pub_slug = validate_plugin_slug(publisher)?;
    let id_slug = validate_plugin_slug(plugin_id)?;
    let plugin_root = plugins_root.join(format!("{pub_slug}.{id_slug}"));
    let mut state = load_install_state(plugins_root, &pub_slug, &id_slug)?
        .ok_or_else(|| format!("Plugin '{pub_slug}.{id_slug}' is not installed."))?;
    let prev_hash = state
        .previous_hash
        .clone()
        .ok_or_else(|| format!("Plugin '{pub_slug}.{id_slug}' has no previous version for rollback."))?;
    let valid_prev = validate_content_hash(&prev_hash)?;
    if !plugin_root.join(&valid_prev).is_dir() {
        return Err(format!("Rollback target artifact '{valid_prev}' is missing on disk."));
    }
    let old_active = std::mem::replace(&mut state.active_hash, valid_prev);
    state.previous_hash = Some(old_active);
    if !state.installed_hashes.iter().any(|h| h == &state.active_hash) {
        state.installed_hashes.push(state.active_hash.clone());
    }
    write_json_atomic(&plugin_root.join(STATE_FILE_NAME), &state)?;
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kite-v2-store-{tag}-{}-{}", std::process::id(), uuid::Uuid::new_v4().simple()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_bundle(dir: &Path, version: &str) {
        fs::create_dir_all(dir.join("assets")).unwrap();
        fs::write(dir.join("kite-plugin.json"), format!(r#"{{"version":"{version}"}}"#)).unwrap();
        fs::write(dir.join("assets/info.txt"), format!("payload-{version}")).unwrap();
    }

    #[test]
    fn install_upgrade_access_growth_gate_and_atomic_rollback() {
        let base = temp_dir("lifecycle");
        let root = base.join("plugins");
        let (v1_src, v2_src, v3_src) = (base.join("src-v1"), base.join("src-v2"), base.join("src-v3"));
        write_bundle(&v1_src, "1.0.0");
        write_bundle(&v2_src, "1.1.0");
        write_bundle(&v3_src, "2.0.0");

        let v1_caps = vec![PluginCapability::WorkspaceRead, PluginCapability::StorageOwn];
        let v1 = stage_and_activate_plugin(&root, "Acme", "Inspector", &v1_src, &v1_caps, false).unwrap();
        assert_eq!(v1.state.publisher, "acme");
        assert_eq!(v1.state.plugin_id, "inspector");
        assert_eq!(v1.state.previous_hash, None);
        assert_eq!(v1.state.installed_hashes.len(), 1);
        assert!(v1.install_dir.join("kite-plugin.json").is_file());
        assert_eq!(v1.state.consent_fingerprint, compute_consent_fingerprint("acme.inspector", &v1_caps));

        // Same-permission upgrade succeeds without re-consent.
        let v2 = stage_and_activate_plugin(&root, "acme", "inspector", &v2_src, &v1_caps, false).unwrap();
        assert!(!v2.access_growth.requires_reconsent);
        assert_ne!(v2.state.active_hash, v1.state.active_hash);
        assert_eq!(v2.state.previous_hash.as_deref(), Some(v1.state.active_hash.as_str()));
        assert_eq!(v2.state.installed_hashes.len(), 2);

        // Access-growth upgrade is refused without explicit re-consent and leaves state unchanged.
        let v3_caps = vec![
            PluginCapability::WorkspaceRead,
            PluginCapability::WorkspaceWrite,
            PluginCapability::NetworkHosts(vec!["api.example.com".into()]),
        ];
        let err = stage_and_activate_plugin(&root, "acme", "inspector", &v3_src, &v3_caps, false).unwrap_err();
        assert!(err.contains("re-consent"));
        assert_eq!(load_install_state(&root, "acme", "inspector").unwrap().unwrap().active_hash, v2.state.active_hash);

        // Re-running with explicit re-consent activates v3.
        let v3 = stage_and_activate_plugin(&root, "acme", "inspector", &v3_src, &v3_caps, true).unwrap();
        assert!(v3.access_growth.requires_reconsent);
        assert_eq!(v3.access_growth.added_capabilities, vec![PluginCapability::WorkspaceWrite]);
        assert_eq!(v3.access_growth.added_network_hosts, vec!["api.example.com".to_string()]);
        assert_eq!(v3.state.previous_hash.as_deref(), Some(v2.state.active_hash.as_str()));

        // 1-click atomic rollback swaps back to v2 and persists cleanly.
        let rolled = rollback_plugin(&root, "acme", "inspector").unwrap();
        assert_eq!(rolled.active_hash, v2.state.active_hash);
        assert_eq!(rolled.previous_hash.as_deref(), Some(v3.state.active_hash.as_str()));
        assert_eq!(load_install_state(&root, "acme", "inspector").unwrap().unwrap().active_hash, v2.state.active_hash);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn rejects_path_traversal_and_invalid_slugs() {
        let long_slug = "a".repeat(65);
        for bad in ["", " ", "..", "../evil", "a/b", "a\\b", "bad\0id", "pub.id", "lead ", long_slug.as_str()] {
            assert!(validate_plugin_slug(bad).is_err(), "expected error for {bad:?}");
        }
        assert_eq!(validate_plugin_slug("Acme_Labs-1").unwrap(), "acme_labs-1");
        assert!(validate_content_hash("../abc").is_err());
        assert!(validate_content_hash("deadbeef").is_err());
    }
}
