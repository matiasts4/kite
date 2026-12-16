//! Concurrent multi-query search (`kite_batch_search`) with optional `.codegraph` support.

use std::collections::{BTreeSet, VecDeque};
use std::fs::File;
use std::io::{BufRead, BufReader, Read};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use aho_corasick::AhoCorasick;
use memchr::memmem::Finder;
use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};

use crate::ledger::LedgerEventInput;
use crate::output_budget::{
    fit_sections_to_byte_budget, truncate_utf8_head_tail, DEFAULT_INLINE_MAX_BYTES,
    GENERAL_HEAD_RATIO,
};
use crate::tokens::estimate_tokens;
use crate::workspace_cache::{self, CachedFileEntry, SearchReadResult, TreeLookup, WorkspaceCache};
use crate::ContextEngine;

pub const MAX_BATCH_QUERIES: usize = 20;
pub const MAX_BATCH_CONCURRENCY: usize = 6;
pub const MIN_BATCH_MAX_BYTES: usize = 500;
const DEFAULT_MAX_RESULTS: usize = 100;
const DEFAULT_FUZZY_RESULTS: usize = 50;
const DEFAULT_CMD_TIMEOUT_MS: u64 = 15_000;
const MAX_WALK_FILES: usize = 25_000;
const MAX_STREAM_CAPTURE_BYTES: usize = 2 * 1024 * 1024;
const MAX_FILE_READ_BYTES: u64 = 4 * 1024 * 1024;
const CCR_LINE_RESERVE: usize = 24;

const SKIP_DIRS: &[&str] = &[
    ".git",
    ".hg",
    ".svn",
    "node_modules",
    "target",
    "dist",
    "build",
    "out",
    ".next",
    ".nuxt",
    ".turbo",
    ".cache",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".venv",
    "venv",
    ".idea",
    ".vscode",
    "coverage",
];

const GIT_READONLY_SUBCOMMANDS: &[&str] = &[
    "status",
    "diff",
    "log",
    "show",
    "branch",
    "rev-parse",
    "ls-files",
    "blame",
    "shortlog",
    "describe",
    "tag",
    "remote",
];

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct SearchQueryItem {
    #[serde(rename = "type")]
    pub query_type: String,
    pub pattern: String,
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub glob: Option<String>,
    #[serde(default)]
    pub file_type: Option<String>,
    #[serde(default)]
    pub multiline: Option<bool>,
    #[serde(default)]
    pub output_mode: Option<String>,
    #[serde(default)]
    pub sort_by: Option<String>,
    #[serde(default)]
    pub case_sensitive: Option<bool>,
    #[serde(default)]
    pub context_lines: Option<usize>,
    #[serde(default)]
    pub max_results: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct BatchSearchRequest {
    #[serde(default)]
    pub cwd: Option<String>,
    pub queries: Vec<SearchQueryItem>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
    #[serde(default)]
    pub fresh: Option<bool>,
    #[serde(default)]
    pub session_id: Option<String>,
    #[serde(default)]
    pub agent: Option<String>,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BatchSearchResponse {
    pub text: String,
    pub query_count: usize,
    pub raw_bytes: usize,
    pub delivered_bytes: usize,
    pub ccr_hash: Option<String>,
    pub elapsed_ms: u64,
}

#[derive(Debug, Clone)]
struct FileCandidate {
    rel_path: String,
    abs_path: PathBuf,
    mtime: SystemTime,
}

/// Execute up to 20 mixed search queries concurrently, allocate output under a strict UTF-8
/// byte budget, spill truncated raw output to CCR, and record `SavingsLedger` telemetry.
pub fn execute_batch_search(
    engine: Option<&ContextEngine>,
    req: &BatchSearchRequest,
) -> BatchSearchResponse {
    let started = Instant::now();
    let max_bytes = req
        .max_bytes
        .unwrap_or(DEFAULT_INLINE_MAX_BYTES)
        .clamp(MIN_BATCH_MAX_BYTES, DEFAULT_INLINE_MAX_BYTES);

    if req.queries.is_empty() {
        let text = "No queries provided.".to_string();
        let len = text.len();
        return BatchSearchResponse {
            text,
            query_count: 0,
            raw_bytes: len,
            delivered_bytes: len,
            ccr_hash: None,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    }

    if req.queries.len() > MAX_BATCH_QUERIES {
        let msg = format!(
            "Error: batch_search supports 1..={MAX_BATCH_QUERIES} queries (got {})",
            req.queries.len()
        );
        let text = truncate_utf8_head_tail(&msg, max_bytes, GENERAL_HEAD_RATIO, None);
        let len = text.len();
        return BatchSearchResponse {
            text,
            query_count: req.queries.len(),
            raw_bytes: msg.len(),
            delivered_bytes: len,
            ccr_hash: None,
            elapsed_ms: started.elapsed().as_millis() as u64,
        };
    }

    let base_cwd = resolve_base_cwd(req.cwd.as_deref());
    let fresh = req.fresh.unwrap_or(false);
    let session_id = non_empty_or(req.session_id.as_deref(), "default");
    let agent = non_empty_or(req.agent.as_deref(), "unknown");
    let provider = non_empty_or(req.provider.as_deref(), "unknown");
    let model = non_empty_or(req.model.as_deref(), "unknown");

    let cache_ctx = if let Some(eng) = engine {
        crate::shared_ctx::resolve_workspace_tree_fingerprint(&base_cwd).and_then(
            |(ws_root, fingerprint)| {
                let all_inside = req.queries.iter().all(|q| {
                    let target = resolve_target_path(&base_cwd, q.path.as_deref());
                    crate::shared_ctx::is_path_within_workspace(&target, &ws_root)
                });
                if all_inside {
                    let canonical_args =
                        canonical_batch_search_args(&base_cwd, &req.queries, max_bytes);
                    Some((eng, ws_root, fingerprint, canonical_args))
                } else {
                    None
                }
            },
        )
    } else {
        None
    };

    if !fresh {
        if let Some((eng, ref ws_root, ref fingerprint, ref canonical_args)) = cache_ctx {
            if let Ok(Some(hit)) = eng.shared().get_tool_cache(
                ws_root,
                fingerprint,
                "kite_batch_search",
                canonical_args,
            ) {
                let elapsed_ms = started.elapsed().as_millis() as u64;
                let delivered_bytes = hit.compressed_output.len();
                let raw_bytes = if let Some(ref h) = hit.ccr_hash {
                    eng.store()
                        .with_conn(|conn| {
                            let len: Option<i64> = conn
                                .query_row(
                                    "SELECT LENGTH(CAST(original_text AS BLOB)) FROM ccr_entries WHERE hash = ?1",
                                    rusqlite::params![h],
                                    |r| r.get(0),
                                )
                                .ok();
                            Ok(len.map(|v| v.max(0) as usize))
                        })
                        .ok()
                        .flatten()
                        .unwrap_or_else(|| hit.raw_tokens.saturating_mul(4).max(delivered_bytes))
                } else {
                    delivered_bytes
                };
                let _ = eng.shared().record_tool_cache_hit(
                    eng.ledger(),
                    &hit,
                    &session_id,
                    &agent,
                    &provider,
                    &model,
                    "search",
                    "kite_batch_search",
                    Some(estimate_tokens(&hit.compressed_output)),
                    elapsed_ms,
                );
                return BatchSearchResponse {
                    text: hit.compressed_output,
                    query_count: req.queries.len(),
                    raw_bytes,
                    delivered_bytes,
                    ccr_hash: hit.ccr_hash,
                    elapsed_ms,
                };
            }
        }
    }

    let total = req.queries.len();
    let results: Vec<Mutex<Option<(String, bool)>>> = (0..total).map(|_| Mutex::new(None)).collect();
    let next_idx = AtomicUsize::new(0);
    let workers = total.min(MAX_BATCH_CONCURRENCY);

    if workers <= 1 {
        let out = run_single_query_tracked(&base_cwd, &req.queries[0]);
        *results[0].lock().unwrap() = Some(out);
    } else {
        std::thread::scope(|scope| {
            for _ in 0..workers {
                scope.spawn(|| loop {
                    let idx = next_idx.fetch_add(1, Ordering::Relaxed);
                    if idx >= total {
                        break;
                    }
                    let out = run_single_query_tracked(&base_cwd, &req.queries[idx]);
                    if let Ok(mut slot) = results[idx].lock() {
                        *slot = Some(out);
                    }
                });
            }
        });
    }

    let mut any_timed_out = false;
    let sections: Vec<(String, String)> = req
        .queries
        .iter()
        .enumerate()
        .map(|(idx, item)| {
            let label = format!(
                "### [{}/{}] {} `{}`\n",
                idx + 1,
                total,
                item.query_type,
                compact_label_pattern(&item.pattern)
            );
            let (body, timed_out) = results[idx]
                .lock()
                .ok()
                .and_then(|mut g| g.take())
                .unwrap_or_else(|| ("[error: query worker did not complete]".to_string(), true));
            if timed_out {
                any_timed_out = true;
            }
            (label, body)
        })
        .collect();

    let raw_combined = render_sections(&sections);
    let raw_bytes = raw_combined.len();

    let (final_text, ccr_hash) = if raw_bytes <= max_bytes {
        (raw_combined.clone(), None)
    } else {
        let join_bytes = sections.len().saturating_sub(1) * 2;
        let reserve = if engine.is_some() { CCR_LINE_RESERVE } else { 0 } + join_bytes;
        let section_budget = max_bytes.saturating_sub(reserve);
        let fitted_sections =
            fit_sections_to_byte_budget(&sections, section_budget, GENERAL_HEAD_RATIO);
        let preview = render_sections(&fitted_sections);

        if let Some(eng) = engine {
            let hash = eng
                .ccr()
                .put(&raw_combined, &preview, "batch_search", "kite_batch_search")
                .ok();
            if let Some(ref h) = hash {
                let marker = format!("<<ccr:{h}>>");
                let combined = if preview.is_empty() {
                    marker.clone()
                } else {
                    format!("{preview}\n{marker}")
                };
                let bounded = if combined.len() <= max_bytes {
                    combined
                } else {
                    truncate_utf8_head_tail(&combined, max_bytes, GENERAL_HEAD_RATIO, Some(&marker))
                };
                (bounded, hash)
            } else {
                let bounded = if preview.len() <= max_bytes {
                    preview
                } else {
                    truncate_utf8_head_tail(&preview, max_bytes, GENERAL_HEAD_RATIO, None)
                };
                (bounded, None)
            }
        } else {
            let bounded = if preview.len() <= max_bytes {
                preview
            } else {
                truncate_utf8_head_tail(&preview, max_bytes, GENERAL_HEAD_RATIO, None)
            };
            (bounded, None)
        }
    };

    if !any_timed_out {
        if let Some((eng, ref ws_root, ref fingerprint, ref canonical_args)) = cache_ctx {
            let _ = eng.shared().put_tool_cache_prebuilt_with_ccr(
                ws_root,
                fingerprint,
                "kite_batch_search",
                canonical_args,
                &final_text,
                estimate_tokens(&raw_combined),
                ccr_hash.as_deref(),
            );
        }
    }

    let elapsed_ms = started.elapsed().as_millis() as u64;

    if let Some(eng) = engine {
        let _ = eng.ledger().record(&LedgerEventInput {
            session_id,
            agent,
            provider,
            model,
            category: "search".to_string(),
            command_or_tool: "kite_batch_search".to_string(),
            raw_tokens: estimate_tokens(&raw_combined),
            compressed_tokens: estimate_tokens(&final_text),
            cache_hit: false,
            overhead_ms: elapsed_ms,
        });
    }

    let delivered_bytes = final_text.len();
    BatchSearchResponse {
        text: final_text,
        query_count: total,
        raw_bytes,
        delivered_bytes,
        ccr_hash,
        elapsed_ms,
    }
}

#[cfg(test)]
thread_local! {
    static BATCH_SEARCH_EXEC_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn reset_batch_search_exec_count() {
    BATCH_SEARCH_EXEC_COUNT.with(|c| c.set(0));
}

#[cfg(test)]
fn batch_search_exec_count() -> usize {
    BATCH_SEARCH_EXEC_COUNT.with(|c| c.get())
}

fn canonical_batch_search_args(
    base_cwd: &Path,
    queries: &[SearchQueryItem],
    max_bytes: usize,
) -> String {
    let norm_cwd = crate::shared_ctx::canonical_workspace_root(base_cwd);
    let norm_queries: Vec<serde_json::Value> = queries
        .iter()
        .map(|q| {
            let target = resolve_target_path(base_cwd, q.path.as_deref());
            let norm_target = crate::shared_ctx::canonical_workspace_root(&target);
            let norm_mode = q
                .output_mode
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty())
                .unwrap_or_else(|| "content".to_string());
            serde_json::json!({
                "type": q.query_type.trim().to_ascii_lowercase(),
                "pattern": q.pattern,
                "target": norm_target,
                "glob": q.glob.as_deref().map(str::trim).filter(|s| !s.is_empty()),
                "file_type": q.file_type.as_deref().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()),
                "multiline": q.multiline.unwrap_or(false),
                "output_mode": norm_mode,
                "sort_by": q.sort_by.as_deref().map(|s| s.trim().to_ascii_lowercase()).filter(|s| !s.is_empty()),
                "case_sensitive": q.case_sensitive,
                "context_lines": q.context_lines.map(|c| c.min(20)).filter(|&c| c > 0),
                "max_results": q.max_results,
            })
        })
        .collect();
    crate::shared_ctx::canonical_json_string(&serde_json::json!({
        "cwd": norm_cwd,
        "max_bytes": max_bytes,
        "queries": norm_queries,
    }))
}

fn non_empty_or(opt: Option<&str>, fallback: &str) -> String {
    opt.map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(fallback)
        .to_string()
}

fn compact_label_pattern(pattern: &str) -> String {
    let single_line = pattern.replace(['\r', '\n'], " ");
    if single_line.len() <= 64 {
        single_line
    } else {
        format!("{}...", crate::output_budget::slice_utf8_prefix(&single_line, 61))
    }
}

fn render_sections(sections: &[(String, String)]) -> String {
    sections
        .iter()
        .map(|(label, body)| format!("{label}{body}"))
        .collect::<Vec<_>>()
        .join("\n\n")
}

fn resolve_base_cwd(cwd: Option<&str>) -> PathBuf {
    if let Some(raw) = cwd.map(str::trim).filter(|s| !s.is_empty()) {
        return PathBuf::from(raw);
    }
    std::env::current_dir().unwrap_or_else(|_| PathBuf::from("."))
}

fn resolve_target_path(base_cwd: &Path, query_path: Option<&str>) -> PathBuf {
    match query_path.map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let p = Path::new(raw);
            if p.is_absolute() {
                p.to_path_buf()
            } else {
                base_cwd.join(p)
            }
        }
        None => base_cwd.to_path_buf(),
    }
}

