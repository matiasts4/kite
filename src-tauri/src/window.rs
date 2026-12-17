use crate::logger::log_trace;
use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};

static MAIN_WINDOW_REVEALED: AtomicBool = AtomicBool::new(false);
const BACKGROUND_WINDOW_ENV: &str = "KITE_BACKGROUND_WINDOW";
const BACKGROUND_WINDOW_LOGICAL_WIDTH: f64 = 1400.0;
const BACKGROUND_WINDOW_LOGICAL_HEIGHT: f64 = 900.0;

fn parse_background_window_env(value: Option<&str>) -> bool {
    value
        .map(str::trim)
        .map(|v| {
            v.eq_ignore_ascii_case("1")
                || v.eq_ignore_ascii_case("true")
                || v.eq_ignore_ascii_case("yes")
                || v.eq_ignore_ascii_case("on")
        })
        .unwrap_or(false)
}

/// Returns `true` when Kite should place and run its main window off-screen without
/// activating, stealing focus, showing on the taskbar, or claiming global hotkeys.
pub fn is_background_window_mode() -> bool {
    parse_background_window_env(std::env::var(BACKGROUND_WINDOW_ENV).ok().as_deref())
}

fn compute_background_window_origin(
    virtual_x: i32,
    virtual_y: i32,
    virtual_w: i32,
) -> (i32, i32) {
    if virtual_w > 0 {
        (virtual_x.saturating_add(virtual_w).saturating_add(200), virtual_y)
    } else {
        (4096, 0)
    }
}

fn compute_background_window_styles(style: i32, ex_style: i32) -> (i32, i32) {
    const WS_MAXIMIZE: i32 = 0x0100_0000;
    const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
    const WS_EX_APPWINDOW: i32 = 0x0004_0000;
    const WS_EX_NOACTIVATE: i32 = 0x0800_0000;

    let next_style = style & !WS_MAXIMIZE;
    let next_ex_style = (ex_style & !WS_EX_APPWINDOW) | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
    (next_style, next_ex_style)
}

fn try_claim_reveal(flag: &AtomicBool) -> bool {
    !flag.swap(true, Ordering::AcqRel)
}

/// Reveals and focuses the main window at most once during startup.
/// Returns `true` on the first reveal and `false` on subsequent calls.
pub fn reveal_main_window_once(window: &tauri::WebviewWindow) -> bool {
    if try_claim_reveal(&MAIN_WINDOW_REVEALED) {
        present_main_window(window, true);
        true
    } else {
        false
    }
}

/// Sets the WebView2 default background color so unpainted regions during
/// maximized startup or resize never flash white on Windows.
#[cfg(windows)]
pub fn set_webview_default_background_color(
    window: &tauri::WebviewWindow,
    r: u8,
    g: u8,
    b: u8,
    a: u8,
) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller2, COREWEBVIEW2_COLOR,
    };
    use windows::core::Interface;

    let _ = window.with_webview(move |platform_wv| {
        let controller = platform_wv.controller();
        if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
            let color = COREWEBVIEW2_COLOR {
                A: a,
                R: r,
                G: g,
                B: b,
            };
            let _ = unsafe { controller2.SetDefaultBackgroundColor(color) };
        }
    });
}

#[cfg(not(windows))]
pub fn set_webview_default_background_color(
    _window: &tauri::WebviewWindow,
    _r: u8,
    _g: u8,
    _b: u8,
    _a: u8,
) {
}

