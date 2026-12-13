//! Safe bounded gallery preview image resolver with WebP/PNG/JPEG magic-byte verification
//! and atomic AppData disk caching.

use crate::catalog::{
    find_bundled_dist_file, http_get_bytes, is_file_url, is_trusted_https_url,
    parse_file_url_to_path, read_local_bounded, HttpFetchError,
};
use crate::character_schema::is_valid_character_pack_id;
use crate::character_store::characters_dir_at;
use crate::mod_store::mods_dir_at;
use crate::schema::{
    contains_unsafe_injection, is_allowed_preview_variant, is_valid_strict_slug,
    validate_relative_raster_asset_path, ALLOWED_PREVIEW_VARIANTS, DEFAULT_TEMPLATE_ID,
};
use crate::store::{
    default_roaming_app_dir, normalize_sha256_hex, sha256_hex, templates_dir_at,
};
use crate::wallpaper_schema::is_valid_wallpaper_id;
use crate::wallpaper_store::wallpapers_dir_at;
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const MAX_PREVIEW_IMAGE_BYTES: usize = 1_572_864;
pub const PREVIEW_IMAGE_HTTP_TIMEOUT_SECS: u64 = 15;
pub const GALLERY_PREVIEW_CACHE_DIR_NAME: &str = "gallery-previews-cache";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryPreviewImageDto {
    pub data_url: String,
    pub mime_type: String,
    pub bytes: usize,
    pub source: String,
    pub variant: String,
}

#[derive(Debug, Clone)]
pub struct PreviewImageRoots {
    pub dist_previews_root: Option<PathBuf>,
    pub templates_root: PathBuf,
    pub mods_root: PathBuf,
    pub characters_root: PathBuf,
    pub wallpapers_root: PathBuf,
    pub cache_root: PathBuf,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PreviewKind {
    Layout,
    Mod,
    Character,
    Wallpaper,
}

impl PreviewKind {
    fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "layout" => Ok(Self::Layout),
            "mod" => Ok(Self::Mod),
            "character" => Ok(Self::Character),
            "wallpaper" => Ok(Self::Wallpaper),
            _ => Err(format!(
                "Invalid gallery preview kind '{raw}' (expected 'layout', 'mod', 'character', or 'wallpaper')."
            )),
        }
    }

    fn dir_name(self) -> &'static str {
        match self {
            Self::Layout => "layouts",
            Self::Mod => "mods",
            Self::Character => "characters",
            Self::Wallpaper => "wallpapers",
        }
    }

    fn uses_primary_fallback(self, variant: &str) -> bool {
        (self == Self::Layout && variant == "thread") || (self == Self::Mod && variant == "right-dock")
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum ValidatedPreviewUrl {
    None,
    RelativeDist(String),
    LocalDistFile(Option<PathBuf>),
    TrustedHttps(String),
}

pub fn gallery_previews_cache_dir_at(app_dir: &Path) -> PathBuf { app_dir.join(GALLERY_PREVIEW_CACHE_DIR_NAME) }
pub fn gallery_previews_cache_dir() -> PathBuf { gallery_previews_cache_dir_at(&default_roaming_app_dir()) }

pub fn detect_preview_image_mime(bytes: &[u8]) -> Result<&'static str, String> {
    if bytes.is_empty() { return Err("Preview image payload is empty.".to_string()); }
    if bytes.len() > MAX_PREVIEW_IMAGE_BYTES {
        return Err(format!("Preview image exceeds maximum allowed size ({MAX_PREVIEW_IMAGE_BYTES} bytes)."));
    }
    if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" { return Ok("image/webp"); }
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") { return Ok("image/png"); }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF { return Ok("image/jpeg"); }
    Err("Preview image failed WebP/PNG/JPEG magic-byte verification.".to_string())
}

