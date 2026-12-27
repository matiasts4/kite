use crate::agent_mind::memory::{load_agent_mind_at, revision_matches, sync_agent_instructions};
use crate::agent_mind::types::{
    AgentMindError, LinkedSkillContent, SkillFrontmatter, MAX_SKILLS, SKILL_BYTE_LIMIT,
    SKILL_DESCRIPTION_LIMIT, SKILL_NAME_LIMIT,
};
use crate::agent_mind::utils::{
    display_ok, ensure_agent_id, ensure_skill_id, has_disallowed_control, issue, modified_ms,
    prepare_file, read_regular, sha256_hex, skill_id_ok,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

static SKILLS_LOCK: OnceLock<Mutex<()>> = OnceLock::new();
static THREAD_VIEWED_SKILLS: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();
static AGENT_SKILL_DELTAS: OnceLock<Mutex<HashMap<String, Vec<String>>>> = OnceLock::new();

fn skills_lock() -> &'static Mutex<()> {
    SKILLS_LOCK.get_or_init(|| Mutex::new(()))
}

fn default_skill_origin() -> String {
    "user".to_string()
}

fn default_skill_state() -> String {
    "active".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SkillMeta {
    #[serde(default = "default_skill_enabled")]
    pub enabled: bool,
    #[serde(default)]
    pub uses: u64,
    #[serde(default)]
    pub last_used: Option<i64>,
    #[serde(default)]
    pub last_outcome: Option<String>,
    #[serde(default)]
    pub always_inline: bool,
    #[serde(default = "default_skill_origin")]
    pub origin: String,
    #[serde(default = "default_skill_state")]
    pub state: String,
    #[serde(default)]
    pub locked: bool,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub views: u64,
    #[serde(default)]
    pub patches: u64,
    #[serde(default)]
    pub friction_count: u64,
    #[serde(default)]
    pub last_patched_at: Option<i64>,
    #[serde(default)]
    pub created_at: Option<i64>,
    #[serde(default)]
    pub related_skills: Vec<String>,
    #[serde(default)]
    pub template_version: Option<u32>,
    #[serde(default)]
    pub baseline_sha256: Option<String>,
    #[serde(default)]
    pub fire_num: u64,
    #[serde(default)]
    pub fire_den: u64,
    #[serde(default)]
    pub confirm_count: u64,
    #[serde(default)]
    pub contradict_count: u64,
    #[serde(default)]
    pub success_count: u64,
    #[serde(default)]
    pub failure_count: u64,
}

fn default_skill_enabled() -> bool {
    true
}

impl Default for SkillMeta {
    fn default() -> Self {
        Self {
            enabled: true,
            uses: 0,
            last_used: None,
            last_outcome: None,
            always_inline: false,
            origin: default_skill_origin(),
            state: default_skill_state(),
            locked: false,
            pinned: false,
            views: 0,
            patches: 0,
            friction_count: 0,
            last_patched_at: None,
            created_at: None,
            related_skills: Vec::new(),
            template_version: None,
            baseline_sha256: None,
            fire_num: 0,
            fire_den: 0,
            confirm_count: 0,
            contradict_count: 0,
            success_count: 0,
            failure_count: 0,
        }
    }
}

/// Computes per-skill success/hit rate in `0.0..=1.0`.
/// Prefers explicit `success_count / (success_count + failure_count)` when outcomes are recorded,
/// falling back to `(uses - friction_count) / uses` when only usage/friction telemetry exists.
pub fn compute_skill_hit_rate(
    success_count: u64,
    failure_count: u64,
    uses: u64,
    friction_count: u64,
) -> Option<f64> {
    let total_outcomes = success_count.saturating_add(failure_count);
    if total_outcomes > 0 {
        let rate = (success_count as f64) / (total_outcomes as f64);
        return Some((rate * 1000.0).round() / 1000.0);
    }
    if uses > 0 {
        let clean = uses.saturating_sub(friction_count.min(uses));
        let rate = (clean as f64) / (uses as f64);
        return Some((rate * 1000.0).round() / 1000.0);
    }
    None
}

/// Stale or unused threshold in milliseconds (14 days).
pub const SKILL_UNUSED_STALE_WINDOW_MS: i64 = 14 * 24 * 60 * 60 * 1000;

fn is_skill_flagged_stale_or_unused(entry: &SkillMeta, now_ms: i64) -> bool {
    if entry.pinned {
        return false;
    }
    if entry.state == "stale" {
        return true;
    }
    let total_outcomes = entry.success_count.saturating_add(entry.failure_count);
    if total_outcomes >= 3 {
        if let Some(hr) = compute_skill_hit_rate(
            entry.success_count,
            entry.failure_count,
            entry.uses,
            entry.friction_count,
        ) {
            if hr < 0.40 {
                return true;
            }
        }
    }
    if entry.uses == 0 {
        if let Some(created) = entry.created_at {
            if now_ms.saturating_sub(created) >= SKILL_UNUSED_STALE_WINDOW_MS {
                return true;
            }
        }
    }
    false
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub(crate) fn skills_meta_path(agent_dir: &Path) -> PathBuf {
    agent_dir.join("skills-meta.json")
}

pub(crate) fn read_skills_meta(agent_dir: &Path) -> BTreeMap<String, SkillMeta> {
    let path = skills_meta_path(agent_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return BTreeMap::new();
    };
    serde_json::from_str::<BTreeMap<String, SkillMeta>>(&raw).unwrap_or_default()
}

pub(crate) fn write_skills_meta(
    root: &Path,
    agent_id: &str,
    meta: &BTreeMap<String, SkillMeta>,
) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    let path = skills_meta_path(&root.join(agent_id));
    prepare_file(root, &path)?;
    let serialized = serde_json::to_string_pretty(meta).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Kite could not store this agent data.")
    })?;
    fs::write(&path, serialized).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Kite could not store this agent data.")
    })
}

pub(crate) fn is_skill_enabled(meta: &BTreeMap<String, SkillMeta>, skill_id: &str) -> bool {
    meta.get(skill_id).map(|m| m.enabled).unwrap_or(true)
}

pub(crate) fn unquote(value: &str) -> String {
    let trimmed = value.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        trimmed[1..trimmed.len() - 1].to_string()
    } else {
        trimmed.to_string()
    }
}

fn push_unique_trimmed(target: &mut Vec<String>, raw: &str) {
    let cleaned = unquote(raw);
    let trimmed = cleaned.trim();
    if !trimmed.is_empty() && !target.iter().any(|existing| existing == trimmed) {
        target.push(trimmed.to_string());
    }
}

fn parse_yaml_bool(value: &str) -> Option<bool> {
    match unquote(value).trim().to_ascii_lowercase().as_str() {
        "true" | "yes" | "1" => Some(true),
        "false" | "no" | "0" => Some(false),
        _ => None,
    }
}

fn parse_inline_yaml_list(value: &str) -> Vec<String> {
    let trimmed = value.trim();
    let inner = trimmed
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .unwrap_or(trimmed);
    let mut out = Vec::new();
    let mut current = String::new();
    let mut quote: Option<char> = None;
    for ch in inner.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            current.push(ch);
            continue;
        }
        if ch == '"' || ch == '\'' {
            quote = Some(ch);
            current.push(ch);
        } else if ch == ',' {
            push_unique_trimmed(&mut out, &current);
            current.clear();
        } else {
            current.push(ch);
        }
    }
    push_unique_trimmed(&mut out, &current);
    out
}

fn split_top_level_inline_entries(raw: &str) -> Vec<String> {
    let mut parts = Vec::new();
    let mut current = String::new();
    let mut bracket_depth = 0usize;
    let mut quote: Option<char> = None;
    for ch in raw.chars() {
        if let Some(q) = quote {
            if ch == q {
                quote = None;
            }
            current.push(ch);
            continue;
        }
        match ch {
            '"' | '\'' => {
                quote = Some(ch);
                current.push(ch);
            }
            '[' => {
                bracket_depth += 1;
                current.push(ch);
            }
            ']' => {
                bracket_depth = bracket_depth.saturating_sub(1);
                current.push(ch);
            }
            ',' if bracket_depth == 0 => {
                let s = current.trim();
                if !s.is_empty() {
                    parts.push(s.to_string());
                }
                current.clear();
            }
            _ => current.push(ch),
        }
    }
    let s = current.trim();
    if !s.is_empty() {
        parts.push(s.to_string());
    }
    parts
}

