//! Host capability profiling and symmetrical cross-OS port manifest generation.
//!
//! Each Kite node (`windows`, `linux`, `macos`) advertises a [`HostProfile`] in
//! `system.bootstrap`. When a thread is ported across hosts (`Win <-> Linux <-> macOS`)
//! or pulled back, [`build_cross_os_port_manifest`] produces a [`PortCompatibilityReport`]
//! and a `<host_port_manifest>` XML block for prompt injection without leaking raw
//! local filesystem paths across hosts.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeSet;
use std::path::Path;
use std::sync::OnceLock;

/// Canonical capabilities and runtime environment advertised by a Kite host node.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct HostProfile {
    /// Canonical OS name: `"windows"`, `"linux"`, `"macos"`, or `"unknown"`.
    pub os: String,
    /// CPU architecture from `std::env::consts::ARCH` (e.g. `"x86_64"`, `"aarch64"`).
    pub arch: String,
    /// Default shell on this host (`"powershell"`, `"zsh"`, `"bash"`, or `$SHELL` basename).
    pub default_shell: String,
    /// Whether this host can render GUI windows / WebViews.
    pub gui_capable: bool,
    /// Sorted, deduplicated developer toolchains and platform capabilities detected locally.
    pub toolchains: Vec<String>,
    /// Sorted, deduplicated chat providers with cached models or an installed CLI binary.
    pub providers: Vec<String>,
    /// Sorted, deduplicated active/registered MCP server names detected without blocking.
    pub mcp_servers: Vec<String>,
    /// Human-readable host name.
    pub host_name: String,
    /// Running Kite Code application version.
    pub app_version: String,
    /// Unix timestamp in milliseconds when the profile was sampled.
    pub detected_at_unix_ms: i64,
    /// Whether background automations (routines/campaigns) are enabled on this host.
    #[serde(default = "default_true")]
    pub automations_enabled: bool,
}

fn default_true() -> bool {
    true
}

impl Default for HostProfile {
    fn default() -> Self {
        let os = normalize_os_name(std::env::consts::OS).to_string();
        Self {
            default_shell: default_shell_for_os(&os, None),
            gui_capable: !matches!(os.as_str(), "linux" | "unknown"),
            os,
            arch: std::env::consts::ARCH.to_string(),
            toolchains: Vec::new(),
            providers: Vec::new(),
            mcp_servers: Vec::new(),
            host_name: String::new(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            detected_at_unix_ms: 0,
            automations_enabled: true,
        }
    }
}

/// Compatibility assessment and `<host_port_manifest>` payload for cross-host thread porting.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct PortCompatibilityReport {
    pub source_os: String,
    pub target_os: String,
    pub cross_os: bool,
    pub compatible: bool,
    pub source_shell: String,
    pub target_shell: String,
    pub path_mapping: Option<String>,
    pub shell_translation_hints: Vec<String>,
    pub missing_toolchains: Vec<String>,
    pub deferred_checks: Vec<String>,
    pub warnings: Vec<String>,
    pub manifest_xml: String,
}

/// Normalizes OS labels into `"windows"`, `"linux"`, `"macos"`, or `"unknown"`.
pub fn normalize_os_name(raw: &str) -> &'static str {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "win32" | "windows" | "win" | "mingw" | "msys" => "windows",
        "ubuntu" | "debian" | "linux" | "fedora" | "arch" | "alpine" | "centos" | "rhel"
        | "opensuse" | "nixos" => "linux",
        "darwin" | "osx" | "macos" => "macos",
        _ => {
            if norm.starts_with("windows") || norm.starts_with("win32") {
                "windows"
            } else if norm.starts_with("ubuntu") || norm.starts_with("debian") || norm.starts_with("linux") {
                "linux"
            } else if norm.starts_with("macos") || norm.starts_with("darwin") {
                "macos"
            } else {
                "unknown"
            }
        }
    }
}

/// Resolves the canonical default shell for an OS, honoring `$SHELL` basename on Unix.
pub fn detect_default_shell_for_os(os: &str, env_shell: Option<&str>) -> String {
    default_shell_for_os(normalize_os_name(os), env_shell)
}

fn default_shell_for_os(os: &str, env_shell: Option<&str>) -> String {
    match os {
        "windows" => "powershell".to_string(),
        "linux" | "macos" => {
            if let Some(raw) = env_shell.map(str::trim).filter(|s| !s.is_empty()) {
                let base = raw.rsplit(['/', '\\']).next().unwrap_or(raw).trim();
                if !base.is_empty() {
                    return base.to_ascii_lowercase();
                }
            }
            if os == "macos" {
                "zsh".to_string()
            } else {
                "bash".to_string()
            }
        }
        _ => "sh".to_string(),
    }
}

