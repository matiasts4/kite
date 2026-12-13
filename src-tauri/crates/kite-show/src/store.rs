//! Thread-isolated persistence, 7-day retention pruning, `.mmd` live blueprint
//! hydration, git diff resolution, answer formatting, and explicit-approval log execution.

use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::Value;

use super::page_export;
use super::types::{
    ShowAnswerRequest, ShowBrowserExportResult, ShowLogOutput, ShowLogRunRequest, ShowPlacement,
    ShowUpsertResult, ShowViewSpec, ShowViewVersionSummary,
};
use super::validation::{is_valid_pane_slug, validate_view_input, MAX_DIFF_PATCH_CHARS};

pub const SEVEN_DAYS_MS: u64 = 7 * 86_400_000;
pub const MAX_VIEW_HISTORY: usize = 10;
const DEFAULT_LOG_LINES: usize = 100;
const MAX_LOG_LINES: usize = 500;
const LOG_COMMAND_TIMEOUT_SECS: u64 = 15;

pub struct LogApprovalGate {
    approved: Mutex<HashSet<(String, String, String)>>,
}

impl LogApprovalGate {
    pub fn new() -> Self {
        Self {
            approved: Mutex::new(HashSet::new()),
        }
    }

    pub fn is_approved(&self, thread_id: &str, pane: &str, command: &str) -> bool {
        let key = (
            sanitize_thread_id(thread_id),
            pane.to_string(),
            command.to_string(),
        );
        self.approved
            .lock()
            .map(|g| g.contains(&key))
            .unwrap_or(false)
    }

    pub fn approve(&self, thread_id: &str, pane: &str, command: &str) {
        let key = (
            sanitize_thread_id(thread_id),
            pane.to_string(),
            command.to_string(),
        );
        if let Ok(mut guard) = self.approved.lock() {
            guard.insert(key);
        }
    }
}

impl Default for LogApprovalGate {
    fn default() -> Self {
        Self::new()
    }
}

pub fn global_log_approval_gate() -> &'static LogApprovalGate {
    static GATE: OnceLock<LogApprovalGate> = OnceLock::new();
    GATE.get_or_init(LogApprovalGate::new)
}

pub fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

fn app_data_folder_for(is_windows: bool, is_debug: bool) -> &'static str {
    match (is_windows, is_debug) {
        (true, true) => "Kite Code Dev",
        (true, false) => "Kite Code",
        (false, true) => "kite-code-dev",
        (false, false) => "kite-code",
    }
}

#[cfg(test)]
fn app_data_folder() -> &'static str {
    app_data_folder_for(cfg!(windows), cfg!(debug_assertions))
}

fn resolve_app_data_dir_with_env(
    is_windows: bool,
    is_debug: bool,
    appdata: Option<&str>,
    userprofile: Option<&str>,
    xdg_data_home: Option<&str>,
    home: Option<&str>,
    temp_dir: &Path,
) -> PathBuf {
    let non_empty = |opt: Option<&str>| -> Option<PathBuf> {
        opt.map(str::trim)
            .filter(|v| !v.is_empty())
            .map(PathBuf::from)
    };
    let base = if is_windows {
        non_empty(appdata)
            .or_else(|| {
                non_empty(userprofile)
                    .or_else(|| non_empty(home))
                    .map(|h| h.join("AppData").join("Roaming"))
            })
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    } else {
        non_empty(xdg_data_home)
            .or_else(|| non_empty(home).map(|h| h.join(".local").join("share")))
            .unwrap_or_else(|| temp_dir.join("kite-appdata"))
    };
    base.join(app_data_folder_for(is_windows, is_debug))
}

#[cfg(test)]
fn is_isolated_test_appdata(raw: &str) -> bool {
    let norm = raw.trim().to_ascii_lowercase().replace('\\', "/");
    let norm_trimmed = norm.trim_end_matches('/');
    if norm_trimmed.is_empty() {
        return false;
    }
    let temp_norm = std::env::temp_dir()
        .to_string_lossy()
        .to_ascii_lowercase()
        .replace('\\', "/");
    let temp_trimmed = temp_norm.trim_end_matches('/');
    (!temp_trimmed.is_empty() && norm_trimmed.starts_with(temp_trimmed))
        || norm_trimmed.contains("f5-routines-test")
        || norm_trimmed.contains("kite-test")
        || norm_trimmed.contains("kite-cargo-test")
        || (!norm_trimmed.ends_with("/appdata/roaming") && !norm_trimmed.ends_with("/.local/share"))
}

