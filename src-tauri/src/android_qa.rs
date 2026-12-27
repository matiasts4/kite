//! Native Android QA automation engine driving `android.exe` and `adb.exe`,
//! compressing UI layouts, logs, screenshots, and replay flows through `kite-ctx`.

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use base64::Engine as _;
use kite_ctx_qa::android_cache::{
    ingest_android_layout, is_valid_android_ref, parse_android_layout_json, AndroidElementRef,
    AndroidLayoutFilter, AndroidSnapshotOutput, AndroidSnapshotRequest,
};
use kite_ctx::browser_cache::{canonicalize_route, extract_origin, BrowserReadMode};
use kite_ctx::browser_recipes::{
    derive_param_slot_name, is_secret_locator, BrowserActionStep, BrowserRecipe,
    BrowserRecipeStore, LocatorSpec, RecipeLookupResult,
};
use kite_ctx::{
    estimate_tokens, BrowserCostOpInput, ContextEngine, ContextScope, LedgerEventInput,
    SmartCrusher,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::Emitter;

use crate::android_policy::{
    build_emulator_start_args, check_emulator_launch_allowed, detect_sensitive_android_screen,
    encode_adb_input_text, resolve_android_keycode, scrub_android_logcat, validate_activity_name,
    validate_apk_path, validate_avd_name, validate_avd_profile, validate_deep_link_uri,
    validate_device_serial, validate_package_name, validate_preview_fqn,
    validate_preview_reference, validate_project_dir, EmulatorLaunchDecision,
    OnlineAndroidDeviceSummary,
};
use crate::chat::utils::find_in_path;
use crate::hidden_exec;
use crate::plugin_runtime::sidecar::global_sidecar_supervisor;
use crate::plugin_runtime::types::SidecarStateKind;

const DEVICE_HUB_SIDECAR_ID: &str = "android-cli-plugin/device-hub";
const COMPOSE_PREVIEW_SIDECAR_ID: &str = "android-cli-plugin/compose-preview";
const CMD_TIMEOUT_SECS: u64 = 20;
const INSTALL_TIMEOUT_SECS: u64 = 120;
const EMULATOR_TIMEOUT_SECS: u64 = 90;
const PREVIEW_TIMEOUT_SECS: u64 = 180;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AdbDeviceRecord {
    pub serial: String,
    pub state: String,
    pub product: Option<String>,
    pub model: Option<String>,
    pub device: Option<String>,
    pub is_emulator: bool,
}

#[derive(Debug, Clone, Default)]
struct AndroidDeviceSession {
    serial: String,
    last_package: String,
    last_activity: String,
    last_structure_hash: String,
    last_landmark_keys: Vec<String>,
    elements: Vec<AndroidElementRef>,
    ref_map: HashMap<String, AndroidElementRef>,
    last_annotated_screenshot_path: Option<PathBuf>,
    last_screenshot_sha256: Option<String>,
    last_screenshot_annotated: bool,
    visited_screens: Vec<String>,
    crash_count: usize,
    paused_for_auth: bool,
    sensitive_kind: Option<String>,
    takeover_requested: bool,
    agent_active: bool,
    active_action: Option<String>,
    updated_at_ms: i64,
    screen_width: i32,
    screen_height: i32,
}

fn now_unix_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

impl AndroidDeviceSession {
    fn new(serial: &str) -> Self {
        Self {
            serial: serial.to_string(),
            last_package: "unknown.app".to_string(),
            last_activity: "Main".to_string(),
            updated_at_ms: now_unix_ms(),
            screen_width: 1080,
            screen_height: 2400,
            ..Default::default()
        }
    }

    fn host_facts(&self) -> Value {
        json!({
            "deviceSerial": self.serial,
            "currentPackage": self.last_package,
            "currentActivity": self.last_activity,
            "visitedScreens": self.visited_screens,
            "crashCount": self.crash_count,
            "pausedForAuth": self.paused_for_auth,
            "sensitiveKind": self.sensitive_kind,
            "takeoverRequested": self.takeover_requested,
            "lastScreenshotSha256": self.last_screenshot_sha256,
        })
    }

    fn ui_snapshot(&self) -> Value {
        json!({
            "deviceSerial": self.serial,
            "package": self.last_package,
            "activity": self.last_activity,
            "agentActive": self.agent_active,
            "activeAction": self.active_action,
            "pausedForAuth": self.paused_for_auth,
            "sensitiveKind": self.sensitive_kind,
            "takeoverRequested": self.takeover_requested,
            "crashCount": self.crash_count,
            "visitedScreens": self.visited_screens,
            "updatedAtMs": self.updated_at_ms,
        })
    }
}

fn collect_android_qa_session_summary() -> (Vec<Value>, usize, usize) {
    let map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut keys: Vec<&String> = map.keys().collect();
    keys.sort();
    let mut sessions = Vec::with_capacity(keys.len());
    let mut active_count = 0usize;
    let mut paused_count = 0usize;
    for k in keys {
        if let Some(sess) = map.get(k) {
            if sess.paused_for_auth {
                paused_count += 1;
            } else if sess.agent_active && !sess.takeover_requested {
                active_count += 1;
            }
            sessions.push(sess.ui_snapshot());
        }
    }
    (sessions, active_count, paused_count)
}

fn emit_android_session_updated(app: Option<&tauri::AppHandle>, active_serial: Option<&str>) {
    let Some(handle) = app else {
        return;
    };
    let (sessions, active_count, paused_count) = collect_android_qa_session_summary();
    let _ = handle.emit(
        "android:session-updated",
        json!({
            "sessions": sessions,
            "activeSerial": active_serial,
            "activeCount": active_count,
            "pausedCount": paused_count,
        }),
    );
}

struct AndroidAgentActivityGuard<'a> {
    app: Option<&'a tauri::AppHandle>,
    serial: String,
}

impl<'a> AndroidAgentActivityGuard<'a> {
    fn enter(app: Option<&'a tauri::AppHandle>, serial: &str, action: &str) -> Self {
        {
            let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
            let sess = map
                .entry(serial.to_string())
                .or_insert_with(|| AndroidDeviceSession::new(serial));
            sess.agent_active = true;
            sess.active_action = Some(action.to_string());
            sess.updated_at_ms = now_unix_ms();
        }
        emit_android_session_updated(app, Some(serial));
        Self {
            app,
            serial: serial.to_string(),
        }
    }
}

impl Drop for AndroidAgentActivityGuard<'_> {
    fn drop(&mut self) {
        {
            let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
            if let Some(sess) = map.get_mut(&self.serial) {
                sess.agent_active = false;
                sess.active_action = None;
                sess.updated_at_ms = now_unix_ms();
            }
        }
        emit_android_session_updated(self.app, Some(&self.serial));
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct AndroidAppAtlasState {
    origin: String,
    screens: Vec<String>,
    chrome_hashes: Vec<String>,
    crash_signatures: Vec<String>,
}

fn sessions_map() -> &'static Mutex<HashMap<String, AndroidDeviceSession>> {
    static MAP: OnceLock<Mutex<HashMap<String, AndroidDeviceSession>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn flow_freq_map() -> &'static Mutex<HashMap<String, usize>> {
    static MAP: OnceLock<Mutex<HashMap<String, usize>>> = OnceLock::new();
    MAP.get_or_init(|| Mutex::new(HashMap::new()))
}

fn resolve_android_cli_path() -> Option<PathBuf> {
    if let Some(p) = find_in_path("android") {
        return Some(p);
    }
    let mut candidates = Vec::new();
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(PathBuf::from(local).join("AndroidCLI").join("android.exe"));
    }
    if let Ok(profile) = std::env::var("USERPROFILE") {
        candidates.push(
            PathBuf::from(profile)
                .join("AppData")
                .join("AndroidCLI")
                .join("android.exe"),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

fn resolve_adb_path() -> Option<PathBuf> {
    if let Some(p) = find_in_path("adb") {
        return Some(p);
    }
    let bin = if cfg!(windows) { "adb.exe" } else { "adb" };
    let mut candidates = Vec::new();
    for env_key in ["ANDROID_HOME", "ANDROID_SDK_ROOT"] {
        if let Ok(sdk) = std::env::var(env_key) {
            candidates.push(PathBuf::from(sdk).join("platform-tools").join(bin));
        }
    }
    if let Ok(local) = std::env::var("LOCALAPPDATA") {
        candidates.push(
            PathBuf::from(local)
                .join("Android")
                .join("Sdk")
                .join("platform-tools")
                .join(bin),
        );
    }
    candidates.into_iter().find(|p| p.is_file())
}

async fn run_tool_hidden(
    bin: PathBuf,
    args: Vec<String>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    run_tool_hidden_in_dir(bin, args, None, timeout).await
}

async fn run_tool_hidden_in_dir(
    bin: PathBuf,
    args: Vec<String>,
    cwd: Option<PathBuf>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    tokio::task::spawn_blocking(move || {
        let refs: Vec<&str> = args.iter().map(String::as_str).collect();
        let out = hidden_exec::run_in_dir(&bin, &refs, cwd.as_deref(), timeout)
            .map_err(|e| format!("Failed executing '{}': {e}", bin.display()))?;
        if out.timed_out {
            return Err(format!(
                "Command '{} {}' timed out after {}s.",
                bin.display(),
                args.join(" "),
                timeout.as_secs()
            ));
        }
        Ok((
            out.code.unwrap_or(-1),
            out.stdout_lossy(),
            out.stderr_lossy(),
        ))
    })
    .await
    .map_err(|e| format!("Command worker panicked: {e}"))?
}

/// Parses `adb devices -l` lines cleanly into structured device records.
pub fn parse_adb_devices_output(raw: &str) -> Vec<AdbDeviceRecord> {
    let mut out = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.starts_with("List of devices")
            || trimmed.starts_with('*')
        {
            continue;
        }
        let mut parts = trimmed.split_whitespace();
        let Some(serial) = parts.next() else {
            continue;
        };
        let Some(state) = parts.next() else {
            continue;
        };
        let mut product = None;
        let mut model = None;
        let mut device = None;
        for token in parts {
            if let Some((k, v)) = token.split_once(':') {
                match k {
                    "product" => product = Some(v.to_string()),
                    "model" => model = Some(v.to_string()),
                    "device" => device = Some(v.to_string()),
                    _ => {}
                }
            }
        }
        out.push(AdbDeviceRecord {
            serial: serial.to_string(),
            state: state.to_string(),
            product,
            model,
            device,
            is_emulator: serial.starts_with("emulator-"),
        });
    }
    out
}

/// Parses non-empty AVD names returned by `android emulator list`.
pub fn parse_emulator_list_output(raw: &str) -> Vec<String> {
    raw.lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with("INFO") && !l.starts_with("WARNING"))
        .map(str::to_string)
        .collect()
}

/// Extracts foreground `(package, activity)` from `dumpsys window displays` or `dumpsys activity`.
pub fn parse_foreground_app_from_dumpsys(raw: &str) -> Option<(String, String)> {
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.contains("mCurrentFocus=")
            || trimmed.contains("mFocusedApp=")
            || trimmed.contains("mResumedActivity:")
            || trimmed.contains("topResumedActivity=")
        {
            if let Some(comp) = extract_component_token(trimmed) {
                return Some(comp);
            }
        }
    }
    None
}

fn extract_component_token(line: &str) -> Option<(String, String)> {
    for tok in line.split(|c: char| c.is_whitespace() || matches!(c, '{' | '}' | '=' | ',')) {
        if let Some((pkg, act)) = tok.split_once('/') {
            let clean_pkg = pkg.trim();
            let clean_act = act.trim_end_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '$' && c != '_');
            if clean_pkg.contains('.')
                && !clean_act.is_empty()
                && clean_pkg
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_'))
            {
                let normalized_act = clean_act
                    .strip_prefix('.')
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| clean_act.to_string());
                return Some((clean_pkg.to_string(), normalized_act));
            }
        }
    }
    None
}

/// Reads `(width, height)` from a PNG IHDR chunk when present.
pub fn parse_png_dimensions(bytes: &[u8]) -> Option<(u32, u32)> {
    const PNG_SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 24 || &bytes[..8] != PNG_SIG || &bytes[12..16] != b"IHDR" {
        return None;
    }
    let width = u32::from_be_bytes([bytes[16], bytes[17], bytes[18], bytes[19]]);
    let height = u32::from_be_bytes([bytes[20], bytes[21], bytes[22], bytes[23]]);
    Some((width, height))
}

/// Extracts `(x, y)` center integers output by `android screen resolve`.
pub fn parse_resolve_coordinates(raw: &str) -> Option<(i32, i32)> {
    let nums: Vec<i32> = raw
        .split_whitespace()
        .filter_map(|tok| tok.trim_matches(|c: char| !c.is_ascii_digit() && c != '-').parse::<i32>().ok())
        .collect();
    if nums.len() >= 2 {
        Some((nums[0], nums[1]))
    } else {
        None
    }
}

/// Counts crash/ANR signatures in `logcat` output.
pub fn count_crashes_in_logcat(raw: &str) -> usize {
    raw.lines()
        .filter(|line| line.contains("FATAL EXCEPTION") || line.contains("ANR in "))
        .count()
}

fn push_bounded_unique(list: &mut Vec<String>, item: String, max_len: usize) {
    if item.trim().is_empty() || list.iter().any(|existing| existing == &item) {
        return;
    }
    if list.len() >= max_len {
        list.remove(0);
    }
    list.push(item);
}

fn read_app_atlas(engine: &ContextEngine, origin: &str) -> Option<Value> {
    if origin.trim().is_empty() {
        return None;
    }
    let key = format!("android:app:{origin}:atlas");
    let raw = engine
        .shared()
        .get(ContextScope::Project, "android-atlas", &key, true)
        .ok()
        .flatten()?;
    let parsed: AndroidAppAtlasState = serde_json::from_str(&raw).ok()?;
    serde_json::to_value(parsed).ok()
}

