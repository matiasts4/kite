use super::*;

#[test]
fn opencode_mcp_discovery_parses_local_remote_and_disabled_entries() {
    let temp_home = std::env::temp_dir().join(format!(
        "kite-opencode-mcp-test-{}",
        uuid::Uuid::new_v4()
    ));
    let opencode_dir = temp_home.join(".config").join("opencode");
    std::fs::create_dir_all(&opencode_dir).expect("create temp opencode dir");
    let opencode_cfg = json!({
        "mcp": {
            "kite-tasks": {
                "type": "local",
                "command": ["kite", "mcp", "tasks"],
                "enabled": true
            },
            "remote-ctx": {
                "type": "remote",
                "url": "https://mcp.example.com/sse",
                "enabled": false
            },
            "default-enabled": {
                "type": "local",
                "command": ["npx", "-y", "@example/mcp"]
            },
            "servers": {
                "nested-codegraph": {
                    "type": "local",
                    "command": ["codegraph", "serve", "--mcp"],
                    "disabled": false
                }
            }
        }
    });
    std::fs::write(
        opencode_dir.join("opencode.json"),
        serde_json::to_string_pretty(&opencode_cfg).unwrap(),
    )
    .expect("write opencode.json");

    let res = list_provider_mcp_servers_with_home(&temp_home, Some(json!({ "provider": "opencode" })));
    let providers = res["providers"].as_array().expect("providers array");
    let opencode = providers
        .iter()
        .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("opencode"))
        .expect("opencode provider");
    let opencode_servers = opencode["servers"].as_array().expect("opencode servers");
    assert_eq!(opencode_servers.len(), 4);
    assert!(!opencode_servers.iter().any(|s| s["name"] == "servers"));
    assert!(opencode_servers.iter().any(|s| s["name"] == "nested-codegraph"));

    let kite_tasks = opencode_servers
        .iter()
        .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("kite-tasks"))
        .expect("kite-tasks server");
    assert_eq!(kite_tasks["id"], "mcp:opencode:kite-tasks");
    assert_eq!(kite_tasks["transport"], "kite");
    assert_eq!(kite_tasks["status"], "configured");
    assert_eq!(kite_tasks["enabled"], true);

    let remote_ctx = opencode_servers
        .iter()
        .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("remote-ctx"))
        .expect("remote-ctx server");
    assert_eq!(remote_ctx["id"], "mcp:opencode:remote-ctx");
    assert_eq!(remote_ctx["transport"], "https://mcp.example.com/sse");
    assert_eq!(remote_ctx["status"], "disabled");
    assert_eq!(remote_ctx["enabled"], false);

    let default_enabled = opencode_servers
        .iter()
        .find(|s| s.get("name").and_then(|v| v.as_str()) == Some("default-enabled"))
        .expect("default-enabled server");
    assert_eq!(default_enabled["status"], "configured");
    assert_eq!(default_enabled["enabled"], true);

    let filtered = res["servers"].as_array().expect("filtered servers");
    assert!(filtered.iter().any(|s| s["id"] == "mcp:opencode:kite-tasks"));
    assert!(filtered.iter().any(|s| s["id"] == "mcp:kite:kite-tasks"));

    let _ = std::fs::remove_dir_all(&temp_home);
}

#[test]
fn plugin_mcp_servers_merge_dedup_and_pass_provider_filter() {
    let temp_home = std::env::temp_dir().join(format!(
        "kite-plugin-mcp-acct-test-{}",
        uuid::Uuid::new_v4()
    ));
    std::fs::create_dir_all(&temp_home).expect("create temp home");

    let plugin_entries = vec![
        json!({
            "id": "mcp:kite:kite-tasks",
            "name": "kite-tasks",
            "provider": "kite",
            "providerLabel": "Extension",
            "transport": "stdio",
            "status": "configured",
            "builtin": false,
            "pluginId": "dup",
            "description": "Duplicate id should be skipped"
        }),
        json!({
            "id": "android-cli_adb",
            "name": "adb",
            "provider": "kite",
            "providerLabel": "Extension",
            "transport": "stdio",
            "status": "configured",
            "builtin": false,
            "pluginId": "android-cli",
            "description": "Extension 'Android CLI' stdio MCP server (adb-mcp)"
        }),
    ];

    let res = list_provider_mcp_servers_with_home_and_plugins(
        &temp_home,
        Some(json!({ "provider": "codex" })),
        plugin_entries,
    );
    let providers = res["providers"].as_array().expect("providers array");
    let plugins_prov = providers
        .iter()
        .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("plugins"))
        .expect("plugins provider entry");
    let prov_servers = plugins_prov["servers"].as_array().expect("plugins servers");
    assert_eq!(prov_servers.len(), 1);
    assert_eq!(prov_servers[0]["id"], "android-cli_adb");

    let all_servers = res["allServers"].as_array().expect("allServers array");
    assert_eq!(
        all_servers
            .iter()
            .filter(|s| s["id"] == "mcp:kite:kite-tasks")
            .count(),
        1
    );
    assert!(all_servers.iter().any(|s| s["id"] == "android-cli_adb"));

    let filtered = res["servers"].as_array().expect("filtered servers");
    assert!(filtered.iter().any(|s| s["id"] == "android-cli_adb"));

    // Without plugin servers, "plugins" provider entry is omitted.
    let empty_res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, vec![]);
    let empty_providers = empty_res["providers"].as_array().unwrap();
    assert!(!empty_providers
        .iter()
        .any(|p| p.get("provider").and_then(|v| v.as_str()) == Some("plugins")));

    let _ = std::fs::remove_dir_all(&temp_home);
}

