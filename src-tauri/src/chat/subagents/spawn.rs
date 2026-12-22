use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::*;
use crate::acp::{
    build_acp_tool_call, extract_mentions, merge_subagent_meta, AcpStreamEvent, SubagentMeta,
    SwarmMeta,
};
use crate::chat::models::default_mode;
use crate::chat::runtime::{live_cv, live_turns, push_event};
use crate::chat::threads::{blank_thread, chat_item, touch, upsert_item};
use crate::chat::utils::now_ms;
use crate::persist::{persist, threads, workspace_path};

pub(crate) fn set_thread_effort_option(thread: &mut Value, effort: &str) {
    thread["effort"] = json!(effort);
    if thread.get("providerOptions").and_then(Value::as_array).is_none() {
        thread["providerOptions"] = json!([]);
    }
    if let Some(opts) = thread.get_mut("providerOptions").and_then(Value::as_array_mut) {
        if let Some(existing) = opts
            .iter_mut()
            .find(|opt| opt.get("id").and_then(Value::as_str) == Some("effort"))
        {
            existing["value"] = json!(effort);
        } else {
            opts.push(json!({ "id": "effort", "value": effort }));
        }
    }
}

pub(crate) fn remembered_provider_defaults(provider: &str) -> (Option<String>, Option<String>) {
    let canon = crate::chat::models::canonical_thread_provider_id(provider)
        .unwrap_or(provider)
        .to_string();
    let Ok(all) = threads().lock() else {
        return (None, None);
    };
    let mut best_ts: i64 = -1;
    let mut best_model: Option<String> = None;
    let mut best_effort: Option<String> = None;
    for t in all.iter() {
        if t.get("startedByAgent").and_then(Value::as_bool) == Some(true)
            || t.get("profileId")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.trim().is_empty())
        {
            continue;
        }
        let Some(p) = t.get("provider").and_then(Value::as_str) else {
            continue;
        };
        let p_canon = crate::chat::models::canonical_thread_provider_id(p).unwrap_or(p);
        if !p_canon.eq_ignore_ascii_case(&canon) {
            continue;
        }
        let ts = t
            .get("updatedAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let model = t
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if let Some(ref m) = model {
            if crate::chat::models::model_likely_belongs_to_another_provider(&canon, m)
                || (!cfg!(test)
                    && crate::chat::models::validate_provider_model_selection(&canon, m).is_err())
            {
                continue;
            }
        }
        let effort = t
            .get("effort")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        if ts >= best_ts && (model.is_some() || effort.is_some()) {
            best_ts = ts;
            if model.is_some() {
                best_model = model;
            }
            if effort.is_some() {
                best_effort = effort;
            }
        }
    }
    (best_model, best_effort)
}

fn normalize_workspace_cmp_path(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix(r"\\?\")
        .unwrap_or(trimmed)
        .replace('\\', "/");
    let no_trail = stripped.trim_end_matches('/');
    if cfg!(windows) {
        no_trail.to_ascii_lowercase()
    } else {
        no_trail.to_string()
    }
}

fn resolve_workspace_id_for_dir(dir: &str) -> Option<String> {
    let target = normalize_workspace_cmp_path(dir);
    if target.is_empty() {
        return None;
    }
    let canon_target = std::fs::canonicalize(dir)
        .ok()
        .map(|p| normalize_workspace_cmp_path(&p.to_string_lossy()));
    let mut candidates: Vec<(String, String)> =
        crate::persist::all_workspace_paths().into_iter().collect();
    if !crate::persist::is_daemon_process() {
        let ids: Vec<String> = crate::persist::workspaces()
            .lock()
            .map(|ws| ws.iter().map(|w| w.id.clone()).collect())
            .unwrap_or_default();
        for id in ids {
            if !candidates.iter().any(|(existing, _)| existing == &id) {
                if let Some(p) = workspace_path(&id) {
                    candidates.push((id, p));
                }
            }
        }
    }
    for (ws_id, ws_path) in candidates {
        let ws_norm = normalize_workspace_cmp_path(&ws_path);
        let canon_ws = std::fs::canonicalize(&ws_path)
            .ok()
            .map(|p| normalize_workspace_cmp_path(&p.to_string_lossy()));
        if ws_norm == target
            || canon_target.as_deref() == Some(ws_norm.as_str())
            || canon_ws.as_deref() == Some(target.as_str())
            || (canon_target.is_some() && canon_target == canon_ws)
        {
            return Some(ws_id);
        }
    }
    None
}

pub(crate) fn resolve_subagent_daemon_tier(
    role: Option<&str>,
    explicit_tier: Option<&str>,
    requires_user_plugins: bool,
) -> &'static str {
    if requires_user_plugins
        || explicit_tier
            .map(str::trim)
            .is_some_and(|t| t.eq_ignore_ascii_case("full"))
    {
        return "full";
    }
    if explicit_tier
        .map(str::trim)
        .is_some_and(|t| t.eq_ignore_ascii_case("slim"))
    {
        return "slim";
    }
    let Some(trimmed_role) = role.map(str::trim).filter(|s| !s.is_empty()) else {
        return "full";
    };
    if let Some(spec) = crate::dispatch::role::find_builtin_role(trimmed_role) {
        return spec.daemon_tier;
    }
    let normalized_role = trimmed_role.to_ascii_lowercase();
    const SLIM_ROLE_KEYWORDS: [&str; 23] = [
        "research",
        "review",
        "verifier",
        "verify",
        "audit",
        "explore",
        "search",
        "lint",
        "check",
        "triage",
        "tracker",
        "sentinel",
        "scout",
        "watcher",
        "monitor",
        "narrator",
        "architect",
        "analyst",
        "security",
        "perf",
        "docs",
        "browser",
        "android",
    ];
    if SLIM_ROLE_KEYWORDS
        .iter()
        .any(|kw| normalized_role.contains(kw))
    {
        "slim"
    } else {
        "full"
    }
}

