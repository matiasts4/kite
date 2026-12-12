//! Safe, atomic host-local settings writers for Claude Code, Codex, and Copilot CLI.

use std::collections::{BTreeMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::error::{CtxError, Result};

use super::evidence::{is_protected_tool, ToolPruneStore};

static TMP_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Supported external host targets for local tool-pruning configuration files.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum HostPruneTarget {
    Claude,
    Codex,
    Copilot,
}

impl HostPruneTarget {
    /// Repository-relative path of the local configuration file for this host.
    pub fn relative_config_path(self) -> &'static str {
        match self {
            Self::Claude => ".claude/settings.local.json",
            Self::Codex => ".codex/config.toml",
            Self::Copilot => ".github/copilot/settings.local.json",
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Copilot => "copilot",
        }
    }
}

/// Capability packages supported by Codex `.codex/config.toml` `[features]`.
pub const CODEX_CAPABILITY_PACKAGES: &[&str] = &["collaboration", "goals", "image_media"];

/// Result of applying host-local pruning entries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostApplyResult {
    pub target_path: String,
    pub added_items: Vec<String>,
    pub skipped_items: Vec<String>,
    pub git_excluded: bool,
}

/// Result of restoring host-local pruning entries.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct HostRestoreResult {
    pub target_path: String,
    pub removed_items: Vec<String>,
}

/// Ensure `target_path` resolves strictly inside `repo_root` with zero symlink traversal.
pub fn guard_target_within_repo(repo_root: &Path, target_path: &Path) -> Result<PathBuf> {
    if !repo_root.exists() {
        return Err(CtxError::NotFound(format!(
            "repository root does not exist: {}",
            repo_root.display()
        )));
    }
    let canon_repo = fs::canonicalize(repo_root)?;

    let rel = if target_path.is_absolute() {
        if let Ok(stripped) = target_path.strip_prefix(repo_root) {
            stripped.to_path_buf()
        } else if let Ok(stripped) = target_path.strip_prefix(&canon_repo) {
            stripped.to_path_buf()
        } else {
            return Err(CtxError::InvalidInput(format!(
                "target path escapes repository root: {}",
                target_path.display()
            )));
        }
    } else {
        target_path.to_path_buf()
    };

    let mut cur = canon_repo.clone();
    for comp in rel.components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(seg) => {
                cur.push(seg);
                if let Ok(meta) = fs::symlink_metadata(&cur) {
                    if meta.file_type().is_symlink() {
                        return Err(CtxError::InvalidInput(format!(
                            "refusing symlinked path inside repository: {}",
                            cur.display()
                        )));
                    }
                }
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CtxError::InvalidInput(format!(
                    "refusing non-local path component in {}",
                    target_path.display()
                )));
            }
        }
    }

    if let Some(parent) = cur.parent() {
        if parent.exists() {
            let canon_parent = fs::canonicalize(parent)?;
            if !canon_parent.starts_with(&canon_repo) {
                return Err(CtxError::InvalidInput(format!(
                    "resolved parent escapes repository root: {}",
                    canon_parent.display()
                )));
            }
        }
    }

    Ok(cur)
}

/// Write bytes atomically using an exclusive temporary file (`create_new(true)`) + rename.
pub fn atomic_write_bytes(target_path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = target_path.parent().ok_or_else(|| {
        CtxError::InvalidInput(format!(
            "target path has no parent directory: {}",
            target_path.display()
        ))
    })?;
    if !parent.exists() {
        fs::create_dir_all(parent)?;
    }

    // Refuse symlinked target if it already exists.
    if let Ok(meta) = fs::symlink_metadata(target_path) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing to overwrite symlinked target: {}",
                target_path.display()
            )));
        }
    }

    let seq = TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let tmp_name = format!(".kite-tool-prune-{pid}-{seq}.tmp");
    let tmp_path = parent.join(tmp_name);

    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0o400000); // O_NOFOLLOW
    }
    #[cfg(target_os = "macos")]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(0x0100); // O_NOFOLLOW
    }

    let write_res = (|| -> Result<()> {
        let mut file = opts.open(&tmp_path)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = fs::rename(&tmp_path, target_path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err.into());
    }

    Ok(())
}

