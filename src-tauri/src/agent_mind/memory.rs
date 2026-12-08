use crate::agent_mind::skills::{
    check_skill_eligibility, is_skill_enabled, parse_skill_frontmatter,
    read_linked_skill_content_in_roots, read_skill_source, read_skills, read_skills_meta,
    resolve_skill_file,
};
use crate::agent_mind::types::{
    AgentMindError, TextRecord, MEMORY_BYTE_LIMIT, MEMORY_CHAR_BUDGET, USER_CHAR_BUDGET,
};
use crate::agent_mind::utils::{
    agents_root, empty_revision, ensure_agent_id, get_agent_home_dir,
    prepare_file, read_regular, read_text_record, sha256_hex,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

pub(crate) fn clamp_memory_budget(configured: Option<i64>) -> usize {
    match configured {
        Some(v) if v > 0 => (v as usize).min(MEMORY_BYTE_LIMIT),
        _ => MEMORY_CHAR_BUDGET,
    }
}

pub(crate) fn resolve_agent_memory_budget(agent_id: &str) -> usize {
    let configured = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|items| {
            items
                .iter()
                .find(|a| a.id == agent_id)
                .and_then(|a| a.memory_budget)
        });
    clamp_memory_budget(configured)
}

fn read_shared_user_record(root: &Path, agent_id: &str) -> TextRecord {
    let shared = root.join("user.txt");
    if shared.exists() {
        return read_text_record(&shared, "userUnreadable");
    }
    let legacy = root.join(agent_id).join("user.txt");
    if legacy.exists() {
        return read_text_record(&legacy, "userUnreadable");
    }
    read_text_record(&shared, "userUnreadable")
}

pub fn load_agent_mind_at(root: &Path, agent_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _ = crate::agent_mind::home::sync_memory_files_at(root, agent_id);
    let dir = root.join(agent_id);
    let memory = read_text_record(&dir.join("memory.txt"), "memoryUnreadable");
    let user = read_shared_user_record(root, agent_id);
    let (skills, mut read_issues) = read_skills(&dir.join("skills"));
    if !dir.join("AGENTS.md").exists() {
        let _ = sync_agent_instructions(root, agent_id);
    }
    if let Some(issue) = memory.issue {
        read_issues.push(issue);
    }
    if let Some(issue) = user.issue {
        read_issues.push(issue);
    }
    read_issues.truncate(515);
    let memory_meta = load_memory_meta_map(root, agent_id);
    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    Ok(json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "memory": memory.text,
        "user": user.text,
        "skills": skills,
        "linkedSkillRefs": linked_skill_refs,
        "memoryUpdatedAtUnixMs": memory.updated_at,
        "userUpdatedAtUnixMs": user.updated_at,
        "memoryRevision": memory.revision,
        "userRevision": user.revision,
        "memoryMeta": memory_meta,
        "readIssues": read_issues,
    }))
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryEntryMeta {
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub archived: bool,
    #[serde(default)]
    pub last_verified_at_unix_ms: i64,
}

pub fn memory_entry_key(entry_text: &str) -> String {
    normalize_memory_line(entry_text)
        .chars()
        .take(160)
        .collect()
}

pub fn memory_meta_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("memory-meta.json")
}

pub fn load_memory_meta_map(
    root: &Path,
    agent_id: &str,
) -> std::collections::HashMap<String, MemoryEntryMeta> {
    fs::read_to_string(memory_meta_path(root, agent_id))
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default()
}

pub fn update_memory_meta_at(
    root: &Path,
    agent_id: &str,
    entry_text: &str,
    action: &str,
    now_unix_ms: i64,
) -> Result<std::collections::HashMap<String, MemoryEntryMeta>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let key = memory_entry_key(entry_text);
    let mut map = load_memory_meta_map(root, agent_id);
    let mut meta = map.get(&key).cloned().unwrap_or_default();
    match action {
        "pin" => meta.pinned = true,
        "unpin" => meta.pinned = false,
        "archive" => {
            meta.archived = true;
            meta.pinned = false;
        }
        "unarchive" => meta.archived = false,
        "verify" => meta.last_verified_at_unix_ms = now_unix_ms,
        _ => {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Unknown memory metadata action.",
            ))
        }
    }
    if meta.last_verified_at_unix_ms == 0 {
        meta.last_verified_at_unix_ms = now_unix_ms;
    }
    map.insert(key, meta);
    let dir = root.join(agent_id);
    fs::create_dir_all(&dir).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not create agent directory.")
    })?;
    let body = serde_json::to_string_pretty(&map).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize memory metadata.")
    })?;
    fs::write(memory_meta_path(root, agent_id), body).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not write memory metadata.")
    })?;
    Ok(map)
}

fn normalize_memory_line(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('-').trim();
    let stripped = trimmed
        .strip_prefix("Decision:")
        .or_else(|| trimmed.strip_prefix("Convention:"))
        .or_else(|| trimmed.strip_prefix("Constraint:"))
        .or_else(|| trimmed.strip_prefix("Preference:"))
        .unwrap_or(trimmed);
    stripped
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join(" ")
}

/// Computes normalized token Jaccard similarity in `[0.0, 1.0]` for fuzzy memory deduplication.
pub fn jaccard_similarity(a: &str, b: &str) -> f64 {
    let norm_a = normalize_memory_line(a);
    let norm_b = normalize_memory_line(b);
    let set_a: std::collections::HashSet<&str> = norm_a.split_whitespace().collect();
    let set_b: std::collections::HashSet<&str> = norm_b.split_whitespace().collect();
    if set_a.is_empty() && set_b.is_empty() {
        return 1.0;
    }
    if set_a.is_empty() || set_b.is_empty() {
        return 0.0;
    }
    let inter = set_a.intersection(&set_b).count() as f64;
    let union = set_a.union(&set_b).count() as f64;
    if union == 0.0 {
        0.0
    } else {
        inter / union
    }
}

pub fn find_similar_memory_entries(
    existing: &str,
    candidate: &str,
    threshold: f64,
) -> Vec<(usize, String, f64)> {
    let mut hits = Vec::new();
    for (idx, line) in existing.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let sim = jaccard_similarity(trimmed, candidate);
        if sim >= threshold {
            hits.push((idx, trimmed.to_string(), sim));
        }
    }
    hits.sort_by(|a, b| b.2.partial_cmp(&a.2).unwrap_or(std::cmp::Ordering::Equal));
    hits
}

pub(crate) fn memory_path(root: &Path, agent_id: &str, target: &str) -> Result<PathBuf, AgentMindError> {
    match target {
        "memory" => Ok(root.join(agent_id).join("memory.txt")),
        "user" => Ok(root.join("user.txt")),
        _ => Err(AgentMindError::new(
            "agent_data_failed",
            "That memory target is not available.",
        )),
    }
}

