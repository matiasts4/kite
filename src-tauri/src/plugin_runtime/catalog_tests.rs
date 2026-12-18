use super::*;
use std::io::{Read, Write};
use std::net::TcpListener;

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(label: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "kite-catalog-test-{label}-{}-{}",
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

fn write_sample_plugin(dir: &Path, name: &str, version: &str) {
    fs::create_dir_all(dir).expect("create plugin dir");
    let manifest = serde_json::json!({
        "name": name,
        "displayName": format!("{name} Display"),
        "description": "Catalog sample plugin",
        "version": version,
        "author": "Kite Tests"
    });
    fs::write(
        dir.join("plugin.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .expect("write plugin.json");
}

fn to_file_url(path: &Path) -> String {
    let normalized = path.to_string_lossy().replace('\\', "/");
    if normalized.starts_with('/') {
        format!("file://{normalized}")
    } else {
        format!("file:///{normalized}")
    }
}

#[test]
fn saves_normalizes_and_lists_catalog_sources() {
    let tmp = TempTestDir::new("sources");
    let app_dir = tmp.path.join("roaming");

    assert!(list_catalog_sources_at(&app_dir).unwrap().is_empty());

    let saved = save_catalog_sources_at(
        &app_dir,
        vec![
            PluginCatalogSource {
                id: "".to_string(),
                name: "Team Feed".to_string(),
                url: "https://example.com/team-catalog.json".to_string(),
                enabled: true,
            },
            PluginCatalogSource {
                id: "".to_string(),
                name: "Team Feed".to_string(),
                url: "C:\\feeds\\local.json".to_string(),
                enabled: false,
            },
        ],
    )
    .expect("sources should save");

    assert_eq!(saved.len(), 2);
    assert_eq!(saved[0].id, "team-feed");
    assert_eq!(saved[1].id, "team-feed-2");
    assert!(saved[0].enabled);
    assert!(!saved[1].enabled);

    let loaded = list_catalog_sources_at(&app_dir).expect("sources should reload");
    assert_eq!(loaded, saved);
}

#[test]
fn semver_comparison_handles_v_prefix_numeric_segments_and_prereleases() {
    assert!(is_newer_version("v1.2.0", "1.1.9"));
    assert!(is_newer_version("1.10.0", "v1.2.0"));
    assert!(is_newer_version("V2.0.0", "1.99.99"));
    assert!(is_newer_version("1.2.0", "1.2.0-rc.1"));
    assert!(!is_newer_version("1.2.0-rc.1", "1.2.0"));
    assert!(!is_newer_version("v1.2.0", "1.2.0"));
    assert!(!is_newer_version("1.2.0", "v1.2.0"));
    assert!(!is_newer_version("1.1.0", "1.2.0"));
    assert!(!is_newer_version("not-semver", "1.0.0"));
}

#[test]
fn fetches_file_url_and_http_feeds_computes_update_parity_and_collects_errors() {
    let tmp = TempTestDir::new("fetch");
    let app_dir = tmp.path.join("roaming");

    // Pre-install an older version of `alpha-tool` locally.
    let alpha_src = tmp.path.join("installed-src").join("alpha-tool");
    write_sample_plugin(&alpha_src, "alpha-tool", "1.0.0");
    install_from_folder_at(&app_dir, &alpha_src).expect("install initial alpha-tool");

    // Local file:// feed with an update to alpha-tool (v1.2.0) and a new beta-tool.
    let file_feed = tmp.path.join("local-feed.json");
    let feed_json = serde_json::json!({
        "schemaVersion": 1,
        "plugins": [
            {
                "id": "alpha-tool",
                "name": "alpha-tool",
                "displayName": "Alpha Tool",
                "description": "Updated alpha",
                "version": "v1.2.0",
                "author": "Kite Labs",
                "keywords": ["alpha", "cli"],
                "installKind": "folder",
                "installLocation": "./bundles/alpha-tool"
            },
            {
                "id": "beta-tool",
                "name": "beta-tool",
                "displayName": "Beta Tool",
                "description": "Brand new beta",
                "version": "0.4.0",
                "installKind": "archive",
                "installLocation": "https://example.com/beta.zip"
            }
        ]
    });
    fs::write(&file_feed, serde_json::to_string_pretty(&feed_json).unwrap()).unwrap();

    // Mock local HTTP server serving a second schemaVersion: 1 feed.
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind http mock");
    let port = listener.local_addr().unwrap().port();
    let http_body = serde_json::json!({
        "schemaVersion": 1,
        "plugins": [
            {
                "id": "gamma-http",
                "name": "gamma-http",
                "displayName": "Gamma HTTP",
                "description": "From HTTP feed",
                "version": "2.1.0",
                "installKind": "git",
                "installLocation": "https://example.com/gamma.git",
                "gitRef": "main"
            }
        ]
    })
    .to_string();

    let server_handle = std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut req_buf = [0u8; 1024];
            let _ = stream.read(&mut req_buf);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                http_body.len(),
                http_body
            );
            let _ = stream.write_all(resp.as_bytes());
        }
    });

    // Third feed with unsupported schemaVersion: 2 -> should produce fetch error without failing others.
    let bad_feed = tmp.path.join("bad-feed.json");
    fs::write(&bad_feed, r#"{"schemaVersion":2,"plugins":[]}"#).unwrap();

    // Fourth disabled feed -> should not be fetched or produce errors.
    let disabled_feed = tmp.path.join("missing-disabled.json");

    save_catalog_sources_at(
        &app_dir,
        vec![
            PluginCatalogSource {
                id: "local-file".to_string(),
                name: "Local File Feed".to_string(),
                url: to_file_url(&file_feed),
                enabled: true,
            },
            PluginCatalogSource {
                id: "http-mock".to_string(),
                name: "Local HTTP Feed".to_string(),
                url: format!("http://127.0.0.1:{port}/catalog.json"),
                enabled: true,
            },
            PluginCatalogSource {
                id: "bad-schema".to_string(),
                name: "Bad Schema Feed".to_string(),
                url: bad_feed.to_string_lossy().into_owned(),
                enabled: true,
            },
            PluginCatalogSource {
                id: "disabled-src".to_string(),
                name: "Disabled Feed".to_string(),
                url: disabled_feed.to_string_lossy().into_owned(),
                enabled: false,
            },
        ],
    )
    .unwrap();

    let settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };

    let result = fetch_catalog_at(&app_dir, None, None, &settings).expect("fetch succeeds");
    let _ = server_handle.join();

    assert_eq!(result.sources.len(), 4);
    assert_eq!(result.errors.len(), 1);
    assert_eq!(result.errors[0].source_id, "bad-schema");
    assert!(result.errors[0].message.contains("schemaVersion"));

    assert_eq!(result.entries.len(), 3);
    let alpha = result.entries.iter().find(|e| e.id == "alpha-tool").unwrap();
    assert!(alpha.installed);
    assert_eq!(alpha.installed_version.as_deref(), Some("1.0.0"));
    assert!(alpha.update_available);
    assert_eq!(alpha.install_kind, PluginCatalogInstallKind::Folder);

    let beta = result.entries.iter().find(|e| e.id == "beta-tool").unwrap();
    assert!(!beta.installed);
    assert!(!beta.update_available);
    assert_eq!(beta.install_kind, PluginCatalogInstallKind::Archive);

    let gamma = result.entries.iter().find(|e| e.id == "gamma-http").unwrap();
    assert!(!gamma.installed);
    assert_eq!(gamma.install_kind, PluginCatalogInstallKind::Git);
    assert_eq!(gamma.git_ref.as_deref(), Some("main"));
}

