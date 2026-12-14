use crate::agent_mind::home::{
    set_mind_baseline_hash_at, write_agent_memory_topic_at, write_agent_soul_at,
};
use crate::agent_mind::memory::{
    memory_path, sync_agent_instructions, write_agent_memory_at_with_budget,
};
use crate::agent_mind::skills::apply_approved_skill_write_at;
use crate::agent_mind::types::AgentMindError;
use crate::agent_mind::utils::{ensure_agent_id, prepare_file, read_regular, sha256_hex};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const MAX_PENDING_WRITES_PER_AGENT: usize = 100;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PendingMindWrite {
    pub id: String,
    pub agent_id: String,
    /// `"memory" | "user" | "topic" | "skill" | "brief" | "soul" | "routine" | "config"`
    pub target_kind: String,
    /// `"memory"`, `"user"`, topic slug, skill id, `"brief"`, `"soul"`, routine id/`templateRoutineId`, or `"config"`.
    pub target_id: String,
    /// `"append" | "replace" | "create" | "patch"`
    pub action: String,
    pub summary: String,
    pub diff_preview: String,
    pub proposed_content: String,
    pub origin: String,
    pub created_at_unix_ms: i64,
    #[serde(default = "default_status_pending")]
    pub status: String,
    #[serde(default)]
    pub decided_at_unix_ms: Option<i64>,
    #[serde(default)]
    pub reason: Option<String>,
}

fn default_status_pending() -> String {
    "pending".to_string()
}

#[derive(Debug, Clone)]
pub struct NewPendingMindWrite {
    pub target_kind: String,
    pub target_id: String,
    pub action: String,
    pub summary: String,
    pub diff_preview: String,
    pub proposed_content: String,
    pub origin: String,
    pub reason: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PendingWritesStore {
    #[serde(default = "default_schema_version")]
    schema_version: u32,
    #[serde(default)]
    entries: Vec<PendingMindWrite>,
}

fn default_schema_version() -> u32 {
    1
}

fn store_lock() -> &'static Mutex<()> {
    static LOCK: OnceLock<Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| Mutex::new(()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn pending_writes_path(root: &Path, agent_id: &str) -> Result<PathBuf, AgentMindError> {
    ensure_agent_id(agent_id)?;
    Ok(root.join(agent_id).join("pending-writes.json"))
}

fn load_store_unlocked(root: &Path, agent_id: &str) -> Result<PendingWritesStore, AgentMindError> {
    let path = pending_writes_path(root, agent_id)?;
    match read_regular(&path) {
        Ok(None) => Ok(PendingWritesStore {
            schema_version: 1,
            entries: Vec::new(),
        }),
        Ok(Some(bytes)) => Ok(serde_json::from_slice::<PendingWritesStore>(&bytes).unwrap_or_default()),
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "Pending writes queue could not be read.",
        )),
    }
}

fn save_store_unlocked(
    root: &Path,
    agent_id: &str,
    store: &PendingWritesStore,
) -> Result<(), AgentMindError> {
    let path = pending_writes_path(root, agent_id)?;
    prepare_file(root, &path)?;
    let encoded = serde_json::to_vec_pretty(store).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not serialize pending writes.")
    })?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, encoded).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not write pending writes.")
    })?;
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            AgentMindError::new("agent_data_failed", "Could not persist pending writes.")
        })?;
    }
    Ok(())
}

pub(crate) fn emit_pending_writes_changed(agent_id: &str, pending_count: usize) {
    let payload = json!({ "agentId": agent_id, "pendingCount": pending_count });
    if !crate::host_events::emit_gui_event("kite:agent-pending-writes-changed", &payload) {
        crate::remote::publish_remote_event("agent_pending_writes_changed", payload);
    }
}

