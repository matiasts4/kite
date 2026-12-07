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

fn app_data_folder() -> &'static str {
    if cfg!(debug_assertions) {
        "Kite Code Dev"
    } else {
        "Kite Code"
    }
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
        || !norm_trimmed.ends_with("/appdata/roaming")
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
        let appdata = std::env::var("APPDATA").ok();
        return resolve_test_roaming_app_dir(appdata.as_deref(), fallback);
    }
    #[cfg(not(test))]
    {
        let base = std::env::var("APPDATA")
            .ok()
            .filter(|v| !v.trim().is_empty())
            .map(PathBuf::from)
            .unwrap_or_else(|| {
                std::env::var("USERPROFILE")
                    .or_else(|_| std::env::var("HOME"))
                    .ok()
                    .filter(|v| !v.trim().is_empty())
                    .map(|home| PathBuf::from(home).join("AppData").join("Roaming"))
                    .unwrap_or_else(|| std::env::temp_dir().join("kite-appdata"))
            });
        base.join(app_data_folder())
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
