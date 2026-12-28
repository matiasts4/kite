//! Standalone `kite-ctx` binary prefix helpers, host-optimal delivery matrix,
//! and native plugin bundle generators.
//!
//! Keeps Kite Desktop's `kite ctx ...` mode 100% byte-identical while enabling
//! zero-Tauri standalone `kite-ctx ...` installs across all supported coding hosts.

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::atomic_fs::write_atomic_safe;

fn write_string_atomic(path: &Path, content: &str) -> std::io::Result<()> {
    write_atomic_safe(path, content.as_bytes())
}
use crate::error::{CtxError, Result};
use crate::harness::adapters::{
    detect_installed_hosts, host_has_kite_hooks, host_mcp_config_path,
};
use crate::harness::rules::{render_cursor_rule, upsert_delimited_block, RuleModuleSpec};
use crate::harness::types::{HarnessHost, HarnessOptions};
use crate::hooks::{format_fail_open_hook_command, rewrite_hook_command};
use crate::tokens::estimate_tokens;

/// Invocation style determined from the active binary name.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CliBinaryMode {
    /// Desktop companion binary (`kite ctx <subcommand>`).
    KiteSubcommand,
    /// Zero-Tauri standalone binary (`kite-ctx <subcommand>`).
    StandaloneBinary,
}

/// Preferred lowest-overhead integration tier for a coding-agent host.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HostDeliveryTier {
    /// Native host plugin + fail-open lifecycle hooks (zero mandatory MCP schema tax).
    NativePlugin,
    /// Native lifecycle hooks + compact always-on rule (opt-in compact MCP for 1/N batch tools).
    LifecycleHooks,
    /// Universal compact stdio MCP server + MCP proxy fallback for hosts without hook APIs.
    CompactMcpFallback,
}

impl HostDeliveryTier {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::NativePlugin => "native_plugin",
            Self::LifecycleHooks => "lifecycle_hooks",
            Self::CompactMcpFallback => "compact_mcp_fallback",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NativePlugin => "Tier 1 · Native Plugin + Hooks",
            Self::LifecycleHooks => "Tier 2 · Lifecycle Hooks + Rule",
            Self::CompactMcpFallback => "Tier 3 · Compact MCP Fallback",
        }
    }
}

/// Setup mode controlling which integration layers `kite-ctx setup` wires.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StandaloneSetupMode {
    /// Pick each host's lowest-overhead native mechanism (Plugin -> Hooks -> MCP fallback).
    #[default]
    Optimal,
    /// Wire fail-open lifecycle hooks and compact routing rule only (zero MCP schema overhead).
    Hooks,
    /// Wire compact `kite-ctx mcp` server only (for MCP-only hosts or explicit opt-in).
    Mcp,
    /// Wire optimal native plugin/hooks plus compact `kite-ctx mcp` for 1/N batch tools.
    Full,
}

impl StandaloneSetupMode {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "optimal" | "auto" => Ok(Self::Optimal),
            "hooks" | "plugin" => Ok(Self::Hooks),
            "mcp" => Ok(Self::Mcp),
            "full" | "all" => Ok(Self::Full),
            other => Err(CtxError::InvalidInput(format!(
                "unknown setup mode '{other}' (expected optimal|hooks|mcp|full)"
            ))),
        }
    }
}

/// Declarative per-host delivery capability profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HostDeliveryProfile {
    pub host: String,
    pub display_name: String,
    pub installed: bool,
    pub hooks_installed: bool,
    pub mcp_installed: bool,
    pub optimal_tier: HostDeliveryTier,
    pub primary_mechanism: String,
    pub optional_batch_mcp: String,
    pub estimated_turn0_tokens_optimal: usize,
    pub estimated_turn0_tokens_with_core_mcp: usize,
    pub rationale: String,
}

/// Result returned when exporting a native plugin bundle to disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginExportReport {
    pub host: String,
    pub output_dir: String,
    pub binary: String,
    pub includes_mcp: bool,
    pub files: Vec<String>,
}

/// Detect whether `bin` refers to the standalone `kite-ctx` executable or the `kite` companion CLI.
pub fn detect_binary_mode(bin: &str) -> CliBinaryMode {
    let trimmed = bin.trim().trim_matches('"').trim_matches('\'');
    let base = trimmed
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())
        .unwrap_or(trimmed)
        .to_ascii_lowercase();
    if matches!(base.as_str(), "kite-ctx" | "kite-ctx.exe" | "kite-ctx.cmd") {
        CliBinaryMode::StandaloneBinary
    } else {
        CliBinaryMode::KiteSubcommand
    }
}

