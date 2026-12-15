use crate::agent_campaigns::debate::extract_odd_signals_from_content;
use crate::agent_mind::home::{forget_memory_fact_at, sync_memory_files_at};
use crate::agent_mind::memory::{jaccard_similarity, sync_agent_instructions};
use crate::agent_mind::types::{AgentMindError, MEMORY_BYTE_LIMIT, USER_CHAR_BUDGET};
use crate::agent_mind::utils::{
    has_disallowed_control, modified_ms, prepare_file, read_regular, sha256_hex,
    windows_device_name,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_LEARNED_ENTRIES_PER_AGENT: usize = 200;
pub const MAX_DISMISSED_KEYS: usize = 1_000;
pub const WORKSPACE_LEARNING_DIR: &str = "_workspace_learning";
pub const LEARNING_DEDUP_JACCARD_THRESHOLD: f64 = 0.80;

static LEARNING_STORE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static TMP_FILE_SEQ: AtomicU64 = AtomicU64::new(0);

fn learning_lock() -> &'static Mutex<()> {
    LEARNING_STORE_LOCK.get_or_init(|| Mutex::new(()))
}

fn default_schema_version() -> u32 {
    1
}

pub(crate) fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub type LearnedEntry = AgentLearningRecord;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct NoisePurgeReport {
    pub removed_learned: usize,
    pub removed_memory_lines: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentLearningRecord {
    pub id: String,
    pub agent_id: String,
    pub text: String,
    pub summary: String,
    pub category: String,
    pub source_kind: String,
    pub source_ref: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default)]
    pub linked_thread_id: Option<String>,
    pub status: String,
    pub confidence: String,
    pub learned_at_unix_ms: i64,
    pub last_seen_at_unix_ms: i64,
    pub seen_count: u32,
    pub pinned: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentLearningSummary {
    pub agent_id: String,
    pub active_count: usize,
    pub pending_review_count: usize,
    pub dismissed_count: usize,
    pub from_odd_count: usize,
    pub from_prompt_count: usize,
    pub from_manual_count: usize,
    pub pinned_count: usize,
    #[serde(default)]
    pub last_odd_sync_unix_ms: Option<i64>,
    #[serde(default)]
    pub recent_entries: Vec<AgentLearningRecord>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OddFileFingerprint {
    #[serde(default)]
    pub mtime_ms: Option<i64>,
    #[serde(default)]
    pub byte_len: u64,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct OddSyncState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub files: BTreeMap<String, OddFileFingerprint>,
    #[serde(default)]
    pub last_sync_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct OddSyncReport {
    pub synced_files: usize,
    pub skipped_files: usize,
    pub added_count: usize,
    pub updated_count: usize,
    #[serde(default)]
    pub last_odd_sync_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LearnedStoreFile {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub entries: Vec<AgentLearningRecord>,
    #[serde(default)]
    pub dismissed_keys: Vec<String>,
    #[serde(default)]
    pub last_odd_sync_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractedPromptSignal {
    pub category: String,
    pub category_label: String,
    pub note: String,
    pub text: String,
    pub summary: String,
    pub confidence: String,
}

#[derive(Debug, Clone)]
pub struct NewLearningInput {
    pub text: String,
    pub summary: Option<String>,
    pub category: String,
    pub source_kind: String,
    pub source_ref: String,
    pub workspace_id: Option<String>,
    pub linked_thread_id: Option<String>,
    pub status: String,
    pub confidence: String,
    pub pinned: bool,
}

pub(crate) fn validate_learning_scope_id(agent_id: &str) -> Result<(), AgentMindError> {
    let trimmed = agent_id.trim();
    if trimmed == WORKSPACE_LEARNING_DIR {
        return Ok(());
    }
    if trimmed.is_empty()
        || trimmed != agent_id
        || trimmed.chars().count() > 128
        || trimmed == "."
        || trimmed == ".."
        || trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || has_disallowed_control(trimmed)
        || windows_device_name(trimmed)
    {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "That agent identifier is not safe to store.",
        ));
    }
    let path = Path::new(trimmed);
    let mut components = path.components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err(AgentMindError::new(
            "agent_data_unsafe",
            "That agent identifier is not safe to store.",
        )),
    }
}

pub fn learned_store_path(root: &Path, agent_id: &str) -> Result<PathBuf, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    Ok(root.join(agent_id).join("learned.json"))
}

pub fn odd_sync_state_path(root: &Path, agent_id: &str) -> Result<PathBuf, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    Ok(root.join(agent_id).join("odd_sync_state.json"))
}

/// Checks for API keys, tokens, private keys, and credential assignments before persistence.
pub fn contains_sensitive_token(text: &str) -> bool {
    let lower = text.to_lowercase();
    if lower.contains("sk-")
        || lower.contains("ghp_")
        || lower.contains("gho_")
        || lower.contains("ghu_")
        || lower.contains("akia")
        || lower.contains("begin private key")
        || lower.contains("begin rsa private key")
        || lower.contains("begin openssh private key")
        || lower.contains("begin ec private key")
        || lower.contains("bearer ")
        || lower.contains("password=")
        || lower.contains("passwd=")
        || lower.contains("token=")
        || lower.contains("api_key=")
        || lower.contains("apikey=")
        || lower.contains("secret=")
        || lower.contains("xoxb-")
        || lower.contains("xoxp-")
    {
        return true;
    }
    text.split_whitespace().any(|tok| {
        let clean = tok.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '-' && c != '_');
        clean.starts_with("eyJ") && clean.matches('.').count() >= 2 && clean.len() >= 24
    })
}

pub(crate) fn clean_single_line(raw: &str, max_chars: usize) -> String {
    raw.replace('\r', " ")
        .replace('\n', " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(max_chars)
        .collect()
}

pub fn normalized_learning_key(raw: &str) -> String {
    let trimmed = raw.trim().trim_start_matches('-').trim();
    let stripped = trimmed
        .strip_prefix("Decision:")
        .or_else(|| trimmed.strip_prefix("Convention:"))
        .or_else(|| trimmed.strip_prefix("Constraint:"))
        .or_else(|| trimmed.strip_prefix("Preference:"))
        .or_else(|| trimmed.strip_prefix("Dislike:"))
        .or_else(|| trimmed.strip_prefix("Open ODD:"))
        .or_else(|| trimmed.strip_prefix("OpenOdd:"))
        .unwrap_or(trimmed);
    stripped
        .split(|c: char| !c.is_alphanumeric())
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_lowercase())
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(160)
        .collect()
}

fn normalize_category(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "preference" => "preference",
        "dislike" => "dislike",
        "convention" => "convention",
        "constraint" => "constraint",
        "decision" => "decision",
        "open_odd" | "openodd" => "open_odd",
        _ => "preference",
    }
}

fn category_label(category: &str) -> &'static str {
    match category {
        "dislike" => "Dislike",
        "convention" => "Convention",
        "constraint" => "Constraint",
        "decision" => "Decision",
        "open_odd" => "Open ODD",
        _ => "Preference",
    }
}

fn normalize_source_kind(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "odd" => "odd",
        "prompt" => "prompt",
        "agent" => "agent",
        _ => "manual",
    }
}

fn normalize_status(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "active" => "active",
        "pending_review" | "pendingreview" => "pending_review",
        "dismissed" => "dismissed",
        _ => "active",
    }
}

fn normalize_confidence(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "inferred" => "inferred",
        _ => "explicit",
    }
}

fn atomic_write_bytes(root: &Path, path: &Path, bytes: &[u8]) -> Result<(), AgentMindError> {
    prepare_file(root, path)?;
    let parent = path.parent().ok_or_else(|| {
        AgentMindError::new("agent_data_failed", "Could not resolve parent directory.")
    })?;
    let seq = TMP_FILE_SEQ.fetch_add(1, Ordering::Relaxed);
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data.json");
    let tmp_path = parent.join(format!(".{file_name}.tmp.{}.{seq}", std::process::id()));
    fs::write(&tmp_path, bytes).map_err(|_| {
        let _ = fs::remove_file(&tmp_path);
        AgentMindError::new("agent_data_failed", "Could not write temporary learning store.")
    })?;
    if fs::rename(&tmp_path, path).is_err() {
        // Fallback for cross-device or locked-target edge cases
        let write_res = fs::write(path, bytes);
        let _ = fs::remove_file(&tmp_path);
        write_res.map_err(|_| {
            AgentMindError::new("agent_data_failed", "Could not store learning data.")
        })?;
    }
    Ok(())
}

fn load_learned_store_unlocked(root: &Path, agent_id: &str) -> Result<LearnedStoreFile, AgentMindError> {
    let path = learned_store_path(root, agent_id)?;
    match read_regular(&path) {
        Ok(None) => Ok(LearnedStoreFile::default()),
        Ok(Some(bytes)) => Ok(serde_json::from_slice::<LearnedStoreFile>(&bytes).unwrap_or_default()),
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "Agent learned preferences store could not be read.",
        )),
    }
}

fn save_learned_store_unlocked(
    root: &Path,
    agent_id: &str,
    store: &LearnedStoreFile,
) -> Result<(), AgentMindError> {
    let path = learned_store_path(root, agent_id)?;
    let body = serde_json::to_vec_pretty(store).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize learned preferences.")
    })?;
    atomic_write_bytes(root, &path, &body)
}

fn load_odd_sync_state_unlocked(root: &Path, agent_id: &str) -> Result<OddSyncState, AgentMindError> {
    let path = odd_sync_state_path(root, agent_id)?;
    match read_regular(&path) {
        Ok(None) => Ok(OddSyncState::default()),
        Ok(Some(bytes)) => Ok(serde_json::from_slice::<OddSyncState>(&bytes).unwrap_or_default()),
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "ODD sync fingerprint state could not be read.",
        )),
    }
}

fn save_odd_sync_state_unlocked(
    root: &Path,
    agent_id: &str,
    state: &OddSyncState,
) -> Result<(), AgentMindError> {
    let path = odd_sync_state_path(root, agent_id)?;
    let body = serde_json::to_vec_pretty(state).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize ODD sync state.")
    })?;
    atomic_write_bytes(root, &path, &body)
}

fn is_dismissed_in_store(store: &LearnedStoreFile, norm_key: &str, raw_text: &str) -> bool {
    if store.dismissed_keys.iter().any(|k| k == norm_key) {
        return true;
    }
    store.entries.iter().any(|entry| {
        entry.status == "dismissed"
            && (normalized_learning_key(&entry.text) == norm_key
                || jaccard_similarity(&entry.text, raw_text) >= LEARNING_DEDUP_JACCARD_THRESHOLD)
    })
}

fn record_dismissed_key(store: &mut LearnedStoreFile, key: String) {
    if key.is_empty() {
        return;
    }
    if !store.dismissed_keys.iter().any(|k| k == &key) {
        store.dismissed_keys.push(key);
        if store.dismissed_keys.len() > MAX_DISMISSED_KEYS {
            let excess = store.dismissed_keys.len() - MAX_DISMISSED_KEYS;
            store.dismissed_keys.drain(0..excess);
        }
    }
}

