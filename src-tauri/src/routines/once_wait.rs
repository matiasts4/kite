use serde_json::{json, Value};

use super::types::{invalid, RoutineResult, MS_PER_DAY};
use super::records::is_routine;
use crate::persist::routines;

/// Default expiry window (7 days) for `once: true` wait routines created without an explicit deadline.
pub const ONCE_WAIT_DEFAULT_EXPIRY_MS: i64 = 7 * MS_PER_DAY;

/// Maximum allowed deadline horizon (360 days from creation) for one-shot wait routines.
pub const ONCE_WAIT_MAX_DEADLINE_MS: i64 = 360 * MS_PER_DAY;

/// Returns `true` when the routine record is configured as a one-shot wait (`"once": true`).
pub fn is_once_wait_routine(record: &Value) -> bool {
    record.get("once").and_then(Value::as_bool) == Some(true)
}

/// Evaluates whether a one-shot wait routine has expired at `now_unix_ms`.
///
/// Returns:
/// - `Some("deadline")` when `deadlineUnixMs` is present and `now_unix_ms >= deadlineUnixMs`.
/// - `Some("expired")` when `once: true` without `deadlineUnixMs` and `now_unix_ms >= createdAtUnixMs + 7 days`.
/// - `None` otherwise.
pub fn evaluate_once_wait_expiry(record: &Value, now_unix_ms: i64) -> Option<&'static str> {
    if let Some(deadline) = record.get("deadlineUnixMs").and_then(Value::as_i64) {
        if now_unix_ms >= deadline {
            return Some("deadline");
        }
        return None;
    }
    if is_once_wait_routine(record) {
        if let Some(created_at) = record.get("createdAtUnixMs").and_then(Value::as_i64) {
            if created_at > 0
                && now_unix_ms >= created_at.saturating_add(ONCE_WAIT_DEFAULT_EXPIRY_MS)
            {
                return Some("expired");
            }
        }
    }
    None
}

/// Returns `true` when at least one enabled `once: true` routine is actively waiting on `item_id`.
pub fn active_once_wait_for_item(item_id: &str) -> bool {
    let needle = item_id.trim();
    if needle.is_empty() {
        return false;
    }
    let Ok(list) = routines().lock() else {
        return false;
    };
    list.iter().any(|record| {
        record.get("enabled").and_then(Value::as_bool) == Some(true)
            && is_once_wait_routine(record)
            && record
                .get("linkedWorkItemId")
                .and_then(Value::as_str)
                .map(str::trim)
                == Some(needle)
    })
}

pub(super) fn validate_once_flag(value: Option<&Value>) -> RoutineResult<bool> {
    match value {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(flag)) => Ok(*flag),
        Some(_) => Err(invalid("Routine once must be a boolean.")),
    }
}

