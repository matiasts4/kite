use std::collections::HashMap;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant, UNIX_EPOCH};

use parking_lot::RwLock;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::ccr_store::CcrStore;
use crate::crusher::SmartCrusher;
use crate::error::{CtxError, Result};
use crate::ledger::{LedgerEventInput, SavingsLedger};
use crate::lossless::compact_lossless;
use crate::pipeline::{detect_content_kind, ContentKind};
use crate::store::{now_unix_secs, ContextStore};
use crate::tokens::{estimate_tokens, sha256_hex};

pub const DEFAULT_SHARED_TTL_SECS: i64 = 3600;
const DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS: u64 = 2_000;
const GIT_FINGERPRINT_MEMO_TTL: Duration = Duration::from_secs(30);
const MAX_GIT_FINGERPRINT_MEMO_ENTRIES: usize = 64;
const SMALL_REPO_SNAPSHOT_MAX_FILES: usize = 32;
const SMALL_REPO_SNAPSHOT_MAX_DIRS: usize = 16;
const SMALL_REPO_SNAPSHOT_MAX_BYTES: u64 = 128 * 1024;
const MAX_GIT_STATUS_BYTES: usize = 8 * 1024 * 1024;
const MAX_DIRTY_FILE_CONTENT_HASH_BYTES: u64 = 64 * 1024;
const MAX_TOTAL_DIRTY_CONTENT_HASH_BYTES: u64 = 2 * 1024 * 1024;

/// Hierarchical scope controlling cross-session and inter-agent visibility.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContextScope {
    User,
    Project,
    Session,
    Agent,
    Turn,
}

impl ContextScope {
    pub fn parse(raw: &str) -> Result<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "user" => Ok(Self::User),
            "project" => Ok(Self::Project),
            "session" => Ok(Self::Session),
            "agent" => Ok(Self::Agent),
            "turn" => Ok(Self::Turn),
            other => Err(CtxError::InvalidInput(format!(
                "invalid context scope '{other}' (expected user|project|session|agent|turn)"
            ))),
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Project => "project",
            Self::Session => "session",
            Self::Agent => "agent",
            Self::Turn => "turn",
        }
    }
}

/// Metadata + compressed content stored for inter-agent handoffs.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SharedEntry {
    pub scope: ContextScope,
    pub scope_id: String,
    pub key: String,
    pub source_agent: String,
    pub source_provider: String,
    pub compressed_text: String,
    pub ccr_hash: String,
    pub original_tokens: usize,
    pub compressed_tokens: usize,
    pub transforms: Vec<String>,
    pub tree_hash: Option<String>,
    pub created_at: i64,
    pub expires_at: i64,
}

impl SharedEntry {
    pub fn savings_percent(&self) -> f64 {
        if self.original_tokens == 0 {
            return 0.0;
        }
        let saved = self.original_tokens.saturating_sub(self.compressed_tokens);
        (saved as f64 / self.original_tokens as f64) * 100.0
    }
}

/// Cached cross-session tool/command output invalidated by git tree or file hash.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ToolCacheEntry {
    pub cache_key: String,
    pub workspace_root: String,
    pub tree_hash: String,
    pub tool_name: String,
    pub compressed_output: String,
    pub ccr_hash: Option<String>,
    pub raw_tokens: usize,
    pub compressed_tokens: usize,
}

/// Shared inter-agent compressed handoff store and cross-session tool-result cache.
#[derive(Clone)]
pub struct SharedContextStore {
    store: ContextStore,
    ccr: CcrStore,
    ttl_secs: i64,
}

impl SharedContextStore {
    pub fn new(store: ContextStore) -> Self {
        let ccr = CcrStore::new(store.clone());
        Self {
            store,
            ccr,
            ttl_secs: DEFAULT_SHARED_TTL_SECS,
        }
    }

    pub fn with_ttl(mut self, ttl_secs: i64) -> Self {
        self.ttl_secs = ttl_secs.max(1);
        self
    }

    /// Compress `content`, store original in CCR, and save entry under `(scope, scope_id, key)`.
    #[allow(clippy::too_many_arguments)]
    pub fn put(
        &self,
        scope: ContextScope,
        scope_id: &str,
        key: &str,
        content: &str,
        source_agent: &str,
        source_provider: &str,
        tree_hash: Option<&str>,
    ) -> Result<SharedEntry> {
        let kind = detect_content_kind(content);
        let (compressed_text, transform_name, ccr_hash) = match kind {
            ContentKind::Json => {
                let res = SmartCrusher::default().crush(content, Some(&self.ccr))?;
                let hash = match res.ccr_hash {
                    Some(h) => h,
                    None => self
                        .ccr
                        .put(content, &res.output, res.stage, "shared_ctx")?,
                };
                (res.output, res.stage.to_string(), hash)
            }
            _ => {
                let folded = compact_lossless(content, kind);
                let hash = self
                    .ccr
                    .put(content, &folded, "lossless", "shared_ctx")?;
                (folded, format!("lossless:{kind:?}"), hash)
            }
        };

        let original_tokens = estimate_tokens(content);
        let compressed_tokens = estimate_tokens(&compressed_text);
        let transforms = vec![transform_name];
        let transforms_json = serde_json::to_string(&transforms)?;
        let now = now_unix_secs();
        let expires_at = now + self.ttl_secs;

        self.store.with_conn(|conn| {
            conn.execute(
                "DELETE FROM shared_entries WHERE expires_at <= ?1",
                params![now],
            )?;
            conn.execute(
                "INSERT INTO shared_entries (
                    scope, scope_id, key_name, source_agent, source_provider,
                    compressed_text, ccr_hash, original_tokens, compressed_tokens,
                    transforms_json, tree_hash, created_at, expires_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                ON CONFLICT(scope, scope_id, key_name) DO UPDATE SET
                    source_agent = excluded.source_agent,
                    source_provider = excluded.source_provider,
                    compressed_text = excluded.compressed_text,
                    ccr_hash = excluded.ccr_hash,
                    original_tokens = excluded.original_tokens,
                    compressed_tokens = excluded.compressed_tokens,
                    transforms_json = excluded.transforms_json,
                    tree_hash = excluded.tree_hash,
                    created_at = excluded.created_at,
                    expires_at = excluded.expires_at",
                params![
                    scope.as_str(),
                    scope_id,
                    key,
                    source_agent,
                    source_provider,
                    compressed_text,
                    ccr_hash,
                    original_tokens as i64,
                    compressed_tokens as i64,
                    transforms_json,
                    tree_hash,
                    now,
                    expires_at
                ],
            )?;
            Ok(())
        })?;

        Ok(SharedEntry {
            scope,
            scope_id: scope_id.to_string(),
            key: key.to_string(),
            source_agent: source_agent.to_string(),
            source_provider: source_provider.to_string(),
            compressed_text,
            ccr_hash,
            original_tokens,
            compressed_tokens,
            transforms,
            tree_hash: tree_hash.map(str::to_string),
            created_at: now,
            expires_at,
        })
    }

