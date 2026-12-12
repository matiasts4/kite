//! Host event dispatch abstraction decoupling core subsystems from Tauri's GUI `AppHandle`.
//!
//! When Kite runs with an active desktop WebView (`crate::get_app_handle().is_some()`), events
//! are forwarded to the Tauri emitter. When running headlessly (`kite-server`, `kite-core`, or
//! unit tests), GUI emissions are recorded in a lock-free diagnostic counter and return `false`
//! without panicking.

use std::sync::atomic::{AtomicU64, Ordering};

static HEADLESS_EMIT_COUNT: AtomicU64 = AtomicU64::new(0);

/// Returns `true` when no Tauri GUI `AppHandle` is registered in this process.
pub fn is_headless_runtime() -> bool {
    crate::get_app_handle().is_none()
}

/// Returns the total number of GUI events observed while running in headless mode.
pub fn headless_event_count() -> u64 {
    HEADLESS_EMIT_COUNT.load(Ordering::Relaxed)
}

/// Emits a GUI event if a Tauri `AppHandle` is active; otherwise increments the headless
/// diagnostic counter and returns `false` without panicking.
pub fn emit_gui_event<T: serde::Serialize>(event: &str, payload: &T) -> bool {
    if let Some(app) = crate::get_app_handle() {
        return tauri::Emitter::emit(app, event, payload).is_ok();
    }
    HEADLESS_EMIT_COUNT.fetch_add(1, Ordering::Relaxed);
    false
}

/// Publishes an event to the remote gateway event bus and forwards it to the GUI WebView
/// when an `AppHandle` is available.
pub fn emit_gui_and_remote_event<T: serde::Serialize>(
    gui_event: &str,
    remote_event: &str,
    payload: &T,
) -> bool {
    if let Ok(value) = serde_json::to_value(payload) {
        crate::remote::publish_remote_event(remote_event, value);
    }
    emit_gui_event(gui_event, payload)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Serialize;
    use serde_json::json;

    #[derive(Serialize)]
    struct NonClonePayload<'a> {
        kind: &'a str,
        count: u32,
    }

    #[test]
    fn headless_runtime_detected_without_app_handle() {
        assert!(is_headless_runtime());
    }

    #[test]
    fn emit_gui_event_returns_false_and_increments_counter_when_headless() {
        let before = headless_event_count();
        let delivered = emit_gui_event("kite:test-headless-event", &json!({ "ok": true }));
        let after = headless_event_count();

        assert!(!delivered);
        assert!(after > before);
    }

    #[test]
    fn emit_gui_event_accepts_non_clone_serialize_payloads() {
        let before = headless_event_count();
        let payload = NonClonePayload {
            kind: "diagnostic",
            count: 7,
        };
        let delivered = emit_gui_event("kite:test-non-clone", &payload);
        let after = headless_event_count();

        assert!(!delivered);
        assert!(after > before);
    }

    #[test]
    fn emit_gui_and_remote_event_does_not_panic_without_gateway_or_gui() {
        let before = headless_event_count();
        let delivered = emit_gui_and_remote_event(
            "kite:agent-campaigns-changed",
            "campaign.updated",
            &json!({ "campaignId": "camp-1" }),
        );
        let after = headless_event_count();

        assert!(!delivered);
        assert!(after > before);
    }
}