/// Places the main window off-screen on Windows with non-activating tool-window styles
/// so WebView2 renders and responds to CDP without overlaying user windows or stealing focus.
#[cfg(windows)]
pub fn present_background_window(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;
    use windows::Win32::Foundation::RECT;

    const SM_XVIRTUALSCREEN: i32 = 76;
    const SM_YVIRTUALSCREEN: i32 = 77;
    const SM_CXVIRTUALSCREEN: i32 = 78;
    const GWL_STYLE: i32 = -16;
    const GWL_EXSTYLE: i32 = -20;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;
    const SWP_SHOWWINDOW: u32 = 0x0040;

    #[link(name = "user32")]
    extern "system" {
        fn GetSystemMetrics(n_index: i32) -> i32;
        fn GetWindowLongW(hwnd: *mut c_void, n_index: i32) -> i32;
        fn SetWindowLongW(hwnd: *mut c_void, n_index: i32, dw_new_long: i32) -> i32;
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            u_flags: u32,
        ) -> i32;
        fn GetClientRect(hwnd: *mut c_void, lp_rect: *mut RECT) -> i32;
    }

    let win = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(hwnd) = win.hwnd() else {
            return;
        };
        let scale = win.scale_factor().unwrap_or(1.0).clamp(0.5, 4.0);
        let target_w = (BACKGROUND_WINDOW_LOGICAL_WIDTH * scale).round() as i32;
        let target_h = (BACKGROUND_WINDOW_LOGICAL_HEIGHT * scale).round() as i32;

        let (offscreen_x, offscreen_y, client_rect) = unsafe {
            let vx = GetSystemMetrics(SM_XVIRTUALSCREEN);
            let vy = GetSystemMetrics(SM_YVIRTUALSCREEN);
            let vw = GetSystemMetrics(SM_CXVIRTUALSCREEN);
            let (ox, oy) = compute_background_window_origin(vx, vy, vw);

            let style = GetWindowLongW(hwnd.0, GWL_STYLE);
            let ex_style = GetWindowLongW(hwnd.0, GWL_EXSTYLE);
            let (next_style, next_ex_style) = compute_background_window_styles(style, ex_style);
            let _ = SetWindowLongW(hwnd.0, GWL_STYLE, next_style);
            let _ = SetWindowLongW(hwnd.0, GWL_EXSTYLE, next_ex_style);

            let hwnd_bottom = 1isize as *mut c_void;
            let _ = SetWindowPos(
                hwnd.0,
                hwnd_bottom,
                ox,
                oy,
                target_w,
                target_h,
                SWP_NOACTIVATE | SWP_FRAMECHANGED | SWP_SHOWWINDOW,
            );

            let mut rect = RECT::default();
            let got_rect = GetClientRect(hwnd.0, &mut rect) != 0
                && (rect.right - rect.left) > 0
                && (rect.bottom - rect.top) > 0;
            let final_rect = if got_rect {
                rect
            } else {
                RECT {
                    left: 0,
                    top: 0,
                    right: target_w,
                    bottom: target_h,
                }
            };
            (ox, oy, final_rect)
        };

        let _ = win.set_skip_taskbar(true);
        let _ = win.with_webview(move |platform_wv| {
            let controller = platform_wv.controller();
            let _ = unsafe { controller.SetIsVisible(true) };
            let _ = unsafe { controller.SetBounds(client_rect) };
            let _ = unsafe { controller.NotifyParentWindowPositionChanged() };
        });

        log_trace(&format!(
            "Main window placed in background non-activating mode at ({offscreen_x}, {offscreen_y}) size={}x{}",
            target_w, target_h
        ));
    });
}

#[cfg(not(windows))]
pub fn present_background_window(_window: &tauri::WebviewWindow) {}

/// Builds a consistent `kite:window-state` event payload. A focused, non-minimized
/// window is always treated as visible (`hidden: false`) so close-to-tray throttling
/// can never remain stuck after single-instance, hotkey, or taskbar activation.
pub fn build_window_state_payload(
    visible: bool,
    minimized: bool,
    focused: bool,
    scale_factor: Option<f64>,
) -> serde_json::Value {
    let hidden = if focused && !minimized {
        false
    } else {
        !visible
    };
    let mut payload = serde_json::json!({
        "hidden": hidden,
        "minimized": minimized,
        "focused": focused,
    });
    if let Some(sf) = scale_factor {
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("scaleFactor".to_string(), serde_json::json!(sf));
        }
    }
    payload
}

/// Reveals and focuses the main window without unmaximizing an already-visible
/// maximized window on Windows (`unminimize` runs only when actually minimized).
/// When `ensure_maximized` is true (initial startup / post-update launch),
/// guarantees the window opens maximized.
pub fn present_main_window(window: &tauri::WebviewWindow, ensure_maximized: bool) {
    use tauri::Emitter;
    if is_background_window_mode() {
        present_background_window(window);
        return;
    }
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    if ensure_maximized && !window.is_maximized().unwrap_or(false) {
        let _ = window.maximize();
    }
    let _ = window.show();
    let _ = window.set_focus();
    let _ = window.emit(
        "kite:window-state",
        serde_json::json!({
            "hidden": false,
            "minimized": false,
            "focused": true,
            "powerState": crate::app_lifecycle::detect_power_state(),
        }),
    );
    let _ = window.emit("kite:window-resumed", serde_json::json!({}));
}

