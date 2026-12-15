//! Trusted first-party Character Pack Marketplace catalog feed client and download resolver.

use crate::catalog::{
    classify_feed_source, find_bundled_dist_file, http_get_bytes, is_file_url,
    is_trusted_https_url, now_unix_ms, parse_file_url_to_path, read_local_bounded,
    resolve_entry_download_location, FeedSourceKind, HttpFetchError, CATALOG_HTTP_TIMEOUT_SECS,
    MAX_CATALOG_JSON_BYTES, PACK_DOWNLOAD_TIMEOUT_SECS,
};
use crate::character_schema::{
    is_valid_character_pack_id, validate_character_archetypes, validate_character_dimensions,
    validate_character_swatches, validate_optional_special_timing, CharacterArchetypeMeta,
    CharacterPackCategory, CHARACTER_PACK_SCHEMA_VERSION, MAX_CHARACTER_TAGS,
};
use crate::character_store::{
    characters_dir_at, install_character_pack_bytes_at, list_installed_character_packs_at,
    InstalledCharacterPackDto, MAX_CHARACTER_ARCHIVE_BYTES,
};
use crate::mod_schema::validate_semver;
use crate::schema::{
    validate_preview_image_ref, validate_preview_image_sha256, validate_safe_text,
};
use crate::store::{default_roaming_app_dir, normalize_sha256_hex};
use crate::version::is_newer_version;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::{Path, PathBuf};

pub const DEFAULT_OFFICIAL_CHARACTER_FEED_URL: &str =
    "https://templates.kitecode.dev/v1/characters-catalog.json";
