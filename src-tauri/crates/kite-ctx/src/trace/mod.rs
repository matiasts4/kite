//! Unified multi-agent session trace normalizer across supported coding hosts.

pub mod antigravity;
pub mod claude;
pub mod codex;
pub mod copilot;
pub mod cursor;
pub mod grok;
pub mod opencode;

use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::Result;

/// Supported coding-agent hosts whose session logs can be normalized into [`SessionTrace`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AgentHost {
    Antigravity,
    Claude,
    Codex,
    Copilot,
    OpenCode,
    Cursor,
    Grok,
}

impl AgentHost {
    /// All supported coding-agent hosts in canonical order.
    pub const ALL: [AgentHost; 7] = [
        Self::Antigravity,
        Self::Claude,
        Self::Codex,
        Self::Copilot,
        Self::OpenCode,
        Self::Cursor,
        Self::Grok,
    ];

    /// Canonical lowercase identifier for this host.
    pub const fn as_str(&self) -> &'static str {
        match self {
            Self::Antigravity => "antigravity",
            Self::Claude => "claude",
            Self::Codex => "codex",
            Self::Copilot => "copilot",
            Self::OpenCode => "opencode",
            Self::Cursor => "cursor",
            Self::Grok => "grok",
        }
    }

    /// Parse a host identifier (case-insensitive, supporting common aliases).
    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "antigravity" | "agy" | "gemini" => Some(Self::Antigravity),
            "claude" | "claude-code" | "claude_code" | "claudecode" => Some(Self::Claude),
            "codex" | "openai-codex" => Some(Self::Codex),
            "copilot" | "copilot-cli" | "copilot_cli" | "github-copilot" => Some(Self::Copilot),
            "opencode" | "open-code" | "open_code" => Some(Self::OpenCode),
            "cursor" => Some(Self::Cursor),
            "grok" | "grok-cli" => Some(Self::Grok),
            _ => None,
        }
    }
}

impl fmt::Display for AgentHost {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// Filter selecting either all hosts or a single [`AgentHost`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
pub enum HostFilter {
    #[default]
    All,
    Single(AgentHost),
}

impl HostFilter {
    /// Parse `"all"` or a specific host name into a [`HostFilter`].
    pub fn parse(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        if trimmed.eq_ignore_ascii_case("all") || trimmed == "*" {
            Some(Self::All)
        } else {
            AgentHost::parse(trimmed).map(Self::Single)
        }
    }

    /// Return `true` if `host` matches this filter.
    pub fn matches(&self, host: AgentHost) -> bool {
        match self {
            Self::All => true,
            Self::Single(target) => *target == host,
        }
    }
}

/// Normalized tool category across all supported agent hosts.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum CanonicalToolKind {
    Shell,
    Read,
    Edit,
    Write,
    Grep,
    Glob,
    Mcp(String),
    Other(String),
}

impl Default for CanonicalToolKind {
    fn default() -> Self {
        Self::Other(String::new())
    }
}

/// Map a raw host-specific tool name to a [`CanonicalToolKind`].
pub fn canonicalize_tool_name(raw: &str) -> CanonicalToolKind {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return CanonicalToolKind::Other(String::new());
    }
    let lower = trimmed.to_ascii_lowercase();

    if let Some(rest) = lower.strip_prefix("mcp__") {
        let server = rest.split("__").next().unwrap_or(rest);
        if !server.is_empty() {
            return CanonicalToolKind::Mcp(server.to_string());
        }
    }
    if let Some(rest) = lower.strip_prefix("mcp:") {
        let server = rest.split(':').next().unwrap_or(rest);
        if !server.is_empty() {
            return CanonicalToolKind::Mcp(server.to_string());
        }
    }

    match lower.as_str() {
        "run_command"
        | "bash"
        | "powershell"
        | "pwsh"
        | "sh"
        | "zsh"
        | "cmd"
        | "shell"
        | "shell_command"
        | "exec_command"
        | "local_shell"
        | "local_shell_call"
        | "unified_exec"
        | "command_execution"
        | "execute_command"
        | "terminal"
        | "run_in_terminal" => CanonicalToolKind::Shell,

        "read_file"
        | "view_file"
        | "read"
        | "cat"
        | "read_slices"
        | "kite_read_slices"
        | "view_file_outline"
        | "view_code_item"
        | "notebook_read"
        | "notebookread" => CanonicalToolKind::Read,

        "edit_file"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "sed_file"
        | "edit"
        | "multiedit"
        | "multi_edit"
        | "apply_patch"
        | "patch_file"
        | "str_replace"
        | "str_replace_editor"
        | "notebook_edit"
        | "notebookedit" => CanonicalToolKind::Edit,

        "write_file" | "write_to_file" | "write" | "create_file" => CanonicalToolKind::Write,

        "grep_search" | "grep" | "search_in_files" | "ripgrep" | "rg" | "text_search"
        | "codebase_search" => CanonicalToolKind::Grep,

        "find_by_name" | "list_dir" | "glob" | "find_files" | "list_files" | "ls" => {
            CanonicalToolKind::Glob
        }

        _ => CanonicalToolKind::Other(trimmed.to_string()),
    }
}

