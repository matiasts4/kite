use super::super::cwd::{env_opt_str, is_usable_workspace_dir};
use super::subsets::{is_learning_curator_role, tool_subset_for_role};
use super::super::truncate_tail_chars;
use serde_json::Value;

/// Caller permissions and disabled-plugin policy for MCP `tools/list` and `tools/call`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ToolPermissions {
    pub agent_id: Option<String>,
    pub allow_scheduling: bool,
    pub allow_messaging: bool,
    pub disabled_plugins: Vec<String>,
    pub tool_policies: std::collections::HashMap<String, String>,
    pub approved_tools: Vec<String>,
    pub authorized_roots: Vec<std::path::PathBuf>,
    pub fail_closed_places: bool,
}

/// Per-call runtime context propagated from loopback HTTP headers/queries or caller handles
/// into MCP `tools/list` and `tools/call` when daemon process env vars are multiplexed.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct McpCallContext {
    pub session_id: Option<String>,
    pub agent_id: Option<String>,
    pub workspace_id: Option<String>,
    pub workspace_path: Option<String>,
    pub swarm_member: Option<String>,
    pub multiplexed: bool,
    pub tool_subset: Option<Vec<String>>,
    pub allow_learning_mutations: bool,
    pub role: Option<String>,
    pub client_name: Option<String>,
}

impl McpCallContext {
    /// Builds a default [`McpCallContext`] scoped to `role` via [`tool_subset_for_role`].
    pub fn for_role(role: &str) -> Self {
        Self::default().with_role_subset(role)
    }

    /// Narrows `self.tool_subset` to [`tool_subset_for_role`] when `role` maps to a
    /// restricted subset, or preserves `self` unchanged for unrestricted roles.
    pub fn with_role_subset(mut self, role: &str) -> Self {
        let trimmed_role = role.trim();
        if !trimmed_role.is_empty() {
            self.role = Some(trimmed_role.to_string());
        }
        if is_learning_curator_role(role) {
            self.allow_learning_mutations = true;
        }
        if let Some(role_tools) = tool_subset_for_role(role) {
            let next: Vec<String> = match self.tool_subset.take() {
                Some(existing) if !existing.is_empty() => {
                    let intersected: Vec<String> = existing
                        .into_iter()
                        .filter(|name| {
                            role_tools
                                .iter()
                                .any(|allowed| allowed.eq_ignore_ascii_case(name))
                        })
                        .collect();
                    if intersected.is_empty() {
                        vec!["__kite_no_tools_allowed__".to_string()]
                    } else {
                        intersected
                    }
                }
                _ => role_tools.iter().map(|s| (*s).to_string()).collect(),
            };
            self.tool_subset = Some(next);
        }
        self
    }

    pub fn resolved_session_id(&self) -> Option<String> {
        self.session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_SESSION_ID"))
    }

    pub fn resolved_swarm_member(&self) -> Option<String> {
        self.swarm_member
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_SWARM_MEMBER"))
    }

    pub fn skip_read_cache_dedup(&self) -> bool {
        let is_multiplexed = self.multiplexed
            || std::env::var("KITE_MULTIPLEXED_DAEMON")
                .ok()
                .as_deref()
                .map(str::trim)
                == Some("1");
        is_multiplexed && self.resolved_session_id().is_none()
    }

    pub fn default_inline_mtu(&self) -> usize {
        let client = self
            .client_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_MCP_CLIENT"))
            .or_else(|| env_opt_str("KITE_PROVIDER"))
            .unwrap_or_default();
        kite_ctx::output_budget::host_default_inline_mtu(&client)
    }

    pub(crate) fn resolved_thread_id(&self) -> Option<String> {
        self.session_id
            .as_deref()
            .map(str::trim)
            .map(|s| s.strip_prefix("thread:").unwrap_or(s).trim())
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                env_opt_str("KITE_ADDRESS").and_then(|addr| {
                    let trimmed = addr.trim();
                    let stripped = trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim();
                    (!stripped.is_empty()).then(|| stripped.to_string())
                })
            })
    }
}