/// Determines GUI availability using the Tauri `AppHandle` and display environment variables.
pub fn detect_gui_capable(
    os: &str,
    has_app_handle: bool,
    display: Option<&str>,
    wayland_display: Option<&str>,
) -> bool {
    if has_app_handle {
        return true;
    }
    match normalize_os_name(os) {
        "linux" => {
            let has_x11 = display.is_some_and(|v| !v.trim().is_empty());
            let has_wayland = wayland_display.is_some_and(|v| !v.trim().is_empty());
            has_x11 || has_wayland
        }
        "windows" | "macos" => true,
        _ => false,
    }
}

/// Probes whether `binary` exists on `PATH` (handling `PATHEXT` on Windows) without spawning a process.
pub fn probe_binary_in_path(binary: &str) -> bool {
    let trimmed = binary.trim();
    if trimmed.is_empty() {
        return false;
    }
    crate::chat::utils::binary_exists(trimmed)
}

static CACHED_BASE_HOST_PROFILE: OnceLock<HostProfile> = OnceLock::new();

/// Detects the local host's [`HostProfile`] using a cached probe for toolchains/providers/MCP
/// servers and fresh snapshots of `gui_capable`, `host_name`, and `detected_at_unix_ms`.
pub fn detect_local_host_profile() -> HostProfile {
    let base = CACHED_BASE_HOST_PROFILE.get_or_init(probe_base_host_profile);
    let mut profile = base.clone();
    profile.gui_capable = detect_gui_capable(
        &profile.os,
        crate::get_app_handle().is_some(),
        std::env::var("DISPLAY").ok().as_deref(),
        std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
    );
    profile.host_name = crate::remote::auth::host_name();
    profile.detected_at_unix_ms = crate::remote::auth::now_unix_ms();
    profile.automations_enabled = !crate::remote::is_automations_disabled();
    profile
}

