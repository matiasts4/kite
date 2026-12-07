//! Kite Code — Tickets & Tasks Subsystem and MCP Server
//! Supports local task management and stdio MCP server for agents.

pub mod document;
pub mod mcp;
pub mod storage;

pub use document::*;
pub use mcp::*;
pub use storage::*;

#[cfg(test)]
mod tests;
