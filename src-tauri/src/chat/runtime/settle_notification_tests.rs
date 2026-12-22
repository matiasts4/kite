//! Focused unit tests for thread settlement unread flags, active-child notification
//! deferral, and parent-listed/swarm subagent suppression.

use serde_json::{json, Value};
use uuid::Uuid;

use super::super::state::{live_turns, TurnRun};
use super::{finish_run, settle_routine};
use crate::chat::utils::now_ms;
use crate::persist::{notifications, threads};

fn make_turn_run(text: &str) -> TurnRun {
    TurnRun {
        revision: "rev-notif".into(),
        assistant_id: format!("asst-{}", Uuid::new_v4().simple()),
        assistant_text: text.into(),
        events: Vec::new(),
        next_sequence: 0,
        delivered_through: 0,
        started_at_ms: now_ms(),
        finished_at_ms: None,
        closing: false,
        finished: false,
        child: None,
        stdin: None,
        routine_id: None,
        file_baselines: std::collections::HashMap::new(),
    }
}

#[test]
fn finish_run_marks_unread_on_successful_top_level_reply_and_excludes_subagents_and_stops() {
    let tid_ok = Uuid::new_v4().to_string();
    let run_ok = Uuid::new_v4().to_string();
    let tid_stop = Uuid::new_v4().to_string();
    let run_stop = Uuid::new_v4().to_string();
    let tid_sub = Uuid::new_v4().to_string();
    let run_sub = Uuid::new_v4().to_string();

    {
        let mut list = threads().lock().unwrap();
        let mut t_ok = crate::chat::threads::blank_thread(&tid_ok, None, "Top-level ok", "antigravity", None);
        t_ok["status"] = json!("running");
        list.push(t_ok);

        let mut t_stop = crate::chat::threads::blank_thread(&tid_stop, None, "Top-level stopped", "antigravity", None);
        t_stop["status"] = json!("running");
        list.push(t_stop);

        let mut t_sub = crate::chat::threads::blank_thread(&tid_sub, None, "Child subagent", "antigravity", None);
        t_sub["status"] = json!("running");
        t_sub["startedByAgent"] = json!(true);
        t_sub["parentThreadId"] = json!(tid_ok);
        list.push(t_sub);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid_ok.clone(), run_ok.clone());
        live.runs.insert(run_ok.clone(), make_turn_run("Completed answer"));
        live.by_thread.insert(tid_stop.clone(), run_stop.clone());
        live.runs.insert(run_stop.clone(), make_turn_run("Completed answer"));
        live.by_thread.insert(tid_sub.clone(), run_sub.clone());
        live.runs.insert(run_sub.clone(), make_turn_run("Completed answer"));
    }

    finish_run(&run_ok, true, false, "");
    finish_run(&run_stop, false, true, "");
    finish_run(&run_sub, true, false, "");

    let (sum_ok, sum_stop, sum_sub) = {
        let list = threads().lock().unwrap();
        let s_ok = list.iter().find(|t| t["id"] == tid_ok).and_then(crate::chat::threads::summary_of).unwrap();
        let s_stop = list.iter().find(|t| t["id"] == tid_stop).and_then(crate::chat::threads::summary_of).unwrap();
        let s_sub = list.iter().find(|t| t["id"] == tid_sub).and_then(crate::chat::threads::summary_of).unwrap();
        (s_ok, s_stop, s_sub)
    };

    assert_eq!(sum_ok["unread"], json!(true), "successful top-level turn must mark unread = true");
    assert_eq!(sum_ok["isSettled"], json!(false), "unread thread must not be collapsed as settled");
    assert_eq!(sum_stop["unread"], json!(false), "stopped turn must not mark unread");
    assert_eq!(sum_sub["unread"], json!(false), "subagent child thread must not mark unread");

    let read_res = crate::chat_commands::mark_chat_thread_read_direct(Some(json!({ "threadId": tid_ok })));
    assert_eq!(read_res["ok"], json!(true));
    assert_eq!(read_res["changed"], json!(true));
    let sum_after_read = {
        let list = threads().lock().unwrap();
        list.iter().find(|t| t["id"] == tid_ok).and_then(crate::chat::threads::summary_of).unwrap()
    };
    assert_eq!(sum_after_read["unread"], json!(false), "mark_chat_thread_read must clear unread");
    assert_eq!(sum_after_read["isSettled"], json!(true), "read idle thread becomes settled");
    let notif_read = {
        let notifs = notifications().lock().unwrap();
        notifs
            .iter()
            .find(|n| n.get("runId").and_then(Value::as_str) == Some(run_ok.as_str()))
            .and_then(|n| n.get("isRead").and_then(Value::as_bool))
    };
    assert_eq!(notif_read, Some(true), "matching settled notification must also be marked read");

    notifications().lock().unwrap().retain(|n| {
        let rid = n.get("runId").and_then(Value::as_str);
        rid != Some(run_ok.as_str()) && rid != Some(run_stop.as_str()) && rid != Some(run_sub.as_str())
    });
    threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str);
        id != Some(tid_ok.as_str()) && id != Some(tid_stop.as_str()) && id != Some(tid_sub.as_str())
    });
    let mut live = live_turns().lock().unwrap();
    for (tid, rid) in [(&tid_ok, &run_ok), (&tid_stop, &run_stop), (&tid_sub, &run_sub)] {
        live.by_thread.remove(tid);
        live.runs.remove(rid);
    }
}