    pub fn get_entry(
        &self,
        scope: ContextScope,
        scope_id: &str,
        key: &str,
    ) -> Result<Option<SharedEntry>> {
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT source_agent, source_provider, compressed_text, ccr_hash,
                            original_tokens, compressed_tokens, transforms_json, tree_hash,
                            created_at, expires_at
                     FROM shared_entries
                     WHERE scope = ?1 AND scope_id = ?2 AND key_name = ?3 AND expires_at > ?4",
                    params![scope.as_str(), scope_id, key, now],
                    |r| {
                        let transforms_raw: String = r.get(6)?;
                        let transforms =
                            serde_json::from_str::<Vec<String>>(&transforms_raw).unwrap_or_default();
                        Ok(SharedEntry {
                            scope,
                            scope_id: scope_id.to_string(),
                            key: key.to_string(),
                            source_agent: r.get(0)?,
                            source_provider: r.get(1)?,
                            compressed_text: r.get(2)?,
                            ccr_hash: r.get(3)?,
                            original_tokens: r.get::<_, i64>(4)? as usize,
                            compressed_tokens: r.get::<_, i64>(5)? as usize,
                            transforms,
                            tree_hash: r.get(7)?,
                            created_at: r.get(8)?,
                            expires_at: r.get(9)?,
                        })
                    },
                )
                .optional()?;
            Ok(row)
        })
    }

    /// Retrieve compressed handoff by default, or verbatim original when `full == true`.
    pub fn get(
        &self,
        scope: ContextScope,
        scope_id: &str,
        key: &str,
        full: bool,
    ) -> Result<Option<String>> {
        let Some(entry) = self.get_entry(scope, scope_id, key)? else {
            return Ok(None);
        };
        if !full {
            return Ok(Some(entry.compressed_text));
        }
        match self.ccr.retrieve(&entry.ccr_hash) {
            Ok(orig) => Ok(Some(orig.original_text)),
            Err(_) => Ok(Some(entry.compressed_text)),
        }
    }

    pub fn list_keys(&self, scope: ContextScope, scope_id: &str) -> Result<Vec<String>> {
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let mut stmt = conn.prepare(
                "SELECT key_name FROM shared_entries
                 WHERE scope = ?1 AND scope_id = ?2 AND expires_at > ?3
                 ORDER BY created_at DESC",
            )?;
            let mut rows = stmt.query(params![scope.as_str(), scope_id, now])?;
            let mut keys = Vec::new();
            while let Some(r) = rows.next()? {
                keys.push(r.get(0)?);
            }
            Ok(keys)
        })
    }

    /// Store a cross-session tool/command result tied to the current workspace tree hash.
    pub fn put_tool_cache(
        &self,
        workspace_root: &str,
        tree_hash: &str,
        tool_name: &str,
        canonical_args: &str,
        raw_output: &str,
    ) -> Result<ToolCacheEntry> {
        let args_hash = sha256_hex(canonical_args);
        let cache_key = sha256_hex(&format!(
            "{workspace_root}|{tree_hash}|{tool_name}|{args_hash}"
        ));
        let kind = detect_content_kind(raw_output);
        let (compressed_output, ccr_hash) = match kind {
            ContentKind::Json => {
                let res = SmartCrusher::default().crush(raw_output, Some(&self.ccr))?;
                (res.output, res.ccr_hash)
            }
            _ => (compact_lossless(raw_output, kind), None),
        };
        let raw_tokens = estimate_tokens(raw_output);
        let compressed_tokens = estimate_tokens(&compressed_output);
        let now = now_unix_secs();
        let expires_at = now + self.ttl_secs;

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tool_cache (
                    cache_key, workspace_root, tree_hash, tool_name, args_hash,
                    compressed_output, ccr_hash, raw_tokens, compressed_tokens, created_at, expires_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(cache_key) DO UPDATE SET
                    compressed_output = excluded.compressed_output,
                    ccr_hash = excluded.ccr_hash,
                    raw_tokens = excluded.raw_tokens,
                    compressed_tokens = excluded.compressed_tokens,
                    created_at = excluded.created_at,
                    expires_at = excluded.expires_at",
                params![
                    cache_key,
                    workspace_root,
                    tree_hash,
                    tool_name,
                    args_hash,
                    compressed_output,
                    ccr_hash,
                    raw_tokens as i64,
                    compressed_tokens as i64,
                    now,
                    expires_at
                ],
            )?;
            Ok(())
        })?;

        Ok(ToolCacheEntry {
            cache_key,
            workspace_root: workspace_root.to_string(),
            tree_hash: tree_hash.to_string(),
            tool_name: tool_name.to_string(),
            compressed_output,
            ccr_hash,
            raw_tokens,
            compressed_tokens,
        })
    }

    /// Look up a cached cross-session tool result; automatically misses when `tree_hash` changes.
    pub fn get_tool_cache(
        &self,
        workspace_root: &str,
        current_tree_hash: &str,
        tool_name: &str,
        canonical_args: &str,
    ) -> Result<Option<ToolCacheEntry>> {
        let args_hash = sha256_hex(canonical_args);
        let cache_key = sha256_hex(&format!(
            "{workspace_root}|{current_tree_hash}|{tool_name}|{args_hash}"
        ));
        let now = now_unix_secs();
        self.store.with_conn(|conn| {
            let row = conn
                .query_row(
                    "SELECT cache_key, workspace_root, tree_hash, tool_name,
                            compressed_output, ccr_hash, raw_tokens, compressed_tokens
                     FROM tool_cache
                     WHERE cache_key = ?1 AND expires_at > ?2",
                    params![cache_key, now],
                    |r| {
                        Ok(ToolCacheEntry {
                            cache_key: r.get(0)?,
                            workspace_root: r.get(1)?,
                            tree_hash: r.get(2)?,
                            tool_name: r.get(3)?,
                            compressed_output: r.get(4)?,
                            ccr_hash: r.get(5)?,
                            raw_tokens: r.get::<_, i64>(6)? as usize,
                            compressed_tokens: r.get::<_, i64>(7)? as usize,
                        })
                    },
                )
                .optional()?;
            Ok(row)
        })
    }

    /// Persist a pre-filtered command output in `tool_cache` with exact raw vs compressed token counts.
    #[allow(clippy::too_many_arguments)]
    pub fn put_tool_cache_prebuilt(
        &self,
        workspace_root: &str,
        tree_hash: &str,
        tool_name: &str,
        canonical_args: &str,
        compressed_output: &str,
        raw_tokens: usize,
    ) -> Result<ToolCacheEntry> {
        self.put_tool_cache_prebuilt_with_ccr(
            workspace_root,
            tree_hash,
            tool_name,
            canonical_args,
            compressed_output,
            raw_tokens,
            None,
        )
    }

    /// Persist a pre-filtered tool/command output in `tool_cache` with optional CCR hash and exact token counts.
    #[allow(clippy::too_many_arguments)]
    pub fn put_tool_cache_prebuilt_with_ccr(
        &self,
        workspace_root: &str,
        tree_hash: &str,
        tool_name: &str,
        canonical_args: &str,
        compressed_output: &str,
        raw_tokens: usize,
        ccr_hash: Option<&str>,
    ) -> Result<ToolCacheEntry> {
        let args_hash = sha256_hex(canonical_args);
        let cache_key = sha256_hex(&format!(
            "{workspace_root}|{tree_hash}|{tool_name}|{args_hash}"
        ));
        let compressed_tokens = estimate_tokens(compressed_output);
        let now = now_unix_secs();
        let expires_at = now + self.ttl_secs;

        self.store.with_conn(|conn| {
            conn.execute(
                "INSERT INTO tool_cache (
                    cache_key, workspace_root, tree_hash, tool_name, args_hash,
                    compressed_output, ccr_hash, raw_tokens, compressed_tokens, created_at, expires_at
                ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)
                ON CONFLICT(cache_key) DO UPDATE SET
                    compressed_output = excluded.compressed_output,
                    ccr_hash = excluded.ccr_hash,
                    raw_tokens = excluded.raw_tokens,
                    compressed_tokens = excluded.compressed_tokens,
                    created_at = excluded.created_at,
                    expires_at = excluded.expires_at",
                params![
                    cache_key,
                    workspace_root,
                    tree_hash,
                    tool_name,
                    args_hash,
                    compressed_output,
                    ccr_hash,
                    raw_tokens as i64,
                    compressed_tokens as i64,
                    now,
                    expires_at
                ],
            )?;
            Ok(())
        })?;

        Ok(ToolCacheEntry {
            cache_key,
            workspace_root: workspace_root.to_string(),
            tree_hash: tree_hash.to_string(),
            tool_name: tool_name.to_string(),
            compressed_output: compressed_output.to_string(),
            ccr_hash: ccr_hash.map(str::to_string),
            raw_tokens,
            compressed_tokens,
        })
    }

    /// Record a cross-agent `tool_cache` hit into [`SavingsLedger`], optionally overriding
    /// delivered token counts when the caller further budgets the output.
    #[allow(clippy::too_many_arguments)]
    pub fn record_tool_cache_hit(
        &self,
        ledger: &SavingsLedger,
        entry: &ToolCacheEntry,
        session_id: &str,
        agent: &str,
        provider: &str,
        model: &str,
        category: &str,
        command_or_tool: &str,
        delivered_tokens_override: Option<usize>,
        overhead_ms: u64,
    ) -> Result<()> {
        ledger.record(&LedgerEventInput {
            session_id: session_id.to_string(),
            agent: agent.to_string(),
            provider: provider.to_string(),
            model: model.to_string(),
            category: category.to_string(),
            command_or_tool: command_or_tool.to_string(),
            raw_tokens: entry.raw_tokens,
            compressed_tokens: delivered_tokens_override.unwrap_or(entry.compressed_tokens),
            cache_hit: true,
            overhead_ms,
        })
    }
}

