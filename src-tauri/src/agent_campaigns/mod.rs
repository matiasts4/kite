pub mod debate;
mod guards;
pub mod media;
pub mod quota_guard;
pub mod runner;
mod workspace_bridge;

use guards::{
    check_campaign_automations_enabled, check_campaign_node_automations_allowed,
    ensure_estop_inactive,
};
pub use guards::is_system_pause_reason;

pub use runner::{
    auto_resume_scheduled_campaigns_in_conn_at, maybe_auto_resume_scheduled_campaigns,
    start_campaign_scheduler,
};

use crate::persist::{body, db_connection};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn default_forbidden_zones() -> Vec<String> {
    vec![
        "src/components/TitleBar.tsx".to_string(),
        "git push / auto-merge to protected branches".to_string(),
    ]
}

fn default_target_min() -> u32 {
    2
}
fn default_target_max() -> u32 {
    4
}
fn default_focus_status() -> String {
    "queued".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FocusReference {
    pub label: String,
    pub url_or_path: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FocusCharter {
    #[serde(default)]
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub goal: String,
    #[serde(default)]
    pub scope_paths: Vec<String>,
    #[serde(default)]
    pub odd_filters: Vec<String>,
    #[serde(default = "default_target_min")]
    pub target_slices_min: u32,
    #[serde(default = "default_target_max")]
    pub target_slices_max: u32,
    #[serde(default = "default_forbidden_zones")]
    pub forbidden_zones: Vec<String>,
    #[serde(default)]
    pub priority: i32,
    #[serde(default = "default_focus_status")]
    pub status: String,
    #[serde(default)]
    pub completed_slices: u32,
    #[serde(default)]
    pub execution_mode: Option<String>,
    #[serde(default)]
    pub references: Vec<FocusReference>,
}

fn default_warn_pct() -> f64 {
    15.0
}
fn default_pause_pct() -> f64 {
    20.0
}
fn default_fallback_slices() -> u32 {
    8
}
fn default_max_failures() -> u32 {
    3
}
fn default_debate_mode() -> String {
    "adaptive".to_string()
}
fn default_max_refinement_passes() -> u32 {
    3
}
fn default_refinement_pass() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CampaignQuotaPolicy {
    #[serde(default = "default_warn_pct")]
    pub weekly_warn_percent: f64,
    #[serde(default = "default_pause_pct")]
    pub weekly_pause_percent: f64,
    #[serde(default)]
    pub min_weekly_remaining_floor: Option<f64>,
    #[serde(default = "default_fallback_slices")]
    pub fallback_max_slices_per_cycle: u32,
    #[serde(default = "default_max_failures")]
    pub max_consecutive_failures: u32,
    #[serde(default)]
    pub active_window_start_hour: Option<u8>,
    #[serde(default)]
    pub active_window_end_hour: Option<u8>,
    #[serde(default)]
    pub utc_offset_minutes: i32,
}

impl Default for CampaignQuotaPolicy {
    fn default() -> Self {
        Self {
            weekly_warn_percent: default_warn_pct(),
            weekly_pause_percent: default_pause_pct(),
            min_weekly_remaining_floor: None,
            fallback_max_slices_per_cycle: default_fallback_slices(),
            max_consecutive_failures: default_max_failures(),
            active_window_start_hour: None,
            active_window_end_hour: None,
            utc_offset_minutes: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CampaignQuotaSnapshot {
    pub provider_id: String,
    #[serde(default)]
    pub window_name: Option<String>,
    #[serde(default)]
    pub baseline_usage_percent: f64,
    #[serde(default)]
    pub current_usage_percent: f64,
    #[serde(default)]
    pub delta_percent: f64,
    #[serde(default)]
    pub resets_at: Option<String>,
    #[serde(default)]
    pub fallback_active: bool,
    #[serde(default)]
    pub slices_in_cycle: u32,
    #[serde(default)]
    pub warned: bool,
    #[serde(default)]
    pub account_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TasteRejection {
    pub title: String,
    pub reason: String,
    pub source: String,
    pub recorded_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct EvolutionCampaign {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub goal: Option<String>,
    pub agent_id: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub budget_policy: Option<crate::remote::budgets::UnattendedBudgetPolicy>,
    #[serde(default = "default_execution_mode")]
    pub execution_mode: String,
    #[serde(default = "default_debate_mode")]
    pub debate_mode: String,
    #[serde(default)]
    pub require_visual_pair: bool,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default = "default_max_refinement_passes")]
    pub max_refinement_passes: u32,
    #[serde(default = "default_campaign_status")]
    pub status: String,
    #[serde(default)]
    pub pause_reason: Option<String>,
    #[serde(default)]
    pub current_focus_id: Option<String>,
    #[serde(default = "default_stage")]
    pub current_stage: String,
    #[serde(default)]
    pub current_slice_id: Option<String>,
    #[serde(default)]
    pub consecutive_failures: u32,
    #[serde(default)]
    pub quota_policy: CampaignQuotaPolicy,
    #[serde(default)]
    pub quota_snapshot: Option<CampaignQuotaSnapshot>,
    #[serde(default)]
    pub focuses: Vec<FocusCharter>,
    #[serde(default)]
    pub taste_rejections: Vec<TasteRejection>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

fn default_campaign_status() -> String {
    "idle".to_string()
}
fn default_execution_mode() -> String {
    "autonomous".to_string()
}
fn default_stage() -> String {
    "idle".to_string()
}

pub fn normalize_execution_mode(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "propose_first" | "propose-first" | "approval" | "propose" => "propose_first",
        _ => "autonomous",
    }
}

pub fn normalize_debate_mode(raw: &str) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "always" => "always",
        "skip" | "none" | "off" => "skip",
        _ => "adaptive",
    }
}

/// Resolves the default campaign owner agent ID directly from `conn` without
/// re-acquiring `db_connection()` or `persist::agents()` (deadlock-safe inside
/// any `*_in_conn` helper).
pub fn resolve_default_campaign_agent_id_in_conn(
    conn: &Connection,
    requested: Option<&str>,
) -> String {
    if let Some(id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    if let Ok(mut stmt) = conn.prepare(
        "SELECT id, name, template_id FROM agents ORDER BY sort_order ASC, rowid ASC",
    ) {
        let rows: Vec<(String, String, Option<String>)> = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1).unwrap_or_default(),
                    row.get::<_, Option<String>>(2).unwrap_or(None),
                ))
            })
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .collect();
        if let Some((evo_id, _, _)) = rows.iter().find(|(id, name, template_id)| {
            id == "evolution-architect"
                || name.eq_ignore_ascii_case("Evolution Architect")
                || template_id.as_deref() == Some("evolution-architect")
        }) {
            return evo_id.clone();
        }
        if let Some((first_id, _, _)) = rows.first() {
            return first_id.clone();
        }
    }
    "evolution-architect".to_string()
}

/// Resolves the default campaign owner agent ID when the caller does NOT hold
/// `db_connection()`. Prefer [`resolve_default_campaign_agent_id_in_conn`]
/// whenever a `&Connection` is already available.
pub fn resolve_default_campaign_agent_id(requested: Option<&str>) -> String {
    if let Some(id) = requested.map(str::trim).filter(|s| !s.is_empty()) {
        return id.to_string();
    }
    if let Ok(conn) = db_connection().lock() {
        return resolve_default_campaign_agent_id_in_conn(&conn, None);
    }
    "evolution-architect".to_string()
}

