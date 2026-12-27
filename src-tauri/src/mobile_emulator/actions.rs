//! High-level Android device actions using live scrcpy control fast-path with transparent ADB fallback.

use super::scrcpy_protocol::ScrcpyTouchAction;
use super::scrcpy_session::ScrcpySession;
use super::sdk::{run_adb_text, run_tool, AndroidSdkPaths};
use super::types::{
    MobileActionResponse, MobileGesturePoint, MobileGesturePointKind, MobileOrientation,
};
use base64::Engine as _;
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

const GESTURE_STEP_DELAY_MS: u64 = 16;

fn ok_response(
    action: &str,
    serial: &str,
    via: &str,
    message: Option<String>,
) -> MobileActionResponse {
    MobileActionResponse {
        ok: true,
        action: action.into(),
        serial: Some(serial.into()),
        via: Some(via.into()),
        message,
        data_base64: None,
        file_path: None,
        width: None,
        height: None,
    }
}

/// Maps symbolic hardware/navigation button names to Android `KEYCODE_*` integers.
pub fn resolve_button_keycode(name: &str) -> Result<i32, String> {
    match name.trim().to_ascii_lowercase().as_str() {
        "home" => Ok(3),
        "back" => Ok(4),
        "recents" | "app_switch" | "overview" | "switcher" => Ok(187),
        "power" | "lock" | "side_button" => Ok(26),
        "volume_up" | "vol_up" => Ok(24),
        "volume_down" | "vol_down" => Ok(25),
        "menu" => Ok(82),
        "enter" | "return" => Ok(66),
        "delete" | "backspace" => Ok(67),
        "tab" => Ok(61),
        "escape" | "esc" => Ok(111),
        "paste" => Ok(279),
        other => other
            .parse::<i32>()
            .map_err(|_| format!("Unsupported mobile button '{other}'.")),
    }
}

pub fn validate_open_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("URL must be non-empty and <= 2048 characters.".to_string());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '\'' | '"' | ';' | '|' | '&' | '$' | '`' | '\\'))
    {
        return Err("URL contains unsupported shell control characters.".to_string());
    }
    if !trimmed.contains("://") {
        return Err("URL must include a scheme (e.g. https://... or myapp://...).".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn validate_android_identifier(val: &str, label: &str) -> Result<String, String> {
    let trimmed = val.trim();
    if trimmed.is_empty()
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(format!("Invalid Android {label} '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

pub async fn press_button(
    sdk: &AndroidSdkPaths,
    serial: &str,
    session: Option<&Arc<ScrcpySession>>,
    button_name: &str,
) -> Result<MobileActionResponse, String> {
    let keycode = resolve_button_keycode(button_name)?;
    if let Some(sess) = session {
        if sess.tap_keycode(keycode, 0) {
            return Ok(ok_response("button", serial, "scrcpy", Some(format!("Pressed {button_name}"))));
        }
    }
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "input".into(),
            "keyevent".into(),
            keycode.to_string(),
        ],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 {
        return Err(format!("adb keyevent failed: {}", stderr.trim()));
    }
    Ok(ok_response("button", serial, "adb", Some(format!("Pressed {button_name}"))))
}

pub async fn tap_normalized(
    sdk: &AndroidSdkPaths,
    serial: &str,
    session: Option<&Arc<ScrcpySession>>,
    norm_x: f64,
    norm_y: f64,
) -> Result<MobileActionResponse, String> {
    if let Some(sess) = session {
        if sess.send_touch_normalized(ScrcpyTouchAction::Down, norm_x, norm_y) {
            tokio::time::sleep(Duration::from_millis(24)).await;
            sess.send_touch_normalized(ScrcpyTouchAction::Up, norm_x, norm_y);
            return Ok(ok_response("tap", serial, "scrcpy", None));
        }
    }
    let (w, h) = query_display_size_adb(sdk, serial).await.unwrap_or((1080, 2400));
    let px = ((norm_x.clamp(0.0, 1.0)) * f64::from(w.saturating_sub(1))).round() as i32;
    let py = ((norm_y.clamp(0.0, 1.0)) * f64::from(h.saturating_sub(1))).round() as i32;
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "input".into(),
            "tap".into(),
            px.to_string(),
            py.to_string(),
        ],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 {
        return Err(format!("adb tap failed: {}", stderr.trim()));
    }
    Ok(ok_response("tap", serial, "adb", None))
}

pub async fn run_gesture_normalized(
    sdk: &AndroidSdkPaths,
    serial: &str,
    session: Option<&Arc<ScrcpySession>>,
    points: &[MobileGesturePoint],
) -> Result<MobileActionResponse, String> {
    if points.len() < 2 || points.len() > 64 {
        return Err("Gesture requires between 2 and 64 points.".to_string());
    }
    if let Some(sess) = session {
        let mut ok = true;
        for (idx, pt) in points.iter().enumerate() {
            let action = match pt.kind {
                MobileGesturePointKind::Begin => ScrcpyTouchAction::Down,
                MobileGesturePointKind::Move => ScrcpyTouchAction::Move,
                MobileGesturePointKind::End => ScrcpyTouchAction::Up,
            };
            if !sess.send_touch_normalized(action, pt.x, pt.y) {
                ok = false;
                break;
            }
            if idx + 1 < points.len() {
                tokio::time::sleep(Duration::from_millis(GESTURE_STEP_DELAY_MS)).await;
            }
        }
        if ok {
            return Ok(ok_response("gesture", serial, "scrcpy", None));
        }
    }
    let first = points.first().unwrap();
    let last = points.last().unwrap();
    let (w, h) = query_display_size_adb(sdk, serial).await.unwrap_or((1080, 2400));
    let x1 = ((first.x.clamp(0.0, 1.0)) * f64::from(w.saturating_sub(1))).round() as i32;
    let y1 = ((first.y.clamp(0.0, 1.0)) * f64::from(h.saturating_sub(1))).round() as i32;
    let x2 = ((last.x.clamp(0.0, 1.0)) * f64::from(w.saturating_sub(1))).round() as i32;
    let y2 = ((last.y.clamp(0.0, 1.0)) * f64::from(h.saturating_sub(1))).round() as i32;
    let duration_ms = ((points.len() as u64) * GESTURE_STEP_DELAY_MS).clamp(120, 900);
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "input".into(),
            "swipe".into(),
            x1.to_string(),
            y1.to_string(),
            x2.to_string(),
            y2.to_string(),
            duration_ms.to_string(),
        ],
        Duration::from_secs(12),
    )
    .await?;
    if code != 0 {
        return Err(format!("adb swipe failed: {}", stderr.trim()));
    }
    Ok(ok_response("gesture", serial, "adb", None))
}

pub async fn type_text(
    sdk: &AndroidSdkPaths,
    serial: &str,
    session: Option<&Arc<ScrcpySession>>,
    text: &str,
    paste: bool,
) -> Result<MobileActionResponse, String> {
    if let Some(sess) = session {
        if sess.send_text(text, paste) {
            return Ok(ok_response("type", serial, "scrcpy", None));
        }
    }
    let encoded = encode_adb_input_text_fallback(text);
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "input".into(),
            "text".into(),
            encoded,
        ],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 {
        return Err(format!("adb text input failed: {}", stderr.trim()));
    }
    Ok(ok_response("type", serial, "adb", None))
}