#[test]
fn antigravity_discovery_filters_hashed_session_caches_and_deduplicates_plugins() {
    let temp_home = std::env::temp_dir().join(format!(
        "kite-agy-dedup-acct-test-{}",
        uuid::Uuid::new_v4()
    ));
    let mcp_cache = temp_home.join(".gemini").join("antigravity-cli").join("mcp");
    let plugins_root = temp_home.join(".gemini").join("config").join("plugins");

    // 10 hashed kite-dispatch_<8hex> + 5 hashed gentle-ai-engram_engram_<8hex>
    for i in 0..10 {
        let dir = mcp_cache.join(format!("kite-dispatch_3619f33{i}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("kite_batch_search.json"), "{}").unwrap();
    }
    for i in 0..5 {
        let dir = mcp_cache.join(format!("gentle-ai-engram_engram_5e5cd47{i}"));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("mem_search.json"), "{}").unwrap();
    }

    // Doubled kite-dispatch_kite-dispatch schema + bare engram + context7
    let doubled_dispatch = mcp_cache.join("kite-dispatch_kite-dispatch");
    std::fs::create_dir_all(&doubled_dispatch).unwrap();
    std::fs::write(doubled_dispatch.join("kite_batch_search.json"), "{}").unwrap();
    std::fs::write(doubled_dispatch.join("kite_outline.json"), "{}").unwrap();

    let bare_engram = mcp_cache.join("engram");
    std::fs::create_dir_all(&bare_engram).unwrap();
    std::fs::write(bare_engram.join("mem_save.json"), "{}").unwrap();
    std::fs::write(bare_engram.join("mem_search.json"), "{}").unwrap();

    let context7_dir = mcp_cache.join("context7");
    std::fs::create_dir_all(&context7_dir).unwrap();
    std::fs::write(context7_dir.join("query-docs.json"), "{}").unwrap();

    // Stale unconfigured schema cache directory must NOT be promoted as a live server
    let stale_cache_dir = mcp_cache.join("stale_removed_mcp");
    std::fs::create_dir_all(&stale_cache_dir).unwrap();
    std::fs::write(stale_cache_dir.join("legacy_tool.json"), "{}").unwrap();

    // Real Antigravity mcp_config.json with context7
    let cfg_root = temp_home.join(".gemini").join("config");
    std::fs::create_dir_all(&cfg_root).unwrap();
    std::fs::write(
        cfg_root.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "context7": { "serverUrl": "https://mcp.context7.com/mcp" }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    // Plugin configs: gentle-ai-engram (engram), supabase (mcp), kite-dispatch (kite-dispatch)
    let engram_plugin = plugins_root.join("gentle-ai-engram");
    std::fs::create_dir_all(&engram_plugin).unwrap();
    std::fs::write(
        engram_plugin.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "engram": { "command": "engram.exe", "args": ["mcp"] },
                "disabled-tool": { "command": "x", "disabled": true }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let supabase_plugin = plugins_root.join("supabase");
    std::fs::create_dir_all(&supabase_plugin).unwrap();
    std::fs::write(
        supabase_plugin.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "mcp": { "type": "http", "url": "https://mcp.supabase.com/mcp" }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    let dispatch_plugin = plugins_root.join("kite-dispatch");
    std::fs::create_dir_all(&dispatch_plugin).unwrap();
    std::fs::write(
        dispatch_plugin.join("mcp_config.json"),
        serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "kite-dispatch": { "type": "http", "url": "http://127.0.0.1:45210/mcp" }
            }
        }))
        .unwrap(),
    )
    .unwrap();

    assert!(is_hashed_acp_session_cache_name("kite-dispatch_3619f333"));
    assert!(is_hashed_acp_session_cache_name("gentle-ai-engram_engram_5e5cd478"));
    assert!(!is_hashed_acp_session_cache_name("gentle-ai-engram_engram"));
    assert!(!is_hashed_acp_session_cache_name("_12345678"));
    assert!(!is_hashed_acp_session_cache_name("context7"));

    let plugin_entries = vec![
        json!({
            "id": "gentle-ai-engram_engram",
            "name": "engram",
            "provider": "kite",
            "providerLabel": "Extension",
            "transport": "stdio",
            "status": "configured",
            "builtin": false,
            "pluginId": "gentle-ai-engram",
            "tools": []
        }),
        json!({
            "id": "supabase_mcp",
            "name": "mcp",
            "provider": "kite",
            "providerLabel": "Extension",
            "transport": "http",
            "status": "configured",
            "builtin": false,
            "pluginId": "supabase",
            "tools": []
        }),
        json!({
            "id": "android-cli_adb",
            "name": "adb",
            "provider": "kite",
            "providerLabel": "Extension",
            "transport": "stdio",
            "status": "configured",
            "builtin": false,
            "pluginId": "android-cli",
            "tools": []
        }),
    ];

    let res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, plugin_entries);
    let all_servers = res["allServers"].as_array().unwrap();

    // 0 hashed entries
    assert!(!all_servers.iter().any(|s| {
        let name = s["name"].as_str().unwrap_or("");
        is_hashed_acp_session_cache_name(name)
    }));

    // Exactly 1 kite-dispatch (builtin Kite Native, enriched from collapsed schema)
    let dispatches: Vec<&Value> = all_servers
        .iter()
        .filter(|s| s["name"] == "kite-dispatch")
        .collect();
    assert_eq!(dispatches.len(), 1);
    assert_eq!(dispatches[0]["id"], "mcp:kite:kite-dispatch");
    assert_eq!(dispatches[0]["builtin"], true);
    assert_eq!(dispatches[0]["toolCount"], 2);

    // Exactly 1 gentle-ai-engram_engram (with pluginId merged and tools from bare engram schema), 0 bare engram
    let engrams: Vec<&Value> = all_servers
        .iter()
        .filter(|s| s["name"].as_str().unwrap_or("").contains("engram"))
        .collect();
    assert_eq!(engrams.len(), 1);
    assert_eq!(engrams[0]["id"], "mcp:antigravity:gentle-ai-engram_engram");
    assert_eq!(engrams[0]["pluginId"], "gentle-ai-engram");
    assert_eq!(engrams[0]["toolCount"], 2);

    // Exactly 1 supabase_mcp (with pluginId merged)
    let supabases: Vec<&Value> = all_servers
        .iter()
        .filter(|s| s["name"] == "supabase_mcp")
        .collect();
    assert_eq!(supabases.len(), 1);
    assert_eq!(supabases[0]["id"], "mcp:antigravity:supabase_mcp");
    assert_eq!(supabases[0]["pluginId"], "supabase");

    // Exactly 1 context7
    let ctx7s: Vec<&Value> = all_servers
        .iter()
        .filter(|s| s["name"] == "context7")
        .collect();
    assert_eq!(ctx7s.len(), 1);
    assert_eq!(ctx7s[0]["id"], "mcp:antigravity:context7");
    assert_eq!(ctx7s[0]["toolCount"], 1);

    // Non-overlapping plugin server still present under plugins
    assert_eq!(
        all_servers
            .iter()
            .filter(|s| s["id"] == "android-cli_adb")
            .count(),
        1
    );
    // disabled-tool and unconfigured stale schema cache skipped
    assert!(!all_servers
        .iter()
        .any(|s| s["name"].as_str().unwrap_or("").contains("disabled-tool")));
    assert!(!all_servers
        .iter()
        .any(|s| s["name"].as_str().unwrap_or("") == "stale_removed_mcp"));

    let _ = std::fs::remove_dir_all(&temp_home);
}

