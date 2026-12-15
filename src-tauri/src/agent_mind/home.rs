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

fn mind_hashes_lock() -> &'static Mutex<()> {
    MIND_HASHES_LOCK.get_or_init(|| Mutex::new(()))
}

pub const MAX_MEMORY_TOPICS: usize = 100;
pub const MAX_TOPIC_BYTES: usize = 20_480;

pub const FIRST_RUN_RULES: &str = "\
## First-Run Onboarding Rules

This agent has 0 completed turns so far. On your first interaction:
1. Read `SOUL.md`, `MEMORY.md`, and any listed `memory/*.md` topics before acting.
2. Confirm the builder's preferred workflow, tone, and constraints concisely.
3. Persist durable project conventions or preferences to `MEMORY.md` or a focused `memory/<topic>.md` file.
4. Inspect actual workspace files before claiming facts, and ask one focused question if blocked.

";

pub const PROACTIVE_FIRST_RUN_RULES: &str = "\
## First-Run Onboarding Rules

This proactive agent has 0 completed turns so far. On your first interaction:
1. Read `SOUL.md`, `MEMORY.md`, and any listed `memory/*.md` topics, then immediately explore the active workspace context (status, recent changes, open task specs, or test health) before speaking.
2. Do NOT stall passively with generic onboarding questionnaires. Lead with 1–3 concrete, high-leverage findings or starter checks grounded in observed workspace facts.
3. Act directly on reversible in-scope improvements within budget (using checkpoint/Undo or an isolated git worktree) when `fullAccess` applies, or propose macro/high-leverage next steps via `:::suggestion` / `kite_agent_suggest` and specialized recurring follow-ups via fenced ```` ```kite-agent-offer ```` cards.
4. Persist newly discovered durable conventions or preferences to `MEMORY.md` or `memory/<topic>.md`, escalating via `needs_you` only if genuinely blocked by ambiguity, an unauthorized Place, or a sensitive gate.

";

pub fn first_run_rules_for_posture(posture: &str) -> &'static str {
    match posture.trim().to_ascii_lowercase().as_str() {
        "proactive" | "autonomous" => PROACTIVE_FIRST_RUN_RULES,
        _ => FIRST_RUN_RULES,
    }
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

fn default_schema_version() -> u32 {
    1
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

pub fn soul_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("SOUL.md")
}

pub fn memory_markdown_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("MEMORY.md")
}

/// Shared cross-agent user profile (`<agents_root>/USER.md`) synchronized with legacy `user.txt`.
pub fn shared_user_markdown_path(root: &Path) -> PathBuf {
    root.join("USER.md")
}

/// Keeps shared `USER.md` and legacy `user.txt` bidirectionally synchronized at `<agents_root>`.
pub fn sync_shared_user_files_at(root: &Path) -> Result<(), AgentMindError> {
    let txt_path = root.join("user.txt");
    let md_path = shared_user_markdown_path(root);

    let txt_bytes = read_regular(&txt_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Shared user.txt could not be read.")
    })?;
    let md_bytes = read_regular(&md_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Shared USER.md could not be read.")
    })?;

    match (txt_bytes, md_bytes) {
        (None, None) => Ok(()),
        (Some(txt), None) => {
            prepare_file(root, &md_path)?;
            fs::write(&md_path, txt).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not sync shared USER.md.")
            })
        }
        (None, Some(md)) => {
            prepare_file(root, &txt_path)?;
            fs::write(&txt_path, md).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not sync shared user.txt.")
            })
        }
        (Some(txt), Some(md)) => {
            if txt == md {
                return Ok(());
            }
            let txt_mtime = modified_ms(&txt_path).unwrap_or(0);
            let md_mtime = modified_ms(&md_path).unwrap_or(0);
            if md_mtime >= txt_mtime {
                prepare_file(root, &txt_path)?;
                fs::write(&txt_path, md).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync shared user.txt.")
                })
            } else {
                prepare_file(root, &md_path)?;
                fs::write(&md_path, txt).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync shared USER.md.")
                })
            }
        }
    }
}

pub fn memory_topics_dir(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("memory")
}

pub fn mind_hashes_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("mind_hashes.json")
}

pub fn agent_metadata_path(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("agent.json")
}

/// Validates a memory topic slug strictly (`[a-z0-9_-]{1,64}`), rejecting path traversal,
/// separators, absolute paths, uppercase, and reserved device names.
pub fn validate_topic_slug(raw: &str) -> Result<String, AgentMindError> {
    if raw != raw.trim() || raw.is_empty() || raw.len() > 64 {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Topic slug must be 1 to 64 lowercase alphanumeric, hyphen, or underscore characters.",
        ));
    }
    if raw.contains("..")
        || raw.contains('/')
        || raw.contains('\\')
        || raw.contains(':')
        || has_disallowed_control(raw)
        || windows_device_name(raw)
    {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "That topic slug is not safe to store.",
        ));
    }
    if !raw
        .bytes()
        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_')
    {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Topic slug must contain only lowercase letters, digits, '-' or '_'.",
        ));
    }
    Ok(raw.to_string())
}

pub fn topic_file_path(root: &Path, agent_id: &str, slug: &str) -> Result<PathBuf, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean = validate_topic_slug(slug)?;
    Ok(memory_topics_dir(root, agent_id).join(format!("{clean}.md")))
}

fn load_mind_hashes_at(root: &Path, agent_id: &str) -> Option<MindHashesState> {
    let path = mind_hashes_path(root, agent_id);
    let raw = fs::read_to_string(path).ok()?;
    serde_json::from_str::<MindHashesState>(&raw).ok()
}

fn save_mind_hashes_at(
    root: &Path,
    agent_id: &str,
    state: &MindHashesState,
) -> Result<(), AgentMindError> {
    let path = mind_hashes_path(root, agent_id);
    prepare_file(root, &path)?;
    let body = serde_json::to_string_pretty(state).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize mind hash state.")
    })?;
    fs::write(&path, body).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not store mind hash state.")
    })
}

pub fn set_mind_baseline_hash_at(
    root: &Path,
    agent_id: &str,
    key: &str,
    sha256: &str,
) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_key = key.trim();
    if clean_key.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Baseline hash key cannot be empty.",
        ));
    }
    let clean_sha = sha256.trim();
    if clean_sha.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Baseline hash value cannot be empty.",
        ));
    }
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut state = load_mind_hashes_at(root, agent_id).unwrap_or_else(|| MindHashesState {
        schema_version: 1,
        files: BTreeMap::new(),
        baseline_hashes: BTreeMap::new(),
        last_synced_at_unix_ms: 0,
    });
    state
        .baseline_hashes
        .insert(clean_key.to_string(), clean_sha.to_string());
    save_mind_hashes_at(root, agent_id, &state)
}

pub fn get_mind_baseline_hash_at(
    root: &Path,
    agent_id: &str,
    key: &str,
) -> Result<Option<String>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_key = key.trim();
    if clean_key.is_empty() {
        return Ok(None);
    }
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    Ok(load_mind_hashes_at(root, agent_id)
        .and_then(|state| state.baseline_hashes.get(clean_key).cloned()))
}

fn merge_unique_memory_lines(primary: &str, secondary: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    for line in primary.lines().chain(secondary.lines()) {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            lines.push(line.trim_end_matches('\r').to_string());
        }
    }
    if lines.is_empty() {
        String::new()
    } else {
        format!("{}\n", lines.join("\n"))
    }
}

/// Keeps `MEMORY.md` and legacy `memory.txt` bidirectionally synchronized without dropping notes.
pub fn sync_memory_files_at(root: &Path, agent_id: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let txt_path = root.join(agent_id).join("memory.txt");
    let md_path = memory_markdown_path(root, agent_id);

    let txt_bytes = read_regular(&txt_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "memory.txt could not be read.")
    })?;
    let md_bytes = read_regular(&md_path).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "MEMORY.md could not be read.")
    })?;

    match (txt_bytes, md_bytes) {
        (None, None) => Ok(()),
        (Some(txt), None) => {
            prepare_file(root, &md_path)?;
            fs::write(&md_path, txt).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not sync MEMORY.md.")
            })
        }
        (None, Some(md)) => {
            prepare_file(root, &txt_path)?;
            fs::write(&txt_path, md).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not sync memory.txt.")
            })
        }
        (Some(txt), Some(md)) => {
            if txt == md {
                return Ok(());
            }
            let Ok(txt_str) = String::from_utf8(txt.clone()) else {
                return Ok(());
            };
            let Ok(md_str) = String::from_utf8(md.clone()) else {
                return Ok(());
            };

            let prev_md_sha = load_mind_hashes_at(root, agent_id)
                .and_then(|state| state.files.get("MEMORY.md").map(|f| f.sha256.clone()));
            let txt_sha = sha256_hex(&txt);
            let md_sha = sha256_hex(&md);

            if prev_md_sha.as_deref() == Some(txt_sha.as_str())
                && prev_md_sha.as_deref() != Some(md_sha.as_str())
            {
                prepare_file(root, &txt_path)?;
                return fs::write(&txt_path, md).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync memory.txt.")
                });
            }
            if prev_md_sha.as_deref() == Some(md_sha.as_str())
                && prev_md_sha.as_deref() != Some(txt_sha.as_str())
            {
                prepare_file(root, &md_path)?;
                return fs::write(&md_path, txt).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync MEMORY.md.")
                });
            }

            let txt_mtime = modified_ms(&txt_path).unwrap_or(0);
            let md_mtime = modified_ms(&md_path).unwrap_or(0);
            if md_mtime > txt_mtime {
                prepare_file(root, &txt_path)?;
                fs::write(&txt_path, md).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync memory.txt.")
                })
            } else if txt_mtime > md_mtime {
                prepare_file(root, &md_path)?;
                fs::write(&md_path, txt).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync MEMORY.md.")
                })
            } else if txt_str.trim().is_empty() && !md_str.trim().is_empty() {
                prepare_file(root, &txt_path)?;
                fs::write(&txt_path, md).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync memory.txt.")
                })
            } else if md_str.trim().is_empty() && !txt_str.trim().is_empty() {
                prepare_file(root, &md_path)?;
                fs::write(&md_path, txt).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync MEMORY.md.")
                })
            } else {
                let merged = merge_unique_memory_lines(&txt_str, &md_str);
                prepare_file(root, &txt_path)?;
                prepare_file(root, &md_path)?;
                fs::write(&txt_path, &merged).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync memory.txt.")
                })?;
                fs::write(&md_path, &merged).map_err(|_| {
                    AgentMindError::new("agent_data_failed", "Could not sync MEMORY.md.")
                })
            }
        }
    }
}

pub fn load_agent_soul_at(root: &Path, agent_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let path = soul_path(root, agent_id);
    let record = read_text_record(&path, "soulUnreadable");
    Ok(json!({
        "schemaVersion": 1,
        "agentId": agent_id,
        "soul": record.text,
        "revision": record.revision,
        "updatedAtUnixMs": record.updated_at,
        "readIssue": record.issue,
    }))
}

pub fn write_agent_soul_at(
    root: &Path,
    agent_id: &str,
    soul: &str,
    expected_revision: Option<&str>,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if soul.len() > MEMORY_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "SOUL.md exceeds Kite's safe limit.",
        ));
    }
    let path = soul_path(root, agent_id);
    if expected_revision.is_some() {
        revision_matches(&path, expected_revision)?;
    }
    prepare_file(root, &path)?;
    fs::write(&path, soul).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Kite could not store SOUL.md.")
    })?;
    let _ = sync_agent_home_metadata_at(root, agent_id);
    let _ = sync_agent_instructions(root, agent_id);
    crate::remote::schedule_context_mirror_sync_debounced();
    load_agent_soul_at(root, agent_id)
}

/// Agent-initiated `SOUL.md` edits ALWAYS route through explicit builder review (`PendingMindWrite`)
/// even under `fullAccess` (Agents v5 S6).
pub fn write_agent_soul_from_agent_at(
    root: &Path,
    agent_id: &str,
    proposed_soul: &str,
    reason: Option<&str>,
) -> Result<crate::agent_mind::pending_writes::PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    if proposed_soul.len() > MEMORY_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "SOUL.md exceeds Kite's safe limit.",
        ));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(proposed_soul);
    if scan.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "SOUL.md edit blocked by security scan (prompt injection or exfiltration pattern).",
        ));
    }
    let clean = scan.sanitized_text;
    let current = load_agent_soul_at(root, agent_id)
        .ok()
        .and_then(|v| v.get("soul").and_then(Value::as_str).map(str::to_string))
        .unwrap_or_default();
    let (summary_diff, unified) = kite_ctx::compute_compact_diff(&current, &clean);
    crate::agent_mind::pending_writes::stage_pending_write_at(
        root,
        agent_id,
        crate::agent_mind::pending_writes::NewPendingMindWrite {
            target_kind: "soul".to_string(),
            target_id: "SOUL.md".to_string(),
            action: "replace".to_string(),
            summary: format!("Proposed SOUL.md update ({summary_diff})"),
            diff_preview: unified,
            proposed_content: clean,
            origin: "agent".to_string(),
            reason: Some(
                reason
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("SOUL.md edits always require explicit builder review.")
                    .to_string(),
            ),
        },
    )
}

fn topic_title_and_preview(slug: &str, content: &str) -> (String, String) {
    let mut title = slug.to_string();
    let mut preview = String::new();
    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Some(heading) = trimmed.strip_prefix('#') {
            let clean = heading.trim_start_matches('#').trim();
            if !clean.is_empty() && title == slug {
                title = clean.chars().take(80).collect();
                continue;
            }
        }
        if preview.is_empty() {
            preview = trimmed.chars().take(140).collect();
            break;
        }
    }
    (title, preview)
}

pub fn list_agent_memory_topics_at(
    root: &Path,
    agent_id: &str,
) -> Result<Vec<MemoryTopicSummary>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let dir = memory_topics_dir(root, agent_id);
    let entries = match fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(_) => {
            return Err(AgentMindError::new(
                "agent_data_unreadable",
                "Could not list memory topics.",
            ))
        }
    };

    let mut topics = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
            continue;
        };
        if !ext.eq_ignore_ascii_case("md") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(slug) = validate_topic_slug(stem) else {
            continue;
        };
        let Ok(Some(bytes)) = read_regular(&path) else {
            continue;
        };
        if bytes.len() > MAX_TOPIC_BYTES {
            continue;
        }
        let Ok(content) = String::from_utf8(bytes.clone()) else {
            continue;
        };
        let (title, preview) = topic_title_and_preview(&slug, &content);
        topics.push(MemoryTopicSummary {
            slug,
            title,
            preview,
            byte_size: bytes.len(),
            revision: sha256_hex(&bytes),
            updated_at_unix_ms: modified_ms(&path),
        });
    }
    topics.sort_by(|a, b| a.slug.cmp(&b.slug));
    Ok(topics)
}

pub fn read_agent_memory_topic_at(
    root: &Path,
    agent_id: &str,
    slug: &str,
) -> Result<MemoryTopicDocument, AgentMindError> {
    let path = topic_file_path(root, agent_id, slug)?;
    let clean_slug = validate_topic_slug(slug)?;
    let bytes = match read_regular(&path) {
        Ok(Some(bytes)) => bytes,
        Ok(None) => {
            return Err(AgentMindError::new(
                "agent_data_unreadable",
                "Memory topic does not exist.",
            ))
        }
        Err(_) => {
            return Err(AgentMindError::new(
                "agent_data_unreadable",
                "Memory topic could not be read.",
            ))
        }
    };
    if bytes.len() > MAX_TOPIC_BYTES {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "Memory topic exceeds the 20 KB limit.",
        ));
    }
    let content = String::from_utf8(bytes.clone()).map_err(|_| {
        AgentMindError::new("agent_data_unreadable", "Memory topic is not valid UTF-8.")
    })?;
    let (title, preview) = topic_title_and_preview(&clean_slug, &content);
    Ok(MemoryTopicDocument {
        schema_version: 1,
        agent_id: agent_id.to_string(),
        slug: clean_slug,
        title,
        preview,
        content,
        byte_size: bytes.len(),
        revision: sha256_hex(&bytes),
        updated_at_unix_ms: modified_ms(&path),
    })
}

pub fn write_agent_memory_topic_at(
    root: &Path,
    agent_id: &str,
    slug: &str,
    content: &str,
    expected_revision: Option<&str>,
) -> Result<MemoryTopicDocument, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    let path = topic_file_path(root, agent_id, &clean_slug)?;
    if content.len() > MAX_TOPIC_BYTES {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "Memory topic exceeds the 20 KB limit.",
        ));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(content);
    if scan.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Memory topic blocked by security scan (prompt injection or exfiltration pattern).",
        ));
    }
    let safe_content = scan.sanitized_text;
    prepare_file(root, &path)?;
    if !path.exists() {
        let existing_topics = list_agent_memory_topics_at(root, agent_id)?;
        if existing_topics.len() >= MAX_MEMORY_TOPICS {
            return Err(AgentMindError::new(
                "memory_topics_limit",
                "Maximum of 100 memory topic files reached.",
            ));
        }
    }
    if expected_revision.is_some() {
        revision_matches(&path, expected_revision)?;
    }
    fs::write(&path, safe_content.as_bytes()).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not write memory topic.")
    })?;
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
    root: &Path,
    agent_id: &str,
    slug: &str,
    content: &str,
) -> Result<AgentTopicWriteOutcome, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    if content.len() > MAX_TOPIC_BYTES {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "Memory topic exceeds the 20 KB limit.",
        ));
    }
    let scan = kite_ctx::scan_and_sanitize_memory_text(content);
    if scan.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Memory topic blocked by security scan (prompt injection or exfiltration pattern).",
        ));
    }
    let requires_approval = crate::persist::stores_initialized()
        && crate::agents::load_agent_autonomy_config(agent_id).memory_write_approval == Some(true);
    if requires_approval {
        let preview: String = scan.sanitized_text.chars().take(400).collect();
        let staged = crate::agent_mind::pending_writes::stage_pending_write_at(
            root,
            agent_id,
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
    let doc = write_agent_memory_topic_at(root, agent_id, &clean_slug, &scan.sanitized_text, None)?;
    Ok(AgentTopicWriteOutcome::Committed(doc))
}

pub fn delete_agent_memory_topic_at(
    root: &Path,
    agent_id: &str,
    slug: &str,
    expected_revision: Option<&str>,
) -> Result<Value, AgentMindError> {
    let clean_slug = validate_topic_slug(slug)?;
    let path = topic_file_path(root, agent_id, &clean_slug)?;
    if !path.exists() {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "Memory topic does not exist.",
        ));
    }
    if let Some(rev) = expected_revision.filter(|s| !s.trim().is_empty()) {
        revision_matches(&path, Some(rev))?;
    }
    fs::remove_file(&path).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not remove memory topic.")
    })?;
    let _ = sync_agent_home_metadata_at(root, agent_id);
    let _ = sync_agent_instructions(root, agent_id);
    crate::remote::schedule_context_mirror_sync_debounced();
    let topics = list_agent_memory_topics_at(root, agent_id)?;
    Ok(json!({
        "deleted": true,
        "agentId": agent_id,
        "slug": clean_slug,
        "topics": topics,
    }))
}

pub fn sync_agent_home_metadata_at(root: &Path, agent_id: &str) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let path = agent_metadata_path(root, agent_id);
    prepare_file(root, &path)?;

    let agent_opt = crate::persist::agents()
        .lock()
        .ok()
        .and_then(|list| list.iter().find(|a| a.id == agent_id).cloned());
    let topics = list_agent_memory_topics_at(root, agent_id).unwrap_or_default();
    let topic_slugs: Vec<String> = topics.into_iter().map(|t| t.slug).collect();
    let has_soul = soul_path(root, agent_id).is_file();
    let has_memory =
        memory_markdown_path(root, agent_id).is_file() || root.join(agent_id).join("memory.txt").is_file();

    let provenance = crate::persist::get_agent_provenance(agent_id);
    let payload = json!({
        "schemaVersion": 1,
        "agentId": agent_id,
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
        "hasSoul": has_soul,
        "hasMemory": has_memory,
        "topicSlugs": topic_slugs,
        "updatedAtUnixMs": now_unix_ms(),
    });
    let body = serde_json::to_string_pretty(&payload).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize agent.json.")
    })?;
    fs::write(&path, body).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not store agent.json.")
    })
}

fn normalize_lines(text: &str) -> Vec<String> {
    text.lines()
        .map(|l| l.trim_end_matches('\r').trim())
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect()
}

fn collect_home_file_snapshots(
    root: &Path,
    agent_id: &str,
) -> Result<BTreeMap<String, MindFileSnapshot>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _ = sync_memory_files_at(root, agent_id);

    let mut files = BTreeMap::new();
    let candidates = [
        ("SOUL.md".to_string(), soul_path(root, agent_id)),
        ("MEMORY.md".to_string(), memory_markdown_path(root, agent_id)),
    ];
    for (rel, path) in candidates {
        if let Ok(Some(bytes)) = read_regular(&path) {
            if let Ok(text) = String::from_utf8(bytes.clone()) {
                files.insert(
                    rel,
                    MindFileSnapshot {
                        sha256: sha256_hex(&bytes),
                        lines: normalize_lines(&text),
                        updated_at_unix_ms: modified_ms(&path),
                    },
                );
            }
        }
    }

    for topic in list_agent_memory_topics_at(root, agent_id)? {
        let rel = format!("memory/{}.md", topic.slug);
        if let Ok(doc) = read_agent_memory_topic_at(root, agent_id, &topic.slug) {
            files.insert(
                rel,
                MindFileSnapshot {
                    sha256: doc.revision,
                    lines: normalize_lines(&doc.content),
                    updated_at_unix_ms: doc.updated_at_unix_ms,
                },
            );
        }
    }
    Ok(files)
}

fn diff_normalized_lines(prev: &[String], curr: &[String]) -> (Vec<String>, Vec<String>) {
    let mut prev_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for line in prev {
        *prev_counts.entry(line.as_str()).or_insert(0) += 1;
    }
    let mut curr_counts: BTreeMap<&str, usize> = BTreeMap::new();
    for line in curr {
        *curr_counts.entry(line.as_str()).or_insert(0) += 1;
    }

    let mut added = Vec::new();
    let mut remaining_prev = prev_counts.clone();
    for line in curr {
        let entry = remaining_prev.entry(line.as_str()).or_insert(0);
        if *entry > 0 {
            *entry -= 1;
        } else if added.len() < 40 {
            added.push(line.clone());
        }
    }

    let mut removed = Vec::new();
    let mut remaining_curr = curr_counts;
    for line in prev {
        let entry = remaining_curr.entry(line.as_str()).or_insert(0);
        if *entry > 0 {
            *entry -= 1;
        } else if removed.len() < 40 {
            removed.push(line.clone());
        }
    }

    (added, removed)
}

pub fn compute_agent_mind_turn_delta_at(
    root: &Path,
    agent_id: &str,
    record_snapshot: bool,
) -> Result<AgentMindDelta, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let current = collect_home_file_snapshots(root, agent_id)?;
    let _guard = mind_hashes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let prev_opt = load_mind_hashes_at(root, agent_id);

    let Some(prev_state) = prev_opt else {
        if record_snapshot {
            save_mind_hashes_at(
                root,
                agent_id,
                &MindHashesState {
                    schema_version: 1,
                    files: current,
                    baseline_hashes: BTreeMap::new(),
                    last_synced_at_unix_ms: now_unix_ms(),
                },
            )?;
        }
        return Ok(AgentMindDelta::default());
    };

    let mut all_keys: Vec<String> = prev_state
        .files
        .keys()
        .chain(current.keys())
        .cloned()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    all_keys.sort();

    let mut changed_files = Vec::new();
    let mut file_deltas = Vec::new();
    let mut notices = Vec::new();
    let mut summary_parts = Vec::new();

    for key in all_keys {
        match (prev_state.files.get(&key), current.get(&key)) {
            (None, Some(curr)) => {
                changed_files.push(key.clone());
                let added = curr.lines.iter().take(40).cloned().collect::<Vec<_>>();
                let preview = added.first().cloned().unwrap_or_default();
                let notice = if preview.is_empty() {
                    format!("{key} created ({} lines).", curr.lines.len())
                } else {
                    format!("{key} created (+{} lines): \"{}\"", curr.lines.len(), preview)
                };
                notices.push(notice);
                summary_parts.push(format!("+ {key} (+{} lines)", curr.lines.len()));
                file_deltas.push(MindFileDelta {
                    file: key,
                    status: "added".to_string(),
                    added_lines: added,
                    removed_lines: Vec::new(),
                });
            }
            (Some(prev), None) => {
                changed_files.push(key.clone());
                let removed = prev.lines.iter().take(40).cloned().collect::<Vec<_>>();
                notices.push(format!("{key} removed (-{} lines).", prev.lines.len()));
                summary_parts.push(format!("- {key} (-{} lines)", prev.lines.len()));
                file_deltas.push(MindFileDelta {
                    file: key,
                    status: "removed".to_string(),
                    added_lines: Vec::new(),
                    removed_lines: removed,
                });
            }
            (Some(prev), Some(curr)) if prev.sha256 != curr.sha256 => {
                changed_files.push(key.clone());
                let (added, removed) = diff_normalized_lines(&prev.lines, &curr.lines);
                let detail = match (added.first(), removed.first()) {
                    (Some(a), Some(r)) => format!("+ \"{a}\" / - \"{r}\""),
                    (Some(a), None) => format!("+ \"{a}\""),
                    (None, Some(r)) => format!("- \"{r}\""),
                    (None, None) => "formatting updated".to_string(),
                };
                notices.push(format!(
                    "{key} changed (+{}/-{} lines): {detail}",
                    added.len(),
                    removed.len()
                ));
                summary_parts.push(format!(
                    "~ {key} (+{}/-{})",
                    added.len(),
                    removed.len()
                ));
                file_deltas.push(MindFileDelta {
                    file: key,
                    status: "modified".to_string(),
                    added_lines: added,
                    removed_lines: removed,
                });
            }
            _ => {}
        }
    }

    if record_snapshot {
        save_mind_hashes_at(
            root,
            agent_id,
            &MindHashesState {
                schema_version: 1,
                files: current,
                baseline_hashes: prev_state.baseline_hashes,
                last_synced_at_unix_ms: now_unix_ms(),
            },
        )?;
    }

    Ok(AgentMindDelta {
        changed: !changed_files.is_empty(),
        changed_files,
        diff_summary: summary_parts.join("; "),
        notices,
        file_deltas,
    })
}

fn filter_core_memory_text(raw: &str, query_lower: &str) -> (String, Vec<String>) {
    const DELIMITER: &str = "\n§\n";
    let mut removed = Vec::new();
    if raw.contains(DELIMITER) {
        let mut kept = Vec::new();
        for entry in raw.split(DELIMITER) {
            let trimmed = entry.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.to_lowercase().contains(query_lower) {
                removed.push(trimmed.to_string());
            } else {
                kept.push(trimmed.to_string());
            }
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
    if raw.ends_with('\n') && !updated.is_empty() {
        updated.push('\n');
    }
    (updated, removed)
}

pub fn forget_memory_fact_at(
    root: &Path,
    agent_id: &str,
    fact_query: &str,
) -> Result<ForgetFactResult, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let query = fact_query.trim();
    if query.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Fact query cannot be empty.",
        ));
    }
    let query_lower = query.to_lowercase();
    sync_memory_files_at(root, agent_id)?;

    let mut affected_files = Vec::new();
    let mut removed_lines = Vec::new();

    let md_path = memory_markdown_path(root, agent_id);
    let txt_path = root.join(agent_id).join("memory.txt");
    let core_source = if md_path.is_file() {
        fs::read_to_string(&md_path).ok()
    } else if txt_path.is_file() {
        fs::read_to_string(&txt_path).ok()
    } else {
        None
    };

    if let Some(raw_core) = core_source {
        let (updated, removed) = filter_core_memory_text(&raw_core, &query_lower);
        if !removed.is_empty() {
            prepare_file(root, &md_path)?;
            prepare_file(root, &txt_path)?;
            fs::write(&md_path, &updated).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not update MEMORY.md.")
            })?;
            fs::write(&txt_path, &updated).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not update memory.txt.")
            })?;
            affected_files.push("MEMORY.md".to_string());
            removed_lines.extend(removed);
        }
    }

    for topic in list_agent_memory_topics_at(root, agent_id)? {
        let doc = read_agent_memory_topic_at(root, agent_id, &topic.slug)?;
        let mut kept = Vec::new();
        let mut topic_removed = Vec::new();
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
            if doc.content.ends_with('\n') && !updated.is_empty() {
                updated.push('\n');
            }
            let path = topic_file_path(root, agent_id, &topic.slug)?;
            fs::write(&path, updated).map_err(|_| {
                AgentMindError::new("agent_data_failed", "Could not update memory topic.")
            })?;
            affected_files.push(format!("memory/{}.md", topic.slug));
            removed_lines.extend(topic_removed);
        }
    }

    let removed_count = removed_lines.len();
    if removed_count > 0 {
        // Refresh saved turn-delta baselines for scrubbed files so forgotten facts never
        // reappear in AGENTS.md / Turn Memory Sync Notices on the next instruction sync.
        if let Some(mut hashes) = load_mind_hashes_at(root, agent_id) {
            if let Ok(current_snapshots) = collect_home_file_snapshots(root, agent_id) {
                for key in &affected_files {
                    if let Some(curr) = current_snapshots.get(key) {
                        hashes.files.insert(key.clone(), curr.clone());
                    } else {
                        hashes.files.remove(key);
                    }
                }
                hashes.last_synced_at_unix_ms = now_unix_ms();
                let _ = save_mind_hashes_at(root, agent_id, &hashes);
            }
        }
        let _ = sync_agent_home_metadata_at(root, agent_id);
        let _ = sync_agent_instructions(root, agent_id);
        crate::remote::schedule_context_mirror_sync_debounced();
    }

    Ok(ForgetFactResult {
        agent_id: agent_id.to_string(),
        query: query.to_string(),
        removed_count,
        affected_files,
        removed_lines,
    })
}

pub fn count_completed_turns_for_agent(agent_id: &str) -> usize {
    let Ok(list) = crate::persist::threads().lock() else {
        return 0;
    };
    let mut turns = 0usize;
    for thread in list.iter() {
        let matches_agent = thread
            .get("profileId")
            .or_else(|| thread.get("agentId"))
            .and_then(Value::as_str)
            == Some(agent_id);
        if !matches_agent {
            continue;
        }
        if let Some(explicit) = thread.get("completedTurns").and_then(Value::as_u64) {
            turns += explicit as usize;
            continue;
        }
        if let Some(items) = thread.get("items").and_then(Value::as_array) {
            let assistant_items = items
                .iter()
                .filter(|item| {
                    matches!(
                        item.get("role")
                            .or_else(|| item.get("kind"))
                            .or_else(|| item.get("type"))
                            .and_then(Value::as_str),
                        Some("assistant" | "agent_message" | "agentMessage")
                    )
                })
                .count();
            if assistant_items > 0 {
                turns += assistant_items;
                continue;
            }
        }
        let item_count = thread.get("itemCount").and_then(Value::as_u64).unwrap_or(0) as usize;
        let is_idle = thread.get("status").and_then(Value::as_str) == Some("idle");
        if is_idle && item_count > 0 {
            turns += (item_count / 2).max(1);
        }
    }
    turns
}

#[cfg(test)]
mod baseline_tests {
    use super::*;
    use crate::persist::{set_agent_provenance, AgentProvenance};
    use uuid::Uuid;

    #[test]
    fn baseline_hashes_persist_across_turn_deltas_and_agent_json_mirrors_provenance() {
        let root = std::env::temp_dir().join(format!("kite-home-baseline-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        assert_eq!(get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap(), None);
        set_mind_baseline_hash_at(&root, &aid, "SOUL.md", "abc123").unwrap();
        set_mind_baseline_hash_at(&root, &aid, "brief", "def456").unwrap();
        assert_eq!(
            get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap().as_deref(),
            Some("abc123")
        );

        write_agent_soul_at(&root, &aid, "# Soul\nStay focused.\n", None).unwrap();
        let _ = compute_agent_mind_turn_delta_at(&root, &aid, true).unwrap();
        assert_eq!(
            get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap().as_deref(),
            Some("abc123")
        );
        assert_eq!(
            get_mind_baseline_hash_at(&root, &aid, "brief").unwrap().as_deref(),
            Some("def456")
        );

        set_agent_provenance(
            &aid,
            &AgentProvenance {
                template_id: Some("ship-guard".to_string()),
                template_version: Some(2),
                reconciled_contract_version: Some(2),
            },
        )
        .unwrap();
        sync_agent_home_metadata_at(&root, &aid).unwrap();
        let raw = fs::read_to_string(agent_metadata_path(&root, &aid)).unwrap();
        let meta: Value = serde_json::from_str(&raw).unwrap();
        assert_eq!(meta["templateId"], json!("ship-guard"));
        assert_eq!(meta["templateVersion"], json!(2));
        assert_eq!(meta["reconciledContractVersion"], json!(2));

        let _ = set_agent_provenance(&aid, &AgentProvenance::default());
        let _ = fs::remove_dir_all(&root);
    }
}
