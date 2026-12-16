use super::*;
use crate::background_tasks::test_wakeup_sink::TestWakeupGuard;
use serde_json::json;
use std::path::PathBuf;
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

struct TempDbGuard {
    dir: PathBuf,
    db_path: PathBuf,
}

impl TempDbGuard {
    fn new(name: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-bg-tasks-test-{name}-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let _ = std::fs::create_dir_all(&dir);
        let db_path = dir.join("kite-test.sqlite");
        Self { dir, db_path }
    }
}

impl Drop for TempDbGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[test]
fn schema_creation_and_register_watch_upsert_and_reopen() {
    let temp = TempDbGuard::new("upsert-reopen");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());

    // Confirm background_tasks table and indexes exist cleanly.
    {
        let conn = open_db_at(&temp.db_path).expect("open db");
        let table_exists: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='background_tasks'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(table_exists, 1);

        let index_count: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='index' AND name IN ('idx_bg_tasks_owner_status', 'idx_bg_tasks_target')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(index_count, 2);
    }

    let first = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "child-thread-1",
        "Initial Worker",
        true,
        Some("on_each"),
        None,
    )
    .expect("first register_watch");
    assert_eq!(first.status, "running");
    assert!(first.outlive);
    assert_eq!(first.wake_policy, "on_each");

    // Upserting same (owner, target_kind, target_id) updates metadata in place without creating duplicates.
    let updated = register_watch_at(
        &temp.db_path,
        &format!("thread:{owner}"),
        "thread",
        "thread:child-thread-1",
        "Renamed Worker",
        false,
        Some("on_all"),
        Some("wave-a"),
    )
    .expect("upsert watch");
    assert_eq!(updated.id, first.id);
    assert_eq!(updated.title, "Renamed Worker");
    assert!(!updated.outlive);
    assert_eq!(updated.wake_policy, "on_all");
    assert_eq!(updated.batch_group.as_deref(), Some("wave-a"));

    // Mark finished via presence change.
    let _guard = TestWakeupGuard::for_owner(&owner);
    on_thread_presence_changed_at(
        &temp.db_path,
        "child-thread-1",
        PresenceState::Done,
        Some("First pass completed"),
    );

    let list = list_tasks_for_owner_at(&temp.db_path, &owner, false);
    assert_eq!(list["tasks"].as_array().unwrap().len(), 1);
    assert_eq!(list["tasks"][0]["status"], "done");
    assert_eq!(list["tasks"][0]["lastNotifiedStatus"], "done");

    // Re-watching an active target reopens status and clears terminal/notification stamps.
    let reopened = register_watch_with_presence_at(
        &temp.db_path,
        &owner,
        "thread",
        "child-thread-1",
        "Follow-up Worker",
        true,
        Some("on_each"),
        None,
        Some(PresenceState::Working),
    )
    .expect("reopen watch");
    assert_eq!(reopened.id, first.id);
    assert_eq!(reopened.status, "running");
    assert_eq!(reopened.finished_at_unix_ms, None);
    assert_eq!(reopened.last_notified_status, None);
}

#[test]
fn on_each_wakeup_and_last_notified_status_dedup() {
    let temp = TempDbGuard::new("on-each-dedup");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    let rec = register_watch_at(
        &temp.db_path,
        &owner,
        "teammate",
        "mate-thread-1",
        "Teammate Reviewer",
        true,
        Some("on_each"),
        None,
    )
    .expect("register watch");

    on_thread_presence_changed_at(
        &temp.db_path,
        "mate-thread-1",
        PresenceState::Done,
        Some("Review findings ready"),
    );

    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 1);
    assert_eq!(wakeups[0].from_addr, "thread:mate-thread-1");
    assert!(wakeups[0].body.contains("Teammate Reviewer"));
    assert!(wakeups[0].body.contains("done"));
    assert!(wakeups[0].body.contains("Review findings ready"));

    // Duplicate settle for the same status must not emit another wakeup.
    on_thread_presence_changed_at(
        &temp.db_path,
        "mate-thread-1",
        PresenceState::Done,
        Some("Review findings ready"),
    );
    assert!(guard.take().is_empty());

    // Direct re-evaluation also deduplicates.
    let detail = read_task_detail_at(&temp.db_path, &rec.id, Some(&owner), 2000).unwrap();
    let stored: BackgroundTaskRecord = serde_json::from_value(detail["task"].clone()).unwrap();
    assert_eq!(stored.last_notified_status.as_deref(), Some("done"));
    assert!(evaluate_wakeup_at(&temp.db_path, &stored).unwrap().is_none());

    // wake_policy = "none" suppresses all wakeups.
    let _muted = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "muted-thread",
        "Muted",
        true,
        Some("none"),
        None,
    )
    .unwrap();
    on_thread_presence_changed_at(
        &temp.db_path,
        "muted-thread",
        PresenceState::Error,
        Some("Boom"),
    );
    assert!(guard.take().is_empty());
}

