use crate::agent_mind::skills::{
    check_skill_eligibility, is_skill_enabled, parse_skill_frontmatter,
    read_linked_skill_content_in_roots, read_skill_source, read_skills, read_skills_meta,
    resolve_skill_file,
};
use crate::agent_mind::types::{
    AgentMindError, CompiledAgentEnvelope, PromptFootprint, PromptSectionFootprint, TextRecord,
    INTENT_BACKLOG_PROMPT_MAX_CHARS, MANDATES_PROMPT_MAX_CHARS, MAX_INLINE_SKILL_CHARS,
    MEMORY_BYTE_LIMIT, MEMORY_CHAR_BUDGET, PROMPT_MEMORY_DISPLAY_BUDGET,
    PROMPT_USER_DISPLAY_BUDGET, REMINDERS_PROMPT_MAX_CHARS, SKILL_INDEX_DESC_MAX_CHARS,
    USER_CHAR_BUDGET,
};
use crate::agent_mind::utils::{
    agents_root, empty_revision, ensure_agent_id, get_agent_home_dir,
    prepare_file, read_regular, read_text_record, sha256_hex,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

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

/// Detects internal routine, heartbeat, or system-protocol boilerplate lines that must NEVER
/// pollute shared `USER.md`, agent `MEMORY.md`, or trigger false learning reviews (Agents v5 S6).
pub fn is_routine_boilerplate_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower == "heartbeat_ok"
        || lower.starts_with("heartbeat_ok")
        || lower.contains("kite_prompt_cache_boundary")
        || lower.starts_with("[kite from=")
        || lower.contains("routine execution")
        || lower.contains("scheduled routine")
        || lower.contains("autonomous heartbeat")
        || lower.contains("watermark precheck")
        || lower.contains("internaldispatch")
        || lower.contains("distilled episode")
        || lower.contains("learning review:")
        || lower.contains("execute & stage in worktree")
        || lower.contains("kite_agent_suggest")
        || lower.contains("look_around_instruction")
        || lower.starts_with("[routine:")
        || lower.starts_with("<!-- kite_")
}

/// Returns `true` when the entire text consists solely of whitespace and/or routine boilerplate.
pub fn is_routine_boilerplate_text(text: &str) -> bool {
    let mut saw_non_empty = false;
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        saw_non_empty = true;
        if !is_routine_boilerplate_line(trimmed) {
            return false;
        }
    }
    saw_non_empty
}

/// Strips routine/heartbeat boilerplate lines while preserving substantive builder & project notes.
pub fn strip_routine_boilerplate(text: &str) -> String {
    let kept: Vec<&str> = text
        .lines()
        .filter(|line| !is_routine_boilerplate_line(line))
        .collect();
    kept.join("\n").trim().to_string()
}

fn read_shared_user_record(root: &Path, agent_id: &str) -> TextRecord {
    let _ = crate::agent_mind::home::sync_shared_user_files_at(root);
    let shared_md = crate::agent_mind::home::shared_user_markdown_path(root);
    if shared_md.exists() {
        return read_text_record(&shared_md, "userUnreadable");
    }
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
    let scan = kite_ctx::scan_and_sanitize_memory_text(text);
    if scan.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Memory edit blocked by security scan (prompt injection or exfiltration pattern).",
        ));
    }
    let safe_text = scan.sanitized_text;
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
    let prev_text = if target == "memory" { fs::read_to_string(crate::agent_mind::home::memory_markdown_path(root, agent_id)).or_else(|_| fs::read_to_string(&path)).ok() } else { None };
    prepare_file(root, &path)?;
    fs::write(&path, safe_text.as_bytes()).map_err(|_| {
        AgentMindError::new(
            "agent_data_failed",
            "Kite could not store this agent data.",
        )
    })?;
    if target == "memory" {
        let md_path = crate::agent_mind::home::memory_markdown_path(root, agent_id);
        prepare_file(root, &md_path)?;
        fs::write(&md_path, safe_text.as_bytes()).map_err(|_| {
            AgentMindError::new(
                "agent_data_failed",
                "Kite could not store MEMORY.md.",
            )
        })?;
        if let Some(prev) = prev_text.as_deref() { let _ = crate::agent_mind::readd_guard::record_owner_memory_edit_at(root, agent_id, prev, &safe_text); }
    } else if target == "user" {
        let md_path = crate::agent_mind::home::shared_user_markdown_path(root);
        prepare_file(root, &md_path)?;
        fs::write(&md_path, safe_text.as_bytes()).map_err(|_| {
            AgentMindError::new(
                "agent_data_failed",
                "Kite could not store shared USER.md.",
            )
        })?;
    }
    let _ = sync_agent_instructions(root, agent_id);
    if target == "memory" || target == "user" {
        crate::remote::schedule_context_mirror_sync_debounced();
    }
    load_agent_mind_at(root, agent_id)
}

pub enum AgentMemoryWriteOutcome {
    Committed(Value),
    Staged(crate::agent_mind::pending_writes::PendingMindWrite),
}

pub fn write_agent_memory_from_agent_at(
    root: &Path,
    agent_id: &str,
    target: &str,
    append_text: &str,
    expected_revision: Option<&str>,
) -> Result<AgentMemoryWriteOutcome, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if target != "memory" && target != "user" {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "That memory target is not available.",
        ));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(append_text);
    if scan.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Memory edit blocked by security scan (prompt injection or exfiltration pattern).",
        ));
    }
    let clean_append = crate::agent_mind::readd_guard::filter_readded_text_at(root, agent_id, &strip_routine_boilerplate(&scan.sanitized_text))?;
    if clean_append.is_empty() {
        return Err(AgentMindError::new("agent_data_failed", "Memory content cannot be empty, routine boilerplate, or a previously removed fact."));
    }
    let mind = load_agent_mind_at(root, agent_id)?;
    let current = if target == "user" {
        mind.get("user").and_then(Value::as_str).unwrap_or("")
    } else {
        mind.get("memory").and_then(Value::as_str).unwrap_or("")
    };
    let previous_content = current.to_string();
    let updated = if current.trim().is_empty() {
        clean_append.clone()
    } else {
        format!("{}\n{}", current.trim_end(), clean_append)
    };
    let stores_ready = crate::persist::stores_initialized();
    let memory_write_approval = stores_ready
        && crate::agents::load_agent_autonomy_config(agent_id).memory_write_approval == Some(true);
    let agent_profile = if stores_ready {
        crate::persist::list_agents_snapshot()
            .into_iter()
            .find(|a| a.id == agent_id)
    } else {
        None
    };
    let global_default_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode();
    let sanitized_clean =
        !scan.redacted && scan.stripped_invisible_chars == 0 && scan.findings.is_empty();
    let ctx = crate::autonomy::AutonomyContext {
        estop_active: crate::estop::is_estop_active(),
        provider: agent_profile.as_ref().map(|a| a.engine.as_str()),
        agent_default_mode: agent_profile.as_ref().and_then(|a| a.default_mode.as_deref()),
        global_default_mode: Some(global_default_mode),
        ..Default::default()
    };
    let resolution = crate::autonomy::resolve_effective_autonomy(
        &ctx,
        &crate::autonomy::AutonomyAction::MindWrite {
            target_kind: target.to_string(),
            memory_write_approval,
            sanitized_clean,
        },
    );
    crate::autonomy::record_autonomy_gate_event(&resolution, ctx.provider);
    if resolution.outcome == crate::autonomy::AutonomyOutcome::Deny {
        return Err(AgentMindError::new(
            resolution.deciding_layer.as_str(),
            &resolution.reason,
        ));
    }
    if resolution.outcome != crate::autonomy::AutonomyOutcome::Allow {
        let staged = crate::agent_mind::pending_writes::stage_pending_write_at(
            root,
            agent_id,
            crate::agent_mind::pending_writes::NewPendingMindWrite {
                target_kind: target.to_string(),
                target_id: target.to_string(),
                action: "append".to_string(),
                summary: format!("Add {target} note: {}", clean_append.chars().take(80).collect::<String>()),
                diff_preview: format!("+ {clean_append}"),
                proposed_content: updated,
                origin: "agent".to_string(),
                reason: Some(format!(
                    "{}: {}",
                    resolution.deciding_label, resolution.reason
                )),
            },
        )?;
        return Ok(AgentMemoryWriteOutcome::Staged(staged));
    }
    let saved = write_agent_memory_at_with_budget(
        root,
        agent_id,
        target,
        &updated,
        "structured",
        expected_revision,
        None,
    )?;
    if resolution.effective_mode == "fullAccess" {
        crate::agent_mind::pending_writes::record_auto_applied_write_at(
            root,
            agent_id,
            crate::agent_mind::pending_writes::NewAutoAppliedMindWrite {
                target_kind: target.to_string(),
                previous_content,
                new_content: updated,
                appended_text: clean_append,
                effective_mode: resolution.effective_mode,
                deciding_layer: resolution.deciding_layer.as_str().to_string(),
                reason: resolution.reason,
            },
        )?;
    }
    Ok(AgentMemoryWriteOutcome::Committed(saved))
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
    pub(crate) always_inline: bool,
    pub(crate) locked: bool,
    pub(crate) uses: u64,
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

fn resolve_effective_access_mode(agent_opt: Option<&crate::persist::AgentProfile>) -> crate::autonomy::AutonomyResolution {
    let global_default_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode();
    let ctx = crate::autonomy::AutonomyContext {
        provider: agent_opt.map(|a| a.engine.as_str()),
        agent_default_mode: agent_opt.and_then(|a| a.default_mode.as_deref()),
        global_default_mode: Some(global_default_mode),
        ..Default::default()
    };
    crate::autonomy::resolve_effective_autonomy(
        &ctx,
        &crate::autonomy::AutonomyAction::GeneralTool,
    )
}