pub fn effective_execution_mode(
    campaign: &EvolutionCampaign,
    focus: &FocusCharter,
) -> &'static str {
    if let Some(ref raw) = focus.execution_mode {
        if !raw.trim().is_empty() {
            return normalize_execution_mode(raw);
        }
    }
    normalize_execution_mode(&campaign.execution_mode)
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DebateJudgeVerdict {
    pub judge_role: String,
    pub verdict: String,
    pub confidence: f64,
    pub rationale: String,
    #[serde(default)]
    pub blocking_objections: Vec<String>,
    #[serde(default)]
    pub required_guards: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DebateRecord {
    pub id: String,
    pub campaign_id: String,
    pub slice_id: String,
    pub proposal_title: String,
    pub round: u32,
    pub judges: Vec<DebateJudgeVerdict>,
    pub final_decision: String,
    pub created_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceArtifact {
    pub kind: String,
    pub label: String,
    pub path: String,
    #[serde(default)]
    pub viewport: Option<String>,
    #[serde(default)]
    pub phase: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceBundle {
    #[serde(default)]
    pub odd_path: Option<String>,
    #[serde(default)]
    pub branch_name: Option<String>,
    #[serde(default)]
    pub merged_branch: Option<String>,
    #[serde(default)]
    pub commit_sha: Option<String>,
    #[serde(default)]
    pub diff_stat: Option<String>,
    pub gate_verdict: String,
    pub tier: String,
    #[serde(default)]
    pub verifier_verdict: Option<String>,
    #[serde(default)]
    pub test_summary: Option<String>,
    #[serde(default)]
    pub artifacts: Vec<EvidenceArtifact>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RefinementPassRecord {
    pub pass: u32,
    pub phase: String,
    pub verdict: String,
    #[serde(default)]
    pub quality_score: Option<u8>,
    #[serde(default)]
    pub findings: Vec<String>,
    #[serde(default)]
    pub summary: Option<String>,
    pub recorded_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CampaignSlice {
    pub id: String,
    pub campaign_id: String,
    pub focus_id: String,
    pub title: String,
    #[serde(default)]
    pub summary: String,
    pub status: String,
    #[serde(default)]
    pub branch_name: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_tx_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_backend: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_env: Option<std::collections::BTreeMap<String, String>>,
    #[serde(default)]
    pub odd_path: Option<String>,
    #[serde(default)]
    pub debate_id: Option<String>,
    #[serde(default)]
    pub debate: Option<DebateRecord>,
    #[serde(default)]
    pub evidence: Option<EvidenceBundle>,
    #[serde(default)]
    pub proposal: Option<debate::CandidateProposal>,
    #[serde(default)]
    pub required_guards: Vec<String>,
    #[serde(default)]
    pub needs_you_item_id: Option<String>,
    #[serde(default)]
    pub needs_you_question: Option<String>,
    #[serde(default)]
    pub active_thread_id: Option<String>,
    #[serde(default)]
    pub review_note: Option<String>,
    #[serde(default = "default_refinement_pass")]
    pub refinement_pass: u32,
    #[serde(default = "default_max_refinement_passes")]
    pub max_refinement_passes: u32,
    #[serde(default)]
    pub refinement_history: Vec<RefinementPassRecord>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

pub fn ensure_schema_on(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS agent_campaigns (
            id TEXT PRIMARY KEY,
            agent_id TEXT NOT NULL,
            status TEXT NOT NULL,
            data TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS campaign_focuses (
            id TEXT NOT NULL,
            campaign_id TEXT NOT NULL,
            priority INTEGER NOT NULL,
            status TEXT NOT NULL,
            data TEXT NOT NULL,
            PRIMARY KEY (campaign_id, id)
        );
        CREATE TABLE IF NOT EXISTS campaign_slices (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL,
            focus_id TEXT NOT NULL,
            status TEXT NOT NULL,
            data TEXT NOT NULL,
            updated_at INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS campaign_debates (
            id TEXT PRIMARY KEY,
            campaign_id TEXT NOT NULL,
            slice_id TEXT NOT NULL,
            final_decision TEXT NOT NULL,
            data TEXT NOT NULL,
            created_at INTEGER NOT NULL
        );",
    )
    .map_err(|e| format!("Failed to initialize campaign SQLite tables: {e}"))
}

pub fn upsert_campaign_in_conn(
    conn: &Connection,
    campaign: &EvolutionCampaign,
) -> Result<(), String> {
    ensure_schema_on(conn)?;
    let data = serde_json::to_string(campaign).map_err(|e| e.to_string())?;
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin campaign upsert transaction: {e}"))?;

    let res = (|| -> Result<(), String> {
        conn.execute(
            "INSERT INTO agent_campaigns (id, agent_id, status, data, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5)
             ON CONFLICT(id) DO UPDATE SET
                agent_id = excluded.agent_id,
                status = excluded.status,
                data = excluded.data,
                updated_at = excluded.updated_at",
            params![
                campaign.id,
                campaign.agent_id,
                campaign.status,
                data,
                campaign.updated_at_unix_ms
            ],
        )
        .map_err(|e| e.to_string())?;

        conn.execute(
            "DELETE FROM campaign_focuses WHERE campaign_id = ?1",
            params![campaign.id],
        )
        .map_err(|e| e.to_string())?;
        for focus in &campaign.focuses {
            let fdata = serde_json::to_string(focus).map_err(|e| e.to_string())?;
            conn.execute(
                "INSERT INTO campaign_focuses (id, campaign_id, priority, status, data)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![focus.id, campaign.id, focus.priority, focus.status, fdata],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(())
    })();

    match res {
        Ok(()) => conn
            .execute_batch("COMMIT;")
            .map_err(|e| format!("Failed to commit campaign upsert transaction: {e}")),
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn get_campaign_in_conn(
    conn: &Connection,
    campaign_id: &str,
) -> Result<Option<EvolutionCampaign>, String> {
    ensure_schema_on(conn)?;
    let mut stmt = conn
        .prepare("SELECT data FROM agent_campaigns WHERE id = ?1 LIMIT 1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![campaign_id]).map_err(|e| e.to_string())?;
    let Some(row) = rows.next().map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let text: String = row.get(0).map_err(|e| e.to_string())?;
    let mut parsed: EvolutionCampaign = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    parsed.node_id = normalize_campaign_node_id(parsed.node_id.as_deref());
    Ok(Some(parsed))
}

pub fn list_campaigns_in_conn(
    conn: &Connection,
    agent_id_filter: Option<&str>,
) -> Result<Vec<EvolutionCampaign>, String> {
    ensure_schema_on(conn)?;
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare("SELECT data FROM agent_campaigns ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let text = row.map_err(|e| e.to_string())?;
        if let Ok(mut c) = serde_json::from_str::<EvolutionCampaign>(&text) {
            c.node_id = normalize_campaign_node_id(c.node_id.as_deref());
            if agent_id_filter.map(|f| f == c.agent_id).unwrap_or(true) {
                out.push(c);
            }
        }
    }
    Ok(out)
}

pub fn delete_campaign_in_conn(conn: &Connection, campaign_id: &str) -> Result<(), String> {
    ensure_schema_on(conn)?;
    conn.execute_batch("BEGIN IMMEDIATE;")
        .map_err(|e| format!("Failed to begin campaign delete transaction: {e}"))?;
    let res = (|| -> Result<(), String> {
        for sql in [
            "DELETE FROM campaign_debates WHERE campaign_id = ?1",
            "DELETE FROM campaign_slices WHERE campaign_id = ?1",
            "DELETE FROM campaign_focuses WHERE campaign_id = ?1",
            "DELETE FROM agent_campaigns WHERE id = ?1",
        ] {
            conn.execute(sql, params![campaign_id])
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    })();
    match res {
        Ok(()) => conn
            .execute_batch("COMMIT;")
            .map_err(|e| format!("Failed to commit campaign delete transaction: {e}")),
        Err(err) => {
            let _ = conn.execute_batch("ROLLBACK;");
            Err(err)
        }
    }
}

pub fn upsert_slice_in_conn(conn: &Connection, slice: &CampaignSlice) -> Result<(), String> {
    ensure_schema_on(conn)?;
    let data = serde_json::to_string(slice).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO campaign_slices (id, campaign_id, focus_id, status, data, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
            status = excluded.status,
            data = excluded.data,
            updated_at = excluded.updated_at",
        params![
            slice.id,
            slice.campaign_id,
            slice.focus_id,
            slice.status,
            data,
            slice.updated_at_unix_ms
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn upsert_debate_in_conn(conn: &Connection, debate: &DebateRecord) -> Result<(), String> {
    ensure_schema_on(conn)?;
    let data = serde_json::to_string(debate).map_err(|e| e.to_string())?;
    conn.execute(
        "INSERT INTO campaign_debates (id, campaign_id, slice_id, final_decision, data, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT(id) DO UPDATE SET
            final_decision = excluded.final_decision,
            data = excluded.data",
        params![
            debate.id,
            debate.campaign_id,
            debate.slice_id,
            debate.final_decision,
            data,
            debate.created_at_unix_ms
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

pub fn list_slices_in_conn(
    conn: &Connection,
    campaign_id: Option<&str>,
    status_filter: Option<&str>,
) -> Result<Vec<CampaignSlice>, String> {
    ensure_schema_on(conn)?;
    let mut out = Vec::new();
    let mut stmt = conn
        .prepare("SELECT data FROM campaign_slices ORDER BY updated_at DESC")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    for row in rows {
        let text = row.map_err(|e| e.to_string())?;
        if let Ok(s) = serde_json::from_str::<CampaignSlice>(&text) {
            if campaign_id.map(|cid| cid == s.campaign_id).unwrap_or(true)
                && status_filter
                    .filter(|st| *st != "all")
                    .map(|st| st == s.status)
                    .unwrap_or(true)
            {
                out.push(s);
            }
        }
    }
    Ok(out)
}

pub fn get_slice_in_conn(
    conn: &Connection,
    slice_id: &str,
) -> Result<Option<CampaignSlice>, String> {
    ensure_schema_on(conn)?;
    let mut stmt = conn
        .prepare("SELECT data FROM campaign_slices WHERE id = ?1 LIMIT 1")
        .map_err(|e| e.to_string())?;
    let mut rows = stmt.query(params![slice_id]).map_err(|e| e.to_string())?;
    let Some(row) = rows.next().map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let text: String = row.get(0).map_err(|e| e.to_string())?;
    let parsed: CampaignSlice = serde_json::from_str(&text).map_err(|e| e.to_string())?;
    Ok(Some(parsed))
}

/// Pauses stale `"running"` campaigns left behind after an unclean app shutdown,
/// preserving exact stage checkpoints so the user can resume cleanly, and recovers
/// orphaned in-flight slices (`debating`, `building`, `verifying`) into `needs_you`.
pub fn reconcile_interrupted_campaigns_in_conn(conn: &Connection) -> Result<usize, String> {
    let mut campaigns = list_campaigns_in_conn(conn, None)?;
    let mut count = 0usize;
    let now = now_ms();
    for c in campaigns.iter_mut() {
        if c.status == "running" {
            c.status = "paused".to_string();
            c.current_stage = default_stage();
            c.current_slice_id = None;
            c.pause_reason = Some(
                "Interrupted by app restart — stage checkpoint preserved; ready to resume."
                    .to_string(),
            );
            c.updated_at_unix_ms = now;
            upsert_campaign_in_conn(conn, c)?;
            count += 1;
        }
    }
    let mut slices = list_slices_in_conn(conn, None, None)?;
    for s in slices.iter_mut() {
        if matches!(s.status.as_str(), "debating" | "building" | "verifying") {
            let prev_stage = s.status.clone();
            let diag = format!(
                "Interrupted by app restart during {prev_stage}. Retry or discard this slice."
            );
            s.status = "needs_you".to_string();
            s.active_thread_id = None;
            s.needs_you_question = Some(diag.clone());
            s.review_note = Some(diag);
            s.updated_at_unix_ms = now;
            upsert_slice_in_conn(conn, s)?;
        }
    }
    Ok(count)
}

pub fn reconcile_interrupted_campaigns() {
    let reconciled = if let Ok(conn) = db_connection().lock() {
        reconcile_interrupted_campaigns_in_conn(&conn).unwrap_or(0)
    } else {
        0
    };
    if reconciled > 0 {
        emit_campaigns_changed("");
    }
    runner::start_campaign_scheduler();
}

pub fn emit_campaigns_changed(campaign_id: &str) {
    if let Some(app) = crate::get_app_handle() {
        use tauri::Emitter;
        let _ = app.emit(
            "kite:agent-campaigns-changed",
            json!({ "campaignId": campaign_id }),
        );
    }
    crate::remote::publish_remote_event(
        "campaign.updated",
        json!({ "campaignId": campaign_id }),
    );
}

fn req_str(req: &Value, camel: &str, snake: &str) -> Option<String> {
    req.get(camel)
        .or_else(|| req.get(snake))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct SaveCampaignPayload {
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    goal: Option<String>,
    #[serde(default, alias = "agent_id")]
    agent_id: Option<String>,
    #[serde(default, alias = "workspace_id")]
    workspace_id: Option<String>,
    #[serde(default, alias = "node_id")]
    node_id: Option<String>,
    #[serde(default, alias = "budget_policy")]
    budget_policy: Option<crate::remote::budgets::UnattendedBudgetPolicy>,
    #[serde(default, alias = "execution_mode")]
    execution_mode: Option<String>,
    #[serde(default, alias = "debate_mode")]
    debate_mode: Option<String>,
    #[serde(default, alias = "require_visual_pair")]
    require_visual_pair: Option<bool>,
    #[serde(default, alias = "dry_run")]
    dry_run: Option<bool>,
    #[serde(default, alias = "max_refinement_passes")]
    max_refinement_passes: Option<u32>,
    #[serde(default, alias = "quota_policy")]
    quota_policy: Option<CampaignQuotaPolicy>,
    #[serde(default)]
    focuses: Vec<FocusCharter>,
}

fn clean_opt_str(raw: Option<String>) -> Option<String> {
    raw.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

pub(crate) fn normalize_campaign_node_id(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn is_local_absolute_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let low = trimmed.to_ascii_lowercase();
    if low.starts_with("http://") || low.starts_with("https://") {
        return false;
    }
    let bytes = trimmed.as_bytes();
    let has_drive_prefix =
        bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':';
    has_drive_prefix
        || trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.starts_with("~/")
        || trimmed.starts_with("~\\")
        || low.starts_with("file://")
}

fn is_local_workspace_id_path(raw: &str) -> bool {
    let trimmed = raw.trim();
    is_local_absolute_path(trimmed) || trimmed.contains('/') || trimmed.contains('\\')
}

fn sanitize_campaign_for_remote(campaign: &EvolutionCampaign) -> EvolutionCampaign {
    let mut sanitized = campaign.clone();
    // Clear node_id on the remote payload so the target node runs it locally instead of re-forwarding.
    sanitized.node_id = None;
    sanitized.workspace_id = sanitized
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !is_local_workspace_id_path(s))
        .map(str::to_string);
    for focus in &mut sanitized.focuses {
        focus
            .scope_paths
            .retain(|p| !p.trim().is_empty() && !is_local_absolute_path(p));
        focus
            .forbidden_zones
            .retain(|p| !p.trim().is_empty() && !is_local_absolute_path(p));
        focus
            .references
            .retain(|r| !r.url_or_path.trim().is_empty() && !is_local_absolute_path(&r.url_or_path));
    }
    sanitized
}

fn run_async_bridge<F, T>(fut: F) -> Result<T, String>
where
    F: std::future::Future<Output = Result<T, String>> + Send + 'static,
    T: Send + 'static,
{
    if let Ok(handle) = tokio::runtime::Handle::try_current() {
        if handle.runtime_flavor() == tokio::runtime::RuntimeFlavor::MultiThread {
            return tokio::task::block_in_place(|| handle.block_on(fut));
        }
        return std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| format!("Failed to initialize async runtime: {e}"))?
                .block_on(fut)
        })
        .join()
        .map_err(|_| "Remote campaign dispatch thread panicked.".to_string())?;
    }
    if let Ok(rt) = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        rt.block_on(fut)
    } else {
        tauri::async_runtime::block_on(fut)
    }
}

/// Dispatches a campaign to a remote node (`campaign.save` + `campaign.start`) through an
/// injectable RPC caller, stripping local filesystem paths from the transmitted payload.
pub(crate) fn dispatch_campaign_to_remote_node_with<F>(
    node_id: &str,
    campaign: &EvolutionCampaign,
    mut rpc_caller: F,
) -> Result<Value, String>
where
    F: FnMut(&str, &str, Value) -> Result<Value, String>,
{
    let trimmed_node = normalize_campaign_node_id(Some(node_id))
        .ok_or_else(|| "Remote node ID is required for remote campaign dispatch.".to_string())?;
    let sanitized = sanitize_campaign_for_remote(campaign);
    let save_params = json!({ "campaign": sanitized });
    let _ = rpc_caller(&trimmed_node, "campaign.save", save_params)?;
    rpc_caller(
        &trimmed_node,
        "campaign.start",
        json!({ "campaignId": campaign.id }),
    )
}

fn call_remote_node_rpc(nid: &str, method: &str, params: Value) -> Result<Value, String> {
    let nid_owned = nid.to_string();
    let method_owned = method.to_string();
    run_async_bridge(async move {
        crate::remote::client::default_store()
            .call_node_rpc(nid_owned, method_owned, Some(params))
            .await
    })
}

#[allow(dead_code)]
pub(crate) fn dispatch_campaign_to_remote_node(
    node_id: &str,
    campaign: &EvolutionCampaign,
) -> Result<Value, String> {
    dispatch_campaign_to_remote_node_with(node_id, campaign, call_remote_node_rpc)
}

fn derive_campaign_name_from_goal(goal: &str) -> String {
    let first_line = goal.lines().next().unwrap_or(goal).trim();
    let mut chars = first_line.chars();
    let truncated: String = chars.by_ref().take(60).collect();
    if chars.next().is_some() {
        format!("{}...", truncated.trim_end())
    } else {
        truncated
    }
}

fn normalize_focus_charter(f: &mut FocusCharter, default_priority: i32) -> Result<(), String> {
    if f.id.trim().is_empty() {
        f.id = format!("focus-{}", &Uuid::new_v4().simple().to_string()[..8]);
    }
    if f.title.trim().is_empty() {
        return Err("Every Focus Charter requires a title.".to_string());
    }
    if f.target_slices_max < f.target_slices_min {
        f.target_slices_max = f.target_slices_min;
    }
    if f.forbidden_zones.is_empty() {
        f.forbidden_zones = default_forbidden_zones();
    }
    if f.priority == 0 {
        f.priority = default_priority;
    }
    if let Some(ref mode) = f.execution_mode {
        let trimmed = mode.trim();
        f.execution_mode = if trimmed.is_empty() {
            None
        } else {
            Some(normalize_execution_mode(trimmed).to_string())
        };
    }
    f.references
        .retain(|r| !r.label.trim().is_empty() && !r.url_or_path.trim().is_empty());
    Ok(())
}

pub fn save_campaign_in_conn(conn: &Connection, req: &Value) -> Result<EvolutionCampaign, String> {
    let raw = req.get("campaign").unwrap_or(req);
    let payload: SaveCampaignPayload =
        serde_json::from_value(raw.clone()).map_err(|e| format!("Invalid campaign payload: {e}"))?;

    let now = now_ms();
    let existing = payload
        .id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|id| get_campaign_in_conn(conn, id).ok().flatten());

    let goal = clean_opt_str(payload.goal).or_else(|| existing.as_ref().and_then(|c| c.goal.clone()));
    let name = clean_opt_str(payload.name)
        .or_else(|| goal.as_deref().map(derive_campaign_name_from_goal))
        .ok_or_else(|| "Campaign name or goal is required.".to_string())?;

    let agent_id = resolve_default_campaign_agent_id_in_conn(
        conn,
        payload
            .agent_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| existing.as_ref().map(|c| c.agent_id.as_str())),
    );

    let mut focuses = payload.focuses;
    if focuses.is_empty() {
        if let Some(ref ex) = existing {
            if !ex.focuses.is_empty() {
                focuses = ex.focuses.clone();
            }
        }
    }
    if focuses.is_empty() {
        let focus_goal = goal.clone().unwrap_or_else(|| name.clone());
        focuses.push(FocusCharter {
            id: format!("focus-{}", &Uuid::new_v4().simple().to_string()[..8]),
            title: derive_campaign_name_from_goal(&focus_goal),
            goal: focus_goal,
            scope_paths: Vec::new(),
            odd_filters: Vec::new(),
            target_slices_min: 1,
            target_slices_max: 4,
            forbidden_zones: default_forbidden_zones(),
            priority: 1,
            status: default_focus_status(),
            completed_slices: 0,
            execution_mode: None,
            references: Vec::new(),
        });
    }

    for (idx, f) in focuses.iter_mut().enumerate() {
        normalize_focus_charter(f, (idx + 1) as i32)?;
    }

    let execution_mode = payload
        .execution_mode
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| normalize_execution_mode(s).to_string())
        .or_else(|| existing.as_ref().map(|c| normalize_execution_mode(&c.execution_mode).to_string()))
        .unwrap_or_else(default_execution_mode);

    let debate_mode = payload
        .debate_mode
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| normalize_debate_mode(s).to_string())
        .or_else(|| existing.as_ref().map(|c| normalize_debate_mode(&c.debate_mode).to_string()))
        .unwrap_or_else(default_debate_mode);

    let has_node_id_field = raw.get("nodeId").is_some() || raw.get("node_id").is_some();
    let node_id = if has_node_id_field {
        normalize_campaign_node_id(payload.node_id.as_deref())
    } else {
        existing
            .as_ref()
            .and_then(|c| normalize_campaign_node_id(c.node_id.as_deref()))
    };

    let has_budget_policy_field =
        raw.get("budgetPolicy").is_some() || raw.get("budget_policy").is_some();
    let budget_policy = if has_budget_policy_field {
        payload.budget_policy
    } else {
        existing.as_ref().and_then(|c| c.budget_policy.clone())
    };

    let campaign = EvolutionCampaign {
        id: existing
            .as_ref()
            .map(|c| c.id.clone())
            .unwrap_or_else(|| format!("camp-{}", &Uuid::new_v4().simple().to_string()[..8])),
        name,
        goal,
        agent_id,
        workspace_id: clean_opt_str(payload.workspace_id)
            .or_else(|| existing.as_ref().and_then(|c| c.workspace_id.clone())),
        node_id,
        budget_policy,
        execution_mode,
        debate_mode,
        require_visual_pair: payload
            .require_visual_pair
            .or_else(|| existing.as_ref().map(|c| c.require_visual_pair))
            .unwrap_or(false),
        dry_run: payload
            .dry_run
            .or_else(|| existing.as_ref().map(|c| c.dry_run))
            .unwrap_or(false),
        max_refinement_passes: payload
            .max_refinement_passes
            .or_else(|| existing.as_ref().map(|c| c.max_refinement_passes))
            .unwrap_or_else(default_max_refinement_passes)
            .clamp(1, 5),
        status: existing
            .as_ref()
            .map(|c| c.status.clone())
            .unwrap_or_else(default_campaign_status),
        pause_reason: existing.as_ref().and_then(|c| c.pause_reason.clone()),
        current_focus_id: existing.as_ref().and_then(|c| c.current_focus_id.clone()),
        current_stage: existing
            .as_ref()
            .map(|c| c.current_stage.clone())
            .unwrap_or_else(default_stage),
        current_slice_id: existing.as_ref().and_then(|c| c.current_slice_id.clone()),
        consecutive_failures: existing.as_ref().map(|c| c.consecutive_failures).unwrap_or(0),
        quota_policy: payload
            .quota_policy
            .or_else(|| existing.as_ref().map(|c| c.quota_policy.clone()))
            .unwrap_or_default(),
        quota_snapshot: existing.as_ref().and_then(|c| c.quota_snapshot.clone()),
        focuses,
        taste_rejections: existing
            .as_ref()
            .map(|c| c.taste_rejections.clone())
            .unwrap_or_default(),
        created_at_unix_ms: existing.as_ref().map(|c| c.created_at_unix_ms).unwrap_or(now),
        updated_at_unix_ms: now,
    };

    upsert_campaign_in_conn(conn, &campaign)?;
    Ok(campaign)
}

pub fn build_digest_in_conn(conn: &Connection, campaign_id: Option<&str>) -> Result<Value, String> {
    let campaigns = list_campaigns_in_conn(conn, None)?;
    let slices = list_slices_in_conn(conn, campaign_id, None)?;
    let ready: Vec<CampaignSlice> = slices
        .iter()
        .filter(|s| s.status == "ready_for_review")
        .cloned()
        .collect();
    let awaiting: Vec<CampaignSlice> = slices
        .iter()
        .filter(|s| s.status == "awaiting_approval")
        .cloned()
        .collect();
    let needs_you: Vec<CampaignSlice> = slices
        .iter()
        .filter(|s| s.status == "needs_you")
        .cloned()
        .collect();
    let debate_rejected_count = slices
        .iter()
        .filter(|s| s.status == "debate_rejected")
        .count();
    Ok(json!({
        "readyForReviewCount": ready.len(),
        "awaitingApprovalCount": awaiting.len(),
        "needsYouCount": needs_you.len(),
        "debateRejectedCount": debate_rejected_count,
        "readySlices": ready,
        "awaitingApprovalSlices": awaiting,
        "campaignsCount": campaigns.len(),
    }))
}

pub fn approve_proposal_in_conn(conn: &Connection, slice_id: &str) -> Result<CampaignSlice, String> {
    let mut slice = get_slice_in_conn(conn, slice_id)?
        .ok_or_else(|| "Campaign slice not found.".to_string())?;
    if slice.status != "awaiting_approval" {
        return Err(format!(
            "Slice '{}' is '{}' (expected 'awaiting_approval').",
            slice.title, slice.status
        ));
    }
    slice.status = "approved_for_build".to_string();
    slice.updated_at_unix_ms = now_ms();
    upsert_slice_in_conn(conn, &slice)?;
    Ok(slice)
}

pub fn accept_slice_with_repo(
    conn: &Connection,
    slice_id: &str,
    repo_root: Option<&Path>,
) -> Result<CampaignSlice, String> {
    accept_slice_with_repo_target(conn, slice_id, repo_root, "auto")
}

pub fn accept_slice_with_repo_target(
    conn: &Connection,
    slice_id: &str,
    repo_root: Option<&Path>,
    merge_target: &str,
) -> Result<CampaignSlice, String> {
    let mut slice = get_slice_in_conn(conn, slice_id)?
        .ok_or_else(|| "Campaign slice not found.".to_string())?;
    let is_kitespace = workspace_bridge::slice_uses_kitespace(&slice);
    let branch = slice
        .branch_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    if !is_kitespace && branch.is_none() {
        return Err("Slice has no campaign branch to merge.".to_string());
    }
    let root = repo_root.ok_or_else(|| {
        "Workspace repository root not found for slice merge.".to_string()
    })?;
    let target = match merge_target.trim().to_ascii_lowercase().as_str() {
        "" | "auto" => "auto",
        "current" => "current",
        "integration" => "integration",
        other => {
            return Err(format!(
                "Unsupported mergeTarget '{other}'. Expected 'auto', 'current', or 'integration'."
            ))
        }
    };
    let use_integration = match target {
        "current" => false,
        "integration" => true,
        _ => crate::chat::subagents::is_working_tree_dirty(root)?,
    };
    let (merge_sha, merged_branch, auto_note) = if is_kitespace {
        workspace_bridge::land_kitespace_campaign_slice(root, &slice, target, use_integration)?
    } else {
        let branch = branch.as_deref().unwrap_or_default();
        if use_integration {
            let res = crate::chat::subagents::merge_campaign_branch_into_integration(
                root,
                &slice.id,
                branch,
            )?;
            if !res.merged {
                return Err(res.message);
            }
            let sha = res.merge_commit_sha.unwrap_or_default();
            let short_sha = if sha.len() > 8 { &sha[..8] } else { sha.as_str() };
            let note = if target == "auto" {
                Some(format!(
                    "Merged into kite/integration ({short_sha}) because main checkout had uncommitted changes."
                ))
            } else {
                Some(format!("Merged into kite/integration ({short_sha})."))
            };
            (sha, Some(res.integration_branch), note)
        } else {
            let sha = crate::chat::subagents::merge_campaign_branch_into_current(root, branch)?;
            (sha, None, None)
        }
    };
    if !is_kitespace {
        workspace_bridge::release_campaign_slice_workspace(root, &slice, false);
        if let Some(ref b) = branch {
            let _ = crate::chat::subagents::delete_campaign_branch(root, b);
        }
    }
    if let Some(ev) = slice.evidence.as_mut() {
        if !merge_sha.is_empty() {
            ev.commit_sha = Some(merge_sha);
        }
        if let Some(mb) = merged_branch {
            ev.merged_branch = Some(mb);
        }
    }
    if let Some(note) = auto_note {
        slice.review_note = Some(note);
    }
    slice.worktree_path = None;
    slice.workspace_tx_id = None;
    slice.status = "accepted".to_string();
    slice.updated_at_unix_ms = now_ms();
    upsert_slice_in_conn(conn, &slice)?;
    Ok(slice)
}

pub fn reject_slice_with_repo(
    conn: &Connection,
    slice_id: &str,
    reason: &str,
    repo_root: Option<&Path>,
    suggestions_root: Option<&Path>,
) -> Result<CampaignSlice, String> {
    let mut slice = get_slice_in_conn(conn, slice_id)?
        .ok_or_else(|| "Campaign slice not found.".to_string())?;
    if let Some(root) = repo_root {
        workspace_bridge::release_campaign_slice_workspace(root, &slice, true);
        if slice.workspace_backend.as_deref() != Some("kite_space") {
            if let Some(branch) = slice.branch_name.as_deref() {
                let _ = crate::chat::subagents::delete_campaign_branch(root, branch);
            }
        }
    }

    let clean_reason = if reason.trim().is_empty() {
        "Rejected by user in morning review".to_string()
    } else {
        reason.trim().to_string()
    };
    let now = now_ms();
    slice.worktree_path = None;
    slice.workspace_tx_id = None;
    slice.status = "rejected".to_string();
    slice.review_note = Some(clean_reason.clone());
    slice.updated_at_unix_ms = now;
    upsert_slice_in_conn(conn, &slice)?;

    if let Some(mut campaign) = get_campaign_in_conn(conn, &slice.campaign_id)? {
        let norm = debate::normalize_title(&slice.title);
        if !campaign
            .taste_rejections
            .iter()
            .any(|r| debate::normalize_title(&r.title) == norm)
        {
            campaign.taste_rejections.push(TasteRejection {
                title: slice.title.clone(),
                reason: clean_reason,
                source: "user".to_string(),
                recorded_at_unix_ms: now,
            });
            campaign.updated_at_unix_ms = now;
            upsert_campaign_in_conn(conn, &campaign)?;
        }
        if let Some(sroot) = suggestions_root {
            let _ = crate::agent_suggestions::record_dismissed_suggestion_title_at(
                sroot,
                &campaign.agent_id,
                &slice.title,
            );
        }
    }
    Ok(slice)
}

pub(crate) fn list_agent_campaigns_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let agent_id = req_str(&req, "agentId", "agent_id");
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    let campaigns = list_campaigns_in_conn(&conn, agent_id.as_deref())?;
    Ok(json!({ "campaigns": campaigns }))
}

#[tauri::command]
pub async fn list_agent_campaigns(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_agent_campaigns_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub fn save_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    if req.get("nodeId").is_some() || req.get("node_id").is_some() {
        let requested_node = req
            .get("nodeId")
            .or_else(|| req.get("node_id"))
            .and_then(Value::as_str);
        check_campaign_node_automations_allowed(requested_node)?;
    }
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        if let Some(existing_id) = req_str(&req, "id", "id") {
            if let Some(existing) = get_campaign_in_conn(&conn, &existing_id)? {
                if existing.status == "running"
                    && req.get("nodeId").is_none()
                    && req.get("node_id").is_none()
                {
                    check_campaign_node_automations_allowed(existing.node_id.as_deref())?;
                }
            }
        }
        save_campaign_in_conn(&conn, &req)?
    };
    emit_campaigns_changed(&campaign.id);
    Ok(json!({ "campaign": campaign }))
}

#[tauri::command]
pub fn delete_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .or_else(|| req_str(&req, "id", "id"))
        .ok_or_else(|| "campaignId is required.".to_string())?;
    runner::signal_stop_campaign(&cid);

    let (ws_id, slices) = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let ws = get_campaign_in_conn(&conn, &cid)?
            .and_then(|c| c.workspace_id);
        let slices = list_slices_in_conn(&conn, Some(&cid), None)?;
        (ws, slices)
    };

    if let Some(root) = ws_id
        .as_deref()
        .and_then(|ws| crate::agent_playbooks::resolve_workspace_dir(Some(ws)))
        .and_then(|dir| crate::chat::subagents::resolve_git_repo_root(&dir))
    {
        for s in &slices {
            workspace_bridge::release_campaign_slice_workspace(&root, s, true);
            if s.workspace_backend.as_deref() != Some("kite_space") {
                if let Some(branch) = s.branch_name.as_deref() {
                    if branch.starts_with("auto/evolve-") {
                        let _ = crate::chat::subagents::delete_campaign_branch(&root, branch);
                    }
                }
            }
        }
    }

    {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        delete_campaign_in_conn(&conn, &cid)?;
    }
    emit_campaigns_changed(&cid);
    Ok(json!({ "deleted": true, "campaignId": cid }))
}

fn resolve_campaign_trip_reason(
    outcome: &crate::remote::budgets::BudgetCheckOutcome,
    policy: &crate::remote::budgets::UnattendedBudgetPolicy,
) -> crate::remote::budgets::BudgetTripReason {
    outcome.reason.clone().unwrap_or_else(|| {
        crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped {
            consecutive_failures: outcome.state.consecutive_failures.max(1),
            threshold: policy.circuit_breaker_threshold.max(1),
            signature: outcome
                .state
                .pause_reason
                .clone()
                .unwrap_or_else(|| "budget_or_breaker_paused".to_string()),
        }
    })
}

pub(crate) fn start_agent_campaign_with_store<L, S, F, N, LSpawn>(
    cid: &str,
    budget_store: &crate::remote::budgets::BudgetGuardStore,
    mut load_campaign: L,
    mut save_campaign: S,
    mut rpc_caller: F,
    mut emit_needs_you: N,
    mut spawn_local_loop: LSpawn,
) -> Result<Value, String>
where
    L: FnMut(&str) -> Result<Option<EvolutionCampaign>, String>,
    S: FnMut(&EvolutionCampaign) -> Result<(), String>,
    F: FnMut(&str, &str, Value) -> Result<Value, String>,
    N: FnMut(&str, &str, Option<&str>, &crate::remote::budgets::BudgetTripReason) -> Option<String>,
    LSpawn: FnMut(String),
{
    let mut campaign =
        load_campaign(cid)?.ok_or_else(|| "Campaign not found.".to_string())?;
    let node_id = normalize_campaign_node_id(campaign.node_id.as_deref());
    let policy = campaign.budget_policy.clone().unwrap_or_default();
    let scope_key = format!("campaign:{}", campaign.id);

    let pre = budget_store.check_before_run(&scope_key, node_id.as_deref(), &policy);
    if !pre.allowed {
        let reason = resolve_campaign_trip_reason(&pre, &policy);
        let pause_msg = reason.to_string();
        campaign.status = "paused".to_string();
        campaign.pause_reason = Some(pause_msg.clone());
        campaign.updated_at_unix_ms = now_ms();
        save_campaign(&campaign)?;
        let _ = emit_needs_you(&campaign.agent_id, &scope_key, node_id.as_deref(), &reason);
        return Err(pause_msg);
    }

    campaign.status = "running".to_string();
    campaign.pause_reason = None;
    campaign.consecutive_failures = 0;
    campaign.updated_at_unix_ms = now_ms();
    save_campaign(&campaign)?;

    if let Some(nid) = node_id {
        let started_timer = std::time::Instant::now();
        match dispatch_campaign_to_remote_node_with(&nid, &campaign, &mut rpc_caller) {
            Ok(remote_res) => {
                let tokens_used = remote_res
                    .get("tokensUsed")
                    .or_else(|| remote_res.get("tokens"))
                    .and_then(Value::as_u64)
                    .unwrap_or(0);
                let wall_secs = remote_res
                    .get("wallTimeSecs")
                    .or_else(|| remote_res.get("wallSecs"))
                    .and_then(Value::as_u64)
                    .unwrap_or_else(|| started_timer.elapsed().as_secs());
                let post = budget_store.record_run_outcome(
                    &scope_key,
                    Some(&nid),
                    tokens_used,
                    wall_secs,
                    None,
                    &policy,
                );
                if !post.allowed {
                    let reason = resolve_campaign_trip_reason(&post, &policy);
                    let pause_msg = reason.to_string();
                    campaign.status = "paused".to_string();
                    campaign.pause_reason = Some(pause_msg);
                    campaign.updated_at_unix_ms = now_ms();
                    save_campaign(&campaign)?;
                    let _ = emit_needs_you(&campaign.agent_id, &scope_key, Some(&nid), &reason);
                }
                return Ok(json!({ "campaign": campaign, "remoteResult": remote_res }));
            }
            Err(err_msg) => {
                let wall_secs = started_timer.elapsed().as_secs();
                let post = budget_store.record_run_outcome(
                    &scope_key,
                    Some(&nid),
                    0,
                    wall_secs,
                    Some(&err_msg),
                    &policy,
                );
                if !post.allowed {
                    let reason = resolve_campaign_trip_reason(&post, &policy);
                    let pause_msg = reason.to_string();
                    campaign.status = "paused".to_string();
                    campaign.pause_reason = Some(pause_msg.clone());
                    campaign.consecutive_failures = campaign.consecutive_failures.saturating_add(1);
                    campaign.updated_at_unix_ms = now_ms();
                    save_campaign(&campaign)?;
                    let _ = emit_needs_you(&campaign.agent_id, &scope_key, Some(&nid), &reason);
                    return Err(pause_msg);
                }
                campaign.status = "paused".to_string();
                campaign.pause_reason = Some(err_msg.clone());
                campaign.consecutive_failures = campaign.consecutive_failures.saturating_add(1);
                campaign.updated_at_unix_ms = now_ms();
                save_campaign(&campaign)?;
                return Err(err_msg);
            }
        }
    }

    spawn_local_loop(cid.to_string());
    Ok(json!({ "campaign": campaign }))
}

#[tauri::command]
pub fn start_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    ensure_estop_inactive("starting")?;
    check_campaign_automations_enabled()?;
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        if let Some(existing) = get_campaign_in_conn(&conn, &cid)? {
            check_campaign_node_automations_allowed(existing.node_id.as_deref())?;
        }
    }
    let res = start_agent_campaign_with_store(
        &cid,
        crate::remote::budgets::shared_budget_store(),
        |id| {
            let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
            get_campaign_in_conn(&conn, id)
        },
        |c| {
            let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
            upsert_campaign_in_conn(&conn, c)
        },
        call_remote_node_rpc,
        |aid, scope_label, nid, reason| {
            crate::remote::budgets::emit_budget_or_breaker_needs_you(aid, scope_label, nid, reason)
        },
        |id| runner::spawn_campaign_loop(id),
    );
    emit_campaigns_changed(&cid);
    res
}

#[tauri::command]
pub fn pause_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    let raw_reason = req_str(&req, "reason", "reason")
        .unwrap_or_else(|| "Paused by user.".to_string());
    let reason = if is_system_pause_reason(&raw_reason) {
        format!("Paused by user ({raw_reason})")
    } else {
        raw_reason
    };
    runner::signal_stop_campaign(&cid);
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut c = get_campaign_in_conn(&conn, &cid)?
            .ok_or_else(|| "Campaign not found.".to_string())?;
        check_campaign_node_automations_allowed(c.node_id.as_deref())?;
        c.status = "paused".to_string();
        c.pause_reason = Some(reason);
        c.updated_at_unix_ms = now_ms();
        upsert_campaign_in_conn(&conn, &c)?;
        c
    };
    emit_campaigns_changed(&cid);
    Ok(json!({ "campaign": campaign }))
}

#[tauri::command]
pub fn resume_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    ensure_estop_inactive("resuming")?;
    check_campaign_automations_enabled()?;
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    let add_pct = req
        .get("addQuotaBudgetPercent")
        .or_else(|| req.get("add_quota_budget_percent"))
        .and_then(Value::as_f64)
        .unwrap_or(0.0)
        .max(0.0);

    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut c = get_campaign_in_conn(&conn, &cid)?
            .ok_or_else(|| "Campaign not found.".to_string())?;
        check_campaign_node_automations_allowed(c.node_id.as_deref())?;
        if add_pct > 0.0 {
            c.quota_policy.weekly_pause_percent =
                (c.quota_policy.weekly_pause_percent + add_pct).min(100.0);
            if let Some(ref mut snap) = c.quota_snapshot {
                snap.warned = false;
                snap.slices_in_cycle = 0;
            }
        }
        c.status = "running".to_string();
        c.pause_reason = None;
        c.consecutive_failures = 0;
        c.updated_at_unix_ms = now_ms();
        upsert_campaign_in_conn(&conn, &c)?;
        c
    };
    runner::spawn_campaign_loop(cid.clone());
    emit_campaigns_changed(&cid);
    Ok(json!({ "campaign": campaign }))
}

pub(crate) fn list_campaign_slices_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id");
    let status = req_str(&req, "status", "status");
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    let slices = list_slices_in_conn(&conn, cid.as_deref(), status.as_deref())?;
    Ok(json!({ "slices": slices }))
}

#[tauri::command]
pub async fn list_campaign_slices(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || list_campaign_slices_sync(request))
        .await
        .map_err(|e| format!("task join error: {e}"))?
}

