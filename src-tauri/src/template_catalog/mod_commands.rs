//! Tauri IPC commands for the first-party Region Mods Gallery, lazy local mod pack store,
//! persistent mod state, and local folder sideloading.

use crate::template_catalog::mod_catalog::{
    fetch_mod_catalog, install_mod_from_catalog, ModCatalogFetchResult,
};
use crate::template_catalog::mod_state::{
    delete_mod_state as delete_mod_state_sync, read_mod_state as read_mod_state_sync,
    write_mod_state as write_mod_state_sync, DeleteModStateResultDto, ModStateDto,
};
use crate::template_catalog::mod_store::{
    list_installed_mods as list_installed_mods_sync,
    list_installed_mods_with_warnings as list_installed_mods_with_warnings_sync,
    read_installed_mod_manifest as read_installed_mod_manifest_sync,
    sideload_local_mod_pack as sideload_local_mod_pack_sync,
    uninstall_mod_pack as uninstall_mod_pack_sync, InstalledModDto, InstalledModManifestDto,
    InstalledModsInventoryDto, UninstallModResultDto,
};
use serde_json::{Map, Value};

#[tauri::command]
pub async fn list_mod_catalog(
    catalog_url: Option<String>,
) -> Result<ModCatalogFetchResult, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_mod_catalog(catalog_url.as_deref()))
        .await
        .map_err(|e| format!("list_mod_catalog task failed: {e}"))?
}

#[tauri::command]
pub async fn list_installed_mods() -> Result<Vec<InstalledModDto>, String> {
    tauri::async_runtime::spawn_blocking(list_installed_mods_sync)
        .await
        .map_err(|e| format!("list_installed_mods task failed: {e}"))?
}

#[tauri::command]
pub async fn list_installed_mods_with_warnings() -> Result<InstalledModsInventoryDto, String> {
    tauri::async_runtime::spawn_blocking(list_installed_mods_with_warnings_sync)
        .await
        .map_err(|e| format!("list_installed_mods_with_warnings task failed: {e}"))?
}

#[tauri::command]
pub async fn install_mod_pack(
    id: String,
    catalog_url: Option<String>,
) -> Result<InstalledModDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        install_mod_from_catalog(&id, catalog_url.as_deref())
    })
    .await
    .map_err(|e| format!("install_mod_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn uninstall_mod_pack(id: String) -> Result<UninstallModResultDto, String> {
    tauri::async_runtime::spawn_blocking(move || uninstall_mod_pack_sync(&id))
        .await
        .map_err(|e| format!("uninstall_mod_pack task failed: {e}"))?
}

#[tauri::command]
pub async fn read_installed_mod_manifest(
    id: String,
) -> Result<InstalledModManifestDto, String> {
    tauri::async_runtime::spawn_blocking(move || read_installed_mod_manifest_sync(&id))
        .await
        .map_err(|e| format!("read_installed_mod_manifest task failed: {e}"))?
}

#[tauri::command]
pub async fn read_mod_state(
    mod_id: String,
    workspace_id: Option<String>,
) -> Result<ModStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        read_mod_state_sync(&mod_id, workspace_id.as_deref())
    })
    .await
    .map_err(|e| format!("read_mod_state task failed: {e}"))?
}

#[tauri::command]
pub async fn write_mod_state(
    mod_id: String,
    values: Map<String, Value>,
    workspace_id: Option<String>,
) -> Result<ModStateDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        write_mod_state_sync(&mod_id, values, workspace_id.as_deref())
    })
    .await
    .map_err(|e| format!("write_mod_state task failed: {e}"))?
}

#[tauri::command]
pub async fn delete_mod_state(
    mod_id: String,
    workspace_id: Option<String>,
) -> Result<DeleteModStateResultDto, String> {
    tauri::async_runtime::spawn_blocking(move || {
        delete_mod_state_sync(&mod_id, workspace_id.as_deref())
    })
    .await
    .map_err(|e| format!("delete_mod_state task failed: {e}"))?
}

#[tauri::command]
pub async fn sideload_local_mod_pack(folder_path: String) -> Result<InstalledModDto, String> {
    tauri::async_runtime::spawn_blocking(move || sideload_local_mod_pack_sync(&folder_path))
        .await
        .map_err(|e| format!("sideload_local_mod_pack task failed: {e}"))?
}