fn update_app_atlas(
    engine: &ContextEngine,
    origin: &str,
    canonical_route: &str,
    chrome_hash: Option<&str>,
    crash_sig: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) {
    if origin.trim().is_empty() {
        return;
    }
    let route_path = canonical_route
        .strip_prefix(origin)
        .filter(|s| !s.is_empty())
        .unwrap_or(canonical_route)
        .to_string();
    let key = format!("android:app:{origin}:atlas");
    let mut state = engine
        .shared()
        .get(ContextScope::Project, "android-atlas", &key, true)
        .ok()
        .flatten()
        .and_then(|raw| serde_json::from_str::<AndroidAppAtlasState>(&raw).ok())
        .unwrap_or_else(|| AndroidAppAtlasState {
            origin: origin.to_string(),
            ..Default::default()
        });
    let before = state.clone();
    push_bounded_unique(&mut state.screens, route_path, 24);
    if let Some(ch) = chrome_hash {
        push_bounded_unique(&mut state.chrome_hashes, ch.to_string(), 8);
    }
    if let Some(sig) = crash_sig {
        push_bounded_unique(&mut state.crash_signatures, sig.to_string(), 8);
    }
    if state != before {
        if let Ok(serialized) = serde_json::to_string(&state) {
            let _ = engine.share_put_with_telemetry(
                ContextScope::Project,
                "android-atlas",
                &key,
                &serialized,
                agent,
                provider,
                None,
                "android-atlas",
                model,
            );
        }
    }
}

fn reveal_sidecar_if_needed(
    app: Option<&tauri::AppHandle>,
    background: bool,
    sidecar_id: &str,
    device_serial: Option<&str>,
) {
    if background { return; }
    if let Err(diag) = crate::plugin_runtime::availability::ensure_sidecar_started_if_available(sidecar_id) {
        crate::logger::log_trace(&format!("[android_qa] Skipping reveal for '{sidecar_id}': {}", diag.reason));
        return;
    }
    if let Some(handle) = app {
        let payload = json!({ "namespacedId": sidecar_id, "deviceSerial": device_serial });
        let _ = handle.emit("android:reveal-sidecar", payload.clone());
        if sidecar_id == DEVICE_HUB_SIDECAR_ID { let _ = handle.emit("android:reveal-device-hub", payload); }
    }
}

fn reveal_device_hub_if_needed(app: Option<&tauri::AppHandle>, background: bool, device_serial: Option<&str>) {
    if !background { if let Some(handle) = app { let _ = handle.emit("mobile:reveal-emulator", json!({ "deviceSerial": device_serial })); } }
}

async fn ensure_sidecar_http_base(namespaced_id: &str) -> Result<String, String> {
    let supervisor = global_sidecar_supervisor();
    if let Some(snap) = supervisor.snapshot(namespaced_id) {
        if snap.state == SidecarStateKind::Running {
            if let Some(port) = snap.upstream_port {
                return Ok(format!("http://127.0.0.1:{port}"));
            }
        }
        if snap.state != SidecarStateKind::Starting {
            crate::plugin_runtime::availability::ensure_sidecar_started_if_available(namespaced_id)
                .map_err(|diag| diag.reason)?;
        }
    } else {
        crate::plugin_runtime::availability::ensure_sidecar_started_if_available(namespaced_id)
            .map_err(|diag| diag.reason)?;
    }

    let deadline = Instant::now() + Duration::from_secs(6);
    while Instant::now() < deadline {
        if let Some(snap) = supervisor.snapshot(namespaced_id) {
            match snap.state {
                SidecarStateKind::Running => {
                    if let Some(port) = snap.upstream_port {
                        return Ok(format!("http://127.0.0.1:{port}"));
                    }
                }
                SidecarStateKind::Crashed => {
                    let detail = snap
                        .last_error
                        .unwrap_or_else(|| "process exited unexpectedly".to_string());
                    return Err(format!("Sidecar '{namespaced_id}' crashed: {detail}"));
                }
                _ => {}
            }
        }
        tokio::time::sleep(Duration::from_millis(150)).await;
    }
    Err(format!(
        "Sidecar '{namespaced_id}' did not reach Running state with a bound loopback port within 6s."
    ))
}

async fn sidecar_http_json(
    method: reqwest::Method,
    url: &str,
    conversation_id: Option<&str>,
    body: Option<Value>,
    timeout_secs: u64,
) -> Result<Value, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("Failed creating loopback HTTP client: {e}"))?;
    let mut req = client.request(method, url);
    if let Some(conv) = conversation_id.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header("X-Sidecar-Conversation", conv);
    }
    if let Some(payload) = body {
        req = req.json(&payload);
    }
    let resp = req
        .send()
        .await
        .map_err(|e| format!("Sidecar HTTP request to '{url}' failed: {e}"))?;
    let status = resp.status();
    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed reading sidecar HTTP response from '{url}': {e}"))?;
    let parsed: Value = serde_json::from_str(&text)
        .unwrap_or_else(|_| json!({ "raw": text.trim() }));
    if !status.is_success() {
        let err_msg = parsed
            .get("error")
            .and_then(Value::as_str)
            .unwrap_or(text.trim());
        return Err(format!("Sidecar HTTP {status} from '{url}': {err_msg}"));
    }
    Ok(parsed)
}

async fn resolve_target_serial(request: &Value) -> Result<String, String> {
    if let Some(explicit) = request
        .get("device")
        .or_else(|| request.get("deviceSerial"))
        .or_else(|| request.get("device_serial"))
        .or_else(|| request.get("serial"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return validate_device_serial(explicit);
    }
    let adb = resolve_adb_path().ok_or_else(|| "adb executable not found in PATH or Android SDK.".to_string())?;
    let (code, stdout, stderr) =
        run_tool_hidden(adb, vec!["devices".into(), "-l".into()], Duration::from_secs(10)).await?;
    if code != 0 {
        return Err(format!("`adb devices -l` failed: {stderr}"));
    }
    let online: Vec<AdbDeviceRecord> = parse_adb_devices_output(&stdout)
        .into_iter()
        .filter(|d| d.state == "device")
        .collect();
    match online.len() {
        0 => Err("No online Android device or emulator found. Connect a device or run action='emulator' op='start'.".to_string()),
        1 => validate_device_serial(&online[0].serial),
        _ => {
            let names: Vec<&str> = online.iter().map(|d| d.serial.as_str()).collect();
            Err(format!(
                "Multiple Android devices online ({}). Specify device='<serial>'.",
                names.join(", ")
            ))
        }
    }
}

async fn detect_foreground_package_activity(adb: &Path, serial: &str) -> (String, String) {
    let args = vec![
        "-s".into(),
        serial.to_string(),
        "shell".into(),
        "dumpsys".into(),
        "window".into(),
        "displays".into(),
    ];
    if let Ok((0, out, _)) =
        run_tool_hidden(adb.to_path_buf(), args, Duration::from_secs(6)).await
    {
        if let Some(pair) = parse_foreground_app_from_dumpsys(&out) {
            return pair;
        }
    }
    let fallback_args = vec![
        "-s".into(),
        serial.to_string(),
        "shell".into(),
        "dumpsys".into(),
        "activity".into(),
        "activities".into(),
    ];
    if let Ok((0, out, _)) =
        run_tool_hidden(adb.to_path_buf(), fallback_args, Duration::from_secs(6)).await
    {
        if let Some(pair) = parse_foreground_app_from_dumpsys(&out) {
            return pair;
        }
    }
    ("unknown.app".to_string(), "Main".to_string())
}

fn filter_from_request(request: &Value) -> AndroidLayoutFilter {
    AndroidLayoutFilter {
        on_screen_only: request
            .get("onScreenOnly")
            .or_else(|| request.get("on_screen_only"))
            .and_then(Value::as_bool)
            .unwrap_or(true),
        scope: request
            .get("scope")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        query: request
            .get("query")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string),
        max_nodes: request
            .get("maxNodes")
            .or_else(|| request.get("max_nodes"))
            .and_then(Value::as_u64)
            .map(|n| n as usize),
    }
}

fn read_mode_from_request(request: &Value) -> BrowserReadMode {
    request
        .get("mode")
        .and_then(Value::as_str)
        .map(BrowserReadMode::from_str_lossy)
        .unwrap_or(BrowserReadMode::Auto)
}

async fn capture_android_snapshot(
    serial: &str,
    session_id: &str,
    thread_id: Option<&str>,
    mode: BrowserReadMode,
    fresh: bool,
    filter: AndroidLayoutFilter,
    package_hint: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<Value, String> {
    let android_bin = resolve_android_cli_path()
        .ok_or_else(|| "Android CLI (`android.exe`) not found.".to_string())?;
    let adb_bin = resolve_adb_path()
        .ok_or_else(|| "adb executable not found.".to_string())?;

    let (fg_pkg, fg_act) = detect_foreground_package_activity(&adb_bin, serial).await;
    let package_name = if fg_pkg != "unknown.app" {
        fg_pkg
    } else {
        package_hint
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("unknown.app")
            .to_string()
    };

    let mut args = vec![
        "layout".to_string(),
        "--device".to_string(),
        serial.to_string(),
        "--flat".to_string(),
    ];
    if matches!(mode, BrowserReadMode::Full) && !filter.on_screen_only {
        args.push("--full".to_string());
    }

    let (code, stdout, stderr) =
        run_tool_hidden(android_bin, args, Duration::from_secs(CMD_TIMEOUT_SECS)).await?;
    if code != 0 {
        return Err(format!("`android layout` failed: {stderr}"));
    }

    let filter_clone = filter.clone();
    let pre_parsed = parse_android_layout_json(&stdout, &package_name, &fg_act, &filter_clone)
        .map_err(|e| format!("Layout compression failed: {e}"))?;

    if let Some(sensitive) =
        detect_sensitive_android_screen(&package_name, &fg_act, &pre_parsed.canonical_text)
    {
        let host_facts = {
            let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
            let sess = map
                .entry(serial.to_string())
                .or_insert_with(|| AndroidDeviceSession::new(serial));
            sess.last_package = package_name.clone();
            sess.last_activity = fg_act.clone();
            sess.paused_for_auth = true;
            sess.sensitive_kind = Some(sensitive.to_string());
            sess.host_facts()
        };
        return Ok(json!({
            "ok": false,
            "pausedForUser": true,
            "sensitiveKind": sensitive,
            "deviceSerial": serial,
            "package": package_name,
            "activity": fg_act,
            "reason": format!("Paused on sensitive Android screen ({sensitive}) in {package_name}/{fg_act}. Complete auth/payment manually, then run action='resume'."),
            "hostFacts": host_facts,
        }));
    }

    let req = AndroidSnapshotRequest {
        session_id: session_id.to_string(),
        thread_id: thread_id.map(str::to_string),
        device_serial: serial.to_string(),
        package_name: package_name.clone(),
        activity_name: fg_act.clone(),
        raw_layout_json: stdout,
        mode,
        fresh,
        filter,
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
    };

    let engine = crate::context_monitor::shared_context_engine()
        .map_err(|e| format!("kite-ctx open failed: {e}"))?;
    let out: AndroidSnapshotOutput =
        ingest_android_layout(&engine, &req).map_err(|e| format!("Layout compression failed: {e}"))?;

    update_app_atlas(
        &engine,
        &out.origin,
        &out.canonical_route,
        out.chrome_hash.as_deref(),
        None,
        agent,
        provider,
        model,
    );

    let host_facts = {
        let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
        let sess = map
            .entry(serial.to_string())
            .or_insert_with(|| AndroidDeviceSession::new(serial));
        sess.last_package = package_name.clone();
        sess.last_activity = fg_act.clone();
        sess.last_structure_hash = out.structure_hash.clone();
        sess.last_landmark_keys = out
            .parsed
            .elements
            .iter()
            .take(24)
            .map(|e| e.stable_key.clone())
            .collect();
        sess.elements = out.parsed.elements.clone();
        sess.ref_map = out.parsed.ref_map.clone();
        sess.paused_for_auth = false;
        sess.sensitive_kind = None;
        if let Some(max_x) = out
            .parsed
            .elements
            .iter()
            .filter_map(|e| e.bounds.map(|b| b.2))
            .max()
        {
            if max_x >= 320 {
                sess.screen_width = max_x;
            }
        }
        if let Some(max_y) = out
            .parsed
            .elements
            .iter()
            .filter_map(|e| e.bounds.map(|b| b.3))
            .max()
        {
            if max_y >= 480 {
                sess.screen_height = max_y;
            }
        }
        push_bounded_unique(&mut sess.visited_screens, out.canonical_route.clone(), 30);
        sess.host_facts()
    };

    Ok(json!({
        "ok": true,
        "deviceSerial": serial,
        "package": package_name,
        "activity": fg_act,
        "origin": out.origin,
        "route": out.canonical_route,
        "outcome": out.outcome,
        "snapshot": out.content,
        "rawTokens": out.raw_tokens,
        "deliveredTokens": out.delivered_tokens,
        "tokensSaved": out.tokens_saved,
        "turnIndex": out.turn_index,
        "nodeCount": out.node_count,
        "refCount": out.ref_count,
        "prunedEmptyWrappers": out.pruned_empty_wrappers,
        "hiddenOffScreen": out.hidden_off_screen,
        "omittedNodes": out.omitted_nodes,
        "ccrHash": out.ccr_hash,
        "hostFacts": host_facts,
    }))
}

fn match_element_in_list<'a>(
    elements: &'a [AndroidElementRef],
    ref_id: Option<&str>,
    locator: Option<&LocatorSpec>,
    fallback_locators: &[LocatorSpec],
    resource_id: Option<&str>,
    content_desc: Option<&str>,
    text: Option<&str>,
) -> Option<&'a AndroidElementRef> {
    let find_by_locator = |loc: &LocatorSpec| -> Option<&'a AndroidElementRef> {
        if let Some(ref sk) = loc.stable_key {
            if let Some(found) = elements.iter().find(|e| &e.stable_key == sk) {
                return Some(found);
            }
        }
        if let Some(ref cid) = loc.css_fallback {
            if let Some(found) = elements
                .iter()
                .find(|e| e.resource_id.as_deref() == Some(cid.as_str()))
            {
                return Some(found);
            }
        }
        if !loc.name.is_empty() {
            if let Some(found) = elements
                .iter()
                .find(|e| e.name.eq_ignore_ascii_case(&loc.name) && e.role == loc.role)
            {
                return Some(found);
            }
        }
        None
    };

    if let Some(r) = ref_id.map(str::trim).filter(|s| is_valid_android_ref(s)) {
        if let Some(found) = elements.iter().find(|e| e.ref_id.eq_ignore_ascii_case(r)) {
            return Some(found);
        }
    }
    if let Some(loc) = locator {
        if let Some(found) = find_by_locator(loc) {
            return Some(found);
        }
    }
    for fb in fallback_locators {
        if let Some(found) = find_by_locator(fb) {
            return Some(found);
        }
    }
    if let Some(rid) = resource_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = elements
            .iter()
            .find(|e| e.resource_id.as_deref().is_some_and(|x| x == rid || x.ends_with(&format!(":{rid}")) || x.ends_with(&format!("/{rid}"))))
        {
            return Some(found);
        }
    }
    if let Some(desc) = content_desc.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = elements
            .iter()
            .find(|e| e.content_desc.as_deref().is_some_and(|d| d.eq_ignore_ascii_case(desc)))
        {
            return Some(found);
        }
    }
    if let Some(txt) = text.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = elements
            .iter()
            .find(|e| e.name.eq_ignore_ascii_case(txt))
        {
            return Some(found);
        }
    }
    None
}

