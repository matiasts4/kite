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
fn list_tasks_merges_and_dedups_subagents_plus_unwatch_and_clear_completed() {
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

    let subagent_runs = vec![
        // Already represented in background_tasks by childThreadId -> must NOT duplicate.
        json!({
            "subagentId": "sub_dup",
            "childThreadId": "child-represented",
            "role": "Duplicate",
            "status": "running",
            "startedAtUnixMs": now,
            "updatedAtUnixMs": now
        }),
        // Active unrepresented subagent -> must appear with target_kind="subagent", outlive=false.
        json!({
            "subagentId": "sub_live",
            "childThreadId": "child-sub-2",
            "role": "Researcher",
            "status": "working",
            "latestActivity": "Inspecting modules",
            "startedAtUnixMs": now,
            "updatedAtUnixMs": now
        }),
        // Finished subagent older than 30 minutes -> must be filtered out.
        json!({
            "subagentId": "sub_stale",
            "childThreadId": "child-stale",
            "role": "Stale",
            "status": "completed",
            "startedAtUnixMs": now - 3_600_000,
            "updatedAtUnixMs": now - 3_600_000,
            "completedAtUnixMs": now - 3_600_000
        }),
    ];

    let listed = list_tasks_for_owner_with_runs_at(&temp.db_path, &owner, Some(&subagent_runs));
    assert_eq!(listed["activeCount"], 2);
    assert_eq!(listed["waitingCount"], 0);
    let tasks = listed["tasks"].as_array().unwrap();
    assert_eq!(tasks.len(), 3);
    let sub_entry = tasks
        .iter()
        .find(|t| t["subagentId"] == "sub_live")
        .expect("synthesized subagent entry");
    assert_eq!(sub_entry["targetKind"], "subagent");
    assert_eq!(sub_entry["status"], "running");
    assert_eq!(sub_entry["outlive"], false);

    // Unwatch removes watched_child without stopping it.
    assert!(unwatch_task_at(&temp.db_path, &watched_child.id, Some(&owner)).unwrap());
    assert!(!unwatch_task_at(&temp.db_path, &watched_child.id, Some(&owner)).unwrap());

    // Clear completed deletes watched_done.
    let cleared = clear_completed_tasks_at(&temp.db_path, &owner).unwrap();
    assert_eq!(cleared, 1);

    let after = list_tasks_for_owner_at(&temp.db_path, &owner, false);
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
                ('orphan-term', ?1, 'terminal', 'term-1', 'Orphan Term', 'waiting', 1, 'on_each', ?2, ?2)",
            params![owner, now],
        )
        .unwrap();
    }

    reconcile_on_startup_at(&temp.db_path);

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
