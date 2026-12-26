use serde_json::Value;

use super::*;

/// Computes `(added_lines, removed_lines)` between `before` and `after` using a
/// bounded 1D LCS after stripping matching leading/trailing lines.
pub fn diff_line_counts(before: &str, after: &str) -> (usize, usize) {
    let a: Vec<&str> = before.lines().collect();
    let b: Vec<&str> = after.lines().collect();

    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }

    let mut suffix = 0usize;
    while suffix + prefix < a.len()
        && suffix + prefix < b.len()
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];

    if a_mid.is_empty() && b_mid.is_empty() {
        return (0, 0);
    }
    if a_mid.is_empty() {
        return (b_mid.len(), 0);
    }
    if b_mid.is_empty() {
        return (0, a_mid.len());
    }

    let lcs = if a_mid.len().saturating_mul(b_mid.len()) <= 2_000_000 {
        let (rows, cols) = if a_mid.len() >= b_mid.len() {
            (a_mid, b_mid)
        } else {
            (b_mid, a_mid)
        };
        let mut prev = vec![0usize; cols.len() + 1];
        let mut curr = vec![0usize; cols.len() + 1];
        for r in rows {
            curr[0] = 0;
            for (j, c) in cols.iter().enumerate() {
                curr[j + 1] = if r == c {
                    prev[j] + 1
                } else {
                    prev[j + 1].max(curr[j])
                };
            }
            std::mem::swap(&mut prev, &mut curr);
        }
        prev[cols.len()]
    } else {
        let mut counts = std::collections::HashMap::<&str, usize>::with_capacity(a_mid.len());
        for line in a_mid {
            *counts.entry(*line).or_insert(0) += 1;
        }
        let mut shared = 0usize;
        for line in b_mid {
            if let Some(count) = counts.get_mut(line) {
                if *count > 0 {
                    *count -= 1;
                    shared += 1;
                }
            }
        }
        shared
    };

    (b_mid.len() - lcs, a_mid.len() - lcs)
}

