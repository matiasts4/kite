//! Tauri IPC commands for the first-party Visual Template Marketplace and lazy local pack store.

use crate::persist::{app_state_get, app_state_set_checked};
use crate::template_catalog::catalog::{
    fetch_template_catalog, install_template_from_catalog, TemplateCatalogFetchResult,
};
use crate::template_catalog::preview_images::{
    read_gallery_preview_image_sync, GalleryPreviewImageDto,
};
use crate::template_catalog::schema::{is_valid_template_slug, DEFAULT_TEMPLATE_ID};
use crate::template_catalog::store::{
    list_installed_templates as list_installed_templates_sync,
    read_installed_template_manifest as read_installed_template_manifest_sync,
    read_installed_template_manifest_at, templates_dir,
    uninstall_template_pack as uninstall_template_pack_sync, InstalledTemplateDto,
    InstalledTemplateManifestDto, UninstallTemplateResultDto,
};
use std::path::Path;

pub const ACTIVE_TEMPLATE_APP_STATE_KEY: &str = "active_template_id";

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

#[tauri::command]
pub async fn list_template_catalog(
    catalog_url: Option<String>,
) -> Result<TemplateCatalogFetchResult, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_template_catalog(catalog_url.as_deref()))
        .await
        .map_err(|e| format!("list_template_catalog task failed: {e}"))?
}

#[tauri::command]
pub async fn list_installed_templates() -> Result<Vec<InstalledTemplateDto>, String> {
    tauri::async_runtime::spawn_blocking(list_installed_templates_sync)
        .await
        .map_err(|e| format!("list_installed_templates task failed: {e}"))?
}

#[tauri::command]
pub async fn install_template_pack(
    id: String,
    catalog_url: Option<String>,
) -> Result<InstalledTemplateDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install_template_from_catalog(&id, catalog_url.as_deref())
    })
    .await
    .map_err(|e| format!("install_template_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn uninstall_template_pack(id: String) -> Result<UninstallTemplateResultDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let current_stored = app_state_get(ACTIVE_TEMPLATE_APP_STATE_KEY);
        let (active_id, _) =
            resolve_active_template_id_at(&templates_dir(), current_stored.as_deref());
        let result = uninstall_template_pack_sync(&id, &active_id)?;
        if result.reverted_to_default {
            app_state_set_checked(ACTIVE_TEMPLATE_APP_STATE_KEY, DEFAULT_TEMPLATE_ID)
                .map_err(|err| format!("Failed resetting active_template_id in SQLite: {err}"))?;
        }
        Ok(result)
    })
    .await
    .map_err(|e| format!("uninstall_template_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn read_installed_template_manifest(
    id: String,
) -> Result<InstalledTemplateManifestDto, String> {
    tauri::async_runtime::spawn_blocking(move || read_installed_template_manifest_sync(&id))
        .await
        .map_err(|e| format!("read_installed_template_manifest task failed: {e}"))?
}

#[tauri::command]
pub async fn get_active_template_id() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let stored = app_state_get(ACTIVE_TEMPLATE_APP_STATE_KEY);
        let (resolved, needs_reset) =
            resolve_active_template_id_at(&templates_dir(), stored.as_deref());
        if needs_reset {
            let _ = app_state_set_checked(ACTIVE_TEMPLATE_APP_STATE_KEY, &resolved);
        }
        Ok(resolved)
    })
    .await
    .map_err(|e| format!("get_active_template_id task failed: {e}"))?
}

#[tauri::command]
pub async fn set_active_template_id(id: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let validated = validate_active_template_id_at(&templates_dir(), &id)?;
        app_state_set_checked(ACTIVE_TEMPLATE_APP_STATE_KEY, &validated)
            .map_err(|err| format!("Failed saving active_template_id in SQLite: {err}"))?;
        Ok(validated)
    })
    .await
    .map_err(|e| format!("set_active_template_id task failed: {e}"))?
}

#[tauri::command]
pub async fn read_gallery_preview_image(
    kind: String,
    id: String,
    variant: Option<String>,
    preview_url: Option<String>,
) -> Result<Option<GalleryPreviewImageDto>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_gallery_preview_image_sync(&kind, &id, variant.as_deref(), preview_url.as_deref())
    })
    .await
    .map_err(|e| format!("read_gallery_preview_image task failed: {e}"))?
}
