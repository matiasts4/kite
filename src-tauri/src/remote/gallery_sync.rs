//! Additive `kite-remote/v3` handlers for bidirectional appearance synchronization,
//! on-demand Marketplace (Characters + Wallpapers) catalog RPCs, and path-jailed
//! authenticated HTTP preview/asset streaming for mobile clients.

use crate::remote::rpc::{blocking, RpcError};
use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};

const THEME_CUSTOMIZATIONS_APP_STATE_KEY: &str = "themeCustomizations";
const REMOTE_APPEARANCE_EXTRAS_APP_STATE_KEY: &str = "remoteAppearanceExtras";

const MAX_WALLPAPER_HTTP_BYTES: u64 = 16 * 1024 * 1024;
const MAX_SPRITE_HTTP_BYTES: u64 = 4 * 1024 * 1024;

fn is_safe_slug(raw: &str) -> bool {
    let s = raw.trim();
    if s.is_empty() || s.len() > 64 {
        return false;
    }
    let mut chars = s.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

fn normalize_appearance_mode(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "dark" => Ok("dark"),
        "light" => Ok("light"),
        "system" => Ok("system"),
        _ => Err(format!(
            "Unsupported appearanceMode '{raw}'. Expected 'dark', 'light', or 'system'."
        )),
    }
}

fn normalize_pixelfx_budget(raw: &str) -> Result<&'static str, String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "balanced" => Ok("balanced"),
        "eco" => Ok("eco"),
        "off" | "reduced" | "none" => Ok("off"),
        _ => Err(format!(
            "Unsupported pixelFxBudget '{raw}'. Expected 'balanced', 'eco', or 'off'."
        )),
    }
}

fn read_json_app_state(key: &str) -> Map<String, Value> {
    crate::persist::app_state_get(key)
        .as_deref()
        .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
        .and_then(|v| v.as_object().cloned())
        .unwrap_or_default()
}

