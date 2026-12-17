use std::path::Path;

fn validate_exe_path(exe_path: &Path) -> Result<String, String> {
    let raw = exe_path
        .to_str()
        .ok_or_else(|| "Executable path is not valid UTF-8.".to_string())?
        .trim();
    if raw.is_empty() {
        return Err("Executable path cannot be empty.".to_string());
    }
    if raw.chars().any(|c| c.is_control() || c == '"') {
        return Err("Executable path contains disallowed control or quote characters.".to_string());
    }
    Ok(raw.to_string())
}

fn xml_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            other => out.push(other),
        }
    }
    out
}

pub fn build_windows_reg_command_value(exe_path: &Path) -> Result<String, String> {
    let clean = validate_exe_path(exe_path)?;
    Ok(format!("\"{clean}\" --core-daemon"))
}

pub fn build_macos_launch_agent_plist(exe_path: &Path) -> Result<String, String> {
    let clean = validate_exe_path(exe_path)?;
    let escaped = xml_escape(&clean);
    Ok(format!(
        r#"<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>dev.kite.core-daemon</string>
    <key>ProgramArguments</key>
    <array>
        <string>{escaped}</string>
        <string>--core-daemon</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
</dict>
</plist>
"#
    ))
}

pub fn build_linux_systemd_unit(exe_path: &Path, path_env: &str) -> Result<String, String> {
    let clean = validate_exe_path(exe_path)?;
    let escaped_exe = clean.replace('%', "%%");
    let sanitized_path: Vec<String> = path_env
        .split(':')
        .map(str::trim)
        .filter(|entry| {
            entry.starts_with('/')
                && !entry.is_empty()
                && !entry.chars().any(|c| c.is_control() || c == '"')
        })
        .map(|entry| entry.replace('%', "%%"))
        .collect();

    let mut unit = String::from(
        "[Unit]\nDescription=Kite Code Core Daemon\nAfter=default.target\n\n[Service]\nType=simple\n",
    );
    if !sanitized_path.is_empty() {
        unit.push_str(&format!(
            "Environment=\"PATH={}\"\n",
            sanitized_path.join(":")
        ));
    }
    unit.push_str(&format!(
        "ExecStart=\"{escaped_exe}\" --core-daemon\nRestart=on-failure\nRestartSec=2\n\n[Install]\nWantedBy=default.target\n"
    ));
    Ok(unit)
}

#[cfg(windows)]
pub fn set_daemon_autostart(enabled: bool) -> Result<(), String> {
    const RUN_KEY: &str = r"HKCU\Software\Microsoft\Windows\CurrentVersion\Run";
    const VALUE_NAME: &str = "KiteCoreDaemon";

    if enabled {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed resolving current executable: {e}"))?;
        let command_value = build_windows_reg_command_value(&exe_path)?;
        let output = crate::hidden_exec::hidden_command("reg")
            .args([
                "add",
                RUN_KEY,
                "/v",
                VALUE_NAME,
                "/t",
                "REG_SZ",
                "/d",
                &command_value,
                "/f",
            ])
            .output()
            .map_err(|e| format!("Failed running reg add: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!("Failed enabling Windows autostart: {}", stderr.trim()));
        }
    } else {
        let output = crate::hidden_exec::hidden_command("reg")
            .args(["delete", RUN_KEY, "/v", VALUE_NAME, "/f"])
            .output()
            .map_err(|e| format!("Failed running reg delete: {e}"))?;
        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            let lower = stderr.to_ascii_lowercase();
            if !lower.contains("unable to find") {
                return Err(format!("Failed disabling Windows autostart: {}", stderr.trim()));
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub fn set_daemon_autostart(enabled: bool) -> Result<(), String> {
    let home = std::env::var_os("HOME")
        .map(std::path::PathBuf::from)
        .ok_or_else(|| "HOME environment variable is not set.".to_string())?;
    let plist_path = home
        .join("Library")
        .join("LaunchAgents")
        .join("dev.kite.core-daemon.plist");
    if enabled {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed resolving current executable: {e}"))?;
        let plist = build_macos_launch_agent_plist(&exe_path)?;
        if let Some(parent) = plist_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating LaunchAgents directory: {e}"))?;
        }
        std::fs::write(&plist_path, plist)
            .map_err(|e| format!("Failed writing LaunchAgent plist: {e}"))?;
    } else if plist_path.exists() {
        std::fs::remove_file(&plist_path)
            .map_err(|e| format!("Failed removing LaunchAgent plist: {e}"))?;
    }
    Ok(())
}

#[cfg(target_os = "linux")]
pub fn set_daemon_autostart(enabled: bool) -> Result<(), String> {
    let config_root = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|v| !v.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| {
            std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join(".config"))
        })
        .ok_or_else(|| "Unable to resolve XDG_CONFIG_HOME or HOME.".to_string())?;
    let unit_path = config_root
        .join("systemd")
        .join("user")
        .join("kite-core-daemon.service");

    if enabled {
        let exe_path = std::env::current_exe()
            .map_err(|e| format!("Failed resolving current executable: {e}"))?;
        let path_env = std::env::var("PATH").unwrap_or_default();
        let unit = build_linux_systemd_unit(&exe_path, &path_env)?;
        if let Some(parent) = unit_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Failed creating systemd user directory: {e}"))?;
        }
        std::fs::write(&unit_path, unit)
            .map_err(|e| format!("Failed writing systemd unit file: {e}"))?;
        let _ = crate::hidden_exec::hidden_command("systemctl")
            .args(["--user", "daemon-reload"])
            .output();
        let _ = crate::hidden_exec::hidden_command("systemctl")
            .args(["--user", "enable", "kite-core-daemon.service"])
            .output();
    } else {
        let _ = crate::hidden_exec::hidden_command("systemctl")
            .args(["--user", "disable", "kite-core-daemon.service"])
            .output();
        if unit_path.exists() {
            std::fs::remove_file(&unit_path)
                .map_err(|e| format!("Failed removing systemd unit file: {e}"))?;
        }
        let _ = crate::hidden_exec::hidden_command("systemctl")
            .args(["--user", "daemon-reload"])
            .output();
    }
    Ok(())
}

#[cfg(not(any(windows, target_os = "macos", target_os = "linux")))]
pub fn set_daemon_autostart(_enabled: bool) -> Result<(), String> {
    Ok(())
}