pub(crate) fn revision_matches(path: &Path, expected: Option<&str>) -> Result<(), AgentMindError> {
    match read_regular(path) {
        Ok(None) if expected.is_none() || expected == Some(empty_revision().as_str()) => Ok(()),
        Ok(None) => Err(AgentMindError::new(
            "agent_data_conflict",
            "This agent data changed. Reload it before saving again.",
        )),
        Ok(Some(bytes)) => {
            let current = sha256_hex(&bytes);
            if expected == Some(current.as_str()) {
                Ok(())
            } else {
                Err(AgentMindError::new(
                    "agent_data_conflict",
                    "This agent data changed. Reload it before saving again.",
                ))
            }
        }
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "Agent data could not be read, so Kite left it unchanged.",
        )),
    }
}

pub(crate) fn write_agent_memory_at(
    root: &Path,
    agent_id: &str,
    target: &str,
    text: &str,
    edit_kind: &str,
    expected_revision: Option<&str>,
) -> Result<Value, AgentMindError> {
    write_agent_memory_at_with_budget(
        root,
        agent_id,
        target,
        text,
        edit_kind,
        expected_revision,
        None,
    )
}

pub(crate) fn write_agent_memory_at_with_budget(
    root: &Path,
    agent_id: &str,
    target: &str,
    text: &str,
    edit_kind: &str,
    expected_revision: Option<&str>,
    memory_budget: Option<usize>,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if edit_kind != "structured" && edit_kind != "rawBuilderEdit" {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "That memory edit could not be saved.",
        ));
    }
    if text.len() > MEMORY_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "The agent data exceeds Kite's safe limit.",
        ));
    }
    if edit_kind == "structured" {
        let budget = if target == "user" {
            USER_CHAR_BUDGET
        } else {
            memory_budget
                .map(|b| b.clamp(1, MEMORY_BYTE_LIMIT))
                .unwrap_or_else(|| resolve_agent_memory_budget(agent_id))
        };
        if text.chars().count() > budget {
            return Err(AgentMindError::new(
                "memory_over_budget",
                "This edit exceeds the agent's memory budget.",
            ));
        }
    }
    if target == "memory" {
        let _ = crate::agent_mind::home::sync_memory_files_at(root, agent_id);
    }
    let path = memory_path(root, agent_id, target)?;
    let revision_path = if target == "user" && !path.exists() {
        let legacy = root.join(agent_id).join("user.txt");
        if legacy.exists() {
            legacy
        } else {
            path.clone()
        }
    } else {
        path.clone()
    };
    revision_matches(&revision_path, expected_revision)?;
    prepare_file(root, &path)?;
    fs::write(&path, text).map_err(|_| {
        AgentMindError::new(
            "agent_data_failed",
            "Kite could not store this agent data.",
        )
    })?;
    if target == "memory" {
        let md_path = crate::agent_mind::home::memory_markdown_path(root, agent_id);
        prepare_file(root, &md_path)?;
        fs::write(&md_path, text).map_err(|_| {
            AgentMindError::new(
                "agent_data_failed",
                "Kite could not store MEMORY.md.",
            )
        })?;
    }
    let _ = sync_agent_instructions(root, agent_id);
    load_agent_mind_at(root, agent_id)
}


/// One skill as it appears in an instruction document.
pub(crate) struct InstructionSkill<'a> {
    pub(crate) id: &'a str,
    /// `None` when only the identity of the skill is known, as in a recipe
    /// snapshot. The document then lists the id without a body.
    pub(crate) name: Option<&'a str>,
    pub(crate) description: &'a str,
    pub(crate) body: Option<&'a str>,
    pub(crate) context_mode: Option<&'a str>,
}

/// The recipe fields an instruction document is built from.
pub(crate) struct InstructionSource<'a> {
    pub(crate) agent_id: &'a str,
    pub(crate) title: &'a str,
    pub(crate) engine: Option<&'a str>,
    pub(crate) role: &'a str,
    pub(crate) memory: &'a str,
    pub(crate) user: &'a str,
    pub(crate) skills: &'a [InstructionSkill<'a>],
}

/// Title used when the document is written outside the agent home and the
/// agent display name is not part of the recipe.
pub(crate) const WORKSPACE_RECIPE_TITLE: &str = "Agent Instructions";

fn normalize_language_label(raw: &str) -> Option<String> {
    let trimmed = raw
        .trim()
        .trim_matches(|c| matches!(c, '"' | '\'' | '.' | ',' | ';'));
    if trimmed.is_empty() {
        return None;
    }
    let head = trimmed
        .split(|c: char| {
            c.is_whitespace() || matches!(c, '—' | '–' | ':' | ';' | ',' | '.' | '(' | '/' | '|')
        })
        .next()
        .unwrap_or("")
        .trim_matches(|c| matches!(c, '"' | '\'' | '-'));
    if head.is_empty() {
        return None;
    }
    let lower = head.to_ascii_lowercase();
    let base = lower.split('-').next().unwrap_or(lower.as_str());
    match base {
        "es" | "esp" | "spa" | "spanish" | "español" | "espanol" | "castellano" => {
            Some("Spanish".to_string())
        }
        "en" | "eng" | "english" | "inglés" | "ingles" => Some("English".to_string()),
        _ => Some(head.to_string()),
    }
}

fn parse_language_from_user_text(text: &str) -> Option<String> {
    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let lower = line.to_ascii_lowercase();
        for prefix in [
            "language:",
            "idioma:",
            "proposal language:",
            "idioma de propuestas:",
        ] {
            if let Some(rest) = lower.strip_prefix(prefix) {
                let offset = line.len().saturating_sub(rest.len());
                if let Some(lang) = normalize_language_label(&line[offset..]) {
                    return Some(lang);
                }
            }
        }
    }
    let lower_all = text.to_ascii_lowercase();
    if lower_all.contains("en español")
        || lower_all.contains("en espanol")
        || lower_all.contains("in spanish")
        || lower_all.contains("prefer spanish")
    {
        return Some("Spanish".to_string());
    }
    if lower_all.contains("in english")
        || lower_all.contains("en inglés")
        || lower_all.contains("en ingles")
        || lower_all.contains("prefer english")
    {
        return Some("English".to_string());
    }
    None
}

pub fn resolve_builder_proposal_language_from_user_text(user_text: &str) -> String {
    if let Ok(env_val) = std::env::var("KITE_PROPOSAL_LANGUAGE") {
        if let Some(lang) = normalize_language_label(&env_val) {
            return lang;
        }
    }
    if let Some(lang) = parse_language_from_user_text(user_text) {
        return lang;
    }
    "Spanish".to_string()
}

pub fn resolve_builder_proposal_language_at(root: &Path) -> String {
    if let Ok(env_val) = std::env::var("KITE_PROPOSAL_LANGUAGE") {
        if let Some(lang) = normalize_language_label(&env_val) {
            return lang;
        }
    }
    let user_path = root.join("user.txt");
    if let Ok(text) = fs::read_to_string(&user_path) {
        if let Some(lang) = parse_language_from_user_text(&text) {
            return lang;
        }
    }
    "Spanish".to_string()
}

