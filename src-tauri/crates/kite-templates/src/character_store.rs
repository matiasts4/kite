//! Atomic disk storage, SHA-256 verification, PNG magic-byte verification,
//! and strict data-only security gate for Character Packs.

use crate::character_schema::{
    is_valid_character_pack_id, parse_and_validate_character_manifest,
    validate_character_aura_path, validate_character_preview_path, validate_character_sprite_path,
    CharacterArchetypeMeta, CharacterPackCategory, KiteCharacterPackManifest, CANONICAL_ARCHETYPES,
    CANONICAL_STATES, MAX_CHARACTER_MANIFEST_BYTES, OPTIONAL_STATES,
};
use crate::store::{
    atomic_commit_staged_dir, atomic_remove_pack_dir, default_roaming_app_dir,
    extract_deflated_zip_via_os_with_limit, extract_stored_zip_entries_for,
    inspect_and_validate_zip_with_limit, read_timestamp_ms, sha256_hex, verify_sha256,
    TempDirGuard, ZipPlanEntry,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs::{self, File};
use std::io::Read as _;
use std::path::{Path, PathBuf};

pub const MAX_CHARACTER_ARCHIVE_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_CHARACTER_UNPACKED_PACK_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_CHARACTER_PACK_FILES: usize = 160;
pub const CHARACTER_MANIFEST_FILENAME: &str = "character-pack.json";

const PNG_MAGIC: &[u8; 8] = b"\x89PNG\r\n\x1a\n";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledCharacterPackDto {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    pub author: String,
    pub min_kite_version: String,
    pub category: CharacterPackCategory,
    #[serde(default)]
    pub tags: Vec<String>,
    pub frame_width: u32,
    pub frame_height: u32,
    pub frames: u32,
    pub fps: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub special_frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub special_fps: Option<u32>,
    pub archetypes: BTreeMap<String, CharacterArchetypeMeta>,
    #[serde(default)]
    pub swatches: Vec<String>,
    pub disk_size_bytes: u64,
    pub sha256: String,
    pub installed_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledCharacterPackManifestDto {
    pub id: String,
    pub manifest: KiteCharacterPackManifest,
    pub disk_size_bytes: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UninstallCharacterPackResultDto {
    pub id: String,
    pub removed: bool,
    pub reverted_to_default: bool,
}

pub fn characters_dir_at(app_dir: &Path) -> PathBuf {
    app_dir.join("characters")
}

pub fn characters_dir() -> PathBuf {
    characters_dir_at(&default_roaming_app_dir())
}

fn installed_character_dto_from_manifest(
    manifest: KiteCharacterPackManifest,
    disk_size_bytes: u64,
    sha256: String,
    installed_at_ms: i64,
) -> InstalledCharacterPackDto {
    InstalledCharacterPackDto {
        id: manifest.id,
        name: manifest.name,
        version: manifest.version,
        description: manifest.description,
        author: manifest.author,
        min_kite_version: manifest.min_kite_version,
        category: manifest.category,
        tags: manifest.tags,
        frame_width: manifest.frame_width,
        frame_height: manifest.frame_height,
        frames: manifest.frames,
        fps: manifest.fps,
        special_frames: manifest.special_frames,
        special_fps: manifest.special_fps,
        archetypes: manifest.archetypes,
        swatches: manifest.preview.swatches,
        disk_size_bytes,
        sha256,
        installed_at_ms,
    }
}

fn read_header_bytes(path: &Path, len: usize) -> Result<Vec<u8>, String> {
    let mut file = File::open(path)
        .map_err(|err| format!("Failed opening character pack asset '{}': {err}", path.display()))?;
    let mut buf = vec![0u8; len];
    let mut total = 0usize;
    while total < len {
        let n = file
            .read(&mut buf[total..])
            .map_err(|err| format!("Failed reading character pack asset '{}': {err}", path.display()))?;
        if n == 0 {
            break;
        }
        total += n;
    }
    buf.truncate(total);
    Ok(buf)
}

fn verify_file_png_magic(path: &Path, label: &str) -> Result<(), String> {
    let header = read_header_bytes(path, PNG_MAGIC.len())?;
    if header.len() < PNG_MAGIC.len() || &header[..PNG_MAGIC.len()] != PNG_MAGIC {
        return Err(format!(
            "Character pack sprite '{label}' failed PNG magic-byte verification."
        ));
    }
    Ok(())
}

fn verify_file_preview_magic(path: &Path, filename: &str) -> Result<(), String> {
    if filename == "preview.png" {
        let header = read_header_bytes(path, PNG_MAGIC.len())?;
        if header.len() < PNG_MAGIC.len() || &header[..PNG_MAGIC.len()] != PNG_MAGIC {
            return Err(
                "Character pack preview 'preview.png' failed PNG magic-byte verification."
                    .to_string(),
            );
        }
        return Ok(());
    }
    if filename == "preview.webp" {
        let header = read_header_bytes(path, 12)?;
        if header.len() < 12 || &header[0..4] != b"RIFF" || &header[8..12] != b"WEBP" {
            return Err(
                "Character pack preview 'preview.webp' failed WebP magic-byte verification."
                    .to_string(),
            );
        }
        return Ok(());
    }
    Err(format!(
        "Disallowed character pack preview filename '{filename}'."
    ))
}

fn validate_character_zip_plan(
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
                .ok_or_else(|| "Archive entry escaped character pack wrapper directory.".to_string())?,
            None => raw_segs.as_slice(),
        };

        if entry.is_dir {
            if rel_segs.is_empty() || rel_segs == ["sprites"] || rel_segs == ["auras"] {
                continue;
            }
            return Err(format!(
                "Disallowed directory inside character pack archive: '{}'. Only 'sprites/' and 'auras/' are permitted.",
                entry.name
            ));
        }

        let rel_path = rel_segs.join("/");
        if rel_path == CHARACTER_MANIFEST_FILENAME
            || rel_path == "preview.png"
            || rel_path == "preview.webp"
        {
            continue;
        }
        if validate_character_sprite_path("zipEntry", &rel_path).is_err()
            && validate_character_aura_path("zipEntry", &rel_path).is_err()
        {
            return Err(format!(
                "Disallowed file inside character pack archive: '{}'. Only character-pack.json, preview.png/preview.webp, sprites/<slug>.png, and auras/<slug>.png are permitted.",
                entry.name
            ));
        }
    }
    Ok(())
}

fn inspect_character_pack_tree(
    pack_root: &Path,
    canonical_boundary: &Path,
) -> Result<u64, String> {
    let canonical_pack = fs::canonicalize(pack_root).map_err(|err| {
        format!(
            "Failed resolving character pack directory {}: {err}",
            pack_root.display()
        )
    })?;
    if !canonical_pack.starts_with(canonical_boundary) {
        return Err("Character pack directory escapes allowed root.".to_string());
    }

    let mut total_bytes: u64 = 0;
    let mut file_count: usize = 0;
    let mut has_manifest = false;

    let read_dir = fs::read_dir(&canonical_pack).map_err(|err| {
        format!(
            "Failed reading character pack directory {}: {err}",
            canonical_pack.display()
        )
    })?;
    let mut top_entries: Vec<_> = read_dir.flatten().collect();
    top_entries.sort_by_key(|e| e.file_name());

    for entry in top_entries {
        let path = entry.path();
        let meta = fs::symlink_metadata(&path).map_err(|err| {
            format!(
                "Failed inspecting character pack entry {}: {err}",
                path.display()
            )
        })?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing symbolic link inside character pack: {}",
                path.display()
            ));
        }
        let canon = fs::canonicalize(&path).map_err(|err| {
            format!(
                "Failed canonicalizing character pack entry {}: {err}",
                path.display()
            )
        })?;
        if !canon.starts_with(&canonical_pack) {
            return Err(format!(
                "Character pack entry escapes pack directory: {}",
                path.display()
            ));
        }

        let name = entry
            .file_name()
            .to_str()
            .ok_or_else(|| "Non-UTF-8 filename in character pack.".to_string())?
            .to_string();
        if name.starts_with('.') {
            return Err(format!(
                "Hidden files are not permitted in character packs: '{name}'"
            ));
        }

        if meta.is_dir() {
            if name != "sprites" && name != "auras" {
                return Err(format!(
                    "Disallowed directory inside character pack: '{name}'. Only 'sprites/' and 'auras/' are permitted."
                ));
            }
            let is_auras_dir = name == "auras";
            let subdir_read = fs::read_dir(&canon).map_err(|err| {
                format!(
                    "Failed reading character pack {name} directory {}: {err}",
                    canon.display()
                )
            })?;
            let mut subdir_entries: Vec<_> = subdir_read.flatten().collect();
            subdir_entries.sort_by_key(|e| e.file_name());

            for sub_entry in subdir_entries {
                let s_path = sub_entry.path();
                let s_meta = fs::symlink_metadata(&s_path).map_err(|err| {
                    format!(
                        "Failed inspecting character pack {name} asset {}: {err}",
                        s_path.display()
                    )
                })?;
                if s_meta.file_type().is_symlink() {
                    return Err(format!(
                        "Refusing symbolic link inside character pack {name}/: {}",
                        s_path.display()
                    ));
                }
                if !s_meta.is_file() {
                    return Err(format!(
                        "Only regular PNG files are permitted inside {name}/: {}",
                        s_path.display()
                    ));
                }
                let s_canon = fs::canonicalize(&s_path).map_err(|err| {
                    format!(
                        "Failed canonicalizing character pack {name} asset {}: {err}",
                        s_path.display()
                    )
                })?;
                if !s_canon.starts_with(&canonical_pack) {
                    return Err(format!(
                        "Character pack {name} asset escapes pack directory: {}",
                        s_path.display()
                    ));
                }
                let s_name = sub_entry
                    .file_name()
                    .to_str()
                    .ok_or_else(|| format!("Non-UTF-8 {name} filename in character pack."))?
                    .to_string();
                let rel_asset = format!("{name}/{s_name}");
                if is_auras_dir {
                    validate_character_aura_path("auras", &rel_asset)?;
                } else {
                    validate_character_sprite_path("sprites", &rel_asset)?;
                }

                file_count += 1;
                if file_count > MAX_CHARACTER_PACK_FILES {
                    return Err(format!(
                        "Character pack exceeds maximum file count ({MAX_CHARACTER_PACK_FILES})."
                    ));
                }
                let size = s_meta.len();
                total_bytes = total_bytes.saturating_add(size);
                if total_bytes > MAX_CHARACTER_UNPACKED_PACK_BYTES {
                    return Err(format!(
                        "Character pack exceeds maximum unpacked size ({MAX_CHARACTER_UNPACKED_PACK_BYTES} bytes)."
                    ));
                }
                verify_file_png_magic(&s_canon, &rel_asset)?;
            }
        } else if meta.is_file() {
            file_count += 1;
            if file_count > MAX_CHARACTER_PACK_FILES {
                return Err(format!(
                    "Character pack exceeds maximum file count ({MAX_CHARACTER_PACK_FILES})."
                ));
            }
            let size = meta.len();
            total_bytes = total_bytes.saturating_add(size);
            if total_bytes > MAX_CHARACTER_UNPACKED_PACK_BYTES {
                return Err(format!(
                    "Character pack exceeds maximum unpacked size ({MAX_CHARACTER_UNPACKED_PACK_BYTES} bytes)."
                ));
            }
            if name == CHARACTER_MANIFEST_FILENAME {
                if size > MAX_CHARACTER_MANIFEST_BYTES as u64 {
                    return Err(format!(
                        "{CHARACTER_MANIFEST_FILENAME} exceeds maximum allowed size ({MAX_CHARACTER_MANIFEST_BYTES} bytes)."
                    ));
                }
                has_manifest = true;
            } else if name == "preview.png" || name == "preview.webp" {
                verify_file_preview_magic(&canon, &name)?;
            } else {
                return Err(format!(
                    "Disallowed file inside character pack: '{name}'. Only character-pack.json, preview.png/preview.webp, and sprites/<slug>.png are permitted."
                ));
            }
        } else {
            return Err(format!(
                "Unsupported special file type in character pack: '{name}'"
            ));
        }
    }

    if !has_manifest {
        return Err(format!(
            "Character pack is missing {CHARACTER_MANIFEST_FILENAME} at pack root."
        ));
    }

    Ok(total_bytes)
}

