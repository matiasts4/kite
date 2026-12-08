//! Clean-room generic ACP (JSON-RPC 2.0 over stdio) runtime engine.
//!
//! Provides declarative provider specifications (`spec`), dialect behavior
//! isolation (`dialect`), the 19-agent ACP registry (`registry`), isolated
//! 1-process-per-session transport (`transport`), and opt-in multiplexed
//! daemon pooling (`pool`).

pub mod dialect;
pub mod pool;
pub mod registry;
pub mod spec;
pub mod transport;

#[cfg(test)]
mod tests;

pub use dialect::{AcpDialectId, AcpRequestPresentation, AcpRequestSettlement};
pub use pool::{
    acp_pool_stats, compute_env_fingerprint, global_acp_pool, normalize_pool_cwd, pool_key_for,
    pool_key_for_spec, reap_idle_acp_daemons, shared_daemon_env, shared_daemon_env_for_spec,
    AcpPoolKey, GenericAcpDaemonPool, PooledAcpSessionHandle,
};
pub use registry::{acp_spec, all_acp_specs, is_acp_provider, ACP_SPECS, ACP_SPEC_COUNT};
pub use spec::{
    AcpAuthSpec, AcpLaunchSpec, AcpModelDiscovery, AcpModelSource, AcpPermissionModeMap,
};
pub use transport::{
    format_cancel_line, format_close_line, format_initialize_line, format_permission_reply,
    format_prompt_line, format_rpc_error_reply, format_rpc_line, format_rpc_notification,
    format_rpc_result_reply, format_session_load_line, format_session_new_line,
    format_set_config_option_line, format_set_mode_line, json_rpc_id_u64,
    normalize_reply_frame_id, parse_acp_line, resolve_acp_program, rpc_error_text,
    rpc_request_id, rpc_request_id_value, session_id_of, verify_acp_version, AcpProcessSpawner,
    GenericAcpSession, ParsedAcpLine, RealAcpProcessSpawner, RpcId, SpawnedAcpProcess,
    ACP_CLOSE_TIMEOUT, ACP_HANDSHAKE_TIMEOUT, ACP_SESSION_LOAD_TIMEOUT,
};
