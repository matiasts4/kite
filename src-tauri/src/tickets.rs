// Kite Code — Tickets & Tasks Subsystem and MCP Server
// Supports local task management, agent task execution, and stdio MCP server for agents

pub mod commands;
pub use commands::*;
pub use kite_tickets::document;
pub use kite_tickets::document::*;
pub use kite_tickets::mcp;
pub use kite_tickets::mcp::*;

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
pub fn ticket_snapshot() -> Value {
    commands::ticket_snapshot()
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