/// Normalize a path into a canonical slash-separated string without Windows `\\?\` prefix.
pub fn canonical_workspace_root(path: &Path) -> String {
    let abs = if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .unwrap_or_else(|_| PathBuf::from("."))
            .join(path)
    };
    let lex = normalize_lexical_path(&abs);
    let resolved = std::fs::canonicalize(&lex).unwrap_or_else(|_| {
        let mut cur = lex.as_path();
        let mut tail: Vec<std::ffi::OsString> = Vec::new();
        while !cur.exists() {
            let Some(name) = cur.file_name() else {
                break;
            };
            tail.push(name.to_os_string());
            let Some(parent) = cur.parent() else {
                break;
            };
            cur = parent;
        }
        let mut base = std::fs::canonicalize(cur).unwrap_or_else(|_| cur.to_path_buf());
        for seg in tail.into_iter().rev() {
            base.push(seg);
        }
        base
    });
    let s = resolved.to_string_lossy().replace('\\', "/");
    let trimmed = s.strip_prefix("//?/").unwrap_or(&s);
    if trimmed.len() > 1 && !trimmed.ends_with(":/") {
        trimmed.trim_end_matches('/').to_string()
    } else {
        trimmed.to_string()
    }
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp);
                }
            }
            other => out.push(other),
        }
    }
    out
}

pub(crate) fn is_path_within_workspace(target: &Path, canonical_root: &str) -> bool {
    let norm_target = canonical_workspace_root(target);
    let root = if canonical_root.len() > 1 && !canonical_root.ends_with(":/") {
        canonical_root.trim_end_matches('/')
    } else {
        canonical_root
    };
    if cfg!(windows) {
        let t_low = norm_target.to_ascii_lowercase();
        let r_low = root.to_ascii_lowercase();
        t_low == r_low || t_low.starts_with(&format!("{}/", r_low.trim_end_matches('/')))
    } else {
        norm_target == root
            || norm_target.starts_with(&format!("{}/", root.trim_end_matches('/')))
    }
}

/// Serialize a JSON value deterministically with lexicographically sorted object keys.
pub fn canonical_json_string(value: &serde_json::Value) -> String {
    let mut out = String::new();
    write_canonical_json(value, &mut out);
    out
}

fn write_canonical_json(value: &serde_json::Value, out: &mut String) {
    match value {
        serde_json::Value::Object(map) => {
            out.push('{');
            let mut entries: Vec<(&String, &serde_json::Value)> = map.iter().collect();
            entries.sort_by(|a, b| a.0.cmp(b.0));
            for (idx, (k, v)) in entries.into_iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                if let Ok(encoded_key) = serde_json::to_string(k) {
                    out.push_str(&encoded_key);
                }
                out.push(':');
                write_canonical_json(v, out);
            }
            out.push('}');
        }
        serde_json::Value::Array(arr) => {
            out.push('[');
            for (idx, item) in arr.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                write_canonical_json(item, out);
            }
            out.push(']');
        }
        other => {
            if let Ok(encoded) = serde_json::to_string(other) {
                out.push_str(&encoded);
            }
        }
    }
}

/// Compute a deterministic SHA-256 hex digest over canonicalized JSON tool arguments.
pub fn canonical_args_sha256(args: &serde_json::Value) -> String {
    sha256_hex(&canonical_json_string(args))
}

/// Resolve the canonical main repository root for `cwd` using `git rev-parse --git-common-dir`.
///
/// For both the main repository and any linked worktree (e.g. `.kite/worktrees/*`),
/// `--git-common-dir` points to the shared `.git` directory whose parent is the
/// canonical workspace root. Falls back to `cwd` (or its parent if `cwd` is a file)
/// outside git repositories.
pub fn canonical_git_workspace_root(cwd: &Path) -> PathBuf {
    let work_dir = if cwd.is_file() {
        cwd.parent().unwrap_or(cwd)
    } else {
        cwd
    };
    if let Some(common_bytes) = run_git_bounded(
        work_dir,
        &["rev-parse", "--git-common-dir"],
        DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
    ) {
        let raw = String::from_utf8_lossy(&common_bytes).trim().to_string();
        if !raw.is_empty() {
            let raw_path = PathBuf::from(&raw);
            let abs_common = if raw_path.is_absolute() {
                raw_path
            } else {
                work_dir.join(raw_path)
            };
            let norm_common = PathBuf::from(canonical_workspace_root(&abs_common));
            let is_dot_git = norm_common
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.eq_ignore_ascii_case(".git"))
                .unwrap_or(false);
            if is_dot_git {
                return norm_common.parent().unwrap_or(&norm_common).to_path_buf();
            }
            return norm_common;
        }
    }
    PathBuf::from(canonical_workspace_root(work_dir))
}

