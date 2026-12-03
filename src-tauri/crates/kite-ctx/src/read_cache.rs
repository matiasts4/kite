use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::ccr_store::CcrStore;
use crate::error::{CtxError, Result};
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::{estimate_tokens, sha256_hex};

/// Maximum age (6 hours) before `"default"` session reads stop emitting `[Unchanged]` stubs.
pub const DEFAULT_SESSION_READ_TTL_SECS: i64 = 6 * 3600;

/// Read strategy controlling how much file detail is returned to an agent.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadMode {
    Auto,
    Full,
    Signatures,
    Map,
    Diff,
    Lines(usize, usize),
}

impl ReadMode {
    pub fn parse(spec: &str) -> Result<Self> {
        let s = spec.trim().to_ascii_lowercase();
        match s.as_str() {
            "" | "auto" => Ok(Self::Auto),
            "full" => Ok(Self::Full),
            "signatures" | "sigs" => Ok(Self::Signatures),
            "map" => Ok(Self::Map),
            "diff" => Ok(Self::Diff),
            _ => {
                if let Some(rest) = s.strip_prefix("lines:") {
                    let parts: Vec<&str> = rest.split('-').collect();
                    if parts.len() == 2 {
                        let start = parts[0].trim().parse::<usize>().map_err(|_| {
                            CtxError::InvalidInput(format!("invalid line start in '{spec}'"))
                        })?;
                        let end = parts[1].trim().parse::<usize>().map_err(|_| {
                            CtxError::InvalidInput(format!("invalid line end in '{spec}'"))
                        })?;
                        if start == 0 || end < start {
                            return Err(CtxError::InvalidInput(format!(
                                "line range must satisfy 1 <= start <= end in '{spec}'"
                            )));
                        }
                        return Ok(Self::Lines(start, end));
                    }
                }
                Err(CtxError::InvalidInput(format!(
                    "unsupported read mode '{spec}' (expected auto|full|signatures|map|diff|lines:N-M)"
                )))
            }
        }
    }

    pub fn label(&self) -> String {
        match self {
            Self::Auto => "auto".to_string(),
            Self::Full => "full".to_string(),
            Self::Signatures => "signatures".to_string(),
            Self::Map => "map".to_string(),
            Self::Diff => "diff".to_string(),
            Self::Lines(s, e) => format!("lines:{s}-{e}"),
        }
    }
}

/// Lifecycle state tracked for every file read inside a session.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReadStatus {
    Fresh,
    Stale,
    Superseded,
}

impl ReadStatus {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Fresh => "fresh",
            Self::Stale => "stale",
            Self::Superseded => "superseded",
        }
    }
}

/// Result returned by [`ReadCache::read_file`].
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReadResult {
    pub path: String,
    pub sha256: String,
    pub mode: String,
    pub content: String,
    pub raw_tokens: usize,
    pub delivered_tokens: usize,
    pub tokens_saved: usize,
    pub deduplicated: bool,
    pub delta_diff: bool,
    pub ccr_hash: String,
    pub turn_index: usize,
}

struct PriorRead {
    id: i64,
    sha256: String,
    line_start: usize,
    line_end: usize,
    turn_index: usize,
    ccr_hash: String,
    content_snapshot: String,
}

/// Session-scoped read deduplicator, structural outline extractor, and diff delta engine.
#[derive(Clone)]
pub struct ReadCache {
    store: ContextStore,
    ccr: CcrStore,
}

impl ReadCache {
    pub fn new(store: ContextStore) -> Self {
        let ccr = CcrStore::new(store.clone());
        Self { store, ccr }
    }

    /// Read a file on disk using the requested [`ReadMode`] with session SHA-256 deduplication.
    pub fn read_file(
        &self,
        session_id: &str,
        path: impl AsRef<Path>,
        mode: ReadMode,
        fresh: bool,
    ) -> Result<ReadResult> {
        let raw_path = path.as_ref();
        let canonical = canonicalize_display(raw_path);
        let full_text = std::fs::read_to_string(raw_path)?;
        self.read_content(session_id, &canonical, &full_text, mode, fresh)
    }

    /// Core implementation operating directly on UTF-8 content (also used by tests).
    pub fn read_content(
        &self,
        session_id: &str,
        canonical_path: &str,
        full_text: &str,
        mode: ReadMode,
        fresh: bool,
    ) -> Result<ReadResult> {
        let file_sha = sha256_hex(full_text);
        let short_sha = &file_sha[..12];
        let total_lines = full_text.lines().count().max(1);
        let (req_start, req_end) = match mode {
            ReadMode::Lines(s, e) => (s.min(total_lines), e.min(total_lines)),
            _ => (1, total_lines),
        };

        let raw_slice = extract_slice(full_text, req_start, req_end);
        let raw_tokens = estimate_tokens(&raw_slice);

        let fresh_reads = self.fresh_reads(session_id, canonical_path)?;
        let next_turn = self.max_turn_index(session_id, canonical_path)? + 1;

        // Case 1: Unchanged file already read in this session covering the requested range.
        // Checked BEFORE `ccr.put` so stub cache hits perform zero SQLite/FTS5 writes.
        if !fresh && !matches!(mode, ReadMode::Signatures | ReadMode::Map) {
            if let Some(prev) = find_covering_fresh_read(&fresh_reads, &file_sha, req_start, req_end)
            {
                let stub = format!(
                    "[Unchanged since read #{} — sha256:{short_sha} lines:{req_start}-{req_end}. Pass --fresh or kite ctx retrieve {} for full text]",
                    prev.turn_index, prev.ccr_hash
                );
                let delivered_tokens = estimate_tokens(&stub);
                return Ok(ReadResult {
                    path: canonical_path.to_string(),
                    sha256: file_sha,
                    mode: "stub".to_string(),
                    content: stub,
                    raw_tokens,
                    delivered_tokens,
                    tokens_saved: raw_tokens.saturating_sub(delivered_tokens),
                    deduplicated: true,
                    delta_diff: false,
                    ccr_hash: prev.ccr_hash.clone(),
                    turn_index: prev.turn_index,
                });
            }
        }

        // Cache full snapshot in CCR only on cache miss / delta / structural read.
        let ccr_hash = if !full_text.is_empty() {
            self.ccr
                .put(full_text, &format!("file:{canonical_path}"), "read_cache", "read")?
        } else {
            String::new()
        };

        let latest_prior = fresh_reads.first();

        // Case 2: File changed on disk since prior read -> emit delta diff when mode is Auto or Diff.
        if let Some(prev) = latest_prior {
            if prev.sha256 != file_sha && matches!(mode, ReadMode::Auto | ReadMode::Diff) && !fresh
            {
                let diff_body = compute_line_diff(&prev.content_snapshot, full_text, canonical_path);
                let header = format!(
                    "[Modified since read #{} (sha256:{short_sha}, {total_lines} lines) — showing diff delta]",
                    prev.turn_index
                );
                let combined = format!("{header}\n{diff_body}");
                let (content, is_delta) = if estimate_tokens(&combined) < raw_tokens {
                    (combined, true)
                } else {
                    (raw_slice.clone(), false)
                };

                for old in &fresh_reads {
                    if old.sha256 != file_sha {
                        self.mark_prior_status(old.id, ReadStatus::Stale)?;
                    }
                }
                self.insert_read_record(
                    session_id,
                    canonical_path,
                    &file_sha,
                    if is_delta { "diff" } else { "full" },
                    1,
                    total_lines,
                    next_turn,
                    &ccr_hash,
                    full_text,
                    estimate_tokens(&content),
                )?;

                let delivered_tokens = estimate_tokens(&content);
                return Ok(ReadResult {
                    path: canonical_path.to_string(),
                    sha256: file_sha,
                    mode: if is_delta { "diff" } else { "full" }.to_string(),
                    content,
                    raw_tokens,
                    delivered_tokens,
                    tokens_saved: raw_tokens.saturating_sub(delivered_tokens),
                    deduplicated: false,
                    delta_diff: is_delta,
                    ccr_hash,
                    turn_index: next_turn,
                });
            }
        }

        // Case 3: Fresh delivery in requested structural/slice/full mode.
        let content = match mode {
            ReadMode::Auto | ReadMode::Full => raw_slice,
            ReadMode::Lines(_, _) => raw_slice,
            ReadMode::Signatures => extract_signatures(canonical_path, full_text),
            ReadMode::Map => extract_map(canonical_path, full_text),
            ReadMode::Diff => match latest_prior {
                Some(prev) => compute_line_diff(&prev.content_snapshot, full_text, canonical_path),
                None => raw_slice,
            },
        };

        let (stored_start, stored_end) = match mode {
            ReadMode::Signatures | ReadMode::Map => (0, 0),
            _ => (req_start, req_end),
        };

        for prev in &fresh_reads {
            if prev.sha256 != file_sha {
                self.mark_prior_status(prev.id, ReadStatus::Stale)?;
            } else if stored_start == 0 && stored_end == 0 {
                if prev.line_start == 0 && prev.line_end == 0 {
                    self.mark_prior_status(prev.id, ReadStatus::Superseded)?;
                }
            } else if prev.line_start > 0
                && stored_start <= prev.line_start
                && prev.line_end <= stored_end
            {
                self.mark_prior_status(prev.id, ReadStatus::Superseded)?;
            }
        }

        let delivered_tokens = estimate_tokens(&content);
        self.insert_read_record(
            session_id,
            canonical_path,
            &file_sha,
            &mode.label(),
            stored_start,
            stored_end,
            next_turn,
            &ccr_hash,
            full_text,
            delivered_tokens,
        )?;

        Ok(ReadResult {
            path: canonical_path.to_string(),
            sha256: file_sha,
            mode: mode.label(),
            content,
            raw_tokens,
            delivered_tokens,
            tokens_saved: raw_tokens.saturating_sub(delivered_tokens),
            deduplicated: false,
            delta_diff: false,
            ccr_hash,
            turn_index: next_turn,
        })
    }