pub(super) fn validate_linked_work_item_id(
    value: Option<&Value>,
) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > 256 || trimmed.chars().any(|c| c.is_control()) {
                return Err(invalid("Routine linkedWorkItemId is invalid."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine linkedWorkItemId must be a string or null.")),
    }
}

pub(super) fn validate_once_wait_deadline(
    _once: bool,
    deadline_unix_ms: Option<i64>,
    created_at_unix_ms: i64,
) -> RoutineResult<Option<i64>> {
    if let Some(deadline) = deadline_unix_ms {
        let max_allowed = created_at_unix_ms.saturating_add(ONCE_WAIT_MAX_DEADLINE_MS);
        if deadline > max_allowed {
            return Err(invalid(
                "Routine deadlineUnixMs cannot exceed 360 days from creation.",
            ));
        }
    }
    Ok(deadline_unix_ms)
}

/// Marks a `once: true` routine disabled with `onceCompletedReason` and returns
/// `(agent_id, linked_work_item_id)` if the linked work item should be notified.
pub(super) fn complete_once_wait_in_record(
    record: &mut Value,
    reason: &str,
) -> Option<(String, String)> {
    record["enabled"] = json!(false);
    record["nextRunAtUnixMs"] = Value::Null;
    record["onceCompletedReason"] = json!(reason);

    let agent_id = record
        .get("agentId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    let item_id = record
        .get("linkedWorkItemId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    Some((agent_id, item_id))
}

/// Completes a matching enabled `once: true` routine in the list.
/// Returns `(mutated, maybe_linked_work_item_id)`.
pub(super) fn complete_once_wait_in_list(
    list: &mut [Value],
    agent_id: &str,
    routine_id: &str,
    reason: &str,
) -> (bool, Option<String>) {
    let Some(record) = list
        .iter_mut()
        .find(|item| is_routine(item, agent_id, routine_id))
    else {
        return (false, None);
    };
    if !is_once_wait_routine(record) || record.get("enabled").and_then(Value::as_bool) != Some(true)
    {
        return (false, None);
    }
    let linked = complete_once_wait_in_record(record, reason).map(|(_, item_id)| item_id);
    (true, linked)
}

pub(super) fn notify_wait_ended_for_item(
    agent_id: &str,
    item_id: &str,
    reason: &str,
    now_unix_ms: i64,
) {
    let _ = crate::agent_items::record_wait_ended_on_item_at(
        &crate::agent_mind::agents_root(),
        agent_id,
        item_id,
        reason,
        None,
        now_unix_ms,
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_once_wait_routine_matches_once_boolean_only() {
        assert!(is_once_wait_routine(&json!({ "once": true })));
        assert!(!is_once_wait_routine(&json!({ "once": false })));
        assert!(!is_once_wait_routine(&json!({ "once": "true" })));
        assert!(!is_once_wait_routine(&json!({ "oneShot": true })));
        assert!(!is_once_wait_routine(&json!({})));
    }

    #[test]
    fn evaluate_once_wait_expiry_handles_deadline_and_default_seven_days() {
        let base = 1_700_000_000_000i64;
        let with_deadline = json!({
            "once": true,
            "createdAtUnixMs": base,
            "deadlineUnixMs": base + 60_000,
        });
        assert_eq!(evaluate_once_wait_expiry(&with_deadline, base + 59_999), None);
        assert_eq!(
            evaluate_once_wait_expiry(&with_deadline, base + 60_000),
            Some("deadline")
        );

        let without_deadline = json!({
            "once": true,
            "createdAtUnixMs": base,
            "deadlineUnixMs": null,
        });
        assert_eq!(
            evaluate_once_wait_expiry(&without_deadline, base + ONCE_WAIT_DEFAULT_EXPIRY_MS - 1),
            None
        );
        assert_eq!(
            evaluate_once_wait_expiry(&without_deadline, base + ONCE_WAIT_DEFAULT_EXPIRY_MS),
            Some("expired")
        );

        let regular = json!({
            "once": false,
            "createdAtUnixMs": base,
            "deadlineUnixMs": null,
        });
        assert_eq!(
            evaluate_once_wait_expiry(&regular, base + ONCE_WAIT_DEFAULT_EXPIRY_MS + 1000),
            None
        );
    }

    #[test]
    fn validate_once_wait_deadline_enforces_360_day_cap() {
        let now = 1_700_000_000_000i64;
        assert!(
            validate_once_wait_deadline(true, Some(now + ONCE_WAIT_MAX_DEADLINE_MS), now).is_ok()
        );
        assert!(
            validate_once_wait_deadline(true, Some(now + ONCE_WAIT_MAX_DEADLINE_MS + 1), now)
                .is_err()
        );
        assert!(validate_once_wait_deadline(true, None, now).is_ok());
    }

    #[test]
    fn complete_once_wait_in_list_disables_and_returns_linked_item() {
        let mut list = vec![json!({
            "id": "r1",
            "agentId": "a1",
            "enabled": true,
            "once": true,
            "linkedWorkItemId": "item-42",
            "nextRunAtUnixMs": 12345,
        })];
        let (mutated, linked) = complete_once_wait_in_list(&mut list, "a1", "r1", "event");
        assert!(mutated);
        assert_eq!(linked.as_deref(), Some("item-42"));
        assert_eq!(list[0]["enabled"], json!(false));
        assert_eq!(list[0]["onceCompletedReason"], json!("event"));
        assert!(list[0]["nextRunAtUnixMs"].is_null());

        // Calling again on an already disabled once routine is a no-op.
        let (mutated2, linked2) = complete_once_wait_in_list(&mut list, "a1", "r1", "event");
        assert!(!mutated2);
        assert_eq!(linked2, None);
    }

    #[test]
    fn active_once_wait_for_item_reflects_enabled_matching_routines() {
        let item_id = format!("test-item-{}", uuid::Uuid::new_v4());
        assert!(!active_once_wait_for_item(&item_id));
        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": uuid::Uuid::new_v4().to_string(),
                "agentId": uuid::Uuid::new_v4().to_string(),
                "enabled": true,
                "once": true,
                "linkedWorkItemId": item_id,
            }));
        }
        assert!(active_once_wait_for_item(&item_id));
        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("linkedWorkItemId").and_then(Value::as_str) != Some(item_id.as_str()));
        }
        assert!(!active_once_wait_for_item(&item_id));
    }
}
