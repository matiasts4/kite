//! Evidence-based tool pruning with KV-cache quiet window for MCP servers and host configs.

pub mod evidence;
pub mod host_writer;
pub mod mcp_filter;
pub mod settle;

pub use evidence::{
    enough_evidence, is_high_risk_tool, is_protected_tool, AppliedPruneRow, PendingPruneRow,
    PruneFoldResult, PruneProposalItem, QuietReadyReason, QuietWindowOutcome, ToolEvidenceRow,
    ToolPruneStatusSummary, ToolPruneStore, HIGH_RISK_FACTOR, HIGH_RISK_TOOLS, PENDING_MAX_SECS,
    PROTECTED_TOOLS,
};
pub use host_writer::{
    apply_host_prune, apply_host_prune_with_options, atomic_write_bytes, codex_project_trusted,
    copilot_folder_trusted, copilot_server_proposal, ensure_git_info_exclude,
    guard_target_within_repo, is_file_git_tracked, restore_host_prune, validate_codex_config,
    HostApplyResult, HostPruneTarget, HostRestoreResult, CODEX_CAPABILITY_PACKAGES,
};
pub use mcp_filter::{FilterStats, McpToolFilter};
pub use settle::{
    apply_ready_quiet_window_prunes, settle_all_ready_pending_prunes, SettlePruneReport,
};
