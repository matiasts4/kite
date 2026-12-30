use crate::persist::{body, threads};
use serde_json::{json, Value};

/// Returns lightweight orchestration metadata for a thread without hydrating
/// full transcript items or copying subagent step histories.
pub fn get_thread_orchestration_snapshot(request: Option<Value>) -> Value {
    let req = body(&request);
    let Some(thread_id) = req
        .and_then(|r| r.get("threadId").or_else(|| r.get("thread_id")))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Value::Null;
    };

    let Ok(items) = threads().lock() else {
        return Value::Null;
    };
    let Some(t) = items
        .iter()
        .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
    else {
        return Value::Null;
    };

    let title = t
        .get("title")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let provider = t
        .get("provider")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let model = t
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let workspace_id = t
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let status = t
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("idle")
        .to_string();
    let pending_approval = t.get("pendingApproval").cloned().unwrap_or(Value::Null);
    let swarm_state = t.get("swarmState").cloned().unwrap_or(Value::Null);
    let subagent_runs: Vec<Value> = t
        .get("subagentRuns")
        .and_then(Value::as_array)
        .map(|runs| {
            runs.iter()
                .map(|run| {
                    let mut slim = run.clone();
                    if let Some(obj) = slim.as_object_mut() {
                        obj.insert("items".to_string(), Value::Array(Vec::new()));
                    }
                    slim
                })
                .collect()
        })
        .unwrap_or_default();

    json!({
        "threadId": thread_id,
        "title": title,
        "provider": provider,
        "model": model,
        "workspaceId": workspace_id,
        "status": status,
        "pendingApproval": pending_approval,
        "subagentRuns": subagent_runs,
        "swarmState": swarm_state,
    })
}