#[tauri::command]
pub fn accept_campaign_slice(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let slice_id = req_str(&req, "sliceId", "slice_id")
        .ok_or_else(|| "sliceId is required.".to_string())?;
    let merge_target = req_str(&req, "mergeTarget", "merge_target")
        .unwrap_or_else(|| "auto".to_string());

    let ws_id = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let slice = get_slice_in_conn(&conn, &slice_id)?
            .ok_or_else(|| "Campaign slice not found.".to_string())?;
        get_campaign_in_conn(&conn, &slice.campaign_id)?
            .and_then(|c| c.workspace_id)
    };
    let repo_root = ws_id
        .as_deref()
        .and_then(|ws| crate::agent_playbooks::resolve_workspace_dir(Some(ws)))
        .and_then(|dir| crate::chat::subagents::resolve_git_repo_root(&dir));

    let slice = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        accept_slice_with_repo_target(&conn, &slice_id, repo_root.as_deref(), &merge_target)?
    };
    emit_campaigns_changed(&slice.campaign_id);
    Ok(json!({ "slice": slice }))
}

#[tauri::command]
pub fn reject_campaign_slice(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let slice_id = req_str(&req, "sliceId", "slice_id")
        .ok_or_else(|| "sliceId is required.".to_string())?;
    let reason = req_str(&req, "reason", "reason").unwrap_or_default();

    let ws_id = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let slice = get_slice_in_conn(&conn, &slice_id)?
            .ok_or_else(|| "Campaign slice not found.".to_string())?;
        get_campaign_in_conn(&conn, &slice.campaign_id)?
            .and_then(|c| c.workspace_id)
    };
    let repo_root = ws_id
        .as_deref()
        .and_then(|ws| crate::agent_playbooks::resolve_workspace_dir(Some(ws)))
        .and_then(|dir| crate::chat::subagents::resolve_git_repo_root(&dir));
    let suggestions_root = crate::agent_mind::agents_root();

    let slice = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        reject_slice_with_repo(
            &conn,
            &slice_id,
            &reason,
            repo_root.as_deref(),
            Some(&suggestions_root),
        )?
    };
    emit_campaigns_changed(&slice.campaign_id);
    Ok(json!({ "slice": slice }))
}