/// Returns true when the OS global Companion hotkey should raise/focus the main
/// window instead of treating the window as already focused for an in-place toggle.
pub fn should_present_on_companion_hotkey(
    is_visible: bool,
    is_minimized: bool,
    is_focused: bool,
) -> bool {
    !(is_visible && !is_minimized && is_focused)
}

#[tauri::command]
pub fn app_window_minimize(window: tauri::Window) {
    use tauri::Emitter;
    let _ = window.minimize();
    let _ = window.emit(
        "kite:window-state",
        serde_json::json!({ "minimized": true, "focused": false }),
    );
}

#[tauri::command]
pub fn app_window_toggle_maximize(window: tauri::Window) {
    if is_background_window_mode() {
        return;
    }
    if let Ok(max) = window.is_maximized() {
        if max {
            let _ = window.unmaximize();
        } else {
            let _ = window.maximize();
        }
    }
}

#[tauri::command]
pub fn app_window_close(window: tauri::Window) {
    log_trace("Invoked: app_window_close()");
    // CloseRequested decides whether to hide to tray (keeping daemon channels warm) or detach & close.
    let _ = window.close();
}

#[tauri::command]
pub fn app_window_start_dragging(window: tauri::Window) {
    let _ = window.start_dragging();
}

#[tauri::command]
pub fn app_window_is_maximized(window: tauri::Window) -> bool {
    window.is_maximized().unwrap_or(false)
}

#[tauri::command]
pub fn app_window_ready(window: tauri::WebviewWindow) {
    let revealed = reveal_main_window_once(&window);
    log_trace(&format!(
        "Invoked: app_window_ready() -> revealed={}",
        revealed
    ));
}

// ---------------------------------------------------------------------------
// S8 — OS-Level Global Companion Shortcut (`Alt+Space` default)
// ---------------------------------------------------------------------------

pub const DEFAULT_COMPANION_SHORTCUT: &str = "Alt+Space";
pub const COMPANION_HOTKEY_EVENT: &str = "kite:companion-global-hotkey";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedGlobalShortcut {
    pub normalized: String,
    pub modifiers: u32,
    pub vk: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanionShortcutRegistrationStatus {
    pub shortcut: String,
    pub registered: bool,
    pub supported: bool,
    pub fallback: String,
    pub error: Option<String>,
}

struct GlobalShortcutRuntimeState {
    shortcut: String,
    registered: bool,
    app_handle: Option<tauri::AppHandle>,
    #[cfg(windows)]
    thread_id: Option<u32>,
    #[cfg(windows)]
    join_handle: Option<std::thread::JoinHandle<()>>,
}

static SHORTCUT_STATE: OnceLock<Mutex<GlobalShortcutRuntimeState>> = OnceLock::new();

fn shortcut_state() -> &'static Mutex<GlobalShortcutRuntimeState> {
    SHORTCUT_STATE.get_or_init(|| {
        Mutex::new(GlobalShortcutRuntimeState {
            shortcut: DEFAULT_COMPANION_SHORTCUT.to_string(),
            registered: false,
            app_handle: None,
            #[cfg(windows)]
            thread_id: None,
            #[cfg(windows)]
            join_handle: None,
        })
    })
}

const MOD_ALT_FLAG: u32 = 0x0001;
const MOD_CONTROL_FLAG: u32 = 0x0002;
const MOD_SHIFT_FLAG: u32 = 0x0004;
const MOD_WIN_FLAG: u32 = 0x0008;
const MOD_NOREPEAT_FLAG: u32 = 0x4000;

