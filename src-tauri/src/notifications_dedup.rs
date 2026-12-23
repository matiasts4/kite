//! Notification deduplication and in-place routine enrichment helpers.
//!
//! Keeps bell cards, chimes, and OS toasts to one record per logical event while preserving
//! distinct consecutive turns that carry distinct non-empty `runId` values.

use serde_json::{json, Value};

use super::{
    emit_notifications_updated, is_argos_primary_agent_id, notifications, now_ms, persist,
    record_notification_tier_ledger, resolve_notification_tier_with_cap,
    truncate_notifications_preserving_campaigns, NotificationTier,
    DEFAULT_NOW_PUSH_DAILY_CAP_PER_SOURCE,
};

pub(crate) const SETTLED_DEDUP_WINDOW_MS: i64 = 10_000;
pub(crate) const AUTOPILOT_DEDUP_WINDOW_MS: i64 = 60_000;

fn notif_str<'a>(val: &'a Value, ptr: &str) -> Option<&'a str> {
    val.pointer(ptr)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn enrich_notification_in_place(existing: &mut Value, incoming: &Value, prefer_incoming_copy: bool) {
    if let Some(title) = notif_str(incoming, "/title") {
        if prefer_incoming_copy || notif_str(existing, "/title").is_none() {
            existing["title"] = json!(title);
        }
    }
    if let Some(body) = notif_str(incoming, "/body") {
        if prefer_incoming_copy || notif_str(existing, "/body").is_none() {
            existing["body"] = json!(body);
        }
    }
    for key in ["actorName", "threadTitle", "workspaceId", "routineId"] {
        let ptr = format!("/{key}");
        if notif_str(existing, &ptr).is_none() {
            if let Some(v) = notif_str(incoming, &ptr) {
                existing[key] = json!(v);
            }
        }
    }
    if existing.get("isWaitingForInput").and_then(Value::as_bool) != Some(true)
        && incoming.get("isWaitingForInput").and_then(Value::as_bool) == Some(true)
    {
        existing["isWaitingForInput"] = json!(true);
        existing["isRead"] = json!(false);
    }
}

/// Inserts `notice` into `items` unless a matching notification already exists, in which case
/// the existing record is enriched in place keeping its original `id` (preventing duplicate
/// toasts/chimes). Returns `true` when a new record was inserted.
///
/// Deduplication rules:
/// 1. Exact match on non-empty `(runId, kind.kind, target.id)`.
/// 2. Same non-empty `(routineId, target.id)` for `settled` notices within `max(window, 60s)`.
/// 3. Burst match on `(target.id, "settled", outcome)` within `dedup_window_ms` when at least
///    one record has a null/empty `runId` (so distinct consecutive turns with distinct non-empty
///    `runId`s never collapse).
pub(crate) fn insert_or_dedup_notification(
    items: &mut Vec<Value>,
    notice: Value,
    dedup_window_ms: i64,
) -> bool {
    let incoming_id = notif_str(&notice, "/id");
    let incoming_run = notif_str(&notice, "/runId");
    let incoming_kind = notif_str(&notice, "/kind/kind");
    let incoming_request_kind = notif_str(&notice, "/kind/requestKind");
    let incoming_outcome = notif_str(&notice, "/kind/outcome");
    let incoming_target = notif_str(&notice, "/target/id");
    let incoming_routine = notif_str(&notice, "/routineId");
    let incoming_ts = notice.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);

    if let Some(existing) = items.iter_mut().find(|item| {
        let ex_id = notif_str(item, "/id");
        let ex_run = notif_str(item, "/runId");
        let ex_kind = notif_str(item, "/kind/kind");
        let ex_request_kind = notif_str(item, "/kind/requestKind");
        let ex_outcome = notif_str(item, "/kind/outcome");
        let ex_target = notif_str(item, "/target/id");
        let ex_routine = notif_str(item, "/routineId");
        let ex_ts = item.get("createdAtUnixMs").and_then(Value::as_i64).unwrap_or(0);

        if incoming_run.is_some()
            && incoming_run == ex_run
            && incoming_kind == ex_kind
            && incoming_target == ex_target
        {
            if incoming_kind == Some("needsInput") {
                return incoming_request_kind == ex_request_kind
                    && (incoming_id.is_none() || ex_id.is_none() || incoming_id == ex_id);
            }
            return true;
        }
        if incoming_kind == Some("settled")
            && ex_kind == Some("settled")
            && incoming_target.is_some()
            && incoming_target == ex_target
        {
            let age_ms = incoming_ts.saturating_sub(ex_ts).abs();
            if incoming_routine.is_some()
                && incoming_routine == ex_routine
                && age_ms <= dedup_window_ms.max(AUTOPILOT_DEDUP_WINDOW_MS)
            {
                return true;
            }
            if dedup_window_ms > 0
                && incoming_outcome == ex_outcome
                && age_ms <= dedup_window_ms
                && (incoming_run.is_none() || ex_run.is_none())
            {
                return true;
            }
        }
        false
    }) {
        enrich_notification_in_place(existing, &notice, incoming_run.is_none());
        return false;
    }

    items.insert(0, notice);
    truncate_notifications_preserving_campaigns(items, 100);
    true
}

