//! Kite Multi-Host Harness Manager (`kite-ctx::harness`).
//!
//! Provides declarative dry-run planning, token-budgeted `always_on` rules, 8-host MCP/hook/rule
//! adapters, symlink-safe transactional backup & lossless rollback, coordinated economy profiles,
//! reversible external SQLite memory cutover, and read-only health diagnostics.

pub mod adapters;
pub mod backup;
pub mod cutover;
pub mod doctor;
mod legacy_cleanup;
pub mod planner;
pub mod profiles;
pub mod rules;
pub mod trim;
pub mod types;

#[cfg(test)]
mod tests;

pub use adapters::{
    detect_installed_hosts, find_legacy_external_memory_entries, host_has_kite_hooks,
    host_has_kite_memory_mcp, host_hooks_config_path, host_mcp_config_path,
    SENSITIVE_FILE_PATTERNS,
};
pub use backup::{
    apply_harness, backups_root_dir, list_backups, rollback_backup, validate_path_within_root,
};
pub use cutover::{
    detect_external_memory_db, execute_memory_cutover, preflight_external_memory_cutover,
    MAX_EXTERNAL_MEMORY_DB_BYTES,
};
pub use doctor::{format_harness_doctor_text, run_harness_doctor};
pub use planner::plan_harness;
pub use profiles::{apply_harness_profile, economy_preset_entries};
pub use rules::{
    compute_host_rule_budget, host_rule_root, is_kite_managed_rule_path, managed_rule_modules,
    render_antigravity_rule, render_cursor_rule, render_delimited_block, total_managed_rule_bytes,
    upsert_all_managed_blocks, upsert_delimited_block, RuleModuleSpec, HOST_RULE_OVER_BUDGET_BYTES,
    HOST_RULE_WARNING_BYTES, KITE_CTX_ROUTING_RULE, KITE_MEMORY_PROTOCOL_RULE,
    KITE_ODD_WORKFLOW_RULE,
};
pub use trim::{
    trim_host_always_on_rules, ExtractedSection, HostTrimResult, TrimRulesOptions,
    TrimRulesReport, DEFAULT_MIN_SECTION_BYTES, DEFAULT_TRIM_MAX_BYTES,
};
pub use types::{
    ApplyReport, BackupFileEntry, BackupManifest, CutoverPreflight, CutoverReport,
    HarnessComponent, HarnessDoctorCheck, HarnessDoctorReport, HarnessHost, HarnessOptions,
    HarnessPlan, HarnessPlanAction, HarnessProfile, HostRuleBudget, PlanActionKind,
    ProfileApplyReport, RollbackReport, RuleFileStat,
};