fn enforce_store_entry_limit(store: &mut LearnedStoreFile) {
    while store.entries.len() > MAX_LEARNED_ENTRIES_PER_AGENT {
        // Evict oldest dismissed entries first (preserving their key in dismissed_keys),
        // then oldest unpinned pending/active entries.
        let evict_idx = store
            .entries
            .iter()
            .enumerate()
            .filter(|(_, e)| !e.pinned)
            .min_by_key(|(_, e)| {
                let tier = match e.status.as_str() {
                    "dismissed" => 0u8,
                    "pending_review" => 1u8,
                    _ => 2u8,
                };
                (tier, e.last_seen_at_unix_ms, e.learned_at_unix_ms)
            })
            .map(|(idx, _)| idx)
            .unwrap_or(0);
        let removed = store.entries.remove(evict_idx);
        if removed.status == "dismissed" {
            record_dismissed_key(store, normalized_learning_key(&removed.text));
        }
    }
}

enum UpsertOutcome {
    Added(AgentLearningRecord),
    Updated(AgentLearningRecord),
    SkippedDismissed,
    SkippedInvalid,
}

fn upsert_entry_unlocked(
    store: &mut LearnedStoreFile,
    agent_id: &str,
    input: NewLearningInput,
    now_ms: i64,
) -> UpsertOutcome {
    let clean_text = clean_single_line(&input.text, 400);
    if clean_text.is_empty()
        || contains_sensitive_token(&clean_text)
        || is_prompt_echo_or_injected_context(&clean_text)
        || (input.source_kind != "manual" && is_ephemeral_conversational_clause(&clean_text))
    {
        return UpsertOutcome::SkippedInvalid;
    }
    let norm_key = normalized_learning_key(&clean_text);
    if norm_key.is_empty() {
        return UpsertOutcome::SkippedInvalid;
    }
    if is_dismissed_in_store(store, &norm_key, &clean_text) {
        return UpsertOutcome::SkippedDismissed;
    }

    let target_status = normalize_status(&input.status);
    let target_confidence = normalize_confidence(&input.confidence);
    let target_category = normalize_category(&input.category);
    let target_source_kind = normalize_source_kind(&input.source_kind);
    let summary = input
        .summary
        .as_deref()
        .map(|s| clean_single_line(s, 140))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| clean_single_line(&clean_text, 140));

    if let Some(existing) = store.entries.iter_mut().find(|entry| {
        entry.status != "dismissed"
            && (normalized_learning_key(&entry.text) == norm_key
                || jaccard_similarity(&entry.text, &clean_text) >= LEARNING_DEDUP_JACCARD_THRESHOLD)
    }) {
        existing.seen_count = existing.seen_count.saturating_add(1);
        existing.last_seen_at_unix_ms = now_ms;
        if target_confidence == "explicit" && existing.confidence == "inferred" {
            existing.confidence = "explicit".to_string();
        }
        if target_status == "active" && existing.status == "pending_review" {
            existing.status = "active".to_string();
        }
        if existing.workspace_id.is_none() && input.workspace_id.is_some() {
            existing.workspace_id = input.workspace_id;
        }
        if existing.linked_thread_id.is_none() && input.linked_thread_id.is_some() {
            existing.linked_thread_id = input.linked_thread_id;
        }
        return UpsertOutcome::Updated(existing.clone());
    }

    let record = AgentLearningRecord {
        id: format!("lrn_{}", Uuid::new_v4().simple()),
        agent_id: agent_id.to_string(),
        text: clean_text,
        summary,
        category: target_category.to_string(),
        source_kind: target_source_kind.to_string(),
        source_ref: clean_single_line(&input.source_ref, 240),
        workspace_id: input
            .workspace_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        linked_thread_id: input
            .linked_thread_id
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty()),
        status: target_status.to_string(),
        confidence: target_confidence.to_string(),
        learned_at_unix_ms: now_ms,
        last_seen_at_unix_ms: now_ms,
        seen_count: 1,
        pinned: input.pinned,
    };
    store.entries.push(record.clone());
    enforce_store_entry_limit(store);
    UpsertOutcome::Added(record)
}

fn sort_entries_for_display(entries: &mut [AgentLearningRecord]) {
    entries.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| b.last_seen_at_unix_ms.cmp(&a.last_seen_at_unix_ms))
            .then_with(|| b.learned_at_unix_ms.cmp(&a.learned_at_unix_ms))
            .then_with(|| a.id.cmp(&b.id))
    });
}

pub fn build_learning_summary(
    agent_id: &str,
    entries: &[AgentLearningRecord],
    last_odd_sync_unix_ms: Option<i64>,
) -> AgentLearningSummary {
    let mut active_count = 0usize;
    let mut pending_review_count = 0usize;
    let mut dismissed_count = 0usize;
    let mut from_odd_count = 0usize;
    let mut from_prompt_count = 0usize;
    let mut from_manual_count = 0usize;
    let mut pinned_count = 0usize;
    let mut active_entries: Vec<AgentLearningRecord> = Vec::new();

    for entry in entries {
        match entry.status.as_str() {
            "active" => {
                active_count += 1;
                active_entries.push(entry.clone());
            }
            "pending_review" => pending_review_count += 1,
            "dismissed" => dismissed_count += 1,
            _ => {}
        }
        if entry.status != "dismissed" {
            match entry.source_kind.as_str() {
                "odd" => from_odd_count += 1,
                "prompt" => from_prompt_count += 1,
                "manual" => from_manual_count += 1,
                _ => {}
            }
            if entry.pinned {
                pinned_count += 1;
            }
        }
    }

    sort_entries_for_display(&mut active_entries);
    active_entries.truncate(3);

    AgentLearningSummary {
        agent_id: agent_id.to_string(),
        active_count,
        pending_review_count,
        dismissed_count,
        from_odd_count,
        from_prompt_count,
        from_manual_count,
        pinned_count,
        last_odd_sync_unix_ms,
        recent_entries: active_entries,
    }
}

fn matching_workspace_queue_entries_unlocked(
    root: &Path,
    workspace_ids: &[String],
) -> Vec<AgentLearningRecord> {
    if workspace_ids.is_empty() {
        return Vec::new();
    }
    let Ok(ws_store) = load_learned_store_unlocked(root, WORKSPACE_LEARNING_DIR) else {
        return Vec::new();
    };
    ws_store
        .entries
        .into_iter()
        .filter(|entry| {
            entry.status != "dismissed"
                && entry
                    .workspace_id
                    .as_deref()
                    .is_some_and(|wid| workspace_ids.iter().any(|bound| bound == wid))
        })
        .collect()
}

pub fn list_agent_learnings_at(
    root: &Path,
    agent_id: &str,
) -> Result<(Vec<AgentLearningRecord>, AgentLearningSummary), AgentMindError> {
    list_agent_learnings_with_workspaces_at(root, agent_id, &[])
}

pub fn list_agent_learnings_with_workspaces_at(
    root: &Path,
    agent_id: &str,
    workspace_ids: &[String],
) -> Result<(Vec<AgentLearningRecord>, AgentLearningSummary), AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = load_learned_store_unlocked(root, agent_id)?;
    let mut entries = store.entries;
    if agent_id != WORKSPACE_LEARNING_DIR {
        entries.extend(matching_workspace_queue_entries_unlocked(root, workspace_ids));
    }
    sort_entries_for_display(&mut entries);
    let summary = build_learning_summary(agent_id, &entries, store.last_odd_sync_unix_ms);
    Ok((entries, summary))
}

pub fn get_agent_learning_summary_at(
    root: &Path,
    agent_id: &str,
    workspace_ids: &[String],
) -> Result<AgentLearningSummary, AgentMindError> {
    let (_, summary) = list_agent_learnings_with_workspaces_at(root, agent_id, workspace_ids)?;
    Ok(summary)
}

pub fn record_learning_entry_at(
    root: &Path,
    agent_id: &str,
    input: NewLearningInput,
    now_ms: i64,
) -> Result<Option<AgentLearningRecord>, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_learned_store_unlocked(root, agent_id)?;
    let outcome = upsert_entry_unlocked(&mut store, agent_id, input, now_ms);
    match outcome {
        UpsertOutcome::Added(rec) | UpsertOutcome::Updated(rec) => {
            save_learned_store_unlocked(root, agent_id, &store)?;
            Ok(Some(rec))
        }
        UpsertOutcome::SkippedDismissed | UpsertOutcome::SkippedInvalid => Ok(None),
    }
}

fn has_word_phrase(lower: &str, phrase: &str) -> bool {
    let needle = phrase.trim();
    if needle.is_empty() {
        return false;
    }
    let allow_after_colon = needle.ends_with(':');
    let mut search_from = 0usize;
    while let Some(rel) = lower[search_from..].find(needle) {
        let start = search_from + rel;
        let end = start + needle.len();
        let before_ok = start == 0
            || !lower[..start]
                .chars()
                .next_back()
                .is_some_and(char::is_alphanumeric);
        let after_ok = allow_after_colon
            || end == lower.len()
            || !lower[end..]
                .chars()
                .next()
                .is_some_and(char::is_alphanumeric);
        if before_ok && after_ok {
            return true;
        }
        let next_step = lower[start..]
            .chars()
            .next()
            .map(char::len_utf8)
            .unwrap_or(1);
        search_from = start + next_step;
    }
    false
}

fn split_prompt_clauses(prompt: &str) -> Vec<String> {
    let mut clauses = Vec::new();
    for raw_line in prompt.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut current = String::new();
        let chars: Vec<char> = line.chars().collect();
        for i in 0..chars.len() {
            let ch = chars[i];
            current.push(ch);
            let is_boundary = if ch == ';' || ch == '!' || ch == '?' {
                chars.get(i + 1).is_some_and(|c| c.is_whitespace())
            } else if ch == '.' {
                let prev_alpha = i > 0 && chars[i - 1].is_alphanumeric();
                let next_ws = chars.get(i + 1).is_some_and(|c| c.is_whitespace());
                let after_ws_alpha = chars
                    .get(i + 2)
                    .is_some_and(|c| c.is_uppercase() || c.is_alphabetic());
                prev_alpha && next_ws && after_ws_alpha && current.chars().count() >= 18
            } else {
                false
            };
            if is_boundary {
                let cleaned = clean_single_line(&current, 400);
                if !cleaned.is_empty() {
                    clauses.push(cleaned);
                }
                current.clear();
            }
        }
        let tail = clean_single_line(&current, 400);
        if !tail.is_empty() {
            clauses.push(tail);
        }
    }
    clauses
}

