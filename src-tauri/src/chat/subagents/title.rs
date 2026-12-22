//! Deterministic local mission-title derivation and functional role display labels
//! for spawned subagents and swarm workers.
//!
//! Keeps execution role slugs (`hunter`, `sentinel`, `tracker`, `frontend`, etc.)
//! intact for permissions, model routing, and Pack archetypes while giving every
//! subagent a clear, task-oriented primary title with zero LLM/network latency.

use std::collections::HashMap;

const MAX_DERIVED_TITLE_CHARS: usize = 48;
const MAX_EXPLICIT_TITLE_CHARS: usize = 72;

const TASK_LEAD_PREFIXES: &[&str] = &[
    "objective:",
    "mission:",
    "goal:",
    "task:",
    "slice:",
    "brief:",
    "target:",
    "focus:",
    "please ",
    "por favor ",
    "could you please ",
    "would you please ",
    "can you please ",
    "could you ",
    "would you ",
    "can you ",
    "i need you to ",
    "i want you to ",
    "necesito que ",
    "quiero que ",
    "ayudame a ",
    "ayúdame a ",
    "vamos a ",
    "let's ",
];

/// Returns the user-facing functional label for a built-in role profile slug.
pub fn functional_role_display_name(role: &str) -> Option<&'static str> {
    match role.trim().to_ascii_lowercase().as_str() {
        "tracker" | "explorer" | "explore" | "mapper" => Some("Explorer"),
        "researcher" | "research" => Some("Researcher"),
        "architect" | "designer" | "planner" => Some("Architect"),
        "analyst" | "forensics" | "triage" => Some("Analyst"),
        "hunter" | "builder" | "implementer" | "coder" => Some("Implementer"),
        "frontend" | "ui" | "react" => Some("Frontend"),
        "backend" | "rust" | "api" | "server" => Some("Backend"),
        "debugger" | "fixer" | "bugfix" => Some("Debugger"),
        "refactorer" | "refactor" | "cleanup" => Some("Refactorer"),
        "tester" | "qa-tests" | "test-writer" => Some("Tester"),
        "docs" | "writer" | "documentation" => Some("Docs"),
        "sentinel" | "verifier" | "audit" | "auditor" | "qa" | "reviewer" | "review" => {
            Some("Reviewer")
        }
        "security" | "sec" | "appsec" => Some("Security"),
        "perf" | "performance" | "optimizer" => Some("Performance"),
        "scout" | "browser-qa" | "ui-qa" => Some("UI QA"),
        "browser" => Some("Browser QA"),
        "android" => Some("Android QA"),
        "watcher" | "monitor" | "narrator" | "observer" => Some("Monitor"),
        _ => None,
    }
}

/// Returns `true` when `raw` is a generic fallback or a built-in role profile slug
/// rather than a task-specific human mission title.
pub fn is_generic_or_profile_role(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "subagent"
            | "worker"
            | "agent"
            | "general"
            | "default"
            | "auto"
            | "readonly"
            | "read-only"
            | "read_only"
            | "antigravity"
            | "agy"
            | "claude"
            | "claude-code"
            | "codex"
            | "cursor"
            | "gemini"
            | "grok"
            | "opencode"
            | "open-code"
    ) {
        return true;
    }
    if lower.starts_with("subagent (") || lower.ends_with(" subagent") {
        return true;
    }
    functional_role_display_name(&lower).is_some()
        || crate::dispatch::role::find_builtin_role(&lower).is_some()
}

pub fn sanitize_explicit_title(raw: &str) -> Option<String> {
    let collapsed: String = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed = collapsed
        .trim_matches(|c: char| matches!(c, '"' | '\'' | '`' | ' ' | '\t'))
        .trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(truncate_word_boundary(trimmed, MAX_EXPLICIT_TITLE_CHARS))
}

fn is_role_boilerplate_line(line: &str) -> bool {
    let lower = line.to_ascii_lowercase();
    lower.starts_with("[subagent role:")
        || lower.starts_with("you are a ")
        || lower.starts_with("you are kite's ")
        || lower.starts_with("command:")
        || lower.starts_with("description:")
}