#[test]
fn on_all_batch_barrier_holds_until_all_settle_and_wakes_immediately_on_waiting_or_error() {
    let temp = TempDbGuard::new("on-all-barrier");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    let _t1 = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "batch-1",
        "Worker 1",
        true,
        Some("on_all"),
        Some("wave-1"),
    )
    .unwrap();
    let _t2 = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "batch-2",
        "Worker 2",
        true,
        Some("on_all"),
        Some("wave-1"),
    )
    .unwrap();
    // Separate batch group still running must not block wave-1.
    let _other_group = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "other-group-1",
        "Other Group",
        true,
        Some("on_all"),
        Some("wave-2"),
    )
    .unwrap();

    // Worker 1 completes while Worker 2 is still running -> barrier holds.
    on_thread_presence_changed_at(
        &temp.db_path,
        "batch-1",
        PresenceState::Done,
        Some("Part 1 finished"),
    );
    assert!(guard.take().is_empty(), "on_all must hold while sibling is running");

    // Worker 2 blocks for approval -> immediate wakeup even under on_all.
    on_thread_presence_changed_at(
        &temp.db_path,
        "batch-2",
        PresenceState::Blocked,
        Some("Waiting for approval: write file"),
    );
    let waiting_wakeups = guard.take();
    assert_eq!(waiting_wakeups.len(), 1);
    assert_eq!(waiting_wakeups[0].from_addr, "thread:batch-2");
    assert!(waiting_wakeups[0].body.contains("waiting"));
    assert!(waiting_wakeups[0].body.contains("Waiting for approval"));

    // Worker 2 resumes working, then completes -> consolidated digest fires once.
    on_thread_presence_changed_at(&temp.db_path, "batch-2", PresenceState::Working, None);
    assert!(guard.take().is_empty());

    on_thread_presence_changed_at(
        &temp.db_path,
        "batch-2",
        PresenceState::Done,
        Some("Part 2 finished"),
    );
    let batch_wakeups = guard.take();
    assert_eq!(batch_wakeups.len(), 1);
    assert_eq!(batch_wakeups[0].from_addr, "batch:wave-1");
    assert!(batch_wakeups[0].body.contains("Worker 1"));
    assert!(batch_wakeups[0].body.contains("Worker 2"));
    assert!(batch_wakeups[0].body.contains("Part 1 finished"));
    assert!(batch_wakeups[0].body.contains("Part 2 finished"));
    assert!(!batch_wakeups[0].body.contains("Other Group"));

    // Subsequent duplicate settle does not fire again.
    on_thread_presence_changed_at(&temp.db_path, "batch-1", PresenceState::Done, None);
    assert!(guard.take().is_empty());

    // Error on a running member of wave-2 also triggers immediate wakeup.
    on_thread_presence_changed_at(
        &temp.db_path,
        "other-group-1",
        PresenceState::Error,
        Some("Rate limit exceeded"),
    );
    let err_wakeups = guard.take();
    assert_eq!(err_wakeups.len(), 1);
    assert!(err_wakeups[0].body.contains("error"));
    assert!(err_wakeups[0].body.contains("Rate limit exceeded"));
}

#[test]
fn list_tasks_excludes_subagents_and_supports_unwatch_and_clear_completed() {
    let temp = TempDbGuard::new("list-unwatch-clear");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let _guard = TestWakeupGuard::for_owner(&owner);
    let now = now_unix_ms();

    let watched_child = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "child-represented",
        "Watched Thread",
        true,
        Some("on_each"),
        None,
    )
    .unwrap();
    let watched_done = register_watch_at(
        &temp.db_path,
        &owner,
        "terminal",
        "term-done",
        "Finished Terminal",
        true,
        Some("on_each"),
        None,
    )
    .unwrap();
    on_terminal_exited_at(&temp.db_path, "term-done", 0);

    // Direct subagent watch registration must be rejected: subagents are not background tasks.
    let sub_watch_err = register_watch_at(
        &temp.db_path,
        &owner,
        "subagent",
        "sub_rejected",
        "Subagent",
        false,
        Some("on_each"),
        None,
    )
    .expect_err("subagent watch must be rejected");
    assert!(sub_watch_err.contains("not background tasks"));

    // Legacy persisted subagent row in SQLite must never leak into owner or global listings.
    {
        let conn = open_db_at(&temp.db_path).expect("open db");
        conn.execute(
            "INSERT INTO background_tasks (
                id, owner_thread_id, target_kind, target_id, title, status, outlive,
                wake_policy, started_at_unix_ms, updated_at_unix_ms
            ) VALUES ('legacy-sub', ?1, 'subagent', 'sub-legacy-1', 'Legacy Subagent', 'running', 0, 'on_each', ?2, ?2)",
            params![owner, now],
        )
        .unwrap();
    }

    let subagent_runs = vec![
        json!({
            "subagentId": "sub_live",
            "childThreadId": "child-sub-2",
            "role": "Researcher",
            "status": "working",
            "latestActivity": "Inspecting modules",
            "startedAtUnixMs": now,
            "updatedAtUnixMs": now
        }),
        json!({
            "subagentId": "sub_done",
            "childThreadId": "child-done",
            "role": "Finished Subagent",
            "status": "completed",
            "startedAtUnixMs": now - 5_000,
            "updatedAtUnixMs": now - 1_000,
            "completedAtUnixMs": now - 1_000
        }),
    ];

    let listed = list_tasks_for_owner_with_runs_at(&temp.db_path, &owner, Some(&subagent_runs));
    assert_eq!(listed["activeCount"], 1);
    assert_eq!(listed["waitingCount"], 0);
    let tasks = listed["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 2);
    assert!(
        tasks.iter().all(|t| t["targetKind"] != "subagent"),
        "subagents must never appear in background task listings: {tasks:?}"
    );
    assert!(
        read_task_detail_at(&temp.db_path, "legacy-sub", Some(&owner), 1000).is_err(),
        "legacy subagent row must not be readable as a background task"
    );

    let global = list_all_tasks_at(&temp.db_path, 50);
    assert!(
        global["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["targetKind"] != "subagent"),
        "list_all_tasks must exclude legacy subagent rows"
    );

    // Unwatch removes watched_child without stopping it.
    assert!(unwatch_task_at(&temp.db_path, &watched_child.id, Some(&owner)).unwrap());
    assert!(!unwatch_task_at(&temp.db_path, &watched_child.id, Some(&owner)).unwrap());

    // Clear completed deletes watched_done.
    let cleared = clear_completed_tasks_at(&temp.db_path, &owner).unwrap();
    assert_eq!(cleared, 1);

    let after = list_tasks_for_owner_at(&temp.db_path, &owner, true);
    assert_eq!(after["tasks"].as_array().unwrap().len(), 0);
    assert!(read_task_detail_at(&temp.db_path, &watched_done.id, Some(&owner), 1000).is_err());
}

#[test]
fn spawn_managed_process_captures_stdout_and_fires_on_exit() {
    let done_signal = Arc::new((Mutex::new(None::<(String, i32, String)>), Condvar::new()));
    let signal_clone = Arc::clone(&done_signal);
    let task_id = format!("proc-unit-{}", uuid::Uuid::new_v4().simple());

    #[cfg(windows)]
    let cmd = "Write-Output 'kite-proc-stdout-ok'; exit 0";
    #[cfg(not(windows))]
    let cmd = "echo kite-proc-stdout-ok; exit 0";

    let pid = process::spawn_managed_process(task_id.clone(), cmd, "", move |tid, code, tail| {
        let (lock, cv) = &*signal_clone;
        let mut guard = lock.lock().unwrap();
        *guard = Some((tid, code, tail));
        cv.notify_all();
    })
    .expect("spawn_managed_process");
    assert!(pid > 0);

    let (lock, cv) = &*done_signal;
    let guard = lock.lock().unwrap();
    let (guard, timeout) = cv
        .wait_timeout_while(guard, Duration::from_secs(12), |val| val.is_none())
        .unwrap();
    assert!(!timeout.timed_out(), "process did not exit in time");
    let (exited_id, code, tail) = guard.as_ref().unwrap();
    assert_eq!(exited_id, &task_id);
    assert_eq!(*code, 0);
    assert!(
        tail.contains("kite-proc-stdout-ok"),
        "expected captured stdout, got: {tail:?}"
    );
    assert!(!process::is_process_running(&task_id));
}

#[test]
fn spawn_background_process_persists_tail_and_delivers_wakeup() {
    let temp = TempDbGuard::new("bg-proc-e2e");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    #[cfg(windows)]
    let cmd = "Write-Output 'hello-background-task-99'";
    #[cfg(not(windows))]
    let cmd = "echo hello-background-task-99";

    let rec = spawn_background_process_at(
        &temp.db_path,
        &owner,
        cmd,
        "",
        Some("Echo Task"),
        Some("on_each"),
        None,
    )
    .expect("spawn_background_process");
    assert_eq!(rec.target_kind, "process");
    assert_eq!(rec.title, "Echo Task");
    assert!(rec.pid.is_some());

    let deadline = Instant::now() + Duration::from_secs(12);
    let mut final_detail: Option<Value> = None;
    while Instant::now() < deadline {
        if let Ok(detail) = read_task_detail_at(&temp.db_path, &rec.id, Some(&owner), 4000) {
            if detail["task"]["status"] == "done" {
                final_detail = Some(detail);
                break;
            }
        }
        std::thread::sleep(Duration::from_millis(50));
    }

    let detail = final_detail.expect("background process should reach done status");
    assert_eq!(detail["task"]["exitCode"], 0);
    assert!(detail["output"]
        .as_str()
        .unwrap_or("")
        .contains("hello-background-task-99"));

    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 1);
    assert_eq!(wakeups[0].from_addr, format!("bg:{}", rec.id));
    assert!(wakeups[0].body.contains("Echo Task"));
    assert!(wakeups[0].body.contains("hello-background-task-99"));
}

