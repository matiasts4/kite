//! Fast zero-cost workspace snapshot generator for `SessionStart` hooks and Turn-0 runtime pulses.
//!
//! Designed with a hard directory-scan circuit breaker (`250 ms` default), OS/home-directory
//! safeguards, a `<= 1,500`-byte UTF-8 inline cap, and `<1 ms` pure-`stat` detection of
//! oversized workspace rule files (`> 24,000 B`).

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const MAX_SNAPSHOT_BYTES: usize = 1_500;
pub const MAX_MEMORY_DIGEST_SNAPSHOT_CHARS: usize = 450;
pub const DEFAULT_SCAN_TIMEOUT_MS: u64 = 250;
pub const DEFAULT_GIT_TIMEOUT_MS: u64 = 800;
pub const RULE_FILE_CAP_BYTES: u64 = 24_000;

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
    ".codegraph",
    "releases",
    "test-results",
    "coverage",
    "vendor",
];

#[derive(Debug, Clone)]
pub struct SnapshotOptions {
    pub max_bytes: usize,
    pub scan_timeout_ms: u64,
    pub git_timeout_ms: u64,
}

impl Default for SnapshotOptions {
    fn default() -> Self {
        Self {
            max_bytes: MAX_SNAPSHOT_BYTES,
            scan_timeout_ms: DEFAULT_SCAN_TIMEOUT_MS,
            git_timeout_ms: DEFAULT_GIT_TIMEOUT_MS,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct OversizedRuleFile {
    pub path: String,
    pub bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct WorkspaceSnapshot {
    pub text: String,
    pub oversized_rules: Vec<OversizedRuleFile>,
    pub elapsed_ms: u64,
    pub skipped_reason: Option<String>,
}

/// Detect whether `dir` is a filesystem root, OS system directory, or bare user home directory
/// (without a direct `.git` repo) that should never be scanned at `SessionStart`.
pub fn is_unsafe_snapshot_dir(dir: &Path) -> bool {
    if !dir.is_dir() {
        return true;
    }
    // Root directory (e.g. `/` or `C:\`)
    if dir.parent().is_none() {
        return true;
    }
    let norm = dir
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    if norm.is_empty()
        || matches!(
            norm.as_str(),
            "/etc"
                | "/usr"
                | "/bin"
                | "/sbin"
                | "/var"
                | "/tmp"
                | "/proc"
                | "/sys"
                | "/dev"
                | "/system"
                | "/library"
                | "/applications"
                | "/users"
                | "/home"
                | "c:/windows"
                | "c:/windows/system32"
                | "c:/program files"
                | "c:/program files (x86)"
                | "c:/users"
        )
    {
        return true;
    }

    // Bare user home directory is skipped unless it is explicitly initialized as a git repo.
    let home = crate::hooks::resolve_home_dir();
    let home_norm = home
        .to_string_lossy()
        .replace('\\', "/")
        .trim_end_matches('/')
        .to_ascii_lowercase();
    if !home_norm.is_empty() && norm == home_norm && !dir.join(".git").exists() {
        return true;
    }

    false
}

/// Pure-`stat` (<1 ms) check for workspace instruction/rule files that exceed `RULE_FILE_CAP_BYTES`.
pub fn detect_oversized_workspace_rule_files(workspace_dir: &Path) -> Vec<OversizedRuleFile> {
    let mut candidates: Vec<PathBuf> = vec![
        workspace_dir.join("AGENTS.md"),
        workspace_dir.join("CLAUDE.md"),
        workspace_dir.join("GEMINI.md"),
        workspace_dir.join(".cursorrules"),
        workspace_dir.join(".github").join("copilot-instructions.md"),
    ];

    for rel_dir in [
        Path::new(".agents").join("rules"),
        Path::new(".gemini").join("rules"),
        Path::new(".claude").join("rules"),
    ] {
        let dir = workspace_dir.join(&rel_dir);
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten().take(32) {
                let path = entry.path();
                if path
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md"))
                {
                    candidates.push(path);
                }
            }
        }
    }

    let mut found = Vec::new();
    for path in candidates {
        if let Ok(meta) = std::fs::metadata(&path) {
            if meta.is_file() && meta.len() > RULE_FILE_CAP_BYTES {
                let rel = path
                    .strip_prefix(workspace_dir)
                    .unwrap_or(&path)
                    .to_string_lossy()
                    .replace('\\', "/");
                found.push(OversizedRuleFile {
                    path: rel,
                    bytes: meta.len(),
                });
            }
        }
    }
    found.sort_by(|a, b| b.bytes.cmp(&a.bytes).then_with(|| a.path.cmp(&b.path)));
    found
}

/// Format a concise single-line warning when any workspace rule file exceeds the 24 KB cap.
pub fn format_rule_limit_notice(files: &[OversizedRuleFile]) -> Option<String> {
    if files.is_empty() {
        return None;
    }
    let items: Vec<String> = files
        .iter()
        .take(3)
        .map(|f| format!("{} ({} B)", f.path, f.bytes))
        .collect();
    Some(format!(
        "Warning: rule file(s) exceed 24,000 B cap and may be truncated: {}",
        items.join(", ")
    ))
}

/// Resolve workspace root from a `SessionStart` hook JSON payload.
pub fn resolve_workspace_from_payload(payload: &Value) -> Option<PathBuf> {
    let direct = payload
        .get("cwd")
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(PathBuf::from);
    if let Some(p) = direct.filter(|p| p.is_dir()) {
        return Some(p);
    }

    for key in [
        "workspacePaths",
        "workspace_paths",
        "workspaceRoots",
        "workspace_roots",
    ] {
        if let Some(arr) = payload.get(key).and_then(Value::as_array) {
            for item in arr {
                if let Some(s) = item.as_str().filter(|v| !v.trim().is_empty()) {
                    let p = PathBuf::from(s);
                    if p.is_dir() {
                        return Some(p);
                    }
                }
            }
        }
    }
    None
}

/// Build a compact (`<= max_bytes` UTF-8) workspace snapshot within the scan circuit breaker.
pub fn build_workspace_snapshot(workspace_dir: &Path, opts: &SnapshotOptions) -> WorkspaceSnapshot {
    build_workspace_snapshot_with_env_facts(workspace_dir, opts, None)
}

/// Render KV-cache-safe repository environment facts for a `SessionStart` snapshot.
///
/// Resumed sessions replay the byte-identical `rendered_block` persisted in `session_injections`,
/// while fresh sessions render active `injectable()` facts (`<= 150` tokens) and persist them.
pub fn render_session_env_facts_for_snapshot(
    store: &crate::store::ContextStore,
    session_id: &str,
    host: &str,
    workspace_dir: &Path,
    is_fresh: bool,
) -> Option<String> {
    let sid = session_id.trim();
    if sid.is_empty() {
        return None;
    }
    let repo_key = crate::economy_config::derive_canonical_repo_key(workspace_dir);
    let cfg = crate::economy_config::EconomyConfigStore::new(store.clone())
        .resolve(Some(&repo_key), None)
        .ok()?;
    if !cfg.enabled || cfg.env_facts == crate::economy_config::EnvFactsMode::Off {
        return None;
    }
    let ef = crate::env_facts::EnvFactsStore::new(store.clone());
    ef.render_for_session(sid, host, &repo_key, is_fresh)
        .ok()
        .flatten()
        .map(|r| r.rendered_block)
        .filter(|b| !b.trim().is_empty())
}

/// Render a KV-cache-safe, bounded (`<= 450` chars) memory digest for a `SessionStart` snapshot,
/// combining top pinned `project` + `personal` scope items and a 1-line pull-first pointer from
/// [`crate::project_memory::ProjectMemoryStore::get_unified_context_digest`].
///
/// Resumed sessions replay the byte-identical `rendered_block` persisted in `session_injections`
/// under `(session_id, "<host>:memory")` with zero volatile tokens.
pub fn render_session_memory_digest_for_snapshot(
    store: &crate::store::ContextStore,
    session_id: &str,
    host: &str,
    workspace_dir: &Path,
    is_fresh: bool,
    max_chars: usize,
) -> Option<String> {
    let sid = session_id.trim();
    if sid.is_empty() || max_chars == 0 {
        return None;
    }
    let clean_host = host.trim();
    let cache_host = if clean_host.is_empty() {
        "antigravity:memory".to_string()
    } else {
        format!("{clean_host}:memory")
    };

    let existing: Option<String> = store
        .with_conn(|conn| {
            conn.query_row(
                "SELECT rendered_block
                 FROM session_injections
                 WHERE session_id = ?1 AND host = ?2",
                params![sid, cache_host],
                |r| r.get(0),
            )
            .optional()
            .map_err(Into::into)
        })
        .ok()
        .flatten();
    if let Some(cached) = existing {
        return (!cached.trim().is_empty()).then_some(cached);
    }

    if !is_fresh {
        return None;
    }

    let project_key = crate::project_memory::derive_project_key(workspace_dir);
    let budget = max_chars.min(MAX_MEMORY_DIGEST_SNAPSHOT_CHARS).max(64);
    let inner_budget = budget.min(420);
    let pm = crate::project_memory::ProjectMemoryStore::new(crate::store_split::resolve_memory_store_for_ctx(store));
    let digest = pm
        .get_unified_context_digest(&project_key, true, inner_budget)
        .ok()?;

    let rendered_block = if digest.entry_count == 0 || digest.markdown.trim().is_empty() {
        String::new()
    } else {
        let header = "Memory:";
        let pointer = format!("- Pull more `{project_key}` memory via `mem_search` / `mem_context`.");
        let mut parts = vec![header.to_string()];
        let mut used = header.chars().count() + 1 + pointer.chars().count();

        for line in digest.markdown.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            if !trimmed.contains("[pinned]") && !trimmed.contains("[personal]") {
                continue;
            }
            let scan = crate::memory_guard::scan_and_sanitize_memory_text(trimmed);
            if scan.blocked {
                continue;
            }
            let clean = scan.sanitized_text.trim();
            if clean.is_empty() {
                continue;
            }
            let line_chars = clean.chars().count();
            if used + 1 + line_chars > budget {
                if parts.len() == 1 {
                    let avail = budget.saturating_sub(used + 1);
                    if avail >= 24 {
                        parts.push(clip_chars_snapshot(clean, avail));
                    }
                }
                break;
            }
            parts.push(clean.to_string());
            used += 1 + line_chars;
        }
        parts.push(pointer);
        clip_chars_snapshot(&parts.join("\n"), budget)
    };

    let now = crate::store::now_unix_secs();
    let _ = store.with_conn(|conn| {
        conn.execute(
            "INSERT INTO session_injections (
                session_id, host, repo_key, injected_ids_json, rendered_block, created_at
             ) VALUES (?1, ?2, ?3, '[]', ?4, ?5)
             ON CONFLICT(session_id, host) DO NOTHING",
            params![sid, cache_host, project_key, rendered_block, now],
        )?;
        Ok(())
    });

    (!rendered_block.trim().is_empty()).then_some(rendered_block)
}

fn clip_chars_snapshot(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    if s.chars().count() <= max_chars {
        return s.to_string();
    }
    if max_chars <= 3 {
        return s.chars().take(max_chars).collect();
    }
    let prefix: String = s.chars().take(max_chars - 3).collect();
    format!("{prefix}...")
}

/// Build a compact (`<= max_bytes` UTF-8) workspace snapshot, optionally appending an
/// `env_facts_block` after `Active ODD:` and strictly before `rule_notice`.
pub fn build_workspace_snapshot_with_env_facts(
    workspace_dir: &Path,
    opts: &SnapshotOptions,
    env_facts_block: Option<&str>,
) -> WorkspaceSnapshot {
    build_workspace_snapshot_with_context(workspace_dir, opts, env_facts_block, None)
}

/// Build a compact (`<= max_bytes` UTF-8) workspace snapshot, optionally appending an
/// `env_facts_block` and bounded `memory_block` (`<= 450` chars) after `Active ODD:` and
/// strictly before `rule_notice` (which is never evicted).
pub fn build_workspace_snapshot_with_context(
    workspace_dir: &Path,
    opts: &SnapshotOptions,
    env_facts_block: Option<&str>,
    memory_block: Option<&str>,
) -> WorkspaceSnapshot {
    let started = Instant::now();
    if is_unsafe_snapshot_dir(workspace_dir) {
        return WorkspaceSnapshot {
            text: String::new(),
            oversized_rules: Vec::new(),
            elapsed_ms: started.elapsed().as_millis() as u64,
            skipped_reason: Some("unsafe_or_missing_dir".to_string()),
        };
    }

    let oversized_rules = detect_oversized_workspace_rule_files(workspace_dir);

    let name = workspace_dir
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("workspace");
    let mut lines: Vec<String> = Vec::new();
    lines.push(format!("[kite-ctx SessionStart] Workspace: {name}"));

    // 1. Git state (branch, dirty summary, last 3 commits)
    if let Some(git_summary) = collect_git_snapshot(workspace_dir, opts.git_timeout_ms) {
        lines.extend(git_summary);
    }

    // Start the directory-scan circuit breaker after git completes so a slow git spawn
    // never starves layout, scripts, and active ODD discovery.
    let scan_deadline = Instant::now() + Duration::from_millis(opts.scan_timeout_ms.max(20));

    // 2. Two-level directory layout (bounded by 250 ms circuit breaker)
    let layout = collect_two_level_layout(workspace_dir, scan_deadline);
    if !layout.is_empty() {
        lines.push(format!("Layout: {}", layout.join(", ")));
    }

    // 3. Multi-module scripts / manifests
    let scripts = collect_project_scripts(workspace_dir, scan_deadline);
    if !scripts.is_empty() {
        lines.push(format!("Scripts: {}", scripts.join(" | ")));
    }

    // 3b. Compact BuildEnv summary (worktree/cache/sandbox hygiene on Turn 0)
    if let Some(build_env) = collect_build_env_summary(workspace_dir) {
        lines.push(build_env);
    }

    // 4. Active ODD specs progress (if `odd/tasks/*.md` exists)
    let odd_items = collect_active_odd_specs(workspace_dir, scan_deadline);
    if !odd_items.is_empty() {
        lines.push(format!("Active ODD: {}", odd_items.join(", ")));
    }

    // 4b. KV-cache-safe environment facts (after Active ODD, strictly before rule_notice)
    if let Some(facts) = env_facts_block.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(facts.to_string());
    }

