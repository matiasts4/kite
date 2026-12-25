use super::*;
use serde_json::json;

#[test]
fn bounds_zoom_parses_clamps_and_resets_to_user_zoom_in_desktop_mode() {
    let sid = "test-zoom-plumbing-surface";
    let desc = "desc-zoom-plumbing";
    let _ = open_surface(&json!({
        "surfaceId": sid,
        "descriptorId": desc,
        "url": "http://localhost:3000/",
        "visible": true,
        "bounds": { "x": 100.0, "y": 80.0, "width": 410.0, "height": 590.0, "zoom": 0.42 }
    }))
    .unwrap();

    {
        let map = surfaces().lock().unwrap();
        let rec = map.get(sid).unwrap();
        assert_eq!(rec.viewport_zoom_override, Some(0.42));
        assert!((effective_surface_zoom(rec) - 0.42).abs() < 1e-6);
    }

    // Live fast resize updates viewport_zoom_override down to 0.25x clamp.
    let _ = update_surface_bounds_fast(&json!({
        "target": { "surfaceId": sid, "descriptorId": desc },
        "bounds": { "x": 100.0, "y": 80.0, "width": 320.0, "height": 460.0, "zoom": 0.1 }
    }))
    .unwrap();
    {
        let map = surfaces().lock().unwrap();
        let rec = map.get(sid).unwrap();
        assert_eq!(rec.viewport_zoom_override, Some(MIN_DEVICE_ZOOM_FACTOR));
        assert!((effective_surface_zoom(rec) - 0.25).abs() < 1e-6);
    }

    // Returning to Desktop (no `zoom` field) clears override and restores user zoom_factor.
    {
        let mut map = surfaces().lock().unwrap();
        map.get_mut(sid).unwrap().zoom_factor = 1.2;
    }
    let _ = present_surface(&json!({
        "target": { "surfaceId": sid, "descriptorId": desc },
        "visible": true,
        "bounds": { "x": 100.0, "y": 80.0, "width": 600.0, "height": 700.0 }
    }))
    .unwrap();
    {
        let map = surfaces().lock().unwrap();
        let rec = map.get(sid).unwrap();
        assert_eq!(rec.viewport_zoom_override, None);
        assert!((effective_surface_zoom(rec) - 1.2).abs() < 1e-6);
    }

    surfaces().lock().unwrap().remove(sid);
}

#[test]
fn cdp_viewport_override_dirty_flag_triggers_auto_clear_only_without_explicit_viewport() {
    let sid = "test-cdp-override-dirty-surface";
    let desc = "desc-cdp-dirty";
    let _ = open_surface(&json!({
        "surfaceId": sid,
        "descriptorId": desc,
        "url": "http://localhost:3000/",
        "visible": false,
        "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
    }))
    .unwrap();

    assert!(surface_has_usable_offscreen_bounds(sid));
    assert!(!surface_needs_auto_viewport_clear(sid));

    set_surface_cdp_viewport_override_active(sid, true);
    assert!(surface_needs_auto_viewport_clear(sid));

    // When an explicit emulated_viewport IS recorded, auto-clear must NOT wipe it.
    set_surface_emulated_viewport(None, sid, Some((393, 852, true)));
    assert!(!surface_needs_auto_viewport_clear(sid));

    // Once explicit emulated_viewport is cleared, dirty override requires clear until reset.
    set_surface_emulated_viewport(None, sid, None);
    assert!(surface_needs_auto_viewport_clear(sid));

    set_surface_cdp_viewport_override_active(sid, false);
    assert!(!surface_needs_auto_viewport_clear(sid));

    surfaces().lock().unwrap().remove(sid);
}

#[test]
fn main_thread_settlement_releases_agent_tabs_while_protecting_auth_and_takeover() {
    let tid = "main-thread-settle-test";
    let sid_active = "main-settle-active";
    let sid_paused = "main-settle-paused";
    let sid_takeover = "main-settle-takeover";
    let sid_other = "main-settle-other";

    for (sid, owner_tid, creator_tid) in [
        (sid_active, Some(tid), Some(tid)),
        (sid_paused, Some(tid), Some(tid)),
        (sid_takeover, Some(tid), Some(tid)),
        (sid_other, Some("other-thread"), Some("other-thread")),
    ] {
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-main-settle",
            "ownerKind": "agent",
            "ownerThreadId": owner_tid,
            "creatorThreadId": creator_tid,
            "url": "http://localhost:3000/login",
            "visible": true,
            "bounds": { "x": 400.0, "y": 80.0, "width": 640.0, "height": 720.0 }
        }))
        .unwrap();
    }

    {
        let mut map = surfaces().lock().unwrap();
        map.get_mut(sid_paused).unwrap().paused_for_auth = true;
        map.get_mut(sid_takeover).unwrap().takeover_requested = true;

        let released = plan_release_settled_thread_agent_surfaces(&mut map, tid);
        assert_eq!(released.len(), 1);
        assert_eq!(released[0].0, sid_active);

        let active_rec = map.get(sid_active).unwrap();
        assert_eq!(active_rec.owner_kind, "user");
        assert!(!active_rec.agent_active);
        assert!(active_rec.status_pill.is_none());

        assert_eq!(map.get(sid_paused).unwrap().owner_kind, "agent");
        assert_eq!(map.get(sid_takeover).unwrap().owner_kind, "agent");
        assert_eq!(map.get(sid_other).unwrap().owner_kind, "agent");
    }

    let mut map = surfaces().lock().unwrap();
    for sid in [sid_active, sid_paused, sid_takeover, sid_other] {
        map.remove(sid);
    }
}