    /// Count read records per lifecycle status (`fresh`, `stale`, `superseded`) for a session.
    pub fn lifecycle_counts(&self, session_id: &str) -> Result<(usize, usize, usize)> {
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT status, COUNT(*) FROM read_records WHERE session_id = ?1 GROUP BY status",
            )?;
            let mut rows = stmt.query(params![session_id])?;
            let (mut fresh, mut stale, mut superseded) = (0usize, 0usize, 0usize);
            while let Some(row) = rows.next()? {
                let status: String = row.get(0)?;
                let cnt: i64 = row.get(1)?;
                match status.as_str() {
                    "fresh" => fresh = cnt as usize,
                    "stale" => stale = cnt as usize,
                    "superseded" => superseded = cnt as usize,
                    _ => {}
                }
            }
            Ok((fresh, stale, superseded))
        })
    }

    fn fresh_reads(&self, session_id: &str, canonical_path: &str) -> Result<Vec<PriorRead>> {
        let min_created_at = if session_id == "default" {
            now_unix_secs() - DEFAULT_SESSION_READ_TTL_SECS
        } else {
            i64::MIN
        };
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT id, sha256, line_start, line_end, turn_index, COALESCE(ccr_hash, ''), content_snapshot
                 FROM read_records
                 WHERE session_id = ?1 AND canonical_path = ?2 AND status = 'fresh' AND created_at >= ?3
                 ORDER BY id DESC",
            )?;
            let mut rows = stmt.query(params![session_id, canonical_path, min_created_at])?;
            let mut out = Vec::new();
            while let Some(r) = rows.next()? {
                out.push(PriorRead {
                    id: r.get(0)?,
                    sha256: r.get(1)?,
                    line_start: r.get::<_, i64>(2)? as usize,
                    line_end: r.get::<_, i64>(3)? as usize,
                    turn_index: r.get::<_, i64>(4)? as usize,
                    ccr_hash: r.get(5)?,
                    content_snapshot: r.get(6)?,
                });
            }
            Ok(out)
        })
    }

    fn max_turn_index(&self, session_id: &str, canonical_path: &str) -> Result<usize> {
        self.store.with_conn(|conn| {
            let max_turn: i64 = conn.query_row(
                "SELECT COALESCE(MAX(turn_index), 0) FROM read_records WHERE session_id = ?1 AND canonical_path = ?2",
                params![session_id, canonical_path],
                |r| r.get(0),
            )?;
            Ok(max_turn.max(0) as usize)
        })
    }

    fn mark_prior_status(&self, id: i64, status: ReadStatus) -> Result<()> {
        self.store.with_conn(|conn| {
            conn.execute(
                "UPDATE read_records SET status = ?1 WHERE id = ?2",
                params![status.as_str(), id],
            )?;
            Ok(())
        })
    }

    #[allow(clippy::too_many_arguments)]
    fn insert_read_record(
        &self,
        session_id: &str,
        canonical_path: &str,
        sha256: &str,
        mode: &str,
        line_start: usize,
        line_end: usize,
        turn_index: usize,
        ccr_hash: &str,
        content_snapshot: &str,
        tokens: usize,
    ) -> Result<()> {
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO read_records (
                    session_id, canonical_path, sha256, mode, line_start, line_end,
                    turn_index, status, ccr_hash, content_snapshot, tokens, created_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 'fresh', ?8, ?9, ?10, ?11)",
                params![
                    session_id,
                    canonical_path,
                    sha256,
                    mode,
                    line_start as i64,
                    line_end as i64,
                    turn_index as i64,
                    ccr_hash,
                    content_snapshot,
                    tokens as i64,
                    now
                ],
            )?;
            Ok(())
        })
    }
}

fn find_covering_fresh_read<'a>(
    fresh_reads: &'a [PriorRead],
    file_sha: &str,
    req_start: usize,
    req_end: usize,
) -> Option<&'a PriorRead> {
    if req_start == 0 || req_end < req_start {
        return None;
    }
    let matching: Vec<&PriorRead> = fresh_reads
        .iter()
        .filter(|r| r.sha256 == file_sha && r.line_start > 0 && r.line_end >= r.line_start)
        .collect();
    if matching.is_empty() {
        return None;
    }
    if let Some(direct) = matching
        .iter()
        .copied()
        .find(|r| r.line_start <= req_start && req_end <= r.line_end)
    {
        return Some(direct);
    }
    // Check interval-union coverage across multiple fresh slices (e.g. 1-50 + 51-100 covers 1-100).
    let mut intervals: Vec<(usize, usize)> =
        matching.iter().map(|r| (r.line_start, r.line_end)).collect();
    intervals.sort_unstable();
    let mut covered_until = req_start - 1;
    for (s, e) in intervals {
        if s > covered_until + 1 {
            break;
        }
        covered_until = covered_until.max(e);
        if covered_until >= req_end {
            return matching.first().copied();
        }
    }
    None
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