/// Idempotently append `rel_pattern` to `.git/info/exclude`, resolving git common-dir via
/// `crate::hidden_command("git")` and refusing symlinked `info/` or `exclude`.
pub fn ensure_git_info_exclude(repo_root: &Path, rel_pattern: &str) -> Result<bool> {
    let out = crate::hidden_command("git")
        .arg("-C")
        .arg(repo_root)
        .args(["rev-parse", "--git-common-dir"])
        .output()?;
    if !out.status.success() {
        return Ok(false);
    }

    let common_raw = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if common_raw.is_empty() {
        return Ok(false);
    }

    let common_path = {
        let p = PathBuf::from(&common_raw);
        if p.is_absolute() {
            p
        } else {
            repo_root.join(p)
        }
    };
    if let Ok(meta) = fs::symlink_metadata(&common_path) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing symlinked git common dir: {}",
                common_path.display()
            )));
        }
    }

    let info_dir = common_path.join("info");
    if let Ok(meta) = fs::symlink_metadata(&info_dir) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing symlinked git info dir: {}",
                info_dir.display()
            )));
        }
    }
    if !info_dir.exists() {
        fs::create_dir_all(&info_dir)?;
    }

    let exclude_path = info_dir.join("exclude");
    if let Ok(meta) = fs::symlink_metadata(&exclude_path) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing symlinked git exclude file: {}",
                exclude_path.display()
            )));
        }
    }

    let normalized_pattern = rel_pattern.trim().replace('\\', "/");
    if normalized_pattern.is_empty() {
        return Ok(false);
    }

    let existing = if exclude_path.exists() {
        fs::read_to_string(&exclude_path)?
    } else {
        String::new()
    };

    let already_present = existing.lines().any(|line| {
        let t = line.trim();
        t == normalized_pattern || t.trim_start_matches('/') == normalized_pattern
    });
    if already_present {
        return Ok(false);
    }

    let mut updated = existing;
    if !updated.is_empty() && !updated.ends_with('\n') {
        updated.push('\n');
    }
    updated.push_str(&normalized_pattern);
    updated.push('\n');

    atomic_write_bytes(&exclude_path, updated.as_bytes())?;
    Ok(true)
}

/// Check whether `rel_path` is tracked by git in `repo_root`.
pub fn is_file_git_tracked(repo_root: &Path, rel_path: &str) -> Result<bool> {
    let out = crate::hidden_command("git")
        .arg("-C")
        .arg(repo_root)
        .args(["ls-files", "--error-unmatch", rel_path])
        .output()?;
    Ok(out.status.success())
}

/// Check whether `repo_root` is marked trusted in `codex_home/config.toml`.
pub fn codex_project_trusted(repo_root: &Path, codex_home: &Path) -> Result<bool> {
    let config_path = codex_home.join("config.toml");
    if !config_path.exists() {
        return Ok(false);
    }
    let content = fs::read_to_string(&config_path)?;
    let canon_repo = fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.to_path_buf());
    let norm_repo = normalize_path_for_match(repo_root);
    let norm_canon = normalize_path_for_match(&canon_repo);

    let header_re = Regex::new(r#"^\s*\[projects\.["'](.+?)["']\]\s*(?:#.*)?$"#).unwrap();
    let trust_re =
        Regex::new(r#"^\s*trust_level\s*=\s*["']([^"']+)["']"#).unwrap();
    let bool_trust_re = Regex::new(r#"^\s*trusted\s*=\s*(true|false)"#).unwrap();

    let mut in_matching_project = false;
    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if trimmed.starts_with('[') {
            in_matching_project = if let Some(caps) = header_re.captures(trimmed) {
                let candidate = normalize_path_str(&caps[1]);
                candidate == norm_repo || candidate == norm_canon
            } else {
                false
            };
            continue;
        }
        if in_matching_project {
            if let Some(caps) = trust_re.captures(trimmed) {
                if caps[1].eq_ignore_ascii_case("trusted") {
                    return Ok(true);
                }
            }
            if let Some(caps) = bool_trust_re.captures(trimmed) {
                if &caps[1] == "true" {
                    return Ok(true);
                }
            }
        }
    }

    Ok(false)
}

/// Run `codex features list` via `crate::hidden_command` in `repo_root` to validate `.codex/config.toml`.
pub fn validate_codex_config(repo_root: &Path) -> Result<()> {
    let out = crate::hidden_command("codex")
        .current_dir(repo_root)
        .args(["features", "list"])
        .output()?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(CtxError::InvalidInput(format!(
            "codex features list failed: {stderr}"
        )));
    }
    Ok(())
}

