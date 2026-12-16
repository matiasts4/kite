//! Agent recipe snapshotting for session start.
//!
//! A snapshot copies the agent record and the agent mind files before a process
//! starts. The session never reads the agent again, so editing the agent later
//! cannot rewrite a session that already started.

use std::collections::BTreeMap;
use std::fs;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::agent_mind::memory::{read_agent_recipe_at, write_recipe_instructions, AgentRecipeFiles};
use crate::chat::session::RecipeSnapshot;
use crate::persist::AgentProfile;

/// Structured per-section fingerprint for an agent's mind, skills, and policies.
///
/// Used both to compute [`RecipeSnapshot::revision`] and to detect warm-session
/// deltas without re-sending full instruction envelopes when nothing changed.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct AgentMindFingerprint {
    pub(crate) revision: String,
    pub(crate) soul_hash: String,
    pub(crate) soul_summary: String,
    pub(crate) guardrails_hash: String,
    pub(crate) guardrails_lines: Vec<String>,
    pub(crate) memory_hash: String,
    pub(crate) memory_topics: Vec<String>,
    pub(crate) memory_preview: String,
    pub(crate) skills_hash: String,
    pub(crate) skills_list: Vec<String>,
    pub(crate) policy_hash: String,
    pub(crate) policy_summary: String,
    #[serde(default)]
    pub project_memory_hash: String,
    #[serde(default)]
    pub project_memory_summary: String,
}

/// Copies the current recipe of a known agent. A loose chat has no agent, so it
/// never calls this and starts from the inherited CLI configuration instead.
///
/// The mind files are read once, here. The returned snapshot is the only source
/// a session may use after this point.
pub fn snapshot_for_agent(agent_id: &str) -> Option<RecipeSnapshot> {
    let root = crate::agent_mind::agents_root();
    let agents = crate::persist::agents().lock().ok()?.clone();
    snapshot_from_profiles(&root, &agents, agent_id)
}

/// Computes the current [`AgentMindFingerprint`] for `agent_id` at the canonical
/// agents root, reusing `profile` when already loaded.
#[allow(dead_code)]
pub(crate) fn fingerprint_for_agent(
    agent_id: &str,
    profile: Option<&AgentProfile>,
) -> Option<AgentMindFingerprint> {
    fingerprint_for_agent_in_workspace(agent_id, profile, None)
}

/// Computes the current [`AgentMindFingerprint`] for `agent_id`, including shared Project
/// Memory for `cwd_opt` (or the agent's primary authorized workspace root) when `kite-ctx` is enabled.
pub(crate) fn fingerprint_for_agent_in_workspace(
    agent_id: &str,
    profile: Option<&AgentProfile>,
    cwd_opt: Option<&Path>,
) -> Option<AgentMindFingerprint> {
    let root = crate::agent_mind::agents_root();
    let owned_profile;
    let agent = match profile {
        Some(p) => p,
        None => {
            let agents = crate::persist::list_agents_snapshot();
            owned_profile = agents.into_iter().find(|a| a.id == agent_id)?;
            &owned_profile
        }
    };
    let role = effective_role(agent);
    let files = read_agent_recipe_at(&root, agent_id);
    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let tool_policies = crate::agents::load_agent_autonomy_config(agent_id).tool_policies;
    let kite_ctx_disabled = crate::agent_mind::memory::is_kite_ctx_disabled(Some(agent));
    let pm_engine = if !kite_ctx_disabled {
        crate::context_monitor::shared_context_engine().ok()
    } else {
        None
    };
    let resolved_cwd = cwd_opt
        .filter(|p| p.is_dir())
        .map(Path::to_path_buf)
        .or_else(|| {
            crate::agent_mind::memory::resolve_agent_workspace_roots(Some(agent), agent_id)
                .into_iter()
                .next()
        });
    let pm_ctx = pm_engine
        .as_deref()
        .zip(resolved_cwd.as_deref())
        .map(|(engine, cwd)| (engine, cwd, kite_ctx_disabled));
    Some(compute_agent_mind_fingerprint_with_project_memory_at(
        &root,
        agent_id,
        role,
        &files,
        &linked_skill_refs,
        &tool_policies,
        agent.proactive_posture.as_deref(),
        pm_ctx,
    ))
}

fn effective_role(agent: &AgentProfile) -> &str {
    if !agent.brief.trim().is_empty() {
        agent.brief.trim()
    } else {
        agent.purpose.trim()
    }
}