pub const CHARACTER_CATALOG_URL_ENV: &str = "KITE_CHARACTER_CATALOG_URL";
pub const BUNDLED_OFFLINE_CHARACTER_SOURCE: &str = "bundled://characters/characters-catalog.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterCatalogEntryDto {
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
    pub download_url: String,
    pub download_size_bytes: u64,
    pub sha256: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preview_image_sha256: Option<String>,
    pub installed: bool,
    pub installed_version: Option<String>,
    pub update_available: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterCatalogFetchResult {
    pub source_url: String,
    pub fetched_at_ms: i64,
    pub entries: Vec<CharacterCatalogEntryDto>,
    pub offline_fallback: bool,
    pub warning: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawCharacterFeed {
    schema_version: u32,
    #[serde(alias = "packs")]
    characters: Vec<RawCharacterFeedEntry>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct RawCharacterFeedEntry {
    id: String,
    name: String,
    version: String,
    description: String,
    author: String,
    min_kite_version: String,
    category: CharacterPackCategory,
    #[serde(default)]
    tags: Vec<String>,
    frame_width: u32,
    frame_height: u32,
    frames: u32,
    fps: u32,
    #[serde(default)]
    special_frames: Option<u32>,
    #[serde(default)]
    special_fps: Option<u32>,
    archetypes: BTreeMap<String, CharacterArchetypeMeta>,
    #[serde(default)]
    swatches: Vec<String>,
    download_url: String,
    download_size_bytes: u64,
    sha256: String,
    #[serde(default)]
    preview_image_url: Option<String>,
    #[serde(default)]
    preview_image_sha256: Option<String>,
}

fn validate_and_convert_character_feed_entry(
    raw: RawCharacterFeedEntry,
    feed_base_dir: Option<&Path>,
    installed: &[InstalledCharacterPackDto],
) -> Result<CharacterCatalogEntryDto, String> {
    if !is_valid_character_pack_id(&raw.id) {
        return Err(format!(
            "Character catalog entry has invalid or reserved id '{}'.",
            raw.id
        ));
    }
    validate_safe_text("characterCatalog.entry.name", &raw.name, 64, false)?;
    validate_semver("characterCatalog.entry.version", &raw.version)?;
    validate_safe_text("characterCatalog.entry.description", &raw.description, 280, false)?;
    validate_safe_text("characterCatalog.entry.author", &raw.author, 64, false)?;
    validate_semver("characterCatalog.entry.minKiteVersion", &raw.min_kite_version)?;

    if raw.tags.len() > MAX_CHARACTER_TAGS {
        return Err(format!(
            "Character catalog entry '{}' exceeds maximum tag count ({MAX_CHARACTER_TAGS}).",
            raw.id
        ));
    }
    for (idx, tag) in raw.tags.iter().enumerate() {
        validate_safe_text(&format!("characterCatalog.entry.tags[{idx}]"), tag, 32, false)?;
    }

    validate_character_dimensions(raw.frame_width, raw.frame_height, raw.frames, raw.fps)?;
    validate_optional_special_timing(raw.special_frames, raw.special_fps)?;
    validate_character_archetypes(&raw.archetypes)?;
    validate_character_swatches("characterCatalog.entry.swatches", &raw.swatches)?;

    if raw.download_size_bytes == 0 || raw.download_size_bytes > MAX_CHARACTER_ARCHIVE_BYTES as u64 {
        return Err(format!(
            "Character catalog entry '{}' downloadSizeBytes ({}) is outside [1, {MAX_CHARACTER_ARCHIVE_BYTES}].",
            raw.id, raw.download_size_bytes
        ));
    }

    let sha256 = normalize_sha256_hex(&raw.sha256)?;
    let download_url = resolve_entry_download_location(&raw.download_url, feed_base_dir)?;

    let preview_image_url = match raw.preview_image_url.as_deref() {
        Some(preview_url) => Some(validate_preview_image_ref(
            "characterCatalog.entry.previewImageUrl",
            preview_url,
            true,
        )?),
        None => None,
    };
    let preview_image_sha256 = match raw.preview_image_sha256.as_deref() {
        Some(sha) => Some(validate_preview_image_sha256(
            "characterCatalog.entry.previewImageSha256",
            sha,
        )?),
        None => None,
    };

    let local_match = installed.iter().find(|item| item.id == raw.id);
    let (is_installed, installed_version, update_available) = match local_match {
        Some(local) => (
            true,
            Some(local.version.clone()),
            is_newer_version(&raw.version, &local.version),
        ),
        None => (false, None, false),
    };

    Ok(CharacterCatalogEntryDto {
        id: raw.id,
        name: raw.name,
        version: raw.version,
        description: raw.description,
        author: raw.author,
        min_kite_version: raw.min_kite_version,
        category: raw.category,
        tags: raw.tags,
        frame_width: raw.frame_width,
        frame_height: raw.frame_height,
        frames: raw.frames,
        fps: raw.fps,
        special_frames: raw.special_frames,
        special_fps: raw.special_fps,
        archetypes: raw.archetypes,
        swatches: raw.swatches,
        download_url,
        download_size_bytes: raw.download_size_bytes,
        sha256,
        preview_image_url,
        preview_image_sha256,
        installed: is_installed,
        installed_version,
        update_available,
    })
}

fn parse_character_catalog_bytes(
    raw_bytes: &[u8],
    feed_base_dir: Option<&Path>,
    installed: &[InstalledCharacterPackDto],
) -> Result<Vec<CharacterCatalogEntryDto>, String> {
    let raw_text = std::str::from_utf8(raw_bytes)
        .map_err(|err| format!("Character catalog feed is not valid UTF-8: {err}"))?;
    let parsed: RawCharacterFeed = serde_json::from_str(raw_text)
        .map_err(|err| format!("Invalid character catalog JSON: {err}"))?;
    if parsed.schema_version != CHARACTER_PACK_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported character catalog schemaVersion {} (expected {CHARACTER_PACK_SCHEMA_VERSION}).",
            parsed.schema_version
        ));
    }

    let mut seen_ids = HashSet::new();
    let mut entries = Vec::with_capacity(parsed.characters.len());
    for raw_entry in parsed.characters {
        let dto = validate_and_convert_character_feed_entry(raw_entry, feed_base_dir, installed)?;
        if !seen_ids.insert(dto.id.clone()) {
            return Err(format!(
                "Duplicate character pack id '{}' in catalog feed.",
                dto.id
            ));
        }
        entries.push(dto);
    }
    Ok(entries)
}