async fn resolve_step_target(
    serial: &str,
    step: &Value,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<(i32, i32, Option<AndroidElementRef>), String> {
    if let (Some(x), Some(y)) = (step.get("x").and_then(Value::as_i64), step.get("y").and_then(Value::as_i64)) {
        return Ok((x as i32, y as i32, None));
    }

    if let Some(box_ref) = step
        .get("box")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let label = if box_ref.starts_with('#') {
            box_ref.to_string()
        } else {
            format!("#{box_ref}")
        };
        let shot_path = sessions_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(serial)
            .and_then(|s| s.last_annotated_screenshot_path.clone())
            .ok_or_else(|| {
                "Visual box target requires an annotated screenshot first (`action='screenshot' annotate=true`).".to_string()
            })?;
        let android_bin = resolve_android_cli_path()
            .ok_or_else(|| "Android CLI (`android.exe`) not found.".to_string())?;
        let args = vec![
            "screen".into(),
            "resolve".into(),
            "--screenshot".into(),
            shot_path.to_string_lossy().into_owned(),
            "--string".into(),
            label.clone(),
        ];
        let (code, stdout, stderr) =
            run_tool_hidden(android_bin, args, Duration::from_secs(10)).await?;
        if code != 0 {
            return Err(format!("`android screen resolve` failed: {stderr}"));
        }
        let (x, y) = parse_resolve_coordinates(&stdout)
            .ok_or_else(|| format!("Could not resolve coordinates from box '{label}': '{stdout}'."))?;
        return Ok((x, y, None));
    }

    let ref_id = step.get("ref").and_then(Value::as_str);
    let locator: Option<LocatorSpec> = step
        .get("locator")
        .and_then(|v| serde_json::from_value(v.clone()).ok());
    let fallback_locators: Vec<LocatorSpec> = step
        .get("fallbackLocators")
        .and_then(|v| serde_json::from_value(v.clone()).ok())
        .unwrap_or_default();
    let resource_id = step
        .get("resourceId")
        .or_else(|| step.get("resource_id"))
        .and_then(Value::as_str);
    let content_desc = step
        .get("contentDesc")
        .or_else(|| step.get("content_desc"))
        .and_then(Value::as_str);
    let text = step
        .get("text")
        .or_else(|| step.get("selector"))
        .and_then(Value::as_str);

    let find_in_session = || -> Option<AndroidElementRef> {
        let map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
        let sess = map.get(serial)?;
        match_element_in_list(
            &sess.elements,
            ref_id,
            locator.as_ref(),
            &fallback_locators,
            resource_id,
            content_desc,
            text,
        )
        .cloned()
    };

    let matched = match find_in_session() {
        Some(el) => el,
        None => {
            // One automatic layout refresh for mid-batch UI mutation recovery.
            let _ = capture_android_snapshot(
                serial,
                session_id,
                thread_id,
                BrowserReadMode::Diff,
                false,
                AndroidLayoutFilter::default(),
                None,
                agent,
                provider,
                model,
            )
            .await;
            find_in_session().ok_or_else(|| {
                "Android UI element not found on current screen. Refresh snapshot or use screenshot(annotate=true) + box '#N'.".to_string()
            })?
        }
    };

    let center = matched.center.ok_or_else(|| {
        format!("Element '{}' has no screen center coordinates.", matched.ref_id)
    })?;
    Ok((center.0, center.1, Some(matched)))
}

fn step_to_android_recipe(
    idx: usize,
    step: &Value,
    resolved_elem: Option<&AndroidElementRef>,
    used_slots: &mut HashSet<String>,
) -> Option<BrowserActionStep> {
    let op = step
        .get("op")
        .or_else(|| step.get("action"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase())?;
    if !matches!(
        op.as_str(),
        "tap" | "click" | "long_press" | "fill" | "type" | "key" | "press" | "assert_text"
    ) {
        return None;
    }

    let primary_locator = resolved_elem
        .map(|e| e.locator.clone())
        .or_else(|| {
            step.get("locator")
                .and_then(|v| serde_json::from_value::<LocatorSpec>(v.clone()).ok())
        })
        .unwrap_or_else(|| LocatorSpec {
            role: "control".to_string(),
            name: step
                .get("text")
                .or_else(|| step.get("expected"))
                .and_then(Value::as_str)
                .unwrap_or(&op)
                .to_string(),
            landmark: None,
            stable_key: None,
            css_fallback: step
                .get("resourceId")
                .or_else(|| step.get("resource_id"))
                .and_then(Value::as_str)
                .map(str::to_string),
        });

    let raw_val = step
        .get("value")
        .or_else(|| step.get("text"))
        .or_else(|| step.get("key"))
        .or_else(|| step.get("expected"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let (value_or_param, param_slot, default_value) = if matches!(op.as_str(), "fill" | "type") {
        if let Some(val) = raw_val {
            let extra_hint = step
                .get("contentDesc")
                .or_else(|| step.get("content_desc"))
                .and_then(Value::as_str)
                .unwrap_or("");
            let is_secret = is_secret_locator(&primary_locator.role, &primary_locator.name)
                || primary_locator
                    .css_fallback
                    .as_deref()
                    .is_some_and(|id| is_secret_locator(&primary_locator.role, id))
                || (!extra_hint.is_empty() && is_secret_locator(&primary_locator.role, extra_hint));
            if is_secret {
                (None, Some("secret".to_string()), None)
            } else {
                let mut slot =
                    derive_param_slot_name(&primary_locator.role, &primary_locator.name, idx);
                if !used_slots.insert(slot.clone()) {
                    slot = format!("{slot}_{idx}");
                    used_slots.insert(slot.clone());
                }
                (Some(format!("{{{{{slot}}}}}")), Some(slot), Some(val))
            }
        } else {
            (None, None, None)
        }
    } else {
        (raw_val, None, None)
    };

    Some(BrowserActionStep {
        step_index: idx,
        action: op,
        primary_locator,
        fallback_locators: Vec::new(),
        value_or_param,
        param_slot,
        default_value,
        expected_landmark_hash: None,
    })
}

async fn execute_single_android_step(
    serial: &str,
    step: &Value,
    session_id: &str,
    thread_id: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Result<(Value, Option<AndroidElementRef>), String> {
    let adb = resolve_adb_path().ok_or_else(|| "adb executable not found.".to_string())?;
    let op = step
        .get("op")
        .or_else(|| step.get("action"))
        .and_then(Value::as_str)
        .ok_or_else(|| "Step requires `op`.".to_string())?
        .trim()
        .to_ascii_lowercase();

    match op.as_str() {
        "tap" | "click" => {
            let (x, y, elem) = resolve_step_target(serial, step, session_id, thread_id, agent, provider, model).await?;
            let (nat_w, nat_h) = sessions_map().lock().ok().and_then(|m| m.get(serial).map(|s| (s.screen_width.max(320), s.screen_height.max(480)))).unwrap_or((1080, 2400));
            if crate::mobile_emulator::manager().try_live_tap_native_px(serial, x, y, nat_w, nat_h) {
                return Ok((json!({ "ok": true, "op": "tap", "x": x, "y": y, "via": "scrcpy" }), elem));
            }
            let (code, _, stderr) = run_tool_hidden(adb, vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "tap".into(), x.to_string(), y.to_string()], Duration::from_secs(10)).await?;
            if code != 0 { return Err(format!("adb tap failed: {stderr}")); }
            Ok((json!({ "ok": true, "op": "tap", "x": x, "y": y, "via": "adb" }), elem))
        }
        "long_press" => {
            let (x, y, elem) = resolve_step_target(
                serial, step, session_id, thread_id, agent, provider, model,
            )
            .await?;
            let (code, _, stderr) = run_tool_hidden(
                adb,
                vec![
                    "-s".into(),
                    serial.into(),
                    "shell".into(),
                    "input".into(),
                    "swipe".into(),
                    x.to_string(),
                    y.to_string(),
                    x.to_string(),
                    y.to_string(),
                    "750".into(),
                ],
                Duration::from_secs(10),
            )
            .await?;
            if code != 0 {
                return Err(format!("adb long_press failed: {stderr}"));
            }
            Ok((json!({ "ok": true, "op": "long_press", "x": x, "y": y }), elem))
        }
        "fill" | "type" => {
            let text_val = step
                .get("value")
                .or_else(|| step.get("text"))
                .and_then(Value::as_str)
                .ok_or_else(|| format!("Step `{op}` requires `value` or `text`."))?;
            let has_target = step.get("ref").is_some()
                || step.get("locator").is_some()
                || step.get("resourceId").is_some()
                || step.get("resource_id").is_some()
                || step.get("contentDesc").is_some()
                || step.get("content_desc").is_some()
                || step.get("box").is_some()
                || (step.get("x").is_some() && step.get("y").is_some());
            let elem = if has_target {
                let (x, y, el) = resolve_step_target(
                    serial, step, session_id, thread_id, agent, provider, model,
                )
                .await?;
                let _ = run_tool_hidden(
                    adb.clone(),
                    vec![
                        "-s".into(),
                        serial.into(),
                        "shell".into(),
                        "input".into(),
                        "tap".into(),
                        x.to_string(),
                        y.to_string(),
                    ],
                    Duration::from_secs(10),
                )
                .await;
                tokio::time::sleep(Duration::from_millis(120)).await;
                el
            } else {
                None
            };
            let append = step.get("append").and_then(Value::as_bool).unwrap_or(false);
            if op == "fill" && !append {
                // Select all (Ctrl+A = 113+29) and delete existing text before typing replacement.
                let _ = run_tool_hidden(
                    adb.clone(),
                    vec![
                        "-s".into(),
                        serial.into(),
                        "shell".into(),
                        "input".into(),
                        "keycombination".into(),
                        "113".into(),
                        "29".into(),
                    ],
                    Duration::from_secs(5),
                )
                .await;
                let _ = run_tool_hidden(
                    adb.clone(),
                    vec![
                        "-s".into(),
                        serial.into(),
                        "shell".into(),
                        "input".into(),
                        "keyevent".into(),
                        "67".into(),
                    ],
                    Duration::from_secs(5),
                )
                .await;
            }
            let via = if crate::mobile_emulator::manager().try_live_type_text(serial, text_val) { "scrcpy" } else {
                let encoded = encode_adb_input_text(text_val);
                let (code, _, stderr) = run_tool_hidden(adb.clone(), vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "text".into(), encoded], Duration::from_secs(10)).await?;
                if code != 0 { return Err(format!("adb text input failed: {stderr}")); }
                "adb"
            };
            if step.get("submit").and_then(Value::as_bool) == Some(true) && !crate::mobile_emulator::manager().try_live_keycode(serial, 66) {
                let _ = run_tool_hidden(adb, vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "keyevent".into(), "66".into()], Duration::from_secs(5)).await;
            }
            Ok((json!({ "ok": true, "op": op, "typedChars": text_val.chars().count(), "via": via }), elem))
        }
        "key" | "press" => {
            let key_raw = step.get("key").or_else(|| step.get("value")).and_then(Value::as_str).ok_or_else(|| "Step `key` requires `key` name or keycode.".to_string())?;
            let keycode = resolve_android_keycode(key_raw)?;
            if crate::mobile_emulator::manager().try_live_keycode(serial, keycode as i32) {
                return Ok((json!({ "ok": true, "op": "key", "keycode": keycode, "via": "scrcpy" }), None));
            }
            let (code, _, stderr) = run_tool_hidden(adb, vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "keyevent".into(), keycode.to_string()], Duration::from_secs(10)).await?;
            if code != 0 { return Err(format!("adb keyevent failed: {stderr}")); }
            Ok((json!({ "ok": true, "op": "key", "keycode": keycode, "via": "adb" }), None))
        }
        "swipe" | "scroll" => {
            let (w, h) = {
                let map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
                map.get(serial)
                    .map(|s| (s.screen_width.max(320), s.screen_height.max(480)))
                    .unwrap_or((1080, 2400))
            };
            let dir = step
                .get("direction")
                .and_then(Value::as_str)
                .unwrap_or("down")
                .trim()
                .to_ascii_lowercase();
            let (x1, y1, x2, y2) = match (
                step.get("x1").and_then(Value::as_i64),
                step.get("y1").and_then(Value::as_i64),
                step.get("x2").and_then(Value::as_i64),
                step.get("y2").and_then(Value::as_i64),
            ) {
                (Some(a), Some(b), Some(c), Some(d)) => (a as i32, b as i32, c as i32, d as i32),
                _ => match dir.as_str() {
                    "up" => (w / 2, h / 4, w / 2, (h * 3) / 4),
                    "left" => (w / 5, h / 2, (w * 4) / 5, h / 2),
                    "right" => ((w * 4) / 5, h / 2, w / 5, h / 2),
                    _ => (w / 2, (h * 3) / 4, w / 2, h / 4),
                },
            };
            let dur_ms = step.get("durationMs").or_else(|| step.get("duration_ms")).and_then(Value::as_u64).unwrap_or(500).clamp(100, 2000);
            if crate::mobile_emulator::manager().try_live_swipe_native_px(serial, x1, y1, x2, y2, w, h, dur_ms) {
                return Ok((json!({ "ok": true, "op": "swipe", "direction": dir, "from": [x1, y1], "to": [x2, y2], "via": "scrcpy" }), None));
            }
            let (code, _, stderr) = run_tool_hidden(adb, vec!["-s".into(), serial.into(), "shell".into(), "input".into(), "swipe".into(), x1.to_string(), y1.to_string(), x2.to_string(), y2.to_string(), dur_ms.to_string()], Duration::from_secs(10)).await?;
            if code != 0 { return Err(format!("adb swipe failed: {stderr}")); }
            Ok((json!({ "ok": true, "op": "swipe", "direction": dir, "from": [x1, y1], "to": [x2, y2], "via": "adb" }), None))
        }
        "scroll_to" => {
            let needle = step
                .get("text")
                .or_else(|| step.get("value"))
                .or_else(|| step.get("query"))
                .and_then(Value::as_str)
                .ok_or_else(|| "Step `scroll_to` requires `text` or `query`.".to_string())?;
            let max_swipes = step.get("maxSwipes").and_then(Value::as_u64).unwrap_or(5).clamp(1, 12);
            let mut found = false;
            for _ in 0..=max_swipes {
                let snap = capture_android_snapshot(
                    serial,
                    session_id,
                    thread_id,
                    BrowserReadMode::Auto,
                    true,
                    AndroidLayoutFilter::default(),
                    None,
                    agent,
                    provider,
                    model,
                )
                .await?;
                if snap
                    .get("snapshot")
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.to_ascii_lowercase().contains(&needle.to_ascii_lowercase()))
                {
                    found = true;
                    break;
                }
                let (w, h) = {
                    let map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
                    map.get(serial)
                        .map(|s| (s.screen_width.max(320), s.screen_height.max(480)))
                        .unwrap_or((1080, 2400))
                };
                let _ = run_tool_hidden(
                    adb.clone(),
                    vec![
                        "-s".into(),
                        serial.into(),
                        "shell".into(),
                        "input".into(),
                        "swipe".into(),
                        (w / 2).to_string(),
                        ((h * 3) / 4).to_string(),
                        (w / 2).to_string(),
                        (h / 4).to_string(),
                        "550".into(),
                    ],
                    Duration::from_secs(10),
                )
                .await;
                tokio::time::sleep(Duration::from_millis(250)).await;
            }
            if !found {
                return Err(format!("scroll_to could not find '{needle}' after {max_swipes} swipes."));
            }
            Ok((json!({ "ok": true, "op": "scroll_to", "text": needle }), None))
        }
        "wait_for" => {
            let timeout_ms = step
                .get("timeoutMs")
                .or_else(|| step.get("timeout_ms"))
                .or_else(|| step.get("ms"))
                .and_then(Value::as_u64)
                .unwrap_or(1500)
                .clamp(50, 15_000);
            if let Some(expected_text) = step.get("text").and_then(Value::as_str) {
                let deadline = Instant::now() + Duration::from_millis(timeout_ms);
                loop {
                    let snap = capture_android_snapshot(
                        serial,
                        session_id,
                        thread_id,
                        BrowserReadMode::Auto,
                        true,
                        AndroidLayoutFilter::default(),
                        None,
                        agent,
                        provider,
                        model,
                    )
                    .await?;
                    if snap
                        .get("snapshot")
                        .and_then(Value::as_str)
                        .is_some_and(|s| s.to_ascii_lowercase().contains(&expected_text.to_ascii_lowercase()))
                    {
                        return Ok((json!({ "ok": true, "op": "wait_for", "text": expected_text }), None));
                    }
                    if Instant::now() >= deadline {
                        return Err(format!("Timed out waiting for Android text '{expected_text}'."));
                    }
                    tokio::time::sleep(Duration::from_millis(450)).await;
                }
            } else {
                tokio::time::sleep(Duration::from_millis(timeout_ms)).await;
                Ok((json!({ "ok": true, "op": "wait_for", "waitedMs": timeout_ms }), None))
            }
        }
        "assert_text" | "assert_absent" => {
            let expected = step
                .get("text")
                .or_else(|| step.get("expected"))
                .or_else(|| step.get("value"))
                .and_then(Value::as_str)
                .ok_or_else(|| format!("Step `{op}` requires `text` or `expected`."))?;
            let snap = capture_android_snapshot(
                serial,
                session_id,
                thread_id,
                BrowserReadMode::Full,
                true,
                AndroidLayoutFilter::default(),
                None,
                agent,
                provider,
                model,
            )
            .await?;
            let body = snap.get("snapshot").and_then(Value::as_str).unwrap_or("");
            let contains = body.to_ascii_lowercase().contains(&expected.to_ascii_lowercase());
            if op == "assert_text" && !contains {
                return Err(format!("assert_text failed: '{expected}' not visible on screen."));
            }
            if op == "assert_absent" && contains {
                return Err(format!("assert_absent failed: '{expected}' is still visible on screen."));
            }
            Ok((json!({ "ok": true, "op": op, "expected": expected }), None))
        }
        "assert_package" => {
            let expected_pkg = step
                .get("package")
                .or_else(|| step.get("expected"))
                .and_then(Value::as_str)
                .ok_or_else(|| "assert_package requires `package`.".to_string())?;
            let (pkg, act) = detect_foreground_package_activity(&adb, serial).await;
            if !pkg.eq_ignore_ascii_case(expected_pkg.trim()) {
                return Err(format!("assert_package failed: expected '{expected_pkg}', got '{pkg}'."));
            }
            Ok((json!({ "ok": true, "op": "assert_package", "package": pkg, "activity": act }), None))
        }
        "assert_no_crashes" => {
            let (code, stdout, _) = run_tool_hidden(
                adb,
                vec!["-s".into(), serial.into(), "logcat".into(), "-d".into(), "-t".into(), "150".into()],
                Duration::from_secs(10),
            )
            .await?;
            if code != 0 {
                return Err("Failed reading logcat for assert_no_crashes.".to_string());
            }
            let crashes = count_crashes_in_logcat(&stdout);
            if crashes > 0 {
                return Err(format!("assert_no_crashes failed: detected {crashes} FATAL/ANR entries in logcat."));
            }
            Ok((json!({ "ok": true, "op": "assert_no_crashes", "crashes": 0 }), None))
        }
        "launch" => {
            let pkg = validate_package_name(
                step.get("package")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "launch step requires `package`.".to_string())?,
            )?;
            let mut args = vec!["-s".into(), serial.into(), "shell".into()];
            if let Some(act) = step.get("activity").and_then(Value::as_str).filter(|s| !s.trim().is_empty()) {
                let valid_act = validate_activity_name(act)?;
                args.extend(["am".into(), "start".into(), "-n".into(), format!("{pkg}/{valid_act}")]);
            } else {
                args.extend([
                    "monkey".into(),
                    "-p".into(),
                    pkg.clone(),
                    "-c".into(),
                    "android.intent.category.LAUNCHER".into(),
                    "1".into(),
                ]);
            }
            let (code, _, stderr) = run_tool_hidden(adb, args, Duration::from_secs(15)).await?;
            if code != 0 {
                return Err(format!("Failed launching '{pkg}': {stderr}"));
            }
            Ok((json!({ "ok": true, "op": "launch", "package": pkg }), None))
        }
        "stop_app" => {
            let pkg = validate_package_name(
                step.get("package")
                    .and_then(Value::as_str)
                    .ok_or_else(|| "stop_app step requires `package`.".to_string())?,
            )?;
            let (code, _, stderr) = run_tool_hidden(
                adb,
                vec![
                    "-s".into(),
                    serial.into(),
                    "shell".into(),
                    "am".into(),
                    "force-stop".into(),
                    pkg.clone(),
                ],
                Duration::from_secs(10),
            )
            .await?;
            if code != 0 {
                return Err(format!("Failed stopping '{pkg}': {stderr}"));
            }
            Ok((json!({ "ok": true, "op": "stop_app", "package": pkg }), None))
        }
        "deep_link" => {
            let uri = validate_deep_link_uri(
                step.get("uri")
                    .or_else(|| step.get("url"))
                    .and_then(Value::as_str)
                    .ok_or_else(|| "deep_link step requires `uri`.".to_string())?,
            )?;
            let (code, _, stderr) = run_tool_hidden(
                adb,
                vec![
                    "-s".into(),
                    serial.into(),
                    "shell".into(),
                    "am".into(),
                    "start".into(),
                    "-a".into(),
                    "android.intent.action.VIEW".into(),
                    "-d".into(),
                    format!("'{uri}'"),
                ],
                Duration::from_secs(12),
            )
            .await?;
            if code != 0 {
                return Err(format!("deep_link '{uri}' failed: {stderr}"));
            }
            Ok((json!({ "ok": true, "op": "deep_link", "uri": uri }), None))
        }
        other => Err(format!("Unsupported Android step operation '{other}'.")),
    }
}

