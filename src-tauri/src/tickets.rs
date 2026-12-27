// Kite Code — Tickets & Tasks Subsystem and MCP Server
// Supports local task management, agent task execution, and stdio MCP server for agents

pub mod commands;
pub use kite_tickets::document;
pub use kite_tickets::document::*;

pub mod mcp {
    use serde_json::Value;

    pub use kite_tickets::mcp::{
        get_mcp_tools, handle_mcp_tool_call_in, resolve_source_thread_id, run_mcp_server_in,
    };

    pub fn handle_mcp_tool_call(name: &str, args: &Value, read_only: bool) -> Value {
        handle_mcp_tool_call_in(&crate::persist::roaming_app_dir(), name, args, read_only)
    }

    pub fn run_mcp_server(args: &[String]) {
        run_mcp_server_in(&crate::persist::roaming_app_dir(), args);
    }
}

pub use mcp::*;

pub mod storage {
    use std::path::PathBuf;

    use super::document::TicketDocument;

    pub use kite_tickets::storage::{
        create_default_document, doc_lock, load_ticket_document_in,
        load_ticket_document_locked_in, save_ticket_document_in, save_ticket_document_locked_in,
        tickets_backup_path_in, tickets_file_path_in,
    };

    pub fn tickets_file_path() -> PathBuf {
        tickets_file_path_in(&crate::persist::roaming_app_dir())
    }

    pub fn tickets_backup_path() -> PathBuf {
        tickets_backup_path_in(&crate::persist::roaming_app_dir())
    }

    pub fn load_ticket_document_locked() -> TicketDocument {
        load_ticket_document_locked_in(&crate::persist::roaming_app_dir())
    }

    pub fn save_ticket_document_locked(doc: &TicketDocument) -> Result<(), String> {
        save_ticket_document_locked_in(&crate::persist::roaming_app_dir(), doc)
    }

    pub fn load_ticket_document() -> TicketDocument {
        load_ticket_document_in(&crate::persist::roaming_app_dir())
    }

    pub fn save_ticket_document(doc: &TicketDocument) -> Result<(), String> {
        save_ticket_document_in(&crate::persist::roaming_app_dir(), doc)
    }
}

pub use storage::*;

use serde_json::Value;

#[tauri::command]
pub async fn ticket_snapshot() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(commands::ticket_snapshot)
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub fn ticket_call(request: Option<Value>) -> Value {
    commands::ticket_call(request)
}

#[tauri::command]
pub fn ticket_connect(request: Option<Value>) -> Value {
    commands::ticket_connect(request)
}

#[tauri::command]
pub fn ticket_configuration(request: Option<Value>) -> Value {
    commands::ticket_configuration(request)
}

#[tauri::command]
pub fn ticket_revoke(request: Option<Value>) -> Value {
    commands::ticket_revoke(request)
}

#[tauri::command]
pub fn ticket_recover(request: Option<Value>) -> Value {
    commands::ticket_recover(request)
}

#[cfg(test)]
mod mcp_isolation_tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn handle_mcp_tool_call_persists_into_isolated_roaming_app_dir() {
        let unique_title = format!("MCP isolation test {}", uuid::Uuid::new_v4().simple());
        let create_res = crate::tickets::mcp::handle_mcp_tool_call(
            "create_task",
            &json!({ "title": unique_title, "state": "To Do" }),
            false,
        );
        assert!(
            create_res.get("isError").is_none(),
            "create_task should succeed: {create_res}"
        );

        let expected_path = crate::persist::roaming_app_dir().join("tickets.json");
        let norm_path = expected_path
            .to_string_lossy()
            .to_ascii_lowercase()
            .replace('\\', "/");
        assert!(
            !norm_path.contains("/appdata/roaming/kite code"),
            "test tickets.json must be isolated from real AppData: {norm_path}"
        );
        assert!(
            expected_path.exists(),
            "tickets.json should exist at isolated roaming_app_dir: {}",
            expected_path.display()
        );

        let raw = std::fs::read_to_string(&expected_path).expect("read isolated tickets.json");
        let doc: TicketDocument =
            serde_json::from_str(&raw).expect("parse isolated tickets.json");
        let created = doc
            .issues
            .iter()
            .find(|issue| issue.title == unique_title)
            .expect("created task should be persisted in isolated roaming_app_dir/tickets.json");

        let get_res = crate::tickets::mcp::handle_mcp_tool_call(
            "get_task",
            &json!({ "id": created.id }),
            false,
        );
        assert!(get_res.get("isError").is_none());
        let text = get_res["content"][0]["text"]
            .as_str()
            .expect("get_task text");
        assert!(text.contains(&unique_title));
    }
}
