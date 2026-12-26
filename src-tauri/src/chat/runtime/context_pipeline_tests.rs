use super::*;

fn take_test_thread(tid: &str) -> Value {
    let mut store = threads().lock().unwrap();
    let pos = store
        .iter()
        .position(|t| t.get("id").and_then(Value::as_str) == Some(tid))
        .expect("test thread present");
    store.remove(pos)
}

#[test]
fn begin_compaction_run_tracks_active_thread_and_builds_running_divider() {
    let thread = json!({
        "id": "t-cmp-unit",
        "contextUsage": {
            "window": { "tokens": 1_048_576, "capturedAt": 100 },
            "used": {
                "kind": "estimate",
                "usage": { "inputTokens": 215_000, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0, "outputTokens": 0 },
                "capturedAt": 100
            }
        }
    });
    let item = begin_compaction_run("t-cmp-unit", "run-cmp-1", CompactionTrigger::Auto, &thread);
    assert_eq!(item["kind"], "compaction");
    assert_eq!(item["streaming"], true);
    assert_eq!(item["compaction"]["state"], "running");
    assert_eq!(item["compaction"]["auto"], true);
    assert_eq!(item["compaction"]["tokensBefore"], 215_000);
    assert!(is_compaction_active_for_thread("t-cmp-unit"));

    // Settling removes active lock and returns was_compaction_run = true.
    let was_cmp = on_turn_settled("t-cmp-unit", "run-cmp-1", true, None);
    assert!(was_cmp);
    assert!(!is_compaction_active_for_thread("t-cmp-unit"));
}

#[test]
fn native_compaction_captures_shrunk_post_usage_and_ignores_stale_pre_usage() {
    let tid = format!("t-cmp-post-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-post-{}", Uuid::new_v4().simple());
    let initial_thread = json!({
        "id": tid,
        "items": [],
        "usage": { "inputTokens": 215_000, "contextUsedTokens": 215_000, "contextWindowTokens": 1_048_576 },
        "contextUsage": {
            "window": { "tokens": 1_048_576, "capturedAt": 100 },
            "used": {
                "kind": "estimate",
                "usage": { "inputTokens": 215_000, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0, "outputTokens": 0 },
                "capturedAt": 100
            }
        }
    });
    threads().lock().unwrap().push(initial_thread.clone());

    let _running_divider =
        begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &initial_thread);

    // Stale pre-compaction reading (>= 90% of 215k) must be ignored.
    let stale_usage = UsageReport {
        input_tokens: 210_000,
        output_tokens: 0,
        cached_input_tokens: None,
        context_window_tokens: Some(1_048_576),
        duration_seconds: None,
        context_usage: Some(ContextUsageFacts {
            window: Some(ContextUsageWindow { tokens: 1_048_576, captured_at: 200 }),
            used: Some(ContextUsageUsed::Estimate {
                usage: ContextTokenEstimate { input_tokens: 210_000, ..Default::default() },
                captured_at: 200,
            }),
        }),
        billing_only: false,
    };
    record_usage_event(&tid, &rid, &stale_usage);

    // Genuine shrunk post-compaction usage_update (< 90% of 215k) is captured.
    let shrunk_usage = UsageReport {
        input_tokens: 36_000,
        output_tokens: 0,
        cached_input_tokens: None,
        context_window_tokens: Some(1_048_576),
        duration_seconds: None,
        context_usage: Some(ContextUsageFacts {
            window: Some(ContextUsageWindow { tokens: 1_048_576, captured_at: 300 }),
            used: Some(ContextUsageUsed::Estimate {
                usage: ContextTokenEstimate { input_tokens: 36_000, ..Default::default() },
                captured_at: 300,
            }),
        }),
        billing_only: false,
    };
    record_usage_event(&tid, &rid, &shrunk_usage);

    assert!(on_turn_settled(&tid, &rid, true, None));

    let stored = take_test_thread(&tid);
    assert_eq!(stored["contextUsage"]["used"]["kind"], "estimate");
    assert_eq!(stored["contextUsage"]["used"]["usage"]["inputTokens"], 36_000);
    assert_eq!(stored["contextUsage"]["window"]["tokens"], 1_048_576);
    assert_eq!(stored["usage"]["contextUsedTokens"], 36_000);
    let divider = stored["items"]
        .as_array()
        .and_then(|arr| arr.iter().find(|it| it["kind"] == "compaction"))
        .expect("compaction divider emitted");
    assert_eq!(divider["compaction"]["tokensBefore"], 215_000);
    assert_eq!(divider["compaction"]["tokensAfter"], 36_000);
}

