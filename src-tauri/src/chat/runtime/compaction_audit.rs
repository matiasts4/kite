//! Zero-overhead compaction lifecycle hook bridging `chat::runtime` into `kite_cli_core::audit_telemetry`.

use crate::chat::runtime::thread_compaction_ipc::CompactionTrigger;
use crate::chat::utils::now_ms;
use crate::persist::threads;
use kite_cli_core::audit_telemetry::{
    is_audit_enabled, record_compaction_event, CompactionAuditEvent,
};
use serde_json::Value;

pub(crate) fn trigger_label(trigger: CompactionTrigger) -> &'static str {
    match trigger {
        CompactionTrigger::Manual => "manual",
        CompactionTrigger::Idle => "idle",
        CompactionTrigger::Auto => "auto",
    }
}

pub(crate) fn record_native_compacted(
    event_id: &str,
    thread_id: &str,
    trigger: CompactionTrigger,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
    post_source: &str,
    started_at_ms: i64,
) {
    let dur_ms = if started_at_ms > 0 {
        now_ms().saturating_sub(started_at_ms).max(0) as u64
    } else {
        0
    };
    record_thread_compaction_audit(
        event_id,
        thread_id,
        trigger,
        "native",
        "compacted",
        tokens_before,
        tokens_after,
        post_source,
        dur_ms,
        0,
        0,
        None,
    );
}

pub(crate) fn record_native_failed(
    event_id: &str,
    thread_id: &str,
    trigger: CompactionTrigger,
    tokens_before: Option<u64>,
    started_at_ms: i64,
    error_detail: Option<&str>,
) {
    let dur_ms = now_ms().saturating_sub(started_at_ms).max(0) as u64;
    record_thread_compaction_audit(
        event_id,
        thread_id,
        trigger,
        "native",
        "failed",
        tokens_before,
        None,
        "unknown",
        dur_ms,
        0,
        0,
        error_detail,
    );
}

/// Records a compaction lifecycle event into `~/.kite/audit-telemetry.db` when audit recording
/// is enabled. Must be called without holding `threads()` lock.
#[allow(clippy::too_many_arguments)]
pub(crate) fn record_thread_compaction_audit(
    event_id: &str,
    thread_id: &str,
    trigger: CompactionTrigger,
    engine: &str,
    outcome: &str,
    tokens_before: Option<u64>,
    tokens_after: Option<u64>,
    post_token_source: &str,
    duration_ms: u64,
    masked_tool_outputs: u64,
    dropped_reasoning_blocks: u64,
    error_reason: Option<&str>,
) {
    if cfg!(test) && std::env::var_os(kite_cli_core::audit_telemetry::ENV_AUDIT_DB_PATH).is_none() {
        return;
    }
    if !is_audit_enabled() {
        return;
    }

    let (provider, model) = threads()
        .lock()
        .ok()
        .and_then(|store| {
            store
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
                .map(|t| {
                    let prov = t
                        .get("provider")
                        .and_then(Value::as_str)
                        .unwrap_or("unknown")
                        .to_string();
                    let mdl = t
                        .get("model")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    (prov, mdl)
                })
        })
        .unwrap_or_else(|| ("unknown".to_string(), None));

    let event = CompactionAuditEvent::new(
        event_id,
        thread_id,
        provider,
        model,
        trigger_label(trigger),
        engine,
        outcome,
        tokens_before,
        tokens_after,
        post_token_source,
        duration_ms,
        masked_tool_outputs,
        dropped_reasoning_blocks,
        error_reason.map(|s| s.chars().take(240).collect()),
        now_ms(),
    );
    record_compaction_event(event);
}

#[cfg(test)]
mod tests {
    use super::*;
    use kite_cli_core::audit_telemetry::{
        inspect_audit_db_status, invalidate_toggle_cache, set_audit_enabled, ENV_AUDIT_CONFIG_PATH,
        ENV_AUDIT_DB_PATH, ENV_AUDIT_TELEMETRY,
    };

    #[test]
    fn compaction_audit_hook_respects_toggle_and_records_reduction() {
        let dir = std::env::temp_dir().join(format!(
            "kite-cmp-audit-test-{}",
            uuid::Uuid::new_v4().simple()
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

        // Disabled -> zero DB creation
        record_thread_compaction_audit(
            "cmp-off",
            "t-audit-1",
            CompactionTrigger::Auto,
            "native",
            "compacted",
            Some(200_000),
            Some(25_000),
            "wire",
            950,
            0,
            0,
            None,
        );
        assert!(!db.exists());

        // Enabled -> writes row cleanly
        set_audit_enabled(true).unwrap();
        record_thread_compaction_audit(
            "cmp-on",
            "t-audit-1",
            CompactionTrigger::Auto,
            "kite_ctx",
            "compacted",
            Some(180_000),
            Some(20_000),
            "deterministic",
            45,
            8,
            3,
            None,
        );
        let status = inspect_audit_db_status();
        assert_eq!(status.compaction_events, 1);

        // Restore env & clean temp dir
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
