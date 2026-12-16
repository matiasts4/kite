//! Filesystem-backed plugin discovery, external state persistence, and bundle installers.

use crate::hidden_exec;
use crate::persist::roaming_app_dir;
use crate::plugin_runtime::manifest::{
    find_manifest_file, is_safe_single_segment, parse_jsonc_value, parse_plugin_bundle,
    parse_plugin_bundle_with_config, parse_plugin_bundle_with_dir_id,
    parse_plugin_bundle_with_dir_id_and_config, validate_relative_path_inside_root,
};
use crate::plugin_runtime::types::{
    DiscoveredPlugin, PluginManifestFormat, PluginRuntimeSettings, PluginSourceKind,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::Duration;
use uuid::Uuid;

const MAX_ARCHIVE_BYTES: u64 = 256 * 1024 * 1024;
const GIT_CLONE_TIMEOUT_SECS: u64 = 120;
const ARCHIVE_EXTRACT_TIMEOUT_SECS: u64 = 120;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginRuntimeState {
    #[serde(default)]
    pub enabled_overrides: BTreeMap<String, bool>,
}

struct TempDirGuard {
    path: PathBuf,
}

impl TempDirGuard {
    fn create(prefix: &str) -> Result<Self, String> {
        let dir = std::env::temp_dir().join(format!(
            "kite-plugin-{prefix}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir)
            .map_err(|err| format!("Failed to create temporary directory: {err}"))?;
        Ok(Self { path: dir })
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

pub fn settings_path_at(app_dir: &Path) -> PathBuf {
    app_dir.join("plugin_runtime_settings.json")
}

pub fn state_path_at(app_dir: &Path) -> PathBuf {
    app_dir.join("plugin_runtime_state.json")
}

pub fn global_plugins_dir_at(app_dir: &Path) -> PathBuf {
    app_dir.join("plugins")
}

pub fn plugin_data_root_at(app_dir: &Path) -> PathBuf {
    app_dir.join("plugin_data")
}

pub fn plugin_config_path_for_data(plugin_data: &Path) -> PathBuf {
    plugin_data.join(".config.json")
}

pub fn load_plugin_config_values(plugin_data: &Path) -> BTreeMap<String, String> {
    let path = plugin_config_path_for_data(plugin_data);
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    let Ok(val) = parse_jsonc_value(&raw) else {
        return BTreeMap::new();
    };
    let Some(obj) = val.as_object() else {
        return BTreeMap::new();
    };
    let mut out = BTreeMap::new();
    for (k, v) in obj {
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        if let Some(s) = v.as_str() {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                out.insert(key.to_string(), trimmed.to_string());
            }
        }
    }
    out
}

pub fn save_plugin_config_values(
    plugin_data: &Path,
    updates: &BTreeMap<String, String>,
    clear_keys: &[String],
) -> Result<BTreeMap<String, String>, String> {
    let mut current = load_plugin_config_values(plugin_data);
    for raw_key in clear_keys {
        let key = raw_key.trim();
        if !key.is_empty() {
            current.remove(key);
        }
    }
    for (raw_key, raw_val) in updates {
        let key = raw_key.trim();
        if key.is_empty() {
            continue;
        }
        let val = raw_val.trim();
        if val.is_empty() {
            current.remove(key);
        } else {
            current.insert(key.to_string(), val.to_string());
        }
    }
    let path = plugin_config_path_for_data(plugin_data);
    atomic_write_json(&path, &current)?;
    Ok(current)
}

fn resolve_home_dir() -> Option<PathBuf> {
    #[cfg(windows)]
    let raw = std::env::var("USERPROFILE").or_else(|_| std::env::var("HOME"));
    #[cfg(not(windows))]
    let raw = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE"));

    raw.ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn atomic_write_json<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let parent = path
        .parent()
        .ok_or_else(|| format!("Invalid persistence path: {}", path.display()))?;
    fs::create_dir_all(parent)
        .map_err(|err| format!("Could not create directory {}: {err}", parent.display()))?;

    let serialized = serde_json::to_string_pretty(value)
        .map_err(|err| format!("Could not serialize JSON for {}: {err}", path.display()))?;

    let tmp_path = parent.join(format!(
        ".{}.tmp-{}",
        path.file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("state"),
        Uuid::new_v4().simple()
    ));
    fs::write(&tmp_path, serialized)
        .map_err(|err| format!("Could not write {}: {err}", tmp_path.display()))?;

    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Could not commit {}: {err}", path.display()));
    }
    Ok(())
}

pub fn load_runtime_settings_at(app_dir: &Path) -> PluginRuntimeSettings {
    let path = settings_path_at(app_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return PluginRuntimeSettings::default();
    };
    let Ok(val) = parse_jsonc_value(&raw) else {
        return PluginRuntimeSettings::default();
    };
    serde_json::from_value::<PluginRuntimeSettings>(val).unwrap_or_default()
}

pub fn save_runtime_settings_at(
    app_dir: &Path,
    settings: &PluginRuntimeSettings,
) -> Result<(), String> {
    atomic_write_json(&settings_path_at(app_dir), settings)
}

pub fn load_runtime_settings() -> PluginRuntimeSettings {
    load_runtime_settings_at(&roaming_app_dir())
}

pub fn save_runtime_settings(settings: &PluginRuntimeSettings) -> Result<(), String> {
    save_runtime_settings_at(&roaming_app_dir(), settings)
}

pub fn load_runtime_state_at(app_dir: &Path) -> PluginRuntimeState {
    let path = state_path_at(app_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return PluginRuntimeState::default();
    };
    let Ok(val) = parse_jsonc_value(&raw) else {
        return PluginRuntimeState::default();
    };
    if val.get("enabledOverrides").is_some() {
        if let Ok(state) = serde_json::from_value::<PluginRuntimeState>(val.clone()) {
            return state;
        }
    }
    if let Some(obj) = val.as_object() {
        let mut overrides = BTreeMap::new();
        for (k, v) in obj {
            if let Some(flag) = v.as_bool() {
                overrides.insert(k.clone(), flag);
            }
        }
        return PluginRuntimeState {
            enabled_overrides: overrides,
        };
    }
    PluginRuntimeState::default()
}

fn save_runtime_state_at(app_dir: &Path, state: &PluginRuntimeState) -> Result<(), String> {
    atomic_write_json(&state_path_at(app_dir), state)
}

pub fn set_plugin_enabled_at(
    app_dir: &Path,
    dir_id: &str,
    enabled: bool,
) -> Result<(), String> {
    let trimmed = dir_id.trim();
    if !is_safe_single_segment(trimmed) {
        return Err(format!("Invalid plugin ID: '{dir_id}'"));
    }
    let mut state = load_runtime_state_at(app_dir);
    state
        .enabled_overrides
        .insert(trimmed.to_string(), enabled);
    save_runtime_state_at(app_dir, &state)
}

pub fn set_plugin_enabled(dir_id: &str, enabled: bool) -> Result<(), String> {
    set_plugin_enabled_at(&roaming_app_dir(), dir_id, enabled)
}

fn normalize_plugin_key(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

#[derive(Default)]
struct WorkspaceInheritance {
    allow_inherited: bool,
    include_only: Option<HashSet<String>>,
    exclude: HashSet<String>,
}

impl WorkspaceInheritance {
    fn allows(&self, dir_id: &str, name: &str) -> bool {
        if !self.allow_inherited {
            return false;
        }
        let d_key = normalize_plugin_key(dir_id);
        let n_key = normalize_plugin_key(name);
        if let Some(ref only) = self.include_only {
            if !only.contains(&d_key) && !only.contains(&n_key) {
                return false;
            }
        }
        if self.exclude.contains(&d_key) || self.exclude.contains(&n_key) {
            return false;
        }
        true
    }
}

struct WorkspacePluginEntry {
    path: String,
    disabled_override: Option<bool>,
}

struct WorkspacePluginsConfig {
    entries: Vec<WorkspacePluginEntry>,
    inheritance: WorkspaceInheritance,
}

impl Default for WorkspacePluginsConfig {
    fn default() -> Self {
        Self {
            entries: Vec::new(),
            inheritance: WorkspaceInheritance {
                allow_inherited: true,
                include_only: None,
                exclude: HashSet::new(),
            },
        }
    }
}

fn extract_entry_from_value(val: &Value) -> Option<WorkspacePluginEntry> {
    match val {
        Value::String(path) => {
            let trimmed = path.trim();
            (!trimmed.is_empty()).then(|| WorkspacePluginEntry {
                path: trimmed.to_string(),
                disabled_override: None,
            })
        }
        Value::Object(obj) => {
            let path = obj
                .get("path")
                .or_else(|| obj.get("dir"))
                .and_then(Value::as_str)
                .or_else(|| {
                    obj.get("source").and_then(|s| match s {
                        Value::String(p) => Some(p.as_str()),
                        Value::Object(so) => so.get("path").and_then(Value::as_str),
                        _ => None,
                    })
                })?
                .trim()
                .to_string();
            if path.is_empty() {
                return None;
            }
            let disabled_override = if let Some(disabled) = obj.get("disabled").and_then(Value::as_bool) {
                Some(disabled)
            } else {
                obj.get("enabled")
                    .and_then(Value::as_bool)
                    .map(|enabled| !enabled)
            };
            Some(WorkspacePluginEntry {
                path,
                disabled_override,
            })
        }
        _ => None,
    }
}

fn extract_key_set(val: Option<&Value>) -> Option<HashSet<String>> {
    let arr = val?.as_array()?;
    let mut set = HashSet::new();
    for item in arr {
        if let Some(s) = item.as_str() {
            let key = normalize_plugin_key(s);
            if !key.is_empty() {
                set.insert(key);
            }
        }
    }
    Some(set)
}

fn load_workspace_plugins_config(workspace_dir: &Path) -> WorkspacePluginsConfig {
    let config_path = workspace_dir.join(".agents").join("plugins.json");
    let Ok(raw) = fs::read_to_string(&config_path) else {
        return WorkspacePluginsConfig::default();
    };
    let Ok(val) = parse_jsonc_value(&raw) else {
        return WorkspacePluginsConfig::default();
    };

    let mut cfg = WorkspacePluginsConfig::default();

    match val.get("entries") {
        Some(Value::Array(items)) => {
            for item in items {
                if let Some(entry) = extract_entry_from_value(item) {
                    cfg.entries.push(entry);
                }
            }
        }
        Some(Value::Object(map)) => {
            for (_, item) in map {
                if let Some(entry) = extract_entry_from_value(item) {
                    cfg.entries.push(entry);
                }
            }
        }
        _ => {}
    }

    match val.get("inherits") {
        Some(Value::Bool(flag)) => {
            cfg.inheritance.allow_inherited = *flag;
        }
        Some(Value::Object(obj)) => {
            cfg.inheritance.include_only = extract_key_set(
                obj.get("include_only")
                    .or_else(|| obj.get("includeOnly")),
            );
            if let Some(excl) = extract_key_set(obj.get("exclude")) {
                cfg.inheritance.exclude = excl;
            }
        }
        _ => {}
    }

    if cfg.inheritance.include_only.is_none() {
        cfg.inheritance.include_only = extract_key_set(
            val.get("include_only")
                .or_else(|| val.get("includeOnly")),
        );
    }
    if let Some(excl) = extract_key_set(val.get("exclude")) {
        cfg.inheritance.exclude.extend(excl);
    }

    cfg
}

fn apply_state_override(plugin: &mut DiscoveredPlugin, state: &PluginRuntimeState) {
    if let Some(&override_val) = state.enabled_overrides.get(&plugin.dir_id).or_else(|| {
        state
            .enabled_overrides
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(&plugin.dir_id))
            .map(|(_, v)| v)
    }) {
        plugin.enabled = override_val;
    } else {
        plugin.enabled = !plugin.manifest_disabled;
    }
}

fn try_register_plugin(
    mut plugin: DiscoveredPlugin,
    state: &PluginRuntimeState,
    inheritance: Option<&WorkspaceInheritance>,
    seen_dir_ids: &mut HashSet<String>,
    seen_names: &mut HashSet<String>,
    out: &mut Vec<DiscoveredPlugin>,
) {
    if let Some(filter) = inheritance {
        if !filter.allows(&plugin.dir_id, &plugin.name) {
            return;
        }
    }
    let dir_key = normalize_plugin_key(&plugin.dir_id);
    let name_key = normalize_plugin_key(&plugin.name);
    if dir_key.is_empty() || seen_dir_ids.contains(&dir_key) || seen_names.contains(&name_key) {
        return;
    }

    apply_state_override(&mut plugin, state);
    seen_dir_ids.insert(dir_key);
    if !name_key.is_empty() {
        seen_names.insert(name_key);
    }
    out.push(plugin);
}

fn scan_plugins_parent_dir(
    parent_dir: &Path,
    data_root: &Path,
    source: PluginSourceKind,
    state: &PluginRuntimeState,
    inheritance: Option<&WorkspaceInheritance>,
    seen_dir_ids: &mut HashSet<String>,
    seen_names: &mut HashSet<String>,
    out: &mut Vec<DiscoveredPlugin>,
) {
    if !parent_dir.is_dir() {
        return;
    }
    let Ok(entries) = fs::read_dir(parent_dir) else {
        return;
    };
    let mut subdirs: Vec<(String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let name = entry.file_name().to_str()?.to_string();
            if name.starts_with('.') || !path.is_dir() {
                return None;
            }
            Some((name, path))
        })
        .collect();
    subdirs.sort_by(|a, b| {
        a.0.to_ascii_lowercase()
            .cmp(&b.0.to_ascii_lowercase())
            .then_with(|| a.0.cmp(&b.0))
    });

    for (dir_id, plugin_dir) in subdirs {
        if find_manifest_file(&plugin_dir).is_none() {
            continue;
        }
        let stored_cfg = load_plugin_config_values(&data_root.join(&dir_id));
        if let Ok(plugin) = parse_plugin_bundle_with_config(&plugin_dir, data_root, source, &stored_cfg) {
            try_register_plugin(
                plugin,
                state,
                inheritance,
                seen_dir_ids,
                seen_names,
                out,
            );
        }
    }
}

fn expand_home_prefix(raw: &str, home_dir: Option<&Path>) -> PathBuf {
    let trimmed = raw.trim();
    if let Some(home) = home_dir {
        if trimmed == "~" {
            return home.to_path_buf();
        }
        if let Some(rest) = trimmed.strip_prefix("~/").or_else(|| trimmed.strip_prefix("~\\")) {
            return home.join(rest);
        }
    }
    PathBuf::from(trimmed)
}

pub fn discover_plugins_at(
    app_dir: &Path,
    home_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    settings: &PluginRuntimeSettings,
) -> Vec<DiscoveredPlugin> {
    let data_root = plugin_data_root_at(app_dir);
    let state = load_runtime_state_at(app_dir);
    let mut out = Vec::new();
    let mut seen_dir_ids = HashSet::new();
    let mut seen_names = HashSet::new();

    // 1) Active workspace `.agents/plugins.json` + `.agents/plugins/`.
    let inheritance = if let Some(ws) = workspace_dir.filter(|p| p.is_dir()) {
        let ws_cfg = load_workspace_plugins_config(ws);
        if let Ok(canonical_ws) = fs::canonicalize(ws) {
            let agents_dir = ws.join(".agents");
            for entry in &ws_cfg.entries {
                let resolved = validate_relative_path_inside_root(ws, &canonical_ws, &entry.path)
                    .or_else(|| {
                        validate_relative_path_inside_root(
                            &agents_dir,
                            &canonical_ws,
                            &entry.path,
                        )
                    });
                let Some((bundle_dir, _)) = resolved else {
                    continue;
                };
                if !bundle_dir.is_dir() || find_manifest_file(&bundle_dir).is_none() {
                    continue;
                }
                if let Ok(mut plugin) =
                    parse_plugin_bundle(&bundle_dir, &data_root, PluginSourceKind::Workspace)
                {
                    if let Some(disabled) = entry.disabled_override {
                        plugin.manifest_disabled = disabled;
                    }
                    try_register_plugin(
                        plugin,
                        &state,
                        None,
                        &mut seen_dir_ids,
                        &mut seen_names,
                        &mut out,
                    );
                }
            }
        }

        scan_plugins_parent_dir(
            &ws.join(".agents").join("plugins"),
            &data_root,
            PluginSourceKind::Workspace,
            &state,
            None,
            &mut seen_dir_ids,
            &mut seen_names,
            &mut out,
        );

        ws_cfg.inheritance
    } else {
        WorkspaceInheritance {
            allow_inherited: true,
            include_only: None,
            exclude: HashSet::new(),
        }
    };

    if !inheritance.allow_inherited {
        return out;
    }

    // 2) Configured `settings.extra_plugin_dirs`.
    for raw_dir in &settings.extra_plugin_dirs {
        let trimmed = raw_dir.trim();
        if trimmed.is_empty() {
            continue;
        }
        let extra_path = expand_home_prefix(trimmed, home_dir);
        if !extra_path.is_dir() {
            continue;
        }
        if find_manifest_file(&extra_path).is_some() {
            if let Ok(plugin) =
                parse_plugin_bundle(&extra_path, &data_root, PluginSourceKind::SharedSystem)
            {
                try_register_plugin(
                    plugin,
                    &state,
                    Some(&inheritance),
                    &mut seen_dir_ids,
                    &mut seen_names,
                    &mut out,
                );
            }
        } else {
            scan_plugins_parent_dir(
                &extra_path,
                &data_root,
                PluginSourceKind::SharedSystem,
                &state,
                Some(&inheritance),
                &mut seen_dir_ids,
                &mut seen_names,
                &mut out,
            );
        }
    }

    // 3) Kite global plugins (`roaming_app_dir().join("plugins")` + `home/.kite/plugins`).
    scan_plugins_parent_dir(
        &global_plugins_dir_at(app_dir),
        &data_root,
        PluginSourceKind::GlobalKite,
        &state,
        Some(&inheritance),
        &mut seen_dir_ids,
        &mut seen_names,
        &mut out,
    );
    if let Some(home) = home_dir {
        scan_plugins_parent_dir(
            &home.join(".kite").join("plugins"),
            &data_root,
            PluginSourceKind::GlobalKite,
            &state,
            Some(&inheritance),
            &mut seen_dir_ids,
            &mut seen_names,
            &mut out,
        );
    }

    // 4) Shared system roots when enabled.
    if settings.enable_shared_system_roots {
        if let Some(home) = home_dir {
            for shared_root in [
                home.join(".gemini").join("config").join("plugins"),
                home.join(".agents").join("plugins"),
            ] {
                scan_plugins_parent_dir(
                    &shared_root,
                    &data_root,
                    PluginSourceKind::SharedSystem,
                    &state,
                    Some(&inheritance),
                    &mut seen_dir_ids,
                    &mut seen_names,
                    &mut out,
                );
            }

            let agy_builtin_swarm = home
                .join(".gemini")
                .join("antigravity-cli")
                .join("builtin")
                .join("plugins")
                .join("swarm");
            if agy_builtin_swarm.join("plugin.json").is_file() {
                let stored_cfg = load_plugin_config_values(&data_root.join("swarm"));
                if let Ok(plugin) = parse_plugin_bundle_with_dir_id_and_config(
                    &agy_builtin_swarm,
                    "swarm",
                    &data_root,
                    PluginSourceKind::SharedSystem,
                    &stored_cfg,
                ) {
                    try_register_plugin(
                        plugin,
                        &state,
                        Some(&inheritance),
                        &mut seen_dir_ids,
                        &mut seen_names,
                        &mut out,
                    );
                }
            }
        }
    }

    out
}

pub fn discover_plugins(workspace_dir: Option<&Path>) -> Vec<DiscoveredPlugin> {
    let app_dir = roaming_app_dir();
    let home_dir = resolve_home_dir();
    let settings = load_runtime_settings_at(&app_dir);
    discover_plugins_at(&app_dir, home_dir.as_deref(), workspace_dir, &settings)
}

fn sanitize_plugin_dir_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' {
            out.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 80 {
            break;
        }
    }
    while out.ends_with('-') || out.ends_with('_') {
        out.pop();
    }
    out
}

