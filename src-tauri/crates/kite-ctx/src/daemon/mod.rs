//! Cross-platform resident daemon (`kite-ctxd`) over Windows Named Pipe / Unix Domain Socket.

pub mod client;
pub mod graph_ext;
pub mod lifecycle;
pub mod protocol;
pub mod server;
pub mod speculative_ext;
pub mod transport;

#[cfg(test)]
mod tests;

pub use client::{call, ping, shutdown, status, try_call_default};
pub use graph_ext::{default_graph_daemon_extension, GraphDaemonExtension};
pub use speculative_ext::{
    default_speculative_daemon_extension, post_tool_shadow_bridge, SpeculativeDaemonExtension,
};
pub use lifecycle::{
    default_ctx_dir, default_lock_path, default_pid_path, ensure_daemon_running,
    is_daemon_disabled, kick_daemon_auto_start_background, resolve_daemon_launch_target,
    resolve_endpoint, spawn_detached_daemon, DaemonLockGuard, ENV_DAEMON_ENDPOINT, ENV_NO_DAEMON,
};
pub use protocol::{
    read_frame, read_json_frame, write_frame, write_json_frame, DaemonRequest, DaemonResponse,
    DaemonStatusSnapshot, DAEMON_PROTOCOL_VERSION, MAX_FRAME_BYTES,
};
pub use server::{DaemonHandle, DaemonRpcExtension, DaemonServer, DaemonServerConfig};
pub use transport::{DaemonEndpoint, DaemonListener, ReadWriteStream};
