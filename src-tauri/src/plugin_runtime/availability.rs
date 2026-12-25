//! Legacy shared-root settings migration, read-only candidate previews,
//! and typed sidecar availability diagnostics.

use std::collections::HashSet;
use std::path::Path;

use crate::logger::log_trace;
use crate::persist::roaming_app_dir;
use crate::plugin_runtime::registry::{
    discover_plugins_at, load_runtime_settings_with_home_at, load_runtime_state_at,
    resolve_home_dir, save_runtime_settings_at, settings_path_at,
};
use crate::plugin_runtime::sidecar::global_sidecar_supervisor;
use crate::plugin_runtime::types::{
    DiscoveredPlugin, PluginRuntimeSettings, PluginSourceKind, SharedRootPluginPreviewDto,
    SidecarAvailabilityDto, SidecarAvailabilityStatus, SidecarSpec, SidecarStatusSnapshot,
};

fn normalize_key(raw: &str) -> String {
    raw.trim().to_ascii_lowercase()
}

fn canonicalize_sidecar_query(raw: &str) -> String {
    let trimmed = raw.trim();
    if !trimmed.contains('/') && trimmed.contains(':') {
        trimmed.replacen(':', "/", 1)
    } else {
        trimmed.to_string()
    }
}

fn find_matching_sidecar<'a>(
    plugins: &'a [DiscoveredPlugin],
    requested_id: &str,
) -> Option<(&'a DiscoveredPlugin, &'a SidecarSpec)> {
    let trimmed = requested_id.trim();
    if trimmed.is_empty() {
        return None;
    }
    let normalized = canonicalize_sidecar_query(trimmed);

    for plugin in plugins {
        for spec in &plugin.sidecars {
            if spec.namespaced_id.eq_ignore_ascii_case(trimmed)
                || spec.namespaced_id.eq_ignore_ascii_case(&normalized)
            {
                return Some((plugin, spec));
            }
        }
    }
    for plugin in plugins {
        for spec in &plugin.sidecars {
            if spec.id.eq_ignore_ascii_case(trimmed) || spec.id.eq_ignore_ascii_case(&normalized) {
                return Some((plugin, spec));
            }
        }
    }
    None
}

/// Discovers external host plugins living in shared system roots without mutating
/// runtime settings, supervisor state, or plugins already installed in Kite global roots.
fn discover_shared_root_only_plugins(
    app_dir: &Path,
    home_dir: Option<&Path>,
) -> Vec<DiscoveredPlugin> {
    let probe = PluginRuntimeSettings {
        enable_shared_system_roots: true,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };
    discover_plugins_at(app_dir, home_dir, None, &probe)
        .into_iter()
        .filter(|plugin| plugin.source == PluginSourceKind::SharedSystem)
        .collect()
}

/// One-time migration for upgrading users who already have enabled shared-root plugins
/// recorded in `plugin_runtime_state.json` but no `plugin_runtime_settings.json` on disk yet.
///
/// Fresh installs (no state file or no enabled shared-root override) remain `false`,
/// and any existing `plugin_runtime_settings.json` is never overwritten.
pub fn migrate_legacy_shared_roots_if_needed(
    app_dir: &Path,
    home_dir: Option<&Path>,
) -> PluginRuntimeSettings {
    if settings_path_at(app_dir).exists() {
        return PluginRuntimeSettings::default();
    }

    let state = load_runtime_state_at(app_dir);
    let enabled_keys: HashSet<String> = state
        .enabled_overrides
        .iter()
        .filter_map(|(id, enabled)| (*enabled).then(|| normalize_key(id)))
        .filter(|key| !key.is_empty())
        .collect();

    if enabled_keys.is_empty() {
        return PluginRuntimeSettings::default();
    }

    let shared_candidates = discover_shared_root_only_plugins(app_dir, home_dir);
    let matched_ids: Vec<String> = shared_candidates
        .iter()
        .filter(|plugin| {
            enabled_keys.contains(&normalize_key(&plugin.dir_id))
                || enabled_keys.contains(&normalize_key(&plugin.name))
        })
        .map(|plugin| plugin.dir_id.clone())
        .collect();

    if matched_ids.is_empty() {
        return PluginRuntimeSettings::default();
    }

    let migrated = PluginRuntimeSettings {
        enable_shared_system_roots: true,
        ..PluginRuntimeSettings::default()
    };
    if let Err(err) = save_runtime_settings_at(app_dir, &migrated) {
        log_trace(&format!(
            "[PluginRuntime] Failed persisting migrated plugin_runtime_settings.json: {err}"
        ));
    } else {
        log_trace(&format!(
            "[PluginRuntime] Migrated legacy shared-root opt-in to enableSharedSystemRoots=true for active override(s): {}",
            matched_ids.join(", ")
        ));
    }
    migrated
}

