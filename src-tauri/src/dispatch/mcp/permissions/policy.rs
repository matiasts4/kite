use super::super::cwd::{
    env_opt_str, is_argos_primary_agent_id_str, is_usable_workspace_dir,
    lookup_all_workspace_folders_in_sqlite, lookup_workspace_folder_in_sqlite,
    parse_authorized_roots_env,
};
use super::super::handlers::memory::validate_mcp_project_key_against_places;
use super::context::*;
use super::subsets::{is_mutating_project_memory_action, is_project_memory_action};
use serde_json::Value;

impl ToolPermissions {
    pub fn from_env() -> Self {
        Self::from_env_and_context_at(&McpCallContext::default(), None, None)
    }

    pub fn from_env_and_context(ctx: &McpCallContext) -> Self {
        let db_path = default_kite_sqlite_paths()
            .into_iter()
            .find(|p| p.is_file());
        Self::from_env_and_context_at(ctx, db_path.as_deref(), None)
    }

    pub(crate) fn from_env_and_context_at(
        ctx: &McpCallContext,
        explicit_db_path: Option<&std::path::Path>,
        agents_root: Option<&std::path::Path>,
    ) -> Self {
        let env_agent_id = env_opt_str("KITE_AGENT_ID");
        let env_allow_scheduling = std::env::var("KITE_ALLOW_SCHEDULING")
            .ok()
            .and_then(|v| parse_bool_env(&v));
        let env_allow_messaging = std::env::var("KITE_ALLOW_MESSAGING")
            .ok()
            .and_then(|v| parse_bool_env(&v));
        let env_disabled_plugins: Vec<String> = std::env::var("KITE_DISABLED_PLUGINS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let env_tool_policies = std::env::var("KITE_TOOL_POLICIES")
            .ok()
            .map(|raw| parse_tool_policies_env(&raw))
            .unwrap_or_default();
        let approved_tools = std::env::var("KITE_APPROVED_TOOLS")
            .ok()
            .map(|raw| {
                raw.split(',')
                    .map(|s| s.trim().to_ascii_lowercase())
                    .filter(|s| !s.is_empty())
                    .collect()
            })
            .unwrap_or_default();
        let env_authorized_roots = std::env::var_os("KITE_AUTHORIZED_ROOTS")
            .map(|raw| parse_authorized_roots_env(&raw))
            .filter(|roots| !roots.is_empty());

        let db_candidates: Vec<std::path::PathBuf> = match explicit_db_path {
            Some(p) => vec![p.to_path_buf()],
            None => default_kite_sqlite_paths(),
        };
        let lookup_session = ctx
            .session_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| env_opt_str("KITE_ADDRESS"));

        let mut thread_ctx: Option<ThreadSqliteContext> = None;
        if let Some(sess) = lookup_session.as_deref() {
            for db in &db_candidates {
                if let Some(found) = load_thread_context_from_sqlite(db, sess) {
                    thread_ctx = Some(found);
                    break;
                }
            }
        }

        let agent_id = env_agent_id
            .or_else(|| {
                ctx.agent_id
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            })
            .or_else(|| thread_ctx.as_ref().and_then(|t| t.profile_id.clone()));

        let mut agent_meta = AgentSqliteMetadata::default();
        let mut sqlite_policies: std::collections::HashMap<String, String> =
            std::collections::HashMap::new();
        let mut agent_db_path: Option<std::path::PathBuf> = None;

        if let Some(aid) = agent_id.as_deref() {
            for db in &db_candidates {
                if !db.is_file() {
                    continue;
                }
                let meta = load_agent_metadata_from_sqlite(db, aid);
                let raw_policies = super::super::host::hook::load_agent_tool_policies_from_sqlite(db, aid);
                if meta.found || !raw_policies.is_empty() {
                    agent_meta = meta;
                    for (k, v) in raw_policies {
                        if let Some(mode) = normalize_policy_mode(&v) {
                            let key = normalize_policy_family_key(&k);
                            if !key.is_empty() {
                                sqlite_policies.insert(key, mode.to_string());
                            }
                        }
                    }
                    agent_db_path = Some(db.clone());
                    break;
                }
            }
        }

        let mut disabled_plugins = env_disabled_plugins;
        for plug in agent_meta.disabled_plugins {
            if !disabled_plugins.iter().any(|existing| existing == &plug) {
                disabled_plugins.push(plug);
            }
        }

        let mut tool_policies = sqlite_policies;
        for (k, v) in env_tool_policies {
            tool_policies.insert(k, v);
        }

        let allow_scheduling = env_allow_scheduling
            .or(agent_meta.allow_scheduling)
            .unwrap_or(true);
        let allow_messaging = env_allow_messaging
            .or(agent_meta.allow_messaging)
            .unwrap_or(true);

        let mut fail_closed_places = false;
        let authorized_roots = if let Some(roots) = env_authorized_roots {
            roots
        } else if let Some(aid) = agent_id.as_deref() {
            if agent_meta.found {
                let mut roots = Vec::new();
                if let Some(ws_path) = ctx
                    .workspace_path
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let p = std::path::Path::new(ws_path);
                    if is_usable_workspace_dir(p) {
                        push_unique_root(&mut roots, p.to_path_buf());
                    }
                }
                let ws_ids = [
                    ctx.workspace_id.as_deref(),
                    thread_ctx.as_ref().and_then(|t| t.workspace_id.as_deref()),
                ];
                for ws_id in ws_ids.into_iter().flatten() {
                    let trimmed = ws_id.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    let direct = std::path::Path::new(trimmed);
                    if is_usable_workspace_dir(direct) {
                        push_unique_root(&mut roots, direct.to_path_buf());
                        continue;
                    }
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        if let Some(folder) = lookup_workspace_folder_in_sqlite(db, trimmed) {
                            push_unique_root(&mut roots, std::path::PathBuf::from(folder));
                            break;
                        }
                    }
                }
                let mut has_explicit_places = false;
                for place in &agent_meta.place_display_names {
                    let trimmed = place.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    has_explicit_places = true;
                    let mut resolved_place = None;
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        if let Some(folder) = lookup_workspace_place_in_sqlite(db, trimmed) {
                            resolved_place = Some(std::path::PathBuf::from(folder));
                            break;
                        }
                    }
                    if let Some(folder) = resolved_place {
                        push_unique_root(&mut roots, folder);
                    } else {
                        let direct = std::path::Path::new(trimmed);
                        if is_usable_workspace_dir(direct) {
                            push_unique_root(&mut roots, direct.to_path_buf());
                        }
                    }
                }
                if !has_explicit_places && is_argos_primary_agent_id_str(aid) {
                    for db in agent_db_path.iter().chain(db_candidates.iter()) {
                        for folder in lookup_all_workspace_folders_in_sqlite(db) {
                            push_unique_root(&mut roots, std::path::PathBuf::from(folder));
                        }
                    }
                }
                let agent_home = match agents_root {
                    Some(root) => root.join(aid),
                    None => crate::agent_mind::agents_root().join(aid),
                };
                push_unique_root(&mut roots, agent_home);
                roots
            } else {
                fail_closed_places = true;
                Vec::new()
            }
        } else {
            Vec::new()
        };

        Self {
            agent_id,
            allow_scheduling,
            allow_messaging,
            disabled_plugins,
            tool_policies,
            approved_tools,
            authorized_roots,
            fail_closed_places,
        }
    }

    pub fn tool_family_for_name(tool_name: &str) -> &'static str {
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        match canon.as_str() {
            "kite_tasks" | "kite_agent_items" | "kite_notes" => "tasks",
            "kite_ctx"
            | "kite_batch_search"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_run_checks"
            | "kite_web_fetch" => "ctx",
            "kite_diff" => "diff",
            "kite_browser" => "browser",
            "kite_android" => "android",
            "kite_show" => "show",
            "kite_memory" | "kite_skill" => "memory",
            "kite_thread" | "kite_bg_task" => "thread",
            "kite_routine" | "kite_agent_suggest" | "kite_campaign" => "routine",
            "kite_teammate" => "teammate",
            "kite_subagent_run"
            | "kite_subagent_send"
            | "kite_subagent_wait"
            | "kite_subagent_read"
            | "kite_subagent_stop"
            | "kite_swarm" => "subagents",
            _ => "custom",
        }
    }

    pub fn policy_for_tool(&self, tool_name: &str) -> &str {
        let raw_lower = tool_name.trim().to_ascii_lowercase();
        if let Some(mode) = self.tool_policies.get(&raw_lower) {
            return mode.as_str();
        }
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        if let Some(mode) = self.tool_policies.get(&canon) {
            return mode.as_str();
        }
        let family = Self::tool_family_for_name(&canon);
        if let Some(mode) = self.tool_policies.get(family) {
            return mode.as_str();
        }
        let legacy_alias = match family {
            "thread" => Some("threads"),
            "routine" => Some("routines"),
            "teammate" => Some("teammates"),
            _ => None,
        };
        if let Some(alias) = legacy_alias {
            if let Some(mode) = self.tool_policies.get(alias) {
                return mode.as_str();
            }
        }
        "allow"
    }

    pub fn is_plugin_disabled(&self, plugin: &str) -> bool {
        let target = plugin.trim().to_ascii_lowercase();
        self.disabled_plugins.iter().any(|p| p == &target)
    }

    pub fn is_tool_allowed(&self, tool_name: &str) -> Result<(), String> {
        let raw_lower = tool_name.trim().to_ascii_lowercase();
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        let dispatch_disabled =
            self.is_plugin_disabled("kite-dispatch") || self.is_plugin_disabled("dispatch");
        if dispatch_disabled
            && matches!(
                canon.as_str(),
                "kite_subagent_run"
                    | "kite_subagent_send"
                    | "kite_subagent_wait"
                    | "kite_subagent_read"
                    | "kite_subagent_stop"
                    | "kite_swarm"
            )
        {
            return Err(format!(
                "Permission denied: plugin 'kite-dispatch' is disabled for this agent ({tool_name})."
            ));
        }
        if self.is_plugin_disabled(&raw_lower) || self.is_plugin_disabled(&canon) {
            return Err(format!(
                "Permission denied: tool '{tool_name}' is disabled for this agent."
            ));
        }
        let pack_disabled = match canon.as_str() {
            "kite_thread" => self.is_plugin_disabled("thread") || self.is_plugin_disabled("kite-thread"),
            "kite_bg_task" => {
                self.is_plugin_disabled("bg-task")
                    || self.is_plugin_disabled("kite-bg-task")
                    || self.is_plugin_disabled("thread")
                    || self.is_plugin_disabled("kite-thread")
            }
            "kite_memory" => {
                self.is_plugin_disabled("memory")
                    || self.is_plugin_disabled("kite-memory")
            }
            "kite_skill" => {
                self.is_plugin_disabled("skill")
                    || self.is_plugin_disabled("skills")
                    || self.is_plugin_disabled("kite-skill")
                    || self.is_plugin_disabled("memory")
                    || self.is_plugin_disabled("kite-memory")
            }
            "kite_routine" | "kite_agent_suggest" | "kite_campaign" => {
                self.is_plugin_disabled("routine")
                    || self.is_plugin_disabled("routines")
                    || self.is_plugin_disabled("kite-routine")
            }
            "kite_teammate" => {
                self.is_plugin_disabled("teammate")
                    || self.is_plugin_disabled("teammates")
                    || self.is_plugin_disabled("kite-teammate")
            }
            "kite_tasks" | "kite_agent_items" | "kite_notes" => {
                self.is_plugin_disabled("tasks") || self.is_plugin_disabled("kite-tasks")
            }
            "kite_ctx"
            | "kite_batch_search"
            | "kite_outline"
            | "kite_read_slices"
            | "kite_run_checks"
            | "kite_web_fetch" => {
                self.is_plugin_disabled("ctx") || self.is_plugin_disabled("kite-ctx")
            }
            "kite_diff" => self.is_plugin_disabled("diff") || self.is_plugin_disabled("kite-diff"),
            "kite_browser" => {
                self.is_plugin_disabled("browser") || self.is_plugin_disabled("kite-browser")
            }
            "kite_android" => {
                self.is_plugin_disabled("android") || self.is_plugin_disabled("kite-android")
            }
            "kite_show" => {
                self.is_plugin_disabled("show") || self.is_plugin_disabled("kite-show")
            }
            _ => false,
        };
        if pack_disabled {
            return Err(format!(
                "Permission denied: tool pack for '{tool_name}' is disabled in disabled_plugin_ids."
            ));
        }
        if canon == "kite_show"
            && crate::show_canvas::store::read_agent_ui_mode()
                == kite_show::surface::mode::AgentUiMode::Off
        {
            return Err(
                "Inline Agent UI is turned off in Settings -> Chat (Agent UI: Off). Respond in plain text or Markdown instead."
                    .to_string(),
            );
        }
        if canon == "kite_routine" && !self.allow_scheduling {
            return Err(
                "Permission denied: allowAgentScheduling is disabled for this agent.".to_string(),
            );
        }
        if canon == "kite_teammate" && !self.allow_messaging {
            return Err(
                "Permission denied: allowAgentMessaging is disabled for this agent.".to_string(),
            );
        }
        if self.policy_for_tool(tool_name).eq_ignore_ascii_case("deny") {
            return Err(format!(
                "Permission denied: tool policy for '{tool_name}' (family '{}') is set to 'deny'.",
                Self::tool_family_for_name(&canon)
            ));
        }
        Ok(())
    }

    pub fn validate_path_against_places(&self, raw_path: &str) -> Result<(), String> {
        if self.fail_closed_places {
            return Err(
                "Path rejected: unable to verify authorized agent Places for this session."
                    .to_string(),
            );
        }
        if self.authorized_roots.is_empty() {
            return Ok(());
        }
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            return Ok(());
        }
        let req_path = std::path::Path::new(trimmed);
        let candidates: Vec<std::path::PathBuf> = if req_path.is_absolute() {
            vec![canonicalize_or_lexical(req_path)]
        } else {
            self.authorized_roots
                .iter()
                .map(|root| canonicalize_or_lexical(&root.join(req_path)))
                .collect()
        };
        let norm_roots: Vec<std::path::PathBuf> = self
            .authorized_roots
            .iter()
            .map(|r| canonicalize_or_lexical(r))
            .collect();
        let allowed = candidates
            .iter()
            .any(|cand| norm_roots.iter().any(|root| cand.starts_with(root)));
        if allowed {
            Ok(())
        } else {
            Err(format!(
                "Path rejected: '{trimmed}' is outside the authorized agent Places."
            ))
        }
    }

    pub fn check_call_permissions(&self, tool_name: &str, args: &Value) -> Result<(), String> {
        self.is_tool_allowed(tool_name)?;
        let canon = crate::sensitive_guard::canonical_mcp_tool_name(tool_name);
        if canon == "kite_memory" {
            let target = args
                .get("target")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("agent");
            let action = args
                .get("action")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let is_project_memory_op =
                target.eq_ignore_ascii_case("project") || is_project_memory_action(action);
            if is_project_memory_op {
                if self.is_plugin_disabled("ctx") || self.is_plugin_disabled("kite-ctx") {
                    return Err(
                        "Permission denied: tool pack 'kite-ctx' for project memory is disabled in disabled_plugin_ids."
                            .to_string(),
                    );
                }
                let cwd_opt = args
                    .get("cwd")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(cwd) = cwd_opt {
                    self.validate_path_against_places(cwd)?;
                }
                if let Some(pk) = args
                    .get("project_key")
                    .or_else(|| args.get("projectKey"))
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let norm_pk = kite_ctx::normalize_project_slug(pk);
                    validate_mcp_project_key_against_places(self, &norm_pk, cwd_opt)?;
                }
                if action == "merge_projects" {
                    if let Some(to_key) = args
                        .get("to_key")
                        .or_else(|| args.get("toKey"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        let norm_to = kite_ctx::normalize_project_slug(to_key);
                        validate_mcp_project_key_against_places(self, &norm_to, cwd_opt)?;
                    }
                    if let Some(arr) = args
                        .get("from_keys")
                        .or_else(|| args.get("fromKeys"))
                        .and_then(Value::as_array)
                    {
                        for item in arr {
                            if let Some(raw_from) = item
                                .as_str()
                                .map(str::trim)
                                .filter(|s| !s.is_empty())
                            {
                                let norm_from = kite_ctx::normalize_project_slug(raw_from);
                                validate_mcp_project_key_against_places(self, &norm_from, cwd_opt)?;
                            }
                        }
                    }
                }
            }
        }
        if canon == "kite_bg_task" {
            if let Some(cwd) = args.get("cwd").and_then(Value::as_str) {
                self.validate_path_against_places(cwd)?;
            }
        }
        if matches!(
            tool_name,
            "kite_ctx"
                | "kite_diff"
                | "kite_batch_search"
                | "kite_outline"
                | "kite_read_slices"
                | "kite_run_checks"
        ) {
            if let Some(path) = args.get("path").and_then(Value::as_str) {
                self.validate_path_against_places(path)?;
            }
            if let Some(cwd) = args.get("cwd").and_then(Value::as_str) {
                self.validate_path_against_places(cwd)?;
            }
            if let Some(out_dir) = args
                .get("out_dir")
                .or_else(|| args.get("outDir"))
                .and_then(Value::as_str)
            {
                self.validate_path_against_places(out_dir)?;
            }
            if let Some(paths) = args.get("paths").and_then(Value::as_array) {
                for p in paths.iter().filter_map(Value::as_str) {
                    self.validate_path_against_places(p)?;
                }
            }
            if let Some(outlines) = args.get("outlines").and_then(Value::as_array) {
                for p in outlines.iter().filter_map(Value::as_str) {
                    self.validate_path_against_places(p)?;
                }
            }
            if let Some(queries) = args.get("queries").and_then(Value::as_array) {
                for q in queries {
                    if let Some(p) = q.get("path").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(commands) = args
                .get("commands")
                .or_else(|| args.get("jobs"))
                .and_then(Value::as_array)
            {
                for c in commands {
                    if let Some(p) = c.get("cwd").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(slices) = args.get("slices").and_then(Value::as_array) {
                for s in slices {
                    if let Some(p) = s.get("path").and_then(Value::as_str) {
                        self.validate_path_against_places(p)?;
                    }
                }
            }
            if let Some(ranges) = args
                .get("lineRanges")
                .or_else(|| args.get("line_ranges"))
                .and_then(Value::as_array)
            {
                for raw in ranges.iter().filter_map(Value::as_str) {
                    let path_to_check = kite_ctx::parse_line_range_spec(raw)
                        .map(|spec| spec.path)
                        .unwrap_or_else(|| raw.to_string());
                    self.validate_path_against_places(&path_to_check)?;
                }
            }
        }
        Ok(())
    }
}

pub(crate) fn default_audit_db_path() -> Option<std::path::PathBuf> {
    if cfg!(test) {
        return None;
    }
    Some(super::super::host::roaming_app_dir().join("kite.sqlite"))
}

pub(crate) fn record_mcp_policy_denial_with_thread_at(
    db_path: &std::path::Path,
    perms: &ToolPermissions,
    ctx_thread_id: Option<&str>,
    tool_name: &str,
    reason: &str,
) {
    if !db_path.is_file() {
        return;
    }
    let Ok(conn) = rusqlite::Connection::open(db_path) else {
        return;
    };
    let _ = conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    let _ = conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_audit_log (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            thread_id TEXT,
            tool_name TEXT NOT NULL,
            tool_family TEXT NOT NULL,
            verdict TEXT NOT NULL,
            reason TEXT,
            duration_ms INTEGER NOT NULL DEFAULT 0,
            skill_event TEXT,
            created_at_unix_ms INTEGER NOT NULL
        );",
    );
    let agent_id = perms
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("anonymous");
    let thread_id = ctx_thread_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            std::env::var("KITE_ADDRESS")
                .ok()
                .map(|s| {
                    let trimmed = s.trim();
                    trimmed.strip_prefix("thread:").unwrap_or(trimmed).to_string()
                })
                .filter(|s| !s.is_empty())
        });
    let family = ToolPermissions::tool_family_for_name(tool_name);
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0);
    let bounded_reason: String = reason.chars().take(500).collect();
    let _ = conn.execute(
        "INSERT OR REPLACE INTO agent_audit_log (
            id, agent_id, thread_id, tool_name, tool_family,
            verdict, reason, duration_ms, skill_event, created_at_unix_ms
         ) VALUES (?1, ?2, ?3, ?4, ?5, 'denied', ?6, 0, NULL, ?7)",
        rusqlite::params![
            uuid::Uuid::new_v4().to_string(),
            agent_id,
            thread_id,
            tool_name,
            family,
            bounded_reason,
            now_ms,
        ],
    );
}
