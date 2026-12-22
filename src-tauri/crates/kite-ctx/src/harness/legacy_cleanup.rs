//! Complete legacy external memory cleanup helpers for the Multi-Host Harness Manager.
//!
//! Covers secondary host config locations, nested MCP server maps, legacy plugin files,
//! Codex instruction directives, and duplicate legacy memory protocol HTML blocks while
//! preserving all user-authored sections and transactional backup/rollback safety.

use std::path::{Path, PathBuf};

use serde_json::Value;

use crate::error::Result;
use crate::harness::adapters::{
    collect_legacy_mcp_entries_from_file, is_legacy_external_memory_mcp_entry, pretty_json,
    read_json_object_or_empty, read_text_or_empty, remove_legacy_mcp_servers,
    update_toml_mcp_config, DesiredFilePlan,
};
use crate::harness::types::{HarnessComponent, HarnessHost, HarnessOptions};

const LEGACY_BLOCK_MARKERS: &[(&str, &str)] = &[
    (
        "<!-- gentle-ai:engram-protocol -->",
        "<!-- /gentle-ai:engram-protocol -->",
    ),
    ("<!-- engram:start -->", "<!-- engram:end -->"),
];

const KITE_DUPLICATE_BLOCK_MARKERS: &[(&str, &str)] = &[
    (
        "<!-- kite-harness:memory:start -->",
        "<!-- kite-harness:memory:end -->",
    ),
    (
        "<!-- kite-harness:odd:start -->",
        "<!-- kite-harness:odd:end -->",
    ),
    (
        "<!-- kite-harness:ctx:start -->",
        "<!-- kite-harness:ctx:end -->",
    ),
    ("<!-- kite-ctx:start -->", "<!-- kite-ctx:end -->"),
    ("<!-- kite-dispatch:start -->", "<!-- kite-dispatch:end -->"),
];

/// Return true if a plugin directory name or filename stem belongs to a legacy external memory plugin
/// (never matches Kite-owned `kite-*` plugins).
pub(crate) fn is_legacy_memory_plugin_stem(raw: &str) -> bool {
    let lower = raw.trim().to_ascii_lowercase();
    if lower.is_empty() || lower.starts_with("kite-") {
        return false;
    }
    lower.contains("engram")
        || matches!(lower.as_str(), "mcp-memory" | "memory-mcp" | "external-memory")
}

/// Remove legacy external memory entries nested inside OpenCode's `mcp.servers.*` object.
pub(crate) fn remove_legacy_nested_opencode_servers(root: &mut Value) -> Vec<String> {
    let mut removed = Vec::new();
    let Some(mcp_obj) = root.get_mut("mcp").and_then(Value::as_object_mut) else {
        return removed;
    };
    let Some(servers) = mcp_obj.get_mut("servers").and_then(Value::as_object_mut) else {
        return removed;
    };
    let is_server_def = servers.contains_key("command")
        || servers.contains_key("url")
        || servers.contains_key("serverUrl")
        || servers.contains_key("type");
    if is_server_def {
        return removed;
    }
    let keys: Vec<String> = servers
        .iter()
        .filter(|(k, v)| is_legacy_external_memory_mcp_entry(k, v))
        .map(|(k, _)| k.clone())
        .collect();
    for key in keys {
        servers.remove(&key);
        let label = format!("servers.{key}");
        if !removed.contains(&label) {
            removed.push(label);
        }
    }
    removed.sort();
    removed
}

/// Detect legacy external memory entries nested inside OpenCode's `mcp.servers.*` object.
pub(crate) fn collect_legacy_nested_opencode_entries(
    val: &Value,
    path: &Path,
    out: &mut Vec<(PathBuf, String)>,
) {
    let Some(servers) = val
        .get("mcp")
        .and_then(|m| m.get("servers"))
        .and_then(Value::as_object)
    else {
        return;
    };
    let is_server_def = servers.contains_key("command")
        || servers.contains_key("url")
        || servers.contains_key("serverUrl")
        || servers.contains_key("type");
    if is_server_def {
        return;
    }
    for (key, entry) in servers {
        if is_legacy_external_memory_mcp_entry(key, entry) {
            out.push((path.to_path_buf(), format!("servers.{key}")));
        }
    }
}