/// Check whether `repo_root` is in Copilot's `config.json` `trustedFolders` (supporting `//` comments).
pub fn copilot_folder_trusted(repo_root: &Path, copilot_home: &Path) -> Result<bool> {
    let config_path = copilot_home.join("config.json");
    if !config_path.exists() {
        return Ok(false);
    }
    let raw = fs::read_to_string(&config_path)?;
    let stripped = strip_json_line_comments(&raw);
    let parsed: Value = serde_json::from_str(&stripped)?;

    let canon_repo = fs::canonicalize(repo_root).unwrap_or_else(|_| repo_root.to_path_buf());
    let norm_repo = normalize_path_for_match(repo_root);
    let norm_canon = normalize_path_for_match(&canon_repo);

    let folders = parsed
        .get("trustedFolders")
        .or_else(|| parsed.get("trusted_folders"))
        .and_then(Value::as_array);
    let Some(list) = folders else {
        return Ok(false);
    };

    for entry in list {
        if let Some(s) = entry.as_str() {
            let candidate = normalize_path_str(s);
            if candidate == norm_repo || candidate == norm_canon {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

/// Propose Copilot `disabledMcpServers` ONLY when 100% of a server's catalog tools are unused.
pub fn copilot_server_proposal(
    catalog_by_server: &BTreeMap<String, Vec<String>>,
    unused_eligible_tools: &HashSet<String>,
) -> Vec<String> {
    let mut servers = Vec::new();
    for (server, tools) in catalog_by_server {
        if tools.is_empty() {
            continue;
        }
        if tools.iter().all(|t| unused_eligible_tools.contains(t)) {
            servers.push(server.clone());
        }
    }
    servers.sort();
    servers
}

/// Apply host-local pruning entries atomically and record `'applied'` rows in `tool_prune_applied`.
#[allow(clippy::too_many_arguments)]
pub fn apply_host_prune(
    store: &ToolPruneStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
    repo_root: &Path,
    target: HostPruneTarget,
    items: &[String],
    now_secs: i64,
) -> Result<HostApplyResult> {
    apply_host_prune_with_options(
        store,
        repo_key,
        scope_target,
        role,
        repo_root,
        target,
        items,
        now_secs,
        false,
    )
}

/// Apply host-local pruning entries with optional Codex CLI (`codex features list`) validation
/// and automatic rollback on validation failure.
#[allow(clippy::too_many_arguments)]
pub fn apply_host_prune_with_options(
    store: &ToolPruneStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
    repo_root: &Path,
    target: HostPruneTarget,
    items: &[String],
    now_secs: i64,
    validate_codex_cli: bool,
) -> Result<HostApplyResult> {
    let rel_path = target.relative_config_path();
    let safe_path = guard_target_within_repo(repo_root, Path::new(rel_path))?;

    let filtered_items: Vec<String> = items
        .iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty() && !is_protected_tool(s))
        .collect();

    let mut result = HostApplyResult {
        target_path: rel_path.to_string(),
        added_items: Vec::new(),
        skipped_items: Vec::new(),
        git_excluded: false,
    };

    if filtered_items.is_empty() {
        return Ok(result);
    }

    match target {
        HostPruneTarget::Claude => {
            let (added, skipped, updated_bytes) =
                apply_json_array_entries(&safe_path, &["permissions", "deny"], &filtered_items)?;
            if !added.is_empty() {
                atomic_write_bytes(&safe_path, &updated_bytes)?;
                result.git_excluded = ensure_git_info_exclude(repo_root, rel_path)?;
            }
            result.added_items = added;
            result.skipped_items = skipped;
        }
        HostPruneTarget::Copilot => {
            let (added, skipped, updated_bytes) =
                apply_json_array_entries(&safe_path, &["disabledMcpServers"], &filtered_items)?;
            if !added.is_empty() {
                atomic_write_bytes(&safe_path, &updated_bytes)?;
                result.git_excluded = ensure_git_info_exclude(repo_root, rel_path)?;
            }
            result.added_items = added;
            result.skipped_items = skipped;
        }
        HostPruneTarget::Codex => {
            if is_file_git_tracked(repo_root, rel_path)? {
                return Err(CtxError::InvalidInput(format!(
                    "refusing to edit git-tracked Codex config: {rel_path}"
                )));
            }
            for cap in &filtered_items {
                if !CODEX_CAPABILITY_PACKAGES.contains(&cap.as_str()) {
                    return Err(CtxError::InvalidInput(format!(
                        "unsupported Codex capability package '{cap}'"
                    )));
                }
            }
            let existed_before = safe_path.exists();
            let previous_bytes = if existed_before {
                Some(fs::read(&safe_path)?)
            } else {
                None
            };
            let existing_text = previous_bytes
                .as_deref()
                .map(|b| String::from_utf8_lossy(b).into_owned())
                .unwrap_or_default();

            let (added, skipped, updated_toml) =
                apply_codex_toml_entries(&existing_text, &filtered_items)?;
            if !added.is_empty() {
                atomic_write_bytes(&safe_path, updated_toml.as_bytes())?;
                if validate_codex_cli {
                    if let Err(err) = validate_codex_config(repo_root) {
                        // Roll back on validation failure.
                        if let Some(prev) = previous_bytes {
                            let _ = atomic_write_bytes(&safe_path, &prev);
                        } else {
                            let _ = fs::remove_file(&safe_path);
                        }
                        return Err(err);
                    }
                }
                result.git_excluded = ensure_git_info_exclude(repo_root, rel_path)?;
            }
            result.added_items = added;
            result.skipped_items = skipped;
        }
    }

    for item in &result.added_items {
        store.mark_applied(repo_key, scope_target, role, rel_path, item, now_secs)?;
    }

    Ok(result)
}

/// Losslessly remove strictly Kite-owned pruning entries from a host config file,
/// preserving all user-authored rules and recording `'kept'` in `tool_prune_applied`.
#[allow(clippy::too_many_arguments)]
pub fn restore_host_prune(
    store: &ToolPruneStore,
    repo_key: &str,
    scope_target: &str,
    role: &str,
    repo_root: &Path,
    target: HostPruneTarget,
    items: Option<&[String]>,
    now_secs: i64,
) -> Result<HostRestoreResult> {
    let rel_path = target.relative_config_path();
    let safe_path = guard_target_within_repo(repo_root, Path::new(rel_path))?;

    let applied_rows = store.list_applied(repo_key, scope_target, role)?;
    let target_items: Vec<String> = match items {
        Some(explicit) => explicit.iter().map(|s| s.trim().to_string()).collect(),
        None => applied_rows
            .iter()
            .filter(|r| r.target_path == rel_path)
            .map(|r| r.item_name.clone())
            .collect(),
    };

    let mut result = HostRestoreResult {
        target_path: rel_path.to_string(),
        removed_items: Vec::new(),
    };

    if target_items.is_empty() {
        return Ok(result);
    }

    let to_remove: HashSet<String> = target_items.iter().cloned().collect();
    if safe_path.exists() {
        match target {
            HostPruneTarget::Claude => {
                let (removed, updated_bytes) =
                    remove_json_array_entries(&safe_path, &["permissions", "deny"], &to_remove)?;
                if !removed.is_empty() {
                    atomic_write_bytes(&safe_path, &updated_bytes)?;
                }
                result.removed_items = removed;
            }
            HostPruneTarget::Copilot => {
                let (removed, updated_bytes) =
                    remove_json_array_entries(&safe_path, &["disabledMcpServers"], &to_remove)?;
                if !removed.is_empty() {
                    atomic_write_bytes(&safe_path, &updated_bytes)?;
                }
                result.removed_items = removed;
            }
            HostPruneTarget::Codex => {
                let existing = fs::read_to_string(&safe_path)?;
                let (removed, updated_toml) = remove_codex_toml_entries(&existing, &to_remove);
                if !removed.is_empty() {
                    atomic_write_bytes(&safe_path, updated_toml.as_bytes())?;
                }
                result.removed_items = removed;
            }
        }
    }

    for item in &target_items {
        store.mark_kept(repo_key, scope_target, role, rel_path, item, now_secs)?;
    }

    Ok(result)
}

fn apply_json_array_entries(
    path: &Path,
    key_path: &[&str],
    items: &[String],
) -> Result<(Vec<String>, Vec<String>, Vec<u8>)> {
    let mut root = if path.exists() {
        let raw = fs::read_to_string(path)?;
        if raw.trim().is_empty() {
            Value::Object(Map::new())
        } else {
            serde_json::from_str(&raw)?
        }
    } else {
        Value::Object(Map::new())
    };

    let arr = ensure_json_array_mut(&mut root, key_path)?;
    let existing: HashSet<String> = arr
        .iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .collect();

    let mut added = Vec::new();
    let mut skipped = Vec::new();
    for item in items {
        if existing.contains(item) || added.contains(item) {
            skipped.push(item.clone());
        } else {
            arr.push(Value::String(item.clone()));
            added.push(item.clone());
        }
    }

    let mut bytes = serde_json::to_vec_pretty(&root)?;
    bytes.push(b'\n');
    Ok((added, skipped, bytes))
}

fn remove_json_array_entries(
    path: &Path,
    key_path: &[&str],
    to_remove: &HashSet<String>,
) -> Result<(Vec<String>, Vec<u8>)> {
    let raw = fs::read_to_string(path)?;
    if raw.trim().is_empty() {
        return Ok((Vec::new(), Vec::new()));
    }
    let mut root: Value = serde_json::from_str(&raw)?;
    let mut removed = Vec::new();

    if let Some(arr) = get_json_array_mut(&mut root, key_path) {
        let mut kept = Vec::with_capacity(arr.len());
        for val in arr.drain(..) {
            if let Some(s) = val.as_str() {
                if to_remove.contains(s) {
                    removed.push(s.to_string());
                    continue;
                }
            }
            kept.push(val);
        }
        *arr = kept;
    }

    let mut bytes = serde_json::to_vec_pretty(&root)?;
    bytes.push(b'\n');
    Ok((removed, bytes))
}

fn ensure_json_array_mut<'a>(root: &'a mut Value, key_path: &[&str]) -> Result<&'a mut Vec<Value>> {
    let mut cur = root;
    for (idx, key) in key_path.iter().enumerate() {
        let is_leaf = idx + 1 == key_path.len();
        let obj = cur.as_object_mut().ok_or_else(|| {
            CtxError::InvalidInput(format!("expected JSON object before key '{key}'"))
        })?;
        if !obj.contains_key(*key) {
            obj.insert(
                (*key).to_string(),
                if is_leaf { json!([]) } else { json!({}) },
            );
        }
        cur = obj.get_mut(*key).unwrap();
    }
    cur.as_array_mut()
        .ok_or_else(|| CtxError::InvalidInput("expected JSON array at target key".to_string()))
}

fn get_json_array_mut<'a>(root: &'a mut Value, key_path: &[&str]) -> Option<&'a mut Vec<Value>> {
    let mut cur = root;
    for key in key_path {
        cur = cur.as_object_mut()?.get_mut(*key)?;
    }
    cur.as_array_mut()
}