#[cfg(test)]
fn resolve_test_roaming_app_dir(appdata: Option<&str>, fallback: &Path) -> PathBuf {
    if let Some(raw) = appdata.filter(|raw| is_isolated_test_appdata(raw)) {
        return PathBuf::from(raw).join(app_data_folder());
    }
    fallback.join(app_data_folder())
}

pub fn default_roaming_app_dir() -> PathBuf {
    #[cfg(test)]
    {
        static TEST_APPDATA_ROOT: OnceLock<PathBuf> = OnceLock::new();
        let fallback = TEST_APPDATA_ROOT.get_or_init(|| {
            let dir = std::env::temp_dir().join(format!(
                "kite-show-cargo-test-{}-{}",
                std::process::id(),
                uuid::Uuid::new_v4().simple()
            ));
            let _ = std::fs::create_dir_all(&dir);
            dir
        });
        let override_dir = if cfg!(windows) {
            std::env::var("APPDATA").ok()
        } else {
            std::env::var("XDG_DATA_HOME")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .or_else(|| std::env::var("APPDATA").ok())
        };
        return resolve_test_roaming_app_dir(override_dir.as_deref(), fallback);
    }
    #[cfg(not(test))]
    {
        resolve_app_data_dir_with_env(
            cfg!(windows),
            cfg!(debug_assertions),
            std::env::var("APPDATA").ok().as_deref(),
            std::env::var("USERPROFILE").ok().as_deref(),
            std::env::var("XDG_DATA_HOME").ok().as_deref(),
            std::env::var("HOME").ok().as_deref(),
            &std::env::temp_dir(),
        )
    }
}

pub fn default_show_root() -> PathBuf {
    default_roaming_app_dir().join("show")
}

pub fn sanitize_thread_id(raw: &str) -> String {
    let trimmed = raw.trim();
    let stripped = trimmed.strip_prefix("thread:").unwrap_or(trimmed).trim();
    let mut out = String::with_capacity(stripped.len().min(80));
    for ch in stripped.chars().take(80) {
        if ch.is_ascii_alphanumeric() || ch == '-' || ch == '_' {
            out.push(ch);
        } else {
            out.push('_');
        }
    }
    if out.is_empty() || out == "." || out == ".." {
        "default".to_string()
    } else {
        out
    }
}

fn thread_dir_in(base_dir: &Path, thread_id: &str) -> PathBuf {
    base_dir.join(sanitize_thread_id(thread_id))
}

fn clean_display_path(path: &Path) -> String {
    let canon = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    canon.to_string_lossy().replace(r"\\?\", "")
}

fn modified_ms(path: &Path) -> Option<u64> {
    let meta = std::fs::metadata(path).ok()?;
    let modified = meta.modified().ok()?;
    let dur = modified.duration_since(UNIX_EPOCH).ok()?;
    Some(dur.as_millis() as u64)
}

fn history_path(thread_dir: &Path, pane: &str) -> PathBuf {
    thread_dir.join(format!("{pane}.history.json"))
}

fn is_primary_view_json(path: &Path) -> bool {
    if path.extension().and_then(|s| s.to_str()) != Some("json") {
        return false;
    }
    !path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|name| name.ends_with(".history.json"))
}

fn read_history(thread_dir: &Path, pane: &str) -> Vec<ShowViewSpec> {
    let path = history_path(thread_dir, pane);
    let Ok(raw) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    let Ok(mut entries) = serde_json::from_str::<Vec<ShowViewSpec>>(&raw) else {
        return Vec::new();
    };
    for entry in &mut entries {
        entry.version = entry.version.max(1);
        entry.version_count = entry.version_count.max(1);
    }
    entries
}

fn write_history(thread_dir: &Path, pane: &str, history: &[ShowViewSpec]) -> Result<(), String> {
    let path = history_path(thread_dir, pane);
    let serialized = serde_json::to_string_pretty(history)
        .map_err(|e| format!("Failed to serialize show view history: {e}"))?;
    std::fs::write(&path, serialized)
        .map_err(|e| format!("Failed to write show view history {}: {e}", path.display()))
}

fn summarize_view_version(view: &ShowViewSpec) -> ShowViewVersionSummary {
    let mut block_types = Vec::new();
    for block in &view.blocks {
        if let Some(kind) = block
            .get("type")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            if !block_types.iter().any(|existing| existing == kind) {
                block_types.push(kind.to_string());
            }
        }
    }
    ShowViewVersionSummary {
        version: view.version.max(1),
        title: view.title.clone(),
        updated_at: view.updated_at,
        block_count: view.blocks.len(),
        block_types,
    }
}

