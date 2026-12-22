pub use crate::agent_mind::first_run::{
    count_completed_turns_for_agent, first_run_rules_for_posture, FIRST_RUN_RULES,
    PROACTIVE_FIRST_RUN_RULES,
};
use crate::agent_mind::memory::{revision_matches, sync_agent_instructions};
use crate::agent_mind::types::{AgentMindError, MEMORY_BYTE_LIMIT};
use crate::agent_mind::utils::{
    ensure_agent_id, has_disallowed_control, modified_ms, prepare_file, read_regular,
    read_text_record, sha256_hex, windows_device_name,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static MIND_HASHES_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
fn mind_hashes_lock() -> &'static Mutex<()> { MIND_HASHES_LOCK.get_or_init(|| Mutex::new(())) }

pub const MAX_MEMORY_TOPICS: usize = 100;
pub const MAX_TOPIC_BYTES: usize = 20_480;

fn default_schema_version() -> u32 { 1 }
fn now_unix_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}
fn err(code: &str, msg: &str) -> AgentMindError { AgentMindError::new(code, msg) }
fn write_bytes(root: &Path, path: &Path, bytes: impl AsRef<[u8]>, msg: &str) -> Result<(), AgentMindError> {
    prepare_file(root, path)?;
    fs::write(path, bytes).map_err(|_| err("agent_data_failed", msg))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTopicSummary {
    pub slug: String,
    pub title: String,
    pub preview: String,
    pub byte_size: usize,
    pub revision: String,
    pub updated_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryTopicDocument {
    pub schema_version: u32,
    pub agent_id: String,
    pub slug: String,
    pub title: String,
    pub preview: String,
    pub content: String,
    pub byte_size: usize,
    pub revision: String,
    pub updated_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MindFileSnapshot {
    pub sha256: String,
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default)]
    pub updated_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct MindHashesState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub files: BTreeMap<String, MindFileSnapshot>,
    #[serde(default)]
    pub baseline_hashes: BTreeMap<String, String>,
    #[serde(default)]
    pub last_synced_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MindFileDelta {
    pub file: String,
    pub status: String,
    pub added_lines: Vec<String>,
    pub removed_lines: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AgentMindDelta {
    pub changed: bool,
    pub changed_files: Vec<String>,
    pub diff_summary: String,
    pub notices: Vec<String>,
    #[serde(default)]
    pub file_deltas: Vec<MindFileDelta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ForgetFactResult {
    pub agent_id: String,
    pub query: String,
    pub removed_count: usize,
    pub affected_files: Vec<String>,
    pub removed_lines: Vec<String>,
}

pub fn soul_path(root: &Path, agent_id: &str) -> PathBuf { root.join(agent_id).join("SOUL.md") }
pub fn memory_markdown_path(root: &Path, agent_id: &str) -> PathBuf { root.join(agent_id).join("MEMORY.md") }
/// Shared cross-agent user profile (`<agents_root>/USER.md`) synchronized with legacy `user.txt`.
pub fn shared_user_markdown_path(root: &Path) -> PathBuf { root.join("USER.md") }
pub fn memory_topics_dir(root: &Path, agent_id: &str) -> PathBuf { root.join(agent_id).join("memory") }
pub fn mind_hashes_path(root: &Path, agent_id: &str) -> PathBuf { root.join(agent_id).join("mind_hashes.json") }
pub fn agent_metadata_path(root: &Path, agent_id: &str) -> PathBuf { root.join(agent_id).join("agent.json") }

/// Keeps shared `USER.md` and legacy `user.txt` bidirectionally synchronized at `<agents_root>`.
pub fn sync_shared_user_files_at(root: &Path) -> Result<(), AgentMindError> {
    let txt_path = root.join("user.txt");
    let md_path = shared_user_markdown_path(root);
    let txt_bytes = read_regular(&txt_path).map_err(|_| err("agent_data_unreadable", "Shared user.txt could not be read."))?;
    let md_bytes = read_regular(&md_path).map_err(|_| err("agent_data_unreadable", "Shared USER.md could not be read."))?;
    match (txt_bytes, md_bytes) {
        (None, None) => Ok(()),
        (Some(txt), None) => write_bytes(root, &md_path, txt, "Could not sync shared USER.md."),
        (None, Some(md)) => write_bytes(root, &txt_path, md, "Could not sync shared user.txt."),
        (Some(txt), Some(md)) if txt == md => Ok(()),
        (Some(txt), Some(md)) => {
            if modified_ms(&md_path).unwrap_or(0) >= modified_ms(&txt_path).unwrap_or(0) {
                write_bytes(root, &txt_path, md, "Could not sync shared user.txt.")
            } else {
                write_bytes(root, &md_path, txt, "Could not sync shared USER.md.")
            }
        }
    }
}

/// Validates a memory topic slug strictly (`[a-z0-9_-]{1,64}`), rejecting traversal and device names.
pub fn validate_topic_slug(raw: &str) -> Result<String, AgentMindError> {
    if raw != raw.trim() || raw.is_empty() || raw.len() > 64 {
        return Err(err("agent_data_unsafe", "Topic slug must be 1 to 64 lowercase alphanumeric, hyphen, or underscore characters."));
    }
    if raw.contains("..") || raw.contains('/') || raw.contains('\\') || raw.contains(':') || has_disallowed_control(raw) || windows_device_name(raw) {
        return Err(err("agent_data_unsafe", "That topic slug is not safe to store."));
    }
    if !raw.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_') {
        return Err(err("agent_data_unsafe", "Topic slug must contain only lowercase letters, digits, '-' or '_'."));
    }
    Ok(raw.to_string())
}

pub fn topic_file_path(root: &Path, agent_id: &str, slug: &str) -> Result<PathBuf, AgentMindError> {
    ensure_agent_id(agent_id)?;
    Ok(memory_topics_dir(root, agent_id).join(format!("{}.md", validate_topic_slug(slug)?)))
}

fn load_mind_hashes_at(root: &Path, agent_id: &str) -> Option<MindHashesState> {
    let raw = fs::read_to_string(mind_hashes_path(root, agent_id)).ok()?;
    serde_json::from_str::<MindHashesState>(&raw).ok()
}

fn save_mind_hashes_at(root: &Path, agent_id: &str, state: &MindHashesState) -> Result<(), AgentMindError> {
    let body = serde_json::to_string_pretty(state).map_err(|_| err("agent_data_failed", "Could not serialize mind hash state."))?;
    write_bytes(root, &mind_hashes_path(root, agent_id), body, "Could not store mind hash state.")
}

pub fn set_mind_baseline_hash_at(root: &Path, agent_id: &str, key: &str, sha256: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let (clean_key, clean_sha) = (key.trim(), sha256.trim());
    if clean_key.is_empty() { return Err(err("agent_data_failed", "Baseline hash key cannot be empty.")); }
    if clean_sha.is_empty() { return Err(err("agent_data_failed", "Baseline hash value cannot be empty.")); }
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_mind_hashes_at(root, agent_id).unwrap_or_else(|| MindHashesState {
        schema_version: 1, files: BTreeMap::new(), baseline_hashes: BTreeMap::new(), last_synced_at_unix_ms: 0,
    });
    state.baseline_hashes.insert(clean_key.to_string(), clean_sha.to_string());
    save_mind_hashes_at(root, agent_id, &state)
}

pub fn get_mind_baseline_hash_at(root: &Path, agent_id: &str, key: &str) -> Result<Option<String>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_key = key.trim();
    if clean_key.is_empty() { return Ok(None); }
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    Ok(load_mind_hashes_at(root, agent_id).and_then(|s| s.baseline_hashes.get(clean_key).cloned()))
}

fn merge_unique_memory_lines(primary: &str, secondary: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for line in primary.lines().chain(secondary.lines()) {
        let trimmed = line.trim();
        if !trimmed.is_empty() && seen.insert(trimmed.to_string()) {
            lines.push(line.trim_end_matches('\r').to_string());
        }
    }
    if lines.is_empty() { String::new() } else { format!("{}\n", lines.join("\n")) }
}

/// Keeps `MEMORY.md` and legacy `memory.txt` bidirectionally synchronized without dropping notes.
pub fn sync_memory_files_at(root: &Path, agent_id: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let txt_path = root.join(agent_id).join("memory.txt");
    let md_path = memory_markdown_path(root, agent_id);
    let txt_bytes = read_regular(&txt_path).map_err(|_| err("agent_data_unreadable", "memory.txt could not be read."))?;
    let md_bytes = read_regular(&md_path).map_err(|_| err("agent_data_unreadable", "MEMORY.md could not be read."))?;
    match (txt_bytes, md_bytes) {
        (None, None) => Ok(()),
        (Some(txt), None) => write_bytes(root, &md_path, txt, "Could not sync MEMORY.md."),
        (None, Some(md)) => write_bytes(root, &txt_path, md, "Could not sync memory.txt."),
        (Some(txt), Some(md)) if txt == md => Ok(()),
        (Some(txt), Some(md)) => {
            let (Ok(txt_str), Ok(md_str)) = (String::from_utf8(txt.clone()), String::from_utf8(md.clone())) else {
                return Ok(());
            };
            let prev_md_sha = load_mind_hashes_at(root, agent_id)
                .and_then(|s| s.files.get("MEMORY.md").map(|f| f.sha256.clone()));
            let (txt_sha, md_sha) = (sha256_hex(&txt), sha256_hex(&md));
            if prev_md_sha.as_deref() == Some(txt_sha.as_str()) && prev_md_sha.as_deref() != Some(md_sha.as_str()) {
                return write_bytes(root, &txt_path, md, "Could not sync memory.txt.");
            }
            if prev_md_sha.as_deref() == Some(md_sha.as_str()) && prev_md_sha.as_deref() != Some(txt_sha.as_str()) {
                return write_bytes(root, &md_path, txt, "Could not sync MEMORY.md.");
            }
            let (txt_mtime, md_mtime) = (modified_ms(&txt_path).unwrap_or(0), modified_ms(&md_path).unwrap_or(0));
            if md_mtime > txt_mtime || (md_mtime == txt_mtime && txt_str.trim().is_empty() && !md_str.trim().is_empty()) {
                write_bytes(root, &txt_path, md, "Could not sync memory.txt.")
            } else if txt_mtime > md_mtime || (md_str.trim().is_empty() && !txt_str.trim().is_empty()) {
                write_bytes(root, &md_path, txt, "Could not sync MEMORY.md.")
            } else {
                let merged = merge_unique_memory_lines(&txt_str, &md_str);
                write_bytes(root, &txt_path, &merged, "Could not sync memory.txt.")?;
                write_bytes(root, &md_path, &merged, "Could not sync MEMORY.md.")
            }
        }
    }
}

pub fn load_agent_soul_at(root: &Path, agent_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let record = read_text_record(&soul_path(root, agent_id), "soulUnreadable");
    Ok(json!({
        "schemaVersion": 1, "agentId": agent_id, "soul": record.text,
        "revision": record.revision, "updatedAtUnixMs": record.updated_at, "readIssue": record.issue,
    }))
}

pub fn write_agent_soul_at(root: &Path, agent_id: &str, soul: &str, expected_revision: Option<&str>) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if soul.len() > MEMORY_BYTE_LIMIT {
        return Err(err("agent_data_too_large", "SOUL.md exceeds Kite's safe limit."));
    }
    let path = soul_path(root, agent_id);
    if expected_revision.is_some() { revision_matches(&path, expected_revision)?; }
    write_bytes(root, &path, soul, "Kite could not store SOUL.md.")?;
    let _ = sync_agent_home_metadata_at(root, agent_id);
    let _ = sync_agent_instructions(root, agent_id);
    crate::remote::schedule_context_mirror_sync_debounced();
    load_agent_soul_at(root, agent_id)
}

/// Agent-initiated `SOUL.md` edits ALWAYS route through explicit builder review (`PendingMindWrite`).
pub fn write_agent_soul_from_agent_at(
    root: &Path, agent_id: &str, proposed_soul: &str, reason: Option<&str>,
) -> Result<crate::agent_mind::pending_writes::PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if proposed_soul.len() > MEMORY_BYTE_LIMIT {
        return Err(err("agent_data_too_large", "SOUL.md exceeds Kite's safe limit."));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(proposed_soul);
    if scan.blocked {
        return Err(err("agent_data_unsafe", "SOUL.md edit blocked by security scan (prompt injection or exfiltration pattern)."));
    }
    let clean = scan.sanitized_text;
    let current = load_agent_soul_at(root, agent_id).ok()
        .and_then(|v| v.get("soul").and_then(Value::as_str).map(str::to_string)).unwrap_or_default();
    let (summary_diff, unified) = kite_ctx::compute_compact_diff(&current, &clean);
    crate::agent_mind::pending_writes::stage_pending_write_at(
        root, agent_id,
        crate::agent_mind::pending_writes::NewPendingMindWrite {
            target_kind: "soul".to_string(),
            target_id: "SOUL.md".to_string(),
            action: "replace".to_string(),
            summary: format!("Proposed SOUL.md update ({summary_diff})"),
            diff_preview: unified,
            proposed_content: clean,
            origin: "agent".to_string(),
            reason: Some(reason.map(str::trim).filter(|s| !s.is_empty()).unwrap_or("SOUL.md edits always require explicit builder review.").to_string()),
        },
    )
}

fn topic_title_and_preview(slug: &str, content: &str) -> (String, String) {
    let mut title = slug.to_string();
    let mut preview = String::new();
    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() { continue; }
        if let Some(heading) = trimmed.strip_prefix('#') {
            let clean = heading.trim_start_matches('#').trim();
            if !clean.is_empty() && title == slug { title = clean.chars().take(80).collect(); continue; }
        }
        if preview.is_empty() { preview = trimmed.chars().take(140).collect(); break; }
    }
    (title, preview)
}