/// List non-symlink legacy external memory plugin files under `~/.config/opencode/plugins/`.
pub(crate) fn find_legacy_opencode_plugin_files(home: &Path) -> Vec<PathBuf> {
    let plugins_dir = home.join(".config").join("opencode").join("plugins");
    let Ok(entries) = std::fs::read_dir(&plugins_dir) else {
        return Vec::new();
    };
    let mut files: Vec<PathBuf> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            let meta = std::fs::symlink_metadata(&path).ok()?;
            if meta.file_type().is_symlink() || !meta.is_file() {
                return None;
            }
            let ext = path.extension()?.to_str()?.to_ascii_lowercase();
            if !matches!(ext.as_str(), "ts" | "js" | "mjs" | "cjs") {
                return None;
            }
            let stem = path.file_stem()?.to_str()?;
            is_legacy_memory_plugin_stem(stem).then_some(path)
        })
        .collect();
    files.sort();
    files
}

/// Plan transactional removal of legacy external memory OpenCode plugin files (e.g. `engram.ts`).
pub(crate) fn plan_legacy_opencode_plugin_disables(
    home: &Path,
    plans: &mut Vec<DesiredFilePlan>,
) {
    for path in find_legacy_opencode_plugin_files(home) {
        let name = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("legacy-plugin")
            .to_string();
        plans.push(DesiredFilePlan {
            host: HarnessHost::OpenCode,
            component: HarnessComponent::MemoryMcp,
            path,
            desired_content: None,
            force_disable_kind: true,
            summary: format!(
                "archive and disable legacy external memory OpenCode plugin {name} (backed up for rollback)"
            ),
        });
    }
}

/// Inspect secondary Antigravity config locations (`~/.gemini/antigravity/settings.json` and
/// lingering legacy memory plugin manifests under `~/.gemini/config/plugins/`).
pub(crate) fn collect_legacy_antigravity_secondary_entries(
    home: &Path,
    out: &mut Vec<(PathBuf, String)>,
) {
    let agy_settings = home.join(".gemini").join("antigravity").join("settings.json");
    collect_legacy_mcp_entries_from_file(HarnessHost::Antigravity, &agy_settings, out);

    let plugins_dir = home.join(".gemini").join("config").join("plugins");
    if let Ok(entries) = std::fs::read_dir(&plugins_dir) {
        let mut dirs: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.is_dir())
            .collect();
        dirs.sort();
        for dir in dirs {
            let Some(dir_name) = dir.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if !is_legacy_memory_plugin_stem(dir_name) {
                continue;
            }
            let manifest = dir.join("plugin.json");
            if manifest.is_file() {
                out.push((manifest, format!("plugin:{dir_name}")));
            }
        }
    }
}

