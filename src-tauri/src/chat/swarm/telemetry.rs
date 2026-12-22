use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::chat::subagents::SwarmState;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmWorkerTelemetryEvent {
    pub event: String, // "spawn" | "settle"
    pub ts_unix_ms: i64,
    pub swarm_id: String,
    #[serde(default)]
    pub swarm_title: String,
    pub worker_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub requested_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved_role: Option<String>,
    #[serde(default = "default_role_source")]
    pub role_source: String, // "builtin" | "custom_file" | "agent_profile" | "unmatched" | "none"
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pack_archetype: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub system_role: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub effort: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub daemon_tier: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_mode: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub brief_keywords: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub brief_excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub duration_ms: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<String>,
}

fn default_role_source() -> String {
    "none".to_string()
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoleUsageSummary {
    pub role: String,
    pub role_source: String,
    pub spawns: usize,
    pub settled: usize,
    pub failures: usize,
    pub quota_failures: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub avg_duration_ms: Option<i64>,
    pub slim_count: usize,
    pub full_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RolePromotionCandidate {
    pub suggested_slug: String,
    pub occurrences: usize,
    #[serde(default)]
    pub sample_worker_names: Vec<String>,
    #[serde(default)]
    pub sample_requested_roles: Vec<String>,
    #[serde(default)]
    pub top_keywords: Vec<String>,
    pub inferred_pack_archetype: String,
    pub inferred_read_only: bool,
    pub inferred_daemon_tier: String,
    pub inferred_effort: String,
    pub rationale: String,
    pub suggested_role_markdown: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SwarmRoleAnalytics {
    pub total_spawns: usize,
    pub matched_spawns: usize,
    pub unmatched_or_roleless_spawns: usize,
    pub role_coverage_pct: f64,
    pub min_count_threshold: usize,
    #[serde(default)]
    pub role_usage: Vec<RoleUsageSummary>,
    #[serde(default)]
    pub promotion_candidates: Vec<RolePromotionCandidate>,
    pub sources_scanned: usize,
}

fn is_stopword(token: &str) -> bool {
    matches!(
        token,
        "the"
            | "and"
            | "for"
            | "with"
            | "from"
            | "into"
            | "this"
            | "that"
            | "your"
            | "you"
            | "are"
            | "was"
            | "were"
            | "have"
            | "has"
            | "had"
            | "will"
            | "can"
            | "could"
            | "would"
            | "should"
            | "must"
            | "need"
            | "needs"
            | "use"
            | "used"
            | "using"
            | "only"
            | "all"
            | "not"
            | "but"
            | "when"
            | "where"
            | "what"
            | "which"
            | "who"
            | "how"
            | "why"
            | "then"
            | "than"
            | "also"
            | "just"
            | "each"
            | "both"
            | "more"
            | "most"
            | "some"
            | "such"
            | "there"
            | "their"
            | "them"
            | "they"
            | "here"
            | "does"
            | "did"
            | "doing"
            | "been"
            | "being"
            | "make"
            | "made"
            | "work"
            | "worker"
            | "workers"
            | "swarm"
            | "coordinator"
            | "done"
            | "post"
            | "report"
            | "check"
            | "checks"
            | "run"
            | "running"
            | "read"
            | "write"
            | "edit"
            | "update"
            | "ensure"
            | "after"
            | "before"
            | "about"
            | "file"
            | "files"
            | "code"
            | "task"
            | "tasks"
            | "keep"
            | "output"
            | "concise"
            | "return"
            | "summary"
            | "please"
            | "src"
            | "lib"
            | "mod"
            | "para"
            | "con"
            | "por"
            | "que"
            | "como"
            | "del"
            | "las"
            | "los"
            | "una"
            | "uno"
            | "unos"
            | "unas"
            | "esto"
            | "esta"
            | "este"
            | "pero"
            | "solo"
    )
}

/// Extracts deterministic, stopword-filtered lowercase technical tokens (`3..=28` chars)
/// ordered by descending frequency then earliest position.
pub fn extract_brief_keywords(brief: &str, max_keywords: usize) -> Vec<String> {
    if max_keywords == 0 || brief.trim().is_empty() {
        return Vec::new();
    }
    let mut stats: HashMap<String, (usize, usize)> = HashMap::new();
    let mut position = 0usize;

    for raw in brief.split(|c: char| !c.is_ascii_alphanumeric() && c != '-' && c != '_') {
        let token = raw.trim_matches(|c| c == '-' || c == '_').to_ascii_lowercase();
        if token.len() < 3 || token.len() > 28 {
            continue;
        }
        if token.chars().all(|c| c.is_ascii_digit() || c == '-' || c == '_') {
            continue;
        }
        if is_stopword(&token) {
            continue;
        }
        let pos = position;
        position += 1;
        stats
            .entry(token)
            .and_modify(|(count, _)| *count += 1)
            .or_insert((1, pos));
    }

    let mut ranked: Vec<(String, usize, usize)> = stats
        .into_iter()
        .map(|(tok, (count, first_pos))| (tok, count, first_pos))
        .collect();
    ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.2.cmp(&b.2)).then_with(|| a.0.cmp(&b.0)));
    ranked.into_iter().take(max_keywords).map(|(tok, _, _)| tok).collect()
}

pub fn global_telemetry_path() -> PathBuf {
    crate::persist::roaming_app_dir().join("swarm_role_telemetry.jsonl")
}

pub fn workspace_telemetry_path(workspace_dir: &Path) -> PathBuf {
    workspace_dir
        .join(".kite")
        .join("chat")
        .join("swarms")
        .join("role-telemetry.jsonl")
}

/// Best-effort append-only JSONL writer. Never panics or propagates I/O errors to callers.
pub fn append_telemetry_event_to_path(path: &Path, event: &SwarmWorkerTelemetryEvent) {
    if let Some(parent) = path.parent() {
        if let Err(err) = fs::create_dir_all(parent) {
            eprintln!(
                "[swarm::telemetry] failed to create dir {}: {err}",
                parent.display()
            );
            return;
        }
    }
    let Ok(line) = serde_json::to_string(event) else {
        eprintln!("[swarm::telemetry] failed to serialize telemetry event");
        return;
    };
    let mut file = match OpenOptions::new().create(true).append(true).open(path) {
        Ok(f) => f,
        Err(err) => {
            eprintln!(
                "[swarm::telemetry] failed to open {}: {err}",
                path.display()
            );
            return;
        }
    };
    if let Err(err) = writeln!(file, "{line}") {
        eprintln!(
            "[swarm::telemetry] failed to write {}: {err}",
            path.display()
        );
    }
}

pub fn record_swarm_worker_event(
    workspace_dir: Option<&Path>,
    event: &SwarmWorkerTelemetryEvent,
) {
    if !cfg!(test) {
        append_telemetry_event_to_path(&global_telemetry_path(), event);
    }
    if let Some(ws) = workspace_dir {
        append_telemetry_event_to_path(&workspace_telemetry_path(ws), event);
    }
}

fn sanitize_slug(raw: &str) -> String {
    let mut out = String::new();
    let mut prev_dash = false;
    for ch in raw.trim().to_ascii_lowercase().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 40 {
            break;
        }
    }
    let trimmed = out.trim_matches('-').to_string();
    if trimmed.is_empty() {
        "general-worker".to_string()
    } else {
        trimmed
    }
}

