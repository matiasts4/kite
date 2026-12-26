//! Zero-overhead KiteSpace & Native Git execution recorder into `~/.kite/audit-telemetry.db`.

use super::ProvisionScope;
use crate::chat::utils::now_ms;
use kite_cli_core::audit_telemetry::{is_audit_enabled, record_space_event, SpaceAuditEvent};
use std::path::Path;
use std::time::Instant;
use uuid::Uuid;

pub(crate) fn provision_origin(scope: &ProvisionScope) -> &'static str {
    match scope {
        ProvisionScope::Subagent { .. } => "subagent",
        ProvisionScope::Campaign { .. } => "campaign",
        ProvisionScope::Routine { .. } => "routine",
        ProvisionScope::Mandate { .. } => "mandate",
    }
}

pub(crate) fn repo_key_for(path: &Path) -> Option<String> {
    path.file_name()
        .and_then(|n| n.to_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

#[derive(Debug, Default)]
pub(crate) struct SpaceAuditDetails {
    pub tx_id: Option<String>,
    pub reused_warm_slot: Option<bool>,
    pub strategy: Option<String>,
    pub outcome: String,
    pub files_changed: u64,
    pub dirty_files: u64,
    pub path_overlaps: u64,
    pub contract_overlaps: u64,
    pub symbol_conflicts: u64,
    pub public_deltas: u64,
    pub slot_recycled: Option<bool>,
    pub error_code: Option<String>,
}

pub(crate) fn record_space_op(
    backend: &str,
    operation: &str,
    origin: &str,
    repo_root: Option<&Path>,
    started: Instant,
    details: SpaceAuditDetails,
) {
    if cfg!(test) && std::env::var_os(kite_cli_core::audit_telemetry::ENV_AUDIT_DB_PATH).is_none() {
        return;
    }
    if !is_audit_enabled() {
        return;
    }
    let event = SpaceAuditEvent {
        event_id: format!("spc-{}", Uuid::new_v4().simple()),
        backend: backend.to_string(),
        operation: operation.to_string(),
        origin: origin.to_string(),
        tx_id: details.tx_id,
        repo_key: repo_root.and_then(repo_key_for),
        duration_ms: started.elapsed().as_millis() as u64,
        reused_warm_slot: details.reused_warm_slot,
        strategy: details.strategy,
        outcome: if details.outcome.is_empty() {
            "ok".to_string()
        } else {
            details.outcome
        },
        files_changed: details.files_changed,
        dirty_files: details.dirty_files,
        path_overlaps: details.path_overlaps,
        contract_overlaps: details.contract_overlaps,
        symbol_conflicts: details.symbol_conflicts,
        public_deltas: details.public_deltas,
        slot_recycled: details.slot_recycled,
        error_code: details.error_code.map(|s| s.chars().take(180).collect()),
        created_at_ms: now_ms(),
    };
    record_space_event(event);
}

#[cfg(test)]
mod tests {
    use super::*;
    use kite_cli_core::audit_telemetry::{
        inspect_audit_db_status, invalidate_toggle_cache, set_audit_enabled, ENV_AUDIT_CONFIG_PATH,
        ENV_AUDIT_DB_PATH, ENV_AUDIT_TELEMETRY,
    };

    #[test]
    fn space_audit_hook_respects_toggle_and_records_timings() {
        let dir = std::env::temp_dir().join(format!(
            "kite-spc-audit-test-{}",
            Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let cfg = dir.join("audit-telemetry.json");
        let db = dir.join("audit-telemetry.db");

        let prev_env = std::env::var(ENV_AUDIT_TELEMETRY).ok();
        let prev_cfg = std::env::var(ENV_AUDIT_CONFIG_PATH).ok();
        let prev_db = std::env::var(ENV_AUDIT_DB_PATH).ok();

        std::env::remove_var(ENV_AUDIT_TELEMETRY);
        std::env::set_var(ENV_AUDIT_CONFIG_PATH, &cfg);
        std::env::set_var(ENV_AUDIT_DB_PATH, &db);
        invalidate_toggle_cache();

        let t0 = Instant::now();
        record_space_op(
            "kite_space",
            "begin",
            "solo",
            Some(&dir),
            t0,
            SpaceAuditDetails {
                reused_warm_slot: Some(true),
                outcome: "ok".to_string(),
                ..Default::default()
            },
        );
        assert!(!db.exists());

        set_audit_enabled(true).unwrap();
        record_space_op(
            "kite_space",
            "begin",
            "swarm",
            Some(&dir),
            t0,
            SpaceAuditDetails {
                tx_id: Some("tx-test-1".to_string()),
                reused_warm_slot: Some(true),
                strategy: Some("warm-pool".to_string()),
                outcome: "ok".to_string(),
                ..Default::default()
            },
        );
        record_space_op(
            "native_git",
            "begin",
            "swarm",
            Some(&dir),
            t0,
            SpaceAuditDetails {
                reused_warm_slot: Some(false),
                strategy: Some("worktree".to_string()),
                outcome: "ok".to_string(),
                ..Default::default()
            },
        );
        let status = inspect_audit_db_status();
        assert_eq!(status.space_events, 2);

        match prev_env {
            Some(v) => std::env::set_var(ENV_AUDIT_TELEMETRY, v),
            None => std::env::remove_var(ENV_AUDIT_TELEMETRY),
        }
        match prev_cfg {
            Some(v) => std::env::set_var(ENV_AUDIT_CONFIG_PATH, v),
            None => std::env::remove_var(ENV_AUDIT_CONFIG_PATH),
        }
        match prev_db {
            Some(v) => std::env::set_var(ENV_AUDIT_DB_PATH, v),
            None => std::env::remove_var(ENV_AUDIT_DB_PATH),
        }
        invalidate_toggle_cache();
        let _ = std::fs::remove_dir_all(&dir);
    }
}