fn verify_sprite_file<'a>(
    canonical_pack: &Path,
    rel_path: &'a str,
    checked: &mut BTreeSet<&'a str>,
) -> Result<(), String> {
    if !checked.insert(rel_path) {
        return Ok(());
    }
    let sprite_path = canonical_pack.join(rel_path);
    let meta = fs::symlink_metadata(&sprite_path)
        .map_err(|_| format!("Character pack is missing referenced sprite '{rel_path}'."))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "Character pack sprite '{rel_path}' must be a regular non-symlink file."
        ));
    }
    let canon = fs::canonicalize(&sprite_path)
        .map_err(|err| format!("Failed resolving character pack sprite '{rel_path}': {err}"))?;
    if !canon.starts_with(canonical_pack) {
        return Err(format!(
            "Character pack sprite '{rel_path}' escapes pack directory."
        ));
    }
    verify_file_png_magic(&canon, rel_path)
}

fn verify_manifest_sprites_present(
    canonical_pack: &Path,
    manifest: &KiteCharacterPackManifest,
) -> Result<(), String> {
    let mut checked = BTreeSet::new();
    for &archetype in CANONICAL_ARCHETYPES {
        let states = manifest.sprites.get(archetype).ok_or_else(|| {
            format!("Character pack manifest missing sprites for archetype '{archetype}'.")
        })?;
        for &state in CANONICAL_STATES {
            let rel_path = states.get(state).ok_or_else(|| {
                format!(
                    "Character pack manifest missing sprite for '{archetype}.{state}'."
                )
            })?;
            verify_sprite_file(canonical_pack, rel_path.as_str(), &mut checked)?;
        }
        for &state in OPTIONAL_STATES {
            if let Some(rel_path) = states.get(state) {
                verify_sprite_file(canonical_pack, rel_path.as_str(), &mut checked)?;
            }
        }
    }
    if let Some(ref auras) = manifest.auras {
        let mut verified_auras_dir = false;
        for phases in auras.values() {
            for layer in phases.values() {
                for rel_opt in [&layer.back, &layer.front] {
                    if let Some(rel_path) = rel_opt {
                        if !verified_auras_dir {
                            let auras_dir = canonical_pack.join("auras");
                            let auras_meta = fs::symlink_metadata(&auras_dir).map_err(|_| {
                                "Character pack is missing 'auras/' directory for referenced auras."
                                    .to_string()
                            })?;
                            if auras_meta.file_type().is_symlink() || !auras_meta.is_dir() {
                                return Err(
                                    "Character pack 'auras/' must be a real non-symlink directory."
                                        .to_string(),
                                );
                            }
                            verified_auras_dir = true;
                        }
                        verify_sprite_file(canonical_pack, rel_path.as_str(), &mut checked)?;
                    }
                }
            }
        }
    }
    Ok(())
}