#[test]
fn installs_and_updates_catalog_entry_from_local_folder_feed() {
    let tmp = TempTestDir::new("install");
    let app_dir = tmp.path.join("roaming");

    let bundles_dir = tmp.path.join("feed_root").join("bundles");
    let v1_bundle = bundles_dir.join("delta-plugin");
    write_sample_plugin(&v1_bundle, "delta-plugin", "1.0.0");

    let feed_path = tmp.path.join("feed_root").join("catalog.json");
    let write_feed = |ver: &str| {
        let feed = serde_json::json!({
            "schemaVersion": 1,
            "plugins": [{
                "id": "delta-plugin",
                "name": "delta-plugin",
                "displayName": "Delta Plugin",
                "description": "Catalog installable plugin",
                "version": ver,
                "installKind": "folder",
                "installLocation": "bundles/delta-plugin"
            }]
        });
        fs::write(&feed_path, serde_json::to_string_pretty(&feed).unwrap()).unwrap();
    };
    write_feed("1.0.0");

    save_catalog_sources_at(
        &app_dir,
        vec![PluginCatalogSource {
            id: "local-cat".to_string(),
            name: "Local Catalog".to_string(),
            url: feed_path.to_string_lossy().into_owned(),
            enabled: true,
        }],
    )
    .unwrap();

    let installed =
        install_catalog_entry_at(&app_dir, "local-cat", "delta-plugin").expect("install v1");
    assert_eq!(installed.dir_id, "delta-plugin");
    assert_eq!(installed.version.as_deref(), Some("1.0.0"));

    let settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };
    let after_install = fetch_catalog_at(&app_dir, None, None, &settings).unwrap();
    assert!(after_install.entries[0].installed);
    assert!(!after_install.entries[0].update_available);

    // Publish v1.3.0 in feed and source bundle, verify updateAvailable flips true then updates cleanly.
    write_sample_plugin(&v1_bundle, "delta-plugin", "1.3.0");
    write_feed("1.3.0");

    let before_update = fetch_catalog_at(&app_dir, None, None, &settings).unwrap();
    assert!(before_update.entries[0].installed);
    assert_eq!(
        before_update.entries[0].installed_version.as_deref(),
        Some("1.0.0")
    );
    assert!(before_update.entries[0].update_available);

    let updated =
        install_catalog_entry_at(&app_dir, "local-cat", "delta-plugin").expect("update v1.3.0");
    assert_eq!(updated.version.as_deref(), Some("1.3.0"));

    let after_update = fetch_catalog_at(&app_dir, None, None, &settings).unwrap();
    assert!(after_update.entries[0].installed);
    assert_eq!(
        after_update.entries[0].installed_version.as_deref(),
        Some("1.3.0")
    );
    assert!(!after_update.entries[0].update_available);
}