fn prune_stale_views_in(base_dir: &Path, cutoff_ms: u64) {
    let Ok(thread_dirs) = std::fs::read_dir(base_dir) else {
        return;
    };
    for t_entry in thread_dirs.flatten() {
        let t_path = t_entry.path();
        if !t_path.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&t_path) else {
            continue;
        };
        for f_entry in files.flatten() {
            let path = f_entry.path();
            if !is_primary_view_json(&path) {
                continue;
            }
            let updated_at = std::fs::read_to_string(&path)
                .ok()
                .and_then(|s| serde_json::from_str::<ShowViewSpec>(&s).ok())
                .map(|v| v.updated_at)
                .or_else(|| modified_ms(&path));
            if let Some(ts) = updated_at {
                if ts < cutoff_ms {
                    let stem = path
                        .file_stem()
                        .and_then(|s| s.to_str())
                        .unwrap_or("")
                        .to_string();
                    let _ = std::fs::remove_file(&path);
                    if !stem.is_empty() {
                        let _ = std::fs::remove_file(t_path.join(format!("{stem}.mmd")));
                        let _ = std::fs::remove_file(t_path.join(format!("{stem}.html")));
                        let _ = std::fs::remove_file(t_path.join(format!("{stem}.history.json")));
                    }
                }
            }
        }
    }
}

fn truncate_chars_cap(text: &str, max_chars: usize) -> String {
    if text.chars().count() <= max_chars {
        return text.to_string();
    }
    text.chars().take(max_chars).collect()
}

fn hydrate_view(thread_dir: &Path, mut view: ShowViewSpec) -> ShowViewSpec {
    view.version = view.version.max(1);
    let history_len = read_history(thread_dir, &view.pane).len();
    view.version_count = history_len.max(1) as u32;

    let mmd_path = thread_dir.join(format!("{}.mmd", view.pane));
    let mmd_text = std::fs::read_to_string(&mmd_path)
        .ok()
        .filter(|s| !s.trim().is_empty());
    let mmd_mtime = modified_ms(&mmd_path);

    for block in &mut view.blocks {
        let Some(b_obj) = block.as_object_mut() else {
            continue;
        };
        let b_type = b_obj.get("type").and_then(Value::as_str).unwrap_or("");
        if b_type == "blueprint" {
            if let Some(ref text) = mmd_text {
                b_obj.insert("text".to_string(), Value::String(text.clone()));
                view.blueprint_path = Some(clean_display_path(&mmd_path));
                if let Some(mt) = mmd_mtime {
                    if mt > view.updated_at {
                        view.updated_at = mt;
                    }
                }
            }
        } else if b_type == "diff" {
            let has_patch = b_obj
                .get("patch")
                .and_then(Value::as_str)
                .is_some_and(|s| !s.is_empty());
            let repo = b_obj
                .get("repo")
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);
            if !has_patch {
                if let Some(repo_path) = repo {
                    let base = b_obj
                        .get("base")
                        .and_then(Value::as_str)
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .unwrap_or("HEAD");
                    let args = ["-C", &repo_path, "diff", base, "--"];
                    match kite_exec::run_in_dir(
                        Path::new("git"),
                        &args,
                        Some(Path::new(&repo_path)),
                        Duration::from_secs(10),
                    ) {
                        Ok(out) => {
                            let stdout = out.stdout_lossy();
                            let capped = truncate_chars_cap(&stdout, MAX_DIFF_PATCH_CHARS);
                            b_obj.insert("resolvedPatch".to_string(), Value::String(capped));
                            if !out.success() && stdout.trim().is_empty() {
                                let err = out.stderr_lossy().trim().to_string();
                                if !err.is_empty() {
                                    b_obj.insert("resolvedError".to_string(), Value::String(err));
                                }
                            }
                        }
                        Err(e) => {
                            b_obj.insert(
                                "resolvedError".to_string(),
                                Value::String(format!("git diff failed: {e}")),
                            );
                        }
                    }
                }
            }
        }
    }

    view
}

