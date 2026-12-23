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
- **Cache & session hygiene**: Read the `SessionStart` workspace snapshot before running `ls`/`git status`. Avoid mid-session model/Plan-Mode switching and solo progress-only turns. Wrap noisy single shell commands with `kite ctx exec -- <command>`, retrieve `<<ccr:HASH>>` blocks with `kite ctx retrieve <hash> [--search <term>] [--lines N-M]`, share handoffs via `kite ctx share put|get`, and audit with `kite ctx stats` / `kite ctx benchmark` / `kite ctx cache-report` / `kite ctx bench-replay` / `kite ctx doctor`.
- **Cross-session controls**: Inspect or adjust adaptive economy state with `kite ctx facts`, `kite ctx toolprune`, `kite ctx loopguard`, and `kite ctx storage <backup|repair|gc>`.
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
      "tool.execute.after": async (input: any, output: any) => {
        try {
          const payload = JSON.stringify({
            session_id: input?.sessionID ?? input?.sessionId ?? input?.session_id ?? "",
            tool_name: input?.tool ?? input?.name ?? "",
            tool_input: input?.args ?? {},
            tool_response: output?.output ?? output?.text ?? "",
            is_error: Boolean(output?.isError ?? output?.is_error),
          });
          const res = execFileSync(
            "kite",
            ["ctx", "hook-event", "--agent", "opencode", "--event", "PostToolUse"],
            {
              input: payload,
              encoding: "utf8",
              timeout: 4000,
              stdio: ["pipe", "pipe", "ignore"],
              windowsHide: true,
            }
          );
          const parsed = JSON.parse(res.trim() || "{}");
          const msg = parsed?.additionalContext ?? parsed?.systemMessage;
          if (typeof msg === "string" && msg.trim() && typeof output?.output === "string") {
            output.output = `${output.output}\n\n${msg}`;
          }
        } catch {
          // Fail-open passthrough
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
        || trimmed.starts_with("kite ") || trimmed.starts_with("kite.exe ")
        || trimmed.starts_with("kite-ctx ") || trimmed.starts_with("kite-ctx.exe ")
        || trimmed.contains("kite ctx ") || trimmed.contains("kite-ctx exec")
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

/// Detect catastrophic build-cache sabotage commands before execution so `PreToolUse`
/// can reject them immediately with an exact replacement hint instead of letting agents
/// burn 15-40 minutes on cold Rust rebuilds or cache-fingerprint thrashing.
pub fn detect_build_cache_violation(
    command: &str,
    env_has_shared_target: bool,
    is_worker_mode: bool,
) -> Option<(&'static str, String)> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    let lower = trimmed.to_ascii_lowercase();
    // Exempt pure non-cargo commands (commit messages, search tools, git inspection) when not
    // chained with another command, so mentioning `vcvars64.bat` or `cargo test --workspace`
    // inside `git commit -m "..."` or `rg "..."` never triggers a false-positive deny.
    let has_shell_chain = lower.contains("&&")
        || lower.contains("||")
        || lower.contains(';')
        || lower.contains('\n');
    if !has_shell_chain {
        let mut head_tokens = lower.split_whitespace();
        let first_tok = head_tokens.next().unwrap_or("");
        let first_base = first_tok
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(first_tok)
            .trim_end_matches(".exe");
        let second_tok = head_tokens.next().unwrap_or("");
        if matches!(first_base, "rg" | "grep" | "select-string" | "echo" | "write-output") {
            return None;
        }
        if first_base == "git"
            && matches!(
                second_tok,
                "commit" | "tag" | "log" | "grep" | "show" | "diff" | "status" | "branch"
            )
        {
            return None;
        }
        // Also handle `git -C <dir> commit ...`
        if first_base == "git"
            && second_tok == "-c"
            && head_tokens.nth(1).is_some_and(|sub| {
                matches!(
                    sub,
                    "commit" | "tag" | "log" | "grep" | "show" | "diff" | "status" | "branch"
                )
            })
        {
            return None;
        }
    }
    let invokes_cargo = lower.contains("cargo ")
        || lower.starts_with("cargo\t")
        || lower.ends_with(" cargo")
        || lower == "cargo";
    if !invokes_cargo {
        return None;
    }

    // 1. Wrapping cargo with vcvars64.bat / vcvarsall.bat mutates PATH/LIB/INCLUDE and
    // invalidates shared target cache fingerprints for ring/tauri/rusqlite across every call.
    if lower.contains("vcvars64.bat")
        || lower.contains("vcvarsall.bat")
        || lower.contains("vsdevcmd.bat")
    {
        return Some((
            "vcvars_cargo_poison",
            "Blocked by kite-ctx build-cache guard: do NOT wrap cargo with vcvars64.bat/vcvarsall.bat \
             (it mutates PATH/LIB/INCLUDE and forces full recompilation of ring/tauri/rusqlite on the shared cache). \
             Use the tracked `.cargo/config.toml` (`rust-lld`) and run cargo directly with `BypassSandbox: true`."
                .to_string(),
        ));
    }

    // 2. Overriding CARGO_TARGET_DIR or passing --target-dir creates a cold 500-crate rebuild
    // (15-40 min at CARGO_BUILD_JOBS=2) and leaks multi-GB directories inside worktrees/scratch.
    let sets_target_env = lower.contains("cargo_target_dir=")
        || lower.contains("cargo_target_dir =")
        || lower.contains("env:cargo_target_dir");
    let passes_target_flag = lower.contains("--target-dir ") || lower.contains("--target-dir=");
    if (sets_target_env || passes_target_flag)
        && (env_has_shared_target
            || lower.contains("scratch")
            || lower.contains("worktrees")
            || lower.contains("$pwd")
            || lower.contains("src-tauri/target")
            || lower.contains("src-tauri\\target"))
    {
        return Some((
            "cargo_target_dir_override",
            "Blocked by kite-ctx build-cache guard: do NOT override `CARGO_TARGET_DIR` or pass `--target-dir` \
             (triggers 15-40 min cold Rust rebuilds and disk bloat). Reuse the inherited warm shared \
             `CARGO_TARGET_DIR` and run with `BypassSandbox: true` if sandbox access was denied."
                .to_string(),
        ));
    }

    // 3. `--no-default-features` on kite-code splits the Cargo feature hash unnecessarily.
    if lower.contains("--no-default-features")
        && (lower.contains("kite-code") || lower.contains("src-tauri/cargo.toml") || lower.contains("src-tauri\\cargo.toml"))
    {
        return Some((
            "no_default_features_kite_code",
            "Blocked by kite-ctx build-cache guard: do NOT pass `--no-default-features` on `kite-code` \
             (default features are already `[]` so dev/test/E2E share one warm cache; release builds pass `--features custom-protocol`)."
                .to_string(),
        ));
    }

    // 4. Inside subagent/thread runs, forbid unfiltered `cargo test` or `--workspace` on kite-code.
    if is_worker_mode && lower.contains("cargo test") {
        let targets_workspace = lower.contains("--workspace") || lower.contains("--all-targets");
        let targets_crate = lower.contains(" -p ")
            || lower.contains(" --package ")
            || lower.contains(" --package=");
        let targets_bin = lower.contains(" --bin ") || lower.contains(" --bin=");
        let targets_kite_repo = lower.contains("src-tauri/cargo.toml")
            || lower.contains("src-tauri\\cargo.toml")
            || lower.contains("kite-code");
        if targets_workspace && targets_kite_repo {
            return Some((
                "monolith_workspace_cargo_test",
                "Blocked by kite-ctx build-cache guard: do NOT run `cargo test --workspace` inside agent/worker runs. \
                 Use `cargo check --manifest-path src-tauri/Cargo.toml --bins`, `cargo test --manifest-path src-tauri/Cargo.toml -p <crate>`, \
                 or batched `--bin kite-code -- --test-threads=1 <mod1>:: <mod2>::`."
                    .to_string(),
            ));
        }
        if targets_kite_repo && !targets_crate && !targets_bin {
            return Some((
                "monolith_unfiltered_cargo_test",
                "Blocked by kite-ctx build-cache guard: do NOT run unfiltered `cargo test` on the `kite-code` monolith. \
                 Target `-p <crate>` for workspace crates or `--bin kite-code -- --test-threads=1 <module>::` for touched monolith modules."
                    .to_string(),
            ));
        }
    }

    None
}

fn check_runtime_build_cache_violation(command: &str) -> Option<(&'static str, String)> {
    if std::env::var("KITE_CTX_ALLOW_TARGET_OVERRIDE").ok().as_deref() == Some("1") {
        return None;
    }
    let has_shared_target = std::env::var("CARGO_TARGET_DIR")
        .ok()
        .is_some_and(|v| !v.trim().is_empty());
    let is_worker = std::env::var("KITE_THREAD_MODE").ok().as_deref() == Some("1")
        || std::env::var("KITE_IS_SUBAGENT").ok().as_deref() == Some("1")
        || std::env::var("KITE_SUBAGENT_ROLE")
            .ok()
            .is_some_and(|v| !v.trim().is_empty())
        || std::env::var("KITE_SWARM_MEMBER")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
    detect_build_cache_violation(command, has_shared_target, is_worker)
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
    let (cmd_key, cmd_val) = if let Some(c) = args.get("CommandLine").and_then(Value::as_str) {
        ("CommandLine", c)
    } else if let Some(c) = args.get("command").and_then(Value::as_str) {
        ("command", c)
    } else {
        return Some(r#"{"decision":"allow"}"#.to_string());
    };

    // Enforce build-cache sabotage guard BEFORE the Windows-sandbox early return so
    // sandboxed agents attempting `vcvars64.bat` or `CARGO_TARGET_DIR` overrides are caught immediately.
    if let Some((_code, reason)) = check_runtime_build_cache_violation(cmd_val) {
        return Some(
            json!({
                "decision": "deny",
                "reason": reason
            })
            .to_string(),
        );
    }

    // On Windows, Antigravity's default sandbox cannot access `%APPDATA%\Kite Code\bin\kite.exe`,
    // so rewriting sandboxed `run_command` calls to `kite ctx exec` breaks execution.
    if is_windows
        && name == "run_command"
        && args.get("BypassSandbox").and_then(Value::as_bool) != Some(true)
    {
        return Some(r#"{"decision":"allow"}"#.to_string());
    }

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
    if let Some((_code, reason)) = check_runtime_build_cache_violation(cmd) {
        return Some(
            json!({
                "decision": "deny",
                "reason": reason
            })
            .to_string(),
        );
    }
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
    if let Some((_code, reason)) = check_runtime_build_cache_violation(cmd) {
        return Some(
            json!({
                "continue": false,
                "permission": "deny",
                "user_message": reason,
                "agent_message": reason
            })
            .to_string(),
        );
    }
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
    if let Some((_code, reason)) = check_runtime_build_cache_violation(cmd) {
        return Some(
            json!({
                "permissionDecision": "deny",
                "permissionDecisionReason": reason
            })
            .to_string(),
        );
    }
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
    if let Some((_code, reason)) = check_runtime_build_cache_violation(cmd) {
        return Some(
            json!({
                "hookSpecificOutput": {
                    "hookEventName": "PreToolUse",
                    "permissionDecision": "deny",
                    "permissionDecisionReason": reason
                }
            })
            .to_string(),
        );
    }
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

/// Fail-open runtime hook-event evaluator for `kite ctx hook-event --agent <target> --event <name>`.
///
/// Always returns valid JSON (defaulting to `"{}"` on any parse/DB/IO error or disabled config)
/// and never panics. `PreToolUse` preserves existing command-rewrite behavior and never returns `{}`.
pub fn evaluate_hook_event_json(
    agent: &str,
    event: &str,
    stdin_json: &str,
    store: &crate::store::ContextStore,
) -> String {
    evaluate_hook_event_inner(agent, event, stdin_json, store).unwrap_or_else(|| "{}".to_string())
}

fn evaluate_hook_event_inner(
    agent: &str,
    event: &str,
    stdin_json: &str,
    store: &crate::store::ContextStore,
) -> Option<String> {
    let target = AgentTarget::parse(agent).ok()?;
    let trimmed = stdin_json.trim_start_matches('\u{feff}').trim();
    if event.eq_ignore_ascii_case("pretooluse") || event.eq_ignore_ascii_case("pre_tool_use") {
        return evaluate_hook_input(Some(target), trimmed, None);
    }

    let val: Value = if trimmed.is_empty() {
        json!({})
    } else {
        serde_json::from_str(trimmed).ok()?
    };

    if extract_hook_is_subagent(&val) {
        return Some("{}".to_string());
    }

    let host_str = match target {
        AgentTarget::Antigravity => "antigravity",
        AgentTarget::Claude => "claude",
        AgentTarget::Codex => "codex",
        AgentTarget::Copilot => "copilot",
        AgentTarget::Cursor => "cursor",
        AgentTarget::OpenCode => "opencode",
        AgentTarget::Grok => "grok",
        AgentTarget::Gemini => "gemini",
        _ => return Some("{}".to_string()),
    };

    let cwd = extract_hook_cwd(&val);
    let event_norm = event.trim().to_ascii_lowercase();

    if matches!(event_norm.as_str(), "precompact" | "pre_compact") {
        if let Some(sid) = extract_hook_session_id(&val) {
            touch_pre_compact_memory_checkpoint(store, &sid, host_str, &cwd, &val);
        }
        return Some(format_pre_compact_hook_output(target, PRE_COMPACT_REMINDER));
    }

    let repo_key = crate::economy_config::derive_canonical_repo_key(&cwd);
    let cfg = crate::economy_config::EconomyConfigStore::new(store.clone())
        .resolve(Some(&repo_key), None)
        .ok()?;
    if !cfg.enabled {
        return Some("{}".to_string());
    }

    let session_id = extract_hook_session_id(&val)?;

    if matches!(event_norm.as_str(), "sessionend" | "session_end") {
        end_tracked_memory_session(store, &session_id);
        if cfg.env_facts != crate::economy_config::EnvFactsMode::Off {
            if let Some(tp) = extract_hook_transcript_path(&val) {
                let _ = crate::env_facts::spawn_detached_fold(
                    store,
                    &session_id,
                    host_str,
                    &cwd,
                    Path::new(&tp),
                );
            }
        }
        return Some("{}".to_string());
    }

    if event_norm == "stop" {
        end_tracked_memory_session(store, &session_id);
    }

    if cfg.loop_guard == crate::economy_config::LoopGuardMode::Off {
        return Some("{}".to_string());
    }

    let lg_store = crate::loop_guard::LoopGuardStore::new(store.clone());

    if target == AgentTarget::Antigravity {
        return evaluate_antigravity_hook_event(
            &event_norm,
            &val,
            &session_id,
            &repo_key,
            &cfg,
            &lg_store,
        );
    }

    match event_norm.as_str() {
        "userpromptsubmit" | "user_prompt_submit" => {
            let mut guard = lg_store
                .load_turn(&session_id)
                .ok()
                .flatten()
                .unwrap_or_else(|| {
                    crate::loop_guard::TurnGuard::new(&session_id, host_str, &repo_key)
                });
            let next_key = format!("{host_str}-{}", guard.turn_seq + 1);
            guard.reset_for_new_turn(next_key);
            guard.repo_key = repo_key;
            let _ = lg_store.save_turn(&guard);
            Some("{}".to_string())
        }
        "posttooluse"
        | "post_tool_use"
        | "posttoolusefailure"
        | "post_tool_use_failure"
        | "tool.execute.after" => {
            let is_failure_event = matches!(
                event_norm.as_str(),
                "posttoolusefailure" | "post_tool_use_failure"
            );
            let call = build_normalized_call_from_hook(&val, is_failure_event);
            let failed_override = if is_failure_event { Some(true) } else { None };
            let mut guard = lg_store
                .load_turn(&session_id)
                .ok()
                .flatten()
                .unwrap_or_else(|| {
                    crate::loop_guard::TurnGuard::new(&session_id, host_str, &repo_key)
                });
            guard.repo_key = repo_key;
            let decision = lg_store
                .fold_and_persist(&mut guard, &call, failed_override, &cfg, None)
                .ok()
                .flatten();
            let ev_name = if is_failure_event { "PostToolUseFailure" } else { "PostToolUse" };
            let kind_str = match call.canonical_kind { crate::trace::CanonicalToolKind::Edit => "edit", crate::trace::CanonicalToolKind::Write => "write", _ => "other" };
            let shadow_diag = crate::daemon::speculative_ext::post_tool_shadow_bridge(&cwd, kind_str, &call.file_paths);
            if let Some(dec) = decision {
                let mut msg = match dec {
                    crate::loop_guard::LoopDecision::Nudge { text, .. } => text,
                    crate::loop_guard::LoopDecision::Abort { notice, .. } => notice,
                };
                if let Some(d) = shadow_diag { msg.push('\n'); msg.push_str(&d); }
                return Some(format_loop_guard_hook_output(target, ev_name, &msg));
            }
            if let Some(diag_msg) = shadow_diag {
                return Some(format_loop_guard_hook_output(target, ev_name, &diag_msg));
            }
            Some("{}".to_string())
        }
        "stop" => {
            if let Ok(Some(guard)) = lg_store.load_turn(&session_id) {
                let stopped_normally = !val
                    .get("stop_hook_active")
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                let _ = lg_store.finish_turn(&guard, &cfg, stopped_normally, false);
            }
            Some("{}".to_string())
        }
        _ => Some("{}".to_string()),
    }
}

fn evaluate_antigravity_hook_event(
    event_norm: &str,
    val: &Value,
    session_id: &str,
    repo_key: &str,
    cfg: &crate::economy_config::EconomyConfig,
    lg_store: &crate::loop_guard::LoopGuardStore,
) -> Option<String> {
    match event_norm {
        "preinvocation" | "pre_invocation" => {
            let mut guard = lg_store
                .load_turn(session_id)
                .ok()
                .flatten()
                .unwrap_or_else(|| {
                    crate::loop_guard::TurnGuard::new(session_id, "antigravity", repo_key)
                });
            guard.repo_key = repo_key.to_string();

            let inv_num = val
                .get("invocationNum")
                .or_else(|| val.get("invocation_num"))
                .and_then(Value::as_u64);
            if inv_num == Some(0) {
                let next_key = format!("agy-{}", guard.turn_seq + 1);
                guard.reset_for_new_turn(next_key);
            }

            let mut final_decision: Option<crate::loop_guard::LoopDecision> = None;
            if let Some(tp) = extract_hook_transcript_path(val) {
                let path = Path::new(&tp);
                if path.is_file() {
                    if let Ok(delta) = crate::trace::antigravity::read_incremental(
                        path,
                        guard.cursor_offset,
                        guard.cursor_step_index,
                        false,
                    ) {
                        guard.cursor_offset = delta.next_offset;
                        guard.cursor_step_index = delta.last_step_index;
                        for call in &delta.items {
                            if let Ok(Some(dec)) =
                                lg_store.fold_and_persist(&mut guard, call, None, cfg, None)
                            {
                                final_decision = Some(dec);
                            }
                        }
                    }
                }
            }
            let _ = lg_store.save_turn(&guard);

            if let Some(dec) = final_decision {
                let msg = match dec {
                    crate::loop_guard::LoopDecision::Nudge { text, .. } => text,
                    crate::loop_guard::LoopDecision::Abort { notice, .. } => notice,
                };
                return Some(
                    json!({
                        "injectSteps": [{ "ephemeralMessage": msg }]
                    })
                    .to_string(),
                );
            }
            Some("{}".to_string())
        }
        "stop" => {
            if let Ok(Some(mut guard)) = lg_store.load_turn(session_id) {
                if let Some(tp) = extract_hook_transcript_path(val) {
                    let path = Path::new(&tp);
                    if path.is_file() {
                        if let Ok(delta) = crate::trace::antigravity::read_incremental(
                            path,
                            guard.cursor_offset,
                            guard.cursor_step_index,
                            true,
                        ) {
                            guard.cursor_offset = delta.next_offset;
                            guard.cursor_step_index = delta.last_step_index;
                            for call in &delta.items {
                                let _ = lg_store.fold_and_persist(&mut guard, call, None, cfg, None);
                            }
                        }
                    }
                }
                let termination_reason = val
                    .get("terminationReason")
                    .or_else(|| val.get("termination_reason"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let stopped_normally = termination_reason == "NO_TOOL_CALL";
                let _ = lg_store.finish_turn(&guard, cfg, stopped_normally, false);
                let _ = lg_store.save_turn(&guard);
            }
            Some("{}".to_string())
        }
        _ => Some("{}".to_string()),
    }
}

fn extract_hook_is_subagent(val: &Value) -> bool {
    if val
        .get("is_subagent")
        .or_else(|| val.get("isSubagent"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        return true;
    }
    if val
        .get("agent_id")
        .or_else(|| val.get("parent_session_id"))
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
    {
        return true;
    }
    std::env::var("KITE_IS_SUBAGENT").ok().as_deref() == Some("1")
}

fn extract_hook_session_id(val: &Value) -> Option<String> {
    for key in [
        "session_id",
        "sessionId",
        "sessionID",
        "conversation_id",
        "conversationId",
        "trajectory_id",
        "trajectoryId",
        "thread_id",
        "threadId",
    ] {
        if let Some(s) = val.get(key).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn extract_hook_cwd(val: &Value) -> PathBuf {
    for ptr in ["/cwd", "/workspace", "/context/cwd"] {
        if let Some(s) = val.pointer(ptr).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed);
            }
        }
    }
    if let Some(s) = val
        .get("workspace_roots")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
    {
        let trimmed = s.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn extract_hook_transcript_path(val: &Value) -> Option<String> {
    for ptr in [
        "/transcript_path",
        "/transcriptPath",
        "/agentData/transcriptPath",
        "/agent_data/transcript_path",
    ] {
        if let Some(s) = val.pointer(ptr).and_then(Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_string());
            }
        }
    }
    None
}

fn build_normalized_call_from_hook(
    val: &Value,
    is_failure_event: bool,
) -> crate::trace::NormalizedToolCall {
    let name = val
        .get("tool_name")
        .or_else(|| val.get("toolName"))
        .or_else(|| val.get("tool"))
        .and_then(Value::as_str)
        .unwrap_or("unknown")
        .to_string();
    let canonical_kind = crate::trace::canonicalize_tool_name(&name);

    let input_val = val
        .get("tool_input")
        .or_else(|| val.get("toolArgs"))
        .or_else(|| val.get("args"))
        .cloned()
        .unwrap_or(Value::Null);
    let parsed_input = match input_val {
        Value::String(ref s) => serde_json::from_str::<Value>(s).unwrap_or(input_val),
        other => other,
    };

    let command = parsed_input
        .get("command")
        .or_else(|| parsed_input.get("CommandLine"))
        .or_else(|| parsed_input.get("cmd"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let mut file_paths = Vec::new();
    for key in [
        "file_path",
        "filePath",
        "path",
        "TargetFile",
        "target_file",
    ] {
        if let Some(p) = parsed_input.get(key).and_then(Value::as_str) {
            let t = p.trim();
            if !t.is_empty() && !file_paths.iter().any(|existing| existing == t) {
                file_paths.push(t.to_string());
            }
        }
    }

    let output_text = val
        .get("tool_response")
        .or_else(|| val.get("toolOutput"))
        .or_else(|| val.get("output"))
        .or_else(|| val.get("error"))
        .and_then(|v| {
            v.as_str()
                .map(str::to_string)
                .or_else(|| serde_json::to_string(v).ok())
        });

    let exit_code = val
        .get("exit_code")
        .or_else(|| val.get("exitCode"))
        .and_then(Value::as_i64)
        .map(|c| c as i32);

    let is_error = is_failure_event
        || val
            .get("is_error")
            .or_else(|| val.get("isError"))
            .and_then(Value::as_bool)
            .unwrap_or(false)
        || exit_code.is_some_and(|c| c != 0);

    let args_summary = command
        .clone()
        .or_else(|| file_paths.first().cloned())
        .unwrap_or_default();

    crate::trace::NormalizedToolCall {
        name,
        canonical_kind,
        args_summary,
        command,
        file_paths,
        output_text,
        exit_code,
        is_error,
        cwd: val
            .get("cwd")
            .and_then(Value::as_str)
            .map(str::to_string),
    }
}

const PRE_COMPACT_REMINDER: &str = "Context compaction detected: verify pending decisions are saved via mem_save and call mem_context after compacting.";

fn touch_pre_compact_memory_checkpoint(
    store: &crate::store::ContextStore,
    session_id: &str,
    host_str: &str,
    cwd: &Path,
    payload: &Value,
) {
    use rusqlite::{params, OptionalExtension};

    let sid = session_id.trim();
    if sid.is_empty() {
        return;
    }
    let project_key = crate::project_memory::derive_project_key(cwd);
    if project_key.trim().is_empty() {
        return;
    }

    let mem_store = crate::store_split::resolve_memory_store_for_ctx(store);
    let existing: Option<(String, String, String)> = mem_store
        .with_conn(|conn| {
            conn.query_row(
                "SELECT status, title, summary FROM pm_sessions WHERE session_id = ?1",
                params![sid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .map_err(Into::into)
        })
        .ok()
        .flatten();
    let payload_summary = payload
        .get("summary")
        .or_else(|| payload.get("compact_summary"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let pm = crate::project_memory::ProjectMemoryStore::new(mem_store);
    match existing {
        Some((status, _, _)) if status.eq_ignore_ascii_case("finalized") => {
            // Never overwrite an already-finalized session checkpoint.
        }
        Some((_, existing_title, existing_summary)) => {
            let title = if existing_title.trim().is_empty() {
                "Pre-compaction checkpoint"
            } else {
                existing_title.trim()
            };
            if let Some(sum) = payload_summary {
                let _ = pm.save_session_summary(sid, &project_key, Some(host_str), title, sum);
            } else if existing_summary.trim().is_empty() {
                let _ = pm.save_session_summary(
                    sid,
                    &project_key,
                    Some(host_str),
                    title,
                    "Active checkpoint prior to context compaction.",
                );
            } else {
                let _ = pm.session_start(sid, &project_key, Some(host_str), Some(title));
            }
        }
        None => {
            let title = "Pre-compaction checkpoint";
            let _ = pm.session_start(sid, &project_key, Some(host_str), Some(title));
            let sum = payload_summary.unwrap_or("Active checkpoint prior to context compaction.");
            let _ = pm.save_session_summary(sid, &project_key, Some(host_str), title, sum);
        }
    }
}

fn end_tracked_memory_session(store: &crate::store::ContextStore, session_id: &str) {
    use rusqlite::{params, OptionalExtension};

    let sid = session_id.trim();
    if sid.is_empty() {
        return;
    }
    let mem_store = crate::store_split::resolve_memory_store_for_ctx(store);
    let should_end = mem_store
        .with_conn(|conn| {
            let status: Option<String> = conn
                .query_row("SELECT status FROM pm_sessions WHERE session_id = ?1", params![sid], |r| r.get(0))
                .optional()?;
            Ok(matches!(status.as_deref(), Some(s) if s != "finalized" && s != "ended"))
        })
        .unwrap_or(false);
    if should_end {
        let pm = crate::project_memory::ProjectMemoryStore::new(mem_store);
        let _ = pm.session_end(sid, None);
    }
}

fn format_pre_compact_hook_output(target: AgentTarget, msg: &str) -> String {
    match target {
        AgentTarget::Claude | AgentTarget::Grok => json!({
            "hookSpecificOutput": {
                "hookEventName": "PreCompact",
                "additionalContext": msg,
            },
            "systemMessage": msg,
        })
        .to_string(),
        AgentTarget::Antigravity => json!({
            "injectSteps": [{ "ephemeralMessage": msg }]
        })
        .to_string(),
        AgentTarget::Cursor => json!({
            "additional_context": msg,
        })
        .to_string(),
        AgentTarget::Copilot
        | AgentTarget::Codex
        | AgentTarget::OpenCode
        | AgentTarget::Gemini => json!({
            "additionalContext": msg,
        })
        .to_string(),
        _ => "{}".to_string(),
    }
}

fn format_loop_guard_hook_output(
    target: AgentTarget,
    hook_event_name: &str,
    msg: &str,
) -> String {
    match target {
        AgentTarget::Claude | AgentTarget::Grok => json!({
            "hookSpecificOutput": {
                "hookEventName": hook_event_name,
                "additionalContext": msg,
            },
            "systemMessage": msg,
        })
        .to_string(),
        AgentTarget::Cursor => json!({
            "additional_context": msg,
        })
        .to_string(),
        AgentTarget::Copilot | AgentTarget::Codex | AgentTarget::OpenCode => json!({
            "additionalContext": msg,
        })
        .to_string(),
        _ => "{}".to_string(),
    }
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

fn merge_hook_actions(
    target_label: &str,
    path: &Path,
    actions: &[HookInstallAction],
) -> HookInstallAction {
    let status = if actions.iter().any(|a| a.status == "installed") {
        "installed"
    } else if actions.iter().any(|a| a.status == "would_install") {
        "would_install"
    } else {
        "already_installed"
    };
    HookInstallAction {
        target: target_label.to_string(),
        path: path.to_string_lossy().into_owned(),
        status: status.to_string(),
    }
}

fn install_claude_hook(settings_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = if cfg!(windows) {
        "kite ctx hook-rewrite --agent claude".to_string()
    } else {
        format_fail_open_hook_command("kite ctx hook-rewrite --agent claude", None)
    };
    let mut actions = vec![upsert_nested_hook_entry(
        "claude",
        settings_path,
        "PreToolUse",
        "Bash|PowerShell",
        &hook_cmd,
        Some(5),
        check_only,
    )?];
    for (event_name, timeout) in [
        ("UserPromptSubmit", Some(5)),
        ("PostToolUse", Some(5)),
        ("PostToolUseFailure", Some(5)),
        ("Stop", Some(5)),
        ("SessionEnd", Some(5)),
    ] {
        let raw_cmd = format!("kite ctx hook-event --agent claude --event {event_name}");
        let cmd = format_fail_open_hook_command(&raw_cmd, Some("{}"));
        actions.push(upsert_nested_hook_entry(
            "claude",
            settings_path,
            event_name,
            "*",
            &cmd,
            timeout,
            check_only,
        )?);
    }
    Ok(merge_hook_actions("claude", settings_path, &actions))
}

fn install_codex_hook(hooks_path: &Path, check_only: bool) -> Result<HookInstallAction> {
    let hook_cmd = if cfg!(windows) {
        "kite ctx hook-rewrite --agent codex".to_string()
    } else {
        format_fail_open_hook_command("kite ctx hook-rewrite --agent codex", None)
    };
    let mut actions = vec![upsert_nested_hook_entry(
        "codex_hook",
        hooks_path,
        "PreToolUse",
        "Bash",
        &hook_cmd,
        None,
        check_only,
    )?];
    for event_name in ["UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"] {
        let raw_cmd = format!("kite ctx hook-event --agent codex --event {event_name}");
        let cmd = format_fail_open_hook_command(&raw_cmd, Some("{}"));
        actions.push(upsert_nested_hook_entry(
            "codex_hook",
            hooks_path,
            event_name,
            "*",
            &cmd,
            Some(5),
            check_only,
        )?);
    }
    Ok(merge_hook_actions("codex_hook", hooks_path, &actions))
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

    // Remove older `kite ctx hook-rewrite` or `kite ctx hook-event` entries in this event array so we upgrade cleanly without duplicates.
    let needle = if hook_cmd.contains("kite ctx hook-event") {
        "kite ctx hook-event"
    } else {
        "kite ctx hook-rewrite"
    };
    event_arr.retain(|item| {
        !item
            .get("hooks")
            .and_then(Value::as_array)
            .map(|inner| {
                inner.iter().any(|entry| {
                    entry
                        .get("command")
                        .and_then(Value::as_str)
                        .is_some_and(|c| c.contains(needle))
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
    let post_cmd = format_fail_open_hook_command(
        "kite ctx hook-event --agent cursor --event PostToolUse",
        Some("{}"),
    );
    let stop_cmd =
        format_fail_open_hook_command("kite ctx hook-event --agent cursor --event Stop", Some("{}"));
    let session_end_cmd = format_fail_open_hook_command(
        "kite ctx hook-event --agent cursor --event SessionEnd",
        Some("{}"),
    );
    let has_entry = |event_key: &str, expected_cmd: &str| -> bool {
        root.get("hooks")
            .and_then(|h| h.get(event_key))
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter().any(|entry| {
                    entry.get("command").and_then(Value::as_str) == Some(expected_cmd)
                })
            })
            .unwrap_or(false)
    };
    let already_present = has_entry("preToolUse", &hook_cmd)
        && has_entry("postToolUse", &post_cmd)
        && has_entry("stop", &stop_cmd)
        && has_entry("sessionEnd", &session_end_cmd);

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

    for (event_key, cmd) in [
        ("postToolUse", post_cmd),
        ("stop", stop_cmd),
        ("sessionEnd", session_end_cmd),
    ] {
        let arr = hooks
            .entry(event_key)
            .or_insert_with(|| json!([]))
            .as_array_mut()
            .ok_or_else(|| {
                CtxError::InvalidInput(format!("cursor {event_key} is not an array"))
            })?;
        arr.retain(|entry| {
            !entry
                .get("command")
                .and_then(Value::as_str)
                .is_some_and(|c| c.contains("kite ctx hook-event"))
        });
        arr.push(json!({
            "matcher": "*",
            "command": cmd
        }));
    }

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

    if plugin_dir.parent().is_some_and(|p| p.join("kite-harness").join("hooks.json").is_file()) {
        return Ok(HookInstallAction { target: "antigravity_plugin".into(), path: hooks_json_path.to_string_lossy().into_owned(), status: "skipped_managed_by_harness".into() });
    }

    let plugin_json = serde_json::to_string_pretty(&json!({
        "name": "kite-ctx",
        "version": "0.1.0",
        "description": "Kite Context Engine mandatory command optimization hook and rules for Antigravity"
    }))?;
    let hook_cmd = format_fail_open_hook_command("kite ctx hook-rewrite --agent antigravity", Some(r#"{"decision":"allow"}"#));
    let session_start_cmd = format_fail_open_hook_command("kite ctx session-start", Some("{}"));
    let pre_invocation_cmd = format_fail_open_hook_command("kite ctx hook-event --agent antigravity --event PreInvocation", Some("{}"));
    let stop_cmd = format_fail_open_hook_command("kite ctx hook-event --agent antigravity --event Stop", Some("{}"));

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
            kite_ctx_obj.insert(
                "PreInvocation".to_string(),
                json!([
                    {
                        "type": "command",
                        "timeout": 5,
                        "command": pre_invocation_cmd
                    }
                ]),
            );
            kite_ctx_obj.insert(
                "Stop".to_string(),
                json!([
                    {
                        "type": "command",
                        "timeout": 5,
                        "command": stop_cmd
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
    let prompt_cmd = format_fail_open_hook_command(
        "kite ctx hook-event --agent copilot --event UserPromptSubmit",
        Some("{}"),
    );
    let post_cmd = format_fail_open_hook_command(
        "kite ctx hook-event --agent copilot --event PostToolUse",
        Some("{}"),
    );
    let session_end_cmd = format_fail_open_hook_command(
        "kite ctx hook-event --agent copilot --event SessionEnd",
        Some("{}"),
    );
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
            ],
            "UserPromptSubmit": [
                {
                    "type": "command",
                    "command": prompt_cmd,
                    "cwd": ".",
                    "timeout": 5
                }
            ],
            "PostToolUse": [
                {
                    "type": "command",
                    "command": post_cmd,
                    "cwd": ".",
                    "timeout": 5
                }
            ],
            "SessionEnd": [
                {
                    "type": "command",
                    "command": session_end_cmd,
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

    #[test]
    fn evaluate_hook_event_antigravity_preinvocation_and_stop_cursor_and_ephemeral_message() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let repo_key = crate::economy_config::derive_canonical_repo_key(&ws);
        let cfg_store = crate::economy_config::EconomyConfigStore::new(store.clone());
        cfg_store
            .set_key(
                &crate::economy_config::ConfigScope::Repo(repo_key.clone()),
                "loop_guard_level",
                "aggressive",
            )
            .unwrap();

        let transcript = tmp.path().join("transcript_full.jsonl");
        let mut lines = Vec::new();
        let mut step = 1_i64;
        for _ in 0..8 {
            lines.push(
                json!({
                    "stepIndex": step,
                    "type": "PLANNER_RESPONSE",
                    "tool_calls": [{ "name": "edit_file", "arguments": { "TargetFile": "src/lib.rs" } }]
                })
                .to_string(),
            );
            step += 1;
            lines.push(
                json!({
                    "stepIndex": step,
                    "type": "MODEL",
                    "output": "updated"
                })
                .to_string(),
            );
            step += 1;
            lines.push(
                json!({
                    "stepIndex": step,
                    "type": "PLANNER_RESPONSE",
                    "tool_calls": [{ "name": "run_command", "arguments": { "CommandLine": "cargo test -p kite-ctx" } }]
                })
                .to_string(),
            );
            step += 1;
            lines.push(
                json!({
                    "stepIndex": step,
                    "type": "MODEL",
                    "output": "error[E0308]: mismatched types\nCommand exited with code 101"
                })
                .to_string(),
            );
            step += 1;
        }
        std::fs::write(&transcript, format!("{}\n", lines.join("\n"))).unwrap();

        let pre_payload = json!({
            "session_id": "agy-sess-1",
            "cwd": ws.to_string_lossy(),
            "invocationNum": 0,
            "transcript_path": transcript.to_string_lossy(),
        })
        .to_string();
        let out_raw = evaluate_hook_event_json("agy", "PreInvocation", &pre_payload, &store);
        let out: Value = serde_json::from_str(&out_raw).unwrap();
        let msg = out["injectSteps"][0]["ephemeralMessage"]
            .as_str()
            .expect("expected ephemeralMessage on spiral");
        assert!(!msg.is_empty());

        let lg = crate::loop_guard::LoopGuardStore::new(store.clone());
        let saved = lg.load_turn("agy-sess-1").unwrap().unwrap();
        assert!(saved.cursor_offset > 0);
        assert!(saved.cursor_step_index >= 32);
        assert_eq!(saved.turn_seq, 1);

        // Second invocation with no new transcript lines must not replay old calls.
        let second_payload = json!({
            "session_id": "agy-sess-1",
            "cwd": ws.to_string_lossy(),
            "invocationNum": 1,
            "transcript_path": transcript.to_string_lossy(),
        })
        .to_string();
        let second_out = evaluate_hook_event_json("agy", "PreInvocation", &second_payload, &store);
        assert_eq!(second_out, "{}");

        // Clean turn + Stop with NO_TOOL_CALL feeds repo_envelopes.
        let clean_payload = json!({
            "session_id": "agy-sess-clean",
            "cwd": ws.to_string_lossy(),
            "invocationNum": 0,
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("agy", "PreInvocation", &clean_payload, &store),
            "{}"
        );
        let mut clean_guard = lg.load_turn("agy-sess-clean").unwrap().unwrap();
        clean_guard.cum_turns = 3;
        lg.save_turn(&clean_guard).unwrap();

        let stop_payload = json!({
            "session_id": "agy-sess-clean",
            "cwd": ws.to_string_lossy(),
            "terminationReason": "NO_TOOL_CALL",
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("agy", "Stop", &stop_payload, &store),
            "{}"
        );
        let env = crate::loop_guard::load_envelope(&store, &repo_key, "antigravity")
            .unwrap()
            .expect("envelope row should be recorded on NO_TOOL_CALL");
        assert_eq!(env.resolved_turns, vec![3]);
    }

    #[test]
    fn evaluate_hook_event_claude_post_tool_use_failure_matching_hook_event_name() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let repo_key = crate::economy_config::derive_canonical_repo_key(&ws);
        let cfg_store = crate::economy_config::EconomyConfigStore::new(store.clone());
        cfg_store
            .set_key(
                &crate::economy_config::ConfigScope::Repo(repo_key),
                "loop_guard_level",
                "aggressive",
            )
            .unwrap();

        for _ in 0..5 {
            let edit_in = json!({
                "session_id": "claude-sess-1",
                "cwd": ws.to_string_lossy(),
                "tool_name": "Edit",
                "tool_input": { "file_path": "src/main.rs" },
                "tool_response": "ok"
            })
            .to_string();
            assert_eq!(
                evaluate_hook_event_json("claude", "PostToolUse", &edit_in, &store),
                "{}"
            );
        }

        let mut last_out = String::new();
        for _ in 0..4 {
            let fail_in = json!({
                "session_id": "claude-sess-1",
                "cwd": ws.to_string_lossy(),
                "tool_name": "Bash",
                "tool_input": { "command": "cargo test -p kite-ctx" },
                "tool_response": "error[E0425]: cannot find value `x`",
                "exit_code": 101
            })
            .to_string();
            last_out = evaluate_hook_event_json("claude", "PostToolUseFailure", &fail_in, &store);
            if last_out != "{}" {
                break;
            }
        }

        let parsed: Value = serde_json::from_str(&last_out).unwrap();
        assert_eq!(
            parsed["hookSpecificOutput"]["hookEventName"],
            "PostToolUseFailure"
        );
        assert!(parsed["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));
        assert!(parsed["systemMessage"]
            .as_str()
            .is_some_and(|s| !s.is_empty()));
    }

    #[test]
    fn evaluate_hook_event_copilot_and_cursor_response_shapes() {
        let copilot = format_loop_guard_hook_output(
            AgentTarget::Copilot,
            "PostToolUse",
            "Try another approach.",
        );
        let cop_val: Value = serde_json::from_str(&copilot).unwrap();
        assert_eq!(cop_val["additionalContext"], "Try another approach.");

        let cursor = format_loop_guard_hook_output(
            AgentTarget::Cursor,
            "PostToolUse",
            "Try another approach.",
        );
        let cur_val: Value = serde_json::from_str(&cursor).unwrap();
        assert_eq!(cur_val["additional_context"], "Try another approach.");
    }

    #[test]
    fn evaluate_hook_event_fail_open_on_invalid_json_and_skips_subagents_and_shadow() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = crate::store::ContextStore::open_in_memory().unwrap();

        // Invalid JSON fails open cleanly.
        assert_eq!(
            evaluate_hook_event_json("claude", "PostToolUse", "{not-json", &store),
            "{}"
        );
        assert_eq!(
            evaluate_hook_event_json("unknown-agent", "Stop", "{}", &store),
            "{}"
        );

        // PreToolUse never returns `{}`.
        let pre = evaluate_hook_event_json(
            "agy",
            "PreToolUse",
            r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"echo hi"}}}"#,
            &store,
        );
        assert_ne!(pre, "{}");

        // Subagents are skipped.
        let sub_in = json!({
            "session_id": "sub-sess-1",
            "cwd": ws.to_string_lossy(),
            "is_subagent": true,
            "tool_name": "Bash",
            "tool_input": { "command": "cargo test" },
            "is_error": true
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("claude", "PostToolUseFailure", &sub_in, &store),
            "{}"
        );
        let lg = crate::loop_guard::LoopGuardStore::new(store.clone());
        assert!(lg.load_turn("sub-sess-1").unwrap().is_none());

        // Shadow mode suppresses hook output while recording shadow event.
        let repo_key = crate::economy_config::derive_canonical_repo_key(&ws);
        let cfg_store = crate::economy_config::EconomyConfigStore::new(store.clone());
        cfg_store
            .set_key(
                &crate::economy_config::ConfigScope::Repo(repo_key.clone()),
                "loop_guard_level",
                "aggressive",
            )
            .unwrap();
        cfg_store
            .set_key(
                &crate::economy_config::ConfigScope::Repo(repo_key.clone()),
                "shadow",
                "true",
            )
            .unwrap();
        for _ in 0..8 {
            let edit_in = json!({
                "session_id": "shadow-sess-1",
                "cwd": ws.to_string_lossy(),
                "tool_name": "Edit",
                "tool_input": { "file_path": "src/main.rs" }
            })
            .to_string();
            assert_eq!(
                evaluate_hook_event_json("claude", "PostToolUse", &edit_in, &store),
                "{}"
            );
            let fail_in = json!({
                "session_id": "shadow-sess-1",
                "cwd": ws.to_string_lossy(),
                "tool_name": "Bash",
                "tool_input": { "command": "cargo test" },
                "tool_response": "error[E0425]: cannot find value `x`",
                "exit_code": 101
            })
            .to_string();
            assert_eq!(
                evaluate_hook_event_json("claude", "PostToolUseFailure", &fail_in, &store),
                "{}"
            );
        }
        let stats = lg.repo_stats(&repo_key, None).unwrap();
        assert!(stats.shadow_events >= 1);
    }

    #[test]
    fn apply_agent_setup_registers_loop_guard_hooks_and_opencode_after_hook() {
        assert!(OPENCODE_PLUGIN_TS.contains("tool.execute.after"));
        assert!(OPENCODE_PLUGIN_TS.contains("windowsHide: true"));

        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("home");
        let ws = tmp.path().join("ws");
        std::fs::create_dir_all(home.join(".claude")).unwrap();
        std::fs::create_dir_all(home.join(".gemini").join("antigravity")).unwrap();
        std::fs::create_dir_all(home.join(".cursor")).unwrap();
        std::fs::create_dir_all(home.join(".codex")).unwrap();
        std::fs::create_dir_all(home.join(".copilot")).unwrap();

        apply_agent_setup(AgentTarget::All, &home, &ws, false).unwrap();

        let agy_hooks: Value = serde_json::from_str(
            &std::fs::read_to_string(
                home.join(".gemini")
                    .join("config")
                    .join("plugins")
                    .join("kite-ctx")
                    .join("hooks.json"),
            )
            .unwrap(),
        )
        .unwrap();
        assert!(agy_hooks["kite-ctx"]["PreInvocation"][0]["command"]
            .as_str()
            .unwrap()
            .contains("kite ctx hook-event --agent antigravity --event PreInvocation"));
        assert!(agy_hooks["kite-ctx"]["Stop"][0]["command"]
            .as_str()
            .unwrap()
            .contains("kite ctx hook-event --agent antigravity --event Stop"));

        let claude_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".claude").join("settings.json")).unwrap(),
        )
        .unwrap();
        assert!(claude_val["hooks"]["PostToolUseFailure"].is_array());
        assert!(claude_val["hooks"]["Stop"].is_array());
        assert!(claude_val["hooks"]["SessionEnd"].is_array());

        let codex_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".codex").join("hooks.json")).unwrap(),
        )
        .unwrap();
        assert!(codex_val["hooks"]["PostToolUse"].is_array());
        assert!(codex_val["hooks"]["Stop"].is_array());

        let cur_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".cursor").join("hooks.json")).unwrap(),
        )
        .unwrap();
        assert!(cur_val["hooks"]["postToolUse"].is_array());
        assert!(cur_val["hooks"]["stop"].is_array());

        let cop_val: Value = serde_json::from_str(
            &std::fs::read_to_string(home.join(".copilot").join("hooks").join("kite-ctx.json"))
                .unwrap(),
        )
        .unwrap();
        assert!(cop_val["hooks"]["PostToolUse"].is_array());
        assert!(cop_val["hooks"]["SessionEnd"].is_array());
    }

    #[test]
    fn detect_build_cache_violation_blocks_vcvars_target_override_and_monolith_workspace_tests() {
        // 1. vcvars64.bat around cargo is always blocked
        let vcvars = detect_build_cache_violation(
            r#"cmd /c 'call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core'"#,
            true,
            true,
        );
        assert_eq!(vcvars.as_ref().map(|(c, _)| *c), Some("vcvars_cargo_poison"));

        // 2. CARGO_TARGET_DIR or --target-dir override is blocked
        let target_env = detect_build_cache_violation(
            r#"$env:CARGO_TARGET_DIR = "$PWD\src-tauri\target"; cargo test --manifest-path src-tauri/Cargo.toml -p kite-cli-core"#,
            true,
            true,
        );
        assert_eq!(
            target_env.as_ref().map(|(c, _)| *c),
            Some("cargo_target_dir_override")
        );
        let target_flag = detect_build_cache_violation(
            "cargo check --manifest-path src-tauri/Cargo.toml --target-dir src-tauri/target --bins",
            false,
            true,
        );
        assert_eq!(
            target_flag.as_ref().map(|(c, _)| *c),
            Some("cargo_target_dir_override")
        );

        // 3. --no-default-features on kite-code is blocked
        let no_def = detect_build_cache_violation(
            "cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --bin kite-code chat::",
            true,
            true,
        );
        assert_eq!(
            no_def.as_ref().map(|(c, _)| *c),
            Some("no_default_features_kite_code")
        );

        // 4. Unfiltered monolith or --workspace cargo test inside worker mode is blocked
        let ws = detect_build_cache_violation(
            "cargo test --manifest-path src-tauri/Cargo.toml --workspace",
            true,
            true,
        );
        assert_eq!(
            ws.as_ref().map(|(c, _)| *c),
            Some("monolith_workspace_cargo_test")
        );
        let unfilt = detect_build_cache_violation(
            "cargo test --manifest-path src-tauri/Cargo.toml",
            true,
            true,
        );
        assert_eq!(
            unfilt.as_ref().map(|(c, _)| *c),
            Some("monolith_unfiltered_cargo_test")
        );

        // 5. Targeted crate, --bins check, and scoped --bin kite-code tests are ALLOWED
        assert!(detect_build_cache_violation(
            "cargo check --manifest-path src-tauri/Cargo.toml --bins",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            "cargo test --manifest-path src-tauri/Cargo.toml -p kite-ctx -p kite-cli-core",
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            "cargo test --manifest-path src-tauri/Cargo.toml --bin kite-code -- --test-threads=1 chat::checkpoints::",
            true,
            true,
        )
        .is_none());

        // 5b. Pure git commit messages / rg searches referencing banned patterns are ALLOWED
        assert!(detect_build_cache_violation(
            r#"git commit -m "fix(ctx): block vcvars64.bat and cargo test --workspace""#,
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            r#"git -C C:\repo commit -m "guard CARGO_TARGET_DIR= overrides for cargo check""#,
            true,
            true,
        )
        .is_none());
        assert!(detect_build_cache_violation(
            r#"rg "cargo test --workspace" src-tauri/crates/kite-ctx"#,
            true,
            true,
        )
        .is_none());

        // 6. Antigravity PreToolUse denies vcvars64 even when BypassSandbox is false on Windows
        let agy_payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": r#"cmd /c "call vcvars64.bat && cargo test -p kite-ctx""#,
                    "BypassSandbox": false
                }
            }
        });
        let agy_out = evaluate_antigravity_hook_with_platform(&agy_payload, true).unwrap();
        let agy_val: Value = serde_json::from_str(&agy_out).unwrap();
        assert_eq!(agy_val["decision"], "deny");
        assert!(agy_val["reason"]
            .as_str()
            .unwrap()
            .contains("vcvars64.bat"));
    }

    #[test]
    fn evaluate_hook_event_pre_compact_checkpoints_and_formats_across_hosts() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("precompact-repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let pm = crate::project_memory::ProjectMemoryStore::new(store.clone());
        let project_key = crate::project_memory::derive_project_key(&ws);

        // 1. Claude PreCompact -> hookSpecificOutput + systemMessage + checkpoint saved
        let claude_in = json!({
            "session_id": "pc-claude-1",
            "cwd": ws.to_string_lossy(),
        })
        .to_string();
        let claude_out: Value = serde_json::from_str(&evaluate_hook_event_json(
            "claude",
            "PreCompact",
            &claude_in,
            &store,
        ))
        .unwrap();
        assert_eq!(claude_out["hookSpecificOutput"]["hookEventName"], "PreCompact");
        assert!(claude_out["hookSpecificOutput"]["additionalContext"]
            .as_str()
            .unwrap()
            .contains("mem_save"));
        assert!(claude_out["systemMessage"]
            .as_str()
            .unwrap()
            .contains("mem_context"));

        let sessions = pm.recent_sessions(&project_key, 10).unwrap();
        assert!(sessions.iter().any(|s| s.session_id == "pc-claude-1"));

        // 2. Grok pre_compact -> hookSpecificOutput
        let grok_out: Value = serde_json::from_str(&evaluate_hook_event_json(
            "grok",
            "pre_compact",
            &claude_in,
            &store,
        ))
        .unwrap();
        assert_eq!(grok_out["hookSpecificOutput"]["hookEventName"], "PreCompact");

        // 3. Antigravity -> injectSteps ephemeralMessage
        let agy_out: Value = serde_json::from_str(&evaluate_hook_event_json(
            "antigravity",
            "PreCompact",
            &claude_in,
            &store,
        ))
        .unwrap();
        assert!(agy_out["injectSteps"][0]["ephemeralMessage"]
            .as_str()
            .unwrap()
            .contains("Context compaction detected"));

        // 4. Cursor -> additional_context; Codex / OpenCode / Copilot / Gemini -> additionalContext
        let cur_out: Value = serde_json::from_str(&evaluate_hook_event_json(
            "cursor",
            "PreCompact",
            &claude_in,
            &store,
        ))
        .unwrap();
        assert!(cur_out["additional_context"]
            .as_str()
            .unwrap()
            .contains("mem_save"));

        for host in ["codex", "opencode", "copilot", "gemini"] {
            let out: Value = serde_json::from_str(&evaluate_hook_event_json(
                host,
                "PreCompact",
                &claude_in,
                &store,
            ))
            .unwrap();
            assert!(
                out["additionalContext"]
                    .as_str()
                    .is_some_and(|s| s.contains("mem_context")),
                "host {host} missing additionalContext: {out}"
            );
        }

        // 5. Unsupported target or invalid JSON fails open to `{}`.
        assert_eq!(
            evaluate_hook_event_json("agents", "PreCompact", &claude_in, &store),
            "{}"
        );
        assert_eq!(
            evaluate_hook_event_json("claude", "PreCompact", "{bad-json", &store),
            "{}"
        );

        // 6. Finalized session is NEVER overwritten by PreCompact.
        pm.session_start("pc-final", &project_key, Some("claude"), Some("Final"))
            .unwrap();
        pm.session_finalize("pc-final", Some("Final Title"), "Final immutable summary")
            .unwrap();
        let final_in = json!({
            "session_id": "pc-final",
            "cwd": ws.to_string_lossy(),
            "summary": "Should not overwrite",
        })
        .to_string();
        let _ = evaluate_hook_event_json("claude", "PreCompact", &final_in, &store);
        let status_and_summary: (String, String) = store
            .with_conn(|conn| {
                conn.query_row(
                    "SELECT status, summary FROM pm_sessions WHERE session_id = 'pc-final'",
                    [],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .map_err(Into::into)
            })
            .unwrap();
        assert_eq!(status_and_summary.0, "finalized");
        assert_eq!(status_and_summary.1, "Final immutable summary");
    }

    #[test]
    fn evaluate_hook_event_session_end_and_stop_end_tracked_memory_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("lifecycle-repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let pm = crate::project_memory::ProjectMemoryStore::new(store.clone());
        let project_key = crate::project_memory::derive_project_key(&ws);

        pm.session_start("sess-end-1", &project_key, Some("claude"), Some("Active"))
            .unwrap();
        pm.session_start("sess-stop-1", &project_key, Some("antigravity"), Some("Active"))
            .unwrap();

        let end_payload = json!({
            "session_id": "sess-end-1",
            "cwd": ws.to_string_lossy(),
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("claude", "SessionEnd", &end_payload, &store),
            "{}"
        );

        let stop_payload = json!({
            "session_id": "sess-stop-1",
            "cwd": ws.to_string_lossy(),
            "terminationReason": "NO_TOOL_CALL",
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("antigravity", "Stop", &stop_payload, &store),
            "{}"
        );

        // Untracked session does not insert spurious pm_sessions row.
        let untracked_payload = json!({
            "session_id": "sess-untracked",
            "cwd": ws.to_string_lossy(),
        })
        .to_string();
        assert_eq!(
            evaluate_hook_event_json("claude", "SessionEnd", &untracked_payload, &store),
            "{}"
        );

        let statuses: Vec<(String, String)> = store
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT session_id, status FROM pm_sessions ORDER BY session_id ASC",
                )?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?;
                Ok(rows)
            })
            .unwrap();
        assert_eq!(
            statuses,
            vec![
                ("sess-end-1".to_string(), "ended".to_string()),
                ("sess-stop-1".to_string(), "ended".to_string()),
            ]
        );
    }
}

#[cfg(test)]
#[path = "hooks_harness_tests.rs"]
mod hooks_harness_tests;