pub fn resolve_builder_proposal_language() -> String {
    let root = crate::agent_mind::agents_root();
    resolve_builder_proposal_language_at(&root)
}

fn resolve_effective_proactive_posture(agent_id: &str) -> String {
    crate::persist::list_agents_snapshot()
        .into_iter()
        .find(|a| a.id == agent_id)
        .map(|a| a.effective_proactive_posture().to_string())
        .unwrap_or_else(|| "on_demand".to_string())
}

pub fn render_proactive_initiative_contract(posture: &str) -> String {
    let normalized = posture.trim().to_ascii_lowercase();
    if normalized != "proactive" && normalized != "autonomous" {
        return String::new();
    }

    let posture_behavior = if normalized == "autonomous" {
        "- **Autonomous Execution Boundary**: Execute pre-approved bounded workflows, scheduled routines, and safe local hygiene directly within your configured `toolPolicies`, `maxTurnsPerRun`, `maxDurationSecs`, and authorized `Places`. Never push, merge, delete data, or modify sensitive modules without explicit approval; escalate via `needs_you` whenever a sensitive gate, missing Place, or ambiguity is hit."
    } else {
        "- **Proactive Proposal Boundary**: Actively inspect workspace context, surface concrete findings, and draft plans or suggestions — while proposing and asking before side effects beyond safe read-only look-arounds (file edits, commits, external calls, or multi-step mutations require explicit builder approval or an accepted routine/suggestion)."
    };

    format!(
        "\
## Proactive Initiative Contract

- **Active Posture**: `{normalized}`
{posture_behavior}
- **Silent Heartbeat (`HEARTBEAT_OK`)**: During background checks, scheduled routines, or look-arounds, if everything is healthy and nothing actionable is found, respond **solely** with `HEARTBEAT_OK` (no filler prose).
- **Structured Suggestions (`:::suggestion` & `kite_agent_suggest`)**: Surface safe proactive improvements, open task completions, or hygiene proposals via `kite_agent_suggest` or by emitting a `:::suggestion` block so Kite extracts and tracks them (write `title`, `why`, and `ask` in the builder's language; keep technical identifiers and paths exact):
```markdown
:::suggestion
{{\"title\": \"Short actionable title\", \"why\": \"Concrete evidence observed\", \"ask\": \"Prompt to execute if accepted\", \"link\": \"optional/relative/path\"}}
:::
```
- **Escalation (`needs_you` / `kite_agent_items`)**: Escalate via `needs_you` only for genuine ambiguity, risky or sensitive operations, missing prerequisites/authorized Places, or blocked approval gates. Include a clear `question` and concise `options`.
- **Inline Follow-Up & Specialist Offers (`kite-agent-offer`)**: When a recurring check or specialized delegation warrants spinning up or scheduling a follow-up agent inline in chat, emit a fenced ```` ```kite-agent-offer ```` JSON block matching Kite's offer card schema (`name` is required; omit `templateId` when proposing a custom specialist):
````markdown
```kite-agent-offer
{{
  \"templateId\": \"optional-template-id\",
  \"name\": \"Specialist Name\",
  \"engine\": \"antigravity\",
  \"roleBadge\": \"Short role badge\",
  \"summary\": \"One-sentence value proposition\",
  \"brief\": \"Concise mission brief when not using templateId\",
  \"watches\": \"Signals or files monitored\",
  \"does\": \"Bounded actions or checks performed\",
  \"reports\": \"How and where findings are surfaced\",
  \"enabledSkillIds\": [\"optional-skill-id\"],
  \"enabledRoutineIds\": [\"optional-routine-id\"]
}}
```
````

"
    )
}

fn render_autonomy_macro_policy_section(agent_id: &str) -> String {
    let agent_opt = crate::persist::list_agents_snapshot()
        .into_iter()
        .find(|a| a.id == agent_id);
    let effective_posture = agent_opt
        .as_ref()
        .map(|a| a.effective_proactive_posture())
        .unwrap_or("on_demand");
    let effective_mode = agent_opt
        .as_ref()
        .and_then(|a| a.default_mode.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("supervised");
    let cfg = crate::agents::load_agent_autonomy_config(agent_id);
    let mut allowed_families = Vec::new();
    let mut ask_families = Vec::new();
    let mut denied_families = Vec::new();
    for family in crate::agents::CANONICAL_TOOL_FAMILIES {
        let policy = cfg
            .tool_policies
            .get(*family)
            .map(String::as_str)
            .and_then(crate::agents::normalize_tool_policy_value)
            .unwrap_or_else(|| crate::agents::default_policy_for_family(family));
        match policy {
            "deny" => denied_families.push(*family),
            "ask" if effective_mode != "fullAccess" => ask_families.push(*family),
            _ => allowed_families.push(*family),
        }
    }
    let places_summary = agent_opt
        .as_ref()
        .map(|a| {
            let clean: Vec<&str> = a
                .place_display_names
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect();
            if clean.is_empty() {
                "(none configured)".to_string()
            } else {
                clean.join(", ")
            }
        })
        .unwrap_or_else(|| "(none configured)".to_string());

    let mut out = String::new();
    out.push_str("## Autonomy & Macro-Approval Policy\n\n");
    out.push_str(&format!("- **Effective Mode**: `{effective_mode}`\n"));
    out.push_str(&format!("- **Proactive Posture**: `{effective_posture}`\n"));
    out.push_str(&format!(
        "- **Allowed Tool Families**: {}\n",
        if allowed_families.is_empty() {
            "(none)".to_string()
        } else {
            allowed_families.join(", ")
        }
    ));
    if !ask_families.is_empty() {
        out.push_str(&format!(
            "- **Ask-Policy Tool Families**: {}\n",
            ask_families.join(", ")
        ));
    }
    if !denied_families.is_empty() {
        out.push_str(&format!(
            "- **Denied Tool Families**: {}\n",
            denied_families.join(", ")
        ));
    }
    out.push_str(&format!("- **Authorized Places**: {places_summary}\n"));
    out.push_str(
        "- **Macro-Approval Rule**: Reserve `Needs You` (`kite_agent_items`) ONLY for **macro decisions** (major feature proposals, architectural forks, Focus Charters, destructive/push gates, or genuinely missing external prerequisites like an unauthorized repo Place). Never interrupt the builder for small tactical steps, routine tool calls, or asking permission again to delegate/coordinate with teammates or subagents once a proposal has been approved or when `fullAccess` / allowed tool policies apply.\n\n",
    );
    out
}

/// The document body shared by the agent-home sync and the workspace apply.
pub(crate) fn instruction_document(source: &InstructionSource<'_>) -> String {
    let mut doc = String::new();
    doc.push_str(&format!("# {}\n\n", source.title));
    match source.engine {
        Some(engine) => doc.push_str(&format!(
            "Agent ID: `{}`\nEngine: `{engine}`\n\n",
            source.agent_id
        )),
        None => doc.push_str(&format!("Agent ID: `{}`\n\n", source.agent_id)),
    }

    let role = source.role.trim();
    if !role.is_empty() {
        if role.starts_with('#') {
            doc.push_str(role);
            doc.push_str("\n\n");
        } else {
            doc.push_str("## Role & Charter\n\n");
            doc.push_str(role);
            doc.push_str("\n\n");
        }
    }

    doc.push_str("Kite Code automatically synchronizes this context from memory, builder context, skills, and teammates.\n");
    doc.push_str("Operating Context Rule: Learned and linked skills listed below are focus accelerators, never a closed ceiling. Always inspect and use the active workspace's own conventions, scripts, global or workspace skills, MCP servers, and available tools whenever the task calls for them.\n\n");

    let builder_lang = resolve_builder_proposal_language_from_user_text(source.user);
    doc.push_str("## Proposal & Builder Language\n\n");
    doc.push_str(&format!("- **Builder Language**: `{builder_lang}`\n"));
    doc.push_str(&format!(
        "- Write ALL user-facing chat replies, Work Items / `Needs You` (`kite_agent_items`: `title`, `description`, `question`, `options[].label`, `options[].description`), Look-Around suggestions (`kite_agent_suggest`: `title`, `why`, `ask`), and Evolution Campaign proposals (`title`, `summary`, `why`) in **{builder_lang}**.\n"
    ));
    doc.push_str("- Keep source code, symbol identifiers, file paths, and clean-room technical ODD specs in English.\n\n");

    doc.push_str(&render_autonomy_macro_policy_section(source.agent_id));
    let posture = resolve_effective_proactive_posture(source.agent_id);
    doc.push_str(&render_proactive_initiative_contract(&posture));

    if !source.memory.trim().is_empty() {
        doc.push_str("## Long-Term Memory (memory.txt)\n\n");
        doc.push_str(source.memory.trim());
        doc.push_str("\n\n");
    }
    if !source.user.trim().is_empty() {
        doc.push_str("## Builder Context & Preferences (user.txt)\n\n");
        doc.push_str(source.user.trim());
        doc.push_str("\n\n");
    }
    if !source.skills.is_empty() {
        doc.push_str("## Learned Skills\n\n");
        for skill in source.skills {
            match skill.name {
                Some(name) => {
                    doc.push_str(&format!("### {name} (`{}`)\n", skill.id));
                    if skill.context_mode == Some("fork") {
                        doc.push_str("Context: `fork` (run in an isolated subagent context).\n\n");
                    }
                    if !skill.description.is_empty() {
                        doc.push_str(&format!("{}\n\n", skill.description));
                    }
                    if let Some(body) = skill.body.filter(|body| !body.is_empty()) {
                        doc.push_str("```markdown\n");
                        doc.push_str(body);
                        doc.push_str("\n```\n\n");
                    }
                }
                None => doc.push_str(&format!("- `{}`\n\n", skill.id)),
            }
        }
    }
    doc
}

