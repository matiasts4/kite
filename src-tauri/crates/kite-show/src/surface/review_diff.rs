//! `review` interactive surface + Myers line diff engine with 3-line unified hunk context.

use std::collections::HashSet;
use std::path::Path;

use serde_json::{json, Map, Value};

use super::{apply_nullable_field, insert_opt_str, opt_bool, opt_str, parse_code_ref, req_str};

const MAX_REVIEW_FILES: usize = 50;
const MAX_REVIEW_HUNKS: usize = 300;
const MAX_REVIEW_LINES: usize = 6000;
const CONTEXT_LINES: usize = 3;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum DiffOp {
    Context,
    Delete,
    Insert,
}

#[derive(Debug, Clone)]
struct DiffLine {
    kind: DiffOp,
    text: String,
    old_line: Option<usize>,
    new_line: Option<usize>,
}

/// Computes an optimal shortest-edit-script line diff using Eugene Myers' O((N+M)D) algorithm.
fn myers_line_diff<'a>(old_lines: &[&'a str], new_lines: &[&'a str]) -> Vec<DiffLine> {
    let n = old_lines.len();
    let m = new_lines.len();
    if n == 0 && m == 0 {
        return Vec::new();
    }
    if n == 0 {
        return new_lines
            .iter()
            .enumerate()
            .map(|(i, s)| DiffLine {
                kind: DiffOp::Insert,
                text: (*s).to_string(),
                old_line: None,
                new_line: Some(i + 1),
            })
            .collect();
    }
    if m == 0 {
        return old_lines
            .iter()
            .enumerate()
            .map(|(i, s)| DiffLine {
                kind: DiffOp::Delete,
                text: (*s).to_string(),
                old_line: Some(i + 1),
                new_line: None,
            })
            .collect();
    }

    let max_d = n + m;
    let offset = max_d as isize;
    let mut v = vec![0usize; 2 * max_d + 1];
    let mut trace: Vec<Vec<usize>> = Vec::new();

    'outer: for d in 0..=max_d {
        trace.push(v.clone());
        let d_i = d as isize;
        let mut k = -d_i;
        while k <= d_i {
            let idx = (k + offset) as usize;
            let mut x = if k == -d_i || (k != d_i && v[idx - 1] < v[idx + 1]) {
                v[idx + 1]
            } else {
                v[idx - 1] + 1
            };
            let mut y = (x as isize - k) as usize;
            while x < n && y < m && old_lines[x] == new_lines[y] {
                x += 1;
                y += 1;
            }
            v[idx] = x;
            if x >= n && y >= m {
                break 'outer;
            }
            k += 2;
        }
    }

    // Backtrack edit script
    let mut rev_ops: Vec<(DiffOp, usize, usize)> = Vec::new();
    let mut x = n;
    let mut y = m;
    for d in (0..trace.len()).rev() {
        let v_prev = &trace[d];
        let d_i = d as isize;
        let k = x as isize - y as isize;
        let prev_k = if d == 0 {
            0
        } else if k == -d_i
            || (k != d_i
                && v_prev[(k - 1 + offset) as usize] < v_prev[(k + 1 + offset) as usize])
        {
            k + 1
        } else {
            k - 1
        };
        let prev_x = if d == 0 {
            0
        } else {
            v_prev[(prev_k + offset) as usize]
        };
        let prev_y = (prev_x as isize - prev_k) as usize;

        while x > prev_x && y > prev_y {
            x -= 1;
            y -= 1;
            rev_ops.push((DiffOp::Context, x, y));
        }
        if d > 0 {
            if x == prev_x {
                y -= 1;
                rev_ops.push((DiffOp::Insert, x, y));
            } else {
                x -= 1;
                rev_ops.push((DiffOp::Delete, x, y));
            }
        }
    }
    rev_ops.reverse();

    rev_ops
        .into_iter()
        .map(|(kind, oi, ni)| match kind {
            DiffOp::Context => DiffLine {
                kind,
                text: old_lines[oi].to_string(),
                old_line: Some(oi + 1),
                new_line: Some(ni + 1),
            },
            DiffOp::Delete => DiffLine {
                kind,
                text: old_lines[oi].to_string(),
                old_line: Some(oi + 1),
                new_line: None,
            },
            DiffOp::Insert => DiffLine {
                kind,
                text: new_lines[ni].to_string(),
                old_line: None,
                new_line: Some(ni + 1),
            },
        })
        .collect()
}