fn copy_dir_safe(
    src_dir: &Path,
    canonical_src_root: &Path,
    dst_dir: &Path,
) -> Result<(), String> {
    fs::create_dir_all(dst_dir)
        .map_err(|err| format!("Failed to create directory {}: {err}", dst_dir.display()))?;
    let entries = fs::read_dir(src_dir)
        .map_err(|err| format!("Failed to read directory {}: {err}", src_dir.display()))?;

    for entry_res in entries {
        let entry = entry_res
            .map_err(|err| format!("Failed reading entry in {}: {err}", src_dir.display()))?;
        let fname = entry.file_name();
        if fname.to_str() == Some(".git") {
            continue;
        }
        let src_path = entry.path();
        let meta = fs::symlink_metadata(&src_path)
            .map_err(|err| format!("Could not inspect {}: {err}", src_path.display()))?;
        let canon = fs::canonicalize(&src_path)
            .map_err(|err| format!("Could not resolve {}: {err}", src_path.display()))?;
        if !canon.starts_with(canonical_src_root) {
            return Err(format!(
                "Refusing plugin asset that escapes source directory: {}",
                src_path.display()
            ));
        }
        if meta.file_type().is_symlink() && !canon.starts_with(canonical_src_root) {
            return Err(format!(
                "Refusing unsafe symlink in plugin bundle: {}",
                src_path.display()
            ));
        }

        let dst_path = dst_dir.join(fname);
        if canon.is_dir() {
            copy_dir_safe(&canon, canonical_src_root, &dst_path)?;
        } else if canon.is_file() {
            fs::copy(&canon, &dst_path).map_err(|err| {
                format!(
                    "Failed copying {} to {}: {err}",
                    canon.display(),
                    dst_path.display()
                )
            })?;
        }
    }
    Ok(())
}