fn parse_inline_requires(value: &str, bins: &mut Vec<String>, env: &mut Vec<String>) {
    let trimmed = value.trim();
    let Some(inner) = trimmed.strip_prefix('{').and_then(|s| s.strip_suffix('}')) else {
        return;
    };
    for entry in split_top_level_inline_entries(inner) {
        let Some((k, v)) = entry.split_once(':') else {
            continue;
        };
        match k.trim() {
            "bins" => {
                for item in parse_inline_yaml_list(v) {
                    push_unique_trimmed(bins, &item);
                }
            }
            "env" => {
                for item in parse_inline_yaml_list(v) {
                    push_unique_trimmed(env, &item);
                }
            }
            _ => {}
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum ReqListKind {
    Bins,
    Env,
}

pub fn parse_skill_frontmatter(source: &str) -> (SkillFrontmatter, String) {
    let normalized = source.strip_prefix('\u{feff}').unwrap_or(source);
    let lines: Vec<&str> = normalized.split('\n').collect();
    let Some(first) = lines.first() else {
        return (SkillFrontmatter::default(), String::new());
    };
    if first.trim_end_matches('\r').trim() != "---" {
        return (SkillFrontmatter::default(), normalized.trim().to_string());
    }
    let mut end_idx = None;
    for (idx, line) in lines.iter().enumerate().skip(1) {
        let trimmed = line.trim_end_matches('\r').trim();
        if trimmed == "---" || trimmed == "..." {
            end_idx = Some(idx);
            break;
        }
    }
    let Some(end_idx) = end_idx else {
        return (SkillFrontmatter::default(), normalized.trim().to_string());
    };

    let mut fm = SkillFrontmatter::default();
    let mut disable_model_invocation: Option<bool> = None;
    let mut manual_only_flag: Option<bool> = None;
    let mut in_requires = false;
    let mut req_list: Option<ReqListKind> = None;

    for raw_line in &lines[1..end_idx] {
        let line_no_cr = raw_line.trim_end_matches('\r');
        let trimmed = line_no_cr.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let indent = line_no_cr.len() - line_no_cr.trim_start().len();

        if indent == 0 {
            in_requires = false;
            req_list = None;
            let Some((key, value)) = trimmed.split_once(':') else {
                continue;
            };
            let key = key.trim();
            let value = value.trim();
            match key {
                "name" if fm.name.is_none() => fm.name = Some(unquote(value)),
                "description" if fm.description.is_none() => fm.description = Some(unquote(value)),
                "disable-model-invocation" => {
                    if let Some(b) = parse_yaml_bool(value) {
                        disable_model_invocation = Some(b);
                    }
                }
                "manual-only" | "manual_only" => {
                    if let Some(b) = parse_yaml_bool(value) {
                        manual_only_flag = Some(b);
                    }
                }
                "always-inline" | "always_inline" => {
                    if let Some(b) = parse_yaml_bool(value) {
                        fm.always_inline = b;
                    }
                }
                "context" | "context_mode" => {
                    let mode = unquote(value).trim().to_ascii_lowercase();
                    fm.context_mode = if mode == "fork" {
                        "fork".to_string()
                    } else {
                        "inline".to_string()
                    };
                }
                "requires" => {
                    if value.is_empty() {
                        in_requires = true;
                    } else if value.starts_with('{') {
                        parse_inline_requires(value, &mut fm.requires_bins, &mut fm.requires_env);
                    }
                }
                _ => {}
            }
            continue;
        }

        if !in_requires {
            continue;
        }

        if let Some(rest) = trimmed.strip_prefix('-') {
            if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                match req_list {
                    Some(ReqListKind::Bins) => push_unique_trimmed(&mut fm.requires_bins, rest),
                    Some(ReqListKind::Env) => push_unique_trimmed(&mut fm.requires_env, rest),
                    None => {}
                }
                continue;
            }
        }

        let Some((sub_key, sub_val)) = trimmed.split_once(':') else {
            continue;
        };
        let sub_key = sub_key.trim();
        let sub_val = sub_val.trim();
        match sub_key {
            "bins" => {
                if sub_val.is_empty() {
                    req_list = Some(ReqListKind::Bins);
                } else {
                    req_list = None;
                    for item in parse_inline_yaml_list(sub_val) {
                        push_unique_trimmed(&mut fm.requires_bins, &item);
                    }
                }
            }
            "env" => {
                if sub_val.is_empty() {
                    req_list = Some(ReqListKind::Env);
                } else {
                    req_list = None;
                    for item in parse_inline_yaml_list(sub_val) {
                        push_unique_trimmed(&mut fm.requires_env, &item);
                    }
                }
            }
            _ => {
                req_list = None;
            }
        }
    }

    fm.manual_only = disable_model_invocation.unwrap_or(false) || manual_only_flag.unwrap_or(false);
    let body = lines[end_idx + 1..]
        .join("\n")
        .replace('\r', "")
        .trim()
        .to_string();
    (fm, body)
}

pub fn check_skill_eligibility(meta: &SkillFrontmatter) -> (bool, Vec<String>) {
    let mut missing = Vec::new();
    for bin in &meta.requires_bins {
        let trimmed = bin.trim();
        if trimmed.is_empty() {
            continue;
        }
        let found = if trimmed.contains('/') || trimmed.contains('\\') {
            Path::new(trimmed).is_file()
        } else {
            crate::chat::utils::find_in_path(trimmed).is_some()
        };
        if !found {
            missing.push(format!("bin:{trimmed}"));
        }
    }
    for env_key in &meta.requires_env {
        let trimmed = env_key.trim();
        if trimmed.is_empty() {
            continue;
        }
        let present = std::env::var_os(trimmed).is_some_and(|v| !v.is_empty());
        if !present {
            missing.push(format!("env:{trimmed}"));
        }
    }
    (missing.is_empty(), missing)
}

pub(crate) fn agent_dir_for_skill_path(path: &Path) -> Option<&Path> {
    let parent = path.parent()?;
    if path.file_name().and_then(|n| n.to_str()) == Some("SKILL.md")
        && parent
            .parent()
            .and_then(|p| p.file_name())
            .and_then(|n| n.to_str())
            == Some("skills")
    {
        return parent.parent()?.parent();
    }
    if parent.file_name().and_then(|n| n.to_str()) == Some("skills") {
        return parent.parent();
    }
    None
}

pub(crate) fn skill_summary(skill_id: &str, source: &str, path: &Path) -> (Value, Option<Value>) {
    let meta = agent_dir_for_skill_path(path)
        .map(read_skills_meta)
        .unwrap_or_default();
    let entry = meta.get(skill_id).cloned().unwrap_or_default();
    skill_summary_with_meta(skill_id, source, path, &entry)
}

pub(crate) fn skill_summary_with_meta(
    skill_id: &str,
    source: &str,
    path: &Path,
    entry: &SkillMeta,
) -> (Value, Option<Value>) {
    let (fm, _) = parse_skill_frontmatter(source);
    let (eligible, missing_requirements) = check_skill_eligibility(&fm);
    let mut invalid = false;
    let name = match fm.name {
        Some(name) if display_ok(&name, SKILL_NAME_LIMIT) && !name.is_empty() => name,
        Some(_) => {
            invalid = true;
            if display_ok(skill_id, SKILL_NAME_LIMIT) {
                skill_id.to_string()
            } else {
                "Skill".to_string()
            }
        }
        None => skill_id.to_string(),
    };
    let description = match fm.description {
        Some(description) if display_ok(&description, SKILL_DESCRIPTION_LIMIT) => description,
        Some(_) => {
            invalid = true;
            String::new()
        }
        None => String::new(),
    };
    let last_used = entry
        .last_used
        .map(|ms| json!(ms.to_string()))
        .unwrap_or(Value::Null);
    let hit_rate = compute_skill_hit_rate(
        entry.success_count,
        entry.failure_count,
        entry.uses,
        entry.friction_count,
    );
    let stale_or_unused = is_skill_flagged_stale_or_unused(entry, now_unix_ms());
    let summary = json!({
        "id": skill_id,
        "name": name,
        "description": description,
        "updatedAtUnixMs": modified_ms(path).unwrap_or(0),
        "revision": sha256_hex(source.as_bytes()),
        "enabled": entry.enabled,
        "uses": entry.uses,
        "lastUsed": last_used,
        "lastOutcome": entry.last_outcome,
        "manualOnly": fm.manual_only,
        "contextMode": fm.context_mode,
        "alwaysInline": fm.always_inline || entry.always_inline,
        "origin": entry.origin,
        "state": entry.state,
        "locked": entry.locked,
        "pinned": entry.pinned,
        "views": entry.views,
        "patches": entry.patches,
        "frictionCount": entry.friction_count,
        "successCount": entry.success_count,
        "failureCount": entry.failure_count,
        "hitRate": hit_rate,
        "staleOrUnused": stale_or_unused,
        "lastPatchedAt": entry.last_patched_at,
        "createdAt": entry.created_at,
        "relatedSkills": entry.related_skills,
        "templateVersion": entry.template_version,
        "baselineSha256": entry.baseline_sha256,
        "requiresBins": fm.requires_bins,
        "requiresEnv": fm.requires_env,
        "eligible": eligible,
        "missingRequirements": missing_requirements,
    });
    let issue = if invalid {
        Some(issue("skillInvalid", Some(skill_id), None))
    } else {
        None
    };
    (summary, issue)
}

pub(crate) fn safe_issue_id(skill_id: &str) -> Option<&str> {
    if skill_id.len() <= 128 && !has_disallowed_control(skill_id) {
        Some(skill_id)
    } else {
        None
    }
}

pub(crate) fn read_skills(dir: &Path) -> (Vec<Value>, Vec<Value>) {
    if !dir.exists() {
        return (Vec::new(), Vec::new());
    }
    let entries = match fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(_) => return (Vec::new(), vec![issue("skillsUnreadable", None, None)]),
    };
    let mut paths = Vec::new();
    for entry in entries {
        let Ok(entry) = entry else {
            return (Vec::new(), vec![issue("skillsUnreadable", None, None)]);
        };
        paths.push(entry.path());
    }
    paths.sort();
    let mut meta_map = dir.parent().map(read_skills_meta).unwrap_or_default();
    let mut skills = Vec::new();
    let mut issues = Vec::new();
    let mut candidates: Vec<(String, PathBuf, bool)> = Vec::new();
    for path in paths {
        let Some(file_name) = path.file_name().and_then(|name| name.to_str()) else {
            issues.push(issue("skillPathRejected", None, None));
            continue;
        };
        if file_name.starts_with('.') {
            continue;
        }
        let meta = match fs::symlink_metadata(&path) {
            Ok(meta) => meta,
            Err(_) => {
                if file_name.ends_with(".md") {
                    let skill_id = &file_name[..file_name.len() - 3];
                    issues.push(issue("skillUnreadable", safe_issue_id(skill_id), None));
                } else if skill_id_ok(file_name) {
                    issues.push(issue("skillUnreadable", safe_issue_id(file_name), None));
                }
                continue;
            }
        };
        if meta.file_type().is_symlink() {
            if file_name.ends_with(".md") {
                let skill_id = &file_name[..file_name.len() - 3];
                issues.push(issue("skillPathRejected", safe_issue_id(skill_id), None));
            } else if skill_id_ok(file_name) {
                issues.push(issue("skillPathRejected", safe_issue_id(file_name), None));
            }
            continue;
        }
        if meta.file_type().is_dir() {
            let skill_id = file_name;
            let candidate = path.join("SKILL.md");
            match fs::symlink_metadata(&candidate) {
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(_) => {
                    issues.push(issue("skillUnreadable", safe_issue_id(skill_id), None));
                    continue;
                }
                Ok(file_meta) => {
                    if !file_meta.file_type().is_file() || !skill_id_ok(skill_id) {
                        issues.push(issue(
                            "skillPathRejected",
                            safe_issue_id(skill_id),
                            None,
                        ));
                        continue;
                    }
                    candidates.push((skill_id.to_string(), candidate, true));
                }
            }
            continue;
        }
        if !file_name.ends_with(".md") {
            continue;
        }
        let skill_id = &file_name[..file_name.len() - 3];
        if !meta.file_type().is_file() || !skill_id_ok(skill_id) {
            issues.push(issue(
                "skillPathRejected",
                safe_issue_id(skill_id),
                None,
            ));
            continue;
        }
        candidates.push((skill_id.to_string(), path, false));
    }
    candidates.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| b.2.cmp(&a.2)));

    let mut seen_ids = HashSet::new();
    let mut truncated = false;
    for (skill_id, path, _) in candidates {
        if !seen_ids.insert(skill_id.clone()) {
            continue;
        }
        let bytes = match fs::read(&path) {
            Ok(bytes) => bytes,
            Err(_) => {
                issues.push(issue("skillUnreadable", Some(&skill_id), None));
                continue;
            }
        };
        if bytes.len() > SKILL_BYTE_LIMIT {
            issues.push(issue(
                "skillUnreadable",
                Some(&skill_id),
                Some(&sha256_hex(&bytes)),
            ));
            continue;
        }
        let Ok(source) = String::from_utf8(bytes) else {
            issues.push(issue("skillUnreadable", Some(&skill_id), None));
            continue;
        };
        if skills.len() >= MAX_SKILLS {
            truncated = true;
            continue;
        }
        let skill_meta = meta_map.remove(&skill_id).unwrap_or_default();
        let (summary, skill_issue) =
            skill_summary_with_meta(&skill_id, &source, &path, &skill_meta);
        skills.push(summary);
        if let Some(skill_issue) = skill_issue {
            issues.push(skill_issue);
        }
    }
    if truncated {
        issues.push(issue("skillsTruncated", None, None));
    }
    (skills, issues)
}