pub fn list_agent_memory_topics_at(root: &Path, agent_id: &str) -> Result<Vec<MemoryTopicSummary>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let entries = match fs::read_dir(memory_topics_dir(root, agent_id)) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => return Err(err("agent_data_unreadable", "Could not list memory topics.")),
    };
    let mut topics = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !fs::symlink_metadata(&path).map(|m| m.file_type().is_file()).unwrap_or(false) { continue; }
        if !path.extension().and_then(|e| e.to_str()).map(|e| e.eq_ignore_ascii_case("md")).unwrap_or(false) { continue; }
        let Some(Ok(slug)) = path.file_stem().and_then(|s| s.to_str()).map(validate_topic_slug) else { continue; };
        let Ok(Some(bytes)) = read_regular(&path) else { continue; };
        if bytes.len() > MAX_TOPIC_BYTES { continue; }
        let Ok(content) = String::from_utf8(bytes.clone()) else { continue; };
        let (title, preview) = topic_title_and_preview(&slug, &content);
        topics.push(MemoryTopicSummary {
            slug, title, preview, byte_size: bytes.len(),
            revision: sha256_hex(&bytes), updated_at_unix_ms: modified_ms(&path),
        });
    }
    topics.sort_by(|a, b| a.slug.cmp(&b.slug));
    Ok(topics)
}