pub fn render_proactive_initiative_contract(posture: &str, effective_mode: &str) -> String {
    let normalized = posture.trim().to_ascii_lowercase();
    if normalized != "proactive" && normalized != "autonomous" {
        return String::new();
    }

    let is_full_access = effective_mode.trim().eq_ignore_ascii_case("fullAccess");
    let posture_behavior = if normalized == "autonomous" {
        if is_full_access {
            "- **Autonomous Act-First Boundary (`fullAccess`)**: Execute reversible in-scope improvements, bounded workflows, scheduled routines, and local hygiene directly within your configured `toolPolicies`, `maxTurnsPerRun`, `maxDurationSecs`, and authorized `Places` (using checkpoint/Undo or an isolated git worktree). Never push, force-push, merge to protected branches, delete data, or modify sensitive modules without explicit approval; escalate via `needs_you` only for irreversible gates, genuine product/architecture forks, or missing Places."
        } else {
            "- **Autonomous Execution Boundary**: Execute pre-approved bounded workflows, scheduled routines, and safe local hygiene directly within your configured `toolPolicies`, `maxTurnsPerRun`, `maxDurationSecs`, and authorized `Places`. Never push, merge, delete data, or modify sensitive modules without explicit approval; escalate via `needs_you` whenever a sensitive gate, missing Place, or ambiguity is hit."
        }
    } else if is_full_access {
        "- **Proactive Act-First Boundary (`fullAccess`)**: Actively inspect workspace context and ACT directly on reversible in-scope improvements within budget (using checkpoint/Undo or an isolated git worktree) instead of asking permission for routine edits or small fixes. Reserve `needs_you` and proposals ONLY for irreversible gates (push, delete, protected-branch merge, external publish) or genuine macro forks exceeding budget."
    } else {
        "- **Proactive Proposal Boundary**: Actively inspect workspace context, surface concrete findings, and draft plans or suggestions — while proposing and asking before side effects beyond safe read-only look-arounds (file edits, commits, external calls, or multi-step mutations require explicit builder approval or an accepted routine/suggestion)."
    };

    format!(
        "\
## Proactive Initiative Contract

- **Active Posture**: `{normalized}`
{posture_behavior}
- **Silent Heartbeat (`HEARTBEAT_OK`)**: Silence is the default during background checks, scheduled routines, or look-arounds. Only propose an item when a concrete, high-impact improvement clearly crosses the action bar; never emit routine chatter, status padding, or nitpick suggestions. When nothing material is found, respond **solely** with `HEARTBEAT_OK` (no filler prose).
- **Structured Suggestions (`:::suggestion` & `kite_agent_suggest`)**: Surface safe, high-impact proactive improvements, open task completions, or hygiene proposals via `kite_agent_suggest` or by emitting a `:::suggestion` block so Kite extracts and tracks them, and maintain proposal integrity with `kite_agent_suggest` (`list`, `update`, `resolve`, `delete` without polluting user `dismissed_titles`) whenever pending proposals become stale, superseded, or completed. Use the 2-layer schema: keep `title` and `summary` concise and outcome-focused (in the builder's language), and place concrete file paths, symbol names, observed evidence, and execution instructions in `technicalDetails` and `ask` (keeping technical identifiers and paths exact):
```markdown
:::suggestion
{{\"title\": \"Short outcome-focused title\", \"summary\": \"Concise outcome-focused summary\", \"technicalDetails\": \"Concrete file paths, symbol names, and observed evidence\", \"ask\": \"Prompt to execute if accepted\", \"impact\": \"high | medium\", \"link\": \"optional/relative/path\"}}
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
    let general_res = resolve_effective_access_mode(agent_opt.as_ref());
    let effective_mode = general_res.effective_mode.clone();
    let global_default_mode = crate::subagent_settings::get_subagent_settings()
        .effective_default_access_mode();
    let ctx = crate::autonomy::AutonomyContext {
        provider: agent_opt.as_ref().map(|a| a.engine.as_str()),
        agent_default_mode: agent_opt.as_ref().and_then(|a| a.default_mode.as_deref()),
        global_default_mode: Some(global_default_mode),
        ..Default::default()
    };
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
        let fam_res = crate::autonomy::resolve_effective_autonomy(
            &ctx,
            &crate::autonomy::AutonomyAction::AgentToolFamily {
                family: (*family).to_string(),
                policy: policy.to_string(),
            },
        );
        match fam_res.outcome {
            crate::autonomy::AutonomyOutcome::Deny => denied_families.push(*family),
            crate::autonomy::AutonomyOutcome::Ask => ask_families.push(*family),
            crate::autonomy::AutonomyOutcome::Allow => allowed_families.push(*family),
        }
    }
    let clean_places: Vec<&str> = agent_opt
        .as_ref()
        .map(|a| {
            a.place_display_names
                .iter()
                .map(|s| s.trim())
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();
    let places_summary = if !clean_places.is_empty() {
        clean_places.join(", ")
    } else if crate::persist::is_argos_primary_agent_id(agent_id) {
        let count = crate::persist::workspaces()
            .lock()
            .map(|wss| {
                let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
                for ws in wss.iter() {
                    if let Some(ws_path) = crate::persist::workspace_path(&ws.id) {
                        let trimmed = ws_path.trim();
                        if !trimmed.is_empty() && std::path::Path::new(trimmed).is_dir() {
                            seen.insert(trimmed.to_ascii_lowercase());
                        }
                    }
                }
                seen.len()
            })
            .unwrap_or(0);
        format!("All registered workspaces ({count})")
    } else {
        "(none configured)".to_string()
    };

    let mut out = String::new();
    out.push_str("## Autonomy & Macro-Approval Policy\n\n");
    out.push_str(&format!("- **Effective Mode**: `{effective_mode}`\n"));
    if let Some(notice) = general_res
        .provider_clamp_notice
        .as_deref()
        .filter(|_| general_res.provider_clamped)
    {
        out.push_str(&format!("- **Provider Clamp Notice**: {notice}\n"));
    }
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
        "- **Macro-Approval Rule**: Reserve `Needs You` (`kite_agent_items`) ONLY for **macro decisions** (major feature proposals, architectural forks, Focus Charters, destructive/push gates, or genuinely missing external prerequisites like an unauthorized repo Place). Never interrupt the builder for small tactical steps, routine tool calls, or asking permission again to delegate/coordinate with teammates or subagents once a proposal has been approved or when `fullAccess` / allowed tool policies apply.\n",
    );
    out.push_str(
        "- **High-Signal Suggestions & Behavior-First Summaries (`kite_agent_suggest`)**: Default to silence (`HEARTBEAT_OK`) in routines when nothing material crosses your role's action bar—never emit granular nitpicks, style tweaks, or insignificant churn (max 1–2 high-signal proposals per run, 5 active pending max). Write `title` and `summary` in plain, behavior-focused language (what improves for the builder, with NO raw file paths or code internals); place technical evidence, affected modules/paths, and constraints in `technical_details` and the full technical specification in `ask`.\n",
    );
    if allowed_families.contains(&"campaign") {
        out.push_str(
            "- **Campaign Autonomy (`kite_campaign`)**: You can autonomously create, modify, or roadmap-draft Evolution Campaigns via `kite_campaign` (`create`, `update`, `upsert_focus`, `draft_from_roadmap`) instead of asking the builder to fill UI forms, and use `kite_campaign(action=\"request_launch\")` to emit a 1-click macro `Needs You` launch approval card before spending build quota (or start directly when already authorized).\n",
        );
        out.push_str(
            "- **Continuous Evolution & 2-Tier Orchestration**:\n",
        );
        out.push_str(
            "  - **Iterative Refinement**: Evolution cycles run in isolated worktrees via `kite_campaign` (`maxRefinementPasses`, default `3`), iterating automatically on `REFINE` feedback until an independent verifier approves the professional quality bar.\n",
        );
        out.push_str(
            "  - **Swarm-First Execution**: Inside an Evolution cycle, orchestrate `kite_swarm` (La Manada roles `tracker`/`architect`/`hunter`/`frontend`/`backend`/`tester`/`sentinel`/`scout`) in the isolated worktree (1 owner, 1 branch, 0 chatter).\n",
        );
        out.push_str(
            "  - **Bounded 1-Hop Teammate Consultation**: Use `kite_teammate(action=\"delegate\", wait=true)` strictly for 1-hop domain/priority consultations with roster specialists (`Product Owner`, `Workspace Chief of Staff`); never form nested teammate loops or co-edit code across persistent teammates.\n",
        );
    }
    out.push('\n');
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
        "- Write ALL user-facing chat replies, Work Items / `Needs You` (`kite_agent_items`: `title`, `description`, `question`, `options[].label`, `options[].description`), Look-Around suggestions (`kite_agent_suggest`: `title`, `summary`, `why`, `ask`), and Evolution Campaign proposals (`title`, `summary`, `why`) in **{builder_lang}**.\n"
    ));
    doc.push_str("- Keep source code, symbol identifiers, file paths, and clean-room technical ODD specs in English.\n\n");

    doc.push_str(&render_autonomy_macro_policy_section(source.agent_id));
    let posture = resolve_effective_proactive_posture(source.agent_id);
    let agent_opt = crate::persist::list_agents_snapshot()
        .into_iter()
        .find(|a| a.id == source.agent_id);
    let effective_mode = resolve_effective_access_mode(agent_opt.as_ref()).effective_mode;
    doc.push_str(&render_proactive_initiative_contract(&posture, &effective_mode));

    let mem_trimmed = source.memory.trim();
    let usr_trimmed = source.user.trim();
    if !mem_trimmed.is_empty() || !usr_trimmed.is_empty() {
        let mem_chars = mem_trimmed.chars().count();
        let usr_chars = usr_trimmed.chars().count();
        let fenced = kite_ctx::wrap_memory_context(&[
            kite_ctx::MemoryFenceBlock {
                label: "MEMORY (Agent Notes)",
                used_chars: mem_chars,
                budget_chars: Some(PROMPT_MEMORY_DISPLAY_BUDGET),
                body: mem_trimmed,
            },
            kite_ctx::MemoryFenceBlock {
                label: "USER (Builder Profile)",
                used_chars: usr_chars,
                budget_chars: Some(PROMPT_USER_DISPLAY_BUDGET),
                body: usr_trimmed,
            },
        ]);
        doc.push_str(&fenced);
    }
    if !source.skills.is_empty() {
        doc.push_str("## Available Skills (Progressive Disclosure)\n\n");
        doc.push_str(
            "Load full instructions on demand via `kite_skill(action=\"view\", id=\"<id>\")` instead of guessing:\n\n",
        );
        let mut inline_blocks: Vec<String> = Vec::new();
        for skill in source.skills {
            match skill.name {
                Some(name) => {
                    let mut badges = Vec::new();
                    if skill.context_mode == Some("fork") {
                        badges.push("context: fork".to_string());
                    }
                    if skill.uses > 0 {
                        badges.push(format!("uses: {}", skill.uses));
                    }
                    if skill.always_inline {
                        badges.push("always_inline".to_string());
                    }
                    if skill.locked {
                        badges.push("locked".to_string());
                    }
                    let badge_str = if badges.is_empty() {
                        String::new()
                    } else {
                        format!(" [{}]", badges.join(", "))
                    };
                    let desc_clean = skill.description.split_whitespace().collect::<Vec<_>>().join(" ");
                    let desc_clipped = clip_single_line(&desc_clean, SKILL_INDEX_DESC_MAX_CHARS);
                    if desc_clipped.is_empty() {
                        doc.push_str(&format!("- **{name}** (`{}`){badge_str}\n", skill.id));
                    } else {
                        doc.push_str(&format!(
                            "- **{name}** (`{}`){badge_str} — {desc_clipped}\n",
                            skill.id
                        ));
                    }
                    if skill.always_inline {
                        if let Some(body) = skill.body.filter(|b| !b.trim().is_empty()) {
                            let clipped_body: String = body.trim().chars().take(MAX_INLINE_SKILL_CHARS).collect();
                            inline_blocks.push(format!(
                                "### {name} (`{}`)\n\n```markdown\n{clipped_body}\n```\n\n",
                                skill.id
                            ));
                        }
                    }
                }
                None => doc.push_str(&format!("- `{}`\n", skill.id)),
            }
        }
        doc.push('\n');
        for block in inline_blocks {
            doc.push_str(&block);
        }
    }
    doc
}

