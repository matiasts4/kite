//! Native Mobile Emulator manager coordinating Android SDK, headless AVDs, scrcpy sessions,
//! authenticated loopback WebSocket streaming, settings persistence, and clean process teardown.

pub mod actions;
pub mod avd;
pub mod commands;
pub mod h264_sps;
pub mod scrcpy_download;
pub mod scrcpy_protocol;
pub mod scrcpy_session;
pub mod sdk;
pub mod stream_server;
pub mod types;

use actions::{
    capture_screenshot, install_or_push_file, manage_permissions, open_url, press_button,
    rotate_device, run_gesture_normalized, shake_device, tap_normalized, toggle_soft_keyboard,
    type_text,
};
use avd::{ensure_android_device_ready, shutdown_emulator_serial, shutdown_emulator_serial_blocking};
use scrcpy_download::{ensure_scrcpy_server_jar, is_scrcpy_server_cached};
use scrcpy_protocol::ScrcpyTouchAction;
use scrcpy_session::ScrcpySession;
use sdk::{check_availability, discover_android_sdk, list_mobile_devices, AndroidSdkPaths};
use stream_server::MobileStreamServer;
use types::{
    MobileActionResponse, MobileAttachResult, MobileAvailability, MobileBackend, MobileDeviceInfo,
    MobileEmulatorSettings, MobileGesturePoint, MobileOrientation, MobilePlatformKind,
};

use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};
use tokio::sync::Mutex as AsyncMutex;

pub struct AndroidMobileBackend;

impl MobileBackend for AndroidMobileBackend {
    fn platform(&self) -> MobilePlatformKind {
        MobilePlatformKind::Android
    }

    fn is_supported_on_host(&self) -> bool {
        true
    }
}

pub struct MobileEmulatorManager {
    sessions: Arc<Mutex<HashMap<String, Arc<ScrcpySession>>>>,
    owned_avds: Mutex<HashSet<String>>,
    owned_serials: Mutex<HashSet<String>>,
    settings: Mutex<MobileEmulatorSettings>,
    stream_server: AsyncMutex<Option<Arc<MobileStreamServer>>>,
    attach_lock: AsyncMutex<()>,
}

fn settings_file_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("mobile-emulator-settings.json")
}

fn load_persisted_settings() -> MobileEmulatorSettings {
    let path = settings_file_path();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return MobileEmulatorSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

fn save_persisted_settings(settings: &MobileEmulatorSettings) -> Result<(), String> {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed creating settings dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| format!("Failed serializing mobile emulator settings: {e}"))?;
    std::fs::write(path, json).map_err(|e| format!("Failed writing mobile emulator settings: {e}"))
}

impl MobileEmulatorManager {
    fn new() -> Self {
        Self {
            sessions: Arc::new(Mutex::new(HashMap::new())),
            owned_avds: Mutex::new(HashSet::new()),
            owned_serials: Mutex::new(HashSet::new()),
            settings: Mutex::new(load_persisted_settings()),
            stream_server: AsyncMutex::new(None),
            attach_lock: AsyncMutex::new(()),
        }
    }

    pub fn availability(&self) -> MobileAvailability {
        check_availability(is_scrcpy_server_cached())
    }

