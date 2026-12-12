use crate::chat::subagents::{
    auto_merge_ready_mandate_into_integration, fetch_remote_mandate_branch,
    provision_mandate_worktree, resolve_canonical_git_repo_root, validate_mandate_branch_name,
    ConflictingMandateInfo, IntegrationMergeResult, MandateWorktreeProvision,
};
use crate::persist::{app_state_get, app_state_set_checked, body, db_connection};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const FREE_LANE_BUDGET_KEY: &str = "mandates.freeLaneBudgetConfig";
pub const FREE_LANE_DAILY_SPEND_KEY: &str = "mandates.freeLaneDailySpend";

pub const FREE_LANE_MAX_ODD_TASKS: u32 = 1;
pub const FREE_LANE_MAX_LINES: u32 = 400;
pub const FREE_LANE_MAX_MINUTES: u32 = 30;

const MANDATES_SCHEMA_SQL: &str = "
CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS mandates (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    scope TEXT NOT NULL,
    lane TEXT NOT NULL,
    linked_odd TEXT,
    budget_tokens INTEGER NOT NULL,
    budget_minutes INTEGER NOT NULL,
    budget_usd REAL NOT NULL,
    spent_tokens INTEGER NOT NULL DEFAULT 0,
    spent_minutes INTEGER NOT NULL DEFAULT 0,
    spent_usd REAL NOT NULL DEFAULT 0.0,
    host TEXT NOT NULL DEFAULT 'local',
    worktree_path TEXT,
    worktree_branch TEXT,
    status TEXT NOT NULL,
    estimated_cost_usd REAL NOT NULL DEFAULT 0.0,
    estimated_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_minutes INTEGER NOT NULL DEFAULT 0,
    proposed_by_agent_id TEXT,
    approved_by TEXT,
    needs_you_item_id TEXT,
    created_at_unix_ms INTEGER NOT NULL,
    updated_at_unix_ms INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mandates_status_updated
    ON mandates (status, updated_at_unix_ms DESC);
";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkLane {
    Free,
    Proposal,
    Builder,
}

