//! Tauri IPC commands and `kite-wallpaper` URI scheme handler for Kite's
//! on-demand Wallpaper Marketplace and lazy local wallpaper store.

use crate::template_catalog::wallpaper_catalog::{
    fetch_wallpaper_catalog, install_wallpaper_from_catalog, WallpaperCatalogFetchResult,
};
use crate::template_catalog::wallpaper_store::{
    detect_wallpaper_image_mime, list_installed_wallpapers as list_installed_wallpapers_sync,
    resolve_wallpaper_asset_path as resolve_wallpaper_asset_path_sync,
    sideload_local_wallpaper_pack as sideload_local_wallpaper_pack_sync,
    uninstall_wallpaper_pack as uninstall_wallpaper_pack_sync, wallpapers_dir,
    InstalledWallpaperDto, UninstallWallpaperResultDto,
};
use std::fs;
use tauri::http::{header, Method, Request, Response, StatusCode};

#[tauri::command]
pub async fn list_wallpaper_catalog(
    catalog_url: Option<String>,
) -> Result<WallpaperCatalogFetchResult, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_wallpaper_catalog(catalog_url.as_deref()))
        .await
        .map_err(|e| format!("list_wallpaper_catalog task failed: {e}"))?
}

#[tauri::command]
pub async fn list_installed_wallpapers() -> Result<Vec<InstalledWallpaperDto>, String> {
    tauri::async_runtime::spawn_blocking(list_installed_wallpapers_sync)
        .await
        .map_err(|e| format!("list_installed_wallpapers task failed: {e}"))?
}

#[tauri::command]
pub async fn install_wallpaper_pack(
    id: String,
    catalog_url: Option<String>,
) -> Result<InstalledWallpaperDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install_wallpaper_from_catalog(&id, catalog_url.as_deref())
    })
    .await
    .map_err(|e| format!("install_wallpaper_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn uninstall_wallpaper_pack(
    id: String,
    active_backdrop_id: Option<String>,
) -> Result<UninstallWallpaperResultDto, String> {
    let active = active_backdrop_id.unwrap_or_else(|| "none".to_string());
    tauri::async_runtime::spawn_blocking(move || uninstall_wallpaper_pack_sync(&id, &active))
        .await
        .map_err(|e| format!("uninstall_wallpaper_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn sideload_local_wallpaper_pack(
    folder_path: String,
) -> Result<InstalledWallpaperDto, String> {
    tauri::async_runtime::spawn_blocking(move || sideload_local_wallpaper_pack_sync(&folder_path))
        .await
        .map_err(|e| format!("sideload_local_wallpaper_pack task failed: {e}"))?
}

fn wallpaper_error(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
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

/// Serves verified static `.jpg`/`.jpeg`/`.png`/`.webp` assets from
/// `%APPDATA%/Kite Code/wallpapers/<id>/` over the `kite-wallpaper` Tauri custom
/// URI scheme with strict canonical jail and raster magic-byte checks.
pub fn handle_wallpaper_protocol_request(request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let is_head = request.method() == Method::HEAD;
    if request.method() != Method::GET && !is_head {
        return wallpaper_error(StatusCode::METHOD_NOT_ALLOWED, "Method not allowed");
    }

    let decoded = percent_decode_path(request.uri().path());
    let trimmed = decoded.trim_start_matches('/');
    let Some((wallpaper_id, rel_path)) = trimmed.split_once('/') else {
        return wallpaper_error(StatusCode::BAD_REQUEST, "Invalid wallpaper asset path");
    };
    if wallpaper_id.is_empty() || rel_path.is_empty() {
        return wallpaper_error(StatusCode::BAD_REQUEST, "Missing wallpaper id or asset path");
    }

    // Ensure roaming_app_dir wallpapers root exists before canonical resolution.
    let _ = wallpapers_dir();
    let path = match resolve_wallpaper_asset_path_sync(wallpaper_id, rel_path) {
        Ok(p) => p,
        Err(err) => {
            let status = if err.to_ascii_lowercase().contains("not found")
                || err.to_ascii_lowercase().contains("not installed")
            {
                StatusCode::NOT_FOUND
            } else {
                StatusCode::FORBIDDEN
            };
            return wallpaper_error(status, &err);
        }
    };

    let expected_mime = match path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        _ => return wallpaper_error(StatusCode::FORBIDDEN, "Disallowed asset type"),
    };

    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(_) => return wallpaper_error(StatusCode::NOT_FOUND, "Wallpaper asset not found"),
    };

    let detected_mime = match detect_wallpaper_image_mime(&bytes) {
        Ok(m) => m,
        Err(err) => return wallpaper_error(StatusCode::FORBIDDEN, &err),
    };
    if detected_mime != expected_mime {
        return wallpaper_error(
            StatusCode::FORBIDDEN,
            "Wallpaper asset MIME mismatch with file extension",
        );
    }

    let len = bytes.len();

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, expected_mime)
        .header(header::CONTENT_LENGTH, len.to_string())
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
        .body(if is_head { Vec::new() } else { bytes })
        .unwrap_or_else(|_| Response::new(Vec::new()))
}