/// Normalized representation of a single tool invocation and its outcome.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct NormalizedToolCall {
    pub name: String,
    pub canonical_kind: CanonicalToolKind,
    pub args_summary: String,
    pub command: Option<String>,
    pub file_paths: Vec<String>,
    pub output_text: Option<String>,
    pub exit_code: Option<i32>,
    pub is_error: bool,
    pub cwd: Option<String>,
}

/// Cache-aware token usage totals aggregated across a session trace.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct TokenUsageBreakdown {
    pub input_tokens: u64,
    pub cache_read_input_tokens: u64,
    pub cache_creation_5m_input_tokens: u64,
    pub cache_creation_1h_input_tokens: u64,
    pub output_tokens: u64,
    pub requests: usize,
    pub model: Option<String>,
}

impl TokenUsageBreakdown {
    /// Merge another usage breakdown into `self`.
    pub fn merge(&mut self, other: &Self) {
        self.input_tokens = self.input_tokens.saturating_add(other.input_tokens);
        self.cache_read_input_tokens = self
            .cache_read_input_tokens
            .saturating_add(other.cache_read_input_tokens);
        self.cache_creation_5m_input_tokens = self
            .cache_creation_5m_input_tokens
            .saturating_add(other.cache_creation_5m_input_tokens);
        self.cache_creation_1h_input_tokens = self
            .cache_creation_1h_input_tokens
            .saturating_add(other.cache_creation_1h_input_tokens);
        self.output_tokens = self.output_tokens.saturating_add(other.output_tokens);
        self.requests = self.requests.saturating_add(other.requests);
        if self.model.is_none() {
            self.model = other.model.clone();
        }
    }
}

/// Unified normalized trace for a coding-agent session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionTrace {
    pub session_id: String,
    pub host: AgentHost,
    pub repo_root: Option<PathBuf>,
    pub model: Option<String>,
    pub prompts: usize,
    pub tool_calls: Vec<NormalizedToolCall>,
    pub cwds: Vec<String>,
    pub tool_catalog: BTreeMap<String, String>,
    pub usage: Option<TokenUsageBreakdown>,
}

impl SessionTrace {
    /// Construct an empty [`SessionTrace`] for `host` and `session_id`.
    pub fn empty(host: AgentHost, session_id: impl Into<String>) -> Self {
        Self {
            session_id: session_id.into(),
            host,
            repo_root: None,
            model: None,
            prompts: 0,
            tool_calls: Vec::new(),
            cwds: Vec::new(),
            tool_catalog: BTreeMap::new(),
            usage: None,
        }
    }
}

/// Session log file discovered on disk for a supported [`AgentHost`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiscoveredSession {
    pub host: AgentHost,
    pub session_id: String,
    pub path: PathBuf,
    pub modified_unix_secs: u64,
}

/// Parse a session log at `path` using the reader for `host`.
pub fn parse_session_trace(host: AgentHost, path: &Path) -> Result<SessionTrace> {
    match host {
        AgentHost::Antigravity => antigravity::parse_session(path),
        AgentHost::Claude => claude::parse_session(path),
        AgentHost::Codex => codex::parse_session(path),
        AgentHost::Copilot => copilot::parse_session(path),
        AgentHost::OpenCode => opencode::parse_session(path),
        AgentHost::Cursor => cursor::parse_session(path),
        AgentHost::Grok => grok::parse_session(path),
    }
}