#[test]
fn stop_managed_process_kills_sleeping_process_cleanly() {
    let temp = TempDbGuard::new("stop-proc");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    #[cfg(windows)]
    let cmd = "Start-Sleep -Seconds 30";
    #[cfg(not(windows))]
    let cmd = "sleep 30";

    let rec = spawn_background_process_at(
        &temp.db_path,
        &owner,
        cmd,
        "",
        Some("Sleeper"),
        Some("on_each"),
        None,
    )
    .expect("spawn sleeping process");
    assert!(process::is_process_running(&rec.id));

    let started_stop = Instant::now();
    let stop_res = stop_task_at(&temp.db_path, &rec.id, Some(&owner), true).expect("stop_task");
    assert_eq!(stop_res["stopped"], true);
    assert_eq!(stop_res["task"]["status"], "stopped");

    let deadline = Instant::now() + Duration::from_secs(5);
    while process::is_process_running(&rec.id) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(40));
    }
    assert!(
        !process::is_process_running(&rec.id),
        "managed process should no longer be running"
    );
    assert!(started_stop.elapsed() < Duration::from_secs(5));

    // Wait briefly to confirm waiter completion preserves "stopped" and does not emit spurious wakeup.
    std::thread::sleep(Duration::from_millis(200));
    let detail = read_task_detail_at(&temp.db_path, &rec.id, Some(&owner), 2000).unwrap();
    assert_eq!(detail["task"]["status"], "stopped");
    assert!(guard.take().is_empty());
}

#[test]
fn reconcile_on_startup_and_terminal_exit_hook() {
    let temp = TempDbGuard::new("reconcile-startup");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    {
        let conn = open_db_at(&temp.db_path).expect("open db");
        let now = now_unix_ms();
        conn.execute(
            "INSERT INTO background_tasks (
                id, owner_thread_id, target_kind, target_id, title, status, outlive,
                wake_policy, started_at_unix_ms, updated_at_unix_ms
            ) VALUES
                ('orphan-proc', ?1, 'process', 'orphan-proc', 'Orphan Proc', 'running', 1, 'on_each', ?2, ?2),
                ('orphan-term', ?1, 'terminal', 'term-1', 'Orphan Term', 'waiting', 1, 'on_each', ?2, ?2),
                ('orphan-sub', ?1, 'subagent', 'sub-1', 'Orphan Subagent', 'running', 0, 'on_each', ?2, ?2)",
            params![owner, now],
        )
        .unwrap();
    }

    reconcile_on_startup_at(&temp.db_path);

    {
        let conn = open_db_at(&temp.db_path).expect("open db");
        let sub_rows: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM background_tasks WHERE target_kind = 'subagent'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(sub_rows, 0, "startup reconcile must purge legacy subagent rows");
    }

    let proc_detail = read_task_detail_at(&temp.db_path, "orphan-proc", Some(&owner), 1000).unwrap();
    assert_eq!(proc_detail["task"]["status"], "stopped");
    assert_eq!(
        proc_detail["task"]["summary"],
        "Stopped when app restarted"
    );
    assert!(proc_detail["task"]["finishedAtUnixMs"].is_number());

    let term_detail = read_task_detail_at(&temp.db_path, "orphan-term", Some(&owner), 1000).unwrap();
    assert_eq!(term_detail["task"]["status"], "stopped");
    assert_eq!(
        term_detail["task"]["summary"],
        "Stopped when app restarted"
    );

    // Terminal exit hook marks active terminal watches and fires wakeup.
    let live_term = register_watch_at(
        &temp.db_path,
        &owner,
        "terminal",
        "live-term-42",
        "Build PTY",
        true,
        Some("on_each"),
        None,
    )
    .unwrap();
    on_terminal_exited_at(&temp.db_path, "live-term-42", 2);

    let term_after = read_task_detail_at(&temp.db_path, &live_term.id, Some(&owner), 1000).unwrap();
    assert_eq!(term_after["task"]["status"], "error");
    assert_eq!(term_after["task"]["exitCode"], 2);
    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 1);
    assert_eq!(wakeups[0].from_addr, "session:live-term-42");
    assert!(wakeups[0].body.contains("Exit code: 2"));
}