pub fn stage_pending_write_at(
    root: &Path,
    agent_id: &str,
    input: NewPendingMindWrite,
) -> Result<PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let (entry, pending_count) = {
        let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_store_unlocked(root, agent_id)?;
        let now = now_unix_ms();

        // Deduplicate exact pending write proposals without bumping timestamp.
        if let Some(existing) = store.entries.iter().find(|item| {
            item.status == "pending"
                && item.target_kind == input.target_kind
                && item.target_id == input.target_id
                && item.proposed_content == input.proposed_content
        }) {
            return Ok(existing.clone());
        }

        // Coalesce identical pending write proposals for the same target.
        if let Some(existing) = store.entries.iter_mut().find(|item| {
            item.status == "pending"
                && item.target_kind == input.target_kind
                && item.target_id == input.target_id
        }) {
            existing.action = input.action;
            existing.summary = input.summary;
            existing.diff_preview = input.diff_preview;
            existing.proposed_content = input.proposed_content;
            existing.origin = input.origin;
            existing.reason = input.reason;
            existing.created_at_unix_ms = now;
            let cloned = existing.clone();
            let pending_count = store.entries.iter().filter(|e| e.status == "pending").count();
            save_store_unlocked(root, agent_id, &store)?;
            (cloned, pending_count)
        } else {
            let record = PendingMindWrite {
                id: Uuid::new_v4().to_string(),
                agent_id: agent_id.to_string(),
                target_kind: input.target_kind,
                target_id: input.target_id,
                action: input.action,
                summary: input.summary,
                diff_preview: input.diff_preview,
                proposed_content: input.proposed_content,
                origin: input.origin,
                created_at_unix_ms: now,
                status: "pending".to_string(),
                decided_at_unix_ms: None,
                reason: input.reason,
            };
            store.entries.insert(0, record.clone());
            if store.entries.len() > MAX_PENDING_WRITES_PER_AGENT {
                store.entries.truncate(MAX_PENDING_WRITES_PER_AGENT);
            }
            let pending_count = store.entries.iter().filter(|e| e.status == "pending").count();
            save_store_unlocked(root, agent_id, &store)?;
            (record, pending_count)
        }
    };
    emit_pending_writes_changed(agent_id, pending_count);
    Ok(entry)
}

pub fn list_pending_writes_at(
    root: &Path,
    agent_id: &str,
    status_filter: Option<&str>,
) -> Result<Vec<PendingMindWrite>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = load_store_unlocked(root, agent_id)?;
    let filter = status_filter.map(str::trim).filter(|s| !s.is_empty());
    Ok(store
        .entries
        .into_iter()
        .filter(|e| filter.is_none_or(|f| e.status == f))
        .collect())
}

