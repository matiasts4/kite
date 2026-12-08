//! Persistent per-mod configuration and state storage (`<roaming_app_dir>/mods/state.json`).

use crate::catalog::now_unix_ms;
use crate::mod_store::mods_dir_at;
use crate::schema::{
    contains_unsafe_injection, is_valid_strict_slug, DEFAULT_TEMPLATE_ID,
};
use crate::store::default_roaming_app_dir;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use uuid::Uuid;

pub const MOD_STATE_FILENAME: &str = "state.json";
pub const MOD_STATE_SCHEMA_VERSION: u32 = 1;
pub const MAX_MOD_STATE_FILE_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_SINGLE_MOD_STATE_BYTES: usize = 128 * 1024;
pub const MAX_MOD_STATE_KEYS: usize = 64;

const FORBIDDEN_STATE_KEYS: &[&str] = &["__proto__", "constructor", "prototype"];

static MOD_STATE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn state_lock() -> &'static Mutex<()> {
    MOD_STATE_LOCK.get_or_init(|| Mutex::new(()))
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModStateScopeBucket {
    #[serde(default)]
    values: Map<String, Value>,
    #[serde(default)]
    updated_at_ms: i64,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModStateEntryRecord {
    #[serde(default)]
    global: ModStateScopeBucket,
    #[serde(default)]
    workspaces: BTreeMap<String, ModStateScopeBucket>,
}

impl ModStateEntryRecord {
    fn is_empty(&self) -> bool {
        self.global.values.is_empty() && self.workspaces.is_empty()
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModStateFile {
    schema_version: u32,
    #[serde(default)]
    mods: BTreeMap<String, ModStateEntryRecord>,
}

impl Default for ModStateFile {
    fn default() -> Self {
        Self {
            schema_version: MOD_STATE_SCHEMA_VERSION,
            mods: BTreeMap::new(),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModStateDto {
    pub mod_id: String,
    pub workspace_id: Option<String>,
    pub values: Map<String, Value>,
    pub updated_at_ms: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteModStateResultDto {
    pub mod_id: String,
    pub workspace_id: Option<String>,
    pub removed: bool,
}

pub fn mod_state_path_at(mods_dir: &Path) -> PathBuf {
    mods_dir.join(MOD_STATE_FILENAME)
}

fn validate_mod_id(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed == DEFAULT_TEMPLATE_ID || !is_valid_strict_slug(trimmed) {
        return Err(format!("Invalid or reserved mod id '{raw}'."));
    }
    Ok(trimmed.to_string())
}

fn normalize_workspace_id(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(ws) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if ws.len() > 128 || ws.contains(['\0', '\r', '\n']) || contains_unsafe_injection(ws) {
        return Err("Invalid workspaceId for mod state.".to_string());
    }
    Ok(Some(ws.to_string()))
}

fn validate_state_values(values: &Map<String, Value>) -> Result<(), String> {
    if values.len() > MAX_MOD_STATE_KEYS {
        return Err(format!(
            "Mod state exceeds maximum key count ({MAX_MOD_STATE_KEYS})."
        ));
    }
    for key in values.keys() {
        if key.is_empty()
            || key.len() > 64
            || FORBIDDEN_STATE_KEYS.contains(&key.as_str())
            || key.contains(['\0', '\r', '\n'])
        {
            return Err(format!("Disallowed or invalid mod state key '{key}'."));
        }
    }
    let serialized = serde_json::to_vec(values)
        .map_err(|err| format!("Mod state values are not JSON-serializable: {err}"))?;
    if serialized.len() > MAX_SINGLE_MOD_STATE_BYTES {
        return Err(format!(
            "Mod state exceeds maximum allowed size ({MAX_SINGLE_MOD_STATE_BYTES} bytes)."
        ));
    }
    Ok(())
}

fn load_state_file(path: &Path) -> Result<ModStateFile, String> {
    if !path.exists() {
        return Ok(ModStateFile::default());
    }
    let meta = fs::symlink_metadata(path)
        .map_err(|err| format!("Failed inspecting mod state file {}: {err}", path.display()))?;
    if meta.file_type().is_symlink() || !meta.is_file() {
        return Err(format!(
            "Refusing non-regular or symlink mod state file {}.",
            path.display()
        ));
    }
    if meta.len() > MAX_MOD_STATE_FILE_BYTES as u64 {
        return Err(format!(
            "Mod state file {} exceeds maximum size ({MAX_MOD_STATE_FILE_BYTES} bytes).",
            path.display()
        ));
    }
    let raw = fs::read_to_string(path)
        .map_err(|err| format!("Failed reading mod state file {}: {err}", path.display()))?;
    if raw.trim().is_empty() {
        return Ok(ModStateFile::default());
    }
    let parsed: ModStateFile = serde_json::from_str(&raw)
        .map_err(|err| format!("Invalid mod state JSON in {}: {err}", path.display()))?;
    if parsed.schema_version != MOD_STATE_SCHEMA_VERSION {
        return Err(format!(
            "Unsupported mod state schemaVersion {} (expected {MOD_STATE_SCHEMA_VERSION}).",
            parsed.schema_version
        ));
    }
    Ok(parsed)
}

fn save_state_file(mods_dir: &Path, state: &ModStateFile) -> Result<(), String> {
    fs::create_dir_all(mods_dir)
        .map_err(|err| format!("Failed creating mods directory {}: {err}", mods_dir.display()))?;
    let serialized = serde_json::to_string_pretty(state)
        .map_err(|err| format!("Failed serializing mod state JSON: {err}"))?;
    if serialized.len() > MAX_MOD_STATE_FILE_BYTES {
        return Err(format!(
            "Mod state store exceeds maximum allowed size ({MAX_MOD_STATE_FILE_BYTES} bytes)."
        ));
    }
    let target = mod_state_path_at(mods_dir);
    let tmp_path = mods_dir.join(format!(
        ".{MOD_STATE_FILENAME}.tmp-{}",
        Uuid::new_v4().simple()
    ));
    fs::write(&tmp_path, serialized)
        .map_err(|err| format!("Failed writing temporary mod state file: {err}"))?;
    if let Err(err) = fs::rename(&tmp_path, &target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed committing mod state file: {err}"));
    }
    Ok(())
}

pub fn read_mod_state_at(
    mods_dir: &Path,
    mod_id: &str,
    workspace_id: Option<&str>,
) -> Result<ModStateDto, String> {
    let id = validate_mod_id(mod_id)?;
    let ws = normalize_workspace_id(workspace_id)?;
    let _guard = state_lock().lock().unwrap_or_else(|e| e.into_inner());

    let store = load_state_file(&mod_state_path_at(mods_dir))?;
    let bucket = store
        .mods
        .get(&id)
        .and_then(|entry| match ws.as_deref() {
            Some(ws_key) => entry.workspaces.get(ws_key),
            None => Some(&entry.global),
        });

    Ok(ModStateDto {
        mod_id: id,
        workspace_id: ws,
        values: bucket.map(|b| b.values.clone()).unwrap_or_default(),
        updated_at_ms: bucket.map(|b| b.updated_at_ms).unwrap_or(0),
    })
}

pub fn write_mod_state_at(
    mods_dir: &Path,
    mod_id: &str,
    values: Map<String, Value>,
    workspace_id: Option<&str>,
) -> Result<ModStateDto, String> {
    let id = validate_mod_id(mod_id)?;
    let ws = normalize_workspace_id(workspace_id)?;
    validate_state_values(&values)?;
    let _guard = state_lock().lock().unwrap_or_else(|e| e.into_inner());

    let mut store = load_state_file(&mod_state_path_at(mods_dir))?;
    let now = now_unix_ms();
    let entry = store.mods.entry(id.clone()).or_default();

    let bucket = ModStateScopeBucket {
        values: values.clone(),
        updated_at_ms: now,
    };
    match ws.as_deref() {
        Some(ws_key) => {
            entry.workspaces.insert(ws_key.to_string(), bucket);
        }
        None => {
            entry.global = bucket;
        }
    }

    save_state_file(mods_dir, &store)?;
    Ok(ModStateDto {
        mod_id: id,
        workspace_id: ws,
        values,
        updated_at_ms: now,
    })
}

pub fn delete_mod_state_at(
    mods_dir: &Path,
    mod_id: &str,
    workspace_id: Option<&str>,
) -> Result<DeleteModStateResultDto, String> {
    let id = validate_mod_id(mod_id)?;
    let ws = normalize_workspace_id(workspace_id)?;
    let _guard = state_lock().lock().unwrap_or_else(|e| e.into_inner());

    let path = mod_state_path_at(mods_dir);
    if !path.exists() {
        return Ok(DeleteModStateResultDto {
            mod_id: id,
            workspace_id: ws,
            removed: false,
        });
    }

    let mut store = load_state_file(&path)?;
    let removed = match ws.as_deref() {
        Some(ws_key) => {
            let mut did_remove = false;
            if let Some(entry) = store.mods.get_mut(&id) {
                did_remove = entry.workspaces.remove(ws_key).is_some();
                if entry.is_empty() {
                    store.mods.remove(&id);
                }
            }
            did_remove
        }
        None => store.mods.remove(&id).is_some(),
    };

    if removed {
        save_state_file(mods_dir, &store)?;
    }

    Ok(DeleteModStateResultDto {
        mod_id: id,
        workspace_id: ws,
        removed,
    })
}

pub fn read_mod_state_in(
    roaming_root: &Path,
    mod_id: &str,
    workspace_id: Option<&str>,
) -> Result<ModStateDto, String> {
    read_mod_state_at(&mods_dir_at(roaming_root), mod_id, workspace_id)
}

pub fn write_mod_state_in(
    roaming_root: &Path,
    mod_id: &str,
    values: Map<String, Value>,
    workspace_id: Option<&str>,
) -> Result<ModStateDto, String> {
    write_mod_state_at(&mods_dir_at(roaming_root), mod_id, values, workspace_id)
}

pub fn delete_mod_state_in(
    roaming_root: &Path,
    mod_id: &str,
    workspace_id: Option<&str>,
) -> Result<DeleteModStateResultDto, String> {
    delete_mod_state_at(&mods_dir_at(roaming_root), mod_id, workspace_id)
}

pub fn read_mod_state(mod_id: &str, workspace_id: Option<&str>) -> Result<ModStateDto, String> {
    read_mod_state_in(&default_roaming_app_dir(), mod_id, workspace_id)
}

pub fn write_mod_state(
    mod_id: &str,
    values: Map<String, Value>,
    workspace_id: Option<&str>,
) -> Result<ModStateDto, String> {
    write_mod_state_in(&default_roaming_app_dir(), mod_id, values, workspace_id)
}

pub fn delete_mod_state(
    mod_id: &str,
    workspace_id: Option<&str>,
) -> Result<DeleteModStateResultDto, String> {
    delete_mod_state_in(&default_roaming_app_dir(), mod_id, workspace_id)
}