fn strip_toplevel_prefix(norm_cwd: &str, norm_top: &str) -> Option<String> {
    let top_trimmed = if norm_top.len() > 1 && !norm_top.ends_with(":/") {
        norm_top.trim_end_matches('/')
    } else {
        norm_top
    };
    let cwd_trimmed = if norm_cwd.len() > 1 && !norm_cwd.ends_with(":/") {
        norm_cwd.trim_end_matches('/')
    } else {
        norm_cwd
    };

    let (same, starts_with_prefix) = if cfg!(windows) {
        let c_low = cwd_trimmed.to_ascii_lowercase();
        let t_low = top_trimmed.to_ascii_lowercase();
        let prefix = format!("{}/", t_low.trim_end_matches('/'));
        (c_low == t_low, c_low.starts_with(&prefix))
    } else {
        let prefix = format!("{}/", top_trimmed.trim_end_matches('/'));
        (cwd_trimmed == top_trimmed, cwd_trimmed.starts_with(&prefix))
    };

    if same {
        Some(".".to_string())
    } else if starts_with_prefix {
        let prefix_len = top_trimmed.trim_end_matches('/').len() + 1;
        Some(cwd_trimmed[prefix_len..].to_string())
    } else {
        None
    }
}

/// Normalize `cwd` relative to its git worktree/repository toplevel so equivalent
/// subdirectories across main and linked worktrees produce identical cache keys
/// (e.g. `"."` for repo root, `"src-tauri"` for `<wt>/src-tauri`).
pub fn normalize_cwd_relative_to_worktree(cwd: &Path) -> String {
    let work_dir = if cwd.is_file() {
        cwd.parent().unwrap_or(cwd)
    } else {
        cwd
    };
    let norm_cwd = canonical_workspace_root(work_dir);
    let Some(toplevel_bytes) = run_git_bounded(
        work_dir,
        &["rev-parse", "--show-toplevel"],
        DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
    ) else {
        return norm_cwd;
    };
    let toplevel_raw = String::from_utf8_lossy(&toplevel_bytes).trim().to_string();
    if toplevel_raw.is_empty() {
        return norm_cwd;
    }
    let norm_top = canonical_workspace_root(Path::new(&toplevel_raw));
    strip_toplevel_prefix(&norm_cwd, &norm_top).unwrap_or(norm_cwd)
}

#[derive(Clone, PartialEq, Eq)]
struct FileMetaSig {
    exists: bool,
    len: u64,
    mtime_nanos: u128,
}

impl FileMetaSig {
    fn read(path: &Path) -> Self {
        match std::fs::metadata(path) {
            Ok(meta) => Self {
                exists: true,
                len: meta.len(),
                mtime_nanos: meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0),
            },
            Err(_) => Self {
                exists: false,
                len: 0,
                mtime_nanos: 0,
            },
        }
    }
}

#[derive(Clone)]
struct GitMetaSignature {
    head_path: PathBuf,
    head_sig: FileMetaSig,
    head_bytes: Option<Vec<u8>>,
    index_path: PathBuf,
    index_sig: FileMetaSig,
    resolved_ref_path: Option<PathBuf>,
    resolved_ref_sig: Option<FileMetaSig>,
    resolved_ref_bytes: Option<Vec<u8>>,
    packed_refs_path: PathBuf,
    packed_refs_sig: FileMetaSig,
}

impl GitMetaSignature {
    fn capture(toplevel_path: &Path) -> Option<Self> {
        let dot_git = toplevel_path.join(".git");
        let (git_dir, common_dir) = if dot_git.is_dir() {
            (dot_git.clone(), dot_git)
        } else if dot_git.is_file() {
            let raw = std::fs::read_to_string(&dot_git).ok()?;
            let gitdir_raw = raw
                .lines()
                .find_map(|l| l.trim().strip_prefix("gitdir:"))?
                .trim();
            let raw_path = PathBuf::from(gitdir_raw);
            let git_dir = if raw_path.is_absolute() {
                raw_path
            } else {
                toplevel_path.join(raw_path)
            };
            let common_dir = std::fs::read_to_string(git_dir.join("commondir"))
                .ok()
                .map(|c| {
                    let trimmed = c.trim();
                    let p = PathBuf::from(trimmed);
                    if p.is_absolute() {
                        p
                    } else {
                        git_dir.join(p)
                    }
                })
                .unwrap_or_else(|| git_dir.clone());
            (git_dir, common_dir)
        } else {
            return None;
        };

        let head_path = git_dir.join("HEAD");
        let head_sig = FileMetaSig::read(&head_path);
        let head_bytes = read_small_bytes(&head_path, 512);
        let index_path = git_dir.join("index");
        let index_sig = FileMetaSig::read(&index_path);
        let packed_refs_path = common_dir.join("packed-refs");
        let packed_refs_sig = FileMetaSig::read(&packed_refs_path);

        let resolved_ref_path = head_bytes
            .as_deref()
            .and_then(|b| std::str::from_utf8(b).ok())
            .and_then(|s| s.trim().strip_prefix("ref:"))
            .map(str::trim)
            .filter(|r| !r.is_empty())
            .map(|rel| {
                let local = git_dir.join(rel);
                if local.exists() || common_dir == git_dir {
                    local
                } else {
                    common_dir.join(rel)
                }
            });
        let resolved_ref_sig = resolved_ref_path.as_deref().map(FileMetaSig::read);
        let resolved_ref_bytes = resolved_ref_path
            .as_deref()
            .and_then(|p| read_small_bytes(p, 512));

        Some(Self {
            head_path,
            head_sig,
            head_bytes,
            index_path,
            index_sig,
            resolved_ref_path,
            resolved_ref_sig,
            resolved_ref_bytes,
            packed_refs_path,
            packed_refs_sig,
        })
    }

    fn matches_current(&self) -> bool {
        if FileMetaSig::read(&self.head_path) != self.head_sig {
            return false;
        }
        if read_small_bytes(&self.head_path, 512) != self.head_bytes {
            return false;
        }
        if FileMetaSig::read(&self.index_path) != self.index_sig {
            return false;
        }
        if FileMetaSig::read(&self.packed_refs_path) != self.packed_refs_sig {
            return false;
        }
        if let Some(ref ref_path) = self.resolved_ref_path {
            if Some(FileMetaSig::read(ref_path)) != self.resolved_ref_sig {
                return false;
            }
            if read_small_bytes(ref_path, 512) != self.resolved_ref_bytes {
                return false;
            }
        }
        true
    }
}

fn read_small_bytes(path: &Path, max_len: u64) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    if meta.len() > max_len {
        return None;
    }
    std::fs::read(path).ok()
}