    // 4c. KV-cache-safe project + personal memory digest (strictly before rule_notice)
    if let Some(mem) = memory_block.map(str::trim).filter(|s| !s.is_empty()) {
        lines.push(clip_chars_snapshot(mem, MAX_MEMORY_DIGEST_SNAPSHOT_CHARS));
    }

    // 5. Rule-file 24 KB truncation notice (always preserved at tail if present)
    let rule_notice = format_rule_limit_notice(&oversized_rules);

    let max_bytes = opts.max_bytes.max(128);
    let base = lines.join("\n");
    let final_text = if let Some(notice) = rule_notice {
        let combined = format!("{base}\n{notice}");
        if combined.len() <= max_bytes {
            combined
        } else {
            let suffix = format!("\n{notice}");
            let body_budget = max_bytes.saturating_sub(suffix.len());
            if body_budget >= 64 {
                format!("{}{}", truncate_utf8_clean(&base, body_budget), suffix)
            } else {
                truncate_utf8_clean(&combined, max_bytes)
            }
        }
    } else if base.len() <= max_bytes {
        base
    } else {
        truncate_utf8_clean(&base, max_bytes)
    };

    WorkspaceSnapshot {
        text: final_text,
        oversized_rules,
        elapsed_ms: started.elapsed().as_millis() as u64,
        skipped_reason: None,
    }
}

