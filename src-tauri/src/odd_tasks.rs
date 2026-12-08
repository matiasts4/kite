// Kite Code — ODD Task Store (Outcome-Driven Development)
// File-based task repository under <workspace>/.kite/tasks/<slug>.md
//
// Follows benchmarked non-blocking task runner principles:
// "Pass spec by reference, never paraphrase. Subagents read .kite/tasks/<slug>.md verbatim."

use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_ODD_SPEC_BYTES: u64 = 512 * 1024;
const MAX_ODD_FILES_SCANNED: usize = 300;
const MAX_OBJECTIVE_CHARS: usize = 240;
const MAX_SPEC_RANGE_EXPANSION: u32 = 16;

fn now_unix_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
}

fn now_unix_ms_u64() -> u64 {
    u64::try_from(now_unix_ms()).unwrap_or(u64::MAX)
}

/// Convert a title or phrase into a clean URL-friendly kebab-case slug
pub fn slugify(title: &str) -> String {
    let mut result = String::new();
    let mut last_was_dash = false;

    for ch in title.chars() {
        if ch.is_ascii_alphanumeric() {
            result.push(ch.to_ascii_lowercase());
            last_was_dash = false;
        } else if ch == ' ' || ch == '-' || ch == '_' || ch == '.' || ch == '/' || ch == '\\' {
            if !last_was_dash && !result.is_empty() {
                result.push('-');
                last_was_dash = true;
            }
        }
    }

    let trimmed = result.trim_matches('-');
    if trimmed.is_empty() {
        "task".to_string()
    } else {
        trimmed.to_string()
    }
}

fn resolve_tasks_dir(cwd_opt: Option<&str>) -> PathBuf {
    let base = cwd_opt
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")));
    base.join(".kite").join("tasks")
}

#[derive(Debug, Serialize, Deserialize)]
pub struct OddTaskSummary {
    pub slug: String,
    pub title: String,
    pub status: String,
    pub engine: String,
    pub relative_path: String,
    pub total_checks: usize,
    pub completed_checks: usize,
    pub modified_at_unix_ms: u128,
}

/// Creates a new ODD specification task file under .kite/tasks/<slug>.md
///
/// Returns:
/// {
///   "success": true,
///   "slug": "20261018-login-oauth",
///   "taskFilePath": "E:/kite/.kite/tasks/20261018-login-oauth.md",
///   "relativePath": ".kite/tasks/20261018-login-oauth.md",
///   "subagentPrompt": "Desarrolla la tarea ODD especificada en .kite/tasks/..."
/// }
#[tauri::command]
pub fn create_odd_task_file(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);

    let cwd = req.get("cwd").and_then(|v| v.as_str());
    let title = req
        .get("title")
        .and_then(|v| v.as_str())
        .unwrap_or("Tarea sin título")
        .trim();

    let subagent_engine = req
        .get("subagentEngine")
        .or_else(|| req.get("engine"))
        .and_then(|v| v.as_str())
        .unwrap_or("grok")
        .trim();

    let objective = req
        .get("objective")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let spec = req
        .get("spec")
        .or_else(|| req.get("implementationDetails"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    let constraints: Vec<String> = req
        .get("constraints")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let verification_steps: Vec<String> = req
        .get("verificationSteps")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let acceptance_criteria: Vec<String> = req
        .get("acceptanceCriteria")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.as_str().map(|s| s.trim().to_string()))
                .filter(|s| !s.is_empty())
                .collect()
        })
        .unwrap_or_default();

    let slug = req
        .get("slug")
        .and_then(|v| v.as_str())
        .map(slugify)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| slugify(title));

    let tasks_dir = resolve_tasks_dir(cwd);
    if let Err(err) = fs::create_dir_all(&tasks_dir) {
        return json!({
            "success": false,
            "error": format!("No se pudo crear el directorio .kite/tasks: {err}")
        });
    }

    let file_path = tasks_dir.join(format!("{slug}.md"));
    let relative_path = format!(".kite/tasks/{slug}.md");

    // Format Markdown content matching the canonical 5-section ODD specification
    let mut md = String::new();
    md.push_str(&format!("# Task: {title}\n"));
    md.push_str("**Status**: pending\n");
    md.push_str(&format!("**Assigned Engine**: {subagent_engine}\n"));
    md.push_str(&format!("**Created Unix Ms**: {}\n\n", now_unix_ms()));

    md.push_str("## 1. Objective\n");
    if objective.is_empty() {
        md.push_str("Implementar la funcionalidad descrita en la especificación técnica.\n\n");
    } else {
        md.push_str(objective);
        md.push_str("\n\n");
    }

    md.push_str("## 2. Specification & Implementation Details\n");
    if spec.is_empty() {
        md.push_str("Revisa los requisitos acordados con el orquestador.\n\n");
    } else {
        md.push_str(spec);
        md.push_str("\n\n");
    }

    md.push_str("## 3. Constraints & Invariants\n");
    if constraints.is_empty() {
        md.push_str("- No modifiques archivos fuera del alcance sin justificación.\n");
        md.push_str("- Mantén compatibilidad y preserva comentarios existentes.\n");
        md.push_str("- Trabaja directamente sobre el workspace actual (sin Git worktrees).\n\n");
    } else {
        for c in &constraints {
            md.push_str(&format!("- {c}\n"));
        }
        md.push('\n');
    }

    md.push_str("## 4. Verification & Testing Steps\n");
    if verification_steps.is_empty() {
        md.push_str("1. Ejecuta la suite de pruebas del proyecto (`cargo test`, `npm test` o similar).\n");
        md.push_str("2. Verifica que no haya errores de compilación ni de tipado.\n\n");
    } else {
        for (idx, step) in verification_steps.iter().enumerate() {
            md.push_str(&format!("{}. {step}\n", idx + 1));
        }
        md.push('\n');
    }

    md.push_str("## 5. Acceptance Checklist\n");
    if acceptance_criteria.is_empty() {
        md.push_str("- [ ] Código implementado siguiendo la especificación\n");
        md.push_str("- [ ] Pruebas ejecutadas y pasando satisfactoriamente\n");
        md.push_str("- [ ] Verificación final completada\n");
    } else {
        for item in &acceptance_criteria {
            md.push_str(&format!("- [ ] {item}\n"));
        }
    }

    if let Err(err) = fs::write(&file_path, &md) {
        return json!({
            "success": false,
            "error": format!("Error escribiendo archivo {}: {err}", file_path.display())
        });
    }

    let subagent_prompt = format!(
        "Desarrolla la tarea ODD especificada en {relative_path}. Sigue estrictamente la especificación, no asumas cambios fuera del alcance, ejecuta las pruebas descritas en la sección 4 y marca los checkboxes en la sección 5 al finalizar."
    );

    json!({
        "success": true,
        "slug": slug,
        "taskFilePath": file_path.to_string_lossy(),
        "relativePath": relative_path,
        "subagentPrompt": subagent_prompt
    })
}