fn probe_base_host_profile() -> HostProfile {
    let os = normalize_os_name(std::env::consts::OS).to_string();
    let arch = std::env::consts::ARCH.to_string();
    let env_shell = std::env::var("SHELL").ok();
    let default_shell = default_shell_for_os(&os, env_shell.as_deref());
    let toolchains = detect_local_toolchains();
    let providers = detect_local_providers();
    let mcp_servers = detect_local_mcp_servers();

    HostProfile {
        os: os.clone(),
        arch,
        default_shell,
        gui_capable: detect_gui_capable(
            &os,
            crate::get_app_handle().is_some(),
            std::env::var("DISPLAY").ok().as_deref(),
            std::env::var("WAYLAND_DISPLAY").ok().as_deref(),
        ),
        toolchains,
        providers,
        mcp_servers,
        host_name: crate::remote::auth::host_name(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        detected_at_unix_ms: crate::remote::auth::now_unix_ms(),
        automations_enabled: !crate::remote::is_automations_disabled(),
    }
}

fn detect_local_toolchains() -> Vec<String> {
    let mut found = BTreeSet::new();

    for bin in ["git", "cargo", "node", "npm", "pnpm", "docker", "playwright"] {
        if probe_binary_in_path(bin) {
            found.insert(bin.to_string());
        }
    }

    if probe_binary_in_path("python") || probe_binary_in_path("python3") {
        found.insert("python".to_string());
    }

    let android_sdk_dir = env_existing_dir("ANDROID_HOME").or_else(|| env_existing_dir("ANDROID_SDK_ROOT"));
    if android_sdk_dir.is_some() {
        found.insert("android-sdk".to_string());
    }

    if probe_binary_in_path("adb")
        || android_sdk_dir.as_deref().is_some_and(sdk_has_adb_binary)
    {
        found.insert("adb".to_string());
    }

    if cfg!(target_os = "macos") && probe_binary_in_path("xcodebuild") {
        found.insert("xcode".to_string());
    }

    if cfg!(windows) {
        found.insert("webview2".to_string());
    }

    found.into_iter().collect()
}

fn env_existing_dir(var_name: &str) -> Option<std::path::PathBuf> {
    let val = std::env::var_os(var_name)?;
    if val.is_empty() {
        return None;
    }
    let path = std::path::PathBuf::from(val);
    if path.is_dir() {
        Some(path)
    } else {
        None
    }
}

fn sdk_has_adb_binary(sdk_root: &Path) -> bool {
    let exe_name = if cfg!(windows) { "adb.exe" } else { "adb" };
    sdk_root.join("platform-tools").join(exe_name).is_file()
}

fn provider_cli_installed(canon: &str) -> bool {
    match canon {
        "antigravity" => {
            crate::chat::utils::resolve_agy_bin().is_some() || probe_binary_in_path("antigravity")
        }
        "codex" => {
            crate::chat::utils::resolve_codex_bin().is_some() || probe_binary_in_path("codex")
        }
        "cursor" => {
            probe_binary_in_path("cursor-agent")
                || probe_binary_in_path("cursor")
                || probe_binary_in_path("agent")
        }
        "grok" => probe_binary_in_path("grok"),
        "opencode" => probe_binary_in_path("opencode"),
        "claude" => probe_binary_in_path("claude"),
        "gemini" => probe_binary_in_path("gemini"),
        "pi" => probe_binary_in_path("pi"),
        other => crate::chat::acp_engine::acp_spec(other)
            .is_some_and(|spec| probe_binary_in_path(spec.command)),
    }
}

fn detect_local_providers() -> Vec<String> {
    let mut found = BTreeSet::new();
    for &provider in &crate::chat::models::THREAD_PROVIDERS {
        let has_cached_models = !crate::chat::models::cached_provider_models(provider, None).is_empty();
        if has_cached_models || provider_cli_installed(provider) {
            found.insert(provider.to_string());
        }
    }
    found.into_iter().collect()
}

fn detect_local_mcp_servers() -> Vec<String> {
    let payload = crate::acp::list_provider_mcp_servers(None);
    let mut names = BTreeSet::new();
    if let Some(arr) = payload.get("allServers").and_then(Value::as_array) {
        for srv in arr {
            let status = srv.get("status").and_then(Value::as_str).unwrap_or("");
            let enabled = srv.get("enabled").and_then(Value::as_bool).unwrap_or(true);
            if status.eq_ignore_ascii_case("disabled") || !enabled {
                continue;
            }
            if let Some(name) = srv.get("name").and_then(Value::as_str).map(str::trim) {
                if !name.is_empty() {
                    names.insert(name.to_string());
                }
            }
        }
    }
    names.into_iter().collect()
}

/// Builds a symmetrical cross-OS compatibility report and `<host_port_manifest>` XML block
/// for porting or pulling back a thread across Windows, Linux, and macOS hosts.
pub fn build_cross_os_port_manifest(
    source: &HostProfile,
    target: &HostProfile,
    source_workspace_name: Option<&str>,
    target_workspace_name: Option<&str>,
    dirty_patch_applied: bool,
    worktree_branch: Option<&str>,
    odd_path: Option<&str>,
) -> PortCompatibilityReport {
    let source_os = normalize_os_name(&source.os).to_string();
    let target_os = normalize_os_name(&target.os).to_string();
    let cross_os = source_os != target_os;
    let compatible = source_os != "unknown" && target_os != "unknown";

    let source_shell = non_empty_trimmed(&source.default_shell)
        .map(str::to_string)
        .unwrap_or_else(|| default_shell_for_os(&source_os, None));
    let target_shell = non_empty_trimmed(&target.default_shell)
        .map(str::to_string)
        .unwrap_or_else(|| default_shell_for_os(&target_os, None));

    let src_ws = sanitize_workspace_label(source_workspace_name);
    let dst_ws = sanitize_workspace_label(target_workspace_name);
    let path_mapping = match (src_ws.as_deref(), dst_ws.as_deref()) {
        (Some(s), Some(t)) => Some(format!("{s} -> {t}")),
        (Some(s), None) => Some(format!("{s} -> target workspace")),
        (None, Some(t)) => Some(format!("source workspace -> {t}")),
        (None, None) => None,
    };

    let clean_branch = non_empty_trimmed(worktree_branch.unwrap_or("")).map(str::to_string);
    let clean_odd_path = sanitize_relative_repo_path(odd_path);

    let shell_translation_hints =
        build_shell_translation_hints(&source_os, &target_os, &source_shell, &target_shell);

    let missing_toolchains = compute_missing_toolchains(source, target, &target_os);
    let deferred_checks = build_deferred_checks(source, target, &source_os, &target_os);
    let warnings = build_warnings(
        source,
        target,
        &source_os,
        &target_os,
        &missing_toolchains,
        dirty_patch_applied,
    );

    let manifest_xml = render_manifest_xml(
        &ManifestXmlInputs {
            source_os: &source_os,
            target_os: &target_os,
            cross_os,
            compatible,
            source_arch: source.arch.trim(),
            target_arch: target.arch.trim(),
            target_gui_capable: target.gui_capable,
            source_shell: &source_shell,
            target_shell: &target_shell,
            path_mapping: path_mapping.as_deref(),
            dirty_patch_applied,
            worktree_branch: clean_branch.as_deref(),
            odd_path: clean_odd_path.as_deref(),
            shell_translation_hints: &shell_translation_hints,
            missing_toolchains: &missing_toolchains,
            deferred_checks: &deferred_checks,
            warnings: &warnings,
        },
    );

    PortCompatibilityReport {
        source_os,
        target_os,
        cross_os,
        compatible,
        source_shell,
        target_shell,
        path_mapping,
        shell_translation_hints,
        missing_toolchains,
        deferred_checks,
        warnings,
        manifest_xml,
    }
}

fn non_empty_trimmed(raw: &str) -> Option<&str> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn sanitize_workspace_label(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    let normalized = trimmed.replace('\\', "/");
    let without_trailing_slashes = normalized.trim_end_matches('/');
    let leaf = without_trailing_slashes
        .rsplit('/')
        .next()
        .unwrap_or(without_trailing_slashes)
        .trim();
    if leaf.is_empty() || leaf.ends_with(':') || contains_local_fs_path_marker(leaf) {
        return None;
    }
    Some(leaf.to_string())
}

fn sanitize_relative_repo_path(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).filter(|s| !s.is_empty())?;
    let normalized = trimmed.replace('\\', "/");
    let stripped_dot = normalized.trim_start_matches("./");

    // Strip any accidental absolute local prefix (`C:/...`, `//host/...`, `/Users/...`, `/home/...`).
    let candidate = if has_absolute_path_prefix(stripped_dot) {
        if let Some(idx) = stripped_dot.find("odd/") {
            &stripped_dot[idx..]
        } else if let Some(idx) = stripped_dot.find(".kite/") {
            &stripped_dot[idx..]
        } else {
            stripped_dot
                .trim_end_matches('/')
                .rsplit('/')
                .next()
                .unwrap_or("")
        }
    } else {
        stripped_dot
    };

    let clean = candidate.trim_start_matches('/');
    if clean.is_empty() || contains_local_fs_path_marker(clean) {
        return None;
    }
    Some(clean.to_string())
}