#[tauri::command]
pub fn get_campaign_review_digest(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id");
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    build_digest_in_conn(&conn, cid.as_deref())
}

#[tauri::command]
pub fn approve_campaign_proposal(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let slice_id = req_str(&req, "sliceId", "slice_id")
        .ok_or_else(|| "sliceId is required.".to_string())?;
    let auto_start = req
        .get("autoStart")
        .or_else(|| req.get("auto_start"))
        .and_then(Value::as_bool)
        .unwrap_or(true);

    let slice = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let approved = approve_proposal_in_conn(&conn, &slice_id)?;
        if auto_start {
            if let Some(mut campaign) = get_campaign_in_conn(&conn, &approved.campaign_id)? {
                campaign.status = "running".to_string();
                campaign.pause_reason = None;
                campaign.consecutive_failures = 0;
                campaign.updated_at_unix_ms = now_ms();
                upsert_campaign_in_conn(&conn, &campaign)?;
            }
        }
        approved
    };

    if auto_start {
        runner::spawn_campaign_loop(slice.campaign_id.clone());
    }
    emit_campaigns_changed(&slice.campaign_id);
    Ok(json!({ "slice": slice, "started": auto_start }))
}

pub fn upsert_focus_in_conn(
    conn: &Connection,
    campaign_id: &str,
    focus_val: &Value,
) -> Result<EvolutionCampaign, String> {
    let mut campaign = get_campaign_in_conn(conn, campaign_id)?
        .ok_or_else(|| format!("Campaign '{campaign_id}' not found."))?;
    let mut focus: FocusCharter = serde_json::from_value(focus_val.clone())
        .map_err(|e| format!("Invalid Focus Charter payload: {e}"))?;
    let next_priority = (campaign.focuses.len() + 1) as i32;
    normalize_focus_charter(&mut focus, next_priority)?;

    if let Some(pos) = campaign.focuses.iter().position(|f| f.id == focus.id) {
        campaign.focuses[pos] = focus;
    } else {
        campaign.focuses.push(focus);
    }
    campaign.updated_at_unix_ms = now_ms();
    upsert_campaign_in_conn(conn, &campaign)?;
    Ok(campaign)
}