/// Plan transactional cleanup of secondary Antigravity legacy memory files:
/// - `~/.gemini/antigravity/settings.json` legacy `mcpServers` entries
/// - `~/.gemini/config/plugins/<legacy-memory-plugin>/{mcp_config.json,plugin.json,hooks.json}`
/// - `~/.gemini/config/gentle-ai/guidance.md` duplicate legacy memory protocol block
pub(crate) fn plan_legacy_antigravity_cleanup(
    home: &Path,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    // 1. Clean legacy entries from ~/.gemini/antigravity/settings.json if present.
    let agy_settings = home.join(".gemini").join("antigravity").join("settings.json");
    if agy_settings.is_file() {
        let mut root = read_json_object_or_empty(&agy_settings)?;
        let removed = remove_legacy_mcp_servers(&mut root, &["mcpServers", "mcp_servers"]);
        if !removed.is_empty() {
            plans.push(DesiredFilePlan {
                host: HarnessHost::Antigravity,
                component: HarnessComponent::MemoryMcp,
                path: agy_settings,
                desired_content: Some(pretty_json(&root)?),
                force_disable_kind: true,
                summary: format!(
                    "disable legacy external memory MCP in antigravity/settings.json ({})",
                    removed.join(", ")
                ),
            });
        }
    }

    // 2. Clean external Antigravity plugins under ~/.gemini/config/plugins/*.
    let plugins_dir = home.join(".gemini").join("config").join("plugins");
    if let Ok(entries) = std::fs::read_dir(&plugins_dir) {
        let mut plugin_dirs: Vec<PathBuf> = entries
            .flatten()
            .filter_map(|e| {
                let p = e.path();
                let name = e.file_name().to_string_lossy().to_ascii_lowercase();
                if !p.is_dir() || name.starts_with("kite-") {
                    return None;
                }
                Some(p)
            })
            .collect();
        plugin_dirs.sort();

        for plugin_dir in plugin_dirs {
            let dir_name = plugin_dir
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("plugin");
            let is_dedicated_legacy_plugin = is_legacy_memory_plugin_stem(dir_name);
            let mcp_file = plugin_dir.join("mcp_config.json");
            let mut removed = Vec::new();
            let mut remaining_servers = 0usize;
            let mut updated_mcp_root: Option<Value> = None;

            if mcp_file.is_file() {
                let mut root = read_json_object_or_empty(&mcp_file)?;
                removed = remove_legacy_mcp_servers(&mut root, &["mcpServers", "mcp_servers"]);
                remaining_servers = count_mcp_servers(&root);
                updated_mcp_root = Some(root);
            }

            if is_dedicated_legacy_plugin && remaining_servers == 0 {
                // Dedicated legacy external memory plugin with zero non-legacy servers left:
                // archive and remove manifest, mcp_config, and hooks so host stops loading it.
                for fname in ["hooks.json", "mcp_config.json", "plugin.json"] {
                    let target = plugin_dir.join(fname);
                    if target.is_file() {
                        plans.push(DesiredFilePlan {
                            host: HarnessHost::Antigravity,
                            component: if fname == "hooks.json" {
                                HarnessComponent::Hooks
                            } else {
                                HarnessComponent::MemoryMcp
                            },
                            path: target,
                            desired_content: None,
                            force_disable_kind: true,
                            summary: format!(
                                "archive and disable legacy external memory plugin file {dir_name}/{fname} (backed up for rollback)"
                            ),
                        });
                    }
                }
            } else if !removed.is_empty() {
                let plugin_hooks = plugin_dir.join("hooks.json");
                if plugin_hooks.is_file() {
                    plans.push(DesiredFilePlan {
                        host: HarnessHost::Antigravity,
                        component: HarnessComponent::Hooks,
                        path: plugin_hooks,
                        desired_content: None,
                        force_disable_kind: true,
                        summary: "archive and disable legacy external memory plugin hooks (backed up for rollback)".to_string(),
                    });
                }
                if let Some(root) = updated_mcp_root {
                    plans.push(DesiredFilePlan {
                        host: HarnessHost::Antigravity,
                        component: HarnessComponent::MemoryMcp,
                        path: mcp_file,
                        desired_content: Some(pretty_json(&root)?),
                        force_disable_kind: true,
                        summary: format!(
                            "disable legacy external memory MCP in plugin ({})",
                            removed.join(", ")
                        ),
                    });
                }
            }
        }
    }

    // 3. Strip legacy memory protocol block from ~/.gemini/config/gentle-ai/guidance.md if present.
    let guidance_path = home
        .join(".gemini")
        .join("config")
        .join("gentle-ai")
        .join("guidance.md");
    if guidance_path.is_file() {
        if let Ok(raw) = std::fs::read_to_string(&guidance_path) {
            let (cleaned, changed) = strip_legacy_memory_protocol_blocks(&raw);
            if changed {
                plans.push(DesiredFilePlan {
                    host: HarnessHost::Antigravity,
                    component: HarnessComponent::AlwaysOnRules,
                    path: guidance_path,
                    desired_content: Some(cleaned),
                    force_disable_kind: true,
                    summary: "strip duplicate legacy external memory protocol block from gentle-ai/guidance.md".to_string(),
                });
            }
        }
    }

    Ok(())
}

fn count_mcp_servers(root: &Value) -> usize {
    let mut total = 0usize;
    for key in ["mcpServers", "mcp_servers", "mcp"] {
        total += root.get(key).and_then(Value::as_object).map_or(0, |m| m.len());
    }
    total
}

/// Detect legacy external memory instruction-file directives in Codex `config.toml`.
pub(crate) fn find_legacy_codex_directives(raw: &str) -> Vec<String> {
    let mut found = Vec::new();
    for line in raw.lines() {
        if let Some(label) = legacy_codex_directive_label(line) {
            if !found.contains(&label) {
                found.push(label);
            }
        }
    }
    found
}