pub fn read_agent_memory_topic_at(root: &Path, agent_id: &str, slug: &str) -> Result<MemoryTopicDocument, AgentMindError> {
    let path = topic_file_path(root, agent_id, slug)?;
    let clean_slug = validate_topic_slug(slug)?;
    let bytes = match read_regular(&path) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => return Err(err("agent_data_unreadable", "Memory topic does not exist.")),
        Err(_) => return Err(err("agent_data_unreadable", "Memory topic could not be read.")),
    };
    if bytes.len() > MAX_TOPIC_BYTES {
        return Err(err("agent_data_too_large", "Memory topic exceeds the 20 KB limit."));
    }
    let content = String::from_utf8(bytes.clone()).map_err(|_| err("agent_data_unreadable", "Memory topic is not valid UTF-8."))?;
    let (title, preview) = topic_title_and_preview(&clean_slug, &content);
    Ok(MemoryTopicDocument {
        schema_version: 1, agent_id: agent_id.to_string(), slug: clean_slug,
        title, preview, content, byte_size: bytes.len(),
        revision: sha256_hex(&bytes), updated_at_unix_ms: modified_ms(&path),
    })
}

pub fn write_agent_memory_topic_at(
    root: &Path, agent_id: &str, slug: &str, content: &str, expected_revision: Option<&str>,
) -> Result<MemoryTopicDocument, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    let path = topic_file_path(root, agent_id, &clean_slug)?;
    if content.len() > MAX_TOPIC_BYTES {
        return Err(err("agent_data_too_large", "Memory topic exceeds the 20 KB limit."));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(content);
    if scan.blocked {
        return Err(err("agent_data_unsafe", "Memory topic blocked by security scan (prompt injection or exfiltration pattern)."));
    }
    prepare_file(root, &path)?;
    if !path.exists() && list_agent_memory_topics_at(root, agent_id)?.len() >= MAX_MEMORY_TOPICS {
        return Err(err("memory_topics_limit", "Maximum of 100 memory topic files reached."));
    }
    if expected_revision.is_some() { revision_matches(&path, expected_revision)?; }
    fs::write(&path, scan.sanitized_text.as_bytes()).map_err(|_| err("agent_data_failed", "Could not write memory topic."))?;
    let _ = sync_agent_home_metadata_at(root, agent_id);
    let _ = sync_agent_instructions(root, agent_id);
    crate::remote::schedule_context_mirror_sync_debounced();
    read_agent_memory_topic_at(root, agent_id, &clean_slug)
}

