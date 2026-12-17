use super::*;

#[test]
fn close_with_undo_hides_session_and_clamps_to_max_600s() {
    let store = SessionLifecycleStore::new();
    let t0 = 1_000_000;
    assert_eq!(
        store.attach_client("s1", "client-a", t0),
        AttachmentState::Attached
    );
    assert!(!store.is_hidden_from_listing("s1"));
    assert_eq!(store.list_visible_states().len(), 1);

    let disp = store.close_session("s1", "client-a", Some(DEFAULT_UNDO_CLOSE_SECS), t0 + 100);
    assert_eq!(
        disp,
        CloseDisposition::PendingUndo {
            session_id: "s1".to_string(),
            deadline_ms: t0 + 100 + 300_000,
            undo_secs: 300,
        }
    );
    assert!(store.is_hidden_from_listing("s1"));
    assert!(store.list_visible_states().is_empty());

    // Reattach cancels pending undo-close and restores visibility.
    assert_eq!(
        store.attach_client("s1", "client-a", t0 + 200),
        AttachmentState::Attached
    );
    assert!(!store.is_hidden_from_listing("s1"));
    assert_eq!(store.list_visible_states().len(), 1);

    // Requesting > 600s is clamped to MAX_UNDO_CLOSE_SECS (600s).
    let clamped = store.close_session("s1", "client-a", Some(9999), t0 + 300);
    assert_eq!(
        clamped,
        CloseDisposition::PendingUndo {
            session_id: "s1".to_string(),
            deadline_ms: t0 + 300 + 600_000,
            undo_secs: MAX_UNDO_CLOSE_SECS,
        }
    );
}

#[test]
fn close_with_other_clients_attached_degrades_to_detach_only() {
    let store = SessionLifecycleStore::new();
    let t0 = 1_000_000;
    assert_eq!(
        store.attach_client("s1", "client-a", t0),
        AttachmentState::Attached
    );
    assert_eq!(
        store.attach_client("s1", "client-b", t0 + 10),
        AttachmentState::Attached
    );

    let disp = store.close_session("s1", "client-a", Some(DEFAULT_UNDO_CLOSE_SECS), t0 + 20);
    assert_eq!(
        disp,
        CloseDisposition::DetachedOtherClients {
            session_id: "s1".to_string(),
            remaining_clients: 1,
        }
    );
    assert!(!store.is_hidden_from_listing("s1"));
    assert_eq!(store.list_visible_states().len(), 1);
}

#[test]
fn immediate_close_removes_session_without_undo_window() {
    let store = SessionLifecycleStore::new();
    let t0 = 1_000_000;
    store.attach_client("s1", "client-a", t0);

    let disp = store.close_session("s1", "client-a", None, t0 + 50);
    assert_eq!(
        disp,
        CloseDisposition::ClosedImmediately {
            session_id: "s1".to_string(),
        }
    );
    assert!(store.get_record("s1").is_none());
    assert!(store.list_visible_states().is_empty());
}

#[test]
fn sweep_due_expires_overdue_undo_closes_and_hibernates_idle_sessions() {
    let store = SessionLifecycleStore::new();
    let t0 = 1_000_000;
    store.attach_client("s-close", "c1", t0);
    store.attach_client("s-idle", "c2", t0);
    store.attach_client("s-busy", "c3", t0);
    store.set_active_turn("s-busy", true, t0);

    store.close_session("s-close", "c1", Some(300), t0);

    // Before 300s undo deadline and 1800s idle timeout: nothing expires or hibernates.
    let early = store.sweep_due(t0 + 299_000);
    assert!(early.expired_closes.is_empty());
    assert!(early.newly_hibernated.is_empty());

    // At 300s: s-close expires, s-idle is not yet at 1800s.
    let at_300 = store.sweep_due(t0 + 300_000);
    assert_eq!(at_300.expired_closes, vec!["s-close".to_string()]);
    assert!(at_300.newly_hibernated.is_empty());
    assert!(store.get_record("s-close").is_none());

    // At 1800s: s-idle hibernates, s-busy stays awake because of active turn.
    let at_1800 = store.sweep_due(t0 + (DEFAULT_IDLE_TIMEOUT_SECS as i64) * 1000);
    assert!(at_1800.expired_closes.is_empty());
    assert_eq!(at_1800.newly_hibernated, vec!["s-idle".to_string()]);
    assert!(matches!(
        store.get_record("s-idle").unwrap().sleep_state,
        SleepState::Hibernated { .. }
    ));
    assert_eq!(
        store.get_record("s-busy").unwrap().sleep_state,
        SleepState::Awake
    );
}

#[test]
fn attach_on_hibernated_session_defers_until_explicit_wake() {
    let store = SessionLifecycleStore::new();
    let t0 = 1_000_000;
    store.register_or_touch("s1", t0);
    let _ = store.sweep_due(t0 + (DEFAULT_IDLE_TIMEOUT_SECS as i64) * 1000);
    assert!(matches!(
        store.get_record("s1").unwrap().sleep_state,
        SleepState::Hibernated { .. }
    ));

    // Reconnecting returns Deferred without waking.
    let state = store.attach_client("s1", "mobile-1", t0 + 2_000_000);
    assert_eq!(state, AttachmentState::Deferred);
    assert!(matches!(
        store.get_record("s1").unwrap().sleep_state,
        SleepState::Hibernated { .. }
    ));

    // Explicit wake transitions to Awake and updates activity timestamp.
    let woken = store.wake_session("s1", t0 + 2_000_500);
    assert_eq!(woken, SleepState::Awake);
    let rec = store.get_record("s1").unwrap();
    assert_eq!(rec.sleep_state, SleepState::Awake);
    assert_eq!(rec.last_activity_ms, t0 + 2_000_500);
}

#[test]
fn idle_timeout_is_clamped_to_min_300s_and_rpc_registry_exposes_all_methods() {
    let store = SessionLifecycleStore::new();
    let applied = store.set_idle_timeout("s1", 10, 1_000_000);
    assert_eq!(applied, MIN_IDLE_TIMEOUT_SECS);
    assert_eq!(
        store.set_idle_timeout("s1", 900, 1_000_000),
        900
    );

    assert!(find_lifecycle_rpc_spec("session.lifecycle.list").is_some());
    assert!(find_lifecycle_rpc_spec("session.close").is_some());
    assert!(find_lifecycle_rpc_spec("session.reattach").is_some());
    assert!(find_lifecycle_rpc_spec("session.wake").is_some());
    assert_eq!(
        find_lifecycle_rpc_spec("session.idle_timeout.set")
            .unwrap()
            .required_scope,
        RpcScopeRequirement::Admin
    );
    assert!(find_lifecycle_rpc_spec("session.unknown").is_none());
}