pub(crate) fn skill_path(root: &Path, agent_id: &str, skill_id: &str) -> PathBuf {
    root.join(agent_id)
        .join("skills")
        .join(format!("{skill_id}.md"))
}

pub(crate) fn resolve_skill_file(root: &Path, agent_id: &str, skill_id: &str) -> Option<PathBuf> {
    if !skill_id_ok(skill_id) {
        return None;
    }
    let skills_dir = root.join(agent_id).join("skills");
    let skill_subdir = skills_dir.join(skill_id);
    let dir_skill = skill_subdir.join("SKILL.md");
    if fs::symlink_metadata(&skill_subdir).is_ok_and(|m| m.file_type().is_symlink()) {
        return Some(dir_skill);
    }
    if fs::symlink_metadata(&dir_skill).is_ok() {
        return Some(dir_skill);
    }
    let flat_skill = skills_dir.join(format!("{skill_id}.md"));
    if fs::symlink_metadata(&flat_skill).is_ok() {
        return Some(flat_skill);
    }
    None
}

fn is_symlink_skill_dir(path: &Path) -> bool {
    path.file_name().and_then(|n| n.to_str()) == Some("SKILL.md")
        && path
            .parent()
            .and_then(|p| fs::symlink_metadata(p).ok())
            .is_some_and(|m| m.file_type().is_symlink())
}

pub(crate) fn read_skill_source(path: &Path) -> Result<Option<String>, AgentMindError> {
    if is_symlink_skill_dir(path) {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Agent data could not be opened safely.",
        ));
    }
    match read_regular(path) {
        Ok(None) => Ok(None),
        Ok(Some(bytes)) if bytes.len() > SKILL_BYTE_LIMIT => Err(AgentMindError::new(
            "agent_data_too_large",
            "The agent data exceeds Kite's safe limit.",
        )),
        Ok(Some(bytes)) => String::from_utf8(bytes).map(Some).map_err(|_| {
            AgentMindError::new(
                "agent_data_unreadable",
                "Agent data could not be read, so Kite left it unchanged.",
            )
        }),
        Err(_) => Err(AgentMindError::new(
            "agent_data_unreadable",
            "Agent data could not be read, so Kite left it unchanged.",
        )),
    }
}


pub(crate) fn store_skill_file(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    source: &str,
) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    if source.len() > SKILL_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "The agent data exceeds Kite's safe limit.",
        ));
    }
    let path = match resolve_skill_file(root, agent_id, skill_id) {
        Some(existing)
            if existing.file_name().and_then(|n| n.to_str()) == Some("SKILL.md") =>
        {
            if is_symlink_skill_dir(&existing) {
                return Err(AgentMindError::new(
                    "agent_data_unsafe",
                    "Agent data could not be opened safely.",
                ));
            }
            existing
        }
        _ => skill_path(root, agent_id, skill_id),
    };
    prepare_file(root, &path)?;
    fs::write(&path, source).map_err(|_| {
        AgentMindError::new(
            "agent_data_failed",
            "Kite could not store this agent data.",
        )
    })?;
    let _ = sync_agent_instructions(root, agent_id);
    Ok(())
}

pub(crate) fn skill_document(skill_id: &str, source: &str, path: &Path) -> Value {
    let (summary, _) = skill_summary(skill_id, source, path);
    let mut document = summary;
    if let Some(object) = document.as_object_mut() {
        object.insert("schemaVersion".to_string(), json!(1));
        object.insert("source".to_string(), json!(source));
    }
    document
}

pub(crate) fn load_agent_skill_at(root: &Path, agent_id: &str, skill_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    };
    let Some(source) = read_skill_source(&path)? else {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    };
    Ok(skill_document(skill_id, &source, &path))
}

pub(crate) fn write_agent_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    source: &str,
    expected_revision: Option<&str>,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let path = resolve_skill_file(root, agent_id, skill_id)
        .unwrap_or_else(|| skill_path(root, agent_id, skill_id));
    if is_symlink_skill_dir(&path) {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Agent data could not be opened safely.",
        ));
    }
    if source.trim().is_empty() {
        if let Some(existing) = read_skill_source(&path)? {
            if !existing.trim().is_empty() {
                return Err(AgentMindError::new(
                    "empty_skill_overwrite",
                    "Re-open the skill before replacing it with an empty draft.",
                ));
            }
        }
    }
    revision_matches(&path, expected_revision)?;
    store_skill_file(root, agent_id, skill_id, source)?;
    load_agent_mind_at(root, agent_id)
}

pub(crate) fn remove_agent_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    expected_revision: &str,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    };
    let Some(source) = read_skill_source(&path)? else {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    };
    if sha256_hex(source.as_bytes()) != expected_revision {
        return Err(AgentMindError::new(
            "agent_data_conflict",
            "This agent data changed. Reload it before saving again.",
        ));
    }
    if fs::symlink_metadata(&path).is_ok_and(|meta| meta.file_type().is_symlink())
        || is_symlink_skill_dir(&path)
    {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Agent data could not be opened safely.",
        ));
    }
    fs::remove_file(&path).map_err(|_| {
        AgentMindError::new(
            "agent_data_failed",
            "Kite could not complete the agent data operation.",
        )
    })?;
    if path.file_name().and_then(|n| n.to_str()) == Some("SKILL.md") {
        if let Some(skill_dir) = path.parent() {
            let _ = fs::remove_dir(skill_dir);
        }
    }
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    if meta.remove(skill_id).is_some() {
        let _ = write_skills_meta(root, agent_id, &meta);
    }
    let _ = sync_agent_instructions(root, agent_id);
    let mind = load_agent_mind_at(root, agent_id)?;
    Ok(json!({
        "removed": true,
        "mind": mind,
    }))
}

pub(crate) fn set_agent_skill_enabled_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    enabled: bool,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    };
    if read_skill_source(&path)?.is_none() {
        return Err(AgentMindError::new(
            "agent_data_unreadable",
            "That skill does not exist.",
        ));
    }
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    entry.enabled = enabled;
    write_skills_meta(root, agent_id, &meta)?;
    let _ = sync_agent_instructions(root, agent_id);
    load_agent_mind_at(root, agent_id)
}

pub fn record_skills_used_at(
    root: &Path,
    agent_id: &str,
    skill_ids: &[String],
    outcome: Option<&str>,
) {
    if skill_ids.is_empty() || ensure_agent_id(agent_id).is_err() {
        return;
    }
    let agent_dir = root.join(agent_id);
    if !agent_dir.exists() {
        return;
    }
    let mut meta = read_skills_meta(&agent_dir);
    let now = now_unix_ms();
    let mut changed = false;
    for skill_id in skill_ids {
        if ensure_skill_id(skill_id).is_err() {
            continue;
        }
        let entry = meta.entry(skill_id.clone()).or_default();
        if !entry.enabled {
            continue;
        }
        entry.uses = entry.uses.saturating_add(1);
        entry.last_used = Some(now);
        if let Some(out) = outcome {
            entry.last_outcome = Some(out.to_string());
            let lower = out.trim().to_ascii_lowercase();
            if matches!(lower.as_str(), "succeeded" | "success" | "ok" | "clean" | "passed") {
                entry.success_count = entry.success_count.saturating_add(1);
                entry.confirm_count = entry.confirm_count.saturating_add(1);
            } else if matches!(lower.as_str(), "failed" | "error" | "friction" | "reverted") {
                entry.failure_count = entry.failure_count.saturating_add(1);
                entry.friction_count = entry.friction_count.saturating_add(1);
                entry.contradict_count = entry.contradict_count.saturating_add(1);
            }
        }
        changed = true;
    }
    if changed {
        let _ = write_skills_meta(root, agent_id, &meta);
    }
}

fn plain_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.strip_prefix(r"\\?\").unwrap_or(raw.as_ref()).to_string()
}

fn path_within_root(candidate_canon: &Path, root_canon: &Path) -> bool {
    if candidate_canon == root_canon || candidate_canon.starts_with(root_canon) {
        return true;
    }
    #[cfg(windows)]
    {
        let cand_lower = plain_display_path(candidate_canon).to_ascii_lowercase();
        let root_lower = plain_display_path(root_canon).to_ascii_lowercase();
        let root_trim = root_lower.trim_end_matches('\\');
        return cand_lower == root_trim || cand_lower.starts_with(&format!("{root_trim}\\"));
    }
    #[cfg(not(windows))]
    false
}

