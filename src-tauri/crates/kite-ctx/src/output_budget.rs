//! UTF-8 byte-safe inline budgeting, water-filling allocation, and failure-focused Head-Tail folding.

use std::sync::OnceLock;

use regex::Regex;
use serde_json::Value;

use crate::lossless::{minify_blank_lines, strip_ansi};

pub const DEFAULT_INLINE_MAX_BYTES: usize = 8_800;
pub const DEFAULT_LARGE_WINDOW_INLINE_BYTES: usize = 16_384;
pub const GENERAL_HEAD_RATIO: f64 = 0.38;
pub const FAILURE_HEAD_RATIO: f64 = 0.28;

/// Return the default inline byte MTU for a given MCP host client name.
pub fn host_default_inline_mtu(client: &str) -> usize {
    match client.trim().to_ascii_lowercase().as_str() {
        "claude-code" | "claude-desktop" | "codex" | "cursor" => DEFAULT_LARGE_WINDOW_INLINE_BYTES,
        _ => DEFAULT_INLINE_MAX_BYTES,
    }
}

const DEFAULT_PROTECTED_TAIL_LINES: usize = 15;
const GREEN_RUN_MIN_LINES: usize = 4;

fn benign_zero_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)\b(?:0\s+(?:errors?|warnings?|failed|failures?)|(?:errors?|warnings?|failed|failures?):\s*0)\b",
        )
        .unwrap()
    })
}

fn danger_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\b(?:error|errors|fatal|panic|panicked|fail|failed|failing|failure|failures|exception|traceback|assertion|warning|warnings|aborted|segfault|timeout|unhandled|broken|rejected|stacktrace|5xx)\b|timed\s+out|not\s+ok|\berror\[E\d+\]|\bTS\d{3,5}\b|[✗✘❌✖])",
        )
        .unwrap()
    })
}

fn json_danger_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)(?:\b(?:error|errors|err|fatal|panic|panicked|fail|failed|failing|failure|failures|exception|traceback|stack|stacktrace|segfault|unhandled|5xx)\b|\b50[0-9]\b|(?:http(?:/\d\.\d)?|status(?:_?code)?|returned|got|resp(?:onse)?)\s*[:=]?\s*5\d{2}\b)",
        )
        .unwrap()
    })
}

fn green_build_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:\s*(?:Compiling|Downloading|Downloaded|Checking|Fresh|Locking|Updating|Documenting|Blocking waiting for file lock)\b|\s*test\s+.+\.\.\.\s*ok\s*$|\s*(?:✓|✔|✅)\s+|\s*PASS\b|\s*---\s*PASS:|\s*===\s*RUN\s+|\s*ok\s+\S+\s+[\d.]+|\s*\[(?:ok|pass)\]\s*|\s*(?:dist|build|assets)/|\s*(?:transforming|rendering chunks|computing gzip size|modules transformed|built in \d|added \d+ packages|up to date\b)|\s*\S+\s+PASSED\b)",
        )
        .unwrap()
    })
}

fn banner_line_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^\s*[=\-*~_─━═╭╮╰╯│]{4,}\s*$").unwrap())
}

fn ccr_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"<<ccr:[A-Za-z0-9_-]+>>").unwrap())
}

