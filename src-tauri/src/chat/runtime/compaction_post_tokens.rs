//! 3-tier post-compaction token estimation for native provider `/compact` turns.
//!
//! Some native providers (such as Antigravity ACP and Codex `thread/compacted`) complete
//! `/compact` without emitting a fresh post-compaction `usage_update` frame until the next
//! user message. This module resolves an honest, bounded post-compaction `Estimate` so the
//! composer context ring and compaction divider show the new occupancy immediately instead
//! of collapsing to empty (`unknown` / `—`):
//! 1. Tier 1: Exact shrunk provider wire reading (`observed_post_tokens`).
//! 2. Tier 2: Bounded head+tail read of Antigravity's local `transcript_full.jsonl`
//!    (`CHECKPOINT` tokens + Turn-0 static system/tools/rules overhead).
//! 3. Tier 3: Universal fallback from the compaction turn's generated summary
//!    `output_tokens` (captured even on `billing_only` `result.usage` frames).

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};

use serde_json::Value;

const HEAD_SLICE_BYTES: usize = 64 * 1024;
const TAIL_SLICE_BYTES: u64 = 512 * 1024;
const CHECKPOINT_CLOCK_SKEW_MS: i64 = 120_000;

/// Resolves the best available post-compaction active context token count across all
/// three tiers, rejecting `0` or non-shrunk values (`>= 90%` of `tokens_before`).
pub(crate) fn resolve_native_post_compaction_tokens(
    provider: &str,
    provider_session_id: Option<&str>,
    tokens_before: Option<u64>,
    observed_post_tokens: Option<u64>,
    observed_summary_output_tokens: Option<u64>,
    started_at_ms: i64,
) -> Option<u64> {
    resolve_native_post_compaction_tokens_with_source(
        provider,
        provider_session_id,
        tokens_before,
        observed_post_tokens,
        observed_summary_output_tokens,
        started_at_ms,
    )
    .0
}

/// Same as `resolve_native_post_compaction_tokens`, also returning the truthful provenance label
/// (`wire | checkpoint_scan | billing_output | unknown`) for forensic telemetry.
pub(crate) fn resolve_native_post_compaction_tokens_with_source(
    provider: &str,
    provider_session_id: Option<&str>,
    tokens_before: Option<u64>,
    observed_post_tokens: Option<u64>,
    observed_summary_output_tokens: Option<u64>,
    started_at_ms: i64,
) -> (Option<u64>, &'static str) {
    if let Some(exact) = observed_post_tokens.filter(|&n| n > 0) {
        return (Some(exact), "wire");
    }
    if provider.eq_ignore_ascii_case("antigravity") {
        if let Some(sid) = provider_session_id {
            if let Some(home) = resolve_user_home_dir() {
                if let Some(est) = estimate_antigravity_checkpoint_tokens_under(
                    &home,
                    sid,
                    started_at_ms,
                )
                .and_then(|n| accept_shrunk_estimate(n, tokens_before))
                {
                    return (Some(est), "checkpoint_scan");
                }
            }
        }
    }
    if let Some(est) =
        observed_summary_output_tokens.and_then(|n| accept_shrunk_estimate(n, tokens_before))
    {
        return (Some(est), "billing_output");
    }
    (None, "unknown")
}

fn accept_shrunk_estimate(candidate: u64, tokens_before: Option<u64>) -> Option<u64> {
    if candidate == 0 {
        return None;
    }
    match tokens_before.filter(|&b| b > 0) {
        Some(before) if candidate >= before.saturating_mul(9) / 10 => None,
        _ => Some(candidate),
    }
}