fn extract_slice(text: &str, start: usize, end: usize) -> String {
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

/// Structured symbol span extracted by the multi-language structural outliner.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OutlineSymbol {
    pub start_line: usize,
    pub end_line: usize,
    pub signature: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LangGroup {
    Rust,
    TsJs,
    Python,
    Go,
    CCpp,
    Java,
    Kotlin,
    CSharp,
    Swift,
    HtmlComponent,
    Css,
    Shell,
    Markdown,
    Json,
    YamlToml,
    Sql,
    RubyPhp,
    Generic,
}

impl LangGroup {
    fn from_path(path: &str) -> Self {
        let p = Path::new(path);
        let ext = p
            .extension()
            .and_then(|e| e.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        match ext.as_str() {
            "rs" => Self::Rust,
            "ts" | "tsx" | "js" | "jsx" | "mjs" | "mts" | "cjs" | "cts" => Self::TsJs,
            "py" | "pyi" => Self::Python,
            "go" => Self::Go,
            "c" | "h" | "cpp" | "cc" | "cxx" | "hpp" | "hh" | "hxx" => Self::CCpp,
            "java" => Self::Java,
            "kt" | "kts" => Self::Kotlin,
            "cs" => Self::CSharp,
            "swift" => Self::Swift,
            "html" | "htm" | "vue" | "svelte" | "astro" => Self::HtmlComponent,
            "css" | "scss" | "less" => Self::Css,
            "sh" | "bash" | "zsh" | "ps1" | "psm1" => Self::Shell,
            "md" | "mdx" => Self::Markdown,
            "json" | "jsonc" => Self::Json,
            "yaml" | "yml" | "toml" => Self::YamlToml,
            "sql" => Self::Sql,
            "rb" | "php" => Self::RubyPhp,
            _ => {
                let name = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                if name == "makefile" || name == "dockerfile" {
                    Self::Shell
                } else {
                    Self::Generic
                }
            }
        }
    }

    fn is_toml(path: &str) -> bool {
        Path::new(path)
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("toml"))
    }
}

#[derive(Default)]
struct LexerState {
    block_comment_depth: usize,
    raw_string_hashes: Option<usize>,
    py_triple_quote: Option<&'static str>,
    backtick_string: bool,
    html_comment: bool,
    md_fence: Option<char>,
    embedded_lang: Option<LangGroup>,
}

fn scan_code_line(line: &str, lang: LangGroup, state: &mut LexerState) -> String {
    if lang == LangGroup::Markdown {
        let t = line.trim_start();
        if let Some(fence_ch) = state.md_fence {
            let expected = if fence_ch == '`' { "```" } else { "~~~" };
            if t.starts_with(expected) {
                state.md_fence = None;
            }
            return String::new();
        }
        if t.starts_with("```") {
            state.md_fence = Some('`');
            return String::new();
        }
        if t.starts_with("~~~") {
            state.md_fence = Some('~');
            return String::new();
        }
        return line.to_string();
    }

    if lang == LangGroup::Python {
        return scan_python_line(line, state);
    }

    if lang == LangGroup::HtmlComponent {
        let trimmed_lower = line.trim().to_ascii_lowercase();
        if state.html_comment {
            if let Some(end) = line.find("-->") {
                state.html_comment = false;
                return line[end + 3..].to_string();
            }
            return String::new();
        }
        if let Some(start) = line.find("<!--") {
            if let Some(rel_end) = line[start + 4..].find("-->") {
                let mut out = String::with_capacity(line.len());
                out.push_str(&line[..start]);
                out.push_str(&line[start + 4 + rel_end + 3..]);
                return out;
            }
            state.html_comment = true;
            return line[..start].to_string();
        }
        if let Some(inner) = state.embedded_lang {
            if (inner == LangGroup::TsJs && trimmed_lower.starts_with("</script"))
                || (inner == LangGroup::Css && trimmed_lower.starts_with("</style"))
            {
                state.embedded_lang = None;
                return line.to_string();
            }
            return scan_c_like_line(line, inner, state);
        }
        if trimmed_lower.starts_with("<script") && !trimmed_lower.contains("</script") {
            state.embedded_lang = Some(LangGroup::TsJs);
        } else if trimmed_lower.starts_with("<style") && !trimmed_lower.contains("</style") {
            state.embedded_lang = Some(LangGroup::Css);
        }
        return line.to_string();
    }

    if matches!(lang, LangGroup::YamlToml | LangGroup::Shell) {
        return strip_hash_comment(line);
    }

    scan_c_like_line(line, lang, state)
}

fn strip_hash_comment(line: &str) -> String {
    let bytes = line.as_bytes();
    let mut in_single = false;
    let mut in_double = false;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if in_double {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_double = false;
            }
        } else if in_single {
            if b == b'\'' {
                in_single = false;
            }
        } else {
            match b {
                b'"' => in_double = true,
                b'\'' => in_single = true,
                b'#' => return line[..i].to_string(),
                _ => {}
            }
        }
        i += 1;
    }
    line.to_string()
}

fn scan_python_line(line: &str, state: &mut LexerState) -> String {
    let bytes = line.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    let mut in_quote: Option<u8> = None;

    while i < bytes.len() {
        if let Some(delim) = state.py_triple_quote {
            let db = delim.as_bytes();
            if i + 3 <= bytes.len() && &bytes[i..i + 3] == db {
                state.py_triple_quote = None;
                i += 3;
                continue;
            }
            i += 1;
            continue;
        }

        if let Some(q) = in_quote {
            out.push(bytes[i]);
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1]);
                i += 2;
                continue;
            }
            if bytes[i] == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }

        if i + 3 <= bytes.len() && &bytes[i..i + 3] == b"\"\"\"" {
            state.py_triple_quote = Some("\"\"\"");
            i += 3;
            continue;
        }
        if i + 3 <= bytes.len() && &bytes[i..i + 3] == b"'''" {
            state.py_triple_quote = Some("'''");
            i += 3;
            continue;
        }
        if bytes[i] == b'#' {
            break;
        }
        if bytes[i] == b'"' || bytes[i] == b'\'' {
            in_quote = Some(bytes[i]);
        }
        out.push(bytes[i]);
        i += 1;
    }

    String::from_utf8_lossy(&out).into_owned()
}

fn scan_c_like_line(line: &str, lang: LangGroup, state: &mut LexerState) -> String {
    let bytes = line.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0usize;
    let mut in_quote: Option<u8> = None;

    while i < bytes.len() {
        if let Some(hashes) = state.raw_string_hashes {
            if bytes[i] == b'"' {
                let mut matched = true;
                for h in 0..hashes {
                    if bytes.get(i + 1 + h) != Some(&b'#') {
                        matched = false;
                        break;
                    }
                }
                if matched {
                    state.raw_string_hashes = None;
                    i += 1 + hashes;
                    continue;
                }
            }
            i += 1;
            continue;
        }

        if state.block_comment_depth > 0 {
            if lang == LangGroup::Rust && i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
                state.block_comment_depth += 1;
                i += 2;
                continue;
            }
            if i + 1 < bytes.len() && bytes[i] == b'*' && bytes[i + 1] == b'/' {
                state.block_comment_depth -= 1;
                i += 2;
                continue;
            }
            i += 1;
            continue;
        }

        if state.backtick_string {
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if bytes[i] == b'`' {
                state.backtick_string = false;
            }
            i += 1;
            continue;
        }

        if let Some(q) = in_quote {
            out.push(bytes[i]);
            if bytes[i] == b'\\' && i + 1 < bytes.len() {
                out.push(bytes[i + 1]);
                i += 2;
                continue;
            }
            if bytes[i] == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }

        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'*' {
            state.block_comment_depth = 1;
            i += 2;
            continue;
        }
        if i + 1 < bytes.len() && bytes[i] == b'/' && bytes[i + 1] == b'/' {
            break;
        }
        if lang == LangGroup::Sql && i + 1 < bytes.len() && bytes[i] == b'-' && bytes[i + 1] == b'-' {
            break;
        }
        if lang == LangGroup::RubyPhp && bytes[i] == b'#' {
            break;
        }

        if lang == LangGroup::Rust {
            if let Some((prefix_len, hashes)) = match_rust_raw_string_start(bytes, i) {
                state.raw_string_hashes = Some(hashes);
                out.extend_from_slice(b"\"\"");
                i += prefix_len;
                continue;
            }
        }

        if matches!(lang, LangGroup::TsJs | LangGroup::Go) && bytes[i] == b'`' {
            state.backtick_string = true;
            out.extend_from_slice(b"\"\"");
            i += 1;
            continue;
        }

        if bytes[i] == b'"'
            || (bytes[i] == b'\''
                && (lang != LangGroup::Rust || !is_rust_lifetime(bytes, i)))
        {
            in_quote = Some(bytes[i]);
        }

        out.push(bytes[i]);
        i += 1;
    }

    String::from_utf8_lossy(&out).into_owned()
}

fn match_rust_raw_string_start(bytes: &[u8], i: usize) -> Option<(usize, usize)> {
    let prev_ok = i == 0 || !(bytes[i - 1].is_ascii_alphanumeric() || bytes[i - 1] == b'_');
    if !prev_ok {
        return None;
    }
    let start_r = if bytes[i] == b'r' {
        i
    } else if (bytes[i] == b'b' || bytes[i] == b'c') && bytes.get(i + 1) == Some(&b'r') {
        i + 1
    } else {
        return None;
    };
    let mut j = start_r + 1;
    let mut hashes = 0usize;
    while bytes.get(j) == Some(&b'#') {
        hashes += 1;
        j += 1;
    }
    if bytes.get(j) == Some(&b'"') {
        Some((j + 1 - i, hashes))
    } else {
        None
    }
}