#[test]
fn finish_run_suppresses_unread_and_notification_while_async_children_are_live() {
    let suffix = Uuid::new_v4().simple().to_string();
    let parent_tid = format!("async-parent-{suffix}");
    let child_tid = format!("async-child-{suffix}");
    let stale_parent_tid = format!("stale-parent-{suffix}");
    let stale_child_tid = format!("stale-child-{suffix}");
    let swarm_parent_tid = format!("swarm-parent-{suffix}");
    let run1 = Uuid::new_v4().to_string();
    let run2 = Uuid::new_v4().to_string();
    let run_fail = Uuid::new_v4().to_string();
    let run_stale = Uuid::new_v4().to_string();
    let run_swarm = Uuid::new_v4().to_string();

    {
        let mut list = threads().lock().unwrap();
        let mut parent = crate::chat::threads::blank_thread(&parent_tid, None, "Parent With Async Child", "antigravity", None);
        parent["status"] = json!("running");
        parent["subagentRuns"] = json!([{
            "subagentId": "sub-live",
            "parentThreadId": parent_tid,
            "childThreadId": child_tid,
            "status": "running"
        }]);
        list.push(parent);

        let mut child = crate::chat::threads::blank_thread(&child_tid, None, "Live Child", "antigravity", None);
        child["status"] = json!("running");
        child["parentThreadId"] = json!(parent_tid);
        child["startedByAgent"] = json!(true);
        list.push(child);

        let mut stale_parent = crate::chat::threads::blank_thread(&stale_parent_tid, None, "Parent With Stale Child", "antigravity", None);
        stale_parent["status"] = json!("running");
        stale_parent["subagentRuns"] = json!([{
            "subagentId": "sub-stale",
            "parentThreadId": stale_parent_tid,
            "childThreadId": stale_child_tid,
            "status": "running"
        }]);
        list.push(stale_parent);

        let mut stale_child = crate::chat::threads::blank_thread(&stale_child_tid, None, "Stale Idle Child", "antigravity", None);
        stale_child["status"] = json!("idle");
        stale_child["parentThreadId"] = json!(stale_parent_tid);
        stale_child["startedByAgent"] = json!(true);
        list.push(stale_child);

        let mut swarm_parent = crate::chat::threads::blank_thread(&swarm_parent_tid, None, "Swarm Coordinator", "antigravity", None);
        swarm_parent["status"] = json!("running");
        swarm_parent["swarmState"] = json!({
            "members": [{ "name": "worker-1", "state": "working", "pendingWake": false }]
        });
        list.push(swarm_parent);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(parent_tid.clone(), run1.clone());
        live.runs.insert(run1.clone(), make_turn_run("Waiting for child."));
        live.by_thread.insert(stale_parent_tid.clone(), run_stale.clone());
        live.runs.insert(run_stale.clone(), make_turn_run("Child already idle."));
        live.by_thread.insert(swarm_parent_tid.clone(), run_swarm.clone());
        live.runs.insert(run_swarm.clone(), make_turn_run("Waiting for swarm."));
    }

    finish_run(&run1, true, false, "");
    finish_run(&run_stale, true, false, "");
    finish_run(&run_swarm, true, false, "");

    let (parent_status, parent_unread, stale_unread, swarm_unread) = {
        let list = threads().lock().unwrap();
        let p = list.iter().find(|t| t["id"] == parent_tid).unwrap();
        let sp = list.iter().find(|t| t["id"] == stale_parent_tid).unwrap();
        let sw = list.iter().find(|t| t["id"] == swarm_parent_tid).unwrap();
        (
            p["status"].as_str().map(str::to_string),
            p["unread"].as_bool(),
            sp["unread"].as_bool(),
            sw["unread"].as_bool(),
        )
    };
    assert_eq!(parent_status.as_deref(), Some("idle"));
    assert_eq!(parent_unread, Some(false));
    assert_eq!(swarm_unread, Some(false));
    assert_eq!(stale_unread, Some(true));

    let (has_run1, has_swarm, has_stale) = {
        let notifs = notifications().lock().unwrap();
        (
            notifs.iter().any(|n| n.get("runId").and_then(Value::as_str) == Some(run1.as_str())),
            notifs.iter().any(|n| n.get("runId").and_then(Value::as_str) == Some(run_swarm.as_str())),
            notifs.iter().any(|n| n.get("runId").and_then(Value::as_str) == Some(run_stale.as_str())),
        )
    };
    assert!(!has_run1);
    assert!(!has_swarm);
    assert!(has_stale);

    {
        let mut list = threads().lock().unwrap();
        list.iter_mut().find(|t| t["id"] == parent_tid).unwrap()["status"] = json!("running");
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(parent_tid.clone(), run_fail.clone());
        live.runs.insert(run_fail.clone(), make_turn_run(""));
    }
    finish_run(&run_fail, false, false, "Coordinator crashed");
    let has_fail = notifications()
        .lock()
        .unwrap()
        .iter()
        .any(|n| n.get("runId").and_then(Value::as_str) == Some(run_fail.as_str()));
    assert!(has_fail);

    {
        let mut list = threads().lock().unwrap();
        list.iter_mut().find(|t| t["id"] == child_tid).unwrap()["status"] = json!("idle");
        let p = list.iter_mut().find(|t| t["id"] == parent_tid).unwrap();
        p["status"] = json!("running");
        p["subagentRuns"][0]["status"] = json!("completed");
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(parent_tid.clone(), run2.clone());
        live.runs.insert(run2.clone(), make_turn_run("All done."));
    }
    finish_run(&run2, true, false, "");
    let run2_unread = threads()
        .lock()
        .unwrap()
        .iter()
        .find(|t| t["id"] == parent_tid)
        .unwrap()["unread"]
        .as_bool();
    let has_run2 = notifications()
        .lock()
        .unwrap()
        .iter()
        .any(|n| n.get("runId").and_then(Value::as_str) == Some(run2.as_str()));
    assert_eq!(run2_unread, Some(true));
    assert!(has_run2);

    let rids = [run1, run2, run_fail, run_stale, run_swarm];
    let tids = [parent_tid, child_tid, stale_parent_tid, stale_child_tid, swarm_parent_tid];
    notifications().lock().unwrap().retain(|n| {
        let rid = n.get("runId").and_then(Value::as_str);
        !rid.is_some_and(|r| rids.iter().any(|x| x == r))
    });
    threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str);
        !id.is_some_and(|x| tids.iter().any(|y| y == x))
    });
    let mut live = live_turns().lock().unwrap();
    for tid in &tids {
        live.by_thread.remove(tid);
    }
    for rid in &rids {
        live.runs.remove(rid);
    }
}

