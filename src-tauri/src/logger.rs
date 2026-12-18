use std::io::Write;
use std::sync::Mutex;

#[cfg_attr(test, allow(dead_code))]
const MAX_SESSION_LOG_BYTES: u64 = 512 * 1024;
static SESSION_LOG_LOCK: Mutex<()> = Mutex::new(());

fn app_log_folder() -> &'static str {
    if cfg!(debug_assertions) {
        "Kite Code Dev"
    } else {
        "Kite Code"
    }
}

fn log_path() -> std::path::PathBuf {
    crate::chat::utils::user_local_appdata_dir()
        .join(app_log_folder())
        .join("app.log")
}

pub fn crash_log_path() -> std::path::PathBuf {
    crate::chat::utils::user_local_appdata_dir()
        .join(app_log_folder())
        .join("crash.log")
}

pub fn session_log_path() -> std::path::PathBuf {
    crate::chat::utils::user_local_appdata_dir()
        .join(app_log_folder())
        .join("session.log")
}

fn append_bounded_log_line(path: &std::path::Path, msg: &str, max_bytes: u64) {
    let _guard = SESSION_LOG_LOCK
        .lock()
        .unwrap_or_else(|poison| poison.into_inner());
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        #[cfg(unix)]
        crate::persist::set_private_dir_perms(parent);
    }
    if max_bytes > 0 {
        if let Ok(meta) = std::fs::metadata(path) {
            if meta.len() >= max_bytes {
                let prev = path.with_extension("prev.log");
                let _ = std::fs::remove_file(&prev);
                if std::fs::rename(path, &prev).is_err() {
                    let mut opts = std::fs::OpenOptions::new();
                    opts.write(true).truncate(true);
                    #[cfg(unix)]
                    {
                        use std::os::unix::fs::OpenOptionsExt;
                        opts.mode(0o600);
                    }
                    let _ = opts.open(path);
                }
            }
        }
    }
    append_log_line(path, msg);
}

fn append_log_line(path: &std::path::Path, msg: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
        #[cfg(unix)]
        crate::persist::set_private_dir_perms(parent);
    }
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut file) = opts.open(path) {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis();
        let _ = writeln!(file, "[{}] {}", now, msg);
    }
}

pub fn log_trace(msg: &str) {
    // In release builds, disable trace logging to disk to eliminate UI thread latency and file locks
    if !cfg!(debug_assertions) {
        return;
    }

    append_log_line(&log_path(), msg);
}

/// Persists fatal startup or panic messages in both debug and release builds.
pub fn log_fatal(msg: &str) {
    append_log_line(&crash_log_path(), msg);
}

/// Persists low-frequency persistent session lifecycle diagnostics (`session/load`
/// failures, resume fallbacks, control-apply degradations, reaps) in both debug
/// and release builds with bounded file rotation (`<= 512 KB`).
pub fn log_session_diag(msg: &str) {
    #[cfg(not(test))]
    append_bounded_log_line(&session_log_path(), msg, MAX_SESSION_LOG_BYTES);
    #[cfg(test)]
    let _ = msg;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn append_log_line_creates_parent_dirs_and_appends_timestamped_lines() {
        let root = std::env::temp_dir().join(format!(
            "kite-logger-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let nested = root.join("nested").join("crash.log");

        append_log_line(&nested, "first fatal entry");
        append_log_line(&nested, "second fatal entry");

        let content = std::fs::read_to_string(&nested).expect("log file should exist");
        let lines: Vec<&str> = content.lines().collect();
        assert_eq!(lines.len(), 2);
        assert!(lines[0].starts_with('[') && lines[0].ends_with("] first fatal entry"));
        assert!(lines[1].starts_with('[') && lines[1].ends_with("] second fatal entry"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn crash_log_path_points_to_crash_log_under_app_folder() {
        let path = crash_log_path();
        assert_eq!(path.file_name().and_then(|s| s.to_str()), Some("crash.log"));
        let expected_folder = if cfg!(debug_assertions) {
            "Kite Code Dev"
        } else {
            "Kite Code"
        };
        assert_eq!(
            path.parent()
                .and_then(|p| p.file_name())
                .and_then(|s| s.to_str()),
            Some(expected_folder)
        );
    }

    #[test]
    fn session_log_path_points_to_session_log_and_rotates_past_cap() {
        let path = session_log_path();
        assert_eq!(path.file_name().and_then(|s| s.to_str()), Some("session.log"));

        let root = std::env::temp_dir().join(format!(
            "kite-session-logger-test-{}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let log_file = root.join("session.log");
        let prev_file = root.join("session.prev.log");

        append_bounded_log_line(&log_file, "first session entry with enough bytes", 40);
        append_bounded_log_line(&log_file, "second entry triggers rotation", 40);

        assert!(prev_file.is_file(), "expected rotated session.prev.log");
        let prev_content = std::fs::read_to_string(&prev_file).expect("prev log readable");
        let cur_content = std::fs::read_to_string(&log_file).expect("current log readable");
        assert!(prev_content.contains("first session entry"));
        assert!(cur_content.contains("second entry triggers rotation"));
        assert!(!cur_content.contains("first session entry"));

        let _ = std::fs::remove_dir_all(&root);
    }
}
