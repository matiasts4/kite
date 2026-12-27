use serde_json::Value;

pub mod auto_switch;
pub mod commands;
pub mod quota;
pub mod registry;
pub mod storage;

#[cfg(test)]
mod tests;

pub use auto_switch::*;
pub use commands::*;
pub(crate) use quota::get_cached_live_quota;
pub use registry::*;
pub use storage::*;

// ---------------------------------------------------------------------------
// Public Tauri Commands (thin delegators preserving macro registration)
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn list_saved_accounts(request: Option<Value>) -> Value {
    commands::list_saved_accounts_impl(request).await
}

#[tauri::command]
pub async fn list_detected_cli_accounts() -> Value {
    commands::list_detected_cli_accounts_impl().await
}

#[tauri::command]
pub async fn save_current_account_profile(request: Option<Value>) -> Value {
    commands::save_current_account_profile_impl(request).await
}

#[tauri::command]
pub async fn switch_account_profile(request: Option<Value>) -> Value {
    commands::switch_account_profile_impl(request).await
}

#[tauri::command]
pub async fn delete_account_profile(request: Option<Value>) -> Value {
    commands::delete_account_profile_impl(request).await
}

#[tauri::command]
pub async fn rename_account_profile(request: Option<Value>) -> Value {
    commands::rename_account_profile_impl(request).await
}

#[tauri::command]
pub async fn get_active_account_profile(request: Option<Value>) -> Value {
    commands::get_active_account_profile_impl(request).await
}

#[tauri::command]
pub async fn prepare_new_account_login(request: Option<Value>) -> Value {
    commands::prepare_new_account_login_impl(request).await
}

#[tauri::command]
pub async fn start_account_login_flow(request: Option<Value>) -> Value {
    commands::start_account_login_flow_impl(request).await
}

#[tauri::command]
pub async fn cancel_account_login_flow(request: Option<Value>) -> Value {
    commands::cancel_account_login_flow_impl(request).await
}

#[tauri::command]
pub async fn probe_live_account_login_status(request: Option<Value>) -> Value {
    commands::probe_live_account_login_status_impl(request).await
}

#[tauri::command]
pub async fn inspect_provider_sessions(request: Option<Value>) -> Value {
    commands::inspect_provider_sessions_impl(request).await
}

#[tauri::command]
pub async fn close_residual_provider_processes(request: Option<Value>) -> Value {
    commands::close_residual_provider_processes_impl(request).await
}

#[tauri::command]
pub async fn get_auto_switch_policy(request: Option<Value>) -> Value {
    commands::get_auto_switch_policy_impl(request).await
}

#[tauri::command]
pub async fn save_auto_switch_policy(request: Option<Value>) -> Value {
    commands::save_auto_switch_policy_impl(request).await
}

#[tauri::command]
pub async fn resume_auto_switch(request: Option<Value>) -> Value {
    commands::resume_auto_switch_impl(request).await
}

#[tauri::command]
pub async fn list_pending_auto_switches(request: Option<Value>) -> Value {
    commands::list_pending_auto_switches_impl(request).await
}

#[tauri::command]
pub async fn confirm_pending_auto_switch(request: Option<Value>) -> Value {
    commands::confirm_pending_auto_switch_impl(request).await
}

#[tauri::command]
pub async fn dismiss_pending_auto_switch(request: Option<Value>) -> Value {
    commands::dismiss_pending_auto_switch_impl(request).await
}