fn is_rust_lifetime(bytes: &[u8], i: usize) -> bool {
    let Some(&next) = bytes.get(i + 1) else {
        return false;
    };
    if !next.is_ascii_alphabetic() && next != b'_' {
        return false;
    }
    // Char literal `'a'` has closing quote two bytes after; lifetime `'a` / `'static` does not.
    bytes.get(i + 2) != Some(&b'\'')
}

fn count_brace_delta(code_line: &str) -> (usize, usize) {
    let bytes = code_line.as_bytes();
    let mut opens = 0usize;
    let mut closes = 0usize;
    let mut in_quote: Option<u8> = None;
    let mut i = 0usize;
    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == b'\\' && i + 1 < bytes.len() {
                i += 2;
                continue;
            }
            if b == q {
                in_quote = None;
            }
        } else if b == b'"' || b == b'\'' {
            in_quote = Some(b);
        } else if b == b'{' {
            opens += 1;
        } else if b == b'}' {
            closes += 1;
        }
        i += 1;
    }
    (opens, closes)
}

fn starts_with_any(s: &str, prefixes: &[&str]) -> bool {
    prefixes.iter().any(|p| s.starts_with(p))
}

fn matches_symbol_line(
    trimmed: &str,
    raw_line: &str,
    lang: LangGroup,
    brace_depth: usize,
    is_toml: bool,
) -> bool {
    if trimmed.is_empty() {
        return false;
    }
    match lang {
        LangGroup::Rust => matches_rust_symbol(trimmed, brace_depth),
        LangGroup::TsJs => matches_ts_js_symbol(trimmed, brace_depth),
        LangGroup::Python => {
            trimmed.starts_with("def ")
                || trimmed.starts_with("async def ")
                || trimmed.starts_with("class ")
        }
        LangGroup::Go => {
            trimmed.starts_with("package ")
                || trimmed.starts_with("func ")
                || trimmed.starts_with("type ")
                || (brace_depth == 0
                    && (trimmed.starts_with("const ") || trimmed.starts_with("var ")))
        }
        LangGroup::CCpp => matches_c_cpp_symbol(trimmed, brace_depth),
        LangGroup::Java => matches_java_symbol(trimmed, brace_depth),
        LangGroup::Kotlin => matches_kotlin_symbol(trimmed),
        LangGroup::CSharp => matches_csharp_symbol(trimmed, brace_depth),
        LangGroup::Swift => matches_swift_symbol(trimmed),
        LangGroup::HtmlComponent => matches_html_symbol(trimmed),
        LangGroup::Css => matches_css_symbol(trimmed, brace_depth),
        LangGroup::Shell => matches_shell_symbol(trimmed),
        LangGroup::Markdown => trimmed.starts_with('#'),
        LangGroup::Json => matches_json_symbol(trimmed, brace_depth),
        LangGroup::YamlToml => {
            if is_toml {
                (trimmed.starts_with('[') && trimmed.ends_with(']'))
                    || (!raw_line.starts_with(' ')
                        && !raw_line.starts_with('\t')
                        && trimmed.contains('='))
            } else {
                let indent = raw_line.len() - raw_line.trim_start().len();
                indent <= 2
                    && !trimmed.starts_with('-')
                    && trimmed.contains(':')
                    && (trimmed.ends_with(':') || trimmed.contains(": "))
            }
        }
        LangGroup::Sql => {
            let up = trimmed.to_ascii_uppercase();
            starts_with_any(
                &up,
                &[
                    "CREATE TABLE ",
                    "CREATE OR REPLACE ",
                    "CREATE VIEW ",
                    "CREATE UNIQUE INDEX ",
                    "CREATE INDEX ",
                    "CREATE FUNCTION ",
                    "CREATE PROCEDURE ",
                    "CREATE TRIGGER ",
                    "CREATE TYPE ",
                    "ALTER TABLE ",
                ],
            )
        }
        LangGroup::RubyPhp => starts_with_any(
            trimmed,
            &[
                "module ",
                "class ",
                "def ",
                "namespace ",
                "interface ",
                "trait ",
                "enum ",
                "function ",
                "public function ",
                "private function ",
                "protected function ",
                "static function ",
            ],
        ),
        LangGroup::Generic => starts_with_any(
            trimmed,
            &[
                "fn ",
                "pub fn ",
                "def ",
                "class ",
                "function ",
                "export ",
                "func ",
                "type ",
                "struct ",
                "interface ",
                "#",
            ],
        ),
    }
}

fn matches_rust_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if trimmed.starts_with("macro_rules!") {
        return true;
    }
    let after_vis = if let Some(rest) = trimmed.strip_prefix("pub") {
        let rest = rest.trim_start();
        if rest.starts_with('(') {
            if let Some(close) = rest.find(')') {
                rest[close + 1..].trim_start()
            } else {
                return false;
            }
        } else if trimmed.starts_with("pub ") {
            rest
        } else {
            trimmed
        }
    } else {
        trimmed
    };

    let is_vis_pub = trimmed.starts_with("pub ") || trimmed.starts_with("pub(");
    if starts_with_any(
        after_vis,
        &[
            "fn ",
            "async fn ",
            "unsafe fn ",
            "const fn ",
            "const unsafe fn ",
            "async unsafe fn ",
            "extern ",
            "struct ",
            "enum ",
            "trait ",
            "unsafe trait ",
            "impl ",
            "impl<",
            "unsafe impl ",
            "mod ",
        ],
    ) {
        return true;
    }
    if (is_vis_pub || brace_depth <= 1)
        && starts_with_any(after_vis, &["const ", "static ", "type "])
        && !after_vis.starts_with("const fn ")
    {
        return true;
    }
    false
}

fn matches_ts_js_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if starts_with_any(
        trimmed,
        &[
            "export ",
            "function ",
            "async function ",
            "interface ",
            "type ",
            "class ",
            "abstract class ",
            "enum ",
            "declare ",
            "namespace ",
            "describe(",
            "describe (",
            "it(",
            "it (",
            "test(",
            "test (",
            "suite(",
        ],
    ) {
        return true;
    }
    // Express/router route registrations
    if starts_with_any(
        trimmed,
        &[
            "app.get(",
            "app.post(",
            "app.put(",
            "app.patch(",
            "app.delete(",
            "app.use(",
            "router.get(",
            "router.post(",
            "router.put(",
            "router.patch(",
            "router.delete(",
            "router.use(",
        ],
    ) {
        return true;
    }
    // Top-level arrow functions / components
    if brace_depth == 0
        && (trimmed.starts_with("const ") || trimmed.starts_with("let "))
        && (trimmed.contains("=>") || trimmed.contains("= function"))
    {
        return true;
    }
    // Class methods & access-modified members inside a class/object block
    if brace_depth >= 1 {
        if starts_with_any(
            trimmed,
            &[
                "public ",
                "private ",
                "protected ",
                "static ",
                "async ",
                "readonly ",
                "constructor(",
                "get ",
                "set ",
            ],
        ) && trimmed.contains('(')
        {
            return true;
        }
        // `methodName(args) {` or `methodName(args): ReturnType {`
        if let Some(paren) = trimmed.find('(') {
            let head = trimmed[..paren].trim();
            if !head.is_empty()
                && head
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'$')
                && !matches!(
                    head,
                    "if" | "for" | "while" | "switch" | "catch" | "return" | "throw" | "await"
                )
                && (trimmed.ends_with('{') || trimmed.contains("): "))
            {
                return true;
            }
        }
    }
    false
}