fn apply_approved_write(
    root: &Path,
    agent_id: &str,
    entry: &PendingMindWrite,
) -> Result<(), AgentMindError> {
    match entry.target_kind.as_str() {
        "memory" | "user" => {
            let target = entry.target_kind.as_str();
            let _ = write_agent_memory_at_with_budget(
                root,
                agent_id,
                target,
                &entry.proposed_content,
                "structured",
                None,
                None,
            )?;
            Ok(())
        }
        "topic" => {
            let _ = write_agent_memory_topic_at(
                root,
                agent_id,
                &entry.target_id,
                &entry.proposed_content,
                None,
            )?;
            Ok(())
        }
        "skill" => apply_approved_skill_write_at(
            root,
            agent_id,
            &entry.target_id,
            &entry.proposed_content,
            entry.reason.as_deref(),
        ),
        "brief" => {
            let next_brief = entry.proposed_content.trim().to_string();
            if next_brief.is_empty() {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    "Proposed brief cannot be empty.",
                ));
            }
            let found = {
                let Ok(mut list) = crate::persist::agents().lock() else {
                    return Err(AgentMindError::new(
                        "agent_data_failed",
                        "Could not acquire agents store.",
                    ));
                };
                if let Some(agent) = list.iter_mut().find(|a| a.id == agent_id) {
                    agent.brief = next_brief.clone();
                    agent.purpose = next_brief.clone();
                    true
                } else {
                    false
                }
            };
            if !found {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    &format!("Agent '{agent_id}' not found."),
                ));
            }
            crate::persist::persist();
            let digest = sha256_hex(next_brief.as_bytes());
            set_mind_baseline_hash_at(root, agent_id, "brief", &digest)?;
            let _ = sync_agent_instructions(root, agent_id);
            Ok(())
        }
        "soul" => {
            let _ = write_agent_soul_at(root, agent_id, &entry.proposed_content, None)?;
            let digest = sha256_hex(entry.proposed_content.as_bytes());
            set_mind_baseline_hash_at(root, agent_id, "SOUL.md", &digest)?;
            let _ = sync_agent_instructions(root, agent_id);
            Ok(())
        }
        "routine" => {
            let patch: Value = serde_json::from_str(&entry.proposed_content).map_err(|_| {
                AgentMindError::new(
                    "agent_data_failed",
                    "Routine pending write content must be valid JSON.",
                )
            })?;
            let Some(patch_map) = patch.as_object() else {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    "Routine pending write content must be a JSON object.",
                ));
            };
            if let Some(policy) = patch_map.get("missedRunPolicy").and_then(Value::as_str) {
                if !matches!(policy.trim(), "skip" | "catch_up_once") {
                    return Err(AgentMindError::new(
                        "agent_data_failed",
                        "Routine missedRunPolicy must be 'skip' or 'catch_up_once'.",
                    ));
                }
            }
            if let Some(mode) = patch_map.get("routineMode").and_then(Value::as_str) {
                if !matches!(
                    mode.trim(),
                    "standard" | "look_around" | "watch_pr" | "safe_background" | "script_only"
                ) {
                    return Err(AgentMindError::new(
                        "agent_data_failed",
                        "Unsupported routineMode in routine pending write.",
                    ));
                }
            }
            const ALLOWED_ROUTINE_PATCH_KEYS: &[&str] = &[
                "name",
                "prompt",
                "cadence",
                "triggerType",
                "routineMode",
                "missedRunPolicy",
                "missedRunGraceSecs",
                "scriptCommand",
                "escalateOnExitCode",
                "escalatePattern",
                "scriptEscalateOnNonzero",
                "scriptEscalateOnPattern",
                "permissionMode",
                "outputActions",
                "precheckCommand",
                "precheckExpect",
                "backgroundPreset",
                "isolationMode",
                "commitPolicy",
                "linkedSkillRefs",
                "templateRoutineId",
                "templateRoutineVersion",
                "workspaceId",
                "enabled",
            ];
            let updated = {
                let Ok(mut list) = crate::persist::routines().lock() else {
                    return Err(AgentMindError::new(
                        "agent_data_failed",
                        "Could not acquire routines store.",
                    ));
                };
                if let Some(rec) = list.iter_mut().find(|r| {
                    r.get("agentId").and_then(Value::as_str) == Some(agent_id)
                        && (r.get("id").and_then(Value::as_str) == Some(entry.target_id.as_str())
                            || r.get("templateRoutineId").and_then(Value::as_str)
                                == Some(entry.target_id.as_str()))
                }) {
                    let Some(rec_obj) = rec.as_object_mut() else {
                        return Err(AgentMindError::new(
                            "agent_data_failed",
                            "Target routine record is not a JSON object.",
                        ));
                    };
                    for key in ALLOWED_ROUTINE_PATCH_KEYS {
                        if let Some(val) = patch_map.get(*key) {
                            rec_obj.insert((*key).to_string(), val.clone());
                        }
                    }
                    if !patch_map.contains_key("escalatePattern") {
                        if let Some(pat) = patch_map.get("scriptEscalateOnPattern") {
                            rec_obj.insert("escalatePattern".to_string(), pat.clone());
                        }
                    }
                    if !patch_map.contains_key("escalateOnExitCode")
                        && patch_map
                            .get("scriptEscalateOnNonzero")
                            .and_then(Value::as_bool)
                            == Some(true)
                    {
                        rec_obj.insert("escalateOnExitCode".to_string(), json!(1));
                    }
                    true
                } else {
                    false
                }
            };
            if !updated {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    &format!(
                        "Routine '{}' not found for agent '{agent_id}'.",
                        entry.target_id
                    ),
                ));
            }
            crate::persist::persist();
            Ok(())
        }
        "config" => {
            let patch: Value = serde_json::from_str(&entry.proposed_content).map_err(|_| {
                AgentMindError::new(
                    "agent_data_failed",
                    "Config pending write content must be valid JSON.",
                )
            })?;
            if !patch.is_object() {
                return Err(AgentMindError::new(
                    "agent_data_failed",
                    "Config pending write content must be a JSON object.",
                ));
            }
            let mut cfg = crate::agents::load_agent_autonomy_config(agent_id);
            crate::agents::sanitize_autonomy_config_patch(&patch, &mut cfg);
            crate::agents::save_agent_autonomy_config(agent_id, &cfg)
                .map_err(|e| AgentMindError::new("agent_data_failed", &e))?;
            if patch.get("knowledgePacks").is_some() {
                crate::agents::sync_autonomy_knowledge_packs_to_mind(root, agent_id, &cfg, None);
            }
            let _ = sync_agent_instructions(root, agent_id);
            Ok(())
        }
        other => Err(AgentMindError::new(
            "agent_data_failed",
            &format!("Unsupported pending write target '{other}'."),
        )),
    }
}