/// The record lookup is a parameter so a snapshot can be built and tested
/// without global state.
pub(crate) fn snapshot_from_profiles(
    root: &Path,
    agents: &[AgentProfile],
    agent_id: &str,
) -> Option<RecipeSnapshot> {
    let linked_skill_refs = crate::persist::get_agent_linked_skill_refs(agent_id);
    let tool_policies = crate::agents::load_agent_autonomy_config(agent_id).tool_policies;
    snapshot_from_profiles_with_policy(
        root,
        agents,
        agent_id,
        &linked_skill_refs,
        &tool_policies,
    )
}

pub(crate) fn snapshot_from_profiles_with_policy(
    root: &Path,
    agents: &[AgentProfile],
    agent_id: &str,
    linked_skill_refs: &[String],
    tool_policies: &BTreeMap<String, String>,
) -> Option<RecipeSnapshot> {
    let agent = agents.iter().find(|agent| agent.id == agent_id)?;
    let role = effective_role(agent);
    let files = read_agent_recipe_at(root, agent_id);
    let fingerprint = compute_agent_mind_fingerprint_at(
        root,
        agent_id,
        role,
        &files,
        linked_skill_refs,
        tool_policies,
        agent.proactive_posture.as_deref(),
    );
    Some(RecipeSnapshot {
        agent_id: agent_id.to_string(),
        revision: fingerprint.revision,
        role: role.to_string(),
        memory: files.memory,
        user: files.user,
        skills: files.skills,
    })
}

/// Writes the recipe into the workspace the session will run in. The working
/// directory is not changed: the session is started in this directory, and the
/// document is already there when it starts.
///
/// The body and file names come from the existing instruction sync. Skill ids
/// are written because the snapshot carries the identity of each skill, not the
/// file that lived in the agent home at apply time.
pub fn apply_recipe(cwd: &Path, snapshot: &RecipeSnapshot) -> io::Result<()> {
    write_recipe_instructions(
        cwd,
        &snapshot.agent_id,
        &snapshot.role,
        &snapshot.memory,
        &snapshot.user,
        &snapshot.skills,
    )
}

/// Compiles the full agent instruction document for non-destructive injection.
pub fn compile_instructions_for_snapshot(snapshot: &RecipeSnapshot) -> String {
    snapshot.compile_instructions()
}

pub(crate) fn render_shared_project_memory_block_with_engine(
    engine: &kite_ctx::ContextEngine,
    cwd: &Path,
    max_chars: usize,
) -> Option<String> {
    if max_chars == 0 {
        return None;
    }
    let project_key = kite_ctx::derive_project_key(cwd);
    let pm = engine.project_memory();
    let pending_conflicts = pm
        .list_pending_judgments(Some(&project_key), 20)
        .map(|items| items.len())
        .unwrap_or(0);
    let digest = pm
        .get_unified_context_digest(&project_key, true, max_chars)
        .ok()?;
    let mut body = kite_ctx::sanitize_memory_fence_tags(digest.markdown.trim());
    if (digest.entry_count == 0 || body.is_empty()) && pending_conflicts == 0 {
        return None;
    }

    let attention_note = match (pending_conflicts, digest.needs_review_count) {
        (0, 0) => None,
        (conflicts, 0) => Some(format!(
            "- Attention: {conflicts} unresolved memory conflict(s) awaiting judgment — inspect via `kite_memory(target=\"project\", action=\"list_conflicts\")` or `kite_memory(target=\"project\", action=\"search_project\")`."
        )),
        (0, overdue) => Some(format!(
            "- Attention: {overdue} overdue memory review(s) — verify via `kite_memory(target=\"project\", action=\"search_project\")`."
        )),
        (conflicts, overdue) => Some(format!(
            "- Attention: {conflicts} unresolved memory conflict(s) and {overdue} overdue review(s) — inspect via `kite_memory(target=\"project\", action=\"list_conflicts\")` or `kite_memory(target=\"project\", action=\"search_project\")`."
        )),
    };

    if let Some(note) = attention_note {
        let note_chars = note.chars().count();
        if !body.is_empty() && body.chars().count() + 1 + note_chars > max_chars {
            let body_budget = max_chars.saturating_sub(note_chars + 1);
            if body_budget > 0 {
                if let Ok(trimmed_digest) =
                    pm.get_unified_context_digest(&project_key, true, body_budget)
                {
                    body = kite_ctx::sanitize_memory_fence_tags(trimmed_digest.markdown.trim());
                } else {
                    body.clear();
                }
            } else {
                body.clear();
            }
        }
        if body.is_empty() {
            body = note;
        } else {
            body.push('\n');
            body.push_str(&note);
        }
    }

    Some(format!(
        "## Shared Project Memory ({})\n\n{}",
        digest.project_key, body
    ))
}

