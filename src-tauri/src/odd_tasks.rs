// Thin Tauri IPC shim delegating all ODD spec parsing, scanning, and task file
// operations to the standalone zero-Tauri `kite-odd` workspace crate.

use serde_json::Value;

pub use kite_odd::{
    parse_odd_spec_markdown, parse_slug_list, scan_odd_specs_at, slugify, strip_header_field,
    OddLifecycleStatus, OddSpecItemDto, OddSpecStatus, OddSpecTaskItemDto, OddSpecTier,
    OddSpecsSnapshotDto, OddTaskSummary,
};

#[tauri::command]
pub fn create_odd_task_file(request: Value) -> Value {
    kite_odd::create_odd_task_file(request)
}

#[tauri::command]
pub fn list_odd_task_files(request: Value) -> Value {
    kite_odd::list_odd_task_files(request)
}

#[tauri::command]
pub fn update_odd_task_status(request: Value) -> Value {
    kite_odd::update_odd_task_status(request)
}

#[tauri::command]
pub fn get_odd_task_content(request: Value) -> Value {
    kite_odd::get_odd_task_content(request)
}

/// Async Tauri command scanning ODD spec documents in the workspace.
#[tauri::command]
pub async fn scan_odd_specs(
    cwd: Option<String>,
    include_internal: Option<bool>,
) -> Result<OddSpecsSnapshotDto, String> {
    let include_internal = include_internal.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(kite_odd::scan_odd_specs_at(cwd.as_deref(), include_internal))
    })
    .await
    .map_err(|err| format!("Failed to join ODD scan task: {err}"))?
}