pub fn install_character_pack_bytes_at(
    chars_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    bytes: &[u8],
) -> Result<InstalledCharacterPackDto, String> {
    if !is_valid_character_pack_id(expected_id) {
        return Err(format!(
            "Invalid or reserved character pack id '{expected_id}'."
        ));
    }
    if bytes.is_empty() {
        return Err("Downloaded character pack is empty.".to_string());
    }
    if bytes.len() > MAX_CHARACTER_ARCHIVE_BYTES {
        return Err(format!(
            "Character pack exceeds maximum allowed size ({MAX_CHARACTER_ARCHIVE_BYTES} bytes)."
        ));
    }

    verify_sha256(bytes, expected_sha256)?;

    let (plan, wrapper_prefix) = inspect_and_validate_zip_with_limit(
        bytes,
        CHARACTER_MANIFEST_FILENAME,
        MAX_CHARACTER_ARCHIVE_BYTES,
        MAX_CHARACTER_UNPACKED_PACK_BYTES,
        "Character pack",
        MAX_CHARACTER_PACK_FILES,
    )?;
    validate_character_zip_plan(&plan, wrapper_prefix.as_deref())?;

    fs::create_dir_all(chars_dir).map_err(|err| {
        format!(
            "Failed creating characters root {}: {err}",
            chars_dir.display()
        )
    })?;
    let canonical_chars_dir = fs::canonicalize(chars_dir).map_err(|err| {
        format!(
            "Failed resolving characters root {}: {err}",
            chars_dir.display()
        )
    })?;

    let staging_guard = TempDirGuard::create_in(chars_dir, "staging")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(&staged_pack)
        .map_err(|err| format!("Failed creating staged character pack dir: {err}"))?;

    let all_stored = plan.iter().all(|e| e.is_dir || e.compression_method == 0);
    if all_stored {
        extract_stored_zip_entries_for(
            bytes,
            &plan,
            wrapper_prefix.as_deref(),
            &staged_pack,
            MAX_CHARACTER_UNPACKED_PACK_BYTES,
            "Character pack",
        )?;
    } else {
        let _ = fs::remove_dir_all(&staged_pack);
        extract_deflated_zip_via_os_with_limit(
            bytes,
            &staging_guard.path,
            wrapper_prefix.as_deref(),
            &staged_pack,
            CHARACTER_MANIFEST_FILENAME,
            MAX_CHARACTER_MANIFEST_BYTES,
            MAX_CHARACTER_UNPACKED_PACK_BYTES,
            "Character pack",
            MAX_CHARACTER_PACK_FILES,
        )?;
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving staging root: {err}"))?;
    let disk_size_bytes = inspect_character_pack_tree(&staged_pack, &canonical_staging_root)?;

    let canonical_staged_pack = fs::canonicalize(&staged_pack)
        .map_err(|err| format!("Failed resolving staged character pack dir: {err}"))?;
    let manifest_bytes = fs::read(canonical_staged_pack.join(CHARACTER_MANIFEST_FILENAME))
        .map_err(|err| format!("Failed reading staged {CHARACTER_MANIFEST_FILENAME}: {err}"))?;
    let manifest = parse_and_validate_character_manifest(&manifest_bytes)?;
    if manifest.id != expected_id {
        return Err(format!(
            "Character pack manifest id '{}' does not match expected id '{expected_id}'.",
            manifest.id
        ));
    }

    verify_manifest_sprites_present(&canonical_staged_pack, &manifest)?;

    let target_dir = atomic_commit_staged_dir(
        chars_dir,
        &canonical_chars_dir,
        &staged_pack,
        expected_id,
        "character pack",
    )?;

    let installed_at_ms = read_timestamp_ms(&target_dir.join(CHARACTER_MANIFEST_FILENAME));
    let manifest_sha256 = sha256_hex(&manifest_bytes);
    Ok(installed_character_dto_from_manifest(
        manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn install_character_pack_bytes_in(
    app_dir: &Path,
    expected_id: &str,
    expected_sha256: &str,
    bytes: &[u8],
) -> Result<InstalledCharacterPackDto, String> {
    install_character_pack_bytes_at(&characters_dir_at(app_dir), expected_id, expected_sha256, bytes)
}

pub fn sideload_local_character_pack_at(
    chars_dir: &Path,
    folder_path: &Path,
) -> Result<InstalledCharacterPackDto, String> {
    let raw_display = folder_path.to_string_lossy();
    if raw_display.trim().is_empty() || raw_display.contains(['\0', '\r', '\n']) {
        return Err(
            "Character pack folder path cannot be empty or contain control characters.".to_string(),
        );
    }
    let meta = fs::symlink_metadata(folder_path).map_err(|err| {
        format!(
            "Local character pack folder '{}' could not be accessed: {err}",
            folder_path.display()
        )
    })?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!(
            "Local character pack path '{}' must be a real directory (symlinks and files are not allowed).",
            folder_path.display()
        ));
    }

    let canonical_source = fs::canonicalize(folder_path).map_err(|err| {
        format!(
            "Failed resolving local character pack folder '{}': {err}",
            folder_path.display()
        )
    })?;

    let source_manifest_path = canonical_source.join(CHARACTER_MANIFEST_FILENAME);
    let manifest_meta = fs::symlink_metadata(&source_manifest_path).map_err(|_| {
        format!(
            "Local character pack folder '{}' is missing {CHARACTER_MANIFEST_FILENAME}.",
            folder_path.display()
        )
    })?;
    if manifest_meta.file_type().is_symlink() || !manifest_meta.is_file() {
        return Err(format!(
            "Local {CHARACTER_MANIFEST_FILENAME} must be a regular non-symlink file."
        ));
    }
    if manifest_meta.len() > MAX_CHARACTER_MANIFEST_BYTES as u64 {
        return Err(format!(
            "Local {CHARACTER_MANIFEST_FILENAME} exceeds maximum allowed size ({MAX_CHARACTER_MANIFEST_BYTES} bytes)."
        ));
    }
    let source_manifest_bytes = fs::read(&source_manifest_path)
        .map_err(|err| format!("Failed reading local {CHARACTER_MANIFEST_FILENAME}: {err}"))?;
    let parsed_manifest = parse_and_validate_character_manifest(&source_manifest_bytes)?;
    let pack_id = parsed_manifest.id.clone();

    // Ensure sprites directory itself is not a symlink.
    let source_sprites_dir = canonical_source.join("sprites");
    let sprites_dir_meta = fs::symlink_metadata(&source_sprites_dir).map_err(|_| {
        "Local character pack folder is missing 'sprites/' directory.".to_string()
    })?;
    if sprites_dir_meta.file_type().is_symlink() || !sprites_dir_meta.is_dir() {
        return Err("Local character pack 'sprites/' must be a real directory.".to_string());
    }

    // Validate all referenced sprites in source before copying.
    verify_manifest_sprites_present(&canonical_source, &parsed_manifest)?;

    let mut sprite_rel_paths = BTreeSet::new();
    for &archetype in CANONICAL_ARCHETYPES {
        if let Some(states) = parsed_manifest.sprites.get(archetype) {
            for &state in CANONICAL_STATES.iter().chain(OPTIONAL_STATES.iter()) {
                if let Some(rel) = states.get(state) {
                    sprite_rel_paths.insert(rel.clone());
                }
            }
        }
    }

    let mut aura_rel_paths = BTreeSet::new();
    if let Some(ref auras) = parsed_manifest.auras {
        for phases in auras.values() {
            for layer in phases.values() {
                if let Some(ref back) = layer.back {
                    aura_rel_paths.insert(back.clone());
                }
                if let Some(ref front) = layer.front {
                    aura_rel_paths.insert(front.clone());
                }
            }
        }
    }

    // Check optional preview.png / preview.webp in source folder.
    let mut optional_preview_name: Option<String> = None;
    let preview_candidates = [
        parsed_manifest.preview.preview_image.as_str(),
        "preview.png",
        "preview.webp",
    ];
    for candidate in preview_candidates {
        let preview_path = canonical_source.join(candidate);
        if let Ok(p_meta) = fs::symlink_metadata(&preview_path) {
            if p_meta.file_type().is_symlink() || !p_meta.is_file() {
                return Err(format!(
                    "Local character pack preview '{candidate}' must be a regular non-symlink file."
                ));
            }
            let canon_preview = fs::canonicalize(&preview_path)
                .map_err(|err| format!("Failed resolving local preview '{candidate}': {err}"))?;
            if !canon_preview.starts_with(&canonical_source) {
                return Err(format!(
                    "Local character pack preview '{candidate}' escapes source directory."
                ));
            }
            verify_file_preview_magic(&canon_preview, candidate)?;
            optional_preview_name = Some(candidate.to_string());
            break;
        }
    }

    fs::create_dir_all(chars_dir).map_err(|err| {
        format!(
            "Failed creating characters root {}: {err}",
            chars_dir.display()
        )
    })?;
    let canonical_chars_dir = fs::canonicalize(chars_dir).map_err(|err| {
        format!(
            "Failed resolving characters root {}: {err}",
            chars_dir.display()
        )
    })?;

    let staging_guard = TempDirGuard::create_in(chars_dir, "sideload")?;
    let staged_pack = staging_guard.path.join("pack");
    fs::create_dir_all(staged_pack.join("sprites"))
        .map_err(|err| format!("Failed creating sideload staging dir: {err}"))?;

    fs::write(
        staged_pack.join(CHARACTER_MANIFEST_FILENAME),
        &source_manifest_bytes,
    )
    .map_err(|err| format!("Failed staging {CHARACTER_MANIFEST_FILENAME}: {err}"))?;

    for rel_sprite in &sprite_rel_paths {
        let src_file = canonical_source.join(rel_sprite);
        let dst_file = staged_pack.join(rel_sprite);
        fs::copy(&src_file, &dst_file)
            .map_err(|err| format!("Failed staging character sprite '{rel_sprite}': {err}"))?;
    }

    if !aura_rel_paths.is_empty() {
        fs::create_dir_all(staged_pack.join("auras"))
            .map_err(|err| format!("Failed creating sideload auras staging dir: {err}"))?;
        for rel_aura in &aura_rel_paths {
            let src_file = canonical_source.join(rel_aura);
            let dst_file = staged_pack.join(rel_aura);
            fs::copy(&src_file, &dst_file)
                .map_err(|err| format!("Failed staging character aura '{rel_aura}': {err}"))?;
        }
    }

    if let Some(ref preview_name) = optional_preview_name {
        fs::copy(
            canonical_source.join(preview_name),
            staged_pack.join(preview_name),
        )
        .map_err(|err| format!("Failed staging character preview '{preview_name}': {err}"))?;
    }

    let canonical_staging_root = fs::canonicalize(&staging_guard.path)
        .map_err(|err| format!("Failed resolving sideload staging root: {err}"))?;
    let disk_size_bytes = inspect_character_pack_tree(&staged_pack, &canonical_staging_root)?;

    let canonical_staged_pack = fs::canonicalize(&staged_pack)
        .map_err(|err| format!("Failed resolving sideload staged pack dir: {err}"))?;
    let verified_bytes = fs::read(canonical_staged_pack.join(CHARACTER_MANIFEST_FILENAME))
        .map_err(|err| format!("Failed verifying staged {CHARACTER_MANIFEST_FILENAME}: {err}"))?;
    let verified_manifest = parse_and_validate_character_manifest(&verified_bytes)?;
    if verified_manifest.id != pack_id {
        return Err("Staged character pack manifest id changed during sideload.".to_string());
    }
    verify_manifest_sprites_present(&canonical_staged_pack, &verified_manifest)?;

    let target_dir = atomic_commit_staged_dir(
        chars_dir,
        &canonical_chars_dir,
        &staged_pack,
        &pack_id,
        "character pack",
    )?;
    let installed_at_ms = read_timestamp_ms(&target_dir.join(CHARACTER_MANIFEST_FILENAME));
    let manifest_sha256 = sha256_hex(&verified_bytes);

    Ok(installed_character_dto_from_manifest(
        verified_manifest,
        disk_size_bytes,
        manifest_sha256,
        installed_at_ms,
    ))
}

pub fn sideload_local_character_pack_in(
    app_dir: &Path,
    folder_path: &str,
) -> Result<InstalledCharacterPackDto, String> {
    let trimmed = folder_path.trim();
    if trimmed.is_empty() {
        return Err("Local character pack folder path cannot be empty.".to_string());
    }
    sideload_local_character_pack_at(&characters_dir_at(app_dir), Path::new(trimmed))
}

pub fn sideload_local_character_pack(
    folder_path: &str,
) -> Result<InstalledCharacterPackDto, String> {
    sideload_local_character_pack_in(&default_roaming_app_dir(), folder_path)
}

pub fn list_installed_character_packs_at(
    chars_dir: &Path,
) -> Result<Vec<InstalledCharacterPackDto>, String> {
    if !chars_dir.is_dir() {
        return Ok(Vec::new());
    }
    let canonical_root = fs::canonicalize(chars_dir).map_err(|err| {
        format!(
            "Failed resolving characters directory {}: {err}",
            chars_dir.display()
        )
    })?;

    let entries = fs::read_dir(chars_dir).map_err(|err| {
        format!(
            "Failed reading characters directory {}: {err}",
            chars_dir.display()
        )
    })?;

    let mut installed = Vec::new();
    for entry in entries.flatten() {
        let Some(dir_name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if dir_name.starts_with('.') || !is_valid_character_pack_id(&dir_name) {
            continue;
        }
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let Ok(disk_size_bytes) = inspect_character_pack_tree(&path, &canonical_root) else {
            continue;
        };
        let Ok(canonical_pack) = fs::canonicalize(&path) else {
            continue;
        };
        let manifest_path = canonical_pack.join(CHARACTER_MANIFEST_FILENAME);
        let Ok(manifest_bytes) = fs::read(&manifest_path) else {
            continue;
        };
        let Ok(manifest) = parse_and_validate_character_manifest(&manifest_bytes) else {
            continue;
        };
        if manifest.id != dir_name {
            continue;
        }
        if verify_manifest_sprites_present(&canonical_pack, &manifest).is_err() {
            continue;
        }
        let installed_at_ms = read_timestamp_ms(&manifest_path);
        let manifest_sha256 = sha256_hex(&manifest_bytes);
        installed.push(installed_character_dto_from_manifest(
            manifest,
            disk_size_bytes,
            manifest_sha256,
            installed_at_ms,
        ));
    }

    installed.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(installed)
}

pub fn list_installed_character_packs_in(
    app_dir: &Path,
) -> Result<Vec<InstalledCharacterPackDto>, String> {
    list_installed_character_packs_at(&characters_dir_at(app_dir))
}

pub fn list_installed_character_packs() -> Result<Vec<InstalledCharacterPackDto>, String> {
    list_installed_character_packs_in(&default_roaming_app_dir())
}

pub fn read_installed_character_pack_at(
    chars_dir: &Path,
    id: &str,
) -> Result<InstalledCharacterPackManifestDto, String> {
    let trimmed = id.trim();
    if !is_valid_character_pack_id(trimmed) {
        return Err(format!("Invalid or reserved character pack id '{id}'."));
    }
    if !chars_dir.is_dir() {
        return Err(format!("Character pack '{trimmed}' is not installed."));
    }

    let canonical_root = fs::canonicalize(chars_dir).map_err(|err| {
        format!(
            "Failed resolving characters directory {}: {err}",
            chars_dir.display()
        )
    })?;
    let pack_dir = chars_dir.join(trimmed);
    let meta = fs::symlink_metadata(&pack_dir)
        .map_err(|_| format!("Character pack '{trimmed}' is not installed."))?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(format!(
            "Character pack '{trimmed}' directory is invalid."
        ));
    }

    let canonical_pack = fs::canonicalize(&pack_dir)
        .map_err(|err| format!("Failed resolving character pack '{trimmed}': {err}"))?;
    if canonical_pack == canonical_root || !canonical_pack.starts_with(&canonical_root) {
        return Err(format!(
            "Character pack '{trimmed}' escapes characters directory."
        ));
    }

    let disk_size_bytes = inspect_character_pack_tree(&canonical_pack, &canonical_root)?;
    let manifest_bytes = fs::read(canonical_pack.join(CHARACTER_MANIFEST_FILENAME)).map_err(
        |err| {
            format!(
                "Failed reading {CHARACTER_MANIFEST_FILENAME} for '{trimmed}': {err}"
            )
        },
    )?;
    let manifest = parse_and_validate_character_manifest(&manifest_bytes)?;
    if manifest.id != trimmed {
        return Err(format!(
            "Character pack manifest id '{}' does not match directory '{trimmed}'.",
            manifest.id
        ));
    }
    verify_manifest_sprites_present(&canonical_pack, &manifest)?;

    Ok(InstalledCharacterPackManifestDto {
        id: trimmed.to_string(),
        manifest,
        disk_size_bytes,
    })
}

pub fn read_installed_character_pack_in(
    app_dir: &Path,
    id: &str,
) -> Result<InstalledCharacterPackManifestDto, String> {
    read_installed_character_pack_at(&characters_dir_at(app_dir), id)
}

pub fn read_installed_character_pack(
    id: &str,
) -> Result<InstalledCharacterPackManifestDto, String> {
    read_installed_character_pack_in(&default_roaming_app_dir(), id)
}

pub fn uninstall_character_pack_at(
    chars_dir: &Path,
    id: &str,
    active_id: &str,
) -> Result<UninstallCharacterPackResultDto, String> {
    let trimmed = id.trim();
    if !is_valid_character_pack_id(trimmed) {
        return Err(format!(
            "Invalid or reserved character pack id '{id}'."
        ));
    }
    if !chars_dir.is_dir() {
        return Err(format!("Character pack '{trimmed}' is not installed."));
    }

    atomic_remove_pack_dir(chars_dir, trimmed, "Character pack")?;

    let removed = true;
    let reverted_to_default = removed && active_id.trim() == trimmed;
    Ok(UninstallCharacterPackResultDto {
        id: trimmed.to_string(),
        removed,
        reverted_to_default,
    })
}

pub fn uninstall_character_pack_in(
    app_dir: &Path,
    id: &str,
    active_id: &str,
) -> Result<UninstallCharacterPackResultDto, String> {
    uninstall_character_pack_at(&characters_dir_at(app_dir), id, active_id)
}

pub fn uninstall_character_pack(
    id: &str,
    active_id: &str,
) -> Result<UninstallCharacterPackResultDto, String> {
    uninstall_character_pack_in(&default_roaming_app_dir(), id, active_id)
}

/// Strict jail validator for the `kite-char-pack` URI scheme protocol.
/// Only resolves `sprites/<safe>.png`, `auras/<safe>.png`, `preview.png`, or `preview.webp` inside `chars_dir/<id>/`.
pub fn resolve_character_pack_sprite_path_at(
    chars_dir: &Path,
    id: &str,
    rel_path: &str,
) -> Result<PathBuf, String> {
    let trimmed_id = id.trim();
    if !is_valid_character_pack_id(trimmed_id) {
        return Err(format!("Invalid or reserved character pack id '{id}'."));
    }

    let trimmed_rel = rel_path.trim();
    let is_preview = validate_character_preview_path("relPath", trimmed_rel).is_ok();
    let is_sprite = !is_preview && validate_character_sprite_path("relPath", trimmed_rel).is_ok();
    let is_aura =
        !is_preview && !is_sprite && validate_character_aura_path("relPath", trimmed_rel).is_ok();
    if !is_preview && !is_sprite && !is_aura {
        return Err(format!(
            "Disallowed character pack relative asset path '{rel_path}' (must be sprites/<slug>.png, auras/<slug>.png, preview.png, or preview.webp)."
        ));
    }

    if !chars_dir.is_dir() {
        return Err(format!("Character pack '{trimmed_id}' is not installed."));
    }

    let canonical_root = fs::canonicalize(chars_dir).map_err(|err| {
        format!(
            "Failed resolving characters directory {}: {err}",
            chars_dir.display()
        )
    })?;

    let pack_dir = chars_dir.join(trimmed_id);
    let pack_meta = fs::symlink_metadata(&pack_dir)
        .map_err(|_| format!("Character pack '{trimmed_id}' is not installed."))?;
    if pack_meta.file_type().is_symlink() || !pack_meta.is_dir() {
        return Err(format!(
            "Character pack '{trimmed_id}' directory is invalid."
        ));
    }
    let canonical_pack_dir = fs::canonicalize(&pack_dir)
        .map_err(|err| format!("Failed resolving character pack '{trimmed_id}': {err}"))?;
    if canonical_pack_dir == canonical_root || !canonical_pack_dir.starts_with(&canonical_root) {
        return Err(format!(
            "Character pack '{trimmed_id}' escapes characters directory."
        ));
    }

    if is_sprite {
        let sprites_dir = canonical_pack_dir.join("sprites");
        let sprites_meta = fs::symlink_metadata(&sprites_dir)
            .map_err(|_| format!("Character pack '{trimmed_id}' sprites directory not found."))?;
        if sprites_meta.file_type().is_symlink() || !sprites_meta.is_dir() {
            return Err(format!(
                "Character pack '{trimmed_id}' sprites directory is invalid."
            ));
        }
    } else if is_aura {
        let auras_dir = canonical_pack_dir.join("auras");
        let auras_meta = fs::symlink_metadata(&auras_dir)
            .map_err(|_| format!("Character pack '{trimmed_id}' auras directory not found."))?;
        if auras_meta.file_type().is_symlink() || !auras_meta.is_dir() {
            return Err(format!(
                "Character pack '{trimmed_id}' auras directory is invalid."
            ));
        }
    }

    let target = canonical_pack_dir.join(trimmed_rel);
    let target_meta = fs::symlink_metadata(&target).map_err(|_| {
        format!(
            "Character pack asset '{trimmed_rel}' not found in '{trimmed_id}'."
        )
    })?;
    if target_meta.file_type().is_symlink() || !target_meta.is_file() {
        return Err(format!(
            "Character pack asset '{trimmed_rel}' in '{trimmed_id}' must be a regular non-symlink file."
        ));
    }

    let canonical_target = fs::canonicalize(&target).map_err(|err| {
        format!("Failed resolving character pack asset '{trimmed_rel}': {err}")
    })?;
    if !canonical_target.starts_with(&canonical_pack_dir) {
        return Err(format!(
            "Character pack asset '{trimmed_rel}' escapes pack directory."
        ));
    }

    Ok(canonical_target)
}

pub fn resolve_character_pack_sprite_path_in(
    app_dir: &Path,
    id: &str,
    rel_path: &str,
) -> Result<PathBuf, String> {
    resolve_character_pack_sprite_path_at(&characters_dir_at(app_dir), id, rel_path)
}

pub fn resolve_character_pack_sprite_path(id: &str, rel_path: &str) -> Result<PathBuf, String> {
    resolve_character_pack_sprite_path_in(&default_roaming_app_dir(), id, rel_path)
}