pub fn upsert_view_in(base_dir: &Path, input: &Value) -> Result<ShowUpsertResult, String> {
    validate_view_input(input)?;

    let root = input
        .as_object()
        .ok_or_else(|| "at /: expected view object".to_string())?;
    let pane = root
        .get("pane")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let title = root
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("")
        .trim()
        .to_string();
    let thread_id_raw = root
        .get("thread_id")
        .or_else(|| root.get("threadId"))
        .and_then(Value::as_str)
        .unwrap_or("default");
    let thread_id = sanitize_thread_id(thread_id_raw);
    let placement = ShowPlacement::from_opt_str(root.get("placement").and_then(Value::as_str))
        .ok_or_else(|| "at /placement: invalid placement".to_string())?;
    let url = root
        .get("url")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let cwd = root
        .get("cwd")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let blocks = root
        .get("blocks")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let t_dir = thread_dir_in(base_dir, &thread_id);
    std::fs::create_dir_all(&t_dir)
        .map_err(|e| format!("Failed to create show directory {}: {e}", t_dir.display()))?;

    let json_path = t_dir.join(format!("{pane}.json"));
    let existing = std::fs::read_to_string(&json_path)
        .ok()
        .and_then(|s| serde_json::from_str::<ShowViewSpec>(&s).ok());
    let updated = existing.is_some();
    let ts = now_ms();
    let created_at = existing.as_ref().map(|v| v.at).unwrap_or(ts);

    let mut blueprint_path: Option<String> = None;
    for block in &blocks {
        if block.get("type").and_then(Value::as_str) == Some("blueprint") {
            if let Some(text) = block.get("text").and_then(Value::as_str) {
                let mmd_path = t_dir.join(format!("{pane}.mmd"));
                std::fs::write(&mmd_path, text).map_err(|e| {
                    format!("Failed to write blueprint file {}: {e}", mmd_path.display())
                })?;
                blueprint_path = Some(clean_display_path(&mmd_path));
            }
        }
    }

    let has_log_block = blocks
        .iter()
        .any(|b| b.get("type").and_then(Value::as_str) == Some("log"));

    let (next_version, mut history) = if let Some(mut prev) = existing {
        let mut hist = read_history(&t_dir, &pane);
        if hist.is_empty() {
            prev.version = prev.version.max(1);
            prev.version_count = 1;
            hist.push(prev.clone());
        }
        let last_history_version = hist.last().map(|v| v.version.max(1)).unwrap_or(1);
        let next = prev
            .version
            .max(last_history_version)
            .saturating_add(1)
            .max(2);
        (next, hist)
    } else {
        (1, Vec::new())
    };

    let mut view = ShowViewSpec {
        pane: pane.clone(),
        title,
        thread_id: thread_id.clone(),
        placement,
        at: created_at,
        updated_at: ts,
        version: next_version,
        version_count: 1,
        url,
        cwd,
        blueprint_path: blueprint_path.clone(),
        blocks,
    };

    history.push(view.clone());
    if history.len() > MAX_VIEW_HISTORY {
        let excess = history.len() - MAX_VIEW_HISTORY;
        history.drain(0..excess);
    }
    let version_count = history.len() as u32;
    view.version_count = version_count;
    if let Some(last) = history.last_mut() {
        last.version_count = version_count;
    }

    write_history(&t_dir, &pane, &history)?;

    let serialized = serde_json::to_string_pretty(&view)
        .map_err(|e| format!("Failed to serialize show view: {e}"))?;
    std::fs::write(&json_path, serialized)
        .map_err(|e| format!("Failed to write show view {}: {e}", json_path.display()))?;

    let browser_url = if placement == ShowPlacement::Browser {
        Some(page_export::write_browser_html_file(&t_dir, &view)?.file_url)
    } else {
        None
    };

    prune_stale_views_in(base_dir, ts.saturating_sub(SEVEN_DAYS_MS));

    let verb = if updated { "Updated" } else { "Created" };
    let mut message = format!(
        "{verb} view '{pane}' v{} ({} block{}) in thread '{thread_id}' [placement: {}].",
        view.version,
        view.blocks.len(),
        if view.blocks.len() == 1 { "" } else { "s" },
        placement.as_str()
    );
    if let Some(ref bp) = blueprint_path {
        message.push_str(&format!(" Blueprint file synced at {bp}."));
    }
    if let Some(ref bu) = browser_url {
        message.push_str(&format!(" Exported browser page: {bu}."));
    }
    if has_log_block {
        message.push_str(" Note: log commands require explicit user approval before execution.");
    }

    Ok(ShowUpsertResult {
        view,
        updated,
        blueprint_path,
        browser_url,
        message,
    })
}

pub fn upsert_view(input: &Value) -> Result<ShowUpsertResult, String> {
    upsert_view_in(&default_show_root(), input)
}

