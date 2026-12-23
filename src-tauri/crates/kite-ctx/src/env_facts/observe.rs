//! Multi-ecosystem shell command observer and normalizer for environment facts.

use std::collections::BTreeSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::trace::{CanonicalToolKind, NormalizedToolCall, SessionTrace};

/// High-level intent of a shell command segment.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CommandIntent {
    RunInterpreter,
    RunTests,
    RunBuild,
    PackageTool,
    FetchRemote,
    ProbeVcsRefs,
    Other,
}

impl CommandIntent {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RunInterpreter => "run_interpreter",
            Self::RunTests => "run_tests",
            Self::RunBuild => "run_build",
            Self::PackageTool => "package_tool",
            Self::FetchRemote => "fetch_remote",
            Self::ProbeVcsRefs => "probe_vcs_refs",
            Self::Other => "other",
        }
    }
}

/// Deterministic infrastructure failure classification for shell outputs.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InfraErrorKind {
    CommandMissing,
    ModuleMissing,
    ScriptMissing,
    UsageError,
    PermissionDenied,
    NetworkError,
}

impl InfraErrorKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CommandMissing => "command_missing",
            Self::ModuleMissing => "module_missing",
            Self::ScriptMissing => "script_missing",
            Self::UsageError => "usage_error",
            Self::PermissionDenied => "permission_denied",
            Self::NetworkError => "network_error",
        }
    }
}

/// Rewrite rule discovered when a test label fails in one syntax and succeeds in another.
#[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LabelRule {
    SepRewrite { from: String, to: String },
    PrefixStrip { prefix: String },
}

impl LabelRule {
    pub fn describe(&self) -> String {
        match self {
            Self::SepRewrite { from, to } => format!("replace '{from}' with '{to}'"),
            Self::PrefixStrip { prefix } => format!("strip leading '{prefix}'"),
        }
    }
}

/// Normalized observation of a single shell command segment.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ObservedCommand {
    pub raw: String,
    pub full_form: String,
    pub inner_form: String,
    pub tool_head: String,
    pub launcher: Option<String>,
    pub cd_dir: Option<String>,
    pub env_prefix: Vec<(String, String)>,
    pub is_bare: bool,
    pub intent: CommandIntent,
    pub exit_code: Option<i32>,
    pub is_error: bool,
    pub typed_ok: bool,
    pub infra_error: Option<InfraErrorKind>,
    pub test_labels: Vec<String>,
    pub label_error: bool,
    pub hosts: Vec<String>,
    pub requested_env_vars: Vec<String>,
    pub empty_probe: bool,
    pub cwd: Option<String>,
}

/// Aggregated session observation consumed by [`crate::env_facts::families`] and [`crate::env_facts::fold`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct TaskObservation {
    pub session_id: String,
    pub host: String,
    pub repo_root: Option<String>,
    pub prompts: usize,
    pub edited_files: BTreeSet<String>,
    pub commands: Vec<ObservedCommand>,
}

/// Normalize a Windows or POSIX path: backslashes -> `/`, strip drive letter prefix (`C:`),
/// and trim trailing `.exe` on binary names when appropriate.
pub fn normalize_path_str(raw: &str) -> String {
    let slash = raw.trim().replace('\\', "/");
    let bytes = slash.as_bytes();
    if bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        slash[2..].to_string()
    } else {
        slash
    }
}

/// Normalize an executable name/path by replacing `\` with `/`, stripping drive letters,
/// and stripping a trailing `.exe` (case-insensitive).
pub fn normalize_exe_token(raw: &str) -> String {
    let norm = normalize_path_str(raw);
    let lower = norm.to_ascii_lowercase();
    if lower.ends_with(".exe") && norm.len() > 4 {
        norm[..norm.len() - 4].to_string()
    } else {
        norm
    }
}

