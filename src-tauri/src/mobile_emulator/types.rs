//! Shared types, settings, and platform backend contract for Kite Code's native Mobile Emulator.

use serde::{Deserialize, Serialize};

pub const SCRCPY_SERVER_VERSION: &str = "2.4";
pub const SCRCPY_DEVICE_JAR_PATH: &str = "/data/local/tmp/scrcpy-server.jar";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobileOpeningMode {
    LastUsed,
    Ask,
    Specific,
}

impl Default for MobileOpeningMode {
    fn default() -> Self {
        Self::LastUsed
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobileFrameMode {
    Bezel,
    Frameless,
}

impl Default for MobileFrameMode {
    fn default() -> Self {
        Self::Bezel
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobilePerformancePreset {
    /// 960px max dimension, 30 FPS, 4 Mbps — lowest CPU/GPU overhead on constrained hosts.
    Lite,
    /// 1280px max dimension, 60 FPS, 8 Mbps — crisp and responsive default.
    Balanced,
    /// 1600px max dimension, 60 FPS, 12 Mbps — maximum visual detail.
    Crisp,
}

impl Default for MobilePerformancePreset {
    fn default() -> Self {
        Self::Balanced
    }
}

impl MobilePerformancePreset {
    pub fn stream_params(self) -> (u32, u32, u32) {
        match self {
            Self::Lite => (960, 30, 4_000_000),
            Self::Balanced => (1280, 60, 8_000_000),
            Self::Crisp => (1600, 60, 12_000_000),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MobileOrientation {
    Portrait,
    LandscapeLeft,
    PortraitUpsideDown,
    LandscapeRight,
}

impl MobileOrientation {
    pub fn user_rotation_value(self) -> u8 {
        match self {
            Self::Portrait => 0,
            Self::LandscapeLeft => 1,
            Self::PortraitUpsideDown => 2,
            Self::LandscapeRight => 3,
        }
    }

    pub fn from_str_lossy(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "portrait" | "0" => Some(Self::Portrait),
            "landscape_left" | "landscape-left" | "landscape" | "1" => Some(Self::LandscapeLeft),
            "portrait_upside_down" | "portrait-upside-down" | "2" => {
                Some(Self::PortraitUpsideDown)
            }
            "landscape_right" | "landscape-right" | "3" => Some(Self::LandscapeRight),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobilePlatformKind {
    Android,
    Ios,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobileDeviceKind {
    Avd,
    Physical,
    Emulator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobileDeviceState {
    Online,
    Shutdown,
    Offline,
    Unauthorized,
    Booting,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileDeviceInfo {
    /// Serial (e.g. `emulator-5554`, USB serial) when online, or AVD name when shutdown.
    pub id: String,
    pub name: String,
    pub platform: MobilePlatformKind,
    pub kind: MobileDeviceKind,
    pub state: MobileDeviceState,
    pub is_available: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avd_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub api_level: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub android_version: Option<String>,
    pub owned_by_kite: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileAvailability {
    pub android_sdk_found: bool,
    pub adb_found: bool,
    pub emulator_found: bool,
    pub scrcpy_cached: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sdk_root: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub adb_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub emulator_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub ios_supported: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileEmulatorSettings {
    #[serde(default)]
    pub opening_mode: MobileOpeningMode,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_device_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_used_device_id: Option<String>,
    #[serde(default)]
    pub frame_mode: MobileFrameMode,
    #[serde(default)]
    pub performance_preset: MobilePerformancePreset,
    #[serde(default = "default_true")]
    pub clipboard_autosync: bool,
    #[serde(default = "default_true")]
    pub shutdown_owned_avds_on_quit: bool,
    #[serde(default)]
    pub allow_multiple_emulators: bool,
}

fn default_true() -> bool {
    true
}

impl Default for MobileEmulatorSettings {
    fn default() -> Self {
        Self {
            opening_mode: MobileOpeningMode::LastUsed,
            default_device_id: None,
            last_used_device_id: None,
            frame_mode: MobileFrameMode::Bezel,
            performance_preset: MobilePerformancePreset::Balanced,
            clipboard_autosync: true,
            shutdown_owned_avds_on_quit: true,
            allow_multiple_emulators: false,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileAttachResult {
    pub serial: String,
    pub device_id: String,
    pub display_name: String,
    pub platform: MobilePlatformKind,
    pub ws_url: String,
    pub stream_key: String,
    pub width: u32,
    pub height: u32,
    pub codec_id: String,
    pub uhid_keyboard: bool,
    pub owned_by_kite: bool,
    pub reused_stream: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileGesturePoint {
    pub kind: MobileGesturePointKind,
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MobileGesturePointKind {
    Begin,
    Move,
    End,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MobileActionResponse {
    pub ok: bool,
    pub action: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub serial: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub via: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}

/// Extensible platform backend contract so future iOS Simulator support plugs in cleanly
/// alongside the native Android backend without changing UI or IPC orchestration.
pub trait MobileBackend: Send + Sync {
    fn platform(&self) -> MobilePlatformKind;
    fn is_supported_on_host(&self) -> bool;
}