#[test]
fn official_catalog_surfaces_google_stitch_uninstalled_and_installs_cleanly() {
    let tmp = TempTestDir::new("official-stitch");
    let app_dir = tmp.path.join("roaming");
    let settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };

    // Clean boot: zero plugins pre-installed, but official catalog source is discoverable.
    let initial_plugins = discover_plugins_at(&app_dir, None, None, &settings);
    assert!(initial_plugins.is_empty(), "zero plugins should be pre-installed");

    let sources = effective_catalog_sources_at(&app_dir, None).expect("resolve effective sources");
    let official = sources
        .iter()
        .find(|s| s.id == OFFICIAL_CATALOG_SOURCE_ID)
        .expect("official catalog source should be present");
    assert!(official.enabled);

    let entries = fetch_single_source(official).expect("fetch official local catalog");
    let mut stitch = entries
        .into_iter()
        .find(|e| e.id == "google-stitch")
        .expect("google-stitch should be listed in official catalog");
    apply_installed_parity(&mut stitch, &initial_plugins);
    assert!(!stitch.installed, "google-stitch must start uninstalled by default");
    assert_eq!(stitch.install_kind, PluginCatalogInstallKind::Archive);

    let installed =
        install_catalog_entry_at(&app_dir, OFFICIAL_CATALOG_SOURCE_ID, "google-stitch")
            .expect("google-stitch should install cleanly from zip archive");
    assert_eq!(installed.dir_id, "google-stitch");
    assert_eq!(installed.name, "google-stitch");
    assert_eq!(installed.version.as_deref(), Some("1.0.0"));
    assert!(installed.mcp_servers.iter().any(|s| s.server_name == "stitch"));
    assert!(installed.skills.iter().any(|s| s.id == "stitch-ui-design"));
}

