//! Atomic disk storage, SHA-256 verification, raster magic-byte verification,
//! and strict data-only security gate for Wallpaper Packs.

use crate::store::{
    atomic_commit_staged_dir, atomic_remove_pack_dir, default_roaming_app_dir,
    extract_deflated_zip_via_os_for, extract_stored_zip_entries_for, inspect_and_validate_zip_for,
    read_timestamp_ms, sha256_hex, verify_sha256, TempDirGuard, ZipPlanEntry, MAX_PACK_FILES,
};
use crate::wallpaper_schema::{
    is_valid_wallpaper_id, parse_and_validate_wallpaper_manifest,
    validate_wallpaper_image_filename, validate_wallpaper_preview_filename, KiteWallpaperManifest,
    WallpaperCategory, WallpaperTone, MAX_WALLPAPER_MANIFEST_BYTES,
};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::Read as _;
use std::path::{Path, PathBuf};

pub const MAX_WALLPAPER_ARCHIVE_BYTES: usize = 12 * 1024 * 1024;
pub const MAX_WALLPAPER_UNPACKED_PACK_BYTES: u64 = 16 * 1024 * 1024;
pub const WALLPAPER_MANIFEST_FILENAME: &str = "wallpaper.json";

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
const JPEG_MAGIC: &[u8; 3] = &[0xFF, 0xD8, 0xFF];

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledWallpaperDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_kite_version: String,
    pub category: WallpaperCategory,
    pub tone: WallpaperTone,
    #[serde(default)]
    pub tags: Vec<String>,
    pub image: String,
    pub preview_image: String,
    pub width: u32,
    pub height: u32,
    pub preview_gradient: String,
    #[serde(default)]
    pub swatches: Vec<String>,
    pub disk_size_bytes: u64,
    pub sha256: String,
    pub installed_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallWallpaperResultDto {
    pub id: String,
    pub removed: bool,
    pub reverted_to_default: bool,
}

pub fn wallpapers_dir_at(app_dir: &Path) -> PathBuf {
    app_dir.join("wallpapers")
}

pub fn wallpapers_dir() -> PathBuf {
    wallpapers_dir_at(&default_roaming_app_dir())
}

pub fn detect_wallpaper_image_mime(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.is_empty() {
        return Err("Wallpaper image payload is empty.".to_string());
    }
    if bytes.len() >= JPEG_MAGIC.len() && &bytes[..JPEG_MAGIC.len()] == JPEG_MAGIC {
        return Ok("image/jpeg");
    }
    if bytes.starts_with(PNG_MAGIC) {
        return Ok("image/png");
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Ok("image/webp");
    }
    Err("Wallpaper image failed JPEG/PNG/WebP magic-byte verification.".to_string())
}

fn installed_wallpaper_dto_from_manifest(
    manifest: KiteWallpaperManifest,
    disk_size_bytes: u64,
    sha256: String,
    installed_at_ms: i64,
) -> InstalledWallpaperDto {
    InstalledWallpaperDto {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        min_kite_version: manifest.min_kite_version,
        category: manifest.category,
        tone: manifest.tone,
        tags: manifest.tags,
        image: manifest.image,
        preview_image: manifest.preview_image,
        width: manifest.width,
        height: manifest.height,
        preview_gradient: manifest.preview_gradient,
        swatches: manifest.swatches,
        disk_size_bytes,
        sha256,
        installed_at_ms,
    }
}

fn read_header_bytes(path: &Path, len: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path)
        .map_err(|err| format!("Failed opening wallpaper asset '{}': {err}", path.display()))?;
    let mut buf = vec![0u8; len];
    let mut total = 0usize;
    while total < len {
        let n = file
            .read(&mut buf[total..])
            .map_err(|err| format!("Failed reading wallpaper asset '{}': {err}", path.display()))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

fn expected_mime_for_extension(filename: &str) -> Result<&'static str, String> {
    match filename.rsplit_once('.').map(|(_, ext)| ext) {
        Some("jpg" | "jpeg") => Ok("image/jpeg"),
        Some("png") => Ok("image/png"),
        Some("webp") => Ok("image/webp"),
        _ => Err(format!(
            "Disallowed wallpaper image filename '{filename}'."
        )),
    }
}