fn is_builtin_kite_plugin_id(id: &str) -> bool {
    matches!(
        id.trim().to_ascii_lowercase().as_str(),
        "kite-dispatch"
            | "dispatch"
            | "kite-ctx"
            | "ctx"
            | "kite-tasks"
            | "tasks"
            | "kite-diff"
            | "diff"
            | "swarm"
    )
}

pub(crate) fn agent_profile_requires_user_plugins(agent_id: Option<&str>) -> bool {
    let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let profile = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == aid).cloned());
    let Some(profile) = profile else {
        return false;
    };
    let disabled = crate::plugins::normalize_disabled_plugins(&profile.disabled_plugin_ids);
    if disabled.iter().any(|id| id == "*" || id == "all") {
        return false;
    }
    let discovered = crate::plugin_runtime::cached_discovered_plugins();
    let user_plugins: Vec<_> = discovered
        .iter()
        .filter(|plugin| {
            plugin.enabled
                && !is_builtin_kite_plugin_id(&plugin.dir_id)
                && !is_builtin_kite_plugin_id(&plugin.name)
        })
        .collect();
    if !user_plugins.is_empty() {
        return user_plugins.iter().any(|plugin| {
            !crate::plugins::is_plugin_disabled(&disabled, &plugin.dir_id)
                && !crate::plugins::is_plugin_disabled(&disabled, &plugin.name)
        });
    }
    // Preserve full customizations for explicit AgentProfile bindings unless
    // all plugins are disabled or every discovered user plugin is excluded.
    true
}