/// Counts `(added, removed)` lines inside a unified diff snippet.
pub fn unified_diff_line_counts(diff_text: &str) -> Option<(usize, usize)> {
    let mut added = 0usize;
    let mut removed = 0usize;
    let mut saw_header = false;
    for line in diff_text.lines() {
        if line.starts_with("@@")
            || line.starts_with("diff --git")
            || line.starts_with("--- ")
            || line.starts_with("+++ ")
        {
            saw_header = true;
            continue;
        }
        if line.starts_with('+') {
            added += 1;
        } else if line.starts_with('-') {
            removed += 1;
        }
    }
    if saw_header || added > 0 || removed > 0 {
        Some((added, removed))
    } else {
        None
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum DiffOp {
    Equal(usize, usize),
    Delete(usize),
    Insert(usize),
}

fn sanitize_diff_header_path(raw: &str) -> String {
    let cleaned = raw
        .trim()
        .strip_prefix(r"\\?\")
        .unwrap_or(raw.trim())
        .replace('\\', "/");
    let trimmed = cleaned.trim_start_matches("./").trim_start_matches('/');
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.to_string()
    }
}

/// Builds a bounded canonical unified diff (`diff --git` + `---`/`+++` + `@@` hunks)
/// between `before` and `after`. Returns `None` when `before` and `after` are identical.
pub fn build_unified_diff(
    display_path: &str,
    before: &str,
    after: &str,
    context_lines: usize,
    max_output_lines: usize,
    max_bytes: usize,
) -> Option<String> {
    let a: Vec<&str> = before.lines().collect();
    let b: Vec<&str> = after.lines().collect();
    if a == b {
        return None;
    }

    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }

    let mut suffix = 0usize;
    while suffix + prefix < a.len()
        && suffix + prefix < b.len()
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];
    if a_mid.is_empty() && b_mid.is_empty() {
        return None;
    }

    let mut ops = Vec::with_capacity(a.len() + b.len());
    for i in 0..prefix {
        ops.push(DiffOp::Equal(i, i));
    }

    const MAX_LCS_CELLS: usize = 400_000;
    if !a_mid.is_empty()
        && !b_mid.is_empty()
        && a_mid.len().saturating_mul(b_mid.len()) <= MAX_LCS_CELLS
    {
        let rows = a_mid.len();
        let cols = b_mid.len();
        let stride = cols + 1;
        let mut dp = vec![0u32; (rows + 1) * stride];
        for i in (0..rows).rev() {
            for j in (0..cols).rev() {
                dp[i * stride + j] = if a_mid[i] == b_mid[j] {
                    dp[(i + 1) * stride + (j + 1)] + 1
                } else {
                    dp[(i + 1) * stride + j].max(dp[i * stride + (j + 1)])
                };
            }
        }
        let mut i = 0usize;
        let mut j = 0usize;
        while i < rows && j < cols {
            if a_mid[i] == b_mid[j] {
                ops.push(DiffOp::Equal(prefix + i, prefix + j));
                i += 1;
                j += 1;
            } else if dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)] {
                ops.push(DiffOp::Delete(prefix + i));
                i += 1;
            } else {
                ops.push(DiffOp::Insert(prefix + j));
                j += 1;
            }
        }
        while i < rows {
            ops.push(DiffOp::Delete(prefix + i));
            i += 1;
        }
        while j < cols {
            ops.push(DiffOp::Insert(prefix + j));
            j += 1;
        }
    } else {
        for i in 0..a_mid.len() {
            ops.push(DiffOp::Delete(prefix + i));
        }
        for j in 0..b_mid.len() {
            ops.push(DiffOp::Insert(prefix + j));
        }
    }

    let a_tail_start = a.len() - suffix;
    let b_tail_start = b.len() - suffix;
    for k in 0..suffix {
        ops.push(DiffOp::Equal(a_tail_start + k, b_tail_start + k));
    }

    // Group non-Equal runs with surrounding context lines into unified hunks.
    let mut hunks: Vec<(usize, usize)> = Vec::new();
    let mut idx = 0usize;
    while idx < ops.len() {
        if matches!(ops[idx], DiffOp::Equal(_, _)) {
            idx += 1;
            continue;
        }
        let change_start = idx;
        while idx < ops.len() && !matches!(ops[idx], DiffOp::Equal(_, _)) {
            idx += 1;
        }
        let change_end = idx;
        let hunk_start = change_start.saturating_sub(context_lines);
        let hunk_end = (change_end + context_lines).min(ops.len());
        if let Some(last) = hunks.last_mut() {
            if hunk_start <= last.1 {
                last.1 = last.1.max(hunk_end);
                continue;
            }
        }
        hunks.push((hunk_start, hunk_end));
    }

    if hunks.is_empty() {
        return None;
    }

    let clean_path = sanitize_diff_header_path(display_path);
    let old_header = if a.is_empty() {
        "--- /dev/null".to_string()
    } else {
        format!("--- a/{clean_path}")
    };
    let new_header = if b.is_empty() {
        "+++ /dev/null".to_string()
    } else {
        format!("+++ b/{clean_path}")
    };

    let mut out = String::new();
    let mut line_budget = max_output_lines.max(8);
    let byte_budget = max_bytes.max(512);

    let push_line = |buf: &mut String, line: &str, remaining_lines: &mut usize| -> bool {
        if *remaining_lines == 0 {
            return false;
        }
        let needed = line.len() + usize::from(!buf.is_empty());
        if buf.len() + needed > byte_budget {
            return false;
        }
        if !buf.is_empty() {
            buf.push('\n');
        }
        buf.push_str(line);
        *remaining_lines -= 1;
        true
    };

    if !push_line(
        &mut out,
        &format!("diff --git a/{clean_path} b/{clean_path}"),
        &mut line_budget,
    ) {
        return None;
    }
    if !push_line(&mut out, &old_header, &mut line_budget) {
        return None;
    }
    if !push_line(&mut out, &new_header, &mut line_budget) {
        return None;
    }

    for (hunk_start, hunk_end) in hunks {
        let slice = &ops[hunk_start..hunk_end];
        let mut old_first: Option<usize> = None;
        let mut new_first: Option<usize> = None;
        let mut old_count = 0usize;
        let mut new_count = 0usize;

        for &op in slice {
            match op {
                DiffOp::Equal(oi, ni) => {
                    if old_first.is_none() {
                        old_first = Some(oi + 1);
                    }
                    if new_first.is_none() {
                        new_first = Some(ni + 1);
                    }
                    old_count += 1;
                    new_count += 1;
                }
                DiffOp::Delete(oi) => {
                    if old_first.is_none() {
                        old_first = Some(oi + 1);
                    }
                    old_count += 1;
                }
                DiffOp::Insert(ni) => {
                    if new_first.is_none() {
                        new_first = Some(ni + 1);
                    }
                    new_count += 1;
                }
            }
        }

        let old_start = if old_count == 0 {
            0
        } else {
            old_first.unwrap_or(1)
        };
        let new_start = if new_count == 0 {
            0
        } else {
            new_first.unwrap_or(1)
        };

        let header = format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@");
        if !push_line(&mut out, &header, &mut line_budget) {
            break;
        }

        let mut truncated = false;
        for &op in slice {
            let formatted = match op {
                DiffOp::Equal(oi, _) => format!(" {}", a[oi]),
                DiffOp::Delete(oi) => format!("-{}", a[oi]),
                DiffOp::Insert(ni) => format!("+{}", b[ni]),
            };
            if !push_line(&mut out, &formatted, &mut line_budget) {
                truncated = true;
                break;
            }
        }
        if truncated {
            break;
        }
    }

    Some(out)
}