pub fn encode_preview_image_dto(
    bytes: &[u8],
    source: &str,
    variant: &str,
) -> Result<GalleryPreviewImageDto, String> {
    let mime_type = detect_preview_image_mime(bytes)?;
    let encoded = BASE64_STANDARD.encode(bytes);
    Ok(GalleryPreviewImageDto {
        data_url: format!("data:{mime_type};base64,{encoded}"),
        mime_type: mime_type.to_string(),
        bytes: bytes.len(),
        source: source.to_string(),
        variant: variant.to_string(),
    })
}

fn validate_preview_id(kind: PreviewKind, id: &str) -> Result<(), String> {
    let valid = !id.is_empty()
        && id.len() <= 64
        && match kind {
            PreviewKind::Layout => id == DEFAULT_TEMPLATE_ID || is_valid_strict_slug(id),
            PreviewKind::Mod => id != DEFAULT_TEMPLATE_ID && is_valid_strict_slug(id),
            PreviewKind::Character => is_valid_character_pack_id(id),
            PreviewKind::Wallpaper => is_valid_wallpaper_id(id),
        };
    if !valid {
        return Err(format!("Invalid gallery preview id '{id}'."));
    }
    Ok(())
}

fn validate_preview_variant(variant: Option<&str>) -> Result<&str, String> {
    let resolved = variant.unwrap_or("default");
    if !is_allowed_preview_variant(resolved) {
        return Err(format!(
            "Invalid gallery preview variant '{resolved}' (allowed: {}).",
            ALLOWED_PREVIEW_VARIANTS.join(", ")
        ));
    }
    Ok(resolved)
}

fn is_supported_preview_ext(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".webp")
        || lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
}

pub(crate) fn resolve_dist_previews_dir_in_exe_dir(exe_dir: &Path) -> Option<PathBuf> {
    for candidate in [
        exe_dir.join("template-packs").join("dist").join("previews"),
        exe_dir
            .join("resources")
            .join("template-packs")
            .join("dist")
            .join("previews"),
        exe_dir
            .join("_up_")
            .join("template-packs")
            .join("dist")
            .join("previews"),
    ] {
        if candidate.is_dir() {
            return fs::canonicalize(candidate).ok();
        }
    }
    None
}

fn resolve_dist_previews_dir(roots: &PreviewImageRoots) -> Option<PathBuf> {
    if let Some(custom) = roots.dist_previews_root.as_ref() {
        return custom.is_dir().then(|| fs::canonicalize(custom).ok()).flatten();
    }
    if let Some(exe_dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)) {
        if let Some(found) = resolve_dist_previews_dir_in_exe_dir(&exe_dir) {
            return Some(found);
        }
    }
    #[cfg(debug_assertions)]
    if let Some(repo_root) = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .and_then(|p| p.parent())
    {
        let candidate = repo_root.join("template-packs/dist/previews");
        if candidate.is_dir() { return fs::canonicalize(candidate).ok(); }
    }
    None
}

