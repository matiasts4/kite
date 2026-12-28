use crate::agent_mind::home::{
    get_mind_baseline_hash_at, set_mind_baseline_hash_at, soul_path, write_agent_soul_at,
};
use crate::agent_mind::knowledge::{
    load_knowledge_index_at, reindex_knowledge_packs_at, save_knowledge_index_at,
};
use crate::agent_mind::learning::{purge_legacy_odd_learnings_at, WORKSPACE_LEARNING_DIR};
use crate::agent_mind::memory::sync_agent_instructions;
use crate::agent_mind::pending_writes::{
    list_pending_writes_at, stage_pending_write_at, NewPendingMindWrite, PendingMindWrite,
};
use crate::agent_mind::skills::{
    install_managed_skill_at, read_skill_source, read_skills, read_skills_meta,
    resolve_skill_file, skills_meta_path,
};
use crate::agent_mind::utils::{is_uuid, sha256_hex};
use crate::agent_templates::{
    find_agent_template, find_bundled_skill, find_charter_autonomy_contradictions,
    rewrite_charter_for_full_access, AgentTemplateSpec, SuggestedRoutineSpec, AGENT_TEMPLATES,
};
use crate::agents::{
    find_matching_workspace_id_for_place, load_agent_autonomy_config, normalize_comparable_path,
    path_within_or_equal, plain_display_path, resolve_agent_authorized_roots,
    resolve_agent_default_workspace_id, save_agent_autonomy_config,
    sync_autonomy_knowledge_packs_to_mind, AgentAutonomyConfig, KnowledgePackConfig,
};
use crate::persist::{
    app_state_get, app_state_set, get_agent_provenance, set_agent_provenance, AgentProfile,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// Monotonic contract version for agent reconciliation & compiled prompt contracts.
///
/// v16–v19: Modularity ratchet (`<= 1,000` lines), `workspace-hygiene` skill, GitHub event
/// routine hygiene, and mission-based `title`/`titles` subagent naming.
/// v20: Runtime reliability contract, Re-Add Guard, `setup-notes.json`, and GitHub event suggestions.
/// v21: `WorkspaceBackend`, `kite_swarm` Peer Awareness, and `workspace-hygiene` v3.
/// v22: Native semantic graph `kite_ctx` actions (`capsule`, `explore`, `impact`, `affected`),
/// `kite_batch_search` `graph`/`explore` modes, routing rule update, and `codegraph-impact-map` v3.
/// v23: KiteSpace warm-pool auto-recycling, default-cleanup `kite_swarm merge`, auto `sync_peer`
/// & post-breakpoint peer-radar wakeup injection, and `workspace-hygiene` v4.
pub const AGENT_CONTRACT_VERSION: u32 = 23;
pub const APP_STATE_RECONCILED_CONTRACT_KEY: &str = "last_reconciled_contract_version";
pub const APP_STATE_RECONCILED_APP_VERSION_KEY: &str = "last_reconciled_app_version";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileOptions {
    #[serde(default = "default_true")]
    pub dry_run: bool,
    #[serde(default)]
    pub agent_id: Option<String>,
    #[serde(default)]
    pub cleanup_orphans: bool,
    #[serde(default = "default_true")]
    pub fix_doctor_issues: bool,
    #[serde(default = "default_true")]
    pub create_backup: bool,
}

fn default_true() -> bool {
    true
}

impl Default for ReconcileOptions {
    fn default() -> Self {
        Self {
            dry_run: true,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DoctorFinding {
    pub severity: String,
    pub code: String,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub message: String,
    pub auto_fixable: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileActionItem {
    pub agent_id: String,
    pub agent_name: String,
    pub lane: String,
    pub target_kind: String,
    pub target_id: String,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileReport {
    pub contract_version: u32,
    pub app_version: String,
    pub dry_run: bool,
    pub backup_path: Option<String>,
    pub agents_checked: usize,
    pub auto_applied_count: usize,
    pub staged_count: usize,
    pub odd_entries_purged: usize,
    pub orphans_found: usize,
    pub orphans_cleaned: usize,
    pub actions: Vec<ReconcileActionItem>,
    pub doctor_findings: Vec<DoctorFinding>,
}

/// Converts days since 1970-01-01 to `(year, month 1..=12, day 1..=31)`.
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m, d)
}

fn current_utc_date_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let days = secs.div_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

fn copy_dir_recursive(src: &Path, dst: &Path) -> io::Result<()> {
    let meta = match fs::symlink_metadata(src) {
        Ok(m) => m,
        Err(err) if err.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(dst)?;
    for entry in fs::read_dir(src)? {
        let entry = entry?;
        let src_path = entry.path();
        let Ok(entry_meta) = fs::symlink_metadata(&src_path) else {
            continue;
        };
        if entry_meta.file_type().is_symlink() {
            continue;
        }
        let Some(name) = src_path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if name.ends_with(".tmp") || name.contains(".tmp.") {
            continue;
        }
        let dst_path = dst.join(name);
        if entry_meta.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if entry_meta.is_file() {
            let _ = fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

const MAX_PRE_RECONCILE_BACKUPS: usize = 2;
const LIGHTWEIGHT_BACKUP_SQLITE_THRESHOLD_BYTES: u64 = 16 * 1024 * 1024;

pub(crate) fn prune_old_pre_reconcile_backups(backups_root: &Path, keep: usize) -> usize {
    let Ok(entries) = fs::read_dir(backups_root) else {
        return 0;
    };
    let mut dirs: Vec<(std::time::SystemTime, String, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_dir() {
                return None;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if !name.starts_with("pre-reconcile-") {
                return None;
            }
            let modified = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::UNIX_EPOCH);
            Some((modified, name, path))
        })
        .collect();
    if dirs.len() <= keep {
        return 0;
    }
    dirs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.cmp(&a.1)));
    let mut removed = 0usize;
    for (_, _, old_path) in dirs.into_iter().skip(keep) {
        if fs::remove_dir_all(&old_path).is_ok() {
            removed += 1;
        }
    }
    removed
}

fn write_lightweight_agent_sqlite_backup(src_db: &Path, dst_db: &Path) -> Result<(), String> {
    let dst_conn = rusqlite::Connection::open(dst_db)
        .map_err(|e| format!("Failed to open lightweight backup sqlite: {e}"))?;
    let src_escaped = src_db.to_string_lossy().replace('\'', "''");
    dst_conn
        .execute_batch(&format!("ATTACH DATABASE '{src_escaped}' AS src_db;"))
        .map_err(|e| format!("Failed to attach source sqlite for lightweight backup: {e}"))?;
    for table in ["agents", "agent_autonomy_config", "routines", "app_state"] {
        let exists: bool = dst_conn
            .query_row(
                "SELECT 1 FROM src_db.sqlite_master WHERE type = 'table' AND name = ?1 LIMIT 1",
                rusqlite::params![table],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if exists {
            let sql = format!("CREATE TABLE main.{table} AS SELECT * FROM src_db.{table};");
            let _ = dst_conn.execute_batch(&sql);
        }
    }
    let _ = dst_conn.execute_batch("DETACH DATABASE src_db;");
    Ok(())
}

fn ensure_pre_reconcile_backup(
    app_data_dir: &Path,
    mind_root: &Path,
    opts: &ReconcileOptions,
    backup_path_slot: &mut Option<String>,
) -> Result<(), String> {
    if opts.dry_run || !opts.create_backup {
        return Ok(());
    }
    if backup_path_slot.is_some() {
        return Ok(());
    }
    let backups_root = app_data_dir.join("backups");
    let date = current_utc_date_ymd();
    let backup_dir = backups_root.join(format!("pre-reconcile-c{AGENT_CONTRACT_VERSION}-{date}"));
    if !backup_dir.exists() {
        fs::create_dir_all(&backup_dir)
            .map_err(|e| format!("Failed to create pre-reconcile backup directory: {e}"))?;

        let sqlite_src = app_data_dir.join("kite.sqlite");
        if sqlite_src.is_file() {
            let db_len = fs::metadata(&sqlite_src).map(|m| m.len()).unwrap_or(0);
            if db_len > LIGHTWEIGHT_BACKUP_SQLITE_THRESHOLD_BYTES {
                write_lightweight_agent_sqlite_backup(&sqlite_src, &backup_dir.join("kite.sqlite"))?;
            } else {
                fs::copy(&sqlite_src, backup_dir.join("kite.sqlite"))
                    .map_err(|e| format!("Failed to copy kite.sqlite into backup: {e}"))?;
                for sidecar in ["kite.sqlite-wal", "kite.sqlite-shm"] {
                    let src = app_data_dir.join(sidecar);
                    if src.is_file() {
                        let _ = fs::copy(&src, backup_dir.join(sidecar));
                    }
                }
            }
        }
        if mind_root.is_dir() {
            copy_dir_recursive(mind_root, &backup_dir.join("agents"))
                .map_err(|e| format!("Failed to backup agent mind directories: {e}"))?;
        }
    }
    let _ = prune_old_pre_reconcile_backups(&backups_root, MAX_PRE_RECONCILE_BACKUPS);
    *backup_path_slot = Some(plain_display_path(&backup_dir));
    Ok(())
}

fn infer_template_for_agent(agent: &AgentProfile) -> Option<&'static AgentTemplateSpec> {
    AGENT_TEMPLATES
        .iter()
        .find(|tpl| tpl.id == agent.id || tpl.name.eq_ignore_ascii_case(agent.name.trim()))
}

fn strip_trailing_autonomy_section(raw: &str) -> &str {
    let trimmed = raw.trim();
    if let Some(pos) = trimmed.find("\n## Autonomy") {
        trimmed[..pos].trim()
    } else if trimmed.starts_with("## Autonomy") {
        ""
    } else {
        trimmed
    }
}

fn routine_spec_to_cadence(r: &SuggestedRoutineSpec) -> Value {
    match r.trigger_type {
        "event" => json!({
            "kind": "event",
            "eventKind": r.event_kind.unwrap_or("on_git_commit"),
            "debounceSecs": 30
        }),
        "cron" => json!({
            "kind": "cron",
            "expr": r.cron_expr.unwrap_or("0 9 * * 1-5")
        }),
        "on_session_open" => json!({
            "kind": "on_session_open"
        }),
        _ => json!({
            "kind": "interval",
            "seconds": r.interval_seconds.unwrap_or(3600).max(900)
        }),
    }
}

fn cadence_matches_spec(existing: &Value, spec: &SuggestedRoutineSpec) -> bool {
    let expected = routine_spec_to_cadence(spec);
    let existing_kind = existing
        .get("kind")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let expected_kind = expected
        .get("kind")
        .and_then(Value::as_str)
        .unwrap_or("");
    if existing_kind != expected_kind {
        return false;
    }
    match expected_kind {
        "interval" => {
            let ex_secs = existing
                .get("seconds")
                .and_then(|v| v.as_u64().or_else(|| v.as_f64().map(|f| f.round() as u64)));
            let exp_secs = expected.get("seconds").and_then(Value::as_u64);
            ex_secs == exp_secs
        }
        "cron" => {
            existing.get("expr").and_then(Value::as_str).map(str::trim)
                == expected.get("expr").and_then(Value::as_str)
        }
        "event" => {
            existing
                .get("eventKind")
                .and_then(Value::as_str)
                .map(str::trim)
                == expected.get("eventKind").and_then(Value::as_str)
        }
        "on_session_open" => true,
        _ => true,
    }
}

fn read_raw_skills_meta_json(agent_dir: &Path) -> Value {
    let path = skills_meta_path(agent_dir);
    fs::read_to_string(path)
        .ok()
        .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
        .unwrap_or(Value::Null)
}

fn is_skill_archived_on_disk(agent_dir: &Path, skill_id: &str, archived_meta: bool) -> bool {
    if archived_meta {
        return true;
    }
    agent_dir
        .join("skills")
        .join(".archive")
        .join(format!("{skill_id}.md"))
        .is_file()
}

fn has_identical_pending_write(
    existing_pending: &[PendingMindWrite],
    candidate: &NewPendingMindWrite,
) -> bool {
    existing_pending.iter().any(|item| {
        item.status == "pending"
            && item.target_kind == candidate.target_kind
            && item.target_id == candidate.target_id
            && item.proposed_content == candidate.proposed_content
    })
}

#[allow(clippy::too_many_arguments)]
fn record_or_stage_pending_write(
    app_data_dir: &Path,
    mind_root: &Path,
    opts: &ReconcileOptions,
    agent: &AgentProfile,
    existing_pending: &mut Vec<PendingMindWrite>,
    input: NewPendingMindWrite,
    action_summary: String,
    report: &mut ReconcileReport,
) -> Result<(), String> {
    report.actions.push(ReconcileActionItem {
        agent_id: agent.id.clone(),
        agent_name: agent.name.clone(),
        lane: "staged".to_string(),
        target_kind: input.target_kind.clone(),
        target_id: input.target_id.clone(),
        summary: action_summary,
    });
    report.staged_count += 1;

    if opts.dry_run || !is_uuid(&agent.id) {
        return Ok(());
    }

    if has_identical_pending_write(existing_pending, &input) {
        return Ok(());
    }

    ensure_pre_reconcile_backup(app_data_dir, mind_root, opts, &mut report.backup_path)?;
    let staged = stage_pending_write_at(mind_root, &agent.id, input)
        .map_err(|e| format!("Failed to stage pending write for '{}': {}", agent.id, e.message))?;
    if !existing_pending.iter().any(|p| p.id == staged.id) {
        existing_pending.insert(0, staged);
    }
    Ok(())
}

fn resolve_agent_workspace_roots_excluding_home(
    agent_id: &str,
    mind_root: &Path,
) -> Vec<(PathBuf, String)> {
    let mut excluded = HashSet::new();
    excluded.insert(normalize_comparable_path(
        &mind_root.join(agent_id).to_string_lossy(),
    ));
    excluded.insert(normalize_comparable_path(
        &crate::agent_mind::get_agent_home_dir(agent_id).to_string_lossy(),
    ));

    let raw_roots = resolve_agent_authorized_roots(Some(agent_id), None);
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for root in raw_roots {
        let norm = normalize_comparable_path(&root.to_string_lossy());
        if norm.is_empty() || excluded.contains(&norm) {
            continue;
        }
        if seen.insert(norm.clone()) {
            out.push((root, norm));
        }
    }
    out
}

fn check_brief_policy_contradictions(
    brief: &str,
    tool_policies: &BTreeMap<String, String>,
    tpl_opt: Option<&AgentTemplateSpec>,
    effective_mode: &str,
) -> Option<(Vec<&'static str>, BTreeMap<String, String>)> {
    let mut forbids_shell = false;
    let mut restricts_fs_write = false;
    let mut explicit_fs_deny = false;

    for raw_line in brief.lines() {
        let lower = raw_line.to_ascii_lowercase();
        let is_legacy_approval_clause = lower.contains("without explicit builder approval")
            || lower.contains("without builder approval")
            || lower.contains("without explicit user approval");
        if effective_mode == "fullAccess" && is_legacy_approval_clause {
            continue;
        }
        if lower.contains("shell: deny")
            || (lower.contains("never execute shell") && !is_legacy_approval_clause)
        {
            forbids_shell = true;
        }
        if lower.contains("filesystem_write: deny") {
            restricts_fs_write = true;
            explicit_fs_deny = true;
        } else if lower.contains("never mutate repository files")
            || lower.contains("never modify source files")
        {
            restricts_fs_write = true;
        } else if effective_mode != "fullAccess"
            && (lower.contains("filesystem_write: ask")
                || lower.contains("mutate repository files"))
        {
            restricts_fs_write = true;
        }
    }

    let mut contradicted = Vec::new();
    let mut proposed = tool_policies.clone();

    if forbids_shell && tool_policies.get("shell").map(String::as_str) == Some("allow") {
        contradicted.push("shell");
        proposed.insert("shell".to_string(), "deny".to_string());
    }

    if restricts_fs_write
        && tool_policies.get("filesystem_write").map(String::as_str) == Some("allow")
    {
        contradicted.push("filesystem_write");
        let target_policy = if explicit_fs_deny
            || effective_mode == "fullAccess"
            || tpl_opt.is_some_and(|tpl| {
                tpl.tool_policies
                    .iter()
                    .any(|(fam, val)| *fam == "filesystem_write" && *val == "deny")
            }) {
            "deny"
        } else {
            "ask"
        };
        proposed.insert("filesystem_write".to_string(), target_policy.to_string());
    }

    if contradicted.is_empty() {
        None
    } else {
        Some((contradicted, proposed))
    }
}

struct CharterAutonomyInspection {
    ask_families: Vec<String>,
    purpose_contradictions: Vec<String>,
    brief_contradictions: Vec<String>,
    soul_contradictions: Vec<String>,
    current_soul: Option<String>,
}

impl CharterAutonomyInspection {
    fn has_any(&self) -> bool {
        !self.ask_families.is_empty()
            || !self.purpose_contradictions.is_empty()
            || !self.brief_contradictions.is_empty()
            || !self.soul_contradictions.is_empty()
    }

    fn summary_message(&self, agent_name: &str) -> String {
        let mut parts = Vec::new();
        if !self.ask_families.is_empty() {
            parts.push(format!(
                "toolPolicies keep `ask` on [{}]",
                self.ask_families.join(", ")
            ));
        }
        let charter_hits = self.purpose_contradictions.len() + self.brief_contradictions.len();
        if charter_hits > 0 {
            parts.push(format!(
                "charter/purpose has {charter_hits} contradictory restriction(s)"
            ));
        }
        if !self.soul_contradictions.is_empty() {
            parts.push(format!(
                "SOUL.md has {} contradictory clause(s)",
                self.soul_contradictions.len()
            ));
        }
        format!(
            "Agent `{agent_name}` resolves to effective `fullAccess`, but {}.",
            parts.join(" and ")
        )
    }
}

fn inspect_charter_autonomy_contradictions(
    agent: &AgentProfile,
    cfg: &AgentAutonomyConfig,
    mind_root: &Path,
    agent_is_uuid: bool,
) -> CharterAutonomyInspection {
    let ask_families: Vec<String> = cfg
        .tool_policies
        .iter()
        .filter_map(|(fam, val)| {
            val.trim()
                .eq_ignore_ascii_case("ask")
                .then(|| fam.clone())
        })
        .collect();
    let purpose_contradictions = find_charter_autonomy_contradictions(&agent.purpose);
    let brief_contradictions = find_charter_autonomy_contradictions(&agent.brief);
    let current_soul = if agent_is_uuid {
        fs::read_to_string(soul_path(mind_root, &agent.id)).ok()
    } else {
        None
    };
    let soul_contradictions = current_soul
        .as_deref()
        .map(find_charter_autonomy_contradictions)
        .unwrap_or_default();

    CharterAutonomyInspection {
        ask_families,
        purpose_contradictions,
        brief_contradictions,
        soul_contradictions,
        current_soul,
    }
}

fn is_archived_merged_agent_dir(dir: &Path) -> bool {
    dir.join(".archived.json").is_file()
}

fn normalize_routine_match_title(raw: &str) -> String {
    raw.replace(['\u{2014}', '\u{2013}'], "-")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_ascii_lowercase()
}

fn is_overlapping_legacy_routine(r: &Value) -> bool {
    let tpl_rid = r
        .get("templateRoutineId")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    if matches!(
        tpl_rid.to_ascii_lowercase().as_str(),
        "product-owner-session-pulse" | "product-owner-roadmap-sync" | "argos-daily-pulse"
    ) {
        return true;
    }
    let name = r.get("name").and_then(Value::as_str).unwrap_or("");
    matches!(
        normalize_routine_match_title(name).as_str(),
        "discovery spec & gap pulse"
            | "campaign charter & slice scout"
            | "session open roadmap & focus pulse"
            | "roadmap, spec & task concordance sync"
            | "ship guard - proactive look-around"
            | "argos coordination pulse"
    )
}

fn merge_unique_lines_into_file(
    dst_path: &Path,
    src_path: &Path,
    section_heading: &str,
) -> Result<bool, String> {
    let Ok(src_raw) = fs::read_to_string(src_path) else {
        return Ok(false);
    };
    if src_raw.trim().is_empty() {
        return Ok(false);
    }
    let dst_raw = fs::read_to_string(dst_path).unwrap_or_default();
    if dst_raw.trim().is_empty() {
        if let Some(parent) = dst_path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("Failed creating agent dir: {e}"))?;
        }
        fs::write(dst_path, &src_raw)
            .map_err(|e| format!("Failed writing {}: {e}", dst_path.display()))?;
        return Ok(true);
    }

    let mut existing: HashSet<String> = dst_raw
        .lines()
        .map(|l| l.trim().to_ascii_lowercase())
        .filter(|l| !l.is_empty())
        .collect();
    let mut additions: Vec<String> = Vec::new();
    for line in src_raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let key = trimmed.to_ascii_lowercase();
        if existing.insert(key) {
            additions.push(trimmed.to_string());
        }
    }
    if additions.is_empty() {
        return Ok(false);
    }

    let mut next = dst_raw.trim_end().to_string();
    next.push_str("\n\n");
    next.push_str(section_heading);
    next.push('\n');
    next.push_str(&additions.join("\n"));
    next.push('\n');
    fs::write(dst_path, next)
        .map_err(|e| format!("Failed updating {}: {e}", dst_path.display()))?;
    Ok(true)
}

fn merge_agent_mind_into_primary(
    mind_root: &Path,
    primary_id: &str,
    secondary_id: &str,
    secondary_name: &str,
) -> Result<(), String> {
    let primary_dir = mind_root.join(primary_id);
    let secondary_dir = mind_root.join(secondary_id);
    fs::create_dir_all(&primary_dir)
        .map_err(|e| format!("Failed creating Spec Keeper directory: {e}"))?;

    let mem_heading = format!("## Merged Memory from {secondary_name}");
    let mem_md_changed = merge_unique_lines_into_file(
        &primary_dir.join("MEMORY.md"),
        &secondary_dir.join("MEMORY.md"),
        &mem_heading,
    )?;
    let mem_txt_changed = merge_unique_lines_into_file(
        &primary_dir.join("memory.txt"),
        &secondary_dir.join("memory.txt"),
        &mem_heading,
    )?;
    if mem_md_changed || mem_txt_changed {
        let _ = crate::agent_mind::home::sync_memory_files_at(mind_root, primary_id);
    }

    let soul_heading = format!("## Merged Notes from {secondary_name}");
    let _ = merge_unique_lines_into_file(
        &primary_dir.join("SOUL.md"),
        &secondary_dir.join("SOUL.md"),
        &soul_heading,
    )?;

    if secondary_dir.is_dir() {
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);
        let marker = json!({
            "mergedInto": primary_id,
            "archivedAtUnixMs": now_ms,
        });
        let _ = fs::write(
            secondary_dir.join(".archived.json"),
            serde_json::to_string_pretty(&marker).unwrap_or_else(|_| "{}".to_string()),
        );
    }
    Ok(())
}

fn agent_matches_legacy_role(agent: &AgentProfile, role_id: &str, legacy_names: &[&str]) -> bool {
    let prov = get_agent_provenance(&agent.id);
    if prov
        .template_id
        .as_deref()
        .is_some_and(|id| id.eq_ignore_ascii_case(role_id))
    {
        return true;
    }
    if prov.template_id.is_none() {
        return legacy_names
            .iter()
            .any(|n| agent.name.trim().eq_ignore_ascii_case(n));
    }
    false
}

fn reconcile_s6_team_and_routines_at(
    app_data_dir: &Path,
    mind_root: &Path,
    opts: &ReconcileOptions,
    target_agent_id: Option<&str>,
    report: &mut ReconcileReport,
) -> Result<(), String> {
    let snapshot: Vec<AgentProfile> = {
        let guard = crate::persist::agents()
            .lock()
            .map_err(|e| format!("Failed to lock agents store: {e}"))?;
        guard.clone()
    };

    // 1) Migrate ship-guard -> git-steward (preserving memory, SOUL, and threads)
    for agent in &snapshot {
        if target_agent_id.is_some_and(|tid| tid != agent.id) {
            continue;
        }
        if !agent_matches_legacy_role(agent, "ship-guard", &["Ship Guard"]) {
            continue;
        }
        let rename_to_steward = agent.name.trim().eq_ignore_ascii_case("Ship Guard");
        report.actions.push(ReconcileActionItem {
            agent_id: agent.id.clone(),
            agent_name: agent.name.clone(),
            lane: "auto_applied".to_string(),
            target_kind: "config".to_string(),
            target_id: "templateMigration".to_string(),
            summary: "Migrated Ship Guard -> Git Steward (memory, SOUL, and threads preserved)"
                .to_string(),
        });
        report.auto_applied_count += 1;
        if !opts.dry_run {
            ensure_pre_reconcile_backup(app_data_dir, mind_root, opts, &mut report.backup_path)?;
            let mut prov = get_agent_provenance(&agent.id);
            prov.template_id = Some("git-steward".to_string());
            if let Some(tpl) = find_agent_template("git-steward") {
                prov.template_version = Some(tpl.version);
            }
            set_agent_provenance(&agent.id, &prov)?;
            if rename_to_steward {
                {
                    let mut list = crate::persist::agents()
                        .lock()
                        .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                    if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                        rec.name = "Git Steward".to_string();
                    }
                }
                crate::persist::persist();
            }
        }
    }

    // 2) Merge odd-architect + discovery-architect -> spec-keeper
    let spec_candidates: Vec<AgentProfile> = snapshot
        .iter()
        .filter(|a| {
            agent_matches_legacy_role(a, "spec-keeper", &["Spec Keeper"])
                || agent_matches_legacy_role(a, "discovery-architect", &["Discovery Architect"])
                || agent_matches_legacy_role(a, "odd-architect", &["ODD Architect"])
        })
        .cloned()
        .collect();

    if spec_candidates.len() == 1 {
        let single = &spec_candidates[0];
        if target_agent_id.is_none_or(|tid| tid == single.id) {
            let prov = get_agent_provenance(&single.id);
            if prov.template_id.as_deref() != Some("spec-keeper") {
                let rename_to_keeper = single.name.trim().eq_ignore_ascii_case("Discovery Architect")
                    || single.name.trim().eq_ignore_ascii_case("ODD Architect");
                report.actions.push(ReconcileActionItem {
                    agent_id: single.id.clone(),
                    agent_name: single.name.clone(),
                    lane: "auto_applied".to_string(),
                    target_kind: "config".to_string(),
                    target_id: "templateMigration".to_string(),
                    summary: format!(
                        "Migrated `{}` -> Spec Keeper (memory, SOUL, and threads preserved)",
                        single.name
                    ),
                });
                report.auto_applied_count += 1;
                if !opts.dry_run {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        opts,
                        &mut report.backup_path,
                    )?;
                    let mut next_prov = prov;
                    next_prov.template_id = Some("spec-keeper".to_string());
                    if let Some(tpl) = find_agent_template("spec-keeper") {
                        next_prov.template_version = Some(tpl.version);
                    }
                    set_agent_provenance(&single.id, &next_prov)?;
                    if rename_to_keeper {
                        {
                            let mut list = crate::persist::agents()
                                .lock()
                                .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                            if let Some(rec) = list.iter_mut().find(|a| a.id == single.id) {
                                rec.name = "Spec Keeper".to_string();
                            }
                        }
                        crate::persist::persist();
                    }
                }
            }
        }
    } else if spec_candidates.len() > 1 && target_agent_id.is_none() {
        let primary = spec_candidates
            .iter()
            .find(|a| agent_matches_legacy_role(a, "spec-keeper", &["Spec Keeper"]))
            .or_else(|| {
                spec_candidates.iter().find(|a| {
                    agent_matches_legacy_role(a, "discovery-architect", &["Discovery Architect"])
                })
            })
            .unwrap_or(&spec_candidates[0])
            .clone();

        let primary_prov = get_agent_provenance(&primary.id);
        let rename_primary = primary.name.trim().eq_ignore_ascii_case("Discovery Architect")
            || primary.name.trim().eq_ignore_ascii_case("ODD Architect");
        if primary_prov.template_id.as_deref() != Some("spec-keeper") || rename_primary {
            report.actions.push(ReconcileActionItem {
                agent_id: primary.id.clone(),
                agent_name: primary.name.clone(),
                lane: "auto_applied".to_string(),
                target_kind: "config".to_string(),
                target_id: "templateMigration".to_string(),
                summary: "Consolidated primary architect profile -> Spec Keeper".to_string(),
            });
            report.auto_applied_count += 1;
            if !opts.dry_run {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    opts,
                    &mut report.backup_path,
                )?;
                let mut next_prov = primary_prov;
                next_prov.template_id = Some("spec-keeper".to_string());
                if let Some(tpl) = find_agent_template("spec-keeper") {
                    next_prov.template_version = Some(tpl.version);
                }
                set_agent_provenance(&primary.id, &next_prov)?;
                if rename_primary {
                    let mut list = crate::persist::agents()
                        .lock()
                        .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                    if let Some(rec) = list.iter_mut().find(|a| a.id == primary.id) {
                        rec.name = "Spec Keeper".to_string();
                    }
                }
            }
        }

        for secondary in &spec_candidates {
            if secondary.id == primary.id {
                continue;
            }
            report.actions.push(ReconcileActionItem {
                agent_id: secondary.id.clone(),
                agent_name: secondary.name.clone(),
                lane: "auto_applied".to_string(),
                target_kind: "config".to_string(),
                target_id: "templateMerge".to_string(),
                summary: format!(
                    "Merged `{}` into Spec Keeper (memory, SOUL, and threads preserved; duplicate archived)",
                    secondary.name
                ),
            });
            report.auto_applied_count += 1;
            if !opts.dry_run {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    opts,
                    &mut report.backup_path,
                )?;
                merge_agent_mind_into_primary(
                    mind_root,
                    &primary.id,
                    &secondary.id,
                    &secondary.name,
                )?;
                {
                    let mut tlist = crate::persist::threads()
                        .lock()
                        .map_err(|e| format!("Failed to lock threads store: {e}"))?;
                    for thread in tlist.iter_mut() {
                        let Some(obj) = thread.as_object_mut() else {
                            continue;
                        };
                        if obj.get("profileId").and_then(Value::as_str) == Some(secondary.id.as_str())
                        {
                            obj.insert("profileId".to_string(), json!(primary.id));
                        }
                        if obj.get("agentId").and_then(Value::as_str) == Some(secondary.id.as_str())
                        {
                            obj.insert("agentId".to_string(), json!(primary.id));
                        }
                    }
                }
                {
                    let mut rlist = crate::persist::routines()
                        .lock()
                        .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                    for r in rlist.iter_mut() {
                        let Some(obj) = r.as_object_mut() else {
                            continue;
                        };
                        if obj.get("agentId").and_then(Value::as_str) == Some(secondary.id.as_str())
                        {
                            obj.insert("agentId".to_string(), json!(primary.id));
                            if is_overlapping_legacy_routine(&Value::Object(obj.clone())) {
                                obj.insert("enabled".to_string(), json!(false));
                                obj.insert("nextRunAtUnixMs".to_string(), Value::Null);
                                obj.insert(
                                    "disabledReason".to_string(),
                                    json!("consolidated_into_argos_s6"),
                                );
                            }
                        }
                    }
                }
                {
                    let mut alist = crate::persist::agents()
                        .lock()
                        .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                    alist.retain(|a| a.id != secondary.id);
                }
                crate::persist::persist();
            }
        }
    }

    // 3) Convert Product Owner -> reactive specialist (on_demand)
    for agent in &snapshot {
        if target_agent_id.is_some_and(|tid| tid != agent.id) {
            continue;
        }
        if !agent_matches_legacy_role(agent, "product-owner", &["Product Owner"]) {
            continue;
        }
        if agent.effective_proactive_posture() != "on_demand" {
            report.actions.push(ReconcileActionItem {
                agent_id: agent.id.clone(),
                agent_name: agent.name.clone(),
                lane: "auto_applied".to_string(),
                target_kind: "config".to_string(),
                target_id: "proactivePosture".to_string(),
                summary: "Converted Product Owner to reactive specialist (on_demand)".to_string(),
            });
            report.auto_applied_count += 1;
            if !opts.dry_run {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    opts,
                    &mut report.backup_path,
                )?;
                {
                    let mut list = crate::persist::agents()
                        .lock()
                        .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                    if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                        rec.proactive_posture = Some("on_demand".to_string());
                    }
                }
                crate::persist::persist();
            }
        }
    }

    // 4) Disable (DO NOT DELETE) overlapping legacy routines
    let routines_to_disable: Vec<(String, String, String)> = {
        let guard = crate::persist::routines()
            .lock()
            .map_err(|e| format!("Failed to lock routines store: {e}"))?;
        guard
            .iter()
            .filter_map(|r| {
                let aid = r.get("agentId").and_then(Value::as_str).unwrap_or("");
                if target_agent_id.is_some_and(|tid| tid != aid) {
                    return None;
                }
                if r.get("enabled").and_then(Value::as_bool) == Some(false) {
                    return None;
                }
                if !is_overlapping_legacy_routine(r) {
                    return None;
                }
                let rid = r.get("id").and_then(Value::as_str)?.to_string();
                let rname = r
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Legacy Routine")
                    .to_string();
                Some((rid, rname, aid.to_string()))
            })
            .collect()
    };
    if !routines_to_disable.is_empty() {
        for (rid, rname, aid) in &routines_to_disable {
            report.actions.push(ReconcileActionItem {
                agent_id: aid.clone(),
                agent_name: rname.clone(),
                lane: "auto_applied".to_string(),
                target_kind: "routine".to_string(),
                target_id: rid.clone(),
                summary: format!(
                    "Disabled overlapping legacy routine `{rname}` (preserved for manual re-enable)"
                ),
            });
            report.auto_applied_count += 1;
        }
        if !opts.dry_run {
            ensure_pre_reconcile_backup(app_data_dir, mind_root, opts, &mut report.backup_path)?;
            {
                let mut guard = crate::persist::routines()
                    .lock()
                    .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                for (rid, _, _) in &routines_to_disable {
                    if let Some(obj) = guard
                        .iter_mut()
                        .find(|r| r.get("id").and_then(Value::as_str) == Some(rid.as_str()))
                        .and_then(Value::as_object_mut)
                    {
                        obj.insert("enabled".to_string(), json!(false));
                        obj.insert("nextRunAtUnixMs".to_string(), Value::Null);
                        obj.insert(
                            "disabledReason".to_string(),
                            json!("consolidated_into_argos_s6"),
                        );
                    }
                }
            }
            crate::persist::persist();
        }
    }

    // 5) Seed Argos consolidated routines (heartbeat + morning/evening briefs) if absent
    if target_agent_id.is_none_or(|tid| tid == crate::agents::ARGOS_PRIMARY_AGENT_ID) {
        if let Some(argos_tpl) = find_agent_template("argos") {
            let argos_agent = {
                let guard = crate::persist::agents()
                    .lock()
                    .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                guard
                    .iter()
                    .find(|a| a.id == crate::agents::ARGOS_PRIMARY_AGENT_ID)
                    .cloned()
            };
            if let Some(argos_profile) = argos_agent {
                let existing_argos_routines: Vec<Value> = {
                    let guard = crate::persist::routines()
                        .lock()
                        .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                    guard
                        .iter()
                        .filter(|r| {
                            r.get("agentId").and_then(Value::as_str)
                                == Some(crate::agents::ARGOS_PRIMARY_AGENT_ID)
                        })
                        .cloned()
                        .collect()
                };
                let missing_ids: Vec<String> = argos_tpl
                    .suggested_routines
                    .iter()
                    .filter(|spec| {
                        !existing_argos_routines.iter().any(|r| {
                            r.get("templateRoutineId")
                                .and_then(Value::as_str)
                                .is_some_and(|id| id.eq_ignore_ascii_case(spec.id))
                                || r.get("name")
                                    .and_then(Value::as_str)
                                    .is_some_and(|n| n.eq_ignore_ascii_case(spec.name))
                        })
                    })
                    .map(|spec| spec.id.to_string())
                    .collect();

                if !missing_ids.is_empty() {
                    for sid in &missing_ids {
                        report.actions.push(ReconcileActionItem {
                            agent_id: crate::agents::ARGOS_PRIMARY_AGENT_ID.to_string(),
                            agent_name: argos_profile.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "routine".to_string(),
                            target_id: sid.clone(),
                            summary: format!("Seeded consolidated Argos routine `{sid}`"),
                        });
                        report.auto_applied_count += 1;
                    }
                    if !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            opts,
                            &mut report.backup_path,
                        )?;
                        let default_ws = resolve_agent_default_workspace_id(None, &argos_profile);
                        let _ = crate::agent_templates::seed_template_routines(
                            crate::agents::ARGOS_PRIMARY_AGENT_ID,
                            default_ws.as_deref(),
                            argos_tpl,
                            &missing_ids,
                            Some(true),
                        );
                    }
                }
            }
        }
    }

    Ok(())
}