/// Detects recursive prompt echoes and system-injected context so agents never re-learn
/// their own compiled prompt sections.
pub fn is_prompt_echo_or_injected_context(text: &str) -> bool {
    let lower = text.trim().to_lowercase();
    if lower.is_empty() {
        return false;
    }
    const ECHO_MARKERS: &[&str] = &[
        "- [preference · thread:",
        "- [constraint · thread:",
        "- [dislike · thread:",
        "- [convention · thread:",
        "- [decision · thread:",
        "- [open odd · thread:",
        "[preference · thread:",
        "[constraint · thread:",
        "[dislike · thread:",
        "[convention · thread:",
        "[decision · thread:",
        "[open odd · thread:",
        "[preference ·",
        "[constraint ·",
        "[dislike ·",
        "[convention ·",
        "[decision ·",
        "do not repeat these previously dismissed",
        "previously dismissed",
        "[agent mind update]",
        "--- agent instructions",
        "existing slices in this focus",
        "only propose an item when a concrete, high-impact improvement",
        "only surface material wip, scope, or roadmap-drift proposals",
        "duplicates of dismissed titles are rejected automatically",
        "## learned preferences & guardrails",
        "## builder taste & calibration",
    ];
    ECHO_MARKERS.iter().any(|marker| lower.contains(marker))
}

fn has_concrete_technical_or_behavior_rule(lower: &str) -> bool {
    const CONCRETE_TERMS: &[&str] = &[
        "vitest",
        "cargo",
        "tsc",
        "eslint",
        "prettier",
        "ipc",
        "tauri",
        "sqlite",
        "rusqlite",
        "rust",
        "typescript",
        "react",
        "css",
        "tailwind",
        "token",
        "oklch",
        "squircle",
        "git",
        "commit",
        "push",
        "branch",
        "odd",
        "lock",
        "mutex",
        "async",
        "spawn",
        "hidden_command",
        "mcp",
        "rpc",
        "vps",
        "hex",
        "aria",
        "a11y",
        "wcag",
        "apca",
        "json",
        "toml",
        "yaml",
        "markdown",
        "api",
        "http",
        "ssh",
        "pty",
        "cdp",
        "e2e",
        "test",
        "lint",
        "build",
        "deploy",
        "security",
        "secret",
        "auth",
        "cache",
        "debounce",
        "cooldown",
        "budget",
        "utf-8",
        "spanish",
        "english",
        "español",
        "inglés",
        "ingles",
        "concise",
        "conciso",
        "camelcase",
        "snake_case",
        "conventional commit",
        "identidad",
        "clean-room",
    ];
    CONCRETE_TERMS
        .iter()
        .any(|term| has_word_phrase(lower, term))
}

/// Filters raw voice-transcription filler and one-off turn directives in Spanish/English
/// that do not express an enduring cross-session rule, preference, or constraint.
pub fn is_ephemeral_conversational_clause(text: &str) -> bool {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_lowercase();

    const EPHEMERAL_PHRASES: &[&str] = &[
        // Spanish turn requests / voice filler
        "quiero que me ayudes",
        "quiero que continúes",
        "quiero que continues",
        "quiero que hagas",
        "quiero que armes",
        "quiero que pases",
        "quiero que tomes",
        "quiero que comencemos",
        "quiero que lo configures",
        "quiero que lo combines",
        "quiero que portes",
        "quiero que vaya",
        "quiero que pasemos",
        "quiero que valides",
        "vamos con lo recomendado",
        "entonces, bueno",
        "entonces bueno",
        "eh, básicamente",
        "eh básicamente",
        "eh, basicamente",
        "eh basicamente",
        "por el momento sería eso",
        "por el momento seria eso",
        "y siempre se cargan",
        "para que me entiendas el contexto",
        "quiero que eso sea bastante fuerte",
        "quiero que tengas como esas cosas",
        "diría que son las opciones",
        "diria que son las opciones",
        "sí, confirmo",
        "si, confirmo",
        "sí confirmo",
        "si confirmo",
        "no necesitas pedirme permiso",
        "no es que quiero que modifiques",
        // English ephemeral turn requests
        "i want you to help me",
        "i want you to continue",
        "let's go with",
        "for now that's it",
        "i just want you to check",
    ];

    if EPHEMERAL_PHRASES
        .iter()
        .any(|phrase| lower.contains(phrase))
    {
        return true;
    }

    if trimmed.chars().count() < 24 && !has_concrete_technical_or_behavior_rule(&lower) {
        return true;
    }

    false
}

fn classify_prompt_clause(clause: &str) -> Option<(&'static str, &'static str)> {
    if is_prompt_echo_or_injected_context(clause) || is_ephemeral_conversational_clause(clause) {
        return None;
    }
    let lower = clause.to_lowercase();

    // Order matters: check dislike & constraint BEFORE preference so "no me gustó" never hits "me gustó"
    // and "don't like" never hits "don't ".
    if has_word_phrase(&lower, "no me gustó")
        || has_word_phrase(&lower, "no me gusto")
        || has_word_phrase(&lower, "no me convence")
        || has_word_phrase(&lower, "evitá")
        || has_word_phrase(&lower, "evita")
        || has_word_phrase(&lower, "evitar")
        || has_word_phrase(&lower, "quitar")
        || has_word_phrase(&lower, "no quiero")
        || has_word_phrase(&lower, "descartada")
        || has_word_phrase(&lower, "don't like")
        || has_word_phrase(&lower, "do not like")
        || has_word_phrase(&lower, "avoid")
        || has_word_phrase(&lower, "dislike")
    {
        return Some(("dislike", "Dislike"));
    }

    if has_word_phrase(&lower, "our convention")
        || has_word_phrase(&lower, "convention:")
        || has_word_phrase(&lower, "coding standard")
        || has_word_phrase(&lower, "style rule")
        || has_word_phrase(&lower, "nuestra convención")
        || has_word_phrase(&lower, "nuestra convencion")
        || has_word_phrase(&lower, "convención:")
        || has_word_phrase(&lower, "convencion:")
    {
        return Some(("convention", "Convention"));
    }

    if has_word_phrase(&lower, "constraint:")
        || has_word_phrase(&lower, "never ")
        || has_word_phrase(&lower, "do not ")
        || has_word_phrase(&lower, "don't ")
        || has_word_phrase(&lower, "must not ")
        || has_word_phrase(&lower, "nunca ")
        || has_word_phrase(&lower, "jamás ")
        || has_word_phrase(&lower, "jamas ")
        || has_word_phrase(&lower, "no hagas")
        || has_word_phrase(&lower, "no uses")
        || has_word_phrase(&lower, "restricción:")
        || has_word_phrase(&lower, "restriccion:")
    {
        return Some(("constraint", "Constraint"));
    }

    if has_word_phrase(&lower, "we decided")
        || has_word_phrase(&lower, "decision:")
        || has_word_phrase(&lower, "let's go with")
        || (has_word_phrase(&lower, "use ") && has_word_phrase(&lower, "instead of"))
        || has_word_phrase(&lower, "decidimos")
        || has_word_phrase(&lower, "decisión:")
        || has_word_phrase(&lower, "decision:")
        || has_word_phrase(&lower, "vamos con")
    {
        return Some(("decision", "Decision"));
    }

    if has_word_phrase(&lower, "prefiero")
        || has_word_phrase(&lower, "me gustó")
        || has_word_phrase(&lower, "me gusto")
        || has_word_phrase(&lower, "quiero que")
        || has_word_phrase(&lower, "siguiendo mi línea")
        || has_word_phrase(&lower, "siguiendo mi linea")
        || has_word_phrase(&lower, "siempre ")
        || has_word_phrase(&lower, "recordá")
        || has_word_phrase(&lower, "recorda")
        || has_word_phrase(&lower, "recuerda ")
        || has_word_phrase(&lower, "guarda en memoria")
        || has_word_phrase(&lower, "ten en cuenta")
        || has_word_phrase(&lower, "tené en cuenta")
        || has_word_phrase(&lower, "prefer")
        || has_word_phrase(&lower, "always ")
        || has_word_phrase(&lower, "remember ")
        || has_word_phrase(&lower, "from now on")
    {
        return Some(("preference", "Preference"));
    }

    None
}

fn push_unique_extracted_signal(
    out: &mut Vec<ExtractedPromptSignal>,
    category: &str,
    label: &str,
    body: String,
    confidence: &str,
) {
    if body.is_empty() || contains_sensitive_token(&body) || out.len() >= 6 {
        return;
    }
    let norm = normalized_learning_key(&body);
    if norm.is_empty() {
        return;
    }
    if out.iter().any(|existing| {
        normalized_learning_key(&existing.text) == norm
            || jaccard_similarity(&existing.text, &body) >= LEARNING_DEDUP_JACCARD_THRESHOLD
    }) {
        return;
    }
    let summary = clean_single_line(&body, 140);
    let note = format!("- {label}: {body}");
    out.push(ExtractedPromptSignal {
        category: category.to_string(),
        category_label: label.to_string(),
        note,
        text: body,
        summary,
        confidence: confidence.to_string(),
    });
}

/// Extracts bilingual (ES/EN) preference, dislike, convention, constraint, and decision signals
/// from a user prompt and assistant reply while skipping sensitive tokens.
pub fn extract_reflection_candidates(
    user_prompt: &str,
    assistant_reply: &str,
) -> Vec<ExtractedPromptSignal> {
    let mut out = Vec::new();
    for clause in split_prompt_clauses(user_prompt) {
        if contains_sensitive_token(&clause)
            || is_prompt_echo_or_injected_context(&clause)
            || is_ephemeral_conversational_clause(&clause)
        {
            continue;
        }
        if let Some((cat, label)) = classify_prompt_clause(&clause) {
            push_unique_extracted_signal(&mut out, cat, label, clause, "explicit");
        }
    }

    if out.is_empty() {
        let prompt_clean = clean_single_line(user_prompt, 400);
        if !prompt_clean.is_empty()
            && !contains_sensitive_token(&prompt_clean)
            && !is_prompt_echo_or_injected_context(&prompt_clean)
            && !is_ephemeral_conversational_clause(&prompt_clean)
        {
            if let Some((cat, label)) = classify_prompt_clause(&prompt_clean) {
                push_unique_extracted_signal(&mut out, cat, label, prompt_clean, "explicit");
            }
        }
    }

    if out.is_empty() {
        for line in assistant_reply.lines() {
            let trimmed = line.trim().trim_start_matches('-').trim();
            let matched = if let Some(rest) = trimmed.strip_prefix("Decision:") {
                Some(("decision", "Decision", rest))
            } else if let Some(rest) = trimmed.strip_prefix("Convention:") {
                Some(("convention", "Convention", rest))
            } else if let Some(rest) = trimmed.strip_prefix("Constraint:") {
                Some(("constraint", "Constraint", rest))
            } else if let Some(rest) = trimmed.strip_prefix("Preference:") {
                Some(("preference", "Preference", rest))
            } else if let Some(rest) = trimmed.strip_prefix("Dislike:") {
                Some(("dislike", "Dislike", rest))
            } else {
                None
            };
            if let Some((cat, label, rest)) = matched {
                let c = clean_single_line(rest, 240);
                if !c.is_empty()
                    && !contains_sensitive_token(&c)
                    && !is_prompt_echo_or_injected_context(&c)
                    && !is_ephemeral_conversational_clause(&c)
                {
                    push_unique_extracted_signal(&mut out, cat, label, c, "inferred");
                    break;
                }
            }
        }
    }

    out
}

