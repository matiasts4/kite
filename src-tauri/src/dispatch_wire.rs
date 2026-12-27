//! Live ports and the loopback CLI. Policy stays in `dispatch` and does not import this file.

pub mod audit;
pub mod commands;
mod model_fallback;
pub mod protocol;
pub mod server;

#[cfg(test)]
mod tests;

pub use audit::*;
pub use protocol::*;
pub use server::*;

use serde_json::Value;

// ---------------------------------------------------------------------------
// Tauri Command Delegators (preserving command registration contract)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn dispatch_send(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_send(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_publish(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_publish(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_osc(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_osc(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_ls(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_ls(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_run(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_run(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_wait(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_wait(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_read(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_read(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_report(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_report(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_skill() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(commands::dispatch_skill)
        .await
        .map_err(|e| format!("task join error: {e}"))
}

/// Records that a pane attached. Does not take the policy lock.
#[tauri::command]
pub async fn dispatch_pane_shown(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_pane_shown(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_kill(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_kill(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_interrupt(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_interrupt(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_keys(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_keys(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub async fn dispatch_attach(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || commands::dispatch_attach(request))
        .await
        .map_err(|e| format!("task join error: {e}"))
}
