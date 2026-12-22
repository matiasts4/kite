//! 8-host configuration adapters for the Kite Multi-Host Harness Manager.
//!
//! Purely computes desired file states without writing to disk; transactional backups
//! and atomic writes are executed by [`crate::harness::backup`].

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use serde_json::{json, Map, Value};

use crate::error::{CtxError, Result};
use crate::harness::legacy_cleanup;
use crate::harness::rules::{
    managed_rule_modules, render_antigravity_rule, render_cursor_rule, upsert_all_managed_blocks,
};
use crate::harness::types::{HarnessComponent, HarnessHost, HarnessOptions};
use crate::hooks::format_fail_open_hook_command;

/// Sensitive file patterns blocked when `PermissionGuardrails` is enabled.
pub const SENSITIVE_FILE_PATTERNS: &[&str] = &[
    ".env",
    ".env.*",
    "**/*.pem",
    "**/*.key",
    "**/id_rsa",
    "**/id_ed25519",
];

const CODEX_MCP_START: &str = "# kite-harness:memory-mcp:start";
const CODEX_MCP_END: &str = "# kite-harness:memory-mcp:end";

/// Intermediate file mutation computed by host adapters for the planner.
#[derive(Debug, Clone)]
pub(crate) struct DesiredFilePlan {
    pub host: HarnessHost,
    pub component: HarnessComponent,
    pub path: PathBuf,
    pub desired_content: Option<String>,
    pub force_disable_kind: bool,
    pub summary: String,
}

/// Detect coding-agent hosts installed under `home` (strictly read-only).
pub fn detect_installed_hosts(home: &Path) -> Vec<HarnessHost> {
    let mut found = Vec::new();
    for &host in HarnessHost::all() {
        let installed = match host {
            HarnessHost::Antigravity => {
                home.join(".gemini").join("config").exists()
                    || home.join(".gemini").join("antigravity").exists()
                    || home.join(".gemini").join("antigravity-cli").exists()
            }
            HarnessHost::Claude => {
                home.join(".claude").exists() || home.join(".claude.json").exists()
            }
            HarnessHost::OpenCode => home.join(".config").join("opencode").exists(),
            HarnessHost::Cursor => home.join(".cursor").exists(),
            HarnessHost::Codex => home.join(".codex").exists(),
            HarnessHost::Gemini => {
                home.join(".gemini").join("settings.json").exists()
                    || home.join(".gemini").join("GEMINI.md").exists()
                    || home.join(".gemini").join("skills").exists()
            }
            HarnessHost::Copilot => home.join(".copilot").exists(),
            HarnessHost::Grok => home.join(".grok").exists(),
        };
        if installed {
            found.push(host);
        }
    }
    found
}

/// Primary MCP configuration file path for a host.
pub fn host_mcp_config_path(host: HarnessHost, home: &Path) -> PathBuf {
    match host {
        HarnessHost::Antigravity => home.join(".gemini").join("config").join("mcp_config.json"),
        HarnessHost::Claude => home.join(".claude.json"),
        HarnessHost::OpenCode => {
            let dir = home.join(".config").join("opencode");
            let json_path = dir.join("opencode.json");
            let jsonc_path = dir.join("opencode.jsonc");
            if !json_path.exists() && jsonc_path.is_file() {
                jsonc_path
            } else {
                json_path
            }
        }
        HarnessHost::Cursor => home.join(".cursor").join("mcp.json"),
        HarnessHost::Codex => home.join(".codex").join("config.toml"),
        HarnessHost::Gemini => home.join(".gemini").join("settings.json"),
        HarnessHost::Copilot => home.join(".copilot").join("mcp-config.json"),
        HarnessHost::Grok => home.join(".grok").join("settings.json"),
    }
}

/// Primary hooks / plugin configuration file path for a host.
pub fn host_hooks_config_path(host: HarnessHost, home: &Path) -> PathBuf {
    match host {
        HarnessHost::Antigravity => home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-harness")
            .join("hooks.json"),
        HarnessHost::Claude => home.join(".claude").join("settings.json"),
        HarnessHost::OpenCode => home
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("kite-harness.ts"),
        HarnessHost::Cursor => home.join(".cursor").join("hooks.json"),
        HarnessHost::Codex => home.join(".codex").join("hooks.json"),
        HarnessHost::Gemini => home.join(".gemini").join("settings.json"),
        HarnessHost::Copilot => home.join(".copilot").join("hooks.json"),
        HarnessHost::Grok => home.join(".grok").join("settings.json"),
    }
}

/// Check whether `kite-memory` MCP is currently wired for `host` under `home` (read-only).
pub fn host_has_kite_memory_mcp(host: HarnessHost, home: &Path) -> bool {
    let path = host_mcp_config_path(host, home);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return false;
    };
    match host {
        HarnessHost::Codex => legacy_cleanup::toml_has_kite_memory_mcp(&raw),
        HarnessHost::Grok => {
            let settings_ok = parse_json_str(&raw).ok().is_some_and(|val| {
                val.get("mcpServers")
                    .and_then(Value::as_object)
                    .is_some_and(|m| m.contains_key("kite-memory"))
            });
            let toml_path = home.join(".grok").join("config.toml");
            if toml_path.is_file() {
                settings_ok
                    && std::fs::read_to_string(&toml_path)
                        .ok()
                        .is_some_and(|t| legacy_cleanup::toml_has_kite_memory_mcp(&t))
            } else {
                settings_ok
            }
        }
        HarnessHost::OpenCode => parse_json_str(&raw).ok().is_some_and(|val| {
            val.get("mcp")
                .and_then(Value::as_object)
                .is_some_and(|m| m.contains_key("kite-memory"))
                || val
                    .get("mcpServers")
                    .and_then(Value::as_object)
                    .is_some_and(|m| m.contains_key("kite-memory"))
        }),
        _ => parse_json_str(&raw).ok().is_some_and(|val| {
            val.get("mcpServers")
                .and_then(Value::as_object)
                .is_some_and(|m| m.contains_key("kite-memory"))
                || val
                    .get("mcp_servers")
                    .and_then(Value::as_object)
                    .is_some_and(|m| m.contains_key("kite-memory"))
        }),
    }
}

/// Check whether Kite lifecycle hooks are currently installed for `host` under `home` (read-only).
pub fn host_has_kite_hooks(host: HarnessHost, home: &Path) -> bool {
    let primary = host_hooks_config_path(host, home);
    if let Ok(raw) = std::fs::read_to_string(&primary) {
        if crate::standalone::raw_contains_kite_ctx_hook(&raw) { return true; }
    }
    if host == HarnessHost::Antigravity {
        let legacy_ctx = home.join(".gemini").join("config").join("plugins").join("kite-ctx").join("hooks.json");
        if let Ok(raw) = std::fs::read_to_string(&legacy_ctx) {
            if crate::standalone::raw_contains_kite_ctx_hook(&raw) || raw.contains("kite ctx ") { return true; }
        }
    }
    false
}