fn resolve_parent_thread_autonomy_for_spawn(
    parent_thread_id: Option<&str>,
) -> (Option<String>, Option<String>, Option<String>) {
    let Some(pid_raw) = parent_thread_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return (None, None, None);
    };
    fn clean_id(raw: &str) -> &str {
        raw.trim().strip_prefix("thread:").unwrap_or(raw).trim()
    }
    let (explicit_parent_mode, routine_id, ancestor_profile_id) = {
        let Ok(all) = threads().lock() else {
            return (None, None, None);
        };
        let mut visited: HashSet<String> = HashSet::new();
        let mut current = clean_id(pid_raw).to_string();
        let mut found_mode: Option<String> = None;
        let mut found_routine_id: Option<String> = None;
        let mut found_profile_id: Option<String> = None;
        for _hop in 0..3 {
            if current.is_empty() || !visited.insert(current.clone()) {
                break;
            }
            let Some(thread) = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str).map(clean_id) == Some(current.as_str()))
            else {
                break;
            };
            if found_profile_id.is_none() {
                found_profile_id = thread
                    .get("profileId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
            }
            if let Some(rid) = thread
                .get("routineId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                found_routine_id = Some(rid.to_string());
                if found_mode.is_none() {
                    found_mode = thread
                        .get("mode")
                        .and_then(Value::as_str)
                        .and_then(crate::autonomy::canonical_autonomy_mode)
                        .map(str::to_string);
                }
                break;
            }
            let is_user_source = thread
                .get("modeSource")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| s.eq_ignore_ascii_case("user"));
            if is_user_source {
                if let Some(m) = thread
                    .get("mode")
                    .and_then(Value::as_str)
                    .and_then(crate::autonomy::canonical_autonomy_mode)
                {
                    found_mode = Some(m.to_string());
                    break;
                }
            }
            let next_parent = thread
                .get("parentThreadId")
                .and_then(Value::as_str)
                .map(clean_id)
                .filter(|s| !s.is_empty())
                .or_else(|| {
                    thread
                        .get("swarmParentThreadId")
                        .and_then(Value::as_str)
                        .map(clean_id)
                        .filter(|s| !s.is_empty())
                });
            let Some(next) = next_parent else {
                break;
            };
            current = next.to_string();
        }
        (found_mode, found_routine_id, found_profile_id)
    };

    let routine_mode = routine_id.as_deref().and_then(|rid| {
        crate::persist::routines().lock().ok().and_then(|list| {
            list.iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(rid))
                .and_then(|r| r.get("permissionMode").and_then(Value::as_str))
                .and_then(crate::routines_safety::normalize_routine_autonomy_mode)
                .map(str::to_string)
        })
    });

    (
        explicit_parent_mode,
        routine_mode,
        ancestor_profile_id,
    )
}

