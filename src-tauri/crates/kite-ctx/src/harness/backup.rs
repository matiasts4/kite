//! Symlink-safe transactional backup, atomic apply, and lossless rollback for harness configs.

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use sha2::{Digest, Sha256};

use crate::error::{CtxError, Result};
use crate::harness::planner::plan_harness;
use crate::harness::types::{
    ApplyReport, BackupFileEntry, BackupManifest, HarnessOptions, PlanActionKind, RollbackReport,
};
use crate::store::now_unix_secs;

static BACKUP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Return the backups directory under `<kite_home>/harness/backups`.
pub fn backups_root_dir(kite_home: &Path) -> PathBuf {
    kite_home.join("harness").join("backups")
}

/// Validate that `target` lives strictly under `expected_root` without parent traversal
/// or symlink escapes on the target or any descendant component under `expected_root`.
pub fn validate_path_within_root(expected_root: &Path, target: &Path) -> Result<()> {
    let canonical_root = fs::canonicalize(expected_root).map_err(|err| {
        CtxError::InvalidInput(format!(
            "cannot resolve expected root '{}': {err}",
            expected_root.display()
        ))
    })?;

    let rel = target.strip_prefix(expected_root).map_err(|_| {
        CtxError::InvalidInput(format!(
            "refusing to touch path '{}' outside expected root '{}'",
            target.display(),
            expected_root.display()
        ))
    })?;

    if let Some(bad) =
        crate::atomic_fs::raw_win32_trailing_dot_or_space_segment(&rel.to_string_lossy())
    {
        return Err(CtxError::InvalidInput(format!(
            "refusing path '{}' with Win32 trailing dot or space segment '{bad}'",
            target.display()
        )));
    }

    let mut components = Vec::new();
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => components.push(seg.to_os_string()),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(CtxError::InvalidInput(format!(
                    "refusing unsafe path component in '{}'",
                    target.display()
                )));
            }
        }
    }

    if components.is_empty() {
        return Err(CtxError::InvalidInput(format!(
            "refusing to write directly over root directory '{}'",
            target.display()
        )));
    }

    let mut cur = expected_root.to_path_buf();
    let last_idx = components.len() - 1;

    for (idx, seg) in components.iter().enumerate() {
        cur.push(seg);
        let is_final = idx == last_idx;
        match fs::symlink_metadata(&cur) {
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    if is_final {
                        return Err(CtxError::InvalidInput(format!(
                            "refusing to write through symlinked target '{}'",
                            cur.display()
                        )));
                    }
                    let resolved = fs::canonicalize(&cur).map_err(|err| {
                        CtxError::InvalidInput(format!(
                            "refusing broken symlink parent '{}': {err}",
                            cur.display()
                        ))
                    })?;
                    if !resolved.starts_with(&canonical_root) {
                        return Err(CtxError::InvalidInput(format!(
                            "refusing symlink parent '{}' escaping root '{}'",
                            cur.display(),
                            canonical_root.display()
                        )));
                    }
                } else if is_final && meta.is_dir() {
                    return Err(CtxError::InvalidInput(format!(
                        "refusing to overwrite directory '{}' as file",
                        cur.display()
                    )));
                } else if !is_final && !meta.is_dir() {
                    return Err(CtxError::InvalidInput(format!(
                        "parent component '{}' is not a directory",
                        cur.display()
                    )));
                }
            }
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
                // Remaining descendant components do not exist yet and will be created cleanly.
                break;
            }
            Err(err) => return Err(CtxError::Io(err)),
        }
    }

    Ok(())
}

/// Atomically write `bytes` to `target` via [`crate::atomic_fs::write_atomic_safe`]
/// (with symlink refusal and Windows transient sharing/access lock retry).
pub(crate) fn atomic_write_bytes(target: &Path, bytes: &[u8]) -> Result<()> {
    if target.parent().is_none() {
        return Err(CtxError::InvalidInput(format!(
            "target '{}' has no parent directory",
            target.display()
        )));
    }

    if let Ok(meta) = fs::symlink_metadata(target) {
        if meta.file_type().is_symlink() {
            return Err(CtxError::InvalidInput(format!(
                "refusing atomic write over symlink '{}'",
                target.display()
            )));
        }
    }

    crate::atomic_fs::write_atomic_safe(target, bytes).map_err(CtxError::Io)
}

