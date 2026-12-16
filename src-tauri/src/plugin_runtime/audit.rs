//! Plugin UI contribution parsing, secret redaction, and security audit summary.

use super::manifest::non_empty_str;
use crate::plugin_runtime::types::{
    DiscoveredPlugin, PluginAuditFindingDto, PluginAuditRiskLevel, PluginAuditSummaryDto,
    PluginMcpTransport, PluginUiContribution, PluginUiContributionKind, PluginUiPlacement,
};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};

pub const MAX_UI_CONTRIBUTIONS: usize = 16;

fn is_valid_ui_contribution_id(id: &str) -> bool {
    let bytes = id.as_bytes();
    if bytes.is_empty() || bytes.len() > 63 {
        return false;
    }
    let first = bytes[0];
    if !(first.is_ascii_lowercase() || first.is_ascii_digit()) {
        return false;
    }
    bytes[1..]
        .iter()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || *b == b'-')
}

fn is_safe_ui_target(target: &str) -> bool {
    !target.is_empty()
        && !target.contains("..")
        && !target.chars().any(|c| c.is_control())
}

fn parse_ui_contribution_kind(val: Option<&Value>) -> Option<PluginUiContributionKind> {
    let raw = val?.as_str()?.trim().to_ascii_lowercase();
    match raw.as_str() {
        "sidecar-view" => Some(PluginUiContributionKind::SidecarView),
        "mcp-app" => Some(PluginUiContributionKind::McpApp),
        "overlay" => Some(PluginUiContributionKind::Overlay),
        _ => None,
    }
}

fn parse_ui_placement(val: Option<&Value>) -> Option<PluginUiPlacement> {
    let raw = val?.as_str()?.trim().to_ascii_lowercase();
    match raw.as_str() {
        "right-dock" => Some(PluginUiPlacement::RightDock),
        "bottom-drawer" => Some(PluginUiPlacement::BottomDrawer),
        "overlay-dialog" => Some(PluginUiPlacement::OverlayDialog),
        "overlay-popup" => Some(PluginUiPlacement::OverlayPopup),
        "layout-surface" => Some(PluginUiPlacement::LayoutSurface),
        _ => None,
    }
}

pub fn parse_ui_contributions(manifest: &Value) -> Vec<PluginUiContribution> {
    let Some(arr) = manifest
        .get("uiContributions")
        .or_else(|| manifest.get("ui_contributions"))
        .and_then(Value::as_array)
    else {
        return Vec::new();
    };

    let mut out = Vec::new();
    let mut seen_ids = HashSet::new();

    for item in arr {
        if out.len() >= MAX_UI_CONTRIBUTIONS {
            break;
        }
        let Some(obj) = item.as_object() else {
            continue;
        };
        let Some(id) = non_empty_str(obj.get("id")) else {
            continue;
        };
        if !is_valid_ui_contribution_id(&id) || !seen_ids.insert(id.clone()) {
            continue;
        }
        let Some(title) = non_empty_str(obj.get("title")) else {
            continue;
        };
        if title.chars().count() > 80 {
            continue;
        }
        let Some(kind) = parse_ui_contribution_kind(obj.get("kind")) else {
            continue;
        };
        let Some(target) = non_empty_str(obj.get("target")) else {
            continue;
        };
        if !is_safe_ui_target(&target) {
            continue;
        }
        let Some(placement) = parse_ui_placement(obj.get("placement")) else {
            continue;
        };

        let overlay_width_px = obj
            .get("overlayWidthPx")
            .or_else(|| obj.get("overlay_width_px"))
            .and_then(Value::as_u64)
            .map(|v| (v.min(u32::MAX as u64) as u32).clamp(280, 1200));

        let overlay_height_px = obj
            .get("overlayHeightPx")
            .or_else(|| obj.get("overlay_height_px"))
            .and_then(Value::as_u64)
            .map(|v| (v.min(u32::MAX as u64) as u32).clamp(180, 900));

        let palette_keywords = obj
            .get("paletteKeywords")
            .or_else(|| obj.get("palette_keywords"))
            .and_then(Value::as_array)
            .map(|kw_arr| {
                kw_arr
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && s.chars().count() <= 32)
                    .take(8)
                    .map(str::to_string)
                    .collect::<Vec<_>>()
            })
            .unwrap_or_default();

        out.push(PluginUiContribution {
            id,
            title,
            kind,
            target,
            placement,
            overlay_width_px,
            overlay_height_px,
            palette_keywords,
        });
    }

    out
}