/// Infer the [`AgentHost`] from a session log's filesystem path.
pub fn detect_host_from_path(path: &Path) -> Option<AgentHost> {
    let norm = path.to_string_lossy().replace('\\', "/").to_ascii_lowercase();
    let file_name = path
        .file_name()
        .and_then(|n| n.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();

    if norm.contains("/.gemini/antigravity/")
        || norm.contains("/.gemini/antigravity-cli/")
        || ((file_name == "transcript.jsonl" || file_name == "transcript_full.jsonl")
            && norm.contains("/.system_generated/logs/"))
    {
        return Some(AgentHost::Antigravity);
    }
    if norm.contains("/.claude/") {
        return Some(AgentHost::Claude);
    }
    if norm.contains("/.codex/")
        || (file_name.starts_with("rollout-") && file_name.ends_with(".jsonl"))
    {
        return Some(AgentHost::Codex);
    }
    if copilot::is_vscode_copilot_chat_path(path)
        || norm.contains("/.copilot/")
        || norm.contains("/github-copilot/")
    {
        return Some(AgentHost::Copilot);
    }
    if norm.contains("/opencode/") || norm.contains("/.opencode/") {
        return Some(AgentHost::OpenCode);
    }
    if norm.contains("/.cursor/") || norm.contains("/cursor/") {
        return Some(AgentHost::Cursor);
    }
    if norm.contains("/.grok/") || norm.contains("/grok/") {
        return Some(AgentHost::Grok);
    }
    None
}

/// Discover local session traces under `home` matching `filter`, sorted newest-first.
pub fn discover_host_sessions(
    home: &Path,
    filter: HostFilter,
    recent: Option<usize>,
) -> Vec<DiscoveredSession> {
    let mut found = Vec::new();

    if filter.matches(AgentHost::Antigravity) {
        discover_antigravity_sessions(home, &mut found);
    }
    if filter.matches(AgentHost::Claude) {
        collect_jsonl_sessions(
            &home.join(".claude").join("projects"),
            AgentHost::Claude,
            4,
            &mut found,
        );
    }
    if filter.matches(AgentHost::Codex) {
        collect_jsonl_sessions(
            &home.join(".codex").join("sessions"),
            AgentHost::Codex,
            5,
            &mut found,
        );
    }
    if filter.matches(AgentHost::Copilot) {
        let copilot_roots = [
            home.join(".copilot").join("session-state"),
            home.join(".copilot").join("logs"),
            home.join(".config").join("github-copilot").join("sessions"),
            home.join(".vscode")
                .join("globalStorage")
                .join("github.copilot-chat")
                .join("transcripts"),
            home.join("AppData")
                .join("Roaming")
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("github.copilot-chat")
                .join("transcripts"),
            home.join(".config")
                .join("Code")
                .join("User")
                .join("globalStorage")
                .join("github.copilot-chat")
                .join("transcripts"),
        ];
        for root in &copilot_roots {
            collect_jsonl_sessions(root, AgentHost::Copilot, 3, &mut found);
        }
    }
    if filter.matches(AgentHost::OpenCode) {
        let opencode_roots = [
            home.join(".local")
                .join("share")
                .join("opencode")
                .join("storage")
                .join("session"),
            home.join(".local")
                .join("share")
                .join("opencode")
                .join("sessions"),
            home.join(".opencode").join("sessions"),
        ];
        for root in &opencode_roots {
            collect_extension_sessions(root, AgentHost::OpenCode, "json", 4, &mut found);
        }
    }
    if filter.matches(AgentHost::Cursor) {
        let cursor_roots = [
            home.join(".cursor").join("projects"),
            home.join(".cursor").join("sessions"),
        ];
        for root in &cursor_roots {
            collect_jsonl_sessions(root, AgentHost::Cursor, 5, &mut found);
        }
    }
    if filter.matches(AgentHost::Grok) {
        let grok_roots = [
            home.join(".grok").join("sessions"),
            home.join(".grok").join("transcripts"),
        ];
        for root in &grok_roots {
            collect_jsonl_sessions(root, AgentHost::Grok, 4, &mut found);
        }
    }

    found.sort_by(|a, b| {
        b.modified_unix_secs
            .cmp(&a.modified_unix_secs)
            .then_with(|| a.path.cmp(&b.path))
    });

    if let Some(limit) = recent {
        found.truncate(limit);
    }
    found
}

fn discover_antigravity_sessions(home: &Path, out: &mut Vec<DiscoveredSession>) {
    let brain_dirs = [
        home.join(".gemini").join("antigravity-cli").join("brain"),
        home.join(".gemini").join("antigravity").join("brain"),
    ];
    let mut seen_ids = HashSet::new();

    for brain_dir in &brain_dirs {
        let Ok(entries) = std::fs::read_dir(brain_dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let session_dir = entry.path();
            if !session_dir.is_dir() {
                continue;
            }
            let session_id = entry.file_name().to_string_lossy().to_string();
            if session_id.is_empty() || !seen_ids.insert(session_id.clone()) {
                continue;
            }
            let logs_dir = session_dir.join(".system_generated").join("logs");
            let primary = logs_dir.join("transcript.jsonl");
            let full = logs_dir.join("transcript_full.jsonl");
            let chosen = if primary.is_file() {
                primary
            } else if full.is_file() {
                full
            } else {
                continue;
            };
            out.push(DiscoveredSession {
                host: AgentHost::Antigravity,
                session_id,
                modified_unix_secs: file_modified_unix_secs(&chosen),
                path: chosen,
            });
        }
    }
}

fn collect_jsonl_sessions(
    dir: &Path,
    host: AgentHost,
    max_depth: usize,
    out: &mut Vec<DiscoveredSession>,
) {
    collect_extension_sessions(dir, host, "jsonl", max_depth, out);
}

fn collect_extension_sessions(
    dir: &Path,
    host: AgentHost,
    ext: &str,
    max_depth: usize,
    out: &mut Vec<DiscoveredSession>,
) {
    if !dir.is_dir() || max_depth == 0 {
        return;
    }
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_extension_sessions(&path, host, ext, max_depth - 1, out);
            continue;
        }
        let matches_ext = path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case(ext));
        if !matches_ext || !path.is_file() {
            continue;
        }
        let session_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown")
            .to_string();
        out.push(DiscoveredSession {
            host,
            session_id,
            modified_unix_secs: file_modified_unix_secs(&path),
            path,
        });
    }
}