/// Renders a bounded Layer-1 Unified Project & Personal Memory digest block for main workspace threads.
pub fn render_shared_project_memory_block(cwd: &Path, max_chars: usize) -> Option<String> {
    let engine = crate::context_monitor::shared_context_engine().ok()?;
    render_shared_project_memory_block_with_engine(&engine, cwd, max_chars)
}

pub(crate) fn project_memory_digest_fingerprint_with_engine(
    engine: &kite_ctx::ContextEngine,
    cwd: &Path,
) -> String {
    match render_shared_project_memory_block_with_engine(engine, cwd, 1000) {
        Some(block) => sha256_hex_bytes(block.as_bytes()),
        None => String::new(),
    }
}

pub(crate) fn project_memory_digest_and_summary_with_engine(
    engine: &kite_ctx::ContextEngine,
    cwd: &Path,
) -> (String, String) {
    let Some(block) = render_shared_project_memory_block_with_engine(engine, cwd, 1000) else {
        return (String::new(), String::new());
    };
    let hash = sha256_hex_bytes(block.as_bytes());
    let body = block
        .split_once("\n\n")
        .map(|(_, rest)| rest)
        .unwrap_or(&block);
    let summary = concise_preview(body, 220);
    (hash, summary)
}

fn sha256_hex_bytes(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    digest.iter().map(|byte| format!("{byte:02x}")).collect()
}

fn append_len_str(buf: &mut String, part: &str) {
    buf.push_str(&part.len().to_string());
    buf.push(':');
    buf.push_str(part);
    buf.push('\n');
}

fn read_optional_bytes(path: &Path) -> Option<Vec<u8>> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.file_type().is_file() {
        return None;
    }
    fs::read(path).ok()
}

fn concise_preview(raw: &str, max_chars: usize) -> String {
    let mut joined = String::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if !joined.is_empty() {
            joined.push_str(" | ");
        }
        joined.push_str(trimmed);
        if joined.chars().count() >= max_chars {
            break;
        }
    }
    let count = joined.chars().count();
    if count > max_chars {
        let mut clipped: String = joined.chars().take(max_chars.saturating_sub(1)).collect();
        clipped.push('…');
        clipped
    } else {
        joined
    }
}