/// Strip legacy external memory instruction-file directives and hook comment headers from Codex TOML.
pub(crate) fn strip_legacy_codex_directives(raw: &str) -> (String, Vec<String>) {
    let mut kept = Vec::new();
    let mut removed = Vec::new();
    for line in raw.lines() {
        if let Some(label) = legacy_codex_directive_label(line) {
            if !removed.contains(&label) {
                removed.push(label);
            }
            continue;
        }
        if line.trim().to_ascii_lowercase().starts_with("# engram-windows-hook-command") {
            if !removed.iter().any(|r| r == "engram-hook-header") {
                removed.push("engram-hook-header".to_string());
            }
            continue;
        }
        kept.push(line);
    }
    let mut out = kept.join("\n");
    while out.contains("\n\n\n") {
        out = out.replace("\n\n\n", "\n\n");
    }
    let trimmed = out.trim_end().to_string();
    if trimmed.is_empty() {
        (String::new(), removed)
    } else {
        (format!("{trimmed}\n"), removed)
    }
}

fn legacy_codex_directive_label(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('[') {
        return None;
    }
    let (raw_key, raw_val) = trimmed.split_once('=')?;
    let key = raw_key.trim();
    if !matches!(
        key,
        "model_instructions_file" | "experimental_compact_prompt_file"
    ) {
        return None;
    }
    let lower_val = raw_val.to_ascii_lowercase();
    if lower_val.contains("engram")
        || lower_val.contains("mcp-memory")
        || lower_val.contains("memory-mcp")
    {
        return Some(key.to_string());
    }
    None
}

/// Plan transactional archival/removal of legacy `~/.codex/engram-*.md` instruction files.
pub(crate) fn plan_legacy_codex_instruction_disables(
    home: &Path,
    plans: &mut Vec<DesiredFilePlan>,
) {
    let codex_dir = home.join(".codex");
    for fname in ["engram-instructions.md", "engram-compact-prompt.md"] {
        let path = codex_dir.join(fname);
        if path.is_file() {
            plans.push(DesiredFilePlan {
                host: HarnessHost::Codex,
                component: HarnessComponent::AlwaysOnRules,
                path,
                desired_content: None,
                force_disable_kind: true,
                summary: format!(
                    "archive and disable legacy external memory Codex prompt file {fname} (backed up for rollback)"
                ),
            });
        }
    }
}

/// Strip duplicate delimited legacy external memory protocol blocks (such as
/// `<!-- gentle-ai:engram-protocol --> ... <!-- /gentle-ai:engram-protocol -->`)
/// while preserving all surrounding persona, codegraph, orchestrator, Kite, and user sections.
pub(crate) fn strip_legacy_memory_protocol_blocks(existing: &str) -> (String, bool) {
    strip_delimited_marker_blocks(existing, LEGACY_BLOCK_MARKERS)
}

/// Strip Kite-managed duplicate instruction blocks (`kite-harness:{memory,odd,ctx}`,
/// `kite-ctx`, and `kite-dispatch`) from `~/.gemini/GEMINI.md` when Antigravity manages
/// `~/.gemini/config/rules/`. Strictly preserves all user prose and external blocks
/// (such as `<!-- CODEGRAPH_START --> ... <!-- CODEGRAPH_END -->`).
pub(crate) fn strip_kite_managed_duplicate_blocks(existing: &str) -> (String, bool) {
    let (cleaned, changed) = strip_delimited_marker_blocks(existing, KITE_DUPLICATE_BLOCK_MARKERS);
    if !changed {
        return (cleaned, false);
    }
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        (String::new(), true)
    } else {
        (format!("{trimmed}\n"), true)
    }
}

fn strip_delimited_marker_blocks(existing: &str, markers: &[(&str, &str)]) -> (String, bool) {
    let mut current = existing.to_string();
    let mut changed = false;

    for &(start_marker, end_marker) in markers {
        while let Some(start_idx) = current.find(start_marker) {
            let search_from = start_idx + start_marker.len();
            let Some(rel_end) = current[search_from..].find(end_marker) else {
                break;
            };
            let mut end_idx = search_from + rel_end + end_marker.len();
            // Consume a single trailing newline pair so removing the block leaves clean spacing.
            let bytes = current.as_bytes();
            if end_idx < bytes.len() && bytes[end_idx] == b'\r' {
                end_idx += 1;
            }
            if end_idx < bytes.len() && bytes[end_idx] == b'\n' {
                end_idx += 1;
            }
            let mut next = String::with_capacity(current.len());
            next.push_str(&current[..start_idx]);
            next.push_str(&current[end_idx..]);
            current = next;
            changed = true;
        }
    }

    if changed {
        while current.contains("\r\n\r\n\r\n") {
            current = current.replace("\r\n\r\n\r\n", "\r\n\r\n");
        }
        while current.contains("\n\n\n") {
            current = current.replace("\n\n\n", "\n\n");
        }
    }

    (current, changed)
}