fn offline_installed_character_entries(
    installed: &[InstalledCharacterPackDto],
) -> Vec<CharacterCatalogEntryDto> {
    installed
        .iter()
        .map(|pack| CharacterCatalogEntryDto {
            id: pack.id.clone(),
            name: pack.name.clone(),
            version: pack.version.clone(),
            description: pack.description.clone(),
            author: pack.author.clone(),
            min_kite_version: pack.min_kite_version.clone(),
            category: pack.category,
            tags: pack.tags.clone(),
            frame_width: pack.frame_width,
            frame_height: pack.frame_height,
            frames: pack.frames,
            fps: pack.fps,
            special_frames: pack.special_frames,
            special_fps: pack.special_fps,
            archetypes: pack.archetypes.clone(),
            swatches: pack.swatches.clone(),
            download_url: String::new(),
            download_size_bytes: pack.disk_size_bytes,
            sha256: pack.sha256.clone(),
            preview_image_url: None,
            preview_image_sha256: None,
            installed: true,
            installed_version: Some(pack.version.clone()),
            update_available: false,
        })
        .collect()
}

fn try_load_bundled_dist_character_catalog(
    installed: &[InstalledCharacterPackDto],
) -> Option<(String, Vec<CharacterCatalogEntryDto>)> {
    let local_catalog = find_bundled_dist_file("characters-catalog.json")?;
    let bytes = read_local_bounded(
        &local_catalog,
        MAX_CATALOG_JSON_BYTES,
        "Bundled character catalog feed",
    )
    .ok()?;
    let base_dir = local_catalog.parent();
    let entries = parse_character_catalog_bytes(&bytes, base_dir, installed).ok()?;
    Some((local_catalog.to_string_lossy().into_owned(), entries))
}

