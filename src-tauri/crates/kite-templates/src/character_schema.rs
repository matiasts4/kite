//! Strict data-only `KiteCharacterPackManifest` (schemaVersion: 1) parser and security validator.

use crate::mod_schema::validate_semver;
use crate::schema::{contains_unsafe_injection, is_valid_strict_slug, validate_safe_text};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const CHARACTER_PACK_SCHEMA_VERSION: u32 = 1;
pub const MAX_CHARACTER_MANIFEST_BYTES: usize = 128 * 1024;
pub const MAX_CHARACTER_TAGS: usize = 8;
pub const MAX_CHARACTER_SWATCHES: usize = 8;

pub const RESERVED_CHARACTER_PACK_IDS: &[&str] = &["default", "pack", "prowl"];

pub const CANONICAL_ARCHETYPES: &[&str] = &[
    "coordinator",
    "alpha",
    "tracker",
    "hunter",
    "sentinel",
    "arctic",
    "watcher",
];

pub const CANONICAL_STATES: &[&str] = &[
    "working",
    "waiting",
    "needs_you",
    "done",
    "issue",
    "retired",
];

pub const OPTIONAL_STATES: &[&str] = &["special"];

pub const CANONICAL_AURA_PHASES: &[&str] = &["idle", "active", "surge", "alert"];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CharacterPackCategory {
    Pets,
    Scifi,
    Anime,
    Monsters,
    Figurines,
    Fantasy,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CharacterPowerMeta {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CharacterArchetypeMeta {
    pub label: String,
    pub subtitle: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub power: Option<CharacterPowerMeta>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CharacterPackPreviewMeta {
    pub preview_image: String,
    #[serde(default)]
    pub swatches: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CharacterAuraLayerSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub back: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub front: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accent: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct KiteCharacterPackManifest {
    pub schema_version: u32,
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
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aura_width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aura_height: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aura_frames: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aura_fps: Option<u32>,
    pub archetypes: BTreeMap<String, CharacterArchetypeMeta>,
    pub sprites: BTreeMap<String, BTreeMap<String, String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auras: Option<BTreeMap<String, BTreeMap<String, CharacterAuraLayerSpec>>>,
    pub preview: CharacterPackPreviewMeta,
}

pub fn is_reserved_character_pack_id(id: &str) -> bool {
    RESERVED_CHARACTER_PACK_IDS.contains(&id)
}

pub fn is_valid_character_pack_id(id: &str) -> bool {
    is_valid_strict_slug(id) && !is_reserved_character_pack_id(id)
}

pub fn validate_hex_rrggbb(label: &str, raw: &str) -> Result<(), String> {
    if raw.len() != 7 || !raw.starts_with('#') || !raw[1..].bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(format!(
            "Character pack color '{label}' ('{raw}') must be a valid #rrggbb hex color."
        ));
    }
    Ok(())
}

pub fn validate_character_swatches(label: &str, swatches: &[String]) -> Result<(), String> {
    if swatches.len() > MAX_CHARACTER_SWATCHES {
        return Err(format!(
            "Character pack '{label}' exceeds maximum swatch count ({MAX_CHARACTER_SWATCHES})."
        ));
    }
    for (idx, swatch) in swatches.iter().enumerate() {
        validate_hex_rrggbb(&format!("{label}[{idx}]"), swatch)?;
    }
    Ok(())
}

fn validate_character_subdir_png_path(
    label: &str,
    raw: &str,
    expected_dir: &str,
    kind_label: &str,
) -> Result<String, String> {
    if raw.is_empty()
        || raw != raw.trim()
        || raw.len() > 96
        || raw.chars().any(char::is_whitespace)
        || raw.contains(['\0', '\r', '\n', '\\', ':'])
        || raw.starts_with('/')
        || raw.contains("..")
        || contains_unsafe_injection(raw)
    {
        return Err(format!(
            "Character pack {kind_label} path '{label}' ('{raw}') is invalid or unsafe."
        ));
    }
    let lower = raw.to_ascii_lowercase();
    if lower.contains("%2e") || lower.contains("%2f") || lower.contains("%5c") {
        return Err(format!(
            "Character pack {kind_label} path '{label}' ('{raw}') contains encoded path traversal."
        ));
    }

    let mut segments = raw.split('/');
    let Some(dir) = segments.next() else {
        return Err(format!("Character pack {kind_label} path '{label}' is empty."));
    };
    let Some(filename) = segments.next() else {
        return Err(format!(
            "Character pack {kind_label} path '{label}' ('{raw}') must be relative under '{expected_dir}/<slug>.png'."
        ));
    };
    if segments.next().is_some() || dir != expected_dir {
        return Err(format!(
            "Character pack {kind_label} path '{label}' ('{raw}') must match '{expected_dir}/<slug>.png'."
        ));
    }

    let Some(stem) = filename.strip_suffix(".png") else {
        return Err(format!(
            "Character pack {kind_label} path '{label}' ('{raw}') must end with '.png'."
        ));
    };
    let stem_bytes = stem.as_bytes();
    if stem_bytes.is_empty()
        || stem_bytes.len() > 64
        || !(stem_bytes[0].is_ascii_lowercase() || stem_bytes[0].is_ascii_digit())
        || !stem_bytes
            .iter()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-' || *b == b'_')
    {
        return Err(format!(
            "Character pack {kind_label} filename '{filename}' in '{label}' must use safe ASCII slug characters ending in '.png'."
        ));
    }

    Ok(raw.to_string())
}

pub fn validate_character_sprite_path(label: &str, raw: &str) -> Result<String, String> {
    validate_character_subdir_png_path(label, raw, "sprites", "sprite")
}

pub fn validate_character_aura_path(label: &str, raw: &str) -> Result<String, String> {
    validate_character_subdir_png_path(label, raw, "auras", "aura")
}

pub fn validate_character_preview_path(label: &str, raw: &str) -> Result<String, String> {
    if raw != raw.trim()
        || raw.contains(['\0', '\r', '\n', '\\', ':', '/'])
        || raw.contains("..")
        || contains_unsafe_injection(raw)
    {
        return Err(format!(
            "Character pack preview path '{label}' ('{raw}') must be 'preview.png' or 'preview.webp'."
        ));
    }
    if raw == "preview.png" || raw == "preview.webp" {
        return Ok(raw.to_string());
    }
    Err(format!(
        "Character pack preview path '{label}' ('{raw}') must be 'preview.png' or 'preview.webp'."
    ))
}

pub fn validate_character_dimensions(
    frame_width: u32,
    frame_height: u32,
    frames: u32,
    fps: u32,
) -> Result<(), String> {
    if !(24..=96).contains(&frame_width) {
        return Err(format!(
            "Character pack frameWidth ({frame_width}) must be between 24 and 96."
        ));
    }
    if !(24..=96).contains(&frame_height) {
        return Err(format!(
            "Character pack frameHeight ({frame_height}) must be between 24 and 96."
        ));
    }
    if !(1..=16).contains(&frames) {
        return Err(format!(
            "Character pack frames ({frames}) must be between 1 and 16."
        ));
    }
    if !(1..=24).contains(&fps) {
        return Err(format!(
            "Character pack fps ({fps}) must be between 1 and 24."
        ));
    }
    Ok(())
}

pub fn validate_optional_special_timing(
    special_frames: Option<u32>,
    special_fps: Option<u32>,
) -> Result<(), String> {
    if let Some(frames) = special_frames {
        if !(1..=16).contains(&frames) {
            return Err(format!(
                "Character pack specialFrames ({frames}) must be between 1 and 16."
            ));
        }
    }
    if let Some(fps) = special_fps {
        if !(1..=24).contains(&fps) {
            return Err(format!(
                "Character pack specialFps ({fps}) must be between 1 and 24."
            ));
        }
    }
    Ok(())
}

pub fn validate_optional_aura_timing(
    aura_width: Option<u32>,
    aura_height: Option<u32>,
    aura_frames: Option<u32>,
    aura_fps: Option<u32>,
) -> Result<(), String> {
    if let Some(width) = aura_width {
        if !(48..=128).contains(&width) {
            return Err(format!(
                "Character pack auraWidth ({width}) must be between 48 and 128."
            ));
        }
    }
    if let Some(height) = aura_height {
        if !(48..=128).contains(&height) {
            return Err(format!(
                "Character pack auraHeight ({height}) must be between 48 and 128."
            ));
        }
    }
    if let Some(frames) = aura_frames {
        if !(1..=16).contains(&frames) {
            return Err(format!(
                "Character pack auraFrames ({frames}) must be between 1 and 16."
            ));
        }
    }
    if let Some(fps) = aura_fps {
        if !(1..=24).contains(&fps) {
            return Err(format!(
                "Character pack auraFps ({fps}) must be between 1 and 24."
            ));
        }
    }
    Ok(())
}

pub fn validate_optional_character_auras(
    auras: Option<&BTreeMap<String, BTreeMap<String, CharacterAuraLayerSpec>>>,
) -> Result<(), String> {
    let Some(auras) = auras else {
        return Ok(());
    };
    for (archetype_key, phases) in auras {
        if !CANONICAL_ARCHETYPES.contains(&archetype_key.as_str()) {
            return Err(format!(
                "Character pack auras contains unknown archetype '{archetype_key}'."
            ));
        }
        for (phase_key, layer) in phases {
            if !CANONICAL_AURA_PHASES.contains(&phase_key.as_str()) {
                return Err(format!(
                    "Character pack auras.{archetype_key} contains unknown phase '{phase_key}'."
                ));
            }
            if layer.back.is_none() && layer.front.is_none() {
                return Err(format!(
                    "Character pack auras.{archetype_key}.{phase_key} must specify at least one of 'back' or 'front'."
                ));
            }
            if let Some(back) = &layer.back {
                validate_character_aura_path(
                    &format!("characterPack.auras.{archetype_key}.{phase_key}.back"),
                    back,
                )?;
            }
            if let Some(front) = &layer.front {
                validate_character_aura_path(
                    &format!("characterPack.auras.{archetype_key}.{phase_key}.front"),
                    front,
                )?;
            }
            if let Some(accent) = &layer.accent {
                validate_hex_rrggbb(
                    &format!("characterPack.auras.{archetype_key}.{phase_key}.accent"),
                    accent,
                )?;
            }
        }
    }
    Ok(())
}

pub fn validate_character_archetypes(
    archetypes: &BTreeMap<String, CharacterArchetypeMeta>,
) -> Result<(), String> {
    for key in archetypes.keys() {
        if !CANONICAL_ARCHETYPES.contains(&key.as_str()) {
            return Err(format!(
                "Character pack contains unknown archetype '{key}'."
            ));
        }
    }
    for &canonical in CANONICAL_ARCHETYPES {
        let meta = archetypes.get(canonical).ok_or_else(|| {
            format!("Character pack archetypes is missing required canonical archetype '{canonical}'.")
        })?;
        validate_safe_text(
            &format!("characterPack.archetypes.{canonical}.label"),
            &meta.label,
            40,
            false,
        )?;
        validate_safe_text(
            &format!("characterPack.archetypes.{canonical}.subtitle"),
            &meta.subtitle,
            80,
            false,
        )?;
        if let Some(power) = &meta.power {
            validate_safe_text(
                &format!("characterPack.archetypes.{canonical}.power.name"),
                &power.name,
                48,
                false,
            )?;
            if let Some(accent) = &power.accent {
                validate_hex_rrggbb(
                    &format!("characterPack.archetypes.{canonical}.power.accent"),
                    accent,
                )?;
            }
        }
    }
    Ok(())
}

pub fn validate_character_manifest(manifest: &KiteCharacterPackManifest) -> Result<(), String> {
    if manifest.schema_version != CHARACTER_PACK_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported character pack schemaVersion {} (expected {CHARACTER_PACK_SCHEMA_VERSION}).",
            manifest.schema_version
        ));
    }

    if !is_valid_character_pack_id(&manifest.id) {
        return Err(format!(
            "Invalid or reserved character pack id '{}'.",
            manifest.id
        ));
    }

    validate_safe_text("characterPack.name", &manifest.name, 64, false)?;
    validate_semver("characterPack.version", &manifest.version)?;
    validate_safe_text("characterPack.description", &manifest.description, 280, false)?;
    validate_safe_text("characterPack.author", &manifest.author, 64, false)?;
    validate_semver("characterPack.minKiteVersion", &manifest.min_kite_version)?;

    if manifest.tags.len() > MAX_CHARACTER_TAGS {
        return Err(format!(
            "Character pack '{}' exceeds maximum tag count ({MAX_CHARACTER_TAGS}).",
            manifest.id
        ));
    }
    for (idx, tag) in manifest.tags.iter().enumerate() {
        validate_safe_text(&format!("characterPack.tags[{idx}]"), tag, 32, false)?;
    }

    validate_character_dimensions(
        manifest.frame_width,
        manifest.frame_height,
        manifest.frames,
        manifest.fps,
    )?;
    validate_optional_special_timing(manifest.special_frames, manifest.special_fps)?;
    validate_optional_aura_timing(
        manifest.aura_width,
        manifest.aura_height,
        manifest.aura_frames,
        manifest.aura_fps,
    )?;

    validate_character_archetypes(&manifest.archetypes)?;

    for archetype_key in manifest.sprites.keys() {
        if !CANONICAL_ARCHETYPES.contains(&archetype_key.as_str()) {
            return Err(format!(
                "Character pack sprites contains unknown archetype '{archetype_key}'."
            ));
        }
    }
    for &archetype in CANONICAL_ARCHETYPES {
        let states = manifest.sprites.get(archetype).ok_or_else(|| {
            format!("Character pack sprites is missing required archetype '{archetype}'.")
        })?;
        for state_key in states.keys() {
            if !CANONICAL_STATES.contains(&state_key.as_str())
                && !OPTIONAL_STATES.contains(&state_key.as_str())
            {
                return Err(format!(
                    "Character pack sprites.{archetype} contains unknown state '{state_key}'."
                ));
            }
        }
        for &state in CANONICAL_STATES {
            let sprite_path = states.get(state).ok_or_else(|| {
                format!(
                    "Character pack sprites.{archetype} is missing required state '{state}'."
                )
            })?;
            validate_character_sprite_path(
                &format!("characterPack.sprites.{archetype}.{state}"),
                sprite_path,
            )?;
        }
        for &state in OPTIONAL_STATES {
            if let Some(sprite_path) = states.get(state) {
                validate_character_sprite_path(
                    &format!("characterPack.sprites.{archetype}.{state}"),
                    sprite_path,
                )?;
            }
        }
    }

    validate_optional_character_auras(manifest.auras.as_ref())?;

    validate_character_preview_path("characterPack.preview.previewImage", &manifest.preview.preview_image)?;
    validate_character_swatches("characterPack.preview.swatches", &manifest.preview.swatches)?;

    Ok(())
}

pub fn parse_and_validate_character_manifest(
    bytes: &[u8],
) -> Result<KiteCharacterPackManifest, String> {
    if bytes.is_empty() {
        return Err("Character pack manifest cannot be empty.".to_string());
    }
    if bytes.len() > MAX_CHARACTER_MANIFEST_BYTES {
        return Err(format!(
            "Character pack manifest exceeds maximum allowed size ({MAX_CHARACTER_MANIFEST_BYTES} bytes)."
        ));
    }
    let raw = std::str::from_utf8(bytes)
        .map_err(|err| format!("Character pack manifest is not valid UTF-8: {err}"))?;
    let manifest: KiteCharacterPackManifest = serde_json::from_str(raw)
        .map_err(|err| format!("Invalid character-pack.json manifest: {err}"))?;
    validate_character_manifest(&manifest)?;
    Ok(manifest)
}
