//! Nightly memory & shared user-model consolidation with always-loaded size cap enforcement
//! and searchable topic-file archival (Agents v5 S6).

use crate::agent_mind::home::{
    memory_markdown_path, read_agent_memory_topic_at, shared_user_markdown_path,
    sync_memory_files_at, sync_shared_user_files_at, write_agent_memory_topic_at, MAX_TOPIC_BYTES,
};
use crate::agent_mind::memory::{
    jaccard_similarity, load_memory_meta_map, memory_entry_key, memory_path,
    strip_routine_boilerplate, sync_agent_instructions,
};
use crate::agent_mind::types::{AgentMindError, PROMPT_MEMORY_DISPLAY_BUDGET, USER_CHAR_BUDGET};
use crate::agent_mind::utils::{ensure_agent_id, prepare_file, read_regular};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// Minimum interval between automatic nightly consolidation passes (24 hours).
pub const NIGHTLY_CONSOLIDATION_INTERVAL_MS: i64 = 24 * 60 * 60 * 1000;
const CONSOLIDATION_DEDUP_JACCARD: f64 = 0.80;

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidationState {
    #[serde(default)]
    pub last_consolidated_at_unix_ms: i64,
    #[serde(default)]
    pub total_runs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryConsolidationReport {
    pub agent_id: String,
    pub deduped_memory_entries: usize,
    pub deduped_user_entries: usize,
    pub stripped_boilerplate_lines: usize,
    pub archived_memory_entries: usize,
    pub archived_user_entries: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub archive_topic_slug: Option<String>,
    pub memory_chars_before: usize,
    pub memory_chars_after: usize,
    pub user_chars_before: usize,
    pub user_chars_after: usize,
    pub consolidated_at_unix_ms: i64,
}

pub fn consolidation_state_path(root: &Path, agent_id: &str) -> Result<PathBuf, AgentMindError> {
    ensure_agent_id(agent_id)?;
    Ok(root.join(agent_id).join("consolidation-state.json"))
}

pub fn load_consolidation_state_at(root: &Path, agent_id: &str) -> ConsolidationState {
    let Ok(path) = consolidation_state_path(root, agent_id) else {
        return ConsolidationState::default();
    };
    match read_regular(&path) {
        Ok(Some(bytes)) => serde_json::from_slice(&bytes).unwrap_or_default(),
        _ => ConsolidationState::default(),
    }
}

fn save_consolidation_state_at(
    root: &Path,
    agent_id: &str,
    state: &ConsolidationState,
) -> Result<(), AgentMindError> {
    let path = consolidation_state_path(root, agent_id)?;
    prepare_file(root, &path)?;
    let encoded = serde_json::to_vec_pretty(state).map_err(|_| {
        AgentMindError::new(
            "agent_data_failed",
            "Could not serialize consolidation state.",
        )
    })?;
    fs::write(&path, encoded).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not persist consolidation state.")
    })
}

/// Returns `true` when at least 24 hours have passed since the last consolidation run.
pub fn should_run_nightly_consolidation_at(
    root: &Path,
    agent_id: &str,
    now_unix_ms: i64,
) -> bool {
    let state = load_consolidation_state_at(root, agent_id);
    if state.last_consolidated_at_unix_ms <= 0 {
        return true;
    }
    now_unix_ms.saturating_sub(state.last_consolidated_at_unix_ms)
        >= NIGHTLY_CONSOLIDATION_INTERVAL_MS
}

fn dedupe_lines_preserving_order(
    lines: &[String],
    pinned_keys: &HashSet<String>,
) -> (Vec<String>, usize) {
    let mut kept: Vec<String> = Vec::new();
    let mut deduped = 0usize;

    // Walk in reverse so newer entries win on duplicates, then reverse back.
    for line in lines.iter().rev() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let key = memory_entry_key(trimmed);
        let is_pinned = pinned_keys.contains(&key);
        let duplicate_idx = kept.iter().position(|existing| {
            existing.eq_ignore_ascii_case(trimmed)
                || jaccard_similarity(existing, trimmed) >= CONSOLIDATION_DEDUP_JACCARD
        });
        if let Some(idx) = duplicate_idx {
            if is_pinned && !pinned_keys.contains(&memory_entry_key(&kept[idx])) {
                kept[idx] = trimmed.to_string();
            }
            deduped += 1;
        } else {
            kept.push(trimmed.to_string());
        }
    }
    kept.reverse();
    (kept, deduped)
}

