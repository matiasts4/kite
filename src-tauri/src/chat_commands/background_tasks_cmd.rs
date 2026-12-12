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

pub fn list_thread_background_tasks(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = extract_str(req, &["threadId", "thread_id"]) else {
        return json!({ "tasks": [], "activeCount": 0, "waitingCount": 0 });
    };
    crate::background_tasks::list_tasks_for_owner(thread_id, false)
}

pub fn stop_background_task(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(task_id) = extract_str(req, &["taskId", "task_id", "id"]) else {
        return json!({ "ok": false, "error": "taskId is required" });
    };
    let owner_thread_id = extract_str(req, &["ownerThreadId", "owner_thread_id", "threadId", "thread_id"]);
    match crate::background_tasks::stop_task(task_id, owner_thread_id, true) {
        Ok(res) => res,
        Err(err) => json!({ "ok": false, "error": err }),
    }
}

pub fn unwatch_background_task(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(task_id) = extract_str(req, &["taskId", "task_id", "target", "id"]) else {
        return json!({ "ok": false, "error": "taskId is required" });
    };
    let owner_thread_id = extract_str(req, &["ownerThreadId", "owner_thread_id", "threadId", "thread_id"]);
    match crate::background_tasks::unwatch_task(task_id, owner_thread_id) {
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