pub fn resolve_workspace_id_for_dir(dir: &Path) -> Option<String> {
    let workspaces = crate::persist::list_workspaces_snapshot();
    for ws in workspaces {
        if let Some(ws_path) = crate::persist::workspace_path(&ws.id) {
            let pb = PathBuf::from(&ws_path);
            if pb == dir
                || pb
                    .canonicalize()
                    .ok()
                    .zip(dir.canonicalize().ok())
                    .is_some_and(|(a, b)| a == b)
            {
                return Some(ws.id);
            }
        }
    }
    None
}

fn extract_odd_log_learnings(
    slug: &str,
    fname: &str,
    source_key: &str,
    content: &str,
) -> Vec<(&'static str, String, String)> {
    let mut out: Vec<(&'static str, String, String)> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();

    let mut push_item = |obs_type: &'static str, raw_text: &str| {
        if out.len() >= 12 {
            return;
        }
        let cleaned = clean_single_line(raw_text, 400);
        if cleaned.is_empty() || contains_sensitive_token(&cleaned) {
            return;
        }
        let norm = normalized_learning_key(&cleaned);
        if norm.is_empty() || !seen_keys.insert(norm) {
            return;
        }
        let short_title = clean_single_line(&cleaned, 72);
        let title = format!("{short_title} ({slug})");
        out.push((obs_type, title, cleaned));
    };

    let mut in_log = false;
    let mut in_code_fence = false;
    for raw_line in content.lines() {
        let t = raw_line.trim();
        if t.starts_with("```") || t.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }
        if let Some(h2) = t.strip_prefix("## ") {
            let h_low = h2.trim().to_ascii_lowercase();
            in_log = h_low == "log" || h_low.starts_with("log ");
            continue;
        }
        if !in_log || t.starts_with('>') {
            continue;
        }
        let body = t
            .strip_prefix("- ")
            .or_else(|| t.strip_prefix("* "))
            .unwrap_or(t)
            .trim();
        let lower = body.to_ascii_lowercase();
        let obs_type_opt = if lower.starts_with("scope decision:")
            || lower.starts_with("decision:")
            || lower.starts_with("decisión:")
            || lower.starts_with("architecture decision:")
        {
            Some("decision")
        } else if lower.starts_with("root cause confirmed:")
            || lower.starts_with("root cause:")
            || lower.starts_with("learned:")
            || lower.starts_with("lesson:")
            || lower.starts_with("lección:")
            || lower.starts_with("gotcha:")
            || lower.starts_with("bugfix:")
            || lower.starts_with("fixed root cause")
        {
            Some("lesson")
        } else {
            None
        };
        if let Some(obs_type) = obs_type_opt {
            push_item(obs_type, body);
        }
    }

    for sig in extract_odd_signals_from_content(fname, source_key, content) {
        match sig.category.as_str() {
            "dislike" => push_item("lesson", &format!("Dislike: {}", sig.text)),
            "preference" => push_item("decision", &format!("Preference: {}", sig.text)),
            _ => {}
        }
    }

    out
}

fn lifecycle_label(status: crate::odd_tasks::OddLifecycleStatus) -> &'static str {
    match status {
        crate::odd_tasks::OddLifecycleStatus::Active => "active",
        crate::odd_tasks::OddLifecycleStatus::Completed => "completed",
        crate::odd_tasks::OddLifecycleStatus::Superseded => "superseded",
        crate::odd_tasks::OddLifecycleStatus::Parked => "parked",
    }
}

fn spec_status_label(status: crate::odd_tasks::OddSpecStatus) -> &'static str {
    match status {
        crate::odd_tasks::OddSpecStatus::Pending => "pending",
        crate::odd_tasks::OddSpecStatus::InProgress => "in-progress",
        crate::odd_tasks::OddSpecStatus::Completed => "completed",
    }
}

/// Incrementally hashes `<workspace_dir>/odd/tasks/*.md` via `pm_sync_state`, persists
/// `odd_state` observations (`topic_key = odd/<slug>`), extracts sanitized `## Log` lessons and
/// decisions (skipping sensitive tokens), and creates `supersedes`/`fixes` edges in `pm_relations`.
pub fn sync_odd_corpus_to_project_memory_at(
    workspace_dir: &Path,
    engine: &kite_ctx::ContextEngine,
) -> Result<OddSyncReport, String> {
    const MAX_ODD_BYTES: u64 = 512 * 1024;
    let project_key = kite_ctx::derive_project_key(workspace_dir);
    let pm = engine.project_memory();
    let odd_dir = workspace_dir.join("odd").join("tasks");

    let Ok(dir_meta) = fs::symlink_metadata(&odd_dir) else {
        let _ = pm.prune_sync_fingerprints(&project_key, &[]);
        return Ok(OddSyncReport::default());
    };
    if dir_meta.file_type().is_symlink() || !dir_meta.file_type().is_dir() {
        let _ = pm.prune_sync_fingerprints(&project_key, &[]);
        return Ok(OddSyncReport::default());
    }

    let entries = fs::read_dir(&odd_dir).map_err(|e| format!("failed to read odd/tasks: {e}"))?;
    let mut paths: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.extension()
                .and_then(|s| s.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
        })
        .collect();
    paths.sort();

    let mut report = OddSyncReport::default();
    let mut active_keys: Vec<String> = Vec::new();
    let mut pending_relations: Vec<(i64, String, String, Vec<String>, Vec<String>)> = Vec::new();
    let mut skipped_files: Vec<(PathBuf, String, String)> = Vec::new();
    let mut touched_slugs: HashSet<String> = HashSet::new();
    let mut slug_to_topic_key: HashMap<String, String> = HashMap::new();

    for path in paths {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() || meta.len() > MAX_ODD_BYTES {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()).map(str::to_string) else {
            continue;
        };
        let Some(slug) = path.file_stem().and_then(|s| s.to_str()).filter(|s| !s.is_empty()).map(str::to_string) else {
            continue;
        };
        let source_key = format!("odd/tasks/{fname}");
        active_keys.push(source_key.clone());
        slug_to_topic_key.insert(slug.to_ascii_lowercase(), format!("odd/{slug}"));

        let byte_len = meta.len() as i64;
        let mtime_ms = modified_ms(&path);

        let prev_fp = pm
            .get_sync_fingerprint(&project_key, &source_key)
            .map_err(|e| e.to_string())?;
        if let Some(ref prev) = prev_fp {
            if prev.mtime_ms.is_some() && prev.mtime_ms == mtime_ms && prev.byte_len == byte_len {
                report.skipped_files += 1;
                skipped_files.push((path, slug, source_key));
                continue;
            }
        }

        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let hash = sha256_hex(&bytes);

        if let Some(ref prev) = prev_fp {
            if prev.sha256 == hash {
                let _ = pm.upsert_sync_fingerprint(
                    &project_key,
                    &source_key,
                    mtime_ms,
                    byte_len,
                    &hash,
                );
                report.skipped_files += 1;
                skipped_files.push((path, slug, source_key));
                continue;
            }
        }

        let content = String::from_utf8_lossy(&bytes);
        let item = crate::odd_tasks::parse_odd_spec_markdown(
            &slug,
            &source_key,
            crate::odd_tasks::OddSpecTier::Public,
            &content,
            mtime_ms.unwrap_or(0).max(0) as u64,
        );

        let safe_title = if contains_sensitive_token(&item.title) {
            slug.clone()
        } else {
            item.title.clone()
        };
        let mut state_parts = vec![
            format!(
                "Lifecycle: {} ({}, {}/{} tasks, {}%)",
                lifecycle_label(item.lifecycle_status),
                spec_status_label(item.status),
                item.completed_tasks,
                item.total_tasks,
                item.progress_pct
            ),
            format!("Module: {}", item.module.as_deref().unwrap_or("unassigned")),
        ];
        if let Some(ref obj) = item.objective {
            if !contains_sensitive_token(obj) {
                state_parts.push(format!("Objective: {obj}"));
            }
        }
        if !item.supersedes.is_empty() {
            state_parts.push(format!("Supersedes: {}", item.supersedes.join(", ")));
        }
        if !item.fixes.is_empty() {
            state_parts.push(format!("Fixes: {}", item.fixes.join(", ")));
        }

        let existing_obs = pm
            .find_by_topic_key(&project_key, &format!("odd/{slug}"))
            .ok()
            .flatten();
        let already_superseded_by_rel = existing_obs.as_ref().is_some_and(|existing| {
            pm.get_observation(existing.id)
                .ok()
                .flatten()
                .is_some_and(|detail| {
                    detail.relations.iter().any(|r| {
                        r.relation == "supersedes"
                            && r.judgment_status == "confirmed"
                            && r.target_id == existing.id
                    })
                })
        });
        let odd_obs_status = if matches!(
            item.lifecycle_status,
            crate::odd_tasks::OddLifecycleStatus::Parked
        ) {
            Some("parked".to_string())
        } else if matches!(
            item.lifecycle_status,
            crate::odd_tasks::OddLifecycleStatus::Superseded
        ) || already_superseded_by_rel
        {
            Some("superseded".to_string())
        } else {
            Some("active".to_string())
        };

        let odd_outcome = pm
            .save_observation(kite_ctx::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".to_string(),
                obs_type: "odd_state".to_string(),
                topic_key: Some(format!("odd/{slug}")),
                title: safe_title,
                content: state_parts.join(" | "),
                source_kind: "odd".to_string(),
                source_ref: source_key.clone(),
                source_agent: None,
                session_id: None,
                pinned: false,
                status: odd_obs_status,
            })
            .map_err(|e| e.to_string())?;
        touched_slugs.insert(slug.to_ascii_lowercase());
        if odd_outcome.created {
            report.added_count += 1;
        } else {
            report.updated_count += 1;
        }

        for (obs_type, obs_title, obs_content) in
            extract_odd_log_learnings(&slug, &fname, &source_key, &content)
        {
            if contains_sensitive_token(&obs_content) {
                continue;
            }
            let norm = normalized_learning_key(&obs_content);
            if norm.is_empty() {
                continue;
            }
            let hash12 = &sha256_hex(norm.as_bytes())[..12];
            let outcome = pm
                .save_observation(kite_ctx::SaveObservationInput {
                    project_key: project_key.clone(),
                    scope: "project".to_string(),
                    obs_type: obs_type.to_string(),
                    topic_key: Some(format!("odd/{slug}/{obs_type}/{hash12}")),
                    title: obs_title,
                    content: obs_content,
                    source_kind: "odd".to_string(),
                    source_ref: source_key.clone(),
                    source_agent: None,
                    session_id: None,
                    pinned: false,
                    status: None,
                })
                .map_err(|e| e.to_string())?;
            if outcome.created {
                report.added_count += 1;
            } else {
                report.updated_count += 1;
            }
        }

        if !item.supersedes.is_empty() || !item.fixes.is_empty() {
            pending_relations.push((
                odd_outcome.observation.id,
                slug,
                source_key.clone(),
                item.supersedes,
                item.fixes,
            ));
        }

        pm.upsert_sync_fingerprint(&project_key, &source_key, mtime_ms, byte_len, &hash)
            .map_err(|e| e.to_string())?;
        report.synced_files += 1;
    }

    // If any ODDs were created or updated, ensure unchanged ODDs that supersede/fix them also link edges
    if !touched_slugs.is_empty() {
        for (path, slug, source_key) in skipped_files {
            let Ok(content) = fs::read_to_string(&path) else {
                continue;
            };
            let item = crate::odd_tasks::parse_odd_spec_markdown(
                &slug,
                &source_key,
                crate::odd_tasks::OddSpecTier::Public,
                &content,
                0,
            );
            let touches_synced = item
                .supersedes
                .iter()
                .chain(item.fixes.iter())
                .any(|t| touched_slugs.contains(&t.to_ascii_lowercase()));
            if touches_synced {
                if let Ok(Some(src_obs)) = pm.find_by_topic_key(&project_key, &format!("odd/{slug}")) {
                    pending_relations.push((
                        src_obs.id,
                        slug,
                        source_key,
                        item.supersedes,
                        item.fixes,
                    ));
                }
            }
        }
    }

    for (src_id, slug, source_key, supersedes, fixes) in pending_relations {
        for target_slug in supersedes {
            let target_topic = slug_to_topic_key
                .get(&target_slug.to_ascii_lowercase())
                .cloned()
                .unwrap_or_else(|| format!("odd/{target_slug}"));
            if let Ok(Some(target_obs)) = pm.find_by_topic_key(&project_key, &target_topic) {
                if target_obs.id != src_id {
                    let _ = pm.add_relation(
                        src_id,
                        target_obs.id,
                        "supersedes",
                        &format!("ODD {slug} supersedes {target_slug}"),
                        &source_key,
                        1.0,
                        "confirmed",
                    );
                }
            }
        }
        for target_slug in fixes {
            let target_topic = slug_to_topic_key
                .get(&target_slug.to_ascii_lowercase())
                .cloned()
                .unwrap_or_else(|| format!("odd/{target_slug}"));
            if let Ok(Some(target_obs)) = pm.find_by_topic_key(&project_key, &target_topic) {
                if target_obs.id != src_id {
                    let _ = pm.add_relation(
                        src_id,
                        target_obs.id,
                        "fixes",
                        &format!("ODD {slug} fixes {target_slug}"),
                        &source_key,
                        1.0,
                        "confirmed",
                    );
                }
            }
        }
    }

    let _ = pm.prune_sync_fingerprints(&project_key, &active_keys);
    report.last_odd_sync_unix_ms = Some(now_unix_ms());
    Ok(report)
}

