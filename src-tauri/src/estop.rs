use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const GLOBAL_ESTOP_KEY: &str = "global_estop";
const ESTOP_CHANGED_EVENT: &str = "kite:estop-changed";

static ESTOP_ACTIVE: AtomicBool = AtomicBool::new(false);
static ESTOP_HYDRATED: AtomicBool = AtomicBool::new(false);
static ESTOP_STATUS: OnceLock<Mutex<EstopStatus>> = OnceLock::new();

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EstopStatus {
    pub active: bool,
    pub reason: Option<String>,
    pub activated_at_unix_ms: Option<i64>,
    pub activated_by: Option<String>,
}

fn estop_status_lock() -> &'static Mutex<EstopStatus> {
    ESTOP_STATUS.get_or_init(|| Mutex::new(EstopStatus::default()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clean_optional_text(value: Option<String>) -> Option<String> {
    value
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn emit_estop_changed(status: &EstopStatus) {
    let _ = crate::host_events::emit_gui_and_remote_event(
        ESTOP_CHANGED_EVENT,
        "estop_changed",
        status,
    );
}

fn parse_persisted_estop(raw: &str) -> EstopStatus {
    if let Ok(mut parsed) = serde_json::from_str::<EstopStatus>(raw) {
        parsed.reason = clean_optional_text(parsed.reason);
        parsed.activated_by = clean_optional_text(parsed.activated_by);
        if !parsed.active {
            parsed.reason = None;
            parsed.activated_at_unix_ms = None;
            parsed.activated_by = None;
        }
        return parsed;
    }
    let trimmed = raw.trim();
    if trimmed.eq_ignore_ascii_case("true") || trimmed == "1" {
        return EstopStatus {
            active: true,
            reason: None,
            activated_at_unix_ms: None,
            activated_by: None,
        };
    }
    EstopStatus::default()
}

pub fn hydrate_estop_from_store() {
    if !crate::persist::stores_initialized() {
        return;
    }
    let loaded = crate::persist::app_state_get(GLOBAL_ESTOP_KEY)
        .map(|raw| parse_persisted_estop(&raw))
        .unwrap_or_default();

    let mut guard = estop_status_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    *guard = loaded.clone();
    ESTOP_ACTIVE.store(loaded.active, Ordering::SeqCst);
    ESTOP_HYDRATED.store(true, Ordering::SeqCst);
}

fn ensure_hydrated_if_store_ready() {
    if !ESTOP_HYDRATED.load(Ordering::Acquire) && crate::persist::stores_initialized() {
        hydrate_estop_from_store();
    }
}

pub fn is_estop_active() -> bool {
    ensure_hydrated_if_store_ready();
    ESTOP_ACTIVE.load(Ordering::SeqCst)
}

pub fn get_estop_status_snapshot() -> EstopStatus {
    ensure_hydrated_if_store_ready();
    estop_status_lock()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

pub fn activate_estop_inner(reason: Option<String>, activated_by: Option<String>) -> EstopStatus {
    let next = EstopStatus {
        active: true,
        reason: clean_optional_text(reason),
        activated_at_unix_ms: Some(now_unix_ms()),
        activated_by: clean_optional_text(activated_by),
    };
    {
        let mut guard = estop_status_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = next.clone();
        ESTOP_ACTIVE.store(true, Ordering::SeqCst);
        ESTOP_HYDRATED.store(true, Ordering::SeqCst);
        if crate::persist::stores_initialized() {
            if let Ok(serialized) = serde_json::to_string(&next) {
                crate::persist::app_state_set(GLOBAL_ESTOP_KEY, &serialized);
            }
        }
    }
    emit_estop_changed(&next);
    crate::remote::terminal::kill_all_remote_terminals("estop_activated");
    crate::remote::client::notify_desktop_estop_activated(
        next.reason.clone(),
        next.activated_by.clone(),
    );
    next
}

pub fn resume_estop_inner() -> EstopStatus {
    let next = EstopStatus {
        active: false,
        reason: None,
        activated_at_unix_ms: None,
        activated_by: None,
    };
    {
        let mut guard = estop_status_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        *guard = next.clone();
        ESTOP_ACTIVE.store(false, Ordering::SeqCst);
        ESTOP_HYDRATED.store(true, Ordering::SeqCst);
        if crate::persist::stores_initialized() {
            if let Ok(serialized) = serde_json::to_string(&next) {
                crate::persist::app_state_set(GLOBAL_ESTOP_KEY, &serialized);
            }
        }
    }
    emit_estop_changed(&next);
    next
}

pub(crate) fn get_estop_status_sync() -> Value {
    let snap = get_estop_status_snapshot();
    serde_json::to_value(&snap).unwrap_or_else(|_| json!({ "active": snap.active }))
}

#[tauri::command]
pub async fn get_estop_status() -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(get_estop_status_sync)
        .await
        .map_err(|e| format!("task join error: {e}"))
}

#[tauri::command]
pub fn activate_estop(request: Option<Value>) -> Value {
    let body = crate::persist::body(&request);
    let reason = body
        .and_then(|b| b.get("reason"))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let activated_by = body
        .and_then(|b| b.get("activatedBy").or_else(|| b.get("activated_by")))
        .and_then(Value::as_str)
        .map(ToString::to_string);
    let snap = activate_estop_inner(reason, activated_by);
    serde_json::to_value(&snap).unwrap_or_else(|_| json!({ "active": snap.active }))
}

#[tauri::command]
pub fn resume_estop() -> Value {
    let snap = resume_estop_inner();
    serde_json::to_value(&snap).unwrap_or_else(|_| json!({ "active": snap.active }))
}

#[cfg(test)]
pub(crate) fn estop_test_lock() -> &'static Mutex<()> {
    static TEST_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    TEST_LOCK.get_or_init(|| Mutex::new(()))
}

#[cfg(test)]
pub(crate) struct EstopTestGuard {
    _lock: std::sync::MutexGuard<'static, ()>,
    prev_status: EstopStatus,
    prev_active: bool,
    prev_hydrated: bool,
    prev_persisted: Option<String>,
}

#[cfg(test)]
impl EstopTestGuard {
    pub(crate) fn acquire() -> Self {
        let lock = estop_test_lock().lock().unwrap_or_else(|e| e.into_inner());
        let prev_active = ESTOP_ACTIVE.load(Ordering::SeqCst);
        let prev_hydrated = ESTOP_HYDRATED.load(Ordering::SeqCst);
        let prev_status = estop_status_lock()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let prev_persisted = if crate::persist::stores_initialized() {
            crate::persist::app_state_get(GLOBAL_ESTOP_KEY)
        } else {
            None
        };
        Self {
            _lock: lock,
            prev_status,
            prev_active,
            prev_hydrated,
            prev_persisted,
        }
    }
}

#[cfg(test)]
impl Drop for EstopTestGuard {
    fn drop(&mut self) {
        {
            let mut guard = estop_status_lock()
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            *guard = self.prev_status.clone();
            ESTOP_ACTIVE.store(self.prev_active, Ordering::SeqCst);
            ESTOP_HYDRATED.store(self.prev_hydrated, Ordering::SeqCst);
        }
        if crate::persist::stores_initialized() {
            if let Some(ref raw) = self.prev_persisted {
                crate::persist::app_state_set(GLOBAL_ESTOP_KEY, raw);
            } else if let Ok(serialized) = serde_json::to_string(&self.prev_status) {
                crate::persist::app_state_set(GLOBAL_ESTOP_KEY, &serialized);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activate_and_resume_update_snapshot_and_is_estop_active_cleanly() {
        let _guard = EstopTestGuard::acquire();

        let cleared = resume_estop_inner();
        assert!(!cleared.active);
        assert_eq!(cleared.reason, None);
        assert_eq!(cleared.activated_at_unix_ms, None);
        assert_eq!(cleared.activated_by, None);
        assert!(!is_estop_active());

        let activated = activate_estop_inner(
            Some("  Safety pause requested  ".to_string()),
            Some("  builder-ui  ".to_string()),
        );
        assert!(activated.active);
        assert_eq!(activated.reason.as_deref(), Some("Safety pause requested"));
        assert_eq!(activated.activated_by.as_deref(), Some("builder-ui"));
        assert!(activated.activated_at_unix_ms.is_some());
        assert!(is_estop_active());
        assert_eq!(get_estop_status_snapshot(), activated);

        let resumed = resume_estop_inner();
        assert!(!resumed.active);
        assert_eq!(resumed.reason, None);
        assert_eq!(resumed.activated_at_unix_ms, None);
        assert_eq!(resumed.activated_by, None);
        assert!(!is_estop_active());
    }

    #[test]
    fn tauri_commands_accept_direct_and_wrapped_requests() {
        let _guard = EstopTestGuard::acquire();
        let _ = resume_estop();

        let activated = activate_estop(Some(json!({
            "request": {
                "reason": "Quota circuit breaker",
                "activatedBy": "mobile"
            }
        })));
        assert_eq!(activated["active"], json!(true));
        assert_eq!(activated["reason"], json!("Quota circuit breaker"));
        assert_eq!(activated["activatedBy"], json!("mobile"));

        let status = get_estop_status_sync();
        assert_eq!(status["active"], json!(true));
        assert_eq!(status["reason"], json!("Quota circuit breaker"));

        let resumed = resume_estop();
        assert_eq!(resumed["active"], json!(false));
        assert!(resumed["reason"].is_null());
        assert!(!is_estop_active());
    }

    #[test]
    fn parse_persisted_estop_handles_json_and_legacy_flags() {
        let parsed = parse_persisted_estop(
            r#"{"active":true,"reason":"Maintenance","activatedAtUnixMs":12345,"activatedBy":"ops"}"#,
        );
        assert!(parsed.active);
        assert_eq!(parsed.reason.as_deref(), Some("Maintenance"));
        assert_eq!(parsed.activated_at_unix_ms, Some(12345));
        assert_eq!(parsed.activated_by.as_deref(), Some("ops"));

        let inactive_with_stale_fields = parse_persisted_estop(
            r#"{"active":false,"reason":"Old","activatedAtUnixMs":999,"activatedBy":"ops"}"#,
        );
        assert!(!inactive_with_stale_fields.active);
        assert_eq!(inactive_with_stale_fields.reason, None);
        assert_eq!(inactive_with_stale_fields.activated_at_unix_ms, None);

        assert!(parse_persisted_estop("true").active);
        assert!(!parse_persisted_estop("not-json").active);
    }
}
