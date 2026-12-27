//! Tauri IPC command handlers for Kite Code's native Mobile Emulator.

use super::manager;
use super::types::{
    MobileActionResponse, MobileAttachResult, MobileAvailability, MobileDeviceInfo,
    MobileEmulatorSettings,
};
use serde_json::Value;

#[tauri::command]
pub async fn mobile_emulator_availability() -> Result<MobileAvailability, String> {
    Ok(manager().availability())
}

#[tauri::command]
pub async fn mobile_emulator_list_devices() -> Result<Vec<MobileDeviceInfo>, String> {
    manager().list_devices().await
}

#[tauri::command]
pub async fn mobile_emulator_attach(
    device_or_avd: Option<String>,
    cold_boot: Option<bool>,
) -> Result<MobileAttachResult, String> {
    manager()
        .attach_device(device_or_avd, cold_boot.unwrap_or(false))
        .await
}

#[tauri::command]
pub async fn mobile_emulator_detach(serial: String) -> Result<bool, String> {
    Ok(manager().detach_device(&serial))
}

#[tauri::command]
pub async fn mobile_emulator_shutdown(serial: String) -> Result<bool, String> {
    manager().shutdown_device(&serial).await?;
    Ok(true)
}

#[tauri::command]
pub async fn mobile_emulator_action(
    serial: String,
    action: String,
    payload: Option<Value>,
) -> Result<MobileActionResponse, String> {
    manager()
        .run_action(&serial, &action, payload.unwrap_or_else(|| Value::Object(Default::default())))
        .await
}

#[tauri::command]
pub async fn mobile_emulator_get_settings() -> Result<MobileEmulatorSettings, String> {
    Ok(manager().get_settings())
}

#[tauri::command]
pub async fn mobile_emulator_save_settings(
    settings: MobileEmulatorSettings,
) -> Result<MobileEmulatorSettings, String> {
    manager().update_settings(settings)
}