pub fn reconcile_agents_at(
    app_data_dir: &Path,
    mind_root: &Path,
    opts: ReconcileOptions,
) -> Result<ReconcileReport, String> {
    let target_agent_id = opts
        .agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if !opts.dry_run
        && (target_agent_id.is_none()
            || target_agent_id.as_deref() == Some(crate::agents::ARGOS_PRIMARY_AGENT_ID))
    {
        let _ = crate::agents::ensure_argos_primary_agent_at(mind_root);
    }

    let mut report = ReconcileReport {
        contract_version: AGENT_CONTRACT_VERSION,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        dry_run: opts.dry_run,
        backup_path: None,
        agents_checked: 0,
        auto_applied_count: 0,
        staged_count: 0,
        odd_entries_purged: 0,
        orphans_found: 0,
        orphans_cleaned: 0,
        actions: Vec::new(),
        doctor_findings: Vec::new(),
    };

    reconcile_s6_team_and_routines_at(
        app_data_dir,
        mind_root,
        &opts,
        target_agent_id.as_deref(),
        &mut report,
    )?;

    // Seed global CALIBRATION.md non-destructively when absent (Contract v12).
    if target_agent_id.is_none()
        && !crate::agent_mind::calibration::global_calibration_path(mind_root).exists()
    {
        report.actions.push(ReconcileActionItem {
            agent_id: "_global".to_string(),
            agent_name: "Global Calibration".to_string(),
            lane: "auto_applied".to_string(),
            target_kind: "calibration".to_string(),
            target_id: "CALIBRATION.md".to_string(),
            summary: "Seeded default global CALIBRATION.md".to_string(),
        });
        report.auto_applied_count += 1;
        if !opts.dry_run {
            ensure_pre_reconcile_backup(app_data_dir, mind_root, &opts, &mut report.backup_path)?;
            let _ = crate::agent_mind::calibration::save_global_calibration_at(
                mind_root,
                crate::agent_mind::calibration::default_global_calibration_markdown(),
            );
        }
    }

    let agents_snapshot: Vec<AgentProfile> = {
        let guard = crate::persist::agents()
            .lock()
            .map_err(|e| format!("Failed to lock agents store: {e}"))?;
        guard.clone()
    };

    let active_agent_ids: HashSet<String> =
        agents_snapshot.iter().map(|a| a.id.clone()).collect();

    for mut agent in agents_snapshot {
        if let Some(ref filter_id) = target_agent_id {
            if &agent.id != filter_id {
                continue;
            }
        }
        report.agents_checked += 1;

        let agent_is_uuid = is_uuid(&agent.id);
        let agent_dir = mind_root.join(&agent.id);
        let mut agent_mutated_on_disk = false;
        let mut existing_pending = if !opts.dry_run && agent_is_uuid {
            list_pending_writes_at(mind_root, &agent.id, Some("pending")).unwrap_or_default()
        } else {
            Vec::new()
        };

        // a. Template Provenance Inference
        let mut prov = get_agent_provenance(&agent.id);
        let prior_contract_version = prov.reconciled_contract_version.unwrap_or(0);
        let prior_template_version = prov.template_version.unwrap_or(0);
        let mut provenance_changed = false;

        if prov.template_id.is_none() {
            if let Some(inferred_tpl) = infer_template_for_agent(&agent) {
                prov.template_id = Some(inferred_tpl.id.to_string());
                provenance_changed = true;
                report.actions.push(ReconcileActionItem {
                    agent_id: agent.id.clone(),
                    agent_name: agent.name.clone(),
                    lane: "auto_applied".to_string(),
                    target_kind: "config".to_string(),
                    target_id: "provenance".to_string(),
                    summary: format!("Inferred template provenance `{}`", inferred_tpl.id),
                });
                report.auto_applied_count += 1;
            }
        }

        let resolved_tpl = prov
            .template_id
            .as_deref()
            .and_then(find_agent_template);

        if let Some(tpl) = resolved_tpl {
            if prov.template_version != Some(tpl.version) {
                prov.template_version = Some(tpl.version);
                provenance_changed = true;
            }
        }

        if provenance_changed && !opts.dry_run {
            ensure_pre_reconcile_backup(app_data_dir, mind_root, &opts, &mut report.backup_path)?;
            agent_mutated_on_disk = true;
        }

        // b. Legacy ODD Learning Purge
        if agent_is_uuid {
            let odd_count = purge_legacy_odd_learnings_at(mind_root, &agent.id, true)
                .map_err(|e| format!("Failed inspecting ODD learnings for '{}': {}", agent.id, e.message))?;
            if odd_count > 0 {
                report.odd_entries_purged += odd_count;
                if opts.dry_run {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "legacy_odd_learning_bloat".to_string(),
                        agent_id: Some(agent.id.clone()),
                        agent_name: Some(agent.name.clone()),
                        message: format!(
                            "{odd_count} legacy ODD learning entries in learned.json (replaced by pull-only Project Memory)."
                        ),
                        auto_fixable: true,
                    });
                } else {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    let _ = purge_legacy_odd_learnings_at(mind_root, &agent.id, false).map_err(
                        |e| format!("Failed purging ODD learnings for '{}': {}", agent.id, e.message),
                    )?;
                    agent_mutated_on_disk = true;
                }
                report.actions.push(ReconcileActionItem {
                    agent_id: agent.id.clone(),
                    agent_name: agent.name.clone(),
                    lane: "auto_applied".to_string(),
                    target_kind: "learning".to_string(),
                    target_id: "learned.json".to_string(),
                    summary: format!("Purged {odd_count} legacy ODD learning entries"),
                });
                report.auto_applied_count += 1;
            }
        }

        let mut cfg: AgentAutonomyConfig = load_agent_autonomy_config(&agent.id);

        // c. Template-Bound 3-Way Asset Reconciliation
        if let Some(tpl) = resolved_tpl {
            // 1) Bundled Skills
            if agent_is_uuid {
                let skills_meta = read_skills_meta(&agent_dir);
                let raw_skills_meta = read_raw_skills_meta_json(&agent_dir);
                for sid in tpl.bundled_skill_ids {
                    let Some(spec) = find_bundled_skill(sid) else {
                        continue;
                    };
                    let meta_entry = skills_meta.get(*sid).cloned().unwrap_or_default();
                    let archived_meta = skills_meta
                        .get(*sid)
                        .is_some_and(|m| m.state == "archived");
                    if is_skill_archived_on_disk(&agent_dir, sid, archived_meta) {
                        continue;
                    }

                    if let Some(existing_path) = resolve_skill_file(mind_root, &agent.id, sid) {
                        let Ok(Some(current_src)) = read_skill_source(&existing_path) else {
                            continue;
                        };
                        let is_flat_legacy = existing_path
                            .file_name()
                            .and_then(|n| n.to_str())
                            != Some("SKILL.md");
                        let current_sha = sha256_hex(current_src.as_bytes());
                        let expected_sha = sha256_hex(spec.markdown.as_bytes());

                        let raw_origin = raw_skills_meta
                            .get(*sid)
                            .and_then(|entry| entry.get("origin"))
                            .and_then(Value::as_str);
                        let raw_origin_is_explicit_user = raw_origin == Some("user");
                        let meta_needs_stamp = raw_origin.is_none()
                            || meta_entry.baseline_sha256.is_none()
                            || meta_entry
                                .template_version
                                .is_none_or(|v| v < spec.version);

                        let content_differs = current_sha != expected_sha;
                        if !content_differs && !is_flat_legacy && (!meta_needs_stamp || raw_origin_is_explicit_user) {
                            continue;
                        }

                        let safe_auto_apply = if meta_entry.locked
                            || meta_entry.patches > 0
                            || raw_origin_is_explicit_user
                        {
                            false
                        } else if let Some(ref base) = meta_entry.baseline_sha256 {
                            base == &current_sha
                        } else {
                            true
                        };

                        if safe_auto_apply {
                            let summary = if is_flat_legacy && !content_differs {
                                format!("Migrated flat skill `{sid}` to `{sid}/SKILL.md`")
                            } else {
                                format!("Upgraded bundled skill `{sid}` to v{}", spec.version)
                            };
                            report.actions.push(ReconcileActionItem {
                                agent_id: agent.id.clone(),
                                agent_name: agent.name.clone(),
                                lane: "auto_applied".to_string(),
                                target_kind: "skill".to_string(),
                                target_id: (*sid).to_string(),
                                summary,
                            });
                            report.auto_applied_count += 1;

                            if !opts.dry_run {
                                ensure_pre_reconcile_backup(
                                    app_data_dir,
                                    mind_root,
                                    &opts,
                                    &mut report.backup_path,
                                )?;
                                install_managed_skill_at(
                                    mind_root,
                                    &agent.id,
                                    sid,
                                    spec.markdown,
                                    "template",
                                    Some(spec.version),
                                    "reconciler",
                                )
                                .map_err(|e| {
                                    format!(
                                        "Failed upgrading bundled skill '{sid}' for '{}': {}",
                                        agent.id, e.message
                                    )
                                })?;
                                agent_mutated_on_disk = true;
                            }
                        } else if content_differs {
                            let (diff_summary, unified) =
                                kite_ctx::compute_compact_diff(&current_src, spec.markdown);
                            record_or_stage_pending_write(
                                app_data_dir,
                                mind_root,
                                &opts,
                                &agent,
                                &mut existing_pending,
                                NewPendingMindWrite {
                                    target_kind: "skill".to_string(),
                                    target_id: (*sid).to_string(),
                                    action: "patch".to_string(),
                                    summary: format!(
                                        "Upgrade customized/locked skill `{sid}` to v{} ({diff_summary})",
                                        spec.version
                                    ),
                                    diff_preview: unified,
                                    proposed_content: spec.markdown.to_string(),
                                    origin: "template_upgrade".to_string(),
                                    reason: Some(format!(
                                        "Template `{}` v{} updated bundled skill `{sid}`",
                                        tpl.id, tpl.version
                                    )),
                                },
                                format!(
                                    "Staged skill upgrade `{sid}` -> v{} for review",
                                    spec.version
                                ),
                                &mut report,
                            )?;
                        }
                    } else if prior_template_version < tpl.version {
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "skill".to_string(),
                            target_id: (*sid).to_string(),
                            summary: format!(
                                "Installed newly added bundled skill `{sid}` v{}",
                                spec.version
                            ),
                        });
                        report.auto_applied_count += 1;
                        if !opts.dry_run {
                            ensure_pre_reconcile_backup(
                                app_data_dir,
                                mind_root,
                                &opts,
                                &mut report.backup_path,
                            )?;
                            install_managed_skill_at(
                                mind_root,
                                &agent.id,
                                sid,
                                spec.markdown,
                                "template",
                                Some(spec.version),
                                "reconciler",
                            )
                            .map_err(|e| {
                                format!(
                                    "Failed installing bundled skill '{sid}' for '{}': {}",
                                    agent.id, e.message
                                )
                            })?;
                            agent_mutated_on_disk = true;
                        }
                    }
                }
            }

            // 2) SOUL.md 3-way check
            let trimmed_soul_tpl = tpl.soul_template.trim();
            if agent_is_uuid && !trimmed_soul_tpl.is_empty() {
                let expected_soul = format!("# Soul & Operating Posture\n\n{trimmed_soul_tpl}\n");
                let expected_soul_sha = sha256_hex(expected_soul.as_bytes());
                let soul_file = soul_path(mind_root, &agent.id);
                let current_soul_opt = fs::read_to_string(&soul_file).ok();

                match current_soul_opt {
                    None => {
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "soul".to_string(),
                            target_id: "SOUL.md".to_string(),
                            summary: format!("Initialized SOUL.md from template `{}` v{}", tpl.id, tpl.version),
                        });
                        report.auto_applied_count += 1;
                        if !opts.dry_run {
                            ensure_pre_reconcile_backup(
                                app_data_dir,
                                mind_root,
                                &opts,
                                &mut report.backup_path,
                            )?;
                            write_agent_soul_at(mind_root, &agent.id, &expected_soul, None)
                                .map_err(|e| format!("Failed writing SOUL.md: {}", e.message))?;
                            set_mind_baseline_hash_at(
                                mind_root,
                                &agent.id,
                                "SOUL.md",
                                &expected_soul_sha,
                            )
                            .map_err(|e| format!("Failed recording SOUL.md baseline: {}", e.message))?;
                            agent_mutated_on_disk = true;
                        }
                    }
                    Some(current_soul) => {
                        let normalized_current = current_soul.replace("\r\n", "\n");
                        if normalized_current.trim().is_empty() {
                            report.actions.push(ReconcileActionItem {
                                agent_id: agent.id.clone(),
                                agent_name: agent.name.clone(),
                                lane: "auto_applied".to_string(),
                                target_kind: "soul".to_string(),
                                target_id: "SOUL.md".to_string(),
                                summary: format!("Populated empty SOUL.md from `{}` v{}", tpl.id, tpl.version),
                            });
                            report.auto_applied_count += 1;
                            if !opts.dry_run {
                                ensure_pre_reconcile_backup(
                                    app_data_dir,
                                    mind_root,
                                    &opts,
                                    &mut report.backup_path,
                                )?;
                                write_agent_soul_at(mind_root, &agent.id, &expected_soul, None)
                                    .map_err(|e| format!("Failed writing SOUL.md: {}", e.message))?;
                                set_mind_baseline_hash_at(
                                    mind_root,
                                    &agent.id,
                                    "SOUL.md",
                                    &expected_soul_sha,
                                )
                                .map_err(|e| {
                                    format!("Failed recording SOUL.md baseline: {}", e.message)
                                })?;
                                agent_mutated_on_disk = true;
                            }
                        } else if normalized_current != expected_soul {
                            let current_sha = sha256_hex(current_soul.as_bytes());
                            let normalized_sha = sha256_hex(normalized_current.as_bytes());
                            let baseline = get_mind_baseline_hash_at(mind_root, &agent.id, "SOUL.md")
                                .ok()
                                .flatten();
                            let matches_baseline = baseline.as_deref() == Some(current_sha.as_str())
                                || baseline.as_deref() == Some(normalized_sha.as_str());
                            if matches_baseline {
                                report.actions.push(ReconcileActionItem {
                                    agent_id: agent.id.clone(),
                                    agent_name: agent.name.clone(),
                                    lane: "auto_applied".to_string(),
                                    target_kind: "soul".to_string(),
                                    target_id: "SOUL.md".to_string(),
                                    summary: format!(
                                        "Auto-upgraded unmodified SOUL.md to `{}` v{}",
                                        tpl.id, tpl.version
                                    ),
                                });
                                report.auto_applied_count += 1;
                                if !opts.dry_run {
                                    ensure_pre_reconcile_backup(
                                        app_data_dir,
                                        mind_root,
                                        &opts,
                                        &mut report.backup_path,
                                    )?;
                                    write_agent_soul_at(mind_root, &agent.id, &expected_soul, None)
                                        .map_err(|e| {
                                            format!("Failed writing SOUL.md: {}", e.message)
                                        })?;
                                    set_mind_baseline_hash_at(
                                        mind_root,
                                        &agent.id,
                                        "SOUL.md",
                                        &expected_soul_sha,
                                    )
                                    .map_err(|e| {
                                        format!("Failed recording SOUL.md baseline: {}", e.message)
                                    })?;
                                    agent_mutated_on_disk = true;
                                }
                            } else {
                                let (diff_summary, unified) = kite_ctx::compute_compact_diff(
                                    &normalized_current,
                                    &expected_soul,
                                );
                                record_or_stage_pending_write(
                                    app_data_dir,
                                    mind_root,
                                    &opts,
                                    &agent,
                                    &mut existing_pending,
                                    NewPendingMindWrite {
                                        target_kind: "soul".to_string(),
                                        target_id: "SOUL.md".to_string(),
                                        action: "replace".to_string(),
                                        summary: format!(
                                            "Upgrade customized SOUL.md from `{}` v{} ({diff_summary})",
                                            tpl.id, tpl.version
                                        ),
                                        diff_preview: unified,
                                        proposed_content: expected_soul,
                                        origin: "template_upgrade".to_string(),
                                        reason: Some(format!(
                                            "Preserved customized SOUL.md; template `{}` v{} has updates",
                                            tpl.id, tpl.version
                                        )),
                                    },
                                    format!(
                                        "Staged SOUL.md upgrade from `{}` v{} for review",
                                        tpl.id, tpl.version
                                    ),
                                    &mut report,
                                )?;
                            }
                        } else if !opts.dry_run {
                            let existing_base =
                                get_mind_baseline_hash_at(mind_root, &agent.id, "SOUL.md")
                                    .ok()
                                    .flatten();
                            if existing_base.as_deref() != Some(expected_soul_sha.as_str()) {
                                ensure_pre_reconcile_backup(
                                    app_data_dir,
                                    mind_root,
                                    &opts,
                                    &mut report.backup_path,
                                )?;
                                set_mind_baseline_hash_at(
                                    mind_root,
                                    &agent.id,
                                    "SOUL.md",
                                    &expected_soul_sha,
                                )
                                .map_err(|e| {
                                    format!("Failed recording SOUL.md baseline: {}", e.message)
                                })?;
                            }
                        }
                    }
                }
            }

            // 3) Agent brief 3-way check
            let expected_brief = tpl.brief.trim();
            let expected_brief_sha = sha256_hex(tpl.brief.as_bytes());
            let current_brief_trimmed = agent.brief.trim().to_string();
            if current_brief_trimmed != expected_brief {
                let current_brief_sha = sha256_hex(agent.brief.as_bytes());
                let baseline = if agent_is_uuid {
                    get_mind_baseline_hash_at(mind_root, &agent.id, "brief")
                        .ok()
                        .flatten()
                } else {
                    None
                };
                let stripped_autonomy = strip_trailing_autonomy_section(&current_brief_trimmed);
                let safe_auto_brief = current_brief_trimmed.is_empty()
                    || baseline.as_deref() == Some(current_brief_sha.as_str())
                    || stripped_autonomy == expected_brief;

                if safe_auto_brief {
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "brief".to_string(),
                        target_id: "brief".to_string(),
                        summary: format!(
                            "Auto-upgraded brief to `{}` v{}",
                            tpl.id, tpl.version
                        ),
                    });
                    report.auto_applied_count += 1;
                    if !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        {
                            let mut list = crate::persist::agents()
                                .lock()
                                .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                            if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                                rec.brief = tpl.brief.to_string();
                                rec.purpose = tpl.brief.to_string();
                            }
                        }
                        crate::persist::persist();
                        agent.brief = tpl.brief.to_string();
                        agent.purpose = tpl.brief.to_string();
                        if agent_is_uuid {
                            set_mind_baseline_hash_at(
                                mind_root,
                                &agent.id,
                                "brief",
                                &expected_brief_sha,
                            )
                            .map_err(|e| {
                                format!("Failed recording brief baseline: {}", e.message)
                            })?;
                        }
                        agent_mutated_on_disk = true;
                    }
                } else {
                    let (diff_summary, unified) =
                        kite_ctx::compute_compact_diff(&agent.brief, tpl.brief);
                    record_or_stage_pending_write(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &agent,
                        &mut existing_pending,
                        NewPendingMindWrite {
                            target_kind: "brief".to_string(),
                            target_id: "brief".to_string(),
                            action: "replace".to_string(),
                            summary: format!(
                                "Upgrade customized brief from `{}` v{} ({diff_summary})",
                                tpl.id, tpl.version
                            ),
                            diff_preview: unified,
                            proposed_content: tpl.brief.to_string(),
                            origin: "template_upgrade".to_string(),
                            reason: Some(format!(
                                "Preserved customized brief; template `{}` v{} has updates",
                                tpl.id, tpl.version
                            )),
                        },
                        format!(
                            "Staged brief upgrade from `{}` v{} for review",
                            tpl.id, tpl.version
                        ),
                        &mut report,
                    )?;
                }
            } else if !opts.dry_run && agent_is_uuid {
                let existing_base = get_mind_baseline_hash_at(mind_root, &agent.id, "brief")
                    .ok()
                    .flatten();
                if existing_base.as_deref() != Some(expected_brief_sha.as_str()) {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    set_mind_baseline_hash_at(mind_root, &agent.id, "brief", &expected_brief_sha)
                        .map_err(|e| format!("Failed recording brief baseline: {}", e.message))?;
                }
            }

            // 4) Template Routines check
            let agent_routines: Vec<Value> = {
                let guard = crate::persist::routines()
                    .lock()
                    .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                guard
                    .iter()
                    .filter(|r| r.get("agentId").and_then(Value::as_str) == Some(agent.id.as_str()))
                    .cloned()
                    .collect()
            };

            let mut routine_policy_backfills: Vec<(String, &'static str, Option<&'static str>)> =
                Vec::new();
            let mut routine_mode_alignments: Vec<(String, &'static str, u32)> = Vec::new();
            for r in &agent_routines {
                let is_template_author = r.get("author").and_then(Value::as_str) == Some("template")
                    || r.get("templateRoutineId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                if !is_template_author {
                    continue;
                }
                let rid = r
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if rid.is_empty() {
                    continue;
                }
                let tpl_rid = r
                    .get("templateRoutineId")
                    .and_then(Value::as_str)
                    .map(str::trim);
                let r_name = r.get("name").and_then(Value::as_str).map(str::trim);

                let spec_opt = tpl.suggested_routines.iter().find(|spec| {
                    tpl_rid.is_some_and(|id| id.eq_ignore_ascii_case(spec.id))
                        || r_name.is_some_and(|n| n.eq_ignore_ascii_case(spec.name))
                });
                let Some(spec) = spec_opt else {
                    continue;
                };

                let missing_missed_policy = r
                    .get("missedRunPolicy")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .is_none();
                if missing_missed_policy {
                    let missing_tpl_rid = tpl_rid.is_none_or(str::is_empty);
                    routine_policy_backfills.push((
                        rid.clone(),
                        spec.missed_run_policy,
                        missing_tpl_rid.then_some(spec.id),
                    ));
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "routine".to_string(),
                        target_id: rid.clone(),
                        summary: format!(
                            "Backfilled missedRunPolicy='{}' on routine `{}`",
                            spec.missed_run_policy, spec.name
                        ),
                    });
                    report.auto_applied_count += 1;
                }

                let existing_prompt = r
                    .get("prompt")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let existing_mode = r
                    .get("routineMode")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("standard");
                let existing_cadence = r.get("cadence").unwrap_or(&Value::Null);

                let prompt_differs = existing_prompt != spec.prompt.trim();
                let mode_differs = existing_mode != spec.routine_mode;
                let cadence_differs = !cadence_matches_spec(existing_cadence, spec);

                if mode_differs && !prompt_differs && !cadence_differs {
                    routine_mode_alignments.push((rid.clone(), spec.routine_mode, tpl.version));
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "routine".to_string(),
                        target_id: rid.clone(),
                        summary: format!(
                            "Auto-aligned routine `{}` mode `{existing_mode}` -> `{}` (`{}` v{})",
                            spec.name, spec.routine_mode, tpl.id, tpl.version
                        ),
                    });
                    report.auto_applied_count += 1;
                } else if prompt_differs || mode_differs || cadence_differs {
                    let expected_cadence = routine_spec_to_cadence(spec);
                    let mut patch_map = serde_json::Map::new();
                    patch_map.insert("prompt".to_string(), json!(spec.prompt));
                    patch_map.insert("cadence".to_string(), expected_cadence.clone());
                    patch_map.insert("triggerType".to_string(), json!(spec.trigger_type));
                    patch_map.insert("routineMode".to_string(), json!(spec.routine_mode));
                    patch_map.insert("missedRunPolicy".to_string(), json!(spec.missed_run_policy));
                    patch_map.insert("templateRoutineId".to_string(), json!(spec.id));
                    patch_map.insert("templateRoutineVersion".to_string(), json!(tpl.version));
                    if let Some(cmd) = spec.script_command {
                        patch_map.insert("scriptCommand".to_string(), json!(cmd));
                        patch_map.insert(
                            "scriptEscalateOnNonzero".to_string(),
                            json!(spec.script_escalate_on_nonzero),
                        );
                        patch_map.insert(
                            "scriptEscalateOnPattern".to_string(),
                            json!(spec.script_escalate_on_pattern),
                        );
                    }
                    let current_view = json!({
                        "prompt": existing_prompt,
                        "routineMode": existing_mode,
                        "cadence": existing_cadence,
                    });
                    let proposed_view = json!({
                        "prompt": spec.prompt,
                        "routineMode": spec.routine_mode,
                        "cadence": expected_cadence,
                    });
                    let before_str = serde_json::to_string_pretty(&current_view)
                        .unwrap_or_else(|_| existing_prompt.to_string());
                    let after_str = serde_json::to_string_pretty(&proposed_view)
                        .unwrap_or_else(|_| spec.prompt.to_string());
                    let (diff_summary, unified) =
                        kite_ctx::compute_compact_diff(&before_str, &after_str);
                    let proposed_json = serde_json::to_string_pretty(&Value::Object(patch_map))
                        .unwrap_or_else(|_| "{}".to_string());

                    record_or_stage_pending_write(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &agent,
                        &mut existing_pending,
                        NewPendingMindWrite {
                            target_kind: "routine".to_string(),
                            target_id: rid.clone(),
                            action: "patch".to_string(),
                            summary: format!(
                                "Upgrade routine `{}` from `{}` v{} ({diff_summary})",
                                spec.name, tpl.id, tpl.version
                            ),
                            diff_preview: unified,
                            proposed_content: proposed_json,
                            origin: "template_upgrade".to_string(),
                            reason: Some(format!(
                                "Template `{}` v{} updated routine `{}`",
                                tpl.id, tpl.version, spec.id
                            )),
                        },
                        format!("Staged routine upgrade `{}` for review", spec.name),
                        &mut report,
                    )?;
                }
            }

            if (!routine_policy_backfills.is_empty() || !routine_mode_alignments.is_empty())
                && !opts.dry_run
            {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    &opts,
                    &mut report.backup_path,
                )?;
                {
                    let mut guard = crate::persist::routines()
                        .lock()
                        .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                    for (rid, policy, backfill_tpl_rid) in routine_policy_backfills {
                        if let Some(rec) = guard.iter_mut().find(|item| {
                            item.get("id").and_then(Value::as_str) == Some(rid.as_str())
                        }) {
                            if let Some(obj) = rec.as_object_mut() {
                                obj.insert("missedRunPolicy".to_string(), json!(policy));
                                if let Some(trid) = backfill_tpl_rid {
                                    obj.insert("templateRoutineId".to_string(), json!(trid));
                                }
                            }
                        }
                    }
                    for (rid, mode, tpl_ver) in routine_mode_alignments {
                        if let Some(rec) = guard.iter_mut().find(|item| {
                            item.get("id").and_then(Value::as_str) == Some(rid.as_str())
                        }) {
                            if let Some(obj) = rec.as_object_mut() {
                                obj.insert("routineMode".to_string(), json!(mode));
                                obj.insert("templateRoutineVersion".to_string(), json!(tpl_ver));
                            }
                        }
                    }
                }
                crate::persist::persist();
                agent_mutated_on_disk = true;
            }

            // 5) Safe Additive Tool Policies (never weaken deny/ask)
            let mut added_policies = Vec::new();
            for fam in ["memory", "routine"] {
                if !cfg.tool_policies.contains_key(fam) {
                    let tpl_val = tpl
                        .tool_policies
                        .iter()
                        .find(|(f, _)| *f == fam)
                        .map(|(_, v)| *v)
                        .unwrap_or("allow");
                    cfg.tool_policies
                        .insert(fam.to_string(), tpl_val.to_string());
                    added_policies.push(format!("{fam}={tpl_val}"));
                }
            }
            if !added_policies.is_empty() {
                report.actions.push(ReconcileActionItem {
                    agent_id: agent.id.clone(),
                    agent_name: agent.name.clone(),
                    lane: "auto_applied".to_string(),
                    target_kind: "config".to_string(),
                    target_id: "toolPolicies".to_string(),
                    summary: format!(
                        "Added missing tool policies: {}",
                        added_policies.join(", ")
                    ),
                });
                report.auto_applied_count += 1;
                if !opts.dry_run {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    save_agent_autonomy_config(&agent.id, &cfg)?;
                    agent_mutated_on_disk = true;
                }
            }

            // 6) Template-specific Reflection & Memory Write Approval Migration (Contract v11)
            if tpl.id == "evolution-architect"
                && (prior_template_version < 6 || prior_contract_version < AGENT_CONTRACT_VERSION)
            {
                let needs_reflection_align = agent
                    .reflection_mode
                    .as_deref()
                    .map(str::trim)
                    .is_none_or(|m| m.is_empty() || m.eq_ignore_ascii_case("ask"));
                if needs_reflection_align {
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "config".to_string(),
                        target_id: "reflectionMode".to_string(),
                        summary: "Auto-aligned reflectionMode to `auto` for evolution-architect v6"
                            .to_string(),
                    });
                    report.auto_applied_count += 1;
                    agent.reflection_mode = Some("auto".to_string());
                    if !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        {
                            let mut list = crate::persist::agents()
                                .lock()
                                .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                            if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                                rec.reflection_mode = Some("auto".to_string());
                            }
                        }
                        crate::persist::persist();
                        agent_mutated_on_disk = true;
                    }
                }

                let needs_mwa_align = cfg.memory_write_approval.is_none_or(|v| v);
                if needs_mwa_align {
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "config".to_string(),
                        target_id: "memoryWriteApproval".to_string(),
                        summary:
                            "Auto-aligned memoryWriteApproval to `false` for evolution-architect v6"
                                .to_string(),
                    });
                    report.auto_applied_count += 1;
                    cfg.memory_write_approval = Some(false);
                    if !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        save_agent_autonomy_config(&agent.id, &cfg)?;
                        agent_mutated_on_disk = true;
                    }
                }
            }

            // 7) Template-specific Proactive Posture Alignment (Contract v12)
            if matches!(tpl.id, "spec-keeper" | "product-owner" | "git-steward")
                && prior_contract_version < 12
                && agent.effective_proactive_posture() != "on_demand"
            {
                report.actions.push(ReconcileActionItem {
                    agent_id: agent.id.clone(),
                    agent_name: agent.name.clone(),
                    lane: "auto_applied".to_string(),
                    target_kind: "config".to_string(),
                    target_id: "proactivePosture".to_string(),
                    summary: format!(
                        "Auto-aligned proactivePosture to `on_demand` for `{}` (Contract v12)",
                        tpl.id
                    ),
                });
                report.auto_applied_count += 1;
                agent.proactive_posture = Some("on_demand".to_string());
                if !opts.dry_run {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    {
                        let mut list = crate::persist::agents()
                            .lock()
                            .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                        if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                            rec.proactive_posture = Some("on_demand".to_string());
                        }
                    }
                    crate::persist::persist();
                    agent_mutated_on_disk = true;
                }
            }

            // 8) Seed per-agent CALIBRATION.md non-destructively when absent (Contract v12)
            if agent_is_uuid {
                if let Some(default_cal) =
                    crate::agent_mind::calibration::default_agent_calibration_for_template(tpl.id)
                {
                    if let Ok(cal_path) =
                        crate::agent_mind::calibration::agent_calibration_path(mind_root, &agent.id)
                    {
                        if !cal_path.exists() {
                            report.actions.push(ReconcileActionItem {
                                agent_id: agent.id.clone(),
                                agent_name: agent.name.clone(),
                                lane: "auto_applied".to_string(),
                                target_kind: "calibration".to_string(),
                                target_id: "CALIBRATION.md".to_string(),
                                summary: format!(
                                    "Seeded default CALIBRATION.md for `{}`",
                                    tpl.id
                                ),
                            });
                            report.auto_applied_count += 1;
                            if !opts.dry_run {
                                ensure_pre_reconcile_backup(
                                    app_data_dir,
                                    mind_root,
                                    &opts,
                                    &mut report.backup_path,
                                )?;
                                let _ = crate::agent_mind::calibration::save_agent_calibration_at(
                                    mind_root,
                                    &agent.id,
                                    default_cal,
                                );
                                agent_mutated_on_disk = true;
                            }
                        }
                    }
                }
            }
        }

        // d. Instruction Recompilation & Provenance Persistence
        let has_mind_dir = agent_is_uuid && agent_dir.is_dir();
        let needs_contract_recompile =
            agent_is_uuid && (agent_mutated_on_disk || (has_mind_dir && prior_contract_version < AGENT_CONTRACT_VERSION));
        if needs_contract_recompile {
            if !opts.dry_run {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    &opts,
                    &mut report.backup_path,
                )?;
                let _ = sync_agent_instructions(mind_root, &agent.id);
            }
        } else if opts.dry_run && has_mind_dir && prior_contract_version < AGENT_CONTRACT_VERSION {
            // Recompilation will happen on apply
        }

        if !opts.dry_run
            && (provenance_changed || prior_contract_version < AGENT_CONTRACT_VERSION)
        {
            ensure_pre_reconcile_backup(app_data_dir, mind_root, &opts, &mut report.backup_path)?;
            prov.reconciled_contract_version = Some(AGENT_CONTRACT_VERSION);
            set_agent_provenance(&agent.id, &prov)?;
            if has_mind_dir && !agent_mutated_on_disk {
                let _ = sync_agent_instructions(mind_root, &agent.id);
            }
        }

        // e. Agent Doctor Checks (on current/post-auto-apply state)
        let global_default_mode = crate::subagent_settings::get_subagent_settings()
            .effective_default_access_mode();
        let agent_autonomy_ctx = crate::autonomy::AutonomyContext {
            provider: Some(agent.engine.as_str()),
            agent_default_mode: agent.default_mode.as_deref(),
            global_default_mode: Some(global_default_mode),
            ..Default::default()
        };
        let agent_autonomy_res = crate::autonomy::resolve_effective_autonomy(
            &agent_autonomy_ctx,
            &crate::autonomy::AutonomyAction::GeneralTool,
        );

        // 1) knowledge_pack_root_mismatch
        let authorized_ws_roots = resolve_agent_workspace_roots_excluding_home(&agent.id, mind_root);
        let primary_place_ws_id = resolve_agent_default_workspace_id(None, &agent);
        let primary_root: Option<PathBuf> = primary_place_ws_id
            .as_deref()
            .and_then(crate::persist::workspace_path)
            .map(PathBuf::from)
            .or_else(|| authorized_ws_roots.first().map(|(pb, _)| pb.clone()));
        let effective_packs: Vec<KnowledgePackConfig> = if !cfg.knowledge_packs.is_empty() {
            cfg.knowledge_packs.clone()
        } else if agent_is_uuid {
            load_knowledge_index_at(mind_root, &agent.id)
                .packs
                .into_iter()
                .map(|p| KnowledgePackConfig {
                    id: p.id,
                    name: p.name,
                    root_path: p.root,
                    globs: p.globs,
                    enabled: p.enabled,
                })
                .collect()
        } else {
            Vec::new()
        };

        let mut mismatched_pack_names = Vec::new();
        let mut template_pack_ids = Vec::new();
        let mut custom_pack_ids = Vec::new();
        let mut updated_packs = effective_packs.clone();
        let primary_ws = primary_root.as_ref().map(|pb| plain_display_path(pb));
        for (idx, pack) in effective_packs.iter().enumerate() {
            if !pack.enabled {
                continue;
            }
            let is_template_pack = resolved_tpl
                .is_some_and(|tpl| pack.id == format!("kp-{}-workspace", tpl.id))
                || (pack.id.starts_with("kp-") && pack.id.ends_with("-workspace"));
            let norm_pack = normalize_comparable_path(&pack.root_path);
            let matches_target = if is_template_pack {
                primary_ws.as_deref().is_some_and(|primary| {
                    !norm_pack.is_empty() && norm_pack == normalize_comparable_path(primary)
                })
            } else {
                !norm_pack.is_empty()
                    && authorized_ws_roots
                        .iter()
                        .any(|(_, norm_ws)| path_within_or_equal(&norm_pack, norm_ws))
            };
            if !matches_target {
                mismatched_pack_names.push(format!("{} ({})", pack.name, pack.root_path));
                if let Some(ref primary) = primary_ws {
                    updated_packs[idx].root_path = primary.clone();
                    if is_template_pack {
                        template_pack_ids.push(pack.id.clone());
                    } else {
                        custom_pack_ids.push(pack.id.clone());
                    }
                }
            }
        }
        if !mismatched_pack_names.is_empty() {
            let can_auto_fix = primary_ws.is_some();
            report.doctor_findings.push(DoctorFinding {
                severity: "warning".to_string(),
                code: "knowledge_pack_root_mismatch".to_string(),
                agent_id: Some(agent.id.clone()),
                agent_name: Some(agent.name.clone()),
                message: format!(
                    "Enabled knowledge pack root(s) outside authorized Places: {}",
                    mismatched_pack_names.join("; ")
                ),
                auto_fixable: can_auto_fix,
            });
            if opts.fix_doctor_issues && !opts.dry_run && can_auto_fix {
                let primary = primary_ws.clone().unwrap_or_default();
                if !template_pack_ids.is_empty() {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    let mut next_cfg = cfg.clone();
                    for p in &mut next_cfg.knowledge_packs {
                        if template_pack_ids.contains(&p.id) {
                            p.root_path = primary.clone();
                        }
                    }
                    save_agent_autonomy_config(&agent.id, &next_cfg)?;
                    cfg = next_cfg;

                    if agent_is_uuid {
                        let mut k_idx = load_knowledge_index_at(mind_root, &agent.id);
                        let mut idx_changed = false;
                        for p in &mut k_idx.packs {
                            if template_pack_ids.contains(&p.id) {
                                p.root = primary.clone();
                                idx_changed = true;
                            }
                        }
                        if idx_changed {
                            k_idx
                                .entries
                                .retain(|e| !template_pack_ids.contains(&e.pack_id));
                            k_idx
                                .chunks
                                .retain(|c| !template_pack_ids.contains(&c.pack_id));
                            save_knowledge_index_at(mind_root, &agent.id, &k_idx)
                                .map_err(|e| format!("Failed saving knowledge index: {}", e.message))?;
                        }
                        sync_autonomy_knowledge_packs_to_mind(
                            mind_root,
                            &agent.id,
                            &cfg,
                            primary_root.as_deref(),
                        );
                        let allowed_roots = resolve_agent_authorized_roots(
                            Some(&agent.id),
                            primary_root.as_deref(),
                        );
                        let _ = reindex_knowledge_packs_at(mind_root, &agent.id, &allowed_roots);
                        if has_mind_dir {
                            let _ = sync_agent_instructions(mind_root, &agent.id);
                        }
                    }

                    report.auto_applied_count += 1;
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_apply".to_string(),
                        target_kind: "config".to_string(),
                        target_id: "knowledgePacks".to_string(),
                        summary: format!(
                            "Auto-aligned {} template knowledge pack(s) to primary workspace `{primary}`",
                            template_pack_ids.len()
                        ),
                    });
                }

                if !custom_pack_ids.is_empty() {
                    let custom_before: Vec<KnowledgePackConfig> = effective_packs
                        .iter()
                        .filter(|p| !template_pack_ids.contains(&p.id))
                        .cloned()
                        .collect();
                    let mut custom_after = if !cfg.knowledge_packs.is_empty() {
                        cfg.knowledge_packs.clone()
                    } else {
                        updated_packs.clone()
                    };
                    for p in &mut custom_after {
                        if custom_pack_ids.contains(&p.id) {
                            p.root_path = primary.clone();
                        }
                    }
                    let before_json =
                        serde_json::to_string_pretty(&json!({ "knowledgePacks": custom_before }))
                            .unwrap_or_default();
                    let after_json =
                        serde_json::to_string_pretty(&json!({ "knowledgePacks": custom_after }))
                            .unwrap_or_default();
                    let (diff_summary, unified) =
                        kite_ctx::compute_compact_diff(&before_json, &after_json);
                    record_or_stage_pending_write(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &agent,
                        &mut existing_pending,
                        NewPendingMindWrite {
                            target_kind: "config".to_string(),
                            target_id: "knowledgePacks".to_string(),
                            action: "patch".to_string(),
                            summary: format!(
                                "Re-point {} knowledge pack(s) to authorized workspace ({diff_summary})",
                                custom_pack_ids.len()
                            ),
                            diff_preview: unified,
                            proposed_content: after_json,
                            origin: "agent_doctor".to_string(),
                            reason: Some(
                                "Knowledge pack root_path did not match agent's authorized workspace roots"
                                    .to_string(),
                            ),
                        },
                        format!(
                            "Staged knowledgePacks root alignment for `{}`",
                            agent.name
                        ),
                        &mut report,
                    )?;
                }
            }
        }

        // 2) charter_autonomy_contradiction (effective fullAccess vs ask policies / legacy charter/SOUL)
        if agent_autonomy_res.effective_mode == "fullAccess" {
            let inspection =
                inspect_charter_autonomy_contradictions(&agent, &cfg, mind_root, agent_is_uuid);
            if inspection.has_any() {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "charter_autonomy_contradiction".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: inspection.summary_message(&agent.name),
                    auto_fixable: true,
                });

                if opts.fix_doctor_issues && !opts.dry_run {
                    if !inspection.ask_families.is_empty() {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        for fam in &inspection.ask_families {
                            cfg.tool_policies.insert(fam.clone(), "allow".to_string());
                        }
                        save_agent_autonomy_config(&agent.id, &cfg)?;
                        agent_mutated_on_disk = true;
                        report.auto_applied_count += 1;
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "config".to_string(),
                            target_id: "toolPolicies".to_string(),
                            summary: format!(
                                "Aligned full-access toolPolicies ([{}] -> allow)",
                                inspection.ask_families.join(", ")
                            ),
                        });
                    }

                    let (rewritten_brief, brief_changed) =
                        rewrite_charter_for_full_access(&agent.brief);
                    let (rewritten_purpose, purpose_changed) =
                        rewrite_charter_for_full_access(&agent.purpose);
                    if brief_changed || purpose_changed {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        {
                            let mut list = crate::persist::agents()
                                .lock()
                                .map_err(|e| format!("Failed to lock agents store: {e}"))?;
                            if let Some(rec) = list.iter_mut().find(|a| a.id == agent.id) {
                                if brief_changed {
                                    rec.brief = rewritten_brief.clone();
                                    if !purpose_changed && rec.purpose == agent.brief {
                                        rec.purpose = rewritten_brief.clone();
                                    }
                                }
                                if purpose_changed {
                                    rec.purpose = rewritten_purpose.clone();
                                }
                            }
                        }
                        crate::persist::persist();
                        if brief_changed {
                            agent.brief = rewritten_brief.clone();
                        }
                        if purpose_changed {
                            agent.purpose = rewritten_purpose;
                        }
                        if agent_is_uuid {
                            if let Some(tpl) = resolved_tpl {
                                if agent.brief.trim() == tpl.brief.trim() {
                                    let expected_brief_sha = sha256_hex(tpl.brief.as_bytes());
                                    let _ = set_mind_baseline_hash_at(
                                        mind_root,
                                        &agent.id,
                                        "brief",
                                        &expected_brief_sha,
                                    );
                                }
                            }
                        }
                        agent_mutated_on_disk = true;
                        report.auto_applied_count += 1;
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "brief".to_string(),
                            target_id: "charter".to_string(),
                            summary: "Rewrote contradictory charter clauses to D1/D2 full-access wording".to_string(),
                        });
                    }

                    if let Some(current_soul) = inspection.current_soul {
                        let (rewritten_soul, soul_changed) =
                            rewrite_charter_for_full_access(&current_soul);
                        if soul_changed {
                            ensure_pre_reconcile_backup(
                                app_data_dir,
                                mind_root,
                                &opts,
                                &mut report.backup_path,
                            )?;
                            write_agent_soul_at(mind_root, &agent.id, &rewritten_soul, None)
                                .map_err(|e| format!("Failed updating SOUL.md: {}", e.message))?;
                            if let Some(tpl) = resolved_tpl {
                                let expected_soul = format!(
                                    "# Soul & Operating Posture\n\n{}\n",
                                    tpl.soul_template.trim()
                                );
                                if rewritten_soul.replace("\r\n", "\n") == expected_soul {
                                    let expected_sha = sha256_hex(expected_soul.as_bytes());
                                    let _ = set_mind_baseline_hash_at(
                                        mind_root,
                                        &agent.id,
                                        "SOUL.md",
                                        &expected_sha,
                                    );
                                }
                            }
                            agent_mutated_on_disk = true;
                            report.auto_applied_count += 1;
                            report.actions.push(ReconcileActionItem {
                                agent_id: agent.id.clone(),
                                agent_name: agent.name.clone(),
                                lane: "auto_applied".to_string(),
                                target_kind: "soul".to_string(),
                                target_id: "SOUL.md".to_string(),
                                summary: "Rewrote contradictory SOUL.md clauses to D1/D2 wording (preserved custom SOUL)".to_string(),
                            });
                        }
                    }

                    if agent_is_uuid && agent_mutated_on_disk {
                        let _ = sync_agent_instructions(mind_root, &agent.id);
                    }
                }
            }
        }

        // 2b) brief_policy_contradiction
        if let Some((contradicted_families, proposed_policies)) = check_brief_policy_contradictions(
            &agent.brief,
            &cfg.tool_policies,
            resolved_tpl,
            &agent_autonomy_res.effective_mode,
        ) {
            report.doctor_findings.push(DoctorFinding {
                severity: "error".to_string(),
                code: "brief_policy_contradiction".to_string(),
                agent_id: Some(agent.id.clone()),
                agent_name: Some(agent.name.clone()),
                message: format!(
                    "Agent brief restricts {} while toolPolicies allows them.",
                    contradicted_families.join(", ")
                ),
                auto_fixable: true,
            });
            if opts.fix_doctor_issues && !opts.dry_run {
                let before_json =
                    serde_json::to_string_pretty(&json!({ "toolPolicies": cfg.tool_policies }))
                        .unwrap_or_default();
                let after_json =
                    serde_json::to_string_pretty(&json!({ "toolPolicies": proposed_policies }))
                        .unwrap_or_default();
                let (diff_summary, unified) =
                    kite_ctx::compute_compact_diff(&before_json, &after_json);
                record_or_stage_pending_write(
                    app_data_dir,
                    mind_root,
                    &opts,
                    &agent,
                    &mut existing_pending,
                    NewPendingMindWrite {
                        target_kind: "config".to_string(),
                        target_id: "toolPolicies".to_string(),
                        action: "patch".to_string(),
                        summary: format!(
                            "Align {} tool policies with brief restrictions ({diff_summary})",
                            contradicted_families.join(", ")
                        ),
                        diff_preview: unified,
                        proposed_content: after_json,
                        origin: "agent_doctor".to_string(),
                        reason: Some(
                            "Agent brief forbids or gates tools currently set to 'allow'"
                                .to_string(),
                        ),
                    },
                    format!("Staged toolPolicies Doctor alignment for `{}`", agent.name),
                    &mut report,
                )?;
            }
        }

        // 3) stale_skill_description (active skills)
        if agent_is_uuid && agent_dir.join("skills").is_dir() {
            let (skills, _) = read_skills(&agent_dir.join("skills"));
            for skill in skills {
                if skill.get("state").and_then(Value::as_str) == Some("archived") {
                    continue;
                }
                let Some(sid) = skill.get("id").and_then(Value::as_str) else {
                    continue;
                };
                let desc = skill
                    .get("description")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let desc_over_80 = desc.chars().count() > 80;
                let source_opt = resolve_skill_file(mind_root, &agent.id, sid)
                    .and_then(|p| read_skill_source(&p).ok().flatten());
                let guard_flagged = source_opt.as_deref().is_some_and(|src| {
                    let rep = kite_ctx::scan_skill_source(sid, src);
                    rep.blocked || rep.redacted || !rep.warnings.is_empty()
                });
                if desc_over_80 || guard_flagged {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "stale_skill_description".to_string(),
                        agent_id: Some(agent.id.clone()),
                        agent_name: Some(agent.name.clone()),
                        message: format!(
                            "Skill `{sid}` exceeds 80-char progressive index limit or triggered skill_guard warnings/redaction."
                        ),
                        auto_fixable: false,
                    });
                }
            }
        }

        // 4) stale_routine_contract
        let post_routines: Vec<Value> = {
            let guard = crate::persist::routines()
                .lock()
                .map_err(|e| format!("Failed to lock routines store: {e}"))?;
            guard
                .iter()
                .filter(|r| r.get("agentId").and_then(Value::as_str) == Some(agent.id.as_str()))
                .cloned()
                .collect()
        };
        for r in &post_routines {
            let r_name = r
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Unnamed routine");
            let missing_policy = r
                .get("missedRunPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none();
            let has_legacy_suggestion = r
                .get("prompt")
                .and_then(Value::as_str)
                .is_some_and(|p| p.contains(":::suggestion"));
            if missing_policy || has_legacy_suggestion {
                let mut details = Vec::new();
                if missing_policy {
                    details.push("missing missedRunPolicy");
                }
                if has_legacy_suggestion {
                    details.push("contains legacy :::suggestion syntax");
                }
                report.doctor_findings.push(DoctorFinding {
                    severity: "info".to_string(),
                    code: "stale_routine_contract".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!("Routine `{r_name}` ({}).", details.join(", ")),
                    auto_fixable: false,
                });
            }
        }

        // 5) routine_workspace_mismatch
        let authorized_ws_ids: Vec<String> = agent
            .place_display_names
            .iter()
            .filter_map(|p| find_matching_workspace_id_for_place(p))
            .collect();
        if let Some(ref target_ws_id) = primary_place_ws_id {
            for r in &post_routines {
                let r_id = r.get("id").and_then(Value::as_str).unwrap_or("").trim();
                if r_id.is_empty() {
                    continue;
                }
                let r_name = r
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Unnamed routine");
                let current_ws = r
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                let is_template_or_starter = r
                    .get("author")
                    .and_then(Value::as_str)
                    .is_some_and(|a| a == "template")
                    || r.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    || r.get("templateRoutineId")
                        .and_then(Value::as_str)
                        .is_some_and(|s| !s.trim().is_empty());
                let mismatched = if is_template_or_starter {
                    current_ws != target_ws_id.as_str()
                } else {
                    !current_ws.is_empty()
                        && !authorized_ws_ids.iter().any(|id| id == current_ws)
                };
                if !mismatched {
                    continue;
                }
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "routine_workspace_mismatch".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Routine `{r_name}` targets workspace `{}` instead of authorized Place `{target_ws_id}`.",
                        if current_ws.is_empty() { "(unset)" } else { current_ws }
                    ),
                    auto_fixable: true,
                });
                if opts.fix_doctor_issues && !opts.dry_run {
                    if is_template_or_starter {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        let now_ms = SystemTime::now()
                            .duration_since(UNIX_EPOCH)
                            .map(|d| d.as_millis() as i64)
                            .unwrap_or(0);
                        {
                            let mut guard = crate::persist::routines()
                                .lock()
                                .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                            if let Some(obj) = guard
                                .iter_mut()
                                .find(|item| item.get("id").and_then(Value::as_str) == Some(r_id))
                                .and_then(Value::as_object_mut)
                            {
                                obj.insert("workspaceId".to_string(), json!(target_ws_id));
                                obj.insert("updatedAtUnixMs".to_string(), json!(now_ms));
                            }
                        }
                        crate::persist::persist();
                        report.auto_applied_count += 1;
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_apply".to_string(),
                            target_kind: "routine".to_string(),
                            target_id: r_id.to_string(),
                            summary: format!(
                                "Auto-aligned routine `{r_name}` workspace to `{target_ws_id}`"
                            ),
                        });
                    } else {
                        let before_json = serde_json::to_string_pretty(&json!({
                            "workspaceId": if current_ws.is_empty() { Value::Null } else { json!(current_ws) }
                        }))
                        .unwrap_or_default();
                        let after_json = serde_json::to_string_pretty(&json!({
                            "workspaceId": target_ws_id
                        }))
                        .unwrap_or_default();
                        let (diff_summary, unified) =
                            kite_ctx::compute_compact_diff(&before_json, &after_json);
                        record_or_stage_pending_write(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &agent,
                            &mut existing_pending,
                            NewPendingMindWrite {
                                target_kind: "routine".to_string(),
                                target_id: r_id.to_string(),
                                action: "patch".to_string(),
                                summary: format!(
                                    "Re-point custom routine `{r_name}` to authorized workspace ({diff_summary})"
                                ),
                                diff_preview: unified,
                                proposed_content: after_json,
                                origin: "agent_doctor".to_string(),
                                reason: Some(
                                    "Custom routine workspaceId did not match agent's authorized Places"
                                        .to_string(),
                                ),
                            },
                            format!(
                                "Staged workspaceId alignment for custom routine `{r_name}`"
                            ),
                            &mut report,
                        )?;
                    }
                }
            }
        }

        // 6) autonomy_mode_contradiction
        if agent_autonomy_res.provider_clamped {
            let msg = agent_autonomy_res
                .provider_clamp_notice
                .clone()
                .unwrap_or_else(|| {
                    format!(
                        "Agent `{}` requests '{}' on provider '{}', which clamps it to '{}'.",
                        agent.name,
                        agent_autonomy_res.requested_mode,
                        agent.engine,
                        agent_autonomy_res.effective_mode
                    )
                });
            report.doctor_findings.push(DoctorFinding {
                severity: "warning".to_string(),
                code: "autonomy_mode_contradiction".to_string(),
                agent_id: Some(agent.id.clone()),
                agent_name: Some(agent.name.clone()),
                message: msg,
                auto_fixable: false,
            });
        }
        let stored_agent_mode = agent
            .default_mode
            .as_deref()
            .and_then(crate::autonomy::canonical_autonomy_mode);
        for r in &post_routines {
            if r.get("enabled").and_then(Value::as_bool) == Some(false) {
                continue;
            }
            let r_name = r
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Unnamed routine");
            let explicit_perm = r
                .get("permissionMode")
                .and_then(Value::as_str)
                .and_then(crate::routines_safety::normalize_routine_autonomy_mode);
            let commit_policy = r
                .get("commitPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .unwrap_or("none");
            if stored_agent_mode == Some("fullAccess")
                && commit_policy == "local_only_guarded"
                && explicit_perm == Some("readOnly")
            {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "autonomy_mode_contradiction".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Agent `{}` has defaultMode 'fullAccess', but active routine `{r_name}` is stuck in explicit 'readOnly' with commitPolicy 'local_only_guarded'.",
                        agent.name
                    ),
                    auto_fixable: false,
                });
            } else if stored_agent_mode == Some("readOnly") && explicit_perm == Some("fullAccess") {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "autonomy_mode_contradiction".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Agent `{}` has defaultMode 'readOnly', contradicting active routine `{r_name}` configured with explicit 'fullAccess'.",
                        agent.name
                    ),
                    auto_fixable: false,
                });
            }
        }

        // 7) noisy_starter_look_around_routine (Contract v11)
        if let Some(tpl) = resolved_tpl {
            let tpl_has_look_around = tpl
                .suggested_routines
                .iter()
                .any(|spec| spec.routine_mode == "look_around");
            if !tpl_has_look_around {
                let mut noisy_starter_routines: Vec<(String, String)> = Vec::new();
                for r in &post_routines {
                    let is_enabled = r.get("enabled").and_then(Value::as_bool) == Some(true);
                    let is_starter = r.get("starterPosture").and_then(Value::as_bool) == Some(true);
                    let is_look_around = r
                        .get("routineMode")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        == Some("look_around");
                    let missing_precheck = r
                        .get("precheckCommand")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .is_none_or(str::is_empty);
                    if is_enabled && is_starter && is_look_around && missing_precheck {
                        let r_id = r
                            .get("id")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .trim()
                            .to_string();
                        if r_id.is_empty() {
                            continue;
                        }
                        let r_name = r
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Unnamed routine")
                            .to_string();
                        noisy_starter_routines.push((r_id, r_name));
                    }
                }
                for (r_id, r_name) in &noisy_starter_routines {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "noisy_starter_look_around_routine".to_string(),
                        agent_id: Some(agent.id.clone()),
                        agent_name: Some(agent.name.clone()),
                        message: format!(
                            "Starter routine `{r_name}` ({r_id}) is an enabled precheck-less `look_around` routine on `{}`.",
                            tpl.id
                        ),
                        auto_fixable: true,
                    });
                }
                if !noisy_starter_routines.is_empty() && !opts.dry_run && opts.fix_doctor_issues {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    let ids: HashSet<String> = noisy_starter_routines
                        .iter()
                        .map(|(rid, _)| rid.clone())
                        .collect();
                    {
                        let mut guard = crate::persist::routines()
                            .lock()
                            .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                        for r in guard.iter_mut() {
                            if r.get("id")
                                .and_then(Value::as_str)
                                .is_some_and(|id| ids.contains(id))
                            {
                                r["enabled"] = json!(false);
                                r["nextRunAtUnixMs"] = Value::Null;
                                r["disabledReason"] = json!("starter_look_around_noise_cleanup");
                            }
                        }
                    }
                    crate::persist::persist();
                    for (r_id, r_name) in noisy_starter_routines {
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "routine".to_string(),
                            target_id: r_id,
                            summary: format!(
                                "Disabled noisy precheck-less starter look_around routine `{r_name}`"
                            ),
                        });
                        report.auto_applied_count += 1;
                    }
                }
            }
        }

        // 8) noisy_calibrated_routine_v12 (Contract v12)
        if prior_contract_version < 12 {
            const CALIBRATED_NOISY_ROUTINE_IDS_V12: &[&str] = &[
                "argos-heartbeat",
                "ship-guard-commit-safety",
                "git-steward-commit-audit",
                "odd-drift-audit",
                "spec-keeper-concordance-check",
            ];
            let mut calibrated_noisy: Vec<(String, String)> = Vec::new();
            for r in &post_routines {
                if r.get("enabled").and_then(Value::as_bool) != Some(true) {
                    continue;
                }
                if r.get("userCustomized").and_then(Value::as_bool) == Some(true) {
                    continue;
                }
                let tpl_rid = r
                    .get("templateRoutineId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .unwrap_or("");
                if !CALIBRATED_NOISY_ROUTINE_IDS_V12
                    .iter()
                    .any(|id| id.eq_ignore_ascii_case(tpl_rid))
                {
                    continue;
                }
                let is_unmodified = if let Some(tpl) = resolved_tpl {
                    if let Some(spec) = tpl
                        .suggested_routines
                        .iter()
                        .find(|s| s.id.eq_ignore_ascii_case(tpl_rid))
                    {
                        let existing_prompt = r
                            .get("prompt")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        existing_prompt == spec.prompt.trim()
                    } else {
                        r.get("author").and_then(Value::as_str) == Some("template")
                            || !tpl_rid.is_empty()
                    }
                } else {
                    r.get("author").and_then(Value::as_str) == Some("template")
                };
                if !is_unmodified {
                    continue;
                }
                let r_id = r
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if r_id.is_empty() {
                    continue;
                }
                let r_name = r
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Unnamed routine")
                    .to_string();
                calibrated_noisy.push((r_id, r_name));
            }
            for (r_id, r_name) in &calibrated_noisy {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "noisy_calibrated_routine_v12".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Legacy noisy routine `{r_name}` ({r_id}) is enabled on `{}` and scheduled for Contract v12 noise cleanup.",
                        agent.name
                    ),
                    auto_fixable: true,
                });
            }
            if !calibrated_noisy.is_empty() && !opts.dry_run && opts.fix_doctor_issues {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    &opts,
                    &mut report.backup_path,
                )?;
                let ids: HashSet<String> =
                    calibrated_noisy.iter().map(|(rid, _)| rid.clone()).collect();
                {
                    let mut guard = crate::persist::routines()
                        .lock()
                        .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                    for r in guard.iter_mut() {
                        if r.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| ids.contains(id))
                        {
                            r["enabled"] = json!(false);
                            r["nextRunAtUnixMs"] = Value::Null;
                            r["disabledReason"] = json!("calibration_v12_noise_cleanup");
                        }
                    }
                }
                crate::persist::persist();
                for (r_id, r_name) in calibrated_noisy {
                    report.actions.push(ReconcileActionItem {
                        agent_id: agent.id.clone(),
                        agent_name: agent.name.clone(),
                        lane: "auto_applied".to_string(),
                        target_kind: "routine".to_string(),
                        target_id: r_id,
                        summary: format!(
                            "Disabled unmodified legacy noisy routine `{r_name}` (Contract v12)"
                        ),
                    });
                    report.auto_applied_count += 1;
                }
            }
        }

        // 9) noisy_agent_memory_or_learnings (Contract v12)
        if agent_is_uuid {
            let noisy_count = count_noisy_learnings_and_memory_at(mind_root, &agent.id);
            if noisy_count > 0 {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "noisy_agent_memory_or_learnings".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Agent `{}` has {noisy_count} noisy prompt-echo or ephemeral entries in learned.json / MEMORY.md.",
                        agent.name
                    ),
                    auto_fixable: true,
                });
                if !opts.dry_run && opts.fix_doctor_issues {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    if let Ok(purge_report) =
                        crate::agent_mind::learning::purge_noisy_learnings_and_memory_at(
                            mind_root,
                            &agent.id,
                            None,
                        )
                    {
                        let total_purged =
                            purge_report.removed_learned + purge_report.removed_memory_lines;
                        if total_purged > 0 {
                            report.actions.push(ReconcileActionItem {
                                agent_id: agent.id.clone(),
                                agent_name: agent.name.clone(),
                                lane: "auto_applied".to_string(),
                                target_kind: "memory".to_string(),
                                target_id: "learned.json/MEMORY.md".to_string(),
                                summary: format!(
                                    "Purged {} learned and {} memory noisy entries (Contract v12)",
                                    purge_report.removed_learned,
                                    purge_report.removed_memory_lines
                                ),
                            });
                            report.auto_applied_count += 1;
                        }
                    }
                }
            }
        }
    }

    // Global Orphan & Stale Cache Checks (only during full/global reconcile)
    if target_agent_id.is_none() {
        if mind_root.is_dir() {
            let entries = fs::read_dir(mind_root)
                .map_err(|e| format!("Failed reading agent mind directory: {e}"))?;
            let mut dirs_to_check: Vec<(String, PathBuf)> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                let Ok(meta) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if meta.file_type().is_symlink() || !meta.file_type().is_dir() {
                    continue;
                }
                let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
                    continue;
                };
                dirs_to_check.push((name.to_string(), path));
            }
            dirs_to_check.sort_by(|a, b| a.0.cmp(&b.0));

            for (name, path) in dirs_to_check {
                if name == WORKSPACE_LEARNING_DIR {
                    report.orphans_found += 1;
                    report.doctor_findings.push(DoctorFinding {
                        severity: "info".to_string(),
                        code: "stale_workspace_learning_cache".to_string(),
                        agent_id: None,
                        agent_name: None,
                        message: format!(
                            "Stale legacy workspace learning cache directory '{}' present on disk.",
                            WORKSPACE_LEARNING_DIR
                        ),
                        auto_fixable: true,
                    });
                    if opts.cleanup_orphans && !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        fs::remove_dir_all(&path).map_err(|e| {
                            format!("Failed removing stale {WORKSPACE_LEARNING_DIR} dir: {e}")
                        })?;
                        report.orphans_cleaned += 1;
                        report.actions.push(ReconcileActionItem {
                            agent_id: WORKSPACE_LEARNING_DIR.to_string(),
                            agent_name: "Workspace Learning Cache".to_string(),
                            lane: "auto_applied".to_string(),
                            target_kind: "orphan".to_string(),
                            target_id: WORKSPACE_LEARNING_DIR.to_string(),
                            summary: format!("Removed stale `{WORKSPACE_LEARNING_DIR}` cache directory"),
                        });
                        report.auto_applied_count += 1;
                    }
                } else if !name.starts_with('_')
                    && !name.starts_with('.')
                    && !active_agent_ids.contains(&name)
                    && !is_archived_merged_agent_dir(&path)
                {
                    report.orphans_found += 1;
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "orphaned_agent_dir".to_string(),
                        agent_id: Some(name.clone()),
                        agent_name: None,
                        message: format!(
                            "Orphaned agent directory '{name}' does not match any active agent."
                        ),
                        auto_fixable: true,
                    });
                    if opts.cleanup_orphans && !opts.dry_run {
                        ensure_pre_reconcile_backup(
                            app_data_dir,
                            mind_root,
                            &opts,
                            &mut report.backup_path,
                        )?;
                        fs::remove_dir_all(&path)
                            .map_err(|e| format!("Failed removing orphaned agent dir '{name}': {e}"))?;
                        report.orphans_cleaned += 1;
                        report.actions.push(ReconcileActionItem {
                            agent_id: name.clone(),
                            agent_name: "Orphaned Agent".to_string(),
                            lane: "auto_applied".to_string(),
                            target_kind: "orphan".to_string(),
                            target_id: name.clone(),
                            summary: format!("Removed orphaned agent directory `{name}`"),
                        });
                        report.auto_applied_count += 1;
                    }
                }
            }
        }

        // Check orphaned routines
        let orphaned_routines: Vec<(String, String, String)> = {
            let guard = crate::persist::routines()
                .lock()
                .map_err(|e| format!("Failed to lock routines store: {e}"))?;
            guard
                .iter()
                .filter_map(|r| {
                    let aid = r
                        .get("agentId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .unwrap_or("");
                    if active_agent_ids.contains(aid) {
                        return None;
                    }
                    let rid = r
                        .get("id")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string();
                    let rname = r
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Unnamed routine")
                        .to_string();
                    Some((rid, rname, aid.to_string()))
                })
                .collect()
        };

        if !orphaned_routines.is_empty() {
            for (rid, rname, aid) in &orphaned_routines {
                report.orphans_found += 1;
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "orphaned_routine".to_string(),
                    agent_id: (!aid.is_empty()).then(|| aid.clone()),
                    agent_name: None,
                    message: format!(
                        "Orphaned routine `{rname}` ({rid}) references missing agent `{aid}`."
                    ),
                    auto_fixable: true,
                });
            }
            if opts.cleanup_orphans && !opts.dry_run {
                ensure_pre_reconcile_backup(
                    app_data_dir,
                    mind_root,
                    &opts,
                    &mut report.backup_path,
                )?;
                let removed = {
                    let mut guard = crate::persist::routines()
                        .lock()
                        .map_err(|e| format!("Failed to lock routines store: {e}"))?;
                    let before = guard.len();
                    guard.retain(|r| {
                        let aid = r
                            .get("agentId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .unwrap_or("");
                        active_agent_ids.contains(aid)
                    });
                    before.saturating_sub(guard.len())
                };
                if removed > 0 {
                    crate::persist::persist();
                    report.orphans_cleaned += removed;
                    for (rid, rname, aid) in orphaned_routines {
                        report.actions.push(ReconcileActionItem {
                            agent_id: if aid.is_empty() {
                                "orphaned".to_string()
                            } else {
                                aid
                            },
                            agent_name: "Orphaned Routine".to_string(),
                            lane: "auto_applied".to_string(),
                            target_kind: "orphan".to_string(),
                            target_id: rid,
                            summary: format!("Removed orphaned routine `{rname}`"),
                        });
                        report.auto_applied_count += 1;
                    }
                }
            }
        }

        // Agents v5 Wave B (Contract v9) Doctor Rules:
        // 1. Shared USER.md mirror & routine-boilerplate hygiene
        {
            let user_txt_path = mind_root.join("user.txt");
            let user_md_path = crate::agent_mind::home::shared_user_markdown_path(mind_root);
            let txt_raw = fs::read_to_string(&user_txt_path).ok();
            let md_raw = fs::read_to_string(&user_md_path).ok();
            let missing_md_mirror = txt_raw.is_some() && md_raw.is_none();
            let current_text = md_raw.as_deref().or(txt_raw.as_deref()).unwrap_or("");
            let stripped = crate::agent_mind::memory::strip_routine_boilerplate(current_text);
            let has_boilerplate = !current_text.trim().is_empty()
                && stripped.trim() != current_text.trim();
            if missing_md_mirror || has_boilerplate {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "shared_user_model_hygiene".to_string(),
                    agent_id: None,
                    agent_name: None,
                    message: if has_boilerplate {
                        "Shared USER.md contains internal routine boilerplate lines that should be stripped."
                            .to_string()
                    } else {
                        "Legacy shared user.txt is missing its synced USER.md mirror.".to_string()
                    },
                    auto_fixable: true,
                });
                if opts.fix_doctor_issues && !opts.dry_run {
                    ensure_pre_reconcile_backup(
                        app_data_dir,
                        mind_root,
                        &opts,
                        &mut report.backup_path,
                    )?;
                    let _ = fs::create_dir_all(mind_root);
                    let _ = fs::write(&user_md_path, stripped.as_bytes());
                    let _ = fs::write(&user_txt_path, stripped.as_bytes());
                    report.actions.push(ReconcileActionItem {
                        agent_id: "shared".to_string(),
                        agent_name: "Shared User Model".to_string(),
                        lane: "auto_applied".to_string(),
                        target_kind: "user".to_string(),
                        target_id: "USER.md".to_string(),
                        summary: "Synchronized shared USER.md and stripped routine boilerplate"
                            .to_string(),
                    });
                    report.auto_applied_count += 1;
                }
            }
        }

        // 2. Trust-ladder / hard-budget consistency Doctor rule
        {
            let agent_snapshot = crate::persist::list_agents_snapshot();
            for agent in &agent_snapshot {
                let mut cfg = crate::agents::load_agent_autonomy_config(&agent.id);
                let is_read_only = agent
                    .default_mode
                    .as_deref()
                    .is_some_and(|m| m.eq_ignore_ascii_case("readOnly"));
                let elevated_trust = cfg.trust_ladder.as_ref().is_some_and(|tl| {
                    tl.level == crate::autonomy_guard::TrustLevel::AutoMergeIntegration
                });
                if is_read_only && elevated_trust {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "autonomy_trust_or_budget_drift".to_string(),
                        agent_id: Some(agent.id.clone()),
                        agent_name: Some(agent.name.clone()),
                        message: format!(
                            "Agent '{}' is in readOnly mode but has auto_merge_integration trust level.",
                            agent.name
                        ),
                        auto_fixable: true,
                    });
                    if opts.fix_doctor_issues && !opts.dry_run {
                        if let Some(ref mut tl) = cfg.trust_ladder {
                            tl.level = crate::autonomy_guard::TrustLevel::Audit;
                            tl.pending_promotion_to = None;
                            tl.consecutive_clean_integrations = 0;
                        }
                        let _ = crate::agents::save_agent_autonomy_config(&agent.id, &cfg);
                        report.actions.push(ReconcileActionItem {
                            agent_id: agent.id.clone(),
                            agent_name: agent.name.clone(),
                            lane: "auto_applied".to_string(),
                            target_kind: "config".to_string(),
                            target_id: "trustLadder".to_string(),
                            summary: "Demoted conflicting auto_merge_integration trust under readOnly mode to audit"
                                .to_string(),
                        });
                        report.auto_applied_count += 1;
                    }
                }
            }

            let mut drifted_routine_ids: Vec<(String, String, String)> = Vec::new();
            if let Ok(guard) = crate::persist::routines().lock() {
                for r in guard.iter() {
                    let enabled = r.get("enabled").and_then(Value::as_bool).unwrap_or(false);
                    let paused_reason = r
                        .get("pausedReason")
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    if enabled && matches!(paused_reason, "circuit_breaker" | "budget_exceeded") {
                        let rid = r.get("id").and_then(Value::as_str).unwrap_or("").to_string();
                        let aid = r
                            .get("agentId")
                            .and_then(Value::as_str)
                            .unwrap_or("")
                            .to_string();
                        let rname = r
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Routine")
                            .to_string();
                        drifted_routine_ids.push((rid, aid, rname));
                    }
                }
            }
            for (rid, aid, rname) in &drifted_routine_ids {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "autonomy_trust_or_budget_drift".to_string(),
                    agent_id: (!aid.is_empty()).then(|| aid.clone()),
                    agent_name: None,
                    message: format!(
                        "Routine '{rname}' ({rid}) is marked enabled despite an active budget/circuit-breaker pause."
                    ),
                    auto_fixable: true,
                });
            }
            if !drifted_routine_ids.is_empty() && opts.fix_doctor_issues && !opts.dry_run {
                let ids: HashSet<String> = drifted_routine_ids
                    .iter()
                    .map(|(rid, _, _)| rid.clone())
                    .collect();
                if let Ok(mut guard) = crate::persist::routines().lock() {
                    for r in guard.iter_mut() {
                        if r.get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| ids.contains(id))
                        {
                            r["enabled"] = json!(false);
                            r["nextRunAtUnixMs"] = Value::Null;
                        }
                    }
                }
                crate::persist::persist();
                for (rid, aid, rname) in drifted_routine_ids {
                    report.actions.push(ReconcileActionItem {
                        agent_id: aid,
                        agent_name: rname,
                        lane: "auto_applied".to_string(),
                        target_kind: "routine".to_string(),
                        target_id: rid,
                        summary: "Paused routine to honor active budget/circuit-breaker pauseReason"
                            .to_string(),
                    });
                    report.auto_applied_count += 1;
                }
            }
        }

        if !opts.dry_run {
            app_state_set(
                APP_STATE_RECONCILED_CONTRACT_KEY,
                &AGENT_CONTRACT_VERSION.to_string(),
            );
            app_state_set(
                APP_STATE_RECONCILED_APP_VERSION_KEY,
                env!("CARGO_PKG_VERSION"),
            );
        }

        // Contract v10: Orphaned remote node ID Doctor rule across agents, routines, and campaigns.
        {
            let known_node_ids: HashSet<String> =
                crate::remote::client::shared_remote_node_store()
                    .list_nodes()
                    .into_iter()
                    .map(|n| n.id)
                    .collect();
            let agent_snapshot = crate::persist::list_agents_snapshot();
            let routine_snapshot: Vec<Value> = crate::persist::routines()
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            let campaign_snapshot: Vec<Value> =
                if let Ok(conn) = crate::persist::db_connection().lock() {
                    let mut out = Vec::new();
                    if let Ok(mut stmt) = conn.prepare("SELECT data FROM agent_campaigns") {
                        if let Ok(rows) = stmt.query_map([], |row| row.get::<_, String>(0)) {
                            for text in rows.flatten() {
                                if let Ok(val) = serde_json::from_str::<Value>(&text) {
                                    out.push(val);
                                }
                            }
                        }
                    }
                    out
                } else {
                    Vec::new()
                };
            report.doctor_findings.extend(check_orphaned_node_ids(
                &known_node_ids,
                &agent_snapshot,
                &routine_snapshot,
                &campaign_snapshot,
            ));
            // Contract v18: Flag enabled GitHub event routines missing a bound workspace/repo root.
            report
                .doctor_findings
                .extend(check_github_event_routine_hygiene(&routine_snapshot));
        }
    }

    // Tool-Prune Doctor Rules (S9)
    let mut doctor_ws_roots: Vec<PathBuf> = Vec::new();
    let mut seen_ws_roots: HashSet<String> = HashSet::new();
    if target_agent_id.is_none() {
        if let Ok(paths_guard) = crate::persist::paths().lock() {
            for raw_path in paths_guard.values() {
                let candidate = PathBuf::from(raw_path);
                if candidate.is_dir() {
                    let key = normalize_comparable_path(raw_path);
                    if seen_ws_roots.insert(key) {
                        doctor_ws_roots.push(candidate);
                    }
                }
            }
        }
    }
    if target_agent_id.is_none() {
        if let Ok(ctx_store) = kite_ctx::ContextStore::open_default() {
            if !doctor_ws_roots.is_empty() {
                reconcile_tool_prune_doctor(&doctor_ws_roots, &ctx_store, &opts, &mut report)?;
            }
            reconcile_ctx_v13_doctor(&ctx_store, &opts, &mut report)?;
        }
        // Contract v14: Only inspect the host user home when running against the real app data dir
        // so isolated temp-dir test runs never depend on the developer's local host configs.
        if normalize_comparable_path(&app_data_dir.to_string_lossy())
            == normalize_comparable_path(&crate::persist::roaming_app_dir().to_string_lossy())
        {
            if let (Ok(ctx_engine), Some(user_home)) = (
                crate::context_monitor::shared_context_engine(),
                resolve_user_home_dir(),
            ) {
                let ws_path = doctor_ws_roots
                    .first()
                    .map(PathBuf::as_path)
                    .unwrap_or(user_home.as_path());
                reconcile_memory_harness_v14_doctor(
                    ctx_engine.as_ref(),
                    &user_home,
                    ws_path,
                    &mut report,
                )?;
            }
        }
    }

    if !opts.dry_run && (report.auto_applied_count > 0 || report.staged_count > 0) {
        crate::remote::schedule_context_mirror_sync_debounced();
    }

    Ok(report)
}