#[test]
fn finish_run_and_settle_routine_suppress_parent_listed_subagents() {
    let suffix = Uuid::new_v4().simple().to_string();
    let parent_tid = format!("listed-parent-{suffix}");
    let listed_child_tid = Uuid::new_v4().to_string();
    let swarm_child_tid = Uuid::new_v4().to_string();
    let run_listed = Uuid::new_v4().to_string();
    let run_swarm_child = Uuid::new_v4().to_string();
    let routine_run_id = Uuid::new_v4().to_string();
    let routine_id = Uuid::new_v4().to_string();

    {
        let mut list = threads().lock().unwrap();
        let mut parent = crate::chat::threads::blank_thread(&parent_tid, None, "Main Parent", "antigravity", None);
        parent["subagentRuns"] = json!([{
            "subagentId": "sub-1",
            "parentThreadId": parent_tid,
            "childThreadId": listed_child_tid,
            "status": "running"
        }]);
        parent["swarmState"] = json!({
            "members": [{ "name": "worker-1", "childThreadId": swarm_child_tid, "state": "working" }]
        });
        list.push(parent);

        let mut c1 = crate::chat::threads::blank_thread(&listed_child_tid, None, "Unflagged Listed Child", "antigravity", None);
        c1["status"] = json!("running");
        list.push(c1);

        let mut c2 = crate::chat::threads::blank_thread(&swarm_child_tid, None, "Unflagged Swarm Child", "antigravity", None);
        c2["status"] = json!("running");
        list.push(c2);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(listed_child_tid.clone(), run_listed.clone());
        live.runs.insert(run_listed.clone(), make_turn_run("Child finished"));
        live.by_thread.insert(swarm_child_tid.clone(), run_swarm_child.clone());
        live.runs.insert(run_swarm_child.clone(), make_turn_run("Child finished"));
    }

    finish_run(&run_listed, true, false, "");
    finish_run(&run_swarm_child, true, false, "");
    settle_routine(&routine_run_id, &listed_child_tid, &routine_id, None, true, false);

    let (c1_unread, c2_unread) = {
        let list = threads().lock().unwrap();
        let c1 = list.iter().find(|t| t["id"] == listed_child_tid).unwrap()["unread"].clone();
        let c2 = list.iter().find(|t| t["id"] == swarm_child_tid).unwrap()["unread"].clone();
        (c1, c2)
    };
    assert_eq!(c1_unread, json!(false));
    assert_eq!(c2_unread, json!(false));

    let leaked_runs: Vec<String> = notifications()
        .lock()
        .unwrap()
        .iter()
        .filter_map(|n| n.get("runId").and_then(Value::as_str))
        .filter(|rid| *rid == run_listed || *rid == run_swarm_child || *rid == routine_run_id)
        .map(str::to_string)
        .collect();
    assert!(leaked_runs.is_empty(), "unexpected notifications for child runs: {leaked_runs:?}");

    let rids = [run_listed, run_swarm_child, routine_run_id];
    let tids = [parent_tid, listed_child_tid, swarm_child_tid];
    notifications().lock().unwrap().retain(|n| {
        let rid = n.get("runId").and_then(Value::as_str);
        !rid.is_some_and(|r| rids.iter().any(|x| x == r))
    });
    threads().lock().unwrap().retain(|t| {
        let id = t.get("id").and_then(Value::as_str);
        !id.is_some_and(|x| tids.iter().any(|y| y == x))
    });
    let mut live = live_turns().lock().unwrap();
    for tid in &tids {
        live.by_thread.remove(tid);
    }
    for rid in &rids {
        live.runs.remove(rid);
    }
}

