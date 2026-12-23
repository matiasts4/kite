use super::*;
use crate::store::{now_unix_secs, ContextStore};

fn seed_legacy_store(path: &Path) -> (i64, i64) {
    let now = now_unix_secs();
    let old_10d = now - 10 * 86_400;
    let old_20d = now - 20 * 86_400;
    let store = ContextStore::open(path).unwrap();
    store
        .with_conn(|conn| {
            // Seed pm_observations + pm_prompts + pm_sessions
            conn.execute(
                "INSERT INTO pm_observations (
                    sync_id, project_key, scope, obs_type, title, content, created_at, updated_at
                ) VALUES ('obs-1', 'proj-a', 'project', 'decision', 'Split DB', 'Use ctx.db and memory.db', ?1, ?1)",
                params![now],
            )?;
            conn.execute(
                "INSERT INTO pm_prompts (
                    sync_id, project_key, role, content, created_at
                ) VALUES ('prm-1', 'proj-a', 'user', 'Split the monolithic store safely', ?1)",
                params![now],
            )?;
            conn.execute(
                "INSERT INTO pm_sessions (
                    session_id, project_key, title, summary, started_at, ended_at
                ) VALUES ('sess-1', 'proj-a', 'Split Session', 'Summary text', ?1, ?1)",
                params![now],
            )?;

            // Seed hot tables: ccr_entries + ccr_chunks
            conn.execute(
                "INSERT INTO ccr_entries VALUES (
                    'hash-1', 'original text', 'preview', 'auto_ccr', 'cargo', 40, 10, ?1, ?1, ?2
                )",
                params![now, now + 3600],
            )?;
            conn.execute(
                "INSERT INTO ccr_chunks (hash, start_line, end_line, content)
                 VALUES ('hash-1', 1, 1, 'searchable chunk token')",
                [],
            )?;

            // read_records: 1 fresh, 1 older than 7d
            conn.execute(
                "INSERT INTO read_records (
                    session_id, canonical_path, sha256, mode, line_start, line_end,
                    turn_index, status, ccr_hash, content_snapshot, tokens, created_at
                ) VALUES ('s1', '/a.rs', 'sha1', 'full', 1, 10, 1, 'ok', NULL, 'fresh', 5, ?1)",
                params![now],
            )?;
            conn.execute(
                "INSERT INTO read_records (
                    session_id, canonical_path, sha256, mode, line_start, line_end,
                    turn_index, status, ccr_hash, content_snapshot, tokens, created_at
                ) VALUES ('s1', '/b.rs', 'sha2', 'full', 1, 10, 2, 'ok', NULL, 'stale', 5, ?1)",
                params![old_10d],
            )?;

            // tool_cache: 1 fresh, 1 older than 14d
            conn.execute(
                "INSERT INTO tool_cache (
                    cache_key, workspace_root, tree_hash, tool_name, args_hash,
                    compressed_output, ccr_hash, raw_tokens, compressed_tokens, created_at, expires_at
                ) VALUES ('k-fresh', '/ws', 't1', 'git', 'a1', 'out', NULL, 20, 5, ?1, ?2)",
                params![now, now + 3600],
            )?;
            conn.execute(
                "INSERT INTO tool_cache (
                    cache_key, workspace_root, tree_hash, tool_name, args_hash,
                    compressed_output, ccr_hash, raw_tokens, compressed_tokens, created_at, expires_at
                ) VALUES ('k-stale', '/ws', 't1', 'git', 'a2', 'old', NULL, 20, 5, ?1, ?2)",
                params![old_20d, now + 3600],
            )?;

            Ok(())
        })
        .unwrap();
    (old_10d, old_20d)
}

