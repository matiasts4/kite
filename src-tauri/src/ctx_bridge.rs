//! Tauri IPC bridge exposing `kite-ctx` voice context packing, KV cache planning,
//! shared inter-agent handoffs, CCR retrieval, and compact file reads.

use kite_ctx::{scan_volatile_tokens, sha256_hex, ContextEngine, ContextScope, ReadMode};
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
}