#[test]
fn on_all_barrier_holds_while_sibling_is_waiting_and_fires_once_unblocked_and_done() {
    let temp = TempDbGuard::new("on-all-waiting-barrier");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    let t_wait = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "wait-sib-1",
        "Blocked Worker",
        true,
        Some("on_all"),
        Some("wave-wait"),
    )
    .unwrap();
    let t_done = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "wait-sib-2",
        "Fast Worker",
        true,
        Some("on_all"),
        Some("wave-wait"),
    )
    .unwrap();

    // Sibling 1 enters waiting (Blocked on approval) -> immediate single waiting notice.
    on_thread_presence_changed_at(
        &temp.db_path,
        "wait-sib-1",
        PresenceState::Blocked,
        Some("Needs tool approval"),
    );
    let waiting_notices = guard.take();
    assert_eq!(waiting_notices.len(), 1);
    assert_eq!(waiting_notices[0].task_ids, vec![t_wait.id.clone()]);

    // Sibling 2 completes while sibling 1 is still `waiting` -> on_all batch barrier MUST hold!
    on_thread_presence_changed_at(
        &temp.db_path,
        "wait-sib-2",
        PresenceState::Done,
        Some("Fast worker done"),
    );
    assert!(
        guard.take().is_empty(),
        "on_all barrier must hold while sibling is waiting"
    );

    let done_mid = read_task_detail_at(&temp.db_path, &t_done.id, Some(&owner), 1000).unwrap();
    assert_eq!(done_mid["task"]["status"], "done");
    assert!(
        done_mid["task"]["lastNotifiedStatus"].is_null(),
        "waiting sibling must prevent batch marking done sibling as notified"
    );

    // Sibling 1 is approved -> Working -> Done -> consolidated batch digest fires once.
    on_thread_presence_changed_at(&temp.db_path, "wait-sib-1", PresenceState::Working, None);
    assert!(guard.take().is_empty());

    on_thread_presence_changed_at(
        &temp.db_path,
        "wait-sib-1",
        PresenceState::Done,
        Some("Blocked worker done"),
    );
    let batch = guard.take();
    assert_eq!(batch.len(), 1);
    assert_eq!(batch[0].from_addr, "batch:wave-wait");
    assert_eq!(batch[0].task_ids, vec![t_wait.id, t_done.id]);
    assert!(batch[0].body.contains("Blocked worker done"));
    assert!(batch[0].body.contains("Fast worker done"));
}

#[test]
fn register_watch_on_already_settled_or_waiting_target_wakes_owner_without_duplicates() {
    let temp = TempDbGuard::new("fast-settle-watch");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    // Target already settled before register_watch commits.
    let settled = register_watch_with_presence_at(
        &temp.db_path,
        &owner,
        "thread",
        "fast-done-thread",
        "Fast Worker",
        true,
        Some("on_each"),
        None,
        Some(PresenceState::Done),
    )
    .expect("register watch on settled thread");
    assert_eq!(settled.status, "done");

    let first_wakeups = guard.take();
    assert_eq!(first_wakeups.len(), 1);
    assert_eq!(first_wakeups[0].from_addr, "thread:fast-done-thread");
    assert_eq!(first_wakeups[0].task_ids, vec![settled.id.clone()]);

    // Re-registering watch on the same already-notified settled thread must not duplicate wakeup.
    let _again = register_watch_with_presence_at(
        &temp.db_path,
        &owner,
        "thread",
        "fast-done-thread",
        "Fast Worker",
        true,
        Some("on_each"),
        None,
        Some(PresenceState::Done),
    )
    .unwrap();
    assert!(guard.take().is_empty());

    // Target already blocked waiting on approval at watch registration also wakes owner.
    let blocked = register_watch_with_presence_at(
        &temp.db_path,
        &owner,
        "teammate",
        "fast-waiting-thread",
        "Waiting Teammate",
        true,
        Some("on_each"),
        None,
        Some(PresenceState::Blocked),
    )
    .expect("register watch on waiting thread");
    assert_eq!(blocked.status, "waiting");

    let wait_wakeups = guard.take();
    assert_eq!(wait_wakeups.len(), 1);
    assert_eq!(wait_wakeups[0].from_addr, "thread:fast-waiting-thread");
    assert_eq!(wait_wakeups[0].task_ids, vec![blocked.id]);
}

#[test]
fn revert_notified_status_and_flush_pending_owner_wakeups_on_unblock() {
    use crate::dispatch::policy::types::rejected;
    use crate::dispatch::types::{DispatchError, Receipt, ReceiptStatus};

    // Receipt helper correctly flags DestinationBlocked / Failed / Stalled vs Queued / Submitted.
    let blocked_receipt = rejected(
        "msg-1",
        "send",
        "thread:owner",
        DispatchError::DestinationBlocked,
    );
    assert!(receipt_delivery_failed(&blocked_receipt));
    let queued_receipt = Receipt::new(
        "msg-2",
        "send",
        ReceiptStatus::Queued,
        "thread:owner",
        false,
        Some("working".to_string()),
        None,
    );
    assert!(!receipt_delivery_failed(&queued_receipt));

    let temp = TempDbGuard::new("revert-flush-owner");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    let t1 = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "child-flush-1",
        "Child 1",
        true,
        Some("on_each"),
        None,
    )
    .unwrap();
    let t2 = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "child-flush-2",
        "Child 2 (Muted)",
        true,
        Some("none"),
        None,
    )
    .unwrap();

    on_thread_presence_changed_at(
        &temp.db_path,
        "child-flush-1",
        PresenceState::Done,
        Some("Child 1 result"),
    );
    on_thread_presence_changed_at(
        &temp.db_path,
        "child-flush-2",
        PresenceState::Done,
        Some("Child 2 muted"),
    );
    assert_eq!(guard.take().len(), 1);

    // Simulate failed wakeup delivery (e.g. DestinationBlocked while owner was waiting):
    // revert last_notified_status back to NULL.
    revert_notified_status_at(&temp.db_path, std::slice::from_ref(&t1.id));
    let after_revert = read_task_detail_at(&temp.db_path, &t1.id, Some(&owner), 1000).unwrap();
    assert!(after_revert["task"]["lastNotifiedStatus"].is_null());

    // Owner thread state change (no target watches on owner itself!) flushes pending owner wakeups.
    on_thread_state_changed_at(&temp.db_path, &owner);
    let flushed = guard.take();
    assert_eq!(flushed.len(), 1);
    assert_eq!(flushed[0].from_addr, "thread:child-flush-1");
    assert_eq!(flushed[0].task_ids, vec![t1.id.clone()]);
    assert!(flushed[0].body.contains("Child 1 result"));

    // Subsequent flush_pending_owner_wakeups_at does not double-deliver or wake muted tasks.
    flush_pending_owner_wakeups_at(&temp.db_path, &owner);
    assert!(guard.take().is_empty());
    let muted_detail = read_task_detail_at(&temp.db_path, &t2.id, Some(&owner), 1000).unwrap();
    assert!(muted_detail["task"]["lastNotifiedStatus"].is_null());
}

