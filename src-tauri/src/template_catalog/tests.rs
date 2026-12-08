//! Tauri command + SQLite + roaming-dir isolation integration tests for `template_catalog`.
//! Pure schema, store, catalog, mod state, and preview-image unit tests live in `kite-templates`.

use crate::persist::{app_state_get, app_state_set_checked, roaming_app_dir};
use crate::template_catalog::commands::{
    get_active_template_id, install_template_pack, list_installed_templates,
    list_template_catalog, read_gallery_preview_image, read_installed_template_manifest,
    set_active_template_id, uninstall_template_pack, ACTIVE_TEMPLATE_APP_STATE_KEY,
};
use crate::template_catalog::mod_commands::{
    delete_mod_state, install_mod_pack, list_installed_mods, list_installed_mods_with_warnings,
    list_mod_catalog, read_installed_mod_manifest, read_mod_state, sideload_local_mod_pack,
    uninstall_mod_pack, write_mod_state,
};
use crate::template_catalog::mod_store::mods_dir;
use crate::template_catalog::preview_images::gallery_previews_cache_dir;
use crate::template_catalog::store::{sha256_hex, templates_dir};
use serde_json::{json, Map, Value};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-template-cmd-test-{label}-{}-{}",
            std::process::id(),
            Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).expect("create temp test dir");
        Self { path: dir }
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn to_file_url(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    if normalized.starts_with('/') {
        format!("file://{normalized}")
    } else {
        format!("file:///{normalized}")
    }
}

fn sample_template_manifest(id: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "id": id,
        "name": "Command Pack",
        "version": "1.0.0",
        "description": "End-to-end IPC command test pack",
        "author": "Kite Team",
        "minKiteVersion": "0.1.0",
        "tags": ["minimal", "dark"],
        "preview": {
            "wireframe": {
                "sidebarPosition": "left",
                "dockPosition": "right",
                "surfaceStyle": "islands",
                "accent": "#38bdf8",
                "surface": "#0f172a",
                "ink": "#f8fafc",
                "muted": "#94a3b8",
                "palette": ["#0f172a", "#1e293b", "#38bdf8"],
                "badge": "First-Party"
            },
            "swatches": ["#0f172a", "#38bdf8", "#f8fafc"]
        },
        "shapes": {
            "radiusPreset": "soft",
            "borderProfile": "hairline",
            "radiusOverrides": {
                "xs": 4.0,
                "sm": 6.0,
                "control": 8.0,
                "card": 12.0,
                "dialog": 14.0
            }
        },
        "density": "balanced",
        "spacing": {
            "panelGapPx": 8.0,
            "controlHeightSmPx": 26.0,
            "controlHeightMdPx": 32.0,
            "controlHeightLgPx": 38.0
        },
        "surfaceStyle": {
            "chrome": "islands",
            "tabStrip": "pills"
        },
        "iconProfile": "lucide-default",
        "layout": {
            "sidebarPosition": "left",
            "dockPosition": "right",
            "defaultDockPanels": ["dashboard", "files"]
        },
        "themeDefaults": {
            "appearanceMode": "dark",
            "darkThemeId": "kite-dark",
            "accent": "#38bdf8",
            "translucent": true,
            "opacity": 0.92,
            "blur": 16.0,
            "contrast": 1.0,
            "uiFont": "Inter"
        }
    })
}

fn sample_mod_manifest(id: &str) -> Value {
    json!({
        "schemaVersion": 1,
        "id": id,
        "name": "Command Mod",
        "version": "1.0.0",
        "description": "End-to-end IPC mod test pack",
        "author": "Kite Team",
        "minKiteVersion": "0.1.0",
        "category": "telemetry",
        "runtimeKind": "declarative",
        "tags": ["telemetry", "agents"],
        "iconName": "activity",
        "allowedRegions": ["status-bar", "right-dock"],
        "defaultRegion": "status-bar",
        "dataSources": ["agents", "tasks"],
        "widgets": [
            {
                "id": "running-agents",
                "kind": "metric-row",
                "label": "Running Agents",
                "dataKey": "agents.runningCount",
                "tone": "accent",
                "compactInStatusBar": true
            }
        ]
    })
}

#[test]
fn tauri_commands_install_activate_and_revert_sqlite_on_uninstall() {
    let tmp = TempTestDir::new("ipc-sqlite");
    let feed_dir = tmp.path.join("feed");
    fs::create_dir_all(&feed_dir).unwrap();

    // Confirm shim routes templates_dir() under test-isolated roaming_app_dir()
    assert!(templates_dir().starts_with(roaming_app_dir()));

    let pack_id = format!("cmd-pack-{}", Uuid::new_v4().simple());
    let manifest_bytes = serde_json::to_vec(&sample_template_manifest(&pack_id)).unwrap();
    fs::write(feed_dir.join("pack.json"), &manifest_bytes).unwrap();
    let sha = sha256_hex(&manifest_bytes);

    let catalog_file = feed_dir.join("catalog.json");
    let catalog_json = json!({
        "schemaVersion": 1,
        "templates": [{
            "id": pack_id,
            "name": "Command Pack",
            "version": "1.0.0",
            "description": "End-to-end IPC command test pack",
            "packKind": "manifest",
            "downloadUrl": "pack.json",
            "downloadSizeBytes": manifest_bytes.len(),
            "sha256": sha,
            "wireframe": { "accent": "#38bdf8" }
        }]
    });
    fs::write(&catalog_file, serde_json::to_vec_pretty(&catalog_json).unwrap()).unwrap();
    let feed_url = to_file_url(&catalog_file);

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let fetched = list_template_catalog(Some(feed_url.clone())).await.unwrap();
        assert_eq!(fetched.entries.len(), 1);

        let installed = install_template_pack(pack_id.clone(), Some(feed_url))
            .await
            .unwrap();
        assert_eq!(installed.id, pack_id);
        assert!(templates_dir().join(&pack_id).exists());

        let list = list_installed_templates().await.unwrap();
        assert!(list.iter().any(|t| t.id == pack_id));

        let loaded = read_installed_template_manifest(pack_id.clone()).await.unwrap();
        assert_eq!(loaded.manifest.id, pack_id);

        assert!(set_active_template_id("nonexistent-template-xyz".to_string())
            .await
            .is_err());

        let active = set_active_template_id(pack_id.clone()).await.unwrap();
        assert_eq!(active, pack_id);
        assert_eq!(get_active_template_id().await.unwrap(), pack_id);
        assert_eq!(
            app_state_get(ACTIVE_TEMPLATE_APP_STATE_KEY).as_deref(),
            Some(pack_id.as_str())
        );

        let uninstalled = uninstall_template_pack(pack_id.clone()).await.unwrap();
        assert!(uninstalled.removed);
        assert!(uninstalled.reverted_to_default);
        assert_eq!(uninstalled.active_template_id, "default");
        assert_eq!(get_active_template_id().await.unwrap(), "default");
        assert!(!templates_dir().join(&pack_id).exists());
    });

    let _ = app_state_set_checked(ACTIVE_TEMPLATE_APP_STATE_KEY, "default");
}