fn normalize_staged_hooks(staging_dir: &Path, format: PluginManifestFormat) -> Result<(), String> {
    if !matches!(
        format,
        PluginManifestFormat::Claude | PluginManifestFormat::GeminiExtension
    ) {
        return Ok(());
    }
    let root_hooks = staging_dir.join("hooks.json");
    let nested_hooks = staging_dir.join("hooks").join("hooks.json");
    if !root_hooks.exists() && nested_hooks.is_file() {
        fs::copy(&nested_hooks, &root_hooks).map_err(|err| {
            format!(
                "Failed normalizing hooks.json into {}: {err}",
                root_hooks.display()
            )
        })?;
    }
    Ok(())
}

fn stage_plugin_folder_at(
    app_dir: &Path,
    source_dir: &Path,
    fallback_id: Option<&str>,
) -> Result<DiscoveredPlugin, String> {
    if !source_dir.is_dir() {
        return Err(format!(
            "Plugin source directory does not exist: {}",
            source_dir.display()
        ));
    }
    let canonical_src = fs::canonicalize(source_dir).map_err(|err| {
        format!(
            "Failed to resolve plugin source directory {}: {err}",
            source_dir.display()
        )
    })?;
    if find_manifest_file(&canonical_src).is_none() {
        return Err(format!(
            "No supported plugin manifest found in {}",
            source_dir.display()
        ));
    }

    let data_root = plugin_data_root_at(app_dir);
    let temp_probe_id = fallback_id
        .map(sanitize_plugin_dir_id)
        .filter(|s| is_safe_single_segment(s))
        .or_else(|| {
            source_dir
                .file_name()
                .and_then(|s| s.to_str())
                .map(sanitize_plugin_dir_id)
                .filter(|s| is_safe_single_segment(s))
        })
        .unwrap_or_else(|| "plugin".to_string());

    let probed = parse_plugin_bundle_with_dir_id(
        &canonical_src,
        &temp_probe_id,
        &data_root,
        PluginSourceKind::GlobalKite,
    )?;

    let dir_id = [
        sanitize_plugin_dir_id(&probed.name),
        temp_probe_id,
    ]
    .into_iter()
    .find(|candidate| is_safe_single_segment(candidate))
    .ok_or_else(|| "Could not determine a valid plugin directory ID.".to_string())?;

    let plugins_root = global_plugins_dir_at(app_dir);
    fs::create_dir_all(&plugins_root).map_err(|err| {
        format!(
            "Failed to create Kite plugins directory {}: {err}",
            plugins_root.display()
        )
    })?;
    let canonical_plugins_root = fs::canonicalize(&plugins_root).map_err(|err| {
        format!(
            "Failed to resolve plugins directory {}: {err}",
            plugins_root.display()
        )
    })?;

    let staging_dir = plugins_root.join(format!(".staging-{}", Uuid::new_v4().simple()));
    let copy_res = (|| -> Result<(), String> {
        copy_dir_safe(&canonical_src, &canonical_src, &staging_dir)?;
        normalize_staged_hooks(&staging_dir, probed.format)?;
        parse_plugin_bundle_with_dir_id(
            &staging_dir,
            &dir_id,
            &data_root,
            PluginSourceKind::GlobalKite,
        )?;
        Ok(())
    })();
    if let Err(err) = copy_res {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(err);
    }

    let target_dir = plugins_root.join(&dir_id);
    if target_dir.parent().and_then(|p| fs::canonicalize(p).ok()).as_ref()
        != Some(&canonical_plugins_root)
    {
        let _ = fs::remove_dir_all(&staging_dir);
        return Err(format!("Refusing unsafe install target: {dir_id}"));
    }

    let backup_dir = plugins_root.join(format!(".backup-{}", Uuid::new_v4().simple()));
    let had_existing = target_dir.exists();
    if had_existing {
        fs::rename(&target_dir, &backup_dir).map_err(|err| {
            let _ = fs::remove_dir_all(&staging_dir);
            format!(
                "Failed replacing existing plugin at {}: {err}",
                target_dir.display()
            )
        })?;
    }

    if let Err(err) = fs::rename(&staging_dir, &target_dir) {
        let _ = fs::remove_dir_all(&staging_dir);
        if had_existing {
            let _ = fs::rename(&backup_dir, &target_dir);
        }
        return Err(format!(
            "Failed finalizing plugin installation at {}: {err}",
            target_dir.display()
        ));
    }

    if had_existing {
        let _ = fs::remove_dir_all(&backup_dir);
    }

    let state = load_runtime_state_at(app_dir);
    let mut installed = parse_plugin_bundle_with_dir_id(
        &target_dir,
        &dir_id,
        &data_root,
        PluginSourceKind::GlobalKite,
    )?;
    apply_state_override(&mut installed, &state);
    Ok(installed)
}

pub fn install_from_folder_at(
    app_dir: &Path,
    source_dir: &Path,
) -> Result<DiscoveredPlugin, String> {
    let fallback = source_dir.file_name().and_then(|s| s.to_str());
    stage_plugin_folder_at(app_dir, source_dir, fallback)
}

pub fn install_from_folder(source_dir: &Path) -> Result<DiscoveredPlugin, String> {
    install_from_folder_at(&roaming_app_dir(), source_dir)
}

fn has_parent_traversal(raw: &str) -> bool {
    raw.replace('\\', "/")
        .split('/')
        .any(|seg| seg == "..")
}

fn validate_git_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Git repository URL is required.".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Git repository URL cannot start with '-'.".to_string());
    }
    if trimmed.contains(['\0', '\r', '\n']) {
        return Err("Git repository URL contains invalid control characters.".to_string());
    }
    if has_parent_traversal(trimmed) {
        return Err("Git repository URL cannot contain parent traversal ('..').".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_git_ref(raw: Option<&str>) -> Result<Option<String>, String> {
    let Some(r) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if r.starts_with('-') {
        return Err("Git ref cannot start with '-'.".to_string());
    }
    if r.contains(['\0', '\r', '\n', '\\'])
        || r.chars().any(char::is_whitespace)
        || has_parent_traversal(r)
    {
        return Err(format!("Invalid Git ref: '{r}'"));
    }
    Ok(Some(r.to_string()))
}

fn validate_relative_subdir(raw: Option<&str>) -> Result<Option<PathBuf>, String> {
    let Some(sub) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    if sub.starts_with('-')
        || sub.starts_with('/')
        || sub.starts_with('\\')
        || sub.contains(['\0', '\r', '\n', ':'])
    {
        return Err(format!("Invalid plugin subdir: '{sub}'"));
    }
    let normalized = sub.replace('\\', "/");
    let mut rel = PathBuf::new();
    for seg in normalized.split('/') {
        if seg.is_empty() || seg == "." {
            continue;
        }
        if seg == ".." {
            return Err("Plugin subdir cannot traverse parent directories ('..').".to_string());
        }
        rel.push(seg);
    }
    if rel.as_os_str().is_empty() {
        return Ok(None);
    }
    if rel.is_absolute()
        || rel
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("Invalid relative plugin subdir: '{sub}'"));
    }
    Ok(Some(rel))
}

fn infer_repo_fallback_id(repo_url: &str, subdir: Option<&Path>) -> Option<String> {
    if let Some(sub) = subdir {
        if let Some(name) = sub.file_name().and_then(|s| s.to_str()) {
            return Some(name.to_string());
        }
    }
    let cleaned = repo_url.trim_end_matches(['/', '\\']);
    let tail = cleaned
        .rsplit(['/', '\\', ':'])
        .next()
        .map(|s| s.strip_suffix(".git").unwrap_or(s))?;
    (!tail.is_empty()).then(|| tail.to_string())
}

fn resolve_git_bin() -> PathBuf {
    if let Some(found) = crate::chat::utils::find_in_path("git") {
        return found;
    }
    #[cfg(windows)]
    {
        let candidates = [
            crate::chat::utils::user_local_appdata_dir()
                .join("Programs")
                .join("Git")
                .join("cmd")
                .join("git.exe"),
            PathBuf::from(r"C:\Program Files\Git\cmd\git.exe"),
            PathBuf::from(r"C:\Program Files (x86)\Git\cmd\git.exe"),
        ];
        for candidate in candidates {
            if candidate.is_file() {
                return candidate;
            }
        }
    }
    PathBuf::from("git")
}

pub fn install_from_git_at(
    app_dir: &Path,
    repo_url: &str,
    git_ref: Option<&str>,
    subdir: Option<&str>,
) -> Result<DiscoveredPlugin, String> {
    let url = validate_git_url(repo_url)?;
    let validated_ref = validate_git_ref(git_ref)?;
    let validated_subdir = validate_relative_subdir(subdir)?;

    let temp_clone = TempDirGuard::create("git")?;
    let clone_dest = temp_clone.path.join("repo");
    let clone_dest_str = clone_dest.to_string_lossy().into_owned();

    let mut args: Vec<&str> = vec!["clone", "--depth", "1"];
    if let Some(ref r) = validated_ref {
        args.push("--branch");
        args.push(r.as_str());
    }
    args.push("--");
    args.push(url.as_str());
    args.push(clone_dest_str.as_str());

    let git_bin = resolve_git_bin();
    let output = hidden_exec::run(
        &git_bin,
        &args,
        Duration::from_secs(GIT_CLONE_TIMEOUT_SECS),
    )
    .map_err(|err| format!("Failed to launch git clone: {err}"))?;

    if output.timed_out {
        return Err("Git clone timed out while fetching plugin repository.".to_string());
    }
    if !output.success() {
        let stderr = output.stderr_lossy();
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("Git clone failed with exit code {:?}", output.code)
        } else {
            format!("Git clone failed: {detail}")
        });
    }

    let canonical_clone = fs::canonicalize(&clone_dest)
        .map_err(|err| format!("Failed to inspect cloned repository: {err}"))?;

    let plugin_source = if let Some(ref rel_sub) = validated_subdir {
        let joined = clone_dest.join(rel_sub);
        let canon_sub = fs::canonicalize(&joined).map_err(|_| {
            format!(
                "Requested subdir '{}' does not exist in cloned repository.",
                rel_sub.display()
            )
        })?;
        if !canon_sub.starts_with(&canonical_clone) || !canon_sub.is_dir() {
            return Err("Requested subdir escapes cloned repository or is not a directory.".to_string());
        }
        canon_sub
    } else {
        canonical_clone
    };

    let fallback = infer_repo_fallback_id(&url, validated_subdir.as_deref());
    stage_plugin_folder_at(app_dir, &plugin_source, fallback.as_deref())
}