/// True when `bin` points to a standalone `kite-ctx` executable.
pub fn is_standalone_ctx_bin(bin: &str) -> bool {
    detect_binary_mode(bin) == CliBinaryMode::StandaloneBinary
}

/// True when `raw_cmd` invokes either `kite` or standalone `kite-ctx`.
pub fn is_kite_or_ctx_binary_name(raw_cmd: &str) -> bool {
    let trimmed = raw_cmd.trim().trim_matches('"').trim_matches('\'');
    let base = trimmed
        .rsplit(['/', '\\'])
        .find(|seg| !seg.is_empty())
        .unwrap_or("")
        .to_ascii_lowercase();
    matches!(
        base.as_str(),
        "kite" | "kite.exe" | "kite.cmd" | "kite-code" | "kite-code.exe" | "kite-ctx" | "kite-ctx.exe" | "kite-ctx.cmd"
    )
}

/// True when a raw hook config string already contains Kite or standalone `kite-ctx` hooks.
pub fn raw_contains_kite_ctx_hook(raw: &str) -> bool {
    raw.contains("kite ctx hook-")
        || raw.contains("kite ctx session-start")
        || raw.contains("kite-ctx hook-")
        || raw.contains("kite-ctx session-start")
        || raw.contains("kite-harness")
        || raw.contains("\"kite-ctx\"")
}

/// Format subcommand arguments following `bin` (`ctx <sub_args>` for `kite`, `<sub_args>` for `kite-ctx`).
pub fn format_ctx_sub_args(bin: &str, sub_args: &str) -> String {
    let clean = sub_args.trim().strip_prefix("ctx ").unwrap_or(sub_args.trim());
    match detect_binary_mode(bin) {
        CliBinaryMode::StandaloneBinary => clean.to_string(),
        CliBinaryMode::KiteSubcommand => format!("ctx {clean}"),
    }
}

/// Build an argv vector for `bin` invoking a `ctx` subcommand (`["ctx", ...]` vs `[...]`).
pub fn format_ctx_argv(bin: &str, tail: &[&str]) -> Vec<String> {
    let mut out = Vec::with_capacity(tail.len() + 1);
    if !is_standalone_ctx_bin(bin) {
        out.push("ctx".to_string());
    }
    for arg in tail {
        out.push((*arg).to_string());
    }
    out
}

