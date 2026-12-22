//! Interactive Show Canvas backend store, strict block validation, live `.mmd`
//! blueprint hydration, explicit-approval log execution, and HTML page export.

pub mod cli_bridge;
pub mod commands;
pub use kite_show::{page_export, surface, types, validation};

pub mod store {
    use std::path::PathBuf;

    use serde_json::Value;

    use super::types::{
        ShowAnswerRequest, ShowBrowserExportResult, ShowLogOutput, ShowLogRunRequest,
        ShowUpsertResult, ShowViewSpec, ShowViewVersionSummary,
    };

    pub use kite_show::store::{
        delete_view_in, export_browser_page_in, format_answer_text, get_version_in, get_view_in,
        global_log_approval_gate, list_versions_in, list_views_in, now_ms,
        record_and_deliver_answer_with, record_answer_in, run_log_command_in, sanitize_thread_id,
        upsert_view_in, LogApprovalGate, MAX_VIEW_HISTORY, SEVEN_DAYS_MS,
    };

    pub fn default_show_root() -> PathBuf {
        crate::persist::roaming_app_dir().join("show")
    }

    pub fn upsert_view(input: &Value) -> Result<ShowUpsertResult, String> {
        upsert_view_in(&default_show_root(), input)
    }

    pub fn list_views(thread_id: &str) -> Result<Vec<ShowViewSpec>, String> {
        list_views_in(&default_show_root(), thread_id)
    }

    pub fn get_view(thread_id: &str, pane: &str) -> Result<Option<ShowViewSpec>, String> {
        get_view_in(&default_show_root(), thread_id, pane)
    }

    pub fn delete_view(thread_id: &str, pane: &str) -> Result<bool, String> {
        delete_view_in(&default_show_root(), thread_id, pane)
    }

    pub fn list_versions(
        thread_id: &str,
        pane: &str,
    ) -> Result<Vec<ShowViewVersionSummary>, String> {
        list_versions_in(&default_show_root(), thread_id, pane)
    }

    pub fn get_version(
        thread_id: &str,
        pane: &str,
        version: u32,
    ) -> Result<Option<ShowViewSpec>, String> {
        get_version_in(&default_show_root(), thread_id, pane, version)
    }

    pub fn record_answer(req: &ShowAnswerRequest) -> Result<(String, ShowViewSpec), String> {
        record_answer_in(&default_show_root(), req)
    }

    pub fn run_log_command(req: &ShowLogRunRequest) -> Result<ShowLogOutput, String> {
        run_log_command_in(&default_show_root(), req, global_log_approval_gate())
    }

    pub fn export_browser_page(
        thread_id: &str,
        pane: &str,
    ) -> Result<ShowBrowserExportResult, String> {
        export_browser_page_in(&default_show_root(), thread_id, pane)
    }

    pub fn read_agent_ui_mode() -> kite_show::surface::mode::AgentUiMode {
        kite_show::surface::mode::read_agent_ui_mode_in(&default_show_root())
    }

    pub fn write_agent_ui_mode(
        mode: kite_show::surface::mode::AgentUiMode,
    ) -> Result<kite_show::surface::mode::AgentUiMode, String> {
        kite_show::surface::mode::write_agent_ui_mode_in(&default_show_root(), mode)
    }
}