/// Return the longest valid UTF-8 prefix of `s` whose byte length is `<= max_bytes`.
pub fn slice_utf8_prefix(s: &str, max_bytes: usize) -> &str {
    if max_bytes >= s.len() {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

/// Return the longest valid UTF-8 suffix of `s` whose byte length is `<= max_bytes`.
pub fn slice_utf8_suffix(s: &str, max_bytes: usize) -> &str {
    if max_bytes >= s.len() {
        return s;
    }
    let mut start = s.len() - max_bytes;
    while start < s.len() && !s.is_char_boundary(start) {
        start += 1;
    }
    &s[start..]
}

/// Detect a CommonMark fenced code block marker (`0..=3` leading spaces + `>= 3` `` ` `` or `~`)
/// at the start of `line`. Returns `Some((fence_byte, count))` when valid.
pub fn fence_marker(line: &str) -> Option<(u8, usize)> {
    let trimmed_cr = line.trim_end_matches('\r');
    let bytes = trimmed_cr.as_bytes();
    let mut spaces = 0usize;
    while spaces < bytes.len() && bytes[spaces] == b' ' {
        spaces += 1;
        if spaces > 3 {
            return None;
        }
    }
    if spaces >= bytes.len() {
        return None;
    }
    let ch = bytes[spaces];
    if ch != b'`' && ch != b'~' {
        return None;
    }
    let mut count = 0usize;
    while spaces + count < bytes.len() && bytes[spaces + count] == ch {
        count += 1;
    }
    if count < 3 {
        return None;
    }
    // CommonMark: backtick fence info strings cannot contain backtick characters.
    if ch == b'`' && bytes[spaces + count..].contains(&b'`') {
        return None;
    }
    Some((ch, count))
}

fn is_closing_fence(line: &str, open_ch: u8, open_len: usize) -> bool {
    let trimmed_cr = line.trim_end_matches('\r');
    let bytes = trimmed_cr.as_bytes();
    let mut spaces = 0usize;
    while spaces < bytes.len() && bytes[spaces] == b' ' {
        spaces += 1;
        if spaces > 3 {
            return false;
        }
    }
    let mut count = 0usize;
    while spaces + count < bytes.len() && bytes[spaces + count] == open_ch {
        count += 1;
    }
    if count < open_len {
        return false;
    }
    bytes[spaces + count..]
        .iter()
        .all(|&b| b == b' ' || b == b'\t')
}

/// Tracks open CommonMark fenced code blocks (`` ``` `` / `~~~`) across lines so truncated
/// Markdown snippets can be cleanly closed before inserting truncation or CCR markers.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct FenceTracker {
    open: Option<(u8, usize)>,
}

impl FenceTracker {
    pub fn new() -> Self {
        Self { open: None }
    }

    pub fn feed_line(&mut self, line: &str) {
        match self.open {
            None => {
                if let Some((ch, count)) = fence_marker(line) {
                    self.open = Some((ch, count));
                }
            }
            Some((open_ch, open_len)) => {
                if is_closing_fence(line, open_ch, open_len) {
                    self.open = None;
                }
            }
        }
    }

    pub fn feed_text(&mut self, text: &str) {
        for line in text.split('\n') {
            self.feed_line(line);
        }
    }

    pub fn is_open(&self) -> bool {
        self.open.is_some()
    }

    pub fn closing_fence(&self) -> Option<String> {
        self.open
            .map(|(ch, len)| std::iter::repeat(ch as char).take(len).collect())
    }
}

/// Truncate `text` to at most `max_bytes` UTF-8 bytes while closing any open CommonMark
/// fenced code block (` ``` ` or `~~~`) within `max_bytes`.
pub fn truncate_utf8_fence_safe(text: &str, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    if text.len() <= max_bytes {
        return text.to_string();
    }

    let mut budget = max_bytes;
    for _ in 0..3 {
        let prefix = slice_utf8_prefix(text, budget);
        let mut tracker = FenceTracker::new();
        tracker.feed_text(prefix);
        let Some(close) = tracker.closing_fence() else {
            return prefix.to_string();
        };
        let sep = if prefix.is_empty() || prefix.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        let close_cost = sep.len() + close.len();
        if prefix.len() + close_cost <= max_bytes {
            return format!("{prefix}{sep}{close}");
        }
        let next_budget = max_bytes.saturating_sub(close.len() + 1);
        if next_budget == budget {
            break;
        }
        budget = next_budget;
    }

    slice_utf8_prefix(text, max_bytes).to_string()
}

fn extract_trailing_ccr(text: &str) -> (&str, Option<String>) {
    let trimmed_end = text.trim_end_matches(['\r', '\n']);
    let Some(m) = ccr_token_re().find_iter(trimmed_end).last() else {
        return (text, None);
    };
    if m.end() != trimmed_end.len() {
        return (text, None);
    }
    // Check if the last line is a dedicated notice line (starts with `<<ccr:` or `... [`).
    let line_start = trimmed_end[..m.start()]
        .rfind('\n')
        .map(|pos| pos + 1)
        .unwrap_or(0);
    let last_line_prefix = trimmed_end[line_start..m.start()].trim();
    if line_start > 0 && (last_line_prefix.is_empty() || last_line_prefix.starts_with("...")) {
        let body = trimmed_end[..line_start].trim_end_matches(['\r', '\n']);
        let notice = trimmed_end[line_start..].trim().to_string();
        return (body, Some(notice));
    }
    let body = trimmed_end[..m.start()].trim_end();
    (body, Some(m.as_str().to_string()))
}

fn snap_head_newline<'a>(body: &str, raw_head: &'a str) -> &'a str {
    if raw_head.len() >= body.len() {
        return raw_head;
    }
    if body.as_bytes().get(raw_head.len()) == Some(&b'\n') {
        return raw_head;
    }
    if let Some(nl) = raw_head.rfind('\n') {
        if nl > raw_head.len() / 2 {
            return &raw_head[..nl];
        }
    }
    raw_head
}

fn snap_tail_newline<'a>(body: &'a str, raw_tail: &'a str) -> &'a str {
    let tail_start = body.len().saturating_sub(raw_tail.len());
    if tail_start == 0 || body.as_bytes().get(tail_start - 1) == Some(&b'\n') {
        return raw_tail;
    }
    if let Some(nl) = raw_tail.find('\n') {
        let surviving = raw_tail.len().saturating_sub(nl + 1);
        if surviving > raw_tail.len() / 2 {
            return &raw_tail[nl + 1..];
        }
    }
    raw_tail
}

