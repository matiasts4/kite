#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn is_safe_notepad_segment(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed != raw || trimmed.len() > 128 {
        return false;
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains("..") {
        return false;
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return false;
    }
    if trimmed.chars().any(|ch| {
        matches!(ch, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') || ch.is_control()
    }) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let base = lower.split('.').next().unwrap_or("");
    let win_dev = matches!(base, "con" | "prn" | "aux" | "nul" | "clock$")
        || ((base.starts_with("com") || base.starts_with("lpt"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit()
            && base.as_bytes()[3] != b'0');
    if win_dev {
        return false;
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    matches!(
        (comps.next(), comps.next()),
        (Some(std::path::Component::Normal(p)), None) if p == path.as_os_str()
    )
}

pub(super) fn resolve_notepad_path(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    create_dirs: bool,
) -> Result<PathBuf, String> {
    if !is_safe_notepad_segment(agent_id) {
        return Err("Invalid agent_id for routine notepad.".to_string());
    }
    if !is_safe_notepad_segment(routine_id) {
        return Err("Invalid routine_id for routine notepad.".to_string());
    }
    let agent_dir = root.join(agent_id);
    let notepads_dir = agent_dir.join("routine-notepads");
    let file_path = notepads_dir.join(format!("{routine_id}.json"));

    if std::fs::symlink_metadata(&agent_dir).is_ok_and(|m| m.file_type().is_symlink())
        || std::fs::symlink_metadata(&notepads_dir).is_ok_and(|m| m.file_type().is_symlink())
        || std::fs::symlink_metadata(&file_path).is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("Routine notepad path cannot traverse symlinks.".to_string());
    }

    if create_dirs {
        std::fs::create_dir_all(&notepads_dir)
            .map_err(|e| format!("Failed to create routine notepad directory: {e}"))?;
    }

    if root.exists() && notepads_dir.exists() {
        let root_canon = root
            .canonicalize()
            .map_err(|e| format!("Failed to resolve agent root: {e}"))?;
        let dir_canon = notepads_dir
            .canonicalize()
            .map_err(|e| format!("Failed to resolve routine notepad directory: {e}"))?;
        if !dir_canon.starts_with(&root_canon) {
            return Err("Routine notepad path escapes root directory.".to_string());
        }
    }

    Ok(file_path)
}

pub(super) fn read_notepad_entries(path: &Path) -> Result<std::collections::BTreeMap<String, String>, String> {
    match std::fs::symlink_metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(std::collections::BTreeMap::new());
        }
        Err(err) => return Err(format!("Failed to inspect routine notepad: {err}")),
        Ok(meta) if !meta.file_type().is_file() => {
            return Err("Routine notepad path is not a regular file.".to_string());
        }
        Ok(_) => {}
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read routine notepad: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(std::collections::BTreeMap::new());
    }
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Routine notepad JSON is corrupt: {e}"))?;
    let map_val = if parsed.get("schemaVersion").is_some()
        && parsed.get("entries").is_some_and(Value::is_object)
    {
        parsed.get("entries").unwrap_or(&parsed)
    } else {
        &parsed
    };
    let Some(obj) = map_val.as_object() else {
        return Err("Routine notepad JSON must be an object.".to_string());
    };
    let mut entries = std::collections::BTreeMap::new();
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            entries.insert(k.clone(), s.to_string());
        }
    }
    Ok(entries)
}

pub(super) fn write_notepad_entries(
    path: &Path,
    entries: &std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(entries)
        .map_err(|e| format!("Failed to serialize routine notepad: {e}"))?;
    let tmp_path = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    std::fs::write(&tmp_path, serialized)
        .map_err(|e| format!("Failed to write routine notepad: {e}"))?;
    if let Err(err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to commit routine notepad: {err}"));
    }
    Ok(())
}

pub(super) fn validate_notepad_key(key: &str) -> Result<String, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("Notepad key is required.".to_string());
    }
    if trimmed.len() > MAX_NOTEPAD_KEY_BYTES {
        return Err(format!(
            "Notepad key exceeds {MAX_NOTEPAD_KEY_BYTES} byte limit."
        ));
    }
    if has_disallowed_control(trimmed, false) {
        return Err("Notepad key contains disallowed control characters.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn routine_notepad_get_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let entries = read_notepad_entries(&path)?;
    let val = entries.get(&k).cloned();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "found": val.is_some(),
        "value": val,
    }))
}

pub fn routine_notepad_set_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
    value: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    if value.len() > MAX_NOTEPAD_KEY_BYTES {
        return Err(format!(
            "Notepad value for '{k}' exceeds {MAX_NOTEPAD_KEY_BYTES} byte limit."
        ));
    }
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, true)?;
    let mut entries = read_notepad_entries(&path)?;
    entries.insert(k.clone(), value.to_string());
    let total_value_bytes: usize = entries.values().map(|v| v.len()).sum();
    let total_key_bytes: usize = entries.keys().map(|name| name.len()).sum();
    if total_value_bytes > MAX_NOTEPAD_TOTAL_BYTES || total_key_bytes > MAX_NOTEPAD_TOTAL_BYTES {
        return Err(format!(
            "Routine notepad total size exceeds {MAX_NOTEPAD_TOTAL_BYTES} byte limit."
        ));
    }
    write_notepad_entries(&path, &entries)?;
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "value": value,
        "totalBytes": total_value_bytes,
        "keyCount": entries.len(),
    }))
}

pub fn routine_notepad_delete_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let mut entries = read_notepad_entries(&path)?;
    let existed = entries.remove(&k).is_some();
    if existed {
        write_notepad_entries(&path, &entries)?;
    }
    let total_bytes: usize = entries.values().map(|v| v.len()).sum();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "deleted": existed,
        "totalBytes": total_bytes,
        "keyCount": entries.len(),
    }))
}

pub fn routine_notepad_list_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
) -> Result<Value, String> {
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let entries = read_notepad_entries(&path)?;
    let total_bytes: usize = entries.values().map(|v| v.len()).sum();
    let keys: Vec<String> = entries.keys().cloned().collect();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "entries": entries,
        "keys": keys,
        "totalBytes": total_bytes,
        "keyCount": keys.len(),
    }))
}

