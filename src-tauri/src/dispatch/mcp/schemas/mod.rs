mod core;
mod services;
mod tools;

use serde_json::Value;

/// Return the MCP tool catalog for `tools/list`.
pub fn tool_definitions() -> Vec<Value> {
    let mut defs = core::core_tool_definitions();
    defs.extend(services::service_tool_definitions());
    defs.extend(tools::tool_and_ctx_definitions());
    defs
}
