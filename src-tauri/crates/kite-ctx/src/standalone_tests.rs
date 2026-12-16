use tempfile::TempDir;

use super::*;
use crate::ctx_mcp::CtxMcpToolset;
use crate::harness::types::HarnessHost;

#[test]
fn detects_standalone_vs_desktop_binary_modes_and_preserves_desktop_prefix() {
    assert_eq!(detect_binary_mode("kite"), CliBinaryMode::KiteSubcommand);
    assert_eq!(detect_binary_mode("C:\\bin\\kite.exe"), CliBinaryMode::KiteSubcommand);
    assert_eq!(detect_binary_mode("kite-ctx"), CliBinaryMode::StandaloneBinary);
    assert_eq!(detect_binary_mode("/usr/local/bin/kite-ctx"), CliBinaryMode::StandaloneBinary);
    assert_eq!(detect_binary_mode("C:\\tools\\kite-ctx.exe"), CliBinaryMode::StandaloneBinary);

    // Desktop behavior stays byte-identical
    assert_eq!(format_ctx_sub_args("kite", "session-start"), "ctx session-start");
    assert_eq!(format_ctx_argv("kite", &["memory-mcp"]), vec!["ctx", "memory-mcp"]);
    assert_eq!(
        rewrite_hook_command_for_bin("cargo test -p kite-ctx", "kite"),
        Some("kite ctx exec -- cargo test -p kite-ctx".to_string())
    );

    // Standalone binary drops the redundant `ctx` subcommand prefix
    assert_eq!(format_ctx_sub_args("kite-ctx", "session-start"), "session-start");
    assert_eq!(format_ctx_argv("kite-ctx", &["memory-mcp"]), vec!["memory-mcp"]);
    assert_eq!(
        rewrite_hook_command_for_bin("cargo test -p kite-ctx", "kite-ctx"),
        Some("kite-ctx exec -- cargo test -p kite-ctx".to_string())
    );
    assert_eq!(
        rewrite_hook_command_for_bin("kite-ctx exec -- cargo test", "kite-ctx"),
        None,
        "already-wrapped standalone commands must never double-wrap"
    );

    // Hook payload rewriting emits standalone command without Kite Desktop installed
    let claude_payload = r#"{"tool_name":"Bash","tool_input":{"command":"git diff --stat"}}"#;
    let standalone_out = evaluate_hook_input_for_bin(
        Some(crate::hooks::AgentTarget::Claude),
        claude_payload,
        None,
        "kite-ctx",
    )
    .unwrap();
    assert!(standalone_out.contains("kite-ctx exec -- git diff --stat"));
    assert!(!standalone_out.contains("kite ctx exec"));
}

#[test]
fn host_delivery_matrix_assigns_optimal_tiers_across_all_hosts() {
    let tmp = TempDir::new().unwrap();
    std::fs::create_dir_all(tmp.path().join(".claude")).unwrap();
    std::fs::create_dir_all(tmp.path().join(".codex")).unwrap();

    let matrix = build_host_delivery_matrix(tmp.path(), "kite-ctx");
    assert_eq!(matrix.len(), HarnessHost::ALL.len() + 1);

    let claude = matrix.iter().find(|p| p.host == "claude").unwrap();
    assert!(claude.installed);
    assert_eq!(claude.optimal_tier, HostDeliveryTier::NativePlugin);
    assert!(claude.estimated_turn0_tokens_optimal < claude.estimated_turn0_tokens_with_core_mcp);

    let codex = matrix.iter().find(|p| p.host == "codex").unwrap();
    assert!(codex.installed);
    assert_eq!(codex.optimal_tier, HostDeliveryTier::LifecycleHooks);

    let generic = matrix.iter().find(|p| p.host == "generic-mcp").unwrap();
    assert_eq!(generic.optimal_tier, HostDeliveryTier::CompactMcpFallback);
}