/// Plan transactional cleanup of Antigravity duplicate Kite rules & hooks when
/// `kite-harness` manages `~/.gemini/config/rules/` and `~/.gemini/config/plugins/kite-harness/`:
/// - Strips Kite-managed duplicate blocks from `~/.gemini/GEMINI.md` (preserving user prose and CodeGraph)
/// - Archives/disables `plugins/kite-ctx/hooks.json`
/// - Archives/disables `plugins/kite-ctx/rules/AGENTS.md`
/// - Keeps `plugins/kite-dispatch/rules/AGENTS.md` as the single canonical Antigravity copy for dispatch rules
pub(crate) fn plan_antigravity_duplicate_kite_disables(
    home: &Path,
    disable_rules: bool,
    disable_hooks: bool,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    let plugins_dir = home.join(".gemini").join("config").join("plugins");

    if disable_rules {
        let gemini_md = home.join(".gemini").join("GEMINI.md");
        if gemini_md.is_file() {
            let existing = read_text_or_empty(&gemini_md)?;
            let (cleaned, changed) = strip_kite_managed_duplicate_blocks(&existing);
            if changed {
                plans.push(DesiredFilePlan {
                    host: HarnessHost::Antigravity,
                    component: HarnessComponent::AlwaysOnRules,
                    path: gemini_md,
                    desired_content: Some(cleaned),
                    force_disable_kind: true,
                    summary: "strip duplicate Kite-managed rule blocks from ~/.gemini/GEMINI.md (managed in ~/.gemini/config/rules/)".to_string(),
                });
            }
        }

        let target = plugins_dir.join("kite-ctx").join("rules").join("AGENTS.md");
        if target.is_file() {
            plans.push(DesiredFilePlan {
                host: HarnessHost::Antigravity,
                component: HarnessComponent::AlwaysOnRules,
                path: target,
                desired_content: None,
                force_disable_kind: true,
                summary: "archive and disable duplicate Antigravity plugin rule kite-ctx/rules/AGENTS.md (backed up for rollback)".to_string(),
            });
        }
    }

    if disable_hooks {
        let legacy_ctx_hooks = plugins_dir.join("kite-ctx").join("hooks.json");
        if legacy_ctx_hooks.is_file() {
            plans.push(DesiredFilePlan {
                host: HarnessHost::Antigravity,
                component: HarnessComponent::Hooks,
                path: legacy_ctx_hooks,
                desired_content: None,
                force_disable_kind: true,
                summary: "archive and disable duplicate Antigravity plugin hooks plugins/kite-ctx/hooks.json (backed up for rollback)".to_string(),
            });
        }
    }

    Ok(())
}

/// Plan updating `~/.grok/config.toml` with `[mcp_servers.kite-memory]` and stripping
/// legacy external memory TOML sections when `replace_external_memory` is enabled.
pub(crate) fn plan_grok_config_toml(
    grok_toml_path: PathBuf,
    has_mcp: bool,
    options: &HarnessOptions,
    plans: &mut Vec<DesiredFilePlan>,
) -> Result<()> {
    let existing = read_text_or_empty(&grok_toml_path)?;
    let (desired, removed) = update_toml_mcp_config(
        &existing,
        has_mcp,
        options.replace_external_memory,
        false,
        true,
        options,
    );
    let mut parts = Vec::new();
    if has_mcp {
        parts.push("wire [mcp_servers.kite-memory] in Grok config.toml".to_string());
    }
    if !removed.is_empty() {
        parts.push(format!(
            "disable legacy external memory TOML sections ({})",
            removed.join(", ")
        ));
    }
    if !parts.is_empty() {
        plans.push(DesiredFilePlan {
            host: HarnessHost::Grok,
            component: HarnessComponent::MemoryMcp,
            path: grok_toml_path,
            desired_content: Some(desired),
            force_disable_kind: !has_mcp && options.replace_external_memory,
            summary: parts.join("; "),
        });
    }
    Ok(())
}

/// Return true if a TOML config file defines `[mcp_servers.kite-memory]`.
pub(crate) fn toml_has_kite_memory_mcp(raw: &str) -> bool {
    raw.lines().any(|line| {
        let t = line.trim();
        t == "[mcp_servers.kite-memory]"
            || t == "[mcp_servers.\"kite-memory\"]"
            || t == "[mcp_servers.'kite-memory']"
    })
}

