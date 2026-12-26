use super::*;
use serde_json::json;
use std::time::{SystemTime, UNIX_EPOCH};

fn unique_test_settings_path(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    std::env::temp_dir()
        .join(format!(
            "kite-auto-archive-settings-{label}-{}-{nanos}",
            std::process::id()
        ))
        .join(AUTO_ARCHIVE_SETTINGS_FILENAME)
}

fn make_thread(id: &str, updated_at: i64) -> Value {
    json!({
        "id": id,
        "title": format!("Thread {id}"),
        "revision": "rev-1",
        "status": "idle",
        "pinned": false,
        "unread": false,
        "updatedAtUnixMs": updated_at,
        "createdAtUnixMs": updated_at,
        "provider": "antigravity",
        "items": []
    })
}

#[test]
fn settings_defaults_roundtrip_and_clamping() {
    let path = unique_test_settings_path("roundtrip");
    assert_eq!(
        load_auto_archive_settings_at(&path),
        ChatAutoArchiveSettings {
            enabled: false,
            inactive_days: 30,
        }
    );

    let saved = ChatAutoArchiveSettings {
        enabled: true,
        inactive_days: 10,
    };
    save_auto_archive_settings_at(&path, saved).expect("save should succeed");
    assert_eq!(load_auto_archive_settings_at(&path), saved);

    // Zero clamps to MIN (1), huge values clamp to MAX (3650).
    let clamped_low = ChatAutoArchiveSettings {
        enabled: true,
        inactive_days: 0,
    };
    save_auto_archive_settings_at(&path, clamped_low).expect("save low should succeed");
    assert_eq!(
        load_auto_archive_settings_at(&path).inactive_days,
        MIN_AUTO_ARCHIVE_INACTIVE_DAYS
    );

    let clamped_high = ChatAutoArchiveSettings {
        enabled: true,
        inactive_days: 99_999,
    };
    save_auto_archive_settings_at(&path, clamped_high).expect("save high should succeed");
    assert_eq!(
        load_auto_archive_settings_at(&path).inactive_days,
        MAX_AUTO_ARCHIVE_INACTIVE_DAYS
    );

    let _ = fs::remove_dir_all(path.parent().unwrap());
}

#[test]
fn collect_grid_thread_ids_extracts_nested_split_panes_and_focus() {
    let grid = json!({
        "focusedThreadId": "t-focus",
        "threadIds": ["t-flat"],
        "root": {
            "type": "split",
            "first": { "type": "leaf", "threadId": "t-left" },
            "second": {
                "type": "split",
                "children": [
                    { "type": "leaf", "threadId": "t-nested-a" },
                    { "type": "leaf", "threadId": "t-nested-b" }
                ]
            }
        }
    });
    let ids = collect_grid_thread_ids(&grid);
    assert!(ids.contains("t-focus"));
    assert!(ids.contains("t-flat"));
    assert!(ids.contains("t-left"));
    assert!(ids.contains("t-nested-a"));
    assert!(ids.contains("t-nested-b"));
    assert_eq!(ids.len(), 5);
}

#[test]
fn evaluator_respects_all_guardrails_and_includes_sidebar_plus_agent_threads() {
    let now = 2_000_000_000_000i64;
    let old = now - 11 * MS_PER_DAY;
    let exact_cutoff = now - 10 * MS_PER_DAY;
    let fresh = now - 9 * MS_PER_DAY;

    let mut old_agent = make_thread("t-old-agent", old);
    old_agent["profileId"] = json!("agent-alpha");

    let mut pinned = make_thread("t-pinned", old);
    pinned["pinned"] = json!(true);

    let mut unread = make_thread("t-unread", old);
    unread["unread"] = json!(true);

    let mut running = make_thread("t-running", old);
    running["status"] = json!("running");

    let mut waiting = make_thread("t-waiting", old);
    waiting["status"] = json!("waiting");

    let mut pending_status = make_thread("t-pending-status", old);
    pending_status["status"] = json!("pendingApproval");

    let mut pending_approval = make_thread("t-pending-approval", old);
    pending_approval["pendingApproval"] = json!({ "id": "a1" });

    let mut pending_input = make_thread("t-pending-input", old);
    pending_input["pendingUserInput"] = json!({ "id": "u1" });

    let mut queued = make_thread("t-queued", old);
    queued["queuedRuns"] = json!([{ "id": "q1" }]);

    let mut already_archived = make_thread("t-archived", old);
    already_archived["archivedAtUnixMs"] = json!(old);

    let zero_ts = make_thread("t-zero-ts", 0);

    let items = vec![
        make_thread("t-old-sidebar", old),
        make_thread("t-exact-cutoff", exact_cutoff),
        old_agent,
        make_thread("t-fresh", fresh),
        pinned,
        unread,
        running,
        waiting,
        pending_status,
        pending_approval,
        pending_input,
        queued,
        already_archived,
        zero_ts,
        make_thread("t-open", old),
        make_thread("t-runtime-active", old),
        make_thread("t-live-subagent", old),
    ];

    let protected_open: HashSet<String> = ["t-open".to_string()].into_iter().collect();
    let candidates = evaluate_auto_archive_candidates(
        &items,
        now,
        10,
        &protected_open,
        |id| id == "t-runtime-active",
        |id, _| id == "t-live-subagent",
    );

    let ids: HashSet<&str> = candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(
        ids,
        HashSet::from(["t-old-sidebar", "t-exact-cutoff", "t-old-agent"])
    );
    assert_eq!(candidates.iter().filter(|c| c.is_agent).count(), 1);
    assert_eq!(candidates.iter().filter(|c| !c.is_agent).count(), 2);
}