fn check_paused_or_takeover(serial: &str, action_label: &str) -> Option<Value> {
    let map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let sess = map.get(serial)?;
    if sess.paused_for_auth || sess.takeover_requested {
        Some(json!({
            "ok": false,
            "action": action_label,
            "deviceSerial": serial,
            "pausedForUser": sess.paused_for_auth,
            "sensitiveKind": sess.sensitive_kind,
            "takeoverRequested": sess.takeover_requested,
            "error": if sess.paused_for_auth {
                "Paused on sensitive Android screen. Complete auth manually and run action='resume'."
            } else {
                "User took over device control. Run action='resume' before continuing."
            },
            "hostFacts": sess.host_facts(),
        }))
    } else {
        None
    }
}

async fn execute_android_batch(
    serial: &str,
    session_id: &str,
    thread_id: Option<&str>,
    steps: &[Value],
    include_snapshot: bool,
    auto_save_intent: Option<&str>,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let mut results = Vec::with_capacity(steps.len());
    let mut recipe_steps = Vec::new();
    let mut used_slots = HashSet::new();

    for (idx, step) in steps.iter().enumerate() {
        if let Some(mut pause_err) = check_paused_or_takeover(serial, "batch") {
            pause_err["completedSteps"] = json!(idx);
            pause_err["results"] = json!(results);
            return pause_err;
        }
        match execute_single_android_step(
            serial, step, session_id, thread_id, agent, provider, model,
        )
        .await
        {
            Ok((res, elem)) => {
                if let Some(rs) = step_to_android_recipe(idx, step, elem.as_ref(), &mut used_slots) {
                    recipe_steps.push(rs);
                }
                results.push(json!({ "index": idx, "result": res }));
            }
            Err(err) => {
                return json!({
                    "ok": false,
                    "action": "batch",
                    "deviceSerial": serial,
                    "completedSteps": idx,
                    "error": err,
                    "results": results,
                });
            }
        }
    }

    let mut auto_saved_recipe: Option<String> = None;
    if !recipe_steps.is_empty() {
        if let Some(intent) = auto_save_intent.map(str::trim).filter(|s| !s.is_empty()) {
            let saved = save_android_recipe(serial, intent, recipe_steps.clone());
            if saved.get("ok").and_then(Value::as_bool) == Some(true) {
                auto_saved_recipe = saved
                    .get("recipeKey")
                    .and_then(Value::as_str)
                    .map(str::to_string);
            }
        } else if recipe_steps.len() >= 2 {
            let sig: String = recipe_steps
                .iter()
                .map(|s| format!("{}:{}", s.action, s.primary_locator.name))
                .collect::<Vec<_>>()
                .join(">");
            let pkg = sessions_map()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .get(serial)
                .map(|s| s.last_package.clone())
                .unwrap_or_default();
            let count = {
                let mut map = flow_freq_map().lock().unwrap_or_else(|e| e.into_inner());
                let e = map.entry(format!("{pkg}|{sig}")).or_insert(0);
                *e += 1;
                *e
            };
            if count >= 2 {
                let first = recipe_steps.first().map(|s| s.action.as_str()).unwrap_or("flow");
                let last = recipe_steps.last().map(|s| s.action.as_str()).unwrap_or("done");
                let intent = format!("auto:android:{first}_{last}");
                let saved = save_android_recipe(serial, &intent, recipe_steps);
                if saved.get("ok").and_then(Value::as_bool) == Some(true) {
                    auto_saved_recipe = saved
                        .get("recipeKey")
                        .and_then(Value::as_str)
                        .map(str::to_string);
                }
            }
        }
    }

    let mut snap = if include_snapshot {
        capture_android_snapshot(
            serial,
            session_id,
            thread_id,
            BrowserReadMode::Auto,
            false,
            AndroidLayoutFilter::default(),
            None,
            agent,
            provider,
            model,
        )
        .await
        .ok()
    } else {
        None
    };
    if let Some(Value::Object(ref mut m)) = snap {
        m.remove("hostFacts");
    }

    let host_facts = sessions_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(serial)
        .map(AndroidDeviceSession::host_facts);

    json!({
        "ok": true,
        "action": "batch",
        "deviceSerial": serial,
        "completedSteps": steps.len(),
        "totalSteps": steps.len(),
        "results": results,
        "autoSavedRecipe": auto_saved_recipe,
        "snapshot": snap,
        "hostFacts": host_facts,
    })
}

fn save_android_recipe(serial: &str, intent: &str, steps: Vec<BrowserActionStep>) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable" });
    };
    let (pkg, act, struct_hash, landmark_keys) = sessions_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(serial)
        .map(|s| {
            (
                s.last_package.clone(),
                s.last_activity.clone(),
                s.last_structure_hash.clone(),
                s.last_landmark_keys.clone(),
            )
        })
        .unwrap_or_else(|| {
            (
                "unknown.app".to_string(),
                "Main".to_string(),
                String::new(),
                Vec::new(),
            )
        });

    let url = format!("android://{pkg}/{act}");
    let origin = extract_origin(&url);
    let route_pattern = canonicalize_route(&url);
    let recipe = BrowserRecipe {
        recipe_key: BrowserRecipeStore::make_recipe_key(&origin, &route_pattern, intent),
        origin,
        route_pattern,
        structure_hash: struct_hash,
        landmark_keys,
        intent: intent.to_string(),
        steps,
        success_count: 1,
        failure_count: 0,
        consecutive_failures: 0,
        quarantined: false,
        last_verified_at: 0,
        expires_at: 0,
        created_at: 0,
    };
    match engine.browser_recipes().upsert_recipe(recipe) {
        Ok(saved) => json!({
            "ok": true,
            "recipeKey": saved.recipe_key,
            "origin": saved.origin,
            "routePattern": saved.route_pattern,
            "intent": saved.intent,
            "steps": saved.steps.len(),
        }),
        Err(err) => json!({ "ok": false, "error": format!("Failed saving Android recipe: {err}") }),
    }
}

