//! Atomic disk storage, SHA-256 verification, and strict data-only security gate for mod packs.

use crate::mod_schema::{
    parse_and_validate_mod_manifest, KiteModManifest, ModCategory, ModDataSource, ModIconName,
    ModRegion, ModRuntimeKind, MAX_MOD_MANIFEST_BYTES,
};
use crate::mod_state::{delete_mod_state_at, MOD_STATE_FILENAME};
use crate::schema::{is_valid_strict_slug, DEFAULT_TEMPLATE_ID};
use crate::store::{
    atomic_commit_staged_dir, atomic_remove_pack_dir, default_roaming_app_dir,
    extract_deflated_zip_via_os_for, extract_stored_zip_entries_for,
    inspect_and_validate_zip_for, inspect_pack_tree_for, read_timestamp_ms, sha256_hex,
    verify_sha256, TempDirGuard,
};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

pub const MAX_MOD_ARCHIVE_BYTES: usize = 5 * 1024 * 1024;
pub const MAX_MOD_UNPACKED_PACK_BYTES: u64 = 5 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ModPackKind {
    Zip,
    Manifest,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_kite_version: String,
    pub category: ModCategory,
    pub runtime_kind: ModRuntimeKind,
    pub icon_name: ModIconName,
    pub allowed_regions: Vec<ModRegion>,
    pub default_region: ModRegion,
    pub data_sources: Vec<ModDataSource>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub disk_size_bytes: u64,
    pub sha256: String,
    pub installed_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModManifestDto {
    pub id: String,
    pub manifest: KiteModManifest,
    pub disk_size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallModResultDto {
    pub id: String,
    pub removed: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModWarningDto {
    pub dir_name: String,
    pub reason: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModsInventoryDto {
    pub mods: Vec<InstalledModDto>,
    pub warnings: Vec<InstalledModWarningDto>,
}

pub fn mods_dir_at(app_dir: &Path) -> PathBuf {
    app_dir.join("mods")
}

pub fn mods_dir() -> PathBuf {
    mods_dir_at(&default_roaming_app_dir())
}

fn installed_mod_dto_from_manifest(
    manifest: KiteModManifest,
    disk_size_bytes: u64,
    sha256: String,
    installed_at_ms: i64,
) -> InstalledModDto {
    InstalledModDto {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        min_kite_version: manifest.min_kite_version,
        category: manifest.category,
        runtime_kind: manifest.runtime_kind,
        icon_name: manifest.icon_name,
        allowed_regions: manifest.allowed_regions,
        default_region: manifest.default_region,
        data_sources: manifest.data_sources,
        tags: manifest.tags,
        disk_size_bytes,
        sha256,
        installed_at_ms,
    }
}

pub fn install_mod_pack_bytes_at(
    mods_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    pack_kind: ModPackKind,
    bytes: &[u8],
) -> Result<InstalledModDto, String> {
    if !is_valid_strict_slug(expected_id) || expected_id == DEFAULT_TEMPLATE_ID {
        return Err(format!("Invalid or reserved mod id '{expected_id}'."));
    }
    if bytes.is_empty() {
        return Err("Downloaded mod pack is empty.".to_string());
    }
    if bytes.len() > MAX_MOD_ARCHIVE_BYTES {
        return Err(format!(
            "Mod pack exceeds maximum allowed size ({MAX_MOD_ARCHIVE_BYTES} bytes)."
        ));
    }

    verify_sha256(bytes, expected_sha256)?;

    fs::create_dir_all(mods_dir)
        .map_err(|err| format!("Failed creating mods root {}: {err}", mods_dir.display()))?;
    let canonical_mods_dir = fs::canonicalize(mods_dir)
        .map_err(|err| format!("Failed resolving mods root {}: {err}", mods_dir.display()))?;

    let staging_guard = TempDirGuard::create_in(mods_dir, "staging")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating staged mod pack dir: {err}"))?;

    match pack_kind {
        ModPackKind::Manifest => {
            if bytes.len() > MAX_MOD_MANIFEST_BYTES {
                return Err(format!(
                    "Single-file mod.json exceeds maximum size ({MAX_MOD_MANIFEST_BYTES} bytes)."
                ));
            }
            let manifest = parse_and_validate_mod_manifest(bytes)?;
            if manifest.id != expected_id {
                return Err(format!(
                    "Mod manifest id '{}' does not match expected id '{expected_id}'.",
                    manifest.id
                ));
            }
            fs::write(staged_pack.join("mod.json"), bytes)
                .map_err(|err| format!("Failed staging mod.json: {err}"))?;
        }
        ModPackKind::Zip => {
            let (plan, wrapper_prefix) = inspect_and_validate_zip_for(
                bytes,
                "mod.json",
                MAX_MOD_ARCHIVE_BYTES,
                MAX_MOD_UNPACKED_PACK_BYTES,
                "Mod",
            )?;
            let all_stored = plan.iter().all(|e| e.is_dir || e.compression_method == 0);
            if all_stored {
                extract_stored_zip_entries_for(
                    bytes,
                    &plan,
                    wrapper_prefix.as_deref(),
                    &staged_pack,
                    MAX_MOD_UNPACKED_PACK_BYTES,
                    "Mod",
                )?;
            } else {
                let _ = fs::remove_dir_all(&staged_pack);
                extract_deflated_zip_via_os_for(
                    bytes,
                    &staging_guard.path,
                    wrapper_prefix.as_deref(),
                    &staged_pack,
                    "mod.json",
                    MAX_MOD_MANIFEST_BYTES,
                    MAX_MOD_UNPACKED_PACK_BYTES,
                    "Mod",
                )?;
            }
        }
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving staging root: {err}"))?;
    let (disk_size_bytes, _assets) = inspect_pack_tree_for(
        &staged_pack,
        &canonical_staging_root,
        "mod.json",
        MAX_MOD_MANIFEST_BYTES,
        MAX_MOD_UNPACKED_PACK_BYTES,
        "Mod",
    )?;

    let manifest_bytes = fs::read(staged_pack.join("mod.json"))
        .map_err(|err| format!("Failed reading staged mod.json: {err}"))?;
    let manifest = parse_and_validate_mod_manifest(&manifest_bytes)?;
    if manifest.id != expected_id {
        return Err(format!(
            "Mod manifest id '{}' does not match expected id '{expected_id}'.",
            manifest.id
        ));
    }

    let target_dir = atomic_commit_staged_dir(
        mods_dir,
        &canonical_mods_dir,
        &staged_pack,
        expected_id,
        "mod",
    )?;

    let installed_at_ms = read_timestamp_ms(&target_dir.join("mod.json"));
    let manifest_sha256 = sha256_hex(&manifest_bytes);
    Ok(installed_mod_dto_from_manifest(
        manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn list_installed_mods_with_warnings_at(
    mods_dir: &Path,
) -> Result<InstalledModsInventoryDto, String> {
    if !mods_dir.is_dir() {
        return Ok(InstalledModsInventoryDto {
            mods: Vec::new(),
            warnings: Vec::new(),
        });
    }
    let canonical_root = fs::canonicalize(mods_dir)
        .map_err(|err| format!("Failed resolving mods directory {}: {err}", mods_dir.display()))?;

    let entries = fs::read_dir(mods_dir)
        .map_err(|err| format!("Failed reading mods directory {}: {err}", mods_dir.display()))?;

    let mut installed = Vec::new();
    let mut warnings = Vec::new();
    for entry in entries.flatten() {
        let Some(dir_name) = entry.file_name().to_str().map(str::to_string) else {
            warnings.push(InstalledModWarningDto {
                dir_name: entry.file_name().to_string_lossy().into_owned(),
                reason: "Mod entry has a non-UTF-8 filename.".to_string(),
            });
            continue;
        };
        if dir_name.starts_with('.') || dir_name == MOD_STATE_FILENAME {
            continue;
        }
        if dir_name == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(&dir_name) {
            warnings.push(InstalledModWarningDto {
                dir_name,
                reason: "Invalid or reserved mod pack directory name.".to_string(),
            });
            continue;
        }
        let path = entry.path();
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(err) => {
                warnings.push(InstalledModWarningDto {
                    dir_name,
                    reason: format!("Failed inspecting mod pack directory: {err}"),
                });
                continue;
            }
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            warnings.push(InstalledModWarningDto {
                dir_name,
                reason: "Mod pack entry is a symlink or not a directory.".to_string(),
            });
            continue;
        }
        let disk_size_bytes = match inspect_pack_tree_for(
            &path,
            &canonical_root,
            "mod.json",
            MAX_MOD_MANIFEST_BYTES,
            MAX_MOD_UNPACKED_PACK_BYTES,
            "Mod",
        ) {
            Ok((size, _)) => size,
            Err(reason) => {
                warnings.push(InstalledModWarningDto { dir_name, reason });
                continue;
            }
        };
        let manifest_path = path.join("mod.json");
        let manifest_bytes = match fs::read(&manifest_path) {
            Ok(bytes) => bytes,
            Err(err) => {
                warnings.push(InstalledModWarningDto {
                    dir_name,
                    reason: format!("Failed reading mod.json: {err}"),
                });
                continue;
            }
        };
        let manifest = match parse_and_validate_mod_manifest(&manifest_bytes) {
            Ok(m) => m,
            Err(reason) => {
                warnings.push(InstalledModWarningDto { dir_name, reason });
                continue;
            }
        };
        if manifest.id != dir_name {
            warnings.push(InstalledModWarningDto {
                dir_name: dir_name.clone(),
                reason: format!(
                    "Mod manifest id '{}' does not match directory '{dir_name}'.",
                    manifest.id
                ),
            });
            continue;
        }
        let installed_at_ms = read_timestamp_ms(&manifest_path);
        let manifest_sha256 = sha256_hex(&manifest_bytes);
        installed.push(installed_mod_dto_from_manifest(
            manifest,
            disk_size_bytes,
            manifest_sha256,
            installed_at_ms,
        ));
    }

    installed.sort_by(|a, b| a.id.cmp(&b.id));
    warnings.sort_by(|a, b| a.dir_name.cmp(&b.dir_name));
    Ok(InstalledModsInventoryDto {
        mods: installed,
        warnings,
    })
}

pub fn list_installed_mods_with_warnings_in(
    roaming_root: &Path,
) -> Result<InstalledModsInventoryDto, String> {
    list_installed_mods_with_warnings_at(&mods_dir_at(roaming_root))
}

pub fn list_installed_mods_with_warnings() -> Result<InstalledModsInventoryDto, String> {
    list_installed_mods_with_warnings_in(&default_roaming_app_dir())
}

pub fn list_installed_mods_at(mods_dir: &Path) -> Result<Vec<InstalledModDto>, String> {
    let inventory = list_installed_mods_with_warnings_at(mods_dir)?;
    for warning in &inventory.warnings {
        eprintln!(
            "[ModStore] Skipping invalid installed mod '{}': {}",
            warning.dir_name, warning.reason
        );
    }
    Ok(inventory.mods)
}

pub fn list_installed_mods_in(roaming_root: &Path) -> Result<Vec<InstalledModDto>, String> {
    list_installed_mods_at(&mods_dir_at(roaming_root))
}

pub fn list_installed_mods() -> Result<Vec<InstalledModDto>, String> {
    list_installed_mods_in(&default_roaming_app_dir())
}

pub fn sideload_local_mod_pack_at(
    mods_dir: &Path,
    folder_path: &Path,
) -> Result<InstalledModDto, String> {
    let raw_display = folder_path.to_string_lossy();
    if raw_display.trim().is_empty() || raw_display.contains(['\0', '\r', '\n']) {
        return Err("Mod folder path cannot be empty or contain control characters.".to_string());
    }
    let meta = fs::symlink_metadata(folder_path).map_err(|err| {
        format!(
            "Local mod folder '{}' could not be accessed: {err}",
            folder_path.display()
        )
    })?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!(
            "Local mod path '{}' must be a real directory (symlinks and files are not allowed).",
            folder_path.display()
        ));
    }

    let canonical_source = fs::canonicalize(folder_path).map_err(|err| {
        format!(
            "Failed resolving local mod folder '{}': {err}",
            folder_path.display()
        )
    })?;
    let (_source_size, source_assets) = inspect_pack_tree_for(
        &canonical_source,
        &canonical_source,
        "mod.json",
        MAX_MOD_MANIFEST_BYTES,
        MAX_MOD_UNPACKED_PACK_BYTES,
        "Mod",
    )?;

    let source_manifest_bytes = fs::read(canonical_source.join("mod.json"))
        .map_err(|err| format!("Failed reading local mod.json: {err}"))?;
    let parsed_manifest = parse_and_validate_mod_manifest(&source_manifest_bytes)?;
    let mod_id = parsed_manifest.id.clone();

    fs::create_dir_all(mods_dir)
        .map_err(|err| format!("Failed creating mods root {}: {err}", mods_dir.display()))?;
    let canonical_mods_dir = fs::canonicalize(mods_dir)
        .map_err(|err| format!("Failed resolving mods root {}: {err}", mods_dir.display()))?;

    let staging_guard = TempDirGuard::create_in(mods_dir, "sideload")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating sideload staging dir: {err}"))?;

    fs::write(staged_pack.join("mod.json"), &source_manifest_bytes)
        .map_err(|err| format!("Failed staging mod.json: {err}"))?;

    for asset in &source_assets {
        let src_file = canonical_source.join(&asset.relative_path);
        let dst_file = staged_pack.join(&asset.relative_path);
        if let Some(parent) = dst_file.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Failed creating staged asset directory: {err}"))?;
        }
        fs::copy(&src_file, &dst_file).map_err(|err| {
            format!(
                "Failed staging mod asset '{}': {err}",
                asset.relative_path
            )
        })?;
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving sideload staging root: {err}"))?;
    let (disk_size_bytes, _staged_assets) = inspect_pack_tree_for(
        &staged_pack,
        &canonical_staging_root,
        "mod.json",
        MAX_MOD_MANIFEST_BYTES,
        MAX_MOD_UNPACKED_PACK_BYTES,
        "Mod",
    )?;

    let verified_bytes = fs::read(staged_pack.join("mod.json"))
        .map_err(|err| format!("Failed verifying staged mod.json: {err}"))?;
    let verified_manifest = parse_and_validate_mod_manifest(&verified_bytes)?;
    if verified_manifest.id != mod_id {
        return Err("Staged mod manifest id changed during sideload.".to_string());
    }

    let target_dir = atomic_commit_staged_dir(
        mods_dir,
        &canonical_mods_dir,
        &staged_pack,
        &mod_id,
        "mod",
    )?;
    let installed_at_ms = read_timestamp_ms(&target_dir.join("mod.json"));
    let manifest_sha256 = sha256_hex(&verified_bytes);

    Ok(installed_mod_dto_from_manifest(
        verified_manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn sideload_local_mod_pack_in(
    roaming_root: &Path,
    folder_path: &str,
) -> Result<InstalledModDto, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("Local mod folder path cannot be empty.".to_string());
    }
    sideload_local_mod_pack_at(&mods_dir_at(roaming_root), Path::new(trimmed))
}

pub fn sideload_local_mod_pack(folder_path: &str) -> Result<InstalledModDto, String> {
    sideload_local_mod_pack_in(&default_roaming_app_dir(), folder_path)
}

pub fn read_installed_mod_manifest_at(
    mods_dir: &Path,
    id: &str,
) -> Result<InstalledModManifestDto, String> {
    let trimmed = id.trim();
    if trimmed == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(trimmed) {
        return Err(format!("Invalid or reserved mod id '{id}'."));
    }
    if !mods_dir.is_dir() {
        return Err(format!("Mod '{trimmed}' is not installed."));
    }

    let canonical_root = fs::canonicalize(mods_dir)
        .map_err(|err| format!("Failed resolving mods directory {}: {err}", mods_dir.display()))?;
    let pack_dir = mods_dir.join(trimmed);
    let meta = fs::symlink_metadata(&pack_dir)
        .map_err(|_| format!("Mod '{trimmed}' is not installed."))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!("Mod '{trimmed}' pack directory is invalid."));
    }

    let canonical_pack = fs::canonicalize(&pack_dir)
        .map_err(|err| format!("Failed resolving mod pack '{trimmed}': {err}"))?;
    if canonical_pack == canonical_root || !canonical_pack.starts_with(&canonical_root) {
        return Err(format!("Mod '{trimmed}' escapes mods directory."));
    }

    let (disk_size_bytes, _assets) = inspect_pack_tree_for(
        &canonical_pack,
        &canonical_root,
        "mod.json",
        MAX_MOD_MANIFEST_BYTES,
        MAX_MOD_UNPACKED_PACK_BYTES,
        "Mod",
    )?;
    let manifest_bytes = fs::read(canonical_pack.join("mod.json"))
        .map_err(|err| format!("Failed reading mod.json for '{trimmed}': {err}"))?;
    let manifest = parse_and_validate_mod_manifest(&manifest_bytes)?;
    if manifest.id != trimmed {
        return Err(format!(
            "Mod manifest id '{}' does not match directory '{trimmed}'.",
            manifest.id
        ));
    }

    Ok(InstalledModManifestDto {
        id: trimmed.to_string(),
        manifest,
        disk_size_bytes,
    })
}

pub fn read_installed_mod_manifest_in(
    roaming_root: &Path,
    id: &str,
) -> Result<InstalledModManifestDto, String> {
    read_installed_mod_manifest_at(&mods_dir_at(roaming_root), id)
}

pub fn read_installed_mod_manifest(id: &str) -> Result<InstalledModManifestDto, String> {
    read_installed_mod_manifest_in(&default_roaming_app_dir(), id)
}

pub fn uninstall_mod_pack_at(mods_dir: &Path, id: &str) -> Result<UninstallModResultDto, String> {
    let trimmed = id.trim();
    if trimmed == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(trimmed) {
        return Err(format!("Invalid or reserved mod id '{id}'."));
    }
    if !mods_dir.is_dir() {
        return Err(format!("Mod '{trimmed}' is not installed."));
    }

    atomic_remove_pack_dir(mods_dir, trimmed, "Mod")?;
    delete_mod_state_at(mods_dir, trimmed, None)?;

    Ok(UninstallModResultDto {
        id: trimmed.to_string(),
        removed: true,
    })
}

pub fn uninstall_mod_pack_in(
    roaming_root: &Path,
    id: &str,
) -> Result<UninstallModResultDto, String> {
    uninstall_mod_pack_at(&mods_dir_at(roaming_root), id)
}

pub fn uninstall_mod_pack(id: &str) -> Result<UninstallModResultDto, String> {
    uninstall_mod_pack_in(&default_roaming_app_dir(), id)
}