pub fn existing_global_skill_roots(home: &Path) -> Vec<PathBuf> {
    [
        home.join(".claude").join("skills"),
        home.join(".grok").join("skills"),
        home.join(".codex").join("skills"),
        home.join(".cursor").join("skills"),
        home.join(".gemini").join("antigravity-cli").join("skills"),
        home.join(".gemini").join("antigravity").join("skills"),
        home.join(".gemini").join("skills"),
        home.join(".agents").join("skills"),
        home.join(".config").join("agents").join("skills"),
        home.join(".config").join("opencode").join("skills"),
        home.join(".copilot").join("skills"),
        home.join(".kimi").join("skills"),
        home.join(".amp").join("skills"),
        home.join(".config").join("amp").join("skills"),
        home.join(".factory").join("skills"),
        home.join(".droid").join("skills"),
    ]
    .into_iter()
    .filter(|root| root.is_dir())
    .collect()
}

fn scan_skill_root(
    skills_dir: &Path,
    scope: &str,
    seen_slugs: &mut HashSet<String>,
    out: &mut Vec<Value>,
) {
    let Ok(entries) = fs::read_dir(skills_dir) else {
        return;
    };
    let Ok(root_canon) = skills_dir.canonicalize() else {
        return;
    };
    let mut dirs: Vec<(String, PathBuf)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(slug) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if slug == "kite-dispatch" || !skill_id_ok(slug) {
            continue;
        }
        if fs::symlink_metadata(&path)
            .map(|m| m.file_type().is_dir())
            .unwrap_or(false)
        {
            dirs.push((slug.to_string(), path));
        }
    }
    dirs.sort_by(|a, b| a.0.cmp(&b.0));

    for (slug, dir_path) in dirs {
        if seen_slugs.contains(&slug) {
            continue;
        }
        let skill_file = dir_path.join("SKILL.md");
        let Ok(file_canon) = skill_file.canonicalize() else {
            continue;
        };
        if !path_within_root(&file_canon, &root_canon) {
            continue;
        }
        let Ok(Some(source)) = read_skill_source(&skill_file) else {
            continue;
        };
        seen_slugs.insert(slug.clone());

        let (fm, _) = parse_skill_frontmatter(&source);
        let (eligible, missing_requirements) = check_skill_eligibility(&fm);
        let name = fm
            .name
            .filter(|n| !n.trim().is_empty() && display_ok(n, SKILL_NAME_LIMIT))
            .unwrap_or_else(|| slug.clone());
        let description = fm
            .description
            .filter(|d| display_ok(d, SKILL_DESCRIPTION_LIMIT))
            .unwrap_or_default();

        out.push(json!({
            "id": slug,
            "refKey": format!("{scope}:{slug}"),
            "name": name,
            "description": description,
            "scope": scope,
            "path": plain_display_path(&file_canon),
            "manualOnly": fm.manual_only,
            "contextMode": fm.context_mode,
            "requiresBins": fm.requires_bins,
            "requiresEnv": fm.requires_env,
            "eligible": eligible,
            "missingRequirements": missing_requirements,
        }));
    }
}

pub fn discover_available_skills_at(workspace_root: Option<&Path>, home: &Path) -> Vec<Value> {
    let mut seen_slugs = HashSet::new();
    let mut out = Vec::new();

    if let Some(ws) = workspace_root {
        let ws_agents = ws.join(".agents").join("skills");
        if ws_agents.is_dir() {
            scan_skill_root(&ws_agents, "workspace", &mut seen_slugs, &mut out);
        }
        let ws_claude = ws.join(".claude").join("skills");
        if ws_claude.is_dir() {
            scan_skill_root(&ws_claude, "workspace", &mut seen_slugs, &mut out);
        }
    }

    for global_root in existing_global_skill_roots(home) {
        scan_skill_root(&global_root, "global", &mut seen_slugs, &mut out);
    }

    out
}

fn read_contained_skill_file(
    ref_key: &str,
    id: &str,
    scope: &str,
    root: &Path,
    skill_file: &Path,
) -> Result<Option<LinkedSkillContent>, AgentMindError> {
    if !skill_file.exists() {
        return Ok(None);
    }
    let root_canon = root.canonicalize().map_err(|_| {
        AgentMindError::new("agent_data_unsafe", "Linked skill root is unavailable.")
    })?;
    let file_canon = skill_file.canonicalize().map_err(|_| {
        AgentMindError::new("agent_data_unsafe", "Linked skill path could not be resolved.")
    })?;
    if !path_within_root(&file_canon, &root_canon) {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Linked skill path escapes its authorized skill root.",
        ));
    }
    let Some(source) = read_skill_source(&file_canon)? else {
        return Ok(None);
    };
    let (frontmatter, body) = parse_skill_frontmatter(&source);
    Ok(Some(LinkedSkillContent {
        ref_key: ref_key.to_string(),
        id: id.to_string(),
        scope: scope.to_string(),
        path: plain_display_path(&file_canon),
        frontmatter,
        body,
        source,
    }))
}

pub(crate) fn validate_linked_skill_ref(raw: &str) -> Result<String, AgentMindError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || has_disallowed_control(trimmed) {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Invalid linked skill reference.",
        ));
    }
    if let Some(slug) = trimmed.strip_prefix("workspace:") {
        ensure_skill_id(slug)?;
        return Ok(trimmed.to_string());
    }
    if let Some(slug) = trimmed.strip_prefix("global:") {
        ensure_skill_id(slug)?;
        return Ok(trimmed.to_string());
    }
    if let Some(raw_path) = trimmed.strip_prefix("path:") {
        let path_str = raw_path.trim();
        let p = Path::new(path_str);
        if path_str.is_empty()
            || !p.is_absolute()
            || p.components().any(|c| matches!(c, Component::ParentDir))
        {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Linked skill path must be an absolute path without traversal.",
            ));
        }
        let is_markdown = p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md"));
        if !is_markdown {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Linked skill path must reference a markdown file.",
            ));
        }
        return Ok(format!("path:{path_str}"));
    }
    Err(AgentMindError::new(
        "agent_data_unsafe",
        "Unsupported linked skill reference prefix.",
    ))
}

pub(crate) fn read_linked_skill_content_in_roots(
    ref_key: &str,
    workspace_roots: &[PathBuf],
    home: &Path,
) -> Result<LinkedSkillContent, AgentMindError> {
    let normalized = validate_linked_skill_ref(ref_key)?;
    let trimmed = normalized.as_str();
    if let Some(slug) = trimmed.strip_prefix("workspace:") {
        ensure_skill_id(slug)?;
        if slug == "kite-dispatch" {
            return Err(AgentMindError::new(
                "skill_not_found",
                "Internal dispatch skill cannot be linked directly.",
            ));
        }
        for ws in workspace_roots {
            for rel_root in [ws.join(".agents").join("skills"), ws.join(".claude").join("skills")] {
                if !rel_root.is_dir() {
                    continue;
                }
                let candidate = rel_root.join(slug).join("SKILL.md");
                if let Some(loaded) =
                    read_contained_skill_file(trimmed, slug, "workspace", &rel_root, &candidate)?
                {
                    return Ok(loaded);
                }
            }
        }
        return Err(AgentMindError::new(
            "skill_not_found",
            "That workspace skill could not be found.",
        ));
    }

    if let Some(slug) = trimmed.strip_prefix("global:") {
        ensure_skill_id(slug)?;
        if slug == "kite-dispatch" {
            return Err(AgentMindError::new(
                "skill_not_found",
                "Internal dispatch skill cannot be linked directly.",
            ));
        }
        for global_root in existing_global_skill_roots(home) {
            let candidate = global_root.join(slug).join("SKILL.md");
            if let Some(loaded) =
                read_contained_skill_file(trimmed, slug, "global", &global_root, &candidate)?
            {
                return Ok(loaded);
            }
        }
        return Err(AgentMindError::new(
            "skill_not_found",
            "That global skill could not be found.",
        ));
    }

    if let Some(raw_path) = trimmed.strip_prefix("path:") {
        let p = Path::new(raw_path.trim());
        if raw_path.trim().is_empty()
            || !p.is_absolute()
            || p.components().any(|c| matches!(c, Component::ParentDir))
        {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Linked skill path must be an absolute path without traversal.",
            ));
        }
        let is_markdown = p
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md"));
        if !is_markdown {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Linked skill path must reference a markdown file.",
            ));
        }
        let canon = p.canonicalize().map_err(|_| {
            AgentMindError::new("skill_not_found", "Linked skill file could not be found.")
        })?;
        let mut allowed_roots: Vec<PathBuf> = Vec::new();
        for ws in workspace_roots {
            if let Ok(c) = ws.canonicalize() {
                allowed_roots.push(c);
            }
        }
        for gr in existing_global_skill_roots(home) {
            if let Ok(c) = gr.canonicalize() {
                allowed_roots.push(c);
            }
        }
        if !allowed_roots
            .iter()
            .any(|root| path_within_root(&canon, root))
        {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Linked skill path is outside authorized skill roots.",
            ));
        }
        let Some(source) = read_skill_source(&canon)? else {
            return Err(AgentMindError::new(
                "skill_not_found",
                "Linked skill file could not be found.",
            ));
        };
        let id = canon
            .parent()
            .and_then(|parent| {
                if canon.file_name().and_then(|n| n.to_str()) == Some("SKILL.md") {
                    parent.file_name().and_then(|n| n.to_str())
                } else {
                    canon.file_stem().and_then(|n| n.to_str())
                }
            })
            .filter(|s| skill_id_ok(s))
            .unwrap_or("linked-skill")
            .to_string();
        let (frontmatter, body) = parse_skill_frontmatter(&source);
        return Ok(LinkedSkillContent {
            ref_key: trimmed.to_string(),
            id,
            scope: "path".to_string(),
            path: plain_display_path(&canon),
            frontmatter,
            body,
            source,
        });
    }

    Err(AgentMindError::new(
        "agent_data_unsafe",
        "Unsupported linked skill reference prefix.",
    ))
}

pub fn read_linked_skill_content(
    ref_key: &str,
    workspace_root: Option<&Path>,
    home: &Path,
) -> Result<LinkedSkillContent, AgentMindError> {
    let roots = workspace_root
        .map(|p| vec![p.to_path_buf()])
        .unwrap_or_default();
    read_linked_skill_content_in_roots(ref_key, &roots, home)
}

fn slugify_skill_name(name: &str) -> String {
    let mut slug = String::new();
    let mut prev_dash = false;
    for ch in name.chars() {
        if ch.is_ascii_alphanumeric() {
            slug.push(ch.to_ascii_lowercase());
            prev_dash = false;
        } else if !prev_dash && !slug.is_empty() {
            slug.push('-');
            prev_dash = true;
        }
        if slug.len() >= 56 {
            break;
        }
    }
    let trimmed = slug.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "captured-skill".to_string()
    } else {
        trimmed
    }
}