fn is_safe_session_id(session_id: &str) -> bool {
    !session_id.is_empty()
        && session_id.len() <= 128
        && session_id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

fn resolve_user_home_dir() -> Option<PathBuf> {
    std::env::var_os("USERPROFILE")
        .or_else(|| std::env::var_os("HOME"))
        .filter(|v| !v.is_empty())
        .map(PathBuf::from)
}

/// Estimates post-compaction context occupancy from an Antigravity session's local
/// `transcript_full.jsonl` (falling back to `transcript.jsonl`) using bounded head+tail
/// reads (`<= 64 KB` head + `<= 512 KB` tail).
pub(crate) fn estimate_antigravity_checkpoint_tokens_under(
    home_dir: &Path,
    provider_session_id: &str,
    started_at_ms: i64,
) -> Option<u64> {
    let sid = provider_session_id.trim();
    if !is_safe_session_id(sid) {
        return None;
    }
    let logs_dir = home_dir
        .join(".gemini")
        .join("antigravity-cli")
        .join("brain")
        .join(sid)
        .join(".system_generated")
        .join("logs");

    for filename in ["transcript_full.jsonl", "transcript.jsonl"] {
        let candidate = logs_dir.join(filename);
        let Ok(meta) = std::fs::symlink_metadata(&candidate) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        if let Some(tokens) = estimate_from_transcript_file(&candidate, started_at_ms) {
            return Some(tokens);
        }
    }
    None
}

fn estimate_from_transcript_file(path: &Path, started_at_ms: i64) -> Option<u64> {
    let mut file = File::open(path).ok()?;
    let file_len = file.metadata().ok()?.len();
    if file_len == 0 {
        return None;
    }

    // 1. Read bounded head slice for Turn-0 static system/tools/rules overhead.
    let head_len = (file_len as usize).min(HEAD_SLICE_BYTES);
    let mut head_buf = vec![0u8; head_len];
    file.read_exact(&mut head_buf).ok()?;
    let head_text = String::from_utf8_lossy(&head_buf);
    let base_overhead = parse_turn0_base_overhead(&head_text);

    // 2. Read bounded tail slice for the newest CHECKPOINT step.
    let tail_len = file_len.min(TAIL_SLICE_BYTES);
    let skip_first_partial = file_len > tail_len;
    file.seek(SeekFrom::End(-(tail_len as i64))).ok()?;
    let mut tail_buf = vec![0u8; tail_len as usize];
    file.read_exact(&mut tail_buf).ok()?;
    let tail_text = String::from_utf8_lossy(&tail_buf);
    let tail_slice = if skip_first_partial {
        tail_text
            .find('\n')
            .map(|idx| &tail_text[idx + 1..])
            .unwrap_or("")
    } else {
        tail_text.as_ref()
    };

    let checkpoint_tokens = parse_latest_checkpoint_tokens(tail_slice, started_at_ms)?;
    Some(base_overhead.saturating_add(checkpoint_tokens))
}

fn parse_turn0_base_overhead(head_text: &str) -> u64 {
    let mut first_user_tokens: Option<u64> = None;
    let mut first_planner_total: Option<u64> = None;

    for line in head_text.lines() {
        let trimmed = line.trim();
        if !trimmed.starts_with('{') || !trimmed.ends_with('}') {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        let kind = obj.get("type").and_then(Value::as_str).unwrap_or("");
        if first_user_tokens.is_none() && kind == "USER_INPUT" {
            let chars = obj
                .get("content")
                .and_then(Value::as_str)
                .map(|s| s.trim().len())
                .unwrap_or(0);
            first_user_tokens = Some(chars_to_tokens(chars));
        } else if first_planner_total.is_none() && kind == "PLANNER_RESPONSE" {
            let input = obj.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
            let cache = obj
                .get("cache_read_tokens")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let total = input.saturating_add(cache);
            if total > 0 {
                first_planner_total = Some(total);
                break;
            }
        }
    }

    match first_planner_total {
        Some(total) => total.saturating_sub(first_user_tokens.unwrap_or(0)),
        None => 0,
    }
}

fn parse_latest_checkpoint_tokens(tail_text: &str, started_at_ms: i64) -> Option<u64> {
    for line in tail_text.lines().rev() {
        let trimmed = line.trim();
        if !trimmed.contains("\"CHECKPOINT\"") {
            continue;
        }
        let Ok(obj) = serde_json::from_str::<Value>(trimmed) else {
            continue;
        };
        if obj.get("type").and_then(Value::as_str) != Some("CHECKPOINT") {
            continue;
        }
        if started_at_ms > 0 {
            if let Some(ts_ms) = obj
                .get("created_at")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_utc_ms)
            {
                if ts_ms < started_at_ms.saturating_sub(CHECKPOINT_CLOCK_SKEW_MS) {
                    return None;
                }
            }
        }
        let out_tok = obj
            .get("output_tokens")
            .and_then(Value::as_u64)
            .unwrap_or(0);
        let content_chars = obj
            .get("content")
            .and_then(Value::as_str)
            .map(|s| s.trim().len())
            .unwrap_or(0);
        let content_est = chars_to_tokens(content_chars);
        let truncated = obj
            .get("truncated_fields")
            .and_then(Value::as_array)
            .is_some_and(|arr| !arr.is_empty());

        let tokens = if !truncated && content_est > 0 {
            out_tok.max(content_est)
        } else if out_tok > 0 {
            out_tok
        } else {
            content_est
        };
        return (tokens > 0).then_some(tokens);
    }
    None
}

fn chars_to_tokens(chars: usize) -> u64 {
    if chars == 0 {
        0
    } else {
        ((chars as u64).saturating_add(3)) / 4
    }
}

/// Minimal dependency-free RFC3339 timestamp parser returning Unix epoch milliseconds.
pub(crate) fn parse_rfc3339_utc_ms(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 20 {
        return None;
    }
    let bytes = s.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' || !matches!(bytes[10], b'T' | b't' | b' ')
        || bytes[13] != b':' || bytes[16] != b':'
    {
        return None;
    }
    let year: i64 = s.get(0..4)?.parse().ok()?;
    let month: u32 = s.get(5..7)?.parse().ok()?;
    let day: u32 = s.get(8..10)?.parse().ok()?;
    let hour: i64 = s.get(11..13)?.parse().ok()?;
    let min: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month)
        || !(1..=31).contains(&day)
        || !(0..=23).contains(&hour)
        || !(0..=59).contains(&min)
        || !(0..=60).contains(&sec)
    {
        return None;
    }

    let mut rest = &s[19..];
    let mut frac_ms: i64 = 0;
    if let Some(after_dot) = rest.strip_prefix('.') {
        let digits_len = after_dot
            .bytes()
            .take_while(|b| b.is_ascii_digit())
            .count();
        let digits = &after_dot[..digits_len];
        let mut padded = [b'0'; 3];
        for (i, b) in digits.bytes().take(3).enumerate() {
            padded[i] = b;
        }
        frac_ms = std::str::from_utf8(&padded).ok()?.parse().ok()?;
        rest = &after_dot[digits_len..];
    }

    let tz_offset_secs: i64 = if rest == "Z" || rest == "z" {
        0
    } else if rest.len() == 6 && matches!(rest.as_bytes()[0], b'+' | b'-') && rest.as_bytes()[3] == b':' {
        let sign = if rest.as_bytes()[0] == b'+' { 1 } else { -1 };
        let tz_h: i64 = rest.get(1..3)?.parse().ok()?;
        let tz_m: i64 = rest.get(4..6)?.parse().ok()?;
        sign * (tz_h * 3600 + tz_m * 60)
    } else {
        return None;
    };

    let days = days_from_civil(year, month, day);
    let secs = days * 86_400 + hour * 3600 + min * 60 + sec - tz_offset_secs;
    Some(secs.saturating_mul(1000).saturating_add(frac_ms))
}