fn matches_c_cpp_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if starts_with_any(
        trimmed,
        &[
            "struct ",
            "class ",
            "enum ",
            "union ",
            "namespace ",
            "template<",
            "template <",
            "typedef ",
            "#define ",
        ],
    ) {
        return true;
    }
    brace_depth <= 1
        && trimmed.contains('(')
        && (trimmed.ends_with('{') || trimmed.ends_with(')') || trimmed.ends_with(';'))
        && !starts_with_any(
            trimmed,
            &["if ", "if(", "for ", "for(", "while ", "while(", "switch ", "switch(", "return "],
        )
}

fn matches_java_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if starts_with_any(
        trimmed,
        &["package ", "class ", "interface ", "enum ", "record ", "@interface "],
    ) {
        return true;
    }
    brace_depth <= 2
        && starts_with_any(
            trimmed,
            &[
                "public ",
                "private ",
                "protected ",
                "static ",
                "abstract ",
                "final ",
                "synchronized ",
            ],
        )
        && (trimmed.contains("class ")
            || trimmed.contains("interface ")
            || trimmed.contains("enum ")
            || trimmed.contains("record ")
            || trimmed.contains('('))
}

fn matches_kotlin_symbol(trimmed: &str) -> bool {
    starts_with_any(
        trimmed,
        &[
            "package ",
            "class ",
            "data class ",
            "sealed class ",
            "sealed interface ",
            "enum class ",
            "interface ",
            "object ",
            "fun ",
            "suspend fun ",
            "inline fun ",
            "override fun ",
            "private fun ",
            "internal fun ",
            "protected fun ",
            "typealias ",
        ],
    )
}

fn matches_csharp_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if starts_with_any(
        trimmed,
        &[
            "namespace ",
            "class ",
            "struct ",
            "interface ",
            "enum ",
            "record ",
            "delegate ",
        ],
    ) {
        return true;
    }
    brace_depth <= 2
        && starts_with_any(
            trimmed,
            &[
                "public ",
                "private ",
                "internal ",
                "protected ",
                "static ",
                "async ",
                "override ",
                "virtual ",
            ],
        )
        && (trimmed.contains("class ")
            || trimmed.contains("struct ")
            || trimmed.contains("interface ")
            || trimmed.contains("record ")
            || trimmed.contains('('))
}

fn matches_swift_symbol(trimmed: &str) -> bool {
    starts_with_any(
        trimmed,
        &[
            "struct ",
            "class ",
            "enum ",
            "protocol ",
            "extension ",
            "actor ",
            "func ",
            "init(",
            "typealias ",
            "public ",
            "private ",
            "internal ",
            "open ",
            "fileprivate ",
        ],
    )
}

fn matches_html_symbol(trimmed: &str) -> bool {
    let lower = trimmed.to_ascii_lowercase();
    starts_with_any(
        &lower,
        &[
            "<template",
            "<script",
            "<style",
            "<main",
            "<header",
            "<footer",
            "<nav",
            "<section",
            "<form",
            "<dialog",
            "<h1",
            "<h2",
            "<h3",
            "<slot",
        ],
    ) || (lower.starts_with('<') && !lower.starts_with("</") && lower.contains(" id="))
}

fn matches_css_symbol(trimmed: &str, brace_depth: usize) -> bool {
    if starts_with_any(
        trimmed,
        &["@media ", "@keyframes ", "@layer ", "@mixin ", "@function ", "@font-face"],
    ) {
        return true;
    }
    if brace_depth == 0 && trimmed.ends_with('{') {
        return true;
    }
    trimmed.starts_with("--") && trimmed.contains(':') && brace_depth <= 1
}

fn matches_shell_symbol(trimmed: &str) -> bool {
    if starts_with_any(trimmed, &["function ", "filter ", "class ", "enum ", "alias "]) {
        return true;
    }
    if let Some(idx) = trimmed.find("()") {
        let name = trimmed[..idx].trim();
        return !name.is_empty()
            && name
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-');
    }
    false
}

fn matches_json_symbol(trimmed: &str, brace_depth: usize) -> bool {
    brace_depth >= 1
        && brace_depth <= 2
        && trimmed.starts_with('"')
        && trimmed.contains("\":")
}

/// Extract structured symbols with `[start_line, end_line]` spans across 15+ language/config groups,
/// skipping block comments (`/* ... */`), Rust raw strings (`r#"..."#`), template literals,
/// Markdown fenced code blocks, and Python triple-quoted docstrings.
pub fn extract_outline_symbols(path: &str, text: &str) -> Vec<OutlineSymbol> {
    let lang = LangGroup::from_path(path);
    let is_toml = LangGroup::is_toml(path);
    let lines: Vec<&str> = text.lines().collect();
    if lines.is_empty() {
        return Vec::new();
    }

    let mut symbols: Vec<OutlineSymbol> = Vec::new();
    let mut state = LexerState::default();
    let mut brace_depth = 0usize;
    let mut open_brace_syms: Vec<(usize, usize)> = Vec::new();
    let mut indent_stack: Vec<(usize, usize)> = Vec::new();
    let mut md_stack: Vec<(usize, usize)> = Vec::new();
    let mut toml_open: Option<usize> = None;
    let mut pending_brace_sym: Option<(usize, usize)> = None;

    for (idx, raw_line) in lines.iter().enumerate() {
        let line_no = idx + 1;
        let effective_lang = if lang == LangGroup::HtmlComponent {
            state.embedded_lang.unwrap_or(LangGroup::HtmlComponent)
        } else {
            lang
        };
        let code_line = scan_code_line(raw_line, lang, &mut state);
        let trimmed = code_line.trim();
        let (opens, closes) = count_brace_delta(&code_line);
        let depth_before = brace_depth;

        if matches_symbol_line(trimmed, raw_line, effective_lang, depth_before, is_toml) {
            let sym_idx = symbols.len();
            let sig = raw_line.trim_end().to_string();
            symbols.push(OutlineSymbol {
                start_line: line_no,
                end_line: line_no,
                signature: sig,
            });

            match effective_lang {
                LangGroup::Markdown => {
                    let level = trimmed.bytes().take_while(|&b| b == b'#').count();
                    while let Some(&(prev_idx, prev_lvl)) = md_stack.last() {
                        if prev_lvl >= level {
                            symbols[prev_idx].end_line = line_no.saturating_sub(1).max(symbols[prev_idx].start_line);
                            md_stack.pop();
                        } else {
                            break;
                        }
                    }
                    md_stack.push((sym_idx, level));
                }
                LangGroup::Python => {
                    let indent = raw_line.len() - raw_line.trim_start().len();
                    while let Some(&(prev_idx, prev_indent)) = indent_stack.last() {
                        if prev_indent >= indent {
                            symbols[prev_idx].end_line = line_no.saturating_sub(1).max(symbols[prev_idx].start_line);
                            indent_stack.pop();
                        } else {
                            break;
                        }
                    }
                    indent_stack.push((sym_idx, indent));
                }
                LangGroup::YamlToml if is_toml && trimmed.starts_with('[') => {
                    if let Some(prev_idx) = toml_open.take() {
                        symbols[prev_idx].end_line = line_no.saturating_sub(1).max(symbols[prev_idx].start_line);
                    }
                    toml_open = Some(sym_idx);
                }
                _ => {
                    if opens > closes {
                        open_brace_syms.push((sym_idx, depth_before));
                        pending_brace_sym = None;
                    } else if opens == 0 && !trimmed.ends_with(';') {
                        pending_brace_sym = Some((sym_idx, depth_before));
                    }
                }
            }
        } else if let Some((sym_idx, target_depth)) = pending_brace_sym {
            if opens > closes {
                open_brace_syms.push((sym_idx, target_depth));
                pending_brace_sym = None;
            } else if trimmed.ends_with(';') || line_no > symbols[sym_idx].start_line + 4 {
                pending_brace_sym = None;
            }
        }

        brace_depth = brace_depth + opens;
        for _ in 0..closes {
            brace_depth = brace_depth.saturating_sub(1);
            while let Some(&(sym_idx, target_depth)) = open_brace_syms.last() {
                if brace_depth <= target_depth {
                    symbols[sym_idx].end_line = line_no;
                    open_brace_syms.pop();
                } else {
                    break;
                }
            }
        }
    }

    let total_lines = lines.len();
    for (sym_idx, _) in md_stack {
        symbols[sym_idx].end_line = total_lines;
    }
    for (sym_idx, _) in indent_stack {
        symbols[sym_idx].end_line = total_lines;
    }
    if let Some(prev_idx) = toml_open {
        symbols[prev_idx].end_line = total_lines;
    }

    symbols
}