/// Incrementally scans `odd/tasks/*.md` across `workspace_roots` using per-file mtime + SHA-256
/// fingerprints (`odd_sync_state.json`) so unchanged files skip parsing in O(1).
pub fn sync_odd_learnings_in_roots_at(
    root: &Path,
    agent_id: &str,
    workspace_roots: &[PathBuf],
    force: bool,
) -> Result<OddSyncReport, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let mut odd_files: Vec<(PathBuf, Option<String>, PathBuf)> = Vec::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    for ws_root in workspace_roots {
        let odd_dir = ws_root.join("odd").join("tasks");
        let Ok(dir_meta) = fs::symlink_metadata(&odd_dir) else {
            continue;
        };
        if dir_meta.file_type().is_symlink() || !dir_meta.file_type().is_dir() {
            continue;
        }
        let Ok(entries) = fs::read_dir(&odd_dir) else {
            continue;
        };
        let ws_id = resolve_workspace_id_for_dir(ws_root)
            .or_else(|| Some(format!("project:{}", kite_ctx::derive_project_key(ws_root))));
        let mut dir_files: Vec<PathBuf> = entries
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("md"))
            })
            .collect();
        dir_files.sort();
        for file_path in dir_files {
            if seen_paths.insert(file_path.clone()) {
                odd_files.push((ws_root.clone(), ws_id.clone(), file_path));
            }
        }
    }

    let state_exists = odd_sync_state_path(root, agent_id)?.is_file();
    if odd_files.is_empty() && !state_exists {
        return Ok(OddSyncReport::default());
    }

    let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_odd_sync_state_unlocked(root, agent_id)?;
    let mut store = load_learned_store_unlocked(root, agent_id)?;
    let now = now_unix_ms();

    let mut report = OddSyncReport::default();
    let mut active_cache_keys: HashSet<String> = HashSet::new();
    let mut state_dirty = false;
    let mut store_dirty = false;

    const MAX_ODD_BYTES: u64 = 512 * 1024;
    for (ws_root, ws_id, path) in odd_files {
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() || meta.len() > MAX_ODD_BYTES {
            continue;
        }
        let byte_len = meta.len();
        let fname = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("spec.md")
            .to_string();
        let source_ref = format!("odd/tasks/{fname}");
        let cache_key = format!("{}::{source_ref}", ws_root.to_string_lossy());
        active_cache_keys.insert(cache_key.clone());

        let mtime = modified_ms(&path);

        if !force {
            if let Some(prev) = state.files.get(&cache_key) {
                if prev.mtime_ms.is_some()
                    && prev.mtime_ms == mtime
                    && prev.byte_len == byte_len
                {
                    report.skipped_files += 1;
                    continue;
                }
            }
        }

        let Ok(bytes) = fs::read(&path) else {
            continue;
        };
        let hash = sha256_hex(&bytes);

        if !force {
            if let Some(prev) = state.files.get(&cache_key) {
                if prev.sha256 == hash {
                    state.files.insert(
                        cache_key,
                        OddFileFingerprint {
                            mtime_ms: mtime,
                            byte_len,
                            sha256: hash,
                        },
                    );
                    state_dirty = true;
                    report.skipped_files += 1;
                    continue;
                }
            }
        }

        let content = String::from_utf8_lossy(&bytes);
        let signals = extract_odd_signals_from_content(&fname, &source_ref, &content);
        for sig in signals {
            let outcome = upsert_entry_unlocked(
                &mut store,
                agent_id,
                NewLearningInput {
                    text: sig.text,
                    summary: Some(sig.summary),
                    category: sig.category,
                    source_kind: "odd".to_string(),
                    source_ref: sig.source_ref,
                    workspace_id: ws_id.clone(),
                    linked_thread_id: None,
                    status: "active".to_string(),
                    confidence: sig.confidence,
                    pinned: false,
                },
                now,
            );
            match outcome {
                UpsertOutcome::Added(_) => {
                    report.added_count += 1;
                    store_dirty = true;
                }
                UpsertOutcome::Updated(_) => {
                    report.updated_count += 1;
                    store_dirty = true;
                }
                UpsertOutcome::SkippedDismissed | UpsertOutcome::SkippedInvalid => {}
            }
        }

        state.files.insert(
            cache_key,
            OddFileFingerprint {
                mtime_ms: mtime,
                byte_len,
                sha256: hash,
            },
        );
        state_dirty = true;
        report.synced_files += 1;
    }

    let before_len = state.files.len();
    state.files.retain(|k, _| active_cache_keys.contains(k));
    if state.files.len() != before_len {
        state_dirty = true;
    }

    if state_dirty || force {
        state.last_sync_unix_ms = Some(now);
        save_odd_sync_state_unlocked(root, agent_id, &state)?;
        store.last_odd_sync_unix_ms = Some(now);
        store_dirty = true;
    }
    if store_dirty {
        save_learned_store_unlocked(root, agent_id, &store)?;
    }

    report.last_odd_sync_unix_ms = store.last_odd_sync_unix_ms.or(state.last_sync_unix_ms);
    Ok(report)
}

fn category_guardrail_priority(category: &str) -> u8 {
    match category {
        "dislike" => 0,
        "constraint" => 1,
        "convention" => 2,
        "preference" => 3,
        "decision" => 4,
        "open_odd" => 5,
        _ => 6,
    }
}

fn entry_matches_workspace_filter(entry: &AgentLearningRecord, active_workspace_id: Option<&str>) -> bool {
    let Some(ws) = active_workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    entry
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none_or(|entry_ws| entry_ws == ws)
}

fn entry_matches_workspace_list(entry: &AgentLearningRecord, workspace_ids: &[String]) -> bool {
    if workspace_ids.is_empty() {
        return true;
    }
    entry
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_none_or(|entry_ws| workspace_ids.iter().any(|b| b.trim() == entry_ws))
}

/// Loads active learned entries for `agent_id`, excluding prompt echoes, ephemeral filler,
/// and entries stamped with a different `workspace_id` when `active_workspace_id` is `Some`.
pub fn load_active_learned_entries_for_workspace_at(
    root: &Path,
    agent_id: &str,
    active_workspace_id: Option<&str>,
) -> Vec<AgentLearningRecord> {
    if validate_learning_scope_id(agent_id).is_err() {
        return Vec::new();
    }
    let active_ws = active_workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let mut entries: Vec<AgentLearningRecord> = {
        let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut items = load_learned_store_unlocked(root, agent_id)
            .map(|s| s.entries)
            .unwrap_or_default();
        if agent_id != WORKSPACE_LEARNING_DIR {
            if let Some(ws) = active_ws {
                items.extend(matching_workspace_queue_entries_unlocked(
                    root,
                    &[ws.to_string()],
                ));
            }
        }
        items
    };
    entries.retain(|e| {
        e.status == "active"
            && (e.source_kind != "odd" || e.pinned)
            && !is_prompt_echo_or_injected_context(&e.text)
            && !is_ephemeral_conversational_clause(&e.text)
            && entry_matches_workspace_filter(e, active_ws)
    });
    sort_entries_for_display(&mut entries);
    entries
}

fn format_guardrails_from_entries(mut entries: Vec<AgentLearningRecord>, char_budget: usize) -> String {
    if char_budget < 80 || entries.is_empty() {
        return String::new();
    }

    entries.sort_by(|a, b| {
        b.pinned
            .cmp(&a.pinned)
            .then_with(|| {
                category_guardrail_priority(&a.category)
                    .cmp(&category_guardrail_priority(&b.category))
            })
            .then_with(|| b.last_seen_at_unix_ms.cmp(&a.last_seen_at_unix_ms))
    });

    let mut out = String::from("## Learned Preferences & Guardrails\n\n");
    let mut seen_keys: HashSet<String> = HashSet::new();

    for entry in entries {
        let norm = normalized_learning_key(&entry.text);
        if norm.is_empty() || !seen_keys.insert(norm) {
            continue;
        }
        let label = category_label(&entry.category);
        let pin_tag = if entry.pinned { " · pinned" } else { "" };
        let src = if entry.source_ref.trim().is_empty() {
            entry.source_kind.as_str()
        } else {
            entry.source_ref.as_str()
        };
        let body = if entry.text.chars().count() <= 180 {
            entry.text.as_str()
        } else {
            entry.summary.as_str()
        };
        let line = format!("- [{label} · {src}{pin_tag}] {body}\n");
        if out.chars().count() + line.chars().count() + 1 > char_budget {
            break;
        }
        out.push_str(&line);
    }

    if out == "## Learned Preferences & Guardrails\n\n" {
        return String::new();
    }
    out.push('\n');
    out
}