fn worker_handle_stem(name: &str) -> Option<String> {
    let norm = sanitize_slug(name);
    let stem = if let Some((prefix, suffix)) = norm.rsplit_once('-') {
        let is_numeric_shard = !suffix.is_empty() && suffix.chars().all(|c| c.is_ascii_digit());
        let is_single_alpha_shard =
            suffix.len() == 1 && suffix.chars().all(|c| c.is_ascii_lowercase());
        if is_numeric_shard || is_single_alpha_shard {
            prefix
        } else {
            norm.as_str()
        }
    } else {
        norm.as_str()
    };

    if stem.len() < 3
        || matches!(
            stem,
            "worker"
                | "agent"
                | "subagent"
                | "helper"
                | "task"
                | "member"
                | "bot"
                | "runner"
                | "specialist"
                | "general"
                | "general-worker"
        )
    {
        None
    } else {
        Some(stem.to_string())
    }
}

fn cluster_key_for_event(event: &SwarmWorkerTelemetryEvent) -> String {
    if let Some(req) = event
        .requested_role
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty() && !s.starts_with('@'))
    {
        return sanitize_slug(req);
    }
    if let Some(stem) = worker_handle_stem(&event.worker_name) {
        return stem;
    }
    if !event.brief_keywords.is_empty() {
        let mut top_two: Vec<&str> = event
            .brief_keywords
            .iter()
            .take(2)
            .map(String::as_str)
            .collect();
        top_two.sort_unstable();
        return sanitize_slug(&top_two.join("-"));
    }
    "general-worker".to_string()
}