/// Format a `WorkspaceSnapshot` into the exact Antigravity `SessionStart` hook JSON response.
/// Returns `{}` when empty so startup always fails open.
pub fn format_antigravity_session_start_json(snapshot: &WorkspaceSnapshot) -> String {
    if snapshot.text.trim().is_empty() {
        return "{}".to_string();
    }
    json!({
        "injectSteps": [
            {
                "systemMessage": {
                    "systemMessage": snapshot.text
                }
            }
        ]
    })
    .to_string()
}

/// Evaluate a raw `SessionStart` JSON stdin payload and emit the Antigravity hook response.
pub fn evaluate_session_start_input(stdin_json: &str, opts: &SnapshotOptions) -> String {
    let cleaned = stdin_json.trim_start_matches('\u{feff}').trim();
    if cleaned.is_empty() {
        return "{}".to_string();
    }
    let Ok(parsed) = serde_json::from_str::<Value>(cleaned) else {
        return "{}".to_string();
    };
    let Some(ws_dir) = resolve_workspace_from_payload(&parsed) else {
        return "{}".to_string();
    };

    let session_id = parsed
        .get("session_id")
        .or_else(|| parsed.get("sessionId"))
        .or_else(|| parsed.get("sessionID"))
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    let host = parsed
        .get("host")
        .or_else(|| parsed.get("agent"))
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("antigravity");
    let is_fresh = parsed
        .get("is_fresh")
        .or_else(|| parsed.get("isFresh"))
        .and_then(Value::as_bool)
        .unwrap_or_else(|| {
            parsed
                .get("source")
                .and_then(Value::as_str)
                .map(|s| {
                    matches!(
                        s.trim().to_ascii_lowercase().as_str(),
                        "startup" | "new" | "clear" | "compact"
                    )
                })
                .unwrap_or(true)
        });

    let mut env_facts_block: Option<String> = None;
    let mut memory_block: Option<String> = None;
    if let Ok(store) = crate::store::ContextStore::open_default() {
        if !session_id.is_empty() {
            memory_block = render_session_memory_digest_for_snapshot(
                &store,
                session_id,
                host,
                &ws_dir,
                is_fresh,
                MAX_MEMORY_DIGEST_SNAPSHOT_CHARS,
            );
        }
        let repo_key = crate::economy_config::derive_canonical_repo_key(&ws_dir);
        if let Ok(cfg) = crate::economy_config::EconomyConfigStore::new(store.clone())
            .resolve(Some(&repo_key), None)
        {
            if cfg.enabled && cfg.env_facts != crate::economy_config::EnvFactsMode::Off {
                if !session_id.is_empty() {
                    env_facts_block = render_session_env_facts_for_snapshot(
                        &store,
                        session_id,
                        host,
                        &ws_dir,
                        is_fresh,
                    );
                }
                let home = crate::hooks::resolve_home_dir();
                if let Ok(stale) = crate::env_facts::pending_stale_sessions(
                    &store,
                    &home,
                    host,
                    &repo_key,
                    (!session_id.is_empty()).then_some(session_id),
                    crate::env_facts::DEFAULT_STALE_SESSION_SECS,
                ) {
                    for item in stale.into_iter().take(2) {
                        if let Some(ref tpath) = item.transcript_path {
                            let _ = crate::env_facts::spawn_detached_fold(
                                &store,
                                &item.session_id,
                                &item.host,
                                &ws_dir,
                                tpath,
                            );
                        }
                    }
                }
            }
        }
    }

    let snap = build_workspace_snapshot_with_context(
        &ws_dir,
        opts,
        env_facts_block.as_deref(),
        memory_block.as_deref(),
    );
    format_antigravity_session_start_json(&snap)
}