fn has_absolute_path_prefix(path: &str) -> bool {
    let bytes = path.as_bytes();
    let has_drive = bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    has_drive || path.starts_with('/')
}

fn contains_local_fs_path_marker(text: &str) -> bool {
    let bytes = text.as_bytes();
    for idx in 0..bytes.len() {
        if idx + 2 < bytes.len()
            && bytes[idx].is_ascii_alphabetic()
            && bytes[idx + 1] == b':'
            && (bytes[idx + 2] == b'\\' || bytes[idx + 2] == b'/')
        {
            return true;
        }
    }
    text.contains(r"\\") || text.contains("/Users/") || text.contains("/home/")
}

fn build_shell_translation_hints(
    source_os: &str,
    target_os: &str,
    source_shell: &str,
    target_shell: &str,
) -> Vec<String> {
    let mut hints = Vec::new();
    match (source_os, target_os) {
        ("windows", "linux") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): use POSIX quoting, &&/|| chaining, and forward slashes instead of PowerShell cmdlets."
            ));
            hints.push(
                "Line endings: preserve LF in scripts and configs; avoid introducing CRLF when editing on Linux."
                    .to_string(),
            );
            hints.push(
                "Execution environment: BypassSandbox is Windows-only and not needed on Linux."
                    .to_string(),
            );
        }
        ("linux", "windows") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): PowerShell 5.1 does not support && or || chaining; separate commands with ; and check $LASTEXITCODE or $?."
            ));
            hints.push(
                "Use PowerShell cmdlets instead of POSIX utilities (head -n, tail -n, rm -rf, grep)."
                    .to_string(),
            );
            hints.push(
                "Windows build & subprocess rules: use crate::hidden_exec::hidden_command (never raw Command::new) and pass BypassSandbox: true if cargo or vitest hits sandbox denials."
                    .to_string(),
            );
        }
        ("windows", "macos") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): use POSIX/zsh quoting, &&/|| chaining, and forward slashes instead of PowerShell cmdlets."
            ));
            hints.push(
                "Line endings & BSD userland: preserve LF line endings and use macOS BSD CLI flags (e.g., sed -i '')."
                    .to_string(),
            );
            hints.push(
                "macOS environment: BypassSandbox is Windows-only; account for macOS Keychain, Seatbelt sandbox, and Xcode capabilities."
                    .to_string(),
            );
        }
        ("linux", "macos") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): quote globs and avoid bash-specific 0-indexed array assumptions in zsh."
            ));
            hints.push(
                "GNU vs BSD userland: macOS uses BSD utilities (sed -i '', stat -f, readlink) rather than GNU coreutils flags."
                    .to_string(),
            );
            hints.push(
                "macOS environment: account for macOS Keychain, Seatbelt sandbox, and Xcode capabilities."
                    .to_string(),
            );
        }
        ("macos", "windows") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): PowerShell 5.1 does not support && or || chaining; separate commands with ; and check $LASTEXITCODE or $?."
            ));
            hints.push(
                "Use PowerShell cmdlets instead of POSIX/BSD utilities (head, tail, rm -rf, grep, sed)."
                    .to_string(),
            );
            hints.push(
                "Windows build & subprocess rules: use crate::hidden_exec::hidden_command (never raw Command::new) and pass BypassSandbox: true if cargo or vitest hits sandbox denials."
                    .to_string(),
            );
        }
        ("macos", "linux") => {
            hints.push(format!(
                "Shell translation ({source_shell} -> {target_shell}): avoid zsh-only syntax/1-indexed arrays and macOS-only tools (open, pbcopy, xcodebuild)."
            ));
            hints.push(
                "BSD vs GNU userland: Linux ships GNU coreutils flags (e.g., sed -i without an empty backup suffix)."
                    .to_string(),
            );
        }
        _ => {
            if source_shell != target_shell {
                hints.push(format!(
                    "Shell changed from {source_shell} to {target_shell}; adapt command chaining and quoting accordingly."
                ));
            }
            if target_os == "windows" {
                hints.push(
                    "Target runs PowerShell 5.1: use ; instead of &&/|| and check $LASTEXITCODE or $?."
                        .to_string(),
                );
            }
        }
    }
    hints
}