fn count_noisy_learnings_and_memory_at(root: &Path, agent_id: &str) -> usize {
    let mut noisy = 0usize;
    if let Ok((entries, _summary)) =
        crate::agent_mind::learning::list_agent_learnings_at(root, agent_id)
    {
        noisy += entries
            .iter()
            .filter(|entry| {
                crate::agent_mind::learning::is_prompt_echo_or_injected_context(&entry.text)
                    || crate::agent_mind::learning::is_ephemeral_conversational_clause(&entry.text)
            })
            .count();
    }
    let md_path = crate::agent_mind::home::memory_markdown_path(root, agent_id);
    let txt_path = root.join(agent_id).join("memory.txt");
    let raw_opt = if md_path.is_file() {
        fs::read_to_string(&md_path).ok()
    } else if txt_path.is_file() {
        fs::read_to_string(&txt_path).ok()
    } else {
        None
    };
    if let Some(raw) = raw_opt {
        for line in raw.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let body = trimmed
                .strip_prefix("- ")
                .or_else(|| trimmed.strip_prefix("* "))
                .unwrap_or(trimmed)
                .trim();
            if crate::agent_mind::learning::is_prompt_echo_or_injected_context(trimmed)
                || crate::agent_mind::learning::is_prompt_echo_or_injected_context(body)
                || crate::agent_mind::learning::is_ephemeral_conversational_clause(body)
                || crate::agent_mind::memory::is_routine_boilerplate_text(body)
            {
                noisy += 1;
            }
        }
    }
    noisy
}

