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
fn main_thread_settlement_releases_visible_tabs_reaps_hidden_tabs_and_protects_special_states() {
    let tid = "main-thread-settle-test";
    let sid_active = "main-settle-active";
    let sid_hidden = "main-settle-hidden";
    let sid_hidden_popup = "main-settle-hidden-popup";
    let sid_paused = "main-settle-paused";
    let sid_takeover = "main-settle-takeover";
    let sid_other = "main-settle-other";
    let sid_subagent_hidden = "main-settle-subagent-hidden";

    for (sid, owner_tid, creator_tid, visible) in [
        (sid_active, Some(tid), Some(tid), true),
        (sid_hidden, Some(tid), Some(tid), false),
        (sid_hidden_popup, Some(tid), Some(tid), false),
        (sid_paused, Some(tid), Some(tid), true),
        (sid_takeover, Some(tid), Some(tid), true),
        (sid_other, Some("other-thread"), Some("other-thread"), true),
        (sid_subagent_hidden, Some(tid), Some("child-subagent-1"), false),
    ] {
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-main-settle",
            "ownerKind": "agent",
            "ownerThreadId": owner_tid,
            "creatorThreadId": creator_tid,
            "url": "http://localhost:3000/login",
            "visible": visible,
            "bounds": { "x": 400.0, "y": 80.0, "width": 640.0, "height": 720.0 }
        }))
        .unwrap();
    }

    {
        let mut map = surfaces().lock().unwrap();
        map.get_mut(sid_paused).unwrap().paused_for_auth = true;
        map.get_mut(sid_takeover).unwrap().takeover_requested = true;
        map.get_mut(sid_hidden)
            .unwrap()
            .spawned_popups
            .push(sid_hidden_popup.to_string());

        let plan = plan_release_settled_thread_agent_surfaces(&mut map, tid);
        assert_eq!(plan.released_visible.len(), 1);
        assert_eq!(plan.released_visible[0].0, sid_active);
        assert_eq!(
            plan.close_ids,
            vec![sid_hidden.to_string(), sid_hidden_popup.to_string()]
        );

        let active_rec = map.get(sid_active).unwrap();
        assert_eq!(active_rec.owner_kind, "user");
        assert!(!active_rec.agent_active);
        assert!(active_rec.status_pill.is_none());
        assert_eq!(active_rec.creator_thread_id.as_deref(), Some(tid));

        assert_eq!(map.get(sid_paused).unwrap().owner_kind, "agent");
        assert_eq!(map.get(sid_takeover).unwrap().owner_kind, "agent");
        assert_eq!(map.get(sid_other).unwrap().owner_kind, "agent");
        assert_eq!(map.get(sid_subagent_hidden).unwrap().owner_kind, "agent");
    }

    let mut map = surfaces().lock().unwrap();
    for sid in [
        sid_active,
        sid_hidden,
        sid_hidden_popup,
        sid_paused,
        sid_takeover,
        sid_other,
        sid_subagent_hidden,
    ] {
        map.remove(sid);
    }
}