/// Return all detected legacy external memory MCP entries for `host` as `(file_path, server_key)`.
pub fn find_legacy_external_memory_entries(
    host: HarnessHost,
    home: &Path,
) -> Vec<(PathBuf, String)> {
    let mut findings = Vec::new();
    let primary = host_mcp_config_path(host, home);
    collect_legacy_mcp_entries_from_file(host, &primary, &mut findings);

    if host == HarnessHost::Antigravity {
        for mcp_file in list_external_antigravity_plugin_mcp_files(home) {
            collect_legacy_mcp_entries_from_file(host, &mcp_file, &mut findings);
        }
        legacy_cleanup::collect_legacy_antigravity_secondary_entries(home, &mut findings);
    } else if host == HarnessHost::OpenCode {
        for plugin_path in legacy_cleanup::find_legacy_opencode_plugin_files(home) {
            let name = plugin_path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("legacy-plugin")
                .to_string();
            findings.push((plugin_path, format!("plugin:{name}")));
        }
    } else if host == HarnessHost::Grok {
        let grok_toml = home.join(".grok").join("config.toml");
        if let Ok(raw) = std::fs::read_to_string(&grok_toml) {
            for section in extract_legacy_toml_mcp_sections(&raw) {
                findings.push((grok_toml.clone(), section));
            }
        }
    }
    findings
}

fn list_external_antigravity_plugin_mcp_files(home: &Path) -> Vec<PathBuf> {
    let plugins_dir = home.join(".gemini").join("config").join("plugins");
    let Ok(entries) = std::fs::read_dir(&plugins_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|e| {
            let p = e.path();
            let name = e.file_name().to_string_lossy().to_ascii_lowercase();
            if !p.is_dir() || name.starts_with("kite-") {
                return None;
            }
            let mcp_file = p.join("mcp_config.json");
            mcp_file.is_file().then_some(mcp_file)
        })
        .collect();
    files.sort();
    files
}

pub(crate) fn collect_legacy_mcp_entries_from_file(
    host: HarnessHost,
    path: &Path,
    out: &mut Vec<(PathBuf, String)>,
) {
    let Ok(raw) = std::fs::read_to_string(path) else {
        return;
    };
    if host == HarnessHost::Codex {
        for section_name in extract_legacy_toml_mcp_sections(&raw) {
            out.push((path.to_path_buf(), section_name));
        }
        for directive in legacy_cleanup::find_legacy_codex_directives(&raw) {
            out.push((path.to_path_buf(), directive));
        }
        return;
    }
    let Ok(val) = parse_json_str(&raw) else {
        return;
    };
    for container_key in ["mcpServers", "mcp_servers", "mcp"] {
        let Some(map) = val.get(container_key).and_then(Value::as_object) else {
            continue;
        };
        for (key, entry) in map {
            if is_legacy_external_memory_mcp_entry(key, entry) {
                out.push((path.to_path_buf(), key.clone()));
            }
        }
    }
    if host == HarnessHost::OpenCode {
        legacy_cleanup::collect_legacy_nested_opencode_entries(&val, path, out);
    }
}