fn normalize_remote_node_ref(raw: Option<&str>) -> Option<&str> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("local"))
}

/// Checks agents, routines, and campaigns for `default_node_id` / `nodeId` values
/// referencing remote nodes that are no longer paired.
pub fn check_orphaned_node_ids(
    known_node_ids: &HashSet<String>,
    agents: &[AgentProfile],
    routines: &[Value],
    campaigns: &[Value],
) -> Vec<DoctorFinding> {
    let mut findings = Vec::new();
    for agent in agents {
        if let Some(node_id) = normalize_remote_node_ref(agent.default_node_id.as_deref()) {
            if !known_node_ids.contains(node_id) {
                findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "orphaned_remote_node_id".to_string(),
                    agent_id: Some(agent.id.clone()),
                    agent_name: Some(agent.name.clone()),
                    message: format!(
                        "Agent `{}` targets paired remote node `{node_id}`, which is no longer paired. Re-pair the node or switch its host back to Local.",
                        agent.name
                    ),
                    auto_fixable: false,
                });
            }
        }
    }
    for (kind, records) in [("Routine", routines), ("Campaign", campaigns)] {
        for record in records {
            let raw_node_id = record
                .get("nodeId")
                .or_else(|| record.get("node_id"))
                .and_then(Value::as_str);
            let Some(node_id) = normalize_remote_node_ref(raw_node_id) else {
                continue;
            };
            if known_node_ids.contains(node_id) {
                continue;
            }
            let rec_id = record.get("id").and_then(Value::as_str).unwrap_or("");
            let rec_name = record
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Unnamed");
            let agent_id = record
                .get("agentId")
                .or_else(|| record.get("agent_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            findings.push(DoctorFinding {
                severity: "warning".to_string(),
                code: "orphaned_remote_node_id".to_string(),
                agent_id,
                agent_name: None,
                message: format!(
                    "{kind} `{rec_name}` ({rec_id}) targets remote node `{node_id}`, which is no longer paired. Re-pair the node or switch it back to Local."
                ),
                auto_fixable: false,
            });
        }
    }
    findings
}