fn enforce_cap_with_archival(
    lines: Vec<String>,
    pinned_keys: &HashSet<String>,
    char_cap: usize,
    archive_pointer: Option<&str>,
) -> (String, Vec<String>) {
    let joined = lines.join("\n");
    if joined.chars().count() <= char_cap {
        return (joined, Vec::new());
    }

    let pointer_len = archive_pointer.map(|p| p.chars().count() + 1).unwrap_or(0);
    let effective_cap = char_cap.saturating_sub(pointer_len);

    // Partition into pinned (always prioritized) and regular lines (newest kept first).
    let mut pinned: Vec<String> = Vec::new();
    let mut regular: Vec<String> = Vec::new();
    for line in lines {
        if pinned_keys.contains(&memory_entry_key(&line)) {
            pinned.push(line);
        } else {
            regular.push(line);
        }
    }

    let mut kept_pinned: Vec<String> = Vec::new();
    let mut archived: Vec<String> = Vec::new();
    let mut used = 0usize;

    for line in pinned {
        let add = line.chars().count() + if used > 0 { 1 } else { 0 };
        if used + add <= effective_cap {
            kept_pinned.push(line);
            used += add;
        } else {
            archived.push(line);
        }
    }

    // Keep newest regular lines within remaining cap; archive older overflow.
    let mut kept_regular_rev: Vec<String> = Vec::new();
    let mut regular_overflow_rev: Vec<String> = Vec::new();
    for line in regular.into_iter().rev() {
        let add = line.chars().count() + if used > 0 { 1 } else { 0 };
        if used + add <= effective_cap {
            kept_regular_rev.push(line);
            used += add;
        } else {
            regular_overflow_rev.push(line);
        }
    }
    kept_regular_rev.reverse();
    regular_overflow_rev.reverse();
    archived.extend(regular_overflow_rev);

    let mut final_lines = kept_pinned;
    final_lines.extend(kept_regular_rev);
    if !archived.is_empty() {
        if let Some(ptr) = archive_pointer {
            let candidate = if final_lines.is_empty() {
                ptr.to_string()
            } else {
                format!("{}\n{ptr}", final_lines.join("\n"))
            };
            if candidate.chars().count() <= char_cap {
                return (candidate, archived);
            }
        }
    }

    let mut result = final_lines.join("\n");
    if result.chars().count() > char_cap {
        result = result.chars().take(char_cap).collect();
    }
    (result, archived)
}

fn append_entries_to_archive_topic(
    root: &Path,
    agent_id: &str,
    slug: &str,
    heading: &str,
    entries: &[String],
) -> Result<(), AgentMindError> {
    if entries.is_empty() {
        return Ok(());
    }
    let existing = read_agent_memory_topic_at(root, agent_id, slug)
        .map(|doc| doc.content)
        .unwrap_or_default();
    let mut combined = if existing.trim().is_empty() {
        format!("# {heading}\n\n")
    } else {
        format!("{}\n\n", existing.trim_end())
    };
    for entry in entries {
        combined.push_str("- ");
        combined.push_str(entry.trim());
        combined.push('\n');
    }
    // Keep within MAX_TOPIC_BYTES by trimming oldest overflow if needed.
    if combined.len() > MAX_TOPIC_BYTES {
        let keep_from = combined.len().saturating_sub(MAX_TOPIC_BYTES.saturating_sub(64));
        let slice_start = combined[keep_from..]
            .find('\n')
            .map(|offset| keep_from + offset + 1)
            .unwrap_or(keep_from);
        combined = format!("# {heading}\n\n{}", &combined[slice_start..]);
    }
    let _ = write_agent_memory_topic_at(root, agent_id, slug, &combined, None)?;
    Ok(())
}