fn yaml_scalar(raw: &str) -> String {
    let cleaned = raw
        .replace('\r', " ")
        .replace('\n', " ")
        .trim()
        .to_string();
    if cleaned.contains(':') || cleaned.contains('#') || cleaned.contains('"') {
        format!("\"{}\"", cleaned.replace('"', "\\\""))
    } else {
        cleaned
    }
}

fn extract_message_role_and_text(msg: &Value) -> Option<(String, String)> {
    if let Some(s) = msg.as_str() {
        let trimmed = s.trim();
        return (!trimmed.is_empty()).then(|| ("Step".to_string(), trimmed.to_string()));
    }
    let role_raw = msg
        .get("role")
        .or_else(|| msg.get("kind"))
        .or_else(|| msg.get("author"))
        .and_then(Value::as_str)
        .unwrap_or("Step")
        .trim();
    let role = match role_raw.to_ascii_lowercase().as_str() {
        "user" | "human" => "Request".to_string(),
        "assistant" | "agent" | "model" => "Procedure".to_string(),
        "tool" | "command" => "Command".to_string(),
        _ if !role_raw.is_empty() => role_raw.chars().take(24).collect(),
        _ => "Step".to_string(),
    };
    let text = msg
        .get("text")
        .or_else(|| msg.get("content"))
        .or_else(|| msg.get("body"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())?;
    Some((role, text.to_string()))
}

pub fn capture_skill_from_chat_at(
    root: &Path,
    agent_id: &str,
    name: &str,
    description: &str,
    messages: &[Value],
    manual_only: bool,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let clean_name: String = name
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(SKILL_NAME_LIMIT)
        .collect();
    if clean_name.is_empty() || !display_ok(&clean_name, SKILL_NAME_LIMIT) {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Provide a valid skill name.",
        ));
    }

    let raw_desc = description
        .replace(['\r', '\n'], " ")
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let clean_desc: String = if raw_desc.is_empty() {
        format!("Captured workflow for {clean_name}.")
    } else {
        raw_desc
    }
    .chars()
    .take(SKILL_DESCRIPTION_LIMIT)
    .collect();
    if !display_ok(&clean_desc, SKILL_DESCRIPTION_LIMIT) {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Skill description contains disallowed control characters.",
        ));
    }

    let base_slug = slugify_skill_name(&clean_name);
    let mut skill_id = base_slug.clone();
    let mut suffix = 2usize;
    while resolve_skill_file(root, agent_id, &skill_id).is_some() {
        let prefix: String = base_slug.chars().take(52).collect();
        skill_id = format!("{prefix}-{suffix}");
        suffix += 1;
    }
    ensure_skill_id(&skill_id)?;

    let mut steps = Vec::new();
    for msg in messages.iter().take(24) {
        let Some((role, text)) = extract_message_role_and_text(msg) else {
            continue;
        };
        let bounded: String = text.replace('\r', "").chars().take(2000).collect();
        if !bounded.trim().is_empty() {
            steps.push(format!("### {role}\n{}", bounded.trim()));
        }
    }
    if steps.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Provide at least one non-empty chat message to capture.",
        ));
    }

    let mut frontmatter = format!(
        "---\nname: {}\ndescription: {}\n",
        yaml_scalar(&clean_name),
        yaml_scalar(&clean_desc),
    );
    if manual_only {
        frontmatter.push_str("disable-model-invocation: true\n");
    }
    frontmatter.push_str("---\n\n## Captured Workflow\n\n");

    let mut body = steps.join("\n\n");
    let max_body_bytes = SKILL_BYTE_LIMIT.saturating_sub(frontmatter.len() + 2);
    if body.len() > max_body_bytes {
        let mut truncated = String::new();
        for ch in body.chars() {
            if truncated.len() + ch.len_utf8() > max_body_bytes {
                break;
            }
            truncated.push(ch);
        }
        body = truncated.trim_end().to_string();
    }
    let source = format!("{frontmatter}{body}\n");
    store_skill_file(root, agent_id, &skill_id, &source)?;
    let mut mind = load_agent_mind_at(root, agent_id)?;
    if let Some(obj) = mind.as_object_mut() {
        obj.insert("capturedSkillId".to_string(), json!(skill_id));
    }
    Ok(mind)
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SkillWriteOutcome {
    Committed {
        skill_id: String,
        summary: Value,
        entry: kite_ctx::SkillLedgerEntry,
        warnings: Vec<kite_ctx::SkillGuardFinding>,
    },
    Staged {
        skill_id: String,
        pending: crate::agent_mind::pending_writes::PendingMindWrite,
        warnings: Vec<kite_ctx::SkillGuardFinding>,
    },
}

pub fn record_thread_skill_viewed(thread_id: &str, skill_id: &str) {
    let tid = thread_id.trim();
    let sid = skill_id.trim();
    if tid.is_empty() || sid.is_empty() {
        return;
    }
    let map = THREAD_VIEWED_SKILLS.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        let list = guard.entry(tid.to_string()).or_default();
        if !list.iter().any(|x| x == sid) {
            list.push(sid.to_string());
        }
    }
}

pub fn peek_thread_viewed_skills(thread_id: &str) -> Vec<String> {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return Vec::new();
    }
    let map = THREAD_VIEWED_SKILLS.get_or_init(|| Mutex::new(HashMap::new()));
    map.lock()
        .ok()
        .and_then(|g| g.get(tid).cloned())
        .unwrap_or_default()
}

pub fn take_thread_viewed_skills(thread_id: &str) -> Vec<String> {
    let tid = thread_id.trim();
    if tid.is_empty() {
        return Vec::new();
    }
    let map = THREAD_VIEWED_SKILLS.get_or_init(|| Mutex::new(HashMap::new()));
    map.lock()
        .ok()
        .and_then(|mut g| g.remove(tid))
        .unwrap_or_default()
}

pub fn push_skill_index_delta(agent_id: &str, notice: &str) {
    let aid = agent_id.trim();
    let line = notice.trim();
    if aid.is_empty() || line.is_empty() {
        return;
    }
    let map = AGENT_SKILL_DELTAS.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(mut guard) = map.lock() {
        let list = guard.entry(aid.to_string()).or_default();
        if !list.iter().any(|x| x == line) {
            list.push(line.to_string());
        }
        if list.len() > 24 {
            let drain = list.len() - 24;
            list.drain(0..drain);
        }
    }
}

pub fn peek_skill_index_deltas(agent_id: &str) -> Vec<String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Vec::new();
    }
    let map = AGENT_SKILL_DELTAS.get_or_init(|| Mutex::new(HashMap::new()));
    map.lock()
        .ok()
        .and_then(|g| g.get(aid).cloned())
        .unwrap_or_default()
}

pub fn drain_skill_index_deltas(agent_id: &str) -> Vec<String> {
    let aid = agent_id.trim();
    if aid.is_empty() {
        return Vec::new();
    }
    let map = AGENT_SKILL_DELTAS.get_or_init(|| Mutex::new(HashMap::new()));
    map.lock()
        .ok()
        .and_then(|mut g| g.remove(aid))
        .unwrap_or_default()
}

pub fn agent_skills_dir(root: &Path, agent_id: &str) -> PathBuf {
    root.join(agent_id).join("skills")
}

pub fn list_agent_skills_at(root: &Path, agent_id: &str) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let dir = agent_skills_dir(root, agent_id);
    let (skills, issues) = read_skills(&dir);
    let archived = list_archived_skills_at(root, agent_id).unwrap_or_default();
    Ok(json!({
        "agentId": agent_id,
        "skills": skills,
        "archivedCount": archived.len(),
        "issues": issues,
    }))
}

fn archive_skill_path(root: &Path, agent_id: &str, skill_id: &str) -> PathBuf {
    agent_skills_dir(root, agent_id)
        .join(".archive")
        .join(format!("{skill_id}.md"))
}

pub fn view_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id_or_ref: &str,
    workspace_roots: &[PathBuf],
    home: &Path,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let needle = skill_id_or_ref.trim();
    if needle.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Skill id or ref is required.",
        ));
    }

    if needle.contains(':') {
        let loaded = read_linked_skill_content_in_roots(needle, workspace_roots, home)?;
        let guard_report = kite_ctx::scan_skill_source(&loaded.id, &loaded.source);
        return Ok(json!({
            "id": loaded.ref_key,
            "slug": loaded.id,
            "scope": loaded.scope,
            "name": loaded.frontmatter.name.unwrap_or_else(|| loaded.id.clone()),
            "description": loaded.frontmatter.description.unwrap_or_default(),
            "contextMode": loaded.frontmatter.context_mode,
            "alwaysInline": loaded.frontmatter.always_inline,
            "content": loaded.source,
            "path": loaded.path,
            "revision": sha256_hex(loaded.source.as_bytes()),
            "guardReport": guard_report,
        }));
    }

    ensure_skill_id(needle)?;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = resolve_skill_file(root, agent_id, needle) else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let Some(source) = read_skill_source(&path)? else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(needle.to_string()).or_default();
    entry.views = entry.views.saturating_add(1);
    let _ = write_skills_meta(root, agent_id, &meta);
    let updated_entry = meta.get(needle).cloned().unwrap_or_default();
    let (mut summary, _) = skill_summary_with_meta(needle, &source, &path, &updated_entry);
    let guard_report = kite_ctx::scan_skill_source(needle, &source);
    if let Some(obj) = summary.as_object_mut() {
        obj.insert("scope".to_string(), json!("agent"));
        obj.insert("content".to_string(), json!(source));
        obj.insert("guardReport".to_string(), json!(guard_report));
    }
    Ok(summary)
}