fn truncate_utf8_clean(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let suffix = "...";
    if max_bytes <= suffix.len() {
        return s
            .char_indices()
            .take_while(|(i, ch)| i + ch.len_utf8() <= max_bytes)
            .map(|(_, ch)| ch)
            .collect();
    }
    let cap = max_bytes - suffix.len();
    let mut end = 0usize;
    for (idx, ch) in s.char_indices() {
        if idx + ch.len_utf8() > cap {
            break;
        }
        end = idx + ch.len_utf8();
    }
    let prefix = &s[..end];
    if let Some(nl) = prefix.rfind('\n') {
        if nl * 2 >= end {
            return format!("{}\n{}", &prefix[..nl], suffix);
        }
    }
    format!("{prefix}{suffix}")
}

fn run_git_fast(workspace_dir: &Path, args: &[&str], timeout_ms: u64) -> Option<String> {
    let mut cmd = Command::new("git");
    cmd.args(args)
        .current_dir(workspace_dir)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd.spawn().ok()?;
    let deadline = Instant::now() + Duration::from_millis(timeout_ms.max(50));
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let out = child.wait_with_output().ok()?;
                return Some(String::from_utf8_lossy(&out.stdout).into_owned());
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(8));
            }
            Err(_) => {
                let _ = child.kill();
                return None;
            }
        }
    }
}

fn collect_build_env_summary(workspace_dir: &Path) -> Option<String> {
    let has_cargo = workspace_dir.join("src-tauri").join("Cargo.toml").is_file()
        || workspace_dir.join("Cargo.toml").is_file();
    let has_node = workspace_dir.join("package.json").is_file();
    if !has_cargo && !has_node {
        return None;
    }

    let is_worktree = workspace_dir
        .join(".git")
        .metadata()
        .is_ok_and(|m| m.is_file());
    let mut parts: Vec<String> = Vec::new();
    if is_worktree {
        parts.push("worktree=yes".to_string());
    }
    if has_cargo {
        let has_shared_target = std::env::var("CARGO_TARGET_DIR")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
        let cargo_cfg_ok = workspace_dir.join(".cargo").join("config.toml").is_file();
        parts.push(if has_shared_target {
            "target=shared-warm(keep CARGO_TARGET_DIR,no vcvars64)".to_string()
        } else {
            "target=local".to_string()
        });
        parts.push(if cargo_cfg_ok {
            "cargo-cfg=ok".to_string()
        } else {
            "cargo-cfg=MISSING".to_string()
        });
    }
    if has_node {
        let nm_ok = workspace_dir.join("node_modules").exists();
        parts.push(if nm_ok {
            "node_modules=ok".to_string()
        } else {
            "node_modules=MISSING".to_string()
        });
    }
    #[cfg(windows)]
    {
        parts.push("win-sandbox:cargo/vitest need BypassSandbox:true".to_string());
    }
    Some(format!("BuildEnv: {}", parts.join(" | ")))
}