pub enum AgentTopicWriteOutcome {
    Committed(MemoryTopicDocument),
    Staged(crate::agent_mind::pending_writes::PendingMindWrite),
}

pub fn write_agent_memory_topic_from_agent_at(
    root: &Path, agent_id: &str, slug: &str, content: &str,
) -> Result<AgentTopicWriteOutcome, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    if content.len() > MAX_TOPIC_BYTES {
        return Err(err("agent_data_too_large", "Memory topic exceeds the 20 KB limit."));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(content);
    if scan.blocked {
        return Err(err("agent_data_unsafe", "Memory topic blocked by security scan (prompt injection or exfiltration pattern)."));
    }
    let requires_approval = crate::persist::stores_initialized()
        && crate::agents::load_agent_autonomy_config(agent_id).memory_write_approval == Some(true);
    if requires_approval {
        let preview: String = scan.sanitized_text.chars().take(400).collect();
        let staged = crate::agent_mind::pending_writes::stage_pending_write_at(
            root, agent_id,
            crate::agent_mind::pending_writes::NewPendingMindWrite {
                target_kind: "topic".to_string(),
                target_id: clean_slug.clone(),
                action: "write".to_string(),
                summary: format!("Write memory topic memory/{clean_slug}.md"),
                diff_preview: preview,
                proposed_content: scan.sanitized_text,
                origin: "agent".to_string(),
                reason: Some("memoryWriteApproval is enabled for this agent".to_string()),
            },
        )?;
        return Ok(AgentTopicWriteOutcome::Staged(staged));
    }
    Ok(AgentTopicWriteOutcome::Committed(write_agent_memory_topic_at(root, agent_id, &clean_slug, &scan.sanitized_text, None)?))
}

