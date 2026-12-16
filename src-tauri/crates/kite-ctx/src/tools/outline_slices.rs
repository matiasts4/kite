//! Batched multi-language symbol outlines and targeted line slices backed by `ReadCache`.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Instant;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::ledger::LedgerEventInput;
use crate::output_budget::{
    fit_sections_to_byte_budget, truncate_utf8_head_tail, DEFAULT_INLINE_MAX_BYTES,
    GENERAL_HEAD_RATIO,
};
use crate::read_cache::{extract_file_outline, ReadMode, DEFAULT_SESSION_READ_TTL_SECS};
use crate::store::now_unix_secs;
use crate::tokens::{estimate_tokens, sha256_hex};
use crate::ContextEngine;

const MAX_OUTLINE_PATHS: usize = 40;
const MAX_SLICE_SPECS: usize = 30;
const MIN_MAX_BYTES: usize = 1_000;

/// Request payload for `kite_outline` (batched structural symbol extraction).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct OutlineRequest {
    pub cwd: Option<String>,
    pub paths: Vec<String>,
    pub max_bytes: Option<usize>,
    pub fresh: Option<bool>,
    pub session_id: Option<String>,
    pub agent: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub skip_read_cache_dedup: bool,
}

/// Targeted line ranges (`[start, end]`, 1-based inclusive) within a single file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FileSliceSpec {
    pub path: String,
    pub ranges: Vec<[usize; 2]>,
}

/// Request payload for `kite_read_slices` (combined outlines + targeted file slices).
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ReadSlicesRequest {
    pub cwd: Option<String>,
    pub outlines: Option<Vec<String>>,
    pub slices: Option<Vec<FileSliceSpec>>,
    pub line_ranges: Option<Vec<String>>,
    pub max_bytes: Option<usize>,
    pub fresh: Option<bool>,
    pub session_id: Option<String>,
    pub agent: Option<String>,
    pub provider: Option<String>,
    pub model: Option<String>,
    #[serde(default)]
    pub skip_read_cache_dedup: bool,
}

/// Response returned by both `execute_outline` and `execute_read_slices`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OutlineSlicesResponse {
    pub text: String,
    pub files_processed: usize,
    pub cache_hits: usize,
    pub diff_deltas: usize,
    pub raw_bytes: usize,
    pub delivered_bytes: usize,
    pub elapsed_ms: u64,
}

#[derive(Default)]
struct ExecutionCounters {
    processed_files: BTreeSet<String>,
    cache_hits: usize,
    diff_deltas: usize,
    raw_bytes: usize,
}

struct TelemetryMeta<'a> {
    session_id: &'a str,
    agent: &'a str,
    provider: &'a str,
    model: &'a str,
    fresh: bool,
    skip_read_cache_dedup: bool,
}

#[derive(Debug, Clone)]
struct FreshReadRecord {
    canonical_path: String,
    mode: String,
    line_start: usize,
    line_end: usize,
}

/// Parse shorthand `"path:start-end,start2-end2"` (supporting Windows `C:\...` drive prefixes).
pub fn parse_line_range_spec(spec: &str) -> Option<FileSliceSpec> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return None;
    }

    let colon = trimmed.rfind(':')?;
    let bytes = trimmed.as_bytes();
    if colon == 1 && bytes.first().is_some_and(u8::is_ascii_alphabetic) {
        return None;
    }

    let path = trimmed[..colon].trim();
    let ranges_part = trimmed[colon + 1..].trim();
    if path.is_empty() || ranges_part.is_empty() {
        return None;
    }

    let mut ranges = Vec::new();
    for token in ranges_part.split(',') {
        let part = token.trim();
        if part.is_empty() {
            return None;
        }
        if let Some((start_str, end_str)) = part.split_once('-') {
            let start = start_str.trim().parse::<usize>().ok()?;
            let end = end_str.trim().parse::<usize>().ok()?;
            if start == 0 || end < start {
                return None;
            }
            ranges.push([start, end]);
        } else {
            let line = part.parse::<usize>().ok()?;
            if line == 0 {
                return None;
            }
            ranges.push([line, line]);
        }
    }

    if ranges.is_empty() {
        return None;
    }

    Some(FileSliceSpec {
        path: path.to_string(),
        ranges,
    })
}

/// Execute batched structural symbol outlines across up to 40 files under a strict UTF-8 byte cap.
pub fn execute_outline(
    engine: Option<&ContextEngine>,
    req: &OutlineRequest,
) -> OutlineSlicesResponse {
    let start = Instant::now();
    let max_bytes = clamp_max_bytes(req.max_bytes);
    let meta = TelemetryMeta {
        session_id: non_empty_or(req.session_id.as_deref(), "default"),
        agent: non_empty_or(req.agent.as_deref(), "kite"),
        provider: non_empty_or(req.provider.as_deref(), "local"),
        model: non_empty_or(req.model.as_deref(), "kite-ctx"),
        fresh: req.fresh.unwrap_or(false),
        skip_read_cache_dedup: req.skip_read_cache_dedup,
    };

    let mut sections: Vec<(String, String)> = Vec::new();
    let mut pending_records: Vec<Option<FreshReadRecord>> = Vec::new();
    let mut counters = ExecutionCounters::default();

    for raw_path in req.paths.iter().take(MAX_OUTLINE_PATHS) {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() {
            continue;
        }
        process_outline_path(
            engine,
            req.cwd.as_deref(),
            trimmed,
            &meta,
            &mut sections,
            &mut pending_records,
            &mut counters,
        );
    }

    finalize_response(
        engine,
        meta.session_id,
        sections,
        pending_records,
        max_bytes,
        counters,
        start,
    )
}