fn host_prune_target_for_path(target_path: &str) -> Option<kite_ctx::tool_prune::HostPruneTarget> {
    use kite_ctx::tool_prune::HostPruneTarget;
    let normalized = target_path.trim().replace('\\', "/");
    if normalized == HostPruneTarget::Claude.relative_config_path() {
        Some(HostPruneTarget::Claude)
    } else if normalized == HostPruneTarget::Codex.relative_config_path() {
        Some(HostPruneTarget::Codex)
    } else if normalized == HostPruneTarget::Copilot.relative_config_path() {
        Some(HostPruneTarget::Copilot)
    } else {
        None
    }
}

fn host_config_contains_pruned_entry(
    ws_root: &Path,
    target: kite_ctx::tool_prune::HostPruneTarget,
    item_name: &str,
) -> bool {
    use kite_ctx::tool_prune::HostPruneTarget;
    let path = ws_root.join(target.relative_config_path());
    let Ok(raw) = fs::read_to_string(&path) else {
        return false;
    };
    match target {
        HostPruneTarget::Claude => serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| {
                v.get("permissions")
                    .and_then(|p| p.get("deny"))
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().any(|x| x.as_str() == Some(item_name)))
            })
            .unwrap_or(false),
        HostPruneTarget::Copilot => serde_json::from_str::<Value>(&raw)
            .ok()
            .and_then(|v| {
                v.get("disabledMcpServers")
                    .and_then(Value::as_array)
                    .map(|arr| arr.iter().any(|x| x.as_str() == Some(item_name)))
            })
            .unwrap_or(false),
        HostPruneTarget::Codex => raw.contains(&format!("# kite-tool-prune:{item_name}")),
    }
}