    pub fn get_settings(&self) -> MobileEmulatorSettings {
        self.settings
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn update_settings(&self, next: MobileEmulatorSettings) -> Result<MobileEmulatorSettings, String> {
        save_persisted_settings(&next)?;
        if let Ok(mut guard) = self.settings.lock() {
            *guard = next.clone();
        }
        Ok(next)
    }

    fn note_last_used_device(&self, id: &str) {
        let updated = {
            let Ok(mut guard) = self.settings.lock() else {
                return;
            };
            if guard.last_used_device_id.as_deref() == Some(id) {
                return;
            }
            guard.last_used_device_id = Some(id.to_string());
            guard.clone()
        };
        let _ = save_persisted_settings(&updated);
    }

    pub async fn list_devices(&self) -> Result<Vec<MobileDeviceInfo>, String> {
        let Some(sdk) = discover_android_sdk() else {
            return Ok(Vec::new());
        };
        let owned = self
            .owned_avds
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let owned_serials = self
            .owned_serials
            .lock()
            .map(|g| g.clone())
            .unwrap_or_default();
        let mut combined = owned;
        combined.extend(owned_serials);
        list_mobile_devices(&sdk, &combined).await
    }

    async fn ensure_stream_server(&self) -> Result<Arc<MobileStreamServer>, String> {
        let mut guard = self.stream_server.lock().await;
        if let Some(existing) = guard.as_ref() {
            return Ok(existing.clone());
        }
        let server = MobileStreamServer::start(self.sessions.clone()).await?;
        *guard = Some(server.clone());
        Ok(server)
    }

    fn live_session_for_serial(&self, serial: &str) -> Option<Arc<ScrcpySession>> {
        let mut map = self.sessions.lock().ok()?;
        let found = map.get(serial).cloned()?;
        if found.is_closed() {
            map.remove(serial);
            return None;
        }
        Some(found)
    }

    pub async fn attach_device(
        &self,
        device_or_avd: Option<String>,
        cold_boot: bool,
    ) -> Result<MobileAttachResult, String> {
        let _attach_guard = self.attach_lock.lock().await;
        let sdk = discover_android_sdk().ok_or_else(|| {
            "Android SDK not found. Install Android Studio or platform-tools and set ANDROID_HOME."
                .to_string()
        })?;
        let settings = self.get_settings();

        let target = match device_or_avd
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(explicit) => explicit.to_string(),
            None => self.resolve_default_target(&sdk, &settings).await?,
        };

        let boot = ensure_android_device_ready(
            &sdk,
            &target,
            settings.allow_multiple_emulators,
            cold_boot,
        )
        .await?;

        if boot.freshly_booted {
            if let Ok(mut guard) = self.owned_serials.lock() {
                guard.insert(boot.serial.clone());
            }
            if let Some(ref avd_name) = boot.avd_name {
                if let Ok(mut guard) = self.owned_avds.lock() {
                    guard.insert(avd_name.clone());
                }
            }
        }

        let server = self.ensure_stream_server().await?;
        let owned_by_kite = self
            .owned_serials
            .lock()
            .map(|g| g.contains(&boot.serial))
            .unwrap_or(false);

        // Reuse existing live stream when preset matches so moving between RightDock and
        // Workbench splits reconnects instantaneously with zero scrcpy restart.
        if let Some(existing) = self.live_session_for_serial(&boot.serial) {
            if existing.preset == settings.performance_preset {
                let size = existing.current_video_size();
                let display_name = boot.avd_name.clone().unwrap_or_else(|| boot.serial.clone());
                self.note_last_used_device(boot.avd_name.as_deref().unwrap_or(&boot.serial));
                return Ok(MobileAttachResult {
                    serial: boot.serial.clone(),
                    device_id: boot.avd_name.unwrap_or_else(|| boot.serial.clone()),
                    display_name,
                    platform: MobilePlatformKind::Android,
                    ws_url: server.build_ws_url(&boot.serial),
                    stream_key: existing.stream_key.clone(),
                    width: size.width,
                    height: size.height,
                    codec_id: "h264".into(),
                    uhid_keyboard: existing.uhid_keyboard,
                    owned_by_kite,
                    reused_stream: true,
                });
            }
            // Performance preset changed: restart stream cleanly with new encoding bounds.
            existing.close();
            if let Ok(mut map) = self.sessions.lock() {
                map.remove(&boot.serial);
            }
        }

        let jar_path = ensure_scrcpy_server_jar().await?;
        let session = ScrcpySession::start(
            sdk,
            boot.serial.clone(),
            &jar_path,
            settings.performance_preset,
            settings.clipboard_autosync,
        )
        .await?;

        let size = session.current_video_size();
        let stream_key = session.stream_key.clone();
        let uhid_keyboard = session.uhid_keyboard;
        if let Ok(mut map) = self.sessions.lock() {
            map.insert(boot.serial.clone(), session);
        }

        let display_name = boot.avd_name.clone().unwrap_or_else(|| boot.serial.clone());
        self.note_last_used_device(boot.avd_name.as_deref().unwrap_or(&boot.serial));

        Ok(MobileAttachResult {
            serial: boot.serial.clone(),
            device_id: boot.avd_name.unwrap_or_else(|| boot.serial.clone()),
            display_name,
            platform: MobilePlatformKind::Android,
            ws_url: server.build_ws_url(&boot.serial),
            stream_key,
            width: size.width,
            height: size.height,
            codec_id: "h264".into(),
            uhid_keyboard,
            owned_by_kite,
            reused_stream: false,
        })
    }