pub fn spawn_child_subagent_thread(
    params: ChildSubagentSpawnParams,
) -> Result<ChildSubagentSpawnResult, String> {
    let parent_meta = params.parent_thread_id.as_deref().and_then(|pid| {
        let (p_provider, p_model, p_ws_id, p_raw_cwd) = {
            let all = threads().lock().ok()?;
            let parent = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(pid))?;
            (
                parent.get("provider").and_then(Value::as_str).map(str::to_string),
                parent.get("model").and_then(Value::as_str).map(str::to_string),
                parent.get("workspaceId").and_then(Value::as_str).map(str::to_string),
                parent
                    .get("worktreePath")
                    .or_else(|| parent.get("workingDirectory"))
                    .and_then(Value::as_str)
                    .map(str::to_string),
            )
        };
        let p_cwd = p_raw_cwd.or_else(|| p_ws_id.as_deref().and_then(workspace_path));
        Some((p_provider, p_model, p_ws_id, p_cwd))
    });

    let (parent_provider, parent_model, parent_workspace_id, parent_cwd) =
        parent_meta.unwrap_or((None, None, None, None));

    let base_cwd = parent_cwd
        .or(params.fallback_cwd)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    if let Some(ref cwd_str) = base_cwd {
        if crate::dispatch::cli_wire::is_plugin_config_directory(Path::new(cwd_str)) {
            return Err(format!(
                "refusing to spawn child subagent inside plugin configuration directory `{cwd_str}`"
            ));
        }
    }
    let resolved_workspace_id = parent_workspace_id.or_else(|| {
        base_cwd
            .as_deref()
            .and_then(resolve_workspace_id_for_dir)
    });

    let (settings_prov, settings_model, settings_effort) =
        crate::subagent_settings::get_subagent_settings().resolve_thread_selection_defaults(
            params.provider.as_deref(),
            params.model.as_deref(),
            params.effort.as_deref(),
        );

    let provider = settings_prov
        .as_deref()
        .or(params.provider.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
        .map(str::to_ascii_lowercase)
        .or_else(|| parent_provider.clone())
        .unwrap_or_else(|| "antigravity".to_string());

    let (remembered_model, _remembered_effort) = remembered_provider_defaults(&provider);

    let child_id = uuid::Uuid::new_v4().to_string();
    let short_id: String = child_id.chars().filter(|c| *c != '-').take(8).collect();

    let requested_model = settings_model
        .or_else(|| {
            params
                .model
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("inherit"))
                .map(str::to_string)
        })
        .or_else(|| {
            let available_ids = if cfg!(test) {
                crate::chat::models::cached_provider_model_ids(&provider)
            } else {
                let cached = crate::chat::models::cached_provider_model_ids(&provider);
                if !cached.is_empty() {
                    cached
                } else {
                    crate::chat::models::provider_models(&provider, false)
                        .get("models")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|m| m.get("id").and_then(Value::as_str).map(str::to_string))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                }
            };
            crate::subagent_settings::pick_lightweight_model_for_provider(
                &provider,
                &available_ids,
                parent_model.as_deref(),
            )
        })
        .or_else(|| {
            remembered_model
                .clone()
                .filter(|m| !crate::subagent_settings::is_heavy_or_deep_thinking_model(m))
        });

    let title = resolve_subagent_mission_title(
        params.title.as_deref(),
        params.role.as_deref(),
        &params.task,
        &provider,
    );

    let profile_id = params
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut child = blank_thread(
        &child_id,
        profile_id,
        &title,
        &provider,
        resolved_workspace_id.as_deref(),
    );
    child["model"] = requested_model
        .as_ref()
        .map(|model| json!(model))
        .unwrap_or(Value::Null);
    let explicit_mode = params
        .mode
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let (parent_thread_mode, parent_routine_mode, parent_profile_id) =
        resolve_parent_thread_autonomy_for_spawn(params.parent_thread_id.as_deref());
    let effective_agent_id = profile_id.or(parent_profile_id.as_deref());
    let agent_default_mode = effective_agent_id.and_then(|aid| {
        crate::persist::list_agents_snapshot()
            .into_iter()
            .find(|a| a.id == aid)
            .and_then(|a| a.default_mode)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    });
    let global_default_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode();
    let autonomy_res = crate::autonomy::resolve_effective_autonomy(
        &crate::autonomy::AutonomyContext {
            estop_active: crate::estop::is_estop_active(),
            provider: Some(provider.as_str()),
            routine_mode: parent_routine_mode.as_deref(),
            thread_mode: explicit_mode,
            thread_mode_source: explicit_mode.map(|_| "user"),
            parent_thread_mode: parent_thread_mode.as_deref(),
            agent_default_mode: agent_default_mode.as_deref(),
            global_default_mode: Some(global_default_mode),
            ..Default::default()
        },
        &crate::autonomy::AutonomyAction::GeneralTool,
    );
    let resolved_mode = if let Some(explicit) = explicit_mode {
        crate::autonomy::canonical_autonomy_mode(explicit)
            .unwrap_or(explicit)
            .to_string()
    } else if !autonomy_res.requested_mode.is_empty() {
        autonomy_res.requested_mode.clone()
    } else {
        default_mode(&provider).to_string()
    };
    child["mode"] = json!(resolved_mode);
    child["modeSource"] = json!(if explicit_mode.is_some() {
        "user"
    } else {
        "inherited"
    });
    child["startedByAgent"] = json!(true);
    child["sideChat"] = json!(true);
    child["ephemeral"] = json!(true);
    if let Some(ref pid) = params.parent_thread_id {
        child["parentThreadId"] = json!(pid);
    }
    if let Some(ref role) = params.role.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        child["subagentRole"] = json!(role);
    }
    child["subagentTitle"] = json!(title);
    if provider.eq_ignore_ascii_case("antigravity") || provider.eq_ignore_ascii_case("agy") {
        let requires_user_plugins = agent_profile_requires_user_plugins(profile_id);
        let tier = resolve_subagent_daemon_tier(
            params.role.as_deref(),
            None,
            requires_user_plugins,
        );
        child["daemonTier"] = json!(tier);
    }
    let workspace_mode = match params.workspace_mode.trim().to_ascii_lowercase().as_str() {
        "share" | "shared" | "worktree" => "share".to_string(),
        "branch" | "branched" => "branch".to_string(),
        _ => "inherit".to_string(),
    };
    child["workspaceMode"] = json!(workspace_mode);
    let sanitized_effort = crate::subagent_settings::sanitize_subagent_effort(
        &provider,
        requested_model.as_deref(),
        parent_model.as_deref(),
        settings_effort.as_deref(),
    );
    if let Some(ref eff) = sanitized_effort {
        set_thread_effort_option(&mut child, eff);
    } else {
        child["effort"] = Value::Null;
        child["providerOptions"] = json!([]);
    }

    let mut final_cwd = base_cwd.clone();
    if workspace_mode == "share" || workspace_mode == "branch" {
        let base_str = base_cwd.ok_or_else(|| {
            format!("cannot provision {workspace_mode} worktree without a repository path")
        })?;
        let base_path = PathBuf::from(&base_str);
        let repo_root = resolve_git_repo_root(&base_path).unwrap_or(base_path);
        let wt_path = provision_subagent_worktree(&repo_root, &workspace_mode, &short_id)?;
        let wt_str = wt_path.to_string_lossy().to_string();
        child["worktreePath"] = json!(wt_str);
        child["workingDirectory"] = json!(wt_str);
        final_cwd = Some(wt_str);
    } else if let Some(ref cwd_str) = final_cwd {
        child["workingDirectory"] = json!(cwd_str);
    }

    let final_model = child
        .get("model")
        .and_then(Value::as_str)
        .map(str::to_string);

    {
        let mut all_threads = threads().lock().unwrap();
        all_threads.push(child);
    }

    let claimed_tool_id = params.parent_thread_id.as_deref().and_then(|pid| {
        let all_threads = threads().lock().ok()?;
        let parent = all_threads
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(pid))?;
        let items = parent.get("items").and_then(Value::as_array)?;
        let target_role = params.role.as_deref().unwrap_or("");
        find_reclaimable_unbound_subagent_call_id(items, target_role, &params.task)
    });

    let tool_call_id = claimed_tool_id.unwrap_or_else(|| format!("dispatch-subagent-{child_id}"));
    let tool_item = json!({
        "id": tool_call_id,
        "kind": "tool",
        "toolName": "dispatch_subagent",
        "toolKind": "subagent",
        "title": title,
        "detail": params.task,
        "text": "",
        "status": "running",
        "createdAtUnixMs": now_ms(),
        "subagentMeta": {
            "subagentId": child_id,
            "role": params.role.unwrap_or_else(|| format!("Subagent ({provider})")),
            "title": title,
            "typeName": provider,
            "provider": provider,
            "model": final_model,
            "workspaceMode": workspace_mode,
            "prompt": params.task,
            "status": "running",
            "childThreadId": child_id,
            "stepCount": 0
        }
    });

    if let Some(pid) = params.parent_thread_id.as_deref() {
        {
            let mut all_threads = threads().lock().unwrap();
            if let Some(parent) = all_threads
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(pid))
            {
                upsert_item(parent, &tool_item);
                reconcile_duplicate_subagent_state(parent);
                touch(parent);
            }
        }
        let mut pushed_to_live_turn = false;
        if let Ok(mut live) = live_turns().lock() {
            if let Some(run_id) = live.by_thread.get(pid).cloned() {
                if let Some(run) = live.runs.get_mut(&run_id) {
                    push_event(run, json!({ "kind": "upsert", "item": tool_item.clone() }));
                    pushed_to_live_turn = true;
                }
            }
        }
        live_cv().notify_all();
        record_subagent_tool_call(pid, &tool_item);
        crate::agent_items::record_work_link_for_subagent_spawn(
            pid,
            &child_id,
            Some(&tool_call_id),
            final_cwd.as_deref(),
        );
        if !pushed_to_live_turn {
            emit_subagent_event(json!({
                "kind": "subagentItemUpserted",
                "threadId": pid,
                "item": tool_item,
            }));
        }
    }

    persist();
    Ok(ChildSubagentSpawnResult {
        child_thread_id: child_id,
        provider,
        model: final_model,
        working_directory: final_cwd,
    })
}

