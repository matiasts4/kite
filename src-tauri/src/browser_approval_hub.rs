//! Centralized browser permission & notification hub bridging `kite-browser-core`
//! approvals to the live Tauri desktop shell, Notification Center, and optional OS alerts.

use std::collections::{HashMap, HashSet};
use std::sync::{Mutex, OnceLock};

use serde_json::{json, Value};
use tauri::{Emitter, Manager};

use crate::browser_policy::{
    ApprovalKind, ApprovalResolution, BrowserActuationPolicy, PendingBrowserApproval,
};

#[derive(Default)]
struct ApprovalNotificationState {
    record_ids: HashMap<String, String>,
    resolved_ids: HashSet<String>,
}

fn approval_notification_state() -> &'static Mutex<ApprovalNotificationState> {
    static STATE: OnceLock<Mutex<ApprovalNotificationState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(ApprovalNotificationState::default()))
}

#[cfg(test)]
#[derive(Debug, Clone, PartialEq)]
pub struct RecordedApprovalEvent {
    pub event: String,
    pub payload: Value,
}

#[cfg(test)]
fn test_event_log() -> &'static Mutex<Vec<RecordedApprovalEvent>> {
    static LOG: OnceLock<Mutex<Vec<RecordedApprovalEvent>>> = OnceLock::new();
    LOG.get_or_init(|| Mutex::new(Vec::new()))
}

#[cfg(test)]
pub fn take_recorded_approval_events_for_tests() -> Vec<RecordedApprovalEvent> {
    test_event_log()
        .lock()
        .map(|mut guard| std::mem::take(&mut *guard))
        .unwrap_or_default()
}

#[cfg(test)]
fn record_event_for_tests(event: &str, payload: &Value) {
    if let Ok(mut guard) = test_event_log().lock() {
        guard.push(RecordedApprovalEvent {
            event: event.to_string(),
            payload: payload.clone(),
        });
    }
}

/// Resolves the live desktop `AppHandle` even when a browser action originates from a
/// non-GUI / daemon MCP context (`app == None`) while the desktop window is running.
pub fn resolve_gui_app_handle(app: Option<&tauri::AppHandle>) -> Option<tauri::AppHandle> {
    app.cloned()
        .or_else(crate::browser::cached_app_handle)
        .or_else(|| crate::get_app_handle().cloned())
}

fn approval_kind_label(kind: ApprovalKind) -> &'static str {
    match kind {
        ApprovalKind::Navigation => "domain access",
        ApprovalKind::JsEval => "script execution",
        ApprovalKind::Download => "file download",
    }
}

/// Builds the canonical `"browser:approval-resolved"` event payload.
///
/// Always populates top-level `id`, `approvalId`, `decision`, and `timedOut` so every
/// frontend listener (both `GlobalBrowserApprovalHost` and `BrowserApprovalBanner`)
/// dismisses resolved, cancelled, or timed-out banners reliably.
pub fn build_approval_resolved_payload(
    approval_id: &str,
    decision: Option<ApprovalResolution>,
    timed_out: bool,
    approval: Option<&PendingBrowserApproval>,
    policy: Option<&BrowserActuationPolicy>,
) -> Value {
    let decision_val = match decision {
        Some(res) => json!(res),
        None if timed_out => json!("timeout"),
        None => json!("cancelled"),
    };
    let mut payload = json!({
        "ok": true,
        "id": approval_id,
        "approvalId": approval_id,
        "decision": decision_val,
        "timedOut": timed_out,
    });
    if let Some(obj) = payload.as_object_mut() {
        if let Some(meta) = approval {
            obj.insert("approval".to_string(), json!(meta));
        }
        if let Some(pol) = policy {
            obj.insert("policy".to_string(), json!(pol));
        }
    }
    payload
}

/// Emits `"browser:approval-requested"` to the desktop shell, records an actionable
/// `needsInput` entry in Kite's Notification Center, and sends an optional OS notification
/// when the main desktop window is unfocused.
pub fn emit_approval_requested(
    app: Option<&tauri::AppHandle>,
    meta: &PendingBrowserApproval,
) {
    let payload = json!(meta);
    #[cfg(test)]
    record_event_for_tests("browser:approval-requested", &payload);

    let effective_app = resolve_gui_app_handle(app);
    let mut main_window_unfocused = false;
    if let Some(ref handle) = effective_app {
        let _ = handle.emit("browser:approval-requested", meta);
        if let Some(window) = handle.get_webview_window("main") {
            main_window_unfocused = !window.is_focused().unwrap_or(true);
        }
    }

    // Record inside Kite's Notification Center (non-blocking) when running live so the
    // StatusBar Notification Bell badge lights up even when BrowserView is closed/hidden.
    if effective_app.is_some() {
        let target = if meta.rule_hint.trim().is_empty() {
            meta.url.clone()
        } else {
            meta.rule_hint.clone()
        };
        let title = format!(
            "Browser {} approval: {}",
            approval_kind_label(meta.kind),
            target
        );
        let body = meta.reason.clone();
        let thread_id = meta.thread_id.clone();
        let approval_id = meta.id.clone();
        let send_os = main_window_unfocused;

        std::thread::spawn(move || {
            // Skip posting if the user already resolved this approval before the background thread ran.
            if approval_notification_state()
                .lock()
                .ok()
                .is_some_and(|st| st.resolved_ids.contains(&approval_id))
            {
                return;
            }
            let snap = crate::notifications::notifications_report_attention_direct(Some(json!({
                "payload": {
                    "kind": "needs_input",
                    "source": "codeThread",
                    "threadId": thread_id,
                    "sessionId": approval_id,
                    "title": title,
                    "body": body,
                }
            })));
            let matched_rec_id = snap
                .get("items")
                .and_then(Value::as_array)
                .and_then(|items| {
                    items
                        .iter()
                        .find(|item| {
                            item.get("sessionId").and_then(Value::as_str)
                                == Some(approval_id.as_str())
                        })
                        .and_then(|item| item.get("id").and_then(Value::as_str))
                        .map(str::to_string)
                });
            if let Some(rec_id) = matched_rec_id {
                let already_resolved = approval_notification_state()
                    .lock()
                    .ok()
                    .map(|mut st| {
                        if st.resolved_ids.remove(&approval_id) {
                            true
                        } else {
                            st.record_ids.insert(approval_id.clone(), rec_id.clone());
                            false
                        }
                    })
                    .unwrap_or(false);
                if already_resolved {
                    let _ = crate::notifications::notifications_mark_read_direct(Some(json!({
                        "recordId": rec_id
                    })));
                    let _ = crate::notifications::notifications_mark_reviewed_direct(Some(json!([
                        rec_id
                    ])));
                    return;
                }
            }
            if send_os {
                let _ = crate::notifications::notifications_send_os_direct(Some(json!({
                    "title": title,
                    "body": body,
                })));
            }
        });
    }
}