/// Truncate `text` to at most `max_bytes` UTF-8 bytes using a Head-Tail split (`head_ratio`),
/// snapping cuts to newline boundaries when `>50%` of the slice survives and preserving any
/// trailing `<<ccr:...>>` notice.
pub fn truncate_utf8_head_tail(
    text: &str,
    max_bytes: usize,
    head_ratio: f64,
    notice_template: Option<&str>,
) -> String {
    if max_bytes == 0 {
        return String::new();
    }
    if text.len() <= max_bytes {
        return text.to_string();
    }

    let (body, extracted_ccr) = extract_trailing_ccr(text);
    let mut mid_notice: Option<String> = None;
    let mut trailing_ccr = extracted_ccr;

    if let Some(tmpl) = notice_template.map(str::trim).filter(|s| !s.is_empty()) {
        if tmpl.starts_with("<<ccr:") && tmpl.ends_with(">>") {
            trailing_ccr = Some(tmpl.to_string());
        } else {
            mid_notice = Some(tmpl.to_string());
        }
    }

    let trailing = trailing_ccr
        .as_deref()
        .map(|n| format!("\n{n}"))
        .unwrap_or_default();

    if trailing.len() >= max_bytes {
        if let Some(bare) = trailing_ccr.as_deref() {
            if bare.len() <= max_bytes {
                let prefix_space = max_bytes - bare.len();
                if prefix_space > 1 {
                    let head = truncate_utf8_fence_safe(body, prefix_space - 1);
                    return format!("{head}\n{bare}");
                }
                return bare.to_string();
            }
        }
        return truncate_utf8_fence_safe(text, max_bytes);
    }

    let avail = max_bytes - trailing.len();
    let omitted_est = body.len().saturating_sub(avail);
    let raw_mid = match mid_notice {
        Some(ref tmpl) => {
            let formatted = tmpl
                .replace("{omitted}", &omitted_est.to_string())
                .replace("{bytes}", &omitted_est.to_string());
            let mut s = String::with_capacity(formatted.len() + 2);
            if !formatted.starts_with('\n') {
                s.push('\n');
            }
            s.push_str(&formatted);
            if !formatted.ends_with('\n') {
                s.push('\n');
            }
            s
        }
        None => format!("\n... [omitted {omitted_est} bytes] ...\n"),
    };

    let mid_sep = if raw_mid.len() + 2 <= avail {
        raw_mid
    } else if "\n...\n".len() + 2 <= avail {
        "\n...\n".to_string()
    } else {
        let head = truncate_utf8_fence_safe(body, avail);
        return format!("{head}{trailing}");
    };

    let content_budget = avail - mid_sep.len();
    let ratio = if head_ratio.is_finite() {
        head_ratio.clamp(0.0, 1.0)
    } else {
        GENERAL_HEAD_RATIO
    };
    let head_budget = ((content_budget as f64) * ratio).floor() as usize;

    let raw_head = slice_utf8_prefix(body, head_budget);
    let initial_head = snap_head_newline(body, raw_head);
    let mut head_tracker = FenceTracker::new();
    head_tracker.feed_text(initial_head);
    let head_owned = if let Some(close) = head_tracker.closing_fence() {
        let sep = if initial_head.is_empty() || initial_head.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        let close_cost = sep.len() + close.len();
        if initial_head.len() + close_cost <= head_budget {
            format!("{initial_head}{sep}{close}")
        } else if head_budget > close.len() + 1 {
            let shrunk_raw = slice_utf8_prefix(body, head_budget - close.len() - 1);
            let shrunk_head = snap_head_newline(body, shrunk_raw);
            let mut recheck = FenceTracker::new();
            recheck.feed_text(shrunk_head);
            if let Some(close2) = recheck.closing_fence() {
                let sep2 = if shrunk_head.is_empty() || shrunk_head.ends_with('\n') {
                    ""
                } else {
                    "\n"
                };
                if shrunk_head.len() + sep2.len() + close2.len() <= head_budget {
                    format!("{shrunk_head}{sep2}{close2}")
                } else {
                    truncate_utf8_fence_safe(shrunk_head, head_budget)
                }
            } else {
                shrunk_head.to_string()
            }
        } else {
            truncate_utf8_fence_safe(initial_head, head_budget)
        }
    } else {
        initial_head.to_string()
    };

    let tail_budget = content_budget.saturating_sub(head_owned.len());
    let raw_tail = slice_utf8_suffix(body, tail_budget);
    let tail = snap_tail_newline(body, raw_tail);

    let join_parts = |h: &str, t: &str| -> String {
        if h.is_empty() && !t.is_empty() {
            format!("{}{}", mid_sep.trim_start_matches('\n'), t)
        } else if t.is_empty() && !h.is_empty() {
            format!("{}{}", h, mid_sep.trim_end_matches('\n'))
        } else {
            format!("{h}{mid_sep}{t}")
        }
    };

    let mut body_out = join_parts(&head_owned, tail);
    let mut full_tracker = FenceTracker::new();
    full_tracker.feed_text(&body_out);
    if let Some(close_tail) = full_tracker.closing_fence() {
        let sep = if body_out.ends_with('\n') { "" } else { "\n" };
        let close_cost = sep.len() + close_tail.len();
        if body_out.len() + close_cost <= avail {
            body_out.push_str(sep);
            body_out.push_str(&close_tail);
        } else if tail.len() > close_tail.len() + 1 {
            let trimmed_tail = slice_utf8_suffix(tail, tail.len() - close_tail.len() - 1);
            let mut cand = join_parts(&head_owned, trimmed_tail);
            let mut recheck = FenceTracker::new();
            recheck.feed_text(&cand);
            if let Some(close2) = recheck.closing_fence() {
                let sep2 = if cand.ends_with('\n') { "" } else { "\n" };
                if cand.len() + sep2.len() + close2.len() <= avail {
                    cand.push_str(sep2);
                    cand.push_str(&close2);
                    body_out = cand;
                } else {
                    body_out = truncate_utf8_fence_safe(&body_out, avail);
                }
            } else {
                body_out = cand;
            }
        } else {
            body_out = truncate_utf8_fence_safe(&body_out, avail);
        }
    }

    let out = format!("{body_out}{trailing}");
    if out.len() <= max_bytes {
        out
    } else {
        slice_utf8_prefix(&out, max_bytes).to_string()
    }
}

/// Fairly allocate `total_budget` bytes across items via progressive water-filling so short
/// items retain 100% of their bytes and surplus flows equally to larger items.
pub fn compute_water_fill_budgets(
    sizes: &[usize],
    total_budget: usize,
    min_per_item: usize,
) -> Vec<usize> {
    let n = sizes.len();
    if n == 0 {
        return Vec::new();
    }
    if total_budget == 0 {
        return vec![0; n];
    }
    let total_needed: usize = sizes.iter().sum();
    if total_needed <= total_budget {
        return sizes.to_vec();
    }

    let mut alloc = vec![0usize; n];
    if min_per_item > 0 {
        let floor_sum: usize = sizes.iter().map(|&s| s.min(min_per_item)).sum();
        if floor_sum <= total_budget {
            for (idx, &sz) in sizes.iter().enumerate() {
                alloc[idx] = sz.min(min_per_item);
            }
        }
    }

    let mut remaining = total_budget.saturating_sub(alloc.iter().sum::<usize>());
    let mut active: Vec<usize> = (0..n).filter(|&i| alloc[i] < sizes[i]).collect();
    active.sort_by_key(|&i| sizes[i] - alloc[i]);

    for pos in 0..active.len() {
        if remaining == 0 {
            break;
        }
        let rem_count = active.len() - pos;
        let fair_share = remaining / rem_count;
        let idx = active[pos];
        let need = sizes[idx] - alloc[idx];
        if need <= fair_share {
            alloc[idx] += need;
            remaining -= need;
        } else {
            let extra = remaining % rem_count;
            for (offset, &j) in active[pos..].iter().enumerate() {
                let add = fair_share + usize::from(offset < extra);
                let give = add.min(sizes[j] - alloc[j]);
                alloc[j] += give;
                remaining = remaining.saturating_sub(give);
            }
            break;
        }
    }

    alloc
}

