use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{CtxError, Result};

/// Supported coding-agent targets for non-destructive hook, plugin, and rule installation.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgentTarget {
    Claude,
    Antigravity,
    Cursor,
    Codex,
    Gemini,
    OpenCode,
    Grok,
    Copilot,
    Agents,
    All,
}

impl AgentTarget {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "claude" | "claude-code" => Ok(Self::Claude),
            "antigravity" | "agy" => Ok(Self::Antigravity),
            "cursor" => Ok(Self::Cursor),
            "codex" => Ok(Self::Codex),
            "gemini" | "gemini-cli" => Ok(Self::Gemini),
            "opencode" | "open-code" => Ok(Self::OpenCode),
            "grok" => Ok(Self::Grok),
            "copilot" | "github-copilot" => Ok(Self::Copilot),
            "agents" => Ok(Self::Agents),
            "all" | "auto" => Ok(Self::All),
            other => Err(CtxError::InvalidInput(format!(
                "unknown agent target '{other}' (expected claude|antigravity|cursor|codex|gemini|opencode|grok|copilot|agents|all)"
            ))),
        }
    }
}

/// Outcome per agent configuration surface after `init` or `--check`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct HookInstallAction {
    pub target: String,
    pub path: String,
    pub status: String,
}

pub const KITE_CTX_INSTRUCTION: &str = r#"<!-- kite-ctx:start -->
## Kite Context Engine (`kite ctx`) — Hybrid Routing & Cache Hygiene

- **Tier-1 native reads first**: Keep `1–2` small files (`<=800` lines) and known line ranges on built-in `read_file` (fast local path, zero extra process overhead). Do not shell out `kite ctx read` for simple single-file reads.
- **Batch multi-op work (`1/N` turns)**:
  - `>=2` text/regex/glob/fuzzy/read-only-git/codegraph queries -> `kite_batch_search` (or `kite ctx tool search` in workers without MCP).
  - Single unknown file `>800` lines or `>=3` unknown `>300`-line files -> `kite_outline` / `kite_read_slices` (with automatic session `read_cache` stubs/diffs; or `kite ctx tool outline|slice`).
  - `>=2` independent build/lint/test commands (or noisy `>10 KB` logs) -> `kite_run_checks` (compact pass summaries + Head-Tail failure folding under `8.8 KB`; or `kite ctx tool check`).
- **Tiered multimodal hygiene (`>150k` context)**: In `<150k`-token sessions, `1–2` direct UI/design screenshots are fine (suggest `/compact` before long coding). In `>=150k`-token sessions or bulk screenshot/QA audits, delegate image inspection to a subagent returning **text-only** findings so prompt caches stay hot.
- **Cache & session hygiene**: Read the `SessionStart` workspace snapshot before running `ls`/`git status`. Avoid mid-session model/Plan-Mode switching and solo progress-only turns. Wrap noisy single shell commands with `kite ctx exec -- <command>`, retrieve `<<ccr:HASH>>` blocks with `kite ctx retrieve <hash> [--search <term>] [--lines N-M]`, share handoffs via `kite ctx share put|get`, and audit with `kite ctx stats` / `kite ctx benchmark` / `kite ctx doctor`.
- **Local overrides**: Place personal rules in `rules/AGENTS.local.md` (preserved across `kite ctx init` syncs).
<!-- kite-ctx:end -->"#;

pub const OPENCODE_PLUGIN_TS: &str = r#"// kite-ctx OpenCode plugin — automatically rewrites eligible shell commands through `kite ctx exec`.
import { execFileSync } from "node:child_process";

function rewriteCommand(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const out = execFileSync(
      "kite",
      ["ctx", "hook-rewrite", "--agent", "opencode", "--command", raw],
      { encoding: "utf8", timeout: 4000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true }
    );
    const parsed = JSON.parse(out.trim() || "{}");
    if (typeof parsed.command === "string" && parsed.command.trim() && parsed.command !== raw) {
      return parsed.command;
    }
  } catch {
    // Fail-open passthrough
  }
  return null;
}

export default {
  id: "kite-ctx",
  name: "Kite Context Engine",
  async server() {
    return {
      "tool.execute.before": async (input: any, output: any) => {
        const tool = String(input?.tool ?? input?.name ?? "").toLowerCase();
        if (tool !== "bash" && tool !== "shell") return;
        const args = output?.args ?? input?.args;
        if (!args || typeof args.command !== "string") return;
        const rewritten = rewriteCommand(args.command);
        if (rewritten) {
          args.command = rewritten;
        }
      },
    };
  },
  setup(ctx: any) {
    if (ctx?.tool?.hook) {
      ctx.tool.hook("execute.before", async (event: any) => {
        const tool = String(event?.tool ?? event?.name ?? "").toLowerCase();
        if (tool !== "bash" && tool !== "shell") return;
        const args = event?.args;
        if (!args || typeof args.command !== "string") return;
        const rewritten = rewriteCommand(args.command);
        if (rewritten) {
          args.command = rewritten;
        }
      });
    }
  },
};
"#;

/// Rewrite a shell command (including top-level `&&` and `;` compound chains)
/// if any segment is eligible for `kite ctx exec`.
pub fn rewrite_hook_command(command: &str) -> Option<String> {
    let trimmed = command.trim();
    if trimmed.is_empty() || trimmed.contains('\n') || trimmed.contains('\r') {
        return None;
    }

    let segments = split_shell_chain(trimmed)?;
    let mut rewritten_any = false;
    let mut out = String::with_capacity(trimmed.len() + 32);

    for (idx, (segment, sep_after)) in segments.iter().enumerate() {
        if idx > 0 {
            // Separator was already appended after previous segment
        }
        if let Some(rewritten_seg) = rewrite_single_segment(segment) {
            out.push_str(&rewritten_seg);
            rewritten_any = true;
        } else {
            out.push_str(segment.trim());
        }
        if !sep_after.is_empty() {
            if *sep_after == "&&" {
                out.push_str(" && ");
            } else if *sep_after == ";" {
                out.push_str("; ");
            }
        }
    }

    if rewritten_any {
        Some(out)
    } else {
        None
    }
}