pub(crate) fn is_terminal_subagent_item(item: &Value) -> bool {
    let top_status = item
        .get("status")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let meta_status = item
        .pointer("/subagentMeta/status")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    [top_status, meta_status].into_iter().any(|status| {
        status.eq_ignore_ascii_case("completed")
            || status.eq_ignore_ascii_case("failed")
            || status.eq_ignore_ascii_case("error")
            || status.eq_ignore_ascii_case("killed")
            || status.eq_ignore_ascii_case("done")
            || status.eq_ignore_ascii_case("exited")
    })
}

pub(crate) fn find_reclaimable_unbound_subagent_call_id(
    items: &[Value],
    target_role: &str,
    target_prompt: &str,
) -> Option<String> {
    let target_role = target_role.trim();
    let target_prompt = target_prompt.trim();

    let is_eligible_unbound = |it: &&Value| -> bool {
        let id = it.get("id").and_then(Value::as_str).unwrap_or("");
        if id.is_empty()
            || id.starts_with("dispatch-subagent-")
            || it.get("toolKind").and_then(Value::as_str) != Some("subagent")
        {
            return false;
        }
        if is_terminal_subagent_item(it) {
            return false;
        }
        let is_batch_wrapper = super::dedup::is_batch_subagent_wrapper_item(it);
        if is_batch_wrapper {
            return false;
        }
        let has_cid = it
            .pointer("/subagentMeta/childThreadId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
        !has_cid
    };

    if !target_prompt.is_empty() {
        if let Some(id) = items
            .iter()
            .rev()
            .filter(&is_eligible_unbound)
            .find(|it| {
                let it_prompt = it
                    .pointer("/subagentMeta/prompt")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                it_prompt == target_prompt
            })
            .and_then(|it| it.get("id").and_then(Value::as_str).map(str::to_string))
        {
            return Some(id);
        }
    }

    if !target_role.is_empty() {
        if let Some(id) = items
            .iter()
            .rev()
            .filter(&is_eligible_unbound)
            .find(|it| {
                let it_role = it
                    .pointer("/subagentMeta/role")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim();
                it_role.eq_ignore_ascii_case(target_role)
            })
            .and_then(|it| it.get("id").and_then(Value::as_str).map(str::to_string))
        {
            return Some(id);
        }
    }

    items
        .iter()
        .rev()
        .filter(&is_eligible_unbound)
        .find(|it| {
            let it_role = it
                .pointer("/subagentMeta/role")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            let it_prompt = it
                .pointer("/subagentMeta/prompt")
                .and_then(Value::as_str)
                .unwrap_or("")
                .trim();
            if !target_prompt.is_empty() && !it_prompt.is_empty() && it_prompt != target_prompt {
                return false;
            }
            let role_is_specific = !it_role.is_empty()
                && !it_role.eq_ignore_ascii_case("subagent")
                && !it_role.starts_with("Subagent (");
            if !target_role.is_empty()
                && role_is_specific
                && !it_role.eq_ignore_ascii_case(target_role)
            {
                return false;
            }
            matches!(
                it.get("status").and_then(Value::as_str),
                Some("running" | "inProgress" | "pending" | "in_progress")
            )
        })
        .and_then(|it| it.get("id").and_then(Value::as_str).map(str::to_string))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::threads::remove_thread;

    struct CleanupThread(String);

    impl Drop for CleanupThread {
        fn drop(&mut self) {
            remove_thread(&self.0);
        }
    }

    #[test]
    fn spawned_child_subagent_thread_is_marked_ephemeral() {
        let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: None,
            provider: Some("antigravity".to_string()),
            model: Some("gemini-3-flash".to_string()),
            effort: None,
            role: Some("Explorer".to_string()),
            title: None,
            agent_id: None,
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Check ephemeral flag".to_string(),
        })
        .expect("spawn child subagent thread");
        let _cleanup = CleanupThread(spawned.child_thread_id.clone());

        {
            let all = threads().lock().unwrap();
            let child = all
                .iter()
                .find(|t| {
                    t.get("id").and_then(Value::as_str) == Some(spawned.child_thread_id.as_str())
                })
                .expect("child thread persisted");
            assert_eq!(
                child.get("startedByAgent").and_then(Value::as_bool),
                Some(true)
            );
            assert_eq!(child.get("sideChat").and_then(Value::as_bool), Some(true));
            assert_eq!(child.get("ephemeral").and_then(Value::as_bool), Some(true));
        }
    }

    #[test]
    fn resolve_subagent_daemon_tier_uses_builtin_catalog_and_extended_pack_keywords() {
        for slim_role in [
            "tracker",
            "sentinel",
            "scout",
            "watcher",
            "researcher",
            "architect",
            "analyst",
            "security",
            "perf",
            "docs",
            "browser",
            "android",
            "monitor",
            "narrator",
        ] {
            assert_eq!(
                resolve_subagent_daemon_tier(Some(slim_role), None, false),
                "slim",
                "expected slim daemon tier for {slim_role}"
            );
            assert_eq!(
                resolve_subagent_daemon_tier(Some(slim_role), Some("full"), false),
                "full",
                "explicit full tier must override {slim_role}"
            );
            assert_eq!(
                resolve_subagent_daemon_tier(Some(slim_role), None, true),
                "full",
                "requires_user_plugins must force full tier for {slim_role}"
            );
        }

        for r in ["hunter", "frontend", "backend", "debugger", "refactorer", "tester"] {
            assert_eq!(resolve_subagent_daemon_tier(Some(r), None, false), "slim", "{r}");
            assert_eq!(resolve_subagent_daemon_tier(Some(r), Some("full"), false), "full", "{r}");
            assert_eq!(resolve_subagent_daemon_tier(Some(r), None, true), "full", "{r}");
        }
    }

    #[test]
    fn spawn_child_on_idle_parent_persists_canonical_subagent_item_and_run() {
        let parent_id = format!("voice-idle-parent-{}", uuid::Uuid::new_v4().simple());
        let _parent_cleanup = CleanupThread(parent_id.clone());
        {
            let parent = blank_thread(&parent_id, None, "Voice Parent", "claude", None);
            threads().lock().unwrap().push(parent);
        }

        let spawned = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(parent_id.clone()),
            provider: Some("claude".to_string()),
            model: Some("claude-sonnet-4-6".to_string()),
            effort: None,
            role: Some("Explorer".to_string()),
            title: None,
            agent_id: None,
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Audit auth module from voice mode".to_string(),
        })
        .expect("spawn child subagent on idle voice parent");
        let _child_cleanup = CleanupThread(spawned.child_thread_id.clone());

        let all = threads().lock().unwrap();
        let parent = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(parent_id.as_str()))
            .expect("parent thread persisted");
        let items = parent
            .get("items")
            .and_then(Value::as_array)
            .expect("parent items array");
        let sub_item = items
            .iter()
            .find(|it| {
                it.pointer("/subagentMeta/childThreadId").and_then(Value::as_str)
                    == Some(spawned.child_thread_id.as_str())
            })
            .expect("canonical subagent tool item persisted on idle parent");
        assert_eq!(sub_item.get("toolKind").and_then(Value::as_str), Some("subagent"));
        assert_eq!(sub_item.get("toolName").and_then(Value::as_str), Some("dispatch_subagent"));
        assert_eq!(sub_item.get("status").and_then(Value::as_str), Some("running"));

        let runs = parent
            .get("subagentRuns")
            .and_then(Value::as_array)
            .expect("parent subagentRuns array");
        assert!(
            runs.iter().any(|r| {
                r.get("childThreadId").and_then(Value::as_str)
                    == Some(spawned.child_thread_id.as_str())
            }),
            "expected matching subagentRun recorded on idle parent"
        );
    }

    #[test]
    fn subagent_without_explicit_mode_inherits_parent_full_access_up_to_3_hops_and_stamps_mode_source() {
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let created = crate::agents::create_agent(Some(json!({
            "name": format!("Restrictive Agent {suffix}"),
            "engine": "antigravity",
            "brief": "Agent whose defaultMode is readOnly",
            "defaultMode": "readOnly"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        let root_id = format!("thr-spawn-root-{suffix}");
        let hop1_id = format!("thr-spawn-hop1-{suffix}");
        let hop2_id = format!("thr-spawn-hop2-{suffix}");
        let _c0 = CleanupThread(root_id.clone());
        let _c1 = CleanupThread(hop1_id.clone());
        let _c2 = CleanupThread(hop2_id.clone());

        {
            let mut root = blank_thread(&root_id, Some(&aid), "Root", "claude", None);
            root["mode"] = json!("fullAccess");
            root["modeSource"] = json!("user");

            let mut hop1 = blank_thread(&hop1_id, Some(&aid), "Hop1", "claude", None);
            hop1["parentThreadId"] = json!(root_id);
            hop1["mode"] = json!("acceptEdits");
            hop1["modeSource"] = json!("inherited");

            let mut hop2 = blank_thread(&hop2_id, Some(&aid), "Hop2", "claude", None);
            hop2["parentThreadId"] = json!(hop1_id);
            hop2["mode"] = json!("acceptEdits");
            hop2["modeSource"] = json!("inherited");

            let mut all = threads().lock().unwrap();
            all.push(root);
            all.push(hop1);
            all.push(hop2);
        }

        // Hop 3 child spawned without explicit params.mode inherits root's fullAccess (overriding agent's readOnly)
        let spawned_inherited = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(hop2_id.clone()),
            provider: Some("claude".to_string()),
            model: Some("claude-sonnet-4-6".to_string()),
            effort: None,
            role: Some("Explorer".to_string()),
            title: None,
            agent_id: Some(aid.clone()),
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Inherit fullAccess across 3 hops".to_string(),
        })
        .expect("spawn inherited child");
        let _c3 = CleanupThread(spawned_inherited.child_thread_id.clone());

        // Child spawned with explicit params.mode sets modeSource="user"
        let spawned_explicit = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(hop2_id.clone()),
            provider: Some("claude".to_string()),
            model: Some("claude-sonnet-4-6".to_string()),
            effort: None,
            role: Some("Explorer".to_string()),
            title: None,
            agent_id: Some(aid.clone()),
            mode: Some("acceptEdits".to_string()),
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Explicit mode child".to_string(),
        })
        .expect("spawn explicit child");
        let _c4 = CleanupThread(spawned_explicit.child_thread_id.clone());

        {
            let all = threads().lock().unwrap();
            let child_inh = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(spawned_inherited.child_thread_id.as_str()))
                .unwrap();
            assert_eq!(child_inh["mode"], json!("fullAccess"));
            assert_eq!(child_inh["modeSource"], json!("inherited"));

            let child_exp = all
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(spawned_explicit.child_thread_id.as_str()))
                .unwrap();
            assert_eq!(child_exp["mode"], json!("acceptEdits"));
            assert_eq!(child_exp["modeSource"], json!("user"));
        }

        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn spawn_child_resolves_explicit_and_derived_mission_titles_preserving_role_slug() {
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let parent_id = format!("thr-title-parent-{suffix}");
        let _p_clean = CleanupThread(parent_id.clone());
        {
            let parent = blank_thread(&parent_id, None, "Title Parent", "antigravity", None);
            threads().lock().unwrap().push(parent);
        }

        // 1. Explicit mission title preserved alongside built-in role slug `hunter`
        let explicit = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(parent_id.clone()),
            provider: Some("antigravity".to_string()),
            model: None,
            effort: None,
            role: Some("hunter".to_string()),
            title: Some("Fix draft tab spinner".to_string()),
            agent_id: None,
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Investigate why draft tabs stay loading".to_string(),
        })
        .expect("spawn explicit title child");
        let _c1 = CleanupThread(explicit.child_thread_id.clone());

        // 2. Omitted title with built-in role slug `sentinel` derives task-oriented title
        let derived = spawn_child_subagent_thread(ChildSubagentSpawnParams {
            parent_thread_id: Some(parent_id.clone()),
            provider: Some("antigravity".to_string()),
            model: None,
            effort: None,
            role: Some("sentinel".to_string()),
            title: None,
            agent_id: None,
            mode: None,
            workspace_mode: "inherit".to_string(),
            fallback_cwd: None,
            task: "Audit IPC handler permissions and schemas".to_string(),
        })
        .expect("spawn derived title child");
        let _c2 = CleanupThread(derived.child_thread_id.clone());

        let all = threads().lock().unwrap();
        let c1 = all
            .iter()
            .find(|t| t["id"].as_str() == Some(explicit.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(c1["subagentRole"], json!("hunter"));
        assert_eq!(c1["subagentTitle"], json!("Fix draft tab spinner"));
        assert_eq!(c1["title"], json!("Fix draft tab spinner"));

        let c2 = all
            .iter()
            .find(|t| t["id"].as_str() == Some(derived.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(c2["subagentRole"], json!("sentinel"));
        assert_eq!(
            c2["subagentTitle"],
            json!("Audit IPC handler permissions and schemas")
        );
        assert_eq!(
            c2["title"],
            json!("Audit IPC handler permissions and schemas")
        );

        let parent = all
            .iter()
            .find(|t| t["id"].as_str() == Some(parent_id.as_str()))
            .unwrap();
        let runs = parent["subagentRuns"].as_array().unwrap();
        let r1 = runs
            .iter()
            .find(|r| r["childThreadId"].as_str() == Some(explicit.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(r1["role"], json!("hunter"));
        assert_eq!(r1["title"], json!("Fix draft tab spinner"));

        let r2 = runs
            .iter()
            .find(|r| r["childThreadId"].as_str() == Some(derived.child_thread_id.as_str()))
            .unwrap();
        assert_eq!(r2["role"], json!("sentinel"));
        assert_eq!(
            r2["title"],
            json!("Audit IPC handler permissions and schemas")
        );
    }
}

