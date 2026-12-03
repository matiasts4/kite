use std::collections::BTreeMap;

fn is_pytest_banner(trimmed: &str, keyword: &str) -> bool {
    trimmed.starts_with("===") && trimmed.ends_with("===") && trimmed.contains(keyword)
}

pub fn filter_pytest(output: &str, exit_code: i32) -> Option<(&'static str, String)> {
    let mut kept = Vec::new();
    let mut in_failures = false;

    for line in output.lines() {
        let t = line.trim();
        if t.contains(" PASSED") && !in_failures {
            continue;
        }
        if is_pytest_banner(t, " FAILURES ")
            || is_pytest_banner(t, " ERRORS ")
            || t.starts_with("___ ")
        {
            in_failures = true;
            kept.push(line.to_string());
            continue;
        }
        if t.starts_with("===") && t.ends_with("===") && t.contains(' ') {
            in_failures = false;
            kept.push(t.to_string());
            continue;
        }
        if in_failures
            || t.starts_with("E   ")
            || t.contains(" FAILED")
            || t.starts_with("FAILED ")
            || t.contains(" ERROR")
            || t.starts_with("ERROR ")
        {
            kept.push(line.to_string());
        }
    }

    if kept.is_empty() && exit_code == 0 {
        return None;
    }
    if kept.is_empty() {
        return None;
    }
    Some(("pytest", kept.join("\n")))
}

fn windows_drive_prefix_len(s: &str) -> usize {
    let b = s.as_bytes();
    if b.len() >= 3
        && b[0].is_ascii_alphabetic()
        && b[1] == b':'
        && (b[2] == b'\\' || b[2] == b'/')
    {
        2
    } else {
        0
    }
}

fn parse_lint_line(s: &str) -> Option<(&str, &str, &str)> {
    let prefix = windows_drive_prefix_len(s);
    let rel_colon = s[prefix..].find(':')?;
    let colon1 = prefix + rel_colon;
    let file = &s[..colon1];
    let after = &s[colon1 + 1..];
    let (line_no, rest) = after.split_once(':')?;
    if file.is_empty() || line_no.is_empty() || !line_no.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    Some((file, line_no, rest))
}

fn parse_ruff_arrow_loc(loc: &str) -> Option<(&str, &str, Option<&str>)> {
    let prefix = windows_drive_prefix_len(loc);
    let rel_colon = loc[prefix..].find(':')?;
    let colon1 = prefix + rel_colon;
    let file = &loc[..colon1];
    let after = &loc[colon1 + 1..];
    if file.is_empty() {
        return None;
    }
    if let Some((line_no, col)) = after.split_once(':') {
        if !line_no.is_empty()
            && line_no.bytes().all(|b| b.is_ascii_digit())
            && !col.is_empty()
            && col.bytes().all(|b| b.is_ascii_digit())
        {
            return Some((file, line_no, Some(col)));
        }
    } else if !after.is_empty() && after.bytes().all(|b| b.is_ascii_digit()) {
        return Some((file, after, None));
    }
    None
}

fn is_ruff_frame_line(t: &str) -> bool {
    t == "|"
        || t.starts_with("| ")
        || t.starts_with("= help:")
        || t.starts_with("help:")
        || t.starts_with("= note:")
        || t.starts_with("note:")
        || t.split_once('|').is_some_and(|(lhs, _)| {
            !lhs.trim().is_empty() && lhs.trim().bytes().all(|b| b.is_ascii_digit())
        })
}

pub fn filter_python_lint(output: &str) -> Option<(&'static str, String)> {
    let mut grouped: BTreeMap<String, Vec<String>> = BTreeMap::new();
    let mut tail = Vec::new();
    let mut pending_header: Option<String> = None;
    let mut in_ruff_frame = false;

    for line in output.lines() {
        let t = line.trim();
        if t.is_empty() {
            if let Some(prev) = pending_header.take() {
                tail.push(prev);
            }
            in_ruff_frame = false;
            continue;
        }
        if let Some((file, line_no, rest)) = parse_lint_line(t) {
            if let Some(prev) = pending_header.take() {
                tail.push(prev);
            }
            in_ruff_frame = false;
            grouped
                .entry(file.to_string())
                .or_default()
                .push(format!("  {line_no}:{}", rest.trim_start()));
            continue;
        }
        if let Some(loc) = t.strip_prefix("--> ").map(str::trim) {
            if let Some((file, line_no, col_opt)) = parse_ruff_arrow_loc(loc) {
                let entry = match (col_opt, pending_header.take()) {
                    (Some(col), Some(h)) => format!("  {line_no}:{col}: {}", h.trim()),
                    (Some(col), None) => format!("  {line_no}:{col}"),
                    (None, Some(h)) => format!("  {line_no}: {}", h.trim()),
                    (None, None) => format!("  {line_no}"),
                };
                grouped.entry(file.to_string()).or_default().push(entry);
                in_ruff_frame = true;
                continue;
            }
        }
        if in_ruff_frame && is_ruff_frame_line(t) {
            continue;
        }
        in_ruff_frame = false;
        if let Some(prev) = pending_header.replace(line.to_string()) {
            tail.push(prev);
        }
    }
    if let Some(last) = pending_header.take() {
        tail.push(last);
    }

    if grouped.is_empty() {
        return None;
    }

    let mut out = Vec::new();
    for (file, rows) in grouped {
        out.push(format!("{file} ({}):", rows.len()));
        out.extend(rows);
    }
    out.extend(tail);
    Some(("python_lint", out.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preserves_pytest_errors_section_and_skips_passing_tests() {
        let raw = "\
tests/test_ok.py::test_alpha PASSED
=== ERRORS ===
___ ERROR collecting tests/test_broken.py ___
ImportError while importing test module 'tests/test_broken.py'.
tests/test_broken.py:3: in <module>
    import missing_pkg
E   ModuleNotFoundError: No module named 'missing_pkg'
=== short test summary info ===
ERROR tests/test_broken.py
=== 1 passed, 1 error in 0.14s ===
";
        let (_, out) = filter_pytest(raw, 2).unwrap();
        assert!(!out.contains("test_alpha PASSED"));
        assert!(out.contains("=== ERRORS ==="));
        assert!(out.contains("ImportError while importing test module"));
        assert!(out.contains("ModuleNotFoundError: No module named 'missing_pkg'"));
        assert!(out.contains("ERROR tests/test_broken.py"));
    }

    #[test]
    fn parses_windows_drive_paths_and_multiline_ruff_diagnostics_in_python_lint() {
        let raw = "\
C:\\repo\\app.py:12:5: E501 Line too long (95 > 88)
C:\\repo\\app.py:18:1: F401 `sys` imported but unused
F401 [*] `os` imported but unused
 --> C:\\repo\\utils.py:3:8
  |
3 | import os
  |        ^^
  |
help: Remove unused import: `os`

Found 3 errors.
";
        let (_, out) = filter_python_lint(raw).unwrap();
        assert!(out.contains("C:\\repo\\app.py (2):"), "out:\n{out}");
        assert!(out.contains("  12:5: E501 Line too long"), "out:\n{out}");
        assert!(out.contains("C:\\repo\\utils.py (1):"), "out:\n{out}");
        assert!(
            out.contains("  3:8: F401 [*] `os` imported but unused"),
            "out:\n{out}"
        );
        assert!(out.contains("Found 3 errors."), "out:\n{out}");
    }
}