#[test]
fn evaluator_protects_parent_child_relationships() {
    let now = 2_000_000_000_000i64;
    let old = now - 20 * MS_PER_DAY;
    let fresh = now - 2 * MS_PER_DAY;

    // 1. Old parent with a running child -> neither should be archived.
    let parent_with_live_child = make_thread("p-live", old);
    let mut live_child = make_thread("c-live", old);
    live_child["parentThreadId"] = json!("p-live");
    live_child["status"] = json!("running");

    // 2. Fresh parent with an old child -> neither should be archived.
    let fresh_parent = make_thread("p-fresh", fresh);
    let mut old_child_of_fresh = make_thread("c-of-fresh", old);
    old_child_of_fresh["parentThreadId"] = json!("p-fresh");

    // 3. Old parent + old child -> both eligible.
    let old_parent = make_thread("p-old", old);
    let mut old_child_of_old = make_thread("c-of-old", old);
    old_child_of_old["parentThreadId"] = json!("p-old");

    // 4. Orphan old child (parent missing) -> eligible.
    let mut orphan_child = make_thread("c-orphan", old);
    orphan_child["parentThreadId"] = json!("p-missing");

    let items = vec![
        parent_with_live_child,
        live_child,
        fresh_parent,
        old_child_of_fresh,
        old_parent,
        old_child_of_old,
        orphan_child,
    ];

    let candidates = evaluate_auto_archive_candidates(
        &items,
        now,
        10,
        &HashSet::new(),
        |_| false,
        |_, _| false,
    );
    let ids: HashSet<&str> = candidates.iter().map(|c| c.id.as_str()).collect();
    assert_eq!(ids, HashSet::from(["p-old", "c-of-old", "c-orphan"]));
}

#[test]
fn sweep_archives_sidebar_and_agent_threads_and_restore_prevents_immediate_rearchive() {
    let suffix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let now = now_ms();
    let old = now - 15 * MS_PER_DAY;

    let id_sidebar = format!("aa-sidebar-{suffix}");
    let id_agent = format!("aa-agent-{suffix}");
    let id_pinned = format!("aa-pinned-{suffix}");
    let id_open = format!("aa-open-{suffix}");
    let id_unread = format!("aa-unread-{suffix}");

    let mut agent_thread = make_thread(&id_agent, old);
    agent_thread["profileId"] = json!("agent-auto-archive-test");

    let mut pinned_thread = make_thread(&id_pinned, old);
    pinned_thread["pinned"] = json!(true);

    let mut unread_thread = make_thread(&id_unread, old);
    unread_thread["unread"] = json!(true);

    {
        let mut store = threads().lock().unwrap();
        store.push(make_thread(&id_sidebar, old));
        store.push(agent_thread);
        store.push(pinned_thread);
        store.push(make_thread(&id_open, old));
        store.push(unread_thread);
    }

    // Preview does not mutate threads and excludes open thread.
    let preview = preview_inactive_threads(Some(10), std::slice::from_ref(&id_open));
    assert!(preview.total_count >= 2);
    assert!(preview.sidebar_count >= 1);
    assert!(preview.agent_count >= 1);

    // Explicit sweep archives old sidebar + agent threads, leaving pinned, unread, and open intact.
    let res = sweep_inactive_threads(Some(10), std::slice::from_ref(&id_open), false);
    assert!(res.archived_ids.contains(&id_sidebar));
    assert!(res.archived_ids.contains(&id_agent));
    assert!(!res.archived_ids.contains(&id_pinned));
    assert!(!res.archived_ids.contains(&id_open));
    assert!(!res.archived_ids.contains(&id_unread));

    // list_archived_chats default (profileId: null) shows sidebar only; includeAll shows both.
    let top_only = crate::chat_commands::list_archived_chats_sync(Some(json!({ "profileId": Value::Null })));
    assert!(top_only.iter().any(|r| r["id"] == id_sidebar));
    assert!(!top_only.iter().any(|r| r["id"] == id_agent));

    let all_archived = crate::chat_commands::list_archived_chats_sync(Some(json!({ "includeAll": true })));
    assert!(all_archived.iter().any(|r| r["id"] == id_sidebar));
    assert!(all_archived.iter().any(|r| r["id"] == id_agent));

    // Restoring refreshes updatedAtUnixMs so an immediate re-sweep does NOT re-archive it.
    let _ = crate::chat_commands::restore_archived_chat_sync(Some(json!({ "threadId": id_sidebar })));
    let res2 = sweep_inactive_threads(Some(10), std::slice::from_ref(&id_open), false);
    assert!(!res2.archived_ids.contains(&id_sidebar));

    // Clean up test fixtures.
    let cleanup_ids: HashSet<String> = [id_sidebar, id_agent, id_pinned, id_open, id_unread]
        .into_iter()
        .collect();
    threads()
        .lock()
        .unwrap()
        .retain(|t| !t.get("id").and_then(Value::as_str).is_some_and(|id| cleanup_ids.contains(id)));
}
