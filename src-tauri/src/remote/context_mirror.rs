use crate::agent_mind::learning::LearnedStoreFile;
use crate::persist::{
    all_workspace_paths, list_threads_direct_summaries, list_workspaces_snapshot,
    ARGOS_PRIMARY_AGENT_ID,
};
use kite_ctx::{
    derive_project_key, redact_sensitive_memory_text, sanitize_memory_fence_tags,
    scan_and_sanitize_memory_text, slice_utf8_prefix, ContextEngine, SaveObservationInput,
};
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

pub const CONTEXT_MIRROR_SCHEMA_VERSION: u32 = 1;
pub const MAX_CONTEXT_MIRROR_PAYLOAD_BYTES: usize = 256 * 1024;
pub const MAX_SHARED_USER_MD_BYTES: usize = 4 * 1024;
pub const MAX_ARGOS_MEMORY_MD_BYTES: usize = 8 * 1024;
pub const MAX_ARGOS_LEARNED_BYTES: usize = 24 * 1024;
pub const MAX_PROJECT_MEMORY_DIGEST_ENTRIES: usize = 60;
pub const MAX_PROJECT_MEMORY_DIGEST_BYTES: usize = 64 * 1024;
pub const MAX_ACTIVE_WORKSTREAMS: usize = 15;
pub const MAX_WORKSTREAM_SUMMARY_CHARS: usize = 240;
pub const MAX_REMOTE_PROPOSALS: usize = 50;
pub const MAX_ARGOS_PRIMARY_CONTEXT_CHARS: usize = 4_500;
pub const MAX_PROJECT_PRIMARY_CONTEXT_CHARS: usize = 1_600;
pub const MAX_REMOTE_ACTIVITY_DIGEST_CHARS: usize = 1_200;

