    #[allow(unused_imports)]
    use super::*;
    #[allow(unused_imports)]
    use crate::persist::{agents, body, db_connection, persist, routines};
    #[allow(unused_imports)]
    use serde_json::{json, Value};
    #[allow(unused_imports)]
    use std::collections::{HashMap, HashSet};
    #[allow(unused_imports)]
    use std::path::{Path, PathBuf};
    #[allow(unused_imports)]
    use std::sync::{atomic::Ordering, Mutex};
    #[allow(unused_imports)]
    use std::time::Duration;
    #[allow(unused_imports)]
    use uuid::Uuid;

    fn record(id: &str, agent: &str, name: &str, author: Value) -> Value {
        json!({
            "id": id,
            "agentId": agent,
            "name": name,
            "prompt": "Check the build",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "author": author,
            "workspaceId": null,
            "createdAtUnixMs": 1000,
            "nextRunAtUnixMs": 3601000,
            "lastRunAtUnixMs": null,
            "lastRunThreadId": null,
            "lastError": null
        })
    }

    fn revision_of(snapshot: &Value, agent_id: &str) -> String {
        snapshot["agentRevisions"]
            .as_array()
            .expect("revisions")
            .iter()
            .find(|entry| entry["agentId"] == agent_id)
            .and_then(|entry| entry["revision"].as_str())
            .expect("revision for agent")
            .to_string()
    }

    #[test]
    fn text_validation_trims_and_rejects_empty_or_control_characters() {
        assert_eq!(validate_text("  Morning inbox  ", "Routine name", 160, 1024, false).unwrap(), "Morning inbox");
        assert!(validate_text("   ", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("bad\u{7}name", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("line one\nline two", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("line one\nline two", "Routine prompt", 64000, 262144, true).is_ok());
        assert!(validate_text(&"x".repeat(161), "Routine name", 160, 1024, false).is_err());
    }

    #[test]
    fn cadence_validation_enforces_interval_floor_and_clock_bounds() {
        let interval = |seconds: Value| json!({ "kind": "interval", "seconds": seconds });
        assert!(validate_cadence(Some(&interval(json!(899)))).is_err());
        assert!(validate_cadence(Some(&interval(json!(900)))).is_ok());
        assert!(validate_cadence(Some(&json!({ "kind": "interval", "seconds": 900, "extra": 1 }))).is_err());

        let clock = |hour: Value, minute: Value, weekdays: Value| {
            json!({ "kind": "clock", "hour": hour, "minute": minute, "weekdays": weekdays })
        };
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), Value::Null))).is_ok());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([2, 3, 4, 5, 6])))).is_ok());
        assert!(validate_cadence(Some(&clock(json!(24), json!(0), Value::Null))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(60), Value::Null))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([3, 2])))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([2, 2])))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([])))).is_err());
        assert!(validate_cadence(Some(&json!({ "kind": "clock", "hour": 9, "minute": 0 }))).is_err());
    }

    #[test]
    fn next_run_uses_interval_offsets_and_utc_clock_slots() {
        let hourly = json!({ "kind": "interval", "seconds": 3600 });
        assert_eq!(next_run_after(&hourly, 1000), 1000 + 3_600_000);

        // 1970-01-01 (Thursday) 00:00 UTC is the epoch origin.
        let daily_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": null });
        assert_eq!(next_run_after(&daily_nine, 0), 9 * MS_PER_HOUR);
        // From 09:00 on a Thursday, the next Thursday slot is seven days later.
        let thursday_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": [5] });
        assert_eq!(next_run_after(&thursday_nine, 9 * MS_PER_HOUR), 7 * MS_PER_DAY + 9 * MS_PER_HOUR);
        // Sunday (1) is three days after the Thursday epoch origin.
        let sunday_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": [1] });
        assert_eq!(next_run_after(&sunday_nine, 0), 3 * MS_PER_DAY + 9 * MS_PER_HOUR);
    }

    #[test]
    fn revision_is_stable_per_agent_content_and_ignores_legacy_author_shape() {
        let legacy = vec![record("r1", "agent-a", "Health", json!({ "kind": "user" }))];
        let current = vec![record("r1", "agent-a", "Health", json!("builder"))];
        let first = agent_revision(&legacy, "agent-a");
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(first, agent_revision(&current, "agent-a"));
        assert_ne!(first, agent_revision(&current, "agent-b"));

        let renamed = vec![record("r1", "agent-a", "Renamed", json!("builder"))];
        assert_ne!(first, agent_revision(&renamed, "agent-a"));
        assert_eq!(agent_revision(&[], "agent-a"), agent_revision(&[], "agent-a"));
    }

    #[test]
    fn legacy_author_objects_normalize_to_contract_values() {
        assert_eq!(normalize_record(&record("r", "a", "n", json!({ "kind": "agent" })))["author"], "agent");
        assert_eq!(normalize_record(&record("r", "a", "n", json!("agent")))["author"], "agent");
        assert_eq!(normalize_record(&record("r", "a", "n", json!({ "kind": "user" })))["author"], "builder");
    }

    #[test]
    fn only_chat_backed_engines_can_run_a_routine() {
        assert_eq!(chat_provider_for_engine("claude"), Some("claude"));
        assert_eq!(chat_provider_for_engine("claude-code"), Some("claude"));
        assert_eq!(chat_provider_for_engine("codex"), Some("codex"));
        assert_eq!(chat_provider_for_engine("cursor"), Some("cursor"));
        assert_eq!(chat_provider_for_engine("cursor-agent"), Some("cursor"));
        assert_eq!(chat_provider_for_engine("grok"), Some("grok"));
        assert_eq!(chat_provider_for_engine("opencode"), Some("opencode"));
        assert_eq!(chat_provider_for_engine("open-code"), Some("opencode"));
        assert_eq!(chat_provider_for_engine("antigravity"), Some("antigravity"));
        assert_eq!(chat_provider_for_engine("agy"), Some("antigravity"));
        assert_eq!(chat_provider_for_engine("gemini"), Some("gemini"));
        assert_eq!(chat_provider_for_engine("terminal"), None);
        assert_eq!(chat_provider_for_engine("powershell"), None);
    }

    #[test]
    fn permission_mode_validation_defaults_to_full_access_and_rejects_invalid() {
        assert_eq!(validate_permission_mode(None).unwrap(), "fullAccess");
        assert_eq!(validate_permission_mode(Some(&Value::Null)).unwrap(), "fullAccess");
        assert_eq!(validate_permission_mode(Some(&json!("readOnly"))).unwrap(), "readOnly");
        assert_eq!(validate_permission_mode(Some(&json!("auto"))).unwrap(), "auto");
        assert_eq!(validate_permission_mode(Some(&json!("fullAccess"))).unwrap(), "fullAccess");
        assert!(validate_permission_mode(Some(&json!("invalidMode"))).is_err());
    }

    #[test]
    fn routine_scheduler_tick_respects_due_enabled_overlapping_and_scheduling_permission() {
        let agent_ok = "11111111-1111-4111-8111-111111111111";
        let agent_blocked = "22222222-2222-4222-8222-222222222222";
        let now = 10_000_000i64;

        let mut list = vec![
            json!({
                "id": "r-due",
                "agentId": agent_ok,
                "name": "Due",
                "prompt": "Run check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 10_000,
                "nextRunAtUnixMs": now - 5_000_000,
                "permissionMode": "auto"
            }),
            json!({
                "id": "r-disabled",
                "agentId": agent_ok,
                "name": "Disabled",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": false,
                "nextRunAtUnixMs": now - 1000
            }),
            json!({
                "id": "r-future",
                "agentId": agent_ok,
                "name": "Future",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now + 60_000
            }),
            json!({
                "id": "r-disallowed",
                "agentId": agent_blocked,
                "name": "Disallowed",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000
            }),
        ];

        let allowed_fn = |id: &str| id != agent_blocked;
        let running_fn = |record: &Value| record.get("id").and_then(Value::as_str) == Some("r-running");
        let due = select_and_advance_due_routines(&mut list, now, allowed_fn, running_fn);
        assert_eq!(due, vec![(agent_ok.to_string(), "r-due".to_string())]);
        let next_due = list[0]["nextRunAtUnixMs"].as_i64().unwrap();
        assert!(next_due > now, "overdue routine must advance into the future");
        assert_eq!(next_due, now + 900_000);

        // Running again at the same `now` must not re-fire (no catch-up burst).
        let due_again = select_and_advance_due_routines(&mut list, now, allowed_fn, running_fn);
        assert!(due_again.is_empty());
    }

    // Exercises the commands against the Studio store. It only runs when APPDATA points at an isolated
    // directory whose name contains "f5-routines-test", so it never writes to the user's real state.
    // It uses an engine without a chat provider, so no provider process is spawned.
    #[test]
    fn command_lifecycle_runs_against_isolated_store() {
        if !crate::persist::state_path().to_string_lossy().contains("f5-routines-test") {
            eprintln!("skipped: set APPDATA to an isolated directory containing 'f5-routines-test'");
            return;
        }
        let antigravity = "c3333333-3333-4333-8333-333333333333";
        let snapshot = list_routines_sync(None);
        assert_eq!(snapshot["schemaVersion"], 1);
        let revision = revision_of(&snapshot, antigravity);

        let name = format!("F5 probe {}", Uuid::new_v4());
        let created = create_routine(Some(json!({
            "request": {
                "supportedSchemaVersion": 1,
                "agentId": antigravity,
                "expectedRevision": revision,
                "draft": {
                    "name": name,
                    "prompt": "Probe prompt",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": null
                }
            }
        })))
        .expect("create should succeed");
        let created_routine = created["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == name.as_str())
            .expect("created routine present")
            .clone();
        let routine_id = created_routine["id"].as_str().unwrap().to_string();
        assert_eq!(created_routine["enabled"], true);
        assert_eq!(created_routine["author"], "builder");

        let stale = create_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "expectedRevision": revision,
                "draft": { "name": "Stale", "prompt": "Stale", "cadence": { "kind": "interval", "seconds": 3600 }, "workspaceId": null }
            }
        })))
        .expect_err("stale revision must conflict");
        assert_eq!(stale.code, "routine_conflict");

        let fresh = revision_of(&created, antigravity);
        let updated = update_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": fresh,
                "update": { "name": format!("{name} edited"), "prompt": "Probe prompt", "cadence": { "kind": "clock", "hour": 9, "minute": 0, "weekdays": null }, "workspaceId": null }
            }
        })))
        .expect("update should succeed");
        let edited = updated["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == routine_id.as_str())
            .expect("updated routine present")
            .clone();
        assert_eq!(edited["name"], format!("{name} edited").as_str());

        let paused = set_routine_enabled(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&updated, antigravity),
                "enabled": false
            }
        })))
        .expect("toggle should succeed");
        let paused_routine = paused["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == routine_id.as_str())
            .unwrap()
            .clone();
        assert_eq!(paused_routine["enabled"], false);

        let run_request = Uuid::new_v4().to_string();
        let run_error = run_routine_now(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity),
                "requestId": run_request
            }
        })))
        .expect_err("antigravity has no chat provider");
        assert_eq!(run_error.code, "routine_runtime_unavailable");
        // A failed run releases its request id, so a retry is not reported as pending.
        let retry_error = run_routine_now(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity),
                "requestId": run_request
            }
        })))
        .expect_err("retry still reports the missing provider");
        assert_eq!(retry_error.code, "routine_runtime_unavailable");

        let deleted = delete_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity)
            }
        })))
        .expect("delete should succeed");
        assert_eq!(deleted["deleted"], true);
        let gone = deleted["snapshot"]["routines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["id"] != routine_id.as_str());
        assert!(gone);
    }

    #[test]
    fn cron_parser_evaluates_5_field_utc_schedules() {
        let sched = parse_cron_expr("15 9 * * 1-5").expect("valid weekday 9:15 cron");
        assert_eq!(sched.minutes, vec![15]);
        assert_eq!(sched.hours, vec![9]);
        assert_eq!(sched.weekdays, vec![1, 2, 3, 4, 5]);
        assert!(parse_cron_expr("invalid cron").is_err());

        // 2026-01-02 09:00:00 UTC (Friday -> dow=5)
        let friday_0900 = 1_767_344_400_000i64;
        let next = next_cron_after("15 9 * * 1-5", friday_0900);
        assert_eq!(next, friday_0900 + 15 * 60_000);

        // Next at */30 minutes
        let next_half = next_cron_after("*/30 * * * *", friday_0900);
        assert_eq!(next_half, friday_0900 + 30 * 60_000);

        // matches_unix_ms checks exact UTC minute match and ignores seconds offset
        assert!(!sched.matches_unix_ms(friday_0900));
        assert!(sched.matches_unix_ms(friday_0900 + 15 * 60_000));
        assert!(sched.matches_unix_ms(friday_0900 + 15 * 60_000 + 42_000));
        // Saturday 09:15 UTC (dow=6) must not match 1-5
        assert!(!sched.matches_unix_ms(friday_0900 + MS_PER_DAY + 15 * 60_000));
    }

    #[test]
    fn routine_runs_sqlite_persistence_debounce_and_backoff_work() {
        assert_eq!(retry_backoff_secs(0), 0);
        assert_eq!(retry_backoff_secs(1), 15);
        assert_eq!(retry_backoff_secs(2), 60);
        assert_eq!(retry_backoff_secs(3), 240);

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();

        let rec = RoutineRunRecord {
            run_id: "run-1".into(),
            routine_id: "r-1".into(),
            agent_id: "a-1".into(),
            trigger_kind: "on_git_commit".into(),
            status: "succeeded".into(),
            started_at_unix_ms: 1000,
            finished_at_unix_ms: Some(2000),
            thread_id: Some("thread-1".into()),
            summary: Some("Checked commit".into()),
            changed_files_count: 3,
            retry_attempt: 1,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        };
        record_routine_run_in_conn(&conn, &rec).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-1"), None, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0], rec);

        // Validate cron and event cadences in validate_cadence
        assert!(validate_cadence(Some(&json!({ "kind": "cron", "expr": "0 */2 * * *" }))).is_ok());
        assert!(validate_cadence(Some(&json!({
            "kind": "event",
            "eventKind": "on_git_commit",
            "debounceSecs": 45
        })))
        .is_ok());
        assert!(validate_cadence(Some(&json!({
            "kind": "event",
            "eventKind": "unsupported_event"
        })))
        .is_err());
    }

    #[test]
    fn heartbeat_ok_marks_quiet_archives_thread_and_skips_notifications() {
        assert!(is_heartbeat_ok("HEARTBEAT_OK"));
        assert!(is_heartbeat_ok("  heartbeat_ok.\n"));
        assert!(is_heartbeat_ok("HEARTBEAT_OK -"));
        assert!(!is_heartbeat_ok("HEARTBEAT_OK: 2 failing tests"));
        assert!(!is_heartbeat_ok("Found error before HEARTBEAT_OK"));
        assert!(!is_heartbeat_ok("   "));

        let routine = json!({
            "id": "r-hb-1",
            "agentId": "a-hb-1",
            "name": "Nightly Health",
            "outputActions": ["notify_desktop", "announce_via_argos"],
        });
        let mut recorded: Vec<RoutineRunRecord> = Vec::new();
        let mut archived: Vec<(String, i64)> = Vec::new();
        let mut actions_called = 0usize;

        let clean = finalize_routine_turn_outcome_with(
            "a-hb-1",
            "r-hb-1",
            &routine,
            "schedule",
            "run-hb-1",
            "th-hb-1",
            1_000,
            0,
            true,
            "  heartbeat_ok! ",
            None,
            None,
            |rec| recorded.push(rec.clone()),
            |tid, ts| archived.push((tid.to_string(), ts)),
            |_summary, _failed| actions_called += 1,
        );
        assert!(clean);
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].status, "quiet");
        assert_eq!(recorded[0].summary.as_deref(), Some("HEARTBEAT_OK"));
        assert!(recorded[0].finished_at_unix_ms.is_some());
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].0, "th-hb-1");
        assert_eq!(actions_called, 0, "HEARTBEAT_OK must suppress output actions and notifications");

        // Non-heartbeat success records "succeeded" and fires output actions
        let mut recorded_ok: Vec<RoutineRunRecord> = Vec::new();
        let mut archived_ok = 0usize;
        let mut action_summaries: Vec<(String, bool)> = Vec::new();
        let ok_res = finalize_routine_turn_outcome_with(
            "a-hb-1",
            "r-hb-1",
            &routine,
            "on_git_commit",
            "run-ok-1",
            "th-ok-1",
            2_000,
            0,
            true,
            "Detected unused export in src/app.ts.",
            None,
            None,
            |rec| recorded_ok.push(rec.clone()),
            |_, _| archived_ok += 1,
            |summary, failed| action_summaries.push((summary.to_string(), failed)),
        );
        assert!(ok_res);
        assert_eq!(recorded_ok[0].status, "succeeded");
        assert_eq!(recorded_ok[0].summary.as_deref(), Some("Detected unused export in src/app.ts."));
        assert_eq!(archived_ok, 0);
        assert_eq!(action_summaries, vec![("Detected unused export in src/app.ts.".to_string(), false)]);
    }

    #[test]
    fn event_trigger_filtering_and_retry_backoff_schedule_work() {
        let rid_commit = format!("r-evt-commit-{}", Uuid::new_v4());
        let rid_branch = format!("r-evt-branch-{}", Uuid::new_v4());
        let aid = format!("a-evt-{}", Uuid::new_v4());
        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Guard".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_commit,
                "agentId": aid,
                "name": "Commit Watcher",
                "prompt": "Check commit",
                "cadence": { "kind": "event", "eventKind": "on_git_commit", "debounceSecs": 30 },
                "maxRetries": 2,
                "enabled": true,
            }));
            list.push(json!({
                "id": rid_branch,
                "agentId": aid,
                "name": "Branch Watcher",
                "prompt": "Check branch",
                "cadence": { "kind": "event", "eventKind": "on_branch_change", "debounceSecs": 30 },
                "maxRetries": 0,
                "enabled": true,
            }));
        }

        let mut sleeps: Vec<u64> = Vec::new();
        let mut attempts: Vec<i64> = Vec::new();
        let res = dispatch_routine_event_with(
            "on_git_commit",
            &json!({ "workspaceId": "ws-1" }),
            50_000,
            0,
            |_aid, rid, _rec, kind, attempt| {
                assert_eq!(rid, rid_commit);
                assert_eq!(kind, "on_git_commit");
                attempts.push(attempt);
                if attempt < 2 {
                    Err(RoutineCommandError::new("routine_run_failed", "transient"))
                } else {
                    Ok(("th-retried".into(), "run-retried".into()))
                }
            },
            |secs| sleeps.push(secs),
            |_| {},
        )
        .expect("event dispatch should succeed");

        assert_eq!(attempts, vec![0, 1, 2]);
        assert_eq!(sleeps, vec![15, 60]);
        assert_eq!(res["triggered"].as_array().unwrap().len(), 1);
        assert_eq!(res["triggered"][0]["routineId"], rid_commit);

        // Within debounce window (50_000 + 10_000 < 50_000 + 30_000), same event is skipped
        let mut skipped_records = 0usize;
        let debounced_res = dispatch_routine_event_with(
            "on_git_commit",
            &json!({ "workspaceId": "ws-1" }),
            60_000,
            0,
            |_, _, _, _, _| panic!("debounced routine should not execute"),
            |_| {},
            |_| skipped_records += 1,
        )
        .unwrap();
        assert_eq!(skipped_records, 1);
        assert_eq!(debounced_res["skipped"], json!([rid_commit]));

        // Cleanup test fixtures
        routines().lock().unwrap().retain(|r| {
            let id = r.get("id").and_then(Value::as_str);
            id != Some(rid_commit.as_str()) && id != Some(rid_branch.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
    }

    #[test]
    fn git_snapshot_poller_skips_initial_baseline_and_emits_commit_or_branch_changes() {
        let mut snaps = HashMap::new();
        let ws_dir = PathBuf::from("C:/repo-a");
        let initial = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir.clone(), "abc111".into(), "main".into())],
        );
        assert!(initial.is_empty(), "initial baseline must not emit events");

        let commit_events = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir.clone(), "def222".into(), "main".into())],
        );
        assert_eq!(commit_events.len(), 1);
        assert_eq!(commit_events[0].0, "on_git_commit");
        assert_eq!(commit_events[0].1["head"], "def222");

        let branch_events = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir, "ghi333".into(), "feat/next".into())],
        );
        assert_eq!(branch_events.len(), 1);
        assert_eq!(branch_events[0].0, "on_branch_change");
        assert_eq!(branch_events[0].1["branch"], "feat/next");
    }

    #[test]
    fn toggle_seeded_routine_succeeds_even_when_owner_agent_is_absent() {
        crate::persist::initial_state();
        let seeded_id = crate::persist::SEEDED_HEALTH_CHECK_ROUTINE_ID.to_string();
        let owner_agent_id = Uuid::new_v4().to_string();

        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": seeded_id,
                "agentId": owner_agent_id,
                "name": "Orphaned Owner Toggle Check",
                "prompt": "Check health",
                "cadence": { "kind": "interval", "seconds": 86400 },
                "enabled": true,
                "author": "builder",
                "workspaceId": Value::Null,
                "createdAtUnixMs": 1_700_000_000_000i64,
                "nextRunAtUnixMs": 1_700_086_400_000i64,
            }));
        }

        let snapshot = list_routines_sync(None);
        let rev = revision_of(&snapshot, &owner_agent_id);
        let paused = set_routine_enabled(Some(json!({
            "request": {
                "agentId": owner_agent_id,
                "routineId": seeded_id,
                "expectedRevision": rev,
                "enabled": false
            }
        })))
        .expect("seeded routine UUID must toggle cleanly even if owner agent was deleted");

        let found = paused["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == seeded_id.as_str() && item["agentId"] == owner_agent_id.as_str())
            .expect("toggled routine must exist in snapshot");
        assert_eq!(found["enabled"], json!(false));

        routines()
            .lock()
            .unwrap()
            .retain(|item| !(item["id"] == seeded_id.as_str() && item["agentId"] == owner_agent_id.as_str()));
    }

    #[test]
    fn precheck_command_passes_on_zero_and_skips_on_nonzero() {
        let cwd = std::env::temp_dir();
        let ok = run_precheck_command("exit 0", Some(&cwd), Duration::from_secs(5));
        assert!(ok.is_ok(), "exit 0 precheck should pass: {ok:?}");

        let err = run_precheck_command("exit 7", Some(&cwd), Duration::from_secs(5))
            .expect_err("non-zero exit should skip");
        assert_eq!(err.0, 7);
        assert!(err.1.contains("Precheck exited with code 7 (0 tokens used)"));
    }

    #[test]
    fn oneshot_disables_routine_only_on_non_skipped_completion() {
        let mut list = vec![
            json!({
                "id": "r-one",
                "agentId": "a-1",
                "enabled": true,
                "oneShot": true,
            }),
            json!({
                "id": "r-repeat",
                "agentId": "a-1",
                "enabled": true,
                "oneShot": false,
            }),
        ];

        assert!(apply_oneshot_disable_in_list(&mut list, "a-1", "r-one"));
        assert_eq!(list[0]["enabled"], json!(false));
        assert!(!apply_oneshot_disable_in_list(&mut list, "a-1", "r-one"));
        assert!(!apply_oneshot_disable_in_list(&mut list, "a-1", "r-repeat"));
        assert_eq!(list[1]["enabled"], json!(true));
    }

    #[test]
    fn deadline_unix_ms_expires_due_routines_in_scheduler() {
        let now = 20_000_000i64;
        let mut list = vec![
            json!({
                "id": "r-expired",
                "agentId": "a-1",
                "name": "Expired",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000,
                "deadlineUnixMs": now,
            }),
            json!({
                "id": "r-active",
                "agentId": "a-1",
                "name": "Active",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000,
                "deadlineUnixMs": now + 60_000,
            }),
        ];

        let (due, expired) = select_and_advance_due_routines_with_expired(
            &mut list,
            now,
            |_| true,
            |_| false,
        );

        assert_eq!(due, vec![("a-1".to_string(), "r-active".to_string())]);
        assert_eq!(expired, vec![("a-1".to_string(), "r-expired".to_string())]);
        assert_eq!(list[0]["enabled"], json!(false));
        assert_eq!(list[1]["enabled"], json!(true));
    }

    #[test]
    fn routine_mode_look_around_forces_read_only_and_validation_checks_fields() {
        assert_eq!(validate_routine_mode(None).unwrap(), None);
        assert_eq!(
            validate_routine_mode(Some(&json!("look_around"))).unwrap().as_deref(),
            Some("look_around")
        );
        assert_eq!(
            validate_routine_mode(Some(&json!("watch_pr"))).unwrap().as_deref(),
            Some("watch_pr")
        );
        assert!(validate_routine_mode(Some(&json!("bad_mode"))).is_err());

        assert_eq!(validate_precheck_command(Some(&json!("   "))).unwrap(), None);
        assert_eq!(
            validate_precheck_command(Some(&json!("  git status --porcelain  ")))
                .unwrap()
                .as_deref(),
            Some("git status --porcelain")
        );
        assert!(validate_precheck_command(Some(&json!("line1\nline2"))).is_err());
        assert!(validate_deadline_unix_ms(Some(&json!(0))).is_err());
        assert_eq!(validate_deadline_unix_ms(Some(&json!(1_700_000_000_000i64))).unwrap(), Some(1_700_000_000_000));

        let look_around_routine = json!({
            "routineMode": "look_around",
            "permissionMode": "fullAccess",
            "prompt": "Sweep codebase"
        });
        assert_eq!(effective_permission_mode(&look_around_routine), "fullAccess");
        let compiled = compile_routine_prompt("agent-nonexistent-test", &look_around_routine);
        assert!(compiled.contains("Sweep codebase"));
        assert!(compiled.contains("[Act-First Look-Around & Worktree Inspection]"));

        let ws = std::env::temp_dir().join(format!(
            "kite_routine_odd_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("demo-odd.md"),
            "# Demo ODD\n\n- [ ] Complete routine taste wiring\n\n> \"Evitar banners invasivos.\"\n",
        )
        .unwrap();
        let ws_routine = json!({
            "routineMode": "look_around",
            "workspaceId": ws.to_string_lossy().to_string(),
            "prompt": "Check workspace"
        });
        let compiled_ws = compile_routine_prompt("agent-nonexistent-test", &ws_routine);
        assert!(!compiled_ws.contains("Complete routine taste wiring"));
        assert!(!compiled_ws.contains("Evitar banners invasivos"));
        assert!(compiled_ws.contains("kite_memory(action=\"search_project\""));
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn compile_routine_prompt_injects_learned_guardrails_across_all_modes() {
        use crate::agent_mind::learning::{record_learning_entry_at, NewLearningInput};

        let root = std::env::temp_dir().join(format!(
            "kite_routine_learned_root_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = std::env::temp_dir().join(format!(
            "kite_routine_learned_ws_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("guardrail.md"),
            "# Guardrails\n\n> \"Evitar botones sin token semántico.\"\n",
        )
        .unwrap();

        let agent_id = uuid::Uuid::new_v4().to_string();
        record_learning_entry_at(
            &root,
            &agent_id,
            NewLearningInput {
                text: "Nunca hacer push automático desde rutinas.".to_string(),
                summary: None,
                category: "constraint".to_string(),
                source_kind: "prompt".to_string(),
                source_ref: "thread:t-routine".to_string(),
                workspace_id: None,
                linked_thread_id: Some("t-routine".to_string()),
                status: "active".to_string(),
                confidence: "explicit".to_string(),
                pinned: true,
            },
            1_700_000_000_000,
        )
        .unwrap();

        for mode in ["standard", "watch_pr", "look_around"] {
            let routine = json!({
                "routineMode": mode,
                "workspaceId": ws.to_string_lossy().to_string(),
                "prompt": "Run periodic check"
            });
            let compiled = compile_routine_prompt_with_root_at(&root, &agent_id, &routine);
            assert!(compiled.contains("Run periodic check"), "mode={mode}");
            assert!(
                compiled.contains("kite_memory(action=\"search_project\""),
                "mode={mode} missing pull-first memory pointer"
            );
            assert!(
                !compiled.contains("Evitar botones sin token semántico"),
                "mode={mode} leaked raw ODD dislike into routine prompt"
            );
            assert!(
                !compiled.contains("## Learned Preferences & Guardrails"),
                "mode={mode} duplicated agent guardrails inside routine prompt"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn legacy_routine_backwards_compat_and_safe_background_validation_and_skills() {
        // Legacy record missing all Wave 3 fields normalizes cleanly without failing.
        let legacy = json!({
            "id": "r-legacy",
            "agentId": "a-legacy",
            "name": "Legacy Routine",
            "prompt": "Check logs",
            "cadence": { "kind": "interval", "seconds": 900 },
            "author": { "kind": "user" }
        });
        let norm = normalize_record(&legacy);
        assert_eq!(norm["author"], json!("builder"));
        assert_eq!(norm["permissionMode"], json!("fullAccess"));
        assert_eq!(norm["linkedSkillRefs"], json!([]));
        assert_eq!(effective_routine_mode(&norm), "standard");
        assert_eq!(effective_isolation_mode(&norm), "none");
        assert_eq!(effective_commit_policy(&norm), "none");

        // safe_background mode validation & preset enforcement
        assert_eq!(
            validate_routine_mode(Some(&json!("safe_background")))
                .unwrap()
                .as_deref(),
            Some("safe_background")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("commit_safety")))
                .unwrap()
                .as_deref(),
            Some("commit_safety")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("reference_cleanup")))
                .unwrap()
                .as_deref(),
            Some("reference_cleanup")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("daily_commits")))
                .unwrap()
                .as_deref(),
            Some("daily_commits")
        );
        assert!(validate_background_preset(Some(&json!("unknown_preset"))).is_err());
        assert!(validate_isolation_mode(Some(&json!("worktree"))).is_ok());
        assert!(validate_isolation_mode(Some(&json!("bad"))).is_err());
        assert!(validate_commit_policy(Some(&json!("local_only_guarded"))).is_ok());
        assert!(validate_commit_policy(Some(&json!("push_always"))).is_err());
        assert!(validate_sensitive_approval_policy(Some(&json!("inherit_strict"))).is_ok());
        assert!(validate_sensitive_approval_policy(Some(&json!("bypass"))).is_err());

        // Deduplicated and capped at 12 skill refs
        let mut refs_input = Vec::new();
        refs_input.push(json!("workspace:clean-a"));
        refs_input.push(json!("workspace:clean-a"));
        for i in 0..15 {
            refs_input.push(json!(format!("workspace:skill-{i}")));
        }
        let validated_refs = validate_linked_skill_refs(Some(&Value::Array(refs_input))).unwrap();
        assert_eq!(validated_refs.len(), 12);
        assert_eq!(validated_refs[0], "workspace:clean-a");

        // commit_safety preserves isolationMode none & commitPolicy none while honoring permissionMode
        let commit_safety_record = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "permissionMode": "fullAccess",
            "isolationMode": "worktree",
            "commitPolicy": "local_only_guarded",
            "prompt": "Audit last commit"
        });
        assert_eq!(effective_permission_mode(&commit_safety_record), "fullAccess");
        assert_eq!(effective_isolation_mode(&commit_safety_record), "none");
        assert_eq!(effective_commit_policy(&commit_safety_record), "none");

        // Write-capable safe_background defaults isolationMode to worktree
        let cleanup_default = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "reference_cleanup",
            "prompt": "Clean docs"
        });
        assert_eq!(effective_isolation_mode(&cleanup_default), "worktree");

        // Skill compilation in compile_routine_prompt_with_root_at respects eligibility
        let root = std::env::temp_dir().join(format!(
            "kite_routine_sb_root_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = std::env::temp_dir().join(format!(
            "kite_routine_sb_ws_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(ws.join(".agents/skills/clean-helper")).unwrap();
        std::fs::create_dir_all(ws.join(".agents/skills/missing-bin-skill")).unwrap();
        std::fs::write(
            ws.join(".agents/skills/clean-helper/SKILL.md"),
            "---\nname: Clean Helper\ndescription: Cleans wording\n---\nAlways verify audit clean.\n",
        )
        .unwrap();
        std::fs::write(
            ws.join(".agents/skills/missing-bin-skill/SKILL.md"),
            "---\nname: Missing Bin\nrequires:\n  bins: [definitely-nonexistent-kite-bin-999]\n---\nShould not appear.\n",
        )
        .unwrap();

        std::fs::create_dir_all(ws.join(".agents/skills/inline-helper")).unwrap();
        std::fs::write(
            ws.join(".agents/skills/inline-helper/SKILL.md"),
            "---\nname: Inline Helper\ndescription: Critical checklist.\nalways-inline: true\n---\nAlways run cargo check before finalizing.\n",
        )
        .unwrap();

        let sb_routine = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "reference_cleanup",
            "isolationMode": "worktree",
            "commitPolicy": "local_only_guarded",
            "linkedSkillRefs": ["workspace:clean-helper", "workspace:inline-helper", "workspace:missing-bin-skill"],
            "workspaceId": ws.to_string_lossy().to_string(),
            "prompt": "Run cleanroom sweep"
        });
        let compiled = compile_routine_prompt_with_root_at(&root, "agent-sb-test", &sb_routine);
        assert!(compiled.contains("Run cleanroom sweep"));
        assert!(compiled.contains("[Safe Background Routine"));
        assert!(compiled.contains("workspace:clean-helper"));
        assert!(compiled.contains("kite_skill(action=\"view\""));
        assert!(!compiled.contains("Always verify audit clean."));
        assert!(compiled.contains("Always run cargo check before finalizing."));
        assert!(!compiled.contains("Should not appear."));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn waiting_approval_settlement_does_not_mark_failed_or_burn_retries_and_sqlite_roundtrips() {
        let settlement = classify_thread_settlement_status(
            "waiting",
            "Paused for sensitive module approval.".to_string(),
            None,
            || String::new(),
        );
        assert!(matches!(
            settlement,
            RoutineTurnSettlement::WaitingApproval { .. }
        ));

        let routine = json!({
            "id": "r-wait-1",
            "agentId": "a-wait-1",
            "name": "Safe Cleanup",
            "pendingApprovalItemId": "item-existing-1",
        });
        let mut recorded = Vec::new();
        let mut meta_updates: Vec<(String, Option<String>, Option<String>)> = Vec::new();
        finalize_waiting_approval_with(
            "a-wait-1",
            "r-wait-1",
            &routine,
            "schedule",
            "run-wait-1",
            "thread-wait-1",
            10_000,
            0,
            "Waiting for Swarm dot approval.",
            2,
            Some("auto/routine-safe-cleanup-1234"),
            Some("C:/repo/.kite/worktrees/routine-safe-cleanup-1234"),
            None,
            |rec| recorded.push(rec.clone()),
            |status, pending_id, err| {
                meta_updates.push((
                    status.to_string(),
                    pending_id.map(ToString::to_string),
                    err.map(ToString::to_string),
                ));
            },
        );
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].status, "waiting_approval");
        assert!(recorded[0].error.is_none());
        assert_eq!(recorded[0].finished_at_unix_ms, None);
        assert_eq!(recorded[0].retry_attempt, 0);
        assert_eq!(
            recorded[0].approval_item_id.as_deref(),
            Some("item-existing-1")
        );
        assert_eq!(
            recorded[0].worktree_branch.as_deref(),
            Some("auto/routine-safe-cleanup-1234")
        );
        assert_eq!(
            meta_updates,
            vec![(
                "waiting_approval".to_string(),
                Some("item-existing-1".to_string()),
                None
            )]
        );

        // SQLite schema migration + round-trip of new RoutineRunRecord columns
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();

        record_routine_run_in_conn(&conn, &recorded[0]).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-wait-1"), None, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0], recorded[0]);
    }

    #[test]
    fn precheck_expect_supports_nonzero_inversion_and_validation() {
        assert_eq!(validate_precheck_expect(None).unwrap(), "zero");
        assert_eq!(validate_precheck_expect(Some(&json!("zero"))).unwrap(), "zero");
        assert_eq!(
            validate_precheck_expect(Some(&json!("nonzero"))).unwrap(),
            "nonzero"
        );
        assert!(validate_precheck_expect(Some(&json!("invalid"))).is_err());

        let legacy = json!({ "id": "r-pre-1", "agentId": "a-pre-1", "name": "Legacy" });
        assert_eq!(normalize_record(&legacy)["precheckExpect"], json!("zero"));

        let cwd = std::env::temp_dir();
        assert!(
            run_precheck_command_with_expect("exit 1", Some(&cwd), Duration::from_secs(5), "nonzero")
                .is_ok(),
            "nonzero precheck should pass when exit code != 0"
        );
        let skipped =
            run_precheck_command_with_expect("exit 0", Some(&cwd), Duration::from_secs(5), "nonzero")
                .expect_err("nonzero precheck should skip at 0 tokens when exit code == 0");
        assert_eq!(skipped.0, 0);
        assert!(skipped.1.contains("0 tokens used"));
    }

    #[test]
    fn daily_commits_and_commit_safety_prechecks_skip_clean_and_run_on_changes() {
        let dir = std::env::temp_dir().join(format!("kite-routine-git-pre-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let init = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["init"])
            .output()
            .unwrap();
        assert!(init.status.success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(dir.join("README.md"), "base\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());
        let head1 = read_git_head_sha(&dir).unwrap();

        let ws_str = dir.to_string_lossy().to_string();

        // daily_commits skips cleanly when working tree is clean
        let daily_clean = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "daily_commits",
            "isolationMode": "none",
            "commitPolicy": "local_only_guarded",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "workspaceId": ws_str,
        });
        assert_eq!(effective_isolation_mode(&daily_clean), "none");
        let res_clean = evaluate_routine_precheck(&daily_clean, "a-pre", Some(&ws_str))
            .unwrap()
            .expect_err("clean working tree should skip daily_commits at 0 tokens");
        assert_eq!(res_clean.0, 0);

        // Dirty file makes daily_commits precheck pass
        std::fs::write(dir.join("notes.md"), "uncommitted change\n").unwrap();
        let res_dirty = evaluate_routine_precheck(&daily_clean, "a-pre", Some(&ws_str)).unwrap();
        assert!(res_dirty.is_ok(), "dirty working tree must pass daily_commits precheck");

        // Clean tree again for commit_safety fingerprint check
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "notes.md"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "docs: add notes"])
            .output();
        let head2 = read_git_head_sha(&dir).unwrap();
        assert_ne!(head1, head2);

        let commit_safety_unchanged = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "lastPrecheckFingerprint": head2,
            "workspaceId": ws_str,
        });
        let cs_skip = evaluate_routine_precheck(&commit_safety_unchanged, "a-pre", Some(&ws_str))
            .unwrap()
            .expect_err("unchanged clean repo should skip commit_safety at 0 tokens");
        assert_eq!(cs_skip.0, 0);

        let commit_safety_new_head = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "lastPrecheckFingerprint": head1,
            "workspaceId": ws_str,
        });
        let cs_pass = evaluate_routine_precheck(&commit_safety_new_head, "a-pre", Some(&ws_str))
            .unwrap()
            .expect("new HEAD SHA should trigger commit_safety");
        assert_eq!(cs_pass.as_deref(), Some(head2.as_str()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_open_trigger_enforces_four_hour_cooldown_and_skips_regular_ticks() {
        crate::persist::initial_state();
        let aid = Uuid::new_v4().to_string();
        let rid_due = Uuid::new_v4().to_string();
        let rid_cooldown = Uuid::new_v4().to_string();
        let now = 1_800_000_000_000i64;

        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "SessionWatcher".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_due,
                "agentId": aid,
                "name": "Session Open Ready",
                "prompt": "Greet and check status",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "enabled": true,
                "lastRunAtUnixMs": now - SESSION_OPEN_MIN_COOLDOWN_MS - 1_000,
                "nextRunAtUnixMs": now - 1_000,
            }));
            list.push(json!({
                "id": rid_cooldown,
                "agentId": aid,
                "name": "Session Open Cooling",
                "prompt": "Wait 4h",
                "cadence": { "kind": "event", "eventKind": "on_session_open" },
                "enabled": true,
                "lastRunAtUnixMs": now - (2 * MS_PER_HOUR),
                "nextRunAtUnixMs": now - 1_000,
            }));
        }

        // Regular clock/interval tick must NOT fire on_session_open routines
        {
            let mut list = routines().lock().unwrap();
            let (due, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                now,
                |_| true,
                |_| false,
            );
            assert!(
                !due.iter().any(|(_, id)| id == &rid_due || id == &rid_cooldown),
                "regular scheduler ticks must skip on_session_open routines: {due:?}"
            );
        }

        let mut fired = Vec::new();
        let count = trigger_session_open_routines_with(None, now, |_aid, rid, _rec, kind, _att| {
            assert_eq!(kind, "on_session_open");
            fired.push(rid.to_string());
            Ok(("th-so".into(), "run-so".into()))
        });
        assert_eq!(count, 1);
        assert_eq!(fired, vec![rid_due.clone()]);

        // Re-running 1 hour later (3h < 4h for rid_cooldown) must stay suppressed by the 4h cooldown
        let mut fired_again = Vec::new();
        let count_again = trigger_session_open_routines_with(
            None,
            now + MS_PER_HOUR,
            |_aid, rid, _rec, _kind, _att| {
                fired_again.push(rid.to_string());
                Ok(("th-so-2".into(), "run-so-2".into()))
            },
        );
        assert_eq!(count_again, 0);
        assert!(fired_again.is_empty());

        // Re-running 2 hours later (4h elapsed for rid_cooldown) fires rid_cooldown while rid_due remains cooling
        let mut fired_after_4h = Vec::new();
        let count_after_4h = trigger_session_open_routines_with(
            None,
            now + (2 * MS_PER_HOUR),
            |_aid, rid, _rec, kind, _att| {
                assert_eq!(kind, "on_session_open");
                fired_after_4h.push(rid.to_string());
                Ok(("th-so-3".into(), "run-so-3".into()))
            },
        );
        assert_eq!(count_after_4h, 1);
        assert_eq!(fired_after_4h, vec![rid_cooldown.clone()]);

        // Cleanup
        routines()
            .lock()
            .unwrap()
            .retain(|r| {
                let id = r.get("id").and_then(Value::as_str);
                id != Some(rid_due.as_str()) && id != Some(rid_cooldown.as_str())
            });
        agents().lock().unwrap().retain(|a| a.id != aid);
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.retain(|k, _| !k.starts_with(&rid_due) && !k.starts_with(&rid_cooldown));
        }
    }

    #[test]
    fn session_open_routines_isolate_cooldown_by_workspace_and_filter_scope() {
        let now = now_ms();
        let aid = Uuid::new_v4().to_string();
        let ws_a = Uuid::new_v4().to_string();
        let ws_b = Uuid::new_v4().to_string();
        let rid_global = Uuid::new_v4().to_string();
        let rid_ws_a = Uuid::new_v4().to_string();

        {
            let mut list = agents().lock().unwrap();
            list.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Scoped Session Open Agent".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 1,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: Vec::new(),
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });
        }
        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_global,
                "agentId": aid,
                "name": "Global Session Pulse",
                "prompt": "Check global",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "workspaceId": Value::Null,
                "enabled": true,
            }));
            list.push(json!({
                "id": rid_ws_a,
                "agentId": aid,
                "name": "Workspace A Pulse",
                "prompt": "Check ws A",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "workspaceId": ws_a,
                "enabled": true,
            }));
        }

        // Opening Workspace A fires both the global routine and Workspace A's routine
        let mut fired_a = Vec::new();
        let count_a = trigger_session_open_routines_with(
            Some(&ws_a),
            now,
            |_aid, rid, rec, _kind, _att| {
                fired_a.push((
                    rid.to_string(),
                    rec.get("workspaceId").and_then(Value::as_str).map(str::to_string),
                ));
                Ok(("th-a".into(), "run-a".into()))
            },
        );
        assert_eq!(count_a, 2);
        assert!(fired_a.contains(&(rid_global.clone(), Some(ws_a.clone()))));
        assert!(fired_a.contains(&(rid_ws_a.clone(), Some(ws_a.clone()))));

        // Re-opening Workspace A 10 minutes later stays cooled down
        let count_a_repeat = trigger_session_open_routines_with(
            Some(&ws_a),
            now + 600_000,
            |_aid, _rid, _rec, _kind, _att| Ok(("th-a2".into(), "run-a2".into())),
        );
        assert_eq!(count_a_repeat, 0);

        // Opening Workspace B 10 minutes later still fires the global routine (isolated cooldown)
        // while excluding Workspace A's bound routine
        let mut fired_b = Vec::new();
        let count_b = trigger_session_open_routines_with(
            Some(&ws_b),
            now + 600_000,
            |_aid, rid, rec, _kind, _att| {
                fired_b.push((
                    rid.to_string(),
                    rec.get("workspaceId").and_then(Value::as_str).map(str::to_string),
                ));
                Ok(("th-b".into(), "run-b".into()))
            },
        );
        assert_eq!(count_b, 1);
        assert_eq!(fired_b, vec![(rid_global.clone(), Some(ws_b.clone()))]);

        // Cleanup
        routines().lock().unwrap().retain(|r| {
            let id = r.get("id").and_then(Value::as_str);
            id != Some(rid_global.as_str()) && id != Some(rid_ws_a.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.retain(|k, _| !k.starts_with(&rid_global) && !k.starts_with(&rid_ws_a));
        }
    }

    #[test]
    fn resolve_routine_cwd_falls_back_to_authorized_roots_and_starter_posture_syncs() {
        crate::persist::initial_state();
        let ws_dir = std::env::temp_dir().join(format!("kite-routine-cwd-{}", Uuid::new_v4()));
        std::fs::create_dir_all(ws_dir.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws_dir.join("odd").join("tasks").join("check.md"),
            "# Check\n\n- [ ] Finish cwd fallback verification\n",
        )
        .unwrap();

        let ws_id = Uuid::new_v4().to_string();
        let aid = Uuid::new_v4().to_string();
        {
            crate::persist::workspaces()
                .lock()
                .unwrap()
                .push(crate::persist::Workspace {
                    id: ws_id.clone(),
                    display_name: "FallbackWS".into(),
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
            crate::persist::paths()
                .lock()
                .unwrap()
                .insert(ws_id.clone(), ws_dir.to_string_lossy().to_string());
            agents().lock().unwrap().push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "PostureAgent".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec!["FallbackWS".into()],
                disabled_plugin_ids: vec![],
                proactive_posture: Some("proactive".into()),
                default_node_id: None,
            });
        }

        // Null or stale workspaceId falls back to agent's authorized workspace root
        let resolved_none = resolve_routine_cwd_for_agent(Some(&aid), None).unwrap();
        assert_eq!(
            resolved_none.canonicalize().unwrap(),
            ws_dir.canonicalize().unwrap()
        );
        let resolved_stale =
            resolve_routine_cwd_for_agent(Some(&aid), Some("nonexistent-stale-id")).unwrap();
        assert_eq!(
            resolved_stale.canonicalize().unwrap(),
            ws_dir.canonicalize().unwrap()
        );

        // ensure_starter_routine_for_posture creates enabled look_around with notify_desktop, disables on on_demand, re-enables on autonomous
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "proactive", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starters: Vec<&Value> = list
                .iter()
                .filter(|r| {
                    owned_by(r, &aid)
                        && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
                })
                .collect();
            assert_eq!(starters.len(), 1);
            assert_eq!(starters[0]["enabled"], json!(true));
            assert_eq!(starters[0]["routineMode"], json!("look_around"));
            assert_eq!(starters[0]["missedRunPolicy"], json!("skip"));
            assert_eq!(starters[0]["outputActions"], json!(["notify_desktop"]));
            assert_eq!(starters[0]["workspaceId"], json!(ws_id));
            let prompt = starters[0]["prompt"].as_str().unwrap();
            assert!(prompt.contains("open workspace specs or tasks"));
            assert!(prompt.contains("search_project"));
            assert!(prompt.contains("notepad_get"));
            assert!(prompt.contains("HEARTBEAT_OK"));
        }

        // Idempotent when already enabled
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "proactive", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let count = list.iter().filter(|r| owned_by(r, &aid)).count();
            assert_eq!(count, 1);
        }

        // Switching to on_demand disables starter cleanly
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "on_demand", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starter = list.iter().find(|r| owned_by(r, &aid)).unwrap();
            assert_eq!(starter["enabled"], json!(false));
        }

        // Switching to autonomous re-enables the disabled starter without duplicating
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "autonomous", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starters: Vec<&Value> = list.iter().filter(|r| owned_by(r, &aid)).collect();
            assert_eq!(starters.len(), 1);
            assert_eq!(starters[0]["enabled"], json!(true));
        }

        // Multi-mode suggestion extraction works across look_around, watch_pr, and safe_background (but not standard)
        let mind_root = std::env::temp_dir().join(format!("kite-routine-sugg-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&mind_root).unwrap();
        for mode in ["look_around", "watch_pr", "safe_background"] {
            let rec = json!({ "routineMode": mode, "workspaceId": ws_id });
            let out = format!(
                ":::suggestion\n{{\"title\": \"Suggestion from {mode}\", \"why\": \"Evidence\", \"ask\": \"Do {mode}\"}}\n:::"
            );
            let added = maybe_extract_routine_suggestions_at(
                &mind_root,
                &aid,
                Some("r-multi"),
                &rec,
                &out,
            );
            assert_eq!(added, 1, "mode={mode} should extract suggestion");
        }
        let standard_rec = json!({ "routineMode": "standard", "workspaceId": ws_id });
        let standard_out = ":::suggestion\n{\"title\": \"Suggestion from standard\", \"why\": \"Evidence\", \"ask\": \"Do standard\"}\n:::";
        let standard_added = maybe_extract_routine_suggestions_at(
            &mind_root,
            &aid,
            Some("r-multi"),
            &standard_rec,
            standard_out,
        );
        assert_eq!(
            standard_added, 0,
            "mode=standard must not passively extract suggestions"
        );
        let store = crate::agent_suggestions::load_suggestions_store_at(&mind_root, &aid);
        assert_eq!(store.suggestions.len(), 3);

        // Cleanup
        routines().lock().unwrap().retain(|r| !owned_by(r, &aid));
        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_id);
        crate::persist::paths().lock().unwrap().remove(&ws_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(&mind_root);
    }

    #[test]
    fn commit_safety_defers_precheck_fingerprint_until_succeeded_and_update_clears_notify_teammate() {
        crate::persist::initial_state();
        let dir = std::env::temp_dir().join(format!("kite-routine-cs-fp-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let init = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["init"])
            .output()
            .unwrap();
        assert!(init.status.success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(dir.join("README.md"), "base\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());
        let head1 = read_git_head_sha(&dir).unwrap();

        std::fs::write(dir.join("notes.md"), "second commit\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "notes.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "docs: second"])
            .output()
            .unwrap()
            .status
            .success());
        let head2 = read_git_head_sha(&dir).unwrap();
        assert_ne!(head1, head2);

        let aid = Uuid::new_v4().to_string();
        let rid = Uuid::new_v4().to_string();
        let ws_str = dir.to_string_lossy().to_string();
        {
            agents().lock().unwrap().push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "SafetyReviewer".into(),
                engine: "unsupported-test-engine".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            routines().lock().unwrap().push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Commit Safety Probe",
                "prompt": "Audit commit",
                "cadence": { "kind": "interval", "seconds": 3600 },
                "enabled": true,
                "routineMode": "safe_background",
                "backgroundPreset": "commit_safety",
                "precheckCommand": "git status --porcelain",
                "precheckExpect": "nonzero",
                "lastPrecheckFingerprint": head1,
                "notifyTeammateId": "tm-initial",
                "workspaceId": ws_str,
            }));
        }

        // 1. Failing execute_routine_record_with_meta (unavailable provider) must NOT advance lastPrecheckFingerprint
        let routine_snapshot = routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| is_routine(r, &aid, &rid))
            .unwrap()
            .clone();
        let exec_err = execute_routine_record_with_meta(&aid, &rid, &routine_snapshot, "schedule", 0)
            .expect_err("unsupported test engine should fail before launch");
        assert_eq!(exec_err.code, "routine_runtime_unavailable");
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head1.as_str()),
                "failed execution must not persist new precheck fingerprint"
            );
        }

        // 2. Failed turn finalization must NOT advance lastPrecheckFingerprint
        let failed_res = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-fail",
            "th-fail",
            1_000,
            0,
            false,
            "",
            Some("provider error"),
            Some(&head2),
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(!failed_res);
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head1.as_str()),
                "ok=false outcome must not persist lastPrecheckFingerprint"
            );
        }

        // 3. Succeeded turn finalization (including HEARTBEAT_OK) persists lastPrecheckFingerprint
        let ok_res = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-ok",
            "th-ok",
            2_000,
            0,
            true,
            "HEARTBEAT_OK",
            None,
            Some(&head2),
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(ok_res);
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head2.as_str()),
                "succeeded outcome must persist lastPrecheckFingerprint"
            );
        }

        // 4. update_routine clears notifyTeammateId on null and empty string
        let snap1 = list_routines_sync(None);
        let rev1 = revision_of(&snap1, &aid);
        let cleared_null = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev1,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notifyTeammateId": Value::Null,
                }
            }
        })))
        .expect("update with null notifyTeammateId should succeed");
        let rec_null = cleared_null["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid.as_str())
            .unwrap();
        assert_eq!(rec_null["notifyTeammateId"], Value::Null);

        let rev2 = revision_of(&cleared_null, &aid);
        let restored = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev2,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notifyTeammateId": "tm-restored",
                }
            }
        })))
        .expect("restore notifyTeammateId should succeed");
        let rev3 = revision_of(&restored, &aid);
        let cleared_empty = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev3,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notify_teammate_id": "",
                }
            }
        })))
        .expect("update with empty notify_teammate_id should succeed");
        let rec_empty = cleared_empty["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid.as_str())
            .unwrap();
        assert_eq!(rec_empty["notifyTeammateId"], Value::Null);

        routines().lock().unwrap().retain(|r| !owned_by(r, &aid));
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_routine_notification_summary_strips_markdown_and_suggestions() {
        let raw_markdown_and_directives = concat!(
            "### Resumen del Product Owner\n",
            "- **Contexto**: Revisar [QA Baseline](docs/QA_BASELINE.md) y `scripts/seed.ts`.\n",
            "> Nota importante de WIP 2/2\n\n",
            ":::suggestion {\"title\": \"Sanear correos\", \"why\": \"Acentos\"} :::\n\n",
            ":::suggestion\n",
            "{\"title\": \"Playbooks\", \"why\": \"ODD abierto\"}\n",
            ":::\n\n",
            "```kite-agent-offer\n{\"name\": \"QA Bot\"}\n```\n"
        );
        let stripped = strip_structured_directives_from_text(raw_markdown_and_directives);
        assert!(!stripped.contains(":::suggestion"));
        assert!(!stripped.contains("kite-agent-offer"));
        assert!(stripped.contains("Resumen del Product Owner"));

        let clean = sanitize_routine_notification_summary(
            raw_markdown_and_directives,
            "Roadmap Pulse",
            160,
        );
        assert!(!clean.contains("###"));
        assert!(!clean.contains("**"));
        assert!(!clean.contains(":::suggestion"));
        assert!(clean.contains("QA Baseline"));
        assert!(!clean.contains("docs/QA_BASELINE.md"));
        assert!(clean.chars().count() <= 160);

        let suggestions_only = concat!(
            ":::suggestion {\"title\": \"One\"} :::\n",
            ":::suggestion\n{\"title\": \"Two\"}\n:::\n",
            ":::suggestion\n{\"title\": \"Three\"}\n:::"
        );
        assert_eq!(
            sanitize_routine_notification_summary(suggestions_only, "Roadmap Pulse", 160),
            "3 proposals ready to review"
        );

        let one_suggestion = ":::suggestion {\"title\": \"Solo\"} :::";
        assert_eq!(
            sanitize_routine_notification_summary(one_suggestion, "Roadmap Pulse", 160),
            "1 proposal ready to review"
        );

        let long_prose = "palabra ".repeat(40);
        let clamped = sanitize_routine_notification_summary(&long_prose, "Roadmap Pulse", 160);
        assert!(clamped.chars().count() <= 160);
        assert!(clamped.ends_with('…'));
    }

    #[test]
    fn routine_inherits_agent_default_mode_and_syncs_updates() {
        let created = crate::agents::create_agent(Some(json!({
            "name": "Routine Mode Inheritance",
            "engine": "antigravity",
            "brief": "Inherits mode",
            "defaultMode": "acceptEdits"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        let rec = json!({
            "id": "r-inherit",
            "agentId": aid,
            "name": "Inherit Test",
            "prompt": "Sweep"
        });
        assert_eq!(effective_permission_mode(&rec), "auto");

        // Explicit fullAccess on routine stays fullAccess even for look_around
        let look = json!({
            "id": "r-look",
            "agentId": aid,
            "routineMode": "look_around",
            "permissionMode": "fullAccess",
            "prompt": "Sweep"
        });
        assert_eq!(effective_permission_mode(&look), "fullAccess");

        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn routine_notepad_kv_limits_crud_and_path_traversal_guards() {
        let root = std::env::temp_dir().join(format!(
            "kite_routine_notepad_{}",
            Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let aid = "agent-notepad-1";
        let rid = "routine-notepad-1";

        // Path traversal rejected on both agent_id and routine_id
        assert!(routine_notepad_set_at(&root, "../escape", rid, "k", "v").is_err());
        assert!(routine_notepad_set_at(&root, aid, "../escape", "k", "v").is_err());
        assert!(routine_notepad_get_at(&root, "a/b", rid, "k").is_err());
        assert!(routine_notepad_list_at(&root, aid, "r\\bad").is_err());
        assert!(routine_notepad_delete_at(&root, aid, "..", "k").is_err());

        // Missing key returns found=false, value=null cleanly
        let miss = routine_notepad_get_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(miss["found"], json!(false));
        assert_eq!(miss["value"], Value::Null);

        // Set / Get / List / Delete roundtrip under <agent>/routine-notepads/<routine_id>.json
        let set_res = routine_notepad_set_at(&root, aid, rid, "cursor", "sha-123").unwrap();
        assert_eq!(set_res["ok"], json!(true));
        let expected_path = root
            .join(aid)
            .join("routine-notepads")
            .join(format!("{rid}.json"));
        assert!(expected_path.is_file());

        let got = routine_notepad_get_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(got["found"], json!(true));
        assert_eq!(got["value"], json!("sha-123"));

        let listed = routine_notepad_list_at(&root, aid, rid).unwrap();
        assert_eq!(listed["keyCount"], json!(1));
        assert_eq!(listed["entries"]["cursor"], json!("sha-123"));

        let del = routine_notepad_delete_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(del["deleted"], json!(true));
        assert_eq!(
            routine_notepad_get_at(&root, aid, rid, "cursor").unwrap()["found"],
            json!(false)
        );

        // Enforce MAX_NOTEPAD_KEY_BYTES (16_384) and MAX_NOTEPAD_TOTAL_BYTES (65_536)
        let too_big = "x".repeat(MAX_NOTEPAD_KEY_BYTES + 1);
        assert!(routine_notepad_set_at(&root, aid, rid, "big", &too_big).is_err());

        let exact_chunk = "y".repeat(MAX_NOTEPAD_KEY_BYTES);
        for idx in 0..4 {
            routine_notepad_set_at(&root, aid, rid, &format!("chunk-{idx}"), &exact_chunk)
                .expect("4x16KB should fit within 64KB total budget");
        }
        assert!(
            routine_notepad_set_at(&root, aid, rid, "overflow", "z").is_err(),
            "exceeding MAX_NOTEPAD_TOTAL_BYTES must be rejected"
        );
        // Updating existing key inside full notepad still succeeds if total stays <= 65_536
        let replacement_chunk = "z".repeat(MAX_NOTEPAD_KEY_BYTES);
        assert!(
            routine_notepad_set_at(&root, aid, rid, "chunk-0", &replacement_chunk).is_ok(),
            "updating existing entry within budget must succeed"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missed_run_policy_handles_skip_and_single_catch_up_within_grace() {
        assert_eq!(validate_missed_run_policy(None).unwrap(), "skip");
        assert_eq!(
            validate_missed_run_policy(Some(&json!("catch_up_once"))).unwrap(),
            "catch_up_once"
        );
        assert!(validate_missed_run_policy(Some(&json!("catch_up_all"))).is_err());
        assert_eq!(validate_missed_run_grace_secs(None).unwrap(), 3600);
        assert_eq!(
            validate_missed_run_grace_secs(Some(&json!(1800))).unwrap(),
            1800
        );

        let now = 50_000_000i64;
        let mut list = vec![
            json!({
                "id": "r-skip-missed",
                "agentId": "a-mr",
                "name": "Skip Missed",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "skip",
                "nextRunAtUnixMs": now - 600_000,
            }),
            json!({
                "id": "r-catchup-within",
                "agentId": "a-mr",
                "name": "CatchUp Within Grace",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 3600,
                "nextRunAtUnixMs": now - 1_800_000,
            }),
            json!({
                "id": "r-catchup-expired",
                "agentId": "a-mr",
                "name": "CatchUp Beyond Grace",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 300,
                "nextRunAtUnixMs": now - 1_800_000,
            }),
        ];

        let sel = select_and_advance_due_routines_detailed(&mut list, now, |_| true, |_| false);
        assert_eq!(sel.due, vec![("a-mr".to_string(), "r-catchup-within".to_string())]);
        assert!(sel
            .missed_skipped
            .contains(&("a-mr".to_string(), "r-skip-missed".to_string())));
        assert!(sel
            .missed_skipped
            .contains(&("a-mr".to_string(), "r-catchup-expired".to_string())));

        // Every routine must advance cleanly past `now` so no storm occurs on subsequent ticks.
        for rec in &list {
            assert_eq!(rec["nextRunAtUnixMs"].as_i64(), Some(now + 900_000));
        }
        let sel_next = select_and_advance_due_routines_detailed(&mut list, now, |_| true, |_| false);
        assert!(sel_next.due.is_empty());
        assert!(sel_next.missed_skipped.is_empty());
    }

    #[test]
    fn quota_hold_sets_backoff_on_429_and_skips_ticks_until_elapsed() {
        assert!(is_quota_or_rate_limit_error("HTTP 429 Too Many Requests"));
        assert!(is_quota_or_rate_limit_error("RESOURCE_EXHAUSTED: rate limit exceeded"));
        assert!(!is_quota_or_rate_limit_error("Syntax error in src/main.rs"));

        let aid = format!("a-qh-{}", Uuid::new_v4());
        let rid = format!("r-qh-{}", Uuid::new_v4());
        let base_now = 1_750_000_000_000i64;

        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Quota Hold Test",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": base_now - 1_000,
            }));
        }

        let routine_snapshot = routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| is_routine(r, &aid, &rid))
            .unwrap()
            .clone();

        let ok = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-qh-1",
            "th-qh-1",
            base_now,
            0,
            false,
            "",
            Some("RESOURCE_EXHAUSTED (code 429): quota exceeded"),
            None,
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(!ok);

        let hold_until = {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            rec["quotaHoldUntilMs"]
                .as_i64()
                .expect("quotaHoldUntilMs must be set on 429 failure")
        };
        assert!(hold_until > base_now);

        // While now < hold_until, ticks skip without firing or advancing nextRunAtUnixMs
        {
            let mut list = routines().lock().unwrap();
            let (due_during_hold, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                hold_until - 1_000,
                |_| true,
                |_| false,
            );
            assert!(
                !due_during_hold.iter().any(|(_, id)| id == &rid),
                "routine must skip ticks while under quotaHoldUntilMs"
            );

            // Once hold_until elapses, hold clears and routine becomes eligible again
            let (due_after_hold, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                hold_until,
                |_| true,
                |_| false,
            );
            assert!(due_after_hold.iter().any(|(_, id)| id == &rid));
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["quotaHoldUntilMs"], Value::Null);
        }

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn script_only_mode_executes_with_zero_tokens_and_escalates_only_on_condition() {
        assert_eq!(
            validate_routine_mode(Some(&json!("script_only")))
                .unwrap()
                .as_deref(),
            Some("script_only")
        );
        assert_eq!(
            validate_escalate_on_exit_code(Some(&json!(2))).unwrap(),
            Some(2)
        );
        assert_eq!(
            validate_escalate_pattern(Some(&json!("CRITICAL|PANIC")))
                .unwrap()
                .as_deref(),
            Some("CRITICAL|PANIC")
        );

        let cwd = std::env::temp_dir();
        let (code, stdout, _stderr) =
            run_script_only_command("echo all green", Some(&cwd), Duration::from_secs(5)).unwrap();
        assert_eq!(code, 0);
        assert!(should_escalate_script_result(code, &stdout, "", None, Some("CRITICAL")).is_none());

        // Escalation triggers on non-zero exit code by default, custom exit code, or pattern match
        assert!(should_escalate_script_result(1, "", "", None, None).is_some());
        assert!(should_escalate_script_result(1, "", "", Some(2), None).is_none());
        assert!(should_escalate_script_result(2, "", "", Some(2), None).is_some());
        assert!(
            should_escalate_script_result(0, "WARN: CRITICAL disk full", "", None, Some("CRITICAL"))
                .is_some()
        );

        // Full zero-token execution through execute_routine_record_with_meta using non-LLM engine
        let aid = format!("a-so-{}", Uuid::new_v4());
        let rid = format!("r-so-{}", Uuid::new_v4());
        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Zero Token Probe",
            "prompt": "Handle escalation",
            "routineMode": "script_only",
            "scriptCommand": "echo ok",
            "escalatePattern": "ESCALATE_NOW",
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true,
            "workspaceId": cwd.to_string_lossy().to_string(),
        });
        {
            routines().lock().unwrap().push(routine.clone());
        }

        let (thread_id, run_id) =
            execute_routine_record_with_meta(&aid, &rid, &routine, "schedule", 0)
                .expect("script_only exit 0 without pattern match must succeed at 0 tokens");
        assert!(
            thread_id.is_empty(),
            "zero-token script_only success must not create an LLM chat thread"
        );
        assert!(!run_id.is_empty());
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["lastRunStatus"], json!("succeeded"));
        }

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn estop_guard_blocks_tick_and_run_routine_now() {
        let now = 1_800_000_000_000i64;
        let rid = format!("r-estop-{}", Uuid::new_v4());
        let aid = format!("a-estop-{}", Uuid::new_v4());
        {
            routines().lock().unwrap().push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Estop Probe",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1_000,
            }));
        }

        assert_eq!(tick_due_routines_at_with_estop(now, true), 0);
        // Due routine must remain untouched (nextRunAtUnixMs not advanced while E-STOP active)
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["nextRunAtUnixMs"], json!(now - 1_000));
        }

        let err = run_routine_now_with_estop(None, true)
            .expect_err("run_routine_now must error when global E-STOP is active");
        assert_eq!(err.code, "estop_active");
        assert_eq!(err.message, ESTOP_ACTIVE_MESSAGE);
        assert!(ensure_not_estopped_with(false).is_ok());

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn resolve_routine_cwd_and_session_open_guard_against_workspaces_outside_places() {
        let suffix = Uuid::new_v4().simple().to_string();
        let aid = format!("a-rt-guard-{suffix}");
        let rid = format!("r-rt-guard-{suffix}");
        let ws_old_id = format!("ws-rt-old-{suffix}");
        let ws_new_id = format!("ws-rt-new-{suffix}");
        let ws_old_dir = std::env::temp_dir().join(format!("kite-rt-old-{suffix}"));
        let ws_new_dir = std::env::temp_dir().join(format!("kite-rt-new-{suffix}"));
        std::fs::create_dir_all(&ws_old_dir).unwrap();
        std::fs::create_dir_all(&ws_new_dir).unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_old_id.clone(),
                display_name: format!("Old RT {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            wss.push(crate::persist::Workspace {
                id: ws_new_id.clone(),
                display_name: format!("New RT {suffix}"),
                created_at_unix_ms: 2,
                last_opened_at_unix_ms: 2,
                pinned: false,
                available: true,
            });
            let mut ps = crate::persist::paths().lock().unwrap();
            ps.insert(
                ws_old_id.clone(),
                crate::agents::plain_display_path(&ws_old_dir),
            );
            ps.insert(
                ws_new_id.clone(),
                crate::agents::plain_display_path(&ws_new_dir),
            );
        }

        crate::persist::agents()
            .lock()
            .unwrap()
            .push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Routine Guard Agent".to_string(),
                engine: "claude-code".to_string(),
                purpose: "Test".to_string(),
                brief: "Guarded".to_string(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 1,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: None,
                allow_agent_messaging: None,
                default_mode: Some("supervised".to_string()),
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: vec![crate::agents::plain_display_path(&ws_new_dir)],
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });

        let resolved = resolve_routine_cwd_for_agent(Some(&aid), Some(&ws_old_id)).unwrap();
        assert_eq!(
            resolved.canonicalize().unwrap(),
            ws_new_dir.canonicalize().unwrap(),
            "routine CWD must fall back to agent explicit Place rather than stale old workspace"
        );

        routines().lock().unwrap().push(json!({
            "id": rid,
            "agentId": aid,
            "name": "Session Open Guarded",
            "prompt": "Inspect",
            "cadence": { "kind": "on_session_open" },
            "enabled": true,
            "cooldownSecs": 0
        }));

        let mut triggered = Vec::new();
        let skipped = trigger_session_open_routines_with(
            Some(&ws_old_id),
            1_800_000_000_000,
            |_aid, id, _rec, _evt, _attempt| {
                triggered.push(id.to_string());
                Ok((String::new(), String::new()))
            },
        );
        assert_eq!(skipped, 0);
        assert!(triggered.is_empty());

        let allowed = trigger_session_open_routines_with(
            Some(&ws_new_id),
            1_800_000_000_001,
            |_aid, id, _rec, _evt, _attempt| {
                triggered.push(id.to_string());
                Ok((String::new(), String::new()))
            },
        );
        assert_eq!(allowed, 1);
        assert_eq!(triggered, vec![rid.clone()]);

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_old_id && w.id != ws_new_id);
        let mut ps = crate::persist::paths().lock().unwrap();
        ps.remove(&ws_old_id);
        ps.remove(&ws_new_id);
        drop(ps);
        let _ = std::fs::remove_dir_all(&ws_old_dir);
        let _ = std::fs::remove_dir_all(&ws_new_dir);
    }

    #[test]
    fn routine_local_commit_settlement_gates_workspace_opt_in_and_main_and_allows_opted_in_feature() {
        let repo = std::env::temp_dir().join(format!("kite-rt-settle-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&repo).unwrap();
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(repo.clone());

        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["init", "-b", "main"])
            .output()
            .unwrap()
            .status
            .success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(repo.join("README.md"), "init\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());

        std::fs::create_dir_all(repo.join("docs")).unwrap();
        std::fs::write(repo.join("docs/daily.md"), "safe update\n").unwrap();

        let routine = json!({
            "id": "r-settle-1",
            "agentId": "a-settle-1",
            "name": "Daily Docs Hygiene",
            "routineMode": "safe_background",
            "permissionMode": "fullAccess",
            "commitPolicy": "local_only_guarded",
            "backgroundPreset": "daily_commits"
        });

        // 1. Protected `main` branch -> parks in waiting_approval with "protected branch" reason, even when workspace opted in.
        let mut items_main = Vec::new();
        let mut runs_main = Vec::new();
        let halt_main = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-main",
            "thread-main",
            1000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            true,
            false,
            |req, _gate_meta| {
                items_main.push(req);
                Some("item-main".to_string())
            },
            |rec| runs_main.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(halt_main);
        assert_eq!(runs_main[0].status, "waiting_approval");
        assert!(runs_main[0].commit_sha.is_none());
        let main_desc = items_main[0].description.as_deref().unwrap_or("");
        assert!(
            main_desc.to_ascii_lowercase().contains("protected branch"),
            "expected protected branch reason, got: {main_desc}"
        );

        // Switch to feature branch `feat/docs-hygiene`.
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["checkout", "-b", "feat/docs-hygiene"])
            .output()
            .unwrap()
            .status
            .success());

        // 2. Workspace NOT opted in -> parks in waiting_approval with "workspace policy" reason.
        let mut items_ws_off = Vec::new();
        let mut runs_ws_off = Vec::new();
        let halt_ws_off = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-ws-off",
            "thread-ws-off",
            2000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            false,
            false,
            |req, _gate_meta| {
                items_ws_off.push(req);
                Some("item-ws-off".to_string())
            },
            |rec| runs_ws_off.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(halt_ws_off);
        assert_eq!(runs_ws_off[0].status, "waiting_approval");
        assert!(runs_ws_off[0].commit_sha.is_none());
        let ws_off_desc = items_ws_off[0].description.as_deref().unwrap_or("");
        assert!(
            ws_off_desc.to_ascii_lowercase().contains("workspace policy"),
            "expected workspace policy reason, got: {ws_off_desc}"
        );

        // 3. Opted-in workspace + fullAccess + feature branch -> commits locally automatically!
        let mut items_ws_on = Vec::new();
        let mut runs_ws_on = Vec::new();
        let halt_ws_on = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-ws-on",
            "thread-ws-on",
            3000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            true,
            false,
            |req, _gate_meta| {
                items_ws_on.push(req);
                Some("item-ws-on".to_string())
            },
            |rec| runs_ws_on.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(!halt_ws_on);
        assert!(items_ws_on.is_empty());
        assert_eq!(runs_ws_on[0].status, "succeeded");
        assert!(
            runs_ws_on[0]
                .commit_sha
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            "expected automatic local commit SHA when opted in on feature branch under fullAccess"
        );
    }

    #[test]
    fn argos_heartbeat_precheck_is_silent_when_nothing_actionable_and_triggers_on_signals() {
        let temp = std::env::temp_dir().join(format!("kite-hb-precheck-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        let db_path = temp.join("kite.sqlite");
        std::fs::create_dir_all(&mind_root).unwrap();

        let empty_signals = collect_argos_heartbeat_signals_at(&mind_root, &db_path, 2_000_000, 1_000_000);
        assert_eq!(empty_signals, ArgosHeartbeatPrecheckSignals::default());
        let skip = evaluate_argos_heartbeat_signals(&empty_signals)
            .expect_err("empty heartbeat must skip silently at 0 tokens");
        assert_eq!(skip.0, 0);
        assert!(skip.1.contains("0 tokens"));

        // 1. Needs You item triggers heartbeat
        let aid = Uuid::new_v4().to_string();
        let _ = crate::agent_items::create_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "title": "Approve release tag",
                "status": "needs_you",
                "question": "Push tag v0.1.128?"
            }),
        )
        .unwrap();
        let s1 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        assert_eq!(s1.needs_you_items, 1);
        assert!(evaluate_argos_heartbeat_signals(&s1).is_ok());

        // 2. Ready mandate triggers heartbeat
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        crate::mandates::ensure_mandates_schema(&conn).unwrap();
        let m = crate::mandates::create_builder_mandate_with_conn(
            &conn,
            crate::mandates::CreateMandateInput {
                title: "Merge ready slice".to_string(),
                scope: "S6 integration".to_string(),
                ..Default::default()
            },
            1000,
        )
        .unwrap();
        crate::mandates::mark_mandate_status_with_conn(
            &conn,
            &m.id,
            crate::mandates::MandateStatus::Ready,
            2000,
        )
        .unwrap();
        drop(conn);

        // 3. Due reminder triggers heartbeat
        crate::background_tasks::create_time_reminder_at(
            &db_path,
            "thread-argos",
            Some(crate::agents::ARGOS_PRIMARY_AGENT_ID),
            "Check nightly run",
            Some("Inspect nightly build"),
            1500,
            Some("now"),
        )
        .unwrap();

        let s_all = collect_argos_heartbeat_signals_at(&mind_root, &db_path, 5000, 0);
        assert_eq!(s_all.needs_you_items, 1);
        assert_eq!(s_all.ready_mandates, 1);
        assert_eq!(s_all.due_reminders, 1);
        assert!(evaluate_argos_heartbeat_signals(&s_all).is_ok());

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn tick_due_routines_at_fires_due_time_reminders() {
        let owner = format!("owner-tick-rem-{}", Uuid::new_v4().simple());
        let due_ms = 1_800_000_000_000_i64;
        let created = crate::background_tasks::create_time_reminder(
            &owner,
            Some(crate::agents::ARGOS_PRIMARY_AGENT_ID),
            "Scheduler tick reminder",
            Some("Check build status"),
            due_ms,
            Some("digest"),
        )
        .expect("create time reminder");
        assert_eq!(created.status, "pending");

        // Before due time: reminder remains pending.
        tick_due_routines_at(due_ms - 1_000);
        let pending = crate::background_tasks::list_reminders(Some(&owner), Some("pending"))
            .expect("list pending reminders");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, created.id);

        // At due time: tick_due_routines_at evaluates and triggers the due reminder.
        tick_due_routines_at(due_ms);
        let triggered = crate::background_tasks::list_reminders(Some(&owner), Some("triggered"))
            .expect("list triggered reminders");
        assert_eq!(
            triggered.len(),
            1,
            "due time reminder must fire automatically during tick_due_routines_at"
        );
        assert_eq!(triggered[0].id, created.id);
        assert_eq!(triggered[0].triggered_at_unix_ms, Some(due_ms));
        assert_eq!(triggered[0].delivered_tier.as_deref(), Some("digest"));
    }

    #[test]
    fn watermarked_precheck_skips_unchanged_pending_items_and_retriggers_on_update() {
        let temp = std::env::temp_dir().join(format!("kite-wm-precheck-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        let db_path = temp.join("kite.sqlite");
        std::fs::create_dir_all(&mind_root).unwrap();

        let aid = Uuid::new_v4().to_string();
        let created = crate::agent_items::create_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "title": "Approve release tag",
                "status": "needs_you",
                "question": "Push tag v0.1.129?"
            }),
        )
        .unwrap();
        let item_id = created["item"]["id"].as_str().unwrap().to_string();

        let s1 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let fp1 = evaluate_argos_heartbeat_signals_with_watermark(&s1, None)
            .expect("first tick with new item must trigger")
            .expect("fingerprint must be populated");

        // Second tick with unchanged pending items must skip at 0 tokens.
        let s2 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let skipped = evaluate_argos_heartbeat_signals_with_watermark(&s2, Some(&fp1))
            .expect_err("unchanged watermark must skip at 0 tokens");
        assert_eq!(skipped.0, 0);
        assert!(skipped.1.contains("watermark unchanged"));

        // Updating the item changes updatedAt and must produce a new fingerprint.
        let _ = crate::agent_items::update_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "id": item_id,
                "title": "Approve release tag (updated)"
            }),
        )
        .unwrap();
        let s3 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let fp3 = evaluate_argos_heartbeat_signals_with_watermark(&s3, Some(&fp1))
            .expect("updated pending item must re-trigger")
            .expect("new fingerprint must be populated");
        assert_ne!(fp1, fp3);

        // Per-agent look_around pending-items watermark must also stay deterministic.
        let wm_a = compute_pending_items_watermark_at(&mind_root, &aid, None);
        let wm_b = compute_pending_items_watermark_at(&mind_root, &aid, None);
        assert_eq!(wm_a, wm_b);

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn archive_quiet_routine_thread_marks_archived_ephemeral_and_emits_host_event() {
        let tid = format!("th-quiet-routine-{}", Uuid::new_v4().simple());
        {
            let mut threads = crate::persist::threads().lock().unwrap();
            threads.push(json!({
                "id": tid,
                "title": "Routine: Heartbeat",
                "routineId": "rt-hb-1",
                "archived": false,
                "ephemeral": false,
            }));
        }

        let before_events = crate::host_events::headless_event_count();
        archive_quiet_routine_thread(&tid, 1_800_000_000_123);
        let after_events = crate::host_events::headless_event_count();
        assert!(
            after_events > before_events,
            "archiving quiet routine thread must emit host_events refresh"
        );

        {
            let mut threads = crate::persist::threads().lock().unwrap();
            let stored = threads
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .expect("archived thread present");
            assert_eq!(stored["archived"], json!(true));
            assert_eq!(stored["archivedAtUnixMs"], json!(1_800_000_000_123_i64));
            assert_eq!(stored["ephemeral"], json!(true));
            threads.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        }
    }

    #[test]
    fn routine_circuit_breaker_trips_at_three_failures_and_records_needs_you() {
        let temp = std::env::temp_dir().join(format!("kite-cb-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        std::fs::create_dir_all(&mind_root).unwrap();

        let aid = Uuid::new_v4().to_string();
        let rid = format!("rt-cb-{}", Uuid::new_v4().simple());
        let mut record = json!({
            "id": rid,
            "agentId": aid,
            "name": "Nightly Hygiene",
            "enabled": true,
            "nextRunAtUnixMs": 1_800_000_000_000_i64,
        });

        let r1 = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(r1.consecutive_failures, 1);
        assert!(!r1.tripped);
        assert_eq!(record["enabled"], json!(true));

        let r2 = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(r2.consecutive_failures, 2);
        assert!(!r2.tripped);

        // Success resets consecutive failures counter.
        let ok_res = apply_routine_circuit_breaker_in_record(
            &mut record,
            true,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(ok_res.consecutive_failures, 0);
        assert!(!ok_res.tripped);

        // Three consecutive failures trip the circuit breaker and pause the routine.
        for _ in 0..2 {
            let step = apply_routine_circuit_breaker_in_record(
                &mut record,
                false,
                ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
            );
            assert!(!step.tripped);
        }
        let tripped = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(tripped.consecutive_failures, 3);
        assert!(tripped.tripped);
        assert_eq!(record["enabled"], json!(false));
        assert_eq!(record["pausedReason"], json!("circuit_breaker"));
        assert!(record["nextRunAtUnixMs"].is_null());

        let item_id = record_routine_circuit_breaker_needs_you_at(
            &mind_root,
            &aid,
            &rid,
            "Nightly Hygiene",
            tripped.consecutive_failures,
            "Command timed out",
        )
        .expect("circuit breaker must create Needs You item");
        let store = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let item = store
            .items
            .iter()
            .find(|i| i.id == item_id)
            .expect("Needs You item persisted");
        assert_eq!(item.status, "needs_you");
        assert_eq!(item.linked_routine_id.as_deref(), Some(rid.as_str()));

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn routine_shared_hard_budget_pauses_and_trust_ladder_tracks_outcomes() {
        let now = 1_765_000_000_000_i64;
        let mut record = json!({
            "id": "rt-budget-1",
            "agentId": "argos",
            "name": "Autopilot Lint",
            "enabled": true,
            "nextRunAtUnixMs": now + 60_000,
            "budgetPolicy": {
                "maxTokensPerDay": 20000,
                "maxWallSecsPerDay": 300,
                "maxRunsPerDay": 2,
                "circuitBreakerThreshold": 3,
                "requireIdenticalErrorForBreaker": true
            }
        });

        assert_eq!(
            evaluate_routine_hard_budget_in_record(&mut record, now, 5_000),
            crate::autonomy_guard::BudgetCheckResult::Allow
        );
        record_routine_budget_usage_in_record(&mut record, now, 12_000, 120);
        record_routine_budget_usage_in_record(&mut record, now, 5_000, 90);

        let paused = evaluate_routine_hard_budget_in_record(&mut record, now, 1_000);
        assert!(matches!(
            paused,
            crate::autonomy_guard::BudgetCheckResult::PauseBudget { ref limit_kind, .. } if limit_kind == "runs_per_day"
        ));
        assert_eq!(record["enabled"], json!(false));
        assert_eq!(record["pausedReason"], json!("budget_exceeded"));

        // Identical vs distinct error fingerprinting on shared circuit breaker
        let mut cb_rec = json!({ "id": "rt-cb-err", "enabled": true });
        apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Error A 12345"), 3);
        apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Error A 67890"), 3);
        let diff = apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Different Error B"), 3);
        assert_eq!(diff.consecutive_failures, 1);
        assert!(!diff.tripped);

        // Trust ladder on routine record
        let tr = record_routine_trust_outcome_in_record(
            &mut record,
            crate::autonomy_guard::TrustOutcome::Discard,
        );
        assert!(matches!(tr, crate::autonomy_guard::TrustTransition::Demoted { .. }));
        assert_eq!(record["trustLevel"], json!("audit"));
    }

    #[test]
    fn s1_routine_node_id_null_remains_local_back_compat() {
        // Legacy record missing nodeId normalizes to nodeId: null (local execution).
        let legacy = json!({
            "id": "r-local-legacy",
            "agentId": "a-local-1",
            "name": "Local Legacy",
            "prompt": "Check status",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_legacy = normalize_record(&legacy);
        assert!(norm_legacy["nodeId"].is_null());
        assert_eq!(effective_routine_node_id(&norm_legacy), None);

        // Explicit "local" or whitespace normalizes to None / null.
        let local_alias = json!({
            "id": "r-local-alias",
            "agentId": "a-local-1",
            "name": "Local Alias",
            "prompt": "Check status",
            "nodeId": "  local ",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_alias = normalize_record(&local_alias);
        assert!(norm_alias["nodeId"].is_null());
        assert_eq!(effective_routine_node_id(&norm_alias), None);

        // Remote nodeId is preserved across normalize_record and validation.
        let remote_rec = json!({
            "id": "r-remote-1",
            "agentId": "a-remote-1",
            "name": "Remote Check",
            "prompt": "Check remote repo",
            "nodeId": " vps-prod-1 ",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_remote = normalize_record(&remote_rec);
        assert_eq!(norm_remote["nodeId"], json!("vps-prod-1"));
        assert_eq!(
            effective_routine_node_id(&norm_remote).as_deref(),
            Some("vps-prod-1")
        );

        // Local routine without budgetPolicy skips remote/budget branch and keeps RoutineRunRecord.node_id = None.
        let temp = std::env::temp_dir().join(format!("kite-rt-s1-local-{}", Uuid::new_v4().simple()));
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let mut rpc_called = false;
        let gate_res = try_budget_gate_and_remote_dispatch_with(
            "a-local-1",
            "r-local-legacy",
            &norm_legacy,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                rpc_called = true;
                Ok(json!({}))
            },
            |_rec| {},
            |_aid, _scope, _nid, _reason| None,
        );
        assert!(gate_res.is_none(), "local routine should fall through to local execution");
        assert!(!rpc_called);

        // SQLite schema migration adds node_id column safely and round-trips both None and Some.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();
        let local_run = RoutineRunRecord {
            run_id: "run-local-1".into(),
            routine_id: "r-local-legacy".into(),
            agent_id: "a-local-1".into(),
            trigger_kind: "schedule".into(),
            status: "succeeded".into(),
            started_at_unix_ms: 1000,
            finished_at_unix_ms: Some(2000),
            thread_id: Some("th-local-1".into()),
            summary: Some("ok".into()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        };
        record_routine_run_in_conn(&conn, &local_run).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-local-legacy"), None, 10).unwrap();
        assert_eq!(listed, vec![local_run]);
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn s1_routine_remote_dispatch_routes_to_fake_node_without_local_paths() {
        let temp = std::env::temp_dir().join(format!("kite-rt-s1-remote-{}", Uuid::new_v4().simple()));
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let aid = format!("a-rem-{}", Uuid::new_v4());
        let rid = format!("r-rem-{}", Uuid::new_v4());

        // Include both a clean workspace ID test and local-path fields to confirm zero local paths leak.
        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Nightly VPS Audit",
            "prompt": "Run workspace health check",
            "nodeId": "vps-node-1",
            "workspaceId": "C:\\Users\\PC\\Desktop\\Proyectos\\kite",
            "worktreePath": "/home/local/worktree",
            "workingDirectory": "D:\\secret\\local",
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine.clone());
        }

        let mut captured_calls: Vec<(String, String, Value)> = Vec::new();
        let mut recorded_runs: Vec<RoutineRunRecord> = Vec::new();
        let res = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid,
            &routine,
            "schedule",
            0,
            &budget_store,
            |nid, method, params| {
                captured_calls.push((nid.to_string(), method.to_string(), params));
                Ok(json!({
                    "started": true,
                    "threadId": "th-remote-77",
                    "runId": "run-remote-77",
                    "tokensUsed": 420,
                    "wallTimeSecs": 9
                }))
            },
            |rec| recorded_runs.push(rec.clone()),
            |_aid, _scope, _nid, _reason| None,
        )
        .expect("remote routine should return Some(Result)")
        .expect("remote dispatch should succeed");

        assert_eq!(res, ("th-remote-77".to_string(), "run-remote-77".to_string()));
        assert_eq!(captured_calls.len(), 1);
        assert_eq!(captured_calls[0].0, "vps-node-1");
        assert_eq!(captured_calls[0].1, "routine.run");
        let sent = &captured_calls[0].2;
        assert_eq!(sent["routineId"], json!(rid));
        assert_eq!(sent["name"], json!("Nightly VPS Audit"));
        assert_eq!(sent["prompt"], json!("Run workspace health check"));
        assert!(
            sent["workspaceId"].is_null(),
            "local filesystem path in workspaceId must not leak: {sent}"
        );
        let serialized = sent.to_string();
        assert!(!serialized.contains("C:\\Users\\PC"));
        assert!(!serialized.contains("/home/local/worktree"));
        assert!(!serialized.contains("D:\\secret\\local"));

        // Non-path workspace IDs are preserved in routine.run params.
        let mut clean_routine = routine.clone();
        clean_routine["workspaceId"] = json!("ws-remote-uuid-123");
        let mut clean_params = Value::Null;
        dispatch_routine_to_remote_node_with(
            "vps-node-1",
            &rid,
            &clean_routine,
            |_nid, _method, params| {
                clean_params = params;
                Ok(json!({ "started": true }))
            },
        )
        .unwrap();
        assert_eq!(clean_params["workspaceId"], json!("ws-remote-uuid-123"));

        // Mirrored RoutineRunRecord and budget store usage.
        assert_eq!(recorded_runs.len(), 1);
        assert_eq!(recorded_runs[0].node_id.as_deref(), Some("vps-node-1"));
        assert_eq!(recorded_runs[0].thread_id.as_deref(), Some("th-remote-77"));
        assert_eq!(recorded_runs[0].status, "running");

        let scopes = budget_store.snapshot_all();
        let scope = scopes
            .iter()
            .find(|s| s.scope_key == format!("routine:{rid}"))
            .expect("budget scope recorded");
        assert_eq!(scope.node_id.as_deref(), Some("vps-node-1"));
        assert_eq!(scope.tokens_today, 420);
        assert_eq!(scope.wall_time_secs_today, 9);
        assert_eq!(scope.runs_today, 1);

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(rid.as_str()));
        }
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn s6_routine_budget_and_circuit_breaker_pause_on_trip() {
        let temp = std::env::temp_dir().join(format!("kite-rt-s6-{}", Uuid::new_v4().simple()));
        let mind_root = temp.join("agents");
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let aid = format!("a-s6-{}", Uuid::new_v4());

        // 1. Daily token budget trip pauses routine and emits ONE Needs You item.
        let rid_budget = format!("r-s6-budget-{}", Uuid::new_v4());
        let routine_budget = json!({
            "id": rid_budget,
            "agentId": aid,
            "name": "Budgeted Routine",
            "prompt": "Check logs",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 100,
                "maxWallTimeSecs": 600,
                "maxRunsPerDay": 10,
                "circuitBreakerThreshold": 3
            },
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine_budget.clone());
        }

        // First run uses 120 tokens -> exceeds 100-token daily budget and pauses.
        let mut needs_you_ids = Vec::new();
        let first_ok = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid_budget,
            &routine_budget,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                Ok(json!({
                    "started": true,
                    "threadId": "th-b-1",
                    "runId": "run-b-1",
                    "tokensUsed": 120,
                    "wallTimeSecs": 5
                }))
            },
            |_rec| {},
            |a, scope, nid, reason| {
                let id = crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                    &mind_root, a, scope, nid, reason, false,
                );
                if let Some(ref item_id) = id {
                    needs_you_ids.push(item_id.clone());
                }
                id
            },
        )
        .expect("remote branch");
        assert!(first_ok.is_ok());
        assert_eq!(needs_you_ids.len(), 1);

        // Subsequent run is blocked BEFORE RPC dispatch and deduplicates the Needs You item.
        let mut second_rpc_called = false;
        let second_err = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid_budget,
            &routine_budget,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                second_rpc_called = true;
                Ok(json!({}))
            },
            |_rec| {},
            |a, scope, nid, reason| {
                crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                    &mind_root, a, scope, nid, reason, false,
                )
            },
        )
        .expect("paused branch")
        .expect_err("second run must be blocked by budget");
        assert!(!second_rpc_called);
        assert_eq!(second_err.code, "routine_budget_exceeded");

        let items_store = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let budget_items: Vec<_> = items_store
            .items
            .iter()
            .filter(|i| {
                i.gate_kind.as_deref() == Some("budget_or_breaker_paused")
                    && i.linked_routine_id.as_deref() == Some(rid_budget.as_str())
            })
            .collect();
        assert_eq!(budget_items.len(), 1, "must emit exactly ONE deduplicated Needs You item");

        // 2. Circuit breaker trips after 3 consecutive identical failures and pauses routine.
        let rid_cb = format!("r-s6-cb-{}", Uuid::new_v4());
        let routine_cb = json!({
            "id": rid_cb,
            "agentId": aid,
            "name": "Flaky Remote Routine",
            "prompt": "Check logs",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 500_000,
                "maxWallTimeSecs": 1800,
                "maxRunsPerDay": 24,
                "circuitBreakerThreshold": 3
            },
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine_cb.clone());
        }

        for attempt in 1..=3 {
            let err = try_budget_gate_and_remote_dispatch_with(
                &aid,
                &rid_cb,
                &routine_cb,
                "schedule",
                attempt - 1,
                &budget_store,
                |_nid, _method, _params| {
                    Err(format!("SSH tunnel timeout 176562000{attempt}"))
                },
                |_rec| {},
                |a, scope, nid, reason| {
                    crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                        &mind_root, a, scope, nid, reason, false,
                    )
                },
            )
            .expect("remote branch")
            .expect_err("dispatch error expected");
            if attempt < 3 {
                assert_eq!(err.code, "routine_remote_dispatch_failed");
            } else {
                assert_eq!(err.code, "routine_circuit_breaker_tripped");
            }
        }

        // Verify routine record was paused cleanly in routines() store.
        {
            let list = routines().lock().unwrap();
            let rec_budget = list
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(rid_budget.as_str()))
                .unwrap();
            assert_eq!(rec_budget["enabled"], json!(false));
            assert_eq!(rec_budget["pausedReason"], json!("budget_exceeded"));

            let rec_cb = list
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(rid_cb.as_str()))
                .unwrap();
            assert_eq!(rec_cb["enabled"], json!(false));
            assert_eq!(rec_cb["pausedReason"], json!("circuit_breaker"));
        }

        let items_after_cb = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let cb_items: Vec<_> = items_after_cb
            .items
            .iter()
            .filter(|i| {
                i.gate_kind.as_deref() == Some("budget_or_breaker_paused")
                    && i.linked_routine_id.as_deref() == Some(rid_cb.as_str())
            })
            .collect();
        assert_eq!(cb_items.len(), 1, "circuit breaker must emit ONE Needs You item");

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| {
                let id = r.get("id").and_then(Value::as_str);
                id != Some(rid_budget.as_str()) && id != Some(rid_cb.as_str())
            });
        }
        let _ = std::fs::remove_dir_all(&temp);
    }

    struct RestoreAutomationsDisabled;
    impl Drop for RestoreAutomationsDisabled {
        fn drop(&mut self) {
            crate::remote::set_automations_disabled(false);
        }
    }

    #[test]
    fn on_demand_automations_kill_switch_blocks_tick_and_run_routine_now() {
        let _restore = RestoreAutomationsDisabled;
        let aid = format!("a-kill-{}", Uuid::new_v4());
        let rid = format!("r-kill-{}", Uuid::new_v4());
        let now = now_ms();
        let due_routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Local Kill-Switch Routine",
            "prompt": "Check local status",
            "cadence": { "kind": "interval", "seconds": 60 },
            "enabled": true,
            "nextRunAtUnixMs": now - 1000,
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(due_routine);
        }

        crate::remote::set_automations_disabled(true);
        assert_eq!(tick_due_routines_at_with_estop(now, false), 0);
        assert_eq!(tick_due_routines_at(now), 0);

        let rev = agent_revision(&routines().lock().unwrap(), &aid);
        let err = run_routine_now(Some(json!({
            "agentId": aid,
            "routineId": rid,
            "expectedRevision": rev,
            "requestId": Uuid::new_v4().to_string(),
        })))
        .expect_err("run_routine_now must fail closed when automations are disabled");
        assert_eq!(err.code, "automations_disabled");

        crate::remote::set_automations_disabled(false);
        // When re-enabled, local routine is no longer blocked by automations_disabled.
        let local_res = check_routine_automations_enabled();
        assert!(local_res.is_ok());

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(rid.as_str()));
        }
    }

    #[test]
    fn remote_node_automations_policy_blocks_create_update_enable_and_run_but_allows_clear_or_disable() {
        let aid = Uuid::new_v4().to_string();
        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Policy Test Agent".to_string(),
                engine: "antigravity".to_string(),
                purpose: String::new(),
                brief: String::new(),
                avatar: None,
                created_at_unix_ms: now_ms(),
                pinned: false,
                order: 0,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: Vec::new(),
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });
        }

        let rev = agent_revision(&routines().lock().unwrap(), &aid);
        let create_err = create_routine(Some(json!({
            "agentId": aid,
            "expectedRevision": rev,
            "draft": {
                "name": "Blocked Remote Routine",
                "prompt": "Should fail closed",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": "unknown-disabled-vps-node"
            }
        })))
        .expect_err("creating routine targeting unknown/disabled node must fail closed");
        assert_eq!(create_err.code, "node_automations_disabled");

        // Local routine (nodeId: None) succeeds.
        let snap = create_routine(Some(json!({
            "agentId": aid,
            "expectedRevision": rev,
            "draft": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 }
            }
        })))
        .expect("local routine without nodeId must succeed");
        let created_id = snap["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["agentId"] == aid && r["name"] == "Local Safe Routine")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let rev2 = agent_revision(&routines().lock().unwrap(), &aid);

        // Updating to a disabled remote node fails closed.
        let update_err = update_routine(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev2,
            "update": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": "unknown-disabled-vps-node"
            }
        })))
        .expect_err("updating routine to disabled remote node must fail closed");
        assert_eq!(update_err.code, "node_automations_disabled");

        // Simulate an existing routine with a now-disabled remote nodeId.
        {
            let mut list = routines().lock().unwrap();
            if let Some(rec) = list.iter_mut().find(|r| r["id"] == created_id) {
                rec["nodeId"] = json!("unknown-disabled-vps-node");
                rec["enabled"] = json!(false);
            }
        }
        let rev3 = agent_revision(&routines().lock().unwrap(), &aid);

        // Enabling it fails closed.
        let enable_err = set_routine_enabled(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev3,
            "enabled": true
        })))
        .expect_err("enabling routine on disabled remote node must fail closed");
        assert_eq!(enable_err.code, "node_automations_disabled");

        // Disabling it succeeds even with old disabled nodeId.
        set_routine_enabled(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev3,
            "enabled": false
        })))
        .expect("disabling routine with old disabled nodeId must succeed");

        // Running it now fails closed.
        let rev4 = agent_revision(&routines().lock().unwrap(), &aid);
        let run_err = run_routine_now(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev4,
            "requestId": Uuid::new_v4().to_string()
        })))
        .expect_err("running routine on disabled remote node must fail closed");
        assert_eq!(run_err.code, "node_automations_disabled");

        // Clearing nodeId back to None (local) succeeds.
        update_routine(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev4,
            "update": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": Value::Null
            }
        })))
        .expect("clearing nodeId back to None must succeed");

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(created_id.as_str()));
            let mut roster = agents().lock().unwrap();
            roster.retain(|a| a.id != aid);
        }
    }

    #[test]
    fn ensure_starter_routine_skips_templates_without_look_around() {
        crate::persist::initial_state();
        let gs_id = format!("test-gs-{}", Uuid::new_v4().simple());
        let ea_id = format!("test-ea-{}", Uuid::new_v4().simple());

        ensure_starter_routine_for_posture(&gs_id, "Git Steward", "proactive", None);
        ensure_starter_routine_for_posture(&ea_id, "Evolution Architect", "autonomous", None);

        let list = routines().lock().unwrap();
        assert!(
            !list.iter().any(|r| {
                (owned_by(r, &gs_id) || owned_by(r, &ea_id))
                    && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
            }),
            "templates without a look_around suggested routine must not get a starterPosture look_around routine"
        );
    }

    #[test]
    fn non_argos_notify_desktop_routes_through_tier_ledger() {
        crate::persist::initial_state();
        let aid = format!("agent-notify-test-{}", Uuid::new_v4().simple());
        let rid = format!("routine-notify-test-{}", Uuid::new_v4().simple());
        let tid = format!("thread-notify-test-{}", Uuid::new_v4().simple());
        let record_id = format!("agent_proactive_routineDigest_routine_{rid}_{tid}");

        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Repo Sweep",
            "outputActions": ["notify_desktop"],
        });

        dispatch_output_actions(
            &aid,
            &rid,
            &routine,
            Some(&tid),
            "Completed sweep cleanly.",
            false,
            0,
        );

        assert!(
            !crate::persist::notifications()
                .lock()
                .unwrap()
                .iter()
                .any(|n| n.get("id").and_then(Value::as_str) == Some(record_id.as_str())),
            "non-Argos notify_desktop Digest output must not bypass into notifications()"
        );
        assert!(
            crate::notifications::list_notification_tier_ledger(25)
                .iter()
                .any(|entry| {
                    entry.get("id").and_then(Value::as_str) == Some(record_id.as_str())
                        && entry.get("eventKind").and_then(Value::as_str) == Some("routineDigest")
                        && entry.get("effectiveTier").and_then(Value::as_str) == Some("digest")
                        && entry.get("routedToArgos").and_then(Value::as_bool) == Some(true)
                }),
            "non-Argos notify_desktop must record in notification tier ledger"
        );
    }