/// Lists all ODD tasks in .kite/tasks/
#[tauri::command]
pub fn list_odd_task_files(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let cwd = req.get("cwd").and_then(|v| v.as_str());
    let tasks_dir = resolve_tasks_dir(cwd);

    if !tasks_dir.is_dir() {
        return json!({
            "tasks": []
        });
    }

    let mut tasks = Vec::new();

    if let Ok(entries) = fs::read_dir(&tasks_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|ext| ext.to_str()) == Some("md") {
                let slug = path
                    .file_stem()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_string();

                if let Ok(content) = fs::read_to_string(&path) {
                    let mut title = slug.clone();
                    let mut status = "pending".to_string();
                    let mut engine = "grok".to_string();
                    let mut total_checks = 0;
                    let mut completed_checks = 0;

                    for line in content.lines() {
                        let trimmed = line.trim();
                        if trimmed.starts_with("# Task:") {
                            title = trimmed.trim_start_matches("# Task:").trim().to_string();
                        } else if trimmed.starts_with("# ") && title == slug {
                            title = trimmed.trim_start_matches('#').trim().to_string();
                        } else if trimmed.to_ascii_lowercase().starts_with("**status**:") {
                            status = trimmed
                                .split(':')
                                .nth(1)
                                .unwrap_or("pending")
                                .trim()
                                .to_string();
                        } else if trimmed.to_ascii_lowercase().starts_with("**assigned engine**:") {
                            engine = trimmed
                                .split(':')
                                .nth(1)
                                .unwrap_or("grok")
                                .trim()
                                .to_string();
                        } else if trimmed.starts_with("- [ ]") {
                            total_checks += 1;
                        } else if trimmed.starts_with("- [x]") || trimmed.starts_with("- [X]") {
                            total_checks += 1;
                            completed_checks += 1;
                        }
                    }

                    let modified_at_unix_ms = entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_millis())
                        .unwrap_or(0);

                    let relative_path = format!(".kite/tasks/{slug}.md");

                    tasks.push(OddTaskSummary {
                        slug,
                        title,
                        status,
                        engine,
                        relative_path,
                        total_checks,
                        completed_checks,
                        modified_at_unix_ms,
                    });
                }
            }
        }
    }

    // Sort descending by modification time
    tasks.sort_by(|a, b| b.modified_at_unix_ms.cmp(&a.modified_at_unix_ms));

    json!({
        "tasks": tasks
    })
}

/// Updates the status field of an ODD task file
#[tauri::command]
pub fn update_odd_task_status(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let cwd = req.get("cwd").and_then(|v| v.as_str());
    let slug = req
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let new_status = req
        .get("status")
        .and_then(|v| v.as_str())
        .unwrap_or("in_progress")
        .trim();

    if slug.is_empty() {
        return json!({ "success": false, "error": "Falta el parámetro slug" });
    }

    let tasks_dir = resolve_tasks_dir(cwd);
    let file_path = tasks_dir.join(format!("{slug}.md"));

    if !file_path.is_file() {
        return json!({
            "success": false,
            "error": format!("No se encontró la tarea {}", file_path.display())
        });
    }

    match fs::read_to_string(&file_path) {
        Ok(content) => {
            let mut updated_lines = Vec::new();
            let mut found_status = false;

            for line in content.lines() {
                if line.trim().to_ascii_lowercase().starts_with("**status**:") {
                    updated_lines.push(format!("**Status**: {new_status}"));
                    found_status = true;
                } else {
                    updated_lines.push(line.to_string());
                }
            }

            if !found_status {
                // Insert after title
                if !updated_lines.is_empty() {
                    updated_lines.insert(1, format!("**Status**: {new_status}"));
                } else {
                    updated_lines.push(format!("**Status**: {new_status}"));
                }
            }

            let new_content = updated_lines.join("\n");
            if let Err(e) = fs::write(&file_path, new_content) {
                return json!({ "success": false, "error": format!("Error escribiendo: {e}") });
            }

            json!({
                "success": true,
                "slug": slug,
                "status": new_status
            })
        }
        Err(e) => json!({ "success": false, "error": format!("Error leyendo archivo: {e}") }),
    }
}

