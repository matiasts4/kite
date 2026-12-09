//! Tauri IPC bridge exposing `kite-ctx` voice context packing, KV cache planning,
//! shared inter-agent handoffs, CCR retrieval, and compact file reads.

use kite_ctx::{
    derive_project_key, now_unix_secs, scan_volatile_tokens, sha256_hex, ContextEngine,
    ContextScope, ReadMode, SaveObservationInput,
};
use serde_json::{json, Value};

const DEFAULT_VOICE_SESSION_ID: &str = "argos-voice";
const DEFAULT_VOICE_AGENT: &str = "Argos";
const DEFAULT_VOICE_PROVIDER: &str = "local";
const DEFAULT_VOICE_MODEL: &str = "argos-voice";
const DEFAULT_MAX_LIVE_TURNS: usize = 4;

fn open_engine() -> Result<std::sync::Arc<ContextEngine>, String> {
    crate::context_monitor::shared_context_engine()
}

fn parse_line_range(spec: &str) -> Result<(usize, usize), String> {
    let trimmed = spec.trim();
    let body = trimmed.strip_prefix("lines:").unwrap_or(trimmed);
    let parts: Vec<&str> = body.split('-').collect();
    if parts.len() != 2 {
        return Err(format!("invalid line range '{spec}' (expected N-M)"));
    }
    let start = parts[0]
        .trim()
        .parse::<usize>()
        .map_err(|_| format!("invalid line start in '{spec}'"))?;
    let end = parts[1]
        .trim()
        .parse::<usize>()
        .map_err(|_| format!("invalid line end in '{spec}'"))?;
    if start == 0 || end < start {
        return Err(format!("line range must satisfy 1 <= start <= end in '{spec}'"));
    }
    Ok((start, end))
}

fn resolve_scope(scope: Option<String>) -> Result<ContextScope, String> {
    match scope.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => ContextScope::parse(raw).map_err(|e| e.to_string()),
        None => Ok(ContextScope::Session),
    }
}

fn resolve_scope_id(scope_id: Option<String>) -> String {
    scope_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_VOICE_SESSION_ID)
        .to_string()
}

fn resolve_agent(agent: Option<String>) -> String {
    agent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_VOICE_AGENT)
        .to_string()
}

pub(crate) fn pack_voice_context_with_engine(
    engine: &ContextEngine,
    text: String,
    max_tokens: Option<usize>,
) -> Result<Value, String> {
    let pack = engine
        .pack_voice_context_with_budget(&text, max_tokens)
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "text": pack.text,
        "originalTokens": pack.original_tokens,
        "compressedTokens": pack.compressed_tokens,
    }))
}

pub(crate) fn kv_plan_with_engine(
    engine: &ContextEngine,
    provider: String,
    static_prefix: String,
    turn_texts: Vec<String>,
    max_live_turns: Option<usize>,
    idle_secs: Option<u64>,
) -> Result<Value, String> {
    let volatile_findings = scan_volatile_tokens(&static_prefix);
    let static_prefix_clean = volatile_findings.is_empty();
    let static_prefix_hash = sha256_hex(&static_prefix);
    let turn_hashes: Vec<String> = turn_texts.iter().map(|t| sha256_hex(t)).collect();
    let plan = engine
        .kv()
        .plan_voice_window(
            &provider,
            &static_prefix_hash,
            &turn_hashes,
            max_live_turns.unwrap_or(DEFAULT_MAX_LIVE_TURNS),
            idle_secs.unwrap_or(0),
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "staticPrefixClean": static_prefix_clean,
        "volatileFindings": volatile_findings,
        "frozenTurnCount": plan.frozen_message_count,
        "liveStartIndex": plan.live_start_index,
        "allowCompaction": plan.allow_compaction,
    }))
}

pub(crate) fn share_put_with_engine(
    engine: &ContextEngine,
    key: String,
    content: String,
    scope: Option<String>,
    scope_id: Option<String>,
    agent: Option<String>,
) -> Result<Value, String> {
    let parsed_scope = resolve_scope(scope)?;
    let resolved_scope_id = resolve_scope_id(scope_id);
    let resolved_agent = resolve_agent(agent);
    let entry = engine
        .share_put_with_telemetry(
            parsed_scope,
            &resolved_scope_id,
            &key,
            &content,
            &resolved_agent,
            DEFAULT_VOICE_PROVIDER,
            None,
            &resolved_scope_id,
            DEFAULT_VOICE_MODEL,
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "key": entry.key,
        "scope": entry.scope.as_str(),
        "scopeId": entry.scope_id,
        "ccrHash": entry.ccr_hash,
        "compressedText": entry.compressed_text,
        "originalTokens": entry.original_tokens,
        "compressedTokens": entry.compressed_tokens,
        "savingsPercent": entry.savings_percent(),
    }))
}

pub(crate) fn share_get_with_engine(
    engine: &ContextEngine,
    key: String,
    scope: Option<String>,
    scope_id: Option<String>,
    full: Option<bool>,
) -> Result<Value, String> {
    let parsed_scope = resolve_scope(scope)?;
    let resolved_scope_id = resolve_scope_id(scope_id);
    let want_full = full.unwrap_or(false);
    let content = engine
        .share_get_with_telemetry(
            parsed_scope,
            &resolved_scope_id,
            &key,
            want_full,
            &resolved_scope_id,
            DEFAULT_VOICE_AGENT,
            DEFAULT_VOICE_PROVIDER,
            DEFAULT_VOICE_MODEL,
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "found": content.is_some(),
        "key": key,
        "scope": parsed_scope.as_str(),
        "scopeId": resolved_scope_id,
        "full": want_full,
        "content": content,
    }))
}

pub(crate) fn ccr_retrieve_with_engine(
    engine: &ContextEngine,
    hash: String,
    lines: Option<String>,
    search: Option<String>,
) -> Result<Value, String> {
    let line_range = match lines.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(spec) => Some(parse_line_range(spec)?),
        None => None,
    };
    let search_term = search
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());

    let res = engine
        .retrieve_ccr_with_telemetry(
            &hash,
            line_range,
            search_term,
            DEFAULT_VOICE_SESSION_ID,
            DEFAULT_VOICE_AGENT,
            DEFAULT_VOICE_PROVIDER,
            DEFAULT_VOICE_MODEL,
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "hash": res.hash,
        "content": res.content,
        "totalLines": res.total_lines,
        "returnedLines": res.returned_lines,
        "originalTokens": res.original_tokens,
        "strategy": res.strategy,
        "toolName": res.tool_name,
    }))
}

pub(crate) fn resolve_workspace_root_dir(workspace_id: Option<&str>) -> Result<std::path::PathBuf, String> {
    if let Some(id) = workspace_id.map(str::trim).filter(|s| !s.is_empty()) {
        let raw_path = crate::persist::workspace_path(id)
            .ok_or_else(|| format!("Workspace desconocido o sin ruta registrada: {id}"))?;
        return std::fs::canonicalize(&raw_path)
            .map_err(|e| format!("No se pudo resolver la ruta del workspace '{id}': {e}"));
    }
    std::env::current_dir()
        .and_then(std::fs::canonicalize)
        .map_err(|e| format!("No se pudo resolver el directorio actual: {e}"))
}

pub(crate) fn resolve_confined_path(
    root: &std::path::Path,
    target: Option<&str>,
) -> Result<std::path::PathBuf, String> {
    let canon_root = std::fs::canonicalize(root)
        .map_err(|e| format!("Raíz de workspace inválida: {e}"))?;
    let Some(raw) = target.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(canon_root);
    };
    let candidate = std::path::Path::new(raw);
    let joined = if candidate.is_absolute() {
        candidate.to_path_buf()
    } else {
        canon_root.join(candidate)
    };
    match std::fs::canonicalize(&joined) {
        Ok(canon_target) => {
            if !canon_target.starts_with(&canon_root) {
                return Err(format!("Acceso denegado fuera del workspace: {raw}"));
            }
            Ok(canon_target)
        }
        Err(err) => {
            let mut normalized = std::path::PathBuf::new();
            for comp in joined.components() {
                match comp {
                    std::path::Component::ParentDir => {
                        normalized.pop();
                    }
                    std::path::Component::CurDir => {}
                    other => normalized.push(other.as_os_str()),
                }
            }
            if !normalized.starts_with(&canon_root)
                || candidate
                    .components()
                    .any(|c| matches!(c, std::path::Component::ParentDir))
            {
                return Err(format!("Acceso denegado fuera del workspace: {raw}"));
            }
            Err(format!("Ruta no encontrada dentro del workspace ({raw}): {err}"))
        }
    }
}

pub(crate) fn read_compact_with_engine(
    engine: &ContextEngine,
    path: String,
    mode: Option<String>,
) -> Result<Value, String> {
    read_compact_with_engine_opts(engine, path, mode, None, None, None)
}