/// Format a fail-open shell hook command for either `kite` or standalone `kite-ctx`.
pub fn format_standalone_hook_cmd(bin: &str, sub_args: &str, fallback_json: Option<&str>) -> String {
    let effective_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let effective_sub = format_ctx_sub_args(effective_bin, sub_args);
    if effective_bin == "kite" || effective_bin == "kite-ctx" {
        return format_fail_open_hook_command(&format!("{effective_bin} {effective_sub}"), fallback_json);
    }
    #[cfg(windows)]
    {
        match fallback_json {
            Some(fb) => format!(
                r#"if exist "{effective_bin}" ("{effective_bin}" {effective_sub} || echo {fb}) else (echo {fb})"#
            ),
            None => format!(
                r#"if exist "{effective_bin}" ("{effective_bin}" {effective_sub} || exit /b 0) else (exit /b 0)"#
            ),
        }
    }
    #[cfg(not(windows))]
    {
        match fallback_json {
            Some(fb) => format!(
                r#"if [ -x "{effective_bin}" ]; then "{effective_bin}" {effective_sub} || printf '%s\n' '{fb}'; else printf '%s\n' '{fb}'; fi"#
            ),
            None => format!(r#"if [ -x "{effective_bin}" ]; then "{effective_bin}" {effective_sub} || true; fi"#),
        }
    }
}

/// Rewrite a shell command for either `kite ctx exec -- ...` or standalone `kite-ctx exec -- ...`.
pub fn rewrite_hook_command_for_bin(command: &str, bin: &str) -> Option<String> {
    let rewritten = rewrite_hook_command(command)?;
    if !is_standalone_ctx_bin(bin) {
        return Some(rewritten);
    }
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    Some(rewritten.replace("kite ctx exec -- ", &format!("{clean_bin} exec -- ")))
}

/// Evaluate a host hook input and rewrite emitted `kite ctx exec -- ` invocations to `<bin> exec -- `
/// when running as the standalone `kite-ctx` binary.
pub fn evaluate_hook_input_for_bin(
    agent_hint: Option<crate::hooks::AgentTarget>,
    stdin_json: &str,
    command_override: Option<&str>,
    bin: &str,
) -> Option<String> {
    let raw = crate::hooks::evaluate_hook_input(agent_hint, stdin_json, command_override)?;
    if !is_standalone_ctx_bin(bin) {
        return Some(raw);
    }
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let json_escaped_bin = serde_json::to_string(clean_bin)
        .ok()
        .map(|s| s.trim_matches('"').to_string())
        .unwrap_or_else(|| "kite-ctx".to_string());
    Some(raw.replace("kite ctx exec -- ", &format!("{json_escaped_bin} exec -- ")))
}

/// Compact standalone routing rule (~230 tokens) using `kite-ctx` CLI commands.
pub fn render_standalone_ctx_rule(bin: &str, include_mcp_hint: bool) -> String {
    let cmd = if is_standalone_ctx_bin(bin) {
        if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() }
    } else {
        "kite ctx"
    };
    let batch_hint = if include_mcp_hint {
        format!(
            "- **Batch multi-op work (`1/N` turns)**: use `ctx_batch_search` (`>=2` queries), `ctx_outline` / `ctx_read_slices` (files `>800` lines or `>=3` files), and `ctx_run_checks` (`>=2` lint/test commands) — or `{cmd} tool <search|outline|slice|check>` in shell."
        )
    } else {
        format!(
            "- **Batch multi-op work (`1/N` turns)**: for `>=2` searches, large-file outlines, or multi-check runs, invoke `{cmd} tool <search|outline|slice|check>` to avoid redundant turns."
        )
    };
    format!(
        "## Kite Context Engine (`{cmd}`) — Token & Cache Hygiene\n\
\n\
- **Native small reads first**: Keep 1-2 small files (`<=800` lines) on built-in file reads; avoid shelling out for trivial reads.\n\
{batch_hint}\n\
- **Lossless CCR retrieval**: When command output ends with `<<ccr:HASH>>`, inspect only what you need via `{cmd} retrieve <hash> --search <term>` or `--lines N-M`.\n\
- **Session snapshot & cache stability**: Read the `SessionStart` workspace snapshot before running `ls` or `git status`. Avoid mid-session model switching.\n\
- **Diagnostics**: Audit live savings and cache health with `{cmd} stats`, `{cmd} doctor`, `{cmd} benchmark`, and `{cmd} bench-replay`."
    )
}

/// Build a compact `SKILL.md` for native plugin bundles (Claude Code / Antigravity).
pub fn render_standalone_skill_md(bin: &str, include_mcp_hint: bool) -> String {
    let body = render_standalone_ctx_rule(bin, include_mcp_hint);
    format!(
        "---\n\
name: kite-ctx\n\
description: \"Optimize context windows, compress noisy shell and MCP outputs with lossless CCR retrieval, deduplicate file reads, and protect KV prompt caches using kite-ctx.\"\n\
---\n\
\n\
{body}\n"
    )
}

/// Return the optimal delivery tier for a supported host.
pub fn optimal_tier_for_host(host: HarnessHost) -> HostDeliveryTier {
    match host {
        HarnessHost::Claude | HarnessHost::OpenCode | HarnessHost::Antigravity => {
            HostDeliveryTier::NativePlugin
        }
        HarnessHost::Cursor
        | HarnessHost::Codex
        | HarnessHost::Gemini
        | HarnessHost::Copilot
        | HarnessHost::Grok => HostDeliveryTier::LifecycleHooks,
    }
}

/// Check whether `kite-ctx` MCP server is configured for `host` under `home`.
pub fn host_has_kite_ctx_mcp(host: HarnessHost, home: &Path) -> bool {
    let path = host_mcp_config_path(host, home);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return false;
    };
    if host == HarnessHost::Codex {
        return raw.lines().any(|line| {
            let t = line.trim();
            t == "[mcp_servers.kite-ctx]"
                || t == "[mcp_servers.\"kite-ctx\"]"
                || t == "[mcp_servers.'kite-ctx']"
        });
    }
    raw.contains("\"kite-ctx\"")
}