/// Segment a compound shell command on `&&`, `||`, `;`, `|`, and `\n`, respecting quotes and
/// parenthesized subshells.
pub fn segment_shell_command(raw: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut cur = String::new();
    let chars: Vec<char> = raw.chars().collect();
    let mut i = 0usize;
    let mut in_single = false;
    let mut in_double = false;
    let mut paren_depth = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch == '\\' && !in_single && i + 1 < chars.len() {
            cur.push(ch);
            cur.push(chars[i + 1]);
            i += 2;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            cur.push(ch);
            i += 1;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            cur.push(ch);
            i += 1;
            continue;
        }
        if !in_single && !in_double {
            if ch == '(' {
                paren_depth += 1;
                cur.push(ch);
                i += 1;
                continue;
            }
            if ch == ')' && paren_depth > 0 {
                paren_depth -= 1;
                cur.push(ch);
                i += 1;
                continue;
            }
            if paren_depth == 0 {
                if ch == '\n' || ch == ';' {
                    let trimmed = cur.trim().to_string();
                    if !trimmed.is_empty() {
                        segments.push(trimmed);
                    }
                    cur.clear();
                    i += 1;
                    continue;
                }
                if (ch == '&' && i + 1 < chars.len() && chars[i + 1] == '&')
                    || (ch == '|' && i + 1 < chars.len() && chars[i + 1] == '|')
                {
                    let trimmed = cur.trim().to_string();
                    if !trimmed.is_empty() {
                        segments.push(trimmed);
                    }
                    cur.clear();
                    i += 2;
                    continue;
                }
                if ch == '|' {
                    let trimmed = cur.trim().to_string();
                    if !trimmed.is_empty() {
                        segments.push(trimmed);
                    }
                    cur.clear();
                    i += 1;
                    continue;
                }
            }
        }
        cur.push(ch);
        i += 1;
    }

    let trimmed = cur.trim().to_string();
    if !trimmed.is_empty() {
        segments.push(trimmed);
    }
    segments
}

/// Unwrap `(cd DIR && cmd)` or `cd DIR && cmd` at the outer level into `(Some(DIR), cmd)`.
fn extract_cd_prefix(segment: &str) -> (Option<String>, String) {
    let trimmed = segment.trim();
    let unwrapped = if trimmed.starts_with('(') && trimmed.ends_with(')') && trimmed.len() >= 2 {
        trimmed[1..trimmed.len() - 1].trim()
    } else {
        trimmed
    };

    // Split only at the first top-level `&&` or `;`
    let sub_parts = segment_shell_command(unwrapped);
    if sub_parts.len() >= 2 {
        let first = sub_parts[0].trim();
        if let Some(rest_dir) = first.strip_prefix("cd ").or_else(|| first.strip_prefix("Set-Location ")) {
            let dir = rest_dir
                .trim()
                .trim_matches('"')
                .trim_matches('\'')
                .to_string();
            let dir_norm = normalize_path_str(&dir);
            if !dir_norm.is_empty() {
                let remaining = sub_parts[1..].join(" && ");
                return (Some(dir_norm), remaining);
            }
        }
    }
    (None, unwrapped.to_string())
}

/// Unwrap PowerShell `-Command "..."` / `-c '...'` wrappers if present.
pub fn unwrap_powershell_command(raw: &str) -> String {
    let tokens = shell_split(raw);
    if tokens.is_empty() {
        return raw.trim().to_string();
    }
    let head = normalize_exe_token(&tokens[0])
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if head != "powershell" && head != "pwsh" {
        return raw.trim().to_string();
    }

    let mut idx = 1usize;
    while idx < tokens.len() {
        let low = tokens[idx].to_ascii_lowercase();
        if low == "-command" || low == "-c" {
            if idx + 1 < tokens.len() {
                let joined = tokens[idx + 1..].join(" ");
                return joined.trim().trim_matches('"').trim_matches('\'').to_string();
            }
        }
        idx += 1;
    }
    raw.trim().to_string()
}