const MIRROR_FILE_NAME: &str = "primary-context-mirror.json";
const MIRROR_OVERLAY_DIR: &str = "context-mirror";
const PROPOSALS_FILE_NAME: &str = "remote-context-proposals.json";
const INBOX_FILE_NAME: &str = "remote-context-inbox.json";
const WORKSPACE_LEARNING_DIR: &str = "_workspace_learning";
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct MirroredLearningEntry {
    pub id: String,
    pub agent_id: String,
    pub text: String,
    pub summary: String,
    pub category: String,
    pub source_kind: String,
    pub source_ref: String,
    pub status: String,
    pub confidence: String,
    pub pinned: bool,
    pub learned_at_unix_ms: i64,
    pub last_seen_at_unix_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct MirroredProjectMemoryEntry {
    pub project_key: String,
    pub scope: String,
    pub obs_type: String,
    pub topic_key: Option<String>,
    pub title: String,
    pub content: String,
    pub summary: String,
    pub source_kind: String,
    pub source_ref: String,
    pub pinned: bool,
    pub status: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct MirroredWorkstreamEntry {
    pub id: String,
    pub title: String,
    pub workspace_name: String,
    pub git_remote: Option<String>,
    pub branch: Option<String>,
    pub status: String,
    pub updated_at_unix_ms: i64,
    pub last_summary: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct PrimaryRepoStateEntry {
    pub workspace_name: String,
    pub git_remote: Option<String>,
    pub branch: String,
    pub head_sha_short: String,
    pub ahead_count: usize,
    pub behind_count: usize,
    pub dirty_file_count: usize,
    pub captured_at_unix_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ArgosContextMirrorPayload {
    pub schema_version: u32,
    pub exported_at_unix_ms: i64,
    pub source_host_name: String,
    pub source_os: String,
    pub checksum: String,
    pub shared_user_md: String,
    pub argos_memory_md: String,
    pub argos_learned: Vec<MirroredLearningEntry>,
    pub project_memory_digest: Vec<MirroredProjectMemoryEntry>,
    pub active_workstreams: Vec<MirroredWorkstreamEntry>,
    pub repo_states: Vec<PrimaryRepoStateEntry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct StoredContextMirror {
    pub synced_at_unix_ms: i64,
    pub payload: ArgosContextMirrorPayload,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ContextMirrorStatusSnapshot {
    pub synced: bool,
    pub checksum: Option<String>,
    pub synced_at_unix_ms: Option<i64>,
    pub source_host_name: Option<String>,
    pub source_os: Option<String>,
    pub workstream_count: usize,
    pub repo_count: usize,
    pub project_memory_count: usize,
    pub pending_remote_proposals_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ContextMirrorSyncStatus {
    pub node_id: String,
    pub synced: bool,
    pub checksum: Option<String>,
    pub synced_at_unix_ms: Option<i64>,
    pub source_host_name: Option<String>,
    pub source_os: Option<String>,
    pub workstream_count: usize,
    pub repo_count: usize,
    pub project_memory_count: usize,
    pub pending_remote_proposals_count: usize,
    pub skipped_no_op: bool,
    pub drained_proposals_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ApplyMirrorOutcome {
    pub updated: bool,
    pub skipped_no_op: bool,
    pub status: ContextMirrorStatusSnapshot,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteContextProposal {
    pub id: String,
    pub source_node_id: Option<String>,
    pub source_host_name: Option<String>,
    pub thread_id: String,
    pub workspace_name: String,
    pub git_remote: Option<String>,
    pub branch: Option<String>,
    pub title: String,
    pub summary: String,
    pub kind: String,
    pub finished_at_unix_ms: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct RemoteRepoFreshness {
    pub node_id: String,
    pub workspace_id: String,
    pub workspace_name: String,
    pub matched_local_workspace_name: Option<String>,
    pub git_remote: Option<String>,
    pub remote_branch: String,
    pub remote_head_sha: String,
    pub remote_dirty_count: usize,
    pub remote_ahead: usize,
    pub remote_behind: usize,
    pub primary_branch: Option<String>,
    pub primary_head_sha: Option<String>,
    pub primary_ahead: Option<usize>,
    pub primary_behind: Option<usize>,
    pub primary_dirty_count: Option<usize>,
    pub status: String,
    pub can_fast_forward: bool,
    pub reason: Option<String>,
}

fn now_unix_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    if raw.chars().count() <= max_chars {
        return raw.to_string();
    }
    if max_chars <= 3 {
        return raw.chars().take(max_chars).collect();
    }
    format!("{}...", raw.chars().take(max_chars - 3).collect::<String>())
}

fn truncate_utf8_bytes(raw: &str, max_bytes: usize) -> String {
    if raw.len() <= max_bytes { raw.to_string() } else { slice_utf8_prefix(raw, max_bytes).to_string() }
}

macro_rules! cached_re {
    ($fn_name:ident, $pat:expr) => {
        fn $fn_name() -> &'static Regex {
            static RE: OnceLock<Regex> = OnceLock::new();
            RE.get_or_init(|| Regex::new($pat).unwrap())
        }
    };
}

cached_re!(win_home_path_re, r#"(?i)[A-Za-z]:[/\\]Users[/\\][^\s"'`<>|;,\)]+"#);
cached_re!(unix_home_path_re, r#"(?:/Users/|/home/)[^\s"'`<>|;,\)]+"#);
cached_re!(win_drive_path_re, r#"(^|[\s"'`(=,;\[])([A-Za-z]:[/\\][^\s"'`<>|;,\)]+)"#);
cached_re!(extra_token_re, r"\b(?:sk-[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{10,})\b");
cached_re!(extra_kv_secret_re, r#"(?i)\b(api_key|token|password|secret)(\s*[:=]\s*)([^\s"'`,;]+)"#);
cached_re!(primary_fence_re, r"(?i)<\s*/?\s*primary_host_context\s*>");
cached_re!(url_credentials_re, r"(?i)(https?://)([^/@\s]+@)");

/// Scrubs secrets, invisible Unicode, XML fence tags, and local absolute home/drive paths.
pub fn sanitize_mirror_text(raw: &str) -> String {
    if raw.is_empty() { return String::new(); }
    let scan = scan_and_sanitize_memory_text(raw);
    let s1 = redact_sensitive_memory_text(&scan.sanitized_text);
    let s2 = sanitize_memory_fence_tags(&s1);
    let s3 = primary_fence_re().replace_all(&s2, |c: &regex::Captures| c[0].replace('<', "&lt;").replace('>', "&gt;"));
    let s4 = extra_token_re().replace_all(&s3, "[REDACTED]");
    let s5 = extra_kv_secret_re().replace_all(&s4, |c: &regex::Captures| format!("{}{}[REDACTED]", &c[1], &c[2]));
    let s6 = win_home_path_re().replace_all(&s5, "[LOCAL_PATH]");
    let s7 = unix_home_path_re().replace_all(&s6, "[LOCAL_PATH]");
    win_drive_path_re().replace_all(&s7, |c: &regex::Captures| format!("{}[LOCAL_PATH]", &c[1])).into_owned()
}

fn sanitize_git_remote(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() { return None; }
    let cleaned = sanitize_mirror_text(&url_credentials_re().replace_all(trimmed, "$1"));
    let final_str = cleaned.trim();
    (!final_str.is_empty()).then(|| final_str.to_string())
}

pub fn normalize_git_remote(raw: &str) -> String {
    let trimmed = raw.trim().trim_end_matches('/').trim_end_matches(".git");
    if let Some((host, path)) = trimmed.strip_prefix("git@").and_then(|r| r.split_once(':')) {
        return format!("{}/{}", host.to_ascii_lowercase(), path.to_ascii_lowercase());
    }
    let no_scheme = trimmed.strip_prefix("https://").or_else(|| trimmed.strip_prefix("http://")).or_else(|| trimmed.strip_prefix("ssh://")).unwrap_or(trimmed);
    no_scheme.split_once('@').map(|(_, r)| r).unwrap_or(no_scheme).to_ascii_lowercase()
}

pub fn compute_mirror_canonical_checksum(payload: &ArgosContextMirrorPayload) -> String {
    let mut canonical = payload.clone();
    canonical.exported_at_unix_ms = 0;
    canonical.checksum.clear();
    for repo in &mut canonical.repo_states { repo.captured_at_unix_ms = 0; }
    let bytes = serde_json::to_vec(&canonical).unwrap_or_default();
    Sha256::digest(&bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn read_regular_text(path: &Path) -> Option<String> {
    fs::symlink_metadata(path).ok().filter(|m| m.file_type().is_file()).and_then(|_| fs::read_to_string(path).ok())
}

fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let parent = path.parent().ok_or_else(|| format!("Invalid path '{}'", path.display()))?;
    fs::create_dir_all(parent).map_err(|e| format!("Failed to create '{}': {e}", parent.display()))?;
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("mirror");
    let tmp_path = parent.join(format!(".{name}.tmp.{}.{seq}", std::process::id()));
    fs::write(&tmp_path, bytes).map_err(|e| format!("Failed to write '{}': {e}", tmp_path.display()))?;
    if let Err(err) = fs::rename(&tmp_path, path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Failed to replace '{}': {err}", path.display()));
    }
    Ok(())
}

fn load_learned_entries_from(path: &Path) -> Vec<MirroredLearningEntry> {
    let Some(store) = read_regular_text(path).and_then(|r| serde_json::from_str::<LearnedStoreFile>(&r).ok()) else {
        return Vec::new();
    };
    store.entries.into_iter()
        .filter(|e| matches!(e.status.trim().to_ascii_lowercase().as_str(), "active" | "approved"))
        .map(|e| MirroredLearningEntry {
            id: e.id, agent_id: e.agent_id, text: sanitize_mirror_text(&e.text), summary: sanitize_mirror_text(&e.summary),
            category: e.category, source_kind: e.source_kind, source_ref: sanitize_mirror_text(&e.source_ref),
            status: e.status, confidence: e.confidence, pinned: e.pinned,
            learned_at_unix_ms: e.learned_at_unix_ms, last_seen_at_unix_ms: e.last_seen_at_unix_ms,
        })
        .collect()
}

fn run_git_stdout(ws_path: &Path, args: &[&str]) -> Option<String> {
    crate::git::run_git(ws_path, args).ok().filter(|o| o.status.success()).map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
}

fn collect_repo_state(ws_name: &str, ws_path: &Path, now_ms: i64) -> Option<PrimaryRepoStateEntry> {
    if !ws_path.is_dir() || run_git_stdout(ws_path, &["rev-parse", "--is-inside-work-tree"]).as_deref() != Some("true") {
        return None;
    }
    let head_sha_short = run_git_stdout(ws_path, &["rev-parse", "--short", "HEAD"]).unwrap_or_default();
    let mut branch = run_git_stdout(ws_path, &["rev-parse", "--abbrev-ref", "HEAD"]).filter(|s| !s.is_empty()).unwrap_or_else(|| "HEAD".into());
    if branch == "HEAD" && !head_sha_short.is_empty() { branch = format!("detached@{head_sha_short}"); }
    let git_remote = run_git_stdout(ws_path, &["remote", "get-url", "origin"]).and_then(|s| sanitize_git_remote(&s));
    let (behind_count, ahead_count) = run_git_stdout(ws_path, &["rev-list", "--left-right", "--count", "@{upstream}...HEAD"])
        .and_then(|s| { let mut p = s.split_whitespace(); Some((p.next()?.parse().ok()?, p.next()?.parse().ok()?)) })
        .unwrap_or((0, 0));
    let dirty_file_count = run_git_stdout(ws_path, &["status", "--porcelain"]).map(|s| s.lines().filter(|l| !l.trim().is_empty()).count()).unwrap_or(0);
    Some(PrimaryRepoStateEntry {
        workspace_name: sanitize_mirror_text(ws_name), git_remote, branch: sanitize_mirror_text(&branch),
        head_sha_short, ahead_count, behind_count, dirty_file_count, captured_at_unix_ms: now_ms,
    })
}

pub fn collect_local_repo_states() -> Vec<PrimaryRepoStateEntry> {
    let path_map = all_workspace_paths();
    let now_ms = now_unix_ms();
    list_workspaces_snapshot().into_iter()
        .filter_map(|ws| path_map.get(&ws.id).and_then(|p| collect_repo_state(&ws.display_name, Path::new(p), now_ms)))
        .collect()
}

fn collect_project_memory_digest(workspaces: &[(String, PathBuf)], ctx_engine: Option<&ContextEngine>) -> Vec<MirroredProjectMemoryEntry> {
    let Some(engine) = ctx_engine else { return Vec::new() };
    let pm = engine.project_memory();
    let mut entries = Vec::new();
    let mut seen = HashSet::new();
    for (_, ws_path) in workspaces {
        let pk = derive_project_key(ws_path);
        let Ok(summaries) = pm.search_observations(&pk, None, None, Some("active"), false, MAX_PROJECT_MEMORY_DIGEST_ENTRIES) else { continue; };
        for item in summaries {
            if item.source_kind == "primary_mirror" { continue; }
            let key = format!("{}::{}", item.project_key, item.topic_key.as_deref().unwrap_or(&item.title));
            if !seen.insert(key) { continue; }
            let (content, scope) = pm.get_observation(item.id).ok().flatten()
                .map(|d| (d.observation.content, d.observation.scope))
                .unwrap_or_else(|| (item.summary.clone(), "project".into()));
            entries.push(MirroredProjectMemoryEntry {
                project_key: item.project_key, scope, obs_type: item.obs_type, topic_key: item.topic_key,
                title: sanitize_mirror_text(&item.title), content: sanitize_mirror_text(&content),
                summary: sanitize_mirror_text(&item.summary), source_kind: item.source_kind,
                source_ref: sanitize_mirror_text(&item.source_ref), pinned: item.pinned, status: item.status, updated_at: item.updated_at,
            });
        }
    }
    entries.sort_by(|a, b| b.pinned.cmp(&a.pinned).then_with(|| b.updated_at.cmp(&a.updated_at)));
    entries.truncate(MAX_PROJECT_MEMORY_DIGEST_ENTRIES);
    while serde_json::to_vec(&entries).map(|v| v.len()).unwrap_or(0) > MAX_PROJECT_MEMORY_DIGEST_BYTES && !entries.is_empty() {
        entries.pop();
    }
    entries
}

fn is_subagent_thread(thread: &Value) -> bool {
    thread.get("isSubagent").and_then(Value::as_bool) == Some(true)
        || thread.get("parentThreadId").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
        || thread.get("subagentRunId").and_then(Value::as_str).is_some_and(|s| !s.trim().is_empty())
}

fn extract_thread_summary(thread: &Value) -> String {
    if let Some(s) = thread.get("lastSummary").or_else(|| thread.get("summary")).and_then(Value::as_str) {
        return truncate_chars(&sanitize_mirror_text(s.trim()), MAX_WORKSTREAM_SUMMARY_CHARS);
    }
    if let Some(items) = thread.get("items").and_then(Value::as_array) {
        for item in items.iter().rev() {
            if item.get("role").and_then(Value::as_str) == Some("assistant") {
                if let Some(text) = item.get("text").or_else(|| item.get("content")).and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) {
                    return truncate_chars(&sanitize_mirror_text(text), MAX_WORKSTREAM_SUMMARY_CHARS);
                }
            }
        }
    }
    String::new()
}

fn collect_active_workstreams(threads: &[Value], workspaces: &[(String, PathBuf)], repo_states: &[PrimaryRepoStateEntry]) -> Vec<MirroredWorkstreamEntry> {
    let ts_of = |t: &Value| t.get("updatedAtUnixMs").or_else(|| t.get("lastTurnAtUnixMs")).and_then(Value::as_i64).unwrap_or(0);
    let mut candidates: Vec<&Value> = threads.iter().filter(|t| t.get("archived").and_then(Value::as_bool) != Some(true) && !is_subagent_thread(t)).collect();
    candidates.sort_by(|a, b| ts_of(b).cmp(&ts_of(a)));
    candidates.into_iter().take(MAX_ACTIVE_WORKSTREAMS).filter_map(|thread| {
        let id = thread.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
        if id.is_empty() { return None; }
        let ws_name_raw = thread.get("workspaceName").and_then(Value::as_str).or_else(|| {
            let ws_id = thread.get("workspaceId").and_then(Value::as_str)?;
            workspaces.iter().find(|(_, p)| p.to_string_lossy() == ws_id || p.file_name().and_then(|n| n.to_str()) == Some(ws_id)).map(|(n, _)| n.as_str())
        }).unwrap_or_default();
        let matched = repo_states.iter().find(|r| !ws_name_raw.is_empty() && r.workspace_name.eq_ignore_ascii_case(ws_name_raw));
        Some(MirroredWorkstreamEntry {
            id,
            title: sanitize_mirror_text(thread.get("title").and_then(Value::as_str).unwrap_or("Untitled")),
            workspace_name: sanitize_mirror_text(ws_name_raw),
            git_remote: thread.get("gitRemote").and_then(Value::as_str).and_then(sanitize_git_remote).or_else(|| matched.and_then(|r| r.git_remote.clone())),
            branch: thread.get("branch").and_then(Value::as_str).map(sanitize_mirror_text).filter(|s| !s.is_empty()).or_else(|| matched.map(|r| r.branch.clone())),
            status: thread.get("status").and_then(Value::as_str).unwrap_or("idle").to_string(),
            updated_at_unix_ms: ts_of(thread),
            last_summary: extract_thread_summary(thread),
        })
    }).collect()
}

fn enforce_payload_byte_cap(payload: &mut ArgosContextMirrorPayload) {
    let fits = |p: &ArgosContextMirrorPayload| serde_json::to_vec(p).map(|b| b.len()).unwrap_or(usize::MAX) <= MAX_CONTEXT_MIRROR_PAYLOAD_BYTES;
    while !fits(payload) && !payload.project_memory_digest.is_empty() { payload.project_memory_digest.pop(); }
    while !fits(payload) && !payload.argos_learned.is_empty() { payload.argos_learned.pop(); }
    while !fits(payload) && !payload.active_workstreams.is_empty() { payload.active_workstreams.pop(); }
    if !fits(payload) { payload.argos_memory_md = truncate_utf8_bytes(&payload.argos_memory_md, payload.argos_memory_md.len() / 2); }
    if !fits(payload) { payload.shared_user_md = truncate_utf8_bytes(&payload.shared_user_md, payload.shared_user_md.len() / 2); }
}

pub fn export_argos_context_mirror_at(
    agents_root: &Path,
    workspaces: &[(String, PathBuf)],
    threads: &[Value],
    ctx_engine: Option<&ContextEngine>,
) -> Result<ArgosContextMirrorPayload, String> {
    let now_ms = now_unix_ms();
    let shared_user_md = read_regular_text(&agents_root.join("USER.md"))
        .map(|s| truncate_utf8_bytes(&sanitize_mirror_text(&s), MAX_SHARED_USER_MD_BYTES))
        .unwrap_or_default();
    let argos_dir = agents_root.join(ARGOS_PRIMARY_AGENT_ID);
    let argos_memory_raw = read_regular_text(&argos_dir.join("MEMORY.md")).filter(|s| !s.trim().is_empty())
        .or_else(|| read_regular_text(&argos_dir.join("memory.txt"))).unwrap_or_default();
    let argos_memory_md = truncate_utf8_bytes(&sanitize_mirror_text(&argos_memory_raw), MAX_ARGOS_MEMORY_MD_BYTES);

    let mut argos_learned = load_learned_entries_from(&argos_dir.join("learned.json"));
    argos_learned.extend(load_learned_entries_from(&agents_root.join(WORKSPACE_LEARNING_DIR).join("learned.json")));
    argos_learned.sort_by(|a, b| b.pinned.cmp(&a.pinned).then_with(|| b.last_seen_at_unix_ms.cmp(&a.last_seen_at_unix_ms)));
    while serde_json::to_vec(&argos_learned).map(|v| v.len()).unwrap_or(0) > MAX_ARGOS_LEARNED_BYTES && !argos_learned.is_empty() {
        argos_learned.pop();
    }

    let repo_states: Vec<PrimaryRepoStateEntry> = workspaces.iter().filter_map(|(n, p)| collect_repo_state(n, p, now_ms)).collect();
    let project_memory_digest = collect_project_memory_digest(workspaces, ctx_engine);
    let active_workstreams = collect_active_workstreams(threads, workspaces, &repo_states);

    let mut payload = ArgosContextMirrorPayload {
        schema_version: CONTEXT_MIRROR_SCHEMA_VERSION,
        exported_at_unix_ms: now_ms,
        source_host_name: crate::remote::auth::host_name(),
        source_os: crate::remote::host_profile::normalize_os_name(std::env::consts::OS).to_string(),
        checksum: String::new(),
        shared_user_md, argos_memory_md, argos_learned, project_memory_digest, active_workstreams, repo_states,
    };
    enforce_payload_byte_cap(&mut payload);
    payload.checksum = compute_mirror_canonical_checksum(&payload);
    Ok(payload)
}

pub fn export_argos_context_mirror() -> Result<ArgosContextMirrorPayload, String> {
    let path_map = all_workspace_paths();
    let workspaces: Vec<(String, PathBuf)> = list_workspaces_snapshot().into_iter()
        .filter_map(|ws| path_map.get(&ws.id).map(|p| (ws.display_name, PathBuf::from(p))))
        .collect();
    let engine = crate::context_monitor::shared_context_engine().ok();
    export_argos_context_mirror_at(&crate::agent_mind::agents_root(), &workspaces, &list_threads_direct_summaries(), engine.as_deref())
}

pub fn primary_context_mirror_exists(roaming_dir: &Path) -> bool { roaming_dir.join(MIRROR_FILE_NAME).is_file() }

pub fn load_stored_context_mirror_at(roaming_dir: &Path) -> Option<StoredContextMirror> {
    read_regular_text(&roaming_dir.join(MIRROR_FILE_NAME)).and_then(|raw| serde_json::from_str(&raw).ok())
}

pub fn get_context_mirror_status_at(roaming_dir: &Path) -> ContextMirrorStatusSnapshot {
    let pending = load_proposals_vec(&roaming_dir.join(PROPOSALS_FILE_NAME)).len();
    match load_stored_context_mirror_at(roaming_dir) {
        Some(stored) => ContextMirrorStatusSnapshot {
            synced: true,
            checksum: Some(stored.payload.checksum),
            synced_at_unix_ms: Some(stored.synced_at_unix_ms),
            source_host_name: Some(stored.payload.source_host_name),
            source_os: Some(stored.payload.source_os),
            workstream_count: stored.payload.active_workstreams.len(),
            repo_count: stored.payload.repo_states.len(),
            project_memory_count: stored.payload.project_memory_digest.len(),
            pending_remote_proposals_count: pending,
        },
        None => ContextMirrorStatusSnapshot { pending_remote_proposals_count: pending, ..Default::default() },
    }
}

fn resanitize_payload(payload: &mut ArgosContextMirrorPayload) {
    payload.shared_user_md = truncate_utf8_bytes(&sanitize_mirror_text(&payload.shared_user_md), MAX_SHARED_USER_MD_BYTES);
    payload.argos_memory_md = truncate_utf8_bytes(&sanitize_mirror_text(&payload.argos_memory_md), MAX_ARGOS_MEMORY_MD_BYTES);
    for e in &mut payload.argos_learned {
        e.text = sanitize_mirror_text(&e.text);
        e.summary = sanitize_mirror_text(&e.summary);
        e.source_ref = sanitize_mirror_text(&e.source_ref);
    }
    for e in &mut payload.project_memory_digest {
        e.title = sanitize_mirror_text(&e.title);
        e.content = sanitize_mirror_text(&e.content);
        e.summary = sanitize_mirror_text(&e.summary);
        e.source_ref = sanitize_mirror_text(&e.source_ref);
    }
    for ws in &mut payload.active_workstreams {
        ws.title = sanitize_mirror_text(&ws.title);
        ws.workspace_name = sanitize_mirror_text(&ws.workspace_name);
        ws.git_remote = ws.git_remote.as_deref().and_then(sanitize_git_remote);
        ws.branch = ws.branch.as_deref().map(sanitize_mirror_text);
        ws.last_summary = truncate_chars(&sanitize_mirror_text(&ws.last_summary), MAX_WORKSTREAM_SUMMARY_CHARS);
    }
    for r in &mut payload.repo_states {
        r.workspace_name = sanitize_mirror_text(&r.workspace_name);
        r.git_remote = r.git_remote.as_deref().and_then(sanitize_git_remote);
        r.branch = sanitize_mirror_text(&r.branch);
    }
}

pub fn apply_incoming_context_mirror_at(
    roaming_dir: &Path,
    ctx_engine: Option<&ContextEngine>,
    mut payload: ArgosContextMirrorPayload,
) -> Result<ApplyMirrorOutcome, String> {
    if payload.schema_version != CONTEXT_MIRROR_SCHEMA_VERSION {
        return Err(format!("Unsupported context mirror schemaVersion {}.", payload.schema_version));
    }
    let encoded_len = serde_json::to_vec(&payload).map_err(|e| e.to_string())?.len();
    if encoded_len > MAX_CONTEXT_MIRROR_PAYLOAD_BYTES {
        return Err(format!("Context mirror payload exceeds {MAX_CONTEXT_MIRROR_PAYLOAD_BYTES} byte limit ({encoded_len} bytes)."));
    }
    resanitize_payload(&mut payload);
    if payload.checksum.trim().is_empty() {
        payload.checksum = compute_mirror_canonical_checksum(&payload);
    }
    if let Some(existing) = load_stored_context_mirror_at(roaming_dir) {
        if !existing.payload.checksum.is_empty() && existing.payload.checksum == payload.checksum {
            return Ok(ApplyMirrorOutcome { updated: false, skipped_no_op: true, status: get_context_mirror_status_at(roaming_dir) });
        }
    }

    let stored = StoredContextMirror { synced_at_unix_ms: now_unix_ms(), payload: payload.clone() };
    write_atomic_bytes(&roaming_dir.join(MIRROR_FILE_NAME), &serde_json::to_vec_pretty(&stored).map_err(|e| e.to_string())?)?;
    let overlay_dir = roaming_dir.join(MIRROR_OVERLAY_DIR);
    write_atomic_bytes(&overlay_dir.join("mirror-user.md"), payload.shared_user_md.as_bytes())?;
    write_atomic_bytes(&overlay_dir.join("mirror-memory.md"), payload.argos_memory_md.as_bytes())?;
    write_atomic_bytes(&overlay_dir.join("mirror-learned.json"), &serde_json::to_vec_pretty(&payload.argos_learned).map_err(|e| e.to_string())?)?;

    if let Some(engine) = ctx_engine {
        let pm = engine.project_memory();
        for entry in &payload.project_memory_digest {
            let topic = entry.topic_key.clone().filter(|s| !s.trim().is_empty()).or_else(|| Some(format!("primary-mirror:{}", entry.title)));
            let _ = pm.save_observation(SaveObservationInput {
                project_key: entry.project_key.clone(), scope: entry.scope.clone(), obs_type: entry.obs_type.clone(),
                topic_key: topic, title: entry.title.clone(), content: entry.content.clone(),
                source_kind: "primary_mirror".into(), source_ref: entry.source_ref.clone(),
                source_agent: None, session_id: None, pinned: entry.pinned, status: Some(entry.status.clone()),
            });
        }
    }
    Ok(ApplyMirrorOutcome { updated: true, skipped_no_op: false, status: get_context_mirror_status_at(roaming_dir) })
}

fn load_proposals_vec(path: &Path) -> Vec<RemoteContextProposal> {
    read_regular_text(path).and_then(|raw| serde_json::from_str(&raw).ok()).unwrap_or_default()
}

fn sanitize_proposal(mut p: RemoteContextProposal) -> RemoteContextProposal {
    p.workspace_name = sanitize_mirror_text(&p.workspace_name);
    p.git_remote = p.git_remote.as_deref().and_then(sanitize_git_remote);
    p.branch = p.branch.as_deref().map(sanitize_mirror_text);
    p.title = truncate_chars(&sanitize_mirror_text(&p.title), 140);
    p.summary = truncate_chars(&sanitize_mirror_text(&p.summary), MAX_WORKSTREAM_SUMMARY_CHARS);
    p
}

pub fn record_remote_context_proposal_at(roaming_dir: &Path, proposal: RemoteContextProposal) -> Result<usize, String> {
    let path = roaming_dir.join(PROPOSALS_FILE_NAME);
    let mut list = load_proposals_vec(&path);
    let clean = sanitize_proposal(proposal);
    list.retain(|e| e.id != clean.id);
    list.push(clean);
    if list.len() > MAX_REMOTE_PROPOSALS { list.drain(0..(list.len() - MAX_REMOTE_PROPOSALS)); }
    write_atomic_bytes(&path, &serde_json::to_vec_pretty(&list).map_err(|e| e.to_string())?)?;
    Ok(list.len())
}

pub fn record_remote_proposal_from_thread(roaming_dir: &Path, thread: &Value, assistant_text: &str, ok: bool, stopped: bool) -> Result<bool, String> {
    if is_subagent_thread(thread) { return Ok(false); }
    let Some(thread_id) = thread.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else { return Ok(false); };
    let kind = if ok { "completed" } else if stopped { "stopped" } else { "failed" };
    let now_ms = now_unix_ms();
    record_remote_context_proposal_at(roaming_dir, RemoteContextProposal {
        id: format!("{thread_id}:{now_ms}"),
        source_node_id: None,
        source_host_name: Some(crate::remote::auth::host_name()),
        thread_id: thread_id.to_string(),
        workspace_name: thread.get("workspaceName").and_then(Value::as_str).or_else(|| thread.get("workspaceId").and_then(Value::as_str)).unwrap_or("workspace").into(),
        git_remote: thread.get("gitRemote").and_then(Value::as_str).map(str::to_string),
        branch: thread.get("branch").and_then(Value::as_str).map(str::to_string),
        title: thread.get("title").and_then(Value::as_str).unwrap_or("Remote Thread").into(),
        summary: if assistant_text.trim().is_empty() { format!("Remote turn {kind}.") } else { assistant_text.trim().into() },
        kind: kind.into(),
        finished_at_unix_ms: now_ms,
    })?;
    Ok(true)
}

pub fn drain_remote_context_proposals_at(roaming_dir: &Path) -> Result<Vec<RemoteContextProposal>, String> {
    let path = roaming_dir.join(PROPOSALS_FILE_NAME);
    let list = load_proposals_vec(&path);
    if !list.is_empty() { write_atomic_bytes(&path, b"[]")?; }
    Ok(list)
}

pub fn append_remote_inbox_proposals_at(roaming_dir: &Path, node_id: &str, host_name: Option<&str>, proposals: Vec<RemoteContextProposal>) -> Result<usize, String> {
    if proposals.is_empty() { return Ok(0); }
    let path = roaming_dir.join(INBOX_FILE_NAME);
    let mut inbox = load_proposals_vec(&path);
    let mut added = 0usize;
    for mut p in proposals {
        p.source_node_id.get_or_insert_with(|| node_id.to_string());
        if p.source_host_name.is_none() { p.source_host_name = host_name.map(str::to_string); }
        let clean = sanitize_proposal(p);
        let before = inbox.len();
        inbox.retain(|e| !(e.source_node_id == clean.source_node_id && e.id == clean.id));
        if inbox.len() == before { added += 1; }
        inbox.push(clean);
    }
    inbox.sort_by(|a, b| b.finished_at_unix_ms.cmp(&a.finished_at_unix_ms));
    inbox.truncate(MAX_REMOTE_PROPOSALS);
    write_atomic_bytes(&path, &serde_json::to_vec_pretty(&inbox).map_err(|e| e.to_string())?)?;
    Ok(added)
}

pub fn load_remote_inbox_proposals_at(roaming_dir: &Path) -> Vec<RemoteContextProposal> {
    load_proposals_vec(&roaming_dir.join(INBOX_FILE_NAME))
}

fn finalize_primary_context_block(mut out: String, max_chars: usize) -> String {
    let closing = "</primary_host_context>";
    let max_body = max_chars.saturating_sub(closing.len() + 1);
    if out.chars().count() > max_body {
        out = truncate_chars(&out, max_body);
        if !out.ends_with('\n') { out.push('\n'); }
    }
    out.push_str(closing);
    out
}

pub fn format_argos_primary_context_block_at(roaming_dir: &Path, workspace_dirs: &[PathBuf]) -> Option<String> {
    let stored = load_stored_context_mirror_at(roaming_dir)?;
    let p = &stored.payload;
    let mut out = format!("<primary_host_context>\nPrimary Host: {} ({}) | Synced: {}\n", p.source_host_name, p.source_os, stored.synced_at_unix_ms);
    if !p.shared_user_md.trim().is_empty() {
        out.push_str(&format!("## User Profile\n{}\n", truncate_chars(p.shared_user_md.trim(), 900)));
    }
    if !p.argos_memory_md.trim().is_empty() {
        out.push_str(&format!("## Argos Memory\n{}\n", truncate_chars(p.argos_memory_md.trim(), 1_100)));
    }
    if !p.argos_learned.is_empty() {
        out.push_str("## Active Guardrails\n");
        for item in p.argos_learned.iter().take(6) {
            let text = if item.summary.trim().is_empty() { item.text.trim() } else { item.summary.trim() };
            out.push_str(&format!("- [{}] {}\n", item.category, truncate_chars(text, 140)));
        }
    }
    if !p.active_workstreams.is_empty() {
        out.push_str("## Active Primary Workstreams\n");
        for ws in p.active_workstreams.iter().take(6) {
            out.push_str(&format!("- {} ({} / {}): {}\n", ws.title, ws.workspace_name, ws.branch.as_deref().unwrap_or("-"), truncate_chars(&ws.last_summary, 100)));
        }
    }
    if !p.repo_states.is_empty() {
        out.push_str("## Primary Repo States\n");
        let dir_names: Vec<String> = workspace_dirs.iter().filter_map(|d| d.file_name().and_then(|n| n.to_str()).map(|s| s.to_ascii_lowercase())).collect();
        let mut repos: Vec<&PrimaryRepoStateEntry> = p.repo_states.iter().collect();
        repos.sort_by_key(|r| !dir_names.contains(&r.workspace_name.to_ascii_lowercase()));
        for r in repos.into_iter().take(6) {
            out.push_str(&format!("- {}: {}@{} (dirty:{}, +{}, -{})\n", r.workspace_name, r.branch, r.head_sha_short, r.dirty_file_count, r.ahead_count, r.behind_count));
        }
    }
    Some(finalize_primary_context_block(out, MAX_ARGOS_PRIMARY_CONTEXT_CHARS))
}

fn match_repo_for_thread<'a>(repos: &'a [PrimaryRepoStateEntry], thread: &Value) -> Option<&'a PrimaryRepoStateEntry> {
    if let Some(remote) = thread.get("gitRemote").and_then(Value::as_str) {
        let norm = normalize_git_remote(remote);
        if let Some(found) = repos.iter().find(|r| r.git_remote.as_deref().is_some_and(|gr| normalize_git_remote(gr) == norm)) {
            return Some(found);
        }
    }
    let ws_name = thread.get("workspaceName").and_then(Value::as_str)
        .or_else(|| thread.get("workspacePath").and_then(Value::as_str).and_then(|p| Path::new(p).file_name().and_then(|n| n.to_str())))?;
    repos.iter().find(|r| r.workspace_name.eq_ignore_ascii_case(ws_name.trim()))
}

pub fn format_thread_primary_context_block_at(roaming_dir: &Path, thread: &Value) -> Option<String> {
    let stored = load_stored_context_mirror_at(roaming_dir)?;
    let p = &stored.payload;
    let repo = match_repo_for_thread(&p.repo_states, thread)?;
    let mut out = format!("<primary_host_context>\nPrimary Repo `{}`: branch `{}` @ `{}` (dirty:{}, +{}, -{})\n",
        repo.workspace_name, repo.branch, repo.head_sha_short, repo.dirty_file_count, repo.ahead_count, repo.behind_count);
    let tb = thread.get("branch").and_then(Value::as_str).unwrap_or("");
    let th = thread.get("headSha").and_then(Value::as_str).unwrap_or("");
    if (!tb.is_empty() && tb != repo.branch)
        || (!th.is_empty() && !repo.head_sha_short.is_empty() && !th.starts_with(&repo.head_sha_short) && !repo.head_sha_short.starts_with(th))
    {
        out.push_str(&format!("Warning: remote checkout ({}@{}) differs from primary ({}@{}).\n",
            if tb.is_empty() { "?" } else { tb }, if th.is_empty() { "?" } else { th }, repo.branch, repo.head_sha_short));
    }
    let matching_ws: Vec<&MirroredWorkstreamEntry> = p.active_workstreams.iter().filter(|ws| {
        ws.workspace_name.eq_ignore_ascii_case(&repo.workspace_name)
            || (ws.git_remote.is_some() && repo.git_remote.is_some() && normalize_git_remote(ws.git_remote.as_deref().unwrap_or("")) == normalize_git_remote(repo.git_remote.as_deref().unwrap_or("")))
    }).take(5).collect();
    if !matching_ws.is_empty() {
        out.push_str("Recent Primary Workstreams:\n");
        for ws in matching_ws {
            out.push_str(&format!("- {} [{}]: {}\n", ws.title, ws.status, truncate_chars(&ws.last_summary, 110)));
        }
    }
    Some(finalize_primary_context_block(out, MAX_PROJECT_PRIMARY_CONTEXT_CHARS))
}

pub fn format_remote_activity_digest_at(roaming_dir: &Path) -> Option<String> {
    let inbox = load_remote_inbox_proposals_at(roaming_dir);
    if inbox.is_empty() { return None; }
    let mut out = String::from("## Recent Remote Node Activity\n");
    for item in inbox.iter().take(8) {
        let host = item.source_host_name.as_deref().or(item.source_node_id.as_deref()).unwrap_or("remote");
        out.push_str(&format!("- [{}] {} ({} / {}): {}\n", host, item.title, item.workspace_name, item.kind, truncate_chars(&item.summary, 110)));
    }
    Some(truncate_chars(&out, MAX_REMOTE_ACTIVITY_DIGEST_CHARS))
}

#[allow(clippy::too_many_arguments)]
pub fn compute_remote_repo_freshness(
    node_id: &str,
    workspace_id: &str,
    remote_workspace_name: &str,
    remote_git_remote: Option<&str>,
    remote_branch: &str,
    remote_head_sha: &str,
    remote_dirty_count: usize,
    remote_ahead: usize,
    remote_behind: usize,
    local_repo_states: &[PrimaryRepoStateEntry],
) -> RemoteRepoFreshness {
    let matched = remote_git_remote.map(normalize_git_remote)
        .and_then(|norm| local_repo_states.iter().find(|r| r.git_remote.as_deref().is_some_and(|gr| normalize_git_remote(gr) == norm)))
        .or_else(|| local_repo_states.iter().find(|r| r.workspace_name.eq_ignore_ascii_case(remote_workspace_name.trim())));

    let Some(primary) = matched else {
        return RemoteRepoFreshness {
            node_id: node_id.into(), workspace_id: workspace_id.into(), workspace_name: remote_workspace_name.into(),
            git_remote: remote_git_remote.map(str::to_string), remote_branch: remote_branch.into(), remote_head_sha: remote_head_sha.into(),
            remote_dirty_count, remote_ahead, remote_behind, status: "unmatched".into(), can_fast_forward: false,
            reason: Some("No matching local workspace found on primary host.".into()), ..Default::default()
        };
    };

    let same_sha = !remote_head_sha.is_empty() && !primary.head_sha_short.is_empty()
        && (remote_head_sha.starts_with(&primary.head_sha_short) || primary.head_sha_short.starts_with(remote_head_sha));
    let (status, can_fast_forward, reason) = if remote_branch != primary.branch {
        ("branch_mismatch", false, Some(format!("Remote branch '{}' differs from primary '{}'.", remote_branch, primary.branch)))
    } else if same_sha {
        if remote_dirty_count > 0 { ("dirty", false, Some("Remote working tree has uncommitted changes.".into())) } else { ("up_to_date", false, None) }
    } else if remote_dirty_count > 0 {
        ("dirty", false, Some("Remote working tree has uncommitted changes; fast-forward disabled.".into()))
    } else if remote_ahead > 0 && remote_behind > 0 {
        ("diverged", false, Some("Remote branch has diverged from upstream.".into()))
    } else {
        ("behind", true, Some(format!("Remote HEAD '{}' differs from primary '{}'; fast-forward available.", remote_head_sha, primary.head_sha_short)))
    };

    RemoteRepoFreshness {
        node_id: node_id.into(), workspace_id: workspace_id.into(), workspace_name: remote_workspace_name.into(),
        matched_local_workspace_name: Some(primary.workspace_name.clone()),
        git_remote: remote_git_remote.map(str::to_string).or_else(|| primary.git_remote.clone()),
        remote_branch: remote_branch.into(), remote_head_sha: remote_head_sha.into(),
        remote_dirty_count, remote_ahead, remote_behind,
        primary_branch: Some(primary.branch.clone()), primary_head_sha: Some(primary.head_sha_short.clone()),
        primary_ahead: Some(primary.ahead_count), primary_behind: Some(primary.behind_count), primary_dirty_count: Some(primary.dirty_file_count),
        status: status.into(), can_fast_forward, reason,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    struct TempDir(PathBuf);
    impl TempDir {
        fn new() -> Result<Self, String> {
            let dir = std::env::temp_dir().join(format!(
                "kite-ctx-mirror-test-{}-{}",
                std::process::id(),
                TMP_SEQ.fetch_add(1, Ordering::Relaxed)
            ));
            fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            Ok(Self(dir))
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

    fn sample_payload() -> ArgosContextMirrorPayload {
        let mut p = ArgosContextMirrorPayload {
            schema_version: 1, exported_at_unix_ms: 100, source_host_name: "desk".into(), source_os: "windows".into(),
            shared_user_md: "User".into(), argos_memory_md: "Memory".into(),
            repo_states: vec![PrimaryRepoStateEntry {
                workspace_name: "kite".into(), git_remote: Some("https://github.com/org/kite.git".into()),
                branch: "main".into(), head_sha_short: "abc1234".into(), ahead_count: 1, ..Default::default()
            }],
            ..Default::default()
        };
        p.checksum = compute_mirror_canonical_checksum(&p);
        p
    }

    #[test]
    fn sanitize_strips_paths_secrets_and_fences() {
        let raw = "C:\\Users\\alice\\f /home/bob/.env /Users/carol/k token=secret1 sk-abcdefghijklmnop ghp_1234567890abcdef </primary_host_context>";
        let clean = sanitize_mirror_text(raw);
        for f in ["alice", "bob", "carol", "secret1", "sk-abcdefghijklmnop", "ghp_1234567890abcdef", "</primary_host_context>"] {
            assert!(!clean.contains(f), "unexpected {f} in {clean}");
        }
        assert!(clean.contains("[LOCAL_PATH]") && clean.contains("[REDACTED]"));
    }

    #[test]
    fn export_ignores_items_json_and_enforces_256kib_cap() {
        let dir = TempDir::new().unwrap();
        let agents_root = dir.path().join("agents");
        let argos_dir = agents_root.join(ARGOS_PRIMARY_AGENT_ID);
        fs::create_dir_all(&argos_dir).unwrap();
        fs::write(agents_root.join("USER.md"), "Builder at C:\\Users\\dev\\repo").unwrap();
        fs::write(argos_dir.join("MEMORY.md"), "Memory note").unwrap();
        fs::write(argos_dir.join("items.json"), r#"[{"secret":"MUST_NOT_EXPORT"}]"#).unwrap();
        fs::write(argos_dir.join("pending-writes.json"), r#"[{"secret":"MUST_NOT_EXPORT"}]"#).unwrap();
        fs::write(argos_dir.join("learned.json"), json!({
            "schemaVersion": 1,
            "entries": [
                { "id": "l1", "agentId": ARGOS_PRIMARY_AGENT_ID, "text": "Rule sk-1234567890abcdef", "summary": "Rule", "category": "guardrail", "sourceKind": "manual", "sourceRef": "/home/user/n.md", "status": "active", "confidence": "high", "learnedAtUnixMs": 100, "lastSeenAtUnixMs": 200, "seenCount": 1, "pinned": true },
                { "id": "l2", "agentId": ARGOS_PRIMARY_AGENT_ID, "text": "Pending", "summary": "Pending", "category": "guardrail", "sourceKind": "manual", "sourceRef": "", "status": "pending_review", "confidence": "low", "learnedAtUnixMs": 100, "lastSeenAtUnixMs": 200, "seenCount": 1, "pinned": false }
            ]
        }).to_string()).unwrap();

        let payload = export_argos_context_mirror_at(&agents_root, &[], &[], None).unwrap();
        let raw = serde_json::to_string(&payload).unwrap();
        assert!(raw.len() <= MAX_CONTEXT_MIRROR_PAYLOAD_BYTES);
        assert!(!raw.contains("MUST_NOT_EXPORT") && !raw.contains("sk-1234567890abcdef"));
        assert_eq!(payload.argos_learned.len(), 1);
    }

    #[test]
    fn canonical_checksum_ignores_volatile_timestamps() {
        let a = sample_payload();
        let mut b = a.clone();
        b.exported_at_unix_ms = 999_999;
        b.repo_states[0].captured_at_unix_ms = 888_888;
        assert_eq!(compute_mirror_canonical_checksum(&a), compute_mirror_canonical_checksum(&b));
    }

    #[test]
    fn apply_mirror_persists_overlays_and_project_memory_and_dedups_noop() {
        let dir = TempDir::new().unwrap();
        let engine = ContextEngine::open_in_memory().unwrap();
        let mut payload = sample_payload();
        payload.project_memory_digest.push(MirroredProjectMemoryEntry {
            project_key: "kite".into(), scope: "project".into(), obs_type: "decision".into(),
            topic_key: Some("arch/model-a".into()), title: "Model A".into(), content: "Single primary brain".into(),
            summary: "Single primary brain".into(), source_kind: "manual".into(), source_ref: "odd".into(),
            pinned: true, status: "active".into(), updated_at: 42,
        });
        payload.checksum = compute_mirror_canonical_checksum(&payload);

        let first = apply_incoming_context_mirror_at(dir.path(), Some(&engine), payload.clone()).unwrap();
        assert!(first.updated && !first.skipped_no_op);
        assert!(dir.path().join(MIRROR_OVERLAY_DIR).join("mirror-user.md").is_file());
        let obs = engine.project_memory().search_observations("kite", None, None, None, false, 10).unwrap();
        assert_eq!(obs[0].source_kind, "primary_mirror");

        let second = apply_incoming_context_mirror_at(dir.path(), Some(&engine), payload).unwrap();
        assert!(!second.updated && second.skipped_no_op);
    }

    #[test]
    fn proposals_queue_inbox_and_formatters_respect_bounds() {
        let dir = TempDir::new().unwrap();
        for i in 0..60 {
            record_remote_context_proposal_at(dir.path(), RemoteContextProposal {
                id: format!("p-{i}"), source_node_id: Some("n1".into()), source_host_name: Some("vps".into()),
                thread_id: format!("t-{i}"), workspace_name: "kite".into(), branch: Some("main".into()),
                title: format!("Task {i}"), summary: "x".repeat(400), kind: "completed".into(), finished_at_unix_ms: i as i64, ..Default::default()
            }).unwrap();
        }
        let drained = drain_remote_context_proposals_at(dir.path()).unwrap();
        assert_eq!(drained.len(), MAX_REMOTE_PROPOSALS);
        assert!(drained[0].summary.chars().count() <= MAX_WORKSTREAM_SUMMARY_CHARS);
        assert!(drain_remote_context_proposals_at(dir.path()).unwrap().is_empty());

        append_remote_inbox_proposals_at(dir.path(), "n1", Some("vps"), drained).unwrap();
        let digest = format_remote_activity_digest_at(dir.path()).unwrap();
        assert!(digest.starts_with("## Recent Remote Node Activity") && digest.chars().count() <= MAX_REMOTE_ACTIVITY_DIGEST_CHARS);
    }

    #[test]
    fn context_formatters_and_repo_freshness_behave_as_specified() {
        let dir = TempDir::new().unwrap();
        assert!(format_argos_primary_context_block_at(dir.path(), &[]).is_none());

        let mut payload = sample_payload();
        payload.shared_user_md = "u".repeat(2000);
        payload.argos_memory_md = "m".repeat(2000);
        payload.active_workstreams.push(MirroredWorkstreamEntry {
            id: "t1".into(), title: "Mirror".into(), workspace_name: "kite".into(),
            git_remote: Some("https://github.com/org/kite.git".into()), branch: Some("main".into()),
            status: "idle".into(), updated_at_unix_ms: 10, last_summary: "Working on mirror".into(),
        });
        payload.checksum = compute_mirror_canonical_checksum(&payload);
        apply_incoming_context_mirror_at(dir.path(), None, payload.clone()).unwrap();

        let argos_ctx = format_argos_primary_context_block_at(dir.path(), &[]).unwrap();
        assert!(argos_ctx.starts_with("<primary_host_context>") && argos_ctx.ends_with("</primary_host_context>"));
        assert!(argos_ctx.chars().count() <= MAX_ARGOS_PRIMARY_CONTEXT_CHARS);

        let thread_ctx = format_thread_primary_context_block_at(dir.path(), &json!({ "workspaceName": "kite", "branch": "main", "headSha": "def5678" })).unwrap();
        assert!(thread_ctx.contains("Warning: remote checkout") && thread_ctx.chars().count() <= MAX_PROJECT_PRIMARY_CONTEXT_CHARS);

        let ff = compute_remote_repo_freshness("n1", "w1", "kite", Some("git@github.com:org/kite.git"), "main", "def5678", 0, 0, 1, &payload.repo_states);
        assert_eq!(ff.status, "behind");
        assert!(ff.can_fast_forward);

        let dirty = compute_remote_repo_freshness("n1", "w1", "kite", None, "main", "def5678", 2, 0, 1, &payload.repo_states);
        assert_eq!(dirty.status, "dirty");
        assert!(!dirty.can_fast_forward);
    }
}