/// Compute all desired file mutations for `host` under `home` without writing to disk.
pub(crate) fn build_host_desired_files(
    host: HarnessHost,
    home: &Path,
    options: &HarnessOptions,
) -> Result<Vec<DesiredFilePlan>> {
    let components = options.effective_components();
    let has_mcp = components.contains(&HarnessComponent::MemoryMcp);
    let has_rules = components.contains(&HarnessComponent::AlwaysOnRules);
    let has_hooks = components.contains(&HarnessComponent::Hooks);
    let has_guardrails = components.contains(&HarnessComponent::PermissionGuardrails);
    let mut plans = Vec::new();

    match host {
        HarnessHost::Antigravity => {
            if has_mcp || options.replace_external_memory {
                plan_standard_mcp_file(host, host_mcp_config_path(host, home), has_mcp, options, &mut plans)?;
                if options.replace_external_memory {
                    legacy_cleanup::plan_legacy_antigravity_cleanup(home, &mut plans)?;
                }
            }
            if has_hooks {
                let plugin_dir = home.join(".gemini").join("config").join("plugins").join("kite-harness");
                let plugin_json = pretty_json(&json!({
                    "name": "kite-harness",
                    "version": env!("CARGO_PKG_VERSION"),
                    "description": "Kite Unified Memory & Harness fail-open lifecycle hooks for Antigravity",
                    "hooks": "./hooks.json"
                }))?;
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path: plugin_dir.join("plugin.json"),
                    desired_content: Some(plugin_json),
                    force_disable_kind: false,
                    summary: "register kite-harness plugin manifest".to_string(),
                });
                let hooks_path = plugin_dir.join("hooks.json");
                let mut root = read_json_object_or_empty(&hooks_path)?;
                apply_antigravity_hooks(&mut root, options.effective_kite_bin());
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path: hooks_path,
                    desired_content: Some(pretty_json(&root)?),
                    force_disable_kind: false,
                    summary: "configure Antigravity fail-open lifecycle hooks".to_string(),
                });
            }
            let rules_dir = home.join(".gemini").join("config").join("rules");
            if has_rules {
                for module in managed_rule_modules() {
                    plans.push(DesiredFilePlan {
                        host,
                        component: HarnessComponent::AlwaysOnRules,
                        path: rules_dir.join(module.antigravity_file),
                        desired_content: Some(render_antigravity_rule(module)),
                        force_disable_kind: false,
                        summary: format!("sync always_on rule {}", module.antigravity_file),
                    });
                }
            }
            if options.replace_external_memory {
                plan_legacy_rule_disables(host, &rules_dir, &mut plans);
            }
            if has_rules || has_hooks || options.replace_external_memory {
                legacy_cleanup::plan_antigravity_duplicate_kite_disables(home, has_rules || options.replace_external_memory, has_hooks || options.replace_external_memory, &mut plans)?;
            }
            if has_guardrails {
                plan_standalone_guardrails_file(
                    host,
                    home.join(".gemini").join("config").join("kite-harness-guardrails.json"),
                    &mut plans,
                )?;
            }
        }

        HarnessHost::Claude => {
            if has_mcp || options.replace_external_memory {
                plan_standard_mcp_file(host, host_mcp_config_path(host, home), has_mcp, options, &mut plans)?;
            }
            if has_hooks || has_guardrails {
                let settings_path = home.join(".claude").join("settings.json");
                let mut root = read_json_object_or_empty(&settings_path)?;
                let mut parts = Vec::new();
                if has_hooks {
                    apply_nested_pascal_hooks(&mut root, "claude", options.effective_kite_bin(), "Bash|PowerShell");
                    parts.push("configure Claude fail-open lifecycle hooks".to_string());
                }
                if has_guardrails {
                    merge_claude_permission_guardrails(&mut root);
                    parts.push("merge sensitive-file permissions.deny guardrails".to_string());
                }
                plans.push(DesiredFilePlan {
                    host,
                    component: if has_hooks { HarnessComponent::Hooks } else { HarnessComponent::PermissionGuardrails },
                    path: settings_path,
                    desired_content: Some(pretty_json(&root)?),
                    force_disable_kind: false,
                    summary: parts.join("; "),
                });
            }
            if has_rules || options.replace_external_memory {
                plan_single_file_rules(
                    host,
                    home.join(".claude").join("CLAUDE.md"),
                    "CLAUDE.md",
                    has_rules,
                    options.replace_external_memory,
                    &mut plans,
                )?;
            }
        }

        HarnessHost::OpenCode => {
            if has_mcp || has_guardrails || options.replace_external_memory {
                let path = host_mcp_config_path(host, home);
                let mut root = read_json_object_or_empty(&path)?;
                let mut parts = Vec::new();
                if has_mcp {
                    let obj = ensure_object(&mut root);
                    let servers = ensure_object(obj.entry("mcp").or_insert_with(|| json!({})));
                    servers.insert("kite-memory".to_string(), opencode_mcp_entry(options));
                    parts.push("wire kite-memory MCP in opencode.json".to_string());
                }
                if options.replace_external_memory {
                    let mut removed = remove_legacy_mcp_servers(&mut root, &["mcp", "mcpServers", "mcp_servers"]);
                    removed.extend(legacy_cleanup::remove_legacy_nested_opencode_servers(&mut root));
                    if !removed.is_empty() {
                        parts.push(format!("disable legacy external memory MCP ({})", removed.join(", ")));
                    }
                    legacy_cleanup::plan_legacy_opencode_plugin_disables(home, &mut plans);
                }
                if has_guardrails {
                    merge_opencode_permission_guardrails(&mut root);
                    parts.push("merge sensitive-file read deny guardrails".to_string());
                }
                if !parts.is_empty() {
                    let desired = pretty_json_preserving_comments(&path, &root)?;
                    plans.push(DesiredFilePlan {
                        host,
                        component: if has_mcp || options.replace_external_memory {
                            HarnessComponent::MemoryMcp
                        } else {
                            HarnessComponent::PermissionGuardrails
                        },
                        path,
                        desired_content: Some(desired),
                        force_disable_kind: !has_mcp && !has_guardrails && options.replace_external_memory,
                        summary: parts.join("; "),
                    });
                }
            }
            if has_hooks {
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path: host_hooks_config_path(host, home),
                    desired_content: Some(render_opencode_harness_plugin(options.effective_kite_bin())),
                    force_disable_kind: false,
                    summary: "install OpenCode kite-harness.ts fail-open plugin".to_string(),
                });
            }
            if has_rules || options.replace_external_memory {
                plan_single_file_rules(
                    host,
                    home.join(".config").join("opencode").join("AGENTS.md"),
                    "OpenCode AGENTS.md",
                    has_rules,
                    options.replace_external_memory,
                    &mut plans,
                )?;
            }
        }

        HarnessHost::Cursor => {
            if has_mcp || options.replace_external_memory {
                plan_standard_mcp_file(host, host_mcp_config_path(host, home), has_mcp, options, &mut plans)?;
            }
            if has_hooks {
                let path = host_hooks_config_path(host, home);
                let mut root = read_json_object_or_empty(&path)?;
                apply_cursor_hooks(&mut root, options.effective_kite_bin());
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path,
                    desired_content: Some(pretty_json(&root)?),
                    force_disable_kind: false,
                    summary: "configure Cursor fail-open lifecycle hooks".to_string(),
                });
            }
            let rules_dir = home.join(".cursor").join("rules");
            if has_rules {
                for module in managed_rule_modules() {
                    plans.push(DesiredFilePlan {
                        host,
                        component: HarnessComponent::AlwaysOnRules,
                        path: rules_dir.join(module.cursor_file),
                        desired_content: Some(render_cursor_rule(module)),
                        force_disable_kind: false,
                        summary: format!("sync Cursor alwaysApply rule {}", module.cursor_file),
                    });
                }
            }
            if options.replace_external_memory {
                plan_legacy_rule_disables(host, &rules_dir, &mut plans);
            }
            if has_guardrails {
                plan_standalone_guardrails_file(host, home.join(".cursor").join("permissions.json"), &mut plans)?;
            }
        }

        HarnessHost::Codex => {
            if has_mcp || options.replace_external_memory {
                let path = host_mcp_config_path(host, home);
                let existing = read_text_or_empty(&path)?;
                let (desired, removed) = update_codex_config_toml(
                    &existing,
                    has_mcp,
                    options.replace_external_memory,
                    options,
                );
                let mut parts = Vec::new();
                if has_mcp {
                    parts.push("wire [mcp_servers.kite-memory] in Codex config.toml".to_string());
                }
                if !removed.is_empty() {
                    parts.push(format!("disable legacy external memory TOML sections ({})", removed.join(", ")));
                }
                if !parts.is_empty() {
                    plans.push(DesiredFilePlan {
                        host,
                        component: HarnessComponent::MemoryMcp,
                        path,
                        desired_content: Some(desired),
                        force_disable_kind: !has_mcp && options.replace_external_memory,
                        summary: parts.join("; "),
                    });
                }
            }
            if has_hooks {
                let path = host_hooks_config_path(host, home);
                let mut root = read_json_object_or_empty(&path)?;
                apply_nested_pascal_hooks(&mut root, "codex", options.effective_kite_bin(), "Bash");
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path,
                    desired_content: Some(pretty_json(&root)?),
                    force_disable_kind: false,
                    summary: "configure Codex fail-open lifecycle hooks".to_string(),
                });
            }
            if has_rules || options.replace_external_memory {
                plan_single_file_rules(
                    host,
                    home.join(".codex").join("AGENTS.md"),
                    "Codex AGENTS.md",
                    has_rules,
                    options.replace_external_memory,
                    &mut plans,
                )?;
            }
            if options.replace_external_memory {
                legacy_cleanup::plan_legacy_codex_instruction_disables(home, &mut plans);
            }
            if has_guardrails {
                plan_standalone_guardrails_file(host, home.join(".codex").join("permissions.json"), &mut plans)?;
            }
        }

        HarnessHost::Gemini => {
            if has_mcp || has_hooks || has_guardrails || options.replace_external_memory {
                plan_combined_settings_host(
                    host,
                    host_mcp_config_path(host, home),
                    has_mcp,
                    has_hooks,
                    has_guardrails,
                    options,
                    apply_gemini_hooks,
                    &mut plans,
                )?;
            }
            let emit_rules = has_rules && !home.join(".gemini").join("config").join("rules").is_dir();
            if emit_rules || options.replace_external_memory {
                plan_single_file_rules(host, home.join(".gemini").join("GEMINI.md"), "GEMINI.md", emit_rules, options.replace_external_memory, &mut plans)?;
            }
        }

        HarnessHost::Copilot => {
            if has_mcp || options.replace_external_memory {
                plan_standard_mcp_file(host, host_mcp_config_path(host, home), has_mcp, options, &mut plans)?;
            }
            if has_hooks {
                let path = host_hooks_config_path(host, home);
                let mut root = read_json_object_or_empty(&path)?;
                apply_copilot_hooks(&mut root, options.effective_kite_bin());
                plans.push(DesiredFilePlan {
                    host,
                    component: HarnessComponent::Hooks,
                    path,
                    desired_content: Some(pretty_json(&root)?),
                    force_disable_kind: false,
                    summary: "configure Copilot CLI fail-open lifecycle hooks".to_string(),
                });
            }
            if has_rules {
                plan_single_file_rules(
                    host,
                    home.join(".copilot").join("instructions").join("kite-harness.md"),
                    "Copilot kite-harness.md",
                    true,
                    options.replace_external_memory,
                    &mut plans,
                )?;
            }
            if has_guardrails {
                plan_standalone_guardrails_file(host, home.join(".copilot").join("permissions.json"), &mut plans)?;
            }
        }

        HarnessHost::Grok => {
            if has_mcp || has_hooks || has_guardrails || options.replace_external_memory {
                plan_combined_settings_host(
                    host,
                    host_mcp_config_path(host, home),
                    has_mcp,
                    has_hooks,
                    has_guardrails,
                    options,
                    |root, bin| apply_nested_pascal_hooks(root, "grok", bin, "Bash|PowerShell"),
                    &mut plans,
                )?;
                let grok_toml_path = home.join(".grok").join("config.toml");
                if grok_toml_path.is_file() && (has_mcp || options.replace_external_memory) {
                    legacy_cleanup::plan_grok_config_toml(
                        grok_toml_path,
                        has_mcp,
                        options,
                        &mut plans,
                    )?;
                }
            }
            if has_rules || options.replace_external_memory {
                plan_single_file_rules(
                    host,
                    home.join(".grok").join("GROK.md"),
                    "GROK.md",
                    has_rules,
                    options.replace_external_memory,
                    &mut plans,
                )?;
            }
        }
    }

    Ok(plans)
}