pub fn create_skill_package_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    source: &str,
    actor: &str,
    reason: Option<&str>,
) -> Result<SkillWriteOutcome, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let guard_report = kite_ctx::scan_skill_source(skill_id, source);
    if guard_report.blocked {
        let first_msg = guard_report
            .findings
            .first()
            .map(|f| f.message.as_str())
            .unwrap_or("Skill blocked by security scan.");
        return Err(AgentMindError::new("agent_data_unsafe", first_msg));
    }

    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    if resolve_skill_file(root, agent_id, skill_id).is_some() {
        return Err(AgentMindError::new(
            "skill_exists",
            "Skill already exists; use action='patch' to refine it.",
        ));
    }
    let clean_source = guard_report.sanitized_source;
    store_skill_file(root, agent_id, skill_id, &clean_source)?;

    let now = now_unix_ms();
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    entry.origin = if actor == "user" {
        "user".to_string()
    } else {
        "agent".to_string()
    };
    entry.state = "active".to_string();
    entry.created_at = Some(now);
    entry.last_patched_at = Some(now);
    let entry_snapshot = entry.clone();
    write_skills_meta(root, agent_id, &meta)?;

    let ledger_entry = kite_ctx::record_skill_change(
        &agent_skills_dir(root, agent_id),
        skill_id,
        "create",
        actor,
        reason,
        None,
        &clean_source,
        now,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    push_skill_index_delta(
        agent_id,
        &format!(
            "Created skill `{skill_id}` ({}) — load via `kite_skill(action=\"view\", id=\"{skill_id}\")`",
            entry_snapshot.origin
        ),
    );
    let _ = sync_agent_instructions(root, agent_id);

    let path = resolve_skill_file(root, agent_id, skill_id)
        .unwrap_or_else(|| skill_path(root, agent_id, skill_id));
    let (summary, _) = skill_summary_with_meta(skill_id, &clean_source, &path, &entry_snapshot);
    Ok(SkillWriteOutcome::Committed {
        skill_id: skill_id.to_string(),
        summary,
        entry: ledger_entry,
        warnings: guard_report.warnings,
    })
}

pub fn install_managed_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    markdown: &str,
    origin: &str,
    template_version: Option<u32>,
    actor: &str,
) -> Result<String, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;

    let guard_report = kite_ctx::scan_skill_source(skill_id, markdown);
    if guard_report.blocked {
        let first_msg = guard_report
            .findings
            .first()
            .map(|f| f.message.as_str())
            .unwrap_or("Skill blocked by security scan.");
        return Err(AgentMindError::new("agent_data_unsafe", first_msg));
    }

    let clean_source = guard_report.sanitized_source;
    if clean_source.len() > SKILL_BYTE_LIMIT {
        return Err(AgentMindError::new(
            "agent_data_too_large",
            "The agent data exceeds Kite's safe limit.",
        ));
    }

    let sha = sha256_hex(clean_source.as_bytes());
    {
        let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
        let before_opt = match resolve_skill_file(root, agent_id, skill_id) {
            Some(existing) => read_skill_source(&existing)?,
            None => None,
        };

        let skills_dir = agent_skills_dir(root, agent_id);
        let skill_subdir = skills_dir.join(skill_id);
        if fs::symlink_metadata(&skill_subdir).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Agent data could not be opened safely.",
            ));
        }
        let dir_skill = skill_subdir.join("SKILL.md");
        if fs::symlink_metadata(&dir_skill).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(AgentMindError::new(
                "agent_data_unsafe",
                "Agent data could not be opened safely.",
            ));
        }
        prepare_file(root, &dir_skill)?;
        let tmp_path = skill_subdir.join("SKILL.md.tmp");
        fs::write(&tmp_path, clean_source.as_bytes()).map_err(|_| {
            let _ = fs::remove_file(&tmp_path);
            AgentMindError::new("agent_data_failed", "Kite could not store this agent data.")
        })?;
        if fs::rename(&tmp_path, &dir_skill).is_err() {
            let write_res = fs::write(&dir_skill, clean_source.as_bytes());
            let _ = fs::remove_file(&tmp_path);
            write_res.map_err(|_| {
                AgentMindError::new("agent_data_failed", "Kite could not store this agent data.")
            })?;
        }

        let flat_path = skill_path(root, agent_id, skill_id);
        if fs::symlink_metadata(&flat_path).is_ok_and(|m| m.file_type().is_file()) {
            let _ = fs::remove_file(&flat_path);
        }

        let now = now_unix_ms();
        let agent_dir = root.join(agent_id);
        let mut meta = read_skills_meta(&agent_dir);
        let entry = meta.entry(skill_id.to_string()).or_default();
        entry.origin = match origin.trim() {
            "template" => "template",
            "starter" => "starter",
            "agent" => "agent",
            _ => "user",
        }
        .to_string();
        entry.state = "active".to_string();
        if entry.created_at.is_none() {
            entry.created_at = Some(now);
        }
        if before_opt.is_some() {
            entry.last_patched_at = Some(now);
        }
        entry.template_version = template_version;
        entry.baseline_sha256 = Some(sha.clone());
        write_skills_meta(root, agent_id, &meta)?;

        let has_ledger = !kite_ctx::list_skill_ledger(&skills_dir, Some(skill_id), 1)
            .unwrap_or_default()
            .is_empty();
        if before_opt.as_deref() != Some(clean_source.as_str()) || !has_ledger {
            let op = if before_opt.is_some() { "upgrade" } else { "create" };
            let _ = kite_ctx::record_skill_change(
                &skills_dir,
                skill_id,
                op,
                actor,
                None,
                before_opt.as_deref(),
                &clean_source,
                now,
            );
        }
    }

    let _ = sync_agent_instructions(root, agent_id);
    Ok(sha)
}

pub fn patch_skill_package_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    new_source: &str,
    actor: &str,
    reason: Option<&str>,
) -> Result<SkillWriteOutcome, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;

    let (before, entry_snapshot, path) = {
        let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
        let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
            return Err(AgentMindError::new(
                "skill_not_found",
                "That skill does not exist.",
            ));
        };
        let Some(before) = read_skill_source(&path)? else {
            return Err(AgentMindError::new(
                "skill_not_found",
                "That skill does not exist.",
            ));
        };
        let meta = read_skills_meta(&root.join(agent_id));
        let entry = meta.get(skill_id).cloned().unwrap_or_default();
        (before, entry, path)
    };

    let guard_report = kite_ctx::scan_skill_patch(skill_id, &before, new_source);
    if guard_report.blocked {
        let first_msg = guard_report
            .findings
            .first()
            .map(|f| f.message.as_str())
            .unwrap_or("Skill patch blocked by security scan.");
        return Err(AgentMindError::new("agent_data_unsafe", first_msg));
    }

    let clean_source = guard_report.sanitized_source;
    let requires_approval =
        actor != "user" && (entry_snapshot.origin == "user" || entry_snapshot.locked);
    if requires_approval {
        let (summary_diff, unified) = kite_ctx::compute_compact_diff(&before, &clean_source);
        let stage_reason = reason
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| "user_skill_or_locked".to_string());
        let pending = crate::agent_mind::pending_writes::stage_pending_write_at(
            root,
            agent_id,
            crate::agent_mind::pending_writes::NewPendingMindWrite {
                target_kind: "skill".to_string(),
                target_id: skill_id.to_string(),
                action: "patch".to_string(),
                summary: format!("Patch skill `{skill_id}` ({summary_diff})"),
                diff_preview: unified,
                proposed_content: clean_source,
                origin: actor.to_string(),
                reason: Some(stage_reason),
            },
        )?;
        return Ok(SkillWriteOutcome::Staged {
            skill_id: skill_id.to_string(),
            pending,
            warnings: guard_report.warnings,
        });
    }

    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    store_skill_file(root, agent_id, skill_id, &clean_source)?;
    let now = now_unix_ms();
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    entry.patches = entry.patches.saturating_add(1);
    entry.last_patched_at = Some(now);
    entry.state = "active".to_string();
    let updated_entry = entry.clone();
    write_skills_meta(root, agent_id, &meta)?;

    let ledger_entry = kite_ctx::record_skill_change(
        &agent_skills_dir(root, agent_id),
        skill_id,
        "patch",
        actor,
        reason,
        Some(&before),
        &clean_source,
        now,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    push_skill_index_delta(
        agent_id,
        &format!(
            "Refined skill `{skill_id}` (patch #{}, {})",
            updated_entry.patches, ledger_entry.diff_summary
        ),
    );
    let _ = sync_agent_instructions(root, agent_id);

    let (summary, _) = skill_summary_with_meta(skill_id, &clean_source, &path, &updated_entry);
    Ok(SkillWriteOutcome::Committed {
        skill_id: skill_id.to_string(),
        summary,
        entry: ledger_entry,
        warnings: guard_report.warnings,
    })
}

pub fn apply_approved_skill_write_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    source: &str,
    reason: Option<&str>,
) -> Result<(), AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let guard_report = kite_ctx::scan_skill_source(skill_id, source);
    if guard_report.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Approved skill content failed security guard check.",
        ));
    }
    let clean_source = guard_report.sanitized_source;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let before = resolve_skill_file(root, agent_id, skill_id)
        .and_then(|p| read_skill_source(&p).ok().flatten());
    store_skill_file(root, agent_id, skill_id, &clean_source)?;

    let now = now_unix_ms();
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    if before.is_some() {
        entry.patches = entry.patches.saturating_add(1);
    } else if entry.created_at.is_none() {
        entry.created_at = Some(now);
    }
    entry.last_patched_at = Some(now);
    entry.state = "active".to_string();
    write_skills_meta(root, agent_id, &meta)?;

    let op = if before.is_some() { "patch" } else { "create" };
    let _ = kite_ctx::record_skill_change(
        &agent_skills_dir(root, agent_id),
        skill_id,
        op,
        "user",
        reason,
        before.as_deref(),
        &clean_source,
        now,
    );
    push_skill_index_delta(agent_id, &format!("Approved user write to skill `{skill_id}`"));
    let _ = sync_agent_instructions(root, agent_id);
    Ok(())
}

