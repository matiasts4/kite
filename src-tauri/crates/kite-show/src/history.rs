//! Version history persistence and summary helpers for Show Canvas views and surfaces.

use std::path::{Path, PathBuf};

use serde_json::Value;

use super::store::{default_show_root, get_view_in, thread_dir_in, MAX_VIEW_HISTORY};
use super::types::{ShowViewSpec, ShowViewVersionSummary};
use super::validation::is_valid_pane_slug;

pub(crate) fn history_path(thread_dir: &Path, pane: &str) -> PathBuf {
    thread_dir.join(format!("{pane}.history.json"))
}

pub(crate) fn is_primary_view_json(path: &Path) -> bool {
    if path.extension().and_then(|s| s.to_str()) != Some("json") {
        return false;
    }
    !path
        .file_name()
        .and_then(|s| s.to_str())
        .is_some_and(|name| name.ends_with(".history.json"))
}

pub(crate) fn read_history(thread_dir: &Path, pane: &str) -> Vec<ShowViewSpec> {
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

pub(crate) fn write_history(
    thread_dir: &Path,
    pane: &str,
    history: &[ShowViewSpec],
) -> Result<(), String> {
    let path = history_path(thread_dir, pane);
    let serialized = serde_json::to_string_pretty(history)
        .map_err(|e| format!("Failed to serialize show view history: {e}"))?;
    std::fs::write(&path, serialized)
        .map_err(|e| format!("Failed to write show view history {}: {e}", path.display()))
}

pub(crate) fn summarize_view_version(view: &ShowViewSpec) -> ShowViewVersionSummary {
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
    if block_types.is_empty() {
        if let Some(kind) = view.surface_kind {
            block_types.push(kind.as_str().to_string());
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

pub(crate) fn persist_view_with_history(
    t_dir: &Path,
    existing: Option<ShowViewSpec>,
    mut view: ShowViewSpec,
) -> Result<ShowViewSpec, String> {
    let pane = view.pane.clone();
    let (next_version, mut history) = if let Some(mut prev) = existing {
        let mut hist = read_history(t_dir, &pane);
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

    view.version = next_version;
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

    write_history(t_dir, &pane, &history)?;
    let json_path = t_dir.join(format!("{pane}.json"));
    let serialized = serde_json::to_string_pretty(&view)
        .map_err(|e| format!("Failed to serialize show view: {e}"))?;
    std::fs::write(&json_path, serialized)
        .map_err(|e| format!("Failed to write show view {}: {e}", json_path.display()))?;
    Ok(view)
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