/// Broadcasts `"browser:approval-resolved"` to all shell listeners and returns the payload.
pub fn emit_approval_resolved(
    app: Option<&tauri::AppHandle>,
    approval_id: &str,
    decision: Option<ApprovalResolution>,
    timed_out: bool,
    approval: Option<&PendingBrowserApproval>,
    policy: Option<&BrowserActuationPolicy>,
) -> Value {
    let payload = build_approval_resolved_payload(approval_id, decision, timed_out, approval, policy);
    #[cfg(test)]
    record_event_for_tests("browser:approval-resolved", &payload);

    if let Some(handle) = resolve_gui_app_handle(app) {
        let _ = handle.emit("browser:approval-resolved", payload.clone());
        let record_id = approval_notification_state()
            .lock()
            .ok()
            .and_then(|mut st| {
                let existing = st.record_ids.remove(approval_id);
                if existing.is_none() {
                    if st.resolved_ids.len() > 128 {
                        st.resolved_ids.clear();
                    }
                    st.resolved_ids.insert(approval_id.to_string());
                }
                existing
            });
        if let Some(rec_id) = record_id {
            std::thread::spawn(move || {
                let _ = crate::notifications::notifications_mark_read_direct(Some(json!({
                    "recordId": rec_id
                })));
                let _ = crate::notifications::notifications_mark_reviewed_direct(Some(json!([rec_id])));
            });
        }
    }
    payload
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::browser_policy::{
        cancel_pending_approval_if_orphaned, enqueue_approval_coalesced,
    };

    #[test]
    fn resolved_payload_exposes_top_level_approval_id_and_timeout_flag() {
        let meta = PendingBrowserApproval {
            id: "bapr-test-1".to_string(),
            kind: ApprovalKind::Navigation,
            url: "https://example.com/".to_string(),
            rule_hint: "example.com".to_string(),
            reason: "Needs approval".to_string(),
            surface_id: Some("tab-1".to_string()),
            thread_id: Some("thread-1".to_string()),
            created_at_ms: 1234,
        };

        let resolved = build_approval_resolved_payload(
            &meta.id,
            Some(ApprovalResolution::AllowDomain),
            false,
            Some(&meta),
            None,
        );
        assert_eq!(resolved["id"], "bapr-test-1");
        assert_eq!(resolved["approvalId"], "bapr-test-1");
        assert_eq!(resolved["decision"], "allow_domain");
        assert_eq!(resolved["timedOut"], false);
        assert_eq!(resolved["approval"]["ruleHint"], "example.com");

        let timed_out =
            build_approval_resolved_payload(&meta.id, None, true, Some(&meta), None);
        assert_eq!(timed_out["id"], "bapr-test-1");
        assert_eq!(timed_out["approvalId"], "bapr-test-1");
        assert_eq!(timed_out["decision"], "timeout");
        assert_eq!(timed_out["timedOut"], true);
    }

    #[test]
    fn emit_helpers_broadcast_requested_and_timeout_resolved_events() {
        let _ = take_recorded_approval_events_for_tests();

        let (meta, rx, created) = enqueue_approval_coalesced(
            ApprovalKind::Navigation,
            "https://timeout-hub.example.com/",
            "timeout-hub.example.com",
            "Approval needed",
            Some("tab-9"),
            Some("thread-9"),
        );
        assert!(created);
        emit_approval_requested(None, &meta);
        drop(rx);

        let removed = cancel_pending_approval_if_orphaned(&meta.id).expect("orphaned removed");
        emit_approval_resolved(None, &removed.id, None, true, Some(&removed), None);

        let events = take_recorded_approval_events_for_tests();
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].event, "browser:approval-requested");
        assert_eq!(events[0].payload["id"], meta.id);
        assert_eq!(events[1].event, "browser:approval-resolved");
        assert_eq!(events[1].payload["approvalId"], meta.id);
        assert_eq!(events[1].payload["timedOut"], true);
    }
}