pub fn archive_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    actor: &str,
    reason: Option<&str>,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let Some(source) = read_skill_source(&path)? else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    if actor != "user" && (entry.origin == "user" || entry.locked || entry.pinned) {
        return Err(AgentMindError::new(
            "skill_protected",
            "User-owned, locked, or pinned skills cannot be archived autonomously.",
        ));
    }

    let archive_dest = archive_skill_path(root, agent_id, skill_id);
    prepare_file(root, &archive_dest)?;
    fs::write(&archive_dest, source.as_bytes()).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not write archived skill snapshot.")
    })?;
    fs::remove_file(&path).map_err(|_| {
        AgentMindError::new("agent_data_failed", "Could not remove active skill file during archive.")
    })?;
    if path.file_name().and_then(|n| n.to_str()) == Some("SKILL.md") {
        if let Some(dir) = path.parent() {
            let _ = fs::remove_dir(dir);
        }
    }

    let now = now_unix_ms();
    entry.state = "archived".to_string();
    write_skills_meta(root, agent_id, &meta)?;
    let ledger_entry = kite_ctx::record_skill_change(
        &agent_skills_dir(root, agent_id),
        skill_id,
        "archive",
        actor,
        reason,
        Some(&source),
        "",
        now,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    push_skill_index_delta(agent_id, &format!("Archived skill `{skill_id}` to .archive/"));
    let _ = sync_agent_instructions(root, agent_id);
    Ok(json!({
        "archived": true,
        "skillId": skill_id,
        "entry": ledger_entry,
    }))
}

pub fn restore_archived_skill_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    actor: &str,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let archive_src = archive_skill_path(root, agent_id, skill_id);
    let Some(source) = read_skill_source(&archive_src)? else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "No archived skill found with that id.",
        ));
    };
    store_skill_file(root, agent_id, skill_id, &source)?;
    let _ = fs::remove_file(&archive_src);

    let now = now_unix_ms();
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    entry.state = "active".to_string();
    write_skills_meta(root, agent_id, &meta)?;
    let ledger_entry = kite_ctx::record_skill_change(
        &agent_skills_dir(root, agent_id),
        skill_id,
        "restore",
        actor,
        Some("restored from archive"),
        None,
        &source,
        now,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    push_skill_index_delta(agent_id, &format!("Restored skill `{skill_id}` from archive"));
    let _ = sync_agent_instructions(root, agent_id);
    Ok(json!({
        "restored": true,
        "skillId": skill_id,
        "entry": ledger_entry,
        "mind": load_agent_mind_at(root, agent_id)?,
    }))
}

pub fn list_archived_skills_at(root: &Path, agent_id: &str) -> Result<Vec<Value>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let archive_dir = agent_skills_dir(root, agent_id).join(".archive");
    if !archive_dir.is_dir() {
        return Ok(Vec::new());
    }
    let meta = read_skills_meta(&root.join(agent_id));
    let mut out = Vec::new();
    let entries = fs::read_dir(&archive_dir)
        .map_err(|_| AgentMindError::new("agent_data_unreadable", "Could not list archived skills."))?;
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if !fname.ends_with(".md") {
            continue;
        }
        let skill_id = &fname[..fname.len() - 3];
        if !skill_id_ok(skill_id) {
            continue;
        }
        if let Ok(Some(source)) = read_skill_source(&path) {
            let meta_entry = meta.get(skill_id).cloned().unwrap_or_default();
            let (mut summary, _) = skill_summary_with_meta(skill_id, &source, &path, &meta_entry);
            if let Some(obj) = summary.as_object_mut() {
                obj.insert("state".to_string(), json!("archived"));
            }
            out.push(summary);
        }
    }
    out.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    Ok(out)
}

pub fn set_skill_flags_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    locked: Option<bool>,
    pinned: Option<bool>,
    always_inline: Option<bool>,
    state: Option<&str>,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let Some(source) = read_skill_source(&path)? else {
        return Err(AgentMindError::new(
            "skill_not_found",
            "That skill does not exist.",
        ));
    };
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    if let Some(val) = locked {
        entry.locked = val;
    }
    if let Some(val) = pinned {
        entry.pinned = val;
    }
    if let Some(val) = always_inline {
        entry.always_inline = val;
    }
    if let Some(st) = state.map(str::trim).filter(|s| !s.is_empty()) {
        if !matches!(st, "active" | "stale" | "archived") {
            return Err(AgentMindError::new(
                "agent_data_failed",
                "Invalid skill state; expected active, stale, or archived.",
            ));
        }
        entry.state = st.to_string();
    }
    let updated = entry.clone();
    write_skills_meta(root, agent_id, &meta)?;
    let _ = sync_agent_instructions(root, agent_id);
    let (summary, _) = skill_summary_with_meta(skill_id, &source, &path, &updated);
    Ok(summary)
}

pub fn rollback_skill_ledger_entry_at(
    root: &Path,
    agent_id: &str,
    entry_id: &str,
    mode: kite_ctx::RollbackMode,
    actor: &str,
) -> Result<Value, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let skills_dir = agent_skills_dir(root, agent_id);
    let (entry, restored) = kite_ctx::resolve_rollback_content(&skills_dir, entry_id, mode)
        .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    let current = resolve_skill_file(root, agent_id, &entry.skill_id)
        .and_then(|p| read_skill_source(&p).ok().flatten());
    if restored.trim().is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Cannot restore empty skill snapshot.",
        ));
    }
    let guard_report = kite_ctx::scan_skill_source(&entry.skill_id, &restored);
    if guard_report.blocked {
        return Err(AgentMindError::new(
            "agent_data_unsafe",
            "Rollback target failed security scan.",
        ));
    }
    store_skill_file(root, agent_id, &entry.skill_id, &restored)?;

    let now = now_unix_ms();
    let agent_dir = root.join(agent_id);
    let mut meta = read_skills_meta(&agent_dir);
    let meta_entry = meta.entry(entry.skill_id.clone()).or_default();
    meta_entry.state = "active".to_string();
    meta_entry.last_patched_at = Some(now);
    let updated_meta = meta_entry.clone();
    write_skills_meta(root, agent_id, &meta)?;

    let rollback_entry = kite_ctx::record_skill_change(
        &skills_dir,
        &entry.skill_id,
        "rollback",
        actor,
        Some(&format!("rollback via entry {}", entry.entry_id)),
        current.as_deref(),
        &restored,
        now,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    push_skill_index_delta(
        agent_id,
        &format!("Rolled back skill `{}` ({})", entry.skill_id, rollback_entry.entry_id),
    );
    let _ = sync_agent_instructions(root, agent_id);

    let path = resolve_skill_file(root, agent_id, &entry.skill_id)
        .unwrap_or_else(|| skill_path(root, agent_id, &entry.skill_id));
    let (summary, _) = skill_summary_with_meta(&entry.skill_id, &restored, &path, &updated_meta);
    Ok(json!({
        "rolledBack": true,
        "skillId": entry.skill_id,
        "entry": rollback_entry,
        "skill": summary,
    }))
}

pub fn record_skill_friction_at(root: &Path, agent_id: &str, skill_id: &str) {
    if ensure_agent_id(agent_id).is_err() || ensure_skill_id(skill_id).is_err() {
        return;
    }
    let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
    let agent_dir = root.join(agent_id);
    if !agent_dir.exists() {
        return;
    }
    let mut meta = read_skills_meta(&agent_dir);
    let entry = meta.entry(skill_id.to_string()).or_default();
    entry.friction_count = entry.friction_count.saturating_add(1);
    entry.failure_count = entry.failure_count.saturating_add(1);
    entry.contradict_count = entry.contradict_count.saturating_add(1);
    entry.last_outcome = Some("friction".to_string());
    let _ = write_skills_meta(root, agent_id, &meta);
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SkillHealthEntry {
    pub skill_id: String,
    pub origin: String,
    pub state: String,
    pub uses: u64,
    pub success_count: u64,
    pub failure_count: u64,
    pub friction_count: u64,
    pub hit_rate: Option<f64>,
    pub stale_or_unused: bool,
    pub needs_patch: bool,
}

/// Evaluates per-skill usage, hit-rate, stale/unused status, and friction patch need (Agents v5 S6).
pub fn compute_skill_health_report_at(
    root: &Path,
    agent_id: &str,
    now_ms: i64,
) -> Result<Vec<SkillHealthEntry>, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let skills_dir = agent_skills_dir(root, agent_id);
    if !skills_dir.is_dir() {
        return Ok(Vec::new());
    }
    let (summaries, _) = read_skills(&skills_dir);
    let meta = read_skills_meta(&root.join(agent_id));
    let mut out = Vec::new();
    for item in summaries {
        let Some(id) = item.get("id").and_then(Value::as_str).map(str::to_string) else {
            continue;
        };
        let entry = meta.get(&id).cloned().unwrap_or_default();
        let hit_rate = compute_skill_hit_rate(
            entry.success_count,
            entry.failure_count,
            entry.uses,
            entry.friction_count,
        );
        let stale_or_unused = is_skill_flagged_stale_or_unused(&entry, now_ms);
        let needs_patch = entry.friction_count >= 2
            || (entry.failure_count >= 2 && hit_rate.is_some_and(|hr| hr < 0.6));
        out.push(SkillHealthEntry {
            skill_id: id,
            origin: entry.origin,
            state: entry.state,
            uses: entry.uses,
            success_count: entry.success_count,
            failure_count: entry.failure_count,
            friction_count: entry.friction_count,
            hit_rate,
            stale_or_unused,
            needs_patch,
        });
    }
    Ok(out)
}

