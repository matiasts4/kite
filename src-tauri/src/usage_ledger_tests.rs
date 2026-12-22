use super::*;

fn open_test_db() -> Connection {
    let conn = Connection::open_in_memory().expect("in-memory sqlite");
    conn.execute_batch(
        "CREATE TABLE turn_usage_ledger (
            run_id TEXT PRIMARY KEY,
            thread_id TEXT NOT NULL,
            thread_title TEXT NOT NULL DEFAULT '',
            workspace_id TEXT,
            agent_id TEXT,
            agent_name TEXT,
            routine_id TEXT,
            origin TEXT NOT NULL DEFAULT 'manual',
            provider TEXT NOT NULL DEFAULT 'unknown',
            model TEXT,
            effort TEXT,
            input_tokens INTEGER NOT NULL DEFAULT 0,
            output_tokens INTEGER NOT NULL DEFAULT 0,
            cached_tokens INTEGER NOT NULL DEFAULT 0,
            total_tokens INTEGER NOT NULL DEFAULT 0,
            cost_usd REAL NOT NULL DEFAULT 0.0,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            is_estimated INTEGER NOT NULL DEFAULT 0,
            quota_delta_pct REAL NOT NULL DEFAULT 0.0,
            status TEXT NOT NULL DEFAULT 'completed',
            started_at_unix_ms INTEGER NOT NULL,
            finished_at_unix_ms INTEGER NOT NULL,
            day_utc TEXT NOT NULL
        );
        CREATE TABLE quota_delta_ledger (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            provider TEXT NOT NULL,
            window_name TEXT NOT NULL,
            prev_used_pct REAL NOT NULL,
            next_used_pct REAL NOT NULL,
            delta_pct REAL NOT NULL,
            prev_poll_ms INTEGER NOT NULL,
            curr_poll_ms INTEGER NOT NULL,
            attributed_runs INTEGER NOT NULL DEFAULT 0,
            day_utc TEXT NOT NULL
        );",
    )
    .expect("schema");
    conn
}

#[test]
fn canonical_provider_preserves_antigravity_and_normalizes_aliases() {
    assert_eq!(canonical_provider("antigravity"), "antigravity");
    assert_eq!(canonical_provider("agy"), "antigravity");
    assert_eq!(canonical_provider("claude-code"), "claude");
    assert_eq!(canonical_provider("open-code"), "opencode");
    assert_eq!(canonical_provider("Codex"), "codex");
    assert_eq!(canonical_provider(""), "unknown");
}

#[test]
fn classify_turn_origin_distinguishes_routine_swarm_subagent_autonomous_and_manual() {
    let base = json!({ "id": "t1" });
    assert_eq!(classify_turn_origin(&base, None), "manual");
    assert_eq!(classify_turn_origin(&base, Some("routine-1")), "routine");
    assert_eq!(classify_turn_origin(&json!({ "id": "t2", "swarmId": "sw-1" }), None), "swarm");
    assert_eq!(classify_turn_origin(&json!({ "id": "t3", "parentThreadId": "t1" }), None), "subagent");
    assert_eq!(classify_turn_origin(&json!({ "id": "t4", "startedByAgent": true }), None), "autonomous");
}

#[test]
fn format_day_with_tz_respects_local_timezone_offset() {
    let ms = 1_797_039_000_000_i64;
    assert_eq!(format_day_with_tz(ms, 0), "2026-12-12");
    assert_eq!(format_day_with_tz(ms, 180), "2026-12-11");
}