fn plan_standard_mcp_file(
    host: HarnessHost,
    path: PathBuf,
    has_mcp: bool,
    options: &HarnessOptions,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    let mut root = read_json_object_or_empty(&path)?;
    let mut parts = Vec::new();
    if has_mcp {
        let obj = ensure_object(&mut root);
        let servers = ensure_object(obj.entry("mcpServers").or_insert_with(|| json!({})));
        servers.insert("kite-memory".to_string(), standard_mcp_entry(options));
        parts.push("wire kite-memory MCP".to_string());
    }
    if options.replace_external_memory {
        let removed = remove_legacy_mcp_servers(&mut root, &["mcpServers", "mcp_servers"]);
        if !removed.is_empty() {
            parts.push(format!("disable legacy external memory MCP ({})", removed.join(", ")));
        }
    }
    if !parts.is_empty() {
        let desired = pretty_json_preserving_comments(&path, &root)?;
        plans.push(DesiredFilePlan {
            host,
            component: HarnessComponent::MemoryMcp,
            path,
            desired_content: Some(desired),
            force_disable_kind: !has_mcp && options.replace_external_memory,
            summary: parts.join("; "),
        });
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn plan_combined_settings_host<F>(
    host: HarnessHost,
    path: PathBuf,
    has_mcp: bool,
    has_hooks: bool,
    has_guardrails: bool,
    options: &HarnessOptions,
    apply_hooks_fn: F,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()>
where
    F: FnOnce(&mut Value, &str),
{
    let mut root = read_json_object_or_empty(&path)?;
    let mut parts = Vec::new();
    if has_mcp {
        let obj = ensure_object(&mut root);
        let servers = ensure_object(obj.entry("mcpServers").or_insert_with(|| json!({})));
        servers.insert("kite-memory".to_string(), standard_mcp_entry(options));
        parts.push("wire kite-memory MCP".to_string());
    }
    if options.replace_external_memory {
        let removed = remove_legacy_mcp_servers(&mut root, &["mcpServers", "mcp_servers"]);
        if !removed.is_empty() {
            parts.push(format!("disable legacy external memory MCP ({})", removed.join(", ")));
        }
    }
    if has_hooks {
        apply_hooks_fn(&mut root, options.effective_kite_bin());
        parts.push(format!("configure {} fail-open lifecycle hooks", host.display_name()));
    }
    if has_guardrails {
        merge_generic_permission_guardrails(&mut root);
        parts.push("merge sensitive-file permissions.deny guardrails".to_string());
    }
    if !parts.is_empty() {
        let component = if has_mcp || options.replace_external_memory {
            HarnessComponent::MemoryMcp
        } else if has_hooks {
            HarnessComponent::Hooks
        } else {
            HarnessComponent::PermissionGuardrails
        };
        plans.push(DesiredFilePlan {
            host,
            component,
            path,
            desired_content: Some(pretty_json(&root)?),
            force_disable_kind: !has_mcp && !has_hooks && !has_guardrails && options.replace_external_memory,
            summary: parts.join("; "),
        });
    }
    Ok(())
}

fn plan_single_file_rules(
    host: HarnessHost,
    path: PathBuf,
    label: &str,
    sync_managed_blocks: bool,
    strip_legacy_blocks: bool,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    if !sync_managed_blocks && !path.is_file() {
        return Ok(());
    }
    let existing = read_text_or_empty(&path)?;
    let (base, stripped) = if strip_legacy_blocks {
        legacy_cleanup::strip_legacy_memory_protocol_blocks(&existing)
    } else {
        (existing, false)
    };
    if !sync_managed_blocks && !stripped {
        return Ok(());
    }
    let desired = if sync_managed_blocks {
        upsert_all_managed_blocks(&base)
    } else {
        base
    };
    let summary = match (sync_managed_blocks, stripped) {
        (true, true) => format!("sync delimited always_on rules and strip legacy memory block in {label}"),
        (true, false) => format!("sync delimited always_on rules in {label}"),
        (false, true) => format!("strip duplicate legacy external memory protocol block in {label}"),
        (false, false) => return Ok(()),
    };
    plans.push(DesiredFilePlan {
        host,
        component: HarnessComponent::AlwaysOnRules,
        path,
        desired_content: Some(desired),
        force_disable_kind: !sync_managed_blocks && stripped,
        summary,
    });
    Ok(())
}

fn plan_standalone_guardrails_file(
    host: HarnessHost,
    path: PathBuf,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    let mut root = read_json_object_or_empty(&path)?;
    merge_generic_permission_guardrails(&mut root);
    plans.push(DesiredFilePlan {
        host,
        component: HarnessComponent::PermissionGuardrails,
        path,
        desired_content: Some(pretty_json(&root)?),
        force_disable_kind: false,
        summary: format!("configure {} sensitive-file permission guardrails", host.display_name()),
    });
    Ok(())
}

fn plan_legacy_rule_disables(host: HarnessHost, rules_dir: &Path, plans: &mut Vec<DesiredFilePlan>) {
    let Ok(entries) = std::fs::read_dir(rules_dir) else {
        return;
    };
    let mut legacy_files: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_file() && is_legacy_conflicting_rule_file(p))
        .collect();
    legacy_files.sort();
    for path in legacy_files {
        let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("legacy-rule");
        plans.push(DesiredFilePlan {
            host,
            component: HarnessComponent::AlwaysOnRules,
            path: path.clone(),
            desired_content: None,
            force_disable_kind: true,
            summary: format!("archive and disable legacy conflicting rule {name} (backed up for rollback)"),
        });
    }
}

/// Return true if a rule filename belongs to a legacy conflicting external memory protocol
/// or superseded orchestrator rule (never matches Kite rules, `AGENTS.local.md`, or persona rules).
pub(crate) fn is_legacy_conflicting_rule_file(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if lower.starts_with("kite-") || lower == "agents.local.md" || lower.contains("persona") {
        return false;
    }
    if !(lower.ends_with(".md") || lower.ends_with(".mdc")) {
        return false;
    }
    lower.contains("engram")
        || lower.contains("memory-protocol")
        || lower == "gentle-ai.mdc"
        || lower.starts_with("gentle-ai-02-")
        || lower.starts_with("gentle-ai-03-")
        || lower.starts_with("gentle-ai-04-")
}

/// Return true if an MCP server entry corresponds to a duplicate legacy external memory MCP.
pub(crate) fn is_legacy_external_memory_mcp_entry(key: &str, entry: &Value) -> bool {
    let lower_key = key.trim().to_ascii_lowercase();
    if lower_key == "kite-memory" || lower_key == "kite-dispatch" || lower_key.starts_with("kite-") {
        return false;
    }
    if entry_invokes_kite_binary(entry) && !entry_is_kite_mcp_proxy(entry) {
        return false;
    }
    if is_legacy_external_memory_key(&lower_key) {
        return true;
    }
    if let Some(cmd) = entry.get("command").and_then(Value::as_str) {
        if is_legacy_external_memory_binary(cmd) {
            return true;
        }
    }
    if let Some(first) = entry
        .get("command")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
    {
        if is_legacy_external_memory_binary(first) {
            return true;
        }
    }
    if let Some(args) = entry.get("args").and_then(Value::as_array) {
        for arg in args.iter().filter_map(Value::as_str) {
            let tok = arg.trim().to_ascii_lowercase();
            if tok == "engram"
                || tok.ends_with("/engram")
                || tok.ends_with("\\engram")
                || tok.ends_with("engram.exe")
                || tok == "mcp-memory"
                || tok == "memory-mcp"
            {
                return true;
            }
        }
    }
    false
}

fn is_legacy_external_memory_key(lower_key: &str) -> bool {
    lower_key.contains("engram")
        || matches!(lower_key, "memory" | "mcp-memory" | "memory-mcp" | "external-memory")
}

fn is_legacy_external_memory_binary(raw_cmd: &str) -> bool {
    let base = Path::new(raw_cmd.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "engram" | "engram.exe" | "mcp-memory" | "mcp-memory.exe" | "memory-mcp" | "memory-mcp.exe"
    )
}

fn entry_is_kite_mcp_proxy(entry: &Value) -> bool {
    entry
        .get("args")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("mcp-proxy"))
}

fn entry_invokes_kite_binary(entry: &Value) -> bool {
    if let Some(cmd) = entry.get("command").and_then(Value::as_str) {
        return crate::standalone::is_kite_or_ctx_binary_name(cmd);
    }
    entry.get("command").and_then(Value::as_array).and_then(|a| a.first()).and_then(Value::as_str).is_some_and(crate::standalone::is_kite_or_ctx_binary_name)
}

fn standard_mcp_entry(options: &HarnessOptions) -> Value {
    if let Some(url) = options.memory_http_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut obj = Map::new();
        obj.insert("type".to_string(), Value::String("http".to_string()));
        obj.insert("url".to_string(), Value::String(url.to_string()));
        if let Some(token) = options.memory_http_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert("headers".to_string(), json!({ "Authorization": format!("Bearer {token}") }));
        }
        return Value::Object(obj);
    }
    let bin = options.effective_kite_bin();
    json!({
        "command": bin,
        "args": crate::standalone::format_ctx_argv(bin, &["memory-mcp"])
    })
}