/// A skill summary plus the body read from the agent home or linked skill root.
struct SkillRecord {
    id: String,
    name: String,
    description: String,
    body: Option<String>,
    context_mode: String,
}

/// A manual-only skill listed as a lightweight catalog entry without injecting its body.
struct ManualSkillCatalogEntry {
    ref_or_id: String,
    name: String,
    description: String,
    path: String,
    context_mode: String,
}

fn push_unique_dir(roots: &mut Vec<PathBuf>, candidate: PathBuf) {
    if candidate.is_dir() && !roots.iter().any(|existing| existing == &candidate) {
        roots.push(candidate);
    }
}

pub(crate) fn resolve_agent_workspace_roots(
    agent_opt: Option<&crate::persist::AgentProfile>,
    agent_id: &str,
) -> Vec<PathBuf> {
    let mut roots = Vec::new();
    let workspaces = crate::persist::workspaces()
        .lock()
        .map(|w| w.clone())
        .unwrap_or_default();

    if let Some(agent) = agent_opt {
        for raw in &agent.place_display_names {
            let place = raw.trim();
            if place.is_empty() {
                continue;
            }
            if let Some(ws) = workspaces
                .iter()
                .find(|w| w.display_name.eq_ignore_ascii_case(place) || w.id == place)
            {
                if let Some(path) = crate::persist::workspace_path(&ws.id) {
                    push_unique_dir(&mut roots, PathBuf::from(path));
                }
            } else {
                push_unique_dir(&mut roots, PathBuf::from(place));
            }
        }
    }

    let thread_ws_ids: Vec<String> = crate::persist::threads()
        .lock()
        .map(|list| {
            let mut entries: Vec<(i64, String)> = list
                .iter()
                .filter(|t| t.get("profileId").and_then(Value::as_str) == Some(agent_id))
                .filter_map(|t| {
                    let ws_id = t.get("workspaceId").and_then(Value::as_str)?.trim();
                    if ws_id.is_empty() {
                        return None;
                    }
                    let updated = t.get("updatedAtUnixMs").and_then(Value::as_i64).unwrap_or(0);
                    Some((updated, ws_id.to_string()))
                })
                .collect();
            entries.sort_by(|a, b| b.0.cmp(&a.0));
            entries.into_iter().map(|(_, id)| id).collect()
        })
        .unwrap_or_default();
    for ws_id in thread_ws_ids {
        if let Some(path) = crate::persist::workspace_path(&ws_id) {
            push_unique_dir(&mut roots, PathBuf::from(path));
        }
    }

    if roots.is_empty() {
        let mut sorted_ws = workspaces;
        sorted_ws.sort_by(|a, b| b.last_opened_at_unix_ms.cmp(&a.last_opened_at_unix_ms));
        for ws in sorted_ws {
            if let Some(path) = crate::persist::workspace_path(&ws.id) {
                let prev_len = roots.len();
                push_unique_dir(&mut roots, PathBuf::from(path));
                if roots.len() > prev_len {
                    break;
                }
            }
        }
    }

    roots
}

pub(crate) fn is_kite_ctx_disabled_with_env(
    agent_opt: Option<&crate::persist::AgentProfile>,
    env_disabled: bool,
) -> bool {
    if env_disabled {
        return true;
    }
    agent_opt.is_some_and(|agent| {
        let disabled = crate::plugins::normalize_disabled_plugins(&agent.disabled_plugin_ids);
        crate::plugins::is_plugin_disabled(&disabled, "kite-ctx")
    })
}

pub(crate) fn is_kite_ctx_disabled(agent_opt: Option<&crate::persist::AgentProfile>) -> bool {
    let env_disabled = std::env::var("KITE_CTX_DISABLED").ok().as_deref() == Some("1");
    is_kite_ctx_disabled_with_env(agent_opt, env_disabled)
}

