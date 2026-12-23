//! FIFO queue helpers for concurrent pending tool approvals on a thread JSON object.
//!
//! Stores all active approvals in `thread["pendingApprovals"]` (omitted when empty)
//! and keeps `thread["pendingApproval"]` synchronized as the queue head (`queue[0]`)
//! so Desktop UI, Kite Mobile, event-log compatibility projections, and idle
//! `THREAD_FIELD_NAMES` checks remain backwards-compatible.

use serde_json::Value;

#[derive(Debug, Clone)]
pub struct ResolveApprovalOutcome {
    pub matched: bool,
    pub removed: Option<Value>,
    pub remaining: usize,
    pub next_head: Option<Value>,
}

pub fn approval_id(val: &Value) -> Option<&str> {
    val.get("id")
        .or_else(|| val.get("requestId"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

/// Returns all pending approvals for a thread in FIFO order, normalizing legacy threads
/// that only populated `thread["pendingApproval"]`.
pub fn pending_approvals_for_thread(thread: &Value) -> Vec<Value> {
    let mut queue: Vec<Value> = Vec::new();
    if let Some(arr) = thread.get("pendingApprovals").and_then(Value::as_array) {
        for entry in arr {
            if entry.is_null() {
                continue;
            }
            if let Some(id) = approval_id(entry) {
                if queue
                    .iter()
                    .any(|existing| approval_id(existing) == Some(id))
                {
                    continue;
                }
            }
            queue.push(entry.clone());
        }
    }
    if let Some(single) = thread.get("pendingApproval").filter(|v| !v.is_null()) {
        let already_present = match approval_id(single) {
            Some(id) => queue
                .iter()
                .any(|existing| approval_id(existing) == Some(id)),
            None => queue.iter().any(|existing| existing == single),
        };
        if !already_present {
            queue.insert(0, single.clone());
        }
    }
    queue
}

pub fn has_pending_approvals(thread: &Value) -> bool {
    !pending_approvals_for_thread(thread).is_empty()
}

pub fn find_pending_approval(thread: &Value, request_id: &str) -> Option<Value> {
    let trimmed = request_id.trim();
    let queue = pending_approvals_for_thread(thread);
    if trimmed.is_empty() {
        return queue.into_iter().next();
    }
    queue
        .into_iter()
        .find(|entry| approval_id(entry) == Some(trimmed))
}

fn write_queue(thread: &mut Value, queue: Vec<Value>) {
    let Some(obj) = thread.as_object_mut() else {
        return;
    };
    if let Some(head) = queue.first().cloned() {
        obj.insert("pendingApproval".to_string(), head);
        obj.insert("pendingApprovals".to_string(), Value::Array(queue));
    } else {
        obj.insert("pendingApproval".to_string(), Value::Null);
        obj.remove("pendingApprovals");
    }
}

/// Enqueues `approval` at the tail of the thread's FIFO queue (or updates in place
/// if an entry with the same non-empty `id`/`requestId` already exists).
/// Returns the new queue length.
pub fn enqueue_pending_approval(thread: &mut Value, approval: Value) -> usize {
    let mut queue = pending_approvals_for_thread(thread);
    if let Some(id) = approval_id(&approval).map(str::to_string) {
        if let Some(slot) = queue
            .iter_mut()
            .find(|existing| approval_id(existing) == Some(id.as_str()))
        {
            *slot = approval;
            let len = queue.len();
            write_queue(thread, queue);
            return len;
        }
    }
    queue.push(approval);
    let len = queue.len();
    write_queue(thread, queue);
    len
}

/// Removes the approval matching `request_id` (or index 0 when `request_id` is empty)
/// and promotes the next queued approval to `thread["pendingApproval"]`.
/// Unknown or already-settled non-empty `request_id`s leave the queue untouched.
pub fn resolve_pending_approval(thread: &mut Value, request_id: &str) -> ResolveApprovalOutcome {
    let mut queue = pending_approvals_for_thread(thread);
    let trimmed = request_id.trim();
    let idx = if trimmed.is_empty() {
        (!queue.is_empty()).then_some(0)
    } else {
        queue
            .iter()
            .position(|entry| approval_id(entry) == Some(trimmed))
    };

    let Some(pos) = idx else {
        let next_head = queue.first().cloned();
        let remaining = queue.len();
        return ResolveApprovalOutcome {
            matched: false,
            removed: None,
            remaining,
            next_head,
        };
    };

    let removed = queue.remove(pos);
    let remaining = queue.len();
    let next_head = queue.first().cloned();
    write_queue(thread, queue);
    ResolveApprovalOutcome {
        matched: true,
        removed: Some(removed),
        remaining,
        next_head,
    }
}

/// Drains and returns all queued approvals, clearing `pendingApproval` and removing
/// `pendingApprovals`.
pub fn clear_all_pending_approvals(thread: &mut Value) -> Vec<Value> {
    let drained = pending_approvals_for_thread(thread);
    write_queue(thread, Vec::new());
    drained
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn enqueue_preserves_fifo_order_and_deduplicates_in_place() {
        let mut thread = json!({ "id": "t1", "pendingApproval": Value::Null });
        assert_eq!(enqueue_pending_approval(&mut thread, json!({ "id": "r1", "title": "A" })), 1);
        assert_eq!(enqueue_pending_approval(&mut thread, json!({ "id": "r2", "title": "B" })), 2);
        assert_eq!(enqueue_pending_approval(&mut thread, json!({ "id": "r1", "title": "A2" })), 2);

        assert_eq!(thread["pendingApproval"]["id"], json!("r1"));
        assert_eq!(thread["pendingApproval"]["title"], json!("A2"));
        let list = pending_approvals_for_thread(&thread);
        assert_eq!(list.len(), 2);
        assert_eq!(list[0]["id"], json!("r1"));
        assert_eq!(list[1]["id"], json!("r2"));
    }

    #[test]
    fn resolve_promotes_next_head_and_ignores_unknown_request_id() {
        let mut thread = json!({
            "id": "t1",
            "pendingApproval": { "id": "r1", "title": "Legacy head" }
        });
        enqueue_pending_approval(&mut thread, json!({ "id": "r2", "title": "Second" }));

        let miss = resolve_pending_approval(&mut thread, "r-unknown");
        assert!(!miss.matched);
        assert_eq!(miss.remaining, 2);
        assert_eq!(thread["pendingApproval"]["id"], json!("r1"));

        let first = resolve_pending_approval(&mut thread, "r1");
        assert!(first.matched);
        assert_eq!(first.remaining, 1);
        assert_eq!(thread["pendingApproval"]["id"], json!("r2"));

        let second = resolve_pending_approval(&mut thread, "r2");
        assert!(second.matched);
        assert_eq!(second.remaining, 0);
        assert!(thread["pendingApproval"].is_null());
        assert!(thread.get("pendingApprovals").is_none());
    }

    #[test]
    fn clear_all_drains_and_removes_pending_approvals_key() {
        let mut thread = json!({ "id": "t1", "pendingApproval": Value::Null });
        enqueue_pending_approval(&mut thread, json!({ "id": "r1" }));
        enqueue_pending_approval(&mut thread, json!({ "id": "r2" }));
        let drained = clear_all_pending_approvals(&mut thread);
        assert_eq!(drained.len(), 2);
        assert!(thread["pendingApproval"].is_null());
        assert!(thread.get("pendingApprovals").is_none());
        assert!(!has_pending_approvals(&thread));
    }
}