fn apply_codex_toml_entries(
    existing: &str,
    items: &[String],
) -> Result<(Vec<String>, Vec<String>, String)> {
    let inline_features_re = Regex::new(r"(?m)^\s*features\s*=\s*\{").unwrap();
    if inline_features_re.is_match(existing) {
        return Err(CtxError::InvalidInput(
            "refusing to edit Codex config with inline `features = { ... }` table".to_string(),
        ));
    }

    let mut lines: Vec<String> = existing.lines().map(str::to_string).collect();
    let mut features_header_idx: Option<usize> = None;
    let mut features_end_idx: usize = lines.len();

    for (idx, line) in lines.iter().enumerate() {
        let trimmed = line.trim();
        if trimmed.starts_with('[') && !trimmed.starts_with("[[") {
            let section_name = trimmed
                .trim_start_matches('[')
                .split(']')
                .next()
                .unwrap_or("")
                .trim();
            if features_header_idx.is_some() {
                features_end_idx = idx;
                break;
            }
            if section_name == "features" {
                features_header_idx = Some(idx);
            }
        }
    }

    if features_header_idx.is_none() {
        if !lines.is_empty() && !lines.last().unwrap().trim().is_empty() {
            lines.push(String::new());
        }
        features_header_idx = Some(lines.len());
        lines.push("[features] # kite-tool-prune:section".to_string());
        features_end_idx = lines.len();
    }

    let start = features_header_idx.unwrap() + 1;
    let mut existing_keys = HashSet::new();
    for line in &lines[start..features_end_idx] {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        if let Some((k, _)) = trimmed.split_once('=') {
            existing_keys.insert(k.trim().to_string());
        }
    }

    let mut added = Vec::new();
    let mut skipped = Vec::new();
    let mut insert_at = features_end_idx;

    for cap in items {
        if existing_keys.contains(cap) || added.contains(cap) {
            skipped.push(cap.clone());
        } else {
            lines.insert(insert_at, format!("{cap} = false # kite-tool-prune:{cap}"));
            insert_at += 1;
            added.push(cap.clone());
        }
    }

    let mut out = lines.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    Ok((added, skipped, out))
}