impl Default for ToolPermissions {
    fn default() -> Self {
        Self {
            agent_id: None,
            allow_scheduling: true,
            allow_messaging: true,
            disabled_plugins: Vec::new(),
            tool_policies: std::collections::HashMap::new(),
            approved_tools: Vec::new(),
            authorized_roots: Vec::new(),
            fail_closed_places: false,
        }
    }
}

pub(crate) fn parse_bool_env(raw: &str) -> Option<bool> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Some(true),
        "false" | "0" | "no" => Some(false),
        _ => None,
    }
}

pub(crate) fn normalize_policy_mode(raw: &str) -> Option<&'static str> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "allow" => Some("allow"),
        "ask" => Some("ask"),
        "deny" => Some("deny"),
        _ => None,
    }
}

pub(crate) fn normalize_policy_family_key(raw: &str) -> String {
    match raw.trim().to_ascii_lowercase().as_str() {
        "threads" => "thread".to_string(),
        "routines" => "routine".to_string(),
        "teammates" => "teammate".to_string(),
        other => other.to_string(),
    }
}

pub(crate) fn parse_tool_policies_env(raw: &str) -> std::collections::HashMap<String, String> {
    let mut map = std::collections::HashMap::new();
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return map;
    }
    if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
        for (k, v) in obj {
            if let Some(mode) = v.as_str().and_then(normalize_policy_mode) {
                let key = normalize_policy_family_key(&k);
                if !key.is_empty() {
                    map.insert(key, mode.to_string());
                }
            }
        }
        return map;
    }
    for pair in trimmed.split(',') {
        let Some((k, v)) = pair.split_once('=') else {
            continue;
        };
        if let Some(mode) = normalize_policy_mode(v) {
            let key = normalize_policy_family_key(k);
            if !key.is_empty() {
                map.insert(key, mode.to_string());
            }
        }
    }
    map
}