pub fn remove_focus_in_conn(
    conn: &Connection,
    campaign_id: &str,
    focus_id: &str,
) -> Result<EvolutionCampaign, String> {
    let mut campaign = get_campaign_in_conn(conn, campaign_id)?
        .ok_or_else(|| format!("Campaign '{campaign_id}' not found."))?;
    let before = campaign.focuses.len();
    campaign.focuses.retain(|f| f.id != focus_id);
    if campaign.focuses.len() == before {
        return Err(format!(
            "Focus Charter '{focus_id}' not found in campaign '{campaign_id}'."
        ));
    }
    if campaign.focuses.is_empty() {
        return Err("Campaign must keep at least one Focus Charter.".to_string());
    }
    campaign.updated_at_unix_ms = now_ms();
    upsert_campaign_in_conn(conn, &campaign)?;
    Ok(campaign)
}

pub fn draft_campaign_from_roadmap_in_conn(
    conn: &Connection,
    req: &Value,
    ws_dir_override: Option<&Path>,
) -> Result<EvolutionCampaign, String> {
    let workspace_id = req_str(req, "workspaceId", "workspace_id");
    let resolved_dir = ws_dir_override
        .map(Path::to_path_buf)
        .or_else(|| crate::agent_playbooks::resolve_workspace_dir(workspace_id.as_deref()));
    draft_campaign_from_roadmap_with_dir(conn, req, resolved_dir.as_deref())
}