fn is_os_exclusive_capability(toolchain: &str, target_os: &str) -> bool {
    (toolchain == "webview2" && target_os != "windows")
        || (toolchain == "xcode" && target_os != "macos")
}

fn compute_missing_toolchains(
    source: &HostProfile,
    target: &HostProfile,
    target_os: &str,
) -> Vec<String> {
    let target_set: BTreeSet<&str> = target.toolchains.iter().map(|s| s.trim()).collect();
    let mut missing = BTreeSet::new();
    for tc in &source.toolchains {
        let trimmed = tc.trim();
        if trimmed.is_empty() || is_os_exclusive_capability(trimmed, target_os) {
            continue;
        }
        if !target_set.contains(trimmed) {
            missing.insert(trimmed.to_string());
        }
    }
    missing.into_iter().collect()
}

fn defer_tag_for_os(os: &str) -> &'static str {
    match os {
        "windows" => "[DEFER TO WINDOWS]",
        "macos" => "[DEFER TO MACOS]",
        "linux" => "[DEFER TO LINUX]",
        _ => "[DEFER TO SOURCE]",
    }
}

fn build_deferred_checks(
    source: &HostProfile,
    target: &HostProfile,
    source_os: &str,
    target_os: &str,
) -> Vec<String> {
    let mut checks = Vec::new();
    let cross_os = source_os != target_os;

    if cross_os {
        match source_os {
            "windows" => {
                if source.toolchains.iter().any(|t| t == "webview2") || source.gui_capable {
                    checks.push(
                        "[DEFER TO WINDOWS] WebView2 desktop UI / CDP E2E verification (`npm run verify:desktop:e2e`) and Windows Tauri NSIS/MSI installer checks."
                            .to_string(),
                    );
                }
                checks.push(
                    "[DEFER TO WINDOWS] Windows Job Object, PowerShell 5.1, and hidden-console subprocess verification."
                        .to_string(),
                );
            }
            "macos" => {
                if source.toolchains.iter().any(|t| t == "xcode") {
                    checks.push(
                        "[DEFER TO MACOS] Xcode, iOS Simulator, and macOS code-signing/notarization checks."
                            .to_string(),
                    );
                } else {
                    checks.push(
                        "[DEFER TO MACOS] macOS Keychain, Seatbelt sandbox, and Apple desktop bundle checks."
                            .to_string(),
                    );
                }
            }
            "linux" => {
                checks.push(
                    "[DEFER TO LINUX] Linux daemon/systemd, Wayland/X11 or headless `--server` runtime checks, and Linux packaging."
                        .to_string(),
                );
            }
            _ => {}
        }
    } else if source.gui_capable && !target.gui_capable {
        checks.push(format!(
            "{} Desktop GUI and visual browser/WebView verification (target host is headless).",
            defer_tag_for_os(source_os)
        ));
    }

    checks
}