    async fn resolve_default_target(
        &self,
        sdk: &AndroidSdkPaths,
        settings: &MobileEmulatorSettings,
    ) -> Result<String, String> {
        let devices = self.list_devices().await?;
        if let Some(online) = devices
            .iter()
            .find(|d| d.state == types::MobileDeviceState::Online)
        {
            return Ok(online.id.clone());
        }
        if let Some(preferred) = settings
            .default_device_id
            .as_deref()
            .or(settings.last_used_device_id.as_deref())
        {
            if devices
                .iter()
                .any(|d| d.id == preferred || d.avd_name.as_deref() == Some(preferred))
            {
                return Ok(preferred.to_string());
            }
        }
        if let Some(first) = devices.iter().find(|d| d.is_available) {
            return Ok(first.id.clone());
        }
        let _ = sdk;
        Err("No Android devices or AVDs available. Connect a device with USB debugging or create an AVD.".to_string())
    }

    pub fn detach_device(&self, serial: &str) -> bool {
        let removed = self
            .sessions
            .lock()
            .ok()
            .and_then(|mut map| map.remove(serial));
        if let Some(session) = removed {
            session.close();
            true
        } else {
            false
        }
    }

    pub async fn shutdown_device(&self, serial: &str) -> Result<(), String> {
        self.detach_device(serial);
        let sdk = discover_android_sdk()
            .ok_or_else(|| "Android SDK not found; cannot shut down emulator.".to_string())?;
        shutdown_emulator_serial(&sdk, serial).await?;
        if let Ok(mut guard) = self.owned_serials.lock() {
            guard.remove(serial);
        }
        Ok(())
    }