pub fn list_views_in(base_dir: &Path, thread_id: &str) -> Result<Vec<ShowViewSpec>, String> {
    let t_dir = thread_dir_in(base_dir, thread_id);
    if !t_dir.is_dir() {
        return Ok(Vec::new());
    }
    let entries = std::fs::read_dir(&t_dir)
        .map_err(|e| format!("Failed to read show directory {}: {e}", t_dir.display()))?;
    let mut views = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !is_primary_view_json(&path) {
            continue;
        }
        let Ok(raw) = std::fs::read_to_string(&path) else {
            continue;
        };
        let Ok(parsed) = serde_json::from_str::<ShowViewSpec>(&raw) else {
            continue;
        };
        views.push(hydrate_view(&t_dir, parsed));
    }
    views.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| b.at.cmp(&a.at))
            .then_with(|| a.pane.cmp(&b.pane))
    });
    Ok(views)
}

pub fn list_views(thread_id: &str) -> Result<Vec<ShowViewSpec>, String> {
    list_views_in(&default_show_root(), thread_id)
}

pub fn get_view_in(
    base_dir: &Path,
    thread_id: &str,
    pane: &str,
) -> Result<Option<ShowViewSpec>, String> {
    let clean_pane = pane.trim();
    if !is_valid_pane_slug(clean_pane) {
        return Err(format!("at /pane: invalid pane slug '{clean_pane}'"));
    }
    let t_dir = thread_dir_in(base_dir, thread_id);
    let json_path = t_dir.join(format!("{clean_pane}.json"));
    if !json_path.is_file() {
        return Ok(None);
    }
    let raw = std::fs::read_to_string(&json_path)
        .map_err(|e| format!("Failed to read show view {}: {e}", json_path.display()))?;
    let parsed: ShowViewSpec = serde_json::from_str(&raw)
        .map_err(|e| format!("Failed to parse show view {}: {e}", json_path.display()))?;
    Ok(Some(hydrate_view(&t_dir, parsed)))
}

pub fn get_view(thread_id: &str, pane: &str) -> Result<Option<ShowViewSpec>, String> {
    get_view_in(&default_show_root(), thread_id, pane)
}

pub fn delete_view_in(base_dir: &Path, thread_id: &str, pane: &str) -> Result<bool, String> {
    let clean_pane = pane.trim();
    if !is_valid_pane_slug(clean_pane) {
        return Err(format!("at /pane: invalid pane slug '{clean_pane}'"));
    }
    let t_dir = thread_dir_in(base_dir, thread_id);
    let mut removed = false;
    for ext in ["json", "mmd", "html", "history.json"] {
        let p = t_dir.join(format!("{clean_pane}.{ext}"));
        if p.is_file() {
            std::fs::remove_file(&p)
                .map_err(|e| format!("Failed to remove {}: {e}", p.display()))?;
            removed = true;
        }
    }
    Ok(removed)
}

pub fn delete_view(thread_id: &str, pane: &str) -> Result<bool, String> {
    delete_view_in(&default_show_root(), thread_id, pane)
}

pub fn list_versions_in(
    base_dir: &Path,
    thread_id: &str,
    pane: &str,
) -> Result<Vec<ShowViewVersionSummary>, String> {
    let clean_pane = pane.trim();
    if !is_valid_pane_slug(clean_pane) {
        return Err(format!("at /pane: invalid pane slug '{clean_pane}'"));
    }
    let t_dir = thread_dir_in(base_dir, thread_id);
    let history = read_history(&t_dir, clean_pane);
    if !history.is_empty() {
        let mut summaries: Vec<ShowViewVersionSummary> =
            history.iter().rev().map(summarize_view_version).collect();
        summaries.sort_by(|a, b| b.version.cmp(&a.version));
        return Ok(summaries);
    }
    match get_view_in(base_dir, thread_id, clean_pane)? {
        Some(view) => Ok(vec![summarize_view_version(&view)]),
        None => Ok(Vec::new()),
    }
}

pub fn list_versions(thread_id: &str, pane: &str) -> Result<Vec<ShowViewVersionSummary>, String> {
    list_versions_in(&default_show_root(), thread_id, pane)
}