async fn replay_android_recipe(
    serial: &str,
    session_id: &str,
    thread_id: Option<&str>,
    intent: &str,
    params: &Value,
    agent: &str,
    provider: &str,
    model: &str,
) -> Value {
    let Ok(engine) = crate::context_monitor::shared_context_engine() else {
        return json!({ "ok": false, "error": "kite-ctx store unavailable" });
    };
    let (mut pkg, mut act, mut struct_hash, mut landmark_keys) = sessions_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(serial)
        .map(|s| {
            (
                s.last_package.clone(),
                s.last_activity.clone(),
                s.last_structure_hash.clone(),
                s.last_landmark_keys.clone(),
            )
        })
        .unwrap_or_else(|| {
            (
                "unknown.app".to_string(),
                "Main".to_string(),
                String::new(),
                Vec::new(),
            )
        });
    if struct_hash.is_empty() {
        let _ = capture_android_snapshot(
            serial,
            session_id,
            thread_id,
            BrowserReadMode::Auto,
            false,
            AndroidLayoutFilter::default(),
            None,
            agent,
            provider,
            model,
        )
        .await;
        if let Some(s) = sessions_map()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(serial)
        {
            pkg = s.last_package.clone();
            act = s.last_activity.clone();
            struct_hash = s.last_structure_hash.clone();
            landmark_keys = s.last_landmark_keys.clone();
        }
    }
    let url = format!("android://{pkg}/{act}");
    let origin = extract_origin(&url);
    let route = canonicalize_route(&url);

    let recipe = match engine.browser_recipes().resolve(
        &origin,
        &route,
        intent,
        &struct_hash,
        &landmark_keys,
    ) {
        Ok(RecipeLookupResult::Hit { recipe, .. }) => recipe,
        Ok(RecipeLookupResult::Quarantined { recipe_key, reason }) => {
            return json!({ "ok": false, "status": "quarantined", "recipeKey": recipe_key, "reason": reason });
        }
        Ok(RecipeLookupResult::StructureMismatch {
            recipe_key,
            similarity,
            threshold,
        }) => {
            return json!({ "ok": false, "status": "structure_mismatch", "recipeKey": recipe_key, "similarity": similarity, "threshold": threshold });
        }
        Ok(RecipeLookupResult::Miss) => {
            return json!({ "ok": false, "status": "miss", "origin": origin, "route": route, "intent": intent });
        }
        Err(err) => return json!({ "ok": false, "error": format!("Recipe lookup failed: {err}") }),
    };

    let mut param_map: HashMap<String, String> = HashMap::new();
    if let Some(obj) = params.as_object() {
        for (k, v) in obj {
            let rendered = match v {
                Value::String(s) => s.clone(),
                Value::Number(n) => n.to_string(),
                Value::Bool(b) => b.to_string(),
                _ => continue,
            };
            param_map.insert(k.clone(), rendered);
        }
    }
    let steps = match engine
        .browser_recipes()
        .substitute_params(&recipe.steps, &param_map)
    {
        Ok(s) => s,
        Err(err) => {
            return json!({ "ok": false, "status": "param_error", "error": format!("{err}") });
        }
    };
    let mut healed = Vec::new();
    for (idx, step) in steps.iter().enumerate() {
        let mut payload = json!({
            "op": step.action,
            "locator": step.primary_locator,
            "fallbackLocators": step.fallback_locators,
        });
        if let Some(ref val) = step.value_or_param {
            payload["value"] = json!(val);
            if matches!(step.action.as_str(), "type" | "assert_text") {
                payload["text"] = json!(val);
            }
        }
        match execute_single_android_step(
            serial, &payload, session_id, thread_id, agent, provider, model,
        )
        .await
        {
            Ok((_, Some(elem))) if elem.locator != step.primary_locator => {
                let _ = engine.browser_recipes().patch_step_and_heal(
                    &recipe.recipe_key,
                    step.step_index,
                    elem.locator,
                    None,
                    None,
                );
                healed.push(idx);
            }
            Ok(_) => {}
            Err(err) => {
                let quarantined = engine
                    .browser_recipes()
                    .record_failure(&recipe.recipe_key)
                    .unwrap_or(false);
                return json!({
                    "ok": false,
                    "action": "replay",
                    "status": "needs_self_heal",
                    "recipeKey": recipe.recipe_key,
                    "failedStepIndex": idx,
                    "error": err,
                    "quarantined": quarantined,
                });
            }
        }
    }

    let _ = engine.browser_recipes().record_success(&recipe.recipe_key);
    let saved_tokens = steps.len().saturating_mul(1800).max(1200);
    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: session_id.to_string(),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        category: "android".to_string(),
        command_or_tool: "android:recipe_replay".to_string(),
        raw_tokens: saved_tokens,
        compressed_tokens: 0,
        cache_hit: true,
        overhead_ms: 1,
    });
    let _ = engine.browser_cost().record_op(&BrowserCostOpInput {
        session_id: session_id.to_string(),
        thread_id: thread_id.map(str::to_string),
        agent: agent.to_string(),
        provider: provider.to_string(),
        model: model.to_string(),
        origin,
        op_kind: "android_replay".to_string(),
        raw_tokens: saved_tokens,
        delivered_tokens: 0,
        is_recipe_replay: true,
        ..Default::default()
    });

    let host_facts = sessions_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .get(serial)
        .map(AndroidDeviceSession::host_facts);

    json!({
        "ok": true,
        "action": "replay",
        "status": "replayed",
        "deviceSerial": serial,
        "recipeKey": recipe.recipe_key,
        "intent": intent,
        "stepsExecuted": steps.len(),
        "healedSteps": healed,
        "tokensSaved": saved_tokens,
        "hostFacts": host_facts,
    })
}

