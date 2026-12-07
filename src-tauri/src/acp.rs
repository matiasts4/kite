//! Antigravity Agent Client Protocol (ACP) & Stream Protocol Engine
//! Provides structured bidirectional communication, interactive tool approvals,
//! and live thought/tool delta dispatch.

pub mod accounts;

pub use accounts::*;
pub use kite_acp::{sanitize, stream, types};
pub use kite_acp::stream::*;
pub use kite_acp::types::*;

/// Discovers native MCP servers grouped by provider (Antigravity, Claude Code, Codex, Cursor, Gemini, and Kite built-in).
#[tauri::command]
pub fn list_provider_mcp_servers(request: Option<serde_json::Value>) -> serde_json::Value {
    accounts::list_provider_mcp_servers_impl(request)
}