fn infer_role_profile(
    slug: &str,
    top_keywords: &[String],
    requested_roles: &[String],
) -> (&'static str, bool, &'static str, &'static str) {
    let mut tokens: HashSet<String> = HashSet::new();
    let mut collect_tokens = |raw: &str| {
        for tok in raw.split(|c: char| !c.is_ascii_alphanumeric()) {
            let lower = tok.to_ascii_lowercase();
            if !lower.is_empty() {
                tokens.insert(lower);
            }
        }
    };
    collect_tokens(slug);
    for kw in top_keywords {
        collect_tokens(kw);
    }
    for req in requested_roles {
        collect_tokens(req);
    }

    let has_any = |needles: &[&str]| needles.iter().any(|n| tokens.contains(*n));

    if has_any(&[
        "browser",
        "android",
        "playwright",
        "cdp",
        "dom",
        "adb",
        "apk",
        "emulator",
        "screenshot",
        "screenshots",
    ]) {
        return ("scout", true, "slim", "low");
    }
    if has_any(&[
        "review",
        "reviewer",
        "audit",
        "auditor",
        "security",
        "vuln",
        "compliance",
        "perf",
        "latency",
        "benchmark",
        "profile",
        "profiler",
        "verify",
        "verifier",
        "qa",
        "inspect",
        "inspector",
        "lint",
        "linter",
    ]) {
        return ("sentinel", true, "slim", "medium");
    }
    if has_any(&[
        "research",
        "researcher",
        "trace",
        "explore",
        "architect",
        "design",
        "spec",
        "analyze",
        "analysis",
        "plan",
        "diagram",
        "docs",
        "readme",
        "guide",
    ]) {
        return ("tracker", true, "slim", "low");
    }
    if has_any(&["monitor", "watch", "watcher", "health", "telemetry", "logcat"]) {
        return ("watcher", true, "slim", "low");
    }
    ("hunter", false, "full", "medium")
}

fn build_suggested_role_markdown(
    slug: &str,
    archetype: &str,
    read_only: bool,
    effort: &str,
    top_keywords: &[String],
    occurrences: usize,
) -> String {
    let mode_label = if read_only { "read-only" } else { "writer" };
    let focus = if top_keywords.is_empty() {
        "focused domain tasks".to_string()
    } else {
        top_keywords.join(", ")
    };
    let guardrail = if read_only {
        "Stay strictly read-only: inspect, analyze, and verify without modifying workspace files."
    } else {
        "Edit only your assigned file surface, add or run focused verification tests, and avoid unrelated changes."
    };
    format!(
        "command: auto\n\
         description: Specialist {slug} role ({archetype}, {mode_label}) promoted from {occurrences} swarm worker runs.\n\
         effort: {effort}\n\
         \n\
         You are a specialist `{slug}` swarm worker ({archetype} archetype).\n\
         Focus areas: {focus}.\n\
         {guardrail}\n\
         Report concise findings via `kite_swarm` (`action=\"post\"`) and store large artifacts with `kite_ctx` (`share_put`).\n"
    )
}

#[derive(Default)]
struct UsageAccum {
    spawns: usize,
    settled: usize,
    failures: usize,
    quota_failures: usize,
    duration_sum: i64,
    duration_count: usize,
    slim_count: usize,
    full_count: usize,
}