fn strip_markdown_decorations(raw: &str) -> String {
    let mut s = raw.trim().to_string();
    loop {
        let before = s.clone();
        s = s
            .trim_start_matches(|c: char| matches!(c, '#' | '-' | '*' | '>' | '•' | ' '))
            .to_string();
        // Strip leading numbered list marker like "1. " or "2) "
        if let Some(pos) = s.find(|c: char| !c.is_ascii_digit()) {
            if pos > 0 && pos <= 3 {
                let rest = &s[pos..];
                if let Some(after) = rest.strip_prefix(". ").or_else(|| rest.strip_prefix(") ")) {
                    s = after.trim_start().to_string();
                }
            }
        }
        if s == before {
            break;
        }
    }
    s = s.replace("**", "").replace("__", "").replace('`', "");
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn strip_lead_prefixes(raw: &str) -> String {
    let mut current = raw.trim().to_string();
    for _ in 0..3 {
        let lower = current.to_ascii_lowercase();
        let mut stripped = false;
        for prefix in TASK_LEAD_PREFIXES {
            if lower.starts_with(prefix) && current.len() > prefix.len() {
                current = current[prefix.len()..].trim_start().to_string();
                stripped = true;
                break;
            }
        }
        if !stripped {
            break;
        }
    }
    current
}

fn first_clause(raw: &str) -> &str {
    let bytes = raw.as_bytes();
    for (idx, ch) in raw.char_indices() {
        if idx < 8 {
            continue;
        }
        let next_is_space = raw[idx + ch.len_utf8()..]
            .chars()
            .next()
            .is_some_and(|c| c.is_whitespace());
        if matches!(ch, '.' | '?' | '!' | ';') && next_is_space {
            return &raw[..idx];
        }
        if matches!(ch, '—' | '–' | '|') && idx > 10 {
            return raw[..idx].trim_end();
        }
        if ch == ':' && idx >= 12 && idx + 1 < bytes.len() && next_is_space {
            let prefix = &raw[..idx];
            if prefix.split_whitespace().count() >= 2 && prefix.split_whitespace().count() <= 6 {
                return prefix;
            }
        }
    }
    raw
}

fn capitalize_first(raw: &str) -> String {
    let mut chars = raw.chars();
    match chars.next() {
        Some(first) => {
            let mut out = first.to_uppercase().to_string();
            out.push_str(chars.as_str());
            out
        }
        None => String::new(),
    }
}

fn truncate_word_boundary(raw: &str, max_chars: usize) -> String {
    let trimmed = raw.trim().trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '-'));
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let budget = max_chars.saturating_sub(1);
    let mut last_space_byte = None;
    let mut cut_byte = trimmed.len();
    for (count, (byte_idx, ch)) in trimmed.char_indices().enumerate() {
        if count >= budget {
            cut_byte = byte_idx;
            break;
        }
        if ch.is_whitespace() && count >= 12 {
            last_space_byte = Some(byte_idx);
        }
    }
    let slice = &trimmed[..last_space_byte.unwrap_or(cut_byte)];
    let clean = slice
        .trim_end()
        .trim_end_matches(|c: char| matches!(c, '.' | ',' | ';' | ':' | '-' | '(' | '['));
    format!("{clean}…")
}

/// Deterministically derives a concise 2–6 word mission title from a raw task prompt.
pub fn derive_mission_title_from_task(task: &str) -> Option<String> {
    let mut in_fence = false;
    let mut candidate_line: Option<String> = None;

    for raw_line in task.lines() {
        let trimmed = raw_line.trim();
        if trimmed.starts_with("```") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence || trimmed.is_empty() || trimmed == "---" || trimmed == "***" {
            continue;
        }
        if is_role_boilerplate_line(trimmed) {
            continue;
        }
        let cleaned = strip_lead_prefixes(&strip_markdown_decorations(trimmed));
        if cleaned.chars().filter(|c| c.is_alphanumeric()).count() >= 3 {
            candidate_line = Some(cleaned);
            break;
        }
    }

    let line = candidate_line?;
    let clause = first_clause(&line).trim();
    if clause.chars().filter(|c| c.is_alphanumeric()).count() < 3 {
        return None;
    }
    let title = truncate_word_boundary(clause, MAX_DERIVED_TITLE_CHARS);
    let titled = capitalize_first(&title);
    (!titled.is_empty()).then_some(titled)
}