fn clip_single_line(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// A skill summary plus the body read from the agent home or linked skill root.
struct SkillRecord {
    id: String,
    name: String,
    description: String,
    body: Option<String>,
    context_mode: String,
    always_inline: bool,
    locked: bool,
    uses: u64,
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
            if let Some(resolved) = crate::agents::resolve_place_entry_path(&workspaces, raw) {
                push_unique_dir(&mut roots, resolved);
            }
        }
    }

    if !roots.is_empty() {
        return roots;
    }

    let thread_ws_ids: Vec<String> = crate::persist::threads()
        .lock()
        .map(|list| {
            let mut entries: Vec<(i64, String)> = list
                .iter()
                .filter(|t| {
                    t.get("profileId").and_then(Value::as_str) == Some(agent_id)
                        && crate::chat::threads::archived_at_ms(t).is_none()
                })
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

pub const SHARED_PROJECT_MEMORY_MAX_CHARS: usize = 800;

/// Renders a pull-first bounded `## Shared Project Memory` section from `kite-ctx` `ProjectMemoryStore`
/// across unique `workspace_roots`, merging pinned `project` records with `personal` cross-project
/// preferences via `get_unified_context_digest` while keeping `stable_prefix` free of volatile tokens.
pub fn render_shared_project_memory_section_and_count_with_engine(
    engine: &kite_ctx::ContextEngine,
    workspace_roots: &[PathBuf],
    max_chars: usize,
) -> (String, usize) {
    if max_chars < 64 || workspace_roots.is_empty() {
        return (String::new(), 0);
    }
    let header = "## Shared Project Memory\n\n";
    let footer = "\n\n";
    let overhead = header.chars().count() + footer.chars().count();
    if max_chars <= overhead {
        return (String::new(), 0);
    }
    let body_budget = max_chars - overhead;
    let mut seen_keys = HashSet::new();
    let mut seen_lines = HashSet::new();
    let mut kept_lines: Vec<String> = Vec::new();
    let mut project_indexed_count = 0usize;
    let mut personal_line_count = 0usize;
    let mut total_needs_review = 0usize;
    let mut pending_conflicts = 0usize;
    let pm = engine.project_memory();

    for ws_root in workspace_roots {
        let project_key = kite_ctx::derive_project_key(ws_root);
        if !seen_keys.insert(project_key.clone()) {
            continue;
        }
        if let Ok(unified) = pm.get_unified_context_digest(&project_key, true, body_budget) {
            total_needs_review = total_needs_review.saturating_add(unified.needs_review_count);
            for raw_line in unified.markdown.lines() {
                let trimmed = raw_line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                let is_pinned = trimmed.contains("[pinned]");
                let is_personal = trimmed.contains("[personal]");
                if !is_pinned && !is_personal {
                    continue;
                }
                let clean = kite_ctx::sanitize_memory_fence_tags(trimmed);
                if !kite_ctx::scan_volatile_tokens(&clean).is_empty() {
                    continue;
                }
                if seen_lines.insert(clean.clone()) {
                    if is_personal {
                        personal_line_count = personal_line_count.saturating_add(1);
                    }
                    kept_lines.push(clean);
                }
            }
        }
        if let Ok(pull_first) = pm.get_pull_first_project_digest(&project_key, body_budget) {
            project_indexed_count = project_indexed_count.saturating_add(pull_first.entry_count);
            for raw_line in pull_first.markdown.lines() {
                let trimmed = raw_line.trim();
                if trimmed.is_empty()
                    || trimmed.contains("indexed project/ODD record(s) available on demand")
                {
                    continue;
                }
                let clean = kite_ctx::sanitize_memory_fence_tags(trimmed);
                if !kite_ctx::scan_volatile_tokens(&clean).is_empty() {
                    continue;
                }
                if seen_lines.insert(clean.clone()) {
                    kept_lines.push(clean);
                }
            }
        }
        if let Ok(conflicts) = pm.list_pending_judgments(Some(&project_key), 20) {
            pending_conflicts = pending_conflicts.saturating_add(conflicts.len());
        }
    }

    let total_indexed = if project_indexed_count > 0 {
        project_indexed_count
    } else {
        personal_line_count
    };
    if total_indexed == 0 && kept_lines.is_empty() && pending_conflicts == 0 {
        return (String::new(), 0);
    }

    let mut tail_lines: Vec<String> = Vec::new();
    if project_indexed_count > 0 {
        tail_lines.push(format!(
            "- {project_indexed_count} indexed project/ODD record(s) available on demand via `kite_memory(target=\"project\", action=\"search_project\", query=\"...\")`."
        ));
    } else {
        tail_lines.push(
            "- Unified project/personal memory available on demand via `kite_memory(target=\"project\", action=\"search_project\", query=\"...\")`."
                .to_string(),
        );
    }
    match (pending_conflicts, total_needs_review) {
        (0, 0) => {}
        (c, 0) => tail_lines.push(format!(
            "- Attention: {c} unresolved memory conflict(s) — inspect via `kite_memory(target=\"project\", action=\"list_conflicts\")`."
        )),
        (0, r) => tail_lines.push(format!(
            "- Attention: {r} overdue memory review(s) — verify via `kite_memory(target=\"project\", action=\"search_project\")`."
        )),
        (c, r) => tail_lines.push(format!(
            "- Attention: {c} unresolved memory conflict(s) and {r} overdue review(s) — inspect via `kite_memory(target=\"project\", action=\"list_conflicts\")`."
        )),
    }

    let tail_joined = tail_lines.join("\n");
    let tail_chars = tail_joined.chars().count();
    let mut final_lines: Vec<String> = Vec::new();
    let mut used_chars = tail_chars;

    for line in kept_lines {
        let line_chars = line.chars().count();
        let sep_chars = 1usize;
        if used_chars + sep_chars + line_chars > body_budget {
            break;
        }
        used_chars += sep_chars + line_chars;
        final_lines.push(line);
    }
    if tail_chars <= body_budget {
        final_lines.extend(tail_lines);
    } else if final_lines.is_empty() {
        let clipped: String = tail_joined.chars().take(body_budget).collect();
        if !clipped.is_empty() {
            final_lines.push(clipped);
        }
    }

    if final_lines.is_empty() {
        return (String::new(), 0);
    }
    let joined = final_lines.join("\n");
    let section = format!("{header}{joined}{footer}");
    let final_section = if section.chars().count() <= max_chars {
        section
    } else {
        let clipped: String = joined.chars().take(body_budget).collect();
        format!("{header}{clipped}{footer}")
    };
    (final_section, total_indexed)
}

/// Renders a bounded `## Shared Project Memory` section from `kite-ctx` `ProjectMemoryStore`
/// across unique `workspace_roots`, returning an empty string when `entry_count == 0`.
pub fn render_shared_project_memory_section_with_engine(
    engine: &kite_ctx::ContextEngine,
    workspace_roots: &[PathBuf],
    max_chars: usize,
) -> String {
    render_shared_project_memory_section_and_count_with_engine(engine, workspace_roots, max_chars).0
}

const RECENT_CONVERSATION_SUMMARY_MAX_CHARS: usize = 140;
const RECENT_CONVERSATION_TITLE_MAX_CHARS: usize = 80;

fn thread_belongs_to_agent(thread: &Value, agent_id: &str) -> bool {
    ["profileId", "agentId", "profile_id", "agent_id"]
        .iter()
        .find_map(|key| {
            thread
                .get(*key)
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
        })
        == Some(agent_id)
}

fn is_thread_excluded_from_recent_conversations(thread: &Value) -> bool {
    let archived = thread.get("archived").and_then(Value::as_bool) == Some(true)
        || thread.get("archivedAtUnixMs").and_then(Value::as_i64).is_some()
        || thread
            .get("archived_at_unix_ms")
            .and_then(Value::as_i64)
            .is_some();
    if archived {
        return true;
    }
    if thread.get("sideChat").and_then(Value::as_bool) == Some(true)
        || thread.get("startedByAgent").and_then(Value::as_bool) == Some(true)
    {
        return true;
    }
    ["routineId", "routine_id"]
        .iter()
        .any(|key| match thread.get(*key) {
            Some(Value::String(s)) => !s.trim().is_empty(),
            Some(Value::Number(_)) => true,
            _ => false,
        })
}

fn thread_recency_timestamp(thread: &Value) -> i64 {
    [
        "updatedAtUnixMs",
        "updated_at_unix_ms",
        "updatedAt",
        "updated_at",
        "createdAtUnixMs",
        "created_at_unix_ms",
        "createdAt",
        "created_at",
    ]
    .iter()
    .find_map(|key| thread.get(*key).and_then(Value::as_i64))
    .unwrap_or(0)
}

fn strip_conversation_noise(raw: &str) -> String {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut kept_lines: Vec<String> = Vec::new();
    let mut in_colon_block = false;
    let mut fence_state: Option<(char, usize)> = None;

    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if in_colon_block {
            if trimmed == ":::" || trimmed.ends_with(":::") {
                in_colon_block = false;
            }
            continue;
        }
        if let Some((ch, min_len)) = fence_state {
            let count = trimmed.chars().take_while(|&c| c == ch).count();
            if count >= min_len && trimmed.chars().skip(count).all(char::is_whitespace) {
                fence_state = None;
            }
            continue;
        }

        if let Some(ch @ ('`' | '~')) = trimmed.chars().next() {
            let count = trimmed.chars().take_while(|&c| c == ch).count();
            if count >= 3 {
                let closing: String = std::iter::repeat(ch).take(count).collect();
                let after_open: String = trimmed.chars().skip(count).collect();
                let trimmed_after = after_open.trim_end();
                let inline_closed = !trimmed_after.is_empty()
                    && trimmed_after.ends_with(&closing)
                    && trimmed_after.len() > closing.len()
                    && !trimmed_after[..trimmed_after.len() - closing.len()].contains(ch);
                if !inline_closed {
                    fence_state = Some((ch, count));
                }
                continue;
            }
        }

        if trimmed.starts_with(":::") {
            let after_colons = trimmed[3..].trim();
            let lower = after_colons.to_ascii_lowercase();
            if lower.starts_with("suggestion") || lower.starts_with("kite-agent-offer") {
                let single_line = after_colons.trim_end().ends_with(":::");
                if !single_line {
                    in_colon_block = true;
                }
                continue;
            }
        }

        let lower_line = raw_line.to_ascii_lowercase();
        let inline_idx = lower_line
            .find(":::suggestion")
            .into_iter()
            .chain(lower_line.find(":::kite-agent-offer"))
            .min();
        if let Some(start) = inline_idx {
            let before = raw_line[..start].trim();
            let after_marker = &raw_line[start + 3..];
            if let Some(close_idx) = after_marker.find(":::") {
                let after = after_marker[close_idx + 3..].trim();
                let joined = [before, after]
                    .into_iter()
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join(" ");
                if !joined.is_empty() {
                    kept_lines.push(joined);
                }
            } else {
                if !before.is_empty() {
                    kept_lines.push(before.to_string());
                }
                in_colon_block = true;
            }
            continue;
        }

        if !trimmed.is_empty() {
            kept_lines.push(trimmed.to_string());
        }
    }

    kept_lines
        .join(" ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
}

fn truncate_cleanly(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    if max_chars <= 3 {
        return s.chars().take(max_chars).collect();
    }
    let keep = max_chars - 3;
    let mut prefix: String = s.chars().take(keep).collect();
    if let Some(next_ch) = s.chars().nth(keep) {
        if !next_ch.is_whitespace() {
            if let Some(last_space) = prefix.rfind(char::is_whitespace) {
                if prefix[..last_space].chars().count() >= keep / 2 {
                    prefix.truncate(last_space);
                }
            }
        }
    }
    let trimmed = prefix.trim_end();
    format!("{trimmed}...")
}

fn extract_thread_summary(items: &[Value]) -> Option<String> {
    let find_last_for_role = |target_role: &str| -> Option<String> {
        items.iter().rev().find_map(|item| {
            let role = item
                .get("kind")
                .or_else(|| item.get("role"))
                .and_then(Value::as_str)
                .map(str::trim)?;
            if !role.eq_ignore_ascii_case(target_role) {
                return None;
            }
            let raw = item
                .get("text")
                .or_else(|| item.get("content"))
                .and_then(Value::as_str)?;
            let cleaned = strip_conversation_noise(raw);
            if cleaned.is_empty() {
                None
            } else {
                Some(truncate_cleanly(
                    &cleaned,
                    RECENT_CONVERSATION_SUMMARY_MAX_CHARS,
                ))
            }
        })
    };

    find_last_for_role("assistant").or_else(|| find_last_for_role("user"))
}

pub(crate) fn render_recent_agent_conversations_from_threads(
    threads: &[Value],
    agent_id: &str,
    max_entries: usize,
    max_chars: usize,
) -> String {
    let clean_agent_id = agent_id.trim();
    if clean_agent_id.is_empty() || max_entries == 0 || max_chars == 0 {
        return String::new();
    }

    let mut matching: Vec<(i64, &Value)> = threads
        .iter()
        .filter(|t| {
            thread_belongs_to_agent(t, clean_agent_id)
                && !is_thread_excluded_from_recent_conversations(t)
                && t.get("items")
                    .and_then(Value::as_array)
                    .is_some_and(|arr| !arr.is_empty())
        })
        .map(|t| (thread_recency_timestamp(t), t))
        .collect();

    if matching.is_empty() {
        return String::new();
    }

    matching.sort_by(|a, b| b.0.cmp(&a.0));

    let entries: Vec<(String, String)> = matching
        .into_iter()
        .filter_map(|(_, t)| {
            let items = t.get("items").and_then(Value::as_array)?;
            let summary = extract_thread_summary(items)?;
            let title = t
                .get("title")
                .and_then(Value::as_str)
                .map(strip_conversation_noise)
                .filter(|s| !s.is_empty())
                .map(|s| truncate_cleanly(&s, RECENT_CONVERSATION_TITLE_MAX_CHARS))
                .unwrap_or_else(|| "Untitled".to_string());
            Some((title, summary))
        })
        .take(max_entries)
        .collect();

    if entries.is_empty() {
        return String::new();
    }

    let header = "## Recent Connected Conversations\n\nRecent direct conversations for this agent (compact index for cross-thread continuity; store lasting facts in MEMORY.md or memory/<topic>.md):\n\n";
    let header_chars = header.chars().count();
    if max_chars <= header_chars + 1 {
        return String::new();
    }

    let mut out = String::from(header);
    let mut added = 0usize;
    for (title, summary) in entries {
        let line = format!("- **{title}**: {summary}\n");
        let projected = out.chars().count() + line.chars().count() + 1;
        if projected <= max_chars {
            out.push_str(&line);
            added += 1;
        } else {
            if added == 0 {
                let budget = max_chars.saturating_sub(out.chars().count() + 1);
                if budget >= 16 {
                    let clipped = truncate_cleanly(line.trim_end_matches('\n'), budget);
                    out.push_str(&clipped);
                    out.push('\n');
                    added += 1;
                }
            }
            break;
        }
    }

    if added == 0 {
        return String::new();
    }
    out.push('\n');
    out
}

pub(crate) fn render_recent_agent_conversations_section(
    agent_id: &str,
    max_entries: usize,
    max_chars: usize,
) -> String {
    if !crate::persist::stores_initialized() {
        return String::new();
    }
    let clean_agent_id = agent_id.trim();
    if clean_agent_id.is_empty() || max_entries == 0 || max_chars == 0 {
        return String::new();
    }
    let snapshot: Vec<Value> = {
        let Ok(list) = crate::persist::threads().lock() else {
            return String::new();
        };
        list.iter()
            .filter(|t| thread_belongs_to_agent(t, clean_agent_id))
            .cloned()
            .collect()
    };
    render_recent_agent_conversations_from_threads(&snapshot, clean_agent_id, max_entries, max_chars)
}

const ODD_SYNC_TTL: Duration = Duration::from_secs(60);

fn odd_sync_ttl_cache() -> &'static Mutex<HashMap<PathBuf, Instant>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, Instant>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn maybe_sync_odd_corpus_for_roots(workspace_roots: &[PathBuf]) {
    let mut due_roots: Vec<PathBuf> = Vec::new();
    let now = Instant::now();
    {
        let mut cache = odd_sync_ttl_cache().lock().unwrap_or_else(|e| e.into_inner());
        for ws_root in workspace_roots {
            if !ws_root.join("odd").join("tasks").is_dir() {
                continue;
            }
            let is_fresh = cache
                .get(ws_root)
                .is_some_and(|prev| now.duration_since(*prev) < ODD_SYNC_TTL);
            if !is_fresh {
                cache.insert(ws_root.clone(), now);
                due_roots.push(ws_root.clone());
            }
        }
    }
    if due_roots.is_empty() {
        return;
    }
    if let Ok(engine) = crate::context_monitor::shared_context_engine() {
        for ws_root in due_roots {
            let _ = crate::agent_mind::learning::sync_odd_corpus_to_project_memory_at(
                &ws_root, &engine,
            );
        }
    }
}

pub fn compile_snapshot_envelope_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    memory: &str,
    user: &str,
    skill_ids: &[String],
) -> CompiledAgentEnvelope {
    let agent_opt = {
        let items = crate::persist::agents().lock().unwrap();
        items.iter().find(|a| a.id == agent_id).cloned()
    };
    let linked_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let workspace_roots = resolve_agent_workspace_roots(agent_opt.as_ref(), agent_id);
    let home = crate::chat::utils::user_home_dir();
    compile_snapshot_envelope_with_turn_context_at(
        root,
        agent_id,
        role,
        memory,
        user,
        skill_ids,
        &linked_refs,
        &workspace_roots,
        &home,
        None,
    )
}