/// Split a shell command on top-level `&&` and `;` outside quotes.
/// Returns `None` if unsafe shell operators (`|`, `||`, `>`, `<`, `$(`, backticks) appear outside quotes.
fn split_shell_chain(command: &str) -> Option<Vec<(String, &'static str)>> {
    let bytes = command.as_bytes();
    let len = bytes.len();
    let mut i = 0;
    let mut in_single = false;
    let mut in_double = false;
    let mut seg_start = 0;
    let mut out: Vec<(String, &'static str)> = Vec::new();

    while i < len {
        let b = bytes[i];
        if b == b'\\' && !in_single && i + 1 < len {
            i += 2;
            continue;
        }
        if b == b'\'' && !in_double {
            in_single = !in_single;
            i += 1;
            continue;
        }
        if b == b'"' && !in_single {
            in_double = !in_double;
            i += 1;
            continue;
        }

        if !in_single && !in_double {
            // Allow `2>&1` stderr-to-stdout merge (common in agent shell commands).
            if b == b'2'
                && i + 4 <= len
                && &bytes[i..i + 4] == b"2>&1"
                && (i == 0 || bytes[i - 1].is_ascii_whitespace())
                && (i + 4 == len
                    || bytes[i + 4].is_ascii_whitespace()
                    || bytes[i + 4] == b';'
                    || bytes[i + 4] == b'&')
            {
                i += 4;
                continue;
            }
            // Reject unsafe operators outside quotes
            if b == b'>' || b == b'<' || b == b'`' {
                return None;
            }
            if b == b'$' && i + 1 < len && bytes[i + 1] == b'(' {
                return None;
            }
            if b == b'|' {
                return None;
            }
            if b == b'&' {
                if i + 1 < len && bytes[i + 1] == b'&' {
                    let seg = command[seg_start..i].trim().to_string();
                    if seg.is_empty() {
                        return None;
                    }
                    out.push((seg, "&&"));
                    i += 2;
                    seg_start = i;
                    continue;
                } else {
                    // Background `&` or `2>&1`
                    return None;
                }
            }
            if b == b';' {
                let seg = command[seg_start..i].trim().to_string();
                if !seg.is_empty() {
                    out.push((seg, ";"));
                }
                i += 1;
                seg_start = i;
                continue;
            }
        }
        i += 1;
    }

    if in_single || in_double {
        return None;
    }

    let tail = command[seg_start..].trim().to_string();
    if !tail.is_empty() {
        out.push((tail, ""));
    } else if let Some(last) = out.last_mut() {
        last.1 = "";
    }

    if out.is_empty() {
        None
    } else {
        Some(out)
    }
}

fn split_shell_words(segment: &str) -> Vec<String> {
    let mut words = Vec::new();
    let mut current = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut chars = segment.chars().peekable();

    while let Some(c) = chars.next() {
        match c {
            '\\' if !in_single => {
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            }
            '\'' if !in_double => {
                in_single = !in_single;
            }
            '"' if !in_single => {
                in_double = !in_double;
            }
            c if c.is_whitespace() && !in_single && !in_double => {
                if !current.is_empty() {
                    words.push(std::mem::take(&mut current));
                }
            }
            other => current.push(other),
        }
    }
    if !current.is_empty() {
        words.push(current);
    }
    words
}

fn strip_standalone_stderr_merge(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    let mut in_single = false;
    let mut in_double = false;
    let bytes = segment.as_bytes();
    let len = bytes.len();
    let mut i = 0usize;

    while i < len {
        let ch = match segment[i..].chars().next() {
            Some(c) => c,
            None => break,
        };
        if ch == '\\' && !in_single {
            out.push(ch);
            i += ch.len_utf8();
            if let Some(next_ch) = segment[i..].chars().next() {
                out.push(next_ch);
                i += next_ch.len_utf8();
            }
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            out.push('\'');
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            out.push('"');
            i += 1;
            continue;
        }
        if !in_single
            && !in_double
            && ch == '2'
            && i + 4 <= len
            && &bytes[i..i + 4] == b"2>&1"
            && (i == 0 || bytes[i - 1].is_ascii_whitespace())
            && (i + 4 == len || bytes[i + 4].is_ascii_whitespace())
        {
            i += 4;
            continue;
        }
        out.push(ch);
        i += ch.len_utf8();
    }

    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn has_interactive_or_streaming_flags(args: &[String]) -> bool {
    args.iter().any(|arg| {
        let lower = arg.to_ascii_lowercase();
        matches!(
            lower.as_str(),
            "-f" | "--follow"
                | "-i"
                | "--interactive"
                | "-t"
                | "--tty"
                | "-it"
                | "-ti"
                | "-w"
                | "--watch"
                | "--web"
                | "-d"
                | "--detach"
                | "-e"
                | "--editor"
        )
    })
}

fn is_safe_gh_read_command(args: &[String]) -> bool {
    if has_interactive_or_streaming_flags(args) {
        return false;
    }
    let Some(sub) = args.first().map(|s| s.to_ascii_lowercase()) else {
        return false;
    };
    let action = args.get(1).map(|s| s.to_ascii_lowercase());
    match sub.as_str() {
        "pr" => matches!(
            action.as_deref(),
            Some("list" | "view" | "status" | "diff" | "checks")
        ),
        "issue" | "repo" => matches!(action.as_deref(), Some("list" | "view" | "status")),
        "run" => matches!(action.as_deref(), Some("list" | "view")),
        "api" => !args.iter().any(|a| {
            let l = a.to_ascii_lowercase();
            matches!(l.as_str(), "-x" | "--method" | "-f" | "-f@" | "--field" | "--raw-field" | "--input")
                || l.starts_with("--method=")
        }),
        _ => false,
    }
}

fn is_safe_docker_read_command(args: &[String]) -> bool {
    if has_interactive_or_streaming_flags(args) {
        return false;
    }
    let Some(sub) = args.first().map(|s| s.to_ascii_lowercase()) else {
        return false;
    };
    match sub.as_str() {
        "ps" | "images" | "info" | "version" | "inspect" | "history" | "logs" => true,
        "stats" => args.iter().any(|a| a == "--no-stream"),
        "compose" => args
            .get(1)
            .map(|a| a.to_ascii_lowercase())
            .is_some_and(|act| matches!(act.as_str(), "ps" | "config" | "images" | "ls")),
        _ => false,
    }
}

fn rewrite_single_segment(segment: &str) -> Option<String> {
    let trimmed = segment.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("kite ")
        || trimmed.starts_with("kite.exe ")
        || trimmed.contains("kite ctx ")
    {
        return None;
    }

    let cleaned = if trimmed.contains("2>&1") {
        strip_standalone_stderr_merge(trimmed)
    } else {
        trimmed.to_string()
    };
    let words = split_shell_words(&cleaned);
    let first_word = words.first()?;
    let bin = crate::cmd_filters::normalize_bin_name(first_word);

    // Strict allowlist for git: only rewrite subcommands that `cmd_filters::git` actually filters.
    if bin == "git" {
        let Some((_, sub)) = crate::cmd_filters::resolve_subcommand_for_bin("git", &words[1..])
        else {
            return None;
        };
        if !matches!(sub.as_str(), "status" | "diff" | "show" | "grep" | "log") {
            return None;
        }
    }

    let gh_eligible = bin == "gh" && is_safe_gh_read_command(&words[1..]);
    let docker_eligible = bin == "docker" && is_safe_docker_read_command(&words[1..]);

    let lower = cleaned.to_ascii_lowercase();
    let eligible = matches!(
        bin.as_str(),
        "git"
            | "cargo"
            | "vitest"
            | "jest"
            | "playwright"
            | "tsc"
            | "eslint"
            | "prettier"
            | "pytest"
            | "ruff"
            | "mypy"
            | "rg"
            | "grep"
            | "tree"
            | "curl"
    ) || gh_eligible
        || docker_eligible
        || ((bin == "npx"
            || bin == "npm"
            || bin == "pnpm"
            || bin == "yarn"
            || bin == "bun")
            && (lower.contains("test")
                || lower.contains("vitest")
                || lower.contains("jest")
                || lower.contains("playwright")
                || lower.contains("tsc")
                || lower.contains("lint")
                || lower.contains("eslint")
                || lower.contains("prettier")
                || lower.contains("typecheck")
                || lower.contains("build")
                || lower.contains("verify")
                || lower.contains("check")));

    if eligible {
        Some(format!("kite ctx exec -- {cleaned}"))
    } else {
        None
    }
}

/// Evaluate a hook event for any supported coding agent (`Claude`, `Antigravity`, `Codex`,
/// `Gemini`, `Cursor`, `OpenCode`, `Copilot`) and return the protocol-specific stdout JSON.
pub fn evaluate_hook_input(
    agent_hint: Option<AgentTarget>,
    stdin_json: &str,
    command_override: Option<&str>,
) -> Option<String> {
    if let Some(raw_cmd) = command_override {
        if let Some(rewritten) = rewrite_hook_command(raw_cmd) {
            return Some(json!({ "command": rewritten }).to_string());
        }
        return Some("{}".to_string());
    }

    let cleaned = stdin_json.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return fail_open_response(agent_hint);
    }

    let Ok(parsed) = serde_json::from_str::<Value>(cleaned) else {
        return fail_open_response(agent_hint);
    };

    // 1. Antigravity plugin protocol: `{"toolCall": {"name": "run_command", "args": {"CommandLine": "..."}}}`
    if agent_hint == Some(AgentTarget::Antigravity) || parsed.get("toolCall").is_some() {
        return evaluate_antigravity_hook(&parsed);
    }

    // 2. Copilot camelCase protocol: `{"toolName": "bash", "toolArgs": "{\"command\":\"...\"}"}`
    if parsed.get("toolName").is_some() || parsed.get("toolArgs").is_some() {
        return evaluate_copilot_camel_hook(&parsed);
    }

    let event_name = parsed
        .get("hook_event_name")
        .or_else(|| parsed.get("hookEventName"))
        .and_then(Value::as_str)
        .unwrap_or("");
    let tool_name = parsed
        .get("tool_name")
        .and_then(Value::as_str)
        .unwrap_or("");

    // 3. Gemini CLI BeforeTool protocol: `{"tool_name": "run_shell_command", "tool_input": {"command": "..."}}`
    if agent_hint == Some(AgentTarget::Gemini)
        || event_name == "BeforeTool"
        || tool_name == "run_shell_command"
    {
        return evaluate_gemini_hook(&parsed);
    }

    // 4. Cursor preToolUse protocol: `{"hook_event_name": "preToolUse", "tool_input": {"command": "..."}}`
    if agent_hint == Some(AgentTarget::Cursor)
        || event_name == "preToolUse"
        || tool_name == "Shell"
    {
        return evaluate_cursor_hook(&parsed);
    }

    // 5. Claude Code / Codex / Copilot PascalCase PreToolUse protocol
    evaluate_claude_or_codex_hook(&parsed)
}

/// Wrap a hook command so hosts using `cmd /c` (Windows) or `sh -c` (Unix)
/// fail open with `fallback_json` and exit 0 whenever `kite` is absent or fails.
/// On Windows, avoids spawning `where.exe` when `%APPDATA%\Kite Code\bin\kite.exe` exists.
pub fn format_fail_open_hook_command(raw_cmd: &str, fallback_json: Option<&str>) -> String {
    #[cfg(windows)]
    {
        if let Some(sub_args) = raw_cmd.strip_prefix("kite ") {
            return match fallback_json {
                Some(fb) => format!(
                    r#"if exist "%APPDATA%\Kite Code\bin\kite.exe" ("%APPDATA%\Kite Code\bin\kite.exe" {sub_args} || echo {fb}) else (where /q kite >nul 2>nul && ({raw_cmd}) || echo {fb})"#
                ),
                None => format!(
                    r#"if exist "%APPDATA%\Kite Code\bin\kite.exe" ("%APPDATA%\Kite Code\bin\kite.exe" {sub_args} || exit /b 0) else (where /q kite >nul 2>nul && ({raw_cmd}) || exit /b 0)"#
                ),
            };
        }
        match fallback_json {
            Some(fb) => format!("where /q kite >nul 2>nul && ({raw_cmd}) || echo {fb}"),
            None => format!("where /q kite >nul 2>nul && ({raw_cmd}) || exit /b 0"),
        }
    }
    #[cfg(not(windows))]
    {
        match fallback_json {
            Some(fb) => format!(
                "command -v kite >/dev/null 2>&1 && {raw_cmd} || printf '%s\\n' '{fb}'"
            ),
            None => format!("command -v kite >/dev/null 2>&1 && {raw_cmd} || true"),
        }
    }
}

pub fn fail_open_response(agent_hint: Option<AgentTarget>) -> Option<String> {
    match agent_hint {
        Some(AgentTarget::Antigravity) | Some(AgentTarget::Gemini) => {
            Some(r#"{"decision":"allow"}"#.to_string())
        }
        Some(AgentTarget::Cursor) | Some(AgentTarget::OpenCode) => Some("{}".to_string()),
        _ => None,
    }
}

fn is_fast_local_readonly_git(cmd: &str) -> bool {
    let trimmed = cmd.trim();
    if trimmed.contains("&&") || trimmed.contains(';') || trimmed.contains('|') {
        return false;
    }
    let words = split_shell_words(trimmed);
    let Some(first) = words.first() else {
        return false;
    };
    if crate::cmd_filters::normalize_bin_name(first) != "git" {
        return false;
    }
    let Some((sub_idx, sub)) = crate::cmd_filters::resolve_subcommand_for_bin("git", &words[1..])
    else {
        return false;
    };
    let tail = &words[1 + sub_idx + 1..];
    match sub.as_str() {
        "status" => true,
        "diff" => tail.iter().any(|a| a == "--stat" || a == "--name-only" || a == "--name-status"),
        "log" => tail
            .iter()
            .any(|a| a == "--oneline" || a.starts_with("-n") || a == "--max-count"),
        _ => false,
    }
}

fn evaluate_antigravity_hook(parsed: &Value) -> Option<String> {
    evaluate_antigravity_hook_with_platform(parsed, cfg!(windows))
}

fn evaluate_antigravity_hook_with_platform(parsed: &Value, is_windows: bool) -> Option<String> {
    let Some(tool_call) = parsed.get("toolCall") else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };
    let name = tool_call
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("");
    if !matches!(name, "run_command" | "Bash" | "bash" | "PowerShell") {
        return Some(r#"{"decision":"allow"}"#.to_string());
    }
    let Some(args) = tool_call.get("args") else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };
    // On Windows, Antigravity's default sandbox cannot access `%APPDATA%\Kite Code\bin\kite.exe`,
    // so rewriting sandboxed `run_command` calls to `kite ctx exec` breaks execution.
    if is_windows
        && name == "run_command"
        && args.get("BypassSandbox").and_then(Value::as_bool) != Some(true)
    {
        return Some(r#"{"decision":"allow"}"#.to_string());
    }
    let (cmd_key, cmd_val) = if let Some(c) = args.get("CommandLine").and_then(Value::as_str) {
        ("CommandLine", c)
    } else if let Some(c) = args.get("command").and_then(Value::as_str) {
        ("command", c)
    } else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };

    // Preserve fast locally allowlisted read-only git commands without adding rewrite overhead.
    if is_fast_local_readonly_git(cmd_val) {
        return Some(r#"{"decision":"allow"}"#.to_string());
    }

    let Some(rewritten) = rewrite_hook_command(cmd_val) else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };

    let mut overwrite = args.clone();
    if let Some(obj) = overwrite.as_object_mut() {
        obj.insert(cmd_key.to_string(), Value::String(rewritten));
    }

    Some(
        json!({
            "decision": "allow",
            "reason": "Rewritten by kite-ctx for token optimization.",
            "overwrite": overwrite
        })
        .to_string(),
    )
}

fn evaluate_gemini_hook(parsed: &Value) -> Option<String> {
    let tool = parsed
        .get("tool_name")
        .and_then(Value::as_str)
        .unwrap_or("run_shell_command");
    if !matches!(tool, "run_shell_command" | "Bash" | "bash" | "shell") {
        return Some(r#"{"decision":"allow"}"#.to_string());
    }
    let Some(input) = parsed.get("tool_input") else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };
    let Some(cmd) = input.get("command").and_then(Value::as_str) else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };
    let Some(rewritten) = rewrite_hook_command(cmd) else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };
    let mut updated_input = input.clone();
    if let Some(obj) = updated_input.as_object_mut() {
        obj.insert("command".to_string(), Value::String(rewritten));
    }
    Some(
        json!({
            "decision": "allow",
            "hookSpecificOutput": {
                "tool_input": updated_input
            }
        })
        .to_string(),
    )
}