/// Resolves the canonical human-facing mission title for a spawned subagent.
pub fn resolve_subagent_mission_title(
    explicit_title: Option<&str>,
    role: Option<&str>,
    task: &str,
    provider: &str,
) -> String {
    if let Some(clean) = explicit_title.and_then(sanitize_explicit_title) {
        return clean;
    }
    if let Some(raw_role) = role.map(str::trim).filter(|s| !s.is_empty()) {
        if !is_generic_or_profile_role(raw_role) {
            return truncate_word_boundary(raw_role, MAX_EXPLICIT_TITLE_CHARS);
        }
    }
    if let Some(derived) = derive_mission_title_from_task(task) {
        return derived;
    }
    if let Some(raw_role) = role.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(label) = functional_role_display_name(raw_role) {
            return label.to_string();
        }
        return raw_role.to_string();
    }
    format!("Subagent ({provider})")
}

/// Appends `#1`, `#2`, ... only to titles that collide within a parallel batch.
pub fn disambiguate_batch_titles(titles: Vec<String>) -> Vec<String> {
    let mut totals: HashMap<String, usize> = HashMap::new();
    for t in &titles {
        *totals.entry(t.to_ascii_lowercase()).or_insert(0) += 1;
    }
    let mut seen: HashMap<String, usize> = HashMap::new();
    titles
        .into_iter()
        .map(|t| {
            let key = t.to_ascii_lowercase();
            if totals.get(&key).copied().unwrap_or(0) > 1 {
                let idx = seen.entry(key).or_insert(0);
                *idx += 1;
                format!("{t} #{idx}")
            } else {
                t
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_pack_codenames_to_functional_display_labels() {
        assert_eq!(functional_role_display_name("tracker"), Some("Explorer"));
        assert_eq!(functional_role_display_name("hunter"), Some("Implementer"));
        assert_eq!(functional_role_display_name("sentinel"), Some("Reviewer"));
        assert_eq!(functional_role_display_name("scout"), Some("UI QA"));
        assert_eq!(functional_role_display_name("watcher"), Some("Monitor"));
        assert_eq!(functional_role_display_name("frontend"), Some("Frontend"));
        assert_eq!(functional_role_display_name("perf"), Some("Performance"));
        assert_eq!(functional_role_display_name("custom-widget"), None);
    }

    #[test]
    fn derives_crisp_mission_title_from_task_and_ignores_role_boilerplate() {
        let task = "You are a Hunter implementation specialist. Edit only owned files.\n\n## Task: Fix draft tab spinner when switching between two drafts. Verify with Vitest.";
        assert_eq!(
            resolve_subagent_mission_title(None, Some("hunter"), task, "antigravity"),
            "Fix draft tab spinner when switching between…"
        );
    }

    #[test]
    fn preserves_explicit_title_or_descriptive_non_slug_role() {
        assert_eq!(
            resolve_subagent_mission_title(
                Some("  Audit IPC schemas  "),
                Some("sentinel"),
                "Check all IPC commands",
                "antigravity"
            ),
            "Audit IPC schemas"
        );
        assert_eq!(
            resolve_subagent_mission_title(
                None,
                Some("Database Migration Auditor"),
                "Inspect migrations",
                "antigravity"
            ),
            "Database Migration Auditor"
        );
    }

    #[test]
    fn disambiguates_only_colliding_batch_titles() {
        let out = disambiguate_batch_titles(vec![
            "Audit IPC schemas".to_string(),
            "Run smoke tests".to_string(),
            "Run smoke tests".to_string(),
        ]);
        assert_eq!(
            out,
            vec![
                "Audit IPC schemas".to_string(),
                "Run smoke tests #1".to_string(),
                "Run smoke tests #2".to_string(),
            ]
        );
    }
}
