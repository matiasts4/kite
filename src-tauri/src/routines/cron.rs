#![allow(unused_imports)]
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

use super::types::*;
use super::validation::*;
use super::notepad::*;
use super::prompt::*;
use super::precheck::*;
use super::records::*;
use super::execution_launch::*;
use super::circuit_breaker::*;
use super::outcome::*;
use super::post_run::*;
use super::settlement_waiter::*;
use super::execution::*;
use super::runs::*;
use super::commands::*;
use super::scheduler::*;
use super::triggers::*;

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

pub(super) fn parse_cron_field(field: &str, min: u32, max: u32, map_seven_to_zero: bool) -> RoutineResult<Vec<u32>> {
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
pub(super) fn civil_from_days(z: i64) -> (i64, u32, u32) {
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