/// Build the complete Host-Optimal Delivery Matrix (all 8 known hosts + Generic MCP fallback).
pub fn build_host_delivery_matrix(home: &Path, bin: &str) -> Vec<HostDeliveryProfile> {
    let installed_hosts = detect_installed_hosts(home);
    let optimal_rule_tokens = estimate_tokens(&render_standalone_ctx_rule(bin, false));
    let mcp_core_tokens = crate::ctx_mcp::estimated_schema_tokens(crate::ctx_mcp::CtxMcpToolset::Core);
    let with_mcp_rule_tokens = estimate_tokens(&render_standalone_ctx_rule(bin, true));

    let mut profiles = Vec::with_capacity(HarnessHost::ALL.len() + 1);
    for &host in HarnessHost::all() {
        let tier = optimal_tier_for_host(host);
        let (primary, rationale) = match host {
            HarnessHost::Claude => (
                "Claude Code Plugin (.claude-plugin/ + hooks.json + SKILL.md) or settings.json hooks",
                "Zero mandatory MCP schema tax; native PreToolUse/PostToolUse/SessionStart/Stop hooks intercept shell & loops directly.",
            ),
            HarnessHost::OpenCode => (
                "Native TypeScript Plugin (~/.config/opencode/plugins/kite-ctx.ts)",
                "In-process JS plugin hooks tool.execute.before/after and session lifecycle with minimal overhead.",
            ),
            HarnessHost::Antigravity => (
                "Native Plugin Directory (~/.gemini/config/plugins/kite-ctx/ + rules)",
                "Plugin manifest bundles hooks.json, always_on rules, and SKILL.md without extra MCP schema overhead.",
            ),
            HarnessHost::Cursor => (
                "Native hooks.json + .cursor/rules/kite-ctx.mdc",
                "Direct preToolUse/postToolUse/stop hooks avoid MCP overhead; opt-in core MCP adds 1/N batch tools.",
            ),
            HarnessHost::Codex => (
                "Native ~/.codex/hooks.json + ~/.codex/AGENTS.md",
                "Fail-open lifecycle hooks compress commands and track loop envelopes; opt-in config.toml MCP adds batch tools.",
            ),
            HarnessHost::Gemini => (
                "Native ~/.gemini/settings.json hooks + GEMINI.md",
                "BeforeTool/AfterTool/SessionStart/PreCompress hooks run natively with zero MCP schema bloat.",
            ),
            HarnessHost::Copilot => (
                "Native ~/.copilot/hooks.json + instructions/kite-ctx.md",
                "Lifecycle hooks compress shell outputs and protect loops; opt-in mcp-config.json adds batch tools.",
            ),
            HarnessHost::Grok => (
                "Native ~/.grok/settings.json hooks + GROK.md",
                "Direct PreToolUse/PostToolUse/SessionStart hooks keep Turn-0 context lean.",
            ),
        };
        profiles.push(HostDeliveryProfile {
            host: host.as_str().to_string(),
            display_name: host.display_name().to_string(),
            installed: installed_hosts.contains(&host),
            hooks_installed: host_has_kite_hooks(host, home),
            mcp_installed: host_has_kite_ctx_mcp(host, home),
            optimal_tier: tier,
            primary_mechanism: primary.to_string(),
            optional_batch_mcp: format!(
                "{} {} --tools core (~{} schema tokens)",
                bin,
                format_ctx_sub_args(bin, "mcp"),
                mcp_core_tokens
            ),
            estimated_turn0_tokens_optimal: optimal_rule_tokens,
            estimated_turn0_tokens_with_core_mcp: with_mcp_rule_tokens + mcp_core_tokens,
            rationale: rationale.to_string(),
        });
    }

    profiles.push(HostDeliveryProfile {
        host: "generic-mcp".to_string(),
        display_name: "Any MCP Host (Zed, Windsurf, Cline, Roo, VS Code)".to_string(),
        installed: false,
        hooks_installed: false,
        mcp_installed: false,
        optimal_tier: HostDeliveryTier::CompactMcpFallback,
        primary_mechanism: format!(
            "Compact stdio MCP server (`{} {} --tools core`) + `mcp-proxy` wrapper",
            bin,
            format_ctx_sub_args(bin, "mcp")
        ),
        optional_batch_mcp: format!(
            "{} {} --tools full",
            bin,
            format_ctx_sub_args(bin, "mcp")
        ),
        estimated_turn0_tokens_optimal: mcp_core_tokens,
        estimated_turn0_tokens_with_core_mcp: mcp_core_tokens,
        rationale: "Fallback when a host has no native plugin or hook API; core toolset keeps schema tax minimal and auto-prunes unused tools.".to_string(),
    });

    profiles
}