#[test]
fn time_based_reminder_natural_language_and_due_evaluation_with_tiers() {
    let temp = TempDbGuard::new("time-reminders");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    // 2026-12-12T15:00:00Z = 1797087600000 ms
    let base_now = parse_reminder_due_at_ms_with_offset("2026-12-12T15:00:00Z", 0, 0)
        .expect("parse ISO base time");
    let tomorrow_10 = parse_reminder_due_at_ms_with_offset("mañana a las 10", base_now, 0)
        .expect("parse 'mañana a las 10'");
    let expected_tomorrow_10 = parse_reminder_due_at_ms_with_offset("2026-12-13T10:00:00Z", 0, 0)
        .expect("parse expected ISO");
    assert_eq!(tomorrow_10, expected_tomorrow_10);

    let in_15_min = parse_reminder_due_at_ms_with_offset("en 15 minutos", base_now, 0)
        .expect("parse 'en 15 minutos'");
    assert_eq!(in_15_min, base_now + 15 * 60_000);

    let now_rem = create_time_reminder_at(
        &temp.db_path,
        &owner,
        None,
        "Revisar despliegue",
        Some("Verificar métricas de producción"),
        in_15_min,
        Some("now"),
    )
    .expect("create now time reminder");
    assert_eq!(now_rem.status, "pending");
    assert_eq!(now_rem.kind, "time");

    let digest_rem = create_time_reminder_at(
        &temp.db_path,
        &owner,
        None,
        "Chequear PRs pendientes",
        None,
        in_15_min,
        Some("digest"),
    )
    .expect("create digest time reminder");

    // Before due time: nothing fires.
    let before = evaluate_due_reminders_at(&temp.db_path, base_now + 60_000).unwrap();
    assert!(before.is_empty());
    assert!(guard.take().is_empty());

    // At/after due time: both trigger, but only 'now' emits reactive wakeup; 'digest' stays brief-only.
    let fired = evaluate_due_reminders_at(&temp.db_path, in_15_min).unwrap();
    assert_eq!(fired.len(), 2);
    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 1);
    assert_eq!(wakeups[0].task_ids, vec![now_rem.id.clone()]);
    assert!(wakeups[0].body.contains("Revisar despliegue"));

    let listed = list_reminders_at(&temp.db_path, Some(&owner), Some("triggered")).unwrap();
    assert_eq!(listed.len(), 2);
    let digest_stored = listed.iter().find(|r| r.id == digest_rem.id).unwrap();
    assert_eq!(digest_stored.delivered_tier.as_deref(), Some("digest"));

    // Idempotent re-evaluation does not double-fire.
    let again = evaluate_due_reminders_at(&temp.db_path, in_15_min + 60_000).unwrap();
    assert!(again.is_empty());
    assert!(guard.take().is_empty());
}

#[test]
fn condition_based_reminder_triggers_when_target_thread_settles() {
    let temp = TempDbGuard::new("condition-reminders");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);

    let rem = create_condition_reminder_at(
        &temp.db_path,
        &owner,
        None,
        "Probar cambios cuando termine X",
        Some("Avisar para probar el flujo en desktop"),
        Some("thread:worker-x"),
        Some("cuando termine X para probarlo"),
        Some("now"),
    )
    .expect("create condition reminder");
    assert_eq!(rem.kind, "condition");
    assert_eq!(rem.status, "pending");
    assert_eq!(rem.target_thread_id.as_deref(), Some("worker-x"));
    assert!(rem.linked_watch_id.is_some());

    // Target still working -> does not trigger.
    on_thread_presence_changed_at(&temp.db_path, "worker-x", PresenceState::Working, None);
    assert!(guard.take().is_empty());

    // Target finishes -> triggers condition reminder once and delivers via S2 tier.
    on_thread_presence_changed_at(
        &temp.db_path,
        "worker-x",
        PresenceState::Done,
        Some("Build and tests finished cleanly"),
    );
    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 1);
    assert_eq!(wakeups[0].from_addr, "thread:worker-x");
    assert!(wakeups[0].body.contains("Probar cambios cuando termine X"));
    assert!(wakeups[0].body.contains("Build and tests finished cleanly"));

    let pending = list_reminders_at(&temp.db_path, Some(&owner), Some("pending")).unwrap();
    assert!(pending.is_empty());
    let triggered = list_reminders_at(&temp.db_path, Some(&owner), Some("triggered")).unwrap();
    assert_eq!(triggered.len(), 1);
    assert_eq!(triggered[0].id, rem.id);
    assert_eq!(triggered[0].delivered_tier.as_deref(), Some("now"));

    // Subsequent state notifications do not re-trigger.
    on_thread_presence_changed_at(&temp.db_path, "worker-x", PresenceState::Done, None);
    assert!(guard.take().is_empty());
}