pub fn build_hunks_from_before_after(file_slug: &str, before: &str, after: &str) -> Vec<Value> {
    let old_lines: Vec<&str> = if before.is_empty() {
        Vec::new()
    } else {
        before.lines().collect()
    };
    let new_lines: Vec<&str> = if after.is_empty() {
        Vec::new()
    } else {
        after.lines().collect()
    };
    let diff = myers_line_diff(&old_lines, &new_lines);
    let change_indices: Vec<usize> = diff
        .iter()
        .enumerate()
        .filter_map(|(i, dl)| (dl.kind != DiffOp::Context).then_some(i))
        .collect();
    if change_indices.is_empty() {
        return Vec::new();
    }

    // Group changes within 2 * CONTEXT_LINES of each other into unified hunks
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for &idx in &change_indices {
        let start = idx.saturating_sub(CONTEXT_LINES);
        let end = (idx + CONTEXT_LINES + 1).min(diff.len());
        if let Some(last) = ranges.last_mut() {
            if start <= last.1 {
                last.1 = last.1.max(end);
                continue;
            }
        }
        ranges.push((start, end));
    }

    let mut hunks = Vec::with_capacity(ranges.len());
    for (hi, (start, end)) in ranges.into_iter().enumerate() {
        let slice = &diff[start..end];
        let old_start = slice
            .iter()
            .find_map(|l| l.old_line)
            .unwrap_or(1);
        let new_start = slice
            .iter()
            .find_map(|l| l.new_line)
            .unwrap_or(1);
        let old_count = slice.iter().filter(|l| l.kind != DiffOp::Insert).count();
        let new_count = slice.iter().filter(|l| l.kind != DiffOp::Delete).count();
        let header = format!("@@ -{old_start},{old_count} +{new_start},{new_count} @@");
        let lines: Vec<Value> = slice
            .iter()
            .map(|l| {
                let kind = match l.kind {
                    DiffOp::Context => "context",
                    DiffOp::Delete => "del",
                    DiffOp::Insert => "add",
                };
                json!({ "kind": kind, "text": l.text })
            })
            .collect();
        hunks.push(json!({
            "id": format!("{file_slug}-h{}", hi + 1),
            "header": header,
            "oldStart": old_start,
            "newStart": new_start,
            "lines": lines,
        }));
    }
    hunks
}

fn normalize_hunk_line(val: &Value, ptr: &str) -> Result<Value, String> {
    if let Some(s) = val.as_str() {
        if let Some(rest) = s.strip_prefix('+') {
            return Ok(json!({ "kind": "add", "text": rest }));
        }
        if let Some(rest) = s.strip_prefix('-') {
            return Ok(json!({ "kind": "del", "text": rest }));
        }
        if let Some(rest) = s.strip_prefix(' ') {
            return Ok(json!({ "kind": "context", "text": rest }));
        }
        return Ok(json!({ "kind": "context", "text": s }));
    }
    if let Some(obj) = val.as_object() {
        let kind = req_str(obj, "kind", &format!("{ptr}/kind"))?.to_ascii_lowercase();
        let norm_kind = match kind.as_str() {
            "add" | "insert" | "+" => "add",
            "del" | "delete" | "remove" | "-" => "del",
            "context" | "ctx" | "equal" | " " => "context",
            _ => {
                return Err(format!(
                    "at {ptr}/kind: invalid diff line kind '{kind}'; expected add, del, context"
                ))
            }
        };
        let text = obj
            .get("text")
            .and_then(Value::as_str)
            .ok_or_else(|| format!("at {ptr}/text: expected string"))?;
        return Ok(json!({ "kind": norm_kind, "text": text }));
    }
    Err(format!(
        "at {ptr}: expected diff line string (\"+...\"/\"-...\"/\" ...\") or {{kind, text}}"
    ))
}

fn slugify_file_path(path: &str) -> String {
    let mut out = String::new();
    for ch in path.chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        "file".to_string()
    } else {
        trimmed.chars().take(24).collect()
    }
}

