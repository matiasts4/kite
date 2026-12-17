use crate::persist::{
    get_agent_provenance, is_argos_primary_agent_id, list_agents_snapshot, AgentProfile,
};
use crate::quick_notes::store::{
    broadcast_quick_notes_changed, get_quick_note_at, update_quick_note_at, QuickNoteItem,
    QuickNoteStatus, UpdateQuickNoteInput,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DispatchQuickNoteResult {
    pub note: QuickNoteItem,
    pub dispatched: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedAgentCandidate {
    pub id: String,
    pub name: String,
    pub template_id: Option<String>,
}

pub fn resolve_target_agent_from_candidates(
    candidates: &[ResolvedAgentCandidate],
    requested: Option<&str>,
) -> Option<ResolvedAgentCandidate> {
    let clean_req = requested.map(str::trim).filter(|s| !s.is_empty());

    if let Some(target) = clean_req {
        if let Some(exact_id) = candidates.iter().find(|c| c.id.eq_ignore_ascii_case(target)) {
            return Some(exact_id.clone());
        }
        if let Some(by_tpl) = candidates.iter().find(|c| {
            c.template_id
                .as_deref()
                .map(|t| t.eq_ignore_ascii_case(target))
                .unwrap_or(false)
        }) {
            return Some(by_tpl.clone());
        }
        let lower = target.to_ascii_lowercase();
        if lower == "evolution" || lower == "evolution-architect" {
            if let Some(evo) = candidates.iter().find(|c| {
                c.template_id.as_deref() == Some("evolution-architect")
                    || c.name.to_ascii_lowercase().contains("evolution")
            }) {
                return Some(evo.clone());
            }
        }
        if lower == "argos" {
            if let Some(argos) = candidates.iter().find(|c| {
                is_argos_primary_agent_id(&c.id)
                    || c.template_id.as_deref() == Some("argos")
                    || c.name.eq_ignore_ascii_case("argos")
            }) {
                return Some(argos.clone());
            }
        }
        if let Some(by_name) = candidates
            .iter()
            .find(|c| c.name.eq_ignore_ascii_case(target))
        {
            return Some(by_name.clone());
        }
        return None;
    }

    // Default auto routing: prefer Evolution Architect if installed, otherwise Argos.
    candidates
        .iter()
        .find(|c| {
            c.template_id.as_deref() == Some("evolution-architect")
                || c.name.to_ascii_lowercase().contains("evolution")
        })
        .or_else(|| {
            candidates.iter().find(|c| {
                is_argos_primary_agent_id(&c.id)
                    || c.template_id.as_deref() == Some("argos")
                    || c.name.eq_ignore_ascii_case("argos")
            })
        })
        .cloned()
}

pub fn build_quick_note_investigation_prompt(note: &QuickNoteItem) -> String {
    let mut lines = vec![
        format!("Quick Note Investigation Request (id: `{}`)", note.id),
        String::new(),
        format!("Builder Idea: {}", note.text),
    ];
    if let Some(ws) = note.workspace_id.as_deref().filter(|s| !s.is_empty()) {
        lines.push(format!("Workspace Scope: `{ws}`"));
    }
    lines.push(String::new());
    lines.push("Instructions:".to_string());
    lines.push(
        "1. Investigate this idea against the current codebase and active specs (read-only first)."
            .to_string(),
    );
    lines.push(
        "2. Surface your concrete recommendation as a structured suggestion via `kite_agent_suggest` (or Evolution Campaign proposal via `kite_campaign` if macro-scoped)."
            .to_string(),
    );
    lines.push(format!(
        "3. Update this quick note via `kite_notes(action=\"update\", id=\"{}\", status=\"suggested\", linked_suggestion_id=\"<id>\", agent_feedback=\"<concise 1-2 line outcome>\")`.",
        note.id
    ));
    lines.join("\n")
}

fn load_installed_agent_candidates() -> Vec<ResolvedAgentCandidate> {
    let profiles: Vec<AgentProfile> = list_agents_snapshot();
    profiles
        .into_iter()
        .map(|profile| {
            let prov = get_agent_provenance(&profile.id);
            let template_id = prov.template_id.or_else(|| {
                if is_argos_primary_agent_id(&profile.id) {
                    Some("argos".to_string())
                } else {
                    None
                }
            });
            ResolvedAgentCandidate {
                id: profile.id,
                name: profile.name,
                template_id,
            }
        })
        .collect()
}

pub fn dispatch_quick_note_to_agent_at(
    roaming_dir: &Path,
    note_id: &str,
    requested_target: Option<&str>,
) -> Result<DispatchQuickNoteResult, String> {
    let Some(note) = get_quick_note_at(roaming_dir, note_id) else {
        return Err(format!("Quick note '{}' not found.", note_id.trim()));
    };

    let effective_target = requested_target
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or(note.target_agent.as_deref());

    let candidates = load_installed_agent_candidates();
    let Some(agent) = resolve_target_agent_from_candidates(&candidates, effective_target) else {
        let updated = update_quick_note_at(
            roaming_dir,
            &note.id,
            UpdateQuickNoteInput {
                target_agent: effective_target.map(|t| Some(t.to_string())),
                ..Default::default()
            },
        )?;
        broadcast_quick_notes_changed("dispatch_unavailable", Some(&updated.id));
        return Ok(DispatchQuickNoteResult {
            note: updated,
            dispatched: false,
            agent_id: None,
            agent_name: None,
            thread_id: None,
            reason: Some(match effective_target {
                Some(target) => format!(
                    "No installed agent matched '{target}'. Install the agent in Agents view or pick Argos."
                ),
                None => "No installed Evolution Architect or Argos agent found.".to_string(),
            }),
        });
    };

    let chat_req = json!({
        "agentId": agent.id,
        "workspaceId": note.workspace_id,
    });
    let created_thread: Value = crate::chat_commands::create_agent_chat_sync(Some(chat_req));
    let thread_id = created_thread
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let prompt = build_quick_note_investigation_prompt(&note);
    let display_prompt = format!("Investigate Quick Note: {}", note.title);

    if let Some(ref tid) = thread_id {
        let _ = crate::chat_commands::rename_agent_chat_thread_sync(Some(json!({
            "threadId": tid,
            "title": format!("Idea: {}", note.title),
        })));
        let _ = crate::chat_commands::start_agent_chat_turn_sync(Some(json!({
            "agentId": agent.id,
            "threadId": tid,
            "prompt": prompt,
            "displayPrompt": display_prompt,
            "workspaceId": note.workspace_id,
        })));
    }

    let target_label = agent
        .template_id
        .clone()
        .unwrap_or_else(|| agent.id.clone());
    let updated = update_quick_note_at(
        roaming_dir,
        &note.id,
        UpdateQuickNoteInput {
            target_agent: Some(Some(target_label)),
            status: Some(QuickNoteStatus::Investigating),
            linked_agent_id: Some(Some(agent.id.clone())),
            linked_thread_id: Some(thread_id.clone()),
            ..Default::default()
        },
    )?;

    broadcast_quick_notes_changed("dispatched", Some(&updated.id));
    Ok(DispatchQuickNoteResult {
        note: updated,
        dispatched: thread_id.is_some(),
        agent_id: Some(agent.id),
        agent_name: Some(agent.name),
        thread_id,
        reason: None,
    })
}