/// Allocate `budget` bytes across sections while honoring explicit per-section
/// `reserve_output_bytes` proportionally, filling smaller needs first and redistributing
/// any unused surplus across remaining sections under `budget`.
pub fn fit_sections_with_reservations(
    needs: &[usize],
    reservations: &[Option<usize>],
    budget: usize,
) -> Vec<usize> {
    let n = needs.len();
    if n == 0 {
        return Vec::new();
    }
    if budget == 0 {
        return vec![0; n];
    }
    let total_need: usize = needs.iter().sum();
    if total_need <= budget {
        return needs.to_vec();
    }

    let mut alloc = vec![0usize; n];
    let target_res: Vec<Option<usize>> = (0..n)
        .map(|i| {
            reservations
                .get(i)
                .copied()
                .flatten()
                .map(|r| r.min(needs[i]))
        })
        .collect();

    let res_total: usize = target_res.iter().flatten().sum();
    if res_total > 0 {
        if res_total <= budget {
            for (i, res) in target_res.iter().enumerate() {
                if let Some(r) = res {
                    alloc[i] = *r;
                }
            }
        } else {
            for (i, res) in target_res.iter().enumerate() {
                if let Some(r) = res {
                    let share = ((u128::from(*r as u64) * u128::from(budget as u64))
                        / u128::from(res_total as u64)) as usize;
                    alloc[i] = share.min(*r);
                }
            }
            let mut rem = budget.saturating_sub(alloc.iter().sum::<usize>());
            if rem > 0 {
                let mut res_indices: Vec<usize> = target_res
                    .iter()
                    .enumerate()
                    .filter_map(|(i, r)| r.map(|_| i))
                    .collect();
                res_indices.sort_by_key(|&i| target_res[i].unwrap_or(0));
                for idx in res_indices {
                    if rem == 0 {
                        break;
                    }
                    let cap = target_res[idx].unwrap_or(0);
                    if alloc[idx] < cap {
                        alloc[idx] += 1;
                        rem -= 1;
                    }
                }
            }
        }
    }

    let remaining_after_res = budget.saturating_sub(alloc.iter().sum::<usize>());
    if remaining_after_res > 0 {
        let unreserved: Vec<usize> = (0..n)
            .filter(|&i| target_res[i].is_none() && alloc[i] < needs[i])
            .collect();
        if !unreserved.is_empty() {
            let unres_needs: Vec<usize> = unreserved.iter().map(|&i| needs[i] - alloc[i]).collect();
            let unres_alloc = compute_water_fill_budgets(&unres_needs, remaining_after_res, 0);
            for (&idx, add) in unreserved.iter().zip(unres_alloc) {
                alloc[idx] += add;
            }
        }
    }

    let surplus = budget.saturating_sub(alloc.iter().sum::<usize>());
    if surplus > 0 {
        let unmet: Vec<usize> = (0..n).filter(|&i| alloc[i] < needs[i]).collect();
        if !unmet.is_empty() {
            let unmet_needs: Vec<usize> = unmet.iter().map(|&i| needs[i] - alloc[i]).collect();
            let unmet_alloc = compute_water_fill_budgets(&unmet_needs, surplus, 0);
            for (&idx, add) in unmet.iter().zip(unmet_alloc) {
                alloc[idx] += add;
            }
        }
    }

    alloc
}

/// Fit multiple `(label, body)` sections into `total_budget` UTF-8 bytes using water-filling
/// allocation and Head-Tail folding on oversized sections.
pub fn fit_sections_to_byte_budget(
    sections: &[(String, String)],
    total_budget: usize,
    head_ratio: f64,
) -> Vec<(String, String)> {
    if sections.is_empty() {
        return Vec::new();
    }
    let label_bytes: usize = sections.iter().map(|(label, _)| label.len()).sum();
    let body_budget = total_budget.saturating_sub(label_bytes);
    let sizes: Vec<usize> = sections.iter().map(|(_, body)| body.len()).collect();
    let min_per_item = (body_budget / sections.len()).min(256);
    let budgets = compute_water_fill_budgets(&sizes, body_budget, min_per_item);

    sections
        .iter()
        .zip(budgets)
        .map(|((label, body), budget)| {
            let fitted = if body.len() <= budget {
                body.clone()
            } else {
                truncate_utf8_head_tail(body, budget, head_ratio, None)
            };
            (label.clone(), fitted)
        })
        .collect()
}

/// Strip benign zero-count phrases (`"0 errors"`, `"0 warnings"`, `"0 failed"`, `"errors: 0"`, etc.)
/// case-insensitively before error/danger token checks.
pub fn strip_benign_zero_counts(line: &str) -> String {
    benign_zero_re().replace_all(line, "").into_owned()
}

fn has_danger_signal(line: &str) -> bool {
    let cleaned = strip_benign_zero_counts(line);
    danger_token_re().is_match(&cleaned)
}

fn value_has_5xx_status(map: &serde_json::Map<String, Value>) -> bool {
    for key in ["status", "statusCode", "status_code", "http_status", "code"] {
        if let Some(code) = map.get(key).and_then(Value::as_u64) {
            if (500..=599).contains(&code) {
                return true;
            }
        }
    }
    false
}