/// Execute batched outlines + targeted file slices backed by session `ReadCache`.
pub fn execute_read_slices(
    engine: Option<&ContextEngine>,
    req: &ReadSlicesRequest,
) -> OutlineSlicesResponse {
    let start = Instant::now();
    let max_bytes = clamp_max_bytes(req.max_bytes);
    let meta = TelemetryMeta {
        session_id: non_empty_or(req.session_id.as_deref(), "default"),
        agent: non_empty_or(req.agent.as_deref(), "kite"),
        provider: non_empty_or(req.provider.as_deref(), "local"),
        model: non_empty_or(req.model.as_deref(), "kite-ctx"),
        fresh: req.fresh.unwrap_or(false),
        skip_read_cache_dedup: req.skip_read_cache_dedup,
    };

    let mut sections: Vec<(String, String)> = Vec::new();
    let mut pending_records: Vec<Option<FreshReadRecord>> = Vec::new();
    let mut counters = ExecutionCounters::default();

    if let Some(outlines) = req.outlines.as_ref() {
        for raw_path in outlines.iter().take(MAX_OUTLINE_PATHS) {
            let trimmed = raw_path.trim();
            if trimmed.is_empty() {
                continue;
            }
            process_outline_path(
                engine,
                req.cwd.as_deref(),
                trimmed,
                &meta,
                &mut sections,
                &mut pending_records,
                &mut counters,
            );
        }
    }

    let mut slice_specs: Vec<FileSliceSpec> = Vec::new();
    if let Some(slices) = req.slices.as_ref() {
        for spec in slices.iter().take(MAX_SLICE_SPECS) {
            slice_specs.push(spec.clone());
        }
    }
    if let Some(line_ranges) = req.line_ranges.as_ref() {
        for raw_spec in line_ranges.iter().take(MAX_SLICE_SPECS) {
            let trimmed = raw_spec.trim();
            if trimmed.is_empty() {
                continue;
            }
            if let Some(parsed) = parse_line_range_spec(trimmed) {
                slice_specs.push(parsed);
            } else {
                sections.push((
                    format!("## {trimmed}\n"),
                    "[error: invalid line range spec]".to_string(),
                ));
                pending_records.push(None);
            }
        }
    }

    for spec in slice_specs.iter().take(MAX_SLICE_SPECS) {
        process_slice_spec(
            engine,
            req.cwd.as_deref(),
            spec,
            &meta,
            &mut sections,
            &mut pending_records,
            &mut counters,
        );
    }

    finalize_response(
        engine,
        meta.session_id,
        sections,
        pending_records,
        max_bytes,
        counters,
        start,
    )
}

fn clamp_max_bytes(requested: Option<usize>) -> usize {
    requested
        .unwrap_or(DEFAULT_INLINE_MAX_BYTES)
        .clamp(MIN_MAX_BYTES, DEFAULT_INLINE_MAX_BYTES)
}

fn non_empty_or<'a>(value: Option<&'a str>, fallback: &'a str) -> &'a str {
    value
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
}

fn resolve_path(cwd: Option<&str>, raw_path: &str) -> PathBuf {
    let p = Path::new(raw_path);
    if p.is_absolute() {
        return p.to_path_buf();
    }
    match cwd.map(str::trim).filter(|s| !s.is_empty()) {
        Some(base) => Path::new(base).join(p),
        None => std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(p),
    }
}

fn canonicalize_display(path: &Path) -> String {
    let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| {
        if path.is_absolute() {
            path.to_path_buf()
        } else {
            std::env::current_dir()
                .unwrap_or_else(|_| PathBuf::from("."))
                .join(path)
        }
    });
    let s = resolved.to_string_lossy().replace('\\', "/");
    s.strip_prefix("//?/").unwrap_or(&s).to_string()
}

fn extract_slice_lines(text: &str, start: usize, end: usize) -> String {
    if text.is_empty() {
        return String::new();
    }
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return String::new();
    }
    let s = start.max(1).min(lines.len());
    let e = end.max(s).min(lines.len());
    lines[s - 1..e].join("\n")
}

fn min_created_at_for_session(session_id: &str) -> i64 {
    if session_id == "default" {
        now_unix_secs() - DEFAULT_SESSION_READ_TTL_SECS
    } else {
        i64::MIN
    }
}

fn find_fresh_outline_hit(
    engine: &ContextEngine,
    session_id: &str,
    canonical_path: &str,
    file_sha: &str,
) -> Option<usize> {
    let min_created_at = min_created_at_for_session(session_id);
    engine
        .store()
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT turn_index
                 FROM read_records
                 WHERE session_id = ?1
                   AND canonical_path = ?2
                   AND status = 'fresh'
                   AND mode = 'signatures'
                   AND sha256 = ?3
                   AND created_at >= ?4
                 ORDER BY id DESC
                 LIMIT 1",
            )?;
            let mut rows = stmt.query(params![session_id, canonical_path, file_sha, min_created_at])?;
            if let Some(row) = rows.next()? {
                Ok(Some(row.get::<_, i64>(0)?.max(0) as usize))
            } else {
                Ok(None)
            }
        })
        .ok()
        .flatten()
}

fn has_modified_prior_read(
    engine: &ContextEngine,
    session_id: &str,
    canonical_path: &str,
    file_sha: &str,
) -> bool {
    let min_created_at = min_created_at_for_session(session_id);
    engine
        .store()
        .with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT sha256
                 FROM read_records
                 WHERE session_id = ?1
                   AND canonical_path = ?2
                   AND status = 'fresh'
                   AND created_at >= ?3
                 ORDER BY id DESC
                 LIMIT 1",
            )?;
            let mut rows = stmt.query(params![session_id, canonical_path, min_created_at])?;
            if let Some(row) = rows.next()? {
                let prior_sha: String = row.get(0)?;
                Ok(prior_sha != file_sha)
            } else {
                Ok(false)
            }
        })
        .unwrap_or(false)
}

fn record_outline_ledger(
    engine: &ContextEngine,
    meta: &TelemetryMeta<'_>,
    command_or_tool: &str,
    raw_text: &str,
    delivered_text: &str,
    cache_hit: bool,
    overhead_ms: u64,
) {
    let _ = engine.ledger().record(&LedgerEventInput {
        session_id: meta.session_id.to_string(),
        agent: meta.agent.to_string(),
        provider: meta.provider.to_string(),
        model: meta.model.to_string(),
        category: "read".to_string(),
        command_or_tool: command_or_tool.to_string(),
        raw_tokens: estimate_tokens(raw_text),
        compressed_tokens: estimate_tokens(delivered_text),
        cache_hit,
        overhead_ms,
    });
}

#[cfg(test)]
thread_local! {
    static OUTLINE_PARSE_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn reset_outline_parse_count() {
    OUTLINE_PARSE_COUNT.with(|c| c.set(0));
}

#[cfg(test)]
fn outline_parse_count() -> usize {
    OUTLINE_PARSE_COUNT.with(|c| c.get())
}

fn extract_file_outline_tracked(display_path: &str, full_text: &str) -> String {
    #[cfg(test)]
    OUTLINE_PARSE_COUNT.with(|c| c.set(c.get() + 1));
    extract_file_outline(display_path, full_text)
}

fn resolve_outline_workspace_root(cwd: Option<&str>, resolved_file: &Path) -> String {
    let probe = cwd
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            resolved_file
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| resolved_file.to_path_buf())
        });
    for ancestor in probe.ancestors().take(8) {
        if ancestor.join(".git").exists() {
            return crate::shared_ctx::canonical_workspace_root(ancestor);
        }
    }
    if let Some(parent) = resolved_file.parent() {
        for ancestor in parent.ancestors().take(8) {
            if ancestor.join(".git").exists() {
                return crate::shared_ctx::canonical_workspace_root(ancestor);
            }
        }
    }
    crate::shared_ctx::canonical_workspace_root(&probe)
}