#[test]
fn parses_category_and_config_schema_and_migrates_legacy_credentials_on_install() {
    use crate::plugin_runtime::registry::load_plugin_config_values;
    use crate::plugins::{save_configs_to_disk, PluginConfig};
    use std::collections::HashMap;

    let tmp = TempTestDir::new("category-schema-migrate");
    let app_dir = tmp.path.join("roaming");
    fs::create_dir_all(&app_dir).unwrap();

    // Pre-populate legacy plugins_config.json for `linear`.
    let mut legacy_configs = HashMap::new();
    legacy_configs.insert(
        "linear".to_string(),
        PluginConfig {
            api_key: Some("lin_api_legacy_secret".to_string()),
            endpoint: None,
            read_only: None,
            account: None,
            custom_port: None,
            enabled_providers: None,
        },
    );
    save_configs_to_disk(&app_dir.join("plugins_config.json"), &legacy_configs).unwrap();

    // Create a local plugin bundle with category + configSchema.
    let bundle_dir = tmp.path.join("feed_root").join("bundles").join("linear");
    fs::create_dir_all(&bundle_dir).unwrap();
    let manifest = serde_json::json!({
        "name": "linear",
        "displayName": "Linear",
        "description": "Linear issue tracking MCP connector.",
        "version": "1.0.0",
        "category": "productivity",
        "configSchema": [
            {
                "key": "LINEAR_API_KEY",
                "label": "Linear API Key",
                "secret": true,
                "required": true
            }
        ]
    });
    fs::write(
        bundle_dir.join("plugin.json"),
        serde_json::to_string_pretty(&manifest).unwrap(),
    )
    .unwrap();

    let feed_path = tmp.path.join("feed_root").join("catalog.json");
    let feed = serde_json::json!({
        "schemaVersion": 1,
        "plugins": [{
            "id": "linear",
            "name": "linear",
            "displayName": "Linear",
            "description": "Linear issue tracking MCP connector.",
            "version": "1.0.0",
            "category": "productivity",
            "configSchema": [{
                "key": "LINEAR_API_KEY",
                "label": "Linear API Key",
                "secret": true,
                "required": true
            }],
            "installKind": "folder",
            "installLocation": "bundles/linear"
        }]
    });
    fs::write(&feed_path, serde_json::to_string_pretty(&feed).unwrap()).unwrap();

    save_catalog_sources_at(
        &app_dir,
        vec![PluginCatalogSource {
            id: "local-cat".to_string(),
            name: "Local Catalog".to_string(),
            url: feed_path.to_string_lossy().into_owned(),
            enabled: true,
        }],
    )
    .unwrap();

    let settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };
    let fetched = fetch_catalog_at(&app_dir, None, None, &settings).unwrap();
    let entry = fetched.entries.iter().find(|e| e.id == "linear").unwrap();
    assert_eq!(entry.category.as_deref(), Some("productivity"));
    assert_eq!(entry.config_schema.len(), 1);
    assert_eq!(entry.config_schema[0].key, "LINEAR_API_KEY");

    let installed =
        install_catalog_entry_at(&app_dir, "local-cat", "linear").expect("install linear");
    assert!(
        installed.missing_required_config.is_empty(),
        "migrated legacy API key should satisfy required LINEAR_API_KEY"
    );
    let runtime_vals = load_plugin_config_values(&app_dir.join("plugin_data").join("linear"));
    assert_eq!(
        runtime_vals.get("LINEAR_API_KEY").map(String::as_str),
        Some("lin_api_legacy_secret")
    );
}

#[test]
fn bundled_offline_catalog_contains_verified_plugins_with_logos_and_sha256() {
    let source = PluginCatalogSource {
        id: OFFICIAL_CATALOG_SOURCE_ID.to_string(),
        name: OFFICIAL_CATALOG_SOURCE_NAME.to_string(),
        url: OFFICIAL_CATALOG_REMOTE_URL.to_string(),
        enabled: true,
    };
    let entries =
        parse_bundled_offline_catalog(&source).expect("bundled offline snapshot should parse");
    assert!(
        entries.len() >= 19,
        "expected at least 19 verified plugins in bundled offline catalog, got {}",
        entries.len()
    );
    for entry in &entries {
        assert!(
            entry.sha256.as_deref().is_some_and(|h| h.len() == 64),
            "plugin '{}' must include a 64-hex sha256",
            entry.id
        );
        assert!(
            entry.logo_data_uri.is_some() || entry.logo_url.is_some(),
            "plugin '{}' must include a brand logo",
            entry.id
        );
        assert!(
            entry.transport.is_some(),
            "plugin '{}' must declare a transport",
            entry.id
        );
    }
}