pub fn normalize_review(raw: &Value, workspace_root: Option<&Path>) -> Result<Value, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "at /spec: review spec must be an object".to_string())?;
    let summary = opt_str(obj, "summary", "/spec/summary")?;
    let raw_files = obj
        .get("files")
        .and_then(Value::as_array)
        .ok_or_else(|| "at /spec/files: review requires a 'files' array".to_string())?;
    if raw_files.is_empty() || raw_files.len() > MAX_REVIEW_FILES {
        return Err(format!(
            "at /spec/files: expected 1..={MAX_REVIEW_FILES} files (got {})",
            raw_files.len()
        ));
    }

    let mut total_hunks = 0usize;
    let mut total_lines = 0usize;
    let mut seen_hunk_ids = HashSet::new();
    let mut files = Vec::with_capacity(raw_files.len());

    for (fi, f) in raw_files.iter().enumerate() {
        let f_ptr = format!("/spec/files/{fi}");
        let f_obj = f
            .as_object()
            .ok_or_else(|| format!("at {f_ptr}: file entry must be an object"))?;
        let raw_path = req_str(f_obj, "path", &format!("{f_ptr}/path"))?;
        // Validate path confinement via CodeRef parser
        let confined = parse_code_ref(
            &Value::String(raw_path),
            workspace_root,
            &format!("{f_ptr}/path"),
        )?
        .ok_or_else(|| format!("at {f_ptr}/path: invalid file path"))?
        .path;
        let lang = opt_str(f_obj, "language", &format!("{f_ptr}/language"))?;
        let file_slug = slugify_file_path(&confined);

        let raw_hunks: Vec<Value> = if let Some(arr) = f_obj.get("hunks").and_then(Value::as_array)
        {
            arr.clone()
        } else if f_obj.contains_key("before") || f_obj.contains_key("after") {
            let before = f_obj
                .get("before")
                .and_then(Value::as_str)
                .unwrap_or("");
            let after = f_obj
                .get("after")
                .and_then(Value::as_str)
                .unwrap_or("");
            build_hunks_from_before_after(&file_slug, before, after)
        } else {
            return Err(format!(
                "at {f_ptr}: file '{confined}' requires either 'hunks' array or 'before'/'after' strings"
            ));
        };

        let mut norm_hunks = Vec::with_capacity(raw_hunks.len());
        for (hi, h) in raw_hunks.iter().enumerate() {
            total_hunks += 1;
            if total_hunks > MAX_REVIEW_HUNKS {
                return Err(format!(
                    "at {f_ptr}/hunks: total hunks exceed maximum of {MAX_REVIEW_HUNKS}"
                ));
            }
            let h_ptr = format!("{f_ptr}/hunks/{hi}");
            let h_obj = h
                .as_object()
                .ok_or_else(|| format!("at {h_ptr}: hunk must be an object"))?;
            let id = opt_str(h_obj, "id", &format!("{h_ptr}/id"))?
                .unwrap_or_else(|| format!("{file_slug}-h{}", hi + 1));
            if !seen_hunk_ids.insert(id.clone()) {
                return Err(format!("at {h_ptr}/id: duplicate hunk id '{id}'"));
            }
            let old_start = h_obj
                .get("oldStart")
                .and_then(Value::as_u64)
                .unwrap_or(1)
                .max(1);
            let new_start = h_obj
                .get("newStart")
                .and_then(Value::as_u64)
                .unwrap_or(old_start)
                .max(1);
            let raw_lines = h_obj
                .get("lines")
                .and_then(Value::as_array)
                .ok_or_else(|| format!("at {h_ptr}/lines: hunk requires 'lines' array"))?;
            let mut norm_lines = Vec::with_capacity(raw_lines.len());
            for (li, l) in raw_lines.iter().enumerate() {
                total_lines += 1;
                if total_lines > MAX_REVIEW_LINES {
                    return Err(format!(
                        "at {h_ptr}/lines: total review lines exceed maximum of {MAX_REVIEW_LINES}"
                    ));
                }
                norm_lines.push(normalize_hunk_line(l, &format!("{h_ptr}/lines/{li}"))?);
            }
            let header = opt_str(h_obj, "header", &format!("{h_ptr}/header"))?.unwrap_or_else(
                || {
                    let oc = norm_lines
                        .iter()
                        .filter(|l| l.get("kind").and_then(Value::as_str) != Some("add"))
                        .count();
                    let nc = norm_lines
                        .iter()
                        .filter(|l| l.get("kind").and_then(Value::as_str) != Some("del"))
                        .count();
                    format!("@@ -{old_start},{oc} +{new_start},{nc} @@")
                },
            );
            let note = opt_str(h_obj, "note", &format!("{h_ptr}/note"))?;
            let decision = match opt_str(h_obj, "decision", &format!("{h_ptr}/decision"))? {
                None => None,
                Some(d) => {
                    let l = d.to_ascii_lowercase();
                    if !matches!(l.as_str(), "accepted" | "rejected") {
                        return Err(format!(
                            "at {h_ptr}/decision: invalid decision '{d}'; expected accepted or rejected"
                        ));
                    }
                    Some(l)
                }
            };
            let comment = opt_str(h_obj, "comment", &format!("{h_ptr}/comment"))?;
            let applied =
                opt_bool(h_obj, "applied", &format!("{h_ptr}/applied"))?.unwrap_or(false);

            let mut h_out = Map::new();
            h_out.insert("id".to_string(), Value::String(id));
            h_out.insert("header".to_string(), Value::String(header));
            h_out.insert("oldStart".to_string(), json!(old_start));
            h_out.insert("newStart".to_string(), json!(new_start));
            h_out.insert("lines".to_string(), Value::Array(norm_lines));
            insert_opt_str(&mut h_out, "note", note);
            insert_opt_str(&mut h_out, "decision", decision);
            insert_opt_str(&mut h_out, "comment", comment);
            if applied {
                h_out.insert("applied".to_string(), Value::Bool(true));
            }
            norm_hunks.push(Value::Object(h_out));
        }

        let mut f_out = Map::new();
        f_out.insert("path".to_string(), Value::String(confined));
        insert_opt_str(&mut f_out, "language", lang);
        f_out.insert("hunks".to_string(), Value::Array(norm_hunks));
        files.push(Value::Object(f_out));
    }

    let mut out = Map::new();
    insert_opt_str(&mut out, "summary", summary);
    out.insert("files".to_string(), Value::Array(files));
    Ok(Value::Object(out))
}