fn record_fresh_outline_read_with_ccr(
    eng: &ContextEngine,
    session_id: &str,
    canonical_path: &str,
    file_sha: &str,
    full_text: &str,
    outline: &str,
    existing_ccr_hash: Option<&str>,
) -> (Option<FreshReadRecord>, Option<String>) {
    let ccr_hash = match existing_ccr_hash {
        Some(h) if !h.is_empty() => Some(h.to_string()),
        _ if !full_text.is_empty() => eng
            .ccr()
            .put(
                full_text,
                &format!("file:{canonical_path}"),
                "read_cache",
                "read",
            )
            .ok(),
        _ => None,
    };

    let delivered_tokens = estimate_tokens(outline);
    let now = now_unix_secs();
    let inserted = eng.store().with_conn(|conn| {
        let max_turn: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(turn_index), 0)
                 FROM read_records
                 WHERE session_id = ?1 AND canonical_path = ?2",
                params![session_id, canonical_path],
                |r| r.get(0),
            )
            .unwrap_or(0);
        let next_turn = max_turn + 1;

        conn.execute(
            "UPDATE read_records
             SET status = 'stale'
             WHERE session_id = ?1
               AND canonical_path = ?2
               AND status = 'fresh'
               AND sha256 != ?3",
            params![session_id, canonical_path, file_sha],
        )?;
        conn.execute(
            "UPDATE read_records
             SET status = 'superseded'
             WHERE session_id = ?1
               AND canonical_path = ?2
               AND status = 'fresh'
               AND sha256 = ?3
               AND line_start = 0
               AND line_end = 0",
            params![session_id, canonical_path, file_sha],
        )?;
        conn.execute(
            "INSERT INTO read_records (
                session_id, canonical_path, sha256, mode, line_start, line_end,
                turn_index, status, ccr_hash, content_snapshot, tokens, created_at
            ) VALUES (?1, ?2, ?3, 'signatures', 0, 0, ?4, 'fresh', ?5, ?6, ?7, ?8)",
            params![
                session_id,
                canonical_path,
                file_sha,
                next_turn,
                ccr_hash.as_deref(),
                full_text,
                delivered_tokens as i64,
                now
            ],
        )?;
        Ok(())
    });

    let rec = if inserted.is_ok() {
        Some(FreshReadRecord {
            canonical_path: canonical_path.to_string(),
            mode: "signatures".to_string(),
            line_start: 0,
            line_end: 0,
        })
    } else {
        None
    };
    (rec, ccr_hash)
}

fn read_text_cached_smart(
    cache: &crate::workspace_cache::WorkspaceCache,
    path: &Path,
) -> std::io::Result<String> {
    let bytes = match cache.read_file_cached(path) {
        Ok(b) => b,
        Err(err) => {
            if err.kind() == std::io::ErrorKind::NotFound || !path.exists() {
                return Err(err);
            }
            std::sync::Arc::new(std::fs::read(path)?)
        }
    };
    let decoded = kite_exec::decode_bytes_smart(&bytes, kite_exec::fallback_preference_from_env());
    if decoded.is_binary {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            "file appears to contain binary NUL bytes",
        ));
    }
    Ok(decoded.text)
}

fn read_cached_content_with_telemetry(
    engine: &ContextEngine,
    meta: &TelemetryMeta<'_>,
    canonical_path: &str,
    full_text: &str,
    mode: ReadMode,
    fresh: bool,
) -> crate::Result<crate::read_cache::ReadResult> {
    let start = Instant::now();
    let res = engine
        .reads()
        .read_content(meta.session_id, canonical_path, full_text, mode, fresh)?;
    engine.ledger().record(&LedgerEventInput {
        session_id: meta.session_id.to_string(),
        agent: meta.agent.to_string(),
        provider: meta.provider.to_string(),
        model: meta.model.to_string(),
        category: "read".to_string(),
        command_or_tool: format!("read:{}", res.mode),
        raw_tokens: res.raw_tokens,
        compressed_tokens: res.delivered_tokens,
        cache_hit: res.deduplicated,
        overhead_ms: start.elapsed().as_millis() as u64,
    })?;
    Ok(res)
}

fn process_outline_path(
    engine: Option<&ContextEngine>,
    cwd: Option<&str>,
    display_path: &str,
    meta: &TelemetryMeta<'_>,
    sections: &mut Vec<(String, String)>,
    pending_records: &mut Vec<Option<FreshReadRecord>>,
    counters: &mut ExecutionCounters,
) {
    let resolved = resolve_path(cwd, display_path);
    let full_text = match read_text_cached_smart(crate::workspace_cache::global(), &resolved) {
        Ok(text) => text,
        Err(err) => {
            sections.push((
                format!("## {display_path}\n"),
                format!("[error: {err}]"),
            ));
            pending_records.push(None);
            return;
        }
    };

    let op_start = Instant::now();
    let total_lines = full_text.lines().count().max(1);
    let canonical = canonicalize_display(&resolved);
    counters.processed_files.insert(canonical.clone());
    counters.raw_bytes += full_text.len();

    let header = format!("## {display_path} ({total_lines} lines)\n");
    let file_sha = sha256_hex(&full_text);
    let ws_root = resolve_outline_workspace_root(cwd, &resolved);
    let cache_args = crate::shared_ctx::canonical_json_string(&serde_json::json!({
        "path": canonical,
        "mode": "outline",
    }));

    if meta.skip_read_cache_dedup {
        if let Some(eng) = engine {
            if !meta.fresh {
                if let Ok(Some(hit)) = eng
                    .shared()
                    .get_tool_cache(&ws_root, &file_sha, "outline", &cache_args)
                {
                    let outline = hit.compressed_output.clone();
                    let _ = eng.shared().record_tool_cache_hit(
                        eng.ledger(),
                        &hit,
                        meta.session_id,
                        meta.agent,
                        meta.provider,
                        meta.model,
                        "read",
                        "outline:shared_cache",
                        Some(estimate_tokens(&outline)),
                        op_start.elapsed().as_millis() as u64,
                    );
                    sections.push((header, outline));
                    pending_records.push(None);
                    return;
                }
            }

            let outline = extract_file_outline_tracked(display_path, &full_text);
            let _ = eng.shared().put_tool_cache_prebuilt(
                &ws_root,
                &file_sha,
                "outline",
                &cache_args,
                &outline,
                estimate_tokens(&full_text),
            );
            record_outline_ledger(
                eng,
                meta,
                "read:outline",
                &full_text,
                &outline,
                false,
                op_start.elapsed().as_millis() as u64,
            );
            sections.push((header, outline));
            pending_records.push(None);
        } else {
            let outline = extract_file_outline_tracked(display_path, &full_text);
            sections.push((header, outline));
            pending_records.push(None);
        }
        return;
    }

    let Some(eng) = engine else {
        let outline = extract_file_outline_tracked(display_path, &full_text);
        sections.push((header, outline));
        pending_records.push(None);
        return;
    };

    if !meta.fresh {
        if let Some(turn_index) = find_fresh_outline_hit(eng, meta.session_id, &canonical, &file_sha) {
            counters.cache_hits += 1;
            let short_sha = &file_sha[..12];
            let stub = format!(
                "[Unchanged outline since read #{turn_index} — sha256:{short_sha} ({total_lines} lines). Pass fresh: true for full outline]"
            );
            record_outline_ledger(
                eng,
                meta,
                "outline:stub",
                &full_text,
                &stub,
                true,
                op_start.elapsed().as_millis() as u64,
            );
            sections.push((header, stub));
            pending_records.push(None);
            return;
        }

        if let Ok(Some(hit)) = eng
            .shared()
            .get_tool_cache(&ws_root, &file_sha, "outline", &cache_args)
        {
            let outline = hit.compressed_output.clone();
            // Record in this session's ReadCache without re-parsing symbols so subsequent
            // repeat calls in the same session still deduplicate cleanly.
            let (recorded, _) = record_fresh_outline_read_with_ccr(
                eng,
                meta.session_id,
                &canonical,
                &file_sha,
                &full_text,
                &outline,
                hit.ccr_hash.as_deref(),
            );
            let _ = eng.shared().record_tool_cache_hit(
                eng.ledger(),
                &hit,
                meta.session_id,
                meta.agent,
                meta.provider,
                meta.model,
                "read",
                "outline:shared_cache",
                Some(estimate_tokens(&outline)),
                op_start.elapsed().as_millis() as u64,
            );
            sections.push((header, outline));
            pending_records.push(recorded);
            return;
        }
    }

    let outline = extract_file_outline_tracked(display_path, &full_text);
    // Persist as `ReadMode::Signatures` (`line_start = 0, line_end = 0`) so outline reads
    // never falsely satisfy future `Lines`/`Full` body-coverage checks in `ReadCache`.
    let (recorded, ccr_hash) = record_fresh_outline_read_with_ccr(
        eng,
        meta.session_id,
        &canonical,
        &file_sha,
        &full_text,
        &outline,
        None,
    );
    let _ = eng.shared().put_tool_cache_prebuilt_with_ccr(
        &ws_root,
        &file_sha,
        "outline",
        &cache_args,
        &outline,
        estimate_tokens(&full_text),
        ccr_hash.as_deref(),
    );
    record_outline_ledger(
        eng,
        meta,
        "read:outline",
        &full_text,
        &outline,
        false,
        op_start.elapsed().as_millis() as u64,
    );
    sections.push((header, outline));
    pending_records.push(recorded);
}