fn draft_campaign_from_roadmap_with_dir(
    conn: &Connection,
    req: &Value,
    resolved_dir: Option<&Path>,
) -> Result<EvolutionCampaign, String> {
    let workspace_id = req_str(req, "workspaceId", "workspace_id");
    let module_slug = req_str(req, "moduleSlug", "module_slug");
    let agent_id = resolve_default_campaign_agent_id_in_conn(
        conn,
        req_str(req, "agentId", "agent_id").as_deref(),
    );
    let execution_mode = req_str(req, "executionMode", "execution_mode")
        .map(|s| normalize_execution_mode(&s).to_string())
        .unwrap_or_else(default_execution_mode);

    let mut focuses = Vec::new();
    let mut derived_name: Option<String> = None;
    let mut derived_goal: Option<String> = None;

    if let Some(dir) = resolved_dir {
        let snapshot = crate::roadmap::scan_project_roadmap_at(dir);
        let mut selected: Vec<crate::roadmap::RoadmapModuleDto> = if let Some(ref slug) = module_slug {
            let found = snapshot
                .modules
                .into_iter()
                .filter(|m| m.slug.eq_ignore_ascii_case(slug))
                .collect::<Vec<_>>();
            if found.is_empty() {
                return Err(format!("Roadmap module '{slug}' not found."));
            }
            found
        } else {
            let mut active: Vec<_> = snapshot
                .modules
                .into_iter()
                .filter(|m| m.status != "completed" && m.progress_pct < 100)
                .collect();
            active.sort_by_key(|m| (!m.in_active_focus, m.progress_pct));
            active.into_iter().take(3).collect()
        };

        if let Some(first) = selected.first() {
            derived_name = Some(if selected.len() == 1 {
                first.title.clone()
            } else {
                format!("Roadmap Focus: {}", first.title)
            });
            derived_goal = first
                .next_milestone
                .clone()
                .or_else(|| first.definition_of_done.clone())
                .or_else(|| Some(first.title.clone()));
        }

        for (idx, m) in selected.drain(..).enumerate() {
            let mut parts = Vec::new();
            if let Some(dod) = m.definition_of_done.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                parts.push(format!("DoD: {dod}"));
            }
            if let Some(next) = m.next_milestone.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
                parts.push(format!("Next milestone: {next}"));
            }
            let goal_text = if parts.is_empty() {
                format!("Advance roadmap module '{}' ({})", m.title, m.slug)
            } else {
                parts.join(" | ")
            };
            let odd_filters: Vec<String> = m
                .linked_odds
                .iter()
                .map(|o| o.slug.clone())
                .filter(|s| !s.trim().is_empty())
                .collect();
            focuses.push(FocusCharter {
                id: format!("focus-{}", &Uuid::new_v4().simple().to_string()[..8]),
                title: m.title,
                goal: goal_text,
                scope_paths: Vec::new(),
                odd_filters,
                target_slices_min: 1,
                target_slices_max: 4,
                forbidden_zones: default_forbidden_zones(),
                priority: (idx + 1) as i32,
                status: default_focus_status(),
                completed_slices: 0,
                execution_mode: None,
                references: Vec::new(),
            });
        }
    } else if let Some(ref slug) = module_slug {
        return Err(format!(
            "Workspace directory not found for roadmap module '{slug}'."
        ));
    }

    let name = req_str(req, "name", "name")
        .or(derived_name)
        .unwrap_or_else(|| "Roadmap Evolution Campaign".to_string());
    let goal = req_str(req, "goal", "goal").or(derived_goal);
    let max_refinement_passes = req
        .get("maxRefinementPasses")
        .or_else(|| req.get("max_refinement_passes"))
        .and_then(Value::as_u64)
        .map(|v| (v as u32).clamp(1, 5))
        .unwrap_or_else(default_max_refinement_passes);

    let save_req = json!({
        "name": name,
        "goal": goal,
        "agentId": agent_id,
        "workspaceId": workspace_id,
        "executionMode": execution_mode,
        "debateMode": "adaptive",
        "requireVisualPair": false,
        "maxRefinementPasses": max_refinement_passes,
        "focuses": focuses,
    });
    save_campaign_in_conn(conn, &save_req)
}

