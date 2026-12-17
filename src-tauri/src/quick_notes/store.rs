use serde::{Deserialize, Serialize};
use serde_json::json;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use uuid::Uuid;

pub const QUICK_NOTES_MOD_ID: &str = "quick-notes";
pub const MAX_QUICK_NOTES: usize = 200;
pub const MAX_NOTE_TITLE_CHARS: usize = 120;
pub const MAX_NOTE_TEXT_CHARS: usize = 2000;
pub const MAX_AGENT_FEEDBACK_CHARS: usize = 800;

static QUICK_NOTES_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn notes_lock() -> &'static Mutex<()> {
    QUICK_NOTES_LOCK.get_or_init(|| Mutex::new(()))
}

fn now_unix_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn clamp_trimmed(raw: &str, max_chars: usize) -> String {
    raw.trim().chars().take(max_chars).collect()
}

fn opt_trimmed(raw: Option<String>, max_chars: usize) -> Option<String> {
    raw.map(|s| clamp_trimmed(&s, max_chars))
        .filter(|s| !s.is_empty())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum QuickNoteStatus {
    Open,
    Investigating,
    Suggested,
    Done,
    Archived,
}

impl QuickNoteStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Investigating => "investigating",
            Self::Suggested => "suggested",
            Self::Done => "done",
            Self::Archived => "archived",
        }
    }

    pub fn parse(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "open" | "pending" | "pendiente" => Some(Self::Open),
            "investigating" | "in_progress" | "active" => Some(Self::Investigating),
            "suggested" | "proposed" => Some(Self::Suggested),
            "done" | "completed" => Some(Self::Done),
            "archived" | "dismissed" => Some(Self::Archived),
            _ => None,
        }
    }

    fn sort_rank(self) -> u8 {
        match self {
            Self::Open => 0,
            Self::Investigating => 1,
            Self::Suggested => 2,
            Self::Done => 3,
            Self::Archived => 4,
        }
    }
}