pub fn patch_review(
    current: &Value,
    patch_val: &Value,
    workspace_root: Option<&Path>,
) -> Result<Value, String> {
    let cur = current
        .as_object()
        .ok_or_else(|| "current review spec is not an object".to_string())?;
    let p = patch_val
        .as_object()
        .ok_or_else(|| "at /patch: expected object".to_string())?;

    let mut next = cur.clone();
    apply_nullable_field(&mut next, p, "summary");

    let rm = p.get("remove").and_then(Value::as_object);
    let rm_files: HashSet<String> = rm
        .and_then(|r| r.get("files"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let rm_hunks: HashSet<String> = rm
        .and_then(|r| r.get("hunks"))
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();
    let applied_ids: HashSet<String> = p
        .get("applied")
        .and_then(Value::as_array)
        .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
        .unwrap_or_default();

    let mut files: Vec<Value> = next
        .get("files")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter(|f| {
            f.get("path")
                .and_then(Value::as_str)
                .is_none_or(|path| !rm_files.contains(path))
        })
        .map(|mut f| {
            if let Some(hunks) = f.get_mut("hunks").and_then(Value::as_array_mut) {
                hunks.retain(|h| {
                    h.get("id")
                        .and_then(Value::as_str)
                        .is_none_or(|id| !rm_hunks.contains(id))
                });
                for h in hunks.iter_mut() {
                    if let Some(ho) = h.as_object_mut() {
                        if ho
                            .get("id")
                            .and_then(Value::as_str)
                            .is_some_and(|id| applied_ids.contains(id))
                        {
                            ho.insert("applied".to_string(), Value::Bool(true));
                        }
                    }
                }
            }
            f
        })
        .collect();

    if let Some(p_hunks) = p.get("hunks").and_then(Value::as_array) {
        for ph in p_hunks {
            let Some(ph_obj) = ph.as_object() else {
                continue;
            };
            let Some(hid) = ph_obj.get("id").and_then(Value::as_str) else {
                continue;
            };
            for f in &mut files {
                if let Some(hunks) = f.get_mut("hunks").and_then(Value::as_array_mut) {
                    if let Some(ex) = hunks
                        .iter_mut()
                        .find(|h| h.get("id").and_then(Value::as_str) == Some(hid))
                    {
                        if let Some(t) = ex.as_object_mut() {
                            for k in ["note", "decision", "comment", "applied"] {
                                apply_nullable_field(t, ph_obj, k);
                            }
                        }
                    }
                }
            }
        }
    }

    if let Some(p_files) = p.get("files").and_then(Value::as_array) {
        for pf in p_files {
            let Some(pf_obj) = pf.as_object() else {
                continue;
            };
            let path = req_str(pf_obj, "path", "/patch/files/path")?;
            if let Some(ex) = files
                .iter_mut()
                .find(|f| f.get("path").and_then(Value::as_str) == Some(path.as_str()))
            {
                *ex = pf.clone();
            } else {
                files.push(pf.clone());
            }
        }
    }

    next.insert("files".to_string(), Value::Array(files));
    normalize_review(&Value::Object(next), workspace_root)
}

pub fn summarize_review(id: &str, title: &str, version: u32, spec: &Value) -> String {
    let files = spec
        .get("files")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    let mut total = 0usize;
    let mut accepted = 0usize;
    let mut rejected = 0usize;
    let mut applied = 0usize;
    for f in files {
        if let Some(hunks) = f.get("hunks").and_then(Value::as_array) {
            for h in hunks {
                total += 1;
                match h.get("decision").and_then(Value::as_str) {
                    Some("accepted") => accepted += 1,
                    Some("rejected") => rejected += 1,
                    _ => {}
                }
                if h.get("applied").and_then(Value::as_bool) == Some(true) {
                    applied += 1;
                }
            }
        }
    }
    format!(
        "Code review \"{title}\" ({id}, v{version}): {} file(s), {total} hunk(s) ({accepted} accepted, {rejected} rejected, {applied} applied).",
        files.len()
    )
}