/// Formats a bounded `## Learned Preferences & Guardrails` markdown section scoped to
/// `active_workspace_id` (including global `workspace_id == None` entries, excluding other workspaces).
pub fn format_learned_guardrails_section_for_workspace_at(
    root: &Path,
    agent_id: &str,
    active_workspace_id: Option<&str>,
    max_chars: usize,
) -> Option<String> {
    let entries = load_active_learned_entries_for_workspace_at(root, agent_id, active_workspace_id);
    let rendered = format_guardrails_from_entries(entries, max_chars);
    if rendered.is_empty() {
        None
    } else {
        Some(rendered)
    }
}

/// Backwards-compatible guardrail formatter without workspace filtering.
pub fn format_learned_guardrails_section_at(
    root: &Path,
    agent_id: &str,
    max_chars: usize,
) -> Option<String> {
    format_learned_guardrails_section_for_workspace_at(root, agent_id, None, max_chars)
}

/// Formats a bounded `## Learned Preferences & Guardrails` markdown section from active
/// learned entries (plus confirmed workspace-level learnings for `workspace_ids`).
pub fn render_learned_guardrails_section_at(
    root: &Path,
    agent_id: &str,
    workspace_ids: &[String],
    char_budget: usize,
) -> String {
    if char_budget < 80 || validate_learning_scope_id(agent_id).is_err() {
        return String::new();
    }

    let mut entries: Vec<AgentLearningRecord> = {
        let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut items = load_learned_store_unlocked(root, agent_id)
            .map(|s| s.entries)
            .unwrap_or_default();
        if agent_id != WORKSPACE_LEARNING_DIR && !workspace_ids.is_empty() {
            items.extend(matching_workspace_queue_entries_unlocked(root, workspace_ids));
        }
        items
    };

    // ODD-derived entries stay pull-only inside `kite-ctx` ProjectMemoryStore unless explicitly
    // pinned by the builder so prompts never get flooded with raw ODD quotes.
    entries.retain(|e| {
        e.status == "active"
            && (e.source_kind != "odd" || e.pinned)
            && !is_prompt_echo_or_injected_context(&e.text)
            && !is_ephemeral_conversational_clause(&e.text)
            && entry_matches_workspace_list(e, workspace_ids)
    });
    format_guardrails_from_entries(entries, char_budget)
}

pub fn render_learned_guardrails_section_for_routine(
    root: &Path,
    agent_id: &str,
    workspace_dir: Option<&Path>,
    char_budget: usize,
) -> String {
    let mut workspace_ids = Vec::new();
    if let Some(dir) = workspace_dir {
        if let Some(ws_id) = resolve_workspace_id_for_dir(dir) {
            workspace_ids.push(ws_id);
        }
        let project_scope_id = format!("project:{}", kite_ctx::derive_project_key(dir));
        if !workspace_ids.contains(&project_scope_id) {
            workspace_ids.push(project_scope_id);
        }
        // Keep ODD corpus indexed in kite-ctx for on-demand pull via `kite_memory(search_project)`
        // without pushing raw ODD quotes into routine prompts.
        let allow_persist = crate::agent_mind::utils::is_uuid(agent_id) || root.join(agent_id).is_dir();
        if allow_persist && dir.join("odd").join("tasks").is_dir() {
            if let Ok(engine) = crate::context_monitor::shared_context_engine() {
                let _ = sync_odd_corpus_to_project_memory_at(dir, &engine);
            }
        }
    }

    render_learned_guardrails_section_at(root, agent_id, &workspace_ids, char_budget)
}

fn read_shared_user_text_for_promote(root: &Path, agent_id: &str) -> Result<String, AgentMindError> {
    let _ = crate::agent_mind::home::sync_shared_user_files_at(root);
    let shared_md = crate::agent_mind::home::shared_user_markdown_path(root);
    if let Some(bytes) = read_regular(&shared_md).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Shared USER.md could not be read.")
    })? {
        return String::from_utf8(bytes).map_err(|_| {
            AgentMindError::new("agent_data_unreadable", "Shared USER.md is not valid UTF-8.")
        });
    }
    let shared = root.join("user.txt");
    if let Some(bytes) = read_regular(&shared).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Shared user.txt could not be read.")
    })? {
        return String::from_utf8(bytes).map_err(|_| {
            AgentMindError::new("agent_data_unreadable", "Shared user.txt is not valid UTF-8.")
        });
    }
    if agent_id != WORKSPACE_LEARNING_DIR {
        let legacy = root.join(agent_id).join("user.txt");
        if let Some(bytes) = read_regular(&legacy).map_err(|_| {
            AgentMindError::new("agent_data_unreadable", "Legacy user.txt could not be read.")
        })? {
            return String::from_utf8(bytes).map_err(|_| {
                AgentMindError::new("agent_data_unreadable", "Legacy user.txt is not valid UTF-8.")
            });
        }
    }
    Ok(String::new())
}

fn append_to_shared_user_file(
    root: &Path,
    agent_id: &str,
    entry: &AgentLearningRecord,
) -> Result<(), AgentMindError> {
    if contains_sensitive_token(&entry.text) {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Refusing to promote a learning containing sensitive tokens to shared USER.md.",
        ));
    }
    if crate::agent_mind::memory::is_routine_boilerplate_text(&entry.text) {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Refusing to promote internal routine boilerplate to shared USER.md.",
        ));
    }
    let existing = read_shared_user_text_for_promote(root, agent_id)?;
    let label = category_label(&entry.category);
    let trimmed = entry.text.trim();
    let formatted = if trimmed.starts_with("- ") {
        trimmed.to_string()
    } else {
        format!("- {label}: {trimmed}")
    };
    let already_present = existing.lines().any(|line| {
        let l = line.trim();
        !l.is_empty()
            && (l.eq_ignore_ascii_case(&formatted)
                || jaccard_similarity(l, &formatted) >= LEARNING_DEDUP_JACCARD_THRESHOLD)
    });
    if already_present {
        return Ok(());
    }

    let mut combined = existing;
    if !combined.is_empty() && !combined.ends_with('\n') {
        combined.push('\n');
    }
    combined.push_str(&formatted);
    combined.push('\n');

    if combined.chars().count() > USER_CHAR_BUDGET || combined.len() > MEMORY_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "memory_over_budget",
            "Promoting this learning would exceed the shared USER.md budget.",
        ));
    }
    let shared_path = root.join("user.txt");
    atomic_write_bytes(root, &shared_path, combined.as_bytes())?;
    let shared_md_path = crate::agent_mind::home::shared_user_markdown_path(root);
    atomic_write_bytes(root, &shared_md_path, combined.as_bytes())
}

pub fn review_agent_learning_at(
    root: &Path,
    agent_id: &str,
    learning_id: &str,
    action: &str,
    workspace_ids: &[String],
    now_ms: i64,
) -> Result<(AgentLearningRecord, AgentLearningSummary), AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let clean_id = learning_id.trim();
    if clean_id.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "learningId is required.",
        ));
    }
    let clean_action = action.trim().to_ascii_lowercase();
    if !matches!(
        clean_action.as_str(),
        "approve" | "dismiss" | "pin" | "unpin" | "forget" | "promote_to_shared"
    ) {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Unknown learning review action.",
        ));
    }

    let (target_scope_id, updated_entry) = {
        let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
        let agent_store = load_learned_store_unlocked(root, agent_id)?;
        let (target_scope, mut target_store, idx) =
            if let Some(pos) = agent_store.entries.iter().position(|e| e.id == clean_id) {
                (agent_id.to_string(), agent_store, pos)
            } else if agent_id != WORKSPACE_LEARNING_DIR {
                let ws_store = load_learned_store_unlocked(root, WORKSPACE_LEARNING_DIR)?;
                let pos = ws_store
                    .entries
                    .iter()
                    .position(|e| {
                        e.id == clean_id
                            && (workspace_ids.is_empty()
                                || e.workspace_id
                                    .as_deref()
                                    .is_some_and(|w| workspace_ids.iter().any(|b| b == w)))
                    })
                    .ok_or_else(|| {
                        AgentMindError::new("agent_data_failed", "Learning entry not found.")
                    })?;
                (WORKSPACE_LEARNING_DIR.to_string(), ws_store, pos)
            } else {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    "Learning entry not found.",
                ));
            };

        let mut updated = target_store.entries[idx].clone();
        match clean_action.as_str() {
            "approve" => {
                updated.status = "active".to_string();
                updated.last_seen_at_unix_ms = now_ms;
                let key = normalized_learning_key(&updated.text);
                target_store.dismissed_keys.retain(|k| k != &key);
            }
            "dismiss" | "forget" => {
                updated.status = "dismissed".to_string();
                updated.pinned = false;
                updated.last_seen_at_unix_ms = now_ms;
                let key = normalized_learning_key(&updated.text);
                record_dismissed_key(&mut target_store, key);
            }
            "pin" => {
                if updated.status == "dismissed" {
                    return Err(AgentMindError::new(
                        "agent_data_failed",
                        "Cannot pin a dismissed learning entry.",
                    ));
                }
                updated.pinned = true;
                updated.last_seen_at_unix_ms = now_ms;
            }
            "unpin" => {
                updated.pinned = false;
                updated.last_seen_at_unix_ms = now_ms;
            }
            "promote_to_shared" => {
                append_to_shared_user_file(root, &target_scope, &updated)?;
                if updated.status == "pending_review" {
                    updated.status = "active".to_string();
                }
                updated.last_seen_at_unix_ms = now_ms;
            }
            _ => unreachable!(),
        }

        target_store.entries[idx] = updated.clone();
        save_learned_store_unlocked(root, &target_scope, &target_store)?;
        (target_scope, updated)
    };

    if clean_action == "forget"
        && target_scope_id != WORKSPACE_LEARNING_DIR
        && crate::agent_mind::utils::is_uuid(&target_scope_id)
    {
        let res = forget_memory_fact_at(root, &target_scope_id, &updated_entry.text)?;
        if res.removed_count == 0
            && !updated_entry.summary.trim().is_empty()
            && updated_entry.summary != updated_entry.text
        {
            let _ = forget_memory_fact_at(root, &target_scope_id, &updated_entry.summary)?;
        }
    }

    if agent_id != WORKSPACE_LEARNING_DIR && crate::agent_mind::utils::is_uuid(agent_id) {
        let _ = sync_memory_files_at(root, agent_id);
        let _ = sync_agent_instructions(root, agent_id);
    }

    let (_, summary) = list_agent_learnings_with_workspaces_at(root, agent_id, workspace_ids)?;
    Ok((updated_entry, summary))
}