impl WorkLane {
    pub fn as_str(self) -> &'static str {
        match self {
            WorkLane::Free => "free",
            WorkLane::Proposal => "proposal",
            WorkLane::Builder => "builder",
        }
    }

    pub fn from_str(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "free" => Ok(WorkLane::Free),
            "proposal" => Ok(WorkLane::Proposal),
            "builder" => Ok(WorkLane::Builder),
            other => Err(format!("Unsupported work lane '{other}'.")),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MandateStatus {
    Proposed,
    Active,
    PausedBudget,
    Ready,
    Merged,
    Canceled,
}

impl MandateStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            MandateStatus::Proposed => "proposed",
            MandateStatus::Active => "active",
            MandateStatus::PausedBudget => "paused_budget",
            MandateStatus::Ready => "ready",
            MandateStatus::Merged => "merged",
            MandateStatus::Canceled => "canceled",
        }
    }

    pub fn from_str(raw: &str) -> Result<Self, String> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "proposed" => Ok(MandateStatus::Proposed),
            "active" => Ok(MandateStatus::Active),
            "paused_budget" | "pausedbudget" => Ok(MandateStatus::PausedBudget),
            "ready" => Ok(MandateStatus::Ready),
            "merged" => Ok(MandateStatus::Merged),
            "canceled" | "cancelled" => Ok(MandateStatus::Canceled),
            other => Err(format!("Unsupported mandate status '{other}'.")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeLaneBudgetConfig {
    pub daily_tokens: u64,
    pub daily_minutes: u64,
    pub daily_usd: f64,
}

impl Default for FreeLaneBudgetConfig {
    fn default() -> Self {
        Self {
            daily_tokens: 200_000,
            daily_minutes: 30,
            daily_usd: 2.0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FreeLaneDailySpend {
    pub date_utc: String,
    pub spent_tokens: u64,
    pub spent_minutes: u64,
    pub spent_usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeLaneRemainingBudget {
    pub tokens: u64,
    pub minutes: u64,
    pub usd: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FreeLaneBudgetSnapshot {
    pub config: FreeLaneBudgetConfig,
    pub today: FreeLaneDailySpend,
    pub remaining_tokens: u64,
    pub remaining_minutes: u64,
    pub remaining_usd: f64,
    pub exhausted: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct WorkLaneClassificationInput {
    #[serde(default)]
    pub origin: String,
    #[serde(default)]
    pub odd_task_count: u32,
    #[serde(default)]
    pub estimated_lines: u32,
    #[serde(default)]
    pub estimated_minutes: u32,
    #[serde(default)]
    pub estimated_cost_usd: f64,
    #[serde(default)]
    pub estimated_tokens: u64,
    #[serde(default)]
    pub reversible: bool,
    #[serde(default)]
    pub housekeeping: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkLaneDecision {
    pub lane: WorkLane,
    pub requires_authorization: bool,
    pub reason: String,
    pub reasons: Vec<String>,
    pub remaining_free_budget: FreeLaneRemainingBudget,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MandateRecord {
    pub id: String,
    pub title: String,
    pub scope: String,
    pub lane: WorkLane,
    #[serde(default)]
    pub linked_odd: Option<String>,
    pub budget_tokens: u64,
    pub budget_minutes: u64,
    pub budget_usd: f64,
    pub spent_tokens: u64,
    pub spent_minutes: u64,
    pub spent_usd: f64,
    pub host: String,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    pub status: MandateStatus,
    pub estimated_cost_usd: f64,
    pub estimated_tokens: u64,
    pub estimated_minutes: u64,
    #[serde(default)]
    pub proposed_by_agent_id: Option<String>,
    #[serde(default)]
    pub approved_by: Option<String>,
    #[serde(default)]
    pub needs_you_item_id: Option<String>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CreateMandateInput {
    pub title: String,
    pub scope: String,
    #[serde(default)]
    pub lane: Option<WorkLane>,
    #[serde(default)]
    pub origin: Option<String>,
    #[serde(default)]
    pub linked_odd: Option<String>,
    #[serde(default)]
    pub budget_tokens: Option<u64>,
    #[serde(default)]
    pub budget_minutes: Option<u64>,
    #[serde(default)]
    pub budget_usd: Option<f64>,
    #[serde(default)]
    pub host: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub estimated_cost_usd: Option<f64>,
    #[serde(default)]
    pub estimated_tokens: Option<u64>,
    #[serde(default)]
    pub estimated_minutes: Option<u64>,
    #[serde(default)]
    pub estimated_lines: Option<u32>,
    #[serde(default)]
    pub odd_task_count: Option<u32>,
    #[serde(default)]
    pub reversible: Option<bool>,
    #[serde(default)]
    pub housekeeping: Option<bool>,
    #[serde(default)]
    pub proposed_by_agent_id: Option<String>,
    #[serde(default)]
    pub approved_by: Option<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clean_non_neg_usd(val: f64) -> f64 {
    if val.is_finite() && val > 0.0 {
        val
    } else {
        0.0
    }
}

fn clean_opt_str(val: Option<String>) -> Option<String> {
    val.map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Howard Hinnant civil-from-days algorithm for UTC YYYY-MM-DD formatting without extra crates.
pub fn utc_date_from_unix_ms(unix_ms: i64) -> String {
    let secs = unix_ms.div_euclid(1000);
    let days = secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    format!("{year:04}-{m:02}-{d:02}")
}

pub fn ensure_mandates_schema(conn: &Connection) -> Result<(), String> {
    conn.execute_batch(MANDATES_SCHEMA_SQL)
        .map_err(|e| format!("Failed to initialize mandates schema: {e}"))
}

fn with_db<F, T>(f: F) -> Result<T, String>
where
    F: FnOnce(&Connection) -> Result<T, String>,
{
    let conn = db_connection()
        .lock()
        .map_err(|_| "Mandate database lock poisoned.".to_string())?;
    ensure_mandates_schema(&conn)?;
    f(&conn)
}

fn conn_app_state_get(conn: &Connection, key: &str) -> Option<String> {
    conn.query_row(
        "SELECT value FROM app_state WHERE key = ?1",
        params![key],
        |row| row.get(0),
    )
    .ok()
}

fn conn_app_state_set(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
    conn.execute(
        "INSERT INTO app_state (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )
    .map_err(|e| format!("Failed to persist app_state key '{key}': {e}"))?;
    Ok(())
}

fn compute_remaining(
    config: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> FreeLaneRemainingBudget {
    let tokens = config.daily_tokens.saturating_sub(usage.spent_tokens);
    let minutes = config.daily_minutes.saturating_sub(usage.spent_minutes);
    let usd = (clean_non_neg_usd(config.daily_usd) - clean_non_neg_usd(usage.spent_usd)).max(0.0);
    FreeLaneRemainingBudget {
        tokens,
        minutes,
        usd,
    }
}

pub fn get_free_lane_budget_config_with_conn(conn: &Connection) -> FreeLaneBudgetConfig {
    conn_app_state_get(conn, FREE_LANE_BUDGET_KEY)
        .and_then(|raw| serde_json::from_str::<FreeLaneBudgetConfig>(&raw).ok())
        .map(|mut cfg| {
            cfg.daily_usd = clean_non_neg_usd(cfg.daily_usd);
            cfg
        })
        .unwrap_or_default()
}

pub fn get_free_lane_daily_spend_with_conn(
    conn: &Connection,
    now_unix_ms: i64,
) -> FreeLaneDailySpend {
    let today = utc_date_from_unix_ms(now_unix_ms);
    let stored = conn_app_state_get(conn, FREE_LANE_DAILY_SPEND_KEY)
        .and_then(|raw| serde_json::from_str::<FreeLaneDailySpend>(&raw).ok());
    match stored {
        Some(mut spend) if spend.date_utc == today => {
            spend.spent_usd = clean_non_neg_usd(spend.spent_usd);
            spend
        }
        _ => FreeLaneDailySpend {
            date_utc: today,
            spent_tokens: 0,
            spent_minutes: 0,
            spent_usd: 0.0,
        },
    }
}

pub fn get_free_lane_budget_snapshot_with_conn(
    conn: &Connection,
    now_unix_ms: i64,
) -> FreeLaneBudgetSnapshot {
    let config = get_free_lane_budget_config_with_conn(conn);
    let today = get_free_lane_daily_spend_with_conn(conn, now_unix_ms);
    let remaining = compute_remaining(&config, &today);
    let exhausted = (config.daily_tokens > 0 && remaining.tokens == 0)
        || (config.daily_minutes > 0 && remaining.minutes == 0)
        || (config.daily_usd > 0.0 && remaining.usd <= 1e-9)
        || (config.daily_tokens == 0 && config.daily_minutes == 0 && config.daily_usd <= 0.0);
    FreeLaneBudgetSnapshot {
        config,
        today,
        remaining_tokens: remaining.tokens,
        remaining_minutes: remaining.minutes,
        remaining_usd: remaining.usd,
        exhausted,
    }
}

pub fn set_free_lane_budget_config_with_conn(
    conn: &Connection,
    mut config: FreeLaneBudgetConfig,
    now_unix_ms: i64,
) -> Result<FreeLaneBudgetSnapshot, String> {
    if !config.daily_usd.is_finite() || config.daily_usd < 0.0 {
        return Err("dailyUsd must be a non-negative finite number.".to_string());
    }
    config.daily_usd = clean_non_neg_usd(config.daily_usd);
    let serialized = serde_json::to_string(&config)
        .map_err(|e| format!("Failed to serialize free-lane budget config: {e}"))?;
    conn_app_state_set(conn, FREE_LANE_BUDGET_KEY, &serialized)?;
    Ok(get_free_lane_budget_snapshot_with_conn(conn, now_unix_ms))
}

pub fn record_free_lane_spend_with_conn(
    conn: &Connection,
    tokens: u64,
    minutes: u64,
    usd: f64,
    now_unix_ms: i64,
) -> Result<FreeLaneBudgetSnapshot, String> {
    let mut today = get_free_lane_daily_spend_with_conn(conn, now_unix_ms);
    today.spent_tokens = today.spent_tokens.saturating_add(tokens);
    today.spent_minutes = today.spent_minutes.saturating_add(minutes);
    today.spent_usd = clean_non_neg_usd(today.spent_usd + clean_non_neg_usd(usd));
    let serialized = serde_json::to_string(&today)
        .map_err(|e| format!("Failed to serialize free-lane daily spend: {e}"))?;
    conn_app_state_set(conn, FREE_LANE_DAILY_SPEND_KEY, &serialized)?;
    Ok(get_free_lane_budget_snapshot_with_conn(conn, now_unix_ms))
}

pub fn get_free_lane_budget_config() -> FreeLaneBudgetConfig {
    app_state_get(FREE_LANE_BUDGET_KEY)
        .and_then(|raw| serde_json::from_str::<FreeLaneBudgetConfig>(&raw).ok())
        .map(|mut cfg| {
            cfg.daily_usd = clean_non_neg_usd(cfg.daily_usd);
            cfg
        })
        .unwrap_or_default()
}

pub fn get_free_lane_budget_snapshot() -> Result<FreeLaneBudgetSnapshot, String> {
    let now = now_ms();
    with_db(|conn| Ok(get_free_lane_budget_snapshot_with_conn(conn, now)))
}

pub fn set_free_lane_budget_config(
    config: FreeLaneBudgetConfig,
) -> Result<FreeLaneBudgetSnapshot, String> {
    if !config.daily_usd.is_finite() || config.daily_usd < 0.0 {
        return Err("dailyUsd must be a non-negative finite number.".to_string());
    }
    let clean = FreeLaneBudgetConfig {
        daily_tokens: config.daily_tokens,
        daily_minutes: config.daily_minutes,
        daily_usd: clean_non_neg_usd(config.daily_usd),
    };
    let serialized = serde_json::to_string(&clean)
        .map_err(|e| format!("Failed to serialize free-lane budget config: {e}"))?;
    app_state_set_checked(FREE_LANE_BUDGET_KEY, &serialized)
        .map_err(|e| format!("Failed to save free-lane budget config: {e}"))?;
    get_free_lane_budget_snapshot()
}

pub fn record_free_lane_spend(
    tokens: u64,
    minutes: u64,
    usd: f64,
) -> Result<FreeLaneBudgetSnapshot, String> {
    let now = now_ms();
    with_db(|conn| record_free_lane_spend_with_conn(conn, tokens, minutes, usd, now))
}

pub fn classify_work_lane(
    input: &WorkLaneClassificationInput,
    budget: &FreeLaneBudgetConfig,
) -> WorkLaneDecision {
    let empty_usage = FreeLaneDailySpend::default();
    classify_work_lane_with_usage(input, budget, &empty_usage)
}

pub fn classify_work_lane_with_usage(
    input: &WorkLaneClassificationInput,
    budget: &FreeLaneBudgetConfig,
    usage: &FreeLaneDailySpend,
) -> WorkLaneDecision {
    let remaining = compute_remaining(budget, usage);
    if input.origin.trim().eq_ignore_ascii_case("builder") {
        let reason = "Builder-originated topic enters active builder mandate directly.".to_string();
        return WorkLaneDecision {
            lane: WorkLane::Builder,
            requires_authorization: false,
            reason: reason.clone(),
            reasons: vec![reason],
            remaining_free_budget: remaining,
        };
    }

    let mut reasons = Vec::new();
    if !input.housekeeping {
        reasons.push("Non-housekeeping topic requires builder mandate authorization.".to_string());
    }
    if !input.reversible {
        reasons.push("Non-reversible work requires builder mandate authorization.".to_string());
    }
    if input.odd_task_count > FREE_LANE_MAX_ODD_TASKS {
        reasons.push(format!(
            "Touches {} ODD tasks (free lane limit is {FREE_LANE_MAX_ODD_TASKS}).",
            input.odd_task_count
        ));
    }
    if input.estimated_lines > FREE_LANE_MAX_LINES {
        reasons.push(format!(
            "Estimated {} authored lines exceeds free lane limit ({FREE_LANE_MAX_LINES}).",
            input.estimated_lines
        ));
    }
    if input.estimated_minutes > FREE_LANE_MAX_MINUTES {
        reasons.push(format!(
            "Estimated {} min exceeds free lane limit ({FREE_LANE_MAX_MINUTES} min).",
            input.estimated_minutes
        ));
    }
    let est_cost = clean_non_neg_usd(input.estimated_cost_usd);
    if est_cost > remaining.usd + 1e-9
        || input.estimated_tokens > remaining.tokens
        || u64::from(input.estimated_minutes) > remaining.minutes
    {
        reasons.push("Estimated cost or time exceeds remaining free-lane daily budget.".to_string());
    }
    if budget.daily_tokens == 0 && budget.daily_minutes == 0 && budget.daily_usd <= 0.0 {
        reasons.push("Free-lane daily budget is set to zero.".to_string());
    }

    if reasons.is_empty() {
        let reason = "Small, reversible housekeeping within free-lane daily budget.".to_string();
        WorkLaneDecision {
            lane: WorkLane::Free,
            requires_authorization: false,
            reason: reason.clone(),
            reasons: vec![reason],
            remaining_free_budget: remaining,
        }
    } else {
        WorkLaneDecision {
            lane: WorkLane::Proposal,
            requires_authorization: true,
            reason: reasons[0].clone(),
            reasons,
            remaining_free_budget: remaining,
        }
    }
}

fn row_to_mandate(row: &Row<'_>) -> rusqlite::Result<MandateRecord> {
    let lane_raw: String = row.get("lane")?;
    let status_raw: String = row.get("status")?;
    let lane = WorkLane::from_str(&lane_raw).unwrap_or(WorkLane::Proposal);
    let status = MandateStatus::from_str(&status_raw).unwrap_or(MandateStatus::Proposed);
    Ok(MandateRecord {
        id: row.get("id")?,
        title: row.get("title")?,
        scope: row.get("scope")?,
        lane,
        linked_odd: row.get("linked_odd")?,
        budget_tokens: row.get::<_, i64>("budget_tokens")?.max(0) as u64,
        budget_minutes: row.get::<_, i64>("budget_minutes")?.max(0) as u64,
        budget_usd: clean_non_neg_usd(row.get("budget_usd")?),
        spent_tokens: row.get::<_, i64>("spent_tokens")?.max(0) as u64,
        spent_minutes: row.get::<_, i64>("spent_minutes")?.max(0) as u64,
        spent_usd: clean_non_neg_usd(row.get("spent_usd")?),
        host: row.get("host")?,
        worktree_path: row.get("worktree_path")?,
        worktree_branch: row.get("worktree_branch")?,
        status,
        estimated_cost_usd: clean_non_neg_usd(row.get("estimated_cost_usd")?),
        estimated_tokens: row.get::<_, i64>("estimated_tokens")?.max(0) as u64,
        estimated_minutes: row.get::<_, i64>("estimated_minutes")?.max(0) as u64,
        proposed_by_agent_id: row.get("proposed_by_agent_id")?,
        approved_by: row.get("approved_by")?,
        needs_you_item_id: row.get("needs_you_item_id")?,
        created_at_unix_ms: row.get("created_at_unix_ms")?,
        updated_at_unix_ms: row.get("updated_at_unix_ms")?,
    })
}

fn insert_mandate_row(conn: &Connection, record: &MandateRecord) -> Result<(), String> {
    conn.execute(
        "INSERT INTO mandates (
            id, title, scope, lane, linked_odd,
            budget_tokens, budget_minutes, budget_usd,
            spent_tokens, spent_minutes, spent_usd,
            host, worktree_path, worktree_branch, status,
            estimated_cost_usd, estimated_tokens, estimated_minutes,
            proposed_by_agent_id, approved_by, needs_you_item_id,
            created_at_unix_ms, updated_at_unix_ms
        ) VALUES (
            ?1, ?2, ?3, ?4, ?5,
            ?6, ?7, ?8,
            ?9, ?10, ?11,
            ?12, ?13, ?14, ?15,
            ?16, ?17, ?18,
            ?19, ?20, ?21,
            ?22, ?23
        )",
        params![
            record.id,
            record.title,
            record.scope,
            record.lane.as_str(),
            record.linked_odd,
            record.budget_tokens as i64,
            record.budget_minutes as i64,
            record.budget_usd,
            record.spent_tokens as i64,
            record.spent_minutes as i64,
            record.spent_usd,
            record.host,
            record.worktree_path,
            record.worktree_branch,
            record.status.as_str(),
            record.estimated_cost_usd,
            record.estimated_tokens as i64,
            record.estimated_minutes as i64,
            record.proposed_by_agent_id,
            record.approved_by,
            record.needs_you_item_id,
            record.created_at_unix_ms,
            record.updated_at_unix_ms,
        ],
    )
    .map_err(|e| format!("Failed to insert mandate '{}': {e}", record.id))?;
    Ok(())
}

fn build_record_from_input(
    input: CreateMandateInput,
    lane: WorkLane,
    status: MandateStatus,
    approved_by: Option<String>,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let title = input.title.trim().to_string();
    if title.is_empty() {
        return Err("Mandate title is required.".to_string());
    }
    let scope = input.scope.trim().to_string();
    if scope.is_empty() {
        return Err("Mandate scope is required.".to_string());
    }
    let est_tokens = input.estimated_tokens.unwrap_or(50_000);
    let est_minutes = input.estimated_minutes.unwrap_or(15);
    let est_usd = clean_non_neg_usd(input.estimated_cost_usd.unwrap_or(1.0));
    let budget_tokens = input.budget_tokens.unwrap_or_else(|| est_tokens.max(100_000));
    let budget_minutes = input.budget_minutes.unwrap_or_else(|| est_minutes.max(30));
    let budget_usd = clean_non_neg_usd(
        input
            .budget_usd
            .unwrap_or_else(|| if est_usd > 0.0 { est_usd.max(5.0) } else { 5.0 }),
    );
    Ok(MandateRecord {
        id: format!("mandate-{}", Uuid::new_v4().simple()),
        title,
        scope,
        lane,
        linked_odd: clean_opt_str(input.linked_odd),
        budget_tokens,
        budget_minutes,
        budget_usd,
        spent_tokens: 0,
        spent_minutes: 0,
        spent_usd: 0.0,
        host: clean_opt_str(input.host).unwrap_or_else(|| "local".to_string()),
        worktree_path: clean_opt_str(input.worktree_path),
        worktree_branch: clean_opt_str(input.worktree_branch),
        status,
        estimated_cost_usd: est_usd,
        estimated_tokens: est_tokens,
        estimated_minutes: est_minutes,
        proposed_by_agent_id: clean_opt_str(input.proposed_by_agent_id),
        approved_by,
        needs_you_item_id: None,
        created_at_unix_ms: now_unix_ms,
        updated_at_unix_ms: now_unix_ms,
    })
}

pub fn propose_mandate_with_conn(
    conn: &Connection,
    input: CreateMandateInput,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let record = build_record_from_input(
        input,
        WorkLane::Proposal,
        MandateStatus::Proposed,
        None,
        now_unix_ms,
    )?;
    insert_mandate_row(conn, &record)?;
    Ok(record)
}

pub fn create_builder_mandate_with_conn(
    conn: &Connection,
    input: CreateMandateInput,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let approver = clean_opt_str(input.approved_by.clone()).unwrap_or_else(|| "builder".to_string());
    let record = build_record_from_input(
        input,
        WorkLane::Builder,
        MandateStatus::Active,
        Some(approver),
        now_unix_ms,
    )?;
    insert_mandate_row(conn, &record)?;
    Ok(record)
}

pub fn create_free_mandate_with_conn(
    conn: &Connection,
    mut input: CreateMandateInput,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let snap = get_free_lane_budget_snapshot_with_conn(conn, now_unix_ms);
    if snap.exhausted {
        return Err("Free-lane daily budget is exhausted; propose a mandate for authorization.".to_string());
    }
    let est_tokens = input.estimated_tokens.unwrap_or(20_000);
    let est_minutes = input.estimated_minutes.unwrap_or(10);
    let est_usd = clean_non_neg_usd(input.estimated_cost_usd.unwrap_or(0.5));
    if est_tokens > snap.remaining_tokens
        || est_minutes > snap.remaining_minutes
        || est_usd > snap.remaining_usd + 1e-9
    {
        return Err(
            "Estimated work exceeds remaining free-lane daily budget; propose a mandate instead."
                .to_string(),
        );
    }
    input.budget_tokens = Some(
        input
            .budget_tokens
            .unwrap_or(snap.remaining_tokens)
            .min(snap.remaining_tokens),
    );
    input.budget_minutes = Some(
        input
            .budget_minutes
            .unwrap_or(snap.remaining_minutes)
            .min(snap.remaining_minutes),
    );
    input.budget_usd = Some(
        clean_non_neg_usd(input.budget_usd.unwrap_or(snap.remaining_usd)).min(snap.remaining_usd),
    );
    let record = build_record_from_input(
        input,
        WorkLane::Free,
        MandateStatus::Active,
        Some("free_lane_auto".to_string()),
        now_unix_ms,
    )?;
    insert_mandate_row(conn, &record)?;
    Ok(record)
}

pub fn get_mandate_with_conn(conn: &Connection, id: &str) -> Result<Option<MandateRecord>, String> {
    let trimmed = id.trim();
    if trimmed.is_empty() {
        return Err("Mandate id is required.".to_string());
    }
    conn.query_row(
        "SELECT * FROM mandates WHERE id = ?1",
        params![trimmed],
        row_to_mandate,
    )
    .optional()
    .map_err(|e| format!("Failed to query mandate '{trimmed}': {e}"))
}

pub fn list_mandates_with_conn(
    conn: &Connection,
    status_filter: Option<MandateStatus>,
) -> Result<Vec<MandateRecord>, String> {
    let mut records = Vec::new();
    if let Some(status) = status_filter {
        let mut stmt = conn
            .prepare("SELECT * FROM mandates WHERE status = ?1 ORDER BY updated_at_unix_ms DESC, created_at_unix_ms DESC")
            .map_err(|e| format!("Failed to prepare mandate query: {e}"))?;
        let rows = stmt
            .query_map(params![status.as_str()], row_to_mandate)
            .map_err(|e| format!("Failed to list mandates: {e}"))?;
        for row in rows {
            records.push(row.map_err(|e| format!("Failed to decode mandate row: {e}"))?);
        }
    } else {
        let mut stmt = conn
            .prepare("SELECT * FROM mandates ORDER BY updated_at_unix_ms DESC, created_at_unix_ms DESC")
            .map_err(|e| format!("Failed to prepare mandate query: {e}"))?;
        let rows = stmt
            .query_map([], row_to_mandate)
            .map_err(|e| format!("Failed to list mandates: {e}"))?;
        for row in rows {
            records.push(row.map_err(|e| format!("Failed to decode mandate row: {e}"))?);
        }
    }
    Ok(records)
}

pub fn approve_mandate_with_conn(
    conn: &Connection,
    id: &str,
    approved_by: Option<&str>,
    budget_tokens: Option<u64>,
    budget_minutes: Option<u64>,
    budget_usd: Option<f64>,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let existing = get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{}' not found.", id.trim()))?;
    if !matches!(
        existing.status,
        MandateStatus::Proposed | MandateStatus::PausedBudget
    ) {
        return Err(format!(
            "Mandate '{}' cannot be approved from status '{}'.",
            existing.id,
            existing.status.as_str()
        ));
    }
    let approver = approved_by
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("builder");
    let next_tokens = budget_tokens.unwrap_or(existing.budget_tokens);
    let next_minutes = budget_minutes.unwrap_or(existing.budget_minutes);
    let next_usd = budget_usd
        .map(clean_non_neg_usd)
        .unwrap_or(existing.budget_usd);

    conn.execute(
        "UPDATE mandates
         SET status = ?2,
             approved_by = ?3,
             budget_tokens = ?4,
             budget_minutes = ?5,
             budget_usd = ?6,
             updated_at_unix_ms = ?7
         WHERE id = ?1",
        params![
            existing.id,
            MandateStatus::Active.as_str(),
            approver,
            next_tokens as i64,
            next_minutes as i64,
            next_usd,
            now_unix_ms,
        ],
    )
    .map_err(|e| format!("Failed to approve mandate '{}': {e}", existing.id))?;
    get_mandate_with_conn(conn, &existing.id)?
        .ok_or_else(|| format!("Mandate '{}' disappeared after approval.", existing.id))
}

pub fn reject_mandate_with_conn(
    conn: &Connection,
    id: &str,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let existing = get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{}' not found.", id.trim()))?;
    if matches!(existing.status, MandateStatus::Merged | MandateStatus::Canceled) {
        return Err(format!(
            "Mandate '{}' cannot be rejected from status '{}'.",
            existing.id,
            existing.status.as_str()
        ));
    }
    conn.execute(
        "UPDATE mandates SET status = ?2, updated_at_unix_ms = ?3 WHERE id = ?1",
        params![existing.id, MandateStatus::Canceled.as_str(), now_unix_ms],
    )
    .map_err(|e| format!("Failed to reject mandate '{}': {e}", existing.id))?;
    get_mandate_with_conn(conn, &existing.id)?
        .ok_or_else(|| format!("Mandate '{}' disappeared after rejection.", existing.id))
}

pub fn update_mandate_worktree_with_conn(
    conn: &Connection,
    id: &str,
    worktree_path: Option<&str>,
    worktree_branch: Option<&str>,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let existing = get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{}' not found.", id.trim()))?;
    let clean_path = worktree_path.map(str::trim).filter(|s| !s.is_empty());
    let clean_branch = worktree_branch.map(str::trim).filter(|s| !s.is_empty());
    conn.execute(
        "UPDATE mandates
         SET worktree_path = ?2,
             worktree_branch = ?3,
             updated_at_unix_ms = ?4
         WHERE id = ?1",
        params![existing.id, clean_path, clean_branch, now_unix_ms],
    )
    .map_err(|e| format!("Failed to update mandate worktree '{}': {e}", existing.id))?;
    get_mandate_with_conn(conn, &existing.id)?
        .ok_or_else(|| format!("Mandate '{}' disappeared after worktree update.", existing.id))
}

pub fn mark_mandate_status_with_conn(
    conn: &Connection,
    id: &str,
    status: MandateStatus,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    let existing = get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{}' not found.", id.trim()))?;
    conn.execute(
        "UPDATE mandates SET status = ?2, updated_at_unix_ms = ?3 WHERE id = ?1",
        params![existing.id, status.as_str(), now_unix_ms],
    )
    .map_err(|e| format!("Failed to update mandate status '{}': {e}", existing.id))?;
    get_mandate_with_conn(conn, &existing.id)?
        .ok_or_else(|| format!("Mandate '{}' disappeared after status update.", existing.id))
}

fn should_pause_for_budget(m: &MandateRecord) -> bool {
    let token_hit = m.budget_tokens > 0 && m.spent_tokens >= m.budget_tokens;
    let minute_hit = m.budget_minutes > 0 && m.spent_minutes >= m.budget_minutes;
    let usd_hit = m.budget_usd > 0.0 && m.spent_usd + 1e-9 >= m.budget_usd;
    token_hit || minute_hit || usd_hit
}

fn build_budget_pause_work_item_request(mandate: &MandateRecord) -> Value {
    let agent_id = mandate
        .proposed_by_agent_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.eq_ignore_ascii_case("argos") {
                crate::persist::ARGOS_PRIMARY_AGENT_ID
            } else {
                s
            }
        })
        .unwrap_or(crate::persist::ARGOS_PRIMARY_AGENT_ID);
    json!({
        "agentId": agent_id,
        "title": format!("Mandate budget paused: {}", mandate.title),
        "description": format!(
            "Mandate {} ({}) reached its budget limit. Scope: {}",
            mandate.id,
            mandate.linked_odd.as_deref().unwrap_or("no linked ODD"),
            mandate.scope
        ),
        "status": "needs_you",
        "question": format!(
            "Mandate '{}' reached its budget ({}/{} tokens, {}/{} min, ${:.2}/${:.2}). Increase budget, mark ready, or cancel?",
            mandate.title,
            mandate.spent_tokens,
            mandate.budget_tokens,
            mandate.spent_minutes,
            mandate.budget_minutes,
            mandate.spent_usd,
            mandate.budget_usd
        ),
        "options": [
            {
                "id": "increase_budget",
                "label": "Increase budget & resume",
                "recommended": true
            },
            {
                "id": "mark_ready",
                "label": "Mark mandate ready for integration"
            },
            {
                "id": "cancel_mandate",
                "label": "Cancel mandate"
            }
        ],
        "worktreeBranch": mandate.worktree_branch,
        "worktreePath": mandate.worktree_path,
    })
}

pub fn apply_mandate_spend_with_conn(
    conn: &Connection,
    id: &str,
    delta_tokens: u64,
    delta_minutes: u64,
    delta_usd: f64,
    now_unix_ms: i64,
) -> Result<(MandateRecord, bool), String> {
    let mut record = get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{}' not found.", id.trim()))?;
    let clean_usd = clean_non_neg_usd(delta_usd);
    record.spent_tokens = record.spent_tokens.saturating_add(delta_tokens);
    record.spent_minutes = record.spent_minutes.saturating_add(delta_minutes);
    record.spent_usd = clean_non_neg_usd(record.spent_usd + clean_usd);
    record.updated_at_unix_ms = now_unix_ms;

    if record.lane == WorkLane::Free {
        let _ = record_free_lane_spend_with_conn(
            conn,
            delta_tokens,
            delta_minutes,
            clean_usd,
            now_unix_ms,
        )?;
    }

    let mut needs_you_to_create = false;
    if record.status == MandateStatus::Active && should_pause_for_budget(&record) {
        record.status = MandateStatus::PausedBudget;
        if record.needs_you_item_id.is_none() {
            needs_you_to_create = true;
        }
    }

    conn.execute(
        "UPDATE mandates
         SET spent_tokens = ?2,
             spent_minutes = ?3,
             spent_usd = ?4,
             status = ?5,
             updated_at_unix_ms = ?6
         WHERE id = ?1",
        params![
            record.id,
            record.spent_tokens as i64,
            record.spent_minutes as i64,
            record.spent_usd,
            record.status.as_str(),
            record.updated_at_unix_ms,
        ],
    )
    .map_err(|e| format!("Failed to update mandate spend '{}': {e}", record.id))?;

    Ok((record, needs_you_to_create))
}

pub fn set_mandate_needs_you_item_with_conn(
    conn: &Connection,
    id: &str,
    item_id: &str,
    now_unix_ms: i64,
) -> Result<MandateRecord, String> {
    conn.execute(
        "UPDATE mandates
         SET needs_you_item_id = COALESCE(needs_you_item_id, ?2),
             updated_at_unix_ms = ?3
         WHERE id = ?1",
        params![id, item_id, now_unix_ms],
    )
    .map_err(|e| format!("Failed to link Needs You item to mandate '{id}': {e}"))?;
    get_mandate_with_conn(conn, id)?
        .ok_or_else(|| format!("Mandate '{id}' disappeared after linking Needs You item."))
}

pub fn record_mandate_spend_with_conn_and_items(
    conn: &Connection,
    agents_root: &Path,
    id: &str,
    delta_tokens: u64,
    delta_minutes: u64,
    delta_usd: f64,
    now_unix_ms: i64,
) -> Result<(MandateRecord, bool), String> {
    let (record, should_park) =
        apply_mandate_spend_with_conn(conn, id, delta_tokens, delta_minutes, delta_usd, now_unix_ms)?;
    if !should_park {
        return Ok((record, false));
    }
    let item_req = build_budget_pause_work_item_request(&record);
    let created = crate::agent_items::create_agent_work_item_at(agents_root, &item_req)?;
    let item_id = created
        .get("item")
        .and_then(|v| v.get("id"))
        .and_then(Value::as_str)
        .ok_or_else(|| "Created Needs You item missing id.".to_string())?;
    let updated = set_mandate_needs_you_item_with_conn(conn, &record.id, item_id, now_unix_ms)?;
    Ok((updated, true))
}

pub fn propose_mandate(input: CreateMandateInput) -> Result<MandateRecord, String> {
    let now = now_ms();
    let record = with_db(|conn| propose_mandate_with_conn(conn, input, now))?;
    publish_mandate_event("mandate.proposed", &record);
    Ok(record)
}

pub fn create_builder_mandate(input: CreateMandateInput) -> Result<MandateRecord, String> {
    let now = now_ms();
    let record = with_db(|conn| create_builder_mandate_with_conn(conn, input, now))?;
    publish_mandate_event("mandate.created", &record);
    Ok(record)
}

pub fn list_mandates_store(status_filter: Option<MandateStatus>) -> Result<Vec<MandateRecord>, String> {
    with_db(|conn| list_mandates_with_conn(conn, status_filter))
}

pub fn get_mandate(id: &str) -> Result<Option<MandateRecord>, String> {
    with_db(|conn| get_mandate_with_conn(conn, id))
}

pub fn update_mandate_worktree_info(
    id: &str,
    worktree_path: Option<&str>,
    worktree_branch: Option<&str>,
) -> Result<MandateRecord, String> {
    let now = now_ms();
    let record = with_db(|conn| {
        update_mandate_worktree_with_conn(conn, id, worktree_path, worktree_branch, now)
    })?;
    publish_mandate_event("mandate.updated", &record);
    Ok(record)
}

pub fn mark_mandate_status(id: &str, status: MandateStatus) -> Result<MandateRecord, String> {
    let now = now_ms();
    let record = with_db(|conn| mark_mandate_status_with_conn(conn, id, status, now))?;
    publish_mandate_event("mandate.updated", &record);
    Ok(record)
}

pub fn mark_mandate_ready(id: &str) -> Result<MandateRecord, String> {
    mark_mandate_status(id, MandateStatus::Ready)
}

pub fn mark_mandate_merged(id: &str) -> Result<MandateRecord, String> {
    mark_mandate_status(id, MandateStatus::Merged)
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MandateConflictReport {
    pub mandate_id: String,
    pub branch_name: String,
    pub integration_path: String,
    pub integration_branch: String,
    pub conflicts: Vec<String>,
    pub conflicting_mandates: Vec<ConflictingMandateInfo>,
    pub message: String,
}

fn build_conflict_report(res: &IntegrationMergeResult) -> MandateConflictReport {
    MandateConflictReport {
        mandate_id: res.mandate_id.clone(),
        branch_name: res.branch_name.clone(),
        integration_path: res.integration_path.to_string_lossy().to_string(),
        integration_branch: res.integration_branch.clone(),
        conflicts: res.conflicts.clone(),
        conflicting_mandates: res.conflicting_mandates.clone(),
        message: res.message.clone(),
    }
}

fn open_mandates_db_at(db_path: &Path) -> Result<Connection, String> {
    if let Some(parent) = db_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create mandate DB directory: {e}"))?;
    }
    let conn = Connection::open(db_path)
        .map_err(|e| format!("Failed to open mandate DB '{}': {e}", db_path.display()))?;
    ensure_mandates_schema(&conn)?;
    Ok(conn)
}

fn mandate_worktree_slug(mandate: &MandateRecord) -> String {
    if let Some(existing_branch) = mandate.worktree_branch.as_deref() {
        let trimmed = existing_branch.trim();
        if validate_mandate_branch_name(trimmed).is_ok() {
            if let Some(slug) = trimmed.strip_prefix("mandate/") {
                return slug.to_string();
            }
        }
    }
    let mut base = String::new();
    let mut prev_dash = true;
    for ch in mandate.title.chars() {
        if ch.is_ascii_alphanumeric() {
            base.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash {
            base.push('-');
            prev_dash = true;
        }
        if base.len() >= 48 {
            break;
        }
    }
    let base = base.trim_matches('-');
    let id_core = mandate
        .id
        .strip_prefix("mandate-")
        .unwrap_or(&mandate.id)
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect::<String>();
    let suffix = if id_core.is_empty() {
        "slice".to_string()
    } else {
        id_core
    };
    if base.is_empty() {
        format!("work-{suffix}")
    } else {
        format!("{base}-{suffix}")
    }
}

fn collect_merged_mandate_branches(conn: &Connection) -> Result<Vec<(String, String)>, String> {
    let merged = list_mandates_with_conn(conn, Some(MandateStatus::Merged))?;
    Ok(merged
        .into_iter()
        .filter_map(|m| {
            let branch = m.worktree_branch?;
            Some((m.id, branch))
        })
        .collect())
}

/// Provisions an isolated mandate worktree (`mandate/<slug>`) under `repo_root/.kite/worktrees/`
/// and attaches its `worktree_path` + `worktree_branch` to the persisted mandate record in `db_path`.
pub fn provision_mandate_worktree_and_attach(
    db_path: &Path,
    repo_root: &Path,
    mandate_id: &str,
) -> Result<(MandateRecord, MandateWorktreeProvision), String> {
    let mandate = {
        let conn = open_mandates_db_at(db_path)?;
        get_mandate_with_conn(&conn, mandate_id)?
            .ok_or_else(|| format!("Mandate '{}' not found.", mandate_id.trim()))?
    };
    let slug = mandate_worktree_slug(&mandate);
    let provision = provision_mandate_worktree(repo_root, &mandate.id, &slug)?;
    let wt_str = provision.worktree_path.to_string_lossy().to_string();
    let updated = {
        let conn = open_mandates_db_at(db_path)?;
        update_mandate_worktree_with_conn(
            &conn,
            &mandate.id,
            Some(&wt_str),
            Some(&provision.branch_name),
            now_ms(),
        )?
    };
    Ok((updated, provision))
}

/// Auto-merges a `Ready` mandate's branch into the persistent `kite/integration` worktree.
/// On clean merge, marks the mandate `Merged` in `db_path`. On conflict, leaves it `Ready` and
/// returns the conflict attribution report naming both conflicting mandates.
pub fn integrate_ready_mandate_with_remote(
    db_path: &Path,
    repo_root: &Path,
    mandate_id: &str,
    remote_or_url: Option<&str>,
) -> Result<(MandateRecord, IntegrationMergeResult), String> {
    let (mandate, existing_merged) = {
        let conn = open_mandates_db_at(db_path)?;
        let mandate = get_mandate_with_conn(&conn, mandate_id)?
            .ok_or_else(|| format!("Mandate '{}' not found.", mandate_id.trim()))?;
        let existing_merged = collect_merged_mandate_branches(&conn)?;
        (mandate, existing_merged)
    };
    if mandate.status != MandateStatus::Ready {
        return Err(format!(
            "Mandate '{}' must be in 'ready' status before integration (found '{}').",
            mandate.id,
            mandate.status.as_str()
        ));
    }
    let branch_name = mandate
        .worktree_branch
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| format!("Mandate '{}' has no worktree branch to integrate.", mandate.id))?;

    if let Some(remote) = remote_or_url.map(str::trim).filter(|s| !s.is_empty()) {
        fetch_remote_mandate_branch(repo_root, remote, branch_name)?;
    }

    let merge_res = auto_merge_ready_mandate_into_integration(
        repo_root,
        &mandate.id,
        branch_name,
        &existing_merged,
    )?;

    let final_record = if merge_res.merged {
        let conn = open_mandates_db_at(db_path)?;
        mark_mandate_status_with_conn(&conn, &mandate.id, MandateStatus::Merged, now_ms())?
    } else {
        mandate
    };

    Ok((final_record, merge_res))
}

/// Local wrapper for `integrate_ready_mandate_with_remote` without an explicit remote fetch URL.
pub fn integrate_ready_mandate(
    db_path: &Path,
    repo_root: &Path,
    mandate_id: &str,
) -> Result<(MandateRecord, IntegrationMergeResult), String> {
    integrate_ready_mandate_with_remote(db_path, repo_root, mandate_id, None)
}

pub fn record_mandate_spend_delta(
    id: &str,
    delta_tokens: u64,
    delta_minutes: u64,
    delta_usd: f64,
) -> Result<(MandateRecord, bool), String> {
    let now = now_ms();
    let (mut record, should_park) = with_db(|conn| {
        apply_mandate_spend_with_conn(conn, id, delta_tokens, delta_minutes, delta_usd, now)
    })?;

    let mut created_item = false;
    if should_park {
        let item_req = build_budget_pause_work_item_request(&record);
        // Invoke outside db_connection() lock to avoid lock-order contention with agent_items/notifications.
        let res = crate::agent_items::create_agent_work_item(Some(item_req))?;
        if let Some(item_id) = res
            .get("item")
            .and_then(|v| v.get("id"))
            .and_then(Value::as_str)
        {
            record = with_db(|conn| set_mandate_needs_you_item_with_conn(conn, &record.id, item_id, now))?;
            created_item = true;
        }
    }
    publish_mandate_event("mandate.updated", &record);
    Ok((record, created_item))
}

fn publish_mandate_event(event_name: &str, record: &MandateRecord) {
    if let Ok(payload) = serde_json::to_value(record) {
        crate::remote::publish_remote_event(event_name, json!({ "mandate": payload }));
    }
}

#[tauri::command]
pub fn list_mandates(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let status_filter = req
        .get("status")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("all"))
        .map(MandateStatus::from_str)
        .transpose()?;
    let mandates = list_mandates_store(status_filter)?;
    Ok(json!({ "mandates": mandates }))
}

#[tauri::command]
pub fn create_mandate(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let input: CreateMandateInput =
        serde_json::from_value(req).map_err(|e| format!("Invalid mandate request: {e}"))?;
    let now = now_ms();

    let (record, decision) = with_db(|conn| {
        let snap = get_free_lane_budget_snapshot_with_conn(conn, now);
        let inferred_input = WorkLaneClassificationInput {
            origin: input
                .origin
                .clone()
                .unwrap_or_else(|| "agent".to_string()),
            odd_task_count: input.odd_task_count.unwrap_or(1),
            estimated_lines: input.estimated_lines.unwrap_or(0),
            estimated_minutes: input.estimated_minutes.unwrap_or(15) as u32,
            estimated_cost_usd: input.estimated_cost_usd.unwrap_or(1.0),
            estimated_tokens: input.estimated_tokens.unwrap_or(50_000),
            reversible: input.reversible.unwrap_or(true),
            housekeeping: input.housekeeping.unwrap_or(false),
        };
        let decision =
            classify_work_lane_with_usage(&inferred_input, &snap.config, &snap.today);
        let target_lane = input.lane.unwrap_or(decision.lane);
        let record = match target_lane {
            WorkLane::Builder => create_builder_mandate_with_conn(conn, input, now)?,
            WorkLane::Free => create_free_mandate_with_conn(conn, input, now)?,
            WorkLane::Proposal => propose_mandate_with_conn(conn, input, now)?,
        };
        Ok((record, decision))
    })?;

    publish_mandate_event("mandate.created", &record);
    Ok(json!({
        "mandate": record,
        "decision": decision,
    }))
}

#[tauri::command]
pub fn approve_mandate(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let id = req
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Mandate id is required.".to_string())?;
    let approved_by = req.get("approvedBy").and_then(Value::as_str);
    let budget_tokens = req.get("budgetTokens").and_then(Value::as_u64);
    let budget_minutes = req.get("budgetMinutes").and_then(Value::as_u64);
    let budget_usd = req.get("budgetUsd").and_then(Value::as_f64);
    let now = now_ms();
    let record = with_db(|conn| {
        approve_mandate_with_conn(
            conn,
            id,
            approved_by,
            budget_tokens,
            budget_minutes,
            budget_usd,
            now,
        )
    })?;
    publish_mandate_event("mandate.approved", &record);
    Ok(json!({ "mandate": record }))
}

#[tauri::command]
pub fn reject_mandate(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let id = req
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Mandate id is required.".to_string())?;
    let now = now_ms();
    let record = with_db(|conn| reject_mandate_with_conn(conn, id, now))?;
    publish_mandate_event("mandate.rejected", &record);
    Ok(json!({ "mandate": record }))
}

pub fn update_mandate_status_sync(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let id = req
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Mandate id is required.".to_string())?;
    let status_raw = req
        .get("status")
        .and_then(Value::as_str)
        .ok_or_else(|| "Mandate status is required.".to_string())?;
    let status = MandateStatus::from_str(status_raw)?;
    let explicit_repo_root = req
        .get("repoRoot")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from);
    let remote_url = req
        .get("remoteUrl")
        .or_else(|| req.get("remote"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let now = now_ms();
    let mut record = with_db(|conn| mark_mandate_status_with_conn(conn, id, status, now))?;
    if req.get("worktreePath").is_some() || req.get("worktreeBranch").is_some() {
        let wp = req.get("worktreePath").and_then(Value::as_str);
        let wb = req.get("worktreeBranch").and_then(Value::as_str);
        record = with_db(|conn| update_mandate_worktree_with_conn(conn, id, wp, wb, now))?;
    }

    let mut worktree_provision: Option<MandateWorktreeProvision> = None;
    let mut integration_merge: Option<IntegrationMergeResult> = None;
    let mut conflict_report: Option<MandateConflictReport> = None;

    if status == MandateStatus::Active {
        if let Some(repo_root) = explicit_repo_root.as_deref() {
            let slug = mandate_worktree_slug(&record);
            let prov = provision_mandate_worktree(repo_root, &record.id, &slug)?;
            let wt_str = prov.worktree_path.to_string_lossy().to_string();
            record = with_db(|conn| {
                update_mandate_worktree_with_conn(
                    conn,
                    &record.id,
                    Some(&wt_str),
                    Some(&prov.branch_name),
                    now_ms(),
                )
            })?;
            worktree_provision = Some(prov);
        }
    } else if status == MandateStatus::Ready {
        let resolved_repo_root = explicit_repo_root.or_else(|| {
            record
                .worktree_path
                .as_deref()
                .map(Path::new)
                .filter(|p| p.exists())
                .and_then(resolve_canonical_git_repo_root)
        });
        if let (Some(repo_root), Some(branch_name)) =
            (resolved_repo_root.as_deref(), record.worktree_branch.clone())
        {
            let existing_merged = with_db(collect_merged_mandate_branches)?;
            if let Some(remote) = remote_url.as_deref() {
                fetch_remote_mandate_branch(repo_root, remote, &branch_name)?;
            }
            let merge_res = auto_merge_ready_mandate_into_integration(
                repo_root,
                &record.id,
                &branch_name,
                &existing_merged,
            )?;
            if merge_res.merged {
                record = with_db(|conn| {
                    mark_mandate_status_with_conn(conn, &record.id, MandateStatus::Merged, now_ms())
                })?;
            } else {
                conflict_report = Some(build_conflict_report(&merge_res));
            }
            integration_merge = Some(merge_res);
        }
    }

    publish_mandate_event("mandate.updated", &record);
    let mut payload = json!({ "mandate": record });
    if let Some(prov) = worktree_provision {
        payload["worktreeProvision"] = serde_json::to_value(prov)
            .map_err(|e| format!("Failed to serialize worktreeProvision: {e}"))?;
    }
    if let Some(merge_res) = integration_merge {
        payload["integrationMerge"] = serde_json::to_value(merge_res)
            .map_err(|e| format!("Failed to serialize integrationMerge: {e}"))?;
    }
    if let Some(report) = conflict_report {
        payload["conflictReport"] = serde_json::to_value(report)
            .map_err(|e| format!("Failed to serialize conflictReport: {e}"))?;
    }
    Ok(payload)
}

#[tauri::command]
pub async fn update_mandate_status(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || update_mandate_status_sync(request))
        .await
        .map_err(|e| format!("Failed to join update_mandate_status task: {e}"))?
}

#[tauri::command]
pub fn record_mandate_spend(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let id = req
        .get("id")
        .and_then(Value::as_str)
        .ok_or_else(|| "Mandate id is required.".to_string())?;
    let tokens = req.get("tokens").and_then(Value::as_u64).unwrap_or(0);
    let minutes = req.get("minutes").and_then(Value::as_u64).unwrap_or(0);
    let usd = req.get("usd").and_then(Value::as_f64).unwrap_or(0.0);
    let (record, created_item) = record_mandate_spend_delta(id, tokens, minutes, usd)?;
    Ok(json!({
        "mandate": record,
        "needsYouItemCreated": created_item,
    }))
}

#[tauri::command]
pub fn classify_work_lane_cmd(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let input: WorkLaneClassificationInput =
        serde_json::from_value(req).map_err(|e| format!("Invalid classification input: {e}"))?;
    let now = now_ms();
    let decision = with_db(|conn| {
        let snap = get_free_lane_budget_snapshot_with_conn(conn, now);
        Ok(classify_work_lane_with_usage(&input, &snap.config, &snap.today))
    })?;
    serde_json::to_value(decision).map_err(|e| format!("Failed to serialize decision: {e}"))
}

#[tauri::command]
pub fn get_free_lane_budget(_request: Option<Value>) -> Result<Value, String> {
    let snap = get_free_lane_budget_snapshot()?;
    serde_json::to_value(snap).map_err(|e| format!("Failed to serialize budget snapshot: {e}"))
}

#[tauri::command]
pub fn set_free_lane_budget(request: Option<Value>) -> Result<Value, String> {
    let req = body(&request).cloned().unwrap_or_else(|| json!({}));
    let config: FreeLaneBudgetConfig =
        serde_json::from_value(req).map_err(|e| format!("Invalid free-lane budget config: {e}"))?;
    let snap = set_free_lane_budget_config(config)?;
    serde_json::to_value(snap).map_err(|e| format!("Failed to serialize budget snapshot: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kite-mandates-{label}-{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn open_test_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        ensure_mandates_schema(&conn).unwrap();
        conn
    }

    #[test]
    fn classifies_builder_free_and_proposal_lanes_with_boundaries() {
        let budget = FreeLaneBudgetConfig::default();
        let builder = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "builder".into(),
                odd_task_count: 5,
                estimated_lines: 1200,
                estimated_minutes: 90,
                estimated_cost_usd: 15.0,
                estimated_tokens: 500_000,
                reversible: true,
                housekeeping: false,
            },
            &budget,
        );
        assert_eq!(builder.lane, WorkLane::Builder);
        assert!(!builder.requires_authorization);

        let free = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 400,
                estimated_minutes: 30,
                estimated_cost_usd: 2.0,
                estimated_tokens: 200_000,
                reversible: true,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(free.lane, WorkLane::Free);
        assert!(!free.requires_authorization);

        let over_tasks = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 2,
                estimated_lines: 100,
                estimated_minutes: 10,
                estimated_cost_usd: 0.5,
                estimated_tokens: 10_000,
                reversible: true,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(over_tasks.lane, WorkLane::Proposal);
        assert!(over_tasks.requires_authorization);

        let over_lines = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 401,
                estimated_minutes: 10,
                estimated_cost_usd: 0.5,
                estimated_tokens: 10_000,
                reversible: true,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(over_lines.lane, WorkLane::Proposal);

        let over_minutes = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 100,
                estimated_minutes: 31,
                estimated_cost_usd: 0.5,
                estimated_tokens: 10_000,
                reversible: true,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(over_minutes.lane, WorkLane::Proposal);

        let over_budget = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 100,
                estimated_minutes: 10,
                estimated_cost_usd: 2.01,
                estimated_tokens: 10_000,
                reversible: true,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(over_budget.lane, WorkLane::Proposal);

        let non_reversible = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 50,
                estimated_minutes: 5,
                estimated_cost_usd: 0.1,
                estimated_tokens: 2_000,
                reversible: false,
                housekeeping: true,
            },
            &budget,
        );
        assert_eq!(non_reversible.lane, WorkLane::Proposal);

        let feature = classify_work_lane(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 80,
                estimated_minutes: 10,
                estimated_cost_usd: 0.25,
                estimated_tokens: 5_000,
                reversible: true,
                housekeeping: false,
            },
            &budget,
        );
        assert_eq!(feature.lane, WorkLane::Proposal);
    }

    #[test]
    fn mandate_lifecycle_auto_pauses_and_parks_single_needs_you() {
        let root = temp_dir("lifecycle");
        let conn = open_test_conn();
        let t0 = 1_765_555_200_000i64;

        let proposed = propose_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Refactor worktree sync".into(),
                scope: "Implement per-mandate worktree sync and conflict reporter".into(),
                linked_odd: Some("odd/tasks/argos-chief-agent-mandates-and-integration.md".into()),
                budget_tokens: Some(100_000),
                budget_minutes: Some(45),
                budget_usd: Some(4.0),
                host: Some("local".into()),
                estimated_cost_usd: Some(2.5),
                estimated_tokens: Some(60_000),
                estimated_minutes: Some(30),
                proposed_by_agent_id: Some("argos".into()),
                ..Default::default()
            },
            t0,
        )
        .unwrap();
        assert_eq!(proposed.status, MandateStatus::Proposed);
        assert_eq!(proposed.lane, WorkLane::Proposal);
        assert!(proposed.approved_by.is_none());

        let active = approve_mandate_with_conn(&conn, &proposed.id, Some("builder"), None, None, None, t0 + 1000)
            .unwrap();
        assert_eq!(active.status, MandateStatus::Active);
        assert_eq!(active.approved_by.as_deref(), Some("builder"));

        let with_wt = update_mandate_worktree_with_conn(
            &conn,
            &active.id,
            Some("/tmp/wt-mandate-1"),
            Some("mandate/refactor-worktree-sync"),
            t0 + 2000,
        )
        .unwrap();
        assert_eq!(with_wt.worktree_branch.as_deref(), Some("mandate/refactor-worktree-sync"));

        // Partial spend keeps mandate active and creates zero Needs You items.
        let (partial, created_first) =
            record_mandate_spend_with_conn_and_items(&conn, &root, &active.id, 40_000, 15, 1.5, t0 + 3000)
                .unwrap();
        assert_eq!(partial.status, MandateStatus::Active);
        assert!(!created_first);
        assert!(partial.needs_you_item_id.is_none());

        // Exceeding budget pauses the mandate and parks ONE Needs You item.
        let (paused, created_second) =
            record_mandate_spend_with_conn_and_items(&conn, &root, &active.id, 70_000, 10, 1.0, t0 + 4000)
                .unwrap();
        assert_eq!(paused.status, MandateStatus::PausedBudget);
        assert!(created_second);
        let first_item_id = paused.needs_you_item_id.clone().expect("needs_you_item_id should be set");

        // Subsequent spend must be idempotent and never create a duplicate Needs You item.
        let (still_paused, created_third) =
            record_mandate_spend_with_conn_and_items(&conn, &root, &active.id, 5_000, 2, 0.2, t0 + 5000)
                .unwrap();
        assert_eq!(still_paused.status, MandateStatus::PausedBudget);
        assert!(!created_third);
        assert_eq!(still_paused.needs_you_item_id.as_deref(), Some(first_item_id.as_str()));

        let listed_items = crate::agent_items::list_agent_work_items_at(
            &root,
            &json!({ "agentId": crate::persist::ARGOS_PRIMARY_AGENT_ID }),
        )
        .unwrap();
        assert_eq!(listed_items["items"].as_array().unwrap().len(), 1);
        assert_eq!(listed_items["items"][0]["status"], "needs_you");
        assert_eq!(
            listed_items["items"][0]["agentId"].as_str(),
            Some(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        );

        let ready = mark_mandate_status_with_conn(&conn, &active.id, MandateStatus::Ready, t0 + 6000).unwrap();
        assert_eq!(ready.status, MandateStatus::Ready);

        let merged = mark_mandate_status_with_conn(&conn, &active.id, MandateStatus::Merged, t0 + 7000).unwrap();
        assert_eq!(merged.status, MandateStatus::Merged);

        let all = list_mandates_with_conn(&conn, None).unwrap();
        assert_eq!(all.len(), 1);
        assert_eq!(list_mandates_with_conn(&conn, Some(MandateStatus::Merged)).unwrap().len(), 1);
        assert_eq!(list_mandates_with_conn(&conn, Some(MandateStatus::Active)).unwrap().len(), 0);

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn builder_and_reject_transitions_work_and_validate_state() {
        let conn = open_test_conn();
        let t0 = 1_765_555_200_000i64;

        let builder_m = create_builder_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Builder priority mandate".into(),
                scope: "Direct builder task".into(),
                ..Default::default()
            },
            t0,
        )
        .unwrap();
        assert_eq!(builder_m.lane, WorkLane::Builder);
        assert_eq!(builder_m.status, MandateStatus::Active);
        assert_eq!(builder_m.approved_by.as_deref(), Some("builder"));

        let canceled = reject_mandate_with_conn(&conn, &builder_m.id, t0 + 1000).unwrap();
        assert_eq!(canceled.status, MandateStatus::Canceled);
        assert!(approve_mandate_with_conn(&conn, &builder_m.id, Some("builder"), None, None, None, t0 + 2000).is_err());
    }

    #[test]
    fn free_lane_daily_budget_persists_exhausts_and_resets_next_utc_day() {
        let conn = open_test_conn();
        let day1 = 1_765_555_200_000i64; // 2025-12-12 UTC
        let day2 = day1 + 86_400_000;

        let snap = set_free_lane_budget_config_with_conn(
            &conn,
            FreeLaneBudgetConfig {
                daily_tokens: 50_000,
                daily_minutes: 20,
                daily_usd: 1.5,
            },
            day1,
        )
        .unwrap();
        assert_eq!(snap.config.daily_tokens, 50_000);
        assert!(!snap.exhausted);

        let free_m = create_free_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Clean ODD statuses".into(),
                scope: "Sync ODD task checkboxes".into(),
                estimated_tokens: Some(25_000),
                estimated_minutes: Some(10),
                estimated_cost_usd: Some(0.5),
                ..Default::default()
            },
            day1,
        )
        .unwrap();
        assert_eq!(free_m.lane, WorkLane::Free);
        assert_eq!(free_m.status, MandateStatus::Active);

        // Exhaust daily USD budget via spend
        let after_spend = record_free_lane_spend_with_conn(&conn, 50_000, 10, 1.5, day1).unwrap();
        assert!(after_spend.exhausted);
        assert_eq!(after_spend.remaining_tokens, 0);

        // Classification now routes housekeeping to Proposal while exhausted
        let decision = classify_work_lane_with_usage(
            &WorkLaneClassificationInput {
                origin: "agent".into(),
                odd_task_count: 1,
                estimated_lines: 40,
                estimated_minutes: 5,
                estimated_cost_usd: 0.1,
                estimated_tokens: 1_000,
                reversible: true,
                housekeeping: true,
            },
            &after_spend.config,
            &after_spend.today,
        );
        assert_eq!(decision.lane, WorkLane::Proposal);

        // Creating another free-lane mandate on day1 is rejected
        assert!(create_free_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Another cleanup".into(),
                scope: "More housekeeping".into(),
                estimated_tokens: Some(1_000),
                estimated_minutes: Some(5),
                estimated_cost_usd: Some(0.1),
                ..Default::default()
            },
            day1,
        )
        .is_err());

        // Next UTC day resets daily spend automatically
        let day2_snap = get_free_lane_budget_snapshot_with_conn(&conn, day2);
        assert!(!day2_snap.exhausted);
        assert_eq!(day2_snap.today.spent_tokens, 0);
        assert_eq!(day2_snap.remaining_usd, 1.5);
    }

    #[test]
    fn mandate_worktree_provision_and_integration_via_db_path() {
        let root = temp_dir("worktree-integ");
        let repo = root.join("repo");
        let db_path = root.join("studio.sqlite");
        fs::create_dir_all(&repo).unwrap();

        assert!(crate::git::run_git(&repo, &["init"]).unwrap().status.success());
        assert!(crate::git::run_git(&repo, &["config", "user.email", "test@kite.local"])
            .unwrap()
            .status
            .success());
        assert!(crate::git::run_git(&repo, &["config", "user.name", "Kite Test"])
            .unwrap()
            .status
            .success());
        fs::write(repo.join("shared.txt"), "base\n").unwrap();
        assert!(crate::git::run_git(&repo, &["add", "."]).unwrap().status.success());
        assert!(crate::git::run_git(&repo, &["commit", "-m", "chore: base"])
            .unwrap()
            .status
            .success());

        let conn = Connection::open(&db_path).unwrap();
        ensure_mandates_schema(&conn).unwrap();
        let t0 = 1_765_555_200_000i64;
        let m1 = create_builder_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "First mandate".into(),
                scope: "Edit shared file first".into(),
                ..Default::default()
            },
            t0,
        )
        .unwrap();
        let m2 = create_builder_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Second mandate".into(),
                scope: "Conflicting shared edit".into(),
                ..Default::default()
            },
            t0 + 10,
        )
        .unwrap();
        drop(conn);

        let (m1_attached, prov1) =
            provision_mandate_worktree_and_attach(&db_path, &repo, &m1.id).unwrap();
        assert_eq!(
            m1_attached.worktree_path.as_deref(),
            Some(prov1.worktree_path.to_string_lossy().as_ref())
        );
        assert_eq!(
            m1_attached.worktree_branch.as_deref(),
            Some(prov1.branch_name.as_str())
        );

        let (_m2_attached, prov2) =
            provision_mandate_worktree_and_attach(&db_path, &repo, &m2.id).unwrap();

        fs::write(prov1.worktree_path.join("shared.txt"), "first edit\n").unwrap();
        assert!(crate::git::run_git(&prov1.worktree_path, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov1.worktree_path, &["commit", "-m", "feat: m1 edit"])
                .unwrap()
                .status
                .success()
        );

        fs::write(prov2.worktree_path.join("shared.txt"), "second edit\n").unwrap();
        assert!(crate::git::run_git(&prov2.worktree_path, &["add", "shared.txt"])
            .unwrap()
            .status
            .success());
        assert!(
            crate::git::run_git(&prov2.worktree_path, &["commit", "-m", "feat: m2 edit"])
                .unwrap()
                .status
                .success()
        );

        // Mark m1 ready and integrate -> merges cleanly and transitions to Merged.
        {
            let conn = Connection::open(&db_path).unwrap();
            mark_mandate_status_with_conn(&conn, &m1.id, MandateStatus::Ready, t0 + 100).unwrap();
        }
        let (m1_after, res1) = integrate_ready_mandate(&db_path, &repo, &m1.id).unwrap();
        assert!(res1.merged);
        assert_eq!(m1_after.status, MandateStatus::Merged);

        // Mark m2 ready and integrate -> detects conflict against m1, stays Ready, names both.
        {
            let conn = Connection::open(&db_path).unwrap();
            mark_mandate_status_with_conn(&conn, &m2.id, MandateStatus::Ready, t0 + 200).unwrap();
        }
        let (m2_after, res2) = integrate_ready_mandate(&db_path, &repo, &m2.id).unwrap();
        assert!(!res2.merged);
        assert_eq!(m2_after.status, MandateStatus::Ready);
        assert_eq!(res2.conflicts, vec!["shared.txt"]);
        assert!(res2.conflicting_mandates.iter().any(|c| c.mandate_id == m1.id));
        assert!(res2.conflicting_mandates.iter().any(|c| c.mandate_id == m2.id));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn budget_pause_needs_you_defaults_and_normalizes_to_argos_primary_agent_id() {
        let root = temp_dir("budget-pause-argos-id");
        let conn = open_test_conn();
        let t0 = 1_765_555_200_000i64;

        let builder_m = create_builder_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Builder budget pause test".into(),
                scope: "Verify Needs You agentId defaults to ARGOS_PRIMARY_AGENT_ID".into(),
                budget_tokens: Some(1_000),
                proposed_by_agent_id: None,
                ..Default::default()
            },
            t0,
        )
        .unwrap();

        let req = build_budget_pause_work_item_request(&builder_m);
        assert_eq!(
            req["agentId"].as_str(),
            Some(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        );

        let (paused, created) =
            record_mandate_spend_with_conn_and_items(&conn, &root, &builder_m.id, 1_500, 1, 0.1, t0 + 100)
                .unwrap();
        assert_eq!(paused.status, MandateStatus::PausedBudget);
        assert!(created);

        let listed = crate::agent_items::list_agent_work_items_at(
            &root,
            &json!({ "agentId": crate::persist::ARGOS_PRIMARY_AGENT_ID }),
        )
        .unwrap();
        let items = listed["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(
            items[0]["agentId"].as_str(),
            Some(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        );

        let legacy_argos_m = propose_mandate_with_conn(
            &conn,
            CreateMandateInput {
                title: "Legacy argos alias".into(),
                scope: "Verify literal argos normalizes to ARGOS_PRIMARY_AGENT_ID".into(),
                proposed_by_agent_id: Some("argos".into()),
                ..Default::default()
            },
            t0 + 200,
        )
        .unwrap();
        let legacy_req = build_budget_pause_work_item_request(&legacy_argos_m);
        assert_eq!(
            legacy_req["agentId"].as_str(),
            Some(crate::persist::ARGOS_PRIMARY_AGENT_ID)
        );

        let _ = fs::remove_dir_all(&root);
    }
}
