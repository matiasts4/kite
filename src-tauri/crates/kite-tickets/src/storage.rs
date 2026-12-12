// Kite Code — Tickets Persistence & Storage Layer
// File operations, mutex locking, atomic writing, and backup management

use super::document::TicketDocument;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub fn doc_lock() -> &'static Mutex<()> {
    static LOCK: Mutex<()> = Mutex::new(());
    &LOCK
}

fn app_data_folder_for(is_windows: bool, is_debug: bool) -> &'static str {
    match (is_windows, is_debug) {
        (true, true) => "Kite Code Dev",
        (true, false) => "Kite Code",
        (false, true) => "kite-code-dev",
        (false, false) => "kite-code",
    }
}

#[cfg(test)]
fn app_data_folder() -> &'static str {
    app_data_folder_for(cfg!(windows), cfg!(debug_assertions))
}

fn resolve_app_data_dir_with_env(
    is_windows: bool,
    is_debug: bool,
    appdata: Option<&str>,
    userprofile: Option<&str>,
    xdg_data_home: Option<&str>,
    home: Option<&str>,
    temp_dir: &Path,
) -> PathBuf {
    let non_empty = |opt: Option<&str>| -> Option<PathBuf> {
        opt.map(str::trim)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let base = if is_windows {
        non_empty(appdata)
            .or_else(|| {
                non_empty(userprofile)
                    .or_else(|| non_empty(home))
                    .map(|h| h.join("AppData").join("Roaming"))
            })
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    } else {
        non_empty(xdg_data_home)
            .or_else(|| non_empty(home).map(|h| h.join(".local").join("share")))
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    };
    base.join(app_data_folder_for(is_windows, is_debug))
}

#[cfg(test)]
fn is_isolated_test_appdata(raw: &str) -> bool {
    let norm = raw.trim().to_ascii_lowercase().replace('\\', "/");
    let norm_trimmed = norm.trim_end_matches('/');
    if norm_trimmed.is_empty() {
        return false;
    }
    let temp_norm = std::env::temp_dir()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('\\', "/");
    let temp_trimmed = temp_norm.trim_end_matches('/');
    (!temp_trimmed.is_empty() && norm_trimmed.starts_with(temp_trimmed))
        || norm_trimmed.contains("f5-routines-test")
        || norm_trimmed.contains("kite-test")
        || norm_trimmed.contains("kite-cargo-test")
        || (!norm_trimmed.ends_with("/appdata/roaming") && !norm_trimmed.ends_with("/.local/share"))
}

#[cfg(test)]
fn resolve_test_roaming_app_dir(appdata: Option<&str>, fallback: &Path) -> PathBuf {
    if let Some(raw) = appdata.filter(|raw| is_isolated_test_appdata(raw)) {
        return PathBuf::from(raw).join(app_data_folder());
    }
    fallback.join(app_data_folder())
}

pub fn default_roaming_app_dir() -> PathBuf {
    #[cfg(test)]
    {
        static TEST_APPDATA_ROOT: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
        let fallback = TEST_APPDATA_ROOT.get_or_init(|| {
            let dir = std::env::temp_dir().join(format!(
                "kite-tickets-cargo-test-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            let _ = fs::create_dir_all(&dir);
            dir
        });
        let override_dir = if cfg!(windows) {
            std::env::var("APPDATA").ok()
        } else {
            std::env::var("XDG_DATA_HOME")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| std::env::var("APPDATA").ok())
        };
        return resolve_test_roaming_app_dir(override_dir.as_deref(), fallback);
    }
    #[cfg(not(test))]
    {
        resolve_app_data_dir_with_env(
            cfg!(windows),
            cfg!(debug_assertions),
            std::env::var("APPDATA").ok().as_deref(),
            std::env::var("USERPROFILE").ok().as_deref(),
            std::env::var("XDG_DATA_HOME").ok().as_deref(),
            std::env::var("HOME").ok().as_deref(),
            &std::env::temp_dir(),
        )
    }
}

pub fn tickets_file_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("tickets.json")
}

pub fn tickets_backup_path_in(base_dir: &Path) -> PathBuf {
    base_dir.join("tickets.backup.json")
}

pub fn tickets_file_path() -> PathBuf {
    tickets_file_path_in(&default_roaming_app_dir())
}

pub fn tickets_backup_path() -> PathBuf {
    tickets_backup_path_in(&default_roaming_app_dir())
}

pub fn create_default_document() -> TicketDocument {
    TicketDocument {
        schema_version: 1,
        revision: 1,
        projects: vec![],
        labels: vec![],
        issues: vec![],
        comments: vec![],
        history: vec![],
        connections: vec![],
    }
}

pub fn load_ticket_document_locked_in(base_dir: &Path) -> TicketDocument {
    let path = tickets_file_path_in(base_dir);
    if path.exists() {
        if let Ok(content) = fs::read_to_string(&path) {
            if let Ok(doc) = serde_json::from_str::<TicketDocument>(&content) {
                return doc;
            }
        }
    }

    let backup_path = tickets_backup_path_in(base_dir);
    if backup_path.exists() {
        if let Ok(content) = fs::read_to_string(&backup_path) {
            if let Ok(doc) = serde_json::from_str::<TicketDocument>(&content) {
                return doc;
            }
        }
    }

    let default_doc = create_default_document();
    let _ = save_ticket_document_locked_in(base_dir, &default_doc);
    default_doc
}

pub fn save_ticket_document_locked_in(base_dir: &Path, doc: &TicketDocument) -> Result<(), String> {
    let path = tickets_file_path_in(base_dir);
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let data = serde_json::to_string_pretty(doc).map_err(|e| e.to_string())?;

    if path.exists() {
        let backup_path = tickets_backup_path_in(base_dir);
        let _ = fs::copy(&path, &backup_path);
    }

    let tmp_path = path.with_extension("tmp");
    fs::write(&tmp_path, data).map_err(|e| e.to_string())?;
    fs::rename(&tmp_path, &path).map_err(|e| e.to_string())?;
    Ok(())
}

pub fn load_ticket_document_in(base_dir: &Path) -> TicketDocument {
    let _lock = doc_lock().lock().unwrap();
    load_ticket_document_locked_in(base_dir)
}

pub fn save_ticket_document_in(base_dir: &Path, doc: &TicketDocument) -> Result<(), String> {
    let _lock = doc_lock().lock().unwrap();
    save_ticket_document_locked_in(base_dir, doc)
}

pub fn load_ticket_document_locked() -> TicketDocument {
    load_ticket_document_locked_in(&default_roaming_app_dir())
}

pub fn save_ticket_document_locked(doc: &TicketDocument) -> Result<(), String> {
    save_ticket_document_locked_in(&default_roaming_app_dir(), doc)
}

pub fn load_ticket_document() -> TicketDocument {
    let _lock = doc_lock().lock().unwrap();
    load_ticket_document_locked()
}

pub fn save_ticket_document(doc: &TicketDocument) -> Result<(), String> {
    let _lock = doc_lock().lock().unwrap();
    save_ticket_document_locked(doc)
}

#[cfg(test)]
mod xdg_path_tests {
    use super::*;

    #[test]
    fn resolves_windows_and_xdg_app_data_dirs() {
        let tmp = Path::new("/tmp/fallback");
        assert_eq!(
            resolve_app_data_dir_with_env(
                true,
                false,
                Some(r"C:\Users\Ada\AppData\Roaming"),
                None,
                None,
                None,
                tmp,
            ),
            PathBuf::from(r"C:\Users\Ada\AppData\Roaming").join("Kite Code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                false,
                None,
                None,
                Some("/xdg/data"),
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/xdg/data").join("kite-code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                true,
                None,
                None,
                None,
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/home/ada")
                .join(".local")
                .join("share")
                .join("kite-code-dev")
        );
    }
}