pub fn delete_agent_memory_topic_at(
    root: &Path, agent_id: &str, slug: &str, expected_revision: Option<&str>,
) -> Result<Value, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    let path = topic_file_path(root, agent_id, &clean_slug)?;
    if !path.exists() { return Err(err("agent_data_unreadable", "Memory topic does not exist.")); }
    if let Some(rev) = expected_revision.filter(|s| !s.trim().is_empty()) {
        revision_matches(&path, Some(rev))?;
    }
    fs::remove_file(&path).map_err(|_| err("agent_data_failed", "Could not remove memory topic."))?;
    let _ = sync_agent_home_metadata_at(root, agent_id);
    let _ = sync_agent_instructions(root, agent_id);
    crate::remote::schedule_context_mirror_sync_debounced();
    Ok(json!({ "deleted": true, "agentId": agent_id, "slug": clean_slug, "topics": list_agent_memory_topics_at(root, agent_id)? }))
}

pub fn sync_agent_home_metadata_at(root: &Path, agent_id: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let agent_opt = crate::persist::agents().lock().ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
    let topic_slugs: Vec<String> = list_agent_memory_topics_at(root, agent_id).unwrap_or_default().into_iter().map(|t| t.slug).collect();
    let has_soul = soul_path(root, agent_id).is_file();
    let has_memory = memory_markdown_path(root, agent_id).is_file() || root.join(agent_id).join("memory.txt").is_file();
    let provenance = crate::persist::get_agent_provenance(agent_id);
    let payload = json!({
        "schemaVersion": 1, "agentId": agent_id,
        "name": agent_opt.as_ref().map(|a| a.name.as_str()),
        "engine": agent_opt.as_ref().map(|a| a.engine.as_str()),
        "purpose": agent_opt.as_ref().map(|a| a.purpose.as_str()),
        "brief": agent_opt.as_ref().map(|a| a.brief.as_str()),
        "memoryBudget": agent_opt.as_ref().and_then(|a| a.memory_budget),
        "reflectionMode": agent_opt.as_ref().and_then(|a| a.reflection_mode.as_deref()),
        "proactivePosture": agent_opt.as_ref().map(|a| a.effective_proactive_posture()),
        "placeDisplayNames": agent_opt.as_ref().map(|a| &a.place_display_names),
        "templateId": provenance.template_id,
        "templateVersion": provenance.template_version,
        "reconciledContractVersion": provenance.reconciled_contract_version,
        "hasSoul": has_soul, "hasMemory": has_memory,
        "topicSlugs": topic_slugs, "updatedAtUnixMs": now_unix_ms(),
    });
    let body = serde_json::to_string_pretty(&payload).map_err(|_| err("agent_data_failed", "Could not serialize agent.json."))?;
    write_bytes(root, &agent_metadata_path(root, agent_id), body, "Could not store agent.json.")
}