pub fn compile_snapshot_envelope_with_turn_context_at(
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
) -> CompiledAgentEnvelope {
    compile_snapshot_envelope_with_options_at(
        root,
        agent_id,
        role,
        memory,
        user,
        skill_ids,
        linked_skill_refs,
        workspace_roots,
        home,
        completed_turns,
        true,
    )
}

fn ensure_trailing_double_newline(block: String) -> String {
    if block.ends_with("\n\n") {
        block
    } else if block.ends_with('\n') {
        format!("{block}\n")
    } else {
        format!("{block}\n\n")
    }
}

#[allow(clippy::too_many_arguments)]
fn compile_snapshot_envelope_with_options_at(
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
    consume_skill_deltas: bool,
) -> CompiledAgentEnvelope {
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
        let meta_entry = skills_meta.get(id.as_str()).cloned().unwrap_or_default();
        if meta_entry.state == "archived" {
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
                let always_inline = fm.always_inline || meta_entry.always_inline;
                if fm.manual_only {
                    manual_skills.push(ManualSkillCatalogEntry {
                        ref_or_id: id.to_string(),
                        name,
                        description,
                        path: skill_file.to_string_lossy().to_string(),
                        context_mode: fm.context_mode,
                    });
                } else {
                    let body_opt = (always_inline && !body.is_empty()).then_some(body);
                    skill_records.push(SkillRecord {
                        id: id.to_string(),
                        name,
                        description,
                        body: body_opt,
                        context_mode: fm.context_mode,
                        always_inline,
                        locked: meta_entry.locked,
                        uses: meta_entry.uses,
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
            always_inline: meta_entry.always_inline,
            locked: meta_entry.locked,
            uses: meta_entry.uses,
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
            let always_inline = loaded.frontmatter.always_inline;
            let body_opt = (always_inline && !loaded.body.is_empty()).then_some(loaded.body);
            skill_records.push(SkillRecord {
                id: loaded.ref_key,
                name,
                description,
                body: body_opt,
                context_mode: loaded.frontmatter.context_mode,
                always_inline,
                locked: false,
                uses: 0,
            });
        }
    }

    let inlined_skill_count = skill_records.iter().filter(|s| s.always_inline && s.body.is_some()).count();
    let skill_count = skill_records.len() + manual_skills.len();
    let instruction_skills: Vec<InstructionSkill<'_>> = skill_records
        .iter()
        .map(|skill| InstructionSkill {
            id: &skill.id,
            name: Some(&skill.name),
            description: &skill.description,
            body: skill.body.as_deref(),
            context_mode: Some(skill.context_mode.as_str()),
            always_inline: skill.always_inline,
            locked: skill.locked,
            uses: skill.uses,
        })
        .collect();

    let (title, engine) = match agent_opt.as_ref() {
        Some(agent) => (agent.name.as_str(), Some(agent.engine.as_str())),
        None => (WORKSPACE_RECIPE_TITLE, None),
    };

    let mut sections: Vec<PromptSectionFootprint> = Vec::new();
    let clean_user_for_prompt = strip_routine_boilerplate(user);
    let mut stable_prefix = instruction_document(&InstructionSource {
        agent_id,
        title,
        engine,
        role,
        memory,
        user: &clean_user_for_prompt,
        skills: &instruction_skills,
    });
    let base_len = stable_prefix.chars().count();
    sections.push(PromptSectionFootprint {
        id: "core-identity-memory-skills".to_string(),
        label: "Identity, fenced memory & skill index".to_string(),
        chars: base_len,
        layer: "stable".to_string(),
    });

    if !manual_skills.is_empty() {
        let mut block = String::from("## Manual-Trigger Skills (Explicit User Request Only)\n\n");
        block.push_str("These skills require an explicit user command before running. Never auto-invoke them unprompted:\n\n");
        for entry in &manual_skills {
            let trigger = if entry.description.trim().is_empty() {
                "Explicit user trigger required".to_string()
            } else {
                clip_single_line(entry.description.trim(), SKILL_INDEX_DESC_MAX_CHARS)
            };
            let fork_badge = if entry.context_mode == "fork" {
                " [context: fork]"
            } else {
                ""
            };
            block.push_str(&format!(
                "- **{}** (`{}`){} — {} (`{}`)\n",
                entry.name, entry.ref_or_id, fork_badge, trigger, entry.path
            ));
        }
        block.push('\n');
        sections.push(PromptSectionFootprint {
            id: "manual-skills".to_string(),
            label: "Manual-trigger skills".to_string(),
            chars: block.chars().count(),
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&block);
    }

    let mut static_identity_ids: HashSet<String> = HashSet::new();
    static_identity_ids.insert(agent_id.to_string());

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
            let mut block = String::from("## Teammates\n\nYou can collaborate with other agents via Kite agent messaging:\n\n");
            for t in teammates {
                static_identity_ids.insert(t.id.clone());
                let first_sentence = summarize_teammate_role(&t.brief, &t.purpose);
                block.push_str(&format!("- **{}** (`{}`): {}\n", t.name, t.id, first_sentence));
            }
            block.push('\n');
            sections.push(PromptSectionFootprint {
                id: "teammates".to_string(),
                label: "Teammates".to_string(),
                chars: block.chars().count(),
                layer: "stable".to_string(),
            });
            stable_prefix.push_str(&block);
        }
    }

    if let Some(agent) = agent_opt.as_ref() {
        let places = resolve_authorized_places(&agent.place_display_names);
        if !places.is_empty() {
            let mut block = String::from("## Places (Authorized Roots)\n\nYou have authorized access to these project roots:\n\n");
            for line in places {
                block.push_str(&format!("- {line}\n"));
            }
            block.push('\n');
            sections.push(PromptSectionFootprint {
                id: "places".to_string(),
                label: "Authorized places".to_string(),
                chars: block.chars().count(),
                layer: "stable".to_string(),
            });
            stable_prefix.push_str(&block);
        }
    }
    let knowledge_manifest =
        crate::agent_mind::knowledge::render_knowledge_manifest_at(root, agent_id);
    if !knowledge_manifest.is_empty() {
        sections.push(PromptSectionFootprint {
            id: "knowledge-packs".to_string(),
            label: "Knowledge manifest".to_string(),
            chars: knowledge_manifest.chars().count(),
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&knowledge_manifest);
    }

    // 3-layer memory boundary: Layer 0 (`env_facts`) -> Layer 1 (`kite-ctx` Unified Project/Personal
    // Memory) -> Layer 2 (`agent_mind` `SOUL.md` / `CALIBRATION.md` / `MEMORY.md` / guardrails).
    let kite_ctx_disabled = is_kite_ctx_disabled(agent_opt.as_ref());
    if !kite_ctx_disabled
        && !workspace_roots.is_empty()
        && (crate::agent_mind::utils::is_uuid(agent_id) || dir.is_dir())
    {
        maybe_sync_odd_corpus_for_roots(workspace_roots);
    }

    let mut project_memory_chars = 0usize;
    let mut indexed_project_records = 0usize;
    if !kite_ctx_disabled && !workspace_roots.is_empty() {
        if let Ok(engine) = crate::context_monitor::shared_context_engine() {
            // Layer 0: Verified Repository Environment Facts
            let env_facts_block = render_repo_env_facts_section_with_store(
                engine.store(),
                workspace_roots,
            );
            if !env_facts_block.is_empty() {
                sections.push(PromptSectionFootprint {
                    id: "repo-env-facts".to_string(),
                    label: "Repository environment facts".to_string(),
                    chars: env_facts_block.chars().count(),
                    layer: "stable".to_string(),
                });
                stable_prefix.push_str(&env_facts_block);
            }
            // Layer 1: Unified Project & Personal Memory (pull-first)
            let (shared_pm, indexed_count) = render_shared_project_memory_section_and_count_with_engine(
                &engine,
                workspace_roots,
                SHARED_PROJECT_MEMORY_MAX_CHARS,
            );
            indexed_project_records = indexed_count;
            if !shared_pm.is_empty() {
                project_memory_chars = shared_pm.chars().count();
                sections.push(PromptSectionFootprint {
                    id: "project-memory".to_string(),
                    label: "Shared Project Memory (pull-first)".to_string(),
                    chars: project_memory_chars,
                    layer: "stable".to_string(),
                });
                stable_prefix.push_str(&shared_pm);
            }
        }
    }

    // Layer 2: Agent Mind (`SOUL.md`, `CALIBRATION.md`, confirmed guardrails, topic index)
    let soul_record = read_text_record(&dir.join("SOUL.md"), "soulUnreadable");
    let soul_trimmed = soul_record.text.trim();
    if !soul_trimmed.is_empty() {
        let safe_soul = kite_ctx::sanitize_memory_fence_tags(soul_trimmed);
        let block = format!("## Soul & Persona (SOUL.md)\n\n{safe_soul}\n\n");
        sections.push(PromptSectionFootprint {
            id: "soul".to_string(),
            label: "SOUL.md".to_string(),
            chars: block.chars().count(),
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&block);
    }

    let mut calibration_chars = 0usize;
    if let Some(cal_block) =
        crate::agent_mind::calibration::format_calibration_prompt_section_at(root, agent_id)
    {
        let formatted = ensure_trailing_double_newline(cal_block);
        calibration_chars = formatted.chars().count();
        sections.push(PromptSectionFootprint {
            id: "builder-calibration".to_string(),
            label: "Builder taste & calibration".to_string(),
            chars: calibration_chars,
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&formatted);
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
        (clamp_memory_budget(agent_opt.as_ref().and_then(|a| a.memory_budget)) / 3)
            .clamp(400, 800);
    let learned_guardrails = crate::agent_mind::learning::render_learned_guardrails_section_at(
        root,
        agent_id,
        &bound_ws_ids,
        guardrail_budget,
    );
    let guardrails_chars = learned_guardrails.chars().count();
    if !learned_guardrails.is_empty() {
        sections.push(PromptSectionFootprint {
            id: "guardrails".to_string(),
            label: "Confirmed guardrails".to_string(),
            chars: guardrails_chars,
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&learned_guardrails);
    }

    let topics = crate::agent_mind::home::list_agent_memory_topics_at(root, agent_id)
        .unwrap_or_default();
    if !topics.is_empty() {
        let mut block = String::from("## Topic Memory Index (memory/*.md)\n\n");
        block.push_str("Read focused topic files on demand via `kite_memory(action=\"read_topic\", slug=\"<slug>\")`:\n\n");
        for topic in topics.iter().take(20) {
            block.push_str(&format!(
                "- **{}** (`memory/{}.md`, {} bytes)\n",
                topic.title, topic.slug, topic.byte_size
            ));
        }
        if topics.len() > 20 {
            block.push_str(&format!("- ...and {} more topic files.\n", topics.len() - 20));
        }
        block.push('\n');
        sections.push(PromptSectionFootprint {
            id: "topic-index".to_string(),
            label: "Topic memory index".to_string(),
            chars: block.chars().count(),
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&block);
    }

    let watch_block = "## Reactive Background Tasks & Watches\n\n\
        `kite_thread launch`, `kite_teammate send`, and `kite_bg_task run` default to reactive `watch=true` and wake you automatically via `[kite from=\"...\"]` when targets finish or block on approval.\n\
        Use `kite_bg_task` `action=\"write\"` and `wait_for` (`regex` or `port:<N>`) to drive dev servers, watchers, and REPLs deterministically without polling.\n\
        End your turn after delegating instead of polling in a loop.\n\n";
    sections.push(PromptSectionFootprint {
        id: "reactive-watches".to_string(),
        label: "Reactive background watches".to_string(),
        chars: watch_block.chars().count(),
        layer: "stable".to_string(),
    });
    stable_prefix.push_str(watch_block);

    let ctx_tools_block = "## Smart Web Docs & Check Pipelines\n\n\
        - Prefer `kite_web_fetch` (`mode=\"map\"` then `query`/`section`/`find`/`lines`) for cached `< 8.8 KB` web docs instead of launching heavy `kite_browser` when no interactive JS/visual QA is needed.\n\
        - Use `kite_run_checks` DAG dependencies (`id`, `after`, `after_any`, `fail_fast`, `reserve_output_bytes`) to collapse dependent build/test pipelines into one call.\n\n";
    sections.push(PromptSectionFootprint {
        id: "smart-web-and-dag-checks".to_string(),
        label: "Smart web fetch & DAG checks".to_string(),
        chars: ctx_tools_block.chars().count(),
        layer: "stable".to_string(),
    });
    stable_prefix.push_str(ctx_tools_block);
    let rel = super::runtime_contract::render_agent_runtime_reliability_contract();
    sections.push(PromptSectionFootprint { id: "runtime-reliability-contract".to_string(), label: "Runtime reliability contract".to_string(), chars: rel.chars().count(), layer: "stable".to_string() });
    stable_prefix.push_str(rel);

    let brief_protocol = render_brief_protocol_section(agent_id);
    if !brief_protocol.is_empty() {
        sections.push(PromptSectionFootprint {
            id: "brief-protocol".to_string(),
            label: "Argos single-voice brief protocol".to_string(),
            chars: brief_protocol.chars().count(),
            layer: "stable".to_string(),
        });
        stable_prefix.push_str(&brief_protocol);
    }

    // === Volatile Suffix (strictly placed after PromptCacheBoundary) ===
    let mut volatile_suffix = String::new();

    let recent_conversations = render_recent_agent_conversations_section(agent_id, 5, 1000);
    if !recent_conversations.is_empty() {
        sections.push(PromptSectionFootprint {
            id: "recent-conversations".to_string(),
            label: "Recent connected conversations".to_string(),
            chars: recent_conversations.chars().count(),
            layer: "volatile".to_string(),
        });
        volatile_suffix.push_str(&recent_conversations);
    }

    let mut push_volatile = |id: &str, label: &str, block: String| -> usize {
        let chars = block.chars().count();
        if !block.is_empty() {
            sections.push(PromptSectionFootprint {
                id: id.to_string(),
                label: label.to_string(),
                chars,
                layer: "volatile".to_string(),
            });
            volatile_suffix.push_str(&block);
        }
        chars
    };
    push_volatile(
        "pending-suggestions",
        "Pending suggestions hygiene",
        crate::agent_suggestions::render_pending_suggestions_hygiene_section_at(root, agent_id, 5),
    );
    push_volatile(
        "intent-backlog",
        "Intent backlog",
        crate::agent_mind::intent_backlog::render_intent_backlog_section_at(
            root,
            agent_id,
            5,
            INTENT_BACKLOG_PROMPT_MAX_CHARS,
        ),
    );
    let mandates_chars = push_volatile(
        "active-mandates",
        "Active mandates & work lanes",
        render_mandates_section_at(root, 5, MANDATES_PROMPT_MAX_CHARS),
    );
    let reminders_chars = push_volatile(
        "reactive-reminders",
        "Reactive reminders",
        render_reminders_section_at(root, 6, REMINDERS_PROMPT_MAX_CHARS),
    );
    let qn_template_id = crate::persist::get_agent_provenance(agent_id).template_id;
    push_volatile(
        "quick-notes",
        "Quick notes & ideas inbox",
        crate::quick_notes::render_quick_notes_prompt_section_at(
            root.parent().unwrap_or(root),
            agent_id,
            qn_template_id.as_deref(),
            crate::quick_notes::QUICK_NOTES_PROMPT_MAX_ITEMS,
            crate::quick_notes::QUICK_NOTES_PROMPT_MAX_CHARS,
        ),
    );

    let skill_deltas = if consume_skill_deltas {
        crate::agent_mind::skills::drain_skill_index_deltas(agent_id)
    } else {
        crate::agent_mind::skills::peek_skill_index_deltas(agent_id)
    };
    if !skill_deltas.is_empty() {
        let mut block = String::from("## Skill Index Delta\n\n");
        for delta in &skill_deltas {
            block.push_str(&format!("- {delta}\n"));
        }
        block.push('\n');
        sections.push(PromptSectionFootprint {
            id: "skill-index-delta".to_string(),
            label: "Mid-session skill index delta".to_string(),
            chars: block.chars().count(),
            layer: "volatile".to_string(),
        });
        volatile_suffix.push_str(&block);
    }

    if let Ok(delta) = crate::agent_mind::home::compute_agent_mind_turn_delta_at(root, agent_id, false) {
        if delta.changed && !delta.notices.is_empty() {
            let mut block = String::from("## Turn Memory Sync Notices\n\n");
            block.push_str("Home files changed since the previous turn snapshot:\n\n");
            for notice in &delta.notices {
                block.push_str(&format!("- {notice}\n"));
            }
            block.push('\n');
            sections.push(PromptSectionFootprint {
                id: "turn-sync-notices".to_string(),
                label: "Turn memory sync notices".to_string(),
                chars: block.chars().count(),
                layer: "volatile".to_string(),
            });
            volatile_suffix.push_str(&block);
        }
    }

    let turns = completed_turns
        .unwrap_or_else(|| crate::agent_mind::home::count_completed_turns_for_agent(agent_id));
    if turns == 0 {
        let posture = agent_opt
            .as_ref()
            .map(|a| a.effective_proactive_posture())
            .unwrap_or("on_demand");
        let rules = crate::agent_mind::home::first_run_rules_for_posture(posture);
        if !rules.trim().is_empty() {
            sections.push(PromptSectionFootprint {
                id: "first-run-rules".to_string(),
                label: "First-run onboarding rules".to_string(),
                chars: rules.chars().count(),
                layer: "volatile".to_string(),
            });
            volatile_suffix.push_str(rules);
        }
    }

    let roaming_dir = if root.file_name().and_then(|n| n.to_str()) == Some("agents") {
        root.parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(crate::persist::roaming_app_dir)
    } else {
        crate::persist::roaming_app_dir()
    };
    if let Some(block) = crate::remote::context_mirror::format_agent_primary_context_block_at(
        &roaming_dir,
        agent_id,
        workspace_roots,
    ) {
        if !stable_prefix.contains("<primary_host_context>")
            && !volatile_suffix.contains("<primary_host_context>")
        {
            let formatted = ensure_trailing_double_newline(block);
            sections.push(PromptSectionFootprint {
                id: "primary-host-context".to_string(),
                label: "Primary host context mirror".to_string(),
                chars: formatted.chars().count(),
                layer: "volatile".to_string(),
            });
            volatile_suffix.push_str(&formatted);
        }
    }
    if crate::agents::is_argos_primary_agent_id(agent_id) {
        if let Some(digest) =
            crate::remote::context_mirror::format_remote_activity_digest_at(&roaming_dir)
        {
            let formatted = ensure_trailing_double_newline(digest);
            sections.push(PromptSectionFootprint {
                id: "remote-node-activity".to_string(),
                label: "Recent remote node activity".to_string(),
                chars: formatted.chars().count(),
                layer: "volatile".to_string(),
            });
            volatile_suffix.push_str(&formatted);
        }
    }

    let volatile_findings = kite_ctx::scan_volatile_tokens(&stable_prefix)
        .into_iter()
        .filter(|f| {
            !(f.category == kite_ctx::VolatileCategory::Uuid
                && static_identity_ids.contains(&f.matched))
        })
        .count();
    let stable_prefix_chars = stable_prefix.chars().count();
    let volatile_suffix_chars = volatile_suffix.chars().count();
    let skills_index_chars: usize = skill_records
        .iter()
        .map(|s| s.id.len() + s.name.len() + s.description.chars().count().min(SKILL_INDEX_DESC_MAX_CHARS) + 32)
        .sum();
    let footprint = PromptFootprint {
        total_chars: stable_prefix_chars + volatile_suffix_chars,
        stable_prefix_chars,
        volatile_suffix_chars,
        memory_chars: memory.trim().chars().count(),
        user_chars: user.trim().chars().count(),
        calibration_chars,
        skills_index_chars,
        guardrails_chars,
        project_memory_chars,
        indexed_project_records,
        mandates_chars,
        reminders_chars,
        skill_count,
        inlined_skill_count,
        volatile_findings,
        sections,
    };

    CompiledAgentEnvelope {
        stable_prefix,
        volatile_suffix,
        footprint,
    }
}

pub fn measure_agent_prompt_footprint_at(
    root: &Path,
    agent_id: &str,
) -> Result<PromptFootprint, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _ = crate::agent_mind::home::sync_memory_files_at(root, agent_id);
    let recipe = read_agent_recipe_at(root, agent_id);
    let agent_opt = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|items| items.iter().find(|a| a.id == agent_id).cloned());
    let role = agent_opt
        .as_ref()
        .map(|a| {
            if !a.brief.trim().is_empty() {
                a.brief.trim().to_string()
            } else {
                a.purpose.trim().to_string()
            }
        })
        .unwrap_or_default();
    let linked_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let workspace_roots = resolve_agent_workspace_roots(agent_opt.as_ref(), agent_id);
    let home = crate::chat::utils::user_home_dir();
    let envelope = compile_snapshot_envelope_with_options_at(
        root,
        agent_id,
        &role,
        &recipe.memory,
        &recipe.user,
        &recipe.skills,
        &linked_refs,
        &workspace_roots,
        &home,
        None,
        false,
    );
    Ok(envelope.footprint)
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
    compile_snapshot_envelope_with_turn_context_at(
        root,
        agent_id,
        role,
        memory,
        user,
        skill_ids,
        linked_skill_refs,
        workspace_roots,
        home,
        completed_turns,
    )
    .into_joined_document()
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
        if let Some(ws) = crate::agents::find_matching_workspace_id_for_place(place)
            .and_then(|id| workspaces.iter().find(|w| w.id == id))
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
    let linked_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let workspace_roots = resolve_agent_workspace_roots(agent_opt.as_ref(), agent_id);
    let home = crate::chat::utils::user_home_dir();
    compile_snapshot_envelope_with_options_at(
        root,
        agent_id,
        role,
        &mem,
        &usr,
        &skill_ids,
        &linked_refs,
        &workspace_roots,
        &home,
        None,
        false,
    )
    .into_joined_document()
}

/// Convenience helper to compile agent instructions against the canonical agents root directory.
pub fn compile_agent_instructions(agent_id: &str) -> String {
    let root = agents_root();
    build_compiled_agent_instructions(&root, agent_id)
}

/// Compiles split `(stable_prefix, volatile_suffix)` envelope reading current state on disk.
pub fn compile_agent_envelope(root: &Path, agent_id: &str) -> CompiledAgentEnvelope {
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
    compile_snapshot_envelope_at(root, agent_id, role, &mem, &usr, &skill_ids)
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
            always_inline: false,
            locked: false,
            uses: 0,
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
    let now = crate::agent_mind::learning::now_unix_ms();
    if candidates.is_empty() {
        let _ = crate::agent_mind::consolidation::maybe_run_nightly_consolidation_at(
            root, agent_id, now,
        );
        return (None, false);
    }

    let dir = root.join(agent_id);
    let mem_file = dir.join("memory.txt");
    let existing = fs::read_to_string(&mem_file).unwrap_or_default();
    let budget =
        clamp_memory_budget(agent.memory_budget).min(crate::agent_mind::types::PROMPT_MEMORY_DISPLAY_BUDGET);

    let clean_tid = thread_id.map(str::trim).filter(|s| !s.is_empty());
    let source_ref = clean_tid
        .map(|t| format!("thread:{t}"))
        .unwrap_or_else(|| "thread:unknown".to_string());
    let linked_thread_id = clean_tid.map(str::to_string);
    let clean_ws = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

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

            if memory_contains_similar_line(&combined, &cand.note) { continue; }
            let filtered_note = crate::agent_mind::readd_guard::filter_readded_text_at(root, agent_id, &cand.note).unwrap_or_default();
            if filtered_note.is_empty() { continue; }
            let mut next_combined = combined.clone();
            if !next_combined.is_empty() && !next_combined.ends_with('\n') { next_combined.push('\n'); }
            next_combined.push_str(&filtered_note);
            next_combined.push('\n');
            if next_combined.chars().count() <= budget && next_combined.len() <= MEMORY_BYTE_LIMIT {
                combined = next_combined;
                memory_changed = true;
            }
        }

        if memory_changed {
            let scan = kite_ctx::scan_and_sanitize_memory_text(&combined);
            if !scan.blocked {
                let _ = fs::create_dir_all(&dir);
                let _ = fs::write(&mem_file, scan.sanitized_text.as_bytes());
                let _ = fs::write(
                    crate::agent_mind::home::memory_markdown_path(root, agent_id),
                    scan.sanitized_text.as_bytes(),
                );
            }
        }
        if memory_changed || learning_changed {
            let _ = sync_agent_instructions(root, agent_id);
            crate::remote::schedule_context_mirror_sync_debounced();
        }
        let _ = crate::agent_mind::consolidation::maybe_run_nightly_consolidation_at(
            root, agent_id, now,
        );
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

    let _ = crate::agent_mind::consolidation::maybe_run_nightly_consolidation_at(
        root, agent_id, now,
    );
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

/// Render a compact (`<= 150` tokens), volatile-free `## Repository Environment Facts` section
/// for `CompiledAgentEnvelope.stable_prefix`, returning empty when no `injectable()` facts exist.
pub(crate) fn render_repo_env_facts_section_with_store(
    store: &kite_ctx::store::ContextStore,
    workspace_roots: &[PathBuf],
) -> String {
    if workspace_roots.is_empty() {
        return String::new();
    }
    let mut seen_repos = HashSet::new();
    let mut seen_fact_ids = HashSet::new();
    let mut all_facts = Vec::new();

    for ws_root in workspace_roots {
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(ws_root);
        if !seen_repos.insert(repo_key.clone()) {
            continue;
        }
        let Ok(cfg) = kite_ctx::economy_config::EconomyConfigStore::new(store.clone())
            .resolve(Some(&repo_key), None)
        else {
            continue;
        };
        if !cfg.enabled || cfg.env_facts == kite_ctx::economy_config::EnvFactsMode::Off {
            continue;
        }
        for host in kite_ctx::trace::AgentHost::ALL {
            if let Ok(facts) = kite_ctx::env_facts::load_facts(store, &repo_key, host.as_str()) {
                for f in facts {
                    if seen_fact_ids.insert(f.fact_id.clone()) {
                        all_facts.push(f);
                    }
                }
            }
        }
    }

    let rendered = kite_ctx::env_facts::select_and_render_facts(
        &all_facts,
        kite_ctx::env_facts::MAX_FACTS,
        kite_ctx::env_facts::MAX_TOKENS,
    );
    if rendered.is_empty() {
        return String::new();
    }
    let mut block = String::from("## Repository Environment Facts\n\n");
    for item in &rendered {
        block.push_str(&format!("- {}\n", item.claim));
    }
    block.push('\n');
    if !kite_ctx::scan_volatile_tokens(&block).is_empty() {
        return String::new();
    }
    block
}

fn clip_prompt_section_chars(mut text: String, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if text.chars().count() <= max_chars {
        return text;
    }
    let keep = max_chars.saturating_sub(4);
    text = text.chars().take(keep).collect();
    if !text.ends_with('\n') {
        text.push_str("...\n");
    }
    text
}

pub(crate) fn render_brief_protocol_section(agent_id: &str) -> String {
    if crate::agents::is_argos_primary_agent_id(agent_id) {
        "## Argos Single-Voice Brief Protocol\n\n\
        - You are the single proactive voice to the builder across chat, voice, and companion bar.\n\
        - Consolidate per-agent completions, ready-to-review mandate branches, batched `Needs You` decisions, pending items, and spend into concise morning/evening briefs.\n\
        - Respect notification tiers (`silent` = ledger only, `digest` = brief, `now` = push) and return `HEARTBEAT_OK` silently when nothing actionable changed.\n\n"
            .to_string()
    } else {
        "## Single-Voice Brief Routing\n\n\
        - Argos is the single proactive voice to the builder. Route completions, proposals, and `Needs You` escalations to Argos/work items for batching rather than emitting unprompted status chatter.\n\n"
            .to_string()
    }
}

fn resolve_runtime_db_path_for_mind_root(root: &Path) -> Option<PathBuf> {
    if root.file_name().and_then(|n| n.to_str()) == Some("agents") {
        if let Some(candidate) = root.parent().map(|p| p.join("kite.sqlite")) {
            if candidate.is_file() {
                return Some(candidate);
            }
        }
    }
    if crate::persist::stores_initialized() {
        let p = crate::persist::db_path();
        if p.is_file() {
            return Some(p);
        }
    }
    None
}

pub(crate) fn render_mandates_section_at(
    root: &Path,
    max_entries: usize,
    max_chars: usize,
) -> String {
    if max_entries == 0 || max_chars == 0 {
        return String::new();
    }
    let records = if let Some(db_path) = resolve_runtime_db_path_for_mind_root(root) {
        match rusqlite::Connection::open(&db_path) {
            Ok(conn) => {
                if crate::mandates::ensure_mandates_schema(&conn).is_err() {
                    return String::new();
                }
                crate::mandates::list_mandates_with_conn(&conn, None).unwrap_or_default()
            }
            Err(_) => return String::new(),
        }
    } else if crate::persist::stores_initialized() {
        crate::mandates::list_mandates_store(None).unwrap_or_default()
    } else {
        return String::new();
    };

    let active: Vec<_> = records
        .into_iter()
        .filter(|m| {
            matches!(
                m.status,
                crate::mandates::MandateStatus::Active
                    | crate::mandates::MandateStatus::Proposed
                    | crate::mandates::MandateStatus::Ready
                    | crate::mandates::MandateStatus::PausedBudget
            )
        })
        .take(max_entries)
        .collect();
    if active.is_empty() {
        return String::new();
    }

    let mut out = String::from("## Active Mandates & Work Lanes\n\n");
    for m in active {
        let branch_part = m
            .worktree_branch
            .as_deref()
            .map(str::trim)
            .filter(|b| !b.is_empty())
            .map(|b| format!(", branch: `{b}`"))
            .unwrap_or_default();
        let scope_clip = clip_single_line(&m.scope, 100);
        out.push_str(&format!(
            "- [{}] **{}** (`{}`{}, spend: {}/{} tok | ${:.2}/${:.2}) — {}\n",
            m.status.as_str(),
            clip_single_line(&m.title, 80),
            m.lane.as_str(),
            branch_part,
            m.spent_tokens,
            m.budget_tokens,
            m.spent_usd,
            m.budget_usd,
            scope_clip,
        ));
    }
    out.push('\n');
    clip_prompt_section_chars(out, max_chars)
}

pub(crate) fn render_reminders_section_at(
    root: &Path,
    max_entries: usize,
    max_chars: usize,
) -> String {
    if max_entries == 0 || max_chars == 0 {
        return String::new();
    }
    let Some(db_path) = resolve_runtime_db_path_for_mind_root(root) else {
        return String::new();
    };
    let reminders = crate::background_tasks::list_reminders_at(&db_path, None, None)
        .unwrap_or_default();
    let active: Vec<_> = reminders
        .into_iter()
        .filter(|r| r.status == "pending" || r.status == "triggered")
        .take(max_entries)
        .collect();
    if active.is_empty() {
        return String::new();
    }

    let mut out = String::from("## Reactive Reminders\n\n");
    for r in active {
        let msg = r
            .message
            .as_deref()
            .map(|m| clip_single_line(m, 90))
            .filter(|m| !m.is_empty())
            .map(|m| format!(" — {m}"))
            .unwrap_or_default();
        let cond = r
            .condition_label
            .as_deref()
            .map(|c| clip_single_line(c, 50))
            .filter(|c| !c.is_empty())
            .map(|c| format!(" ({c})"))
            .unwrap_or_default();
        out.push_str(&format!(
            "- [{}/{}, tier: {}] **{}**{}{}\n",
            r.status,
            r.kind,
            r.tier,
            clip_single_line(&r.title, 80),
            cond,
            msg,
        ));
    }
    out.push('\n');
    clip_prompt_section_chars(out, max_chars)
}

#[cfg(test)]
mod env_facts_tests {
    use super::*;
    use std::collections::BTreeMap;

    #[test]
    fn repo_env_facts_section_stays_compact_and_volatile_free() {
        let tmp = std::env::temp_dir().join(format!(
            "kite-mem-ef-test-{}-{}",
            std::process::id(),
            kite_ctx::now_unix_secs()
        ));
        let ws = tmp.join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let store = kite_ctx::store::ContextStore::open_in_memory().unwrap();
        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(&ws);

        // Empty store -> empty block (zero prompt bloat)
        assert!(render_repo_env_facts_section_with_store(&store, &[ws.clone()]).is_empty());

        let mut lc = kite_ctx::env_facts::FactLifecycle::new(false, false);
        for i in 0..3 {
            lc.update(true, &format!("s-{i}"), "none", 10 + i, false);
        }
        for _ in 0..4 {
            lc.record_firing(true);
        }
        let rec = kite_ctx::env_facts::EnvFactRecord {
            repo_key: repo_key.clone(),
            host: "antigravity".to_string(),
            fact_id: "fr-uv".to_string(),
            layer: "envfacts".to_string(),
            family: kite_ctx::env_facts::FactFamily::FormRepair,
            lifecycle: lc,
            params: kite_ctx::env_facts::FactParams::FormRepair {
                intent: kite_ctx::env_facts::CommandIntent::RunTests,
                bare_tool: "pytest".to_string(),
                forms: BTreeMap::from([(
                    "uv run pytest".to_string(),
                    kite_ctx::env_facts::FormStats {
                        form: "uv run pytest".to_string(),
                        worked: 3,
                        failed: 0,
                        has_cd: false,
                        cd_dir: None,
                        env_root: Some("uv".to_string()),
                    },
                )]),
            },
            detector_json: None,
            updated_at: 100,
        };
        kite_ctx::env_facts::upsert_fact(&store, &rec).unwrap();

        let block = render_repo_env_facts_section_with_store(&store, &[ws]);
        assert!(block.starts_with("## Repository Environment Facts"));
        assert!(block.contains("uv run pytest"));
        assert!(kite_ctx::estimate_tokens(&block) <= kite_ctx::env_facts::MAX_TOKENS + 16);
        assert!(kite_ctx::scan_volatile_tokens(&block).is_empty());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn shared_project_memory_section_merges_personal_filters_volatile_and_flags_conflicts() {
        let tmp = std::env::temp_dir().join(format!(
            "kite-mem-unified-test-{}-{}",
            std::process::id(),
            kite_ctx::now_unix_secs()
        ));
        let ws = tmp.join("repo");
        std::fs::create_dir_all(&ws).unwrap();
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let project_key = kite_ctx::derive_project_key(&ws);
        let pm = engine.project_memory();

        let obs_a = pm
            .save_observation(kite_ctx::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".into(),
                obs_type: "decision".into(),
                topic_key: Some("architecture/layers".into()),
                title: "Strict three-layer memory boundary".into(),
                content: "Separate env facts, unified project/personal memory, and agent mind.".into(),
                source_kind: "manual".into(),
                source_ref: "docs/memory.md".into(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap()
            .observation;

        let obs_b = pm
            .save_observation(kite_ctx::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".into(),
                obs_type: "decision".into(),
                topic_key: Some("architecture/volatile-entry".into()),
                title: "Volatile timestamp entry 2026-12-15T10:20:30Z".into(),
                content: "Timestamped note 2026-12-15T10:20:30Z must stay out of stable prefix.".into(),
                source_kind: "manual".into(),
                source_ref: "docs/volatile.md".into(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap()
            .observation;

        pm.save_observation(kite_ctx::SaveObservationInput {
            project_key: "another-repo".into(),
            scope: "personal".into(),
            obs_type: "preference".into(),
            topic_key: Some("prefs/rust-tests".into()),
            title: "Run targeted crate tests first".into(),
            content: "Prefer targeted crate verification over workspace sweeps.".into(),
            source_kind: "manual".into(),
            source_ref: "user".into(),
            source_agent: None,
            session_id: None,
            pinned: true,
            status: None,
        })
        .unwrap();

        pm.add_relation(
            obs_a.id,
            obs_b.id,
            "conflicts_with",
            "Contradictory layer guidance",
            "test",
            0.9,
            "proposed",
        )
        .unwrap();

        let (section, count) = render_shared_project_memory_section_and_count_with_engine(
            &engine,
            &[ws],
            SHARED_PROJECT_MEMORY_MAX_CHARS,
        );
        assert!(count >= 2);
        assert!(section.starts_with("## Shared Project Memory\n\n"));
        assert!(section.chars().count() <= SHARED_PROJECT_MEMORY_MAX_CHARS);
        assert!(section.contains("Strict three-layer memory boundary"));
        assert!(section.contains("[personal]"));
        assert!(section.contains("Run targeted crate tests first"));
        assert!(!section.contains("2026-12-15T10:20:30Z"));
        assert!(section.contains("list_conflicts"));
        assert!(kite_ctx::scan_volatile_tokens(&section).is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}

#[cfg(test)]
mod autonomy_mind_tests {
    use super::*;
    use crate::agent_mind::pending_writes::{
        list_auto_applied_writes_at, list_pending_writes_at, stage_pending_write_at,
        undo_auto_applied_write_at, NewPendingMindWrite,
    };
    use crate::agents::{load_agent_autonomy_config, save_agent_autonomy_config};
    use crate::persist::{agents, AgentProfile};
    use uuid::Uuid;

    fn temp_dir(label: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("kite-mind-{label}-{}", Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn push_test_agent(id: &str, engine: &str, default_mode: Option<&str>) {
        let mut list = agents().lock().unwrap();
        list.push(AgentProfile {
            id: id.to_string(),
            name: "Autonomy Mind Tester".to_string(),
            engine: engine.to_string(),
            purpose: "Test".to_string(),
            brief: "Test".to_string(),
            avatar: None,
            created_at_unix_ms: 1,
            pinned: false,
            order: 99,
            memory_budget: None,
            reflection_mode: None,
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: default_mode.map(str::to_string),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: None,
            default_node_id: None,
        });
    }

    #[test]
    fn low_risk_memory_write_auto_applies_under_full_access_with_undo_and_stages_under_read_only() {
        let root = std::env::temp_dir().join(format!("kite-mind-autonomy-{}", Uuid::new_v4()));
        let full_aid = Uuid::new_v4().to_string();
        let ro_aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&full_aid)).unwrap();
        fs::create_dir_all(root.join(&ro_aid)).unwrap();

        push_test_agent(&full_aid, "antigravity", Some("fullAccess"));
        push_test_agent(&ro_aid, "antigravity", Some("readOnly"));

        let mut cfg_full = load_agent_autonomy_config(&full_aid);
        cfg_full.memory_write_approval = Some(true);
        save_agent_autonomy_config(&full_aid, &cfg_full).unwrap();

        let mut cfg_ro = load_agent_autonomy_config(&ro_aid);
        cfg_ro.memory_write_approval = Some(true);
        save_agent_autonomy_config(&ro_aid, &cfg_ro).unwrap();

        // Seed existing memory on fullAccess agent so undo restores non-empty content cleanly.
        let initial_rev = {
            let seeded = write_agent_memory_at_with_budget(
                &root,
                &full_aid,
                "memory",
                "Initial convention line.",
                "structured",
                None,
                None,
            )
            .unwrap();
            seeded["memoryRevision"].as_str().map(str::to_string)
        };

        // 1. Under fullAccess, low-risk memory write auto-applies even with memory_write_approval=true,
        //    writes zero pending review items, and records an undoable audit entry.
        let outcome_full = write_agent_memory_from_agent_at(
            &root,
            &full_aid,
            "memory",
            "Always run vitest before commit.",
            initial_rev.as_deref(),
        )
        .unwrap();
        match outcome_full {
            AgentMemoryWriteOutcome::Committed(val) => {
                let text = val["memory"].as_str().unwrap_or("");
                assert!(text.contains("Initial convention line."));
                assert!(text.contains("Always run vitest before commit."));
            }
            AgentMemoryWriteOutcome::Staged(_) => {
                panic!("low-risk memory write must auto-apply under fullAccess");
            }
        }
        assert!(
            list_pending_writes_at(&root, &full_aid, Some("pending"))
                .unwrap()
                .is_empty()
        );
        let audit = list_auto_applied_writes_at(&root, &full_aid).unwrap();
        assert_eq!(audit.len(), 1);
        assert_eq!(audit[0].target_kind, "memory");
        assert_eq!(audit[0].previous_content, "Initial convention line.");
        assert!(audit[0].undone_at_unix_ms.is_none());

        // Undo restores the exact previous content cleanly and marks the audit record undone.
        let undone = undo_auto_applied_write_at(&root, &full_aid, &audit[0].id).unwrap();
        assert!(undone.undone_at_unix_ms.is_some());
        let after_undo = load_agent_mind_at(&root, &full_aid).unwrap();
        assert_eq!(
            after_undo["memory"].as_str(),
            Some("Initial convention line.")
        );

        // 2. Under readOnly, memory_write_approval=true still stages in pending-writes with reason.
        let outcome_ro = write_agent_memory_from_agent_at(
            &root,
            &ro_aid,
            "memory",
            "Read-only staged note.",
            None,
        )
        .unwrap();
        match outcome_ro {
            AgentMemoryWriteOutcome::Staged(pending) => {
                let reason = pending.reason.as_deref().unwrap_or("");
                assert!(
                    reason.contains("memoryWriteApproval") && reason.contains("readOnly"),
                    "expected resolution reason in pending write, got: {reason}"
                );
            }
            AgentMemoryWriteOutcome::Committed(_) => {
                panic!("memory write must stay staged under readOnly with memory_write_approval=true");
            }
        }
        assert_eq!(
            load_agent_mind_at(&root, &ro_aid).unwrap()["memory"].as_str(),
            Some("")
        );

        // 3. SOUL and skill edits always stay gated in pending review even under fullAccess.
        for kind in ["soul", "skill"] {
            let res = crate::autonomy::resolve_effective_autonomy(
                &crate::autonomy::AutonomyContext {
                    provider: Some("antigravity"),
                    agent_default_mode: Some("fullAccess"),
                    ..Default::default()
                },
                &crate::autonomy::AutonomyAction::MindWrite {
                    target_kind: kind.to_string(),
                    memory_write_approval: false,
                    sanitized_clean: true,
                },
            );
            assert_eq!(res.outcome, crate::autonomy::AutonomyOutcome::Ask);
            assert_eq!(
                res.deciding_layer,
                crate::autonomy::AutonomyDecisionLayer::MindWriteReview
            );
        }
        let staged_soul = stage_pending_write_at(
            &root,
            &full_aid,
            NewPendingMindWrite {
                target_kind: "soul".to_string(),
                target_id: "SOUL.md".to_string(),
                action: "replace".to_string(),
                summary: "Update SOUL".to_string(),
                diff_preview: "+ New soul".to_string(),
                proposed_content: "# Soul\n\nUpdated".to_string(),
                origin: "agent".to_string(),
                reason: Some("soul review".to_string()),
            },
        )
        .unwrap();
        assert_eq!(staged_soul.status, "pending");

        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != full_aid && a.id != ro_aid);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn prompt_autonomy_section_matches_resolver_across_full_access_and_fx_clamp() {
        let full_aid = Uuid::new_v4().to_string();
        let fx_aid = Uuid::new_v4().to_string();
        push_test_agent(&full_aid, "antigravity", Some("fullAccess"));
        push_test_agent(&fx_aid, "fx", Some("fullAccess"));

        let mut cfg_full = load_agent_autonomy_config(&full_aid);
        cfg_full
            .tool_policies
            .insert("browser".to_string(), "ask".to_string());
        save_agent_autonomy_config(&full_aid, &cfg_full).unwrap();

        let mut cfg_fx = load_agent_autonomy_config(&fx_aid);
        cfg_fx
            .tool_policies
            .insert("browser".to_string(), "ask".to_string());
        save_agent_autonomy_config(&fx_aid, &cfg_fx).unwrap();

        let full_section = render_autonomy_macro_policy_section(&full_aid);
        assert!(full_section.contains("- **Effective Mode**: `fullAccess`"));
        assert!(!full_section.contains("Ask-Policy Tool Families"));

        let fx_section = render_autonomy_macro_policy_section(&fx_aid);
        assert!(fx_section.contains("- **Effective Mode**: `supervised`"));
        assert!(fx_section.contains("Provider Clamp Notice"));
        assert!(fx_section.contains("- **Ask-Policy Tool Families**:"));
        assert!(fx_section.contains("browser"));

        agents()
            .lock()
            .unwrap()
            .retain(|a| a.id != full_aid && a.id != fx_aid);
    }

    #[test]
    fn estop_blocks_auto_applied_mind_write_even_under_full_access() {
        let tmp = std::env::temp_dir().join(format!("kite-mind-estop-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let aid = Uuid::new_v4().to_string();
        push_test_agent(&aid, "antigravity", Some("fullAccess"));

        crate::estop::activate_estop_inner(Some("unit test".to_string()), Some("test".to_string()));
        let res = write_agent_memory_from_agent_at(&tmp, &aid, "memory", "Should fail under ESTOP", None);
        crate::estop::resume_estop_inner();

        let err = match res {
            Err(err) => err,
            Ok(_) => panic!("ESTOP must block agent mind writes even under fullAccess"),
        };
        assert!(
            err.code.contains("estop") || err.message.to_ascii_lowercase().contains("estop"),
            "expected ESTOP error, got: {:?} {}",
            err.code,
            err.message
        );

        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn compile_snapshot_envelope_injects_and_dedups_argos_primary_context_and_remote_activity() {
        let tmp = std::env::temp_dir().join(format!("kite-argos-mirror-{}", Uuid::new_v4()));
        let agents_root = tmp.join("agents");
        let home = tmp.join("home");
        fs::create_dir_all(&agents_root).unwrap();
        fs::create_dir_all(&home).unwrap();

        let argos_id = crate::persist::ARGOS_PRIMARY_AGENT_ID;
        let other_id = Uuid::new_v4().to_string();

        // When mirror and inbox files are absent, nothing extra is injected.
        let baseline_argos = compile_snapshot_envelope_with_options_at(
            &agents_root,
            argos_id,
            "Orchestrator",
            "Local Argos memory",
            "Local user profile",
            &[],
            &[],
            &[],
            &home,
            Some(1),
            false,
        );
        assert!(!baseline_argos.volatile_suffix.contains("<primary_host_context>"));
        assert!(!baseline_argos.volatile_suffix.contains("## Recent Remote Node Activity"));
        assert!(!baseline_argos
            .footprint
            .sections
            .iter()
            .any(|s| s.id == "primary-host-context" || s.id == "remote-node-activity"));

        let mirror_json = serde_json::json!({
            "schemaVersion": 1,
            "exportedAtUnixMs": 1734160000000_i64,
            "sourceHostName": "desktop-primary",
            "sourceOs": "windows",
            "checksum": "test-checksum-argos",
            "sharedUserMd": "User prefers concise Rust answers.",
            "argosMemoryMd": "Primary Argos tracks active ODDs.",
            "argosLearned": [],
            "projectMemoryDigest": [],
            "activeWorkstreams": [
                {
                    "title": "Context Mirror Rollout",
                    "workspaceName": "kite",
                    "gitRemote": "https://github.com/org/kite.git",
                    "branch": "feat/linux-port-and-remote-nodes",
                    "status": "idle",
                    "updatedAtUnixMs": 1734160000000_i64,
                    "lastSummary": "Implemented S1-S4 mirror pipeline."
                }
            ],
            "repoStates": [
                {
                    "workspaceName": "kite",
                    "gitRemote": "https://github.com/org/kite.git",
                    "branch": "feat/linux-port-and-remote-nodes",
                    "headShaShort": "320fb6d",
                    "aheadCount": 0,
                    "behindCount": 0,
                    "dirtyFileCount": 2,
                    "capturedAtUnixMs": 1734160000000_i64
                }
            ]
        });
        fs::write(
            tmp.join("primary-context-mirror.json"),
            serde_json::to_string_pretty(&mirror_json).unwrap(),
        )
        .unwrap();

        let inbox_json = serde_json::json!([
            {
                "threadId": "remote-t1",
                "workspaceName": "kite",
                "branch": "feat/linux-port-and-remote-nodes",
                "title": "Linux build verification",
                "summary": "Verified cargo check and remote RPC tests on Ubuntu node.",
                "finishedAtUnixMs": 1734160005000_i64
            }
        ]);
        fs::write(
            tmp.join("remote-context-inbox.json"),
            serde_json::to_string_pretty(&inbox_json).unwrap(),
        )
        .unwrap();

        // Argos receives both primary-host-context (<= 4,500 chars) and remote-node-activity (<= 1,200 chars).
        let argos_env = compile_snapshot_envelope_with_options_at(
            &agents_root,
            argos_id,
            "Orchestrator",
            "Local Argos memory",
            "Local user profile",
            &[],
            &[],
            &[],
            &home,
            Some(1),
            false,
        );
        let primary_section = argos_env
            .footprint
            .sections
            .iter()
            .find(|s| s.id == "primary-host-context")
            .expect("Argos should include primary-host-context section");
        assert_eq!(primary_section.layer, "volatile");
        assert!(primary_section.chars <= 4_500);
        assert!(argos_env.volatile_suffix.contains("<primary_host_context>"));

        let activity_section = argos_env
            .footprint
            .sections
            .iter()
            .find(|s| s.id == "remote-node-activity")
            .expect("Argos should include remote-node-activity section");
        assert_eq!(activity_section.layer, "volatile");
        assert!(activity_section.chars <= 1_200);
        assert!(argos_env
            .volatile_suffix
            .contains("## Recent Remote Node Activity"));

        // Dedup: if <primary_host_context> is already present in memory/user, do not duplicate it.
        let dedup_env = compile_snapshot_envelope_with_options_at(
            &agents_root,
            argos_id,
            "Orchestrator",
            "<primary_host_context>already-injected</primary_host_context>",
            "Local user profile",
            &[],
            &[],
            &[],
            &home,
            Some(1),
            false,
        );
        assert!(!dedup_env
            .footprint
            .sections
            .iter()
            .any(|s| s.id == "primary-host-context"));
        assert_eq!(
            dedup_env
                .into_joined_document()
                .matches("<primary_host_context>")
                .count(),
            1
        );

        // Non-Argos agents never receive Argos mirror or remote activity sections.
        let non_argos_env = compile_snapshot_envelope_with_options_at(
            &agents_root,
            &other_id,
            "Specialist",
            "Specialist memory",
            "Local user profile",
            &[],
            &[],
            &[],
            &home,
            Some(1),
            false,
        );
        assert!(!non_argos_env.volatile_suffix.contains("<primary_host_context>"));
        assert!(!non_argos_env
            .volatile_suffix
            .contains("## Recent Remote Node Activity"));
        assert!(!non_argos_env
            .footprint
            .sections
            .iter()
            .any(|s| s.id == "primary-host-context" || s.id == "remote-node-activity"));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn render_autonomy_macro_policy_section_shows_all_registered_workspaces_for_argos_and_none_for_specialist() {
        crate::persist::initial_state();
        let suffix = uuid::Uuid::new_v4().simple().to_string();
        let ws1_id = format!("ws-mem-1-{suffix}");
        let ws2_id = format!("ws-mem-2-{suffix}");
        let ws1_dir = std::env::temp_dir().join(format!("kite-mem-ws1-{suffix}"));
        let ws2_dir = std::env::temp_dir().join(format!("kite-mem-ws2-{suffix}"));
        fs::create_dir_all(&ws1_dir).unwrap();
        fs::create_dir_all(&ws2_dir).unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            for (id, name, dir) in [
                (&ws1_id, "Mem Repo 1", &ws1_dir),
                (&ws2_id, "Mem Repo 2", &ws2_dir),
            ] {
                wss.push(crate::persist::Workspace {
                    id: id.clone(),
                    display_name: name.to_string(),
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
                crate::persist::paths()
                    .lock()
                    .unwrap()
                    .insert(id.clone(), ws_path_str(dir));
            }
        }

        let _ = crate::persist::list_agents_snapshot();
        let orig_places = crate::persist::agents()
            .lock()
            .unwrap()
            .iter()
            .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            .map(|a| a.place_display_names.clone())
            .unwrap_or_default();

        {
            let mut list = crate::persist::agents().lock().unwrap();
            if let Some(argos) = list
                .iter_mut()
                .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            {
                argos.place_display_names.clear();
            }
        }

        let argos_section =
            render_autonomy_macro_policy_section(crate::persist::ARGOS_PRIMARY_AGENT_ID);
        assert!(
            argos_section.contains("Authorized Places**: All registered workspaces ("),
            "expected Argos to render All registered workspaces (<N>), got:\n{argos_section}"
        );
        assert!(!argos_section.contains("Authorized Places**: (none configured)"));

        // Explicit places override on Argos
        {
            let mut list = crate::persist::agents().lock().unwrap();
            if let Some(argos) = list
                .iter_mut()
                .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            {
                argos.place_display_names = vec!["Mem Repo 1".to_string()];
            }
        }
        let argos_explicit =
            render_autonomy_macro_policy_section(crate::persist::ARGOS_PRIMARY_AGENT_ID);
        assert!(argos_explicit.contains("Authorized Places**: Mem Repo 1"));

        // Specialist with empty places still renders (none configured)
        let spec = crate::agents::create_agent(Some(serde_json::json!({
            "name": "Memory Policy Specialist",
            "engine": "claude-code",
            "brief": "Scoped",
            "placeDisplayNames": []
        })));
        let spec_id = spec["id"].as_str().unwrap().to_string();
        let spec_section = render_autonomy_macro_policy_section(&spec_id);
        assert!(spec_section.contains("Authorized Places**: (none configured)"));

        // Cleanup
        {
            let mut list = crate::persist::agents().lock().unwrap();
            if let Some(argos) = list
                .iter_mut()
                .find(|a| a.id == crate::persist::ARGOS_PRIMARY_AGENT_ID)
            {
                argos.place_display_names = orig_places;
            }
            list.retain(|a| a.id != spec_id);
        }
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws1_id && w.id != ws2_id);
        {
            let mut p = crate::persist::paths().lock().unwrap();
            p.remove(&ws1_id);
            p.remove(&ws2_id);
        }
        let _ = fs::remove_dir_all(&ws1_dir);
        let _ = fs::remove_dir_all(&ws2_dir);
        let _ = fs::remove_dir_all(crate::agent_mind::agents_root().join(&spec_id));
    }

    fn ws_path_str(dir: &Path) -> String {
        dir.to_string_lossy().to_string()
    }

    #[test]
    fn proactive_initiative_contract_enforces_silence_and_two_layer_suggestion_schema() {
        assert!(render_proactive_initiative_contract("on_demand", "supervised").is_empty());

        for (posture, mode) in [
            ("proactive", "supervised"),
            ("autonomous", "fullAccess"),
        ] {
            let contract = render_proactive_initiative_contract(posture, mode);
            assert!(contract.contains("## Proactive Initiative Contract"));
            assert!(contract.contains("HEARTBEAT_OK"));
            assert!(contract.contains("Silence is the default"));
            assert!(contract.contains("nitpick suggestions"));
            assert!(contract.contains("\"summary\""));
            assert!(contract.contains("\"technicalDetails\""));
            assert!(contract.contains("\"ask\""));
            assert!(contract.contains("\"impact\": \"high | medium\""));
            assert!(contract.contains("\"link\""));
            assert!(!contract.contains("\"why\": \"Concrete evidence observed\""));
        }
    }

    #[test]
    fn compile_envelope_injects_builder_calibration_into_stable_prefix_and_footprint() {
        let tmp = temp_dir("cal-envelope");
        let aid = uuid::Uuid::new_v4().to_string();
        fs::create_dir_all(tmp.join(&aid)).unwrap();

        crate::agent_mind::calibration::save_global_calibration_at(
            &tmp,
            "- Prefer macro consolidated waves over micro tweaks.",
        )
        .unwrap();
        crate::agent_mind::calibration::save_agent_calibration_at(
            &tmp,
            &aid,
            "- Keep suggestion cards outcome-first.",
        )
        .unwrap();

        let env = compile_agent_envelope(&tmp, &aid);
        assert!(env.stable_prefix.contains("## Builder Taste & Calibration"));
        assert!(env
            .stable_prefix
            .contains("Prefer macro consolidated waves over micro tweaks."));
        assert!(env
            .stable_prefix
            .contains("Keep suggestion cards outcome-first."));
        assert!(env.footprint.calibration_chars > 0);
        assert!(env
            .footprint
            .sections
            .iter()
            .any(|s| s.id == "builder-calibration" && s.layer == "stable" && s.chars > 0));

        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn post_turn_auto_reflection_clamps_memory_budget_to_display_cap_and_runs_nightly_consolidation()
    {
        let tmp = temp_dir("reflect-cap-consolidation");
        let aid = uuid::Uuid::new_v4().to_string();
        fs::create_dir_all(tmp.join(&aid)).unwrap();

        let prev_agents = crate::persist::agents().lock().unwrap().clone();
        crate::persist::agents().lock().unwrap().push(crate::persist::AgentProfile {
            id: aid.clone(),
            name: "Reflection Cap Test".to_string(),
            engine: "antigravity".to_string(),
            purpose: "Test".to_string(),
            brief: "Test".to_string(),
            avatar: None,
            created_at_unix_ms: 1,
            pinned: false,
            order: 99,
            memory_budget: Some(4000),
            reflection_mode: Some("auto".to_string()),
            allow_agent_scheduling: None,
            allow_agent_messaging: None,
            default_mode: Some("fullAccess".to_string()),
            default_plan: None,
            default_model: None,
            default_provider_options: vec![],
            place_display_names: vec![],
            disabled_plugin_ids: vec![],
            proactive_posture: Some("on_demand".to_string()),
            default_node_id: None,
        });

        // Seed MEMORY.md near PROMPT_MEMORY_DISPLAY_BUDGET (2200 chars) so auto-reflection cannot overshoot it.
        let mut seed = String::new();
        for i in 0..38 {
            seed.push_str(&format!("- Operational fact #{i:02}: always keep CI green.\n"));
        }
        assert!(seed.chars().count() > 1900 && seed.chars().count() < 2200);
        fs::write(tmp.join(&aid).join("memory.txt"), &seed).unwrap();
        fs::write(
            crate::agent_mind::home::memory_markdown_path(&tmp, &aid),
            &seed,
        )
        .unwrap();

        let _ = apply_post_turn_reflection_detailed_at(
            &tmp,
            &aid,
            Some("th-cap"),
            None,
            "Always remember: never bypass the sanitizer before committing any branch.",
            "Understood, I will always run the sanitizer first.",
        );

        let after_mem = fs::read_to_string(tmp.join(&aid).join("memory.txt")).unwrap();
        assert!(
            after_mem.chars().count() <= crate::agent_mind::types::PROMPT_MEMORY_DISPLAY_BUDGET,
            "auto-reflection memory exceeded display budget: {} chars",
            after_mem.chars().count()
        );
        assert!(
            crate::agent_mind::consolidation::consolidation_state_path(&tmp, &aid)
                .unwrap()
                .is_file(),
            "nightly consolidation state should be created lazily after post-turn reflection"
        );

        *crate::persist::agents().lock().unwrap() = prev_agents;
        let _ = fs::remove_dir_all(&tmp);
    }
}