pub fn install_from_git(
    repo_url: &str,
    git_ref: Option<&str>,
    subdir: Option<&str>,
) -> Result<DiscoveredPlugin, String> {
    install_from_git_at(&roaming_app_dir(), repo_url, git_ref, subdir)
}

fn is_safe_archive_entry_name(name: &str) -> bool {
    if name.is_empty() || name.contains('\0') {
        return false;
    }
    if name.starts_with('/') || name.starts_with('\\') {
        return false;
    }
    let bytes = name.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' && bytes[0].is_ascii_alphabetic() {
        return false;
    }
    !has_parent_traversal(name)
}

fn validate_zip_entries(archive_path: &Path) -> Result<(), String> {
    let meta = fs::metadata(archive_path)
        .map_err(|err| format!("Could not read archive metadata: {err}"))?;
    if !meta.is_file() {
        return Err(format!("Archive is not a file: {}", archive_path.display()));
    }
    if meta.len() > MAX_ARCHIVE_BYTES {
        return Err("Archive exceeds maximum allowed size (256 MiB).".to_string());
    }

    let bytes = fs::read(archive_path)
        .map_err(|err| format!("Failed to read archive {}: {err}", archive_path.display()))?;
    if bytes.len() < 22 {
        return Err("Invalid .zip archive: file is too small.".to_string());
    }

    let min_offset = bytes.len().saturating_sub(22 + 65535);
    let mut eocd_pos = None;
    let mut pos = bytes.len() - 22;
    loop {
        if bytes[pos..pos + 4] == [0x50, 0x4b, 0x05, 0x06] {
            let comment_len = u16::from_le_bytes([bytes[pos + 20], bytes[pos + 21]]) as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
        if pos == min_offset {
            break;
        }
        pos -= 1;
    }

    let eocd = eocd_pos.ok_or_else(|| "Invalid .zip archive: missing central directory.".to_string())?;
    let total_entries = u16::from_le_bytes([bytes[eocd + 10], bytes[eocd + 11]]);
    let cd_size = u32::from_le_bytes([
        bytes[eocd + 12],
        bytes[eocd + 13],
        bytes[eocd + 14],
        bytes[eocd + 15],
    ]);
    let cd_offset = u32::from_le_bytes([
        bytes[eocd + 16],
        bytes[eocd + 17],
        bytes[eocd + 18],
        bytes[eocd + 19],
    ]);

    if total_entries == u16::MAX || cd_size == u32::MAX || cd_offset == u32::MAX {
        return Ok(());
    }

    let mut cursor = cd_offset as usize;
    let cd_end = cursor.saturating_add(cd_size as usize);
    if cd_end > eocd {
        return Err("Invalid .zip archive: central directory out of bounds.".to_string());
    }

    for _ in 0..total_entries {
        if cursor + 46 > cd_end || bytes[cursor..cursor + 4] != [0x50, 0x4b, 0x01, 0x02] {
            return Err("Invalid .zip archive: malformed central directory entry.".to_string());
        }
        let version_made_by = u16::from_le_bytes([bytes[cursor + 4], bytes[cursor + 5]]);
        let fname_len = u16::from_le_bytes([bytes[cursor + 28], bytes[cursor + 29]]) as usize;
        let extra_len = u16::from_le_bytes([bytes[cursor + 30], bytes[cursor + 31]]) as usize;
        let comment_len = u16::from_le_bytes([bytes[cursor + 32], bytes[cursor + 33]]) as usize;
        let external_attr = u32::from_le_bytes([
            bytes[cursor + 38],
            bytes[cursor + 39],
            bytes[cursor + 40],
            bytes[cursor + 41],
        ]);

        let name_start = cursor + 46;
        let name_end = name_start + fname_len;
        let next_cursor = name_end + extra_len + comment_len;
        if next_cursor > cd_end {
            return Err("Invalid .zip archive: entry metadata out of bounds.".to_string());
        }

        // Reject Unix symlink entries (`S_IFLNK = 0o120000`).
        if (version_made_by >> 8) == 3 && ((external_attr >> 16) & 0o170000) == 0o120000 {
            return Err("Refusing archive containing symbolic link entries.".to_string());
        }

        let entry_name = std::str::from_utf8(&bytes[name_start..name_end])
            .map_err(|_| "Invalid .zip archive: non-UTF-8 entry name.".to_string())?;
        if !is_safe_archive_entry_name(entry_name) {
            return Err(format!(
                "Refusing archive entry with unsafe path traversal or absolute path: '{entry_name}'"
            ));
        }

        cursor = next_cursor;
    }

    Ok(())
}

fn verify_extracted_tree_safe(dir: &Path, canonical_root: &Path) -> Result<(), String> {
    let entries = fs::read_dir(dir)
        .map_err(|err| format!("Failed inspecting extracted directory {}: {err}", dir.display()))?;
    for entry_res in entries {
        let entry = entry_res
            .map_err(|err| format!("Failed reading extracted entry: {err}"))?;
        let path = entry.path();
        let meta = fs::symlink_metadata(&path)
            .map_err(|err| format!("Failed inspecting extracted path {}: {err}", path.display()))?;
        if meta.file_type().is_symlink() {
            return Err(format!(
                "Refusing extracted symbolic link in archive: {}",
                path.display()
            ));
        }
        let canon = fs::canonicalize(&path)
            .map_err(|err| format!("Failed canonicalizing extracted path {}: {err}", path.display()))?;
        if !canon.starts_with(canonical_root) {
            return Err(format!(
                "Extracted archive path escapes staging directory: {}",
                path.display()
            ));
        }
        if canon.is_dir() {
            verify_extracted_tree_safe(&canon, canonical_root)?;
        }
    }
    Ok(())
}

fn find_extracted_bundle_root(extract_dir: &Path) -> Result<(PathBuf, Option<String>), String> {
    if find_manifest_file(extract_dir).is_some() {
        return Ok((extract_dir.to_path_buf(), None));
    }

    let entries = fs::read_dir(extract_dir)
        .map_err(|err| format!("Failed reading extracted archive: {err}"))?;
    let mut subdirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = entry.file_name().to_str().map(str::to_string) else {
            continue;
        };
        if name == "__MACOSX" || name.starts_with('.') {
            continue;
        }
        if path.is_dir() {
            subdirs.push((name, path));
        }
    }

    if subdirs.len() == 1 {
        let (wrapper_name, wrapper_path) = subdirs.remove(0);
        if find_manifest_file(&wrapper_path).is_some() {
            return Ok((wrapper_path, Some(wrapper_name)));
        }
    }

    Err("Archive does not contain a valid plugin manifest.".to_string())
}

pub fn install_from_archive_at(
    app_dir: &Path,
    archive_path: &Path,
) -> Result<DiscoveredPlugin, String> {
    let is_zip = archive_path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("zip"));
    if !is_zip {
        return Err("Only .zip plugin archives are supported.".to_string());
    }

    validate_zip_entries(archive_path)?;

    let temp_extract = TempDirGuard::create("zip")?;
    let extract_dir = temp_extract.path.join("extracted");
    fs::create_dir_all(&extract_dir)
        .map_err(|err| format!("Failed creating extract directory: {err}"))?;

    let archive_str = archive_path.to_string_lossy().into_owned();
    let extract_str = extract_dir.to_string_lossy().into_owned();
    if archive_str.contains('\0') || extract_str.contains('\0') {
        return Err("Archive path contains invalid null characters.".to_string());
    }

    #[cfg(windows)]
    let output = {
        let ps_src = archive_str.replace('\'', "''");
        let ps_dst = extract_str.replace('\'', "''");
        let ps_script = format!(
            "Expand-Archive -LiteralPath '{ps_src}' -DestinationPath '{ps_dst}' -Force"
        );
        hidden_exec::run(
            Path::new("powershell"),
            &["-NoProfile", "-NonInteractive", "-Command", &ps_script],
            Duration::from_secs(ARCHIVE_EXTRACT_TIMEOUT_SECS),
        )
        .map_err(|err| format!("Failed launching PowerShell Expand-Archive: {err}"))?
    };

    #[cfg(not(windows))]
    let output = {
        hidden_exec::run(
            Path::new("unzip"),
            &["-qq", "-o", archive_str.as_str(), "-d", extract_str.as_str()],
            Duration::from_secs(ARCHIVE_EXTRACT_TIMEOUT_SECS),
        )
        .map_err(|err| format!("Failed launching unzip: {err}"))?
    };

    if output.timed_out {
        return Err("Archive extraction timed out.".to_string());
    }
    if !output.success() {
        let stderr = output.stderr_lossy();
        let detail = stderr.trim();
        return Err(if detail.is_empty() {
            format!("Archive extraction failed with exit code {:?}", output.code)
        } else {
            format!("Archive extraction failed: {detail}")
        });
    }

    let canonical_extract = fs::canonicalize(&extract_dir)
        .map_err(|err| format!("Failed resolving extracted staging directory: {err}"))?;
    verify_extracted_tree_safe(&canonical_extract, &canonical_extract)?;

    let (bundle_root, wrapper_name) = find_extracted_bundle_root(&canonical_extract)?;
    let fallback = wrapper_name.or_else(|| {
        archive_path
            .file_stem()
            .and_then(|s| s.to_str())
            .map(str::to_string)
    });
    stage_plugin_folder_at(app_dir, &bundle_root, fallback.as_deref())
}

pub fn install_from_archive(archive_path: &Path) -> Result<DiscoveredPlugin, String> {
    install_from_archive_at(&roaming_app_dir(), archive_path)
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomMcpInstallSpec {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub display_name: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub transport: Option<String>,
    #[serde(default)]
    pub command: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default)]
    pub url: Option<String>,
    #[serde(default)]
    pub headers: BTreeMap<String, String>,
    #[serde(default)]
    pub raw_json: Option<String>,
}

fn is_sensitive_config_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    [
        "TOKEN",
        "SECRET",
        "KEY",
        "PASSWORD",
        "PASSWD",
        "AUTH",
        "BEARER",
        "COOKIE",
        "CREDENTIAL",
        "DSN",
    ]
    .iter()
    .any(|needle| upper.contains(needle))
}

fn sanitize_config_key_token(prefix: &str, raw: &str) -> String {
    let mut token = String::new();
    let mut prev_underscore = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            token.push(ch.to_ascii_uppercase());
            prev_underscore = false;
        } else if !prev_underscore && !token.is_empty() {
            token.push('_');
            prev_underscore = true;
        }
    }
    while token.ends_with('_') {
        token.pop();
    }
    if token.is_empty() {
        token.push_str("VALUE");
    }
    if prefix.is_empty() {
        token
    } else {
        format!("{prefix}_{token}")
    }
}