pub fn approve_pending_write_at(
    root: &Path,
    agent_id: &str,
    write_id: &str,
) -> Result<PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_id = write_id.trim();
    if clean_id.is_empty() {
        return Err(AgentMindError::new("agent_data_failed", "writeId is required."));
    }
    let entry_snapshot = {
        let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
        let store = load_store_unlocked(root, agent_id)?;
        let Some(found) = store.entries.iter().find(|e| e.id == clean_id) else {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Pending write entry not found.",
            ));
        };
        if found.status != "pending" {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Pending write was already reviewed.",
            ));
        }
        found.clone()
    };

    apply_approved_write(root, agent_id, &entry_snapshot)?;

    let (updated, pending_count) = {
        let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_store_unlocked(root, agent_id)?;
        let now = now_unix_ms();
        let Some(item) = store.entries.iter_mut().find(|e| e.id == clean_id) else {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Pending write entry disappeared.",
            ));
        };
        item.status = "approved".to_string();
        item.decided_at_unix_ms = Some(now);
        let cloned = item.clone();
        let pending_count = store.entries.iter().filter(|e| e.status == "pending").count();
        save_store_unlocked(root, agent_id, &store)?;
        (cloned, pending_count)
    };
    emit_pending_writes_changed(agent_id, pending_count);
    Ok(updated)
}

pub fn reject_pending_write_at(
    root: &Path,
    agent_id: &str,
    write_id: &str,
) -> Result<PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_id = write_id.trim();
    if clean_id.is_empty() {
        return Err(AgentMindError::new("agent_data_failed", "writeId is required."));
    }
    let (updated, pending_count) = {
        let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
        let mut store = load_store_unlocked(root, agent_id)?;
        let now = now_unix_ms();
        let Some(item) = store.entries.iter_mut().find(|e| e.id == clean_id) else {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Pending write entry not found.",
            ));
        };
        item.status = "rejected".to_string();
        item.decided_at_unix_ms = Some(now);
        let cloned = item.clone();
        let pending_count = store.entries.iter().filter(|e| e.status == "pending").count();
        save_store_unlocked(root, agent_id, &store)?;
        (cloned, pending_count)
    };
    emit_pending_writes_changed(agent_id, pending_count);
    Ok(updated)
}

pub fn batch_review_pending_writes_at(
    root: &Path,
    agent_id: &str,
    ids: &[String],
    approve: bool,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let target_ids: Vec<String> = if ids.is_empty() {
        list_pending_writes_at(root, agent_id, Some("pending"))?
            .into_iter()
            .map(|e| e.id)
            .collect()
    } else {
        ids.to_vec()
    };

    let mut processed = Vec::new();
    let mut errors = Vec::new();
    for id in target_ids {
        let res = if approve {
            approve_pending_write_at(root, agent_id, &id)
        } else {
            reject_pending_write_at(root, agent_id, &id)
        };
        match res {
            Ok(item) => processed.push(item),
            Err(err) => errors.push(json!({ "id": id, "code": err.code, "message": err.message })),
        }
    }
    let remaining = list_pending_writes_at(root, agent_id, Some("pending"))?.len();
    Ok(json!({
        "agentId": agent_id,
        "approved": approve,
        "processed": processed,
        "errors": errors,
        "pendingCount": remaining,
    }))
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AutoAppliedMindWriteRecord {
    pub id: String,
    pub agent_id: String,
    pub target_kind: String,
    pub previous_content: String,
    pub new_content: String,
    pub appended_text: String,
    pub effective_mode: String,
    pub deciding_layer: String,
    pub reason: String,
    pub applied_at_unix_ms: i64,
    #[serde(default)]
    pub undone_at_unix_ms: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct NewAutoAppliedMindWrite {
    pub target_kind: String,
    pub previous_content: String,
    pub new_content: String,
    pub appended_text: String,
    pub effective_mode: String,
    pub deciding_layer: String,
    pub reason: String,
}

pub(crate) fn auto_apply_audit_path(root: &Path, agent_id: &str) -> Result<PathBuf, AgentMindError> {
    ensure_agent_id(agent_id)?;
    Ok(root.join(agent_id).join("auto_apply_audit.jsonl"))
}

fn load_auto_apply_audit_unlocked(
    root: &Path,
    agent_id: &str,
) -> Result<Vec<AutoAppliedMindWriteRecord>, AgentMindError> {
    let path = auto_apply_audit_path(root, agent_id)?;
    match read_regular(&path) {
        Ok(None) => Ok(Vec::new()),
        Ok(Some(bytes)) => {
            let text = String::from_utf8_lossy(&bytes);
            let mut out = Vec::new();
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() {
                    continue;
                }
                if let Ok(rec) = serde_json::from_str::<AutoAppliedMindWriteRecord>(trimmed) {
                    out.push(rec);
                }
            }
            Ok(out)
        }
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "Auto-apply audit log could not be read.",
        )),
    }
}

