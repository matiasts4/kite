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

fn validate_odd_slug(slug: &str) -> Result<&str, String> {
    let trimmed = slug.trim();
    if trimmed.is_empty() {
        return Err("Falta el parámetro slug".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || !trimmed
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("Slug inválido: solo se permiten caracteres [A-Za-z0-9_-].".to_string());
    }
    Ok(trimmed)
}

fn resolve_confined_odd_task_file(cwd: Option<&str>, slug: &str) -> Result<PathBuf, String> {
    let clean_slug = validate_odd_slug(slug)?;
    let tasks_dir = resolve_tasks_dir(cwd);
    let canon_dir = fs::canonicalize(&tasks_dir)
        .map_err(|e| format!("No se encontró el directorio de tareas: {e}"))?;
    let file_path = canon_dir.join(format!("{clean_slug}.md"));
    let canon_file = fs::canonicalize(&file_path)
        .map_err(|e| format!("No se encontró la tarea {}: {e}", file_path.display()))?;
    if !canon_file.starts_with(&canon_dir) || !canon_file.is_file() {
        return Err("Acceso denegado: la ruta de la tarea está fuera de .kite/tasks.".to_string());
    }
    Ok(canon_file)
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

    let file_path = match resolve_confined_odd_task_file(cwd, slug) {
        Ok(p) => p,
        Err(err) => return json!({ "success": false, "error": err }),
    };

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

    let file_path = match resolve_confined_odd_task_file(cwd, slug) {
        Ok(p) => p,
        Err(err) => return json!({ "success": false, "error": err }),
    };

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
#[path = "odd_tasks_tests.rs"]
mod tests;