fn opencode_mcp_entry(options: &HarnessOptions) -> Value {
    if let Some(url) = options.memory_http_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut obj = Map::new();
        obj.insert("type".to_string(), Value::String("remote".to_string()));
        obj.insert("url".to_string(), Value::String(url.to_string()));
        obj.insert("enabled".to_string(), Value::Bool(true));
        if let Some(token) = options.memory_http_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            obj.insert("headers".to_string(), json!({ "Authorization": format!("Bearer {token}") }));
        }
        return Value::Object(obj);
    }
    let bin = options.effective_kite_bin();
    let mut cmd = vec![bin.to_string()];
    cmd.extend(crate::standalone::format_ctx_argv(bin, &["memory-mcp"]));
    json!({ "type": "local", "command": cmd, "enabled": true })
}

pub(crate) fn remove_legacy_mcp_servers(root: &mut Value, container_keys: &[&str]) -> Vec<String> {
    let mut removed = Vec::new();
    let Some(obj) = root.as_object_mut() else {
        return removed;
    };
    for &container in container_keys {
        let Some(servers) = obj.get_mut(container).and_then(Value::as_object_mut) else {
            continue;
        };
        let keys: Vec<String> = servers
            .iter()
            .filter(|(k, v)| is_legacy_external_memory_mcp_entry(k, v))
            .map(|(k, _)| k.clone())
            .collect();
        for key in keys {
            servers.remove(&key);
            if !removed.contains(&key) {
                removed.push(key);
            }
        }
    }
    removed.sort();
    removed
}

fn format_harness_hook_cmd(kite_bin: &str, sub_args: &str, fallback_json: Option<&str>) -> String {
    let bin = kite_bin.trim();
    if bin.is_empty() || bin == "kite" {
        return format_fail_open_hook_command(&format!("kite {sub_args}"), fallback_json);
    }
    crate::standalone::format_standalone_hook_cmd(bin, sub_args, fallback_json)
}