/// Executes nightly memory & shared `USER.md` consolidation for `agent_id`:
/// - Strips routine boilerplate lines
/// - Deduplicates near-duplicate entries (Jaccard >= 0.80)
/// - Enforces always-loaded size caps (`memory_char_cap`, `user_char_cap`)
/// - Archives overflow history into searchable `memory/archived-history-YYYY-MM.md` topic files
pub fn consolidate_agent_memory_at(
    root: &Path,
    agent_id: &str,
    memory_char_cap: Option<usize>,
    user_char_cap: Option<usize>,
    now_unix_ms: i64,
) -> Result<MemoryConsolidationReport, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _ = sync_memory_files_at(root, agent_id);
    let _ = sync_shared_user_files_at(root);

    let mem_cap = memory_char_cap
        .filter(|&c| c > 0)
        .unwrap_or(PROMPT_MEMORY_DISPLAY_BUDGET);
    let usr_cap = user_char_cap.filter(|&c| c > 0).unwrap_or(USER_CHAR_BUDGET);

    let date = crate::mandates::utc_date_from_unix_ms(now_unix_ms);
    let ym = date.get(..7).unwrap_or("archive");
    let mem_archive_slug = format!("archived-history-{ym}");
    let usr_archive_slug = format!("archived-user-history-{ym}");

    // 1. Read MEMORY.md / memory.txt
    let mem_path = memory_path(root, agent_id, "memory")?;
    let mem_raw = match read_regular(&mem_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Could not read agent memory.txt.")
    })? {
        Some(bytes) => String::from_utf8_lossy(&bytes).to_string(),
        None => String::new(),
    };
    let memory_chars_before = mem_raw.chars().count();
    let mem_lines_raw: Vec<String> = mem_raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    let mem_clean_text = strip_routine_boilerplate(&mem_raw);
    let mem_clean_lines: Vec<String> = mem_clean_text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !is_noisy_memory_line(l))
        .map(str::to_string)
        .collect();
    let mem_stripped = mem_lines_raw.len().saturating_sub(mem_clean_lines.len());

    let meta_map = load_memory_meta_map(root, agent_id);
    let pinned_keys: HashSet<String> = meta_map
        .into_iter()
        .filter(|(_, m)| m.pinned)
        .map(|(k, _)| k)
        .collect();

    let (mem_deduped, deduped_memory_entries) =
        dedupe_lines_preserving_order(&mem_clean_lines, &pinned_keys);
    let mem_pointer = format!("Archived history: see memory/{mem_archive_slug}.md");
    let (mem_final, archived_mem) =
        enforce_cap_with_archival(mem_deduped, &pinned_keys, mem_cap, Some(&mem_pointer));
    let archived_memory_entries = archived_mem.len();
    let mut archive_topic_slug = None;
    if !archived_mem.is_empty() {
        append_entries_to_archive_topic(
            root,
            agent_id,
            &mem_archive_slug,
            &format!("Archived Memory History ({ym})"),
            &archived_mem,
        )?;
        archive_topic_slug = Some(mem_archive_slug);
    }

    if mem_final != mem_raw {
        prepare_file(root, &mem_path)?;
        fs::write(&mem_path, mem_final.as_bytes()).map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not write consolidated memory.txt.")
        })?;
        let md_path = memory_markdown_path(root, agent_id);
        prepare_file(root, &md_path)?;
        fs::write(&md_path, mem_final.as_bytes()).map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not write consolidated MEMORY.md.")
        })?;
    }

    // 2. Read shared USER.md / user.txt
    let user_txt_path = memory_path(root, agent_id, "user")?;
    let user_md_path = shared_user_markdown_path(root);
    let user_raw = match read_regular(&user_md_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Could not read shared USER.md.")
    })? {
        Some(bytes) => String::from_utf8_lossy(&bytes).to_string(),
        None => match read_regular(&user_txt_path).map_err(|_| {
            AgentMindError::new("agent_data_unreadable", "Could not read shared user.txt.")
        })? {
            Some(bytes) => String::from_utf8_lossy(&bytes).to_string(),
            None => String::new(),
        },
    };
    let user_chars_before = user_raw.chars().count();
    let user_lines_raw: Vec<String> = user_raw
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect();
    let user_clean_text = strip_routine_boilerplate(&user_raw);
    let user_clean_lines: Vec<String> = user_clean_text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !is_noisy_memory_line(l))
        .map(str::to_string)
        .collect();
    let user_stripped = user_lines_raw.len().saturating_sub(user_clean_lines.len());

    let empty_pins = HashSet::new();
    let (user_deduped, deduped_user_entries) =
        dedupe_lines_preserving_order(&user_clean_lines, &empty_pins);
    let (user_final, archived_user) =
        enforce_cap_with_archival(user_deduped, &empty_pins, usr_cap, None);
    let archived_user_entries = archived_user.len();
    if !archived_user.is_empty() {
        append_entries_to_archive_topic(
            root,
            agent_id,
            &usr_archive_slug,
            &format!("Archived User History ({ym})"),
            &archived_user,
        )?;
        if archive_topic_slug.is_none() {
            archive_topic_slug = Some(usr_archive_slug);
        }
    }

    if user_final != user_raw || (!user_final.is_empty() && !user_md_path.exists()) {
        prepare_file(root, &user_txt_path)?;
        fs::write(&user_txt_path, user_final.as_bytes()).map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not write consolidated user.txt.")
        })?;
        prepare_file(root, &user_md_path)?;
        fs::write(&user_md_path, user_final.as_bytes()).map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not write consolidated USER.md.")
        })?;
    }

    let mut state = load_consolidation_state_at(root, agent_id);
    state.last_consolidated_at_unix_ms = now_unix_ms;
    state.total_runs = state.total_runs.saturating_add(1);
    save_consolidation_state_at(root, agent_id, &state)?;

    let _ = sync_agent_instructions(root, agent_id);

    Ok(MemoryConsolidationReport {
        agent_id: agent_id.to_string(),
        deduped_memory_entries,
        deduped_user_entries,
        stripped_boilerplate_lines: mem_stripped + user_stripped,
        archived_memory_entries,
        archived_user_entries,
        archive_topic_slug,
        memory_chars_before,
        memory_chars_after: mem_final.chars().count(),
        user_chars_before,
        user_chars_after: user_final.chars().count(),
        consolidated_at_unix_ms: now_unix_ms,
    })
}