/// Render a standalone OpenCode `.ts` plugin invoking `bin` (`kite-ctx` or `kite`).
pub fn render_opencode_standalone_plugin(bin: &str) -> String {
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let escaped_bin = serde_json::to_string(clean_bin).unwrap_or_else(|_| "\"kite-ctx\"".to_string());
    let prefix = if is_standalone_ctx_bin(clean_bin) {
        ""
    } else {
        "\"ctx\", "
    };
    format!(
        r#"// kite-ctx OpenCode plugin — fail-open lifecycle hooks (SessionStart, PreToolUse, PostToolUse, PreCompact, Stop, SessionEnd).
import {{ execFileSync }} from "node:child_process";

const KITE_CTX_BIN = {escaped_bin};

function runCtxHook(args: string[], stdinPayload?: string): Record<string, unknown> | null {{
  try {{
    const out = execFileSync(KITE_CTX_BIN, args, {{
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
  id: "kite-ctx",
  name: "Kite Context Engine",
  async server() {{
    return {{
      "session.created": async (input: any) => {{
        runCtxHook([{prefix}"session-start"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "tool.execute.before": async (input: any, output: any) => {{
        const tool = String(input?.tool ?? input?.name ?? "").toLowerCase();
        if (tool !== "bash" && tool !== "shell") return;
        const args = output?.args ?? input?.args;
        if (!args || typeof args.command !== "string") return;
        const parsed = runCtxHook([{prefix}"hook-rewrite", "--agent", "opencode", "--command", args.command]);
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
        const parsed = runCtxHook([{prefix}"hook-event", "--agent", "opencode", "--event", "PostToolUse"], payload);
        const msg = parsed?.additionalContext ?? parsed?.systemMessage;
        if (typeof msg === "string" && msg.trim() && typeof output?.output === "string") {{
          output.output = `${{output.output}}\n\n${{msg}}`;
        }}
      }},
      "session.compacting": async (input: any) => {{
        runCtxHook([{prefix}"hook-event", "--agent", "opencode", "--event", "PreCompact"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "session.idle": async (input: any) => {{
        runCtxHook([{prefix}"hook-event", "--agent", "opencode", "--event", "Stop"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
      "session.deleted": async (input: any) => {{
        runCtxHook([{prefix}"hook-event", "--agent", "opencode", "--event", "SessionEnd"], JSON.stringify({{ session_id: input?.sessionID ?? input?.session_id ?? "", cwd: input?.cwd ?? process.cwd() }}));
      }},
    }};
  }},
}};
"#
    )
}

/// Build a standard JSON MCP entry for `kite-ctx mcp`.
pub fn build_ctx_mcp_json_entry(bin: &str, toolset: crate::ctx_mcp::CtxMcpToolset) -> Value {
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let args = format_ctx_argv(clean_bin, &["mcp", "--tools", toolset.as_str()]);
    json!({
        "command": clean_bin,
        "args": args
    })
}

/// Build an OpenCode local MCP entry for `kite-ctx mcp`.
pub fn build_opencode_ctx_mcp_entry(bin: &str, toolset: crate::ctx_mcp::CtxMcpToolset) -> Value {
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let mut cmd = vec![clean_bin.to_string()];
    cmd.extend(format_ctx_argv(clean_bin, &["mcp", "--tools", toolset.as_str()]));
    json!({
        "type": "local",
        "command": cmd,
        "enabled": true
    })
}

/// Export a clean, ready-to-install native plugin directory for Claude Code, OpenCode, or Antigravity.
pub fn export_native_plugin(
    host: HarnessHost,
    out_dir: &Path,
    bin: &str,
    include_mcp: bool,
    toolset: crate::ctx_mcp::CtxMcpToolset,
) -> Result<PluginExportReport> {
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    std::fs::create_dir_all(out_dir)?;
    let mut written: Vec<String> = Vec::new();
    let version = env!("CARGO_PKG_VERSION");

    match host {
        HarnessHost::Claude => {
            let meta_dir = out_dir.join(".claude-plugin");
            let hooks_dir = out_dir.join("hooks");
            let skill_dir = out_dir.join("skills").join("kite-ctx");
            std::fs::create_dir_all(&meta_dir)?;
            std::fs::create_dir_all(&hooks_dir)?;
            std::fs::create_dir_all(&skill_dir)?;

            let plugin_json = serde_json::to_string_pretty(&json!({
                "name": "kite-ctx",
                "version": version,
                "description": "Zero-ML Rust + SQLite context optimization engine: shell/MCP compression with lossless CCR retrieval, 1/N batch tools, env facts, and failure-loop guard.",
                "author": { "name": "Kite Code Authors" },
                "license": "Apache-2.0",
                "keywords": ["context", "tokens", "compression", "kv-cache", "mcp", "hooks"]
            }))? + "\n";
            let plugin_path = meta_dir.join("plugin.json");
            write_string_atomic(&plugin_path, &plugin_json)?;
            written.push(plugin_path.display().to_string());

            let marketplace_json = serde_json::to_string_pretty(&json!({
                "name": "kite-ctx",
                "owner": { "name": "Kite Code Authors" },
                "plugins": [{
                    "name": "kite-ctx",
                    "source": "./",
                    "version": version,
                    "description": "Zero-ML Rust context optimization, lossless CCR retrieval, and KV-cache protection for Claude Code."
                }]
            }))? + "\n";
            let marketplace_path = meta_dir.join("marketplace.json");
            write_string_atomic(&marketplace_path, &marketplace_json)?;
            written.push(marketplace_path.display().to_string());

            let hooks_json = serde_json::to_string_pretty(&json!({
                "hooks": {
                    "SessionStart": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "session-start", Some("{}"))
                        }]
                    }],
                    "PreToolUse": [{
                        "matcher": "Bash|PowerShell",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-rewrite --agent claude", None)
                        }]
                    }],
                    "PostToolUse": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent claude --event PostToolUse", Some("{}"))
                        }]
                    }],
                    "PreCompact": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent claude --event PreCompact", Some("{}"))
                        }]
                    }],
                    "Stop": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent claude --event Stop", Some("{}"))
                        }]
                    }],
                    "SessionEnd": [{
                        "matcher": "*",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent claude --event SessionEnd", Some("{}"))
                        }]
                    }]
                }
            }))? + "\n";
            let hooks_path = hooks_dir.join("hooks.json");
            write_string_atomic(&hooks_path, &hooks_json)?;
            written.push(hooks_path.display().to_string());

            let skill_path = skill_dir.join("SKILL.md");
            write_string_atomic(&skill_path, &render_standalone_skill_md(clean_bin, include_mcp))?;
            written.push(skill_path.display().to_string());

            if include_mcp {
                let mcp_json = serde_json::to_string_pretty(&json!({
                    "mcpServers": {
                        "kite-ctx": build_ctx_mcp_json_entry(clean_bin, toolset)
                    }
                }))? + "\n";
                let mcp_path = out_dir.join(".mcp.json");
                write_string_atomic(&mcp_path, &mcp_json)?;
                written.push(mcp_path.display().to_string());
            }
        }
        HarnessHost::OpenCode => {
            let plugins_dir = out_dir.join("plugins");
            std::fs::create_dir_all(&plugins_dir)?;
            let plugin_path = plugins_dir.join("kite-ctx.ts");
            write_string_atomic(&plugin_path, &render_opencode_standalone_plugin(clean_bin))?;
            written.push(plugin_path.display().to_string());

            let agents_path = out_dir.join("AGENTS.md");
            write_string_atomic(
                &agents_path,
                &upsert_delimited_block("", "ctx", &render_standalone_ctx_rule(clean_bin, include_mcp)),
            )?;
            written.push(agents_path.display().to_string());

            if include_mcp {
                let cfg_path = out_dir.join("opencode.mcp.snippet.json");
                let snippet = serde_json::to_string_pretty(&json!({
                    "mcp": {
                        "kite-ctx": build_opencode_ctx_mcp_entry(clean_bin, toolset)
                    }
                }))? + "\n";
                write_string_atomic(&cfg_path, &snippet)?;
                written.push(cfg_path.display().to_string());
            }
        }
        HarnessHost::Antigravity => {
            let rules_dir = out_dir.join("rules");
            let skills_dir = out_dir.join("skills").join("kite-ctx");
            std::fs::create_dir_all(&rules_dir)?;
            std::fs::create_dir_all(&skills_dir)?;

            let plugin_json = serde_json::to_string_pretty(&json!({
                "name": "kite-ctx",
                "version": version,
                "description": "Zero-ML Rust context optimization and lossless CCR hooks for Antigravity",
                "hooks": "./hooks.json"
            }))? + "\n";
            let plugin_path = out_dir.join("plugin.json");
            write_string_atomic(&plugin_path, &plugin_json)?;
            written.push(plugin_path.display().to_string());

            let hooks_json = serde_json::to_string_pretty(&json!({
                "kite-ctx": {
                    "SessionStart": [{
                        "type": "command",
                        "timeout": 5,
                        "command": format_standalone_hook_cmd(clean_bin, "session-start", Some("{}"))
                    }],
                    "PreToolUse": [{
                        "matcher": "run_command",
                        "hooks": [{
                            "type": "command",
                            "timeout": 5,
                            "command": format_standalone_hook_cmd(clean_bin, "hook-rewrite --agent antigravity", Some(r#"{"decision":"allow"}"#))
                        }]
                    }],
                    "PostToolUse": [{
                        "type": "command",
                        "timeout": 5,
                        "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent antigravity --event PostToolUse", Some("{}"))
                    }],
                    "PreCompact": [{
                        "type": "command",
                        "timeout": 5,
                        "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent antigravity --event PreCompact", Some("{}"))
                    }],
                    "Stop": [{
                        "type": "command",
                        "timeout": 5,
                        "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent antigravity --event Stop", Some("{}"))
                    }],
                    "SessionEnd": [{
                        "type": "command",
                        "timeout": 5,
                        "command": format_standalone_hook_cmd(clean_bin, "hook-event --agent antigravity --event SessionEnd", Some("{}"))
                    }]
                }
            }))? + "\n";
            let hooks_path = out_dir.join("hooks.json");
            write_string_atomic(&hooks_path, &hooks_json)?;
            written.push(hooks_path.display().to_string());

            let rule_body = render_standalone_ctx_rule(clean_bin, include_mcp);
            let rule_path = rules_dir.join("kite-ctx.md");
            write_string_atomic(&rule_path, &format!("---\ntrigger: always_on\n---\n\n{rule_body}\n"))?;
            written.push(rule_path.display().to_string());

            let skill_path = skills_dir.join("SKILL.md");
            write_string_atomic(&skill_path, &render_standalone_skill_md(clean_bin, include_mcp))?;
            written.push(skill_path.display().to_string());

            if include_mcp {
                let mcp_path = out_dir.join("mcp_config.json");
                let mcp_json = serde_json::to_string_pretty(&json!({
                    "mcpServers": {
                        "kite-ctx": build_ctx_mcp_json_entry(clean_bin, toolset)
                    }
                }))? + "\n";
                write_string_atomic(&mcp_path, &mcp_json)?;
                written.push(mcp_path.display().to_string());
            }
        }
        other => {
            return Err(CtxError::InvalidInput(format!(
                "host '{}' uses Tier 2 lifecycle hooks instead of a native plugin directory; run `kite-ctx setup --host {}`",
                other.as_str(),
                other.as_str()
            )));
        }
    }

    Ok(PluginExportReport {
        host: host.as_str().to_string(),
        output_dir: out_dir.display().to_string(),
        binary: clean_bin.to_string(),
        includes_mcp: include_mcp,
        files: written,
    })
}

