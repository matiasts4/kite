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

#[test]
fn seed_bounds_remember_last_host_pane_rect_for_revealed_opens_and_preserve_headless_1280x800() {
    clear_host_pane_bounds_for_test();
    let sid = "seed-bounds-host-pane";
    let _ = open_surface(&json!({
        "surfaceId": sid,
        "descriptorId": "desc-seed",
        "workspaceId": "ws-seed",
        "url": "http://localhost:3000/",
        "visible": false,
        "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
    }))
    .unwrap();
    let _ = present_surface(&json!({
        "target": { "surfaceId": sid, "descriptorId": "desc-seed" },
        "visible": true,
        "bounds": { "x": 640.0, "y": 76.0, "width": 620.0, "height": 740.0 }
    }))
    .unwrap();
    surfaces().lock().unwrap().remove(sid);

    let empty = HashMap::new();
    // Revealed open reuses the real last-presented workspace host pane bounds instead of blind 1280x800.
    assert_eq!(
        resolve_seed_bounds_for_open(None, &empty, Some("ws-seed"), true),
        (640.0, 76.0, 620.0, 740.0)
    );
    // Different workspace falls back to global last host pane rect.
    assert_eq!(
        resolve_seed_bounds_for_open(None, &empty, Some("ws-other"), true),
        (640.0, 76.0, 620.0, 740.0)
    );
    // Headless background open keeps desktop 1280x800.
    assert_eq!(
        resolve_seed_bounds_for_open(None, &empty, Some("ws-seed"), false),
        (0.0, 40.0, 1280.0, 800.0)
    );
    clear_host_pane_bounds_for_test();
}

#[test]
fn presentation_handshake_wakes_immediately_when_present_surface_lands() {
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .build()
        .unwrap();
    rt.block_on(async {
        clear_host_pane_bounds_for_test();
        let sid = "handshake-surface-1";
        let _ = open_surface(&json!({
            "surfaceId": sid,
            "descriptorId": "desc-hs",
            "workspaceId": "ws-hs",
            "url": "http://localhost:3000/",
            "visible": false,
            "bounds": { "x": 0.0, "y": 40.0, "width": 1280.0, "height": 800.0 }
        }))
        .unwrap();

        let waiter = prepare_presentation_waiter(sid);
        let handle = tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
            let _ = present_surface(&json!({
                "target": { "surfaceId": sid, "descriptorId": "desc-hs" },
                "visible": true,
                "bounds": { "x": 600.0, "y": 72.0, "width": 620.0, "height": 740.0 }
            }));
        });

        let arrived = wait_for_presentation_handshake(
            sid,
            waiter,
            std::time::Duration::from_millis(300),
        )
        .await;
        handle.await.unwrap();
        assert!(arrived, "handshake should wake immediately on present_surface");

        // Timeout case returns false cleanly without blocking indefinitely.
        let waiter2 = prepare_presentation_waiter("handshake-never-presented");
        let timed_out = wait_for_presentation_handshake(
            "handshake-never-presented",
            waiter2,
            std::time::Duration::from_millis(25),
        )
        .await;
        assert!(!timed_out);

        surfaces().lock().unwrap().remove(sid);
        clear_host_pane_bounds_for_test();
    });
}

#[test]
fn dpi_rasterization_sync_reconciles_offscreen_1x_on_high_dpi_and_skips_matching_scales() {
    // Offscreen WebView2 initialized at 1.0x moving onto a 1.25x or 1.5x monitor must sync.
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.0, 1.25, true), Some(1.25));
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.0, 1.5, false), Some(1.5));
    // Moving from a 1.5x monitor back to a 1.0x monitor must reset back to 1.0.
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.5, 1.0, true), Some(1.0));
    // Already matching rasterization scale triggers zero redundant COM calls.
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.25, 1.25, true), None);
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.0, 1.0, true), None);
    // Non-finite or out-of-range window scales are rejected safely.
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.0, f64::NAN, true), None);
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(1.0, 0.0, true), None);
    // Uninitialized/failed read (0.0) syncs to valid window scale.
    assert_eq!(dpi_helpers::should_sync_rasterization_scale(0.0, 1.25, false), Some(1.25));
}

#[test]
fn win32_drag_resize_planner_decouples_inward_clip_throttles_outward_and_locks_release() {
    // 1. Inward shrink during active drag inside 95ms window clips HWND immediately
    // without calling controller.SetBounds (zero YouTube relayout or DXGI swapchain churn).
    let inward = plan_win32_drag_resize(
        true, true, true, true, false, false, false, false, 640, 720, Some((700, 720)), 16,
    );
    assert!(inward.update_hwnd);
    assert_eq!((inward.hwnd_w, inward.hwnd_h), (640, 720));
    assert!(!inward.update_controller);
    assert_eq!((inward.ctrl_w, inward.ctrl_h), (700, 720));
    assert!(inward.defer_trailing_ms.is_some());

    // 2. Once >= 95ms elapsed, inward shrink updates both HWND and controller.SetBounds.
    let inward_due = plan_win32_drag_resize(
        true, true, true, true, false, false, false, false, 620, 720, Some((700, 720)), 100,
    );
    assert!(inward_due.update_hwnd);
    assert!(inward_due.update_controller);
    assert_eq!((inward_due.ctrl_w, inward_due.ctrl_h), (620, 720));
    assert_eq!(inward_due.defer_trailing_ms, None);

    // 3. Small outward expand inside 55ms window defers BOTH HWND & controller so Win32 never
    // exposes unpainted blank strips wider than WebView2's controller bounds.
    let outward_wait = plan_win32_drag_resize(
        true, true, true, true, false, false, false, false, 730, 720, Some((700, 720)), 16,
    );
    assert!(!outward_wait.update_hwnd);
    assert!(!outward_wait.update_controller);
    assert!(outward_wait.defer_trailing_ms.is_some());

    // 4. Outward expand after >= 55ms (or jump >= 96px) updates both HWND and controller cleanly.
    let outward_due = plan_win32_drag_resize(
        true, true, true, true, false, false, false, false, 730, 720, Some((700, 720)), 60,
    );
    assert!(outward_due.update_hwnd);
    assert!(outward_due.update_controller);
    assert_eq!((outward_due.hwnd_w, outward_due.ctrl_w), (730, 730));

    let outward_jump = plan_win32_drag_resize(
        true, true, true, true, false, false, false, false, 810, 720, Some((700, 720)), 10,
    );
    assert!(outward_jump.update_hwnd);
    assert!(outward_jump.update_controller);
    assert_eq!(outward_jump.ctrl_w, 810);

    // 5. Pointer release (dragging = false) always locks exact 1:1 final pixel bounds.
    let settle = plan_win32_drag_resize(
        false, true, false, false, false, false, false, false, 640, 720, Some((700, 720)), 10,
    );
    assert!(settle.update_controller);
    assert_eq!((settle.ctrl_w, settle.ctrl_h), (640, 720));
    assert_eq!(settle.defer_trailing_ms, None);
}

#[test]
fn css_rgb_color_parser_accepts_opaque_colors_and_rejects_transparent() {
    assert_eq!(parse_css_rgb_color("rgb(15, 15, 15)"), Some((15, 15, 15)));
    assert_eq!(parse_css_rgb_color("rgba(255, 255, 255, 1)"), Some((255, 255, 255)));
    assert_eq!(parse_css_rgb_color("rgba(18, 20, 24, 0.95)"), Some((18, 20, 24)));
    assert_eq!(parse_css_rgb_color("rgba(0, 0, 0, 0)"), None);
    assert_eq!(parse_css_rgb_color("transparent"), None);
}
