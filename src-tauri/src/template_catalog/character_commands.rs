//! Tauri IPC commands and `kite-char-pack` URI scheme handler for Kite's
//! downloadable Character Packs Marketplace and lazy local pack store.

use crate::template_catalog::character_catalog::{
    fetch_character_catalog, install_character_pack_from_catalog, CharacterCatalogFetchResult,
};
use crate::template_catalog::character_store::{
    characters_dir, list_installed_character_packs as list_installed_character_packs_sync,
    read_installed_character_pack as read_installed_character_pack_sync,
    resolve_character_pack_sprite_path as resolve_character_pack_sprite_path_sync,
    sideload_local_character_pack as sideload_local_character_pack_sync,
    uninstall_character_pack as uninstall_character_pack_sync, InstalledCharacterPackDto,
    InstalledCharacterPackManifestDto, UninstallCharacterPackResultDto,
};
use std::fs;
use tauri::http::{header, Method, Request, Response, StatusCode};

#[tauri::command]
pub async fn list_character_pack_catalog(
    catalog_url: Option<String>,
) -> Result<CharacterCatalogFetchResult, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_character_catalog(catalog_url.as_deref()))
        .await
        .map_err(|e| format!("list_character_pack_catalog task failed: {e}"))?
}

#[tauri::command]
pub async fn list_installed_character_packs() -> Result<Vec<InstalledCharacterPackDto>, String> {
    tauri::async_runtime::spawn_blocking(list_installed_character_packs_sync)
        .await
        .map_err(|e| format!("list_installed_character_packs task failed: {e}"))?
}

#[tauri::command]
pub async fn install_character_pack(
    id: String,
    catalog_url: Option<String>,
) -> Result<InstalledCharacterPackDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install_character_pack_from_catalog(&id, catalog_url.as_deref())
    })
    .await
    .map_err(|e| format!("install_character_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn uninstall_character_pack(
    id: String,
    active_pack_id: Option<String>,
) -> Result<UninstallCharacterPackResultDto, String> {
    let active = active_pack_id.unwrap_or_else(|| "pack".to_string());
    tauri::async_runtime::spawn_blocking(move || uninstall_character_pack_sync(&id, &active))
        .await
        .map_err(|e| format!("uninstall_character_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn sideload_local_character_pack(
    folder_path: String,
) -> Result<InstalledCharacterPackDto, String> {
    tauri::async_runtime::spawn_blocking(move || sideload_local_character_pack_sync(&folder_path))
        .await
        .map_err(|e| format!("sideload_local_character_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn read_installed_character_pack(
    id: String,
) -> Result<InstalledCharacterPackManifestDto, String> {
    tauri::async_runtime::spawn_blocking(move || read_installed_character_pack_sync(&id))
        .await
        .map_err(|e| format!("read_installed_character_pack task failed: {e}"))?
}

fn char_pack_error(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "no-store")
        .body(msg.as_bytes().to_vec())
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

fn percent_decode_path(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let Ok(hex) = std::str::from_utf8(&bytes[i + 1..i + 3]) {
                if let Ok(val) = u8::from_str_radix(hex, 16) {
                    out.push(val);
                    i += 3;
                    continue;
                }
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Serves verified static `.png`/`.webp` assets from `%APPDATA%/Kite Code/characters/<id>/`
/// over the `kite-char-pack` Tauri custom URI scheme with strict canonical jail checks.
pub fn handle_character_pack_protocol_request(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let is_head = request.method() == Method::HEAD;
    if request.method() != Method::GET && !is_head {
        return char_pack_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }

    let decoded = percent_decode_path(request.uri().path());
    let trimmed = decoded.trim_start_matches('/');
    let Some((pack_id, rel_path)) = trimmed.split_once('/') else {
        return char_pack_error(StatusCode::BAD_REQUEST, "Invalid character pack asset path");
    };
    if pack_id.is_empty() || rel_path.is_empty() {
        return char_pack_error(StatusCode::BAD_REQUEST, "Missing pack id or asset path");
    }

    // Ensure roaming_app_dir characters root exists before canonical resolution.
    let _ = characters_dir();
    let path = match resolve_character_pack_sprite_path_sync(pack_id, rel_path) {
        Ok(p) => p,
        Err(err) => {
            let status = if err.to_ascii_lowercase().contains("not found") {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::FORBIDDEN
            };
            return char_pack_error(status, &err);
        }
    };

    let mime = match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => return char_pack_error(StatusCode::FORBIDDEN, "Disallowed asset type"),
    };

    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(_) => return char_pack_error(StatusCode::NOT_FOUND, "Character pack asset not found"),
    };
    let len = bytes.len();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(if is_head { Vec::new() } else { bytes })
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