/// Minimal quote-aware shell tokenizer.
pub fn shell_split(raw: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut chars = raw.chars().peekable();

    while let Some(ch) = chars.next() {
        if ch == '\\' && !in_single {
            if let Some(next) = chars.next() {
                // Keep Windows path backslashes when followed by alphanumeric or `.` / `_`
                if next.is_alphanumeric() || next == '.' || next == '_' || next == '-' {
                    cur.push(ch);
                    cur.push(next);
                } else {
                    cur.push(next);
                }
                continue;
            }
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if ch.is_whitespace() && !in_single && !in_double {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        cur.push(ch);
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

fn is_env_assign(tok: &str) -> Option<(String, String)> {
    if let Some(rest) = tok.strip_prefix("$env:") {
        if let Some((k, v)) = rest.split_once('=') {
            if !k.is_empty() && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                return Some((k.to_string(), v.to_string()));
            }
        }
    }
    if let Some((k, v)) = tok.split_once('=') {
        if !k.is_empty()
            && !k.starts_with('-')
            && k.chars()
                .next()
                .is_some_and(|c| c.is_ascii_alphabetic() || c == '_')
            && k.chars().all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Some((k.to_string(), v.to_string()));
        }
    }
    None
}

/// Strip launcher wrappers (`uv run`, `poetry run`, `conda run`, `pixi run`, `npx`, `pnpm`, `bundle exec`)
/// returning `(launcher_name, remaining_tokens)`.
fn strip_launcher(tokens: &[String]) -> (Option<String>, Vec<String>) {
    if tokens.is_empty() {
        return (None, Vec::new());
    }
    let head_base = normalize_exe_token(&tokens[0])
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();

    match head_base.as_str() {
        "uv" if tokens.get(1).is_some_and(|t| t == "run") => {
            let mut idx = 2usize;
            while idx < tokens.len() && tokens[idx].starts_with('-') {
                if matches!(tokens[idx].as_str(), "--with" | "-p" | "--python" | "--directory") {
                    idx += 2;
                } else {
                    idx += 1;
                }
            }
            if idx < tokens.len() {
                return (Some("uv run".to_string()), tokens[idx..].to_vec());
            }
        }
        "poetry" if tokens.get(1).is_some_and(|t| t == "run") && tokens.len() > 2 => {
            return (Some("poetry run".to_string()), tokens[2..].to_vec());
        }
        "conda" if tokens.get(1).is_some_and(|t| t == "run") => {
            let mut idx = 2usize;
            while idx < tokens.len() && tokens[idx].starts_with('-') {
                if matches!(tokens[idx].as_str(), "-n" | "--name" | "-p" | "--prefix") {
                    idx += 2;
                } else {
                    idx += 1;
                }
            }
            if idx < tokens.len() {
                return (Some("conda run".to_string()), tokens[idx..].to_vec());
            }
        }
        "pixi" if tokens.get(1).is_some_and(|t| t == "run") => {
            let mut idx = 2usize;
            while idx < tokens.len() && tokens[idx].starts_with('-') {
                if matches!(tokens[idx].as_str(), "-e" | "--environment") {
                    idx += 2;
                } else {
                    idx += 1;
                }
            }
            if idx < tokens.len() {
                return (Some("pixi run".to_string()), tokens[idx..].to_vec());
            }
        }
        "npx" => {
            let mut idx = 1usize;
            while idx < tokens.len() && tokens[idx].starts_with('-') {
                if matches!(tokens[idx].as_str(), "-p" | "--package") {
                    idx += 2;
                } else {
                    idx += 1;
                }
            }
            if idx < tokens.len() {
                return (Some("npx".to_string()), tokens[idx..].to_vec());
            }
        }
        "pnpm" => {
            if tokens.get(1).is_some_and(|t| t == "exec" || t == "dlx") && tokens.len() > 2 {
                return (Some(format!("pnpm {}", tokens[1])), tokens[2..].to_vec());
            }
            // Treat `pnpm <tool>` as launcher when subcommand is not a built-in pnpm lifecycle verb
            if let Some(sub) = tokens.get(1) {
                if !matches!(
                    sub.as_str(),
                    "install" | "add" | "remove" | "update" | "run" | "test" | "build" | "exec" | "dlx"
                ) && !sub.starts_with('-')
                {
                    return (Some("pnpm".to_string()), tokens[1..].to_vec());
                }
            }
        }
        "bundle" if tokens.get(1).is_some_and(|t| t == "exec") && tokens.len() > 2 => {
            return (Some("bundle exec".to_string()), tokens[2..].to_vec());
        }
        _ => {}
    }

    (None, tokens.to_vec())
}

fn normalize_python_launcher(tokens: &[String]) -> Vec<String> {
    if tokens.is_empty() {
        return Vec::new();
    }
    let head = normalize_exe_token(&tokens[0]);
    let base = head.rsplit('/').next().unwrap_or(&head).to_ascii_lowercase();
    if base == "py" {
        if let Some(flag) = tokens.get(1) {
            if flag.starts_with("-3") || flag.starts_with("-2") {
                let mut out = Vec::with_capacity(tokens.len());
                out.push("python".to_string());
                out.extend(tokens[2..].iter().cloned());
                return out;
            }
        }
    }
    let mut out = tokens.to_vec();
    out[0] = head;
    out
}

fn classify_intent(tokens: &[String]) -> CommandIntent {
    if tokens.is_empty() {
        return CommandIntent::Other;
    }
    let head_norm = normalize_exe_token(&tokens[0]);
    let head = head_norm.rsplit('/').next().unwrap_or(&head_norm).to_ascii_lowercase();
    let sub1 = tokens.get(1).map(|s| s.to_ascii_lowercase()).unwrap_or_default();
    let sub2 = tokens.get(2).map(|s| s.to_ascii_lowercase()).unwrap_or_default();

    // `python -m pytest` / `python -m unittest`
    if (head == "python" || head == "python3") && sub1 == "-m" {
        if matches!(sub2.as_str(), "pytest" | "unittest" | "nose" | "nose2") {
            return CommandIntent::RunTests;
        }
        if matches!(sub2.as_str(), "pip" | "build" | "venv") {
            return CommandIntent::PackageTool;
        }
    }

    match head.as_str() {
        "pytest" | "vitest" | "jest" | "mocha" | "rspec" | "phpunit" | "ctest" | "nextest" => {
            CommandIntent::RunTests
        }
        "cargo" => match sub1.as_str() {
            "test" | "nextest" => CommandIntent::RunTests,
            "build" | "check" | "clippy" | "bench" => CommandIntent::RunBuild,
            "fetch" => CommandIntent::FetchRemote,
            "add" | "remove" | "install" | "update" => CommandIntent::PackageTool,
            _ => CommandIntent::Other,
        },
        "npm" | "pnpm" | "yarn" | "bun" => match sub1.as_str() {
            "test" | "t" => CommandIntent::RunTests,
            "run" if matches!(sub2.as_str(), "test" | "test:unit" | "e2e" | "vitest") => {
                CommandIntent::RunTests
            }
            "run" if matches!(sub2.as_str(), "build" | "typecheck" | "lint" | "check") => {
                CommandIntent::RunBuild
            }
            "build" => CommandIntent::RunBuild,
            "install" | "i" | "add" | "remove" | "update" | "ci" => {
                if sub1 == "install" || sub1 == "i" || sub1 == "ci" {
                    CommandIntent::FetchRemote
                } else {
                    CommandIntent::PackageTool
                }
            }
            _ => CommandIntent::PackageTool,
        },
        "go" => match sub1.as_str() {
            "test" => CommandIntent::RunTests,
            "build" | "vet" => CommandIntent::RunBuild,
            "get" | "mod" => CommandIntent::PackageTool,
            _ => CommandIntent::Other,
        },
        "dotnet" => match sub1.as_str() {
            "test" => CommandIntent::RunTests,
            "build" => CommandIntent::RunBuild,
            "add" | "restore" => CommandIntent::PackageTool,
            _ => CommandIntent::Other,
        },
        "mvn" | "gradle" | "gradlew" => {
            if sub1 == "test" {
                CommandIntent::RunTests
            } else {
                CommandIntent::RunBuild
            }
        }
        "tsc" | "vite" | "make" | "cmake" | "rustc" | "gcc" | "clang" => CommandIntent::RunBuild,
        "pip" | "pip3" | "uv" | "poetry" | "conda" | "pixi" | "gem" | "composer" | "brew"
        | "winget" | "choco" => {
            if sub1 == "install" || sub1 == "sync" {
                CommandIntent::FetchRemote
            } else {
                CommandIntent::PackageTool
            }
        }
        "curl" | "wget" | "invoke-webrequest" | "iwr" | "http" => CommandIntent::FetchRemote,
        "git" => match sub1.as_str() {
            "fetch" | "pull" | "clone" | "push" | "ls-remote" => {
                if sub1 == "ls-remote" {
                    CommandIntent::ProbeVcsRefs
                } else {
                    CommandIntent::FetchRemote
                }
            }
            "branch" | "tag" | "show-ref" | "rev-parse" | "remote" | "status" | "log" => {
                CommandIntent::ProbeVcsRefs
            }
            _ => CommandIntent::Other,
        },
        "python" | "python3" | "node" | "ruby" | "perl" | "php" | "deno" | "tsx" | "ts-node" => {
            CommandIntent::RunInterpreter
        }
        _ => CommandIntent::Other,
    }
}

pub fn is_sandbox_or_permission_error(output: &str) -> bool {
    let low = output.to_ascii_lowercase();
    low.contains("os error 5")
        || low.contains("access is denied")
        || low.contains("permission denied")
        || low.contains("eperm")
        || low.contains("eacces")
        || low.contains("operation not permitted")
        || low.contains("blocked by sandbox")
        || low.contains("sandbox violation")
        || low.contains("sandbox denied")
        || low.contains("sandbox restriction")
        || low.contains("in sandbox mode")
        || low.contains("kernel32.lib")
        || low.contains("cannot open output file")
        || low.contains("failed to create dir")
        || low.contains("failed to execute process: permission denied")
}

pub fn classify_infra_error(output: &str, exit_code: Option<i32>) -> Option<InfraErrorKind> {
    if is_sandbox_or_permission_error(output) {
        return Some(InfraErrorKind::PermissionDenied);
    }
    let low = output.to_ascii_lowercase();
    let has_cmd_missing_text = low.contains("command not found")
        || low.contains("not recognized as an internal or external command")
        || low.contains("is not recognized as the name of a cmdlet")
        || (low.contains("no such file or directory") && low.contains("exec"))
        || (low.contains("enoent") && (low.contains("spawn") || low.contains("exec")));
    if has_cmd_missing_text || matches!(exit_code, Some(127) | Some(9009)) {
        return Some(InfraErrorKind::CommandMissing);
    }
    if low.contains("no module named")
        || low.contains("modulenotfounderror")
        || low.contains("cannot find module")
        || low.contains("err_module_not_found")
        || low.contains("cannot load such file")
    {
        return Some(InfraErrorKind::ModuleMissing);
    }
    if low.contains("missing script:")
        || low.contains("can't open file")
        || low.contains("no targets specified and no makefile found")
        || low.contains("no such file or directory")
    {
        return Some(InfraErrorKind::ScriptMissing);
    }
    if low.contains("could not resolve host")
        || low.contains("connection refused")
        || low.contains("connection timed out")
        || low.contains("failed to connect")
        || low.contains("temporary failure in name resolution")
        || low.contains("enotfound")
        || low.contains("econnrefused")
        || low.contains("etimedout")
        || low.contains("network is unreachable")
        || low.contains("403 forbidden")
        || low.contains("502 bad gateway")
        || low.contains("503 service unavailable")
    {
        return Some(InfraErrorKind::NetworkError);
    }
    if low.contains("unrecognized arguments")
        || low.contains("unknown option")
        || low.contains("invalid option")
        || low.contains("unexpected argument")
        || low.contains("error: unknown command")
    {
        return Some(InfraErrorKind::UsageError);
    }
    None
}

fn extract_test_labels(intent: CommandIntent, tokens: &[String]) -> Vec<String> {
    if intent != CommandIntent::RunTests {
        return Vec::new();
    }
    let mut labels = Vec::new();
    let mut skip_next = false;
    for (idx, tok) in tokens.iter().enumerate() {
        if idx == 0 {
            continue;
        }
        if skip_next {
            skip_next = false;
            continue;
        }
        if tok.starts_with('-') {
            if matches!(tok.as_str(), "-k" | "-m" | "-t" | "--filter" | "-run" | "-p") {
                if idx + 1 < tokens.len() && !tokens[idx + 1].starts_with('-') {
                    labels.push(tokens[idx + 1].clone());
                    skip_next = true;
                }
            }
            continue;
        }
        if matches!(tok.as_str(), "test" | "run" | "pytest" | "unittest" | "nextest") {
            continue;
        }
        if tok.contains("::") || tok.contains('.') || tok.contains('/') || tok.contains('\\') {
            labels.push(normalize_path_str(tok));
        }
    }
    labels
}

fn is_label_error(output: &str) -> bool {
    let low = output.to_ascii_lowercase();
    low.contains("file or directory not found")
        || low.contains("collected 0 items")
        || low.contains("no tests ran")
        || low.contains("0 passed")
        || low.contains("matched 0")
        || low.contains("no test matches")
        || (low.contains("attributeerror:") && low.contains("has no attribute"))
}

/// Infer a [`LabelRule`] when `failed_label` failed to load and `ok_label` succeeded.
pub fn infer_label_rule(failed_label: &str, ok_label: &str) -> Option<LabelRule> {
    if failed_label == ok_label || failed_label.is_empty() || ok_label.is_empty() {
        return None;
    }
    if failed_label.replace("::", ".") == ok_label {
        return Some(LabelRule::SepRewrite {
            from: "::".to_string(),
            to: ".".to_string(),
        });
    }
    if failed_label.replace('.', "::") == ok_label {
        return Some(LabelRule::SepRewrite {
            from: ".".to_string(),
            to: "::".to_string(),
        });
    }
    if let Some(prefix) = failed_label.strip_suffix(ok_label) {
        if !prefix.is_empty() {
            return Some(LabelRule::PrefixStrip {
                prefix: prefix.to_string(),
            });
        }
    }
    None
}

fn url_host_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"(?i)(?:https?://|ssh://(?:[^@/\s]+@)?|git@)([a-z0-9.-]+\.[a-z]{2,})").unwrap()
    })
}