fn sha256_bytes(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn next_backup_id(now: i64) -> String {
    let seq = BACKUP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{now}-{seq:04}")
}

fn validate_backup_id(backup_id: &str) -> Result<&str> {
    let trimmed = backup_id.trim();
    if trimmed.is_empty()
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(CtxError::InvalidInput(format!(
            "invalid backup_id '{backup_id}'"
        )));
    }
    Ok(trimmed)
}

/// Plan, validate symlinks, create a transactional backup under `<kite_home>/harness/backups/<id>/`,
/// and atomically apply all planned harness mutations under `home`.
pub fn apply_harness(
    home: &Path,
    kite_home: &Path,
    options: &HarnessOptions,
) -> Result<ApplyReport> {
    let plan = plan_harness(home, options)?;
    let actionable_indices: Vec<usize> = plan
        .actions
        .iter()
        .enumerate()
        .filter(|(_, a)| a.kind != PlanActionKind::Skip)
        .map(|(idx, _)| idx)
        .collect();

    if actionable_indices.is_empty() {
        return Ok(ApplyReport {
            backup_id: None,
            applied_count: 0,
            created_count: 0,
            updated_count: 0,
            disabled_count: 0,
            skipped_count: plan.skip_count,
            plan,
        });
    }

    // 1. Pre-validate EVERY target path for symlink escapes BEFORE writing any backup or target file.
    for &idx in &actionable_indices {
        let target = Path::new(&plan.actions[idx].path);
        validate_path_within_root(home, target)?;
    }

    // 2. Snapshot every existing target file and persist `manifest.json` atomically BEFORE mutating disk.
    let now = now_unix_secs();
    let backup_id = next_backup_id(now);
    let backup_dir = backups_root_dir(kite_home).join(&backup_id);
    let files_dir = backup_dir.join("files");
    fs::create_dir_all(&files_dir)?;

    let mut manifest_entries = Vec::with_capacity(actionable_indices.len());
    for (entry_idx, &action_idx) in actionable_indices.iter().enumerate() {
        let action = &plan.actions[action_idx];
        let target_path = Path::new(&action.path);
        let existed = target_path.is_file();

        let (backup_file, sha256_before) = if existed {
            let raw_bytes = fs::read(target_path)?;
            let digest = sha256_bytes(&raw_bytes);
            let rel_bak = format!("files/{entry_idx:03}.bak");
            atomic_write_bytes(&backup_dir.join(&rel_bak), &raw_bytes)?;
            (Some(rel_bak), Some(digest))
        } else {
            (None, None)
        };

        let sha256_after = action
            .desired_content
            .as_deref()
            .map(|text| sha256_bytes(text.as_bytes()));

        manifest_entries.push(BackupFileEntry {
            index: entry_idx,
            host: action.host,
            action: action.kind,
            target_path: action.path.clone(),
            backup_file,
            existed,
            sha256_before,
            sha256_after,
        });
    }

    let manifest = BackupManifest {
        backup_id: backup_id.clone(),
        created_at: now,
        home_dir: home.to_string_lossy().into_owned(),
        profile: options.profile,
        replace_external_memory: options.replace_external_memory,
        reason: if options.replace_external_memory {
            "harness_apply_cutover".to_string()
        } else {
            "harness_apply".to_string()
        },
        files: manifest_entries,
    };

    let manifest_bytes = serde_json::to_vec_pretty(&manifest)?;
    atomic_write_bytes(&backup_dir.join("manifest.json"), &manifest_bytes)?;

    // 3. Apply all planned mutations atomically after backup manifest is safely on disk.
    let mut created_count = 0usize;
    let mut updated_count = 0usize;
    let mut disabled_count = 0usize;

    for &action_idx in &actionable_indices {
        let action = &plan.actions[action_idx];
        let target_path = Path::new(&action.path);
        validate_path_within_root(home, target_path)?;

        match action.kind {
            PlanActionKind::Create => {
                if let Some(ref content) = action.desired_content {
                    atomic_write_bytes(target_path, content.as_bytes())?;
                    created_count += 1;
                }
            }
            PlanActionKind::Update => {
                if let Some(ref content) = action.desired_content {
                    atomic_write_bytes(target_path, content.as_bytes())?;
                    updated_count += 1;
                }
            }
            PlanActionKind::Disable => {
                if let Some(ref content) = action.desired_content {
                    atomic_write_bytes(target_path, content.as_bytes())?;
                } else if target_path.is_file() {
                    fs::remove_file(target_path)?;
                }
                disabled_count += 1;
            }
            PlanActionKind::Skip => {}
        }
    }

    let applied_count = created_count + updated_count + disabled_count;

    Ok(ApplyReport {
        backup_id: Some(backup_id),
        applied_count,
        created_count,
        updated_count,
        disabled_count,
        skipped_count: plan.skip_count,
        plan,
    })
}