fn remove_codex_toml_entries(
    existing: &str,
    to_remove: &HashSet<String>,
) -> (Vec<String>, String) {
    let mut removed = Vec::new();
    let mut lines: Vec<String> = Vec::new();

    for line in existing.lines() {
        let mut matched_cap: Option<String> = None;
        for cap in to_remove {
            let marker = format!("# kite-tool-prune:{cap}");
            if line.contains(&marker) {
                matched_cap = Some(cap.clone());
                break;
            }
        }
        if let Some(cap) = matched_cap {
            removed.push(cap);
            continue;
        }
        lines.push(line.to_string());
    }

    // Remove empty Kite-added `[features] # kite-tool-prune:section` header if no keys remain under it.
    let mut cleaned: Vec<String> = Vec::with_capacity(lines.len());
    let mut idx = 0;
    while idx < lines.len() {
        let trimmed = lines[idx].trim();
        if trimmed == "[features] # kite-tool-prune:section" {
            let mut has_entries = false;
            let mut look = idx + 1;
            while look < lines.len() {
                let next_trimmed = lines[look].trim();
                if next_trimmed.starts_with('[') {
                    break;
                }
                if !next_trimmed.is_empty() && !next_trimmed.starts_with('#') {
                    has_entries = true;
                    break;
                }
                look += 1;
            }
            if !has_entries {
                idx += 1;
                continue;
            }
        }
        cleaned.push(lines[idx].clone());
        idx += 1;
    }

    while cleaned.last().is_some_and(|l| l.trim().is_empty()) {
        cleaned.pop();
    }

    let mut out = cleaned.join("\n");
    if !out.is_empty() {
        out.push('\n');
    }
    (removed, out)
}