pub(crate) fn lexical_normalize_path(path: &std::path::Path) -> std::path::PathBuf {
    let mut out = std::path::PathBuf::new();
    for comp in path.components() {
        match comp {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                if matches!(out.components().next_back(), Some(std::path::Component::Normal(_))) {
                    out.pop();
                } else {
                    out.push(comp);
                }
            }
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn canonicalize_or_lexical(path: &std::path::Path) -> std::path::PathBuf {
    if let Ok(canon) = std::fs::canonicalize(path) {
        return canon;
    }
    let mut probe = path.to_path_buf();
    let mut tail = Vec::new();
    while !probe.exists() {
        let Some(name) = probe.file_name().map(|n| n.to_os_string()) else {
            return lexical_normalize_path(path);
        };
        tail.push(name);
        if !probe.pop() {
            return lexical_normalize_path(path);
        }
    }
    let mut base = std::fs::canonicalize(&probe).unwrap_or_else(|_| lexical_normalize_path(&probe));
    for seg in tail.into_iter().rev() {
        base.push(seg);
    }
    lexical_normalize_path(&base)
}

#[derive(Debug, Clone, Default)]
pub(crate) struct ThreadSqliteContext {
    pub(crate) profile_id: Option<String>,
    pub(crate) workspace_id: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub(crate) struct AgentSqliteMetadata {
    pub(crate) found: bool,
    pub(crate) allow_scheduling: Option<bool>,
    pub(crate) allow_messaging: Option<bool>,
    pub(crate) disabled_plugins: Vec<String>,
    pub(crate) place_display_names: Vec<String>,
}

pub(crate) fn open_kite_sqlite_readonly(db_path: &std::path::Path) -> Option<rusqlite::Connection> {
    if !db_path.is_file() {
        return None;
    }
    let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY
        | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = rusqlite::Connection::open_with_flags(db_path, flags).ok()?;
    let _ = conn.busy_timeout(std::time::Duration::from_millis(250));
    Some(conn)
}

pub(crate) fn default_kite_sqlite_paths() -> Vec<std::path::PathBuf> {
    let primary_dir = super::super::host::roaming_app_dir();
    #[allow(unused_mut)]
    let mut paths = vec![primary_dir.join("kite.sqlite")];
    #[cfg(not(test))]
    if let Some(parent) = primary_dir.parent() {
        let alt_folder = if super::super::host::app_data_folder() == "Kite Code" {
            "Kite Code Dev"
        } else {
            "Kite Code"
        };
        paths.push(parent.join(alt_folder).join("kite.sqlite"));
    }
    paths
}

pub(crate) fn load_thread_context_from_sqlite(
    db_path: &std::path::Path,
    session_or_thread: &str,
) -> Option<ThreadSqliteContext> {
    let raw = session_or_thread.trim();
    let stripped = raw.strip_prefix("thread:").unwrap_or(raw).trim();
    if stripped.is_empty() {
        return None;
    }
    let conn = open_kite_sqlite_readonly(db_path)?;
    let mut raw_data: Option<String> = conn
        .query_row(
            "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
            rusqlite::params![stripped],
            |row| row.get(0),
        )
        .ok();
    if raw_data.is_none() {
        if let Some(resolved_tid) =
            super::super::host::hook::find_thread_id_by_provider_session_from_sqlite(db_path, stripped)
        {
            raw_data = conn
                .query_row(
                    "SELECT data FROM threads WHERE id = ?1 LIMIT 1",
                    rusqlite::params![resolved_tid],
                    |row| row.get(0),
                )
                .ok();
        }
    }
    let json_text = raw_data?;
    let parsed: Value = serde_json::from_str(&json_text).ok()?;
    let profile_id = parsed
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let workspace_id = parsed
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    Some(ThreadSqliteContext {
        profile_id,
        workspace_id,
    })
}

pub(crate) fn load_agent_metadata_from_sqlite(
    db_path: &std::path::Path,
    agent_id: &str,
) -> AgentSqliteMetadata {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return AgentSqliteMetadata::default();
    }
    let Some(conn) = open_kite_sqlite_readonly(db_path) else {
        return AgentSqliteMetadata::default();
    };
    let row_res = conn.query_row(
        "SELECT allow_agent_scheduling, allow_agent_messaging, place_display_names, disabled_plugin_ids
         FROM agents WHERE id = ?1 LIMIT 1",
        rusqlite::params![aid],
        |row| {
            let sched = row.get::<_, Option<i64>>(0).ok().flatten().map(|v| v != 0);
            let msg = row.get::<_, Option<i64>>(1).ok().flatten().map(|v| v != 0);
            let places: Vec<String> = row
                .get::<_, Option<String>>(2)
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            let disabled: Vec<String> = row
                .get::<_, Option<String>>(3)
                .ok()
                .flatten()
                .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
                .map(|list| {
                    let mut out = Vec::new();
                    for raw in list {
                        let norm = raw.trim().to_ascii_lowercase();
                        if !norm.is_empty() && !out.iter().any(|existing| existing == &norm) {
                            out.push(norm);
                        }
                    }
                    out
                })
                .unwrap_or_default();
            Ok(AgentSqliteMetadata {
                found: true,
                allow_scheduling: sched,
                allow_messaging: msg,
                disabled_plugins: disabled,
                place_display_names: places,
            })
        },
    );
    row_res.unwrap_or_default()
}

pub(crate) fn lookup_workspace_place_in_sqlite(db_path: &std::path::Path, place: &str) -> Option<String> {
    let trimmed = place.trim();
    if trimmed.is_empty() || !db_path.is_file() {
        return None;
    }
    let conn = open_kite_sqlite_readonly(db_path)?;
    let folder: String = conn
        .query_row(
            "SELECT folder_path FROM workspaces WHERE lower(display_name) = lower(?1) OR id = ?1 LIMIT 1",
            rusqlite::params![trimmed],
            |row| row.get(0),
        )
        .ok()?;
    let folder_trimmed = folder.trim();
    if !folder_trimmed.is_empty() && is_usable_workspace_dir(std::path::Path::new(folder_trimmed)) {
        Some(folder_trimmed.to_string())
    } else {
        None
    }
}

pub(crate) fn push_unique_root(roots: &mut Vec<std::path::PathBuf>, candidate: std::path::PathBuf) {
    let norm = canonicalize_or_lexical(&candidate);
    if !roots
        .iter()
        .any(|existing| canonicalize_or_lexical(existing) == norm)
    {
        roots.push(candidate);
    }
}