#[test]
fn codex_mcp_discovery_deduplicates_duplicate_sections_and_skips_disabled() {
    let temp_home = std::env::temp_dir().join(format!(
        "kite-codex-mcp-dedup-test-{}",
        uuid::Uuid::new_v4()
    ));
    let codex_dir = temp_home.join(".codex");
    std::fs::create_dir_all(&codex_dir).expect("create temp codex dir");
    let codex_toml = r#"[mcp_servers.project-board]
command = "npx"
args = ["-y", "project-board"]

[mcp_servers.project-board.tools.get_dashboard]
approval_mode = "approve"

[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.context7]
url = "https://mcp.context7.com/mcp"

[mcp_servers.disabled_srv]
command = "node"
enabled = false

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:49674/mcp"

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:60670/mcp"

[mcp_servers.kite-dispatch]
url = "http://127.0.0.1:65150/mcp"
"#;
    std::fs::write(codex_dir.join("config.toml"), codex_toml).expect("write config.toml");

    let grok_dir = temp_home.join(".grok");
    std::fs::create_dir_all(&grok_dir).expect("create temp grok dir");
    std::fs::write(
        grok_dir.join("config.toml"),
        "[mcp_servers.kite-memory]\ncommand = \"kite\"\nargs = [\"ctx\", \"memory-mcp\"]\nenabled = true\n\n[mcp_servers.disabled_grok]\ncommand = \"x\"\nenabled = false\n",
    )
    .expect("write grok config.toml");

    let res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, vec![]);
    let providers = res["providers"].as_array().expect("providers array");
    let codex = providers
        .iter()
        .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("codex"))
        .expect("codex provider");
    let codex_servers = codex["servers"].as_array().expect("codex servers");

    assert_eq!(
        codex_servers.len(),
        2,
        "expected only unique enabled non-builtin Codex servers (project-board, context7), got: {:?}",
        codex_servers
    );
    assert!(codex_servers.iter().any(|s| s["name"] == "project-board"));
    assert!(codex_servers.iter().any(|s| s["name"] == "context7" && s["transport"] == "http"));
    assert!(!codex_servers.iter().any(|s| s["name"] == "disabled_srv"));
    assert!(!codex_servers.iter().any(|s| s["name"] == "kite-dispatch"));

    let grok = providers
        .iter()
        .find(|p| p.get("provider").and_then(|v| v.as_str()) == Some("grok"))
        .expect("grok provider");
    let grok_servers = grok["servers"].as_array().expect("grok servers");
    assert_eq!(grok_servers.len(), 1);
    assert_eq!(grok_servers[0]["name"], "kite-memory");

    // Global allServers should still have exactly 1 built-in kite-dispatch
    let all_servers = res["allServers"].as_array().unwrap();
    assert_eq!(
        all_servers
            .iter()
            .filter(|s| s["name"] == "kite-dispatch")
            .count(),
        1
    );

    let _ = std::fs::remove_dir_all(&temp_home);
}