pub(crate) fn read_compact_with_engine_opts(
    engine: &ContextEngine,
    path: String,
    mode: Option<String>,
    start_line: Option<usize>,
    end_line: Option<usize>,
    workspace_root: Option<&std::path::Path>,
) -> Result<Value, String> {
    let target_path = if let Some(root) = workspace_root {
        resolve_confined_path(root, Some(&path))?
            .to_string_lossy()
            .into_owned()
    } else {
        path
    };

    let parsed_mode = if start_line.is_some()
        || mode
            .as_deref()
            .is_some_and(|m| m.trim().eq_ignore_ascii_case("lines"))
    {
        let start = start_line.unwrap_or(1).max(1);
        let end = end_line.unwrap_or_else(|| start.saturating_add(120)).max(start);
        ReadMode::Lines(start, end)
    } else {
        ReadMode::parse(mode.as_deref().unwrap_or("signatures")).map_err(|e| e.to_string())?
    };

    let res = engine
        .read_file_with_telemetry(
            DEFAULT_VOICE_SESSION_ID,
            &target_path,
            parsed_mode,
            false,
            DEFAULT_VOICE_AGENT,
            DEFAULT_VOICE_PROVIDER,
            DEFAULT_VOICE_MODEL,
        )
        .map_err(|e| e.to_string())?;

    Ok(json!({
        "path": res.path,
        "mode": res.mode,
        "content": res.content,
        "rawTokens": res.raw_tokens,
        "deliveredTokens": res.delivered_tokens,
        "tokensSaved": res.tokens_saved,
        "deduplicated": res.deduplicated,
        "deltaDiff": res.delta_diff,
        "ccrHash": res.ccr_hash,
    }))
}

fn is_symbol_declaration(line: &str) -> bool {
    let trimmed = line.trim_start();
    const PREFIXES: &[&str] = &[
        "pub async fn ",
        "pub(crate) async fn ",
        "pub fn ",
        "pub(crate) fn ",
        "async fn ",
        "fn ",
        "pub struct ",
        "pub(crate) struct ",
        "struct ",
        "pub enum ",
        "pub(crate) enum ",
        "enum ",
        "pub trait ",
        "trait ",
        "impl ",
        "export async function ",
        "export function ",
        "export class ",
        "export interface ",
        "export type ",
        "export const ",
        "function ",
        "class ",
        "interface ",
        "type ",
        "def ",
    ];
    PREFIXES.iter().any(|p| trimmed.starts_with(p))
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let mut out = String::new();
    for (idx, ch) in input.chars().enumerate() {
        if idx >= max_chars {
            out.push_str("...");
            break;
        }
        out.push(ch);
    }
    out
}

pub(crate) fn search_in_root(
    root: &std::path::Path,
    query: &str,
    subpath: Option<&str>,
    kind: Option<&str>,
    limit: Option<usize>,
) -> Result<Value, String> {
    let clean_query = query.trim();
    if clean_query.is_empty() {
        return Err("La consulta de búsqueda no puede estar vacía.".to_string());
    }
    let query_lower = clean_query.to_ascii_lowercase();
    let clean_kind = kind
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("content")
        .to_ascii_lowercase();
    let max_matches = limit.unwrap_or(12).clamp(1, 50);

    let canon_root = std::fs::canonicalize(root)
        .map_err(|e| format!("Raíz de workspace inválida: {e}"))?;
    let start_path = resolve_confined_path(&canon_root, subpath)?;

    const IGNORED_DIRS: &[&str] = &[
        ".git",
        "node_modules",
        "target",
        "dist",
        "build",
        ".next",
        ".turbo",
        "out",
        "coverage",
    ];
    const MAX_FILES_VISITED: usize = 4_000;
    const MAX_FILE_BYTES: u64 = 512 * 1024;
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(180);

    let mut stack = vec![start_path];
    let mut files_visited = 0usize;
    let mut scored_hits: Vec<(usize, String, usize, String, bool)> = Vec::new();

    while let Some(current) = stack.pop() {
        if files_visited >= MAX_FILES_VISITED || std::time::Instant::now() >= deadline {
            break;
        }
        let Ok(meta) = std::fs::symlink_metadata(&current) else {
            continue;
        };
        if meta.file_type().is_symlink() {
            continue;
        }
        if meta.is_dir() {
            if let Some(name) = current.file_name().and_then(|n| n.to_str()) {
                if current != canon_root && IGNORED_DIRS.iter().any(|ignored| name == *ignored) {
                    continue;
                }
            }
            if let Ok(entries) = std::fs::read_dir(&current) {
                for entry in entries.flatten() {
                    stack.push(entry.path());
                }
            }
            continue;
        }
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
            continue;
        }
        let Ok(canon_file) = std::fs::canonicalize(&current) else {
            continue;
        };
        if !canon_file.starts_with(&canon_root) {
            continue;
        }
        files_visited += 1;

        let rel_path = canon_file
            .strip_prefix(&canon_root)
            .unwrap_or(&canon_file)
            .to_string_lossy()
            .replace('\\', "/");
        let rel_lower = rel_path.to_ascii_lowercase();

        if clean_kind == "files" || clean_kind == "file" {
            if rel_lower.contains(&query_lower) {
                let exact_bonus = if rel_lower
                    .rsplit('/')
                    .next()
                    .is_some_and(|f| f == query_lower)
                {
                    20
                } else {
                    0
                };
                scored_hits.push((50 + exact_bonus, rel_path.clone(), 1, rel_path, false));
            }
            continue;
        }

        let Ok(bytes) = std::fs::read(&canon_file) else {
            continue;
        };
        if bytes.iter().take(1024).any(|b| *b == 0) {
            continue;
        }
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };

        let mut file_hits = 0usize;
        for (idx, line) in text.lines().enumerate() {
            if line.len() > 2_000 {
                continue;
            }
            if !line.to_ascii_lowercase().contains(&query_lower) {
                continue;
            }
            let is_decl = is_symbol_declaration(line);
            let mut score = if is_decl { 100 } else { 10 };
            if clean_kind == "symbol" && is_decl {
                score += 40;
            }
            if rel_lower.contains(&query_lower) {
                score += 5;
            }
            let snippet = truncate_chars(line.trim(), 160);
            scored_hits.push((score, rel_path.clone(), idx + 1, snippet, is_decl));
            file_hits += 1;
            if file_hits >= 4 {
                break;
            }
        }
    }

    scored_hits.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    scored_hits.truncate(max_matches);

    let matches: Vec<Value> = scored_hits
        .into_iter()
        .map(|(score, rel, line, snippet, is_symbol)| {
            json!({
                "path": rel,
                "file": rel,
                "line": line,
                "snippet": snippet,
                "isSymbol": is_symbol,
                "score": score,
            })
        })
        .collect();

    Ok(json!({
        "query": clean_query,
        "kind": clean_kind,
        "totalMatches": matches.len(),
        "matches": matches,
        "results": matches,
    }))
}

fn count_odd_checkboxes(raw: &str) -> (usize, usize) {
    let mut done = 0usize;
    let mut pending = 0usize;
    for line in raw.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("- [x]") || trimmed.starts_with("- [X]") {
            done += 1;
        } else if trimmed.starts_with("- [ ]") {
            pending += 1;
        }
    }
    (done, done + pending)
}

fn collect_odd_specs_in_root(root: &std::path::Path) -> Vec<Value> {
    let odd_dir = root.join("odd").join("tasks");
    let Ok(entries) = std::fs::read_dir(&odd_dir) else {
        return Vec::new();
    };
    let mut specs: Vec<(std::time::SystemTime, String, usize, usize)> = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("md") {
            continue;
        }
        let Some(slug) = path.file_stem().and_then(|s| s.to_str()).map(str::to_string) else {
            continue;
        };
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let mtime = entry
            .metadata()
            .and_then(|m| m.modified())
            .unwrap_or(std::time::SystemTime::UNIX_EPOCH);
        let (done, total) = count_odd_checkboxes(&raw);
        specs.push((mtime, slug, done, total));
    }
    specs.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    specs.truncate(3);
    specs
        .into_iter()
        .map(|(_, slug, done, total)| {
            json!({
                "slug": slug,
                "done": done,
                "total": total,
            })
        })
        .collect()
}

fn collect_git_pulse(root: &std::path::Path) -> (Vec<String>, Vec<Value>, usize) {
    let timeout = std::time::Duration::from_millis(1200);
    let commits = crate::hidden_exec::run_in_dir(
        std::path::Path::new("git"),
        &["log", "-n", "3", "--pretty=format:%h %s"],
        Some(root),
        timeout,
    )
    .ok()
    .filter(|out| out.success())
    .map(|out| {
        out.stdout_lossy()
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(3)
            .map(|l| truncate_chars(l, 60))
            .collect::<Vec<_>>()
    })
    .unwrap_or_default();

    let mut dir_counts: std::collections::HashMap<String, usize> = std::collections::HashMap::new();
    let mut total_dirty = 0usize;
    if let Ok(out) = crate::hidden_exec::run_in_dir(
        std::path::Path::new("git"),
        &["status", "--porcelain"],
        Some(root),
        timeout,
    ) {
        if out.success() {
            for line in out.stdout_lossy().lines() {
                if line.len() < 4 {
                    continue;
                }
                total_dirty += 1;
                let path_part = line[3..]
                    .split(" -> ")
                    .last()
                    .unwrap_or("")
                    .trim()
                    .trim_matches('"')
                    .replace('\\', "/");
                let mut parts = path_part.split('/').filter(|p| !p.is_empty());
                let bucket = match (parts.next(), parts.next()) {
                    (Some(a), Some(b)) => format!("{a}/{b}"),
                    (Some(a), None) => a.to_string(),
                    _ => ".".to_string(),
                };
                *dir_counts.entry(bucket).or_insert(0) += 1;
            }
        }
    }

    let mut sorted_dirs: Vec<(String, usize)> = dir_counts.into_iter().collect();
    sorted_dirs.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    sorted_dirs.truncate(4);
    let dirty_dirs = sorted_dirs
        .into_iter()
        .map(|(dir, count)| json!({ "dir": dir, "count": count }))
        .collect();

    (commits, dirty_dirs, total_dirty)
}