/// Returns the portable normalized appearance snapshot shared between Desktop and Mobile.
pub fn current_appearance_snapshot() -> Value {
    let theme = read_json_app_state(THEME_CUSTOMIZATIONS_APP_STATE_KEY);
    let extras = read_json_app_state(REMOTE_APPEARANCE_EXTRAS_APP_STATE_KEY);

    let appearance_mode = theme
        .get("appearanceMode")
        .and_then(Value::as_str)
        .and_then(|v| normalize_appearance_mode(v).ok())
        .unwrap_or("dark");
    let dark_theme_id = theme
        .get("darkThemeId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_slug(s))
        .unwrap_or("kite-dark");
    let light_theme_id = theme
        .get("lightThemeId")
        .and_then(Value::as_str)
        .filter(|s| is_safe_slug(s))
        .unwrap_or("kite-light");
    let raw_wallpaper = theme
        .get("backdrop")
        .and_then(Value::as_object)
        .and_then(|b| b.get("preset"))
        .and_then(Value::as_str)
        .unwrap_or("none");
    let wallpaper_id = if raw_wallpaper == "theme-default" || raw_wallpaper == "none" {
        "none"
    } else if is_safe_slug(raw_wallpaper) {
        raw_wallpaper
    } else {
        "none"
    };
    let translucent_glass = theme
        .get("surface")
        .and_then(Value::as_object)
        .and_then(|s| s.get("translucent"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let pixel_preset = extras
        .get("pixelPreset")
        .and_then(Value::as_str)
        .filter(|s| is_safe_slug(s))
        .unwrap_or("pack");
    let pixel_fx_budget = extras
        .get("pixelFxBudget")
        .and_then(Value::as_str)
        .and_then(|v| normalize_pixelfx_budget(v).ok())
        .unwrap_or("balanced");

    json!({
        "appearanceMode": appearance_mode,
        "darkThemeId": dark_theme_id,
        "lightThemeId": light_theme_id,
        "wallpaperId": wallpaper_id,
        "translucentGlass": translucent_glass,
        "pixelPreset": pixel_preset,
        "pixelFxBudget": pixel_fx_budget,
    })
}

/// Validates and merges a remote appearance patch into Desktop persisted app_state.
pub fn apply_remote_appearance_patch(params: &Value) -> Result<Value, String> {
    let Some(obj) = params.as_object() else {
        return Err("Appearance parameters must be a JSON object.".to_string());
    };

    let mut theme = read_json_app_state(THEME_CUSTOMIZATIONS_APP_STATE_KEY);
    let mut extras = read_json_app_state(REMOTE_APPEARANCE_EXTRAS_APP_STATE_KEY);
    let mut theme_dirty = false;
    let mut extras_dirty = false;

    if let Some(raw_mode) = obj.get("appearanceMode").and_then(Value::as_str) {
        let mode = normalize_appearance_mode(raw_mode)?;
        theme.insert("appearanceMode".to_string(), Value::String(mode.to_string()));
        theme_dirty = true;
    }
    if let Some(raw_dark) = obj.get("darkThemeId").and_then(Value::as_str) {
        let trimmed = raw_dark.trim();
        if !is_safe_slug(trimmed) {
            return Err("Invalid darkThemeId.".to_string());
        }
        theme.insert("darkThemeId".to_string(), Value::String(trimmed.to_string()));
        theme_dirty = true;
    }
    if let Some(raw_light) = obj.get("lightThemeId").and_then(Value::as_str) {
        let trimmed = raw_light.trim();
        if !is_safe_slug(trimmed) {
            return Err("Invalid lightThemeId.".to_string());
        }
        theme.insert("lightThemeId".to_string(), Value::String(trimmed.to_string()));
        theme_dirty = true;
    }
    if let Some(raw_wallpaper) = obj.get("wallpaperId").and_then(Value::as_str) {
        let trimmed = raw_wallpaper.trim();
        let next_preset = if trimmed.is_empty() || trimmed == "none" || trimmed == "theme-default" {
            "none".to_string()
        } else if is_safe_slug(trimmed) {
            trimmed.to_string()
        } else {
            return Err("Invalid wallpaperId.".to_string());
        };
        let backdrop = theme
            .entry("backdrop".to_string())
            .or_insert_with(|| json!({}));
        if !backdrop.is_object() {
            *backdrop = json!({});
        }
        if let Some(bmap) = backdrop.as_object_mut() {
            bmap.insert("preset".to_string(), Value::String(next_preset));
        }
        theme_dirty = true;
    }
    if let Some(translucent) = obj.get("translucentGlass").and_then(Value::as_bool) {
        let surface = theme
            .entry("surface".to_string())
            .or_insert_with(|| json!({}));
        if !surface.is_object() {
            *surface = json!({});
        }
        if let Some(smap) = surface.as_object_mut() {
            smap.insert("translucent".to_string(), Value::Bool(translucent));
        }
        theme_dirty = true;
    }
    if let Some(raw_preset) = obj.get("pixelPreset").and_then(Value::as_str) {
        let trimmed = raw_preset.trim().to_ascii_lowercase();
        let normalized = if trimmed == "arcade" {
            "kittens".to_string()
        } else {
            trimmed
        };
        if !is_safe_slug(&normalized) {
            return Err("Invalid pixelPreset.".to_string());
        }
        extras.insert("pixelPreset".to_string(), Value::String(normalized));
        extras_dirty = true;
    }
    if let Some(raw_budget) = obj.get("pixelFxBudget").and_then(Value::as_str) {
        let budget = normalize_pixelfx_budget(raw_budget)?;
        extras.insert("pixelFxBudget".to_string(), Value::String(budget.to_string()));
        extras_dirty = true;
    }

    if theme_dirty {
        if !theme.contains_key("schemaVersion") {
            theme.insert("schemaVersion".to_string(), json!(1));
        }
        if let Ok(serialized) = serde_json::to_string(&Value::Object(theme)) {
            crate::persist::app_state_set(THEME_CUSTOMIZATIONS_APP_STATE_KEY, &serialized);
        }
    }
    if extras_dirty {
        if let Ok(serialized) = serde_json::to_string(&Value::Object(extras)) {
            crate::persist::app_state_set(REMOTE_APPEARANCE_EXTRAS_APP_STATE_KEY, &serialized);
        }
    }

    Ok(current_appearance_snapshot())
}

/// Broadcasts Desktop appearance changes to connected mobile clients.
pub fn publish_desktop_appearance_changed() {
    let appearance = current_appearance_snapshot();
    crate::remote::publish_remote_event(
        "system.appearance_changed",
        json!({ "appearance": appearance, "source": "desktop" }),
    );
}

fn builtin_character_packs_json() -> Value {
    json!([
        {
            "id": "pack",
            "name": "The Pack",
            "description": "Sculpted 7-breed 48x48 canine guardians with 8-frame PixelFX animations.",
            "category": "builtin",
            "builtIn": true,
            "installed": true,
            "frameWidth": 48,
            "frameHeight": 48,
            "frames": 8,
            "fps": 8,
            "swatches": ["#2dd4bf", "#38bdf8", "#f59e0b", "#60a5fa"],
            "archetypes": {
                "coordinator": { "label": "Argos Lead" },
                "alpha": { "label": "Timber Wolf" },
                "tracker": { "label": "Silver Sighthound" },
                "hunter": { "label": "Doberman" },
                "sentinel": { "label": "Belgian Shepherd" },
                "arctic": { "label": "Arctic Wolf" },
                "watcher": { "label": "Moonlit Wolf" }
            },
            "previewPath": "/api/v1/marketplace/characters/preview?id=pack",
            "spriteBasePath": "/api/v1/marketplace/characters/sprite?id=pack"
        },
        {
            "id": "prowl",
            "name": "Pack · Side Prowl",
            "description": "Wide 64x48 side-profile quadruped wolves with rotary gallop and alert stances.",
            "category": "builtin",
            "builtIn": true,
            "installed": true,
            "frameWidth": 64,
            "frameHeight": 48,
            "frames": 8,
            "fps": 8,
            "swatches": ["#38bdf8", "#818cf8", "#34d399", "#fb7185"],
            "archetypes": {
                "coordinator": { "label": "Argos Prowler" },
                "alpha": { "label": "Timber Stride" },
                "tracker": { "label": "Sighthound" },
                "hunter": { "label": "Doberman" },
                "sentinel": { "label": "Shepherd" },
                "arctic": { "label": "Arctic" },
                "watcher": { "label": "Night Wolf" }
            },
            "previewPath": "/api/v1/marketplace/characters/preview?id=prowl",
            "spriteBasePath": "/api/v1/marketplace/characters/sprite?id=prowl"
        }
    ])
}

pub async fn handle_marketplace_rpc(method: &str, params: Value) -> Result<Value, RpcError> {
    match method {
        "marketplace.characters.catalog" => {
            let catalog_url = params
                .get("catalogUrl")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            blocking(move || {
                let catalog = crate::template_catalog::character_catalog::fetch_character_catalog(
                    catalog_url.as_deref(),
                )
                .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::character_store::list_installed_character_packs()
                        .unwrap_or_default();
                Ok(json!({
                    "builtIn": builtin_character_packs_json(),
                    "catalog": catalog,
                    "installed": installed,
                    "previewEndpoint": "/api/v1/marketplace/characters/preview",
                    "spriteEndpoint": "/api/v1/marketplace/characters/sprite",
                }))
            })
            .await?
        }
        "marketplace.characters.install" => {
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| RpcError::invalid_params("id is required."))?;
            let catalog_url = params
                .get("catalogUrl")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            blocking(move || {
                let pack =
                    crate::template_catalog::character_catalog::install_character_pack_from_catalog(
                        &id,
                        catalog_url.as_deref(),
                    )
                    .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::character_store::list_installed_character_packs()
                        .unwrap_or_default();
                Ok(json!({
                    "ok": true,
                    "pack": pack,
                    "installed": installed,
                }))
            })
            .await?
        }
        "marketplace.characters.uninstall" => {
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| RpcError::invalid_params("id is required."))?;
            let active_pack = current_appearance_snapshot()
                .get("pixelPreset")
                .and_then(Value::as_str)
                .unwrap_or("pack")
                .to_string();
            blocking(move || {
                let result = crate::template_catalog::character_store::uninstall_character_pack(
                    &id,
                    &active_pack,
                )
                .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::character_store::list_installed_character_packs()
                        .unwrap_or_default();
                Ok(json!({
                    "ok": true,
                    "result": result,
                    "installed": installed,
                }))
            })
            .await?
        }
        "marketplace.wallpapers.catalog" => {
            let catalog_url = params
                .get("catalogUrl")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            blocking(move || {
                let catalog = crate::template_catalog::wallpaper_catalog::fetch_wallpaper_catalog(
                    catalog_url.as_deref(),
                )
                .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::wallpaper_store::list_installed_wallpapers()
                        .unwrap_or_default();
                Ok(json!({
                    "catalog": catalog,
                    "installed": installed,
                    "previewEndpoint": "/api/v1/marketplace/wallpapers/preview",
                    "assetEndpoint": "/api/v1/marketplace/wallpapers/asset",
                }))
            })
            .await?
        }
        "marketplace.wallpapers.install" => {
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| RpcError::invalid_params("id is required."))?;
            let catalog_url = params
                .get("catalogUrl")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            blocking(move || {
                let wallpaper =
                    crate::template_catalog::wallpaper_catalog::install_wallpaper_from_catalog(
                        &id,
                        catalog_url.as_deref(),
                    )
                    .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::wallpaper_store::list_installed_wallpapers()
                        .unwrap_or_default();
                Ok(json!({
                    "ok": true,
                    "wallpaper": wallpaper,
                    "installed": installed,
                }))
            })
            .await?
        }
        "marketplace.wallpapers.uninstall" => {
            let id = params
                .get("id")
                .and_then(Value::as_str)
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .ok_or_else(|| RpcError::invalid_params("id is required."))?;
            let active_backdrop = current_appearance_snapshot()
                .get("wallpaperId")
                .and_then(Value::as_str)
                .unwrap_or("none")
                .to_string();
            blocking(move || {
                let result = crate::template_catalog::wallpaper_store::uninstall_wallpaper_pack(
                    &id,
                    &active_backdrop,
                )
                .map_err(|e| RpcError::new("marketplace_error", e))?;
                let installed =
                    crate::template_catalog::wallpaper_store::list_installed_wallpapers()
                        .unwrap_or_default();
                Ok(json!({
                    "ok": true,
                    "result": result,
                    "installed": installed,
                }))
            })
            .await?
        }
        _ => Err(RpcError::new(
            "method_not_found",
            format!("Unknown marketplace method '{method}'."),
        )),
    }
}