/// Drafts a targeted skill patch proposal from an observed failure or repeated tool friction
/// pattern (Agents v5 S6). Always stages a `PendingMindWrite` (`target_kind: "skill"`) so
/// user-owned skills and automated failure patches require explicit builder review before applying.
pub fn draft_skill_patch_from_failure_at(
    root: &Path,
    agent_id: &str,
    skill_id: &str,
    failure_summary: &str,
    corrective_step: Option<&str>,
) -> Result<crate::agent_mind::pending_writes::PendingMindWrite, AgentMindError> {
    ensure_agent_id(agent_id)?;
    ensure_skill_id(skill_id)?;
    let clean_failure: String = failure_summary
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(260)
        .collect();
    if clean_failure.is_empty() {
        return Err(AgentMindError::new(
            "agent_data_failed",
            "Failure summary is required to draft a skill patch.",
        ));
    }

    let (before, entry_origin) = {
        let _guard = skills_lock().lock().unwrap_or_else(|e| e.into_inner());
        let Some(path) = resolve_skill_file(root, agent_id, skill_id) else {
            return Err(AgentMindError::new(
                "skill_not_found",
                "That skill does not exist.",
            ));
        };
        let Some(before) = read_skill_source(&path)? else {
            return Err(AgentMindError::new(
                "skill_not_found",
                "That skill does not exist.",
            ));
        };
        let meta = read_skills_meta(&root.join(agent_id));
        let origin = meta
            .get(skill_id)
            .map(|m| m.origin.clone())
            .unwrap_or_else(|| "user".to_string());
        (before, origin)
    };

    let clean_fix = corrective_step
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(240).collect::<String>())
        .unwrap_or_else(|| "Verify preconditions and fallback arguments before retrying.".to_string());

    let bullet = format!("- Avoid failure pattern ({clean_failure}): {clean_fix}");
    let proposed = if before.contains(&clean_failure) {
        before.clone()
    } else if before.contains("## Known Pitfalls & Guardrails") {
        format!("{}\n{bullet}\n", before.trim_end())
    } else {
        format!(
            "{}\n\n## Known Pitfalls & Guardrails\n\n{bullet}\n",
            before.trim_end()
        )
    };

    let guard_report = kite_ctx::scan_skill_patch(skill_id, &before, &proposed);
    if guard_report.blocked {
        let first_msg = guard_report
            .findings
            .first()
            .map(|f| f.message.as_str())
            .unwrap_or("Drafted skill patch blocked by security scan.");
        return Err(AgentMindError::new("agent_data_unsafe", first_msg));
    }

    let clean_source = guard_report.sanitized_source;
    let (summary_diff, unified) = kite_ctx::compute_compact_diff(&before, &clean_source);
    let reason = if entry_origin == "user" {
        format!("Failure-to-skill patch draft for user-owned skill (requires explicit review): {clean_failure}")
    } else {
        format!("Failure-to-skill patch draft from tool friction: {clean_failure}")
    };

    crate::agent_mind::pending_writes::stage_pending_write_at(
        root,
        agent_id,
        crate::agent_mind::pending_writes::NewPendingMindWrite {
            target_kind: "skill".to_string(),
            target_id: skill_id.to_string(),
            action: "patch".to_string(),
            summary: format!("Draft skill patch for `{skill_id}` ({summary_diff})"),
            diff_preview: unified,
            proposed_content: clean_source,
            origin: "learning_loop_v2".to_string(),
            reason: Some(reason),
        },
    )
}

pub fn run_agent_skill_curator_at(
    root: &Path,
    agent_id: &str,
    dry_run: bool,
    force: bool,
) -> Result<kite_ctx::CuratorReport, AgentMindError> {
    ensure_agent_id(agent_id)?;
    let skills_dir = agent_skills_dir(root, agent_id);
    let agent_dir = root.join(agent_id);
    if !skills_dir.is_dir() {
        return kite_ctx::evaluate_skill_curator(
            &skills_dir,
            &[],
            &kite_ctx::CuratorPolicy::default(),
            now_unix_ms(),
            dry_run,
            force,
        )
        .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()));
    }

    let mut referenced_ids: HashSet<String> = HashSet::new();
    if crate::persist::stores_initialized() {
        if let Some(arr) = crate::routines::list_routines_sync(Some(json!({ "agentId": agent_id }))).as_array() {
            for r in arr {
                if let Some(refs) = r.get("linkedSkillRefs").and_then(Value::as_array) {
                    for raw in refs {
                        if let Some(s) = raw.as_str() {
                            referenced_ids.insert(s.trim().to_string());
                        }
                    }
                }
            }
        }
    }

    let (summaries, _) = read_skills(&skills_dir);
    let meta = read_skills_meta(&agent_dir);
    let policy = kite_ctx::CuratorPolicy::default();
    let candidates: Vec<kite_ctx::CuratorSkillCandidate> = summaries
        .iter()
        .filter_map(|item| {
            let id = item.get("id").and_then(Value::as_str)?.trim().to_string();
            let entry = meta.get(&id).cloned().unwrap_or_default();
            let evidence_score = if entry.confirm_count == 0 && entry.contradict_count == 0 {
                None
            } else {
                Some(
                    (entry.confirm_count as f64)
                        - policy.contradiction_weight * (entry.contradict_count as f64),
                )
            };
            Some(kite_ctx::CuratorSkillCandidate {
                routine_referenced: referenced_ids.contains(&id),
                skill_id: id,
                state: entry.state,
                pinned: entry.pinned,
                locked: entry.locked,
                uses: entry.uses,
                last_used_ms: entry.last_used,
                created_at_ms: entry.created_at,
                last_patched_at_ms: entry.last_patched_at,
                friction_count: entry.friction_count,
                fire_num: entry.fire_num,
                fire_den: entry.fire_den,
                confirm_count: entry.confirm_count,
                contradict_count: entry.contradict_count,
                evidence_score,
            })
        })
        .collect();

    let report = kite_ctx::evaluate_skill_curator(
        &skills_dir,
        &candidates,
        &policy,
        now_unix_ms(),
        dry_run,
        force,
    )
    .map_err(|e| AgentMindError::new("agent_data_failed", &e.to_string()))?;

    if !dry_run && !report.grace_skipped {
        for tr in &report.transitions {
            match tr.to_state.as_str() {
                "stale" => {
                    let _ = set_skill_flags_at(
                        root,
                        agent_id,
                        &tr.skill_id,
                        None,
                        None,
                        None,
                        Some("stale"),
                    );
                }
                "archived" => {
                    let _ = archive_skill_at(
                        root,
                        agent_id,
                        &tr.skill_id,
                        "curator",
                        Some(&tr.reason),
                    );
                }
                _ => {}
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod managed_skill_tests {
    use super::*;
    use uuid::Uuid;

    #[test]
    fn install_managed_skill_at_tracks_provenance_upgrades_flat_and_allows_agent_patch() {
        let root = std::env::temp_dir().join(format!("kite-managed-skill-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        let skills_dir = agent_skills_dir(&root, &aid);
        fs::create_dir_all(&skills_dir).unwrap();

        // Seed legacy flat skill to verify upgrade migration to SKILL.md
        let legacy_src = "---\nname: Managed One\ndescription: Old flat skill.\n---\nOld steps.\n";
        fs::write(skills_dir.join("managed-one.md"), legacy_src).unwrap();

        let v2_src = "---\nname: Managed One\ndescription: Concise managed skill.\n---\nStep 1.\n";
        let sha = install_managed_skill_at(
            &root,
            &aid,
            "managed-one",
            v2_src,
            "template",
            Some(2),
            "template_install",
        )
        .unwrap();
        assert_eq!(sha, sha256_hex(v2_src.as_bytes()));
        assert!(skills_dir.join("managed-one").join("SKILL.md").is_file());
        assert!(!skills_dir.join("managed-one.md").exists());

        let meta = read_skills_meta(&root.join(&aid));
        let entry = meta.get("managed-one").unwrap();
        assert_eq!(entry.origin, "template");
        assert_eq!(entry.state, "active");
        assert!(entry.created_at.is_some());
        assert_eq!(entry.template_version, Some(2));
        assert_eq!(entry.baseline_sha256.as_deref(), Some(sha.as_str()));

        let ledger = kite_ctx::list_skill_ledger(&skills_dir, Some("managed-one"), 10).unwrap();
        assert_eq!(ledger.len(), 1);
        assert_eq!(ledger[0].op, "upgrade");

        // Agent can patch unlocked template skill directly
        let patched_src = "---\nname: Managed One\ndescription: Concise managed skill.\n---\nStep 1.\nStep 2.\n";
        match patch_skill_package_at(&root, &aid, "managed-one", patched_src, "agent", Some("refine")).unwrap() {
            SkillWriteOutcome::Committed { .. } => {}
            other => panic!("Expected Committed for unlocked template skill, got {other:?}"),
        }

        // Starter skill is also agent-editable unless locked
        let starter_src = "---\nname: Starter Skill\ndescription: Starter concise desc.\n---\nStarter steps.\n";
        install_managed_skill_at(&root, &aid, "starter-one", starter_src, "starter", Some(2), "starter_install").unwrap();
        let starter_v2 = "---\nname: Starter Skill\ndescription: Starter concise desc.\n---\nStarter steps v2.\n";
        match patch_skill_package_at(&root, &aid, "starter-one", starter_v2, "agent", None).unwrap() {
            SkillWriteOutcome::Committed { .. } => {}
            other => panic!("Expected Committed for unlocked starter skill, got {other:?}"),
        }

        // Locking prevents direct agent patch and stages instead
        set_skill_flags_at(&root, &aid, "starter-one", Some(true), None, None, None).unwrap();
        let starter_v3 = "---\nname: Starter Skill\ndescription: Starter concise desc.\n---\nStarter steps v3.\n";
        match patch_skill_package_at(&root, &aid, "starter-one", starter_v3, "agent", None).unwrap() {
            SkillWriteOutcome::Staged { .. } => {}
            other => panic!("Expected Staged for locked starter skill, got {other:?}"),
        }

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn skill_meta_evidence_counters_deserialize_backwards_compatibly_and_drive_curator_decay() {
        let legacy_json = r#"{"enabled":true,"uses":2,"state":"active"}"#;
        let parsed: SkillMeta = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(parsed.fire_num, 0);
        assert_eq!(parsed.fire_den, 0);
        assert_eq!(parsed.confirm_count, 0);
        assert_eq!(parsed.contradict_count, 0);

        let root = std::env::temp_dir().join(format!("kite-curator-ev-{}", Uuid::new_v4()));
        let aid = Uuid::new_v4().to_string();
        let skills_dir = agent_skills_dir(&root, &aid);
        fs::create_dir_all(&skills_dir).unwrap();
        let skill_src = "---\nname: Decay Skill\ndescription: Skill with negative evidence.\n---\nSteps.\n";
        install_managed_skill_at(&root, &aid, "decay-skill", skill_src, "agent", Some(1), "test")
            .unwrap();

        let mut meta = read_skills_meta(&root.join(&aid));
        let entry = meta.get_mut("decay-skill").unwrap();
        entry.fire_num = 1;
        entry.fire_den = 5;
        entry.confirm_count = 1;
        entry.contradict_count = 2;
        write_skills_meta(&root, &aid, &meta).unwrap();

        let report = run_agent_skill_curator_at(&root, &aid, false, true).unwrap();
        assert_eq!(report.transitions.len(), 1);
        assert_eq!(report.transitions[0].skill_id, "decay-skill");
        assert_eq!(report.transitions[0].from_state, "active");
        assert_eq!(report.transitions[0].to_state, "stale");

        let _ = fs::remove_dir_all(&root);
    }
}