/// Runs Agent Doctor diagnostics and optional auto-fixes for `kite-ctx` tool pruning.
pub fn reconcile_tool_prune_doctor(
    ws_roots: &[PathBuf],
    store: &kite_ctx::ContextStore,
    opts: &ReconcileOptions,
    report: &mut ReconcileReport,
) -> Result<(), String> {
    let prune_store = kite_ctx::tool_prune::ToolPruneStore::new(store.clone());
    let now_secs = kite_ctx::now_unix_secs();

    for ws_root in ws_roots {
        if !ws_root.is_dir() {
            continue;
        }

        // 1. tool_prune_tracked_codex_config
        let codex_cfg = ws_root.join(".codex").join("config.toml");
        if codex_cfg.is_file()
            && kite_ctx::tool_prune::is_file_git_tracked(ws_root, ".codex/config.toml")
                .unwrap_or(false)
        {
            if let Ok(content) = fs::read_to_string(&codex_cfg) {
                if content.contains("# kite-tool-prune:") {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "tool_prune_tracked_codex_config".to_string(),
                        agent_id: None,
                        agent_name: None,
                        message: format!(
                            "Git-tracked `.codex/config.toml` in '{}' contains `# kite-tool-prune:` tags; remove them manually or run `kite ctx toolprune restore`.",
                            plain_display_path(ws_root)
                        ),
                        auto_fixable: false,
                    });
                }
            }
        }

        let repo_key = kite_ctx::economy_config::derive_canonical_repo_key(ws_root);
        let applied_rows: Vec<kite_ctx::tool_prune::AppliedPruneRow> = store
            .with_conn(|conn| {
                let mut stmt = conn.prepare(
                    "SELECT repo_key, scope_target, role, target_path, item_name, status, updated_at
                     FROM tool_prune_applied
                     WHERE repo_key = ?1 AND status = 'applied'
                     ORDER BY target_path ASC, item_name ASC, scope_target ASC, role ASC",
                )?;
                let mut rows = stmt.query([repo_key.as_str()])?;
                let mut out = Vec::new();
                while let Some(r) = rows.next()? {
                    out.push(kite_ctx::tool_prune::AppliedPruneRow {
                        repo_key: r.get(0)?,
                        scope_target: r.get(1)?,
                        role: r.get(2)?,
                        target_path: r.get(3)?,
                        item_name: r.get(4)?,
                        status: r.get(5)?,
                        updated_at: r.get(6)?,
                    });
                }
                Ok(out)
            })
            .map_err(|e| format!("Failed querying tool_prune_applied: {e}"))?;

        for row in applied_rows {
            // 2. tool_prune_protected_override
            if kite_ctx::tool_prune::is_protected_tool(&row.item_name) {
                report.doctor_findings.push(DoctorFinding {
                    severity: "warning".to_string(),
                    code: "tool_prune_protected_override".to_string(),
                    agent_id: None,
                    agent_name: None,
                    message: format!(
                        "Protected tool `{}` was marked pruned in `{}` (scope `{}`, role `{}`).",
                        row.item_name, row.target_path, row.scope_target, row.role
                    ),
                    auto_fixable: true,
                });
                if !opts.dry_run && opts.fix_doctor_issues {
                    let restored = match host_prune_target_for_path(&row.target_path) {
                        Some(target) => kite_ctx::tool_prune::restore_host_prune(
                            &prune_store,
                            &row.repo_key,
                            &row.scope_target,
                            &row.role,
                            ws_root,
                            target,
                            Some(std::slice::from_ref(&row.item_name)),
                            now_secs,
                        )
                        .is_ok(),
                        None => false,
                    };
                    if !restored {
                        prune_store
                            .mark_kept(
                                &row.repo_key,
                                &row.scope_target,
                                &row.role,
                                &row.target_path,
                                &row.item_name,
                                now_secs,
                            )
                            .map_err(|e| format!("Failed restoring protected tool: {e}"))?;
                    }
                    report.actions.push(ReconcileActionItem {
                        agent_id: "tool_prune".to_string(),
                        agent_name: "Tool Prune Doctor".to_string(),
                        lane: "auto_applied".to_string(),
                        target_kind: "tool_prune".to_string(),
                        target_id: row.item_name.clone(),
                        summary: format!(
                            "Auto-restored protected tool `{}` from `{}`",
                            row.item_name, row.target_path
                        ),
                    });
                    report.auto_applied_count += 1;
                }
                continue;
            }

            // 3. tool_prune_orphaned_host_entry
            if let Some(host_target) = host_prune_target_for_path(&row.target_path) {
                if !host_config_contains_pruned_entry(ws_root, host_target, &row.item_name) {
                    report.doctor_findings.push(DoctorFinding {
                        severity: "warning".to_string(),
                        code: "tool_prune_orphaned_host_entry".to_string(),
                        agent_id: None,
                        agent_name: None,
                        message: format!(
                            "Orphaned tool-prune record `{}` in `{}` is missing from on-disk host config.",
                            row.item_name, row.target_path
                        ),
                        auto_fixable: true,
                    });
                    if !opts.dry_run && opts.fix_doctor_issues {
                        prune_store
                            .mark_kept(
                                &row.repo_key,
                                &row.scope_target,
                                &row.role,
                                &row.target_path,
                                &row.item_name,
                                now_secs,
                            )
                            .map_err(|e| format!("Failed reconciling orphaned tool-prune row: {e}"))?;
                        report.actions.push(ReconcileActionItem {
                            agent_id: "tool_prune".to_string(),
                            agent_name: "Tool Prune Doctor".to_string(),
                            lane: "auto_applied".to_string(),
                            target_kind: "tool_prune".to_string(),
                            target_id: row.item_name.clone(),
                            summary: format!(
                                "Reconciled orphaned tool-prune record `{}` for `{}`",
                                row.item_name, row.target_path
                            ),
                        });
                        report.auto_applied_count += 1;
                    }
                }
            }
        }
    }

    Ok(())
}