fn process_slice_spec(
    engine: Option<&ContextEngine>,
    cwd: Option<&str>,
    spec: &FileSliceSpec,
    meta: &TelemetryMeta<'_>,
    sections: &mut Vec<(String, String)>,
    pending_records: &mut Vec<Option<FreshReadRecord>>,
    counters: &mut ExecutionCounters,
) {
    let display_path = spec.path.trim();
    if display_path.is_empty() || spec.ranges.is_empty() {
        return;
    }

    let resolved = resolve_path(cwd, display_path);
    let full_text = match read_text_cached_smart(crate::workspace_cache::global(), &resolved) {
        Ok(text) => text,
        Err(err) => {
            sections.push((
                format!("## {display_path}\n"),
                format!("[error: {err}]"),
            ));
            pending_records.push(None);
            return;
        }
    };

    let total_lines = full_text.lines().count().max(1);
    let canonical = canonicalize_display(&resolved);
    counters.processed_files.insert(canonical.clone());
    let file_sha = sha256_hex(&full_text);

    for &[raw_s, raw_e] in &spec.ranges {
        let start_line = raw_s.max(1).min(total_lines);
        let end_line = raw_e.max(start_line).min(total_lines);
        let slice_text = extract_slice_lines(&full_text, start_line, end_line);
        counters.raw_bytes += slice_text.len();

        let header = format!("## {display_path}:{start_line}-{end_line}\n");

        let Some(eng) = engine.filter(|_| !meta.skip_read_cache_dedup) else {
            if let Some(eng) = engine {
                let _ = eng.ledger().record(&LedgerEventInput {
                    session_id: meta.session_id.to_string(),
                    agent: meta.agent.to_string(),
                    provider: meta.provider.to_string(),
                    model: meta.model.to_string(),
                    category: "read".to_string(),
                    command_or_tool: format!("read:lines:{start_line}-{end_line}"),
                    raw_tokens: estimate_tokens(&full_text),
                    compressed_tokens: estimate_tokens(&slice_text),
                    cache_hit: false,
                    overhead_ms: 0,
                });
            }
            sections.push((header, slice_text));
            pending_records.push(None);
            continue;
        };

        let mut fresh_rec: Option<FreshReadRecord> = None;
        let body = if !meta.fresh && has_modified_prior_read(eng, meta.session_id, &canonical, &file_sha) {
            match read_cached_content_with_telemetry(
                eng,
                meta,
                &canonical,
                &full_text,
                ReadMode::Diff,
                false,
            ) {
                Ok(res) if res.delta_diff => {
                    counters.diff_deltas += 1;
                    fresh_rec = Some(FreshReadRecord {
                        canonical_path: res.path,
                        mode: res.mode,
                        line_start: 1,
                        line_end: total_lines,
                    });
                    res.content
                }
                Ok(res) if res.deduplicated => {
                    counters.cache_hits += 1;
                    res.content
                }
                Ok(res) => {
                    let full_rec = FreshReadRecord {
                        canonical_path: res.path,
                        mode: res.mode,
                        line_start: 1,
                        line_end: total_lines,
                    };
                    if start_line == 1 && end_line == total_lines {
                        fresh_rec = Some(full_rec);
                    } else {
                        demote_truncated_fresh_read(eng, meta.session_id, &full_rec);
                    }
                    slice_text
                }
                Err(err) => format!("[error: {err}]"),
            }
        } else {
            match read_cached_content_with_telemetry(
                eng,
                meta,
                &canonical,
                &full_text,
                ReadMode::Lines(start_line, end_line),
                meta.fresh,
            ) {
                Ok(res) => {
                    if res.deduplicated {
                        counters.cache_hits += 1;
                    } else if res.delta_diff {
                        counters.diff_deltas += 1;
                        fresh_rec = Some(FreshReadRecord {
                            canonical_path: res.path,
                            mode: res.mode,
                            line_start: 1,
                            line_end: total_lines,
                        });
                    } else {
                        let (rec_start, rec_end) = if res.mode == "full" {
                            (1, total_lines)
                        } else {
                            (start_line, end_line)
                        };
                        fresh_rec = Some(FreshReadRecord {
                            canonical_path: res.path,
                            mode: res.mode,
                            line_start: rec_start,
                            line_end: rec_end,
                        });
                    }
                    res.content
                }
                Err(err) => format!("[error: {err}]"),
            }
        };

        sections.push((header, body));
        pending_records.push(fresh_rec);
    }
}