#[derive(Clone)]
struct SmallRepoFileSig {
    path: PathBuf,
    len: u64,
    mtime_nanos: u128,
    sha256: [u8; 32],
}

#[derive(Clone)]
struct SmallRepoSnapshot {
    files: Vec<SmallRepoFileSig>,
    dirs: Vec<(PathBuf, u128, usize)>,
}

impl SmallRepoSnapshot {
    fn capture(toplevel_path: &Path) -> Option<Self> {
        let mut files = Vec::new();
        let mut dirs = Vec::new();
        let mut total_bytes = 0u64;
        let mut stack = vec![toplevel_path.to_path_buf()];

        while let Some(dir) = stack.pop() {
            if dirs.len() >= SMALL_REPO_SNAPSHOT_MAX_DIRS {
                return None;
            }
            let dir_mtime = FileMetaSig::read(&dir).mtime_nanos;
            let rd = std::fs::read_dir(&dir).ok()?;
            let mut child_count = 0usize;
            for entry in rd.flatten() {
                let name = entry.file_name();
                if name.to_str().is_some_and(|s| s == ".git") {
                    continue;
                }
                child_count += 1;
                let ft = entry.file_type().ok()?;
                let path = entry.path();
                if ft.is_dir() {
                    stack.push(path);
                } else if ft.is_file() {
                    if files.len() >= SMALL_REPO_SNAPSHOT_MAX_FILES {
                        return None;
                    }
                    let meta = entry.metadata().ok()?;
                    let len = meta.len();
                    if len > MAX_DIRTY_FILE_CONTENT_HASH_BYTES {
                        return None;
                    }
                    total_bytes = total_bytes.saturating_add(len);
                    if total_bytes > SMALL_REPO_SNAPSHOT_MAX_BYTES {
                        return None;
                    }
                    let mtime_nanos = meta
                        .modified()
                        .ok()
                        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                        .map(|d| d.as_nanos())
                        .unwrap_or(0);
                    let bytes = std::fs::read(&path).ok()?;
                    let digest: [u8; 32] = Sha256::digest(&bytes).into();
                    files.push(SmallRepoFileSig {
                        path,
                        len,
                        mtime_nanos,
                        sha256: digest,
                    });
                } else {
                    return None;
                }
            }
            dirs.push((dir, dir_mtime, child_count));
        }

        Some(Self { files, dirs })
    }

    fn matches_current(&self) -> bool {
        for (dir, expected_mtime, expected_count) in &self.dirs {
            let sig = FileMetaSig::read(dir);
            if !sig.exists || sig.mtime_nanos != *expected_mtime {
                return false;
            }
            let Ok(rd) = std::fs::read_dir(dir) else {
                return false;
            };
            let count = rd
                .flatten()
                .filter(|e| !e.file_name().to_str().is_some_and(|s| s == ".git"))
                .count();
            if count != *expected_count {
                return false;
            }
        }
        for f in &self.files {
            let sig = FileMetaSig::read(&f.path);
            if !sig.exists || sig.len != f.len || sig.mtime_nanos != f.mtime_nanos {
                return false;
            }
            if f.len <= 8192 {
                let Ok(bytes) = std::fs::read(&f.path) else {
                    return false;
                };
                let digest: [u8; 32] = Sha256::digest(&bytes).into();
                if digest != f.sha256 {
                    return false;
                }
            }
        }
        true
    }
}

#[derive(Clone)]
struct MemoizedGitFingerprint {
    canonical_root: String,
    fingerprint: String,
    watcher_epoch: (u64, u64, u64),
    git_sig: GitMetaSignature,
    small_snapshot: Option<SmallRepoSnapshot>,
    cached_at: Instant,
}

static GIT_FINGERPRINT_MEMO: OnceLock<RwLock<HashMap<String, MemoizedGitFingerprint>>> =
    OnceLock::new();

fn git_fingerprint_memo() -> &'static RwLock<HashMap<String, MemoizedGitFingerprint>> {
    GIT_FINGERPRINT_MEMO.get_or_init(|| RwLock::new(HashMap::new()))
}