/// Returns a read-only summary of external host plugins discovered in shared system roots
/// (deduplicated against Kite-managed global plugins).
pub fn preview_shared_root_plugins_at(
    app_dir: &Path,
    home_dir: Option<&Path>,
) -> Vec<SharedRootPluginPreviewDto> {
    discover_shared_root_only_plugins(app_dir, home_dir)
        .into_iter()
        .map(|plugin| SharedRootPluginPreviewDto {
            dir_id: plugin.dir_id,
            name: plugin.name,
            display_name: plugin.display_name,
            description: plugin.description,
            root_path: plugin.root_path.to_string_lossy().to_string(),
            sidecar_count: plugin.sidecars.len(),
            mcp_server_count: plugin.mcp_servers.len(),
            skill_count: plugin.skills.len(),
        })
        .collect()
}

pub fn preview_shared_root_plugins() -> Vec<SharedRootPluginPreviewDto> {
    let app_dir = roaming_app_dir();
    let home_dir = resolve_home_dir();
    preview_shared_root_plugins_at(&app_dir, home_dir.as_deref())
}

/// Diagnoses why a requested sidecar is active, disabled, hidden behind disabled
/// external host roots, or not installed.
pub fn diagnose_sidecar_availability_at(
    app_dir: &Path,
    home_dir: Option<&Path>,
    workspace_dir: Option<&Path>,
    settings: &PluginRuntimeSettings,
    requested_id: &str,
) -> SidecarAvailabilityDto {
    let trimmed = requested_id.trim();
    if trimmed.is_empty() {
        return SidecarAvailabilityDto {
            requested_id: String::new(),
            resolved_namespaced_id: None,
            status: SidecarAvailabilityStatus::NotInstalled,
            plugin_id: None,
            plugin_name: None,
            plugin_display_name: None,
            sidecar_display_name: None,
            source: None,
            root_path: None,
            shared_roots_enabled: settings.enable_shared_system_roots,
            reason: "Sidecar identifier is required.".to_string(),
        };
    }

    let active_plugins = discover_plugins_at(app_dir, home_dir, workspace_dir, settings);
    if let Some((plugin, spec)) = find_matching_sidecar(&active_plugins, trimmed) {
        if plugin.enabled {
            return SidecarAvailabilityDto {
                requested_id: trimmed.to_string(),
                resolved_namespaced_id: Some(spec.namespaced_id.clone()),
                status: SidecarAvailabilityStatus::Active,
                plugin_id: Some(plugin.dir_id.clone()),
                plugin_name: Some(plugin.name.clone()),
                plugin_display_name: Some(plugin.display_name.clone()),
                sidecar_display_name: Some(spec.display_name.clone()),
                source: Some(plugin.source),
                root_path: Some(plugin.root_path.to_string_lossy().to_string()),
                shared_roots_enabled: settings.enable_shared_system_roots,
                reason: format!(
                    "Sidecar '{}' is active via plugin '{}'.",
                    spec.namespaced_id, plugin.display_name
                ),
            };
        }
        return SidecarAvailabilityDto {
            requested_id: trimmed.to_string(),
            resolved_namespaced_id: Some(spec.namespaced_id.clone()),
            status: SidecarAvailabilityStatus::PluginDisabled,
            plugin_id: Some(plugin.dir_id.clone()),
            plugin_name: Some(plugin.name.clone()),
            plugin_display_name: Some(plugin.display_name.clone()),
            sidecar_display_name: Some(spec.display_name.clone()),
            source: Some(plugin.source),
            root_path: Some(plugin.root_path.to_string_lossy().to_string()),
            shared_roots_enabled: settings.enable_shared_system_roots,
            reason: format!(
                "Plugin '{}' is disabled. Enable it to start '{}'.",
                plugin.display_name, spec.display_name
            ),
        };
    }

    if !settings.enable_shared_system_roots {
        let mut probe_settings = settings.clone();
        probe_settings.enable_shared_system_roots = true;
        let shared_plugins = discover_plugins_at(app_dir, home_dir, workspace_dir, &probe_settings);
        if let Some((plugin, spec)) = find_matching_sidecar(&shared_plugins, trimmed) {
            if plugin.source == PluginSourceKind::SharedSystem {
                return SidecarAvailabilityDto {
                    requested_id: trimmed.to_string(),
                    resolved_namespaced_id: Some(spec.namespaced_id.clone()),
                    status: SidecarAvailabilityStatus::SharedRootsDisabled,
                    plugin_id: Some(plugin.dir_id.clone()),
                    plugin_name: Some(plugin.name.clone()),
                    plugin_display_name: Some(plugin.display_name.clone()),
                    sidecar_display_name: Some(spec.display_name.clone()),
                    source: Some(plugin.source),
                    root_path: Some(plugin.root_path.to_string_lossy().to_string()),
                    shared_roots_enabled: false,
                    reason: format!(
                        "Sidecar '{}' belongs to external host plugin '{}' ({}), which is currently hidden because 'Import external host plugins' is disabled. Enable external host plugins in Marketplace -> Plugins -> Installed.",
                        spec.namespaced_id,
                        plugin.display_name,
                        plugin.root_path.display()
                    ),
                };
            }
        }
    }

    SidecarAvailabilityDto {
        requested_id: trimmed.to_string(),
        resolved_namespaced_id: None,
        status: SidecarAvailabilityStatus::NotInstalled,
        plugin_id: None,
        plugin_name: None,
        plugin_display_name: None,
        sidecar_display_name: None,
        source: None,
        root_path: None,
        shared_roots_enabled: settings.enable_shared_system_roots,
        reason: format!("Sidecar '{trimmed}' was not found in any installed plugin."),
    }
}

