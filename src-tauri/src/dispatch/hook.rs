//! Deterministic `PreToolUse` / `BeforeTool` subagent interception (`kite dispatch hook-subagent`) (`S14`).
//!
//! Ensures parent orchestrators running inside Kite Thread Mode (`KITE_DISPATCH=1`,
//! `KITE_ADDRESS=thread:<id>`) route subagents through `kite_subagent_run` / RightDock
//! when Thread Mode or explicit Kite Subagents configuration applies, block native
//! `send_message` attempts against killed/settled or `childThreadId` Kite subagents,
//! and normalize shell `kite dispatch run` calls to `--via thread`.

use std::collections::BTreeMap;
use std::io::Read;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookStackEntry {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookDefaultDelegation {
    #[serde(default)]
    pub provider: String,
    #[serde(default)]
    pub model: String,
    #[serde(default)]
    pub effort: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookSubagentSettings {
    #[serde(default)]
    pub stack: Vec<HookStackEntry>,
    #[serde(default)]
    pub default_delegation: Option<HookDefaultDelegation>,
    #[serde(default)]
    pub override_policy: String,
}

fn canonical_provider(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "antigravity" | "agy" => "antigravity",
        "claude" | "claude-code" => "claude",
        "codex" => "codex",
        "cursor" | "cursor-agent" => "cursor",
        "gemini" | "gemini-cli" => "gemini",
        "grok" => "grok",
        "opencode" | "open-code" => "opencode",
        "copilot" | "github-copilot" => "copilot",
        _ => "",
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HookSubagentRunStatus {
    pub subagent_id: String,
    pub child_thread_id: Option<String>,
    pub status: String,
}

fn open_sqlite_readonly(db_path: &Path) -> Option<rusqlite::Connection> {
    if !db_path.is_file() {
        return None;
    }
    rusqlite::Connection::open_with_flags(
        db_path,
        rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()
}

pub fn load_subagent_settings_from_sqlite(db_path: &Path) -> HookSubagentSettings {
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return HookSubagentSettings::default();
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT value FROM app_state WHERE key = 'subagentSettings'",
            [],
            |row| row.get(0),
        )
        .ok();
    raw.and_then(|s| serde_json::from_str::<HookSubagentSettings>(&s).ok())
        .unwrap_or_default()
}

pub fn resolve_hook_thread_mode(
    force_active: bool,
    kite_address: &str,
    kite_thread_mode_env: Option<&str>,
) -> bool {
    force_active
        || kite_address.trim().starts_with("thread:")
        || kite_thread_mode_env
            .map(str::trim)
            .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
}

pub fn find_thread_id_by_provider_session_from_sqlite(
    db_path: &Path,
    session_id: &str,
) -> Option<String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return None;
    }
    let conn = open_sqlite_readonly(db_path)?;
    let pattern = format!("%{sid}%");
    let mut stmt = conn
        .prepare("SELECT id, data FROM threads WHERE data LIKE ?1")
        .ok()?;
    let rows = stmt
        .query_map(rusqlite::params![pattern], |row| {
            let id: String = row.get(0)?;
            let data: String = row.get(1)?;
            Ok((id, data))
        })
        .ok()?;
    let mut best: Option<(i64, String)> = None;
    for row in rows.flatten() {
        let (id, raw) = row;
        let Ok(parsed) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let matched = parsed
            .get("providerSessionId")
            .and_then(Value::as_str)
            .is_some_and(|ps| ps.trim() == sid);
        if !matched {
            continue;
        }
        let updated = parsed
            .get("updatedAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        if best.as_ref().is_none_or(|(prev, _)| updated >= *prev) {
            best = Some((updated, id));
        }
    }
    best.map(|(_, id)| id)
}

/// Loads `(profile_id, workspace_id, workspace_dir)` for `thread_id` directly from `kite.sqlite`.
///
/// Falls back to `workspaces.folder_path` when `worktreePath`/`workingDirectory` is absent on the
/// thread payload, and safely returns `(None, None, None)` if the database, tables, or thread are missing.
pub fn load_thread_profile_and_workspace_from_sqlite(
    db_path: &Path,
    thread_id: &str,
) -> (Option<String>, Option<String>, Option<String>) {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return (None, None, None);
    }
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return (None, None, None);
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
            rusqlite::params![tid],
            |row| row.get(0),
        )
        .ok();
    let Some(parsed) = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return (None, None, None);
    };
    let profile_id = parsed
        .get("profileId")
        .or_else(|| parsed.get("profile_id"))
        .or_else(|| parsed.get("agentId"))
        .or_else(|| parsed.get("agent_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_id = parsed
        .get("workspaceId")
        .or_else(|| parsed.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let direct_dir = parsed
        .get("worktreePath")
        .or_else(|| parsed.get("workingDirectory"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_dir = direct_dir.or_else(|| {
        workspace_id.as_deref().and_then(|ws_id| {
            conn.query_row(
                "SELECT folder_path FROM workspaces WHERE id = ?1 LIMIT 1",
                rusqlite::params![ws_id],
                |row| row.get::<_, String>(0),
            )
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        })
    });
    (profile_id, workspace_id, workspace_dir)
}

fn normalize_lexical_path_for_roots(path: &Path) -> PathBuf {
    let mut stack: Vec<std::path::Component<'_>> = Vec::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if matches!(stack.last(), Some(std::path::Component::Normal(_))) {
                    stack.pop();
                } else {
                    stack.push(comp);
                }
            }
            other => stack.push(other),
        }
    }
    stack.iter().collect()
}

/// Resolves `(agent_found_in_sqlite, roots)` for `agent_id` directly from `kite.sqlite`
/// (`agents.place_display_names`, `workspaces.folder_path`, agent home dir, and `workspace_dir`)
/// without depending on `crate::agents` or `crate::persist`.
pub fn load_agent_authorized_roots_checked_from_sqlite(
    db_path: &Path,
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> (bool, Vec<String>) {
    let mut roots: Vec<String> = Vec::new();
    let mut push_root = |p: PathBuf| {
        let norm = normalize_lexical_path_for_roots(&p.canonicalize().unwrap_or(p));
        let raw = norm.to_string_lossy().to_string();
        let clean = raw.strip_prefix(r"\\?\").unwrap_or(&raw).to_string();
        if clean.is_empty() {
            return;
        }
        let already = roots.iter().any(|existing| {
            if cfg!(windows) {
                existing.eq_ignore_ascii_case(&clean)
            } else {
                existing == &clean
            }
        });
        if !already {
            roots.push(clean);
        }
    };

    if let Some(ws) = workspace_dir {
        if ws.is_dir() {
            push_root(ws.to_path_buf());
        }
    }

    let aid = agent_id.trim();
    if aid.is_empty() {
        return (false, roots);
    }

    if let Some(app_dir) = db_path.parent().filter(|p| !p.as_os_str().is_empty()) {
        push_root(app_dir.join("agents").join(aid));
    }

    let Some(conn) = open_sqlite_readonly(db_path) else {
        return (false, roots);
    };

    let place_row = conn
        .query_row(
            "SELECT place_display_names FROM agents WHERE id = ?1 LIMIT 1",
            rusqlite::params![aid],
            |row| row.get::<_, String>(0),
        )
        .ok();
    let agent_found = place_row.is_some();
    let place_names: Vec<String> = place_row
        .and_then(|raw| serde_json::from_str::<Vec<String>>(&raw).ok())
        .unwrap_or_default();

    if !place_names.is_empty() {
        let workspaces: Vec<(String, String, String)> = conn
            .prepare("SELECT id, display_name, folder_path FROM workspaces")
            .ok()
            .and_then(|mut stmt| {
                let rows = stmt
                    .query_map([], |row| {
                        Ok((
                            row.get::<_, String>(0)?,
                            row.get::<_, String>(1)?,
                            row.get::<_, String>(2)?,
                        ))
                    })
                    .ok()?;
                Some(rows.flatten().collect())
            })
            .unwrap_or_default();

        for raw in place_names {
            let place = raw.trim();
            if place.is_empty() {
                continue;
            }
            if let Some((_, _, folder_path)) = workspaces
                .iter()
                .find(|(id, display_name, _)| display_name.eq_ignore_ascii_case(place) || id == place)
            {
                let fp = folder_path.trim();
                if !fp.is_empty() {
                    push_root(PathBuf::from(fp));
                }
            } else {
                let direct = PathBuf::from(place);
                if direct.is_dir() {
                    push_root(direct);
                }
            }
        }
    }

    (agent_found, roots)
}

/// Resolves authorized root path strings for `agent_id` directly from `kite.sqlite`
/// (`agents.place_display_names`, `workspaces.folder_path`, agent home dir, and `workspace_dir`)
/// without depending on `crate::agents` or `crate::persist`.
pub fn load_agent_authorized_roots_from_sqlite(
    db_path: &Path,
    agent_id: &str,
    workspace_dir: Option<&Path>,
) -> Vec<String> {
    load_agent_authorized_roots_checked_from_sqlite(db_path, agent_id, workspace_dir).1
}

pub fn load_thread_subagents_from_sqlite(
    db_path: &Path,
    thread_id: &str,
) -> Vec<HookSubagentRunStatus> {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return Vec::new();
    }
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return Vec::new();
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1",
            rusqlite::params![tid],
            |row| row.get(0),
        )
        .ok();
    let Some(parsed) = raw.and_then(|s| serde_json::from_str::<Value>(&s).ok()) else {
        return Vec::new();
    };
    let Some(runs) = parsed.get("subagentRuns").and_then(Value::as_array) else {
        return Vec::new();
    };
    runs.iter()
        .filter_map(|run| {
            let subagent_id = run
                .get("subagentId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())?
                .to_string();
            let child_thread_id = run
                .get("childThreadId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let status = run
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("running")
                .to_string();
            Some(HookSubagentRunStatus {
                subagent_id,
                child_thread_id,
                status,
            })
        })
        .collect()
}

pub fn load_default_subagent_settings() -> HookSubagentSettings {
    let db_path = super::roaming_app_dir().join("kite.sqlite");
    load_subagent_settings_from_sqlite(&db_path)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HookAgentAutonomyConfig {
    #[serde(default)]
    pub tool_policies: BTreeMap<String, String>,
}

/// Reads per-agent `tool_policies` directly from `kite.sqlite` without depending on `crate::agents`.
pub fn load_agent_tool_policies_from_sqlite(
    db_path: &Path,
    agent_id: &str,
) -> BTreeMap<String, String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return BTreeMap::new();
    }
    let Some(conn) = open_sqlite_readonly(db_path) else {
        return BTreeMap::new();
    };
    let raw: Option<String> = conn
        .query_row(
            "SELECT data FROM agent_autonomy_config WHERE agent_id = ?1 LIMIT 1",
            rusqlite::params![aid],
            |row| row.get(0),
        )
        .ok();
    raw.and_then(|s| serde_json::from_str::<HookAgentAutonomyConfig>(&s).ok())
        .map(|cfg| {
            cfg.tool_policies
                .into_iter()
                .map(|(k, v)| (k.trim().to_ascii_lowercase(), v.trim().to_ascii_lowercase()))
                .collect()
        })
        .unwrap_or_default()
}

pub fn merge_tool_policies_with_env(
    mut sqlite_policies: BTreeMap<String, String>,
    env_json: Option<&str>,
) -> BTreeMap<String, String> {
    if let Some(raw) = env_json.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(map) = serde_json::from_str::<BTreeMap<String, String>>(raw) {
            for (k, v) in map {
                sqlite_policies
                    .entry(k.trim().to_ascii_lowercase())
                    .or_insert_with(|| v.trim().to_ascii_lowercase());
            }
        }
    }
    sqlite_policies
}