pub(crate) fn file_modified_unix_secs(path: &Path) -> u64 {
    std::fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub(crate) fn session_id_from_path(path: &Path) -> String {
    path.file_stem()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("unknown")
        .to_string()
}

pub(crate) fn push_unique(vec: &mut Vec<String>, value: &str) {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return;
    }
    if !vec.iter().any(|existing| existing == trimmed) {
        vec.push(trimmed.to_string());
    }
}

pub(crate) fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut idx = max_bytes;
    while idx > 0 && !s.is_char_boundary(idx) {
        idx -= 1;
    }
    format!("{}...", &s[..idx])
}

pub(crate) fn extract_exit_code_from_text(text: &str) -> Option<i32> {
    let re = Regex::new(
        r"(?i)(?:command exited with code|process exited with code|completed with exit code|exited with code|exit code[:\s]+)\s*(-?\d+)",
    )
    .ok()?;
    re.captures(text)
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<i32>().ok())
}

pub(crate) fn extract_file_paths_from_args(args: &Value) -> Vec<String> {
    let mut paths = Vec::new();
    let keys = [
        "TargetFile",
        "target_file",
        "AbsolutePath",
        "absolute_path",
        "Path",
        "path",
        "file_path",
        "filePath",
        "FilePath",
        "SearchPath",
        "DirectoryPath",
        "directory_path",
        "notebook_path",
    ];
    if let Some(obj) = args.as_object() {
        for key in keys {
            if let Some(val) = obj.get(key).and_then(Value::as_str) {
                push_unique(&mut paths, val);
            }
        }
        if let Some(arr) = obj.get("files").and_then(Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str() {
                    push_unique(&mut paths, s);
                } else if let Some(s) = item.get("path").and_then(Value::as_str) {
                    push_unique(&mut paths, s);
                }
            }
        }
    }
    paths
}

pub(crate) fn extract_apply_patch_paths(patch_text: &str) -> Vec<String> {
    let mut paths = Vec::new();
    for line in patch_text.lines() {
        let trimmed = line.trim();
        for prefix in [
            "*** Update File:",
            "*** Add File:",
            "*** Delete File:",
            "*** Move to:",
        ] {
            if let Some(rest) = trimmed.strip_prefix(prefix) {
                push_unique(&mut paths, rest);
            }
        }
    }
    paths
}

