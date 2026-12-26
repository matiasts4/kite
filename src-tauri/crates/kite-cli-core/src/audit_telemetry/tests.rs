use super::config::{
    invalidate_toggle_cache, is_audit_enabled, set_audit_enabled, ENV_AUDIT_CONFIG_PATH,
    ENV_AUDIT_DB_PATH, ENV_AUDIT_TELEMETRY,
};
use super::store::{clear_audit_db, inspect_audit_db_status};
use super::types::{CompactionAuditEvent, SpaceAuditEvent};
use super::{record_compaction_event, record_space_event};
use std::sync::{Mutex, OnceLock};

fn env_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

struct EnvGuard {
    saved: Vec<(&'static str, Option<String>)>,
}

impl EnvGuard {
    fn new(pairs: &[(&'static str, Option<&str>)]) -> Self {
        let mut saved = Vec::with_capacity(pairs.len());
        for (k, v) in pairs {
            saved.push((*k, std::env::var(k).ok()));
            match v {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
        invalidate_toggle_cache();
        Self { saved }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (k, prev) in &self.saved {
            match prev {
                Some(val) => std::env::set_var(k, val),
                None => std::env::remove_var(k),
            }
        }
        invalidate_toggle_cache();
    }
}

fn sample_compaction(id: &str) -> CompactionAuditEvent {
    CompactionAuditEvent::new(
        id,
        "thread-1",
        "antigravity",
        Some("gemini-neon".to_string()),
        "auto",
        "native",
        "compacted",
        Some(200_000),
        Some(18_000),
        "wire",
        1_250,
        4,
        2,
        None,
        1_798_285_000_000,
    )
}

fn sample_space(id: &str) -> SpaceAuditEvent {
    SpaceAuditEvent {
        event_id: id.to_string(),
        backend: "kite_space".to_string(),
        operation: "begin".to_string(),
        origin: "swarm".to_string(),
        tx_id: Some("tx-abc".to_string()),
        repo_key: Some("kite".to_string()),
        duration_ms: 42,
        reused_warm_slot: Some(true),
        strategy: Some("warm-pool".to_string()),
        outcome: "ok".to_string(),
        files_changed: 0,
        dirty_files: 0,
        path_overlaps: 0,
        contract_overlaps: 0,
        symbol_conflicts: 0,
        public_deltas: 0,
        slot_recycled: None,
        error_code: None,
        created_at_ms: 1_798_285_001_000,
    }
}

#[test]
fn disabled_by_default_performs_zero_db_opens_or_writes() {
    let _guard_lock = env_lock().lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cfg_path = dir.path().join("audit-telemetry.json");
    let db_path = dir.path().join("audit-telemetry.db");
    let _env = EnvGuard::new(&[
        (ENV_AUDIT_TELEMETRY, None),
        (ENV_AUDIT_CONFIG_PATH, Some(cfg_path.to_str().unwrap())),
        (ENV_AUDIT_DB_PATH, Some(db_path.to_str().unwrap())),
    ]);

    assert!(!is_audit_enabled(), "fresh config should default to disabled");
    record_compaction_event(sample_compaction("cmp-off-1"));
    record_space_event(sample_space("spc-off-1"));

    assert!(
        !db_path.exists(),
        "disabled fast-path must never create audit-telemetry.db"
    );
    let status = inspect_audit_db_status();
    assert!(!status.enabled);
    assert!(!status.db_exists);
    assert_eq!(status.compaction_events, 0);
    assert_eq!(status.space_events, 0);
}

#[test]
fn toggle_on_record_off_clear_preserves_siblings() {
    let _guard_lock = env_lock().lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cfg_path = dir.path().join("audit-telemetry.json");
    let db_path = dir.path().join("audit-telemetry.db");
    let sibling_db = dir.path().join("kite.sqlite");
    std::fs::write(&sibling_db, b"do-not-touch").unwrap();

    let _env = EnvGuard::new(&[
        (ENV_AUDIT_TELEMETRY, None),
        (ENV_AUDIT_CONFIG_PATH, Some(cfg_path.to_str().unwrap())),
        (ENV_AUDIT_DB_PATH, Some(db_path.to_str().unwrap())),
    ]);

    set_audit_enabled(true).unwrap();
    assert!(is_audit_enabled());
    record_compaction_event(sample_compaction("cmp-on-1"));
    record_space_event(sample_space("spc-on-1"));

    set_audit_enabled(false).unwrap();
    assert!(!is_audit_enabled());
    record_compaction_event(sample_compaction("cmp-after-off"));
    record_space_event(sample_space("spc-after-off"));

    let status = inspect_audit_db_status();
    assert!(!status.enabled);
    assert!(status.db_exists);
    assert_eq!(status.compaction_events, 1);
    assert_eq!(status.space_events, 1);
    assert_eq!(status.oldest_event_ms, Some(1_798_285_000_000));
    assert_eq!(status.newest_event_ms, Some(1_798_285_001_000));

    let cleared = clear_audit_db().unwrap();
    assert!(cleared);
    assert!(!db_path.exists());
    assert!(sibling_db.exists(), "clear must never touch sibling DBs");
    assert_eq!(std::fs::read(&sibling_db).unwrap(), b"do-not-touch");
}

#[test]
fn env_override_takes_precedence_over_disk_config() {
    let _guard_lock = env_lock().lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let cfg_path = dir.path().join("audit-telemetry.json");
    let db_path = dir.path().join("audit-telemetry.db");

    {
        let _env = EnvGuard::new(&[
            (ENV_AUDIT_TELEMETRY, None),
            (ENV_AUDIT_CONFIG_PATH, Some(cfg_path.to_str().unwrap())),
            (ENV_AUDIT_DB_PATH, Some(db_path.to_str().unwrap())),
        ]);
        set_audit_enabled(true).unwrap();
    }

    let _env_off = EnvGuard::new(&[
        (ENV_AUDIT_TELEMETRY, Some("0")),
        (ENV_AUDIT_CONFIG_PATH, Some(cfg_path.to_str().unwrap())),
        (ENV_AUDIT_DB_PATH, Some(db_path.to_str().unwrap())),
    ]);
    assert!(!is_audit_enabled());
    record_space_event(sample_space("spc-env-blocked"));
    assert!(!db_path.exists());
}

fn create_synthetic_kite_db(path: &std::path::Path, now_ms: i64) {
    let conn = rusqlite::Connection::open(path).unwrap();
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
    .unwrap();

    // Provider 'antigravity': 4 turns totaling 316_000 eff tokens across 4.0% attributed quota.
    // Simulate coarse integer-step quantization: r1 & r3 have qdelta=0.0, while step-crossing r2 & r4
    // receive 3.0% and 1.0%. Full-window calibration MUST stay unbiased: 316_000 / 4.0% = 79_000 eff/1%!
    for (run_id, ts, inp, cache, out, qdelta) in [
        ("r1", now_ms - 90_000, 100_000i64, 100_000i64, 2_000i64, 0.0f64),
        ("r2", now_ms - 70_000, 100_000, 100_000, 2_000, 3.0),
        ("r3", now_ms - 30_000, 20_000, 80_000, 2_000, 0.0),
        ("r4", now_ms - 10_000, 20_000, 80_000, 2_000, 1.0),
    ] {
        let total = inp + cache + out;
        conn.execute(
            "INSERT INTO turn_usage_ledger (
                run_id, thread_id, origin, provider, input_tokens, output_tokens, cached_tokens,
                total_tokens, cost_usd, duration_ms, is_estimated, quota_delta_pct,
                started_at_unix_ms, finished_at_unix_ms, day_utc
            ) VALUES (?1, 't-comp', 'manual', 'antigravity', ?2, ?3, ?4, ?5, 0.25, 4000, 0, ?6, ?7, ?8, '2026-12-26')",
            rusqlite::params![run_id, inp, out, cache, total, qdelta, ts - 4000, ts],
        )
        .unwrap();
    }
    // 3 positive delta windows for antigravity (CALIBRATED) + 1 unattributed external drop (1.0%)
    for (i, (delta, runs)) in [(1.5f64, 1i64), (1.5, 1), (1.0, 2), (1.0, 0)]
        .into_iter()
        .enumerate()
    {
        conn.execute(
            "INSERT INTO quota_delta_ledger (
                provider, window_name, prev_used_pct, next_used_pct, delta_pct,
                prev_poll_ms, curr_poll_ms, attributed_runs, day_utc
            ) VALUES ('antigravity', 'primary', 10.0, 11.0, ?1, ?2, ?3, ?4, '2026-12-26')",
            rusqlite::params![
                delta,
                now_ms - 100_000 + (i as i64 * 20_000),
                now_ms - 80_000 + (i as i64 * 20_000),
                runs
            ],
        )
        .unwrap();
    }

    // Provider 'codex': 1 turn, 0 quota deltas -> UNCALIBRATED.
    conn.execute(
        "INSERT INTO turn_usage_ledger (
            run_id, thread_id, origin, provider, input_tokens, output_tokens, cached_tokens,
            total_tokens, cost_usd, duration_ms, is_estimated, quota_delta_pct,
            started_at_unix_ms, finished_at_unix_ms, day_utc
        ) VALUES ('r-codex', 't-sub', 'subagent', 'codex', 50000, 1000, 10000, 61000, 0.1, 2000, 0, 0.0, ?1, ?2, '2026-12-26')",
        rusqlite::params![now_ms - 5000, now_ms - 2000],
    )
    .unwrap();
}

fn create_synthetic_ctx_db(path: &std::path::Path, now_ms: i64) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.execute_batch(
        "CREATE TABLE ledger_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            agent TEXT NOT NULL,
            provider TEXT NOT NULL,
            model TEXT NOT NULL,
            category TEXT NOT NULL,
            command_or_tool TEXT NOT NULL,
            raw_tokens INTEGER NOT NULL,
            compressed_tokens INTEGER NOT NULL,
            tokens_saved INTEGER NOT NULL,
            cache_hit INTEGER NOT NULL,
            overhead_ms INTEGER NOT NULL,
            effective_tokens REAL,
            overhead_kind TEXT,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE cache_ledger_lines (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            at_ms INTEGER NOT NULL,
            input_tokens INTEGER NOT NULL,
            cached_tokens INTEGER NOT NULL,
            output_tokens INTEGER NOT NULL,
            new_content INTEGER NOT NULL,
            comp_repay INTEGER NOT NULL,
            ttl_repay INTEGER NOT NULL,
            primary_cause TEXT
        );
        CREATE TABLE cache_ledger_folds (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            session_id TEXT NOT NULL,
            fold_seq INTEGER NOT NULL,
            block_id TEXT NOT NULL,
            at_ms INTEGER NOT NULL,
            removed_tokens INTEGER NOT NULL,
            summary_tokens INTEGER NOT NULL,
            repay_tokens INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE browser_cost_runs (
            session_id TEXT PRIMARY KEY,
            tokens_saved INTEGER NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE loop_guard_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            shadow INTEGER NOT NULL,
            created_at INTEGER NOT NULL
        );
        CREATE TABLE tool_prune_applied (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            status TEXT NOT NULL
        );
        CREATE TABLE repo_env_facts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            state TEXT NOT NULL
        );",
    )
    .unwrap();
    let now_s = now_ms / 1000;
    // Gross saved on antigravity = 100_000 (batch_search) + 80_000 (read_cache) = 180_000
    // CCR retrieved = 15_000, Overhead = 7_000 -> Net saved = 158_000 (= exactly 2.00% of 79_000/1%!)
    conn.execute(
        "INSERT INTO ledger_events (session_id, agent, provider, model, category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at)
         VALUES ('s1', 'kite', 'antigravity', 'neon', 'search', 'kite_batch_search', 120000, 20000, 100000, 1, 12, ?1)",
        rusqlite::params![now_s - 60],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO ledger_events (session_id, agent, provider, model, category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at)
         VALUES ('s1', 'kite', 'antigravity', 'neon', 'read', 'read_cache', 90000, 10000, 80000, 1, 4, ?1)",
        rusqlite::params![now_s - 50],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO ledger_events (session_id, agent, provider, model, category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at)
         VALUES ('s1', 'kite', 'antigravity', 'neon', 'ccr', 'retrieve', 15000, 15000, 0, 0, 2, ?1)",
        rusqlite::params![now_s - 40],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO ledger_events (session_id, agent, provider, model, category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, effective_tokens, created_at)
         VALUES ('s1', 'kite', 'antigravity', 'neon', 'overhead', 'overhead:nudge', 7000, 7000, 0, 0, 3, 7000.0, ?1)",
        rusqlite::params![now_s - 30],
    )
    .unwrap();
    // Non-LLM caller provider='kite' must fold into unscoped_provider_saved_tokens, not create a fake provider row!
    conn.execute(
        "INSERT INTO ledger_events (session_id, agent, provider, model, category, command_or_tool, raw_tokens, compressed_tokens, tokens_saved, cache_hit, overhead_ms, created_at)
         VALUES ('s1', 'kite', 'kite', 'default', 'command', 'cargo', 50000, 10000, 40000, 0, 5, ?1)",
        rusqlite::params![now_s - 25],
    )
    .unwrap();
    // In cache_ledger_lines, input_tokens (100_000) ALREADY includes cached_tokens (80_000) -> 80.0% hit rate!
    conn.execute(
        "INSERT INTO cache_ledger_lines (session_id, seq, at_ms, input_tokens, cached_tokens, output_tokens, new_content, comp_repay, ttl_repay, primary_cause)
         VALUES ('s1', 1, ?1, 100000, 80000, 1000, 15000, 3000, 2000, 'compaction_repay')",
        rusqlite::params![now_ms - 20_000],
    )
    .unwrap();
    conn.execute(
        "INSERT INTO cache_ledger_folds (session_id, fold_seq, block_id, at_ms, removed_tokens, summary_tokens, repay_tokens)
         VALUES ('s1', 1, 'b1', ?1, 40000, 4000, 3000)",
        rusqlite::params![now_ms - 15_000],
    )
    .unwrap();
}

#[test]
fn report_correlates_empirical_quota_calibration_compactions_and_spaces() {
    let _guard_lock = env_lock().lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let kite_db = dir.path().join("kite.sqlite");
    let ctx_db = dir.path().join("ctx.db");
    let audit_db = dir.path().join("audit-telemetry.db");
    let cfg_path = dir.path().join("audit-telemetry.json");
    let now_ms = super::config::now_unix_ms();

    create_synthetic_kite_db(&kite_db, now_ms);
    create_synthetic_ctx_db(&ctx_db, now_ms);

    let _env = EnvGuard::new(&[
        (ENV_AUDIT_TELEMETRY, None),
        (ENV_AUDIT_CONFIG_PATH, Some(cfg_path.to_str().unwrap())),
        (ENV_AUDIT_DB_PATH, Some(audit_db.to_str().unwrap())),
    ]);
    set_audit_enabled(true).unwrap();

    // Record compaction right between r2 (now-70s) and r3 (now-30s)
    record_compaction_event(CompactionAuditEvent::new(
        "cmp-1",
        "t-comp",
        "antigravity",
        Some("gemini-neon".to_string()),
        "auto",
        "native",
        "compacted",
        Some(200_000),
        Some(20_000),
        "wire",
        1_800,
        0,
        0,
        None,
        now_ms - 50_000,
    ));

    // Record KiteSpace warm/cold begins, semantic overlap catch, and land
    for (id, op, warm, dur, sym_conf, outcome, recycled) in [
        ("sp-1", "begin", Some(true), 35u64, 0u64, "ok", None),
        ("sp-2", "begin", Some(false), 620, 0, "ok", None),
        ("sp-3", "begin", Some(false), 710, 0, "ok", None),
        ("sp-4", "check_overlap", None, 18, 2, "conflict", None),
        ("sp-5", "land", None, 190, 0, "ok", Some(true)),
    ] {
        record_space_event(SpaceAuditEvent {
            event_id: id.to_string(),
            backend: "kite_space".to_string(),
            operation: op.to_string(),
            origin: "swarm".to_string(),
            tx_id: Some("tx-1".to_string()),
            repo_key: Some("kite".to_string()),
            duration_ms: dur,
            reused_warm_slot: warm,
            strategy: Some("warm-pool".to_string()),
            outcome: outcome.to_string(),
            files_changed: if op == "land" { 3 } else { 0 },
            dirty_files: 0,
            path_overlaps: 0,
            contract_overlaps: 0,
            symbol_conflicts: sym_conf,
            public_deltas: if op == "check_overlap" { 1 } else { 0 },
            slot_recycled: recycled,
            error_code: None,
            created_at_ms: now_ms - 25_000,
        });
    }

    let opts = super::AuditReportOptions {
        days: Some(7),
        provider_filter: None,
        kite_db_override: Some(kite_db),
        ctx_db_override: Some(ctx_db),
        audit_db_override: Some(audit_db),
    };
    let report = super::build_forensic_report(&opts);

    assert!(report.sources.kite_db_available);
    assert!(report.sources.ctx_db_available);
    assert!(report.sources.audit_db_available);

    // Real quota calibration math check:
    // antigravity: 316_000 eff / 4.0% = 79_000 eff/1%.
    // kite-ctx net saved = 180_000 - 15_000 - 7_000 = 158_000 -> 158_000 / 79_000 = 2.00% quota saved!
    // counterfactual = 4.0 + 2.0 = 6.0%, quota_reduction = 2.0 / 6.0 = 33.3%!
    let agy_cal = report
        .ctx_savings
        .provider_calibrations
        .iter()
        .find(|c| c.provider == "antigravity")
        .expect("antigravity calibration row");
    assert_eq!(agy_cal.status, super::CalibrationStatus::Calibrated);
    assert_eq!(agy_cal.effective_tokens_per_1pct, Some(79_000.0));
    assert_eq!(agy_cal.ctx_net_saved_tokens, 158_000);
    assert_eq!(agy_cal.calibrated_quota_saved_pct, Some(2.0));
    assert_eq!(agy_cal.counterfactual_quota_pct, Some(6.0));
    assert_eq!(agy_cal.quota_reduction_pct, Some(33.3));

    // codex has 0 quota deltas -> honestly marked UNCALIBRATED with None savings %
    let codex_cal = report
        .ctx_savings
        .provider_calibrations
        .iter()
        .find(|c| c.provider == "codex")
        .expect("codex calibration row");
    assert_eq!(codex_cal.status, super::CalibrationStatus::Uncalibrated);
    assert_eq!(codex_cal.calibrated_quota_saved_pct, None);

    // Non-LLM 'kite' caller folded into unscoped (40_000), not listed as a fake LLM provider!
    assert!(
        report
            .ctx_savings
            .provider_calibrations
            .iter()
            .all(|c| c.provider != "kite"),
        "non-LLM caller 'kite' must normalize to unscoped"
    );
    assert_eq!(report.ctx_savings.unscoped_provider_saved_tokens, 40_000);

    // cache_ledger_lines input_tokens already includes cached_tokens -> 80_000 / 100_000 = 80.0%
    let cl = report.ctx_savings.cache_ledger.as_ref().expect("cache ledger");
    assert_eq!(cl.cache_hit_pct, 80.0);

    // Compaction before/after 3-turn impact: input dropped 100k -> 20k (-80.0%)!
    assert_eq!(report.compactions.compacted, 1);
    assert_eq!(report.compactions.total_tokens_freed, 180_000);
    let impact = report
        .compactions
        .post_turn_impact
        .as_ref()
        .expect("post-turn impact");
    assert_eq!(impact.evaluated_compactions, 1);
    assert_eq!(impact.avg_input_before, 100_000.0);
    assert_eq!(impact.avg_input_after, 20_000.0);
    assert_eq!(impact.input_delta_pct, -80.0);

    // KiteSpace warm-pool hit rate (1/3 = 33.3%) and early semantic conflict catch (= 2)
    let ks = report
        .spaces
        .backends
        .iter()
        .find(|b| b.backend == "kite_space")
        .expect("kite_space summary");
    assert_eq!(ks.warm_hits, 1);
    assert_eq!(ks.cold_spawns, 2);
    assert_eq!(ks.warm_hit_rate_pct, Some(33.3));
    assert_eq!(ks.warm_begin_p50_ms, Some(35));
    assert_eq!(ks.symbol_conflicts_caught, 2);
    assert_eq!(ks.slots_recycled, 1);

    // Should flag low warm-pool hit rate signal (< 70%)
    assert!(
        report
            .signals
            .iter()
            .any(|s| s.area == "kitespace_pool"),
        "expected kitespace_pool improvement signal"
    );

    // Both Markdown and JSON render cleanly
    let md = super::render_report_markdown(&report);
    assert!(md.contains("# Kite Forensic Telemetry Report"));
    assert!(md.contains("NO hardcoded 5M"));
    assert!(md.contains("33.3%"));
    assert!(md.contains("-80.0%"));
    let json = super::render_report_json(&report).unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed["ctxSavings"]["netTokensSaved"], 198_000);
}

#[test]
fn report_degrades_gracefully_when_all_dbs_missing() {
    let _guard_lock = env_lock().lock().unwrap();
    let dir = tempfile::tempdir().unwrap();
    let opts = super::AuditReportOptions {
        days: Some(7),
        provider_filter: None,
        kite_db_override: Some(dir.path().join("missing-kite.sqlite")),
        ctx_db_override: Some(dir.path().join("missing-ctx.db")),
        audit_db_override: Some(dir.path().join("missing-audit.db")),
    };
    let report = super::build_forensic_report(&opts);
    assert!(!report.sources.kite_db_available);
    assert!(!report.sources.ctx_db_available);
    assert!(!report.sources.audit_db_available);
    assert_eq!(report.consumption.total_turns, 0);
    assert_eq!(report.ctx_savings.net_tokens_saved, 0);
    assert_eq!(report.compactions.total_events, 0);
    assert_eq!(report.spaces.total_events, 0);
    assert!(!dir.path().join("missing-audit.db").exists());
    let md = super::render_report_markdown(&report);
    assert!(md.contains("UNCALIBRATED"));
}
