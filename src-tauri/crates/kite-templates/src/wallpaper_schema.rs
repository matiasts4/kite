//! Strict data-only `KiteWallpaperManifest` (schemaVersion: 1) parser and security validator.

use crate::mod_schema::validate_semver;
use crate::schema::{contains_unsafe_injection, is_valid_strict_slug, validate_safe_text};
use serde::{Deserialize, Serialize};

pub const WALLPAPER_PACK_SCHEMA_VERSION: u32 = 1;
pub const MAX_WALLPAPER_MANIFEST_BYTES: usize = 64 * 1024;
pub const MAX_WALLPAPER_TAGS: usize = 8;
pub const MAX_WALLPAPER_SWATCHES: usize = 8;

pub const RESERVED_WALLPAPER_IDS: &[&str] = &[
    "default",
    "theme-default",
    "none",
    "custom-image",
];

pub const ALLOWED_WALLPAPER_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "webp"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WallpaperCategory {
    Atmospheric,
    Cosmos,
    Nature,
    Pack,
    Light,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum WallpaperTone {
    Dark,
    Light,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KiteWallpaperManifest {
    pub schema_version: u32,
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
}

pub fn is_reserved_wallpaper_id(id: &str) -> bool {
    RESERVED_WALLPAPER_IDS.contains(&id)
}

pub fn is_valid_wallpaper_id(id: &str) -> bool {
    is_valid_strict_slug(id) && !is_reserved_wallpaper_id(id)
}

pub fn validate_wallpaper_hex_rrggbb(label: &str, raw: &str) -> Result<(), String> {
    if raw.len() != 7 || !raw.starts_with('#') || !raw[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "Wallpaper color '{label}' ('{raw}') must be a valid #rrggbb hex color."
        ));
    }
    Ok(())
}

pub fn validate_wallpaper_swatches(label: &str, swatches: &[String]) -> Result<(), String> {
    if swatches.len() > MAX_WALLPAPER_SWATCHES {
        return Err(format!(
            "Wallpaper '{label}' exceeds maximum swatch count ({MAX_WALLPAPER_SWATCHES})."
        ));
    }
    for (idx, swatch) in swatches.iter().enumerate() {
        validate_wallpaper_hex_rrggbb(&format!("{label}[{idx}]"), swatch)?;
    }
    Ok(())
}

pub fn validate_wallpaper_dimensions(width: u32, height: u32) -> Result<(), String> {
    if !(320..=7680).contains(&width) {
        return Err(format!(
            "Wallpaper width ({width}) must be between 320 and 7680."
        ));
    }
    if !(180..=4320).contains(&height) {
        return Err(format!(
            "Wallpaper height ({height}) must be between 180 and 4320."
        ));
    }
    Ok(())
}

pub fn validate_wallpaper_preview_gradient(label: &str, raw: &str) -> Result<(), String> {
    if raw.chars().any(char::is_control) {
        return Err(format!(
            "Wallpaper field '{label}' contains disallowed control characters."
        ));
    }
    validate_safe_text(label, raw, 240, false)
}

pub fn validate_wallpaper_image_filename(label: &str, raw: &str) -> Result<String, String> {
    if raw.is_empty()
        || raw != raw.trim()
        || raw.len() > 80
        || raw.chars().any(char::is_whitespace)
        || raw.chars().any(char::is_control)
        || raw.contains(['\0', '\r', '\n', '\\', ':', '/'])
        || raw.starts_with('.')
        || raw.contains("..")
        || contains_unsafe_injection(raw)
    {
        return Err(format!(
            "Wallpaper image filename '{label}' ('{raw}') must be a safe top-level raster filename (<slug>.{{jpg,jpeg,png,webp}})."
        ));
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return Err(format!(
            "Wallpaper image filename '{label}' ('{raw}') contains encoded path traversal."
        ));
    }

    let Some((stem, ext)) = raw.rsplit_once('.') else {
        return Err(format!(
            "Wallpaper image filename '{label}' ('{raw}') must include a raster extension (.jpg, .jpeg, .png, .webp)."
        ));
    };
    if !ALLOWED_WALLPAPER_EXTENSIONS.contains(&ext) {
        return Err(format!(
            "Wallpaper image filename '{label}' ('{raw}') has disallowed extension '.{ext}' (expected .jpg, .jpeg, .png, or .webp)."
        ));
    }
    if !is_valid_strict_slug(stem) {
        return Err(format!(
            "Wallpaper image filename '{label}' ('{raw}') must use a safe lowercase ASCII slug stem."
        ));
    }

    Ok(raw.to_string())
}