fn save_auto_apply_audit_unlocked(
    root: &Path,
    agent_id: &str,
    records: &[AutoAppliedMindWriteRecord],
) -> Result<(), AgentMindError> {
    let path = auto_apply_audit_path(root, agent_id)?;
    prepare_file(root, &path)?;
    let mut buf = String::new();
    for rec in records {
        let line = serde_json::to_string(rec).map_err(|_| {
            AgentMindError::new(
                "agent_data_failed",
                "Could not serialize auto-apply audit record.",
            )
        })?;
        buf.push_str(&line);
        buf.push('\n');
    }
    let tmp = path.with_extension("jsonl.tmp");
    fs::write(&tmp, buf.as_bytes()).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not write auto-apply audit log.")
    })?;
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|_| {
            let _ = fs::remove_file(&tmp);
            AgentMindError::new(
                "agent_data_failed",
                "Could not persist auto-apply audit log.",
            )
        })?;
    }
    Ok(())
}

/// Records an auto-applied low-risk mind write in `<agent_mind>/auto_apply_audit.jsonl`
/// with its prior content snapshot so the builder can inspect or undo it.
pub fn record_auto_applied_write_at(
    root: &Path,
    agent_id: &str,
    input: NewAutoAppliedMindWrite,
) -> Result<AutoAppliedMindWriteRecord, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut records = load_auto_apply_audit_unlocked(root, agent_id)?;
    let record = AutoAppliedMindWriteRecord {
        id: Uuid::new_v4().to_string(),
        agent_id: agent_id.to_string(),
        target_kind: input.target_kind,
        previous_content: input.previous_content,
        new_content: input.new_content,
        appended_text: input.appended_text,
        effective_mode: input.effective_mode,
        deciding_layer: input.deciding_layer,
        reason: input.reason,
        applied_at_unix_ms: now_unix_ms(),
        undone_at_unix_ms: None,
    };
    records.push(record.clone());
    if records.len() > MAX_PENDING_WRITES_PER_AGENT {
        let drain = records.len() - MAX_PENDING_WRITES_PER_AGENT;
        records.drain(..drain);
    }
    save_auto_apply_audit_unlocked(root, agent_id, &records)?;
    Ok(record)
}

/// Lists recorded auto-applied mind writes for `agent_id` (most recent first).
pub fn list_auto_applied_writes_at(
    root: &Path,
    agent_id: &str,
) -> Result<Vec<AutoAppliedMindWriteRecord>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut records = load_auto_apply_audit_unlocked(root, agent_id)?;
    records.reverse();
    Ok(records)
}

