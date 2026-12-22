//! Post-settlement token-economy hooks (`CacheLedgerStore` & `ToolPruneStore`).

use serde_json::Value;

/// Returns true when debug/dev builds should suppress autonomous Git Steward handoffs
/// unless explicitly opted in via `KITE_DEV_ALLOW_AUTONOMOUS=1`.
pub(crate) fn should_skip_dev_autonomous_handoff() -> bool {
    cfg!(debug_assertions)
        && std::env::var("KITE_DEV_ALLOW_AUTONOMOUS").as_deref() != Ok("1")
}

/// Resolves the bounded effort for autonomous Git Steward handoff threads (`low` default).
pub(crate) fn resolve_git_steward_handoff_effort(steward: &crate::persist::AgentProfile) -> String {
    steward
        .default_provider_options
        .iter()
        .find(|opt| opt.get("id").and_then(Value::as_str) == Some("effort"))
        .and_then(|opt| opt.get("value"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("low")
        .to_string()
}

/// Records a settled turn's normalized token usage into `kite-ctx`'s `CacheLedgerStore` (fail-open).
pub(crate) fn record_cache_ledger_sample_with_store(
    store: &kite_ctx::store::ContextStore,
    input: &crate::usage_ledger::SettledTurnLedgerInput,
) {
    let fresh = input.input_tokens.max(0) as u64;
    let cached = input.cached_tokens.max(0) as u64;
    let output = input.output_tokens.max(0) as u64;
    if fresh == 0 && cached == 0 && output == 0 {
        return;
    }
    let sample = kite_ctx::cache_ledger::CacheSample {
        at_ms: input.finished_at_unix_ms,
        input_tokens: fresh.saturating_add(cached),
        cached_tokens: cached,
        output_tokens: output,
    };
    let meta = kite_ctx::cache_ledger::SampleMeta {
        model: input.model.clone(),
        provider: Some(input.provider.clone()),
        effort_fp: input.effort.clone(),
        ..Default::default()
    };
    let _ = kite_ctx::cache_ledger::CacheLedgerStore::new(store.clone())
        .record_sample(&input.thread_id, &sample, &meta);
}

/// Folds observed tool calls from a completed Kite thread into `ToolPruneStore::record_session_usage`
/// so `unused_sessions` & `unused_prompts` accumulate in production (fail-open).
pub(crate) fn fold_kite_thread_tool_prune_with_store(
    store: &kite_ctx::store::ContextStore,
    thread_snapshot: &Value,
    provider: &str,
    repo_root: &std::path::Path,
) -> Option<kite_ctx::tool_prune::PruneFoldResult> {
    let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(repo_root);
    let cfg = kite_ctx::economy_config::EconomyConfigStore::new(store.clone())
        .resolve(Some(&repo_key), None)
        .ok()?;
    if !cfg.enabled {
        return None;
    }
    let trace = super::build_session_trace_from_kite_thread(thread_snapshot, "", provider, repo_root);
    let used_tools: std::collections::HashSet<String> = trace
        .tool_calls
        .iter()
        .map(|call| call.name.clone())
        .filter(|name| !name.trim().is_empty())
        .collect();
    kite_ctx::tool_prune::ToolPruneStore::new(store.clone())
        .record_session_usage(
            &repo_key,
            "kite-dispatch",
            "default",
            &used_tools,
            trace.prompts,
            false,
            &cfg,
            kite_ctx::now_unix_secs(),
        )
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn settle_records_cache_ledger_sample_with_normalized_input() {
        let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
        let input = crate::usage_ledger::SettledTurnLedgerInput {
            run_id: "run-cl-1".to_string(),
            thread_id: "thread-cl-1".to_string(),
            thread_title: "Cache test".to_string(),
            workspace_id: None,
            agent_id: None,
            agent_name: None,
            routine_id: None,
            origin: "manual".to_string(),
            provider: "antigravity".to_string(),
            model: Some("gemini-4-hydrogen".to_string()),
            effort: Some("medium".to_string()),
            input_tokens: 1_000,
            output_tokens: 200,
            cached_tokens: 9_000,
            cost_usd: 0.0,
            duration_ms: 1_200,
            is_estimated: false,
            status: "completed".to_string(),
            started_at_unix_ms: 1_000,
            finished_at_unix_ms: 2_200,
        };
        record_cache_ledger_sample_with_store(&store, &input);
        let report = kite_ctx::cache_ledger::CacheLedgerStore::new(store)
            .build_session_report("thread-cl-1", &kite_ctx::cache_ledger::PriceProfile::default())
            .unwrap();
        assert_eq!(report.total_samples, 1);
        assert_eq!(report.total_input_tokens, 10_000);
        assert_eq!(report.total_cached_tokens, 9_000);
        assert_eq!(report.total_output_tokens, 200);
    }

    #[test]
    fn settle_folds_tool_prune_usage_for_unused_catalog_tool() {
        let tmp = std::env::temp_dir().join(format!(
            "kite-settle-tp-test-{}-{}",
            std::process::id(),
            kite_ctx::now_unix_secs()
        ));
        let ws = tmp.join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&ws);
        let mut catalog = std::collections::BTreeMap::new();
        catalog.insert("rare_unused_mcp".to_string(), "rare".to_string());
        kite_ctx::tool_prune::ToolPruneStore::new(store.clone())
            .observe_catalog_at(&repo_key, "kite-dispatch", "default", &catalog, 100)
            .unwrap();

        let thread = json!({
            "id": "tp-main-1",
            "provider": "antigravity",
            "items": [
                { "id": "u1", "kind": "user", "text": "Check status" },
                { "id": "t1", "kind": "tool", "toolName": "read_file", "status": "completed", "text": "ok" }
            ]
        });
        assert!(fold_kite_thread_tool_prune_with_store(&store, &thread, "antigravity", &ws).is_some());
        let rows = kite_ctx::tool_prune::ToolPruneStore::new(store)
            .list_evidence(&repo_key, "kite-dispatch", "default")
            .unwrap();
        let unused = rows.iter().find(|r| r.tool_name == "rare_unused_mcp").unwrap();
        assert_eq!(unused.unused_sessions, 1);
        assert_eq!(unused.unused_prompts, 1);
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