fn normalize_lines(text: &str) -> Vec<String> {
    text.lines().map(|l| l.trim_end_matches('\r').trim()).filter(|l| !l.is_empty()).map(str::to_string).collect()
}

fn collect_home_file_snapshots(root: &Path, agent_id: &str) -> Result<BTreeMap<String, MindFileSnapshot>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _ = sync_memory_files_at(root, agent_id);
    let mut files = BTreeMap::new();
    for (rel, path) in [("SOUL.md", soul_path(root, agent_id)), ("MEMORY.md", memory_markdown_path(root, agent_id))] {
        if let Ok(Some(bytes)) = read_regular(&path) {
            if let Ok(text) = String::from_utf8(bytes.clone()) {
                files.insert(rel.to_string(), MindFileSnapshot {
                    sha256: sha256_hex(&bytes), lines: normalize_lines(&text), updated_at_unix_ms: modified_ms(&path),
                });
            }
        }
    }
    for topic in list_agent_memory_topics_at(root, agent_id)? {
        if let Ok(doc) = read_agent_memory_topic_at(root, agent_id, &topic.slug) {
            files.insert(format!("memory/{}.md", topic.slug), MindFileSnapshot {
                sha256: doc.revision, lines: normalize_lines(&doc.content), updated_at_unix_ms: doc.updated_at_unix_ms,
            });
        }
    }
    Ok(files)
}

fn diff_normalized_lines(prev: &[String], curr: &[String]) -> (Vec<String>, Vec<String>) {
    let mut prev_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for line in prev { *prev_counts.entry(line.as_str()).or_insert(0) += 1; }
    let mut curr_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for line in curr { *curr_counts.entry(line.as_str()).or_insert(0) += 1; }

    let (mut added, mut removed) = (Vec::new(), Vec::new());
    for line in curr {
        let entry = prev_counts.entry(line.as_str()).or_insert(0);
        if *entry > 0 { *entry -= 1; } else if added.len() < 40 { added.push(line.clone()); }
    }
    for line in prev {
        let entry = curr_counts.entry(line.as_str()).or_insert(0);
        if *entry > 0 { *entry -= 1; } else if removed.len() < 40 { removed.push(line.clone()); }
    }
    (added, removed)
}