#[test]
fn native_compaction_without_post_usage_update_resolves_from_billing_output_tokens() {
    let tid = format!("t-cmp-billing-out-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-billing-out-{}", Uuid::new_v4().simple());
    let initial_thread = json!({
        "id": tid,
        "provider": "antigravity",
        "items": [],
        "usage": { "inputTokens": 255_048, "contextUsedTokens": 255_048, "contextWindowTokens": 1_048_576 },
        "contextUsage": {
            "window": { "tokens": 1_048_576, "capturedAt": 100 },
            "used": {
                "kind": "estimate",
                "usage": { "inputTokens": 255_048, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0, "outputTokens": 0 },
                "capturedAt": 100
            }
        }
    });
    threads().lock().unwrap().push(initial_thread.clone());

    let _running_divider =
        begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &initial_thread);

    // Stale pre-compaction usage_update during summarizer call.
    let stale_usage = UsageReport {
        input_tokens: 256_108,
        output_tokens: 0,
        cached_input_tokens: None,
        context_window_tokens: Some(1_048_576),
        duration_seconds: None,
        context_usage: Some(ContextUsageFacts {
            window: Some(ContextUsageWindow { tokens: 1_048_576, captured_at: 200 }),
            used: Some(ContextUsageUsed::Estimate {
                usage: ContextTokenEstimate { input_tokens: 256_108, ..Default::default() },
                captured_at: 200,
            }),
        }),
        billing_only: false,
    };
    record_usage_event(&tid, &rid, &stale_usage);

    // Provider result.usage tagged billing_only=true with generated summary output_tokens (no post usage_update).
    let billing_result = UsageReport {
        input_tokens: 2_280,
        output_tokens: 4_298,
        cached_input_tokens: Some(253_828),
        context_window_tokens: Some(1_048_576),
        duration_seconds: None,
        context_usage: None,
        billing_only: true,
    };
    record_usage_event(&tid, &rid, &billing_result);

    assert!(on_turn_settled(&tid, &rid, true, None));

    let stored = take_test_thread(&tid);
    assert_eq!(stored["contextUsage"]["used"]["kind"], "estimate");
    assert_eq!(stored["contextUsage"]["used"]["usage"]["inputTokens"], 4_298);
    assert_eq!(stored["usage"]["contextUsedTokens"], 4_298);
    let divider = stored["items"]
        .as_array()
        .and_then(|arr| arr.iter().find(|it| it["kind"] == "compaction"))
        .expect("compaction divider emitted");
    assert_eq!(divider["compaction"]["tokensBefore"], 255_048);
    assert_eq!(divider["compaction"]["tokensAfter"], 4_298);
}

#[test]
fn claude_context_report_backfills_tokens_after_on_finalized_compact_boundary() {
    let tid = format!("t-cmp-claude-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-claude-{}", Uuid::new_v4().simple());
    let initial_thread = json!({
        "id": tid,
        "provider": "claude",
        "items": [],
        "usage": { "inputTokens": 182_000, "contextUsedTokens": 182_000, "contextWindowTokens": 200_000 },
        "contextUsage": {
            "window": { "tokens": 200_000, "capturedAt": 100 },
            "used": {
                "kind": "estimate",
                "usage": { "inputTokens": 182_000, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0, "outputTokens": 0 },
                "capturedAt": 100
            }
        }
    });
    threads().lock().unwrap().push(initial_thread.clone());

    let _running_divider =
        begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &initial_thread);

    // 1. Claude compact_boundary arrives without post_tokens.
    observe_provider_frame(
        &tid,
        &rid,
        &json!({
            "type": "system",
            "subtype": "compact_boundary",
            "compact_metadata": { "pre_tokens": 182_000 }
        }),
    );

    // 2. Claude get_context_usage Report arrives right before TurnEnded.
    observe_provider_frame(
        &tid,
        &rid,
        &json!({
            "model": "claude-sonnet-5-5",
            "totalTokens": 28_400,
            "rawMaxTokens": 200_000,
            "percentage": 14,
            "isAutoCompactEnabled": true,
            "autoCompactThreshold": 160_000,
            "categories": [{ "name": "Messages", "tokens": 12_000 }]
        }),
    );

    assert!(on_turn_settled(&tid, &rid, true, None));

    let stored = take_test_thread(&tid);
    assert_eq!(stored["contextUsage"]["used"]["kind"], "report");
    assert_eq!(stored["contextUsage"]["used"]["usedTokens"], 28_400);
    let divider = stored["items"]
        .as_array()
        .and_then(|arr| arr.iter().find(|it| it["kind"] == "compaction"))
        .expect("compaction divider emitted");
    assert_eq!(divider["compaction"]["tokensBefore"], 182_000);
    assert_eq!(divider["compaction"]["tokensAfter"], 28_400);
}

