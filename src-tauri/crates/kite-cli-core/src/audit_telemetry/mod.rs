//! Toggleable, isolated forensic telemetry flight recorder (`kite audit`).
//!
//! Zero-overhead when disabled (`AtomicBool` fast-path with lazy mtime reload,
//! zero SQLite opens, zero disk writes). When enabled, appends discrete events
//! for compactions and KiteSpace/Native Git workspace operations into an
//! isolated disposable SQLite WAL store (`~/.kite/audit-telemetry.db`) and
//! correlates read-only across `kite.sqlite` and `ctx.db` via `kite audit report`.

pub mod cli;
pub mod config;
pub mod report_ctx;
pub mod report_quota;
pub mod report_render;
pub mod report_signals;
pub mod report_systems;
pub mod report_types;
pub mod store;
pub mod types;

#[cfg(test)]
mod tests;

pub use config::{
    invalidate_toggle_cache, is_audit_enabled, read_audit_config, resolve_audit_config_path,
    resolve_audit_db_path, resolve_ctx_db_path, resolve_kite_sqlite_paths, set_audit_enabled,
    AuditToggleConfig, ENV_AUDIT_CONFIG_PATH, ENV_AUDIT_DB_PATH, ENV_AUDIT_TELEMETRY,
};
pub use report_render::{render_report_json, render_report_markdown};
pub use report_systems::build_forensic_report;
pub use report_types::{AuditReportOptions, CalibrationStatus, ForensicAuditReport, SignalSeverity};
pub use store::{
    clear_audit_db, clear_audit_db_at, inspect_audit_db_status, inspect_audit_db_status_at,
    insert_compaction_event_at, insert_space_event_at, open_readonly,
};
pub use types::{
    AuditStatusSnapshot, CompactionAuditEvent, SpaceAuditEvent,
};

/// Fast-path recorder for compaction lifecycle events.
/// Performs zero DB opens and zero writes when audit telemetry is disabled.
pub fn record_compaction_event(event: CompactionAuditEvent) {
    if !is_audit_enabled() {
        return;
    }
    let db_path = resolve_audit_db_path();
    let _ = insert_compaction_event_at(&db_path, &event);
}

/// Fast-path recorder for KiteSpace / Native Git workspace operations.
/// Performs zero DB opens and zero writes when audit telemetry is disabled.
pub fn record_space_event(event: SpaceAuditEvent) {
    if !is_audit_enabled() {
        return;
    }
    let db_path = resolve_audit_db_path();
    let _ = insert_space_event_at(&db_path, &event);
}