/// Format extracted structural symbols as compact `[start-end] signature` outline lines.
pub fn extract_file_outline(path: &str, text: &str) -> String {
    let symbols = extract_outline_symbols(path, text);
    if symbols.is_empty() {
        return extract_slice(text, 1, 30);
    }
    symbols
        .into_iter()
        .map(|s| format!("[{}-{}] {}", s.start_line, s.end_line, s.signature))
        .collect::<Vec<_>>()
        .join("\n")
}

/// Extract structural API signatures (imports, types, functions, exports, markdown headings)
/// in pure Rust without heavy parser runtimes.
pub fn extract_signatures(path: &str, content: &str) -> String {
    let symbols = extract_outline_symbols(path, content);
    if symbols.is_empty() {
        extract_slice(content, 1, 30)
    } else {
        symbols
            .into_iter()
            .map(|s| format!("{}: {}", s.start_line, s.signature))
            .collect::<Vec<_>>()
            .join("\n")
    }
}

/// Extract high-level module map (imports + declarations + line count).
pub fn extract_map(path: &str, content: &str) -> String {
    let total = content.lines().count();
    let lang = LangGroup::from_path(path);
    let mut state = LexerState::default();
    let mut imports = Vec::new();

    for (idx, line) in content.lines().enumerate() {
        let code = scan_code_line(line, lang, &mut state);
        let t = code.trim();
        if t.starts_with("use ")
            || t.starts_with("import ")
            || t.starts_with("from ")
            || t.starts_with("#include ")
            || t.starts_with("require(")
        {
            imports.push(format!("{}: {}", idx + 1, line.trim()));
        }
    }

    let sigs = extract_signatures(path, content);
    let mut out = vec![format!("file: {path} ({total} lines)")];
    if !imports.is_empty() {
        out.push(format!("imports ({}):", imports.len()));
        out.extend(imports.into_iter().take(20));
    }
    if !sigs.is_empty() {
        out.push("symbols:".to_string());
        out.push(sigs);
    }
    out.join("\n")
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DiffOp<'a> {
    Keep(usize, usize, &'a str),
    Del(usize, &'a str),
    Add(usize, &'a str),
}

const MAX_MYERS_EDIT_DISTANCE: usize = 2000;

/// Pure-Rust line-level Myers/patience diff yielding unified-style `@@` hunks.
pub fn compute_line_diff(old: &str, new: &str, path: &str) -> String {
    let a: Vec<&str> = old.lines().collect();
    let b: Vec<&str> = new.lines().collect();
    if a == b {
        return String::new();
    }

    let mut prefix = 0usize;
    while prefix < a.len() && prefix < b.len() && a[prefix] == b[prefix] {
        prefix += 1;
    }
    let mut suffix = 0usize;
    while suffix < a.len() - prefix
        && suffix < b.len() - prefix
        && a[a.len() - 1 - suffix] == b[b.len() - 1 - suffix]
    {
        suffix += 1;
    }

    let mut ops = Vec::with_capacity(a.len().max(b.len()) + 16);
    for (i, line) in a[..prefix].iter().enumerate() {
        ops.push(DiffOp::Keep(i + 1, i + 1, line));
    }

    let a_mid = &a[prefix..a.len() - suffix];
    let b_mid = &b[prefix..b.len() - suffix];
    diff_slice_bounded(a_mid, b_mid, prefix, prefix, &mut ops);

    let a_suf_start = a.len() - suffix;
    let b_suf_start = b.len() - suffix;
    for k in 0..suffix {
        ops.push(DiffOp::Keep(
            a_suf_start + k + 1,
            b_suf_start + k + 1,
            a[a_suf_start + k],
        ));
    }

    let changed_indices: Vec<usize> = ops
        .iter()
        .enumerate()
        .filter(|(_, op)| !matches!(op, DiffOp::Keep(_, _, _)))
        .map(|(idx, _)| idx)
        .collect();

    if changed_indices.is_empty() {
        return String::new();
    }

    let mut out = vec![format!("--- {path}"), format!("+++ {path}")];
    let context = 2usize;
    let mut idx = 0usize;
    while idx < changed_indices.len() {
        let start = changed_indices[idx].saturating_sub(context);
        let mut end = (changed_indices[idx] + context + 1).min(ops.len());
        while idx + 1 < changed_indices.len()
            && changed_indices[idx + 1].saturating_sub(context) <= end
        {
            idx += 1;
            end = (changed_indices[idx] + context + 1).min(ops.len());
        }

        let old_start = ops[start..end]
            .iter()
            .find_map(|op| match op {
                DiffOp::Keep(o, _, _) | DiffOp::Del(o, _) => Some(*o),
                DiffOp::Add(_, _) => None,
            })
            .unwrap_or(1);
        let new_start = ops[start..end]
            .iter()
            .find_map(|op| match op {
                DiffOp::Keep(_, n, _) | DiffOp::Add(n, _) => Some(*n),
                DiffOp::Del(_, _) => None,
            })
            .unwrap_or(1);
        out.push(format!("@@ -{old_start} +{new_start} @@"));

        for op in &ops[start..end] {
            match op {
                DiffOp::Keep(_, _, line) => out.push(format!(" {line}")),
                DiffOp::Del(_, line) => out.push(format!("-{line}")),
                DiffOp::Add(_, line) => out.push(format!("+{line}")),
            }
        }
        idx += 1;
    }

    out.join("\n")
}

fn diff_slice_bounded<'a>(
    a: &[&'a str],
    b: &[&'a str],
    a_off: usize,
    b_off: usize,
    ops: &mut Vec<DiffOp<'a>>,
) {
    if a.is_empty() {
        for (j, line) in b.iter().enumerate() {
            ops.push(DiffOp::Add(b_off + j + 1, line));
        }
        return;
    }
    if b.is_empty() {
        for (i, line) in a.iter().enumerate() {
            ops.push(DiffOp::Del(a_off + i + 1, line));
        }
        return;
    }

    if myers_diff_into(a, b, a_off, b_off, MAX_MYERS_EDIT_DISTANCE, ops) {
        return;
    }

    // Patience anchor fallback for gigantic wholesale rewrites exceeding MAX_MYERS_EDIT_DISTANCE.
    let anchors = patience_anchors(a, b);
    if anchors.is_empty() {
        for (i, line) in a.iter().enumerate() {
            ops.push(DiffOp::Del(a_off + i + 1, line));
        }
        for (j, line) in b.iter().enumerate() {
            ops.push(DiffOp::Add(b_off + j + 1, line));
        }
        return;
    }

    let mut prev_a = 0usize;
    let mut prev_b = 0usize;
    for (ai, bj) in anchors {
        if ai > prev_a || bj > prev_b {
            diff_slice_bounded(&a[prev_a..ai], &b[prev_b..bj], a_off + prev_a, b_off + prev_b, ops);
        }
        ops.push(DiffOp::Keep(a_off + ai + 1, b_off + bj + 1, a[ai]));
        prev_a = ai + 1;
        prev_b = bj + 1;
    }
    if prev_a < a.len() || prev_b < b.len() {
        diff_slice_bounded(&a[prev_a..], &b[prev_b..], a_off + prev_a, b_off + prev_b, ops);
    }
}

fn myers_diff_into<'a>(
    a: &[&'a str],
    b: &[&'a str],
    a_off: usize,
    b_off: usize,
    max_d_cap: usize,
    ops: &mut Vec<DiffOp<'a>>,
) -> bool {
    let m = a.len();
    let n = b.len();
    let max_d = max_d_cap.min(m + n);
    let offset = max_d as isize;
    let mut v = vec![0isize; 2 * max_d + 1];
    let mut trace: Vec<Vec<isize>> = Vec::new();

    for d in 0..=max_d {
        trace.push(v.clone());
        let d_isize = d as isize;
        for k in (-d_isize..=d_isize).step_by(2) {
            let go_down = k == -d_isize
                || (k != d_isize && v[(k - 1 + offset) as usize] < v[(k + 1 + offset) as usize]);
            let mut x = if go_down {
                v[(k + 1 + offset) as usize]
            } else {
                v[(k - 1 + offset) as usize] + 1
            };
            let mut y = x - k;
            while (x as usize) < m && (y as usize) < n && a[x as usize] == b[y as usize] {
                x += 1;
                y += 1;
            }
            v[(k + offset) as usize] = x;

            if (x as usize) >= m && (y as usize) >= n {
                let mut rev_ops = Vec::with_capacity(m + n);
                let mut cx = m as isize;
                let mut cy = n as isize;
                for step in (0..=d).rev() {
                    if step == 0 {
                        while cx > 0 && cy > 0 {
                            cx -= 1;
                            cy -= 1;
                            rev_ops.push(DiffOp::Keep(
                                a_off + cx as usize + 1,
                                b_off + cy as usize + 1,
                                a[cx as usize],
                            ));
                        }
                        break;
                    }
                    let prev_v = &trace[step];
                    let step_isize = step as isize;
                    let ck = cx - cy;
                    let prev_k = if ck == -step_isize
                        || (ck != step_isize
                            && prev_v[(ck - 1 + offset) as usize]
                                < prev_v[(ck + 1 + offset) as usize])
                    {
                        ck + 1
                    } else {
                        ck - 1
                    };
                    let prev_x = prev_v[(prev_k + offset) as usize];
                    let prev_y = prev_x - prev_k;

                    while cx > prev_x && cy > prev_y {
                        cx -= 1;
                        cy -= 1;
                        rev_ops.push(DiffOp::Keep(
                            a_off + cx as usize + 1,
                            b_off + cy as usize + 1,
                            a[cx as usize],
                        ));
                    }

                    if cx == prev_x {
                        cy -= 1;
                        rev_ops.push(DiffOp::Add(b_off + cy as usize + 1, b[cy as usize]));
                    } else {
                        cx -= 1;
                        rev_ops.push(DiffOp::Del(a_off + cx as usize + 1, a[cx as usize]));
                    }
                }
                rev_ops.reverse();
                ops.extend(rev_ops);
                return true;
            }
        }
    }

    false
}

fn patience_anchors<'a>(a: &[&'a str], b: &[&'a str]) -> Vec<(usize, usize)> {
    let mut a_pos: HashMap<&'a str, Option<usize>> = HashMap::with_capacity(a.len());
    for (i, &line) in a.iter().enumerate() {
        a_pos
            .entry(line)
            .and_modify(|e| *e = None)
            .or_insert(Some(i));
    }
    let mut b_pos: HashMap<&'a str, Option<usize>> = HashMap::with_capacity(b.len());
    for (j, &line) in b.iter().enumerate() {
        b_pos
            .entry(line)
            .and_modify(|e| *e = None)
            .or_insert(Some(j));
    }

    let mut pairs: Vec<(usize, usize)> = Vec::new();
    for (i, &line) in a.iter().enumerate() {
        if let Some(Some(ai)) = a_pos.get(line) {
            if let Some(Some(bj)) = b_pos.get(line) {
                if *ai == i {
                    pairs.push((*ai, *bj));
                }
            }
        }
    }
    if pairs.is_empty() {
        return Vec::new();
    }

    // Longest increasing subsequence on `bj` using O(K log K) patience sorting.
    let mut tails: Vec<usize> = Vec::new();
    let mut tail_pair_idx: Vec<usize> = Vec::new();
    let mut prev_link: Vec<Option<usize>> = vec![None; pairs.len()];

    for (idx, &(_, bj)) in pairs.iter().enumerate() {
        let pos = tails.partition_point(|&val| val < bj);
        if pos > 0 {
            prev_link[idx] = Some(tail_pair_idx[pos - 1]);
        }
        if pos == tails.len() {
            tails.push(bj);
            tail_pair_idx.push(idx);
        } else {
            tails[pos] = bj;
            tail_pair_idx[pos] = idx;
        }
    }

    let mut lis = Vec::with_capacity(tails.len());
    let mut cur = tail_pair_idx.last().copied();
    while let Some(idx) = cur {
        lis.push(pairs[idx]);
        cur = prev_link[idx];
    }
    lis.reverse();
    lis
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn deduplicates_unchanged_rereads_and_emits_diff_on_edit() {
        let store = ContextStore::open_in_memory().unwrap();
        let cache = ReadCache::new(store);
        let v1 = (1..=30)
            .map(|i| format!("pub fn item_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");

        // 1. Initial read delivers full content
        let r1 = cache
            .read_content("sess-1", "src/example.rs", &v1, ReadMode::Full, false)
            .unwrap();
        assert!(!r1.deduplicated);
        assert_eq!(r1.mode, "full");
        assert!(r1.content.contains("item_15"));

        // 2. Unchanged re-read inside same session emits tiny stub
        let r2 = cache
            .read_content(
                "sess-1",
                "src/example.rs",
                &v1,
                ReadMode::Lines(5, 15),
                false,
            )
            .unwrap();
        assert!(r2.deduplicated);
        assert_eq!(r2.mode, "stub");
        assert!(r2.content.contains("Unchanged since read #1"));
        assert!(r2.delivered_tokens < 40);

        // 3. Modified file on disk emits delta diff and marks old read stale
        let v2 = v1.replace("item_15() -> usize { 15 }", "item_15() -> usize { 999 }");
        let r3 = cache
            .read_content("sess-1", "src/example.rs", &v2, ReadMode::Auto, false)
            .unwrap();
        assert!(r3.delta_diff);
        assert_eq!(r3.mode, "diff");
        assert!(r3.content.contains("-pub fn item_15() -> usize { 15 }"));
        assert!(r3.content.contains("+pub fn item_15() -> usize { 999 }"));

        let (fresh, stale, _) = cache.lifecycle_counts("sess-1").unwrap();
        assert_eq!(fresh, 1);
        assert_eq!(stale, 1);
    }

    #[test]
    fn extracts_signatures_and_map_modes() {
        let store = ContextStore::open_in_memory().unwrap();
        let cache = ReadCache::new(store);
        let src = "use std::fs;\n\npub struct Config {\n    pub port: u16,\n}\n\npub fn run() {\n    let x = 1;\n    println!(\"{x}\");\n}\n";

        let sigs = cache
            .read_content("sess-2", "src/lib.rs", src, ReadMode::Signatures, false)
            .unwrap();
        assert!(sigs.content.contains("3: pub struct Config {"));
        assert!(sigs.content.contains("7: pub fn run() {"));
        assert!(!sigs.content.contains("let x = 1"));

        let map = cache
            .read_content("sess-2", "src/lib.rs", src, ReadMode::Map, false)
            .unwrap();
        assert!(map.content.contains("imports (1):"));
        assert!(map.content.contains("1: use std::fs;"));
        assert!(map.content.contains("symbols:"));
    }

    #[test]
    fn stub_cache_hit_performs_zero_sqlite_writes() {
        let store = ContextStore::open_in_memory().unwrap();
        let cache = ReadCache::new(store.clone());
        let src = (1..=30)
            .map(|i| format!("pub fn fn_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");

        let r1 = cache
            .read_content("sess-zero-write", "src/zero.rs", &src, ReadMode::Full, false)
            .unwrap();
        assert!(!r1.deduplicated);

        // Attach SQLite triggers to detect ANY write to ccr_entries, ccr_chunks_fts, or read_records.
        store
            .with_conn(|conn| {
                conn.execute_batch(
                    "
                    CREATE TEMP TABLE write_audit (cnt INTEGER NOT NULL);
                    INSERT INTO write_audit VALUES (0);
                    CREATE TEMP TRIGGER trg_audit_ccr_ins AFTER INSERT ON ccr_entries BEGIN
                        UPDATE write_audit SET cnt = cnt + 1;
                    END;
                    CREATE TEMP TRIGGER trg_audit_ccr_upd AFTER UPDATE ON ccr_entries BEGIN
                        UPDATE write_audit SET cnt = cnt + 1;
                    END;
                    CREATE TEMP TRIGGER trg_audit_rr_ins AFTER INSERT ON read_records BEGIN
                        UPDATE write_audit SET cnt = cnt + 1;
                    END;
                    CREATE TEMP TRIGGER trg_audit_rr_upd AFTER UPDATE ON read_records BEGIN
                        UPDATE write_audit SET cnt = cnt + 1;
                    END;
                    ",
                )?;
                Ok(())
            })
            .unwrap();

        let r2 = cache
            .read_content("sess-zero-write", "src/zero.rs", &src, ReadMode::Full, false)
            .unwrap();
        assert!(r2.deduplicated);
        assert_eq!(r2.mode, "stub");
        assert_eq!(r2.ccr_hash, r1.ccr_hash);

        let write_count: i64 = store
            .with_conn(|conn| Ok(conn.query_row("SELECT cnt FROM write_audit", [], |r| r.get(0))?))
            .unwrap();
        assert_eq!(write_count, 0);
    }

    #[test]
    fn tracks_multiple_fresh_line_ranges_without_superseding_disjoint_slices() {
        let store = ContextStore::open_in_memory().unwrap();
        let cache = ReadCache::new(store);
        let src = (1..=120)
            .map(|i| format!("pub fn step_{i}() -> usize {{ {i} }}"))
            .collect::<Vec<_>>()
            .join("\n");

        let a = cache
            .read_content("sess-multi", "src/multi.rs", &src, ReadMode::Lines(1, 50), false)
            .unwrap();
        assert!(!a.deduplicated);

        let b = cache
            .read_content("sess-multi", "src/multi.rs", &src, ReadMode::Lines(51, 100), false)
            .unwrap();
        assert!(!b.deduplicated);

        // Re-reading 1-50 must still hit the cache!
        let a2 = cache
            .read_content("sess-multi", "src/multi.rs", &src, ReadMode::Lines(1, 50), false)
            .unwrap();
        assert!(a2.deduplicated);
        assert_eq!(a2.mode, "stub");

        // Re-reading 51-100 must also hit the cache!
        let b2 = cache
            .read_content("sess-multi", "src/multi.rs", &src, ReadMode::Lines(51, 100), false)
            .unwrap();
        assert!(b2.deduplicated);
        assert_eq!(b2.mode, "stub");
    }

    #[test]
    fn default_session_expires_reads_after_six_hours() {
        let store = ContextStore::open_in_memory().unwrap();
        let cache = ReadCache::new(store.clone());
        let src = "pub fn hello() -> &'static str { \"world\" }\n".repeat(10);

        let r1 = cache
            .read_content("default", "src/ttl.rs", &src, ReadMode::Full, false)
            .unwrap();
        assert!(!r1.deduplicated);

        // Backdate the read record by 7 hours (> 6-hour default-session TTL).
        let stale_ts = now_unix_secs() - (7 * 3600);
        store
            .with_conn(|conn| {
                conn.execute(
                    "UPDATE read_records SET created_at = ?1 WHERE session_id = 'default'",
                    params![stale_ts],
                )?;
                Ok(())
            })
            .unwrap();

        let r2 = cache
            .read_content("default", "src/ttl.rs", &src, ReadMode::Full, false)
            .unwrap();
        assert!(!r2.deduplicated);
        assert_eq!(r2.mode, "full");
    }

    #[test]
    fn compute_line_diff_preserves_deletions_and_reorderings_on_large_files() {
        let old_lines: Vec<String> = (1..=1600).map(|i| format!("line_{i:04} = {i};")).collect();
        let mut new_lines = old_lines.clone();
        // Delete line 500, move line 100 after line 1200.
        new_lines.remove(499); // removes line_0500
        let moved = new_lines.remove(99); // removes line_0100
        new_lines.insert(1198, moved);

        let old = old_lines.join("\n");
        let new = new_lines.join("\n");
        let diff = compute_line_diff(&old, &new, "big.rs");

        assert!(diff.contains("-line_0500 = 500;"), "missing deletion: {diff}");
        assert!(diff.contains("-line_0100 = 100;"), "missing moved deletion: {diff}");
        assert!(diff.contains("+line_0100 = 100;"), "missing moved addition: {diff}");
    }

    #[test]
    fn extracts_15_formats_and_skips_block_comments_raw_strings_and_docstrings() {
        let rs_src = r####"
/*
pub fn commented_out_rust() {}
*/
pub const RAW_DOC: &str = r#"
pub fn inside_raw_string() {}
"#;
pub(crate) unsafe fn real_rust_fn() {}
macro_rules! my_macro { () => {}; }
"####;
        let rs_sigs = extract_signatures("src/mod.rs", rs_src);
        assert!(!rs_sigs.contains("commented_out_rust"));
        assert!(!rs_sigs.contains("inside_raw_string"));
        assert!(rs_sigs.contains("real_rust_fn"));
        assert!(rs_sigs.contains("my_macro"));

        let py_src = r#""""
def inside_docstring():
    pass
"""
class RealClass:
    async def real_method(self):
        return 1
"#;
        let py_sigs = extract_signatures("app/main.py", py_src);
        assert!(!py_sigs.contains("inside_docstring"));
        assert!(py_sigs.contains("class RealClass"));
        assert!(py_sigs.contains("async def real_method"));

        let ts_src = "export const fetchUser = async (id: string) => id;\nexport enum Role { Admin }\ndescribe('suite', () => {});\n";
        let ts_sigs = extract_signatures("src/api.ts", ts_src);
        assert!(ts_sigs.contains("export const fetchUser"));
        assert!(ts_sigs.contains("export enum Role"));
        assert!(ts_sigs.contains("describe('suite'"));

        let ts_outline = extract_file_outline("src/api.ts", ts_src);
        assert!(ts_outline.contains("[1-1] export const fetchUser"));
        assert!(ts_outline.contains("[2-2] export enum Role"));

        // Verify remaining language/config groups (Go, C/C++, Java, Kotlin, C#, Swift, HTML/Vue, CSS, Shell, Markdown, JSON, YAML/TOML)
        assert!(!extract_outline_symbols("main.go", "package main\nfunc serve() {\n}\n").is_empty());
        assert!(!extract_outline_symbols("lib.cpp", "namespace core {\nclass Engine {\n};\n}\n").is_empty());
        assert!(!extract_outline_symbols("App.java", "public class App {\n  public void run() {}\n}\n").is_empty());
        assert!(!extract_outline_symbols("Model.kt", "data class User(val id: Int)\nsuspend fun load() {}\n").is_empty());
        assert!(!extract_outline_symbols("Svc.cs", "namespace Svc {\n  public class Worker {\n  }\n}\n").is_empty());
        assert!(!extract_outline_symbols("View.swift", "struct Card {\n  func render() {}\n}\n").is_empty());
        assert!(!extract_outline_symbols("App.vue", "<template>\n  <main id=\"app\"></main>\n</template>\n<script setup>\nexport function init() {}\n</script>\n").is_empty());
        assert!(!extract_outline_symbols("app.scss", "@media (min-width: 600px) {\n  .card { color: red; }\n}\n").is_empty());
        assert!(!extract_outline_symbols("run.sh", "deploy_app() {\n  echo ok\n}\n").is_empty());

        let md_syms = extract_outline_symbols("README.md", "# Title\n```bash\n# not a heading\n```\n## Section\n");
        assert_eq!(md_syms.len(), 2);
        assert_eq!(md_syms[0].signature, "# Title");
        assert_eq!(md_syms[1].signature, "## Section");

        assert!(!extract_outline_symbols("pkg.json", "{\n  \"name\": \"kite\",\n  \"scripts\": {\n    \"test\": \"vitest\"\n  }\n}\n").is_empty());
        assert!(!extract_outline_symbols("ci.yml", "name: ci\njobs:\n  test:\n    runs-on: ubuntu-latest\n").is_empty());
    }
}