/// Restores `previous_content` for a previously auto-applied low-risk mind write
/// and marks its audit entry with `undone_at_unix_ms`.
pub fn undo_auto_applied_write_at(
    root: &Path,
    agent_id: &str,
    record_id: &str,
) -> Result<AutoAppliedMindWriteRecord, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_id = record_id.trim();
    if clean_id.is_empty() {
        return Err(AgentMindError::new("agent_data_failed", "recordId is required."));
    }
    let _guard = store_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut records = load_auto_apply_audit_unlocked(root, agent_id)?;
    let Some(idx) = records.iter().position(|r| r.id == clean_id) else {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Auto-applied mind write record not found.",
        ));
    };
    if records[idx].undone_at_unix_ms.is_some() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Auto-applied mind write was already undone.",
        ));
    }
    let target_kind = records[idx].target_kind.clone();
    let previous_content = records[idx].previous_content.clone();
    if target_kind != "memory" && target_kind != "user" {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Only low-risk 'memory' and 'user' auto-applied writes can be undone.",
        ));
    }
    let path = memory_path(root, agent_id, &target_kind)?;
    let rev_path = if target_kind == "user" && !path.exists() {
        let legacy = root.join(agent_id).join("user.txt");
        if legacy.exists() {
            legacy
        } else {
            path
        }
    } else {
        path
    };
    let current_rev = match read_regular(&rev_path) {
        Ok(Some(bytes)) => Some(sha256_hex(&bytes)),
        Ok(None) => None,
        Err(_) => {
            return Err(AgentMindError::new(
                "agent_data_unreadable",
                "Current mind file could not be read for undo.",
            ))
        }
    };
    let _ = write_agent_memory_at_with_budget(
        root,
        agent_id,
        &target_kind,
        &previous_content,
        "structured",
        current_rev.as_deref(),
        None,
    )?;
    records[idx].undone_at_unix_ms = Some(now_unix_ms());
    let updated = records[idx].clone();
    save_auto_apply_audit_unlocked(root, agent_id, &records)?;
    Ok(updated)
}

#[cfg(test)]
mod extended_target_tests {
    use super::*;
    use crate::agent_mind::home::{get_mind_baseline_hash_at, load_agent_soul_at};
    use crate::persist::{agents, routines, AgentProfile};

