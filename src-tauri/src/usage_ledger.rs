use crate::persist::{agents, db_connection, threads};
use crate::quota::types::ProviderQuotaStatus;
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LIVE_USAGE_ENTRIES: usize = 512;
const LIVE_USAGE_TTL_MS: i64 = 12 * 60 * 60 * 1000;
const QUOTA_DELTA_MIN_PCT: f64 = 0.05;
const QUOTA_OVERLAP_GRACE_MS: i64 = 5_000;
const TOP_THREADS_LIMIT: usize = 50;

#[derive(Debug, Clone)]
struct LiveUsageEntry {
    usage: Value,
    updated_at_ms: i64,
}

fn live_run_usage_map() -> &'static Mutex<HashMap<String, LiveUsageEntry>> {
    static CELL: OnceLock<Mutex<HashMap<String, LiveUsageEntry>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Clone)]
struct LastQuotaPoll {
    used_pct: f64,
    poll_ms: i64,
}

fn last_quota_polls() -> &'static Mutex<HashMap<(String, String), LastQuotaPoll>> {
    static CELL: OnceLock<Mutex<HashMap<(String, String), LastQuotaPoll>>> = OnceLock::new();
    CELL.get_or_init(|| Mutex::new(HashMap::new()))
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Converts unix milliseconds + JS `Date.getTimezoneOffset()` minutes (minutes west of UTC,
/// e.g. `180` for UTC-3) into a local calendar day string `YYYY-MM-DD`.
pub fn format_day_with_tz(unix_ms: i64, tz_offset_minutes: i64) -> String {
    let clamped_offset = tz_offset_minutes.clamp(-14 * 60, 14 * 60);
    let secs = if unix_ms.abs() > 1_000_000_000_000 {
        unix_ms / 1000
    } else {
        unix_ms
    };
    let local_secs = secs - clamped_offset * 60;
    let days = local_secs.div_euclid(86_400);
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = (z - era * 146_097) as u32;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{:04}-{:02}-{:02}", y, m, d)
}

pub fn canonical_provider(raw: &str) -> String {
    let norm = raw.trim().to_ascii_lowercase();
    match norm.as_str() {
        "claude" | "claude-code" | "claude_code" | "anthropic" => "claude".to_string(),
        "antigravity" | "agy" => "antigravity".to_string(),
        "codex" | "openai" => "codex".to_string(),
        "gemini" | "gemini-cli" | "google" => "gemini".to_string(),
        "cursor" => "cursor".to_string(),
        "opencode" | "open-code" | "open_code" => "opencode".to_string(),
        "grok" | "xai" => "grok".to_string(),
        "droid" => "droid".to_string(),
        "copilot" | "github-copilot" => "copilot".to_string(),
        "deepseek" => "deepseek".to_string(),
        "qoder" => "qoder".to_string(),
        "" => "unknown".to_string(),
        other => other.to_string(),
    }
}

pub fn classify_turn_origin(thread: &Value, routine_id: Option<&str>) -> &'static str {
    let has_routine = routine_id.is_some_and(|s| !s.trim().is_empty())
        || thread
            .get("routineId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    if has_routine {
        return "routine";
    }
    let has_swarm = thread
        .get("swarmId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
        || thread
            .get("swarmMemberName")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    if has_swarm {
        return "swarm";
    }
    let has_subagent = thread
        .get("parentThreadId")
        .and_then(Value::as_str)
        .is_some_and(|s| !s.trim().is_empty())
        || thread
            .get("subagentRole")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    if has_subagent {
        return "subagent";
    }
    let is_autonomous = thread
        .get("startedByAgent")
        .and_then(Value::as_bool)
        .unwrap_or(false)
        || thread
            .get("campaignId")
            .and_then(Value::as_str)
            .is_some_and(|s| !s.trim().is_empty());
    if is_autonomous {
        return "autonomous";
    }
    "manual"
}

pub fn is_autonomous_origin(origin: &str) -> bool {
    origin != "manual"
}

/// Captures provider-reported usage for an active `run_id` before settlement.
pub fn capture_live_run_usage(run_id: &str, usage: &Value) {
    let rid = run_id.trim();
    if rid.is_empty() || usage.is_null() {
        return;
    }
    let now = now_ms();
    if let Ok(mut map) = live_run_usage_map().lock() {
        if map.len() >= MAX_LIVE_USAGE_ENTRIES {
            map.retain(|_, v| now.saturating_sub(v.updated_at_ms) < LIVE_USAGE_TTL_MS);
            if map.len() >= MAX_LIVE_USAGE_ENTRIES {
                if let Some(oldest_key) = map
                    .iter()
                    .min_by_key(|(_, v)| v.updated_at_ms)
                    .map(|(k, _)| k.clone())
                {
                    map.remove(&oldest_key);
                }
            }
        }
        map.insert(
            rid.to_string(),
            LiveUsageEntry {
                usage: usage.clone(),
                updated_at_ms: now,
            },
        );
    }
}

pub fn take_live_run_usage(run_id: &str) -> Option<Value> {
    let rid = run_id.trim();
    if rid.is_empty() {
        return None;
    }
    live_run_usage_map()
        .lock()
        .ok()
        .and_then(|mut map| map.remove(rid).map(|e| e.usage))
}

#[derive(Debug, Clone)]
pub struct SettledTurnLedgerInput {
    pub run_id: String,
    pub thread_id: String,
    pub thread_title: String,
    pub workspace_id: Option<String>,
    pub agent_id: Option<String>,
    pub agent_name: Option<String>,
    pub routine_id: Option<String>,
    pub origin: String,
    pub provider: String,
    pub model: Option<String>,
    pub input_tokens: i64,
    pub output_tokens: i64,
    pub cached_tokens: i64,
    pub cost_usd: f64,
    pub duration_ms: i64,
    pub is_estimated: bool,
    pub status: String,
    pub started_at_unix_ms: i64,
    pub finished_at_unix_ms: i64,
}

fn extract_i64_field(obj: &Value, keys: &[&str]) -> i64 {
    for key in keys {
        if let Some(v) = obj.get(*key).and_then(Value::as_i64) {
            if v > 0 {
                return v;
            }
        }
    }
    0
}

fn extract_f64_field(obj: &Value, keys: &[&str]) -> f64 {
    for key in keys {
        if let Some(v) = obj.get(*key).and_then(Value::as_f64) {
            if v.is_finite() && v > 0.0 {
                return v;
            }
        }
    }
    0.0
}

fn estimate_tokens_from_last_turn_items(thread: &Value, assistant_text: &str) -> (i64, i64) {
    let mut input_chars: usize = 0;
    let mut output_chars: usize = 0;
    if let Some(items) = thread.get("items").and_then(Value::as_array) {
        let mut last_user_idx: Option<usize> = None;
        for (idx, it) in items.iter().enumerate() {
            if it.get("kind").and_then(Value::as_str) == Some("user") {
                last_user_idx = Some(idx);
            }
        }
        let slice = match last_user_idx {
            Some(idx) => &items[idx..],
            None => items.as_slice(),
        };
        for it in slice {
            let kind = it.get("kind").and_then(Value::as_str).unwrap_or("");
            let text_len = it.get("text").and_then(Value::as_str).map(str::len).unwrap_or(0);
            let detail_len = it.get("detail").and_then(Value::as_str).map(str::len).unwrap_or(0);
            match kind {
                "user" => input_chars += text_len,
                "assistant" | "reasoning" => output_chars += text_len,
                "tool" | "command" => {
                    input_chars += detail_len.min(16_000);
                    output_chars += text_len.min(4_000);
                }
                _ => {}
            }
        }
    }
    if output_chars == 0 && !assistant_text.is_empty() {
        output_chars = assistant_text.len();
    }
    let in_tok = if input_chars > 0 {
        ((input_chars + 3) / 4) as i64
    } else {
        0
    };
    let out_tok = if output_chars > 0 {
        ((output_chars + 3) / 4) as i64
    } else {
        0
    };
    (in_tok, out_tok)
}

/// Builds a `SettledTurnLedgerInput` snapshot from the thread & live run metadata
/// while `threads()` lock is held; the actual SQLite insert happens after releasing locks.
pub fn build_settled_turn_input(
    run_id: &str,
    thread: &Value,
    routine_id: Option<&str>,
    started_at_ms: i64,
    finished_at_ms: i64,
    ok: bool,
    stopped: bool,
    assistant_text: &str,
    live_usage: Option<&Value>,
) -> SettledTurnLedgerInput {
    let thread_id = thread
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let thread_title = thread
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let workspace_id = thread
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let agent_id = thread
        .get("profileId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let effective_routine = routine_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            thread
                .get("routineId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let origin = classify_turn_origin(thread, effective_routine.as_deref()).to_string();
    let provider = canonical_provider(
        thread
            .get("provider")
            .and_then(Value::as_str)
            .unwrap_or("unknown"),
    );
    let model = thread
        .get("model")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let (mut input_tokens, mut output_tokens, cached_tokens, cost_usd, usage_duration_secs) =
        if let Some(u) = live_usage {
            (
                extract_i64_field(u, &["inputTokens", "input_tokens", "prompt_tokens"]),
                extract_i64_field(u, &["outputTokens", "output_tokens", "completion_tokens"]),
                extract_i64_field(
                    u,
                    &[
                        "cachedInputTokens",
                        "cached_input_tokens",
                        "cachedReadTokens",
                        "cache_read_input_tokens",
                    ],
                ),
                extract_f64_field(u, &["costUsd", "cost_usd", "total_cost_usd"]),
                extract_f64_field(u, &["durationSeconds", "duration_seconds"]),
            )
        } else {
            (0, 0, 0, 0.0, 0.0)
        };

    let is_estimated = input_tokens == 0 && output_tokens == 0 && cached_tokens == 0;
    if is_estimated {
        let (est_in, est_out) = estimate_tokens_from_last_turn_items(thread, assistant_text);
        input_tokens = est_in;
        output_tokens = est_out;
    }

    let wall_duration_ms = finished_at_ms.saturating_sub(started_at_ms).max(0);
    let duration_ms = if usage_duration_secs > 0.0 {
        (usage_duration_secs * 1000.0).round() as i64
    } else {
        wall_duration_ms
    };

    let status = if stopped {
        "stopped".to_string()
    } else if ok {
        "completed".to_string()
    } else {
        "error".to_string()
    };

    SettledTurnLedgerInput {
        run_id: run_id.to_string(),
        thread_id,
        thread_title,
        workspace_id,
        agent_id,
        agent_name: None,
        routine_id: effective_routine,
        origin,
        provider,
        model,
        input_tokens,
        output_tokens,
        cached_tokens,
        cost_usd,
        duration_ms,
        is_estimated,
        status,
        started_at_unix_ms: started_at_ms,
        finished_at_unix_ms: finished_at_ms,
    }
}

pub fn record_settled_turn_in_conn(
    conn: &Connection,
    input: &SettledTurnLedgerInput,
) -> Result<(), rusqlite::Error> {
    if input.run_id.trim().is_empty() || input.thread_id.trim().is_empty() {
        return Ok(());
    }
    let total_tokens = input
        .input_tokens
        .saturating_add(input.output_tokens)
        .saturating_add(input.cached_tokens);
    let day_utc = format_day_with_tz(input.finished_at_unix_ms, 0);

    conn.execute(
        "INSERT OR IGNORE INTO turn_usage_ledger (
            run_id, thread_id, thread_title, workspace_id,
            agent_id, agent_name, routine_id, origin,
            provider, model, input_tokens, output_tokens, cached_tokens, total_tokens,
            cost_usd, duration_ms, is_estimated, quota_delta_pct, status,
            started_at_unix_ms, finished_at_unix_ms, day_utc
        ) VALUES (
            ?1, ?2, ?3, ?4,
            ?5, ?6, ?7, ?8,
            ?9, ?10, ?11, ?12, ?13, ?14,
            ?15, ?16, ?17, 0.0, ?18,
            ?19, ?20, ?21
        )",
        params![
            input.run_id,
            input.thread_id,
            input.thread_title,
            input.workspace_id,
            input.agent_id,
            input.agent_name,
            input.routine_id,
            input.origin,
            input.provider,
            input.model,
            input.input_tokens,
            input.output_tokens,
            input.cached_tokens,
            total_tokens,
            input.cost_usd,
            input.duration_ms,
            if input.is_estimated { 1i64 } else { 0i64 },
            input.status,
            input.started_at_unix_ms,
            input.finished_at_unix_ms,
            day_utc,
        ],
    )?;
    Ok(())
}

/// Persists a settled turn to SQLite (resolving live agent display name if present).
pub fn record_settled_turn(mut input: SettledTurnLedgerInput) {
    if input.agent_name.is_none() {
        if let Some(ref aid) = input.agent_id {
            if let Ok(list) = agents().lock() {
                if let Some(found) = list.iter().find(|a| a.id == *aid) {
                    input.agent_name = Some(found.name.clone());
                }
            }
        }
    }
    if let Ok(conn) = db_connection().lock() {
        let _ = record_settled_turn_in_conn(&conn, &input);
    }
}

fn turn_burn_weight(input_tokens: i64, output_tokens: i64, cached_tokens: i64, duration_ms: i64) -> f64 {
    // Weighted proxy for subscription quota cost: output weighs more, cached reads weigh less.
    let weighted_tokens =
        (input_tokens.max(0) as f64) + (output_tokens.max(0) as f64 * 3.0) + (cached_tokens.max(0) as f64 * 0.2);
    if weighted_tokens > 0.0 {
        weighted_tokens
    } else {
        (duration_ms.max(100) as f64) / 10.0
    }
}

/// Attributes a real subscription quota usage increase (`next_used_pct - prev_used_pct`)
/// proportionally across settled turns of the same provider overlapping `[prev_poll_ms, curr_poll_ms]`.
pub fn attribute_quota_delta_in_conn(
    conn: &Connection,
    provider_raw: &str,
    window_name: &str,
    prev_used_pct: f64,
    next_used_pct: f64,
    prev_poll_ms: i64,
    curr_poll_ms: i64,
) -> Result<usize, rusqlite::Error> {
    let delta_pct = next_used_pct - prev_used_pct;
    if !delta_pct.is_finite() || delta_pct < QUOTA_DELTA_MIN_PCT || delta_pct >= 100.0 {
        return Ok(0);
    }
    if curr_poll_ms <= prev_poll_ms {
        return Ok(0);
    }

    let provider = canonical_provider(provider_raw);
    let window_start = prev_poll_ms.saturating_sub(QUOTA_OVERLAP_GRACE_MS);

    let mut stmt = conn.prepare(
        "SELECT run_id, input_tokens, output_tokens, cached_tokens, duration_ms
         FROM turn_usage_ledger
         WHERE provider = ?1
           AND finished_at_unix_ms >= ?2
           AND started_at_unix_ms <= ?3",
    )?;
    let rows = stmt
        .query_map(params![provider, window_start, curr_poll_ms], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, i64>(4)?,
            ))
        })?
        .filter_map(Result::ok)
        .collect::<Vec<_>>();

    let attributed_runs = rows.len();
    if attributed_runs > 0 {
        let weights: Vec<(String, f64)> = rows
            .into_iter()
            .map(|(rid, inp, out, cache, dur)| (rid, turn_burn_weight(inp, out, cache, dur)))
            .collect();
        let total_weight: f64 = weights.iter().map(|(_, w)| *w).sum();
        if total_weight > 0.0 {
            for (rid, w) in &weights {
                let share = delta_pct * (*w / total_weight);
                conn.execute(
                    "UPDATE turn_usage_ledger
                     SET quota_delta_pct = quota_delta_pct + ?1
                     WHERE run_id = ?2",
                    params![share, rid],
                )?;
            }
        }
    }

    let day_utc = format_day_with_tz(curr_poll_ms, 0);
    conn.execute(
        "INSERT INTO quota_delta_ledger (
            provider, window_name, prev_used_pct, next_used_pct, delta_pct,
            prev_poll_ms, curr_poll_ms, attributed_runs, day_utc
        ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
        params![
            provider,
            window_name,
            prev_used_pct,
            next_used_pct,
            delta_pct,
            prev_poll_ms,
            curr_poll_ms,
            attributed_runs as i64,
            day_utc,
        ],
    )?;

    Ok(attributed_runs)
}