/// Wire the standalone compact `kite-ctx` MCP entry into a host's native MCP config file.
pub fn wire_ctx_mcp_for_host(
    host: HarnessHost,
    home: &Path,
    bin: &str,
    toolset: crate::ctx_mcp::CtxMcpToolset,
    dry_run: bool,
) -> Result<(PathBuf, bool)> {
    let path = host_mcp_config_path(host, home);
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };

    if host == HarnessHost::Codex {
        let existing = std::fs::read_to_string(&path).unwrap_or_default();
        let start_marker = "# kite-ctx:mcp:start";
        let end_marker = "# kite-ctx:mcp:end";
        let args = format_ctx_argv(clean_bin, &["mcp", "--tools", toolset.as_str()]);
        let args_toml = args
            .iter()
            .map(|a| format!("\"{}\"", a.replace('\\', "\\\\").replace('"', "\\\"")))
            .collect::<Vec<_>>()
            .join(", ");
        let bin_toml = clean_bin.replace('\\', "\\\\").replace('"', "\\\"");
        let block = format!(
            "{start_marker}\n[mcp_servers.kite-ctx]\ncommand = \"{bin_toml}\"\nargs = [{args_toml}]\n{end_marker}"
        );
        let desired = if let (Some(s), Some(e)) = (existing.find(start_marker), existing.find(end_marker)) {
            if s <= e {
                let mut out = String::new();
                out.push_str(&existing[..s]);
                out.push_str(&block);
                out.push_str(&existing[e + end_marker.len()..]);
                if !out.ends_with('\n') {
                    out.push('\n');
                }
                out
            } else {
                format!("{}\n\n{block}\n", existing.trim_end())
            }
        } else if existing.trim().is_empty() {
            format!("{block}\n")
        } else {
            format!("{}\n\n{block}\n", existing.trim_end())
        };
        let changed = desired != existing;
        if changed && !dry_run {
            write_string_atomic(&path, &desired)?;
        }
        return Ok((path, changed));
    }

    let existing_raw = std::fs::read_to_string(&path).unwrap_or_default();
    let mut root: Value = if existing_raw.trim().is_empty() {
        json!({})
    } else {
        serde_json::from_str(&existing_raw).unwrap_or_else(|_| json!({}))
    };
    if !root.is_object() {
        root = json!({});
    }
    let obj = root.as_object_mut().expect("json object");
    if host == HarnessHost::OpenCode {
        let servers = obj
            .entry("mcp")
            .or_insert_with(|| Value::Object(Map::new()));
        if !servers.is_object() {
            *servers = Value::Object(Map::new());
        }
        servers
            .as_object_mut()
            .expect("opencode mcp map")
            .insert("kite-ctx".to_string(), build_opencode_ctx_mcp_entry(clean_bin, toolset));
    } else {
        let servers = obj
            .entry("mcpServers")
            .or_insert_with(|| Value::Object(Map::new()));
        if !servers.is_object() {
            *servers = Value::Object(Map::new());
        }
        servers
            .as_object_mut()
            .expect("mcpServers map")
            .insert("kite-ctx".to_string(), build_ctx_mcp_json_entry(clean_bin, toolset));
    }
    let desired = serde_json::to_string_pretty(&root)? + "\n";
    let changed = desired != existing_raw;
    if changed && !dry_run {
        write_string_atomic(&path, &desired)?;
    }
    Ok((path, changed))
}