/// Unified dispatcher shared by `kite_android` MCP and `kite android` CLI commands.
pub async fn execute_android_action(app: Option<&tauri::AppHandle>, request: &Value) -> Value {
    let action = request
        .get("action")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let session_id = request
        .get("sessionId")
        .or_else(|| request.get("session_id"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    let thread_id = request
        .get("threadId")
        .or_else(|| request.get("thread_id"))
        .and_then(Value::as_str)
        .map(|s| s.strip_prefix("thread:").unwrap_or(s));
    let agent = request
        .get("agent")
        .and_then(Value::as_str)
        .unwrap_or("android-agent");
    let provider = request
        .get("provider")
        .and_then(Value::as_str)
        .unwrap_or("local");
    let model = request
        .get("model")
        .and_then(Value::as_str)
        .unwrap_or("android-cli");
    let background = request
        .get("background")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    match action.as_str() {
        "discover" => {
            let android_bin = resolve_android_cli_path();
            let adb_bin = resolve_adb_path();
            let devices = if let Some(ref adb) = adb_bin {
                match run_tool_hidden(
                    adb.clone(),
                    vec!["devices".into(), "-l".into()],
                    Duration::from_secs(8),
                )
                .await
                {
                    Ok((0, out, _)) => parse_adb_devices_output(&out),
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };
            let emulators = if let Some(ref cli) = android_bin {
                match run_tool_hidden(
                    cli.clone(),
                    vec!["emulator".into(), "list".into()],
                    Duration::from_secs(8),
                )
                .await
                {
                    Ok((0, out, _)) => parse_emulator_list_output(&out),
                    _ => Vec::new(),
                }
            } else {
                Vec::new()
            };
            let sidecar_snaps = global_sidecar_supervisor().list_snapshots();
            let device_hub_status = sidecar_snaps
                .iter()
                .find(|s| s.namespaced_id == DEVICE_HUB_SIDECAR_ID)
                .cloned();
            let compose_preview_status = sidecar_snaps
                .iter()
                .find(|s| s.namespaced_id == COMPOSE_PREVIEW_SIDECAR_ID)
                .cloned();
            let pkg_hint = request
                .get("package")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let (app_atlas, recipe_count) = crate::context_monitor::shared_context_engine()
                .ok()
                .map(|eng| {
                    if let Some(pkg) = pkg_hint {
                        let origin = format!("android://{pkg}");
                        let atlas = read_app_atlas(&eng, &origin);
                        let rc = eng
                            .browser_recipes()
                            .list_for_origin(&origin)
                            .map(|r| r.len())
                            .unwrap_or(0);
                        (atlas, rc)
                    } else {
                        (None, 0)
                    }
                })
                .unwrap_or((None, 0));
            json!({
                "ok": true,
                "action": "discover",
                "androidCliPath": android_bin.map(|p| p.to_string_lossy().into_owned()),
                "adbPath": adb_bin.map(|p| p.to_string_lossy().into_owned()),
                "devices": devices,
                "avds": emulators,
                "deviceHubSidecar": device_hub_status,
                "composePreviewSidecar": compose_preview_status,
                "deviceHubAvailability": crate::plugin_runtime::availability::diagnose_sidecar_availability(DEVICE_HUB_SIDECAR_ID, None),
                "composePreviewAvailability": crate::plugin_runtime::availability::diagnose_sidecar_availability(COMPOSE_PREVIEW_SIDECAR_ID, None),
                "appAtlas": app_atlas,
                "recipeCount": recipe_count,
            })
        }
        "emulator" => {
            let op = request
                .get("op")
                .or_else(|| request.get("subcommand"))
                .and_then(Value::as_str)
                .unwrap_or("list")
                .trim()
                .to_ascii_lowercase();
            let Some(android_bin) = resolve_android_cli_path() else {
                return json!({ "ok": false, "error": "Android CLI (`android.exe`) not found." });
            };
            match op.as_str() {
                "list" => match run_tool_hidden(
                    android_bin,
                    vec!["emulator".into(), "list".into()],
                    Duration::from_secs(10),
                )
                .await
                {
                    Ok((0, out, _)) => json!({ "ok": true, "action": "emulator", "op": "list", "avds": parse_emulator_list_output(&out) }),
                    Ok((_, _, err)) => json!({ "ok": false, "error": err }),
                    Err(err) => json!({ "ok": false, "error": err }),
                },
                "start" => {
                    let avd = match validate_avd_name(
                        request
                            .get("avd")
                            .or_else(|| request.get("device"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(v) => v,
                        Err(err) => return json!({ "ok": false, "error": err }),
                    };
                    let avd = avd.as_str();
                    let allow_multiple = request
                        .get("allowMultiple")
                        .or_else(|| request.get("allow_multiple"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let mut online = Vec::new();
                    if let Some(adb) = resolve_adb_path() {
                        if let Ok((0, out, _)) = run_tool_hidden(
                            adb.clone(),
                            vec!["devices".into(), "-l".into()],
                            Duration::from_secs(8),
                        )
                        .await
                        {
                            for rec in parse_adb_devices_output(&out) {
                                if rec.state != "device" {
                                    continue;
                                }
                                let avd_name = if rec.is_emulator {
                                    run_tool_hidden(
                                        adb.clone(),
                                        vec!["-s".into(), rec.serial.clone(), "emu".into(), "avd".into(), "name".into()],
                                        Duration::from_secs(4),
                                    )
                                    .await
                                    .ok()
                                    .and_then(|(c, o, _)| {
                                        if c == 0 {
                                            o.lines().next().map(|l| l.trim().to_string()).filter(|s| !s.is_empty())
                                        } else {
                                            None
                                        }
                                    })
                                } else {
                                    None
                                };
                                online.push(OnlineAndroidDeviceSummary {
                                    serial: rec.serial,
                                    is_emulator: rec.is_emulator,
                                    avd_name,
                                });
                            }
                        }
                    }
                    match check_emulator_launch_allowed(&online, avd, allow_multiple) {
                        Ok(EmulatorLaunchDecision::ReuseRunning { serial }) => {
                            reveal_device_hub_if_needed(app, background, Some(&serial));
                            json!({
                                "ok": true,
                                "action": "emulator",
                                "op": "start",
                                "avd": avd,
                                "reused": true,
                                "deviceSerial": serial,
                            })
                        }
                        Ok(EmulatorLaunchDecision::LaunchNew) => {
                            let windowed = request
                                .get("windowed")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                            let headless = if windowed {
                                false
                            } else {
                                request
                                    .get("headless")
                                    .and_then(Value::as_bool)
                                    .unwrap_or(true)
                            };
                            let cold = request
                                .get("cold")
                                .and_then(Value::as_bool)
                                .unwrap_or(false);
                            let start_args = match build_emulator_start_args(avd, headless, cold) {
                                Ok(a) => a,
                                Err(err) => return json!({ "ok": false, "error": err }),
                            };
                            match run_tool_hidden(
                                android_bin,
                                start_args,
                                Duration::from_secs(EMULATOR_TIMEOUT_SECS),
                            )
                            .await
                            {
                                Ok((0, out, _)) => {
                                    let serial = resolve_target_serial(request).await.ok();
                                    reveal_device_hub_if_needed(app, background, serial.as_deref());
                                    emit_android_session_updated(app, serial.as_deref());
                                    json!({
                                        "ok": true,
                                        "action": "emulator",
                                        "op": "start",
                                        "avd": avd,
                                        "headless": headless,
                                        "cold": cold,
                                        "reused": false,
                                        "deviceSerial": serial,
                                        "output": out.trim(),
                                    })
                                }
                                Ok((_, _, err)) => json!({ "ok": false, "error": format!("Emulator start failed: {err}") }),
                                Err(err) => json!({ "ok": false, "error": err }),
                            }
                        }
                        Err(err) => json!({ "ok": false, "error": err }),
                    }
                }
                "stop" => {
                    let avd = match validate_avd_name(
                        request
                            .get("avd")
                            .or_else(|| request.get("device"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(v) => v,
                        Err(err) => return json!({ "ok": false, "error": err }),
                    };
                    if let Ok((0, out, _)) = run_tool_hidden(
                        android_bin,
                        vec!["emulator".into(), "stop".into(), avd.clone()],
                        Duration::from_secs(20),
                    )
                    .await
                    {
                        return json!({ "ok": true, "action": "emulator", "op": "stop", "avd": avd, "output": out.trim() });
                    }
                    json!({ "ok": false, "error": format!("Failed stopping AVD '{avd}'.") })
                }
                "profiles" => {
                    match ensure_sidecar_http_base(DEVICE_HUB_SIDECAR_ID).await {
                        Ok(base) => match sidecar_http_json(
                            reqwest::Method::GET,
                            &format!("{base}/api/profiles"),
                            None,
                            None,
                            15,
                        )
                        .await
                        {
                            Ok(body) => json!({
                                "ok": true,
                                "action": "emulator",
                                "op": "profiles",
                                "profiles": body.get("profiles").cloned().unwrap_or(body),
                            }),
                            Err(err) => json!({ "ok": false, "action": "emulator", "op": "profiles", "error": err }),
                        },
                        Err(err) => json!({ "ok": false, "action": "emulator", "op": "profiles", "error": err }),
                    }
                }
                "create" => {
                    let profile = match validate_avd_profile(
                        request
                            .get("profile")
                            .or_else(|| request.get("avd"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(v) => v,
                        Err(err) => return json!({ "ok": false, "error": err }),
                    };
                    let custom_name = match request
                        .get("name")
                        .or_else(|| {
                            if request.get("profile").is_some() {
                                request.get("avd")
                            } else {
                                None
                            }
                        })
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        Some(raw) => match validate_avd_name(raw) {
                            Ok(v) => Some(v),
                            Err(err) => return json!({ "ok": false, "error": err }),
                        },
                        None => None,
                    };
                    reveal_device_hub_if_needed(app, background, None);
                    if custom_name.is_none() {
                        if let Ok(base) = ensure_sidecar_http_base(DEVICE_HUB_SIDECAR_ID).await {
                            if let Ok(body) = sidecar_http_json(
                                reqwest::Method::POST,
                                &format!("{base}/api/create"),
                                None,
                                Some(json!({ "profile": profile })),
                                30,
                            )
                            .await
                            {
                                return json!({
                                    "ok": true,
                                    "action": "emulator",
                                    "op": "create",
                                    "profile": profile,
                                    "via": "device-hub",
                                    "job": body,
                                });
                            }
                        }
                    }
                    let mut args = vec!["emulator".into(), "create".into(), profile.clone()];
                    if let Some(name) = custom_name.as_ref() {
                        args.push("--name".into());
                        args.push(name.clone());
                    }
                    match run_tool_hidden(android_bin, args, Duration::from_secs(EMULATOR_TIMEOUT_SECS)).await {
                        Ok((0, out, _)) => json!({
                            "ok": true,
                            "action": "emulator",
                            "op": "create",
                            "profile": profile,
                            "avd": custom_name,
                            "via": "android-cli",
                            "output": out.trim(),
                        }),
                        Ok((_, _, err)) => json!({ "ok": false, "action": "emulator", "op": "create", "error": format!("AVD create failed: {err}") }),
                        Err(err) => json!({ "ok": false, "action": "emulator", "op": "create", "error": err }),
                    }
                }
                "remove" => {
                    let avd = match validate_avd_name(
                        request
                            .get("avd")
                            .or_else(|| request.get("device"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(v) => v,
                        Err(err) => return json!({ "ok": false, "error": err }),
                    };
                    let force = request.get("force").and_then(Value::as_bool).unwrap_or(false);
                    if let Ok(base) = ensure_sidecar_http_base(DEVICE_HUB_SIDECAR_ID).await {
                        if let Ok(body) = sidecar_http_json(
                            reqwest::Method::POST,
                            &format!("{base}/api/remove"),
                            None,
                            Some(json!({ "device": avd, "force": force })),
                            30,
                        )
                        .await
                        {
                            return json!({
                                "ok": true,
                                "action": "emulator",
                                "op": "remove",
                                "avd": avd,
                                "via": "device-hub",
                                "job": body,
                            });
                        }
                    }
                    let mut args = vec!["emulator".into(), "remove".into(), avd.clone()];
                    if force {
                        args.push("--force".into());
                    }
                    match run_tool_hidden(android_bin, args, Duration::from_secs(30)).await {
                        Ok((0, out, _)) => json!({
                            "ok": true,
                            "action": "emulator",
                            "op": "remove",
                            "avd": avd,
                            "via": "android-cli",
                            "output": out.trim(),
                        }),
                        Ok((_, _, err)) => json!({ "ok": false, "action": "emulator", "op": "remove", "error": format!("AVD remove failed: {err}") }),
                        Err(err) => json!({ "ok": false, "action": "emulator", "op": "remove", "error": err }),
                    }
                }
                other => json!({ "ok": false, "error": format!("Unknown emulator op '{other}'. Expected: list, start, stop, profiles, create, remove.") }),
            }
        }
        "open" | "launch" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "open");
            reveal_device_hub_if_needed(app, background, Some(&serial));

            if let Some(apk_raw) = request
                .get("apkPath")
                .or_else(|| request.get("apk_path"))
                .or_else(|| request.get("apk"))
                .and_then(Value::as_str)
                .filter(|s| !s.trim().is_empty())
            {
                let apk = match validate_apk_path(apk_raw) {
                    Ok(p) => p,
                    Err(err) => return json!({ "ok": false, "error": err }),
                };
                let mut installed = false;
                let mut primary_err = String::new();
                if let Some(android_bin) = resolve_android_cli_path() {
                    match run_tool_hidden(
                        android_bin,
                        vec![
                            "install".into(),
                            "--device".into(),
                            serial.clone(),
                            apk.to_string_lossy().into_owned(),
                        ],
                        Duration::from_secs(INSTALL_TIMEOUT_SECS),
                    )
                    .await
                    {
                        Ok((0, _, _)) => installed = true,
                        Ok((_, _, err)) => primary_err = err,
                        Err(err) => primary_err = err,
                    }
                }
                if !installed {
                    let Some(adb) = resolve_adb_path() else {
                        return json!({
                            "ok": false,
                            "error": format!("APK install failed (no adb fallback available): {primary_err}")
                        });
                    };
                    match run_tool_hidden(
                        adb,
                        vec![
                            "-s".into(),
                            serial.clone(),
                            "install".into(),
                            "-r".into(),
                            apk.to_string_lossy().into_owned(),
                        ],
                        Duration::from_secs(INSTALL_TIMEOUT_SECS),
                    )
                    .await
                    {
                        Ok((0, _, _)) => {}
                        Ok((_, _, err)) => {
                            return json!({
                                "ok": false,
                                "error": format!("APK install failed ({primary_err}; adb install -r: {err})")
                            });
                        }
                        Err(err) => {
                            return json!({ "ok": false, "error": format!("APK install failed: {err}") });
                        }
                    }
                }
            }

            let pkg_opt = request
                .get("package")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let uri_opt = request
                .get("uri")
                .or_else(|| request.get("deepLink"))
                .or_else(|| request.get("deep_link"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());

            if let Some(uri) = uri_opt {
                let step = json!({ "op": "deep_link", "uri": uri });
                if let Err(err) = execute_single_android_step(
                    &serial, &step, session_id, thread_id, agent, provider, model,
                )
                .await
                {
                    return json!({ "ok": false, "error": err });
                }
            } else if let Some(pkg) = pkg_opt {
                let mut step = json!({ "op": "launch", "package": pkg });
                if let Some(act) = request.get("activity").and_then(Value::as_str) {
                    step["activity"] = json!(act);
                }
                if let Err(err) = execute_single_android_step(
                    &serial, &step, session_id, thread_id, agent, provider, model,
                )
                .await
                {
                    return json!({ "ok": false, "error": err });
                }
                tokio::time::sleep(Duration::from_millis(600)).await;
            }

            let include_snap = request
                .get("includeSnapshot")
                .or_else(|| request.get("include_snapshot"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let mut snap = if include_snap {
                match capture_android_snapshot(
                    &serial,
                    session_id,
                    thread_id,
                    read_mode_from_request(request),
                    request.get("fresh").and_then(Value::as_bool).unwrap_or(false),
                    filter_from_request(request),
                    pkg_opt,
                    agent,
                    provider,
                    model,
                )
                .await
                {
                    Ok(v) => Some(v),
                    Err(err) => return json!({ "ok": false, "error": err }),
                }
            } else {
                None
            };
            if let Some(Value::Object(ref mut m)) = snap {
                m.remove("hostFacts");
            }

            let (origin, available_recipes, app_atlas, host_facts) = {
                let sess = sessions_map()
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .get(&serial)
                    .cloned()
                    .unwrap_or_else(|| AndroidDeviceSession::new(&serial));
                let pkg_eff = pkg_opt.unwrap_or(&sess.last_package);
                let org = format!("android://{pkg_eff}");
                let route_url =
                    canonicalize_route(&format!("android://{pkg_eff}/{}", sess.last_activity));
                let (recipes, atlas) = crate::context_monitor::shared_context_engine()
                    .ok()
                    .map(|eng| {
                        let matching = eng
                            .browser_recipes()
                            .list_matching_recipes(&org, &route_url)
                            .unwrap_or_default();
                        let r: Vec<Value> = if !matching.is_empty() {
                            matching
                                .into_iter()
                                .filter_map(|item| serde_json::to_value(item).ok())
                                .collect()
                        } else {
                            eng.browser_recipes()
                                .list_for_origin(&org)
                                .unwrap_or_default()
                                .into_iter()
                                .filter(|item| !item.quarantined)
                                .map(|item| {
                                    let slots: Vec<String> = item
                                        .steps
                                        .iter()
                                        .filter_map(|st| st.param_slot.clone())
                                        .filter(|s| !s.trim().is_empty())
                                        .collect();
                                    json!({
                                        "recipeKey": item.recipe_key,
                                        "origin": item.origin,
                                        "routePattern": item.route_pattern,
                                        "intent": item.intent,
                                        "stepCount": item.steps.len(),
                                        "successCount": item.success_count,
                                        "lastVerifiedAt": item.last_verified_at,
                                        "paramSlots": slots,
                                    })
                                })
                                .collect()
                        };
                        let a = read_app_atlas(&eng, &org);
                        (r, a)
                    })
                    .unwrap_or_default();
                (org, recipes, atlas, sess.host_facts())
            };

            json!({
                "ok": true,
                "action": "open",
                "deviceSerial": serial,
                "origin": origin,
                "availableRecipes": available_recipes,
                "appAtlas": app_atlas,
                "snapshot": snap,
                "hostFacts": host_facts,
            })
        }
        "snapshot" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "snapshot");
            reveal_device_hub_if_needed(app, background, Some(&serial));
            match capture_android_snapshot(
                &serial,
                session_id,
                thread_id,
                read_mode_from_request(request),
                request.get("fresh").and_then(Value::as_bool).unwrap_or(false),
                filter_from_request(request),
                request.get("package").and_then(Value::as_str),
                agent,
                provider,
                model,
            )
            .await
            {
                Ok(v) => v,
                Err(err) => json!({ "ok": false, "action": "snapshot", "error": err }),
            }
        }
        "act" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            if let Some(pause_err) = check_paused_or_takeover(&serial, "act") {
                return pause_err;
            }
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "act");
            reveal_device_hub_if_needed(app, background, Some(&serial));
            let step = request.get("step").cloned().unwrap_or_else(|| request.clone());
            match execute_single_android_step(
                &serial, &step, session_id, thread_id, agent, provider, model,
            )
            .await
            {
                Ok((res, _)) => {
                    let include_snap = request
                        .get("includeSnapshot")
                        .or_else(|| request.get("include_snapshot"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    let mut snap = if include_snap {
                        capture_android_snapshot(
                            &serial,
                            session_id,
                            thread_id,
                            BrowserReadMode::Auto,
                            false,
                            AndroidLayoutFilter::default(),
                            None,
                            agent,
                            provider,
                            model,
                        )
                        .await
                        .ok()
                    } else {
                        None
                    };
                    if let Some(Value::Object(ref mut m)) = snap {
                        m.remove("hostFacts");
                    }
                    let host_facts = sessions_map()
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&serial)
                        .map(AndroidDeviceSession::host_facts);
                    json!({
                        "ok": true,
                        "action": "act",
                        "deviceSerial": serial,
                        "result": res,
                        "snapshot": snap,
                        "hostFacts": host_facts,
                    })
                }
                Err(err) => json!({ "ok": false, "action": "act", "deviceSerial": serial, "error": err }),
            }
        }
        "batch" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "batch");
            reveal_device_hub_if_needed(app, background, Some(&serial));
            let steps = request
                .get("steps")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if steps.is_empty() {
                return json!({ "ok": false, "action": "batch", "error": "`steps` array is required." });
            }
            let include_snap = request
                .get("includeSnapshot")
                .or_else(|| request.get("include_snapshot"))
                .and_then(Value::as_bool)
                .unwrap_or(true);
            let auto_intent = request
                .get("autoSaveIntent")
                .or_else(|| request.get("auto_save_intent"))
                .or_else(|| request.get("intent"))
                .and_then(Value::as_str);
            execute_android_batch(
                &serial,
                session_id,
                thread_id,
                &steps,
                include_snap,
                auto_intent,
                agent,
                provider,
                model,
            )
            .await
        }
        "save_recipe" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let intent = request.get("intent").and_then(Value::as_str).unwrap_or("").trim();
            if intent.is_empty() {
                return json!({ "ok": false, "error": "`intent` is required for save_recipe." });
            }
            let raw_steps = request
                .get("steps")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut used_slots = HashSet::new();
            let parsed_steps: Vec<BrowserActionStep> = raw_steps
                .iter()
                .enumerate()
                .filter_map(|(idx, s)| step_to_android_recipe(idx, s, None, &mut used_slots))
                .collect();
            if parsed_steps.is_empty() {
                return json!({ "ok": false, "error": "At least one supported Android step is required." });
            }
            save_android_recipe(&serial, intent, parsed_steps)
        }
        "replay" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let intent = request.get("intent").and_then(Value::as_str).unwrap_or("").trim();
            if intent.is_empty() {
                return json!({ "ok": false, "error": "`intent` is required for replay." });
            }
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "replay");
            reveal_device_hub_if_needed(app, background, Some(&serial));
            let params = request.get("params").cloned().unwrap_or_else(|| json!({}));
            replay_android_recipe(
                &serial,
                session_id,
                thread_id,
                intent,
                &params,
                agent,
                provider,
                model,
            )
            .await
        }
        "screenshot" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let _activity_guard = AndroidAgentActivityGuard::enter(app, &serial, "screenshot");
            reveal_device_hub_if_needed(app, background, Some(&serial));
            let Some(android_bin) = resolve_android_cli_path() else {
                return json!({ "ok": false, "error": "Android CLI (`android.exe`) not found." });
            };
            let annotate = request.get("annotate").and_then(Value::as_bool).unwrap_or(false);
            let fresh = request.get("fresh").and_then(Value::as_bool).unwrap_or(false);
            let tmp_dir = std::env::temp_dir().join("kite-android-qa");
            let _ = std::fs::create_dir_all(&tmp_dir);
            let safe_name = serial.replace(|c: char| !c.is_ascii_alphanumeric(), "_");
            let suffix = if annotate { "annotated" } else { "plain" };
            let out_path = tmp_dir.join(format!("{safe_name}_{suffix}.png"));

            let mut args = vec![
                "screen".to_string(),
                "capture".to_string(),
                "--device".to_string(),
                serial.clone(),
                "-o".to_string(),
                out_path.to_string_lossy().into_owned(),
            ];
            if annotate {
                args.push("--annotate".to_string());
            }
            match run_tool_hidden(android_bin, args, Duration::from_secs(CMD_TIMEOUT_SECS)).await {
                Ok((0, _, _)) => {}
                Ok((_, _, err)) => return json!({ "ok": false, "action": "screenshot", "error": format!("android screen capture failed: {err}") }),
                Err(err) => return json!({ "ok": false, "action": "screenshot", "error": err }),
            }

            let Ok(bytes) = std::fs::read(&out_path) else {
                return json!({ "ok": false, "action": "screenshot", "error": "Captured PNG missing on disk." });
            };
            let (width, height) = parse_png_dimensions(&bytes).unwrap_or((0, 0));
            let mut hasher = Sha256::new();
            hasher.update(&bytes);
            let sha = format!("{:x}", hasher.finalize());

            let (dedup, origin, host_facts) = {
                let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
                let sess = map
                    .entry(serial.clone())
                    .or_insert_with(|| AndroidDeviceSession::new(&serial));
                let is_dup = !fresh
                    && sess.last_screenshot_sha256.as_deref() == Some(sha.as_str())
                    && sess.last_screenshot_annotated == annotate;
                sess.last_screenshot_sha256 = Some(sha.clone());
                sess.last_screenshot_annotated = annotate;
                if annotate {
                    sess.last_annotated_screenshot_path = Some(out_path.clone());
                }
                let origin = format!("android://{}", sess.last_package);
                (is_dup, origin, sess.host_facts())
            };

            if let Ok(eng) = crate::context_monitor::shared_context_engine() {
                let shot_tokens = eng
                    .browser_cost()
                    .resolve_pricing_for_model(model)
                    .map(|p| p.image_tokens_per_shot)
                    .unwrap_or(1300);
                if dedup {
                    let _ = eng.ledger().record(&LedgerEventInput {
                        session_id: session_id.to_string(),
                        agent: agent.to_string(),
                        provider: provider.to_string(),
                        model: model.to_string(),
                        category: "android".to_string(),
                        command_or_tool: "android:screenshot_dedup".to_string(),
                        raw_tokens: shot_tokens,
                        compressed_tokens: 24,
                        cache_hit: true,
                        overhead_ms: 1,
                    });
                }
                let _ = eng.browser_cost().record_op(&BrowserCostOpInput {
                    session_id: session_id.to_string(),
                    thread_id: thread_id.map(str::to_string),
                    agent: agent.to_string(),
                    provider: provider.to_string(),
                    model: model.to_string(),
                    origin,
                    op_kind: if dedup {
                        "android_screenshot_dedup".to_string()
                    } else {
                        "android_screenshot".to_string()
                    },
                    raw_tokens: if dedup { shot_tokens } else { 0 },
                    delivered_tokens: if dedup { 24 } else { 0 },
                    is_screenshot: true,
                    is_screenshot_dedup: dedup,
                    ..Default::default()
                });
            }

            if dedup {
                return json!({
                    "ok": true,
                    "action": "screenshot",
                    "deviceSerial": serial,
                    "deduplicated": true,
                    "sha256": sha,
                    "width": width,
                    "height": height,
                    "mimeType": "image/png",
                    "annotated": annotate,
                    "hostFacts": host_facts,
                });
            }

            let data_b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
            json!({
                "ok": true,
                "action": "screenshot",
                "deviceSerial": serial,
                "deduplicated": false,
                "sha256": sha,
                "width": width,
                "height": height,
                "mimeType": "image/png",
                "annotated": annotate,
                "path": out_path.to_string_lossy().into_owned(),
                "dataBase64": data_b64,
                "hostFacts": host_facts,
            })
        }
        "logs" | "errors" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let Some(adb) = resolve_adb_path() else {
                return json!({ "ok": false, "error": "adb executable not found." });
            };
            let lines = request
                .get("lines")
                .and_then(Value::as_u64)
                .unwrap_or(150)
                .clamp(20, 500);
            let only_errors = action == "errors"
                || request
                    .get("onlyErrors")
                    .or_else(|| request.get("only_errors"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);

            let mut args = vec![
                "-s".to_string(),
                serial.clone(),
                "logcat".to_string(),
                "-d".to_string(),
                "-t".to_string(),
                lines.to_string(),
            ];
            if only_errors {
                args.push("*:W".to_string());
            }

            let (code, stdout, stderr) =
                run_tool_hidden(adb, args, Duration::from_secs(12)).await.unwrap_or((-1, String::new(), "logcat error".into()));
            if code != 0 {
                return json!({ "ok": false, "action": action, "error": format!("logcat failed: {stderr}") });
            }

            let scrubbed = scrub_android_logcat(&stdout);
            let crashes = count_crashes_in_logcat(&scrubbed);
            let raw_tokens = estimate_tokens(&scrubbed);

            let (origin, host_facts) = {
                let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
                let sess = map
                    .entry(serial.clone())
                    .or_insert_with(|| AndroidDeviceSession::new(&serial));
                sess.crash_count = crashes;
                let org = format!("android://{}", sess.last_package);
                (org, sess.host_facts())
            };

            let (delivered, ccr_hash) = if let Ok(eng) = crate::context_monitor::shared_context_engine() {
                if let Ok(crushed) = SmartCrusher::default().crush(&scrubbed, Some(eng.ccr())) {
                    let comp_tok = crushed.compressed_tokens.max(1);
                    let _ = eng.ledger().record(&LedgerEventInput {
                        session_id: session_id.to_string(),
                        agent: agent.to_string(),
                        provider: provider.to_string(),
                        model: model.to_string(),
                        category: "android".to_string(),
                        command_or_tool: "android:logs_crush".to_string(),
                        raw_tokens,
                        compressed_tokens: comp_tok,
                        cache_hit: false,
                        overhead_ms: 1,
                    });
                    let _ = eng.browser_cost().record_op(&BrowserCostOpInput {
                        session_id: session_id.to_string(),
                        thread_id: thread_id.map(str::to_string),
                        agent: agent.to_string(),
                        provider: provider.to_string(),
                        model: model.to_string(),
                        origin,
                        op_kind: "android_logs".to_string(),
                        raw_tokens,
                        delivered_tokens: comp_tok,
                        ..Default::default()
                    });
                    (crushed.output, crushed.ccr_hash)
                } else {
                    (scrubbed.clone(), None)
                }
            } else {
                (scrubbed.clone(), None)
            };

            json!({
                "ok": true,
                "action": action,
                "deviceSerial": serial,
                "crashes": crashes,
                "onlyErrors": only_errors,
                "rawTokens": raw_tokens,
                "deliveredTokens": estimate_tokens(&delivered),
                "ccrHash": ccr_hash,
                "logs": delivered,
                "hostFacts": host_facts,
            })
        }
        "preview" => {
            let op = request
                .get("op")
                .or_else(|| request.get("subcommand"))
                .and_then(Value::as_str)
                .unwrap_or("state")
                .trim()
                .to_ascii_lowercase();
            let conv_id = thread_id
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(session_id);
            match op.as_str() {
                "list" => {
                    let Some(android_bin) = resolve_android_cli_path() else {
                        return json!({ "ok": false, "action": "preview", "op": "list", "error": "Android CLI (`android.exe`) not found." });
                    };
                    let project_dir = match validate_project_dir(
                        request
                            .get("projectDir")
                            .or_else(|| request.get("project_dir"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(p) => p,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "list", "error": err }),
                    };
                    let reference = match validate_preview_reference(
                        request
                            .get("reference")
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(r) => r,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "list", "error": err }),
                    };
                    let mut args = vec![
                        "preview".to_string(),
                        "list".to_string(),
                        "--reference".to_string(),
                        reference.clone(),
                        "--format=json".to_string(),
                    ];
                    if request.get("all").and_then(Value::as_bool).unwrap_or(false) {
                        args.push("--all".to_string());
                    }
                    if let Some(build_args) = request
                        .get("buildArgs")
                        .or_else(|| request.get("build_args"))
                        .and_then(Value::as_array)
                    {
                        let extra: Vec<String> = build_args
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
                            .map(str::to_string)
                            .collect();
                        if !extra.is_empty() {
                            args.push("--".to_string());
                            args.extend(extra);
                        }
                    }
                    match run_tool_hidden_in_dir(
                        android_bin,
                        args,
                        Some(project_dir.clone()),
                        Duration::from_secs(PREVIEW_TIMEOUT_SECS),
                    )
                    .await
                    {
                        Ok((0, stdout, _)) => {
                            let parsed = serde_json::from_str::<Value>(&stdout)
                                .unwrap_or_else(|_| json!({ "raw": stdout.trim() }));
                            json!({
                                "ok": true,
                                "action": "preview",
                                "op": "list",
                                "projectDir": project_dir.to_string_lossy().into_owned(),
                                "reference": reference,
                                "previews": parsed,
                            })
                        }
                        Ok((_, _, stderr)) => json!({ "ok": false, "action": "preview", "op": "list", "error": format!("`android preview list` failed: {stderr}") }),
                        Err(err) => json!({ "ok": false, "action": "preview", "op": "list", "error": err }),
                    }
                }
                "session" => {
                    let project_dir = match validate_project_dir(
                        request
                            .get("projectDir")
                            .or_else(|| request.get("project_dir"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(p) => p,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "session", "error": err }),
                    };
                    let reference = match validate_preview_reference(
                        request
                            .get("reference")
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    ) {
                        Ok(r) => r,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "session", "error": err }),
                    };
                    let raw_fqns = request
                        .get("fqns")
                        .and_then(Value::as_array)
                        .cloned()
                        .unwrap_or_default();
                    let mut fqns = Vec::with_capacity(raw_fqns.len());
                    for entry in &raw_fqns {
                        let raw = entry.as_str().unwrap_or("");
                        match validate_preview_fqn(raw) {
                            Ok(v) => fqns.push(v),
                            Err(err) => return json!({ "ok": false, "action": "preview", "op": "session", "error": err }),
                        }
                    }
                    if fqns.is_empty() {
                        return json!({ "ok": false, "action": "preview", "op": "session", "error": "`fqns` array with at least one @Preview FQN is required." });
                    }
                    reveal_sidecar_if_needed(app, background, COMPOSE_PREVIEW_SIDECAR_ID, None);
                    let base = match ensure_sidecar_http_base(COMPOSE_PREVIEW_SIDECAR_ID).await {
                        Ok(b) => b,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "session", "error": err }),
                    };
                    let mut body = serde_json::Map::new();
                    body.insert(
                        "project_dir".to_string(),
                        Value::String(project_dir.to_string_lossy().into_owned()),
                    );
                    body.insert("reference".to_string(), Value::String(reference.clone()));
                    body.insert("fqns".to_string(), json!(fqns));
                    body.insert(
                        "render".to_string(),
                        Value::Bool(request.get("render").and_then(Value::as_bool).unwrap_or(true)),
                    );
                    body.insert(
                        "wait".to_string(),
                        Value::Bool(request.get("wait").and_then(Value::as_bool).unwrap_or(true)),
                    );
                    if let Some(build_args) = request
                        .get("buildArgs")
                        .or_else(|| request.get("build_args"))
                        .and_then(Value::as_array)
                    {
                        let cleaned: Vec<String> = build_args
                            .iter()
                            .filter_map(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
                            .map(str::to_string)
                            .collect();
                        if !cleaned.is_empty() {
                            body.insert("build_args".to_string(), json!(cleaned));
                        }
                    }
                    if let Some(out_dir) = request
                        .get("outputDir")
                        .or_else(|| request.get("output_dir"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty() && !s.chars().any(char::is_control))
                    {
                        body.insert("output_dir".to_string(), Value::String(out_dir.to_string()));
                    }
                    match sidecar_http_json(
                        reqwest::Method::POST,
                        &format!("{base}/api/session"),
                        Some(conv_id),
                        Some(Value::Object(body)),
                        PREVIEW_TIMEOUT_SECS,
                    )
                    .await
                    {
                        Ok(res) => json!({
                            "ok": true,
                            "action": "preview",
                            "op": "session",
                            "conversationId": conv_id,
                            "reference": reference,
                            "result": res,
                        }),
                        Err(err) => json!({ "ok": false, "action": "preview", "op": "session", "error": err }),
                    }
                }
                "render" => {
                    reveal_sidecar_if_needed(app, background, COMPOSE_PREVIEW_SIDECAR_ID, None);
                    let base = match ensure_sidecar_http_base(COMPOSE_PREVIEW_SIDECAR_ID).await {
                        Ok(b) => b,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "render", "error": err }),
                    };
                    let wait = request.get("wait").and_then(Value::as_bool).unwrap_or(true);
                    match sidecar_http_json(
                        reqwest::Method::POST,
                        &format!("{base}/api/render"),
                        Some(conv_id),
                        Some(json!({ "wait": wait })),
                        PREVIEW_TIMEOUT_SECS,
                    )
                    .await
                    {
                        Ok(res) => json!({
                            "ok": true,
                            "action": "preview",
                            "op": "render",
                            "conversationId": conv_id,
                            "result": res,
                        }),
                        Err(err) => json!({ "ok": false, "action": "preview", "op": "render", "error": err }),
                    }
                }
                "state" => {
                    reveal_sidecar_if_needed(app, background, COMPOSE_PREVIEW_SIDECAR_ID, None);
                    let base = match ensure_sidecar_http_base(COMPOSE_PREVIEW_SIDECAR_ID).await {
                        Ok(b) => b,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "state", "error": err }),
                    };
                    match sidecar_http_json(
                        reqwest::Method::GET,
                        &format!("{base}/api/state"),
                        Some(conv_id),
                        None,
                        15,
                    )
                    .await
                    {
                        Ok(res) => json!({
                            "ok": true,
                            "action": "preview",
                            "op": "state",
                            "conversationId": conv_id,
                            "state": res,
                        }),
                        Err(err) => json!({ "ok": false, "action": "preview", "op": "state", "error": err }),
                    }
                }
                "settings" => {
                    let base = match ensure_sidecar_http_base(COMPOSE_PREVIEW_SIDECAR_ID).await {
                        Ok(b) => b,
                        Err(err) => return json!({ "ok": false, "action": "preview", "op": "settings", "error": err }),
                    };
                    let mut patch = serde_json::Map::new();
                    if let Some(d) = request
                        .get("useDaemon")
                        .or_else(|| request.get("use_daemon"))
                        .and_then(Value::as_bool)
                    {
                        patch.insert("use_daemon".to_string(), Value::Bool(d));
                    }
                    if let Some(ct) = request
                        .get("componentTree")
                        .or_else(|| request.get("component_tree"))
                        .and_then(Value::as_bool)
                    {
                        patch.insert("component_tree".to_string(), Value::Bool(ct));
                    }
                    let res = if patch.is_empty() {
                        sidecar_http_json(
                            reqwest::Method::GET,
                            &format!("{base}/api/settings"),
                            None,
                            None,
                            15,
                        )
                        .await
                    } else {
                        sidecar_http_json(
                            reqwest::Method::POST,
                            &format!("{base}/api/settings"),
                            None,
                            Some(Value::Object(patch)),
                            15,
                        )
                        .await
                    };
                    match res {
                        Ok(settings) => json!({
                            "ok": true,
                            "action": "preview",
                            "op": "settings",
                            "settings": settings,
                        }),
                        Err(err) => json!({ "ok": false, "action": "preview", "op": "settings", "error": err }),
                    }
                }
                other => json!({ "ok": false, "action": "preview", "error": format!("Unknown preview op '{other}'. Expected: list, session, render, state, settings.") }),
            }
        }
        "rotate" | "permissions" | "shake" | "open_url" | "button" => {
            match resolve_target_serial(request).await {
                Ok(serial) => crate::mobile_emulator::manager().dispatch_qa_action(&serial, &action, request).await,
                Err(err) => json!({ "ok": false, "error": err }),
            }
        }
        "takeover" | "resume" | "receipt" => {
            let serial = match resolve_target_serial(request).await {
                Ok(s) => s,
                Err(err) => return json!({ "ok": false, "error": err }),
            };
            let host_facts = {
                let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
                let sess = map
                    .entry(serial.clone())
                    .or_insert_with(|| AndroidDeviceSession::new(&serial));
                match action.as_str() {
                    "takeover" => {
                        sess.takeover_requested = true;
                        sess.updated_at_ms = now_unix_ms();
                    }
                    "resume" => {
                        sess.takeover_requested = false;
                        sess.paused_for_auth = false;
                        sess.sensitive_kind = None;
                        sess.updated_at_ms = now_unix_ms();
                    }
                    _ => {}
                }
                sess.host_facts()
            };
            if matches!(action.as_str(), "takeover" | "resume") {
                emit_android_session_updated(app, Some(&serial));
            }
            let cost_summary = crate::context_monitor::shared_context_engine()
                .ok()
                .and_then(|eng| {
                    eng.browser_cost()
                        .summary_for_origin_prefix("android://", Some(session_id), 10)
                        .ok()
                });
            json!({
                "ok": true,
                "action": action,
                "deviceSerial": serial,
                "hostFacts": host_facts,
                "costSummary": cost_summary,
            })
        }
        other => json!({ "ok": false, "error": format!("Unknown kite_android action '{other}'.") }),
    }
}