pub(crate) fn refresh_mind_hashes_snapshot_at(root: &Path, agent_id: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let current = collect_home_file_snapshots(root, agent_id)?;
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let baseline_hashes = load_mind_hashes_at(root, agent_id).map(|s| s.baseline_hashes).unwrap_or_default();
    save_mind_hashes_at(root, agent_id, &MindHashesState {
        schema_version: 1, files: current, baseline_hashes, last_synced_at_unix_ms: now_unix_ms(),
    })
}

pub fn compute_agent_mind_turn_delta_at(root: &Path, agent_id: &str, record_snapshot: bool) -> Result<AgentMindDelta, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let current = collect_home_file_snapshots(root, agent_id)?;
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let Some(prev_state) = load_mind_hashes_at(root, agent_id) else {
        if record_snapshot {
            save_mind_hashes_at(root, agent_id, &MindHashesState {
                schema_version: 1, files: current, baseline_hashes: BTreeMap::new(), last_synced_at_unix_ms: now_unix_ms(),
            })?;
        }
        return Ok(AgentMindDelta::default());
    };

    let mut all_keys: Vec<String> = prev_state.files.keys().chain(current.keys()).cloned().collect::<HashSet<_>>().into_iter().collect();
    all_keys.sort();
    let (mut changed_files, mut file_deltas, mut notices, mut summary_parts) = (Vec::new(), Vec::new(), Vec::new(), Vec::new());

    for key in all_keys {
        match (prev_state.files.get(&key), current.get(&key)) {
            (None, Some(curr)) => {
                let added: Vec<String> = curr.lines.iter().take(40).cloned().collect();
                let preview = added.first().cloned().unwrap_or_default();
                notices.push(if preview.is_empty() { format!("{key} created ({} lines).", curr.lines.len()) } else { format!("{key} created (+{} lines): \"{preview}\"", curr.lines.len()) });
                summary_parts.push(format!("+ {key} (+{} lines)", curr.lines.len()));
                changed_files.push(key.clone());
                file_deltas.push(MindFileDelta { file: key, status: "added".to_string(), added_lines: added, removed_lines: Vec::new() });
            }
            (Some(prev), None) => {
                let removed: Vec<String> = prev.lines.iter().take(40).cloned().collect();
                notices.push(format!("{key} removed (-{} lines).", prev.lines.len()));
                summary_parts.push(format!("- {key} (-{} lines)", prev.lines.len()));
                changed_files.push(key.clone());
                file_deltas.push(MindFileDelta { file: key, status: "removed".to_string(), added_lines: Vec::new(), removed_lines: removed });
            }
            (Some(prev), Some(curr)) if prev.sha256 != curr.sha256 => {
                let (added, removed) = diff_normalized_lines(&prev.lines, &curr.lines);
                let detail = match (added.first(), removed.first()) {
                    (Some(a), Some(r)) => format!("+ \"{a}\" / - \"{r}\""),
                    (Some(a), None) => format!("+ \"{a}\""),
                    (None, Some(r)) => format!("- \"{r}\""),
                    (None, None) => "formatting updated".to_string(),
                };
                notices.push(format!("{key} changed (+{}/-{} lines): {detail}", added.len(), removed.len()));
                summary_parts.push(format!("~ {key} (+{}/-{})", added.len(), removed.len()));
                changed_files.push(key.clone());
                file_deltas.push(MindFileDelta { file: key, status: "modified".to_string(), added_lines: added, removed_lines: removed });
            }
            _ => {}
        }
    }

    if record_snapshot {
        save_mind_hashes_at(root, agent_id, &MindHashesState {
            schema_version: 1, files: current, baseline_hashes: prev_state.baseline_hashes, last_synced_at_unix_ms: now_unix_ms(),
        })?;
    }
    Ok(AgentMindDelta { changed: !changed_files.is_empty(), changed_files, diff_summary: summary_parts.join("; "), notices, file_deltas })
}