pub fn normalize_tool_kind_name(raw_kind: &str) -> String {
    match raw_kind.trim().to_ascii_lowercase().as_str() {
        "edit" | "delete" | "move" | "write" | "filechange" | "file_change" | "file-change" => {
            "fileChange".to_string()
        }
        _ => raw_kind.trim().to_string(),
    }
}

/// Extracts fallback path and `(added_lines, removed_lines)` from ACP `content` diff blocks
/// (`[{ type: "diff", path, oldText, newText }]`), `locations`, or structured `diff` objects.
pub fn extract_acp_diff_and_path(container: &Value) -> (Option<String>, Option<usize>, Option<usize>) {
    let mut path = container
        .pointer("/locations/0/path")
        .or_else(|| container.pointer("/location/path"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let mut total_add = 0usize;
    let mut total_del = 0usize;
    let mut found_diff = false;

    if let Some(items) = container.get("content").and_then(Value::as_array) {
        for block in items {
            let block_type = block.get("type").and_then(Value::as_str).unwrap_or("");
            if block_type == "diff" || block.get("newText").is_some() || block.get("oldText").is_some() {
                if path.is_none() {
                    path = block
                        .get("path")
                        .or_else(|| block.get("filePath"))
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(str::to_string);
                }
                let old_text = block
                    .get("oldText")
                    .or_else(|| block.get("old_text"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let new_text = block
                    .get("newText")
                    .or_else(|| block.get("new_text"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let (add, del) = diff_line_counts(old_text, new_text);
                total_add += add;
                total_del += del;
                found_diff = true;
            }
        }
    }

    if !found_diff {
        let obj_add = container
            .pointer("/diff/additions")
            .or_else(|| container.get("addedLines"))
            .and_then(Value::as_u64)
            .map(|n| n as usize);
        let obj_del = container
            .pointer("/diff/deletions")
            .or_else(|| container.get("removedLines"))
            .and_then(Value::as_u64)
            .map(|n| n as usize);
        if obj_add.is_some() || obj_del.is_some() {
            return (path, Some(obj_add.unwrap_or(0)), Some(obj_del.unwrap_or(0)));
        }
        if let Some(diff_str) = container.get("diff").and_then(Value::as_str) {
            if let Some((add, del)) = unified_diff_line_counts(diff_str) {
                return (path, Some(add), Some(del));
            }
        }
    }

    if found_diff {
        (path, Some(total_add), Some(total_del))
    } else {
        (path, None, None)
    }
}

pub fn generic_tool_action(action: &str) -> bool {
    matches!(
        action.trim().to_ascii_lowercase().replace('_', " ").as_str(),
        "read" | "read file" | "edit" | "edit file" | "write" | "write file" | "file" | "tool" | "tool execution"
    )
}

pub fn normalize_workspace_mode(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "inherit" => Some("inherit".to_string()),
        "share" | "shared" => Some("share".to_string()),
        "branch" | "branched" => Some("branch".to_string()),
        _ => None,
    }
}

pub fn normalize_subagent_status(raw_status: &str, action: Option<&str>) -> String {
    if action.is_some_and(|a| a.eq_ignore_ascii_case("kill") || a.eq_ignore_ascii_case("kill_all")) {
        return "killed".to_string();
    }
    match raw_status.trim().to_ascii_lowercase().as_str() {
        "completed" | "done" | "succeeded" | "success" => "completed".to_string(),
        "failed" | "error" | "rejected" | "denied" | "errored" | "timed_out" | "timeout" => {
            "failed".to_string()
        }
        "killed" | "terminated" | "cancelled" | "canceled" => "killed".to_string(),
        "waiting" | "paused" | "requiresapproval" | "requires_approval" => "waiting".to_string(),
        _ => "running".to_string(),
    }
}

pub(super) fn value_failure_flag(val: &Value, depth: u8) -> bool {
    if depth > 2 {
        return false;
    }
    let Some(obj) = val.as_object() else {
        return false;
    };
    if obj
        .get("isError")
        .or_else(|| obj.get("is_error"))
        .and_then(Value::as_bool)
        == Some(true)
    {
        return true;
    }
    if obj.get("ok").and_then(Value::as_bool) == Some(false) {
        return true;
    }
    for key in ["exitCode", "exit_code", "exit", "returnCode", "return_code"] {
        if let Some(code) = obj.get(key).and_then(Value::as_i64) {
            if code != 0 {
                return true;
            }
        }
    }
    if let Some(status) = obj.get("status").and_then(Value::as_str) {
        if matches!(
            status.trim().to_ascii_lowercase().as_str(),
            "failed" | "error" | "rejected" | "denied" | "errored" | "timed_out" | "timeout"
        ) {
            return true;
        }
    }
    if let Some(err) = obj.get("error") {
        let non_empty = match err {
            Value::Null => false,
            Value::Bool(b) => *b,
            Value::String(s) => !s.trim().is_empty(),
            Value::Object(m) => !m.is_empty(),
            Value::Array(a) => !a.is_empty(),
            Value::Number(_) => true,
        };
        if non_empty {
            return true;
        }
    }
    for nested_key in ["state", "metadata", "rawOutput", "output", "result"] {
        if let Some(nested) = obj.get(nested_key) {
            if value_failure_flag(nested, depth + 1) {
                return true;
            }
        }
    }
    false
}

/// Returns `true` when `output` is a blocking `wait` slice timeout receipt (either
/// raw JSON `{"op":"wait","status":"failed","error":"timeout",...}` or the non-error
/// `"still running after ... wait slice"` handoff text). A wait-slice timeout means the
/// child subagent is still alive, NOT that it failed.
pub fn is_wait_timeout_receipt(output: Option<&str>) -> bool {
    let Some(raw) = output.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("still running after ") && lower.contains("wait slice") {
        return true;
    }
    if let Some(parsed) = parse_output_json(Some(raw)) {
        let receipt = parsed.get("receipt").unwrap_or(&parsed);
        let is_timeout_err = receipt
            .get("error")
            .and_then(Value::as_str)
            .is_some_and(|e| e.trim().eq_ignore_ascii_case("timeout"));
        if is_timeout_err {
            let op_is_wait = receipt
                .get("op")
                .and_then(Value::as_str)
                .is_some_and(|op| op.trim().eq_ignore_ascii_case("wait"));
            let has_thread_addr = receipt
                .get("address")
                .and_then(Value::as_str)
                .is_some_and(|addr| {
                    let trimmed = addr.trim();
                    trimmed.starts_with("thread:") || trimmed.starts_with("remote:")
                });
            if op_is_wait || has_thread_addr {
                return true;
            }
        }
    }
    false
}

/// Returns `true` when any status, exit code, ACP error flag, or JSON receipt indicates failure.
pub fn response_indicates_failure(
    raw_status: &str,
    meta_val: Option<&Value>,
    parsed_output: Option<&Value>,
    output: Option<&str>,
) -> bool {
    if matches!(
        raw_status.trim().to_ascii_lowercase().as_str(),
        "failed" | "error" | "rejected" | "denied" | "errored" | "timed_out" | "timeout"
    ) {
        return true;
    }
    if meta_val.is_some_and(|v| value_failure_flag(v, 0)) {
        return true;
    }
    if parsed_output.is_some_and(|v| value_failure_flag(v, 0)) {
        return true;
    }
    if parsed_output.is_none() {
        if let Some(parsed) = parse_output_json(output) {
            if value_failure_flag(&parsed, 0) {
                return true;
            }
        }
    }
    false
}

fn match_fenced_opener(chars: &[char], line_start: usize) -> Option<(char, usize, usize)> {
    let mut p = line_start;
    while p < chars.len() && matches!(chars[p], ' ' | '\t') {
        p += 1;
    }
    if p >= chars.len() || !matches!(chars[p], '`' | '~') {
        return None;
    }
    let fence_char = chars[p];
    let mut fence_len = 0;
    while p + fence_len < chars.len() && chars[p + fence_len] == fence_char {
        fence_len += 1;
    }
    if fence_len < 3 {
        return None;
    }
    let mut line_end = p + fence_len;
    while line_end < chars.len() && chars[line_end] != '\n' {
        if fence_char == '`' && chars[line_end] == '`' {
            // Backtick info strings cannot contain backticks; treat e.g. ```@foo``` as inline code.
            return None;
        }
        line_end += 1;
    }
    let next_line = (line_end + 1).min(chars.len());
    Some((fence_char, fence_len, next_line))
}

fn skip_fenced_block(chars: &[char], mut pos: usize, fence_char: char, fence_len: usize) -> usize {
    while pos < chars.len() {
        let mut p = pos;
        while p < chars.len() && matches!(chars[p], ' ' | '\t') {
            p += 1;
        }
        let mut count = 0;
        while p + count < chars.len() && chars[p + count] == fence_char {
            count += 1;
        }
        let mut line_end = p + count;
        let mut trailing_ok = count >= fence_len;
        while line_end < chars.len() && chars[line_end] != '\n' {
            if !matches!(chars[line_end], ' ' | '\t' | '\r') {
                trailing_ok = false;
            }
            line_end += 1;
        }
        let next_line = (line_end + 1).min(chars.len());
        if trailing_ok {
            return next_line;
        }
        pos = next_line;
    }
    chars.len()
}

fn find_inline_code_close(chars: &[char], after_open: usize, tick_len: usize) -> Option<usize> {
    let mut j = after_open;
    while j < chars.len() {
        if chars[j] == '\n' {
            let mut k = j + 1;
            while k < chars.len() && matches!(chars[k], ' ' | '\t' | '\r') {
                k += 1;
            }
            if k < chars.len() && chars[k] == '\n' {
                return None;
            }
            j += 1;
            continue;
        }
        if chars[j] == '`' {
            let mut run = 0;
            while j + run < chars.len() && chars[j + run] == '`' {
                run += 1;
            }
            if run == tick_len {
                return Some(j + run);
            }
            j += run;
            continue;
        }
        j += 1;
    }
    None
}

pub fn extract_mentions(text: &str) -> Vec<String> {
    let mut mentions = Vec::new();
    let chars: Vec<char> = text.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if i == 0 || chars[i - 1] == '\n' {
            if let Some((fence_char, fence_len, body_start)) = match_fenced_opener(&chars, i) {
                i = skip_fenced_block(&chars, body_start, fence_char, fence_len);
                continue;
            }
        }
        if chars[i] == '`' {
            let mut tick_len = 0;
            while i + tick_len < chars.len() && chars[i + tick_len] == '`' {
                tick_len += 1;
            }
            if let Some(close_end) = find_inline_code_close(&chars, i + tick_len, tick_len) {
                i = close_end;
            } else {
                i += tick_len;
            }
            continue;
        }
        if chars[i] == '@' {
            let prev_ok = i == 0 || !chars[i - 1].is_alphanumeric();
            if prev_ok && i + 1 < chars.len() {
                let mut end = i + 1;
                if chars[end] == '#' {
                    end += 1;
                }
                let start_ident = end;
                while end < chars.len()
                    && (chars[end].is_alphanumeric() || matches!(chars[end], '_' | '-'))
                {
                    end += 1;
                }
                if end > start_ident {
                    let tag: String = chars[i..end].iter().collect();
                    if !mentions.contains(&tag) {
                        mentions.push(tag);
                    }
                    i = end;
                    continue;
                }
            }
        }
        i += 1;
    }
    mentions
}

#[cfg(test)]
mod tests {
    use super::{build_unified_diff, diff_line_counts, extract_mentions, unified_diff_line_counts};

    #[test]
    fn build_unified_diff_generates_canonical_hunks_and_matches_line_counts() {
        let before = "line1\nline2\nold3\nline4\nline5\n";
        let after = "line1\nline2\nnew3a\nnew3b\nline4\nline5\n";

        let patch = build_unified_diff("src/app.ts", before, after, 2, 200, 32_768)
            .expect("expected unified diff");
        assert!(patch.contains("diff --git a/src/app.ts b/src/app.ts"));
        assert!(patch.contains("--- a/src/app.ts"));
        assert!(patch.contains("+++ b/src/app.ts"));
        assert!(patch.contains("@@ -1,5 +1,6 @@"));
        assert!(patch.contains("-old3"));
        assert!(patch.contains("+new3a"));
        assert!(patch.contains("+new3b"));
        assert_eq!(
            unified_diff_line_counts(&patch),
            Some(diff_line_counts(before, after))
        );
    }

    #[test]
    fn build_unified_diff_handles_create_delete_identical_and_bounds() {
        assert_eq!(
            build_unified_diff("src/same.ts", "a\nb\n", "a\nb\n", 3, 200, 32_768),
            None
        );

        let created = build_unified_diff("src/new.ts", "", "hello\nworld\n", 3, 200, 32_768)
            .expect("created patch");
        assert!(created.contains("--- /dev/null"));
        assert!(created.contains("+++ b/src/new.ts"));
        assert!(created.contains("@@ -0,0 +1,2 @@"));

        let deleted = build_unified_diff("src/old.ts", "gone\n", "", 3, 200, 32_768)
            .expect("deleted patch");
        assert!(deleted.contains("--- a/src/old.ts"));
        assert!(deleted.contains("+++ /dev/null"));
        assert!(deleted.contains("@@ -1,1 +0,0 @@"));

        let big_before = (0..120).map(|i| format!("before-{i}")).collect::<Vec<_>>().join("\n");
        let big_after = (0..120).map(|i| format!("after-{i}")).collect::<Vec<_>>().join("\n");
        let bounded = build_unified_diff("src/big.ts", &big_before, &big_after, 3, 24, 1_024)
            .expect("bounded patch");
        assert!(bounded.lines().count() <= 24);
        assert!(bounded.len() <= 1_024);
    }

    #[test]
    fn extract_mentions_skips_inline_and_fenced_code() {
        assert_eq!(extract_mentions("`@tracker`"), Vec::<String>::new());
        assert_eq!(extract_mentions("``@tracker`` and ```@inline-block```"), Vec::<String>::new());

        let fenced = "```rust\n// @hunter and @all\nlet s = \"@tracker\";\n```\n";
        assert_eq!(extract_mentions(fenced), Vec::<String>::new());

        let tilde_fenced = "~~~md\n@hunter-1\n~~~\nPing @sentinel\n";
        assert_eq!(extract_mentions(tilde_fenced), vec!["@sentinel".to_string()]);

        let mixed = "Hey @coordinator, avoid `@tracker-prompts` and review @#backend and @hunter-1 plus @all.\n```\n@ghost\n```\n";
        assert_eq!(
            extract_mentions(mixed),
            vec![
                "@coordinator".to_string(),
                "@#backend".to_string(),
                "@hunter-1".to_string(),
                "@all".to_string(),
            ]
        );
    }

    #[test]
    fn extract_mentions_ignores_unmatched_backtick() {
        let text = "stray ` backtick before @coordinator\n\nNext para @tracker";
        assert_eq!(
            extract_mentions(text),
            vec!["@coordinator".to_string(), "@tracker".to_string()]
        );
    }
}