#[test]
fn time_reminders_now_push_cap_consumes_single_slot_per_reminder_across_db_and_notifications() {
    let temp = TempDbGuard::new("reminder-now-cap");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let guard = TestWakeupGuard::for_owner(&owner);
    // Ensure stores are initialized so live notification upsert runs in test mode.
    let _ = crate::persist::notifications();

    // Use today's UTC date so deliver_triggered_reminder_at and upsert_agent_proactive_notification
    // share the same UTC day key, and reset the Argos counter for today around this test.
    let base_ms = now_unix_ms() - 10_000;
    crate::notifications::clear_now_push_count_for_test(
        crate::persist::ARGOS_PRIMARY_AGENT_ID,
        base_ms,
    );
    struct ResetTodayGuard(i64);
    impl Drop for ResetTodayGuard {
        fn drop(&mut self) {
            crate::notifications::clear_now_push_count_for_test(
                crate::persist::ARGOS_PRIMARY_AGENT_ID,
                self.0,
            );
        }
    }
    let _reset_guard = ResetTodayGuard(base_ms);

    let mut ids = Vec::new();
    for idx in 1..=4 {
        let rem = create_time_reminder_at(
            &temp.db_path,
            &owner,
            None,
            &format!("Now reminder {idx}"),
            Some(&format!("Body {idx}")),
            base_ms + idx * 1_000,
            Some("now"),
        )
        .expect("create now reminder");
        ids.push(rem.id);
    }

    let fired = evaluate_due_reminders_at(&temp.db_path, base_ms + 5_000)
        .expect("evaluate all 4 reminders");
    assert_eq!(fired.len(), 4);

    // Exactly 3 Now wakeups emitted (4th downgraded to Digest -> no wakeup).
    let wakeups = guard.take();
    assert_eq!(wakeups.len(), 3, "first 3 Now reminders must emit wakeups, 4th must downgrade");

    let stored = list_reminders_at(&temp.db_path, Some(&owner), Some("triggered")).unwrap();
    let notifs = crate::persist::notifications().lock().unwrap().clone();

    for (idx, rid) in ids.iter().enumerate() {
        let db_rec = stored
            .iter()
            .find(|r| r.id == *rid)
            .expect("triggered reminder in SQLite");
        let notif_id = format!("agent_proactive_argosReminder_{rid}");
        let notif = notifs
            .iter()
            .find(|n| n.get("id").and_then(Value::as_str) == Some(notif_id.as_str()))
            .expect("notification record upserted");

        if idx < 3 {
            assert_eq!(
                db_rec.delivered_tier.as_deref(),
                Some("now"),
                "reminder #{} should be 'now' in SQLite",
                idx + 1
            );
            assert_eq!(
                notif.get("tier").and_then(Value::as_str),
                Some("now"),
                "reminder #{} should be 'now' in notifications",
                idx + 1
            );
            assert!(
                notif.get("downgradedReason").is_none_or(Value::is_null),
                "reminder #{} should not be downgraded",
                idx + 1
            );
        } else {
            assert_eq!(
                db_rec.delivered_tier.as_deref(),
                Some("digest"),
                "4th reminder should downgrade to 'digest' in SQLite"
            );
            assert_eq!(
                notif.get("tier").and_then(Value::as_str),
                Some("digest"),
                "4th reminder should downgrade to 'digest' in notifications"
            );
            assert_eq!(
                notif.get("downgradedReason").and_then(Value::as_str),
                Some("daily_now_cap_reached")
            );
        }
    }
}

#[test]
fn subagent_child_threads_cannot_be_watched_as_background_tasks_and_legacy_rows_are_filtered() {
    let temp = TempDbGuard::new("subagent-thread-filter");
    let owner = format!("owner-bg-{}", uuid::Uuid::new_v4().simple());
    let sub_tid = format!("sub-child-{}", uuid::Uuid::new_v4().simple());
    let top_tid = format!("top-thread-{}", uuid::Uuid::new_v4().simple());
    let _guard = TestWakeupGuard::for_owner(&owner);
    let now = now_unix_ms();

    {
        let mut all = crate::persist::threads().lock().unwrap();
        all.push(json!({
            "id": sub_tid,
            "title": "backend",
            "parentThreadId": owner,
            "startedByAgent": true,
            "subagentRole": "backend",
            "sideChat": true,
            "ephemeral": true,
            "status": "idle"
        }));
        all.push(json!({
            "id": top_tid,
            "title": "Standalone Launched Thread",
            "status": "running"
        }));
    }

    // 1. Registering a watch on a subagent child thread or remote subagent address must fail.
    let sub_err = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        &sub_tid,
        "Macro-Ola 1A",
        true,
        Some("on_all"),
        Some("macro-wave-a"),
    )
    .expect_err("watching subagent child thread as background task must be rejected");
    assert!(sub_err.contains("not background tasks"));

    let remote_err = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "remote:vps-1:thread:t-remote-1",
        "Remote Worker",
        true,
        Some("on_each"),
        None,
    )
    .expect_err("watching remote subagent address as background task must be rejected");
    assert!(remote_err.contains("not background tasks"));

    // 2. Legitimate top-level launched threads remain watchable as background tasks.
    let top_watch = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        &top_tid,
        "Standalone Launched Thread",
        true,
        Some("on_each"),
        None,
    )
    .expect("legitimate top-level thread watch must succeed");

    // 3. Simulate a legacy persisted SQLite row with target_kind='thread' pointing at the subagent.
    {
        let conn = open_db_at(&temp.db_path).expect("open db");
        conn.execute(
            "INSERT INTO background_tasks (
                id, owner_thread_id, target_kind, target_id, title, status, outlive,
                wake_policy, started_at_unix_ms, updated_at_unix_ms
            ) VALUES ('legacy-sub-thread', ?1, 'thread', ?2, 'Macro-Ola 1A', 'done', 1, 'on_all', ?3, ?3)",
            params![owner, sub_tid, now],
        )
        .unwrap();
    }

    let owner_list = list_tasks_for_owner_with_runs_at(&temp.db_path, &owner, None);
    let owner_tasks = owner_list["tasks"].as_array().unwrap();
    assert_eq!(owner_tasks.len(), 1, "only the top-level thread should remain visible: {owner_tasks:?}");
    assert_eq!(owner_tasks[0]["id"], json!(top_watch.id));

    let global_list = list_all_tasks_at(&temp.db_path, 50);
    let global_tasks = global_list["tasks"].as_array().unwrap();
    assert!(
        !global_tasks.iter().any(|t| t["targetId"] == sub_tid),
        "legacy subagent thread row must be excluded from list_all_tasks: {global_tasks:?}"
    );
    assert!(
        read_task_detail_at(&temp.db_path, "legacy-sub-thread", Some(&owner), 1000).is_err(),
        "legacy subagent thread row must not be readable as a background task"
    );

    // Cleanup test threads from in-memory store.
    crate::persist::threads()
        .lock()
        .unwrap()
        .retain(|t| {
            let id = t.get("id").and_then(Value::as_str);
            id != Some(sub_tid.as_str()) && id != Some(top_tid.as_str())
        });
}