/// Detect single-line structured JSON logs at `trace`/`debug`/`info` levels (`10`/`20`/`30` or
/// `"trace"`/`"debug"`/`"info"`) that do not carry error, 5xx, exception, panic, or stack tokens.
pub fn is_json_low_level_log_line(line: &str) -> bool {
    let trimmed = line.trim();
    if !(trimmed.starts_with('{') && trimmed.ends_with('}')) {
        return false;
    }
    let Ok(Value::Object(map)) = serde_json::from_str::<Value>(trimmed) else {
        return false;
    };
    let is_low_level = match map.get("level") {
        Some(Value::Number(n)) => matches!(n.as_u64(), Some(10 | 20 | 30)),
        Some(Value::String(s)) => {
            matches!(s.trim().to_ascii_lowercase().as_str(), "trace" | "debug" | "info")
        }
        _ => false,
    };
    if !is_low_level || value_has_5xx_status(&map) {
        return false;
    }
    let cleaned = strip_benign_zero_counts(trimmed);
    !json_danger_token_re().is_match(&cleaned)
}

fn is_green_build_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() || has_danger_signal(trimmed) {
        return false;
    }
    green_build_line_re().is_match(trimmed)
}

/// Collapse contiguous runs (`>= 4` non-empty lines) of green/passing build/test/bundler noise
/// outside the last `protected_tail_lines`, sparing any line matching danger tokens after
/// [`strip_benign_zero_counts`].
pub fn fold_green_build_lines(lines: &[&str], protected_tail_lines: usize) -> Vec<String> {
    let head_limit = lines.len().saturating_sub(protected_tail_lines);
    let mut out = Vec::with_capacity(lines.len());
    let mut i = 0usize;

    while i < head_limit {
        if is_green_build_line(lines[i]) {
            let start = i;
            while i < head_limit && is_green_build_line(lines[i]) {
                i += 1;
            }
            let run_len = i - start;
            if run_len >= GREEN_RUN_MIN_LINES {
                out.push(format!("... ({run_len} passing/build lines collapsed)"));
            } else {
                for line in &lines[start..i] {
                    out.push((*line).to_string());
                }
            }
        } else {
            out.push(lines[i].to_string());
            i += 1;
        }
    }

    for line in &lines[head_limit..] {
        out.push((*line).to_string());
    }
    out
}

fn select_failure_clusters(lines: &[String]) -> String {
    let n = lines.len();
    if n == 0 {
        return String::new();
    }

    let failure_indices: Vec<usize> = lines
        .iter()
        .enumerate()
        .filter_map(|(idx, line)| {
            let trimmed = line.trim();
            if !trimmed.is_empty() && has_danger_signal(trimmed) {
                Some(idx)
            } else {
                None
            }
        })
        .collect();

    if failure_indices.is_empty() {
        return lines.join("\n");
    }

    let mut keep = vec![false; n];
    for (pos, &err_idx) in failure_indices.iter().enumerate() {
        let after = if pos == 0 { 8 } else { 3 };
        let start = err_idx.saturating_sub(1);
        let end = (err_idx + after).min(n - 1);
        for flag in &mut keep[start..=end] {
            *flag = true;
        }
    }
    for flag in &mut keep[n.saturating_sub(DEFAULT_PROTECTED_TAIL_LINES)..n] {
        *flag = true;
    }

    let mut out = Vec::with_capacity(n);
    let mut i = 0usize;
    while i < n {
        if keep[i] {
            out.push(lines[i].clone());
            i += 1;
        } else {
            let gap_start = i;
            while i < n && !keep[i] {
                i += 1;
            }
            let omitted = i - gap_start;
            if omitted == 1 {
                out.push(lines[gap_start].clone());
            } else {
                out.push(format!("... [{omitted} lines omitted] ..."));
            }
        }
    }

    out.join("\n")
}

/// Compact failing command/test output: strips ANSI + `\x1b[2K`, drops low-level JSON log lines,
/// collapses green build runs, retains root-cause (`i-1..=i+8`) + secondary (`i-1..=i+3`) error
/// clusters and the last 15 tail lines, and caps to `max_bytes` via `FAILURE_HEAD_RATIO` (`0.28`)
/// while preserving `ccr_hint`.
pub fn compact_failure_output(raw: &str, max_bytes: usize, ccr_hint: Option<&str>) -> String {
    if max_bytes == 0 {
        return String::new();
    }

    let cleaned = strip_ansi(raw);
    let filtered: Vec<&str> = cleaned
        .lines()
        .filter(|line| !is_json_low_level_log_line(line))
        .collect();
    let folded = fold_green_build_lines(&filtered, DEFAULT_PROTECTED_TAIL_LINES);
    let mut body = select_failure_clusters(&folded);

    let hint = ccr_hint.map(str::trim).filter(|s| !s.is_empty());
    if let Some(h) = hint {
        if !body.contains(h) {
            if !body.is_empty() {
                body.push('\n');
            }
            body.push_str(h);
        }
    }

    truncate_utf8_head_tail(&body, max_bytes, FAILURE_HEAD_RATIO, hint)
}