fn run_single_query_tracked(base_cwd: &Path, item: &SearchQueryItem) -> (String, bool) {
    #[cfg(test)]
    BATCH_SEARCH_EXEC_COUNT.with(|c| c.set(c.get() + 1));

    let target = resolve_target_path(base_cwd, item.path.as_deref());
    if !target.exists() {
        return (format!("Path not found: {}", target.display()), false);
    }
    let kind = item.query_type.trim().to_ascii_lowercase();
    match kind.as_str() {
        "text" => execute_text_or_regex(&target, item, false),
        "regex" => execute_text_or_regex(&target, item, true),
        "glob" => (execute_glob_query(&target, item), false),
        "fuzzy" => (execute_fuzzy_query(&target, item), false),
        "git" => execute_git_query(&target, item),
        "codegraph" => execute_codegraph_query(&target, item),
        other => (
            format!("Unsupported query type '{other}' (expected text|regex|glob|fuzzy|git|codegraph)"),
            false,
        ),
    }
}

fn execute_text_or_regex(target: &Path, item: &SearchQueryItem, is_regex: bool) -> (String, bool) {
    if item.pattern.is_empty() {
        return ("Empty search pattern.".to_string(), false);
    }
    let sort_mtime = item.sort_by.as_deref() == Some("mtime");
    let cache = workspace_cache::global();
    if cache.is_enabled() && (target.is_dir() || target.is_file()) {
        return (search_text_or_regex_with_cache(cache, target, item, is_regex), false);
    }
    // When RAM cache is disabled, fall back to rg -> pure-Rust.
    match try_ripgrep(target, item, is_regex, sort_mtime) {
        Ok(out) => (out, false),
        Err(RgFallback::NotAvailable) => (search_text_or_regex_rust(target, item, is_regex), false),
        Err(RgFallback::TimedOut(msg)) => (msg, true),
        Err(RgFallback::Error(msg)) => (msg, false),
    }
}

enum RgFallback {
    NotAvailable,
    TimedOut(String),
    Error(String),
}

fn try_ripgrep(
    target: &Path,
    item: &SearchQueryItem,
    is_regex: bool,
    sort_mtime: bool,
) -> Result<String, RgFallback> {
    let mut cmd = Command::new("rg");
    configure_hidden_window(&mut cmd);

    let mode = item.output_mode.as_deref().unwrap_or("content");
    let case_sensitive = item.case_sensitive.unwrap_or(true);
    let multiline = item.multiline.unwrap_or(false);
    let max_results = item
        .max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, 500);

    if !is_regex {
        cmd.arg("--fixed-strings");
    }
    if !case_sensitive {
        cmd.arg("-i");
    }
    if multiline {
        cmd.arg("--multiline");
    }

    match mode {
        "files_with_matches" => {
            cmd.arg("--files-with-matches");
        }
        "count" => {
            cmd.arg("--count");
        }
        _ => {
            cmd.args(["--line-number", "--no-heading", "--with-filename"]);
            if let Some(ctx) = item.context_lines.filter(|&c| c > 0) {
                cmd.args(["-C", &ctx.min(20).to_string()]);
            }
        }
    }

    if sort_mtime {
        cmd.args(["--sortr", "modified"]);
    }

    if let Some(ref glob_raw) = item.glob {
        for g in expand_llm_glob_patterns(glob_raw, false) {
            cmd.args(["--glob", &g]);
        }
    }
    if let Some(ref ft) = item.file_type.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cmd.args(["--type", ft]);
    }

    let (search_dir, target_arg) = if target.is_file() {
        (
            target.parent().unwrap_or(target),
            target
                .file_name()
                .map(|n| n.to_os_string())
                .unwrap_or_else(|| target.as_os_str().to_os_string()),
        )
    } else {
        (target, std::ffi::OsString::from("."))
    };

    cmd.arg("--color=never");
    cmd.arg("-e").arg(&item.pattern);
    cmd.arg(target_arg);

    cmd.current_dir(search_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let (code, stdout, stderr) = match run_command_bounded(cmd, DEFAULT_CMD_TIMEOUT_MS) {
        Ok(res) => res,
        Err(CmdExecError::SpawnNotFound) => return Err(RgFallback::NotAvailable),
        Err(CmdExecError::TimedOut(e)) => return Err(RgFallback::TimedOut(e)),
        Err(CmdExecError::Other(e)) => return Err(RgFallback::Error(e)),
    };

    if code == 1 && stdout.trim().is_empty() {
        return Ok("(no matches)".to_string());
    }
    if code != 0 && code != 1 {
        let err_msg = stderr.trim();
        return Err(RgFallback::Error(if err_msg.is_empty() {
            format!("rg exited with code {code}")
        } else {
            format!("rg error: {err_msg}")
        }));
    }

    let lines: Vec<String> = stdout
        .lines()
        .take(max_results)
        .map(|l| {
            let norm = l.replace('\\', "/");
            norm.strip_prefix("./").unwrap_or(&norm).to_string()
        })
        .collect();
    if lines.is_empty() {
        return Ok("(no matches)".to_string());
    }
    let total_lines = stdout.lines().count();
    let mut out = lines.join("\n");
    if total_lines > max_results {
        out.push_str(&format!("\n... ({total_lines} total lines, capped at {max_results})"));
    }
    Ok(out)
}

enum CompiledPatternMatcher {
    LiteralExact {
        finder: Finder<'static>,
        has_newline: bool,
    },
    LiteralAsciiInsensitive {
        ac: AhoCorasick,
        has_newline: bool,
    },
    Regex {
        re: Regex,
        allow_whole_prefilter: bool,
    },
}

impl CompiledPatternMatcher {
    fn compile(
        pattern: &str,
        is_regex: bool,
        case_sensitive: bool,
        multiline: bool,
    ) -> Result<Self, String> {
        if !is_regex && !multiline {
            let has_newline = pattern.contains('\n') || pattern.contains('\r');
            if case_sensitive {
                return Ok(Self::LiteralExact {
                    finder: Finder::new(pattern.as_bytes()).into_owned(),
                    has_newline,
                });
            }
            if pattern.is_ascii() {
                if let Ok(ac) = AhoCorasick::builder()
                    .ascii_case_insensitive(true)
                    .build([pattern])
                {
                    return Ok(Self::LiteralAsciiInsensitive { ac, has_newline });
                }
            }
        }

        let pat = if is_regex {
            pattern.to_string()
        } else {
            regex::escape(pattern)
        };
        let re = RegexBuilder::new(&pat)
            .case_insensitive(!case_sensitive)
            .multi_line(multiline)
            .dot_matches_new_line(multiline)
            .build()
            .map_err(|_| format!("Invalid regex pattern: {pattern}"))?;
        let allow_whole_prefilter = !multiline
            && !pattern.contains('^')
            && !pattern.contains('$')
            && !pattern.contains("\\A")
            && !pattern.contains("\\z")
            && !pattern.contains("\\Z");
        Ok(Self::Regex {
            re,
            allow_whole_prefilter,
        })
    }