impl Default for QuickNoteStatus {
    fn default() -> Self {
        Self::Open
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickNoteItem {
    pub id: String,
    pub title: String,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_agent: Option<String>,
    #[serde(default)]
    pub status: QuickNoteStatus,
    #[serde(default = "default_source")]
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_suggestion_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_agent_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_campaign_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_thread_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_feedback: Option<String>,
    pub created_at_unix_ms: i64,
    pub updated_at_unix_ms: i64,
}

fn default_source() -> String {
    "desktop".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickNotesStore {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub notes: Vec<QuickNoteItem>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct QuickNotesCounts {
    pub open: usize,
    pub investigating: usize,
    pub suggested: usize,
    pub done: usize,
    pub archived: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Default)]
pub struct ListQuickNotesFilter {
    pub workspace_id: Option<String>,
    pub include_global: bool,
    pub status: Option<QuickNoteStatus>,
    pub target_agent: Option<String>,
    pub include_archived: bool,
    pub limit: Option<usize>,
}

#[derive(Debug, Clone, Default)]
pub struct CreateQuickNoteInput {
    pub text: String,
    pub title: Option<String>,
    pub workspace_id: Option<String>,
    pub target_agent: Option<String>,
    pub source: Option<String>,
}

#[derive(Debug, Clone, Default)]
pub struct UpdateQuickNoteInput {
    pub title: Option<String>,
    pub text: Option<String>,
    pub workspace_id: Option<Option<String>>,
    pub target_agent: Option<Option<String>>,
    pub status: Option<QuickNoteStatus>,
    pub linked_suggestion_id: Option<Option<String>>,
    pub linked_agent_id: Option<Option<String>>,
    pub linked_campaign_id: Option<Option<String>>,
    pub linked_thread_id: Option<Option<String>>,
    pub agent_feedback: Option<Option<String>>,
}

pub fn quick_notes_path(roaming_dir: &Path) -> PathBuf {
    roaming_dir.join("quick-notes.json")
}

pub fn is_quick_notes_mod_installed_in(roaming_dir: &Path) -> bool {
    kite_templates::mod_store::list_installed_mods_in(roaming_dir)
        .map(|mods| mods.iter().any(|m| m.id == QUICK_NOTES_MOD_ID))
        .unwrap_or(false)
}

pub fn is_quick_notes_mod_installed() -> bool {
    is_quick_notes_mod_installed_in(&crate::persist::roaming_app_dir())
}

fn normalize_source(raw: Option<String>) -> String {
    match raw
        .as_deref()
        .map(str::trim)
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("mobile") => "mobile".to_string(),
        Some("voice") => "voice".to_string(),
        Some("agent") => "agent".to_string(),
        _ => "desktop".to_string(),
    }
}

pub fn derive_note_title(text: &str, explicit_title: Option<&str>) -> String {
    if let Some(title) = explicit_title.map(|t| clamp_trimmed(t, MAX_NOTE_TITLE_CHARS)) {
        if !title.is_empty() {
            return title;
        }
    }
    let first_line = text
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .unwrap_or("");
    let chars: Vec<char> = first_line.chars().collect();
    if chars.len() <= 72 {
        chars.into_iter().collect()
    } else {
        let truncated: String = chars.into_iter().take(71).collect();
        format!("{truncated}…")
    }
}

fn load_store_unlocked(roaming_dir: &Path) -> QuickNotesStore {
    let path = quick_notes_path(roaming_dir);
    let Ok(bytes) = fs::read(&path) else {
        return QuickNotesStore::default();
    };
    serde_json::from_slice::<QuickNotesStore>(&bytes).unwrap_or_default()
}

fn save_store_unlocked(roaming_dir: &Path, store: &QuickNotesStore) -> Result<(), String> {
    fs::create_dir_all(roaming_dir)
        .map_err(|e| format!("Failed to create quick-notes directory: {e}"))?;
    let path = quick_notes_path(roaming_dir);
    let encoded = serde_json::to_vec_pretty(store)
        .map_err(|e| format!("Failed to serialize quick-notes store: {e}"))?;
    let tmp = path.with_extension(format!("json.tmp.{}", Uuid::new_v4().simple()));
    fs::write(&tmp, &encoded).map_err(|e| format!("Failed to write quick-notes temp file: {e}"))?;
    if fs::rename(&tmp, &path).is_err() {
        let _ = fs::remove_file(&path);
        fs::rename(&tmp, &path).map_err(|e| {
            let _ = fs::remove_file(&tmp);
            format!("Failed to persist quick-notes store: {e}")
        })?;
    }
    Ok(())
}

fn sort_and_trim(store: &mut QuickNotesStore) {
    store.notes.sort_by(|a, b| {
        a.status
            .sort_rank()
            .cmp(&b.status.sort_rank())
            .then_with(|| b.updated_at_unix_ms.cmp(&a.updated_at_unix_ms))
            .then_with(|| b.created_at_unix_ms.cmp(&a.created_at_unix_ms))
    });
    if store.notes.len() > MAX_QUICK_NOTES {
        store.notes.truncate(MAX_QUICK_NOTES);
    }
}

pub fn compute_counts(notes: &[QuickNoteItem]) -> QuickNotesCounts {
    let mut counts = QuickNotesCounts::default();
    for note in notes {
        counts.total += 1;
        match note.status {
            QuickNoteStatus::Open => counts.open += 1,
            QuickNoteStatus::Investigating => counts.investigating += 1,
            QuickNoteStatus::Suggested => counts.suggested += 1,
            QuickNoteStatus::Done => counts.done += 1,
            QuickNoteStatus::Archived => counts.archived += 1,
        }
    }
    counts
}

pub fn list_quick_notes_at(
    roaming_dir: &Path,
    filter: &ListQuickNotesFilter,
) -> (Vec<QuickNoteItem>, QuickNotesCounts) {
    let _guard = notes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(roaming_dir);
    sort_and_trim(&mut store);

    let ws_filter = filter
        .workspace_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let agent_filter = filter
        .target_agent
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_ascii_lowercase);

    let scoped: Vec<QuickNoteItem> = store
        .notes
        .into_iter()
        .filter(|note| {
            if let Some(ws) = ws_filter {
                match note.workspace_id.as_deref() {
                    Some(nws) if nws == ws => {}
                    None if filter.include_global => {}
                    _ => return false,
                }
            }
            if let Some(ref target) = agent_filter {
                let matches_target = note
                    .target_agent
                    .as_deref()
                    .map(|t| t.eq_ignore_ascii_case(target))
                    .unwrap_or(false)
                    || note
                        .linked_agent_id
                        .as_deref()
                        .map(|t| t.eq_ignore_ascii_case(target))
                        .unwrap_or(false);
                if !matches_target {
                    return false;
                }
            }
            true
        })
        .collect();

    let counts = compute_counts(&scoped);
    let mut filtered: Vec<QuickNoteItem> = scoped
        .into_iter()
        .filter(|note| {
            if let Some(status) = filter.status {
                return note.status == status;
            }
            if !filter.include_archived && note.status == QuickNoteStatus::Archived {
                return false;
            }
            true
        })
        .collect();

    if let Some(limit) = filter.limit {
        filtered.truncate(limit.min(MAX_QUICK_NOTES));
    }
    (filtered, counts)
}

pub fn get_quick_note_at(roaming_dir: &Path, id: &str) -> Option<QuickNoteItem> {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return None;
    }
    let _guard = notes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let store = load_store_unlocked(roaming_dir);
    store.notes.into_iter().find(|n| n.id == clean_id)
}