pub async fn rotate_device(
    sdk: &AndroidSdkPaths,
    serial: &str,
    orientation: MobileOrientation,
) -> Result<MobileActionResponse, String> {
    let rot = orientation.user_rotation_value();
    let script = format!(
        "settings put system accelerometer_rotation 0 && settings put system user_rotation {rot}"
    );
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec!["-s".into(), serial.into(), "shell".into(), script],
        Duration::from_secs(10),
    )
    .await?;
    if code != 0 {
        return Err(format!("Failed rotating device '{serial}': {}", stderr.trim()));
    }
    Ok(ok_response("rotate", serial, "adb", Some(format!("Rotated to {orientation:?}"))))
}

pub async fn open_url(
    sdk: &AndroidSdkPaths,
    serial: &str,
    url: &str,
) -> Result<MobileActionResponse, String> {
    let safe_url = validate_open_url(url)?;
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "am".into(),
            "start".into(),
            "-a".into(),
            "android.intent.action.VIEW".into(),
            "-d".into(),
            format!("'{safe_url}'"),
        ],
        Duration::from_secs(12),
    )
    .await?;
    if code != 0 {
        return Err(format!("Failed opening URL '{safe_url}': {}", stderr.trim()));
    }
    Ok(ok_response("open_url", serial, "adb", Some(format!("Opened {safe_url}"))))
}