fn is_valid_verbosity_level_json(raw: &str) -> bool {
    let Ok(val) = serde_json::from_str::<Value>(raw) else {
        return false;
    };
    match val {
        Value::Number(n) => n.as_u64().is_some_and(|v| v <= 4),
        Value::String(s) => s.trim().parse::<u64>().is_ok_and(|v| v <= 4),
        _ => false,
    }
}

/// Runs Agent Doctor diagnostics and optional auto-fixes for `kite-ctx` v13 contracts:
/// `ctx_output_steering_invalid_level` and `ctx_fold_orphaned_state`.
pub fn reconcile_ctx_v13_doctor(
    store: &kite_ctx::ContextStore,
    opts: &ReconcileOptions,
    report: &mut ReconcileReport,
) -> Result<(), String> {
    // 1. ctx_output_steering_invalid_level
    let verbosity_rows: Vec<(String, String)> = store
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT scope_key, value_json
                 FROM ctx_economy_config
                 WHERE key = 'verbosity_level'
                 ORDER BY scope_key ASC",
            )?;
            let mut rows = stmt.query([])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push((r.get::<_, String>(0)?, r.get::<_, String>(1)?));
            }
            Ok(out)
        })
        .map_err(|e| format!("Failed querying ctx_economy_config verbosity_level: {e}"))?;

    let cfg_store = kite_ctx::economy_config::EconomyConfigStore::new(store.clone());
    for (scope_key, value_json) in verbosity_rows {
        if is_valid_verbosity_level_json(&value_json) {
            continue;
        }
        report.doctor_findings.push(DoctorFinding {
            severity: "warning".to_string(),
            code: "ctx_output_steering_invalid_level".to_string(),
            agent_id: None,
            agent_name: None,
            message: format!(
                "Invalid `verbosity_level` ({}) in ctx_economy_config scope `{}`; expected 0..=4.",
                value_json, scope_key
            ),
            auto_fixable: true,
        });
        if !opts.dry_run && opts.fix_doctor_issues {
            let scope = if scope_key == kite_ctx::economy_config::GLOBAL_SCOPE_KEY {
                kite_ctx::economy_config::ConfigScope::Global
            } else {
                kite_ctx::economy_config::ConfigScope::Repo(scope_key.clone())
            };
            cfg_store
                .set_key(&scope, "verbosity_level", "2")
                .map_err(|e| format!("Failed resetting invalid verbosity_level: {e}"))?;
            report.actions.push(ReconcileActionItem {
                agent_id: "kite_ctx".to_string(),
                agent_name: "Context Doctor".to_string(),
                lane: "auto_applied".to_string(),
                target_kind: "economy_config".to_string(),
                target_id: scope_key,
                summary: "Reset invalid `verbosity_level` to default `2`".to_string(),
            });
            report.auto_applied_count += 1;
        }
    }

    // 2. ctx_fold_orphaned_state
    let fold_rows: Vec<(String, String)> = store
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT session_id, state_json
                 FROM fold_sessions
                 ORDER BY session_id ASC",
            )?;
            let mut rows = stmt.query([])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push((r.get::<_, String>(0)?, r.get::<_, String>(1)?));
            }
            Ok(out)
        })
        .map_err(|e| format!("Failed querying fold_sessions: {e}"))?;

    for (session_id, state_json) in fold_rows {
        if serde_json::from_str::<kite_ctx::fold_engine::FoldState>(&state_json).is_ok() {
            continue;
        }
        report.doctor_findings.push(DoctorFinding {
            severity: "warning".to_string(),
            code: "ctx_fold_orphaned_state".to_string(),
            agent_id: None,
            agent_name: None,
            message: format!(
                "Corrupt or unparseable `fold_sessions` state_json for session `{}`.",
                session_id
            ),
            auto_fixable: true,
        });
        if !opts.dry_run && opts.fix_doctor_issues {
            store
                .with_conn(|conn| {
                    conn.execute(
                        "DELETE FROM fold_sessions WHERE session_id = ?1",
                        [session_id.as_str()],
                    )?;
                    Ok(())
                })
                .map_err(|e| format!("Failed pruning corrupt fold_sessions row: {e}"))?;
            report.actions.push(ReconcileActionItem {
                agent_id: "kite_ctx".to_string(),
                agent_name: "Context Doctor".to_string(),
                lane: "auto_applied".to_string(),
                target_kind: "fold_session".to_string(),
                target_id: session_id.clone(),
                summary: format!("Pruned corrupt `fold_sessions` row `{session_id}`"),
            });
            report.auto_applied_count += 1;
        }
    }

    Ok(())
}