#[test]
fn record_settled_turn_is_idempotent_and_attributes_quota_delta_proportionally() {
    let conn = open_test_db();
    let t0 = 1_797_000_000_000_i64;

    let run_a = SettledTurnLedgerInput {
        run_id: "run-a".to_string(),
        thread_id: "thread-a".to_string(),
        thread_title: "Refactor auth".to_string(),
        workspace_id: Some("ws-1".to_string()),
        agent_id: Some("agent-1".to_string()),
        agent_name: Some("Sentinel".to_string()),
        routine_id: Some("rt-1".to_string()),
        origin: "routine".to_string(),
        provider: "claude".to_string(),
        model: Some("claude-sonnet-4".to_string()),
        effort: None,
        input_tokens: 3000,
        output_tokens: 1000,
        cached_tokens: 0,
        cost_usd: 0.04,
        duration_ms: 42_000,
        is_estimated: false,
        status: "completed".to_string(),
        started_at_unix_ms: t0 + 1_000,
        finished_at_unix_ms: t0 + 43_000,
    };
    let run_b = SettledTurnLedgerInput {
        run_id: "run-b".to_string(),
        thread_id: "thread-b".to_string(),
        thread_title: "Quick question".to_string(),
        workspace_id: Some("ws-1".to_string()),
        agent_id: None,
        agent_name: None,
        routine_id: None,
        origin: "manual".to_string(),
        provider: "claude".to_string(),
        model: Some("claude-sonnet-4".to_string()),
        effort: None,
        input_tokens: 1000,
        output_tokens: 1000,
        cached_tokens: 0,
        cost_usd: 0.02,
        duration_ms: 10_000,
        is_estimated: false,
        status: "completed".to_string(),
        started_at_unix_ms: t0 + 20_000,
        finished_at_unix_ms: t0 + 30_000,
    };

    record_settled_turn_in_conn(&conn, &run_a).unwrap();
    record_settled_turn_in_conn(&conn, &run_a).unwrap();
    record_settled_turn_in_conn(&conn, &run_b).unwrap();

    let count: i64 = conn.query_row("SELECT COUNT(*) FROM turn_usage_ledger", [], |r| r.get(0)).unwrap();
    assert_eq!(count, 2);

    let attributed = attribute_quota_delta_in_conn(&conn, "claude-code", "5h", 10.0, 20.0, t0, t0 + 60_000).unwrap();
    assert_eq!(attributed, 2);

    let reset_attr = attribute_quota_delta_in_conn(&conn, "claude", "5h", 20.0, 0.0, t0 + 60_000, t0 + 120_000).unwrap();
    assert_eq!(reset_attr, 0);

    let delta_a: f64 = conn.query_row("SELECT quota_delta_pct FROM turn_usage_ledger WHERE run_id = 'run-a'", [], |r| r.get(0)).unwrap();
    let delta_b: f64 = conn.query_row("SELECT quota_delta_pct FROM turn_usage_ledger WHERE run_id = 'run-b'", [], |r| r.get(0)).unwrap();
    assert!((delta_a - 6.0).abs() < 0.01, "delta_a={delta_a}");
    assert!((delta_b - 4.0).abs() < 0.01, "delta_b={delta_b}");

    let mut agent_meta = HashMap::new();
    agent_meta.insert(
        "agent-1".to_string(),
        AgentLiveMeta {
            name: "Sentinel Prime".to_string(),
            engine: "claude".to_string(),
            avatar: Some("shield".to_string()),
        },
    );

    let report = build_quota_consumption_report(
        &conn,
        &[],
        &agent_meta,
        &QuotaConsumptionReportRequest {
            period: "30d".to_string(),
            provider: "all".to_string(),
            origin: "all".to_string(),
            tz_offset_minutes: 0,
        },
        t0 + 120_000,
    );

    assert_eq!(report["summary"]["totalTokens"], 6000);
    assert_eq!(report["summary"]["autonomousTokens"], 4000);
    assert_eq!(report["summary"]["manualTokens"], 2000);
    assert_eq!(report["summary"]["totalQuotaDeltaPct"], 10.0);

    let agents_arr = report["agents"].as_array().unwrap();
    assert_eq!(agents_arr.len(), 2);
    assert_eq!(agents_arr[0]["agentName"], "Sentinel Prime");
    assert_eq!(agents_arr[0]["quotaDeltaPct"], 6.0);
    assert_eq!(agents_arr[0]["routineTokens"], 4000);

    let auto_report = build_quota_consumption_report(
        &conn,
        &[],
        &agent_meta,
        &QuotaConsumptionReportRequest {
            period: "30d".to_string(),
            provider: "all".to_string(),
            origin: "autonomous".to_string(),
            tz_offset_minutes: 0,
        },
        t0 + 120_000,
    );
    assert_eq!(auto_report["summary"]["totalTokens"], 4000);
    assert_eq!(auto_report["threads"].as_array().unwrap().len(), 1);
}

#[test]
fn legacy_thread_fallback_never_invents_fake_tokens_and_splits_by_item_day() {
    let conn = open_test_db();
    let day1_ms = 1_796_950_000_000_i64;
    let day2_ms = day1_ms + 86_400_000;

    let empty_legacy = json!({
        "id": "t-empty",
        "title": "Empty chat",
        "provider": "antigravity",
        "items": [],
        "usage": { "inputTokens": 0, "outputTokens": 0, "costUsd": 0.0 },
        "updatedAtUnixMs": day2_ms
    });
    let multi_day_legacy = json!({
        "id": "t-multi",
        "title": "Long Antigravity session",
        "provider": "antigravity",
        "profileId": "agent-argos",
        "startedByAgent": true,
        "items": [
            { "kind": "user", "text": "a".repeat(400), "createdAtUnixMs": day1_ms },
            { "kind": "assistant", "text": "b".repeat(800), "createdAtUnixMs": day1_ms + 5000 },
            { "kind": "user", "text": "c".repeat(200), "createdAtUnixMs": day2_ms },
            { "kind": "assistant", "text": "d".repeat(200), "createdAtUnixMs": day2_ms + 5000 }
        ],
        "usage": { "inputTokens": 500, "outputTokens": 300, "costUsd": 0.0 },
        "updatedAtUnixMs": day2_ms + 5000
    });

    let report = build_quota_consumption_report(
        &conn,
        &[empty_legacy, multi_day_legacy],
        &HashMap::new(),
        &QuotaConsumptionReportRequest {
            period: "30d".to_string(),
            provider: "all".to_string(),
            origin: "all".to_string(),
            tz_offset_minutes: 0,
        },
        day2_ms + 60_000,
    );

    let threads_arr = report["threads"].as_array().unwrap();
    assert_eq!(threads_arr.len(), 1);
    assert_eq!(threads_arr[0]["threadId"], "t-multi");
    assert_eq!(threads_arr[0]["provider"], "antigravity");
    assert_eq!(threads_arr[0]["origin"], "autonomous");
    assert_eq!(report["summary"]["totalTokens"], 1100);
    assert_eq!(report["days"].as_array().unwrap().len(), 2);
}