/// Enriches an existing `settle_routine` bell record for `(routine_id, thread_id)` with
/// `notify_desktop` copy and tier routing metadata without inserting a second bell card or
/// firing a duplicate OS toast. Returns `true` when an existing record was enriched.
#[allow(clippy::too_many_arguments)]
pub(crate) fn enrich_existing_routine_notification(
    dedup_key: &str,
    agent_id: &str,
    agent_name: &str,
    routine_id: &str,
    thread_id: &str,
    event_kind: &str,
    title: &str,
    body_text: &str,
    requested_tier: NotificationTier,
) -> bool {
    let now = now_ms();
    let outcome = resolve_notification_tier_with_cap(
        agent_id,
        requested_tier,
        now,
        DEFAULT_NOW_PUSH_DAILY_CAP_PER_SOURCE,
    );
    let mut matched = false;
    {
        let Ok(mut items) = notifications().lock() else {
            return false;
        };
        if let Some(existing) = items.iter_mut().find(|item| {
            notif_str(item, "/routineId") == Some(routine_id)
                && notif_str(item, "/target/id") == Some(thread_id)
        }) {
            if !title.trim().is_empty() {
                existing["title"] = json!(title);
            }
            if !body_text.trim().is_empty() {
                existing["body"] = json!(body_text);
            }
            existing["tier"] = json!(outcome.effective_tier.as_str());
            existing["requestedTier"] = json!(outcome.requested_tier.as_str());
            existing["routedToArgos"] = json!(outcome.routed_to_argos);
            existing["downgradedReason"] = json!(outcome.downgraded_reason);
            matched = true;
        }
    }
    if !matched {
        return false;
    }

    let record_id = format!("agent_proactive_{event_kind}_{dedup_key}");
    record_notification_tier_ledger(json!({
        "id": record_id,
        "sourceAgentId": agent_id,
        "sourceAgentName": agent_name,
        "eventKind": event_kind,
        "title": title,
        "body": body_text,
        "waitingForInput": false,
        "requestedTier": outcome.requested_tier.as_str(),
        "effectiveTier": outcome.effective_tier.as_str(),
        "downgradedReason": outcome.downgraded_reason,
        "routedToArgos": outcome.routed_to_argos,
        "createdAtUnixMs": now,
    }));
    if !is_argos_primary_agent_id(agent_id) && (!cfg!(test) || crate::persist::stores_initialized())
    {
        let _ = crate::argos_brief::route_proactive_item_to_argos(
            crate::argos_brief::RouteProactiveItemInput {
                source_agent_id: agent_id.to_string(),
                source_agent_name: Some(agent_name.to_string()),
                kind: event_kind.to_string(),
                dedup_key: Some(dedup_key.to_string()),
                title: title.to_string(),
                body: body_text.to_string(),
                tier: outcome.effective_tier.as_str().to_string(),
                linked_thread_id: Some(thread_id.to_string()),
                linked_item_id: None,
            },
        );
    }
    persist();
    emit_notifications_updated();
    true
}

#[cfg(test)]
mod tests {
    use serde_json::{json, Value};
    use uuid::Uuid;

    use crate::notifications::notifications_report_attention_direct;
    use crate::persist::{agents, notifications, routines, threads};