pub fn parse_global_shortcut(spec: &str) -> Result<ParsedGlobalShortcut, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Err("Shortcut cannot be empty".to_string());
    }

    let mut modifiers: u32 = 0;
    let mut mod_labels: Vec<&'static str> = Vec::new();
    let mut key_vk: Option<u32> = None;
    let mut key_label: Option<String> = None;

    for raw_part in trimmed.split('+') {
        let part = raw_part.trim();
        if part.is_empty() {
            continue;
        }
        let lower = part.to_ascii_lowercase();
        match lower.as_str() {
            "alt" | "option" => {
                if modifiers & MOD_ALT_FLAG == 0 {
                    modifiers |= MOD_ALT_FLAG;
                    mod_labels.push("Alt");
                }
            }
            "ctrl" | "control" => {
                if modifiers & MOD_CONTROL_FLAG == 0 {
                    modifiers |= MOD_CONTROL_FLAG;
                    mod_labels.push("Ctrl");
                }
            }
            "shift" => {
                if modifiers & MOD_SHIFT_FLAG == 0 {
                    modifiers |= MOD_SHIFT_FLAG;
                    mod_labels.push("Shift");
                }
            }
            "meta" | "win" | "super" | "cmd" => {
                if modifiers & MOD_WIN_FLAG == 0 {
                    modifiers |= MOD_WIN_FLAG;
                    mod_labels.push("Meta");
                }
            }
            _ => {
                if key_vk.is_some() {
                    return Err(format!("Multiple primary keys in shortcut '{spec}'"));
                }
                let (vk, label) = parse_primary_key(&lower)?;
                key_vk = Some(vk);
                key_label = Some(label);
            }
        }
    }

    let vk = key_vk.ok_or_else(|| format!("Shortcut '{spec}' is missing a primary key"))?;
    let label = key_label.unwrap_or_default();
    if modifiers == 0 && !(0x70..=0x7B).contains(&vk) {
        return Err(format!(
            "Shortcut '{spec}' must include a modifier (Alt, Ctrl, Shift, or Meta)"
        ));
    }

    let mut parts: Vec<String> = mod_labels.into_iter().map(str::to_string).collect();
    parts.push(label);

    Ok(ParsedGlobalShortcut {
        normalized: parts.join("+"),
        modifiers: modifiers | MOD_NOREPEAT_FLAG,
        vk,
    })
}

fn parse_primary_key(lower: &str) -> Result<(u32, String), String> {
    match lower {
        "space" | "spacebar" => Ok((0x20, "Space".to_string())),
        "enter" | "return" => Ok((0x0D, "Enter".to_string())),
        "tab" => Ok((0x09, "Tab".to_string())),
        "esc" | "escape" => Ok((0x1B, "Escape".to_string())),
        _ if lower.len() == 1 => {
            let ch = lower.chars().next().unwrap();
            if ch.is_ascii_alphanumeric() {
                let upper = ch.to_ascii_uppercase();
                Ok((upper as u32, upper.to_string()))
            } else {
                Err(format!("Unsupported key '{lower}'"))
            }
        }
        _ if lower.starts_with("key") && lower.len() == 4 => {
            let ch = lower.chars().nth(3).unwrap();
            if ch.is_ascii_alphabetic() {
                let upper = ch.to_ascii_uppercase();
                Ok((upper as u32, upper.to_string()))
            } else {
                Err(format!("Unsupported key '{lower}'"))
            }
        }
        _ if lower.starts_with('f') && lower.len() >= 2 && lower.len() <= 3 => {
            let num: u32 = lower[1..]
                .parse()
                .map_err(|_| format!("Unsupported function key '{lower}'"))?;
            if (1..=12).contains(&num) {
                Ok((0x6F + num, format!("F{num}")))
            } else {
                Err(format!("Unsupported function key '{lower}'"))
            }
        }
        _ => Err(format!("Unsupported key '{lower}'")),
    }
}

#[cfg(windows)]
mod win_hotkey {
    use super::{COMPANION_HOTKEY_EVENT, ParsedGlobalShortcut};
    use std::ffi::c_void;
    use std::sync::mpsc;
    use tauri::{Emitter, Manager};

    const HOTKEY_ID: i32 = 0x4B49; // "KI"
    const WM_HOTKEY: u32 = 0x0312;
    const WM_QUIT: u32 = 0x0012;

    #[repr(C)]
    #[derive(Default)]
    struct Point {
        x: i32,
        y: i32,
    }

    #[repr(C)]
    #[derive(Default)]
    struct Msg {
        hwnd: *mut c_void,
        message: u32,
        wparam: usize,
        lparam: isize,
        time: u32,
        pt: Point,
    }

    #[link(name = "user32")]
    extern "system" {
        fn RegisterHotKey(hwnd: *mut c_void, id: i32, fs_modifiers: u32, vk: u32) -> i32;
        fn UnregisterHotKey(hwnd: *mut c_void, id: i32) -> i32;
        fn GetMessageW(lp_msg: *mut Msg, hwnd: *mut c_void, min: u32, max: u32) -> i32;
        fn PostThreadMessageW(id_thread: u32, msg: u32, wparam: usize, lparam: isize) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentThreadId() -> u32;
        fn GetLastError() -> u32;
    }