/// Creates the `Needs You` campaign launch approval work item, lifecycle
/// notification, and remote event for an already-loaded campaign.
///
/// MUST be called without holding `db_connection()` because notification
/// persistence acquires `db_connection()`.
pub fn create_campaign_launch_approval_for_campaign(
    campaign: &EvolutionCampaign,
    agent_id_override: Option<&str>,
    message_override: Option<&str>,
    items_root: Option<&Path>,
) -> Result<Value, String> {
    let target_agent_id = agent_id_override
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(&campaign.agent_id);

    let mut summary_lines = vec![
        format!("**Campaign:** {} (`{}`)", campaign.name, campaign.id),
        format!(
            "**Mode:** `{}` · **Debate:** `{}`",
            campaign.execution_mode, campaign.debate_mode
        ),
    ];
    if let Some(ref goal) = campaign.goal {
        if !goal.trim().is_empty() {
            summary_lines.push(format!("**Goal:** {}", goal.trim()));
        }
    }
    if let Some(ref ws) = campaign.workspace_id {
        if !ws.trim().is_empty() {
            summary_lines.push(format!("**Workspace:** `{}`", ws.trim()));
        }
    }
    summary_lines.push(format!("**Focuses ({}):**", campaign.focuses.len()));
    for (idx, f) in campaign.focuses.iter().enumerate() {
        let odds = if f.odd_filters.is_empty() {
            String::new()
        } else {
            format!(" _(ODD: {})_", f.odd_filters.join(", "))
        };
        summary_lines.push(format!("{}. **{}** — {}{}", idx + 1, f.title, f.goal, odds));
    }
    if let Some(extra) = message_override.map(str::trim).filter(|s| !s.is_empty()) {
        summary_lines.push(String::new());
        summary_lines.push(extra.to_string());
    }
    let question = summary_lines.join("\n");

    let root = items_root
        .map(Path::to_path_buf)
        .unwrap_or_else(crate::agent_mind::agents_root);
    let item_req = json!({
        "agentId": target_agent_id,
        "title": format!("Approve campaign: {}", campaign.name),
        "description": campaign.goal.clone().unwrap_or_else(|| campaign.name.clone()),
        "status": "needs_you",
        "gateKind": "campaign_launch_approval",
        "linkedCampaignId": campaign.id,
        "question": question,
        "options": [
            { "id": "approve_and_start", "label": "Approve & start", "recommended": true },
            { "id": "keep_draft", "label": "Keep as draft", "recommended": false },
            { "id": "discard", "label": "Discard campaign", "recommended": false }
        ]
    });
    let created = crate::agent_items::create_agent_work_item_at(&root, &item_req)?;
    let work_item = created.get("item").cloned().unwrap_or(created);

    let dedup = format!("{}:campaignLaunchApprovalRequested", campaign.id);
    let _ = crate::notifications::upsert_campaign_lifecycle_notification(
        &dedup,
        &campaign.id,
        &campaign.name,
        "campaignLaunchApprovalRequested",
        &format!("Approve campaign: {}", campaign.name),
        "An agent prepared this campaign and is awaiting your confirmation to launch it.",
        true,
    );
    crate::remote::publish_remote_event(
        "campaign.launch_approval_requested",
        json!({
            "campaignId": campaign.id,
            "campaignName": campaign.name,
            "agentId": target_agent_id,
            "workItemId": work_item.get("id").and_then(Value::as_str),
        }),
    );

    Ok(work_item)
}

pub fn request_campaign_launch_approval_in_conn(
    conn: &Connection,
    campaign_id: &str,
    agent_id_override: Option<&str>,
    message_override: Option<&str>,
    items_root: Option<&Path>,
) -> Result<(EvolutionCampaign, Value), String> {
    let campaign = get_campaign_in_conn(conn, campaign_id)?
        .ok_or_else(|| format!("Campaign '{campaign_id}' not found."))?;
    let work_item = create_campaign_launch_approval_for_campaign(
        &campaign,
        agent_id_override,
        message_override,
        items_root,
    )?;
    Ok((campaign, work_item))
}

pub fn accept_all_ready_slices_with_repo(
    conn: &Connection,
    campaign_id: Option<&str>,
    repo_root: Option<&Path>,
) -> Result<Value, String> {
    accept_all_ready_slices_with_repo_target(conn, campaign_id, repo_root, "auto")
}

pub fn accept_all_ready_slices_with_repo_target(
    conn: &Connection,
    campaign_id: Option<&str>,
    repo_root: Option<&Path>,
    merge_target: &str,
) -> Result<Value, String> {
    let ready = list_slices_in_conn(conn, campaign_id, Some("ready_for_review"))?;
    let mut accepted = Vec::new();
    let mut failed = Vec::new();
    for slice in ready {
        match accept_slice_with_repo_target(conn, &slice.id, repo_root, merge_target) {
            Ok(updated) => accepted.push(updated),
            Err(err) => failed.push(json!({
                "sliceId": slice.id,
                "title": slice.title,
                "error": err,
            })),
        }
    }
    Ok(json!({
        "acceptedCount": accepted.len(),
        "failedCount": failed.len(),
        "accepted": accepted,
        "failed": failed,
    }))
}

#[tauri::command]
pub fn draft_campaign_from_roadmap(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let auto_start = req
        .get("autoStart")
        .or_else(|| req.get("auto_start"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let request_approval = req
        .get("requestApproval")
        .or_else(|| req.get("request_approval"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let workspace_id = req_str(&req, "workspaceId", "workspace_id");
    let resolved_dir = crate::agent_playbooks::resolve_workspace_dir(workspace_id.as_deref());

    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        draft_campaign_from_roadmap_with_dir(&conn, &req, resolved_dir.as_deref())?
    };

    let work_item = if request_approval && !auto_start {
        Some(create_campaign_launch_approval_for_campaign(
            &campaign, None, None, None,
        )?)
    } else {
        None
    };

    let mut final_campaign = campaign.clone();
    let mut started = false;
    if auto_start {
        if let Ok(started_res) = start_agent_campaign(Some(json!({ "campaignId": campaign.id }))) {
            if let Some(c) = started_res
                .get("campaign")
                .and_then(|v| serde_json::from_value::<EvolutionCampaign>(v.clone()).ok())
            {
                final_campaign = c;
            }
            started = true;
        }
    } else {
        emit_campaigns_changed(&campaign.id);
    }

    Ok(json!({
        "campaign": final_campaign,
        "workItem": work_item,
        "started": started,
    }))
}

#[tauri::command]
pub fn upsert_campaign_focus(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    let focus_val = req
        .get("focus")
        .ok_or_else(|| "focus object is required.".to_string())?;
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        upsert_focus_in_conn(&conn, &cid, focus_val)?
    };
    emit_campaigns_changed(&cid);
    Ok(json!({ "campaign": campaign }))
}

pub fn remove_campaign_focus(campaign_id: &str, focus_id: &str) -> Result<Value, String> {
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        remove_focus_in_conn(&conn, campaign_id, focus_id)?
    };
    emit_campaigns_changed(campaign_id);
    Ok(json!({ "campaign": campaign }))
}

#[tauri::command]
pub fn request_campaign_launch(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    let agent_id = req_str(&req, "agentId", "agent_id");
    let message = req_str(&req, "message", "message");
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        get_campaign_in_conn(&conn, &cid)?
            .ok_or_else(|| format!("Campaign '{cid}' not found."))?
    };
    let work_item = create_campaign_launch_approval_for_campaign(
        &campaign,
        agent_id.as_deref(),
        message.as_deref(),
        None,
    )?;
    emit_campaigns_changed(&cid);
    Ok(json!({ "campaign": campaign, "workItem": work_item }))
}

#[tauri::command]
pub fn accept_all_ready_campaign_slices(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id");
    let merge_target = req_str(&req, "mergeTarget", "merge_target")
        .unwrap_or_else(|| "auto".to_string());

    let ready_targets: Vec<(String, String, Option<String>)> = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let ready = list_slices_in_conn(&conn, cid.as_deref(), Some("ready_for_review"))?;
        let mut ws_cache: HashMap<String, Option<String>> = HashMap::new();
        let mut out = Vec::with_capacity(ready.len());
        for slice in ready {
            let ws = if let Some(cached) = ws_cache.get(&slice.campaign_id) {
                cached.clone()
            } else {
                let loaded = get_campaign_in_conn(&conn, &slice.campaign_id)?
                    .and_then(|c| c.workspace_id);
                ws_cache.insert(slice.campaign_id.clone(), loaded.clone());
                loaded
            };
            out.push((slice.id, slice.title, ws));
        }
        out
    };

    let mut repo_cache: HashMap<String, Option<PathBuf>> = HashMap::new();
    for (_, _, ws_opt) in &ready_targets {
        if let Some(ws) = ws_opt {
            if !repo_cache.contains_key(ws) {
                let resolved = crate::agent_playbooks::resolve_workspace_dir(Some(ws))
                    .and_then(|dir| crate::chat::subagents::resolve_git_repo_root(&dir));
                repo_cache.insert(ws.clone(), resolved);
            }
        }
    }

    let res = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut accepted = Vec::new();
        let mut failed = Vec::new();
        for (slice_id, slice_title, ws_opt) in ready_targets {
            let repo_root = ws_opt
                .as_deref()
                .and_then(|ws| repo_cache.get(ws).and_then(|r| r.as_deref()));
            match accept_slice_with_repo_target(&conn, &slice_id, repo_root, &merge_target) {
                Ok(updated) => accepted.push(updated),
                Err(err) => failed.push(json!({
                    "sliceId": slice_id,
                    "title": slice_title,
                    "error": err,
                })),
            }
        }
        json!({
            "acceptedCount": accepted.len(),
            "failedCount": failed.len(),
            "accepted": accepted,
            "failed": failed,
        })
    };
    if let Some(ref campaign_id) = cid {
        emit_campaigns_changed(campaign_id);
    } else {
        emit_campaigns_changed("");
    }
    Ok(res)
}