fn analyze_events(
    events: Vec<SwarmWorkerTelemetryEvent>,
    sources_scanned: usize,
    min_count: usize,
) -> SwarmRoleAnalytics {
    let min_count = min_count.max(1);
    let mut seen: HashSet<(String, String, String, i64)> = HashSet::new();
    let mut deduped: Vec<SwarmWorkerTelemetryEvent> = Vec::new();
    for ev in events {
        let key = (
            ev.swarm_id.clone(),
            ev.worker_name.clone(),
            ev.event.to_ascii_lowercase(),
            ev.ts_unix_ms,
        );
        if seen.insert(key) {
            deduped.push(ev);
        }
    }

    let mut total_spawns = 0usize;
    let mut matched_spawns = 0usize;
    let mut unmatched_or_roleless_spawns = 0usize;
    let mut usage_map: BTreeMap<(String, String), UsageAccum> = BTreeMap::new();
    let mut clusters: HashMap<String, Vec<SwarmWorkerTelemetryEvent>> = HashMap::new();

    for ev in &deduped {
        let ev_kind = ev.event.trim().to_ascii_lowercase();
        let role_source = ev.role_source.trim().to_ascii_lowercase();
        let role_label = ev
            .resolved_role
            .as_deref()
            .or(ev.requested_role.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("<roleless>")
            .to_string();

        let entry = usage_map
            .entry((role_label, role_source.clone()))
            .or_default();

        if ev_kind == "spawn" {
            total_spawns += 1;
            entry.spawns += 1;
            if ev.daemon_tier.as_deref().is_some_and(|t| t.eq_ignore_ascii_case("slim")) {
                entry.slim_count += 1;
            } else if ev.daemon_tier.as_deref().is_some_and(|t| t.eq_ignore_ascii_case("full")) {
                entry.full_count += 1;
            }

            let is_matched = matches!(
                role_source.as_str(),
                "builtin" | "custom_file" | "agent_profile"
            );
            if is_matched {
                matched_spawns += 1;
            } else {
                unmatched_or_roleless_spawns += 1;
                let is_sys_helper = ev
                    .system_role
                    .as_deref()
                    .is_some_and(|s| matches!(s, "narrator" | "monitor"));
                if !is_sys_helper {
                    let key = cluster_key_for_event(ev);
                    clusters.entry(key).or_default().push(ev.clone());
                }
            }
        } else if ev_kind == "settle" {
            entry.settled += 1;
            if let Some(d) = ev.duration_ms.filter(|&v| v >= 0) {
                entry.duration_sum = entry.duration_sum.saturating_add(d);
                entry.duration_count += 1;
            }
            if let Some(out) = ev.outcome.as_deref().map(|s| s.trim().to_ascii_lowercase()) {
                if out == "quota" {
                    entry.failures += 1;
                    entry.quota_failures += 1;
                } else if matches!(out.as_str(), "error" | "failed") {
                    entry.failures += 1;
                }
            }
        }
    }

    let role_coverage_pct = if total_spawns == 0 {
        0.0
    } else {
        ((matched_spawns as f64 / total_spawns as f64) * 1000.0).round() / 10.0
    };

    let mut role_usage: Vec<RoleUsageSummary> = usage_map
        .into_iter()
        .map(|((role, role_source), acc)| RoleUsageSummary {
            role,
            role_source,
            spawns: acc.spawns,
            settled: acc.settled,
            failures: acc.failures,
            quota_failures: acc.quota_failures,
            avg_duration_ms: if acc.duration_count > 0 {
                Some(acc.duration_sum / acc.duration_count as i64)
            } else {
                None
            },
            slim_count: acc.slim_count,
            full_count: acc.full_count,
        })
        .collect();
    role_usage.sort_by(|a, b| {
        b.spawns
            .cmp(&a.spawns)
            .then_with(|| b.settled.cmp(&a.settled))
            .then_with(|| a.role.cmp(&b.role))
    });

    let mut promotion_candidates: Vec<RolePromotionCandidate> = Vec::new();
    for (slug, group) in clusters {
        if group.len() < min_count {
            continue;
        }
        let mut sample_worker_names: Vec<String> = Vec::new();
        let mut sample_requested_roles: Vec<String> = Vec::new();
        let mut kw_counts: HashMap<String, usize> = HashMap::new();

        for ev in &group {
            if !sample_worker_names.contains(&ev.worker_name) && sample_worker_names.len() < 5 {
                sample_worker_names.push(ev.worker_name.clone());
            }
            if let Some(req) = ev
                .requested_role
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                let req_s = req.to_string();
                if !sample_requested_roles.contains(&req_s) && sample_requested_roles.len() < 5 {
                    sample_requested_roles.push(req_s);
                }
            }
            for kw in &ev.brief_keywords {
                *kw_counts.entry(kw.clone()).or_insert(0) += 1;
            }
        }

        let mut ranked_kws: Vec<(String, usize)> = kw_counts.into_iter().collect();
        ranked_kws.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let top_keywords: Vec<String> = ranked_kws.into_iter().take(6).map(|(k, _)| k).collect();

        let (archetype, read_only, daemon_tier, effort) =
            infer_role_profile(&slug, &top_keywords, &sample_requested_roles);
        let occurrences = group.len();
        let rationale = format!(
            "Observed {occurrences} unmatched/roleless spawn(s) (workers: {}; keywords: {}).",
            sample_worker_names.join(", "),
            if top_keywords.is_empty() {
                "none".to_string()
            } else {
                top_keywords.join(", ")
            }
        );
        let suggested_role_markdown = build_suggested_role_markdown(
            &slug,
            archetype,
            read_only,
            effort,
            &top_keywords,
            occurrences,
        );

        promotion_candidates.push(RolePromotionCandidate {
            suggested_slug: slug,
            occurrences,
            sample_worker_names,
            sample_requested_roles,
            top_keywords,
            inferred_pack_archetype: archetype.to_string(),
            inferred_read_only: read_only,
            inferred_daemon_tier: daemon_tier.to_string(),
            inferred_effort: effort.to_string(),
            rationale,
            suggested_role_markdown,
        });
    }
    promotion_candidates.sort_by(|a, b| {
        b.occurrences
            .cmp(&a.occurrences)
            .then_with(|| a.suggested_slug.cmp(&b.suggested_slug))
    });

    SwarmRoleAnalytics {
        total_spawns,
        matched_spawns,
        unmatched_or_roleless_spawns,
        role_coverage_pct,
        min_count_threshold: min_count,
        role_usage,
        promotion_candidates,
        sources_scanned,
    }
}