pub(crate) fn project_pulse_in_root(
    engine: &ContextEngine,
    root: &std::path::Path,
    scope_id: &str,
    max_tokens: Option<usize>,
) -> Result<Value, String> {
    let budget = max_tokens.unwrap_or(200).clamp(40, 200);
    let odd_specs = collect_odd_specs_in_root(root);
    let (recent_commits, dirty_dirs, total_dirty) = collect_git_pulse(root);
    let shared_keys: Vec<String> = engine
        .shared()
        .list_keys(kite_ctx::ContextScope::Project, scope_id)
        .unwrap_or_default()
        .into_iter()
        .take(5)
        .collect();

    let mut segments: Vec<String> = Vec::new();
    if !odd_specs.is_empty() {
        let items: Vec<String> = odd_specs
            .iter()
            .filter_map(|v| {
                Some(format!(
                    "{} ({}/{})",
                    v["slug"].as_str()?,
                    v["done"].as_u64()?,
                    v["total"].as_u64()?
                ))
            })
            .collect();
        if !items.is_empty() {
            segments.push(format!("ODD: {}", items.join(", ")));
        }
    }
    if !recent_commits.is_empty() {
        segments.push(format!("Commits: {}", recent_commits.join(" | ")));
    }
    if !dirty_dirs.is_empty() {
        let dirs: Vec<String> = dirty_dirs
            .iter()
            .filter_map(|v| Some(format!("{}:{}", v["dir"].as_str()?, v["count"].as_u64()?)))
            .collect();
        if !dirs.is_empty() {
            segments.push(format!("Dirty({total_dirty}): {}", dirs.join(", ")));
        }
    }
    if !shared_keys.is_empty() {
        segments.push(format!("Shared: {}", shared_keys.join(", ")));
    }

    let raw_summary = segments.join(" | ");
    let (mut summary, mut token_count) = if raw_summary.is_empty() {
        (String::new(), 0usize)
    } else {
        let packed = engine
            .pack_voice_context_with_budget(&raw_summary, Some(budget))
            .map_err(|e| e.to_string())?;
        let approx_tokens = packed.compressed_tokens.max((packed.text.len() + 3) / 4);
        (packed.text, approx_tokens)
    };
    if token_count > budget {
        let max_bytes = budget.saturating_mul(4);
        if summary.len() > max_bytes {
            let cap = max_bytes.saturating_sub(3);
            let mut end = 0usize;
            for (idx, ch) in summary.char_indices() {
                if idx + ch.len_utf8() > cap {
                    break;
                }
                end = idx + ch.len_utf8();
            }
            summary = if end > 0 {
                format!("{}...", &summary[..end])
            } else {
                String::new()
            };
        }
        token_count = (summary.len() + 3) / 4;
    }

    Ok(json!({
        "summary": summary,
        "oddSpecs": odd_specs,
        "recentCommits": recent_commits,
        "dirtyDirs": dirty_dirs,
        "totalDirty": total_dirty,
        "sharedKeys": shared_keys,
        "tokenCount": token_count,
    }))
}

#[tauri::command]
pub fn ctx_pack_voice_context(text: String, max_tokens: Option<usize>) -> Result<Value, String> {
    let engine = open_engine()?;
    pack_voice_context_with_engine(&engine, text, max_tokens)
}

#[tauri::command]
pub fn ctx_kv_plan(
    provider: String,
    static_prefix: String,
    turn_texts: Vec<String>,
    max_live_turns: Option<usize>,
    idle_secs: Option<u64>,
) -> Result<Value, String> {
    let engine = open_engine()?;
    kv_plan_with_engine(
        &engine,
        provider,
        static_prefix,
        turn_texts,
        max_live_turns,
        idle_secs,
    )
}

#[tauri::command]
pub fn ctx_share_put(
    key: String,
    content: String,
    scope: Option<String>,
    scope_id: Option<String>,
    agent: Option<String>,
) -> Result<Value, String> {
    let engine = open_engine()?;
    share_put_with_engine(&engine, key, content, scope, scope_id, agent)
}

#[tauri::command]
pub fn ctx_share_get(
    key: String,
    scope: Option<String>,
    scope_id: Option<String>,
    full: Option<bool>,
) -> Result<Value, String> {
    let engine = open_engine()?;
    share_get_with_engine(&engine, key, scope, scope_id, full)
}

#[tauri::command]
pub fn ctx_ccr_retrieve(
    hash: String,
    lines: Option<String>,
    search: Option<String>,
) -> Result<Value, String> {
    let engine = open_engine()?;
    ccr_retrieve_with_engine(&engine, hash, lines, search)
}

#[tauri::command]
pub async fn ctx_read_compact(
    path: String,
    mode: Option<String>,
    start_line: Option<usize>,
    end_line: Option<usize>,
    workspace_id: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        let root = match workspace_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(id) => Some(resolve_workspace_root_dir(Some(id))?),
            None => None,
        };
        read_compact_with_engine_opts(
            &engine,
            path,
            mode,
            start_line,
            end_line,
            root.as_deref(),
        )
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn ctx_search(
    query: String,
    path: Option<String>,
    kind: Option<String>,
    limit: Option<usize>,
    workspace_id: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = resolve_workspace_root_dir(workspace_id.as_deref())?;
        search_in_root(&root, &query, path.as_deref(), kind.as_deref(), limit)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn ctx_project_pulse(
    workspace_id: Option<String>,
    max_tokens: Option<usize>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        let root = resolve_workspace_root_dir(workspace_id.as_deref())?;
        let scope_id = workspace_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("default");
        project_pulse_in_root(&engine, &root, scope_id, max_tokens)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

fn validate_ctx_exec_filter_tokens(raw_filter: &str) -> Result<Vec<String>, String> {
    let trimmed = raw_filter.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    if trimmed.len() > 200 {
        return Err("targetFilter excede el máximo de 200 caracteres.".to_string());
    }
    const FORBIDDEN: &[char] = &[
        ';', '|', '&', '$', '`', '>', '<', '\n', '\r', '(', ')', '{', '}', '"', '\'', '*', '?',
    ];
    if trimmed.chars().any(|c| FORBIDDEN.contains(&c)) {
        return Err("targetFilter contiene caracteres de shell no permitidos.".to_string());
    }
    let mut tokens = Vec::new();
    for tok in trimmed.split_whitespace() {
        if tok.contains("..") || tok.starts_with('-') {
            return Err("targetFilter contiene flags o rutas no permitidas.".to_string());
        }
        if !tok
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '/' | ':' | '-'))
        {
            return Err("targetFilter contiene tokens inválidos.".to_string());
        }
        tokens.push(tok.to_string());
    }
    if tokens.len() > 8 {
        return Err("targetFilter admite como máximo 8 argumentos.".to_string());
    }
    Ok(tokens)
}

fn parse_ctx_exec_counts(output: &str) -> (Option<u64>, Option<u64>) {
    let mut passed: Option<u64> = None;
    let mut failed: Option<u64> = None;
    for line in output.lines() {
        let lower = line.to_ascii_lowercase();
        if lower.contains("test result:") {
            // Rust cargo test: "test result: ok. 12 passed; 0 failed;"
            for segment in lower.split(';') {
                let words: Vec<&str> = segment.split_whitespace().collect();
                for pair in words.windows(2) {
                    if let Ok(num) = pair[0].parse::<u64>() {
                        if pair[1].starts_with("passed") {
                            passed = Some(passed.unwrap_or(0) + num);
                        } else if pair[1].starts_with("failed") {
                            failed = Some(failed.unwrap_or(0) + num);
                        }
                    }
                }
            }
        } else if lower.contains("tests ") && lower.contains("passed") {
            // Vitest summary: "Tests  14 passed (14)" or "Tests  1 failed | 13 passed (14)"
            let words: Vec<&str> = lower.split_whitespace().collect();
            for pair in words.windows(2) {
                if let Ok(num) = pair[0].parse::<u64>() {
                    if pair[1].starts_with("passed") {
                        passed = Some(num);
                    } else if pair[1].starts_with("failed") {
                        failed = Some(num);
                    }
                }
            }
        }
    }
    (passed, failed)
}

