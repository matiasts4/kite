use super::super::super::permissions::ToolPermissions;
use super::{
    parse_mcp_judge_input, validate_mcp_project_key_against_places, verify_mcp_session_project,
};
use serde_json::{json, Value};

#[allow(clippy::too_many_arguments)]
pub(super) fn execute_memory_write_action(
    pm: &kite_ctx::ProjectMemoryStore,
    action: &str,
    args: &Value,
    project_key: &str,
    agent_id: Option<&str>,
    session_id: Option<&str>,
    perms: &ToolPermissions,
    cwd_opt: Option<&str>,
    _allowed_project_keys: &Option<std::collections::HashSet<String>>,
) -> Result<Value, String> {
    match action {
        "update_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| {
                    "kite_memory action='update_observation' requires positive integer 'id'."
                        .to_string()
                })?;
            let updated = pm
                .update_observation(kite_ctx::UpdateObservationInput {
                    id,
                    expected_project_key: Some(project_key.to_string()),
                    title: args.get("title").and_then(Value::as_str).map(str::to_string),
                    content: args
                        .get("content")
                        .or_else(|| args.get("text"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    obs_type: args
                        .get("obs_type")
                        .or_else(|| args.get("obsType"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    topic_key: args
                        .get("topic_key")
                        .or_else(|| args.get("topicKey"))
                        .and_then(Value::as_str)
                        .map(str::to_string),
                    scope: args.get("scope").and_then(Value::as_str).map(str::to_string),
                    status: args.get("status").and_then(Value::as_str).map(str::to_string),
                    pinned: args.get("pinned").and_then(Value::as_bool),
                })
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Project memory observation {id} not found."))?;
            serde_json::to_value(updated).map_err(|e| e.to_string())
        }
        "delete_observation" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| {
                    "kite_memory action='delete_observation' requires positive integer 'id'."
                        .to_string()
                })?;
            let deleted = pm
                .soft_delete_observation(id, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !deleted {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id, "deleted": true }))
        }
        "relate" => {
            let source_id = args
                .get("source_id")
                .or_else(|| args.get("sourceId"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='relate' requires positive 'source_id'.".to_string())?;
            let target_id = args
                .get("target_id")
                .or_else(|| args.get("targetId"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='relate' requires positive 'target_id'.".to_string())?;
            let relation = args
                .get("relation")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='relate' requires 'relation'.".to_string())?;
            let reason = args.get("reason").and_then(Value::as_str).unwrap_or("");
            let evidence = args.get("evidence").and_then(Value::as_str).unwrap_or("");
            let confidence = args.get("confidence").and_then(Value::as_f64).unwrap_or(1.0);
            let rel = pm
                .add_relation_for_project(
                    source_id,
                    target_id,
                    relation,
                    reason,
                    evidence,
                    confidence,
                    "confirmed",
                    Some(project_key),
                )
                .map_err(|e| e.to_string())?;
            serde_json::to_value(rel).map_err(|e| e.to_string())
        }
        "judge" => {
            let input = parse_mcp_judge_input(args, project_key, agent_id)?;
            let res = pm
                .judge_pending_relation(input)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "judge_many" => {
            let arr = args
                .get("judgments")
                .and_then(Value::as_array)
                .filter(|a| !a.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='judge_many' requires non-empty 'judgments' array."
                        .to_string()
                })?;
            let mut inputs = Vec::with_capacity(arr.len());
            for item in arr {
                inputs.push(parse_mcp_judge_input(item, project_key, agent_id)?);
            }
            let results = pm.judge_many(inputs).map_err(|e| e.to_string())?;
            Ok(json!({
                "count": results.len(),
                "results": results,
            }))
        }
        "compare" => {
            let id_a = args
                .get("id_a")
                .or_else(|| args.get("idA"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='compare' requires positive 'id_a'.".to_string())?;
            let id_b = args
                .get("id_b")
                .or_else(|| args.get("idB"))
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='compare' requires positive 'id_b'.".to_string())?;
            let relation = args
                .get("relation")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='compare' requires non-empty 'relation'.".to_string())?
                .to_string();
            let confidence = args.get("confidence").and_then(Value::as_f64).unwrap_or(0.8);
            let reasoning = args
                .get("reasoning")
                .or_else(|| args.get("reason"))
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            let model = args
                .get("model")
                .or_else(|| args.get("model_provenance"))
                .or_else(|| args.get("modelProvenance"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let actor = args
                .get("actor")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| agent_id.map(str::to_string));
            let res = pm
                .compare_observations(kite_ctx::CompareObservationsInput {
                    id_a,
                    id_b,
                    relation,
                    confidence,
                    reasoning,
                    model,
                    actor,
                    expected_project_key: Some(project_key.to_string()),
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(res).map_err(|e| e.to_string())
        }
        "pin" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='pin' requires positive integer 'id'.".to_string())?;
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(true);
            let updated = pm
                .pin_observation_for_project(id, pinned, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id, "pinned": pinned }))
        }
        "review_queue" => {
            let limit = args
                .get("limit")
                .and_then(Value::as_u64)
                .map(|n| n.clamp(1, 200) as usize)
                .unwrap_or(50);
            let rows = pm
                .list_review_queue(project_key, kite_ctx::now_unix_secs(), limit)
                .map_err(|e| e.to_string())?;
            Ok(json!({
                "projectKey": project_key,
                "count": rows.len(),
                "observations": rows,
            }))
        }
        "mark_reviewed" => {
            let id = args
                .get("id")
                .and_then(Value::as_i64)
                .filter(|&n| n > 0)
                .ok_or_else(|| "kite_memory action='mark_reviewed' requires positive integer 'id'.".to_string())?;
            let updated = pm
                .mark_reviewed_for_project(id, Some(project_key))
                .map_err(|e| e.to_string())?;
            if !updated {
                return Err(format!("Project memory observation {id} not found."));
            }
            Ok(json!({ "ok": true, "id": id }))
        }
        "consolidate" => {
            let source_ids: Vec<i64> = args
                .get("source_ids")
                .or_else(|| args.get("sourceIds"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_i64)
                        .filter(|&n| n > 0)
                        .collect()
                })
                .unwrap_or_default();
            if source_ids.len() < 2 {
                return Err(
                    "kite_memory action='consolidate' requires at least 2 positive integers in 'source_ids'."
                        .to_string(),
                );
            }
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='consolidate' requires non-empty 'title'.".to_string())?
                .to_string();
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| "kite_memory action='consolidate' requires non-empty 'content'.".to_string())?
                .to_string();
            let obs_type = args
                .get("obs_type")
                .or_else(|| args.get("obsType"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let topic_key = args
                .get("topic_key")
                .or_else(|| args.get("topicKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let scope = args
                .get("scope")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let pinned = args.get("pinned").and_then(Value::as_bool).unwrap_or(false);
            let confirm = args.get("confirm").and_then(Value::as_bool).unwrap_or(false);
            let fingerprint = args
                .get("fingerprint")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let resolved_session = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string));
            let outcome = pm
                .consolidate_observations(kite_ctx::ConsolidateObservationsInput {
                    project_key: project_key.to_string(),
                    source_ids,
                    title,
                    content,
                    obs_type,
                    topic_key,
                    scope,
                    pinned,
                    confirm,
                    fingerprint,
                    source_agent: agent_id.map(str::to_string),
                    session_id: resolved_session,
                })
                .map_err(|e| e.to_string())?;
            serde_json::to_value(outcome).map_err(|e| e.to_string())
        }
        "merge_projects" => {
            let from_keys: Vec<String> = args
                .get("from_keys")
                .or_else(|| args.get("fromKeys"))
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default();
            if from_keys.is_empty() {
                return Err(
                    "kite_memory action='merge_projects' requires non-empty 'from_keys' array."
                        .to_string(),
                );
            }
            let to_key = args
                .get("to_key")
                .or_else(|| args.get("toKey"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(project_key);
            for raw_from in &from_keys {
                let norm_from = kite_ctx::normalize_project_slug(raw_from);
                validate_mcp_project_key_against_places(perms, &norm_from, cwd_opt)?;
                if !perms.authorized_roots.is_empty() && raw_from != &norm_from {
                    validate_mcp_project_key_against_places(perms, raw_from, cwd_opt)?;
                }
            }
            let norm_to = kite_ctx::normalize_project_slug(to_key);
            validate_mcp_project_key_against_places(perms, &norm_to, cwd_opt)?;
            if !perms.authorized_roots.is_empty() && to_key != norm_to {
                validate_mcp_project_key_against_places(perms, to_key, cwd_opt)?;
            }
            let report = pm
                .merge_projects(&from_keys, to_key)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "capture_passive" => {
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='capture_passive' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let source = args
                .get("source")
                .or_else(|| args.get("source_ref"))
                .or_else(|| args.get("sourceRef"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("mcp_passive_capture");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id);
            let report = pm
                .capture_passive(project_key, content, source, sid)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "save_prompt" => {
            let content = args
                .get("content")
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='save_prompt' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let role = args
                .get("role")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("user");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id);
            let saved = pm
                .save_prompt(project_key, sid, role, content)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "session_start" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string))
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let started = pm
                .session_start(&sid, project_key, agent_id, title)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(started).map_err(|e| e.to_string())
        }
        "session_summary" => {
            let summary = args
                .get("content")
                .or_else(|| args.get("text"))
                .or_else(|| args.get("summary"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='session_summary' requires non-empty 'content' or 'text'."
                        .to_string()
                })?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Session summary");
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .or_else(|| session_id.map(str::to_string))
                .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            let saved = pm
                .save_session_summary(&sid, project_key, agent_id, title, summary)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(saved).map_err(|e| e.to_string())
        }
        "session_end" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id)
                .ok_or_else(|| {
                    "kite_memory action='session_end' requires non-empty 'session_id'.".to_string()
                })?;
            verify_mcp_session_project(pm, sid, project_key)?;
            let summary = args
                .get("summary")
                .or_else(|| args.get("content"))
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let ended = pm
                .session_end(sid, summary)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Session '{sid}' not found."))?;
            serde_json::to_value(ended).map_err(|e| e.to_string())
        }
        "session_finalize" => {
            let sid = args
                .get("session_id")
                .or_else(|| args.get("sessionId"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .or(session_id)
                .ok_or_else(|| {
                    "kite_memory action='session_finalize' requires non-empty 'session_id'."
                        .to_string()
                })?;
            verify_mcp_session_project(pm, sid, project_key)?;
            let summary = args
                .get("summary")
                .or_else(|| args.get("content"))
                .or_else(|| args.get("text"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='session_finalize' requires non-empty 'summary' or 'content'."
                        .to_string()
                })?;
            let title = args
                .get("title")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let finalized = pm
                .session_finalize(sid, title, summary)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Session '{sid}' not found."))?;
            serde_json::to_value(finalized).map_err(|e| e.to_string())
        }
        "git_sync_export" => {
            let cwd = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='git_sync_export' requires non-empty 'cwd' directory."
                        .to_string()
                })?;
            let repo_dir = std::path::Path::new(cwd);
            if !repo_dir.is_dir() {
                return Err(format!(
                    "kite_memory action='git_sync_export' directory '{cwd}' does not exist."
                ));
            }
            let report = pm
                .export_project_git_chunks(project_key, repo_dir)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        "git_sync_import" => {
            let cwd = args
                .get("cwd")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    "kite_memory action='git_sync_import' requires non-empty 'cwd' directory."
                        .to_string()
                })?;
            let repo_dir = std::path::Path::new(cwd);
            if !repo_dir.is_dir() {
                return Err(format!(
                    "kite_memory action='git_sync_import' directory '{cwd}' does not exist."
                ));
            }
            let report = pm
                .import_project_git_chunks(project_key, repo_dir)
                .map_err(|e| e.to_string())?;
            serde_json::to_value(report).map_err(|e| e.to_string())
        }
        other => Err(format!(
            "Action '{other}' is not supported for project memory."
        )),
    }
}