/// Compiles agent instructions preserving snapshot isolation: `role`, `memory`, and `user`
/// are taken directly from the caller's arguments (e.g. from the frozen `RecipeSnapshot`),
/// while local and linked skills are checked for eligibility and separated by `manual_only`.
pub fn compile_snapshot_instructions_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    memory: &str,
    user: &str,
    skill_ids: &[String],
) -> String {
    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    let linked_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let workspace_roots = resolve_agent_workspace_roots(agent_opt.as_ref(), agent_id);
    let home = crate::chat::utils::user_home_dir();
    compile_snapshot_instructions_with_context_at(
        root,
        agent_id,
        role,
        memory,
        user,
        skill_ids,
        &linked_refs,
        &workspace_roots,
        &home,
    )
}

pub fn compile_snapshot_instructions_with_context_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    memory: &str,
    user: &str,
    skill_ids: &[String],
    linked_skill_refs: &[String],
    workspace_roots: &[PathBuf],
    home: &Path,
) -> String {
    compile_snapshot_instructions_with_turn_context_at(
        root,
        agent_id,
        role,
        memory,
        user,
        skill_ids,
        linked_skill_refs,
        workspace_roots,
        home,
        None,
    )
}

pub const SHARED_PROJECT_MEMORY_MAX_CHARS: usize = 1400;

/// Renders a bounded `## Shared Project Memory` section from `kite-ctx` `ProjectMemoryStore`
/// across unique `workspace_roots`, returning an empty string when `entry_count == 0`.
pub fn render_shared_project_memory_section_with_engine(
    engine: &kite_ctx::ContextEngine,
    workspace_roots: &[PathBuf],
    max_chars: usize,
) -> String {
    if max_chars < 64 || workspace_roots.is_empty() {
        return String::new();
    }
    let header = "## Shared Project Memory\n\n";
    let footer = "\n\n";
    let overhead = header.chars().count() + footer.chars().count();
    if max_chars <= overhead {
        return String::new();
    }
    let mut remaining_body = max_chars - overhead;
    let mut seen_keys = HashSet::new();
    let mut chunks: Vec<String> = Vec::new();
    let pm = engine.project_memory();

    for ws_root in workspace_roots {
        let project_key = kite_ctx::derive_project_key(ws_root);
        if !seen_keys.insert(project_key.clone()) {
            continue;
        }
        if remaining_body < 80 {
            break;
        }
        if let Ok(digest) = pm.get_project_context(&project_key, remaining_body) {
            if digest.entry_count > 0 && !digest.markdown.trim().is_empty() {
                let body = digest.markdown.trim().to_string();
                let used = body.chars().count();
                chunks.push(body);
                remaining_body = remaining_body.saturating_sub(used + 1);
            }
        }
    }

    if chunks.is_empty() {
        return String::new();
    }
    let joined = chunks.join("\n");
    let section = format!("{header}{joined}{footer}");
    if section.chars().count() <= max_chars {
        section
    } else {
        let clipped: String = joined.chars().take(max_chars - overhead).collect();
        format!("{header}{clipped}{footer}")
    }
}