pub(crate) fn ctx_exec_in_root(
    engine: &ContextEngine,
    req: &Value,
    root: &std::path::Path,
) -> Result<Value, String> {
    let preset = req
        .get("preset")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "preset es obligatorio para ctx_exec.".to_string())?;
    let raw_filter = req
        .get("targetFilter")
        .or_else(|| req.get("target_filter"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let filter_tokens = validate_ctx_exec_filter_tokens(raw_filter)?;

    let mut args: Vec<String> = Vec::new();
    let program: &str = match preset {
        "tsc" => {
            if !filter_tokens.is_empty() {
                return Err("El preset tsc no admite targetFilter.".to_string());
            }
            args.extend(["tsc", "--noEmit"].into_iter().map(ToString::to_string));
            if cfg!(windows) { "npx.cmd" } else { "npx" }
        }
        "vitest" => {
            args.extend(["vitest", "run"].into_iter().map(ToString::to_string));
            args.extend(filter_tokens);
            if cfg!(windows) { "npx.cmd" } else { "npx" }
        }
        "cargo_check" => {
            if !filter_tokens.is_empty() {
                return Err("El preset cargo_check no admite targetFilter.".to_string());
            }
            args.extend(
                ["check", "--manifest-path", "src-tauri/Cargo.toml", "--bins"]
                    .into_iter()
                    .map(ToString::to_string),
            );
            "cargo"
        }
        "cargo_test" => {
            args.extend(
                ["test", "--manifest-path", "src-tauri/Cargo.toml", "--bin", "kite-code"]
                    .into_iter()
                    .map(ToString::to_string),
            );
            if !filter_tokens.is_empty() {
                args.push("--".to_string());
                args.extend(filter_tokens);
            }
            "cargo"
        }
        "sanitizer" => {
            if !filter_tokens.is_empty() {
                return Err("El preset sanitizer no admite targetFilter.".to_string());
            }
            args.extend(
                [".kite/sanitizer/audit-references.mjs", "--check"]
                    .into_iter()
                    .map(ToString::to_string),
            );
            "node"
        }
        "verify_ipc" => {
            if !filter_tokens.is_empty() {
                return Err("El preset verify_ipc no admite targetFilter.".to_string());
            }
            args.extend(["run", "verify:ipc"].into_iter().map(ToString::to_string));
            if cfg!(windows) { "npm.cmd" } else { "npm" }
        }
        "verify_design" => {
            if !filter_tokens.is_empty() {
                return Err("El preset verify_design no admite targetFilter.".to_string());
            }
            args.extend(["run", "verify:design"].into_iter().map(ToString::to_string));
            if cfg!(windows) { "npm.cmd" } else { "npm" }
        }
        other => {
            return Err(format!("Preset no permitido en ctx_exec: {other}"));
        }
    };

    let arg_refs: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = crate::hidden_exec::run_in_dir(
        std::path::Path::new(program),
        &arg_refs,
        Some(root),
        std::time::Duration::from_secs(60),
    )
    .map_err(|e| format!("No se pudo ejecutar '{preset}': {e}"))?;

    let stdout = out.stdout_lossy();
    let stderr = out.stderr_lossy();
    let combined = [stdout.trim(), stderr.trim()]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>()
        .join("\n");
    let ccr_input = if combined.is_empty() {
        format!("{program} {}", args.join(" "))
    } else {
        combined.clone()
    };
    let ccr_put = engine
        .share_put_with_telemetry(
            ContextScope::Session,
            DEFAULT_VOICE_SESSION_ID,
            &format!("check:{preset}"),
            &ccr_input,
            DEFAULT_VOICE_AGENT,
            DEFAULT_VOICE_PROVIDER,
            None,
            DEFAULT_VOICE_SESSION_ID,
            DEFAULT_VOICE_MODEL,
        )
        .map_err(|e| e.to_string())?;
    let (passed, failed) = parse_ctx_exec_counts(&combined);
    let exit_code = out.code.unwrap_or(-1);
    let ok = !out.timed_out && out.success();

    Ok(json!({
        "ok": ok,
        "preset": preset,
        "exitCode": exit_code,
        "timedOut": out.timed_out,
        "passed": passed,
        "failed": failed,
        "output": truncate_chars(&combined, 4_000),
        "stdout": truncate_chars(&stdout, 2_000),
        "stderr": truncate_chars(&stderr, 2_000),
        "ccrHash": ccr_put.ccr_hash,
    }))
}

#[tauri::command]
pub async fn ctx_exec(request: Option<Value>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        let req = request
            .as_ref()
            .and_then(|v| v.get("request"))
            .or(request.as_ref())
            .cloned()
            .unwrap_or_else(|| json!({}));
        let ws_id = req
            .get("workspaceId")
            .or_else(|| req.get("workspace_id"))
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let root = resolve_workspace_root_dir(ws_id)?;
        ctx_exec_in_root(&engine, &req, &root)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

fn resolve_project_memory_key(cwd: Option<&str>, project_key: Option<&str>) -> String {
    if let Some(pk) = project_key.map(str::trim).filter(|s| !s.is_empty()) {
        return kite_ctx::normalize_project_slug(pk);
    }
    if let Some(dir) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        let candidate = std::path::Path::new(dir);
        if candidate.is_dir() {
            return derive_project_key(candidate);
        }
        if let Ok(resolved) = resolve_workspace_root_dir(Some(dir)) {
            return derive_project_key(&resolved);
        }
        return derive_project_key(candidate);
    }
    resolve_workspace_root_dir(None)
        .map(|p| derive_project_key(&p))
        .unwrap_or_else(|_| "default-workspace".to_string())
}

fn resolve_optional_expected_project_key(
    cwd: Option<&str>,
    project_key: Option<&str>,
) -> Option<String> {
    let has_cwd = cwd.is_some_and(|s| !s.trim().is_empty());
    let has_pk = project_key.is_some_and(|s| !s.trim().is_empty());
    if has_cwd || has_pk {
        Some(resolve_project_memory_key(cwd, project_key))
    } else {
        None
    }
}

pub(crate) fn project_memory_context_with_engine(
    engine: &ContextEngine,
    cwd: Option<String>,
    project_key: Option<String>,
    max_chars: Option<usize>,
) -> Result<Value, String> {
    let pk = resolve_project_memory_key(cwd.as_deref(), project_key.as_deref());
    let budget = max_chars.unwrap_or(4_000).min(32_000);
    let pm = engine.project_memory();
    let digest = pm.get_project_context(&pk, budget).map_err(|e| e.to_string())?;
    let stats = pm
        .get_project_stats(&pk, now_unix_secs())
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "projectKey": digest.project_key,
        "markdown": digest.markdown,
        "entryCount": digest.entry_count,
        "needsReviewCount": digest.needs_review_count,
        "charCount": digest.char_count,
        "stats": stats,
    }))
}

pub(crate) fn project_memory_search_with_engine(
    engine: &ContextEngine,
    cwd: Option<String>,
    project_key: Option<String>,
    query: Option<String>,
    obs_type: Option<String>,
    status: Option<String>,
    include_superseded: Option<bool>,
    limit: Option<usize>,
) -> Result<Value, String> {
    let pk = resolve_project_memory_key(cwd.as_deref(), project_key.as_deref());
    let capped = limit.unwrap_or(50).clamp(1, 500);
    let pm = engine.project_memory();
    let items = pm
        .search_observations(
            &pk,
            query.as_deref(),
            obs_type.as_deref(),
            status.as_deref(),
            include_superseded.unwrap_or(false),
            capped,
        )
        .map_err(|e| e.to_string())?;
    let stats = pm
        .get_project_stats(&pk, now_unix_secs())
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "projectKey": pk,
        "count": items.len(),
        "observations": items,
        "stats": stats,
    }))
}

pub(crate) fn project_memory_get_with_engine(
    engine: &ContextEngine,
    id: i64,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    let expected_pk = resolve_optional_expected_project_key(cwd.as_deref(), project_key.as_deref());
    let detail = engine
        .project_memory()
        .get_observation_for_project(id, expected_pk.as_deref())
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("Project memory observation {id} not found."))?;
    serde_json::to_value(detail).map_err(|e| format!("Failed to serialize observation detail: {e}"))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn project_memory_save_with_engine(
    engine: &ContextEngine,
    cwd: Option<String>,
    project_key: Option<String>,
    title: String,
    content: String,
    obs_type: String,
    topic_key: Option<String>,
    scope: Option<String>,
    source_ref: Option<String>,
    source_agent: Option<String>,
    pinned: Option<bool>,
) -> Result<Value, String> {
    let pk = resolve_project_memory_key(cwd.as_deref(), project_key.as_deref());
    let resolved_scope = scope
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("project")
        .to_string();
    let outcome = engine
        .project_memory()
        .save_observation(SaveObservationInput {
            project_key: pk,
            scope: resolved_scope,
            obs_type,
            topic_key,
            title,
            content,
            source_kind: "manual".to_string(),
            source_ref: source_ref.unwrap_or_default(),
            source_agent,
            session_id: None,
            pinned: pinned.unwrap_or(false),
            status: None,
        })
        .map_err(|e| e.to_string())?;
    serde_json::to_value(outcome).map_err(|e| format!("Failed to serialize save outcome: {e}"))
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn project_memory_relate_with_engine(
    engine: &ContextEngine,
    source_id: i64,
    target_id: i64,
    relation: String,
    reason: Option<String>,
    evidence: Option<String>,
    confidence: Option<f64>,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    let expected_pk = resolve_optional_expected_project_key(cwd.as_deref(), project_key.as_deref());
    let rel = engine
        .project_memory()
        .add_relation_for_project(
            source_id,
            target_id,
            &relation,
            reason.as_deref().unwrap_or(""),
            evidence.as_deref().unwrap_or(""),
            confidence.unwrap_or(1.0),
            "confirmed",
            expected_pk.as_deref(),
        )
        .map_err(|e| e.to_string())?;
    serde_json::to_value(rel).map_err(|e| format!("Failed to serialize memory relation: {e}"))
}

pub(crate) fn project_memory_pin_with_engine(
    engine: &ContextEngine,
    id: i64,
    pinned: bool,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    let expected_pk = resolve_optional_expected_project_key(cwd.as_deref(), project_key.as_deref());
    let updated = engine
        .project_memory()
        .pin_observation_for_project(id, pinned, expected_pk.as_deref())
        .map_err(|e| e.to_string())?;
    if !updated {
        return Err(format!("Project memory observation {id} not found."));
    }
    Ok(json!({
        "ok": true,
        "id": id,
        "pinned": pinned,
    }))
}

pub(crate) fn project_memory_review_list_with_engine(
    engine: &ContextEngine,
    cwd: Option<String>,
    project_key: Option<String>,
    limit: Option<usize>,
) -> Result<Value, String> {
    let pk = resolve_project_memory_key(cwd.as_deref(), project_key.as_deref());
    let capped = limit.unwrap_or(50).clamp(1, 500);
    let items = engine
        .project_memory()
        .list_review_queue(&pk, now_unix_secs(), capped)
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "projectKey": pk,
        "count": items.len(),
        "observations": items,
    }))
}