    pub fn post_quit_to_thread(thread_id: u32) {
        unsafe {
            let _ = PostThreadMessageW(thread_id, WM_QUIT, 0, 0);
        }
    }

    pub fn spawn_hotkey_listener(
        app: tauri::AppHandle,
        parsed: ParsedGlobalShortcut,
    ) -> Result<(u32, std::thread::JoinHandle<()>), String> {
        let (tx, rx) = mpsc::channel::<Result<u32, String>>();
        let shortcut_label = parsed.normalized.clone();

        let join_handle = std::thread::Builder::new()
            .name("kite-companion-hotkey".to_string())
            .spawn(move || unsafe {
                let tid = GetCurrentThreadId();
                let ok = RegisterHotKey(
                    std::ptr::null_mut(),
                    HOTKEY_ID,
                    parsed.modifiers,
                    parsed.vk,
                );
                if ok == 0 {
                    let err = GetLastError();
                    let _ = tx.send(Err(format!("hotkey_in_use (win32 error {err})")));
                    return;
                }
                let _ = tx.send(Ok(tid));

                let mut msg = Msg::default();
                while GetMessageW(&mut msg as *mut Msg, std::ptr::null_mut(), 0, 0) > 0 {
                    if msg.message == WM_HOTKEY && msg.wparam == HOTKEY_ID as usize {
                        let mut was_focused = false;
                        if let Some(w) = app.get_webview_window("main") {
                            let visible = w.is_visible().unwrap_or(false);
                            let minimized = w.is_minimized().unwrap_or(false);
                            let focused = w.is_focused().unwrap_or(false);
                            was_focused = !super::should_present_on_companion_hotkey(
                                visible,
                                minimized,
                                focused,
                            );
                            if !was_focused {
                                super::present_main_window(&w, false);
                            }
                        }
                        let _ = app.emit(
                            COMPANION_HOTKEY_EVENT,
                            serde_json::json!({
                                "shortcut": shortcut_label,
                                "source": "os-global-hotkey",
                                "wasFocused": was_focused,
                            }),
                        );
                    }
                }

                let _ = UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
            })
            .map_err(|e| format!("Failed to spawn hotkey listener thread: {e}"))?;

        match rx.recv() {
            Ok(Ok(tid)) => Ok((tid, join_handle)),
            Ok(Err(err)) => {
                let _ = join_handle.join();
                Err(err)
            }
            Err(_) => {
                let _ = join_handle.join();
                Err("Hotkey listener exited before reporting status".to_string())
            }
        }
    }
}

fn stop_existing_hotkey_listener_locked(state: &mut GlobalShortcutRuntimeState) {
    #[cfg(windows)]
    {
        if let Some(tid) = state.thread_id.take() {
            win_hotkey::post_quit_to_thread(tid);
        }
        if let Some(handle) = state.join_handle.take() {
            let _ = handle.join();
        }
    }
    state.registered = false;
}

pub fn init_companion_global_shortcut(app: tauri::AppHandle) {
    {
        let mut state = shortcut_state().lock().unwrap();
        state.app_handle = Some(app.clone());
    }
    if is_background_window_mode() {
        log_trace("Skipping OS global shortcut registration in background window mode");
        return;
    }
    let _ = apply_companion_global_shortcut(DEFAULT_COMPANION_SHORTCUT, Some(app));
}

fn apply_companion_global_shortcut(
    spec: &str,
    app_override: Option<tauri::AppHandle>,
) -> CompanionShortcutRegistrationStatus {
    let parsed = match parse_global_shortcut(spec) {
        Ok(p) => p,
        Err(err) => {
            return CompanionShortcutRegistrationStatus {
                shortcut: spec.to_string(),
                registered: false,
                supported: cfg!(windows),
                fallback: "window-local".to_string(),
                error: Some(err),
            };
        }
    };

    let mut state = shortcut_state().lock().unwrap();
    if let Some(app) = app_override {
        state.app_handle = Some(app);
    }
    stop_existing_hotkey_listener_locked(&mut state);
    state.shortcut = parsed.normalized.clone();

    #[cfg(windows)]
    {
        if let Some(app) = state.app_handle.clone() {
            match win_hotkey::spawn_hotkey_listener(app, parsed.clone()) {
                Ok((tid, handle)) => {
                    state.thread_id = Some(tid);
                    state.join_handle = Some(handle);
                    state.registered = true;
                    return CompanionShortcutRegistrationStatus {
                        shortcut: parsed.normalized,
                        registered: true,
                        supported: true,
                        fallback: "os-global".to_string(),
                        error: None,
                    };
                }
                Err(err) => {
                    return CompanionShortcutRegistrationStatus {
                        shortcut: parsed.normalized,
                        registered: false,
                        supported: true,
                        fallback: "window-local".to_string(),
                        error: Some(err),
                    };
                }
            }
        }
        return CompanionShortcutRegistrationStatus {
            shortcut: parsed.normalized,
            registered: false,
            supported: true,
            fallback: "window-local".to_string(),
            error: Some("app_handle_uninitialized".to_string()),
        };
    }

    #[cfg(not(windows))]
    {
        CompanionShortcutRegistrationStatus {
            shortcut: parsed.normalized,
            registered: false,
            supported: false,
            fallback: "window-local".to_string(),
            error: None,
        }
    }
}