/// List all backup manifests under `<kite_home>/harness/backups/`, sorted newest first.
pub fn list_backups(kite_home: &Path) -> Result<Vec<BackupManifest>> {
    let root = backups_root_dir(kite_home);
    if !root.is_dir() {
        return Ok(Vec::new());
    }

    let mut manifests = Vec::new();
    for entry in fs::read_dir(&root)? {
        let entry = entry?;
        let dir = entry.path();
        if !dir.is_dir() {
            continue;
        }
        let manifest_path = dir.join("manifest.json");
        if !manifest_path.is_file() {
            continue;
        }
        let raw = fs::read_to_string(&manifest_path)?;
        let manifest: BackupManifest = serde_json::from_str(&raw)?;
        manifests.push(manifest);
    }

    manifests.sort_by(|a, b| {
        b.created_at
            .cmp(&a.created_at)
            .then_with(|| b.backup_id.cmp(&a.backup_id))
    });

    Ok(manifests)
}

/// Atomically restore all backed-up files and delete newly created files from a saved backup.
pub fn rollback_backup(kite_home: &Path, backup_id: &str) -> Result<RollbackReport> {
    let safe_id = validate_backup_id(backup_id)?;
    let backup_dir = backups_root_dir(kite_home).join(safe_id);
    let manifest_path = backup_dir.join("manifest.json");
    if !manifest_path.is_file() {
        return Err(CtxError::NotFound(format!(
            "harness backup '{safe_id}' not found"
        )));
    }

    let raw_manifest = fs::read_to_string(&manifest_path)?;
    let manifest: BackupManifest = serde_json::from_str(&raw_manifest)?;
    let home_root = PathBuf::from(&manifest.home_dir);

    // Pre-validate every target path and backup artifact before touching disk.
    for entry in &manifest.files {
        let target = Path::new(&entry.target_path);
        validate_path_within_root(&home_root, target)?;
        if entry.existed {
            let rel_bak = entry.backup_file.as_deref().ok_or_else(|| {
                CtxError::InvalidInput(format!(
                    "backup manifest entry {} missing backup_file path",
                    entry.index
                ))
            })?;
            let bak_path = backup_dir.join(rel_bak);
            if !bak_path.is_file() {
                return Err(CtxError::NotFound(format!(
                    "backup artifact '{}' missing for '{}'",
                    bak_path.display(),
                    entry.target_path
                )));
            }
        }
    }

    let mut restored_files = Vec::new();
    let mut removed_files = Vec::new();
    let mut skipped_files = Vec::new();

    for entry in manifest.files.iter().rev() {
        let target = Path::new(&entry.target_path);
        if entry.existed {
            let rel_bak = entry.backup_file.as_deref().expect("validated backup_file");
            let bak_bytes = fs::read(backup_dir.join(rel_bak))?;
            atomic_write_bytes(target, &bak_bytes)?;
            restored_files.push(entry.target_path.clone());
        } else if target.is_file() {
            fs::remove_file(target)?;
            removed_files.push(entry.target_path.clone());
        } else {
            skipped_files.push(entry.target_path.clone());
        }
    }

    Ok(RollbackReport {
        backup_id: manifest.backup_id,
        restored_files,
        removed_files,
        skipped_files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_path_rejects_win32_trailing_dot_or_space_and_atomic_write_delegates() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();

        assert!(validate_path_within_root(root, &root.join("sub/ok.json")).is_ok());
        assert!(validate_path_within_root(root, &root.join("sub/bad. ")).is_err());
        assert!(validate_path_within_root(root, &root.join("dir./ok.json")).is_err());

        let target = root.join("nested").join("cfg.json");
        atomic_write_bytes(&target, br#"{"ok":1}"#).unwrap();
        atomic_write_bytes(&target, br#"{"ok":2}"#).unwrap();
        assert_eq!(fs::read(&target).unwrap(), br#"{"ok":2}"#);
    }
}
