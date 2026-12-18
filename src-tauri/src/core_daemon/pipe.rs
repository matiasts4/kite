use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const CORE_PROTOCOL_VERSION: &str = "kite-core/v1";
pub const CORE_VERSION: &str = "0.1.0";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreHandshakeRequest {
    pub protocol: String,
    pub framed: bool,
    pub client: String,
    pub pid: u32,
    pub auth_token: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreHandshakeResponse {
    pub protocol: String,
    pub framed: bool,
    pub core_version: String,
    pub core_pid: u32,
    pub active_sessions: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSessionSummary {
    pub session_id: String,
    pub channel_id: Option<u32>,
    pub workspace_id: Option<String>,
    pub pane_id: Option<String>,
    pub engine: String,
    pub cwd: String,
    pub root_pid: u32,
    pub cols: u16,
    pub rows: u16,
    pub exited: bool,
    pub exit_code: Option<i64>,
    pub spawned_at_unix_ms: i64,
}

/// Installed and development builds must not share a daemon endpoint.
pub fn core_pipe_stem() -> &'static str {
    if cfg!(debug_assertions) {
        "kite-core-v1-dev"
    } else {
        "kite-core-v1"
    }
}

#[cfg(any(not(windows), test))]
fn parse_proc_status_uid(status: &str) -> Option<u32> {
    for line in status.lines() {
        if let Some(rest) = line.strip_prefix("Uid:") {
            if let Some(first) = rest.split_whitespace().next() {
                if let Ok(uid) = first.parse::<u32>() {
                    return Some(uid);
                }
            }
        }
    }
    None
}

#[cfg(any(not(windows), test))]
fn resolve_unix_uid_with(proc_status: Option<&str>, env_uid: Option<&str>) -> u32 {
    if let Some(uid) = proc_status.and_then(parse_proc_status_uid) {
        return uid;
    }
    if let Some(uid) = env_uid.and_then(|v| v.trim().parse::<u32>().ok()) {
        return uid;
    }
    0
}

#[cfg(not(windows))]
fn current_unix_uid() -> u32 {
    let proc_status = std::fs::read_to_string("/proc/self/status").ok();
    let env_uid = std::env::var("UID").ok();
    resolve_unix_uid_with(proc_status.as_deref(), env_uid.as_deref())
}

pub fn get_core_pipe_name() -> String {
    if let Ok(custom) = std::env::var("KITE_CORE_PIPE") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let stem = core_pipe_stem();
    #[cfg(windows)]
    {
        let user = std::env::var("USERNAME").unwrap_or_else(|_| "user".to_string());
        format!(r"\\.\pipe\{stem}-{user}")
    }
    #[cfg(not(windows))]
    {
        if let Some(xdg) = std::env::var("XDG_RUNTIME_DIR")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
        {
            format!("{xdg}/{stem}.sock")
        } else if let Some(home) = std::env::var("HOME")
            .ok()
            .map(|v| v.trim().trim_end_matches('/').to_string())
            .filter(|v| !v.is_empty())
        {
            let dir = std::path::PathBuf::from(&home)
                .join(".local")
                .join("state")
                .join("kite");
            let _ = std::fs::create_dir_all(&dir);
            #[cfg(unix)]
            crate::persist::set_private_dir_perms(&dir);
            dir.join(format!("{stem}.sock"))
                .to_string_lossy()
                .into_owned()
        } else {
            let uid = current_unix_uid();
            format!("/tmp/{stem}-{uid}.sock")
        }
    }
}

pub fn core_auth_token_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("core-session.token")
}

pub fn get_or_create_core_token() -> String {
    let path = core_auth_token_path();
    if let Ok(content) = std::fs::read_to_string(&path) {
        let trimmed = content.trim().to_string();
        if !trimmed.is_empty() {
            return trimmed;
        }
    }

    let token = format!("kt-{}", uuid::Uuid::new_v4().simple());
    let _ = crate::persist::write_private_file(&path, token.as_bytes());
    token
}

pub fn validate_core_token(token: &str) -> bool {
    use subtle::ConstantTimeEq;
    let expected = get_or_create_core_token();
    !token.is_empty() && bool::from(token.as_bytes().ct_eq(expected.as_bytes()))
}

/// Lightweight `FACTS` payload for a session, emitted whenever metadata changes.
pub(crate) fn session_facts(inst: &crate::terminal::TerminalInstance) -> Value {
    let cwd = inst
        .live_cwd
        .lock()
        .ok()
        .map(|cwd| cwd.clone())
        .filter(|cwd| !cwd.is_empty())
        .unwrap_or_else(|| inst.cwd.clone());
    let title = inst.vt_engine.lock().ok().and_then(|vt| vt.title());
    let provider_session_id = inst
        .provider_session_id
        .lock()
        .ok()
        .and_then(|provider| provider.clone());
    json!({
        "cwd": cwd,
        "title": title,
        "activeEngine": inst.engine,
        "providerSessionId": provider_session_id,
    })
}

pub(crate) fn child_exit_state(inst: &crate::terminal::TerminalInstance) -> (bool, Option<i64>) {
    if let Ok(mut child) = inst.child.lock() {
        if let Ok(Some(status)) = child.try_wait() {
            return (true, Some(status.exit_code() as i64));
        }
    }
    (false, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_proc_self_status_uid_and_fallbacks() {
        let sample = "\
Name:\tkite-code
Umask:\t0022
State:\tS (sleeping)
Tgid:\t4210
Pid:\t4210
Uid:\t1001\t1001\t1001\t1001
Gid:\t1001\t1001\t1001\t1001
";
        assert_eq!(parse_proc_status_uid(sample), Some(1001));
        assert_eq!(parse_proc_status_uid("Name:\tkite\nUid:\tnot-a-num\n"), None);
        assert_eq!(parse_proc_status_uid("Name:\tkite\n"), None);

        assert_eq!(resolve_unix_uid_with(Some(sample), Some("2000")), 1001);
        assert_eq!(resolve_unix_uid_with(None, Some(" 1002 ")), 1002);
        assert_eq!(resolve_unix_uid_with(Some("Uid:\tbad\n"), Some("bad")), 0);
        assert_eq!(resolve_unix_uid_with(None, None), 0);
    }

    #[test]
    fn core_pipe_name_is_non_empty() {
        let name = get_core_pipe_name();
        assert!(!name.trim().is_empty());
        assert!(name.contains(core_pipe_stem()));
    }
}