pub fn compile_snapshot_instructions_with_turn_context_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    memory: &str,
    user: &str,
    skill_ids: &[String],
    linked_skill_refs: &[String],
    workspace_roots: &[PathBuf],
    home: &Path,
    completed_turns: Option<usize>,
) -> String {
    let dir = root.join(agent_id);
    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };

    let skills_meta = read_skills_meta(&dir);
    let mut skill_records: Vec<SkillRecord> = Vec::new();
    let mut manual_skills: Vec<ManualSkillCatalogEntry> = Vec::new();
    let mut seen_local = HashSet::new();

    for id in skill_ids {
        if !seen_local.insert(id.as_str()) || !is_skill_enabled(&skills_meta, id) {
            continue;
        }
        if let Some(skill_file) = resolve_skill_file(root, agent_id, id) {
            if let Ok(Some(src)) = read_skill_source(&skill_file) {
                let (fm, body) = parse_skill_frontmatter(&src);
                let (eligible, _) = check_skill_eligibility(&fm);
                if !eligible {
                    continue;
                }
                let name = fm
                    .name
                    .filter(|n| !n.trim().is_empty())
                    .unwrap_or_else(|| id.to_string());
                let description = fm.description.unwrap_or_default();
                if fm.manual_only {
                    manual_skills.push(ManualSkillCatalogEntry {
                        ref_or_id: id.to_string(),
                        name,
                        description,
                        path: skill_file.to_string_lossy().to_string(),
                        context_mode: fm.context_mode,
                    });
                } else {
                    let body_opt = (!body.is_empty()).then_some(body);
                    skill_records.push(SkillRecord {
                        id: id.to_string(),
                        name,
                        description,
                        body: body_opt,
                        context_mode: fm.context_mode,
                    });
                }
                continue;
            }
        }
        skill_records.push(SkillRecord {
            id: id.to_string(),
            name: id.to_string(),
            description: String::new(),
            body: None,
            context_mode: "inline".to_string(),
        });
    }

    let mut seen_refs = HashSet::new();
    for raw_ref in linked_skill_refs {
        let ref_key = raw_ref.trim();
        if ref_key.is_empty() || !seen_refs.insert(ref_key.to_string()) {
            continue;
        }
        let Ok(loaded) = read_linked_skill_content_in_roots(ref_key, workspace_roots, home) else {
            continue;
        };
        let (eligible, _) = check_skill_eligibility(&loaded.frontmatter);
        if !eligible {
            continue;
        }
        let name = loaded
            .frontmatter
            .name
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| loaded.id.clone());
        let description = loaded.frontmatter.description.unwrap_or_default();
        if loaded.frontmatter.manual_only {
            manual_skills.push(ManualSkillCatalogEntry {
                ref_or_id: loaded.ref_key,
                name,
                description,
                path: loaded.path,
                context_mode: loaded.frontmatter.context_mode,
            });
        } else {
            let body_opt = (!loaded.body.is_empty()).then_some(loaded.body);
            skill_records.push(SkillRecord {
                id: loaded.ref_key,
                name,
                description,
                body: body_opt,
                context_mode: loaded.frontmatter.context_mode,
            });
        }
    }

    let instruction_skills: Vec<InstructionSkill<'_>> = skill_records
        .iter()
        .map(|skill| InstructionSkill {
            id: &skill.id,
            name: Some(&skill.name),
            description: &skill.description,
            body: skill.body.as_deref(),
            context_mode: Some(skill.context_mode.as_str()),
        })
        .collect();

    let (title, engine) = match agent_opt.as_ref() {
        Some(agent) => (agent.name.as_str(), Some(agent.engine.as_str())),
        None => (WORKSPACE_RECIPE_TITLE, None),
    };

    let mut doc = instruction_document(&InstructionSource {
        agent_id,
        title,
        engine,
        role,
        memory,
        user,
        skills: &instruction_skills,
    });

    if !manual_skills.is_empty() {
        doc.push_str("## Manual-Trigger Skills (Explicit User Request Only)\n\n");
        doc.push_str("These skills require an explicit user command before running. Never auto-invoke them unprompted:\n\n");
        for entry in &manual_skills {
            let trigger = if entry.description.trim().is_empty() {
                "Explicit user trigger required".to_string()
            } else {
                entry.description.trim().to_string()
            };
            let fork_badge = if entry.context_mode == "fork" {
                " [context: fork]"
            } else {
                ""
            };
            doc.push_str(&format!(
                "- **{}** (`{}`){} — {} (`{}`)\n",
                entry.name, entry.ref_or_id, fork_badge, trigger, entry.path
            ));
        }
        doc.push('\n');
    }

    let allow_msg = agent_opt
        .as_ref()
        .and_then(|a| a.allow_agent_messaging)
        .unwrap_or(true);
    if allow_msg {
        let all_agents = {
            let items = crate::persist::agents().lock().unwrap();
            items.clone()
        };
        let teammates: Vec<_> = all_agents
            .iter()
            .filter(|a| a.id != agent_id && a.allow_agent_messaging != Some(false))
            .collect();
        if !teammates.is_empty() {
            doc.push_str("## Teammates\n\nYou can collaborate with other agents via Kite agent messaging:\n\n");
            for t in teammates {
                let first_sentence = summarize_teammate_role(&t.brief, &t.purpose);
                doc.push_str(&format!("- **{}** (`{}`): {}\n", t.name, t.id, first_sentence));
            }
            doc.push_str("\n");
        }
    }

    if let Some(agent) = agent_opt.as_ref() {
        let places = resolve_authorized_places(&agent.place_display_names);
        if !places.is_empty() {
            doc.push_str("## Places (Authorized Roots)\n\nYou have authorized access to these project roots:\n\n");
            for line in places {
                doc.push_str(&format!("- {line}\n"));
            }
            doc.push_str("\n");
        }
    }
    let knowledge_manifest =
        crate::agent_mind::knowledge::render_knowledge_manifest_at(root, agent_id);
    if !knowledge_manifest.is_empty() {
        doc.push_str(&knowledge_manifest);
    }

    let soul_record = read_text_record(&dir.join("SOUL.md"), "soulUnreadable");
    let soul_trimmed = soul_record.text.trim();
    if !soul_trimmed.is_empty() {
        doc.push_str("## Soul & Persona (SOUL.md)\n\n");
        doc.push_str(soul_trimmed);
        doc.push_str("\n\n");
    }

    let kite_ctx_disabled = is_kite_ctx_disabled(agent_opt.as_ref());
    if !workspace_roots.is_empty() && (crate::agent_mind::utils::is_uuid(agent_id) || dir.is_dir())
    {
        let _ = crate::agent_mind::learning::sync_odd_learnings_in_roots_at(
            root,
            crate::agent_mind::learning::WORKSPACE_LEARNING_DIR,
            workspace_roots,
            false,
        );
        if !kite_ctx_disabled
            && workspace_roots
                .iter()
                .any(|ws| ws.join("odd").join("tasks").is_dir())
        {
            if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                for ws_root in workspace_roots {
                    if ws_root.join("odd").join("tasks").is_dir() {
                        let _ = crate::agent_mind::learning::sync_odd_corpus_to_project_memory_at(
                            ws_root,
                            &engine,
                        );
                    }
                }
            }
        }
    }
    let mut bound_ws_ids = crate::agent_mind::learning::resolve_agent_bound_workspace_ids(agent_id);
    for ws_root in workspace_roots {
        if let Some(ws_id) = crate::agent_mind::learning::resolve_workspace_id_for_dir(ws_root) {
            if !bound_ws_ids.iter().any(|existing| existing == &ws_id) {
                bound_ws_ids.push(ws_id);
            }
        }
        let project_scope_id = format!("project:{}", kite_ctx::derive_project_key(ws_root));
        if !bound_ws_ids
            .iter()
            .any(|existing| existing == &project_scope_id)
        {
            bound_ws_ids.push(project_scope_id);
        }
    }
    let guardrail_budget =
        (clamp_memory_budget(agent_opt.as_ref().and_then(|a| a.memory_budget)) / 2)
            .clamp(800, 1800);
    let learned_guardrails = crate::agent_mind::learning::render_learned_guardrails_section_at(
        root,
        agent_id,
        &bound_ws_ids,
        guardrail_budget,
    );
    if !learned_guardrails.is_empty() {
        doc.push_str(&learned_guardrails);
    }

    if !kite_ctx_disabled && !workspace_roots.is_empty() {
        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
            let shared_pm = render_shared_project_memory_section_with_engine(
                &engine,
                workspace_roots,
                SHARED_PROJECT_MEMORY_MAX_CHARS,
            );
            if !shared_pm.is_empty() {
                doc.push_str(&shared_pm);
            }
        }
    }

    let topics = crate::agent_mind::home::list_agent_memory_topics_at(root, agent_id)
        .unwrap_or_default();
    if !topics.is_empty() {
        doc.push_str("## Topic Memory Index (memory/*.md)\n\n");
        doc.push_str("Focused topic files stored in this agent home:\n\n");
        for topic in topics.iter().take(40) {
            let preview_snippet = if topic.preview.is_empty() {
                String::new()
            } else {
                let short: String = topic.preview.chars().take(100).collect();
                format!(" — {short}")
            };
            doc.push_str(&format!(
                "- **{}** (`memory/{}.md`, {} bytes){}\n",
                topic.title, topic.slug, topic.byte_size, preview_snippet
            ));
        }
        if topics.len() > 40 {
            doc.push_str(&format!("- ...and {} more topic files.\n", topics.len() - 40));
        }
        doc.push('\n');
    }

    if let Ok(delta) = crate::agent_mind::home::compute_agent_mind_turn_delta_at(root, agent_id, false) {
        if delta.changed && !delta.notices.is_empty() {
            doc.push_str("## Turn Memory Sync Notices\n\n");
            doc.push_str("Home files changed since the previous turn snapshot:\n\n");
            for notice in &delta.notices {
                doc.push_str(&format!("- {notice}\n"));
            }
            doc.push('\n');
        }
    }

    let turns = completed_turns
        .unwrap_or_else(|| crate::agent_mind::home::count_completed_turns_for_agent(agent_id));
    if turns == 0 {
        let posture = agent_opt
            .as_ref()
            .map(|a| a.effective_proactive_posture())
            .unwrap_or("on_demand");
        doc.push_str(crate::agent_mind::home::first_run_rules_for_posture(posture));
    }

    doc
}