pub fn is_sensitive_secret_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    const PATTERNS: &[&str] = &[
        "api_key",
        "apikey",
        "token",
        "secret",
        "password",
        "passwd",
        "authorization",
        "cookie",
        "credential",
        "private_key",
        "bearer",
        "access_key",
    ];
    PATTERNS.iter().any(|p| lower.contains(p))
}

fn looks_like_secret_value(value: &str) -> bool {
    let trimmed = value.trim();
    let lower = trimmed.to_ascii_lowercase();
    trimmed.starts_with("sk-")
        || trimmed.starts_with("ghp_")
        || lower.starts_with("bearer ")
}

pub fn redact_plugin_secret_values(
    values: &BTreeMap<String, String>,
    explicit_secret_keys: &HashSet<String>,
) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    for (k, v) in values {
        let is_secret = explicit_secret_keys.contains(k)
            || is_sensitive_secret_key(k)
            || looks_like_secret_value(v);
        if is_secret {
            out.insert(k.clone(), "[REDACTED]".to_string());
        } else {
            out.insert(k.clone(), v.clone());
        }
    }
    out
}

pub fn audit_plugin_manifest_summary(plugin: &DiscoveredPlugin) -> PluginAuditSummaryDto {
    let mut runs_commands = Vec::new();
    let mut seen_commands = HashSet::new();
    let mut network_endpoints = Vec::new();
    let mut seen_endpoints = HashSet::new();
    let mut raw_env = BTreeMap::new();

    for spec in &plugin.sidecars {
        let cmd_line = if spec.args.is_empty() {
            spec.command.clone()
        } else {
            format!("{} {}", spec.command, spec.args.join(" "))
        };
        if !cmd_line.trim().is_empty() && seen_commands.insert(cmd_line.clone()) {
            runs_commands.push(cmd_line);
        }
        for (k, v) in &spec.env {
            raw_env.insert(k.clone(), v.clone());
        }
    }

    for server in &plugin.mcp_servers {
        match &server.config {
            PluginMcpTransport::Stdio { command, args, env } => {
                let cmd_line = if args.is_empty() {
                    command.clone()
                } else {
                    format!("{} {}", command, args.join(" "))
                };
                if !cmd_line.trim().is_empty() && seen_commands.insert(cmd_line.clone()) {
                    runs_commands.push(cmd_line);
                }
                for (k, v) in env {
                    raw_env.insert(k.clone(), v.clone());
                }
            }
            PluginMcpTransport::Http { url, headers } => {
                if !url.trim().is_empty() && seen_endpoints.insert(url.clone()) {
                    network_endpoints.push(url.clone());
                }
                for (k, v) in headers {
                    raw_env.insert(k.clone(), v.clone());
                }
            }
        }
    }

    let explicit_secret_keys: HashSet<String> = plugin
        .config_schema
        .iter()
        .filter(|f| f.secret)
        .map(|f| f.key.clone())
        .collect();

    let redacted_env_preview = redact_plugin_secret_values(&raw_env, &explicit_secret_keys);
    let env_var_keys: Vec<String> = redacted_env_preview.keys().cloned().collect();
    let has_sensitive_env = env_var_keys.iter().any(|k| {
        explicit_secret_keys.contains(k)
            || is_sensitive_secret_key(k)
            || redacted_env_preview.get(k).map(String::as_str) == Some("[REDACTED]")
    });

    let mut findings = Vec::new();
    if plugin.has_hooks {
        findings.push(PluginAuditFindingDto {
            category: "hooks".to_string(),
            severity: PluginAuditRiskLevel::High,
            summary: "Plugin registers lifecycle hooks.".to_string(),
            detail: plugin
                .hooks_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
        });
    }

    if !runs_commands.is_empty() {
        let severity = if has_sensitive_env {
            PluginAuditRiskLevel::High
        } else {
            PluginAuditRiskLevel::Medium
        };
        findings.push(PluginAuditFindingDto {
            category: "commands".to_string(),
            severity,
            summary: format!(
                "Executes {} local command(s){}.",
                runs_commands.len(),
                if has_sensitive_env {
                    " with sensitive environment variables"
                } else {
                    ""
                }
            ),
            detail: Some(runs_commands.join("; ")),
        });
    }

    if !network_endpoints.is_empty() {
        findings.push(PluginAuditFindingDto {
            category: "network".to_string(),
            severity: PluginAuditRiskLevel::Medium,
            summary: format!("Connects to {} HTTP endpoint(s).", network_endpoints.len()),
            detail: Some(network_endpoints.join(", ")),
        });
    }

    if has_sensitive_env && runs_commands.is_empty() {
        findings.push(PluginAuditFindingDto {
            category: "credentials".to_string(),
            severity: PluginAuditRiskLevel::Medium,
            summary: "References sensitive environment or header keys.".to_string(),
            detail: None,
        });
    }

    let risk_level = if plugin.has_hooks || (!runs_commands.is_empty() && has_sensitive_env) {
        PluginAuditRiskLevel::High
    } else if !runs_commands.is_empty()
        || !plugin.sidecars.is_empty()
        || !network_endpoints.is_empty()
    {
        PluginAuditRiskLevel::Medium
    } else {
        PluginAuditRiskLevel::Low
    };

    PluginAuditSummaryDto {
        plugin_id: plugin.dir_id.clone(),
        display_name: plugin.display_name.clone(),
        risk_level,
        runs_commands,
        network_endpoints,
        env_var_keys,
        redacted_env_preview,
        sidecar_count: plugin.sidecars.len(),
        mcp_server_count: plugin.mcp_servers.len(),
        skill_count: plugin.skills.len(),
        has_hooks: plugin.has_hooks,
        ui_contribution_count: plugin.ui_contributions.len(),
        findings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plugin_runtime::manifest::parse_plugin_bundle;
    use crate::plugin_runtime::types::PluginSourceKind;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!(
            "kite-plugin-audit-{label}-{}-{nanos}-{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_ui_contributions_with_validation_caps_and_clamping() {
        let temp = make_temp_dir("ui-contributions");
        let root = temp.join("ui-plugin");
        let data_root = temp.join("data");
        fs::create_dir_all(&root).unwrap();

        let mut items = Vec::new();
        items.push(serde_json::json!({
            "id": "valid-panel",
            "title": "Inspector Panel",
            "kind": "sidecar-view",
            "target": "inspector/index.html",
            "placement": "right-dock",
            "overlayWidthPx": 100,
            "overlayHeightPx": 2000,
            "paletteKeywords": ["inspect", " ", "debug", "k3", "k4", "k5", "k6", "k7", "k8", "k9", "way-too-long-keyword-over-thirty-two-characters"]
        }));
        items.push(serde_json::json!({
            "id": "Invalid_Uppercase",
            "title": "Bad ID",
            "kind": "overlay",
            "target": "app.html",
            "placement": "overlay-dialog"
        }));
        items.push(serde_json::json!({
            "id": "escape-target",
            "title": "Bad Target",
            "kind": "mcp-app",
            "target": "../secret/view",
            "placement": "bottom-drawer"
        }));
        items.push(serde_json::json!({
            "id": "valid-panel",
            "title": "Duplicate ID",
            "kind": "overlay",
            "target": "dup.html",
            "placement": "overlay-popup"
        }));
        for i in 0..20 {
            items.push(serde_json::json!({
                "id": format!("extra-{i}"),
                "title": format!("Extra {i}"),
                "kind": "overlay",
                "target": format!("views/{i}.html"),
                "placement": "layout-surface"
            }));
        }

        fs::write(
            root.join("plugin.json"),
            serde_json::json!({
                "name": "ui-plugin",
                "uiContributions": items
            })
            .to_string(),
        )
        .unwrap();

        let parsed =
            parse_plugin_bundle(&root, &data_root, PluginSourceKind::GlobalKite).unwrap();
        assert_eq!(parsed.ui_contributions.len(), MAX_UI_CONTRIBUTIONS);

        let first = &parsed.ui_contributions[0];
        assert_eq!(first.id, "valid-panel");
        assert_eq!(first.title, "Inspector Panel");
        assert_eq!(first.kind, PluginUiContributionKind::SidecarView);
        assert_eq!(first.placement, PluginUiPlacement::RightDock);
        assert_eq!(first.overlay_width_px, Some(280));
        assert_eq!(first.overlay_height_px, Some(900));
        assert_eq!(first.palette_keywords.len(), 8);
        assert_eq!(first.palette_keywords[0], "inspect");
        assert_eq!(first.palette_keywords[1], "debug");

        let _ = fs::remove_dir_all(&temp);
    }

    #[test]
    fn redact_plugin_secret_values_masks_keys_and_token_prefixes() {
        assert!(is_sensitive_secret_key("OPENAI_API_KEY"));
        assert!(is_sensitive_secret_key("AuthToken"));
        assert!(is_sensitive_secret_key("X-Authorization"));
        assert!(!is_sensitive_secret_key("LOG_LEVEL"));

        let mut raw = BTreeMap::new();
        raw.insert("LOG_LEVEL".to_string(), "info".to_string());
        raw.insert("MY_API_KEY".to_string(), "plain-value".to_string());
        raw.insert("EXPLICIT_FIELD".to_string(), "custom-secret".to_string());
        raw.insert("UNMARKED_SK".to_string(), "sk-1234567890".to_string());
        raw.insert("UNMARKED_GH".to_string(), "ghp_abcdef".to_string());
        raw.insert("UNMARKED_AUTH".to_string(), "Bearer xyz".to_string());

        let mut explicit = HashSet::new();
        explicit.insert("EXPLICIT_FIELD".to_string());

        let redacted = redact_plugin_secret_values(&raw, &explicit);
        assert_eq!(redacted.get("LOG_LEVEL").map(String::as_str), Some("info"));
        assert_eq!(redacted.get("MY_API_KEY").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(redacted.get("EXPLICIT_FIELD").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(redacted.get("UNMARKED_SK").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(redacted.get("UNMARKED_GH").map(String::as_str), Some("[REDACTED]"));
        assert_eq!(redacted.get("UNMARKED_AUTH").map(String::as_str), Some("[REDACTED]"));
    }

    #[test]
    fn audit_plugin_manifest_summary_classifies_low_medium_and_high_risk() {
        let temp = make_temp_dir("audit-risk");
        let data_root = temp.join("data");

        // 1. Low risk: pure skills/UI metadata
        let low_root = temp.join("low-plugin");
        fs::create_dir_all(low_root.join("skills")).unwrap();
        fs::write(
            low_root.join("plugin.json"),
            r#"{ "name": "low-plugin", "displayName": "Low Plugin" }"#,
        )
        .unwrap();
        fs::write(
            low_root.join("skills").join("SKILL.md"),
            "---\nname: helper\ndescription: Pure skill\n---\nBody\n",
        )
        .unwrap();
        let low_parsed =
            parse_plugin_bundle(&low_root, &data_root, PluginSourceKind::GlobalKite).unwrap();
        let low_audit = audit_plugin_manifest_summary(&low_parsed);
        assert_eq!(low_audit.risk_level, PluginAuditRiskLevel::Low);
        assert!(low_audit.runs_commands.is_empty());
        assert!(low_audit.network_endpoints.is_empty());
        assert_eq!(low_audit.skill_count, 1);

        // 2. Medium risk: HTTP MCP endpoint without hooks or stdio+secrets
        let med_root = temp.join("med-plugin");
        fs::create_dir_all(&med_root).unwrap();
        fs::write(
            med_root.join("plugin.json"),
            r#"{
                "name": "med-plugin",
                "mcpServers": {
                    "docs": { "url": "https://docs.example.invalid/mcp" }
                }
            }"#,
        )
        .unwrap();
        let med_parsed =
            parse_plugin_bundle(&med_root, &data_root, PluginSourceKind::GlobalKite).unwrap();
        let med_audit = audit_plugin_manifest_summary(&med_parsed);
        assert_eq!(med_audit.risk_level, PluginAuditRiskLevel::Medium);
        assert_eq!(
            med_audit.network_endpoints,
            vec!["https://docs.example.invalid/mcp".to_string()]
        );

        // 3. High risk: stdio command with sensitive env var (and redacts value)
        let high_root = temp.join("high-plugin");
        fs::create_dir_all(&high_root).unwrap();
        fs::write(
            high_root.join("plugin.json"),
            r#"{
                "name": "high-plugin",
                "mcpServers": {
                    "runner": {
                        "command": "node",
                        "args": ["server.mjs"],
                        "env": {
                            "API_TOKEN": "sk-secret-value",
                            "MODE": "prod"
                        }
                    }
                }
            }"#,
        )
        .unwrap();
        let high_parsed =
            parse_plugin_bundle(&high_root, &data_root, PluginSourceKind::GlobalKite).unwrap();
        let high_audit = audit_plugin_manifest_summary(&high_parsed);
        assert_eq!(high_audit.risk_level, PluginAuditRiskLevel::High);
        assert_eq!(high_audit.runs_commands, vec!["node server.mjs".to_string()]);
        assert_eq!(
            high_audit.redacted_env_preview.get("API_TOKEN").map(String::as_str),
            Some("[REDACTED]")
        );
        assert_eq!(
            high_audit.redacted_env_preview.get("MODE").map(String::as_str),
            Some("prod")
        );

        let _ = fs::remove_dir_all(&temp);
    }
}