fn build_warnings(
    source: &HostProfile,
    target: &HostProfile,
    source_os: &str,
    target_os: &str,
    missing_toolchains: &[String],
    dirty_patch_applied: bool,
) -> Vec<String> {
    let mut warnings = Vec::new();

    if source.gui_capable && !target.gui_capable {
        warnings.push(format!(
            "Target host ({target_os}) is headless (guiCapable=false); interactive GUI and visual browser checks cannot run on this node."
        ));
    }

    if !missing_toolchains.is_empty() {
        warnings.push(format!(
            "Target host ({target_os}) is missing toolchains present on source ({source_os}): {}.",
            missing_toolchains.join(", ")
        ));
    }

    let target_providers: BTreeSet<&str> = target.providers.iter().map(|s| s.trim()).collect();
    let missing_providers: Vec<String> = source
        .providers
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && !target_providers.contains(*s))
        .map(str::to_string)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    if !missing_providers.is_empty() {
        warnings.push(format!(
            "Providers configured on source ({source_os}) were not detected on target ({target_os}): {}.",
            missing_providers.join(", ")
        ));
    }

    let src_arch = source.arch.trim();
    let dst_arch = target.arch.trim();
    if !src_arch.is_empty() && !dst_arch.is_empty() && src_arch != dst_arch {
        warnings.push(format!(
            "CPU architecture changed ({src_arch} -> {dst_arch}); rebuild native binaries on the target host."
        ));
    }

    if dirty_patch_applied {
        warnings.push(
            "Dirty working-tree patch was applied from source; inspect `git status` and `git diff` before committing."
                .to_string(),
        );
    }

    if source_os == "unknown" || target_os == "unknown" {
        warnings.push(
            "Source or target OS is 'unknown'; host compatibility cannot be guaranteed."
                .to_string(),
        );
    }

    warnings
}

struct ManifestXmlInputs<'a> {
    source_os: &'a str,
    target_os: &'a str,
    cross_os: bool,
    compatible: bool,
    source_arch: &'a str,
    target_arch: &'a str,
    target_gui_capable: bool,
    source_shell: &'a str,
    target_shell: &'a str,
    path_mapping: Option<&'a str>,
    dirty_patch_applied: bool,
    worktree_branch: Option<&'a str>,
    odd_path: Option<&'a str>,
    shell_translation_hints: &'a [String],
    missing_toolchains: &'a [String],
    deferred_checks: &'a [String],
    warnings: &'a [String],
}

