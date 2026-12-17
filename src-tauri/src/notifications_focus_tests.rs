use super::{
    decode_focus_payload, encode_focus_payload, validate_focus_target, NotificationFocusTarget,
};

#[test]
fn round_trips_valid_focus_payload_and_normalizes_fields() {
    let target = NotificationFocusTarget {
        thread_id: Some("  thread-42  ".to_string()),
        workspace_id: Some("ws-kite".to_string()),
        agent_id: Some("   ".to_string()),
        mode: Some("CHAT".to_string()),
    };

    let encoded = encode_focus_payload(&target).expect("encode should succeed");
    let decoded = decode_focus_payload(&encoded).expect("decode should succeed");

    assert_eq!(
        decoded,
        NotificationFocusTarget {
            thread_id: Some("thread-42".to_string()),
            workspace_id: Some("ws-kite".to_string()),
            agent_id: None,
            mode: Some("chat".to_string()),
        }
    );
}

#[test]
fn rejects_empty_target_and_invalid_mode_or_control_chars() {
    let empty = NotificationFocusTarget::default();
    assert!(validate_focus_target(empty).is_err());

    let bad_mode = NotificationFocusTarget {
        thread_id: Some("t1".to_string()),
        mode: Some("invalid-mode".to_string()),
        ..Default::default()
    };
    assert!(validate_focus_target(bad_mode).is_err());

    let control_char = NotificationFocusTarget {
        workspace_id: Some("ws\nbad".to_string()),
        ..Default::default()
    };
    assert!(validate_focus_target(control_char).is_err());

    assert!(decode_focus_payload("").is_err());
    assert!(decode_focus_payload("{not-json").is_err());
}

#[test]
fn rejects_overly_long_identifiers() {
    let too_long = NotificationFocusTarget {
        thread_id: Some("a".repeat(200)),
        ..Default::default()
    };
    assert!(validate_focus_target(too_long).is_err());
}