fn env_var_req_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r#"(?:(?i:missing\s+(?:required\s+)?env(?:ironment)?\s+var(?:iable)?[:\s]+|env(?:ironment)?\s+var(?:iable)?\s+)|process\.env\.|os\.environ\[['"]|std::env::var\(['"])([A-Z][A-Z0-9_]{1,63})\b|\b([A-Z][A-Z0-9_]{2,63})\s+(?i:is\s+not\s+set|must\s+be\s+set|required)\b"#,
        )
        .unwrap()
    })
}

pub fn extract_hosts(text: &str) -> Vec<String> {
    let mut hosts = BTreeSet::new();
    for cap in url_host_re().captures_iter(text) {
        if let Some(m) = cap.get(1) {
            hosts.insert(m.as_str().to_ascii_lowercase());
        }
    }
    hosts.into_iter().collect()
}

pub fn extract_requested_env_vars(text: &str) -> Vec<String> {
    let mut vars = BTreeSet::new();
    for cap in env_var_req_re().captures_iter(text) {
        if let Some(m) = cap.get(1).or_else(|| cap.get(2)) {
            vars.insert(m.as_str().to_string());
        }
    }
    vars.into_iter().collect()
}

/// Observe a single shell command segment and its execution outcome.
pub fn observe_command_segment(
    raw_segment: &str,
    output_text: Option<&str>,
    exit_code: Option<i32>,
    is_error: bool,
    cwd: Option<&str>,
) -> ObservedCommand {
    let unwrapped_ps = unwrap_powershell_command(raw_segment);
    let (cd_dir, after_cd) = extract_cd_prefix(&unwrapped_ps);

    let mut tokens = shell_split(&after_cd);
    let mut env_prefix = Vec::new();
    while let Some(first) = tokens.first() {
        if first == "env" && tokens.len() > 1 {
            tokens.remove(0);
            continue;
        }
        if let Some((k, v)) = is_env_assign(first) {
            env_prefix.push((k, v));
            tokens.remove(0);
        } else {
            break;
        }
    }

    let (launcher, after_launcher) = strip_launcher(&tokens);
    let norm_tokens = normalize_python_launcher(&after_launcher);
    let inner_form = norm_tokens.join(" ");
    let tool_head = norm_tokens
        .first()
        .map(|t| {
            normalize_exe_token(t)
                .rsplit('/')
                .next()
                .unwrap_or("")
                .to_ascii_lowercase()
        })
        .unwrap_or_default();

    let has_path_prefix = norm_tokens
        .first()
        .is_some_and(|t| normalize_exe_token(t).contains('/'));
    let is_bare = launcher.is_none()
        && cd_dir.is_none()
        && env_prefix.is_empty()
        && !has_path_prefix
        && !tool_head.is_empty();

    let full_form = {
        let mut parts = Vec::new();
        if let Some(ref dir) = cd_dir {
            parts.push(format!("(cd {dir} &&"));
        }
        for (k, v) in &env_prefix {
            parts.push(format!("{k}={v}"));
        }
        if let Some(ref l) = launcher {
            parts.push(l.clone());
        }
        if !inner_form.is_empty() {
            parts.push(inner_form.clone());
        }
        if cd_dir.is_some() {
            format!("{})", parts.join(" "))
        } else {
            parts.join(" ")
        }
    };

    let intent = classify_intent(&norm_tokens);
    let out = output_text.unwrap_or("");
    let failed = is_error || exit_code.is_some_and(|c| c != 0);
    let typed_ok = !failed && exit_code == Some(0) && env_prefix.is_empty();
    let infra_error = if failed {
        classify_infra_error(out, exit_code)
    } else {
        None
    };
    let test_labels = extract_test_labels(intent, &norm_tokens);
    let label_error = failed && is_label_error(out);
    let hosts = extract_hosts(&format!("{raw_segment}\n{out}"));
    let requested_env_vars = if failed {
        extract_requested_env_vars(out)
    } else {
        Vec::new()
    };
    let empty_probe = intent == CommandIntent::ProbeVcsRefs
        && !failed
        && out.trim().is_empty();

    ObservedCommand {
        raw: raw_segment.to_string(),
        full_form,
        inner_form,
        tool_head,
        launcher,
        cd_dir,
        env_prefix,
        is_bare,
        intent,
        exit_code,
        is_error: failed,
        typed_ok,
        infra_error,
        test_labels,
        label_error,
        hosts,
        requested_env_vars,
        empty_probe,
        cwd: cwd.map(normalize_path_str),
    }
}