#[test]
fn mod_tauri_commands_sideload_state_and_preview_use_isolated_roaming_dir() {
    let tmp = TempTestDir::new("mod-ipc");
    let feed_dir = tmp.path.join("feed");
    let sideload_dir = tmp.path.join("local-mod");
    fs::create_dir_all(&feed_dir).unwrap();
    fs::create_dir_all(&sideload_dir).unwrap();

    assert!(mods_dir().starts_with(roaming_app_dir()));
    assert!(gallery_previews_cache_dir().starts_with(roaming_app_dir()));

    let mod_id = format!("cmd-mod-{}", Uuid::new_v4().simple());
    let manifest_bytes = serde_json::to_vec(&sample_mod_manifest(&mod_id)).unwrap();
    fs::write(feed_dir.join("mod.json"), &manifest_bytes).unwrap();
    let sha = sha256_hex(&manifest_bytes);

    let catalog_file = feed_dir.join("mod-catalog.json");
    let catalog_json = json!({
        "schemaVersion": 1,
        "mods": [{
            "id": mod_id,
            "name": "Command Mod",
            "version": "1.0.0",
            "description": "End-to-end IPC mod test pack",
            "author": "Kite Team",
            "minKiteVersion": "0.1.0",
            "category": "telemetry",
            "runtimeKind": "declarative",
            "iconName": "activity",
            "allowedRegions": ["status-bar", "right-dock"],
            "defaultRegion": "status-bar",
            "dataSources": ["agents", "tasks"],
            "tags": ["telemetry", "agents"],
            "packKind": "manifest",
            "downloadUrl": "mod.json",
            "downloadSizeBytes": manifest_bytes.len(),
            "sha256": sha
        }]
    });
    fs::write(&catalog_file, serde_json::to_vec_pretty(&catalog_json).unwrap()).unwrap();
    let feed_url = to_file_url(&catalog_file);

    let side_id = format!("side-mod-{}", Uuid::new_v4().simple());
    fs::write(
        sideload_dir.join("mod.json"),
        serde_json::to_vec_pretty(&sample_mod_manifest(&side_id)).unwrap(),
    )
    .unwrap();

    let rt = tokio::runtime::Runtime::new().unwrap();
    rt.block_on(async {
        let fetched = list_mod_catalog(Some(feed_url.clone())).await.unwrap();
        assert_eq!(fetched.entries.len(), 1);

        let installed = install_mod_pack(mod_id.clone(), Some(feed_url)).await.unwrap();
        assert_eq!(installed.id, mod_id);
        assert!(mods_dir().join(&mod_id).exists());

        let list = list_installed_mods().await.unwrap();
        assert!(list.iter().any(|m| m.id == mod_id));

        let manifest = read_installed_mod_manifest(mod_id.clone()).await.unwrap();
        assert_eq!(manifest.manifest.id, mod_id);

        let sideloaded = sideload_local_mod_pack(sideload_dir.to_string_lossy().into_owned())
            .await
            .unwrap();
        assert_eq!(sideloaded.id, side_id);

        let inv = list_installed_mods_with_warnings().await.unwrap();
        assert!(inv.mods.iter().any(|m| m.id == side_id));

        let mut vals = Map::new();
        vals.insert("note".to_string(), json!("isolated"));
        let written = write_mod_state(side_id.clone(), vals, None).await.unwrap();
        assert_eq!(written.values.get("note"), Some(&json!("isolated")));
        let read_back = read_mod_state(side_id.clone(), None).await.unwrap();
        assert_eq!(read_back.values.get("note"), Some(&json!("isolated")));
        let deleted = delete_mod_state(side_id.clone(), None).await.unwrap();
        assert!(deleted.removed);

        // Preview command resolves gracefully (None for unknown id without crashing)
        let preview = read_gallery_preview_image(
            "mod".to_string(),
            "nonexistent-preview-id".to_string(),
            None,
            None,
            None,
        )
        .await
        .unwrap();
        assert!(preview.is_none());

        // Malformed expected_sha256 is rejected cleanly
        assert!(read_gallery_preview_image(
            "mod".to_string(),
            "nonexistent-preview-id".to_string(),
            None,
            None,
            Some("bad-sha".to_string()),
        )
        .await
        .is_err());

        assert!(uninstall_mod_pack(mod_id.clone()).await.unwrap().removed);
        assert!(uninstall_mod_pack(side_id.clone()).await.unwrap().removed);
    });
}