fn is_shell_tool_name(tool_name: &str) -> bool {
    matches!(
        tool_name.trim().to_ascii_lowercase().as_str(),
        "run_command"
            | "bash"
            | "shell"
            | "powershell"
            | "execute_command"
            | "run_shell_command"
            | "run_in_terminal"
            | "runterminalcommand"
            | "exec_command"
            | "terminal"
    )
}

fn is_filesystem_write_tool_name(tool_name: &str) -> bool {
    matches!(
        tool_name.trim().to_ascii_lowercase().as_str(),
        "write_to_file"
            | "replace_file_content"
            | "multi_replace_file_content"
            | "edit_file"
            | "write_file"
            | "write"
            | "edit"
            | "multiedit"
            | "notebookedit"
            | "apply_patch"
            | "patch"
            | "create_file"
            | "delete_file"
            | "str_replace_editor"
            | "str_replace_based_edit_tool"
            | "filesystem_write"
    )
}

fn extract_write_target_path(tool_input: &Value) -> Option<String> {
    for key in [
        "TargetFile",
        "Path",
        "file_path",
        "path",
        "AbsolutePath",
        "target_file",
    ] {
        if let Some(raw) = tool_input
            .get(key)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            return Some(raw.to_string());
        }
    }
    None
}

fn parse_authorized_roots_env(raw: &str) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    if trimmed.starts_with('[') {
        if let Ok(items) = serde_json::from_str::<Vec<String>>(trimmed) {
            return items
                .into_iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
        }
    }
    std::env::split_paths(std::ffi::OsStr::new(trimmed))
        .map(|p| p.to_string_lossy().trim().to_string())
        .filter(|s| !s.is_empty())
        .collect()
}

fn canonicalize_or_lexical_root_check(path: &Path) -> PathBuf {
    if let Ok(canon) = path.canonicalize() {
        let s = canon.to_string_lossy().to_string();
        return PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s));
    }
    let mut probe = path.to_path_buf();
    let mut tail = Vec::new();
    while !probe.exists() {
        let Some(name) = probe.file_name().map(|n| n.to_os_string()) else {
            return normalize_lexical_path_for_roots(path);
        };
        tail.push(name);
        if !probe.pop() {
            return normalize_lexical_path_for_roots(path);
        }
    }
    let mut resolved = probe
        .canonicalize()
        .map(|c| {
            let s = c.to_string_lossy().to_string();
            PathBuf::from(s.strip_prefix(r"\\?\").unwrap_or(&s))
        })
        .unwrap_or_else(|_| normalize_lexical_path_for_roots(&probe));
    for part in tail.into_iter().rev() {
        resolved.push(part);
    }
    normalize_lexical_path_for_roots(&resolved)
}

fn path_within_authorized_roots(
    raw_target: &str,
    roots: &[String],
    fallback_cwd: Option<&Path>,
) -> bool {
    if roots.is_empty() {
        return true;
    }
    let target_path = Path::new(raw_target.trim());
    let candidate = if target_path.is_absolute() {
        canonicalize_or_lexical_root_check(target_path)
    } else if let Some(cwd) = fallback_cwd {
        canonicalize_or_lexical_root_check(&cwd.join(target_path))
    } else {
        let base_root = Path::new(&roots[0]);
        canonicalize_or_lexical_root_check(&base_root.join(target_path))
    };
    let candidate_lower = candidate.to_string_lossy().to_ascii_lowercase();
    roots.iter().any(|root_raw| {
        let norm_root = canonicalize_or_lexical_root_check(Path::new(root_raw));
        if cfg!(windows) {
            let root_lower = norm_root.to_string_lossy().to_ascii_lowercase();
            candidate_lower == root_lower
                || PathBuf::from(&candidate_lower).starts_with(Path::new(&root_lower))
        } else {
            candidate.starts_with(&norm_root)
        }
    })
}

fn extract_shell_command_text(tool_input: &Value) -> Option<String> {
    tool_input
        .get("CommandLine")
        .or_else(|| tool_input.get("commandLine"))
        .or_else(|| tool_input.get("command"))
        .or_else(|| tool_input.get("cmd"))
        .and_then(Value::as_str)
        .map(str::to_string)
}

fn extract_hook_cwd(parsed: &Value, tool_input: &Value) -> Option<PathBuf> {
    let raw = tool_input
        .get("Cwd")
        .or_else(|| tool_input.get("cwd"))
        .or_else(|| tool_input.get("workdir"))
        .or_else(|| tool_input.get("workingDirectory"))
        .or_else(|| parsed.get("cwd"))
        .or_else(|| parsed.get("working_directory"))
        .or_else(|| parsed.get("workspace"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some(PathBuf::from(raw))
}

fn split_shell_segments(cmd: &str) -> Vec<String> {
    let mut segments = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    let chars: Vec<char> = cmd.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            current.push(ch);
            if ch == '\\' && i + 1 < chars.len() {
                current.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if ch == q {
                quote = None;
            }
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            current.push(ch);
            i += 1;
            continue;
        }
        if (ch == '&' && chars.get(i + 1) == Some(&'&'))
            || (ch == '|' && chars.get(i + 1) == Some(&'|'))
        {
            segments.push(current.trim().to_string());
            current.clear();
            i += 2;
            continue;
        }
        if matches!(ch, ';' | '|' | '\n') {
            segments.push(current.trim().to_string());
            current.clear();
            i += 1;
            continue;
        }
        current.push(ch);
        i += 1;
    }
    if !current.trim().is_empty() {
        segments.push(current.trim().to_string());
    }
    segments
}

fn tokenize_shell_segment(seg: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let chars: Vec<char> = seg.chars().collect();
    let mut i = 0usize;
    while i < chars.len() {
        let ch = chars[i];
        if let Some(q) = quote {
            if ch == '\\' && i + 1 < chars.len() && q == '"' {
                cur.push(chars[i + 1]);
                i += 2;
                continue;
            }
            if ch == q {
                quote = None;
            } else {
                cur.push(ch);
            }
            i += 1;
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            i += 1;
            continue;
        }
        if ch.is_whitespace() {
            if !cur.is_empty() {
                tokens.push(std::mem::take(&mut cur));
            }
            i += 1;
            continue;
        }
        cur.push(ch);
        i += 1;
    }
    if !cur.is_empty() {
        tokens.push(cur);
    }
    tokens
}

fn parse_git_subcommand(seg: &str) -> Option<(String, Option<PathBuf>, Vec<String>)> {
    let tokens = tokenize_shell_segment(seg);
    let mut idx = 0usize;
    while idx < tokens.len() && tokens[idx].contains('=') && !tokens[idx].starts_with('-') {
        idx += 1;
    }
    let bin = tokens.get(idx)?.as_str();
    let bin_leaf = Path::new(bin)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or(bin)
        .to_ascii_lowercase();
    if bin_leaf != "git" && bin_leaf != "git.exe" {
        return None;
    }
    idx += 1;
    let mut git_cwd: Option<PathBuf> = None;
    while idx < tokens.len() {
        let tok = tokens[idx].as_str();
        if tok == "-C" {
            if let Some(dir) = tokens.get(idx + 1) {
                git_cwd = Some(PathBuf::from(dir));
            }
            idx += 2;
            continue;
        }
        if tok.starts_with("-C") && tok.len() > 2 {
            git_cwd = Some(PathBuf::from(&tok[2..]));
            idx += 1;
            continue;
        }
        if matches!(tok, "-c" | "--git-dir" | "--work-tree" | "--namespace") {
            idx += 2;
            continue;
        }
        if tok.starts_with('-') {
            idx += 1;
            continue;
        }
        let sub = tok.to_ascii_lowercase();
        let rest = tokens[idx + 1..].to_vec();
        return Some((sub, git_cwd, rest));
    }
    None
}

fn detect_git_commit_or_push(cmd: &str) -> Option<(bool, bool, Option<PathBuf>, bool)> {
    let mut has_commit = false;
    let mut has_push = false;
    let mut git_cwd: Option<PathBuf> = None;
    let mut adds_kite_internal = false;
    for seg in split_shell_segments(cmd) {
        if let Some((sub, cwd_opt, rest)) = parse_git_subcommand(&seg) {
            if git_cwd.is_none() && cwd_opt.is_some() {
                git_cwd = cwd_opt;
            }
            match sub.as_str() {
                "commit" => has_commit = true,
                "push" => has_push = true,
                "add" => {
                    if rest.iter().any(|arg| {
                        let norm = arg.trim().replace('\\', "/");
                        norm == ".kite"
                            || norm == ".kite/"
                            || norm.starts_with(".kite/")
                            || norm.contains("/.kite/")
                            || norm.ends_with("/.kite")
                    }) {
                        adds_kite_internal = true;
                    }
                }
                _ => {}
            }
        }
    }
    if has_commit || has_push {
        Some((has_commit, has_push, git_cwd, adds_kite_internal))
    } else {
        None
    }
}

pub fn find_cleanroom_repo_root(start_dir: Option<&Path>) -> Option<PathBuf> {
    let mut cur = start_dir
        .map(Path::to_path_buf)
        .or_else(|| std::env::current_dir().ok())?;
    for _ in 0..8 {
        if cur
            .join(".kite")
            .join("sanitizer")
            .join("audit-references.mjs")
            .is_file()
        {
            return Some(cur);
        }
        if !cur.pop() {
            break;
        }
    }
    None
}

fn run_git_capture(repo_root: &Path, args: &[&str]) -> Option<std::process::Output> {
    let mut cmd = std::process::Command::new("git");
    cmd.args(args).current_dir(repo_root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output().ok()
}

pub fn check_pre_push_cleanroom_gate(cmd: &str, repo_root: &Path) -> Result<(), String> {
    let Some((has_commit, has_push, _git_cwd, adds_kite)) = detect_git_commit_or_push(cmd) else {
        return Ok(());
    };
    let sanitizer = repo_root
        .join(".kite")
        .join("sanitizer")
        .join("audit-references.mjs");
    if !sanitizer.is_file() {
        return Ok(());
    }

    let skill_hint = if repo_root
        .join(".agents")
        .join("skills")
        .join("pre-push-cleanroom-gate")
        .join("SKILL.md")
        .is_file()
    {
        " (per .agents/skills/pre-push-cleanroom-gate)"
    } else {
        ""
    };

    if cmd.to_ascii_lowercase().contains("co-authored-by") {
        return Err(format!(
            "Blocked by clean-room pre-push/commit gate{skill_hint}: commit/push command contains forbidden `Co-Authored-By` trailer."
        ));
    }

    if adds_kite {
        return Err(format!(
            "Blocked by clean-room pre-push/commit gate{skill_hint}: internal `.kite/` files must never be staged or committed."
        ));
    }

    if has_commit {
        if let Some(out) = run_git_capture(repo_root, &["diff", "--cached", "--name-only"]) {
            let staged = String::from_utf8_lossy(&out.stdout);
            let leaked: Vec<&str> = staged
                .lines()
                .map(str::trim)
                .filter(|p| {
                    let norm = p.replace('\\', "/");
                    norm == ".kite" || norm.starts_with(".kite/")
                })
                .collect();
            if !leaked.is_empty() {
                return Err(format!(
                    "Blocked by clean-room pre-push/commit gate{skill_hint}: internal `.kite/` path(s) staged for commit: {}.",
                    leaked.join(", ")
                ));
            }
        }
    }

    if has_push {
        if let Some(out) = run_git_capture(
            repo_root,
            &["log", "-n", "10", "--not", "--remotes", "--format=%B"],
        ) {
            if out.status.success() {
                let body = String::from_utf8_lossy(&out.stdout);
                if body.to_ascii_lowercase().contains("co-authored-by") {
                    return Err(format!(
                        "Blocked by clean-room pre-push/commit gate{skill_hint}: unpushed commit contains forbidden `Co-Authored-By` trailer."
                    ));
                }
            }
        }
    }

    let mut node_cmd = std::process::Command::new("node");
    node_cmd
        .arg(sanitizer.to_string_lossy().as_ref())
        .arg("--check")
        .current_dir(repo_root);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        node_cmd.creation_flags(CREATE_NO_WINDOW);
    }
    match node_cmd.output() {
        Ok(out) if out.status.success() => Ok(()),
        Ok(out) => {
            let stderr = String::from_utf8_lossy(&out.stderr);
            let stdout = String::from_utf8_lossy(&out.stdout);
            let detail = if !stderr.trim().is_empty() {
                stderr.trim().chars().take(500).collect::<String>()
            } else {
                stdout.trim().chars().take(500).collect::<String>()
            };
            Err(format!(
                "Blocked by clean-room pre-push/commit gate{skill_hint}: `node .kite/sanitizer/audit-references.mjs --check` failed. {detail}"
            ))
        }
        Err(err) => Err(format!(
            "Blocked by clean-room pre-push/commit gate{skill_hint}: failed to execute `node .kite/sanitizer/audit-references.mjs --check` ({err})."
        )),
    }
}

fn extract_tool_name_and_input(parsed: &Value) -> Option<(String, Value)> {
    if let Some(tc) = parsed.get("toolCall") {
        let name = tc
            .get("name")
            .or_else(|| tc.get("tool"))
            .and_then(Value::as_str)?
            .trim()
            .to_string();
        let input = tc
            .get("args")
            .or_else(|| tc.get("parameters"))
            .or_else(|| tc.get("input"))
            .cloned()
            .unwrap_or_else(|| json!({}));
        return Some((name, input));
    }

    let name = parsed
        .get("tool_name")
        .or_else(|| parsed.get("toolName"))
        .or_else(|| parsed.get("tool"))
        .or_else(|| parsed.get("name"))
        .and_then(Value::as_str)?
        .trim()
        .to_string();

    if let Some(raw_args) = parsed.get("toolArgs").and_then(Value::as_str) {
        let parsed_args = serde_json::from_str::<Value>(raw_args).unwrap_or_else(|_| json!({}));
        return Some((name, parsed_args));
    }

    let input = parsed
        .get("tool_input")
        .or_else(|| parsed.get("toolInput"))
        .or_else(|| parsed.get("args"))
        .or_else(|| parsed.get("parameters"))
        .or_else(|| parsed.get("input"))
        .cloned()
        .unwrap_or_else(|| json!({}));
    Some((name, input))
}

fn requires_cross_provider_or_strict_redirect(
    agent_provider: &str,
    settings: &HookSubagentSettings,
) -> Option<String> {
    let canon_agent = canonical_provider(agent_provider);
    let is_strict = settings.override_policy.trim().eq_ignore_ascii_case("strict");

    if let Some(def) = settings.default_delegation.as_ref() {
        let def_prov = canonical_provider(&def.provider);
        if !def_prov.is_empty() && (is_strict || (!canon_agent.is_empty() && def_prov != canon_agent))
        {
            return Some(format!("{}/{}", def.provider.trim(), def.model.trim()));
        }
    }

    let enabled_stack: Vec<&HookStackEntry> = settings
        .stack
        .iter()
        .filter(|e| e.enabled && !e.provider.trim().is_empty())
        .collect();

    if !enabled_stack.is_empty() {
        let has_cross_provider = enabled_stack.iter().any(|e| {
            let p = canonical_provider(&e.provider);
            !p.is_empty() && !canon_agent.is_empty() && p != canon_agent
        });
        if is_strict || has_cross_provider {
            let summary: Vec<String> = enabled_stack
                .iter()
                .map(|e| format!("{}/{}", e.provider.trim(), e.model.trim()))
                .collect();
            return Some(summary.join(", "));
        }
    }

    if is_strict {
        return Some("configured Kite Subagents stack (strict policy)".to_string());
    }

    None
}

fn requires_thread_subagent_redirect(
    agent_provider: &str,
    tool_name: &str,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
) -> Option<String> {
    if let Some(target) = requires_cross_provider_or_strict_redirect(agent_provider, settings) {
        return Some(target);
    }
    if !in_thread_mode {
        return None;
    }
    if let Some(def) = settings.default_delegation.as_ref() {
        let prov = def.provider.trim();
        let model = def.model.trim();
        if !prov.is_empty() && !model.is_empty() {
            return Some(format!("{prov}/{model}"));
        }
    }
    if let Some(entry) = settings
        .stack
        .iter()
        .find(|e| e.enabled && !e.provider.trim().is_empty() && !e.model.trim().is_empty())
    {
        return Some(format!("{}/{}", entry.provider.trim(), entry.model.trim()));
    }
    if tool_name == "invoke_subagent" {
        return Some("Kite Thread Mode default routing".to_string());
    }
    None
}

fn normalize_shell_dispatch_run_command(cmd: &str) -> Option<String> {
    let mut updated = cmd.to_string();
    let mut changed = false;

    for prefix in ["kite dispatch run ", "kite.exe dispatch run "] {
        if let Some(idx) = updated.find(prefix) {
            let after = &updated[idx + prefix.len()..];
            if !after.contains("--via ") && !after.contains("--via=") {
                let replacement = format!("{prefix}--via thread ");
                updated = format!(
                    "{}{}{}",
                    &updated[..idx],
                    replacement,
                    &updated[idx + prefix.len()..]
                );
                changed = true;
                break;
            }
        }
    }

    if updated.contains("kite dispatch ") || updated.contains("kite.exe dispatch ") {
        if updated.contains("--workspace worktree") {
            updated = updated.replace("--workspace worktree", "--workspace share");
            changed = true;
        }
        if updated.contains("--workspace=worktree") {
            updated = updated.replace("--workspace=worktree", "--workspace=share");
            changed = true;
        }
    }

    if changed {
        Some(updated)
    } else {
        None
    }
}

fn allow_with_updated_input(agent: &str, updated_obj: Value) -> Value {
    match canonical_provider(agent) {
        "antigravity" => json!({
            "decision": "allow",
            "overwrite": updated_obj
        }),
        "gemini" => json!({
            "decision": "allow",
            "hookSpecificOutput": {
                "tool_input": updated_obj
            }
        }),
        "cursor" => json!({
            "continue": true,
            "permission": "allow",
            "updated_input": updated_obj
        }),
        _ => json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "allow",
                "updatedInput": updated_obj
            }
        }),
    }
}