/// Returns current in-memory Android QA session state for RightDock & SidecarPanelView.
#[tauri::command]
pub async fn get_android_qa_state(_request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let (sessions, active_count, paused_count) = collect_android_qa_session_summary();
        json!({
            "ok": true,
            "sessions": sessions,
            "activeCount": active_count,
            "pausedCount": paused_count,
        })
    })
    .await
    .map_err(|e| format!("task join error: {e}"))
}

/// Marks a target Android device session (or all active sessions when omitted) as user-taken-over
/// so the agent yields immediately while the user interacts inside RightDock's Device Hub.
#[tauri::command]
pub fn takeover_android_qa(app: tauri::AppHandle, request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let target_serial = req
        .and_then(|r| {
            r.get("deviceSerial")
                .or_else(|| r.get("device_serial"))
                .or_else(|| r.get("serial"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let updated = apply_takeover_state(target_serial.as_deref());
    emit_android_session_updated(Some(&app), target_serial.as_deref());
    let (sessions, active_count, paused_count) = collect_android_qa_session_summary();
    json!({
        "ok": true,
        "updated": updated,
        "sessions": sessions,
        "activeCount": active_count,
        "pausedCount": paused_count,
    })
}

/// Clears user takeover / sensitive-screen pause flags so an Android agent can resume driving.
#[tauri::command]
pub fn resume_android_qa(app: tauri::AppHandle, request: Option<Value>) -> Value {
    let req = crate::persist::body(&request);
    let target_serial = req
        .and_then(|r| {
            r.get("deviceSerial")
                .or_else(|| r.get("device_serial"))
                .or_else(|| r.get("serial"))
                .and_then(Value::as_str)
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let updated = apply_resume_state(target_serial.as_deref());
    emit_android_session_updated(Some(&app), target_serial.as_deref());
    let (sessions, active_count, paused_count) = collect_android_qa_session_summary();
    json!({
        "ok": true,
        "updated": updated,
        "sessions": sessions,
        "activeCount": active_count,
        "pausedCount": paused_count,
    })
}

fn apply_takeover_state(target_serial: Option<&str>) -> usize {
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut count = 0usize;
    let now = now_unix_ms();
    if let Some(serial) = target_serial {
        let sess = map
            .entry(serial.to_string())
            .or_insert_with(|| AndroidDeviceSession::new(serial));
        sess.takeover_requested = true;
        sess.agent_active = false;
        sess.active_action = None;
        sess.updated_at_ms = now;
        count = 1;
    } else {
        for sess in map.values_mut() {
            if sess.agent_active || !sess.takeover_requested {
                sess.takeover_requested = true;
                sess.agent_active = false;
                sess.active_action = None;
                sess.updated_at_ms = now;
                count += 1;
            }
        }
    }
    count
}

fn apply_resume_state(target_serial: Option<&str>) -> usize {
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let mut count = 0usize;
    let now = now_unix_ms();
    if let Some(serial) = target_serial {
        if let Some(sess) = map.get_mut(serial) {
            sess.takeover_requested = false;
            sess.paused_for_auth = false;
            sess.sensitive_kind = None;
            sess.updated_at_ms = now;
            count = 1;
        }
    } else {
        for sess in map.values_mut() {
            if sess.takeover_requested || sess.paused_for_auth {
                sess.takeover_requested = false;
                sess.paused_for_auth = false;
                sess.sensitive_kind = None;
                sess.updated_at_ms = now;
                count += 1;
            }
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_adb_devices_emulators_dumpsys_png_and_resolve_output() {
        let adb_out = "\
List of devices attached
emulator-5554          device product:sdk_gphone64_x86_64 model:sdk_gphone64_x86_64 device:emu64xa transport_id:1
R5CR1234ABC            offline transport_id:2
";
        let devs = parse_adb_devices_output(adb_out);
        assert_eq!(devs.len(), 2);
        assert_eq!(devs[0].serial, "emulator-5554");
        assert_eq!(devs[0].state, "device");
        assert!(devs[0].is_emulator);
        assert_eq!(devs[1].state, "offline");
        assert!(!devs[1].is_emulator);

        let emu_out = "INFO    | Storing crashdata\nkite_pixel8\nPixel_9_API_35\n";
        assert_eq!(
            parse_emulator_list_output(emu_out),
            vec!["kite_pixel8".to_string(), "Pixel_9_API_35".to_string()]
        );

        let dump = "  mCurrentFocus=Window{4f2a1d0 u0 dev.kite.mobile/dev.kite.mobile.MainActivity}\n";
        assert_eq!(
            parse_foreground_app_from_dumpsys(dump),
            Some((
                "dev.kite.mobile".to_string(),
                "dev.kite.mobile.MainActivity".to_string()
            ))
        );

        let dot_dump = "  mResumedActivity: ActivityRecord{abc u0 com.example.app/.SettingsActivity t12}\n";
        assert_eq!(
            parse_foreground_app_from_dumpsys(dot_dump),
            Some(("com.example.app".to_string(), "SettingsActivity".to_string()))
        );

        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&13u32.to_be_bytes());
        png.extend_from_slice(b"IHDR");
        png.extend_from_slice(&1080u32.to_be_bytes());
        png.extend_from_slice(&2400u32.to_be_bytes());
        assert_eq!(parse_png_dimensions(&png), Some((1080, 2400)));

        assert_eq!(parse_resolve_coordinates("540 1200\n"), Some((540, 1200)));
        assert_eq!(
            count_crashes_in_logcat("I/Foo: ok\nE/AndroidRuntime: FATAL EXCEPTION: main\nE/ActivityManager: ANR in dev.kite.mobile\n"),
            2
        );
    }

    #[test]
    fn builds_secret_safe_parameterized_android_recipes_and_app_atlas() {
        let mut used = HashSet::new();
        let pass_elem = AndroidElementRef {
            ref_id: "@a2".to_string(),
            role: "textbox".to_string(),
            name: "Password".to_string(),
            value: Some("[REDACTED]".to_string()),
            resource_id: Some("dev.kite.mobile:id/password".to_string()),
            content_desc: Some("Password".to_string()),
            class_name: Some("android.widget.EditText".to_string()),
            landmark: Some("main".to_string()),
            bounds: Some((40, 400, 1000, 520)),
            center: Some((520, 460)),
            interactive: true,
            scrollable: false,
            disabled: false,
            checked: None,
            expanded: None,
            off_screen: false,
            stable_key: "k-pass".to_string(),
            locator: LocatorSpec {
                role: "textbox".to_string(),
                name: "Password".to_string(),
                landmark: Some("main".to_string()),
                stable_key: Some("k-pass".to_string()),
                css_fallback: Some("dev.kite.mobile:id/password".to_string()),
            },
        };
        let pass_step = json!({
            "op": "fill",
            "ref": "@a2",
            "resourceId": "dev.kite.mobile:id/secret_entry",
            "value": "my-secret"
        });
        let rec = step_to_android_recipe(0, &pass_step, Some(&pass_elem), &mut used).unwrap();
        assert_eq!(rec.default_value, None);
        assert_eq!(rec.value_or_param, None);

        // Also ensure manual save_recipe (resolved_elem = None) redacts secret resourceId locators.
        let manual_secret_step = json!({
            "op": "fill",
            "text": "Enter here",
            "resourceId": "dev.kite.mobile:id/password_input",
            "value": "raw-password-123"
        });
        let manual_rec = step_to_android_recipe(2, &manual_secret_step, None, &mut used).unwrap();
        assert_eq!(manual_rec.default_value, None);
        assert_eq!(manual_rec.value_or_param, None);

        // Verify check_paused_or_takeover blocks act while paused and clears cleanly on resume.
        {
            let mut map = sessions_map().lock().unwrap();
            let mut s = AndroidDeviceSession::new("emulator-test-pause");
            s.paused_for_auth = true;
            s.sensitive_kind = Some("banking_or_financial".to_string());
            map.insert("emulator-test-pause".to_string(), s);
        }
        let blocked = check_paused_or_takeover("emulator-test-pause", "act").unwrap();
        assert_eq!(blocked["pausedForUser"], true);
        {
            let mut map = sessions_map().lock().unwrap();
            map.remove("emulator-test-pause");
        }

        let url_elem = AndroidElementRef {
            ref_id: "@a1".to_string(),
            name: "Server Host".to_string(),
            locator: LocatorSpec {
                role: "textbox".to_string(),
                name: "Server Host".to_string(),
                landmark: Some("main".to_string()),
                stable_key: Some("k-host".to_string()),
                css_fallback: Some("dev.kite.mobile:id/server_host".to_string()),
            },
            ..pass_elem
        };
        let url_step = json!({ "op": "fill", "ref": "@a1", "value": "192.168.1.17" });
        let rec_url = step_to_android_recipe(1, &url_step, Some(&url_elem), &mut used).unwrap();
        assert_eq!(rec_url.default_value.as_deref(), Some("192.168.1.17"));
        assert!(rec_url.value_or_param.is_some());

        let eng = ContextEngine::open_in_memory().unwrap();
        update_app_atlas(
            &eng,
            "android://dev.kite.mobile",
            "android://dev.kite.mobile/MainActivity",
            Some("ch-1"),
            None,
            "android-agent",
            "antigravity",
            "gemini-4-hydrogen",
        );
        let atlas = read_app_atlas(&eng, "android://dev.kite.mobile").unwrap();
        assert_eq!(atlas["origin"], "android://dev.kite.mobile");
        assert_eq!(atlas["screens"][0], "/MainActivity");
    }

    #[test]
    fn tracks_live_agent_activity_takeover_and_resume_state_transitions() {
        let serial = "emulator-test-live-ux";
        {
            let guard = AndroidAgentActivityGuard::enter(None, serial, "batch");
            let (sessions, active_count, paused_count) = collect_android_qa_session_summary();
            let entry = sessions
                .iter()
                .find(|s| s["deviceSerial"] == serial)
                .expect("session snapshot present during guard");
            assert_eq!(entry["agentActive"], true);
            assert_eq!(entry["activeAction"], "batch");
            assert!(active_count >= 1);
            assert_eq!(paused_count, 0);
            drop(guard);
        }

        let (sessions_after, _, _) = collect_android_qa_session_summary();
        let entry_after = sessions_after
            .iter()
            .find(|s| s["deviceSerial"] == serial)
            .expect("session remains after guard drop");
        assert_eq!(entry_after["agentActive"], false);
        assert!(entry_after["activeAction"].is_null());

        assert_eq!(apply_takeover_state(Some(serial)), 1);
        assert!(check_paused_or_takeover(serial, "act").is_some());

        assert_eq!(apply_resume_state(Some(serial)), 1);
        assert!(check_paused_or_takeover(serial, "act").is_none());

        let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
        map.remove(serial);
    }
}