pub fn resolve_character_catalog_feed_url(override_url: Option<&str>) -> String {
    if let Some(explicit) = override_url.map(str::trim).filter(|s| !s.is_empty()) {
        return explicit.to_string();
    }
    if let Ok(env_val) = std::env::var(CHARACTER_CATALOG_URL_ENV) {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Some(local_catalog) = find_bundled_dist_file("characters-catalog.json") {
        return local_catalog.to_string_lossy().into_owned();
    }
    DEFAULT_OFFICIAL_CHARACTER_FEED_URL.to_string()
}

pub fn fetch_character_catalog_at(
    chars_dir: &Path,
    feed_url_override: Option<&str>,
) -> Result<CharacterCatalogFetchResult, String> {
    let source_url = resolve_character_catalog_feed_url(feed_url_override);
    let installed = list_installed_character_packs_at(chars_dir)?;

    if source_url == BUNDLED_OFFLINE_CHARACTER_SOURCE {
        if let Some((local_source, entries)) = try_load_bundled_dist_character_catalog(&installed) {
            return Ok(CharacterCatalogFetchResult {
                source_url: local_source,
                fetched_at_ms: now_unix_ms(),
                entries,
                offline_fallback: true,
                warning: Some("Using bundled offline character catalog.".to_string()),
            });
        }
        return Ok(CharacterCatalogFetchResult {
            source_url: BUNDLED_OFFLINE_CHARACTER_SOURCE.to_string(),
            fetched_at_ms: now_unix_ms(),
            entries: offline_installed_character_entries(&installed),
            offline_fallback: true,
            warning: Some("Using offline installed character packs.".to_string()),
        });
    }

    let source_kind = classify_feed_source(&source_url)?;

    let (raw_bytes, feed_base_dir): (Vec<u8>, Option<PathBuf>) = match source_kind {
        FeedSourceKind::TrustedHttps => {
            match http_get_bytes(&source_url, CATALOG_HTTP_TIMEOUT_SECS, MAX_CATALOG_JSON_BYTES) {
                Ok(bytes) => (bytes, None),
                Err(HttpFetchError::PayloadLimit(msg)) => return Err(msg),
                Err(err @ (HttpFetchError::Transport(_) | HttpFetchError::HttpStatus(_))) => {
                    let warning = Some(err.into_message());
                    if let Some((local_source, entries)) =
                        try_load_bundled_dist_character_catalog(&installed)
                    {
                        return Ok(CharacterCatalogFetchResult {
                            source_url: local_source,
                            fetched_at_ms: now_unix_ms(),
                            entries,
                            offline_fallback: true,
                            warning,
                        });
                    }
                    return Ok(CharacterCatalogFetchResult {
                        source_url,
                        fetched_at_ms: now_unix_ms(),
                        entries: offline_installed_character_entries(&installed),
                        offline_fallback: true,
                        warning,
                    });
                }
            }
        }
        FeedSourceKind::LocalFile => {
            let path = if is_file_url(&source_url) {
                parse_file_url_to_path(&source_url)?
            } else {
                PathBuf::from(&source_url)
            };
            let bytes =
                read_local_bounded(&path, MAX_CATALOG_JSON_BYTES, "Character catalog feed")?;
            let base = path.parent().map(Path::to_path_buf);
            (bytes, base)
        }
    };

    let entries = parse_character_catalog_bytes(&raw_bytes, feed_base_dir.as_deref(), &installed)?;

    Ok(CharacterCatalogFetchResult {
        source_url,
        fetched_at_ms: now_unix_ms(),
        entries,
        offline_fallback: false,
        warning: None,
    })
}

pub fn fetch_character_catalog_in(
    app_dir: &Path,
    feed_url_override: Option<&str>,
) -> Result<CharacterCatalogFetchResult, String> {
    fetch_character_catalog_at(&characters_dir_at(app_dir), feed_url_override)
}

pub fn fetch_character_catalog(
    feed_url_override: Option<&str>,
) -> Result<CharacterCatalogFetchResult, String> {
    fetch_character_catalog_in(&default_roaming_app_dir(), feed_url_override)
}

pub fn install_character_pack_from_catalog_at(
    chars_dir: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledCharacterPackDto, String> {
    let trimmed_id = id.trim();
    if !is_valid_character_pack_id(trimmed_id) {
        return Err(format!("Invalid or reserved character pack id '{id}'."));
    }

    let catalog = fetch_character_catalog_at(chars_dir, feed_url_override)?;
    let offline_fallback = catalog.offline_fallback;
    let warning = catalog.warning;
    let entry = catalog
        .entries
        .into_iter()
        .find(|item| item.id == trimmed_id)
        .ok_or_else(|| {
            if offline_fallback {
                warning.clone().unwrap_or_else(|| {
                    "Character Pack Marketplace is offline; could not fetch catalog.".to_string()
                })
            } else {
                format!("Character pack '{trimmed_id}' was not found in the catalog.")
            }
        })?;

    if offline_fallback
        && (entry.download_url.is_empty()
            || entry.download_url.to_ascii_lowercase().starts_with("https://"))
    {
        return Err(warning.unwrap_or_else(|| {
            "Character Pack Marketplace is offline; could not fetch catalog.".to_string()
        }));
    }

    let pack_bytes = if entry.download_url.to_ascii_lowercase().starts_with("https://") {
        if !is_trusted_https_url(&entry.download_url) {
            return Err(format!(
                "Refusing untrusted character pack download URL '{}'.",
                entry.download_url
            ));
        }
        http_get_bytes(
            &entry.download_url,
            PACK_DOWNLOAD_TIMEOUT_SECS,
            MAX_CHARACTER_ARCHIVE_BYTES,
        )
        .map_err(HttpFetchError::into_message)?
    } else {
        let local_path = if is_file_url(&entry.download_url) {
            parse_file_url_to_path(&entry.download_url)?
        } else {
            PathBuf::from(&entry.download_url)
        };
        read_local_bounded(&local_path, MAX_CHARACTER_ARCHIVE_BYTES, "Character pack")?
    };

    if pack_bytes.len() as u64 != entry.download_size_bytes {
        return Err(format!(
            "Downloaded character pack size ({} bytes) does not match catalog metadata ({} bytes).",
            pack_bytes.len(),
            entry.download_size_bytes
        ));
    }

    install_character_pack_bytes_at(chars_dir, &entry.id, &entry.sha256, &pack_bytes)
}

pub fn install_character_pack_from_catalog_in(
    app_dir: &Path,
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledCharacterPackDto, String> {
    install_character_pack_from_catalog_at(&characters_dir_at(app_dir), id, feed_url_override)
}

pub fn install_character_pack_from_catalog(
    id: &str,
    feed_url_override: Option<&str>,
) -> Result<InstalledCharacterPackDto, String> {
    install_character_pack_from_catalog_in(&default_roaming_app_dir(), id, feed_url_override)
}
