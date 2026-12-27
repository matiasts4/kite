use super::*;
use serde_json::json;

#[test]
fn test_wal_read_only_pool_reads_concurrently_during_open_writer_tx() {
    let dir = std::env::temp_dir().join(format!(
        "kite-persist-pool-wal-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let db_file = dir.join("wal_test.sqlite");

    let mut writer_conn = Connection::open(&db_file).unwrap();
    configure_sqlite_pragmas(&writer_conn).unwrap();
    writer_conn.execute_batch(SCHEMA_SQL).unwrap();

    let committed = json!({
        "id": "th-committed",
        "title": "Committed Thread",
        "status": "idle",
        "createdAtUnixMs": 100,
        "updatedAtUnixMs": 200,
        "items": [{ "id": "i1", "kind": "user", "text": "hello" }]
    });
    writer_conn
        .execute(
            "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
             VALUES (?1, ?2, 100, 200)",
            params!["th-committed", serde_json::to_string(&committed).unwrap()],
        )
        .unwrap();

    // Hold an open write transaction on writer_conn while reading concurrently on a read-only WAL conn.
    let tx = writer_conn.transaction().unwrap();
    let uncommitted = json!({
        "id": "th-uncommitted",
        "title": "Uncommitted Thread",
        "status": "idle",
        "createdAtUnixMs": 300,
        "updatedAtUnixMs": 400,
        "items": []
    });
    tx.execute(
        "INSERT INTO threads (id, data, created_at_unix_ms, updated_at_unix_ms)
         VALUES (?1, ?2, 300, 400)",
        params!["th-uncommitted", serde_json::to_string(&uncommitted).unwrap()],
    )
    .unwrap();

    let db_file_clone = db_file.clone();
    let reader_handle = std::thread::spawn(move || {
        let read_conn = persist_pool::open_read_only_wal_conn(&db_file_clone).unwrap();
        let found_committed = find_thread_from_conn(&read_conn, "th-committed");
        let found_uncommitted = find_thread_from_conn(&read_conn, "th-uncommitted");
        let write_attempt = read_conn.execute(
            "INSERT INTO app_state (key, value) VALUES ('ro_test', '1')",
            [],
        );
        (found_committed, found_uncommitted, write_attempt.is_err())
    });

    let (found_committed, found_uncommitted, write_rejected) = reader_handle.join().unwrap();
    assert!(found_committed.is_some(), "read-only WAL conn must read committed row while writer tx is open");
    assert!(found_uncommitted.is_none(), "read-only WAL conn must not see uncommitted tx");
    assert!(write_rejected, "read-only WAL conn must reject writes");

    tx.commit().unwrap();

    let read_conn_after = persist_pool::open_read_only_wal_conn(&db_file).unwrap();
    assert!(find_thread_from_conn(&read_conn_after, "th-uncommitted").is_some());

    drop(read_conn_after);
    drop(writer_conn);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn test_estimate_thread_value_bytes_and_byte_budget_eviction() {
    let small = json!({
        "id": "th-small",
        "status": "idle",
        "items": [{ "id": "1", "text": "hi" }]
    });
    let large_text = "x".repeat(16 * 1024 * 1024);
    let large = json!({
        "id": "th-large",
        "status": "idle",
        "items": [{ "id": "2", "text": large_text }]
    });
    let small_bytes = persist_pool::estimate_thread_value_bytes(&small);
    let large_bytes = persist_pool::estimate_thread_value_bytes(&large);
    assert!(small_bytes < 256);
    assert!(large_bytes > 16 * 1024 * 1024);

    // 32 normal threads within both count and byte budgets produce zero victims.
    let normal_entries: Vec<(String, usize, bool)> = (0..MAX_HYDRATED_THREADS)
        .map(|i| (format!("th-{i}"), 64 * 1024, false))
        .collect();
    let victims_normal = persist_pool::select_eviction_victim_ids(
        &normal_entries,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    );
    assert!(victims_normal.is_empty());

    // 4 threads totaling > 48 MB: oldest protected (running), next two idle (20 MB each), newest keep_id (20 MB).
    // Should evict the two 20 MB idle threads (leaving 20 MB <= 48 MB) while keeping protected & newest.
    let over_budget_entries = vec![
        ("th-running".to_string(), 10 * 1024 * 1024, true),
        ("th-idle-1".to_string(), 20 * 1024 * 1024, false),
        ("th-idle-2".to_string(), 20 * 1024 * 1024, false),
        ("th-keep".to_string(), 20 * 1024 * 1024, true),
    ];
    let victims_budget = persist_pool::select_eviction_victim_ids(
        &over_budget_entries,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    );
    assert_eq!(victims_budget, vec!["th-idle-1".to_string(), "th-idle-2".to_string()]);
}

#[test]
fn test_domain_dirty_bitmask_skips_clean_domains_and_restores_on_error() {
    let mut conn = Connection::open_in_memory().unwrap();
    conn.execute_batch(SCHEMA_SQL).unwrap();

    let initial_snap = DirtyDiskSnapshot {
        workspaces: vec![Workspace {
            id: "ws-1".into(),
            display_name: "Workspace 1".into(),
            created_at_unix_ms: 1,
            last_opened_at_unix_ms: 2,
            pinned: false,
            available: true,
        }],
        paths: HashMap::from([("ws-1".into(), "/tmp/ws-1".into())]),
        agents: vec![],
        dirty_threads: vec![],
        live_thread_ids: vec![],
        prepared_threads: vec![],
        prune_absent: true,
        dirty_thread_ids_taken: None,
        structural_dirty_taken: false,
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: json!({ "focused": "initial" }),
        revision: 1,
        routines: vec![],
        notifications: vec![],
    };
    write_dirty_disk_state_with_mask(
        &mut conn,
        &initial_snap,
        None,
        persist_pool::DOMAIN_ALL,
    )
    .unwrap();

    // Now write ONLY DOMAIN_APP_STATE with empty workspaces in snapshot:
    // clean workspaces table must remain untouched!
    let app_state_only_snap = DirtyDiskSnapshot {
        workspaces: vec![],
        paths: HashMap::new(),
        agents: vec![],
        dirty_threads: vec![],
        live_thread_ids: vec![],
        prepared_threads: vec![],
        prune_absent: true,
        dirty_thread_ids_taken: None,
        structural_dirty_taken: false,
        last_provider: "claude".into(),
        last_model: None,
        last_effort: None,
        grid: json!({ "focused": "updated" }),
        revision: 2,
        routines: vec![],
        notifications: vec![],
    };
    write_dirty_disk_state_with_mask(
        &mut conn,
        &app_state_only_snap,
        None,
        persist_pool::DOMAIN_APP_STATE,
    )
    .unwrap();

    let ws_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM workspaces", [], |r| r.get(0))
        .unwrap();
    assert_eq!(ws_count, 1, "clean workspaces domain must not be overwritten or cleared");

    let grid_val: String = conn
        .query_row("SELECT value FROM app_state WHERE key = 'grid'", [], |r| r.get(0))
        .unwrap();
    assert!(grid_val.contains("updated"));

    // Verify dirty bitmask take + restore on failure.
    let _ = persist_pool::take_dirty_domains();
    persist_pool::mark_app_state_dirty();
    let taken = persist_pool::take_dirty_domains();
    assert_eq!(taken, persist_pool::DOMAIN_APP_STATE);
    assert_eq!(persist_pool::dirty_domains_snapshot_for_test(), 0);
    persist_pool::restore_dirty_domains(taken);
    assert_eq!(
        persist_pool::dirty_domains_snapshot_for_test() & persist_pool::DOMAIN_APP_STATE,
        persist_pool::DOMAIN_APP_STATE
    );
}

#[test]
fn test_flush_persist_async_drains_pending_app_state_write() {
    initial_state();
    let prev_grid = grid_slot().lock().unwrap().clone();
    let marker = format!("flush-marker-{}", uuid::Uuid::new_v4());
    *grid_slot().lock().unwrap() = json!({ "flushMarker": marker });

    persist_app_state_async();
    flush_persist_async();

    let persisted_grid = app_state_get("grid").unwrap_or_default();
    assert!(
        persisted_grid.contains(&marker),
        "flush_persist_async must drain pending persist_app_state_async write immediately"
    );

    *grid_slot().lock().unwrap() = prev_grid;
    persist_app_state_async();
    flush_persist_async();
}

#[test]
fn test_wal_truncate_respects_32mb_threshold_and_60s_cooldown() {
    assert!(!should_attempt_wal_truncate(4 * 1024 * 1024, 100_000, 0));
    assert!(!should_attempt_wal_truncate(31 * 1024 * 1024, 100_000, 0));
    assert!(should_attempt_wal_truncate(32 * 1024 * 1024, 100_000, 0));
    assert!(!should_attempt_wal_truncate(40 * 1024 * 1024, 130_000, 100_000));
    assert!(should_attempt_wal_truncate(40 * 1024 * 1024, 160_000, 100_000));
}

#[test]
fn test_hydrated_bytes_cache_and_eviction_gate() {
    assert!(!persist_pool::should_schedule_background_eviction(
        10,
        12 * 1024 * 1024,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    ));
    assert!(persist_pool::should_schedule_background_eviction(
        MAX_HYDRATED_THREADS + 1,
        12 * 1024 * 1024,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    ));
    assert!(persist_pool::should_schedule_background_eviction(
        4,
        MAX_HYDRATED_BYTES + 1,
        MAX_HYDRATED_THREADS,
        MAX_HYDRATED_BYTES,
    ));

    let tid = format!("cache-bytes-{}", uuid::Uuid::new_v4().simple());
    persist_pool::record_hydrated_thread_bytes(&tid, 4096);
    assert_eq!(persist_pool::snapshot_hydrated_thread_bytes().get(&tid).copied(), Some(4096));
    persist_pool::remove_hydrated_thread_bytes(&[tid.clone()]);
    assert!(persist_pool::snapshot_hydrated_thread_bytes().get(&tid).is_none());
}