pub(crate) fn project_memory_mark_reviewed_with_engine(
    engine: &ContextEngine,
    id: i64,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    let expected_pk = resolve_optional_expected_project_key(cwd.as_deref(), project_key.as_deref());
    let updated = engine
        .project_memory()
        .mark_reviewed_for_project(id, expected_pk.as_deref())
        .map_err(|e| e.to_string())?;
    if !updated {
        return Err(format!("Project memory observation {id} not found."));
    }
    Ok(json!({
        "ok": true,
        "id": id,
    }))
}

pub(crate) fn project_memory_sync_odds_with_engine(
    engine: &ContextEngine,
    cwd: Option<String>,
    force: Option<bool>,
) -> Result<Value, String> {
    let root = match cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let candidate = std::path::PathBuf::from(raw);
            if candidate.is_dir() {
                std::fs::canonicalize(&candidate).unwrap_or(candidate)
            } else {
                resolve_workspace_root_dir(Some(raw))?
            }
        }
        None => resolve_workspace_root_dir(None)?,
    };
    if force.unwrap_or(false) {
        let project_key = derive_project_key(&root);
        let _ = engine
            .project_memory()
            .prune_sync_fingerprints(&project_key, &[]);
    }
    let report = crate::agent_mind::learning::sync_odd_corpus_to_project_memory_at(&root, engine)
        .map_err(|err| format!("{err:?}"))?;
    serde_json::to_value(report).map_err(|e| format!("Failed to serialize ODD sync report: {e}"))
}

pub(crate) fn project_memory_import_db_with_engine(
    engine: &ContextEngine,
    db_path: String,
    cwd: Option<String>,
    project_key: Option<String>,
    source_project: Option<String>,
) -> Result<Value, String> {
    let trimmed = db_path.trim();
    if trimmed.is_empty() {
        return Err("Database path cannot be empty.".to_string());
    }
    let path = std::path::Path::new(trimmed);
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| format!("Cannot inspect database file '{trimmed}': {e}"))?;
    if meta.file_type().is_symlink() {
        return Err("Refusing to import a symlinked SQLite database.".to_string());
    }
    if !meta.is_file() {
        return Err("Database path must point to an existing regular file.".to_string());
    }
    let valid_ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| matches!(ext.as_str(), "db" | "sqlite" | "sqlite3"));
    if !valid_ext {
        return Err("Database file must have a .db, .sqlite, or .sqlite3 extension.".to_string());
    }
    for suffix in ["-wal", "-shm"] {
        let sidecar = std::path::PathBuf::from(format!("{trimmed}{suffix}"));
        if std::fs::symlink_metadata(&sidecar).is_ok_and(|m| m.file_type().is_symlink()) {
            return Err(format!(
                "Refusing to import SQLite database with symlinked {suffix} sidecar."
            ));
        }
    }
    let pk = resolve_project_memory_key(cwd.as_deref(), project_key.as_deref());
    let report = engine
        .project_memory()
        .import_external_memory_db(path, &pk, source_project.as_deref())
        .map_err(|e| e.to_string())?;
    Ok(json!({
        "projectKey": pk,
        "importedObservations": report.imported_observations,
        "skippedObservations": report.skipped_observations,
        "importedSessions": report.imported_sessions,
        "importedRelations": report.imported_relations,
        "redactedCount": report.redacted_count,
    }))
}