fn validate_preview_url(
    raw: Option<&str>,
    roots: &PreviewImageRoots,
) -> Result<ValidatedPreviewUrl, String> {
    let Some(trimmed) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(ValidatedPreviewUrl::None);
    };
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.len() > 512
        || trimmed.chars().any(char::is_whitespace)
        || contains_unsafe_injection(trimmed)
        || lower.contains("%2e")
        || lower.contains("%2f")
        || lower.contains("%5c")
    {
        return Err("Invalid previewUrl: contains unsafe characters or traversal tokens.".to_string());
    }
    if lower.starts_with("https://") {
        if !is_trusted_https_url(trimmed) {
            return Err(format!("Untrusted previewUrl origin '{trimmed}'."));
        }
        return Ok(ValidatedPreviewUrl::TrustedHttps(trimmed.to_string()));
    }
    if is_file_url(trimmed) {
        let local_path = parse_file_url_to_path(trimmed)?;
        let file_name = local_path.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if !is_supported_preview_ext(file_name) {
            return Err("file:// previewUrl must reference a .webp, .png, .jpg, or .jpeg file.".to_string());
        }
        let canonical_dist = resolve_dist_previews_dir(roots).ok_or_else(|| {
            "file:// previewUrl rejected: bundled dist previews directory not found.".to_string()
        })?;
        if local_path.exists() {
            let target = fs::canonicalize(&local_path)
                .map_err(|err| format!("Failed resolving file:// previewUrl: {err}"))?;
            if !target.starts_with(&canonical_dist) {
                return Err("file:// previewUrl escapes bundled dist/previews boundary.".to_string());
            }
            return Ok(ValidatedPreviewUrl::LocalDistFile(Some(target)));
        }
        if let Some(parent) = local_path.parent().filter(|p| p.exists()) {
            let canonical_parent = fs::canonicalize(parent)
                .map_err(|err| format!("Failed resolving file:// previewUrl parent: {err}"))?;
            if canonical_parent.starts_with(&canonical_dist) {
                return Ok(ValidatedPreviewUrl::LocalDistFile(None));
            }
        }
        return Err("file:// previewUrl escapes bundled dist/previews boundary.".to_string());
    }
    if lower.contains("://")
        || lower.starts_with("javascript:")
        || lower.starts_with("data:")
        || lower.starts_with("vbscript:")
        || trimmed.contains(':')
    {
        return Err(format!("Disallowed previewUrl scheme '{trimmed}'."));
    }

    let clean_rel = validate_relative_raster_asset_path("previewUrl", trimmed)?;
    if !clean_rel.starts_with("previews/") || !is_supported_preview_ext(&clean_rel) {
        return Err(format!(
            "Relative previewUrl '{clean_rel}' must live under 'previews/' and end in .webp, .png, .jpg, or .jpeg."
        ));
    }
    Ok(ValidatedPreviewUrl::RelativeDist(clean_rel))
}

fn candidate_dist_filenames(kind: PreviewKind, id: &str, variant: &str) -> Vec<String> {
    if variant == "default" {
        return vec![
            format!("{id}.webp"),
            format!("{id}.png"),
            format!("{id}.jpg"),
            format!("{id}.jpeg"),
        ];
    }
    let mut out = vec![
        format!("{id}--{variant}.webp"),
        format!("{id}--{variant}.png"),
        format!("{id}--{variant}.jpg"),
        format!("{id}--{variant}.jpeg"),
    ];
    if kind.uses_primary_fallback(variant) {
        out.push(format!("{id}.webp"));
        out.push(format!("{id}.png"));
        out.push(format!("{id}.jpg"));
        out.push(format!("{id}.jpeg"));
    }
    out
}

fn candidate_pack_rel_paths(kind: PreviewKind, variant: &str) -> Vec<String> {
    let base = [
        "preview.webp",
        "preview.png",
        "preview.jpg",
        "preview.jpeg",
        "assets/preview.webp",
        "assets/preview.png",
        "assets/preview.jpg",
        "assets/preview.jpeg",
    ];
    if variant == "default" {
        return base.into_iter().map(str::to_string).collect();
    }
    let mut out = vec![
        format!("preview--{variant}.webp"),
        format!("preview--{variant}.png"),
        format!("preview--{variant}.jpg"),
        format!("preview--{variant}.jpeg"),
        format!("assets/preview--{variant}.webp"),
        format!("assets/preview--{variant}.png"),
        format!("assets/preview--{variant}.jpg"),
        format!("assets/preview--{variant}.jpeg"),
    ];
    if kind.uses_primary_fallback(variant) {
        out.extend(base.into_iter().map(str::to_string));
    }
    out
}

fn resolve_dist_file(roots: &PreviewImageRoots, rel_under_dist: &str) -> Option<PathBuf> {
    if let Some(custom_root) = roots.dist_previews_root.as_ref() {
        let stripped = rel_under_dist.strip_prefix("previews/").unwrap_or(rel_under_dist);
        let candidate = custom_root.join(stripped);
        return candidate.is_file().then_some(candidate);
    }
    find_bundled_dist_file(rel_under_dist)
}

