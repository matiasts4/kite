#![allow(unused_imports)]
use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

use super::types::*;
use super::cron::*;
use super::validation::*;
use super::notepad::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

pub(super) fn effective_commit_policy(record: &Value) -> &str {
    if effective_background_preset(record) == Some("commit_safety") {
        return "none";
    }
    match record.get("commitPolicy").and_then(Value::as_str).map(str::trim) {
        Some("local_only_guarded") => "local_only_guarded",
        _ => "none",
    }
}

pub(super) fn effective_permission_mode(record: &Value) -> String {
    match record.get("permissionMode") {
        Some(Value::String(_)) => validate_permission_mode(record.get("permissionMode"))
            .unwrap_or_else(|_| {
                default_permission_mode_for_agent(record.get("agentId").and_then(Value::as_str))
            }),
        _ => default_permission_mode_for_agent(record.get("agentId").and_then(Value::as_str)),
    }
}

pub(super) fn render_linked_skills_block(record: &Value, cwd: Option<&Path>) -> String {
    let refs = validate_linked_skill_refs(record.get("linkedSkillRefs")).unwrap_or_default();
    if refs.is_empty() {
        return String::new();
    }
    let home = crate::chat::utils::user_home_dir();
    let mut blocks = Vec::new();
    let mut total_chars = 0usize;
    for ref_key in refs {
        let Ok(loaded) =
            crate::agent_mind::skills::read_linked_skill_content(&ref_key, cwd, &home)
        else {
            continue;
        };
        let (eligible, _) = crate::agent_mind::skills::check_skill_eligibility(&loaded.frontmatter);
        if !eligible {
            continue;
        }
        let title = loaded
            .frontmatter
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&loaded.id);
        let desc = loaded
            .frontmatter
            .description
            .as_deref()
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let clipped_desc: String = if desc.chars().count() > 80 {
            let mut s: String = desc.chars().take(79).collect();
            s.push('…');
            s
        } else {
            desc
        };
        let mut entry = if clipped_desc.is_empty() {
            format!(
                "- **{title}** (`{}`) — load via `kite_skill(action=\"view\", id=\"{}\")`",
                loaded.ref_key, loaded.ref_key
            )
        } else {
            format!(
                "- **{title}** (`{}`) — {clipped_desc} (load via `kite_skill(action=\"view\", id=\"{}\")`)",
                loaded.ref_key, loaded.ref_key
            )
        };
        if loaded.frontmatter.always_inline {
            let body = loaded.body.trim();
            if !body.is_empty() {
                let clipped_body: String = body
                    .chars()
                    .take(crate::agent_mind::types::MAX_INLINE_SKILL_CHARS)
                    .collect();
                entry.push('\n');
                entry.push_str(&clipped_body);
            }
        }
        let entry_chars = entry.chars().count();
        if total_chars + entry_chars > MAX_LINKED_SKILLS_PROMPT_CHARS && !blocks.is_empty() {
            break;
        }
        total_chars += entry_chars;
        blocks.push(entry);
    }
    blocks.join("\n")
}

pub(super) fn compile_routine_prompt_with_root_at(_root: &Path, agent_id: &str, record: &Value) -> String {
    let base = record
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let workspace = record.get("workspaceId").and_then(Value::as_str);
    let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let mode = effective_routine_mode(record);

    let mut sections: Vec<String> = Vec::new();
    if !base.is_empty() {
        sections.push(base.to_string());
    }
    if mode == "look_around" {
        let suffix = crate::agent_suggestions::build_look_around_instruction_suffix_with_workspace_at(
            _root,
            agent_id,
            cwd.as_deref(),
        );
        if !suffix.trim().is_empty() {
            sections.push(suffix);
        }
    } else if mode == "safe_background" {
        let skills_block = render_linked_skills_block(record, cwd.as_deref());
        let suffix = crate::routines_safety::build_safe_background_instruction_suffix(
            effective_background_preset(record),
            effective_isolation_mode(record),
            effective_commit_policy(record),
            &skills_block,
        );
        if !suffix.trim().is_empty() {
            sections.push(suffix);
        }
    }
    if let Some(dir) = cwd.as_deref() {
        if dir.join("odd").join("tasks").is_dir() {
            crate::agent_mind::memory::maybe_sync_odd_corpus_for_roots(&[dir.to_path_buf()]);
            sections.push(
                "Context policy: query ODD specs and project history on demand with `kite_memory(action=\"search_project\", query=\"...\")` instead of relying on pushed dumps."
                    .to_string(),
            );
        }
    }
    sections.join("\n\n")
}