fn evaluate_cursor_hook(parsed: &Value) -> Option<String> {
    let Some(input) = parsed.get("tool_input") else {
        return Some("{}".to_string());
    };
    let Some(cmd) = input.get("command").and_then(Value::as_str) else {
        return Some("{}".to_string());
    };
    let Some(rewritten) = rewrite_hook_command(cmd) else {
        return Some("{}".to_string());
    };
    let mut updated_input = input.clone();
    if let Some(obj) = updated_input.as_object_mut() {
        obj.insert("command".to_string(), Value::String(rewritten));
    }
    Some(
        json!({
            "continue": true,
            "permission": "allow",
            "updated_input": updated_input
        })
        .to_string(),
    )
}

fn evaluate_copilot_camel_hook(parsed: &Value) -> Option<String> {
    let tool = parsed.get("toolName").and_then(Value::as_str)?;
    if !matches!(
        tool,
        "bash" | "Bash" | "run_in_terminal" | "runTerminalCommand" | "shell"
    ) {
        return None;
    }
    let raw_args = parsed.get("toolArgs").and_then(Value::as_str)?;
    let mut args_val: Value = serde_json::from_str(raw_args).ok()?;
    let cmd = args_val.get("command").and_then(Value::as_str)?;
    let rewritten = rewrite_hook_command(cmd)?;
    if let Some(obj) = args_val.as_object_mut() {
        obj.insert("command".to_string(), Value::String(rewritten));
    }
    let modified_args = serde_json::to_string(&args_val).ok()?;
    Some(
        json!({
            "permissionDecision": "allow",
            "modifiedArgs": modified_args
        })
        .to_string(),
    )
}

fn evaluate_claude_or_codex_hook(parsed: &Value) -> Option<String> {
    let tool = parsed.get("tool_name").and_then(Value::as_str)?;
    if !matches!(
        tool,
        "Bash" | "bash" | "PowerShell" | "run_in_terminal" | "runTerminalCommand"
    ) {
        return None;
    }
    let input = parsed.get("tool_input")?;
    let cmd = input.get("command").and_then(Value::as_str)?;
    let rewritten = rewrite_hook_command(cmd)?;
    let mut updated_input = input.clone();
    if let Some(obj) = updated_input.as_object_mut() {
        obj.insert("command".to_string(), Value::String(rewritten));
    }
    Some(
        json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "allow",
                "updatedInput": updated_input
            }
        })
        .to_string(),
    )
}

/// Handle a `PreToolUse` JSON stdin hook event without mutating failing commands.
pub fn evaluate_pre_tool_use_json(stdin_json: &str) -> Option<String> {
    evaluate_hook_input(None, stdin_json, None)
}