fn days_from_civil(year: i64, month: u32, day: u32) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_rfc3339_utc_and_offset_timestamps() {
        assert_eq!(parse_rfc3339_utc_ms("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(
            parse_rfc3339_utc_ms("2026-12-23T19:06:28Z"),
            Some(1_798_052_788_000)
        );
        assert_eq!(
            parse_rfc3339_utc_ms("2026-12-23T16:06:28.500-03:00"),
            Some(1_798_052_788_500)
        );
        assert_eq!(parse_rfc3339_utc_ms("invalid"), None);
    }

    #[test]
    fn rejects_path_traversal_session_ids() {
        let tmp = std::env::temp_dir().join(format!("kite-cpt-sec-{}", uuid::Uuid::new_v4().simple()));
        assert_eq!(estimate_antigravity_checkpoint_tokens_under(&tmp, "../evil", 0), None);
        assert_eq!(estimate_antigravity_checkpoint_tokens_under(&tmp, "a/b", 0), None);
        assert_eq!(estimate_antigravity_checkpoint_tokens_under(&tmp, "a\\b", 0), None);
    }

    #[test]
    fn estimates_antigravity_checkpoint_plus_turn0_overhead_and_rejects_stale_checkpoints() {
        let tmp = std::env::temp_dir().join(format!("kite-cpt-{}", uuid::Uuid::new_v4().simple()));
        let sid = "092b02e0-10ff-462a-a55d-da77cf15419d";
        let logs = tmp
            .join(".gemini")
            .join("antigravity-cli")
            .join("brain")
            .join(sid)
            .join(".system_generated")
            .join("logs");
        std::fs::create_dir_all(&logs).unwrap();

        let user_prompt = "x".repeat(12_000); // 3_000 tokens
        let summary_content = "s".repeat(40_000); // 10_000 tokens
        let lines = [
            json!({ "type": "USER_INPUT", "content": user_prompt }).to_string(),
            json!({ "type": "PLANNER_RESPONSE", "input_tokens": 34_156, "cache_read_tokens": 0 }).to_string(),
            json!({
                "type": "CHECKPOINT",
                "created_at": "2026-12-23T19:06:28Z",
                "input_tokens": 2_280,
                "cache_read_tokens": 253_828,
                "output_tokens": 4_298,
                "content": summary_content
            })
            .to_string(),
        ]
        .join("\n");
        std::fs::write(logs.join("transcript_full.jsonl"), format!("{lines}\n")).unwrap();

        let started_ms = parse_rfc3339_utc_ms("2026-12-23T19:06:18Z").unwrap();
        let est = estimate_antigravity_checkpoint_tokens_under(&tmp, sid, started_ms);
        // Base overhead: 34_156 - 3_000 = 31_156; checkpoint content: max(4_298, 10_000) = 10_000 -> 41_156.
        assert_eq!(est, Some(41_156));

        // A compaction started 30 minutes later must ignore the older checkpoint.
        let later_started_ms = parse_rfc3339_utc_ms("2026-12-23T19:36:18Z").unwrap();
        assert_eq!(
            estimate_antigravity_checkpoint_tokens_under(&tmp, sid, later_started_ms),
            None
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn enforces_tier_priority_and_shrunk_threshold() {
        // Tier 1 beats everything.
        assert_eq!(
            resolve_native_post_compaction_tokens("codex", None, Some(250_000), Some(38_000), Some(4_200), 0),
            Some(38_000)
        );
        // Tier 3 uses output_tokens when shrunk below 90% of before.
        assert_eq!(
            resolve_native_post_compaction_tokens("codex", None, Some(250_000), None, Some(4_298), 0),
            Some(4_298)
        );
        // Non-shrunk estimate (>= 90% of before) is rejected.
        assert_eq!(
            resolve_native_post_compaction_tokens("codex", None, Some(5_000), None, Some(4_600), 0),
            None
        );
    }
}
