use super::super::super::permissions::ToolPermissions;
use super::project_write::execute_memory_write_action;
use super::{
    authorized_mcp_project_keys, validate_mcp_project_key_against_places,
};
use serde_json::{json, Value};

#[cfg(test)]
pub(crate) fn execute_kite_memory_project_action(
    pm: &kite_ctx::ProjectMemoryStore,
    action: &str,
    args: &Value,
    project_key: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
) -> Result<Value, String> {
    execute_kite_memory_project_action_with_perms(
        pm,
        action,
        args,
        project_key,
        agent_id,
        session_id,
        &ToolPermissions::default(),
    )
}

pub(crate) fn execute_kite_memory_project_action_with_perms(
    pm: &kite_ctx::ProjectMemoryStore,
    action: &str,
    args: &Value,
    project_key: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
    perms: &ToolPermissions,
) -> Result<Value, String> {
    let cwd_opt = args
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let norm_pk = kite_ctx::normalize_project_slug(project_key);
    validate_mcp_project_key_against_places(perms, &norm_pk, cwd_opt)?;
    let allowed_project_keys = authorized_mcp_project_keys(perms, project_key, cwd_opt)?;

    match action {
        "project_context" | "read" => {
            let max_chars = args
                .get("max_chars")
                .or_else(|| args.get("maxChars"))
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .unwrap_or(4_000)
                .min(32_000);
            let include_personal = args
                .get("include_personal")
                .or_else(|| args.get("includePersonal"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let digest = if include_personal {
                pm.get_unified_context_digest(project_key, true, max_chars)
            } else {
                pm.get_project_context(project_key, max_chars)
            }
            .map_err(|e| e.to_string())?;
            serde_json::to_value(digest).map_err(|e| e.to_string())
        }
        "search_project" | "search" => {
            let query = args.get("query").and_then(Value::as_str).map(str::trim);
            if action == "search" && query.is_none_or(str::is_empty) {
                return Err("kite_memory action='search' requires non-empty 'query'.".to_string());
            }
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let match_mode = args
                .get("match_mode")
                .or_else(|| args.get("matchMode"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("all")
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let status = args
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let include_superseded = args
                .get("include_superseded")
                .or_else(|| args.get("includeSuperseded"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(20);
            let query_limit = if all_projects && allowed_project_keys.is_some() {
                limit.saturating_mul(4).clamp(limit, 500)
            } else {
                limit
            };
            let mut rows = pm
                .search_observations_filtered(kite_ctx::SearchObservationsFilter {
                    project_key: if all_projects {
                        None
                    } else {
                        Some(project_key.to_string())
                    },
                    all_projects,
                    query: query.filter(|s| !s.is_empty()).map(str::to_string),
                    scope,
                    obs_type,
                    status,
                    match_mode,
                    include_superseded,
                    limit: query_limit,
                })
                .map_err(|e| e.to_string())?;
            if let Some(ref allowed) = allowed_project_keys {
                rows.retain(|obs| allowed.contains(&obs.project_key));
                rows.truncate(limit);
            }
            Ok(json!({
                "projectKey": project_key,
                "allProjects": all_projects,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        "get_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='get_observation' requires positive integer 'id'.".to_string())?;
            let detail = pm
                .get_observation_for_project(id, Some(project_key))
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(detail).map_err(|e| e.to_string())
        }
        "current_project" => {
            let cwd_path = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(std::path::PathBuf::from)
                .or_else(|| std::env::current_dir().ok())
                .unwrap_or_default();
            let resolved = pm.resolve_project(&cwd_path).map_err(|e| e.to_string())?;
            serde_json::to_value(resolved).map_err(|e| e.to_string())
        }
        "timeline" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='timeline' requires positive integer 'id'.".to_string())?;
            let before = args
                .get("before")
                .and_then(Value::as_u64)
                .map(|n| n.min(100) as usize)
                .unwrap_or(5);
            let after = args
                .get("after")
                .and_then(Value::as_u64)
                .map(|n| n.min(100) as usize)
                .unwrap_or(5);
            let timeline = pm
                .get_timeline(id, Some(project_key), before, after)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(timeline).map_err(|e| e.to_string())
        }
        "list_projects" => {
            let mut projects = pm.list_projects().map_err(|e| e.to_string())?;
            if let Some(ref allowed) = allowed_project_keys {
                projects.retain(|proj| allowed.contains(&proj.project_key));
            }
            Ok(json!({
                "count": projects.len(),
                "projects": projects,
            }))
        }
        "list_conflicts" | "pending_judgments" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(50);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let rows = pm
                .list_pending_judgments(scope_pk, limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": scope_pk,
                "count": rows.len(),
                "judgments": rows,
            }))
        }
        "search_prompts" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let query = args
                .get("query")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(20);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let rows = pm
                .search_prompts(scope_pk, query, sid, limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": scope_pk,
                "count": rows.len(),
                "prompts": rows,
            }))
        }
        "suggest_topic_key" => {
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='suggest_topic_key' requires non-empty 'title'."
                        .to_string()
                })?;
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("note");
            let suggested = pm
                .suggest_topic_key(project_key, obs_type, title)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": project_key,
                "topicKey": suggested,
            }))
        }
        "doctor" => {
            let all_projects = args
                .get("all_projects")
                .or_else(|| args.get("allProjects"))
                .and_then(Value::as_bool)
                .unwrap_or(false);
            let scope_pk = if all_projects && allowed_project_keys.is_none() {
                None
            } else {
                Some(project_key)
            };
            let report = pm.diagnose_memory(scope_pk).map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "save_observation" | "add" => {
            let raw_content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            let raw_title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("");
            if action == "add" && raw_content.is_empty() {
                return Err("kite_memory action='add' requires non-empty 'text'.".to_string());
            }
            if raw_title.is_empty() && raw_content.is_empty() {
                return Err(
                    "kite_memory action='save_observation' requires 'title' and/or 'content'."
                        .to_string(),
                );
            }
            let title = if raw_title.is_empty() {
                raw_content
                    .lines()
                    .next()
                    .unwrap_or("Project note")
                    .chars()
                    .take(120)
                    .collect::<String>()
            } else {
                raw_title.to_string()
            };
            let content = if raw_content.is_empty() {
                title.clone()
            } else {
                raw_content.to_string()
            };
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("project")
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("note")
                .to_string();
            let topic_key = args
                .get("topic_key")
                .or_else(|| args.get("topicKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let source_ref = args
                .get("source_ref")
                .or_else(|| args.get("sourceRef"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim()
                .to_string();
            let resolved_session = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string));
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let cwd_arg = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let project_choice_reason = args
                .get("project_choice_reason")
                .or_else(|| args.get("projectChoiceReason"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let recovery_token = args
                .get("recovery_token")
                .or_else(|| args.get("recoveryToken"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let capture_prompt = args
                .get("capture_prompt")
                .or_else(|| args.get("capturePrompt"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let explicit_pk_in_args = args
                .get("project_key")
                .or_else(|| args.get("projectKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let effective_project_key =
                if cwd_arg.is_some() && explicit_pk_in_args.is_none() && recovery_token.is_none() {
                    String::new()
                } else {
                    explicit_pk_in_args.unwrap_or(project_key).to_string()
                };
            let outcome = pm
                .save_observation_ext(kite_ctx::SaveObservationExtInput {
                    base: kite_ctx::SaveObservationInput {
                        project_key: effective_project_key,
                        scope,
                        obs_type,
                        topic_key,
                        title,
                        content,
                        source_kind: "manual".to_string(),
                        source_ref,
                        source_agent: agent_id.map(str::to_string),
                        session_id: resolved_session,
                        pinned,
                        status: None,
                    },
                    cwd: cwd_arg,
                    project_choice_reason,
                    recovery_token,
                    capture_prompt,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        other => execute_memory_write_action(
            pm,
            other,
            args,
            project_key,
            agent_id,
            session_id,
            perms,
            cwd_opt,
            &allowed_project_keys,
        ),
    }
}