pub fn validate_wallpaper_preview_filename(label: &str, raw: &str) -> Result<String, String> {
    if raw != raw.trim()
        || raw.chars().any(char::is_control)
        || raw.contains(['\0', '\r', '\n', '\\', ':', '/'])
        || raw.contains("..")
        || contains_unsafe_injection(raw)
    {
        return Err(format!(
            "Wallpaper preview filename '{label}' ('{raw}') must be 'preview.jpg', 'preview.jpeg', 'preview.png', or 'preview.webp'."
        ));
    }
    if matches!(
        raw,
        "preview.jpg" | "preview.jpeg" | "preview.png" | "preview.webp"
    ) {
        return Ok(raw.to_string());
    }
    Err(format!(
        "Wallpaper preview filename '{label}' ('{raw}') must be 'preview.jpg', 'preview.jpeg', 'preview.png', or 'preview.webp'."
    ))
}

pub fn validate_wallpaper_manifest(manifest: &KiteWallpaperManifest) -> Result<(), String> {
    if manifest.schema_version != WALLPAPER_PACK_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported wallpaper pack schemaVersion {} (expected {WALLPAPER_PACK_SCHEMA_VERSION}).",
            manifest.schema_version
        ));
    }

    if !is_valid_wallpaper_id(&manifest.id) {
        return Err(format!(
            "Invalid or reserved wallpaper id '{}'.",
            manifest.id
        ));
    }

    validate_safe_text("wallpaper.name", &manifest.name, 64, false)?;
    validate_semver("wallpaper.version", &manifest.version)?;
    validate_safe_text("wallpaper.description", &manifest.description, 280, false)?;
    validate_safe_text("wallpaper.author", &manifest.author, 64, false)?;
    validate_semver("wallpaper.minKiteVersion", &manifest.min_kite_version)?;

    if manifest.tags.len() > MAX_WALLPAPER_TAGS {
        return Err(format!(
            "Wallpaper '{}' exceeds maximum tag count ({MAX_WALLPAPER_TAGS}).",
            manifest.id
        ));
    }
    for (idx, tag) in manifest.tags.iter().enumerate() {
        validate_safe_text(&format!("wallpaper.tags[{idx}]"), tag, 32, false)?;
    }

    validate_wallpaper_image_filename("wallpaper.image", &manifest.image)?;
    validate_wallpaper_preview_filename("wallpaper.previewImage", &manifest.preview_image)?;
    validate_wallpaper_dimensions(manifest.width, manifest.height)?;
    validate_wallpaper_preview_gradient("wallpaper.previewGradient", &manifest.preview_gradient)?;
    validate_wallpaper_swatches("wallpaper.swatches", &manifest.swatches)?;

    Ok(())
}

pub fn parse_and_validate_wallpaper_manifest(bytes: &[u8]) -> Result<KiteWallpaperManifest, String> {
    if bytes.is_empty() {
        return Err("Wallpaper manifest cannot be empty.".to_string());
    }
    if bytes.len() > MAX_WALLPAPER_MANIFEST_BYTES {
        return Err(format!(
            "Wallpaper manifest exceeds maximum allowed size ({MAX_WALLPAPER_MANIFEST_BYTES} bytes)."
        ));
    }
    let raw = std::str::from_utf8(bytes)
        .map_err(|err| format!("Wallpaper manifest is not valid UTF-8: {err}"))?;
    let manifest: KiteWallpaperManifest = serde_json::from_str(raw)
        .map_err(|err| format!("Invalid wallpaper.json manifest: {err}"))?;
    validate_wallpaper_manifest(&manifest)?;
    Ok(manifest)
}