#[test]
fn official_source_falls_back_to_bundled_offline_catalog_when_unreachable() {
    let tmp = TempTestDir::new("offline-fallback");
    let app_dir = tmp.path.join("roaming");
    save_catalog_sources_at(
        &app_dir,
        vec![PluginCatalogSource {
            id: OFFICIAL_CATALOG_SOURCE_ID.to_string(),
            name: OFFICIAL_CATALOG_SOURCE_NAME.to_string(),
            url: tmp
                .path
                .join("does-not-exist-catalog.json")
                .to_string_lossy()
                .into_owned(),
            enabled: true,
        }],
    )
    .unwrap();

    let settings = PluginRuntimeSettings {
        enable_shared_system_roots: false,
        extra_plugin_dirs: Vec::new(),
        auto_start_ui_sidecars: false,
    };
    let result = fetch_catalog_at(&app_dir, None, None, &settings)
        .expect("fetch should succeed via offline fallback");
    assert!(result.offline_fallback);
    assert!(result.errors.is_empty());
    assert!(result.entries.len() >= 19);
    assert!(result.entries.iter().any(|e| e.id == "google-stitch"));
    assert!(result.entries.iter().any(|e| e.id == "github"));
}

#[test]
fn archive_install_enforces_sha256_integrity_check() {
    let tmp = TempTestDir::new("sha256-check");
    let app_dir = tmp.path.join("roaming");
    let fake_zip = tmp.path.join("broken.zip");
    fs::write(&fake_zip, b"not-even-a-zip-but-has-hash").unwrap();

    let bad_hash = "0".repeat(64);
    let err = verify_archive_sha256(&fake_zip, Some(&bad_hash))
        .expect_err("mismatched sha256 must fail loudly");
    assert!(err.contains("SHA-256 checksum mismatch"));

    let malformed_err = verify_archive_sha256(&fake_zip, Some("not-a-valid-sha"))
        .expect_err("malformed sha256 must fail loudly");
    assert!(malformed_err.contains("invalid SHA-256"));

    let missing_err = verify_archive_sha256(&fake_zip, None)
        .expect_err("missing sha256 must fail closed");
    assert!(missing_err.contains("missing a required SHA-256"));

    let empty_err = verify_archive_sha256(&fake_zip, Some("   "))
        .expect_err("empty sha256 must fail closed");
    assert!(empty_err.contains("missing a required SHA-256"));

    assert!(validate_remote_url("http://evil.example.com/plugin.zip").is_err());
    assert!(validate_remote_url("http://localhost.evil.com/plugin.zip").is_err());
    assert!(validate_remote_url("https://example.com/plugin.zip").is_ok());
    assert!(validate_remote_url("http://127.0.0.1:8080/catalog.json").is_ok());

    let expected = compute_sha256_hex(b"not-even-a-zip-but-has-hash");
    verify_archive_sha256(&fake_zip, Some(&expected))
        .expect("matching sha256 should succeed");

    // End-to-end catalog install aborts before extraction when sha256 mismatches.
    let feed_path = tmp.path.join("sha-feed.json");
    let feed = serde_json::json!({
        "schemaVersion": 1,
        "plugins": [{
            "id": "tampered-plugin",
            "name": "tampered-plugin",
            "displayName": "Tampered",
            "description": "Tampered bundle test",
            "version": "1.0.0",
            "installKind": "archive",
            "installLocation": fake_zip.to_string_lossy(),
            "sha256": bad_hash
        }]
    });
    fs::write(&feed_path, serde_json::to_string_pretty(&feed).unwrap()).unwrap();
    save_catalog_sources_at(
        &app_dir,
        vec![PluginCatalogSource {
            id: "sha-feed".to_string(),
            name: "SHA Feed".to_string(),
            url: feed_path.to_string_lossy().into_owned(),
            enabled: true,
        }],
    )
    .unwrap();

    let install_err = install_catalog_entry_at(&app_dir, "sha-feed", "tampered-plugin")
        .expect_err("tampered archive install must be aborted");
    assert!(install_err.contains("SHA-256 checksum mismatch"));
}
