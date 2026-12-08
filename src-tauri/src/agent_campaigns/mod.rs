pub mod debate;
pub mod media;
pub mod quota_guard;
pub mod runner;

pub use runner::{
    auto_resume_scheduled_campaigns_in_conn_at, maybe_auto_resume_scheduled_campaigns,
    start_campaign_scheduler,
};

use crate::persist::{body, db_connection};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::Path;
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
    pub id: String,
    pub title: String,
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
    4
}
fn default_max_failures() -> u32 {
    3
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
    pub agent_id: String,
    #[serde(default)]
    pub workspace_id: Option<String>,
    #[serde(default = "default_execution_mode")]
    pub execution_mode: String,
    #[serde(default)]
    pub dry_run: bool,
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

/// Returns `true` when `pause_reason` represents a recoverable system pause
/// (`active_hours` window exit or `app_restart` reconciliation) rather than an
/// explicit user pause, quota guard pause, circuit breaker, or approval gate.
pub fn is_system_pause_reason(reason: &str) -> bool {
    let norm = reason.trim().to_ascii_lowercase();
    if norm.is_empty() || norm == "manual" || norm.starts_with("paused by user") {
        return false;
    }
    norm == "active_hours"
        || norm == "app_restart"
        || norm.starts_with("[system:active_hours]")
        || norm.starts_with("[system:app_restart]")
        || norm.starts_with("system:active_hours")
        || norm.starts_with("system:app_restart")
        || norm.contains("outside configured active hours")
        || norm.contains("interrupted by app restart")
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
    let parsed: EvolutionCampaign = serde_json::from_str(&text).map_err(|e| e.to_string())?;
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
        if let Ok(c) = serde_json::from_str::<EvolutionCampaign>(&text) {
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
    name: String,
    agent_id: String,
    workspace_id: Option<String>,
    #[serde(default)]
    execution_mode: Option<String>,
    #[serde(default, alias = "dry_run")]
    dry_run: Option<bool>,
    #[serde(default)]
    quota_policy: Option<CampaignQuotaPolicy>,
    #[serde(default)]
    focuses: Vec<FocusCharter>,
}

pub fn save_campaign_in_conn(conn: &Connection, req: &Value) -> Result<EvolutionCampaign, String> {
    let raw = req.get("campaign").unwrap_or(req);
    let payload: SaveCampaignPayload =
        serde_json::from_value(raw.clone()).map_err(|e| format!("Invalid campaign payload: {e}"))?;
    if payload.name.trim().is_empty() {
        return Err("Campaign name is required.".to_string());
    }
    if payload.agent_id.trim().is_empty() {
        return Err("Owner agentId is required.".to_string());
    }
    if payload.focuses.is_empty() {
        return Err("At least one Focus Charter is required.".to_string());
    }

    let now = now_ms();
    let existing = payload
        .id
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .and_then(|id| get_campaign_in_conn(conn, id).ok().flatten());

    let mut focuses = payload.focuses;
    for (idx, f) in focuses.iter_mut().enumerate() {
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
            f.priority = (idx + 1) as i32;
        }
        if let Some(ref mode) = f.execution_mode {
            let trimmed = mode.trim();
            f.execution_mode = if trimmed.is_empty() {
                None
            } else {
                Some(normalize_execution_mode(trimmed).to_string())
            };
        }
        f.references.retain(|r| !r.label.trim().is_empty() && !r.url_or_path.trim().is_empty());
    }

    let execution_mode = payload
        .execution_mode
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(|s| normalize_execution_mode(s).to_string())
        .or_else(|| existing.as_ref().map(|c| normalize_execution_mode(&c.execution_mode).to_string()))
        .unwrap_or_else(default_execution_mode);

    let campaign = EvolutionCampaign {
        id: existing
            .as_ref()
            .map(|c| c.id.clone())
            .unwrap_or_else(|| format!("camp-{}", &Uuid::new_v4().simple().to_string()[..8])),
        name: payload.name.trim().to_string(),
        agent_id: payload.agent_id.trim().to_string(),
        workspace_id: payload.workspace_id.filter(|s| !s.trim().is_empty()),
        execution_mode,
        dry_run: payload
            .dry_run
            .or_else(|| existing.as_ref().map(|c| c.dry_run))
            .unwrap_or(false),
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
    let mut slice = get_slice_in_conn(conn, slice_id)?
        .ok_or_else(|| "Campaign slice not found.".to_string())?;
    let branch = slice
        .branch_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "Slice has no campaign branch to merge.".to_string())?
        .to_string();

    let root = repo_root.ok_or_else(|| {
        "Workspace repository root not found for slice merge.".to_string()
    })?;
    let merge_sha = crate::chat::subagents::merge_campaign_branch_into_current(root, &branch)?;
    if let Some(wt_str) = slice.worktree_path.as_deref() {
        let wt_path = Path::new(wt_str);
        if wt_path.exists() {
            let _ = crate::chat::subagents::remove_campaign_worktree(root, wt_path, false);
        }
    }
    let _ = crate::chat::subagents::delete_campaign_branch(root, &branch);
    if let Some(ev) = slice.evidence.as_mut() {
        ev.commit_sha = Some(merge_sha);
    }

    slice.worktree_path = None;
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
        if let Some(wt_str) = slice.worktree_path.as_deref() {
            let wt_path = Path::new(wt_str);
            let _ = crate::chat::subagents::remove_campaign_worktree(root, wt_path, true);
        }
        if let Some(branch) = slice.branch_name.as_deref() {
            let _ = crate::chat::subagents::delete_campaign_branch(root, branch);
        }
    }

    let clean_reason = if reason.trim().is_empty() {
        "Rejected by user in morning review".to_string()
    } else {
        reason.trim().to_string()
    };
    let now = now_ms();
    slice.worktree_path = None;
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

#[tauri::command]
pub fn list_agent_campaigns(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let agent_id = req_str(&req, "agentId", "agent_id");
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    let campaigns = list_campaigns_in_conn(&conn, agent_id.as_deref())?;
    Ok(json!({ "campaigns": campaigns }))
}

#[tauri::command]
pub fn save_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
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
            if let Some(wt_str) = s.worktree_path.as_deref() {
                let wt_path = Path::new(wt_str);
                if wt_path.exists() {
                    let _ = crate::chat::subagents::remove_campaign_worktree(&root, wt_path, true);
                }
            }
            if let Some(branch) = s.branch_name.as_deref() {
                if branch.starts_with("auto/evolve-") {
                    let _ = crate::chat::subagents::delete_campaign_branch(&root, branch);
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

#[tauri::command]
pub fn start_agent_campaign(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id")
        .ok_or_else(|| "campaignId is required.".to_string())?;
    let campaign = {
        let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
        let mut c = get_campaign_in_conn(&conn, &cid)?
            .ok_or_else(|| "Campaign not found.".to_string())?;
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

#[tauri::command]
pub fn list_campaign_slices(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let cid = req_str(&req, "campaignId", "campaign_id");
    let status = req_str(&req, "status", "status");
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    let slices = list_slices_in_conn(&conn, cid.as_deref(), status.as_deref())?;
    Ok(json!({ "slices": slices }))
}

#[tauri::command]
pub fn accept_campaign_slice(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let slice_id = req_str(&req, "sliceId", "slice_id")
        .ok_or_else(|| "sliceId is required.".to_string())?;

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
        accept_slice_with_repo(&conn, &slice_id, repo_root.as_deref())?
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