fn collect_git_snapshot(workspace_dir: &Path, timeout_ms: u64) -> Option<Vec<String>> {
    if !workspace_dir.join(".git").exists() {
        // Also check parent directories quickly only via rev-parse if needed
        let inside = run_git_fast(workspace_dir, &["rev-parse", "--is-inside-work-tree"], 200)?;
        if inside.trim() != "true" {
            return None;
        }
    }

    // Run `git status --porcelain=v1 -b` (returns both branch and dirty summary in 1 spawn)
    // and `git log -n 3` concurrently to halve Windows process-spawn latency.
    let (status_raw_opt, log_raw_opt) = std::thread::scope(|s| {
        let status_handle = s.spawn(|| {
            run_git_fast(
                workspace_dir,
                &["status", "--porcelain=v1", "-b", "--untracked-files=normal"],
                timeout_ms,
            )
        });
        let log_handle = s.spawn(|| {
            run_git_fast(
                workspace_dir,
                &["log", "-n", "3", "--format=%h %s"],
                timeout_ms,
            )
        });
        (
            status_handle.join().ok().flatten(),
            log_handle.join().ok().flatten(),
        )
    });

    let status_raw = status_raw_opt.unwrap_or_default();
    let mut branch = String::new();
    let mut total_dirty = 0usize;
    let mut dirty_dirs: BTreeMap<String, usize> = BTreeMap::new();
    for line in status_raw.lines() {
        if let Some(rest) = line.strip_prefix("## ") {
            let trimmed = rest.trim();
            let head_part = trimmed.split("...").next().unwrap_or(trimmed).trim();
            let head_clean = head_part
                .strip_prefix("No commits yet on ")
                .or_else(|| head_part.strip_prefix("Initial commit on "))
                .unwrap_or(head_part)
                .trim();
            if head_clean.starts_with("HEAD (") || head_clean.is_empty() {
                branch = "detached".to_string();
            } else {
                branch = head_clean.to_string();
            }
            continue;
        }
        if line.len() < 4 {
            continue;
        }
        total_dirty += 1;
        let path_part = line[3..].trim().trim_matches('"');
        let path_clean = path_part
            .split(" -> ")
            .last()
            .unwrap_or(path_part)
            .replace('\\', "/");
        let top = path_clean
            .split('/')
            .next()
            .filter(|s| !s.is_empty())
            .unwrap_or(".");
        *dirty_dirs.entry(top.to_string()).or_insert(0) += 1;
    }
    if branch.is_empty() {
        branch = "detached".to_string();
    }

    let mut out = Vec::new();
    if total_dirty == 0 {
        out.push(format!("Git: {branch} (clean)"));
    } else {
        let mut ranked: Vec<(String, usize)> = dirty_dirs.into_iter().collect();
        ranked.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
        let summary: Vec<String> = ranked
            .into_iter()
            .take(5)
            .map(|(d, c)| format!("{d}:{c}"))
            .collect();
        out.push(format!(
            "Git: {branch} ({total_dirty} dirty: {})",
            summary.join(", ")
        ));
    }

    if let Some(log_raw) = log_raw_opt {
        let commits: Vec<String> = log_raw
            .lines()
            .map(str::trim)
            .filter(|l| !l.is_empty())
            .take(3)
            .map(|l| truncate_utf8_clean(l, 72))
            .collect();
        if !commits.is_empty() {
            out.push(format!("Recent: {}", commits.join(" | ")));
        }
    }
    Some(out)
}

fn is_skipped_dir_name(name: &str) -> bool {
    SKIP_DIRS.iter().any(|s| s.eq_ignore_ascii_case(name))
}

fn collect_two_level_layout(workspace_dir: &Path, deadline: Instant) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(workspace_dir) else {
        return Vec::new();
    };
    let mut dirs = Vec::new();
    let mut files = Vec::new();

    for entry in entries.flatten().take(120) {
        if Instant::now() >= deadline {
            break;
        }
        let name = entry.file_name().to_string_lossy().into_owned();
        if is_skipped_dir_name(&name) {
            continue;
        }
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_dir() {
            dirs.push((name, entry.path()));
        } else if ft.is_file() {
            files.push(name);
        }
    }

    dirs.sort_by(|a, b| a.0.cmp(&b.0));
    files.sort();

    let mut items = Vec::new();
    for (dir_name, dir_path) in dirs.into_iter().take(12) {
        if Instant::now() >= deadline {
            items.push(format!("{dir_name}/"));
            continue;
        }
        let mut subdirs = Vec::new();
        if let Ok(sub_entries) = std::fs::read_dir(&dir_path) {
            for sub in sub_entries.flatten().take(40) {
                if Instant::now() >= deadline {
                    break;
                }
                let sub_name = sub.file_name().to_string_lossy().into_owned();
                if is_skipped_dir_name(&sub_name) {
                    continue;
                }
                if sub.file_type().is_ok_and(|ft| ft.is_dir()) {
                    subdirs.push(sub_name);
                }
            }
        }
        subdirs.sort();
        if subdirs.is_empty() {
            items.push(format!("{dir_name}/"));
        } else {
            let preview: Vec<String> = subdirs.into_iter().take(4).collect();
            items.push(format!("{dir_name}/{{{}}}", preview.join(",")));
        }
    }

    // Highlight key root manifests/config files
    for key_file in files {
        if matches!(
            key_file.as_str(),
            "package.json"
                | "Cargo.toml"
                | "pyproject.toml"
                | "go.mod"
                | "Makefile"
                | "AGENTS.md"
                | "CLAUDE.md"
                | "tsconfig.json"
                | "vite.config.ts"
        ) {
            items.push(key_file);
        }
    }

    items
}