#[test]
fn post_cutover_stale_antigravity_schema_caches_never_resurface_removed_servers() {
    let temp_home = std::env::temp_dir().join(format!(
        "kite-agy-post-cutover-test-{}",
        uuid::Uuid::new_v4()
    ));
    let mcp_cache = temp_home.join(".gemini").join("antigravity-cli").join("mcp");
    let cfg_dir = temp_home.join(".gemini").join("config");
    let plugin_dir = cfg_dir.join("plugins").join("gentle-ai-engram");
    std::fs::create_dir_all(mcp_cache.join("engram")).unwrap();
    std::fs::create_dir_all(mcp_cache.join("gentle-ai-engram_engram")).unwrap();
    std::fs::create_dir_all(mcp_cache.join("kite-memory")).unwrap();
    std::fs::create_dir_all(&plugin_dir).unwrap();

    std::fs::write(mcp_cache.join("engram").join("mem_search.json"), "{}").unwrap();
    std::fs::write(
        mcp_cache.join("gentle-ai-engram_engram").join("mem_save.json"),
        "{}",
    )
    .unwrap();
    std::fs::write(mcp_cache.join("kite-memory").join("mem_search.json"), "{}").unwrap();

    // Empty plugin mcp_config.json after cutover + kite-memory configured in mcp_config.json
    std::fs::write(plugin_dir.join("mcp_config.json"), r#"{"mcpServers":{}}"#).unwrap();
    std::fs::write(
        cfg_dir.join("mcp_config.json"),
        r#"{"mcpServers":{"kite-memory":{"command":"kite","args":["ctx","memory-mcp"]}}}"#,
    )
    .unwrap();

    let res = list_provider_mcp_servers_with_home_and_plugins(&temp_home, None, vec![]);
    let all_servers = res["allServers"].as_array().unwrap();

    assert!(all_servers
        .iter()
        .any(|s| s["name"] == "kite-memory" && s["toolCount"] == 1));
    assert!(!all_servers.iter().any(|s| {
        s["name"]
            .as_str()
            .unwrap_or("")
            .to_ascii_lowercase()
            .contains("engram")
    }));

    let _ = std::fs::remove_dir_all(&temp_home);
}