/// Compact passing command/test output by stripping ANSI, decorative banners, low-level JSON log
/// lines, and individual passing test/compile lines, returning a crisp summary capped at `max_bytes`.
pub fn summarize_passing_output(raw: &str, max_bytes: usize) -> String {
    if max_bytes == 0 {
        return String::new();
    }

    let cleaned = strip_ansi(raw);
    let mut kept: Vec<String> = Vec::new();
    let mut stripped_passing = 0usize;

    for line in cleaned.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if is_json_low_level_log_line(trimmed) || banner_line_re().is_match(trimmed) {
            continue;
        }
        if is_green_build_line(trimmed) {
            stripped_passing += 1;
            continue;
        }
        kept.push(trimmed.to_string());
    }

    let summary = if kept.is_empty() {
        if stripped_passing > 0 {
            format!("ok ({stripped_passing} passing/build lines)")
        } else {
            String::new()
        }
    } else {
        minify_blank_lines(&kept.join("\n"))
    };

    truncate_utf8_head_tail(&summary, max_bytes, GENERAL_HEAD_RATIO, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slice_utf8_prefix_and_suffix_never_split_multibyte() {
        let sample = "hola áé🚀日本!";
        for max_bytes in 0..=sample.len() + 4 {
            let p = slice_utf8_prefix(sample, max_bytes);
            assert!(p.len() <= max_bytes);
            assert!(sample.starts_with(p));
            let s = slice_utf8_suffix(sample, max_bytes);
            assert!(s.len() <= max_bytes);
            assert!(sample.ends_with(s));
        }
        assert_eq!(slice_utf8_prefix("🚀🔥", 3), "");
        assert_eq!(slice_utf8_prefix("🚀🔥", 4), "🚀");
        assert_eq!(slice_utf8_prefix("🚀🔥", 7), "🚀");
        assert_eq!(slice_utf8_suffix("🚀🔥", 3), "");
        assert_eq!(slice_utf8_suffix("🚀🔥", 4), "🔥");
        assert_eq!(slice_utf8_suffix("🚀🔥", 7), "🔥");
    }

    #[test]
    fn truncate_utf8_head_tail_respects_ratios_newlines_and_ccr() {
        let lines: Vec<String> = (0..120)
            .map(|i| format!("line-{i:03}: áéíóú 🚀 payload segment"))
            .collect();
        let text = format!("{}\n<<ccr:deadbeef1234>>", lines.join("\n"));

        let general = truncate_utf8_head_tail(&text, 900, GENERAL_HEAD_RATIO, None);
        assert!(general.len() <= 900);
        assert!(general.contains("line-000:"));
        assert!(general.contains("line-119:"));
        assert!(general.ends_with("<<ccr:deadbeef1234>>"));

        let failure = truncate_utf8_head_tail(
            &lines.join("\n"),
            900,
            FAILURE_HEAD_RATIO,
            Some("<<ccr:cafebabe9999>>"),
        );
        assert!(failure.len() <= 900);
        assert!(failure.contains("<<ccr:cafebabe9999>>"));

        // Verify 28%/72% produces a shorter head and longer tail than 38%/62%
        let plain = lines.join("\n");
        let g = truncate_utf8_head_tail(&plain, 1200, GENERAL_HEAD_RATIO, None);
        let f = truncate_utf8_head_tail(&plain, 1200, FAILURE_HEAD_RATIO, None);
        let (g_head, g_tail) = g.split_once("...").unwrap();
        let (f_head, f_tail) = f.split_once("...").unwrap();
        assert!(f_head.len() < g_head.len());
        assert!(f_tail.len() > g_tail.len());
    }

    #[test]
    fn truncate_utf8_head_tail_snaps_newlines_only_above_half() {
        // Long first line (>50% of head budget) followed by short lines should NOT snap to 0
        let first_line = "A".repeat(120);
        let text = format!("{first_line}\n{}\nlast-line", "B".repeat(400));
        let out = truncate_utf8_head_tail(&text, 260, GENERAL_HEAD_RATIO, None);
        assert!(out.len() <= 260);
        assert!(out.starts_with("AAAA"));

        // Short lines should snap cleanly at newline boundary
        let line_text: String = (0..40).map(|i| format!("row-{i:02}-payload\n")).collect();
        let snapped = truncate_utf8_head_tail(&line_text, 280, GENERAL_HEAD_RATIO, None);
        assert!(snapped.len() <= 280);
        let (head, _) = snapped.split_once("\n...").unwrap();
        assert!(head.ends_with("-payload"));
    }

    #[test]
    fn water_fill_budgets_preserve_short_items_and_fairly_split_oversized() {
        let budgets = compute_water_fill_budgets(&[100, 250, 4000, 4000], 2000, 200);
        assert_eq!(budgets[0], 100);
        assert_eq!(budgets[1], 250);
        assert_eq!(budgets.iter().sum::<usize>(), 2000);
        assert!((budgets[2] as isize - budgets[3] as isize).abs() <= 1);

        let sections = vec![
            ("short.rs".to_string(), "fn ok() -> i32 { 1 }".to_string()),
            ("big_a.log".to_string(), "alpha 🚀\n".repeat(400)),
            ("big_b.log".to_string(), "beta 日\n".repeat(400)),
        ];
        let fitted = fit_sections_to_byte_budget(&sections, 1500, GENERAL_HEAD_RATIO);
        assert_eq!(fitted.len(), 3);
        assert_eq!(fitted[0].1, sections[0].1);
        let total_bytes: usize = fitted.iter().map(|(k, v)| k.len() + v.len()).sum();
        assert!(total_bytes <= 1500);
        assert!(fitted[1].1.len() < sections[1].1.len());
        assert!(fitted[2].1.len() < sections[2].1.len());
    }

    #[test]
    fn strip_benign_zero_counts_removes_zeros_only() {
        let clean = strip_benign_zero_counts(
            "Done: 0 Errors, 0 warnings, 0 failed, 0 failures, errors: 0, warnings: 0",
        );
        let lower = clean.to_ascii_lowercase();
        assert!(!lower.contains("error"));
        assert!(!lower.contains("warning"));
        assert!(!lower.contains("failed"));
        assert!(!lower.contains("failure"));

        let nonzero = strip_benign_zero_counts("Done: 10 errors, 2 warnings, errors: 5");
        assert!(nonzero.contains("10 errors"));
        assert!(nonzero.contains("2 warnings"));
        assert!(nonzero.contains("errors: 5"));
    }

    #[test]
    fn json_low_level_log_detection_strips_info_and_spares_5xx_or_errors() {
        assert!(is_json_low_level_log_line(r#"{"level":10,"msg":"trace tick"}"#));
        assert!(is_json_low_level_log_line(r#"{"level":20,"msg":"debug cache"}"#));
        assert!(is_json_low_level_log_line(r#"{"level":30,"msg":"GET /health 200"}"#));
        assert!(is_json_low_level_log_line(
            r#"{"level":"info","msg":"completed with 0 errors"}"#
        ));
        assert!(is_json_low_level_log_line(r#"{"level":"debug","msg":"loaded config"}"#));
        assert!(is_json_low_level_log_line(r#"{"level":"trace","msg":"span enter"}"#));

        assert!(!is_json_low_level_log_line(r#"{"level":40,"msg":"slow query"}"#));
        assert!(!is_json_low_level_log_line(r#"{"level":50,"msg":"db failed"}"#));
        assert!(!is_json_low_level_log_line(r#"{"level":"error","msg":"boom"}"#));
        assert!(!is_json_low_level_log_line(
            r#"{"level":"info","status":502,"msg":"upstream"}"#
        ));
        assert!(!is_json_low_level_log_line(
            r#"{"level":30,"msg":"HTTP 503 service unavailable"}"#
        ));
        assert!(!is_json_low_level_log_line(
            r#"{"level":"info","msg":"Unhandled exception in job"}"#
        ));
        assert!(!is_json_low_level_log_line(r#"{"level":"info","msg":"worker panic"}"#));
        assert!(!is_json_low_level_log_line(
            r#"{"level":"info","msg":"stacktrace captured"}"#
        ));
        assert!(!is_json_low_level_log_line("not json at all"));
    }

    #[test]
    fn fold_green_build_lines_collapses_runs_outside_tail_and_spares_danger() {
        let mut lines: Vec<String> = Vec::new();
        for i in 0..8 {
            lines.push(format!("   Compiling crate_{i} v0.1.0"));
        }
        lines.push("   Compiling thiserror v1.0.69".to_string());
        lines.push("✓ step ok (0 errors, 0 warnings)".to_string());
        lines.push("✓ danger step (2 errors)".to_string());
        lines.push("error[E0308]: mismatched types".to_string());
        for i in 0..15 {
            lines.push(format!("✓ tail_test_{i} passed"));
        }
        let refs: Vec<&str> = lines.iter().map(String::as_str).collect();
        let folded = fold_green_build_lines(&refs, 15);
        let joined = folded.join("\n");

        assert!(joined.contains("passing/build lines collapsed"));
        assert!(!joined.contains("crate_0"));
        assert!(!joined.contains("thiserror"));
        assert!(joined.contains("✓ danger step (2 errors)"));
        assert!(joined.contains("error[E0308]: mismatched types"));
        assert!(joined.contains("✓ tail_test_0 passed"));
        assert!(joined.contains("✓ tail_test_14 passed"));
    }

    #[test]
    fn compact_failure_output_retains_clusters_tail_and_ccr_within_budget() {
        let mut raw = String::new();
        raw.push_str("\x1b[36m⠋\x1b[0m Starting...\r\x1b[2K\x1b[32m✔\x1b[0m Ready\n");
        for i in 0..12 {
            raw.push_str(&format!(r#"{{"level":30,"msg":"noise {i}"}}"#));
            raw.push('\n');
        }
        for i in 0..10 {
            raw.push_str(&format!("   Compiling mod_{i} v0.1.0\n"));
        }
        raw.push_str("pre-context-line\n");
        raw.push_str("error[E0425]: cannot find value `missing_sym`\n");
        for i in 1..=8 {
            raw.push_str(&format!("root-detail-{i}\n"));
        }
        for i in 0..40 {
            raw.push_str(&format!("unrelated-middle-line-{i}\n"));
        }
        raw.push_str("secondary-pre\n");
        raw.push_str("FAIL src/app.test.ts > renders\n");
        for i in 1..=3 {
            raw.push_str(&format!("sec-detail-{i}\n"));
        }
        for i in 0..15 {
            raw.push_str(&format!("tail-line-{i}\n"));
        }

        let compacted = compact_failure_output(&raw, 1_800, Some("<<ccr:ab12cd34>>"));
        assert!(compacted.len() <= 1_800);
        assert!(!compacted.contains("\x1b["));
        assert!(!compacted.contains("Starting..."));
        assert!(!compacted.contains(r#""noise 0""#));
        assert!(compacted.contains("pre-context-line"));
        assert!(compacted.contains("error[E0425]"));
        assert!(compacted.contains("root-detail-8"));
        assert!(compacted.contains("FAIL src/app.test.ts"));
        assert!(compacted.contains("sec-detail-3"));
        assert!(compacted.contains("tail-line-14"));
        assert!(compacted.contains("<<ccr:ab12cd34>>"));

        // Tight budget forces FAILURE_HEAD_RATIO (0.28) Head-Tail cap while preserving ccr_hint
        let tight = compact_failure_output(&raw, 350, Some("<<ccr:ab12cd34>>"));
        assert!(tight.len() <= 350);
        assert!(tight.contains("<<ccr:ab12cd34>>"));
        assert!(tight.contains("tail-line-14"));
    }

    #[test]
    fn water_fill_and_truncate_handle_edge_budgets() {
        assert_eq!(DEFAULT_INLINE_MAX_BYTES, 8_800);
        assert_eq!(compute_water_fill_budgets(&[], 100, 10), Vec::<usize>::new());
        assert_eq!(compute_water_fill_budgets(&[50, 80], 500, 100), vec![50, 80]);
        let tight_floor = compute_water_fill_budgets(&[100, 100, 100], 100, 50);
        assert_eq!(tight_floor.iter().sum::<usize>(), 100);
        assert_eq!(truncate_utf8_head_tail("hello", 0, GENERAL_HEAD_RATIO, None), "");
        assert_eq!(
            truncate_utf8_head_tail("short text", 100, GENERAL_HEAD_RATIO, Some("<<ccr:1111>>")),
            "short text"
        );
        let tiny = truncate_utf8_head_tail(&"🚀".repeat(40), 22, GENERAL_HEAD_RATIO, Some("<<ccr:1111>>"));
        assert!(tiny.len() <= 22);
        assert!(tiny.contains("<<ccr:1111>>"));
    }

    #[test]
    fn summarize_passing_output_strips_noise_and_caps_bytes() {
        let mut raw = String::new();
        raw.push_str("========================================\n");
        raw.push_str("\x1b[36m⠋\x1b[0m Running\r\x1b[2K");
        raw.push_str(r#"{"level":"info","msg":"starting runner"}"#);
        raw.push('\n');
        for i in 0..40 {
            raw.push_str(&format!("test unit::case_{i} ... ok\n"));
        }
        raw.push_str("----------------------------------------\n");
        raw.push_str("test result: ok. 40 passed; 0 failed; 0 ignored\n");

        let summary = summarize_passing_output(&raw, 400);
        assert!(summary.len() <= 400);
        assert!(!summary.contains("========"));
        assert!(!summary.contains("unit::case_0"));
        assert!(!summary.contains("starting runner"));
        assert!(summary.contains("test result: ok. 40 passed; 0 failed; 0 ignored"));
    }

    #[test]
    fn fence_tracker_and_fence_safe_truncation_close_open_blocks() {
        assert_eq!(fence_marker("```rust"), Some((b'`', 3)));
        assert_eq!(fence_marker("   ~~~~python"), Some((b'~', 4)));
        assert_eq!(fence_marker("    ```rust"), None);
        assert_eq!(fence_marker("```foo`bar"), None);
        assert_eq!(fence_marker("``rust"), None);

        let mut tracker = FenceTracker::new();
        tracker.feed_line("```rust");
        assert!(tracker.is_open());
        assert_eq!(tracker.closing_fence().as_deref(), Some("```"));
        tracker.feed_line("```not-closing");
        assert!(tracker.is_open());
        tracker.feed_line("  ```   ");
        assert!(!tracker.is_open());
        assert_eq!(tracker.closing_fence(), None);

        let md = "Intro line\n```rust\nfn alpha() {}\nfn beta() {}\nfn gamma() {}\n```\nOutro";
        let truncated = truncate_utf8_fence_safe(md, 42);
        assert!(truncated.len() <= 42);
        let mut check = FenceTracker::new();
        check.feed_text(&truncated);
        assert!(!check.is_open(), "truncated markdown left open fence: {truncated:?}");
        assert!(truncated.ends_with("```"));

        let tilde_md = "~~~~bash\necho hello\necho world\necho more\n~~~~\n";
        let tilde_trunc = truncate_utf8_fence_safe(tilde_md, 24);
        assert!(tilde_trunc.len() <= 24);
        let mut tcheck = FenceTracker::new();
        tcheck.feed_text(&tilde_trunc);
        assert!(!tcheck.is_open(), "truncated tilde fence left open: {tilde_trunc:?}");
    }

    #[test]
    fn truncate_utf8_head_tail_closes_open_markdown_fences_before_markers() {
        let mut md = String::from("# Report\n```typescript\n");
        for i in 0..40 {
            md.push_str(&format!("export const line_{i:02} = 'payload-{i:02}';\n"));
        }
        md.push_str("```\nDone!\n<<ccr:deadbeef>>");

        let out = truncate_utf8_head_tail(&md, 360, GENERAL_HEAD_RATIO, None);
        assert!(out.len() <= 360);
        assert!(out.ends_with("<<ccr:deadbeef>>"));
        let (head_part, _) = out.split_once("\n... [omitted").unwrap();
        let mut head_check = FenceTracker::new();
        head_check.feed_text(head_part);
        assert!(
            !head_check.is_open(),
            "head left fence open before omission marker: {head_part:?}"
        );
        let mut full_check = FenceTracker::new();
        full_check.feed_text(&out);
        assert!(!full_check.is_open(), "full output left fence open: {out:?}");
    }

    #[test]
    fn host_default_inline_mtu_and_reserved_budgets_behave_as_specified() {
        assert_eq!(host_default_inline_mtu("claude-code"), 16_384);
        assert_eq!(host_default_inline_mtu("Claude-Desktop"), 16_384);
        assert_eq!(host_default_inline_mtu("codex"), 16_384);
        assert_eq!(host_default_inline_mtu("cursor"), 16_384);
        assert_eq!(host_default_inline_mtu("antigravity"), 8_800);
        assert_eq!(host_default_inline_mtu("unknown-client"), 8_800);

        // Reservation larger than need redistributes surplus to unreserved sections
        let alloc1 = fit_sections_with_reservations(&[100, 1000, 1000], &[Some(600), None, None], 1100);
        assert_eq!(alloc1, vec![100, 500, 500]);

        // Oversubscribed reservations split proportionally within budget
        let alloc2 = fit_sections_with_reservations(&[2000, 2000, 500], &[Some(400), Some(800), None], 600);
        assert_eq!(alloc2.iter().sum::<usize>(), 600);
        assert_eq!(alloc2, vec![200, 400, 0]);

        // Unreserved surplus flows back to reserved section whose need exceeded its reservation
        let alloc3 = fit_sections_with_reservations(&[1000, 100], &[Some(300), None], 800);
        assert_eq!(alloc3, vec![700, 100]);
    }
}