#[test]
fn dry_run_reports_counts_and_pruning_without_mutating_disk() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("store.db");
    let ctx = dir.path().join("ctx.db");
    let memory = dir.path().join("memory.db");
    let backups = dir.path().join("backups");
    seed_legacy_store(&legacy);

    let report = split_legacy_store(
        &legacy,
        &ctx,
        &memory,
        &backups,
        &SplitOptions {
            dry_run: true,
            ..SplitOptions::default()
        },
    )
    .unwrap();

    assert!(report.dry_run);
    assert!(!report.performed);
    assert!(legacy.exists());
    assert!(!ctx.exists());
    assert!(!memory.exists());
    assert!(!backups.exists());
    assert_eq!(report.pm_table_counts.get("pm_observations").copied(), Some(1));
    assert_eq!(report.pm_table_counts.get("pm_prompts").copied(), Some(1));
    assert_eq!(report.hot_table_counts.get("ccr_entries").copied(), Some(1));
    assert_eq!(report.pruned_read_records, 1);
    assert_eq!(report.pruned_tool_cache, 1);
}

#[test]
fn split_legacy_store_preserves_parity_rebuilds_fts_prunes_and_archives_legacy() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("store.db");
    let ctx = dir.path().join("ctx.db");
    let memory = dir.path().join("memory.db");
    let backups = dir.path().join("backups");
    seed_legacy_store(&legacy);

    let report = split_legacy_store(
        &legacy,
        &ctx,
        &memory,
        &backups,
        &SplitOptions::default(),
    )
    .unwrap();

    assert!(report.performed);
    assert!(!report.dry_run);
    assert_eq!(report.quick_check_ctx, "ok");
    assert_eq!(report.quick_check_memory, "ok");
    assert!(report.backup_path.as_ref().is_some_and(|p| p.exists()));
    assert!(!legacy.exists(), "legacy store.db should be archived");
    assert!(ctx.exists());
    assert!(memory.exists());
    assert_eq!(report.pruned_read_records, 1);
    assert_eq!(report.pruned_tool_cache, 1);
    assert_eq!(report.pm_table_counts.get("pm_observations").copied(), Some(1));
    assert_eq!(report.hot_table_counts.get("read_records").copied(), Some(1));
    assert_eq!(report.hot_table_counts.get("tool_cache").copied(), Some(1));

    // Verify FTS5 indexes work in both split DBs.
    let mem_store = ContextStore::open(&memory).unwrap();
    mem_store
        .with_conn(|conn| {
            let obs_hits: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pm_observations_fts WHERE pm_observations_fts MATCH 'memory'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(obs_hits, 1);
            let prm_hits: i64 = conn.query_row(
                "SELECT COUNT(*) FROM pm_prompts_fts WHERE pm_prompts_fts MATCH 'monolithic'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(prm_hits, 1);
            Ok(())
        })
        .unwrap();

    let ctx_store = ContextStore::open(&ctx).unwrap();
    ctx_store
        .with_conn(|conn| {
            let ccr_hits: i64 = conn.query_row(
                "SELECT COUNT(*) FROM ccr_chunks_fts WHERE ccr_chunks_fts MATCH 'searchable'",
                [],
                |r| r.get(0),
            )?;
            assert_eq!(ccr_hits, 1);
            Ok(())
        })
        .unwrap();

    // Idempotent second call must be a no-op.
    let second = split_legacy_store(
        &legacy,
        &ctx,
        &memory,
        &backups,
        &SplitOptions::default(),
    )
    .unwrap();
    assert!(!second.performed);
    assert!(second.skipped_reason.is_some());
}

#[test]
fn split_legacy_store_refuses_partial_target_state_without_mutating_legacy() {
    let dir = tempfile::tempdir().unwrap();
    let legacy = dir.path().join("store.db");
    let ctx = dir.path().join("ctx.db");
    let memory = dir.path().join("memory.db");
    let backups = dir.path().join("backups");

    let _ = ContextStore::open(&legacy).unwrap();
    let _ = ContextStore::open(&ctx).unwrap();
    assert!(!memory.exists());

    let err = split_legacy_store(&legacy, &ctx, &memory, &backups, &SplitOptions::default())
        .expect_err("partial target state must be refused");
    assert!(err.to_string().contains("partial split state"));
    assert!(legacy.is_file());
    assert!(!memory.exists());
}