    fn may_match_whole_text(&self, text: &str) -> bool {
        match self {
            Self::LiteralExact {
                finder,
                has_newline,
            } => !has_newline && finder.find(text.as_bytes()).is_some(),
            Self::LiteralAsciiInsensitive { ac, has_newline } => {
                !has_newline && ac.is_match(text.as_bytes())
            }
            Self::Regex {
                re,
                allow_whole_prefilter,
            } => !allow_whole_prefilter || re.is_match(text),
        }
    }

    fn is_exact_whole_text(&self) -> bool {
        matches!(
            self,
            Self::LiteralExact { .. } | Self::LiteralAsciiInsensitive { .. }
        )
    }

    fn is_match_line(&self, line: &str) -> bool {
        match self {
            Self::LiteralExact {
                finder,
                has_newline,
            } => !has_newline && finder.find(line.as_bytes()).is_some(),
            Self::LiteralAsciiInsensitive { ac, has_newline } => {
                !has_newline && ac.is_match(line.as_bytes())
            }
            Self::Regex { re, .. } => re.is_match(line),
        }
    }

    fn as_regex(&self) -> Option<&Regex> {
        match self {
            Self::Regex { re, .. } => Some(re),
            _ => None,
        }
    }
}

fn search_decoded_text(
    rel_path: &str,
    text: &str,
    matcher: &CompiledPatternMatcher,
    mode: &str,
    multiline: bool,
    ctx: usize,
    max_results: usize,
    out_lines: &mut Vec<String>,
) {
    if multiline {
        let Some(re) = matcher.as_regex() else {
            return;
        };
        match mode {
            "files_with_matches" => {
                if re.is_match(text) {
                    out_lines.push(rel_path.to_string());
                }
            }
            "count" => {
                let count = re.find_iter(text).count();
                if count > 0 {
                    out_lines.push(format!("{rel_path}:{count}"));
                }
            }
            _ => {
                for m in re.find_iter(text) {
                    if out_lines.len() >= max_results {
                        break;
                    }
                    let line_no = text[..m.start()].bytes().filter(|&b| b == b'\n').count() + 1;
                    let snippet = m.as_str().replace('\n', "\\n");
                    out_lines.push(format!("{rel_path}:{line_no}:{snippet}"));
                }
            }
        }
        return;
    }

    if !matcher.may_match_whole_text(text) {
        return;
    }

    match mode {
        "files_with_matches" => {
            if matcher.is_exact_whole_text() || text.lines().any(|l| matcher.is_match_line(l)) {
                out_lines.push(rel_path.to_string());
            }
        }
        "count" => {
            let count = text.lines().filter(|l| matcher.is_match_line(l)).count();
            if count > 0 {
                out_lines.push(format!("{rel_path}:{count}"));
            }
        }
        _ => {
            let lines: Vec<&str> = text.lines().collect();
            let mut emitted = BTreeSet::new();
            for (idx, line) in lines.iter().enumerate() {
                if out_lines.len() >= max_results {
                    break;
                }
                if matcher.is_match_line(line) {
                    let start = idx.saturating_sub(ctx);
                    let end = (idx + ctx).min(lines.len().saturating_sub(1));
                    for k in start..=end {
                        if out_lines.len() >= max_results {
                            break;
                        }
                        if emitted.insert(k) {
                            let sep = if k == idx { ':' } else { '-' };
                            out_lines.push(format!("{rel_path}{sep}{}{sep}{}", k + 1, lines[k]));
                        }
                    }
                }
            }
        }
    }
}

fn stream_search_from_disk(
    file: &FileCandidate,
    matcher: &CompiledPatternMatcher,
    mode: &str,
    multiline: bool,
    ctx: usize,
    max_results: usize,
    fallback: kite_exec::FallbackPreference,
    out_lines: &mut Vec<String>,
) {
    let Ok(meta) = std::fs::metadata(&file.abs_path) else {
        return;
    };
    if meta.len() > MAX_FILE_READ_BYTES {
        return;
    }
    let Ok(mut f) = File::open(&file.abs_path) else {
        return;
    };
    let mut head = [0u8; 8192];
    let Ok(n) = f.read(&mut head) else {
        return;
    };
    let head_slice = &head[..n];
    if workspace_cache::is_binary_sample(head_slice) {
        return;
    }

    let is_utf16_bom = head_slice.starts_with(&[0xFF, 0xFE]) || head_slice.starts_with(&[0xFE, 0xFF]);
    if multiline || is_utf16_bom {
        drop(f);
        let Ok(bytes) = std::fs::read(&file.abs_path) else {
            return;
        };
        let decoded = kite_exec::decode_bytes_smart(&bytes, fallback);
        if decoded.is_binary {
            return;
        }
        search_decoded_text(
            &file.rel_path,
            &decoded.text,
            matcher,
            mode,
            multiline,
            ctx,
            max_results,
            out_lines,
        );
        return;
    }

    drop(f);
    let Ok(stream_file) = File::open(&file.abs_path) else {
        return;
    };
    let mut reader = BufReader::with_capacity(64 * 1024, stream_file);
    let mut raw_line = Vec::with_capacity(256);
    let mut line_idx = 0usize;
    let mut match_count = 0usize;
    let mut ring: VecDeque<(usize, String)> = VecDeque::with_capacity(ctx);
    let mut after_remaining = 0usize;
    let mut last_emitted: Option<usize> = None;

    loop {
        if out_lines.len() >= max_results {
            break;
        }
        raw_line.clear();
        let Ok(read_n) = reader.read_until(b'\n', &mut raw_line) else {
            break;
        };
        if read_n == 0 {
            break;
        }
        if raw_line.ends_with(b"\n") {
            raw_line.pop();
        }
        if raw_line.ends_with(b"\r") {
            raw_line.pop();
        }
        let line_slice = if line_idx == 0 {
            raw_line.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(&raw_line)
        } else {
            &raw_line
        };
        if workspace_cache::is_binary_sample(&line_slice[..line_slice.len().min(8192)]) {
            return;
        }
        let decoded = kite_exec::decode_bytes_smart(line_slice, fallback);
        if decoded.is_binary {
            return;
        }
        let line = decoded.text;
        let matched = matcher.is_match_line(&line);

        match mode {
            "files_with_matches" => {
                if matched {
                    out_lines.push(file.rel_path.clone());
                    return;
                }
            }
            "count" => {
                if matched {
                    match_count += 1;
                }
            }
            _ => {
                if matched {
                    while let Some((prev_idx, prev_line)) = ring.pop_front() {
                        if out_lines.len() >= max_results {
                            break;
                        }
                        if last_emitted.map_or(true, |last| prev_idx > last) {
                            out_lines.push(format!("{}-{}-{}", file.rel_path, prev_idx + 1, prev_line));
                            last_emitted = Some(prev_idx);
                        }
                    }
                    if out_lines.len() < max_results {
                        out_lines.push(format!("{}:{}:{}", file.rel_path, line_idx + 1, line));
                        last_emitted = Some(line_idx);
                    }
                    after_remaining = ctx;
                } else if after_remaining > 0 {
                    if out_lines.len() < max_results {
                        out_lines.push(format!("{}-{}-{}", file.rel_path, line_idx + 1, line));
                        last_emitted = Some(line_idx);
                    }
                    after_remaining -= 1;
                } else if ctx > 0 {
                    if ring.len() == ctx {
                        ring.pop_front();
                    }
                    ring.push_back((line_idx, line));
                }
            }
        }
        line_idx += 1;
    }

    if mode == "count" && match_count > 0 && out_lines.len() < max_results {
        out_lines.push(format!("{}:{match_count}", file.rel_path));
    }
}

fn search_text_or_regex_with_cache(
    cache: &WorkspaceCache,
    target: &Path,
    item: &SearchQueryItem,
    is_regex: bool,
) -> String {
    let case_sensitive = item.case_sensitive.unwrap_or(true);
    let multiline = item.multiline.unwrap_or(false);
    let matcher = match CompiledPatternMatcher::compile(&item.pattern, is_regex, case_sensitive, multiline) {
        Ok(m) => m,
        Err(err) => return err,
    };

    let mode = item.output_mode.as_deref().unwrap_or("content");
    let sort_mtime = item.sort_by.as_deref() == Some("mtime");
    let max_results = item
        .max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, 500);
    let ctx = item.context_lines.unwrap_or(0).min(20);
    let fallback = kite_exec::fallback_preference_from_env();

    let mut files = collect_candidate_files_with_cache(
        cache,
        target,
        item.glob.as_deref(),
        item.file_type.as_deref(),
        case_sensitive,
        MAX_WALK_FILES,
        sort_mtime,
    );
    sort_candidates(&mut files, sort_mtime);

    let mut out_lines: Vec<String> = Vec::new();
    for file in &files {
        if out_lines.len() >= max_results {
            break;
        }
        match cache.read_for_search(&file.abs_path) {
            Ok(SearchReadResult::SkipBinary) => continue,
            Ok(SearchReadResult::Bytes(bytes)) => {
                let decoded = kite_exec::decode_bytes_smart(&bytes, fallback);
                if decoded.is_binary {
                    continue;
                }
                search_decoded_text(
                    &file.rel_path,
                    &decoded.text,
                    &matcher,
                    mode,
                    multiline,
                    ctx,
                    max_results,
                    &mut out_lines,
                );
            }
            Ok(SearchReadResult::StreamFromDisk) => {
                stream_search_from_disk(
                    file,
                    &matcher,
                    mode,
                    multiline,
                    ctx,
                    max_results,
                    fallback,
                    &mut out_lines,
                );
            }
            Err(_) => continue,
        }
    }

    if out_lines.is_empty() {
        "(no matches)".to_string()
    } else {
        out_lines.join("\n")
    }
}

fn search_text_or_regex_rust(target: &Path, item: &SearchQueryItem, is_regex: bool) -> String {
    let case_sensitive = item.case_sensitive.unwrap_or(true);
    let multiline = item.multiline.unwrap_or(false);
    let matcher = match CompiledPatternMatcher::compile(&item.pattern, is_regex, case_sensitive, multiline) {
        Ok(m) => m,
        Err(err) => return err,
    };

    let mode = item.output_mode.as_deref().unwrap_or("content");
    let sort_mtime = item.sort_by.as_deref() == Some("mtime");
    let max_results = item
        .max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, 500);
    let ctx = item.context_lines.unwrap_or(0).min(20);
    let fallback = kite_exec::fallback_preference_from_env();

    let mut files = collect_candidate_files(
        target,
        item.glob.as_deref(),
        item.file_type.as_deref(),
        case_sensitive,
        MAX_WALK_FILES,
        sort_mtime,
    );
    sort_candidates(&mut files, sort_mtime);

    let mut out_lines: Vec<String> = Vec::new();
    for file in &files {
        if out_lines.len() >= max_results {
            break;
        }
        let Ok(meta) = std::fs::metadata(&file.abs_path) else {
            continue;
        };
        if meta.len() > MAX_FILE_READ_BYTES {
            continue;
        }
        let Ok(bytes) = std::fs::read(&file.abs_path) else {
            continue;
        };
        if workspace_cache::is_binary_sample(&bytes[..bytes.len().min(8192)]) {
            continue;
        }
        let decoded = kite_exec::decode_bytes_smart(&bytes, fallback);
        if decoded.is_binary {
            continue;
        }

        search_decoded_text(
            &file.rel_path,
            &decoded.text,
            &matcher,
            mode,
            multiline,
            ctx,
            max_results,
            &mut out_lines,
        );
    }

    if out_lines.is_empty() {
        "(no matches)".to_string()
    } else {
        out_lines.join("\n")
    }
}