fn demote_truncated_fresh_read(engine: &ContextEngine, session_id: &str, rec: &FreshReadRecord) {
    let _ = engine.store().with_conn(|conn| {
        conn.execute(
            "UPDATE read_records
             SET status = 'truncated'
             WHERE id = (
                 SELECT id FROM read_records
                 WHERE session_id = ?1
                   AND canonical_path = ?2
                   AND mode = ?3
                   AND line_start = ?4
                   AND line_end = ?5
                   AND status = 'fresh'
                 ORDER BY id DESC
                 LIMIT 1
             )",
            params![
                session_id,
                rec.canonical_path,
                rec.mode,
                rec.line_start as i64,
                rec.line_end as i64
            ],
        )?;
        Ok(())
    });
}

fn finalize_response(
    engine: Option<&ContextEngine>,
    session_id: &str,
    sections: Vec<(String, String)>,
    pending_records: Vec<Option<FreshReadRecord>>,
    max_bytes: usize,
    counters: ExecutionCounters,
    start: Instant,
) -> OutlineSlicesResponse {
    let text = if sections.is_empty() {
        String::new()
    } else {
        let sep_bytes = sections.len().saturating_sub(1) * 2;
        let budget = max_bytes.saturating_sub(sep_bytes);
        let fitted = fit_sections_to_byte_budget(&sections, budget, GENERAL_HEAD_RATIO);
        let section_truncated: Vec<bool> = sections
            .iter()
            .zip(fitted.iter())
            .map(|(orig, fit)| fit.1 != orig.1)
            .collect();
        let mut joined = fitted
            .into_iter()
            .map(|(label, body)| {
                if body.is_empty() {
                    label.trim_end_matches('\n').to_string()
                } else {
                    format!("{label}{body}")
                }
            })
            .collect::<Vec<_>>()
            .join("\n\n");
        let mut overall_truncated = false;
        if joined.len() > max_bytes {
            joined = truncate_utf8_head_tail(&joined, max_bytes, GENERAL_HEAD_RATIO, None);
            overall_truncated = true;
        }
        if let Some(eng) = engine {
            for (idx, rec_opt) in pending_records.iter().enumerate() {
                let was_truncated =
                    overall_truncated || section_truncated.get(idx).copied().unwrap_or(false);
                if was_truncated {
                    if let Some(rec) = rec_opt {
                        demote_truncated_fresh_read(eng, session_id, rec);
                    }
                }
            }
        }
        joined
    };

    let delivered_bytes = text.len();
    OutlineSlicesResponse {
        text,
        files_processed: counters.processed_files.len(),
        cache_hits: counters.cache_hits,
        diff_deltas: counters.diff_deltas,
        raw_bytes: counters.raw_bytes,
        delivered_bytes,
        elapsed_ms: start.elapsed().as_millis() as u64,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::UNIX_EPOCH;

    fn temp_workspace(name: &str) -> PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "kite_ctx_outline_slices_{name}_{}_{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parse_line_range_spec_handles_windows_paths_and_multi_ranges() {
        let win = parse_line_range_spec(r"C:\Users\dev\kite\src\app.rs:10-25,40-50").unwrap();
        assert_eq!(win.path, r"C:\Users\dev\kite\src\app.rs");
        assert_eq!(win.ranges, vec![[10, 25], [40, 50]]);

        let win_fwd = parse_line_range_spec("D:/repo/main.ts:5-12").unwrap();
        assert_eq!(win_fwd.path, "D:/repo/main.ts");
        assert_eq!(win_fwd.ranges, vec![[5, 12]]);

        let single = parse_line_range_spec("src/lib.rs:42").unwrap();
        assert_eq!(single.path, "src/lib.rs");
        assert_eq!(single.ranges, vec![[42, 42]]);

        assert!(parse_line_range_spec(r"C:\Users\dev\no_ranges.rs").is_none());
        assert!(parse_line_range_spec("C:").is_none());
        assert!(parse_line_range_spec("src/lib.rs:20-10").is_none());
        assert!(parse_line_range_spec("src/lib.rs:0-10").is_none());
        assert!(parse_line_range_spec(":10-20").is_none());
        assert!(parse_line_range_spec("src/lib.rs:10-20,").is_none());
    }

    #[test]
    fn execute_outline_extracts_multiple_languages_and_deduplicates_per_session() {
        let dir = temp_workspace("multi_lang");
        std::fs::write(
            dir.join("lib.rs"),
            "pub struct Engine {\n    pub port: u16,\n}\n\npub fn start_server() -> bool {\n    true\n}\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("api.ts"),
            "export interface User {\n  id: string;\n}\nexport const fetchUser = async (id: string) => {\n  return id;\n};\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("worker.py"),
            "class Worker:\n    def run(self):\n        return 1\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("main.go"),
            "package main\nfunc serve() {\n}\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("App.vue"),
            "<template>\n  <main id=\"app\"></main>\n</template>\n<script setup>\nexport function init() {}\n</script>\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("theme.scss"),
            "@media (min-width: 600px) {\n  .card { color: red; }\n}\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("README.md"),
            "# Architecture\nOverview text\n## Storage\nDetails\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("config.toml"),
            "[package]\nname = \"kite\"\n[dependencies]\nserde = \"1\"\n",
        )
        .unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let req = OutlineRequest {
            cwd: Some(dir.to_string_lossy().into_owned()),
            paths: vec![
                "lib.rs".to_string(),
                "api.ts".to_string(),
                "worker.py".to_string(),
                "main.go".to_string(),
                "App.vue".to_string(),
                "theme.scss".to_string(),
                "README.md".to_string(),
                "config.toml".to_string(),
            ],
            session_id: Some("sess-outline-1".to_string()),
            ..Default::default()
        };

        let first = execute_outline(Some(&engine), &req);
        assert_eq!(first.files_processed, 8);
        assert_eq!(first.cache_hits, 0);
        assert!(first.text.contains("[1-3] pub struct Engine"));
        assert!(first.text.contains("[5-7] pub fn start_server"));
        assert!(first.text.contains("export interface User"));
        assert!(first.text.contains("class Worker"));
        assert!(first.text.contains("func serve()"));
        assert!(first.text.contains("export function init()"));
        assert!(first.text.contains("@media (min-width: 600px)"));
        assert!(first.text.contains("# Architecture"));
        assert!(first.text.contains("[package]"));
        assert!(first.delivered_bytes <= DEFAULT_INLINE_MAX_BYTES);
        assert_eq!(first.delivered_bytes, first.text.len());

        // Repeat unchanged outline inside the same session -> cache stubs!
        let second = execute_outline(Some(&engine), &req);
        assert_eq!(second.files_processed, 8);
        assert_eq!(second.cache_hits, 8);
        assert!(second.text.contains("Unchanged outline"));

        // `fresh: true` bypasses cache stubs
        let mut fresh_req = req.clone();
        fresh_req.fresh = Some(true);
        let third = execute_outline(Some(&engine), &fresh_req);
        assert_eq!(third.cache_hits, 0);
        assert!(third.text.contains("pub fn start_server"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn execute_outline_respects_water_filling_byte_cap() {
        let dir = temp_workspace("waterfill");
        let mut paths = Vec::new();
        for idx in 0..8 {
            let name = format!("mod_{idx}.rs");
            let mut body = String::new();
            for f in 0..80 {
                body.push_str(&format!(
                    "pub fn module_{idx}_function_{f}(arg: usize) -> usize {{ arg + {f} }} // 🚀\n"
                ));
            }
            std::fs::write(dir.join(&name), body).unwrap();
            paths.push(name);
        }

        let res = execute_outline(
            None,
            &OutlineRequest {
                cwd: Some(dir.to_string_lossy().into_owned()),
                paths: paths.clone(),
                max_bytes: Some(2_400),
                ..Default::default()
            },
        );
        assert_eq!(res.files_processed, 8);
        assert!(res.text.len() <= 2_400);
        assert_eq!(res.delivered_bytes, res.text.len());
        assert!(res.raw_bytes > res.delivered_bytes);

        // Clamping checks: above 8800 clamps to DEFAULT_INLINE_MAX_BYTES (8800)
        let capped = execute_outline(
            None,
            &OutlineRequest {
                cwd: Some(dir.to_string_lossy().into_owned()),
                paths,
                max_bytes: Some(25_000),
                ..Default::default()
            },
        );
        assert!(capped.text.len() <= DEFAULT_INLINE_MAX_BYTES);
        assert_eq!(capped.delivered_bytes, capped.text.len());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn execute_read_slices_emits_cache_stubs_and_diff_deltas() {
        let dir = temp_workspace("slices_cache_diff");
        let file_path = dir.join("service.rs");
        let v1 = (1..=60)
            .map(|i| format!("pub fn step_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&file_path, &v1).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let req = ReadSlicesRequest {
            cwd: Some(dir.to_string_lossy().into_owned()),
            line_ranges: Some(vec!["service.rs:10-20".to_string()]),
            session_id: Some("sess-slices-1".to_string()),
            ..Default::default()
        };

        // 1. Initial slice read delivers targeted lines
        let r1 = execute_read_slices(Some(&engine), &req);
        assert_eq!(r1.files_processed, 1);
        assert_eq!(r1.cache_hits, 0);
        assert_eq!(r1.diff_deltas, 0);
        assert!(r1.text.contains("step_10"));
        assert!(r1.text.contains("step_20"));
        assert!(!r1.text.contains("step_1("));
        assert!(r1.text.len() <= DEFAULT_INLINE_MAX_BYTES);

        // 2. Unchanged repeat slice inside same session emits compact cache stub
        let r2 = execute_read_slices(Some(&engine), &req);
        assert_eq!(r2.files_processed, 1);
        assert_eq!(r2.cache_hits, 1);
        assert_eq!(r2.diff_deltas, 0);
        assert!(r2.text.contains("Unchanged since read #1"));

        // 3. Edit file on disk -> emits unified diff delta
        let v2 = v1.replace("step_15() -> usize { 15 }", "step_15() -> usize { 999 }");
        std::fs::write(&file_path, &v2).unwrap();

        let r3 = execute_read_slices(Some(&engine), &req);
        assert_eq!(r3.files_processed, 1);
        assert_eq!(r3.diff_deltas, 1);
        assert!(r3.text.contains("Modified since read #"));
        assert!(r3.text.contains("-pub fn step_15() -> usize { 15 }"));
        assert!(r3.text.contains("+pub fn step_15() -> usize { 999 }"));

        // 4. `fresh: true` delivers exact fresh lines instead of stub
        let mut fresh_req = req.clone();
        fresh_req.fresh = Some(true);
        let r4 = execute_read_slices(Some(&engine), &fresh_req);
        assert_eq!(r4.cache_hits, 0);
        assert_eq!(r4.diff_deltas, 0);
        assert!(r4.text.contains("step_15() -> usize { 999 }"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn execute_read_slices_combines_outlines_and_slices_without_breaking_read_cache_invariants() {
        let dir = temp_workspace("combined");
        let a_path = dir.join("alpha.rs");
        let b_path = dir.join("beta.ts");
        let a_src = (1..=40)
            .map(|i| format!("pub fn alpha_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&a_path, &a_src).unwrap();
        std::fs::write(
            &b_path,
            "export function greet(name: string): string {\n  return `hi ${name}`;\n}\n",
        )
        .unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();

        // First outline alpha.rs, then slice alpha.rs:5-10 in the same session:
        // Outline must NOT satisfy the slice body read!
        let outline_res = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: Some(dir.to_string_lossy().into_owned()),
                paths: vec!["alpha.rs".to_string()],
                session_id: Some("sess-combined".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(outline_res.cache_hits, 0);
        assert!(outline_res.text.contains("[1-1] pub fn alpha_1"));

        let combined = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd: Some(dir.to_string_lossy().into_owned()),
                outlines: Some(vec!["beta.ts".to_string()]),
                slices: Some(vec![FileSliceSpec {
                    path: "alpha.rs".to_string(),
                    ranges: vec![[5, 10]],
                }]),
                session_id: Some("sess-combined".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(combined.files_processed, 2);
        assert_eq!(combined.cache_hits, 0);
        assert!(combined.text.contains("export function greet"));
        assert!(combined.text.contains("pub fn alpha_5()"));
        assert!(combined.text.contains("pub fn alpha_10()"));
        assert!(combined.text.len() <= DEFAULT_INLINE_MAX_BYTES);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn truncated_slice_does_not_cause_false_unchanged_hit_for_omitted_interior_lines() {
        let dir = temp_workspace("truncated_demote");
        let file_path = dir.join("big.rs");
        let content = (1..=300)
            .map(|i| {
                format!(
                    "pub fn marker_line_{i:03}(value: usize) -> usize {{ value.saturating_add({i}) }} // padding text for budget truncation test"
                )
            })
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&file_path, &content).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let cwd = Some(dir.to_string_lossy().into_owned());
        let sess = Some("sess-trunc".to_string());

        // 1. Oversized slice exceeds budget and omits interior lines around line 150
        let r1 = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd: cwd.clone(),
                line_ranges: Some(vec!["big.rs:1-300".to_string()]),
                max_bytes: Some(2_000),
                session_id: sess.clone(),
                ..Default::default()
            },
        );
        assert!(
            r1.text.contains("omitted"),
            "expected budget truncation notice, got: {}",
            r1.text
        );
        assert!(
            !r1.text.contains("marker_line_150"),
            "interior line 150 should have been omitted in truncated read"
        );

        // 2. Follow-up read of omitted interior lines MUST return real code, not [Unchanged]
        let r2 = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd: cwd.clone(),
                line_ranges: Some(vec!["big.rs:148-152".to_string()]),
                max_bytes: Some(4_000),
                session_id: sess.clone(),
                ..Default::default()
            },
        );
        assert_eq!(r2.cache_hits, 0);
        assert!(
            r2.text.contains("marker_line_150"),
            "expected omitted interior line 150 on follow-up slice, got: {}",
            r2.text
        );
        assert!(!r2.text.contains("Unchanged"));

        // 3. Repeating the untruncated slice 148-152 now hits the session cache cleanly
        let r3 = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd,
                line_ranges: Some(vec!["big.rs:148-152".to_string()]),
                max_bytes: Some(4_000),
                session_id: sess,
                ..Default::default()
            },
        );
        assert_eq!(r3.cache_hits, 1);
        assert!(r3.text.contains("Unchanged"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn skip_read_cache_dedup_prevents_default_session_stubs_and_polluting_read_records() {
        let parsed_outline: OutlineRequest =
            serde_json::from_str(r#"{"paths":["shared.rs"]}"#).unwrap();
        assert!(!parsed_outline.skip_read_cache_dedup);
        let parsed_slices: ReadSlicesRequest = serde_json::from_str("{}").unwrap();
        assert!(!parsed_slices.skip_read_cache_dedup);

        let dir = temp_workspace("skip_dedup");
        let file_path = dir.join("shared.rs");
        let src_v1 = (1..=30)
            .map(|i| format!("pub fn shared_fn_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");
        std::fs::write(&file_path, &src_v1).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let cwd = Some(dir.to_string_lossy().into_owned());

        // Seed an interactive "default" session read first to verify unattributed multiplexed calls
        // neither hit its [Unchanged] stub nor overwrite/supersede its read_records row.
        let seeded = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd: cwd.clone(),
                line_ranges: Some(vec!["shared.rs:5-10".to_string()]),
                session_id: None,
                skip_read_cache_dedup: false,
                ..Default::default()
            },
        );
        assert_eq!(seeded.cache_hits, 0);
        assert!(seeded.text.contains("shared_fn_5"));

        let default_rows_before: i64 = engine
            .store()
            .with_conn(|conn| {
                let count = conn.query_row(
                    "SELECT COUNT(*) FROM read_records WHERE session_id = 'default'",
                    [],
                    |r| r.get(0),
                )?;
                Ok(count)
            })
            .unwrap();
        assert_eq!(default_rows_before, 1);

        // Two sequential unattributed execute_read_slices calls with skip_read_cache_dedup=true
        // must both return full slice lines (zero [Unchanged] stubs).
        let unattributed_slice_req = ReadSlicesRequest {
            cwd: cwd.clone(),
            line_ranges: Some(vec!["shared.rs:5-10".to_string()]),
            session_id: None,
            skip_read_cache_dedup: true,
            ..Default::default()
        };
        let s1 = execute_read_slices(Some(&engine), &unattributed_slice_req);
        let s2 = execute_read_slices(Some(&engine), &unattributed_slice_req);
        for res in [&s1, &s2] {
            assert_eq!(res.cache_hits, 0);
            assert_eq!(res.diff_deltas, 0);
            assert!(res.text.contains("shared_fn_5"));
            assert!(res.text.contains("shared_fn_10"));
            assert!(!res.text.contains("Unchanged"));
        }

        // Two sequential unattributed execute_outline calls with skip_read_cache_dedup=true
        // must both return full outlines (zero [Unchanged outline] stubs).
        let unattributed_outline_req = OutlineRequest {
            cwd: cwd.clone(),
            paths: vec!["shared.rs".to_string()],
            session_id: None,
            skip_read_cache_dedup: true,
            ..Default::default()
        };
        let o1 = execute_outline(Some(&engine), &unattributed_outline_req);
        let o2 = execute_outline(Some(&engine), &unattributed_outline_req);
        for res in [&o1, &o2] {
            assert_eq!(res.cache_hits, 0);
            assert!(res.text.contains("pub fn shared_fn_1"));
            assert!(!res.text.contains("Unchanged outline"));
        }

        // Modifying file and re-reading with skip_read_cache_dedup=true delivers full lines
        // without marking the seeded "default" read as stale or emitting diff deltas.
        let src_v2 = src_v1.replace("shared_fn_7() -> usize { 7 }", "shared_fn_7() -> usize { 777 }");
        std::fs::write(&file_path, &src_v2).unwrap();
        let s3 = execute_read_slices(Some(&engine), &unattributed_slice_req);
        assert_eq!(s3.cache_hits, 0);
        assert_eq!(s3.diff_deltas, 0);
        assert!(s3.text.contains("shared_fn_7() -> usize { 777 }"));
        assert!(!s3.text.contains("Modified since read"));

        let default_fresh_after: i64 = engine
            .store()
            .with_conn(|conn| {
                let count = conn.query_row(
                    "SELECT COUNT(*) FROM read_records WHERE session_id = 'default' AND status = 'fresh'",
                    [],
                    |r| r.get(0),
                )?;
                Ok(count)
            })
            .unwrap();
        assert_eq!(default_fresh_after, 1);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn execute_outline_shares_parsed_outlines_across_sessions_without_leaking_unchanged_stubs() {
        let dir = temp_workspace("cross_session_outline");
        let rs_path = dir.join("service.rs");
        let ts_path = dir.join("api.ts");
        std::fs::write(
            &rs_path,
            "pub struct Service {\n    pub id: u64,\n}\n\npub fn handle_v1(x: u64) -> u64 {\n    x + 1\n}\n",
        )
        .unwrap();
        std::fs::write(
            &ts_path,
            "export function ping(): string {\n  return 'pong';\n}\n",
        )
        .unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let cwd = Some(dir.to_string_lossy().into_owned());
        let paths = vec!["service.rs".to_string(), "api.ts".to_string()];

        // 1. Session A parses both files and seeds tool_cache + Session A's ReadCache.
        reset_outline_parse_count();
        let res_a = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: paths.clone(),
                session_id: Some("sess-a".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_a.files_processed, 2);
        assert_eq!(res_a.cache_hits, 0);
        assert_eq!(outline_parse_count(), 2);
        assert!(res_a.text.contains("pub fn handle_v1"));
        assert!(res_a.text.contains("export function ping"));
        assert!(!res_a.text.contains("Unchanged"));

        // 2. Unseen Session B MUST skip re-parsing via tool_cache AND receive FULL outlines
        //    (never an [Unchanged] stub!), while recording SavingsLedger cache_hits & savings.
        reset_outline_parse_count();
        let res_b = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: paths.clone(),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_b.files_processed, 2);
        assert_eq!(res_b.cache_hits, 0);
        assert_eq!(
            outline_parse_count(),
            0,
            "Session B must reuse cached symbol outlines without re-parsing"
        );
        assert!(res_b.text.contains("pub struct Service"));
        assert!(res_b.text.contains("pub fn handle_v1"));
        assert!(res_b.text.contains("export function ping"));
        assert!(
            !res_b.text.contains("Unchanged"),
            "Session B must never receive an [Unchanged] stub on its first read: {}",
            res_b.text
        );

        let snap_b = engine.ledger().snapshot(Some("sess-b")).unwrap();
        assert_eq!(snap_b.session.cache_hits, 2);
        assert!(snap_b.session.tokens_saved > 0);

        // 3. Session B repeating unchanged files now hits Session B's own ReadCache ([Unchanged outline]).
        reset_outline_parse_count();
        let res_b2 = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: paths.clone(),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_b2.cache_hits, 2);
        assert_eq!(outline_parse_count(), 0);
        assert!(res_b2.text.contains("Unchanged outline"));

        // 4. `fresh: Some(true)` bypasses both ReadCache and tool_cache.
        reset_outline_parse_count();
        let res_b_fresh = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: paths.clone(),
                fresh: Some(true),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_b_fresh.cache_hits, 0);
        assert_eq!(outline_parse_count(), 2);
        assert!(res_b_fresh.text.contains("pub fn handle_v1"));

        // 5. Editing one file invalidates only that file's content_sha256 entry; unchanged sibling still reuses cache.
        std::fs::write(
            &rs_path,
            "pub struct Service {\n    pub id: u64,\n}\n\npub fn handle_v2(x: u64) -> u64 {\n    x + 2\n}\n",
        )
        .unwrap();
        // Ensure same-length writes inside the same NTFS mtime tick invalidate RAM cache cleanly.
        crate::workspace_cache::global().invalidate_file_mutation(&rs_path, false);
        reset_outline_parse_count();
        let res_c = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: paths.clone(),
                session_id: Some("sess-c".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(res_c.cache_hits, 0);
        assert_eq!(outline_parse_count(), 1);
        assert!(res_c.text.contains("pub fn handle_v2"));
        assert!(res_c.text.contains("export function ping"));
        assert!(!res_c.text.contains("Unchanged"));

        // 6. Unattributed multiplexed request (`skip_read_cache_dedup: true`) still skips re-parsing
        //    and receives full outlines without touching `default` read_records.
        reset_outline_parse_count();
        let res_unattr = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd,
                paths,
                session_id: None,
                skip_read_cache_dedup: true,
                ..Default::default()
            },
        );
        assert_eq!(res_unattr.cache_hits, 0);
        assert_eq!(outline_parse_count(), 0);
        assert!(res_unattr.text.contains("pub fn handle_v2"));
        assert!(!res_unattr.text.contains("Unchanged"));

        let default_rows: i64 = engine
            .store()
            .with_conn(|conn| {
                let count = conn.query_row(
                    "SELECT COUNT(*) FROM read_records WHERE session_id = 'default'",
                    [],
                    |r| r.get(0),
                )?;
                Ok(count)
            })
            .unwrap();
        assert_eq!(default_rows, 0);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cached_read_and_non_utf8_outline_and_slice_decoding() {
        let dir = temp_workspace("cached_non_utf8");

        // UTF-16 LE BOM source file
        let utf16_path = dir.join("utf16_widget.rs");
        let utf16_src = "pub struct Utf16Widget {\n    pub id: u32,\n}\n\npub fn render_utf16() -> u32 {\n    7\n}\n";
        let mut utf16_bytes = vec![0xFF, 0xFE];
        for unit in utf16_src.encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        std::fs::write(&utf16_path, &utf16_bytes).unwrap();

        // Non-UTF-8 single-byte encoded comment (0xE9 / 0x97) followed by valid Rust code
        let legacy_path = dir.join("legacy_cp1252.rs");
        let mut legacy_bytes = b"// caf\xE9 \x97 note\n".to_vec();
        legacy_bytes.extend_from_slice(b"pub fn legacy_handler() -> bool {\n    true\n}\n");
        std::fs::write(&legacy_path, &legacy_bytes).unwrap();

        // 1. Verify WorkspaceCache hit behavior on read_text_cached_smart
        let cache = crate::workspace_cache::WorkspaceCache::with_capacity(
            true,
            crate::workspace_cache::MAX_CACHE_CONTENT_BYTES,
        );
        let first = read_text_cached_smart(&cache, &utf16_path).unwrap();
        assert!(first.contains("pub fn render_utf16()"));
        assert_eq!(cache.stats().content_misses, 1);
        assert_eq!(cache.stats().content_hits, 0);

        let second = read_text_cached_smart(&cache, &utf16_path).unwrap();
        assert_eq!(second, first);
        assert_eq!(cache.stats().content_hits, 1);

        // 2. Verify execute_outline and execute_read_slices decode both UTF-16 and legacy bytes
        let engine = ContextEngine::open_in_memory().unwrap();
        let cwd = Some(dir.to_string_lossy().into_owned());

        let out_res = execute_outline(
            Some(&engine),
            &OutlineRequest {
                cwd: cwd.clone(),
                paths: vec!["utf16_widget.rs".to_string(), "legacy_cp1252.rs".to_string()],
                session_id: Some("sess-non-utf8".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(out_res.files_processed, 2);
        assert!(out_res.text.contains("pub struct Utf16Widget"), "{}", out_res.text);
        assert!(out_res.text.contains("pub fn render_utf16"), "{}", out_res.text);
        assert!(out_res.text.contains("pub fn legacy_handler"), "{}", out_res.text);
        assert!(!out_res.text.contains("[error:"), "{}", out_res.text);

        let slice_res = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd: cwd.clone(),
                line_ranges: Some(vec![
                    "utf16_widget.rs:5-7".to_string(),
                    "legacy_cp1252.rs:2-4".to_string(),
                ]),
                session_id: Some("sess-non-utf8".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(slice_res.files_processed, 2);
        assert!(slice_res.text.contains("pub fn render_utf16()"), "{}", slice_res.text);
        assert!(slice_res.text.contains("pub fn legacy_handler()"), "{}", slice_res.text);
        assert!(!slice_res.text.contains("[error:"), "{}", slice_res.text);

        // Repeat slice hits ReadCache stub cleanly
        let slice_repeat = execute_read_slices(
            Some(&engine),
            &ReadSlicesRequest {
                cwd,
                line_ranges: Some(vec!["utf16_widget.rs:5-7".to_string()]),
                session_id: Some("sess-non-utf8".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(slice_repeat.cache_hits, 1);
        assert!(slice_repeat.text.contains("Unchanged since read #"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
