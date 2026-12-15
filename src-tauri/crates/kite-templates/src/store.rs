//! Atomic disk storage, SHA-256 verification, and strict data-only security gate for template packs.

use crate::schema::{
    is_allowed_asset_filename, is_valid_template_slug, parse_and_validate_manifest,
    validate_relative_raster_asset_path, KiteTemplateManifest, TemplateWireframeDescriptor,
    DEFAULT_TEMPLATE_ID, MAX_MANIFEST_BYTES,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_ARCHIVE_BYTES: usize = 15 * 1024 * 1024;
pub const MAX_UNPACKED_PACK_BYTES: u64 = 15 * 1024 * 1024;
pub const MAX_PACK_FILES: usize = 64;
pub const MAX_ZIP_ENTRIES: usize = 128;
const ARCHIVE_EXTRACT_TIMEOUT_SECS: u64 = 30;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TemplatePackKind {
    Zip,
    Manifest,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTemplateDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    #[serde(default)]
    pub author: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    pub disk_size_bytes: u64,
    pub installed_at: i64,
    pub preview_wireframe: TemplateWireframeDescriptor,
    #[serde(default)]
    pub swatches: Vec<String>,
    #[serde(default)]
    pub preview_image_url: Option<String>,
    #[serde(default)]
    pub preview_image_asset: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTemplateAssetDto {
    pub relative_path: String,
    pub absolute_path: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledTemplateManifestDto {
    pub id: String,
    pub manifest: KiteTemplateManifest,
    pub pack_dir: String,
    pub assets: Vec<InstalledTemplateAssetDto>,
    pub disk_size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallTemplateResultDto {
    pub id: String,
    pub removed: bool,
    pub active_template_id: String,
    pub reverted_to_default: bool,
}

pub(crate) struct TempDirGuard {
    pub(crate) path: PathBuf,
}

impl TempDirGuard {
    pub(crate) fn create_in(parent: &Path, prefix: &str) -> Result<Self, String> {
        fs::create_dir_all(parent)
            .map_err(|err| format!("Failed to create directory {}: {err}", parent.display()))?;
        let dir = parent.join(format!(".{prefix}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir)
            .map_err(|err| format!("Failed to create staging directory {}: {err}", dir.display()))?;
        Ok(Self { path: dir })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn app_data_folder_for(is_windows: bool, is_debug: bool) -> &'static str {
    match (is_windows, is_debug) {
        (true, true) => "Kite Code Dev",
        (true, false) => "Kite Code",
        (false, true) => "kite-code-dev",
        (false, false) => "kite-code",
    }
}

#[cfg(test)]
fn app_data_folder() -> &'static str {
    app_data_folder_for(cfg!(windows), cfg!(debug_assertions))
}

fn resolve_app_data_dir_with_env(
    is_windows: bool,
    is_debug: bool,
    appdata: Option<&str>,
    userprofile: Option<&str>,
    xdg_data_home: Option<&str>,
    home: Option<&str>,
    temp_dir: &Path,
) -> PathBuf {
    let non_empty = |opt: Option<&str>| -> Option<PathBuf> {
        opt.map(str::trim)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let base = if is_windows {
        non_empty(appdata)
            .or_else(|| {
                non_empty(userprofile)
                    .or_else(|| non_empty(home))
                    .map(|h| h.join("AppData").join("Roaming"))
            })
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    } else {
        non_empty(xdg_data_home)
            .or_else(|| non_empty(home).map(|h| h.join(".local").join("share")))
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    };
    base.join(app_data_folder_for(is_windows, is_debug))
}

#[cfg(test)]
fn is_isolated_test_appdata(raw: &str) -> bool {
    let norm = raw.trim().to_ascii_lowercase().replace('\\', "/");
    let norm_trimmed = norm.trim_end_matches('/');
    if norm_trimmed.is_empty() {
        return false;
    }
    let temp_norm = std::env::temp_dir()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('\\', "/");
    let temp_trimmed = temp_norm.trim_end_matches('/');
    (!temp_trimmed.is_empty() && norm_trimmed.starts_with(temp_trimmed))
        || norm_trimmed.contains("f5-routines-test")
        || norm_trimmed.contains("kite-test")
        || norm_trimmed.contains("kite-cargo-test")
        || (!norm_trimmed.ends_with("/appdata/roaming") && !norm_trimmed.ends_with("/.local/share"))
}

#[cfg(test)]
fn resolve_test_roaming_app_dir(appdata: Option<&str>, fallback: &Path) -> PathBuf {
    if let Some(raw) = appdata.filter(|raw| is_isolated_test_appdata(raw)) {
        return PathBuf::from(raw).join(app_data_folder());
    }
    fallback.join(app_data_folder())
}

pub fn default_roaming_app_dir() -> PathBuf {
    #[cfg(test)]
    {
        static TEST_APPDATA_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        let fallback = TEST_APPDATA_ROOT.get_or_init(|| {
            let dir = std::env::temp_dir().join(format!(
                "kite-templates-cargo-test-{}-{}",
                std::process::id(),
                Uuid::new_v4().simple()
            ));
            let _ = fs::create_dir_all(&dir);
            dir
        });
        let override_dir = if cfg!(windows) {
            std::env::var("APPDATA").ok()
        } else {
            std::env::var("XDG_DATA_HOME")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| std::env::var("APPDATA").ok())
        };
        return resolve_test_roaming_app_dir(override_dir.as_deref(), fallback);
    }
    #[cfg(not(test))]
    {
        resolve_app_data_dir_with_env(
            cfg!(windows),
            cfg!(debug_assertions),
            std::env::var("APPDATA").ok().as_deref(),
            std::env::var("USERPROFILE").ok().as_deref(),
            std::env::var("XDG_DATA_HOME").ok().as_deref(),
            std::env::var("HOME").ok().as_deref(),
            &std::env::temp_dir(),
        )
    }
}

pub fn templates_dir_at(app_dir: &Path) -> PathBuf {
    app_dir.join("templates")
}

pub fn templates_dir() -> PathBuf {
    templates_dir_at(&default_roaming_app_dir())
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn normalize_sha256_hex(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().to_ascii_lowercase();
    if trimmed.len() != 64 || !trimmed.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("Expected a 64-character hexadecimal SHA-256 digest.".to_string());
    }
    Ok(trimmed)
}

pub fn verify_sha256(bytes: &[u8], expected_hex: &str) -> Result<(), String> {
    let expected = normalize_sha256_hex(expected_hex)?;
    let actual = sha256_hex(bytes);
    if actual != expected {
        return Err(format!(
            "Template pack SHA-256 verification failed (expected {expected}, got {actual})."
        ));
    }
    Ok(())
}

#[derive(Debug, Clone)]
pub(crate) struct ZipPlanEntry {
    pub(crate) name: String,
    pub(crate) is_dir: bool,
    pub(crate) compression_method: u16,
    pub(crate) compressed_size: u32,
    pub(crate) uncompressed_size: u32,
    pub(crate) local_header_offset: u32,
}

fn validate_zip_entry_segments(raw_name: &str, is_dir: bool) -> Result<Vec<String>, String> {
    if raw_name.is_empty() || raw_name.contains(['\0', '\r', '\n']) {
        return Err("Refusing archive entry with empty or control-character name.".to_string());
    }
    if raw_name.starts_with('/') || raw_name.starts_with('\\') {
        return Err(format!(
            "Refusing archive entry with leading path separator: '{raw_name}'"
        ));
    }
    if raw_name.contains('\\') {
        return Err(format!(
            "Refusing archive entry containing backslash: '{raw_name}'"
        ));
    }
    let bytes = raw_name.as_bytes();
    if (bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic()) || raw_name.contains(':')
    {
        return Err(format!(
            "Refusing archive entry with drive prefix or colon: '{raw_name}'"
        ));
    }

    let trimmed = if is_dir {
        raw_name.strip_suffix('/').unwrap_or(raw_name)
    } else {
        raw_name
    };
    if trimmed.is_empty() {
        return Err("Refusing root directory entry in archive.".to_string());
    }

    let mut segments = Vec::new();
    for seg in trimmed.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.starts_with('.') {
            return Err(format!(
                "Refusing archive entry with unsafe path segment '{seg}': '{raw_name}'"
            ));
        }
        segments.push(seg.to_string());
    }

    Ok(segments)
}

pub(crate) fn inspect_and_validate_zip_for(
    bytes: &[u8],
    manifest_filename: &str,
    max_archive_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
) -> Result<(Vec<ZipPlanEntry>, Option<String>), String> {
    inspect_and_validate_zip_with_limit(
        bytes,
        manifest_filename,
        max_archive_bytes,
        max_unpacked_bytes,
        pack_label,
        MAX_PACK_FILES,
    )
}

pub(crate) fn inspect_and_validate_zip_with_limit(
    bytes: &[u8],
    manifest_filename: &str,
    max_archive_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
    max_files: usize,
) -> Result<(Vec<ZipPlanEntry>, Option<String>), String> {
    if bytes.len() > max_archive_bytes {
        return Err(format!(
            "{pack_label} archive exceeds maximum allowed size ({max_archive_bytes} bytes)."
        ));
    }
    if bytes.len() < 22 {
        return Err(format!("Invalid .zip {pack_label} pack: file is too small."));
    }

    let min_offset = bytes.len().saturating_sub(22 + 65535);
    let mut eocd_pos = None;
    let mut pos = bytes.len() - 22;
    loop {
        if bytes[pos..pos + 4] == [0x50, 0x4b, 0x05, 0x06] {
            let comment_len = u16::from_le_bytes([bytes[pos + 20], bytes[pos + 21]]) as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
        if pos == min_offset {
            break;
        }
        pos -= 1;
    }

    let eocd = eocd_pos
        .ok_or_else(|| "Invalid .zip template pack: missing End of Central Directory.".to_string())?;
    let disk_num = u16::from_le_bytes([bytes[eocd + 4], bytes[eocd + 5]]);
    let cd_disk = u16::from_le_bytes([bytes[eocd + 6], bytes[eocd + 7]]);
    let disk_entries = u16::from_le_bytes([bytes[eocd + 8], bytes[eocd + 9]]);
    let total_entries = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]);
    let cd_size = u32::from_le_bytes([
        bytes[eocd + 12],
        bytes[eocd + 13],
        bytes[eocd + 14],
        bytes[eocd + 15],
    ]);
    let cd_offset = u32::from_le_bytes([
        bytes[eocd + 16],
        bytes[eocd + 17],
        bytes[eocd + 18],
        bytes[eocd + 19],
    ]);

    if disk_num != 0 || cd_disk != 0 || disk_entries != total_entries {
        return Err("Multi-disk .zip template packs are not supported.".to_string());
    }
    if total_entries == u16::MAX || cd_size == u32::MAX || cd_offset == u32::MAX {
        return Err("ZIP64 template packs are not supported.".to_string());
    }
    let max_zip_entries = MAX_ZIP_ENTRIES.max(max_files.saturating_mul(2));
    if total_entries == 0 || (total_entries as usize) > max_zip_entries {
        return Err(format!(
            "{pack_label} pack entry count ({total_entries}) must be between 1 and {max_zip_entries}."
        ));
    }

    let mut cursor = cd_offset as usize;
    let cd_end = cursor
        .checked_add(cd_size as usize)
        .ok_or_else(|| "Invalid .zip central directory bounds.".to_string())?;
    if cd_end > eocd {
        return Err("Invalid .zip template pack: central directory out of bounds.".to_string());
    }

    let mut entries = Vec::with_capacity(total_entries as usize);
    let mut seen_names = HashSet::new();
    let mut total_uncompressed: u64 = 0;
    let mut file_count: usize = 0;
    let mut manifest_paths: Vec<Vec<String>> = Vec::new();
    let mut all_file_segments: Vec<Vec<String>> = Vec::new();

    for _ in 0..total_entries {
        if cursor + 46 > cd_end || bytes[cursor..cursor + 4] != [0x50, 0x4b, 0x01, 0x02] {
            return Err("Invalid .zip template pack: malformed central directory entry.".to_string());
        }
        let version_made_by = u16::from_le_bytes([bytes[cursor + 4], bytes[cursor + 5]]);
        let flags = u16::from_le_bytes([bytes[cursor + 8], bytes[cursor + 9]]);
        let compression_method = u16::from_le_bytes([bytes[cursor + 10], bytes[cursor + 11]]);
        let compressed_size = u32::from_le_bytes([
            bytes[cursor + 20],
            bytes[cursor + 21],
            bytes[cursor + 22],
            bytes[cursor + 23],
        ]);
        let uncompressed_size = u32::from_le_bytes([
            bytes[cursor + 24],
            bytes[cursor + 25],
            bytes[cursor + 26],
            bytes[cursor + 27],
        ]);
        let fname_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let external_attr = u32::from_le_bytes([
            bytes[cursor + 38],
            bytes[cursor + 39],
            bytes[cursor + 40],
            bytes[cursor + 41],
        ]);
        let local_header_offset = u32::from_le_bytes([
            bytes[cursor + 42],
            bytes[cursor + 43],
            bytes[cursor + 44],
            bytes[cursor + 45],
        ]);

        let name_start = cursor + 46;
        let name_end = name_start + fname_len;
        let next_cursor = name_end + extra_len + comment_len;
        if next_cursor > cd_end {
            return Err("Invalid .zip template pack: entry metadata out of bounds.".to_string());
        }

        if (flags & 0x0001) != 0 {
            return Err("Encrypted .zip template packs are not supported.".to_string());
        }
        if compressed_size == u32::MAX || uncompressed_size == u32::MAX {
            return Err("ZIP64 entry sizes are not supported in template packs.".to_string());
        }

        let host_os = version_made_by >> 8;
        if host_os == 3 {
            let unix_type = (external_attr >> 16) & 0o170000;
            if unix_type == 0o120000 {
                return Err("Refusing template archive containing symbolic link entries.".to_string());
            }
            if unix_type != 0 && unix_type != 0o100000 && unix_type != 0o040000 {
                return Err("Refusing template archive containing special filesystem entries.".to_string());
            }
        }
        if matches!(host_os, 0 | 10 | 14) && (external_attr & 0x0400) != 0 {
            return Err("Refusing template archive containing reparse-point/symlink entries.".to_string());
        }

        let entry_name = std::str::from_utf8(&bytes[name_start..name_end])
            .map_err(|_| "Invalid .zip template pack: non-UTF-8 entry name.".to_string())?;
        let is_dir = entry_name.ends_with('/');
        let segments = validate_zip_entry_segments(entry_name, is_dir)?;

        let normalized_key = segments.join("/").to_ascii_lowercase();
        if !is_dir && !seen_names.insert(normalized_key) {
            return Err(format!(
                "Duplicate file entry in template archive: '{entry_name}'"
            ));
        }

        if is_dir {
            if uncompressed_size != 0 {
                return Err(format!(
                    "Invalid directory entry '{entry_name}' with non-zero uncompressed size."
                ));
            }
        } else {
            file_count += 1;
            if file_count > max_files {
                return Err(format!(
                    "{pack_label} archive exceeds maximum file count ({max_files})."
                ));
            }
            total_uncompressed = total_uncompressed.saturating_add(uncompressed_size as u64);
            if total_uncompressed > max_unpacked_bytes {
                return Err(format!(
                    "{pack_label} archive unpacked size exceeds {max_unpacked_bytes} bytes."
                ));
            }

            if !matches!(compression_method, 0 | 8) {
                return Err(format!(
                    "Unsupported ZIP compression method {compression_method} for '{entry_name}'."
                ));
            }

            let file_name = segments.last().map(String::as_str).unwrap_or("");
            if file_name == manifest_filename {
                manifest_paths.push(segments.clone());
            } else if !is_allowed_asset_filename(file_name) {
                return Err(format!(
                    "Disallowed file type in {pack_label} pack: '{entry_name}'. Only {manifest_filename} and static raster assets (.webp, .png, .jpg, .jpeg) are permitted."
                ));
            }
            all_file_segments.push(segments);
        }

        entries.push(ZipPlanEntry {
            name: entry_name.to_string(),
            is_dir,
            compression_method,
            compressed_size,
            uncompressed_size,
            local_header_offset,
        });

        cursor = next_cursor;
    }

    if manifest_paths.len() != 1 {
        return Err(format!(
            "{pack_label} pack must contain exactly one {manifest_filename} (found {}).",
            manifest_paths.len()
        ));
    }

    let manifest_segs = &manifest_paths[0];
    let wrapper_prefix = match manifest_segs.len() {
        1 => None,
        2 => {
            let wrapper = &manifest_segs[0];
            for segs in &all_file_segments {
                if segs.first() != Some(wrapper) {
                    return Err(format!(
                        "{pack_label} pack files must live inside the same pack root as {manifest_filename}."
                    ));
                }
            }
            Some(wrapper.clone())
        }
        _ => {
            return Err(format!(
                "{manifest_filename} must be at archive root or inside a single top-level directory."
            ));
        }
    };

    Ok((entries, wrapper_prefix))
}

pub(crate) fn extract_stored_zip_entries_for(
    bytes: &[u8],
    entries: &[ZipPlanEntry],
    wrapper_prefix: Option<&str>,
    dest_dir: &Path,
    max_unpacked_bytes: u64,
    pack_label: &str,
) -> Result<(), String> {
    let canonical_dest = fs::canonicalize(dest_dir)
        .map_err(|err| format!("Failed resolving extract directory: {err}"))?;
    let mut written_bytes: u64 = 0;

    for entry in entries {
        if entry.is_dir {
            continue;
        }
        if entry.compression_method != 0 {
            return Err("Internal error: non-stored entry passed to stored extractor.".to_string());
        }

        let lh = entry.local_header_offset as usize;
        if lh + 30 > bytes.len() || bytes[lh..lh + 4] != [0x50, 0x4b, 0x03, 0x04] {
            return Err(format!(
                "Invalid local file header for archive entry '{}'.",
                entry.name
            ));
        }
        let lh_fname_len = u16::from_le_bytes([bytes[lh + 26], bytes[lh + 27]]) as usize;
        let lh_extra_len = u16::from_le_bytes([bytes[lh + 28], bytes[lh + 29]]) as usize;
        let data_start = lh
            .checked_add(30)
            .and_then(|v| v.checked_add(lh_fname_len))
            .and_then(|v| v.checked_add(lh_extra_len))
            .ok_or_else(|| "ZIP local header overflow.".to_string())?;
        let data_len = entry.compressed_size as usize;
        if data_len != entry.uncompressed_size as usize {
            return Err(format!(
                "Stored archive entry '{}' has mismatched compressed/uncompressed sizes.",
                entry.name
            ));
        }
        let data_end = data_start
            .checked_add(data_len)
            .ok_or_else(|| "ZIP entry payload overflow.".to_string())?;
        if data_end > bytes.len() {
            return Err(format!(
                "Archive entry '{}' data extends past end of file.",
                entry.name
            ));
        }

        written_bytes = written_bytes.saturating_add(data_len as u64);
        if written_bytes > max_unpacked_bytes {
            return Err(format!(
                "Extracted {pack_label} pack exceeds {max_unpacked_bytes} bytes."
            ));
        }

        let raw_segs: Vec<&str> = entry.name.split('/').collect();
        let rel_segs = match wrapper_prefix {
            Some(prefix) => raw_segs
                .strip_prefix(&[prefix])
                .ok_or_else(|| "Archive entry escaped pack wrapper directory.".to_string())?,
            None => raw_segs.as_slice(),
        };
        if rel_segs.is_empty() {
            continue;
        }

        let mut target = dest_dir.to_path_buf();
        for seg in rel_segs {
            target.push(seg);
        }
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)
                .map_err(|err| format!("Failed creating pack directory {}: {err}", parent.display()))?;
            let canon_parent = fs::canonicalize(parent)
                .map_err(|err| format!("Failed resolving pack directory: {err}"))?;
            if !canon_parent.starts_with(&canonical_dest) {
                return Err("Archive extraction escaped staging directory.".to_string());
            }
        }
        fs::write(&target, &bytes[data_start..data_end])
            .map_err(|err| format!("Failed writing extracted file {}: {err}", target.display()))?;
    }

    Ok(())
}

pub(crate) fn extract_deflated_zip_via_os_for(
    bytes: &[u8],
    staging_root: &Path,
    wrapper_prefix: Option<&str>,
    pack_dest: &Path,
    manifest_filename: &str,
    max_manifest_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
) -> Result<(), String> {
    extract_deflated_zip_via_os_with_limit(
        bytes,
        staging_root,
        wrapper_prefix,
        pack_dest,
        manifest_filename,
        max_manifest_bytes,
        max_unpacked_bytes,
        pack_label,
        MAX_PACK_FILES,
    )
}

pub(crate) fn extract_deflated_zip_via_os_with_limit(
    bytes: &[u8],
    staging_root: &Path,
    wrapper_prefix: Option<&str>,
    pack_dest: &Path,
    manifest_filename: &str,
    max_manifest_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
    max_files: usize,
) -> Result<(), String> {
    let zip_file = staging_root.join("template-pack.zip");
    fs::write(&zip_file, bytes)
        .map_err(|err| format!("Failed writing temporary archive: {err}"))?;
    let raw_extract = staging_root.join("raw-extract");
    fs::create_dir_all(&raw_extract)
        .map_err(|err| format!("Failed creating extract dir: {err}"))?;

    let archive_str = zip_file.to_string_lossy().into_owned();
    let extract_str = raw_extract.to_string_lossy().into_owned();
    if archive_str.contains('\0') || extract_str.contains('\0') {
        return Err("Archive path contains invalid null characters.".to_string());
    }

    #[cfg(windows)]
    let output = {
        let ps_src = archive_str.replace('\'', "''");
        let ps_dst = extract_str.replace('\'', "''");
        let ps_script = format!(
            "Expand-Archive -LiteralPath '{ps_src}' -DestinationPath '{ps_dst}' -Force"
        );
        kite_exec::run(
            Path::new("powershell"),
            &["-NoProfile", "-NonInteractive", "-Command", &ps_script],
            Duration::from_secs(ARCHIVE_EXTRACT_TIMEOUT_SECS),
        )
        .map_err(|err| format!("Failed launching PowerShell Expand-Archive: {err}"))?
    };

    #[cfg(not(windows))]
    let output = {
        kite_exec::run(
            Path::new("unzip"),
            &["-qq", "-o", archive_str.as_str(), "-d", extract_str.as_str()],
            Duration::from_secs(ARCHIVE_EXTRACT_TIMEOUT_SECS),
        )
        .map_err(|err| format!("Failed launching unzip: {err}"))?
    };

    if output.timed_out {
        return Err("Template archive extraction timed out.".to_string());
    }
    if !output.success() {
        let detail = output.stderr_lossy();
        let trimmed = detail.trim();
        return Err(if trimmed.is_empty() {
            format!("Template archive extraction failed with exit code {:?}", output.code)
        } else {
            format!("Template archive extraction failed: {trimmed}")
        });
    }

    let source_root = match wrapper_prefix {
        Some(prefix) => raw_extract.join(prefix),
        None => raw_extract.clone(),
    };
    if !source_root.is_dir() {
        return Err("Extracted template archive is missing expected pack root.".to_string());
    }

    let canon_raw = fs::canonicalize(&raw_extract)
        .map_err(|err| format!("Failed resolving raw extract dir: {err}"))?;
    let _ = inspect_pack_tree_with_limit(
        &source_root,
        &canon_raw,
        manifest_filename,
        max_manifest_bytes,
        max_unpacked_bytes,
        pack_label,
        max_files,
    )?;
    fs::rename(&source_root, pack_dest)
        .map_err(|err| format!("Failed staging extracted {pack_label} pack: {err}"))?;
    Ok(())
}

pub(crate) fn inspect_pack_tree_for(
    pack_root: &Path,
    canonical_boundary: &Path,
    manifest_filename: &str,
    max_manifest_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
) -> Result<(u64, Vec<InstalledTemplateAssetDto>), String> {
    inspect_pack_tree_with_limit(
        pack_root,
        canonical_boundary,
        manifest_filename,
        max_manifest_bytes,
        max_unpacked_bytes,
        pack_label,
        MAX_PACK_FILES,
    )
}

pub(crate) fn inspect_pack_tree_with_limit(
    pack_root: &Path,
    canonical_boundary: &Path,
    manifest_filename: &str,
    max_manifest_bytes: usize,
    max_unpacked_bytes: u64,
    pack_label: &str,
    max_files: usize,
) -> Result<(u64, Vec<InstalledTemplateAssetDto>), String> {
    let canonical_pack = fs::canonicalize(pack_root)
        .map_err(|err| format!("Failed resolving pack directory {}: {err}", pack_root.display()))?;
    if !canonical_pack.starts_with(canonical_boundary) {
        return Err(format!("{pack_label} pack directory escapes allowed root."));
    }

    let mut total_bytes: u64 = 0;
    let mut file_count: usize = 0;
    let mut assets = Vec::new();
    let mut has_manifest = false;

    fn walk(
        dir: &Path,
        canonical_pack: &Path,
        rel_prefix: &str,
        manifest_filename: &str,
        max_manifest_bytes: usize,
        max_unpacked_bytes: u64,
        max_files: usize,
        pack_label: &str,
        total_bytes: &mut u64,
        file_count: &mut usize,
        has_manifest: &mut bool,
        assets: &mut Vec<InstalledTemplateAssetDto>,
    ) -> Result<(), String> {
        let read_dir = fs::read_dir(dir)
            .map_err(|err| format!("Failed reading pack directory {}: {err}", dir.display()))?;
        let mut entries: Vec<_> = read_dir.flatten().collect();
        entries.sort_by_key(|e| e.file_name());

        for entry in entries {
            let path = entry.path();
            let meta = fs::symlink_metadata(&path)
                .map_err(|err| format!("Failed inspecting pack entry {}: {err}", path.display()))?;
            if meta.file_type().is_symlink() {
                return Err(format!(
                    "Refusing symbolic link inside {pack_label} pack: {}",
                    path.display()
                ));
            }
            let canon = fs::canonicalize(&path)
                .map_err(|err| format!("Failed canonicalizing pack entry {}: {err}", path.display()))?;
            if !canon.starts_with(canonical_pack) {
                return Err(format!(
                    "{pack_label} pack entry escapes pack directory: {}",
                    path.display()
                ));
            }

            let name = entry
                .file_name()
                .to_str()
                .ok_or_else(|| format!("Non-UTF-8 filename in {pack_label} pack."))?
                .to_string();
            if name.starts_with('.') {
                return Err(format!(
                    "Hidden files are not permitted in {pack_label} packs: '{name}'"
                ));
            }

            let rel_path = if rel_prefix.is_empty() {
                name.clone()
            } else {
                format!("{rel_prefix}/{name}")
            };

            if meta.is_dir() {
                walk(
                    &canon,
                    canonical_pack,
                    &rel_path,
                    manifest_filename,
                    max_manifest_bytes,
                    max_unpacked_bytes,
                    max_files,
                    pack_label,
                    total_bytes,
                    file_count,
                    has_manifest,
                    assets,
                )?;
            } else if meta.is_file() {
                *file_count += 1;
                if *file_count > max_files {
                    return Err(format!(
                        "{pack_label} pack exceeds maximum file count ({max_files})."
                    ));
                }
                let size = meta.len();
                *total_bytes = total_bytes.saturating_add(size);
                if *total_bytes > max_unpacked_bytes {
                    return Err(format!(
                        "{pack_label} pack exceeds maximum unpacked size ({max_unpacked_bytes} bytes)."
                    ));
                }

                if rel_path == manifest_filename {
                    if size > max_manifest_bytes as u64 {
                        return Err(format!(
                            "{manifest_filename} exceeds maximum allowed size ({max_manifest_bytes} bytes)."
                        ));
                    }
                    *has_manifest = true;
                } else if is_allowed_asset_filename(&name) {
                    assets.push(InstalledTemplateAssetDto {
                        relative_path: rel_path,
                        absolute_path: plain_path(&canon),
                        size_bytes: size,
                    });
                } else {
                    return Err(format!(
                        "Disallowed file inside {pack_label} pack: '{rel_path}'. Only {manifest_filename} and static raster assets (.webp, .png, .jpg, .jpeg) are allowed."
                    ));
                }
            } else {
                return Err(format!(
                    "Unsupported special file type in {pack_label} pack: '{rel_path}'"
                ));
            }
        }
        Ok(())
    }

    walk(
        &canonical_pack,
        &canonical_pack,
        "",
        manifest_filename,
        max_manifest_bytes,
        max_unpacked_bytes,
        max_files,
        pack_label,
        &mut total_bytes,
        &mut file_count,
        &mut has_manifest,
        &mut assets,
    )?;

    if !has_manifest {
        return Err(format!(
            "{pack_label} pack is missing {manifest_filename} at pack root."
        ));
    }

    Ok((total_bytes, assets))
}

fn inspect_pack_tree_internal(
    pack_root: &Path,
    canonical_boundary: &Path,
) -> Result<(u64, Vec<InstalledTemplateAssetDto>), String> {
    inspect_pack_tree_for(
        pack_root,
        canonical_boundary,
        "template.json",
        MAX_MANIFEST_BYTES,
        MAX_UNPACKED_PACK_BYTES,
        "Template",
    )
}

fn verify_declared_assets_present(
    manifest: &KiteTemplateManifest,
    assets: &[InstalledTemplateAssetDto],
) -> Result<(), String> {
    let available: HashSet<&str> = assets.iter().map(|a| a.relative_path.as_str()).collect();
    if let Some(raw_preview_asset) = manifest.preview.preview_image_asset.as_deref() {
        let normalized =
            validate_relative_raster_asset_path("preview.previewImageAsset", raw_preview_asset)?;
        if !available.contains(normalized.as_str()) {
            return Err(format!(
                "Manifest references missing previewImageAsset '{normalized}'."
            ));
        }
    }
    if let Some(ref spec) = manifest.assets {
        for (label, raw) in [
            ("assets.previewImage", spec.preview_image.as_deref()),
            ("assets.backdropImage", spec.backdrop_image.as_deref()),
            ("assets.thumbnail", spec.thumbnail.as_deref()),
        ] {
            if let Some(raw_path) = raw {
                let normalized = validate_relative_raster_asset_path(label, raw_path)?;
                if !available.contains(normalized.as_str()) {
                    return Err(format!(
                        "Manifest references missing local asset '{normalized}' for {label}."
                    ));
                }
            }
        }
    }
    Ok(())
}

pub(crate) fn plain_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    text.strip_prefix(r"\\?\").unwrap_or(text.as_ref()).to_string()
}

pub(crate) fn read_timestamp_ms(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn installed_dto_from_manifest(
    manifest: KiteTemplateManifest,
    disk_size_bytes: u64,
    installed_at: i64,
) -> InstalledTemplateDto {
    InstalledTemplateDto {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        tags: manifest.tags,
        disk_size_bytes,
        installed_at,
        preview_wireframe: manifest.preview.wireframe,
        swatches: manifest.preview.swatches,
        preview_image_url: manifest.preview.preview_image_url,
        preview_image_asset: manifest.preview.preview_image_asset,
    }
}

pub fn install_template_pack_bytes_at(
    templates_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    pack_kind: TemplatePackKind,
    bytes: &[u8],
) -> Result<InstalledTemplateDto, String> {
    if !is_valid_template_slug(expected_id) || expected_id == DEFAULT_TEMPLATE_ID {
        return Err(format!("Invalid or reserved template id '{expected_id}'."));
    }
    if bytes.is_empty() {
        return Err("Downloaded template pack is empty.".to_string());
    }
    if bytes.len() > MAX_ARCHIVE_BYTES {
        return Err(format!(
            "Template pack exceeds maximum allowed size ({MAX_ARCHIVE_BYTES} bytes)."
        ));
    }

    // Security gate step 1: verify SHA-256 before unpacking or writing anything.
    verify_sha256(bytes, expected_sha256)?;

    fs::create_dir_all(templates_dir).map_err(|err| {
        format!(
            "Failed creating templates root {}: {err}",
            templates_dir.display()
        )
    })?;
    let canonical_templates_dir = fs::canonicalize(templates_dir).map_err(|err| {
        format!(
            "Failed resolving templates root {}: {err}",
            templates_dir.display()
        )
    })?;

    let staging_guard = TempDirGuard::create_in(templates_dir, "staging")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating staged pack dir: {err}"))?;

    match pack_kind {
        TemplatePackKind::Manifest => {
            if bytes.len() > MAX_MANIFEST_BYTES {
                return Err(format!(
                    "Single-file template.json exceeds maximum size ({MAX_MANIFEST_BYTES} bytes)."
                ));
            }
            let manifest = parse_and_validate_manifest(bytes, false)?;
            if manifest.id != expected_id {
                return Err(format!(
                    "Template manifest id '{}' does not match expected id '{expected_id}'.",
                    manifest.id
                ));
            }
            fs::write(staged_pack.join("template.json"), bytes)
                .map_err(|err| format!("Failed staging template.json: {err}"))?;
        }
        TemplatePackKind::Zip => {
            let (plan, wrapper_prefix) = inspect_and_validate_zip_for(
                bytes,
                "template.json",
                MAX_ARCHIVE_BYTES,
                MAX_UNPACKED_PACK_BYTES,
                "Template",
            )?;
            let all_stored = plan.iter().all(|e| e.is_dir || e.compression_method == 0);
            if all_stored {
                extract_stored_zip_entries_for(
                    bytes,
                    &plan,
                    wrapper_prefix.as_deref(),
                    &staged_pack,
                    MAX_UNPACKED_PACK_BYTES,
                    "Template",
                )?;
            } else {
                let _ = fs::remove_dir_all(&staged_pack);
                extract_deflated_zip_via_os_for(
                    bytes,
                    &staging_guard.path,
                    wrapper_prefix.as_deref(),
                    &staged_pack,
                    "template.json",
                    MAX_MANIFEST_BYTES,
                    MAX_UNPACKED_PACK_BYTES,
                    "Template",
                )?;
            }
        }
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving staging root: {err}"))?;
    let (disk_size_bytes, assets) =
        inspect_pack_tree_internal(&staged_pack, &canonical_staging_root)?;

    let manifest_bytes = fs::read(staged_pack.join("template.json"))
        .map_err(|err| format!("Failed reading staged template.json: {err}"))?;
    let manifest = parse_and_validate_manifest(&manifest_bytes, false)?;
    if manifest.id != expected_id {
        return Err(format!(
            "Template manifest id '{}' does not match expected id '{expected_id}'.",
            manifest.id
        ));
    }
    verify_declared_assets_present(&manifest, &assets)?;

    let target_dir = atomic_commit_staged_dir(
        templates_dir,
        &canonical_templates_dir,
        &staged_pack,
        expected_id,
        "template",
    )?;

    let installed_at = read_timestamp_ms(&target_dir.join("template.json"));
    Ok(installed_dto_from_manifest(manifest, disk_size_bytes, installed_at))
}

pub(crate) fn atomic_commit_staged_dir(
    root_dir: &Path,
    canonical_root: &Path,
    staged_pack: &Path,
    expected_id: &str,
    pack_label: &str,
) -> Result<PathBuf, String> {
    let target_dir = root_dir.join(expected_id);
    if target_dir
        .parent()
        .and_then(|p| fs::canonicalize(p).ok())
        .as_deref()
        != Some(canonical_root)
    {
        return Err(format!("Refusing unsafe {pack_label} install target '{expected_id}'."));
    }

    let backup_dir = root_dir.join(format!(".backup-{}", Uuid::new_v4().simple()));
    let had_existing = target_dir.exists();
    if had_existing {
        fs::rename(&target_dir, &backup_dir).map_err(|err| {
            format!(
                "Failed replacing existing {pack_label} pack {}: {err}",
                target_dir.display()
            )
        })?;
    }

    if let Err(err) = fs::rename(staged_pack, &target_dir) {
        if had_existing {
            let _ = fs::rename(&backup_dir, &target_dir);
        }
        return Err(format!(
            "Failed committing {pack_label} pack {}: {err}",
            target_dir.display()
        ));
    }

    if had_existing {
        let _ = fs::remove_dir_all(&backup_dir);
    }

    Ok(target_dir)
}

pub(crate) fn atomic_remove_pack_dir(
    root_dir: &Path,
    trimmed_id: &str,
    pack_label: &str,
) -> Result<(), String> {
    let canonical_root = fs::canonicalize(root_dir).map_err(|err| {
        format!(
            "Failed resolving {pack_label}s directory {}: {err}",
            root_dir.display()
        )
    })?;
    let target_dir = root_dir.join(trimmed_id);
    let meta = fs::symlink_metadata(&target_dir)
        .map_err(|_| format!("{pack_label} '{trimmed_id}' is not installed."))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!("{pack_label} '{trimmed_id}' is not a valid pack directory."));
    }
    let canonical_target = fs::canonicalize(&target_dir)
        .map_err(|err| format!("Failed resolving {pack_label} pack '{trimmed_id}': {err}"))?;
    if canonical_target == canonical_root || !canonical_target.starts_with(&canonical_root) {
        return Err(format!("{pack_label} '{trimmed_id}' escapes {pack_label}s directory."));
    }

    let trash_dir = root_dir.join(format!(".trash-{}", Uuid::new_v4().simple()));
    fs::rename(&canonical_target, &trash_dir)
        .map_err(|err| format!("Failed uninstalling {pack_label} '{trimmed_id}': {err}"))?;
    if let Err(err) = fs::remove_dir_all(&trash_dir) {
        let _ = fs::rename(&trash_dir, &canonical_target);
        return Err(format!("Failed deleting {pack_label} pack '{trimmed_id}': {err}"));
    }
    Ok(())
}

pub fn list_installed_templates_at(templates_dir: &Path) -> Result<Vec<InstalledTemplateDto>, String> {
    if !templates_dir.is_dir() {
        return Ok(Vec::new());
    }
    let canonical_root = fs::canonicalize(templates_dir).map_err(|err| {
        format!(
            "Failed resolving templates directory {}: {err}",
            templates_dir.display()
        )
    })?;

    let entries = fs::read_dir(templates_dir).map_err(|err| {
        format!(
            "Failed reading templates directory {}: {err}",
            templates_dir.display()
        )
    })?;

    let mut installed = Vec::new();
    for entry in entries.flatten() {
        let Some(dir_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if dir_name.starts_with('.') || dir_name == DEFAULT_TEMPLATE_ID || !is_valid_template_slug(&dir_name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Ok((disk_size_bytes, _)) = inspect_pack_tree_internal(&path, &canonical_root) else {
            continue;
        };
        let manifest_path = path.join("template.json");
        let Ok(manifest_bytes) = fs::read(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = parse_and_validate_manifest(&manifest_bytes, false) else {
            continue;
        };
        if manifest.id != dir_name {
            continue;
        }
        let installed_at = read_timestamp_ms(&manifest_path);
        installed.push(installed_dto_from_manifest(manifest, disk_size_bytes, installed_at));
    }

    installed.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(installed)
}

pub fn list_installed_templates_in(roaming_root: &Path) -> Result<Vec<InstalledTemplateDto>, String> {
    list_installed_templates_at(&templates_dir_at(roaming_root))
}

pub fn list_installed_templates() -> Result<Vec<InstalledTemplateDto>, String> {
    list_installed_templates_in(&default_roaming_app_dir())
}

pub fn read_installed_template_manifest_at(
    templates_dir: &Path,
    id: &str,
) -> Result<InstalledTemplateManifestDto, String> {
    let trimmed = id.trim();
    if trimmed == DEFAULT_TEMPLATE_ID {
        return Err("Built-in 'default' template does not use an on-disk pack.".to_string());
    }
    if !is_valid_template_slug(trimmed) {
        return Err(format!("Invalid template id '{id}'."));
    }
    if !templates_dir.is_dir() {
        return Err(format!("Template '{trimmed}' is not installed."));
    }

    let canonical_root = fs::canonicalize(templates_dir).map_err(|err| {
        format!(
            "Failed resolving templates directory {}: {err}",
            templates_dir.display()
        )
    })?;
    let pack_dir = templates_dir.join(trimmed);
    let meta = fs::symlink_metadata(&pack_dir)
        .map_err(|_| format!("Template '{trimmed}' is not installed."))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!("Template '{trimmed}' pack directory is invalid."));
    }

    let canonical_pack = fs::canonicalize(&pack_dir)
        .map_err(|err| format!("Failed resolving template pack '{trimmed}': {err}"))?;
    if canonical_pack == canonical_root || !canonical_pack.starts_with(&canonical_root) {
        return Err(format!("Template '{trimmed}' escapes templates directory."));
    }

    let (disk_size_bytes, assets) = inspect_pack_tree_internal(&canonical_pack, &canonical_root)?;
    let manifest_bytes = fs::read(canonical_pack.join("template.json"))
        .map_err(|err| format!("Failed reading template.json for '{trimmed}': {err}"))?;
    let manifest = parse_and_validate_manifest(&manifest_bytes, false)?;
    if manifest.id != trimmed {
        return Err(format!(
            "Template manifest id '{}' does not match directory '{trimmed}'.",
            manifest.id
        ));
    }
    verify_declared_assets_present(&manifest, &assets)?;

    Ok(InstalledTemplateManifestDto {
        id: trimmed.to_string(),
        manifest,
        pack_dir: plain_path(&canonical_pack),
        assets,
        disk_size_bytes,
    })
}

pub fn read_installed_template_manifest_in(
    roaming_root: &Path,
    id: &str,
) -> Result<InstalledTemplateManifestDto, String> {
    read_installed_template_manifest_at(&templates_dir_at(roaming_root), id)
}

pub fn read_installed_template_manifest(id: &str) -> Result<InstalledTemplateManifestDto, String> {
    read_installed_template_manifest_in(&default_roaming_app_dir(), id)
}

pub fn uninstall_template_pack_at(
    templates_dir: &Path,
    id: &str,
    active_template_id: &str,
) -> Result<UninstallTemplateResultDto, String> {
    let trimmed = id.trim();
    if trimmed == DEFAULT_TEMPLATE_ID {
        return Err("Cannot uninstall the built-in 'default' template.".to_string());
    }
    if !is_valid_template_slug(trimmed) {
        return Err(format!("Invalid template id '{id}'."));
    }
    if !templates_dir.is_dir() {
        return Err(format!("Template '{trimmed}' is not installed."));
    }

    atomic_remove_pack_dir(templates_dir, trimmed, "Template")?;

    let reverted_to_default = active_template_id.trim() == trimmed;
    let next_active = if reverted_to_default {
        DEFAULT_TEMPLATE_ID.to_string()
    } else if active_template_id.trim().is_empty() {
        DEFAULT_TEMPLATE_ID.to_string()
    } else {
        active_template_id.trim().to_string()
    };

    Ok(UninstallTemplateResultDto {
        id: trimmed.to_string(),
        removed: true,
        active_template_id: next_active,
        reverted_to_default,
    })
}

pub fn uninstall_template_pack_in(
    roaming_root: &Path,
    id: &str,
    active_template_id: &str,
) -> Result<UninstallTemplateResultDto, String> {
    uninstall_template_pack_at(&templates_dir_at(roaming_root), id, active_template_id)
}

pub fn uninstall_template_pack(
    id: &str,
    active_template_id: &str,
) -> Result<UninstallTemplateResultDto, String> {
    uninstall_template_pack_in(&default_roaming_app_dir(), id, active_template_id)
}

/// Resolves the persisted `active_template_id`, falling back to `"default"` if the
/// stored pack is missing or invalid on disk.
pub fn resolve_active_template_id_at(
    templates_root: &Path,
    stored_id: Option<&str>,
) -> (String, bool) {
    let Some(candidate) = stored_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return (DEFAULT_TEMPLATE_ID.to_string(), false);
    };
    if candidate == DEFAULT_TEMPLATE_ID {
        return (DEFAULT_TEMPLATE_ID.to_string(), false);
    }
    if !is_valid_template_slug(candidate) {
        return (DEFAULT_TEMPLATE_ID.to_string(), true);
    }
    if read_installed_template_manifest_at(templates_root, candidate).is_ok() {
        (candidate.to_string(), false)
    } else {
        (DEFAULT_TEMPLATE_ID.to_string(), true)
    }
}

/// Validates that `id` is either `"default"` or an installed, valid template pack on disk.
pub fn validate_active_template_id_at(templates_root: &Path, id: &str) -> Result<String, String> {
    let trimmed = id.trim();
    if trimmed == DEFAULT_TEMPLATE_ID {
        return Ok(DEFAULT_TEMPLATE_ID.to_string());
    }
    if !is_valid_template_slug(trimmed) {
        return Err(format!("Invalid template id '{id}'."));
    }
    read_installed_template_manifest_at(templates_root, trimmed)?;
    Ok(trimmed.to_string())
}

#[allow(dead_code)]
pub(crate) fn is_clean_single_relative_path(path: &Path) -> bool {
    !path.is_absolute()
        && path
            .components()
            .all(|c| matches!(c, Component::Normal(_)))
}

#[cfg(test)]
mod xdg_path_tests {
    use super::*;

    #[test]
    fn resolves_windows_and_xdg_app_data_dirs() {
        let tmp = Path::new("/tmp/fallback");
        assert_eq!(
            resolve_app_data_dir_with_env(
                true,
                false,
                Some(r"C:\Users\Ada\AppData\Roaming"),
                None,
                None,
                None,
                tmp,
            ),
            PathBuf::from(r"C:\Users\Ada\AppData\Roaming").join("Kite Code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                false,
                None,
                None,
                Some("/xdg/data"),
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/xdg/data").join("kite-code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                true,
                None,
                None,
                None,
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/home/ada")
                .join(".local")
                .join("share")
                .join("kite-code-dev")
        );
    }
}