fn execute_glob_query(target: &Path, item: &SearchQueryItem) -> String {
    let case_sensitive = item.case_sensitive.unwrap_or(!cfg!(windows));
    let sort_mtime = item.sort_by.as_deref() == Some("mtime");
    let max_results = item
        .max_results
        .unwrap_or(DEFAULT_MAX_RESULTS)
        .clamp(1, 500);

    let expanded = expand_llm_glob_patterns(&item.pattern, true);
    let matchers = compile_glob_matchers(&expanded, case_sensitive);
    if matchers.is_empty() {
        return format!("Invalid glob pattern: {}", item.pattern);
    }

    let mut files = collect_candidate_files_with_cache(
        workspace_cache::global(),
        target,
        None,
        item.file_type.as_deref(),
        case_sensitive,
        MAX_WALK_FILES,
        sort_mtime,
    );
    files.retain(|f| matchers.iter().any(|re| re.is_match(&f.rel_path)));
    sort_candidates(&mut files, sort_mtime);

    if files.is_empty() {
        return "(no matches)".to_string();
    }

    let total = files.len();
    let mut lines: Vec<String> = files
        .into_iter()
        .take(max_results)
        .map(|f| f.rel_path)
        .collect();
    if total > max_results {
        lines.push(format!("... ({total} total matches, capped at {max_results})"));
    }
    lines.join("\n")
}

fn execute_fuzzy_query(target: &Path, item: &SearchQueryItem) -> String {
    let query = item.pattern.trim();
    if query.is_empty() {
        return "Empty fuzzy query.".to_string();
    }
    let max_results = item
        .max_results
        .unwrap_or(DEFAULT_FUZZY_RESULTS)
        .clamp(1, 200);
    let tokens: Vec<String> = query
        .split_whitespace()
        .map(|t| t.to_ascii_lowercase())
        .collect();

    let files = collect_candidate_files_with_cache(
        workspace_cache::global(),
        target,
        item.glob.as_deref(),
        item.file_type.as_deref(),
        false,
        MAX_WALK_FILES,
        false,
    );

    let mut scored: Vec<(i64, String)> = files
        .into_iter()
        .filter_map(|f| fuzzy_score_path(&f.rel_path, &tokens).map(|s| (s, f.rel_path)))
        .collect();

    scored.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));

    if scored.is_empty() {
        return "(no matches)".to_string();
    }

    scored
        .into_iter()
        .take(max_results)
        .map(|(_, path)| path)
        .collect::<Vec<_>>()
        .join("\n")
}

fn fuzzy_score_path(rel_path: &str, tokens: &[String]) -> Option<i64> {
    let lower = rel_path.to_ascii_lowercase();
    let basename = lower.rsplit('/').next().unwrap_or(&lower);
    let mut total_score = 0i64;

    for tok in tokens {
        let tok_score = score_subsequence(&lower, basename, tok)?;
        total_score += tok_score;
    }

    // Prefer shorter paths slightly on ties.
    total_score -= (rel_path.len() as i64) / 4;
    Some(total_score)
}

fn score_subsequence(lower_path: &str, lower_base: &str, token: &str) -> Option<i64> {
    if token.is_empty() {
        return Some(0);
    }
    let path_chars: Vec<char> = lower_path.chars().collect();
    let tok_chars: Vec<char> = token.chars().collect();

    let mut p_idx = 0usize;
    let mut prev_match: Option<usize> = None;
    let mut score = 0i64;

    for &tc in &tok_chars {
        let mut found = None;
        while p_idx < path_chars.len() {
            if path_chars[p_idx] == tc {
                found = Some(p_idx);
                p_idx += 1;
                break;
            }
            p_idx += 1;
        }
        let pos = found?;
        score += 10;
        if let Some(prev) = prev_match {
            if pos == prev + 1 {
                score += 15;
            }
        }
        if pos == 0
            || matches!(
                path_chars[pos - 1],
                '/' | '_' | '-' | '.' | ' '
            )
        {
            score += 12;
        }
        prev_match = Some(pos);
    }

    if lower_base.contains(token) {
        score += 40;
    } else if lower_path.contains(token) {
        score += 20;
    }
    Some(score)
}

fn execute_git_query(target: &Path, item: &SearchQueryItem) -> (String, bool) {
    let argv = match validate_readonly_git_args(&item.pattern) {
        Ok(args) => args,
        Err(reason) => return (format!("[rejected: {reason}]"), false),
    };

    let work_dir = if target.is_file() {
        target.parent().unwrap_or(target)
    } else {
        target
    };

    let mut cmd = Command::new("git");
    configure_hidden_window(&mut cmd);
    cmd.args(&argv)
        .current_dir(work_dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    match run_command_bounded(cmd, DEFAULT_CMD_TIMEOUT_MS) {
        Ok((code, stdout, stderr)) => {
            if code != 0 {
                let err = stderr.trim();
                return (
                    if err.is_empty() {
                        format!("git exited with code {code}")
                    } else {
                        format!("git error: {err}")
                    },
                    false,
                );
            }
            let max_lines = item
                .max_results
                .unwrap_or(DEFAULT_MAX_RESULTS)
                .clamp(1, 500);
            let lines: Vec<&str> = stdout.lines().take(max_lines).collect();
            if lines.is_empty() {
                ("(clean / no output)".to_string(), false)
            } else {
                let total = stdout.lines().count();
                let mut out = lines.join("\n");
                if total > max_lines {
                    out.push_str(&format!("\n... ({total} total lines, capped at {max_lines})"));
                }
                (out, false)
            }
        }
        Err(CmdExecError::SpawnNotFound) => ("git binary not found in PATH.".to_string(), false),
        Err(CmdExecError::TimedOut(msg)) => (msg, true),
        Err(CmdExecError::Other(msg)) => (msg, false),
    }
}

/// Strictly validate read-only `git` command arguments, rejecting mutating subcommands,
/// global config/path overrides, and option-injection flags.
fn validate_readonly_git_args(raw: &str) -> Result<Vec<String>, String> {
    let mut tokens = split_shell_words(raw)?;
    if tokens.first().is_some_and(|t| t.eq_ignore_ascii_case("git")) {
        tokens.remove(0);
    }
    if tokens.is_empty() {
        return Err("empty git command".to_string());
    }

    let sub = tokens[0].as_str();
    if sub.starts_with('-') {
        return Err(format!("global git flag '{sub}' before subcommand is not allowed"));
    }
    if !GIT_READONLY_SUBCOMMANDS.contains(&sub) {
        return Err(format!("git subcommand '{sub}' is not in read-only allowlist"));
    }

    let args = &tokens[1..];
    for arg in args {
        if is_forbidden_git_arg(sub, arg) {
            return Err(format!("forbidden git flag '{arg}'"));
        }
    }

    match sub {
        "tag" => {
            let has_list = args.iter().any(|a| a == "--list" || a == "-l");
            if !has_list {
                return Err("git tag requires --list or -l".to_string());
            }
        }
        "remote" => {
            let has_readonly_action = args
                .iter()
                .any(|a| a == "-v" || a == "--verbose" || a == "show");
            if !has_readonly_action {
                return Err("git remote requires -v, --verbose, or show".to_string());
            }
            for a in args {
                if matches!(
                    a.as_str(),
                    "add"
                        | "remove"
                        | "rm"
                        | "rename"
                        | "set-url"
                        | "set-head"
                        | "set-branches"
                        | "prune"
                        | "update"
                ) {
                    return Err(format!("mutating git remote action '{a}' is not allowed"));
                }
            }
        }
        "branch" => {
            let allows_pattern_arg = args.iter().any(|a| {
                matches!(
                    a.as_str(),
                    "--list" | "-l" | "--contains" | "--merged" | "--no-merged" | "--points-at"
                ) || a.starts_with("--contains=")
                    || a.starts_with("--merged=")
                    || a.starts_with("--no-merged=")
                    || a.starts_with("--points-at=")
            });
            if !allows_pattern_arg && args.iter().any(|a| !a.starts_with('-')) {
                return Err("git branch creation via positional arg is not allowed".to_string());
            }
        }
        _ => {}
    }

    Ok(tokens)
}

fn is_forbidden_git_arg(sub: &str, arg: &str) -> bool {
    let lower = arg.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        "-c"
            | "--config"
            | "--upload-pack"
            | "--receive-pack"
            | "--exec"
            | "--ext-diff"
            | "--output"
            | "--force"
            | "--delete"
            | "--move"
            | "--copy"
            | "--git-dir"
            | "--work-tree"
            | "--exec-path"
            | "--set-upstream-to"
            | "--unset-upstream"
            | "--edit-description"
            | "--create-reflog"
    ) {
        return true;
    }

    for prefix in [
        "--config=",
        "--upload-pack=",
        "--receive-pack=",
        "--exec=",
        "--output=",
        "--git-dir=",
        "--work-tree=",
        "--exec-path=",
        "--set-upstream-to=",
    ] {
        if lower.starts_with(prefix) {
            return true;
        }
    }

    if arg.starts_with('-') && !arg.starts_with("--") && arg.len() > 1 {
        let cluster = &arg[1..];
        let forbidden_chars = match sub {
            "branch" => &['c', 'C', 'f', 'D', 'd', 'm', 'M', 'u'][..],
            "tag" => &['c', 'f', 'D', 'd', 'm', 'M', 'a', 's', 'u'][..],
            _ => &['c', 'f', 'D', 'd', 'm', 'M'][..],
        };
        if cluster.chars().any(|ch| forbidden_chars.contains(&ch)) {
            return true;
        }
    }

    false
}

fn split_shell_words(input: &str) -> Result<Vec<String>, String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_single = false;
    let mut in_double = false;
    let mut escaped = false;

    for ch in input.chars() {
        if escaped {
            cur.push(ch);
            escaped = false;
            continue;
        }
        if ch == '\\' && !in_single {
            escaped = true;
            continue;
        }
        if ch == '\'' && !in_double {
            in_single = !in_single;
            continue;
        }
        if ch == '"' && !in_single {
            in_double = !in_double;
            continue;
        }
        if !in_single && !in_double && ch.is_whitespace() {
            if !cur.is_empty() {
                out.push(std::mem::take(&mut cur));
            }
            continue;
        }
        if !in_single && !in_double && matches!(ch, ';' | '|' | '&' | '>' | '<' | '`') {
            return Err(format!("shell metacharacter '{ch}' is not allowed in git query"));
        }
        cur.push(ch);
    }

    if in_single || in_double {
        return Err("unterminated quote in git query".to_string());
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    Ok(out)
}

