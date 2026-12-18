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

fn build_minimal_zip_with_cd_entry(
    total_entries_override: Option<u16>,
    uncompressed_size: u32,
    gp_flag: u16,
    entry_name: &str,
) -> Vec<u8> {
    let mut cd = Vec::new();
    cd.extend_from_slice(&[0x50, 0x4b, 0x01, 0x02]); // CD signature
    cd.extend_from_slice(&0u16.to_le_bytes()); // version made by
    cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
    cd.extend_from_slice(&gp_flag.to_le_bytes()); // gp flag
    cd.extend_from_slice(&0u16.to_le_bytes()); // compression
    cd.extend_from_slice(&0u16.to_le_bytes()); // mod time
    cd.extend_from_slice(&0u16.to_le_bytes()); // mod date
    cd.extend_from_slice(&0u32.to_le_bytes()); // crc32
    cd.extend_from_slice(&0u32.to_le_bytes()); // compressed size
    cd.extend_from_slice(&uncompressed_size.to_le_bytes()); // uncompressed size
    cd.extend_from_slice(&(entry_name.len() as u16).to_le_bytes()); // fname len
    cd.extend_from_slice(&0u16.to_le_bytes()); // extra len
    cd.extend_from_slice(&0u16.to_le_bytes()); // comment len
    cd.extend_from_slice(&0u16.to_le_bytes()); // disk start
    cd.extend_from_slice(&0u16.to_le_bytes()); // internal attr
    cd.extend_from_slice(&0u32.to_le_bytes()); // external attr
    cd.extend_from_slice(&0u32.to_le_bytes()); // local header offset
    cd.extend_from_slice(entry_name.as_bytes());

    let cd_size = cd.len() as u32;
    let mut out = cd;
    out.extend_from_slice(&[0x50, 0x4b, 0x05, 0x06]); // EOCD signature
    out.extend_from_slice(&0u16.to_le_bytes()); // disk
    out.extend_from_slice(&0u16.to_le_bytes()); // cd start disk
    let entries = total_entries_override.unwrap_or(1);
    out.extend_from_slice(&entries.to_le_bytes()); // disk entries
    out.extend_from_slice(&entries.to_le_bytes()); // total entries
    out.extend_from_slice(&cd_size.to_le_bytes()); // cd size
    out.extend_from_slice(&0u32.to_le_bytes()); // cd offset
    out.extend_from_slice(&0u16.to_le_bytes()); // comment len
    out
}

#[test]
fn validate_zip_entries_rejects_zip64_sentinel_and_zip_bomb() {
    let temp = std::env::temp_dir().join(format!("kite-zip-sec-{}", Uuid::new_v4()));
    fs::create_dir_all(&temp).unwrap();

    let zip64_path = temp.join("zip64.zip");
    fs::write(
        &zip64_path,
        build_minimal_zip_with_cd_entry(Some(u16::MAX), 10, 0, "plugin.json"),
    )
    .unwrap();
    let err = validate_zip_entries(&zip64_path).expect_err("Zip64 sentinel must be rejected");
    assert!(err.contains("Zip64"));

    let bomb_path = temp.join("bomb.zip");
    fs::write(
        &bomb_path,
        build_minimal_zip_with_cd_entry(None, (256 * 1024 * 1024) + 1, 0, "big.bin"),
    )
    .unwrap();
    let bomb_err =
        validate_zip_entries(&bomb_path).expect_err("Oversized uncompressed zip must fail");
    assert!(bomb_err.contains("256 MiB"));

    let enc_path = temp.join("enc.zip");
    fs::write(
        &enc_path,
        build_minimal_zip_with_cd_entry(None, 10, 0x0001, "secret.txt"),
    )
    .unwrap();
    let enc_err = validate_zip_entries(&enc_path).expect_err("Encrypted entry must fail");
    assert!(enc_err.contains("encrypted"));

    let _ = fs::remove_dir_all(&temp);
}