/// Build a `HarnessOptions` configured for standalone `kite-ctx` setup using host-optimal defaults.
pub fn build_standalone_harness_options(
    hosts: Vec<HarnessHost>,
    mode: StandaloneSetupMode,
    include_memory: bool,
    bin: &str,
) -> HarnessOptions {
    use crate::harness::types::HarnessComponent;
    let clean_bin = if bin.trim().is_empty() { "kite-ctx" } else { bin.trim() };
    let mut components = Vec::new();
    match mode {
        StandaloneSetupMode::Optimal | StandaloneSetupMode::Hooks | StandaloneSetupMode::Full => {
            components.push(HarnessComponent::Hooks);
            components.push(HarnessComponent::AlwaysOnRules);
        }
        StandaloneSetupMode::Mcp => {}
    }
    if include_memory {
        components.push(HarnessComponent::MemoryMcp);
    }
    HarnessOptions {
        hosts,
        components,
        kite_bin: clean_bin.to_string(),
        ..HarnessOptions::default()
    }
}

/// Render a standalone Cursor `.mdc` rule file for `kite-ctx`.
pub fn render_cursor_standalone_rule(bin: &str, include_mcp_hint: bool) -> String {
    let body = render_standalone_ctx_rule(bin, include_mcp_hint);
    let spec = RuleModuleSpec {
        id: "ctx",
        antigravity_file: "kite-ctx.md",
        cursor_file: "kite-ctx.mdc",
        description: "Kite Context Engine token optimization, lossless CCR retrieval, and prompt cache hygiene.",
        body: "",
    };
    let rendered = render_cursor_rule(&spec);
    rendered.replace("\n\n\n", &format!("\n\n{body}\n"))
}

#[cfg(test)]
#[path = "standalone_tests.rs"]
mod tests;
