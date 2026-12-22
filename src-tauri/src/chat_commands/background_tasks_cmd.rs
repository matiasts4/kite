use serde_json::{json, Value};

use crate::persist::body;

fn extract_str<'a>(req: Option<&'a Value>, keys: &[&str]) -> Option<&'a str> {
    let r = req?;
    for key in keys {
        if let Some(s) = r.get(*key).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
            return Some(s);
        }
    }
    None
}

pub(crate) fn filter_live_tasks_snapshot(snapshot: Value) -> Value {
    let live_tasks: Vec<Value> = snapshot
        .get("tasks")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter(|task| {
                    matches!(
                        task.get("status").and_then(Value::as_str),
                        Some("running" | "waiting")
                    )
                })
                .cloned()
                .collect()
        })
        .unwrap_or_default();
    let active_count = live_tasks
        .iter()
        .filter(|t| t.get("status").and_then(Value::as_str) == Some("running"))
        .count();
    let waiting_count = live_tasks
        .iter()
        .filter(|t| t.get("status").and_then(Value::as_str) == Some("waiting"))
        .count();
    json!({
        "tasks": live_tasks,
        "activeCount": active_count,
        "waitingCount": waiting_count,
    })
}

pub fn list_thread_background_tasks(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = extract_str(req, &["threadId", "thread_id"]) else {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    };
    filter_live_tasks_snapshot(crate::background_tasks::list_tasks_for_owner(
        thread_id, false,
    ))
}

pub fn stop_background_task(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(task_id) = extract_str(req, &["taskId", "task_id", "id"]) else {
        return json!({ "ok": false, "error": "taskId is required" });
    };
    let Some(owner_thread_id) =
        extract_str(req, &["ownerThreadId", "owner_thread_id", "threadId", "thread_id"])
    else {
        return json!({ "ok": false, "error": "ownerThreadId is required" });
    };
    match crate::background_tasks::stop_task(task_id, Some(owner_thread_id), true) {
        Ok(res) => res,
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

pub fn unwatch_background_task(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(task_id) = extract_str(req, &["taskId", "task_id", "target", "id"]) else {
        return json!({ "ok": false, "error": "taskId is required" });
    };
    let Some(owner_thread_id) =
        extract_str(req, &["ownerThreadId", "owner_thread_id", "threadId", "thread_id"])
    else {
        return json!({ "ok": false, "error": "ownerThreadId is required" });
    };
    match crate::background_tasks::unwatch_task(task_id, Some(owner_thread_id)) {
        Ok(unwatched) => json!({ "ok": true, "unwatched": unwatched }),
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

pub fn clear_completed_background_tasks(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(owner_thread_id) = extract_str(req, &["ownerThreadId", "owner_thread_id", "threadId", "thread_id"]) else {
        return json!({ "ok": false, "error": "ownerThreadId is required" });
    };
    match crate::background_tasks::clear_completed_tasks(owner_thread_id) {
        Ok(cleared) => json!({ "ok": true, "cleared": cleared }),
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

#[cfg(test)]
mod tests {
    use super::filter_live_tasks_snapshot;
    use serde_json::json;

    #[test]
    fn filter_live_tasks_snapshot_keeps_only_running_and_waiting() {
        let raw = json!({
            "tasks": [
                { "id": "t-run", "status": "running" },
                { "id": "t-wait", "status": "waiting" },
                { "id": "t-done", "status": "done" },
                { "id": "t-err", "status": "error" },
                { "id": "t-stop", "status": "stopped" },
            ],
            "activeCount": 1,
            "waitingCount": 1,
        });
        let filtered = filter_live_tasks_snapshot(raw);
        let ids: Vec<&str> = filtered["tasks"]
            .as_array()
            .unwrap()
            .iter()
            .map(|t| t["id"].as_str().unwrap())
            .collect();
        assert_eq!(ids, vec!["t-run", "t-wait"]);
        assert_eq!(filtered["activeCount"], 1);
        assert_eq!(filtered["waitingCount"], 1);
    }

    #[test]
    fn filter_live_tasks_snapshot_returns_empty_when_only_terminal_tasks_exist() {
        let raw = json!({
            "tasks": [
                { "id": "t-done", "status": "done" },
                { "id": "t-err", "status": "error" },
                { "id": "t-stop", "status": "stopped" },
            ],
            "activeCount": 0,
            "waitingCount": 0,
        });
        let filtered = filter_live_tasks_snapshot(raw);
        assert!(filtered["tasks"].as_array().unwrap().is_empty());
        assert_eq!(filtered["activeCount"], 0);
        assert_eq!(filtered["waitingCount"], 0);
    }

    #[test]
    fn stop_and_unwatch_require_owner_thread_id() {
        let stop_res = super::stop_background_task(Some(json!({ "taskId": "task-1" })));
        assert_eq!(stop_res["ok"], false);
        assert_eq!(stop_res["error"], "ownerThreadId is required");

        let unwatch_res = super::unwatch_background_task(Some(json!({ "taskId": "task-1" })));
        assert_eq!(unwatch_res["ok"], false);
        assert_eq!(unwatch_res["error"], "ownerThreadId is required");
    }
}