fn validate_custom_http_url(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Remote MCP server URL is required.".to_string());
    }
    if trimmed.contains(['\0', '\r', '\n']) || trimmed.chars().any(char::is_whitespace) {
        return Err("Remote MCP server URL contains invalid whitespace or control characters.".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let rest = if let Some(r) = lower.strip_prefix("https://") {
        r
    } else if let Some(r) = lower.strip_prefix("http://") {
        r
    } else {
        return Err("Remote MCP server URL must start with http:// or https://.".to_string());
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or("").trim();
    if host.is_empty() || host.starts_with(':') {
        return Err("Remote MCP server URL must include a valid host.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_custom_stdio_command(command: &str, args: &[String]) -> Result<(String, Vec<String>), String> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return Err("Stdio MCP command is required (for example: npx, uvx, node, python).".to_string());
    }
    if trimmed.contains(['\0', '\r', '\n']) {
        return Err("Stdio MCP command contains invalid control characters.".to_string());
    }
    let mut clean_args = Vec::with_capacity(args.len());
    for arg in args {
        if arg.contains(['\0', '\r', '\n']) {
            return Err("Stdio MCP argument contains invalid control characters.".to_string());
        }
        clean_args.push(arg.clone());
    }
    if crate::plugin_runtime::mcp_bridge::is_self_referential_command(trimmed, &clean_args) {
        return Err(
            "Refusing self-referential Kite MCP proxy command inside a custom MCP server."
                .to_string(),
        );
    }
    Ok((trimmed.to_string(), clean_args))
}

fn parse_scalar_string_map(
    map_val: Option<&Value>,
    field_label: &str,
) -> Result<BTreeMap<String, String>, String> {
    let Some(val) = map_val else {
        return Ok(BTreeMap::new());
    };
    let Some(obj) = val.as_object() else {
        return Err(format!("Expected JSON object for '{field_label}'."));
    };
    let mut out = BTreeMap::new();
    for (k, v) in obj {
        let key = k.trim();
        if key.is_empty() || key.contains(['\0', '\r', '\n', '=']) {
            return Err(format!("Invalid key '{k}' in '{field_label}'."));
        }
        let str_val = match v {
            Value::String(s) => s.clone(),
            Value::Number(n) => n.to_string(),
            Value::Bool(b) => b.to_string(),
            _ => {
                return Err(format!(
                    "Unsupported non-scalar value for '{key}' in '{field_label}'."
                ))
            }
        };
        if str_val.contains(['\0', '\r', '\n']) {
            return Err(format!("Invalid control characters in '{field_label}.{key}'."));
        }
        out.insert(key.to_string(), str_val);
    }
    Ok(out)
}

fn validate_key_value_map(
    map: &BTreeMap<String, String>,
    field_label: &str,
) -> Result<BTreeMap<String, String>, String> {
    let mut out = BTreeMap::new();
    for (k, v) in map {
        let key = k.trim();
        if key.is_empty() {
            continue;
        }
        if key.contains(['\0', '\r', '\n', '=']) {
            return Err(format!("Invalid key '{k}' in '{field_label}'."));
        }
        if v.contains(['\0', '\r', '\n']) {
            return Err(format!("Invalid control characters in '{field_label}.{key}'."));
        }
        out.insert(key.to_string(), v.clone());
    }
    Ok(out)
}

enum ParsedCustomServerEntry {
    Stdio {
        command: String,
        args: Vec<String>,
        env: BTreeMap<String, String>,
    },
    Http {
        url: String,
        headers: BTreeMap<String, String>,
    },
}

fn parse_single_custom_server_object(
    obj: &serde_json::Map<String, Value>,
) -> Result<ParsedCustomServerEntry, String> {
    let url = obj
        .get("url")
        .or_else(|| obj.get("serverUrl"))
        .or_else(|| obj.get("server_url"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());

    if let Some(raw_url) = url {
        let validated_url = validate_custom_http_url(raw_url)?;
        let headers = parse_scalar_string_map(obj.get("headers"), "headers")?;
        return Ok(ParsedCustomServerEntry::Http {
            url: validated_url,
            headers,
        });
    }

    if let Some(raw_cmd) = obj
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let args = obj
            .get("args")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();
        let (validated_cmd, validated_args) = validate_custom_stdio_command(raw_cmd, &args)?;
        let env = parse_scalar_string_map(obj.get("env"), "env")?;
        return Ok(ParsedCustomServerEntry::Stdio {
            command: validated_cmd,
            args: validated_args,
            env,
        });
    }

    Err("Each MCP server entry must specify either a 'command' (stdio) or a 'url' (HTTP).".to_string())
}

fn build_custom_mcp_entries(
    spec: &CustomMcpInstallSpec,
) -> Result<(String, Vec<(String, ParsedCustomServerEntry)>), String> {
    if let Some(raw_json) = spec
        .raw_json
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let val = parse_jsonc_value(raw_json)
            .map_err(|err| format!("Invalid MCP JSON snippet: {err}"))?;
        let obj = val
            .as_object()
            .ok_or_else(|| "MCP JSON snippet must be a JSON object.".to_string())?;

        // Case 1: { "mcpServers": { "server": { ... } } }
        let servers_map = obj
            .get("mcpServers")
            .or_else(|| obj.get("mcp_servers"))
            .and_then(Value::as_object);

        if let Some(map) = servers_map {
            if map.is_empty() {
                return Err("The 'mcpServers' object does not contain any servers.".to_string());
            }
            let mut entries = Vec::with_capacity(map.len());
            for (srv_name, srv_val) in map {
                let key = sanitize_plugin_dir_id(srv_name);
                if !is_safe_single_segment(&key) {
                    return Err(format!("Invalid MCP server key: '{srv_name}'"));
                }
                let srv_obj = srv_val.as_object().ok_or_else(|| {
                    format!("Server entry '{srv_name}' must be a JSON object.")
                })?;
                entries.push((key, parse_single_custom_server_object(srv_obj)?));
            }
            let fallback_id = entries[0].0.clone();
            let dir_id = spec
                .name
                .as_deref()
                .map(sanitize_plugin_dir_id)
                .filter(|s| is_safe_single_segment(s))
                .unwrap_or(fallback_id);
            return Ok((dir_id, entries));
        }

        // Case 2: Direct single server object { "command": ... } or { "url": ... }
        if obj.contains_key("command")
            || obj.contains_key("url")
            || obj.contains_key("serverUrl")
            || obj.contains_key("server_url")
        {
            let dir_id = spec
                .name
                .as_deref()
                .map(sanitize_plugin_dir_id)
                .filter(|s| is_safe_single_segment(s))
                .ok_or_else(|| "Provide a valid server name for this MCP snippet.".to_string())?;
            let parsed = parse_single_custom_server_object(obj)?;
            return Ok((dir_id.clone(), vec![(dir_id, parsed)]));
        }

        // Case 3: Bare map { "my-server": { "command": ... } }
        let mut entries = Vec::new();
        for (srv_name, srv_val) in obj {
            let Some(srv_obj) = srv_val.as_object() else {
                continue;
            };
            let key = sanitize_plugin_dir_id(srv_name);
            if !is_safe_single_segment(&key) {
                return Err(format!("Invalid MCP server key: '{srv_name}'"));
            }
            entries.push((key, parse_single_custom_server_object(srv_obj)?));
        }
        if entries.is_empty() {
            return Err(
                "Could not find any MCP server definitions. Paste a { \"mcpServers\": { ... } } object."
                    .to_string(),
            );
        }
        let fallback_id = entries[0].0.clone();
        let dir_id = spec
            .name
            .as_deref()
            .map(sanitize_plugin_dir_id)
            .filter(|s| is_safe_single_segment(s))
            .unwrap_or(fallback_id);
        return Ok((dir_id, entries));
    }

    let dir_id = spec
        .name
        .as_deref()
        .map(sanitize_plugin_dir_id)
        .filter(|s| is_safe_single_segment(s))
        .ok_or_else(|| "A valid MCP server name is required (letters, numbers, hyphens).".to_string())?;

    let explicit_transport = spec
        .transport
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase())
        .unwrap_or_default();

    let is_http = explicit_transport == "http"
        || (explicit_transport.is_empty()
            && spec.url.as_deref().map(str::trim).is_some_and(|s| !s.is_empty()));

    if is_http {
        let raw_url = spec.url.as_deref().unwrap_or_default();
        let validated_url = validate_custom_http_url(raw_url)?;
        let headers = validate_key_value_map(&spec.headers, "headers")?;
        return Ok((
            dir_id.clone(),
            vec![(
                dir_id,
                ParsedCustomServerEntry::Http {
                    url: validated_url,
                    headers,
                },
            )],
        ));
    }

    let raw_cmd = spec.command.as_deref().unwrap_or_default();
    let (validated_cmd, validated_args) = validate_custom_stdio_command(raw_cmd, &spec.args)?;
    let env = validate_key_value_map(&spec.env, "env")?;
    Ok((
        dir_id.clone(),
        vec![(
            dir_id,
            ParsedCustomServerEntry::Stdio {
                command: validated_cmd,
                args: validated_args,
                env,
            },
        )],
    ))
}

/// Materializes a validated custom MCP server (`stdio`, `http`, or pasted `mcpServers` JSON)
/// as a native Kite plugin bundle under `<app_dir>/plugins/<dir_id>`, storing secret env/headers
/// in `plugin_data/<dir_id>/.config.json` referenced via `${PLUGIN_CONFIG.*}`.
pub fn install_custom_mcp_at(
    app_dir: &Path,
    spec: &CustomMcpInstallSpec,
) -> Result<DiscoveredPlugin, String> {
    let (dir_id, server_entries) = build_custom_mcp_entries(spec)?;

    let mut mcp_servers_json = serde_json::Map::new();
    let mut config_schema_json = Vec::new();
    let mut stored_config_values = BTreeMap::new();
    let mut seen_cfg_keys = HashSet::new();
    let mut has_stdio = false;
    let mut has_http = false;
    let multi_server = server_entries.len() > 1;

    for (srv_key, entry) in &server_entries {
        let key_prefix = if multi_server {
            sanitize_config_key_token("", srv_key)
        } else {
            String::new()
        };
        match entry {
            ParsedCustomServerEntry::Stdio { command, args, env } => {
                has_stdio = true;
                let mut env_json = serde_json::Map::new();
                for (env_k, env_v) in env {
                    let trimmed_v = env_v.trim();
                    if !trimmed_v.is_empty() && !trimmed_v.contains("${PLUGIN_CONFIG.") {
                        let cfg_key = sanitize_config_key_token(&key_prefix, env_k);
                        if seen_cfg_keys.insert(cfg_key.clone()) {
                            config_schema_json.push(serde_json::json!({
                                "key": cfg_key,
                                "label": env_k,
                                "description": format!("Environment variable '{env_k}' passed to {srv_key}."),
                                "secret": is_sensitive_config_key(env_k),
                                "required": true
                            }));
                        }
                        stored_config_values.insert(cfg_key.clone(), env_v.clone());
                        env_json.insert(
                            env_k.clone(),
                            Value::String(format!("${{PLUGIN_CONFIG.{cfg_key}}}")),
                        );
                    } else {
                        env_json.insert(env_k.clone(), Value::String(env_v.clone()));
                    }
                }
                let mut srv_obj = serde_json::Map::new();
                srv_obj.insert("command".to_string(), Value::String(command.clone()));
                srv_obj.insert(
                    "args".to_string(),
                    Value::Array(args.iter().cloned().map(Value::String).collect()),
                );
                if !env_json.is_empty() {
                    srv_obj.insert("env".to_string(), Value::Object(env_json));
                }
                mcp_servers_json.insert(srv_key.clone(), Value::Object(srv_obj));
            }
            ParsedCustomServerEntry::Http { url, headers } => {
                has_http = true;
                let mut headers_json = serde_json::Map::new();
                for (hdr_k, hdr_v) in headers {
                    let trimmed_v = hdr_v.trim();
                    if !trimmed_v.is_empty() && !trimmed_v.contains("${PLUGIN_CONFIG.") {
                        let hdr_prefix = if key_prefix.is_empty() {
                            "HEADER".to_string()
                        } else {
                            format!("{key_prefix}_HEADER")
                        };
                        let cfg_key = sanitize_config_key_token(&hdr_prefix, hdr_k);
                        if seen_cfg_keys.insert(cfg_key.clone()) {
                            config_schema_json.push(serde_json::json!({
                                "key": cfg_key,
                                "label": format!("Header: {hdr_k}"),
                                "description": format!("HTTP header '{hdr_k}' sent to {srv_key}."),
                                "secret": is_sensitive_config_key(hdr_k) || hdr_k.eq_ignore_ascii_case("authorization"),
                                "required": true
                            }));
                        }
                        stored_config_values.insert(cfg_key.clone(), hdr_v.clone());
                        headers_json.insert(
                            hdr_k.clone(),
                            Value::String(format!("${{PLUGIN_CONFIG.{cfg_key}}}")),
                        );
                    } else {
                        headers_json.insert(hdr_k.clone(), Value::String(hdr_v.clone()));
                    }
                }
                let mut srv_obj = serde_json::Map::new();
                srv_obj.insert("url".to_string(), Value::String(url.clone()));
                if !headers_json.is_empty() {
                    srv_obj.insert("headers".to_string(), Value::Object(headers_json));
                }
                mcp_servers_json.insert(srv_key.clone(), Value::Object(srv_obj));
            }
        }
    }

    let transport_tag = match (has_http, has_stdio) {
        (true, true) => "mixed",
        (true, false) => "http",
        _ => "stdio",
    };

    let display_name = spec
        .display_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            dir_id
                .split(['-', '_'])
                .filter(|seg| !seg.is_empty())
                .map(|seg| {
                    let mut chars = seg.chars();
                    match chars.next() {
                        Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
                        None => String::new(),
                    }
                })
                .collect::<Vec<_>>()
                .join(" ")
        });

    let description = spec
        .description
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            format!(
                "Custom {} MCP server ({} endpoint{}).",
                transport_tag.to_uppercase(),
                server_entries.len(),
                if server_entries.len() == 1 { "" } else { "s" }
            )
        });

    let temp_bundle = TempDirGuard::create("custom-mcp")?;
    let manifest_json = serde_json::json!({
        "name": dir_id,
        "displayName": display_name,
        "description": description,
        "version": "1.0.0",
        "category": "custom",
        "author": "Custom MCP",
        "keywords": ["custom", "mcp", transport_tag],
        "configSchema": config_schema_json,
    });
    fs::write(
        temp_bundle.path.join("plugin.json"),
        serde_json::to_string_pretty(&manifest_json)
            .map_err(|err| format!("Failed serializing custom MCP manifest: {err}"))?,
    )
    .map_err(|err| format!("Failed writing custom MCP plugin.json: {err}"))?;

    let mcp_json = serde_json::json!({
        "mcpServers": Value::Object(mcp_servers_json)
    });
    fs::write(
        temp_bundle.path.join("mcp_config.json"),
        serde_json::to_string_pretty(&mcp_json)
            .map_err(|err| format!("Failed serializing custom MCP config: {err}"))?,
    )
    .map_err(|err| format!("Failed writing custom MCP mcp_config.json: {err}"))?;

    let data_root = plugin_data_root_at(app_dir);
    if !stored_config_values.is_empty() {
        save_plugin_config_values(&data_root.join(&dir_id), &stored_config_values, &[])?;
    }

    let staged = stage_plugin_folder_at(app_dir, &temp_bundle.path, Some(&dir_id))?;
    let stored_cfg = load_plugin_config_values(&data_root.join(&staged.dir_id));
    let state = load_runtime_state_at(app_dir);
    let mut refreshed = parse_plugin_bundle_with_dir_id_and_config(
        &staged.root_path,
        &staged.dir_id,
        &data_root,
        PluginSourceKind::GlobalKite,
        &stored_cfg,
    )?;
    apply_state_override(&mut refreshed, &state);
    Ok(refreshed)
}

