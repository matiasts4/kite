//! Opt-in Quick Notes & Ideas Inbox Mod backend store, Tauri IPC, Remote RPC,
//! MCP tool (`kite_notes`), agent prompt visibility, and 1-click agent dispatch.

pub mod commands;
pub mod dispatch;
pub mod mcp;
pub mod prompt;
pub mod rpc;
pub mod store;

#[cfg(test)]
mod tests;

pub use commands::{
    create_quick_note, delete_quick_note, dispatch_quick_note, list_quick_notes, update_quick_note,
};
pub use prompt::{
    render_quick_notes_prompt_section_at, QUICK_NOTES_PROMPT_MAX_CHARS,
    QUICK_NOTES_PROMPT_MAX_ITEMS,
};
pub use store::{is_quick_notes_mod_installed, is_quick_notes_mod_installed_in, QUICK_NOTES_MOD_ID};