#[test]
fn interactive_write_task_stdin_matches_echo_and_excludes_pre_write_markers() {
    let temp = TempDbGuard::new("interactive-stdin");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let _guard = TestWakeupGuard::for_owner(&owner);

    #[cfg(windows)]
    let cmd = "[Console]::Out.WriteLine('MARKER_DUP'); [Console]::Out.WriteLine('READY_FOR_INPUT'); [Console]::Out.Flush(); while ($null -ne ($line = [Console]::In.ReadLine())) { if ($line -eq 'EMIT_DUP') { Start-Sleep -Milliseconds 100; [Console]::Out.WriteLine('MARKER_DUP'); } else { [Console]::Out.WriteLine('ECHO:' + $line); } [Console]::Out.Flush(); if ($line -eq 'QUIT') { break } }";
    #[cfg(not(windows))]
    let cmd = "printf 'MARKER_DUP\\nREADY_FOR_INPUT\\n'; while IFS= read -r line; do if [ \"$line\" = 'EMIT_DUP' ]; then sleep 0.1; printf 'MARKER_DUP\\n'; else printf 'ECHO:%s\\n' \"$line\"; fi; [ \"$line\" = 'QUIT' ] && break; done";

    let (rec, spawn_wait) = spawn_background_process_with_wait_at(
        &temp.db_path,
        &owner,
        cmd,
        "",
        Some("Interactive REPL"),
        Some("none"),
        None,
        Some("^READY_FOR_INPUT$"),
        None,
        Some(12_000),
        4000,
    )
    .expect("spawn_background_process_with_wait_at");

    let initial = spawn_wait.expect("initial WaitOutcome should be present");
    assert!(initial.matched, "expected READY_FOR_INPUT match, got: {initial:?}");
    assert!(!initial.timed_out);

    // Earlier MARKER_DUP before write must NOT satisfy a post-write wait_for.
    let pre_write_check = write_task_stdin_at(
        &temp.db_path,
        &rec.id,
        Some(&owner),
        "PING\n",
        Some("^MARKER_DUP$"),
        None,
        Some(250),
        4000,
    )
    .expect("write PING");
    assert_eq!(pre_write_check["task_id"], rec.id);
    assert_eq!(pre_write_check["written_bytes"], 5);
    assert_eq!(pre_write_check["matched"], false);
    assert_eq!(pre_write_check["timed_out"], true);
    let ping_out = pre_write_check["output"].as_str().unwrap_or("");
    assert!(
        ping_out.contains("ECHO:PING"),
        "expected ECHO:PING in post-write output, got: {ping_out:?}"
    );
    assert!(
        !ping_out.contains("MARKER_DUP"),
        "post-write output must exclude pre-write MARKER_DUP, got: {ping_out:?}"
    );

    // Post-write emission of MARKER_DUP DOES satisfy wait_for.
    let dup_write = write_task_stdin_at(
        &temp.db_path,
        &rec.id,
        Some(&owner),
        "EMIT_DUP\n",
        Some("^MARKER_DUP$"),
        None,
        Some(5_000),
        4000,
    )
    .expect("write EMIT_DUP");
    assert_eq!(dup_write["matched"], true);
    assert_eq!(dup_write["timed_out"], false);
    assert!(dup_write["output"]
        .as_str()
        .unwrap_or("")
        .contains("MARKER_DUP"));

    let quit_write = write_task_stdin_at(
        &temp.db_path,
        &rec.id,
        Some(&owner),
        "QUIT\n",
        Some("^ECHO:QUIT$"),
        None,
        Some(5_000),
        4000,
    )
    .expect("write QUIT");
    assert_eq!(quit_write["matched"], true);

    let deadline = Instant::now() + Duration::from_secs(5);
    while process::is_process_running(&rec.id) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(30));
    }
    if process::is_process_running(&rec.id) {
        let _ = stop_task_at(&temp.db_path, &rec.id, Some(&owner), true);
    }
}

#[test]
fn wait_for_port_detects_local_tcp_listener_and_times_out_when_closed() {
    let temp = TempDbGuard::new("port-probe");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let _guard = TestWakeupGuard::for_owner(&owner);

    #[cfg(windows)]
    let cmd = "Start-Sleep -Seconds 20";
    #[cfg(not(windows))]
    let cmd = "sleep 20";

    let rec = spawn_background_process_at(
        &temp.db_path,
        &owner,
        cmd,
        "",
        Some("Port Probe Sleeper"),
        Some("none"),
        None,
    )
    .expect("spawn sleeper");

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind open listener");
    let open_port = listener.local_addr().unwrap().port();

    let open_detail = read_task_detail_with_wait_at(
        &temp.db_path,
        &rec.id,
        Some(&owner),
        2000,
        Some(&format!("port:{open_port}")),
        None,
        Some(3_000),
    )
    .expect("read_task_detail_with_wait_at on open port");
    assert_eq!(open_detail["wait"]["matched"], true);
    assert_eq!(open_detail["wait"]["timed_out"], false);
    assert_eq!(open_detail["wait"]["wait_for"], format!("port:{open_port}"));

    drop(listener);

    let closed_listener =
        std::net::TcpListener::bind("127.0.0.1:0").expect("bind transient listener");
    let closed_port = closed_listener.local_addr().unwrap().port();
    drop(closed_listener);

    let closed_outcome = process::wait_for_process_output(
        &rec.id,
        Some(&format!("port:{closed_port}")),
        None,
        Some(120),
        None,
        2000,
    )
    .expect("wait_for_process_output on closed port");
    assert!(!closed_outcome.matched);
    assert!(closed_outcome.timed_out);

    let _ = stop_task_at(&temp.db_path, &rec.id, Some(&owner), true);
}