fn collect_project_scripts(workspace_dir: &Path, deadline: Instant) -> Vec<String> {
    let mut results = Vec::new();
    let mut scan_roots: Vec<(String, PathBuf)> = vec![(String::new(), workspace_dir.to_path_buf())];

    if let Ok(entries) = std::fs::read_dir(workspace_dir) {
        let mut sub_dirs: Vec<(String, PathBuf)> = entries
            .flatten()
            .take(64)
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if is_skipped_dir_name(&name) || name.starts_with('.') {
                    return None;
                }
                if e.file_type().ok()?.is_dir() {
                    Some((name, e.path()))
                } else {
                    None
                }
            })
            .collect();
        sub_dirs.sort_by(|a, b| a.0.cmp(&b.0));
        scan_roots.extend(sub_dirs.into_iter().take(10));
    }

    for (prefix, dir) in scan_roots {
        if Instant::now() >= deadline {
            break;
        }
        let label = if prefix.is_empty() {
            String::new()
        } else {
            format!("{prefix}:")
        };

        // package.json scripts
        let pkg_path = dir.join("package.json");
        if pkg_path.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&pkg_path) {
                if let Ok(val) = serde_json::from_str::<Value>(&raw) {
                    if let Some(scripts) = val.get("scripts").and_then(Value::as_object) {
                        let priority = [
                            "dev",
                            "build",
                            "test",
                            "typecheck",
                            "lint",
                            "check",
                            "verify:gate",
                            "verify:gate:fast",
                            "verify:ipc",
                            "verify:design",
                        ];
                        let mut picked: Vec<String> = Vec::new();
                        let mut seen = BTreeSet::new();
                        for p in priority {
                            if scripts.contains_key(p) && seen.insert(p.to_string()) {
                                picked.push(p.to_string());
                            }
                        }
                        for k in scripts.keys() {
                            if picked.len() >= 8 {
                                break;
                            }
                            if seen.insert(k.clone()) {
                                picked.push(k.clone());
                            }
                        }
                        if !picked.is_empty() {
                            results.push(format!("{label}npm[{}]", picked.join(",")));
                        }
                    }
                }
            }
        }

        // Cargo.toml
        let cargo_path = dir.join("Cargo.toml");
        if cargo_path.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&cargo_path) {
                let is_ws = raw.contains("[workspace]");
                let tag = if is_ws { "cargo-ws" } else { "cargo" };
                results.push(format!("{label}{tag}"));
            }
        }

        // pyproject.toml
        if dir.join("pyproject.toml").is_file() {
            results.push(format!("{label}pyproject"));
        }

        // go.mod
        if dir.join("go.mod").is_file() {
            results.push(format!("{label}go"));
        }

        // Makefile targets
        let make_path = dir.join("Makefile");
        if make_path.is_file() {
            if let Ok(raw) = std::fs::read_to_string(&make_path) {
                let targets: Vec<String> = raw
                    .lines()
                    .filter_map(|line| {
                        if line.starts_with('\t')
                            || line.starts_with('#')
                            || line.starts_with('.')
                            || line.contains('=')
                        {
                            return None;
                        }
                        let (lhs, _) = line.split_once(':')?;
                        let t = lhs.trim();
                        if !t.is_empty()
                            && !t.contains(' ')
                            && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
                        {
                            Some(t.to_string())
                        } else {
                            None
                        }
                    })
                    .take(5)
                    .collect();
                if !targets.is_empty() {
                    results.push(format!("{label}make[{}]", targets.join(",")));
                }
            }
        }
    }

    results
}

