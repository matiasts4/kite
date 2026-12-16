use serde::{Deserialize, Serialize};

pub(crate) fn default_scope() -> String {
    "project".to_string()
}

pub(crate) fn default_source_kind() -> String {
    "manual".to_string()
}

pub(crate) fn default_match_mode() -> String {
    "all".to_string()
}

pub(crate) fn default_search_limit() -> usize {
    20
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveObservationInput {
    pub project_key: String,
    #[serde(default = "default_scope")]
    pub scope: String,
    pub obs_type: String,
    pub topic_key: Option<String>,
    pub title: String,
    pub content: String,
    #[serde(default = "default_source_kind")]
    pub source_kind: String,
    #[serde(default)]
    pub source_ref: String,
    pub source_agent: Option<String>,
    pub session_id: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveObservationExtInput {
    pub base: SaveObservationInput,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub project_choice_reason: Option<String>,
    #[serde(default)]
    pub recovery_token: Option<String>,
    #[serde(default)]
    pub capture_prompt: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectObservation {
    pub id: i64,
    pub sync_id: String,
    pub project_key: String,
    pub scope: String,
    pub obs_type: String,
    pub topic_key: Option<String>,
    pub title: String,
    pub content: String,
    pub summary: String,
    pub source_kind: String,
    pub source_ref: String,
    pub source_agent: Option<String>,
    pub session_id: Option<String>,
    pub pinned: bool,
    pub status: String,
    pub review_after: Option<i64>,
    pub revision_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObservationSummary {
    pub id: i64,
    pub sync_id: String,
    pub project_key: String,
    pub obs_type: String,
    pub topic_key: Option<String>,
    pub title: String,
    pub summary: String,
    pub source_kind: String,
    pub source_ref: String,
    pub pinned: bool,
    pub status: String,
    pub review_after: Option<i64>,
    pub needs_review: bool,
    pub revision_count: i64,
    pub relation_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObservationVersion {
    pub id: i64,
    pub observation_id: i64,
    pub revision: i64,
    pub title: String,
    pub content: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryRelation {
    pub id: i64,
    pub source_id: i64,
    pub target_id: i64,
    pub relation: String,
    pub reason: String,
    pub evidence: String,
    pub confidence: f64,
    pub judgment_status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub source_title: Option<String>,
    pub target_title: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectObservationDetail {
    pub observation: ProjectObservation,
    pub versions: Vec<ObservationVersion>,
    pub relations: Vec<MemoryRelation>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SaveObservationOutcome {
    pub observation: ProjectObservation,
    pub created: bool,
    pub candidate_related_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PendingJudgment {
    pub id: i64,
    pub sync_id: String,
    pub source_id: i64,
    pub target_id: i64,
    pub relation: String,
    pub reason: String,
    pub evidence: String,
    pub confidence: f64,
    pub judgment_status: String,
    pub source_title: Option<String>,
    pub target_title: Option<String>,
    pub target_summary: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SaveObservationWithJudgmentsOutcome {
    pub observation: ProjectObservation,
    pub created: bool,
    pub candidate_related_ids: Vec<i64>,
    pub judgment_required: bool,
    pub pending_judgments: Vec<PendingJudgment>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct UpdateObservationInput {
    pub id: i64,
    pub expected_project_key: Option<String>,
    pub title: Option<String>,
    pub content: Option<String>,
    pub obs_type: Option<String>,
    pub topic_key: Option<String>,
    pub scope: Option<String>,
    pub status: Option<String>,
    pub pinned: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchObservationsFilter {
    pub project_key: Option<String>,
    #[serde(default)]
    pub all_projects: bool,
    pub query: Option<String>,
    pub scope: Option<String>,
    pub obs_type: Option<String>,
    pub status: Option<String>,
    #[serde(default = "default_match_mode")]
    pub match_mode: String,
    #[serde(default)]
    pub include_superseded: bool,
    #[serde(default = "default_search_limit")]
    pub limit: usize,
}

impl Default for SearchObservationsFilter {
    fn default() -> Self {
        Self {
            project_key: None,
            all_projects: false,
            query: None,
            scope: None,
            obs_type: None,
            status: None,
            match_mode: default_match_mode(),
            include_superseded: false,
            limit: default_search_limit(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JudgeRelationInput {
    pub judgment_id: String,
    pub relation: String,
    #[serde(default)]
    pub reason: String,
    #[serde(default)]
    pub evidence: String,
    pub confidence: Option<f64>,
    pub actor: Option<String>,
    pub model_provenance: Option<String>,
    pub expected_project_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct JudgmentResult {
    pub judgment_id: String,
    pub relation: Option<MemoryRelation>,
    pub sync_id: Option<String>,
    pub applied: bool,
    pub target_superseded: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareObservationsInput {
    pub id_a: i64,
    pub id_b: i64,
    pub relation: String,
    pub confidence: f64,
    pub reasoning: String,
    pub model: Option<String>,
    pub actor: Option<String>,
    pub expected_project_key: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CompareResult {
    pub relation: MemoryRelation,
    pub sync_id: String,
    pub cached_not_conflict: bool,
    pub target_superseded: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSessionSummary {
    pub session_id: String,
    pub project_key: String,
    pub agent_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub started_at: i64,
    pub ended_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionRecord {
    pub session_id: String,
    pub project_key: String,
    pub agent_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub origin_node: String,
    pub started_at: i64,
    pub ended_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectContextDigest {
    pub project_key: String,
    pub markdown: String,
    pub entry_count: usize,
    pub needs_review_count: usize,
    pub char_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectMemoryStats {
    pub project_key: String,
    pub active_count: usize,
    pub superseded_count: usize,
    pub pinned_count: usize,
    pub lesson_count: usize,
    pub decision_count: usize,
    pub odd_count: usize,
    pub review_due_count: usize,
    pub relation_count: usize,
    pub session_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncFingerprint {
    pub mtime_ms: Option<i64>,
    pub byte_len: i64,
    pub sha256: String,
    pub synced_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExternalImportReport {
    pub imported_observations: usize,
    pub skipped_observations: usize,
    pub imported_sessions: usize,
    pub imported_relations: usize,
    pub redacted_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct FullExternalImportReport {
    pub base: ExternalImportReport,
    pub imported_versions: usize,
    pub imported_prompts: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectResolution {
    pub cwd: String,
    pub project: Option<String>,
    pub project_source: String,
    pub available_projects: Vec<String>,
    pub recovery_token: Option<String>,
    pub known_in_db: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInfo {
    pub project_key: String,
    pub observation_count: usize,
    pub active_count: usize,
    pub pinned_count: usize,
    pub session_count: usize,
    pub prompt_count: usize,
    pub last_updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryPrompt {
    pub id: i64,
    pub sync_id: String,
    pub project_key: String,
    pub session_id: Option<String>,
    pub role: String,
    pub content: String,
    pub content_hash: String,
    pub origin_node: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct PassiveCaptureReport {
    pub extracted: usize,
    pub saved: usize,
    pub deduplicated: usize,
    pub skipped_blocked: usize,
    pub saved_ids: Vec<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TimelineResult {
    pub project_key: String,
    pub focus: ObservationSummary,
    pub before: Vec<ObservationSummary>,
    pub after: Vec<ObservationSummary>,
    pub total_in_project: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidateObservationsInput {
    pub project_key: String,
    pub source_ids: Vec<i64>,
    pub title: String,
    pub content: String,
    pub obs_type: Option<String>,
    pub topic_key: Option<String>,
    pub scope: Option<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub confirm: bool,
    pub fingerprint: Option<String>,
    pub source_agent: Option<String>,
    pub session_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConsolidateObservationsOutcome {
    pub applied: bool,
    pub drift_detected: bool,
    pub fingerprint: String,
    pub source_ids: Vec<i64>,
    pub source_titles: Vec<String>,
    pub survivor_id: Option<i64>,
    pub survivor: Option<ProjectObservation>,
    pub preview_content: String,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct MergeProjectsReport {
    pub target_project: String,
    pub merged_from: Vec<String>,
    pub moved_observations: usize,
    pub moved_sessions: usize,
    pub moved_prompts: usize,
    pub moved_sync_state: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncManifest {
    pub format_version: u32,
    pub project_key: String,
    pub exported_at: i64,
    pub observation_count: usize,
    pub relation_count: usize,
    pub chunk_files: Vec<String>,
    pub sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncExportReport {
    pub project_key: String,
    pub memory_dir: String,
    pub exported_observations: usize,
    pub exported_relations: usize,
    pub skipped_non_project_scope: usize,
    pub chunk_files: Vec<String>,
    pub manifest_sha256: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct GitSyncImportReport {
    pub project_key: String,
    pub imported_observations: usize,
    pub updated_observations: usize,
    pub skipped_observations: usize,
    pub imported_relations: usize,
    pub redacted_count: usize,
    pub blocked_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ObservationDelta {
    pub sync_id: String,
    pub project_key: String,
    pub scope: String,
    pub obs_type: String,
    pub topic_key: Option<String>,
    pub title: String,
    pub content: String,
    pub source_kind: String,
    pub source_ref: String,
    pub source_agent: Option<String>,
    pub session_id: Option<String>,
    pub pinned: bool,
    pub status: String,
    pub review_after: Option<i64>,
    pub revision_count: i64,
    pub origin_node: String,
    pub updated_seq: i64,
    pub content_hash: String,
    pub deleted_at: Option<i64>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RelationDelta {
    pub sync_id: String,
    pub source_sync_id: String,
    pub target_sync_id: String,
    pub relation: String,
    pub reason: String,
    pub evidence: String,
    pub confidence: f64,
    pub judgment_status: String,
    pub marked_by_actor: String,
    pub model_provenance: Option<String>,
    pub updated_seq: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SessionDelta {
    pub session_id: String,
    pub project_key: String,
    pub agent_id: Option<String>,
    pub title: String,
    pub summary: String,
    pub status: String,
    pub origin_node: String,
    pub updated_seq: i64,
    pub started_at: i64,
    pub ended_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PromptDelta {
    pub sync_id: String,
    pub project_key: String,
    pub session_id: Option<String>,
    pub role: String,
    pub content: String,
    pub content_hash: String,
    pub origin_node: String,
    pub updated_seq: i64,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeltaSyncBatch {
    pub origin_node: String,
    pub since_seq: i64,
    pub max_seq: i64,
    pub has_more: bool,
    pub observations: Vec<ObservationDelta>,
    pub relations: Vec<RelationDelta>,
    pub sessions: Vec<SessionDelta>,
    pub prompts: Vec<PromptDelta>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeltaApplyReport {
    pub applied_observations: usize,
    pub updated_observations: usize,
    pub skipped_observations: usize,
    pub conflict_observations: usize,
    pub blocked_observations: usize,
    pub applied_relations: usize,
    pub applied_sessions: usize,
    pub applied_prompts: usize,
    pub max_applied_seq: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SyncCursor {
    pub peer_id: String,
    pub direction: String,
    pub last_seq: i64,
    pub last_synced_at: i64,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDoctorCheck {
    pub name: String,
    pub status: String,
    pub detail: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MemoryDoctorReport {
    pub healthy: bool,
    pub schema_version: i64,
    pub node_id: String,
    pub change_seq: i64,
    pub project_key: Option<String>,
    pub observation_count: usize,
    pub fts_observation_count: usize,
    pub prompt_count: usize,
    pub fts_prompt_count: usize,
    pub pending_judgment_count: usize,
    pub overdue_review_count: usize,
    pub sync_cursor_lag: i64,
    pub checks: Vec<MemoryDoctorCheck>,
}