#[cfg(test)]
mod tests {
    use std::fs;

    use serde_json::{json, Value};
    use tempfile::TempDir;

    use crate::harness::adapters::{
        build_host_desired_files, host_has_kite_memory_mcp, host_mcp_config_path, parse_json_str,
        preserve_leading_jsonc_comments, pretty_json,
    };
    use crate::harness::backup::{apply_harness, rollback_backup};
    use crate::harness::doctor::run_harness_doctor;
    use crate::harness::planner::plan_harness;
    use crate::harness::types::{HarnessComponent, HarnessHost, HarnessOptions};
    use crate::ContextEngine;

    #[test]
    fn preserve_leading_jsonc_comments_keeps_headers_and_parse_json_str_parses_result() {
        let existing = concat!(
            "// OpenCode workspace config (keep header)\n",
            "/* Multi-line JSONC\n",
            "   comment block */\n",
            "{\n",
            "  // inline comment\n",
            "  \"model\": \"claude-sonnet\",\n",
            "  \"url\": \"https://example.com/a//b\",\n",
            "}\n"
        );
        let parsed = parse_json_str(existing).unwrap();
        assert_eq!(parsed["model"], "claude-sonnet");
        assert_eq!(parsed["url"], "https://example.com/a//b");

        let mut updated_obj = parsed;
        updated_obj["mcp"] = json!({
            "kite-memory": {
                "type": "local",
                "command": ["kite", "ctx", "memory-mcp"],
                "enabled": true
            }
        });
        let new_json = pretty_json(&updated_obj).unwrap();
        let patched = preserve_leading_jsonc_comments(existing, &new_json);

        assert!(patched.starts_with("// OpenCode workspace config (keep header)\n"));
        assert!(patched.contains("/* Multi-line JSONC\n   comment block */\n{"));

        let reparsed = parse_json_str(&patched).unwrap();
        assert_eq!(reparsed["model"], "claude-sonnet");
        assert_eq!(reparsed["mcp"]["kite-memory"]["enabled"], true);

        let patched_again = preserve_leading_jsonc_comments(&patched, &new_json);
        assert_eq!(patched, patched_again);

        let tmp = TempDir::new().unwrap();
        let opencode_dir = tmp.path().join(".config").join("opencode");
        fs::create_dir_all(&opencode_dir).unwrap();
        let jsonc_path = opencode_dir.join("opencode.jsonc");
        fs::write(&jsonc_path, existing).unwrap();
        assert_eq!(host_mcp_config_path(HarnessHost::OpenCode, tmp.path()), jsonc_path);

        let plans = build_host_desired_files(
            HarnessHost::OpenCode,
            tmp.path(),
            &HarnessOptions {
                hosts: vec![HarnessHost::OpenCode],
                components: vec![HarnessComponent::MemoryMcp],
                ..HarnessOptions::default()
            },
        )
        .unwrap();
        assert_eq!(plans.len(), 1);
        let desired = plans[0].desired_content.as_deref().unwrap();
        assert!(desired.starts_with("// OpenCode workspace config (keep header)\n"));
        assert!(parse_json_str(desired).unwrap()["mcp"]["kite-memory"].is_object());
    }