fn xml_escape(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn render_manifest_xml(inputs: &ManifestXmlInputs<'_>) -> String {
    let mut xml = String::new();
    xml.push_str(&format!(
        "<host_port_manifest sourceOs=\"{}\" targetOs=\"{}\" crossOs=\"{}\" compatible=\"{}\" sourceArch=\"{}\" targetArch=\"{}\" targetGuiCapable=\"{}\">\n",
        xml_escape(inputs.source_os),
        xml_escape(inputs.target_os),
        inputs.cross_os,
        inputs.compatible,
        xml_escape(inputs.source_arch),
        xml_escape(inputs.target_arch),
        inputs.target_gui_capable,
    ));

    xml.push_str(&format!(
        "  <shells source=\"{}\" target=\"{}\" />\n",
        xml_escape(inputs.source_shell),
        xml_escape(inputs.target_shell),
    ));

    xml.push_str("  <workspace");
    if let Some(mapping) = inputs.path_mapping {
        xml.push_str(&format!(" mapping=\"{}\"", xml_escape(mapping)));
    }
    xml.push_str(&format!(
        " dirtyPatchApplied=\"{}\"",
        inputs.dirty_patch_applied
    ));
    if let Some(branch) = inputs.worktree_branch {
        xml.push_str(&format!(" worktreeBranch=\"{}\"", xml_escape(branch)));
    }
    if let Some(odd) = inputs.odd_path {
        xml.push_str(&format!(" oddPath=\"{}\"", xml_escape(odd)));
    }
    xml.push_str(" />\n");

    xml.push_str(
        "  <path_translation>Never reuse absolute filesystem paths from the source host. Resolve all workspace files using relative repository paths under the active target workspace root.</path_translation>\n",
    );

    if !inputs.shell_translation_hints.is_empty() {
        xml.push_str("  <shell_rules>\n");
        for hint in inputs.shell_translation_hints {
            xml.push_str(&format!("    <rule>{}</rule>\n", xml_escape(hint)));
        }
        xml.push_str("  </shell_rules>\n");
    }

    if !inputs.missing_toolchains.is_empty() {
        xml.push_str("  <missing_toolchains>\n");
        for tc in inputs.missing_toolchains {
            xml.push_str(&format!("    <toolchain>{}</toolchain>\n", xml_escape(tc)));
        }
        xml.push_str("  </missing_toolchains>\n");
    }

    if !inputs.deferred_checks.is_empty() {
        xml.push_str("  <deferred_checks>\n");
        for check in inputs.deferred_checks {
            xml.push_str(&format!("    <check>{}</check>\n", xml_escape(check)));
        }
        xml.push_str("  </deferred_checks>\n");
    }

    if !inputs.warnings.is_empty() {
        xml.push_str("  <warnings>\n");
        for warning in inputs.warnings {
            xml.push_str(&format!("    <warning>{}</warning>\n", xml_escape(warning)));
        }
        xml.push_str("  </warnings>\n");
    }

    xml.push_str("</host_port_manifest>");
    xml
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_profile(os: &str, arch: &str, shell: &str, gui_capable: bool, toolchains: &[&str]) -> HostProfile {
        HostProfile {
            os: os.to_string(),
            arch: arch.to_string(),
            default_shell: shell.to_string(),
            gui_capable,
            toolchains: toolchains.iter().map(|s| (*s).to_string()).collect(),
            providers: vec!["antigravity".to_string()],
            mcp_servers: vec!["kite-dispatch".to_string()],
            host_name: format!("{os}-host"),
            app_version: "0.1.132".to_string(),
            detected_at_unix_ms: 1_700_000_000_000,
            automations_enabled: true,
        }
    }

    fn assert_report_has_no_local_path_leak(report: &PortCompatibilityReport) {
        if let Some(mapping) = &report.path_mapping {
            assert!(
                !contains_local_fs_path_marker(mapping),
                "path_mapping leaked local fs path: {mapping}"
            );
        }
        assert!(
            !contains_local_fs_path_marker(&report.manifest_xml),
            "manifest_xml leaked local fs path: {}",
            report.manifest_xml
        );
        let serialized = serde_json::to_value(report).expect("serialize PortCompatibilityReport");
        crate::dispatch::execution_host::assert_no_local_path_leak(&serialized)
            .expect("PortCompatibilityReport must pass assert_no_local_path_leak");
    }

    #[test]
    fn normalize_os_name_handles_aliases() {
        assert_eq!(normalize_os_name("win32"), "windows");
        assert_eq!(normalize_os_name("Windows"), "windows");
        assert_eq!(normalize_os_name("ubuntu"), "linux");
        assert_eq!(normalize_os_name("Debian"), "linux");
        assert_eq!(normalize_os_name("linux"), "linux");
        assert_eq!(normalize_os_name("darwin"), "macos");
        assert_eq!(normalize_os_name("OSX"), "macos");
        assert_eq!(normalize_os_name("macOS"), "macos");
        assert_eq!(normalize_os_name("freebsd"), "unknown");
    }

    #[test]
    fn detect_local_host_profile_returns_valid_fields() {
        let profile = detect_local_host_profile();
        assert!(matches!(
            profile.os.as_str(),
            "windows" | "linux" | "macos" | "unknown"
        ));
        assert!(!profile.arch.trim().is_empty());
        assert!(!profile.default_shell.trim().is_empty());
        assert!(!profile.app_version.trim().is_empty());
        assert!(!profile.host_name.trim().is_empty());
        assert!(profile.detected_at_unix_ms > 0);
        // Toolchains and providers must be sorted and deduplicated.
        let mut sorted_tc = profile.toolchains.clone();
        sorted_tc.sort();
        sorted_tc.dedup();
        assert_eq!(profile.toolchains, sorted_tc);

        let mut sorted_prov = profile.providers.clone();
        sorted_prov.sort();
        sorted_prov.dedup();
        assert_eq!(profile.providers, sorted_prov);
    }

    #[test]
    fn detect_gui_and_default_shell_helpers_handle_headless_linux_and_unix_shells() {
        assert!(!detect_gui_capable("linux", false, None, None));
        assert!(detect_gui_capable("linux", false, Some(":0"), None));
        assert!(detect_gui_capable("linux", false, None, Some("wayland-0")));
        assert!(detect_gui_capable("linux", true, None, None));
        assert!(detect_gui_capable("windows", false, None, None));
        assert!(detect_gui_capable("macos", false, None, None));

        assert_eq!(detect_default_shell_for_os("windows", Some("/bin/bash")), "powershell");
        assert_eq!(detect_default_shell_for_os("linux", Some("/usr/bin/zsh")), "zsh");
        assert_eq!(detect_default_shell_for_os("linux", None), "bash");
        assert_eq!(detect_default_shell_for_os("macos", None), "zsh");
    }

    #[test]
    fn build_manifest_windows_to_headless_linux() {
        let win = make_profile(
            "windows",
            "x86_64",
            "powershell",
            true,
            &["git", "cargo", "node", "webview2"],
        );
        let linux = make_profile("linux", "x86_64", "bash", false, &["git", "cargo"]);

        let report = build_cross_os_port_manifest(
            &win,
            &linux,
            Some("C:\\Users\\PC\\Desktop\\Proyectos\\kite"),
            Some("/home/ubuntu/src/kite"),
            true,
            Some("kite-port/win-to-linux"),
            Some("C:\\Users\\PC\\Desktop\\Proyectos\\kite\\odd\\tasks\\remote-execution-host-targeting.md"),
        );

        assert!(report.cross_os);
        assert!(report.compatible);
        assert_eq!(report.source_os, "windows");
        assert_eq!(report.target_os, "linux");
        assert_eq!(report.path_mapping.as_deref(), Some("kite -> kite"));
        assert_eq!(report.missing_toolchains, vec!["node".to_string()]);
        assert!(report
            .deferred_checks
            .iter()
            .any(|c| c.contains("[DEFER TO WINDOWS]") && c.contains("WebView2")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("POSIX")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("BypassSandbox")));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.contains("headless") && w.contains("guiCapable=false")));
        assert!(report.manifest_xml.contains("<host_port_manifest"));
        assert!(report.manifest_xml.contains("dirtyPatchApplied=\"true\""));
        assert!(report
            .manifest_xml
            .contains("oddPath=\"odd/tasks/remote-execution-host-targeting.md\""));
        assert_report_has_no_local_path_leak(&report);
    }

    #[test]
    fn build_manifest_linux_to_windows() {
        let linux = make_profile("linux", "x86_64", "bash", false, &["git", "cargo", "docker"]);
        let win = make_profile(
            "windows",
            "x86_64",
            "powershell",
            true,
            &["git", "cargo", "webview2"],
        );

        let report = build_cross_os_port_manifest(
            &linux,
            &win,
            Some("kite"),
            Some("kite"),
            false,
            None,
            Some("odd/tasks/remote-execution-host-targeting.md"),
        );

        assert!(report.cross_os);
        assert!(report.compatible);
        assert_eq!(report.missing_toolchains, vec!["docker".to_string()]);
        assert!(report
            .deferred_checks
            .iter()
            .any(|c| c.contains("[DEFER TO LINUX]")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("PowerShell 5.1") && h.contains("$LASTEXITCODE")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("hidden_command") && h.contains("BypassSandbox: true")));
        assert_report_has_no_local_path_leak(&report);
    }

    #[test]
    fn build_manifest_windows_to_macos() {
        let win = make_profile(
            "windows",
            "x86_64",
            "powershell",
            true,
            &["git", "node", "webview2"],
        );
        let mac = make_profile("macos", "aarch64", "zsh", true, &["git", "node", "xcode"]);

        let report = build_cross_os_port_manifest(
            &win,
            &mac,
            Some("kite-win"),
            Some("kite-mac"),
            false,
            Some("feat/mac-port"),
            None,
        );

        assert!(report.cross_os);
        assert!(report.compatible);
        assert_eq!(report.target_shell, "zsh");
        assert!(report.missing_toolchains.is_empty());
        assert!(report
            .deferred_checks
            .iter()
            .any(|c| c.contains("[DEFER TO WINDOWS]")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("sed -i ''")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("Keychain")));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.contains("x86_64 -> aarch64")));
        assert_report_has_no_local_path_leak(&report);
    }

    #[test]
    fn build_manifest_macos_to_linux() {
        let mac = make_profile("macos", "aarch64", "zsh", true, &["git", "cargo", "xcode"]);
        let linux = make_profile("linux", "x86_64", "bash", false, &["git", "cargo"]);

        let report = build_cross_os_port_manifest(
            &mac,
            &linux,
            Some("/Users/dev/kite"),
            Some("/home/ci/kite"),
            true,
            Some("kite-port/mac-to-linux"),
            None,
        );

        assert!(report.cross_os);
        assert!(report.compatible);
        assert!(report.missing_toolchains.is_empty());
        assert!(report
            .deferred_checks
            .iter()
            .any(|c| c.contains("[DEFER TO MACOS]") && c.contains("Xcode")));
        assert!(report
            .shell_translation_hints
            .iter()
            .any(|h| h.contains("GNU coreutils")));
        assert_report_has_no_local_path_leak(&report);
    }

    #[test]
    fn build_manifest_same_os_linux_checks_missing_toolchains_and_headless_drop() {
        let desktop_linux = make_profile(
            "linux",
            "x86_64",
            "bash",
            true,
            &["git", "cargo", "docker", "playwright"],
        );
        let headless_linux = make_profile("linux", "x86_64", "bash", false, &["git", "cargo"]);

        let report = build_cross_os_port_manifest(
            &desktop_linux,
            &headless_linux,
            Some("kite"),
            Some("kite"),
            false,
            None,
            None,
        );

        assert!(!report.cross_os);
        assert!(report.compatible);
        assert_eq!(
            report.missing_toolchains,
            vec!["docker".to_string(), "playwright".to_string()]
        );
        assert!(report
            .deferred_checks
            .iter()
            .any(|c| c.contains("[DEFER TO LINUX]") && c.contains("headless")));
        assert!(report
            .warnings
            .iter()
            .any(|w| w.contains("docker, playwright")));
        assert_report_has_no_local_path_leak(&report);
    }
}