pub fn create_quick_note_at(
    roaming_dir: &Path,
    input: CreateQuickNoteInput,
) -> Result<QuickNoteItem, String> {
    let text = clamp_trimmed(&input.text, MAX_NOTE_TEXT_CHARS);
    if text.is_empty() {
        return Err("Quick note text cannot be empty.".to_string());
    }
    let title = derive_note_title(&text, input.title.as_deref());
    let now = now_unix_ms();
    let item = QuickNoteItem {
        id: format!("qn-{}", Uuid::new_v4().simple()),
        title,
        text,
        workspace_id: opt_trimmed(input.workspace_id, 160),
        target_agent: opt_trimmed(input.target_agent, 120),
        status: QuickNoteStatus::Open,
        source: normalize_source(input.source),
        linked_suggestion_id: None,
        linked_agent_id: None,
        linked_campaign_id: None,
        linked_thread_id: None,
        agent_feedback: None,
        created_at_unix_ms: now,
        updated_at_unix_ms: now,
    };

    let _guard = notes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(roaming_dir);
    store.notes.insert(0, item.clone());
    sort_and_trim(&mut store);
    save_store_unlocked(roaming_dir, &store)?;
    Ok(item)
}

pub fn update_quick_note_at(
    roaming_dir: &Path,
    id: &str,
    patch: UpdateQuickNoteInput,
) -> Result<QuickNoteItem, String> {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return Err("Quick note id is required.".to_string());
    }
    let _guard = notes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(roaming_dir);
    let Some(note) = store.notes.iter_mut().find(|n| n.id == clean_id) else {
        return Err(format!("Quick note '{clean_id}' not found."));
    };

    if let Some(raw_text) = patch.text {
        let next_text = clamp_trimmed(&raw_text, MAX_NOTE_TEXT_CHARS);
        if next_text.is_empty() {
            return Err("Quick note text cannot be empty.".to_string());
        }
        let prev_derived = derive_note_title(&note.text, None);
        note.text = next_text;
        if patch.title.is_none() && note.title == prev_derived {
            note.title = derive_note_title(&note.text, None);
        }
    }
    if let Some(raw_title) = patch.title {
        let next_title = clamp_trimmed(&raw_title, MAX_NOTE_TITLE_CHARS);
        note.title = if next_title.is_empty() {
            derive_note_title(&note.text, None)
        } else {
            next_title
        };
    }
    if let Some(ws) = patch.workspace_id {
        note.workspace_id = opt_trimmed(ws, 160);
    }
    if let Some(target) = patch.target_agent {
        note.target_agent = opt_trimmed(target, 120);
    }
    if let Some(status) = patch.status {
        note.status = status;
    }
    if let Some(sid) = patch.linked_suggestion_id {
        note.linked_suggestion_id = opt_trimmed(sid, 160);
    }
    if let Some(aid) = patch.linked_agent_id {
        note.linked_agent_id = opt_trimmed(aid, 160);
    }
    if let Some(cid) = patch.linked_campaign_id {
        note.linked_campaign_id = opt_trimmed(cid, 160);
    }
    if let Some(tid) = patch.linked_thread_id {
        note.linked_thread_id = opt_trimmed(tid, 160);
    }
    if let Some(fb) = patch.agent_feedback {
        note.agent_feedback = opt_trimmed(fb, MAX_AGENT_FEEDBACK_CHARS);
    }
    note.updated_at_unix_ms = now_unix_ms();

    let updated = note.clone();
    sort_and_trim(&mut store);
    save_store_unlocked(roaming_dir, &store)?;
    Ok(updated)
}

pub fn delete_quick_note_at(roaming_dir: &Path, id: &str) -> Result<bool, String> {
    let clean_id = id.trim();
    if clean_id.is_empty() {
        return Err("Quick note id is required.".to_string());
    }
    let _guard = notes_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut store = load_store_unlocked(roaming_dir);
    let before = store.notes.len();
    store.notes.retain(|n| n.id != clean_id);
    let deleted = store.notes.len() < before;
    if deleted {
        save_store_unlocked(roaming_dir, &store)?;
    }
    Ok(deleted)
}

pub fn broadcast_quick_notes_changed(action: &str, note_id: Option<&str>) {
    let payload = json!({
        "action": action,
        "noteId": note_id,
        "updatedAtUnixMs": now_unix_ms(),
    });
    let _ = crate::host_events::emit_gui_and_remote_event(
        "kite:quick-notes-changed",
        "notes.updated",
        &payload,
    );
}
