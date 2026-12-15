use crate::persist::{agents, body, db_connection, persist, routines};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{hash_map::DefaultHasher, HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use tauri::Emitter;
use uuid::Uuid;

const SCHEMA_VERSION: i64 = 1;
const NIL_UUID: &str = "00000000-0000-0000-0000-000000000000";
const MAX_ROUTINES_PER_AGENT: usize = 20;
const MAX_ROUTINES_TOTAL: usize = 4096;
const MAX_NAME_CHARS: usize = 160;
const MAX_NAME_BYTES: usize = 1024;
const MAX_PROMPT_CHARS: usize = 64_000;
const MAX_PROMPT_BYTES: usize = 262_144;
const MAX_PRECHECK_CHARS: usize = 2048;
const MAX_PRECHECK_BYTES: usize = 8192;
const PRECHECK_TIMEOUT_SECS: u64 = 15;
const MIN_INTERVAL_SECONDS: f64 = 900.0;
const MAX_INTERVAL_SECONDS: f64 = 9_007_199_254_740_991.0 / 1000.0;
const MAX_REMEMBERED_RUN_REQUESTS: usize = 256;
const MS_PER_MINUTE: i64 = 60_000;
const MS_PER_HOUR: i64 = 3_600_000;
const MS_PER_DAY: i64 = 86_400_000;
const INVALID_REQUEST: &str = "Routine request is invalid.";
const DEFAULT_PERMISSION_MODE: &str = "fullAccess";
const ROUTINE_TICK_INTERVAL_SECS: u64 = 20;
const SESSION_OPEN_MIN_COOLDOWN_MS: i64 = 4 * MS_PER_HOUR;
const MAX_LINKED_SKILL_REFS: usize = 12;
const MAX_LINKED_SKILLS_PROMPT_CHARS: usize = 24_000;
pub const MAX_NOTEPAD_KEY_BYTES: usize = 16_384;
pub const MAX_NOTEPAD_TOTAL_BYTES: usize = 65_536;
const ESTOP_ACTIVE_MESSAGE: &str = "Global E-STOP is active: routine execution paused.";
const DEFAULT_MISSED_RUN_POLICY: &str = "skip";
const DEFAULT_MISSED_RUN_GRACE_SECS: u64 = 3600;
const MAX_MISSED_RUN_GRACE_SECS: u64 = 604_800;
// 3x the 20s scheduler tick interval so normal timer jitter is treated as on-time.
const MISSED_RUN_ON_TIME_TOLERANCE_MS: i64 = 60_000;
const QUOTA_HOLD_DEFAULT_MS: i64 = 15 * MS_PER_MINUTE;
const SCRIPT_ONLY_TIMEOUT_SECS: u64 = 60;
const MAX_SCRIPT_OUTPUT_BYTES: usize = 65_536;
const MAX_ESCALATE_PATTERN_CHARS: usize = 1024;
pub const ROUTINE_CIRCUIT_BREAKER_THRESHOLD: u64 = 3;

type RoutineResult<T> = Result<T, RoutineCommandError>;

/// Serialized to the UI as `{ code, message }`. The UI maps known codes to its own copy.
#[derive(Debug, Serialize)]
pub struct RoutineCommandError {
    pub code: String,
    pub message: String,
}

impl RoutineCommandError {
    fn new(code: &str, message: &str) -> Self {
        Self {
            code: code.to_string(),
            message: message.to_string(),
        }
    }
}

fn invalid(message: &str) -> RoutineCommandError {
    RoutineCommandError::new("invalid_request", message)
}

fn not_found() -> RoutineCommandError {
    RoutineCommandError::new(
        "routine_not_found",
        "That routine no longer exists. Reload the list and try again.",
    )
}

fn agent_not_found() -> RoutineCommandError {
    RoutineCommandError::new(
        "routine_agent_not_found",
        "That agent no longer exists. Reload the list and try again.",
    )
}

struct RunRequest {
    id: String,
    routine_id: String,
    thread_id: Option<String>,
}

// Remembers run request identifiers so a retried request replays instead of starting a second run.
static RUN_REQUESTS: Mutex<Vec<RunRequest>> = Mutex::new(Vec::new());
static IN_FLIGHT_ROUTINES: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();
static LAST_EVENT_TRIGGER_MS: OnceLock<Mutex<HashMap<String, i64>>> = OnceLock::new();
static GIT_WORKSPACE_SNAPSHOTS: OnceLock<Mutex<HashMap<String, (String, String)>>> = OnceLock::new();
static NOTEPAD_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static LAST_SKILL_CURATOR_HOUSEKEEPING_MS: std::sync::atomic::AtomicI64 =
    std::sync::atomic::AtomicI64::new(0);
static SCHEDULER_STARTED: AtomicBool = AtomicBool::new(false);

fn notepad_lock() -> &'static Mutex<()> {
    NOTEPAD_LOCK.get_or_init(|| Mutex::new(()))
}

fn in_flight_routines() -> &'static Mutex<HashSet<String>> {
    IN_FLIGHT_ROUTINES.get_or_init(|| Mutex::new(HashSet::new()))
}

fn last_event_trigger_map() -> &'static Mutex<HashMap<String, i64>> {
    LAST_EVENT_TRIGGER_MS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn git_workspace_snapshots() -> &'static Mutex<HashMap<String, (String, String)>> {
    GIT_WORKSPACE_SNAPSHOTS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn is_heartbeat_ok(output: &str) -> bool {
    let trimmed = output.trim();
    if trimmed.is_empty() {
        return false;
    }
    let upper = trimmed.to_ascii_uppercase();
    if let Some(rest) = upper.strip_prefix("HEARTBEAT_OK") {
        rest.chars()
            .all(|ch| ch.is_whitespace() || ch.is_ascii_punctuation())
    } else {
        false
    }
}

pub const SUPPORTED_EVENT_KINDS: [&str; 6] = [
    "on_git_commit",
    "on_branch_change",
    "on_task_state_change",
    "on_teammate_message",
    "on_routine_complete",
    "on_session_open",
];

pub const SUPPORTED_OUTPUT_ACTIONS: [&str; 4] = [
    "notify_desktop",
    "announce_via_argos",
    "create_kite_task_on_findings",
    "notify_teammate",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RoutineRunRecord {
    pub run_id: String,
    pub routine_id: String,
    pub agent_id: String,
    pub trigger_kind: String,
    pub status: String,
    pub started_at_unix_ms: i64,
    pub finished_at_unix_ms: Option<i64>,
    pub thread_id: Option<String>,
    pub summary: Option<String>,
    pub changed_files_count: i64,
    pub retry_attempt: i64,
    pub error: Option<String>,
    #[serde(default)]
    pub worktree_branch: Option<String>,
    #[serde(default)]
    pub worktree_path: Option<String>,
    #[serde(default)]
    pub commit_sha: Option<String>,
    #[serde(default)]
    pub approval_item_id: Option<String>,
    #[serde(default)]
    pub node_id: Option<String>,
}

/// Zero-dependency 5-field UTC cron schedule (`min hour dom month dow`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CronSchedule {
    pub minutes: Vec<u32>,
    pub hours: Vec<u32>,
    pub days: Vec<u32>,
    pub months: Vec<u32>,
    pub weekdays: Vec<u32>,
}

impl CronSchedule {
    fn matches_calendar_day(&self, day: i64) -> bool {
        let (_year, month, dom) = civil_from_days(day);
        // 1970-01-01 was Thursday (dow=4)
        let dow = (day + 4).rem_euclid(7) as u32;
        self.months.contains(&month)
            && self.days.contains(&dom)
            && self.weekdays.contains(&dow)
    }

    /// Returns true if `unix_ms` falls within a UTC minute matching this schedule.
    pub fn matches_unix_ms(&self, unix_ms: i64) -> bool {
        let min_epoch = unix_ms.div_euclid(MS_PER_MINUTE);
        let day = min_epoch.div_euclid(1440);
        if !self.matches_calendar_day(day) {
            return false;
        }
        let minute_of_day = min_epoch.rem_euclid(1440) as u32;
        let hour = minute_of_day / 60;
        let minute = minute_of_day % 60;
        self.hours.contains(&hour) && self.minutes.contains(&minute)
    }
}

fn parse_cron_field(field: &str, min: u32, max: u32, map_seven_to_zero: bool) -> RoutineResult<Vec<u32>> {
    let mut allowed = vec![false; (max + 2) as usize];
    for part in field.split(',') {
        let part = part.trim();
        if part.is_empty() {
            return Err(invalid("Cron expression contains an empty segment."));
        }
        let (range_str, step) = match part.split_once('/') {
            Some((r, s)) => {
                let step_val: u32 = s
                    .trim()
                    .parse()
                    .ok()
                    .filter(|v| *v >= 1)
                    .ok_or_else(|| invalid("Cron step must be >= 1."))?;
                (r.trim(), step_val)
            }
            None => (part, 1),
        };
        let (start, end) = if range_str == "*" {
            (min, max)
        } else if let Some((a, b)) = range_str.split_once('-') {
            let sa: u32 = a.trim().parse().map_err(|_| invalid("Invalid cron range start."))?;
            let sb: u32 = b.trim().parse().map_err(|_| invalid("Invalid cron range end."))?;
            let norm_a = if map_seven_to_zero && sa == 7 { 0 } else { sa };
            let norm_b = if map_seven_to_zero && sb == 7 { 6 } else { sb };
            if norm_a < min || norm_b > max || norm_a > norm_b {
                return Err(invalid("Cron range out of bounds."));
            }
            (norm_a, norm_b)
        } else {
            let single: u32 = range_str.parse().map_err(|_| invalid("Invalid cron number."))?;
            let norm = if map_seven_to_zero && single == 7 { 0 } else { single };
            if norm < min || norm > max {
                return Err(invalid("Cron value out of bounds."));
            }
            if part.contains('/') {
                (norm, max)
            } else {
                (norm, norm)
            }
        };
        let mut cur = start;
        while cur <= end {
            allowed[cur as usize] = true;
            cur = cur.saturating_add(step);
        }
    }
    let result: Vec<u32> = (min..=max).filter(|v| allowed[*v as usize]).collect();
    if result.is_empty() {
        return Err(invalid("Cron field matched no valid values."));
    }
    Ok(result)
}

pub fn parse_cron_expr(expr: &str) -> RoutineResult<CronSchedule> {
    let fields: Vec<&str> = expr.split_whitespace().collect();
    if fields.len() != 5 {
        return Err(invalid("Cron expression must have exactly 5 whitespace-separated fields."));
    }
    Ok(CronSchedule {
        minutes: parse_cron_field(fields[0], 0, 59, false)?,
        hours: parse_cron_field(fields[1], 0, 23, false)?,
        days: parse_cron_field(fields[2], 1, 31, false)?,
        months: parse_cron_field(fields[3], 1, 12, false)?,
        weekdays: parse_cron_field(fields[4], 0, 6, true)?,
    })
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

pub fn next_cron_after(expr: &str, from_ms: i64) -> i64 {
    let Ok(schedule) = parse_cron_expr(expr) else {
        return from_ms.saturating_add(MS_PER_HOUR);
    };
    let start_min_epoch = from_ms.div_euclid(MS_PER_MINUTE) + 1;
    let start_day = start_min_epoch.div_euclid(1440);
    for day_offset in 0..=400 {
        let day = start_day + day_offset;
        if !schedule.matches_calendar_day(day) {
            continue;
        }
        for &hour in &schedule.hours {
            for &minute in &schedule.minutes {
                let candidate_min = day * 1440 + (hour as i64) * 60 + (minute as i64);
                if candidate_min >= start_min_epoch {
                    return candidate_min * MS_PER_MINUTE;
                }
            }
        }
    }
    from_ms.saturating_add(MS_PER_DAY)
}

pub fn retry_backoff_secs(attempt: u32) -> u64 {
    match attempt {
        0 => 0,
        1 => 15,
        2 => 60,
        _ => 240,
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or(0)
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36 && Uuid::parse_str(value).is_ok()
}

fn request_uuid(req: &Value, key: &str) -> RoutineResult<String> {
    req.get(key)
        .and_then(Value::as_str)
        .filter(|value| is_uuid(value))
        .map(str::to_string)
        .ok_or_else(|| invalid(INVALID_REQUEST))
}

fn request_revision(req: &Value) -> RoutineResult<String> {
    req.get("expectedRevision")
        .and_then(Value::as_str)
        .filter(|value| {
            value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        })
        .map(str::to_string)
        .ok_or_else(|| invalid(INVALID_REQUEST))
}

fn has_disallowed_control(text: &str, allow_line_breaks: bool) -> bool {
    text.chars().any(|ch| {
        let code = ch as u32;
        if allow_line_breaks && matches!(code, 9 | 10 | 13) {
            return false;
        }
        code <= 31 || (127..=159).contains(&code)
    })
}

fn validate_text(
    raw: &str,
    label: &str,
    max_chars: usize,
    max_bytes: usize,
    allow_line_breaks: bool,
) -> RoutineResult<String> {
    let text = raw.trim();
    if text.is_empty() {
        return Err(invalid(&format!("{label} is required.")));
    }
    if text.chars().count() > max_chars
        || text.len() > max_bytes
        || has_disallowed_control(text, allow_line_breaks)
    {
        return Err(invalid(&format!("{label} exceeds safe limit.")));
    }
    Ok(text.to_string())
}

fn bounded_int(value: Option<&Value>, min: i64, max: i64) -> RoutineResult<i64> {
    value
        .and_then(Value::as_i64)
        .filter(|number| (min..=max).contains(number))
        .ok_or_else(|| invalid("Routine cadence is invalid."))
}

fn validate_cadence(value: Option<&Value>) -> RoutineResult<Value> {
    let cadence = value
        .and_then(Value::as_object)
        .ok_or_else(|| invalid("Routine cadence is invalid."))?;
    match cadence.get("kind").and_then(Value::as_str) {
        Some("interval") => {
            if cadence.len() != 2 {
                return Err(invalid("Routine cadence is invalid."));
            }
            let seconds = cadence.get("seconds").cloned().unwrap_or(Value::Null);
            seconds
                .as_f64()
                .filter(|value| {
                    value.is_finite() && (MIN_INTERVAL_SECONDS..=MAX_INTERVAL_SECONDS).contains(value)
                })
                .ok_or_else(|| invalid("Routine cadence is invalid."))?;
            Ok(json!({ "kind": "interval", "seconds": seconds }))
        }
        Some("clock") => {
            if cadence.len() != 4 {
                return Err(invalid("Routine cadence is invalid."));
            }
            let hour = bounded_int(cadence.get("hour"), 0, 23)?;
            let minute = bounded_int(cadence.get("minute"), 0, 59)?;
            let weekdays = match cadence.get("weekdays") {
                Some(Value::Null) => Value::Null,
                Some(Value::Array(days)) if !days.is_empty() && days.len() <= 7 => {
                    let mut previous = 0;
                    let mut sorted = Vec::with_capacity(days.len());
                    for day in days {
                        let weekday = bounded_int(Some(day), 1, 7)?;
                        if weekday <= previous {
                            return Err(invalid("Routine weekdays must be unique and sorted."));
                        }
                        previous = weekday;
                        sorted.push(json!(weekday));
                    }
                    Value::Array(sorted)
                }
                _ => return Err(invalid("Routine cadence is invalid.")),
            };
            Ok(json!({ "kind": "clock", "hour": hour, "minute": minute, "weekdays": weekdays }))
        }
        Some("cron") => {
            let expr = cadence
                .get("expr")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| invalid("Cron cadence requires non-empty 'expr'."))?;
            let _ = parse_cron_expr(expr)?;
            Ok(json!({ "kind": "cron", "expr": expr }))
        }
        Some("event") => {
            let event_kind = cadence
                .get("eventKind")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|k| SUPPORTED_EVENT_KINDS.contains(k))
                .ok_or_else(|| invalid("Routine eventKind is unsupported."))?;
            let debounce_secs = cadence
                .get("debounceSecs")
                .and_then(Value::as_u64)
                .unwrap_or(30)
                .min(86_400);
            let source_routine_id = cadence
                .get("sourceRoutineId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty());
            let mut out = json!({
                "kind": "event",
                "eventKind": event_kind,
                "debounceSecs": debounce_secs,
            });
            if let Some(src) = source_routine_id {
                out["sourceRoutineId"] = json!(src);
            }
            Ok(out)
        }
        Some("on_session_open") => Ok(json!({ "kind": "on_session_open" })),
        _ => Err(invalid("Routine cadence is invalid.")),
    }
}

fn validate_output_actions(value: Option<&Value>) -> RoutineResult<Vec<String>> {
    match value {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(arr)) => {
            let mut out = Vec::new();
            for item in arr {
                let Some(act) = item.as_str().map(str::trim) else {
                    return Err(invalid("Routine outputActions entries must be strings."));
                };
                if !SUPPORTED_OUTPUT_ACTIONS.contains(&act) {
                    return Err(invalid("Routine outputAction is unsupported."));
                }
                if !out.iter().any(|existing: &String| existing == act) {
                    out.push(act.to_string());
                }
            }
            Ok(out)
        }
        Some(_) => Err(invalid("Routine outputActions must be an array.")),
    }
}

fn validate_max_retries(value: Option<&Value>) -> RoutineResult<u64> {
    match value {
        None | Some(Value::Null) => Ok(0),
        Some(v) => match v.as_u64() {
            Some(n) if n <= 3 => Ok(n),
            _ => Err(invalid("Routine maxRetries must be between 0 and 3.")),
        },
    }
}

fn validate_workspace(value: Option<&Value>) -> RoutineResult<Value> {
    match value {
        None | Some(Value::Null) => Ok(Value::Null),
        Some(Value::String(id)) if is_uuid(id) => Ok(json!(id)),
        Some(_) => Err(invalid("Routine workspace is invalid.")),
    }
}

pub fn routine_permission_for_agent_mode(agent_mode: &str) -> &'static str {
    match agent_mode.trim().to_ascii_lowercase().as_str() {
        "readonly" | "read_only" | "read-only" | "plan" => "readOnly",
        "acceptedits" | "accept_edits" | "accept-edits" | "auto" => "auto",
        _ => "fullAccess",
    }
}

fn default_permission_mode_for_agent(agent_id: Option<&str>) -> String {
    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(agent_mode) = crate::persist::list_agents_snapshot()
            .into_iter()
            .find(|a| a.id == aid)
            .and_then(|a| a.default_mode)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
        {
            return routine_permission_for_agent_mode(&agent_mode).to_string();
        }
    }
    routine_permission_for_agent_mode(&crate::subagent_settings::global_default_access_mode())
        .to_string()
}

pub fn sync_agent_routines_permission_mode(agent_id: &str, permission_mode: &str) -> usize {
    let valid_mode = match permission_mode.trim() {
        m @ ("readOnly" | "auto" | "fullAccess") => m,
        _ => DEFAULT_PERMISSION_MODE,
    };
    let mut updated = 0usize;
    {
        let mut list = routines().lock().unwrap();
        for rec in list.iter_mut() {
            if !owned_by(rec, agent_id) {
                continue;
            }
            if rec.get("permissionMode").and_then(Value::as_str) != Some(valid_mode) {
                rec["permissionMode"] = json!(valid_mode);
                updated += 1;
            }
        }
    }
    if updated > 0 {
        persist();
    }
    updated
}

pub fn sync_all_routines_permission_mode(permission_mode: &str) -> usize {
    let valid_mode = match permission_mode.trim() {
        m @ ("readOnly" | "auto" | "fullAccess") => m,
        _ => DEFAULT_PERMISSION_MODE,
    };
    let mut updated = 0usize;
    {
        let mut list = routines().lock().unwrap();
        for rec in list.iter_mut() {
            if rec.get("permissionMode").and_then(Value::as_str) != Some(valid_mode) {
                rec["permissionMode"] = json!(valid_mode);
                updated += 1;
            }
        }
    }
    if updated > 0 {
        persist();
    }
    updated
}

fn validate_permission_mode(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_PERMISSION_MODE.to_string()),
        Some(Value::String(mode)) if matches!(mode.as_str(), "readOnly" | "auto" | "fullAccess") => {
            Ok(mode.clone())
        }
        Some(_) => Err(invalid("Routine permission mode is invalid.")),
    }
}

fn validate_precheck_command(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_PRECHECK_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Precheck command exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Precheck command must be a string.")),
    }
}

fn validate_precheck_expect(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok("zero".to_string()),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "zero" {
                Ok("zero".to_string())
            } else if trimmed == "nonzero" {
                Ok("nonzero".to_string())
            } else {
                Err(invalid("Routine precheckExpect must be 'zero' or 'nonzero'."))
            }
        }
        Some(_) => Err(invalid("Routine precheckExpect must be 'zero' or 'nonzero'.")),
    }
}

fn validate_one_shot(value: Option<&Value>) -> RoutineResult<bool> {
    match value {
        None | Some(Value::Null) => Ok(false),
        Some(Value::Bool(flag)) => Ok(*flag),
        Some(_) => Err(invalid("Routine oneShot must be a boolean.")),
    }
}

fn validate_deadline_unix_ms(value: Option<&Value>) -> RoutineResult<Option<i64>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => num
            .as_i64()
            .filter(|ts| *ts > 0)
            .map(Some)
            .ok_or_else(|| invalid("Routine deadlineUnixMs must be a positive timestamp.")),
        Some(_) => Err(invalid("Routine deadlineUnixMs must be a positive timestamp.")),
    }
}

fn normalize_routine_node_id_str(raw: Option<&str>) -> Option<String> {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

pub(crate) fn effective_routine_node_id(record: &Value) -> Option<String> {
    record
        .get("nodeId")
        .or_else(|| record.get("node_id"))
        .and_then(Value::as_str)
        .and_then(|s| normalize_routine_node_id_str(Some(s)))
}

fn validate_routine_node_id(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("local") {
                return Ok(None);
            }
            if trimmed.len() > 256 || has_disallowed_control(trimmed, false) {
                return Err(invalid("Routine nodeId is invalid."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine nodeId must be a string or null.")),
    }
}

fn validate_unattended_budget_policy(
    value: Option<&Value>,
) -> RoutineResult<Option<crate::remote::budgets::UnattendedBudgetPolicy>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(v) if v.is_object() => {
            let mut policy = serde_json::from_value::<
                crate::remote::budgets::UnattendedBudgetPolicy,
            >(v.clone())
            .map_err(|e| invalid(&format!("Routine budgetPolicy is invalid: {e}")))?;
            if v.get("maxWallTimeSecs").is_none() {
                if let Some(legacy_wall) = v.get("maxWallSecsPerDay").and_then(Value::as_u64) {
                    policy.max_wall_time_secs = Some(legacy_wall);
                }
            }
            Ok(Some(policy))
        }
        Some(_) => Err(invalid("Routine budgetPolicy must be an object or null.")),
    }
}

fn effective_unattended_budget_policy(
    record: &Value,
    node_id: Option<&str>,
) -> Option<crate::remote::budgets::UnattendedBudgetPolicy> {
    if let Some(raw) = record
        .get("budgetPolicy")
        .or_else(|| record.get("budget_policy"))
        .filter(|v| v.is_object())
    {
        if let Ok(Some(policy)) = validate_unattended_budget_policy(Some(raw)) {
            return Some(policy);
        }
    }
    if node_id.is_some() {
        Some(crate::remote::budgets::UnattendedBudgetPolicy::default())
    } else {
        None
    }
}

fn is_local_workspace_path_like(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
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
        || trimmed.starts_with("file://")
        || trimmed.contains('/')
        || trimmed.contains('\\')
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
        .map_err(|_| "Remote dispatch thread panicked.".to_string())?;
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

/// Dispatches a routine execution payload (`routine.run`) to a remote node through an
/// injectable RPC caller, stripping all local filesystem paths from the transmitted payload.
pub(crate) fn dispatch_routine_to_remote_node_with<F>(
    node_id: &str,
    routine_id: &str,
    routine: &Value,
    rpc_caller: F,
) -> Result<Value, String>
where
    F: FnOnce(&str, &str, Value) -> Result<Value, String>,
{
    let trimmed_node = normalize_routine_node_id_str(Some(node_id))
        .ok_or_else(|| "Remote node ID is required for remote routine dispatch.".to_string())?;
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("Routine");
    let prompt = routine
        .get("prompt")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let workspace_id = routine
        .get("workspaceId")
        .or_else(|| routine.get("workspace_id"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && !is_local_workspace_path_like(s))
        .map(str::to_string);
    let params = json!({
        "routineId": routine_id,
        "name": name,
        "prompt": prompt,
        "workspaceId": workspace_id,
    });
    rpc_caller(&trimmed_node, "routine.run", params)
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
pub(crate) fn dispatch_routine_to_remote_node(
    node_id: &str,
    routine_id: &str,
    routine: &Value,
) -> Result<Value, String> {
    check_routine_node_automations_allowed(Some(node_id)).map_err(|e| e.message)?;
    dispatch_routine_to_remote_node_with(node_id, routine_id, routine, call_remote_node_rpc)
}

fn check_routine_automations_enabled() -> RoutineResult<()> {
    if crate::remote::is_automations_disabled() {
        return Err(RoutineCommandError::new(
            "automations_disabled",
            "Background routines are disabled on this host (on-demand mode).",
        ));
    }
    Ok(())
}

fn check_routine_node_automations_allowed(node_id: Option<&str>) -> RoutineResult<()> {
    if let Some(nid) = normalize_routine_node_id_str(node_id) {
        if let Err(err) = crate::remote::check_node_automations_allowed(&nid) {
            return Err(RoutineCommandError::new("node_automations_disabled", &err));
        }
    }
    Ok(())
}

fn validate_routine_mode(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(
                trimmed,
                "standard" | "look_around" | "watch_pr" | "safe_background" | "script_only"
            ) {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine mode is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine mode is invalid.")),
    }
}

fn validate_missed_run_policy(value: Option<&Value>) -> RoutineResult<String> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_MISSED_RUN_POLICY.to_string()),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "skip" {
                Ok("skip".to_string())
            } else if trimmed == "catch_up_once" {
                Ok("catch_up_once".to_string())
            } else {
                Err(invalid(
                    "Routine missedRunPolicy must be 'skip' or 'catch_up_once'.",
                ))
            }
        }
        Some(_) => Err(invalid(
            "Routine missedRunPolicy must be 'skip' or 'catch_up_once'.",
        )),
    }
}

fn validate_missed_run_grace_secs(value: Option<&Value>) -> RoutineResult<u64> {
    match value {
        None | Some(Value::Null) => Ok(DEFAULT_MISSED_RUN_GRACE_SECS),
        Some(v) => v
            .as_u64()
            .filter(|secs| *secs <= MAX_MISSED_RUN_GRACE_SECS)
            .ok_or_else(|| {
                invalid("Routine missedRunGraceSecs must be between 0 and 604800.")
            }),
    }
}

fn validate_script_command(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_PRECHECK_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Script command exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine scriptCommand must be a string.")),
    }
}

fn validate_escalate_on_exit_code(value: Option<&Value>) -> RoutineResult<Option<i32>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .map(Some)
            .ok_or_else(|| invalid("Routine escalateOnExitCode must be a 32-bit integer.")),
    }
}

fn validate_escalate_pattern(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.chars().count() > MAX_ESCALATE_PATTERN_CHARS
                || trimmed.len() > MAX_PRECHECK_BYTES
                || has_disallowed_control(trimmed, false)
            {
                return Err(invalid("Routine escalatePattern exceeds safe limit."));
            }
            Ok(Some(trimmed.to_string()))
        }
        Some(_) => Err(invalid("Routine escalatePattern must be a string.")),
    }
}

fn validate_background_preset(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(
                trimmed,
                "commit_safety" | "reference_cleanup" | "daily_commits" | "custom"
            ) {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine backgroundPreset is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine backgroundPreset is invalid.")),
    }
}

fn validate_isolation_mode(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "none" | "worktree") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine isolationMode is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine isolationMode is invalid.")),
    }
}

fn validate_commit_policy(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "none" | "local_only_guarded") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine commitPolicy is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine commitPolicy is invalid.")),
    }
}

fn validate_sensitive_approval_policy(value: Option<&Value>) -> RoutineResult<Option<String>> {
    match value {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if matches!(trimmed, "inherit_strict" | "always_ask") {
                Ok(Some(trimmed.to_string()))
            } else {
                Err(invalid("Routine sensitiveApprovalPolicy is invalid."))
            }
        }
        Some(_) => Err(invalid("Routine sensitiveApprovalPolicy is invalid.")),
    }
}

fn validate_linked_skill_refs(value: Option<&Value>) -> RoutineResult<Vec<String>> {
    let Some(val) = value else {
        return Ok(Vec::new());
    };
    if val.is_null() {
        return Ok(Vec::new());
    }
    let Some(arr) = val.as_array() else {
        return Err(invalid("Routine linkedSkillRefs must be an array."));
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(raw) = item.as_str() else {
            return Err(invalid("Routine linkedSkillRefs entries must be strings."));
        };
        let normalized = crate::agent_mind::skills::validate_linked_skill_ref(raw)
            .map_err(|err| invalid(&err.message))?;
        if !out.iter().any(|existing| existing == &normalized) {
            out.push(normalized);
            if out.len() >= MAX_LINKED_SKILL_REFS {
                break;
            }
        }
    }
    Ok(out)
}

fn effective_routine_mode(record: &Value) -> &str {
    record
        .get("routineMode")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("standard")
}

fn effective_background_preset(record: &Value) -> Option<&str> {
    record
        .get("backgroundPreset")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
}

fn effective_isolation_mode(record: &Value) -> &str {
    if effective_routine_mode(record) != "safe_background" {
        return "none";
    }
    if matches!(
        effective_background_preset(record),
        Some("commit_safety" | "daily_commits")
    ) {
        return "none";
    }
    match record.get("isolationMode").and_then(Value::as_str).map(str::trim) {
        Some("none") => "none",
        Some("worktree") => "worktree",
        _ => "worktree",
    }
}

fn effective_precheck_expect(record: &Value) -> &str {
    match record.get("precheckExpect").and_then(Value::as_str).map(str::trim) {
        Some("nonzero") => "nonzero",
        _ => "zero",
    }
}

fn effective_missed_run_policy(record: &Value) -> &str {
    match record.get("missedRunPolicy").and_then(Value::as_str).map(str::trim) {
        Some("catch_up_once") => "catch_up_once",
        _ => DEFAULT_MISSED_RUN_POLICY,
    }
}

fn effective_missed_run_grace_secs(record: &Value) -> u64 {
    record
        .get("missedRunGraceSecs")
        .and_then(Value::as_u64)
        .filter(|secs| *secs <= MAX_MISSED_RUN_GRACE_SECS)
        .unwrap_or(DEFAULT_MISSED_RUN_GRACE_SECS)
}

fn is_quota_or_rate_limit_error(msg: &str) -> bool {
    let trimmed = msg.trim();
    if trimmed.is_empty()
        || crate::chat::turn_pipeline::is_malformed_function_call_message(trimmed)
    {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("resource_exhausted")
        || lower.contains("resource has been exhausted")
        || lower.contains("quota")
        || lower.contains("429")
        || lower.contains("rate limit")
        || lower.contains("rate_limit")
        || lower.contains("rate-limit")
        || lower.contains("too many requests")
        || lower.contains("exhausted your capacity")
}

fn is_safe_notepad_segment(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed != raw || trimmed.len() > 128 {
        return false;
    }
    if trimmed == "." || trimmed == ".." || trimmed.contains("..") {
        return false;
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return false;
    }
    if trimmed.chars().any(|ch| {
        matches!(ch, '/' | '\\' | '<' | '>' | ':' | '"' | '|' | '?' | '*') || ch.is_control()
    }) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    let base = lower.split('.').next().unwrap_or("");
    let win_dev = matches!(base, "con" | "prn" | "aux" | "nul" | "clock$")
        || ((base.starts_with("com") || base.starts_with("lpt"))
            && base.len() == 4
            && base.as_bytes()[3].is_ascii_digit()
            && base.as_bytes()[3] != b'0');
    if win_dev {
        return false;
    }
    let path = Path::new(trimmed);
    let mut comps = path.components();
    matches!(
        (comps.next(), comps.next()),
        (Some(std::path::Component::Normal(p)), None) if p == path.as_os_str()
    )
}

fn resolve_notepad_path(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    create_dirs: bool,
) -> Result<PathBuf, String> {
    if !is_safe_notepad_segment(agent_id) {
        return Err("Invalid agent_id for routine notepad.".to_string());
    }
    if !is_safe_notepad_segment(routine_id) {
        return Err("Invalid routine_id for routine notepad.".to_string());
    }
    let agent_dir = root.join(agent_id);
    let notepads_dir = agent_dir.join("routine-notepads");
    let file_path = notepads_dir.join(format!("{routine_id}.json"));

    if std::fs::symlink_metadata(&agent_dir).is_ok_and(|m| m.file_type().is_symlink())
        || std::fs::symlink_metadata(&notepads_dir).is_ok_and(|m| m.file_type().is_symlink())
        || std::fs::symlink_metadata(&file_path).is_ok_and(|m| m.file_type().is_symlink())
    {
        return Err("Routine notepad path cannot traverse symlinks.".to_string());
    }

    if create_dirs {
        std::fs::create_dir_all(&notepads_dir)
            .map_err(|e| format!("Failed to create routine notepad directory: {e}"))?;
    }

    if root.exists() && notepads_dir.exists() {
        let root_canon = root
            .canonicalize()
            .map_err(|e| format!("Failed to resolve agent root: {e}"))?;
        let dir_canon = notepads_dir
            .canonicalize()
            .map_err(|e| format!("Failed to resolve routine notepad directory: {e}"))?;
        if !dir_canon.starts_with(&root_canon) {
            return Err("Routine notepad path escapes root directory.".to_string());
        }
    }

    Ok(file_path)
}

fn read_notepad_entries(path: &Path) -> Result<std::collections::BTreeMap<String, String>, String> {
    match std::fs::symlink_metadata(path) {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Ok(std::collections::BTreeMap::new());
        }
        Err(err) => return Err(format!("Failed to inspect routine notepad: {err}")),
        Ok(meta) if !meta.file_type().is_file() => {
            return Err("Routine notepad path is not a regular file.".to_string());
        }
        Ok(_) => {}
    }
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("Failed to read routine notepad: {e}"))?;
    if raw.trim().is_empty() {
        return Ok(std::collections::BTreeMap::new());
    }
    let parsed: Value = serde_json::from_str(&raw)
        .map_err(|e| format!("Routine notepad JSON is corrupt: {e}"))?;
    let map_val = if parsed.get("schemaVersion").is_some()
        && parsed.get("entries").is_some_and(Value::is_object)
    {
        parsed.get("entries").unwrap_or(&parsed)
    } else {
        &parsed
    };
    let Some(obj) = map_val.as_object() else {
        return Err("Routine notepad JSON must be an object.".to_string());
    };
    let mut entries = std::collections::BTreeMap::new();
    for (k, v) in obj {
        if let Some(s) = v.as_str() {
            entries.insert(k.clone(), s.to_string());
        }
    }
    Ok(entries)
}

fn write_notepad_entries(
    path: &Path,
    entries: &std::collections::BTreeMap<String, String>,
) -> Result<(), String> {
    let serialized = serde_json::to_string_pretty(entries)
        .map_err(|e| format!("Failed to serialize routine notepad: {e}"))?;
    let tmp_path = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    std::fs::write(&tmp_path, serialized)
        .map_err(|e| format!("Failed to write routine notepad: {e}"))?;
    if let Err(err) = std::fs::rename(&tmp_path, path) {
        let _ = std::fs::remove_file(&tmp_path);
        return Err(format!("Failed to commit routine notepad: {err}"));
    }
    Ok(())
}

fn validate_notepad_key(key: &str) -> Result<String, String> {
    let trimmed = key.trim();
    if trimmed.is_empty() {
        return Err("Notepad key is required.".to_string());
    }
    if trimmed.len() > MAX_NOTEPAD_KEY_BYTES {
        return Err(format!(
            "Notepad key exceeds {MAX_NOTEPAD_KEY_BYTES} byte limit."
        ));
    }
    if has_disallowed_control(trimmed, false) {
        return Err("Notepad key contains disallowed control characters.".to_string());
    }
    Ok(trimmed.to_string())
}

pub fn routine_notepad_get_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let entries = read_notepad_entries(&path)?;
    let val = entries.get(&k).cloned();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "found": val.is_some(),
        "value": val,
    }))
}

pub fn routine_notepad_set_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
    value: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    if value.len() > MAX_NOTEPAD_KEY_BYTES {
        return Err(format!(
            "Notepad value for '{k}' exceeds {MAX_NOTEPAD_KEY_BYTES} byte limit."
        ));
    }
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, true)?;
    let mut entries = read_notepad_entries(&path)?;
    entries.insert(k.clone(), value.to_string());
    let total_value_bytes: usize = entries.values().map(|v| v.len()).sum();
    let total_key_bytes: usize = entries.keys().map(|name| name.len()).sum();
    if total_value_bytes > MAX_NOTEPAD_TOTAL_BYTES || total_key_bytes > MAX_NOTEPAD_TOTAL_BYTES {
        return Err(format!(
            "Routine notepad total size exceeds {MAX_NOTEPAD_TOTAL_BYTES} byte limit."
        ));
    }
    write_notepad_entries(&path, &entries)?;
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "value": value,
        "totalBytes": total_value_bytes,
        "keyCount": entries.len(),
    }))
}

pub fn routine_notepad_delete_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
    key: &str,
) -> Result<Value, String> {
    let k = validate_notepad_key(key)?;
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let mut entries = read_notepad_entries(&path)?;
    let existed = entries.remove(&k).is_some();
    if existed {
        write_notepad_entries(&path, &entries)?;
    }
    let total_bytes: usize = entries.values().map(|v| v.len()).sum();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "key": k,
        "deleted": existed,
        "totalBytes": total_bytes,
        "keyCount": entries.len(),
    }))
}

pub fn routine_notepad_list_at(
    root: &Path,
    agent_id: &str,
    routine_id: &str,
) -> Result<Value, String> {
    let _guard = notepad_lock().lock().unwrap_or_else(|e| e.into_inner());
    let path = resolve_notepad_path(root, agent_id, routine_id, false)?;
    let entries = read_notepad_entries(&path)?;
    let total_bytes: usize = entries.values().map(|v| v.len()).sum();
    let keys: Vec<String> = entries.keys().cloned().collect();
    Ok(json!({
        "ok": true,
        "agentId": agent_id,
        "routineId": routine_id,
        "entries": entries,
        "keys": keys,
        "totalBytes": total_bytes,
        "keyCount": keys.len(),
    }))
}

fn effective_commit_policy(record: &Value) -> &str {
    if effective_background_preset(record) == Some("commit_safety") {
        return "none";
    }
    match record.get("commitPolicy").and_then(Value::as_str).map(str::trim) {
        Some("local_only_guarded") => "local_only_guarded",
        _ => "none",
    }
}

fn effective_permission_mode(record: &Value) -> String {
    match record.get("permissionMode") {
        Some(Value::String(_)) => validate_permission_mode(record.get("permissionMode"))
            .unwrap_or_else(|_| {
                default_permission_mode_for_agent(record.get("agentId").and_then(Value::as_str))
            }),
        _ => default_permission_mode_for_agent(record.get("agentId").and_then(Value::as_str)),
    }
}

fn render_linked_skills_block(record: &Value, cwd: Option<&Path>) -> String {
    let refs = validate_linked_skill_refs(record.get("linkedSkillRefs")).unwrap_or_default();
    if refs.is_empty() {
        return String::new();
    }
    let home = crate::chat::utils::user_home_dir();
    let mut blocks = Vec::new();
    let mut total_chars = 0usize;
    for ref_key in refs {
        let Ok(loaded) =
            crate::agent_mind::skills::read_linked_skill_content(&ref_key, cwd, &home)
        else {
            continue;
        };
        let (eligible, _) = crate::agent_mind::skills::check_skill_eligibility(&loaded.frontmatter);
        if !eligible {
            continue;
        }
        let title = loaded
            .frontmatter
            .name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&loaded.id);
        let desc = loaded
            .frontmatter
            .description
            .as_deref()
            .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
            .unwrap_or_default();
        let clipped_desc: String = if desc.chars().count() > 80 {
            let mut s: String = desc.chars().take(79).collect();
            s.push('…');
            s
        } else {
            desc
        };
        let mut entry = if clipped_desc.is_empty() {
            format!(
                "- **{title}** (`{}`) — load via `kite_skill(action=\"view\", id=\"{}\")`",
                loaded.ref_key, loaded.ref_key
            )
        } else {
            format!(
                "- **{title}** (`{}`) — {clipped_desc} (load via `kite_skill(action=\"view\", id=\"{}\")`)",
                loaded.ref_key, loaded.ref_key
            )
        };
        if loaded.frontmatter.always_inline {
            let body = loaded.body.trim();
            if !body.is_empty() {
                let clipped_body: String = body
                    .chars()
                    .take(crate::agent_mind::types::MAX_INLINE_SKILL_CHARS)
                    .collect();
                entry.push('\n');
                entry.push_str(&clipped_body);
            }
        }
        let entry_chars = entry.chars().count();
        if total_chars + entry_chars > MAX_LINKED_SKILLS_PROMPT_CHARS && !blocks.is_empty() {
            break;
        }
        total_chars += entry_chars;
        blocks.push(entry);
    }
    blocks.join("\n")
}

fn compile_routine_prompt_with_root_at(_root: &Path, agent_id: &str, record: &Value) -> String {
    let base = record
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim();
    let workspace = record.get("workspaceId").and_then(Value::as_str);
    let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let mode = effective_routine_mode(record);

    let mut sections: Vec<String> = Vec::new();
    if !base.is_empty() {
        sections.push(base.to_string());
    }
    if mode == "look_around" {
        let suffix = crate::agent_suggestions::build_look_around_instruction_suffix_with_workspace_at(
            _root,
            agent_id,
            cwd.as_deref(),
        );
        if !suffix.trim().is_empty() {
            sections.push(suffix);
        }
    } else if mode == "safe_background" {
        let skills_block = render_linked_skills_block(record, cwd.as_deref());
        let suffix = crate::routines_safety::build_safe_background_instruction_suffix(
            effective_background_preset(record),
            effective_isolation_mode(record),
            effective_commit_policy(record),
            &skills_block,
        );
        if !suffix.trim().is_empty() {
            sections.push(suffix);
        }
    }
    if let Some(dir) = cwd.as_deref() {
        if dir.join("odd").join("tasks").is_dir() {
            crate::agent_mind::memory::maybe_sync_odd_corpus_for_roots(&[dir.to_path_buf()]);
            sections.push(
                "Context policy: query ODD specs and project history on demand with `kite_memory(action=\"search_project\", query=\"...\")` instead of relying on pushed dumps."
                    .to_string(),
            );
        }
    }
    sections.join("\n\n")
}

fn compile_routine_prompt(agent_id: &str, record: &Value) -> String {
    compile_routine_prompt_with_root_at(&crate::agent_mind::agents_root(), agent_id, record)
}

pub(crate) fn is_routine_expired(record: &Value, now: i64) -> bool {
    record
        .get("deadlineUnixMs")
        .and_then(Value::as_i64)
        .is_some_and(|deadline| now >= deadline)
}

pub(crate) fn apply_oneshot_disable_in_list(
    list: &mut [Value],
    agent_id: &str,
    routine_id: &str,
) -> bool {
    let Some(record) = list
        .iter_mut()
        .find(|item| is_routine(item, agent_id, routine_id))
    else {
        return false;
    };
    if record.get("oneShot").and_then(Value::as_bool) == Some(true)
        && record.get("enabled").and_then(Value::as_bool) == Some(true)
    {
        record["enabled"] = json!(false);
        return true;
    }
    false
}

fn resolve_routine_cwd_for_agent(agent_id: Option<&str>, workspace: Option<&str>) -> Option<PathBuf> {
    let stores_ready = crate::persist::stores_initialized();
    let explicit_place_roots: Vec<PathBuf> = if stores_ready {
        agent_id
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .and_then(|aid| {
                crate::persist::agents().lock().ok().and_then(|list| {
                    list.iter().find(|a| a.id == aid).map(|a| {
                        crate::agents::resolve_agent_place_roots_only(&a.place_display_names)
                    })
                })
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };

    if let Some(ws) = workspace.map(str::trim).filter(|s| !s.is_empty()) {
        if stores_ready {
            if let Some(mapped) = crate::persist::workspace_path(ws) {
                let pb = PathBuf::from(mapped);
                if pb.is_dir()
                    && crate::agents::is_path_allowed_for_explicit_places(&explicit_place_roots, &pb)
                {
                    return Some(pb);
                }
            }
        }
        let direct = PathBuf::from(ws);
        if direct.is_dir()
            && crate::agents::is_path_allowed_for_explicit_places(&explicit_place_roots, &direct)
        {
            return Some(direct);
        }
        if stores_ready {
            for candidate in crate::persist::list_workspaces_snapshot() {
                if candidate.id == ws || candidate.display_name.eq_ignore_ascii_case(ws) {
                    if let Some(mapped) = crate::persist::workspace_path(&candidate.id) {
                        let pb = PathBuf::from(mapped);
                        if pb.is_dir()
                            && crate::agents::is_path_allowed_for_explicit_places(
                                &explicit_place_roots,
                                &pb,
                            )
                        {
                            return Some(pb);
                        }
                    }
                }
            }
        }
    }

    if !stores_ready {
        return None;
    }

    if let Some(aid) = agent_id.map(str::trim).filter(|s| !s.is_empty()) {
        let agent_home = crate::agent_mind::get_agent_home_dir(aid);
        let agent_home_canon = agent_home.canonicalize().unwrap_or(agent_home);
        for root in crate::agents::resolve_agent_authorized_roots(Some(aid), None) {
            let root_canon = root.canonicalize().unwrap_or_else(|_| root.clone());
            if root_canon != agent_home_canon && root.is_dir() {
                return Some(root);
            }
        }
    }

    if !explicit_place_roots.is_empty() {
        return None;
    }

    for candidate in crate::persist::list_workspaces_snapshot() {
        if let Some(mapped) = crate::persist::workspace_path(&candidate.id) {
            let pb = PathBuf::from(mapped);
            if pb.is_dir() {
                return Some(pb);
            }
        }
    }

    None
}

fn resolve_routine_cwd(workspace: Option<&str>) -> Option<PathBuf> {
    resolve_routine_cwd_for_agent(None, workspace)
}

fn run_precheck_command_status(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<i32, String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = crate::hidden_exec::hidden_command("cmd.exe");
        c.arg("/S").arg("/C").raw_arg(format!("\"{command}\""));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = crate::hidden_exec::hidden_command("sh");
        c.arg("-c").arg(command);
        c
    };

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());

    let mut child = match cmd.spawn() {
        Ok(child) => child,
        Err(err) => {
            return Err(format!("Precheck exited with code -1 (0 tokens used): {err}"));
        }
    };

    let started = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                return Ok(status.code().unwrap_or(-1));
            }
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(format!(
                        "Precheck exited with code -1 (0 tokens used): timed out after {}s",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(25));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("Precheck exited with code -1 (0 tokens used): {err}"));
            }
        }
    }
}

fn read_capped_stream<R: std::io::Read>(mut reader: R, cap: usize) -> String {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 4096];
    loop {
        match std::io::Read::read(&mut reader, &mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if buf.len() < cap {
                    let take = n.min(cap - buf.len());
                    buf.extend_from_slice(&chunk[..take]);
                }
            }
            Err(_) => break,
        }
    }
    String::from_utf8_lossy(&buf).into_owned()
}

fn run_script_only_command(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<(i32, String, String), String> {
    #[cfg(windows)]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = crate::hidden_exec::hidden_command("cmd.exe");
        c.arg("/S").arg("/C").raw_arg(format!("\"{command}\""));
        c
    };
    #[cfg(not(windows))]
    let mut cmd = {
        let mut c = crate::hidden_exec::hidden_command("sh");
        c.arg("-c").arg(command);
        c
    };

    if let Some(dir) = cwd {
        cmd.current_dir(dir);
    }
    cmd.stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|err| format!("Failed to spawn script_only command: {err}"))?;

    let stdout_handle = child.stdout.take().map(|out| {
        std::thread::spawn(move || read_capped_stream(out, MAX_SCRIPT_OUTPUT_BYTES))
    });
    let stderr_handle = child.stderr.take().map(|err| {
        std::thread::spawn(move || read_capped_stream(err, MAX_SCRIPT_OUTPUT_BYTES))
    });

    let started = Instant::now();
    let mut timed_out = false;
    let exit_code = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status.code().unwrap_or(-1),
            Ok(None) => {
                if started.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    timed_out = true;
                    break -1;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(err) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.map(|h| h.join());
                let _ = stderr_handle.map(|h| h.join());
                return Err(format!("script_only wait failed: {err}"));
            }
        }
    };

    let stdout = stdout_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let mut stderr = stderr_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    if timed_out {
        if !stderr.is_empty() {
            stderr.push('\n');
        }
        stderr.push_str(&format!(
            "script_only command timed out after {}s",
            timeout.as_secs()
        ));
    }
    Ok((exit_code, stdout, stderr))
}

fn should_escalate_script_result(
    exit_code: i32,
    stdout: &str,
    stderr: &str,
    escalate_on_exit_code: Option<i32>,
    escalate_pattern: Option<&str>,
) -> Option<String> {
    let code_triggered = match escalate_on_exit_code {
        None | Some(1) => exit_code != 0,
        Some(target) => exit_code == target,
    };
    if code_triggered {
        return Some(format!("exit code {exit_code}"));
    }
    if let Some(pattern) = escalate_pattern.map(str::trim).filter(|s| !s.is_empty()) {
        let combined = if stderr.is_empty() {
            stdout.to_string()
        } else if stdout.is_empty() {
            stderr.to_string()
        } else {
            format!("{stdout}\n{stderr}")
        };
        let matched = match regex::Regex::new(pattern) {
            Ok(re) => re.is_match(&combined),
            Err(_) => combined.contains(pattern),
        };
        if matched {
            return Some(format!("matched escalatePattern '{pattern}'"));
        }
    }
    None
}

pub(crate) fn run_precheck_command(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
) -> Result<(), (i32, String)> {
    match run_precheck_command_status(command, cwd, timeout) {
        Ok(0) => Ok(()),
        Ok(code) => Err((code, format!("Precheck exited with code {code} (0 tokens used)"))),
        Err(msg) => Err((-1, msg)),
    }
}

pub(crate) fn run_precheck_command_with_expect(
    command: &str,
    cwd: Option<&Path>,
    timeout: Duration,
    expect: &str,
) -> Result<(), (i32, String)> {
    match (expect, run_precheck_command_status(command, cwd, timeout)) {
        ("nonzero", Ok(0)) => Err((
            0,
            "Precheck exited with code 0 (clean, 0 tokens used)".to_string(),
        )),
        ("nonzero", Ok(_nonzero)) => Ok(()),
        ("nonzero", Err(msg)) => Err((-1, msg)),
        (_, Ok(0)) => Ok(()),
        (_, Ok(code)) => Err((code, format!("Precheck exited with code {code} (0 tokens used)"))),
        (_, Err(msg)) => Err((-1, msg)),
    }
}

pub const ARGOS_HEARTBEAT_PRECHECK_CMD: &str = "argos_heartbeat_precheck";

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct ArgosHeartbeatPrecheckSignals {
    pub needs_you_items: usize,
    pub ready_mandates: usize,
    pub due_reminders: usize,
    pub unreviewed_completions: usize,
    pub fingerprint: String,
}

impl ArgosHeartbeatPrecheckSignals {
    pub fn total_actionable(&self) -> usize {
        self.needs_you_items
            + self.ready_mandates
            + self.due_reminders
            + self.unreviewed_completions
    }

    pub fn is_actionable(&self) -> bool {
        self.total_actionable() > 0
    }
}

pub fn evaluate_argos_heartbeat_signals_with_watermark(
    signals: &ArgosHeartbeatPrecheckSignals,
    prev_fingerprint: Option<&str>,
) -> Result<Option<String>, (i32, String)> {
    if !signals.is_actionable() {
        return Err((
            0,
            "Argos heartbeat silent: nothing actionable (0 tokens used)".to_string(),
        ));
    }
    if !signals.fingerprint.is_empty()
        && prev_fingerprint.is_some_and(|prev| !prev.is_empty() && prev == signals.fingerprint)
    {
        return Err((
            0,
            "Argos heartbeat skipped: pending items watermark unchanged (0 tokens used)"
                .to_string(),
        ));
    }
    Ok((!signals.fingerprint.is_empty()).then(|| signals.fingerprint.clone()))
}

pub fn evaluate_argos_heartbeat_signals(
    signals: &ArgosHeartbeatPrecheckSignals,
) -> Result<Option<String>, (i32, String)> {
    evaluate_argos_heartbeat_signals_with_watermark(signals, None)
}

pub fn collect_argos_heartbeat_signals_at(
    mind_root: &Path,
    db_path: &Path,
    now_unix_ms: i64,
    last_run_at_unix_ms: i64,
) -> ArgosHeartbeatPrecheckSignals {
    let mut signals = ArgosHeartbeatPrecheckSignals::default();
    let mut fp_tokens: Vec<String> = Vec::new();

    // 1. Collect agent IDs from mind_root subdirectories and active persist::agents()
    let mut agent_ids: HashSet<String> = HashSet::new();
    if let Ok(entries) = std::fs::read_dir(mind_root) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_dir() {
                if let Some(name) = p.file_name().and_then(|n| n.to_str()) {
                    if !name.starts_with('.') && !name.starts_with('_') {
                        agent_ids.insert(name.to_string());
                    }
                }
            }
        }
    }
    if crate::persist::stores_initialized() {
        if let Ok(guard) = agents().lock() {
            for a in guard.iter() {
                agent_ids.insert(a.id.clone());
            }
        }
    }

    for aid in agent_ids {
        let store = crate::agent_items::load_items_store_at(mind_root, &aid);
        for item in store.items {
            if item.status == "needs_you"
                && item.snooze_until_unix_ms.is_none_or(|until| until <= now_unix_ms)
            {
                signals.needs_you_items += 1;
                fp_tokens.push(format!(
                    "ny:{}:{}:{}",
                    aid, item.id, item.updated_at_unix_ms
                ));
            } else if item.status == "done" && item.updated_at_unix_ms > last_run_at_unix_ms {
                signals.unreviewed_completions += 1;
                fp_tokens.push(format!(
                    "done:{}:{}:{}",
                    aid, item.id, item.updated_at_unix_ms
                ));
            }
        }
    }

    // 2. Check mandates & reactive reminders if db_path exists
    if db_path.is_file() {
        if let Ok(conn) = rusqlite::Connection::open(db_path) {
            if crate::mandates::ensure_mandates_schema(&conn).is_ok() {
                if let Ok(ready) = crate::mandates::list_mandates_with_conn(
                    &conn,
                    Some(crate::mandates::MandateStatus::Ready),
                ) {
                    signals.ready_mandates = ready.len();
                    for m in ready {
                        fp_tokens.push(format!("mandate:{}:{}", m.id, m.updated_at_unix_ms));
                    }
                }
            }
        }
        if let Ok(reminders) = crate::background_tasks::list_reminders_at(db_path, None, None) {
            for r in reminders {
                let is_due = (r.status == "pending"
                    && r.due_at_unix_ms.is_some_and(|due| due <= now_unix_ms))
                    || (r.status == "triggered" && r.updated_at_unix_ms > last_run_at_unix_ms);
                if is_due {
                    signals.due_reminders += 1;
                    fp_tokens.push(format!("rem:{}:{}", r.id, r.updated_at_unix_ms));
                }
            }
        }
    }

    if !fp_tokens.is_empty() {
        fp_tokens.sort();
        signals.fingerprint =
            crate::agent_mind::utils::sha256_hex(fp_tokens.join("\n").as_bytes());
    }

    signals
}

pub(crate) fn compute_pending_items_watermark_at(
    mind_root: &Path,
    agent_id: &str,
    cwd: Option<&Path>,
) -> String {
    let mut tokens: Vec<String> = Vec::new();
    let items_store = crate::agent_items::load_items_store_at(mind_root, agent_id);
    for item in items_store.items {
        if matches!(item.status.as_str(), "needs_you" | "open" | "in_progress") {
            tokens.push(format!(
                "item:{}:{}:{}",
                item.status, item.id, item.updated_at_unix_ms
            ));
        }
    }
    let sug_store = crate::agent_suggestions::load_suggestions_store_at(mind_root, agent_id);
    for sug in sug_store.suggestions {
        if sug.status == "pending" {
            let ts = sug.updated_at_unix_ms.unwrap_or(sug.created_at_unix_ms);
            tokens.push(format!("sug:{}:{}", sug.id, ts));
        }
    }
    if let Some(dir) = cwd {
        if let Ok(head) = read_git_head_sha(dir) {
            tokens.push(format!("head:{head}"));
        }
        if let Ok(mut dirty) = crate::routines_safety::collect_repo_uncommitted_files(dir) {
            dirty.sort();
            for path in dirty {
                tokens.push(format!("dirty:{path}"));
            }
        }
    }
    tokens.sort();
    crate::agent_mind::utils::sha256_hex(tokens.join("\n").as_bytes())
}

fn evaluate_routine_precheck(
    routine: &Value,
    agent_id: &str,
    workspace: Option<&str>,
) -> RoutineResult<Result<Option<String>, (i32, String)>> {
    let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let preset = effective_background_preset(routine);
    let precheck_cmd = validate_precheck_command(routine.get("precheckCommand"))?;
    let precheck_expect = effective_precheck_expect(routine);

    if precheck_cmd.as_deref() == Some(ARGOS_HEARTBEAT_PRECHECK_CMD)
        || routine.get("templateRoutineId").and_then(Value::as_str) == Some("argos-heartbeat")
    {
        let mind_root = crate::agent_mind::agents_root();
        let db_path = crate::persist::db_path();
        let last_run_ms = routine
            .get("lastRunAtUnixMs")
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let signals = collect_argos_heartbeat_signals_at(
            &mind_root,
            &db_path,
            now_ms(),
            last_run_ms,
        );
        let prev_fp = routine
            .get("lastPrecheckFingerprint")
            .and_then(Value::as_str);
        return Ok(evaluate_argos_heartbeat_signals_with_watermark(&signals, prev_fp));
    }

    if preset == Some("commit_safety")
        && matches!(precheck_cmd.as_deref(), None | Some("git status --porcelain"))
    {
        if let Some(dir) = cwd.as_deref() {
            let head_sha = read_git_head_sha(dir).ok();
            let dirty = crate::routines_safety::collect_repo_uncommitted_files(dir).unwrap_or_default();
            let prev_fp = routine
                .get("lastPrecheckFingerprint")
                .and_then(Value::as_str);
            if dirty.is_empty() && head_sha.is_some() && head_sha.as_deref() == prev_fp {
                return Ok(Err((
                    0,
                    "Precheck skipped: repository clean and HEAD unchanged since last audit (0 tokens used)".to_string(),
                )));
            }
            return Ok(Ok(head_sha));
        }
        return Ok(Ok(None));
    }

    if (preset == Some("daily_commits")
        && matches!(precheck_cmd.as_deref(), None | Some("git status --porcelain")))
        || (precheck_cmd.as_deref() == Some("git status --porcelain")
            && precheck_expect == "nonzero")
    {
        if let Some(dir) = cwd.as_deref() {
            return match crate::routines_safety::collect_repo_uncommitted_files(dir) {
                Ok(files) if files.is_empty() => Ok(Err((
                    0,
                    "Precheck skipped: working tree is clean (0 tokens used)".to_string(),
                ))),
                Ok(_) => Ok(Ok(None)),
                Err(err) => Ok(Err((-1, format!("Precheck skipped (0 tokens used): {err}")))),
            };
        }
        return Ok(Err((
            -1,
            "Precheck skipped: workspace directory unavailable (0 tokens used)".to_string(),
        )));
    }

    if let Some(cmd) = precheck_cmd {
        return match run_precheck_command_with_expect(
            &cmd,
            cwd.as_deref(),
            Duration::from_secs(PRECHECK_TIMEOUT_SECS),
            precheck_expect,
        ) {
            Ok(()) => Ok(Ok(None)),
            Err(err) => Ok(Err(err)),
        };
    }

    let routine_mode = effective_routine_mode(routine);
    if routine_mode == "look_around" || (routine_mode == "safe_background" && preset.is_none()) {
        let mind_root = crate::agent_mind::agents_root();
        let fp = compute_pending_items_watermark_at(&mind_root, agent_id, cwd.as_deref());
        let prev_fp = routine
            .get("lastPrecheckFingerprint")
            .and_then(Value::as_str);
        if prev_fp.is_some_and(|prev| !prev.is_empty() && prev == fp) {
            return Ok(Err((
                0,
                "Precheck skipped: pending items and workspace watermark unchanged (0 tokens used)"
                    .to_string(),
            )));
        }
        return Ok(Ok(Some(fp)));
    }

    Ok(Ok(None))
}

// Older records stored `author` as `{ "kind": "user" }`; the UI contract is "builder" | "agent".
fn normalize_record(record: &Value) -> Value {
    let agent_authored = match record.get("author") {
        Some(Value::String(kind)) => kind == "agent",
        Some(Value::Object(object)) => object.get("kind").and_then(Value::as_str) == Some("agent"),
        _ => false,
    };
    let permission_mode = effective_permission_mode(record);
    let linked_skills = validate_linked_skill_refs(record.get("linkedSkillRefs")).unwrap_or_default();
    let precheck_expect = effective_precheck_expect(record).to_string();
    let missed_run_policy = effective_missed_run_policy(record).to_string();
    let missed_run_grace_secs = effective_missed_run_grace_secs(record);
    let node_id = effective_routine_node_id(record);
    let mut normalized = record.clone();
    if let Some(object) = normalized.as_object_mut() {
        object.insert(
            "author".to_string(),
            json!(if agent_authored { "agent" } else { "builder" }),
        );
        object.insert("permissionMode".to_string(), json!(permission_mode));
        object.insert("linkedSkillRefs".to_string(), json!(linked_skills));
        object.insert("precheckExpect".to_string(), json!(precheck_expect));
        object.insert("missedRunPolicy".to_string(), json!(missed_run_policy));
        object.insert(
            "missedRunGraceSecs".to_string(),
            json!(missed_run_grace_secs),
        );
        object.insert("nodeId".to_string(), json!(node_id));
        if effective_background_preset(record) == Some("commit_safety") {
            object.insert("isolationMode".to_string(), json!("none"));
            object.insert("commitPolicy".to_string(), json!("none"));
        } else if effective_background_preset(record) == Some("daily_commits") {
            object.insert("isolationMode".to_string(), json!("none"));
            if object
                .get("commitPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                object.insert("commitPolicy".to_string(), json!("local_only_guarded"));
            }
        }
    }
    normalized
}

// Optimistic concurrency token: a content hash of one agent's routines (64 lowercase hex characters).
fn agent_revision(records: &[Value], agent_id: &str) -> String {
    let mut lines: Vec<String> = records
        .iter()
        .map(normalize_record)
        .filter(|record| record.get("agentId").and_then(Value::as_str) == Some(agent_id))
        .map(|record| record.to_string())
        .collect();
    lines.sort();
    let mut revision = String::with_capacity(64);
    for lane in 0u8..4 {
        let mut hasher = DefaultHasher::new();
        lane.hash(&mut hasher);
        agent_id.hash(&mut hasher);
        lines.hash(&mut hasher);
        revision.push_str(&format!("{:016x}", hasher.finish()));
    }
    revision
}

// Next scheduled time. Clock/cron cadences are evaluated in UTC: Studio has no local-calendar dependency.
fn next_run_after(cadence: &Value, from_ms: i64) -> i64 {
    match cadence.get("kind").and_then(Value::as_str) {
        Some("interval") => {
            let seconds = cadence.get("seconds").and_then(Value::as_f64).unwrap_or(3600.0);
            return from_ms.saturating_add((seconds * 1000.0).round() as i64);
        }
        Some("cron") => {
            let expr = cadence
                .get("expr")
                .and_then(Value::as_str)
                .unwrap_or("0 * * * *");
            return next_cron_after(expr, from_ms);
        }
        Some("event" | "on_session_open") => {
            return from_ms.saturating_add(MS_PER_DAY * 365);
        }
        _ => {}
    }
    let hour = cadence.get("hour").and_then(Value::as_i64).unwrap_or(0);
    let minute = cadence.get("minute").and_then(Value::as_i64).unwrap_or(0);
    let weekdays: Option<Vec<i64>> = cadence
        .get("weekdays")
        .and_then(Value::as_array)
        .map(|days| days.iter().filter_map(Value::as_i64).collect());
    let first_day = from_ms.div_euclid(MS_PER_DAY);
    for offset in 0..=8 {
        let day = first_day + offset;
        let candidate = day * MS_PER_DAY + hour * MS_PER_HOUR + minute * MS_PER_MINUTE;
        // 1970-01-01 was a Thursday; weekdays use the cadence contract (1 = Sunday ... 7 = Saturday).
        let weekday = (day + 4).rem_euclid(7) + 1;
        let allowed = weekdays.as_ref().map_or(true, |days| days.contains(&weekday));
        if candidate > from_ms && allowed {
            return candidate;
        }
    }
    from_ms.saturating_add(MS_PER_DAY)
}

// Map all 7 supported agent engines (and aliases) onto their chat provider.
fn chat_provider_for_engine(engine: &str) -> Option<&'static str> {
    match engine.trim().to_ascii_lowercase().as_str() {
        "claude" | "claude-code" => Some("claude"),
        "codex" => Some("codex"),
        "cursor" | "cursor-agent" => Some("cursor"),
        "grok" => Some("grok"),
        "opencode" | "open-code" => Some("opencode"),
        "antigravity" | "agy" => Some("antigravity"),
        "gemini" => Some("gemini"),
        _ => None,
    }
}

fn owned_by(record: &Value, agent_id: &str) -> bool {
    record.get("agentId").and_then(Value::as_str) == Some(agent_id)
}

fn is_routine(record: &Value, agent_id: &str, routine_id: &str) -> bool {
    owned_by(record, agent_id) && record.get("id").and_then(Value::as_str) == Some(routine_id)
}

fn ensure_revision(list: &[Value], agent_id: &str, expected: &str) -> RoutineResult<()> {
    if agent_revision(list, agent_id) == expected {
        return Ok(());
    }
    Err(RoutineCommandError::new(
        "routine_conflict",
        "These routines changed. Reload them before saving again.",
    ))
}

fn ensure_name_free(
    list: &[Value],
    agent_id: &str,
    name: &str,
    except_id: Option<&str>,
) -> RoutineResult<()> {
    let wanted = name.to_lowercase();
    let taken = list.iter().any(|record| {
        owned_by(record, agent_id)
            && record.get("id").and_then(Value::as_str) != except_id
            && record
                .get("name")
                .and_then(Value::as_str)
                .is_some_and(|existing| existing.to_lowercase() == wanted)
    });
    if taken {
        return Err(RoutineCommandError::new(
            "routine_duplicate_name",
            "This agent already has a routine with that name.",
        ));
    }
    Ok(())
}

fn ensure_capacity(list: &[Value], agent_id: &str) -> RoutineResult<()> {
    if list.len() >= MAX_ROUTINES_TOTAL {
        return Err(RoutineCommandError::new(
            "routine_total_limit",
            "Kite Code already stores the maximum number of routines.",
        ));
    }
    if list.iter().filter(|record| owned_by(record, agent_id)).count() >= MAX_ROUTINES_PER_AGENT {
        return Err(RoutineCommandError::new(
            "routine_limit",
            "This agent already has 20 routines. Pause or remove one first.",
        ));
    }
    Ok(())
}

fn agent_exists(agent_id: &str) -> bool {
    agents().lock().unwrap().iter().any(|agent| agent.id == agent_id)
}

pub fn routine_collection_snapshot() -> Value {
    let mut owner_ids: Vec<String> = agents()
        .lock()
        .unwrap()
        .iter()
        .map(|agent| agent.id.clone())
        .collect();
    let records: Vec<Value> = routines()
        .lock()
        .unwrap()
        .iter()
        .map(normalize_record)
        .collect();
    for record in &records {
        if let Some(owner) = record.get("agentId").and_then(Value::as_str) {
            if !owner_ids.iter().any(|id| id == owner) {
                owner_ids.push(owner.to_string());
            }
        }
    }
    let agent_revisions: Vec<Value> = owner_ids
        .iter()
        .map(|id| json!({ "agentId": id, "revision": agent_revision(&records, id) }))
        .collect();
    json!({
        "schemaVersion": SCHEMA_VERSION,
        "routines": records,
        "agentRevisions": agent_revisions,
        "runNowAvailability": { "available": true, "reason": "" }
    })
}

fn reserve_run_request(request_id: &str, routine_id: &str) -> RoutineResult<Option<String>> {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    if let Some(existing) = requests.iter().find(|item| item.id == request_id) {
        if existing.routine_id != routine_id {
            return Err(invalid("The routine run request identifier is already in use."));
        }
        return match &existing.thread_id {
            Some(thread_id) => Ok(Some(thread_id.clone())),
            None => Err(RoutineCommandError::new(
                "routine_run_pending",
                "That routine run is already starting.",
            )),
        };
    }
    requests.push(RunRequest {
        id: request_id.to_string(),
        routine_id: routine_id.to_string(),
        thread_id: None,
    });
    if requests.len() > MAX_REMEMBERED_RUN_REQUESTS {
        requests.remove(0);
    }
    Ok(None)
}

fn complete_run_request(request_id: &str, routine_id: &str, thread_id: &str) {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    if let Some(item) = requests.iter_mut().find(|item| item.id == request_id) {
        item.thread_id = Some(thread_id.to_string());
        return;
    }
    requests.push(RunRequest {
        id: request_id.to_string(),
        routine_id: routine_id.to_string(),
        thread_id: Some(thread_id.to_string()),
    });
}

fn release_run_request(request_id: &str) {
    let mut requests = RUN_REQUESTS.lock().unwrap();
    requests.retain(|item| !(item.id == request_id && item.thread_id.is_none()));
}

struct InFlightRoutineGuard(String);

impl Drop for InFlightRoutineGuard {
    fn drop(&mut self) {
        if let Ok(mut set) = in_flight_routines().lock() {
            set.remove(&self.0);
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum RoutineTurnSettlement {
    Succeeded {
        assistant_text: String,
    },
    WaitingApproval {
        assistant_text: String,
    },
    Failed {
        timed_out: bool,
        assistant_text: String,
        error: String,
    },
}

#[derive(Debug, Clone)]
struct WorktreeRunContext {
    repo_root: PathBuf,
    worktree_path: PathBuf,
    worktree_branch: String,
    base_sha: String,
}

fn classify_thread_settlement_status<F>(
    status: &str,
    assistant_text: String,
    failure_msg: Option<String>,
    thread_tail_fn: F,
) -> RoutineTurnSettlement
where
    F: FnOnce() -> String,
{
    if status == "waiting" {
        return RoutineTurnSettlement::WaitingApproval { assistant_text };
    }
    if status == "error" {
        let err = failure_msg
            .or_else(|| {
                let tail = thread_tail_fn();
                (!tail.trim().is_empty()).then_some(tail)
            })
            .unwrap_or_else(|| "Routine turn failed.".to_string());
        return RoutineTurnSettlement::Failed {
            timed_out: false,
            assistant_text,
            error: err,
        };
    }
    RoutineTurnSettlement::Succeeded { assistant_text }
}

fn await_routine_turn_settlement(
    thread_id: &str,
    run_id: &str,
    timeout: Duration,
) -> RoutineTurnSettlement {
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    {
        let Ok(mut live) = crate::chat::runtime::live_turns().lock() else {
            return RoutineTurnSettlement::Failed {
                timed_out: false,
                assistant_text: String::new(),
                error: "live_turns lock poisoned".to_string(),
            };
        };
        loop {
            let finished = match live.runs.get(run_id) {
                Some(run) => run.finished,
                None => true,
            };
            if finished {
                break;
            }
            let now = Instant::now();
            if now >= deadline {
                timed_out = true;
                break;
            }
            let remaining = deadline.saturating_duration_since(now);
            let Ok((guard, wait_res)) = crate::chat::runtime::live_cv().wait_timeout(live, remaining) else {
                return RoutineTurnSettlement::Failed {
                    timed_out: false,
                    assistant_text: String::new(),
                    error: "live_cv wait failed".to_string(),
                };
            };
            live = guard;
            if wait_res.timed_out()
                && Instant::now() >= deadline
                && live.runs.get(run_id).is_some_and(|r| !r.finished)
            {
                timed_out = true;
                break;
            }
        }
    }

    if timed_out {
        crate::chat::cancel_turn(thread_id);
        let msg = format!("Routine turn timed out after {}s.", timeout.as_secs());
        return RoutineTurnSettlement::Failed {
            timed_out: true,
            assistant_text: String::new(),
            error: msg,
        };
    }

    let (status, failure_msg) = {
        let Ok(all) = crate::persist::threads().lock() else {
            return RoutineTurnSettlement::Failed {
                timed_out: false,
                assistant_text: String::new(),
                error: "threads lock poisoned".to_string(),
            };
        };
        let thread = all
            .iter()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id));
        let status = thread
            .and_then(|t| t.get("status").and_then(Value::as_str))
            .unwrap_or("idle")
            .to_string();
        let failure_msg = thread
            .and_then(|t| t.pointer("/turnFailure/message").and_then(Value::as_str))
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        (status, failure_msg)
    };

    let assistant_text = crate::chat::subagents::extract_final_assistant_text(thread_id);
    classify_thread_settlement_status(&status, assistant_text, failure_msg, || {
        crate::dispatch_wire::protocol::thread_tail(thread_id)
    })
}

fn archive_quiet_routine_thread(thread_id: &str, now: i64) {
    let mut updated = false;
    if let Ok(mut list) = crate::persist::threads().lock() {
        if let Some(thread) = list
            .iter_mut()
            .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id))
        {
            thread["archived"] = json!(true);
            thread["archivedAtUnixMs"] = json!(now);
            thread["ephemeral"] = json!(true);
            crate::chat::threads::touch(thread);
            updated = true;
        }
    }
    if updated {
        persist();
        crate::host_events::emit_gui_and_remote_event(
            "kite:threads-changed",
            "thread.archived",
            &json!({
                "threadId": thread_id,
                "archived": true,
                "archivedAtUnixMs": now,
                "quietRoutine": true,
            }),
        );
        if let Some(summary) = crate::remote::events::thread_summary_snapshot(thread_id) {
            crate::remote::publish_remote_event("thread.summary_updated", summary);
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn launch_routine_chat_turn(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    provider: &str,
    name: &str,
    prompt: &str,
    workspace: Option<&str>,
    permission_mode: &str,
    agent_profile: Option<&crate::persist::AgentProfile>,
    worktree_path: Option<&Path>,
) -> RoutineResult<(String, String)> {
    let resolved_cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace);
    let explicit_place_roots = agent_profile
        .map(|a| crate::agents::resolve_agent_place_roots_only(&a.place_display_names))
        .unwrap_or_default();
    let effective_thread_ws: Option<String> = resolved_cwd
        .as_deref()
        .and_then(|p| crate::agents::find_matching_workspace_id_for_place(&p.to_string_lossy()))
        .or_else(|| {
            if explicit_place_roots.is_empty() {
                workspace
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToString::to_string)
            } else {
                agent_profile.and_then(|profile| {
                    crate::agents::resolve_agent_default_workspace_id(None, profile)
                })
            }
        });
    let thread = crate::chat::create_thread(
        Some(agent_id),
        &format!("Routine: {name}"),
        provider,
        effective_thread_ws.as_deref(),
    );
    let thread_id = thread
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if thread_id.is_empty() {
        return Err(RoutineCommandError::new(
            "routine_run_failed",
            "The routine could not create a chat thread.",
        ));
    }

    let mut patch = json!({
        "provider": provider,
        "mode": permission_mode,
        "routineId": routine_id,
    });
    if let Some(ag) = agent_profile {
        if let Some(model) = ag.default_model.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            patch["model"] = json!(model);
        }
        if !ag.default_provider_options.is_empty() {
            patch["providerOptions"] = json!(ag.default_provider_options);
            if let Some(effort) = ag
                .default_provider_options
                .iter()
                .find(|o| o.get("id").and_then(Value::as_str) == Some("effort"))
                .and_then(|o| o.get("value").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                patch["effort"] = json!(effort);
            }
        }
    }
    crate::chat::configure_thread(&thread_id, &patch);

    {
        let mut updated = false;
        if let Ok(mut all) = crate::persist::threads().lock() {
            if let Some(t) = all
                .iter_mut()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(thread_id.as_str()))
            {
                t["routineId"] = json!(routine_id);
                t["titleOrigin"] = json!("routine");
                t["ephemeral"] = json!(true);
                if let Some(wt) = worktree_path {
                    let wt_str = wt.to_string_lossy().to_string();
                    t["workspaceMode"] = json!("branch");
                    t["worktreePath"] = json!(wt_str);
                    t["workingDirectory"] = json!(wt_str);
                } else if let Some(cwd) = resolved_cwd.clone() {
                    if t.get("workingDirectory")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .is_none()
                    {
                        t["workingDirectory"] = json!(cwd.to_string_lossy().to_string());
                    }
                }
                crate::chat::threads::touch(t);
                updated = true;
            }
        }
        if updated {
            persist();
        }
    }

    let started = crate::chat::start_turn(
        &thread_id,
        Some(agent_id),
        prompt,
        Vec::new(),
        Some(routine_id),
    );
    let run_id = started
        .get("runId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_string();
    if run_id.is_empty() {
        return Err(RoutineCommandError::new(
            "routine_run_failed",
            "The routine could not start a chat run.",
        ));
    }
    let _ = routine;
    Ok((thread_id, run_id))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RoutineCircuitBreakerResult {
    pub consecutive_failures: u64,
    pub tripped: bool,
}

pub(crate) fn apply_routine_circuit_breaker_with_error_in_record(
    record: &mut Value,
    succeeded: bool,
    error_text: Option<&str>,
    threshold: u64,
) -> RoutineCircuitBreakerResult {
    let mut state = crate::autonomy_guard::CircuitBreakerState {
        consecutive_failures: record
            .get("consecutiveFailures")
            .and_then(Value::as_u64)
            .unwrap_or(0) as u32,
        last_error_fingerprint: record
            .get("lastErrorFingerprint")
            .and_then(Value::as_str)
            .map(str::to_string),
        last_error_preview: record
            .get("lastError")
            .and_then(Value::as_str)
            .map(str::to_string),
        tripped: record.get("pausedReason").and_then(Value::as_str) == Some("circuit_breaker"),
        tripped_at_unix_ms: None,
    };
    let mut policy = record
        .get("budgetPolicy")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::HardBudgetPolicy>(v.clone()).ok())
        .unwrap_or_default();
    policy.circuit_breaker_threshold = threshold as u32;

    let decision = crate::autonomy_guard::evaluate_circuit_breaker(
        &mut state,
        &policy,
        succeeded,
        error_text,
    );
    record["consecutiveFailures"] = json!(state.consecutive_failures);
    record["lastErrorFingerprint"] = match state.last_error_fingerprint {
        Some(fp) => json!(fp),
        None => Value::Null,
    };
    match decision {
        crate::autonomy_guard::CircuitBreakerDecision::Healthy {
            consecutive_failures,
        } => {
            if succeeded
                && record.get("pausedReason").and_then(Value::as_str) == Some("circuit_breaker")
            {
                record["pausedReason"] = Value::Null;
            }
            RoutineCircuitBreakerResult {
                consecutive_failures: u64::from(consecutive_failures),
                tripped: false,
            }
        }
        crate::autonomy_guard::CircuitBreakerDecision::Tripped {
            consecutive_failures,
            ..
        } => {
            record["enabled"] = json!(false);
            record["nextRunAtUnixMs"] = Value::Null;
            record["pausedReason"] = json!("circuit_breaker");
            RoutineCircuitBreakerResult {
                consecutive_failures: u64::from(consecutive_failures),
                tripped: true,
            }
        }
    }
}

pub(crate) fn apply_routine_circuit_breaker_in_record(
    record: &mut Value,
    succeeded: bool,
    threshold: u64,
) -> RoutineCircuitBreakerResult {
    apply_routine_circuit_breaker_with_error_in_record(record, succeeded, None, threshold)
}

/// Evaluates hard daily budgets (tokens, wall time, runs/day) on a routine record using the
/// shared `autonomy_guard` engine. Pauses the routine when a hard cap is exceeded.
pub(crate) fn evaluate_routine_hard_budget_in_record(
    record: &mut Value,
    now_ms: i64,
    estimated_next_tokens: u64,
) -> crate::autonomy_guard::BudgetCheckResult {
    let policy = record
        .get("budgetPolicy")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::HardBudgetPolicy>(v.clone()).ok())
        .unwrap_or_default();
    let usage = record
        .get("budgetUsage")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::BudgetUsageSnapshot>(v.clone()).ok())
        .unwrap_or_default();
    let res = crate::autonomy_guard::evaluate_hard_budget(
        &policy,
        &usage,
        now_ms,
        estimated_next_tokens,
    );
    if matches!(res, crate::autonomy_guard::BudgetCheckResult::PauseBudget { .. }) {
        record["enabled"] = json!(false);
        record["nextRunAtUnixMs"] = Value::Null;
        record["pausedReason"] = json!("budget_exceeded");
    }
    res
}

/// Records consumed tokens & wall time on a routine's daily budget usage snapshot.
pub(crate) fn record_routine_budget_usage_in_record(
    record: &mut Value,
    now_ms: i64,
    tokens: u64,
    wall_secs: u64,
) {
    let mut usage = record
        .get("budgetUsage")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::BudgetUsageSnapshot>(v.clone()).ok())
        .unwrap_or_default();
    usage.record_run(now_ms, tokens, wall_secs);
    record["budgetUsage"] = json!(usage);
}

/// Records an integration / discard / revert outcome on a routine's earned Trust Ladder.
pub(crate) fn record_routine_trust_outcome_in_record(
    record: &mut Value,
    outcome: crate::autonomy_guard::TrustOutcome,
) -> crate::autonomy_guard::TrustTransition {
    let mut state = record
        .get("trustLadder")
        .and_then(|v| serde_json::from_value::<crate::autonomy_guard::TrustLadderState>(v.clone()).ok())
        .unwrap_or_default();
    let tr = crate::autonomy_guard::record_trust_outcome(
        &mut state,
        outcome,
        crate::autonomy_guard::TRUST_PROMOTION_THRESHOLD,
    );
    record["trustLevel"] = json!(state.level.as_str());
    record["trustLadder"] = json!(state);
    tr
}

pub(crate) fn record_routine_circuit_breaker_needs_you_at(
    mind_root: &Path,
    agent_id: &str,
    routine_id: &str,
    routine_name: &str,
    consecutive_failures: u64,
    last_error: &str,
) -> Option<String> {
    let err_preview: String = last_error.trim().chars().take(400).collect();
    let payload = json!({
        "agentId": agent_id,
        "title": format!("Routine '{routine_name}' paused after {consecutive_failures} consecutive failures"),
        "description": format!(
            "Circuit breaker paused routine '{routine_name}' ({routine_id}) after {consecutive_failures} consecutive failures.\n\nLast error: {err_preview}"
        ),
        "status": "needs_you",
        "kind": "decision",
        "source": "routine_circuit_breaker",
        "linkedRoutineId": routine_id,
        "question": format!("Routine '{routine_name}' failed {consecutive_failures} times in a row and was paused. How would you like to proceed?"),
        "options": [
            { "id": "resume", "label": "Inspect & Re-enable", "description": "Review the error and re-enable the routine." },
            { "id": "keep_paused", "label": "Keep Paused", "description": "Leave the routine paused until fixed." }
        ]
    });
    crate::agent_items::create_agent_work_item_at(mind_root, &payload)
        .ok()
        .and_then(|v| v.pointer("/item/id").and_then(Value::as_str).map(str::to_string))
}

fn update_routine_run_metadata(
    agent_id: &str,
    routine_id: &str,
    last_run_status: &str,
    pending_approval_item_id: Option<&str>,
    last_error: Option<&str>,
) {
    let mut tripped_info: Option<(String, u64)> = None;
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["lastRunStatus"] = json!(last_run_status);
            item["pendingApprovalItemId"] = match pending_approval_item_id {
                Some(id) if !id.trim().is_empty() => json!(id),
                _ => Value::Null,
            };
            item["lastError"] = match last_error {
                Some(err) if !err.trim().is_empty() => json!(err),
                _ => Value::Null,
            };
            if matches!(last_run_status, "succeeded" | "quiet") {
                apply_routine_circuit_breaker_in_record(
                    item,
                    true,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
            } else if last_run_status == "failed" {
                let cb = apply_routine_circuit_breaker_with_error_in_record(
                    item,
                    false,
                    last_error,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
                if cb.tripped {
                    let rname = item
                        .get("name")
                        .and_then(Value::as_str)
                        .unwrap_or("Routine")
                        .to_string();
                    tripped_info = Some((rname, cb.consecutive_failures));
                }
            }
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
    if let Some((rname, failures)) = tripped_info {
        let _ = record_routine_circuit_breaker_needs_you_at(
            &crate::agent_mind::agents_root(),
            agent_id,
            routine_id,
            &rname,
            failures,
            last_error.unwrap_or("Routine run failed"),
        );
    }
}

fn find_active_approval_item_id_for_routine(
    agent_id: &str,
    routine_id: &str,
    thread_id: &str,
) -> Option<String> {
    let listed = crate::agent_items::list_agent_work_items(Some(json!({
        "agentId": agent_id,
        "status": "needs_you",
    })))
    .ok()?;
    let items = listed.get("items").and_then(Value::as_array)?;
    for item in items {
        let matches_routine =
            item.get("linkedRoutineId").and_then(Value::as_str) == Some(routine_id);
        let matches_thread =
            item.get("linkedThreadId").and_then(Value::as_str) == Some(thread_id);
        if matches_routine || matches_thread {
            if let Some(id) = item.get("id").and_then(Value::as_str) {
                return Some(id.to_string());
            }
        }
    }
    None
}

fn extract_clean_routine_summary_and_count(raw: &str) -> (String, usize) {
    let normalized = raw.replace("\r\n", "\n").replace('\r', "\n");
    let mut kept_lines: Vec<&str> = Vec::new();
    let mut suggestion_count = 0usize;
    let mut in_regular_fence = false;
    let mut in_directive_fence = false;
    let mut in_suggestion = false;

    for raw_line in normalized.lines() {
        let trimmed = raw_line.trim();
        if in_suggestion {
            if trimmed.starts_with(":::") || trimmed.ends_with(":::") {
                in_suggestion = false;
            }
            continue;
        }
        if in_directive_fence {
            if trimmed.starts_with("```") {
                in_directive_fence = false;
            }
            continue;
        }
        if !in_regular_fence && trimmed.starts_with(":::") {
            let after_colons = trimmed[3..].trim();
            let lower = after_colons.to_ascii_lowercase();
            let is_suggestion = lower == "suggestion"
                || lower.starts_with("suggestion ")
                || lower.starts_with("suggestion\t")
                || lower.starts_with("suggestion{");
            if is_suggestion {
                suggestion_count += 1;
                let single_line = after_colons.trim_end().ends_with(":::");
                if !single_line {
                    in_suggestion = true;
                }
                continue;
            }
            if !after_colons.is_empty() {
                let single_line = after_colons.trim_end().ends_with(":::");
                if !single_line {
                    in_suggestion = true;
                }
                continue;
            }
        }
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            if !in_regular_fence {
                let tag = trimmed
                    .trim_start_matches(|c: char| c == '`' || c == '~')
                    .trim()
                    .to_ascii_lowercase();
                if tag.starts_with("kite-agent-offer") {
                    in_directive_fence = true;
                    continue;
                }
                in_regular_fence = true;
            } else {
                in_regular_fence = false;
            }
        }

        if trimmed.is_empty() {
            if kept_lines.last().is_some_and(|prev| !prev.is_empty()) {
                kept_lines.push("");
            }
        } else {
            kept_lines.push(raw_line.trim_end());
        }
    }

    while kept_lines.last().is_some_and(|l| l.is_empty()) {
        kept_lines.pop();
    }
    (kept_lines.join("\n").trim().to_string(), suggestion_count)
}

#[cfg(test)]
pub(crate) fn strip_structured_directives_from_text(raw: &str) -> String {
    extract_clean_routine_summary_and_count(raw).0
}

fn strip_markdown_inline_links(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(open) = rest.find('[') {
        out.push_str(&rest[..open]);
        let after_open = &rest[open + 1..];
        if let Some(mid) = after_open.find("](") {
            let label = &after_open[..mid];
            let after_mid = &after_open[mid + 2..];
            if !label.contains('\n') {
                if let Some(close) = after_mid.find(')') {
                    if !after_mid[..close].contains('\n') {
                        out.push_str(label);
                        rest = &after_mid[close + 1..];
                        continue;
                    }
                }
            }
        }
        out.push('[');
        rest = after_open;
    }
    out.push_str(rest);
    out
}

fn strip_plain_line_markdown_prefix(mut line: &str) -> &str {
    loop {
        let trimmed = line.trim_start();
        if let Some(rest) = trimmed.strip_prefix('>') {
            line = rest;
            continue;
        }
        if let Some(after_hashes) = trimmed.strip_prefix('#') {
            let stripped_hashes = after_hashes.trim_start_matches('#');
            if stripped_hashes.is_empty() || stripped_hashes.starts_with(char::is_whitespace) {
                line = stripped_hashes.trim_start();
                continue;
            }
        }
        if let Some(rest) = trimmed
            .strip_prefix("- ")
            .or_else(|| trimmed.strip_prefix("* "))
            .or_else(|| trimmed.strip_prefix("+ "))
            .or_else(|| trimmed.strip_prefix("• "))
        {
            line = rest;
            continue;
        }
        if let Some(rest) = trimmed
            .strip_prefix("[ ] ")
            .or_else(|| trimmed.strip_prefix("[x] "))
            .or_else(|| trimmed.strip_prefix("[X] "))
        {
            line = rest;
            continue;
        }
        let digit_len = trimmed.bytes().take_while(|b| b.is_ascii_digit()).count();
        if (1..=3).contains(&digit_len) {
            let after_digits = &trimmed[digit_len..];
            if let Some(rest) = after_digits
                .strip_prefix(". ")
                .or_else(|| after_digits.strip_prefix(") "))
            {
                line = rest;
                continue;
            }
        }
        return trimmed;
    }
}

fn truncate_notification_summary(text: &str, max_chars: usize) -> String {
    let total = text.chars().count();
    if total <= max_chars || max_chars == 0 {
        return text.to_string();
    }
    if max_chars <= 1 {
        return "…".to_string();
    }
    let prefix: String = text.chars().take(max_chars - 1).collect();
    let trimmed = prefix
        .rfind(char::is_whitespace)
        .filter(|&idx| prefix[..idx].chars().count() >= max_chars / 2)
        .map(|idx| prefix[..idx].trim_end())
        .unwrap_or_else(|| prefix.trim_end());
    format!("{trimmed}…")
}

pub(crate) fn sanitize_routine_notification_summary(
    raw: &str,
    routine_name: &str,
    max_chars: usize,
) -> String {
    let (without_directives, suggestion_count) = extract_clean_routine_summary_and_count(raw);
    let mut in_fence = false;
    let mut parts: Vec<String> = Vec::new();

    for raw_line in without_directives.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() {
            continue;
        }
        let compact: String = trimmed.chars().filter(|c| !c.is_whitespace()).collect();
        if compact.len() >= 3
            && (compact.chars().all(|c| c == '-')
                || compact.chars().all(|c| c == '*')
                || compact.chars().all(|c| c == '='))
        {
            continue;
        }
        let no_prefix = strip_plain_line_markdown_prefix(trimmed);
        let no_links = strip_markdown_inline_links(no_prefix);
        let no_markers = no_links.replace("**", "").replace('`', "");
        let collapsed = no_markers.split_whitespace().collect::<Vec<_>>().join(" ");
        if !collapsed.is_empty() {
            parts.push(collapsed);
        }
    }

    let plain = parts.join(" ");
    let final_text = if !plain.is_empty() {
        plain
    } else if suggestion_count > 0 {
        let plural = if suggestion_count == 1 { "" } else { "s" };
        format!("{suggestion_count} proposal{plural} ready to review")
    } else {
        format!("Routine '{routine_name}' completed.")
    };
    truncate_notification_summary(&final_text, max_chars)
}

#[allow(clippy::too_many_arguments)]
fn finalize_waiting_approval_with<R, U>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    run_id: &str,
    thread_id: &str,
    started_at_unix_ms: i64,
    retry_attempt: i64,
    assistant_text: &str,
    changed_files_count: i64,
    worktree_branch: Option<&str>,
    worktree_path: Option<&str>,
    approval_item_id: Option<&str>,
    mut record_run: R,
    mut update_routine_meta: U,
) where
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
{
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");
    let preserved_item_id = approval_item_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            routine
                .get("pendingApprovalItemId")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let summary_text = {
        let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
        if !cleaned.is_empty() {
            cleaned.chars().take(2000).collect::<String>()
        } else if suggestion_count > 0 {
            let plural = if suggestion_count == 1 { "" } else { "s" };
            format!("{suggestion_count} proposal{plural} ready to review ({trigger_kind}).")
        } else {
            format!("Routine '{name}' is waiting for approval ({trigger_kind}).")
        }
    };
    record_run(&RoutineRunRecord {
        run_id: run_id.to_string(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "waiting_approval".to_string(),
        started_at_unix_ms,
        finished_at_unix_ms: None,
        thread_id: Some(thread_id.to_string()),
        summary: Some(summary_text),
        changed_files_count,
        retry_attempt,
        error: None,
        worktree_branch: worktree_branch.map(ToString::to_string),
        worktree_path: worktree_path.map(ToString::to_string),
        commit_sha: None,
        approval_item_id: preserved_item_id.clone(),
        node_id: effective_routine_node_id(routine),
    });
    update_routine_meta("waiting_approval", preserved_item_id.as_deref(), None);
}

fn persist_routine_precheck_fingerprint(agent_id: &str, routine_id: &str, fp: &str) {
    let trimmed = fp.trim();
    if trimmed.is_empty() {
        return;
    }
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["lastPrecheckFingerprint"] = json!(trimmed);
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
}

fn apply_routine_quota_hold_at(
    agent_id: &str,
    routine_id: &str,
    err_msg: &str,
    now: i64,
    backoff_ms: i64,
) -> Option<i64> {
    if !is_quota_or_rate_limit_error(err_msg) {
        return None;
    }
    let hold_until = now.saturating_add(backoff_ms.max(MS_PER_MINUTE));
    let mut mutated = false;
    if let Ok(mut list) = routines().lock() {
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["quotaHoldUntilMs"] = json!(hold_until);
            mutated = true;
        }
    }
    if mutated {
        persist();
        Some(hold_until)
    } else {
        None
    }
}

fn clear_routine_quota_hold(agent_id: &str, routine_id: &str) {
    let mut mutated = false;
    if let Ok(mut list) = routines().lock() {
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            if item
                .get("quotaHoldUntilMs")
                .is_some_and(|v| !v.is_null())
            {
                item["quotaHoldUntilMs"] = Value::Null;
                mutated = true;
            }
        }
    }
    if mutated {
        persist();
    }
}

#[allow(clippy::too_many_arguments)]
fn finalize_routine_turn_outcome_with<R, A, O>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    run_id: &str,
    thread_id: &str,
    started_at_unix_ms: i64,
    retry_attempt: i64,
    ok: bool,
    assistant_text: &str,
    failure_msg: Option<&str>,
    pending_precheck_fp: Option<&str>,
    mut record_run: R,
    mut archive_thread: A,
    mut emit_actions: O,
) -> bool
where
    R: FnMut(&RoutineRunRecord),
    A: FnMut(&str, i64),
    O: FnMut(&str, bool),
{
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");
    let now = now_ms();

    if ok && is_heartbeat_ok(assistant_text) {
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "quiet".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some("HEARTBEAT_OK".to_string()),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Some(fp) = pending_precheck_fp {
            persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
        }
        clear_routine_quota_hold(agent_id, routine_id);
        archive_thread(thread_id, now);
        return true;
    }

    if ok {
        let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
        let summary_text = if !cleaned.is_empty() {
            cleaned.chars().take(2000).collect::<String>()
        } else if suggestion_count > 0 {
            let plural = if suggestion_count == 1 { "" } else { "s" };
            format!("{suggestion_count} proposal{plural} ready to review.")
        } else {
            format!("Routine '{name}' completed ({trigger_kind}).")
        };
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "succeeded".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some(summary_text.clone()),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Some(fp) = pending_precheck_fp {
            persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
        }
        clear_routine_quota_hold(agent_id, routine_id);
        emit_actions(&summary_text, false);
        true
    } else {
        let err_msg = failure_msg
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .or_else(|| {
                let t = assistant_text.trim();
                (!t.is_empty()).then(|| t.chars().take(1000).collect())
            })
            .unwrap_or_else(|| format!("Routine '{name}' failed ({trigger_kind})."));
        record_run(&RoutineRunRecord {
            run_id: run_id.to_string(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "failed".to_string(),
            started_at_unix_ms,
            finished_at_unix_ms: Some(now),
            thread_id: Some(thread_id.to_string()),
            summary: Some(err_msg.clone()),
            changed_files_count: 0,
            retry_attempt,
            error: Some(err_msg.clone()),
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        let quota_hit = is_quota_or_rate_limit_error(&err_msg)
            || is_quota_or_rate_limit_error(assistant_text);
        let mut tripped_info: Option<(String, u64)> = None;
        {
            let mut list = routines().lock().unwrap();
            if let Some(item) = list
                .iter_mut()
                .find(|item| is_routine(item, agent_id, routine_id))
            {
                item["lastError"] = json!(err_msg);
                item["lastRunStatus"] = json!("failed");
                if quota_hit {
                    item["quotaHoldUntilMs"] = json!(now.saturating_add(QUOTA_HOLD_DEFAULT_MS));
                }
                let cb = apply_routine_circuit_breaker_in_record(
                    item,
                    false,
                    ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
                );
                if cb.tripped {
                    tripped_info = Some((name.to_string(), cb.consecutive_failures));
                }
            }
        }
        persist();
        if let Some((rname, failures)) = tripped_info {
            let _ = record_routine_circuit_breaker_needs_you_at(
                &crate::agent_mind::agents_root(),
                agent_id,
                routine_id,
                &rname,
                failures,
                &err_msg,
            );
        }
        false
    }
}

fn sanitize_routine_worktree_slug(raw: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in raw.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 48 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-');
    if trimmed.is_empty() {
        "run".to_string()
    } else {
        trimmed.to_string()
    }
}

fn read_git_head_sha(dir: &Path) -> Result<String, String> {
    let out = crate::hidden_exec::hidden_command("git")
        .current_dir(dir)
        .args(["rev-parse", "HEAD"])
        .output()
        .map_err(|e| format!("Failed to resolve HEAD SHA: {e}"))?;
    if !out.status.success() {
        let stderr = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if stderr.is_empty() {
            "git rev-parse HEAD failed".to_string()
        } else {
            stderr
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn cleanup_routine_worktree_ctx(wt: &WorktreeRunContext, force: bool) {
    let _ = crate::chat::subagents::remove_routine_worktree(&wt.repo_root, &wt.worktree_path, force);
    let _ = crate::chat::subagents::delete_routine_branch(&wt.repo_root, &wt.worktree_branch);
}

fn maybe_extract_routine_suggestions_at(
    root: &Path,
    agent_id: &str,
    routine_id: Option<&str>,
    routine: &Value,
    assistant_text: &str,
) -> usize {
    if !matches!(
        effective_routine_mode(routine),
        "look_around" | "watch_pr" | "safe_background"
    ) {
        return 0;
    }
    let workspace = routine.get("workspaceId").and_then(Value::as_str);
    crate::agent_suggestions::extract_suggestions_from_output_at(
        root,
        agent_id,
        routine_id,
        workspace,
        assistant_text,
    )
}

#[allow(clippy::too_many_arguments)]
fn fail_safe_background_post_run<R, U, D>(
    agent_id: &str,
    routine_id: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    wt: Option<&WorktreeRunContext>,
    err_msg: &str,
    mut record_run: R,
    mut update_meta: U,
    mut dispatch: D,
) -> bool
where
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
    D: FnMut(&str, bool),
{
    if let Some(wt_ctx) = wt {
        cleanup_routine_worktree_ctx(wt_ctx, true);
    }
    let now = now_ms();
    record_run(&RoutineRunRecord {
        run_id: cur_run_id.to_string(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "failed".to_string(),
        started_at_unix_ms: cur_started_at,
        finished_at_unix_ms: Some(now),
        thread_id: Some(cur_thread_id.to_string()),
        summary: Some(err_msg.to_string()),
        changed_files_count: 0,
        retry_attempt: cur_attempt,
        error: Some(err_msg.to_string()),
        worktree_branch: None,
        worktree_path: None,
        commit_sha: None,
        approval_item_id: None,
        node_id: None,
    });
    update_meta("failed", None, Some(err_msg));
    dispatch(err_msg, true);
    true
}

#[allow(clippy::too_many_arguments)]
fn park_routine_for_approval<F, R, U>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    gate_kind: String,
    title: String,
    description: String,
    question: String,
    sensitive_modules: Vec<String>,
    target_paths: Vec<String>,
    diff_stat: String,
    wt: Option<&WorktreeRunContext>,
    gate_meta: Option<crate::agent_items::ApprovalGateDecisionMeta>,
    mut upsert_item: F,
    record_run: R,
    update_meta: U,
) -> bool
where
    F: FnMut(
        crate::agent_items::SensitiveApprovalWorkItemRequest,
        Option<crate::agent_items::ApprovalGateDecisionMeta>,
    ) -> Option<String>,
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
{
    let wt_branch = wt.map(|w| w.worktree_branch.clone());
    let wt_path_str = wt.map(|w| w.worktree_path.to_string_lossy().to_string());
    let changed_count = target_paths.len() as i64;
    let approval_item_id = upsert_item(
        crate::agent_items::SensitiveApprovalWorkItemRequest {
            agent_id: agent_id.to_string(),
            gate_kind,
            title: if title.is_empty() {
                format!("Routine '{name}' requires approval")
            } else {
                title
            },
            description: Some(description),
            question: Some(question),
            linked_thread_id: Some(cur_thread_id.to_string()),
            approval_request_id: None,
            linked_routine_id: Some(routine_id.to_string()),
            sensitive_modules,
            target_paths,
            command_preview: None,
            diff_stat: Some(diff_stat),
            worktree_branch: wt_branch.clone(),
            worktree_path: wt_path_str.clone(),
        },
        gate_meta,
    );
    finalize_waiting_approval_with(
        agent_id,
        routine_id,
        routine,
        trigger_kind,
        cur_run_id,
        cur_thread_id,
        cur_started_at,
        cur_attempt,
        assistant_text,
        changed_count,
        wt_branch.as_deref(),
        wt_path_str.as_deref(),
        approval_item_id.as_deref(),
        record_run,
        update_meta,
    );
    true
}

#[allow(clippy::too_many_arguments)]
fn settle_safe_background_post_run_with<F, R, U, D>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    background_preset: Option<&str>,
    commit_policy: &str,
    wt: Option<WorktreeRunContext>,
    target_dir: &Path,
    pre_run_base_sha: Option<&str>,
    pending_precheck_fp: Option<&str>,
    provider: Option<&str>,
    agent_profile: Option<&crate::persist::AgentProfile>,
    workspace_auto_commit: bool,
    estop_active: bool,
    upsert_item: F,
    mut record_run: R,
    mut update_meta: U,
    mut dispatch: D,
) -> bool
where
    F: FnMut(
        crate::agent_items::SensitiveApprovalWorkItemRequest,
        Option<crate::agent_items::ApprovalGateDecisionMeta>,
    ) -> Option<String>,
    R: FnMut(&RoutineRunRecord),
    U: FnMut(&str, Option<&str>, Option<&str>),
    D: FnMut(&str, bool),
{
    let custom_rules = if crate::persist::stores_initialized() {
        crate::agents::load_agent_autonomy_config(agent_id).sensitive_path_rules
    } else {
        Vec::new()
    };
    let base_sha = wt.as_ref().map(|w| w.base_sha.as_str()).or(pre_run_base_sha);
    let verdict = crate::routines_safety::evaluate_routine_post_run_gate(
        target_dir,
        base_sha,
        &custom_rules,
        commit_policy,
        background_preset,
    );
    match verdict {
        crate::routines_safety::RoutineSafetyVerdict::CleanNoChanges => {
            let is_worktree_run = wt.is_some();
            if let Some(wt_ctx) = wt.as_ref() {
                cleanup_routine_worktree_ctx(wt_ctx, false);
            }
            let effective_text = if is_worktree_run {
                "HEARTBEAT_OK"
            } else {
                assistant_text
            };
            let settled_clean = finalize_routine_turn_outcome_with(
                agent_id,
                routine_id,
                routine,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                true,
                effective_text,
                None,
                pending_precheck_fp,
                &mut record_run,
                archive_quiet_routine_thread,
                &mut dispatch,
            );
            if settled_clean {
                let status = if is_heartbeat_ok(effective_text) {
                    "quiet"
                } else {
                    "succeeded"
                };
                update_meta(status, None, None);
            }
            false
        }
        crate::routines_safety::RoutineSafetyVerdict::BlockedViolation { violations } => {
            let err_msg = format!(
                "Safety guardrail blocked routine changes: {}",
                violations.join("; ")
            );
            fail_safe_background_post_run(
                agent_id,
                routine_id,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                wt.as_ref(),
                &err_msg,
                record_run,
                update_meta,
                dispatch,
            )
        }
        crate::routines_safety::RoutineSafetyVerdict::NeedsApprovalDot {
            reason,
            gate_kind,
            sensitive_modules,
            target_paths,
            diff_stat,
        } => {
            let modules_label = if sensitive_modules.is_empty() {
                "protected scope".to_string()
            } else {
                sensitive_modules.join(", ")
            };
            park_routine_for_approval(
                agent_id,
                routine_id,
                routine,
                name,
                trigger_kind,
                cur_run_id,
                cur_thread_id,
                cur_started_at,
                cur_attempt,
                assistant_text,
                gate_kind,
                format!("Routine '{name}' requires approval ({modules_label})"),
                format!("{reason}\n\nDiff summary:\n{diff_stat}"),
                format!(
                    "Approve quarantined changes from routine '{name}' touching {modules_label}?"
                ),
                sensitive_modules,
                target_paths,
                diff_stat,
                wt.as_ref(),
                None,
                upsert_item,
                record_run,
                update_meta,
            )
        }
        crate::routines_safety::RoutineSafetyVerdict::ApprovedSafeChanges {
            changed_files,
            diff_stat,
        } => {
            let mut commit_sha = None;
            if commit_policy == "local_only_guarded" {
                let explicit_routine_mode = routine
                    .get("permissionMode")
                    .and_then(Value::as_str)
                    .and_then(crate::routines_safety::normalize_routine_autonomy_mode);
                let global_default_mode = crate::subagent_settings::get_subagent_settings()
                    .effective_default_access_mode();
                let ctx = crate::autonomy::AutonomyContext {
                    estop_active,
                    provider,
                    routine_mode: explicit_routine_mode,
                    agent_default_mode: agent_profile.and_then(|a| a.default_mode.as_deref()),
                    global_default_mode: Some(global_default_mode),
                    workspace_routine_auto_commit: workspace_auto_commit,
                    ..Default::default()
                };
                let branch = crate::routines_safety::current_git_branch(target_dir)
                    .or_else(|| wt.as_ref().map(|w| w.worktree_branch.clone()));
                let res = crate::autonomy::resolve_effective_autonomy(
                    &ctx,
                    &crate::autonomy::AutonomyAction::RoutineLocalCommitMerge {
                        branch,
                        commit_policy: commit_policy.to_string(),
                    },
                );
                crate::autonomy::record_autonomy_gate_event(&res, provider);
                match res.outcome {
                    crate::autonomy::AutonomyOutcome::Deny => {
                        return fail_safe_background_post_run(
                            agent_id,
                            routine_id,
                            trigger_kind,
                            cur_run_id,
                            cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            wt.as_ref(),
                            &res.reason,
                            record_run,
                            update_meta,
                            dispatch,
                        );
                    }
                    crate::autonomy::AutonomyOutcome::Ask => {
                        let gate_kind = if wt.is_some() {
                            "worktree_merge_approval".to_string()
                        } else {
                            "commit_approval".to_string()
                        };
                        return park_routine_for_approval(
                            agent_id,
                            routine_id,
                            routine,
                            name,
                            trigger_kind,
                            cur_run_id,
                            cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            assistant_text,
                            gate_kind,
                            format!(
                                "Routine '{name}' requires approval ({})",
                                res.deciding_label
                            ),
                            format!("{}: {}\n\nDiff summary:\n{diff_stat}", res.deciding_label, res.reason),
                            format!(
                                "Approve local commit/merge for routine '{name}'? ({}: {})",
                                res.deciding_label, res.reason
                            ),
                            vec![res.deciding_label.clone()],
                            changed_files,
                            diff_stat,
                            wt.as_ref(),
                            Some(crate::agent_items::ApprovalGateDecisionMeta::from_resolution(&res)),
                            upsert_item,
                            record_run,
                            update_meta,
                        );
                    }
                    crate::autonomy::AutonomyOutcome::Allow => {}
                }

                if let Ok(uncommitted) =
                    crate::routines_safety::collect_repo_uncommitted_files(target_dir)
                {
                    if !uncommitted.is_empty() {
                        let subject = format!(
                            "chore(routine): {}",
                            name.chars().take(72).collect::<String>()
                        );
                        match crate::routines_safety::execute_guarded_local_commit(
                            target_dir,
                            &uncommitted,
                            &subject,
                            &custom_rules,
                        ) {
                            Ok(sha) => commit_sha = Some(sha),
                            Err(err) => {
                                return fail_safe_background_post_run(
                                    agent_id,
                                    routine_id,
                                    trigger_kind,
                                    cur_run_id,
                                    cur_thread_id,
                                    cur_started_at,
                                    cur_attempt,
                                    wt.as_ref(),
                                    &err,
                                    record_run,
                                    update_meta,
                                    dispatch,
                                );
                            }
                        }
                    }
                }
                if commit_sha.is_none() {
                    if let Some(base) = base_sha {
                        let scan_dir = wt
                            .as_ref()
                            .map(|w| w.worktree_path.as_path())
                            .unwrap_or(target_dir);
                        if let Ok(head_sha) = read_git_head_sha(scan_dir) {
                            if head_sha != base {
                                commit_sha = Some(head_sha);
                            }
                        }
                    }
                }
            }

            let now = now_ms();
            let (cleaned, suggestion_count) = extract_clean_routine_summary_and_count(assistant_text);
            let check_outcome = if commit_sha.is_some() {
                "committed_in_worktree"
            } else {
                "staged_for_review"
            };
            let summary_text = if !cleaned.is_empty() {
                let mut base = cleaned.chars().take(1800).collect::<String>();
                if let Some(wt_ctx) = wt.as_ref() {
                    if !base.contains(&wt_ctx.worktree_branch) {
                        base.push_str(&format!(
                            "\n[worktreeBranch: {} | changedFiles: {} | outcome: {}]",
                            wt_ctx.worktree_branch,
                            changed_files.len(),
                            check_outcome
                        ));
                    }
                }
                base
            } else if suggestion_count > 0 {
                let plural = if suggestion_count == 1 { "" } else { "s" };
                format!("{suggestion_count} proposal{plural} ready to review.")
            } else if let Some(wt_ctx) = wt.as_ref() {
                format!(
                    "Routine '{name}' completed with {} safe change(s) on {} ({check_outcome}).\n{}",
                    changed_files.len(),
                    wt_ctx.worktree_branch,
                    diff_stat
                )
            } else {
                format!(
                    "Routine '{name}' committed {} safe change(s) locally.\n{}",
                    changed_files.len(),
                    diff_stat
                )
            };
            record_run(&RoutineRunRecord {
                run_id: cur_run_id.to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "succeeded".to_string(),
                started_at_unix_ms: cur_started_at,
                finished_at_unix_ms: Some(now),
                thread_id: Some(cur_thread_id.to_string()),
                summary: Some(summary_text.clone()),
                changed_files_count: changed_files.len() as i64,
                retry_attempt: cur_attempt,
                error: None,
                worktree_branch: wt.as_ref().map(|w| w.worktree_branch.clone()),
                worktree_path: wt
                    .as_ref()
                    .map(|w| w.worktree_path.to_string_lossy().to_string()),
                commit_sha,
                approval_item_id: None,
                node_id: effective_routine_node_id(routine),
            });
            update_meta("succeeded", None, None);
            if let Some(fp) = pending_precheck_fp {
                persist_routine_precheck_fingerprint(agent_id, routine_id, fp);
            }
            dispatch(&summary_text, false);
            false
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn settle_safe_background_post_run(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    name: &str,
    trigger_kind: &str,
    cur_run_id: &str,
    cur_thread_id: &str,
    cur_started_at: i64,
    cur_attempt: i64,
    assistant_text: &str,
    background_preset: Option<&str>,
    commit_policy: &str,
    wt: Option<WorktreeRunContext>,
    target_dir: &Path,
    pre_run_base_sha: Option<&str>,
    pending_precheck_fp: Option<&str>,
    provider: Option<&str>,
    agent_profile: Option<&crate::persist::AgentProfile>,
) -> bool {
    let resolved_ws_id = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .or_else(|| {
            let repo_dir = wt
                .as_ref()
                .map(|w| w.repo_root.as_path())
                .unwrap_or(target_dir);
            crate::agents::find_matching_workspace_id_for_place(&repo_dir.to_string_lossy())
        });
    let workspace_auto_commit =
        crate::autonomy::is_workspace_routine_auto_commit_enabled(resolved_ws_id.as_deref());
    let estop_active = crate::estop::is_estop_active();
    settle_safe_background_post_run_with(
        agent_id,
        routine_id,
        routine,
        name,
        trigger_kind,
        cur_run_id,
        cur_thread_id,
        cur_started_at,
        cur_attempt,
        assistant_text,
        background_preset,
        commit_policy,
        wt,
        target_dir,
        pre_run_base_sha,
        pending_precheck_fp,
        provider,
        agent_profile,
        workspace_auto_commit,
        estop_active,
        |req, gate_meta| {
            crate::agent_items::upsert_sensitive_approval_work_item_with_gate_meta(
                req,
                false,
                gate_meta.as_ref(),
            )
            .ok()
            .and_then(|v| {
                v.pointer("/item/id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
            })
        },
        |rec| {
            let _ = record_routine_run(rec);
        },
        |status, pending_id, err| {
            update_routine_run_metadata(agent_id, routine_id, status, pending_id, err);
        },
        |summary_text, failed| {
            dispatch_output_actions(
                agent_id,
                routine_id,
                routine,
                Some(cur_thread_id),
                summary_text,
                failed,
                0,
            );
        },
    )
}

#[allow(clippy::too_many_arguments)]
fn spawn_routine_settlement_waiter(
    agent_id: String,
    routine_id: String,
    routine: Value,
    provider: &'static str,
    agent_profile: Option<crate::persist::AgentProfile>,
    trigger_kind: String,
    initial_thread_id: String,
    initial_run_id: String,
    initial_started_at: i64,
    initial_retry_attempt: i64,
    initial_worktree: Option<WorktreeRunContext>,
    initial_base_sha: Option<String>,
    pending_precheck_fp: Option<String>,
) {
    let max_retries = routine
        .get("maxRetries")
        .and_then(Value::as_u64)
        .unwrap_or(0)
        .min(3) as i64;
    let timeout = crate::chat::runtime::spawn::autonomous_outer_wait_timeout(
        crate::agents::load_agent_autonomy_config(&agent_id).max_duration_secs,
        1800,
    );
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let prompt = compile_routine_prompt(&agent_id, &routine);
    let workspace = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let permission_mode = effective_permission_mode(&routine);
    let background_preset = effective_background_preset(&routine).map(str::to_string);
    let commit_policy = effective_commit_policy(&routine).to_string();

    std::thread::spawn(move || {
        let _guard = InFlightRoutineGuard(routine_id.clone());
        let mut cur_thread_id = initial_thread_id;
        let mut cur_run_id = initial_run_id;
        let mut cur_started_at = initial_started_at;
        let mut cur_attempt = initial_retry_attempt;
        let mut cur_worktree = initial_worktree;
        let cur_base_sha = initial_base_sha;

        loop {
            let settlement =
                await_routine_turn_settlement(&cur_thread_id, &cur_run_id, timeout);

            match settlement {
                RoutineTurnSettlement::WaitingApproval { assistant_text } => {
                    let active_item_id = find_active_approval_item_id_for_routine(
                        &agent_id,
                        &routine_id,
                        &cur_thread_id,
                    );
                    let wt_branch = cur_worktree.as_ref().map(|w| w.worktree_branch.clone());
                    let wt_path = cur_worktree
                        .as_ref()
                        .map(|w| w.worktree_path.to_string_lossy().to_string());
                    finalize_waiting_approval_with(
                        &agent_id,
                        &routine_id,
                        &routine,
                        &trigger_kind,
                        &cur_run_id,
                        &cur_thread_id,
                        cur_started_at,
                        cur_attempt,
                        &assistant_text,
                        0,
                        wt_branch.as_deref(),
                        wt_path.as_deref(),
                        active_item_id.as_deref(),
                        |rec| {
                            let _ = record_routine_run(rec);
                        },
                        |status, pending_id, err| {
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                status,
                                pending_id,
                                err,
                            );
                        },
                    );
                    break;
                }
                RoutineTurnSettlement::Succeeded { assistant_text } => {
                    if let Some(wt) = cur_worktree.take() {
                        let target_dir = wt.worktree_path.clone();
                        let halt = settle_safe_background_post_run(
                            &agent_id,
                            &routine_id,
                            &routine,
                            &name,
                            &trigger_kind,
                            &cur_run_id,
                            &cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            &assistant_text,
                            background_preset.as_deref(),
                            &commit_policy,
                            Some(wt),
                            &target_dir,
                            cur_base_sha.as_deref(),
                            pending_precheck_fp.as_deref(),
                            Some(provider),
                            agent_profile.as_ref(),
                        );
                        if halt {
                            break;
                        }
                    } else if effective_routine_mode(&routine) == "safe_background"
                        && commit_policy == "local_only_guarded"
                    {
                        let cwd = resolve_routine_cwd_for_agent(
                            Some(&agent_id),
                            workspace.as_deref(),
                        );
                        if let Some(repo_root) = cwd
                            .as_deref()
                            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
                        {
                            let halt = settle_safe_background_post_run(
                                &agent_id,
                                &routine_id,
                                &routine,
                                &name,
                                &trigger_kind,
                                &cur_run_id,
                                &cur_thread_id,
                                cur_started_at,
                                cur_attempt,
                                &assistant_text,
                                background_preset.as_deref(),
                                &commit_policy,
                                None,
                                &repo_root,
                                cur_base_sha.as_deref(),
                                pending_precheck_fp.as_deref(),
                                Some(provider),
                                agent_profile.as_ref(),
                            );
                            if halt {
                                break;
                            }
                        } else {
                            let err_msg = "Safe background commit routine requires a valid Git workspace.".to_string();
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                "failed",
                                None,
                                Some(&err_msg),
                            );
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                &err_msg,
                                true,
                                0,
                            );
                            break;
                        }
                    } else {
                        let settled_clean = finalize_routine_turn_outcome_with(
                            &agent_id,
                            &routine_id,
                            &routine,
                            &trigger_kind,
                            &cur_run_id,
                            &cur_thread_id,
                            cur_started_at,
                            cur_attempt,
                            true,
                            &assistant_text,
                            None,
                            pending_precheck_fp.as_deref(),
                            |rec| {
                                let _ = record_routine_run(rec);
                            },
                            archive_quiet_routine_thread,
                            |summary_text, failed| {
                                dispatch_output_actions(
                                    &agent_id,
                                    &routine_id,
                                    &routine,
                                    Some(&cur_thread_id),
                                    summary_text,
                                    failed,
                                    0,
                                );
                            },
                        );
                        if settled_clean {
                            let status = if is_heartbeat_ok(&assistant_text) {
                                "quiet"
                            } else {
                                "succeeded"
                            };
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                status,
                                None,
                                None,
                            );
                        }
                    }

                    let _ = maybe_extract_routine_suggestions_at(
                        &crate::agent_mind::agents_root(),
                        &agent_id,
                        Some(&routine_id),
                        &routine,
                        &assistant_text,
                    );
                    let disabled_one_shot = {
                        let mut list = routines().lock().unwrap();
                        apply_oneshot_disable_in_list(&mut list, &agent_id, &routine_id)
                    };
                    if disabled_one_shot {
                        persist();
                    }
                    break;
                }
                RoutineTurnSettlement::Failed {
                    timed_out: _,
                    assistant_text,
                    error,
                } => {
                    if let Some(wt) = cur_worktree.take() {
                        cleanup_routine_worktree_ctx(&wt, false);
                    }
                    let _ = finalize_routine_turn_outcome_with(
                        &agent_id,
                        &routine_id,
                        &routine,
                        &trigger_kind,
                        &cur_run_id,
                        &cur_thread_id,
                        cur_started_at,
                        cur_attempt,
                        false,
                        &assistant_text,
                        Some(&error),
                        None,
                        |rec| {
                            let _ = record_routine_run(rec);
                        },
                        archive_quiet_routine_thread,
                        |summary_text, failed| {
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                summary_text,
                                failed,
                                0,
                            );
                        },
                    );

                    let quota_held = is_quota_or_rate_limit_error(&error)
                        || is_quota_or_rate_limit_error(&assistant_text);
                    if quota_held || cur_attempt >= max_retries {
                        let err_summary = if !error.trim().is_empty() {
                            error
                        } else {
                            let t = assistant_text.trim();
                            if !t.is_empty() {
                                t.chars().take(1000).collect()
                            } else {
                                format!("Routine '{name}' failed ({trigger_kind}).")
                            }
                        };
                        dispatch_output_actions(
                            &agent_id,
                            &routine_id,
                            &routine,
                            Some(&cur_thread_id),
                            &err_summary,
                            true,
                            0,
                        );
                        break;
                    }

                    let next_attempt = cur_attempt + 1;
                    let delay_secs = retry_backoff_secs(next_attempt as u32);
                    if delay_secs > 0 {
                        std::thread::sleep(Duration::from_secs(delay_secs));
                    }

                    let retry_now = now_ms();
                    match launch_routine_chat_turn(
                        &agent_id,
                        &routine_id,
                        &routine,
                        provider,
                        &name,
                        &prompt,
                        workspace.as_deref(),
                        &permission_mode,
                        agent_profile.as_ref(),
                        None,
                    ) {
                        Ok((next_tid, next_rid)) => {
                            cur_thread_id = next_tid;
                            cur_run_id = next_rid;
                            cur_started_at = retry_now;
                            cur_attempt = next_attempt;

                            let _ = record_routine_run(&RoutineRunRecord {
                                run_id: cur_run_id.clone(),
                                routine_id: routine_id.clone(),
                                agent_id: agent_id.clone(),
                                trigger_kind: trigger_kind.clone(),
                                status: "running".to_string(),
                                started_at_unix_ms: cur_started_at,
                                finished_at_unix_ms: None,
                                thread_id: Some(cur_thread_id.clone()),
                                summary: Some(format!(
                                    "Routine '{name}' retrying (attempt {next_attempt}) on {trigger_kind}."
                                )),
                                changed_files_count: 0,
                                retry_attempt: cur_attempt,
                                error: None,
                                worktree_branch: None,
                                worktree_path: None,
                                commit_sha: None,
                                approval_item_id: None,
                                node_id: None,
                            });
                            {
                                let mut list = routines().lock().unwrap();
                                if let Some(record) = list
                                    .iter_mut()
                                    .find(|record| is_routine(record, &agent_id, &routine_id))
                                {
                                    record["lastRunAtUnixMs"] = json!(retry_now);
                                    record["lastRunThreadId"] = json!(cur_thread_id);
                                    record["lastRunStatus"] = json!("running");
                                    record["lastError"] = Value::Null;
                                }
                            }
                            persist();
                        }
                        Err(err) => {
                            let _ = record_routine_run(&RoutineRunRecord {
                                run_id: Uuid::new_v4().to_string(),
                                routine_id: routine_id.clone(),
                                agent_id: agent_id.clone(),
                                trigger_kind: trigger_kind.clone(),
                                status: "failed".to_string(),
                                started_at_unix_ms: retry_now,
                                finished_at_unix_ms: Some(retry_now),
                                thread_id: Some(cur_thread_id.clone()),
                                summary: Some(err.message.clone()),
                                changed_files_count: 0,
                                retry_attempt: next_attempt,
                                error: Some(err.message.clone()),
                                worktree_branch: None,
                                worktree_path: None,
                                commit_sha: None,
                                approval_item_id: None,
                                node_id: None,
                            });
                            update_routine_run_metadata(
                                &agent_id,
                                &routine_id,
                                "failed",
                                None,
                                Some(&err.message),
                            );
                            dispatch_output_actions(
                                &agent_id,
                                &routine_id,
                                &routine,
                                Some(&cur_thread_id),
                                &err.message,
                                true,
                                0,
                            );
                            break;
                        }
                    }
                }
            }
        }
    });
}

fn pause_routine_for_budget_or_breaker(
    agent_id: &str,
    routine_id: &str,
    reason_text: &str,
    is_breaker: bool,
) {
    let paused_reason = if is_breaker {
        "circuit_breaker"
    } else {
        "budget_exceeded"
    };
    let updated = {
        let mut list = routines().lock().unwrap();
        if let Some(item) = list
            .iter_mut()
            .find(|item| is_routine(item, agent_id, routine_id))
        {
            item["enabled"] = json!(false);
            item["nextRunAtUnixMs"] = Value::Null;
            item["pausedReason"] = json!(paused_reason);
            item["lastRunStatus"] = json!("paused");
            item["lastError"] = json!(reason_text);
            true
        } else {
            false
        }
    };
    if updated {
        persist();
    }
}

fn resolve_budget_trip_reason(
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

fn budget_trip_error_code(reason: &crate::remote::budgets::BudgetTripReason) -> &'static str {
    if matches!(
        reason,
        crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
    ) {
        "routine_circuit_breaker_tripped"
    } else {
        "routine_budget_exceeded"
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn try_budget_gate_and_remote_dispatch_with<F, R, N>(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    retry_attempt: i64,
    budget_store: &crate::remote::budgets::BudgetGuardStore,
    rpc_caller: F,
    mut record_run: R,
    mut emit_needs_you: N,
) -> Option<RoutineResult<(String, String)>>
where
    F: FnOnce(&str, &str, Value) -> Result<Value, String>,
    R: FnMut(&RoutineRunRecord),
    N: FnMut(&str, &str, Option<&str>, &crate::remote::budgets::BudgetTripReason) -> Option<String>,
{
    let node_id = effective_routine_node_id(routine);
    let budget_policy = effective_unattended_budget_policy(routine, node_id.as_deref());
    let scope_key = format!("routine:{routine_id}");

    if let Some(ref policy) = budget_policy {
        let outcome = budget_store.check_before_run(&scope_key, node_id.as_deref(), policy);
        if !outcome.allowed {
            let reason = resolve_budget_trip_reason(&outcome, policy);
            let reason_text = reason.to_string();
            let is_breaker = matches!(
                reason,
                crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
            );
            pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
            let _ = emit_needs_you(agent_id, &scope_key, node_id.as_deref(), &reason);
            let now = now_ms();
            record_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "paused".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some(reason_text.clone()),
                changed_files_count: 0,
                retry_attempt,
                error: Some(reason_text.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: node_id.clone(),
            });
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                in_flight.remove(routine_id);
            }
            return Some(Err(RoutineCommandError::new(
                budget_trip_error_code(&reason),
                &reason_text,
            )));
        }
    }

    let nid = node_id?;
    let policy = budget_policy.unwrap_or_default();
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let launch_now = now_ms();
    let started_timer = Instant::now();

    let res = match dispatch_routine_to_remote_node_with(&nid, routine_id, routine, rpc_caller) {
        Ok(remote_val) => {
            let remote_thread_id = remote_val
                .get("threadId")
                .or_else(|| remote_val.get("thread_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let remote_run_id = remote_val
                .get("runId")
                .or_else(|| remote_val.get("run_id"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| Uuid::new_v4().to_string());
            let remote_error = remote_val
                .get("error")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            let remote_status = remote_val
                .get("status")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    if remote_error.is_some() {
                        "failed".to_string()
                    } else if remote_val.get("skipped").and_then(Value::as_bool) == Some(true)
                        || remote_val.get("started").and_then(Value::as_bool) == Some(false)
                    {
                        "skipped".to_string()
                    } else {
                        "running".to_string()
                    }
                });
            let tokens_used = remote_val
                .get("tokensUsed")
                .or_else(|| remote_val.get("tokens"))
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let wall_secs = remote_val
                .get("wallTimeSecs")
                .or_else(|| remote_val.get("wallSecs"))
                .and_then(Value::as_u64)
                .unwrap_or_else(|| started_timer.elapsed().as_secs());
            let summary = remote_val
                .get("summary")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| {
                    format!(
                        "Routine '{name}' dispatched to remote node '{nid}' ({remote_status})."
                    )
                });
            let finished_at = if matches!(remote_status.as_str(), "running" | "waiting_approval") {
                None
            } else {
                Some(now_ms())
            };

            let post = budget_store.record_run_outcome(
                &scope_key,
                Some(&nid),
                tokens_used,
                wall_secs,
                remote_error.as_deref(),
                &policy,
            );
            record_run(&RoutineRunRecord {
                run_id: remote_run_id.clone(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: remote_status.clone(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: finished_at,
                thread_id: remote_thread_id.clone(),
                summary: Some(summary),
                changed_files_count: 0,
                retry_attempt,
                error: remote_error.clone(),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: Some(nid.clone()),
            });

            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(launch_now);
                    record["lastRunThreadId"] = json!(remote_thread_id);
                    record["lastRunStatus"] = json!(remote_status);
                    record["lastError"] = json!(remote_error);
                    if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                        let next = next_run_after(&record["cadence"], launch_now);
                        record["nextRunAtUnixMs"] = json!(next);
                    }
                }
            }
            persist();

            if !post.allowed {
                let reason = resolve_budget_trip_reason(&post, &policy);
                let reason_text = reason.to_string();
                let is_breaker = matches!(
                    reason,
                    crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
                );
                pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
                let _ = emit_needs_you(agent_id, &scope_key, Some(&nid), &reason);
            }

            Ok((remote_thread_id.unwrap_or_default(), remote_run_id))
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
            let finish_now = now_ms();
            record_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: Some(finish_now),
                thread_id: None,
                summary: Some(format!(
                    "Routine '{name}' failed remote dispatch to '{nid}': {err_msg}"
                )),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err_msg.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: Some(nid.clone()),
            });
            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(launch_now);
                    record["lastRunStatus"] = json!("failed");
                    record["lastError"] = json!(err_msg);
                }
            }
            persist();
            if !post.allowed {
                let reason = resolve_budget_trip_reason(&post, &policy);
                let reason_text = reason.to_string();
                let is_breaker = matches!(
                    reason,
                    crate::remote::budgets::BudgetTripReason::CircuitBreakerTripped { .. }
                );
                pause_routine_for_budget_or_breaker(agent_id, routine_id, &reason_text, is_breaker);
                let _ = emit_needs_you(agent_id, &scope_key, Some(&nid), &reason);
                Err(RoutineCommandError::new(
                    budget_trip_error_code(&reason),
                    &reason_text,
                ))
            } else {
                Err(RoutineCommandError::new(
                    "routine_remote_dispatch_failed",
                    &err_msg,
                ))
            }
        }
    };

    if let Ok(mut in_flight) = in_flight_routines().lock() {
        in_flight.remove(routine_id);
    }
    Some(res)
}

fn execute_routine_record(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
) -> RoutineResult<(String, String)> {
    execute_routine_record_with_meta(agent_id, routine_id, routine, "schedule", 0)
}

fn execute_routine_record_with_meta(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    trigger_kind: &str,
    retry_attempt: i64,
) -> RoutineResult<(String, String)> {
    ensure_not_estopped_with(crate::estop::is_estop_active())?;
    check_routine_automations_enabled()?;
    check_routine_node_automations_allowed(effective_routine_node_id(routine).as_deref())?;
    let mode = effective_routine_mode(routine);
    let base_prompt = routine
        .get("prompt")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    if mode != "script_only" && base_prompt.is_empty() {
        return Err(invalid("Routine prompt is required."));
    }
    let name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine")
        .to_string();
    let workspace = routine
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::to_string);
    let permission_mode = effective_permission_mode(routine);
    let now = now_ms();

    if is_routine_expired(routine, now) {
        let run_id = Uuid::new_v4().to_string();
        {
            let mut list = routines().lock().unwrap();
            if let Some(record) = list
                .iter_mut()
                .find(|record| is_routine(record, agent_id, routine_id))
            {
                record["enabled"] = json!(false);
                record["lastError"] = Value::Null;
            }
        }
        persist();
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: run_id.clone(),
            routine_id: routine_id.to_string(),
            agent_id: agent_id.to_string(),
            trigger_kind: trigger_kind.to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some("Routine deadline expired".to_string()),
            changed_files_count: 0,
            retry_attempt,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: effective_routine_node_id(routine),
        });
        if let Ok(mut in_flight) = in_flight_routines().lock() {
            in_flight.remove(routine_id);
        }
        return Ok((String::new(), run_id));
    }

    if let Some(remote_or_paused) = try_budget_gate_and_remote_dispatch_with(
        agent_id,
        routine_id,
        routine,
        trigger_kind,
        retry_attempt,
        crate::remote::budgets::shared_budget_store(),
        call_remote_node_rpc,
        |rec| {
            let _ = record_routine_run(rec);
        },
        |aid, scope_label, nid, reason| {
            crate::remote::budgets::emit_budget_or_breaker_needs_you(aid, scope_label, nid, reason)
        },
    ) {
        return remote_or_paused;
    }

    let script_escalation_context = if mode == "script_only" {
        let script_cmd = validate_script_command(routine.get("scriptCommand"))?
            .ok_or_else(|| invalid("script_only routine requires scriptCommand."))?;
        let escalate_on_exit = validate_escalate_on_exit_code(routine.get("escalateOnExitCode"))?;
        let escalate_pattern = validate_escalate_pattern(routine.get("escalatePattern"))?;
        let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref());
        let (exit_code, stdout, stderr) = run_script_only_command(
            &script_cmd,
            cwd.as_deref(),
            Duration::from_secs(SCRIPT_ONLY_TIMEOUT_SECS),
        )
        .map_err(|msg| RoutineCommandError::new("routine_script_failed", &msg))?;
        match should_escalate_script_result(
            exit_code,
            &stdout,
            &stderr,
            escalate_on_exit,
            escalate_pattern.as_deref(),
        ) {
            None => {
                let run_id = Uuid::new_v4().to_string();
                let finish_now = now_ms();
                let stdout_preview = stdout.trim();
                let summary_msg = if stdout_preview.is_empty() {
                    format!("Script completed with exit code {exit_code} (0 tokens used).")
                } else {
                    let clipped: String = stdout_preview.chars().take(600).collect();
                    format!(
                        "Script completed with exit code {exit_code} (0 tokens used): {clipped}"
                    )
                };
                let _ = record_routine_run(&RoutineRunRecord {
                    run_id: run_id.clone(),
                    routine_id: routine_id.to_string(),
                    agent_id: agent_id.to_string(),
                    trigger_kind: trigger_kind.to_string(),
                    status: "succeeded".to_string(),
                    started_at_unix_ms: now,
                    finished_at_unix_ms: Some(finish_now),
                    thread_id: None,
                    summary: Some(summary_msg.clone()),
                    changed_files_count: 0,
                    retry_attempt,
                    error: None,
                    worktree_branch: None,
                    worktree_path: None,
                    commit_sha: None,
                    approval_item_id: None,
                    node_id: None,
                });
                {
                    let mut list = routines().lock().unwrap();
                    if let Some(record) = list
                        .iter_mut()
                        .find(|record| is_routine(record, agent_id, routine_id))
                    {
                        record["lastRunAtUnixMs"] = json!(now);
                        record["lastRunStatus"] = json!("succeeded");
                        record["lastError"] = Value::Null;
                        record["quotaHoldUntilMs"] = Value::Null;
                        if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                            let next = next_run_after(&record["cadence"], now);
                            record["nextRunAtUnixMs"] = json!(next);
                        }
                    }
                    let _ = apply_oneshot_disable_in_list(&mut list, agent_id, routine_id);
                }
                persist();
                if let Ok(mut in_flight) = in_flight_routines().lock() {
                    in_flight.remove(routine_id);
                }
                let has_actions = routine
                    .get("outputActions")
                    .and_then(Value::as_array)
                    .is_some_and(|a| !a.is_empty());
                if has_actions {
                    dispatch_output_actions(
                        agent_id,
                        routine_id,
                        routine,
                        None,
                        &summary_msg,
                        false,
                        0,
                    );
                }
                return Ok((String::new(), run_id));
            }
            Some(reason) => {
                let out_clip: String = stdout.trim().chars().take(1500).collect();
                let err_clip: String = stderr.trim().chars().take(1500).collect();
                Some(format!(
                    "[script_only escalation: {reason}]\nCommand: `{script_cmd}`\nExit code: {exit_code}\nStdout:\n{out_clip}\nStderr:\n{err_clip}"
                ))
            }
        }
    } else {
        None
    };

    let pending_precheck_fp = match evaluate_routine_precheck(routine, agent_id, workspace.as_deref())? {
        Ok(maybe_fp) => maybe_fp,
        Err((_code, summary_msg)) => {
            let run_id = Uuid::new_v4().to_string();
            let finish_now = now_ms();
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: run_id.clone(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "skipped".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(finish_now),
                thread_id: None,
                summary: Some(summary_msg),
                changed_files_count: 0,
                retry_attempt,
                error: None,
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            {
                let mut list = routines().lock().unwrap();
                if let Some(record) = list
                    .iter_mut()
                    .find(|record| is_routine(record, agent_id, routine_id))
                {
                    record["lastRunAtUnixMs"] = json!(now);
                    record["lastError"] = Value::Null;
                    if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                        let next = next_run_after(&record["cadence"], now);
                        record["nextRunAtUnixMs"] = json!(next);
                    }
                }
            }
            persist();
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                in_flight.remove(routine_id);
            }
            return Ok((String::new(), run_id));
        }
    };

    let compiled_base = compile_routine_prompt(agent_id, routine);
    let prompt = match script_escalation_context {
        Some(esc) if compiled_base.trim().is_empty() => esc,
        Some(esc) => format!("{esc}\n\n{compiled_base}"),
        None => compiled_base,
    };
    let agent_profile = {
        let roster = agents().lock().unwrap();
        roster.iter().find(|agent| agent.id == agent_id).cloned()
    }
    .ok_or_else(agent_not_found)?;
    let provider = match chat_provider_for_engine(&agent_profile.engine) {
        Some(p) => p,
        None => {
            let err = RoutineCommandError::new(
                "routine_runtime_unavailable",
                "Routine runs are unavailable in this Kite Code build.",
            );
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some(format!("Routine '{name}' skipped: provider runtime unavailable.")),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err.message.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            return Err(err);
        }
    };

    let worktree_ctx = if effective_routine_mode(routine) == "safe_background"
        && effective_isolation_mode(routine) == "worktree"
    {
        let cwd = resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref());
        let Some(repo_root) = cwd
            .as_deref()
            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
        else {
            let err = RoutineCommandError::new(
                "routine_worktree_failed",
                "Safe background routine requires a valid Git workspace for worktree isolation.",
            );
            update_routine_run_metadata(agent_id, routine_id, "failed", None, Some(&err.message));
            return Err(err);
        };
        let base_sha = match read_git_head_sha(&repo_root) {
            Ok(sha) => sha,
            Err(msg) => {
                let err = RoutineCommandError::new("routine_worktree_failed", &msg);
                update_routine_run_metadata(
                    agent_id,
                    routine_id,
                    "failed",
                    None,
                    Some(&err.message),
                );
                return Err(err);
            }
        };
        let slug = format!(
            "{}-{}",
            sanitize_routine_worktree_slug(&name),
            &Uuid::new_v4().simple().to_string()[..8]
        );
        let branch_name = format!("auto/routine-{slug}");
        let wt_path = match crate::chat::subagents::provision_routine_worktree(
            &repo_root,
            &branch_name,
            &slug,
        ) {
            Ok(p) => p,
            Err(msg) => {
                let err = RoutineCommandError::new("routine_worktree_failed", &msg);
                update_routine_run_metadata(
                    agent_id,
                    routine_id,
                    "failed",
                    None,
                    Some(&err.message),
                );
                return Err(err);
            }
        };
        Some(WorktreeRunContext {
            repo_root,
            worktree_path: wt_path,
            worktree_branch: branch_name,
            base_sha,
        })
    } else {
        None
    };

    let pre_run_base_sha = if let Some(wt) = worktree_ctx.as_ref() {
        Some(wt.base_sha.clone())
    } else if effective_routine_mode(routine) == "safe_background"
        && effective_commit_policy(routine) == "local_only_guarded"
    {
        resolve_routine_cwd_for_agent(Some(agent_id), workspace.as_deref())
            .as_deref()
            .and_then(crate::chat::subagents::resolve_canonical_git_repo_root)
            .and_then(|repo_root| read_git_head_sha(&repo_root).ok())
    } else {
        None
    };

    let launch_now = now_ms();
    let (thread_id, run_id) = match launch_routine_chat_turn(
        agent_id,
        routine_id,
        routine,
        provider,
        &name,
        &prompt,
        workspace.as_deref(),
        &permission_mode,
        Some(&agent_profile),
        worktree_ctx.as_ref().map(|w| w.worktree_path.as_path()),
    ) {
        Ok(pair) => pair,
        Err(err) => {
            if let Some(wt) = worktree_ctx.as_ref() {
                cleanup_routine_worktree_ctx(wt, true);
            }
            let _ = record_routine_run(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.to_string(),
                agent_id: agent_id.to_string(),
                trigger_kind: trigger_kind.to_string(),
                status: "failed".to_string(),
                started_at_unix_ms: launch_now,
                finished_at_unix_ms: Some(launch_now),
                thread_id: None,
                summary: Some(format!("Routine '{name}' could not start chat turn.")),
                changed_files_count: 0,
                retry_attempt,
                error: Some(err.message.clone()),
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            update_routine_run_metadata(agent_id, routine_id, "failed", None, Some(&err.message));
            return Err(err);
        }
    };

    if let Ok(mut in_flight) = in_flight_routines().lock() {
        in_flight.insert(routine_id.to_string());
    }

    let wt_branch_str = worktree_ctx.as_ref().map(|w| w.worktree_branch.clone());
    let wt_path_str = worktree_ctx
        .as_ref()
        .map(|w| w.worktree_path.to_string_lossy().to_string());

    let _ = record_routine_run(&RoutineRunRecord {
        run_id: run_id.clone(),
        routine_id: routine_id.to_string(),
        agent_id: agent_id.to_string(),
        trigger_kind: trigger_kind.to_string(),
        status: "running".to_string(),
        started_at_unix_ms: launch_now,
        finished_at_unix_ms: None,
        thread_id: Some(thread_id.clone()),
        summary: Some(format!("Routine '{name}' running ({trigger_kind}).")),
        changed_files_count: 0,
        retry_attempt,
        error: None,
        worktree_branch: wt_branch_str,
        worktree_path: wt_path_str,
        commit_sha: None,
        approval_item_id: None,
        node_id: None,
    });

    {
        let mut list = routines().lock().unwrap();
        if let Some(record) = list
            .iter_mut()
            .find(|record| is_routine(record, agent_id, routine_id))
        {
            record["lastRunAtUnixMs"] = json!(launch_now);
            record["lastRunThreadId"] = json!(thread_id);
            record["lastRunStatus"] = json!("running");
            record["pendingApprovalItemId"] = Value::Null;
            record["lastError"] = Value::Null;
            if record.get("enabled").and_then(Value::as_bool) == Some(true) {
                let next = next_run_after(&record["cadence"], launch_now);
                record["nextRunAtUnixMs"] = json!(next);
            }
        }
    }
    persist();

    spawn_routine_settlement_waiter(
        agent_id.to_string(),
        routine_id.to_string(),
        routine.clone(),
        provider,
        Some(agent_profile),
        trigger_kind.to_string(),
        thread_id.clone(),
        run_id.clone(),
        launch_now,
        retry_attempt,
        worktree_ctx,
        pre_run_base_sha,
        pending_precheck_fp,
    );

    Ok((thread_id, run_id))
}

fn ensure_routine_runs_columns(conn: &rusqlite::Connection) -> Result<(), String> {
    let mut existing = HashSet::new();
    let mut stmt = conn
        .prepare("PRAGMA table_info(routine_runs)")
        .map_err(|e| format!("Failed to inspect routine_runs schema: {e}"))?;
    let cols = stmt
        .query_map([], |row| row.get::<_, String>(1))
        .map_err(|e| format!("Failed to read routine_runs columns: {e}"))?;
    for col in cols.flatten() {
        existing.insert(col);
    }
    for col in [
        "worktree_branch",
        "worktree_path",
        "commit_sha",
        "approval_item_id",
        "node_id",
    ] {
        if !existing.contains(col) {
            conn.execute(
                &format!("ALTER TABLE routine_runs ADD COLUMN {col} TEXT"),
                [],
            )
            .map_err(|e| format!("Failed to add routine_runs.{col}: {e}"))?;
        }
    }
    Ok(())
}

pub fn record_routine_run_in_conn(
    conn: &rusqlite::Connection,
    run: &RoutineRunRecord,
) -> Result<(), String> {
    ensure_routine_runs_columns(conn)?;
    conn.execute(
        "INSERT OR REPLACE INTO routine_runs (
            run_id, routine_id, agent_id, trigger_kind, status,
            started_at_unix_ms, finished_at_unix_ms, thread_id,
            summary, changed_files_count, retry_attempt, error,
            worktree_branch, worktree_path, commit_sha, approval_item_id, node_id
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)",
        rusqlite::params![
            run.run_id,
            run.routine_id,
            run.agent_id,
            run.trigger_kind,
            run.status,
            run.started_at_unix_ms,
            run.finished_at_unix_ms,
            run.thread_id,
            run.summary,
            run.changed_files_count,
            run.retry_attempt,
            run.error,
            run.worktree_branch,
            run.worktree_path,
            run.commit_sha,
            run.approval_item_id,
            run.node_id,
        ],
    )
    .map(|_| ())
    .map_err(|e| format!("Failed to persist routine_runs record: {e}"))
}

pub fn record_routine_run(run: &RoutineRunRecord) -> Result<(), String> {
    let conn = db_connection().lock().map_err(|_| "DB lock poisoned".to_string())?;
    record_routine_run_in_conn(&conn, run)
}

pub fn list_routine_runs_in_conn(
    conn: &rusqlite::Connection,
    routine_id: Option<&str>,
    agent_id: Option<&str>,
    limit: usize,
) -> Result<Vec<RoutineRunRecord>, String> {
    ensure_routine_runs_columns(conn)?;
    let capped = limit.clamp(1, 200) as i64;
    let (sql, p1, p2): (&str, Option<String>, Option<String>) = match (routine_id, agent_id) {
        (Some(rid), Some(aid)) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE routine_id = ?1 AND agent_id = ?2 ORDER BY started_at_unix_ms DESC LIMIT ?3",
            Some(rid.to_string()),
            Some(aid.to_string()),
        ),
        (Some(rid), None) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE routine_id = ?1 ORDER BY started_at_unix_ms DESC LIMIT ?2",
            Some(rid.to_string()),
            None,
        ),
        (None, Some(aid)) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs WHERE agent_id = ?1 ORDER BY started_at_unix_ms DESC LIMIT ?2",
            None,
            Some(aid.to_string()),
        ),
        (None, None) => (
            "SELECT run_id, routine_id, agent_id, trigger_kind, status, started_at_unix_ms, finished_at_unix_ms, thread_id, summary, changed_files_count, retry_attempt, error, worktree_branch, worktree_path, commit_sha, approval_item_id, node_id FROM routine_runs ORDER BY started_at_unix_ms DESC LIMIT ?1",
            None,
            None,
        ),
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mapper = |row: &rusqlite::Row<'_>| -> rusqlite::Result<RoutineRunRecord> {
        Ok(RoutineRunRecord {
            run_id: row.get(0)?,
            routine_id: row.get(1)?,
            agent_id: row.get(2)?,
            trigger_kind: row.get(3)?,
            status: row.get(4)?,
            started_at_unix_ms: row.get(5)?,
            finished_at_unix_ms: row.get(6)?,
            thread_id: row.get(7)?,
            summary: row.get(8)?,
            changed_files_count: row.get(9)?,
            retry_attempt: row.get(10)?,
            error: row.get(11)?,
            worktree_branch: row.get(12)?,
            worktree_path: row.get(13)?,
            commit_sha: row.get(14)?,
            approval_item_id: row.get(15)?,
            node_id: row.get(16)?,
        })
    };
    let rows = match (p1, p2) {
        (Some(a), Some(b)) => stmt.query_map(rusqlite::params![a, b, capped], mapper),
        (Some(a), None) => stmt.query_map(rusqlite::params![a, capped], mapper),
        (None, Some(b)) => stmt.query_map(rusqlite::params![b, capped], mapper),
        (None, None) => stmt.query_map(rusqlite::params![capped], mapper),
    }
    .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for item in rows {
        if let Ok(rec) = item {
            out.push(rec);
        }
    }
    Ok(out)
}

#[tauri::command]
pub fn list_routine_runs(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request);
    let routine_id = req.and_then(|r| r.get("routineId")).and_then(Value::as_str);
    let agent_id = req.and_then(|r| r.get("agentId")).and_then(Value::as_str);
    let limit = req
        .and_then(|r| r.get("limit"))
        .and_then(Value::as_u64)
        .unwrap_or(50) as usize;
    let conn = db_connection()
        .lock()
        .map_err(|_| invalid("Database lock unavailable."))?;
    let runs = list_routine_runs_in_conn(&conn, routine_id, agent_id, limit).map_err(|e| invalid(&e))?;
    Ok(json!({ "runs": runs }))
}

pub fn dispatch_output_actions(
    agent_id: &str,
    routine_id: &str,
    routine: &Value,
    thread_id: Option<&str>,
    summary: &str,
    failed: bool,
    chain_depth: u8,
) {
    let actions: Vec<String> = routine
        .get("outputActions")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(Value::as_str)
                .map(ToString::to_string)
                .collect()
        })
        .unwrap_or_default();
    let routine_name = routine
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Routine");

    for action in &actions {
        match action.as_str() {
            "notify_desktop" => {
                let agent_name = agents()
                    .lock()
                    .ok()
                    .and_then(|list| list.iter().find(|a| a.id == agent_id).map(|a| a.name.clone()))
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| routine_name.to_string());
                let clean_thread_id = thread_id.map(str::trim).filter(|s| !s.is_empty());
                let target_id = clean_thread_id.unwrap_or(routine_id);
                let title = if failed {
                    format!("Routine failed: {routine_name}")
                } else {
                    format!("Routine: {routine_name}")
                };
                let clean_body = sanitize_routine_notification_summary(summary, routine_name, 160);
                let dedup_key = format!("routine_{routine_id}_{target_id}");
                let event_kind = if failed {
                    "routineFailed"
                } else {
                    "routineDigest"
                };
                let requested_tier = if failed {
                    crate::notifications::NotificationTier::Now
                } else {
                    crate::notifications::NotificationTier::Digest
                };
                let _ = crate::notifications::upsert_agent_proactive_notification_with_tier(
                    &dedup_key,
                    agent_id,
                    &agent_name,
                    event_kind,
                    &title,
                    &clean_body,
                    false,
                    requested_tier,
                );
            }
            "announce_via_argos" => {
                if let Some(app) = crate::get_app_handle() {
                    let agent_name = agents()
                        .lock()
                        .ok()
                        .and_then(|list| list.iter().find(|a| a.id == agent_id).map(|a| a.name.clone()))
                        .filter(|s| !s.trim().is_empty())
                        .unwrap_or_else(|| routine_name.to_string());
                    let clean_summary =
                        sanitize_routine_notification_summary(summary, routine_name, 240);
                    let status = if failed { "failed" } else { "succeeded" };
                    let message = if failed {
                        format!("Routine '{routine_name}' failed: {clean_summary}")
                    } else {
                        format!("Routine '{routine_name}': {clean_summary}")
                    };
                    let already_persisted =
                        thread_id.is_some() || actions.iter().any(|a| a == "notify_desktop");
                    let _ = app.emit(
                        "kite:agent-announce",
                        json!({
                            "source": "routine",
                            "agentId": agent_id,
                            "agentName": agent_name,
                            "routineId": routine_id,
                            "routineName": routine_name,
                            "threadId": thread_id,
                            "status": status,
                            "message": message,
                            "summary": clean_summary,
                            "failed": failed,
                            "alreadyPersisted": already_persisted,
                        }),
                    );
                }
            }
            "create_kite_task_on_findings" => {
                if failed || !summary.trim().is_empty() {
                    let _ = crate::tickets::ticket_call(Some(json!({
                        "tool": "save_issue",
                        "title": format!("[Routine] {routine_name}"),
                        "description": summary,
                        "state": "Todo",
                        "priority": if failed { "high" } else { "medium" },
                        "labels": ["routine-finding"],
                        "sourceAgent": agent_id,
                        "sourceThreadId": thread_id,
                    })));
                }
            }
            "notify_teammate" => {
                if let Some(target_id) = routine
                    .get("notifyTeammateId")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    let _ = crate::dispatch_wire::send_agent(
                        target_id,
                        summary,
                        agent_id,
                        routine_name,
                        None,
                    );
                }
            }
            _ => {}
        }
    }

    if !failed && chain_depth < 3 {
        let _ = dispatch_routine_event_internal(
            "on_routine_complete",
            &json!({
                "sourceRoutineId": routine_id,
                "agentId": agent_id,
                "threadId": thread_id,
                "summary": summary,
            }),
            now_ms(),
            chain_depth + 1,
        );
    }
}

fn dispatch_routine_event_with<E, S, R>(
    event_kind: &str,
    payload: &Value,
    now: i64,
    chain_depth: u8,
    mut execute_fn: E,
    mut sleep_secs_fn: S,
    mut record_skipped_fn: R,
) -> RoutineResult<Value>
where
    E: FnMut(&str, &str, &Value, &str, i64) -> RoutineResult<(String, String)>,
    S: FnMut(u64),
    R: FnMut(&RoutineRunRecord),
{
    if !SUPPORTED_EVENT_KINDS.contains(&event_kind) {
        return Err(invalid("Unsupported routine eventKind."));
    }
    let source_routine_filter = payload.get("sourceRoutineId").and_then(Value::as_str);
    let candidates: Vec<(String, String, Value, u64)> = {
        let list = routines().lock().unwrap();
        list.iter()
            .filter_map(|rec| {
                if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
                    return None;
                }
                if is_routine_expired(rec, now) {
                    return None;
                }
                let cad = rec.get("cadence")?;
                if cad.get("kind").and_then(Value::as_str) != Some("event") {
                    return None;
                }
                if cad.get("eventKind").and_then(Value::as_str) != Some(event_kind) {
                    return None;
                }
                if let Some(req_src) = cad.get("sourceRoutineId").and_then(Value::as_str) {
                    if source_routine_filter != Some(req_src) {
                        return None;
                    }
                }
                let aid = rec.get("agentId").and_then(Value::as_str)?.to_string();
                let rid = rec.get("id").and_then(Value::as_str)?.to_string();
                let quota_held = rec
                    .get("quotaHoldUntilMs")
                    .and_then(Value::as_i64)
                    .is_some_and(|until| until > now);
                if !agent_allows_scheduling(&aid) || is_routine_currently_running(rec) || quota_held {
                    return None;
                }
                let debounce = cad.get("debounceSecs").and_then(Value::as_u64).unwrap_or(30);
                Some((aid, rid, rec.clone(), debounce))
            })
            .collect()
    };

    let mut triggered = Vec::new();
    let mut skipped = Vec::new();

    for (agent_id, routine_id, record, debounce_secs) in candidates {
        let debounced = {
            let mut map = last_event_trigger_map().lock().unwrap();
            let cooldown_ms = (debounce_secs as i64).saturating_mul(1000);
            if let Some(prev_ms) = map.get(&routine_id) {
                if cooldown_ms > 0 && now.saturating_sub(*prev_ms) < cooldown_ms {
                    true
                } else {
                    map.insert(routine_id.clone(), now);
                    false
                }
            } else {
                map.insert(routine_id.clone(), now);
                false
            }
        };

        if debounced {
            record_skipped_fn(&RoutineRunRecord {
                run_id: Uuid::new_v4().to_string(),
                routine_id: routine_id.clone(),
                agent_id: agent_id.clone(),
                trigger_kind: event_kind.to_string(),
                status: "skipped".to_string(),
                started_at_unix_ms: now,
                finished_at_unix_ms: Some(now),
                thread_id: None,
                summary: Some("Debounced within cooldown window.".to_string()),
                changed_files_count: 0,
                retry_attempt: 0,
                error: None,
                worktree_branch: None,
                worktree_path: None,
                commit_sha: None,
                approval_item_id: None,
                node_id: None,
            });
            skipped.push(routine_id);
            continue;
        }

        let max_retries = record
            .get("maxRetries")
            .and_then(Value::as_u64)
            .unwrap_or(0)
            .min(3);
        let mut last_err = None;
        let mut succeeded_thread = None;
        for attempt in 0..=max_retries {
            match execute_fn(
                &agent_id,
                &routine_id,
                &record,
                event_kind,
                attempt as i64,
            ) {
                Ok((tid, _)) => {
                    succeeded_thread = Some(tid);
                    last_err = None;
                    break;
                }
                Err(err) => {
                    let is_unavailable = err.code.as_str() == "routine_runtime_unavailable";
                    last_err = Some(err);
                    // Sleep backoff between retries for transient errors outside runtime_unavailable
                    if attempt < max_retries && !is_unavailable {
                        let delay = retry_backoff_secs((attempt + 1) as u32);
                        if delay > 0 {
                            sleep_secs_fn(delay);
                        }
                    } else {
                        break;
                    }
                }
            }
        }
        if let Some(tid) = succeeded_thread {
            let _ = chain_depth;
            triggered.push(json!({ "routineId": routine_id, "threadId": tid }));
        } else if let Some(err) = last_err {
            dispatch_output_actions(
                &agent_id,
                &routine_id,
                &record,
                None,
                &err.message,
                true,
                chain_depth,
            );
            skipped.push(routine_id);
        }
    }

    Ok(json!({
        "eventKind": event_kind,
        "triggered": triggered,
        "skipped": skipped,
    }))
}

pub fn dispatch_routine_event_internal(
    event_kind: &str,
    payload: &Value,
    now: i64,
    chain_depth: u8,
) -> RoutineResult<Value> {
    dispatch_routine_event_with(
        event_kind,
        payload,
        now,
        chain_depth,
        execute_routine_record_with_meta,
        |secs| std::thread::sleep(Duration::from_secs(secs)),
        |rec| {
            let _ = record_routine_run(rec);
        },
    )
}

pub fn dispatch_routine_event_async(event_kind: &str, payload: Value) {
    #[cfg(test)]
    if !crate::persist::stores_initialized() {
        return;
    }
    let kind = event_kind.trim().to_string();
    if !SUPPORTED_EVENT_KINDS.contains(&kind.as_str()) {
        return;
    }
    std::thread::spawn(move || {
        if matches!(kind.as_str(), "on_git_commit" | "on_branch_change") {
            if let Some(dir_str) = payload.get("path").and_then(Value::as_str) {
                sync_git_snapshot_for_dir(Path::new(dir_str));
            }
        }
        let _ = dispatch_routine_event_internal(&kind, &payload, now_ms(), 0);
    });
}

#[tauri::command]
pub fn dispatch_routine_event(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Event dispatch request is required."))?;
    let event_kind = req
        .get("eventKind")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let payload = req.get("payload").cloned().unwrap_or_else(|| json!({}));
    dispatch_routine_event_internal(event_kind, &payload, now_ms(), 0)
}

pub fn active_routine_agent_ids() -> HashSet<String> {
    let mut out = HashSet::new();
    let active_ids: HashSet<String> = in_flight_routines()
        .lock()
        .map(|s| s.clone())
        .unwrap_or_default();
    if let Ok(list) = routines().lock() {
        for rec in list.iter() {
            let Some(rid) = rec.get("id").and_then(Value::as_str) else {
                continue;
            };
            let Some(aid) = rec.get("agentId").and_then(Value::as_str) else {
                continue;
            };
            if active_ids.contains(rid)
                || rec
                    .get("lastRunThreadId")
                    .and_then(Value::as_str)
                    .is_some_and(crate::chat::is_turn_running)
            {
                out.insert(aid.to_string());
            }
        }
    }
    out
}

fn start_routine_run(agent_id: &str, routine_id: &str, expected: &str) -> RoutineResult<(String, String)> {
    let routine = {
        let list = routines().lock().unwrap();
        ensure_revision(&list, agent_id, expected)?;
        let found = list
            .iter()
            .find(|record| is_routine(record, agent_id, routine_id))
            .cloned();
        found.ok_or_else(not_found)?
    };
    execute_routine_record(agent_id, routine_id, &routine)
}

#[tauri::command]
pub fn list_routines(_request: Option<Value>) -> Value {
    routine_collection_snapshot()
}

#[tauri::command]
pub fn create_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let expected = request_revision(req)?;
    let draft = req
        .get("draft")
        .filter(|value| value.is_object())
        .ok_or_else(|| invalid("Routine draft is required."))?;
    let name = validate_text(
        draft.get("name").and_then(Value::as_str).unwrap_or(""),
        "Routine name",
        MAX_NAME_CHARS,
        MAX_NAME_BYTES,
        false,
    )?;
    let routine_mode = validate_routine_mode(draft.get("routineMode"))?;
    let prompt = if routine_mode.as_deref() == Some("script_only") {
        let raw_prompt = draft.get("prompt").and_then(Value::as_str).unwrap_or("").trim();
        if raw_prompt.is_empty() {
            "Inspect and handle escalated script output.".to_string()
        } else {
            validate_text(
                raw_prompt,
                "Routine prompt",
                MAX_PROMPT_CHARS,
                MAX_PROMPT_BYTES,
                true,
            )?
        }
    } else {
        validate_text(
            draft.get("prompt").and_then(Value::as_str).unwrap_or(""),
            "Routine prompt",
            MAX_PROMPT_CHARS,
            MAX_PROMPT_BYTES,
            true,
        )?
    };
    let cadence = validate_cadence(draft.get("cadence"))?;
    let workspace = validate_workspace(draft.get("workspaceId"))?;
    let precheck_command = validate_precheck_command(draft.get("precheckCommand"))?;
    let precheck_expect = validate_precheck_expect(draft.get("precheckExpect"))?;
    let one_shot = validate_one_shot(draft.get("oneShot"))?;
    let deadline_unix_ms = validate_deadline_unix_ms(draft.get("deadlineUnixMs"))?;
    let missed_run_policy = validate_missed_run_policy(draft.get("missedRunPolicy"))?;
    let missed_run_grace_secs = validate_missed_run_grace_secs(draft.get("missedRunGraceSecs"))?;
    let script_command = validate_script_command(draft.get("scriptCommand"))?;
    let escalate_on_exit_code =
        validate_escalate_on_exit_code(draft.get("escalateOnExitCode"))?;
    let escalate_pattern = validate_escalate_pattern(draft.get("escalatePattern"))?;
    if routine_mode.as_deref() == Some("script_only") && script_command.is_none() {
        return Err(invalid("script_only routine requires scriptCommand."));
    }
    let background_preset = validate_background_preset(draft.get("backgroundPreset"))?;
    let mut isolation_mode = validate_isolation_mode(draft.get("isolationMode"))?;
    let linked_skill_refs = validate_linked_skill_refs(draft.get("linkedSkillRefs"))?;
    let mut commit_policy = validate_commit_policy(draft.get("commitPolicy"))?;
    let sensitive_approval_policy =
        validate_sensitive_approval_policy(draft.get("sensitiveApprovalPolicy"))?;
    let node_id = validate_routine_node_id(draft.get("nodeId").or_else(|| draft.get("node_id")))?;
    check_routine_node_automations_allowed(node_id.as_deref())?;
    let budget_policy = validate_unattended_budget_policy(
        draft.get("budgetPolicy").or_else(|| draft.get("budget_policy")),
    )?;
    let permission_mode = match draft.get("permissionMode") {
        None | Some(Value::Null) => default_permission_mode_for_agent(Some(&agent_id)),
        raw => validate_permission_mode(raw)?,
    };
    if background_preset.as_deref() == Some("commit_safety") {
        isolation_mode = Some("none".to_string());
        commit_policy = Some("none".to_string());
    } else if background_preset.as_deref() == Some("daily_commits") {
        isolation_mode = Some("none".to_string());
        if commit_policy.is_none() {
            commit_policy = Some("local_only_guarded".to_string());
        }
    } else if routine_mode.as_deref() == Some("safe_background") && isolation_mode.is_none() {
        isolation_mode = Some("worktree".to_string());
    }
    let max_retries = validate_max_retries(draft.get("maxRetries"))?;
    let output_actions = validate_output_actions(draft.get("outputActions"))?;
    let trigger_type = draft
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| match cadence.get("kind").and_then(Value::as_str) {
            Some("event") => "event".to_string(),
            Some("cron") => "cron".to_string(),
            Some("on_session_open") => "on_session_open".to_string(),
            _ => "schedule".to_string(),
        });
    let notify_teammate_id = draft
        .get("notifyTeammateId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| json!(s))
        .unwrap_or(Value::Null);
    if !agent_exists(&agent_id) {
        return Err(agent_not_found());
    }
    let now = now_ms();
    let record = json!({
        "id": Uuid::new_v4().to_string(),
        "agentId": agent_id,
        "name": name,
        "prompt": prompt,
        "cadence": cadence,
        "triggerType": trigger_type,
        "maxRetries": max_retries,
        "outputActions": output_actions,
        "notifyTeammateId": notify_teammate_id,
        "precheckCommand": precheck_command,
        "precheckExpect": precheck_expect,
        "oneShot": one_shot,
        "deadlineUnixMs": deadline_unix_ms,
        "routineMode": routine_mode,
        "missedRunPolicy": missed_run_policy,
        "missedRunGraceSecs": missed_run_grace_secs,
        "scriptCommand": script_command,
        "escalateOnExitCode": escalate_on_exit_code,
        "escalatePattern": escalate_pattern,
        "quotaHoldUntilMs": Value::Null,
        "backgroundPreset": background_preset,
        "isolationMode": isolation_mode,
        "linkedSkillRefs": linked_skill_refs,
        "commitPolicy": commit_policy,
        "sensitiveApprovalPolicy": sensitive_approval_policy,
        "lastRunStatus": Value::Null,
        "pendingApprovalItemId": Value::Null,
        "enabled": true,
        "author": "builder",
        "workspaceId": workspace,
        "nodeId": node_id,
        "budgetPolicy": budget_policy,
        "permissionMode": permission_mode,
        "createdAtUnixMs": now,
        "nextRunAtUnixMs": next_run_after(&cadence, now),
        "lastRunAtUnixMs": Value::Null,
        "lastRunThreadId": Value::Null,
        "lastError": Value::Null
    });
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        ensure_capacity(&list, &agent_id)?;
        ensure_name_free(&list, &agent_id, &name, None)?;
        list.push(record);
    }
    persist();
    Ok(routine_collection_snapshot())
}

#[tauri::command]
pub fn update_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let update = req
        .get("update")
        .filter(|value| value.is_object())
        .ok_or_else(|| invalid("Routine update is required."))?;
    let name = validate_text(
        update.get("name").and_then(Value::as_str).unwrap_or(""),
        "Routine name",
        MAX_NAME_CHARS,
        MAX_NAME_BYTES,
        false,
    )?;
    let next_routine_mode = if update.get("routineMode").is_some() {
        Some(validate_routine_mode(update.get("routineMode"))?)
    } else {
        None
    };
    let prompt = if next_routine_mode
        .as_ref()
        .and_then(|opt| opt.as_deref())
        == Some("script_only")
    {
        let raw_prompt = update.get("prompt").and_then(Value::as_str).unwrap_or("").trim();
        if raw_prompt.is_empty() {
            "Inspect and handle escalated script output.".to_string()
        } else {
            validate_text(
                raw_prompt,
                "Routine prompt",
                MAX_PROMPT_CHARS,
                MAX_PROMPT_BYTES,
                true,
            )?
        }
    } else {
        validate_text(
            update.get("prompt").and_then(Value::as_str).unwrap_or(""),
            "Routine prompt",
            MAX_PROMPT_CHARS,
            MAX_PROMPT_BYTES,
            true,
        )?
    };
    let cadence = validate_cadence(update.get("cadence"))?;
    let workspace = validate_workspace(update.get("workspaceId"))?;
    let next_permission_mode = if update.get("permissionMode").is_some() {
        Some(validate_permission_mode(update.get("permissionMode"))?)
    } else {
        None
    };
    let next_max_retries = if update.get("maxRetries").is_some() {
        Some(validate_max_retries(update.get("maxRetries"))?)
    } else {
        None
    };
    let next_output_actions = if update.get("outputActions").is_some() {
        Some(validate_output_actions(update.get("outputActions"))?)
    } else {
        None
    };
    let next_trigger_type = update
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let next_precheck_command = if update.get("precheckCommand").is_some() {
        Some(validate_precheck_command(update.get("precheckCommand"))?)
    } else {
        None
    };
    let next_precheck_expect = if update.get("precheckExpect").is_some() {
        Some(validate_precheck_expect(update.get("precheckExpect"))?)
    } else {
        None
    };
    let next_one_shot = if update.get("oneShot").is_some() {
        Some(validate_one_shot(update.get("oneShot"))?)
    } else {
        None
    };
    let next_deadline_unix_ms = if update.get("deadlineUnixMs").is_some() {
        Some(validate_deadline_unix_ms(update.get("deadlineUnixMs"))?)
    } else {
        None
    };
    let next_missed_run_policy = if update.get("missedRunPolicy").is_some() {
        Some(validate_missed_run_policy(update.get("missedRunPolicy"))?)
    } else {
        None
    };
    let next_missed_run_grace_secs = if update.get("missedRunGraceSecs").is_some() {
        Some(validate_missed_run_grace_secs(
            update.get("missedRunGraceSecs"),
        )?)
    } else {
        None
    };
    let next_script_command = if update.get("scriptCommand").is_some() {
        Some(validate_script_command(update.get("scriptCommand"))?)
    } else {
        None
    };
    let next_escalate_on_exit_code = if update.get("escalateOnExitCode").is_some() {
        Some(validate_escalate_on_exit_code(
            update.get("escalateOnExitCode"),
        )?)
    } else {
        None
    };
    let next_escalate_pattern = if update.get("escalatePattern").is_some() {
        Some(validate_escalate_pattern(update.get("escalatePattern"))?)
    } else {
        None
    };
    let next_background_preset = if update.get("backgroundPreset").is_some() {
        Some(validate_background_preset(update.get("backgroundPreset"))?)
    } else {
        None
    };
    let next_isolation_mode = if update.get("isolationMode").is_some() {
        Some(validate_isolation_mode(update.get("isolationMode"))?)
    } else {
        None
    };
    let next_linked_skill_refs = if update.get("linkedSkillRefs").is_some() {
        Some(validate_linked_skill_refs(update.get("linkedSkillRefs"))?)
    } else {
        None
    };
    let next_commit_policy = if update.get("commitPolicy").is_some() {
        Some(validate_commit_policy(update.get("commitPolicy"))?)
    } else {
        None
    };
    let next_sensitive_approval_policy = if update.get("sensitiveApprovalPolicy").is_some() {
        Some(validate_sensitive_approval_policy(
            update.get("sensitiveApprovalPolicy"),
        )?)
    } else {
        None
    };
    let next_node_id = if update.get("nodeId").is_some() || update.get("node_id").is_some() {
        Some(validate_routine_node_id(
            update.get("nodeId").or_else(|| update.get("node_id")),
        )?)
    } else {
        None
    };
    let next_budget_policy =
        if update.get("budgetPolicy").is_some() || update.get("budget_policy").is_some() {
            Some(validate_unattended_budget_policy(
                update
                    .get("budgetPolicy")
                    .or_else(|| update.get("budget_policy")),
            )?)
        } else {
            None
        };
    let next_teammate_id: Option<Option<String>> = update
        .get("notifyTeammateId")
        .or_else(|| update.get("notify_teammate_id"))
        .map(|val| {
            if val.is_null() {
                Ok(None)
            } else if let Some(raw) = val.as_str() {
                let trimmed = raw.trim();
                if trimmed.is_empty() {
                    Ok(None)
                } else {
                    Ok(Some(trimmed.to_string()))
                }
            } else {
                Err(invalid("Routine notifyTeammateId must be a string or null."))
            }
        })
        .transpose()?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        ensure_name_free(&list, &agent_id, &name, Some(routine_id.as_str()))?;
        let index = list
            .iter()
            .position(|record| is_routine(record, &agent_id, &routine_id))
            .ok_or_else(not_found)?;
        let now = now_ms();
        let effective_next_mode = match &next_routine_mode {
            Some(Some(m)) => m.as_str(),
            Some(None) => "standard",
            None => effective_routine_mode(&list[index]),
        };
        let has_next_script_cmd = match &next_script_command {
            Some(opt) => opt
                .as_deref()
                .map(str::trim)
                .is_some_and(|s| !s.is_empty()),
            None => list[index]
                .get("scriptCommand")
                .and_then(Value::as_str)
                .map(str::trim)
                .is_some_and(|s| !s.is_empty()),
        };
        if effective_next_mode == "script_only" && !has_next_script_cmd {
            return Err(invalid("script_only routine requires scriptCommand."));
        }
        if let Some(Some(ref nid)) = next_node_id {
            check_routine_node_automations_allowed(Some(nid))?;
        }
        let record = &mut list[index];
        record["name"] = json!(name);
        record["prompt"] = json!(prompt);
        record["cadence"] = cadence.clone();
        record["workspaceId"] = workspace;
        if let Some(mode) = next_permission_mode {
            record["permissionMode"] = json!(mode);
        }
        if let Some(retries) = next_max_retries {
            record["maxRetries"] = json!(retries);
        }
        if let Some(actions) = next_output_actions {
            record["outputActions"] = json!(actions);
        }
        if let Some(tt) = next_trigger_type {
            record["triggerType"] = json!(tt);
        }
        if let Some(tm_opt) = next_teammate_id {
            record["notifyTeammateId"] = match tm_opt {
                Some(tm) => json!(tm),
                None => Value::Null,
            };
        }
        if let Some(cmd_opt) = next_precheck_command {
            record["precheckCommand"] = json!(cmd_opt);
        }
        if let Some(expect_str) = next_precheck_expect {
            record["precheckExpect"] = json!(expect_str);
        }
        if let Some(flag) = next_one_shot {
            record["oneShot"] = json!(flag);
        }
        if let Some(deadline_opt) = next_deadline_unix_ms {
            record["deadlineUnixMs"] = json!(deadline_opt);
        }
        if let Some(mode_opt) = next_routine_mode {
            record["routineMode"] = json!(mode_opt);
        }
        if let Some(policy_str) = next_missed_run_policy {
            record["missedRunPolicy"] = json!(policy_str);
        }
        if let Some(grace_secs) = next_missed_run_grace_secs {
            record["missedRunGraceSecs"] = json!(grace_secs);
        }
        if let Some(cmd_opt) = next_script_command {
            record["scriptCommand"] = json!(cmd_opt);
        }
        if let Some(exit_opt) = next_escalate_on_exit_code {
            record["escalateOnExitCode"] = json!(exit_opt);
        }
        if let Some(pat_opt) = next_escalate_pattern {
            record["escalatePattern"] = json!(pat_opt);
        }
        if let Some(preset_opt) = next_background_preset {
            record["backgroundPreset"] = json!(preset_opt);
        }
        if let Some(iso_opt) = next_isolation_mode {
            record["isolationMode"] = json!(iso_opt);
        }
        if let Some(skills) = next_linked_skill_refs {
            record["linkedSkillRefs"] = json!(skills);
        }
        if let Some(cp_opt) = next_commit_policy {
            record["commitPolicy"] = json!(cp_opt);
        }
        if let Some(sap_opt) = next_sensitive_approval_policy {
            record["sensitiveApprovalPolicy"] = json!(sap_opt);
        }
        if let Some(nid_opt) = next_node_id {
            record["nodeId"] = json!(nid_opt);
        }
        if let Some(bp_opt) = next_budget_policy {
            record["budgetPolicy"] = json!(bp_opt);
        }
        if effective_background_preset(record) == Some("commit_safety") {
            record["isolationMode"] = json!("none");
            record["commitPolicy"] = json!("none");
        } else if effective_background_preset(record) == Some("daily_commits") {
            record["isolationMode"] = json!("none");
            if record
                .get("commitPolicy")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
            {
                record["commitPolicy"] = json!("local_only_guarded");
            }
        } else if effective_routine_mode(record) == "safe_background"
            && record
                .get("isolationMode")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .is_none()
        {
            record["isolationMode"] = json!("worktree");
        }
        if record.get("enabled").and_then(Value::as_bool) == Some(true) {
            record["nextRunAtUnixMs"] = json!(next_run_after(&cadence, now));
        }
    }
    persist();
    Ok(routine_collection_snapshot())
}

#[tauri::command]
pub fn delete_routine(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        let before = list.len();
        list.retain(|record| !is_routine(record, &agent_id, &routine_id));
        if list.len() == before {
            return Err(not_found());
        }
    }
    persist();
    if let Ok(path) = resolve_notepad_path(
        &crate::agent_mind::agents_root(),
        &agent_id,
        &routine_id,
        false,
    ) {
        if path.exists() {
            let _ = std::fs::remove_file(path);
        }
    }
    Ok(json!({
        "deleted": true,
        "snapshot": routine_collection_snapshot()
    }))
}

fn ensure_not_estopped_with(estop_active: bool) -> RoutineResult<()> {
    if estop_active {
        Err(RoutineCommandError::new("estop_active", ESTOP_ACTIVE_MESSAGE))
    } else {
        Ok(())
    }
}

fn run_routine_now_with_estop(
    request: Option<Value>,
    estop_active: bool,
) -> RoutineResult<Value> {
    ensure_not_estopped_with(estop_active)?;
    check_routine_automations_enabled()?;
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let request_id = request_uuid(req, "requestId")?;
    if request_id == NIL_UUID {
        return Err(invalid("The routine run request identifier is invalid."));
    }
    if let Some(thread_id) = reserve_run_request(&request_id, &routine_id)? {
        return Ok(json!({
            "started": false,
            "replayed": true,
            "threadId": thread_id,
            "runId": Value::Null,
            "snapshot": routine_collection_snapshot()
        }));
    }
    match start_routine_run(&agent_id, &routine_id, &expected) {
        Ok((thread_id, run_id)) => {
            if thread_id.is_empty() {
                release_run_request(&request_id);
                return Ok(json!({
                    "started": false,
                    "skipped": true,
                    "replayed": false,
                    "threadId": Value::Null,
                    "runId": run_id,
                    "snapshot": routine_collection_snapshot()
                }));
            }
            complete_run_request(&request_id, &routine_id, &thread_id);
            Ok(json!({
                "started": true,
                "skipped": false,
                "replayed": false,
                "threadId": thread_id,
                "runId": run_id,
                "snapshot": routine_collection_snapshot()
            }))
        }
        Err(error) => {
            release_run_request(&request_id);
            Err(error)
        }
    }
}

#[tauri::command]
pub fn run_routine_now(request: Option<Value>) -> RoutineResult<Value> {
    run_routine_now_with_estop(request, crate::estop::is_estop_active())
}

#[tauri::command]
pub fn set_routine_enabled(request: Option<Value>) -> RoutineResult<Value> {
    let req = body(&request).ok_or_else(|| invalid("Routine request is required."))?;
    let agent_id = request_uuid(req, "agentId")?;
    let routine_id = request_uuid(req, "routineId")?;
    let expected = request_revision(req)?;
    let enabled = req
        .get("enabled")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid(INVALID_REQUEST))?;
    {
        let mut list = routines().lock().unwrap();
        ensure_revision(&list, &agent_id, &expected)?;
        let index = list
            .iter()
            .position(|record| is_routine(record, &agent_id, &routine_id))
            .ok_or_else(not_found)?;
        let now = now_ms();
        if enabled {
            let existing_node = effective_routine_node_id(&list[index]);
            check_routine_node_automations_allowed(existing_node.as_deref())?;
        }
        let record = &mut list[index];
        record["enabled"] = json!(enabled);
        if enabled {
            let next = next_run_after(&record["cadence"], now);
            record["nextRunAtUnixMs"] = json!(next);
        }
    }
    persist();
    Ok(routine_collection_snapshot())
}

fn agent_allows_scheduling(agent_id: &str) -> bool {
    let roster = agents().lock().unwrap();
    let Some(agent) = roster.iter().find(|agent| agent.id == agent_id) else {
        return false;
    };
    agent.allow_agent_scheduling != Some(false)
}

fn is_routine_currently_running(record: &Value) -> bool {
    let Some(routine_id) = record.get("id").and_then(Value::as_str) else {
        return false;
    };
    if in_flight_routines()
        .lock()
        .map(|set| set.contains(routine_id))
        .unwrap_or(false)
    {
        return true;
    }
    if let Some(thread_id) = record.get("lastRunThreadId").and_then(Value::as_str) {
        if crate::chat::is_turn_running(thread_id) {
            return true;
        }
    }
    false
}

struct DueSelectionOutcome {
    due: Vec<(String, String)>,
    expired: Vec<(String, String)>,
    missed_skipped: Vec<(String, String)>,
    mutated: bool,
}

fn select_and_advance_due_routines_detailed<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> DueSelectionOutcome
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    let mut out = DueSelectionOutcome {
        due: Vec::new(),
        expired: Vec::new(),
        missed_skipped: Vec::new(),
        mutated: false,
    };
    for record in list.iter_mut() {
        if record.get("enabled").and_then(Value::as_bool) != Some(true) {
            continue;
        }
        if is_routine_expired(record, now) {
            record["enabled"] = json!(false);
            out.mutated = true;
            if let (Some(agent_id), Some(routine_id)) = (
                record.get("agentId").and_then(Value::as_str).map(str::to_string),
                record.get("id").and_then(Value::as_str).map(str::to_string),
            ) {
                out.expired.push((agent_id, routine_id));
            }
            continue;
        }
        if is_session_open_routine(record)
            || record
                .get("cadence")
                .and_then(|c| c.get("kind"))
                .and_then(Value::as_str)
                == Some("event")
        {
            continue;
        }
        let mut released_hold_at: Option<i64> = None;
        if let Some(hold_until) = record.get("quotaHoldUntilMs").and_then(Value::as_i64) {
            if now < hold_until {
                continue;
            }
            released_hold_at = Some(hold_until);
            record["quotaHoldUntilMs"] = Value::Null;
            out.mutated = true;
        }
        let Some(next_at) = record.get("nextRunAtUnixMs").and_then(Value::as_i64) else {
            continue;
        };
        if next_at > now {
            continue;
        }
        let Some(agent_id) = record.get("agentId").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let Some(routine_id) = record.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        if !allows_scheduling(&agent_id) || is_running(record) {
            continue;
        }
        // Advance strictly into the future so overdue routines never fire catch-up bursts.
        let mut next = next_run_after(&record["cadence"], now);
        if next <= now {
            next = now.saturating_add(MS_PER_MINUTE);
        }
        record["nextRunAtUnixMs"] = json!(next);
        out.mutated = true;

        let effective_due_at = match released_hold_at {
            Some(hold) => next_at.max(hold),
            None => next_at,
        };
        let lag_ms = now.saturating_sub(effective_due_at);
        let policy = effective_missed_run_policy(record);
        let grace_ms = (effective_missed_run_grace_secs(record) as i64).saturating_mul(1000);
        let should_run = if policy == "catch_up_once" {
            lag_ms <= grace_ms
        } else {
            lag_ms <= MISSED_RUN_ON_TIME_TOLERANCE_MS
        };
        if should_run {
            out.due.push((agent_id, routine_id));
        } else {
            out.missed_skipped.push((agent_id, routine_id));
        }
    }
    out
}

fn select_and_advance_due_routines_with_expired<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> (Vec<(String, String)>, Vec<(String, String)>)
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    let out = select_and_advance_due_routines_detailed(list, now, allows_scheduling, is_running);
    (out.due, out.expired)
}

#[allow(dead_code)]
fn select_and_advance_due_routines<F, G>(
    list: &mut [Value],
    now: i64,
    allows_scheduling: F,
    is_running: G,
) -> Vec<(String, String)>
where
    F: Fn(&str) -> bool,
    G: Fn(&Value) -> bool,
{
    select_and_advance_due_routines_with_expired(list, now, allows_scheduling, is_running).0
}

fn tick_due_routines_at_with_estop(now: i64, estop_active: bool) -> usize {
    if estop_active || crate::remote::is_automations_disabled() {
        return 0;
    }
    let (due, expired, missed_skipped, mutated): (
        Vec<(String, String, Value)>,
        Vec<(String, String)>,
        Vec<(String, String)>,
        bool,
    ) = {
        let mut list = routines().lock().unwrap();
        let selection = select_and_advance_due_routines_detailed(
            &mut list,
            now,
            agent_allows_scheduling,
            is_routine_currently_running,
        );
        if selection.due.is_empty() {
            (
                Vec::new(),
                selection.expired,
                selection.missed_skipped,
                selection.mutated,
            )
        } else {
            let mut pairs = Vec::with_capacity(selection.due.len());
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                for (agent_id, routine_id) in selection.due {
                    if !in_flight.insert(routine_id.clone()) {
                        continue;
                    }
                    if let Some(record) = list
                        .iter()
                        .find(|record| is_routine(record, &agent_id, &routine_id))
                        .cloned()
                    {
                        pairs.push((agent_id, routine_id, record));
                    } else {
                        in_flight.remove(&routine_id);
                    }
                }
            }
            (
                pairs,
                selection.expired,
                selection.missed_skipped,
                selection.mutated,
            )
        }
    };

    for (agent_id, routine_id) in &expired {
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: Uuid::new_v4().to_string(),
            routine_id: routine_id.clone(),
            agent_id: agent_id.clone(),
            trigger_kind: "schedule".to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some("Routine deadline expired".to_string()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        });
    }

    for (agent_id, routine_id) in &missed_skipped {
        let _ = record_routine_run(&RoutineRunRecord {
            run_id: Uuid::new_v4().to_string(),
            routine_id: routine_id.clone(),
            agent_id: agent_id.clone(),
            trigger_kind: "schedule".to_string(),
            status: "skipped".to_string(),
            started_at_unix_ms: now,
            finished_at_unix_ms: Some(now),
            thread_id: None,
            summary: Some("Missed routine run skipped per policy/grace window".to_string()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        });
    }

    if mutated || !expired.is_empty() || !due.is_empty() {
        persist();
    }

    if due.is_empty() {
        return 0;
    }

    let mut triggered = 0usize;
    for (agent_id, routine_id, record) in due {
        let outcome = execute_routine_record(&agent_id, &routine_id, &record);
        match outcome {
            Ok(_) => {
                // Background settlement waiter owns releasing `in_flight_routines` once settled.
                triggered += 1;
            }
            Err(err) => {
                if let Ok(mut in_flight) = in_flight_routines().lock() {
                    in_flight.remove(&routine_id);
                }
                let _ = apply_routine_quota_hold_at(
                    &agent_id,
                    &routine_id,
                    &err.message,
                    now,
                    QUOTA_HOLD_DEFAULT_MS,
                );
                {
                    let mut list = routines().lock().unwrap();
                    if let Some(item) = list
                        .iter_mut()
                        .find(|item| is_routine(item, &agent_id, &routine_id))
                    {
                        item["lastError"] = json!(err.message);
                    }
                }
                persist();
            }
        }
    }
    triggered
}

pub fn tick_due_routines_at(now: i64) -> usize {
    if crate::remote::is_automations_disabled() {
        return 0;
    }
    let triggered = tick_due_routines_at_with_estop(now, crate::estop::is_estop_active());
    let _ = crate::background_tasks::evaluate_due_reminders(Some(now));
    triggered
}

fn read_git_head_and_branch(dir: &Path) -> Option<(String, String)> {
    let out = crate::git::run_git(dir, &["rev-parse", "HEAD", "--abbrev-ref", "HEAD"]).ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let mut lines = text.lines().map(str::trim).filter(|s| !s.is_empty());
    let head = lines.next()?.to_string();
    let branch = lines.next().unwrap_or("HEAD").to_string();
    Some((head, branch))
}

fn sync_git_snapshot_for_dir(dir: &Path) {
    let Some(state) = read_git_head_and_branch(dir) else {
        return;
    };
    let canon_target = dir.canonicalize().unwrap_or_else(|_| dir.to_path_buf());
    let workspaces = crate::persist::list_workspaces_snapshot();
    let mut matched_ids = Vec::new();
    for ws in workspaces {
        if let Some(p) = crate::persist::workspace_path(&ws.id) {
            let pb = PathBuf::from(p);
            let canon_ws = pb.canonicalize().unwrap_or(pb);
            if canon_ws == canon_target {
                matched_ids.push(ws.id);
            }
        }
    }
    if matched_ids.is_empty() {
        return;
    }
    if let Ok(mut snapshots) = git_workspace_snapshots().lock() {
        for id in matched_ids {
            snapshots.insert(id, state.clone());
        }
    }
}

fn evaluate_git_snapshot_transitions(
    snapshots: &mut HashMap<String, (String, String)>,
    observed: Vec<(String, PathBuf, String, String)>,
) -> Vec<(&'static str, Value)> {
    let mut events = Vec::new();
    let mut seen_ids = HashSet::new();
    for (ws_id, dir, head, branch) in observed {
        seen_ids.insert(ws_id.clone());
        match snapshots.get(&ws_id).cloned() {
            None => {
                // Skip initial baseline on first observation so startup never emits catch-up events.
                snapshots.insert(ws_id, (head, branch));
            }
            Some((prev_head, prev_branch)) => {
                if prev_branch != branch {
                    snapshots.insert(ws_id.clone(), (head.clone(), branch.clone()));
                    events.push((
                        "on_branch_change",
                        json!({
                            "workspaceId": ws_id,
                            "path": dir.to_string_lossy(),
                            "branch": branch,
                            "previousBranch": prev_branch,
                            "head": head,
                        }),
                    ));
                } else if prev_head != head {
                    snapshots.insert(ws_id.clone(), (head.clone(), branch.clone()));
                    events.push((
                        "on_git_commit",
                        json!({
                            "workspaceId": ws_id,
                            "path": dir.to_string_lossy(),
                            "branch": branch,
                            "head": head,
                            "previousHead": prev_head,
                        }),
                    ));
                }
            }
        }
    }
    snapshots.retain(|id, _| seen_ids.contains(id));
    events
}

fn has_enabled_git_event_routines() -> bool {
    let Ok(list) = routines().lock() else {
        return false;
    };
    list.iter().any(|rec| {
        if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
            return false;
        }
        let Some(cad) = rec.get("cadence") else {
            return false;
        };
        cad.get("kind").and_then(Value::as_str) == Some("event")
            && matches!(
                cad.get("eventKind").and_then(Value::as_str),
                Some("on_git_commit" | "on_branch_change")
            )
    })
}

pub fn poll_workspace_git_events(now: i64) {
    if !crate::persist::stores_initialized() {
        return;
    }
    let dispatch_events = has_enabled_git_event_routines();
    let workspaces = crate::persist::list_workspaces_snapshot();
    let mut observed = Vec::new();
    for ws in workspaces {
        let Some(path_str) = crate::persist::workspace_path(&ws.id) else {
            continue;
        };
        let dir = PathBuf::from(path_str);
        if !dir.is_dir() {
            continue;
        }
        if let Some((head, branch)) = read_git_head_and_branch(&dir) {
            observed.push((ws.id, dir, head, branch));
        }
    }
    let events = {
        let Ok(mut snaps) = git_workspace_snapshots().lock() else {
            return;
        };
        evaluate_git_snapshot_transitions(&mut snaps, observed)
    };
    for (kind, payload) in events {
        if kind == "on_git_commit" {
            if let (Some(dir_str), Some(prev), Some(head)) = (
                payload.get("path").and_then(Value::as_str),
                payload.get("previousHead").and_then(Value::as_str),
                payload.get("head").and_then(Value::as_str),
            ) {
                let dir_path = Path::new(dir_str);
                let touches_odd = crate::hidden_exec::hidden_command("git")
                    .args(["diff", "--name-only", prev, head])
                    .current_dir(dir_path)
                    .output()
                    .ok()
                    .filter(|out| out.status.success())
                    .map(|out| {
                        String::from_utf8_lossy(&out.stdout)
                            .lines()
                            .any(|line| line.trim().replace('\\', "/").starts_with("odd/tasks/"))
                    })
                    .unwrap_or(false);
                if touches_odd {
                    crate::agent_mind::learning::sync_odd_learnings_for_workspace_dir(dir_path);
                }
            }
        }
        if dispatch_events {
            let _ = dispatch_routine_event_internal(kind, &payload, now, 0);
        }
    }
}

fn is_session_open_routine(record: &Value) -> bool {
    if record
        .get("triggerType")
        .and_then(Value::as_str)
        .map(str::trim)
        == Some("on_session_open")
    {
        return true;
    }
    if record
        .pointer("/trigger/type")
        .and_then(Value::as_str)
        .map(str::trim)
        == Some("on_session_open")
    {
        return true;
    }
    let Some(cad) = record.get("cadence") else {
        return false;
    };
    match cad.get("kind").and_then(Value::as_str).map(str::trim) {
        Some("on_session_open") => true,
        Some("event") => {
            cad.get("eventKind").and_then(Value::as_str).map(str::trim) == Some("on_session_open")
        }
        _ => false,
    }
}

fn session_open_cooldown_key(routine_id: &str, workspace_id: Option<&str>) -> String {
    let scope = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("global");
    format!("{routine_id}::{scope}")
}

fn routine_matches_workspace_scope(record: &Value, workspace_id: Option<&str>) -> bool {
    let Some(target_ws) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return true;
    };
    match record
        .get("workspaceId")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        None => true,
        Some(rec_ws) => rec_ws == target_ws,
    }
}

fn trigger_session_open_routines_with<E>(
    workspace_id: Option<&str>,
    now: i64,
    mut execute_fn: E,
) -> usize
where
    E: FnMut(&str, &str, &Value, &str, i64) -> RoutineResult<(String, String)>,
{
    let normalized_ws = workspace_id.map(str::trim).filter(|s| !s.is_empty());
    let candidates: Vec<(String, String, String, Value)> = {
        let Ok(list) = routines().lock() else {
            return 0;
        };
        list.iter()
            .filter_map(|rec| {
                if rec.get("enabled").and_then(Value::as_bool) != Some(true) {
                    return None;
                }
                if is_routine_expired(rec, now)
                    || !is_session_open_routine(rec)
                    || !routine_matches_workspace_scope(rec, normalized_ws)
                {
                    return None;
                }
                let aid = rec.get("agentId").and_then(Value::as_str)?.to_string();
                if !crate::agents::is_workspace_allowed_for_agent_places(
                    &aid,
                    normalized_ws,
                    rec.get("workspaceId").and_then(Value::as_str),
                ) {
                    return None;
                }
                let rid = rec.get("id").and_then(Value::as_str)?.to_string();
                let quota_held = rec
                    .get("quotaHoldUntilMs")
                    .and_then(Value::as_i64)
                    .is_some_and(|until| until > now);
                if !agent_allows_scheduling(&aid) || is_routine_currently_running(rec) || quota_held {
                    return None;
                }
                let cooldown_key = session_open_cooldown_key(&rid, normalized_ws);
                let persisted_last = rec.get("lastRunAtUnixMs").and_then(Value::as_i64);
                let (mem_last, other_scope_ran_in_session) = last_event_trigger_map()
                    .lock()
                    .ok()
                    .map(|m| {
                        let hit = m.get(&cooldown_key).copied();
                        let is_global_routine = rec
                            .get("workspaceId")
                            .and_then(Value::as_str)
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .is_none();
                        let other = normalized_ws.is_some()
                            && is_global_routine
                            && hit.is_none()
                            && m.keys().any(|k| k.starts_with(&format!("{rid}::")));
                        (hit, other)
                    })
                    .unwrap_or((None, false));
                let effective_persisted = if other_scope_ran_in_session {
                    None
                } else {
                    persisted_last
                };
                let latest = match (effective_persisted, mem_last) {
                    (Some(a), Some(b)) => Some(a.max(b)),
                    (a, b) => a.or(b),
                };
                if let Some(prev) = latest {
                    if now.saturating_sub(prev) < SESSION_OPEN_MIN_COOLDOWN_MS {
                        return None;
                    }
                }
                let mut exec_rec = rec.clone();
                if let Some(ws) = normalized_ws {
                    let has_ws = exec_rec
                        .get("workspaceId")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .is_some_and(|s| !s.is_empty());
                    if !has_ws {
                        exec_rec["workspaceId"] = json!(ws);
                    }
                }
                Some((aid, rid, cooldown_key, exec_rec))
            })
            .collect()
    };

    let mut triggered = 0usize;
    for (agent_id, routine_id, cooldown_key, record) in candidates {
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.insert(cooldown_key, now);
        }
        if execute_fn(&agent_id, &routine_id, &record, "on_session_open", 0).is_ok() {
            triggered += 1;
        }
    }
    triggered
}

pub fn trigger_session_open_routines_for_workspace_at(
    workspace_id: Option<&str>,
    now: i64,
) -> usize {
    if !crate::persist::stores_initialized() {
        return 0;
    }
    trigger_session_open_routines_with(
        workspace_id,
        now,
        |agent_id, routine_id, record, trigger_kind, attempt| {
            if let Ok(mut in_flight) = in_flight_routines().lock() {
                if !in_flight.insert(routine_id.to_string()) {
                    return Err(invalid("Routine already in flight."));
                }
            }
            match execute_routine_record_with_meta(
                agent_id,
                routine_id,
                record,
                trigger_kind,
                attempt,
            ) {
                Ok(res) => Ok(res),
                Err(err) => {
                    if let Ok(mut in_flight) = in_flight_routines().lock() {
                        in_flight.remove(routine_id);
                    }
                    Err(err)
                }
            }
        },
    )
}

pub fn trigger_session_open_routines_for_workspace(workspace_id: Option<&str>) -> usize {
    trigger_session_open_routines_for_workspace_at(workspace_id, now_ms())
}

pub fn trigger_session_open_routines_at(now: i64) -> usize {
    trigger_session_open_routines_for_workspace_at(None, now)
}

pub fn trigger_session_open_routines() -> usize {
    trigger_session_open_routines_at(now_ms())
}

pub fn ensure_starter_routine_for_posture(
    agent_id: &str,
    agent_name: &str,
    posture: &str,
    workspace_id: Option<&str>,
) {
    let aid = agent_id.trim();
    if aid.is_empty() || !crate::persist::stores_initialized() {
        return;
    }
    let clean_posture = posture.trim();
    if matches!(clean_posture, "proactive" | "autonomous") {
        let matched_template = crate::persist::get_agent_provenance(aid)
            .template_id
            .as_deref()
            .and_then(crate::agent_templates::find_agent_template)
            .or_else(|| {
                let clean_name = agent_name.trim();
                crate::agent_templates::AGENT_TEMPLATES.iter().find(|tpl| {
                    tpl.id == aid
                        || (!clean_name.is_empty() && tpl.name.eq_ignore_ascii_case(clean_name))
                })
            });
        if matched_template.is_some_and(|tpl| {
            !tpl.suggested_routines
                .iter()
                .any(|sr| sr.routine_mode == "look_around")
        }) {
            return;
        }
    }
    let resolved_ws: Value = workspace_id
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .and_then(|raw| {
            if is_uuid(raw) {
                return Some(json!(raw));
            }
            let raw_path = Path::new(raw);
            let raw_canon = raw_path.canonicalize().ok();
            for ws in crate::persist::list_workspaces_snapshot() {
                if ws.id == raw || ws.display_name.eq_ignore_ascii_case(raw) {
                    return Some(json!(ws.id));
                }
                if let Some(mapped) = crate::persist::workspace_path(&ws.id) {
                    let mapped_pb = PathBuf::from(&mapped);
                    if mapped == raw
                        || raw_canon
                            .as_ref()
                            .zip(mapped_pb.canonicalize().ok())
                            .is_some_and(|(a, b)| a == &b)
                    {
                        return Some(json!(ws.id));
                    }
                }
            }
            None
        })
        .unwrap_or(Value::Null);

    let mut changed = false;
    {
        let Ok(mut list) = routines().lock() else {
            return;
        };
        if matches!(clean_posture, "proactive" | "autonomous") {
            let has_enabled_look_around = list.iter().any(|rec| {
                owned_by(rec, aid)
                    && rec.get("enabled").and_then(Value::as_bool) == Some(true)
                    && effective_routine_mode(rec) == "look_around"
            });
            if has_enabled_look_around {
                return;
            }
            let now = now_ms();
            if let Some(disabled_starter) = list.iter_mut().find(|rec| {
                owned_by(rec, aid)
                    && rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && rec.get("enabled").and_then(Value::as_bool) != Some(true)
            }) {
                disabled_starter["enabled"] = json!(true);
                disabled_starter["nextRunAtUnixMs"] =
                    json!(next_run_after(&disabled_starter["cadence"], now));
                if disabled_starter
                    .get("workspaceId")
                    .and_then(Value::as_str)
                    .is_none()
                    && !resolved_ws.is_null()
                {
                    disabled_starter["workspaceId"] = resolved_ws;
                }
                changed = true;
            } else if ensure_capacity(&list, aid).is_ok() {
                let clean_name = agent_name.trim();
                let base_title = if clean_name.is_empty() {
                    "Proactive Look-Around".to_string()
                } else {
                    format!("{clean_name} — Proactive Look-Around")
                };
                let mut candidate_name: String = base_title.chars().take(MAX_NAME_CHARS).collect();
                let mut suffix = 2usize;
                while ensure_name_free(&list, aid, &candidate_name, None).is_err() {
                    let tag = format!(" ({suffix})");
                    let head_len = MAX_NAME_CHARS.saturating_sub(tag.chars().count());
                    candidate_name =
                        format!("{}{tag}", base_title.chars().take(head_len).collect::<String>());
                    suffix += 1;
                }
                let cadence = json!({ "kind": "interval", "seconds": 3600 });
                let record = json!({
                    "id": Uuid::new_v4().to_string(),
                    "agentId": aid,
                    "name": candidate_name,
                    "prompt": "Perform a read-only look-around sweep of the workspace for open workspace specs or tasks, failing checks, hygiene issues, or actionable next steps. Check kite_memory(action=\"search_project\") before broad scans and track last inspected commits/items via kite_routine KV notepad (notepad_get/notepad_set). Keep existing pending suggestions accurate with kite_agent_suggest (update stale items, resolve completed work, or delete obsolete duplicates without dismiss), emit :::suggestion blocks for new concrete improvements, or reply HEARTBEAT_OK if nothing needs attention.",
                    "cadence": cadence,
                    "triggerType": "schedule",
                    "missedRunPolicy": "skip",
                    "maxRetries": 0,
                    "outputActions": ["notify_desktop"],
                    "notifyTeammateId": Value::Null,
                    "precheckCommand": Value::Null,
                    "precheckExpect": "zero",
                    "oneShot": false,
                    "deadlineUnixMs": Value::Null,
                    "routineMode": "look_around",
                    "backgroundPreset": Value::Null,
                    "isolationMode": "none",
                    "linkedSkillRefs": [],
                    "commitPolicy": "none",
                    "sensitiveApprovalPolicy": "inherit_strict",
                    "starterPosture": true,
                    "lastRunStatus": Value::Null,
                    "pendingApprovalItemId": Value::Null,
                    "enabled": true,
                    "author": "builder",
                    "workspaceId": resolved_ws,
                    "permissionMode": default_permission_mode_for_agent(Some(aid)),
                    "createdAtUnixMs": now,
                    "nextRunAtUnixMs": next_run_after(&cadence, now),
                    "lastRunAtUnixMs": Value::Null,
                    "lastRunThreadId": Value::Null,
                    "lastError": Value::Null
                });
                list.push(record);
                changed = true;
            }
        } else if clean_posture == "on_demand" {
            for rec in list.iter_mut() {
                if owned_by(rec, aid)
                    && rec.get("starterPosture").and_then(Value::as_bool) == Some(true)
                    && rec.get("enabled").and_then(Value::as_bool) == Some(true)
                {
                    rec["enabled"] = json!(false);
                    changed = true;
                }
            }
        }
    }
    if changed {
        persist();
    }
}

fn enabled_or_active_routine_agent_ids() -> Vec<String> {
    let mut ids: HashSet<String> = active_routine_agent_ids();
    if let Ok(list) = routines().lock() {
        for rec in list.iter() {
            if rec.get("enabled").and_then(Value::as_bool) == Some(true) {
                if let Some(aid) = rec.get("agentId").and_then(Value::as_str).map(str::trim) {
                    if !aid.is_empty() {
                        ids.insert(aid.to_string());
                    }
                }
            }
        }
    }
    let mut sorted: Vec<String> = ids.into_iter().collect();
    sorted.sort();
    sorted
}

pub fn run_hourly_skill_curator_housekeeping_at(now: i64) -> usize {
    if crate::estop::is_estop_active() {
        return 0;
    }
    let prev = LAST_SKILL_CURATOR_HOUSEKEEPING_MS.load(Ordering::Relaxed);
    if prev > 0 && now.saturating_sub(prev) < MS_PER_HOUR {
        return 0;
    }
    let agents_to_curate = enabled_or_active_routine_agent_ids();
    if agents_to_curate.is_empty() {
        return 0;
    }
    if LAST_SKILL_CURATOR_HOUSEKEEPING_MS
        .compare_exchange(prev, now, Ordering::SeqCst, Ordering::Relaxed)
        .is_err()
    {
        return 0;
    }
    let root = crate::agent_mind::agents_root();
    let mut ran = 0usize;
    for aid in agents_to_curate {
        if crate::estop::is_estop_active() {
            break;
        }
        let _ = crate::agent_mind::skills::run_agent_skill_curator_at(&root, &aid, false, false);
        ran += 1;
    }
    ran
}

pub fn start_routine_scheduler() {
    if SCHEDULER_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    tauri::async_runtime::spawn(async move {
        // Wait briefly for initial_state() to finish loading stores before firing session-open routines.
        for _ in 0..50 {
            if crate::persist::stores_initialized() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        if crate::persist::stores_initialized() {
            let startup_now = now_ms();
            let _ = tokio::task::spawn_blocking(move || {
                let _ = trigger_session_open_routines_at(startup_now);
            })
            .await;
        }
        let mut interval = tokio::time::interval(std::time::Duration::from_secs(
            ROUTINE_TICK_INTERVAL_SECS,
        ));
        interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
        // Skip the immediate startup tick so initial state loading finishes before evaluating due routines.
        interval.tick().await;
        loop {
            interval.tick().await;
            let now = now_ms();
            let _ = tokio::task::spawn_blocking(move || {
                let count = tick_due_routines_at(now);
                poll_workspace_git_events(now);
                let _ = run_hourly_skill_curator_housekeeping_at(now);
                let _ = crate::plugin_runtime::scheduler::tick_scheduled_sidecars_at(now);
                count
            })
            .await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(id: &str, agent: &str, name: &str, author: Value) -> Value {
        json!({
            "id": id,
            "agentId": agent,
            "name": name,
            "prompt": "Check the build",
            "cadence": { "kind": "interval", "seconds": 3600 },
            "enabled": true,
            "author": author,
            "workspaceId": null,
            "createdAtUnixMs": 1000,
            "nextRunAtUnixMs": 3601000,
            "lastRunAtUnixMs": null,
            "lastRunThreadId": null,
            "lastError": null
        })
    }

    fn revision_of(snapshot: &Value, agent_id: &str) -> String {
        snapshot["agentRevisions"]
            .as_array()
            .expect("revisions")
            .iter()
            .find(|entry| entry["agentId"] == agent_id)
            .and_then(|entry| entry["revision"].as_str())
            .expect("revision for agent")
            .to_string()
    }

    #[test]
    fn text_validation_trims_and_rejects_empty_or_control_characters() {
        assert_eq!(validate_text("  Morning inbox  ", "Routine name", 160, 1024, false).unwrap(), "Morning inbox");
        assert!(validate_text("   ", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("bad\u{7}name", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("line one\nline two", "Routine name", 160, 1024, false).is_err());
        assert!(validate_text("line one\nline two", "Routine prompt", 64000, 262144, true).is_ok());
        assert!(validate_text(&"x".repeat(161), "Routine name", 160, 1024, false).is_err());
    }

    #[test]
    fn cadence_validation_enforces_interval_floor_and_clock_bounds() {
        let interval = |seconds: Value| json!({ "kind": "interval", "seconds": seconds });
        assert!(validate_cadence(Some(&interval(json!(899)))).is_err());
        assert!(validate_cadence(Some(&interval(json!(900)))).is_ok());
        assert!(validate_cadence(Some(&json!({ "kind": "interval", "seconds": 900, "extra": 1 }))).is_err());

        let clock = |hour: Value, minute: Value, weekdays: Value| {
            json!({ "kind": "clock", "hour": hour, "minute": minute, "weekdays": weekdays })
        };
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), Value::Null))).is_ok());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([2, 3, 4, 5, 6])))).is_ok());
        assert!(validate_cadence(Some(&clock(json!(24), json!(0), Value::Null))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(60), Value::Null))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([3, 2])))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([2, 2])))).is_err());
        assert!(validate_cadence(Some(&clock(json!(9), json!(0), json!([])))).is_err());
        assert!(validate_cadence(Some(&json!({ "kind": "clock", "hour": 9, "minute": 0 }))).is_err());
    }

    #[test]
    fn next_run_uses_interval_offsets_and_utc_clock_slots() {
        let hourly = json!({ "kind": "interval", "seconds": 3600 });
        assert_eq!(next_run_after(&hourly, 1000), 1000 + 3_600_000);

        // 1970-01-01 (Thursday) 00:00 UTC is the epoch origin.
        let daily_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": null });
        assert_eq!(next_run_after(&daily_nine, 0), 9 * MS_PER_HOUR);
        // From 09:00 on a Thursday, the next Thursday slot is seven days later.
        let thursday_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": [5] });
        assert_eq!(next_run_after(&thursday_nine, 9 * MS_PER_HOUR), 7 * MS_PER_DAY + 9 * MS_PER_HOUR);
        // Sunday (1) is three days after the Thursday epoch origin.
        let sunday_nine = json!({ "kind": "clock", "hour": 9, "minute": 0, "weekdays": [1] });
        assert_eq!(next_run_after(&sunday_nine, 0), 3 * MS_PER_DAY + 9 * MS_PER_HOUR);
    }

    #[test]
    fn revision_is_stable_per_agent_content_and_ignores_legacy_author_shape() {
        let legacy = vec![record("r1", "agent-a", "Health", json!({ "kind": "user" }))];
        let current = vec![record("r1", "agent-a", "Health", json!("builder"))];
        let first = agent_revision(&legacy, "agent-a");
        assert_eq!(first.len(), 64);
        assert!(first.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_eq!(first, agent_revision(&current, "agent-a"));
        assert_ne!(first, agent_revision(&current, "agent-b"));

        let renamed = vec![record("r1", "agent-a", "Renamed", json!("builder"))];
        assert_ne!(first, agent_revision(&renamed, "agent-a"));
        assert_eq!(agent_revision(&[], "agent-a"), agent_revision(&[], "agent-a"));
    }

    #[test]
    fn legacy_author_objects_normalize_to_contract_values() {
        assert_eq!(normalize_record(&record("r", "a", "n", json!({ "kind": "agent" })))["author"], "agent");
        assert_eq!(normalize_record(&record("r", "a", "n", json!("agent")))["author"], "agent");
        assert_eq!(normalize_record(&record("r", "a", "n", json!({ "kind": "user" })))["author"], "builder");
    }

    #[test]
    fn only_chat_backed_engines_can_run_a_routine() {
        assert_eq!(chat_provider_for_engine("claude"), Some("claude"));
        assert_eq!(chat_provider_for_engine("claude-code"), Some("claude"));
        assert_eq!(chat_provider_for_engine("codex"), Some("codex"));
        assert_eq!(chat_provider_for_engine("cursor"), Some("cursor"));
        assert_eq!(chat_provider_for_engine("cursor-agent"), Some("cursor"));
        assert_eq!(chat_provider_for_engine("grok"), Some("grok"));
        assert_eq!(chat_provider_for_engine("opencode"), Some("opencode"));
        assert_eq!(chat_provider_for_engine("open-code"), Some("opencode"));
        assert_eq!(chat_provider_for_engine("antigravity"), Some("antigravity"));
        assert_eq!(chat_provider_for_engine("agy"), Some("antigravity"));
        assert_eq!(chat_provider_for_engine("gemini"), Some("gemini"));
        assert_eq!(chat_provider_for_engine("terminal"), None);
        assert_eq!(chat_provider_for_engine("powershell"), None);
    }

    #[test]
    fn permission_mode_validation_defaults_to_full_access_and_rejects_invalid() {
        assert_eq!(validate_permission_mode(None).unwrap(), "fullAccess");
        assert_eq!(validate_permission_mode(Some(&Value::Null)).unwrap(), "fullAccess");
        assert_eq!(validate_permission_mode(Some(&json!("readOnly"))).unwrap(), "readOnly");
        assert_eq!(validate_permission_mode(Some(&json!("auto"))).unwrap(), "auto");
        assert_eq!(validate_permission_mode(Some(&json!("fullAccess"))).unwrap(), "fullAccess");
        assert!(validate_permission_mode(Some(&json!("invalidMode"))).is_err());
    }

    #[test]
    fn routine_scheduler_tick_respects_due_enabled_overlapping_and_scheduling_permission() {
        let agent_ok = "11111111-1111-4111-8111-111111111111";
        let agent_blocked = "22222222-2222-4222-8222-222222222222";
        let now = 10_000_000i64;

        let mut list = vec![
            json!({
                "id": "r-due",
                "agentId": agent_ok,
                "name": "Due",
                "prompt": "Run check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 10_000,
                "nextRunAtUnixMs": now - 5_000_000,
                "permissionMode": "auto"
            }),
            json!({
                "id": "r-disabled",
                "agentId": agent_ok,
                "name": "Disabled",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": false,
                "nextRunAtUnixMs": now - 1000
            }),
            json!({
                "id": "r-future",
                "agentId": agent_ok,
                "name": "Future",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now + 60_000
            }),
            json!({
                "id": "r-disallowed",
                "agentId": agent_blocked,
                "name": "Disallowed",
                "prompt": "Skip",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000
            }),
        ];

        let allowed_fn = |id: &str| id != agent_blocked;
        let running_fn = |record: &Value| record.get("id").and_then(Value::as_str) == Some("r-running");
        let due = select_and_advance_due_routines(&mut list, now, allowed_fn, running_fn);
        assert_eq!(due, vec![(agent_ok.to_string(), "r-due".to_string())]);
        let next_due = list[0]["nextRunAtUnixMs"].as_i64().unwrap();
        assert!(next_due > now, "overdue routine must advance into the future");
        assert_eq!(next_due, now + 900_000);

        // Running again at the same `now` must not re-fire (no catch-up burst).
        let due_again = select_and_advance_due_routines(&mut list, now, allowed_fn, running_fn);
        assert!(due_again.is_empty());
    }

    // Exercises the commands against the Studio store. It only runs when APPDATA points at an isolated
    // directory whose name contains "f5-routines-test", so it never writes to the user's real state.
    // It uses an engine without a chat provider, so no provider process is spawned.
    #[test]
    fn command_lifecycle_runs_against_isolated_store() {
        if !crate::persist::state_path().to_string_lossy().contains("f5-routines-test") {
            eprintln!("skipped: set APPDATA to an isolated directory containing 'f5-routines-test'");
            return;
        }
        let antigravity = "c3333333-3333-4333-8333-333333333333";
        let snapshot = list_routines(None);
        assert_eq!(snapshot["schemaVersion"], 1);
        let revision = revision_of(&snapshot, antigravity);

        let name = format!("F5 probe {}", Uuid::new_v4());
        let created = create_routine(Some(json!({
            "request": {
                "supportedSchemaVersion": 1,
                "agentId": antigravity,
                "expectedRevision": revision,
                "draft": {
                    "name": name,
                    "prompt": "Probe prompt",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": null
                }
            }
        })))
        .expect("create should succeed");
        let created_routine = created["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["name"] == name.as_str())
            .expect("created routine present")
            .clone();
        let routine_id = created_routine["id"].as_str().unwrap().to_string();
        assert_eq!(created_routine["enabled"], true);
        assert_eq!(created_routine["author"], "builder");

        let stale = create_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "expectedRevision": revision,
                "draft": { "name": "Stale", "prompt": "Stale", "cadence": { "kind": "interval", "seconds": 3600 }, "workspaceId": null }
            }
        })))
        .expect_err("stale revision must conflict");
        assert_eq!(stale.code, "routine_conflict");

        let fresh = revision_of(&created, antigravity);
        let updated = update_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": fresh,
                "update": { "name": format!("{name} edited"), "prompt": "Probe prompt", "cadence": { "kind": "clock", "hour": 9, "minute": 0, "weekdays": null }, "workspaceId": null }
            }
        })))
        .expect("update should succeed");
        let edited = updated["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == routine_id.as_str())
            .expect("updated routine present")
            .clone();
        assert_eq!(edited["name"], format!("{name} edited").as_str());

        let paused = set_routine_enabled(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&updated, antigravity),
                "enabled": false
            }
        })))
        .expect("toggle should succeed");
        let paused_routine = paused["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == routine_id.as_str())
            .unwrap()
            .clone();
        assert_eq!(paused_routine["enabled"], false);

        let run_request = Uuid::new_v4().to_string();
        let run_error = run_routine_now(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity),
                "requestId": run_request
            }
        })))
        .expect_err("antigravity has no chat provider");
        assert_eq!(run_error.code, "routine_runtime_unavailable");
        // A failed run releases its request id, so a retry is not reported as pending.
        let retry_error = run_routine_now(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity),
                "requestId": run_request
            }
        })))
        .expect_err("retry still reports the missing provider");
        assert_eq!(retry_error.code, "routine_runtime_unavailable");

        let deleted = delete_routine(Some(json!({
            "request": {
                "agentId": antigravity,
                "routineId": routine_id,
                "expectedRevision": revision_of(&paused, antigravity)
            }
        })))
        .expect("delete should succeed");
        assert_eq!(deleted["deleted"], true);
        let gone = deleted["snapshot"]["routines"]
            .as_array()
            .unwrap()
            .iter()
            .all(|item| item["id"] != routine_id.as_str());
        assert!(gone);
    }

    #[test]
    fn cron_parser_evaluates_5_field_utc_schedules() {
        let sched = parse_cron_expr("15 9 * * 1-5").expect("valid weekday 9:15 cron");
        assert_eq!(sched.minutes, vec![15]);
        assert_eq!(sched.hours, vec![9]);
        assert_eq!(sched.weekdays, vec![1, 2, 3, 4, 5]);
        assert!(parse_cron_expr("invalid cron").is_err());

        // 2026-01-02 09:00:00 UTC (Friday -> dow=5)
        let friday_0900 = 1_767_344_400_000i64;
        let next = next_cron_after("15 9 * * 1-5", friday_0900);
        assert_eq!(next, friday_0900 + 15 * 60_000);

        // Next at */30 minutes
        let next_half = next_cron_after("*/30 * * * *", friday_0900);
        assert_eq!(next_half, friday_0900 + 30 * 60_000);

        // matches_unix_ms checks exact UTC minute match and ignores seconds offset
        assert!(!sched.matches_unix_ms(friday_0900));
        assert!(sched.matches_unix_ms(friday_0900 + 15 * 60_000));
        assert!(sched.matches_unix_ms(friday_0900 + 15 * 60_000 + 42_000));
        // Saturday 09:15 UTC (dow=6) must not match 1-5
        assert!(!sched.matches_unix_ms(friday_0900 + MS_PER_DAY + 15 * 60_000));
    }

    #[test]
    fn routine_runs_sqlite_persistence_debounce_and_backoff_work() {
        assert_eq!(retry_backoff_secs(0), 0);
        assert_eq!(retry_backoff_secs(1), 15);
        assert_eq!(retry_backoff_secs(2), 60);
        assert_eq!(retry_backoff_secs(3), 240);

        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();

        let rec = RoutineRunRecord {
            run_id: "run-1".into(),
            routine_id: "r-1".into(),
            agent_id: "a-1".into(),
            trigger_kind: "on_git_commit".into(),
            status: "succeeded".into(),
            started_at_unix_ms: 1000,
            finished_at_unix_ms: Some(2000),
            thread_id: Some("thread-1".into()),
            summary: Some("Checked commit".into()),
            changed_files_count: 3,
            retry_attempt: 1,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        };
        record_routine_run_in_conn(&conn, &rec).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-1"), None, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0], rec);

        // Validate cron and event cadences in validate_cadence
        assert!(validate_cadence(Some(&json!({ "kind": "cron", "expr": "0 */2 * * *" }))).is_ok());
        assert!(validate_cadence(Some(&json!({
            "kind": "event",
            "eventKind": "on_git_commit",
            "debounceSecs": 45
        })))
        .is_ok());
        assert!(validate_cadence(Some(&json!({
            "kind": "event",
            "eventKind": "unsupported_event"
        })))
        .is_err());
    }

    #[test]
    fn heartbeat_ok_marks_quiet_archives_thread_and_skips_notifications() {
        assert!(is_heartbeat_ok("HEARTBEAT_OK"));
        assert!(is_heartbeat_ok("  heartbeat_ok.\n"));
        assert!(is_heartbeat_ok("HEARTBEAT_OK -"));
        assert!(!is_heartbeat_ok("HEARTBEAT_OK: 2 failing tests"));
        assert!(!is_heartbeat_ok("Found error before HEARTBEAT_OK"));
        assert!(!is_heartbeat_ok("   "));

        let routine = json!({
            "id": "r-hb-1",
            "agentId": "a-hb-1",
            "name": "Nightly Health",
            "outputActions": ["notify_desktop", "announce_via_argos"],
        });
        let mut recorded: Vec<RoutineRunRecord> = Vec::new();
        let mut archived: Vec<(String, i64)> = Vec::new();
        let mut actions_called = 0usize;

        let clean = finalize_routine_turn_outcome_with(
            "a-hb-1",
            "r-hb-1",
            &routine,
            "schedule",
            "run-hb-1",
            "th-hb-1",
            1_000,
            0,
            true,
            "  heartbeat_ok! ",
            None,
            None,
            |rec| recorded.push(rec.clone()),
            |tid, ts| archived.push((tid.to_string(), ts)),
            |_summary, _failed| actions_called += 1,
        );
        assert!(clean);
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].status, "quiet");
        assert_eq!(recorded[0].summary.as_deref(), Some("HEARTBEAT_OK"));
        assert!(recorded[0].finished_at_unix_ms.is_some());
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].0, "th-hb-1");
        assert_eq!(actions_called, 0, "HEARTBEAT_OK must suppress output actions and notifications");

        // Non-heartbeat success records "succeeded" and fires output actions
        let mut recorded_ok: Vec<RoutineRunRecord> = Vec::new();
        let mut archived_ok = 0usize;
        let mut action_summaries: Vec<(String, bool)> = Vec::new();
        let ok_res = finalize_routine_turn_outcome_with(
            "a-hb-1",
            "r-hb-1",
            &routine,
            "on_git_commit",
            "run-ok-1",
            "th-ok-1",
            2_000,
            0,
            true,
            "Detected unused export in src/app.ts.",
            None,
            None,
            |rec| recorded_ok.push(rec.clone()),
            |_, _| archived_ok += 1,
            |summary, failed| action_summaries.push((summary.to_string(), failed)),
        );
        assert!(ok_res);
        assert_eq!(recorded_ok[0].status, "succeeded");
        assert_eq!(recorded_ok[0].summary.as_deref(), Some("Detected unused export in src/app.ts."));
        assert_eq!(archived_ok, 0);
        assert_eq!(action_summaries, vec![("Detected unused export in src/app.ts.".to_string(), false)]);
    }

    #[test]
    fn event_trigger_filtering_and_retry_backoff_schedule_work() {
        let rid_commit = format!("r-evt-commit-{}", Uuid::new_v4());
        let rid_branch = format!("r-evt-branch-{}", Uuid::new_v4());
        let aid = format!("a-evt-{}", Uuid::new_v4());
        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Guard".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_commit,
                "agentId": aid,
                "name": "Commit Watcher",
                "prompt": "Check commit",
                "cadence": { "kind": "event", "eventKind": "on_git_commit", "debounceSecs": 30 },
                "maxRetries": 2,
                "enabled": true,
            }));
            list.push(json!({
                "id": rid_branch,
                "agentId": aid,
                "name": "Branch Watcher",
                "prompt": "Check branch",
                "cadence": { "kind": "event", "eventKind": "on_branch_change", "debounceSecs": 30 },
                "maxRetries": 0,
                "enabled": true,
            }));
        }

        let mut sleeps: Vec<u64> = Vec::new();
        let mut attempts: Vec<i64> = Vec::new();
        let res = dispatch_routine_event_with(
            "on_git_commit",
            &json!({ "workspaceId": "ws-1" }),
            50_000,
            0,
            |_aid, rid, _rec, kind, attempt| {
                assert_eq!(rid, rid_commit);
                assert_eq!(kind, "on_git_commit");
                attempts.push(attempt);
                if attempt < 2 {
                    Err(RoutineCommandError::new("routine_run_failed", "transient"))
                } else {
                    Ok(("th-retried".into(), "run-retried".into()))
                }
            },
            |secs| sleeps.push(secs),
            |_| {},
        )
        .expect("event dispatch should succeed");

        assert_eq!(attempts, vec![0, 1, 2]);
        assert_eq!(sleeps, vec![15, 60]);
        assert_eq!(res["triggered"].as_array().unwrap().len(), 1);
        assert_eq!(res["triggered"][0]["routineId"], rid_commit);

        // Within debounce window (50_000 + 10_000 < 50_000 + 30_000), same event is skipped
        let mut skipped_records = 0usize;
        let debounced_res = dispatch_routine_event_with(
            "on_git_commit",
            &json!({ "workspaceId": "ws-1" }),
            60_000,
            0,
            |_, _, _, _, _| panic!("debounced routine should not execute"),
            |_| {},
            |_| skipped_records += 1,
        )
        .unwrap();
        assert_eq!(skipped_records, 1);
        assert_eq!(debounced_res["skipped"], json!([rid_commit]));

        // Cleanup test fixtures
        routines().lock().unwrap().retain(|r| {
            let id = r.get("id").and_then(Value::as_str);
            id != Some(rid_commit.as_str()) && id != Some(rid_branch.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
    }

    #[test]
    fn git_snapshot_poller_skips_initial_baseline_and_emits_commit_or_branch_changes() {
        let mut snaps = HashMap::new();
        let ws_dir = PathBuf::from("C:/repo-a");
        let initial = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir.clone(), "abc111".into(), "main".into())],
        );
        assert!(initial.is_empty(), "initial baseline must not emit events");

        let commit_events = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir.clone(), "def222".into(), "main".into())],
        );
        assert_eq!(commit_events.len(), 1);
        assert_eq!(commit_events[0].0, "on_git_commit");
        assert_eq!(commit_events[0].1["head"], "def222");

        let branch_events = evaluate_git_snapshot_transitions(
            &mut snaps,
            vec![("ws-1".into(), ws_dir, "ghi333".into(), "feat/next".into())],
        );
        assert_eq!(branch_events.len(), 1);
        assert_eq!(branch_events[0].0, "on_branch_change");
        assert_eq!(branch_events[0].1["branch"], "feat/next");
    }

    #[test]
    fn toggle_seeded_routine_succeeds_even_when_owner_agent_is_absent() {
        crate::persist::initial_state();
        let seeded_id = crate::persist::SEEDED_HEALTH_CHECK_ROUTINE_ID.to_string();
        let owner_agent_id = Uuid::new_v4().to_string();

        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": seeded_id,
                "agentId": owner_agent_id,
                "name": "Orphaned Owner Toggle Check",
                "prompt": "Check health",
                "cadence": { "kind": "interval", "seconds": 86400 },
                "enabled": true,
                "author": "builder",
                "workspaceId": Value::Null,
                "createdAtUnixMs": 1_700_000_000_000i64,
                "nextRunAtUnixMs": 1_700_086_400_000i64,
            }));
        }

        let snapshot = list_routines(None);
        let rev = revision_of(&snapshot, &owner_agent_id);
        let paused = set_routine_enabled(Some(json!({
            "request": {
                "agentId": owner_agent_id,
                "routineId": seeded_id,
                "expectedRevision": rev,
                "enabled": false
            }
        })))
        .expect("seeded routine UUID must toggle cleanly even if owner agent was deleted");

        let found = paused["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|item| item["id"] == seeded_id.as_str() && item["agentId"] == owner_agent_id.as_str())
            .expect("toggled routine must exist in snapshot");
        assert_eq!(found["enabled"], json!(false));

        routines()
            .lock()
            .unwrap()
            .retain(|item| !(item["id"] == seeded_id.as_str() && item["agentId"] == owner_agent_id.as_str()));
    }

    #[test]
    fn precheck_command_passes_on_zero_and_skips_on_nonzero() {
        let cwd = std::env::temp_dir();
        let ok = run_precheck_command("exit 0", Some(&cwd), Duration::from_secs(5));
        assert!(ok.is_ok(), "exit 0 precheck should pass: {ok:?}");

        let err = run_precheck_command("exit 7", Some(&cwd), Duration::from_secs(5))
            .expect_err("non-zero exit should skip");
        assert_eq!(err.0, 7);
        assert!(err.1.contains("Precheck exited with code 7 (0 tokens used)"));
    }

    #[test]
    fn oneshot_disables_routine_only_on_non_skipped_completion() {
        let mut list = vec![
            json!({
                "id": "r-one",
                "agentId": "a-1",
                "enabled": true,
                "oneShot": true,
            }),
            json!({
                "id": "r-repeat",
                "agentId": "a-1",
                "enabled": true,
                "oneShot": false,
            }),
        ];

        assert!(apply_oneshot_disable_in_list(&mut list, "a-1", "r-one"));
        assert_eq!(list[0]["enabled"], json!(false));
        assert!(!apply_oneshot_disable_in_list(&mut list, "a-1", "r-one"));
        assert!(!apply_oneshot_disable_in_list(&mut list, "a-1", "r-repeat"));
        assert_eq!(list[1]["enabled"], json!(true));
    }

    #[test]
    fn deadline_unix_ms_expires_due_routines_in_scheduler() {
        let now = 20_000_000i64;
        let mut list = vec![
            json!({
                "id": "r-expired",
                "agentId": "a-1",
                "name": "Expired",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000,
                "deadlineUnixMs": now,
            }),
            json!({
                "id": "r-active",
                "agentId": "a-1",
                "name": "Active",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1000,
                "deadlineUnixMs": now + 60_000,
            }),
        ];

        let (due, expired) = select_and_advance_due_routines_with_expired(
            &mut list,
            now,
            |_| true,
            |_| false,
        );

        assert_eq!(due, vec![("a-1".to_string(), "r-active".to_string())]);
        assert_eq!(expired, vec![("a-1".to_string(), "r-expired".to_string())]);
        assert_eq!(list[0]["enabled"], json!(false));
        assert_eq!(list[1]["enabled"], json!(true));
    }

    #[test]
    fn routine_mode_look_around_forces_read_only_and_validation_checks_fields() {
        assert_eq!(validate_routine_mode(None).unwrap(), None);
        assert_eq!(
            validate_routine_mode(Some(&json!("look_around"))).unwrap().as_deref(),
            Some("look_around")
        );
        assert_eq!(
            validate_routine_mode(Some(&json!("watch_pr"))).unwrap().as_deref(),
            Some("watch_pr")
        );
        assert!(validate_routine_mode(Some(&json!("bad_mode"))).is_err());

        assert_eq!(validate_precheck_command(Some(&json!("   "))).unwrap(), None);
        assert_eq!(
            validate_precheck_command(Some(&json!("  git status --porcelain  ")))
                .unwrap()
                .as_deref(),
            Some("git status --porcelain")
        );
        assert!(validate_precheck_command(Some(&json!("line1\nline2"))).is_err());
        assert!(validate_deadline_unix_ms(Some(&json!(0))).is_err());
        assert_eq!(validate_deadline_unix_ms(Some(&json!(1_700_000_000_000i64))).unwrap(), Some(1_700_000_000_000));

        let look_around_routine = json!({
            "routineMode": "look_around",
            "permissionMode": "fullAccess",
            "prompt": "Sweep codebase"
        });
        assert_eq!(effective_permission_mode(&look_around_routine), "fullAccess");
        let compiled = compile_routine_prompt("agent-nonexistent-test", &look_around_routine);
        assert!(compiled.contains("Sweep codebase"));
        assert!(compiled.contains("[Act-First Look-Around & Worktree Inspection]"));

        let ws = std::env::temp_dir().join(format!(
            "kite_routine_odd_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("demo-odd.md"),
            "# Demo ODD\n\n- [ ] Complete routine taste wiring\n\n> \"Evitar banners invasivos.\"\n",
        )
        .unwrap();
        let ws_routine = json!({
            "routineMode": "look_around",
            "workspaceId": ws.to_string_lossy().to_string(),
            "prompt": "Check workspace"
        });
        let compiled_ws = compile_routine_prompt("agent-nonexistent-test", &ws_routine);
        assert!(!compiled_ws.contains("Complete routine taste wiring"));
        assert!(!compiled_ws.contains("Evitar banners invasivos"));
        assert!(compiled_ws.contains("kite_memory(action=\"search_project\""));
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn compile_routine_prompt_injects_learned_guardrails_across_all_modes() {
        use crate::agent_mind::learning::{record_learning_entry_at, NewLearningInput};

        let root = std::env::temp_dir().join(format!(
            "kite_routine_learned_root_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = std::env::temp_dir().join(format!(
            "kite_routine_learned_ws_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("guardrail.md"),
            "# Guardrails\n\n> \"Evitar botones sin token semántico.\"\n",
        )
        .unwrap();

        let agent_id = uuid::Uuid::new_v4().to_string();
        record_learning_entry_at(
            &root,
            &agent_id,
            NewLearningInput {
                text: "Nunca hacer push automático desde rutinas.".to_string(),
                summary: None,
                category: "constraint".to_string(),
                source_kind: "prompt".to_string(),
                source_ref: "thread:t-routine".to_string(),
                workspace_id: None,
                linked_thread_id: Some("t-routine".to_string()),
                status: "active".to_string(),
                confidence: "explicit".to_string(),
                pinned: true,
            },
            1_700_000_000_000,
        )
        .unwrap();

        for mode in ["standard", "watch_pr", "look_around"] {
            let routine = json!({
                "routineMode": mode,
                "workspaceId": ws.to_string_lossy().to_string(),
                "prompt": "Run periodic check"
            });
            let compiled = compile_routine_prompt_with_root_at(&root, &agent_id, &routine);
            assert!(compiled.contains("Run periodic check"), "mode={mode}");
            assert!(
                compiled.contains("kite_memory(action=\"search_project\""),
                "mode={mode} missing pull-first memory pointer"
            );
            assert!(
                !compiled.contains("Evitar botones sin token semántico"),
                "mode={mode} leaked raw ODD dislike into routine prompt"
            );
            assert!(
                !compiled.contains("## Learned Preferences & Guardrails"),
                "mode={mode} duplicated agent guardrails inside routine prompt"
            );
        }

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn legacy_routine_backwards_compat_and_safe_background_validation_and_skills() {
        // Legacy record missing all Wave 3 fields normalizes cleanly without failing.
        let legacy = json!({
            "id": "r-legacy",
            "agentId": "a-legacy",
            "name": "Legacy Routine",
            "prompt": "Check logs",
            "cadence": { "kind": "interval", "seconds": 900 },
            "author": { "kind": "user" }
        });
        let norm = normalize_record(&legacy);
        assert_eq!(norm["author"], json!("builder"));
        assert_eq!(norm["permissionMode"], json!("fullAccess"));
        assert_eq!(norm["linkedSkillRefs"], json!([]));
        assert_eq!(effective_routine_mode(&norm), "standard");
        assert_eq!(effective_isolation_mode(&norm), "none");
        assert_eq!(effective_commit_policy(&norm), "none");

        // safe_background mode validation & preset enforcement
        assert_eq!(
            validate_routine_mode(Some(&json!("safe_background")))
                .unwrap()
                .as_deref(),
            Some("safe_background")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("commit_safety")))
                .unwrap()
                .as_deref(),
            Some("commit_safety")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("reference_cleanup")))
                .unwrap()
                .as_deref(),
            Some("reference_cleanup")
        );
        assert_eq!(
            validate_background_preset(Some(&json!("daily_commits")))
                .unwrap()
                .as_deref(),
            Some("daily_commits")
        );
        assert!(validate_background_preset(Some(&json!("unknown_preset"))).is_err());
        assert!(validate_isolation_mode(Some(&json!("worktree"))).is_ok());
        assert!(validate_isolation_mode(Some(&json!("bad"))).is_err());
        assert!(validate_commit_policy(Some(&json!("local_only_guarded"))).is_ok());
        assert!(validate_commit_policy(Some(&json!("push_always"))).is_err());
        assert!(validate_sensitive_approval_policy(Some(&json!("inherit_strict"))).is_ok());
        assert!(validate_sensitive_approval_policy(Some(&json!("bypass"))).is_err());

        // Deduplicated and capped at 12 skill refs
        let mut refs_input = Vec::new();
        refs_input.push(json!("workspace:clean-a"));
        refs_input.push(json!("workspace:clean-a"));
        for i in 0..15 {
            refs_input.push(json!(format!("workspace:skill-{i}")));
        }
        let validated_refs = validate_linked_skill_refs(Some(&Value::Array(refs_input))).unwrap();
        assert_eq!(validated_refs.len(), 12);
        assert_eq!(validated_refs[0], "workspace:clean-a");

        // commit_safety preserves isolationMode none & commitPolicy none while honoring permissionMode
        let commit_safety_record = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "permissionMode": "fullAccess",
            "isolationMode": "worktree",
            "commitPolicy": "local_only_guarded",
            "prompt": "Audit last commit"
        });
        assert_eq!(effective_permission_mode(&commit_safety_record), "fullAccess");
        assert_eq!(effective_isolation_mode(&commit_safety_record), "none");
        assert_eq!(effective_commit_policy(&commit_safety_record), "none");

        // Write-capable safe_background defaults isolationMode to worktree
        let cleanup_default = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "reference_cleanup",
            "prompt": "Clean docs"
        });
        assert_eq!(effective_isolation_mode(&cleanup_default), "worktree");

        // Skill compilation in compile_routine_prompt_with_root_at respects eligibility
        let root = std::env::temp_dir().join(format!(
            "kite_routine_sb_root_{}",
            uuid::Uuid::new_v4().simple()
        ));
        let ws = std::env::temp_dir().join(format!(
            "kite_routine_sb_ws_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(ws.join(".agents/skills/clean-helper")).unwrap();
        std::fs::create_dir_all(ws.join(".agents/skills/missing-bin-skill")).unwrap();
        std::fs::write(
            ws.join(".agents/skills/clean-helper/SKILL.md"),
            "---\nname: Clean Helper\ndescription: Cleans wording\n---\nAlways verify audit clean.\n",
        )
        .unwrap();
        std::fs::write(
            ws.join(".agents/skills/missing-bin-skill/SKILL.md"),
            "---\nname: Missing Bin\nrequires:\n  bins: [definitely-nonexistent-kite-bin-999]\n---\nShould not appear.\n",
        )
        .unwrap();

        std::fs::create_dir_all(ws.join(".agents/skills/inline-helper")).unwrap();
        std::fs::write(
            ws.join(".agents/skills/inline-helper/SKILL.md"),
            "---\nname: Inline Helper\ndescription: Critical checklist.\nalways-inline: true\n---\nAlways run cargo check before finalizing.\n",
        )
        .unwrap();

        let sb_routine = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "reference_cleanup",
            "isolationMode": "worktree",
            "commitPolicy": "local_only_guarded",
            "linkedSkillRefs": ["workspace:clean-helper", "workspace:inline-helper", "workspace:missing-bin-skill"],
            "workspaceId": ws.to_string_lossy().to_string(),
            "prompt": "Run cleanroom sweep"
        });
        let compiled = compile_routine_prompt_with_root_at(&root, "agent-sb-test", &sb_routine);
        assert!(compiled.contains("Run cleanroom sweep"));
        assert!(compiled.contains("[Safe Background Routine"));
        assert!(compiled.contains("workspace:clean-helper"));
        assert!(compiled.contains("kite_skill(action=\"view\""));
        assert!(!compiled.contains("Always verify audit clean."));
        assert!(compiled.contains("Always run cargo check before finalizing."));
        assert!(!compiled.contains("Should not appear."));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn waiting_approval_settlement_does_not_mark_failed_or_burn_retries_and_sqlite_roundtrips() {
        let settlement = classify_thread_settlement_status(
            "waiting",
            "Paused for sensitive module approval.".to_string(),
            None,
            || String::new(),
        );
        assert!(matches!(
            settlement,
            RoutineTurnSettlement::WaitingApproval { .. }
        ));

        let routine = json!({
            "id": "r-wait-1",
            "agentId": "a-wait-1",
            "name": "Safe Cleanup",
            "pendingApprovalItemId": "item-existing-1",
        });
        let mut recorded = Vec::new();
        let mut meta_updates: Vec<(String, Option<String>, Option<String>)> = Vec::new();
        finalize_waiting_approval_with(
            "a-wait-1",
            "r-wait-1",
            &routine,
            "schedule",
            "run-wait-1",
            "thread-wait-1",
            10_000,
            0,
            "Waiting for Swarm dot approval.",
            2,
            Some("auto/routine-safe-cleanup-1234"),
            Some("C:/repo/.kite/worktrees/routine-safe-cleanup-1234"),
            None,
            |rec| recorded.push(rec.clone()),
            |status, pending_id, err| {
                meta_updates.push((
                    status.to_string(),
                    pending_id.map(ToString::to_string),
                    err.map(ToString::to_string),
                ));
            },
        );
        assert_eq!(recorded.len(), 1);
        assert_eq!(recorded[0].status, "waiting_approval");
        assert!(recorded[0].error.is_none());
        assert_eq!(recorded[0].finished_at_unix_ms, None);
        assert_eq!(recorded[0].retry_attempt, 0);
        assert_eq!(
            recorded[0].approval_item_id.as_deref(),
            Some("item-existing-1")
        );
        assert_eq!(
            recorded[0].worktree_branch.as_deref(),
            Some("auto/routine-safe-cleanup-1234")
        );
        assert_eq!(
            meta_updates,
            vec![(
                "waiting_approval".to_string(),
                Some("item-existing-1".to_string()),
                None
            )]
        );

        // SQLite schema migration + round-trip of new RoutineRunRecord columns
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();

        record_routine_run_in_conn(&conn, &recorded[0]).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-wait-1"), None, 10).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0], recorded[0]);
    }

    #[test]
    fn precheck_expect_supports_nonzero_inversion_and_validation() {
        assert_eq!(validate_precheck_expect(None).unwrap(), "zero");
        assert_eq!(validate_precheck_expect(Some(&json!("zero"))).unwrap(), "zero");
        assert_eq!(
            validate_precheck_expect(Some(&json!("nonzero"))).unwrap(),
            "nonzero"
        );
        assert!(validate_precheck_expect(Some(&json!("invalid"))).is_err());

        let legacy = json!({ "id": "r-pre-1", "agentId": "a-pre-1", "name": "Legacy" });
        assert_eq!(normalize_record(&legacy)["precheckExpect"], json!("zero"));

        let cwd = std::env::temp_dir();
        assert!(
            run_precheck_command_with_expect("exit 1", Some(&cwd), Duration::from_secs(5), "nonzero")
                .is_ok(),
            "nonzero precheck should pass when exit code != 0"
        );
        let skipped =
            run_precheck_command_with_expect("exit 0", Some(&cwd), Duration::from_secs(5), "nonzero")
                .expect_err("nonzero precheck should skip at 0 tokens when exit code == 0");
        assert_eq!(skipped.0, 0);
        assert!(skipped.1.contains("0 tokens used"));
    }

    #[test]
    fn daily_commits_and_commit_safety_prechecks_skip_clean_and_run_on_changes() {
        let dir = std::env::temp_dir().join(format!("kite-routine-git-pre-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let init = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["init"])
            .output()
            .unwrap();
        assert!(init.status.success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(dir.join("README.md"), "base\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());
        let head1 = read_git_head_sha(&dir).unwrap();

        let ws_str = dir.to_string_lossy().to_string();

        // daily_commits skips cleanly when working tree is clean
        let daily_clean = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "daily_commits",
            "isolationMode": "none",
            "commitPolicy": "local_only_guarded",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "workspaceId": ws_str,
        });
        assert_eq!(effective_isolation_mode(&daily_clean), "none");
        let res_clean = evaluate_routine_precheck(&daily_clean, "a-pre", Some(&ws_str))
            .unwrap()
            .expect_err("clean working tree should skip daily_commits at 0 tokens");
        assert_eq!(res_clean.0, 0);

        // Dirty file makes daily_commits precheck pass
        std::fs::write(dir.join("notes.md"), "uncommitted change\n").unwrap();
        let res_dirty = evaluate_routine_precheck(&daily_clean, "a-pre", Some(&ws_str)).unwrap();
        assert!(res_dirty.is_ok(), "dirty working tree must pass daily_commits precheck");

        // Clean tree again for commit_safety fingerprint check
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "notes.md"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "docs: add notes"])
            .output();
        let head2 = read_git_head_sha(&dir).unwrap();
        assert_ne!(head1, head2);

        let commit_safety_unchanged = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "lastPrecheckFingerprint": head2,
            "workspaceId": ws_str,
        });
        let cs_skip = evaluate_routine_precheck(&commit_safety_unchanged, "a-pre", Some(&ws_str))
            .unwrap()
            .expect_err("unchanged clean repo should skip commit_safety at 0 tokens");
        assert_eq!(cs_skip.0, 0);

        let commit_safety_new_head = json!({
            "routineMode": "safe_background",
            "backgroundPreset": "commit_safety",
            "precheckCommand": "git status --porcelain",
            "precheckExpect": "nonzero",
            "lastPrecheckFingerprint": head1,
            "workspaceId": ws_str,
        });
        let cs_pass = evaluate_routine_precheck(&commit_safety_new_head, "a-pre", Some(&ws_str))
            .unwrap()
            .expect("new HEAD SHA should trigger commit_safety");
        assert_eq!(cs_pass.as_deref(), Some(head2.as_str()));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn session_open_trigger_enforces_four_hour_cooldown_and_skips_regular_ticks() {
        crate::persist::initial_state();
        let aid = Uuid::new_v4().to_string();
        let rid_due = Uuid::new_v4().to_string();
        let rid_cooldown = Uuid::new_v4().to_string();
        let now = 1_800_000_000_000i64;

        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "SessionWatcher".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_due,
                "agentId": aid,
                "name": "Session Open Ready",
                "prompt": "Greet and check status",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "enabled": true,
                "lastRunAtUnixMs": now - SESSION_OPEN_MIN_COOLDOWN_MS - 1_000,
                "nextRunAtUnixMs": now - 1_000,
            }));
            list.push(json!({
                "id": rid_cooldown,
                "agentId": aid,
                "name": "Session Open Cooling",
                "prompt": "Wait 4h",
                "cadence": { "kind": "event", "eventKind": "on_session_open" },
                "enabled": true,
                "lastRunAtUnixMs": now - (2 * MS_PER_HOUR),
                "nextRunAtUnixMs": now - 1_000,
            }));
        }

        // Regular clock/interval tick must NOT fire on_session_open routines
        {
            let mut list = routines().lock().unwrap();
            let (due, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                now,
                |_| true,
                |_| false,
            );
            assert!(
                !due.iter().any(|(_, id)| id == &rid_due || id == &rid_cooldown),
                "regular scheduler ticks must skip on_session_open routines: {due:?}"
            );
        }

        let mut fired = Vec::new();
        let count = trigger_session_open_routines_with(None, now, |_aid, rid, _rec, kind, _att| {
            assert_eq!(kind, "on_session_open");
            fired.push(rid.to_string());
            Ok(("th-so".into(), "run-so".into()))
        });
        assert_eq!(count, 1);
        assert_eq!(fired, vec![rid_due.clone()]);

        // Re-running 1 hour later (3h < 4h for rid_cooldown) must stay suppressed by the 4h cooldown
        let mut fired_again = Vec::new();
        let count_again = trigger_session_open_routines_with(
            None,
            now + MS_PER_HOUR,
            |_aid, rid, _rec, _kind, _att| {
                fired_again.push(rid.to_string());
                Ok(("th-so-2".into(), "run-so-2".into()))
            },
        );
        assert_eq!(count_again, 0);
        assert!(fired_again.is_empty());

        // Re-running 2 hours later (4h elapsed for rid_cooldown) fires rid_cooldown while rid_due remains cooling
        let mut fired_after_4h = Vec::new();
        let count_after_4h = trigger_session_open_routines_with(
            None,
            now + (2 * MS_PER_HOUR),
            |_aid, rid, _rec, kind, _att| {
                assert_eq!(kind, "on_session_open");
                fired_after_4h.push(rid.to_string());
                Ok(("th-so-3".into(), "run-so-3".into()))
            },
        );
        assert_eq!(count_after_4h, 1);
        assert_eq!(fired_after_4h, vec![rid_cooldown.clone()]);

        // Cleanup
        routines()
            .lock()
            .unwrap()
            .retain(|r| {
                let id = r.get("id").and_then(Value::as_str);
                id != Some(rid_due.as_str()) && id != Some(rid_cooldown.as_str())
            });
        agents().lock().unwrap().retain(|a| a.id != aid);
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.retain(|k, _| !k.starts_with(&rid_due) && !k.starts_with(&rid_cooldown));
        }
    }

    #[test]
    fn session_open_routines_isolate_cooldown_by_workspace_and_filter_scope() {
        let now = now_ms();
        let aid = Uuid::new_v4().to_string();
        let ws_a = Uuid::new_v4().to_string();
        let ws_b = Uuid::new_v4().to_string();
        let rid_global = Uuid::new_v4().to_string();
        let rid_ws_a = Uuid::new_v4().to_string();

        {
            let mut list = agents().lock().unwrap();
            list.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Scoped Session Open Agent".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 1,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: Vec::new(),
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });
        }
        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid_global,
                "agentId": aid,
                "name": "Global Session Pulse",
                "prompt": "Check global",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "workspaceId": Value::Null,
                "enabled": true,
            }));
            list.push(json!({
                "id": rid_ws_a,
                "agentId": aid,
                "name": "Workspace A Pulse",
                "prompt": "Check ws A",
                "triggerType": "on_session_open",
                "cadence": { "kind": "on_session_open" },
                "workspaceId": ws_a,
                "enabled": true,
            }));
        }

        // Opening Workspace A fires both the global routine and Workspace A's routine
        let mut fired_a = Vec::new();
        let count_a = trigger_session_open_routines_with(
            Some(&ws_a),
            now,
            |_aid, rid, rec, _kind, _att| {
                fired_a.push((
                    rid.to_string(),
                    rec.get("workspaceId").and_then(Value::as_str).map(str::to_string),
                ));
                Ok(("th-a".into(), "run-a".into()))
            },
        );
        assert_eq!(count_a, 2);
        assert!(fired_a.contains(&(rid_global.clone(), Some(ws_a.clone()))));
        assert!(fired_a.contains(&(rid_ws_a.clone(), Some(ws_a.clone()))));

        // Re-opening Workspace A 10 minutes later stays cooled down
        let count_a_repeat = trigger_session_open_routines_with(
            Some(&ws_a),
            now + 600_000,
            |_aid, _rid, _rec, _kind, _att| Ok(("th-a2".into(), "run-a2".into())),
        );
        assert_eq!(count_a_repeat, 0);

        // Opening Workspace B 10 minutes later still fires the global routine (isolated cooldown)
        // while excluding Workspace A's bound routine
        let mut fired_b = Vec::new();
        let count_b = trigger_session_open_routines_with(
            Some(&ws_b),
            now + 600_000,
            |_aid, rid, rec, _kind, _att| {
                fired_b.push((
                    rid.to_string(),
                    rec.get("workspaceId").and_then(Value::as_str).map(str::to_string),
                ));
                Ok(("th-b".into(), "run-b".into()))
            },
        );
        assert_eq!(count_b, 1);
        assert_eq!(fired_b, vec![(rid_global.clone(), Some(ws_b.clone()))]);

        // Cleanup
        routines().lock().unwrap().retain(|r| {
            let id = r.get("id").and_then(Value::as_str);
            id != Some(rid_global.as_str()) && id != Some(rid_ws_a.as_str())
        });
        agents().lock().unwrap().retain(|a| a.id != aid);
        if let Ok(mut map) = last_event_trigger_map().lock() {
            map.retain(|k, _| !k.starts_with(&rid_global) && !k.starts_with(&rid_ws_a));
        }
    }

    #[test]
    fn resolve_routine_cwd_falls_back_to_authorized_roots_and_starter_posture_syncs() {
        crate::persist::initial_state();
        let ws_dir = std::env::temp_dir().join(format!("kite-routine-cwd-{}", Uuid::new_v4()));
        std::fs::create_dir_all(ws_dir.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws_dir.join("odd").join("tasks").join("check.md"),
            "# Check\n\n- [ ] Finish cwd fallback verification\n",
        )
        .unwrap();

        let ws_id = Uuid::new_v4().to_string();
        let aid = Uuid::new_v4().to_string();
        {
            crate::persist::workspaces()
                .lock()
                .unwrap()
                .push(crate::persist::Workspace {
                    id: ws_id.clone(),
                    display_name: "FallbackWS".into(),
                    created_at_unix_ms: 1,
                    last_opened_at_unix_ms: 1,
                    pinned: false,
                    available: true,
                });
            crate::persist::paths()
                .lock()
                .unwrap()
                .insert(ws_id.clone(), ws_dir.to_string_lossy().to_string());
            agents().lock().unwrap().push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "PostureAgent".into(),
                engine: "antigravity".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec!["FallbackWS".into()],
                disabled_plugin_ids: vec![],
                proactive_posture: Some("proactive".into()),
                default_node_id: None,
            });
        }

        // Null or stale workspaceId falls back to agent's authorized workspace root
        let resolved_none = resolve_routine_cwd_for_agent(Some(&aid), None).unwrap();
        assert_eq!(
            resolved_none.canonicalize().unwrap(),
            ws_dir.canonicalize().unwrap()
        );
        let resolved_stale =
            resolve_routine_cwd_for_agent(Some(&aid), Some("nonexistent-stale-id")).unwrap();
        assert_eq!(
            resolved_stale.canonicalize().unwrap(),
            ws_dir.canonicalize().unwrap()
        );

        // ensure_starter_routine_for_posture creates enabled look_around with notify_desktop, disables on on_demand, re-enables on autonomous
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "proactive", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starters: Vec<&Value> = list
                .iter()
                .filter(|r| {
                    owned_by(r, &aid)
                        && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
                })
                .collect();
            assert_eq!(starters.len(), 1);
            assert_eq!(starters[0]["enabled"], json!(true));
            assert_eq!(starters[0]["routineMode"], json!("look_around"));
            assert_eq!(starters[0]["missedRunPolicy"], json!("skip"));
            assert_eq!(starters[0]["outputActions"], json!(["notify_desktop"]));
            assert_eq!(starters[0]["workspaceId"], json!(ws_id));
            let prompt = starters[0]["prompt"].as_str().unwrap();
            assert!(prompt.contains("open workspace specs or tasks"));
            assert!(prompt.contains("search_project"));
            assert!(prompt.contains("notepad_get"));
            assert!(prompt.contains("HEARTBEAT_OK"));
        }

        // Idempotent when already enabled
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "proactive", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let count = list.iter().filter(|r| owned_by(r, &aid)).count();
            assert_eq!(count, 1);
        }

        // Switching to on_demand disables starter cleanly
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "on_demand", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starter = list.iter().find(|r| owned_by(r, &aid)).unwrap();
            assert_eq!(starter["enabled"], json!(false));
        }

        // Switching to autonomous re-enables the disabled starter without duplicating
        ensure_starter_routine_for_posture(&aid, "PostureAgent", "autonomous", Some(&ws_id));
        {
            let list = routines().lock().unwrap();
            let starters: Vec<&Value> = list.iter().filter(|r| owned_by(r, &aid)).collect();
            assert_eq!(starters.len(), 1);
            assert_eq!(starters[0]["enabled"], json!(true));
        }

        // Multi-mode suggestion extraction works across look_around, watch_pr, and safe_background (but not standard)
        let mind_root = std::env::temp_dir().join(format!("kite-routine-sugg-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&mind_root).unwrap();
        for mode in ["look_around", "watch_pr", "safe_background"] {
            let rec = json!({ "routineMode": mode, "workspaceId": ws_id });
            let out = format!(
                ":::suggestion\n{{\"title\": \"Suggestion from {mode}\", \"why\": \"Evidence\", \"ask\": \"Do {mode}\"}}\n:::"
            );
            let added = maybe_extract_routine_suggestions_at(
                &mind_root,
                &aid,
                Some("r-multi"),
                &rec,
                &out,
            );
            assert_eq!(added, 1, "mode={mode} should extract suggestion");
        }
        let standard_rec = json!({ "routineMode": "standard", "workspaceId": ws_id });
        let standard_out = ":::suggestion\n{\"title\": \"Suggestion from standard\", \"why\": \"Evidence\", \"ask\": \"Do standard\"}\n:::";
        let standard_added = maybe_extract_routine_suggestions_at(
            &mind_root,
            &aid,
            Some("r-multi"),
            &standard_rec,
            standard_out,
        );
        assert_eq!(
            standard_added, 0,
            "mode=standard must not passively extract suggestions"
        );
        let store = crate::agent_suggestions::load_suggestions_store_at(&mind_root, &aid);
        assert_eq!(store.suggestions.len(), 3);

        // Cleanup
        routines().lock().unwrap().retain(|r| !owned_by(r, &aid));
        agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_id);
        crate::persist::paths().lock().unwrap().remove(&ws_id);
        let _ = std::fs::remove_dir_all(&ws_dir);
        let _ = std::fs::remove_dir_all(&mind_root);
    }

    #[test]
    fn commit_safety_defers_precheck_fingerprint_until_succeeded_and_update_clears_notify_teammate() {
        crate::persist::initial_state();
        let dir = std::env::temp_dir().join(format!("kite-routine-cs-fp-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let init = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["init"])
            .output()
            .unwrap();
        assert!(init.status.success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(dir.join("README.md"), "base\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());
        let head1 = read_git_head_sha(&dir).unwrap();

        std::fs::write(dir.join("notes.md"), "second commit\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["add", "notes.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&dir)
            .args(["commit", "-m", "docs: second"])
            .output()
            .unwrap()
            .status
            .success());
        let head2 = read_git_head_sha(&dir).unwrap();
        assert_ne!(head1, head2);

        let aid = Uuid::new_v4().to_string();
        let rid = Uuid::new_v4().to_string();
        let ws_str = dir.to_string_lossy().to_string();
        {
            agents().lock().unwrap().push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "SafetyReviewer".into(),
                engine: "unsupported-test-engine".into(),
                purpose: "Test".into(),
                brief: "Test".into(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 99,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: Some(true),
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: vec![],
                place_display_names: vec![],
                disabled_plugin_ids: vec![],
                proactive_posture: None,
                default_node_id: None,
            });
            routines().lock().unwrap().push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Commit Safety Probe",
                "prompt": "Audit commit",
                "cadence": { "kind": "interval", "seconds": 3600 },
                "enabled": true,
                "routineMode": "safe_background",
                "backgroundPreset": "commit_safety",
                "precheckCommand": "git status --porcelain",
                "precheckExpect": "nonzero",
                "lastPrecheckFingerprint": head1,
                "notifyTeammateId": "tm-initial",
                "workspaceId": ws_str,
            }));
        }

        // 1. Failing execute_routine_record_with_meta (unavailable provider) must NOT advance lastPrecheckFingerprint
        let routine_snapshot = routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| is_routine(r, &aid, &rid))
            .unwrap()
            .clone();
        let exec_err = execute_routine_record_with_meta(&aid, &rid, &routine_snapshot, "schedule", 0)
            .expect_err("unsupported test engine should fail before launch");
        assert_eq!(exec_err.code, "routine_runtime_unavailable");
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head1.as_str()),
                "failed execution must not persist new precheck fingerprint"
            );
        }

        // 2. Failed turn finalization must NOT advance lastPrecheckFingerprint
        let failed_res = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-fail",
            "th-fail",
            1_000,
            0,
            false,
            "",
            Some("provider error"),
            Some(&head2),
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(!failed_res);
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head1.as_str()),
                "ok=false outcome must not persist lastPrecheckFingerprint"
            );
        }

        // 3. Succeeded turn finalization (including HEARTBEAT_OK) persists lastPrecheckFingerprint
        let ok_res = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-ok",
            "th-ok",
            2_000,
            0,
            true,
            "HEARTBEAT_OK",
            None,
            Some(&head2),
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(ok_res);
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(
                rec.get("lastPrecheckFingerprint").and_then(Value::as_str),
                Some(head2.as_str()),
                "succeeded outcome must persist lastPrecheckFingerprint"
            );
        }

        // 4. update_routine clears notifyTeammateId on null and empty string
        let snap1 = list_routines(None);
        let rev1 = revision_of(&snap1, &aid);
        let cleared_null = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev1,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notifyTeammateId": Value::Null,
                }
            }
        })))
        .expect("update with null notifyTeammateId should succeed");
        let rec_null = cleared_null["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid.as_str())
            .unwrap();
        assert_eq!(rec_null["notifyTeammateId"], Value::Null);

        let rev2 = revision_of(&cleared_null, &aid);
        let restored = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev2,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notifyTeammateId": "tm-restored",
                }
            }
        })))
        .expect("restore notifyTeammateId should succeed");
        let rev3 = revision_of(&restored, &aid);
        let cleared_empty = update_routine(Some(json!({
            "request": {
                "agentId": aid,
                "routineId": rid,
                "expectedRevision": rev3,
                "update": {
                    "name": "Commit Safety Probe",
                    "prompt": "Audit commit",
                    "cadence": { "kind": "interval", "seconds": 3600 },
                    "workspaceId": Value::Null,
                    "notify_teammate_id": "",
                }
            }
        })))
        .expect("update with empty notify_teammate_id should succeed");
        let rec_empty = cleared_empty["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["id"] == rid.as_str())
            .unwrap();
        assert_eq!(rec_empty["notifyTeammateId"], Value::Null);

        routines().lock().unwrap().retain(|r| !owned_by(r, &aid));
        agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sanitize_routine_notification_summary_strips_markdown_and_suggestions() {
        let raw_markdown_and_directives = concat!(
            "### Resumen del Product Owner\n",
            "- **Contexto**: Revisar [QA Baseline](docs/QA_BASELINE.md) y `scripts/seed.ts`.\n",
            "> Nota importante de WIP 2/2\n\n",
            ":::suggestion {\"title\": \"Sanear correos\", \"why\": \"Acentos\"} :::\n\n",
            ":::suggestion\n",
            "{\"title\": \"Playbooks\", \"why\": \"ODD abierto\"}\n",
            ":::\n\n",
            "```kite-agent-offer\n{\"name\": \"QA Bot\"}\n```\n"
        );
        let stripped = strip_structured_directives_from_text(raw_markdown_and_directives);
        assert!(!stripped.contains(":::suggestion"));
        assert!(!stripped.contains("kite-agent-offer"));
        assert!(stripped.contains("Resumen del Product Owner"));

        let clean = sanitize_routine_notification_summary(
            raw_markdown_and_directives,
            "Roadmap Pulse",
            160,
        );
        assert!(!clean.contains("###"));
        assert!(!clean.contains("**"));
        assert!(!clean.contains(":::suggestion"));
        assert!(clean.contains("QA Baseline"));
        assert!(!clean.contains("docs/QA_BASELINE.md"));
        assert!(clean.chars().count() <= 160);

        let suggestions_only = concat!(
            ":::suggestion {\"title\": \"One\"} :::\n",
            ":::suggestion\n{\"title\": \"Two\"}\n:::\n",
            ":::suggestion\n{\"title\": \"Three\"}\n:::"
        );
        assert_eq!(
            sanitize_routine_notification_summary(suggestions_only, "Roadmap Pulse", 160),
            "3 proposals ready to review"
        );

        let one_suggestion = ":::suggestion {\"title\": \"Solo\"} :::";
        assert_eq!(
            sanitize_routine_notification_summary(one_suggestion, "Roadmap Pulse", 160),
            "1 proposal ready to review"
        );

        let long_prose = "palabra ".repeat(40);
        let clamped = sanitize_routine_notification_summary(&long_prose, "Roadmap Pulse", 160);
        assert!(clamped.chars().count() <= 160);
        assert!(clamped.ends_with('…'));
    }

    #[test]
    fn routine_inherits_agent_default_mode_and_syncs_updates() {
        let created = crate::agents::create_agent(Some(json!({
            "name": "Routine Mode Inheritance",
            "engine": "antigravity",
            "brief": "Inherits mode",
            "defaultMode": "acceptEdits"
        })));
        let aid = created["id"].as_str().unwrap().to_string();

        let rec = json!({
            "id": "r-inherit",
            "agentId": aid,
            "name": "Inherit Test",
            "prompt": "Sweep"
        });
        assert_eq!(effective_permission_mode(&rec), "auto");

        // Explicit fullAccess on routine stays fullAccess even for look_around
        let look = json!({
            "id": "r-look",
            "agentId": aid,
            "routineMode": "look_around",
            "permissionMode": "fullAccess",
            "prompt": "Sweep"
        });
        assert_eq!(effective_permission_mode(&look), "fullAccess");

        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        let _ = std::fs::remove_dir_all(crate::agent_mind::agents_root().join(&aid));
    }

    #[test]
    fn routine_notepad_kv_limits_crud_and_path_traversal_guards() {
        let root = std::env::temp_dir().join(format!(
            "kite_routine_notepad_{}",
            Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let aid = "agent-notepad-1";
        let rid = "routine-notepad-1";

        // Path traversal rejected on both agent_id and routine_id
        assert!(routine_notepad_set_at(&root, "../escape", rid, "k", "v").is_err());
        assert!(routine_notepad_set_at(&root, aid, "../escape", "k", "v").is_err());
        assert!(routine_notepad_get_at(&root, "a/b", rid, "k").is_err());
        assert!(routine_notepad_list_at(&root, aid, "r\\bad").is_err());
        assert!(routine_notepad_delete_at(&root, aid, "..", "k").is_err());

        // Missing key returns found=false, value=null cleanly
        let miss = routine_notepad_get_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(miss["found"], json!(false));
        assert_eq!(miss["value"], Value::Null);

        // Set / Get / List / Delete roundtrip under <agent>/routine-notepads/<routine_id>.json
        let set_res = routine_notepad_set_at(&root, aid, rid, "cursor", "sha-123").unwrap();
        assert_eq!(set_res["ok"], json!(true));
        let expected_path = root
            .join(aid)
            .join("routine-notepads")
            .join(format!("{rid}.json"));
        assert!(expected_path.is_file());

        let got = routine_notepad_get_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(got["found"], json!(true));
        assert_eq!(got["value"], json!("sha-123"));

        let listed = routine_notepad_list_at(&root, aid, rid).unwrap();
        assert_eq!(listed["keyCount"], json!(1));
        assert_eq!(listed["entries"]["cursor"], json!("sha-123"));

        let del = routine_notepad_delete_at(&root, aid, rid, "cursor").unwrap();
        assert_eq!(del["deleted"], json!(true));
        assert_eq!(
            routine_notepad_get_at(&root, aid, rid, "cursor").unwrap()["found"],
            json!(false)
        );

        // Enforce MAX_NOTEPAD_KEY_BYTES (16_384) and MAX_NOTEPAD_TOTAL_BYTES (65_536)
        let too_big = "x".repeat(MAX_NOTEPAD_KEY_BYTES + 1);
        assert!(routine_notepad_set_at(&root, aid, rid, "big", &too_big).is_err());

        let exact_chunk = "y".repeat(MAX_NOTEPAD_KEY_BYTES);
        for idx in 0..4 {
            routine_notepad_set_at(&root, aid, rid, &format!("chunk-{idx}"), &exact_chunk)
                .expect("4x16KB should fit within 64KB total budget");
        }
        assert!(
            routine_notepad_set_at(&root, aid, rid, "overflow", "z").is_err(),
            "exceeding MAX_NOTEPAD_TOTAL_BYTES must be rejected"
        );
        // Updating existing key inside full notepad still succeeds if total stays <= 65_536
        let replacement_chunk = "z".repeat(MAX_NOTEPAD_KEY_BYTES);
        assert!(
            routine_notepad_set_at(&root, aid, rid, "chunk-0", &replacement_chunk).is_ok(),
            "updating existing entry within budget must succeed"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn missed_run_policy_handles_skip_and_single_catch_up_within_grace() {
        assert_eq!(validate_missed_run_policy(None).unwrap(), "skip");
        assert_eq!(
            validate_missed_run_policy(Some(&json!("catch_up_once"))).unwrap(),
            "catch_up_once"
        );
        assert!(validate_missed_run_policy(Some(&json!("catch_up_all"))).is_err());
        assert_eq!(validate_missed_run_grace_secs(None).unwrap(), 3600);
        assert_eq!(
            validate_missed_run_grace_secs(Some(&json!(1800))).unwrap(),
            1800
        );

        let now = 50_000_000i64;
        let mut list = vec![
            json!({
                "id": "r-skip-missed",
                "agentId": "a-mr",
                "name": "Skip Missed",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "skip",
                "nextRunAtUnixMs": now - 600_000,
            }),
            json!({
                "id": "r-catchup-within",
                "agentId": "a-mr",
                "name": "CatchUp Within Grace",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 3600,
                "nextRunAtUnixMs": now - 1_800_000,
            }),
            json!({
                "id": "r-catchup-expired",
                "agentId": "a-mr",
                "name": "CatchUp Beyond Grace",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "missedRunPolicy": "catch_up_once",
                "missedRunGraceSecs": 300,
                "nextRunAtUnixMs": now - 1_800_000,
            }),
        ];

        let sel = select_and_advance_due_routines_detailed(&mut list, now, |_| true, |_| false);
        assert_eq!(sel.due, vec![("a-mr".to_string(), "r-catchup-within".to_string())]);
        assert!(sel
            .missed_skipped
            .contains(&("a-mr".to_string(), "r-skip-missed".to_string())));
        assert!(sel
            .missed_skipped
            .contains(&("a-mr".to_string(), "r-catchup-expired".to_string())));

        // Every routine must advance cleanly past `now` so no storm occurs on subsequent ticks.
        for rec in &list {
            assert_eq!(rec["nextRunAtUnixMs"].as_i64(), Some(now + 900_000));
        }
        let sel_next = select_and_advance_due_routines_detailed(&mut list, now, |_| true, |_| false);
        assert!(sel_next.due.is_empty());
        assert!(sel_next.missed_skipped.is_empty());
    }

    #[test]
    fn quota_hold_sets_backoff_on_429_and_skips_ticks_until_elapsed() {
        assert!(is_quota_or_rate_limit_error("HTTP 429 Too Many Requests"));
        assert!(is_quota_or_rate_limit_error("RESOURCE_EXHAUSTED: rate limit exceeded"));
        assert!(!is_quota_or_rate_limit_error("Syntax error in src/main.rs"));

        let aid = format!("a-qh-{}", Uuid::new_v4());
        let rid = format!("r-qh-{}", Uuid::new_v4());
        let base_now = 1_750_000_000_000i64;

        {
            let mut list = routines().lock().unwrap();
            list.push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Quota Hold Test",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": base_now - 1_000,
            }));
        }

        let routine_snapshot = routines()
            .lock()
            .unwrap()
            .iter()
            .find(|r| is_routine(r, &aid, &rid))
            .unwrap()
            .clone();

        let ok = finalize_routine_turn_outcome_with(
            &aid,
            &rid,
            &routine_snapshot,
            "schedule",
            "run-qh-1",
            "th-qh-1",
            base_now,
            0,
            false,
            "",
            Some("RESOURCE_EXHAUSTED (code 429): quota exceeded"),
            None,
            |_| {},
            |_, _| {},
            |_, _| {},
        );
        assert!(!ok);

        let hold_until = {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            rec["quotaHoldUntilMs"]
                .as_i64()
                .expect("quotaHoldUntilMs must be set on 429 failure")
        };
        assert!(hold_until > base_now);

        // While now < hold_until, ticks skip without firing or advancing nextRunAtUnixMs
        {
            let mut list = routines().lock().unwrap();
            let (due_during_hold, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                hold_until - 1_000,
                |_| true,
                |_| false,
            );
            assert!(
                !due_during_hold.iter().any(|(_, id)| id == &rid),
                "routine must skip ticks while under quotaHoldUntilMs"
            );

            // Once hold_until elapses, hold clears and routine becomes eligible again
            let (due_after_hold, _) = select_and_advance_due_routines_with_expired(
                &mut list,
                hold_until,
                |_| true,
                |_| false,
            );
            assert!(due_after_hold.iter().any(|(_, id)| id == &rid));
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["quotaHoldUntilMs"], Value::Null);
        }

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn script_only_mode_executes_with_zero_tokens_and_escalates_only_on_condition() {
        assert_eq!(
            validate_routine_mode(Some(&json!("script_only")))
                .unwrap()
                .as_deref(),
            Some("script_only")
        );
        assert_eq!(
            validate_escalate_on_exit_code(Some(&json!(2))).unwrap(),
            Some(2)
        );
        assert_eq!(
            validate_escalate_pattern(Some(&json!("CRITICAL|PANIC")))
                .unwrap()
                .as_deref(),
            Some("CRITICAL|PANIC")
        );

        let cwd = std::env::temp_dir();
        let (code, stdout, _stderr) =
            run_script_only_command("echo all green", Some(&cwd), Duration::from_secs(5)).unwrap();
        assert_eq!(code, 0);
        assert!(should_escalate_script_result(code, &stdout, "", None, Some("CRITICAL")).is_none());

        // Escalation triggers on non-zero exit code by default, custom exit code, or pattern match
        assert!(should_escalate_script_result(1, "", "", None, None).is_some());
        assert!(should_escalate_script_result(1, "", "", Some(2), None).is_none());
        assert!(should_escalate_script_result(2, "", "", Some(2), None).is_some());
        assert!(
            should_escalate_script_result(0, "WARN: CRITICAL disk full", "", None, Some("CRITICAL"))
                .is_some()
        );

        // Full zero-token execution through execute_routine_record_with_meta using non-LLM engine
        let aid = format!("a-so-{}", Uuid::new_v4());
        let rid = format!("r-so-{}", Uuid::new_v4());
        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Zero Token Probe",
            "prompt": "Handle escalation",
            "routineMode": "script_only",
            "scriptCommand": "echo ok",
            "escalatePattern": "ESCALATE_NOW",
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true,
            "workspaceId": cwd.to_string_lossy().to_string(),
        });
        {
            routines().lock().unwrap().push(routine.clone());
        }

        let (thread_id, run_id) =
            execute_routine_record_with_meta(&aid, &rid, &routine, "schedule", 0)
                .expect("script_only exit 0 without pattern match must succeed at 0 tokens");
        assert!(
            thread_id.is_empty(),
            "zero-token script_only success must not create an LLM chat thread"
        );
        assert!(!run_id.is_empty());
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["lastRunStatus"], json!("succeeded"));
        }

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn estop_guard_blocks_tick_and_run_routine_now() {
        let now = 1_800_000_000_000i64;
        let rid = format!("r-estop-{}", Uuid::new_v4());
        let aid = format!("a-estop-{}", Uuid::new_v4());
        {
            routines().lock().unwrap().push(json!({
                "id": rid,
                "agentId": aid,
                "name": "Estop Probe",
                "prompt": "Check",
                "cadence": { "kind": "interval", "seconds": 900 },
                "enabled": true,
                "nextRunAtUnixMs": now - 1_000,
            }));
        }

        assert_eq!(tick_due_routines_at_with_estop(now, true), 0);
        // Due routine must remain untouched (nextRunAtUnixMs not advanced while E-STOP active)
        {
            let list = routines().lock().unwrap();
            let rec = list.iter().find(|r| is_routine(r, &aid, &rid)).unwrap();
            assert_eq!(rec["nextRunAtUnixMs"], json!(now - 1_000));
        }

        let err = run_routine_now_with_estop(None, true)
            .expect_err("run_routine_now must error when global E-STOP is active");
        assert_eq!(err.code, "estop_active");
        assert_eq!(err.message, ESTOP_ACTIVE_MESSAGE);
        assert!(ensure_not_estopped_with(false).is_ok());

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
    }

    #[test]
    fn resolve_routine_cwd_and_session_open_guard_against_workspaces_outside_places() {
        let suffix = Uuid::new_v4().simple().to_string();
        let aid = format!("a-rt-guard-{suffix}");
        let rid = format!("r-rt-guard-{suffix}");
        let ws_old_id = format!("ws-rt-old-{suffix}");
        let ws_new_id = format!("ws-rt-new-{suffix}");
        let ws_old_dir = std::env::temp_dir().join(format!("kite-rt-old-{suffix}"));
        let ws_new_dir = std::env::temp_dir().join(format!("kite-rt-new-{suffix}"));
        std::fs::create_dir_all(&ws_old_dir).unwrap();
        std::fs::create_dir_all(&ws_new_dir).unwrap();

        {
            let mut wss = crate::persist::workspaces().lock().unwrap();
            wss.push(crate::persist::Workspace {
                id: ws_old_id.clone(),
                display_name: format!("Old RT {suffix}"),
                created_at_unix_ms: 1,
                last_opened_at_unix_ms: 1,
                pinned: false,
                available: true,
            });
            wss.push(crate::persist::Workspace {
                id: ws_new_id.clone(),
                display_name: format!("New RT {suffix}"),
                created_at_unix_ms: 2,
                last_opened_at_unix_ms: 2,
                pinned: false,
                available: true,
            });
            let mut ps = crate::persist::paths().lock().unwrap();
            ps.insert(
                ws_old_id.clone(),
                crate::agents::plain_display_path(&ws_old_dir),
            );
            ps.insert(
                ws_new_id.clone(),
                crate::agents::plain_display_path(&ws_new_dir),
            );
        }

        crate::persist::agents()
            .lock()
            .unwrap()
            .push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Routine Guard Agent".to_string(),
                engine: "claude-code".to_string(),
                purpose: "Test".to_string(),
                brief: "Guarded".to_string(),
                avatar: None,
                created_at_unix_ms: 1,
                pinned: false,
                order: 1,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: None,
                allow_agent_messaging: None,
                default_mode: Some("supervised".to_string()),
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: vec![crate::agents::plain_display_path(&ws_new_dir)],
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });

        let resolved = resolve_routine_cwd_for_agent(Some(&aid), Some(&ws_old_id)).unwrap();
        assert_eq!(
            resolved.canonicalize().unwrap(),
            ws_new_dir.canonicalize().unwrap(),
            "routine CWD must fall back to agent explicit Place rather than stale old workspace"
        );

        routines().lock().unwrap().push(json!({
            "id": rid,
            "agentId": aid,
            "name": "Session Open Guarded",
            "prompt": "Inspect",
            "cadence": { "kind": "on_session_open" },
            "enabled": true,
            "cooldownSecs": 0
        }));

        let mut triggered = Vec::new();
        let skipped = trigger_session_open_routines_with(
            Some(&ws_old_id),
            1_800_000_000_000,
            |_aid, id, _rec, _evt, _attempt| {
                triggered.push(id.to_string());
                Ok((String::new(), String::new()))
            },
        );
        assert_eq!(skipped, 0);
        assert!(triggered.is_empty());

        let allowed = trigger_session_open_routines_with(
            Some(&ws_new_id),
            1_800_000_000_001,
            |_aid, id, _rec, _evt, _attempt| {
                triggered.push(id.to_string());
                Ok((String::new(), String::new()))
            },
        );
        assert_eq!(allowed, 1);
        assert_eq!(triggered, vec![rid.clone()]);

        routines().lock().unwrap().retain(|r| !is_routine(r, &aid, &rid));
        crate::persist::agents().lock().unwrap().retain(|a| a.id != aid);
        crate::persist::workspaces()
            .lock()
            .unwrap()
            .retain(|w| w.id != ws_old_id && w.id != ws_new_id);
        let mut ps = crate::persist::paths().lock().unwrap();
        ps.remove(&ws_old_id);
        ps.remove(&ws_new_id);
        drop(ps);
        let _ = std::fs::remove_dir_all(&ws_old_dir);
        let _ = std::fs::remove_dir_all(&ws_new_dir);
    }

    #[test]
    fn routine_local_commit_settlement_gates_workspace_opt_in_and_main_and_allows_opted_in_feature() {
        let repo = std::env::temp_dir().join(format!("kite-rt-settle-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&repo).unwrap();
        struct Cleanup(std::path::PathBuf);
        impl Drop for Cleanup {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _cleanup = Cleanup(repo.clone());

        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["init", "-b", "main"])
            .output()
            .unwrap()
            .status
            .success());
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["config", "user.email", "test@kite.local"])
            .output();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["config", "user.name", "Kite Test"])
            .output();
        std::fs::write(repo.join("README.md"), "init\n").unwrap();
        let _ = crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["add", "README.md"])
            .output();
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["commit", "-m", "chore: initial"])
            .output()
            .unwrap()
            .status
            .success());

        std::fs::create_dir_all(repo.join("docs")).unwrap();
        std::fs::write(repo.join("docs/daily.md"), "safe update\n").unwrap();

        let routine = json!({
            "id": "r-settle-1",
            "agentId": "a-settle-1",
            "name": "Daily Docs Hygiene",
            "routineMode": "safe_background",
            "permissionMode": "fullAccess",
            "commitPolicy": "local_only_guarded",
            "backgroundPreset": "daily_commits"
        });

        // 1. Protected `main` branch -> parks in waiting_approval with "protected branch" reason, even when workspace opted in.
        let mut items_main = Vec::new();
        let mut runs_main = Vec::new();
        let halt_main = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-main",
            "thread-main",
            1000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            true,
            false,
            |req, _gate_meta| {
                items_main.push(req);
                Some("item-main".to_string())
            },
            |rec| runs_main.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(halt_main);
        assert_eq!(runs_main[0].status, "waiting_approval");
        assert!(runs_main[0].commit_sha.is_none());
        let main_desc = items_main[0].description.as_deref().unwrap_or("");
        assert!(
            main_desc.to_ascii_lowercase().contains("protected branch"),
            "expected protected branch reason, got: {main_desc}"
        );

        // Switch to feature branch `feat/docs-hygiene`.
        assert!(crate::hidden_exec::hidden_command("git")
            .current_dir(&repo)
            .args(["checkout", "-b", "feat/docs-hygiene"])
            .output()
            .unwrap()
            .status
            .success());

        // 2. Workspace NOT opted in -> parks in waiting_approval with "workspace policy" reason.
        let mut items_ws_off = Vec::new();
        let mut runs_ws_off = Vec::new();
        let halt_ws_off = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-ws-off",
            "thread-ws-off",
            2000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            false,
            false,
            |req, _gate_meta| {
                items_ws_off.push(req);
                Some("item-ws-off".to_string())
            },
            |rec| runs_ws_off.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(halt_ws_off);
        assert_eq!(runs_ws_off[0].status, "waiting_approval");
        assert!(runs_ws_off[0].commit_sha.is_none());
        let ws_off_desc = items_ws_off[0].description.as_deref().unwrap_or("");
        assert!(
            ws_off_desc.to_ascii_lowercase().contains("workspace policy"),
            "expected workspace policy reason, got: {ws_off_desc}"
        );

        // 3. Opted-in workspace + fullAccess + feature branch -> commits locally automatically!
        let mut items_ws_on = Vec::new();
        let mut runs_ws_on = Vec::new();
        let halt_ws_on = settle_safe_background_post_run_with(
            "a-settle-1",
            "r-settle-1",
            &routine,
            "Daily Docs Hygiene",
            "schedule",
            "run-ws-on",
            "thread-ws-on",
            3000,
            0,
            "Updated docs.",
            Some("daily_commits"),
            "local_only_guarded",
            None,
            &repo,
            None,
            None,
            Some("antigravity"),
            None,
            true,
            false,
            |req, _gate_meta| {
                items_ws_on.push(req);
                Some("item-ws-on".to_string())
            },
            |rec| runs_ws_on.push(rec.clone()),
            |_s, _p, _e| {},
            |_sum, _f| {},
        );
        assert!(!halt_ws_on);
        assert!(items_ws_on.is_empty());
        assert_eq!(runs_ws_on[0].status, "succeeded");
        assert!(
            runs_ws_on[0]
                .commit_sha
                .as_deref()
                .is_some_and(|s| !s.is_empty()),
            "expected automatic local commit SHA when opted in on feature branch under fullAccess"
        );
    }

    #[test]
    fn argos_heartbeat_precheck_is_silent_when_nothing_actionable_and_triggers_on_signals() {
        let temp = std::env::temp_dir().join(format!("kite-hb-precheck-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        let db_path = temp.join("kite.sqlite");
        std::fs::create_dir_all(&mind_root).unwrap();

        let empty_signals = collect_argos_heartbeat_signals_at(&mind_root, &db_path, 2_000_000, 1_000_000);
        assert_eq!(empty_signals, ArgosHeartbeatPrecheckSignals::default());
        let skip = evaluate_argos_heartbeat_signals(&empty_signals)
            .expect_err("empty heartbeat must skip silently at 0 tokens");
        assert_eq!(skip.0, 0);
        assert!(skip.1.contains("0 tokens"));

        // 1. Needs You item triggers heartbeat
        let aid = Uuid::new_v4().to_string();
        let _ = crate::agent_items::create_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "title": "Approve release tag",
                "status": "needs_you",
                "question": "Push tag v0.1.128?"
            }),
        )
        .unwrap();
        let s1 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        assert_eq!(s1.needs_you_items, 1);
        assert!(evaluate_argos_heartbeat_signals(&s1).is_ok());

        // 2. Ready mandate triggers heartbeat
        let conn = rusqlite::Connection::open(&db_path).unwrap();
        crate::mandates::ensure_mandates_schema(&conn).unwrap();
        let m = crate::mandates::create_builder_mandate_with_conn(
            &conn,
            crate::mandates::CreateMandateInput {
                title: "Merge ready slice".to_string(),
                scope: "S6 integration".to_string(),
                ..Default::default()
            },
            1000,
        )
        .unwrap();
        crate::mandates::mark_mandate_status_with_conn(
            &conn,
            &m.id,
            crate::mandates::MandateStatus::Ready,
            2000,
        )
        .unwrap();
        drop(conn);

        // 3. Due reminder triggers heartbeat
        crate::background_tasks::create_time_reminder_at(
            &db_path,
            "thread-argos",
            Some(crate::agents::ARGOS_PRIMARY_AGENT_ID),
            "Check nightly run",
            Some("Inspect nightly build"),
            1500,
            Some("now"),
        )
        .unwrap();

        let s_all = collect_argos_heartbeat_signals_at(&mind_root, &db_path, 5000, 0);
        assert_eq!(s_all.needs_you_items, 1);
        assert_eq!(s_all.ready_mandates, 1);
        assert_eq!(s_all.due_reminders, 1);
        assert!(evaluate_argos_heartbeat_signals(&s_all).is_ok());

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn tick_due_routines_at_fires_due_time_reminders() {
        let owner = format!("owner-tick-rem-{}", Uuid::new_v4().simple());
        let due_ms = 1_800_000_000_000_i64;
        let created = crate::background_tasks::create_time_reminder(
            &owner,
            Some(crate::agents::ARGOS_PRIMARY_AGENT_ID),
            "Scheduler tick reminder",
            Some("Check build status"),
            due_ms,
            Some("digest"),
        )
        .expect("create time reminder");
        assert_eq!(created.status, "pending");

        // Before due time: reminder remains pending.
        tick_due_routines_at(due_ms - 1_000);
        let pending = crate::background_tasks::list_reminders(Some(&owner), Some("pending"))
            .expect("list pending reminders");
        assert_eq!(pending.len(), 1);
        assert_eq!(pending[0].id, created.id);

        // At due time: tick_due_routines_at evaluates and triggers the due reminder.
        tick_due_routines_at(due_ms);
        let triggered = crate::background_tasks::list_reminders(Some(&owner), Some("triggered"))
            .expect("list triggered reminders");
        assert_eq!(
            triggered.len(),
            1,
            "due time reminder must fire automatically during tick_due_routines_at"
        );
        assert_eq!(triggered[0].id, created.id);
        assert_eq!(triggered[0].triggered_at_unix_ms, Some(due_ms));
        assert_eq!(triggered[0].delivered_tier.as_deref(), Some("digest"));
    }

    #[test]
    fn watermarked_precheck_skips_unchanged_pending_items_and_retriggers_on_update() {
        let temp = std::env::temp_dir().join(format!("kite-wm-precheck-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        let db_path = temp.join("kite.sqlite");
        std::fs::create_dir_all(&mind_root).unwrap();

        let aid = Uuid::new_v4().to_string();
        let created = crate::agent_items::create_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "title": "Approve release tag",
                "status": "needs_you",
                "question": "Push tag v0.1.129?"
            }),
        )
        .unwrap();
        let item_id = created["item"]["id"].as_str().unwrap().to_string();

        let s1 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let fp1 = evaluate_argos_heartbeat_signals_with_watermark(&s1, None)
            .expect("first tick with new item must trigger")
            .expect("fingerprint must be populated");

        // Second tick with unchanged pending items must skip at 0 tokens.
        let s2 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let skipped = evaluate_argos_heartbeat_signals_with_watermark(&s2, Some(&fp1))
            .expect_err("unchanged watermark must skip at 0 tokens");
        assert_eq!(skipped.0, 0);
        assert!(skipped.1.contains("watermark unchanged"));

        // Updating the item changes updatedAt and must produce a new fingerprint.
        let _ = crate::agent_items::update_agent_work_item_at(
            &mind_root,
            &json!({
                "agentId": aid,
                "id": item_id,
                "title": "Approve release tag (updated)"
            }),
        )
        .unwrap();
        let s3 = collect_argos_heartbeat_signals_at(&mind_root, &db_path, i64::MAX / 2, 0);
        let fp3 = evaluate_argos_heartbeat_signals_with_watermark(&s3, Some(&fp1))
            .expect("updated pending item must re-trigger")
            .expect("new fingerprint must be populated");
        assert_ne!(fp1, fp3);

        // Per-agent look_around pending-items watermark must also stay deterministic.
        let wm_a = compute_pending_items_watermark_at(&mind_root, &aid, None);
        let wm_b = compute_pending_items_watermark_at(&mind_root, &aid, None);
        assert_eq!(wm_a, wm_b);

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn archive_quiet_routine_thread_marks_archived_ephemeral_and_emits_host_event() {
        let tid = format!("th-quiet-routine-{}", Uuid::new_v4().simple());
        {
            let mut threads = crate::persist::threads().lock().unwrap();
            threads.push(json!({
                "id": tid,
                "title": "Routine: Heartbeat",
                "routineId": "rt-hb-1",
                "archived": false,
                "ephemeral": false,
            }));
        }

        let before_events = crate::host_events::headless_event_count();
        archive_quiet_routine_thread(&tid, 1_800_000_000_123);
        let after_events = crate::host_events::headless_event_count();
        assert!(
            after_events > before_events,
            "archiving quiet routine thread must emit host_events refresh"
        );

        {
            let mut threads = crate::persist::threads().lock().unwrap();
            let stored = threads
                .iter()
                .find(|t| t.get("id").and_then(Value::as_str) == Some(tid.as_str()))
                .expect("archived thread present");
            assert_eq!(stored["archived"], json!(true));
            assert_eq!(stored["archivedAtUnixMs"], json!(1_800_000_000_123_i64));
            assert_eq!(stored["ephemeral"], json!(true));
            threads.retain(|t| t.get("id").and_then(Value::as_str) != Some(tid.as_str()));
        }
    }

    #[test]
    fn routine_circuit_breaker_trips_at_three_failures_and_records_needs_you() {
        let temp = std::env::temp_dir().join(format!("kite-cb-{}", Uuid::new_v4()));
        let mind_root = temp.join("agents");
        std::fs::create_dir_all(&mind_root).unwrap();

        let aid = Uuid::new_v4().to_string();
        let rid = format!("rt-cb-{}", Uuid::new_v4().simple());
        let mut record = json!({
            "id": rid,
            "agentId": aid,
            "name": "Nightly Hygiene",
            "enabled": true,
            "nextRunAtUnixMs": 1_800_000_000_000_i64,
        });

        let r1 = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(r1.consecutive_failures, 1);
        assert!(!r1.tripped);
        assert_eq!(record["enabled"], json!(true));

        let r2 = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(r2.consecutive_failures, 2);
        assert!(!r2.tripped);

        // Success resets consecutive failures counter.
        let ok_res = apply_routine_circuit_breaker_in_record(
            &mut record,
            true,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(ok_res.consecutive_failures, 0);
        assert!(!ok_res.tripped);

        // Three consecutive failures trip the circuit breaker and pause the routine.
        for _ in 0..2 {
            let step = apply_routine_circuit_breaker_in_record(
                &mut record,
                false,
                ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
            );
            assert!(!step.tripped);
        }
        let tripped = apply_routine_circuit_breaker_in_record(
            &mut record,
            false,
            ROUTINE_CIRCUIT_BREAKER_THRESHOLD,
        );
        assert_eq!(tripped.consecutive_failures, 3);
        assert!(tripped.tripped);
        assert_eq!(record["enabled"], json!(false));
        assert_eq!(record["pausedReason"], json!("circuit_breaker"));
        assert!(record["nextRunAtUnixMs"].is_null());

        let item_id = record_routine_circuit_breaker_needs_you_at(
            &mind_root,
            &aid,
            &rid,
            "Nightly Hygiene",
            tripped.consecutive_failures,
            "Command timed out",
        )
        .expect("circuit breaker must create Needs You item");
        let store = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let item = store
            .items
            .iter()
            .find(|i| i.id == item_id)
            .expect("Needs You item persisted");
        assert_eq!(item.status, "needs_you");
        assert_eq!(item.linked_routine_id.as_deref(), Some(rid.as_str()));

        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn routine_shared_hard_budget_pauses_and_trust_ladder_tracks_outcomes() {
        let now = 1_765_000_000_000_i64;
        let mut record = json!({
            "id": "rt-budget-1",
            "agentId": "argos",
            "name": "Autopilot Lint",
            "enabled": true,
            "nextRunAtUnixMs": now + 60_000,
            "budgetPolicy": {
                "maxTokensPerDay": 20000,
                "maxWallSecsPerDay": 300,
                "maxRunsPerDay": 2,
                "circuitBreakerThreshold": 3,
                "requireIdenticalErrorForBreaker": true
            }
        });

        assert_eq!(
            evaluate_routine_hard_budget_in_record(&mut record, now, 5_000),
            crate::autonomy_guard::BudgetCheckResult::Allow
        );
        record_routine_budget_usage_in_record(&mut record, now, 12_000, 120);
        record_routine_budget_usage_in_record(&mut record, now, 5_000, 90);

        let paused = evaluate_routine_hard_budget_in_record(&mut record, now, 1_000);
        assert!(matches!(
            paused,
            crate::autonomy_guard::BudgetCheckResult::PauseBudget { ref limit_kind, .. } if limit_kind == "runs_per_day"
        ));
        assert_eq!(record["enabled"], json!(false));
        assert_eq!(record["pausedReason"], json!("budget_exceeded"));

        // Identical vs distinct error fingerprinting on shared circuit breaker
        let mut cb_rec = json!({ "id": "rt-cb-err", "enabled": true });
        apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Error A 12345"), 3);
        apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Error A 67890"), 3);
        let diff = apply_routine_circuit_breaker_with_error_in_record(&mut cb_rec, false, Some("Different Error B"), 3);
        assert_eq!(diff.consecutive_failures, 1);
        assert!(!diff.tripped);

        // Trust ladder on routine record
        let tr = record_routine_trust_outcome_in_record(
            &mut record,
            crate::autonomy_guard::TrustOutcome::Discard,
        );
        assert!(matches!(tr, crate::autonomy_guard::TrustTransition::Demoted { .. }));
        assert_eq!(record["trustLevel"], json!("audit"));
    }

    #[test]
    fn s1_routine_node_id_null_remains_local_back_compat() {
        // Legacy record missing nodeId normalizes to nodeId: null (local execution).
        let legacy = json!({
            "id": "r-local-legacy",
            "agentId": "a-local-1",
            "name": "Local Legacy",
            "prompt": "Check status",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_legacy = normalize_record(&legacy);
        assert!(norm_legacy["nodeId"].is_null());
        assert_eq!(effective_routine_node_id(&norm_legacy), None);

        // Explicit "local" or whitespace normalizes to None / null.
        let local_alias = json!({
            "id": "r-local-alias",
            "agentId": "a-local-1",
            "name": "Local Alias",
            "prompt": "Check status",
            "nodeId": "  local ",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_alias = normalize_record(&local_alias);
        assert!(norm_alias["nodeId"].is_null());
        assert_eq!(effective_routine_node_id(&norm_alias), None);

        // Remote nodeId is preserved across normalize_record and validation.
        let remote_rec = json!({
            "id": "r-remote-1",
            "agentId": "a-remote-1",
            "name": "Remote Check",
            "prompt": "Check remote repo",
            "nodeId": " vps-prod-1 ",
            "cadence": { "kind": "interval", "seconds": 900 }
        });
        let norm_remote = normalize_record(&remote_rec);
        assert_eq!(norm_remote["nodeId"], json!("vps-prod-1"));
        assert_eq!(
            effective_routine_node_id(&norm_remote).as_deref(),
            Some("vps-prod-1")
        );

        // Local routine without budgetPolicy skips remote/budget branch and keeps RoutineRunRecord.node_id = None.
        let temp = std::env::temp_dir().join(format!("kite-rt-s1-local-{}", Uuid::new_v4().simple()));
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let mut rpc_called = false;
        let gate_res = try_budget_gate_and_remote_dispatch_with(
            "a-local-1",
            "r-local-legacy",
            &norm_legacy,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                rpc_called = true;
                Ok(json!({}))
            },
            |_rec| {},
            |_aid, _scope, _nid, _reason| None,
        );
        assert!(gate_res.is_none(), "local routine should fall through to local execution");
        assert!(!rpc_called);

        // SQLite schema migration adds node_id column safely and round-trips both None and Some.
        let conn = rusqlite::Connection::open_in_memory().unwrap();
        conn.execute_batch(
            "CREATE TABLE routine_runs (
                run_id TEXT PRIMARY KEY,
                routine_id TEXT NOT NULL,
                agent_id TEXT NOT NULL,
                trigger_kind TEXT NOT NULL,
                status TEXT NOT NULL,
                started_at_unix_ms INTEGER NOT NULL,
                finished_at_unix_ms INTEGER,
                thread_id TEXT,
                summary TEXT,
                changed_files_count INTEGER NOT NULL DEFAULT 0,
                retry_attempt INTEGER NOT NULL DEFAULT 0,
                error TEXT
            );",
        )
        .unwrap();
        let local_run = RoutineRunRecord {
            run_id: "run-local-1".into(),
            routine_id: "r-local-legacy".into(),
            agent_id: "a-local-1".into(),
            trigger_kind: "schedule".into(),
            status: "succeeded".into(),
            started_at_unix_ms: 1000,
            finished_at_unix_ms: Some(2000),
            thread_id: Some("th-local-1".into()),
            summary: Some("ok".into()),
            changed_files_count: 0,
            retry_attempt: 0,
            error: None,
            worktree_branch: None,
            worktree_path: None,
            commit_sha: None,
            approval_item_id: None,
            node_id: None,
        };
        record_routine_run_in_conn(&conn, &local_run).unwrap();
        let listed = list_routine_runs_in_conn(&conn, Some("r-local-legacy"), None, 10).unwrap();
        assert_eq!(listed, vec![local_run]);
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn s1_routine_remote_dispatch_routes_to_fake_node_without_local_paths() {
        let temp = std::env::temp_dir().join(format!("kite-rt-s1-remote-{}", Uuid::new_v4().simple()));
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let aid = format!("a-rem-{}", Uuid::new_v4());
        let rid = format!("r-rem-{}", Uuid::new_v4());

        // Include both a clean workspace ID test and local-path fields to confirm zero local paths leak.
        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Nightly VPS Audit",
            "prompt": "Run workspace health check",
            "nodeId": "vps-node-1",
            "workspaceId": "C:\\Users\\PC\\Desktop\\Proyectos\\kite",
            "worktreePath": "/home/local/worktree",
            "workingDirectory": "D:\\secret\\local",
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine.clone());
        }

        let mut captured_calls: Vec<(String, String, Value)> = Vec::new();
        let mut recorded_runs: Vec<RoutineRunRecord> = Vec::new();
        let res = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid,
            &routine,
            "schedule",
            0,
            &budget_store,
            |nid, method, params| {
                captured_calls.push((nid.to_string(), method.to_string(), params));
                Ok(json!({
                    "started": true,
                    "threadId": "th-remote-77",
                    "runId": "run-remote-77",
                    "tokensUsed": 420,
                    "wallTimeSecs": 9
                }))
            },
            |rec| recorded_runs.push(rec.clone()),
            |_aid, _scope, _nid, _reason| None,
        )
        .expect("remote routine should return Some(Result)")
        .expect("remote dispatch should succeed");

        assert_eq!(res, ("th-remote-77".to_string(), "run-remote-77".to_string()));
        assert_eq!(captured_calls.len(), 1);
        assert_eq!(captured_calls[0].0, "vps-node-1");
        assert_eq!(captured_calls[0].1, "routine.run");
        let sent = &captured_calls[0].2;
        assert_eq!(sent["routineId"], json!(rid));
        assert_eq!(sent["name"], json!("Nightly VPS Audit"));
        assert_eq!(sent["prompt"], json!("Run workspace health check"));
        assert!(
            sent["workspaceId"].is_null(),
            "local filesystem path in workspaceId must not leak: {sent}"
        );
        let serialized = sent.to_string();
        assert!(!serialized.contains("C:\\Users\\PC"));
        assert!(!serialized.contains("/home/local/worktree"));
        assert!(!serialized.contains("D:\\secret\\local"));

        // Non-path workspace IDs are preserved in routine.run params.
        let mut clean_routine = routine.clone();
        clean_routine["workspaceId"] = json!("ws-remote-uuid-123");
        let mut clean_params = Value::Null;
        dispatch_routine_to_remote_node_with(
            "vps-node-1",
            &rid,
            &clean_routine,
            |_nid, _method, params| {
                clean_params = params;
                Ok(json!({ "started": true }))
            },
        )
        .unwrap();
        assert_eq!(clean_params["workspaceId"], json!("ws-remote-uuid-123"));

        // Mirrored RoutineRunRecord and budget store usage.
        assert_eq!(recorded_runs.len(), 1);
        assert_eq!(recorded_runs[0].node_id.as_deref(), Some("vps-node-1"));
        assert_eq!(recorded_runs[0].thread_id.as_deref(), Some("th-remote-77"));
        assert_eq!(recorded_runs[0].status, "running");

        let scopes = budget_store.snapshot_all();
        let scope = scopes
            .iter()
            .find(|s| s.scope_key == format!("routine:{rid}"))
            .expect("budget scope recorded");
        assert_eq!(scope.node_id.as_deref(), Some("vps-node-1"));
        assert_eq!(scope.tokens_today, 420);
        assert_eq!(scope.wall_time_secs_today, 9);
        assert_eq!(scope.runs_today, 1);

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(rid.as_str()));
        }
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn s6_routine_budget_and_circuit_breaker_pause_on_trip() {
        let temp = std::env::temp_dir().join(format!("kite-rt-s6-{}", Uuid::new_v4().simple()));
        let mind_root = temp.join("agents");
        let budget_store =
            crate::remote::budgets::BudgetGuardStore::new(temp.join("budgets.json"));
        let aid = format!("a-s6-{}", Uuid::new_v4());

        // 1. Daily token budget trip pauses routine and emits ONE Needs You item.
        let rid_budget = format!("r-s6-budget-{}", Uuid::new_v4());
        let routine_budget = json!({
            "id": rid_budget,
            "agentId": aid,
            "name": "Budgeted Routine",
            "prompt": "Check logs",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 100,
                "maxWallTimeSecs": 600,
                "maxRunsPerDay": 10,
                "circuitBreakerThreshold": 3
            },
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine_budget.clone());
        }

        // First run uses 120 tokens -> exceeds 100-token daily budget and pauses.
        let mut needs_you_ids = Vec::new();
        let first_ok = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid_budget,
            &routine_budget,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                Ok(json!({
                    "started": true,
                    "threadId": "th-b-1",
                    "runId": "run-b-1",
                    "tokensUsed": 120,
                    "wallTimeSecs": 5
                }))
            },
            |_rec| {},
            |a, scope, nid, reason| {
                let id = crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                    &mind_root, a, scope, nid, reason, false,
                );
                if let Some(ref item_id) = id {
                    needs_you_ids.push(item_id.clone());
                }
                id
            },
        )
        .expect("remote branch");
        assert!(first_ok.is_ok());
        assert_eq!(needs_you_ids.len(), 1);

        // Subsequent run is blocked BEFORE RPC dispatch and deduplicates the Needs You item.
        let mut second_rpc_called = false;
        let second_err = try_budget_gate_and_remote_dispatch_with(
            &aid,
            &rid_budget,
            &routine_budget,
            "schedule",
            0,
            &budget_store,
            |_nid, _method, _params| {
                second_rpc_called = true;
                Ok(json!({}))
            },
            |_rec| {},
            |a, scope, nid, reason| {
                crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                    &mind_root, a, scope, nid, reason, false,
                )
            },
        )
        .expect("paused branch")
        .expect_err("second run must be blocked by budget");
        assert!(!second_rpc_called);
        assert_eq!(second_err.code, "routine_budget_exceeded");

        let items_store = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let budget_items: Vec<_> = items_store
            .items
            .iter()
            .filter(|i| {
                i.gate_kind.as_deref() == Some("budget_or_breaker_paused")
                    && i.linked_routine_id.as_deref() == Some(rid_budget.as_str())
            })
            .collect();
        assert_eq!(budget_items.len(), 1, "must emit exactly ONE deduplicated Needs You item");

        // 2. Circuit breaker trips after 3 consecutive identical failures and pauses routine.
        let rid_cb = format!("r-s6-cb-{}", Uuid::new_v4());
        let routine_cb = json!({
            "id": rid_cb,
            "agentId": aid,
            "name": "Flaky Remote Routine",
            "prompt": "Check logs",
            "nodeId": "vps-1",
            "budgetPolicy": {
                "maxTokensPerDay": 500_000,
                "maxWallTimeSecs": 1800,
                "maxRunsPerDay": 24,
                "circuitBreakerThreshold": 3
            },
            "cadence": { "kind": "interval", "seconds": 900 },
            "enabled": true
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(routine_cb.clone());
        }

        for attempt in 1..=3 {
            let err = try_budget_gate_and_remote_dispatch_with(
                &aid,
                &rid_cb,
                &routine_cb,
                "schedule",
                attempt - 1,
                &budget_store,
                |_nid, _method, _params| {
                    Err(format!("SSH tunnel timeout 176562000{attempt}"))
                },
                |_rec| {},
                |a, scope, nid, reason| {
                    crate::remote::budgets::emit_budget_or_breaker_needs_you_at(
                        &mind_root, a, scope, nid, reason, false,
                    )
                },
            )
            .expect("remote branch")
            .expect_err("dispatch error expected");
            if attempt < 3 {
                assert_eq!(err.code, "routine_remote_dispatch_failed");
            } else {
                assert_eq!(err.code, "routine_circuit_breaker_tripped");
            }
        }

        // Verify routine record was paused cleanly in routines() store.
        {
            let list = routines().lock().unwrap();
            let rec_budget = list
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(rid_budget.as_str()))
                .unwrap();
            assert_eq!(rec_budget["enabled"], json!(false));
            assert_eq!(rec_budget["pausedReason"], json!("budget_exceeded"));

            let rec_cb = list
                .iter()
                .find(|r| r.get("id").and_then(Value::as_str) == Some(rid_cb.as_str()))
                .unwrap();
            assert_eq!(rec_cb["enabled"], json!(false));
            assert_eq!(rec_cb["pausedReason"], json!("circuit_breaker"));
        }

        let items_after_cb = crate::agent_items::load_items_store_at(&mind_root, &aid);
        let cb_items: Vec<_> = items_after_cb
            .items
            .iter()
            .filter(|i| {
                i.gate_kind.as_deref() == Some("budget_or_breaker_paused")
                    && i.linked_routine_id.as_deref() == Some(rid_cb.as_str())
            })
            .collect();
        assert_eq!(cb_items.len(), 1, "circuit breaker must emit ONE Needs You item");

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| {
                let id = r.get("id").and_then(Value::as_str);
                id != Some(rid_budget.as_str()) && id != Some(rid_cb.as_str())
            });
        }
        let _ = std::fs::remove_dir_all(&temp);
    }

    struct RestoreAutomationsDisabled;
    impl Drop for RestoreAutomationsDisabled {
        fn drop(&mut self) {
            crate::remote::set_automations_disabled(false);
        }
    }

    #[test]
    fn on_demand_automations_kill_switch_blocks_tick_and_run_routine_now() {
        let _restore = RestoreAutomationsDisabled;
        let aid = format!("a-kill-{}", Uuid::new_v4());
        let rid = format!("r-kill-{}", Uuid::new_v4());
        let now = now_ms();
        let due_routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Local Kill-Switch Routine",
            "prompt": "Check local status",
            "cadence": { "kind": "interval", "seconds": 60 },
            "enabled": true,
            "nextRunAtUnixMs": now - 1000,
        });
        {
            let mut list = routines().lock().unwrap();
            list.push(due_routine);
        }

        crate::remote::set_automations_disabled(true);
        assert_eq!(tick_due_routines_at_with_estop(now, false), 0);
        assert_eq!(tick_due_routines_at(now), 0);

        let rev = agent_revision(&routines().lock().unwrap(), &aid);
        let err = run_routine_now(Some(json!({
            "agentId": aid,
            "routineId": rid,
            "expectedRevision": rev,
            "requestId": Uuid::new_v4().to_string(),
        })))
        .expect_err("run_routine_now must fail closed when automations are disabled");
        assert_eq!(err.code, "automations_disabled");

        crate::remote::set_automations_disabled(false);
        // When re-enabled, local routine is no longer blocked by automations_disabled.
        let local_res = check_routine_automations_enabled();
        assert!(local_res.is_ok());

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(rid.as_str()));
        }
    }

    #[test]
    fn remote_node_automations_policy_blocks_create_update_enable_and_run_but_allows_clear_or_disable() {
        let aid = Uuid::new_v4().to_string();
        {
            let mut roster = agents().lock().unwrap();
            roster.push(crate::persist::AgentProfile {
                id: aid.clone(),
                name: "Policy Test Agent".to_string(),
                engine: "antigravity".to_string(),
                purpose: String::new(),
                brief: String::new(),
                avatar: None,
                created_at_unix_ms: now_ms(),
                pinned: false,
                order: 0,
                memory_budget: None,
                reflection_mode: None,
                allow_agent_scheduling: Some(true),
                allow_agent_messaging: None,
                default_mode: None,
                default_plan: None,
                default_model: None,
                default_provider_options: Vec::new(),
                place_display_names: Vec::new(),
                disabled_plugin_ids: Vec::new(),
                proactive_posture: None,
                default_node_id: None,
            });
        }

        let rev = agent_revision(&routines().lock().unwrap(), &aid);
        let create_err = create_routine(Some(json!({
            "agentId": aid,
            "expectedRevision": rev,
            "draft": {
                "name": "Blocked Remote Routine",
                "prompt": "Should fail closed",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": "unknown-disabled-vps-node"
            }
        })))
        .expect_err("creating routine targeting unknown/disabled node must fail closed");
        assert_eq!(create_err.code, "node_automations_disabled");

        // Local routine (nodeId: None) succeeds.
        let snap = create_routine(Some(json!({
            "agentId": aid,
            "expectedRevision": rev,
            "draft": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 }
            }
        })))
        .expect("local routine without nodeId must succeed");
        let created_id = snap["routines"]
            .as_array()
            .unwrap()
            .iter()
            .find(|r| r["agentId"] == aid && r["name"] == "Local Safe Routine")
            .unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let rev2 = agent_revision(&routines().lock().unwrap(), &aid);

        // Updating to a disabled remote node fails closed.
        let update_err = update_routine(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev2,
            "update": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": "unknown-disabled-vps-node"
            }
        })))
        .expect_err("updating routine to disabled remote node must fail closed");
        assert_eq!(update_err.code, "node_automations_disabled");

        // Simulate an existing routine with a now-disabled remote nodeId.
        {
            let mut list = routines().lock().unwrap();
            if let Some(rec) = list.iter_mut().find(|r| r["id"] == created_id) {
                rec["nodeId"] = json!("unknown-disabled-vps-node");
                rec["enabled"] = json!(false);
            }
        }
        let rev3 = agent_revision(&routines().lock().unwrap(), &aid);

        // Enabling it fails closed.
        let enable_err = set_routine_enabled(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev3,
            "enabled": true
        })))
        .expect_err("enabling routine on disabled remote node must fail closed");
        assert_eq!(enable_err.code, "node_automations_disabled");

        // Disabling it succeeds even with old disabled nodeId.
        set_routine_enabled(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev3,
            "enabled": false
        })))
        .expect("disabling routine with old disabled nodeId must succeed");

        // Running it now fails closed.
        let rev4 = agent_revision(&routines().lock().unwrap(), &aid);
        let run_err = run_routine_now(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev4,
            "requestId": Uuid::new_v4().to_string()
        })))
        .expect_err("running routine on disabled remote node must fail closed");
        assert_eq!(run_err.code, "node_automations_disabled");

        // Clearing nodeId back to None (local) succeeds.
        update_routine(Some(json!({
            "agentId": aid,
            "routineId": created_id,
            "expectedRevision": rev4,
            "update": {
                "name": "Local Safe Routine",
                "prompt": "Runs locally",
                "cadence": { "kind": "interval", "seconds": 900 },
                "nodeId": Value::Null
            }
        })))
        .expect("clearing nodeId back to None must succeed");

        {
            let mut list = routines().lock().unwrap();
            list.retain(|r| r.get("id").and_then(Value::as_str) != Some(created_id.as_str()));
            let mut roster = agents().lock().unwrap();
            roster.retain(|a| a.id != aid);
        }
    }

    #[test]
    fn ensure_starter_routine_skips_templates_without_look_around() {
        crate::persist::initial_state();
        let gs_id = format!("test-gs-{}", Uuid::new_v4().simple());
        let ea_id = format!("test-ea-{}", Uuid::new_v4().simple());

        ensure_starter_routine_for_posture(&gs_id, "Git Steward", "proactive", None);
        ensure_starter_routine_for_posture(&ea_id, "Evolution Architect", "autonomous", None);

        let list = routines().lock().unwrap();
        assert!(
            !list.iter().any(|r| {
                (owned_by(r, &gs_id) || owned_by(r, &ea_id))
                    && r.get("starterPosture").and_then(Value::as_bool) == Some(true)
            }),
            "templates without a look_around suggested routine must not get a starterPosture look_around routine"
        );
    }

    #[test]
    fn non_argos_notify_desktop_routes_through_tier_ledger() {
        crate::persist::initial_state();
        let aid = format!("agent-notify-test-{}", Uuid::new_v4().simple());
        let rid = format!("routine-notify-test-{}", Uuid::new_v4().simple());
        let tid = format!("thread-notify-test-{}", Uuid::new_v4().simple());
        let record_id = format!("agent_proactive_routineDigest_routine_{rid}_{tid}");

        let routine = json!({
            "id": rid,
            "agentId": aid,
            "name": "Repo Sweep",
            "outputActions": ["notify_desktop"],
        });

        dispatch_output_actions(
            &aid,
            &rid,
            &routine,
            Some(&tid),
            "Completed sweep cleanly.",
            false,
            0,
        );

        assert!(
            !crate::persist::notifications()
                .lock()
                .unwrap()
                .iter()
                .any(|n| n.get("id").and_then(Value::as_str) == Some(record_id.as_str())),
            "non-Argos notify_desktop Digest output must not bypass into notifications()"
        );
        assert!(
            crate::notifications::list_notification_tier_ledger(25)
                .iter()
                .any(|entry| {
                    entry.get("id").and_then(Value::as_str) == Some(record_id.as_str())
                        && entry.get("eventKind").and_then(Value::as_str) == Some("routineDigest")
                        && entry.get("effectiveTier").and_then(Value::as_str) == Some("digest")
                        && entry.get("routedToArgos").and_then(Value::as_bool) == Some(true)
                }),
            "non-Argos notify_desktop must record in notification tier ledger"
        );
    }
}