fn read_local_preview(path: &Path, source: &str, variant: &str) -> Result<GalleryPreviewImageDto, String> {
    let bytes = read_local_bounded(path, MAX_PREVIEW_IMAGE_BYTES, "Gallery preview image")?;
    encode_preview_image_dto(&bytes, source, variant)
}

fn write_cache_atomically(dest: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = dest.parent().ok_or_else(|| "Preview cache path missing parent dir.".to_string())?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Failed creating preview cache dir {}: {err}", parent.display()))?;
    let tmp = parent.join(format!(".preview-{}.tmp", Uuid::new_v4().simple()));
    fs::write(&tmp, bytes).map_err(|err| format!("Failed writing temp preview cache file: {err}"))?;
    if let Err(err) = fs::rename(&tmp, dest) {
        if dest.exists() {
            let _ = fs::remove_file(dest);
            if let Err(retry_err) = fs::rename(&tmp, dest) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("Failed committing preview cache file: {retry_err}"));
            }
        } else {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Failed committing preview cache file: {err}"));
        }
    }
    Ok(())
}

pub fn read_gallery_preview_image_at_with_fetcher<F>(
    roots: &PreviewImageRoots,
    kind: &str,
    id: &str,
    variant: Option<&str>,
    preview_url: Option<&str>,
    expected_sha256: Option<&str>,
    fetcher: F,
) -> Result<Option<GalleryPreviewImageDto>, String>
where
    F: FnOnce(&str, u64, usize) -> Result<Vec<u8>, HttpFetchError>,
{
    let parsed_kind = PreviewKind::parse(kind)?;
    validate_preview_id(parsed_kind, id)?;
    let resolved_variant = validate_preview_variant(variant)?;
    let validated_url = validate_preview_url(preview_url, roots)?;
    let expected_sha256 = expected_sha256
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(normalize_sha256_hex)
        .transpose()?;

    let dir = parsed_kind.dir_name();
    let dist_candidates = candidate_dist_filenames(parsed_kind, id, resolved_variant);

    // 1. Local bundled/dev catalog dist
    for file in &dist_candidates {
        if let Some(found) = resolve_dist_file(roots, &format!("previews/{dir}/{file}")) {
            return read_local_preview(&found, "local-dist", resolved_variant).map(Some);
        }
    }
    if let ValidatedPreviewUrl::RelativeDist(ref rel) = validated_url {
        if let Some(found) = resolve_dist_file(roots, rel) {
            return read_local_preview(&found, "local-dist", resolved_variant).map(Some);
        }
    } else if let ValidatedPreviewUrl::LocalDistFile(Some(ref path)) = validated_url {
        return read_local_preview(path, "local-dist", resolved_variant).map(Some);
    }

    // 2. Installed or sideloaded pack directory
    if !(parsed_kind == PreviewKind::Layout && id == DEFAULT_TEMPLATE_ID) {
        let pack_dir = match parsed_kind {
            PreviewKind::Layout => roots.templates_root.join(id),
            PreviewKind::Mod => roots.mods_root.join(id),
            PreviewKind::Character => roots.characters_root.join(id),
            PreviewKind::Wallpaper => roots.wallpapers_root.join(id),
        };
        if let Some(canon_root) = pack_dir.is_dir().then(|| fs::canonicalize(&pack_dir).ok()).flatten() {
            for rel in candidate_pack_rel_paths(parsed_kind, resolved_variant) {
                let candidate = pack_dir.join(&rel);
                if candidate.exists() {
                    let target = fs::canonicalize(&candidate)
                        .map_err(|err| format!("Failed resolving pack preview '{rel}': {err}"))?;
                    if !target.starts_with(&canon_root) {
                        return Err(format!("Installed pack preview '{rel}' escapes pack directory."));
                    }
                    return read_local_preview(&target, "installed-pack", resolved_variant).map(Some);
                }
            }
        }
    }

    // 3. Atomic AppData disk cache
    let item_cache_dir = roots.cache_root.join(dir).join(id);
    if item_cache_dir.is_dir() {
        for file in &dist_candidates {
            let cached = item_cache_dir.join(file);
            if cached.is_file() {
                if let Some(ref expected) = expected_sha256 {
                    let bytes = read_local_bounded(
                        &cached,
                        MAX_PREVIEW_IMAGE_BYTES,
                        "Gallery preview image",
                    )?;
                    if sha256_hex(&bytes) == *expected {
                        return encode_preview_image_dto(&bytes, "cache", resolved_variant)
                            .map(Some);
                    }
                    // Stale disk cache entry does not match expected SHA-256: remove and fall through to remote fetch.
                    let _ = fs::remove_file(&cached);
                } else {
                    return read_local_preview(&cached, "cache", resolved_variant).map(Some);
                }
            }
        }
    }

    // 4. Optional trusted HTTPS fetch -> verify magic bytes -> atomic disk cache
    if let ValidatedPreviewUrl::TrustedHttps(url) = validated_url {
        match fetcher(&url, PREVIEW_IMAGE_HTTP_TIMEOUT_SECS, MAX_PREVIEW_IMAGE_BYTES) {
            Ok(bytes) => {
                let dto = encode_preview_image_dto(&bytes, "remote", resolved_variant)?;
                let ext = match dto.mime_type.as_str() {
                    "image/png" => "png",
                    "image/jpeg" => "jpg",
                    _ => "webp",
                };
                let filename = if resolved_variant == "default" {
                    format!("{id}.{ext}")
                } else {
                    format!("{id}--{resolved_variant}.{ext}")
                };
                let _ = write_cache_atomically(&item_cache_dir.join(filename), &bytes);
                return Ok(Some(dto));
            }
            Err(HttpFetchError::PayloadLimit(msg)) => return Err(msg),
            Err(HttpFetchError::Transport(_) | HttpFetchError::HttpStatus(_)) => return Ok(None),
        }
    }

    Ok(None)
}

