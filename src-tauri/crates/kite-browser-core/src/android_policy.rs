//! Safety validation, input escaping, sensitive-screen pausing, and RAM guardrails
//! for native Android CLI (`android.exe`) and ADB automation.

use std::path::{Path, PathBuf};

use kite_ctx::browser_cache::redact_sensitive_browser_text;
use serde::{Deserialize, Serialize};

/// Summary of an online Android device or emulator used for RAM-safe scheduling decisions.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OnlineAndroidDeviceSummary {
    pub serial: String,
    pub is_emulator: bool,
    pub avd_name: Option<String>,
}

/// Decision returned by [`check_emulator_launch_allowed`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EmulatorLaunchDecision {
    ReuseRunning { serial: String },
    LaunchNew,
}

/// Validates an ADB device serial (`emulator-5554`, USB hardware serial, or `host:port`).
pub fn validate_device_serial(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return Err("Android device serial must be 1..=128 characters.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':'))
    {
        return Err(format!("Unsafe characters in Android device serial '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Validates an AVD name before passing it to `android emulator start|stop|remove`.
pub fn validate_avd_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.starts_with('-') {
        return Err("AVD name must be 1..=128 characters and not start with '-'.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(format!("Unsafe characters in Android AVD name '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Validates an AVD device profile ID passed to `emulator create` / Device Hub `/api/create`.
pub fn validate_avd_profile(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 128 || trimmed.starts_with('-') {
        return Err("AVD profile must be 1..=128 characters and not start with '-'.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | ':' | '/'))
    {
        return Err(format!("Unsafe characters in Android AVD profile '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Builds the exact `android emulator start` argument list, enforcing `--headless` by default
/// so emulators mirror inside Kite's RightDock Device Hub rather than spawning an extra OS window.
pub fn build_emulator_start_args(
    avd: &str,
    headless: bool,
    cold: bool,
) -> Result<Vec<String>, String> {
    let validated = validate_avd_name(avd)?;
    let mut args = vec!["emulator".to_string(), "start".to_string()];
    if headless {
        args.push("--headless".to_string());
    }
    if cold {
        args.push("--cold".to_string());
    }
    args.push(validated);
    Ok(args)
}

/// Validates a Jetpack Compose Preview build reference (e.g. `gradle://.?:app@debug`).
pub fn validate_preview_reference(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 512 || trimmed.starts_with('-') {
        return Err("Preview reference must be 1..=512 characters and not start with '-'.".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Preview reference must not contain whitespace or control characters.".to_string());
    }
    if trimmed.chars().any(|c| {
        matches!(
            c,
            ';' | '|' | '&' | '`' | '$' | '\'' | '"' | '(' | ')' | '<' | '>' | '\\' | '*' | '{' | '}' | '[' | ']' | '~' | '!'
        )
    }) {
        return Err("Preview reference contains disallowed shell metacharacters.".to_string());
    }
    Ok(trimmed.to_string())
}

/// Validates a Jetpack Compose `@Preview` fully qualified method name
/// (e.g. `com.example.ui.HomeScreenKt.HomeScreenPreview`).
pub fn validate_preview_fqn(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 3 || trimmed.len() > 320 || !trimmed.contains('.') {
        return Err(format!(
            "Invalid Compose Preview FQN '{trimmed}'. Expected form like 'com.example.HomeScreenKt.HomePreview'."
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '$'))
        || trimmed.starts_with('.')
        || trimmed.ends_with('.')
        || trimmed.contains("..")
    {
        return Err(format!("Unsafe Compose Preview FQN '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Validates an Android project directory path passed to Compose Preview commands.
pub fn validate_project_dir(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("Project directory path must be non-empty without control characters.".to_string());
    }
    let path = Path::new(trimmed);
    if !path.is_dir() {
        return Err(format!("Android project directory not found on disk: '{trimmed}'."));
    }
    Ok(path.to_path_buf())
}

/// Validates an Android application package name (`dev.kite.mobile`, `com.example.app`).
pub fn validate_package_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.len() < 3 || trimmed.len() > 160 || !trimmed.contains('.') {
        return Err(format!(
            "Invalid Android package name '{trimmed}'. Expected reverse-domain form like 'com.example.app'."
        ));
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'))
        || trimmed.starts_with('.')
        || trimmed.ends_with('.')
        || trimmed.contains("..")
    {
        return Err(format!("Unsafe Android package name '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Validates an optional Android Activity class or component suffix.
pub fn validate_activity_name(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 200 {
        return Err("Android activity name must be 1..=200 characters.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '$' | '/'))
    {
        return Err(format!("Unsafe characters in Android activity name '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Validates a local `.apk` file path before passing it to `android install` / `adb install`.
pub fn validate_apk_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_control()) {
        return Err("APK path must be non-empty without control characters.".to_string());
    }
    let path = Path::new(trimmed);
    let ext_ok = path
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("apk"));
    if !ext_ok {
        return Err(format!("APK file must end with '.apk': '{trimmed}'."));
    }
    if !path.is_file() {
        return Err(format!("APK file not found on disk: '{trimmed}'."));
    }
    Ok(path.to_path_buf())
}

/// Validates an Android deep-link / intent URI, blocking whitespace and shell injection characters.
pub fn validate_deep_link_uri(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 2048 {
        return Err("Deep-link URI must be 1..=2048 characters.".to_string());
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Deep-link URI must not contain whitespace or control characters.".to_string());
    }
    if trimmed.chars().any(|c| {
        matches!(
            c,
            ';' | '|'
                | '&'
                | '`'
                | '$'
                | '\''
                | '"'
                | '('
                | ')'
                | '<'
                | '>'
                | '\\'
                | '*'
                | '{'
                | '}'
                | '['
                | ']'
                | '~'
                | '!'
        )
    }) {
        return Err("Deep-link URI contains disallowed shell metacharacters.".to_string());
    }
    let Some(colon) = trimmed.find(':') else {
        return Err(format!("Deep-link URI requires a scheme (e.g. 'kite-remote://...'): '{trimmed}'."));
    };
    let scheme = &trimmed[..colon];
    if scheme.is_empty()
        || !scheme
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '-' | '.'))
    {
        return Err(format!("Invalid URI scheme in deep link '{trimmed}'."));
    }
    Ok(trimmed.to_string())
}

/// Encodes arbitrary text for `adb shell input text <encoded>`, converting spaces to `%s`
/// and escaping shell metacharacters safely.
pub fn encode_adb_input_text(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        if matches!(ch, '\r' | '\n' | '\0') {
            continue;
        }
        if ch == ' ' {
            out.push_str("%s");
            continue;
        }
        if matches!(
            ch,
            '\\' | '"' | '\'' | '&' | '|' | ';' | '<' | '>' | '(' | ')' | '$' | '`' | '*' | '?' | '~' | '#' | '!' | '{' | '}' | '[' | ']'
        ) {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

/// Resolves human-friendly Android key names or numeric keycodes into validated Android keyevent codes.
pub fn resolve_android_keycode(raw: &str) -> Result<u32, String> {
    let norm = raw.trim().to_ascii_lowercase();
    if norm.is_empty() {
        return Err("Android key name cannot be empty.".to_string());
    }
    if let Ok(code) = norm.parse::<u32>() {
        if code <= 320 {
            return Ok(code);
        }
        return Err(format!("Android keycode out of range (0..=320): {code}."));
    }
    let trimmed = norm.strip_prefix("keycode_").unwrap_or(&norm);
    let code = match trimmed {
        "back" => 4,
        "home" => 3,
        "enter" | "return" | "numpad_enter" => 66,
        "tab" => 61,
        "del" | "backspace" | "delete" => 67,
        "forward_del" => 112,
        "escape" | "esc" => 111,
        "recent" | "recents" | "app_switch" | "overview" => 187,
        "menu" => 82,
        "search" => 84,
        "space" => 62,
        "clear" => 28,
        "move_home" => 122,
        "move_end" => 123,
        "dpad_up" | "up" => 19,
        "dpad_down" | "down" => 20,
        "dpad_left" | "left" => 21,
        "dpad_right" | "right" => 22,
        "dpad_center" => 23,
        "volume_up" => 24,
        "volume_down" => 25,
        "page_up" => 92,
        "page_down" => 93,
        _ => {
            return Err(format!(
                "Unsupported Android key '{raw}'. Pass a key name (back, home, enter, tab, del, escape, recent, up/down/left/right) or keycode 0..=320."
            ));
        }
    };
    Ok(code)
}

/// Detects system lockscreens, biometric prompts, payment sheets, or auth/CAPTCHA flows
/// so automation pauses safely instead of attempting credential bypass.
pub fn detect_sensitive_android_screen(
    package_name: &str,
    activity_name: &str,
    screen_text: &str,
) -> Option<&'static str> {
    let pkg = package_name.trim().to_ascii_lowercase();
    let act = activity_name.trim().to_ascii_lowercase();
    let text = screen_text.to_ascii_lowercase();

    if pkg == "com.android.systemui"
        && (act.contains("biometric")
            || act.contains("keyguard")
            || text.contains("verify it's you")
            || text.contains("confirm your pattern")
            || text.contains("confirm your pin"))
    {
        return Some("biometric_or_keyguard");
    }
    if act.contains("biometricprompt")
        || act.contains("confirmdevicecredential")
        || text.contains("touch the fingerprint sensor")
        || text.contains("use screen lock")
    {
        return Some("biometric_or_keyguard");
    }
    if pkg == "com.android.vending"
        || pkg.contains("wallet")
        || pkg.contains("paypal")
        || pkg.contains("mercadopago")
        || act.contains("billing")
        || act.contains("checkoutactivity")
    {
        return Some("payment");
    }
    if pkg.contains(".bank")
        || pkg.contains("banking")
        || pkg.contains("mobilebank")
        || pkg.contains("nubank")
        || pkg.contains("brubank")
        || pkg.contains("galicia")
        || pkg.contains("santander")
        || pkg.contains("bbva")
        || pkg.contains("hsbc")
        || pkg.contains("citibank")
        || pkg.contains("chase")
        || pkg.contains("bankofamerica")
        || pkg.contains("coinbase")
        || pkg.contains("binance")
        || act.contains("transferactivity")
        || act.contains("wiretransfer")
        || text.contains("routing number")
        || text.contains("card number")
        || text.contains("enter your pin")
    {
        return Some("banking_or_financial");
    }
    if text.contains("verify you are human")
        || text.contains("recaptcha")
        || text.contains("two-factor authentication")
        || act.contains("oauth")
    {
        return Some("auth_or_captcha");
    }
    None
}

/// Prevents spawning multiple simultaneous QEMU emulators (protecting host RAM) unless
/// `allow_multiple` is explicitly requested, reusing a matching AVD when already online.
pub fn check_emulator_launch_allowed(
    online_devices: &[OnlineAndroidDeviceSummary],
    target_avd: &str,
    allow_multiple: bool,
) -> Result<EmulatorLaunchDecision, String> {
    let desired = target_avd.trim();
    if desired.is_empty() {
        return Err("Target AVD name cannot be empty.".to_string());
    }
    if !desired
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
    {
        return Err(format!("Unsafe AVD name '{desired}'."));
    }

    for dev in online_devices {
        if dev.is_emulator
            && dev
                .avd_name
                .as_deref()
                .is_some_and(|n| n.eq_ignore_ascii_case(desired))
        {
            return Ok(EmulatorLaunchDecision::ReuseRunning {
                serial: dev.serial.clone(),
            });
        }
    }

    let running_emus: Vec<&str> = online_devices
        .iter()
        .filter(|d| d.is_emulator)
        .map(|d| d.serial.as_str())
        .collect();
    if !running_emus.is_empty() && !allow_multiple {
        return Err(format!(
            "RAM guardrail: emulator(s) {} already running. Reuse an online emulator or pass allow_multiple=true.",
            running_emus.join(", ")
        ));
    }

    Ok(EmulatorLaunchDecision::LaunchNew)
}

/// Scrubs credentials, bearer tokens, JWTs, cookies, and API keys from Android logcat output.
pub fn scrub_android_logcat(raw: &str) -> String {
    redact_sensitive_browser_text(raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_identifiers_uris_and_apks() {
        assert_eq!(
            validate_device_serial("emulator-5554").unwrap(),
            "emulator-5554"
        );
        assert!(validate_device_serial("emulator-5554; rm -rf /").is_err());

        assert_eq!(
            validate_package_name("dev.kite.mobile").unwrap(),
            "dev.kite.mobile"
        );
        assert!(validate_package_name("invalidpkg").is_err());
        assert!(validate_package_name("dev.kite;id").is_err());

        assert_eq!(
            validate_deep_link_uri("kite-remote://settings?installUpdate=1").unwrap(),
            "kite-remote://settings?installUpdate=1"
        );
        assert!(validate_deep_link_uri("kite-remote://settings;reboot").is_err());
        assert!(validate_deep_link_uri("kite-remote://settings'inject").is_err());
        assert!(validate_deep_link_uri("kite-remote://settings$(id)").is_err());
        assert!(validate_deep_link_uri("not-a-uri").is_err());

        assert_eq!(validate_avd_name("kite_pixel8").unwrap(), "kite_pixel8");
        assert!(validate_avd_name("--help").is_err());
        assert!(validate_avd_name("avd;whoami").is_err());

        let missing = validate_apk_path("C:/nonexistent/path/app.apk");
        assert!(missing.is_err());
    }

    #[test]
    fn encodes_adb_text_and_resolves_keycodes_cleanly() {
        assert_eq!(
            encode_adb_input_text("Hello world! $10 & AT"),
            r#"Hello%sworld\!%s\$10%s\&%sAT"#
        );
        assert_eq!(encode_adb_input_text("line1\nline2"), "line1line2");

        assert_eq!(resolve_android_keycode("back").unwrap(), 4);
        assert_eq!(resolve_android_keycode("KEYCODE_ENTER").unwrap(), 66);
        assert_eq!(resolve_android_keycode("187").unwrap(), 187);
        assert!(resolve_android_keycode("unknown_key").is_err());
        assert!(resolve_android_keycode("999").is_err());
    }

    #[test]
    fn detects_sensitive_screens_scrubs_logs_and_guards_emulator_ram() {
        assert_eq!(
            detect_sensitive_android_screen(
                "com.android.systemui",
                "BiometricPromptActivity",
                "Touch the fingerprint sensor"
            ),
            Some("biometric_or_keyguard")
        );
        assert_eq!(
            detect_sensitive_android_screen("com.android.vending", "PurchaseDialog", "Buy now"),
            Some("payment")
        );
        assert_eq!(
            detect_sensitive_android_screen("com.nubank.app", "TransferActivity", "Confirm transfer"),
            Some("banking_or_financial")
        );
        assert_eq!(
            detect_sensitive_android_screen("dev.kite.mobile", "MainActivity", "Connected"),
            None
        );

        let cleaned = scrub_android_logcat("I/Net: Authorization: Bearer topsecret123 sk-1234567890abcdef");
        assert!(!cleaned.contains("topsecret123"));
        assert!(!cleaned.contains("sk-1234567890abcdef"));
        assert!(cleaned.contains("[REDACTED]"));

        let running = vec![OnlineAndroidDeviceSummary {
            serial: "emulator-5554".to_string(),
            is_emulator: true,
            avd_name: Some("kite_pixel8".to_string()),
        }];
        assert_eq!(
            check_emulator_launch_allowed(&running, "kite_pixel8", false).unwrap(),
            EmulatorLaunchDecision::ReuseRunning {
                serial: "emulator-5554".to_string()
            }
        );
        assert!(check_emulator_launch_allowed(&running, "other_avd", false).is_err());
        assert_eq!(
            check_emulator_launch_allowed(&running, "other_avd", true).unwrap(),
            EmulatorLaunchDecision::LaunchNew
        );
    }

    #[test]
    fn builds_headless_emulator_args_and_validates_preview_and_profile_inputs() {
        assert_eq!(
            build_emulator_start_args("kite_pixel8", true, false).unwrap(),
            vec!["emulator", "start", "--headless", "kite_pixel8"]
        );
        assert_eq!(
            build_emulator_start_args("kite_pixel8", true, true).unwrap(),
            vec!["emulator", "start", "--headless", "--cold", "kite_pixel8"]
        );
        assert_eq!(
            build_emulator_start_args("kite_pixel8", false, false).unwrap(),
            vec!["emulator", "start", "kite_pixel8"]
        );
        assert!(build_emulator_start_args("--inject", true, false).is_err());

        assert_eq!(
            validate_avd_profile("medium_phone").unwrap(),
            "medium_phone"
        );
        assert!(validate_avd_profile("medium_phone;id").is_err());
        assert!(validate_avd_profile("-flag").is_err());

        assert_eq!(
            validate_preview_reference("gradle://.?:app@debug").unwrap(),
            "gradle://.?:app@debug"
        );
        assert!(validate_preview_reference("gradle://.?:app;whoami").is_err());
        assert!(validate_preview_reference("--bad").is_err());

        assert_eq!(
            validate_preview_fqn("com.example.ui.HomeScreenKt.HomeScreenPreview").unwrap(),
            "com.example.ui.HomeScreenKt.HomeScreenPreview"
        );
        assert!(validate_preview_fqn("NoDotPreview").is_err());
        assert!(validate_preview_fqn("com.example..Bad").is_err());

        assert!(validate_project_dir("C:/nonexistent/project/dir/12345").is_err());
        assert!(validate_project_dir(std::env::temp_dir().to_string_lossy().as_ref()).is_ok());
    }
}