pub fn install_custom_mcp(spec: &CustomMcpInstallSpec) -> Result<DiscoveredPlugin, String> {
    install_custom_mcp_at(&roaming_app_dir(), spec)
}

pub fn uninstall_plugin_at(
    app_dir: &Path,
    home_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    settings: &PluginRuntimeSettings,
    dir_id: &str,
) -> Result<(), String> {
    let trimmed = dir_id.trim();
    if !is_safe_single_segment(trimmed) {
        return Err(format!("Invalid plugin ID: '{dir_id}'"));
    }

    let plugins = discover_plugins_at(app_dir, home_dir, workspace_dir, settings);
    let target = plugins
        .iter()
        .find(|p| p.dir_id == trimmed)
        .or_else(|| plugins.iter().find(|p| p.dir_id.eq_ignore_ascii_case(trimmed)))
        .ok_or_else(|| format!("Plugin '{trimmed}' is not installed."))?;

    match target.source {
        PluginSourceKind::Workspace => {
            return Err(format!(
                "Plugin '{}' is defined by the active workspace and cannot be uninstalled.",
                target.dir_id
            ));
        }
        PluginSourceKind::SharedSystem => {
            return Err(format!(
                "Plugin '{}' lives in a read-only shared or external directory and cannot be uninstalled.",
                target.dir_id
            ));
        }
        PluginSourceKind::GlobalKite => {}
    }

    let canonical_target = fs::canonicalize(&target.root_path).map_err(|err| {
        format!(
            "Could not resolve plugin directory {}: {err}",
            target.root_path.display()
        )
    })?;

    let mut allowed_roots = vec![global_plugins_dir_at(app_dir)];
    if let Some(home) = home_dir {
        allowed_roots.push(home.join(".kite").join("plugins"));
    }
    let inside_managed_root = allowed_roots.iter().any(|root| {
        fs::canonicalize(root)
            .map(|canon_root| {
                canonical_target != canon_root && canonical_target.starts_with(&canon_root)
            })
            .unwrap_or(false)
    });
    if !inside_managed_root {
        return Err(format!(
            "Refusing to delete plugin outside Kite managed plugin directories: {}",
            target.root_path.display()
        ));
    }

    fs::remove_dir_all(&target.root_path).map_err(|err| {
        format!(
            "Failed removing plugin directory {}: {err}",
            target.root_path.display()
        )
    })?;

    let mut state = load_runtime_state_at(app_dir);
    if state.enabled_overrides.remove(&target.dir_id).is_some() {
        let _ = save_runtime_state_at(app_dir, &state);
    }
    Ok(())
}