#[test]
fn finish_run_resolves_lingering_waiting_approval_notifications_on_cancel_or_settle() {
    let tid = Uuid::new_v4().to_string();
    let run_id = Uuid::new_v4().to_string();
    let notif_id = format!("req-{}", Uuid::new_v4().simple());

    {
        let mut list = threads().lock().unwrap();
        let mut t = crate::chat::threads::blank_thread(&tid, None, "Test approval settle", "antigravity", None);
        t["status"] = json!("running");
        list.push(t);
    }
    {
        let mut live = live_turns().lock().unwrap();
        live.by_thread.insert(tid.clone(), run_id.clone());
        live.runs.insert(run_id.clone(), make_turn_run(""));
    }
    {
        let mut notifs = notifications().lock().unwrap();
        notifs.insert(
            0,
            json!({
                "id": notif_id,
                "runId": run_id,
                "target": { "source": "codeThread", "id": tid },
                "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
                "resolution": Value::Null,
                "createdAtUnixMs": now_ms(),
                "isRead": false,
                "isWaitingForInput": true
            }),
        );
    }

    finish_run(&run_id, false, true, "");

    let updated = {
        let notifs = notifications().lock().unwrap();
        notifs
            .iter()
            .find(|n| n.get("id").and_then(Value::as_str) == Some(notif_id.as_str()))
            .cloned()
            .expect("notification record still present")
    };
    assert_eq!(updated["isWaitingForInput"], json!(false));
    assert_eq!(updated["isRead"], json!(true));
    assert_eq!(updated["resolution"], json!("abandoned"));

    notifications().lock().unwrap().retain(|n| {
        n.get("id").and_then(Value::as_str) != Some(notif_id.as_str())
            && n.get("runId").and_then(Value::as_str) != Some(run_id.as_str())
    });
    threads()
        .lock()
        .unwrap()
        .retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
    let mut live = live_turns().lock().unwrap();
    live.by_thread.remove(&tid);
    live.runs.remove(&run_id);
}