pub fn get_version_in(
    base_dir: &Path,
    thread_id: &str,
    pane: &str,
    version: u32,
) -> Result<Option<ShowViewSpec>, String> {
    let clean_pane = pane.trim();
    if !is_valid_pane_slug(clean_pane) {
        return Err(format!("at /pane: invalid pane slug '{clean_pane}'"));
    }
    let t_dir = thread_dir_in(base_dir, thread_id);
    let history = read_history(&t_dir, clean_pane);
    let current = get_view_in(base_dir, thread_id, clean_pane)?;
    let version_count = history.len().max(usize::from(current.is_some())) as u32;

    if let Some(mut snap) = history
        .iter()
        .rev()
        .find(|v| v.version.max(1) == version)
        .cloned()
    {
        snap.version = snap.version.max(1);
        snap.version_count = version_count.max(1);
        return Ok(Some(snap));
    }

    if let Some(mut cur) = current {
        if cur.version.max(1) == version {
            cur.version = cur.version.max(1);
            cur.version_count = version_count.max(1);
            return Ok(Some(cur));
        }
    }

    Ok(None)
}

pub fn get_version(
    thread_id: &str,
    pane: &str,
    version: u32,
) -> Result<Option<ShowViewSpec>, String> {
    get_version_in(&default_show_root(), thread_id, pane, version)
}