#[cfg(test)]
thread_local! {
    static FINGERPRINT_MEMO_HITS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
    static FINGERPRINT_GIT_RUNS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
fn reset_fingerprint_memo_counters() {
    FINGERPRINT_MEMO_HITS.with(|c| c.set(0));
    FINGERPRINT_GIT_RUNS.with(|c| c.set(0));
}

#[cfg(test)]
fn fingerprint_memo_counters() -> (usize, usize) {
    (
        FINGERPRINT_MEMO_HITS.with(|c| c.get()),
        FINGERPRINT_GIT_RUNS.with(|c| c.get()),
    )
}

/// Compute `(canonical_git_root, tree_fingerprint)` for a git working tree under `cwd`.
///
/// Resolves `canonical_git_root` via `git rev-parse --git-common-dir` (shared across main
/// and linked worktrees) while computing `HEAD` and dirty/untracked file hashes against
/// the actual worktree toplevel so dirty edits in one worktree never collide with another.
/// Memoizes results in-process when `workspace_cache::global()` has an active watcher
/// matching `(watcher_id, tree_epoch, mutation_seq)` + `.git/HEAD`/`.git/index` signatures.
/// Returns `None` for non-git directories or if `git` fails/times out.
pub fn resolve_workspace_tree_fingerprint(cwd: &Path) -> Option<(String, String)> {
    if !cwd.exists() {
        return None;
    }
    let work_dir = if cwd.is_file() { cwd.parent()? } else { cwd };
    let maybe_git = std::env::var_os("GIT_DIR").is_some()
        || std::env::var_os("GIT_WORK_TREE").is_some()
        || work_dir.ancestors().any(|a| a.join(".git").exists());
    if !maybe_git {
        return None;
    }
    let memo_key = canonical_workspace_root(work_dir);
    let cache = crate::workspace_cache::global();
    let watcher_epoch = cache.watcher_epoch_for(work_dir);

    if let Some(cur_epoch) = watcher_epoch {
        let memo = git_fingerprint_memo().read();
        if let Some(entry) = memo.get(&memo_key) {
            if entry.watcher_epoch == cur_epoch
                && entry.cached_at.elapsed() < GIT_FINGERPRINT_MEMO_TTL
                && entry.git_sig.matches_current()
                && entry
                    .small_snapshot
                    .as_ref()
                    .map_or(true, SmallRepoSnapshot::matches_current)
            {
                #[cfg(test)]
                FINGERPRINT_MEMO_HITS.with(|c| c.set(c.get() + 1));
                return Some((entry.canonical_root.clone(), entry.fingerprint.clone()));
            }
        }
    }

    let (canonical_root, fingerprint, toplevel_path) =
        resolve_workspace_tree_fingerprint_uncached(work_dir)?;

    if let Some(cur_epoch) = watcher_epoch {
        if cache.watcher_epoch_for(work_dir) == Some(cur_epoch) {
            if let Some(git_sig) = GitMetaSignature::capture(&toplevel_path) {
                let small_snapshot = SmallRepoSnapshot::capture(&toplevel_path);
                let mut memo = git_fingerprint_memo().write();
                if memo.len() >= MAX_GIT_FINGERPRINT_MEMO_ENTRIES {
                    memo.retain(|_, v| v.cached_at.elapsed() < GIT_FINGERPRINT_MEMO_TTL);
                    if memo.len() >= MAX_GIT_FINGERPRINT_MEMO_ENTRIES {
                        memo.clear();
                    }
                }
                memo.insert(
                    memo_key,
                    MemoizedGitFingerprint {
                        canonical_root: canonical_root.clone(),
                        fingerprint: fingerprint.clone(),
                        watcher_epoch: cur_epoch,
                        git_sig,
                        small_snapshot,
                        cached_at: Instant::now(),
                    },
                );
            }
        }
    }

    Some((canonical_root, fingerprint))
}

fn resolve_workspace_tree_fingerprint_uncached(
    work_dir: &Path,
) -> Option<(String, String, PathBuf)> {
    #[cfg(test)]
    FINGERPRINT_GIT_RUNS.with(|c| c.set(c.get() + 1));

    let toplevel_bytes = run_git_bounded(
        work_dir,
        &["rev-parse", "--show-toplevel"],
        DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
    )?;
    let toplevel_raw = String::from_utf8_lossy(&toplevel_bytes).trim().to_string();
    if toplevel_raw.is_empty() {
        return None;
    }
    let toplevel_path = PathBuf::from(&toplevel_raw);
    let canonical_root = canonical_workspace_root(&canonical_git_workspace_root(work_dir));

    let head_rev = match run_git_bounded(
        &toplevel_path,
        &["rev-parse", "--verify", "HEAD"],
        DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
    ) {
        Some(bytes) => {
            let s = String::from_utf8_lossy(&bytes).trim().to_string();
            if s.is_empty() {
                return None;
            }
            s
        }
        None => {
            let sym = run_git_bounded(
                &toplevel_path,
                &["symbolic-ref", "-q", "HEAD"],
                DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
            )?;
            let s = String::from_utf8_lossy(&sym).trim().to_string();
            if s.is_empty() {
                return None;
            }
            format!("unborn:{s}")
        }
    };

    let status_bytes = run_git_bounded(
        &toplevel_path,
        &["status", "--porcelain=v1", "-z", "--untracked-files=all"],
        DEFAULT_GIT_FINGERPRINT_TIMEOUT_MS,
    )?;

    let mut entries: Vec<(String, String, Option<String>)> = Vec::new();
    let mut tokens = status_bytes.split(|&b| b == 0).peekable();
    while let Some(rec) = tokens.next() {
        if rec.is_empty() {
            continue;
        }
        if rec.len() < 4 || rec[2] != b' ' {
            return None;
        }
        let xy = String::from_utf8_lossy(&rec[..2]).into_owned();
        let rel_path = String::from_utf8_lossy(&rec[3..]).replace('\\', "/");
        let is_rename_or_copy =
            matches!(rec[0], b'R' | b'C') || matches!(rec[1], b'R' | b'C');
        let orig_path = if is_rename_or_copy {
            tokens
                .next()
                .filter(|next| !next.is_empty())
                .map(|next| String::from_utf8_lossy(next).replace('\\', "/"))
        } else {
            None
        };
        entries.push((rel_path, xy, orig_path));
    }
    entries.sort();

    let mut hasher = Sha256::new();
    hasher.update(b"root:");
    hasher.update(canonical_root.as_bytes());
    hasher.update(b"\0head:");
    hasher.update(head_rev.as_bytes());
    hasher.update(b"\0");

    let mut remaining_content_budget = MAX_TOTAL_DIRTY_CONTENT_HASH_BYTES;
    for (rel_path, xy, orig_path) in &entries {
        hasher.update(b"entry:");
        hasher.update(xy.as_bytes());
        hasher.update(b"|");
        hasher.update(rel_path.as_bytes());
        if let Some(orig) = orig_path {
            hasher.update(b"|from:");
            hasher.update(orig.as_bytes());
        }

        let clean_rel = rel_path.trim_end_matches('/');
        let abs_path = toplevel_path.join(clean_rel);
        match std::fs::symlink_metadata(&abs_path) {
            Ok(meta) => {
                let modified_nanos = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_nanos())
                    .unwrap_or(0);
                let ft = meta.file_type();
                if ft.is_symlink() {
                    let target = std::fs::read_link(&abs_path)
                        .map(|p| p.to_string_lossy().replace('\\', "/"))
                        .unwrap_or_default();
                    hasher.update(
                        format!("|symlink|{}|{modified_nanos}|{target}", meta.len()).as_bytes(),
                    );
                } else if ft.is_dir() {
                    hasher.update(format!("|dir|{modified_nanos}").as_bytes());
                } else {
                    let len = meta.len();
                    hasher.update(format!("|file|{len}|{modified_nanos}").as_bytes());
                    if len <= MAX_DIRTY_FILE_CONTENT_HASH_BYTES && len <= remaining_content_budget
                    {
                        if let Ok(bytes) = std::fs::read(&abs_path) {
                            remaining_content_budget =
                                remaining_content_budget.saturating_sub(bytes.len() as u64);
                            let content_hex = hex::encode(Sha256::digest(&bytes));
                            hasher.update(b"|sha:");
                            hasher.update(content_hex.as_bytes());
                        }
                    }
                }
            }
            Err(_) => {
                hasher.update(b"|missing");
            }
        }
        hasher.update(b"\0");
    }

    Some((canonical_root, hex::encode(hasher.finalize()), toplevel_path))
}

/// Compute a workspace tree + dirty/untracked file SHA-256 fingerprint for `cwd`.
///
/// Returns `None` outside git repositories or if `git` fails/times out.
pub fn compute_workspace_tree_fingerprint(cwd: &Path) -> Option<String> {
    resolve_workspace_tree_fingerprint(cwd).map(|(_, fp)| fp)
}

fn drain_git_stream<R: Read + Send + 'static>(
    mut reader: R,
    max_bytes: usize,
    truncated: Arc<AtomicBool>,
) -> std::thread::JoinHandle<Vec<u8>> {
    std::thread::spawn(move || {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 8192];
        loop {
            match reader.read(&mut chunk) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let remaining = max_bytes.saturating_sub(buf.len());
                    if n > remaining {
                        truncated.store(true, Ordering::Relaxed);
                    }
                    if remaining > 0 {
                        buf.extend_from_slice(&chunk[..n.min(remaining)]);
                    }
                }
            }
        }
        buf
    })
}