pub fn analyze_telemetry_files(paths: &[PathBuf], min_count: usize) -> SwarmRoleAnalytics {
    let mut events = Vec::new();
    let mut sources_scanned = 0usize;

    for path in paths {
        let Ok(content) = fs::read_to_string(path) else {
            continue;
        };
        sources_scanned += 1;
        for line in content.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Ok(ev) = serde_json::from_str::<SwarmWorkerTelemetryEvent>(trimmed) {
                events.push(ev);
            }
        }
    }

    analyze_events(events, sources_scanned, min_count)
}

fn collect_historical_swarm_events(swarms_dirs: &[PathBuf]) -> (Vec<SwarmWorkerTelemetryEvent>, usize) {
    let mut events = Vec::new();
    let mut scanned = 0usize;

    for dir in swarms_dirs {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            if path.extension().and_then(|e| e.to_str()) != Some("json") {
                continue;
            }
            let Ok(text) = fs::read_to_string(&path) else {
                continue;
            };
            let Ok(state) = serde_json::from_str::<SwarmState>(&text) else {
                continue;
            };
            scanned += 1;
            for m in &state.members {
                let role_trimmed = m.role.trim();
                let (requested_role, default_source) = if role_trimmed.is_empty()
                    || role_trimmed.starts_with('@')
                    || role_trimmed.contains(' ')
                    || role_trimmed.len() > 28
                {
                    (None, "none")
                } else {
                    (Some(role_trimmed.to_string()), "unmatched")
                };
                let role_source = m
                    .role_source
                    .clone()
                    .unwrap_or_else(|| default_source.to_string());
                let resolved_role = if matches!(
                    role_source.as_str(),
                    "builtin" | "custom_file" | "agent_profile"
                ) {
                    requested_role.clone()
                } else {
                    None
                };
                let brief_keywords = m
                    .brief
                    .as_deref()
                    .map(|b| extract_brief_keywords(b, 8))
                    .unwrap_or_default();
                let brief_excerpt = m
                    .brief
                    .as_deref()
                    .and_then(|b| b.lines().next())
                    .map(|l| l.trim().chars().take(120).collect::<String>())
                    .filter(|s| !s.is_empty());
                let ts = m.spawned_at_unix_ms.or(m.last_active_unix_ms).unwrap_or(0);

                events.push(SwarmWorkerTelemetryEvent {
                    event: "spawn".to_string(),
                    ts_unix_ms: ts,
                    swarm_id: state.swarm_id.clone(),
                    swarm_title: state.title.clone(),
                    worker_name: m.name.clone(),
                    requested_role,
                    resolved_role,
                    role_source,
                    pack_archetype: m.pack_archetype.clone(),
                    system_role: m.system_role.clone(),
                    provider: m.provider.clone(),
                    model: m.model.clone(),
                    effort: m.effort.clone(),
                    daemon_tier: m.daemon_tier.clone(),
                    workspace_mode: m.workspace_mode.clone(),
                    brief_keywords,
                    brief_excerpt,
                    duration_ms: None,
                    outcome: None,
                });

                if m.failure_kind.is_some()
                    || (matches!(m.state.as_str(), "waiting" | "killed")
                        && m.last_active_unix_ms.is_some())
                {
                    let settle_ts = m.last_active_unix_ms.unwrap_or(ts);
                    let duration_ms = match (m.spawned_at_unix_ms, m.last_active_unix_ms) {
                        (Some(start), Some(end)) if end >= start => Some(end - start),
                        _ => None,
                    };
                    let outcome = m
                        .failure_kind
                        .clone()
                        .unwrap_or_else(|| "completed".to_string());
                    events.push(SwarmWorkerTelemetryEvent {
                        event: "settle".to_string(),
                        ts_unix_ms: settle_ts,
                        swarm_id: state.swarm_id.clone(),
                        swarm_title: state.title.clone(),
                        worker_name: m.name.clone(),
                        requested_role: if role_trimmed.is_empty()
                            || role_trimmed.starts_with('@')
                            || role_trimmed.contains(' ')
                            || role_trimmed.len() > 28
                        {
                            None
                        } else {
                            Some(role_trimmed.to_string())
                        },
                        resolved_role: None,
                        role_source: m
                            .role_source
                            .clone()
                            .unwrap_or_else(|| default_source.to_string()),
                        pack_archetype: m.pack_archetype.clone(),
                        system_role: m.system_role.clone(),
                        provider: m.provider.clone(),
                        model: m.model.clone(),
                        effort: m.effort.clone(),
                        daemon_tier: m.daemon_tier.clone(),
                        workspace_mode: m.workspace_mode.clone(),
                        brief_keywords: Vec::new(),
                        brief_excerpt: None,
                        duration_ms,
                        outcome: Some(outcome),
                    });
                }
            }
        }
    }

    (events, scanned)
}