fn observe_tool_call(call: &NormalizedToolCall, commands: &mut Vec<ObservedCommand>, edited_files: &mut BTreeSet<String>) {
    match call.canonical_kind {
        CanonicalToolKind::Edit | CanonicalToolKind::Write => {
            for p in &call.file_paths {
                let norm = normalize_path_str(p);
                if !norm.is_empty() {
                    edited_files.insert(norm);
                }
            }
        }
        CanonicalToolKind::Shell => {
            let Some(ref cmd_raw) = call.command else {
                return;
            };
            let unwrapped = unwrap_powershell_command(cmd_raw);
            let segments = segment_shell_command(&unwrapped);
            // Re-attach `cd DIR` to the following command segment when split at top level
            let mut merged: Vec<String> = Vec::new();
            let mut idx = 0usize;
            while idx < segments.len() {
                let seg = segments[idx].trim();
                if (seg.starts_with("cd ") || seg.starts_with("Set-Location "))
                    && idx + 1 < segments.len()
                {
                    merged.push(format!("{seg} && {}", segments[idx + 1]));
                    idx += 2;
                } else {
                    merged.push(seg.to_string());
                    idx += 1;
                }
            }
            for seg in merged {
                commands.push(observe_command_segment(
                    &seg,
                    call.output_text.as_deref(),
                    call.exit_code,
                    call.is_error,
                    call.cwd.as_deref(),
                ));
            }
        }
        _ => {}
    }
}

/// Observe a normalized [`SessionTrace`] into a [`TaskObservation`].
pub fn observe_trace(trace: &SessionTrace) -> TaskObservation {
    let mut edited_files = BTreeSet::new();
    let mut commands = Vec::new();
    for call in &trace.tool_calls {
        observe_tool_call(call, &mut commands, &mut edited_files);
    }
    TaskObservation {
        session_id: trace.session_id.clone(),
        host: trace.host.as_str().to_string(),
        repo_root: trace
            .repo_root
            .as_ref()
            .map(|p| normalize_path_str(&p.to_string_lossy())),
        prompts: trace.prompts,
        edited_files,
        commands,
    }
}
