pub mod consolidate;
pub mod delta_sync;
pub mod git_sync;
pub mod importer;
pub mod observations;
pub mod prompts;
pub mod relations;
pub mod resolver;
pub mod sanitize;
pub mod timeline;
pub mod types;

#[cfg(test)]
mod tests;

use rusqlite::{params, Connection, OptionalExtension};

use crate::error::Result;
use crate::store::{now_unix_secs, ContextStore};

pub use resolver::{derive_project_key, normalize_project_slug, USER_SELECTED_AMBIGUOUS_REASON};
pub use sanitize::{compute_content_hash, redact_sensitive_memory_text};
pub use types::{
    CompareObservationsInput, CompareResult, ConsolidateObservationsInput,
    ConsolidateObservationsOutcome, DeltaApplyReport, DeltaSyncBatch, ExternalImportReport,
    FullExternalImportReport, GitSyncExportReport, GitSyncImportReport, GitSyncManifest,
    JudgeRelationInput, JudgmentResult, MemoryDoctorCheck, MemoryDoctorReport, MemoryPrompt,
    MemoryRelation, ObservationDelta, ObservationSummary, ObservationVersion, PassiveCaptureReport,
    PendingJudgment, ProjectContextDigest, ProjectInfo, ProjectMemoryStats, ProjectObservation,
    ProjectObservationDetail, ProjectResolution, ProjectSessionSummary, PromptDelta, RelationDelta,
    SaveObservationExtInput, SaveObservationInput, SaveObservationOutcome,
    SaveObservationWithJudgmentsOutcome, SearchObservationsFilter, SessionDelta, SessionRecord,
    SyncCursor, SyncFingerprint, TimelineResult, UpdateObservationInput, MergeProjectsReport,
};

#[derive(Clone)]
pub struct ProjectMemoryStore {
    pub(crate) store: ContextStore,
}

impl ProjectMemoryStore {
    pub fn new(store: ContextStore) -> Self {
        Self { store }
    }

    /// Open the default durable project-memory store (`memory.db`).
    pub fn open_default() -> Result<Self> {
        let path = crate::store_split::default_memory_db_path();
        Ok(Self::new(ContextStore::open(path)?))
    }

    pub fn store(&self) -> &ContextStore {
        &self.store
    }

    pub fn node_id(&self) -> Result<String> {
        self.store.with_conn(|conn| get_node_id(conn))
    }

    pub fn current_change_seq(&self) -> Result<i64> {
        self.store.with_conn(|conn| {
            let seq: i64 = conn
                .query_row(
                    "SELECT CAST(value AS INTEGER) FROM pm_meta WHERE key = 'change_seq'",
                    [],
                    |r| r.get(0),
                )
                .optional()?
                .unwrap_or(0);
            Ok(seq)
        })
    }
}

pub(crate) fn get_node_id(conn: &Connection) -> Result<String> {
    let existing: Option<String> = conn
        .query_row(
            "SELECT value FROM pm_meta WHERE key = 'node_id'",
            [],
            |r| r.get(0),
        )
        .optional()?;
    if let Some(id) = existing.filter(|s| !s.trim().is_empty()) {
        return Ok(id);
    }
    Ok("local".to_string())
}

pub(crate) fn next_change_seq(conn: &Connection) -> Result<i64> {
    let now = now_unix_secs();
    let current: i64 = conn
        .query_row(
            "SELECT CAST(value AS INTEGER) FROM pm_meta WHERE key = 'change_seq'",
            [],
            |r| r.get(0),
        )
        .optional()?
        .unwrap_or(0);
    let next = current + 1;
    conn.execute(
        "INSERT INTO pm_meta (key, value, updated_at) VALUES ('change_seq', ?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        params![next.to_string(), now],
    )?;
    Ok(next)
}