pub fn read_gallery_preview_image_at(
    roots: &PreviewImageRoots,
    kind: &str,
    id: &str,
    variant: Option<&str>,
    preview_url: Option<&str>,
    expected_sha256: Option<&str>,
) -> Result<Option<GalleryPreviewImageDto>, String> {
    read_gallery_preview_image_at_with_fetcher(
        roots,
        kind,
        id,
        variant,
        preview_url,
        expected_sha256,
        http_get_bytes,
    )
}

pub fn read_gallery_preview_image_in(
    roaming_root: &Path,
    kind: &str,
    id: &str,
    variant: Option<&str>,
    preview_url: Option<&str>,
    expected_sha256: Option<&str>,
) -> Result<Option<GalleryPreviewImageDto>, String> {
    let roots = PreviewImageRoots {
        dist_previews_root: None,
        templates_root: templates_dir_at(roaming_root),
        mods_root: mods_dir_at(roaming_root),
        characters_root: characters_dir_at(roaming_root),
        wallpapers_root: wallpapers_dir_at(roaming_root),
        cache_root: gallery_previews_cache_dir_at(roaming_root),
    };
    read_gallery_preview_image_at(&roots, kind, id, variant, preview_url, expected_sha256)
}

pub fn read_gallery_preview_image_sync(
    kind: &str,
    id: &str,
    variant: Option<&str>,
    preview_url: Option<&str>,
    expected_sha256: Option<&str>,
) -> Result<Option<GalleryPreviewImageDto>, String> {
    read_gallery_preview_image_in(
        &default_roaming_app_dir(),
        kind,
        id,
        variant,
        preview_url,
        expected_sha256,
    )
}