pub fn analyze_swarm_role_telemetry(
    workspace_dir: Option<&Path>,
    min_count: usize,
) -> SwarmRoleAnalytics {
    let mut paths = Vec::new();
    if !cfg!(test) {
        let global = global_telemetry_path();
        if global.exists() {
            paths.push(global);
        }
    }
    if let Some(ws) = workspace_dir {
        let ws_path = workspace_telemetry_path(ws);
        if ws_path.exists() {
            paths.push(ws_path);
        }
    }

    let report = analyze_telemetry_files(&paths, min_count);
    if report.total_spawns > 0 {
        return report;
    }

    let mut swarms_dirs = Vec::new();
    if !cfg!(test) {
        swarms_dirs.push(
            crate::persist::roaming_app_dir()
                .join(".kite")
                .join("chat")
                .join("swarms"),
        );
    }
    if let Some(ws) = workspace_dir {
        let ws_dir = ws.join(".kite").join("chat").join("swarms");
        if !swarms_dirs.contains(&ws_dir) {
            swarms_dirs.push(ws_dir);
        }
    }

    let (events, scanned) = collect_historical_swarm_events(&swarms_dirs);
    analyze_events(events, scanned, min_count)
}

pub fn format_role_analytics_text(report: &SwarmRoleAnalytics) -> String {
    let mut lines = Vec::new();
    lines.push(format!(
        "Swarm Role Telemetry: {} spawns ({} matched / {} unmatched-or-roleless, {:.1}% role coverage, {} sources)",
        report.total_spawns,
        report.matched_spawns,
        report.unmatched_or_roleless_spawns,
        report.role_coverage_pct,
        report.sources_scanned
    ));

    if !report.role_usage.is_empty() {
        lines.push("Role Usage:".to_string());
        for row in report.role_usage.iter().take(12) {
            let avg = row
                .avg_duration_ms
                .map(|ms| format!("{ms}ms"))
                .unwrap_or_else(|| "-".to_string());
            lines.push(format!(
                "  - {} [{}]: spawns={}, settled={}, failures={} (quota={}), slim/full={}/{}, avg={}",
                row.role,
                row.role_source,
                row.spawns,
                row.settled,
                row.failures,
                row.quota_failures,
                row.slim_count,
                row.full_count,
                avg
            ));
        }
    }

    if report.promotion_candidates.is_empty() {
        lines.push(format!(
            "Promotion Candidates (min_count >= {}): none detected yet.",
            report.min_count_threshold
        ));
    } else {
        lines.push(format!(
            "Promotion Candidates (min_count >= {}):",
            report.min_count_threshold
        ));
        for cand in &report.promotion_candidates {
            lines.push(format!(
                "  - `.kite/agents/{}.md` ({}x, archetype={}, read_only={}, tier={}, effort={}, keywords=[{}])",
                cand.suggested_slug,
                cand.occurrences,
                cand.inferred_pack_archetype,
                cand.inferred_read_only,
                cand.inferred_daemon_tier,
                cand.inferred_effort,
                cand.top_keywords.join(", ")
            ));
        }
    }

    lines.join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::chat::subagents::{SwarmChannel, SwarmMember};
    use uuid::Uuid;

    struct CleanupDir(PathBuf);
    impl Drop for CleanupDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn make_event(
        event: &str,
        ts: i64,
        swarm_id: &str,
        worker: &str,
        requested_role: Option<&str>,
        resolved_role: Option<&str>,
        role_source: &str,
        brief: &str,
    ) -> SwarmWorkerTelemetryEvent {
        SwarmWorkerTelemetryEvent {
            event: event.to_string(),
            ts_unix_ms: ts,
            swarm_id: swarm_id.to_string(),
            swarm_title: "Bench Swarm".to_string(),
            worker_name: worker.to_string(),
            requested_role: requested_role.map(str::to_string),
            resolved_role: resolved_role.map(str::to_string),
            role_source: role_source.to_string(),
            pack_archetype: None,
            system_role: Some("worker".to_string()),
            provider: Some("antigravity".to_string()),
            model: Some("gemini-4-hydrogen".to_string()),
            effort: Some("low".to_string()),
            daemon_tier: Some("slim".to_string()),
            workspace_mode: Some("inherit".to_string()),
            brief_keywords: extract_brief_keywords(brief, 8),
            brief_excerpt: Some(brief.chars().take(80).collect()),
            duration_ms: if event == "settle" { Some(1200) } else { None },
            outcome: if event == "settle" {
                Some("completed".to_string())
            } else {
                None
            },
        }
    }

    #[test]
    fn extract_brief_keywords_filters_stopwords_and_ranks_deterministically() {
        let brief = "Run postgres migration checks for postgres schema and index tuning. Report output concisely.";
        let kws = extract_brief_keywords(brief, 4);
        assert_eq!(kws[0], "postgres");
        assert!(kws.contains(&"migration".to_string()));
        assert!(kws.contains(&"schema".to_string()));
        assert!(!kws.contains(&"report".to_string()));
        assert!(!kws.contains(&"output".to_string()));
    }

    #[test]
    fn telemetry_append_deduplicates_skips_malformed_lines_and_clusters_candidates() {
        let tmp = std::env::temp_dir().join(format!("kite-telemetry-{}", Uuid::new_v4()));
        fs::create_dir_all(&tmp).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        let global_like = tmp.join("global.jsonl");
        let ws_like = workspace_telemetry_path(&tmp);

        let ev1 = make_event(
            "spawn",
            1000,
            "sw-1",
            "db-migrator-1",
            None,
            None,
            "none",
            "Inspect postgres schema migration scripts and rollback safety.",
        );
        let ev2 = make_event(
            "spawn",
            2000,
            "sw-2",
            "db-migrator-2",
            None,
            None,
            "none",
            "Author postgres migration index and verify rollback scripts.",
        );
        let ev3 = make_event(
            "spawn",
            3000,
            "sw-1",
            "worker-1",
            Some("security-auditor"),
            None,
            "unmatched",
            "Audit auth token validation and SSRF guards in API routes.",
        );
        let ev4 = make_event(
            "spawn",
            4000,
            "sw-2",
            "worker-2",
            Some("security-auditor"),
            None,
            "unmatched",
            "Audit auth permissions and credential leakage in dispatch.",
        );
        let ev5 = make_event(
            "spawn",
            5000,
            "sw-1",
            "tracker-1",
            Some("tracker"),
            Some("tracker"),
            "builtin",
            "Map router files",
        );

        // Write ev1 to BOTH files to verify cross-file deduplication.
        append_telemetry_event_to_path(&global_like, &ev1);
        append_telemetry_event_to_path(&ws_like, &ev1);
        append_telemetry_event_to_path(&ws_like, &ev2);
        append_telemetry_event_to_path(&ws_like, &ev3);
        append_telemetry_event_to_path(&ws_like, &ev4);
        append_telemetry_event_to_path(&ws_like, &ev5);

        // Inject malformed JSONL line to verify resilience.
        let mut f = OpenOptions::new().append(true).open(&ws_like).unwrap();
        writeln!(f, "{{corrupt-json-line").unwrap();

        let report = analyze_telemetry_files(&[global_like, ws_like], 2);
        assert_eq!(report.sources_scanned, 2);
        assert_eq!(report.total_spawns, 5);
        assert_eq!(report.matched_spawns, 1);
        assert_eq!(report.unmatched_or_roleless_spawns, 4);
        assert_eq!(report.role_coverage_pct, 20.0);
        assert_eq!(report.promotion_candidates.len(), 2);

        let slugs: Vec<&str> = report
            .promotion_candidates
            .iter()
            .map(|c| c.suggested_slug.as_str())
            .collect();
        assert!(slugs.contains(&"db-migrator"));
        assert!(slugs.contains(&"security-auditor"));

        let sec = report
            .promotion_candidates
            .iter()
            .find(|c| c.suggested_slug == "security-auditor")
            .unwrap();
        assert_eq!(sec.inferred_pack_archetype, "sentinel");
        assert!(sec.inferred_read_only);
        assert_eq!(sec.inferred_daemon_tier, "slim");
        assert!(sec.suggested_role_markdown.contains("command: auto"));
        assert!(sec.suggested_role_markdown.contains("effort: medium"));

        let text = format_role_analytics_text(&report);
        assert!(text.contains("Swarm Role Telemetry: 5 spawns"));
        assert!(text.contains(".kite/agents/security-auditor.md"));
    }

    #[test]
    fn analyze_swarm_role_telemetry_falls_back_to_historical_swarm_json_files() {
        let tmp = std::env::temp_dir().join(format!("kite-hist-swarm-{}", Uuid::new_v4()));
        let swarms_dir = tmp.join(".kite").join("chat").join("swarms");
        fs::create_dir_all(&swarms_dir).unwrap();
        let _cleanup = CleanupDir(tmp.clone());

        let state = SwarmState {
            swarm_id: "swarm_hist_1".to_string(),
            title: "Historical Swarm".to_string(),
            engine: Some("kite".to_string()),
            coordinator_model: Some("claude-sonnet".to_string()),
            members: vec![
                SwarmMember {
                    name: "css-polisher-1".to_string(),
                    role: "@css-polisher-1".to_string(),
                    title: None,
                    system_role: Some("worker".to_string()),
                    provider: None,
                    model: None,
                    effort: None,
                    workspace_mode: Some("inherit".to_string()),
                    state: "waiting".to_string(),
                    current_activity: None,
                    channels: vec!["main".to_string()],
                    subagent_id: None,
                    child_thread_id: Some("c1".to_string()),
                    brief: Some("Polish CSS radius tokens and spacing".to_string()),
                    last_read_seq: 0,
                    pending_wake: false,
                    last_active_unix_ms: Some(2500),
                    failure_message: None,
                    failure_kind: None,
                    last_posted_seq: 1,
                    auto_failover_count: 0,
                    role_source: None,
                    pack_archetype: None,
                    daemon_tier: None,
                    spawned_at_unix_ms: Some(1000),
                },
                SwarmMember {
                    name: "css-polisher-2".to_string(),
                    role: "@css-polisher-2".to_string(),
                    title: None,
                    system_role: Some("worker".to_string()),
                    provider: None,
                    model: None,
                    effort: None,
                    workspace_mode: Some("inherit".to_string()),
                    state: "waiting".to_string(),
                    current_activity: None,
                    channels: vec!["main".to_string()],
                    subagent_id: None,
                    child_thread_id: Some("c2".to_string()),
                    brief: Some("Fix CSS layout overflow in sidebar".to_string()),
                    last_read_seq: 0,
                    pending_wake: false,
                    last_active_unix_ms: Some(3000),
                    failure_message: None,
                    failure_kind: None,
                    last_posted_seq: 2,
                    auto_failover_count: 0,
                    role_source: None,
                    pack_archetype: None,
                    daemon_tier: None,
                    spawned_at_unix_ms: Some(1500),
                },
            ],
            posts: Vec::new(),
            channels: vec![SwarmChannel {
                name: "main".to_string(),
                topic: None,
                archived: false,
            }],
            last_coordinator_wake_seq: 0,
            human_last_read_seq: 0,
            view_json: None,
            view_html: None,
            view_updated_at_unix_ms: None,
            view_error: None,
            system_attention: Vec::new(),
        };
        fs::write(
            swarms_dir.join("swarm_hist_1.json"),
            serde_json::to_string_pretty(&state).unwrap(),
        )
        .unwrap();

        let report = analyze_swarm_role_telemetry(Some(&tmp), 2);
        assert_eq!(report.sources_scanned, 1);
        assert_eq!(report.total_spawns, 2);
        assert_eq!(report.unmatched_or_roleless_spawns, 2);
        assert_eq!(report.promotion_candidates.len(), 1);
        assert_eq!(report.promotion_candidates[0].suggested_slug, "css-polisher");
        assert_eq!(report.promotion_candidates[0].occurrences, 2);
    }

    #[test]
    fn infer_role_profile_matches_whole_tokens_and_avoids_substring_false_positives() {
        for benign in ["domain", "random", "squad"] {
            let (archetype, read_only, tier, _effort) = infer_role_profile(
                benign,
                &[format!("{benign}_service"), "handler".to_string()],
                &[benign.to_string()],
            );
            assert_eq!(
                archetype, "hunter",
                "benign word `{benign}` must not false-match scout/sentinel"
            );
            assert!(!read_only, "benign word `{benign}` must stay writable");
            assert_eq!(tier, "full");
        }

        // Exact token matches still classify properly.
        assert_eq!(
            infer_role_profile("dom-inspector", &[], &[]).0,
            "scout"
        );
        assert_eq!(
            infer_role_profile("release-qa", &[], &[]).0,
            "sentinel"
        );
    }
}