    #[test]
    fn cutover_and_doctor_catch_and_clean_secondary_legacy_memory_locations_with_rollback() {
        let temp_home = TempDir::new().unwrap();
        let temp_kite = TempDir::new().unwrap();
        let home = temp_home.path();
        let kite_home = temp_kite.path();

        // 1. Antigravity: antigravity/settings.json with engram, empty gentle-ai-engram plugin dir, guidance.md block
        let agy_cfg = home.join(".gemini").join("config");
        let agy_plugin = agy_cfg.join("plugins").join("gentle-ai-engram");
        let agy_gentle = agy_cfg.join("gentle-ai");
        let agy_desktop = home.join(".gemini").join("antigravity");
        fs::create_dir_all(&agy_plugin).unwrap();
        fs::create_dir_all(&agy_gentle).unwrap();
        fs::create_dir_all(&agy_desktop).unwrap();
        fs::write(
            agy_plugin.join("plugin.json"),
            r#"{"name":"gentle-ai-engram","version":"0.1.0"}"#,
        )
        .unwrap();
        fs::write(agy_plugin.join("mcp_config.json"), r#"{"mcpServers":{}}"#).unwrap();
        let orig_agy_settings = serde_json::to_string_pretty(&json!({
            "mcpServers": {
                "codegraph": { "command": "codegraph", "args": ["serve", "--mcp"] },
                "engram": { "command": "engram.exe", "args": ["mcp", "--tools=agent"] }
            }
        }))
        .unwrap();
        fs::write(agy_desktop.join("settings.json"), &orig_agy_settings).unwrap();
        let orig_guidance = "<!-- gentle-ai:persona -->\nPersona\n<!-- /gentle-ai:persona -->\n\n<!-- gentle-ai:engram-protocol -->\nLegacy Engram Protocol\n<!-- /gentle-ai:engram-protocol -->\n\n<!-- gentle-ai:codegraph-guidance -->\nCodeGraph\n<!-- /gentle-ai:codegraph-guidance -->\n";
        fs::write(agy_gentle.join("guidance.md"), orig_guidance).unwrap();

        // 2. OpenCode: nested mcp.servers.engram + plugins/engram.ts + AGENTS.md legacy block
        let oc_dir = home.join(".config").join("opencode");
        let oc_plugins = oc_dir.join("plugins");
        fs::create_dir_all(&oc_plugins).unwrap();
        let orig_opencode_json = serde_json::to_string_pretty(&json!({
            "mcp": {
                "servers": {
                    "codegraph": { "type": "local", "command": ["codegraph", "serve", "--mcp"] },
                    "engram": { "type": "local", "command": ["engram.exe", "mcp", "--tools=agent"] }
                }
            }
        }))
        .unwrap();
        fs::write(oc_dir.join("opencode.json"), &orig_opencode_json).unwrap();
        fs::write(oc_plugins.join("engram.ts"), "// legacy engram opencode plugin\n").unwrap();
        fs::write(oc_dir.join("AGENTS.md"), orig_guidance).unwrap();

        // 3. Grok: config.toml with [mcp_servers.engram]
        let grok_dir = home.join(".grok");
        fs::create_dir_all(&grok_dir).unwrap();
        let orig_grok_toml = "[mcp_servers.context7]\nurl = \"https://mcp.context7.com/mcp\"\nenabled = true\n\n[mcp_servers.engram]\ncommand = \"engram.exe\"\nargs = [\"mcp\"]\nenabled = true\n";
        fs::write(grok_dir.join("config.toml"), orig_grok_toml).unwrap();

        // 4. Codex: config.toml with engram directives + prompt files + AGENTS.md legacy block
        let codex_dir = home.join(".codex");
        fs::create_dir_all(&codex_dir).unwrap();
        let orig_codex_toml = "# engram-windows-hook-command-v1: \"engram.exe\"\nmodel = \"gpt-5\"\nmodel_instructions_file = \"C:\\\\Users\\\\PC\\\\.codex\\\\engram-instructions.md\"\nexperimental_compact_prompt_file = \"C:\\\\Users\\\\PC\\\\.codex\\\\engram-compact-prompt.md\"\n\n[mcp_servers.context7]\nurl = \"https://mcp.context7.com/mcp\"\n";
        fs::write(codex_dir.join("config.toml"), orig_codex_toml).unwrap();
        fs::write(codex_dir.join("engram-instructions.md"), "# legacy instructions\n").unwrap();
        fs::write(codex_dir.join("engram-compact-prompt.md"), "# legacy compact\n").unwrap();
        fs::write(codex_dir.join("AGENTS.md"), orig_guidance).unwrap();

        // 5. Claude: CLAUDE.md legacy block
        let claude_dir = home.join(".claude");
        fs::create_dir_all(&claude_dir).unwrap();
        fs::write(claude_dir.join("CLAUDE.md"), orig_guidance).unwrap();

        // Preflight Doctor must detect EVERY split-brain gap (never false OK).
        let engine = ContextEngine::open_in_memory().unwrap();
        let before_doc = run_harness_doctor(&engine, home, home);
        let split_before = before_doc
            .checks
            .iter()
            .find(|c| c.name == "split_brain_external_memory")
            .unwrap();
        assert_eq!(split_before.status, "warn");
        assert!(split_before.detail.contains("antigravity:engram"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("antigravity:plugin:gentle-ai-engram"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("opencode:servers.engram"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("opencode:plugin:engram.ts"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("grok:engram"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("codex:model_instructions_file"), "detail: {}", split_before.detail);
        assert!(split_before.detail.contains("codex:experimental_compact_prompt_file"), "detail: {}", split_before.detail);

        // Apply transactional cutover with replace_external_memory = true.
        let opts = HarnessOptions {
            replace_external_memory: true,
            ..HarnessOptions::default()
        };
        let report = apply_harness(home, kite_home, &opts).unwrap();
        let backup_id = report.backup_id.expect("backup_id must exist");
        assert!(report.applied_count > 0);

        // Verify all secondary legacy artifacts are cleaned while preserving user configs.
        let agy_after: Value =
            serde_json::from_str(&fs::read_to_string(agy_desktop.join("settings.json")).unwrap())
                .unwrap();
        assert!(agy_after["mcpServers"].get("engram").is_none());
        assert!(agy_after["mcpServers"].get("codegraph").is_some());
        assert!(!agy_plugin.join("plugin.json").exists());
        assert!(!agy_plugin.join("mcp_config.json").exists());
        let guidance_after = fs::read_to_string(agy_gentle.join("guidance.md")).unwrap();
        assert!(!guidance_after.contains("gentle-ai:engram-protocol"));
        assert!(guidance_after.contains("gentle-ai:persona"));
        assert!(guidance_after.contains("gentle-ai:codegraph-guidance"));

        let oc_after: Value =
            serde_json::from_str(&fs::read_to_string(oc_dir.join("opencode.json")).unwrap())
                .unwrap();
        assert!(oc_after["mcp"]["servers"].get("engram").is_none());
        assert!(oc_after["mcp"]["servers"].get("codegraph").is_some());
        assert!(oc_after["mcp"].get("kite-memory").is_some());
        assert!(!oc_plugins.join("engram.ts").exists());

        let grok_after = fs::read_to_string(grok_dir.join("config.toml")).unwrap();
        assert!(!grok_after.contains("[mcp_servers.engram]"));
        assert!(grok_after.contains("[mcp_servers.kite-memory]"));
        assert!(grok_after.contains("[mcp_servers.context7]"));
        assert!(host_has_kite_memory_mcp(HarnessHost::Grok, home));

        let codex_after = fs::read_to_string(codex_dir.join("config.toml")).unwrap();
        assert!(!codex_after.contains("engram-instructions.md"));
        assert!(!codex_after.contains("engram-compact-prompt.md"));
        assert!(!codex_after.contains("engram-windows-hook-command"));
        assert!(codex_after.contains("[mcp_servers.kite-memory]"));
        assert!(!codex_dir.join("engram-instructions.md").exists());
        assert!(!codex_dir.join("engram-compact-prompt.md").exists());

        for rule_file in [
            claude_dir.join("CLAUDE.md"),
            codex_dir.join("AGENTS.md"),
            oc_dir.join("AGENTS.md"),
        ] {
            let text = fs::read_to_string(&rule_file).unwrap();
            assert!(!text.contains("gentle-ai:engram-protocol"), "{}", rule_file.display());
            assert!(text.contains("gentle-ai:persona"), "{}", rule_file.display());
            assert!(text.contains("kite-harness:memory:start"), "{}", rule_file.display());
        }

        // Doctor now reports 0 split-brain external memory items & full kite-memory wiring!
        let after_doc = run_harness_doctor(&engine, home, home);
        let split_after = after_doc
            .checks
            .iter()
            .find(|c| c.name == "split_brain_external_memory")
            .unwrap();
        assert_eq!(split_after.status, "ok", "unexpected detail: {}", split_after.detail);

        // Idempotent re-plan must have zero pending actions.
        let replan = plan_harness(home, &opts).unwrap();
        assert!(!replan.has_changes, "re-plan should be idempotent");

        // Rollback must restore every legacy file cleanly.
        let rolled = rollback_backup(kite_home, &backup_id).unwrap();
        assert!(!rolled.restored_files.is_empty());
        assert!(agy_plugin.join("plugin.json").is_file());
        assert!(oc_plugins.join("engram.ts").is_file());
        assert!(codex_dir.join("engram-instructions.md").is_file());
        assert_eq!(fs::read_to_string(grok_dir.join("config.toml")).unwrap(), orig_grok_toml);
        assert_eq!(fs::read_to_string(codex_dir.join("config.toml")).unwrap(), orig_codex_toml);
    }
}