fn verify_wallpaper_file_magic(path: &Path, filename: &str) -> Result<&'static str, String> {
    let expected_mime = expected_mime_for_extension(filename)?;
    let header = read_header_bytes(path, 12)?;
    let detected_mime = detect_wallpaper_image_mime(&header).map_err(|err| {
        format!("Wallpaper image '{filename}' failed magic-byte verification: {err}")
    })?;
    if detected_mime != expected_mime {
        return Err(format!(
            "Wallpaper image '{filename}' magic bytes ({detected_mime}) do not match its file extension ({expected_mime})."
        ));
    }
    Ok(detected_mime)
}

fn is_allowed_wallpaper_pack_file(name: &str) -> bool {
    name == WALLPAPER_MANIFEST_FILENAME
        || validate_wallpaper_preview_filename("packFile", name).is_ok()
        || validate_wallpaper_image_filename("packFile", name).is_ok()
}

fn validate_wallpaper_zip_plan(
    plan: &[ZipPlanEntry],
    wrapper_prefix: Option<&str>,
) -> Result<(), String> {
    for entry in plan {
        let trimmed = if entry.is_dir {
            entry.name.strip_suffix('/').unwrap_or(&entry.name)
        } else {
            entry.name.as_str()
        };
        let raw_segs: Vec<&str> = trimmed.split('/').collect();
        let rel_segs = match wrapper_prefix {
            Some(prefix) => raw_segs
                .strip_prefix(&[prefix])
                .ok_or_else(|| "Archive entry escaped wallpaper pack wrapper directory.".to_string())?,
            None => raw_segs.as_slice(),
        };

        if entry.is_dir {
            if rel_segs.is_empty() {
                continue;
            }
            return Err(format!(
                "Disallowed directory inside wallpaper pack archive: '{}'. Only top-level files are permitted.",
                entry.name
            ));
        }

        if rel_segs.len() != 1 || !is_allowed_wallpaper_pack_file(rel_segs[0]) {
            return Err(format!(
                "Disallowed file inside wallpaper pack archive: '{}'. Only wallpaper.json and top-level raster images (.jpg, .jpeg, .png, .webp) are permitted.",
                entry.name
            ));
        }
    }
    Ok(())
}