/// Hook invoked by `quota::service` whenever a fresh usable `ProviderQuotaStatus` arrives.
pub fn on_fresh_quota_status(provider_raw: &str, status: &ProviderQuotaStatus) {
    if !status.is_available || !status.is_auth || status.error.is_some() {
        return;
    }
    let provider = canonical_provider(provider_raw);
    let now = if status.last_updated_ms > 0 {
        status.last_updated_ms
    } else {
        now_ms()
    };

    let (window_name, used_pct) = if let Some(primary) = status.windows.first() {
        let used = if primary.usage_percent > 0.0 {
            primary.usage_percent
        } else {
            ((1.0 - primary.remaining_fraction) * 100.0).clamp(0.0, 100.0)
        };
        (primary.name.clone(), used)
    } else {
        let used = if status.primary_usage_percent > 0.0 {
            status.primary_usage_percent
        } else {
            (100.0 - status.primary_remaining_percent).clamp(0.0, 100.0)
        };
        ("primary".to_string(), used)
    };

    if !used_pct.is_finite() {
        return;
    }

    let prev = {
        let Ok(mut map) = last_quota_polls().lock() else {
            return;
        };
        let key = (provider.clone(), window_name.clone());
        let old = map.get(&key).cloned();
        map.insert(
            key,
            LastQuotaPoll {
                used_pct,
                poll_ms: now,
            },
        );
        old
    };

    if let Some(prev_poll) = prev {
        if used_pct - prev_poll.used_pct >= QUOTA_DELTA_MIN_PCT {
            if let Ok(conn) = db_connection().lock() {
                let _ = attribute_quota_delta_in_conn(
                    &conn,
                    &provider,
                    &window_name,
                    prev_poll.used_pct,
                    used_pct,
                    prev_poll.poll_ms,
                    now,
                );
            }
        }
    }
}