fn execute_codegraph_query(target: &Path, item: &SearchQueryItem) -> (String, bool) {
    let target_dir = if target.is_file() {
        target.parent().unwrap_or(target)
    } else {
        target
    };
    if !target_dir.join(".codegraph").exists() {
        return (
            format!(
                "[codegraph unavailable: no .codegraph index in {}; use text/regex/glob queries]",
                target_dir.display()
            ),
            false,
        );
    }
    if item.pattern.trim().is_empty() {
        return ("Empty codegraph query pattern.".to_string(), false);
    }

    let mut cmd = Command::new("codegraph");
    configure_hidden_window(&mut cmd);
    cmd.args(["explore", item.pattern.trim()])
        .current_dir(target_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    match run_command_bounded(cmd, DEFAULT_CMD_TIMEOUT_MS) {
        Ok((code, stdout, stderr)) => {
            if code != 0 {
                let err = stderr.trim();
                return (
                    if err.is_empty() {
                        format!("[codegraph explore failed with exit code {code}]")
                    } else {
                        format!("[codegraph explore failed: {err}]")
                    },
                    false,
                );
            }
            let trimmed = stdout.trim();
            if trimmed.is_empty() {
                ("(no codegraph results)".to_string(), false)
            } else {
                (trimmed.to_string(), false)
            }
        }
        Err(CmdExecError::SpawnNotFound) => (
            "[codegraph unavailable: `codegraph` CLI not found in PATH; use text/regex/glob queries]"
                .to_string(),
            false,
        ),
        Err(CmdExecError::TimedOut(msg)) => (format!("[codegraph unavailable: {msg}]"), true),
        Err(CmdExecError::Other(msg)) => (format!("[codegraph unavailable: {msg}]"), false),
    }
}

enum CmdExecError {
    SpawnNotFound,
    TimedOut(String),
    Other(String),
}

fn configure_hidden_window(_cmd: &mut Command) {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        _cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn drain_bounded_stream<R: Read + Send + 'static>(mut reader: R) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let remaining = MAX_STREAM_CAPTURE_BYTES.saturating_sub(buf.len());
                    if remaining > 0 {
                        buf.extend_from_slice(&chunk[..n.min(remaining)]);
                    }
                }
            }
        }
        buf
    })
}

fn run_command_bounded(
    mut cmd: Command,
    timeout_ms: u64,
) -> Result<(i32, String, String), CmdExecError> {
    let mut child = cmd.spawn().map_err(|e| {
        if e.kind() == std::io::ErrorKind::NotFound {
            CmdExecError::SpawnNotFound
        } else {
            CmdExecError::Other(format!("spawn failed: {e}"))
        }
    })?;

    let out_handle = child.stdout.take().map(drain_bounded_stream);
    let err_handle = child.stderr.take().map(drain_bounded_stream);

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(100));
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return Err(CmdExecError::TimedOut(format!(
                        "command timed out after {timeout_ms} ms"
                    )));
                }
                std::thread::sleep(Duration::from_millis(8));
            }
            Err(e) => {
                let _ = child.kill();
                return Err(CmdExecError::Other(format!("wait failed: {e}")));
            }
        }
    };

    let stdout_bytes = out_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();
    let stderr_bytes = err_handle
        .and_then(|h| h.join().ok())
        .unwrap_or_default();

    Ok((
        status.code().unwrap_or(-1),
        String::from_utf8_lossy(&stdout_bytes).into_owned(),
        String::from_utf8_lossy(&stderr_bytes).into_owned(),
    ))
}

/// Recover common LLM glob mistakes:
/// - Split top-level `|` alternations (`*.ts|*.tsx` -> `["*.ts", "*.tsx"]`).
/// - Expand `{a,b}` brace groups (when `expand_braces` is true).
/// - Expand bare keywords (`foo` -> `*foo*`) when free of glob metacharacters and `/`.
fn expand_llm_glob_patterns(raw: &str, expand_braces: bool) -> Vec<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return vec!["*".to_string()];
    }

    let mut top_parts = Vec::new();
    let mut cur = String::new();
    let mut brace_depth = 0usize;
    for ch in trimmed.chars() {
        match ch {
            '{' => {
                brace_depth += 1;
                cur.push(ch);
            }
            '}' => {
                brace_depth = brace_depth.saturating_sub(1);
                cur.push(ch);
            }
            '|' if brace_depth == 0 => {
                let piece = cur.trim();
                if !piece.is_empty() {
                    top_parts.push(piece.to_string());
                }
                cur.clear();
            }
            _ => cur.push(ch),
        }
    }
    let tail = cur.trim();
    if !tail.is_empty() {
        top_parts.push(tail.to_string());
    }
    if top_parts.is_empty() {
        top_parts.push(trimmed.to_string());
    }

    let mut expanded = Vec::new();
    for part in top_parts {
        let norm = part.replace('\\', "/").trim_start_matches("./").to_string();
        if expand_braces {
            for brace_item in expand_brace_group(&norm) {
                expanded.push(recover_bare_keyword(&brace_item));
            }
        } else {
            expanded.push(recover_bare_keyword(&norm));
        }
    }
    expanded
}

fn expand_brace_group(pattern: &str) -> Vec<String> {
    let Some(open) = pattern.find('{') else {
        return vec![pattern.to_string()];
    };
    let Some(rel_close) = pattern[open + 1..].find('}') else {
        return vec![pattern.to_string()];
    };
    let close = open + 1 + rel_close;
    let prefix = &pattern[..open];
    let inner = &pattern[open + 1..close];
    let suffix = &pattern[close + 1..];

    let mut results = Vec::new();
    for alt in inner.split(',').take(32) {
        let joined = format!("{prefix}{}{suffix}", alt.trim());
        for sub in expand_brace_group(&joined) {
            if results.len() >= 32 {
                break;
            }
            results.push(sub);
        }
    }
    if results.is_empty() {
        vec![pattern.to_string()]
    } else {
        results
    }
}

fn recover_bare_keyword(pattern: &str) -> String {
    let has_glob_meta = pattern
        .chars()
        .any(|c| matches!(c, '*' | '?' | '[' | '{'));
    if !has_glob_meta && !pattern.contains('/') {
        format!("*{pattern}*")
    } else {
        pattern.to_string()
    }
}

fn compile_glob_matchers(patterns: &[String], case_sensitive: bool) -> Vec<Regex> {
    patterns
        .iter()
        .filter_map(|p| glob_to_regex(p, case_sensitive))
        .collect()
}

fn glob_to_regex(pattern: &str, case_sensitive: bool) -> Option<Regex> {
    let norm = pattern.replace('\\', "/").trim_start_matches("./").to_string();
    let chars: Vec<char> = norm.chars().collect();
    let mut re = String::from("^");
    if !norm.contains('/') {
        re.push_str("(?:.+/)?");
    }

    let mut i = 0usize;
    while i < chars.len() {
        match chars[i] {
            '*' => {
                if i + 1 < chars.len() && chars[i + 1] == '*' {
                    if i + 2 < chars.len() && chars[i + 2] == '/' {
                        re.push_str("(?:.+/)?");
                        i += 3;
                    } else {
                        re.push_str(".*");
                        i += 2;
                    }
                } else {
                    re.push_str("[^/]*");
                    i += 1;
                }
            }
            '?' => {
                re.push_str("[^/]");
                i += 1;
            }
            '[' => {
                if let Some(rel_end) = chars[i + 1..].iter().position(|&c| c == ']') {
                    let end = i + 1 + rel_end;
                    re.push('[');
                    for (offset, &ch) in chars[i + 1..end].iter().enumerate() {
                        if offset == 0 && ch == '!' {
                            re.push('^');
                        } else {
                            re.push(ch);
                        }
                    }
                    re.push(']');
                    i = end + 1;
                } else {
                    re.push_str(r"\[");
                    i += 1;
                }
            }
            ch => {
                if ".+^$(){}|\\".contains(ch) {
                    re.push('\\');
                }
                re.push(ch);
                i += 1;
            }
        }
    }
    re.push('$');

    RegexBuilder::new(&re)
        .case_insensitive(!case_sensitive)
        .build()
        .ok()
}

fn file_type_extensions(file_type: &str) -> Option<&'static [&'static str]> {
    match file_type.trim().to_ascii_lowercase().as_str() {
        "rust" | "rs" => Some(&["rs"]),
        "ts" | "typescript" => Some(&["ts", "tsx", "mts", "cts"]),
        "tsx" => Some(&["tsx"]),
        "js" | "javascript" => Some(&["js", "jsx", "mjs", "cjs"]),
        "jsx" => Some(&["jsx"]),
        "py" | "python" => Some(&["py", "pyi"]),
        "go" => Some(&["go"]),
        "md" | "markdown" => Some(&["md", "mdx"]),
        "json" => Some(&["json", "jsonc"]),
        "toml" => Some(&["toml"]),
        "yaml" | "yml" => Some(&["yaml", "yml"]),
        "css" => Some(&["css", "scss", "less"]),
        "html" => Some(&["html", "htm"]),
        "sh" | "bash" => Some(&["sh", "bash", "zsh"]),
        "sql" => Some(&["sql"]),
        "c" => Some(&["c", "h"]),
        "cpp" => Some(&["cpp", "cc", "cxx", "hpp", "hh", "h"]),
        "java" => Some(&["java"]),
        "kt" | "kotlin" => Some(&["kt", "kts"]),
        "swift" => Some(&["swift"]),
        _ => None,
    }
}

fn matches_file_type(path: &Path, exts: Option<&[&str]>) -> bool {
    let Some(allowed) = exts else {
        return true;
    };
    let Some(ext) = path.extension().and_then(|e| e.to_str()) else {
        return false;
    };
    allowed.iter().any(|a| ext.eq_ignore_ascii_case(a))
}

fn is_skipped_dir(name: &str) -> bool {
    SKIP_DIRS.iter().any(|d| d.eq_ignore_ascii_case(name))
}

fn walk_directory_entries(root: &Path, max_files: usize) -> Vec<CachedFileEntry> {
    let mut entries = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if entries.len() >= max_files {
            break;
        }
        let Ok(rd) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in rd.flatten() {
            if entries.len() >= max_files {
                break;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if ft.is_dir() {
                if !is_skipped_dir(&name) {
                    stack.push(path);
                }
            } else if ft.is_file() {
                let rel_path = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                let ext_lower = path
                    .extension()
                    .and_then(|e| e.to_str())
                    .map(|e| e.to_ascii_lowercase())
                    .unwrap_or_default();
                entries.push(CachedFileEntry {
                    abs_path: path,
                    rel_path,
                    file_name: name,
                    ext_lower,
                    is_dir: false,
                    is_file: true,
                    is_symlink: ft.is_symlink(),
                });
            }
        }
    }
    entries
}

