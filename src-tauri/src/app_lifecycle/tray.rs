use super::{
    allow_explicit_quit, collect_quit_summary, detect_power_state, get_settings,
    is_explicit_quit_allowed, CloseBehavior,
};
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

const TRAY_ID: &str = "kite-main-tray";
const MENU_OPEN_ID: &str = "tray_open";
const MENU_TOGGLE_REMOTE_ID: &str = "tray_toggle_remote";
const MENU_QUIT_ID: &str = "tray_quit";

fn restore_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        crate::window::present_main_window(&window, false);
        let _ = window.emit(
            "kite:window-state",
            serde_json::json!({
                "hidden": false,
                "minimized": false,
                "focused": true,
                "powerState": detect_power_state(),
            }),
        );
        let _ = window.emit("kite:window-resumed", serde_json::json!({}));
    }
}

pub fn handle_explicit_quit_request(app: &tauri::AppHandle) {
    let summary = collect_quit_summary();
    if !summary.should_confirm {
        allow_explicit_quit();
        app.exit(0);
        return;
    }
    restore_main_window(app);
    let _ = app.emit("kite:quit-guard-requested", &summary);
}

pub fn init_system_tray(app: &tauri::AppHandle) -> Result<(), String> {
    if crate::window::is_background_window_mode() {
        return Ok(());
    }

    let open_item = MenuItemBuilder::with_id(MENU_OPEN_ID, "Open Kite")
        .build(app)
        .map_err(|e| format!("Failed creating tray open item: {e}"))?;
    let toggle_remote_item =
        MenuItemBuilder::with_id(MENU_TOGGLE_REMOTE_ID, "Toggle Remote Control")
            .build(app)
            .map_err(|e| format!("Failed creating tray remote item: {e}"))?;
    let separator = PredefinedMenuItem::separator(app)
        .map_err(|e| format!("Failed creating tray separator: {e}"))?;
    let quit_item = MenuItemBuilder::with_id(MENU_QUIT_ID, "Quit Kite")
        .build(app)
        .map_err(|e| format!("Failed creating tray quit item: {e}"))?;

    let menu = MenuBuilder::new(app)
        .items(&[&open_item, &toggle_remote_item, &separator, &quit_item])
        .build()
        .map_err(|e| format!("Failed building tray menu: {e}"))?;

    let mut builder = TrayIconBuilder::with_id(TRAY_ID)
        .menu(&menu)
        .tooltip("Kite Code")
        .show_menu_on_left_click(false);

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    builder
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_OPEN_ID => restore_main_window(app),
            MENU_TOGGLE_REMOTE_ID => {
                let app_c = app.clone();
                std::thread::spawn(move || {
                    if let Ok(enabled) = crate::remote::sync_controls::toggle_remote_control_from_tray() {
                        let _ = app_c.emit(
                            "kite:remote-control-changed",
                            serde_json::json!({ "remoteControlEnabled": enabled }),
                        );
                    }
                });
            }
            MENU_QUIT_ID => handle_explicit_quit_request(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                restore_main_window(tray.app_handle());
            }
        })
        .build(app)
        .map_err(|e| format!("Failed initializing system tray: {e}"))?;

    Ok(())
}

pub fn handle_main_window_close_requested(
    window: &tauri::Window,
    api: &tauri::CloseRequestApi,
) -> bool {
    if is_explicit_quit_allowed() || crate::window::is_background_window_mode() {
        return false;
    }

    match get_settings().close_behavior {
        CloseBehavior::Tray => {
            api.prevent_close();
            let _ = window.hide();
            let _ = window.emit(
                "kite:window-state",
                serde_json::json!({
                    "hidden": true,
                    "minimized": false,
                    "focused": false,
                    "powerState": detect_power_state(),
                }),
            );
            true
        }
        CloseBehavior::Ask => {
            api.prevent_close();
            let summary = collect_quit_summary();
            let _ = window.emit("kite:quit-guard-requested", &summary);
            true
        }
        CloseBehavior::Quit => {
            let summary = collect_quit_summary();
            if summary.should_confirm {
                api.prevent_close();
                let _ = window.emit("kite:quit-guard-requested", &summary);
                true
            } else {
                false
            }
        }
    }
}