/// Triggers an emulator accelerometer shake pulse (for React Native / Expo / Flutter dev menus).
pub async fn shake_device(
    sdk: &AndroidSdkPaths,
    serial: &str,
) -> Result<MobileActionResponse, String> {
    if !serial.starts_with("emulator-") {
        let _ = run_adb_text(
            sdk,
            vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "keyevent".into(), "82".into()],
            Duration::from_secs(5),
        )
        .await;
        return Ok(ok_response(
            "shake",
            serial,
            "adb-menu",
            Some("Sent developer menu keyevent on physical device.".into()),
        ));
    }

    let steps = ["100:0:9.8", "-100:0:9.8", "100:0:9.8", "0:9.8:0"];
    for accel in steps {
        let _ = run_adb_text(
            sdk,
            vec![
                "-s".into(),
                serial.into(),
                "emu".into(),
                "sensor".into(),
                "set".into(),
                "acceleration".into(),
                accel.into(),
            ],
            Duration::from_secs(4),
        )
        .await;
        tokio::time::sleep(Duration::from_millis(80)).await;
    }
    Ok(ok_response("shake", serial, "emu-sensor", Some("Triggered shake gesture".into())))
}

pub async fn toggle_soft_keyboard(
    sdk: &AndroidSdkPaths,
    serial: &str,
) -> Result<MobileActionResponse, String> {
    let (_, stdout, _) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "settings".into(),
            "get".into(),
            "secure".into(),
            "show_ime_with_hard_keyboard".into(),
        ],
        Duration::from_secs(6),
    )
    .await?;
    let next = if stdout.trim() == "1" { "0" } else { "1" };
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "settings".into(),
            "put".into(),
            "secure".into(),
            "show_ime_with_hard_keyboard".into(),
            next.into(),
        ],
        Duration::from_secs(6),
    )
    .await?;
    if code != 0 {
        return Err(format!("Failed toggling soft keyboard: {}", stderr.trim()));
    }
    let msg = if next == "1" {
        "On-screen keyboard enabled"
    } else {
        "On-screen keyboard hidden while hardware keyboard active"
    };
    Ok(ok_response("toggle_soft_keyboard", serial, "adb", Some(msg.into())))
}

pub async fn manage_permissions(
    sdk: &AndroidSdkPaths,
    serial: &str,
    op: &str,
    package: Option<&str>,
    permission: Option<&str>,
) -> Result<MobileActionResponse, String> {
    let op_norm = op.trim().to_ascii_lowercase();
    let args = match op_norm.as_str() {
        "reset" => vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "pm".into(),
            "reset-permissions".into(),
        ],
        "grant" | "revoke" => {
            let pkg = validate_android_identifier(
                package.ok_or_else(|| format!("permissions '{op_norm}' requires `package`."))?,
                "package",
            )?;
            let perm = validate_android_identifier(
                permission
                    .ok_or_else(|| format!("permissions '{op_norm}' requires `permission`."))?,
                "permission",
            )?;
            vec![
                "-s".into(),
                serial.into(),
                "shell".into(),
                "pm".into(),
                op_norm.clone(),
                pkg,
                perm,
            ]
        }
        other => {
            return Err(format!(
                "Invalid permissions op '{other}'. Expected grant, revoke, or reset."
            ))
        }
    };
    let (code, _, stderr) = run_adb_text(sdk, args, Duration::from_secs(12)).await?;
    if code != 0 {
        return Err(format!("pm {op_norm} failed: {}", stderr.trim()));
    }
    Ok(ok_response("permissions", serial, "adb", Some(format!("Applied permission op '{op_norm}'"))))
}

/// Installs a local `.apk` or pushes media/files to `/sdcard/Download/` with Android media scan.
pub async fn install_or_push_file(
    sdk: &AndroidSdkPaths,
    serial: &str,
    local_path: &str,
    reinstall: bool,
) -> Result<MobileActionResponse, String> {
    let path = Path::new(local_path.trim());
    if !path.is_file() {
        return Err(format!("File does not exist: '{}'", path.display()));
    }
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if ext == "apk" {
        let mut args = vec!["-s".into(), serial.into(), "install".into()];
        if reinstall {
            args.push("-r".into());
        }
        args.push(path.to_string_lossy().to_string());
        let (code, stdout, stderr) = run_adb_text(sdk, args, Duration::from_secs(90)).await?;
        if code != 0 {
            return Err(format!(
                "APK install failed: {} {}",
                stdout.trim(),
                stderr.trim()
            ));
        }
        return Ok(MobileActionResponse {
            ok: true,
            action: "install_apk".into(),
            serial: Some(serial.into()),
            via: Some("adb".into()),
            message: Some(format!(
                "Installed {}",
                path.file_name().and_then(|n| n.to_str()).unwrap_or("APK")
            )),
            data_base64: None,
            file_path: Some(path.to_string_lossy().to_string()),
            width: None,
            height: None,
        });
    }

    let raw_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Invalid file name.".to_string())?;
    let safe_name: String = raw_name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-') {
                c
            } else {
                '_'
            }
        })
        .collect();
    let dest = format!("/sdcard/Download/{safe_name}");
    let (code, _, stderr) = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "push".into(),
            path.to_string_lossy().to_string(),
            dest.clone(),
        ],
        Duration::from_secs(60),
    )
    .await?;
    if code != 0 {
        return Err(format!("Failed pushing file to device: {}", stderr.trim()));
    }
    // Notify Android MediaStore so images/videos appear in Gallery immediately.
    let _ = run_adb_text(
        sdk,
        vec![
            "-s".into(),
            serial.into(),
            "shell".into(),
            "am".into(),
            "broadcast".into(),
            "-a".into(),
            "android.intent.action.MEDIA_SCANNER_SCAN_FILE".into(),
            "-d".into(),
            format!("file://{dest}"),
        ],
        Duration::from_secs(8),
    )
    .await;

    Ok(MobileActionResponse {
        ok: true,
        action: "push_file".into(),
        serial: Some(serial.into()),
        via: Some("adb".into()),
        message: Some(format!("Pushed {safe_name} to {dest}")),
        data_base64: None,
        file_path: Some(dest),
        width: None,
        height: None,
    })
}