fn get_or_build_tree_entries(cache: &WorkspaceCache, root: &Path) -> Arc<Vec<CachedFileEntry>> {
    match cache.get_or_lead_tree(root, false, false, None, None) {
        TreeLookup::Hit(rec) => Arc::clone(&rec.entries),
        TreeLookup::Lead(guard) => {
            if let Some((watcher, start_epoch)) = cache.begin_watched_walk(root) {
                let entries = walk_directory_entries(root, MAX_WALK_FILES);
                let rec = cache.put_tree(
                    root,
                    false,
                    false,
                    None,
                    entries,
                    0,
                    &watcher,
                    start_epoch,
                );
                drop(guard);
                Arc::clone(&rec.entries)
            } else {
                drop(guard);
                Arc::new(walk_directory_entries(root, MAX_WALK_FILES))
            }
        }
        TreeLookup::Bypass => Arc::new(walk_directory_entries(root, MAX_WALK_FILES)),
    }
}

fn filter_entries_to_candidates(
    entries: &[CachedFileEntry],
    glob_matchers: &[Regex],
    type_exts: Option<&[&str]>,
    max_files: usize,
    need_mtime: bool,
) -> Vec<FileCandidate> {
    let mut out = Vec::new();
    for entry in entries {
        if out.len() >= max_files {
            break;
        }
        if !entry.is_file {
            continue;
        }
        if !matches_file_type(&entry.abs_path, type_exts) {
            continue;
        }
        if !glob_matchers.is_empty() && !glob_matchers.iter().any(|re| re.is_match(&entry.rel_path)) {
            continue;
        }
        let mtime = if need_mtime {
            std::fs::metadata(&entry.abs_path)
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH)
        } else {
            SystemTime::UNIX_EPOCH
        };
        out.push(FileCandidate {
            rel_path: entry.rel_path.clone(),
            abs_path: entry.abs_path.clone(),
            mtime,
        });
    }
    out
}

fn collect_candidate_files_with_cache(
    cache: &WorkspaceCache,
    root: &Path,
    glob_filter: Option<&str>,
    file_type: Option<&str>,
    case_sensitive: bool,
    max_files: usize,
    need_mtime: bool,
) -> Vec<FileCandidate> {
    let glob_matchers = glob_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|g| compile_glob_matchers(&expand_llm_glob_patterns(g, true), case_sensitive))
        .unwrap_or_default();
    let type_exts = file_type.and_then(file_type_extensions);

    if root.is_file() {
        let rel = root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        if matches_file_type(root, type_exts)
            && (glob_matchers.is_empty() || glob_matchers.iter().any(|re| re.is_match(&rel)))
        {
            let mtime = if need_mtime {
                std::fs::metadata(root)
                    .and_then(|m| m.modified())
                    .unwrap_or(SystemTime::UNIX_EPOCH)
            } else {
                SystemTime::UNIX_EPOCH
            };
            return vec![FileCandidate {
                rel_path: rel,
                abs_path: root.to_path_buf(),
                mtime,
            }];
        }
        return Vec::new();
    }

    if cache.is_enabled() {
        let entries = get_or_build_tree_entries(cache, root);
        return filter_entries_to_candidates(
            &entries,
            &glob_matchers,
            type_exts,
            max_files,
            need_mtime,
        );
    }

    collect_candidate_files(root, glob_filter, file_type, case_sensitive, max_files, need_mtime)
}

fn collect_candidate_files(
    root: &Path,
    glob_filter: Option<&str>,
    file_type: Option<&str>,
    case_sensitive: bool,
    max_files: usize,
    need_mtime: bool,
) -> Vec<FileCandidate> {
    let glob_matchers = glob_filter
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|g| compile_glob_matchers(&expand_llm_glob_patterns(g, true), case_sensitive))
        .unwrap_or_default();
    let type_exts = file_type.and_then(file_type_extensions);

    let mut out = Vec::new();
    if root.is_file() {
        let rel = root
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("file")
            .to_string();
        let mtime = if need_mtime {
            std::fs::metadata(root)
                .and_then(|m| m.modified())
                .unwrap_or(SystemTime::UNIX_EPOCH)
        } else {
            SystemTime::UNIX_EPOCH
        };
        if matches_file_type(root, type_exts)
            && (glob_matchers.is_empty() || glob_matchers.iter().any(|re| re.is_match(&rel)))
        {
            out.push(FileCandidate {
                rel_path: rel,
                abs_path: root.to_path_buf(),
                mtime,
            });
        }
        return out;
    }

    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        if out.len() >= max_files {
            break;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if out.len() >= max_files {
                break;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            let name = entry.file_name().to_string_lossy().into_owned();
            let path = entry.path();
            if ft.is_dir() {
                if !is_skipped_dir(&name) {
                    stack.push(path);
                }
            } else if ft.is_file() {
                if !matches_file_type(&path, type_exts) {
                    continue;
                }
                let rel = path
                    .strip_prefix(root)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                if !glob_matchers.is_empty() && !glob_matchers.iter().any(|re| re.is_match(&rel)) {
                    continue;
                }
                let mtime = if need_mtime {
                    entry
                        .metadata()
                        .and_then(|m| m.modified())
                        .unwrap_or(SystemTime::UNIX_EPOCH)
                } else {
                    SystemTime::UNIX_EPOCH
                };
                out.push(FileCandidate {
                    rel_path: rel,
                    abs_path: path,
                    mtime,
                });
            }
        }
    }
    out
}