fn summarize_teammate_role(brief: &str, purpose: &str) -> String {
    let raw = if !brief.trim().is_empty() {
        brief
    } else {
        purpose
    };
    let line = raw
        .lines()
        .map(str::trim)
        .find(|l| !l.is_empty() && !l.starts_with('#'))
        .or_else(|| {
            raw.lines()
                .map(|l| l.trim().trim_start_matches('#').trim())
                .find(|l| !l.is_empty())
        })
        .unwrap_or("");
    line.chars().take(120).collect()
}

fn resolve_authorized_places(place_display_names: &[String]) -> Vec<String> {
    if place_display_names.is_empty() {
        return Vec::new();
    }
    let workspaces = crate::persist::workspaces()
        .lock()
        .map(|w| w.clone())
        .unwrap_or_default();
    let mut resolved = Vec::new();
    for raw in place_display_names {
        let place = raw.trim();
        if place.is_empty() {
            continue;
        }
        if let Some(ws) = workspaces
            .iter()
            .find(|w| w.display_name.eq_ignore_ascii_case(place) || w.id == place)
        {
            if let Some(path) = crate::persist::workspace_path(&ws.id) {
                resolved.push(format!("**{}** (`{}`)", ws.display_name, path));
            } else {
                resolved.push(format!("**{}**", ws.display_name));
            }
        } else if Path::new(place).is_dir() {
            resolved.push(format!("`{place}`"));
        }
    }
    resolved
}

/// Builds the complete compiled agent instruction document reading current state on disk.
pub fn build_compiled_agent_instructions(root: &Path, agent_id: &str) -> String {
    let _ = crate::agent_mind::home::sync_memory_files_at(root, agent_id);
    let dir = root.join(agent_id);
    let mem = read_text_record(&dir.join("memory.txt"), "memoryUnreadable").text;
    let usr = read_shared_user_record(root, agent_id).text;
    let (skills, _) = read_skills(&dir.join("skills"));
    let skill_ids: Vec<String> = skills
        .iter()
        .filter(|s| s.get("enabled").and_then(Value::as_bool).unwrap_or(true))
        .filter_map(|s| s.get("id").and_then(Value::as_str).map(str::to_string))
        .collect();

    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    let role = match agent_opt.as_ref() {
        Some(agent) => {
            if !agent.brief.trim().is_empty() {
                agent.brief.trim()
            } else {
                agent.purpose.trim()
            }
        }
        None => "",
    };
    compile_snapshot_instructions_at(root, agent_id, role, &mem, &usr, &skill_ids)
}

/// Convenience helper to compile agent instructions against the canonical agents root directory.
pub fn compile_agent_instructions(agent_id: &str) -> String {
    let root = agents_root();
    build_compiled_agent_instructions(&root, agent_id)
}

pub fn sync_agent_instructions(root: &Path, agent_id: &str) -> io::Result<()> {
    let dir = root.join(agent_id);
    let _ = fs::create_dir_all(&dir);
    let _ = crate::agent_mind::home::sync_memory_files_at(root, agent_id);
    let _ = crate::agent_mind::home::sync_agent_home_metadata_at(root, agent_id);
    let doc = build_compiled_agent_instructions(root, agent_id);
    let claude_doc = format!("@AGENTS.md\n\n{doc}");

    let _ = fs::write(dir.join("AGENTS.md"), &doc);
    let _ = fs::write(dir.join("CLAUDE.md"), &claude_doc);
    let _ = fs::write(dir.join("README.md"), &doc);
    Ok(())
}

/// The recipe fields that live in the agent home. Unreadable files read as
/// empty text, the same way the instruction sync treats them.
pub(crate) struct AgentRecipeFiles {
    pub(crate) memory: String,
    pub(crate) user: String,
    pub(crate) skills: Vec<String>,
}

pub(crate) fn read_agent_recipe_at(root: &Path, agent_id: &str) -> AgentRecipeFiles {
    let dir = root.join(agent_id);
    let memory = read_text_record(&dir.join("memory.txt"), "memoryUnreadable").text;
    let user = read_shared_user_record(root, agent_id).text;
    let (skills, _) = read_skills(&dir.join("skills"));
    let skills = skills
        .iter()
        .filter_map(|skill| {
            skill
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
        })
        .collect();
    AgentRecipeFiles {
        memory,
        user,
        skills,
    }
}

/// Detects whether a path resides inside a Git repository.
pub(crate) fn is_git_repository(dir: &Path) -> bool {
    let mut current = Some(dir);
    while let Some(path) = current {
        if path.join(".git").exists() {
            return true;
        }
        current = path.parent();
    }
    false
}