pub fn diagnose_sidecar_availability(
    requested_id: &str,
    workspace_dir: Option<&Path>,
) -> SidecarAvailabilityDto {
    let app_dir = roaming_app_dir();
    let home_dir = resolve_home_dir();
    let settings = load_runtime_settings_with_home_at(&app_dir, home_dir.as_deref());
    diagnose_sidecar_availability_at(&app_dir, home_dir.as_deref(), workspace_dir, &settings, requested_id)
}

/// Checks sidecar availability before attempting to start it via the global supervisor.
/// Returns `Err(SidecarAvailabilityDto)` instead of starting or triggering UI reveals
/// whenever the owning plugin is absent, disabled, or hidden behind disabled shared roots.
pub fn ensure_sidecar_started_if_available(
    requested_id: &str,
) -> Result<SidecarStatusSnapshot, SidecarAvailabilityDto> {
    let mut diag = diagnose_sidecar_availability(requested_id, None);
    if diag.status != SidecarAvailabilityStatus::Active {
        return Err(diag);
    }
    let target_id = diag
        .resolved_namespaced_id
        .clone()
        .unwrap_or_else(|| requested_id.trim().to_string());
    let supervisor = global_sidecar_supervisor();
    if supervisor.snapshot(&target_id).is_none() {
        let _ = crate::plugin_runtime::sync_runtime_with_workspace(None);
    }
    match supervisor.start_sidecar(&target_id) {
        Ok(snap) => Ok(snap),
        Err(err) => {
            diag.reason = err;
            Err(diag)
        }
    }
}

#[cfg(test)]
#[path = "availability_tests.rs"]
mod tests;