fn sort_candidates(files: &mut [FileCandidate], sort_mtime: bool) {
    if sort_mtime {
        files.sort_by(|a, b| b.mtime.cmp(&a.mtime).then_with(|| a.rel_path.cmp(&b.rel_path)));
    } else {
        files.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::thread;
    use tempfile::TempDir;

    fn make_query(query_type: &str, pattern: &str) -> SearchQueryItem {
        SearchQueryItem {
            query_type: query_type.to_string(),
            pattern: pattern.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn mixed_queries_text_regex_glob_fuzzy_and_codegraph_fallback() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("src")).unwrap();
        fs::create_dir_all(root.join("web")).unwrap();
        fs::write(
            root.join("src/engine.rs"),
            "pub fn compute_budget(x: usize) -> usize {\n    x + 42\n}\n",
        )
        .unwrap();
        fs::write(
            root.join("web/panel.tsx"),
            "export const ContextPanel = () => <div>alpha_token</div>;\n",
        )
        .unwrap();
        fs::write(
            root.join("web/helper.ts"),
            "export function formatToken(n: number) { return String(n); }\n",
        )
        .unwrap();

        let req = BatchSearchRequest {
            cwd: Some(root.to_string_lossy().into_owned()),
            queries: vec![
                make_query("text", "compute_budget"),
                make_query("regex", r"export\s+(const|function)\s+\w+"),
                make_query("glob", "*.ts|*.tsx"),
                make_query("fuzzy", "ctxpnl"),
                make_query("codegraph", "compute_budget"),
            ],
            ..Default::default()
        };

        let resp = execute_batch_search(None, &req);
        assert_eq!(resp.query_count, 5);
        assert!(resp.text.contains("engine.rs"));
        assert!(resp.text.contains("ContextPanel"));
        assert!(resp.text.contains("panel.tsx"));
        assert!(resp.text.contains("helper.ts"));
        assert!(resp.text.to_lowercase().contains("codegraph"));
        assert!(resp.delivered_bytes <= DEFAULT_INLINE_MAX_BYTES);
        assert_eq!(resp.delivered_bytes, resp.text.len());
    }

    #[test]
    fn pure_rust_text_regex_fallback_supports_modes_context_multiline_and_globs() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        fs::write(
            root.join("alpha.ts"),
            "header\nfn_start(\n  arg_one\n)\nfooter\n",
        )
        .unwrap();
        fs::write(root.join("beta.tsx"), "ALPHA_TOKEN\nalpha_token\n").unwrap();
        fs::write(root.join("ignored.md"), "alpha_token\n").unwrap();

        let mut q_content = make_query("text", "arg_one");
        q_content.context_lines = Some(1);
        q_content.glob = Some("*.ts|*.tsx".to_string());
        let out_content = search_text_or_regex_rust(root, &q_content, false);
        assert!(out_content.contains("alpha.ts:3:  arg_one"));
        assert!(out_content.contains("alpha.ts-2-fn_start("));
        assert!(out_content.contains("alpha.ts-4-)"));

        let mut q_multi = make_query("regex", r"fn_start\(\s+arg_one\s+\)");
        q_multi.multiline = Some(true);
        let out_multi = search_text_or_regex_rust(root, &q_multi, true);
        assert!(out_multi.contains("alpha.ts:2:"));

        let mut q_count = make_query("text", "alpha_token");
        q_count.case_sensitive = Some(false);
        q_count.output_mode = Some("count".to_string());
        q_count.file_type = Some("tsx".to_string());
        let out_count = search_text_or_regex_rust(root, &q_count, false);
        assert_eq!(out_count, "beta.tsx:2");

        let mut q_files = make_query("text", "alpha_token");
        q_files.case_sensitive = Some(false);
        q_files.output_mode = Some("files_with_matches".to_string());
        let out_files = search_text_or_regex_rust(root, &q_files, false);
        assert!(out_files.contains("beta.tsx"));
        assert!(out_files.contains("ignored.md"));
    }

    #[test]
    fn glob_recovery_supports_bare_keyword_alternation_and_mtime_sort() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        fs::write(root.join("older_widget.ts"), "old").unwrap();
        thread::sleep(Duration::from_millis(30));
        fs::write(root.join("newer_widget.tsx"), "new").unwrap();
        fs::write(root.join("ignore.md"), "doc").unwrap();

        let mut q_bare = make_query("glob", "widget");
        q_bare.sort_by = Some("mtime".to_string());

        let mut q_alt = make_query("glob", "*.ts|*.tsx");
        q_alt.sort_by = Some("mtime".to_string());

        let resp = execute_batch_search(
            None,
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![q_bare, q_alt],
                ..Default::default()
            },
        );

        assert!(resp.text.contains("newer_widget.tsx"));
        assert!(resp.text.contains("older_widget.ts"));
        assert!(!resp.text.contains("ignore.md"));

        let pos_new = resp.text.find("newer_widget.tsx").unwrap();
        let pos_old = resp.text.find("older_widget.ts").unwrap();
        assert!(pos_new < pos_old, "newest file should sort first by mtime");
    }

    #[test]
    fn git_engine_allows_readonly_and_rejects_write_or_injection_flags() {
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .and_then(|p| p.parent())
            .and_then(|p| p.parent())
            .unwrap();

        let req = BatchSearchRequest {
            cwd: Some(repo_root.to_string_lossy().into_owned()),
            queries: vec![
                make_query("git", "status --short"),
                make_query("git", "log -n 2 --oneline"),
                make_query("git", "tag --list"),
                make_query("git", "remote -v"),
                make_query("git", "commit -m evil"),
                make_query("git", "branch -D main"),
                make_query("git", "-c core.fsmonitor=calc status"),
                make_query("git", "diff --ext-diff"),
                make_query("git", "diff --output=leak.txt"),
                make_query("git", "log --upload-pack=evil"),
                make_query("git", "tag v9.9.9-injected"),
                make_query("git", "branch rogue-branch"),
                make_query("git", "remote add origin https://example.com/x.git"),
            ],
            ..Default::default()
        };

        let resp = execute_batch_search(None, &req);
        assert_eq!(resp.query_count, 13);
        assert_eq!(
            resp.text.matches("[rejected:").count(),
            9,
            "all 9 unsafe git queries must be rejected: {}",
            resp.text
        );
    }

    #[test]
    fn enforces_utf8_byte_cap_ccr_spill_and_ledger_telemetry() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        let mut big = String::new();
        for i in 0..400 {
            big.push_str(&format!(
                "needle_{i:03}: café 🚀 multi-byte payload line number {i:03}\n"
            ));
        }
        fs::write(root.join("big_utf8.txt"), &big).unwrap();

        let engine = ContextEngine::open_in_memory().unwrap();
        let mut q = make_query("text", "needle_");
        q.max_results = Some(400);

        let resp = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![q],
                max_bytes: Some(2_000),
                session_id: Some("s-batch-test".to_string()),
                agent: Some("tester".to_string()),
                provider: Some("local".to_string()),
                model: Some("unit".to_string()),
                ..Default::default()
            },
        );

        assert!(resp.text.len() <= 2_000, "got {} bytes", resp.text.len());
        assert_eq!(resp.delivered_bytes, resp.text.len());
        assert!(resp.raw_bytes > 2_000);
        let hash = resp.ccr_hash.clone().expect("CCR hash must be present");
        assert!(
            resp.text.contains(&format!("<<ccr:{hash}>>")),
            "response must contain CCR sentinel: {}",
            resp.text
        );

        let retrieved = engine.ccr().retrieve(&hash).unwrap();
        assert!(retrieved.original_text.contains("needle_399"));

        let snap = engine.ledger().snapshot(Some("s-batch-test")).unwrap();
        assert_eq!(snap.session.requests, 1);
        assert!(snap
            .categories
            .iter()
            .any(|c| c.category == "search" && c.requests == 1));
    }

    #[test]
    fn enforces_default_8800_byte_cap_on_large_unbounded_request() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        for idx in 0..6 {
            let mut body = String::new();
            for line in 0..120 {
                body.push_str(&format!(
                    "match_target file_{idx} line_{line:03} — áéíóú 🚀 padding text for byte cap\n"
                ));
            }
            fs::write(root.join(format!("f{idx}.txt")), body).unwrap();
        }

        let mut q1 = make_query("text", "match_target");
        q1.max_results = Some(500);
        let mut q2 = make_query("regex", r"line_\d{3}");
        q2.max_results = Some(500);

        let engine = ContextEngine::open_in_memory().unwrap();
        let resp = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![q1, q2],
                max_bytes: Some(99_999),
                ..Default::default()
            },
        );

        assert!(resp.text.len() <= DEFAULT_INLINE_MAX_BYTES);
        assert_eq!(resp.delivered_bytes, resp.text.len());
        assert!(resp.ccr_hash.is_some());
    }

    #[test]
    fn handles_concurrent_batch_and_cross_repo_absolute_path() {
        let tmp_a = TempDir::new().unwrap();
        let tmp_b = TempDir::new().unwrap();
        fs::write(tmp_a.path().join("a.txt"), "root_a_signal").unwrap();
        fs::write(tmp_b.path().join("b.txt"), "external_b_signal").unwrap();

        let mut queries = Vec::new();
        for i in 0..8 {
            if i % 2 == 0 {
                queries.push(make_query("text", "root_a_signal"));
            } else {
                let mut q = make_query("text", "external_b_signal");
                q.path = Some(tmp_b.path().to_string_lossy().into_owned());
                queries.push(q);
            }
        }

        let resp = execute_batch_search(
            None,
            &BatchSearchRequest {
                cwd: Some(tmp_a.path().to_string_lossy().into_owned()),
                queries,
                ..Default::default()
            },
        );

        assert_eq!(resp.query_count, 8);
        assert_eq!(resp.text.matches("a.txt:1:root_a_signal").count(), 4);
        assert_eq!(resp.text.matches("b.txt:1:external_b_signal").count(), 4);
    }

    fn init_temp_git_repo() -> TempDir {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        for args in [
            vec!["init"],
            vec!["config", "user.name", "Kite Test"],
            vec!["config", "user.email", "kite-test@example.com"],
        ] {
            let status = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {:?} failed", args);
        }
        fs::create_dir_all(root.join("src")).unwrap();
        fs::write(
            root.join("src/alpha.rs"),
            "pub fn unique_needle_v1() -> usize {\n    42\n}\n",
        )
        .unwrap();
        for args in [vec!["add", "."], vec!["commit", "-m", "init"]] {
            let status = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(status.success(), "git {:?} failed", args);
        }
        tmp
    }

    #[test]
    fn execute_batch_search_caches_across_sessions_and_invalidates_on_dirty_or_fresh() {
        let parsed: BatchSearchRequest =
            serde_json::from_str(r#"{"queries":[{"type":"text","pattern":"x"}],"fresh":true}"#)
                .unwrap();
        assert_eq!(parsed.fresh, Some(true));
        let parsed_default: BatchSearchRequest =
            serde_json::from_str(r#"{"queries":[{"type":"text","pattern":"x"}]}"#).unwrap();
        assert_eq!(parsed_default.fresh, None);

        let repo = init_temp_git_repo();
        let root = repo.path();
        let engine = ContextEngine::open_in_memory().unwrap();

        // 1. Session A misses tool_cache, executes query, and populates cache.
        reset_batch_search_exec_count();
        let res_a = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![make_query("text", "unique_needle_")],
                session_id: Some("sess-a".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(res_a.text.contains("unique_needle_v1"));

        // 2. Session B with equivalent canonical args (trailing slash + explicit default mode)
        //    hits tool_cache without executing ripgrep/Rust fallback and records SavingsLedger hit.
        reset_batch_search_exec_count();
        let mut q_norm = make_query("TEXT", "unique_needle_");
        q_norm.output_mode = Some("content".to_string());
        let res_b = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(format!("{}/.", root.display())),
                queries: vec![q_norm],
                max_bytes: Some(DEFAULT_INLINE_MAX_BYTES),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(
            batch_search_exec_count(),
            0,
            "Session B must reuse cached batch_search output without re-running queries"
        );
        assert_eq!(res_b.text, res_a.text);
        assert_eq!(res_b.raw_bytes, res_a.raw_bytes);
        let snap_b = engine.ledger().snapshot(Some("sess-b")).unwrap();
        assert_eq!(snap_b.session.cache_hits, 1);

        // 3. `fresh: Some(true)` bypasses cache lookup and re-runs query.
        reset_batch_search_exec_count();
        let res_fresh = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![make_query("text", "unique_needle_")],
                fresh: Some(true),
                session_id: Some("sess-b".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(res_fresh.text.contains("unique_needle_v1"));

        // 4. Dirty tracked edit immediately invalidates workspace fingerprint -> misses cache.
        let alpha_path = root.join("src/alpha.rs");
        fs::write(
            &alpha_path,
            "pub fn unique_needle_v2() -> usize {\n    99\n}\n",
        )
        .unwrap();
        crate::workspace_cache::global().invalidate_file_mutation(&alpha_path, false);
        reset_batch_search_exec_count();
        let res_c = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![make_query("text", "unique_needle_")],
                session_id: Some("sess-c".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(res_c.text.contains("unique_needle_v2"));
        assert!(!res_c.text.contains("unique_needle_v1"));

        // 5. Creating an untracked file immediately invalidates workspace fingerprint too.
        let untracked_path = root.join("src/untracked_beta.rs");
        fs::write(
            &untracked_path,
            "pub fn unique_needle_untracked() {}\n",
        )
        .unwrap();
        crate::workspace_cache::global().invalidate_file_mutation(&untracked_path, true);
        reset_batch_search_exec_count();
        let res_d = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![make_query("text", "unique_needle_")],
                session_id: Some("sess-d".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(res_d.text.contains("untracked_beta.rs"));

        // 6. CCR-spilled large search preserves ccr_hash and raw_bytes on cross-session cache hit.
        let mut big = String::new();
        for i in 0..250 {
            big.push_str(&format!("big_cache_needle_{i:03} payload line\n"));
        }
        let big_path = root.join("src/big.txt");
        fs::write(&big_path, &big).unwrap();
        crate::workspace_cache::global().invalidate_file_mutation(&big_path, true);
        let mut q_big = make_query("text", "big_cache_needle_");
        q_big.max_results = Some(250);
        let big_req_a = BatchSearchRequest {
            cwd: Some(root.to_string_lossy().into_owned()),
            queries: vec![q_big.clone()],
            max_bytes: Some(1_000),
            session_id: Some("sess-big-a".to_string()),
            ..Default::default()
        };
        let big_a = execute_batch_search(Some(&engine), &big_req_a);
        assert!(big_a.ccr_hash.is_some());
        assert!(big_a.raw_bytes > 1_000);

        reset_batch_search_exec_count();
        let big_b = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                session_id: Some("sess-big-b".to_string()),
                ..big_req_a
            },
        );
        assert_eq!(batch_search_exec_count(), 0);
        assert_eq!(big_b.ccr_hash, big_a.ccr_hash);
        assert_eq!(big_b.raw_bytes, big_a.raw_bytes);
        assert_eq!(big_b.text, big_a.text);
        let snap_big_b = engine.ledger().snapshot(Some("sess-big-b")).unwrap();
        assert_eq!(snap_big_b.session.cache_hits, 1);
        assert!(snap_big_b.session.tokens_saved > 0);

        // 7. Cross-repo absolute path pointing outside git root is NOT cached under workspace fingerprint.
        let external = TempDir::new().unwrap();
        fs::write(external.path().join("ext.txt"), "ext_signal_v1").unwrap();
        let mut q_ext = make_query("text", "ext_signal_");
        q_ext.path = Some(external.path().to_string_lossy().into_owned());
        reset_batch_search_exec_count();
        let ext_1 = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![q_ext.clone()],
                session_id: Some("sess-ext-1".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(ext_1.text.contains("ext_signal_v1"));

        fs::write(external.path().join("ext.txt"), "ext_signal_v2").unwrap();
        reset_batch_search_exec_count();
        let ext_2 = execute_batch_search(
            Some(&engine),
            &BatchSearchRequest {
                cwd: Some(root.to_string_lossy().into_owned()),
                queries: vec![q_ext],
                session_id: Some("sess-ext-2".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(batch_search_exec_count(), 1);
        assert!(ext_2.text.contains("ext_signal_v2"));
    }

    #[ignore]
    #[test]
    fn bench_ab_workspace_tool_cache_8_agents() {
        use crate::tools::{
            outline_slices::{execute_outline, OutlineRequest},
            run_checks::{execute_run_checks, CheckCommandItem, RunChecksRequest},
        };
        use std::hint::black_box;
        use std::time::Instant;

        fn median_f64(mut vals: Vec<f64>) -> (f64, f64, f64) {
            vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            let mid = vals.len() / 2;
            let med = if vals.len() % 2 == 0 {
                (vals[mid - 1] + vals[mid]) / 2.0
            } else {
                vals[mid]
            };
            (med, vals[0], vals[vals.len() - 1])
        }

        let repo = init_temp_git_repo();
        let root = repo.path();
        for idx in 0..80 {
            let mut body = String::new();
            for j in 0..25 {
                body.push_str(&format!(
                    "pub fn bench_sym_{idx}_{j}(x: usize) -> usize {{ /* unique_bench_token_{j} */ x + {j} }}\n"
                ));
            }
            fs::write(root.join(format!("src/mod_{idx:02}.rs")), body).unwrap();
        }
        for args in [vec!["add", "."], vec!["commit", "-m", "bench fixtures"]] {
            let st = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(st.success(), "git fixture commit failed");
        }

        let cwd_str = root.to_string_lossy().into_owned();
        let outline_paths: Vec<String> = (0..20).map(|i| format!("src/mod_{i:02}.rs")).collect();

        let run_arm = |use_shared_cache: bool| -> (f64, usize, usize) {
            let engine = ContextEngine::open_in_memory().unwrap();
            let t0 = Instant::now();
            let mut errors = 0usize;
            for agent_idx in 0..8 {
                let sid = format!("bench-agent-{agent_idx}");
                let fresh = if use_shared_cache { None } else { Some(true) };

                let out_res = execute_outline(
                    Some(&engine),
                    &OutlineRequest {
                        cwd: Some(cwd_str.clone()),
                        paths: outline_paths.clone(),
                        max_bytes: Some(8_800),
                        fresh,
                        session_id: Some(sid.clone()),
                        agent: Some("bench".to_string()),
                        provider: Some("antigravity".to_string()),
                        model: Some("bench".to_string()),
                        skip_read_cache_dedup: false,
                    },
                );
                if out_res.files_processed != 20 || out_res.text.contains("Unchanged") {
                    errors += 1;
                }
                black_box(&out_res.text);

                let search_res = execute_batch_search(
                    Some(&engine),
                    &BatchSearchRequest {
                        cwd: Some(cwd_str.clone()),
                        queries: vec![
                            make_query("text", "unique_bench_token_12"),
                            make_query("glob", "src/*.rs"),
                            make_query("git", "status --short"),
                        ],
                        max_bytes: Some(8_800),
                        fresh,
                        session_id: Some(sid.clone()),
                        agent: Some("bench".to_string()),
                        provider: Some("antigravity".to_string()),
                        model: Some("bench".to_string()),
                    },
                );
                if search_res.query_count != 3 || !search_res.text.contains("unique_bench_token_12") {
                    errors += 1;
                }
                black_box(&search_res.text);

                let chk_res = execute_run_checks(
                    Some(&engine),
                    &RunChecksRequest {
                        cwd: Some(cwd_str.clone()),
                        commands: vec![
                            CheckCommandItem {
                                name: Some("head".to_string()),
                                command: "git rev-parse --short HEAD".to_string(),
                                cwd: None,
                                timeout_sec: Some(10),
                                ..Default::default()
                            },
                            CheckCommandItem {
                                name: Some("status".to_string()),
                                command: "git status --short".to_string(),
                                cwd: None,
                                timeout_sec: Some(10),
                                ..Default::default()
                            },
                        ],
                        concurrency: Some(2),
                        timeout_sec: Some(10),
                        output_mode: Some("compact".to_string()),
                        max_bytes: Some(8_800),
                        fresh,
                        session_id: Some(sid),
                        agent: Some("bench".to_string()),
                        provider: Some("antigravity".to_string()),
                        model: Some("bench".to_string()),
                        ..Default::default()
                    },
                );
                if chk_res.failed != 0 || chk_res.passed != 2 {
                    errors += 1;
                }
                black_box(&chk_res.text);
            }
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let mut saved_tokens = 0usize;
            for agent_idx in 1..8 {
                let sid = format!("bench-agent-{agent_idx}");
                saved_tokens += engine
                    .ledger()
                    .snapshot(Some(&sid))
                    .map(|s| s.session.tokens_saved)
                    .unwrap_or(0);
            }
            (elapsed_ms, saved_tokens, errors)
        };

        // Untimed warmup pair (outside reported trials)
        let _ = black_box(run_arm(false));
        let _ = black_box(run_arm(true));

        let mut a_ms = Vec::new();
        let mut b_ms = Vec::new();
        let mut b_tokens = Vec::new();
        let mut total_errors = 0usize;

        // 6 alternating A/B trials (even: A then B; odd: B then A)
        for trial in 0..6 {
            if trial % 2 == 0 {
                let (ms_a, _, err_a) = run_arm(false);
                let (ms_b, tok_b, err_b) = run_arm(true);
                a_ms.push(ms_a);
                b_ms.push(ms_b);
                b_tokens.push(tok_b as f64);
                total_errors += err_a + err_b;
            } else {
                let (ms_b, tok_b, err_b) = run_arm(true);
                let (ms_a, _, err_a) = run_arm(false);
                a_ms.push(ms_a);
                b_ms.push(ms_b);
                b_tokens.push(tok_b as f64);
                total_errors += err_a + err_b;
            }
        }

        let (a_med, a_min, a_max) = median_f64(a_ms);
        let (b_med, b_min, b_max) = median_f64(b_ms);
        let (tok_med, tok_min, tok_max) = median_f64(b_tokens);
        println!(
            "BENCH_CTX_8_AGENTS: trials=6 A_median_ms={a_med:.2} A_range_ms={a_min:.2}..{a_max:.2} B_median_ms={b_med:.2} B_range_ms={b_min:.2}..{b_max:.2} speedup={:.2}x B_tokens_saved_agents_1_to_7_median={tok_med:.0} range={tok_min:.0}..{tok_max:.0} errors={total_errors}",
            a_med / b_med.max(0.001)
        );
        assert_eq!(total_errors, 0);
        assert!(b_med < a_med, "shared tool_cache B ({b_med:.2}ms) should beat cold A ({a_med:.2}ms)");
        assert!(tok_med > 0.0);
    }

    #[test]
    fn in_process_cache_search_hits_workspace_cache_handles_encodings_streaming_and_mutations() {
        let tmp = TempDir::new().unwrap();
        let root = tmp.path();
        fs::create_dir_all(root.join("src")).unwrap();

        let rs_file = root.join("src/engine.rs");
        fs::write(
            &rs_file,
            "header\npub fn alpha_Signal_One() -> usize {\n  let x = 1;\n  x\n}\nfooter\n",
        )
        .unwrap();

        // UTF-16 LE BOM file (contains NUL bytes in UTF-16 encoding, must NOT be skipped as binary)
        let utf16_file = root.join("src/legacy_utf16.txt");
        let mut utf16_bytes = vec![0xFF, 0xFE];
        for unit in "line_one\nalpha_signal_utf16 found here\n".encode_utf16() {
            utf16_bytes.extend_from_slice(&unit.to_le_bytes());
        }
        fs::write(&utf16_file, &utf16_bytes).unwrap();

        // >512 KB file -> StreamFromDisk path (with context lines)
        let large_file = root.join("src/large.log");
        let mut large_body = String::with_capacity(620 * 1024);
        for i in 0..9_000 {
            if i == 4_500 {
                large_body.push_str("ctx_before_stream\nalpha_signal_stream_hit\nctx_after_stream\n");
            } else {
                large_body.push_str("ordinary padding log entry number 0123456789abcdef0123456789\n");
            }
        }
        fs::write(&large_file, &large_body).unwrap();

        // Binary file -> SkipBinary sentinel
        fs::write(root.join("src/blob.bin"), b"BIN\x00\x01alpha_signal_hidden").unwrap();

        let cache = WorkspaceCache::with_capacity(true, workspace_cache::MAX_CACHE_CONTENT_BYTES);

        // 1. Cold pass populates tree + content caches (2 small text files + 1 binary sentinel; large streams from disk)
        let mut q_lit = make_query("text", "alpha_signal_");
        q_lit.case_sensitive = Some(false);
        q_lit.context_lines = Some(1);
        let cold_out = search_text_or_regex_with_cache(&cache, root, &q_lit, false);
        assert!(cold_out.contains("src/engine.rs:2:pub fn alpha_Signal_One()"));
        assert!(cold_out.contains("src/engine.rs-1-header"));
        assert!(cold_out.contains("src/legacy_utf16.txt:2:alpha_signal_utf16 found here"));
        assert!(cold_out.contains("src/large.log-4501-ctx_before_stream"));
        assert!(cold_out.contains("src/large.log:4502:alpha_signal_stream_hit"));
        assert!(cold_out.contains("src/large.log-4503-ctx_after_stream"));
        assert!(!cold_out.contains("blob.bin"));

        let st_after_cold = cache.stats();
        assert!(st_after_cold.content_misses >= 3);

        // 2. Warm regex + multiline + glob pass hits both tree cache and content cache
        let mut q_multi = make_query("regex", r"alpha_Signal_One\(\)[^{]*\{\s+let x = 1;");
        q_multi.multiline = Some(true);
        q_multi.glob = Some("*.rs".to_string());
        let warm_multi = search_text_or_regex_with_cache(&cache, root, &q_multi, true);
        assert!(warm_multi.contains("src/engine.rs:2:"));

        let mut q_files = make_query("text", "alpha_signal_");
        q_files.case_sensitive = Some(false);
        q_files.output_mode = Some("files_with_matches".to_string());
        let warm_files = search_text_or_regex_with_cache(&cache, root, &q_files, false);
        assert!(warm_files.contains("src/engine.rs"));
        assert!(warm_files.contains("src/legacy_utf16.txt"));
        assert!(warm_files.contains("src/large.log"));

        let st_after_warm = cache.stats();
        #[cfg(windows)]
        assert!(
            st_after_warm.tree_hits > st_after_cold.tree_hits,
            "expected warm searches to hit cached tree: before={} after={}",
            st_after_cold.tree_hits,
            st_after_warm.tree_hits
        );
        assert!(
            st_after_warm.content_hits > st_after_cold.content_hits,
            "expected warm searches to hit cached file contents: before={} after={}",
            st_after_cold.content_hits,
            st_after_warm.content_hits
        );

        // 3. Mutate file and verify search immediately reflects updated contents
        fs::write(
            &rs_file,
            "header\npub fn alpha_Signal_Two() -> usize {\n  2\n}\n",
        )
        .unwrap();
        cache.invalidate_file_mutation(&rs_file, false);
        let after_edit = search_text_or_regex_with_cache(&cache, root, &q_lit, false);
        assert!(after_edit.contains("alpha_Signal_Two"));
        assert!(!after_edit.contains("alpha_Signal_One"));

        // 4. Single-file target works via read_for_search too
        let single_out = search_text_or_regex_with_cache(&cache, &utf16_file, &q_lit, false);
        assert!(single_out.contains("alpha_signal_utf16"));

        cache.unwatch_root(root);
    }
}