fn apply_antigravity_hooks(root: &mut Value, kite_bin: &str) {
    let obj = ensure_object(root);
    let section = ensure_object(obj.entry("kite-harness").or_insert_with(|| json!({})));
    section.insert(
        "SessionStart".to_string(),
        json!([{ "type": "command", "timeout": 5, "command": format_harness_hook_cmd(kite_bin, "ctx session-start", Some("{}")) }]),
    );
    section.insert(
        "PreToolUse".to_string(),
        json!([{
            "matcher": "run_command",
            "hooks": [{ "type": "command", "timeout": 5, "command": format_harness_hook_cmd(kite_bin, "ctx hook-rewrite --agent antigravity", Some(r#"{"decision":"allow"}"#)) }]
        }]),
    );
    for event in ["PostToolUse", "PreCompact", "Stop", "SessionEnd"] {
        let cmd = format_harness_hook_cmd(kite_bin, &format!("ctx hook-event --agent antigravity --event {event}"), Some("{}"));
        section.insert(event.to_string(), json!([{ "type": "command", "timeout": 5, "command": cmd }]));
    }
}

fn apply_nested_pascal_hooks(root: &mut Value, agent: &str, kite_bin: &str, pre_matcher: &str) {
    let obj = ensure_object(root);
    let hooks = ensure_object(obj.entry("hooks").or_insert_with(|| json!({})));
    upsert_nested_hook_in_map(hooks, "SessionStart", "*", &format_harness_hook_cmd(kite_bin, "ctx session-start", Some("{}")), "ctx session-start", Some(5));
    upsert_nested_hook_in_map(hooks, "PreToolUse", pre_matcher, &format_harness_hook_cmd(kite_bin, &format!("ctx hook-rewrite --agent {agent}"), None), "ctx hook-rewrite", Some(5));
    for event in ["PostToolUse", "PreCompact", "Stop", "SessionEnd"] {
        let cmd = format_harness_hook_cmd(kite_bin, &format!("ctx hook-event --agent {agent} --event {event}"), Some("{}"));
        upsert_nested_hook_in_map(hooks, event, "*", &cmd, "ctx hook-event", Some(5));
    }
}

fn apply_gemini_hooks(root: &mut Value, kite_bin: &str) {
    let obj = ensure_object(root);
    let hooks = ensure_object(obj.entry("hooks").or_insert_with(|| json!({})));
    upsert_nested_hook_in_map(hooks, "SessionStart", "*", &format_harness_hook_cmd(kite_bin, "ctx session-start", Some("{}")), "ctx session-start", Some(5));
    upsert_nested_hook_in_map(hooks, "BeforeTool", "run_shell_command", &format_harness_hook_cmd(kite_bin, "ctx hook-rewrite --agent gemini", Some(r#"{"decision":"allow"}"#)), "ctx hook-rewrite", Some(5));
    for (gemini_event, kite_event) in [("AfterTool", "PostToolUse"), ("PreCompress", "PreCompact"), ("Stop", "Stop"), ("SessionEnd", "SessionEnd")] {
        let cmd = format_harness_hook_cmd(kite_bin, &format!("ctx hook-event --agent gemini --event {kite_event}"), Some("{}"));
        upsert_nested_hook_in_map(hooks, gemini_event, "*", &cmd, "ctx hook-event", Some(5));
    }
}

fn upsert_nested_hook_in_map(
    hooks: &mut Map<String, Value>,
    event_key: &str,
    matcher: &str,
    hook_cmd: &str,
    replace_needle: &str,
    timeout_secs: Option<u64>,
) {
    let event_val = hooks.entry(event_key).or_insert_with(|| json!([]));
    if !event_val.is_array() {
        *event_val = json!([]);
    }
    let arr = event_val.as_array_mut().expect("event array");
    arr.retain(|item| {
        !item.get("hooks").and_then(Value::as_array).is_some_and(|inner| {
            inner.iter().any(|e| e.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(replace_needle)))
        })
    });
    let mut item = json!({ "type": "command", "command": hook_cmd });
    if let Some(t) = timeout_secs {
        item["timeout"] = json!(t);
    }
    arr.push(json!({ "matcher": matcher, "hooks": [item] }));
}

fn apply_cursor_hooks(root: &mut Value, kite_bin: &str) {
    let obj = ensure_object(root);
    obj.entry("version").or_insert_with(|| json!(1));
    let hooks = ensure_object(obj.entry("hooks").or_insert_with(|| json!({})));
    let specs = [
        ("sessionStart", "*", format_harness_hook_cmd(kite_bin, "ctx session-start", Some("{}")), "ctx session-start"),
        ("preToolUse", "Shell", format_harness_hook_cmd(kite_bin, "ctx hook-rewrite --agent cursor", Some("{}")), "ctx hook-rewrite"),
        ("postToolUse", "*", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent cursor --event PostToolUse", Some("{}")), "ctx hook-event"),
        ("preCompact", "*", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent cursor --event PreCompact", Some("{}")), "ctx hook-event"),
        ("stop", "*", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent cursor --event Stop", Some("{}")), "ctx hook-event"),
        ("sessionEnd", "*", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent cursor --event SessionEnd", Some("{}")), "ctx hook-event"),
    ];
    for (event_key, matcher, cmd, needle) in specs {
        let entry_val = hooks.entry(event_key).or_insert_with(|| json!([]));
        if !entry_val.is_array() {
            *entry_val = json!([]);
        }
        let arr = entry_val.as_array_mut().expect("cursor hook array");
        arr.retain(|e| !e.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(needle)));
        arr.push(json!({ "matcher": matcher, "command": cmd }));
    }
}

fn apply_copilot_hooks(root: &mut Value, kite_bin: &str) {
    let obj = ensure_object(root);
    obj.entry("version").or_insert_with(|| json!(1));
    let hooks = ensure_object(obj.entry("hooks").or_insert_with(|| json!({})));
    let specs = [
        ("SessionStart", format_harness_hook_cmd(kite_bin, "ctx session-start", Some("{}")), "ctx session-start"),
        ("PreToolUse", format_harness_hook_cmd(kite_bin, "ctx hook-rewrite --agent copilot", None), "ctx hook-rewrite"),
        ("PostToolUse", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent copilot --event PostToolUse", Some("{}")), "ctx hook-event"),
        ("PreCompact", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent copilot --event PreCompact", Some("{}")), "ctx hook-event"),
        ("Stop", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent copilot --event Stop", Some("{}")), "ctx hook-event"),
        ("SessionEnd", format_harness_hook_cmd(kite_bin, "ctx hook-event --agent copilot --event SessionEnd", Some("{}")), "ctx hook-event"),
    ];
    for (event_key, cmd, needle) in specs {
        let entry_val = hooks.entry(event_key).or_insert_with(|| json!([]));
        if !entry_val.is_array() {
            *entry_val = json!([]);
        }
        let arr = entry_val.as_array_mut().expect("copilot hook array");
        arr.retain(|e| !e.get("command").and_then(Value::as_str).is_some_and(|c| c.contains(needle)));
        arr.push(json!({ "type": "command", "command": cmd, "cwd": ".", "timeout": 5 }));
    }
}

fn render_opencode_harness_plugin(kite_bin: &str) -> String {
    if crate::standalone::is_standalone_ctx_bin(kite_bin) {
        return crate::standalone::render_opencode_standalone_plugin(kite_bin);
    }
    let escaped_bin = serde_json::to_string(kite_bin).unwrap_or_else(|_| "\"kite\"".to_string());
    format!(
        r#"// Kite Harness OpenCode plugin — fail-open lifecycle hooks (SessionStart, PreToolUse, PostToolUse, PreCompact, Stop, SessionEnd).
import {{ execFileSync }} from "node:child_process";

const KITE_BIN = {escaped_bin};

function runKiteHook(args: string[], stdinPayload?: string): Record<string, unknown> | null {{
  try {{
    const out = execFileSync(KITE_BIN, args, {{
      input: stdinPayload,
      encoding: "utf8",
      timeout: 4000,
      stdio: [stdinPayload !== undefined ? "pipe" : "ignore", "pipe", "ignore"],
      windowsHide: true,
    }});
    const trimmed = out.trim();
    return trimmed ? (JSON.parse(trimmed) as Record<string, unknown>) : {{}};
  }} catch {{
    return null;
  }}
}}

export default {{
  id: "kite-harness",
  name: "Kite Unified Memory & Harness",
  async server() {{
    return {{
      "session.created": async (input: any) => {{
        runKiteHook(["ctx", "session-start"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "tool.execute.before": async (input: any, output: any) => {{
        const tool = String(input?.tool ?? input?.name ?? "").toLowerCase();
        if (tool !== "bash" && tool !== "shell") return;
        const args = output?.args ?? input?.args;
        if (!args || typeof args.command !== "string") return;
        const parsed = runKiteHook(["ctx", "hook-rewrite", "--agent", "opencode", "--command", args.command]);
        if (parsed && typeof parsed.command === "string" && parsed.command.trim() && parsed.command !== args.command) {{
          args.command = parsed.command;
        }}
      }},
      "tool.execute.after": async (input: any, output: any) => {{
        const payload = JSON.stringify({{
          session_id: input?.sessionID ?? input?.sessionId ?? input?.session_id ?? "",
          tool_name: input?.tool ?? input?.name ?? "",
          tool_input: input?.args ?? {{}},
          tool_response: output?.output ?? output?.text ?? "",
          is_error: Boolean(output?.isError ?? output?.is_error),
        }});
        const parsed = runKiteHook(["ctx", "hook-event", "--agent", "opencode", "--event", "PostToolUse"], payload);
        const msg = parsed?.additionalContext ?? parsed?.systemMessage;
        if (typeof msg === "string" && msg.trim() && typeof output?.output === "string") {{
          output.output = `${{output.output}}\n\n${{msg}}`;
        }}
      }},
      "session.compacting": async (input: any) => {{
        runKiteHook(["ctx", "hook-event", "--agent", "opencode", "--event", "PreCompact"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "session.idle": async (input: any) => {{
        runKiteHook(["ctx", "hook-event", "--agent", "opencode", "--event", "Stop"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "session.deleted": async (input: any) => {{
        runKiteHook(["ctx", "hook-event", "--agent", "opencode", "--event", "SessionEnd"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
    }};
  }},
}};
"#
    )
}

fn merge_claude_permission_guardrails(root: &mut Value) {
    let obj = ensure_object(root);
    let perms = ensure_object(obj.entry("permissions").or_insert_with(|| json!({})));
    let deny_val = perms.entry("deny").or_insert_with(|| json!([]));
    if !deny_val.is_array() {
        *deny_val = json!([]);
    }
    let deny_arr = deny_val.as_array_mut().expect("permissions.deny array");
    for pat in SENSITIVE_FILE_PATTERNS {
        let rule = format!("Read({pat})");
        if !deny_arr.iter().any(|v| v.as_str() == Some(rule.as_str())) {
            deny_arr.push(Value::String(rule));
        }
    }
}

fn merge_opencode_permission_guardrails(root: &mut Value) {
    let obj = ensure_object(root);
    let perm = ensure_object(obj.entry("permission").or_insert_with(|| json!({})));
    let read_perm = ensure_object(perm.entry("read").or_insert_with(|| json!({})));
    for pat in SENSITIVE_FILE_PATTERNS {
        read_perm
            .entry((*pat).to_string())
            .or_insert_with(|| Value::String("deny".to_string()));
    }
}

fn merge_generic_permission_guardrails(root: &mut Value) {
    let obj = ensure_object(root);
    let perms = ensure_object(obj.entry("permissions").or_insert_with(|| json!({})));
    let deny_val = perms.entry("deny").or_insert_with(|| json!([]));
    if !deny_val.is_array() {
        *deny_val = json!([]);
    }
    let deny_arr = deny_val.as_array_mut().expect("permissions.deny array");
    for pat in SENSITIVE_FILE_PATTERNS {
        if !deny_arr.iter().any(|v| v.as_str() == Some(*pat)) {
            deny_arr.push(Value::String((*pat).to_string()));
        }
    }
}

/// Safely update Codex `config.toml`, preserving all user tables and comments.
pub(crate) fn update_codex_config_toml(
    existing: &str,
    wire_kite_memory: bool,
    replace_external_memory: bool,
    options: &HarnessOptions,
) -> (String, Vec<String>) {
    update_toml_mcp_config(existing, wire_kite_memory, replace_external_memory, true, false, options)
}

pub(crate) fn update_toml_mcp_config(
    existing: &str,
    wire_kite_memory: bool,
    replace_external_memory: bool,
    strip_codex_directives: bool,
    include_enabled_flag: bool,
    options: &HarnessOptions,
) -> (String, Vec<String>) {
    let mut working = existing.to_string();
    let mut removed_legacy = Vec::new();
    if replace_external_memory {
        let (stripped, removed) = strip_toml_mcp_sections(&working, |name| {
            let lower = name.to_ascii_lowercase();
            lower != "kite-memory" && !lower.starts_with("kite-") && is_legacy_external_memory_key(&lower)
        });
        working = stripped;
        removed_legacy = removed;
        if strip_codex_directives {
            let (no_dir, removed_dirs) = legacy_cleanup::strip_legacy_codex_directives(&working);
            working = no_dir;
            removed_legacy.extend(removed_dirs);
        }
    }
    if wire_kite_memory {
        let block = render_toml_mcp_block(options, include_enabled_flag);
        if let (Some(start_idx), Some(end_rel)) = (working.find(CODEX_MCP_START), working.find(CODEX_MCP_END)) {
            if start_idx <= end_rel {
                let end_idx = end_rel + CODEX_MCP_END.len();
                let mut updated = String::with_capacity(working.len() + block.len());
                updated.push_str(&working[..start_idx]);
                updated.push_str(&block);
                updated.push_str(&working[end_idx..]);
                if !updated.ends_with('\n') {
                    updated.push('\n');
                }
                return (updated, removed_legacy);
            }
        }
        let (cleaned, _) = strip_toml_mcp_sections(&working, |name| name.eq_ignore_ascii_case("kite-memory"));
        let trimmed = cleaned.trim_end();
        let updated = if trimmed.is_empty() {
            format!("{block}\n")
        } else {
            format!("{trimmed}\n\n{block}\n")
        };
        return (updated, removed_legacy);
    }
    if !working.is_empty() && !working.ends_with('\n') {
        working.push('\n');
    }
    (working, removed_legacy)
}

fn render_toml_mcp_block(options: &HarnessOptions, include_enabled_flag: bool) -> String {
    if let Some(url) = options.memory_http_url.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let mut lines = vec![
            CODEX_MCP_START.to_string(),
            "[mcp_servers.kite-memory]".to_string(),
            format!("url = \"{}\"", escape_toml_string(url)),
        ];
        if let Some(token) = options.memory_http_token.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            lines.push(format!(
                "http_headers = {{ Authorization = \"{}\" }}",
                escape_toml_string(&format!("Bearer {token}"))
            ));
        }
        if include_enabled_flag {
            lines.push("enabled = true".to_string());
        }
        lines.push(CODEX_MCP_END.to_string());
        lines.join("\n")
    } else {
        let bin = options.effective_kite_bin();
        let args_toml = crate::standalone::format_ctx_argv(bin, &["memory-mcp"])
            .into_iter()
            .map(|a| format!("\"{}\"", escape_toml_string(&a)))
            .collect::<Vec<_>>()
            .join(", ");
        let enabled_line = if include_enabled_flag { "\nenabled = true" } else { "" };
        format!(
            "{CODEX_MCP_START}\n[mcp_servers.kite-memory]\ncommand = \"{}\"\nargs = [{args_toml}]{enabled_line}\n{CODEX_MCP_END}",
            escape_toml_string(bin)
        )
    }
}

fn escape_toml_string(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            other => out.push(other),
        }
    }
    out
}

fn parse_toml_mcp_server_header(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if !trimmed.starts_with('[') || !trimmed.ends_with(']') || trimmed.starts_with("[[") {
        return None;
    }
    let rest = trimmed[1..trimmed.len() - 1].trim().strip_prefix("mcp_servers.")?;
    let unquoted = rest.split('.').next()?.trim().trim_matches('"').trim_matches('\'').trim();
    (!unquoted.is_empty()).then(|| unquoted.to_string())
}

fn extract_legacy_toml_mcp_sections(raw: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in raw.lines() {
        if let Some(name) = parse_toml_mcp_server_header(line) {
            let lower = name.to_ascii_lowercase();
            if lower != "kite-memory"
                && !lower.starts_with("kite-")
                && is_legacy_external_memory_key(&lower)
                && !found.contains(&name)
            {
                found.push(name);
            }
        }
    }
    found
}

fn strip_toml_mcp_sections<F: Fn(&str) -> bool>(raw: &str, predicate: F) -> (String, Vec<String>) {
    let mut kept_lines = Vec::new();
    let mut removed_names = Vec::new();
    let mut skipping = false;
    for line in raw.lines() {
        let trimmed = line.trim();
        let header = trimmed.split('#').next().unwrap_or(trimmed).trim();
        if header.starts_with("[[") && header.ends_with("]]") {
            skipping = false;
        } else if header.starts_with('[') && header.ends_with(']') {
            if let Some(name) = parse_toml_mcp_server_header(header) {
                if predicate(&name) {
                    skipping = true;
                    if !removed_names.contains(&name) {
                        removed_names.push(name);
                    }
                    continue;
                }
            }
            skipping = false;
        }
        if !skipping {
            kept_lines.push(line);
        }
    }
    let mut out = kept_lines.join("\n");
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    let trimmed = out.trim_end().to_string();
    if trimmed.is_empty() {
        (String::new(), removed_names)
    } else {
        (format!("{trimmed}\n"), removed_names)
    }
}

/// Preserve any leading JSONC `//` line or `/* ... */` block comment header from
/// `existing_raw` when re-serializing `new_json`.
pub fn preserve_leading_jsonc_comments(existing_raw: &str, new_json: &str) -> String {
    let cleaned = existing_raw.trim_start_matches('\u{feff}');
    let mut pos = 0usize;
    let mut last_comment_end: Option<usize> = None;

    while pos < cleaned.len() {
        let rest = &cleaned[pos..];
        let ws_len = rest
            .char_indices()
            .find(|&(_, ch)| !ch.is_whitespace())
            .map(|(i, _)| i)
            .unwrap_or(rest.len());
        pos += ws_len;
        if pos >= cleaned.len() {
            break;
        }

        let rem = &cleaned[pos..];
        if rem.starts_with("//") {
            let line_end = rem.find('\n').map(|i| pos + i).unwrap_or(cleaned.len());
            let trimmed_end = cleaned[pos..line_end].trim_end_matches('\r').len() + pos;
            last_comment_end = Some(trimmed_end);
            pos = if line_end < cleaned.len() {
                line_end + 1
            } else {
                cleaned.len()
            };
        } else if rem.starts_with("/*") {
            let Some(rel_close) = rem[2..].find("*/") else {
                break;
            };
            let close_end = pos + 2 + rel_close + 2;
            last_comment_end = Some(close_end);
            pos = close_end;
        } else {
            break;
        }
    }

    let Some(end) = last_comment_end else {
        return new_json.to_string();
    };
    let header = cleaned[..end].trim_start_matches(['\r', '\n']).trim_end();
    if header.is_empty() {
        return new_json.to_string();
    }
    let body = new_json.trim_start();
    format!("{header}\n{body}")
}

fn strip_jsonc_comments(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars().peekable();
    let mut in_string = false;
    let mut escaped = false;

    while let Some(ch) = chars.next() {
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }

        if ch == '"' {
            in_string = true;
            out.push(ch);
        } else if ch == '/' {
            match chars.peek().copied() {
                Some('/') => {
                    chars.next();
                    for c in chars.by_ref() {
                        if c == '\n' {
                            out.push('\n');
                            break;
                        }
                    }
                }
                Some('*') => {
                    chars.next();
                    let mut prev_star = false;
                    for c in chars.by_ref() {
                        if prev_star && c == '/' {
                            break;
                        }
                        if c == '\n' {
                            out.push('\n');
                        }
                        prev_star = c == '*';
                    }
                }
                _ => out.push(ch),
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn strip_json_trailing_commas(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_string = false;
    let mut escaped = false;

    for (pos, ch) in raw.char_indices() {
        if in_string {
            out.push(ch);
            if escaped {
                escaped = false;
            } else if ch == '\\' {
                escaped = true;
            } else if ch == '"' {
                in_string = false;
            }
            continue;
        }

        if ch == '"' {
            in_string = true;
            out.push(ch);
        } else if ch == ',' {
            let rest = raw[pos + 1..].trim_start();
            if rest.starts_with('}') || rest.starts_with(']') {
                continue;
            }
            out.push(ch);
        } else {
            out.push(ch);
        }
    }
    out
}

pub(crate) fn parse_json_str(raw: &str) -> Result<Value> {
    let cleaned = raw.trim_start_matches('\u{feff}');
    let no_comments = strip_jsonc_comments(cleaned);
    let normalized = strip_json_trailing_commas(&no_comments);
    let trimmed = normalized.trim();
    if trimmed.is_empty() {
        return Ok(json!({}));
    }
    serde_json::from_str(trimmed).map_err(CtxError::Json)
}

fn pretty_json_preserving_comments(path: &Path, val: &Value) -> Result<String> {
    let rendered = pretty_json(val)?;
    if path.is_file() {
        if let Ok(existing_raw) = std::fs::read_to_string(path) {
            return Ok(preserve_leading_jsonc_comments(&existing_raw, &rendered));
        }
    }
    Ok(rendered)
}

pub(crate) fn read_json_object_or_empty(path: &Path) -> Result<Value> {
    if !path.is_file() {
        return Ok(json!({}));
    }
    let raw = std::fs::read_to_string(path)?;
    let val = parse_json_str(&raw)?;
    if !val.is_object() {
        return Err(CtxError::InvalidInput(format!("expected JSON object in {}", path.display())));
    }
    Ok(val)
}

pub(crate) fn read_text_or_empty(path: &Path) -> Result<String> {
    if !path.is_file() {
        return Ok(String::new());
    }
    Ok(std::fs::read_to_string(path)?)
}

fn ensure_object(val: &mut Value) -> &mut Map<String, Value> {
    if !val.is_object() {
        *val = json!({});
    }
    val.as_object_mut().expect("JSON object")
}

pub(crate) fn pretty_json(val: &Value) -> Result<String> {
    let mut s = serde_json::to_string_pretty(val)?;
    s.push('\n');
    Ok(s)
}

/// Index desired file content overrides by path for projected rule-budget calculation.
pub(crate) fn index_planned_overrides(plans: &[DesiredFilePlan]) -> BTreeMap<PathBuf, Option<String>> {
    let mut map = BTreeMap::new();
    for p in plans {
        map.insert(p.path.clone(), p.desired_content.clone());
    }
    map
}