    pub async fn run_action(
        &self,
        serial: &str,
        action: &str,
        payload: serde_json::Value,
    ) -> Result<MobileActionResponse, String> {
        let sdk = discover_android_sdk()
            .ok_or_else(|| "Android SDK not found.".to_string())?;
        let session = self.live_session_for_serial(serial);

        match action.trim().to_ascii_lowercase().as_str() {
            "button" => {
                let name = payload
                    .get("name")
                    .or_else(|| payload.get("button"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action 'button' requires `name`.".to_string())?;
                press_button(&sdk, serial, session.as_ref(), name).await
            }
            "tap" => {
                let x = payload
                    .get("x")
                    .and_then(|v| v.as_f64())
                    .ok_or_else(|| "Action 'tap' requires numeric `x` (0..1).".to_string())?;
                let y = payload
                    .get("y")
                    .and_then(|v| v.as_f64())
                    .ok_or_else(|| "Action 'tap' requires numeric `y` (0..1).".to_string())?;
                tap_normalized(&sdk, serial, session.as_ref(), x, y).await
            }
            "gesture" => {
                let points: Vec<MobileGesturePoint> = serde_json::from_value(
                    payload
                        .get("points")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null),
                )
                .map_err(|e| format!("Invalid gesture points: {e}"))?;
                run_gesture_normalized(&sdk, serial, session.as_ref(), &points).await
            }
            "type" => {
                let text = payload
                    .get("text")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action 'type' requires `text`.".to_string())?;
                let paste = payload
                    .get("paste")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                type_text(&sdk, serial, session.as_ref(), text, paste).await
            }
            "rotate" => {
                let raw = payload
                    .get("orientation")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action 'rotate' requires `orientation`.".to_string())?;
                let orientation = MobileOrientation::from_str_lossy(raw)
                    .ok_or_else(|| format!("Unknown orientation '{raw}'."))?;
                rotate_device(&sdk, serial, orientation).await
            }
            "open_url" => {
                let url = payload
                    .get("url")
                    .or_else(|| payload.get("uri"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action 'open_url' requires `url`.".to_string())?;
                open_url(&sdk, serial, url).await
            }
            "shake" => shake_device(&sdk, serial).await,
            "toggle_soft_keyboard" => toggle_soft_keyboard(&sdk, serial).await,
            "permissions" => {
                let op = payload
                    .get("op")
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action 'permissions' requires `op` (grant|revoke|reset).".to_string())?;
                let pkg = payload.get("package").and_then(|v| v.as_str());
                let perm = payload.get("permission").and_then(|v| v.as_str());
                manage_permissions(&sdk, serial, op, pkg, perm).await
            }
            "install_apk" | "push_file" => {
                let path = payload
                    .get("path")
                    .or_else(|| payload.get("filePath"))
                    .and_then(|v| v.as_str())
                    .ok_or_else(|| "Action requires `path`.".to_string())?;
                let reinstall = payload
                    .get("reinstall")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                install_or_push_file(&sdk, serial, path, reinstall).await
            }
            "screenshot" => capture_screenshot(&sdk, serial).await,
            other => Err(format!("Unsupported mobile emulator action '{other}'.")),
        }
    }

    // --- Fast-path helpers called by `android_qa.rs` when a scrcpy stream is already live ---

    pub fn try_live_tap_native_px(&self, serial: &str, x: i32, y: i32, native_w: i32, native_h: i32) -> bool {
        let Some(sess) = self.live_session_for_serial(serial) else {
            return false;
        };
        if native_w <= 0 || native_h <= 0 {
            return false;
        }
        let norm_x = f64::from(x) / f64::from(native_w.max(1));
        let norm_y = f64::from(y) / f64::from(native_h.max(1));
        if !sess.send_touch_normalized(ScrcpyTouchAction::Down, norm_x, norm_y) {
            return false;
        }
        std::thread::sleep(std::time::Duration::from_millis(24));
        sess.send_touch_normalized(ScrcpyTouchAction::Up, norm_x, norm_y)
    }

    pub fn try_live_swipe_native_px(
        &self,
        serial: &str,
        x1: i32,
        y1: i32,
        x2: i32,
        y2: i32,
        native_w: i32,
        native_h: i32,
        duration_ms: u64,
    ) -> bool {
        let Some(sess) = self.live_session_for_serial(serial) else {
            return false;
        };
        if native_w <= 0 || native_h <= 0 {
            return false;
        }
        let steps = ((duration_ms / 16).clamp(4, 24)) as usize;
        let nx1 = f64::from(x1) / f64::from(native_w.max(1));
        let ny1 = f64::from(y1) / f64::from(native_h.max(1));
        let nx2 = f64::from(x2) / f64::from(native_w.max(1));
        let ny2 = f64::from(y2) / f64::from(native_h.max(1));
        if !sess.send_touch_normalized(ScrcpyTouchAction::Down, nx1, ny1) {
            return false;
        }
        let sleep_step = std::time::Duration::from_millis((duration_ms / (steps as u64)).max(8));
        for step in 1..steps {
            let t = (step as f64) / (steps as f64);
            let x = nx1 + (nx2 - nx1) * t;
            let y = ny1 + (ny2 - ny1) * t;
            std::thread::sleep(sleep_step);
            if !sess.send_touch_normalized(ScrcpyTouchAction::Move, x, y) {
                return false;
            }
        }
        std::thread::sleep(sleep_step);
        sess.send_touch_normalized(ScrcpyTouchAction::Up, nx2, ny2)
    }

    pub fn try_live_type_text(&self, serial: &str, text: &str) -> bool {
        let Some(sess) = self.live_session_for_serial(serial) else {
            return false;
        };
        sess.send_text(text, false)
    }

    pub fn try_live_keycode(&self, serial: &str, keycode: i32) -> bool {
        let Some(sess) = self.live_session_for_serial(serial) else {
            return false;
        };
        sess.tap_keycode(keycode, 0)
    }

    pub async fn dispatch_qa_action(
        &self,
        serial: &str,
        action: &str,
        request: &serde_json::Value,
    ) -> serde_json::Value {
        match self.run_action(serial, action, request.clone()).await {
            Ok(res) => serde_json::json!({
                "ok": res.ok,
                "action": res.action,
                "deviceSerial": serial,
                "via": res.via,
                "message": res.message,
            }),
            Err(err) => serde_json::json!({
                "ok": false,
                "action": action,
                "deviceSerial": serial,
                "error": err,
            }),
        }
    }

    pub fn shutdown_all(&self) {
        let sessions: Vec<Arc<ScrcpySession>> = self
            .sessions
            .lock()
            .map(|mut map| map.drain().map(|(_, s)| s).collect())
            .unwrap_or_default();
        for session in sessions {
            session.close();
        }
        let should_power_off = self
            .settings
            .lock()
            .map(|s| s.shutdown_owned_avds_on_quit)
            .unwrap_or(true);
        if should_power_off {
            let owned: Vec<String> = self
                .owned_serials
                .lock()
                .map(|mut set| set.drain().collect())
                .unwrap_or_default();
            if !owned.is_empty() {
                if let Some(sdk) = discover_android_sdk() {
                    for serial in owned {
                        shutdown_emulator_serial_blocking(&sdk, &serial);
                    }
                }
            }
        }
    }
}

pub fn manager() -> &'static MobileEmulatorManager {
    static MANAGER: OnceLock<MobileEmulatorManager> = OnceLock::new();
    MANAGER.get_or_init(MobileEmulatorManager::new)
}

/// Called from `main.rs` exit and Windows shutdown hooks to close streams and power off
/// only AVDs that Kite Code itself launched.
pub fn shutdown_all_mobile_emulators() {
    manager().shutdown_all();
}