fn collect_active_odd_specs(workspace_dir: &Path, deadline: Instant) -> Vec<String> {
    let odd_dir = workspace_dir.join("odd").join("tasks");
    let Ok(entries) = std::fs::read_dir(&odd_dir) else {
        return Vec::new();
    };
    let mut files: Vec<(std::time::SystemTime, String, PathBuf)> = Vec::new();
    for entry in entries.flatten().take(200) {
        if Instant::now() >= deadline {
            break;
        }
        let path = entry.path();
        if path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("md"))
        {
            let mtime = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .unwrap_or(std::time::UNIX_EPOCH);
            let slug = path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("")
                .to_string();
            files.push((mtime, slug, path));
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));

    let mut active = Vec::new();
    for (_, slug, path) in files.into_iter().take(15) {
        if Instant::now() >= deadline || active.len() >= 4 {
            break;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let mut done = 0usize;
        let mut pending = 0usize;
        for line in raw.lines() {
            let t = line.trim_start();
            if t.starts_with("- [x]") || t.starts_with("- [X]") {
                done += 1;
            } else if t.starts_with("- [ ]") {
                pending += 1;
            }
        }
        let total = done + pending;
        if pending > 0 && total > 0 {
            active.push(format!("{slug} ({done}/{total})"));
        }
    }
    active
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_compact_workspace_snapshot_within_byte_cap_and_flags_oversized_rules() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("src").join("components")).unwrap();
        std::fs::create_dir_all(ws.join("src-tauri").join("src")).unwrap();
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("package.json"),
            r#"{"scripts":{"dev":"vite","build":"vite build","test":"vitest run","typecheck":"tsc --noEmit"}}"#,
        )
        .unwrap();
        std::fs::write(ws.join("src-tauri").join("Cargo.toml"), "[workspace]\nmembers=[\".\"]\n")
            .unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("ctx-v3.md"),
            "# Spec\n## Tasks\n- [x] T1\n- [ ] T2\n",
        )
        .unwrap();
        // Oversized AGENTS.md (>24,000 B)
        std::fs::write(ws.join("AGENTS.md"), "a".repeat(25_500)).unwrap();

        let snap = build_workspace_snapshot(ws, &SnapshotOptions::default());
        assert!(snap.skipped_reason.is_none());
        assert!(snap.text.len() <= MAX_SNAPSHOT_BYTES);
        assert!(snap.text.contains("Scripts:"));
        assert!(snap.text.contains("npm[dev,build,test,typecheck]"));
        assert!(snap.text.contains("src-tauri:cargo-ws"));
        assert!(snap.text.contains("Active ODD: ctx-v3 (1/2)"));
        assert_eq!(snap.oversized_rules.len(), 1);
        assert_eq!(snap.oversized_rules[0].path, "AGENTS.md");
        assert!(snap.text.contains("exceed 24,000 B cap"));

        let hook_json = format_antigravity_session_start_json(&snap);
        let parsed: Value = serde_json::from_str(&hook_json).unwrap();
        assert!(parsed["injectSteps"][0]["systemMessage"]["systemMessage"]
            .as_str()
            .unwrap()
            .contains("[kite-ctx SessionStart]"));
    }

    #[test]
    fn fails_open_on_malformed_or_unsafe_payload() {
        assert_eq!(evaluate_session_start_input("", &SnapshotOptions::default()), "{}");
        assert_eq!(
            evaluate_session_start_input("{not json", &SnapshotOptions::default()),
            "{}"
        );
        assert_eq!(
            evaluate_session_start_input(
                r#"{"cwd":"C:\\nonexistent_dir_xyz_999"}"#,
                &SnapshotOptions::default()
            ),
            "{}"
        );
    }

    #[test]
    fn enforces_strict_utf8_byte_cap_with_multibyte_chars() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::write(ws.join("AGENTS.md"), "ñ".repeat(13_000)).unwrap(); // 26,000 UTF-8 bytes
        let opts = SnapshotOptions {
            max_bytes: 220,
            ..SnapshotOptions::default()
        };
        let snap = build_workspace_snapshot(ws, &opts);
        assert!(snap.text.len() <= 220);
        assert!(snap.text.contains("24,000 B"));
    }

    #[test]
    fn resumed_session_replays_byte_identical_env_facts_and_fresh_persists() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let repo_key = crate::economy_config::derive_canonical_repo_key(ws);

        let mut lc = crate::env_facts::FactLifecycle::new(false, false);
        for i in 0..3 {
            lc.update(true, &format!("seed-{i}"), "none", 100 + i, false);
        }
        for _ in 0..4 {
            lc.record_firing(true);
        }
        assert!(lc.injectable());

        let rec = crate::env_facts::EnvFactRecord {
            repo_key: repo_key.clone(),
            host: "antigravity".to_string(),
            fact_id: "fr-pytest".to_string(),
            layer: "envfacts".to_string(),
            family: crate::env_facts::FactFamily::FormRepair,
            lifecycle: lc,
            params: crate::env_facts::FactParams::FormRepair {
                intent: crate::env_facts::CommandIntent::RunTests,
                bare_tool: "pytest".to_string(),
                forms: BTreeMap::from([(
                    "uv run pytest".to_string(),
                    crate::env_facts::FormStats {
                        form: "uv run pytest".to_string(),
                        worked: 3,
                        failed: 0,
                        has_cd: false,
                        cd_dir: None,
                        env_root: Some("uv".to_string()),
                    },
                )]),
            },
            detector_json: None,
            updated_at: 200,
        };
        crate::env_facts::upsert_fact(&store, &rec).unwrap();

        let fresh_block =
            render_session_env_facts_for_snapshot(&store, "sess-1", "antigravity", ws, true)
                .expect("fresh session should render injectable facts");
        assert!(fresh_block.contains("EnvFacts:"));
        assert!(fresh_block.contains("uv run pytest"));

        // Retire the underlying fact; resumed session must still replay the exact persisted block.
        let mut retired = rec.clone();
        retired.lifecycle.state = crate::env_facts::FactState::Retired;
        crate::env_facts::upsert_fact(&store, &retired).unwrap();

        let resumed_block =
            render_session_env_facts_for_snapshot(&store, "sess-1", "antigravity", ws, false)
                .expect("resumed session should replay persisted block");
        assert_eq!(resumed_block, fresh_block);

        // Unseen non-fresh session returns None
        assert!(
            render_session_env_facts_for_snapshot(&store, "sess-unseen", "antigravity", ws, false)
                .is_none()
        );
        let _ = repo_key;
    }

    #[test]
    fn env_facts_placed_after_active_odd_and_never_evict_rule_notice() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("ctx-v4.md"),
            "# Spec\n## Tasks\n- [ ] T1\n",
        )
        .unwrap();
        std::fs::write(ws.join("AGENTS.md"), "x".repeat(25_500)).unwrap();

        let facts_block = "EnvFacts:\n- Use `uv run pytest` instead of bare `pytest` (run_tests)\n";
        let full_snap =
            build_workspace_snapshot_with_env_facts(ws, &SnapshotOptions::default(), Some(facts_block));
        let odd_pos = full_snap.text.find("Active ODD:").unwrap();
        let facts_pos = full_snap.text.find("EnvFacts:").unwrap();
        let notice_pos = full_snap.text.find("Warning: rule file(s) exceed 24,000 B cap").unwrap();
        assert!(odd_pos < facts_pos);
        assert!(facts_pos < notice_pos);

        // Even under a tight cap, rule_notice is never evicted or truncated
        let tight_facts = format!(
            "EnvFacts:\n{}\n",
            "- Use `uv run pytest` instead of bare `pytest` (run_tests)\n".repeat(10)
        );
        let tight_opts = SnapshotOptions {
            max_bytes: 280,
            ..SnapshotOptions::default()
        };
        let tight_snap = build_workspace_snapshot_with_env_facts(ws, &tight_opts, Some(&tight_facts));
        assert!(tight_snap.text.len() <= 280);
        assert!(tight_snap.text.contains("Warning: rule file(s) exceed 24,000 B cap"));
        assert!(tight_snap.text.contains("AGENTS.md"));
    }

    #[test]
    fn snapshot_includes_build_env_summary_for_worktree_cargo_and_node_repos() {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path();
        std::fs::write(ws.join(".git"), "gitdir: /repo/.git/worktrees/wt-1\n").unwrap();
        std::fs::write(ws.join("package.json"), r#"{"name":"demo"}"#).unwrap();
        std::fs::create_dir_all(ws.join("src-tauri")).unwrap();
        std::fs::write(ws.join("src-tauri").join("Cargo.toml"), "[workspace]\n").unwrap();

        let snap = build_workspace_snapshot(ws, &SnapshotOptions::default());
        assert!(snap.text.len() <= MAX_SNAPSHOT_BYTES);
        assert!(snap.text.contains("BuildEnv:"));
        assert!(snap.text.contains("worktree=yes"));
        assert!(snap.text.contains("cargo-cfg=MISSING"));
        assert!(snap.text.contains("node_modules=MISSING"));

        std::fs::create_dir_all(ws.join(".cargo")).unwrap();
        std::fs::write(ws.join(".cargo").join("config.toml"), "[build]\njobs = 6\n").unwrap();
        std::fs::create_dir_all(ws.join("node_modules")).unwrap();
        let healthy = build_workspace_snapshot(ws, &SnapshotOptions::default());
        assert!(healthy.text.contains("cargo-cfg=ok"));
        assert!(healthy.text.contains("node_modules=ok"));
    }

    #[test]
    fn session_memory_digest_renders_pinned_and_personal_replays_byte_identically_and_preserves_rule_notice()
    {
        let tmp = tempfile::tempdir().unwrap();
        let ws = tmp.path().join("demo-workspace");
        std::fs::create_dir_all(ws.join("odd").join("tasks")).unwrap();
        std::fs::write(
            ws.join("odd").join("tasks").join("mem-sync.md"),
            "# Spec\n## Tasks\n- [ ] T1\n",
        )
        .unwrap();
        std::fs::write(ws.join("AGENTS.md"), "x".repeat(25_500)).unwrap();

        let store = crate::store::ContextStore::open_in_memory().unwrap();
        let pm = crate::project_memory::ProjectMemoryStore::new(crate::store_split::resolve_memory_store_for_ctx(&store));
        let project_key = crate::project_memory::derive_project_key(&ws);

        let pinned_proj = pm
            .save_observation(crate::project_memory::SaveObservationInput {
                project_key: project_key.clone(),
                scope: "project".to_string(),
                obs_type: "decision".to_string(),
                topic_key: Some("decision/wal-mode".to_string()),
                title: "SQLite WAL concurrency contract".to_string(),
                content: "Always open shared store.db in WAL mode with 5s busy timeout.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap();

        let personal_pref = pm
            .save_observation(crate::project_memory::SaveObservationInput {
                project_key: "personal".to_string(),
                scope: "personal".to_string(),
                obs_type: "preference".to_string(),
                topic_key: Some("preference/commits".to_string()),
                title: "Conventional commits only".to_string(),
                content: "Never include AI attribution trailers in commit messages.".to_string(),
                source_kind: "manual".to_string(),
                source_ref: String::new(),
                source_agent: None,
                session_id: None,
                pinned: true,
                status: None,
            })
            .unwrap();

        let fresh = render_session_memory_digest_for_snapshot(
            &store,
            "sess-mem-1",
            "antigravity",
            &ws,
            true,
            MAX_MEMORY_DIGEST_SNAPSHOT_CHARS,
        )
        .expect("fresh session must render memory digest");
        assert!(fresh.chars().count() <= MAX_MEMORY_DIGEST_SNAPSHOT_CHARS);
        assert!(fresh.contains("Memory:"));
        assert!(fresh.contains("SQLite WAL concurrency contract"));
        assert!(fresh.contains("Conventional commits only"));
        assert!(fresh.contains("mem_search"));

        // Deterministic output on a second fresh session with identical DB state.
        let fresh_second = render_session_memory_digest_for_snapshot(
            &store,
            "sess-mem-2",
            "antigravity",
            &ws,
            true,
            MAX_MEMORY_DIGEST_SNAPSHOT_CHARS,
        )
        .expect("second fresh session");
        assert_eq!(fresh_second, fresh);

        // Mutate underlying observations after fresh session; resumed session MUST replay byte-identically.
        pm.soft_delete_observation(pinned_proj.observation.id, None)
            .unwrap();
        pm.soft_delete_observation(personal_pref.observation.id, None)
            .unwrap();
        pm.save_observation(crate::project_memory::SaveObservationInput {
            project_key: project_key.clone(),
            scope: "project".to_string(),
            obs_type: "decision".to_string(),
            topic_key: Some("decision/post-start".to_string()),
            title: "Post-start mutation should not bust KV cache".to_string(),
            content: "Must not appear in resumed sess-mem-1 snapshot.".to_string(),
            source_kind: "manual".to_string(),
            source_ref: String::new(),
            source_agent: None,
            session_id: None,
            pinned: true,
            status: None,
        })
        .unwrap();

        let resumed = render_session_memory_digest_for_snapshot(
            &store,
            "sess-mem-1",
            "antigravity",
            &ws,
            false,
            MAX_MEMORY_DIGEST_SNAPSHOT_CHARS,
        )
        .expect("resumed session must replay cached digest");
        assert_eq!(resumed, fresh);

        // Unseen non-fresh session returns None.
        assert!(render_session_memory_digest_for_snapshot(
            &store,
            "sess-mem-unseen",
            "antigravity",
            &ws,
            false,
            MAX_MEMORY_DIGEST_SNAPSHOT_CHARS,
        )
        .is_none());

        // Even under a tight snapshot byte cap, memory block never evicts rule_notice.
        let tight_opts = SnapshotOptions {
            max_bytes: 280,
            ..SnapshotOptions::default()
        };
        let tight_snap =
            build_workspace_snapshot_with_context(&ws, &tight_opts, None, Some(&fresh));
        assert!(tight_snap.text.len() <= 280);
        assert!(tight_snap
            .text
            .contains("Warning: rule file(s) exceed 24,000 B cap"));
        assert!(tight_snap.text.contains("AGENTS.md"));
    }
}