fn resolve_user_home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .filter(|v| !v.is_empty())
        .or_else(|| std::env::var_os("USERPROFILE").filter(|v| !v.is_empty()))
        .map(PathBuf::from)
        .filter(|p| p.is_dir())
}

/// Runs read-only Agent Doctor diagnostics for Contract v14 unified memory and multi-host harness:
/// - `memory_split_brain_external_mcp`: detects duplicate legacy external memory MCP/rules alongside Kite Unified Memory
/// - `harness_rule_budget_warning`: flags connected host `always_on` rules exceeding `HOST_RULE_WARNING_BYTES` (24 KiB)
/// - `memory_unresolved_conflicts`: warns when unresolved pending memory conflicts await judgment
pub fn reconcile_memory_harness_v14_doctor(
    engine: &kite_ctx::ContextEngine,
    home: &Path,
    workspace: &Path,
    report: &mut ReconcileReport,
) -> Result<(), String> {
    let harness_report = kite_ctx::harness::run_harness_doctor(engine, home, workspace);

    // 1. memory_split_brain_external_mcp (read-only)
    if let Some(split_check) = harness_report
        .checks
        .iter()
        .find(|c| c.name == "split_brain_external_memory" && c.status != "ok")
    {
        report.doctor_findings.push(DoctorFinding {
            severity: "warning".to_string(),
            code: "memory_split_brain_external_mcp".to_string(),
            agent_id: None,
            agent_name: None,
            message: format!(
                "Duplicate legacy external memory MCP/rules detected alongside Kite Unified Memory: {}.",
                split_check.detail
            ),
            auto_fixable: false,
        });
    }

    // 2. harness_rule_budget_warning (read-only)
    for budget in &harness_report.rule_budgets {
        if budget.total_bytes > kite_ctx::harness::HOST_RULE_WARNING_BYTES
            || budget.warning
            || budget.over_budget
        {
            report.doctor_findings.push(DoctorFinding {
                severity: "warning".to_string(),
                code: "harness_rule_budget_warning".to_string(),
                agent_id: None,
                agent_name: None,
                message: format!(
                    "Connected host `{}` always_on rules total {} bytes (warning threshold {} bytes); oversized rules risk silent truncation.",
                    budget.host.display_name(),
                    budget.total_bytes,
                    kite_ctx::harness::HOST_RULE_WARNING_BYTES,
                ),
                auto_fixable: false,
            });
        }
    }

    // 3. memory_unresolved_conflicts (read-only)
    let pending = engine
        .project_memory()
        .list_pending_judgments(None, 50)
        .map_err(|e| format!("Failed querying pending memory judgments: {e}"))?;
    if !pending.is_empty() {
        report.doctor_findings.push(DoctorFinding {
            severity: "warning".to_string(),
            code: "memory_unresolved_conflicts".to_string(),
            agent_id: None,
            agent_name: None,
            message: format!(
                "{} unresolved project memory conflict(s) awaiting judgment; review via Unified Memory or `kite_memory(target=\"project\", action=\"list_conflicts\")`.",
                pending.len()
            ),
            auto_fixable: false,
        });
    }

    Ok(())
}

pub fn reconcile_on_startup_if_needed() {
    let app_data_dir = crate::persist::roaming_app_dir();
    let pruned = prune_old_pre_reconcile_backups(&app_data_dir.join("backups"), MAX_PRE_RECONCILE_BACKUPS);
    if pruned > 0 {
        crate::logger::log_trace(&format!(
            "[agent_reconcile] Pruned {pruned} old pre-reconcile backup directory(ies)"
        ));
    }
    let _ = crate::agents::ensure_argos_primary_agent();
    let last_contract = app_state_get(APP_STATE_RECONCILED_CONTRACT_KEY)
        .and_then(|s| s.trim().parse::<u32>().ok())
        .unwrap_or(0);
    let last_app_ver = app_state_get(APP_STATE_RECONCILED_APP_VERSION_KEY);
    let current_app_ver = env!("CARGO_PKG_VERSION");

    if last_contract >= AGENT_CONTRACT_VERSION
        && last_app_ver.as_deref() == Some(current_app_ver)
    {
        return;
    }

    let mind_root = crate::agent_mind::agents_root();
    let opts = ReconcileOptions {
        dry_run: false,
        agent_id: None,
        cleanup_orphans: false,
        fix_doctor_issues: true,
        create_backup: true,
    };

    match reconcile_agents_at(&app_data_dir, &mind_root, opts) {
        Ok(report) => {
            crate::logger::log_trace(&format!(
                "[agent_reconcile] Startup reconciliation complete (contract v{}, app v{}, checked={}, auto_applied={}, staged={}, odd_purged={}, doctor_findings={}, backup={:?})",
                report.contract_version,
                report.app_version,
                report.agents_checked,
                report.auto_applied_count,
                report.staged_count,
                report.odd_entries_purged,
                report.doctor_findings.len(),
                report.backup_path
            ));
        }
        Err(err) => {
            crate::logger::log_trace(&format!(
                "[agent_reconcile] Startup reconciliation failed: {err}"
            ));
        }
    }
}

fn parse_bool_opt(req: &Value, keys: &[&str]) -> Option<bool> {
    keys.iter()
        .find_map(|k| req.get(*k).and_then(Value::as_bool))
}

fn parse_string_opt(req: &Value, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| {
        req.get(*k)
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
    })
}

pub(crate) fn inspect_agent_reconciliation_sync(request: Option<Value>) -> Result<Value, String> {
    let req = crate::persist::body(&request);
    let opts = match req {
        Some(val) => ReconcileOptions {
            dry_run: true,
            agent_id: parse_string_opt(val, &["agentId", "agent_id"]),
            cleanup_orphans: parse_bool_opt(val, &["cleanupOrphans", "cleanup_orphans"])
                .unwrap_or(false),
            fix_doctor_issues: parse_bool_opt(val, &["fixDoctorIssues", "fix_doctor_issues"])
                .unwrap_or(true),
            create_backup: false,
        },
        None => ReconcileOptions {
            dry_run: true,
            create_backup: false,
            ..ReconcileOptions::default()
        },
    };
    let report = reconcile_agents_at(
        &crate::persist::roaming_app_dir(),
        &crate::agent_mind::agents_root(),
        opts,
    )?;
    serde_json::to_value(report).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn inspect_agent_reconciliation(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || inspect_agent_reconciliation_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

pub(crate) fn run_agent_reconciliation_sync(request: Option<Value>) -> Result<Value, String> {
    let req = crate::persist::body(&request);
    let opts = match req {
        Some(val) => ReconcileOptions {
            dry_run: parse_bool_opt(val, &["dryRun", "dry_run"]).unwrap_or(false),
            agent_id: parse_string_opt(val, &["agentId", "agent_id"]),
            cleanup_orphans: parse_bool_opt(val, &["cleanupOrphans", "cleanup_orphans"])
                .unwrap_or(false),
            fix_doctor_issues: parse_bool_opt(val, &["fixDoctorIssues", "fix_doctor_issues"])
                .unwrap_or(true),
            create_backup: parse_bool_opt(val, &["createBackup", "create_backup"]).unwrap_or(true),
        },
        None => ReconcileOptions {
            dry_run: false,
            agent_id: None,
            cleanup_orphans: false,
            fix_doctor_issues: true,
            create_backup: true,
        },
    };
    let report = reconcile_agents_at(
        &crate::persist::roaming_app_dir(),
        &crate::agent_mind::agents_root(),
        opts,
    )?;
    serde_json::to_value(report).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn run_agent_reconciliation(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || run_agent_reconciliation_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

/// Contract v18 Doctor rule: flag enabled GitHub event routines lacking a bound workspace/repo root.
fn check_github_event_routine_hygiene(routine_snapshot: &[Value]) -> Vec<DoctorFinding> {
    let mut findings = Vec::new();
    for r in routine_snapshot {
        let enabled = r.get("enabled").and_then(Value::as_bool).unwrap_or(false);
        if !enabled {
            continue;
        }
        let trigger_kind = r
            .get("cadence")
            .and_then(|c| c.get("kind"))
            .and_then(Value::as_str)
            .or_else(|| r.get("triggerType").and_then(Value::as_str))
            .unwrap_or("");
        if trigger_kind != "event" {
            continue;
        }
        let event_kind = r
            .get("cadence")
            .and_then(|c| c.get("eventKind"))
            .and_then(Value::as_str)
            .or_else(|| r.get("eventKind").and_then(Value::as_str))
            .unwrap_or("");
        let is_github_event = event_kind.starts_with("github_")
            || event_kind.starts_with("on_github_");
        if !is_github_event {
            continue;
        }
        let has_workspace = r
            .get("workspaceId")
            .and_then(Value::as_str)
            .is_some_and(|w| !w.trim().is_empty());
        if has_workspace {
            continue;
        }
        let r_id = r.get("id").and_then(Value::as_str).unwrap_or("unknown");
        let r_name = r
            .get("name")
            .and_then(Value::as_str)
            .unwrap_or("Unnamed routine");
        let agent_id = r
            .get("agentId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned);
        findings.push(DoctorFinding {
            severity: "warning".to_string(),
            code: "github_event_routine_hygiene".to_string(),
            agent_id,
            agent_name: None,
            message: format!(
                "Enabled GitHub event routine '{r_name}' ({r_id}, event '{event_kind}') has no bound workspaceId/repo root."
            ),
            auto_fixable: false,
        });
    }
    findings
}

#[cfg(test)]
#[path = "agent_reconcile_tests.rs"]
mod tests;