/// Captures preferences/constraints stated in a non-agent workspace thread (`profileId == None`)
/// into `<agents_root>/_workspace_learning/learned.json` as `pending_review` without ever
/// auto-mutating shared `user.txt`.
pub fn record_workspace_prompt_learning_at(
    root: &Path,
    workspace_id: Option<&str>,
    thread_id: &str,
    user_prompt: &str,
    assistant_reply: &str,
) -> Result<Vec<AgentLearningRecord>, AgentMindError> {
    let signals = extract_reflection_candidates(user_prompt, assistant_reply);
    if signals.is_empty() {
        return Ok(Vec::new());
    }
    let now = now_unix_ms();
    let source_ref = if thread_id.trim().is_empty() {
        "thread:workspace".to_string()
    } else {
        format!("thread:{}", thread_id.trim())
    };
    let linked_thread = (!thread_id.trim().is_empty()).then(|| thread_id.trim().to_string());
    let ws = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut saved = Vec::new();
    for sig in signals {
        if let Some(rec) = record_learning_entry_at(
            root,
            WORKSPACE_LEARNING_DIR,
            NewLearningInput {
                text: sig.text,
                summary: Some(sig.summary),
                category: sig.category,
                source_kind: "prompt".to_string(),
                source_ref: source_ref.clone(),
                workspace_id: ws.clone(),
                linked_thread_id: linked_thread.clone(),
                status: "pending_review".to_string(),
                confidence: sig.confidence,
                pinned: false,
            },
            now,
        )? {
            saved.push(rec);
        }
    }
    Ok(saved)
}

pub fn record_workspace_prompt_learning(
    workspace_id: Option<&str>,
    thread_id: &str,
    user_prompt: &str,
    assistant_reply: &str,
) -> Vec<AgentLearningRecord> {
    let root = crate::agent_mind::agents_root();
    let saved = record_workspace_prompt_learning_at(
        &root,
        workspace_id,
        thread_id,
        user_prompt,
        assistant_reply,
    )
    .unwrap_or_default();
    if !saved.is_empty() {
        if let Ok((_, summary)) = list_agent_learnings_at(&root, WORKSPACE_LEARNING_DIR) {
            emit_agent_learning_updated(WORKSPACE_LEARNING_DIR, &summary);
        }
    }
    saved
}

pub fn resolve_agent_bound_workspace_ids(agent_id: &str) -> Vec<String> {
    let agent_opt = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
    let mut ids: Vec<String> = Vec::new();
    let mut has_explicit_places = false;
    if let Some(agent) = agent_opt.as_ref() {
        for raw in &agent.place_display_names {
            if let Some(ws_id) = crate::agents::find_matching_workspace_id_for_place(raw) {
                if !ids.contains(&ws_id) {
                    ids.push(ws_id);
                }
            }
        }
        let place_roots = crate::agents::resolve_agent_place_roots_only(&agent.place_display_names);
        has_explicit_places = !ids.is_empty() || !place_roots.is_empty();
    }
    if has_explicit_places {
        return ids;
    }
    if let Ok(threads) = crate::persist::threads().lock() {
        for thread in threads.iter() {
            if thread.get("profileId").and_then(|v| v.as_str()) == Some(agent_id)
                && crate::chat::threads::archived_at_ms(thread).is_none()
            {
                if let Some(ws_id) = thread
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    if !ids.iter().any(|existing| existing == ws_id) {
                        ids.push(ws_id.to_string());
                    }
                }
            }
        }
    }
    ids
}

/// Emits `"kite:agent-learning-updated"` strictly outside any store/persist locks.
pub fn emit_agent_learning_updated(agent_id: &str, summary: &AgentLearningSummary) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            "kite:agent-learning-updated",
            serde_json::json!({
                "agentId": agent_id,
                "activeCount": summary.active_count,
                "pendingReviewCount": summary.pending_review_count,
            }),
        );
    }
    if crate::agents::is_argos_primary_agent_id(agent_id) || agent_id == WORKSPACE_LEARNING_DIR {
        crate::remote::schedule_context_mirror_sync_debounced();
    }
}

/// Triggers incremental ODD sync ONCE into `_workspace_learning` + `ProjectMemoryStore`
/// when `odd/tasks/*.md` changes, and notifies bound agents.
pub fn sync_odd_learnings_for_workspace_dir(workspace_dir: &Path) {
    let ws_id = resolve_workspace_id_for_dir(workspace_dir);
    let project_scope_id = format!("project:{}", kite_ctx::derive_project_key(workspace_dir));
    let root = crate::agent_mind::agents_root();
    let roots = [workspace_dir.to_path_buf()];

    let ws_report = sync_odd_learnings_in_roots_at(&root, WORKSPACE_LEARNING_DIR, &roots, false);
    let pm_report = if !crate::agent_mind::memory::is_kite_ctx_disabled(None) {
        crate::context_monitor::shared_context_engine()
            .map_err(|e| e.to_string())
            .and_then(|engine| sync_odd_corpus_to_project_memory_at(workspace_dir, &engine))
    } else {
        Ok(OddSyncReport::default())
    };

    let ws_changed = ws_report
        .as_ref()
        .is_ok_and(|r| r.added_count > 0 || r.updated_count > 0);
    let pm_changed = pm_report
        .as_ref()
        .is_ok_and(|r| r.added_count > 0 || r.updated_count > 0 || r.synced_files > 0);
    if !ws_changed && !pm_changed {
        return;
    }

    if let Ok((_, ws_summary)) = list_agent_learnings_at(&root, WORKSPACE_LEARNING_DIR) {
        emit_agent_learning_updated(WORKSPACE_LEARNING_DIR, &ws_summary);
    }

    let agents_list: Vec<crate::persist::AgentProfile> = crate::persist::agents()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();

    for agent in agents_list {
        let mut bound_ids = resolve_agent_bound_workspace_ids(&agent.id);
        let matches_id = ws_id
            .as_ref()
            .is_some_and(|id| bound_ids.iter().any(|b| b == id));
        let matches_path = crate::agent_mind::memory::resolve_agent_workspace_roots(
            Some(&agent),
            &agent.id,
        )
        .iter()
        .any(|r| {
            r == workspace_dir
                || r.canonicalize()
                    .ok()
                    .zip(workspace_dir.canonicalize().ok())
                    .is_some_and(|(a, b)| a == b)
        });
        if !matches_id && !matches_path {
            continue;
        }
        if !bound_ids.contains(&project_scope_id) {
            bound_ids.push(project_scope_id.clone());
        }
        if let Ok(summary) = get_agent_learning_summary_at(&root, &agent.id, &bound_ids) {
            emit_agent_learning_updated(&agent.id, &summary);
        }
    }
}

pub fn purge_legacy_odd_learnings_at(
    root: &Path,
    agent_id: &str,
    dry_run: bool,
) -> Result<usize, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let count = {
        let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_learned_store_unlocked(root, agent_id)?;
        let count = store
            .entries
            .iter()
            .filter(|entry| entry.source_kind == "odd")
            .count();
        if !dry_run {
            let odd_state = odd_sync_state_path(root, agent_id)?;
            if count > 0 || store.last_odd_sync_unix_ms.is_some() {
                store.entries.retain(|entry| entry.source_kind != "odd");
                store.last_odd_sync_unix_ms = None;
                save_learned_store_unlocked(root, agent_id, &store)?;
            }
            if odd_state.is_file() {
                let _ = fs::remove_file(&odd_state);
            }
        }
        count
    };
    if !dry_run && count > 0 {
        let _ = sync_memory_files_at(root, agent_id);
        if agent_id != WORKSPACE_LEARNING_DIR {
            let _ = sync_agent_instructions(root, agent_id);
        }
    }
    Ok(count)
}

/// Removes prompt-echo chains, ephemeral voice-filler entries, and cross-workspace leaks
/// from `learned.json` and `MEMORY.md` / `memory.txt`, preserving valid operational notes and headers.
pub fn purge_noisy_learnings_and_memory_at(
    root: &Path,
    agent_id: &str,
    active_workspace_id: Option<&str>,
) -> Result<NoisePurgeReport, AgentMindError> {
    validate_learning_scope_id(agent_id)?;
    let active_ws = active_workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let removed_learned = {
        let _guard = learning_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_learned_store_unlocked(root, agent_id)?;
        let before = store.entries.len();
        store.entries.retain(|entry| {
            !is_prompt_echo_or_injected_context(&entry.text)
                && !is_ephemeral_conversational_clause(&entry.text)
                && entry_matches_workspace_filter(entry, active_ws)
        });
        let removed = before.saturating_sub(store.entries.len());
        if removed > 0 {
            save_learned_store_unlocked(root, agent_id, &store)?;
        }
        removed
    };

    let mut removed_memory_lines = 0usize;
    if agent_id != WORKSPACE_LEARNING_DIR {
        let _ = sync_memory_files_at(root, agent_id);
        let md_path = crate::agent_mind::home::memory_markdown_path(root, agent_id);
        let txt_path = crate::agent_mind::memory::memory_path(root, agent_id, "memory")?;

        let raw_opt = match read_regular(&md_path) {
            Ok(Some(bytes)) => Some(String::from_utf8_lossy(&bytes).to_string()),
            Ok(None) => match read_regular(&txt_path) {
                Ok(Some(bytes)) => Some(String::from_utf8_lossy(&bytes).to_string()),
                Ok(None) => None,
                Err(_) => {
                    return Err(AgentMindError::new(
                        "agent_data_unreadable",
                        "Agent memory.txt could not be read.",
                    ));
                }
            },
            Err(_) => {
                return Err(AgentMindError::new(
                    "agent_data_unreadable",
                    "Agent MEMORY.md could not be read.",
                ));
            }
        };

        if let Some(raw) = raw_opt {
            let mut kept_lines: Vec<String> = Vec::new();
            for line in raw.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') {
                    kept_lines.push(line.to_string());
                    continue;
                }
                let body = trimmed
                    .strip_prefix("- ")
                    .or_else(|| trimmed.strip_prefix("* "))
                    .unwrap_or(trimmed)
                    .trim();
                let noisy = is_prompt_echo_or_injected_context(trimmed)
                    || is_prompt_echo_or_injected_context(body)
                    || is_ephemeral_conversational_clause(body)
                    || crate::agent_mind::memory::is_routine_boilerplate_text(body);
                if noisy {
                    removed_memory_lines += 1;
                } else {
                    kept_lines.push(line.to_string());
                }
            }

            if removed_memory_lines > 0 {
                let mut cleaned = kept_lines.join("\n").trim().to_string();
                if !cleaned.is_empty() {
                    cleaned.push('\n');
                }
                atomic_write_bytes(root, &txt_path, cleaned.as_bytes())?;
                atomic_write_bytes(root, &md_path, cleaned.as_bytes())?;
                if crate::agent_mind::utils::is_uuid(agent_id) {
                    let _ = sync_agent_instructions(root, agent_id);
                }
            }
        }
    }

    Ok(NoisePurgeReport {
        removed_learned,
        removed_memory_lines,
    })
}