    #[test]
    fn dedups_identical_pending_write_and_approves_brief_soul_routine_config() {
        let root = std::env::temp_dir().join(format!("kite-pending-ext-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        fs::create_dir_all(root.join(&aid)).unwrap();

        {
            let mut list = agents().lock().unwrap();
            list.push(AgentProfile {
                id: aid.clone(),
                name: "Pending Target Tester".to_string(),
                engine: "claude-code".to_string(),
                purpose: "Old brief".to_string(),
                brief: "Old brief".to_string(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: None,
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
        }
        let rid = Uuid::new_v4().to_string();
        {
            let mut rlist = routines().lock().unwrap();
            rlist.push(json!({
                "id": rid,
                "agentId": aid,
                "templateRoutineId": "daily-sweep",
                "name": "Daily Sweep",
                "prompt": "Old prompt",
                "cadence": { "kind": "interval", "seconds": 3600 },
                "triggerType": "schedule",
                "routineMode": "look_around",
                "permissionMode": "fullAccess",
                "outputActions": ["notify_desktop"],
                "enabled": false
            }));
        }

        // 1. Exact duplicate staging returns identical ID and timestamp
        let first = stage_pending_write_at(
            &root,
            &aid,
            NewPendingMindWrite {
                target_kind: "brief".to_string(),
                target_id: "brief".to_string(),
                action: "replace".to_string(),
                summary: "Update brief".to_string(),
                diff_preview: "- Old brief\n+ Updated brief v2".to_string(),
                proposed_content: "Updated brief v2".to_string(),
                origin: "template_upgrade".to_string(),
                reason: Some("v2 upgrade".to_string()),
            },
        )
        .unwrap();
        let dup = stage_pending_write_at(
            &root,
            &aid,
            NewPendingMindWrite {
                target_kind: "brief".to_string(),
                target_id: "brief".to_string(),
                action: "replace".to_string(),
                summary: "Update brief".to_string(),
                diff_preview: "- Old brief\n+ Updated brief v2".to_string(),
                proposed_content: "Updated brief v2".to_string(),
                origin: "template_upgrade".to_string(),
                reason: Some("v2 upgrade".to_string()),
            },
        )
        .unwrap();
        assert_eq!(first.id, dup.id);
        assert_eq!(first.created_at_unix_ms, dup.created_at_unix_ms);

        // Approve brief
        let approved_brief = approve_pending_write_at(&root, &aid, &first.id).unwrap();
        assert_eq!(approved_brief.status, "approved");
        {
            let list = agents().lock().unwrap();
            let ag = list.iter().find(|a| a.id == aid).unwrap();
            assert_eq!(ag.brief, "Updated brief v2");
            assert_eq!(ag.purpose, "Updated brief v2");
        }
        assert_eq!(
            get_mind_baseline_hash_at(&root, &aid, "brief").unwrap().as_deref(),
            Some(sha256_hex(b"Updated brief v2").as_str())
        );

        // 2. Soul
        let soul_content = "# Soul & Operating Posture\n\nBe concise.\n";
        let w_soul = stage_pending_write_at(
            &root,
            &aid,
            NewPendingMindWrite {
                target_kind: "soul".to_string(),
                target_id: "SOUL.md".to_string(),
                action: "replace".to_string(),
                summary: "Update SOUL.md".to_string(),
                diff_preview: "+ Be concise.".to_string(),
                proposed_content: soul_content.to_string(),
                origin: "template_upgrade".to_string(),
                reason: None,
            },
        )
        .unwrap();
        approve_pending_write_at(&root, &aid, &w_soul.id).unwrap();
        let loaded_soul = load_agent_soul_at(&root, &aid).unwrap();
        assert_eq!(loaded_soul["soul"].as_str(), Some(soul_content));
        assert_eq!(
            get_mind_baseline_hash_at(&root, &aid, "SOUL.md").unwrap().as_deref(),
            Some(sha256_hex(soul_content.as_bytes()).as_str())
        );

        // 3. Routine (matched by templateRoutineId)
        let routine_patch = json!({
            "prompt": "New repo-agnostic prompt",
            "missedRunPolicy": "skip",
            "routineMode": "script_only",
            "scriptCommand": "echo ok",
            "scriptEscalateOnNonzero": true,
            "scriptEscalateOnPattern": "FAIL",
            "templateRoutineVersion": 2
        });
        let w_routine = stage_pending_write_at(
            &root,
            &aid,
            NewPendingMindWrite {
                target_kind: "routine".to_string(),
                target_id: "daily-sweep".to_string(),
                action: "patch".to_string(),
                summary: "Upgrade daily-sweep routine".to_string(),
                diff_preview: "+ New repo-agnostic prompt".to_string(),
                proposed_content: routine_patch.to_string(),
                origin: "template_upgrade".to_string(),
                reason: None,
            },
        )
        .unwrap();
        approve_pending_write_at(&root, &aid, &w_routine.id).unwrap();
        {
            let rlist = routines().lock().unwrap();
            let rec = rlist.iter().find(|r| r["id"] == rid).unwrap();
            assert_eq!(rec["prompt"], json!("New repo-agnostic prompt"));
            assert_eq!(rec["missedRunPolicy"], json!("skip"));
            assert_eq!(rec["routineMode"], json!("script_only"));
            assert_eq!(rec["scriptCommand"], json!("echo ok"));
            assert_eq!(rec["escalatePattern"], json!("FAIL"));
            assert_eq!(rec["escalateOnExitCode"], json!(1));
            assert_eq!(rec["templateRoutineVersion"], json!(2));
        }

        // 4. Config
        let cfg_patch = json!({
            "toolPolicies": { "memory": "allow", "routine": "allow" },
            "memoryWriteApproval": true
        });
        let w_config = stage_pending_write_at(
            &root,
            &aid,
            NewPendingMindWrite {
                target_kind: "config".to_string(),
                target_id: "config".to_string(),
                action: "patch".to_string(),
                summary: "Add memory and routine policies".to_string(),
                diff_preview: "+ memory: allow".to_string(),
                proposed_content: cfg_patch.to_string(),
                origin: "template_upgrade".to_string(),
                reason: None,
            },
        )
        .unwrap();
        approve_pending_write_at(&root, &aid, &w_config.id).unwrap();
        let cfg = crate::agents::load_agent_autonomy_config(&aid);
        assert_eq!(cfg.tool_policies.get("memory").map(String::as_str), Some("allow"));
        assert_eq!(cfg.tool_policies.get("routine").map(String::as_str), Some("allow"));
        assert_eq!(cfg.memory_write_approval, Some(true));

        routines().lock().unwrap().retain(|r| r["id"] != rid);
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = fs::remove_dir_all(&root);
    }
}