fn is_noisy_memory_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return false;
    }
    let body = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .unwrap_or(trimmed)
        .trim();
    crate::agent_mind::learning::is_prompt_echo_or_injected_context(trimmed)
        || crate::agent_mind::learning::is_prompt_echo_or_injected_context(body)
        || crate::agent_mind::learning::is_ephemeral_conversational_clause(body)
}

/// Runs nightly consolidation if at least 24 hours have passed since the last run,
/// returning `None` when skipped or on non-fatal I/O errors.
pub fn maybe_run_nightly_consolidation_at(
    root: &Path,
    agent_id: &str,
    now_unix_ms: i64,
) -> Option<MemoryConsolidationReport> {
    if !should_run_nightly_consolidation_at(root, agent_id, now_unix_ms) {
        return None;
    }
    consolidate_agent_memory_at(root, agent_id, None, None, now_unix_ms).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn nightly_consolidation_dedupes_strips_boilerplate_enforces_cap_and_archives_to_topic() {
        let root = std::env::temp_dir().join(format!("kite-consolidate-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        let now = 1_765_500_000_000_i64;
        assert!(should_run_nightly_consolidation_at(&root, &aid, now));

        let mut mem_lines = vec![
            "HEARTBEAT_OK".to_string(),
            "Always run scoped cargo tests before committing.".to_string(),
            "Always run scoped cargo tests before committing!".to_string(),
            "Workspace uses Tauri v2 native IPC bridge with Rusqlite persistence.".to_string(),
            "TitleBar stadium mode switcher is a protected brand zone.".to_string(),
            "Remote VPS nodes sync skills over WebSocket RPC v3 gateway.".to_string(),
            "Evolution campaigns run inside isolated git worktrees nightly.".to_string(),
            "Shared project memory indexes ODD specs via kite-ctx engine.".to_string(),
            "Windows child processes must wrap hidden_command to avoid consoles.".to_string(),
            "Unified Triage Inbox groups Ready to Review, Decisions, and Automations.".to_string(),
            "ESTOP emergency stop halts all autonomous routines and remote PTYs.".to_string(),
            "Builder prefers Spanish chat replies and English technical artifacts.".to_string(),
        ];
        fs::write(root.join(&aid).join("MEMORY.md"), mem_lines.join("\n")).unwrap();
        fs::write(
            root.join("USER.md"),
            "Language: Spanish\nHEARTBEAT_OK\nPrefers concise replies.\nPrefers concise replies.\n",
        )
        .unwrap();

        let report = consolidate_agent_memory_at(&root, &aid, Some(380), Some(200), now).unwrap();
        assert!(report.stripped_boilerplate_lines >= 2);
        assert!(report.deduped_memory_entries >= 1);
        assert!(report.deduped_user_entries >= 1);
        assert!(report.archived_memory_entries > 0);
        assert!(report.memory_chars_after <= 380);
        assert!(report.user_chars_after <= 200);

        let slug = report.archive_topic_slug.expect("archive topic created");
        let topic = read_agent_memory_topic_at(&root, &aid, &slug).unwrap();
        assert!(topic.content.contains("Workspace uses Tauri v2"));

        let user_md = fs::read_to_string(root.join("USER.md")).unwrap();
        assert!(!user_md.contains("HEARTBEAT_OK"));
        assert!(user_md.contains("Language: Spanish"));
        assert_eq!(fs::read_to_string(root.join("user.txt")).unwrap(), user_md);

        assert!(!should_run_nightly_consolidation_at(
            &root,
            &aid,
            now + 1_000
        ));
        assert!(should_run_nightly_consolidation_at(
            &root,
            &aid,
            now + NIGHTLY_CONSOLIDATION_INTERVAL_MS
        ));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn maybe_run_nightly_consolidation_strips_echo_and_ephemeral_noise_and_respects_24h_window() {
        let root = std::env::temp_dir().join(format!("kite-nightly-auto-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        let now = 1_765_600_000_000_i64;
        let mut lines = vec![
            "- [Constraint · thread:t1] - [Preference · thread:t0] nested echo line".to_string(),
            "- Quiero que me ayudes con esto".to_string(),
            "- Vamos con lo recomendado".to_string(),
        ];
        // Add enough valid operational lines to exceed PROMPT_MEMORY_DISPLAY_BUDGET (2200 chars).
        for i in 0..35 {
            lines.push(format!(
                "- Operational rule #{i}: Always verify IPC contract parity and keep module boundaries clean in domain slice {i}."
            ));
        }
        fs::write(root.join(&aid).join("MEMORY.md"), lines.join("\n")).unwrap();

        let report = maybe_run_nightly_consolidation_at(&root, &aid, now)
            .expect("first nightly consolidation should run when due");
        assert!(report.stripped_boilerplate_lines >= 3);
        assert!(report.archived_memory_entries > 0);
        assert!(report.memory_chars_after <= PROMPT_MEMORY_DISPLAY_BUDGET);

        let cleaned_md = fs::read_to_string(root.join(&aid).join("MEMORY.md")).unwrap();
        assert!(!cleaned_md.contains("nested echo line"));
        assert!(!cleaned_md.contains("Quiero que me ayudes"));
        assert!(!cleaned_md.contains("Vamos con lo recomendado"));

        // Within 24h window -> skipped cleanly.
        assert!(maybe_run_nightly_consolidation_at(&root, &aid, now + 60_000).is_none());

        let _ = fs::remove_dir_all(&root);
    }
}