#[cfg(test)]
mod purge_tests {
    use super::*;

    #[test]
    fn purge_legacy_odd_learnings_respects_dry_run_and_preserves_prompt_manual_and_dismissed() {
        let root = std::env::temp_dir().join(format!("kite-purge-odd-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        assert_eq!(purge_legacy_odd_learnings_at(&root, &aid, false).unwrap(), 0);

        let store = LearnedStoreFile {
            schema_version: 1,
            entries: vec![
                AgentLearningRecord {
                    id: "odd-1".to_string(),
                    agent_id: aid.clone(),
                    text: "Legacy ODD note".to_string(),
                    summary: "Legacy ODD note".to_string(),
                    category: "decision".to_string(),
                    source_kind: "odd".to_string(),
                    source_ref: "odd/tasks/foo.md".to_string(),
                    workspace_id: None,
                    linked_thread_id: None,
                    status: "active".to_string(),
                    confidence: "explicit".to_string(),
                    learned_at_unix_ms: 10,
                    last_seen_at_unix_ms: 10,
                    seen_count: 1,
                    pinned: false,
                },
                AgentLearningRecord {
                    id: "prompt-1".to_string(),
                    agent_id: aid.clone(),
                    text: "Keep prompt preference".to_string(),
                    summary: "Keep prompt preference".to_string(),
                    category: "preference".to_string(),
                    source_kind: "prompt".to_string(),
                    source_ref: "chat".to_string(),
                    workspace_id: None,
                    linked_thread_id: None,
                    status: "active".to_string(),
                    confidence: "explicit".to_string(),
                    learned_at_unix_ms: 20,
                    last_seen_at_unix_ms: 20,
                    seen_count: 1,
                    pinned: false,
                },
                AgentLearningRecord {
                    id: "manual-1".to_string(),
                    agent_id: aid.clone(),
                    text: "Keep manual guardrail".to_string(),
                    summary: "Keep manual guardrail".to_string(),
                    category: "constraint".to_string(),
                    source_kind: "manual".to_string(),
                    source_ref: "builder".to_string(),
                    workspace_id: None,
                    linked_thread_id: None,
                    status: "active".to_string(),
                    confidence: "explicit".to_string(),
                    learned_at_unix_ms: 30,
                    last_seen_at_unix_ms: 30,
                    seen_count: 1,
                    pinned: true,
                },
            ],
            dismissed_keys: vec!["dismissed legacy key".to_string()],
            last_odd_sync_unix_ms: Some(12345),
        };
        save_learned_store_unlocked(&root, &aid, &store).unwrap();
        let odd_state = odd_sync_state_path(&root, &aid).unwrap();
        fs::write(&odd_state, "{}").unwrap();

        // Dry run counts ODD entry without deleting anything
        assert_eq!(purge_legacy_odd_learnings_at(&root, &aid, true).unwrap(), 1);
        assert!(odd_state.is_file());
        let after_dry = load_learned_store_unlocked(&root, &aid).unwrap();
        assert_eq!(after_dry.entries.len(), 3);

        // Actual purge removes ODD entry + odd_sync_state.json, keeps prompt/manual + dismissed_keys
        assert_eq!(purge_legacy_odd_learnings_at(&root, &aid, false).unwrap(), 1);
        assert!(!odd_state.exists());
        let after_purge = load_learned_store_unlocked(&root, &aid).unwrap();
        assert_eq!(after_purge.entries.len(), 2);
        assert!(after_purge.entries.iter().any(|e| e.id == "prompt-1"));
        assert!(after_purge.entries.iter().any(|e| e.id == "manual-1"));
        assert_eq!(after_purge.dismissed_keys, vec!["dismissed legacy key".to_string()]);
        assert_eq!(after_purge.last_odd_sync_unix_ms, None);

        // Idempotent second call returns 0
        assert_eq!(purge_legacy_odd_learnings_at(&root, &aid, false).unwrap(), 0);

        let _ = fs::remove_dir_all(&root);
    }
}

#[cfg(test)]
mod hygiene_tests {
    use super::*;

    fn make_record(
        agent_id: &str,
        id: &str,
        text: &str,
        workspace_id: Option<&str>,
    ) -> AgentLearningRecord {
        AgentLearningRecord {
            id: id.to_string(),
            agent_id: agent_id.to_string(),
            text: text.to_string(),
            summary: clean_single_line(text, 140),
            category: "preference".to_string(),
            source_kind: "prompt".to_string(),
            source_ref: "thread:t1".to_string(),
            workspace_id: workspace_id.map(str::to_string),
            linked_thread_id: Some("t1".to_string()),
            status: "active".to_string(),
            confidence: "explicit".to_string(),
            learned_at_unix_ms: 100,
            last_seen_at_unix_ms: 100,
            seen_count: 1,
            pinned: false,
        }
    }

    #[test]
    fn filters_voice_filler_and_four_level_prompt_echo_chains_while_keeping_valid_rules() {
        let noisy_clauses = [
            "Quiero que me ayudes con esto",
            "Quiero que continúes con lo recomendado",
            "Quiero que hagas el refactor",
            "Vamos con lo recomendado",
            "Entonces, bueno, arrancamos",
            "Eh, básicamente eso",
            "Por el momento sería eso",
            "y siempre se cargan.",
            "quiero que hagas todo",
            "I want you to help me debug this",
            "Let's go with option A",
            "For now that's it",
            "- [Constraint · thread:t1] - [Preference · thread:t0] - [Dislike · thread:t-1] - [Decision · thread:t-2] old echo",
            "Do NOT repeat these previously dismissed suggestions",
            "[Agent Mind Update] synced",
            "--- Agent Instructions ---",
            "Existing Slices in This Focus: foo",
        ];

        for clause in noisy_clauses {
            assert!(
                extract_reflection_candidates(clause, "").is_empty(),
                "expected noisy clause to be filtered: {clause}"
            );
        }

        let valid_clauses = [
            "Never push to main without approval",
            "No quiero que se precarguen todas las conversaciones porque consume mucha memoria",
            "Always use Conventional Commits",
            "Prefer concise Spanish replies",
            "No quiero clonar exacto, sino adaptar con nuestra identidad",
        ];

        for clause in valid_clauses {
            let extracted = extract_reflection_candidates(clause, "");
            assert!(
                !extracted.is_empty(),
                "expected valid enduring rule to pass: {clause}"
            );
        }
    }

    #[test]
    fn workspace_scoped_guardrails_isolate_other_workspaces() {
        let root = std::env::temp_dir().join(format!("kite-ws-learn-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        let store = LearnedStoreFile {
            schema_version: 1,
            entries: vec![
                make_record(&aid, "global-1", "Always use Conventional Commits", None),
                make_record(
                    &aid,
                    "ws-a-1",
                    "Prefer Canto UI squircle tokens in this repo",
                    Some("ws-a"),
                ),
                make_record(
                    &aid,
                    "ws-b-1",
                    "Never touch legacy billing tables in ws-b",
                    Some("ws-b"),
                ),
            ],
            dismissed_keys: Vec::new(),
            last_odd_sync_unix_ms: None,
        };
        save_learned_store_unlocked(&root, &aid, &store).unwrap();

        let loaded_a = load_active_learned_entries_for_workspace_at(&root, &aid, Some("ws-a"));
        assert_eq!(loaded_a.len(), 2);
        assert!(loaded_a.iter().any(|e| e.id == "global-1"));
        assert!(loaded_a.iter().any(|e| e.id == "ws-a-1"));
        assert!(!loaded_a.iter().any(|e| e.id == "ws-b-1"));

        let section_a =
            format_learned_guardrails_section_for_workspace_at(&root, &aid, Some("ws-a"), 2000)
                .expect("guardrails for ws-a");
        assert!(section_a.contains("Conventional Commits"));
        assert!(section_a.contains("squircle tokens"));
        assert!(!section_a.contains("legacy billing tables"));

        let section_all = format_learned_guardrails_section_at(&root, &aid, 2000).unwrap();
        assert!(section_all.contains("legacy billing tables"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn purge_noisy_learnings_and_memory_removes_echoes_filler_and_foreign_workspace_entries() {
        let root = std::env::temp_dir().join(format!("kite-purge-noise-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        let store = LearnedStoreFile {
            schema_version: 1,
            entries: vec![
                make_record(&aid, "keep-1", "Always use Conventional Commits", Some("ws-a")),
                make_record(
                    &aid,
                    "noise-echo",
                    "- [Constraint · thread:t1] - [Preference · thread:t0] nested echo",
                    None,
                ),
                make_record(&aid, "noise-filler", "Quiero que me ayudes con esto", None),
                make_record(
                    &aid,
                    "foreign-ws",
                    "Prefer Python poetry in foreign repo",
                    Some("ws-other"),
                ),
            ],
            dismissed_keys: Vec::new(),
            last_odd_sync_unix_ms: None,
        };
        save_learned_store_unlocked(&root, &aid, &store).unwrap();

        let mem_content = [
            "# Memory",
            "- Always run scoped cargo tests before committing.",
            "- [Preference · thread:t1] recursive echo line",
            "- Quiero que continúes con lo recomendado",
            "HEARTBEAT_OK",
            "- Builder prefers Spanish chat replies and English technical artifacts.",
        ]
        .join("\n");
        fs::write(root.join(&aid).join("MEMORY.md"), &mem_content).unwrap();
        fs::write(root.join(&aid).join("memory.txt"), &mem_content).unwrap();

        let report =
            purge_noisy_learnings_and_memory_at(&root, &aid, Some("ws-a")).unwrap();
        assert_eq!(report.removed_learned, 3);
        assert_eq!(report.removed_memory_lines, 3);

        let cleaned_store = load_learned_store_unlocked(&root, &aid).unwrap();
        assert_eq!(cleaned_store.entries.len(), 1);
        assert_eq!(cleaned_store.entries[0].id, "keep-1");

        let cleaned_md = fs::read_to_string(root.join(&aid).join("MEMORY.md")).unwrap();
        assert!(cleaned_md.contains("# Memory"));
        assert!(cleaned_md.contains("Always run scoped cargo tests"));
        assert!(cleaned_md.contains("Builder prefers Spanish chat replies"));
        assert!(!cleaned_md.contains("recursive echo line"));
        assert!(!cleaned_md.contains("Quiero que continúes"));
        assert!(!cleaned_md.contains("HEARTBEAT_OK"));

        let _ = fs::remove_dir_all(&root);
    }
}