pub(crate) fn extract_command_from_args(args: &Value) -> Option<String> {
    args.get("CommandLine")
        .or_else(|| args.get("command"))
        .or_else(|| args.get("cmd"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
}

pub(crate) fn summarize_args(args: &Value, max_bytes: usize) -> String {
    if let Some(cmd) = extract_command_from_args(args) {
        return truncate_utf8(&cmd, max_bytes);
    }
    let paths = extract_file_paths_from_args(args);
    if !paths.is_empty() {
        return truncate_utf8(&paths.join(", "), max_bytes);
    }
    match args {
        Value::Null => String::new(),
        Value::String(s) => truncate_utf8(s.trim(), max_bytes),
        other => truncate_utf8(&other.to_string(), max_bytes),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use tempfile::TempDir;

    #[test]
    fn host_and_filter_parsing_and_tool_canonicalization() {
        assert_eq!(AgentHost::parse("Antigravity"), Some(AgentHost::Antigravity));
        assert_eq!(AgentHost::parse("agy"), Some(AgentHost::Antigravity));
        assert_eq!(AgentHost::parse("claude-code"), Some(AgentHost::Claude));
        assert_eq!(AgentHost::parse("codex"), Some(AgentHost::Codex));
        assert_eq!(AgentHost::parse("copilot-cli"), Some(AgentHost::Copilot));
        assert_eq!(AgentHost::parse("opencode"), Some(AgentHost::OpenCode));
        assert_eq!(AgentHost::parse("cursor"), Some(AgentHost::Cursor));
        assert_eq!(AgentHost::parse("grok"), Some(AgentHost::Grok));
        assert_eq!(AgentHost::parse("unknown"), None);

        assert_eq!(HostFilter::parse("all"), Some(HostFilter::All));
        assert_eq!(
            HostFilter::parse("claude"),
            Some(HostFilter::Single(AgentHost::Claude))
        );
        assert!(HostFilter::All.matches(AgentHost::Grok));
        assert!(!HostFilter::Single(AgentHost::Claude).matches(AgentHost::Codex));

        assert_eq!(canonicalize_tool_name("run_command"), CanonicalToolKind::Shell);
        assert_eq!(canonicalize_tool_name("PowerShell"), CanonicalToolKind::Shell);
        assert_eq!(canonicalize_tool_name("view_file"), CanonicalToolKind::Read);
        assert_eq!(
            canonicalize_tool_name("multi_replace_file_content"),
            CanonicalToolKind::Edit
        );
        assert_eq!(canonicalize_tool_name("MultiEdit"), CanonicalToolKind::Edit);
        assert_eq!(canonicalize_tool_name("write_to_file"), CanonicalToolKind::Write);
        assert_eq!(canonicalize_tool_name("grep_search"), CanonicalToolKind::Grep);
        assert_eq!(canonicalize_tool_name("find_by_name"), CanonicalToolKind::Glob);
        assert_eq!(
            canonicalize_tool_name("mcp__github__search_code"),
            CanonicalToolKind::Mcp("github".to_string())
        );
        assert_eq!(
            canonicalize_tool_name("custom_tool"),
            CanonicalToolKind::Other("custom_tool".to_string())
        );
    }

    #[test]
    fn antigravity_incremental_cursor_handles_partial_lines_and_malformed_jsonl() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("transcript_full.jsonl");

        // Chunk 1: RUNNING (ignored), PLANNER_RESPONSE + MODEL (paired), plus an incomplete trailing line.
        let chunk1 = concat!(
            "{\"type\":\"SYSTEM\",\"step_index\":0,\"content\":\"init\"}\n",
            "{\"type\":\"RUNNING\",\"step_index\":1}\n",
            "{malformed json line\n",
            "{\"type\":\"PLANNER_RESPONSE\",\"step_index\":2,\"tool_calls\":[{\"id\":\"c1\",\"name\":\"run_command\",\"args\":{\"CommandLine\":\"cargo test\",\"Cwd\":\"/repo\"}}]}\n",
            "{\"type\":\"MODEL\",\"step_index\":3,\"tool_call_id\":\"c1\",\"status\":\"ERROR\",\"content\":\"Command exited with code 101\"}\n",
            "{\"type\":\"PLANNER_RESPONSE\",\"step_index\":4,\"tool_calls\":[{\"id\":\"c2\",\"name\":\"read_file\",\"args\":{\"AbsolutePath\":\"/repo/src/lib.rs\"}}]}"
        );
        std::fs::write(&path, chunk1).unwrap();

        let delta1 = antigravity::read_incremental(&path, 0, -1, false).unwrap();
        assert_eq!(delta1.items.len(), 1);
        assert_eq!(delta1.items[0].canonical_kind, CanonicalToolKind::Shell);
        assert_eq!(delta1.items[0].command.as_deref(), Some("cargo test"));
        assert_eq!(delta1.items[0].exit_code, Some(101));
        assert!(delta1.items[0].is_error);
        assert_eq!(delta1.last_step_index, 3);
        assert!(delta1.next_offset < chunk1.len() as u64);

        // Append newline + MODEL result for step 4 + FINISH.
        let mut f = std::fs::OpenOptions::new().append(true).open(&path).unwrap();
        writeln!(f).unwrap();
        writeln!(
            f,
            "{{\"type\":\"MODEL\",\"step_index\":5,\"tool_call_id\":\"c2\",\"status\":\"DONE\",\"content\":\"ok\"}}"
        )
        .unwrap();
        writeln!(f, "{{\"type\":\"FINISH\",\"step_index\":6}}").unwrap();

        let delta2 =
            antigravity::read_incremental(&path, delta1.next_offset, delta1.last_step_index, true)
                .unwrap();
        assert_eq!(delta2.items.len(), 1);
        assert_eq!(delta2.items[0].canonical_kind, CanonicalToolKind::Read);
        assert_eq!(delta2.items[0].file_paths, vec!["/repo/src/lib.rs"]);
        assert!(!delta2.items[0].is_error);
        assert_eq!(delta2.last_step_index, 6);
    }

    #[test]
    fn antigravity_full_session_parses_usage_and_prompts() {
        let dir = TempDir::new().unwrap();
        let logs = dir
            .path()
            .join(".gemini")
            .join("antigravity-cli")
            .join("brain")
            .join("sess-42")
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&logs).unwrap();
        let path = logs.join("transcript.jsonl");
        let content = concat!(
            "{\"type\":\"USER_INPUT\",\"cwd\":\"/workspace/kite\"}\n",
            "{\"type\":\"PLANNER_RESPONSE\",\"model\":\"gemini-4-hydrogen\",\"tool_calls\":[{\"name\":\"edit_file\",\"args\":{\"TargetFile\":\"src/main.rs\"}}],\"usage\":{\"input_tokens\":1200,\"cache_read_tokens\":800,\"output_tokens\":150}}\n",
            "{\"type\":\"GENERIC\",\"status\":\"INVALID\",\"content\":\"bad edit\"}\n"
        );
        std::fs::write(&path, content).unwrap();

        assert_eq!(detect_host_from_path(&path), Some(AgentHost::Antigravity));
        let trace = parse_session_trace(AgentHost::Antigravity, &path).unwrap();
        assert_eq!(trace.session_id, "sess-42");
        assert_eq!(trace.prompts, 1);
        assert_eq!(trace.model.as_deref(), Some("gemini-4-hydrogen"));
        assert_eq!(trace.tool_calls.len(), 1);
        assert_eq!(trace.tool_calls[0].canonical_kind, CanonicalToolKind::Edit);
        assert!(trace.tool_calls[0].is_error);
        let usage = trace.usage.unwrap();
        assert_eq!(usage.input_tokens, 1200);
        assert_eq!(usage.cache_read_input_tokens, 800);
        assert_eq!(usage.output_tokens, 150);
    }

    #[test]
    fn claude_pairs_tool_use_and_splits_1h_cache_creation() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("claude-sess.jsonl");
        let content = concat!(
            "{\"type\":\"system\",\"subtype\":\"init\",\"sessionId\":\"c-1\",\"cwd\":\"/repo\",\"tools\":[{\"name\":\"Bash\",\"description\":\"Run shell\"},\"Read\"]}\n",
            "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":\"Fix the tests\"}}\n",
            "{\"type\":\"assistant\",\"message\":{\"role\":\"assistant\",\"model\":\"claude-sonnet-4\",\"usage\":{\"input_tokens\":500,\"cache_read_input_tokens\":4000,\"cache_creation_input_tokens\":1200,\"cache_creation\":{\"ephemeral_1h_input_tokens\":900},\"output_tokens\":200},\"content\":[{\"type\":\"tool_use\",\"id\":\"tu_1\",\"name\":\"Bash\",\"input\":{\"command\":\"cargo test\"}}]}}\n",
            "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"tu_1\",\"content\":[{\"type\":\"text\",\"text\":\"test failed\"}],\"is_error\":true}]}}\n",
            "bad json line\n"
        );
        std::fs::write(&path, content).unwrap();

        let trace = parse_session_trace(AgentHost::Claude, &path).unwrap();
        assert_eq!(trace.session_id, "c-1");
        assert_eq!(trace.prompts, 1);
        assert_eq!(trace.tool_catalog.len(), 2);
        assert_eq!(trace.tool_calls.len(), 1);
        assert_eq!(trace.tool_calls[0].canonical_kind, CanonicalToolKind::Shell);
        assert!(trace.tool_calls[0].is_error);
        assert_eq!(trace.tool_calls[0].output_text.as_deref(), Some("test failed"));

        let usage = trace.usage.unwrap();
        assert_eq!(usage.input_tokens, 500);
        assert_eq!(usage.cache_read_input_tokens, 4000);
        assert_eq!(usage.cache_creation_1h_input_tokens, 900);
        assert_eq!(usage.cache_creation_5m_input_tokens, 300);
        assert_eq!(usage.output_tokens, 200);
    }

    #[test]
    fn codex_parses_rollout_apply_patch_and_capability_usage() {
        let dir = TempDir::new().unwrap();
        let path = dir.path().join("rollout-2026-12-10.jsonl");
        let content = concat!(
            "{\"type\":\"session_meta\",\"payload\":{\"id\":\"codex-99\",\"cwd\":\"/repo\"}}\n",
            "{\"type\":\"turn_context\",\"payload\":{\"model\":\"gpt-5.3-codex\",\"cwd\":\"/repo\"}}\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"user_message\",\"message\":\"Run tests\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"call_id\":\"k1\",\"name\":\"exec_command\",\"arguments\":\"{\\\"cmd\\\":\\\"cargo test\\\"}\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call_output\",\"call_id\":\"k1\",\"output\":\"Command exited with code 0\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"custom_tool_call\",\"call_id\":\"k2\",\"name\":\"apply_patch\",\"input\":\"*** Begin Patch\\n*** Update File: src/lib.rs\\n*** End Patch\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"call_id\":\"k3\",\"name\":\"spawn_agent\",\"arguments\":\"{}\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"call_id\":\"k4\",\"name\":\"update_plan\",\"arguments\":\"{}\"}}\n",
            "{\"type\":\"response_item\",\"payload\":{\"type\":\"function_call\",\"call_id\":\"k5\",\"name\":\"view_image\",\"arguments\":\"{}\"}}\n",
            "{\"type\":\"event_msg\",\"payload\":{\"type\":\"token_count\",\"info\":{\"total_token_usage\":{\"input_tokens\":2000,\"cached_input_tokens\":1500,\"output_tokens\":300}}}}\n"
        );
        std::fs::write(&path, content).unwrap();

        assert_eq!(detect_host_from_path(&path), Some(AgentHost::Codex));
        let trace = parse_session_trace(AgentHost::Codex, &path).unwrap();
        assert_eq!(trace.session_id, "codex-99");
        assert_eq!(trace.model.as_deref(), Some("gpt-5.3-codex"));
        assert_eq!(trace.prompts, 1);
        assert_eq!(trace.tool_calls.len(), 5);
        assert_eq!(trace.tool_calls[0].canonical_kind, CanonicalToolKind::Shell);
        assert_eq!(trace.tool_calls[0].exit_code, Some(0));
        assert_eq!(trace.tool_calls[1].canonical_kind, CanonicalToolKind::Edit);
        assert_eq!(trace.tool_calls[1].file_paths, vec!["src/lib.rs"]);

        let caps = codex::extract_codex_capability_usage(&trace);
        assert_eq!(caps.collaboration, 1);
        assert_eq!(caps.goals, 1);
        assert_eq!(caps.image_media, 1);

        let usage = trace.usage.unwrap();
        assert_eq!(usage.input_tokens, 2000);
        assert_eq!(usage.cache_read_input_tokens, 1500);
        assert_eq!(usage.output_tokens, 300);
    }

    #[test]
    fn copilot_parses_shell_exit_and_detects_vscode_path() {
        let dir = TempDir::new().unwrap();
        let transcripts = dir
            .path()
            .join("globalStorage")
            .join("github.copilot-chat")
            .join("transcripts");
        std::fs::create_dir_all(&transcripts).unwrap();
        let path = transcripts.join("cop-1.jsonl");
        let content = concat!(
            "{\"type\":\"session.start\",\"data\":{\"sessionId\":\"cop-1\",\"cwd\":\"/repo\",\"model\":\"gpt-5\"}}\n",
            "{\"type\":\"user.message\",\"data\":{\"content\":\"check status\"}}\n",
            "{\"type\":\"tool.execution_start\",\"data\":{\"toolCallId\":\"tc1\",\"toolName\":\"bash\",\"arguments\":{\"command\":\"git status\"}}}\n",
            "{\"type\":\"tool.execution_complete\",\"data\":{\"toolCallId\":\"tc1\",\"success\":false,\"result\":{\"content\":\"<shellId: 3 completed with exit code 2>\"}}}\n",
            "{\"type\":\"assistant.usage\",\"data\":{\"inputTokens\":900,\"cacheReadTokens\":400,\"outputTokens\":100}}\n"
        );
        std::fs::write(&path, content).unwrap();

        assert!(copilot::is_vscode_copilot_chat_path(&path));
        assert_eq!(detect_host_from_path(&path), Some(AgentHost::Copilot));
        assert_eq!(
            copilot::mcp_server_of("github__search_issues", &["github".to_string()]),
            Some("github".to_string())
        );

        let trace = parse_session_trace(AgentHost::Copilot, &path).unwrap();
        assert_eq!(trace.prompts, 1);
        assert_eq!(trace.tool_calls.len(), 1);
        assert_eq!(trace.tool_calls[0].exit_code, Some(2));
        assert!(trace.tool_calls[0].is_error);
        assert_eq!(trace.usage.unwrap().input_tokens, 900);
    }

    #[test]
    fn opencode_and_cursor_and_grok_parse_and_fail_open() {
        let dir = TempDir::new().unwrap();

        // OpenCode 2.x JSON
        let oc_path = dir.path().join("oc.json");
        let oc_json = r#"{
            "info": {"id": "oc-1", "directory": "/repo"},
            "messages": [
                {"info": {"role": "user"}, "parts": []},
                {"info": {"role": "assistant", "modelID": "claude-4", "tokens": {"input": 300, "output": 50, "cache": {"read": 100, "write": 20}}}, "parts": [
                    {"type": "tool", "tool": "bash", "state": {"status": "completed", "input": {"command": "ls"}, "output": "ok", "metadata": {"exit": 0}}}
                ]}
            ]
        }"#;
        std::fs::write(&oc_path, oc_json).unwrap();
        let oc_trace = parse_session_trace(AgentHost::OpenCode, &oc_path).unwrap();
        assert_eq!(oc_trace.session_id, "oc-1");
        assert_eq!(oc_trace.prompts, 1);
        assert_eq!(oc_trace.tool_calls.len(), 1);
        assert_eq!(oc_trace.usage.unwrap().cache_read_input_tokens, 100);

        // OpenCode malformed JSON fails open
        let oc_bad = dir.path().join("oc-bad.json");
        std::fs::write(&oc_bad, "{not valid json").unwrap();
        let oc_bad_trace = parse_session_trace(AgentHost::OpenCode, &oc_bad).unwrap();
        assert_eq!(oc_bad_trace.tool_calls.len(), 0);

        // Cursor JSONL
        let cur_path = dir.path().join("cursor.jsonl");
        let cur_jsonl = concat!(
            "{\"hook_event_name\":\"sessionStart\",\"conversation_id\":\"cur-1\",\"workspace_roots\":[\"/repo\"]}\n",
            "{\"hook_event_name\":\"beforeSubmitPrompt\"}\n",
            "{\"hook_event_name\":\"afterShellExecution\",\"command\":\"npm test\",\"exit_code\":1,\"output\":\"fail\"}\n"
        );
        std::fs::write(&cur_path, cur_jsonl).unwrap();
        let cur_trace = parse_session_trace(AgentHost::Cursor, &cur_path).unwrap();
        assert_eq!(cur_trace.session_id, "cur-1");
        assert_eq!(cur_trace.prompts, 1);
        assert_eq!(cur_trace.tool_calls.len(), 1);
        assert!(cur_trace.tool_calls[0].is_error);

        // Grok JSONL + sibling usage.json
        let grok_dir = dir.path().join("grok-sess");
        std::fs::create_dir_all(&grok_dir).unwrap();
        let grok_path = grok_dir.join("session.jsonl");
        let grok_jsonl = concat!(
            "{\"method\":\"session/update\",\"_meta\":{\"promptIndex\":0},\"params\":{\"sessionId\":\"g-1\",\"cwd\":\"/repo\",\"update\":{\"sessionUpdate\":\"user_message_chunk\"}}}\n",
            "{\"method\":\"session/update\",\"_meta\":{\"promptIndex\":0},\"params\":{\"update\":{\"sessionUpdate\":\"user_message_chunk\"}}}\n",
            "{\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"tool_call\",\"toolCallId\":\"gc1\",\"title\":\"bash\",\"rawInput\":{\"command\":\"echo hi\"}}}}\n",
            "{\"method\":\"session/update\",\"params\":{\"update\":{\"sessionUpdate\":\"tool_call_update\",\"toolCallId\":\"gc1\",\"status\":\"completed\",\"rawOutput\":{\"output\":[104,105,10],\"output_for_prompt\":\"exited with code 0\"}}}}\n"
        );
        std::fs::write(&grok_path, grok_jsonl).unwrap();
        std::fs::write(
            grok_dir.join("usage.json"),
            r#"{"inputTokens":1000,"cachedReadTokens":750,"outputTokens":120,"model":"grok-4"}"#,
        )
        .unwrap();

        let grok_trace = parse_session_trace(AgentHost::Grok, &grok_path).unwrap();
        assert_eq!(grok_trace.session_id, "g-1");
        assert_eq!(grok_trace.prompts, 1);
        assert_eq!(grok_trace.tool_calls.len(), 1);
        assert_eq!(grok_trace.tool_calls[0].output_text.as_deref(), Some("hi\n"));
        assert_eq!(grok_trace.tool_calls[0].exit_code, Some(0));
        let grok_usage = grok_trace.usage.unwrap();
        assert_eq!(grok_usage.input_tokens, 250);
        assert_eq!(grok_usage.cache_read_input_tokens, 750);
    }

    #[test]
    fn discover_host_sessions_finds_all_hosts_and_sorts_newest_first() {
        let home = TempDir::new().unwrap();

        let agy_logs = home
            .path()
            .join(".gemini")
            .join("antigravity-cli")
            .join("brain")
            .join("agy-1")
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&agy_logs).unwrap();
        std::fs::write(agy_logs.join("transcript.jsonl"), "{}\n").unwrap();

        let claude_dir = home.path().join(".claude").join("projects").join("proj-a");
        std::fs::create_dir_all(&claude_dir).unwrap();
        std::fs::write(claude_dir.join("cl-1.jsonl"), "{}\n").unwrap();

        let codex_dir = home.path().join(".codex").join("sessions").join("2026");
        std::fs::create_dir_all(&codex_dir).unwrap();
        std::fs::write(codex_dir.join("rollout-1.jsonl"), "{}\n").unwrap();

        let all = discover_host_sessions(home.path(), HostFilter::All, None);
        assert_eq!(all.len(), 3);

        let only_claude =
            discover_host_sessions(home.path(), HostFilter::Single(AgentHost::Claude), None);
        assert_eq!(only_claude.len(), 1);
        assert_eq!(only_claude[0].host, AgentHost::Claude);
        assert_eq!(only_claude[0].session_id, "cl-1");

        let limited = discover_host_sessions(home.path(), HostFilter::All, Some(2));
        assert_eq!(limited.len(), 2);
    }
}