pub(super) fn compile_routine_prompt(agent_id: &str, record: &Value) -> String {
    compile_routine_prompt_with_root_at(&crate::agent_mind::agents_root(), agent_id, record)
}

pub(crate) fn is_routine_expired(record: &Value, now: i64) -> bool {
    record
        .get("deadlineUnixMs")
        .and_then(Value::as_i64)
        .is_some_and(|deadline| now >= deadline)
}

pub(crate) fn apply_oneshot_disable_in_list(
    list: &mut [Value],
    agent_id: &str,
    routine_id: &str,
) -> bool {
    let Some(record) = list
        .iter_mut()
        .find(|item| is_routine(item, agent_id, routine_id))
    else {
        return false;
    };
    if record.get("oneShot").and_then(Value::as_bool) == Some(true)
        && record.get("enabled").and_then(Value::as_bool) == Some(true)
    {
        record["enabled"] = json!(false);
        return true;
    }
    false
}

pub(super) fn resolve_routine_cwd_for_agent(agent_id: Option<&str>, workspace: Option<&str>) -> Option<PathBuf> {
    let stores_ready = crate::persist::stores_initialized();
    let explicit_place_roots: Vec<PathBuf> = if stores_ready {
        agent_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|aid| {
                crate::persist::agents().lock().ok().and_then(|list| {
                    list.iter().find(|a| a.id == aid).map(|a| {
                        crate::agents::resolve_agent_place_roots_only(&a.place_display_names)
                    })
                })
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    if let Some(ws) = workspace.map(str::trim).filter(|s| !s.is_empty()) {
        if stores_ready {
            if let Some(mapped) = crate::persist::workspace_path(ws) {
                let pb = PathBuf::from(mapped);
                if pb.is_dir()
                    && crate::agents::is_path_allowed_for_explicit_places(&explicit_place_roots, &pb)
                {
                    return Some(pb);
                }
            }
        }
        let direct = PathBuf::from(ws);
        if direct.is_dir()
            && crate::agents::is_path_allowed_for_explicit_places(&explicit_place_roots, &direct)
        {
            return Some(direct);
        }
        if stores_ready {
            for candidate in crate::persist::list_workspaces_snapshot() {
                if candidate.id == ws || candidate.display_name.eq_ignore_ascii_case(ws) {
                    if let Some(mapped) = crate::persist::workspace_path(&candidate.id) {
                        let pb = PathBuf::from(mapped);
                        if pb.is_dir()
                            && crate::agents::is_path_allowed_for_explicit_places(
                                &explicit_place_roots,
                                &pb,
                            )
                        {
                            return Some(pb);
                        }
                    }
                }
            }
        }
    }

    if !stores_ready {
        return None;
    }

    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        let agent_home = crate::agent_mind::get_agent_home_dir(aid);
        let agent_home_canon = agent_home.canonicalize().unwrap_or(agent_home);
        for root in crate::agents::resolve_agent_authorized_roots(Some(aid), None) {
            let root_canon = root.canonicalize().unwrap_or_else(|_| root.clone());
            if root_canon != agent_home_canon && root.is_dir() {
                return Some(root);
            }
        }
    }

    if !explicit_place_roots.is_empty() {
        return None;
    }

    for candidate in crate::persist::list_workspaces_snapshot() {
        if let Some(mapped) = crate::persist::workspace_path(&candidate.id) {
            let pb = PathBuf::from(mapped);
            if pb.is_dir() {
                return Some(pb);
            }
        }
    }

    None
}

pub(super) fn resolve_routine_cwd(workspace: Option<&str>) -> Option<PathBuf> {
    resolve_routine_cwd_for_agent(None, workspace)
}