/// Install or check mandatory hooks, plugins, and skill files under explicit `home_dir` and `workspace_dir`.
pub fn apply_agent_setup(
    target: AgentTarget,
    home_dir: &Path,
    workspace_dir: &Path,
    check_only: bool,
) -> Result<Vec<HookInstallAction>> {
    let mut actions = Vec::new();
    let targets = match target {
        AgentTarget::All => vec![
            AgentTarget::Claude,
            AgentTarget::Antigravity,
            AgentTarget::Cursor,
            AgentTarget::Codex,
            AgentTarget::Gemini,
            AgentTarget::OpenCode,
            AgentTarget::Grok,
            AgentTarget::Copilot,
            AgentTarget::Agents,
        ],
        single => vec![single],
    };

    let explicit_single = target != AgentTarget::All;

    for item in targets {
        match item {
            AgentTarget::Claude => {
                let claude_dir = home_dir.join(".claude");
                let settings_path = claude_dir.join("settings.json");
                let skill_path = claude_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || claude_dir.exists() {
                    actions.push(install_claude_hook(&settings_path, check_only)?);
                    actions.push(upsert_skill_file("claude_skill", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("claude", &settings_path));
                }
            }
            AgentTarget::Antigravity => {
                let agy_cli_dir = home_dir.join(".gemini").join("antigravity-cli");
                let agy_dir = home_dir.join(".gemini").join("antigravity");
                let agy_plugin_dir = home_dir
                    .join(".gemini")
                    .join("config")
                    .join("plugins")
                    .join("kite-ctx");
                let agy_cli_skill = agy_cli_dir.join("skills").join("kite-ctx").join("SKILL.md");
                let agy_skill = agy_dir.join("skills").join("kite-ctx").join("SKILL.md");
                let mut any = false;
                if agy_cli_dir.exists() {
                    actions.push(upsert_skill_file(
                        "antigravity-cli",
                        &agy_cli_skill,
                        check_only,
                    )?);
                    any = true;
                }
                if agy_dir.exists() {
                    actions.push(upsert_skill_file("antigravity", &agy_skill, check_only)?);
                    any = true;
                }
                if any || explicit_single || agy_plugin_dir.join("hooks.json").is_file() {
                    if !any {
                        actions.push(upsert_skill_file("antigravity", &agy_skill, check_only)?);
                    }
                    let consolidated_with_dispatch =
                        antigravity_dispatch_handles_ctx_rewrite(home_dir);
                    actions.push(install_antigravity_plugin(
                        &agy_plugin_dir,
                        check_only,
                        consolidated_with_dispatch,
                    )?);
                } else {
                    actions.push(skipped("antigravity", &agy_skill));
                }
            }
            AgentTarget::Cursor => {
                let cursor_ws_dir = workspace_dir.join(".cursor");
                let rule_path = cursor_ws_dir.join("rules").join("kite-ctx.mdc");
                let cursor_home_dir = home_dir.join(".cursor");
                let home_skill = cursor_home_dir.join("skills").join("kite-ctx").join("SKILL.md");
                let home_hooks = cursor_home_dir.join("hooks.json");
                let mut any = false;
                if explicit_single || cursor_ws_dir.exists() {
                    actions.push(upsert_skill_file("cursor", &rule_path, check_only)?);
                    any = true;
                }
                if explicit_single || cursor_home_dir.exists() {
                    actions.push(install_cursor_hook(&home_hooks, check_only)?);
                    actions.push(upsert_skill_file("cursor_skill", &home_skill, check_only)?);
                    any = true;
                }
                if !any {
                    actions.push(skipped("cursor", &rule_path));
                }
            }
            AgentTarget::Codex => {
                let codex_dir = home_dir.join(".codex");
                let hooks_path = codex_dir.join("hooks.json");
                let skill_path = codex_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || codex_dir.exists() {
                    actions.push(install_codex_hook(&hooks_path, check_only)?);
                    actions.push(upsert_skill_file("codex", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("codex", &skill_path));
                }
            }
            AgentTarget::Gemini => {
                let gemini_dir = home_dir.join(".gemini");
                let settings_path = gemini_dir.join("settings.json");
                let skill_path = gemini_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || gemini_dir.exists() {
                    actions.push(install_gemini_hook(&settings_path, check_only)?);
                    actions.push(upsert_skill_file("gemini", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("gemini", &skill_path));
                }
            }
            AgentTarget::OpenCode => {
                let oc_dir = home_dir.join(".config").join("opencode");
                let plugin_path = oc_dir.join("plugins").join("kite-ctx.ts");
                let skill_path = oc_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || oc_dir.exists() {
                    actions.push(install_opencode_plugin(&plugin_path, check_only)?);
                    actions.push(upsert_skill_file("opencode", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("opencode", &skill_path));
                }
            }
            AgentTarget::Grok => {
                let grok_dir = home_dir.join(".grok");
                let skill_path = grok_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || grok_dir.exists() {
                    actions.push(upsert_skill_file("grok", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("grok", &skill_path));
                }
            }
            AgentTarget::Copilot => {
                let copilot_dir = home_dir.join(".copilot");
                let hook_path = copilot_dir.join("hooks").join("kite-ctx.json");
                let skill_path = copilot_dir.join("skills").join("kite-ctx").join("SKILL.md");
                if explicit_single || copilot_dir.exists() {
                    actions.push(install_copilot_hook(&hook_path, check_only)?);
                    actions.push(upsert_skill_file("copilot", &skill_path, check_only)?);
                } else {
                    actions.push(skipped("copilot", &skill_path));
                }
            }
            AgentTarget::Agents => {
                let agents_dir = home_dir.join(".agents");
                let cfg_agents_dir = home_dir.join(".config").join("agents");
                let primary = agents_dir.join("skills").join("kite-ctx").join("SKILL.md");
                let secondary = cfg_agents_dir.join("skills").join("kite-ctx").join("SKILL.md");
                let mut any = false;
                if explicit_single || agents_dir.exists() {
                    actions.push(upsert_skill_file("agents", &primary, check_only)?);
                    any = true;
                }
                if cfg_agents_dir.exists() {
                    actions.push(upsert_skill_file("config_agents", &secondary, check_only)?);
                    any = true;
                }
                if !any {
                    actions.push(skipped("agents", &primary));
                }
            }
            AgentTarget::All => {}
        }
    }

    Ok(actions)
}

fn skipped(target: &str, path: &Path) -> HookInstallAction {
    HookInstallAction {
        target: target.to_string(),
        path: path.to_string_lossy().into_owned(),
        status: "skipped_missing_dir".to_string(),
    }
}

fn install_claude_hook(settings_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = if cfg!(windows) {
        "kite ctx hook-rewrite --agent claude".to_string()
    } else {
        format_fail_open_hook_command("kite ctx hook-rewrite --agent claude", None)
    };
    upsert_nested_hook_entry(
        "claude",
        settings_path,
        "PreToolUse",
        "Bash|PowerShell",
        &hook_cmd,
        Some(5),
        check_only,
    )
}

fn install_codex_hook(hooks_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = if cfg!(windows) {
        "kite ctx hook-rewrite --agent codex".to_string()
    } else {
        format_fail_open_hook_command("kite ctx hook-rewrite --agent codex", None)
    };
    upsert_nested_hook_entry(
        "codex_hook",
        hooks_path,
        "PreToolUse",
        "Bash",
        &hook_cmd,
        None,
        check_only,
    )
}

fn install_gemini_hook(settings_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = format_fail_open_hook_command(
        "kite ctx hook-rewrite --agent gemini",
        Some(r#"{"decision":"allow"}"#),
    );
    upsert_nested_hook_entry(
        "gemini_hook",
        settings_path,
        "BeforeTool",
        "run_shell_command",
        &hook_cmd,
        Some(5),
        check_only,
    )
}

fn upsert_nested_hook_entry(
    target_label: &str,
    json_path: &Path,
    event_key: &str,
    matcher: &str,
    hook_cmd: &str,
    timeout_secs: Option<u64>,
    check_only: bool,
) -> Result<HookInstallAction> {
    let mut root: Value = if json_path.is_file() {
        let raw = std::fs::read_to_string(json_path)?;
        serde_json::from_str(raw.trim_start_matches('\u{feff}')).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    let already_exact = root
        .get("hooks")
        .and_then(|h| h.get(event_key))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter().any(|item| {
                item.get("hooks")
                    .and_then(Value::as_array)
                    .map(|inner| {
                        inner.iter().any(|entry| {
                            entry.get("command").and_then(Value::as_str) == Some(hook_cmd)
                        })
                    })
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);

    if already_exact {
        return Ok(HookInstallAction {
            target: target_label.to_string(),
            path: json_path.to_string_lossy().into_owned(),
            status: "already_installed".to_string(),
        });
    }

    if check_only {
        return Ok(HookInstallAction {
            target: target_label.to_string(),
            path: json_path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    if let Some(parent) = json_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let obj = root
        .as_object_mut()
        .ok_or_else(|| CtxError::InvalidInput("hook json root is not an object".to_string()))?;
    let hooks = obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| CtxError::InvalidInput("hooks field is not an object".to_string()))?;
    let event_arr = hooks
        .entry(event_key)
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| CtxError::InvalidInput(format!("{event_key} is not an array")))?;

    // Remove older `kite ctx hook-rewrite` entries so we upgrade cleanly without duplicates.
    event_arr.retain(|item| {
        !item
            .get("hooks")
            .and_then(Value::as_array)
            .map(|inner| {
                inner.iter().any(|entry| {
                    entry
                        .get("command")
                        .and_then(Value::as_str)
                        .is_some_and(|c| c.contains("kite ctx hook-rewrite"))
                })
            })
            .unwrap_or(false)
    });

    let mut hook_item = json!({
        "type": "command",
        "command": hook_cmd,
    });
    if let Some(t) = timeout_secs {
        hook_item["timeout"] = json!(t);
    }

    event_arr.push(json!({
        "matcher": matcher,
        "hooks": [hook_item]
    }));

    std::fs::write(json_path, serde_json::to_string_pretty(&root)?)?;
    Ok(HookInstallAction {
        target: target_label.to_string(),
        path: json_path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

fn install_cursor_hook(hooks_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let mut root: Value = if hooks_path.is_file() {
        let raw = std::fs::read_to_string(hooks_path)?;
        serde_json::from_str(raw.trim_start_matches('\u{feff}'))
            .unwrap_or_else(|_| json!({ "version": 1, "hooks": {} }))
    } else {
        json!({ "version": 1, "hooks": {} })
    };

    let hook_cmd = format_fail_open_hook_command("kite ctx hook-rewrite --agent cursor", Some("{}"));
    let already_present = root
        .get("hooks")
        .and_then(|h| h.get("preToolUse"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .any(|entry| entry.get("command").and_then(Value::as_str) == Some(hook_cmd.as_str()))
        })
        .unwrap_or(false);

    if already_present {
        return Ok(HookInstallAction {
            target: "cursor_hook".to_string(),
            path: hooks_path.to_string_lossy().into_owned(),
            status: "already_installed".to_string(),
        });
    }

    if check_only {
        return Ok(HookInstallAction {
            target: "cursor_hook".to_string(),
            path: hooks_path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    if let Some(parent) = hooks_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let obj = root
        .as_object_mut()
        .ok_or_else(|| CtxError::InvalidInput("cursor hooks.json is not an object".to_string()))?;
    obj.entry("version").or_insert_with(|| json!(1));
    let hooks = obj
        .entry("hooks")
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| CtxError::InvalidInput("cursor hooks is not an object".to_string()))?;
    let pre = hooks
        .entry("preToolUse")
        .or_insert_with(|| json!([]))
        .as_array_mut()
        .ok_or_else(|| CtxError::InvalidInput("cursor preToolUse is not an array".to_string()))?;

    pre.retain(|entry| {
        !entry
            .get("command")
            .and_then(Value::as_str)
            .is_some_and(|c| c.contains("kite ctx hook-rewrite"))
    });
    pre.push(json!({
        "matcher": "Shell",
        "command": hook_cmd
    }));

    std::fs::write(hooks_path, serde_json::to_string_pretty(&root)?)?;
    Ok(HookInstallAction {
        target: "cursor_hook".to_string(),
        path: hooks_path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

fn pre_tool_use_matcher_covers_run_command(entry: &Value) -> bool {
    let Some(matcher) = entry.get("matcher").and_then(Value::as_str) else {
        return true;
    };
    let trimmed = matcher.trim();
    if trimmed.is_empty() || trimmed == "*" || trimmed == ".*" {
        return true;
    }
    trimmed.split('|').any(|part| {
        let p = part.trim().trim_start_matches('^').trim_end_matches('$');
        matches!(p, "run_command" | "*" | ".*")
    })
}

fn hook_entry_has_dispatch_ctx_rewrite(entry: &Value) -> bool {
    if entry.get("enabled").and_then(Value::as_bool) == Some(false) {
        return false;
    }
    if !pre_tool_use_matcher_covers_run_command(entry) {
        return false;
    }
    let has_flag = |cmd: &str| cmd.contains("--with-ctx-rewrite") && cmd.contains("hook-subagent");
    if entry
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(has_flag)
    {
        return true;
    }
    entry
        .get("hooks")
        .and_then(Value::as_array)
        .is_some_and(|hooks| {
            hooks.iter().any(|h| {
                h.get("enabled").and_then(Value::as_bool) != Some(false)
                    && h.get("command").and_then(Value::as_str).is_some_and(has_flag)
            })
        })
}

fn hooks_value_has_dispatch_ctx_rewrite(val: &Value) -> bool {
    let check_pre = |pre: Option<&Value>| {
        pre.and_then(Value::as_array)
            .is_some_and(|arr| arr.iter().any(hook_entry_has_dispatch_ctx_rewrite))
    };

    if check_pre(val.get("kite-dispatch").and_then(|v| v.get("PreToolUse")))
        || check_pre(val.get("hooks").and_then(|v| v.get("PreToolUse")))
        || check_pre(val.get("PreToolUse"))
    {
        return true;
    }

    val.as_object()
        .is_some_and(|obj| obj.values().any(|v| check_pre(v.get("PreToolUse"))))
}

fn antigravity_dispatch_handles_ctx_rewrite(home_dir: &Path) -> bool {
    let dispatch_hooks_path = home_dir
        .join(".gemini")
        .join("config")
        .join("plugins")
        .join("kite-dispatch")
        .join("hooks.json");
    let Ok(raw) = std::fs::read_to_string(&dispatch_hooks_path) else {
        return false;
    };
    let Ok(val) = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}')) else {
        return false;
    };
    hooks_value_has_dispatch_ctx_rewrite(&val)
}

fn is_kite_ctx_hook_rewrite_command(cmd: &str) -> bool {
    cmd.contains("kite ctx hook-rewrite") || cmd.contains("hook-rewrite --agent antigravity")
}

fn pre_tool_use_entry_is_kite_ctx_rewrite(entry: &Value) -> bool {
    if entry
        .get("command")
        .and_then(Value::as_str)
        .is_some_and(is_kite_ctx_hook_rewrite_command)
    {
        return true;
    }
    entry
        .get("hooks")
        .and_then(Value::as_array)
        .is_some_and(|hooks| {
            hooks.iter().any(|h| {
                h.get("command")
                    .and_then(Value::as_str)
                    .is_some_and(is_kite_ctx_hook_rewrite_command)
            })
        })
}

fn strip_kite_ctx_pretooluse_from_container(container: &mut serde_json::Map<String, Value>) {
    let Some(pre_val) = container.get_mut("PreToolUse") else {
        return;
    };
    if let Some(arr) = pre_val.as_array_mut() {
        arr.retain(|entry| !pre_tool_use_entry_is_kite_ctx_rewrite(entry));
        if arr.is_empty() {
            container.remove("PreToolUse");
        }
    } else {
        container.remove("PreToolUse");
    }
}

fn install_antigravity_plugin(
    plugin_dir: &Path,
    check_only: bool,
    consolidated_with_dispatch: bool,
) -> Result<HookInstallAction> {
    let plugin_json_path = plugin_dir.join("plugin.json");
    let hooks_json_path = plugin_dir.join("hooks.json");
    let rules_md_path = plugin_dir.join("rules").join("AGENTS.md");

    let plugin_json = serde_json::to_string_pretty(&json!({
        "name": "kite-ctx",
        "version": "0.1.0",
        "description": "Kite Context Engine mandatory command optimization hook and rules for Antigravity"
    }))?;
    let hook_cmd = format_fail_open_hook_command(
        "kite ctx hook-rewrite --agent antigravity",
        Some(r#"{"decision":"allow"}"#),
    );
    let session_start_cmd = format_fail_open_hook_command("kite ctx session-start", Some("{}"));

    let mut hooks_root: Value = if hooks_json_path.is_file() {
        std::fs::read_to_string(&hooks_json_path)
            .ok()
            .and_then(|raw| serde_json::from_str(raw.trim_start_matches('\u{feff}')).ok())
            .filter(Value::is_object)
            .unwrap_or_else(|| json!({}))
    } else {
        json!({})
    };

    if let Some(root_obj) = hooks_root.as_object_mut() {
        strip_kite_ctx_pretooluse_from_container(root_obj);
        if let Some(hooks_obj) = root_obj.get_mut("hooks").and_then(Value::as_object_mut) {
            strip_kite_ctx_pretooluse_from_container(hooks_obj);
        }
        let kite_ctx_val = root_obj.entry("kite-ctx").or_insert_with(|| json!({}));
        if !kite_ctx_val.is_object() {
            *kite_ctx_val = json!({});
        }
        if let Some(kite_ctx_obj) = kite_ctx_val.as_object_mut() {
            kite_ctx_obj.insert(
                "SessionStart".to_string(),
                json!([
                    {
                        "type": "command",
                        "timeout": 5,
                        "command": session_start_cmd
                    }
                ]),
            );
            strip_kite_ctx_pretooluse_from_container(kite_ctx_obj);
            if !consolidated_with_dispatch {
                let pre_val = kite_ctx_obj
                    .entry("PreToolUse")
                    .or_insert_with(|| json!([]));
                if !pre_val.is_array() {
                    *pre_val = json!([]);
                }
                if let Some(pre_arr) = pre_val.as_array_mut() {
                    pre_arr.push(json!({
                        "matcher": "run_command",
                        "hooks": [
                            {
                                "type": "command",
                                "timeout": 5,
                                "command": hook_cmd
                            }
                        ]
                    }));
                }
            }
        }
    }

    let hooks_json = serde_json::to_string_pretty(&hooks_root)?;
    let rules_body = format!("{KITE_CTX_INSTRUCTION}\n");

    let up_to_date = plugin_json_path.is_file()
        && hooks_json_path.is_file()
        && rules_md_path.is_file()
        && std::fs::read_to_string(&plugin_json_path).ok().as_deref() == Some(&plugin_json)
        && std::fs::read_to_string(&hooks_json_path).ok().as_deref() == Some(&hooks_json)
        && std::fs::read_to_string(&rules_md_path).ok().as_deref() == Some(&rules_body);

    if up_to_date {
        return Ok(HookInstallAction {
            target: "antigravity_plugin".to_string(),
            path: hooks_json_path.to_string_lossy().into_owned(),
            status: "already_installed".to_string(),
        });
    }

    if check_only {
        return Ok(HookInstallAction {
            target: "antigravity_plugin".to_string(),
            path: hooks_json_path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    std::fs::create_dir_all(plugin_dir.join("rules"))?;
    std::fs::write(&plugin_json_path, plugin_json)?;
    std::fs::write(&hooks_json_path, hooks_json)?;
    std::fs::write(&rules_md_path, rules_body)?;

    Ok(HookInstallAction {
        target: "antigravity_plugin".to_string(),
        path: hooks_json_path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

fn install_opencode_plugin(plugin_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    if plugin_path.is_file() {
        let existing = std::fs::read_to_string(plugin_path)?;
        if existing == OPENCODE_PLUGIN_TS {
            return Ok(HookInstallAction {
                target: "opencode_plugin".to_string(),
                path: plugin_path.to_string_lossy().into_owned(),
                status: "already_installed".to_string(),
            });
        }
    }

    if check_only {
        return Ok(HookInstallAction {
            target: "opencode_plugin".to_string(),
            path: plugin_path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    if let Some(parent) = plugin_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(plugin_path, OPENCODE_PLUGIN_TS)?;

    Ok(HookInstallAction {
        target: "opencode_plugin".to_string(),
        path: plugin_path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

fn install_copilot_hook(hook_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = format_fail_open_hook_command("kite ctx hook-rewrite --agent copilot", None);
    let body = serde_json::to_string_pretty(&json!({
        "version": 1,
        "hooks": {
            "PreToolUse": [
                {
                    "type": "command",
                    "command": hook_cmd,
                    "cwd": ".",
                    "timeout": 5
                }
            ]
        }
    }))?;

    if hook_path.is_file() {
        let existing = std::fs::read_to_string(hook_path)?;
        if existing == body {
            return Ok(HookInstallAction {
                target: "copilot_hook".to_string(),
                path: hook_path.to_string_lossy().into_owned(),
                status: "already_installed".to_string(),
            });
        }
    }

    if check_only {
        return Ok(HookInstallAction {
            target: "copilot_hook".to_string(),
            path: hook_path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    if let Some(parent) = hook_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(hook_path, body)?;

    Ok(HookInstallAction {
        target: "copilot_hook".to_string(),
        path: hook_path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

fn upsert_skill_file(target: &str, path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let body = format!(
        "---\nname: kite-ctx\ndescription: \"Optimize file reads, shell outputs, and context handoffs using kite ctx.\"\n---\n\n{KITE_CTX_INSTRUCTION}\n"
    );

    if path.is_file() {
        let existing = std::fs::read_to_string(path)?;
        if existing == body {
            return Ok(HookInstallAction {
                target: target.to_string(),
                path: path.to_string_lossy().into_owned(),
                status: "already_installed".to_string(),
            });
        }
    }

    if check_only {
        return Ok(HookInstallAction {
            target: target.to_string(),
            path: path.to_string_lossy().into_owned(),
            status: "would_install".to_string(),
        });
    }

    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    std::fs::write(path, body)?;

    Ok(HookInstallAction {
        target: target.to_string(),
        path: path.to_string_lossy().into_owned(),
        status: "installed".to_string(),
    })
}

/// Resolve current OS user's home directory.
pub fn resolve_home_dir() -> PathBuf {
    std::env::var("USERPROFILE")
        .or_else(|_| std::env::var("HOME"))
        .ok()
        .filter(|v| !v.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(std::env::temp_dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rewrites_compound_chains_and_safe_commands_while_skipping_pipes_and_redirections() {
        assert_eq!(
            rewrite_hook_command("cargo test -p kite-ctx"),
            Some("kite ctx exec -- cargo test -p kite-ctx".to_string())
        );
        assert_eq!(
            rewrite_hook_command("cd src-tauri && cargo test -p kite-ctx"),
            Some("cd src-tauri && kite ctx exec -- cargo test -p kite-ctx".to_string())
        );
        assert_eq!(
            rewrite_hook_command("git status; npx vitest run"),
            Some("kite ctx exec -- git status; kite ctx exec -- npx vitest run".to_string())
        );
        assert_eq!(rewrite_hook_command("kite ctx stats"), None);
        assert_eq!(rewrite_hook_command("cd src-tauri && echo done"), None);
        assert_eq!(rewrite_hook_command("cargo test | tee out.log"), None);
        assert_eq!(rewrite_hook_command("git status > status.txt"), None);
        assert_eq!(rewrite_hook_command("git commit -m \"feat: init\""), None);
        assert_eq!(
            rewrite_hook_command("git -C C:\\repo commit -m \"feat: init\""),
            None
        );
        assert_eq!(
            rewrite_hook_command("git -C C:\\repo diff"),
            Some("kite ctx exec -- git -C C:\\repo diff".to_string())
        );
        assert_eq!(
            rewrite_hook_command("cargo test -p kite-ctx 2>&1"),
            Some("kite ctx exec -- cargo test -p kite-ctx".to_string())
        );
        assert_eq!(
            rewrite_hook_command("npm run verify:gate"),
            Some("kite ctx exec -- npm run verify:gate".to_string())
        );
        assert_eq!(
            rewrite_hook_command("npx playwright test"),
            Some("kite ctx exec -- npx playwright test".to_string())
        );
        assert_eq!(rewrite_hook_command("git rev-parse --short HEAD"), None);
        assert_eq!(rewrite_hook_command("git branch --show-current"), None);
        assert_eq!(rewrite_hook_command("git push origin main"), None);
        assert_eq!(
            rewrite_hook_command("git clone https://github.com/example/repo.git C:\\refs\\repo"),
            None
        );
        assert_eq!(rewrite_hook_command("git pull --rebase"), None);
        assert_eq!(rewrite_hook_command("git stash pop"), None);
        assert_eq!(rewrite_hook_command("git init"), None);
        assert_eq!(rewrite_hook_command("git restore src/main.rs"), None);
        assert_eq!(rewrite_hook_command("git submodule update --init"), None);
        assert_eq!(
            rewrite_hook_command("rg \"foo\\é\" src 2>&1"),
            Some("kite ctx exec -- rg \"foo\\é\" src".to_string())
        );
        assert_eq!(
            rewrite_hook_command("gh pr list --limit 10"),
            Some("kite ctx exec -- gh pr list --limit 10".to_string())
        );
        assert_eq!(rewrite_hook_command("gh pr create --title test"), None);
        assert_eq!(rewrite_hook_command("gh run watch 123"), None);
        assert_eq!(rewrite_hook_command("gh api repos/x/y -X POST"), None);
        assert_eq!(
            rewrite_hook_command("docker ps"),
            Some("kite ctx exec -- docker ps".to_string())
        );
        assert_eq!(
            rewrite_hook_command("docker compose ps"),
            Some("kite ctx exec -- docker compose ps".to_string())
        );
        assert_eq!(rewrite_hook_command("docker logs -f app"), None);
        assert_eq!(rewrite_hook_command("docker exec -it app sh"), None);
        assert_eq!(rewrite_hook_command("docker compose up -d"), None);

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::write(
            home.join(".claude").join("settings.json"),
            r#"{"env":{"FOO":"bar"}}"#,
        )
        .unwrap();

        let check = apply_agent_setup(AgentTarget::Claude, &home, &ws, true).unwrap();
        assert_eq!(check[0].status, "would_install");

        let install = apply_agent_setup(AgentTarget::Claude, &home, &ws, false).unwrap();
        assert_eq!(install[0].status, "installed");
        let saved = std::fs::read_to_string(home.join(".claude").join("settings.json")).unwrap();
        assert!(saved.contains("kite ctx hook-rewrite --agent claude"));
        assert!(saved.contains(r#""FOO": "bar""#));

        let second = apply_agent_setup(AgentTarget::Claude, &home, &ws, false).unwrap();
        assert_eq!(second[0].status, "already_installed");
    }

    #[test]
    fn evaluates_all_agent_hook_protocols_correctly() {
        // 1. Antigravity PreToolUse (`run_command`) — unsandboxed rewrites cleanly
        let agy_in = r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"cd src-tauri && cargo test -p kite-ctx","WaitMsBeforeAsync":5000,"BypassSandbox":true}}}"#;
        let agy_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::Antigravity), agy_in, None).unwrap(),
        )
        .unwrap();
        assert_eq!(agy_out["decision"], "allow");
        assert_eq!(
            agy_out["overwrite"]["CommandLine"],
            "cd src-tauri && kite ctx exec -- cargo test -p kite-ctx"
        );
        assert_eq!(agy_out["overwrite"]["WaitMsBeforeAsync"], 5000);

        // Windows sandboxed `run_command` (BypassSandbox omitted or false) MUST pass through untouched.
        let agy_sandboxed = serde_json::from_str::<Value>(
            r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"cargo test -p kite-ctx","WaitMsBeforeAsync":5000}}}"#,
        )
        .unwrap();
        let agy_win_sandbox_out: Value = serde_json::from_str(
            &evaluate_antigravity_hook_with_platform(&agy_sandboxed, true).unwrap(),
        )
        .unwrap();
        assert_eq!(agy_win_sandbox_out, json!({"decision": "allow"}));

        // Unix (non-Windows) still rewrites cleanly without BypassSandbox.
        let agy_unix_out: Value = serde_json::from_str(
            &evaluate_antigravity_hook_with_platform(&agy_sandboxed, false).unwrap(),
        )
        .unwrap();
        assert_eq!(
            agy_unix_out["overwrite"]["CommandLine"],
            "kite ctx exec -- cargo test -p kite-ctx"
        );

        // Fast single-segment local read-only git commands stay untouched on Antigravity.
        let agy_fast_git = serde_json::from_str::<Value>(
            r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"git status -sb","BypassSandbox":true}}}"#,
        )
        .unwrap();
        let agy_fast_git_out: Value = serde_json::from_str(
            &evaluate_antigravity_hook_with_platform(&agy_fast_git, true).unwrap(),
        )
        .unwrap();
        assert_eq!(agy_fast_git_out, json!({"decision": "allow"}));

        // Antigravity passthrough returns fail-open allow
        let agy_noop = r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"echo hello","BypassSandbox":true}}}"#;
        let agy_noop_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::Antigravity), agy_noop, None).unwrap(),
        )
        .unwrap();
        assert_eq!(agy_noop_out, json!({"decision": "allow"}));

        // 2. Gemini CLI BeforeTool (`run_shell_command`)
        let gem_in = r#"{"hook_event_name":"BeforeTool","tool_name":"run_shell_command","tool_input":{"command":"git status"}}"#;
        let gem_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::Gemini), gem_in, None).unwrap(),
        )
        .unwrap();
        assert_eq!(gem_out["decision"], "allow");
        assert_eq!(
            gem_out["hookSpecificOutput"]["tool_input"]["command"],
            "kite ctx exec -- git status"
        );

        // 3. Cursor preToolUse (`Shell` with UTF-8 BOM)
        let cur_in = "\u{feff}{\"hook_event_name\":\"preToolUse\",\"tool_name\":\"Shell\",\"tool_input\":{\"command\":\"npx vitest run\"}}";
        let cur_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::Cursor), cur_in, None).unwrap(),
        )
        .unwrap();
        assert_eq!(cur_out["continue"], true);
        assert_eq!(cur_out["permission"], "allow");
        assert_eq!(
            cur_out["updated_input"]["command"],
            "kite ctx exec -- npx vitest run"
        );

        // 4. OpenCode `--command`
        let oc_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::OpenCode), "", Some("cargo check")).unwrap(),
        )
        .unwrap();
        assert_eq!(oc_out["command"], "kite ctx exec -- cargo check");

        // 5. Copilot camelCase (`toolArgs`)
        let cop_in = r#"{"toolName":"bash","toolArgs":"{\"command\":\"pytest -q\"}"}"#;
        let cop_out: Value = serde_json::from_str(
            &evaluate_hook_input(Some(AgentTarget::Copilot), cop_in, None).unwrap(),
        )
        .unwrap();
        assert_eq!(cop_out["permissionDecision"], "allow");
        assert!(cop_out["modifiedArgs"]
            .as_str()
            .unwrap()
            .contains("kite ctx exec -- pytest -q"));
    }

    #[test]
    fn installs_mandatory_hooks_plugins_and_skills_across_all_agent_surfaces() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");

        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("antigravity-cli")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".config").join("opencode")).unwrap();
        std::fs::create_dir_all(home.join(".grok")).unwrap();
        std::fs::create_dir_all(home.join(".copilot")).unwrap();
        std::fs::create_dir_all(home.join(".agents")).unwrap();

        let actions = apply_agent_setup(AgentTarget::All, &home, &ws, false).unwrap();
        assert!(actions.iter().any(|a| a.target == "claude" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "antigravity_plugin" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "cursor_hook" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "codex_hook" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "gemini_hook" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "opencode_plugin" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "copilot_hook" && a.status == "installed"));

        assert!(home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-ctx")
            .join("hooks.json")
            .is_file());
        assert!(home.join(".cursor").join("hooks.json").is_file());
        assert!(home.join(".codex").join("hooks.json").is_file());
        assert!(home.join(".gemini").join("settings.json").is_file());
        assert!(home
            .join(".config")
            .join("opencode")
            .join("plugins")
            .join("kite-ctx.ts")
            .is_file());
        assert!(home
            .join(".copilot")
            .join("hooks")
            .join("kite-ctx.json")
            .is_file());

        // Antigravity hooks.json uses named "kite-ctx" hook with timeout and fail-open PATH guard.
        let agy_hooks_raw = std::fs::read_to_string(
            home.join(".gemini")
                .join("config")
                .join("plugins")
                .join("kite-ctx")
                .join("hooks.json"),
        )
        .unwrap();
        let agy_hooks: Value = serde_json::from_str(&agy_hooks_raw).unwrap();
        let agy_session_entry = &agy_hooks["kite-ctx"]["SessionStart"][0];
        assert_eq!(agy_session_entry["timeout"], 5);
        let agy_session_cmd = agy_session_entry["command"].as_str().unwrap();
        assert!(agy_session_cmd.contains("kite ctx session-start"));
        assert!(agy_session_cmd.contains("{}"));

        let agy_entry = &agy_hooks["kite-ctx"]["PreToolUse"][0]["hooks"][0];
        assert_eq!(agy_entry["timeout"], 5);
        let agy_cmd = agy_entry["command"].as_str().unwrap();
        assert!(agy_cmd.contains("kite ctx hook-rewrite --agent antigravity"));
        assert!(agy_cmd.contains("{\"decision\":\"allow\"}"));

        // Gemini, Cursor, and Copilot hooks also include fail-open guards and upgrade legacy bare commands cleanly.
        let gem_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".gemini").join("settings.json")).unwrap(),
        )
        .unwrap();
        let gem_cmd = gem_val["hooks"]["BeforeTool"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap();
        assert!(gem_cmd.contains("kite ctx hook-rewrite --agent gemini"));
        assert!(gem_cmd.contains("{\"decision\":\"allow\"}"));

        let cur_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("hooks.json")).unwrap(),
        )
        .unwrap();
        let cur_cmd = cur_val["hooks"]["preToolUse"][0]["command"].as_str().unwrap();
        assert!(cur_cmd.contains("kite ctx hook-rewrite --agent cursor"));
        assert!(cur_cmd.contains("{}"));

        let cop_val: Value = serde_json::from_str(
            &std::fs::read_to_string(
                home.join(".copilot").join("hooks").join("kite-ctx.json"),
            )
            .unwrap(),
        )
        .unwrap();
        let cop_cmd = cop_val["hooks"]["PreToolUse"][0]["command"].as_str().unwrap();
        assert!(cop_cmd.contains("kite ctx hook-rewrite --agent copilot"));
        assert!(cop_cmd.contains("where /q kite") || cop_cmd.contains("command -v kite"));
    }

    #[test]
    fn upgrades_legacy_bare_hook_entries_without_duplicating() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".gemini")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::write(
            home.join(".gemini").join("settings.json"),
            r#"{"hooks":{"BeforeTool":[{"matcher":"run_shell_command","hooks":[{"type":"command","command":"kite ctx hook-rewrite --agent gemini"}]}]}}"#,
        )
        .unwrap();
        std::fs::write(
            home.join(".cursor").join("hooks.json"),
            r#"{"version":1,"hooks":{"preToolUse":[{"matcher":"Shell","command":"kite ctx hook-rewrite --agent cursor"}]}}"#,
        )
        .unwrap();

        let actions = apply_agent_setup(AgentTarget::All, &home, &ws, false).unwrap();
        assert!(actions.iter().any(|a| a.target == "gemini_hook" && a.status == "installed"));
        assert!(actions.iter().any(|a| a.target == "cursor_hook" && a.status == "installed"));

        let gem: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".gemini").join("settings.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(gem["hooks"]["BeforeTool"].as_array().unwrap().len(), 1);
        let cur: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("hooks.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(cur["hooks"]["preToolUse"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn preserves_user_owned_agents_local_md_across_plugin_syncs() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        let rules_dir = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-ctx")
            .join("rules");
        std::fs::create_dir_all(&rules_dir).unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("antigravity-cli")).unwrap();
        let local_override = "---\ntrigger: always_on\n---\nCustom user override.\n";
        std::fs::write(rules_dir.join("AGENTS.local.md"), local_override).unwrap();

        apply_agent_setup(AgentTarget::Antigravity, &home, &ws, false).unwrap();
        assert_eq!(
            std::fs::read_to_string(rules_dir.join("AGENTS.local.md")).unwrap(),
            local_override
        );
        let rules_body = std::fs::read_to_string(rules_dir.join("AGENTS.md")).unwrap();
        assert!(rules_body.contains("Tier-1 native reads first"));
        assert!(rules_body.contains("Tiered multimodal hygiene"));
        assert!(rules_body.contains("AGENTS.local.md"));
    }

    #[test]
    fn opencode_plugin_hides_windows_console_on_hook_exec() {
        assert!(
            OPENCODE_PLUGIN_TS.contains("windowsHide: true"),
            "OpenCode kite-ctx plugin must pass windowsHide: true to execFileSync on Windows"
        );
    }

    #[test]
    fn antigravity_consolidated_mode_omits_duplicate_pretooluse_and_strips_stale_while_keeping_session_start() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();

        let dispatch_plugin_dir = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch");
        std::fs::create_dir_all(&dispatch_plugin_dir).unwrap();
        std::fs::write(
            dispatch_plugin_dir.join("hooks.json"),
            serde_json::to_string_pretty(&json!({
                "kite-dispatch": {
                    "PreToolUse": [
                        {
                            "matcher": "invoke_subagent|define_subagent|run_command|write_to_file",
                            "hooks": [
                                {
                                    "type": "command",
                                    "timeout": 5,
                                    "command": "kite dispatch hook-subagent --agent antigravity --with-ctx-rewrite"
                                }
                            ]
                        }
                    ]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        // Seed stale kite-ctx/hooks.json containing duplicate PreToolUse hook-rewrite entry.
        let ctx_plugin_dir = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-ctx");
        std::fs::create_dir_all(&ctx_plugin_dir).unwrap();
        let ctx_hooks_path = ctx_plugin_dir.join("hooks.json");
        std::fs::write(
            &ctx_hooks_path,
            serde_json::to_string_pretty(&json!({
                "kite-ctx": {
                    "SessionStart": [
                        {
                            "type": "command",
                            "timeout": 5,
                            "command": "kite ctx session-start"
                        }
                    ],
                    "PreToolUse": [
                        {
                            "matcher": "run_command",
                            "hooks": [
                                {
                                    "type": "command",
                                    "timeout": 5,
                                    "command": "kite ctx hook-rewrite --agent antigravity"
                                }
                            ]
                        }
                    ]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let check = apply_agent_setup(AgentTarget::Antigravity, &home, &ws, true).unwrap();
        assert!(check
            .iter()
            .any(|a| a.target == "antigravity_plugin" && a.status == "would_install"));

        let actions = apply_agent_setup(AgentTarget::Antigravity, &home, &ws, false).unwrap();
        assert!(actions
            .iter()
            .any(|a| a.target == "antigravity_plugin" && a.status == "installed"));

        let ctx_hooks: Value =
            serde_json::from_str(&std::fs::read_to_string(&ctx_hooks_path).unwrap()).unwrap();
        let session_cmd = ctx_hooks["kite-ctx"]["SessionStart"][0]["command"]
            .as_str()
            .unwrap();
        assert!(session_cmd.contains("kite ctx session-start"));
        assert!(
            ctx_hooks["kite-ctx"].get("PreToolUse").is_none(),
            "stale duplicate PreToolUse must be stripped when kite-dispatch uses --with-ctx-rewrite: {ctx_hooks}"
        );

        let second = apply_agent_setup(AgentTarget::Antigravity, &home, &ws, false).unwrap();
        assert!(second
            .iter()
            .any(|a| a.target == "antigravity_plugin" && a.status == "already_installed"));
    }

    #[test]
    fn antigravity_standalone_fallback_installs_pretooluse_and_session_start() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();

        // 1. No kite-dispatch plugin present -> installs both SessionStart and PreToolUse
        let actions = apply_agent_setup(AgentTarget::Antigravity, &home, &ws, false).unwrap();
        assert!(actions
            .iter()
            .any(|a| a.target == "antigravity_plugin" && a.status == "installed"));

        let ctx_hooks_path = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-ctx")
            .join("hooks.json");
        let ctx_hooks: Value =
            serde_json::from_str(&std::fs::read_to_string(&ctx_hooks_path).unwrap()).unwrap();
        assert!(ctx_hooks["kite-ctx"]["SessionStart"][0]["command"]
            .as_str()
            .unwrap()
            .contains("kite ctx session-start"));
        assert!(ctx_hooks["kite-ctx"]["PreToolUse"][0]["hooks"][0]["command"]
            .as_str()
            .unwrap()
            .contains("kite ctx hook-rewrite --agent antigravity"));

        // 2. Legacy kite-dispatch hooks.json WITHOUT --with-ctx-rewrite still keeps PreToolUse
        let dispatch_plugin_dir = home
            .join(".gemini")
            .join("config")
            .join("plugins")
            .join("kite-dispatch");
        std::fs::create_dir_all(&dispatch_plugin_dir).unwrap();
        std::fs::write(
            dispatch_plugin_dir.join("hooks.json"),
            serde_json::to_string_pretty(&json!({
                "kite-dispatch": {
                    "PreToolUse": [
                        {
                            "matcher": "invoke_subagent|define_subagent|run_command",
                            "hooks": [
                                {
                                    "type": "command",
                                    "timeout": 5,
                                    "command": "kite dispatch hook-subagent --agent antigravity"
                                }
                            ]
                        }
                    ]
                }
            }))
            .unwrap(),
        )
        .unwrap();

        let legacy_actions =
            apply_agent_setup(AgentTarget::Antigravity, &home, &ws, false).unwrap();
        assert!(legacy_actions
            .iter()
            .any(|a| a.target == "antigravity_plugin" && a.status == "already_installed"));
        let legacy_ctx_hooks: Value =
            serde_json::from_str(&std::fs::read_to_string(&ctx_hooks_path).unwrap()).unwrap();
        assert!(
            legacy_ctx_hooks["kite-ctx"]["PreToolUse"][0]["hooks"][0]["command"]
                .as_str()
                .unwrap()
                .contains("kite ctx hook-rewrite --agent antigravity")
        );
    }
}