pub(crate) fn compute_agent_mind_fingerprint_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    files: &AgentRecipeFiles,
    linked_skill_refs: &[String],
    tool_policies: &BTreeMap<String, String>,
    proactive_posture: Option<&str>,
) -> AgentMindFingerprint {
    compute_agent_mind_fingerprint_with_project_memory_at(
        root,
        agent_id,
        role,
        files,
        linked_skill_refs,
        tool_policies,
        proactive_posture,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn compute_agent_mind_fingerprint_with_project_memory_at(
    root: &Path,
    agent_id: &str,
    role: &str,
    files: &AgentRecipeFiles,
    linked_skill_refs: &[String],
    tool_policies: &BTreeMap<String, String>,
    proactive_posture: Option<&str>,
    project_memory_ctx: Option<(&kite_ctx::ContextEngine, &Path, bool)>,
) -> AgentMindFingerprint {
    let dir = root.join(agent_id);

    // 1. Soul (`role` + `SOUL.md`)
    let soul_bytes = read_optional_bytes(&dir.join("SOUL.md"));
    let soul_text = soul_bytes
        .as_deref()
        .map(|b| String::from_utf8_lossy(b).into_owned())
        .unwrap_or_default();
    let mut soul_canon = String::from("soul-v1\n");
    append_len_str(&mut soul_canon, role);
    append_len_str(
        &mut soul_canon,
        soul_bytes
            .as_deref()
            .map(sha256_hex_bytes)
            .as_deref()
            .unwrap_or(""),
    );
    let soul_hash = sha256_hex_bytes(soul_canon.as_bytes());
    let soul_summary = if !soul_text.trim().is_empty() {
        concise_preview(&soul_text, 220)
    } else {
        concise_preview(role, 220)
    };

    // 2. Guardrails (active `learned.json` entries)
    let mut active_learnings = crate::agent_mind::learning::list_agent_learnings_at(root, agent_id)
        .map(|(entries, _)| entries)
        .unwrap_or_default();
    active_learnings.retain(|entry| entry.status == "active");
    active_learnings.sort_by(|a, b| {
        (!a.pinned)
            .cmp(&(!b.pinned))
            .then_with(|| a.category.cmp(&b.category))
            .then_with(|| a.text.cmp(&b.text))
            .then_with(|| a.id.cmp(&b.id))
    });
    let mut guard_canon = String::from("guardrails-v1\n");
    guard_canon.push_str(&active_learnings.len().to_string());
    guard_canon.push('\n');
    let mut guardrails_lines = Vec::new();
    for entry in &active_learnings {
        append_len_str(&mut guard_canon, &entry.id);
        append_len_str(&mut guard_canon, &entry.category);
        append_len_str(&mut guard_canon, &entry.text);
        append_len_str(&mut guard_canon, &entry.summary);
        append_len_str(&mut guard_canon, if entry.pinned { "1" } else { "0" });
        append_len_str(&mut guard_canon, &entry.source_ref);
        if guardrails_lines.len() < 12 {
            guardrails_lines.push(format!(
                "[{}] {}",
                entry.category,
                concise_preview(&entry.text, 120)
            ));
        }
    }
    let guardrails_hash = sha256_hex_bytes(guard_canon.as_bytes());

    // 3. Memory (`memory.txt`, `user.txt`, `MEMORY.md`, `memory/*.md` topic index)
    let memory_md_bytes = read_optional_bytes(&dir.join("MEMORY.md"));
    let memory_md_text = memory_md_bytes
        .as_deref()
        .map(|b| String::from_utf8_lossy(b).into_owned())
        .unwrap_or_default();
    let topics = crate::agent_mind::home::list_agent_memory_topics_at(root, agent_id)
        .unwrap_or_default();
    let mut mem_canon = String::from("memory-v1\n");
    append_len_str(&mut mem_canon, &files.memory);
    append_len_str(&mut mem_canon, &files.user);
    append_len_str(
        &mut mem_canon,
        memory_md_bytes
            .as_deref()
            .map(sha256_hex_bytes)
            .as_deref()
            .unwrap_or(""),
    );
    mem_canon.push_str(&topics.len().to_string());
    mem_canon.push('\n');
    let mut memory_topics = Vec::with_capacity(topics.len());
    for topic in &topics {
        append_len_str(&mut mem_canon, &topic.slug);
        append_len_str(&mut mem_canon, &topic.title);
        append_len_str(&mut mem_canon, &topic.byte_size.to_string());
        append_len_str(&mut mem_canon, &topic.revision);
        memory_topics.push(format!("memory/{}.md", topic.slug));
    }
    let memory_hash = sha256_hex_bytes(mem_canon.as_bytes());
    let memory_preview = if !memory_md_text.trim().is_empty() {
        concise_preview(&memory_md_text, 160)
    } else {
        concise_preview(&files.memory, 160)
    };

    // 4. Skills (home `skills/*.md` + `linked_skill_refs`)
    let mut skills_canon = String::from("skills-v1\n");
    skills_canon.push_str(&files.skills.len().to_string());
    skills_canon.push('\n');
    let mut skills_list = Vec::new();
    for skill in &files.skills {
        append_len_str(&mut skills_canon, skill);
        let skill_bytes_hash = read_optional_bytes(&dir.join("skills").join(format!("{skill}.md")))
            .as_deref()
            .map(sha256_hex_bytes)
            .unwrap_or_default();
        append_len_str(&mut skills_canon, &skill_bytes_hash);
        skills_list.push(skill.clone());
    }
    let clean_linked: Vec<String> = linked_skill_refs
        .iter()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect();
    skills_canon.push_str(&clean_linked.len().to_string());
    skills_canon.push('\n');
    for linked in &clean_linked {
        append_len_str(&mut skills_canon, linked);
        if !skills_list.iter().any(|existing| existing == linked) {
            skills_list.push(linked.clone());
        }
    }
    let skills_hash = sha256_hex_bytes(skills_canon.as_bytes());

    // 5. Tool policies & proactive posture
    let posture = proactive_posture.map(str::trim).unwrap_or("");
    let mut policy_canon = String::from("policy-v1\n");
    append_len_str(&mut policy_canon, posture);
    policy_canon.push_str(&tool_policies.len().to_string());
    policy_canon.push('\n');
    let mut policy_parts = Vec::new();
    if !posture.is_empty() {
        policy_parts.push(format!("posture={posture}"));
    }
    for (family, decision) in tool_policies {
        append_len_str(&mut policy_canon, family);
        append_len_str(&mut policy_canon, decision);
        policy_parts.push(format!("{family}={decision}"));
    }
    let policy_hash = sha256_hex_bytes(policy_canon.as_bytes());
    let policy_summary = policy_parts.join(", ");

    // 6. Shared Project Memory digest (honoring kite-ctx disable toggle)
    let (project_memory_hash, project_memory_summary) = match project_memory_ctx {
        Some((engine, cwd, false)) => project_memory_digest_and_summary_with_engine(engine, cwd),
        _ => (String::new(), String::new()),
    };

    // Combined deterministic recipe revision.
    let mut rev_canon = String::from("recipe-v2\n");
    for part in [
        agent_id,
        &soul_hash,
        &guardrails_hash,
        &memory_hash,
        &skills_hash,
        &policy_hash,
        &project_memory_hash,
    ] {
        append_len_str(&mut rev_canon, part);
    }
    let revision = sha256_hex_bytes(rev_canon.as_bytes());

    AgentMindFingerprint {
        revision,
        soul_hash,
        soul_summary,
        guardrails_hash,
        guardrails_lines,
        memory_hash,
        memory_topics,
        memory_preview,
        skills_hash,
        skills_list,
        policy_hash,
        policy_summary,
        project_memory_hash,
        project_memory_summary,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    const AGENT_ID: &str = "c3333333-3333-4333-8333-333333333333";

    /// A scratch directory outside the worktree. Dropping it removes the tree.
    struct TempDir(PathBuf);

    impl TempDir {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos();
            let path = std::env::temp_dir().join(format!(
                "kite-recipe-{label}-{}-{nanos}",
                std::process::id()
            ));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn profile(role: &str) -> AgentProfile {
        let mut record = crate::persist::seed_agents().remove(0);
        record.id = AGENT_ID.to_string();
        record.brief = role.to_string();
        record.purpose = role.to_string();
        record
    }

    fn write_agent_files(root: &Path, memory: &str, user: &str, skills: &[&str]) {
        let home = root.join(AGENT_ID);
        fs::create_dir_all(home.join("skills")).unwrap();
        fs::write(home.join("memory.txt"), memory).unwrap();
        fs::write(home.join("user.txt"), user).unwrap();
        for skill in skills {
            fs::write(
                home.join("skills").join(format!("{skill}.md")),
                format!("---\nname: {skill}\ndescription: when {skill} applies\n---\nbody of {skill}\n"),
            )
            .unwrap();
        }
    }

    fn snapshot(root: &Path, role: &str) -> RecipeSnapshot {
        snapshot_from_profiles(root, &[profile(role)], AGENT_ID).expect("known agent")
    }

    #[test]
    fn identical_content_keeps_one_revision() {
        let root = TempDir::new("stable");
        write_agent_files(root.path(), "remember the release date", "prefers short replies", &["root-cause"]);

        let first = snapshot(root.path(), "Ship the local note.");
        let second = snapshot(root.path(), "Ship the local note.");

        assert_eq!(first, second);
        assert_eq!(first.revision, second.revision);
        assert_eq!(first.agent_id, AGENT_ID);
        assert_eq!(first.role, "Ship the local note.");
        assert_eq!(first.memory, "remember the release date");
        assert_eq!(first.user, "prefers short replies");
        assert_eq!(first.skills, vec!["root-cause".to_string()]);
    }

    #[test]
    fn edited_agent_changes_the_revision_and_keeps_the_taken_snapshot() {
        let root = TempDir::new("edited");
        write_agent_files(root.path(), "old memory", "old user", &["root-cause"]);

        let first = snapshot(root.path(), "Original role.");
        write_agent_files(root.path(), "new memory", "old user", &["root-cause", "keep-a-memory"]);
        let second = snapshot(root.path(), "Original role.");

        assert_ne!(first.revision, second.revision);
        assert_eq!(first.memory, "old memory");
        assert_eq!(first.skills, vec!["root-cause".to_string()]);
        assert_eq!(second.memory, "new memory");
        assert_eq!(
            second.skills,
            vec!["keep-a-memory".to_string(), "root-cause".to_string()]
        );

        let role_edited = snapshot(root.path(), "Edited role.");
        assert_ne!(second.revision, role_edited.revision);
        assert_eq!(second.memory, role_edited.memory);

        let workspace = TempDir::new("edited-workspace");
        apply_recipe(workspace.path(), &first).unwrap();
        let applied = fs::read_to_string(workspace.path().join("AGENTS.md")).unwrap();
        assert!(applied.contains("old memory"));
        assert!(!applied.contains("new memory"));
        assert!(applied.contains("root-cause"));
        assert!(!applied.contains("keep-a-memory"));
    }

    #[test]
    fn a_workspace_receives_agents_md_and_claude_md() {
        let root = TempDir::new("workspace-agent");
        write_agent_files(root.path(), "remember the release date", "prefers short replies", &["root-cause"]);
        let recipe = snapshot(root.path(), "Ship the local note.");

        let workspace = TempDir::new("workspace");
        fs::write(workspace.path().join("README.md"), "project readme").unwrap();
        let before = std::env::current_dir().unwrap();

        apply_recipe(workspace.path(), &recipe).unwrap();

        let agents = fs::read_to_string(workspace.path().join("AGENTS.md")).unwrap();
        let claude = fs::read_to_string(workspace.path().join("CLAUDE.md")).unwrap();
        let expected_skills = [crate::agent_mind::memory::InstructionSkill {
            id: "root-cause",
            name: None,
            description: "",
            body: None,
            context_mode: None,
            always_inline: false,
            locked: false,
            uses: 0,
        }];
        let expected = crate::agent_mind::memory::instruction_document(
            &crate::agent_mind::memory::InstructionSource {
                agent_id: AGENT_ID,
                title: crate::agent_mind::memory::WORKSPACE_RECIPE_TITLE,
                engine: None,
                role: &recipe.role,
                memory: &recipe.memory,
                user: &recipe.user,
                skills: &expected_skills,
            },
        );
        assert_eq!(agents, claude);
        assert_eq!(agents, expected);
        for required_section in [
            "# Agent Instructions",
            &format!("Agent ID: `{AGENT_ID}`"),
            "## Role & Charter",
            "## Proposal & Builder Language",
            "## Autonomy & Macro-Approval Policy",
            "- **Proactive Posture**:",
            "<memory-context>",
            "MEMORY (Agent Notes)",
            "USER (Builder Profile)",
            "## Available Skills (Progressive Disclosure)",
        ] {
            assert!(
                agents.contains(required_section),
                "missing section '{required_section}' in workspace AGENTS.md"
            );
        }
        assert!(
            !agents.contains("## Proactive Initiative Contract"),
            "on_demand baseline recipe must omit proactive initiative contract"
        );
        assert_eq!(
            fs::read_to_string(workspace.path().join("README.md")).unwrap(),
            "project readme"
        );
        assert!(!workspace.path().join("memory.txt").exists());
        assert_eq!(std::env::current_dir().unwrap(), before);

        apply_recipe(workspace.path(), &recipe).unwrap();
        assert_eq!(
            fs::read_to_string(workspace.path().join("AGENTS.md")).unwrap(),
            agents
        );
    }

    #[test]
    fn an_unknown_agent_has_no_snapshot() {
        let root = TempDir::new("unknown");

        assert_eq!(snapshot_from_profiles(root.path(), &[], AGENT_ID), None);
        assert_eq!(
            snapshot_from_profiles(root.path(), &[profile("role")], "not-an-agent"),
            None
        );
    }

    #[test]
    fn apply_recipe_never_overwrites_existing_instructions() {
        let root = TempDir::new("apply-protect-existing");
        write_agent_files(root.path(), "agent memory", "agent user", &["root-cause"]);
        let recipe = snapshot(root.path(), "Agent role.");

        let workspace = TempDir::new("existing-ws");
        fs::write(workspace.path().join("AGENTS.md"), "# Custom Repo File").unwrap();
        fs::write(workspace.path().join("CLAUDE.md"), "# Custom Claude File").unwrap();

        apply_recipe(workspace.path(), &recipe).unwrap();

        assert_eq!(
            fs::read_to_string(workspace.path().join("AGENTS.md")).unwrap(),
            "# Custom Repo File"
        );
        assert_eq!(
            fs::read_to_string(workspace.path().join("CLAUDE.md")).unwrap(),
            "# Custom Claude File"
        );
    }

    #[test]
    fn apply_recipe_never_creates_files_in_git_repository() {
        let root = TempDir::new("apply-protect-git");
        write_agent_files(root.path(), "agent memory", "agent user", &["root-cause"]);
        let recipe = snapshot(root.path(), "Agent role.");

        let repo = TempDir::new("git-repo");
        fs::create_dir_all(repo.path().join(".git")).unwrap();

        apply_recipe(repo.path(), &recipe).unwrap();

        assert!(!repo.path().join("AGENTS.md").exists());
        assert!(!repo.path().join("CLAUDE.md").exists());
    }

    #[test]
    fn compile_instructions_for_snapshot_preserves_snapshot_values() {
        let root = TempDir::new("compile-snapshot-test");
        write_agent_files(root.path(), "old memory", "old user", &["root-cause"]);
        let recipe = snapshot(root.path(), "Frozen Role.");

        // Mutate files on disk
        fs::write(root.path().join(AGENT_ID).join("memory.txt"), "new disk memory").unwrap();
        fs::write(root.path().join(AGENT_ID).join("user.txt"), "new disk user").unwrap();

        let compiled = recipe.compile_instructions_at(root.path());
        assert!(compiled.contains("Frozen Role."));
        assert!(compiled.contains("old memory"));
        assert!(compiled.contains("old user"));
        assert!(!compiled.contains("new disk memory"));
        assert!(!compiled.contains("new disk user"));
        assert!(compiled.contains("- **root-cause** (`root-cause`)") || compiled.contains("- `root-cause`"));
    }

    #[test]
    fn recipe_revision_invalidates_on_soul_learned_topics_linked_skills_and_tool_policies() {
        let root = TempDir::new("mind-invalidation");
        write_agent_files(root.path(), "core memory", "user prefs", &["root-cause"]);
        let home = root.path().join(AGENT_ID);
        fs::write(home.join("SOUL.md"), "# Soul\nBe concise and thorough.").unwrap();

        let profiles = vec![profile("Ship carefully.")];
        let base_linked = vec!["global:review".to_string()];
        let mut base_policies = BTreeMap::new();
        base_policies.insert("shell".to_string(), "ask".to_string());

        let snap_base = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();

        // Identical inputs yield identical revision.
        let snap_repeat = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();
        assert_eq!(snap_base.revision, snap_repeat.revision);

        // 1. SOUL.md change invalidates revision.
        fs::write(home.join("SOUL.md"), "# Soul\nPrefer test-first fixes.").unwrap();
        let snap_soul = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();
        assert_ne!(snap_base.revision, snap_soul.revision);

        // 2. Pending learned.json entry does NOT invalidate revision, while active entry DOES.
        crate::agent_mind::learning::record_learning_entry_at(
            root.path(),
            AGENT_ID,
            crate::agent_mind::learning::NewLearningInput {
                text: "Pending suggestion".to_string(),
                summary: Some("Pending suggestion".to_string()),
                category: "convention".to_string(),
                source_kind: "prompt".to_string(),
                source_ref: "turn:1".to_string(),
                workspace_id: None,
                linked_thread_id: None,
                status: "pending_review".to_string(),
                confidence: "medium".to_string(),
                pinned: false,
            },
            1_700_000_000_100,
        )
        .unwrap();
        let snap_pending = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();
        assert_eq!(snap_soul.revision, snap_pending.revision);

        crate::agent_mind::learning::record_learning_entry_at(
            root.path(),
            AGENT_ID,
            crate::agent_mind::learning::NewLearningInput {
                text: "Always keep IPC helpers synchronized.".to_string(),
                summary: Some("Keep IPC helpers synchronized.".to_string()),
                category: "constraint".to_string(),
                source_kind: "manual".to_string(),
                source_ref: "user".to_string(),
                workspace_id: None,
                linked_thread_id: None,
                status: "active".to_string(),
                confidence: "high".to_string(),
                pinned: true,
            },
            1_700_000_000_200,
        )
        .unwrap();
        let snap_active_learning = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();
        assert_ne!(snap_soul.revision, snap_active_learning.revision);

        // 3. memory/*.md topic addition & edit invalidate revision.
        fs::create_dir_all(home.join("memory")).unwrap();
        fs::write(
            home.join("memory").join("architecture.md"),
            "# Architecture\nUse clean seams.\n",
        )
        .unwrap();
        let snap_topic = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &base_linked,
            &base_policies,
        )
        .unwrap();
        assert_ne!(snap_active_learning.revision, snap_topic.revision);

        // 4. linked_skill_refs change invalidates revision.
        let updated_linked = vec!["global:review".to_string(), "workspace:qa-gate".to_string()];
        let snap_linked = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &updated_linked,
            &base_policies,
        )
        .unwrap();
        assert_ne!(snap_topic.revision, snap_linked.revision);

        // 5. tool_policies change invalidates revision.
        let mut updated_policies = base_policies.clone();
        updated_policies.insert("shell".to_string(), "allow".to_string());
        let snap_policy = snapshot_from_profiles_with_policy(
            root.path(),
            &profiles,
            AGENT_ID,
            &updated_linked,
            &updated_policies,
        )
        .unwrap();
        assert_ne!(snap_linked.revision, snap_policy.revision);
    }

    #[test]
    fn shared_project_memory_block_formats_bounded_digest_and_fingerprint() {
        let dir = TempDir::new("shared-pm-block");
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let project_key = kite_ctx::derive_project_key(dir.path());
        assert!(render_shared_project_memory_block_with_engine(&engine, dir.path(), 1000).is_none());

        engine
            .project_memory()
            .save_observation(kite_ctx::SaveObservationInput {
                project_key,
                scope: "project".into(),
                obs_type: "decision".into(),
                topic_key: Some("architecture/roadmap-engine".into()),
                title: "Two-layer memory separation".into(),
                content: "Keep shared ODD and project lessons in kite-ctx Project Memory.".into(),
                source_kind: "manual".into(),
                source_ref: "odd/ROADMAP.md".into(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap();

        let block = render_shared_project_memory_block_with_engine(&engine, dir.path(), 1000)
            .expect("expected non-empty project memory digest");
        assert!(block.contains("## Shared Project Memory"));
        assert!(block.contains("Two-layer memory separation"));
        assert!(!project_memory_digest_fingerprint_with_engine(&engine, dir.path()).is_empty());
    }

    #[test]
    fn shared_project_memory_block_merges_personal_preferences_and_flags_pending_conflicts() {
        let dir = TempDir::new("shared-pm-unified");
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();
        let project_key = kite_ctx::derive_project_key(dir.path());
        let pm = engine.project_memory();

        let obs_a = pm
            .save_observation(kite_ctx::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".into(),
                obs_type: "decision".into(),
                topic_key: Some("architecture/storage".into()),
                title: "Use SQLite WAL mode".into(),
                content: "Persist unified memory in SQLite WAL mode.".into(),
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
                topic_key: Some("architecture/storage-alt".into()),
                title: "Alternative storage draft".into(),
                content: "Draft note proposing a different storage layout.".into(),
                source_kind: "manual".into(),
                source_ref: "docs/draft.md".into(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: None,
            })
            .unwrap()
            .observation;

        pm.save_observation(kite_ctx::SaveObservationInput {
            project_key: "other-workspace".into(),
            scope: "personal".into(),
            obs_type: "preference".into(),
            topic_key: Some("prefs/concise-diffs".into()),
            title: "Prefer concise diff summaries".into(),
            content: "Always lead with file paths and test outcomes.".into(),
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
            "Divergent storage layout",
            "unit-test",
            0.85,
            "proposed",
        )
        .unwrap();

        let block = render_shared_project_memory_block_with_engine(&engine, dir.path(), 1200)
            .expect("expected unified project + personal digest");
        assert!(block.contains("## Shared Project Memory"));
        assert!(block.contains("Use SQLite WAL mode"));
        assert!(block.contains("[personal]"));
        assert!(block.contains("Prefer concise diff summaries"));
        assert!(block.contains("unresolved memory conflict"));
        assert!(block.contains("list_conflicts"));
        assert!(block.contains("search_project"));
    }

    #[test]
    fn compute_agent_mind_fingerprint_tracks_project_memory_delta_and_honors_disabled_ctx() {
        let root = TempDir::new("pm-fp-mind");
        let ws = TempDir::new("pm-fp-ws");
        write_agent_files(root.path(), "core memory", "user prefs", &["root-cause"]);
        let files = read_agent_recipe_at(root.path(), AGENT_ID);
        let policies = BTreeMap::new();
        let engine = kite_ctx::ContextEngine::open_in_memory().unwrap();

        let fp_empty = compute_agent_mind_fingerprint_with_project_memory_at(
            root.path(),
            AGENT_ID,
            "Product Owner",
            &files,
            &[],
            &policies,
            Some("proactive"),
            Some((&engine, ws.path(), false)),
        );
        assert!(fp_empty.project_memory_hash.is_empty());
        assert!(fp_empty.project_memory_summary.is_empty());

        let project_key = kite_ctx::derive_project_key(ws.path());
        engine
            .project_memory()
            .save_observation(kite_ctx::SaveObservationInput {
                project_key,
                scope: "project".into(),
                obs_type: "decision".into(),
                topic_key: Some("architecture/wip-limit".into()),
                title: "WIP limit is 2 modules".into(),
                content: "Never open a third active module without swapping focus.".into(),
                source_kind: "manual".into(),
                source_ref: "odd/ROADMAP.md".into(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap();

        let fp_with_pm = compute_agent_mind_fingerprint_with_project_memory_at(
            root.path(),
            AGENT_ID,
            "Product Owner",
            &files,
            &[],
            &policies,
            Some("proactive"),
            Some((&engine, ws.path(), false)),
        );
        assert!(!fp_with_pm.project_memory_hash.is_empty());
        assert!(fp_with_pm
            .project_memory_summary
            .contains("WIP limit is 2 modules"));
        assert_ne!(fp_empty.revision, fp_with_pm.revision);

        // When kite-ctx is disabled, Project Memory hash/summary stay empty and revision matches empty baseline
        let fp_disabled = compute_agent_mind_fingerprint_with_project_memory_at(
            root.path(),
            AGENT_ID,
            "Product Owner",
            &files,
            &[],
            &policies,
            Some("proactive"),
            Some((&engine, ws.path(), true)),
        );
        assert!(fp_disabled.project_memory_hash.is_empty());
        assert!(fp_disabled.project_memory_summary.is_empty());
        assert_eq!(fp_disabled.revision, fp_empty.revision);
    }
}