fn run_git_bounded(cwd: &Path, args: &[&str], timeout_ms: u64) -> Option<Vec<u8>> {
    let mut cmd = crate::hidden_command("git");
    cmd.arg("--no-optional-locks")
        .args(args)
        .current_dir(cwd)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd.spawn().ok()?;
    let truncated = Arc::new(AtomicBool::new(false));
    let out_handle = child
        .stdout
        .take()
        .map(|s| drain_git_stream(s, MAX_GIT_STATUS_BYTES, truncated.clone()));
    let err_handle = child
        .stderr
        .take()
        .map(|s| drain_git_stream(s, 64 * 1024, Arc::new(AtomicBool::new(false))));

    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(100));
    let status = loop {
        match child.try_wait() {
            Ok(Some(st)) => break st,
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(5));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    };

    let stdout_bytes = out_handle.and_then(|h| h.join().ok()).unwrap_or_default();
    let _stderr_bytes = err_handle.and_then(|h| h.join().ok()).unwrap_or_default();

    if !status.success() || truncated.load(Ordering::Relaxed) {
        return None;
    }
    Some(stdout_bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn shares_compressed_handoffs_with_provenance_and_full_recovery() {
        let store = ContextStore::open_in_memory().unwrap();
        let shared = SharedContextStore::new(store);
        let items: Vec<_> = (0..40)
            .map(|i| {
                serde_json::json!({
                    "id": i,
                    "file": "src-tauri/crates/kite-ctx/src/shared_ctx.rs",
                    "status": "checked"
                })
            })
            .collect();
        let raw = serde_json::to_string_pretty(&items).unwrap();

        let entry = shared
            .put(
                ContextScope::Project,
                "kite",
                "audit-findings",
                &raw,
                "Orion",
                "anthropic",
                Some("tree-aaa"),
            )
            .unwrap();
        assert_eq!(entry.source_agent, "Orion");
        assert_eq!(entry.source_provider, "anthropic");
        assert!(entry.compressed_tokens < entry.original_tokens);

        // Scope isolation: session scope must not see project scope entry.
        assert!(shared
            .get(ContextScope::Session, "kite", "audit-findings", false)
            .unwrap()
            .is_none());

        let compressed = shared
            .get(ContextScope::Project, "kite", "audit-findings", false)
            .unwrap()
            .unwrap();
        assert_eq!(compressed, entry.compressed_text);

        let full = shared
            .get(ContextScope::Project, "kite", "audit-findings", true)
            .unwrap()
            .unwrap();
        assert_eq!(full, raw);
    }

    #[test]
    fn invalidates_cross_session_tool_cache_when_tree_hash_changes() {
        let store = ContextStore::open_in_memory().unwrap();
        let shared = SharedContextStore::new(store);
        let raw_out = "src/a.rs:1:hello\nsrc/a.rs:2:world\nsrc/a.rs:3:ok\n";

        shared
            .put_tool_cache("/repo/kite", "git-tree-1", "rg", "pattern=hello", raw_out)
            .unwrap();

        let hit = shared
            .get_tool_cache("/repo/kite", "git-tree-1", "rg", "pattern=hello")
            .unwrap();
        assert!(hit.is_some());

        let miss = shared
            .get_tool_cache("/repo/kite", "git-tree-2", "rg", "pattern=hello")
            .unwrap();
        assert!(miss.is_none());
    }

    fn init_temp_git_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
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
        std::fs::write(root.join("tracked.rs"), "pub fn base() -> i32 { 1 }\n").unwrap();
        for args in [
            vec!["add", "tracked.rs"],
            vec!["commit", "-m", "initial"],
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
        dir
    }

    #[test]
    fn compute_workspace_tree_fingerprint_detects_dirty_untracked_deletes_and_non_git() {
        let non_git = tempfile::tempdir().unwrap();
        assert!(
            compute_workspace_tree_fingerprint(non_git.path()).is_none(),
            "non-git directory must return None"
        );

        let repo = init_temp_git_repo();
        let root = repo.path();
        let sub = root.join("nested");
        std::fs::create_dir_all(&sub).unwrap();

        let fp_clean = compute_workspace_tree_fingerprint(root).expect("clean git repo fingerprint");
        let fp_clean_again = compute_workspace_tree_fingerprint(root).unwrap();
        assert_eq!(fp_clean, fp_clean_again);

        // Editing a tracked file changes fingerprint immediately (even with same byte length).
        std::fs::write(root.join("tracked.rs"), "pub fn base() -> i32 { 2 }\n").unwrap();
        let fp_dirty_1 = compute_workspace_tree_fingerprint(root).unwrap();
        assert_ne!(fp_dirty_1, fp_clean);

        std::fs::write(root.join("tracked.rs"), "pub fn base() -> i32 { 3 }\n").unwrap();
        let fp_dirty_2 = compute_workspace_tree_fingerprint(root).unwrap();
        assert_ne!(fp_dirty_2, fp_dirty_1);

        // Subdirectory cwd hashes the same workspace state.
        let fp_from_sub = compute_workspace_tree_fingerprint(&sub).unwrap();
        assert_eq!(fp_from_sub, fp_dirty_2);

        // Creating an untracked file inside a nested directory changes fingerprint.
        let untracked = sub.join("untracked_helper.rs");
        std::fs::write(&untracked, "pub fn helper() {}\n").unwrap();
        let fp_untracked = compute_workspace_tree_fingerprint(root).unwrap();
        assert_ne!(fp_untracked, fp_dirty_2);

        // Deleting an untracked file and deleting a tracked file both fold cleanly.
        std::fs::remove_file(&untracked).unwrap();
        let fp_untracked_deleted = compute_workspace_tree_fingerprint(root).unwrap();
        assert_eq!(fp_untracked_deleted, fp_dirty_2);

        std::fs::remove_file(root.join("tracked.rs")).unwrap();
        let fp_tracked_deleted = compute_workspace_tree_fingerprint(root).unwrap();
        assert_ne!(fp_tracked_deleted, fp_dirty_2);
    }

    #[test]
    fn canonical_args_sha256_is_key_order_independent_and_ledger_records_tool_cache_hit() {
        let a = serde_json::json!({
            "b": 2,
            "a": { "y": "hello", "x": true },
            "arr": [1, 2, 3]
        });
        let b = serde_json::json!({
            "arr": [1, 2, 3],
            "a": { "x": true, "y": "hello" },
            "b": 2
        });
        assert_eq!(canonical_args_sha256(&a), canonical_args_sha256(&b));

        let store = ContextStore::open_in_memory().unwrap();
        let shared = SharedContextStore::new(store.clone());
        let ledger = SavingsLedger::new(store);
        let canonical = canonical_json_string(&a);
        let stored = shared
            .put_tool_cache_prebuilt_with_ccr(
                "/repo/kite",
                "fp-1",
                "kite_batch_search",
                &canonical,
                "compact output",
                200,
                Some("ccr123"),
            )
            .unwrap();
        assert_eq!(stored.ccr_hash.as_deref(), Some("ccr123"));

        let hit = shared
            .get_tool_cache("/repo/kite", "fp-1", "kite_batch_search", &canonical)
            .unwrap()
            .unwrap();
        assert_eq!(hit.ccr_hash.as_deref(), Some("ccr123"));
        shared
            .record_tool_cache_hit(
                &ledger,
                &hit,
                "sess-b",
                "worker-b",
                "antigravity",
                "gemini-4",
                "search",
                "kite_batch_search",
                None,
                1,
            )
            .unwrap();

        let snap = ledger.snapshot(Some("sess-b")).unwrap();
        assert_eq!(snap.session.cache_hits, 1);
        assert!(snap.session.tokens_saved > 0);
    }

    #[test]
    fn worktree_shares_canonical_workspace_root_and_isolates_dirty_fingerprints() {
        let repo = init_temp_git_repo();
        let main_root = repo.path();
        let main_sub = main_root.join("crates/sub");
        std::fs::create_dir_all(&main_sub).unwrap();

        let wt_parent = tempfile::tempdir().unwrap();
        let wt_path = wt_parent.path().join("wt-1");
        let status = crate::hidden_command("git")
            .args([
                "worktree",
                "add",
                "-b",
                "wt-branch",
                wt_path.to_str().unwrap(),
            ])
            .current_dir(main_root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git worktree add failed");

        let wt_sub = wt_path.join("crates/sub");
        std::fs::create_dir_all(&wt_sub).unwrap();

        // Both main and linked worktree resolve to the exact same canonical repository root.
        let main_canon = canonical_git_workspace_root(main_root);
        let wt_canon = canonical_git_workspace_root(&wt_path);
        assert_eq!(main_canon, wt_canon);
        assert_eq!(canonical_git_workspace_root(&wt_sub), main_canon);

        // Relative cwd normalization produces identical keys across main and worktree.
        assert_eq!(normalize_cwd_relative_to_worktree(main_root), ".");
        assert_eq!(normalize_cwd_relative_to_worktree(&wt_path), ".");
        assert_eq!(normalize_cwd_relative_to_worktree(&main_sub), "crates/sub");
        assert_eq!(normalize_cwd_relative_to_worktree(&wt_sub), "crates/sub");

        // Clean worktree at the same HEAD shares the exact same (root, fingerprint) as main.
        let (main_ws, main_fp) = resolve_workspace_tree_fingerprint(main_root).unwrap();
        let (wt_ws, wt_fp) = resolve_workspace_tree_fingerprint(&wt_path).unwrap();
        assert_eq!(main_ws, wt_ws);
        assert_eq!(main_fp, wt_fp);

        // Cache populated from main is hit by clean worktree.
        let store = ContextStore::open_in_memory().unwrap();
        let shared = SharedContextStore::new(store);
        shared
            .put_tool_cache(&main_ws, &main_fp, "kite_run_check", "cargo test", "ok")
            .unwrap();
        assert!(shared
            .get_tool_cache(&wt_ws, &wt_fp, "kite_run_check", "cargo test")
            .unwrap()
            .is_some());

        // Dirtying a file in the worktree immediately changes the worktree's fingerprint
        // without affecting main's fingerprint, preventing stale cross-worktree cache hits.
        std::fs::write(wt_path.join("tracked.rs"), "pub fn base() -> i32 { 99 }\n").unwrap();
        let (wt_ws_dirty, wt_fp_dirty) = resolve_workspace_tree_fingerprint(&wt_path).unwrap();
        assert_eq!(wt_ws_dirty, main_ws);
        assert_ne!(wt_fp_dirty, main_fp);
        assert_eq!(
            resolve_workspace_tree_fingerprint(main_root).unwrap().1,
            main_fp
        );
        assert!(shared
            .get_tool_cache(&wt_ws_dirty, &wt_fp_dirty, "kite_run_check", "cargo test")
            .unwrap()
            .is_none());

        let _ = crate::hidden_command("git")
            .args(["worktree", "remove", "--force", wt_path.to_str().unwrap()])
            .current_dir(main_root)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status();
    }

    #[test]
    fn resolve_workspace_tree_fingerprint_memoizes_and_invalidates_on_edit_commit_and_cache_bump() {
        let repo = init_temp_git_repo();
        let root = repo.path();

        // 1. Cold call runs git; immediate second call hits memoization with zero git spawns.
        reset_fingerprint_memo_counters();
        let (ws1, fp1) = resolve_workspace_tree_fingerprint(root).unwrap();
        let (hits_1, runs_1) = fingerprint_memo_counters();
        assert_eq!(hits_1, 0);
        assert_eq!(runs_1, 1);

        reset_fingerprint_memo_counters();
        let (ws2, fp2) = resolve_workspace_tree_fingerprint(root).unwrap();
        let (hits_2, runs_2) = fingerprint_memo_counters();
        assert_eq!((ws1.as_str(), fp1.as_str()), (ws2.as_str(), fp2.as_str()));
        if crate::workspace_cache::global()
            .watcher_epoch_for(root)
            .is_some()
        {
            assert_eq!(hits_2, 1, "warm lookup must hit memoization cache");
            assert_eq!(runs_2, 0, "warm lookup must spawn zero git processes");
        }

        // 2. Explicit workspace_cache invalidation bumps mutation_seq and invalidates memo entry.
        crate::workspace_cache::global()
            .invalidate_file_mutation(&root.join("tracked.rs"), false);
        reset_fingerprint_memo_counters();
        let (_, fp_after_bump) = resolve_workspace_tree_fingerprint(root).unwrap();
        let (hits_bump, runs_bump) = fingerprint_memo_counters();
        assert_eq!(hits_bump, 0);
        assert_eq!(runs_bump, 1);
        assert_eq!(fp_after_bump, fp1);

        // 3. Editing a file invalidates immediately and updates fingerprint.
        std::fs::write(root.join("tracked.rs"), "pub fn base() -> i32 { 42 }\n").unwrap();
        reset_fingerprint_memo_counters();
        let (_, fp_edited) = resolve_workspace_tree_fingerprint(root).unwrap();
        let (hits_edit, runs_edit) = fingerprint_memo_counters();
        assert_eq!(hits_edit, 0);
        assert_eq!(runs_edit, 1);
        assert_ne!(fp_edited, fp1);

        // Repeat dirty lookup hits memo cache again.
        reset_fingerprint_memo_counters();
        let (_, fp_edited_2) = resolve_workspace_tree_fingerprint(root).unwrap();
        assert_eq!(fp_edited_2, fp_edited);
        if crate::workspace_cache::global()
            .watcher_epoch_for(root)
            .is_some()
        {
            assert_eq!(fingerprint_memo_counters(), (1, 0));
        }

        // 4. `git add` + `git commit` invalidates via .git/index & .git/HEAD/ref immediately.
        for args in [
            vec!["add", "tracked.rs"],
            vec!["commit", "-m", "update tracked"],
        ] {
            let st = crate::hidden_command("git")
                .args(&args)
                .current_dir(root)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
                .unwrap();
            assert!(st.success(), "git {:?} failed", args);
        }
        reset_fingerprint_memo_counters();
        let (_, fp_committed) = resolve_workspace_tree_fingerprint(root).unwrap();
        let (hits_commit, runs_commit) = fingerprint_memo_counters();
        assert_eq!(hits_commit, 0);
        assert_eq!(runs_commit, 1);
        assert_ne!(fp_committed, fp_edited);
        assert_ne!(fp_committed, fp1);

        crate::workspace_cache::global().unwatch_root(root);
    }
}