/// Reads the raw Markdown content of an ODD task file
#[tauri::command]
pub fn get_odd_task_content(request: Value) -> Value {
    let req = request.get("request").unwrap_or(&request);
    let cwd = req.get("cwd").and_then(|v| v.as_str());
    let slug = req
        .get("slug")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();

    if slug.is_empty() {
        return json!({ "success": false, "error": "Falta el parámetro slug" });
    }

    let tasks_dir = resolve_tasks_dir(cwd);
    let file_path = tasks_dir.join(format!("{slug}.md"));

    match fs::read_to_string(&file_path) {
        Ok(content) => json!({
            "success": true,
            "slug": slug,
            "content": content,
            "relativePath": format!(".kite/tasks/{slug}.md")
        }),
        Err(e) => json!({
            "success": false,
            "error": format!("No se pudo leer la tarea {}: {e}", file_path.display())
        }),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OddSpecTier {
    Public,
    Internal,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OddSpecStatus {
    Pending,
    InProgress,
    Completed,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum OddLifecycleStatus {
    Active,
    Completed,
    Superseded,
    Parked,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OddSpecTaskItemDto {
    pub id: String,
    pub completed: bool,
    pub specs: Vec<String>,
    pub risk: Option<String>,
    pub high_risk: bool,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OddSpecItemDto {
    pub slug: String,
    pub title: String,
    pub objective: Option<String>,
    pub tier: OddSpecTier,
    pub relative_path: String,
    pub status: OddSpecStatus,
    pub lifecycle_status: OddLifecycleStatus,
    pub module: Option<String>,
    pub supersedes: Vec<String>,
    pub fixes: Vec<String>,
    pub superseded_by: Vec<String>,
    pub specs_count: usize,
    pub total_tasks: usize,
    pub completed_tasks: usize,
    pub pending_tasks: usize,
    pub progress_pct: u8,
    pub modified_at_unix_ms: u64,
    pub tasks: Vec<OddSpecTaskItemDto>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OddSpecsSnapshotDto {
    pub workspace_path: String,
    pub scanned_at_ms: u64,
    pub total_odd_count: usize,
    pub open_count: usize,
    pub in_progress_count: usize,
    pub completed_count: usize,
    pub superseded_count: usize,
    pub parked_count: usize,
    pub total_tasks: usize,
    pub total_completed_tasks: usize,
    pub total_pending_tasks: usize,
    pub specs: Vec<OddSpecItemDto>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OddSection {
    Header,
    Specs,
    Tasks,
    Other,
}

fn resolve_workspace_root(cwd_opt: Option<&str>) -> PathBuf {
    cwd_opt
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")))
}

fn humanize_slug(slug: &str) -> String {
    let words: Vec<String> = slug
        .split(['-', '_'])
        .filter(|part| !part.is_empty())
        .map(|part| {
            let mut chars = part.chars();
            match chars.next() {
                Some(first) => {
                    let mut word = first.to_uppercase().collect::<String>();
                    word.push_str(chars.as_str());
                    word
                }
                None => String::new(),
            }
        })
        .collect();
    if words.is_empty() {
        "Untitled ODD".to_string()
    } else {
        words.join(" ")
    }
}

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    if raw.chars().count() <= max_chars {
        return raw.to_string();
    }
    raw.chars().take(max_chars).collect()
}

fn parse_ascii_digits_prefix(s: &str) -> Option<(u32, usize)> {
    let mut end = 0;
    for (idx, ch) in s.char_indices() {
        if ch.is_ascii_digit() {
            end = idx + ch.len_utf8();
        } else {
            break;
        }
    }
    if end == 0 {
        return None;
    }
    let num = s[..end].parse::<u32>().ok()?;
    Some((num, end))
}

fn is_specs_entry_line(trimmed: &str) -> bool {
    let check_s_digits = |rest: &str| -> bool {
        let Some(after_s) = rest.strip_prefix('S') else {
            return false;
        };
        let Some((_, digit_end)) = parse_ascii_digits_prefix(after_s) else {
            return false;
        };
        after_s[digit_end..]
            .chars()
            .next()
            .map(|c| !c.is_ascii_alphanumeric())
            .unwrap_or(true)
    };

    if let Some(rest) = trimmed
        .strip_prefix("- **")
        .or_else(|| trimmed.strip_prefix("* **"))
    {
        return check_s_digits(rest);
    }
    if let Some(rest) = trimmed.strip_prefix("**") {
        return check_s_digits(rest);
    }
    if let Some(rest) = trimmed.strip_prefix("### ") {
        return check_s_digits(rest.trim_start());
    }
    false
}

fn extract_balanced_parens(s: &str) -> Option<(&str, &str)> {
    if !s.starts_with('(') {
        return None;
    }
    let mut depth = 0usize;
    let mut in_backticks = false;
    for (idx, ch) in s.char_indices() {
        if ch == '`' {
            in_backticks = !in_backticks;
            continue;
        }
        if in_backticks {
            continue;
        }
        if ch == '(' {
            depth += 1;
        } else if ch == ')' {
            depth = depth.saturating_sub(1);
            if depth == 0 {
                return Some((&s[1..idx], &s[idx + 1..]));
            }
        }
    }
    None
}

fn parse_leading_task_id(s: &str) -> Option<(String, &str)> {
    if let Some(after_bold_t) = s.strip_prefix("**T") {
        let (num, digit_end) = parse_ascii_digits_prefix(after_bold_t)?;
        let after_digits = &after_bold_t[digit_end..];
        let after_close = after_digits.strip_prefix("**")?;
        return Some((format!("T{num}"), after_close));
    }
    if let Some(after_t) = s.strip_prefix('T') {
        let (num, digit_end) = parse_ascii_digits_prefix(after_t)?;
        let after_digits = &after_t[digit_end..];
        let valid_boundary = after_digits.is_empty()
            || after_digits.starts_with(':')
            || after_digits.starts_with('(')
            || after_digits.starts_with(char::is_whitespace);
        if valid_boundary {
            return Some((format!("T{num}"), after_digits));
        }
    }
    None
}

fn push_unique_spec(specs: &mut Vec<String>, seen: &mut HashSet<String>, token: String) {
    if seen.insert(token.clone()) {
        specs.push(token);
    }
}

fn extract_spec_tokens(meta: &str) -> Vec<String> {
    let cleaned = meta.replace('`', "");
    let mut specs = Vec::new();
    let mut seen = HashSet::new();
    let mut idx = 0usize;

    while idx < cleaned.len() {
        let slice = &cleaned[idx..];
        let prev_is_alnum = idx > 0
            && cleaned[..idx]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false);

        if !prev_is_alnum && slice.starts_with('S') {
            if let Some((start_num, digit_end)) = parse_ascii_digits_prefix(&slice[1..]) {
                let after_start_offset = 1 + digit_end;
                let after_start = &slice[after_start_offset..];
                let next_ok = after_start
                    .chars()
                    .next()
                    .map(|c| !c.is_ascii_alphabetic())
                    .unwrap_or(true);

                if next_ok {
                    // Check for range `S1-S3` or `S1–S3`
                    let mut range_consumed = None;
                    let trimmed_after = after_start.trim_start_matches(' ');
                    if let Some(after_dash) = trimmed_after
                        .strip_prefix('-')
                        .or_else(|| trimmed_after.strip_prefix('\u{2013}'))
                    {
                        let after_dash_trimmed = after_dash.trim_start_matches(' ');
                        if let Some(after_end_s) = after_dash_trimmed.strip_prefix('S') {
                            if let Some((end_num, end_digits)) =
                                parse_ascii_digits_prefix(after_end_s)
                            {
                                let end_boundary_ok = after_end_s[end_digits..]
                                    .chars()
                                    .next()
                                    .map(|c| !c.is_ascii_alphabetic())
                                    .unwrap_or(true);
                                if end_boundary_ok && end_num >= start_num {
                                    let count = end_num
                                        .saturating_sub(start_num)
                                        .saturating_add(1)
                                        .min(MAX_SPEC_RANGE_EXPANSION);
                                    for offset in 0..count {
                                        push_unique_spec(
                                            &mut specs,
                                            &mut seen,
                                            format!("S{}", start_num + offset),
                                        );
                                    }
                                    let consumed = slice.len() - after_end_s[end_digits..].len();
                                    range_consumed = Some(consumed);
                                }
                            }
                        }
                    }

                    if let Some(consumed) = range_consumed {
                        idx += consumed;
                        continue;
                    }

                    push_unique_spec(&mut specs, &mut seen, format!("S{start_num}"));
                    idx += after_start_offset;
                    continue;
                }
            }
        }

        let ch_len = slice.chars().next().map(char::len_utf8).unwrap_or(1);
        idx += ch_len;
    }

    specs
}

fn find_case_insensitive_substr(haystack: &str, needle_lower: &str) -> Option<usize> {
    let lower = haystack.to_ascii_lowercase();
    lower.find(needle_lower)
}

fn extract_risk_text(meta: &str) -> Option<String> {
    let lower = meta.to_ascii_lowercase();
    let mut search_from = 0usize;
    let risk_start = loop {
        let rel = lower[search_from..].find("risk:")?;
        let abs = search_from + rel;
        let prev_ok = abs == 0
            || !lower[..abs]
                .chars()
                .next_back()
                .map(|c| c.is_ascii_alphanumeric())
                .unwrap_or(false);
        if prev_ok {
            break abs + "risk:".len();
        }
        search_from = abs + "risk:".len();
    };

    let after_risk = meta[risk_start..].trim_start();
    if after_risk.is_empty() {
        return None;
    }

    let raw_value = if let Some(inner) = after_risk.strip_prefix('`') {
        match inner.find('`') {
            Some(end_tick) => &inner[..end_tick],
            None => inner,
        }
    } else {
        let mut end = after_risk.len();
        for sep in [", route:", ", ~"] {
            if let Some(pos) = find_case_insensitive_substr(after_risk, sep) {
                end = end.min(pos);
            }
        }
        &after_risk[..end]
    };

    let cleaned = raw_value
        .replace('`', "")
        .trim()
        .trim_end_matches(',')
        .trim()
        .to_string();

    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn parse_odd_task_line(
    trimmed: &str,
    completed: bool,
    fallback_index: usize,
) -> Option<OddSpecTaskItemDto> {
    let after_box = trimmed
        .strip_prefix("- [x]")
        .or_else(|| trimmed.strip_prefix("- [X]"))
        .or_else(|| trimmed.strip_prefix("- [ ]"))?;

    if !after_box.is_empty() && !after_box.starts_with(char::is_whitespace) {
        return None;
    }

    let rest = after_box.trim();
    let fallback_id = format!("T{}", fallback_index + 1);

    let (id, meta_prefix, description) = if let Some((parsed_id, after_id_raw)) =
        parse_leading_task_id(rest)
    {
        let after_id = after_id_raw.trim_start();
        if let Some((inside_parens, after_parens_raw)) = extract_balanced_parens(after_id) {
            let after_parens = after_parens_raw.trim_start();
            let desc = if let Some(after_colon) = after_parens.strip_prefix(':') {
                after_colon.trim()
            } else {
                after_parens
            };
            (parsed_id, inside_parens, desc.to_string())
        } else if let Some(after_colon) = after_id.strip_prefix(':') {
            (parsed_id, "", after_colon.trim().to_string())
        } else if let Some((before_colon, after_colon)) = after_id.split_once(':') {
            (
                parsed_id,
                before_colon.trim(),
                after_colon.trim().to_string(),
            )
        } else {
            (parsed_id, "", after_id.to_string())
        }
    } else if let Some((inside_parens, after_parens_raw)) = extract_balanced_parens(rest) {
        let after_parens = after_parens_raw.trim_start();
        if let Some(after_colon) = after_parens.strip_prefix(':') {
            (fallback_id, inside_parens, after_colon.trim().to_string())
        } else {
            (fallback_id, inside_parens, after_parens.to_string())
        }
    } else if let Some((before_colon, after_colon)) = rest.split_once(':') {
        let looks_like_meta = !extract_spec_tokens(before_colon).is_empty()
            || extract_risk_text(before_colon).is_some();
        if looks_like_meta {
            (
                fallback_id,
                before_colon.trim(),
                after_colon.trim().to_string(),
            )
        } else {
            (fallback_id, "", rest.to_string())
        }
    } else {
        (fallback_id, "", rest.to_string())
    };

    let specs = extract_spec_tokens(meta_prefix);
    let risk = extract_risk_text(meta_prefix);
    let high_risk = risk
        .as_deref()
        .map(|r| !r.to_ascii_lowercase().starts_with("none"))
        .unwrap_or(false);

    let final_description = if description.is_empty() {
        rest.to_string()
    } else {
        description
    };

    Some(OddSpecTaskItemDto {
        id,
        completed,
        specs,
        risk,
        high_risk,
        description: final_description,
    })
}

pub(crate) fn strip_header_field<'a>(trimmed: &'a str, key: &str) -> Option<&'a str> {
    let s = trimmed
        .strip_prefix("- ")
        .or_else(|| trimmed.strip_prefix("* "))
        .unwrap_or(trimmed)
        .trim_start();
    let after_bold = s.strip_prefix("**").unwrap_or(s);
    if !after_bold.is_char_boundary(key.len()) {
        return None;
    }
    let (prefix, rest) = after_bold.split_at(key.len());
    if !prefix.eq_ignore_ascii_case(key) {
        return None;
    }
    let rest = rest.trim_start();
    let after_colon = if let Some(r) = rest.strip_prefix("**:") {
        r
    } else if let Some(r) = rest.strip_prefix(":**") {
        r
    } else if let Some(r) = rest.strip_prefix(':') {
        r
    } else {
        return None;
    };
    Some(after_colon.trim())
}

fn parse_lifecycle_status(raw: &str) -> Option<OddLifecycleStatus> {
    let cleaned = raw.trim().trim_matches('`').trim_matches('*').trim();
    let token = cleaned
        .split(|c: char| c.is_whitespace() || matches!(c, '(' | ',' | ';' | '—' | '–'))
        .next()
        .unwrap_or("")
        .trim_matches('`')
        .to_ascii_lowercase();
    match token.as_str() {
        "active" => Some(OddLifecycleStatus::Active),
        "completed" => Some(OddLifecycleStatus::Completed),
        "superseded" => Some(OddLifecycleStatus::Superseded),
        "parked" => Some(OddLifecycleStatus::Parked),
        _ => None,
    }
}

fn parse_header_module(raw: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_matches('`')
        .trim_matches('*')
        .trim_matches('"')
        .trim_matches('\'')
        .trim();
    if cleaned.is_empty()
        || cleaned.eq_ignore_ascii_case("none")
        || cleaned.eq_ignore_ascii_case("(none)")
        || cleaned.eq_ignore_ascii_case("n/a")
        || cleaned == "-"
    {
        None
    } else {
        Some(cleaned.to_string())
    }
}

fn normalize_odd_slug_ref(raw: &str, self_slug: &str) -> Option<String> {
    let cleaned = raw
        .trim()
        .trim_matches('`')
        .trim_matches('"')
        .trim_matches('\'')
        .trim_matches('*')
        .trim();
    if cleaned.is_empty()
        || cleaned.eq_ignore_ascii_case("none")
        || cleaned.eq_ignore_ascii_case("(none)")
        || cleaned.eq_ignore_ascii_case("n/a")
        || cleaned == "-"
    {
        return None;
    }
    let forward = cleaned.replace('\\', "/");
    let leaf = forward.rsplit('/').next().unwrap_or(&forward).trim();
    let stem = if leaf.len() > 3
        && leaf
            .get(leaf.len() - 3..)
            .is_some_and(|ext| ext.eq_ignore_ascii_case(".md"))
    {
        &leaf[..leaf.len() - 3]
    } else {
        leaf
    };
    let final_slug = stem.trim();
    if final_slug.is_empty() || final_slug.eq_ignore_ascii_case(self_slug) {
        None
    } else {
        Some(final_slug.to_string())
    }
}

pub(crate) fn parse_slug_list(raw: &str, self_slug: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for part in raw.split(',') {
        if let Some(slug) = normalize_odd_slug_ref(part, self_slug) {
            let key = slug.to_ascii_lowercase();
            if seen.insert(key) {
                out.push(slug);
            }
        }
    }
    out
}

/// Parse an ODD markdown document into a structured DTO without mutating anything on disk.
pub fn parse_odd_spec_markdown(
    slug: &str,
    relative_path: &str,
    tier: OddSpecTier,
    content: &str,
    modified_at_unix_ms: u64,
) -> OddSpecItemDto {
    parse_odd_spec_markdown_with_meta(slug, relative_path, tier, content, modified_at_unix_ms).0
}

fn parse_odd_spec_markdown_with_meta(
    slug: &str,
    relative_path: &str,
    tier: OddSpecTier,
    content: &str,
    modified_at_unix_ms: u64,
) -> (OddSpecItemDto, Option<OddLifecycleStatus>) {
    let mut title: Option<String> = None;
    let mut objective: Option<String> = None;
    let mut explicit_lifecycle: Option<OddLifecycleStatus> = None;
    let mut module: Option<String> = None;
    let mut supersedes: Vec<String> = Vec::new();
    let mut fixes: Vec<String> = Vec::new();
    let mut specs_count = 0usize;
    let mut section = OddSection::Header;
    let mut saw_tasks_heading = false;
    let mut section_tasks: Vec<OddSpecTaskItemDto> = Vec::new();
    let mut fallback_tasks: Vec<OddSpecTaskItemDto> = Vec::new();
    let mut in_code_fence = false;

    for raw_line in content.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_code_fence = !in_code_fence;
            continue;
        }
        if in_code_fence {
            continue;
        }

        if title.is_none() && trimmed.starts_with("# ") {
            let raw_title = trimmed.trim_start_matches("# ").trim();
            let stripped = raw_title
                .strip_prefix("Task:")
                .or_else(|| raw_title.strip_prefix("task:"))
                .unwrap_or(raw_title)
                .trim();
            if !stripped.is_empty() {
                title = Some(stripped.to_string());
            }
            continue;
        }

        if objective.is_none() {
            if let Some(after_obj) = trimmed
                .strip_prefix("Objective:")
                .or_else(|| trimmed.strip_prefix("objective:"))
            {
                let obj = after_obj.trim();
                if !obj.is_empty() {
                    objective = Some(truncate_chars(obj, MAX_OBJECTIVE_CHARS));
                }
                continue;
            }
        }

        if let Some(heading_raw) = trimmed.strip_prefix("## ") {
            let heading_lower = heading_raw.trim().to_ascii_lowercase();
            if heading_lower == "specs" || heading_lower.starts_with("specs ") {
                section = OddSection::Specs;
            } else if heading_lower == "tasks" || heading_lower.starts_with("tasks ") {
                section = OddSection::Tasks;
                saw_tasks_heading = true;
            } else {
                section = OddSection::Other;
            }
            continue;
        }

        if section == OddSection::Header {
            if explicit_lifecycle.is_none() {
                if let Some(val) = strip_header_field(trimmed, "Status") {
                    explicit_lifecycle = parse_lifecycle_status(val);
                    continue;
                }
            }
            if module.is_none() {
                if let Some(val) = strip_header_field(trimmed, "Module") {
                    module = parse_header_module(val);
                    continue;
                }
            }
            if supersedes.is_empty() {
                if let Some(val) = strip_header_field(trimmed, "Supersedes") {
                    supersedes = parse_slug_list(val, slug);
                    continue;
                }
            }
            if fixes.is_empty() {
                if let Some(val) = strip_header_field(trimmed, "Fixes") {
                    fixes = parse_slug_list(val, slug);
                    continue;
                }
            }
        }

        if section == OddSection::Specs && is_specs_entry_line(trimmed) {
            specs_count += 1;
        }

        let completed_opt = if trimmed.starts_with("- [x]") || trimmed.starts_with("- [X]") {
            Some(true)
        } else if trimmed.starts_with("- [ ]") {
            Some(false)
        } else {
            None
        };

        if let Some(completed) = completed_opt {
            if section == OddSection::Tasks {
                let idx = section_tasks.len();
                if let Some(task) = parse_odd_task_line(trimmed, completed, idx) {
                    section_tasks.push(task);
                }
            } else if !saw_tasks_heading {
                let idx = fallback_tasks.len();
                if let Some(task) = parse_odd_task_line(trimmed, completed, idx) {
                    fallback_tasks.push(task);
                }
            }
        }
    }

    let tasks = if saw_tasks_heading {
        section_tasks
    } else {
        fallback_tasks
    };

    let total_tasks = tasks.len();
    let completed_tasks = tasks.iter().filter(|t| t.completed).count();
    let pending_tasks = total_tasks.saturating_sub(completed_tasks);
    let progress_pct = if total_tasks == 0 {
        0
    } else {
        ((completed_tasks * 100) / total_tasks) as u8
    };
    let status = if total_tasks > 0 && completed_tasks >= total_tasks {
        OddSpecStatus::Completed
    } else if completed_tasks > 0 && completed_tasks < total_tasks {
        OddSpecStatus::InProgress
    } else {
        OddSpecStatus::Pending
    };
    let lifecycle_status = explicit_lifecycle.unwrap_or(match status {
        OddSpecStatus::Completed => OddLifecycleStatus::Completed,
        OddSpecStatus::Pending | OddSpecStatus::InProgress => OddLifecycleStatus::Active,
    });

    (
        OddSpecItemDto {
            slug: slug.to_string(),
            title: title.unwrap_or_else(|| humanize_slug(slug)),
            objective,
            tier,
            relative_path: relative_path.to_string(),
            status,
            lifecycle_status,
            module,
            supersedes,
            fixes,
            superseded_by: Vec::new(),
            specs_count,
            total_tasks,
            completed_tasks,
            pending_tasks,
            progress_pct,
            modified_at_unix_ms,
            tasks,
        },
        explicit_lifecycle,
    )
}

fn lifecycle_sort_rank(lifecycle: OddLifecycleStatus, status: OddSpecStatus) -> u8 {
    match lifecycle {
        OddLifecycleStatus::Active => match status {
            OddSpecStatus::InProgress => 0,
            OddSpecStatus::Pending => 1,
            OddSpecStatus::Completed => 2,
        },
        OddLifecycleStatus::Completed => 3,
        OddLifecycleStatus::Parked => 4,
        OddLifecycleStatus::Superseded => 5,
    }
}

fn scan_odd_dir(
    dir: &Path,
    relative_prefix: &str,
    tier: OddSpecTier,
    remaining_budget: &mut usize,
    specs: &mut Vec<(OddSpecItemDto, Option<OddLifecycleStatus>)>,
) {
    let Ok(dir_meta) = fs::symlink_metadata(dir) else {
        return;
    };
    if dir_meta.file_type().is_symlink() || !dir_meta.file_type().is_dir() {
        return;
    }

    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };

    let mut paths: Vec<PathBuf> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();

    for path in paths {
        if *remaining_budget == 0 {
            break;
        }
        let is_md = path
            .extension()
            .and_then(|ext| ext.to_str())
            .map(|ext| ext.eq_ignore_ascii_case("md"))
            .unwrap_or(false);
        if !is_md {
            continue;
        }

        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.file_type().is_file() {
            continue;
        }
        if meta.len() > MAX_ODD_SPEC_BYTES {
            continue;
        }

        let Some(slug) = path
            .file_stem()
            .and_then(|s| s.to_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };

        *remaining_budget -= 1;

        let Ok(content) = fs::read_to_string(&path) else {
            continue;
        };

        let modified_at_unix_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| u64::try_from(d.as_millis()).unwrap_or(u64::MAX))
            .unwrap_or(0);
        let relative_path = format!("{relative_prefix}/{slug}.md");

        specs.push(parse_odd_spec_markdown_with_meta(
            slug,
            &relative_path,
            tier,
            &content,
            modified_at_unix_ms,
        ));
    }
}

/// Scan `<workspace>/odd/tasks/*.md` (and `<workspace>/.kite/tasks/*.md` when `include_internal` is true).
pub fn scan_odd_specs_at(cwd_opt: Option<&str>, include_internal: bool) -> OddSpecsSnapshotDto {
    let workspace_root = resolve_workspace_root(cwd_opt);
    let workspace_path = workspace_root.to_string_lossy().into_owned();
    let scanned_at_ms = now_unix_ms_u64();

    let mut parsed_specs = Vec::new();
    let mut remaining_budget = MAX_ODD_FILES_SCANNED;

    let public_dir = workspace_root.join("odd").join("tasks");
    scan_odd_dir(
        &public_dir,
        "odd/tasks",
        OddSpecTier::Public,
        &mut remaining_budget,
        &mut parsed_specs,
    );

    if include_internal && remaining_budget > 0 {
        let internal_dir = workspace_root.join(".kite").join("tasks");
        scan_odd_dir(
            &internal_dir,
            ".kite/tasks",
            OddSpecTier::Internal,
            &mut remaining_budget,
            &mut parsed_specs,
        );
    }

    let mut reverse_superseded: Vec<Vec<String>> = vec![Vec::new(); parsed_specs.len()];
    for (src_idx, (src_spec, _)) in parsed_specs.iter().enumerate() {
        for target_slug in &src_spec.supersedes {
            for (dst_idx, (dst_spec, _)) in parsed_specs.iter().enumerate() {
                if src_idx != dst_idx && dst_spec.slug.eq_ignore_ascii_case(target_slug) {
                    if !reverse_superseded[dst_idx]
                        .iter()
                        .any(|s| s.eq_ignore_ascii_case(&src_spec.slug))
                    {
                        reverse_superseded[dst_idx].push(src_spec.slug.clone());
                    }
                }
            }
        }
    }

    let mut specs: Vec<OddSpecItemDto> = parsed_specs
        .into_iter()
        .zip(reverse_superseded)
        .map(|((mut item, explicit_lifecycle), mut sup_by)| {
            sup_by.sort();
            item.superseded_by = sup_by;
            if !item.superseded_by.is_empty()
                && !matches!(
                    explicit_lifecycle,
                    Some(OddLifecycleStatus::Parked) | Some(OddLifecycleStatus::Completed)
                )
            {
                item.lifecycle_status = OddLifecycleStatus::Superseded;
            }
            item
        })
        .collect();

    specs.sort_by(|a, b| {
        lifecycle_sort_rank(a.lifecycle_status, a.status)
            .cmp(&lifecycle_sort_rank(b.lifecycle_status, b.status))
            .then_with(|| b.modified_at_unix_ms.cmp(&a.modified_at_unix_ms))
            .then_with(|| a.slug.cmp(&b.slug))
    });

    let total_odd_count = specs.len();
    let in_progress_count = specs
        .iter()
        .filter(|s| {
            s.lifecycle_status == OddLifecycleStatus::Active && s.status == OddSpecStatus::InProgress
        })
        .count();
    let completed_count = specs
        .iter()
        .filter(|s| s.lifecycle_status == OddLifecycleStatus::Completed)
        .count();
    let superseded_count = specs
        .iter()
        .filter(|s| s.lifecycle_status == OddLifecycleStatus::Superseded)
        .count();
    let parked_count = specs
        .iter()
        .filter(|s| s.lifecycle_status == OddLifecycleStatus::Parked)
        .count();
    let open_count = specs
        .iter()
        .filter(|s| s.lifecycle_status == OddLifecycleStatus::Active)
        .count();
    let total_tasks = specs.iter().map(|s| s.total_tasks).sum();
    let total_completed_tasks = specs.iter().map(|s| s.completed_tasks).sum();
    let total_pending_tasks = specs
        .iter()
        .filter(|s| {
            !matches!(
                s.lifecycle_status,
                OddLifecycleStatus::Superseded
                    | OddLifecycleStatus::Parked
                    | OddLifecycleStatus::Completed
            )
        })
        .map(|s| s.pending_tasks)
        .sum();

    OddSpecsSnapshotDto {
        workspace_path,
        scanned_at_ms,
        total_odd_count,
        open_count,
        in_progress_count,
        completed_count,
        superseded_count,
        parked_count,
        total_tasks,
        total_completed_tasks,
        total_pending_tasks,
        specs,
    }
}

/// Async Tauri command scanning ODD spec documents in the workspace.
#[tauri::command]
pub async fn scan_odd_specs(
    cwd: Option<String>,
    include_internal: Option<bool>,
) -> Result<OddSpecsSnapshotDto, String> {
    let include_internal = include_internal.unwrap_or(false);
    tauri::async_runtime::spawn_blocking(move || {
        Ok(scan_odd_specs_at(cwd.as_deref(), include_internal))
    })
    .await
    .map_err(|err| format!("Failed to join ODD scan task: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn test_slugify() {
        assert_eq!(slugify("Implement Login Modal"), "implement-login-modal");
        assert_eq!(
            slugify("Refactor auth & tokens / v2"),
            "refactor-auth-tokens-v2"
        );
        assert_eq!(slugify("   ---hello---world---   "), "hello-world");
        assert_eq!(slugify(""), "task");
    }

    #[test]
    fn test_create_and_manage_odd_task() {
        let temp_dir = std::env::temp_dir().join(format!("kite_odd_test_{}", now_unix_ms()));
        let temp_dir_str = temp_dir.to_str().unwrap();

        // 1. Create ODD Task
        let create_res = create_odd_task_file(json!({
            "cwd": temp_dir_str,
            "title": "Migrate Token Auth",
            "subagentEngine": "grok",
            "objective": "Migrate from local storage to secure cookie tokens",
            "spec": "Replace localStorage.getItem with httpOnly cookie calls",
            "constraints": ["No breaking API changes", "Maintain backward compatibility"],
            "verificationSteps": ["cargo test", "npm run test:auth"],
            "acceptanceCriteria": ["Cookies sent on requests", "Token refreshed on 401"]
        }));

        assert_eq!(create_res["success"], true);
        let slug = create_res["slug"].as_str().unwrap();
        assert_eq!(slug, "migrate-token-auth");
        let task_file_path = create_res["taskFilePath"].as_str().unwrap();
        assert!(Path::new(task_file_path).is_file());

        // 2. Read content
        let content_res = get_odd_task_content(json!({
            "cwd": temp_dir_str,
            "slug": slug
        }));
        assert_eq!(content_res["success"], true);
        let content = content_res["content"].as_str().unwrap();
        assert!(content.contains("# Task: Migrate Token Auth"));
        assert!(content.contains("**Assigned Engine**: grok"));
        assert!(content.contains("## 1. Objective"));
        assert!(content.contains("## 5. Acceptance Checklist"));
        assert!(content.contains("- [ ] Cookies sent on requests"));

        // 3. List tasks
        let list_res = list_odd_task_files(json!({
            "cwd": temp_dir_str
        }));
        let tasks = list_res["tasks"].as_array().unwrap();
        assert_eq!(tasks.len(), 1);
        assert_eq!(tasks[0]["slug"], "migrate-token-auth");
        assert_eq!(tasks[0]["status"], "pending");
        assert_eq!(tasks[0]["total_checks"], 2);
        assert_eq!(tasks[0]["completed_checks"], 0);

        // 4. Update status
        let update_res = update_odd_task_status(json!({
            "cwd": temp_dir_str,
            "slug": slug,
            "status": "completed"
        }));
        assert_eq!(update_res["success"], true);
        assert_eq!(update_res["status"], "completed");

        let updated_content = fs::read_to_string(task_file_path).unwrap();
        assert!(updated_content.contains("**Status**: completed"));

        // Clean up
        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_parse_odd_spec_markdown_full_syntax_and_ranges() {
        let long_obj = "A".repeat(280);
        let md = format!(
            "# Task: ODD Tracker Mod\n\
Objective: {long_obj}\n\n\
## Specs\n\
- **S1 — Scanner**: details\n\
**S2 — Registry**: details\n\
### S3 — Panel\n\
  - Nested note about S99 shouldn't count\n\n\
## Tasks\n\
- [x] **T1** (`S1`–`S3`, Risk: `item 3 (adds shared IPC command)`, route: `delegated (Rust Worker)`): Build scanner.\n\
- [ ] **T2** (S1-S2, Risk: `none`, route: `inline`): Wire data hook.\n\
- [X] T12: Ship legacy style task\n\
- [ ] Plain checklist item without explicit id\n\
```markdown\n\
- [ ] **T99** (S1): Must be ignored inside code fence\n\
```\n\n\
## Log\n\
- [ ] Ignored checkbox outside Tasks section\n"
        );

        let item = parse_odd_spec_markdown(
            "odd-tracker-mod",
            "odd/tasks/odd-tracker-mod.md",
            OddSpecTier::Public,
            &md,
            1_700_000_000_000,
        );

        assert_eq!(item.title, "ODD Tracker Mod");
        assert_eq!(item.objective.as_deref().map(str::len), Some(240));
        assert_eq!(item.tier, OddSpecTier::Public);
        assert_eq!(item.relative_path, "odd/tasks/odd-tracker-mod.md");
        assert_eq!(item.specs_count, 3);
        assert_eq!(item.total_tasks, 4);
        assert_eq!(item.completed_tasks, 2);
        assert_eq!(item.pending_tasks, 2);
        assert_eq!(item.progress_pct, 50);
        assert_eq!(item.status, OddSpecStatus::InProgress);
        assert_eq!(item.tasks.len(), 4);

        let t1 = &item.tasks[0];
        assert_eq!(t1.id, "T1");
        assert!(t1.completed);
        assert_eq!(t1.specs, vec!["S1", "S2", "S3"]);
        assert_eq!(t1.risk.as_deref(), Some("item 3 (adds shared IPC command)"));
        assert!(t1.high_risk);
        assert_eq!(t1.description, "Build scanner.");

        let t2 = &item.tasks[1];
        assert_eq!(t2.id, "T2");
        assert!(!t2.completed);
        assert_eq!(t2.specs, vec!["S1", "S2"]);
        assert_eq!(t2.risk.as_deref(), Some("none"));
        assert!(!t2.high_risk);
        assert_eq!(t2.description, "Wire data hook.");

        let t12 = &item.tasks[2];
        assert_eq!(t12.id, "T12");
        assert!(t12.completed);
        assert!(t12.specs.is_empty());
        assert_eq!(t12.risk, None);
        assert!(!t12.high_risk);
        assert_eq!(t12.description, "Ship legacy style task");

        let t4 = &item.tasks[3];
        assert_eq!(t4.id, "T4");
        assert!(!t4.completed);
        assert_eq!(t4.description, "Plain checklist item without explicit id");
    }

    #[test]
    fn test_parse_odd_spec_fallback_tasks_range_cap_and_slug_title() {
        let md = "\
## 5. Acceptance Checklist\n\
- [x] **T1** (S1-S25, Risk: item 2 (security boundary)): Cap range to 16 specs\n\
- [x] **T2** (S2, S1, S2): Deduplicate specs preserving order\n";

        let item = parse_odd_spec_markdown(
            "fallback-slug-name",
            ".kite/tasks/fallback-slug-name.md",
            OddSpecTier::Internal,
            md,
            42,
        );

        assert_eq!(item.title, "Fallback Slug Name");
        assert_eq!(item.objective, None);
        assert_eq!(item.status, OddSpecStatus::Completed);
        assert_eq!(item.progress_pct, 100);
        assert_eq!(item.tasks.len(), 2);
        assert_eq!(item.tasks[0].specs.len(), 16);
        assert_eq!(item.tasks[0].specs.first().map(String::as_str), Some("S1"));
        assert_eq!(item.tasks[0].specs.last().map(String::as_str), Some("S16"));
        assert!(item.tasks[0].high_risk);
        assert_eq!(item.tasks[1].specs, vec!["S2", "S1"]);
    }

    #[test]
    fn test_scan_odd_specs_at_missing_dir_returns_empty_snapshot() {
        let temp_dir = std::env::temp_dir().join(format!("kite_odd_missing_{}", now_unix_ms()));
        let snapshot = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), true);

        assert_eq!(snapshot.total_odd_count, 0);
        assert_eq!(snapshot.open_count, 0);
        assert_eq!(snapshot.in_progress_count, 0);
        assert_eq!(snapshot.completed_count, 0);
        assert_eq!(snapshot.total_tasks, 0);
        assert_eq!(snapshot.total_completed_tasks, 0);
        assert_eq!(snapshot.total_pending_tasks, 0);
        assert!(snapshot.specs.is_empty());
    }

    #[test]
    fn test_scan_odd_specs_at_sorting_guardrails_and_camel_case_json() {
        let temp_dir = std::env::temp_dir().join(format!("kite_odd_scan_{}", now_unix_ms()));
        let public_dir = temp_dir.join("odd").join("tasks");
        let internal_dir = temp_dir.join(".kite").join("tasks");
        fs::create_dir_all(&public_dir).unwrap();
        fs::create_dir_all(&internal_dir).unwrap();

        fs::write(
            public_dir.join("z-completed.md"),
            "# Completed Spec\n## Tasks\n- [x] **T1**: Done\n",
        )
        .unwrap();
        fs::write(
            public_dir.join("b-pending.md"),
            "# Pending B\n## Tasks\n- [ ] **T1**: Todo\n",
        )
        .unwrap();
        fs::write(
            public_dir.join("a-in-progress.md"),
            "# In Progress A\n## Tasks\n- [x] **T1**: Done\n- [ ] **T2**: Pending\n",
        )
        .unwrap();
        fs::write(
            internal_dir.join("internal-spec.md"),
            "# Internal Spec\n## Tasks\n- [ ] **T1**: Internal\n",
        )
        .unwrap();

        // Oversized file (> 512 KiB) must be skipped
        let oversized = format!("# Too Big\n## Tasks\n- [ ] **T1**: {}\n", "x".repeat(520 * 1024));
        fs::write(public_dir.join("oversized.md"), oversized).unwrap();

        // Symlinked file (best-effort on Windows if privilege allows)
        let target_outside = temp_dir.join("outside.md");
        fs::write(&target_outside, "# Outside\n## Tasks\n- [ ] **T1**: Secret\n").unwrap();
        #[cfg(windows)]
        let _ = std::os::windows::fs::symlink_file(&target_outside, public_dir.join("linked.md"));
        #[cfg(unix)]
        let _ = std::os::unix::fs::symlink(&target_outside, public_dir.join("linked.md"));

        // Default scan excludes internal specs
        let public_only = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), false);
        assert_eq!(public_only.total_odd_count, 3);
        assert_eq!(public_only.in_progress_count, 1);
        assert_eq!(public_only.open_count, 2);
        assert_eq!(public_only.completed_count, 1);
        assert_eq!(public_only.total_tasks, 4);
        assert_eq!(public_only.total_completed_tasks, 2);
        assert_eq!(public_only.total_pending_tasks, 2);

        // Verify ranking: in-progress -> pending -> completed
        assert_eq!(public_only.specs[0].slug, "a-in-progress");
        assert_eq!(public_only.specs[0].status, OddSpecStatus::InProgress);
        assert_eq!(public_only.specs[1].slug, "b-pending");
        assert_eq!(public_only.specs[1].status, OddSpecStatus::Pending);
        assert_eq!(public_only.specs[2].slug, "z-completed");
        assert_eq!(public_only.specs[2].status, OddSpecStatus::Completed);
        assert!(!public_only.specs.iter().any(|s| s.slug == "oversized"));
        assert!(!public_only.specs.iter().any(|s| s.slug == "linked"));

        // Verify camelCase JSON contract
        let serialized = serde_json::to_value(&public_only).unwrap();
        assert!(serialized.get("totalOddCount").is_some());
        assert!(serialized.get("inProgressCount").is_some());
        assert!(serialized.get("totalCompletedTasks").is_some());
        assert_eq!(serialized["specs"][0]["status"], "in-progress");
        assert_eq!(serialized["specs"][0]["tier"], "public");
        assert_eq!(
            serialized["specs"][0]["relativePath"],
            "odd/tasks/a-in-progress.md"
        );
        assert!(serialized["specs"][0]["tasks"][0].get("highRisk").is_some());

        // Scan with include_internal = true includes .kite/tasks
        let with_internal = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), true);
        assert_eq!(with_internal.total_odd_count, 4);
        assert!(with_internal
            .specs
            .iter()
            .any(|s| s.slug == "internal-spec" && s.tier == OddSpecTier::Internal));

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_scan_real_repo_odd_tasks_directory() {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        let repo_root = manifest_dir.parent().unwrap();
        let snapshot = scan_odd_specs_at(Some(repo_root.to_str().unwrap()), false);

        assert!(snapshot.total_odd_count > 0);
        let tracker_spec = snapshot
            .specs
            .iter()
            .find(|s| s.slug == "odd-tracker-region-mod")
            .expect("odd-tracker-region-mod.md should be scanned from repo odd/tasks/");

        assert_eq!(tracker_spec.tier, OddSpecTier::Public);
        assert_eq!(tracker_spec.relative_path, "odd/tasks/odd-tracker-region-mod.md");
        assert_eq!(tracker_spec.specs_count, 3);
        assert_eq!(tracker_spec.total_tasks, 6);
        assert_eq!(tracker_spec.tasks[0].id, "T1");
        assert_eq!(tracker_spec.tasks[0].specs, vec!["S1", "S2"]);
        assert!(tracker_spec.tasks[0].high_risk);
        assert_eq!(tracker_spec.tasks[4].id, "T5");
        assert_eq!(tracker_spec.tasks[4].specs, vec!["S1", "S2", "S3"]);
        assert_eq!(tracker_spec.tasks[5].id, "T6");
        assert_eq!(tracker_spec.tasks[5].specs, vec!["S3"]);
    }

    #[test]
    fn test_parse_odd_lifecycle_headers_and_reverse_superseded_by_links() {
        let temp_dir = std::env::temp_dir().join(format!("kite_odd_lifecycle_{}", now_unix_ms()));
        let public_dir = temp_dir.join("odd").join("tasks");
        fs::create_dir_all(&public_dir).unwrap();

        fs::write(
            public_dir.join("legacy-panel.md"),
            "# Legacy Panel\n\
             Module: ui-shell\n\n\
             ## Specs\n\
             - **S1**: Old spec\n\n\
             ## Tasks\n\
             - [ ] **T1**: Stale unchecked task\n",
        )
        .unwrap();

        fs::write(
            public_dir.join("next-panel.md"),
            "# Next Panel\n\
             **Status**: active\n\
             **Module**: `ui-shell`\n\
             **Supersedes**: odd/tasks/legacy-panel.md, nonexistent-old\n\
             **Fixes**: bug-a, odd/tasks/bug-b.md\n\n\
             ## Specs\n\
             - **S1**: Replacement spec\n\n\
             ## Tasks\n\
             - [ ] **T1**: Active work\n",
        )
        .unwrap();

        fs::write(
            public_dir.join("parked-idea.md"),
            "# Parked Idea\n\
             Status: parked\n\
             Module: experiments\n\n\
             ## Tasks\n\
             - [ ] **T1**: Deferred task 1\n\
             - [ ] **T2**: Deferred task 2\n",
        )
        .unwrap();

        fs::write(
            public_dir.join("explicit-done.md"),
            "# Explicit Done\n\
             Status: completed\n\
             Module: ui-shell\n\n\
             ## Tasks\n\
             - [x] **T1**: Shipped\n\
             - [ ] **T2**: Optional follow-up\n",
        )
        .unwrap();

        fs::write(
            public_dir.join("v2-done-override.md"),
            "# V2 Done Override\n\
             Supersedes: explicit-done\n\n\
             ## Tasks\n\
             - [x] **T1**: Done\n",
        )
        .unwrap();

        let snap = scan_odd_specs_at(Some(temp_dir.to_str().unwrap()), false);
        assert_eq!(snap.total_odd_count, 5);
        assert_eq!(snap.open_count, 1);
        assert_eq!(snap.completed_count, 2);
        assert_eq!(snap.superseded_count, 1);
        assert_eq!(snap.parked_count, 1);
        // Only `next-panel` is active with 1 pending task; parked/superseded/explicit-completed are excluded
        assert_eq!(snap.total_pending_tasks, 1);

        let legacy = snap.specs.iter().find(|s| s.slug == "legacy-panel").unwrap();
        assert_eq!(legacy.lifecycle_status, OddLifecycleStatus::Superseded);
        assert_eq!(legacy.superseded_by, vec!["next-panel"]);
        assert_eq!(legacy.module.as_deref(), Some("ui-shell"));

        let next = snap.specs.iter().find(|s| s.slug == "next-panel").unwrap();
        assert_eq!(next.lifecycle_status, OddLifecycleStatus::Active);
        assert_eq!(next.supersedes, vec!["legacy-panel", "nonexistent-old"]);
        assert_eq!(next.fixes, vec!["bug-a", "bug-b"]);
        assert_eq!(next.module.as_deref(), Some("ui-shell"));

        let parked = snap.specs.iter().find(|s| s.slug == "parked-idea").unwrap();
        assert_eq!(parked.lifecycle_status, OddLifecycleStatus::Parked);

        // Explicit `Status: completed` stays Completed even if another spec lists `Supersedes: explicit-done`
        let explicit_done = snap.specs.iter().find(|s| s.slug == "explicit-done").unwrap();
        assert_eq!(explicit_done.lifecycle_status, OddLifecycleStatus::Completed);
        assert_eq!(explicit_done.superseded_by, vec!["v2-done-override"]);

        let json_val = serde_json::to_value(&snap).unwrap();
        assert_eq!(json_val["supersededCount"], 1);
        assert_eq!(json_val["parkedCount"], 1);
        assert_eq!(
            json_val["specs"]
                .as_array()
                .unwrap()
                .iter()
                .find(|v| v["slug"] == "legacy-panel")
                .unwrap()["lifecycleStatus"],
            "superseded"
        );

        let _ = fs::remove_dir_all(&temp_dir);
    }

    #[test]
    fn test_normalize_odd_slug_ref_handles_multibyte_utf8_safely() {
        assert_eq!(
            normalize_odd_slug_ref("odd/tasks/spec—1", "other"),
            Some("spec—1".to_string())
        );
        assert_eq!(
            normalize_odd_slug_ref("odd/tasks/spec—1.MD", "other"),
            Some("spec—1".to_string())
        );
        assert_eq!(
            normalize_odd_slug_ref("—.md", "other"),
            Some("—".to_string())
        );
        assert_eq!(
            normalize_odd_slug_ref("café", "other"),
            Some("café".to_string())
        );
        assert_eq!(normalize_odd_slug_ref("spec—1.md", "spec—1"), None);
    }
}