pub async fn capture_screenshot(
    sdk: &AndroidSdkPaths,
    serial: &str,
) -> Result<MobileActionResponse, String> {
    let (code, stdout, stderr) = run_tool(
        sdk.adb.clone(),
        vec![
            "-s".into(),
            serial.into(),
            "exec-out".into(),
            "screencap".into(),
            "-p".into(),
        ],
        Duration::from_secs(15),
    )
    .await?;
    if code != 0 || stdout.len() < 24 {
        return Err(format!(
            "Screenshot capture failed: {}",
            String::from_utf8_lossy(&stderr).trim()
        ));
    }
    let dims = crate::android_qa::parse_png_dimensions(&stdout);
    let out_dir = std::env::temp_dir().join("kite-android-qa");
    let _ = std::fs::create_dir_all(&out_dir);
    let ts = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let safe_serial: String = serial
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let file_path = out_dir.join(format!("mobile-{safe_serial}-{ts}.png"));
    let _ = std::fs::write(&file_path, &stdout);
    let data_base64 = base64::engine::general_purpose::STANDARD.encode(&stdout);

    Ok(MobileActionResponse {
        ok: true,
        action: "screenshot".into(),
        serial: Some(serial.into()),
        via: Some("adb".into()),
        message: Some("Captured device screenshot".into()),
        data_base64: Some(data_base64),
        file_path: Some(file_path.to_string_lossy().to_string()),
        width: dims.map(|(w, _)| w),
        height: dims.map(|(_, h)| h),
    })
}

async fn query_display_size_adb(sdk: &AndroidSdkPaths, serial: &str) -> Option<(u32, u32)> {
    let (0, stdout, _) = run_adb_text(
        sdk,
        vec!["-s".into(), serial.into(), "shell".into(), "wm".into(), "size".into()],
        Duration::from_secs(5),
    )
    .await
    .ok()?
    else {
        return None;
    };
    for line in stdout.lines().rev() {
        if let Some((_, dims)) = line.split_once(':') {
            if let Some((w_str, h_str)) = dims.trim().split_once('x') {
                if let (Ok(w), Ok(h)) = (w_str.trim().parse::<u32>(), h_str.trim().parse::<u32>()) {
                    if w > 0 && h > 0 {
                        return Some((w, h));
                    }
                }
            }
        }
    }
    None
}

fn encode_adb_input_text_fallback(text: &str) -> String {
    let mut out = String::with_capacity(text.len() + 8);
    for ch in text.chars() {
        match ch {
            ' ' => out.push_str("%s"),
            '\\' | '"' | '\'' | '(' | ')' | '&' | '<' | '>' | '|' | ';' | '$' | '`' => {
                out.push('\\');
                out.push(ch);
            }
            '\n' | '\r' => {}
            other => out.push(other),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_hardware_buttons_and_validates_urls() {
        assert_eq!(resolve_button_keycode("back").unwrap(), 4);
        assert_eq!(resolve_button_keycode("home").unwrap(), 3);
        assert_eq!(resolve_button_keycode("recents").unwrap(), 187);
        assert_eq!(resolve_button_keycode("volume_up").unwrap(), 24);
        assert_eq!(resolve_button_keycode("power").unwrap(), 26);
        assert!(resolve_button_keycode("not_a_real_btn").is_err());

        assert!(validate_open_url("https://kitecode.dev/test?a=1").is_ok());
        assert!(validate_open_url("myapp://checkout/42").is_ok());
        assert!(validate_open_url("not-a-url").is_err());
        assert!(validate_open_url("https://evil.com;rm -rf /").is_err());
    }
}