#[tauri::command]
pub async fn project_memory_context(
    cwd: Option<String>,
    project_key: Option<String>,
    max_chars: Option<usize>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_context_with_engine(&engine, cwd, project_key, max_chars)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_search(
    cwd: Option<String>,
    project_key: Option<String>,
    query: Option<String>,
    obs_type: Option<String>,
    status: Option<String>,
    include_superseded: Option<bool>,
    limit: Option<usize>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_search_with_engine(
            &engine,
            cwd,
            project_key,
            query,
            obs_type,
            status,
            include_superseded,
            limit,
        )
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_get(
    id: i64,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_get_with_engine(&engine, id, cwd, project_key)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_memory_save(
    cwd: Option<String>,
    project_key: Option<String>,
    title: String,
    content: String,
    obs_type: String,
    topic_key: Option<String>,
    scope: Option<String>,
    source_ref: Option<String>,
    source_agent: Option<String>,
    pinned: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_save_with_engine(
            &engine,
            cwd,
            project_key,
            title,
            content,
            obs_type,
            topic_key,
            scope,
            source_ref,
            source_agent,
            pinned,
        )
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn project_memory_relate(
    source_id: i64,
    target_id: i64,
    relation: String,
    reason: Option<String>,
    evidence: Option<String>,
    confidence: Option<f64>,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_relate_with_engine(
            &engine,
            source_id,
            target_id,
            relation,
            reason,
            evidence,
            confidence,
            cwd,
            project_key,
        )
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_pin(
    id: i64,
    pinned: bool,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_pin_with_engine(&engine, id, pinned, cwd, project_key)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_review_list(
    cwd: Option<String>,
    project_key: Option<String>,
    limit: Option<usize>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_review_list_with_engine(&engine, cwd, project_key, limit)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_mark_reviewed(
    id: i64,
    cwd: Option<String>,
    project_key: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_mark_reviewed_with_engine(&engine, id, cwd, project_key)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_sync_odds(
    cwd: Option<String>,
    force: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_sync_odds_with_engine(&engine, cwd, force)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[tauri::command]
pub async fn project_memory_import_db(
    db_path: String,
    cwd: Option<String>,
    project_key: Option<String>,
    source_project: Option<String>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        project_memory_import_db_with_engine(&engine, db_path, cwd, project_key, source_project)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

fn confine_line_range_spec(root: &std::path::Path, spec: &str) -> Result<String, String> {
    let trimmed = spec.trim();
    let Some((raw_path, range_part)) = trimmed.rsplit_once(':') else {
        return Err(format!("invalid lineRange '{spec}' (expected path:start-end)"));
    };
    let range_trimmed = range_part.trim();
    if range_trimmed.is_empty()
        || !range_trimmed
            .chars()
            .all(|c| c.is_ascii_digit() || matches!(c, '-' | ','))
    {
        return Err(format!("invalid lineRange '{spec}' (expected path:start-end)"));
    }
    let confined = resolve_confined_path(root, Some(raw_path))?;
    Ok(format!("{}:{}", confined.to_string_lossy(), range_trimmed))
}

pub(crate) fn outline_slices_with_engine(
    engine: &ContextEngine,
    workspace_root: &std::path::Path,
    paths: Option<Vec<String>>,
    slices: Option<Vec<Value>>,
    line_ranges: Option<Vec<String>>,
    max_bytes: Option<usize>,
    fresh: Option<bool>,
) -> Result<Value, String> {
    use kite_ctx::tools::outline_slices::{
        execute_outline, execute_read_slices, FileSliceSpec, OutlineRequest, ReadSlicesRequest,
    };

    let canon_root = std::fs::canonicalize(workspace_root)
        .map_err(|e| format!("Raíz de workspace inválida: {e}"))?;
    let cwd = Some(canon_root.to_string_lossy().into_owned());

    let mut confined_paths = Vec::new();
    for raw_path in paths.unwrap_or_default() {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            continue;
        }
        let confined = resolve_confined_path(&canon_root, Some(trimmed))?;
        confined_paths.push(confined.to_string_lossy().into_owned());
    }

    let mut confined_slices = Vec::new();
    for raw_slice in slices.unwrap_or_default() {
        let mut spec: FileSliceSpec = serde_json::from_value(raw_slice)
            .map_err(|e| format!("invalid slice spec: {e}"))?;
        let confined = resolve_confined_path(&canon_root, Some(&spec.path))?;
        spec.path = confined.to_string_lossy().into_owned();
        confined_slices.push(spec);
    }

    let mut confined_line_ranges = Vec::new();
    for raw_range in line_ranges.unwrap_or_default() {
        let trimmed = raw_range.trim();
        if trimmed.is_empty() {
            continue;
        }
        confined_line_ranges.push(confine_line_range_spec(&canon_root, trimmed)?);
    }

    if confined_paths.is_empty() && confined_slices.is_empty() && confined_line_ranges.is_empty() {
        return Err("At least one path, slice, or lineRange is required".to_string());
    }

    let response = if confined_slices.is_empty() && confined_line_ranges.is_empty() {
        execute_outline(
            Some(engine),
            &OutlineRequest {
                cwd,
                paths: confined_paths,
                max_bytes,
                fresh,
                session_id: Some(DEFAULT_VOICE_SESSION_ID.to_string()),
                agent: Some(DEFAULT_VOICE_AGENT.to_string()),
                provider: Some(DEFAULT_VOICE_PROVIDER.to_string()),
                model: Some(DEFAULT_VOICE_MODEL.to_string()),
                skip_read_cache_dedup: false,
            },
        )
    } else {
        execute_read_slices(
            Some(engine),
            &ReadSlicesRequest {
                cwd,
                outlines: if confined_paths.is_empty() {
                    None
                } else {
                    Some(confined_paths)
                },
                slices: if confined_slices.is_empty() {
                    None
                } else {
                    Some(confined_slices)
                },
                line_ranges: if confined_line_ranges.is_empty() {
                    None
                } else {
                    Some(confined_line_ranges)
                },
                max_bytes,
                fresh,
                session_id: Some(DEFAULT_VOICE_SESSION_ID.to_string()),
                agent: Some(DEFAULT_VOICE_AGENT.to_string()),
                provider: Some(DEFAULT_VOICE_PROVIDER.to_string()),
                model: Some(DEFAULT_VOICE_MODEL.to_string()),
                skip_read_cache_dedup: false,
            },
        )
    };

    Ok(json!({
        "text": response.text,
        "filesProcessed": response.files_processed,
        "cacheHits": response.cache_hits,
        "diffDeltas": response.diff_deltas,
        "rawBytes": response.raw_bytes,
        "deliveredBytes": response.delivered_bytes,
        "elapsedMs": response.elapsed_ms,
    }))
}

#[tauri::command]
pub async fn ctx_outline_slices(
    paths: Option<Vec<String>>,
    slices: Option<Vec<Value>>,
    line_ranges: Option<Vec<String>>,
    max_bytes: Option<usize>,
    workspace_id: Option<String>,
    fresh: Option<bool>,
) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let engine = open_engine()?;
        let root = resolve_workspace_root_dir(workspace_id.as_deref())?;
        outline_slices_with_engine(&engine, &root, paths, slices, line_ranges, max_bytes, fresh)
    })
    .await
    .map_err(|err| format!("ctx_bridge task join error: {err}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn voice_pack_and_kv_plan_commands_return_expected_contracts() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let big = format!(
            "HEAD: active branch feat/response-thread\n{}\nTAIL: all checks pending",
            "status detail repeated\n".repeat(120)
        );
        let packed = pack_voice_context_with_engine(&engine, big, None).unwrap();
        assert!(packed["compressedTokens"].as_u64().unwrap() < 250);
        assert!(packed["originalTokens"].as_u64().unwrap() > packed["compressedTokens"].as_u64().unwrap());

        let dirty_plan = kv_plan_with_engine(
            &engine,
            "anthropic".to_string(),
            "You are Argos. Updated hace 5s.".to_string(),
            (0..8).map(|i| format!("turn {i}")).collect(),
            Some(4),
            Some(10),
        )
        .unwrap();
        assert_eq!(dirty_plan["staticPrefixClean"], false);
        assert_eq!(dirty_plan["volatileFindings"].as_array().unwrap().len(), 1);
        assert_eq!(dirty_plan["frozenTurnCount"], 4);
        assert_eq!(dirty_plan["liveStartIndex"], 4);
        assert_eq!(dirty_plan["allowCompaction"], true);
    }

    #[test]
    fn share_ccr_and_read_compact_round_trip() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let raw_lines: String = (1..=30).map(|i| format!("finding line {i}\n")).collect();
        let put = share_put_with_engine(
            &engine,
            "finding:child-1".to_string(),
            raw_lines.clone(),
            Some("session".to_string()),
            Some("voice-thread-1".to_string()),
            Some("Argos".to_string()),
        )
        .unwrap();
        let ccr_hash = put["ccrHash"].as_str().unwrap().to_string();

        let got = share_get_with_engine(
            &engine,
            "finding:child-1".to_string(),
            Some("session".to_string()),
            Some("voice-thread-1".to_string()),
            Some(true),
        )
        .unwrap();
        assert_eq!(got["found"], true);
        assert_eq!(got["content"], raw_lines);

        let ccr = ccr_retrieve_with_engine(
            &engine,
            ccr_hash,
            Some("2-4".to_string()),
            None,
        )
        .unwrap();
        assert_eq!(ccr["returnedLines"], 3);

        let tmp = std::env::temp_dir().join(format!("kite_ctx_bridge_test_{}.rs", std::process::id()));
        std::fs::write(&tmp, "pub fn greet() -> &'static str {\n    \"hola\"\n}\n").unwrap();
        let read = read_compact_with_engine(
            &engine,
            tmp.to_string_lossy().into_owned(),
            Some("signatures".to_string()),
        )
        .unwrap();
        let _ = std::fs::remove_file(&tmp);
        assert_eq!(read["mode"], "signatures");
        assert!(read["content"].as_str().unwrap().contains("pub fn greet"));
    }

    #[test]
    fn ctx_read_compact_supports_line_ranges_and_workspace_confinement() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let base = std::env::temp_dir().join(format!("kite_ctx_lines_{}", std::process::id()));
        let ws = base.join("ws");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(ws.join("src")).unwrap();
        let outside = base.join("secret.txt");
        std::fs::write(&outside, "top-secret-outside\n").unwrap();

        let body: String = (1..=30).map(|i| format!("line_num_{i}\n")).collect();
        std::fs::write(ws.join("src").join("sample.rs"), body).unwrap();

        let ranged = read_compact_with_engine_opts(
            &engine,
            "src/sample.rs".to_string(),
            Some("lines".to_string()),
            Some(10),
            Some(12),
            Some(&ws),
        )
        .unwrap();
        let text = ranged["content"].as_str().unwrap();
        assert!(text.contains("line_num_10"));
        assert!(text.contains("line_num_12"));
        assert!(!text.contains("line_num_13"));

        let escape = read_compact_with_engine_opts(
            &engine,
            "../secret.txt".to_string(),
            Some("full".to_string()),
            None,
            None,
            Some(&ws),
        );
        assert!(escape.is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ctx_search_prioritizes_declarations_skips_ignored_and_jails_traversal() {
        let base = std::env::temp_dir().join(format!("kite_ctx_search_{}", std::process::id()));
        let ws = base.join("ws");
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(ws.join("src")).unwrap();
        std::fs::create_dir_all(ws.join("node_modules").join("dep")).unwrap();
        std::fs::write(base.join("outside.rs"), "pub fn tiered_target() {}\n").unwrap();
        std::fs::write(
            ws.join("node_modules").join("dep").join("index.js"),
            "export function tiered_target() {}\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("src").join("caller.ts"),
            "const x = tiered_target();\n",
        )
        .unwrap();
        std::fs::write(
            ws.join("src").join("lib.rs"),
            "// comment tiered_target\npub fn tiered_target() -> bool { true }\n",
        )
        .unwrap();

        let sym = search_in_root(&ws, "tiered_target", None, Some("symbol"), Some(10)).unwrap();
        let matches = sym["matches"].as_array().unwrap();
        assert!(!matches.is_empty());
        assert_eq!(matches[0]["path"], "src/lib.rs");
        assert_eq!(matches[0]["isSymbol"], true);
        assert!(!matches
            .iter()
            .any(|m| m["path"].as_str().unwrap().contains("node_modules")));

        let file_search = search_in_root(&ws, "caller.ts", None, Some("files"), Some(5)).unwrap();
        assert_eq!(file_search["matches"][0]["path"], "src/caller.ts");

        let traversal = search_in_root(&ws, "tiered_target", Some(".."), None, None);
        assert!(traversal.is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn ctx_project_pulse_caps_tokens_and_summarizes_odd_git_dirty_and_shared_keys() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let ws = std::env::temp_dir().join(format!("kite_ctx_pulse_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&ws);
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::create_dir_all(ws.join("src").join("a")).unwrap();
        std::fs::create_dir_all(ws.join("src").join("b")).unwrap();
        std::fs::create_dir_all(ws.join("src").join("c")).unwrap();
        std::fs::create_dir_all(ws.join("src").join("d")).unwrap();
        std::fs::create_dir_all(ws.join("src").join("e")).unwrap();

        let _ = crate::hidden_exec::run_in_dir(
            std::path::Path::new("git"),
            &["init"],
            Some(&ws),
            std::time::Duration::from_secs(3),
        );
        let _ = crate::hidden_exec::run_in_dir(
            std::path::Path::new("git"),
            &["config", "user.email", "test@kite.local"],
            Some(&ws),
            std::time::Duration::from_secs(2),
        );
        let _ = crate::hidden_exec::run_in_dir(
            std::path::Path::new("git"),
            &["config", "user.name", "Kite Test"],
            Some(&ws),
            std::time::Duration::from_secs(2),
        );
        std::fs::write(ws.join("README.md"), "# test\n").unwrap();
        let _ = crate::hidden_exec::run_in_dir(
            std::path::Path::new("git"),
            &["add", "README.md"],
            Some(&ws),
            std::time::Duration::from_secs(2),
        );
        let _ = crate::hidden_exec::run_in_dir(
            std::path::Path::new("git"),
            &["commit", "-m", "feat: init pulse fixture"],
            Some(&ws),
            std::time::Duration::from_secs(2),
        );

        std::fs::write(
            ws.join("odd").join("tasks").join("pulse-feature.md"),
            "## Tasks\n- [x] T0 done\n- [x] T1 done\n- [ ] T2 pending\n",
        )
        .unwrap();
        std::fs::write(ws.join("src").join("a").join("f1.ts"), "1").unwrap();
        std::fs::write(ws.join("src").join("a").join("f2.ts"), "2").unwrap();
        std::fs::write(ws.join("src").join("b").join("f1.ts"), "1").unwrap();
        std::fs::write(ws.join("src").join("c").join("f1.ts"), "1").unwrap();
        std::fs::write(ws.join("src").join("d").join("f1.ts"), "1").unwrap();
        std::fs::write(ws.join("src").join("e").join("f1.ts"), "1").unwrap();

        share_put_with_engine(
            &engine,
            "handoff:t1".to_string(),
            "Summary for project handoff".to_string(),
            Some("project".to_string()),
            Some("ws-pulse".to_string()),
            Some("Argos".to_string()),
        )
        .unwrap();

        let pulse = project_pulse_in_root(&engine, &ws, "ws-pulse", Some(200)).unwrap();
        assert!(pulse["tokenCount"].as_u64().unwrap() <= 200);
        assert_eq!(pulse["oddSpecs"][0]["slug"], "pulse-feature");
        assert_eq!(pulse["oddSpecs"][0]["done"], 2);
        assert_eq!(pulse["oddSpecs"][0]["total"], 3);
        assert!(pulse["dirtyDirs"].as_array().unwrap().len() <= 4);
        assert!(!pulse["recentCommits"].as_array().unwrap().is_empty());
        assert!(pulse["sharedKeys"]
            .as_array()
            .unwrap()
            .iter()
            .any(|k| k.as_str() == Some("handoff:t1")));

        let _ = std::fs::remove_dir_all(&ws);
    }

    #[test]
    fn ctx_exec_rejects_unknown_presets_disallowed_filters_and_shell_metacharacters() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let ws = std::env::temp_dir().join(format!(
            "kite_ctx_exec_guard_{}_{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(&ws).unwrap();
        struct WsGuard(std::path::PathBuf);
        impl Drop for WsGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _ws_guard = WsGuard(ws.clone());

        assert!(ctx_exec_in_root(&engine, &json!({}), &ws).is_err());
        assert!(ctx_exec_in_root(&engine, &json!({ "preset": "   " }), &ws).is_err());

        for bad_preset in [
            "bash",
            "sh",
            "cmd",
            "powershell",
            "echo",
            "rm",
            "node",
            "cargo",
            "tsc --noEmit",
        ] {
            let err = ctx_exec_in_root(&engine, &json!({ "preset": bad_preset }), &ws)
                .expect_err(&format!("expected unknown preset '{bad_preset}' to be rejected"));
            assert!(
                err.contains("Preset no permitido"),
                "unexpected error for '{bad_preset}': {err}"
            );
        }

        for no_filter_preset in [
            "tsc",
            "cargo_check",
            "sanitizer",
            "verify_ipc",
            "verify_design",
        ] {
            let err = ctx_exec_in_root(
                &engine,
                &json!({ "preset": no_filter_preset, "targetFilter": "src/app.ts" }),
                &ws,
            )
            .expect_err(&format!(
                "expected preset '{no_filter_preset}' to reject targetFilter"
            ));
            assert!(err.contains("no admite targetFilter"), "got: {err}");
        }

        let too_long = "a".repeat(201);
        let forbidden_filters = [
            "foo && whoami",
            "foo || id",
            "foo; ls",
            "foo | cat",
            "foo`id`",
            "$(whoami)",
            "foo > out.txt",
            "foo < in.txt",
            "../secret",
            "src/../../etc/passwd",
            "--exec=evil",
            "-rf",
            "'quoted'",
            "\"quoted\"",
            "*.ts",
            "a?b",
            "(subshell)",
            "{brace}",
            "line1\nline2",
            too_long.as_str(),
            "a b c d e f g h i",
        ];

        for bad_filter in forbidden_filters {
            assert!(
                validate_ctx_exec_filter_tokens(bad_filter).is_err(),
                "expected validate_ctx_exec_filter_tokens to reject: {bad_filter:?}"
            );
            for preset in ["vitest", "cargo_test"] {
                assert!(
                    ctx_exec_in_root(
                        &engine,
                        &json!({ "preset": preset, "targetFilter": bad_filter }),
                        &ws,
                    )
                    .is_err(),
                    "expected ctx_exec_in_root('{preset}') to reject filter {bad_filter:?}"
                );
            }
        }

        assert_eq!(validate_ctx_exec_filter_tokens("   ").unwrap(), Vec::<String>::new());
        assert_eq!(
            validate_ctx_exec_filter_tokens(
                "src/lib/operator/voice/voiceSessionStore.test.ts agent_mind::tests"
            )
            .unwrap(),
            vec![
                "src/lib/operator/voice/voiceSessionStore.test.ts".to_string(),
                "agent_mind::tests".to_string(),
            ]
        );
    }

    #[test]
    fn ctx_exec_runs_allowlisted_preset_in_root_and_stores_ccr_with_counts() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let ws = std::env::temp_dir().join(format!(
            "kite_ctx_exec_run_{}_{}",
            std::process::id(),
            uuid::Uuid::new_v4().simple()
        ));
        let script_dir = ws.join(".kite").join("sanitizer");
        std::fs::create_dir_all(&script_dir).unwrap();
        struct WsGuard(std::path::PathBuf);
        impl Drop for WsGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _ws_guard = WsGuard(ws.clone());

        let script_path = script_dir.join("audit-references.mjs");
        std::fs::write(
            &script_path,
            "console.log('Tests  5 passed (5)');\nprocess.exit(0);\n",
        )
        .unwrap();

        let ok_res = ctx_exec_in_root(&engine, &json!({ "preset": "sanitizer" }), &ws)
            .expect("allowlisted sanitizer preset executes via node");
        assert_eq!(ok_res["ok"], json!(true));
        assert_eq!(ok_res["preset"], json!("sanitizer"));
        assert_eq!(ok_res["exitCode"], json!(0));
        assert_eq!(ok_res["timedOut"], json!(false));
        assert_eq!(ok_res["passed"], json!(5));
        assert_eq!(ok_res["failed"], Value::Null);
        let ccr_hash = ok_res["ccrHash"]
            .as_str()
            .expect("ccrHash present")
            .to_string();
        assert!(!ccr_hash.is_empty());

        let retrieved = ccr_retrieve_with_engine(&engine, ccr_hash, None, None)
            .expect("CCR output retrievable");
        assert!(retrieved["content"]
            .as_str()
            .unwrap()
            .contains("Tests  5 passed (5)"));

        std::fs::write(
            &script_path,
            "console.error('test result: FAILED. 3 passed; 1 failed; 0 ignored');\nprocess.exit(2);\n",
        )
        .unwrap();
        let fail_res = ctx_exec_in_root(&engine, &json!({ "preset": "sanitizer" }), &ws)
            .expect("failing preset returns structured result");
        assert_eq!(fail_res["ok"], json!(false));
        assert_eq!(fail_res["exitCode"], json!(2));
        assert_eq!(fail_res["passed"], json!(3));
        assert_eq!(fail_res["failed"], json!(1));
        assert!(fail_res["stderr"]
            .as_str()
            .unwrap()
            .contains("test result: FAILED"));

        assert_eq!(
            parse_ctx_exec_counts("Tests  2 failed | 14 passed (16)"),
            (Some(14), Some(2))
        );
        assert_eq!(
            parse_ctx_exec_counts("test result: ok. 12 passed; 0 failed; 0 ignored;"),
            (Some(12), Some(0))
        );
    }

    #[test]
    fn project_memory_bridge_crud_graph_review_and_import_guards() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let pk = Some("kite-bridge-test".to_string());

        let saved1 = project_memory_save_with_engine(
            &engine,
            None,
            pk.clone(),
            "Initial Architecture".to_string(),
            "Store logs in JSON".to_string(),
            "architecture".to_string(),
            Some("arch/logs".to_string()),
            None,
            None,
            Some("architect".to_string()),
            Some(false),
        )
        .unwrap();
        let id1 = saved1["observation"]["id"].as_i64().unwrap();
        assert_eq!(saved1["created"], true);

        let saved2 = project_memory_save_with_engine(
            &engine,
            None,
            pk.clone(),
            "Updated Storage".to_string(),
            "Use SQLite FTS5 store".to_string(),
            "decision".to_string(),
            Some("decision/storage".to_string()),
            None,
            Some("odd/tasks/storage.md".to_string()),
            Some("product-owner".to_string()),
            Some(true),
        )
        .unwrap();
        let id2 = saved2["observation"]["id"].as_i64().unwrap();

        let rel = project_memory_relate_with_engine(
            &engine,
            id2,
            id1,
            "supersedes".to_string(),
            Some("Replaced flat JSON".to_string()),
            Some("v6 schema".to_string()),
            Some(0.95),
            None,
            pk.clone(),
        )
        .unwrap();
        assert_eq!(rel["relation"], "supersedes");

        let active_search = project_memory_search_with_engine(
            &engine,
            None,
            pk.clone(),
            Some("SQLite".to_string()),
            None,
            None,
            Some(false),
            Some(10),
        )
        .unwrap();
        assert_eq!(active_search["count"], 1);
        assert_eq!(active_search["observations"][0]["id"], id2);

        let all_search = project_memory_search_with_engine(
            &engine,
            None,
            pk.clone(),
            None,
            None,
            None,
            Some(true),
            Some(10),
        )
        .unwrap();
        assert_eq!(all_search["count"], 2);

        let detail = project_memory_get_with_engine(&engine, id2, None, pk.clone()).unwrap();
        assert_eq!(detail["observation"]["id"], id2);
        assert_eq!(detail["relations"].as_array().unwrap().len(), 1);

        let pin_res = project_memory_pin_with_engine(&engine, id2, false, None, pk.clone()).unwrap();
        assert_eq!(pin_res["pinned"], false);
        let ctx = project_memory_context_with_engine(&engine, None, pk.clone(), Some(2000)).unwrap();
        assert!(ctx["markdown"].as_str().unwrap().contains("Updated Storage"));

        // Force review due via direct store update and verify review_list + mark_reviewed
        engine
            .store()
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE pm_observations SET review_after = 1, status = 'needs_review' WHERE id = ?1",
                    rusqlite::params![id2],
                )?;
                Ok(())
            })
            .unwrap();
        let queue = project_memory_review_list_with_engine(&engine, None, pk.clone(), Some(10)).unwrap();
        assert_eq!(queue["count"], 1);
        let marked = project_memory_mark_reviewed_with_engine(&engine, id2, None, pk.clone()).unwrap();
        assert_eq!(marked["ok"], true);
        let queue_after = project_memory_review_list_with_engine(&engine, None, pk.clone(), Some(10)).unwrap();
        assert_eq!(queue_after["count"], 0);

        // Cross-project ownership enforcement & project_key slug normalization
        assert_eq!(
            resolve_project_memory_key(None, Some("  Kite Bridge / Test  ")),
            "kite-bridge-test"
        );
        let other_pk = Some("other-project".to_string());
        let other_obs = project_memory_save_with_engine(
            &engine,
            None,
            other_pk.clone(),
            "Other Project".to_string(),
            "Isolated".to_string(),
            "note".to_string(),
            None,
            None,
            None,
            None,
            None,
        )
        .unwrap();
        let other_id = other_obs["observation"]["id"].as_i64().unwrap();
        assert!(project_memory_get_with_engine(&engine, id2, None, other_pk.clone()).is_err());
        assert!(project_memory_pin_with_engine(&engine, id2, true, None, other_pk.clone()).is_err());
        assert!(project_memory_mark_reviewed_with_engine(&engine, id2, None, other_pk.clone()).is_err());
        assert!(project_memory_relate_with_engine(
            &engine,
            id2,
            other_id,
            "related".to_string(),
            None,
            None,
            None,
            None,
            pk.clone(),
        )
        .is_err());
        assert!(project_memory_relate_with_engine(
            &engine,
            id2,
            other_id,
            "related".to_string(),
            None,
            None,
            None,
            None,
            None,
        )
        .is_err());

        // Import validation rejects directory and wrong extension, accepts valid .sqlite DB
        let base = std::env::temp_dir().join(format!("kite_pm_import_{}", uuid::Uuid::new_v4().simple()));
        std::fs::create_dir_all(&base).unwrap();
        struct DirGuard(std::path::PathBuf);
        impl Drop for DirGuard {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }
        let _guard = DirGuard(base.clone());

        assert!(project_memory_import_db_with_engine(
            &engine,
            base.to_string_lossy().into_owned(),
            None,
            pk.clone(),
            None,
        )
        .is_err());

        let txt_path = base.join("not_a_db.txt");
        std::fs::write(&txt_path, "nope").unwrap();
        assert!(project_memory_import_db_with_engine(
            &engine,
            txt_path.to_string_lossy().into_owned(),
            None,
            pk.clone(),
            None,
        )
        .is_err());

        let ext_db = base.join("external.sqlite");
        {
            let conn = rusqlite::Connection::open(&ext_db).unwrap();
            conn.execute_batch(
                "CREATE TABLE observations (
                    id INTEGER PRIMARY KEY,
                    sync_id TEXT,
                    project TEXT,
                    type TEXT,
                    title TEXT,
                    content TEXT
                );
                INSERT INTO observations (id, sync_id, project, type, title, content)
                VALUES (1, 'ext-sync-1', 'kite', 'lesson', 'External Tip', 'Token sk-abc1234567890 must be scrubbed');",
            )
            .unwrap();
        }
        let imported = project_memory_import_db_with_engine(
            &engine,
            ext_db.to_string_lossy().into_owned(),
            None,
            pk.clone(),
            Some("kite".to_string()),
        )
        .unwrap();
        assert_eq!(imported["importedObservations"], 1);
        assert_eq!(imported["redactedCount"], 1);

        // Symlinked -wal and -shm sidecar files must be rejected before opening SQLite
        let secret_target = base.join("sidecar_target.txt");
        std::fs::write(&secret_target, "secret").unwrap();
        for suffix in ["-wal", "-shm"] {
            let sidecar_db = base.join(format!("sidecar_{suffix}.sqlite"));
            std::fs::copy(&ext_db, &sidecar_db).unwrap();
            let sidecar_link = std::path::PathBuf::from(format!("{}{}", sidecar_db.display(), suffix));
            #[cfg(windows)]
            let link_res = std::os::windows::fs::symlink_file(&secret_target, &sidecar_link);
            #[cfg(unix)]
            let link_res = std::os::unix::fs::symlink(&secret_target, &sidecar_link);
            if link_res.is_ok() {
                let err = project_memory_import_db_with_engine(
                    &engine,
                    sidecar_db.to_string_lossy().into_owned(),
                    None,
                    pk.clone(),
                    Some("kite".to_string()),
                )
                .expect_err("symlinked SQLite sidecar must be rejected");
                assert!(err.contains("symlink"), "unexpected error: {err}");
            }
        }
    }

    #[test]
    fn outline_slices_batches_outlines_and_slices_and_rejects_traversal() {
        let engine = ContextEngine::open_in_memory().unwrap();
        let root = std::env::temp_dir().join(format!(
            "kite_ctx_outline_test_{}",
            uuid::Uuid::new_v4().simple()
        ));
        std::fs::create_dir_all(root.join("src")).unwrap();
        std::fs::write(
            root.join("src/a.rs"),
            "pub struct Alpha {\n    pub id: u32,\n}\n\npub fn run_alpha() -> u32 {\n    42\n}\n",
        )
        .unwrap();
        std::fs::write(
            root.join("src/b.rs"),
            "line1\nline2\nline3\nline4\nline5\n",
        )
        .unwrap();

        let outline_res = outline_slices_with_engine(
            &engine,
            &root,
            Some(vec!["src/a.rs".to_string()]),
            None,
            None,
            None,
            Some(true),
        )
        .unwrap();
        assert_eq!(outline_res["filesProcessed"], 1);
        assert!(outline_res["text"].as_str().unwrap().contains("Alpha"));

        let slice_res = outline_slices_with_engine(
            &engine,
            &root,
            Some(vec!["src/a.rs".to_string()]),
            Some(vec![json!({ "path": "src/b.rs", "ranges": [[2, 4]] })]),
            Some(vec!["src/b.rs:1-2".to_string()]),
            None,
            Some(true),
        )
        .unwrap();
        assert!(slice_res["filesProcessed"].as_u64().unwrap() >= 2);
        let text = slice_res["text"].as_str().unwrap();
        assert!(text.contains("Alpha"));
        assert!(text.contains("line2"));

        let traversal_path = outline_slices_with_engine(
            &engine,
            &root,
            Some(vec!["../outside.rs".to_string()]),
            None,
            None,
            None,
            None,
        );
        assert!(traversal_path.is_err());

        let traversal_range = outline_slices_with_engine(
            &engine,
            &root,
            None,
            None,
            Some(vec!["../outside.rs:1-5".to_string()]),
            None,
            None,
        );
        assert!(traversal_range.is_err());

        let _ = std::fs::remove_dir_all(&root);
    }
}