fn filter_core_memory_text(raw: &str, query_lower: &str) -> (String, Vec<String>) {
    const DELIMITER: &str = "\n§\n";
    let mut removed = Vec::new();
    if raw.contains(DELIMITER) {
        let mut kept = Vec::new();
        for entry in raw.split(DELIMITER) {
            let trimmed = entry.trim();
            if trimmed.is_empty() { continue; }
            if trimmed.to_lowercase().contains(query_lower) { removed.push(trimmed.to_string()); } else { kept.push(trimmed.to_string()); }
        }
        return (kept.join(DELIMITER), removed);
    }
    let mut kept_lines = Vec::new();
    for line in raw.lines() {
        let clean = line.trim_end_matches('\r');
        if !clean.trim().is_empty() && clean.to_lowercase().contains(query_lower) {
            removed.push(clean.trim().to_string());
        } else {
            kept_lines.push(clean.to_string());
        }
    }
    let mut updated = kept_lines.join("\n");
    if raw.ends_with('\n') && !updated.is_empty() { updated.push('\n'); }
    (updated, removed)
}

pub fn forget_memory_fact_at(root: &Path, agent_id: &str, fact_query: &str) -> Result<ForgetFactResult, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let query = fact_query.trim();
    if query.is_empty() { return Err(err("agent_data_failed", "Fact query cannot be empty.")); }
    let query_lower = query.to_lowercase();
    sync_memory_files_at(root, agent_id)?;

    let (mut affected_files, mut removed_lines) = (Vec::new(), Vec::new());
    let (md_path, txt_path) = (memory_markdown_path(root, agent_id), root.join(agent_id).join("memory.txt"));
    let core_source = if md_path.is_file() { fs::read_to_string(&md_path).ok() } else if txt_path.is_file() { fs::read_to_string(&txt_path).ok() } else { None };
    if let Some(raw_core) = core_source {
        let (updated, removed) = filter_core_memory_text(&raw_core, &query_lower);
        if !removed.is_empty() {
            write_bytes(root, &md_path, &updated, "Could not update MEMORY.md.")?;
            write_bytes(root, &txt_path, &updated, "Could not update memory.txt.")?;
            affected_files.push("MEMORY.md".to_string());
            removed_lines.extend(removed);
        }
    }

    for topic in list_agent_memory_topics_at(root, agent_id)? {
        let doc = read_agent_memory_topic_at(root, agent_id, &topic.slug)?;
        let (mut kept, mut topic_removed) = (Vec::new(), Vec::new());
        for line in doc.content.lines() {
            let clean = line.trim_end_matches('\r');
            if !clean.trim().is_empty() && clean.to_lowercase().contains(&query_lower) {
                topic_removed.push(clean.trim().to_string());
            } else {
                kept.push(clean.to_string());
            }
        }
        if !topic_removed.is_empty() {
            let mut updated = kept.join("\n");
            if doc.content.ends_with('\n') && !updated.is_empty() { updated.push('\n'); }
            let path = topic_file_path(root, agent_id, &topic.slug)?;
            fs::write(&path, updated).map_err(|_| err("agent_data_failed", "Could not update memory topic."))?;
            affected_files.push(format!("memory/{}.md", topic.slug));
            removed_lines.extend(topic_removed);
        }
    }

    let removed_count = removed_lines.len();
    if removed_count > 0 {
        // Record forgotten lines in the Re-Add Guard ring buffer so concurrent turns never resurrect them.
        let _ = crate::agent_mind::readd_guard::record_forgotten_lines_at(root, agent_id, &removed_lines, "forget");
        if let Some(mut hashes) = load_mind_hashes_at(root, agent_id) {
            if let Ok(current_snapshots) = collect_home_file_snapshots(root, agent_id) {
                for key in &affected_files {
                    if let Some(curr) = current_snapshots.get(key) { hashes.files.insert(key.clone(), curr.clone()); } else { hashes.files.remove(key); }
                }
                hashes.last_synced_at_unix_ms = now_unix_ms();
                let _ = save_mind_hashes_at(root, agent_id, &hashes);
            }
        }
        let _ = sync_agent_home_metadata_at(root, agent_id);
        let _ = sync_agent_instructions(root, agent_id);
        crate::remote::schedule_context_mirror_sync_debounced();
    }

    Ok(ForgetFactResult { agent_id: agent_id.to_string(), query: query.to_string(), removed_count, affected_files, removed_lines })
}