#[test]
fn record_settled_turn_persists_effort_and_catches_up_unattributed_quota_delta() {
    let conn = open_test_db();
    let t0 = 1_797_000_000_000_i64;

    let attributed_initial = attribute_quota_delta_in_conn(&conn, "antigravity", "primary", 10.0, 14.5, t0, t0 + 30_000).unwrap();
    assert_eq!(attributed_initial, 0);

    let run = SettledTurnLedgerInput {
        run_id: "run-catchup-1".to_string(),
        thread_id: "thread-catchup-1".to_string(),
        thread_title: "Long turn".to_string(),
        workspace_id: None,
        agent_id: None,
        agent_name: None,
        routine_id: None,
        origin: "manual".to_string(),
        provider: "antigravity".to_string(),
        model: Some("gemini-4-hydrogen".to_string()),
        effort: Some("high".to_string()),
        input_tokens: 1_000,
        output_tokens: 200,
        cached_tokens: 4_000,
        cost_usd: 0.0,
        duration_ms: 45_000,
        is_estimated: false,
        status: "completed".to_string(),
        started_at_unix_ms: t0 + 5_000,
        finished_at_unix_ms: t0 + 50_000,
    };
    record_settled_turn_in_conn(&conn, &run).unwrap();
    record_settled_turn_in_conn(&conn, &run).unwrap();

    let (effort, quota_delta): (Option<String>, f64) = conn
        .query_row(
            "SELECT effort, quota_delta_pct FROM turn_usage_ledger WHERE run_id = 'run-catchup-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(effort.as_deref(), Some("high"));
    assert!((quota_delta - 4.5).abs() < 0.01, "quota_delta={quota_delta}");

    let attr_runs: i64 = conn.query_row("SELECT attributed_runs FROM quota_delta_ledger LIMIT 1", [], |r| r.get(0)).unwrap();
    assert_eq!(attr_runs, 1);
}

#[test]
fn report_computes_efficiency_metrics_and_alerts() {
    let conn = open_test_db();
    let t0 = 1_797_000_000_000_i64;

    for i in 0..10 {
        let run = SettledTurnLedgerInput {
            run_id: format!("run-eff-{i}"),
            thread_id: format!("sub-eff-{i}"),
            thread_title: format!("Subtask {i}"),
            workspace_id: None,
            agent_id: None,
            agent_name: None,
            routine_id: None,
            origin: "subagent".to_string(),
            provider: "antigravity".to_string(),
            model: Some("gemini-4-hydrogen".to_string()),
            effort: Some("xhigh".to_string()),
            input_tokens: 1_000,
            output_tokens: 100,
            cached_tokens: 1_000,
            cost_usd: 0.0,
            duration_ms: 5_000,
            is_estimated: false,
            status: "completed".to_string(),
            started_at_unix_ms: t0 + (i * 10_000),
            finished_at_unix_ms: t0 + (i * 10_000) + 5_000,
        };
        record_settled_turn_in_conn(&conn, &run).unwrap();
    }

    attribute_quota_delta_in_conn(&conn, "codex", "primary", 5.0, 7.25, t0, t0 + 1_000).unwrap();

    let report = build_quota_consumption_report(
        &conn,
        &[],
        &HashMap::new(),
        &QuotaConsumptionReportRequest {
            period: "30d".to_string(),
            provider: "all".to_string(),
            origin: "all".to_string(),
            tz_offset_minutes: 0,
        },
        t0 + 200_000,
    );

    assert_eq!(report["summary"]["cacheHitPct"], 50.0);
    assert_eq!(report["summary"]["effectiveTokens"], 16000.0);
    assert_eq!(report["summary"]["avgFreshTokensPerTurn"], 1000);
    assert_eq!(report["summary"]["subagentAvgTurnsPerThread"], 1.0);
    assert_eq!(report["summary"]["highEffortSharePct"], 100.0);
    assert_eq!(report["summary"]["unattributedQuotaPct"], 2.25);

    let thread0 = &report["threads"].as_array().unwrap()[0];
    assert_eq!(thread0["effort"], "xhigh");
    assert_eq!(thread0["cacheHitPct"], 50.0);
    assert_eq!(thread0["effectiveTokens"], 1600.0);

    let alerts = report["efficiencyAlerts"].as_array().unwrap();
    let kinds: Vec<&str> = alerts.iter().filter_map(|a| a.get("kind").and_then(Value::as_str)).collect();
    assert!(kinds.contains(&"low_cache_hit"), "kinds={kinds:?}");
    assert!(kinds.contains(&"subagent_cold_churn"), "kinds={kinds:?}");
    assert!(kinds.contains(&"high_effort_autonomous"), "kinds={kinds:?}");
}
