//! Strictly session-scoped `kite-ctx` telemetry IPC for the chat composer context ring.
//!
//! Reads savings and cache-ledger fold metrics strictly for the requested `session_id`
//! and never substitutes global lifetime totals or another session's records.

use kite_ctx::{ContextEngine, PriceProfile};
use serde_json::{json, Value};

fn empty_session_stats_payload(session_id: &str) -> Value {
    json!({
        "ok": true,
        "hasSessionData": false,
        "sessionId": session_id,
        "requests": 0,
        "rawTokens": 0,
        "compressedTokens": 0,
        "savedTokens": 0,
        "grossTokensSaved": 0,
        "savingsPercent": 0.0,
        "cacheHitPct": 0.0,
        "foldCount": 0,
        "foldsPaidBack": 0,
        "ccrRetrieveCalls": 0,
        "ccrRetrievedTokens": 0,
        "ledgerSamples": 0,
        "ledgerInputTokens": 0,
        "ledgerCachedTokens": 0,
        "topAttributionCause": Value::Null,
    })
}

/// Builds a strictly session-scoped payload from a [`ContextEngine`] instance.
pub fn build_session_context_stats_from_engine(engine: &ContextEngine, session_id: &str) -> Value {
    let clean_id = session_id.trim();
    if clean_id.is_empty() {
        return empty_session_stats_payload("");
    }

    let snap = match engine.ledger().snapshot(Some(clean_id)) {
        Ok(s) => s,
        Err(err) => {
            return json!({
                "ok": false,
                "error": format!("snapshot_failed: {err}"),
            });
        }
    };

    // Guard against any future fallback behavior: only accept rows belonging to `clean_id`.
    let session_matches = snap.active_session_id.as_deref() == Some(clean_id);
    let session = if session_matches {
        Some(&snap.session)
    } else {
        None
    };

    let ledger_report = engine
        .cache_ledger()
        .build_session_report(clean_id, &PriceProfile::default())
        .ok();

    let requests = session.map(|s| s.requests).unwrap_or(0);
    let raw_tokens = session.map(|s| s.raw_tokens).unwrap_or(0);
    let compressed_tokens = session.map(|s| s.compressed_tokens).unwrap_or(0);
    let saved_tokens = session.map(|s| s.tokens_saved).unwrap_or(0);
    let gross_tokens_saved = session.map(|s| s.gross_tokens_saved).unwrap_or(0);
    let savings_percent = session.map(|s| s.savings_percent).unwrap_or(0.0);
    let ccr_retrieve_calls = session.map(|s| s.ccr_retrieve_calls).unwrap_or(0);
    let ccr_retrieved_tokens = session.map(|s| s.ccr_retrieved_tokens).unwrap_or(0);

    let ledger_samples = ledger_report.as_ref().map(|r| r.total_samples).unwrap_or(0);
    let ledger_input_tokens = ledger_report
        .as_ref()
        .map(|r| r.total_input_tokens)
        .unwrap_or(0);
    let ledger_cached_tokens = ledger_report
        .as_ref()
        .map(|r| r.total_cached_tokens)
        .unwrap_or(0);
    let fold_count = ledger_report.as_ref().map(|r| r.folds.len()).unwrap_or(0);
    let folds_paid_back = ledger_report
        .as_ref()
        .map(|r| r.folds.iter().filter(|f| f.paid_back == Some(true)).count())
        .unwrap_or(0);
    let cache_hit_pct = ledger_report
        .as_ref()
        .filter(|r| r.total_samples > 0)
        .map(|r| r.cache_hit_pct)
        .or_else(|| session.filter(|s| s.requests > 0).map(|s| s.cache_hit_rate))
        .unwrap_or(0.0);
    let top_attribution_cause = ledger_report
        .as_ref()
        .and_then(|r| r.attribution_counts.iter().max_by_key(|(_, c)| *c))
        .map(|(cause, _)| cause.as_str().to_string());

    let has_session_data = requests > 0 || ledger_samples > 0 || fold_count > 0;

    json!({
        "ok": true,
        "hasSessionData": has_session_data,
        "sessionId": clean_id,
        "requests": requests,
        "rawTokens": raw_tokens,
        "compressedTokens": compressed_tokens,
        "savedTokens": saved_tokens,
        "grossTokensSaved": gross_tokens_saved,
        "savingsPercent": savings_percent,
        "cacheHitPct": cache_hit_pct,
        "foldCount": fold_count,
        "foldsPaidBack": folds_paid_back,
        "ccrRetrieveCalls": ccr_retrieve_calls,
        "ccrRetrievedTokens": ccr_retrieved_tokens,
        "ledgerSamples": ledger_samples,
        "ledgerInputTokens": ledger_input_tokens,
        "ledgerCachedTokens": ledger_cached_tokens,
        "topAttributionCause": top_attribution_cause,
    })
}