#[tauri::command]
pub fn register_companion_global_shortcut(
    app: tauri::AppHandle,
    shortcut: Option<String>,
) -> CompanionShortcutRegistrationStatus {
    let spec = shortcut
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_COMPANION_SHORTCUT);
    apply_companion_global_shortcut(spec, Some(app))
}

#[tauri::command]
pub fn unregister_companion_global_shortcut() -> CompanionShortcutRegistrationStatus {
    let mut state = shortcut_state().lock().unwrap();
    stop_existing_hotkey_listener_locked(&mut state);
    CompanionShortcutRegistrationStatus {
        shortcut: state.shortcut.clone(),
        registered: false,
        supported: cfg!(windows),
        fallback: "window-local".to_string(),
        error: None,
    }
}

#[tauri::command]
pub fn get_companion_global_shortcut() -> CompanionShortcutRegistrationStatus {
    let state = shortcut_state().lock().unwrap();
    CompanionShortcutRegistrationStatus {
        shortcut: state.shortcut.clone(),
        registered: state.registered,
        supported: cfg!(windows),
        fallback: if state.registered {
            "os-global".to_string()
        } else {
            "window-local".to_string()
        },
        error: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_valid_global_shortcuts_and_normalizes_modifiers() {
        let alt_space = parse_global_shortcut("alt + space").expect("Alt+Space should parse");
        assert_eq!(alt_space.normalized, "Alt+Space");
        assert_eq!(alt_space.vk, 0x20);
        assert_eq!(alt_space.modifiers, MOD_ALT_FLAG | MOD_NOREPEAT_FLAG);

        let ctrl_shift_k = parse_global_shortcut("Control+Shift+k").expect("Ctrl+Shift+K should parse");
        assert_eq!(ctrl_shift_k.normalized, "Ctrl+Shift+K");
        assert_eq!(ctrl_shift_k.vk, 'K' as u32);
        assert_eq!(
            ctrl_shift_k.modifiers,
            MOD_CONTROL_FLAG | MOD_SHIFT_FLAG | MOD_NOREPEAT_FLAG
        );

        let f9 = parse_global_shortcut("F9").expect("Standalone F9 should parse");
        assert_eq!(f9.normalized, "F9");
        assert_eq!(f9.vk, 0x78);
    }

    #[test]
    fn rejects_empty_modifierless_or_multi_key_shortcuts() {
        assert!(parse_global_shortcut("").is_err());
        assert!(parse_global_shortcut("Alt+").is_err());
        assert!(parse_global_shortcut("Space").is_err());
        assert!(parse_global_shortcut("Alt+Ctrl+K+M").is_err());
    }

    #[test]
    fn get_companion_global_shortcut_reports_default_status_safely() {
        let status = get_companion_global_shortcut();
        assert!(!status.shortcut.is_empty());
        assert!(!status.fallback.is_empty());
    }

    #[test]
    fn companion_hotkey_presents_window_only_when_hidden_minimized_or_unfocused() {
        assert!(!should_present_on_companion_hotkey(true, false, true));
        assert!(should_present_on_companion_hotkey(true, false, false));
        assert!(should_present_on_companion_hotkey(true, true, true));
        assert!(should_present_on_companion_hotkey(false, false, true));
        assert!(should_present_on_companion_hotkey(false, false, false));
    }

    #[test]
    fn debug_tauri_context_preserves_borderless_main_window_config() {
        let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
        let config = context.config();
        let main_window = config
            .app
            .windows
            .iter()
            .find(|w| w.label == "main")
            .expect("main window config must exist");

        assert!(
            !main_window.decorations,
            "main window must keep decorations=false so OS titlebar does not stack above custom TitleBar"
        );
        assert_eq!(main_window.width, 1400.0);
        assert_eq!(main_window.height, 900.0);
        assert!(main_window.center);
        assert!(
            !main_window.visible,
            "main window must start hidden (visible=false) until first paint to avoid white flash"
        );
        assert!(
            main_window.maximized,
            "main window must launch maximized by default so cold launches and post-update restarts open expanded"
        );
        let bg = main_window
            .background_color
            .as_ref()
            .expect("main window must configure a dark backgroundColor");
        assert_eq!(
            (bg.0, bg.1, bg.2, bg.3),
            (0x14, 0x14, 0x14, 0xff),
            "main window backgroundColor must match #141414"
        );

        if cfg!(debug_assertions) {
            assert_eq!(config.product_name.as_deref(), Some("Kite Code (Dev)"));
            assert_eq!(config.identifier, "dev.kite.code.dev");
        }
    }

    #[test]
    fn reveal_claim_is_idempotent() {
        let flag = AtomicBool::new(false);
        assert!(try_claim_reveal(&flag));
        assert!(!try_claim_reveal(&flag));
        assert!(!try_claim_reveal(&flag));
    }

    #[test]
    fn parses_background_window_env_flags() {
        assert!(!parse_background_window_env(None));
        assert!(!parse_background_window_env(Some("")));
        assert!(!parse_background_window_env(Some("0")));
        assert!(!parse_background_window_env(Some("false")));
        assert!(parse_background_window_env(Some("1")));
        assert!(parse_background_window_env(Some(" true ")));
        assert!(parse_background_window_env(Some("YES")));
        assert!(parse_background_window_env(Some("On")));
    }

    #[test]
    fn computes_offscreen_background_origin_across_monitor_topologies() {
        let cases = [
            (0, 0, 1920),
            (0, 0, 3840),
            (-1920, 0, 3840),
            (0, -1080, 2560),
        ];
        for (vx, vy, vw) in cases {
            let (ox, oy) = compute_background_window_origin(vx, vy, vw);
            assert!(
                ox >= vx + vw + 200,
                "origin x={ox} must lie beyond virtual desktop right edge {}",
                vx + vw
            );
            assert_eq!(oy, vy);
            assert!(
                (ox - -32000).abs() > 1000 && (oy - -32000).abs() > 1000,
                "origin ({ox}, {oy}) must avoid Windows -32000 minimized sentinel"
            );
        }

        let fallback = compute_background_window_origin(0, 0, 0);
        assert_eq!(fallback, (4096, 0));
    }

    #[test]
    fn background_window_styles_strip_maximize_and_taskbar_and_block_activation() {
        const WS_MAXIMIZE: i32 = 0x0100_0000;
        const WS_CAPTION: i32 = 0x00C0_0000;
        const WS_EX_TOOLWINDOW: i32 = 0x0000_0080;
        const WS_EX_APPWINDOW: i32 = 0x0004_0000;
        const WS_EX_NOACTIVATE: i32 = 0x0800_0000;

        let (next_style, next_ex) =
            compute_background_window_styles(WS_CAPTION | WS_MAXIMIZE, WS_EX_APPWINDOW);
        assert_eq!(next_style & WS_MAXIMIZE, 0);
        assert_ne!(next_style & WS_CAPTION, 0);
        assert_eq!(next_ex & WS_EX_APPWINDOW, 0);
        assert_ne!(next_ex & WS_EX_TOOLWINDOW, 0);
        assert_ne!(next_ex & WS_EX_NOACTIVATE, 0);
    }

    #[test]
    fn window_state_payload_clears_hidden_when_visible_or_focused() {
        let focused = build_window_state_payload(false, false, true, None);
        assert_eq!(focused["hidden"], serde_json::json!(false));
        assert_eq!(focused["minimized"], serde_json::json!(false));
        assert_eq!(focused["focused"], serde_json::json!(true));
        assert!(focused.get("scaleFactor").is_none());

        let hidden = build_window_state_payload(false, false, false, None);
        assert_eq!(hidden["hidden"], serde_json::json!(true));

        let scaled = build_window_state_payload(true, false, true, Some(1.25));
        assert_eq!(scaled["hidden"], serde_json::json!(false));
        assert_eq!(scaled["scaleFactor"], serde_json::json!(1.25));
    }
}