#[test]
fn auto_reuse_prefers_thread_visible_tab_across_turns_and_never_hijacks_protected_or_sibling_tabs() {
    let tid = "reuse-main-thread";
    let sid_visible_released = "reuse-visible-released";
    let sid_hidden_same = "reuse-hidden-same";
    let sid_manual_user = "reuse-manual-user";
    let sid_takeover = "reuse-takeover";
    let sid_subagent_active = "reuse-subagent-active";
    let sid_subagent_settled = "reuse-subagent-settled";
    let sid_isolated = "reuse-isolated";

    for (sid, ws, owner_kind, owner_tid, creator_tid, visible, isolated) in [
        (sid_visible_released, Some("ws-a"), "user", Some(tid), Some(tid), true, false),
        (sid_hidden_same, Some("ws-a"), "agent", Some(tid), Some(tid), false, false),
        (sid_manual_user, Some("ws-a"), "user", Some(tid), None, true, false),
        (sid_takeover, Some("ws-a"), "user", Some(tid), Some(tid), true, false),
        (sid_subagent_active, Some("ws-a"), "agent", Some(tid), Some("sub-1"), false, false),
        (sid_subagent_settled, Some("ws-a"), "user", Some(tid), Some("sub-2"), true, false),
        (sid_isolated, Some("ws-a"), "agent", Some(tid), Some(tid), true, true),
    ] {
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-reuse",
            "workspaceId": ws,
            "ownerKind": owner_kind,
            "ownerThreadId": owner_tid,
            "creatorThreadId": creator_tid,
            "isolated": isolated,
            "url": "http://localhost:3000/",
            "visible": visible,
            "bounds": { "x": 400.0, "y": 80.0, "width": 640.0, "height": 720.0 }
        }))
        .unwrap();
    }

    {
        let mut map = surfaces().lock().unwrap();
        map.get_mut(sid_visible_released).unwrap().agent_active = false;
        map.get_mut(sid_visible_released).unwrap().last_active_ms = 1000;
        map.get_mut(sid_hidden_same).unwrap().last_active_ms = 2000;
        map.get_mut(sid_takeover).unwrap().takeover_requested = true;
        map.get_mut(sid_takeover).unwrap().last_active_ms = 9999;
        map.get_mut(sid_subagent_settled).unwrap().agent_active = false;
        map.get_mut(sid_subagent_settled).unwrap().last_active_ms = 1500;

        // 1. Main thread visible reveal prefers its own visible settled tab over hidden tab & never steals takeover/isolated.
        assert_eq!(
            find_reusable_thread_surface_id(&map, Some("ws-a"), Some(tid), Some(tid), true, false)
                .as_deref(),
            Some(sid_visible_released)
        );

        // 2. Main thread background=true (reveal=false) never hijacks visible tab; reuses hidden tab instead.
        assert_eq!(
            find_reusable_thread_surface_id(&map, Some("ws-a"), Some(tid), Some(tid), false, false)
                .as_deref(),
            Some(sid_hidden_same)
        );

        // 3. Isolated open never auto-reuses a shared tab.
        assert_eq!(
            find_reusable_thread_surface_id(&map, Some("ws-a"), Some(tid), Some(tid), true, true),
            None
        );

        // 4. Different sibling subagent ("sub-3") NEVER steals main thread's or sub-1's tabs.
        assert_eq!(
            find_reusable_thread_surface_id(
                &map,
                Some("ws-a"),
                Some(tid),
                Some("sub-3"),
                true,
                false
            ),
            None
        );

        // 5. Same subagent ("sub-1") reuses its own hidden tab.
        assert_eq!(
            find_reusable_thread_surface_id(
                &map,
                Some("ws-a"),
                Some(tid),
                Some("sub-1"),
                false,
                false
            )
            .as_deref(),
            Some(sid_subagent_active)
        );

        // 6. If main thread's own tabs are gone, it reuses settled subagent-created visible tab in same dock
        //    (never stealing manual human tab or active sub-1).
        map.remove(sid_visible_released);
        map.remove(sid_hidden_same);
        assert_eq!(
            find_reusable_thread_surface_id(&map, Some("ws-a"), Some(tid), Some(tid), true, false)
                .as_deref(),
            Some(sid_subagent_settled)
        );

        // 7. If only manual user tab & takeover tab remain, returns None (never hijacks user).
        map.remove(sid_subagent_settled);
        assert_eq!(
            find_reusable_thread_surface_id(&map, Some("ws-a"), Some(tid), Some(tid), true, false),
            None
        );
    }

    let mut map = surfaces().lock().unwrap();
    for sid in [
        sid_visible_released,
        sid_hidden_same,
        sid_manual_user,
        sid_takeover,
        sid_subagent_active,
        sid_subagent_settled,
        sid_isolated,
    ] {
        map.remove(sid);
    }
}