#[test]
fn ring_buffer_1mib_trims_utf8_wrap_boundaries_cleanly() {
    assert_eq!(process::TAIL_BUFFER_BYTES, 1024 * 1024);
    let mut state = process::ProcessOutputState::new(false, false);

    // Fill exactly 1 MiB with 4-byte UTF-8 emojis (262,144 * 4 = 1,048,576 bytes).
    let emoji_block = "😀".repeat(1024); // 4096 bytes
    for _ in 0..256 {
        state.append_bytes(emoji_block.as_bytes(), process::TAIL_BUFFER_BYTES);
    }
    assert_eq!(state.buffer_len(), process::TAIL_BUFFER_BYTES);
    assert_eq!(state.base_offset(), 0);

    // Wrap across +1, +2, +3 byte offsets inside 4-byte codepoints and 3-byte CJK chars.
    let mut total_written = process::TAIL_BUFFER_BYTES as u64;
    for chunk in [b"a".as_slice(), b"bc".as_slice(), "中".as_bytes(), "😀".as_bytes()] {
        state.append_bytes(chunk, process::TAIL_BUFFER_BYTES);
        total_written += chunk.len() as u64;
        let bytes = state.collect_all_bytes();
        assert!(bytes.len() <= process::TAIL_BUFFER_BYTES);
        let as_str = std::str::from_utf8(&bytes)
            .expect("ring buffer front must align to valid UTF-8 boundary after trim");
        let decoded = process::decode_bytes_slice(&bytes, usize::MAX);
        assert!(!decoded.contains('\u{FFFD}'));
        assert_eq!(decoded, as_str);
        assert_eq!(state.end_offset(), total_written);
    }

    // Oversized single chunk > 1 MiB starting mid-codepoint must also trim cleanly.
    let oversized = format!("{}Z", "😀".repeat(262_145)); // 1,048,581 bytes
    state.append_bytes(oversized.as_bytes(), process::TAIL_BUFFER_BYTES);
    let bytes = state.collect_all_bytes();
    assert!(bytes.len() <= process::TAIL_BUFFER_BYTES);
    let as_str = std::str::from_utf8(&bytes).expect("oversized wrap must stay valid UTF-8");
    assert!(as_str.ends_with('Z'));
}

#[test]
fn fifo_consumer_tickets_serialize_concurrent_waiters_without_deadlock() {
    let temp = TempDbGuard::new("fifo-waiters");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());
    let _guard = TestWakeupGuard::for_owner(&owner);

    #[cfg(windows)]
    let cmd = "Start-Sleep -Seconds 20";
    #[cfg(not(windows))]
    let cmd = "sleep 20";

    let rec = spawn_background_process_at(
        &temp.db_path,
        &owner,
        cmd,
        "",
        Some("FIFO Sleeper"),
        Some("none"),
        None,
    )
    .expect("spawn sleeper");

    let order = Arc::new(Mutex::new(Vec::<&'static str>::new()));
    let id_1 = rec.id.clone();
    let order_1 = Arc::clone(&order);
    let t1 = std::thread::spawn(move || {
        let res = process::wait_for_process_output(
            &id_1,
            Some("NEVER_MATCH_1"),
            None,
            Some(200),
            None,
            1000,
        )
        .expect("thread 1 wait");
        assert!(!res.matched);
        assert!(res.timed_out);
        order_1.lock().unwrap().push("first");
    });

    std::thread::sleep(Duration::from_millis(40));

    let id_2 = rec.id.clone();
    let order_2 = Arc::clone(&order);
    let t2 = std::thread::spawn(move || {
        let res = process::wait_for_process_output(
            &id_2,
            Some("NEVER_MATCH_2"),
            None,
            Some(500),
            None,
            1000,
        )
        .expect("thread 2 wait");
        assert!(!res.matched);
        assert!(res.timed_out);
        order_2.lock().unwrap().push("second");
    });

    t1.join().expect("join thread 1");
    t2.join().expect("join thread 2");
    assert_eq!(*order.lock().unwrap(), vec!["first", "second"]);

    // Verify stop_task_at wakes an active waiter promptly rather than waiting for full timeout.
    let id_3 = rec.id.clone();
    let started = Instant::now();
    let t3 = std::thread::spawn(move || {
        process::wait_for_process_output(
            &id_3,
            Some("NEVER_MATCH_3"),
            None,
            Some(10_000),
            None,
            1000,
        )
    });
    std::thread::sleep(Duration::from_millis(50));
    let _ = stop_task_at(&temp.db_path, &rec.id, Some(&owner), true).expect("stop sleeper");
    let res3 = t3.join().expect("join thread 3").expect("wait on stopped task");
    assert!(!res3.matched);
    assert!(!res3.timed_out);
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "stop_task should wake active waiter immediately"
    );
}

#[test]
fn invalid_wait_for_specs_and_non_process_stdin_return_clean_errors() {
    let temp = TempDbGuard::new("invalid-wait-for");
    let owner = format!("owner-{}", uuid::Uuid::new_v4().simple());

    assert!(process::wait_for_process_output(
        "nonexistent",
        Some("[unclosed"),
        None,
        None,
        None,
        1000,
    )
    .is_err());
    assert!(process::wait_for_process_output(
        "nonexistent",
        Some("port:0"),
        None,
        None,
        None,
        1000,
    )
    .is_err());
    assert!(process::wait_for_process_output(
        "nonexistent",
        Some("port:70000"),
        None,
        None,
        None,
        1000,
    )
    .is_err());

    assert!(spawn_background_process_with_wait_at(
        &temp.db_path,
        &owner,
        "echo hi",
        "",
        None,
        None,
        None,
        Some("port:0"),
        None,
        None,
        1000,
    )
    .is_err());

    let watched = register_watch_at(
        &temp.db_path,
        &owner,
        "thread",
        "thread-xyz",
        "Watched Thread",
        true,
        Some("none"),
        None,
    )
    .expect("register thread watch");

    let non_proc_err = write_task_stdin_at(
        &temp.db_path,
        &watched.id,
        Some(&owner),
        "hello\n",
        None,
        None,
        None,
        1000,
    )
    .expect_err("write_task_stdin on thread watch must fail");
    assert!(non_proc_err.contains("only supported for process tasks"));

    let bad_regex_err = write_task_stdin_at(
        &temp.db_path,
        &watched.id,
        Some(&owner),
        "hello\n",
        Some("[invalid"),
        None,
        None,
        1000,
    )
    .expect_err("invalid regex must fail");
    assert!(bad_regex_err.contains("Invalid wait_for regex"));
}
