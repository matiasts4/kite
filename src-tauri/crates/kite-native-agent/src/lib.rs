//! Standalone Native Rust Agent Fast Lane core crate (`kite-native-agent`).
//!
//! Provides shared fast-lane types & endpoint validation, two-stage token-budget
//! compaction, streaming HTTPS/SSE provider adapters (Anthropic, Gemini,
//! OpenAI-compatible / OpenCode Go), and workspace-sandboxed coding tools.

pub mod compaction;
pub mod providers;
pub mod tools;
pub mod types;