#[cfg(test)]
mod tests {
    include!("tests.rs");

    #[test]
    fn is_system_pause_reason_distinguishes_system_from_manual_and_other_pauses() {
        assert!(is_system_pause_reason("active_hours"));
        assert!(is_system_pause_reason("Outside configured active hours window."));
        assert!(is_system_pause_reason(
            "[system:active_hours] Outside configured active hours window."
        ));
        assert!(is_system_pause_reason("app_restart"));
        assert!(is_system_pause_reason(
            "Interrupted by app restart — stage checkpoint preserved; ready to resume."
        ));
        assert!(is_system_pause_reason(
            "[system:app_restart] Interrupted by app restart."
        ));

        assert!(!is_system_pause_reason(""));
        assert!(!is_system_pause_reason("   "));
        assert!(!is_system_pause_reason("manual"));
        assert!(!is_system_pause_reason("Paused by user"));
        assert!(!is_system_pause_reason("Paused by user."));
        assert!(!is_system_pause_reason("Paused by user (active_hours)"));
        assert!(!is_system_pause_reason(
            "Proposals awaiting your approval in Campaigns."
        ));
        assert!(!is_system_pause_reason(
            "Circuit breaker tripped after 3 consecutive failed slices."
        ));
        assert!(!is_system_pause_reason(
            "Campaign consumed 20.4% of 'Weekly Limit' (limit 20%)."
        ));
    }

    #[test]
    fn auto_resume_scheduled_campaigns_resumes_active_hours_and_app_restart_within_window() {
        let store = TempSqliteCampaignStore::new("auto_resume_window", None);
        let cases = [
            ("camp-ah-msg", "Outside configured active hours window.", Some(22), Some(7)),
            ("camp-ah-key", "active_hours", Some(22), Some(7)),
            (
                "camp-restart-msg",
                "Interrupted by app restart — stage checkpoint preserved; ready to resume.",
                Some(22),
                Some(7),
            ),
            ("camp-restart-unbounded", "app_restart", None, None),
        ];

        for (id, reason, start_h, end_h) in cases {
            let mut c = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
            c.id = id.to_string();
            c.status = "paused".to_string();
            c.pause_reason = Some(reason.to_string());
            c.quota_policy.active_window_start_hour = start_h;
            c.quota_policy.active_window_end_hour = end_h;
            c.quota_policy.utc_offset_minutes = 0;
            upsert_campaign_in_conn(&store.conn, &c).unwrap();
        }

        let h23 = 23 * 3600 * 1000;
        let resumed =
            auto_resume_scheduled_campaigns_in_conn_at(&store.conn, h23, |_| None).unwrap();
        assert_eq!(resumed.len(), 4);
        for (id, _, _, _) in cases {
            assert!(resumed.contains(&id.to_string()), "expected {id} to auto-resume");
            let updated = get_campaign_in_conn(&store.conn, id).unwrap().unwrap();
            assert_eq!(updated.status, "running");
            assert!(updated.pause_reason.is_none());
        }
    }

    #[test]
    fn auto_resume_scheduled_campaigns_keeps_system_paused_while_outside_active_hours() {
        let store = TempSqliteCampaignStore::new("auto_resume_outside", None);
        for (id, reason) in [
            ("camp-ah", "Outside configured active hours window."),
            ("camp-restart-windowed", "app_restart"),
        ] {
            let mut c = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
            c.id = id.to_string();
            c.status = "paused".to_string();
            c.pause_reason = Some(reason.to_string());
            c.quota_policy.active_window_start_hour = Some(22);
            c.quota_policy.active_window_end_hour = Some(7);
            c.quota_policy.utc_offset_minutes = 0;
            upsert_campaign_in_conn(&store.conn, &c).unwrap();
        }

        // 14:00 UTC is outside 22:00..07:00
        let h14 = 14 * 3600 * 1000;
        let resumed_outside =
            auto_resume_scheduled_campaigns_in_conn_at(&store.conn, h14, |_| None).unwrap();
        assert!(resumed_outside.is_empty());
        assert_eq!(
            get_campaign_in_conn(&store.conn, "camp-ah")
                .unwrap()
                .unwrap()
                .status,
            "paused"
        );
        assert_eq!(
            get_campaign_in_conn(&store.conn, "camp-restart-windowed")
                .unwrap()
                .unwrap()
                .status,
            "paused"
        );

        // 23:00 UTC enters 22:00..07:00 -> both resume
        let h23 = 23 * 3600 * 1000;
        let resumed_inside =
            auto_resume_scheduled_campaigns_in_conn_at(&store.conn, h23, |_| None).unwrap();
        assert_eq!(resumed_inside.len(), 2);
        assert_eq!(
            get_campaign_in_conn(&store.conn, "camp-ah")
                .unwrap()
                .unwrap()
                .status,
            "running"
        );
        assert_eq!(
            get_campaign_in_conn(&store.conn, "camp-restart-windowed")
                .unwrap()
                .unwrap()
                .status,
            "running"
        );
    }

    #[test]
    fn auto_resume_scheduled_campaigns_never_resumes_manual_or_non_system_pauses() {
        let store = TempSqliteCampaignStore::new("auto_resume_manual", None);
        let manual_cases: [(&str, Option<&str>); 6] = [
            ("camp-user-dot", Some("Paused by user.")),
            ("camp-user", Some("Paused by user")),
            ("camp-manual", Some("manual")),
            ("camp-none", None),
            ("camp-empty", Some("")),
            ("camp-approval", Some("Proposals awaiting your approval in Campaigns.")),
        ];

        for (id, reason) in manual_cases {
            let mut c = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
            c.id = id.to_string();
            c.status = "paused".to_string();
            c.pause_reason = reason.map(ToString::to_string);
            c.quota_policy.active_window_start_hour = Some(22);
            c.quota_policy.active_window_end_hour = Some(7);
            c.quota_policy.utc_offset_minutes = 0;
            upsert_campaign_in_conn(&store.conn, &c).unwrap();
        }

        let h23 = 23 * 3600 * 1000;
        let resumed =
            auto_resume_scheduled_campaigns_in_conn_at(&store.conn, h23, |_| None).unwrap();
        assert!(resumed.is_empty());

        for (id, expected_reason) in manual_cases {
            let persisted = get_campaign_in_conn(&store.conn, id).unwrap().unwrap();
            assert_eq!(persisted.status, "paused", "{id} must stay paused");
            assert_eq!(persisted.pause_reason.as_deref(), expected_reason);
        }
    }

    #[test]
    fn auto_resume_scheduled_campaigns_respects_quota_guards_and_circuit_breaker() {
        let store = TempSqliteCampaignStore::new("auto_resume_guards", None);

        let mut c_quota = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
        c_quota.id = "camp-quota".to_string();
        c_quota.status = "paused".to_string();
        c_quota.pause_reason = Some("Outside configured active hours window.".to_string());
        c_quota.quota_policy.active_window_start_hour = Some(22);
        c_quota.quota_policy.active_window_end_hour = Some(7);
        upsert_campaign_in_conn(&store.conn, &c_quota).unwrap();

        let mut c_cb = make_campaign(vec![make_focus("f1", "Focus", 1, 2)]);
        c_cb.id = "camp-cb".to_string();
        c_cb.status = "paused".to_string();
        c_cb.pause_reason = Some("app_restart".to_string());
        c_cb.consecutive_failures = 3;
        c_cb.quota_policy.max_consecutive_failures = 3;
        c_cb.quota_policy.active_window_start_hour = Some(22);
        c_cb.quota_policy.active_window_end_hour = Some(7);
        upsert_campaign_in_conn(&store.conn, &c_cb).unwrap();

        let exhausted_quota = make_quota_status(
            vec![QuotaWindow {
                name: "Weekly Limit".to_string(),
                usage_percent: 100.0,
                remaining_fraction: 0.0,
                resets_at: Some("2026-12-13T00:00:00Z".to_string()),
                time_until_reset_ms: Some(100_000),
                is_exhausted: true,
            }],
            0.0,
        );

        let h23 = 23 * 3600 * 1000;
        let resumed = auto_resume_scheduled_campaigns_in_conn_at(&store.conn, h23, |_| {
            Some(exhausted_quota.clone())
        })
        .unwrap();
        assert!(resumed.is_empty());

        let q_after = get_campaign_in_conn(&store.conn, "camp-quota").unwrap().unwrap();
        assert_eq!(q_after.status, "paused");
        assert!(q_after
            .pause_reason
            .as_deref()
            .unwrap_or("")
            .contains("exhausted"));

        let cb_after = get_campaign_in_conn(&store.conn, "camp-cb").unwrap().unwrap();
        assert_eq!(cb_after.status, "paused");
        assert!(cb_after
            .pause_reason
            .as_deref()
            .unwrap_or("")
            .contains("Circuit breaker"));
    }
}