fn inspect_wallpaper_pack_tree(
    pack_root: &Path,
    canonical_boundary: &Path,
) -> Result<u64, String> {
    let canonical_pack = fs::canonicalize(pack_root).map_err(|err| {
        format!(
            "Failed resolving wallpaper pack directory {}: {err}",
            pack_root.display()
        )
    })?;
    if !canonical_pack.starts_with(canonical_boundary) {
        return Err("Wallpaper pack directory escapes allowed root.".to_string());
    }

    let mut total_bytes: u64 = 0;
    let mut file_count: usize = 0;
    let mut has_manifest = false;

    let read_dir = fs::read_dir(&canonical_pack).map_err(|err| {
        format!(
            "Failed reading wallpaper pack directory {}: {err}",
            canonical_pack.display()
        )
    })?;
    let mut top_entries: Vec<_> = read_dir.flatten().collect();
    top_entries.sort_by_key(|e| e.file_name());

    for entry in top_entries {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| {
            format!(
                "Failed inspecting wallpaper pack entry {}: {err}",
                path.display()
            )
        })?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing symbolic link inside wallpaper pack: {}",
                path.display()
            ));
        }
        let canon = fs::canonicalize(&path).map_err(|err| {
            format!(
                "Failed canonicalizing wallpaper pack entry {}: {err}",
                path.display()
            )
        })?;
        if !canon.starts_with(&canonical_pack) {
            return Err(format!(
                "Wallpaper pack entry escapes pack directory: {}",
                path.display()
            ));
        }

        let name = entry
            .file_name()
            .to_str()
            .ok_or_else(|| "Non-UTF-8 filename in wallpaper pack.".to_string())?
            .to_string();
        if name.starts_with('.') {
            return Err(format!(
                "Hidden files are not permitted in wallpaper packs: '{name}'"
            ));
        }

        if !meta.is_file() {
            return Err(format!(
                "Disallowed directory or special file inside wallpaper pack: '{name}'. Only top-level files are permitted."
            ));
        }

        file_count += 1;
        if file_count > MAX_PACK_FILES {
            return Err(format!(
                "Wallpaper pack exceeds maximum file count ({MAX_PACK_FILES})."
            ));
        }
        let size = meta.len();
        total_bytes = total_bytes.saturating_add(size);
        if total_bytes > MAX_WALLPAPER_UNPACKED_PACK_BYTES {
            return Err(format!(
                "Wallpaper pack exceeds maximum unpacked size ({MAX_WALLPAPER_UNPACKED_PACK_BYTES} bytes)."
            ));
        }

        if name == WALLPAPER_MANIFEST_FILENAME {
            if size > MAX_WALLPAPER_MANIFEST_BYTES as u64 {
                return Err(format!(
                    "{WALLPAPER_MANIFEST_FILENAME} exceeds maximum allowed size ({MAX_WALLPAPER_MANIFEST_BYTES} bytes)."
                ));
            }
            has_manifest = true;
        } else if validate_wallpaper_image_filename("wallpaperPack", &name).is_ok() {
            verify_wallpaper_file_magic(&canon, &name)?;
        } else {
            return Err(format!(
                "Disallowed file inside wallpaper pack: '{name}'. Only wallpaper.json and top-level raster images (.jpg, .jpeg, .png, .webp) are permitted."
            ));
        }
    }

    if !has_manifest {
        return Err(format!(
            "Wallpaper pack is missing {WALLPAPER_MANIFEST_FILENAME} at pack root."
        ));
    }

    Ok(total_bytes)
}

fn verify_referenced_wallpaper_file(
    canonical_pack: &Path,
    filename: &str,
    role: &str,
) -> Result<PathBuf, String> {
    let asset_path = canonical_pack.join(filename);
    let meta = fs::symlink_metadata(&asset_path)
        .map_err(|_| format!("Wallpaper pack is missing referenced {role} '{filename}'."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "Wallpaper pack {role} '{filename}' must be a regular non-symlink file."
        ));
    }
    let canon = fs::canonicalize(&asset_path)
        .map_err(|err| format!("Failed resolving wallpaper pack {role} '{filename}': {err}"))?;
    if !canon.starts_with(canonical_pack) {
        return Err(format!(
            "Wallpaper pack {role} '{filename}' escapes pack directory."
        ));
    }
    verify_wallpaper_file_magic(&canon, filename)?;
    Ok(canon)
}

fn verify_manifest_assets_present(
    canonical_pack: &Path,
    manifest: &KiteWallpaperManifest,
) -> Result<(), String> {
    verify_referenced_wallpaper_file(canonical_pack, &manifest.image, "image")?;
    verify_referenced_wallpaper_file(canonical_pack, &manifest.preview_image, "previewImage")?;
    Ok(())
}