#[tauri::command]
pub async fn fetch_session_context_stats(session_id: String) -> Value {
    tauri::async_runtime::spawn_blocking(move || {
        let clean_id = session_id.trim();
        if clean_id.is_empty() {
            return empty_session_stats_payload("");
        }
        let engine = match crate::context_monitor::shared_context_engine() {
            Ok(e) => e,
            Err(err) => {
                return json!({
                    "ok": false,
                    "error": format!("store_unavailable: {err}"),
                });
            }
        };
        build_session_context_stats_from_engine(&engine, clean_id)
    })
    .await
    .unwrap_or_else(|err| {
        json!({
            "ok": false,
            "error": format!("session_context_stats_join_failed: {err}"),
        })
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use kite_ctx::ledger::LedgerEventInput;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_test_db_path(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "kite-session-ctx-stats-{label}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        dir.join("ctx.db")
    }

    #[test]
    fn empty_session_id_returns_no_data() {
        let db_path = unique_test_db_path("empty");
        let engine = ContextEngine::open(&db_path).expect("open engine");
        let payload = build_session_context_stats_from_engine(&engine, "   ");
        assert_eq!(payload["ok"], true);
        assert_eq!(payload["hasSessionData"], false);
        assert_eq!(payload["savedTokens"], 0);
        assert_eq!(payload["foldCount"], 0);
        drop(engine);
        let _ = db_path.parent().map(std::fs::remove_dir_all);
    }

    #[test]
    fn isolates_metrics_to_requested_session_only() {
        let db_path = unique_test_db_path("isolate");
        let engine = ContextEngine::open(&db_path).expect("open engine");
        engine
            .ledger()
            .record(&LedgerEventInput {
                session_id: "session-a".to_string(),
                agent: "claude".to_string(),
                provider: "anthropic".to_string(),
                model: "claude-sonnet".to_string(),
                category: "exec".to_string(),
                command_or_tool: "cargo test".to_string(),
                raw_tokens: 4_000,
                compressed_tokens: 1_000,
                cache_hit: false,
                overhead_ms: 4,
            })
            .expect("record session-a");

        let alpha = build_session_context_stats_from_engine(&engine, "session-a");
        assert_eq!(alpha["ok"], true);
        assert_eq!(alpha["hasSessionData"], true);
        assert_eq!(alpha["requests"], 1);
        assert_eq!(alpha["savedTokens"], 3_000);
        assert_eq!(alpha["rawTokens"], 4_000);
        assert_eq!(alpha["compressedTokens"], 1_000);

        let beta = build_session_context_stats_from_engine(&engine, "session-b");
        assert_eq!(beta["ok"], true);
        assert_eq!(beta["hasSessionData"], false);
        assert_eq!(beta["requests"], 0);
        assert_eq!(beta["savedTokens"], 0);
        drop(engine);
        let _ = db_path.parent().map(std::fs::remove_dir_all);
    }
}
