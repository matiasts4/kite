//! Native in-process WebView2 Chrome DevTools Protocol (CDP) automation engine.
//!
//! Uses `ICoreWebView2::CallDevToolsProtocolMethod` and `GetDevToolsProtocolEventReceiver`
//! directly in-process on Windows WebView2 child surfaces — zero external Chrome launch,
//! zero TCP remote-debugging ports, and full compatibility with Evergreen WebView2 >= 150.
//! Compresses snapshots, network/console diagnostics, and deterministic replay recipes
//! through `kite-ctx` v3.

mod actions;
mod actions_nav;
mod ax_dom;
mod cdp_events;
mod compression;
mod dispatch_actions;
mod dispatch_surface_actions;
mod overlay;
mod recipes;
mod screenshot;
mod snapshot;
mod telemetry;
mod transport;

#[cfg(test)]
mod tests;

#[allow(unused_imports)]
pub(in crate::browser_cdp) use self::{
    actions::*, actions_nav::*, ax_dom::*, cdp_events::*, compression::*,
    dispatch_actions::*, dispatch_surface_actions::*, overlay::*, recipes::*,
    screenshot::*, snapshot::*, telemetry::*, transport::*,
};

pub(crate) use self::cdp_events::build_tab_host_facts;
pub(crate) use self::snapshot::build_ax_tree_fallback_from_dom_rects;
pub(crate) use self::telemetry::ax_index_map;

pub use actions::{execute_single_step, execute_single_step_with_overlay};
pub use actions_nav::{set_viewport_emulation, wait_for_navigation_ready};
pub use ax_dom::{finalize_ax_with_dom_geometry, parse_cdp_ax_tree, resolve_locator_in_index};
pub use cdp_events::{
    build_emulate_media_features, ensure_telemetry_attached, ingest_cdp_event,
    redact_storage_entries,
};
pub use dispatch_actions::execute_browser_action;
pub use overlay::{
    clear_auto_background_viewport_emulation, clear_live_agent_overlay, clear_surface_storage,
    clear_viewport_emulation, ensure_live_agent_lock_overlay,
    ensure_live_agent_lock_overlay_for_webview, quote_page_selection, start_element_picker,
    stop_element_picker,
};
pub use recipes::{
    execute_batch, has_locator_drifted, replay_recipe_on_surface, save_recipe_for_surface,
};
pub use screenshot::{capture_screenshot, capture_screenshot_with_options, ScreenshotOptions};
pub use snapshot::{capture_ax_snapshot, capture_ax_snapshot_with_options};
pub use telemetry::{
    browser_capture_visual_sight, browser_find_in_page, build_browser_agent_step_payload,
    clear_surface_cdp_state, get_browser_diagnostics, invalidate_browser_policy_cache,
    nav_wait_state, notify_surface_takeover, snapshot_diagnostics, update_cached_browser_policy,
    AxSnapshotIndex, ConsoleEntry, IndexedAxRef, NavWaitState, NetworkEntry,
    SnapshotFilterOptions, TabTelemetryState,
};
pub use transport::{
    call_cdp, call_cdp_sequence_on_sta, is_surface_cdp_idle_for_detach, mark_surface_cdp_detached,
    normalize_cdp_endpoint, pick_cdp_page_target, schedule_idle_cdp_detach,
    shutdown_managed_headless_chromium, touch_surface_cdp_activity, CdpBackend, CdpEndpoint,
    CdpTarget, CdpTransport, ExternalWsCdpTransport, IDLE_CDP_DETACH_MS,
};
#[cfg(windows)]
pub use transport::WebView2CdpTransport;