    #[test]
    fn test_notify_desktop_enriches_existing_settle_routine_for_argos_and_failed() {
        let suffix = Uuid::new_v4().simple().to_string();
        let argos_id = crate::persist::ARGOS_PRIMARY_AGENT_ID.to_string();
        let failed_agent_id = format!("agent-fail-{suffix}");
        let argos_thread_id = Uuid::new_v4().to_string();
        let failed_thread_id = Uuid::new_v4().to_string();
        let argos_routine_id = Uuid::new_v4().to_string();
        let failed_routine_id = Uuid::new_v4().to_string();
        let argos_run_id = Uuid::new_v4().to_string();
        let failed_run_id = Uuid::new_v4().to_string();

        struct Cleanup {
            threads: Vec<String>,
            routines: Vec<String>,
            agent_id: String,
        }
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if let Ok(mut list) = notifications().lock() {
                    list.retain(|n| {
                        let rid = n.get("routineId").and_then(Value::as_str);
                        let id = n.get("id").and_then(Value::as_str).unwrap_or("");
                        let tid = n.pointer("/target/id").and_then(Value::as_str);
                        !rid.is_some_and(|r| self.routines.iter().any(|x| x == r))
                            && !tid.is_some_and(|t| self.threads.iter().any(|x| x == t))
                            && !self.routines.iter().any(|r| id.contains(r))
                    });
                }
                if let Ok(mut list) = threads().lock() {
                    list.retain(|t| {
                        let id = t.get("id").and_then(Value::as_str);
                        !id.is_some_and(|x| self.threads.iter().any(|y| y == x))
                    });
                }
                if let Ok(mut list) = routines().lock() {
                    list.retain(|r| {
                        let id = r.get("id").and_then(Value::as_str);
                        !id.is_some_and(|x| self.routines.iter().any(|y| y == x))
                    });
                }
                if let Ok(mut list) = agents().lock() {
                    list.retain(|a| a.id != self.agent_id);
                }
            }
        }
        let _cleanup = Cleanup {
            threads: vec![argos_thread_id.clone(), failed_thread_id.clone()],
            routines: vec![argos_routine_id.clone(), failed_routine_id.clone()],
            agent_id: failed_agent_id.clone(),
        };

        {
            let mut list = agents().lock().unwrap();
            list.push(crate::persist::AgentProfile {
                id: failed_agent_id.clone(),
                name: "Audit Agent".into(),
                engine: "claude".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: None,
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
        }
        {
            let mut list = threads().lock().unwrap();
            let mut t1 = crate::chat::threads::blank_thread(
                &argos_thread_id,
                None,
                "Argos Routine Thread",
                "antigravity",
                None,
            );
            t1["profileId"] = json!(argos_id);
            list.push(t1);
            let mut t2 = crate::chat::threads::blank_thread(
                &failed_thread_id,
                None,
                "Failed Routine Thread",
                "antigravity",
                None,
            );
            t2["profileId"] = json!(failed_agent_id);
            list.push(t2);
        }
        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": argos_routine_id,
                "name": "Argos Daily Digest",
                "agentId": argos_id,
            }));
            list.push(json!({
                "id": failed_routine_id,
                "name": "Nightly Build Check",
                "agentId": failed_agent_id,
            }));
        }

        crate::chat::runtime::settle_routine(
            &argos_run_id,
            &argos_thread_id,
            &argos_routine_id,
            Some(&argos_id),
            true,
            false,
        );
        crate::routines::dispatch_output_actions(
            &argos_id,
            &argos_routine_id,
            &json!({
                "id": argos_routine_id,
                "name": "Argos Daily Digest",
                "outputActions": ["notify_desktop"],
            }),
            Some(&argos_thread_id),
            "Digest ready.",
            false,
            0,
        );

        crate::chat::runtime::settle_routine(
            &failed_run_id,
            &failed_thread_id,
            &failed_routine_id,
            Some(&failed_agent_id),
            false,
            false,
        );
        crate::routines::dispatch_output_actions(
            &failed_agent_id,
            &failed_routine_id,
            &json!({
                "id": failed_routine_id,
                "name": "Nightly Build Check",
                "outputActions": ["notify_desktop"],
            }),
            Some(&failed_thread_id),
            "Tests failed in CI.",
            true,
            0,
        );

        let (argos_len, argos_body, failed_len, failed_body) = {
            let items = notifications().lock().unwrap();
            let argos_matches: Vec<&Value> = items
                .iter()
                .filter(|n| {
                    n.get("routineId").and_then(Value::as_str) == Some(argos_routine_id.as_str())
                        || n.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| id.contains(&argos_routine_id))
                        || n.pointer("/target/id").and_then(Value::as_str)
                            == Some(argos_thread_id.as_str())
                })
                .collect();
            let failed_matches: Vec<&Value> = items
                .iter()
                .filter(|n| {
                    n.get("routineId").and_then(Value::as_str) == Some(failed_routine_id.as_str())
                        || n.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| id.contains(&failed_routine_id))
                        || n.pointer("/target/id").and_then(Value::as_str)
                            == Some(failed_thread_id.as_str())
                })
                .collect();
            (
                argos_matches.len(),
                argos_matches
                    .first()
                    .and_then(|v| v.get("body").and_then(Value::as_str))
                    .map(str::to_string),
                failed_matches.len(),
                failed_matches
                    .first()
                    .and_then(|v| v.get("body").and_then(Value::as_str))
                    .map(str::to_string),
            )
        };
        assert_eq!(argos_len, 1);
        assert_eq!(argos_body.as_deref(), Some("Digest ready."));
        assert_eq!(failed_len, 1);
        assert_eq!(failed_body.as_deref(), Some("Tests failed in CI."));
    }

    #[test]
    fn test_attention_and_settle_turn_dedup_rules() {
        let suffix = Uuid::new_v4().simple().to_string();
        let tid_burst = format!("dedup-burst-{suffix}");
        let tid_turns = format!("dedup-turns-{suffix}");

        struct Cleanup(Vec<String>);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if let Ok(mut list) = notifications().lock() {
                    list.retain(|n| {
                        let tid = n.pointer("/target/id").and_then(Value::as_str);
                        !tid.is_some_and(|x| self.0.iter().any(|y| y == x))
                    });
                }
            }
        }
        let _cleanup = Cleanup(vec![tid_burst.clone(), tid_turns.clone()]);

        notifications_report_attention_direct(Some(json!({
            "payload": {
                "source": "agentChat",
                "kind": "settled",
                "title": "Done",
                "body": "First body",
                "threadId": tid_burst,
            }
        })));
        notifications_report_attention_direct(Some(json!({
            "payload": {
                "source": "agentChat",
                "kind": "settled",
                "title": "Done",
                "body": "Enriched body",
                "threadId": tid_burst,
            }
        })));
        let burst_count = notifications()
            .lock()
            .unwrap()
            .iter()
            .filter(|n| n.pointer("/target/id").and_then(Value::as_str) == Some(tid_burst.as_str()))
            .count();
        assert_eq!(burst_count, 1);

        crate::chat::runtime::settle_turn_notification("run-a", &tid_turns, None, true, false);
        crate::chat::runtime::settle_turn_notification("run-a", &tid_turns, None, true, false);
        crate::chat::runtime::settle_turn_notification("run-b", &tid_turns, None, true, false);
        let turn_count = notifications()
            .lock()
            .unwrap()
            .iter()
            .filter(|n| n.pointer("/target/id").and_then(Value::as_str) == Some(tid_turns.as_str()))
            .count();
        assert_eq!(turn_count, 2);
    }

    #[test]
    fn test_report_attention_direct_stores_terminal_actor_and_module() {
        let suffix = Uuid::new_v4().simple().to_string();
        let session_id = format!("term-sess-{suffix}");
        let ws_id = format!("ws-term-{suffix}");

        struct Cleanup(String);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                if let Ok(mut list) = notifications().lock() {
                    list.retain(|n| n.pointer("/target/id").and_then(Value::as_str) != Some(&self.0));
                }
            }
        }
        let _cleanup = Cleanup(session_id.clone());

        let snap = notifications_report_attention_direct(Some(json!({
            "payload": {
                "source": "terminal",
                "kind": "settled",
                "title": "Orion · Codex finished",
                "body": "Cargo tests passed.",
                "actorName": "Orion · Codex",
                "sessionId": session_id,
                "workspaceId": ws_id,
            }
        })));
        let rec = snap["records"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["target"]["id"] == session_id)
            .expect("terminal attention notification");
        assert_eq!(rec["target"]["source"], "terminal");
        assert_eq!(rec["actorName"], "Orion · Codex");
        assert_eq!(rec["module"], "code");
        assert_eq!(rec["workspaceId"], ws_id);
        assert_eq!(rec["kind"]["kind"], "settled");
        assert_eq!(rec["kind"]["outcome"], "completed");
    }

    #[test]
    fn test_distinct_tool_approval_notifications_in_same_run_do_not_collapse() {
        let mut items: Vec<Value> = Vec::new();
        let n1 = json!({
            "id": "138",
            "runId": "run-parallel-1",
            "target": { "source": "codeThread", "id": "thread-1" },
            "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
            "resolution": Value::Null,
            "createdAtUnixMs": 1_000,
            "isRead": false,
            "isWaitingForInput": true
        });
        let n2 = json!({
            "id": "139",
            "runId": "run-parallel-1",
            "target": { "source": "codeThread", "id": "thread-1" },
            "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
            "resolution": Value::Null,
            "createdAtUnixMs": 1_005,
            "isRead": false,
            "isWaitingForInput": true
        });
        let n1_dup = json!({
            "id": "138",
            "runId": "run-parallel-1",
            "target": { "source": "codeThread", "id": "thread-1" },
            "kind": { "kind": "needsInput", "requestKind": "toolApproval" },
            "title": "Updated copy",
            "resolution": Value::Null,
            "createdAtUnixMs": 1_010,
            "isRead": false,
            "isWaitingForInput": true
        });

        assert!(super::insert_or_dedup_notification(&mut items, n1, super::SETTLED_DEDUP_WINDOW_MS));
        assert!(
            super::insert_or_dedup_notification(&mut items, n2, super::SETTLED_DEDUP_WINDOW_MS),
            "distinct toolApproval request_id in the same runId must insert its own record"
        );
        assert_eq!(items.len(), 2);
        assert!(items.iter().any(|n| n["id"] == "138"));
        assert!(items.iter().any(|n| n["id"] == "139"));

        assert!(
            !super::insert_or_dedup_notification(&mut items, n1_dup, super::SETTLED_DEDUP_WINDOW_MS),
            "identical request_id must still deduplicate in place"
        );
        assert_eq!(items.len(), 2);
    }
}
