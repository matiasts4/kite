//! Antigravity Agent Client Protocol (ACP) & Stream Protocol Engine.
//! Provides structured bidirectional communication, interactive tool approvals,
//! live thought/tool delta dispatch, and `<SYSTEM_MESSAGE>` sanitization.

pub mod sanitize;
pub mod stream;
pub mod types;

#[cfg(test)]
mod tests;

pub use sanitize::*;
pub use stream::*;
pub use types::*;