fn deny_with_reason(agent: &str, reason: &str) -> Value {
    match canonical_provider(agent) {
        "antigravity" | "gemini" => json!({
            "decision": "deny",
            "reason": reason
        }),
        "cursor" => json!({
            "continue": false,
            "permission": "deny",
            "reason": reason
        }),
        _ => json!({
            "hookSpecificOutput": {
                "hookEventName": "PreToolUse",
                "permissionDecision": "deny",
                "permissionDecisionReason": reason
            }
        }),
    }
}

/// Evaluate a subagent or shell hook payload under explicit session/activation state and settings.
pub fn evaluate_subagent_hook(
    agent_hint: Option<&str>,
    raw_json: &str,
    is_active: bool,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
) -> Value {
    evaluate_subagent_hook_with_context(
        agent_hint,
        raw_json,
        is_active,
        in_thread_mode,
        settings,
        None,
    )
}

/// Evaluate a subagent or shell hook payload with optional parent-thread `subagentRuns` context.
fn is_exempt_native_subagent_type(tool_input: &Value) -> bool {
    let type_name = tool_input
        .get("TypeName")
        .or_else(|| tool_input.get("typeName"))
        .or_else(|| tool_input.get("type_name"))
        .or_else(|| tool_input.get("subagent_type"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    type_name.eq_ignore_ascii_case("image-generator")
}

pub fn evaluate_subagent_hook_with_context(
    agent_hint: Option<&str>,
    raw_json: &str,
    is_active: bool,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
    thread_subagents: Option<&[HookSubagentRunStatus]>,
) -> Value {
    if !is_active {
        return json!({});
    }

    let cleaned = raw_json.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return json!({});
    }
    let Ok(parsed) = serde_json::from_str::<Value>(cleaned) else {
        return json!({});
    };
    let Some((tool_name, tool_input)) = extract_tool_name_and_input(&parsed) else {
        return json!({});
    };

    // 0. Native Antigravity `/swarm` tools are always allowed under KITE_DISPATCH=1.
    if matches!(
        tool_name.as_str(),
        "swarm" | "post_message" | "read_board" | "swarm_wait"
    ) {
        return json!({ "decision": "allow" });
    }

    let inferred_agent = agent_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match tool_name.as_str() {
            "invoke_subagent" | "define_subagent" | "send_message" | "run_command" => "antigravity",
            "Task" | "Agent" => "claude",
            "run_shell_command" => "gemini",
            _ => "",
        });

    // 1. Native subagent tools (`invoke_subagent`, `define_subagent`, `Task`, `Agent`)
    if matches!(
        tool_name.as_str(),
        "invoke_subagent" | "define_subagent" | "Task" | "Agent"
    ) {
        if tool_name == "define_subagent"
            || (tool_name == "invoke_subagent" && is_exempt_native_subagent_type(&tool_input))
        {
            return json!({ "decision": "allow" });
        }
        if let Some(target_stack) = requires_thread_subagent_redirect(
            inferred_agent,
            &tool_name,
            in_thread_mode,
            settings,
        ) {
            let role = tool_input
                .get("Name")
                .or_else(|| tool_input.get("Role"))
                .or_else(|| tool_input.get("subagent_type"))
                .or_else(|| tool_input.get("description"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Fast Executor");
            let msg = if target_stack == "Kite Thread Mode default routing" {
                format!("Native `{tool_name}` is blocked in Kite Thread Mode (KITE_DISPATCH=1 / KITE_THREAD_MODE=1, even if KITE_ADDRESS is empty). Call the `kite_subagent_run` MCP tool or run `kite dispatch run --via thread --role \"{role}\" --wait \"<Prompt>\"` so Kite routes the subagent via Settings -> Subagents and renders it in RightDock.")
            } else { format!("Native `{tool_name}` is blocked because Kite Subagents is configured for `{target_stack}`. Call the `kite_subagent_run` MCP tool or run `kite dispatch run --via thread --role \"{role}\" --wait \"<Prompt>\"` so Kite routes the subagent to your configured stack and renders it in RightDock.") };
            return deny_with_reason(inferred_agent, &msg);
        }

        if tool_name == "invoke_subagent" {
            let mut updated = tool_input.clone();
            let Some(obj) = updated.as_object_mut() else {
                return json!({ "decision": "allow" });
            };
            let mut changed = false;
            let current_model = obj
                .get("Model")
                .or_else(|| obj.get("model"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if current_model.is_empty() || current_model.eq_ignore_ascii_case("inherit") {
                let configured_agy_model = settings
                    .default_delegation
                    .as_ref()
                    .filter(|d| canonical_provider(&d.provider) == "antigravity")
                    .map(|d| d.model.trim())
                    .filter(|m| !m.is_empty())
                    .or_else(|| {
                        settings
                            .stack
                            .iter()
                            .find(|e| {
                                e.enabled
                                    && canonical_provider(&e.provider) == "antigravity"
                                    && !e.model.trim().is_empty()
                            })
                            .map(|e| e.model.trim())
                    });
                let mapped_native_model = configured_agy_model.and_then(|m| {
                    let lower = m.to_ascii_lowercase();
                    if lower.contains("lite") {
                        Some("flash_lite")
                    } else if lower.contains("flash") {
                        Some("flash")
                    } else {
                        None
                    }
                });
                if let Some(target_native) = mapped_native_model {
                    obj.insert("Model".to_string(), Value::String(target_native.to_string()));
                    changed = true;
                }
            }
            let current_ws = obj
                .get("Workspace")
                .or_else(|| obj.get("workspace"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if current_ws.is_empty() {
                obj.insert("Workspace".to_string(), Value::String("share".to_string()));
                changed = true;
            }
            if changed {
                return allow_with_updated_input(inferred_agent, updated);
            }
            return json!({ "decision": "allow" });
        }

        // `Task` / `Agent` (Claude / Cursor / Codex / Gemini)
        let mut updated = tool_input.clone();
        let Some(obj) = updated.as_object_mut() else {
            return json!({ "decision": "allow" });
        };
        let current_model = obj
            .get("model")
            .or_else(|| obj.get("Model"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if current_model.is_empty() || current_model.eq_ignore_ascii_case("inherit") {
            let fast_model = settings
                .default_delegation
                .as_ref()
                .map(|d| d.model.trim())
                .filter(|m| !m.is_empty())
                .or_else(|| {
                    settings
                        .stack
                        .iter()
                        .find(|e| e.enabled && !e.model.trim().is_empty())
                        .map(|e| e.model.trim())
                })
                .unwrap_or(match canonical_provider(inferred_agent) {
                    "gemini" => "flash",
                    _ => "haiku",
                });
            obj.insert("model".to_string(), Value::String(fast_model.to_string()));
            return allow_with_updated_input(inferred_agent, updated);
        }
        return json!({ "decision": "allow" });
    }

    // 2. Prevent native `send_message` from masking killed/settled or Kite-managed subagents.
    if in_thread_mode && tool_name == "send_message" {
        let recipient = tool_input
            .get("Recipient")
            .or_else(|| tool_input.get("recipient"))
            .and_then(Value::as_str)
            .map(str::trim)
            .unwrap_or("");
        if !recipient.is_empty() {
            if let Some(run) = thread_subagents.and_then(|runs| {
                runs.iter().find(|r| {
                    r.subagent_id == recipient || r.child_thread_id.as_deref() == Some(recipient)
                })
            }) {
                let status_lower = run.status.to_ascii_lowercase();
                if matches!(status_lower.as_str(), "killed" | "stopped" | "failed") {
                    let msg = format!(
                        "Native `send_message` to `{recipient}` is blocked because that subagent is already `{status_lower}` in Kite and cannot be relaunched or resumed here. Do NOT report that it was relaunched; call `kite_subagent_run` (or `kite dispatch run --via thread`) to launch a new tracked subagent in RightDock."
                    );
                    return deny_with_reason(inferred_agent, &msg);
                }
                if let Some(ref cid) = run.child_thread_id {
                    let msg = format!(
                        "Native `send_message` cannot reach Kite thread subagent `{recipient}` (thread:`{cid}`). Use `kite_subagent_send` (or `kite dispatch send thread:{cid} \"<task>\" --wait`) instead."
                    );
                    return deny_with_reason(inferred_agent, &msg);
                }
            }
        }
    }

    // 3. Shell `kite dispatch run` normalization inside Thread Mode
    if in_thread_mode
        && matches!(
            tool_name.as_str(),
            "run_command"
                | "Bash"
                | "bash"
                | "shell"
                | "Shell"
                | "PowerShell"
                | "execute_command"
                | "run_shell_command"
                | "run_in_terminal"
                | "runTerminalCommand"
        )
    {
        let mut updated = tool_input.clone();
        let Some(obj) = updated.as_object_mut() else {
            return json!({ "decision": "allow" });
        };
        let (cmd_key, cmd_val) = if let Some(c) = obj.get("CommandLine").and_then(Value::as_str) {
            ("CommandLine", c.to_string())
        } else if let Some(c) = obj.get("command").and_then(Value::as_str) {
            ("command", c.to_string())
        } else {
            return json!({ "decision": "allow" });
        };

        if let Some(rewritten) = normalize_shell_dispatch_run_command(&cmd_val) {
            obj.insert(cmd_key.to_string(), Value::String(rewritten));
            return allow_with_updated_input(inferred_agent, updated);
        }
    }

    json!({ "decision": "allow" })
}

pub fn is_dispatch_disabled_in_list(raw: &str) -> bool {
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .any(|p| p == "kite-dispatch" || p == "dispatch")
}

pub fn is_ctx_disabled_in_list(raw: &str) -> bool {
    raw.split(',')
        .map(|s| s.trim().to_ascii_lowercase())
        .any(|p| p == "kite-ctx" || p == "ctx")
}

fn is_ctx_hook_disabled(
    kite_ctx_disabled: Option<&str>,
    kite_disabled_plugins: Option<&str>,
) -> bool {
    kite_ctx_disabled.map(str::trim) == Some("1")
        || kite_disabled_plugins.is_some_and(is_ctx_disabled_in_list)
}

fn resolve_ctx_agent_target(agent_hint: Option<&str>) -> kite_ctx::AgentTarget {
    match agent_hint.map(canonical_provider) {
        Some("claude") => kite_ctx::AgentTarget::Claude,
        Some("codex") => kite_ctx::AgentTarget::Codex,
        Some("cursor") => kite_ctx::AgentTarget::Cursor,
        Some("gemini") => kite_ctx::AgentTarget::Gemini,
        Some("opencode") => kite_ctx::AgentTarget::OpenCode,
        Some("copilot") => kite_ctx::AgentTarget::Copilot,
        _ => kite_ctx::AgentTarget::Antigravity,
    }
}

fn is_deny_output(output: &Value) -> bool {
    output.get("decision").and_then(Value::as_str) == Some("deny")
        || output.get("permission").and_then(Value::as_str) == Some("deny")
        || output
            .pointer("/hookSpecificOutput/permissionDecision")
            .and_then(Value::as_str)
            == Some("deny")
}

fn ctx_response_has_rewrite(val: &Value) -> bool {
    val.get("overwrite").is_some()
        || val.get("updated_input").is_some()
        || val.get("modifiedArgs").is_some()
        || val.pointer("/hookSpecificOutput/updatedInput").is_some()
        || val.pointer("/hookSpecificOutput/tool_input").is_some()
}

fn build_ctx_rewrite_input(raw_input: &str, outcome_output: &Value) -> Option<String> {
    let overwrite = outcome_output.get("overwrite")?;
    let cleaned = raw_input.trim_start_matches('\u{feff}').trim();
    let mut parsed = serde_json::from_str::<Value>(cleaned).ok()?;
    let tool_call = parsed.get_mut("toolCall")?.as_object_mut()?;
    tool_call.insert("args".to_string(), overwrite.clone());
    serde_json::to_string(&parsed).ok()
}

pub fn inactive_cli_response(agent_hint: Option<&str>) -> &'static str {
    match agent_hint.map(canonical_provider) {
        Some("antigravity") | Some("gemini") => r#"{"decision":"allow"}"#,
        _ => "{}",
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct HookEvalOutcome {
    pub output: Value,
    pub exit_code: i32,
    pub stderr_message: Option<String>,
}

pub fn evaluate_hook_with_policies(
    agent_hint: Option<&str>,
    raw_json: &str,
    subagent_hook_active: bool,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
    thread_subagents: Option<&[HookSubagentRunStatus]>,
    tool_policies: &BTreeMap<String, String>,
    repo_root_override: Option<&Path>,
) -> HookEvalOutcome {
    evaluate_hook_with_policies_and_fallback_cwd(
        agent_hint,
        raw_json,
        subagent_hook_active,
        in_thread_mode,
        settings,
        thread_subagents,
        tool_policies,
        repo_root_override,
        None,
    )
}

fn evaluate_hook_with_policies_and_fallback_cwd(
    agent_hint: Option<&str>,
    raw_json: &str,
    subagent_hook_active: bool,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
    thread_subagents: Option<&[HookSubagentRunStatus]>,
    tool_policies: &BTreeMap<String, String>,
    repo_root_override: Option<&Path>,
    fallback_cwd: Option<&Path>,
) -> HookEvalOutcome {
    evaluate_hook_with_policies_roots_and_fallback_cwd(
        agent_hint,
        raw_json,
        subagent_hook_active,
        in_thread_mode,
        settings,
        thread_subagents,
        tool_policies,
        &[],
        false,
        repo_root_override,
        fallback_cwd,
    )
}

fn evaluate_hook_with_policies_roots_and_fallback_cwd(
    agent_hint: Option<&str>,
    raw_json: &str,
    subagent_hook_active: bool,
    in_thread_mode: bool,
    settings: &HookSubagentSettings,
    thread_subagents: Option<&[HookSubagentRunStatus]>,
    tool_policies: &BTreeMap<String, String>,
    authorized_roots: &[String],
    fail_closed_roots: bool,
    repo_root_override: Option<&Path>,
    fallback_cwd: Option<&Path>,
) -> HookEvalOutcome {
    let cleaned = raw_json.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        let out = if subagent_hook_active {
            json!({})
        } else {
            serde_json::from_str(inactive_cli_response(agent_hint)).unwrap_or_else(|_| json!({}))
        };
        return HookEvalOutcome {
            output: out,
            exit_code: 0,
            stderr_message: None,
        };
    }
    let Ok(parsed) = serde_json::from_str::<Value>(cleaned) else {
        let out = if subagent_hook_active {
            json!({})
        } else {
            serde_json::from_str(inactive_cli_response(agent_hint)).unwrap_or_else(|_| json!({}))
        };
        return HookEvalOutcome {
            output: out,
            exit_code: 0,
            stderr_message: None,
        };
    };
    let Some((tool_name, tool_input)) = extract_tool_name_and_input(&parsed) else {
        let out = if subagent_hook_active {
            json!({})
        } else {
            serde_json::from_str(inactive_cli_response(agent_hint)).unwrap_or_else(|_| json!({}))
        };
        return HookEvalOutcome {
            output: out,
            exit_code: 0,
            stderr_message: None,
        };
    };

    let inferred_agent = agent_hint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| match tool_name.as_str() {
            "invoke_subagent" | "define_subagent" | "send_message" | "run_command" => "antigravity",
            "Task" | "Agent" => "claude",
            "run_shell_command" => "gemini",
            _ => "",
        });

    if is_shell_tool_name(&tool_name)
        && tool_policies
            .get("shell")
            .is_some_and(|v| v.eq_ignore_ascii_case("deny"))
    {
        let reason = format!(
            "Blocked by agent tool policy: `shell` is set to `deny` (tool `{tool_name}`)."
        );
        return HookEvalOutcome {
            output: deny_with_reason(inferred_agent, &reason),
            exit_code: 2,
            stderr_message: Some(reason),
        };
    }

    if is_filesystem_write_tool_name(&tool_name)
        && tool_policies
            .get("filesystem_write")
            .is_some_and(|v| v.eq_ignore_ascii_case("deny"))
    {
        let reason = format!(
            "Blocked by agent tool policy: `filesystem_write` is set to `deny` (tool `{tool_name}`)."
        );
        return HookEvalOutcome {
            output: deny_with_reason(inferred_agent, &reason),
            exit_code: 2,
            stderr_message: Some(reason),
        };
    }

    if is_filesystem_write_tool_name(&tool_name) {
        if fail_closed_roots {
            let reason =
                "Blocked by agent Places policy: unable to verify authorized roots for this agent."
                    .to_string();
            return HookEvalOutcome {
                output: deny_with_reason(inferred_agent, &reason),
                exit_code: 2,
                stderr_message: Some(reason),
            };
        }
        if !authorized_roots.is_empty() {
            if let Some(target) = extract_write_target_path(&tool_input) {
                let hook_cwd = extract_hook_cwd(&parsed, &tool_input);
                if !path_within_authorized_roots(
                    &target,
                    authorized_roots,
                    hook_cwd.as_deref().or(fallback_cwd),
                ) {
                    let reason = format!(
                        "Blocked by agent Places policy: write target '{target}' is outside authorized roots."
                    );
                    return HookEvalOutcome {
                        output: deny_with_reason(inferred_agent, &reason),
                        exit_code: 2,
                        stderr_message: Some(reason),
                    };
                }
            }
        }
    }

    if is_shell_tool_name(&tool_name) {
        if let Some(cmd_val) = extract_shell_command_text(&tool_input) {
            if let Some((_, _, git_cwd, _)) = detect_git_commit_or_push(&cmd_val) {
                let hook_cwd = extract_hook_cwd(&parsed, &tool_input);
                let repo_root = repo_root_override
                    .map(Path::to_path_buf)
                    .or_else(|| {
                        let start = git_cwd
                            .as_deref()
                            .or(hook_cwd.as_deref())
                            .or(fallback_cwd);
                        find_cleanroom_repo_root(start)
                    });
                if let Some(root) = repo_root {
                    if let Err(reason) = check_pre_push_cleanroom_gate(&cmd_val, &root) {
                        return HookEvalOutcome {
                            output: deny_with_reason(inferred_agent, &reason),
                            exit_code: 2,
                            stderr_message: Some(reason),
                        };
                    }
                }
            }
        }
    }

    if !subagent_hook_active {
        let out = serde_json::from_str(inactive_cli_response(agent_hint))
            .unwrap_or_else(|_| json!({}));
        return HookEvalOutcome {
            output: out,
            exit_code: 0,
            stderr_message: None,
        };
    }

    let out = evaluate_subagent_hook_with_context(
        agent_hint,
        raw_json,
        subagent_hook_active,
        in_thread_mode,
        settings,
        thread_subagents,
    );
    HookEvalOutcome {
        output: out,
        exit_code: 0,
        stderr_message: None,
    }
}

#[derive(Debug, Clone, Default)]
struct HookCliEnv<'a> {
    kite_disabled_plugins: Option<&'a str>,
    kite_dispatch: Option<&'a str>,
    kite_address: &'a str,
    kite_thread_mode: Option<&'a str>,
    kite_agent_id: Option<&'a str>,
    kite_tool_policies: Option<&'a str>,
    kite_authorized_roots: Option<&'a str>,
    kite_ctx_disabled: Option<&'a str>,
    with_ctx_rewrite: bool,
}

fn evaluate_hook_cli_with_env(
    agent: Option<&str>,
    raw_input: &str,
    has_explicit_input: bool,
    force_active: bool,
    db_path: &Path,
    env: HookCliEnv<'_>,
) -> HookEvalOutcome {
    let disabled_by_env = env
        .kite_disabled_plugins
        .is_some_and(is_dispatch_disabled_in_list);
    let kite_dispatch_on = env
        .kite_dispatch
        .map(str::trim)
        .is_some_and(|v| v == "1");
    let in_thread_mode =
        resolve_hook_thread_mode(force_active, env.kite_address, env.kite_thread_mode);
    let initial_subagent_hook_active =
        !disabled_by_env && (force_active || kite_dispatch_on || in_thread_mode);

    let env_agent_id = env
        .kite_agent_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let parsed_raw_input =
        serde_json::from_str::<Value>(raw_input.trim_start_matches('\u{feff}').trim()).ok();
    let payload_agent_id = parsed_raw_input.as_ref().and_then(|v| {
        v.get("agentId")
            .or_else(|| v.get("agent_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    });
    let payload_session_id = parsed_raw_input.as_ref().and_then(|v| {
        v.get("session_id")
            .or_else(|| v.get("sessionId"))
            .or_else(|| v.get("conversation_id"))
            .or_else(|| v.get("conversationId"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    });

    let explicit_thread_addr = env
        .kite_address
        .trim()
        .strip_prefix("thread:")
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let standalone_session_addr = env.kite_address.trim().starts_with("session:");

    let caller_thread_id: Option<String> = explicit_thread_addr.or_else(|| {
        if !standalone_session_addr
            && (in_thread_mode || initial_subagent_hook_active || has_explicit_input)
        {
            payload_session_id
                .as_deref()
                .and_then(|sid| find_thread_id_by_provider_session_from_sqlite(db_path, sid))
        } else {
            None
        }
    });

    let (thread_profile_id, _thread_workspace_id, thread_workspace_dir) = caller_thread_id
        .as_deref()
        .map(|tid| load_thread_profile_and_workspace_from_sqlite(db_path, tid))
        .unwrap_or((None, None, None));

    let effective_in_thread_mode =
        in_thread_mode || (!disabled_by_env && !standalone_session_addr && caller_thread_id.is_some());
    let subagent_hook_active =
        !disabled_by_env && (force_active || kite_dispatch_on || effective_in_thread_mode);

    let resolved_agent_id = env_agent_id.or(payload_agent_id).or(thread_profile_id);

    let settings = if subagent_hook_active {
        load_subagent_settings_from_sqlite(db_path)
    } else {
        HookSubagentSettings::default()
    };
    let thread_subagents = if subagent_hook_active {
        caller_thread_id
            .as_deref()
            .map(|tid| load_thread_subagents_from_sqlite(db_path, tid))
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    let sqlite_policies = resolved_agent_id
        .as_deref()
        .map(|aid| load_agent_tool_policies_from_sqlite(db_path, aid))
        .unwrap_or_default();
    let tool_policies = merge_tool_policies_with_env(sqlite_policies, env.kite_tool_policies);

    let fallback_ws_path = thread_workspace_dir
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_dir());

    let (authorized_roots, fail_closed_roots) = match env.kite_authorized_roots.map(parse_authorized_roots_env) {
        Some(env_roots) if !env_roots.is_empty() => (env_roots, false),
        _ => match resolved_agent_id.as_deref() {
            Some(aid) => {
                let (found, roots) = load_agent_authorized_roots_checked_from_sqlite(
                    db_path,
                    aid,
                    fallback_ws_path.as_deref(),
                );
                if found {
                    (roots, false)
                } else {
                    (Vec::new(), true)
                }
            }
            None => (Vec::new(), false),
        },
    };

    let mut outcome = evaluate_hook_with_policies_roots_and_fallback_cwd(
        agent,
        raw_input,
        subagent_hook_active,
        effective_in_thread_mode,
        &settings,
        Some(&thread_subagents),
        &tool_policies,
        &authorized_roots,
        fail_closed_roots,
        None,
        fallback_ws_path.as_deref(),
    );

    if outcome.exit_code == 0
        && !is_deny_output(&outcome.output)
        && env.with_ctx_rewrite
        && !is_ctx_hook_disabled(env.kite_ctx_disabled, env.kite_disabled_plugins)
    {
        let target = resolve_ctx_agent_target(agent);
        let composed_input = build_ctx_rewrite_input(raw_input, &outcome.output);
        let ctx_input = composed_input.as_deref().unwrap_or(raw_input);
        if let Some(ctx_raw) = kite_ctx::evaluate_hook_input(Some(target), ctx_input, None) {
            if let Ok(ctx_val) = serde_json::from_str::<Value>(&ctx_raw) {
                if ctx_response_has_rewrite(&ctx_val)
                    || (outcome.output == json!({})
                        && target == kite_ctx::AgentTarget::Antigravity)
                {
                    outcome.output = ctx_val;
                }
            }
        }
    }

    outcome
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
struct HookCliArgs {
    agent: Option<String>,
    input_arg: Option<String>,
    force_active: bool,
    with_ctx_rewrite: bool,
}

fn parse_hook_cli_args(args: &[String]) -> HookCliArgs {
    let mut parsed = HookCliArgs::default();
    let mut i = 0;
    while i < args.len() {
        let tok = args[i].as_str();
        match tok {
            "--agent" => {
                if let Some(val) = args.get(i + 1) {
                    parsed.agent = Some(val.clone());
                }
                i += 2;
            }
            "--input" => {
                if let Some(val) = args.get(i + 1) {
                    parsed.input_arg = Some(val.clone());
                }
                i += 2;
            }
            "--force-active" => {
                parsed.force_active = true;
                i += 1;
            }
            "--with-ctx-rewrite" => {
                parsed.with_ctx_rewrite = true;
                i += 1;
            }
            _ => {
                if let Some(val) = tok.strip_prefix("--agent=") {
                    parsed.agent = Some(val.to_string());
                } else if let Some(val) = tok.strip_prefix("--input=") {
                    parsed.input_arg = Some(val.to_string());
                }
                i += 1;
            }
        }
    }
    parsed
}

pub fn run_hook_cli(args: &[String]) -> i32 {
    let HookCliArgs {
        agent,
        input_arg,
        force_active,
        with_ctx_rewrite,
    } = parse_hook_cli_args(args);

    let kite_disabled_plugins = std::env::var("KITE_DISABLED_PLUGINS").ok();
    let kite_dispatch = std::env::var("KITE_DISPATCH").ok();
    let kite_address = std::env::var("KITE_ADDRESS").ok().unwrap_or_default();
    let kite_thread_mode = std::env::var("KITE_THREAD_MODE").ok();
    let kite_agent_id = std::env::var("KITE_AGENT_ID").ok();
    let kite_tool_policies = std::env::var("KITE_TOOL_POLICIES").ok();
    let kite_authorized_roots = std::env::var("KITE_AUTHORIZED_ROOTS").ok();
    let kite_ctx_disabled = std::env::var("KITE_CTX_DISABLED").ok();

    let disabled_by_env = kite_disabled_plugins
        .as_deref()
        .is_some_and(is_dispatch_disabled_in_list);
    let kite_dispatch_on = kite_dispatch.as_deref().map(str::trim) == Some("1");
    let in_thread_mode =
        resolve_hook_thread_mode(force_active, &kite_address, kite_thread_mode.as_deref());
    let subagent_hook_active =
        !disabled_by_env && (force_active || kite_dispatch_on || in_thread_mode);
    let env_agent_present = kite_agent_id
        .as_deref()
        .is_some_and(|s| !s.trim().is_empty());
    let ctx_rewrite_active = with_ctx_rewrite
        && !is_ctx_hook_disabled(
            kite_ctx_disabled.as_deref(),
            kite_disabled_plugins.as_deref(),
        );

    let (has_explicit_input, raw_input) = match input_arg {
        Some(s) => (true, s),
        None => {
            if !subagent_hook_active && !env_agent_present && !ctx_rewrite_active {
                super::emit_cli_line(inactive_cli_response(agent.as_deref()));
                return 0;
            }
            let mut buf = String::new();
            let _ = std::io::stdin().read_to_string(&mut buf);
            (false, buf)
        }
    };

    let db_path = super::roaming_app_dir().join("kite.sqlite");
    let outcome = evaluate_hook_cli_with_env(
        agent.as_deref(),
        &raw_input,
        has_explicit_input,
        force_active,
        &db_path,
        HookCliEnv {
            kite_disabled_plugins: kite_disabled_plugins.as_deref(),
            kite_dispatch: kite_dispatch.as_deref(),
            kite_address: &kite_address,
            kite_thread_mode: kite_thread_mode.as_deref(),
            kite_agent_id: kite_agent_id.as_deref(),
            kite_tool_policies: kite_tool_policies.as_deref(),
            kite_authorized_roots: kite_authorized_roots.as_deref(),
            kite_ctx_disabled: kite_ctx_disabled.as_deref(),
            with_ctx_rewrite,
        },
    );
    if let Some(ref err_msg) = outcome.stderr_message {
        eprintln!("{err_msg}");
    }
    super::emit_cli_line(&outcome.output.to_string());
    outcome.exit_code
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inactive_session_returns_noop_empty_object() {
        let payload = r#"{"toolCall":{"name":"invoke_subagent","args":{"Name":"helper","Prompt":"Check code","Model":"inherit"}}}"#;
        let out = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            false,
            false,
            &HookSubagentSettings::default(),
        );
        assert_eq!(out, json!({}));
    }

    #[test]
    fn thread_mode_redirects_native_subagents_while_standalone_rewrites_flash_and_share() {
        let payload = r#"{"toolCall":{"name":"invoke_subagent","args":{"Name":"helper","Prompt":"Check code","Model":"inherit"}}}"#;
        let out_thread_default = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            true,
            &HookSubagentSettings::default(),
        );
        assert_eq!(
            out_thread_default["decision"], "deny",
            "Thread Mode must redirect Antigravity native invoke_subagent to kite_subagent_run"
        );
        let default_reason = out_thread_default["reason"].as_str().unwrap_or("");
        assert!(default_reason.contains("kite_subagent_run"));
        assert!(!default_reason.contains("gemini-4-hydrogen"));

        let out_standalone_default = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            false,
            &HookSubagentSettings::default(),
        );
        assert_eq!(out_standalone_default["decision"], "allow");
        assert_eq!(out_standalone_default["overwrite"]["Model"], "inherit");
        assert_eq!(out_standalone_default["overwrite"]["Workspace"], "share");
        assert!(out_standalone_default.get("hookSpecificOutput").is_none());

        let flash_settings = HookSubagentSettings {
            stack: vec![HookStackEntry {
                provider: "antigravity".to_string(),
                model: "gemini-3.8-flash".to_string(),
                effort: None,
                enabled: true,
            }],
            default_delegation: Some(HookDefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-3.8-flash".to_string(),
                effort: None,
            }),
            override_policy: "ask".to_string(),
        };
        let out_standalone_flash = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            false,
            &flash_settings,
        );
        assert_eq!(out_standalone_flash["decision"], "allow");
        assert_eq!(out_standalone_flash["overwrite"]["Model"], "flash");
        assert_eq!(out_standalone_flash["overwrite"]["Workspace"], "share");
        assert!(out_standalone_flash.get("hookSpecificOutput").is_none());

        let out_thread_flash = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            true,
            &flash_settings,
        );
        assert_eq!(out_thread_flash["decision"], "deny");

        let hydrogen_settings = HookSubagentSettings {
            stack: vec![HookStackEntry {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: None,
                enabled: true,
            }],
            default_delegation: Some(HookDefaultDelegation {
                provider: "antigravity".to_string(),
                model: "gemini-4-hydrogen".to_string(),
                effort: None,
            }),
            override_policy: "ask".to_string(),
        };
        let out_thread_hydrogen = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            true,
            &hydrogen_settings,
        );
        assert_eq!(out_thread_hydrogen["decision"], "deny");
        assert!(out_thread_hydrogen["reason"]
            .as_str()
            .unwrap_or("")
            .contains("gemini-4-hydrogen"));
    }

    #[test]
    fn blocks_native_subagent_and_redirects_to_kite_subagent_run_when_cross_provider_stack_configured() {
        let settings = HookSubagentSettings {
            stack: vec![HookStackEntry {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
                enabled: true,
            }],
            default_delegation: Some(HookDefaultDelegation {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
            }),
            override_policy: "ask".to_string(),
        };
        let payload = r#"{"toolCall":{"name":"invoke_subagent","args":{"Name":"Fast Executor","Prompt":"Fix parser"}}}"#;
        let out = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            true,
            &settings,
        );
        assert_eq!(out["decision"], "deny");
        assert!(out.get("hookSpecificOutput").is_none());
        let reason = out["reason"].as_str().expect("deny reason");
        assert!(reason.contains("kite_subagent_run"));
        assert!(reason.contains("kite dispatch run --via thread"));

        let claude_payload = r#"{"tool_name":"Agent","tool_input":{"description":"Fast Executor","prompt":"Fix parser"}}"#;
        let claude_out = evaluate_subagent_hook(
            Some("claude"),
            claude_payload,
            true,
            true,
            &settings,
        );
        assert_eq!(
            claude_out["hookSpecificOutput"]["permissionDecision"],
            "deny"
        );
    }

    #[test]
    fn normalizes_shell_kite_dispatch_run_to_via_thread_and_share_workspace() {
        let payload = r#"{"toolCall":{"name":"run_command","args":{"CommandLine":"kite dispatch run --role \"Fast Executor\" --workspace worktree --wait \"Inspect tests\""}}}"#;
        let out = evaluate_subagent_hook(
            Some("antigravity"),
            payload,
            true,
            true,
            &HookSubagentSettings::default(),
        );
        assert_eq!(out["decision"], "allow");
        assert_eq!(
            out["overwrite"]["CommandLine"],
            "kite dispatch run --via thread --role \"Fast Executor\" --workspace share --wait \"Inspect tests\""
        );
        assert!(out.get("hookSpecificOutput").is_none());
    }

    #[test]
    fn thread_mode_blocks_send_message_to_killed_or_kite_child_subagents_via_sqlite() {
        let db_path = std::env::temp_dir().join(format!(
            "kite-hook-subagent-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let conn = rusqlite::Connection::open(&db_path).expect("open temp sqlite");
        conn.execute_batch(
            "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
             CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);",
        )
        .expect("create schema");
        let thread_json = json!({
            "id": "parent-thread-1",
            "subagentRuns": [
                {
                    "subagentId": "67c4b77e-2724-46d4-96d3-78b4799bf138",
                    "status": "killed"
                },
                {
                    "subagentId": "sub-2950065b",
                    "childThreadId": "2950065b-child",
                    "status": "running"
                },
                {
                    "subagentId": "native-idle-ok",
                    "status": "completed"
                }
            ]
        });
        conn.execute(
            "INSERT INTO threads (id, data) VALUES (?1, ?2)",
            rusqlite::params!["parent-thread-1", thread_json.to_string()],
        )
        .expect("insert thread");
        drop(conn);

        let runs = load_thread_subagents_from_sqlite(&db_path, "parent-thread-1");
        let _ = std::fs::remove_file(&db_path);
        assert_eq!(runs.len(), 3);

        // Killed native subagent cannot be "relaunched" via native send_message.
        let send_killed = r#"{"toolCall":{"name":"send_message","args":{"Recipient":"67c4b77e-2724-46d4-96d3-78b4799bf138","Message":"Continue analysis"}}}"#;
        let out_killed = evaluate_subagent_hook_with_context(
            Some("antigravity"),
            send_killed,
            true,
            true,
            &HookSubagentSettings::default(),
            Some(&runs),
        );
        assert_eq!(out_killed["decision"], "deny");
        let reason_killed = out_killed["reason"].as_str().unwrap_or("");
        assert!(reason_killed.contains("killed"));
        assert!(reason_killed.contains("kite_subagent_run"));

        // Kite childThreadId subagent rejects native send_message and points to kite_subagent_send.
        let send_child = r#"{"toolCall":{"name":"send_message","args":{"Recipient":"2950065b-child","Message":"Status?"}}}"#;
        let out_child = evaluate_subagent_hook_with_context(
            Some("antigravity"),
            send_child,
            true,
            true,
            &HookSubagentSettings::default(),
            Some(&runs),
        );
        assert_eq!(out_child["decision"], "deny");
        assert!(out_child["reason"]
            .as_str()
            .unwrap_or("")
            .contains("kite_subagent_send"));

        // Non-subagent peer communication and cleanup `manage_subagents` remain allowed.
        let send_peer = r#"{"toolCall":{"name":"send_message","args":{"Recipient":"peer-helper","Message":"Hi"}}}"#;
        let out_peer = evaluate_subagent_hook_with_context(
            Some("antigravity"),
            send_peer,
            true,
            true,
            &HookSubagentSettings::default(),
            Some(&runs),
        );
        assert_eq!(out_peer["decision"], "allow");

        let kill_native = r#"{"toolCall":{"name":"manage_subagents","args":{"Action":"kill","ConversationIds":["67c4b77e-2724-46d4-96d3-78b4799bf138"]}}}"#;
        let out_manage = evaluate_subagent_hook_with_context(
            Some("antigravity"),
            kill_native,
            true,
            true,
            &HookSubagentSettings::default(),
            Some(&runs),
        );
        assert_eq!(out_manage["decision"], "allow");
    }

    #[test]
    fn thread_mode_allows_builtin_image_generator_subagent_without_redirect() {
        let strict_grok = HookSubagentSettings {
            stack: vec![HookStackEntry {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
                enabled: true,
            }],
            default_delegation: Some(HookDefaultDelegation {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
            }),
            override_policy: "strict".to_string(),
        };
        let payload = r#"{"toolCall":{"name":"invoke_subagent","args":{"TypeName":"image-generator","Role":"Wallpaper Generator","Prompt":"Generate 16:9 cosmic horizon"}}}"#;
        for settings in [&HookSubagentSettings::default(), &strict_grok] {
            let out = evaluate_subagent_hook(
                Some("antigravity"),
                payload,
                true,
                true,
                settings,
            );
            assert_eq!(out["decision"], "allow");
            assert!(out.get("overwrite").is_none());
        }
    }

    #[test]
    fn inactive_cli_response_emits_allow_for_antigravity_and_gemini() {
        assert_eq!(inactive_cli_response(Some("antigravity")), r#"{"decision":"allow"}"#);
        assert_eq!(inactive_cli_response(Some("agy")), r#"{"decision":"allow"}"#);
        assert_eq!(inactive_cli_response(Some("gemini")), r#"{"decision":"allow"}"#);
        assert_eq!(inactive_cli_response(Some("claude")), "{}");
        assert_eq!(inactive_cli_response(None), "{}");
        assert!(is_dispatch_disabled_in_list("foo, kite-dispatch ,bar"));
        assert!(is_dispatch_disabled_in_list("dispatch"));
        assert!(!is_dispatch_disabled_in_list("kite-ctx,memory"));
    }

    #[test]
    fn sqlite_agent_tool_policies_block_denied_shell_and_filesystem_write_with_exit_2() {
        let db_path = std::env::temp_dir().join(format!(
            "kite-hook-policy-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let conn = rusqlite::Connection::open(&db_path).expect("open temp sqlite");
        conn.execute_batch(
            "CREATE TABLE agent_autonomy_config (
                agent_id TEXT PRIMARY KEY,
                data TEXT NOT NULL,
                updated_at_unix_ms INTEGER NOT NULL
            );",
        )
        .unwrap();
        let cfg = json!({
            "toolPolicies": {
                "shell": "deny",
                "filesystem_write": "deny",
                "ctx": "allow"
            }
        });
        conn.execute(
            "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms) VALUES (?1, ?2, 1000)",
            rusqlite::params!["ag-strict", cfg.to_string()],
        )
        .unwrap();
        drop(conn);

        let policies = load_agent_tool_policies_from_sqlite(&db_path, "ag-strict");
        let _ = std::fs::remove_file(&db_path);
        assert_eq!(policies.get("shell").map(String::as_str), Some("deny"));
        assert_eq!(
            policies.get("filesystem_write").map(String::as_str),
            Some("deny")
        );

        let bash_payload = r#"{"tool_name":"Bash","tool_input":{"command":"ls -la"}}"#;
        let out_bash = evaluate_hook_with_policies(
            Some("claude"),
            bash_payload,
            true,
            true,
            &HookSubagentSettings::default(),
            None,
            &policies,
            None,
        );
        assert_eq!(out_bash.exit_code, 2);
        assert_eq!(
            out_bash.output["hookSpecificOutput"]["permissionDecision"],
            "deny"
        );
        assert!(out_bash
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains("shell"));

        let write_payload =
            r#"{"toolCall":{"name":"write_to_file","args":{"TargetFile":"foo.rs"}}}"#;
        let out_write = evaluate_hook_with_policies(
            Some("antigravity"),
            write_payload,
            false,
            false,
            &HookSubagentSettings::default(),
            None,
            &policies,
            None,
        );
        assert_eq!(out_write.exit_code, 2);
        assert_eq!(out_write.output["decision"], "deny");
    }

    #[test]
    fn deterministic_cleanroom_gate_blocks_co_authored_by_staged_kite_and_audit_failures() {
        let repo = std::env::temp_dir().join(format!(
            "kite-hook-cleanroom-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(repo.join(".kite").join("sanitizer")).unwrap();
        std::fs::create_dir_all(repo.join(".agents").join("skills").join("pre-push-cleanroom-gate")).unwrap();
        std::fs::write(
            repo.join(".agents").join("skills").join("pre-push-cleanroom-gate").join("SKILL.md"),
            "---\nname: Pre-Push Cleanroom Gate\ndisable-model-invocation: true\n---\nGate.\n",
        )
        .unwrap();
        std::fs::write(
            repo.join(".kite").join("sanitizer").join("audit-references.mjs"),
            "import fs from 'node:fs';\nimport path from 'node:path';\nconst target = path.join(process.cwd(), 'public.txt');\nif (fs.existsSync(target) && fs.readFileSync(target, 'utf8').includes('FORBIDDEN_TOKEN')) {\n  console.error('[AUDIT FAILED] forbidden leak');\n  process.exit(1);\n}\nconsole.log('[AUDIT CLEAN]');\n",
        )
        .unwrap();
        std::fs::write(repo.join("public.txt"), "clean content\n").unwrap();

        let _ = run_git_capture(&repo, &["init"]);
        let _ = run_git_capture(&repo, &["config", "user.email", "test@kite.local"]);
        let _ = run_git_capture(&repo, &["config", "user.name", "Kite Test"]);

        // 1. Reject Co-Authored-By
        let coauthor_payload = json!({
            "tool_name": "Bash",
            "tool_input": { "command": "git commit -m \"feat: ship\n\nCo-Authored-By: Bot <bot@example.com>\"" }
        })
        .to_string();
        let res_coauthor = evaluate_hook_with_policies(
            Some("claude"),
            &coauthor_payload,
            true,
            true,
            &HookSubagentSettings::default(),
            None,
            &BTreeMap::new(),
            Some(&repo),
        );
        assert_eq!(res_coauthor.exit_code, 2);
        assert!(res_coauthor
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains("Co-Authored-By"));

        // 2. Reject staged .kite/ files
        std::fs::write(repo.join(".kite").join("internal.md"), "secret").unwrap();
        let _ = run_git_capture(&repo, &["add", "-f", ".kite/internal.md"]);
        let commit_payload = json!({
            "toolCall": { "name": "run_command", "args": { "CommandLine": "git commit -m \"feat: clean message\"" } }
        })
        .to_string();
        let res_staged_kite = evaluate_hook_with_policies(
            Some("antigravity"),
            &commit_payload,
            true,
            true,
            &HookSubagentSettings::default(),
            None,
            &BTreeMap::new(),
            Some(&repo),
        );
        assert_eq!(res_staged_kite.exit_code, 2);
        assert!(res_staged_kite
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains(".kite/"));

        let _ = run_git_capture(&repo, &["reset", "HEAD", ".kite/internal.md"]);

        // 3. Reject when sanitizer script fails
        std::fs::write(repo.join("public.txt"), "FORBIDDEN_TOKEN\n").unwrap();
        let push_payload = json!({
            "tool_name": "Bash",
            "tool_input": { "command": "git push origin feat/clean" }
        })
        .to_string();
        let res_audit_fail = evaluate_hook_with_policies(
            Some("claude"),
            &push_payload,
            true,
            true,
            &HookSubagentSettings::default(),
            None,
            &BTreeMap::new(),
            Some(&repo),
        );
        assert_eq!(res_audit_fail.exit_code, 2);
        assert!(res_audit_fail
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains("audit-references.mjs"));

        // 4. Clean repo passes
        std::fs::write(repo.join("public.txt"), "safe clean code\n").unwrap();
        let res_clean = evaluate_hook_with_policies(
            Some("claude"),
            &push_payload,
            true,
            true,
            &HookSubagentSettings::default(),
            None,
            &BTreeMap::new(),
            Some(&repo),
        );
        assert_eq!(res_clean.exit_code, 0);

        let _ = std::fs::remove_dir_all(&repo);
    }

    #[test]
    fn thread_mode_env_keeps_hook_active_and_resolves_caller_by_provider_session() {
        assert!(resolve_hook_thread_mode(false, "", Some("1")));
        assert!(resolve_hook_thread_mode(false, "thread:abc", None));
        assert!(!resolve_hook_thread_mode(false, "", None));

        let db_path = std::env::temp_dir().join(format!(
            "kite-hook-psid-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch("CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);")
                .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2)",
                rusqlite::params![
                    "thread-real-b",
                    json!({
                        "id": "thread-real-b",
                        "providerSessionId": "agy-sess-xyz-99",
                        "updatedAtUnixMs": 2000
                    })
                    .to_string()
                ],
            )
            .unwrap();
        }
        assert_eq!(
            find_thread_id_by_provider_session_from_sqlite(&db_path, "agy-sess-xyz-99").as_deref(),
            Some("thread-real-b")
        );
        assert_eq!(
            find_thread_id_by_provider_session_from_sqlite(&db_path, "missing-sess"),
            None
        );
        let _ = std::fs::remove_file(&db_path);
    }

    #[test]
    fn thread_mode_allows_native_antigravity_swarm_tools_under_strict_stack() {
        let strict_grok = HookSubagentSettings {
            stack: vec![HookStackEntry {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
                enabled: true,
            }],
            default_delegation: Some(HookDefaultDelegation {
                provider: "grok".to_string(),
                model: "grok-4.7-build-fast".to_string(),
                effort: Some("low".to_string()),
            }),
            override_policy: "strict".to_string(),
        };

        for (tool, args) in [
            ("swarm", json!({ "action": "add", "name": "worker", "brief": "Audit" })),
            ("post_message", json!({ "channel": "main", "message": "@worker start" })),
            ("read_board", json!({ "since": 0 })),
            ("swarm_wait", json!({ "timeoutMs": 30000 })),
        ] {
            let payload = json!({ "toolCall": { "name": tool, "args": args } }).to_string();
            let out = evaluate_subagent_hook_with_context(
                Some("antigravity"),
                &payload,
                true,
                true,
                &strict_grok,
                None,
            );
            assert_eq!(out["decision"], "allow", "native swarm tool `{tool}` must stay allowed");
        }
    }

    #[test]
    fn sqlite_thread_profile_workspace_and_authorized_roots_lookup_handles_full_and_missing_schemas() {
        let dir = std::env::temp_dir().join(format!(
            "kite-hook-roots-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws_dir = dir.join("repo-work");
        let extra_place_dir = dir.join("extra-place");
        let direct_place_dir = dir.join("direct-place");
        std::fs::create_dir_all(&ws_dir).unwrap();
        std::fs::create_dir_all(&extra_place_dir).unwrap();
        std::fs::create_dir_all(&direct_place_dir).unwrap();
        let db_path = dir.join("kite.sqlite");

        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE workspaces (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, folder_path TEXT NOT NULL);
                 CREATE TABLE agents (id TEXT PRIMARY KEY, place_display_names TEXT NOT NULL DEFAULT '[]');
                 CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3)",
                rusqlite::params!["ws-1", "MainRepo", ws_dir.to_string_lossy().to_string()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3)",
                rusqlite::params![
                    "ws-2",
                    "ExtraPlace",
                    extra_place_dir.to_string_lossy().to_string()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agents (id, place_display_names) VALUES (?1, ?2)",
                rusqlite::params![
                    "ag-1",
                    json!(["extraplace", direct_place_dir.to_string_lossy().to_string()])
                        .to_string()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2)",
                rusqlite::params![
                    "t-worktree",
                    json!({
                        "id": "t-worktree",
                        "profileId": "ag-1",
                        "workspaceId": "ws-1",
                        "worktreePath": extra_place_dir.to_string_lossy().to_string()
                    })
                    .to_string()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2)",
                rusqlite::params![
                    "t-ws-fallback",
                    json!({
                        "id": "t-ws-fallback",
                        "profileId": "ag-1",
                        "workspaceId": "ws-1"
                    })
                    .to_string()
                ],
            )
            .unwrap();
        }

        assert_eq!(
            load_thread_profile_and_workspace_from_sqlite(&db_path, "t-worktree"),
            (
                Some("ag-1".to_string()),
                Some("ws-1".to_string()),
                Some(extra_place_dir.to_string_lossy().to_string()),
            )
        );
        assert_eq!(
            load_thread_profile_and_workspace_from_sqlite(&db_path, "t-ws-fallback"),
            (
                Some("ag-1".to_string()),
                Some("ws-1".to_string()),
                Some(ws_dir.to_string_lossy().to_string()),
            )
        );
        assert_eq!(
            load_thread_profile_and_workspace_from_sqlite(&db_path, "missing-thread"),
            (None, None, None)
        );
        assert_eq!(
            load_thread_profile_and_workspace_from_sqlite(&dir.join("nonexistent.sqlite"), "t-worktree"),
            (None, None, None)
        );

        let roots = load_agent_authorized_roots_from_sqlite(&db_path, "ag-1", Some(&ws_dir));
        let norm = |p: &Path| {
            let c = p.canonicalize().unwrap_or_else(|_| p.to_path_buf());
            let s = c.to_string_lossy().to_string();
            s.strip_prefix(r"\\?\").unwrap_or(&s).to_string()
        };
        assert!(roots.iter().any(|r| r.eq_ignore_ascii_case(&norm(&ws_dir))));
        assert!(roots
            .iter()
            .any(|r| r.eq_ignore_ascii_case(&norm(&dir.join("agents").join("ag-1")))));
        assert!(roots
            .iter()
            .any(|r| r.eq_ignore_ascii_case(&norm(&extra_place_dir))));
        assert!(roots
            .iter()
            .any(|r| r.eq_ignore_ascii_case(&norm(&direct_place_dir))));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn multiplexed_daemon_without_kite_agent_id_or_address_blocks_denied_tools_via_session_id() {
        let dir = std::env::temp_dir().join(format!(
            "kite-hook-mux-policy-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
                 CREATE TABLE agent_autonomy_config (
                     agent_id TEXT PRIMARY KEY,
                     data TEXT NOT NULL,
                     updated_at_unix_ms INTEGER NOT NULL
                 );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2)",
                rusqlite::params![
                    "thread-mux-denied",
                    json!({
                        "id": "thread-mux-denied",
                        "profileId": "ag-locked",
                        "workspaceId": "ws-mux-1",
                        "providerSessionId": "acp-sess-locked-1",
                        "updatedAtUnixMs": 5000
                    })
                    .to_string()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms) VALUES (?1, ?2, 1000)",
                rusqlite::params![
                    "ag-locked",
                    json!({
                        "toolPolicies": {
                            "shell": "deny",
                            "filesystem_write": "deny"
                        }
                    })
                    .to_string()
                ],
            )
            .unwrap();
        }

        // 1. Multiplexed daemon (`KITE_THREAD_MODE=1`, NO `KITE_AGENT_ID`, NO `KITE_ADDRESS`, NO `KITE_TOOL_POLICIES`)
        let shell_payload = json!({
            "session_id": "acp-sess-locked-1",
            "toolCall": { "name": "run_command", "args": { "CommandLine": "dir" } }
        })
        .to_string();
        let shell_outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &shell_payload,
            false,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_thread_mode: Some("1"),
                kite_address: "",
                kite_agent_id: None,
                kite_tool_policies: None,
                kite_disabled_plugins: None,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(shell_outcome.exit_code, 2);
        assert_eq!(shell_outcome.output["decision"], "deny");

        let write_payload = json!({
            "session_id": "acp-sess-locked-1",
            "toolCall": { "name": "write_to_file", "args": { "TargetFile": "a.rs" } }
        })
        .to_string();
        let write_outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &write_payload,
            false,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_thread_mode: Some("1"),
                kite_address: "",
                kite_agent_id: None,
                kite_tool_policies: None,
                kite_disabled_plugins: None,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(write_outcome.exit_code, 2);
        assert_eq!(write_outcome.output["decision"], "deny");

        // 2. Even if `KITE_THREAD_MODE=1` wasn't passed, matching `session_id` activates thread policy + redirect checks.
        let invoke_payload = json!({
            "session_id": "acp-sess-locked-1",
            "toolCall": { "name": "invoke_subagent", "args": { "Name": "helper", "Prompt": "Check" } }
        })
        .to_string();
        let invoke_outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &invoke_payload,
            true,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: None,
                kite_thread_mode: None,
                kite_address: "",
                kite_agent_id: None,
                kite_tool_policies: None,
                kite_disabled_plugins: None,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(invoke_outcome.exit_code, 0);
        assert_eq!(invoke_outcome.output["decision"], "deny");
        assert!(invoke_outcome.output["reason"]
            .as_str()
            .unwrap_or("")
            .contains("kite_subagent_run"));

        // 3. Inactive session without matching thread stays allowed (`{"decision":"allow"}`).
        let unattributed_payload = json!({
            "session_id": "unknown-external-sess",
            "toolCall": { "name": "run_command", "args": { "CommandLine": "dir" } }
        })
        .to_string();
        let inactive_outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &unattributed_payload,
            true,
            false,
            &db_path,
            HookCliEnv::default(),
        );
        assert_eq!(inactive_outcome.exit_code, 0);
        assert_eq!(inactive_outcome.output, json!({ "decision": "allow" }));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn with_ctx_rewrite_policy_block_exits_2_without_rewriting_command() {
        let dir = std::env::temp_dir().join(format!(
            "kite-hook-ctx-block-{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let db_path = dir.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
                 CREATE TABLE agent_autonomy_config (
                     agent_id TEXT PRIMARY KEY,
                     data TEXT NOT NULL,
                     updated_at_unix_ms INTEGER NOT NULL
                 );",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agent_autonomy_config (agent_id, data, updated_at_unix_ms) VALUES (?1, ?2, 1000)",
                rusqlite::params![
                    "ag-shell-deny",
                    json!({ "toolPolicies": { "shell": "deny" } }).to_string()
                ],
            )
            .unwrap();
        }

        let payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx",
                    "BypassSandbox": true
                }
            }
        })
        .to_string();

        let outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_agent_id: Some("ag-shell-deny"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(outcome.exit_code, 2);
        assert_eq!(outcome.output["decision"], "deny");
        assert!(outcome.output.get("overwrite").is_none());
        assert!(outcome.stderr_message.is_some());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn with_ctx_rewrite_allowed_command_emits_rewritten_json_in_single_call() {
        let missing_db = std::env::temp_dir().join(format!(
            "kite-hook-ctx-allow-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx",
                    "WaitMsBeforeAsync": 5000,
                    "BypassSandbox": true
                }
            }
        })
        .to_string();

        let outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                kite_dispatch: Some("1"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(outcome.exit_code, 0);
        assert_eq!(outcome.output["decision"], "allow");
        assert_eq!(
            outcome.output["overwrite"]["CommandLine"],
            "kite ctx exec -- cargo test -p kite-ctx"
        );
        assert_eq!(outcome.output["overwrite"]["WaitMsBeforeAsync"], 5000);
        assert_eq!(outcome.output["overwrite"]["BypassSandbox"], true);

        // Compound command composes hook-subagent `--via thread` normalization and `kite ctx exec --`
        let compound_payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx && kite dispatch run --workspace worktree --wait \"Inspect\"",
                    "BypassSandbox": true
                }
            }
        })
        .to_string();
        let compound_outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &compound_payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_address: "thread:parent-1",
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(compound_outcome.exit_code, 0);
        assert_eq!(compound_outcome.output["decision"], "allow");
        assert_eq!(
            compound_outcome.output["overwrite"]["CommandLine"],
            "kite ctx exec -- cargo test -p kite-ctx && kite dispatch run --via thread --workspace share --wait \"Inspect\""
        );
    }

    #[test]
    fn with_ctx_rewrite_skips_rewrite_when_kite_ctx_disabled_is_1() {
        let missing_db = std::env::temp_dir().join(format!(
            "kite-hook-ctx-disabled-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx",
                    "BypassSandbox": true
                }
            }
        })
        .to_string();

        let outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_ctx_disabled: Some("1"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(outcome.exit_code, 0);
        assert_eq!(outcome.output, json!({ "decision": "allow" }));
        assert!(outcome.output.get("overwrite").is_none());
    }

    #[test]
    fn without_with_ctx_rewrite_preserves_existing_behavior() {
        let missing_db = std::env::temp_dir().join(format!(
            "kite-hook-no-ctx-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx",
                    "BypassSandbox": true
                }
            }
        })
        .to_string();

        let outcome = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                kite_dispatch: Some("1"),
                with_ctx_rewrite: false,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(outcome.exit_code, 0);
        assert_eq!(outcome.output, json!({ "decision": "allow" }));
        assert!(outcome.output.get("overwrite").is_none());
    }

    #[test]
    fn parse_hook_cli_args_parses_with_ctx_rewrite_flag() {
        let with_flag = parse_hook_cli_args(&[
            "--agent".to_string(),
            "antigravity".to_string(),
            "--with-ctx-rewrite".to_string(),
        ]);
        assert_eq!(with_flag.agent.as_deref(), Some("antigravity"));
        assert!(with_flag.with_ctx_rewrite);

        let without_flag = parse_hook_cli_args(&[
            "--agent=antigravity".to_string(),
            "--input={}".to_string(),
        ]);
        assert_eq!(without_flag.agent.as_deref(), Some("antigravity"));
        assert_eq!(without_flag.input_arg.as_deref(), Some("{}"));
        assert!(!without_flag.with_ctx_rewrite);
    }

    #[test]
    fn with_ctx_rewrite_runs_even_when_dispatch_inactive_unless_ctx_disabled() {
        let missing_db = std::env::temp_dir().join(format!(
            "kite-hook-inactive-ctx-{}.sqlite",
            uuid::Uuid::new_v4().simple()
        ));
        let payload = json!({
            "toolCall": {
                "name": "run_command",
                "args": {
                    "CommandLine": "cargo test -p kite-ctx",
                    "BypassSandbox": true
                }
            }
        })
        .to_string();

        let standalone_out = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(standalone_out.exit_code, 0);
        assert_eq!(
            standalone_out.output["overwrite"]["CommandLine"],
            "kite ctx exec -- cargo test -p kite-ctx"
        );

        let plugin_disabled_out = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload,
            true,
            false,
            &missing_db,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_disabled_plugins: Some("kite-ctx"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(plugin_disabled_out.exit_code, 0);
        assert_eq!(plugin_disabled_out.output, json!({ "decision": "allow" }));
        assert!(plugin_disabled_out.output.get("overwrite").is_none());
    }

    #[test]
    fn write_hook_enforces_sqlite_authorized_roots_and_fails_closed_on_missing_agent() {
        let dir = std::env::temp_dir().join(format!(
            "kite-hook-roots-guard-{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws_allowed = dir.join("ws-allowed");
        let ws_outside = dir.join("ws-outside");
        std::fs::create_dir_all(&ws_allowed).unwrap();
        std::fs::create_dir_all(&ws_outside).unwrap();

        let db_path = dir.join("kite.sqlite");
        {
            let conn = rusqlite::Connection::open(&db_path).unwrap();
            conn.execute_batch(
                "CREATE TABLE app_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                 CREATE TABLE threads (id TEXT PRIMARY KEY, data TEXT NOT NULL);
                 CREATE TABLE workspaces (id TEXT PRIMARY KEY, display_name TEXT NOT NULL, folder_path TEXT NOT NULL);
                 CREATE TABLE agents (id TEXT PRIMARY KEY, name TEXT NOT NULL, place_display_names TEXT NOT NULL, disabled_plugins TEXT NOT NULL);
                 CREATE TABLE agent_autonomy_config (agent_id TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at_unix_ms INTEGER NOT NULL);",
            )
            .unwrap();
            conn.execute(
                "INSERT INTO workspaces (id, display_name, folder_path) VALUES (?1, ?2, ?3)",
                rusqlite::params![
                    "ws-1",
                    "AllowedWS",
                    ws_allowed.to_string_lossy().to_string()
                ],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO agents (id, name, place_display_names, disabled_plugins) VALUES (?1, ?2, ?3, '[]')",
                rusqlite::params!["ag-scoped", "ScopedAgent", json!(["AllowedWS"]).to_string()],
            )
            .unwrap();
            conn.execute(
                "INSERT INTO threads (id, data) VALUES (?1, ?2)",
                rusqlite::params![
                    "t-scoped",
                    json!({
                        "id": "t-scoped",
                        "profileId": "ag-scoped",
                        "workspaceId": "ws-1",
                        "providerSessionId": "acp-sess-scoped-1",
                        "updatedAtUnixMs": 9000
                    })
                    .to_string()
                ],
            )
            .unwrap();
        }

        let inside_file = ws_allowed.join("src").join("ok.rs");
        let outside_file = ws_outside.join("secret.rs");
        let payload_for = |target: &Path, sess_id: &str| {
            json!({
                "session_id": sess_id,
                "toolCall": {
                    "name": "write_to_file",
                    "args": { "TargetFile": target.to_string_lossy().to_string() }
                }
            })
            .to_string()
        };

        // 1. Write inside SQLite-resolved root is allowed.
        let ok_out = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload_for(&inside_file, "acp-sess-scoped-1"),
            false,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_thread_mode: Some("1"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(ok_out.exit_code, 0);
        assert_eq!(ok_out.output["decision"], "allow");

        // 2. Write outside SQLite-resolved root fails closed with exit 2.
        let outside_out = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload_for(&outside_file, "acp-sess-scoped-1"),
            false,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_thread_mode: Some("1"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(outside_out.exit_code, 2);
        assert_eq!(outside_out.output["decision"], "deny");
        assert!(outside_out
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains("outside authorized roots"));

        // 3. Explicit agent ID with stripped KITE_AUTHORIZED_ROOTS and missing SQLite row fails closed.
        let missing_agent_out = evaluate_hook_cli_with_env(
            Some("antigravity"),
            &payload_for(&inside_file, "unknown-session"),
            true,
            false,
            &db_path,
            HookCliEnv {
                kite_dispatch: Some("1"),
                kite_thread_mode: Some("1"),
                kite_agent_id: Some("ag-missing-from-db"),
                with_ctx_rewrite: true,
                ..HookCliEnv::default()
            },
        );
        assert_eq!(missing_agent_out.exit_code, 2);
        assert_eq!(missing_agent_out.output["decision"], "deny");
        assert!(missing_agent_out
            .stderr_message
            .as_deref()
            .unwrap_or("")
            .contains("unable to verify authorized roots"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