#[derive(Debug, Clone)]
struct LedgerRow {
    thread_id: String,
    thread_title: String,
    workspace_id: Option<String>,
    agent_id: Option<String>,
    agent_name: Option<String>,
    routine_id: Option<String>,
    origin: String,
    provider: String,
    model: Option<String>,
    input_tokens: i64,
    output_tokens: i64,
    cached_tokens: i64,
    total_tokens: i64,
    cost_usd: f64,
    duration_ms: i64,
    is_estimated: bool,
    quota_delta_pct: f64,
    finished_at_unix_ms: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuotaConsumptionReportRequest {
    #[serde(default = "default_period")]
    pub period: String,
    #[serde(default = "default_all")]
    pub provider: String,
    #[serde(default = "default_all")]
    pub origin: String,
    #[serde(default)]
    pub tz_offset_minutes: i64,
}

fn default_period() -> String {
    "30d".to_string()
}

fn default_all() -> String {
    "all".to_string()
}

impl Default for QuotaConsumptionReportRequest {
    fn default() -> Self {
        Self {
            period: default_period(),
            provider: default_all(),
            origin: default_all(),
            tz_offset_minutes: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentLiveMeta {
    pub name: String,
    pub engine: String,
    pub avatar: Option<String>,
}

fn collect_legacy_thread_rows(
    existing_threads: &[Value],
    ledger_thread_ids: &HashSet<String>,
) -> Vec<LedgerRow> {
    let mut rows = Vec::new();
    for thread in existing_threads {
        let Some(tid) = thread.get("id").and_then(Value::as_str).map(str::trim) else {
            continue;
        };
        if tid.is_empty() || ledger_thread_ids.contains(tid) {
            continue;
        }
        let thread_title = thread
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or("")
            .trim()
            .to_string();
        let workspace_id = thread
            .get("workspaceId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let agent_id = thread
            .get("profileId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let routine_id = thread
            .get("routineId")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let origin = classify_turn_origin(thread, routine_id.as_deref()).to_string();
        let provider = canonical_provider(
            thread
                .get("provider")
                .and_then(Value::as_str)
                .unwrap_or("unknown"),
        );
        let model = thread
            .get("model")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let fallback_ts = thread
            .get("updatedAtUnixMs")
            .or_else(|| thread.get("createdAtUnixMs"))
            .and_then(Value::as_i64)
            .unwrap_or(0);

        let reported_in = thread
            .pointer("/usage/inputTokens")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(0);
        let reported_out = thread
            .pointer("/usage/outputTokens")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(0);
        let reported_cached = thread
            .pointer("/usage/cachedInputTokens")
            .and_then(Value::as_i64)
            .unwrap_or(0)
            .max(0);
        let reported_cost = thread
            .pointer("/usage/costUsd")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(0.0);
        let reported_dur_ms = thread
            .pointer("/usage/durationSeconds")
            .and_then(Value::as_f64)
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|s| (s * 1000.0).round() as i64)
            .unwrap_or(0);

        let items = thread.get("items").and_then(Value::as_array);
        // Group legacy turns by each user/assistant exchange so multi-day threads
        // land on their actual item timestamps rather than collapsing onto `updatedAtUnixMs`.
        let mut turn_buckets: Vec<(i64, i64, i64, i64)> = Vec::new();
        if let Some(arr) = items {
            let mut cur_in: usize = 0;
            let mut cur_out: usize = 0;
            let mut cur_dur_ms: i64 = 0;
            let mut cur_ts: i64 = 0;
            let mut has_any = false;

            for it in arr {
                let kind = it.get("kind").and_then(Value::as_str).unwrap_or("");
                let ts = it
                    .get("createdAtUnixMs")
                    .and_then(Value::as_i64)
                    .filter(|&v| v > 0)
                    .unwrap_or(fallback_ts);
                let text_len = it.get("text").and_then(Value::as_str).map(str::len).unwrap_or(0);
                let detail_len = it.get("detail").and_then(Value::as_str).map(str::len).unwrap_or(0);
                let item_dur_ms = it
                    .get("durationSeconds")
                    .and_then(Value::as_f64)
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|s| (s * 1000.0).round() as i64)
                    .unwrap_or(0);

                if kind == "user" && has_any {
                    let in_tok = ((cur_in + 3) / 4) as i64;
                    let out_tok = ((cur_out + 3) / 4) as i64;
                    if in_tok > 0 || out_tok > 0 {
                        turn_buckets.push((in_tok, out_tok, cur_dur_ms, cur_ts));
                    }
                    cur_in = 0;
                    cur_out = 0;
                    cur_dur_ms = 0;
                    cur_ts = ts;
                }

                match kind {
                    "user" => {
                        cur_in += text_len;
                        cur_ts = ts.max(cur_ts);
                        has_any = true;
                    }
                    "assistant" | "reasoning" => {
                        cur_out += text_len;
                        cur_dur_ms += item_dur_ms;
                        cur_ts = ts.max(cur_ts);
                        has_any = true;
                    }
                    "tool" | "command" => {
                        cur_in += detail_len.min(16_000);
                        cur_out += text_len.min(4_000);
                        cur_dur_ms += item_dur_ms;
                        cur_ts = ts.max(cur_ts);
                        has_any = true;
                    }
                    _ => {}
                }
            }
            if has_any {
                let in_tok = ((cur_in + 3) / 4) as i64;
                let out_tok = ((cur_out + 3) / 4) as i64;
                if in_tok > 0 || out_tok > 0 {
                    turn_buckets.push((in_tok, out_tok, cur_dur_ms, cur_ts));
                }
            }
        }

        let has_reported = reported_in > 0 || reported_out > 0 || reported_cached > 0;
        if turn_buckets.is_empty() && has_reported {
            let total = reported_in + reported_out + reported_cached;
            rows.push(LedgerRow {
                thread_id: tid.to_string(),
                thread_title,
                workspace_id,
                agent_id,
                agent_name: None,
                routine_id,
                origin,
                provider,
                model,
                input_tokens: reported_in,
                output_tokens: reported_out,
                cached_tokens: reported_cached,
                total_tokens: total,
                cost_usd: reported_cost,
                duration_ms: reported_dur_ms,
                is_estimated: false,
                quota_delta_pct: 0.0,
                finished_at_unix_ms: fallback_ts,
            });
            continue;
        }

        if turn_buckets.is_empty() {
            // Honest zero: never fabricate hardcoded tokens for empty legacy threads.
            continue;
        }

        let last_idx = turn_buckets.len() - 1;
        for (idx, (est_in, est_out, dur_ms, ts)) in turn_buckets.into_iter().enumerate() {
            // Use reported usage on the latest turn when present (since legacy `thread.usage`
            // held the last turn's provider report), and char-estimates on earlier turns.
            let (in_tok, out_tok, cached_tok, cost, dur, is_est) =
                if idx == last_idx && has_reported {
                    (
                        reported_in,
                        reported_out,
                        reported_cached,
                        reported_cost,
                        if reported_dur_ms > 0 {
                            reported_dur_ms
                        } else {
                            dur_ms
                        },
                        false,
                    )
                } else {
                    (est_in, est_out, 0, 0.0, dur_ms, true)
                };
            let total = in_tok + out_tok + cached_tok;
            if total <= 0 {
                continue;
            }
            rows.push(LedgerRow {
                thread_id: tid.to_string(),
                thread_title: thread_title.clone(),
                workspace_id: workspace_id.clone(),
                agent_id: agent_id.clone(),
                agent_name: None,
                routine_id: routine_id.clone(),
                origin: origin.clone(),
                provider: provider.clone(),
                model: model.clone(),
                input_tokens: in_tok,
                output_tokens: out_tok,
                cached_tokens: cached_tok,
                total_tokens: total,
                cost_usd: cost,
                duration_ms: dur,
                is_estimated: is_est,
                quota_delta_pct: 0.0,
                finished_at_unix_ms: if ts > 0 { ts } else { fallback_ts },
            });
        }
    }
    rows
}

fn round2(v: f64) -> f64 {
    if !v.is_finite() {
        0.0
    } else {
        (v * 100.0).round() / 100.0
    }
}

fn round4(v: f64) -> f64 {
    if !v.is_finite() {
        0.0
    } else {
        (v * 10_000.0).round() / 10_000.0
    }
}

/// Core report builder testable directly against an isolated SQLite connection,
/// thread snapshot, agent metadata map, and deterministic clock.
pub fn build_quota_consumption_report(
    conn: &Connection,
    existing_threads: &[Value],
    agent_meta: &HashMap<String, AgentLiveMeta>,
    req: &QuotaConsumptionReportRequest,
    now_unix_ms: i64,
) -> Value {
    let tz = req.tz_offset_minutes;
    let period = match req.period.trim().to_ascii_lowercase().as_str() {
        "today" | "1d" => "today",
        "7d" | "week" => "7d",
        "30d" | "month" => "30d",
        "all" | "lifetime" => "all",
        _ => "30d",
    };
    let provider_filter = {
        let p = req.provider.trim().to_ascii_lowercase();
        if p.is_empty() || p == "all" {
            "all".to_string()
        } else {
            canonical_provider(&p)
        }
    };
    let origin_filter = match req.origin.trim().to_ascii_lowercase().as_str() {
        "autonomous" | "auto" => "autonomous",
        "manual" => "manual",
        _ => "all",
    };

    let today_day = format_day_with_tz(now_unix_ms, tz);
    let cutoff_day = match period {
        "today" => Some(today_day.clone()),
        "7d" => Some(format_day_with_tz(now_unix_ms - 6 * 86_400_000, tz)),
        "30d" => Some(format_day_with_tz(now_unix_ms - 29 * 86_400_000, tz)),
        _ => None,
    };
    let heatmap_cutoff_day = format_day_with_tz(now_unix_ms - 181 * 86_400_000, tz);

    // 1. Load persisted ledger rows
    let mut all_rows: Vec<LedgerRow> = Vec::new();
    let mut ledger_thread_ids: HashSet<String> = HashSet::new();

    if let Ok(mut stmt) = conn.prepare(
        "SELECT thread_id, thread_title, workspace_id, agent_id, agent_name,
                routine_id, origin, provider, model,
                input_tokens, output_tokens, cached_tokens, total_tokens,
                cost_usd, duration_ms, is_estimated, quota_delta_pct, finished_at_unix_ms
         FROM turn_usage_ledger",
    ) {
        if let Ok(iter) = stmt.query_map([], |row| {
            Ok(LedgerRow {
                thread_id: row.get(0)?,
                thread_title: row.get(1)?,
                workspace_id: row.get(2)?,
                agent_id: row.get(3)?,
                agent_name: row.get(4)?,
                routine_id: row.get(5)?,
                origin: row.get(6)?,
                provider: canonical_provider(&row.get::<_, String>(7)?),
                model: row.get(8)?,
                input_tokens: row.get(9)?,
                output_tokens: row.get(10)?,
                cached_tokens: row.get(11)?,
                total_tokens: row.get(12)?,
                cost_usd: row.get(13)?,
                duration_ms: row.get(14)?,
                is_estimated: row.get::<_, i64>(15)? != 0,
                quota_delta_pct: row.get(16)?,
                finished_at_unix_ms: row.get(17)?,
            })
        }) {
            for item in iter.flatten() {
                ledger_thread_ids.insert(item.thread_id.clone());
                all_rows.push(item);
            }
        }
    }

    // 2. Non-destructive fallback for pre-ledger threads
    let legacy_rows = collect_legacy_thread_rows(existing_threads, &ledger_thread_ids);
    all_rows.extend(legacy_rows);

    // Live title lookup from current threads so renamed chats stay fresh
    let live_thread_titles: HashMap<String, String> = existing_threads
        .iter()
        .filter_map(|t| {
            let id = t.get("id").and_then(Value::as_str)?.trim().to_string();
            let title = t.get("title").and_then(Value::as_str)?.trim().to_string();
            if id.is_empty() || title.is_empty() {
                None
            } else {
                Some((id, title))
            }
        })
        .collect();

    // Available providers list (before provider filter, respecting origin/period for awareness)
    let mut available_providers_set: BTreeMap<String, i64> = BTreeMap::new();
    // 26-week heatmap respects provider + origin filters (not clipped to `today`/`7d`)
    let mut heatmap_by_day: BTreeMap<String, (i64, f64, i64, i64)> = BTreeMap::new();

    // Filtered rows matching period + provider + origin
    let mut filtered_rows: Vec<(LedgerRow, String)> = Vec::new();

    for row in all_rows {
        let day = format_day_with_tz(row.finished_at_unix_ms, tz);

        let origin_matches = match origin_filter {
            "autonomous" => is_autonomous_origin(&row.origin),
            "manual" => !is_autonomous_origin(&row.origin),
            _ => true,
        };
        if !origin_matches {
            continue;
        }

        let in_period = match &cutoff_day {
            Some(min_day) => day.as_str() >= min_day.as_str(),
            None => true,
        };
        if in_period {
            *available_providers_set
                .entry(row.provider.clone())
                .or_insert(0) += row.total_tokens;
        }

        let provider_matches = provider_filter == "all" || row.provider == provider_filter;
        if !provider_matches {
            continue;
        }

        if day.as_str() >= heatmap_cutoff_day.as_str() {
            let entry = heatmap_by_day.entry(day.clone()).or_insert((0, 0.0, 0, 0));
            entry.0 += row.total_tokens;
            entry.1 += row.quota_delta_pct;
            if is_autonomous_origin(&row.origin) {
                entry.2 += row.total_tokens;
            } else {
                entry.3 += row.total_tokens;
            }
        }

        if in_period {
            filtered_rows.push((row, day));
        }
    }

    // Aggregate summary, providers, days, agents, threads
    let mut total_tokens: i64 = 0;
    let mut input_tokens: i64 = 0;
    let mut output_tokens: i64 = 0;
    let mut cached_tokens: i64 = 0;
    let mut total_cost_usd: f64 = 0.0;
    let mut total_quota_delta_pct: f64 = 0.0;
    let mut total_duration_ms: i64 = 0;
    let mut autonomous_tokens: i64 = 0;
    let mut manual_tokens: i64 = 0;
    let mut exact_turns: usize = 0;
    let mut estimated_turns: usize = 0;
    let mut unique_threads: HashSet<String> = HashSet::new();

    #[derive(Default)]
    struct ProviderAcc {
        total_tokens: i64,
        input_tokens: i64,
        output_tokens: i64,
        cached_tokens: i64,
        quota_delta_pct: f64,
        cost_usd: f64,
        turns: usize,
        threads: HashSet<String>,
    }
    let mut provider_acc: BTreeMap<String, ProviderAcc> = BTreeMap::new();

    #[derive(Default)]
    struct DayAcc {
        total_tokens: i64,
        manual_tokens: i64,
        autonomous_tokens: i64,
        quota_delta_pct: f64,
        turns: usize,
        by_provider: BTreeMap<String, i64>,
    }
    let mut day_acc: BTreeMap<String, DayAcc> = BTreeMap::new();

    #[derive(Default)]
    struct AgentAcc {
        agent_id: Option<String>,
        fallback_name: Option<String>,
        total_tokens: i64,
        input_tokens: i64,
        output_tokens: i64,
        cached_tokens: i64,
        quota_delta_pct: f64,
        cost_usd: f64,
        autonomous_tokens: i64,
        manual_tokens: i64,
        routine_tokens: i64,
        subagent_tokens: i64,
        turns: usize,
        exact_turns: usize,
        threads: HashSet<String>,
        routines: HashSet<String>,
        days: HashSet<String>,
        duration_ms: i64,
        provider_tokens: HashMap<String, i64>,
        last_active_ms: i64,
    }
    let mut agent_acc: HashMap<String, AgentAcc> = HashMap::new();

    #[derive(Default)]
    struct ThreadAcc {
        thread_id: String,
        title: String,
        workspace_id: Option<String>,
        agent_id: Option<String>,
        fallback_agent_name: Option<String>,
        routine_id: Option<String>,
        origin: String,
        provider: String,
        model: Option<String>,
        total_tokens: i64,
        input_tokens: i64,
        output_tokens: i64,
        cached_tokens: i64,
        quota_delta_pct: f64,
        cost_usd: f64,
        turns: usize,
        exact_turns: usize,
        duration_ms: i64,
        first_at_ms: i64,
        last_at_ms: i64,
    }
    let mut thread_acc: HashMap<String, ThreadAcc> = HashMap::new();

    for (row, day) in &filtered_rows {
        let is_auto = is_autonomous_origin(&row.origin);

        total_tokens += row.total_tokens;
        input_tokens += row.input_tokens;
        output_tokens += row.output_tokens;
        cached_tokens += row.cached_tokens;
        total_cost_usd += row.cost_usd;
        total_quota_delta_pct += row.quota_delta_pct;
        total_duration_ms += row.duration_ms;
        if is_auto {
            autonomous_tokens += row.total_tokens;
        } else {
            manual_tokens += row.total_tokens;
        }
        if row.is_estimated {
            estimated_turns += 1;
        } else {
            exact_turns += 1;
        }
        unique_threads.insert(row.thread_id.clone());

        // Provider breakdown
        let p = provider_acc.entry(row.provider.clone()).or_default();
        p.total_tokens += row.total_tokens;
        p.input_tokens += row.input_tokens;
        p.output_tokens += row.output_tokens;
        p.cached_tokens += row.cached_tokens;
        p.quota_delta_pct += row.quota_delta_pct;
        p.cost_usd += row.cost_usd;
        p.turns += 1;
        p.threads.insert(row.thread_id.clone());

        // Day breakdown
        let d = day_acc.entry(day.clone()).or_default();
        d.total_tokens += row.total_tokens;
        if is_auto {
            d.autonomous_tokens += row.total_tokens;
        } else {
            d.manual_tokens += row.total_tokens;
        }
        d.quota_delta_pct += row.quota_delta_pct;
        d.turns += 1;
        *d.by_provider.entry(row.provider.clone()).or_insert(0) += row.total_tokens;

        // Agent breakdown
        let agent_key = row
            .agent_id
            .clone()
            .unwrap_or_else(|| "__direct__".to_string());
        let a = agent_acc.entry(agent_key).or_insert_with(|| AgentAcc {
            agent_id: row.agent_id.clone(),
            fallback_name: row.agent_name.clone(),
            ..Default::default()
        });
        if a.fallback_name.is_none() && row.agent_name.is_some() {
            a.fallback_name = row.agent_name.clone();
        }
        a.total_tokens += row.total_tokens;
        a.input_tokens += row.input_tokens;
        a.output_tokens += row.output_tokens;
        a.cached_tokens += row.cached_tokens;
        a.quota_delta_pct += row.quota_delta_pct;
        a.cost_usd += row.cost_usd;
        if is_auto {
            a.autonomous_tokens += row.total_tokens;
        } else {
            a.manual_tokens += row.total_tokens;
        }
        if row.origin == "routine" {
            a.routine_tokens += row.total_tokens;
        } else if row.origin == "subagent" || row.origin == "swarm" {
            a.subagent_tokens += row.total_tokens;
        }
        a.turns += 1;
        if !row.is_estimated {
            a.exact_turns += 1;
        }
        a.threads.insert(row.thread_id.clone());
        if let Some(ref rid) = row.routine_id {
            a.routines.insert(rid.clone());
        }
        a.days.insert(day.clone());
        a.duration_ms += row.duration_ms;
        *a.provider_tokens.entry(row.provider.clone()).or_insert(0) += row.total_tokens;
        a.last_active_ms = a.last_active_ms.max(row.finished_at_unix_ms);

        // Thread breakdown
        let t = thread_acc
            .entry(row.thread_id.clone())
            .or_insert_with(|| ThreadAcc {
                thread_id: row.thread_id.clone(),
                title: live_thread_titles
                    .get(&row.thread_id)
                    .cloned()
                    .unwrap_or_else(|| row.thread_title.clone()),
                workspace_id: row.workspace_id.clone(),
                agent_id: row.agent_id.clone(),
                fallback_agent_name: row.agent_name.clone(),
                routine_id: row.routine_id.clone(),
                origin: row.origin.clone(),
                provider: row.provider.clone(),
                model: row.model.clone(),
                first_at_ms: row.finished_at_unix_ms,
                last_at_ms: row.finished_at_unix_ms,
                ..Default::default()
            });
        if t.title.is_empty() && !row.thread_title.is_empty() {
            t.title = row.thread_title.clone();
        }
        if t.origin == "manual" && row.origin != "manual" {
            t.origin = row.origin.clone();
        }
        if t.routine_id.is_none() && row.routine_id.is_some() {
            t.routine_id = row.routine_id.clone();
        }
        if t.model.is_none() && row.model.is_some() {
            t.model = row.model.clone();
        }
        t.total_tokens += row.total_tokens;
        t.input_tokens += row.input_tokens;
        t.output_tokens += row.output_tokens;
        t.cached_tokens += row.cached_tokens;
        t.quota_delta_pct += row.quota_delta_pct;
        t.cost_usd += row.cost_usd;
        t.turns += 1;
        if !row.is_estimated {
            t.exact_turns += 1;
        }
        t.duration_ms += row.duration_ms;
        t.first_at_ms = t.first_at_ms.min(row.finished_at_unix_ms);
        t.last_at_ms = t.last_at_ms.max(row.finished_at_unix_ms);
    }

    // Peak day
    let peak_day = day_acc
        .iter()
        .max_by(|(day_a, acc_a), (day_b, acc_b)| {
            acc_a
                .total_tokens
                .cmp(&acc_b.total_tokens)
                .then_with(|| day_b.cmp(day_a))
        })
        .map(|(day, acc)| {
            json!({
                "day": day,
                "totalTokens": acc.total_tokens,
                "manualTokens": acc.manual_tokens,
                "autonomousTokens": acc.autonomous_tokens,
                "quotaDeltaPct": round2(acc.quota_delta_pct),
                "turnCount": acc.turns
            })
        });

    let share_of = |part: i64| -> f64 {
        if total_tokens <= 0 {
            0.0
        } else {
            round2((part as f64 / total_tokens as f64) * 100.0)
        }
    };

    // Providers sorted by tokens desc
    let mut providers_vec: Vec<(String, ProviderAcc)> = provider_acc.into_iter().collect();
    providers_vec.sort_by(|a, b| {
        b.1.total_tokens
            .cmp(&a.1.total_tokens)
            .then_with(|| a.0.cmp(&b.0))
    });
    let providers_json: Vec<Value> = providers_vec
        .into_iter()
        .map(|(prov, acc)| {
            json!({
                "provider": prov,
                "totalTokens": acc.total_tokens,
                "inputTokens": acc.input_tokens,
                "outputTokens": acc.output_tokens,
                "cachedTokens": acc.cached_tokens,
                "sharePct": share_of(acc.total_tokens),
                "quotaDeltaPct": round2(acc.quota_delta_pct),
                "estimatedCostUsd": round4(acc.cost_usd),
                "turnCount": acc.turns,
                "threadCount": acc.threads.len()
            })
        })
        .collect();

    // Agents sorted by tokens desc
    let mut agents_vec: Vec<AgentAcc> = agent_acc.into_values().collect();
    agents_vec.sort_by(|a, b| {
        b.total_tokens
            .cmp(&a.total_tokens)
            .then_with(|| b.duration_ms.cmp(&a.duration_ms))
    });
    let agents_json: Vec<Value> = agents_vec
        .into_iter()
        .map(|acc| {
            let live = acc.agent_id.as_ref().and_then(|id| agent_meta.get(id));
            let agent_name = live
                .map(|m| m.name.clone())
                .or(acc.fallback_name)
                .or_else(|| acc.agent_id.clone());
            let top_provider = acc
                .provider_tokens
                .iter()
                .max_by(|a, b| a.1.cmp(b.1).then_with(|| b.0.cmp(a.0)))
                .map(|(p, _)| p.clone())
                .or_else(|| live.map(|m| canonical_provider(&m.engine)))
                .unwrap_or_else(|| "unknown".to_string());
            let share_pct = share_of(acc.total_tokens);
            let auto_share = if acc.total_tokens > 0 {
                round2((acc.autonomous_tokens as f64 / acc.total_tokens as f64) * 100.0)
            } else {
                0.0
            };
            let avg_tokens_per_turn = if acc.turns > 0 {
                acc.total_tokens / acc.turns as i64
            } else {
                0
            };
            let efficiency_tag = if share_pct >= 35.0 && acc.turns >= 2 {
                "high_burn"
            } else if auto_share >= 60.0 && acc.autonomous_tokens > 0 {
                "autonomous_heavy"
            } else {
                "normal"
            };
            json!({
                "agentId": acc.agent_id,
                "agentName": agent_name,
                "engine": live.map(|m| canonical_provider(&m.engine)).unwrap_or_else(|| top_provider.clone()),
                "avatar": live.and_then(|m| m.avatar.clone()),
                "totalTokens": acc.total_tokens,
                "inputTokens": acc.input_tokens,
                "outputTokens": acc.output_tokens,
                "cachedTokens": acc.cached_tokens,
                "sharePct": share_pct,
                "quotaDeltaPct": round2(acc.quota_delta_pct),
                "estimatedCostUsd": round4(acc.cost_usd),
                "autonomousTokens": acc.autonomous_tokens,
                "manualTokens": acc.manual_tokens,
                "routineTokens": acc.routine_tokens,
                "subagentTokens": acc.subagent_tokens,
                "autonomousSharePct": auto_share,
                "turnCount": acc.turns,
                "threadCount": acc.threads.len(),
                "routineCount": acc.routines.len(),
                "totalDurationMs": acc.duration_ms,
                "avgTokensPerTurn": avg_tokens_per_turn,
                "topProvider": top_provider,
                "isEstimatedOnly": acc.exact_turns == 0,
                "activeDays": acc.days.len(),
                "lastActiveAtMs": acc.last_active_ms,
                "efficiencyTag": efficiency_tag
            })
        })
        .collect();

    // Top threads sorted by total_tokens desc
    let mut threads_vec: Vec<ThreadAcc> = thread_acc.into_values().collect();
    threads_vec.sort_by(|a, b| {
        b.total_tokens
            .cmp(&a.total_tokens)
            .then_with(|| b.duration_ms.cmp(&a.duration_ms))
            .then_with(|| b.last_at_ms.cmp(&a.last_at_ms))
    });
    threads_vec.truncate(TOP_THREADS_LIMIT);
    let threads_json: Vec<Value> = threads_vec
        .into_iter()
        .map(|acc| {
            let live = acc.agent_id.as_ref().and_then(|id| agent_meta.get(id));
            let agent_name = live
                .map(|m| m.name.clone())
                .or(acc.fallback_agent_name)
                .or_else(|| acc.agent_id.clone());
            let share_pct = share_of(acc.total_tokens);
            let heavy_reason = if is_autonomous_origin(&acc.origin) && acc.turns >= 3 {
                Some("autonomous_loop")
            } else if acc.duration_ms >= 5 * 60 * 1000 {
                Some("long_duration")
            } else if share_pct >= 20.0 && acc.total_tokens > 0 {
                Some("high_tokens")
            } else {
                None
            };
            json!({
                "threadId": acc.thread_id,
                "title": acc.title,
                "workspaceId": acc.workspace_id,
                "agentId": acc.agent_id,
                "agentName": agent_name,
                "routineId": acc.routine_id,
                "origin": acc.origin,
                "provider": acc.provider,
                "model": acc.model,
                "totalTokens": acc.total_tokens,
                "inputTokens": acc.input_tokens,
                "outputTokens": acc.output_tokens,
                "cachedTokens": acc.cached_tokens,
                "sharePct": share_pct,
                "quotaDeltaPct": round2(acc.quota_delta_pct),
                "estimatedCostUsd": round4(acc.cost_usd),
                "turnCount": acc.turns,
                "durationMs": acc.duration_ms,
                "isEstimated": acc.exact_turns == 0,
                "firstActiveAtMs": acc.first_at_ms,
                "lastActiveAtMs": acc.last_at_ms,
                "heavyReason": heavy_reason
            })
        })
        .collect();

    let days_json: Vec<Value> = day_acc
        .into_iter()
        .map(|(day, acc)| {
            json!({
                "day": day,
                "totalTokens": acc.total_tokens,
                "manualTokens": acc.manual_tokens,
                "autonomousTokens": acc.autonomous_tokens,
                "quotaDeltaPct": round2(acc.quota_delta_pct),
                "turnCount": acc.turns,
                "byProvider": acc.by_provider
            })
        })
        .collect();

    let heatmap_json: Vec<Value> = heatmap_by_day
        .into_iter()
        .map(|(day, (tot, qdelta, auto_tok, man_tok))| {
            json!({
                "day": day,
                "totalTokens": tot,
                "quotaDeltaPct": round2(qdelta),
                "autonomousTokens": auto_tok,
                "manualTokens": man_tok
            })
        })
        .collect();

    let mut available_providers: Vec<String> = available_providers_set.keys().cloned().collect();
    available_providers.sort();

    json!({
        "generatedAtMs": now_unix_ms,
        "period": period,
        "providerFilter": provider_filter,
        "originFilter": origin_filter,
        "availableProviders": available_providers,
        "summary": {
            "totalTokens": total_tokens,
            "inputTokens": input_tokens,
            "outputTokens": output_tokens,
            "cachedTokens": cached_tokens,
            "estimatedCostUsd": round4(total_cost_usd),
            "totalQuotaDeltaPct": round2(total_quota_delta_pct),
            "turnCount": filtered_rows.len(),
            "threadCount": unique_threads.len(),
            "totalDurationMs": total_duration_ms,
            "autonomousTokens": autonomous_tokens,
            "autonomousSharePct": share_of(autonomous_tokens),
            "manualTokens": manual_tokens,
            "manualSharePct": share_of(manual_tokens),
            "exactTurnCount": exact_turns,
            "estimatedTurnCount": estimated_turns,
            "activeDays": days_json.len(),
            "peakDay": peak_day
        },
        "providers": providers_json,
        "agents": agents_json,
        "threads": threads_json,
        "days": days_json,
        "heatmapDays": heatmap_json
    })
}

#[tauri::command]
pub fn quota_consumption_report(request: Option<Value>) -> Value {
    let req: QuotaConsumptionReportRequest = request
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default();

    let thread_snapshot = threads()
        .lock()
        .map(|list| list.clone())
        .unwrap_or_default();

    let agent_meta: HashMap<String, AgentLiveMeta> = agents()
        .lock()
        .map(|list| {
            list.iter()
                .map(|a| {
                    (
                        a.id.clone(),
                        AgentLiveMeta {
                            name: a.name.clone(),
                            engine: a.engine.clone(),
                            avatar: a.avatar.clone(),
                        },
                    )
                })
                .collect()
        })
        .unwrap_or_default();

    let now = now_ms();
    match db_connection().lock() {
        Ok(conn) => build_quota_consumption_report(&conn, &thread_snapshot, &agent_meta, &req, now),
        Err(_) => json!({
            "generatedAtMs": now,
            "period": req.period,
            "providerFilter": req.provider,
            "originFilter": req.origin,
            "availableProviders": [],
            "summary": {
                "totalTokens": 0,
                "inputTokens": 0,
                "outputTokens": 0,
                "cachedTokens": 0,
                "estimatedCostUsd": 0.0,
                "totalQuotaDeltaPct": 0.0,
                "turnCount": 0,
                "threadCount": 0,
                "totalDurationMs": 0,
                "autonomousTokens": 0,
                "autonomousSharePct": 0.0,
                "manualTokens": 0,
                "manualSharePct": 0.0,
                "exactTurnCount": 0,
                "estimatedTurnCount": 0,
                "activeDays": 0,
                "peakDay": Value::Null
            },
            "providers": [],
            "agents": [],
            "threads": [],
            "days": [],
            "heatmapDays": []
        }),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn open_test_db() -> Connection {
        let conn = Connection::open_in_memory().expect("in-memory sqlite");
        conn.execute_batch(
            "CREATE TABLE turn_usage_ledger (
                run_id TEXT PRIMARY KEY,
                thread_id TEXT NOT NULL,
                thread_title TEXT NOT NULL DEFAULT '',
                workspace_id TEXT,
                agent_id TEXT,
                agent_name TEXT,
                routine_id TEXT,
                origin TEXT NOT NULL DEFAULT 'manual',
                provider TEXT NOT NULL DEFAULT 'unknown',
                model TEXT,
                input_tokens INTEGER NOT NULL DEFAULT 0,
                output_tokens INTEGER NOT NULL DEFAULT 0,
                cached_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                cost_usd REAL NOT NULL DEFAULT 0.0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                is_estimated INTEGER NOT NULL DEFAULT 0,
                quota_delta_pct REAL NOT NULL DEFAULT 0.0,
                status TEXT NOT NULL DEFAULT 'completed',
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER NOT NULL,
                day_utc TEXT NOT NULL
            );
            CREATE TABLE quota_delta_ledger (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                provider TEXT NOT NULL,
                window_name TEXT NOT NULL,
                prev_used_pct REAL NOT NULL,
                next_used_pct REAL NOT NULL,
                delta_pct REAL NOT NULL,
                prev_poll_ms INTEGER NOT NULL,
                curr_poll_ms INTEGER NOT NULL,
                attributed_runs INTEGER NOT NULL DEFAULT 0,
                day_utc TEXT NOT NULL
            );",
        )
        .expect("schema");
        conn
    }

    #[test]
    fn canonical_provider_preserves_antigravity_and_normalizes_aliases() {
        assert_eq!(canonical_provider("antigravity"), "antigravity");
        assert_eq!(canonical_provider("agy"), "antigravity");
        assert_eq!(canonical_provider("claude-code"), "claude");
        assert_eq!(canonical_provider("open-code"), "opencode");
        assert_eq!(canonical_provider("Codex"), "codex");
        assert_eq!(canonical_provider(""), "unknown");
    }

    #[test]
    fn classify_turn_origin_distinguishes_routine_swarm_subagent_autonomous_and_manual() {
        let base = json!({ "id": "t1" });
        assert_eq!(classify_turn_origin(&base, None), "manual");
        assert_eq!(classify_turn_origin(&base, Some("routine-1")), "routine");
        assert_eq!(
            classify_turn_origin(&json!({ "id": "t2", "swarmId": "sw-1" }), None),
            "swarm"
        );
        assert_eq!(
            classify_turn_origin(&json!({ "id": "t3", "parentThreadId": "t1" }), None),
            "subagent"
        );
        assert_eq!(
            classify_turn_origin(&json!({ "id": "t4", "startedByAgent": true }), None),
            "autonomous"
        );
    }

    #[test]
    fn format_day_with_tz_respects_local_timezone_offset() {
        // 2026-12-12T01:30:00Z -> UTC day is 2026-12-12, Argentina (UTC-3 => tzOffset +180) is 2026-12-11
        let ms = 1_797_039_000_000_i64;
        assert_eq!(format_day_with_tz(ms, 0), "2026-12-12");
        assert_eq!(format_day_with_tz(ms, 180), "2026-12-11");
    }

    #[test]
    fn record_settled_turn_is_idempotent_and_attributes_quota_delta_proportionally() {
        let conn = open_test_db();
        let t0 = 1_797_000_000_000_i64;

        let run_a = SettledTurnLedgerInput {
            run_id: "run-a".to_string(),
            thread_id: "thread-a".to_string(),
            thread_title: "Refactor auth".to_string(),
            workspace_id: Some("ws-1".to_string()),
            agent_id: Some("agent-1".to_string()),
            agent_name: Some("Sentinel".to_string()),
            routine_id: Some("rt-1".to_string()),
            origin: "routine".to_string(),
            provider: "claude".to_string(),
            model: Some("claude-sonnet-4".to_string()),
            input_tokens: 3000,
            output_tokens: 1000, // weight = 3000 + 3000 = 6000
            cached_tokens: 0,
            cost_usd: 0.04,
            duration_ms: 42_000,
            is_estimated: false,
            status: "completed".to_string(),
            started_at_unix_ms: t0 + 1_000,
            finished_at_unix_ms: t0 + 43_000,
        };
        let run_b = SettledTurnLedgerInput {
            run_id: "run-b".to_string(),
            thread_id: "thread-b".to_string(),
            thread_title: "Quick question".to_string(),
            workspace_id: Some("ws-1".to_string()),
            agent_id: None,
            agent_name: None,
            routine_id: None,
            origin: "manual".to_string(),
            provider: "claude".to_string(),
            model: Some("claude-sonnet-4".to_string()),
            input_tokens: 1000,
            output_tokens: 1000, // weight = 1000 + 3000 = 4000
            cached_tokens: 0,
            cost_usd: 0.02,
            duration_ms: 10_000,
            is_estimated: false,
            status: "completed".to_string(),
            started_at_unix_ms: t0 + 20_000,
            finished_at_unix_ms: t0 + 30_000,
        };

        record_settled_turn_in_conn(&conn, &run_a).unwrap();
        record_settled_turn_in_conn(&conn, &run_a).unwrap(); // idempotent duplicate
        record_settled_turn_in_conn(&conn, &run_b).unwrap();

        let count: i64 = conn
            .query_row("SELECT COUNT(*) FROM turn_usage_ledger", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 2);

        // Quota poll jumped from 10% used to 20% used (+10% delta) across [t0, t0 + 60_000]
        let attributed = attribute_quota_delta_in_conn(
            &conn,
            "claude-code",
            "5h",
            10.0,
            20.0,
            t0,
            t0 + 60_000,
        )
        .unwrap();
        assert_eq!(attributed, 2);

        // Reset drop (20% -> 0%) must be ignored (0 attributed)
        let reset_attr = attribute_quota_delta_in_conn(
            &conn,
            "claude",
            "5h",
            20.0,
            0.0,
            t0 + 60_000,
            t0 + 120_000,
        )
        .unwrap();
        assert_eq!(reset_attr, 0);

        let delta_a: f64 = conn
            .query_row(
                "SELECT quota_delta_pct FROM turn_usage_ledger WHERE run_id = 'run-a'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        let delta_b: f64 = conn
            .query_row(
                "SELECT quota_delta_pct FROM turn_usage_ledger WHERE run_id = 'run-b'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        // 6000 / 10000 = 60% of 10.0 = 6.0; 4000 / 10000 = 40% of 10.0 = 4.0
        assert!((delta_a - 6.0).abs() < 0.01, "delta_a={delta_a}");
        assert!((delta_b - 4.0).abs() < 0.01, "delta_b={delta_b}");

        let mut agent_meta = HashMap::new();
        agent_meta.insert(
            "agent-1".to_string(),
            AgentLiveMeta {
                name: "Sentinel Prime".to_string(),
                engine: "claude".to_string(),
                avatar: Some("shield".to_string()),
            },
        );

        let report = build_quota_consumption_report(
            &conn,
            &[],
            &agent_meta,
            &QuotaConsumptionReportRequest {
                period: "30d".to_string(),
                provider: "all".to_string(),
                origin: "all".to_string(),
                tz_offset_minutes: 0,
            },
            t0 + 120_000,
        );

        assert_eq!(report["summary"]["totalTokens"], 6000);
        assert_eq!(report["summary"]["autonomousTokens"], 4000);
        assert_eq!(report["summary"]["manualTokens"], 2000);
        assert_eq!(report["summary"]["totalQuotaDeltaPct"], 10.0);

        let agents_arr = report["agents"].as_array().unwrap();
        assert_eq!(agents_arr.len(), 2);
        assert_eq!(agents_arr[0]["agentName"], "Sentinel Prime");
        assert_eq!(agents_arr[0]["quotaDeltaPct"], 6.0);
        assert_eq!(agents_arr[0]["routineTokens"], 4000);

        // Origin filter: autonomous only
        let auto_report = build_quota_consumption_report(
            &conn,
            &[],
            &agent_meta,
            &QuotaConsumptionReportRequest {
                period: "30d".to_string(),
                provider: "all".to_string(),
                origin: "autonomous".to_string(),
                tz_offset_minutes: 0,
            },
            t0 + 120_000,
        );
        assert_eq!(auto_report["summary"]["totalTokens"], 4000);
        assert_eq!(auto_report["threads"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn legacy_thread_fallback_never_invents_fake_tokens_and_splits_by_item_day() {
        let conn = open_test_db();
        let day1_ms = 1_796_950_000_000_i64; // 2026-12-11
        let day2_ms = day1_ms + 86_400_000; // 2026-12-12

        let empty_legacy = json!({
            "id": "t-empty",
            "title": "Empty chat",
            "provider": "antigravity",
            "items": [],
            "usage": { "inputTokens": 0, "outputTokens": 0, "costUsd": 0.0 },
            "updatedAtUnixMs": day2_ms
        });
        let multi_day_legacy = json!({
            "id": "t-multi",
            "title": "Long Antigravity session",
            "provider": "antigravity",
            "profileId": "agent-argos",
            "startedByAgent": true,
            "items": [
                { "kind": "user", "text": "a".repeat(400), "createdAtUnixMs": day1_ms },
                { "kind": "assistant", "text": "b".repeat(800), "createdAtUnixMs": day1_ms + 5000 },
                { "kind": "user", "text": "c".repeat(200), "createdAtUnixMs": day2_ms },
                { "kind": "assistant", "text": "d".repeat(200), "createdAtUnixMs": day2_ms + 5000 }
            ],
            "usage": { "inputTokens": 500, "outputTokens": 300, "costUsd": 0.0 },
            "updatedAtUnixMs": day2_ms + 5000
        });

        let report = build_quota_consumption_report(
            &conn,
            &[empty_legacy, multi_day_legacy],
            &HashMap::new(),
            &QuotaConsumptionReportRequest {
                period: "30d".to_string(),
                provider: "all".to_string(),
                origin: "all".to_string(),
                tz_offset_minutes: 0,
            },
            day2_ms + 60_000,
        );

        // Empty thread must NOT appear (no fabricated 2400/850 tokens!)
        let threads_arr = report["threads"].as_array().unwrap();
        assert_eq!(threads_arr.len(), 1);
        assert_eq!(threads_arr[0]["threadId"], "t-multi");
        assert_eq!(threads_arr[0]["provider"], "antigravity");
        assert_eq!(threads_arr[0]["origin"], "autonomous");
        // Day 1 estimated: 100 + 200 = 300; Day 2 reported: 500 + 300 = 800; total = 1100
        assert_eq!(report["summary"]["totalTokens"], 1100);
        assert_eq!(report["days"].as_array().unwrap().len(), 2);
    }
}