pub fn format_answer_text(
    pane: &str,
    req: &ShowAnswerRequest,
    block: Option<&Value>,
) -> String {
    let label = req.label.trim();
    let answer_type = req.answer_type.trim().to_ascii_lowercase();
    match answer_type.as_str() {
        "choice" => {
            let asked = block
                .and_then(|b| {
                    b.get("question")
                        .or_else(|| b.get("prompt"))
                        .or_else(|| b.get("label"))
                        .and_then(Value::as_str)
                })
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("choice");
            format!("In the {pane} view I picked \"{label}\" for: {asked}.")
        }
        "confirm" => {
            let declined = req
                .value
                .as_ref()
                .and_then(Value::as_bool)
                .is_some_and(|v| !v)
                || matches!(
                    label.to_ascii_lowercase().as_str(),
                    "decline" | "declined" | "no" | "cancel"
                );
            let verb = if declined { "declined" } else { "confirmed" };
            let first_line = block
                .and_then(|b| b.get("summary").and_then(Value::as_str))
                .and_then(|s| s.lines().map(str::trim).find(|l| !l.is_empty()))
                .unwrap_or(label);
            format!("In the {pane} view I {verb}: {first_line}.")
        }
        "comment" => {
            let path = req
                .value
                .as_ref()
                .and_then(|v| v.get("path").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("file");
            let line = req
                .value
                .as_ref()
                .and_then(|v| v.get("line").and_then(Value::as_u64))
                .unwrap_or(1);
            let text = req
                .value
                .as_ref()
                .and_then(|v| v.get("text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(label);
            format!("In the {pane} view I commented on {path}:{line}: {text}")
        }
        "review" => {
            let text = req
                .value
                .as_ref()
                .and_then(|v| v.get("text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(label);
            format!("In the {pane} view I commented on the diff: {text}")
        }
        "blueprint" => {
            let node = req
                .value
                .as_ref()
                .and_then(|v| {
                    v.get("node")
                        .or_else(|| v.get("nodeId"))
                        .and_then(Value::as_str)
                })
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("unknown");
            let text = req
                .value
                .as_ref()
                .and_then(|v| v.get("text").and_then(Value::as_str))
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or(label);
            format!("In the blueprint, about «{label}» (box {node}): {text}")
        }
        "prototype" => {
            let val = req.value.as_ref();
            let action = val
                .and_then(|v| v.get("action").and_then(Value::as_str))
                .map(str::trim)
                .map(str::to_ascii_lowercase)
                .unwrap_or_else(|| "feedback".to_string());
            let note = val
                .and_then(|v| {
                    v.get("note")
                        .or_else(|| v.get("text"))
                        .and_then(Value::as_str)
                })
                .map(str::trim)
                .filter(|s| !s.is_empty());

            let pick_str = |key: &str| -> Option<String> {
                block
                    .and_then(|b| b.get(key).and_then(Value::as_str))
                    .or_else(|| val.and_then(|v| v.get(key).and_then(Value::as_str)))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
            };

            let title_or_variant = pick_str("variantLabel")
                .or_else(|| pick_str("caption"))
                .or_else(|| {
                    if !label.is_empty() {
                        Some(label.to_string())
                    } else {
                        None
                    }
                })
                .unwrap_or_else(|| format!("block #{}", req.block_index + 1));

            let screen_id = pick_str("screenId");
            let html_path = pick_str("htmlPath").or_else(|| pick_str("path"));
            let screenshot_path = pick_str("screenshotPath");

            let mut refs = Vec::new();
            if let Some(ref sid) = screen_id {
                refs.push(format!("screenId: {sid}"));
            }
            if let Some(ref hp) = html_path {
                refs.push(format!("htmlPath: {hp}"));
            }
            if let Some(ref sp) = screenshot_path {
                refs.push(format!("screenshotPath: {sp}"));
            }
            let refs_suffix = if refs.is_empty() {
                String::new()
            } else {
                format!(" [{}]", refs.join(", "))
            };

            if action == "implement" {
                let note_suffix = note
                    .map(|n| format!(" Note: {n}"))
                    .unwrap_or_default();
                format!(
                    "In the {pane} view, I approved implementing prototype \"{title_or_variant}\" into modular production code.{refs_suffix}{note_suffix}"
                )
            } else {
                let feedback_text = note.unwrap_or_else(|| {
                    if !label.is_empty() {
                        label
                    } else {
                        "Please adjust this prototype."
                    }
                });
                format!(
                    "In the {pane} view, I requested an adjustment on prototype \"{title_or_variant}\": {feedback_text}{refs_suffix}"
                )
            }
        }
        _ => format!("In the {pane} view ({answer_type}): {label}"),
    }
}

pub fn record_answer_in(
    base_dir: &Path,
    req: &ShowAnswerRequest,
) -> Result<(String, ShowViewSpec), String> {
    let clean_pane = req.pane.trim();
    let mut view = get_view_in(base_dir, &req.thread_id, clean_pane)?
        .ok_or_else(|| format!("Show view '{clean_pane}' not found for thread '{}'.", req.thread_id))?;
    if req.block_index >= view.blocks.len() {
        return Err(format!(
            "at /blockIndex: index {} out of bounds (view has {} blocks)",
            req.block_index,
            view.blocks.len()
        ));
    }

    let formatted_prompt = format_answer_text(
        clean_pane,
        req,
        view.blocks.get(req.block_index),
    );

    let answer_type = req.answer_type.trim().to_ascii_lowercase();
    if matches!(answer_type.as_str(), "choice" | "confirm") {
        let recorded = if answer_type == "confirm" {
            let declined = req
                .value
                .as_ref()
                .and_then(Value::as_bool)
                .is_some_and(|v| !v)
                || matches!(
                    req.label.trim().to_ascii_lowercase().as_str(),
                    "decline" | "declined" | "no" | "cancel"
                );
            if req.label.trim().is_empty() {
                if declined {
                    "declined".to_string()
                } else {
                    "confirmed".to_string()
                }
            } else {
                req.label.trim().to_string()
            }
        } else {
            req.label.trim().to_string()
        };
        if let Some(obj) = view.blocks[req.block_index].as_object_mut() {
            obj.insert("answered".to_string(), Value::String(recorded.clone()));
        }
        view.updated_at = now_ms();
        let t_dir = thread_dir_in(base_dir, &req.thread_id);
        let json_path = t_dir.join(format!("{clean_pane}.json"));
        let serialized = serde_json::to_string_pretty(&view)
            .map_err(|e| format!("Failed to serialize show view: {e}"))?;
        std::fs::write(&json_path, serialized)
            .map_err(|e| format!("Failed to persist answer in {}: {e}", json_path.display()))?;

        let mut history = read_history(&t_dir, clean_pane);
        if !history.is_empty() {
            let target_version = view.version.max(1);
            if let Some(entry) = history
                .iter_mut()
                .rev()
                .find(|snap| snap.version.max(1) == target_version)
            {
                if let Some(block) = entry.blocks.get_mut(req.block_index) {
                    if let Some(obj) = block.as_object_mut() {
                        obj.insert("answered".to_string(), Value::String(recorded));
                    }
                }
                entry.updated_at = view.updated_at;
                write_history(&t_dir, clean_pane, &history)?;
            }
        }
    }

    Ok((formatted_prompt, view))
}

fn tail_lines_with_cap(raw: &str, max_lines: usize) -> (String, bool) {
    let lines: Vec<&str> = raw.lines().collect();
    if lines.len() <= max_lines {
        return (raw.to_string(), false);
    }
    let start = lines.len() - max_lines;
    (lines[start..].join("\n"), true)
}

pub fn run_log_command_in(
    base_dir: &Path,
    req: &ShowLogRunRequest,
    gate: &LogApprovalGate,
) -> Result<ShowLogOutput, String> {
    let clean_pane = req.pane.trim();
    let view = get_view_in(base_dir, &req.thread_id, clean_pane)?
        .ok_or_else(|| format!("Show view '{clean_pane}' not found for thread '{}'.", req.thread_id))?;
    let block = view.blocks.get(req.block_index).ok_or_else(|| {
        format!(
            "at /blockIndex: index {} out of bounds (view has {} blocks)",
            req.block_index,
            view.blocks.len()
        )
    })?;
    if block.get("type").and_then(Value::as_str) != Some("log") {
        return Err(format!(
            "at /blockIndex: block {} is not a 'log' block",
            req.block_index
        ));
    }
    let command = block
        .get("command")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "log block has empty command".to_string())?
        .to_string();
    let max_lines = block
        .get("lines")
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1, MAX_LOG_LINES))
        .unwrap_or(DEFAULT_LOG_LINES);

    if req.approve == Some(true) {
        gate.approve(&req.thread_id, clean_pane, &command);
    }

    if !gate.is_approved(&req.thread_id, clean_pane, &command) {
        return Ok(ShowLogOutput {
            approved: false,
            requires_approval: true,
            command,
            stdout: String::new(),
            stderr: String::new(),
            exit_code: None,
            ran_at_ms: now_ms(),
            truncated: false,
        });
    }

    let cwd_opt = view
        .cwd
        .as_deref()
        .map(Path::new)
        .filter(|p| p.is_dir());

    #[cfg(windows)]
    let (program, args) = (Path::new("cmd"), ["/C", command.as_str()]);
    #[cfg(not(windows))]
    let (program, args) = (Path::new("sh"), ["-c", command.as_str()]);

    let out = kite_exec::run_in_dir(
        program,
        &args,
        cwd_opt,
        Duration::from_secs(LOG_COMMAND_TIMEOUT_SECS),
    )
    .map_err(|e| format!("Failed to execute log command: {e}"))?;

    let (stdout, out_trunc) = tail_lines_with_cap(&out.stdout_lossy(), max_lines);
    let (stderr, err_trunc) = tail_lines_with_cap(&out.stderr_lossy(), max_lines);

    Ok(ShowLogOutput {
        approved: true,
        requires_approval: false,
        command,
        stdout,
        stderr,
        exit_code: out.code,
        ran_at_ms: now_ms(),
        truncated: out_trunc || err_trunc || out.timed_out,
    })
}

pub fn run_log_command(req: &ShowLogRunRequest) -> Result<ShowLogOutput, String> {
    run_log_command_in(&default_show_root(), req, global_log_approval_gate())
}

pub fn export_browser_page_in(
    base_dir: &Path,
    thread_id: &str,
    pane: &str,
) -> Result<ShowBrowserExportResult, String> {
    let view = get_view_in(base_dir, thread_id, pane)?
        .ok_or_else(|| format!("Show view '{pane}' not found for thread '{thread_id}'."))?;
    let t_dir = thread_dir_in(base_dir, thread_id);
    page_export::write_browser_html_file(&t_dir, &view)
}

pub fn export_browser_page(
    thread_id: &str,
    pane: &str,
) -> Result<ShowBrowserExportResult, String> {
    export_browser_page_in(&default_show_root(), thread_id, pane)
}

pub fn record_and_deliver_answer_with<F>(
    base_dir: &Path,
    req: &ShowAnswerRequest,
    deliver: F,
) -> Result<super::types::ShowAnswerResult, String>
where
    F: FnOnce(&str, &str) -> Result<Option<String>, String>,
{
    let (formatted_prompt, view) = record_answer_in(base_dir, req)?;
    let (delivered_to_thread, delivery_note) = match deliver(&view.thread_id, &formatted_prompt) {
        Ok(note) => (true, note),
        Err(err) => (false, Some(err)),
    };
    Ok(super::types::ShowAnswerResult {
        formatted_prompt,
        delivered_to_thread,
        delivery_note,
        view,
    })
}

#[cfg(test)]
mod xdg_path_tests {
    use super::*;

    #[test]
    fn resolves_windows_and_xdg_app_data_dirs() {
        let tmp = Path::new("/tmp/fallback");
        assert_eq!(
            resolve_app_data_dir_with_env(
                true,
                false,
                Some(r"C:\Users\Ada\AppData\Roaming"),
                None,
                None,
                None,
                tmp,
            ),
            PathBuf::from(r"C:\Users\Ada\AppData\Roaming").join("Kite Code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                false,
                None,
                None,
                Some("/xdg/data"),
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/xdg/data").join("kite-code")
        );
        assert_eq!(
            resolve_app_data_dir_with_env(
                false,
                true,
                None,
                None,
                None,
                Some("/home/ada"),
                tmp,
            ),
            PathBuf::from("/home/ada")
                .join(".local")
                .join("share")
                .join("kite-code-dev")
        );
    }
}