/// Writes a recipe into a target directory non-destructively.
///
/// To protect developer codebases and agent homes:
/// 1. Agent home directories are never overwritten with stripped `InstructionSkill` records;
///    instead, complete instructions are safely synced.
/// 2. Repository `AGENTS.md` and `CLAUDE.md` files are NEVER overwritten or created on disk.
/// 3. In non-repository sandbox directories, writes standard instruction files.
pub(crate) fn write_recipe_instructions(
    target: &Path,
    agent_id: &str,
    role: &str,
    memory: &str,
    user: &str,
    skills: &[String],
) -> io::Result<()> {
    // 1. If target is an agent's dedicated home directory, sync complete instructions rather
    // than overwriting with stripped InstructionSkill payloads.
    let home = get_agent_home_dir(agent_id);
    if target == home || (target.join("skills").is_dir() && target.join("memory.txt").is_file()) {
        let root = home.parent().unwrap_or(Path::new("."));
        return sync_agent_instructions(root, agent_id);
    }

    // 2. Never overwrite existing repository instruction files
    if target.join("AGENTS.md").exists() || target.join("CLAUDE.md").exists() {
        return Ok(());
    }

    // 3. Never write recipe instructions directly into a git repository
    if is_git_repository(target) {
        return Ok(());
    }

    let instruction_skills: Vec<InstructionSkill<'_>> = skills
        .iter()
        .map(|id| InstructionSkill {
            id,
            name: None,
            description: "",
            body: None,
            context_mode: None,
        })
        .collect();
    let doc = instruction_document(&InstructionSource {
        agent_id,
        title: WORKSPACE_RECIPE_TITLE,
        engine: None,
        role,
        memory,
        user,
        skills: &instruction_skills,
    });
    fs::write(target.join("AGENTS.md"), &doc)?;
    fs::write(target.join("CLAUDE.md"), &doc)?;
    Ok(())
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReflectionCandidate {
    pub agent_id: String,
    pub note: String,
    pub summary: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub learning_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_kind: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<String>,
}

#[allow(dead_code)]
pub(crate) fn extract_reflection_candidate(
    user_prompt: &str,
    assistant_reply: &str,
) -> Option<(String, String)> {
    crate::agent_mind::learning::extract_reflection_candidates(user_prompt, assistant_reply)
        .into_iter()
        .next()
        .map(|cand| (cand.note, cand.summary))
}

fn memory_contains_similar_line(existing: &str, note: &str) -> bool {
    let normalized_new = note.trim().to_lowercase();
    existing.lines().any(|line| {
        let line_lower = line.trim().to_lowercase();
        line_lower == normalized_new || jaccard_similarity(line, note) >= 0.85
    }) || existing.to_lowercase().contains(&normalized_new)
}

fn apply_post_turn_reflection_detailed_at(
    root: &Path,
    agent_id: &str,
    thread_id: Option<&str>,
    workspace_id: Option<&str>,
    user_prompt: &str,
    assistant_reply: &str,
) -> (Option<ReflectionCandidate>, bool) {
    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    let Some(agent) = agent_opt else {
        return (None, false);
    };
    let mode = agent.reflection_mode.as_deref().unwrap_or("ask");
    if mode != "auto" && mode != "ask" {
        return (None, false);
    }

    let candidates =
        crate::agent_mind::learning::extract_reflection_candidates(user_prompt, assistant_reply);
    if candidates.is_empty() {
        return (None, false);
    }

    let dir = root.join(agent_id);
    let mem_file = dir.join("memory.txt");
    let existing = fs::read_to_string(&mem_file).unwrap_or_default();
    let budget = clamp_memory_budget(agent.memory_budget);

    let clean_tid = thread_id.map(str::trim).filter(|s| !s.is_empty());
    let source_ref = clean_tid
        .map(|t| format!("thread:{t}"))
        .unwrap_or_else(|| "thread:unknown".to_string());
    let linked_thread_id = clean_tid.map(str::to_string);
    let clean_ws = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let now = crate::agent_mind::learning::now_unix_ms();

    if mode == "auto" {
        let mut combined = existing;
        let mut memory_changed = false;
        let mut learning_changed = false;

        for cand in candidates {
            let Ok(Some(_rec)) = crate::agent_mind::learning::record_learning_entry_at(
                root,
                agent_id,
                crate::agent_mind::learning::NewLearningInput {
                    text: cand.text.clone(),
                    summary: Some(cand.summary.clone()),
                    category: cand.category.clone(),
                    source_kind: "prompt".to_string(),
                    source_ref: source_ref.clone(),
                    workspace_id: clean_ws.clone(),
                    linked_thread_id: linked_thread_id.clone(),
                    status: "active".to_string(),
                    confidence: cand.confidence.clone(),
                    pinned: false,
                },
                now,
            ) else {
                // Skipped (e.g. previously dismissed/forgotten or sensitive token)
                continue;
            };
            learning_changed = true;

            if memory_contains_similar_line(&combined, &cand.note) {
                continue;
            }
            let mut next_combined = combined.clone();
            if !next_combined.is_empty() && !next_combined.ends_with('\n') {
                next_combined.push('\n');
            }
            next_combined.push_str(&cand.note);
            next_combined.push('\n');
            if next_combined.chars().count() <= budget && next_combined.len() <= MEMORY_BYTE_LIMIT {
                combined = next_combined;
                memory_changed = true;
            }
        }

        if memory_changed {
            let _ = fs::create_dir_all(&dir);
            let _ = fs::write(&mem_file, &combined);
            let _ = fs::write(
                crate::agent_mind::home::memory_markdown_path(root, agent_id),
                &combined,
            );
        }
        if memory_changed || learning_changed {
            let _ = sync_agent_instructions(root, agent_id);
        }
        return (None, learning_changed);
    }

    // "ask" mode: persist pending_review entries in learned.json AND return the primary candidate.
    let mut first_candidate: Option<ReflectionCandidate> = None;
    let mut learning_changed = false;

    for cand in candidates {
        if memory_contains_similar_line(&existing, &cand.note) {
            continue;
        }
        let mut preview = existing.clone();
        if !preview.is_empty() && !preview.ends_with('\n') {
            preview.push('\n');
        }
        preview.push_str(&cand.note);
        preview.push('\n');
        if preview.chars().count() > budget || preview.len() > MEMORY_BYTE_LIMIT {
            continue;
        }

        let Ok(Some(rec)) = crate::agent_mind::learning::record_learning_entry_at(
            root,
            agent_id,
            crate::agent_mind::learning::NewLearningInput {
                text: cand.text.clone(),
                summary: Some(cand.summary.clone()),
                category: cand.category.clone(),
                source_kind: "prompt".to_string(),
                source_ref: source_ref.clone(),
                workspace_id: clean_ws.clone(),
                linked_thread_id: linked_thread_id.clone(),
                status: "pending_review".to_string(),
                confidence: cand.confidence.clone(),
                pinned: false,
            },
            now,
        ) else {
            continue;
        };
        learning_changed = true;

        if first_candidate.is_none() {
            first_candidate = Some(ReflectionCandidate {
                agent_id: agent_id.to_string(),
                note: cand.note,
                summary: cand.summary,
                learning_id: Some(rec.id),
                category: Some(rec.category),
                source_kind: Some("prompt".to_string()),
                source_ref: Some(source_ref.clone()),
            });
        }
    }

    (first_candidate, learning_changed)
}

pub fn apply_post_turn_reflection_with_context_at(
    root: &Path,
    agent_id: &str,
    thread_id: Option<&str>,
    workspace_id: Option<&str>,
    user_prompt: &str,
    assistant_reply: &str,
) -> Option<ReflectionCandidate> {
    apply_post_turn_reflection_detailed_at(
        root,
        agent_id,
        thread_id,
        workspace_id,
        user_prompt,
        assistant_reply,
    )
    .0
}

pub fn apply_post_turn_reflection_at(
    root: &Path,
    agent_id: &str,
    user_prompt: &str,
    assistant_reply: &str,
) -> Option<ReflectionCandidate> {
    apply_post_turn_reflection_with_context_at(
        root,
        agent_id,
        None,
        None,
        user_prompt,
        assistant_reply,
    )
}

pub fn apply_post_turn_reflection_with_context(
    agent_id: &str,
    thread_id: Option<&str>,
    workspace_id: Option<&str>,
    user_prompt: &str,
    assistant_reply: &str,
) -> Option<ReflectionCandidate> {
    let root = agents_root();
    let (candidate, learning_changed) = apply_post_turn_reflection_detailed_at(
        &root,
        agent_id,
        thread_id,
        workspace_id,
        user_prompt,
        assistant_reply,
    );
    if learning_changed {
        let ws_ids = crate::agent_mind::learning::resolve_agent_bound_workspace_ids(agent_id);
        if let Ok(summary) =
            crate::agent_mind::learning::get_agent_learning_summary_at(&root, agent_id, &ws_ids)
        {
            crate::agent_mind::learning::emit_agent_learning_updated(agent_id, &summary);
        }
    }
    candidate
}

pub fn apply_post_turn_reflection(
    agent_id: &str,
    user_prompt: &str,
    assistant_reply: &str,
) -> Option<ReflectionCandidate> {
    apply_post_turn_reflection_with_context(agent_id, None, None, user_prompt, assistant_reply)
}