fn is_safe_sprite_filename(name: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.len() > 80 {
        return false;
    }
    if trimmed.contains('/') || trimmed.contains('\\') || trimmed.contains("..") || trimmed.contains('\0') {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if !(lower.ends_with(".png") || lower.ends_with(".webp")) {
        return false;
    }
    trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.')
}

fn detect_raster_mime(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && &bytes[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if bytes.len() >= 3 && bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF {
        return Some("image/jpeg");
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

fn decode_preview_data_url(data_url: &str) -> Option<(Vec<u8>, &'static str)> {
    let rest = data_url.strip_prefix("data:")?;
    let (meta, b64) = rest.split_once(";base64,")?;
    let bytes = BASE64_STANDARD.decode(b64.trim()).ok()?;
    let detected = detect_raster_mime(&bytes)?;
    let _ = meta;
    Some((bytes, detected))
}

fn candidate_pixelfx_builtin_dirs(subdir: &str) -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        dirs.push(cwd.join("public").join("assets").join("pixelfx").join(subdir));
        dirs.push(cwd.join("dist").join("assets").join("pixelfx").join(subdir));
        if let Some(parent) = cwd.parent() {
            dirs.push(parent.join("public").join("assets").join("pixelfx").join(subdir));
            dirs.push(parent.join("dist").join("assets").join("pixelfx").join(subdir));
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            dirs.push(exe_dir.join("public").join("assets").join("pixelfx").join(subdir));
            dirs.push(exe_dir.join("dist").join("assets").join("pixelfx").join(subdir));
            dirs.push(exe_dir.join("resources").join("assets").join("pixelfx").join(subdir));
        }
    }
    dirs
}

fn read_jailed_file_bytes(root: &Path, filename: &str, max_bytes: u64) -> Option<(Vec<u8>, &'static str)> {
    let canon_root = fs::canonicalize(root).ok()?;
    let candidate = canon_root.join(filename);
    let canon_file = fs::canonicalize(&candidate).ok()?;
    if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
        return None;
    }
    let meta = fs::metadata(&canon_file).ok()?;
    if meta.len() > max_bytes {
        return None;
    }
    let bytes = fs::read(&canon_file).ok()?;
    let mime = detect_raster_mime(&bytes)?;
    Some((bytes, mime))
}

pub fn resolve_wallpaper_preview_bytes(id: &str) -> Result<(Vec<u8>, &'static str), (u16, String)> {
    let trimmed = id.trim();
    if !kite_templates::wallpaper_schema::is_valid_wallpaper_id(trimmed) {
        return Err((400, "Invalid wallpaper id.".to_string()));
    }
    match crate::template_catalog::preview_images::read_gallery_preview_image_sync(
        "wallpaper",
        trimmed,
        None,
        None,
        None,
    ) {
        Ok(Some(dto)) => decode_preview_data_url(&dto.data_url)
            .ok_or_else(|| (500, "Failed decoding wallpaper preview image.".to_string())),
        Ok(None) => Err((404, "Wallpaper preview not found.".to_string())),
        Err(err) => Err((400, err)),
    }
}

pub fn resolve_wallpaper_asset_bytes(
    id: &str,
    rel_file: Option<&str>,
) -> Result<(Vec<u8>, &'static str), (u16, String)> {
    let trimmed = id.trim();
    if !kite_templates::wallpaper_schema::is_valid_wallpaper_id(trimmed) {
        return Err((400, "Invalid wallpaper id.".to_string()));
    }

    let target_file = if let Some(explicit) = rel_file.map(str::trim).filter(|s| !s.is_empty()) {
        explicit.to_string()
    } else {
        let installed = crate::template_catalog::wallpaper_store::list_installed_wallpapers()
            .map_err(|e| (500, e))?;
        installed
            .into_iter()
            .find(|w| w.id == trimmed)
            .map(|w| w.image)
            .ok_or_else(|| (404, format!("Wallpaper '{trimmed}' is not installed.")))?
    };

    let path = crate::template_catalog::wallpaper_store::resolve_wallpaper_asset_path(
        trimmed,
        &target_file,
    )
    .map_err(|e| {
        let lower = e.to_ascii_lowercase();
        let status = if lower.contains("not found") || lower.contains("not installed") {
            404
        } else {
            400
        };
        (status, e)
    })?;

    let meta = fs::metadata(&path).map_err(|_| (404, "Wallpaper asset not found.".to_string()))?;
    if meta.len() > MAX_WALLPAPER_HTTP_BYTES {
        return Err((413, "Wallpaper exceeds 16 MiB transfer cap.".to_string()));
    }
    let bytes = fs::read(&path).map_err(|_| (404, "Wallpaper asset not found.".to_string()))?;
    let mime = crate::template_catalog::wallpaper_store::detect_wallpaper_image_mime(&bytes)
        .map_err(|e| (403, e))?;
    Ok((bytes, mime))
}

pub fn resolve_character_preview_bytes(id: &str) -> Result<(Vec<u8>, &'static str), (u16, String)> {
    let trimmed = id.trim();
    if trimmed == "pack" || trimmed == "prowl" {
        return resolve_character_sprite_bytes(trimmed, "coordinator-working.png");
    }
    if !kite_templates::character_schema::is_valid_character_pack_id(trimmed) {
        return Err((400, "Invalid character pack id.".to_string()));
    }
    match crate::template_catalog::preview_images::read_gallery_preview_image_sync(
        "character",
        trimmed,
        None,
        None,
        None,
    ) {
        Ok(Some(dto)) => decode_preview_data_url(&dto.data_url)
            .ok_or_else(|| (500, "Failed decoding character pack preview.".to_string())),
        Ok(None) => Err((404, "Character pack preview not found.".to_string())),
        Err(err) => Err((400, err)),
    }
}

pub fn resolve_character_sprite_bytes(
    id: &str,
    rel_file: &str,
) -> Result<(Vec<u8>, &'static str), (u16, String)> {
    let trimmed_id = id.trim();
    let trimmed_file = rel_file.trim();
    if trimmed_file.is_empty() {
        return Err((400, "file query parameter is required.".to_string()));
    }

    if trimmed_id == "pack" || trimmed_id == "prowl" {
        let filename = trimmed_file.strip_prefix("sprites/").unwrap_or(trimmed_file);
        if !is_safe_sprite_filename(filename) {
            return Err((400, "Invalid built-in sprite filename.".to_string()));
        }
        let subdir = if trimmed_id == "prowl" { "prowl" } else { "chars" };
        for dir in candidate_pixelfx_builtin_dirs(subdir) {
            if let Some(found) = read_jailed_file_bytes(&dir, filename, MAX_SPRITE_HTTP_BYTES) {
                return Ok(found);
            }
        }
        return Err((404, format!("Built-in sprite '{trimmed_id}/{filename}' not found.")));
    }

    if !kite_templates::character_schema::is_valid_character_pack_id(trimmed_id) {
        return Err((400, "Invalid character pack id.".to_string()));
    }

    let normalized_rel = if trimmed_file.starts_with("sprites/") {
        trimmed_file.to_string()
    } else if is_safe_sprite_filename(trimmed_file) {
        format!("sprites/{trimmed_file}")
    } else {
        return Err((400, "Invalid sprite file path.".to_string()));
    };

    let path = crate::template_catalog::character_store::resolve_character_pack_sprite_path(
        trimmed_id,
        &normalized_rel,
    )
    .map_err(|e| {
        let lower = e.to_ascii_lowercase();
        let status = if lower.contains("not found") || lower.contains("not installed") {
            404
        } else {
            400
        };
        (status, e)
    })?;

    let meta = fs::metadata(&path).map_err(|_| (404, "Sprite asset not found.".to_string()))?;
    if meta.len() > MAX_SPRITE_HTTP_BYTES {
        return Err((413, "Sprite exceeds 4 MiB transfer cap.".to_string()));
    }
    let bytes = fs::read(&path).map_err(|_| (404, "Sprite asset not found.".to_string()))?;
    let mime = detect_raster_mime(&bytes)
        .filter(|m| *m == "image/png" || *m == "image/webp")
        .ok_or_else(|| (403, "Disallowed sprite media type.".to_string()))?;
    Ok((bytes, mime))
}
