use super::*;
use crate::plugin_runtime::registry::{set_plugin_enabled_at, state_path_at};
use std::fs;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

fn make_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dir = std::env::temp_dir().join(format!(
        "kite-plugin-avail-{label}-{}-{nanos}-{}",
        std::process::id(),
        uuid::Uuid::new_v4().simple()
    ));
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_sidecar_plugin(
    plugin_dir: &Path,
    plugin_name: &str,
    display_name: &str,
    sidecar_id: &str,
    sidecar_display: &str,
) {
    let sidecar_dir = plugin_dir.join("sidecars").join(sidecar_id);
    fs::create_dir_all(&sidecar_dir).unwrap();
    fs::write(
        plugin_dir.join("plugin.json"),
        serde_json::json!({
            "name": plugin_name,
            "displayName": display_name,
            "description": format!("{display_name} plugin bundle")
        })
        .to_string(),
    )
    .unwrap();
    fs::write(
        sidecar_dir.join("sidecar.json"),
        serde_json::json!({
            "command": "node",
            "args": ["index.mjs"],
            "has_web_ui": true,
            "ui_config": {
                "display_name": sidecar_display,
                "views": [{
                    "path": "/",
                    "entrypoint": "SIDECAR_UI_ENTRYPOINT_AUX_PANE",
                    "title": sidecar_display
                }]
            }
        })
        .to_string(),
    )
    .unwrap();
}

#[test]
fn legacy_shared_root_override_migrates_once_and_respects_explicit_false() {
    let temp = make_temp_dir("legacy-migrate");
    let app_dir = temp.join("app");
    let home_dir = temp.join("home");
    fs::create_dir_all(&app_dir).unwrap();

    let shared_android = home_dir
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("android-cli-plugin");
    write_sidecar_plugin(
        &shared_android,
        "android-cli-plugin",
        "Android CLI",
        "device-hub",
        "Device Hub",
    );

    // 1) Fresh install (no state, no settings) stays false and does not create settings file.
    let fresh = load_runtime_settings_with_home_at(&app_dir, Some(&home_dir));
    assert!(!fresh.enable_shared_system_roots);
    assert!(!settings_path_at(&app_dir).exists());

    // 2) Legacy state with ONLY false override stays false.
    set_plugin_enabled_at(&app_dir, "android-cli-plugin", false).unwrap();
    let only_disabled = load_runtime_settings_with_home_at(&app_dir, Some(&home_dir));
    assert!(!only_disabled.enable_shared_system_roots);
    assert!(!settings_path_at(&app_dir).exists());

    // 3) Legacy state with active true override for shared-root plugin migrates once and persists settings.
    set_plugin_enabled_at(&app_dir, "android-cli-plugin", true).unwrap();
    assert!(state_path_at(&app_dir).exists());
    let migrated = load_runtime_settings_with_home_at(&app_dir, Some(&home_dir));
    assert!(migrated.enable_shared_system_roots);
    assert!(settings_path_at(&app_dir).exists());

    // 4) Explicit opt-out in plugin_runtime_settings.json is ALWAYS respected even if state still has true.
    save_runtime_settings_at(
        &app_dir,
        &PluginRuntimeSettings {
            enable_shared_system_roots: false,
            ..PluginRuntimeSettings::default()
        },
    )
    .unwrap();
    let explicit_off = load_runtime_settings_with_home_at(&app_dir, Some(&home_dir));
    assert!(!explicit_off.enable_shared_system_roots);

    let _ = fs::remove_dir_all(&temp);
}

#[test]
fn global_kite_override_does_not_trigger_shared_roots_migration() {
    let temp = make_temp_dir("global-no-migrate");
    let app_dir = temp.join("app");
    let home_dir = temp.join("home");
    fs::create_dir_all(&app_dir).unwrap();

    // Same plugin installed inside Kite global plugins (plus a copy in shared roots).
    let kite_global = app_dir.join("plugins").join("android-cli-plugin");
    write_sidecar_plugin(
        &kite_global,
        "android-cli-plugin",
        "Android CLI Global",
        "device-hub",
        "Device Hub",
    );
    let shared_copy = home_dir
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("android-cli-plugin");
    write_sidecar_plugin(
        &shared_copy,
        "android-cli-plugin",
        "Android CLI Shared",
        "device-hub",
        "Device Hub",
    );
    set_plugin_enabled_at(&app_dir, "android-cli-plugin", true).unwrap();

    let resolved = load_runtime_settings_with_home_at(&app_dir, Some(&home_dir));
    assert!(!resolved.enable_shared_system_roots);
    assert!(!settings_path_at(&app_dir).exists());

    let _ = fs::remove_dir_all(&temp);
}