fn strip_json_line_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0;
    let mut in_string = false;
    let mut escaped = false;

    while i < chars.len() {
        let c = chars[i];
        if in_string {
            out.push(c);
            if escaped {
                escaped = false;
            } else if c == '\\' {
                escaped = true;
            } else if c == '"' {
                in_string = false;
            }
            i += 1;
            continue;
        }

        if c == '"' {
            in_string = true;
            out.push(c);
            i += 1;
            continue;
        }

        if c == '/' && i + 1 < chars.len() && chars[i + 1] == '/' {
            while i < chars.len() && chars[i] != '\n' {
                i += 1;
            }
            continue;
        }

        out.push(c);
        i += 1;
    }

    out
}

fn normalize_path_for_match(path: &Path) -> String {
    normalize_path_str(&path.to_string_lossy())
}

fn normalize_path_str(raw: &str) -> String {
    let norm = raw.trim().replace('\\', "/");
    let stripped = norm.strip_prefix("//?/").unwrap_or(&norm);
    let trimmed = stripped.trim_end_matches('/');
    #[cfg(windows)]
    {
        trimmed.to_ascii_lowercase()
    }
    #[cfg(not(windows))]
    {
        trimmed.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::store::ContextStore;
    use tempfile::tempdir;

    fn git(dir: &Path, args: &[&str]) {
        let out = crate::hidden_command("git")
            .arg("-C")
            .arg(dir)
            .args(args)
            .output()
            .expect("git must execute");
        assert!(
            out.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    #[test]
    fn claude_json_apply_and_restore_preserves_user_rules_and_excludes_git() {
        let dir = tempdir().unwrap();
        git(dir.path(), &["init"]);

        let claude_dir = dir.path().join(".claude");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::write(
            claude_dir.join("settings.local.json"),
            r#"{"permissions":{"allow":["Bash"],"deny":["UserCustomTool"]},"customKey":42}"#,
        )
        .unwrap();

        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store);

        let applied = apply_host_prune(
            &prune,
            "repo1",
            "claude",
            "default",
            dir.path(),
            HostPruneTarget::Claude,
            &["UnusedMcpA".to_string(), "bash".to_string()],
            100,
        )
        .unwrap();
        assert_eq!(applied.added_items, vec!["UnusedMcpA"]);
        assert!(applied.git_excluded);

        // Idempotent git exclude check.
        let excluded_again =
            ensure_git_info_exclude(dir.path(), ".claude/settings.local.json").unwrap();
        assert!(!excluded_again);

        let content: Value =
            serde_json::from_str(&fs::read_to_string(claude_dir.join("settings.local.json")).unwrap())
                .unwrap();
        assert_eq!(content["customKey"], 42);
        assert_eq!(content["permissions"]["allow"], json!(["Bash"]));
        assert_eq!(
            content["permissions"]["deny"],
            json!(["UserCustomTool", "UnusedMcpA"])
        );

        let restored = restore_host_prune(
            &prune,
            "repo1",
            "claude",
            "default",
            dir.path(),
            HostPruneTarget::Claude,
            None,
            200,
        )
        .unwrap();
        assert_eq!(restored.removed_items, vec!["UnusedMcpA"]);

        let after: Value =
            serde_json::from_str(&fs::read_to_string(claude_dir.join("settings.local.json")).unwrap())
                .unwrap();
        assert_eq!(after["permissions"]["deny"], json!(["UserCustomTool"]));
        assert_eq!(prune.list_kept("repo1", "claude", "default").unwrap().len(), 1);
    }

    #[test]
    fn codex_toml_apply_restore_and_guards() {
        let dir = tempdir().unwrap();
        git(dir.path(), &["init"]);

        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store);

        // Apply to fresh .codex/config.toml
        let res = apply_host_prune(
            &prune,
            "repo1",
            "codex",
            "default",
            dir.path(),
            HostPruneTarget::Codex,
            &["collaboration".to_string(), "image_media".to_string()],
            100,
        )
        .unwrap();
        assert_eq!(res.added_items, vec!["collaboration", "image_media"]);

        let toml_path = dir.path().join(".codex/config.toml");
        let text = fs::read_to_string(&toml_path).unwrap();
        assert!(text.contains("[features] # kite-tool-prune:section"));
        assert!(text.contains("collaboration = false # kite-tool-prune:collaboration"));
        assert!(text.contains("image_media = false # kite-tool-prune:image_media"));

        // Restore removes Kite entries and empty Kite-added [features] header.
        let restored = restore_host_prune(
            &prune,
            "repo1",
            "codex",
            "default",
            dir.path(),
            HostPruneTarget::Codex,
            None,
            200,
        )
        .unwrap();
        assert_eq!(restored.removed_items, vec!["collaboration", "image_media"]);
        let after = fs::read_to_string(&toml_path).unwrap();
        assert!(!after.contains("[features]"));

        // Refuse inline [features] = { ... } table.
        fs::write(&toml_path, "features = { collaboration = true }\n").unwrap();
        let inline_err = apply_host_prune(
            &prune,
            "repo1",
            "codex",
            "default",
            dir.path(),
            HostPruneTarget::Codex,
            &["goals".to_string()],
            300,
        );
        assert!(inline_err.is_err());

        // Refuse git-tracked .codex/config.toml.
        fs::write(&toml_path, "[features]\n").unwrap();
        git(dir.path(), &["add", "-f", ".codex/config.toml"]);
        let tracked_err = apply_host_prune(
            &prune,
            "repo1",
            "codex",
            "default",
            dir.path(),
            HostPruneTarget::Codex,
            &["goals".to_string()],
            400,
        );
        assert!(tracked_err.is_err());
    }

    #[test]
    fn copilot_json_server_proposal_trust_and_apply_restore() {
        let dir = tempdir().unwrap();
        let copilot_home = tempdir().unwrap();
        let repo_str = dir.path().to_string_lossy().replace('\\', "/");
        fs::write(
            copilot_home.path().join("config.json"),
            format!(
                "// Copilot user config\n{{\n  \"trustedFolders\": [\"{repo_str}\"]\n}}\n"
            ),
        )
        .unwrap();
        assert!(copilot_folder_trusted(dir.path(), copilot_home.path()).unwrap());

        let mut by_server = BTreeMap::new();
        by_server.insert(
            "srv_all_unused".to_string(),
            vec!["t1".to_string(), "t2".to_string()],
        );
        by_server.insert(
            "srv_partial".to_string(),
            vec!["t3".to_string(), "t4".to_string()],
        );
        let mut unused = HashSet::new();
        unused.insert("t1".to_string());
        unused.insert("t2".to_string());
        unused.insert("t3".to_string());
        assert_eq!(
            copilot_server_proposal(&by_server, &unused),
            vec!["srv_all_unused"]
        );

        let store = ContextStore::open_in_memory().unwrap();
        let prune = ToolPruneStore::new(store);
        let applied = apply_host_prune(
            &prune,
            "repo1",
            "copilot",
            "default",
            dir.path(),
            HostPruneTarget::Copilot,
            &["srv_all_unused".to_string()],
            100,
        )
        .unwrap();
        assert_eq!(applied.added_items, vec!["srv_all_unused"]);

        let restored = restore_host_prune(
            &prune,
            "repo1",
            "copilot",
            "default",
            dir.path(),
            HostPruneTarget::Copilot,
            None,
            200,
        )
        .unwrap();
        assert_eq!(restored.removed_items, vec!["srv_all_unused"]);
    }

    #[test]
    fn guard_rejects_parent_escape_and_symlinks() {
        let dir = tempdir().unwrap();
        let outside = tempdir().unwrap();

        assert!(guard_target_within_repo(dir.path(), Path::new("../escape.json")).is_err());
        assert!(guard_target_within_repo(dir.path(), &outside.path().join("x.json")).is_err());

        #[cfg(windows)]
        {
            let link = dir.path().join(".claude");
            if std::os::windows::fs::symlink_dir(outside.path(), &link).is_ok() {
                assert!(guard_target_within_repo(
                    dir.path(),
                    Path::new(".claude/settings.local.json")
                )
                .is_err());
            }
        }
        #[cfg(unix)]
        {
            let link = dir.path().join(".claude");
            std::os::unix::fs::symlink(outside.path(), &link).unwrap();
            assert!(guard_target_within_repo(
                dir.path(),
                Path::new(".claude/settings.local.json")
            )
            .is_err());
        }
    }
}