pub fn install_wallpaper_pack_bytes_at(
    wallpapers_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    bytes: &[u8],
) -> Result<InstalledWallpaperDto, String> {
    if !is_valid_wallpaper_id(expected_id) {
        return Err(format!("Invalid or reserved wallpaper id '{expected_id}'."));
    }
    if bytes.is_empty() {
        return Err("Downloaded wallpaper pack is empty.".to_string());
    }
    if bytes.len() > MAX_WALLPAPER_ARCHIVE_BYTES {
        return Err(format!(
            "Wallpaper pack exceeds maximum allowed size ({MAX_WALLPAPER_ARCHIVE_BYTES} bytes)."
        ));
    }

    verify_sha256(bytes, expected_sha256)?;

    let (plan, wrapper_prefix) = inspect_and_validate_zip_for(
        bytes,
        WALLPAPER_MANIFEST_FILENAME,
        MAX_WALLPAPER_ARCHIVE_BYTES,
        MAX_WALLPAPER_UNPACKED_PACK_BYTES,
        "Wallpaper pack",
    )?;
    validate_wallpaper_zip_plan(&plan, wrapper_prefix.as_deref())?;

    fs::create_dir_all(wallpapers_dir).map_err(|err| {
        format!(
            "Failed creating wallpapers root {}: {err}",
            wallpapers_dir.display()
        )
    })?;
    let canonical_wallpapers_dir = fs::canonicalize(wallpapers_dir).map_err(|err| {
        format!(
            "Failed resolving wallpapers root {}: {err}",
            wallpapers_dir.display()
        )
    })?;

    let staging_guard = TempDirGuard::create_in(wallpapers_dir, "staging")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating staged wallpaper pack dir: {err}"))?;

    let all_stored = plan.iter().all(|e| e.is_dir || e.compression_method == 0);
    if all_stored {
        extract_stored_zip_entries_for(
            bytes,
            &plan,
            wrapper_prefix.as_deref(),
            &staged_pack,
            MAX_WALLPAPER_UNPACKED_PACK_BYTES,
            "Wallpaper pack",
        )?;
    } else {
        let _ = fs::remove_dir_all(&staged_pack);
        extract_deflated_zip_via_os_for(
            bytes,
            &staging_guard.path,
            wrapper_prefix.as_deref(),
            &staged_pack,
            WALLPAPER_MANIFEST_FILENAME,
            MAX_WALLPAPER_MANIFEST_BYTES,
            MAX_WALLPAPER_UNPACKED_PACK_BYTES,
            "Wallpaper pack",
        )?;
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving wallpaper staging root: {err}"))?;
    let disk_size_bytes = inspect_wallpaper_pack_tree(&staged_pack, &canonical_staging_root)?;

    let canonical_staged_pack = fs::canonicalize(&staged_pack)
        .map_err(|err| format!("Failed resolving staged wallpaper pack dir: {err}"))?;
    let manifest_bytes = fs::read(canonical_staged_pack.join(WALLPAPER_MANIFEST_FILENAME))
        .map_err(|err| format!("Failed reading staged {WALLPAPER_MANIFEST_FILENAME}: {err}"))?;
    let manifest = parse_and_validate_wallpaper_manifest(&manifest_bytes)?;
    if manifest.id != expected_id {
        return Err(format!(
            "Wallpaper manifest id '{}' does not match expected id '{expected_id}'.",
            manifest.id
        ));
    }

    verify_manifest_assets_present(&canonical_staged_pack, &manifest)?;

    let target_dir = atomic_commit_staged_dir(
        wallpapers_dir,
        &canonical_wallpapers_dir,
        &staged_pack,
        expected_id,
        "wallpaper pack",
    )?;

    let installed_at_ms = read_timestamp_ms(&target_dir.join(WALLPAPER_MANIFEST_FILENAME));
    let manifest_sha256 = sha256_hex(&manifest_bytes);
    Ok(installed_wallpaper_dto_from_manifest(
        manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn install_wallpaper_pack_bytes_in(
    app_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    bytes: &[u8],
) -> Result<InstalledWallpaperDto, String> {
    install_wallpaper_pack_bytes_at(
        &wallpapers_dir_at(app_dir),
        expected_id,
        expected_sha256,
        bytes,
    )
}

pub fn sideload_local_wallpaper_pack_at(
    wallpapers_dir: &Path,
    folder_path: &Path,
) -> Result<InstalledWallpaperDto, String> {
    let raw_display = folder_path.to_string_lossy();
    if raw_display.trim().is_empty() || raw_display.contains(['\0', '\r', '\n']) {
        return Err(
            "Wallpaper pack folder path cannot be empty or contain control characters.".to_string(),
        );
    }
    let meta = fs::symlink_metadata(folder_path).map_err(|err| {
        format!(
            "Local wallpaper pack folder '{}' could not be accessed: {err}",
            folder_path.display()
        )
    })?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!(
            "Local wallpaper pack path '{}' must be a real directory (symlinks and files are not allowed).",
            folder_path.display()
        ));
    }

    let canonical_source = fs::canonicalize(folder_path).map_err(|err| {
        format!(
            "Failed resolving local wallpaper pack folder '{}': {err}",
            folder_path.display()
        )
    })?;

    let source_manifest_path = canonical_source.join(WALLPAPER_MANIFEST_FILENAME);
    let manifest_meta = fs::symlink_metadata(&source_manifest_path).map_err(|_| {
        format!(
            "Local wallpaper pack folder '{}' is missing {WALLPAPER_MANIFEST_FILENAME}.",
            folder_path.display()
        )
    })?;
    if manifest_meta.file_type().is_symlink() || !manifest_meta.is_file() {
        return Err(format!(
            "Local {WALLPAPER_MANIFEST_FILENAME} must be a regular non-symlink file."
        ));
    }
    if manifest_meta.len() > MAX_WALLPAPER_MANIFEST_BYTES as u64 {
        return Err(format!(
            "Local {WALLPAPER_MANIFEST_FILENAME} exceeds maximum allowed size ({MAX_WALLPAPER_MANIFEST_BYTES} bytes)."
        ));
    }
    let source_manifest_bytes = fs::read(&source_manifest_path)
        .map_err(|err| format!("Failed reading local {WALLPAPER_MANIFEST_FILENAME}: {err}"))?;
    let parsed_manifest = parse_and_validate_wallpaper_manifest(&source_manifest_bytes)?;
    let pack_id = parsed_manifest.id.clone();

    verify_manifest_assets_present(&canonical_source, &parsed_manifest)?;

    fs::create_dir_all(wallpapers_dir).map_err(|err| {
        format!(
            "Failed creating wallpapers root {}: {err}",
            wallpapers_dir.display()
        )
    })?;
    let canonical_wallpapers_dir = fs::canonicalize(wallpapers_dir).map_err(|err| {
        format!(
            "Failed resolving wallpapers root {}: {err}",
            wallpapers_dir.display()
        )
    })?;

    let staging_guard = TempDirGuard::create_in(wallpapers_dir, "sideload")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating wallpaper sideload staging dir: {err}"))?;

    fs::write(
        staged_pack.join(WALLPAPER_MANIFEST_FILENAME),
        &source_manifest_bytes,
    )
    .map_err(|err| format!("Failed staging {WALLPAPER_MANIFEST_FILENAME}: {err}"))?;

    fs::copy(
        canonical_source.join(&parsed_manifest.image),
        staged_pack.join(&parsed_manifest.image),
    )
    .map_err(|err| format!("Failed staging wallpaper image '{}': {err}", parsed_manifest.image))?;

    if parsed_manifest.preview_image != parsed_manifest.image {
        fs::copy(
            canonical_source.join(&parsed_manifest.preview_image),
            staged_pack.join(&parsed_manifest.preview_image),
        )
        .map_err(|err| {
            format!(
                "Failed staging wallpaper preview '{}': {err}",
                parsed_manifest.preview_image
            )
        })?;
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving wallpaper sideload staging root: {err}"))?;
    let disk_size_bytes = inspect_wallpaper_pack_tree(&staged_pack, &canonical_staging_root)?;

    let canonical_staged_pack = fs::canonicalize(&staged_pack)
        .map_err(|err| format!("Failed resolving wallpaper sideload staged pack dir: {err}"))?;
    let verified_bytes = fs::read(canonical_staged_pack.join(WALLPAPER_MANIFEST_FILENAME))
        .map_err(|err| format!("Failed verifying staged {WALLPAPER_MANIFEST_FILENAME}: {err}"))?;
    let verified_manifest = parse_and_validate_wallpaper_manifest(&verified_bytes)?;
    if verified_manifest.id != pack_id {
        return Err("Staged wallpaper manifest id changed during sideload.".to_string());
    }
    verify_manifest_assets_present(&canonical_staged_pack, &verified_manifest)?;

    let target_dir = atomic_commit_staged_dir(
        wallpapers_dir,
        &canonical_wallpapers_dir,
        &staged_pack,
        &pack_id,
        "wallpaper pack",
    )?;
    let installed_at_ms = read_timestamp_ms(&target_dir.join(WALLPAPER_MANIFEST_FILENAME));
    let manifest_sha256 = sha256_hex(&verified_bytes);

    Ok(installed_wallpaper_dto_from_manifest(
        verified_manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn sideload_local_wallpaper_pack_in(
    app_dir: &Path,
    folder_path: &str,
) -> Result<InstalledWallpaperDto, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("Local wallpaper pack folder path cannot be empty.".to_string());
    }
    sideload_local_wallpaper_pack_at(&wallpapers_dir_at(app_dir), Path::new(trimmed))
}

pub fn sideload_local_wallpaper_pack(folder_path: &str) -> Result<InstalledWallpaperDto, String> {
    sideload_local_wallpaper_pack_in(&default_roaming_app_dir(), folder_path)
}

pub fn list_installed_wallpapers_at(
    wallpapers_dir: &Path,
) -> Result<Vec<InstalledWallpaperDto>, String> {
    if !wallpapers_dir.is_dir() {
        return Ok(Vec::new());
    }
    let canonical_root = fs::canonicalize(wallpapers_dir).map_err(|err| {
        format!(
            "Failed resolving wallpapers directory {}: {err}",
            wallpapers_dir.display()
        )
    })?;

    let entries = fs::read_dir(wallpapers_dir).map_err(|err| {
        format!(
            "Failed reading wallpapers directory {}: {err}",
            wallpapers_dir.display()
        )
    })?;

    let mut installed = Vec::new();
    for entry in entries.flatten() {
        let Some(dir_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if dir_name.starts_with('.') || !is_valid_wallpaper_id(&dir_name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Ok(disk_size_bytes) = inspect_wallpaper_pack_tree(&path, &canonical_root) else {
            continue;
        };
        let Ok(canonical_pack) = fs::canonicalize(&path) else {
            continue;
        };
        let manifest_path = canonical_pack.join(WALLPAPER_MANIFEST_FILENAME);
        let Ok(manifest_bytes) = fs::read(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = parse_and_validate_wallpaper_manifest(&manifest_bytes) else {
            continue;
        };
        if manifest.id != dir_name {
            continue;
        }
        if verify_manifest_assets_present(&canonical_pack, &manifest).is_err() {
            continue;
        }
        let installed_at_ms = read_timestamp_ms(&manifest_path);
        let manifest_sha256 = sha256_hex(&manifest_bytes);
        installed.push(installed_wallpaper_dto_from_manifest(
            manifest,
            disk_size_bytes,
            manifest_sha256,
            installed_at_ms,
        ));
    }

    installed.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(installed)
}

pub fn list_installed_wallpapers_in(app_dir: &Path) -> Result<Vec<InstalledWallpaperDto>, String> {
    list_installed_wallpapers_at(&wallpapers_dir_at(app_dir))
}

pub fn list_installed_wallpapers() -> Result<Vec<InstalledWallpaperDto>, String> {
    list_installed_wallpapers_in(&default_roaming_app_dir())
}

pub fn uninstall_wallpaper_pack_at(
    wallpapers_dir: &Path,
    id: &str,
    active_id: &str,
) -> Result<UninstallWallpaperResultDto, String> {
    let trimmed = id.trim();
    if !is_valid_wallpaper_id(trimmed) {
        return Err(format!("Invalid or reserved wallpaper id '{id}'."));
    }
    if !wallpapers_dir.is_dir() {
        return Err(format!("Wallpaper '{trimmed}' is not installed."));
    }

    atomic_remove_pack_dir(wallpapers_dir, trimmed, "Wallpaper pack")?;

    let removed = true;
    let reverted_to_default = removed && active_id.trim() == trimmed;
    Ok(UninstallWallpaperResultDto {
        id: trimmed.to_string(),
        removed,
        reverted_to_default,
    })
}

pub fn uninstall_wallpaper_pack_in(
    app_dir: &Path,
    id: &str,
    active_id: &str,
) -> Result<UninstallWallpaperResultDto, String> {
    uninstall_wallpaper_pack_at(&wallpapers_dir_at(app_dir), id, active_id)
}

pub fn uninstall_wallpaper_pack(
    id: &str,
    active_id: &str,
) -> Result<UninstallWallpaperResultDto, String> {
    uninstall_wallpaper_pack_in(&default_roaming_app_dir(), id, active_id)
}

/// Strict jail validator for the `kite-wallpaper://` URI scheme protocol.
/// Only resolves top-level raster files (`<slug>.{jpg,jpeg,png,webp}`) inside `wallpapers_dir/<id>/`.
pub fn resolve_wallpaper_asset_path_at(
    wallpapers_dir: &Path,
    id: &str,
    rel_path: &str,
) -> Result<PathBuf, String> {
    let trimmed_id = id.trim();
    if !is_valid_wallpaper_id(trimmed_id) {
        return Err(format!("Invalid or reserved wallpaper id '{id}'."));
    }

    let trimmed_rel = rel_path.trim();
    validate_wallpaper_image_filename("relPath", trimmed_rel).map_err(|_| {
        format!(
            "Disallowed wallpaper relative asset path '{rel_path}' (must be a top-level raster image .jpg/.jpeg/.png/.webp)."
        )
    })?;

    if !wallpapers_dir.is_dir() {
        return Err(format!("Wallpaper '{trimmed_id}' is not installed."));
    }

    let canonical_root = fs::canonicalize(wallpapers_dir).map_err(|err| {
        format!(
            "Failed resolving wallpapers directory {}: {err}",
            wallpapers_dir.display()
        )
    })?;

    let pack_dir = wallpapers_dir.join(trimmed_id);
    let pack_meta = fs::symlink_metadata(&pack_dir)
        .map_err(|_| format!("Wallpaper '{trimmed_id}' is not installed."))?;
    if pack_meta.file_type().is_symlink() || !pack_meta.is_dir() {
        return Err(format!("Wallpaper '{trimmed_id}' directory is invalid."));
    }
    let canonical_pack_dir = fs::canonicalize(&pack_dir)
        .map_err(|err| format!("Failed resolving wallpaper '{trimmed_id}': {err}"))?;
    if canonical_pack_dir == canonical_root || !canonical_pack_dir.starts_with(&canonical_root) {
        return Err(format!(
            "Wallpaper '{trimmed_id}' escapes wallpapers directory."
        ));
    }

    let target = canonical_pack_dir.join(trimmed_rel);
    let target_meta = fs::symlink_metadata(&target).map_err(|_| {
        format!("Wallpaper asset '{trimmed_rel}' not found in '{trimmed_id}'.")
    })?;
    if target_meta.file_type().is_symlink() || !target_meta.is_file() {
        return Err(format!(
            "Wallpaper asset '{trimmed_rel}' in '{trimmed_id}' must be a regular non-symlink file."
        ));
    }

    let canonical_target = fs::canonicalize(&target)
        .map_err(|err| format!("Failed resolving wallpaper asset '{trimmed_rel}': {err}"))?;
    if !canonical_target.starts_with(&canonical_pack_dir) {
        return Err(format!(
            "Wallpaper asset '{trimmed_rel}' escapes wallpaper directory."
        ));
    }

    Ok(canonical_target)
}

pub fn resolve_wallpaper_asset_path_in(
    app_dir: &Path,
    id: &str,
    rel_path: &str,
) -> Result<PathBuf, String> {
    resolve_wallpaper_asset_path_at(&wallpapers_dir_at(app_dir), id, rel_path)
}

pub fn resolve_wallpaper_asset_path(id: &str, rel_path: &str) -> Result<PathBuf, String> {
    resolve_wallpaper_asset_path_in(&default_roaming_app_dir(), id, rel_path)
}