pub fn uninstall_plugin(dir_id: &str, workspace_dir: Option<&Path>) -> Result<(), String> {
    let app_dir = roaming_app_dir();
    let home_dir = resolve_home_dir();
    let settings = load_runtime_settings_at(&app_dir);
    uninstall_plugin_at(&app_dir, home_dir.as_deref(), workspace_dir, &settings, dir_id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "kite-plugin-registry-{label}-{}-{nanos}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn write_test_plugin(dir: &Path, name: &str, description: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(
            dir.join("plugin.json"),
            serde_json::json!({
                "name": name,
                "description": description,
            })
            .to_string(),
        )
        .unwrap();
    }

    fn crc32_ieee(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= byte as u32;
            for _ in 0..8 {
                let mask = (crc & 1).wrapping_neg();
                crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
            }
        }
        !crc
    }

    fn build_stored_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();

        for (name, data) in entries {
            let name_bytes = name.as_bytes();
            let crc = crc32_ieee(data);
            let size = data.len() as u32;
            let local_offset = out.len() as u32;

            // Local file header
            out.extend_from_slice(&[0x50, 0x4b, 0x03, 0x04]);
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&0u16.to_le_bytes()); // method: store
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0u16.to_le_bytes()); // mod date
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&size.to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra len
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(data);

            // Central directory header
            central.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]);
            central.extend_from_slice(&20u16.to_le_bytes()); // made by
            central.extend_from_slice(&20u16.to_le_bytes()); // needed
            central.extend_from_slice(&0u16.to_le_bytes()); // flags
            central.extend_from_slice(&0u16.to_le_bytes()); // method: store
            central.extend_from_slice(&0u16.to_le_bytes()); // mod time
            central.extend_from_slice(&0u16.to_le_bytes()); // mod date
            central.extend_from_slice(&crc.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&size.to_le_bytes());
            central.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            central.extend_from_slice(&0u16.to_le_bytes()); // extra len
            central.extend_from_slice(&0u16.to_le_bytes()); // comment len
            central.extend_from_slice(&0u16.to_le_bytes()); // disk number
            central.extend_from_slice(&0u16.to_le_bytes()); // internal attr
            central.extend_from_slice(&0u32.to_le_bytes()); // external attr
            central.extend_from_slice(&local_offset.to_le_bytes());
            central.extend_from_slice(name_bytes);
        }

        let cd_offset = out.len() as u32;
        let cd_size = central.len() as u32;
        out.extend_from_slice(&central);

        // End of central directory
        let count = entries.len() as u16;
        out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]);
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&count.to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn settings_and_external_enable_state_persist_without_mutating_shared_roots() {
        let temp = make_temp_dir("settings-state");
        let app_dir = temp.join("app");
        let home_dir = temp.join("home");
        let shared_plugin = home_dir
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("shared-one");
        write_test_plugin(&shared_plugin, "shared-one", "Shared bundle");
        let before_manifest = fs::read_to_string(shared_plugin.join("plugin.json")).unwrap();

        let defaults = load_runtime_settings_at(&app_dir);
        assert!(!defaults.enable_shared_system_roots);
        assert!(!defaults.auto_start_ui_sidecars);
        assert!(defaults.extra_plugin_dirs.is_empty());

        let custom = PluginRuntimeSettings {
            enable_shared_system_roots: false,
            extra_plugin_dirs: vec![temp.join("extra").to_string_lossy().into_owned()],
            auto_start_ui_sidecars: true,
        };
        save_runtime_settings_at(&app_dir, &custom).unwrap();
        assert_eq!(load_runtime_settings_at(&app_dir), custom);

        // With shared roots disabled, shared-one is absent.
        assert!(discover_plugins_at(&app_dir, Some(&home_dir), None, &custom).is_empty());

        // Re-enable shared roots and disable `shared-one` via external state file only.
        set_plugin_enabled_at(&app_dir, "shared-one", false).unwrap();
        let enabled_settings = PluginRuntimeSettings {
            enable_shared_system_roots: true,
            ..PluginRuntimeSettings::default()
        };
        let found = discover_plugins_at(&app_dir, Some(&home_dir), None, &enabled_settings);
        assert_eq!(found.len(), 1);
        assert!(!found[0].enabled);
        assert!(!found[0].can_uninstall);
        assert_eq!(found[0].source, PluginSourceKind::SharedSystem);

        // Shared root file on disk must remain byte-for-byte untouched.
        let after_manifest = fs::read_to_string(shared_plugin.join("plugin.json")).unwrap();
        assert_eq!(before_manifest, after_manifest);

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn fresh_install_defaults_shared_roots_false_while_existing_opt_in_json_preserves_true() {
        let temp = make_temp_dir("shared-roots-opt-in");
        let app_dir = temp.join("app");
        let home_dir = temp.join("home");
        fs::create_dir_all(&app_dir).unwrap();
        let shared_plugin = home_dir
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("shared-one");
        write_test_plugin(&shared_plugin, "shared-one", "Shared bundle");

        // (a) Fresh install defaults to enable_shared_system_roots == false and discovers 0 shared-root bundles.
        let fresh_settings = load_runtime_settings_at(&app_dir);
        assert!(!fresh_settings.enable_shared_system_roots);
        assert!(discover_plugins_at(&app_dir, Some(&home_dir), None, &fresh_settings).is_empty());

        // (b) Existing plugin_runtime_settings.json with {"enableSharedSystemRoots": true} preserves true.
        fs::write(
            app_dir.join("plugin_runtime_settings.json"),
            r#"{"enableSharedSystemRoots": true}"#,
        )
        .unwrap();
        let opted_in_settings = load_runtime_settings_at(&app_dir);
        assert!(opted_in_settings.enable_shared_system_roots);
        let found = discover_plugins_at(&app_dir, Some(&home_dir), None, &opted_in_settings);
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].dir_id, "shared-one");

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn discovery_priority_deduplicates_collisions_and_honors_workspace_inherits() {
        let temp = make_temp_dir("priority-inherits");
        let app_dir = temp.join("app");
        let home_dir = temp.join("home");
        let ws = temp.join("workspace");
        let extra_dir = temp.join("extra-dir");

        // Workspace `.agents/plugins/alpha` wins over Global & Shared `alpha`.
        write_test_plugin(
            &ws.join(".agents").join("plugins").join("alpha"),
            "alpha",
            "workspace-alpha",
        );
        // Workspace `.agents/plugins.json` local entry + inherits filter.
        write_test_plugin(
            &ws.join("vendor-plugins").join("custom-ws"),
            "custom-ws",
            "entry-plugin",
        );
        fs::write(
            ws.join(".agents").join("plugins.json"),
            r#"{
              "entries": [
                { "path": "./vendor-plugins/custom-ws" },
                { "path": "../outside-ws" }
              ],
              "inherits": {
                "include_only": ["alpha", "beta", "gamma", "blocked"],
                "exclude": ["blocked"]
              }
            }"#,
        )
        .unwrap();

        // Tier 2: Extra dir `beta`.
        write_test_plugin(&extra_dir.join("beta"), "beta", "extra-beta");

        // Tier 3: Kite global `alpha` (loses on dir_id), `gamma` (wins), and `alias-beta` (loses on normalized name to extra `beta`).
        write_test_plugin(
            &app_dir.join("plugins").join("alpha"),
            "alpha",
            "global-alpha",
        );
        write_test_plugin(
            &app_dir.join("plugins").join("alias-beta"),
            "  BETA ",
            "global-alias-beta",
        );
        write_test_plugin(
            &home_dir.join(".kite").join("plugins").join("gamma"),
            "gamma",
            "global-gamma",
        );

        // Tier 4: Shared roots (`blocked` excluded, `unlisted` omitted by `include_only`).
        write_test_plugin(
            &home_dir
                .join(".gemini")
                .join("config")
                .join("plugins")
                .join("blocked"),
            "blocked",
            "shared-blocked",
        );
        write_test_plugin(
            &home_dir.join(".agents").join("plugins").join("unlisted"),
            "unlisted",
            "shared-unlisted",
        );

        let settings = PluginRuntimeSettings {
            enable_shared_system_roots: true,
            extra_plugin_dirs: vec![extra_dir.to_string_lossy().into_owned()],
            auto_start_ui_sidecars: true,
        };
        let discovered = discover_plugins_at(&app_dir, Some(&home_dir), Some(&ws), &settings);
        let summary: Vec<(&str, &str, PluginSourceKind)> = discovered
            .iter()
            .map(|p| (p.dir_id.as_str(), p.description.as_str(), p.source))
            .collect();

        assert_eq!(
            summary,
            vec![
                ("custom-ws", "entry-plugin", PluginSourceKind::Workspace),
                ("alpha", "workspace-alpha", PluginSourceKind::Workspace),
                ("beta", "extra-beta", PluginSourceKind::SharedSystem),
                ("gamma", "global-gamma", PluginSourceKind::GlobalKite),
            ]
        );

        // `inherits: false` keeps workspace plugins only.
        fs::write(
            ws.join(".agents").join("plugins.json"),
            r#"{ "inherits": false }"#,
        )
        .unwrap();
        let ws_only = discover_plugins_at(&app_dir, Some(&home_dir), Some(&ws), &settings);
        assert_eq!(ws_only.len(), 1);
        assert_eq!(ws_only[0].dir_id, "alpha");

        // Workspace plugin cannot be uninstalled.
        let ws_err = uninstall_plugin_at(&app_dir, Some(&home_dir), Some(&ws), &settings, "alpha")
            .unwrap_err();
        assert!(ws_err.contains("workspace"));

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn install_folder_normalizes_hooks_and_uninstall_respects_source_isolation() {
        let temp = make_temp_dir("folder-uninstall");
        let app_dir = temp.join("app");
        let home_dir = temp.join("home");
        let src = temp.join("claude-src");
        fs::create_dir_all(src.join(".claude-plugin")).unwrap();
        fs::create_dir_all(src.join("hooks")).unwrap();
        fs::write(
            src.join(".claude-plugin").join("plugin.json"),
            r#"{ "name": "Claude Demo", "description": "Compat hooks" }"#,
        )
        .unwrap();
        fs::write(src.join("hooks").join("hooks.json"), r#"{ "Stop": [] }"#).unwrap();

        let installed = install_from_folder_at(&app_dir, &src).unwrap();
        assert_eq!(installed.dir_id, "claude-demo");
        assert_eq!(installed.source, PluginSourceKind::GlobalKite);
        assert!(installed.can_uninstall);
        assert!(installed.root_path.join("hooks.json").is_file());
        assert_eq!(
            installed.hooks_path,
            Some(installed.root_path.join("hooks.json"))
        );

        // Shared root plugin cannot be uninstalled and stays untouched.
        let shared = home_dir
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("readonly-shared");
        write_test_plugin(&shared, "readonly-shared", "Shared");
        let settings = PluginRuntimeSettings {
            enable_shared_system_roots: true,
            ..PluginRuntimeSettings::default()
        };
        let err =
            uninstall_plugin_at(&app_dir, Some(&home_dir), None, &settings, "readonly-shared")
                .unwrap_err();
        assert!(err.contains("read-only"));
        assert!(shared.exists());

        // GlobalKite plugin uninstalls cleanly.
        uninstall_plugin_at(&app_dir, Some(&home_dir), None, &settings, "claude-demo").unwrap();
        assert!(!installed.root_path.exists());

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn install_from_git_rejects_flag_injection_and_installs_local_repo_with_subdir_and_ref() {
        let temp = make_temp_dir("git-install");
        let app_dir = temp.join("app");

        assert!(install_from_git_at(&app_dir, "--upload-pack=evil", None, None).is_err());
        assert!(install_from_git_at(&app_dir, "https://example.com/a.git", Some("--evil"), None).is_err());
        assert!(install_from_git_at(&app_dir, "https://example.com/a.git", None, Some("../escape")).is_err());

        // Create a real local git repository with a tagged commit and a nested plugin subdir.
        let repo_src = temp.join("local-repo");
        let nested = repo_src.join("packages").join("my-git-plugin");
        write_test_plugin(&nested, "my-git-plugin", "From local git");
        let git_bin = resolve_git_bin();
        let init = hidden_exec::run_in_dir(
            &git_bin,
            &["init"],
            Some(&repo_src),
            Duration::from_secs(15),
        )
        .expect("git binary must be available to run git install test");
        assert!(init.success(), "{}", init.stderr_lossy());

        for git_args in [
            vec!["config", "user.email", "test@example.com"],
            vec!["config", "user.name", "Test User"],
            vec!["add", "."],
            vec!["commit", "-m", "initial"],
            vec!["tag", "v1.0.0"],
        ] {
            let out = hidden_exec::run_in_dir(
                &git_bin,
                &git_args,
                Some(&repo_src),
                Duration::from_secs(10),
            )
            .unwrap();
            assert!(out.success(), "git {:?} failed: {}", git_args, out.stderr_lossy());
        }

        let repo_url = format!("file:///{}", repo_src.to_string_lossy().replace('\\', "/"));
        let installed = install_from_git_at(
            &app_dir,
            &repo_url,
            Some("v1.0.0"),
            Some("packages/my-git-plugin"),
        )
        .unwrap();
        assert_eq!(installed.dir_id, "my-git-plugin");
        assert_eq!(installed.description, "From local git");
        assert!(!installed.root_path.join(".git").exists());

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn install_from_archive_extracts_valid_zip_and_rejects_path_escape() {
        let temp = make_temp_dir("zip-install");
        let app_dir = temp.join("app");

        // Malicious zip attempting path traversal.
        let evil_zip = temp.join("evil.zip");
        fs::write(
            &evil_zip,
            build_stored_zip(&[
                ("plugin.json", br#"{"name":"evil"}"#),
                ("../escape.txt", b"boom"),
            ]),
        )
        .unwrap();
        let err = install_from_archive_at(&app_dir, &evil_zip).unwrap_err();
        assert!(err.contains("unsafe path traversal"), "err={err}");

        // Valid wrapped zip with GeminiExtension + hooks/hooks.json normalization.
        let good_zip = temp.join("bundle.zip");
        fs::write(
            &good_zip,
            build_stored_zip(&[
                (
                    "zip-bundle-main/gemini-extension.json",
                    br#"{"name":"Zip Bundle","description":"Packed extension"}"#,
                ),
                ("zip-bundle-main/hooks/hooks.json", br#"{"PreToolUse":[]}"#),
            ]),
        )
        .unwrap();
        let installed = install_from_archive_at(&app_dir, &good_zip).unwrap();
        assert_eq!(installed.dir_id, "zip-bundle");
        assert_eq!(installed.format, PluginManifestFormat::GeminiExtension);
        assert!(installed.root_path.join("hooks.json").is_file());

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn discovers_antigravity_builtin_swarm_plugin_with_shared_roots_and_respects_precedence() {
        let temp = make_temp_dir("agy-builtin-swarm");
        let app_dir = temp.join("app");
        let home_dir = temp.join("home");
        let swarm_root = home_dir
            .join(".gemini")
            .join("antigravity-cli")
            .join("builtin")
            .join("plugins")
            .join("swarm");
        let sidecar_dir = swarm_root.join("sidecars").join("swarm_board");
        fs::create_dir_all(&sidecar_dir).unwrap();
        fs::write(
            swarm_root.join("plugin.json"),
            serde_json::json!({
                "name": "swarm",
                "displayName": "Swarm",
                "description": "Builtin swarm plugin"
            })
            .to_string(),
        )
        .unwrap();
        fs::write(
            sidecar_dir.join("sidecar.json"),
            serde_json::json!({
                "command": "node",
                "args": ["main.mjs"],
                "has_web_ui": true,
                "ui_config": {
                    "display_name": "Swarm",
                    "views": [{ "path": "/", "entrypoint": "SIDECAR_UI_ENTRYPOINT_AUX_PANE", "title": "Swarm" }]
                }
            })
            .to_string(),
        )
        .unwrap();

        let enabled_settings = PluginRuntimeSettings {
            enable_shared_system_roots: true,
            ..PluginRuntimeSettings::default()
        };
        let discovered = discover_plugins_at(&app_dir, Some(&home_dir), None, &enabled_settings);
        let swarm = discovered
            .iter()
            .find(|p| p.dir_id == "swarm")
            .expect("swarm plugin should be discovered");
        assert_eq!(swarm.source, PluginSourceKind::SharedSystem);
        assert!(!swarm.can_uninstall);
        assert!(swarm.enabled);
        assert_eq!(swarm.sidecars.len(), 1);
        assert_eq!(swarm.sidecars[0].id, "swarm_board");
        assert_eq!(swarm.sidecars[0].plugin_id, "swarm");
        assert_eq!(swarm.sidecars[0].namespaced_id, "swarm/swarm_board");
        assert!(swarm.sidecars[0].has_web_ui);

        // Disabled shared roots omits the builtin swarm plugin.
        let disabled_settings = PluginRuntimeSettings {
            enable_shared_system_roots: false,
            ..PluginRuntimeSettings::default()
        };
        assert!(discover_plugins_at(&app_dir, Some(&home_dir), None, &disabled_settings).is_empty());

        // Global Kite plugin overrides builtin swarm by dir_id precedence.
        let global_swarm = app_dir.join("plugins").join("swarm");
        write_test_plugin(&global_swarm, "swarm", "Global override");
        let overridden = discover_plugins_at(&app_dir, Some(&home_dir), None, &enabled_settings);
        let winning = overridden
            .iter()
            .find(|p| p.dir_id == "swarm")
            .expect("global swarm plugin");
        assert_eq!(winning.source, PluginSourceKind::GlobalKite);
        assert_eq!(winning.description, "Global override");

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn saves_loads_clears_plugin_config_and_expands_during_discovery() {
        let temp = make_temp_dir("plugin-config-vault");
        let app_dir = temp.join("app");
        let plugin_dir = global_plugins_dir_at(&app_dir).join("http-ext");
        let plugin_data = plugin_data_root_at(&app_dir).join("http-ext");
        fs::create_dir_all(&plugin_dir).unwrap();

        fs::write(
            plugin_dir.join("plugin.json"),
            r#"{
                "name": "http-ext",
                "configSchema": [
                    { "key": "API_TOKEN", "label": "API Token", "secret": true, "required": true },
                    { "key": "ENV_TAG", "label": "Env", "required": false }
                ]
            }"#,
        )
        .unwrap();
        fs::write(
            plugin_dir.join("mcp_config.json"),
            r#"{
                "mcpServers": {
                    "svc": {
                        "url": "https://example.invalid/mcp",
                        "headers": {
                            "Authorization": "Bearer ${PLUGIN_CONFIG.API_TOKEN}",
                            "X-Env": "${PLUGIN_CONFIG.ENV_TAG}"
                        }
                    }
                }
            }"#,
        )
        .unwrap();

        let mut updates = BTreeMap::new();
        updates.insert("API_TOKEN".to_string(), "tok-123".to_string());
        updates.insert("ENV_TAG".to_string(), "staging".to_string());
        let saved = save_plugin_config_values(&plugin_data, &updates, &[]).unwrap();
        assert_eq!(saved.get("API_TOKEN").map(String::as_str), Some("tok-123"));
        assert_eq!(saved.get("ENV_TAG").map(String::as_str), Some("staging"));

        // Omitted keys are preserved; clear_keys removes targeted key.
        let mut partial = BTreeMap::new();
        partial.insert("ENV_TAG".to_string(), "prod".to_string());
        let updated = save_plugin_config_values(&plugin_data, &partial, &["API_TOKEN".to_string()]).unwrap();
        assert!(!updated.contains_key("API_TOKEN"));
        assert_eq!(updated.get("ENV_TAG").map(String::as_str), Some("prod"));

        // Restore API_TOKEN and verify discover_plugins_at loads .config.json.
        let mut restore = BTreeMap::new();
        restore.insert("API_TOKEN".to_string(), "tok-999".to_string());
        save_plugin_config_values(&plugin_data, &restore, &[]).unwrap();

        let discovered = discover_plugins_at(&app_dir, None, None, &PluginRuntimeSettings::default());
        let found = discovered.iter().find(|p| p.dir_id == "http-ext").unwrap();
        assert!(found.missing_required_config.is_empty());
        assert!(!found.mcp_servers[0].needs_config);
        match &found.mcp_servers[0].config {
            crate::plugin_runtime::types::PluginMcpTransport::Http { headers, .. } => {
                assert_eq!(headers.get("Authorization").map(String::as_str), Some("Bearer tok-999"));
                assert_eq!(headers.get("X-Env").map(String::as_str), Some("prod"));
            }
            _ => panic!("expected http transport"),
        }

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn installs_custom_mcp_via_stdio_http_and_raw_json_with_secret_isolation() {
        let temp = make_temp_dir("custom-mcp");
        let app_dir = temp.join("roaming");

        // 1) HTTP custom MCP isolates Authorization header into plugin_data/.config.json.
        let http_installed = install_custom_mcp_at(
            &app_dir,
            &CustomMcpInstallSpec {
                name: Some("Acme API".to_string()),
                display_name: Some("Acme API".to_string()),
                description: Some("Internal Acme MCP".to_string()),
                transport: Some("http".to_string()),
                url: Some("https://mcp.acme.example/v1".to_string()),
                headers: BTreeMap::from([(
                    "Authorization".to_string(),
                    "Bearer acme_secret_token".to_string(),
                )]),
                ..Default::default()
            },
        )
        .expect("http custom mcp should install");
        assert_eq!(http_installed.dir_id, "acme-api");
        assert!(http_installed.missing_required_config.is_empty());
        assert_eq!(http_installed.mcp_servers.len(), 1);
        assert!(!http_installed.mcp_servers[0].needs_config);
        let raw_mcp_cfg =
            fs::read_to_string(http_installed.root_path.join("mcp_config.json")).unwrap();
        assert!(
            !raw_mcp_cfg.contains("acme_secret_token"),
            "secret header must NOT be stored plaintext inside mcp_config.json"
        );
        assert!(raw_mcp_cfg.contains("${PLUGIN_CONFIG.HEADER_AUTHORIZATION}"));

        // 2) Stdio custom MCP works cleanly.
        let stdio_installed = install_custom_mcp_at(
            &app_dir,
            &CustomMcpInstallSpec {
                name: Some("local-sqlite".to_string()),
                transport: Some("stdio".to_string()),
                command: Some("npx".to_string()),
                args: vec!["-y".to_string(), "@modelcontextprotocol/server-memory".to_string()],
                env: BTreeMap::from([("API_KEY".to_string(), "sk_test_12345".to_string())]),
                ..Default::default()
            },
        )
        .expect("stdio custom mcp should install");
        assert_eq!(stdio_installed.dir_id, "local-sqlite");
        assert!(stdio_installed.missing_required_config.is_empty());

        // 3) Raw JSON `mcpServers` paste installs cleanly.
        let json_installed = install_custom_mcp_at(
            &app_dir,
            &CustomMcpInstallSpec {
                raw_json: Some(
                    r#"{
                        "mcpServers": {
                            "my-docs": {
                                "url": "https://docs.example.com/mcp"
                            }
                        }
                    }"#
                    .to_string(),
                ),
                ..Default::default()
            },
        )
        .expect("raw json custom mcp should install");
        assert_eq!(json_installed.dir_id, "my-docs");
        assert_eq!(json_installed.mcp_servers.len(), 1);

        // 4) Security rejections: non-http URL and self-referential kite mcp-proxy.
        let bad_url = install_custom_mcp_at(
            &app_dir,
            &CustomMcpInstallSpec {
                name: Some("bad-url".to_string()),
                transport: Some("http".to_string()),
                url: Some("file:///etc/passwd".to_string()),
                ..Default::default()
            },
        );
        assert!(bad_url.is_err());

        let self_ref = install_custom_mcp_at(
            &app_dir,
            &CustomMcpInstallSpec {
                name: Some("loop-kite".to_string()),
                transport: Some("stdio".to_string()),
                command: Some("kite".to_string()),
                args: vec!["mcp-proxy".to_string(), "--name".to_string(), "loop".to_string()],
                ..Default::default()
            },
        );
        assert!(self_ref.is_err());

        let _ = fs::remove_dir_all(&temp);
    }
}