#[test]
fn diagnose_sidecar_availability_distinguishes_all_four_states() {
    let temp = make_temp_dir("diagnose-four");
    let app_dir = temp.join("app");
    let home_dir = temp.join("home");
    fs::create_dir_all(&app_dir).unwrap();

    let shared_android = home_dir
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("android-cli-plugin");
    write_sidecar_plugin(
        &shared_android,
        "android-cli-plugin",
        "Android CLI",
        "device-hub",
        "Device Hub",
    );

    let builtin_swarm = home_dir
        .join(".gemini")
        .join("antigravity-cli")
        .join("builtin")
        .join("plugins")
        .join("swarm");
    write_sidecar_plugin(
        &builtin_swarm,
        "swarm",
        "Swarm",
        "swarm_board",
        "Swarm",
    );

    let off_settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        ..PluginRuntimeSettings::default()
    };

    // 1) SharedRootsDisabled for android-cli-plugin/device-hub
    let diag_shared = diagnose_sidecar_availability_at(
        &app_dir,
        Some(&home_dir),
        None,
        &off_settings,
        "android-cli-plugin/device-hub",
    );
    assert_eq!(diag_shared.status, SidecarAvailabilityStatus::SharedRootsDisabled);
    assert_eq!(diag_shared.plugin_id.as_deref(), Some("android-cli-plugin"));
    assert_eq!(diag_shared.resolved_namespaced_id.as_deref(), Some("android-cli-plugin/device-hub"));
    assert!(!diag_shared.shared_roots_enabled);
    assert!(diag_shared.reason.contains("Import external host plugins"));

    // 1b) SharedRootsDisabled for builtin swarm/swarm_board as well
    let diag_swarm = diagnose_sidecar_availability_at(
        &app_dir,
        Some(&home_dir),
        None,
        &off_settings,
        "swarm/swarm_board",
    );
    assert_eq!(diag_swarm.status, SidecarAvailabilityStatus::SharedRootsDisabled);
    assert_eq!(diag_swarm.plugin_id.as_deref(), Some("swarm"));

    // 2) Active when shared roots enabled
    let on_settings = PluginRuntimeSettings {
        enable_shared_system_roots: true,
        ..PluginRuntimeSettings::default()
    };
    let diag_active = diagnose_sidecar_availability_at(
        &app_dir,
        Some(&home_dir),
        None,
        &on_settings,
        "android-cli-plugin/device-hub",
    );
    assert_eq!(diag_active.status, SidecarAvailabilityStatus::Active);
    assert!(diag_active.shared_roots_enabled);

    // 3) PluginDisabled when plugin is toggled off
    set_plugin_enabled_at(&app_dir, "android-cli-plugin", false).unwrap();
    let diag_disabled = diagnose_sidecar_availability_at(
        &app_dir,
        Some(&home_dir),
        None,
        &on_settings,
        "android-cli-plugin/device-hub",
    );
    assert_eq!(diag_disabled.status, SidecarAvailabilityStatus::PluginDisabled);
    assert_eq!(diag_disabled.plugin_id.as_deref(), Some("android-cli-plugin"));

    // 4) NotInstalled for unknown sidecar
    let diag_missing = diagnose_sidecar_availability_at(
        &app_dir,
        Some(&home_dir),
        None,
        &on_settings,
        "nonexistent-plugin/ghost-ui",
    );
    assert_eq!(diag_missing.status, SidecarAvailabilityStatus::NotInstalled);
    assert!(diag_missing.plugin_id.is_none());

    let _ = fs::remove_dir_all(&temp);
}

#[test]
fn preview_shared_root_plugins_is_read_only_and_deduplicates_global_kite_plugins() {
    let temp = make_temp_dir("preview-shared");
    let app_dir = temp.join("app");
    let home_dir = temp.join("home");
    fs::create_dir_all(&app_dir).unwrap();

    write_sidecar_plugin(
        &home_dir.join(".gemini").join("config").join("plugins").join("android-cli-plugin"),
        "android-cli-plugin",
        "Android CLI",
        "device-hub",
        "Device Hub",
    );
    write_sidecar_plugin(
        &home_dir.join(".agents").join("plugins").join("already-in-kite"),
        "already-in-kite",
        "Already In Kite Shared",
        "panel",
        "Panel",
    );
    write_sidecar_plugin(
        &app_dir.join("plugins").join("already-in-kite"),
        "already-in-kite",
        "Already In Kite Global",
        "panel",
        "Panel",
    );

    let previews = preview_shared_root_plugins_at(&app_dir, Some(&home_dir));
    assert_eq!(previews.len(), 1);
    assert_eq!(previews[0].dir_id, "android-cli-plugin");
    assert_eq!(previews[0].display_name, "Android CLI");
    assert_eq!(previews[0].sidecar_count, 1);
    assert!(!settings_path_at(&app_dir).exists());

    let _ = fs::remove_dir_all(&temp);
}