#[test]
fn exports_native_plugins_for_claude_opencode_and_antigravity() {
    let tmp = TempDir::new().unwrap();

    let claude_out = tmp.path().join("claude-plugin");
    let claude_rep =
        export_native_plugin(HarnessHost::Claude, &claude_out, "kite-ctx", true, CtxMcpToolset::Core)
            .unwrap();
    assert!(claude_out.join(".claude-plugin/plugin.json").is_file());
    assert!(claude_out.join(".claude-plugin/marketplace.json").is_file());
    assert!(claude_out.join("hooks/hooks.json").is_file());
    assert!(claude_out.join("skills/kite-ctx/SKILL.md").is_file());
    assert!(claude_out.join(".mcp.json").is_file());
    assert!(claude_rep.files.len() >= 5);
    let hooks_raw = std::fs::read_to_string(claude_out.join("hooks/hooks.json")).unwrap();
    assert!(hooks_raw.contains("kite-ctx hook-rewrite --agent claude"));
    assert!(!hooks_raw.contains("kite ctx "));

    let oc_out = tmp.path().join("opencode-plugin");
    export_native_plugin(HarnessHost::OpenCode, &oc_out, "kite-ctx", false, CtxMcpToolset::Core)
        .unwrap();
    let oc_ts = std::fs::read_to_string(oc_out.join("plugins/kite-ctx.ts")).unwrap();
    assert!(oc_ts.contains("const KITE_CTX_BIN = \"kite-ctx\""));
    assert!(oc_ts.contains("windowsHide: true"));

    let agy_out = tmp.path().join("agy-plugin");
    export_native_plugin(HarnessHost::Antigravity, &agy_out, "kite-ctx", true, CtxMcpToolset::Core)
        .unwrap();
    assert!(agy_out.join("plugin.json").is_file());
    assert!(agy_out.join("hooks.json").is_file());
    assert!(agy_out.join("rules/kite-ctx.md").is_file());
    assert!(agy_out.join("mcp_config.json").is_file());
}

#[test]
fn wires_compact_mcp_across_json_opencode_and_codex_toml_idempotently() {
    let tmp = TempDir::new().unwrap();
    std::fs::create_dir_all(tmp.path().join(".codex")).unwrap();
    std::fs::create_dir_all(tmp.path().join(".cursor")).unwrap();
    std::fs::create_dir_all(tmp.path().join(".config/opencode")).unwrap();

    // Codex TOML
    let (codex_path, changed1) =
        wire_ctx_mcp_for_host(HarnessHost::Codex, tmp.path(), "kite-ctx", CtxMcpToolset::Core, false)
            .unwrap();
    assert!(changed1);
    let (_, changed2) =
        wire_ctx_mcp_for_host(HarnessHost::Codex, tmp.path(), "kite-ctx", CtxMcpToolset::Core, false)
            .unwrap();
    assert!(!changed2, "second wire must be idempotent");
    let toml_raw = std::fs::read_to_string(codex_path).unwrap();
    assert!(toml_raw.contains("[mcp_servers.kite-ctx]"));
    assert!(toml_raw.contains(r#"args = ["mcp", "--tools", "core"]"#));
    assert!(host_has_kite_ctx_mcp(HarnessHost::Codex, tmp.path()));

    // Cursor JSON
    let (cursor_path, _) =
        wire_ctx_mcp_for_host(HarnessHost::Cursor, tmp.path(), "kite-ctx", CtxMcpToolset::Core, false)
            .unwrap();
    let cursor_raw = std::fs::read_to_string(cursor_path).unwrap();
    assert!(cursor_raw.contains("\"kite-ctx\""));
    assert!(host_has_kite_ctx_mcp(HarnessHost::Cursor, tmp.path()));

    // OpenCode JSON
    let (oc_path, _) =
        wire_ctx_mcp_for_host(HarnessHost::OpenCode, tmp.path(), "kite-ctx", CtxMcpToolset::Core, false)
            .unwrap();
    let oc_raw = std::fs::read_to_string(oc_path).unwrap();
    assert!(oc_raw.contains("\"type\": \"local\""));
    assert!(host_has_kite_ctx_mcp(HarnessHost::OpenCode, tmp.path()));
}