#[test]
fn codex_compaction_boundary_backfills_from_billing_output_tokens_on_settle() {
    let tid = format!("t-cmp-codex-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-codex-{}", Uuid::new_v4().simple());
    let initial_thread = json!({
        "id": tid,
        "provider": "codex",
        "items": [],
        "usage": { "inputTokens": 190_000, "contextUsedTokens": 190_000, "contextWindowTokens": 200_000 },
        "contextUsage": {
            "window": { "tokens": 200_000, "capturedAt": 100 },
            "used": {
                "kind": "estimate",
                "usage": { "inputTokens": 190_000, "cacheCreationInputTokens": 0, "cacheReadInputTokens": 0, "outputTokens": 0 },
                "capturedAt": 100
            }
        }
    });
    threads().lock().unwrap().push(initial_thread.clone());

    let _running_divider =
        begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &initial_thread);

    observe_provider_frame(
        &tid,
        &rid,
        &json!({ "method": "thread/compacted", "params": {} }),
    );
    let billing_result = UsageReport {
        input_tokens: 1_500,
        output_tokens: 3_800,
        cached_input_tokens: None,
        context_window_tokens: Some(200_000),
        duration_seconds: None,
        context_usage: None,
        billing_only: true,
    };
    record_usage_event(&tid, &rid, &billing_result);

    assert!(on_turn_settled(&tid, &rid, true, None));

    let stored = take_test_thread(&tid);
    assert_eq!(stored["contextUsage"]["used"]["kind"], "estimate");
    assert_eq!(stored["contextUsage"]["used"]["usage"]["inputTokens"], 3_800);
    let divider = stored["items"]
        .as_array()
        .and_then(|arr| arr.iter().find(|it| it["kind"] == "compaction"))
        .expect("compaction divider emitted");
    assert_eq!(divider["compaction"]["tokensBefore"], 190_000);
    assert_eq!(divider["compaction"]["tokensAfter"], 3_800);
}

#[test]
fn summary_exposes_compacting_metadata_without_hiding_runtime_status() {
    let tid = format!("t-cmp-sum-{}", Uuid::new_v4().simple());
    let rid = format!("run-cmp-sum-{}", Uuid::new_v4().simple());
    let thread_doc = json!({
        "id": tid,
        "title": "Long session",
        "provider": "antigravity",
        "status": "running",
        "unread": false,
        "items": [
            { "id": "u1", "kind": "user", "text": "Hello", "streaming": false, "createdAtUnixMs": 100 }
        ],
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200
    });
    assert_eq!(active_compaction_trigger_for_thread(&tid), None);
    let _divider = begin_compaction_run(&tid, &rid, CompactionTrigger::Auto, &thread_doc);
    assert_eq!(active_compaction_trigger_for_thread(&tid), Some("auto"));

    let summary = crate::chat::threads::summary_of_with_session(&thread_doc, (true, "warm".into()))
        .expect("summary built");
    assert_eq!(summary["status"], json!("running"));
    assert_eq!(summary["isCompacting"], json!(true));
    assert_eq!(summary["compactionTrigger"], json!("auto"));
    assert_eq!(summary["isSettled"], json!(true));

    assert!(on_turn_settled(&tid, &rid, true, None));
    assert_eq!(active_compaction_trigger_for_thread(&tid), None);
    let settled_summary =
        crate::chat::threads::summary_of_with_session(&thread_doc, (true, "warm".into()))
            .expect("summary built");
    assert_eq!(settled_summary["isCompacting"], json!(false));
    assert!(settled_summary["compactionTrigger"].is_null());
}
